/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { Time, compare, fromSec, toSec } from "@lichtblick/rostime";
import { MessageEvent, PlayerState } from "@lichtblick/suite-base/players/types";

import {
  GetBackfillMessagesArgs,
  IDeserializedIterableSource,
  Initialization,
  IteratorResult,
  LiveBounds,
  MessageIteratorArgs,
} from "./IIterableSource";
import { IterablePlayer } from "./IterablePlayer";

const TOPIC = "/t";

/**
 * A live source with a message every 100 ms. Like the playback service, it serves messages only
 * up to the end it last reported.
 */
class LiveTestSource implements IDeserializedIterableSource {
  public readonly sourceType = "deserialized";
  public bounds: LiveBounds;
  public live: Initialization["live"] = { pollMs: 5 };
  public readonly iterators: { start?: Time; end?: Time }[] = [];
  readonly #messages: MessageEvent[];

  public constructor(start: number, end: number, last: number) {
    this.bounds = { start: fromSec(start), end: fromSec(end), held: false };
    this.#messages = [];
    for (let tenth = start * 10; tenth <= last * 10; ++tenth) {
      this.#messages.push({
        topic: TOPIC,
        schemaName: "S",
        receiveTime: fromSec(tenth / 10),
        message: { tenth },
        sizeInBytes: 1,
      });
    }
  }

  public async initialize(): Promise<Initialization> {
    return {
      start: this.bounds.start,
      end: this.bounds.end,
      topics: [{ name: TOPIC, schemaName: "S" }],
      topicStats: new Map(),
      profile: undefined,
      alerts: [],
      datatypes: new Map(),
      publishersByTopic: new Map(),
      live: this.live,
    };
  }

  public async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult>> {
    this.iterators.push({ start: args.start, end: args.end });
    const end = args.end ?? this.bounds.end;
    for (const msgEvent of this.#messages) {
      if (args.start && compare(msgEvent.receiveTime, args.start) < 0) {
        continue;
      }
      if (
        compare(msgEvent.receiveTime, end) > 0 ||
        compare(msgEvent.receiveTime, this.bounds.end) > 0
      ) {
        return;
      }
      yield { type: "message-event", msgEvent };
    }
  }

  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    const before = this.#messages.filter((m) => compare(m.receiveTime, args.time) <= 0);
    return before.length > 0 ? [before.at(-1)!] : [];
  }

  public async getLiveBounds(): Promise<LiveBounds> {
    return this.bounds;
  }
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 400; ++attempt) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function open(source: LiveTestSource) {
  const player = new IterablePlayer({
    source,
    sourceId: "test",
    enablePreload: false,
  });
  const states: PlayerState[] = [];
  const received: number[] = [];
  player.setListener(async (state) => {
    states.push(state);
    for (const event of state.activeData?.messages ?? []) {
      received.push((event.message as { tenth: number }).tenth);
    }
  });
  player.setSubscriptions([{ topic: TOPIC }]);
  player.setPlaybackSpeed(5);
  const data = () => states.at(-1)?.activeData;
  const at = (seconds: number) => {
    const current = data()?.currentTime;
    return current != undefined && compare(current, fromSec(seconds)) >= 0;
  };
  return { player, states, received, data, at };
}

