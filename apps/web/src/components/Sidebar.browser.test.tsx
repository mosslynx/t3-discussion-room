import { RegistryContext } from "@effect/atom-react";
import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import * as shelfHooks from "../state/olderSettledShelf";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_PINNED_TAG,
  DISCUSSION_WORKFLOW,
  discussionProjectTag,
  WorkflowRequestError,
  type WorkflowRun,
  type WorkflowRunDetail,
} from "@t3tools/contracts/workflow";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { createNewThreadHandler, useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { I18nProvider } from "../i18n/I18nProvider";
import { readLocalApi } from "../localApi";
import { serverEnvironment } from "../state/server";
import {
  readEnvironmentServerConfigLoaded,
  readProjects,
  readThreadShell,
  readThreadShells,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
  useServerConfigs,
} from "../state/entities";
import { projectFaviconUrlAtom } from "../state/assets";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadSearch } from "../state/queries";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import {
  selectDiscussionRoomSearchParam,
  selectDiscussionSearchParam,
  validateChatDiscussionSearch,
  validateChatThreadDiscussionSearch,
  type SidebarDiscussionItem,
} from "./chat/discussion.logic";
import {
  clearStagedDiscussionAudience,
  forgetRememberedDiscussionImplementationSource,
  readRememberedDiscussionImplementationSource,
  readStagedDiscussionAudience,
  rememberDiscussionImplementationSource,
} from "./chat/discussionLoopState";
import { DiscussionRoomSidebarHost } from "./chat/DiscussionRoomSidebarHost";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { DiscussionSidebarSlotProvider } from "./sidebar/discussionSidebarSlot";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { useSidebarDiscussions } from "./sidebar/useSidebarDiscussions";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/assets", { spy: true });
vi.mock("@t3tools/client-runtime/state/thread-sort", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("./sidebar/useSidebarDiscussions", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/queries", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const Atom = await import("effect/reactivity/Atom");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

it("hides and restores an environment's threads and drafts from the project picker", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const ui = useUiStateStore.getState();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(local.id, 0),
    { ...threadShell(remote.id, 1), environmentId: remote.environmentId },
  ]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  const draftId = DraftId.make("studio-draft");
  drafts.setProjectDraftThreadId(scopeProjectRef(remote.environmentId, remote.id), draftId, {
    threadId: ThreadId.make("studio-thread"),
  });
  drafts.setPrompt(draftId, "Unsent on Studio");

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const draft = screen.getByTestId("sidebar-draft-row");
  const remoteThread = screen.getByText("Thread 1").first();
  await expect.element(draft).toBeInTheDocument();
  await expect.element(remoteThread).toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "All environments" }).click();
  await page.getByRole("checkbox", { name: "Studio" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(remoteThread).not.toBeInTheDocument();
  await expect.element(draft).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: "All environments" }).click();
  await expect.element(remoteThread).toBeInTheDocument();
  await expect.element(draft).toBeInTheDocument();
});

it("offers a way back when the environment filter hides every thread", async () => {
  using stack = new DisposableStack();
  const ui = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [],
    sidebarExcludedEnvironmentIds: [local.environmentId],
  });
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(local.id, 0)]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  await expect
    .element(screen.getByText("No threads in the selected environments"))
    .toBeInTheDocument();
  await screen.getByRole("button", { name: "Show all environments" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  expect(useUiStateStore.getState().sidebarExcludedEnvironmentIds).toEqual([]);
});

// regression: #33251 opening a thread outside the project filter reset it to All projects
it("keeps unrelated projects filtered out when a thread outside the filter opens", async () => {
  using stack = new DisposableStack();
  const ui = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  const [filtered, opened, unrelated] = [project("web"), project("api"), project("docs")];
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [`local:${filtered.workspaceRoot}`],
    sidebarExcludedEnvironmentIds: [],
  });
  const openedThread = threadShell(opened.id, 1);
  vi.mocked(useProjects).mockReturnValue([filtered, opened, unrelated]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(filtered.id, 0),
    openedThread,
    threadShell(unrelated.id, 2),
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  stack.defer(() => vi.mocked(useThreadRouteTarget).mockRestore());
  const routeReveal = { observedKey: null, pendingKey: null };
  const sidebar = () => (
    <SidebarProvider>
      <Sidebar routeReveal={routeReveal} />
    </SidebarProvider>
  );

  await using screen = await render(sidebar());
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(screen.getByText("Thread 1")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Thread 2")).not.toBeInTheDocument();

  vi.mocked(useThreadRouteTarget).mockReturnValue({
    kind: "server",
    threadRef: scopeThreadRef(openedThread.environmentId, openedThread.id),
  });
  await screen.rerender(sidebar());
  await expect.element(screen.getByText("Thread 1").first()).toBeInTheDocument();
  expect(useUiStateStore.getState().sidebarProjectScopeKeys).not.toEqual([]);
  await expect.element(screen.getByText("Thread 2")).not.toBeInTheDocument();
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    expect(rowRenders() - beforeHold, "rows without a jump hint re-rendered").toBe(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  it("reuses the sorted Settled shelf while only an active thread changes", async () => {
    const activeProject = project("active");
    const active = threadShell(activeProject.id, 0);
    const settled = Array.from({ length: 40 }, (_, index) => ({
      ...threadShell(activeProject.id, index + 1),
      settledOverride: "settled" as const,
      settledAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([active, ...settled]);
    await using _restore = {
      [Symbol.asyncDispose]: async () => {
        vi.mocked(useNowMinute).mockReset();
        vi.mocked(useProjects).mockReset();
        vi.mocked(useQuietThreadShells).mockReset();
      },
    };
    const ui = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(ui());
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();

    const sortsBefore = vi.mocked(sortSettledThreads).mock.calls.length;
    const readsBefore = vi.mocked(useQuietThreadShells).mock.calls.length;
    for (let tick = 1; tick <= 5; tick += 1) {
      vi.mocked(useQuietThreadShells).mockReturnValue([
        { ...active, runningSubagentCount: tick },
        ...settled,
      ]);
      await screen.rerender(ui());
    }
    expect(vi.mocked(useQuietThreadShells).mock.calls.length - readsBefore).toBeGreaterThan(4);
    expect(
      vi.mocked(sortSettledThreads).mock.calls.length - sortsBefore,
      "redundant settled sorts while only an active thread changed",
    ).toBe(0);

    const resettled = { ...settled[0]!, settledAt: "2026-01-02T00:00:00.000Z" };
    vi.mocked(useQuietThreadShells).mockReturnValue([active, resettled, ...settled.slice(1)]);
    await screen.rerender(ui());
    const resorts = vi.mocked(sortSettledThreads).mock.results.slice(sortsBefore);
    expect(resorts).toHaveLength(1);
    expect(resorts[0]?.value[0]).toBe(resettled);
  });

  it("virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" });

    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const projects = Array.from({ length: 120 }, (_, index) =>
      project(`project-${String(index).padStart(3, "0")}`),
    );
    const threads = Array.from({ length: 4 }, (_, index) => threadShell(projects[0]!.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: projects[0]!.environmentId,
      threadId: threads[0]!.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projects[0]!.environmentId,
        projectId: projects[0]!.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(projectFaviconUrlAtom).mockClear();
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 3").first()).toBeInTheDocument();

    const requestedMenuProjectCwds = () =>
      new Set(
        vi
          .mocked(projectFaviconUrlAtom)
          .mock.calls.map(([target]) => target.cwd)
          .filter((cwd) => cwd !== projects[0]!.workspaceRoot),
      );
    expect(requestedMenuProjectCwds().size).toBe(0);

    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;
    const beforeOpen = rowRenders();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects", exact: true }));
    const searchInput = page.getByPlaceholder("Search projects...");
    await expect.element(searchInput).toBeVisible();

    await vi.waitFor(() => {
      const items = document.querySelectorAll('[data-slot="combobox-item"]');
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(35);
      expect(requestedMenuProjectCwds().size).toBeGreaterThan(0);
    });
    expect(rowRenders() - beforeOpen, "opening Projects menu re-rendered thread rows").toBe(0);

    const mountedOnOpen = document.querySelectorAll('[data-slot="combobox-item"]');
    expect(mountedOnOpen[0]?.getAttribute("aria-setsize")).toBe("122");
    expect(requestedMenuProjectCwds().size).toBeLessThan(mountedOnOpen.length);

    // Highlight an early option via keyboard before manually scrolling far away;
    // aria-activedescendant must keep resolving to that same mounted option.
    const searchInputEl = searchInput.element() as HTMLInputElement;
    await userEvent.keyboard("{ArrowDown}");
    let activeIdBeforeScroll = "";
    await vi.waitFor(() => {
      const activeId = searchInputEl.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      const activeOption = document.getElementById(activeId!);
      expect(activeOption?.textContent).toContain("project-000");
      activeIdBeforeScroll = activeId!;
    });

    // Jumping past middle rows settles on the destination without fetching skipped rows.
    const listRoot = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const scrollEl = Array.from(listRoot.querySelectorAll<HTMLElement>("*")).find(
      (element) => element.scrollHeight > element.clientHeight,
    )!;
    await act(() => {
      scrollEl.scrollTop = 960;
      scrollEl.dispatchEvent(new Event("scroll"));
      scrollEl.scrollTop = 2560;
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    await vi.waitFor(() => {
      const hasDeepLoaded = Array.from(requestedMenuProjectCwds()).some((cwd) => {
        const match = /^\/projects\/project-(\d+)$/.exec(cwd);
        return match !== null && Number(match[1]) >= 65;
      });
      expect(hasDeepLoaded).toBe(true);
    });
    expect(requestedMenuProjectCwds().has("/projects/project-030")).toBe(false);
    expect(searchInputEl.getAttribute("aria-activedescendant")).toBe(activeIdBeforeScroll);
    const activeOptionAfterScroll = document.getElementById(activeIdBeforeScroll);
    expect(activeOptionAfterScroll).not.toBeNull();
    expect(activeOptionAfterScroll?.textContent).toContain("project-000");
    // Only the active row stays pinned offscreen; neighboring top rows still unmount.
    expect(
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes("project-002"),
      ),
    ).toBe(false);

    // Search stays isolated from thread rows, commits via Enter, and deep reopen skips row 0..5.
    const beforeSearch = rowRenders();
    await userEvent.type(searchInput, "project-095");
    await expect.element(page.getByText("project-095")).toBeVisible();
    expect(rowRenders() - beforeSearch, "searching projects re-rendered thread rows").toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(searchInput).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
      "local:/projects/project-095",
    ]);

    vi.mocked(projectFaviconUrlAtom).mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects: project-095" }));
    const reopenedSearch = page.getByPlaceholder("Search projects...");
    await expect.element(page.getByText("project-095")).toBeVisible();
    await vi.waitFor(() => expect(requestedMenuProjectCwds().size).toBeGreaterThan(0));
    expect(requestedMenuProjectCwds().has("/projects/project-002")).toBe(false);

    await userEvent.type(reopenedSearch, "project-001");
    await expect.element(page.getByText("project-001")).toBeVisible();
    await userEvent.clear(reopenedSearch);
    await expect.element(page.getByText("project-095")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() =>
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
        "local:/projects/project-095",
        "local:/projects/project-096",
      ]),
    );
    await expect.element(reopenedSearch).toBeVisible();
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigEnvironmentIds).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });

  it("only re-renders the search results whose highlight changes", async () => {
    // Keep visibility subscriptions fixed while counting highlight-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 6 }, (_, index) => threadShell(activeProject.id, index));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    using _timers = fakeTimers();
    const search = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(search, "Threa");
    const results = screen
      .getByRole("listbox", { name: "Thread search results" })
      .getByRole("option");
    await expect.element(results).toHaveLength(6);
    await expect.element(results.nth(0)).toHaveAttribute("aria-selected", "true");
    // The message search debounce renders the sidebar once; polling assertions advance fake
    // timers, so finish it before counting.
    vi.advanceTimersByTime(1_000);
    const untouched = new Set(threads.slice(4).map((thread) => thread.id));
    const rendersOfUntouched = () =>
      vi
        .mocked(useThreadRunningTerminalIds)
        .mock.calls.filter(([ref]) => ref.threadId !== null && untouched.has(ref.threadId)).length;

    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(results.nth(1)).toHaveAttribute("aria-selected", "true");
    // The first move renders the sidebar once, to lock the message order.
    vi.mocked(useQuietThreadShells).mockClear();
    await userEvent.hover(results.nth(2));
    await expect.element(results.nth(2)).toHaveAttribute("aria-selected", "true");
    expect(
      rendersOfUntouched(),
      "redundant search result renders while the highlight moved between other rows",
    ).toBe(0);

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(results.nth(3)).toHaveAttribute("aria-selected", "true");
    expect(useQuietThreadShells, "sidebar renders while the highlight moved").toHaveBeenCalledTimes(
      0,
    );

    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await userEvent.fill(search, "Thread");
    await expect.element(results.nth(0)).toHaveAttribute("aria-selected", "true");
    expect(rendersOfUntouched(), "redundant search result renders while typing").toBe(0);
  });
});

