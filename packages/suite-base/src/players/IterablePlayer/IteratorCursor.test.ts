// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { Time } from "@lichtblick/rostime";

import type { IteratorResult } from "./IIterableSource";
import { IteratorCursor } from "./IteratorCursor";

const message = (time: Time): IteratorResult => ({
  type: "message-event",
  msgEvent: {
    topic: "/a",
    schemaName: "test",
    receiveTime: time,
    message: {},
    sizeInBytes: 0,
  },
});

describe("IteratorCursor", () => {
  it("returns a batch at a stamp without waiting for the next result", async () => {
    // A live source waits for new data after it reports the time it read up to.
    let release = () => {};
    const newData = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read: IteratorResult[] = [
      message({ sec: 1, nsec: 0 }),
      { type: "stamp", stamp: { sec: 1, nsec: 5_000_000 } },
    ];
    const later = message({ sec: 1, nsec: 10_000_000 });
    async function* source() {
      yield* read;
      await newData;
      yield later;
    }
    const cursor = new IteratorCursor(source());

    // Both results are within one 17 ms batch, but the batch ends at the stamp.
    await expect(cursor.nextBatch(17)).resolves.toEqual(read);
    release();
    await expect(cursor.nextBatch(17)).resolves.toEqual([later]);
    await expect(cursor.nextBatch(17)).resolves.toBeUndefined();
  });
});