describe("IterablePlayer in a live session", () => {
  it("opens at the live end, plays, and follows the end as it grows", async () => {
    const source = new LiveTestSource(0, 10, 20);
    const { player, received, data, at } = open(source);

    await until(
      () => data()?.isPlaying === true && at(10) && received.length > 0,
      "playback at the end",
    );
    expect(data()?.isLive).toBe(true);
    // The seek to the end shows the newest message.
    expect(received).toEqual([100]);

    source.bounds = { ...source.bounds, end: fromSec(11) };
    await until(() => at(11), "the first growth");
    source.bounds = { ...source.bounds, end: fromSec(12.5) };
    await until(() => at(12.5), "the second growth");

    // Every message after the end, once each, and playback still waits at the end.
    expect(received).toEqual(Array.from({ length: 26 }, (_, idx) => 100 + idx));
    expect(data()?.isPlaying).toBe(true);
    expect(toSec(data()!.endTime)).toBe(12.5);
    // Each read stopped at the end known when it started.
    const ends = source.iterators.map((it) => (it.end ? toSec(it.end) : undefined));
    expect(ends).toEqual(expect.arrayContaining([11, 12.5]));
    expect(ends).not.toContain(undefined);

    player.close();
    await player.isClosed;
  });

  it("catches up when the end jumps ahead of playback that follows it", async () => {
    const source = new LiveTestSource(0, 10, 40);
    const { player, received, data, at } = open(source);
    await until(() => data()?.isPlaying === true && at(10), "playback at the end");

    // Thirty seconds at once: at 5x, playing them would outlast the wait.
    source.bounds = { ...source.bounds, end: fromSec(40) };
    await until(() => at(39), "playback within a second of the end");
    // It skipped no message.
    expect(received).toEqual(Array.from({ length: received.length }, (_, idx) => 100 + idx));

    player.close();
    await player.isClosed;
  });

  it("stops following after a seek back, and follows again after a seek to the end", async () => {
    const source = new LiveTestSource(0, 10, 60);
    const { player, data, at } = open(source);
    await until(() => data()?.isPlaying === true && at(10), "playback at the end");
    source.bounds = { ...source.bounds, end: fromSec(11) };
    await until(() => at(11), "playback to follow the end");

    player.seekPlayback(fromSec(5));
    await until(() => data()?.isPlaying === true && !at(11), "the seek back");
    source.bounds = { ...source.bounds, end: fromSec(40) };
    await until(() => toSec(data()!.endTime) === 40, "the end to grow");
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Playback keeps its own pace, a few seconds of data at 5x.
    expect(at(15)).toBe(false);

    player.seekPlayback(data()!.endTime);
    await until(() => at(40), "the seek to the end");
    source.bounds = { ...source.bounds, end: fromSec(60) };
    await until(() => at(59), "playback within a second of the end");

    player.close();
    await player.isClosed;
  });

  it("preserves a paused position until it expires, then seeks to the rolling start", async () => {
    const source = new LiveTestSource(0, 10, 40);
    const { player, data, at } = open(source);
    await until(() => data()?.isPlaying === true && at(10), "playback at the end");

    player.pausePlayback();
    await until(() => data()?.isPlaying === false, "the pause");
    const paused = data()!.currentTime;

    source.bounds = { start: fromSec(5), end: fromSec(15), held: false };
    await until(() => toSec(data()!.endTime) === 15, "the end to grow while paused");
    expect(toSec(data()!.startTime)).toBe(5);
    expect(data()!.currentTime).toEqual(paused);

    source.bounds = { start: fromSec(25), end: fromSec(35), held: false };
    await until(() => toSec(data()!.endTime) === 35, "the end to grow again");
    await until(() => toSec(data()!.currentTime) === 25, "the expired position to advance");
    expect(toSec(data()!.startTime)).toBe(25);
    expect(data()!.isPlaying).toBe(false);

    player.close();
    await player.isClosed;
  });

  it("warns while the live end cannot be read, then recovers", async () => {
    const source = new LiveTestSource(0, 10, 20);
    let failing = true;
    const read = source.getLiveBounds.bind(source);
    source.getLiveBounds = async () => {
      if (failing) {
        throw new Error("offline");
      }
      return await read();
    };
    const { player, states } = open(source);
    const alerts = () => states.at(-1)?.alerts?.map((a) => a.message) ?? [];

    await until(() => alerts().includes("Live data stopped updating"), "the alert");
    failing = false;
    await until(() => !alerts().includes("Live data stopped updating"), "the recovery");

    // The player logs each alert it raises.
    const warn = console.warn as jest.Mock;
    expect(
      warn.mock.calls.every(([what, id]) => what === "Player alert" && id === "live-bounds"),
    ).toBe(true);
    warn.mockClear();

    player.close();
    await player.isClosed;
  });

  it("still stops at the end of a source that is not live", async () => {
    const source = new LiveTestSource(0, 1, 1);
    source.live = undefined;
    const { player, states, data, at } = open(source);
    await until(() => states.length > 0 && data() != undefined, "initialization");
    expect(data()?.isLive).toBeUndefined();

    player.startPlayback();
    await until(() => at(1) && data()?.isPlaying === false, "playback to stop at the end");

    player.close();
    await player.isClosed;
  });
});