describe("sidebar settle sweep", () => {
  // regression: #53960 dragging off the Settle button into the chat pane settled every row the cursor's y crossed
  it("settles nothing when the press is released outside the sidebar", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    stack.defer(() => {
      for (const key of keys) ThreadUndo.invalidate("settle", key);
    });
    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    stack.defer(() => {
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigEnvironmentIds).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );
    const rowAt = (index: number) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${keys[index]}"]`)!;
    await expect.element(page.elementLocator(rowAt(3))).toBeInTheDocument();
    const button = rowAt(0).querySelector<HTMLElement>('button[aria-label="Settle thread"]')!;
    const start = button.getBoundingClientRect();
    const outsideX = rowAt(0).getBoundingClientRect().right + 400;
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });

    await act(() => {
      button.dispatchEvent(pointer("pointerdown", start.x + 4, start.y + 4, 1));
      document.dispatchEvent(pointer("pointermove", outsideX, start.y + 4, 1));
      const below = rowAt(2).getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", outsideX, below.y + 10, 1));
      document.dispatchEvent(pointer("pointerup", outsideX, below.y + 10, 0));
    });

    expect(settle).not.toHaveBeenCalled();
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    const moreButton = screen.getByRole("button", { name: /^Show \d+ more$/ });

    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);

    failing = true;
    await act(() => (moreButton.element() as HTMLButtonElement).click());
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(35);
  });

  // regression: #55393 one offline environment's failed page blocked revealing rows other environments already loaded
  it("reveals loaded rows while another environment's page has failed", async () => {
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      isListed: () => true,
      failed: true,
      retry: () => {},
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const more = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-sidebar-row="settled:more"]')!;
    await expect.poll(() => more()).not.toBeNull();
    expect(settledRows()).toBe(10);

    await act(() => more().click());

    await expect.poll(settledRows).toBe(35);
  });
});

describe("sidebar settled placement", () => {
  // regression: #57384 a settled thread showed in Active while its environment's config was missing
  it("keeps a settled thread in Settled while its environment's config has not loaded", async () => {
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = () =>
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
    await expect.poll(shelf).not.toBeNull();
    if (shelf()!.getAttribute("aria-expanded") === "false") await act(() => shelf()!.click());

    await expect
      .poll(
        () =>
          screen.container.querySelectorAll(
            '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
          ).length,
      )
      .toBe(1);
  });

  // regression: #61399 Settled rows drew the project icon after the layout hid it
  it("hides the project icon on a settled row when the layout hides it", async () => {
    const previousSettings = getClientSettings();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: { hidden: ["projectIcon"] },
    });
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await using _restore = {
      [Symbol.asyncDispose]: async () => __setClientSettingsForTests(previousSettings),
    };
    const shelf = () =>
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
    await expect.poll(shelf).not.toBeNull();
    if (shelf()!.getAttribute("aria-expanded") === "false") await act(() => shelf()!.click());
    const settledRow = () =>
      screen.container.querySelector<HTMLElement>(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      );
    await expect.poll(settledRow).not.toBeNull();

    expect(settledRow()!.querySelector('[data-slot="project-monogram"]')).toBeNull();
  });
});

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [82, 82, 82, 82, 82] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [64, 64, 64, 64, 64],
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [82, 102, 82, 82, 82],
      reserved: [82, 82, 82, 82, 82],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [102, 102, 102, 102, 102],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [62, 62, 62, 62, 62],
    },
    // Threads on two machines show the environment; the long thread lives on the second one.
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("linear"),
              host: "linear.app",
              scope: "example",
              key: "ABCDE-1234",
              projectId: shortProject.id,
              url: "https://linear.app/example/issue/ABCDE-1234",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "ABCDE-1234",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([environmentId, remoteId]));
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const working = screen.getByRole("button", { name: "Working 1" });
    if (working.element().getAttribute("aria-expanded") !== "true") await userEvent.click(working);
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      const issueKey = card.querySelector<HTMLElement>(
        '[aria-label^="Issue ABCDE-1234"] span > span',
      );
      if (issueKey) {
        const button = issueKey.closest("button")!;
        const siblings = [...button.parentElement!.children].filter((child) => child !== button);
        // Past its old 64px cap (78px with the icon) the key takes only room the line's other
        // text leaves over.
        const grown = button.getBoundingClientRect().width / scale - 78;
        const clippedText = siblings.filter(
          (child) =>
            child.classList.contains("basis-0") &&
            [child, ...child.querySelectorAll("*")].some(
              (node) => node.scrollWidth > node.clientWidth,
            ),
        );
        if (clippedText.length > 0)
          expect(grown, `${state}: issue key took a label's room`).toBeLessThan(1.5);
        // And it is clipped only when it got at least the spacers' share of that room.
        if (issueKey.scrollWidth > issueKey.clientWidth) {
          const freeRoom = siblings
            .filter((child) => child.classList.contains("flex-1"))
            .reduce((sum, child) => sum + child.getBoundingClientRect().width / scale, 0);
          expect(freeRoom, `${state}: issue key clipped beside free room`).toBeLessThanOrEqual(
            Math.max(grown, 0) + 1,
          );
        }
      }
      if ("top" in layout && layout.top.at(-1) === "time") {
        const inlineTime = card.querySelector(":scope > div:first-child > .tabular-nums");
        expect(inlineTime, `${state}: time outside the status slot`).toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine =
          (["middle", "bottom"] as const).find(
            (line) =>
              line in layout && (layout as Record<string, string[]>)[line]!.includes("time"),
          ) ?? "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : timeLine === "bottom" ? lines.length - 1 : 1,
        );
      }
      // The environment shows wherever the layout places it, as on main, even with one machine.
      const resolved = resolveSidebarRowLayout(layout);
      const placesEnvironment = (["top", "middle", "bottom"] as const).some((line) =>
        resolved[line].some((token) => token.id === "environment"),
      );
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const workingToggle = screen.getByRole("button", { name: /^Working\s*2$/ });
    if (workingToggle.element().getAttribute("aria-expanded") !== "true") {
      await userEvent.click(workingToggle);
    }

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

