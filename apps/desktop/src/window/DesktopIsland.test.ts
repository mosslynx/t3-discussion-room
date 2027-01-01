import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopIslandSnapshot } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Electron from "electron";
import { vi } from "vite-plus/test";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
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
import * as DesktopIsland from "./DesktopIsland.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const FIXED_EXPIRES_AT_MS = 1_700_000_005_000;

function makeFakeWindow(id: number, initialPosition: readonly [number, number] = [0, 0]) {
  const windowListeners = new Map<string, (...args: readonly unknown[]) => void>();
  const webContentsOnceListeners = new Map<string, (...args: readonly unknown[]) => void>();
  let visible = false;
  let position: [number, number] = [initialPosition[0], initialPosition[1]];
  const mainFrame = { frameId: id };
  const webContents = {
    id,
    mainFrame,
    isDestroyed: vi.fn(() => false),
    isLoadingMainFrame: vi.fn(() => false),
    on: vi.fn(),
    once: vi.fn((event: string, listener: (...args: readonly unknown[]) => void) => {
      webContentsOnceListeners.set(event, listener);
    }),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  };
  const window = {
    id,
    webContents,
    destroy: vi.fn(),
    getPosition: vi.fn((): [number, number] => [position[0], position[1]]),
    hide: vi.fn(() => {
      visible = false;
    }),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    loadURL: vi.fn(() => Promise.resolve()),
    once: vi.fn((event: string, listener: (...args: readonly unknown[]) => void) => {
      windowListeners.set(event, listener);
    }),
    setAlwaysOnTop: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    setPosition: vi.fn((x: number, y: number) => {
      position = [x, y];
    }),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
  };
  return {
    window: window as unknown as Electron.BrowserWindow,
    raw: window,
    webContents,
    mainFrame,
    windowListeners,
    webContentsOnceListeners,
    setInitialPosition: (x: number, y: number) => {
      position = [x, y];
    },
  };
}

function makeSnapshot(overrides: Partial<DesktopIslandSnapshot> = {}): DesktopIslandSnapshot {
  return {
    enabled: true,
    idleMode: "compact",
    motionStyle: "laser",
    soundMuted: false,
    locale: "zh",
    runningProjectCount: 1,
    runningTaskCount: 2,
    attentionCount: 0,
    headline: "2 项任务进行中",
    subheadline: "t3code",
    groups: [],
    banner: null,
    ...overrides,
  };
}

function layerEnvironment(platform: NodeJS.Platform = "win32") {
  return DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/dist-electron",
    homeDirectory: "/Users/alice",
    platform,
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: false,
    resourcesPath: "/repo/resources",
    runningUnderArm64Translation: false,
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({}))));
}

function makeStubDesktopWindow(
  overrides: Partial<DesktopWindow.DesktopWindow["Service"]> = {},
): Layer.Layer<DesktopWindow.DesktopWindow> {
  return Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected createMain"),
    ensureMain: Effect.die("unexpected ensureMain"),
    revealOrCreateMain: Effect.die("unexpected revealOrCreateMain"),
    activate: Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: Effect.void,
    prepareCaptureReveal: Effect.void,
    dispatchMenuAction: () => Effect.void,
    dispatchSnapShotEvent: () => Effect.void,
    zoomMain: () => Effect.void,
    allowThreadPopout: () => Effect.void,
    revealThreadPopout: () => Effect.void,
    threadPopout: () => Effect.succeedNone,
    runMainContentsCommand: () => Effect.void,
    syncAppearance: Effect.void,
    ...overrides,
  });
}

function makeStubElectronApp(
  overrides: Partial<ElectronApp.ElectronApp["Service"]> = {},
): Layer.Layer<ElectronApp.ElectronApp> {
  return Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady: Effect.void,
    requestSingleInstanceLock: () => Effect.succeed(true),
    quit: Effect.void,
    exit: () => Effect.void,
    relaunch: () => Effect.void,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: () => Effect.void,
    on: () => Effect.void,
    ...overrides,
  });
}

