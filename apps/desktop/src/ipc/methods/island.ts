import { DesktopIslandSnapshotSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopIsland from "../../window/DesktopIsland.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const publishIslandSnapshot = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.ISLAND_PUBLISH_SNAPSHOT_CHANNEL,
  payload: DesktopIslandSnapshotSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.island.publishSnapshot")(function* (snapshot) {
    const island = yield* DesktopIsland.DesktopIsland;
    yield* island.publishSnapshot(snapshot);
  }),
});

export const resetIslandPosition = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.ISLAND_MAIN_RESET_POSITION_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.island.resetPosition")(function* () {
    const island = yield* DesktopIsland.DesktopIsland;
    if (island.resetPosition) {
      yield* island.resetPosition;
    }
  }),
});
