// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { filterMap } from "@lichtblick/den/collection";
import { Immutable } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { Bounds1D } from "@lichtblick/suite-base/components/TimeBasedChart/types";
import { PlayerState } from "@lichtblick/suite-base/players/types";

import {
  CsvDataset,
  GetViewportDatasetsResult,
  HandlePlayerStateResult,
  IDatasetsBuilder,
  SeriesConfigKey,
  SeriesItem,
} from "./IDatasetsBuilder";
import { CurrentFrameSeriesItem } from "./types";
import { buildViewportDatasets, lastMatchingTopic, setSeries } from "./utils";
import { resolveChartDatum } from "../utils/datum";
import { mathFunctionFor } from "../utils/mathFunctions";

export class IndexDatasetsBuilder implements IDatasetsBuilder {
  #seriesByKey = new Map<SeriesConfigKey, CurrentFrameSeriesItem>();

  #range?: Bounds1D;

  public handlePlayerState(state: Immutable<PlayerState>): HandlePlayerStateResult | undefined {
    const activeData = state.activeData;
    if (!activeData) {
      return;
    }

    const msgEvents = activeData.messages;
    if (msgEvents.length === 0) {
      // When there are no new messages we keep returning the same bounds as before since our
      // datasets have not changed.
      return {
        range: this.#range,
        datasetsChanged: false,
      };
    }

    let datasetsChanged = false;
    for (const series of this.#seriesByKey.values()) {
      const mathFn = mathFunctionFor(series.parsed);

      const msgEvent = lastMatchingTopic(msgEvents, series.parsed.topicName);
      if (!msgEvent) {
        continue;
      }

      // If there is an input message for the series, we consider the datasets changed regardless of
      // how many points might be produced.
      datasetsChanged = true;

      const items = simpleGetMessagePathDataItems(msgEvent, series.parsed);
      const pathItems = filterMap(items, (item, idx) => {
        const datum = resolveChartDatum(item, mathFn);
        if (!datum) {
          return;
        }

        return {
          x: idx,
          y: datum.y,
          receiveTime: msgEvent.receiveTime,
          value: datum.value,
        };
      });

      series.dataset.data = pathItems;
    }

    if (datasetsChanged || !this.#range) {
      this.#updateRange();
    }

    return {
      range: this.#range,
      datasetsChanged,
    };
  }

  public setSeries(series: Immutable<SeriesItem[]>): void {
    this.#seriesByKey = setSeries(this.#seriesByKey, series);
    // Visibility can change while playback is paused and the next frame is empty.
    if (this.#range) {
      this.#updateRange();
    }
  }

  #updateRange(): void {
    // Visible series retain their data across frames that only carry other topics.
    let max = 0;
    for (const series of this.#seriesByKey.values()) {
      if (series.enabled) {
        max = Math.max(max, series.dataset.data.length - 1);
      }
    }
    this.#range = { min: 0, max };
  }

  // We don't use the viewport because we do not do any downsampling on the assumption that
  // one message won't produce so many points that we need to downsample.
  //
  // If that assumption changes then downsampling can be revisited.
  public async getViewportDatasets(): Promise<GetViewportDatasetsResult> {
    return buildViewportDatasets(this.#seriesByKey);
  }

  public async getCsvData(): Promise<CsvDataset[]> {
    const datasets: CsvDataset[] = [];
    for (const series of this.#seriesByKey.values()) {
      if (!series.enabled) {
        continue;
      }

      datasets.push({
        label: series.messagePath,
        data: series.dataset.data,
      });
    }

    return datasets;
  }
}
