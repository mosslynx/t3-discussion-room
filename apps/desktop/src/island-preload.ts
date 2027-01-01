import type {
  DesktopIslandAction,
  DesktopIslandLayout,
  DesktopIslandSnapshot,
} from "@t3tools/contracts/ipc";
import { contextBridge, ipcRenderer } from "electron";

import {
  ISLAND_BEGIN_DRAG_CHANNEL,
  ISLAND_CONTEXT_MENU_CHANNEL,
  ISLAND_END_DRAG_CHANNEL,
  ISLAND_LAYOUT_CHANNEL,
  ISLAND_OVERLAY_ACTION_CHANNEL,
  ISLAND_RESET_POSITION_CHANNEL,
  ISLAND_SET_HIT_TEST_CHANNEL,
  ISLAND_SNAPSHOT_CHANNEL,
  ISLAND_SURFACE_METRICS_CHANNEL,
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
  onLayout: (listener: (layout: DesktopIslandLayout) => void) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, layout: unknown) => {
      if (typeof layout !== "object" || layout === null) return;
      listener(layout as DesktopIslandLayout);
    };
    ipcRenderer.on(ISLAND_LAYOUT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(ISLAND_LAYOUT_CHANNEL, wrappedListener);
    };
  },
  sendAction: (action: DesktopIslandAction) => {
    ipcRenderer.send(ISLAND_OVERLAY_ACTION_CHANNEL, action);
  },
  setHitTest: (interactive: boolean) => {
    ipcRenderer.send(ISLAND_SET_HIT_TEST_CHANNEL, interactive);
  },
  beginDrag: () => {
    ipcRenderer.send(ISLAND_BEGIN_DRAG_CHANNEL);
  },
  endDrag: () => {
    ipcRenderer.send(ISLAND_END_DRAG_CHANNEL);
  },
  reportSurfaceMetrics: (metrics: { width: number; height: number }) => {
    ipcRenderer.send(ISLAND_SURFACE_METRICS_CHANNEL, metrics);
  },
  resetPosition: () => {
    ipcRenderer.send(ISLAND_RESET_POSITION_CHANNEL);
  },
  showContextMenu: () => {
    ipcRenderer.send(ISLAND_CONTEXT_MENU_CHANNEL);
  },
});
