// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { fromRFC3339String } from "@lichtblick/rostime";

import { parseTelemetrySession, validTelemetryUrl } from "./KonboiTelemetryDataSourceFactory";

const REMOTE = { allowLocal: false };
const LOCAL = { allowLocal: true };
const SERVICE = "https://telemetry-playback.mouse-cordylus.ts.net/v1/vehicles/hm0011";

describe("konboi-telemetry data source URL", () => {
  it("accepts only a vehicle of the playback service over HTTPS", () => {
    expect(validTelemetryUrl(SERVICE, REMOTE)).toBe(true);
    expect(
      validTelemetryUrl(
        "https://telemetry-playback-staging.tailnet.ts.net/v1/vehicles/HM_1",
        REMOTE,
      ),
    ).toBe(true);

    for (const url of [
      "http://telemetry-playback.mouse-cordylus.ts.net/v1/vehicles/hm0011",
      "https://telemetry-playback.mouse-cordylus.ts.net:8443/v1/vehicles/hm0011",
      "https://telemetry-mcp.mouse-cordylus.ts.net/v1/vehicles/hm0011",
      "https://telemetry-playback.mouse-cordylus.ts.net.evil.test/v1/vehicles/hm0011",
      "https://user:pass@telemetry-playback.mouse-cordylus.ts.net/v1/vehicles/hm0011",
      `${SERVICE}?topics=/a`,
      `${SERVICE}#x`,
      `${SERVICE}/messages`,
      "https://telemetry-playback.mouse-cordylus.ts.net/v1/vehicles/hm%2F0011",
      "https://telemetry-playback.mouse-cordylus.ts.net/v1/vehicles/",
      "http://localhost:8080/v1/vehicles/hm0011",
      "not a url",
    ]) {
      expect(validTelemetryUrl(url, REMOTE)).toBe(false);
    }
  });

  it("accepts a local service only when allowed", () => {
    expect(validTelemetryUrl("http://localhost:8080/v1/vehicles/hm0011", LOCAL)).toBe(true);
    expect(validTelemetryUrl("http://127.0.0.1:8080/v1/vehicles/hm0011", LOCAL)).toBe(true);
    expect(validTelemetryUrl("http://example.test:8080/v1/vehicles/hm0011", LOCAL)).toBe(false);
  });
});

describe("konboi-telemetry session", () => {
  it("opens live and multi-hour historical sessions", () => {
    expect(parseTelemetrySession({ url: SERVICE, live: "1" }, REMOTE)).toEqual({
      url: SERVICE,
      vehicle: "hm0011",
      live: true,
    });
    expect(
      parseTelemetrySession(
        {
          url: SERVICE,
          from: "2026-12-10T08:00:00Z",
          to: "2026-12-10T16:00:00Z",
        },
        REMOTE,
      ),
    ).toEqual({
      url: SERVICE,
      vehicle: "hm0011",
      live: false,
      from: fromRFC3339String("2026-12-10T08:00:00Z"),
      to: fromRFC3339String("2026-12-10T16:00:00Z"),
    });
  });

  it.each([
    [{ live: "1" }, "Invalid telemetry playback URL"],
    [{ url: SERVICE }, "Give either"],
    [{ url: SERVICE, live: "true" }, "Give either"],
    [{ url: SERVICE, live: "1", from: "2026-12-10T08:00:00Z" }, "Give either"],
    [{ url: SERVICE, from: "2026-12-10T08:00:00Z" }, "Give either"],
    [{ url: SERVICE, from: "yesterday", to: "2026-12-10T08:00:00Z" }, "RFC 3339"],
    [
      {
        url: SERVICE,
        from: "2026-12-10T08:00:00Z",
        to: "2026-12-10T08:00:00Z",
      },
      "positive",
    ],
    [
      {
        url: SERVICE,
        from: "2026-12-10T08:00:00Z",
        to: "2026-12-10T07:59:59Z",
      },
      "positive",
    ],
  ])("refuses %j", (params, message) => {
    expect(() => parseTelemetrySession(params, REMOTE)).toThrow(message);
  });
});