describe("sidebar thread group collapse", () => {
  // regression: #51884 toggling a group in Snoozed collapsed the same group in Active above it
  it("expands a group in Snoozed without collapsing it in Active", async () => {
    using stack = new DisposableStack();
    for (const key of ["t3code:sidebar:collapsed-groups", "t3code:sidebar:snoozed-expanded"]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
    }
    window.localStorage.removeItem("t3code:sidebar:collapsed-groups");
    window.localStorage.setItem("t3code:sidebar:snoozed-expanded", "true");

    const proj = project("t3code");
    const group = { id: "shared-group", name: "Shared Group" };
    const thread = (id: string, snoozed: boolean) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        ...(snoozed
          ? { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }
          : {}),
      });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("active-1", false),
      thread("active-2", false),
      thread("snoozed-1", true),
      thread("snoozed-2", true),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const heading = (section: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row="group:${section}:shared-group"]`,
      )!;
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(heading("snoozed"));
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "true");
    expect(heading("active").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("sidebar thread group rows", () => {
  // regression: #62559 grouped rows drew the project icon after the layout hid it
  it("hides the project icon on a grouped row when the layout hides it", async () => {
    const previousSettings = getClientSettings();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: { hidden: ["projectIcon"] },
    });
    await using _restore = {
      [Symbol.asyncDispose]: async () => __setClientSettingsForTests(previousSettings),
    };
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("grouped-thread"),
        title: "Grouped thread",
        group: { id: "icon-group", name: "Icon group" },
      }),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const groupedRow = () =>
      screen.container.querySelector<HTMLElement>('[data-testid="sidebar-row-outline"]');
    await expect.poll(groupedRow).not.toBeNull();

    expect(groupedRow()!.querySelector('[data-slot="project-monogram"]')).toBeNull();
  });
});

describe("sidebar thread hover card", () => {
  it("lays a right-to-left machine name out right to left", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const machineName = "حاسوب المكتب الرئيسي في الطابق الثاني";
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: activeProject.environmentId, label: machineName },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    await using screen = await render(
      <SharedTooltipProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </SharedTooltipProvider>,
    );

    await userEvent.hover(screen.getByText("Thread 0").first());

    const cardLine = () =>
      Array.from(document.querySelectorAll('[data-slot="tooltip-popup"] .truncate')).find(
        (element) => element.textContent === machineName,
      );
    await expect.poll(() => cardLine()?.getAttribute("dir")).toBe("rtl");
  });
});

function discussionItem(
  projectId: ProjectId,
  overrides: Partial<WorkflowRun> & { readonly runId: string; readonly title: string },
  environmentId: EnvironmentId = EnvironmentId.make("local"),
): SidebarDiscussionItem {
  return {
    environmentId,
    projectId,
    run: {
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      status: "waiting",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      tags: [discussionProjectTag(projectId)],
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
      endedAt: null,
      ...overrides,
    },
  };
}

function workflowsServerConfig(
  environmentId: EnvironmentId,
  workflowsEnabled: boolean,
  scratchWorkspaceRoot?: string | null,
): EnvironmentServerConfig {
  return {
    environment: { environmentId },
    settings: { ...DEFAULT_SERVER_SETTINGS, workflowsEnabled },
    ...(scratchWorkspaceRoot !== undefined ? { scratchWorkspaceRoot } : {}),
  } as unknown as EnvironmentServerConfig;
}

describe("sidebar discussions tab and cross-project navigation", () => {
  it("hides the Sessions | Discussions switcher when workflows are disabled and no discussions exist", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const serverProject = project("server");
    const serverThread = makeThreadFixture({
      environmentId: serverProject.environmentId,
      id: ThreadId.make("thread-plain"),
      projectId: serverProject.id,
      title: "Plain 1-on-1 thread",
    });

    vi.mocked(useProjects).mockReturnValue([serverProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([serverThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([serverProject.environmentId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [serverProject.environmentId, workflowsServerConfig(serverProject.environmentId, false)],
      ]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(serverProject.environmentId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Plain 1-on-1 thread").first()).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-tab-sessions")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("sidebar-tab-discussions")).not.toBeInTheDocument();
  });

  it("separates Sessions from Discussions, renders active/ended shelves, badges, and + New discussion flows", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const envId = EnvironmentId.make("local");
    const serverProject = project("server");
    const gameProject = project("game");
    const scratchProject: Project = { ...project("scratch"), isScratch: true };
    const archivedProject: Project = {
      ...project("archived"),
      archivedAt: "2026-05-01T00:00:00.000Z",
    };

    const activeThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-active"),
      projectId: serverProject.id,
      title: "Server API refactor",
    });
    const settledThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-settled"),
      projectId: serverProject.id,
      title: "Settled migration",
      settledOverride: "settled",
    });

    const runningDiscussion = discussionItem(gameProject.id, {
      runId: "run-active-game",
      title: "Architecture review for game engine",
      status: "running",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const endedDiscussion = discussionItem(gameProject.id, {
      runId: "run-ended-game",
      title: "Ended shader brainstorm",
      status: "completed",
      updatedAt: "2026-06-01T09:00:00.000Z",
      endedAt: "2026-06-01T09:00:00.000Z",
    });

    const startThread = vi.fn().mockResolvedValue(null);
    const activeThreadRef = scopeThreadRef(envId, activeThread.id);

    vi.mocked(useProjects).mockReturnValue([
      serverProject,
      gameProject,
      scratchProject,
      archivedProject,
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([activeThread, settledThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([runningDiscussion, endedDiscussion]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: activeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread,
      defaultProjectRef: scopeProjectRef(envId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: activeThreadRef,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    // Default Sessions tab: pure threads, zero discussion rows, running dot + count visible on Discussions tab.
    const sessionsTab = screen.getByTestId("sidebar-tab-sessions");
    const discussionsTab = screen.getByTestId("sidebar-tab-discussions");
    await expect.element(sessionsTab).toHaveAttribute("aria-selected", "true");
    await expect.element(discussionsTab).toHaveAttribute("aria-selected", "false");
    await expect
      .element(screen.getByTestId("sidebar-discussions-active-count"))
      .toHaveTextContent("1");
    await expect.element(screen.getByTestId("sidebar-discussions-running-dot")).toBeVisible();
    await expect.element(screen.getByText("Server API refactor").first()).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-discussion-row")).not.toBeInTheDocument();
    // Settled shelf badge counts only settled threads (1), excluding ended discussions.
    await expect.element(screen.getByRole("button", { name: /^Settled\s*1$/ })).toBeVisible();

    // Switch to Discussions tab: active discussion card, collapsed Archived shelf, multi-project + New discussion menu.
    await userEvent.click(discussionsTab);
    await expect.element(discussionsTab).toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByTestId("sidebar-discussions-panel")).toBeVisible();
    await expect.element(screen.getByText("Server API refactor")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Architecture review for game engine")).toBeVisible();
    await expect.element(screen.getByText("Ended shader brainstorm")).not.toBeInTheDocument();

    const archivedToggle = screen.getByTestId("sidebar-archived-discussions-toggle");
    await expect.element(archivedToggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByRole("button", { name: /^Archived\s*1$/ })).toBeVisible();
    await userEvent.click(archivedToggle);
    await expect.element(archivedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Ended shader brainstorm")).toBeVisible();

    // Multi-project + New discussion opens a menu sorted with currently viewed project first (excluding scratch & archived).
    await userEvent.click(screen.getByTestId("sidebar-new-discussion-button"));
    const menu = page.getByTestId("sidebar-new-discussion-project-menu");
    await expect.element(menu).toBeVisible();
    const optionTexts = Array.from(
      document.querySelectorAll(
        '[data-testid="sidebar-new-discussion-project-option"] [data-slot="menu-item-label"]',
      ),
    ).map((node) => node.textContent?.trim());
    expect(optionTexts).toEqual(["server", "game"]);

    await userEvent.click(page.getByRole("menuitem", { name: "game" }));
    await vi.waitFor(() => {
      expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, gameProject.id), {
        search: { discussion: "new" },
      });
    });

    // Folder mode (boringSidebarEnabled) in Sessions also renders pure threads without discussions.
    await userEvent.click(sessionsTab);
    await act(() => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    });
    await expect.element(screen.getByText("Server API refactor").first()).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-discussion-row")).not.toBeInTheDocument();
  });

  it("launches a new discussion directly without a menu when exactly one project is eligible", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const soloProject = project("solo");
    const scratchProject: Project = { ...project("scratch"), isScratch: true };
    const startThread = vi.fn().mockResolvedValue(null);

    vi.mocked(useProjects).mockReturnValue([soloProject, scratchProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, soloProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    await expect.element(screen.getByText("No active discussions")).toBeVisible();
    await userEvent.click(screen.getByTestId("sidebar-new-discussion-button"));
    await expect
      .element(page.getByTestId("sidebar-new-discussion-project-menu"))
      .not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, soloProject.id), {
        search: { discussion: "new" },
      });
    });
  });

  it("navigates cross-project from a server thread in project A into a project B discussion in one click", async () => {
    using stack = new DisposableStack();
    const initialDraftState = useComposerDraftStore.getState();
    stack.defer(() => useComposerDraftStore.setState(initialDraftState, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const serverProject = project("server");
    const gameProject = project("game");
    const serverThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-server-1"),
      projectId: serverProject.id,
      title: "New thread",
    });
    const serverThreadRef = scopeThreadRef(envId, serverThread.id);
    const gameDiscussion = discussionItem(gameProject.id, {
      runId: "run-game-cross",
      title: "请你们看一下这个项目",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([serverProject, gameProject]);
    vi.mocked(readProjects).mockReturnValue([serverProject, gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([serverThread]);
    vi.mocked(readThreadShells).mockReturnValue([serverThread]);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.environmentId === envId && ref.threadId === serverThread.id ? serverThread : null,
    );
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([gameDiscussion]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: serverThreadRef });
    stack.defer(() => {
      vi.mocked(readProjects).mockRestore();
      vi.mocked(readThreadShells).mockRestore();
      vi.mocked(readThreadShell).mockRestore();
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/$environmentId/$threadId",
          validateSearch: validateChatDiscussionSearch,
        }),
        createRoute({
          getParentRoute: () => root,
          path: "/draft/$draftId",
          validateSearch: validateChatDiscussionSearch,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: [`/${envId}/${serverThread.id}`] }),
      disableGlobalCatchBoundary: true,
    });
    const navigateSpy = vi.spyOn(router, "navigate");
    const realNewThreadHandler = createNewThreadHandler(router);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: serverThread,
      defaultProjectRef: scopeProjectRef(envId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: realNewThreadHandler,
      routeDraftId: null,
      routeThreadRef: serverThreadRef,
    });

    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      { router: false, locale: false },
    );

    await expect.element(screen.getByTestId("sidebar-tab-discussions")).toBeVisible();
    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));

    const discussionRow = screen.getByTestId("sidebar-discussion-row");
    await expect.element(discussionRow).toBeVisible();
    await userEvent.click(discussionRow);

    await vi.waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/draft\/.+/);
      expect(router.state.location.search).toEqual({ discussion: "run-game-cross" });
    });
    // Single atomic navigation straight to /draft/$draftId?discussion=run-game-cross (no double navigate).
    expect(navigateSpy).toHaveBeenCalledOnce();
    const landedDraftId = decodeURIComponent(router.state.location.pathname.replace("/draft/", ""));
    const landedSession = useComposerDraftStore
      .getState()
      .getDraftSession(landedDraftId as DraftId);
    expect(landedSession?.projectId).toBe(gameProject.id);
    expect(landedSession?.environmentId).toBe(envId);
  });

  it("merges threads and discussions in global search regardless of active sidebar tab", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const serverProject = project("server");
    const gameProject = project("game");
    const matchingThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-alpha"),
      projectId: serverProject.id,
      title: "Alpha sync thread",
    });
    const matchingDiscussion = discussionItem(gameProject.id, {
      runId: "run-alpha",
      title: "Alpha architecture discussion",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([serverProject, gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([matchingThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([matchingDiscussion]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    // Switch to Discussions tab first, then search — both threads and discussions must appear.
    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    const searchInput = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(searchInput, "Alpha");

    await expect.element(screen.getByTestId("sidebar-tab-sessions")).not.toBeInTheDocument();
    const results = screen.getByRole("listbox", { name: "Thread search results" });
    await expect.element(results.getByText("Alpha sync thread")).toBeVisible();
    await expect.element(results.getByText("Alpha architecture discussion")).toBeVisible();
  });

  it("groups active discussions into native project folders when boringSidebarEnabled is true", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    const previousUiState = useUiStateStore.getState();
    useUiStateStore.setState({ projectExpandedById: {}, sidebarProjectScopeKeys: [] });
    stack.defer(() => useUiStateStore.setState(previousUiState, true));

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const serverProject = project("server");
    const emptyProject = project("empty");
    const gameThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-game-host"),
      projectId: gameProject.id,
      title: "Game host thread",
    });
    const serverThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-server-host"),
      projectId: serverProject.id,
      title: "Server host thread",
    });
    const gameDiscussions = Array.from({ length: 8 }, (_, index) =>
      discussionItem(gameProject.id, {
        runId: `run-game-${index}`,
        title: `Game discussion ${index}`,
        status: index === 7 ? "running" : "waiting",
        updatedAt: `2026-06-01T12:${String(59 - index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const serverDiscussion = discussionItem(serverProject.id, {
      runId: "run-server-0",
      title: "Server discussion 0",
      status: "waiting",
      updatedAt: "2026-06-01T11:00:00.000Z",
    });
    const endedGameDiscussion = discussionItem(gameProject.id, {
      runId: "run-game-ended",
      title: "Ended game brainstorm",
      status: "completed",
      updatedAt: "2026-06-01T08:00:00.000Z",
      endedAt: "2026-06-01T08:00:00.000Z",
    });
    const startThread = vi.fn().mockResolvedValue(null);
    const gameThreadRef = scopeThreadRef(envId, gameThread.id);

    vi.mocked(useProjects).mockReturnValue([gameProject, serverProject, emptyProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([gameThread, serverThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([
      ...gameDiscussions,
      serverDiscussion,
      endedGameDiscussion,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: gameThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: gameThread,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: gameThreadRef,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/$environmentId/$threadId",
          validateSearch: validateChatDiscussionSearch,
        }),
      ]),
      history: createMemoryHistory({
        initialEntries: [`/${envId}/${gameThread.id}?discussion=run-game-2`],
      }),
      disableGlobalCatchBoundary: true,
    });

    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      { router: false, locale: false },
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));

    // Only projects with active discussions appear as folders (empty project omitted).
    const folderNodes = () =>
      Array.from(
        screen.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-project-folder"]'),
      );
    await vi.waitFor(() => {
      expect(folderNodes()).toHaveLength(2);
    });
    const gameFolder = folderNodes().find((node) => node.textContent?.includes("game"))!;
    const gameToggle = gameFolder.querySelector<HTMLButtonElement>("button[data-project-folder]")!;
    const gameFolderRowId = gameToggle.dataset.sidebarRow!;
    expect(gameToggle.getAttribute("aria-expanded")).toBe("true");
    // Hidden running discussion behind Show more surfaces the working dot on the folder header.
    expect(gameToggle.textContent).toContain(", working");

    // Folder header in Discussions tab shows ONLY New discussion, never New thread.
    expect(gameFolder.querySelector('button[aria-label="New discussion in game"]')).not.toBeNull();
    expect(gameFolder.querySelector('button[aria-label="New thread in game"]')).toBeNull();

    // Preview shows 6 rows under the game folder + Show 2 more button.
    const gameChildRows = () =>
      screen.container.querySelectorAll(
        `[data-testid="sidebar-discussion-row"][data-sidebar-parent="${CSS.escape(gameFolderRowId)}"]`,
      );
    expect(gameChildRows()).toHaveLength(6);
    const showMoreButton = screen.getByRole("button", { name: "Show 2 more" });
    await expect.element(showMoreButton).toBeVisible();

    // Clicking Show 2 more reveals all 8 discussions and switches to Show less.
    await userEvent.click(showMoreButton);
    expect(gameChildRows()).toHaveLength(8);
    await expect.element(screen.getByText("Game discussion 7")).toBeVisible();
    const showLessButton = screen.getByRole("button", { name: "Show less" });
    await expect.element(showLessButton).toBeVisible();
    await userEvent.click(showLessButton);
    expect(gameChildRows()).toHaveLength(6);

    // Collapsing the folder keeps the active discussion (run-game-2) visible, shows hidden count 7, and keeps working dot.
    await userEvent.click(gameToggle);
    await expect.element(gameToggle).toHaveAttribute("aria-expanded", "false");
    expect(gameChildRows()).toHaveLength(1);
    await expect.element(screen.getByText("Game discussion 2")).toBeVisible();
    await expect.element(screen.getByText("Game discussion 0")).not.toBeInTheDocument();
    expect(gameToggle.textContent).toContain("7");
    expect(gameToggle.textContent).toContain(", working");
    await expect
      .element(screen.getByRole("button", { name: /^Show \d+ more$/ }))
      .not.toBeInTheDocument();

    // Folder-level New discussion button launches a new discussion in that project.
    const folderNewDiscussionButton = gameFolder.querySelector<HTMLButtonElement>(
      'button[aria-label="New discussion in game"]',
    )!;
    await act(() => folderNewDiscussionButton.click());
    await vi.waitFor(() => {
      expect(startThread).toHaveBeenCalledWith(scopeProjectRef(envId, gameProject.id), {
        search: { discussion: "new" },
      });
    });

    // Archived shelf stays docked and collapsible.
    const archivedToggle = screen.getByTestId("sidebar-archived-discussions-toggle");
    await expect.element(archivedToggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("Ended game brainstorm")).not.toBeInTheDocument();
    await userEvent.click(archivedToggle);
    await expect.element(archivedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Ended game brainstorm")).toBeVisible();

    // Sessions tab folder headers remain unchanged (both New thread and New discussion).
    await userEvent.click(screen.getByTestId("sidebar-tab-sessions"));
    const sessionsServerFolder = folderNodes().find((node) =>
      node.textContent?.includes("server"),
    )!;
    expect(
      sessionsServerFolder.querySelector('button[aria-label="New thread in server"]'),
    ).not.toBeNull();
    expect(
      sessionsServerFolder.querySelector('button[aria-label="New discussion in server"]'),
    ).not.toBeNull();
  });

  it("keeps flat discussion cards without project folders when boringSidebarEnabled is false", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });

    const envId = EnvironmentId.make("local");
    const serverProject = project("server");
    const gameProject = project("game");
    const serverDiscussion = discussionItem(serverProject.id, {
      runId: "run-flat-server",
      title: "Flat server discussion",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const gameDiscussion = discussionItem(gameProject.id, {
      runId: "run-flat-game",
      title: "Flat game discussion",
      status: "waiting",
      updatedAt: "2026-06-01T11:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([serverProject, gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([serverDiscussion, gameDiscussion]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    await expect.element(screen.getByTestId("sidebar-project-folder")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Flat server discussion")).toBeVisible();
    await expect.element(screen.getByText("Flat game discussion")).toBeVisible();
    const rows = Array.from(
      screen.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-discussion-row"]'),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.dataset.sidebarParent === undefined)).toBe(true);
  });

  it("excludes scratch and orphaned No project entries from + New discussion and folder discussion actions", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    const previousUiState = useUiStateStore.getState();
    useUiStateStore.setState({ projectExpandedById: {}, sidebarProjectScopeKeys: [] });
    stack.defer(() => useUiStateStore.setState(previousUiState, true));

    const envId = EnvironmentId.make("local");
    const serverProject = project("server");
    const gameProject = project("game");
    const scratchFlagged: Project = {
      ...project("scratch-flagged"),
      title: "No project",
      isScratch: true,
    };
    const scratchByConfigPath: Project = {
      ...project("scratch-by-path"),
      title: "Workspace scratch",
      workspaceRoot: "/dev/t3/scratch",
    };
    // Seeded dev DB / relocated home: workspaceRoot differs from serverConfig.scratchWorkspaceRoot,
    // so `isScratch` is unset, while title / message-square-dashed icon identify it as scratch.
    const orphanedNoProject: Project = {
      ...project("orphaned-no-project"),
      title: "No project",
      workspaceRoot: "/live/.t3/scratch",
      projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
      repositoryIdentity: null,
    };
    const orphanedRenamedScratch: Project = {
      ...project("orphaned-renamed"),
      title: "Scratchpad",
      workspaceRoot: "/old/.t3/scratch",
      projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
      repositoryIdentity: null,
    };
    const orphanedThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-orphaned-scratch"),
      projectId: orphanedNoProject.id,
      title: "Scratch note",
    });

    vi.mocked(useProjects).mockReturnValue([
      serverProject,
      gameProject,
      scratchFlagged,
      scratchByConfigPath,
      orphanedNoProject,
      orphanedRenamedScratch,
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([orphanedThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true, "/dev/t3/scratch")]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, serverProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    // Even in Sessions folder mode, an orphaned No project folder offers New thread but NOT New discussion.
    const orphanedFolder = Array.from(
      screen.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-project-folder"]'),
    ).find((node) => node.textContent?.includes("No project"))!;
    expect(orphanedFolder).toBeDefined();
    expect(
      orphanedFolder.querySelector('button[aria-label="New thread in No project"]'),
    ).not.toBeNull();
    expect(
      orphanedFolder.querySelector('button[aria-label="New discussion in No project"]'),
    ).toBeNull();

    // + New discussion menu excludes all scratch / No project variants.
    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    await userEvent.click(screen.getByTestId("sidebar-new-discussion-button"));
    await expect.element(page.getByTestId("sidebar-new-discussion-project-menu")).toBeVisible();
    const optionTexts = Array.from(
      document.querySelectorAll(
        '[data-testid="sidebar-new-discussion-project-option"] [data-slot="menu-item-label"]',
      ),
    ).map((node) => node.textContent?.trim());
    expect(optionTexts).toEqual(["server", "game"]);
  });

  it("renders Pinned and Archived sections and dispatches unpin, archive, unarchive, and reopen actions", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const pinnedDiscussion = discussionItem(gameProject.id, {
      runId: "run-pinned",
      title: "Pinned roadmap sync",
      status: "running",
      tags: [discussionProjectTag(gameProject.id), DISCUSSION_PINNED_TAG],
      updatedAt: "2026-06-01T12:30:00.000Z",
    });
    const activeDiscussion = discussionItem(gameProject.id, {
      runId: "run-active",
      title: "Active shader discussion",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const archivedDiscussion = discussionItem(gameProject.id, {
      runId: "run-archived",
      title: "Archived lighting notes",
      status: "waiting",
      tags: [discussionProjectTag(gameProject.id), DISCUSSION_ARCHIVED_TAG],
      updatedAt: "2026-06-01T11:00:00.000Z",
    });
    const legacyEndedDiscussion = discussionItem(gameProject.id, {
      runId: "run-ended",
      title: "Legacy ended review",
      status: "cancelled",
      updatedAt: "2026-06-01T10:00:00.000Z",
      endedAt: "2026-06-01T10:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([
      pinnedDiscussion,
      activeDiscussion,
      archivedDiscussion,
      legacyEndedDiscussion,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const updateSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "run")
      .mockImplementation(() => Effect.void);
    stack.defer(() => updateSpy.mockRestore());

    const canUpdateAtom = Atom.make(true);
    const deniedAtom = Atom.make(false);
    const permissionSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
      .mockImplementation((id) => (id === envId ? canUpdateAtom : deniedAtom));
    stack.defer(() => permissionSpy.mockRestore());

    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    // Tab badge counts pinned + active (2), and running dot reflects pinned running discussion.
    await expect
      .element(screen.getByTestId("sidebar-discussions-active-count"))
      .toHaveTextContent("2");
    await expect.element(screen.getByTestId("sidebar-discussions-running-dot")).toBeVisible();

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    await expect.element(screen.getByTestId("sidebar-pinned-discussions-header")).toBeVisible();

    const visibleRows = Array.from(
      screen.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-discussion-row"]'),
    );
    expect(visibleRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Pinned roadmap sync"),
      expect.stringContaining("Active shader discussion"),
    ]);

    // Unpin button on pinned row dispatches unpin.
    const unpinButton = screen.getByRole("button", { name: "Unpin discussion" });
    await unpinButton.click();
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(registry, {
        environmentId: envId,
        input: { runId: "run-pinned", turn: 0, action: { _tag: "unpin" } },
      });
    });

    // Archive button on active row dispatches archive.
    const activeRow = visibleRows[1]!;
    const archiveButton = activeRow.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive discussion"]',
    )!;
    expect(archiveButton).not.toBeNull();
    await act(() => archiveButton.click());
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(registry, {
        environmentId: envId,
        input: { runId: "run-active", turn: 0, action: { _tag: "archive" } },
      });
    });

    // Expand Archived shelf: both archived and legacy ended rows appear with Unarchive and Reopen buttons.
    const archivedToggle = screen.getByTestId("sidebar-archived-discussions-toggle");
    await expect.element(screen.getByRole("button", { name: /^Archived\s*2$/ })).toBeVisible();
    await userEvent.click(archivedToggle);
    await expect.element(screen.getByText("Archived lighting notes")).toBeVisible();
    await expect.element(screen.getByText("Legacy ended review")).toBeVisible();

    const unarchiveButton = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Unarchive discussion"]',
    )!;
    expect(unarchiveButton).not.toBeNull();
    await act(() => unarchiveButton.click());
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(registry, {
        environmentId: envId,
        input: { runId: "run-archived", turn: 0, action: { _tag: "unarchive" } },
      });
    });

    const reopenButton = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reopen discussion"]',
    )!;
    expect(reopenButton).not.toBeNull();
    await act(() => reopenButton.click());
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(registry, {
        environmentId: envId,
        input: { runId: "run-ended", turn: 0, action: { _tag: "reopen" } },
      });
    });

    // Revoking updateDiscussion permission hides lifecycle hover buttons while keeping the static pin icon.
    await act(() => {
      registry.set(canUpdateAtom, false);
    });
    expect(screen.container.querySelector('button[aria-label="Archive discussion"]')).toBeNull();
    expect(screen.container.querySelector('button[aria-label="Unarchive discussion"]')).toBeNull();
    expect(screen.container.querySelector('button[aria-label="Reopen discussion"]')).toBeNull();
    expect(screen.container.querySelector('button[aria-label="Unpin discussion"]')).toBeNull();
    await expect.element(screen.getByRole("img", { name: "Pinned" })).toBeVisible();
  });

  it("supports inline discussion rename with Enter to commit and Escape to cancel", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const discussion = discussionItem(gameProject.id, {
      runId: "run-rename",
      title: "Original discussion title",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([discussion]);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const updateSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "run")
      .mockImplementation(() => Effect.void);
    stack.defer(() => updateSpy.mockRestore());

    const canUpdateAtom = Atom.make(true);
    const deniedAtom = Atom.make(false);
    const permissionSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
      .mockImplementation((id) => (id === envId ? canUpdateAtom : deniedAtom));
    stack.defer(() => permissionSpy.mockRestore());

    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    const row = screen.getByTestId("sidebar-discussion-row");

    // Double-click -> Escape cancels without dispatching rename or navigating away on click #1.
    await userEvent.dblClick(row);
    const cancelInput = screen.getByRole("textbox", { name: "Discussion title" });
    await expect.element(cancelInput).toHaveValue("Original discussion title");
    expect(startThread).not.toHaveBeenCalled();
    await userEvent.fill(cancelInput, "Discarded edit");
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("textbox", { name: "Discussion title" }))
      .not.toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(startThread).not.toHaveBeenCalled();

    // Double-click -> Enter commits trimmed title without opening the discussion.
    await userEvent.dblClick(row);
    const commitInput = screen.getByRole("textbox", { name: "Discussion title" });
    await userEvent.fill(commitInput, "  Renamed architecture plan  ");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledExactlyOnceWith(registry, {
        environmentId: envId,
        input: {
          runId: "run-rename",
          turn: 0,
          action: { _tag: "rename", title: "Renamed architecture plan" },
        },
      });
    });
    expect(startThread).not.toHaveBeenCalled();

    // Single click still opens the discussion after the brief dblclick disambiguation window.
    await userEvent.click(row);
    await vi.waitFor(() => {
      expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, gameProject.id), {
        search: { discussion: "run-rename" },
      });
    });
  });

  it("wires context menu lifecycle actions, destructive delete confirmation, and navigates away when deleting the active discussion", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmThreadDelete: true });

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const hostThread = makeThreadFixture({
      environmentId: envId,
      id: ThreadId.make("thread-host"),
      projectId: gameProject.id,
      title: "Host thread",
    });
    const hostThreadRef = scopeThreadRef(envId, hostThread.id);
    const openDiscussion = discussionItem(gameProject.id, {
      runId: "run-open",
      title: "Open discussion to delete",
      status: "waiting",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([hostThread]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([openDiscussion]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: hostThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: hostThread,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: hostThreadRef,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const showContextMenu = vi.fn<(...args: unknown[]) => Promise<string | null>>();
    const confirmDialog = vi.fn<(...args: unknown[]) => Promise<boolean>>();
    vi.mocked(readLocalApi).mockReturnValue({
      contextMenu: { show: showContextMenu },
      dialogs: { confirm: confirmDialog },
    } as unknown as ReturnType<typeof readLocalApi>);
    stack.defer(() => vi.mocked(readLocalApi).mockRestore());

    const updateSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "run")
      .mockImplementation(() => Effect.void);
    stack.defer(() => updateSpy.mockRestore());

    const canUpdateAtom = Atom.make(true);
    const deniedAtom = Atom.make(false);
    const permissionSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
      .mockImplementation((id) => (id === envId ? canUpdateAtom : deniedAtom));
    stack.defer(() => permissionSpy.mockRestore());

    const registry = AtomRegistry.make();

    const root = createRootRoute({
      component: () => (
        <RegistryContext.Provider value={registry}>
          <SharedTooltipProvider>
            <SidebarProvider>
              <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
            </SidebarProvider>
          </SharedTooltipProvider>
        </RegistryContext.Provider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/$environmentId/$threadId",
          validateSearch: validateChatDiscussionSearch,
        }),
      ]),
      history: createMemoryHistory({
        initialEntries: [`/${envId}/${hostThread.id}?discussion=run-open`],
      }),
      disableGlobalCatchBoundary: true,
    });

    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      { router: false, locale: false },
    );

    // Search result context menu omits inline rename.
    const searchInput = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(searchInput, "Open discussion");
    showContextMenu.mockResolvedValueOnce(null);
    const searchRow = screen.getByTestId("sidebar-discussion-search-result");
    await act(() => {
      searchRow
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(showContextMenu).toHaveBeenCalledTimes(1));
    const searchMenuItems = showContextMenu.mock.calls[0]![0] as ReadonlyArray<{ id: string }>;
    expect(searchMenuItems.map((item) => item.id)).toEqual([
      "open-discussion",
      "open-run",
      "pin",
      "copy-link",
      "copy",
      "archive",
      "delete",
    ]);
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    const row = screen.getByTestId("sidebar-discussion-row");

    // Context menu -> Delete cancelled in confirm dialog does not mutate or navigate.
    showContextMenu.mockResolvedValueOnce("delete");
    confirmDialog.mockResolvedValueOnce(false);
    await act(() => {
      row
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(confirmDialog).toHaveBeenCalledWith(
      'Delete discussion "Open discussion to delete"?\nThis permanently removes this discussion and its transcript.',
      { variant: "destructive" },
    );
    expect(updateSpy).not.toHaveBeenCalled();
    expect(router.state.location.search).toEqual({ discussion: "run-open" });

    // Context menu -> Delete confirmed mutates and strips ?discussion from the active route.
    showContextMenu.mockResolvedValueOnce("delete");
    confirmDialog.mockResolvedValueOnce(true);
    await act(() => {
      row
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledExactlyOnceWith(registry, {
        environmentId: envId,
        input: { runId: "run-open", turn: 0, action: { _tag: "delete" } },
      });
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${hostThread.id}`);
      expect(router.state.location.search).toEqual({});
    });
  });

  it("cancels pending cross-row opens, handles rapid cross-row clicks and read-only rows immediately, and scrolls long rename titles to start", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const longTitle = `Leading prompt title ${"trailing prompt details ".repeat(14).trim()}`;
    const discussionA = discussionItem(gameProject.id, {
      runId: "run-a",
      title: longTitle,
      status: "waiting",
      updatedAt: "2026-06-01T12:02:00.000Z",
    });
    const discussionB = discussionItem(gameProject.id, {
      runId: "run-b",
      title: "Second discussion",
      status: "waiting",
      updatedAt: "2026-06-01T12:01:00.000Z",
    });

    vi.mocked(useProjects).mockReturnValue([gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([discussionA, discussionB]);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
    });

    const canUpdateAtom = Atom.make(true);
    const deniedAtom = Atom.make(false);
    const permissionSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
      .mockImplementation((id) => (id === envId ? canUpdateAtom : deniedAtom));
    stack.defer(() => permissionSpy.mockRestore());

    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    const rows = screen.container.querySelectorAll<HTMLElement>(
      '[data-testid="sidebar-discussion-row"]',
    );
    expect(rows).toHaveLength(2);
    const rowA = rows[0]!;
    const rowB = rows[1]!;

    // Inline rename of a long title selects all text while keeping scrollLeft at 0 (start visible).
    await userEvent.dblClick(rowA);
    const renameInput = screen
      .getByRole("textbox", { name: "Discussion title" })
      .element() as HTMLInputElement;
    expect(renameInput.selectionStart).toBe(0);
    expect(renameInput.selectionEnd).toBe(longTitle.length);
    await vi.waitFor(() => {
      expect(renameInput.scrollLeft).toBe(0);
    });
    await userEvent.keyboard("{Escape}");

    // Clicking row A then immediately clicking row B cancels row A's pending open so only row B opens.
    await userEvent.click(rowA);
    await userEvent.click(rowB);
    await vi.waitFor(() => {
      expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, gameProject.id), {
        search: { discussion: "run-b" },
      });
    });

    // Synthetic cross-row detail===2 click (macOS rapid click across rows) cancels row A and opens row B immediately.
    startThread.mockClear();
    await act(() => {
      rowA.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      rowB.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });
    expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, gameProject.id), {
      search: { discussion: "run-b" },
    });

    // Read-only rows (no updateDiscussion permission) open synchronously without deferral.
    startThread.mockClear();
    await act(() => {
      registry.set(canUpdateAtom, false);
    });
    await act(() => {
      rowA.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(envId, gameProject.id), {
      search: { discussion: "run-a" },
    });
  });

  it("clears sidebar search when opening a discussion, caps discussion search results at 50, and shows generic empty copy", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const gameProject = project("game");
    const manyDiscussions = Array.from({ length: 55 }, (_, index) =>
      discussionItem(gameProject.id, {
        runId: `run-bulk-${index}`,
        title: `Architecture review ${index}`,
        status: "waiting",
        updatedAt: `2026-06-01T12:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
      }),
    );

    vi.mocked(useProjects).mockReturnValue([gameProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue(manyDiscussions);
    vi.mocked(useThreadSearch).mockReturnValue({
      matches: [],
      query: "",
      isPending: false,
      isSettled: true,
      failed: false,
    });
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(envId, gameProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
      vi.mocked(useThreadSearch).mockRestore();
    });

    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-tab-discussions"));
    const searchInput = screen.getByRole("combobox", { name: "Search threads" });

    // Zero-match search from Discussions tab shows generic "No results found" instead of "No threads found".
    await userEvent.fill(searchInput, "zzz-nonexistent-query");
    await expect.element(screen.getByText("No results found")).toBeVisible();
    expect(screen.container.textContent).not.toContain("No threads found");

    // Matching >50 discussions caps rendered discussion search results at 50.
    await userEvent.fill(searchInput, "Architecture review");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelectorAll('[data-testid="sidebar-discussion-search-result"]')
          .length,
      ).toBe(50);
    });

    // Clicking a discussion search result opens it and clears the search query.
    const firstResult = screen.container.querySelector<HTMLElement>(
      '[data-testid="sidebar-discussion-search-result"]',
    )!;
    await userEvent.click(firstResult);
    await expect.element(searchInput).toHaveValue("");
    expect(startThread).toHaveBeenCalledTimes(1);
  });
});

