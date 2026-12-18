// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { Time, fromRFC3339String, toNanoSec } from "@lichtblick/rostime";
import {
  IDataSourceFactory,
  DataSourceFactoryInitializeArgs,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { IterablePlayer } from "@lichtblick/suite-base/players/IterablePlayer";
import { WorkerSerializedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource";
import { Player } from "@lichtblick/suite-base/players/types";

const PATH = /^\/v1\/vehicles\/([A-Za-z0-9_-]{1,128})$/;
// The playback service's Tailscale name, `telemetry-playback[-<suffix>].<tailnet>.ts.net`.
const HOST = /^telemetry-playback(?:-[a-z0-9-]+)?\.[a-z0-9-]+\.ts\.net$/;
const MAX_PRELOAD_SPAN_NS = 3600n * 1_000_000_000n;

type UrlOptions = {
  /** Also accept a service on localhost over HTTP. By default, only in a development build. */
  allowLocal?: boolean;
};

/** Whether `value` is a vehicle URL of the Konboi telemetry playback service. */
export function validTelemetryUrl(
  value: string,
  { allowLocal = process.env.NODE_ENV === "development" }: UrlOptions = {},
): boolean {
  try {
    const url = new URL(value);
    const service = url.protocol === "https:" && url.port === "" && HOST.test(url.hostname);
    const local =
      allowLocal &&
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    return (
      (service || local) &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      PATH.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export type TelemetrySession =
  | { url: string; vehicle: string; live: true }
  | { url: string; vehicle: string; live: false; from: Time; to: Time };

/**
 * Reads a session from the `ds.*` parameters: `url`, and either `live=1` or an RFC 3339 `from`
 * and `to`.
 */
export function parseTelemetrySession(
  params: Record<string, string | undefined>,
  options: UrlOptions = {},
): TelemetrySession {
  const { url, live, from, to } = params;
  if (url == undefined || !validTelemetryUrl(url, options)) {
    throw new Error("Invalid telemetry playback URL");
  }
  const vehicle = PATH.exec(new URL(url).pathname)![1]!;
  if (live != undefined) {
    if (live !== "1" || from != undefined || to != undefined) {
      throw new Error("Give either live=1, or from and to");
    }
    return { url, vehicle, live: true };
  }
  if (from == undefined || to == undefined) {
    throw new Error("Give either live=1, or from and to");
  }
  const start = fromRFC3339String(from);
  const end = fromRFC3339String(to);
  if (!start || !end) {
    throw new Error("from and to must be RFC 3339 times");
  }
  const span = toNanoSec(end) - toNanoSec(start);
  if (span <= 0n) {
    throw new Error("The time range must be positive");
  }
  return { url, vehicle, live: false, from: start, to: end };
}

export default class KonboiTelemetryDataSourceFactory implements IDataSourceFactory {
  public id = "konboi-telemetry";
  public type: IDataSourceFactory["type"] = "connection";
  public displayName = "Konboi telemetry";
  public hidden = true;
  public formConfig = {
    fields: [
      {
        id: "url",
        label: "Vehicle playback URL",
        validate: (value: string): Error | undefined =>
          validTelemetryUrl(value) ? undefined : new Error("Enter a telemetry playback URL"),
      },
    ],
  };

  public initialize(args: DataSourceFactoryInitializeArgs): Player | undefined {
    if (args.params?.url == undefined) {
      return;
    }
    const session = parseTelemetrySession(args.params);

    const initWorker = () =>
      new Worker(
        // foxglove-depcheck-used: babel-plugin-transform-import-meta
        new URL(
          "@lichtblick/suite-base/players/IterablePlayer/Telemetry/TelemetryIterableSourceWorker.worker",
          import.meta.url,
        ),
      );
    const source = new WorkerSerializedIterableSource({
      initWorker,
      initArgs: {
        url: session.url,
        params: session.live
          ? { live: "1" }
          : {
              from: String(toNanoSec(session.from)),
              to: String(toNanoSec(session.to)),
            },
      },
    });

    return new IterablePlayer({
      source,
      name: session.vehicle,
      metricsCollector: args.metricsCollector,
      urlParams: session.live
        ? { url: session.url, live: "1" }
        : { url: session.url, from: args.params.from!, to: args.params.to! },
      sourceId: this.id,
      enablePreload:
        !session.live && toNanoSec(session.to) - toNanoSec(session.from) <= MAX_PRELOAD_SPAN_NS,
      readAheadDuration: { sec: 10, nsec: 0 },
    });
  }
}
