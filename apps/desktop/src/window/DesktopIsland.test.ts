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
import * as DesktopIsland from "./DesktopIsland.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const FIXED_EXPIRES_AT_MS = 1_700_000_005_000;

function makeFakeWindow(id: number) {
  const windowListeners = new Map<string, (...args: readonly unknown[]) => void>();
  const webContentsOnceListeners = new Map<string, (...args: readonly unknown[]) => void>();
  let visible = false;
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
    setPosition: vi.fn(),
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
  };
}

function makeSnapshot(overrides: Partial<DesktopIslandSnapshot> = {}): DesktopIslandSnapshot {
  return {
    enabled: true,
    idleMode: "compact",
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
  it("positions at primary top-center by default and clamps disconnected monitors back on-screen", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1080 };

    assert.deepEqual(DesktopIsland.clampIslandPosition(null, [primary], primary), {
      x: 750,
      y: 8,
    });

    assert.deepEqual(
      DesktopIsland.clampIslandPosition({ x: -1100, y: 24 }, [primary, leftMonitor], primary),
      { x: -1100, y: 24 },
    );

    // Unplugging the left monitor clamps the saved coordinates onto the primary display.
    assert.deepEqual(DesktopIsland.clampIslandPosition({ x: -1100, y: 24 }, [primary], primary), {
      x: 0,
      y: 24,
    });
    assert.deepEqual(DesktopIsland.clampIslandPosition({ x: 3000, y: 900 }, [primary], primary), {
      x: 1920 - DesktopIsland.ISLAND_WINDOW_WIDTH,
      y: 1040 - DesktopIsland.ISLAND_WINDOW_HEIGHT,
    });
  });

  it("magnetically snaps horizontally near top-center within threshold", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    // topCenterX = (1920 - 420) / 2 = 750
    assert.deepEqual(
      DesktopIsland.snapAndClampIslandPosition({ x: 768, y: 20 }, [primary], primary),
      { x: 750, y: 20 },
    );
    // Outside horizontal threshold (> 22px) does not snap.
    assert.deepEqual(
      DesktopIsland.snapAndClampIslandPosition({ x: 780, y: 20 }, [primary], primary),
      { x: 780, y: 20 },
    );
    // Below vertical threshold (> 36px) does not snap.
    assert.deepEqual(
      DesktopIsland.snapAndClampIslandPosition({ x: 760, y: 50 }, [primary], primary),
      { x: 760, y: 50 },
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
            onDisplayChanged: () => () => {},
            popupMenu: (template, window) => {
              popupMenus.push({ template, window });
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

            // Reveal happens after did-finish-load.
            assert.equal(overlay.raw.showInactive.mock.calls.length, 0);
            overlay.webContentsOnceListeners.get("did-finish-load")?.();
            assert.equal(overlay.raw.showInactive.mock.calls.length, 1);
            assert.deepEqual(overlay.webContents.send.mock.lastCall, [
              ISLAND_SNAPSHOT_CHANNEL,
              snapshot,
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

            // Drag move + endDrag snaps & persists position.
            emitOverlayIpc(
              ISLAND_MOVE_WINDOW_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
              { x: 760, y: 18 },
            );
            assert.deepEqual(overlay.raw.setPosition.mock.lastCall, [750, 18, false]);

            emitOverlayIpc(ISLAND_END_DRAG_CHANNEL, overlay.window.webContents, overlay.mainFrame, {
              x: 200,
              y: 40,
            });
            yield* Effect.promise(() => Promise.resolve());
            assert.deepEqual((yield* appSettings.get).islandPosition, { x: 200, y: 40 });

            // Double-click reset clears persisted islandPosition to null.
            emitOverlayIpc(
              ISLAND_RESET_POSITION_CHANNEL,
              overlay.window.webContents,
              overlay.mainFrame,
            );
            yield* Effect.promise(() => Promise.resolve());
            assert.isNull((yield* appSettings.get).islandPosition);
            assert.deepEqual(overlay.raw.setPosition.mock.lastCall, [750, 8, false]);

            // Context menu builds localized Chinese labels and pops up on the island window.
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
              "空闲时：保留迷你胶囊",
              "空闲时：自动隐藏",
              "隐藏灵动岛",
              "退出",
            ]);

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
