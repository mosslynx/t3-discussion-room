import {
  DesktopIslandActionSchema,
  type DesktopIslandAction,
  type DesktopIslandDockEdge,
  type DesktopIslandHorizontalAlign,
  type DesktopIslandLayout,
  type DesktopIslandSnapshot,
} from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  ISLAND_ACTION_CHANNEL,
  ISLAND_BEGIN_DRAG_CHANNEL,
  ISLAND_CONTEXT_MENU_CHANNEL,
  ISLAND_END_DRAG_CHANNEL,
  ISLAND_LAYOUT_CHANNEL,
  ISLAND_OVERLAY_ACTION_CHANNEL,
  ISLAND_RESET_POSITION_CHANNEL,
  ISLAND_SET_HIT_TEST_CHANNEL,
  ISLAND_SNAPSHOT_CHANNEL,
  ISLAND_SURFACE_METRICS_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import islandTemplate from "./island.html?raw";

export const ISLAND_WINDOW_WIDTH = 420;
export const ISLAND_WINDOW_HEIGHT = 480;
export const ISLAND_TOP_MARGIN = 0;
export const LEFT_RIGHT_DOCK_THRESHOLD = 20;
export const TOP_DOCK_THRESHOLD = 18;
export const TOP_CENTER_SNAP_THRESHOLD = 24;
const ISLAND_DRAG_POLL_MS = 16;

export interface IslandPillSize {
  readonly width: number;
  readonly height: number;
}

export const DEFAULT_ISLAND_PILL_SIZE: IslandPillSize = {
  width: 210,
  height: 34,
};

export type IslandDisplayWorkArea = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

export interface ResolveIslandPlacementInput {
  readonly rawPillX: number;
  readonly rawPillY: number;
  readonly pillSize: IslandPillSize;
  readonly displays: ReadonlyArray<IslandDisplayWorkArea>;
  readonly primaryWorkArea: IslandDisplayWorkArea;
  readonly snapEdges: boolean;
}

export interface ResolvedIslandPlacement {
  readonly x: number;
  readonly y: number;
  readonly dock: DesktopIslandDockEdge;
  readonly hAlign: DesktopIslandHorizontalAlign;
  readonly pillX: number;
  readonly pillY: number;
}

const DEFAULT_WORK_AREA: IslandDisplayWorkArea = {
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
};

const SurfaceMetricsSchema = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
});

const decodeIslandAction = Schema.decodeUnknownOption(DesktopIslandActionSchema);
const decodeSurfaceMetrics = Schema.decodeUnknownOption(SurfaceMetricsSchema);

const { logWarning } = makeComponentLogger("desktop-island");

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampPillSize(size: IslandPillSize): IslandPillSize {
  return {
    width: Math.round(clamp(size.width, 32, ISLAND_WINDOW_WIDTH)),
    height: Math.round(clamp(size.height, 24, ISLAND_WINDOW_HEIGHT)),
  };
}

function moveIslandWindow(target: Electron.BrowserWindow, x: number, y: number): void {
  if (typeof target.setBounds === "function") {
    target.setBounds({ x, y, width: ISLAND_WINDOW_WIDTH, height: ISLAND_WINDOW_HEIGHT }, false);
  } else {
    target.setPosition(x, y, false);
  }
}