function makeStubElectronWindow(
  overrides: Partial<ElectronWindow.ElectronWindow["Service"]> = {},
): Layer.Layer<ElectronWindow.ElectronWindow> {
  return Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected create"),
    main: Effect.succeedNone,
    currentMainOrFirst: Effect.succeedNone,
    focusedMainOrFirst: Effect.succeedNone,
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    sendAll: () => Effect.void,
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
    ...overrides,
  });
}

describe("DesktopIsland helpers", () => {
  it("resolves flush edge docking for left, right, top-notch, and seamless full-width free floating", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    const pillSize = { width: 210, height: 34 };

    assert.deepEqual(DesktopIsland.resolveDefaultIslandPlacement(primary, pillSize), {
      x: 750,
      y: 0,
      dock: "top",
      hAlign: "center",
      pillX: 855,
      pillY: 0,
    });

    // Far-left edge docks flush to x=0 with left alignment.
    assert.deepEqual(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 12,
        rawPillY: 220,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }),
      {
        x: 0,
        y: 220,
        dock: "left",
        hAlign: "left",
        pillX: 0,
        pillY: 220,
      },
    );

    // Far-right edge docks flush to the right screen bezel with right alignment.
    assert.deepEqual(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 1700,
        rawPillY: 260,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }),
      {
        x: 1920 - DesktopIsland.ISLAND_WINDOW_WIDTH,
        y: 260,
        dock: "right",
        hAlign: "right",
        pillX: 1920 - pillSize.width,
        pillY: 260,
      },
    );

    // Top-center notch docks flush to y=0 and snaps horizontally near center.
    assert.deepEqual(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 870,
        rawPillY: 12,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }),
      {
        x: 750,
        y: 0,
        dock: "top",
        hAlign: "center",
        pillX: 855,
        pillY: 0,
      },
    );

    // Left-third, middle-third, and right-third free-floating positions preserve exact pillX with zero pixel jump.
    for (const rawPillX of [0, 35, 104, 105, 500, 855, 1605, 1606, 1675, 1710]) {
      const placed = DesktopIsland.resolveIslandPlacement({
        rawPillX,
        rawPillY: 300,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: false,
      });
      assert.equal(placed.dock, "none");
      assert.equal(placed.pillX, rawPillX);
      assert.equal(
        placed.x + DesktopIsland.pillOffsetInWindow(placed.hAlign, pillSize.width),
        placed.pillX,
      );
      assert.isAtLeast(placed.x, primary.x);
      assert.isAtMost(placed.x + DesktopIsland.ISLAND_WINDOW_WIDTH, primary.x + primary.width);
    }

    assert.equal(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 40,
        rawPillY: 300,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }).hAlign,
      "left",
    );
    assert.equal(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 600,
        rawPillY: 300,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }).hAlign,
      "center",
    );
    assert.equal(
      DesktopIsland.resolveIslandPlacement({
        rawPillX: 1650,
        rawPillY: 300,
        pillSize,
        displays: [primary],
        primaryWorkArea: primary,
        snapEdges: true,
      }).hAlign,
      "right",
    );
  });

  it("restores persisted placement across monitors and clamps disconnected displays back on-screen", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1080 };
    const pillSize = DesktopIsland.DEFAULT_ISLAND_PILL_SIZE;

    assert.deepEqual(
      DesktopIsland.resolvePersistedIslandPlacement(null, pillSize, [primary], primary),
      {
        x: 750,
        y: 0,
        dock: "top",
        hAlign: "center",
        pillX: 855,
        pillY: 0,
      },
    );

    assert.deepEqual(
      DesktopIsland.resolvePersistedIslandPlacement(
        { x: -1100, y: 24 },
        pillSize,
        [primary, leftMonitor],
        primary,
      ),
      {
        x: -1100,
        y: 24,
        dock: "none",
        hAlign: "center",
        pillX: -995,
        pillY: 24,
      },
    );

    // Unplugging the left monitor clamps the saved coordinates onto the primary display.
    assert.deepEqual(
      DesktopIsland.resolvePersistedIslandPlacement(
        { x: -1100, y: 24 },
        pillSize,
        [primary],
        primary,
      ),
      {
        x: 0,
        y: 24,
        dock: "left",
        hAlign: "left",
        pillX: 0,
        pillY: 24,
      },
    );

    assert.deepEqual(
      DesktopIsland.resolvePersistedIslandPlacement(
        { x: 3000, y: 2000 },
        pillSize,
        [primary],
        primary,
      ),
      {
        x: 1920 - DesktopIsland.ISLAND_WINDOW_WIDTH,
        y: 1040 - pillSize.height,
        dock: "right",
        hAlign: "right",
        pillX: 1920 - pillSize.width,
        pillY: 1040 - pillSize.height,
      },
    );
  });

  it("computes visibility for compact, auto-hide, and disabled states", () => {
    const idleCompact = makeSnapshot({
      idleMode: "compact",
      runningProjectCount: 0,
      runningTaskCount: 0,
      attentionCount: 0,
      banner: null,
    });
    assert.isTrue(DesktopIsland.shouldShowIslandWindow(idleCompact));
    assert.isFalse(DesktopIsland.shouldShowIslandWindow({ ...idleCompact, enabled: false }));
    assert.isFalse(DesktopIsland.shouldShowIslandWindow({ ...idleCompact, idleMode: "auto-hide" }));
    assert.isTrue(
      DesktopIsland.shouldShowIslandWindow({
        ...idleCompact,
        idleMode: "auto-hide",
        runningTaskCount: 1,
      }),
    );
    assert.isTrue(
      DesktopIsland.shouldShowIslandWindow({
        ...idleCompact,
        idleMode: "auto-hide",
        attentionCount: 1,
      }),
    );
    assert.isTrue(
      DesktopIsland.shouldShowIslandWindow({
        ...idleCompact,
        idleMode: "auto-hide",
        banner: {
          id: "b1",
          tone: "completion",
          projectTitle: "t3code",
          title: "Done",
          detail: "Completed",
          target: {
            kind: "thread",
            environmentId: EnvironmentId.make("env-1"),
            projectId: "proj-1",
            threadId: "thread-1",
          },
          expiresAtMs: FIXED_EXPIRES_AT_MS,
        },
      }),
    );
  });

  it("formats tray tooltip summaries for idle, running, and attention states", () => {
    assert.isNull(
      DesktopIsland.formatTrayTooltipSummary(
        makeSnapshot({ runningTaskCount: 0, attentionCount: 0 }),
      ),
    );
    assert.equal(
      DesktopIsland.formatTrayTooltipSummary(
        makeSnapshot({ locale: "zh", runningTaskCount: 2, attentionCount: 0 }),
      ),
      "2 项任务进行中",
    );
    assert.equal(
      DesktopIsland.formatTrayTooltipSummary(
        makeSnapshot({ locale: "zh", runningTaskCount: 2, attentionCount: 1 }),
      ),
      "2 项任务进行中 · 1 项待确认",
    );
    assert.equal(
      DesktopIsland.formatTrayTooltipSummary(
        makeSnapshot({ locale: "en", runningTaskCount: 0, attentionCount: 1 }),
      ),
      "1 task needs attention",
    );
  });
});

