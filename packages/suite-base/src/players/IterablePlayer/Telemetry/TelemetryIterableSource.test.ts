// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { McapWriter, TempBuffer } from "@mcap/core";

import { fromNanoSec, fromSec } from "@lichtblick/rostime";
import { TopicSelection } from "@lichtblick/suite-base/players/types";

import { IteratorResult } from "../IIterableSource";
import { CHUNK_NS, PlaybackRequestError, TelemetryIterableSource } from "./TelemetryIterableSource";

const URL_BASE = "https://telemetry-playback.example.ts.net/v1/vehicles/hm0011";
const SECOND = 1_000_000_000n;
const START = 1_796_889_600n * SECOND;

// Protobuf fields with values and lengths below 128, so that each varint is one byte.
const varintField = (number: number, value: number): number[] => [number << 3, value];
const lengthField = (number: number, value: number[]): number[] => [
  (number << 3) | 2,
  value.length,
  ...value,
];
const textField = (number: number, value: string): number[] =>
  lengthField(number, [...new TextEncoder().encode(value)]);

/** A FileDescriptorSet with `message test.Sample { int32 value = 1; }`. */
const SCHEMA = new Uint8Array(
  lengthField(1, [
    ...textField(1, "test.proto"),
    ...textField(2, "test"),
    ...lengthField(4, [
      ...textField(1, "Sample"),
      ...lengthField(2, [
        ...textField(1, "value"),
        ...varintField(3, 1),
        ...varintField(4, 1),
        ...varintField(5, 5),
      ]),
    ]),
    ...textField(12, "proto3"),
  ]),
);
const SCHEMA_NAME = "test.Sample";

type Message = { topic: string; time: bigint; data?: Uint8Array };

/** An MCAP response as the service writes it: unchunked, one channel per topic. */
async function mcap(
  messages: Message[],
  options: { next?: bigint; cut?: number } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const buffer = new TempBuffer();
  const writer = new McapWriter({
    writable: buffer,
    useChunks: false,
    useStatistics: false,
  });
  await writer.start({ library: "test", profile: "" });
  const schemaId = await writer.registerSchema({
    name: SCHEMA_NAME,
    encoding: "protobuf",
    data: SCHEMA,
  });
  const channels = new Map<string, number>();
  for (const { topic } of messages) {
    if (!channels.has(topic)) {
      channels.set(
        topic,
        await writer.registerChannel({
          topic,
          schemaId,
          messageEncoding: "protobuf",
          metadata: new Map(),
        }),
      );
    }
  }
  for (const [sequence, message] of messages.entries()) {
    await writer.addMessage({
      channelId: channels.get(message.topic)!,
      sequence,
      logTime: message.time,
      publishTime: message.time,
      data: message.data ?? new Uint8Array([sequence]),
    });
  }
  if (options.next != undefined) {
    await writer.addMetadata({
      name: "playback",
      metadata: new Map([["next", String(options.next)]]),
    });
  }
  await writer.end();
  // A copy, so that the bytes can be a response body.
  const bytes = new Uint8Array(buffer.get());
  return options.cut != undefined ? bytes.slice(0, bytes.length - options.cut) : bytes;
}

function catalog(overrides: Record<string, unknown> = {}) {
  return {
    vehicle: "hm0011",
    start: String(START),
    end: String(START + 70n * SECOND),
    snapshot: null,
    live: null,
    topics: ["/a", "/b"].map((name) => ({
      name,
      schema_name: SCHEMA_NAME,
      schema_encoding: "protobuf",
      message_encoding: "protobuf",
      schema: Buffer.from(SCHEMA).toString("base64"),
    })),
    ...overrides,
  };
}

type Route = (url: URL, init?: RequestInit) => Promise<Response> | Response;

function server(routes: Record<string, Route>) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({ url, init });
    const route = routes[url.pathname.split("/").at(-1)!];
    if (!route) {
      return new Response(JSON.stringify({ error: "not found" }), {
        status: 404,
      });
    }
    return await route(url, init);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const topics = (...names: string[]): TopicSelection =>
  new Map(names.map((topic) => [topic, { topic }]));

async function collect(
  iterator: AsyncIterableIterator<Readonly<IteratorResult<Uint8Array>>>,
): Promise<IteratorResult<Uint8Array>[]> {
  const results = [];
  for await (const result of iterator) {
    results.push(result);
  }
  return results;
}

