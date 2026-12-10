// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 KonboiOne
// SPDX-License-Identifier: MPL-2.0

import { Button } from "@mui/material";
import { useCallback } from "react";
import { makeStyles } from "tss-react/mui";

import { subtract, toNanoSec } from "@lichtblick/rostime";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { Player } from "@lichtblick/suite-base/players/types";

/** How close to the live end playback counts as live. */
export const LIVE_EDGE_NS = 2_000_000_000n;

const selectIsLive = (ctx: MessagePipelineContext) => ctx.playerState.activeData?.isLive === true;
const selectAtLiveEdge = (ctx: MessagePipelineContext) => {
  const data = ctx.playerState.activeData;
  return (
    data?.isPlaying === true && toNanoSec(subtract(data.endTime, data.currentTime)) <= LIVE_EDGE_NS
  );
};
const selectSetSpeed = (ctx: MessagePipelineContext) => ctx.setPlaybackSpeed;

const useStyles = makeStyles()((theme) => ({
  button: {
    minWidth: 0,
    padding: theme.spacing(0, 1),
    fontWeight: theme.typography.fontWeightBold,
    whiteSpace: "nowrap",
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: "50%",
    marginRight: theme.spacing(0.75),
    backgroundColor: "currentColor",
  },
}));

type GoLiveButtonProps = Readonly<{
  play: NonNullable<Player["startPlayback"]>;
  seek: NonNullable<Player["seekPlayback"]>;
  getTimeInfo: () => { endTime?: { sec: number; nsec: number } };
}>;

/**
 * In a live session: shows LIVE while playback follows the live end, and otherwise a button that
 * returns to it at normal speed.
 */
export function GoLiveButton({
  play,
  seek,
  getTimeInfo,
}: GoLiveButtonProps): React.JSX.Element | ReactNull {
  const { classes } = useStyles();
  const isLive = useMessagePipeline(selectIsLive);
  const atLiveEdge = useMessagePipeline(selectAtLiveEdge);
  const setSpeed = useMessagePipeline(selectSetSpeed);

  const goLive = useCallback(() => {
    const { endTime } = getTimeInfo();
    if (endTime) {
      seek(endTime);
    }
    setSpeed?.(1);
    play();
  }, [getTimeInfo, play, seek, setSpeed]);

  if (!isLive) {
    return ReactNull;
  }

  return (
    <Button
      size="small"
      variant={atLiveEdge ? "text" : "outlined"}
      color={atLiveEdge ? "error" : "inherit"}
      className={classes.button}
      onClick={atLiveEdge ? undefined : goLive}
      disableRipple={atLiveEdge}
      title={atLiveEdge ? "Showing live data" : "Go to the newest data"}
      data-testid="go-live-button"
    >
      {atLiveEdge && <span className={classes.dot} />}
      {atLiveEdge ? "LIVE" : "Go live"}
    </Button>
  );
}
