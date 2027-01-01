import {
  DesktopIslandActionSchema,
  type DesktopIslandAction,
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
  ISLAND_CONTEXT_MENU_CHANNEL,
  ISLAND_END_DRAG_CHANNEL,
  ISLAND_MOVE_WINDOW_CHANNEL,
  ISLAND_OVERLAY_ACTION_CHANNEL,
  ISLAND_RESET_POSITION_CHANNEL,
  ISLAND_SET_HIT_TEST_CHANNEL,
  ISLAND_SNAPSHOT_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import islandTemplate from "./island.html?raw";

export const ISLAND_WINDOW_WIDTH = 420;
export const ISLAND_WINDOW_HEIGHT = 480;
export const ISLAND_TOP_MARGIN = 8;
export const ISLAND_MAGNETIC_SNAP_X_THRESHOLD = 22;
export const ISLAND_MAGNETIC_SNAP_Y_THRESHOLD = 36;

export type IslandDisplayWorkArea = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

const DEFAULT_WORK_AREA: IslandDisplayWorkArea = {
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
};

const DragPositionSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
});

const decodeIslandAction = Schema.decodeUnknownOption(DesktopIslandActionSchema);
const decodeDragPosition = Schema.decodeUnknownOption(DragPositionSchema);

const { logWarning } = makeComponentLogger("desktop-island");

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function pointToRectDistanceSquared(px: number, py: number, rect: IslandDisplayWorkArea): number {
  const cx = clamp(px, rect.x, rect.x + rect.width);
  const cy = clamp(py, rect.y, rect.y + rect.height);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function findTargetDisplayWorkArea(
  position: DesktopAppSettings.DesktopIslandPosition,
  displays: ReadonlyArray<IslandDisplayWorkArea>,
  primaryWorkArea: IslandDisplayWorkArea,
): IslandDisplayWorkArea {
  if (displays.length === 0) return primaryWorkArea;
  const anchorX = position.x + ISLAND_WINDOW_WIDTH / 2;
  const anchorY = position.y + 24;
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

export function resolveDefaultIslandPosition(
  primaryWorkArea: IslandDisplayWorkArea,
): DesktopAppSettings.DesktopIslandPosition {
  const x = Math.round(
    primaryWorkArea.x + Math.max(0, primaryWorkArea.width - ISLAND_WINDOW_WIDTH) / 2,
  );
  const maxY = primaryWorkArea.y + Math.max(0, primaryWorkArea.height - ISLAND_WINDOW_HEIGHT);
  const y = Math.min(primaryWorkArea.y + ISLAND_TOP_MARGIN, maxY);
  return { x, y };
}

export function clampIslandPosition(
  position: DesktopAppSettings.DesktopIslandPosition | null,
  displays: ReadonlyArray<IslandDisplayWorkArea>,
  primaryWorkArea: IslandDisplayWorkArea,
): DesktopAppSettings.DesktopIslandPosition {
  if (position === null) {
    return resolveDefaultIslandPosition(primaryWorkArea);
  }
  const target = findTargetDisplayWorkArea(position, displays, primaryWorkArea);
  const maxX = target.x + Math.max(0, target.width - ISLAND_WINDOW_WIDTH);
  const maxY = target.y + Math.max(0, target.height - ISLAND_WINDOW_HEIGHT);
  return {
    x: Math.round(clamp(position.x, target.x, maxX)),
    y: Math.round(clamp(position.y, target.y, maxY)),
  };
}

export function snapAndClampIslandPosition(
  position: DesktopAppSettings.DesktopIslandPosition,
  displays: ReadonlyArray<IslandDisplayWorkArea>,
  primaryWorkArea: IslandDisplayWorkArea,
): DesktopAppSettings.DesktopIslandPosition {
  const target = findTargetDisplayWorkArea(position, displays, primaryWorkArea);
  const maxX = target.x + Math.max(0, target.width - ISLAND_WINDOW_WIDTH);
  const maxY = target.y + Math.max(0, target.height - ISLAND_WINDOW_HEIGHT);
  const clampedX = Math.round(clamp(position.x, target.x, maxX));
  const clampedY = Math.round(clamp(position.y, target.y, maxY));
  const topCenterX = Math.round(target.x + Math.max(0, target.width - ISLAND_WINDOW_WIDTH) / 2);
  if (
    Math.abs(clampedX - topCenterX) <= ISLAND_MAGNETIC_SNAP_X_THRESHOLD &&
    clampedY <= target.y + ISLAND_MAGNETIC_SNAP_Y_THRESHOLD
  ) {
    return { x: topCenterX, y: clampedY };
  }
  return { x: clampedX, y: clampedY };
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
      idleCompact: "空闲时：保留迷你胶囊",
      idleAutoHide: "空闲时：自动隐藏",
      hideIsland: "隐藏灵动岛",
      quit: "退出",
    } as const;
  }
  return {
    openMain: "Open T3 Code",
    muteSound: "Mute Notification Sound",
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
  readonly onDisplayChanged: (listener: () => void) => () => void;
  readonly popupMenu: (
    template: readonly Electron.MenuItemConstructorOptions[],
    window: Electron.BrowserWindow,
  ) => void;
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
};

export class DesktopIsland extends Context.Service<
  DesktopIsland,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
    readonly publishSnapshot: (snapshot: DesktopIslandSnapshot) => Effect.Effect<void>;
    readonly toggleFromTray: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopIsland") {}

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

  const hookedMainWindows = new WeakSet<Electron.BrowserWindow>();
  let islandWindow: Electron.BrowserWindow | null = null;
  let islandPageLoaded = false;
  let hitTestInteractive = false;
  let lastSnapshot: DesktopIslandSnapshot | null = null;
  let islandVisible = false;
  let detachScreenListeners: (() => void) | null = null;
  let handleToggleFromTray: Effect.Effect<void> = Effect.void;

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
    islandVisible = false;
    if (islandWindow === null || islandWindow.isDestroyed()) return;
    hitTestInteractive = false;
    islandWindow.setIgnoreMouseEvents(true, { forward: true });
    islandWindow.hide();
  });

  const destroyWindow = Effect.sync(() => {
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
    if (islandWindow === null || islandWindow.isDestroyed()) return;
    const settings = yield* appSettings.get;
    const { displays, primary } = platform.readDisplayWorkAreas();
    const pos = clampIslandPosition(settings.islandPosition, displays, primary);
    islandWindow.setPosition(pos.x, pos.y, false);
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
    const initialPosition = clampIslandPosition(persisted.islandPosition, displays, primary);
    const created = yield* electronWindow.create(
      {
        x: initialPosition.x,
        y: initialPosition.y,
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
      pushLatestSnapshotToOverlay(created);
      void runPromise(syncTrayMenu);
    });
    created.once("closed", () => {
      if (islandWindow === created) {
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
    setHitTest(interactive);
  };

  const onMoveWindow = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    const decoded = decodeDragPosition(raw);
    if (Option.isNone(decoded)) return;
    const { displays, primary } = platform.readDisplayWorkAreas();
    const nextPos = snapAndClampIslandPosition(
      { x: Math.round(decoded.value.x), y: Math.round(decoded.value.y) },
      displays,
      primary,
    );
    islandWindow.setPosition(nextPos.x, nextPos.y, false);
  };

  const onEndDrag = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    const decoded = decodeDragPosition(raw);
    if (Option.isNone(decoded)) return;
    const { displays, primary } = platform.readDisplayWorkAreas();
    const nextPos = snapAndClampIslandPosition(
      { x: Math.round(decoded.value.x), y: Math.round(decoded.value.y) },
      displays,
      primary,
    );
    islandWindow.setPosition(nextPos.x, nextPos.y, false);
    void runPromise(
      appSettings.setIslandPosition(nextPos).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          logWarning("failed to persist Dynamic Island position", { message: error.message }),
        ),
      ),
    );
  };

  const onResetPosition = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event)) return;
    const { primary } = platform.readDisplayWorkAreas();
    const defaultPos = resolveDefaultIslandPosition(primary);
    if (islandWindow !== null && !islandWindow.isDestroyed()) {
      islandWindow.setPosition(defaultPos.x, defaultPos.y, false);
    }
    void runPromise(
      appSettings.setIslandPosition(null).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          logWarning("failed to reset Dynamic Island position", { message: error.message }),
        ),
      ),
    );
  };

  const onShowContextMenu = (event: Electron.IpcMainEvent) => {
    if (!isIslandSender(event) || islandWindow === null || islandWindow.isDestroyed()) return;
    const snapshot = lastSnapshot;
    const locale = snapshot?.locale ?? "en";
    const labels = islandMenuLabels(locale);
    const soundMuted = snapshot?.soundMuted ?? false;
    const idleMode = snapshot?.idleMode ?? "compact";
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
    platform.ipcMain.on(ISLAND_MOVE_WINDOW_CHANNEL, onMoveWindow);
    platform.ipcMain.on(ISLAND_END_DRAG_CHANNEL, onEndDrag);
    platform.ipcMain.on(ISLAND_RESET_POSITION_CHANNEL, onResetPosition);
    platform.ipcMain.on(ISLAND_CONTEXT_MENU_CHANNEL, onShowContextMenu);
  });

  const detachListeners = Effect.sync(() => {
    platform.ipcMain.removeListener(ISLAND_OVERLAY_ACTION_CHANNEL, onOverlayAction);
    platform.ipcMain.removeListener(ISLAND_SET_HIT_TEST_CHANNEL, onSetHitTest);
    platform.ipcMain.removeListener(ISLAND_MOVE_WINDOW_CHANNEL, onMoveWindow);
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
  });
});

export const layer = Layer.effect(DesktopIsland, make());