describe("sidebar thread project name", () => {
  // regression: #57096 a thread in a repository's subfolder project showed the repository's name
  it("names a subfolder project, not its repository group, on the thread row", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example-org/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example-org/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example-org",
      name: "demo-repo",
      displayName: "example-org/demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const root = {
      ...project("demo-repo"),
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity,
    };
    const storefront = {
      ...project("storefront"),
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity,
    };
    vi.mocked(useProjects).mockReturnValue([root, storefront]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(storefront.id, 0)]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Thread 0, storefront" }))
      .toBeInTheDocument();
  });
});

describe("discussionRoom in-room implementation sidebar switching", () => {
  it("keeps DiscussionRoomSidebar mounted via discussionRoom, switches implementations and side chats, exits via external arrow or All threads, and falls back smoothly on deleted runs", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

    const envId = EnvironmentId.make("local");
    const appProject = project("app");
    const impl1Id = ThreadId.make("impl-thread-1");
    const impl2Id = ThreadId.make("impl-thread-2");
    const unrelatedThreadId = ThreadId.make("unrelated-thread-3");
    const runId = "run-room-1";
    const loadingRunId = "run-loading-42";
    const transientErrorRunId = "run-transient-77";
    const missingRunId = "run-deleted-99";
    const agyId = ProviderInstanceId.make("antigravity");
    const codexId = ProviderInstanceId.make("codex");

    const impl1Thread = makeThreadFixture({
      environmentId: envId,
      id: impl1Id,
      projectId: appProject.id,
      title: "Antigravity implementation",
      branch: "feat/agy-impl",
      worktreePath: "/projects/app/.wt-1",
    });
    const impl2Thread = makeThreadFixture({
      environmentId: envId,
      id: impl2Id,
      projectId: appProject.id,
      title: "Codex implementation",
      branch: "feat/codex-impl",
      worktreePath: "/projects/app/.wt-2",
    });

    const detail: WorkflowRunDetail = {
      run: {
        runId,
        workflow: DISCUSSION_WORKFLOW,
        version: 1,
        title: "Room architecture discussion",
        status: "waiting",
        detail: "message-2",
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        tags: [discussionProjectTag(appProject.id)],
        startedAt: "2026-06-01T10:00:00.000Z",
        updatedAt: "2026-06-01T10:05:00.000Z",
        endedAt: null,
      },
      discussion: {
        project: appProject.id,
        baseRef: "a".repeat(40),
        question: "How should we structure the sidebar?",
        mode: "chat",
        chat: {
          visibility: "public",
          recipients: [0, 1],
          automatic: false,
          quotes: [],
        },
        participants: [
          { name: "Antigravity", instanceId: agyId, model: "gemini-4-neon" },
          { name: "Codex", instanceId: codexId, model: "gpt-5.4" },
        ],
      },
      steps: [
        {
          name: "reply-0-0-0",
          kind: "agent",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: "member-0",
          turnId: "r0",
          environmentId: null,
          result: "Public answer",
          said: null,
          startedAt: "2026-06-01T10:00:01.000Z",
          endedAt: "2026-06-01T10:00:05.000Z",
        },
        {
          name: "message-1",
          kind: "wait",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: null,
          environmentId: null,
          result: {
            visibility: "single",
            audience: [1],
            recipients: [1],
            automatic: false,
            quotes: [],
            question: "Private follow-up with Codex",
            models: [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }],
          },
          said: null,
          startedAt: "2026-06-01T10:01:00.000Z",
          endedAt: "2026-06-01T10:01:00.000Z",
        },
        {
          name: "reply-1-0-1",
          kind: "agent",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: "member-1",
          turnId: "r1",
          environmentId: null,
          result: "Private reply",
          said: null,
          startedAt: "2026-06-01T10:01:02.000Z",
          endedAt: "2026-06-01T10:01:05.000Z",
        },
        {
          name: "impl-0",
          kind: "step",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: null,
          environmentId: null,
          result: {
            threadId: impl1Id,
            turn: 0,
            label: "Antigravity impl",
            member: 0,
            inheritedFrom: { member: 0, mode: "native_fork" },
            linkedAt: "2026-06-01T10:02:00.000Z",
          },
          said: null,
          startedAt: "2026-06-01T10:02:00.000Z",
          endedAt: "2026-06-01T10:02:00.000Z",
        },
        {
          name: "impl-1",
          kind: "step",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: null,
          environmentId: null,
          result: {
            threadId: impl2Id,
            turn: 0,
            label: "Codex impl",
            member: 1,
            inheritedFrom: { member: 1, mode: "portable_context" },
            linkedAt: "2026-06-01T10:03:00.000Z",
          },
          said: null,
          startedAt: "2026-06-01T10:03:00.000Z",
          endedAt: "2026-06-01T10:03:00.000Z",
        },
      ],
      references: [],
    };

    const validDetailAtom = Atom.make(AsyncResult.success(detail));
    const loadingDetailAtom = Atom.make(AsyncResult.initial<WorkflowRunDetail, Error>(true));
    const transientErrorDetailAtom = Atom.make(
      AsyncResult.failure<WorkflowRunDetail, Error>(
        Cause.fail(new Error("WebSocket disconnected")),
      ),
    );
    const missingDetailAtom = Atom.make(
      AsyncResult.failure<WorkflowRunDetail, WorkflowRequestError>(
        Cause.fail(
          new WorkflowRequestError({
            message: `Workflow run ${missingRunId} was not found.`,
          }),
        ),
      ),
    );
    const discussionRunSpy = vi
      .spyOn(serverEnvironment, "discussionRun")
      .mockImplementation(({ runId: targetRunId }) =>
        targetRunId === runId
          ? validDetailAtom
          : targetRunId === loadingRunId
            ? (loadingDetailAtom as never)
            : targetRunId === transientErrorRunId
              ? (transientErrorDetailAtom as never)
              : (missingDetailAtom as never),
      );
    stack.defer(() => discussionRunSpy.mockRestore());

    const threadsModule = await import("../state/threads");
    const impl1ShellAtom = Atom.make<EnvironmentThreadShell | null>(impl1Thread);
    const impl2ShellAtom = Atom.make<EnvironmentThreadShell | null>(impl2Thread);
    const nullShellAtom = Atom.make<EnvironmentThreadShell | null>(null);
    const quietShellSpy = vi
      .spyOn(threadsModule.environmentThreadShells, "quietThreadShellAtom")
      .mockImplementation((ref) =>
        ref.threadId === impl1Id
          ? impl1ShellAtom
          : ref.threadId === impl2Id
            ? impl2ShellAtom
            : nullShellAtom,
      );
    stack.defer(() => quietShellSpy.mockRestore());

    vi.mocked(useProjects).mockReturnValue([appProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([impl1Thread, impl2Thread]);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === impl1Id ? impl1Thread : ref.threadId === impl2Id ? impl2Thread : null,
    );
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([envId]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[envId, workflowsServerConfig(envId, true)]]),
    );
    vi.mocked(useSidebarDiscussions).mockReturnValue([
      discussionItem(appProject.id, {
        runId,
        title: "Room architecture discussion",
        status: "waiting",
        updatedAt: "2026-06-01T10:05:00.000Z",
      }),
    ]);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: impl1Thread,
      defaultProjectRef: scopeProjectRef(envId, appProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: scopeThreadRef(envId, impl1Id),
    });
    stack.defer(() => {
      vi.mocked(readThreadShell).mockRestore();
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useSidebarDiscussions).mockRestore();
      clearStagedDiscussionAudience(envId, runId);
      forgetRememberedDiscussionImplementationSource(envId, impl1Id);
    });

    const hostProviders = [
      {
        instanceId: agyId,
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "Antigravity",
        enabled: true,
        installed: true,
        status: "ready" as const,
        isDefault: true,
        isAvailable: true,
        models: [],
        snapshot: {
          instanceId: agyId,
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready" as const,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-06-01T10:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [],
        },
      },
      {
        instanceId: codexId,
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready" as const,
        isDefault: false,
        isAvailable: true,
        models: [],
        snapshot: {
          instanceId: codexId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready" as const,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-06-01T10:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [],
        },
      },
    ];

    let routerRef: { state: { location: { pathname: string } } } | null = null;
    vi.mocked(useThreadRouteTarget).mockImplementation(() => {
      const segments = (routerRef?.state.location.pathname ?? "").split("/").filter(Boolean);
      const activeThreadId = segments.length === 2 ? ThreadId.make(segments[1]!) : impl1Id;
      return {
        kind: "server",
        threadRef: scopeThreadRef(envId, activeThreadId),
      };
    });
    const onInvalidDiscussionRoom = vi.fn();
    const registry = AtomRegistry.make();
    const RouteShell = () => {
      const location = useLocation();
      const discussionParam = selectDiscussionSearchParam(location);
      const discussionRoomParam = selectDiscussionRoomSearchParam(location);
      const segments = location.pathname.split("/").filter(Boolean);
      const activeThreadId = segments.length === 2 ? ThreadId.make(segments[1]!) : impl1Id;
      return (
        <RegistryContext.Provider value={registry}>
          <SharedTooltipProvider>
            <DiscussionSidebarSlotProvider resetKey={discussionParam ?? discussionRoomParam}>
              <SidebarProvider>
                <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
                {discussionParam === null && discussionRoomParam !== null ? (
                  <DiscussionRoomSidebarHost
                    environmentId={envId}
                    projectId={appProject.id}
                    activeThreadId={activeThreadId}
                    runId={discussionRoomParam}
                    gitCwd={appProject.workspaceRoot}
                    baseRef={"a".repeat(40)}
                    providers={hostProviders}
                    workspaceHost={null}
                    hasWorkingTreeChanges={false}
                    handleNewThread={vi.fn().mockResolvedValue(null)}
                    onInvalidDiscussionRoom={onInvalidDiscussionRoom}
                  />
                ) : null}
              </SidebarProvider>
            </DiscussionSidebarSlotProvider>
          </SharedTooltipProvider>
        </RegistryContext.Provider>
      );
    };

    const root = createRootRoute({ component: RouteShell });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/$environmentId/$threadId",
          validateSearch: validateChatThreadDiscussionSearch,
        }),
      ]),
      history: createMemoryHistory({
        initialEntries: [`/${envId}/${impl1Id}?discussionRoom=${runId}`],
      }),
      disableGlobalCatchBoundary: true,
    });
    routerRef = router;
    await router.load();

    // Uses a custom memory router with route search validation for discussionRoom navigation.
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    // 1. Sidebar stays in DiscussionRoomSidebar with impl1 highlighted and Main room NOT highlighted.
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-discussion-room-sidebar]")).not.toBeNull();
    });
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-discussion-room-sidebar]")!)
      .toBeVisible();
    const mainRoomBtn = screen.getByRole("button", { name: /^Main room/ });
    expect(mainRoomBtn.element().getAttribute("aria-current")).toBeNull();
    const impl1Row = screen.getByRole("button", { name: /^Antigravity impl/ });
    expect(impl1Row.element().getAttribute("aria-current")).toBe("true");
    await expect.element(screen.getByText("Fork", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Summary", { exact: true })).toBeVisible();

    // 2. Clicking another implementation row switches directly to impl2 with discussionRoom preserved.
    await userEvent.click(screen.getByRole("button", { name: /^Codex impl/ }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${impl2Id}`);
      expect(router.state.location.search).toEqual({ discussionRoom: runId });
    });
    await vi.waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: /^Codex impl/ })
          .element()
          .getAttribute("aria-current"),
      ).toBe("true");
    });

    // 3. Clicking a side chat channel stages its audience and navigates to ?discussion=<runId>.
    await userEvent.click(screen.getByRole("button", { name: /Private chat with Codex/ }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${impl2Id}`);
      expect(router.state.location.search).toEqual({ discussion: runId });
    });
    expect(readStagedDiscussionAudience(envId, runId)?.audience).toEqual([1]);

    // 4. Navigating back to ?discussionRoom and clicking external arrow exits to standalone thread (search: {}).
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: impl2Id },
      search: { discussionRoom: runId },
    });
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-discussion-room-sidebar]")!)
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Open Codex impl in all threads" }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${impl2Id}`);
      expect(router.state.location.search).toEqual({});
    });
    await expect.element(screen.getByTestId("sidebar-tab-sessions")).toBeVisible();

    // 5. Clicking "All threads" from ?discussionRoom also exits to standalone thread (search: {}).
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: impl1Id },
      search: { discussionRoom: runId },
    });
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-discussion-room-sidebar]")!)
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "All threads" }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${impl1Id}`);
      expect(router.state.location.search).toEqual({});
    });
    await expect.element(screen.getByTestId("sidebar-tab-sessions")).toBeVisible();

    // 6. Missing/deleted run (definitive WorkflowRequestError) falls back to the global sidebar,
    // clears remembered discussion source, and clears the stale URL param.
    rememberDiscussionImplementationSource({
      environmentId: envId,
      projectId: appProject.id,
      threadId: impl1Id,
      runId: missingRunId,
      title: "Deleted discussion",
    });
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: impl1Id },
      search: { discussionRoom: missingRunId },
    });
    await expect.element(screen.getByTestId("sidebar-tab-sessions")).toBeVisible();
    expect(screen.container.querySelector("[data-discussion-room-sidebar]")).toBeNull();
    await vi.waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
    expect(readRememberedDiscussionImplementationSource(envId, impl1Id)).toBeNull();
    expect(onInvalidDiscussionRoom).toHaveBeenCalledWith(missingRunId);

    // 7. Unlinked thread with a valid ?discussionRoom= releases the slot and strips ?discussionRoom= from the URL.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: unrelatedThreadId },
      search: { discussionRoom: runId },
    });
    await expect.element(screen.getByTestId("sidebar-tab-sessions")).toBeVisible();
    expect(screen.container.querySelector("[data-discussion-room-sidebar]")).toBeNull();
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${envId}/${unrelatedThreadId}`);
      expect(router.state.location.search).toEqual({});
    });

    // 8. Initial loading state keeps ?discussionRoom= intact until workflowRun settles.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: impl1Id },
      search: { discussionRoom: loadingRunId },
    });
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-discussion-room-sidebar]")).not.toBeNull();
    });
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-discussion-room-sidebar]")!)
      .toBeVisible();
    expect(router.state.location.search).toEqual({ discussionRoom: loadingRunId });

    // 9. Transient network/disconnect errors MUST NOT wipe ?discussionRoom= or discussion memory.
    onInvalidDiscussionRoom.mockClear();
    rememberDiscussionImplementationSource({
      environmentId: envId,
      projectId: appProject.id,
      threadId: impl1Id,
      runId: transientErrorRunId,
      title: "Temporarily disconnected discussion",
    });
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: impl1Id },
      search: { discussionRoom: transientErrorRunId },
    });
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-discussion-room-sidebar]")).not.toBeNull();
    });
    expect(router.state.location.search).toEqual({ discussionRoom: transientErrorRunId });
    expect(readRememberedDiscussionImplementationSource(envId, impl1Id)?.runId).toBe(
      transientErrorRunId,
    );
    expect(onInvalidDiscussionRoom).not.toHaveBeenCalled();
  });
});
