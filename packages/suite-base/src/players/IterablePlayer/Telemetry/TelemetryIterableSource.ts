// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { McapStreamReader, McapTypes } from "@mcap/core";

import { parseChannel } from "@lichtblick/mcap-support";
import { Time, compare, fromNanoSec, toNanoSec } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";
import { PlayerAlert, TopicSelection } from "@lichtblick/suite-base/players/types";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";

import {
  GetBackfillMessagesArgs,
  ISerializedIterableSource,
  Initialization,
  IteratorResult,
  LiveBounds,
  MessageIteratorArgs,
  TopicWithDecodingInfo,
} from "../IIterableSource";

/** The longest range read with one request. */
export const CHUNK_NS = 30n * 1_000_000_000n;
/** Attempts of a request that the service refuses because its lake is busy. */
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

type Fetch = typeof globalThis.fetch;

export type TelemetrySourceOptions = {
  /** The vehicle's playback URL, `https://<host>/v1/vehicles/<vehicle>`. */
  url: string;
  /** A historical session's range in nanoseconds (decimal strings); omitted for a live one. */
  from?: string;
  to?: string;
  live: boolean;
  fetch?: Fetch;
};

type Catalog = {
  vehicle: string;
  start: string;
  end: string;
  snapshot: string | null;
  live: { poll_ms: number; window_ns: string } | null;
  topics: {
    name: string;
    schema_name: string;
    schema_encoding: string;
    message_encoding: string;
    schema: string;
  }[];
};

type Head = { head: string; start: string; held: boolean };

/** A response the playback service refused, with the reason it gave. */
export class PlaybackRequestError extends Error {
  public readonly status: number;

  public constructor(status: number, message: string) {
    super(message);
    this.name = "PlaybackRequestError";
    this.status = status;
  }
}

function base64Bytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let idx = 0; idx < binary.length; ++idx) {
    bytes[idx] = binary.charCodeAt(idx);
  }
  return bytes;
}

async function wait(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    });
  });
}

/**
 * The records of an MCAP response, as they arrive. The service ends a complete response with its
 * footer; a response cut short (a failure on the server after it started) has none and is
 * refused, so that no caller mistakes a partial range for a complete one.
 */
export async function* mcapRecords(response: Response): AsyncGenerator<McapTypes.TypedMcapRecord> {
  if (!response.body) {
    throw new Error("The playback response has no body");
  }
  const reader = new McapStreamReader();
  const body = response.body.getReader();
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await body.read();
      if (done) {
        finished = true;
        break;
      }
      reader.append(value);
      for (let record; (record = reader.nextRecord()); ) {
        yield record;
      }
    }
  } finally {
    if (!finished) {
      await body.cancel().catch(() => undefined);
    }
  }
  if (!reader.done()) {
    throw new Error("The playback response ended before its footer");
  }
}

/**
 * Reads one vehicle's telemetry from the Konboi playback service (`telemetry-api playback`).
 *
 * A historical session covers the requested time range. A live session follows the service's
 * head: `getLiveBounds()` reports its range. A live read without an end follows the head until its
 * reader stops or aborts it, and a read without a start begins at the oldest time the session
 * keeps. Message log times are capture times.
 */
export class TelemetryIterableSource implements ISerializedIterableSource {
  public readonly sourceType = "serialized";

  readonly #url: string;
  readonly #from?: string;
  readonly #to?: string;
  readonly #live: boolean;
  readonly #fetch: Fetch;

  #start?: Time;
  #end?: Time;
  #snapshot?: string;
  readonly #topics = new Set<string>();
  /** Live reads waiting for the head to move. */
  readonly #headWaiters = new Set<() => void>();

