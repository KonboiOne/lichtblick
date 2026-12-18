/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import { PlayerStateActiveData } from "@lichtblick/suite-base/players/types";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import { GoLiveButton } from "./GoLiveButton";

const END = { sec: 100, nsec: 0 };

function renderButton(activeData: Partial<PlayerStateActiveData>) {
  const play = jest.fn();
  const seek = jest.fn();
  render(
    <ThemeProvider isDark={false}>
      <MockMessagePipelineProvider endTime={END} activeData={activeData}>
        <GoLiveButton play={play} seek={seek} getTimeInfo={() => ({ endTime: END })} />
      </MockMessagePipelineProvider>
    </ThemeProvider>,
  );
  return { play, seek };
}

describe("GoLiveButton", () => {
  it("is hidden when the session is not live", () => {
    renderButton({ isPlaying: true, currentTime: END, endTime: END });
    expect(screen.queryByTestId("go-live-button")).not.toBeInTheDocument();
  });

  it("shows LIVE while playing near the live end", () => {
    const { play, seek } = renderButton({
      isLive: true,
      isPlaying: true,
      currentTime: { sec: 98, nsec: 500_000_000 },
      endTime: END,
    });
    fireEvent.click(screen.getByTestId("go-live-button"));
    expect(screen.getByTestId("go-live-button")).toHaveTextContent("LIVE");
    expect(play).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();
  });

  it.each([
    ["paused at the end", { isPlaying: false, currentTime: END }],
    ["playing behind the end", { isPlaying: true, currentTime: { sec: 90, nsec: 0 } }],
  ])("returns to the live end when %s", (_name, state) => {
    const { play, seek } = renderButton({ isLive: true, endTime: END, ...state });
    const button = screen.getByTestId("go-live-button");
    expect(button).toHaveTextContent("Go live");
    fireEvent.click(button);
    expect(seek).toHaveBeenCalledWith(END);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