function range(from: bigint, to: bigint) {
  return { start: fromNanoSec(from), end: fromNanoSec(to) };
}

describe("TelemetryIterableSource", () => {
  it("opens a historical range from the catalog", async () => {
    const { fetch, requests } = server({ catalog: () => json(catalog()) });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      from: String(START),
      to: String(START + 70n * SECOND),
      live: false,
      fetch,
    });
    const init = await source.initialize();

    expect(requests[0]!.url.search).toBe(`?from=${START}&to=${START + 70n * SECOND}`);
    expect(requests[0]!.init).toMatchObject({
      credentials: "omit",
      cache: "no-store",
    });
    expect(init.start).toEqual(fromNanoSec(START));
    expect(init.end).toEqual(fromNanoSec(START + 70n * SECOND));
    expect(init.name).toBe("hm0011");
    expect(init.live).toBeUndefined();
    expect(init.alerts).toEqual([]);
    expect(init.topics.map((t) => [t.name, t.schemaName, t.messageEncoding])).toEqual([
      ["/a", SCHEMA_NAME, "protobuf"],
      ["/b", SCHEMA_NAME, "protobuf"],
    ]);
    expect(init.topics[0]!.schemaData).toEqual(SCHEMA);
    expect(init.datatypes.has(SCHEMA_NAME)).toBe(true);
  });

  it("reads directly at a seek near the end of an eight-hour session", async () => {
    const end = START + 8n * 3600n * SECOND;
    const seek = end - 5n * SECOND;
    const { fetch, requests } = server({
      catalog: () => json(catalog({ end: String(end) })),
      messages: async () => new Response(await mcap([])),
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      from: String(START),
      to: String(end),
      live: false,
      fetch,
    });
    await source.initialize();
    await collect(source.messageIterator({ topics: topics("/a"), ...range(seek, end) }));
    expect(requests).toHaveLength(2);
    expect(requests[1]!.url.searchParams.get("from")).toBe(String(seek));
    expect(requests[1]!.url.searchParams.get("to")).toBe(String(end + 1n));
  });

  it("reads a range in chunks of at most 30 seconds, with a stamp after each", async () => {
    const { fetch, requests } = server({
      catalog: () => json(catalog()),
      messages: async (url) => {
        const from = BigInt(url.searchParams.get("from")!);
        return new Response(
          await mcap([
            { topic: "/b", time: from },
            { topic: "/a", time: from + SECOND },
          ]),
        );
      },
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      live: false,
      fetch,
    });
    await source.initialize();

    const results = await collect(
      source.messageIterator({
        topics: topics("/b", "/a", "/unknown"),
        ...range(START, START + 70n * SECOND),
      }),
    );

    const calls = requests.slice(1).map(({ url }) => ({
      topics: url.searchParams.get("topics"),
      from: BigInt(url.searchParams.get("from")!),
      to: BigInt(url.searchParams.get("to")!),
    }));
    // The last chunk ends 1 ns after the inclusive end.
    expect(calls).toEqual([
      { topics: "/a,/b", from: START, to: START + CHUNK_NS },
      { topics: "/a,/b", from: START + CHUNK_NS, to: START + 2n * CHUNK_NS },
      {
        topics: "/a,/b",
        from: START + 2n * CHUNK_NS,
        to: START + 70n * SECOND + 1n,
      },
    ]);
    const summary = results.map((r) =>
      r.type === "message-event"
        ? [r.msgEvent.topic, r.msgEvent.receiveTime]
        : r.type === "stamp"
          ? ["stamp", r.stamp]
          : ["alert"],
    );
    expect(summary).toEqual([
      ["/b", fromNanoSec(START)],
      ["/a", fromNanoSec(START + SECOND)],
      ["stamp", fromNanoSec(START + CHUNK_NS - 1n)],
      ["/b", fromNanoSec(START + CHUNK_NS)],
      ["/a", fromNanoSec(START + CHUNK_NS + SECOND)],
      ["stamp", fromNanoSec(START + 2n * CHUNK_NS - 1n)],
      ["/b", fromNanoSec(START + 2n * CHUNK_NS)],
      ["/a", fromNanoSec(START + 2n * CHUNK_NS + SECOND)],
      ["stamp", fromNanoSec(START + 70n * SECOND)],
    ]);
    const first = results[0]!;
    expect(first.type === "message-event" && first.msgEvent).toMatchObject({
      schemaName: SCHEMA_NAME,
      sizeInBytes: 1,
      message: new Uint8Array([0]),
    });
  });

  it("continues from where a capped response stopped", async () => {
    const half = START + 12n * SECOND;
    const { fetch, requests } = server({
      catalog: () => json(catalog()),
      messages: async (url) => {
        const from = BigInt(url.searchParams.get("from")!);
        return from === START
          ? new Response(await mcap([{ topic: "/a", time: START }], { next: half }))
          : new Response(await mcap([{ topic: "/a", time: half }]));
      },
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      live: false,
      fetch,
    });
    await source.initialize();

    const results = await collect(
      source.messageIterator({
        topics: topics("/a"),
        ...range(START, START + 20n * SECOND),
      }),
    );

    expect(requests.slice(1).map(({ url }) => url.searchParams.get("from"))).toEqual([
      String(START),
      String(half),
    ]);
    expect(results.filter((r) => r.type === "stamp")).toEqual([
      { type: "stamp", stamp: fromNanoSec(half - 1n) },
      { type: "stamp", stamp: fromNanoSec(START + 20n * SECOND) },
    ]);
  });

  it("refuses a response cut before its footer", async () => {
    const { fetch } = server({
      catalog: () => json(catalog()),
      // Everything but the closing magic.
      messages: async () => new Response(await mcap([{ topic: "/a", time: START }], { cut: 8 })),
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      live: false,
      fetch,
    });
    await source.initialize();

    const iterator = source.messageIterator({
      topics: topics("/a"),
      ...range(START, START + SECOND),
    });
    // The message arrives; the end of the stream is then refused.
    expect((await iterator.next()).value).toMatchObject({
      type: "message-event",
    });
    await expect(iterator.next()).rejects.toThrow("ended before its footer");
  });

  it("aborts the request when the reader stops", async () => {
    let signal: AbortSignal | undefined;
    const { fetch } = server({
      catalog: () => json(catalog()),
      messages: async (_url, init) => {
        signal = init?.signal ?? undefined;
        // The message arrives, then the response stalls before its footer.
        const bytes = await mcap([{ topic: "/a", time: START }], { cut: 40 });
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
          },
        });
        return new Response(body);
      },
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      live: false,
      fetch,
    });
    await source.initialize();

    const iterator = source.messageIterator({
      topics: topics("/a"),
      ...range(START, START + SECOND),
    });
    const first = await iterator.next();
    expect(first.value).toMatchObject({ type: "message-event" });
    expect(signal?.aborted).toBe(false);
    await iterator.return?.();
    expect(signal?.aborted).toBe(true);
  });

  it("backfills from the pinned snapshot", async () => {
    const { fetch, requests } = server({
      catalog: () => json(catalog({ snapshot: "42" })),
      backfill: async () =>
        new Response(
          await mcap([
            { topic: "/a", time: START },
            { topic: "/b", time: START + SECOND },
          ]),
        ),
    });
    const source = new TelemetryIterableSource({
      url: URL_BASE,
      live: false,
      fetch,
    });
    await source.initialize();

    const events = await source.getBackfillMessages({
      topics: topics("/b", "/a"),
      time: fromNanoSec(START + 5n * SECOND),
    });

    expect(Object.fromEntries(requests[1]!.url.searchParams)).toEqual({
      topics: "/a,/b",
      at: String(START + 5n * SECOND),
      snapshot: "42",
    });
    expect(events.map((e) => e.topic)).toEqual(["/a", "/b"]);
    expect(
      await source.getBackfillMessages({
        topics: topics("/x"),
        time: fromSec(1),
      }),
    ).toEqual([]);
  });

  it("retries while the lake is busy and explains refusals", async () => {
    jest.useFakeTimers();
    try {
      let busy = 1;
      const { fetch, requests } = server({
        catalog: () => (busy-- > 0 ? json({ error: "busy" }, 503) : json(catalog())),
        backfill: () => json({ error: "the snapshot expired" }, 410),
      });
      const source = new TelemetryIterableSource({
        url: URL_BASE,
        live: false,
        fetch,
      });
      const opened = source.initialize();
      await jest.advanceTimersByTimeAsync(1000);
      await opened;
      expect(requests).toHaveLength(2);

      const refused = source.getBackfillMessages({
        topics: topics("/a"),
        time: fromSec(1),
      });
      await expect(refused).rejects.toBeInstanceOf(PlaybackRequestError);
      await expect(refused).rejects.toMatchObject({
        status: 410,
        message: expect.stringContaining("snapshot"),
      });
    } finally {
      jest.useRealTimers();
    }
  });

  describe("in a live session", () => {
    /** A live service whose head the test moves. Each read returns one message at its start. */
    async function live(
      state: { head: bigint; start?: bigint },
      messages: Route = async (url) =>
        new Response(await mcap([{ topic: "/a", time: BigInt(url.searchParams.get("from")!) }])),
    ) {
      const { fetch, requests } = server({
        catalog: () =>
          json(
            catalog({
              start: String(START),
              end: String(state.head),
              live: { poll_ms: 1000, window_ns: String(900n * SECOND) },
            }),
          ),
        head: () =>
          json({
            head: String(state.head),
            start: String(state.start ?? state.head - 900n * SECOND),
            held: true,
          }),
        messages,
      });
      const source = new TelemetryIterableSource({
        url: URL_BASE,
        live: true,
        fetch,
      });
      const init = await source.initialize();
      const reads = () =>
        requests
          .filter(({ url }) => url.pathname.endsWith("/messages"))
          .map(({ url }) => [url.searchParams.get("from"), url.searchParams.get("to")]);
      return { source, init, requests, reads };
    }

    it("opens the session and reports the head", async () => {
      const state = { head: START + 10n * SECOND };
      const { source, init, requests } = await live(state);
      expect(requests[0]!.url.search).toBe("?live=1");
      expect(init.live).toEqual({ pollMs: 1000 });
      expect(init.name).toBe("hm0011 (live)");

      state.head += 5n * SECOND;
      expect(await source.getLiveBounds()).toEqual({
        start: fromNanoSec(state.head - 900n * SECOND),
        end: fromNanoSec(state.head),
        held: true,
      });
    });

    it("follows the head with a read that has no end, until its reader aborts", async () => {
      const state = { head: START + 10n * SECOND };
      const { source, reads } = await live(state);
      const abort = new AbortController();
      const iterator = source.messageIterator({ topics: topics("/a"), abort: abort.signal });

      expect((await iterator.next()).value).toMatchObject({
        type: "message-event",
        msgEvent: { receiveTime: fromNanoSec(START) },
      });
      const firstHead = state.head;
      expect((await iterator.next()).value).toEqual({
        type: "stamp",
        stamp: fromNanoSec(firstHead),
      });

      // At the head, the read waits for the head to move, then continues where it stopped.
      const next = iterator.next();
      state.head += 2n * SECOND;
      await source.getLiveBounds();
      expect((await next).value).toMatchObject({
        type: "message-event",
        msgEvent: { receiveTime: fromNanoSec(firstHead + 1n) },
      });
      expect((await iterator.next()).value).toEqual({
        type: "stamp",
        stamp: fromNanoSec(state.head),
      });
      expect(reads()).toEqual([
        [String(START), String(firstHead + 1n)],
        [String(firstHead + 1n), String(state.head + 1n)],
      ]);

      // An abort ends a waiting read without another request.
      const waiting = iterator.next();
      abort.abort();
      expect(await waiting).toEqual({ done: true, value: undefined });
      expect(reads()).toHaveLength(2);
    });

    it("starts a read without a start in the current window, and ends a read at its end", async () => {
      const state = { head: START + 10n * SECOND, start: START + 4n * SECOND };
      const { source, reads } = await live(state);
      await source.getLiveBounds();

      const results = await collect(
        source.messageIterator({ topics: topics("/a"), end: fromNanoSec(START + 6n * SECOND) }),
      );
      expect(results.map((result) => result.type)).toEqual(["message-event", "stamp"]);
      expect(reads()).toEqual([[String(START + 4n * SECOND), String(START + 6n * SECOND + 1n)]]);
    });

    it("ends quietly when its reader aborts during a request", async () => {
      const { source, reads } = await live({ head: START + 10n * SECOND }, (_url, init) => {
        // The response stalls until the request is aborted, as a fetch does.
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const fail = () => {
              controller.error(new DOMException("The request was aborted", "AbortError"));
            };
            if (init?.signal?.aborted === true) {
              fail();
            }
            init?.signal?.addEventListener("abort", fail);
          },
        });
        return new Response(body);
      });
      const abort = new AbortController();
      const iterator = source.messageIterator({ topics: topics("/a"), abort: abort.signal });

      const next = iterator.next();
      abort.abort();
      expect(await next).toEqual({ done: true, value: undefined });
      expect(reads()).toHaveLength(1);
    });
  });
});