  public constructor(options: TelemetrySourceOptions) {
    this.#url = options.url.replace(/\/+$/, "");
    this.#from = options.from;
    this.#to = options.to;
    this.#live = options.live;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  public async initialize(): Promise<Initialization> {
    const query: Record<string, string> = this.#live
      ? { live: "1" }
      : { from: this.#from ?? "", to: this.#to ?? "" };
    const catalog = (await (await this.#get("catalog", query)).json()) as Catalog;
    this.#start = fromNanoSec(BigInt(catalog.start));
    this.#end = fromNanoSec(BigInt(catalog.end));
    this.#snapshot = catalog.snapshot ?? undefined;

    const topics: TopicWithDecodingInfo[] = [];
    const datatypes: RosDatatypes = new Map();
    const alerts: PlayerAlert[] = [];
    for (const topic of catalog.topics) {
      const schemaData = base64Bytes(topic.schema);
      try {
        const parsed = parseChannel({
          messageEncoding: topic.message_encoding,
          schema: {
            name: topic.schema_name,
            encoding: topic.schema_encoding,
            data: schemaData,
          },
        });
        for (const [name, datatype] of parsed.datatypes) {
          datatypes.set(name, datatype);
        }
      } catch (error) {
        alerts.push({
          severity: "error",
          message: `Topic ${topic.name} cannot be decoded: ${(error as Error).message}`,
          error: error as Error,
        });
        continue;
      }
      this.#topics.add(topic.name);
      topics.push({
        name: topic.name,
        schemaName: topic.schema_name,
        messageEncoding: topic.message_encoding,
        schemaEncoding: topic.schema_encoding,
        schemaData,
      });
    }

    return {
      start: this.#start,
      end: this.#end,
      topics,
      topicStats: new Map(),
      datatypes,
      profile: undefined,
      name: catalog.live ? `${catalog.vehicle} (live)` : catalog.vehicle,
      publishersByTopic: new Map(),
      alerts,
      live: catalog.live ? { pollMs: catalog.live.poll_ms } : undefined,
    };
  }

  public async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult<Uint8Array>>> {
    const topics = this.#requested(args.topics);
    const start = args.start ?? this.#start;
    const end = args.end ?? this.#end;
    // A live read without an end follows the head. Range panels read this way, so that they keep
    // up with the data instead of stopping where the head was when they subscribed.
    const follow = this.#live && args.end == undefined;
    if (topics.length === 0 || !start || !end || (!follow && compare(start, end) > 0)) {
      return;
    }
    const abort = new AbortController();
    const stop = () => {
      abort.abort();
    };
    args.abort?.addEventListener("abort", stop, { once: true });
    try {
      let from = toNanoSec(start);
      for (;;) {
        // The service reads [from, to); iterator ends are inclusive.
        const until = toNanoSec(follow ? (this.#end ?? end) : end) + 1n;
        while (from < until) {
          const to = from + CHUNK_NS < until ? from + CHUNK_NS : until;
          const response = await this.#get(
            "messages",
            {
              topics: topics.join(","),
              from: String(from),
              to: String(to),
              ...this.#pinned(),
            },
            abort.signal,
          );
          let next: bigint | undefined;
          for await (const item of this.#messages(response)) {
            if (item.type === "next") {
              next = item.next;
            } else {
              yield { type: "message-event", msgEvent: item.event };
            }
          }
          // A response cut by the service's size cap says where to continue.
          const reached = next ?? to;
          if (reached <= from) {
            throw new Error("The playback service did not advance through the range");
          }
          yield { type: "stamp", stamp: fromNanoSec(reached - 1n) };
          from = reached;
        }
        if (!follow) {
          return;
        }
        await this.#headPasses(from - 1n, abort.signal);
        if (abort.signal.aborted) {
          return;
        }
      }
    } catch (error) {
      // A reader that aborts during a request ends the read; the request fails because of it.
      if (args.abort?.aborted === true) {
        return;
      }
      throw error;
    } finally {
      args.abort?.removeEventListener("abort", stop);
      abort.abort();
    }
  }

  public async getBackfillMessages(
    args: GetBackfillMessagesArgs,
  ): Promise<MessageEvent<Uint8Array>[]> {
    const topics = this.#requested(args.topics);
    if (topics.length === 0) {
      return [];
    }
    const response = await this.#get(
      "backfill",
      {
        topics: topics.join(","),
        at: String(toNanoSec(args.time)),
        ...this.#pinned(),
      },
      args.abortSignal,
    );
    const events: MessageEvent<Uint8Array>[] = [];
    for await (const item of this.#messages(response)) {
      if (item.type === "event") {
        events.push(item.event);
      }
    }
    return events;
  }

  public async getLiveBounds(): Promise<LiveBounds> {
    const head = (await (await this.#get("head", {})).json()) as Head;
    const bounds = {
      start: fromNanoSec(BigInt(head.start)),
      end: fromNanoSec(BigInt(head.head)),
      held: head.held,
    };
    // Reads without a start then begin in the current window, not at the session's first start,
    // whose data the service no longer buffers.
    if (!this.#start || compare(bounds.start, this.#start) > 0) {
      this.#start = bounds.start;
    }
    if (!this.#end || compare(bounds.end, this.#end) > 0) {
      this.#end = bounds.end;
      for (const wake of [...this.#headWaiters]) {
        wake();
      }
    }
    return bounds;
  }

  public getStart(): Time | undefined {
    return this.#start;
  }

  public getEnd(): Time | undefined {
    return this.#end;
  }

  /**
   * Waits until the live head passes `reached`, or until `signal` aborts. The player calls
   * `getLiveBounds()` on every poll, which moves the head.
   */
  async #headPasses(reached: bigint, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && (this.#end == undefined || toNanoSec(this.#end) <= reached)) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.#headWaiters.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        this.#headWaiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
  }

  /** The topics of a selection that the service serves, in a stable order. */
  #requested(selection: TopicSelection): string[] {
    return [...selection.keys()].filter((topic) => this.#topics.has(topic)).sort();
  }

  #pinned(): Record<string, string> {
    return this.#snapshot != undefined ? { snapshot: this.#snapshot } : {};
  }

  async *#messages(
    response: Response,
  ): AsyncGenerator<
    { type: "event"; event: MessageEvent<Uint8Array> } | { type: "next"; next: bigint }
  > {
    const channels = new Map<number, { topic: string; schemaName: string }>();
    const schemas = new Map<number, string>();
    for await (const record of mcapRecords(response)) {
      switch (record.type) {
        case "Schema":
          schemas.set(record.id, record.name);
          break;
        case "Channel":
          channels.set(record.id, {
            topic: record.topic,
            schemaName: schemas.get(record.schemaId) ?? "",
          });
          break;
        case "Message": {
          const channel = channels.get(record.channelId);
          if (!channel) {
            throw new Error(`A playback message names unknown channel ${record.channelId}`);
          }
          yield {
            type: "event",
            event: {
              topic: channel.topic,
              schemaName: channel.schemaName,
              receiveTime: fromNanoSec(record.logTime),
              publishTime: fromNanoSec(record.publishTime),
              message: record.data,
              sizeInBytes: record.data.byteLength,
            },
          };
          break;
        }
        case "Metadata": {
          const next = record.name === "playback" ? record.metadata.get("next") : undefined;
          if (next != undefined) {
            yield { type: "next", next: BigInt(next) };
          }
          break;
        }
        default:
          break;
      }
    }
  }

  async #get(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    const search = new URLSearchParams(query).toString();
    const url = `${this.#url}/${path}${search ? `?${search}` : ""}`;
    for (let attempt = 1; ; ++attempt) {
      const response = await this.#fetch(url, {
        signal,
        credentials: "omit",
        cache: "no-store",
      });
      if (response.ok) {
        return response;
      }
      const reason = await response
        .json()
        .then((body: unknown) => (body as { error?: string }).error)
        .catch(() => undefined);
      if (response.status === 503 && attempt < ATTEMPTS) {
        await wait(RETRY_DELAY_MS * attempt, signal);
        continue;
      }
      throw new PlaybackRequestError(response.status, describe(response.status, reason));
    }
  }
}

function describe(status: number, reason: string | undefined): string {
  switch (status) {
    case 410:
      return "The data snapshot of this time range expired. Open the range again from its link.";
    case 409:
      return "The time range passes the newest live data.";
    case 503:
      return "The telemetry lake is busy. Try again in a moment.";
    default:
      return `Telemetry playback answered ${status}${reason ? `: ${reason}` : ""}`;
  }
}