function pointToRectDistanceSquared(px: number, py: number, rect: IslandDisplayWorkArea): number {
  const cx = clamp(px, rect.x, rect.x + rect.width);
  const cy = clamp(py, rect.y, rect.y + rect.height);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function findClosestDisplayWorkArea(
  anchorX: number,
  anchorY: number,
  displays: ReadonlyArray<IslandDisplayWorkArea>,
  primaryWorkArea: IslandDisplayWorkArea,
): IslandDisplayWorkArea {
  if (displays.length === 0) return primaryWorkArea;
  let best = displays[0] ?? primaryWorkArea;
  let bestDistance = pointToRectDistanceSquared(anchorX, anchorY, best);
  for (const display of displays.slice(1)) {
    const distance = pointToRectDistanceSquared(anchorX, anchorY, display);
    if (distance < bestDistance) {
      best = display;
      bestDistance = distance;
    }
  }
  return best;
}

export function pillOffsetInWindow(
  hAlign: DesktopIslandHorizontalAlign,
  pillWidth: number,
): number {
  if (hAlign === "left") return 0;
  if (hAlign === "right") return Math.max(0, ISLAND_WINDOW_WIDTH - pillWidth);
  return Math.round((ISLAND_WINDOW_WIDTH - pillWidth) / 2);
}

export function resolveIslandPlacement(
  input: ResolveIslandPlacementInput,
): ResolvedIslandPlacement {
  const pillSize = clampPillSize(input.pillSize);
  const target = findClosestDisplayWorkArea(
    input.rawPillX + pillSize.width / 2,
    input.rawPillY + 18,
    input.displays,
    input.primaryWorkArea,
  );
  let pillX = clamp(
    Math.round(input.rawPillX),
    target.x,
    target.x + Math.max(0, target.width - pillSize.width),
  );
  let pillY = clamp(
    Math.round(input.rawPillY),
    target.y,
    target.y + Math.max(0, target.height - pillSize.height),
  );

  if (input.snapEdges && pillX <= target.x + LEFT_RIGHT_DOCK_THRESHOLD) {
    pillX = target.x;
    return {
      x: target.x,
      y: pillY,
      dock: "left",
      hAlign: "left",
      pillX,
      pillY,
    };
  }

  if (
    input.snapEdges &&
    pillX + pillSize.width >= target.x + target.width - LEFT_RIGHT_DOCK_THRESHOLD
  ) {
    pillX = target.x + Math.max(0, target.width - pillSize.width);
    return {
      x: target.x + Math.max(0, target.width - ISLAND_WINDOW_WIDTH),
      y: pillY,
      dock: "right",
      hAlign: "right",
      pillX,
      pillY,
    };
  }

  let dock: DesktopIslandDockEdge = "none";
  if (input.snapEdges && pillY <= target.y + TOP_DOCK_THRESHOLD) {
    pillY = target.y;
    dock = "top";
    const centerPillX = Math.round(target.x + Math.max(0, target.width - pillSize.width) / 2);
    if (Math.abs(pillX - centerPillX) <= TOP_CENTER_SNAP_THRESHOLD) {
      pillX = centerPillX;
    }
  }

  const centerOffset = pillOffsetInWindow("center", pillSize.width);
  let hAlign: DesktopIslandHorizontalAlign;
  let winX: number;
  if (pillX - centerOffset < target.x) {
    hAlign = "left";
    winX = pillX;
  } else if (pillX - centerOffset + ISLAND_WINDOW_WIDTH > target.x + target.width) {
    hAlign = "right";
    winX = pillX + pillSize.width - ISLAND_WINDOW_WIDTH;
  } else {
    hAlign = "center";
    winX = pillX - centerOffset;
  }

  return {
    x: winX,
    y: pillY,
    dock,
    hAlign,
    pillX,
    pillY,
  };
}

export function resolveDefaultIslandPlacement(
  primaryWorkArea: IslandDisplayWorkArea,
  pillSize: IslandPillSize = DEFAULT_ISLAND_PILL_SIZE,
): ResolvedIslandPlacement {
  const clampedPill = clampPillSize(pillSize);
  const x = Math.round(
    primaryWorkArea.x + Math.max(0, primaryWorkArea.width - ISLAND_WINDOW_WIDTH) / 2,
  );
  const y = primaryWorkArea.y + ISLAND_TOP_MARGIN;
  return {
    x,
    y,
    dock: "top",
    hAlign: "center",
    pillX: x + pillOffsetInWindow("center", clampedPill.width),
    pillY: y,
  };
}

export function resolvePersistedIslandPlacement(
  position: DesktopAppSettings.DesktopIslandPosition | null,
  pillSize: IslandPillSize,
  displays: ReadonlyArray<IslandDisplayWorkArea>,
  primaryWorkArea: IslandDisplayWorkArea,
): ResolvedIslandPlacement {
  if (position === null) {
    return resolveDefaultIslandPlacement(primaryWorkArea, pillSize);
  }
  const clampedPill = clampPillSize(pillSize);
  const savedAlign = position.hAlign ?? "center";
  return resolveIslandPlacement({
    rawPillX: position.x + pillOffsetInWindow(savedAlign, clampedPill.width),
    rawPillY: position.y,
    pillSize: clampedPill,
    displays,
    primaryWorkArea,
    snapEdges: position.dock !== "none",
  });
}

export function shouldShowIslandWindow(snapshot: DesktopIslandSnapshot): boolean {
  if (!snapshot.enabled) return false;
  if (
    snapshot.idleMode === "auto-hide" &&
    snapshot.runningTaskCount === 0 &&
    snapshot.attentionCount === 0 &&
    snapshot.banner === null
  ) {
    return false;
  }
  return true;
}

export function formatTrayTooltipSummary(snapshot: DesktopIslandSnapshot): string | null {
  const zh = snapshot.locale === "zh";
  if (snapshot.attentionCount > 0 && snapshot.runningTaskCount > 0) {
    return zh
      ? `${snapshot.runningTaskCount} 项任务进行中 · ${snapshot.attentionCount} 项待确认`
      : `${snapshot.runningTaskCount} running · ${snapshot.attentionCount} need attention`;
  }
  if (snapshot.attentionCount > 0) {
    return zh
      ? `${snapshot.attentionCount} 项任务待确认`
      : `${snapshot.attentionCount} ${snapshot.attentionCount === 1 ? "task needs" : "tasks need"} attention`;
  }
  if (snapshot.runningTaskCount > 0) {
    return zh
      ? `${snapshot.runningTaskCount} 项任务进行中`
      : `${snapshot.runningTaskCount} ${snapshot.runningTaskCount === 1 ? "task" : "tasks"} running`;
  }
  return null;
}

function readDisplayWorkAreas(): {
  readonly displays: ReadonlyArray<IslandDisplayWorkArea>;
  readonly primary: IslandDisplayWorkArea;
} {
  try {
    const primary = Electron.screen.getPrimaryDisplay().workArea;
    const displays = Electron.screen.getAllDisplays().map((display) => display.workArea);
    return { displays: displays.length > 0 ? displays : [primary], primary };
  } catch {
    return { displays: [DEFAULT_WORK_AREA], primary: DEFAULT_WORK_AREA };
  }
}

function buildIslandHtmlDataUrl(): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(islandTemplate)}`;
}

function islandMenuLabels(locale: DesktopIslandSnapshot["locale"]) {
  if (locale === "zh") {
    return {
      openMain: "打开主窗口",
      muteSound: "提示音静音",
      motionStyle: "动效风格",
      motionLaser: "流光激光轨 (Laser)",
      motionHalo: "全息流彩光环 (Halo)",
      motionWaveform: "声波律动刻度 (Waveform)",
      motionTelemetry: "赛博遥测扫描 (Telemetry)",
      idleCompact: "空闲时：保留迷你胶囊",
      idleAutoHide: "空闲时：自动隐藏",
      hideIsland: "隐藏灵动岛",
      quit: "退出",
    } as const;
  }
  return {
    openMain: "Open T3 Code",
    muteSound: "Mute Notification Sound",
    motionStyle: "Motion Style",
    motionLaser: "Laser Rail",
    motionHalo: "Conic Halo",
    motionWaveform: "Live Waveform & Stages",
    motionTelemetry: "Cyber Telemetry",
    idleCompact: "When idle: Compact pill",
    idleAutoHide: "When idle: Auto-hide",
    hideIsland: "Hide Dynamic Island",
    quit: "Quit",
  } as const;
}

export interface DesktopIslandPlatform {
  readonly ipcMain: Pick<Electron.IpcMain, "on" | "removeListener">;
  readonly readDisplayWorkAreas: () => {
    readonly displays: ReadonlyArray<IslandDisplayWorkArea>;
    readonly primary: IslandDisplayWorkArea;
  };
  readonly getCursorScreenPoint: () => Electron.Point;
  readonly onDisplayChanged: (listener: () => void) => () => void;
  readonly popupMenu: (
    template: readonly Electron.MenuItemConstructorOptions[],
    window: Electron.BrowserWindow,
  ) => void;
  readonly setDragInterval?: (listener: () => void, intervalMs: number) => () => void;
}

const defaultDesktopIslandPlatform: DesktopIslandPlatform = {
  ipcMain: {
    on: (channel, listener) => {
      Electron.ipcMain.on(channel, listener);
      return Electron.ipcMain;
    },
    removeListener: (channel, listener) => {
      Electron.ipcMain.removeListener(channel, listener);
      return Electron.ipcMain;
    },
  },
  readDisplayWorkAreas,
  getCursorScreenPoint: () => {
    try {
      return Electron.screen.getCursorScreenPoint();
    } catch {
      return { x: 0, y: 0 };
    }
  },
  onDisplayChanged: (listener) => {
    if (typeof Electron.screen?.on !== "function") return () => {};
    Electron.screen.on("display-added", listener);
    Electron.screen.on("display-removed", listener);
    Electron.screen.on("display-metrics-changed", listener);
    return () => {
      Electron.screen?.removeListener?.("display-added", listener);
      Electron.screen?.removeListener?.("display-removed", listener);
      Electron.screen?.removeListener?.("display-metrics-changed", listener);
    };
  },
  popupMenu: (template, window) => {
    Electron.Menu.buildFromTemplate([...template]).popup({ window });
  },
  setDragInterval: (listener, intervalMs) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- 16ms OS-cursor drag poll runs synchronously at the Electron IPC callback boundary.
    const timer = setInterval(listener, intervalMs);
    return () => {
      clearInterval(timer);
    };
  },
};

export class DesktopIsland extends Context.Service<
  DesktopIsland,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
    readonly publishSnapshot: (snapshot: DesktopIslandSnapshot) => Effect.Effect<void>;
    readonly toggleFromTray: Effect.Effect<void>;
    readonly resetPosition?: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopIsland") {}

interface ActiveIslandDrag {
  readonly startCursor: Electron.Point;
  readonly startPillX: number;
  readonly startPillY: number;
  readonly pillSize: IslandPillSize;
  lastX: number;
  lastY: number;
  stopInterval: () => void;
}

/** @public */
export const make = Effect.fn("desktop.island.make")(function* (
  platform: DesktopIslandPlatform = defaultDesktopIslandPlatform,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const tray = yield* DesktopTray.DesktopTray;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const windowMutex = yield* Semaphore.make(1);

  const startDragInterval =
    platform.setDragInterval ?? defaultDesktopIslandPlatform.setDragInterval!;

  const hookedMainWindows = new WeakSet<Electron.BrowserWindow>();
  let islandWindow: Electron.BrowserWindow | null = null;
  let islandPageLoaded = false;
  let hitTestInteractive = false;
  let lastSnapshot: DesktopIslandSnapshot | null = null;
  let islandVisible = false;
  let detachScreenListeners: (() => void) | null = null;
  let handleToggleFromTray: Effect.Effect<void> = Effect.void;
  let pillSize: IslandPillSize = DEFAULT_ISLAND_PILL_SIZE;
  let currentLayout: DesktopIslandLayout = { dock: "top", hAlign: "center" };
  let activeDrag: ActiveIslandDrag | null = null;

  const stopActiveDrag = () => {
    if (activeDrag === null) return;
    const stop = activeDrag.stopInterval;
    activeDrag = null;
    stop();
  };

  const pushLayoutToOverlay = (target: Electron.BrowserWindow, layout: DesktopIslandLayout) => {
    currentLayout = layout;
    if (target.isDestroyed() || !islandPageLoaded) return;
    target.webContents.send(ISLAND_LAYOUT_CHANNEL, layout);
  };

  const syncBackgroundThrottling = Effect.gen(function* () {
    const main = yield* electronWindow.main;
    if (Option.isNone(main) || main.value.isDestroyed()) return;
    const held = (yield* Ref.get(state.closeToTray)) || (yield* Ref.get(state.islandEnabled));
    holdBackgroundThrottlingOff(main.value.webContents, "desktop-background", held);
  });

  const setHitTest = (interactive: boolean) => {
    if (islandWindow === null || islandWindow.isDestroyed()) return;
    if (hitTestInteractive === interactive) return;
    hitTestInteractive = interactive;
    if (interactive) {
      islandWindow.setIgnoreMouseEvents(false);
    } else {
      islandWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  };

  const hideWindow = Effect.sync(() => {
    stopActiveDrag();
    islandVisible = false;
    if (islandWindow === null || islandWindow.isDestroyed()) return;
    hitTestInteractive = false;
    islandWindow.setIgnoreMouseEvents(true, { forward: true });
    islandWindow.hide();
  });

  const destroyWindow = Effect.sync(() => {
    stopActiveDrag();
    const current = islandWindow;
    islandWindow = null;
    islandPageLoaded = false;
    hitTestInteractive = false;
    islandVisible = false;
    if (current !== null && !current.isDestroyed()) {
      current.destroy();
    }
  });

  const sendActionToMain = Effect.fn("desktop.island.sendActionToMain")(function* (
    action: DesktopIslandAction,
  ) {
    if (yield* Ref.get(state.quitting)) return;
    const activatesMain = action.type === "open-target" || action.type === "open-main-window";
    if (activatesMain) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) => logWarning("failed to activate main window", { cause })),
      );
    }
    const main = yield* electronWindow.main;
    if (Option.isNone(main) || main.value.isDestroyed()) return;
    const target = main.value;
    const deliver = () => {
      if (!target.isDestroyed()) {
        target.webContents.send(ISLAND_ACTION_CHANNEL, action);
      }
    };
    if (target.webContents.isLoadingMainFrame()) {
      target.webContents.once("did-finish-load", deliver);
    } else {
      deliver();
    }
  });

  const syncTrayMenu = Effect.gen(function* () {
    const enabled = lastSnapshot?.enabled ?? (yield* Ref.get(state.islandEnabled));
    yield* tray.setIslandMenuState({
      enabled,
      visible: islandVisible,
      onToggle: () => handleToggleFromTray,
    });
  });

  const handleOverlayAction = Effect.fn("desktop.island.handleOverlayAction")(function* (
    action: DesktopIslandAction,
  ) {
    if (action.type === "hide-island") {
      yield* hideWindow;
      yield* Ref.set(state.islandEnabled, false);
      yield* syncBackgroundThrottling;
      yield* syncTrayMenu;
    }
    yield* sendActionToMain(action);
  });

  const repositionFromPersistedSettings = Effect.gen(function* () {
    if (islandWindow === null || islandWindow.isDestroyed() || activeDrag !== null) return;
    const settings = yield* appSettings.get;
    const { displays, primary } = platform.readDisplayWorkAreas();
    const placement = resolvePersistedIslandPlacement(
      settings.islandPosition,
      pillSize,
      displays,
      primary,
    );
    moveIslandWindow(islandWindow, placement.x, placement.y);
    pushLayoutToOverlay(islandWindow, { dock: placement.dock, hAlign: placement.hAlign });
  });

  const hookMainWindowClose = Effect.gen(function* () {
    const main = yield* electronWindow.main;
    if (Option.isNone(main) || main.value.isDestroyed()) return;
    if (hookedMainWindows.has(main.value)) return;
    hookedMainWindows.add(main.value);
    // Destroy the overlay when the main window actually closes (not when hidden to tray) so
    // Electron fires window-all-closed cleanly when close-to-tray is disabled.
    main.value.once("closed", () => {
      void runPromise(destroyWindow);
    });
  });

  const pushLatestSnapshotToOverlay = (target: Electron.BrowserWindow) => {
    if (target.isDestroyed() || !islandPageLoaded || lastSnapshot === null) return;
    target.webContents.send(ISLAND_SNAPSHOT_CHANNEL, lastSnapshot);
    if (shouldShowIslandWindow(lastSnapshot)) {
      target.setAlwaysOnTop(true, "screen-saver");
      if (!target.isVisible()) {
        target.showInactive();
      }
      islandVisible = true;
    } else {
      target.hide();
      islandVisible = false;
    }
  };

  const ensureIslandWindow = Effect.gen(function* () {
    if (islandWindow !== null && !islandWindow.isDestroyed()) {
      return islandWindow;
    }
    const persisted = yield* appSettings.get;
    const { displays, primary } = platform.readDisplayWorkAreas();
    const initialPlacement = resolvePersistedIslandPlacement(
      persisted.islandPosition,
      pillSize,
      displays,
      primary,
    );
    currentLayout = { dock: initialPlacement.dock, hAlign: initialPlacement.hAlign };
    const created = yield* electronWindow.create(
      {
        x: initialPlacement.x,
        y: initialPlacement.y,
        width: ISLAND_WINDOW_WIDTH,
        height: ISLAND_WINDOW_HEIGHT,
        transparent: true,
        frame: false,
        roundedCorners: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        alwaysOnTop: true,
        show: false,
        backgroundColor: "#00000000",
        title: `${environment.displayName} Dynamic Island`,
        webPreferences: {
          preload: environment.path.join(environment.dirname, "island-preload.cjs"),
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true },
    );

    islandWindow = created;
    islandPageLoaded = false;
    hitTestInteractive = false;
    created.setAlwaysOnTop(true, "screen-saver");
    if (environment.platform === "darwin") {
      created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    created.setIgnoreMouseEvents(true, { forward: true });
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => {
      event.preventDefault();
    });
    created.webContents.once("did-finish-load", () => {
      if (islandWindow !== created || created.isDestroyed()) return;
      islandPageLoaded = true;
      created.webContents.send(ISLAND_LAYOUT_CHANNEL, currentLayout);
      pushLatestSnapshotToOverlay(created);
      void runPromise(syncTrayMenu);
    });
    created.once("closed", () => {
      if (islandWindow === created) {
        stopActiveDrag();
        islandWindow = null;
        islandPageLoaded = false;
        hitTestInteractive = false;
        islandVisible = false;
        void runPromise(syncTrayMenu);
      }
    });
    void created.loadURL(buildIslandHtmlDataUrl()).catch((cause) => {
      void runPromise(logWarning("failed to load Dynamic Island overlay HTML", { cause }));
    });
    return created;
  });

  const isIslandSender = (event: Electron.IpcMainEvent): boolean =>
    islandWindow !== null &&
    !islandWindow.isDestroyed() &&
    event.sender === islandWindow.webContents &&
    event.senderFrame === islandWindow.webContents.mainFrame;

  const applyDragStep = (drag: ActiveIslandDrag): ResolvedIslandPlacement | null => {
    if (islandWindow === null || islandWindow.isDestroyed()) return null;
    const cursor = platform.getCursorScreenPoint();
    const { displays, primary } = platform.readDisplayWorkAreas();
    const placement = resolveIslandPlacement({
      rawPillX: drag.startPillX + (cursor.x - drag.startCursor.x),
      rawPillY: drag.startPillY + (cursor.y - drag.startCursor.y),
      pillSize: drag.pillSize,
      displays,
      primaryWorkArea: primary,
      snapEdges: true,
    });
    if (placement.x !== drag.lastX || placement.y !== drag.lastY) {
      drag.lastX = placement.x;
      drag.lastY = placement.y;
      moveIslandWindow(islandWindow, placement.x, placement.y);
    }
    if (placement.dock !== currentLayout.dock || placement.hAlign !== currentLayout.hAlign) {
      pushLayoutToOverlay(islandWindow, { dock: placement.dock, hAlign: placement.hAlign });
    }
    return placement;
  };

  const onOverlayAction = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isIslandSender(event)) return;
    const decoded = decodeIslandAction(raw);
    if (Option.isNone(decoded)) return;
    void runPromise(
      handleOverlayAction(decoded.value).pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to handle Dynamic Island action", { cause }),
        ),
      ),
    );
  };

  const onSetHitTest = (event: Electron.IpcMainEvent, interactive: unknown) => {
    if (!isIslandSender(event) || typeof interactive !== "boolean") return;
    if (activeDrag !== null && !interactive) return;
    setHitTest(interactive);
  };

  const onSurfaceMetrics = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isIslandSender(event)) return;
    const decoded = decodeSurfaceMetrics(raw);
    if (Option.isNone(decoded)) return;
    pillSize = clampPillSize(decoded.value);
  };

  const onBeginDrag = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    stopActiveDrag();
    const startCursor = platform.getCursorScreenPoint();
    const [rawWinX, rawWinY] = islandWindow.getPosition();
    const startWinX = rawWinX ?? 0;
    const startWinY = rawWinY ?? 0;
    const drag: ActiveIslandDrag = {
      startCursor,
      startPillX: startWinX + pillOffsetInWindow(currentLayout.hAlign, pillSize.width),
      startPillY: startWinY,
      pillSize,
      lastX: startWinX,
      lastY: startWinY,
      stopInterval: () => {},
    };
    activeDrag = drag;
    setHitTest(true);
    drag.stopInterval = startDragInterval(() => {
      if (activeDrag !== drag) return;
      if (islandWindow === null || islandWindow.isDestroyed()) {
        stopActiveDrag();
        return;
      }
      applyDragStep(drag);
    }, ISLAND_DRAG_POLL_MS);
  };

  const onEndDrag = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    const drag = activeDrag;
    if (drag === null) return;
    stopActiveDrag();
    const placement = applyDragStep(drag);
    if (placement === null) return;
    const persistedPosition: DesktopAppSettings.DesktopIslandPosition = {
      x: placement.x,
      y: placement.y,
      dock: placement.dock,
      hAlign: placement.hAlign,
    };
    void runPromise(
      appSettings.setIslandPosition(persistedPosition).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          logWarning("failed to persist Dynamic Island position", { message: error.message }),
        ),
      ),
    );
  };

  const performResetPosition = Effect.gen(function* () {
    stopActiveDrag();
    const { primary } = platform.readDisplayWorkAreas();
    const defaultPlacement = resolveDefaultIslandPlacement(primary, pillSize);
    const nextLayout: DesktopIslandLayout = {
      dock: defaultPlacement.dock,
      hAlign: defaultPlacement.hAlign,
    };
    currentLayout = nextLayout;
    if (islandWindow !== null && !islandWindow.isDestroyed()) {
      moveIslandWindow(islandWindow, defaultPlacement.x, defaultPlacement.y);
      if (islandPageLoaded) {
        islandWindow.webContents.send(ISLAND_LAYOUT_CHANNEL, nextLayout);
      }
    }
    yield* appSettings.setIslandPosition(null).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        logWarning("failed to reset Dynamic Island position", { message: error.message }),
      ),
    );
  });

  const onResetPosition = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event)) return;
    void runPromise(performResetPosition);
  };

  const onShowContextMenu = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    const snapshot = lastSnapshot;
    const locale = snapshot?.locale ?? "en";
    const labels = islandMenuLabels(locale);
    const soundMuted = snapshot?.soundMuted ?? false;
    const idleMode = snapshot?.idleMode ?? "compact";
    const motionStyle = snapshot?.motionStyle ?? "laser";
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: labels.openMain,
        click: () => {
          void runPromise(handleOverlayAction({ type: "open-main-window" }));
        },
      },
      {
        label: labels.muteSound,
        type: "checkbox",
        checked: soundMuted,
        click: () => {
          void runPromise(handleOverlayAction({ type: "toggle-mute" }));
        },
      },
      {
        label: labels.motionStyle,
        submenu: [
          {
            label: labels.motionLaser,
            type: "radio",
            checked: motionStyle === "laser",
            click: () => {
              void runPromise(
                handleOverlayAction({ type: "set-motion-style", motionStyle: "laser" }),
              );
            },
          },
          {
            label: labels.motionHalo,
            type: "radio",
            checked: motionStyle === "halo",
            click: () => {
              void runPromise(
                handleOverlayAction({ type: "set-motion-style", motionStyle: "halo" }),
              );
            },
          },
          {
            label: labels.motionWaveform,
            type: "radio",
            checked: motionStyle === "waveform",
            click: () => {
              void runPromise(
                handleOverlayAction({ type: "set-motion-style", motionStyle: "waveform" }),
              );
            },
          },
          {
            label: labels.motionTelemetry,
            type: "radio",
            checked: motionStyle === "telemetry",
            click: () => {
              void runPromise(
                handleOverlayAction({ type: "set-motion-style", motionStyle: "telemetry" }),
              );
            },
          },
        ],
      },
      { type: "separator" },
      {
        label: labels.idleCompact,
        type: "radio",
        checked: idleMode === "compact",
        click: () => {
          void runPromise(handleOverlayAction({ type: "set-idle-mode", idleMode: "compact" }));
        },
      },
      {
        label: labels.idleAutoHide,
        type: "radio",
        checked: idleMode === "auto-hide",
        click: () => {
          void runPromise(handleOverlayAction({ type: "set-idle-mode", idleMode: "auto-hide" }));
        },
      },
      { type: "separator" },
      {
        label: labels.hideIsland,
        click: () => {
          void runPromise(handleOverlayAction({ type: "hide-island" }));
        },
      },
      { type: "separator" },
      {
        label: labels.quit,
        click: () => {
          void runPromise(electronApp.quit);
        },
      },
    ];
    platform.popupMenu(template, islandWindow);
  };

  const onDisplayChanged = () => {
    void runPromise(
      repositionFromPersistedSettings.pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to reposition Dynamic Island after display change", { cause }),
        ),
      ),
    );
  };

  const ensureScreenListeners = Effect.sync(() => {
    if (detachScreenListeners !== null) return;
    detachScreenListeners = platform.onDisplayChanged(onDisplayChanged);
  });

  const attachListeners = Effect.sync(() => {
    platform.ipcMain.on(ISLAND_OVERLAY_ACTION_CHANNEL, onOverlayAction);
    platform.ipcMain.on(ISLAND_SET_HIT_TEST_CHANNEL, onSetHitTest);
    platform.ipcMain.on(ISLAND_SURFACE_METRICS_CHANNEL, onSurfaceMetrics);
    platform.ipcMain.on(ISLAND_BEGIN_DRAG_CHANNEL, onBeginDrag);
    platform.ipcMain.on(ISLAND_END_DRAG_CHANNEL, onEndDrag);
    platform.ipcMain.on(ISLAND_RESET_POSITION_CHANNEL, onResetPosition);
    platform.ipcMain.on(ISLAND_CONTEXT_MENU_CHANNEL, onShowContextMenu);
  });

  const detachListeners = Effect.sync(() => {
    stopActiveDrag();
    platform.ipcMain.removeListener(ISLAND_OVERLAY_ACTION_CHANNEL, onOverlayAction);
    platform.ipcMain.removeListener(ISLAND_SET_HIT_TEST_CHANNEL, onSetHitTest);
    platform.ipcMain.removeListener(ISLAND_SURFACE_METRICS_CHANNEL, onSurfaceMetrics);
    platform.ipcMain.removeListener(ISLAND_BEGIN_DRAG_CHANNEL, onBeginDrag);
    platform.ipcMain.removeListener(ISLAND_END_DRAG_CHANNEL, onEndDrag);
    platform.ipcMain.removeListener(ISLAND_RESET_POSITION_CHANNEL, onResetPosition);
    platform.ipcMain.removeListener(ISLAND_CONTEXT_MENU_CHANNEL, onShowContextMenu);
    if (detachScreenListeners !== null) {
      const detach = detachScreenListeners;
      detachScreenListeners = null;
      detach();
    }
  });

  yield* attachListeners;
  yield* Effect.addFinalizer(() =>
    detachListeners.pipe(
      Effect.andThen(Ref.set(state.islandEnabled, false)),
      Effect.andThen(syncBackgroundThrottling),
      Effect.andThen(destroyWindow),
    ),
  );

  const publishSnapshot = Effect.fn("desktop.island.publishSnapshot")(function* (
    snapshot: DesktopIslandSnapshot,
  ) {
    if (yield* Ref.get(state.quitting)) return;
    lastSnapshot = snapshot;
    yield* Ref.set(state.islandEnabled, snapshot.enabled);
    yield* syncBackgroundThrottling;
    yield* tray.setTooltipSummary(formatTrayTooltipSummary(snapshot));

    if (!shouldShowIslandWindow(snapshot)) {
      yield* hideWindow;
      yield* syncTrayMenu;
      return;
    }

    yield* hookMainWindowClose;
    yield* ensureScreenListeners;
    const target = yield* ensureIslandWindow.pipe(
      windowMutex.withPermits(1),
      Effect.catch((error) =>
        logWarning("failed to create Dynamic Island overlay window", {
          message: error.message,
        }).pipe(Effect.as(null)),
      ),
    );
    if (target === null || target.isDestroyed()) {
      yield* syncTrayMenu;
      return;
    }
    if (islandPageLoaded) {
      pushLatestSnapshotToOverlay(target);
    }
    yield* syncTrayMenu;
  });

  const toggleFromTray: Effect.Effect<void> = Effect.gen(function* () {
    if (yield* Ref.get(state.quitting)) return;
    if (islandVisible) {
      yield* handleOverlayAction({ type: "hide-island" });
      return;
    }
    yield* Ref.set(state.islandEnabled, true);
    yield* syncBackgroundThrottling;
    yield* sendActionToMain({ type: "show-island" });
    if (lastSnapshot !== null) {
      const nextSnapshot: DesktopIslandSnapshot = {
        ...lastSnapshot,
        enabled: true,
        ...(lastSnapshot.idleMode === "auto-hide" &&
        lastSnapshot.runningTaskCount === 0 &&
        lastSnapshot.attentionCount === 0
          ? { idleMode: "compact" as const }
          : {}),
      };
      if (nextSnapshot.idleMode !== lastSnapshot.idleMode) {
        yield* sendActionToMain({ type: "set-idle-mode", idleMode: "compact" });
      }
      yield* publishSnapshot(nextSnapshot);
      return;
    }
    yield* syncTrayMenu;
  }).pipe(Effect.withSpan("desktop.island.toggleFromTray"));

  handleToggleFromTray = toggleFromTray;

  return DesktopIsland.of({
    initialize: Effect.gen(function* () {
      yield* ensureScreenListeners;
      const stored = yield* clientSettings.get.pipe(
        Effect.catch((error) =>
          logWarning("could not read client settings for Dynamic Island", {
            message: error.message,
          }).pipe(Effect.as(Option.none<ClientSettings>())),
        ),
      );
      const enabled = Option.match(stored, {
        onNone: () => DEFAULT_CLIENT_SETTINGS.desktopIslandEnabled,
        onSome: (settings) => settings.desktopIslandEnabled,
      });
      yield* Ref.set(state.islandEnabled, enabled);
      yield* syncBackgroundThrottling;
      yield* syncTrayMenu;
    }).pipe(Effect.withSpan("desktop.island.initialize")),
    configure: Effect.fn("desktop.island.configure")(function* (settings) {
      yield* Ref.set(state.islandEnabled, settings.desktopIslandEnabled);
      yield* syncBackgroundThrottling;
      if (lastSnapshot !== null) {
        yield* publishSnapshot({
          ...lastSnapshot,
          enabled: settings.desktopIslandEnabled,
          idleMode: settings.desktopIslandIdleMode,
          motionStyle: settings.desktopIslandMotionStyle,
          soundMuted: settings.desktopIslandSoundMuted,
        });
        return;
      }
      if (!settings.desktopIslandEnabled) {
        yield* hideWindow;
      }
      yield* syncTrayMenu;
    }),
    publishSnapshot,
    toggleFromTray,
    resetPosition: performResetPosition,
  });
});

export const layer = Layer.effect(DesktopIsland, make());