describe("DesktopIsland & DesktopTray services", () => {
  it.effect(
    "enables close-to-tray by default on Windows, updates tooltip, and holds background unthrottling",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const main = makeFakeWindow(1);
          const trayInstances: Array<{
            readonly setToolTip: ReturnType<typeof vi.fn>;
            readonly setContextMenu: ReturnType<typeof vi.fn>;
            readonly on: ReturnType<typeof vi.fn>;
            readonly destroy: ReturnType<typeof vi.fn>;
          }> = [];
          const builtTemplates: Array<readonly Electron.MenuItemConstructorOptions[]> = [];
          const trayPlatform: DesktopTray.DesktopTrayPlatform = {
            createTray: () => {
              const instance = {
                setToolTip: vi.fn(),
                setContextMenu: vi.fn(),
                on: vi.fn(),
                destroy: vi.fn(),
              };
              trayInstances.push(instance);
              return instance;
            },
            buildMenu: (template) => {
              builtTemplates.push(template);
              return { template } as unknown as Electron.Menu;
            },
          };

          const layer = Layer.effect(DesktopTray.DesktopTray, DesktopTray.make(trayPlatform)).pipe(
            Layer.provideMerge(DesktopState.layer),
            Layer.provide(
              Layer.mergeAll(
                layerEnvironment("win32"),
                Layer.succeed(DesktopAssets.DesktopAssets, {
                  iconPaths: Effect.succeed({
                    ico: Option.some("C:/app/icon.ico"),
                    icns: Option.none(),
                    png: Option.none(),
                  }),
                  resolveResourcePath: () => Effect.succeedNone,
                }),
                DesktopClientSettings.layerTest(Option.none()),
                makeStubDesktopWindow(),
                makeStubElectronApp(),
                makeStubElectronWindow({
                  main: Effect.succeedSome(main.window),
                  currentMainOrFirst: Effect.succeedSome(main.window),
                  focusedMainOrFirst: Effect.succeedSome(main.window),
                }),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const tray = yield* DesktopTray.DesktopTray;
            const state = yield* DesktopState.DesktopState;
            yield* tray.initialize;
            assert.isTrue(yield* Ref.get(state.closeToTray));
            assert.equal(trayInstances.length, 1);
            assert.equal(builtTemplates[0]?.length, 4);
            assert.deepEqual(main.webContents.setBackgroundThrottling.mock.calls, [[false]]);

            yield* tray.setTooltipSummary("2 项任务进行中");
            assert.equal(
              trayInstances[0]!.setToolTip.mock.lastCall?.[0],
              "T3 Code (Beta) · 2 项任务进行中",
            );

            yield* tray.setTooltipSummary(null);
            assert.equal(trayInstances[0]!.setToolTip.mock.lastCall?.[0], "T3 Code (Beta)");

            yield* tray.configure(false);
            assert.isFalse(yield* Ref.get(state.closeToTray));
            assert.deepEqual(main.webContents.setBackgroundThrottling.mock.calls, [
              [false],
              [true],
            ]);
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect("respects desktopCloseToTray=false from persisted client settings", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let createdTrays = 0;
        const trayPlatform: DesktopTray.DesktopTrayPlatform = {
          createTray: () => {
            createdTrays += 1;
            return {
              setToolTip: vi.fn(),
              setContextMenu: vi.fn(),
              on: vi.fn(),
              destroy: vi.fn(),
            };
          },
          buildMenu: () => ({}) as Electron.Menu,
        };

        const layer = Layer.effect(DesktopTray.DesktopTray, DesktopTray.make(trayPlatform)).pipe(
          Layer.provideMerge(DesktopState.layer),
          Layer.provide(
            Layer.mergeAll(
              layerEnvironment("win32"),
              Layer.succeed(DesktopAssets.DesktopAssets, {
                iconPaths: Effect.succeed({
                  ico: Option.some("C:/app/icon.ico"),
                  icns: Option.none(),
                  png: Option.none(),
                }),
                resolveResourcePath: () => Effect.succeedNone,
              }),
              DesktopClientSettings.layerTest(
                Option.some({ ...DEFAULT_CLIENT_SETTINGS, desktopCloseToTray: false }),
              ),
              makeStubDesktopWindow(),
              makeStubElectronApp(),
              makeStubElectronWindow(),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const tray = yield* DesktopTray.DesktopTray;
          const state = yield* DesktopState.DesktopState;
          yield* tray.initialize;
          assert.isFalse(yield* Ref.get(state.closeToTray));
          assert.equal(createdTrays, 0);
        }).pipe(Effect.provide(layer));
      }),
    ),
  );

  it.effect(
    "creates transparent overlay window, routes actions, deduplicates hit-test, and persists drag position",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const main = makeFakeWindow(1);
          const overlay = makeFakeWindow(2);
          const createdOptions: Array<Electron.BrowserWindowConstructorOptions> = [];
          const createdBehaviors: Array<{ readonly auxiliary?: boolean } | undefined> = [];
          const events: Array<string> = [];
          const tooltipUpdates: Array<string | null> = [];
          const ipcListeners = new Map<string, Set<(...args: readonly unknown[]) => void>>();
          const popupMenus: Array<{
            readonly template: readonly Electron.MenuItemConstructorOptions[];
            readonly window: Electron.BrowserWindow;
          }> = [];

          const emitOverlayIpc = (
            channel: string,
            sender: Electron.WebContents,
            senderFrame: unknown,
            payload?: unknown,
          ) => {
            const listeners = ipcListeners.get(channel);
            if (!listeners) return;
            for (const listener of listeners) {
              listener({ sender, senderFrame }, payload);
            }
          };

          const primaryWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };
          let cursorPoint: Electron.Point = { x: 960, y: 16 };
          let activeDragTick: (() => void) | null = null;
          let dragIntervalClearedCount = 0;

          const islandPlatform: DesktopIsland.DesktopIslandPlatform = {
            ipcMain: {
              on: (channel, listener) => {
                const set = ipcListeners.get(channel) ?? new Set();
                set.add(listener as (...args: readonly unknown[]) => void);
                ipcListeners.set(channel, set);
                return {} as Electron.IpcMain;
              },
              removeListener: (channel, listener) => {
                ipcListeners
                  .get(channel)
                  ?.delete(listener as (...args: readonly unknown[]) => void);
                return {} as Electron.IpcMain;
              },
            },
            readDisplayWorkAreas: () => ({
              displays: [primaryWorkArea],
              primary: primaryWorkArea,
            }),
            getCursorScreenPoint: () => cursorPoint,
            onDisplayChanged: () => () => {},
            popupMenu: (template, window) => {
              popupMenus.push({ template, window });
            },
            setDragInterval: (listener) => {
              activeDragTick = listener;
              return () => {
                if (activeDragTick === listener) activeDragTick = null;
                dragIntervalClearedCount += 1;
              };
            },
          };

          const layer = Layer.effect(
            DesktopIsland.DesktopIsland,
            DesktopIsland.make(islandPlatform),
          ).pipe(
            Layer.provideMerge(DesktopState.layer),
            Layer.provideMerge(DesktopAppSettings.layerTest()),
            Layer.provide(
              Layer.mergeAll(
                layerEnvironment("win32"),
                DesktopClientSettings.layerTest(Option.none()),
                Layer.succeed(DesktopTray.DesktopTray, {
                  initialize: Effect.void,
                  configure: () => Effect.void,
                  setTooltipSummary: (summary) =>
                    Effect.sync(() => {
                      tooltipUpdates.push(summary);
                    }),
                  setIslandMenuState: () => Effect.void,
                }),
                makeStubDesktopWindow({
                  activate: Effect.sync(() => {
                    events.push("activate");
                  }),
                }),
                makeStubElectronApp({
                  quit: Effect.sync(() => {
                    events.push("quit");
                  }),
                }),
                makeStubElectronWindow({
                  create: (options, behavior) =>
                    Effect.sync(() => {
                      createdOptions.push(options);
                      createdBehaviors.push(behavior);
                      overlay.setInitialPosition(options.x ?? 0, options.y ?? 0);
                      return overlay.window;
                    }),
                  main: Effect.succeedSome(main.window),
                  currentMainOrFirst: Effect.succeedSome(main.window),
                  focusedMainOrFirst: Effect.succeedSome(main.window),
                }),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const island = yield* DesktopIsland.DesktopIsland;
            const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
            yield* island.initialize;

            const snapshot = makeSnapshot();
            yield* island.publishSnapshot(snapshot);
            assert.equal(createdOptions.length, 1);
            assert.equal(createdOptions[0]!.x, 750);
            assert.equal(createdOptions[0]!.y, 0);
            assert.equal(createdOptions[0]!.width, 420);
            assert.equal(createdOptions[0]!.height, 480);
            assert.isTrue(createdOptions[0]!.transparent);
            assert.isFalse(createdOptions[0]!.frame);
            assert.isFalse(createdOptions[0]!.focusable);
            assert.isTrue(createdOptions[0]!.skipTaskbar);
            assert.isTrue(createdOptions[0]!.alwaysOnTop);
            assert.isTrue(createdBehaviors[0]?.auxiliary);
            assert.deepEqual(overlay.raw.setAlwaysOnTop.mock.calls[0], [true, "screen-saver"]);
            assert.deepEqual(overlay.raw.setIgnoreMouseEvents.mock.calls[0], [
              true,
              { forward: true },
            ]);
            assert.equal(tooltipUpdates.at(-1), "2 项任务进行中");

            // Reveal happens after did-finish-load and pushes initial layout + snapshot.
            assert.equal(overlay.raw.showInactive.mock.calls.length, 0);
            overlay.webContentsOnceListeners.get("did-finish-load")?.();
            assert.equal(overlay.raw.showInactive.mock.calls.length, 1);
            assert.deepEqual(overlay.webContents.send.mock.calls, [
              [ISLAND_LAYOUT_CHANNEL, { dock: "top", hAlign: "center" }],
              [ISLAND_SNAPSHOT_CHANNEL, snapshot],
            ]);

            // Hit-test toggling deduplicates identical booleans.
            overlay.raw.setIgnoreMouseEvents.mockClear();
            emitOverlayIpc(
              ISLAND_SET_HIT_TEST_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              true,
            );
            emitOverlayIpc(
              ISLAND_SET_HIT_TEST_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              true,
            );
            emitOverlayIpc(
              ISLAND_SET_HIT_TEST_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              false,
            );
            assert.deepEqual(overlay.raw.setIgnoreMouseEvents.mock.calls, [
              [false],
              [true, { forward: true }],
            ]);

            // Action routing: open-target activates main FIRST, then sends action.
            main.webContents.send.mockImplementation(() => {
              events.push("send");
            });
            const openTarget = {
              type: "open-target" as const,
              target: {
                kind: "thread" as const,
                environmentId: EnvironmentId.make("env-1"),
                projectId: "proj-1",
                threadId: "thread-1",
              },
            };
            emitOverlayIpc(
              ISLAND_OVERLAY_ACTION_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              openTarget,
            );
            yield* Effect.promise(() => Promise.resolve());
            assert.deepEqual(events, ["activate", "send"]);
            assert.deepEqual(main.webContents.send.mock.lastCall, [
              ISLAND_ACTION_CHANNEL,
              openTarget,
            ]);

            // Non-activating actions forward WITHOUT activating main window.
            events.length = 0;
            emitOverlayIpc(
              ISLAND_OVERLAY_ACTION_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              { type: "toggle-mute" },
            );
            yield* Effect.promise(() => Promise.resolve());
            assert.deepEqual(events, ["send"]);

            // OS-cursor main-process drag loop across the full screen: far-left -> far-right -> endDrag.
            emitOverlayIpc(
              ISLAND_SURFACE_METRICS_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              { width: 200, height: 34 },
            );
            // Default position is x=750, y=0, hAlign="center" => pillX = 750 + 110 = 860.
            cursorPoint = { x: 960, y: 16 };
            overlay.webContents.send.mockClear();
            emitOverlayIpc(
              ISLAND_BEGIN_DRAG_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
            );
            assert.isNotNull(activeDragTick);

            // Drag to far-left edge (dx = -850 => rawPillX = 10 <= 20 => docks flush left).
            cursorPoint = { x: 110, y: 216 };
            activeDragTick?.();
            assert.deepEqual(overlay.raw.setPosition.mock.lastCall, [0, 200, false]);
            assert.deepEqual(overlay.webContents.send.mock.lastCall, [
              ISLAND_LAYOUT_CHANNEL,
              { dock: "left", hAlign: "left" },
            ]);

            // Drag across screen to far-right edge (dx = +860 => rawPillX = 1720 => docks flush right).
            cursorPoint = { x: 1820, y: 316 };
            activeDragTick?.();
            assert.deepEqual(overlay.raw.setPosition.mock.lastCall, [
              1920 - DesktopIsland.ISLAND_WINDOW_WIDTH,
              300,
              false,
            ]);
            assert.deepEqual(overlay.webContents.send.mock.lastCall, [
              ISLAND_LAYOUT_CHANNEL,
              { dock: "right", hAlign: "right" },
            ]);

            // End drag stops interval and persists { x, y, dock, hAlign }.
            emitOverlayIpc(ISLAND_END_DRAG_CHANNEL, overlay.window.webContents, overlay.mainFrame);
            yield* Effect.promise(() => Promise.resolve());
            assert.isNull(activeDragTick);
            assert.equal(dragIntervalClearedCount, 1);
            assert.deepEqual((yield* appSettings.get).islandPosition, {
              x: 1920 - DesktopIsland.ISLAND_WINDOW_WIDTH,
              y: 300,
              dock: "right",
              hAlign: "right",
            });

            // Double-click reset clears persisted islandPosition to null and pushes flush top-center layout.
            overlay.webContents.send.mockClear();
            emitOverlayIpc(
              ISLAND_RESET_POSITION_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
            );
            yield* Effect.promise(() => Promise.resolve());
            assert.isNull((yield* appSettings.get).islandPosition);
            assert.deepEqual(overlay.raw.setPosition.mock.lastCall, [750, 0, false]);
            assert.deepEqual(overlay.webContents.send.mock.lastCall, [
              ISLAND_LAYOUT_CHANNEL,
              { dock: "top", hAlign: "center" },
            ]);

            // Context menu builds localized Chinese labels + Motion Style radio submenu.
            emitOverlayIpc(
              ISLAND_CONTEXT_MENU_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
            );
            assert.equal(popupMenus.length, 1);
            assert.strictEqual(popupMenus[0]!.window, overlay.window);
            const labels = popupMenus[0]!.template
              .map((item) => item.label)
              .filter((label): label is string => typeof label === "string");
            assert.deepEqual(labels, [
              "打开主窗口",
              "提示音静音",
              "动效风格",
              "空闲时：保留迷你胶囊",
              "空闲时：自动隐藏",
              "隐藏灵动岛",
              "退出",
            ]);
            const motionSubmenuItem = popupMenus[0]!.template.find(
              (item) => item.label === "动效风格",
            );
            const motionSubmenu = Array.isArray(motionSubmenuItem?.submenu)
              ? motionSubmenuItem.submenu
              : [];
            assert.deepEqual(
              motionSubmenu.map((item) => ({
                label: item.label,
                type: item.type,
                checked: item.checked,
              })),
              [
                { label: "流光激光轨 (Laser)", type: "radio", checked: true },
                { label: "全息流彩光环 (Halo)", type: "radio", checked: false },
                { label: "声波律动刻度 (Waveform)", type: "radio", checked: false },
                { label: "赛博遥测扫描 (Telemetry)", type: "radio", checked: false },
              ],
            );

            // Clicking a motion style radio item forwards set-motion-style WITHOUT activating main window.
            events.length = 0;
            motionSubmenu[2]?.click?.(
              {} as Electron.MenuItem,
              undefined,
              {} as Electron.KeyboardEvent,
            );
            yield* Effect.promise(() => Promise.resolve());
            assert.deepEqual(events, ["send"]);
            assert.deepEqual(main.webContents.send.mock.lastCall, [
              ISLAND_ACTION_CHANNEL,
              { type: "set-motion-style", motionStyle: "waveform" },
            ]);

            // configure() forwards desktopIslandMotionStyle into the active snapshot.
            overlay.webContents.send.mockClear();
            yield* island.configure({
              ...DEFAULT_CLIENT_SETTINGS,
              desktopIslandMotionStyle: "telemetry",
            });
            assert.equal(
              (overlay.webContents.send.mock.lastCall?.[1] as DesktopIslandSnapshot | undefined)
                ?.motionStyle,
              "telemetry",
            );

            // Untrusted sender is ignored.
            events.length = 0;
            emitOverlayIpc(ISLAND_OVERLAY_ACTION_CHANNEL, main.window.webContents, main.mainFrame, {
              type: "toggle-mute",
            });
            yield* Effect.promise(() => Promise.resolve());
            assert.deepEqual(events, []);

            // Disabling hides the overlay window.
            yield* island.publishSnapshot(makeSnapshot({ enabled: false }));
            assert.equal(overlay.raw.hide.mock.calls.length, 1);
          }).pipe(Effect.provide(layer));
        }),
      ),
  );
});
