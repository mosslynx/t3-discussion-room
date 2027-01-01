import type { DesktopIslandAction, DesktopIslandSnapshot } from "@t3tools/contracts/ipc";
import { contextBridge, ipcRenderer } from "electron";

import {
  ISLAND_CONTEXT_MENU_CHANNEL,
  ISLAND_END_DRAG_CHANNEL,
  ISLAND_MOVE_WINDOW_CHANNEL,
  ISLAND_OVERLAY_ACTION_CHANNEL,
  ISLAND_RESET_POSITION_CHANNEL,
  ISLAND_SET_HIT_TEST_CHANNEL,
  ISLAND_SNAPSHOT_CHANNEL,
} from "./ipc/channels.ts";

contextBridge.exposeInMainWorld("islandPreload", {
  onSnapshot: (listener: (snapshot: DesktopIslandSnapshot) => void) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
      if (typeof snapshot !== "object" || snapshot === null) return;
      listener(snapshot as DesktopIslandSnapshot);
    };
    ipcRenderer.on(ISLAND_SNAPSHOT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(ISLAND_SNAPSHOT_CHANNEL, wrappedListener);
    };
  },
  sendAction: (action: DesktopIslandAction) => {
    ipcRenderer.send(ISLAND_OVERLAY_ACTION_CHANNEL, action);
  },
  setHitTest: (interactive: boolean) => {
    ipcRenderer.send(ISLAND_SET_HIT_TEST_CHANNEL, interactive);
  },
  moveWindow: (screenX: number, screenY: number) => {
    ipcRenderer.send(ISLAND_MOVE_WINDOW_CHANNEL, { x: screenX, y: screenY });
  },
  endDrag: (screenX: number, screenY: number) => {
    ipcRenderer.send(ISLAND_END_DRAG_CHANNEL, { x: screenX, y: screenY });
  },
  resetPosition: () => {
    ipcRenderer.send(ISLAND_RESET_POSITION_CHANNEL);
  },
  showContextMenu: () => {
    ipcRenderer.send(ISLAND_CONTEXT_MENU_CHANNEL);
  },
});
