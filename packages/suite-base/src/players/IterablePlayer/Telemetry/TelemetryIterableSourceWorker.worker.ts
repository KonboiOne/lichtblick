// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import * as Comlink from "@lichtblick/comlink";
import { IterableSourceInitializeArgs } from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import { WorkerSerializedIterableSourceWorker } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSourceWorker";

import { TelemetryIterableSource } from "./TelemetryIterableSource";

export function initialize(
  args: IterableSourceInitializeArgs,
): WorkerSerializedIterableSourceWorker {
  if (!args.url) {
    throw new Error("url required");
  }
  const source = new TelemetryIterableSource({
    url: args.url,
    from: args.params?.from,
    to: args.params?.to,
    live: args.params?.live === "1",
  });
  return Comlink.proxy(new WorkerSerializedIterableSourceWorker(source));
}

Comlink.expose(initialize);
