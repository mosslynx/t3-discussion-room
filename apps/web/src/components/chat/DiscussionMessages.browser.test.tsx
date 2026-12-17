import { RegistryContext } from "@effect/atom-react";
import {
  DISCUSSION_WORKFLOW,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type DiscussionInput,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { serverEnvironment } from "../../state/server";
import { SidebarDiscussionRow } from "../sidebar/SidebarDiscussionRow";
import { PopoverCreateHandle } from "../ui/popover";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import {
  discussionOutlineTurns,
  discussionSources,
  discussionTimeline,
  discussionViewItems,
  type DiscussionJumpTarget,
} from "./discussion.logic";
import { DiscussionDetailsPanel } from "./DiscussionDetailsPanel";
import { DiscussionMessages } from "./DiscussionMessages";
import type { Audience } from "./DiscussionShare";
import { DiscussionTimelineNav } from "./DiscussionTimelineNav";

const environmentId = EnvironmentId.make("env-local");
const agyInstanceId = ProviderInstanceId.make("antigravity");
const codexInstanceId = ProviderInstanceId.make("codex");

const providers: ReadonlyArray<ProviderInstanceEntry> = [
  {
    instanceId: agyInstanceId,
    driverKind: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: true,
    isAvailable: true,
    models: [],
    snapshot: {
      instanceId: agyInstanceId,
      driver: ProviderDriverKind.make("antigravity"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-06-01T10:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  },
  {
    instanceId: codexInstanceId,
    driverKind: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: false,
    isAvailable: true,
    models: [],
    snapshot: {
      instanceId: codexInstanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-06-01T10:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  },
];

const options = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>([
  [agyInstanceId, [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }]],
  [codexInstanceId, [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }]],
]);

const labels = {
  single: "Private chat",
  independent: "Independent answers",
  public: "Public discussion",
  group: "Group",
};

function completedStep(name: string, threadId: string | null, result: unknown): WorkflowStep {
  return {
    name,
    kind: threadId ? "agent" : "step",
    status: "completed",
    attempts: 1,
    detail: null,
    threadId,
    environmentId: null,
    result: result as WorkflowStep["result"],
    said: null,
    startedAt: "2026-06-01T10:00:00.000Z",
    endedAt: "2026-06-01T10:01:00.000Z",
  };
}

function makeFixture() {
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Round 0 public question",
    mode: "chat",
    chat: {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
    },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  const steps: WorkflowStep[] = [
    completedStep("reply-0-0-0", "t-agy-0", "Round 0 agy reply"),
    completedStep("reply-0-0-1", "t-codex-0", "Round 0 codex reply"),
    completedStep("message-1", null, {
      visibility: "independent",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 1 independent question",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-1", "Round 1 agy independent"),
    completedStep("reply-1-0-1", "t-codex-1", "Round 1 codex secret"),
    completedStep("message-2", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 2 public question",
      models,
    }),
    completedStep("reply-2-0-0", "t-agy-2", "Round 2 agy reply"),
    completedStep("message-3", null, {
      visibility: "independent",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 3 independent question",
      models,
    }),
    completedStep("reply-3-0-0", "t-agy-3", "Round 3 agy independent"),
    completedStep("reply-3-0-1", "t-codex-3", "Round 3 codex secret"),
  ];

  const data: WorkflowRunDetail = {
    run: {
      runId: "run-1",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Private context test",
      status: "waiting",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:01:00.000Z",
      endedAt: null,
    },
    steps,
    references: [],
    questions: [],
    discussion,
  };

  const allTimeline = discussionTimeline(discussion, steps);
  const sources = discussionSources(allTimeline, discussion.participants);
  return { data, allTimeline, sources };
}

function renderView(
  fixture: ReturnType<typeof makeFixture>,
  audience: Audience,
  overrides: Partial<ComponentProps<typeof DiscussionMessages>> = {},
) {
  const viewTimeline = discussionViewItems(
    fixture.allTimeline,
    audience,
    fixture.data.discussion!.participants.length,
  );
  return (
    <DiscussionMessages
      environmentId={environmentId}
      detailsThreadRef={null}
      data={fixture.data}
      jumpToEnd={{ current: null }}
      timeline={viewTimeline}
      viewTimeline={viewTimeline}
      allTimeline={fixture.allTimeline}
      audience={audience}
      onViewAudience={vi.fn()}
      sources={fixture.sources}
      onShare={vi.fn()}
      selectedQuotes={[]}
      labels={labels}
      providers={providers}
      options={options}
      onQuote={vi.fn()}
      onReply={vi.fn()}
      disabled={false}
      findOpen={false}
      findQuery=""
      activeFindMatch={null}
      findNavigationId={0}
      showScrollToBottom={false}
      onShowScrollToBottomChange={vi.fn()}
      {...overrides}
    />
  );
}

function makeOpenFloorFixture(extraSteps: WorkflowStep[] = []) {
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "How should we structure the cache?",
    mode: "chat",
    chat: {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 3,
      quotes: [],
    },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  const steps: WorkflowStep[] = [
    completedStep("reply-0-0-0", "t-agy-0", "Antigravity initial cache proposal"),
    completedStep("reply-0-0-1", "t-codex-0", "Codex cache critique and counterproposal"),
    completedStep("reply-0-1-0", "t-agy-0", "Antigravity converges on hybrid cache"),
    ...extraSteps,
  ];

  const data: WorkflowRunDetail = {
    run: {
      runId: "run-open-floor",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Cache design discussion",
      status: "waiting",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:01:00.000Z",
      endedAt: null,
    },
    steps,
    references: [],
    questions: [],
    discussion,
  };

  const allTimeline = discussionTimeline(discussion, steps);
  const sources = discussionSources(allTimeline, discussion.participants);
  return { data, allTimeline, sources, models };
}

it("toggles inherited branch context as native rows without details or nested scrollbars and expands earlier rounds", async () => {
  const fixture = makeFixture();
  await using screen = await render(renderView(fixture, [0]));

  expect(screen.container.querySelector("details")).toBeNull();
  const trigger = screen.getByRole("button", {
    name: "Inherited context (4 rounds · 2 public, 2 independent)",
  });
  await expect.element(trigger).toBeVisible();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(
      screen.getByText(
        "This view inherits the context shown above. Messages here stay private to you and the selected members and will not flow back into the public discussion.",
      ),
    )
    .toBeVisible();
  expect(screen.container.querySelector(".border-dashed")).toBeNull();
  await expect.element(screen.getByText("Round 3 agy independent")).not.toBeInTheDocument();

  await trigger.click();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(
      screen.getByText(
        "This view inherits the context shown above. Messages here stay private to you and the selected members and will not flow back into the public discussion.",
      ),
    )
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Inherited context above · messages below stay private"))
    .toBeVisible();

  await expect.element(screen.getByText("Round 1 independent question")).toBeVisible();
  await expect.element(screen.getByText("Round 2 public question")).toBeVisible();
  await expect.element(screen.getByText("Round 3 agy independent")).toBeVisible();
  await expect.element(screen.getByText("Gemini 4 Neon").first()).toBeVisible();
  await expect.element(screen.getByText("Round 0 public question")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Round 1 codex secret")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Round 3 codex secret")).not.toBeInTheDocument();
  expect(screen.container.querySelectorAll(".overflow-y-auto").length).toBe(1);

  const showEarlier = screen.getByRole("button", { name: "Show earlier (1)" });
  await expect.element(showEarlier).toBeVisible();
  await showEarlier.click();

  await expect.element(screen.getByText("Round 0 public question")).toBeVisible();
  await expect.element(screen.getByText("Round 0 codex reply")).toBeVisible();
  await expect.element(screen.getByText("GPT-5.4")).toBeVisible();
  await expect.element(showEarlier).not.toBeInTheDocument();

  await screen.rerender(renderView(fixture, [1]));
  const codexTrigger = screen.getByRole("button", {
    name: "Inherited context (4 rounds · 2 public, 2 independent)",
  });
  await expect.element(codexTrigger).toHaveAttribute("aria-expanded", "false");

  await screen.rerender(renderView(fixture, [0]));
  await expect
    .element(
      screen.getByRole("button", {
        name: "Inherited context (4 rounds · 2 public, 2 independent)",
      }),
    )
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Round 0 public question")).toBeVisible();
});

it("renders Chinese inherited context copy naturally without 单聊", async () => {
  const fixture = makeFixture();
  await using screen = await render(renderView(fixture, [0]), { locale: "zh" });

  const trigger = screen.getByRole("button", {
    name: "已继承上下文（4 轮 · 2 轮公开讨论、2 轮独立回答）",
  });
  await expect.element(trigger).toBeVisible();
  expect(screen.container.textContent).not.toContain("单聊");

  await trigger.click();
  await expect.element(screen.getByRole("button", { name: "展开更早的 1 轮" })).toBeVisible();
  await expect.element(screen.getByText("以上为继承上下文 · 以下消息仅本私聊可见")).toBeVisible();
  expect(screen.container.textContent).not.toContain("单聊");
});

it("renders running, structured completed, markdown fallback, and failed round summary cards and wires decision and summarize callbacks", async () => {
  const onSummarize = vi.fn();
  const onUseDecision = vi.fn();

  const runningFixture = makeOpenFloorFixture([
    {
      ...completedStep("summary-0", "t-sum-0", null),
      status: "running",
      endedAt: null,
    },
  ]);

  await using screen = await render(
    renderView(runningFixture, null, { onSummarize, onUseDecision }),
  );
  expect(screen.container.querySelector('[data-discussion-turn="0"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-timeline-row-id="summary-0"]')).not.toBeNull();
  await expect.element(screen.getByText("Summarizing this round…")).toBeVisible();
  await expect
    .element(screen.getByText("Merging consensus, disagreements, and open decisions…"))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Summarize this round" }))
    .not.toBeInTheDocument();

  const completedFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Converge on an LRU memory cache with SQLite fallback",
      conclusions: [
        {
          text: "Use `?pure=1` for read-through cache validation",
          members: ["Antigravity", "Codex"],
        },
      ],
      disagreements: [
        {
          topic: "Default TTL",
          positions: [
            { member: "Antigravity", stance: "30 seconds" },
            { member: "Codex", stance: "5 minutes" },
          ],
        },
      ],
      decisions: ["Choose default cache TTL (30s vs 5m)"],
    }),
  ]);

  await screen.rerender(renderView(completedFixture, null, { onSummarize, onUseDecision }));
  await expect.element(screen.getByText("Round summary")).toBeVisible();
  await expect.element(screen.getByText("Summarized by Codex")).toBeVisible();
  await expect
    .element(screen.getByText("Converge on an LRU memory cache with SQLite fallback"))
    .toBeVisible();
  await expect.element(screen.getByText("Default TTL")).toBeVisible();
  await expect.element(screen.getByText("30 seconds")).toBeVisible();

  // Completed summary collapses the underlying multi-reply discussion process by default.
  const expandProcess = screen.getByRole("button", { name: /Show full discussion \(3 replies\)/ });
  await expect.element(expandProcess).toBeVisible();
  await expect.element(expandProcess).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(screen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();

  const decisionButton = screen.getByRole("button", {
    name: "Choose default cache TTL (30s vs 5m)",
  });
  await decisionButton.click();
  expect(onUseDecision).toHaveBeenCalledWith("Choose default cache TTL (30s vs 5m)");

  await screen.getByRole("button", { name: "Re-summarize" }).click();
  const resummarizeDialog = page.getByRole("dialog");
  await expect.element(resummarizeDialog.getByText("Summarize with")).toBeVisible();
  await resummarizeDialog.getByRole("button", { name: "Antigravity" }).click();
  expect(onSummarize).toHaveBeenCalledWith(0, 0);

  const fallbackFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 0,
      model: "gemini-4-neon",
      headline: "Markdown fallback summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "Markdown fallback summary\n\n- Keep one cache tier for MVP",
    }),
  ]);
  await screen.rerender(renderView(fallbackFixture, null, { onSummarize, onUseDecision }));
  await expect.element(screen.getByText("Keep one cache tier for MVP")).toBeVisible();
  await expect.element(screen.getByText("Key conclusions")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Open disagreements")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Needs your decision")).not.toBeInTheDocument();

  const failedFixture = makeOpenFloorFixture([
    {
      ...completedStep("summary-0", "t-sum-0", null),
      status: "failed",
      detail: "Rate limit exceeded",
    },
  ]);
  await screen.rerender(renderView(failedFixture, null, { onSummarize, onUseDecision }));
  await expect.element(screen.getByText("Round summary failed")).toBeVisible();
  await expect.element(screen.getByText("Rate limit exceeded")).toBeVisible();
  await screen.getByRole("button", { name: "Retry summary" }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, 0);
});

it("toggles whole-turn and single-reply collapse and triggers summarize and continue actions", async () => {
  const onSummarize = vi.fn();
  const onContinueOpenFloor = vi.fn();
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const fixture = makeOpenFloorFixture([
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 2,
      quotes: [],
      question: "Let's finalize eviction policy",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-1", "Antigravity suggests LRU eviction"),
    completedStep("reply-1-0-1", "t-codex-1", "Codex agrees on LRU eviction"),
  ]);

  await using screen = await render(
    renderView(fixture, null, {
      onSummarize,
      onContinueOpenFloor,
      canContinue: true,
    }),
  );

  // Earlier open-floor turn (turn 0) collapses by default while latest turn (turn 1) stays expanded.
  const expandTurn0 = screen.getByRole("button", { name: /Show full discussion \(3 replies\)/ });
  await expect.element(expandTurn0).toBeVisible();
  await expect
    .element(screen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Antigravity suggests LRU eviction")).toBeVisible();
  await expect.element(screen.getByText("Codex agrees on LRU eviction")).toBeVisible();

  await expandTurn0.click();
  await expect.element(screen.getByText("Antigravity initial cache proposal")).toBeVisible();
  await expect.element(screen.getByText("Open floor · 3 replies")).toBeVisible();

  const collapseTurn0 = screen.getByRole("button", { name: "Collapse discussion" }).first();
  await collapseTurn0.click();
  await expect
    .element(screen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();

  // Single-reply collapse and expand on turn 1.
  const collapseFirstReply = screen.getByRole("button", { name: "Collapse reply" }).first();
  await collapseFirstReply.click();
  const collapsedRow = screen.getByRole("button", {
    name: /Antigravity.*Antigravity suggests LRU eviction/,
  });
  await expect.element(collapsedRow).toBeVisible();
  await expect.element(collapsedRow).toHaveAttribute("aria-expanded", "false");

  await collapsedRow.click();
  await expect.element(screen.getByText("Antigravity suggests LRU eviction")).toBeVisible();

  // Wrap-up actions on turn 1.
  await expect.element(screen.getByText("Open floor ended · 2 replies")).toBeVisible();
  await screen.getByRole("button", { name: "Summarize this round" }).last().click();
  expect(onSummarize).toHaveBeenCalledWith(1, 1);

  await screen.getByRole("button", { name: "Choose member to summarize" }).last().click();
  const memberPickerDialog = page.getByRole("dialog");
  await expect.element(memberPickerDialog.getByText("Summarize with")).toBeVisible();
  await memberPickerDialog.getByRole("button", { name: "Antigravity" }).click();
  expect(onSummarize).toHaveBeenCalledWith(1, 0);

  await screen.getByRole("button", { name: "Continue discussion" }).click();
  expect(onContinueOpenFloor).toHaveBeenCalledWith(
    expect.objectContaining({
      turn: 1,
    }),
  );
});

it("collapses member replies by default in DiscussionTimelineNav, shows compact round summary shortcuts, and expands replies on click", async () => {
  const onJump = vi.fn();
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Adopt hybrid memory cache",
      conclusions: [{ text: "Use LRU eviction", members: ["Antigravity", "Codex"] }],
      disagreements: [],
      decisions: ["Pick default TTL"],
    }),
    completedStep("message-1", null, {
      visibility: "single",
      recipients: [0],
      automatic: false,
      quotes: [],
      question: "Private benchmark check",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-priv", "Benchmark shows 2ms p99"),
    completedStep("message-2", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Finalize rollout checklist",
      models,
    }),
    completedStep("reply-2-0-0", "t-agy-2", "Rollout checklist ready"),
  ]);
  const outlineTurns = discussionOutlineTurns(
    fixture.allTimeline,
    fixture.data.steps,
    fixture.data.discussion!.participants,
  );

  await using screen = await render(
    <DiscussionTimelineNav
      turns={outlineTurns}
      members={fixture.data.discussion!.participants}
      providers={providers}
      activeScope="public"
      activeTurn={null}
      onJump={onJump}
    />,
  );

  // Member replies stay collapsed by default across all rounds, including the active round.
  await expect.element(screen.getByText("Rollout checklist ready")).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Antigravity converges on hybrid cache"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Benchmark shows 2ms p99")).not.toBeInTheDocument();

  // Round 1 shows its compact 1-line Round summary shortcut + decision badge without the 2-line headline.
  await expect.element(screen.getByText("Round summary")).toBeVisible();
  await expect.element(screen.getByText("1 decision")).toBeVisible();
  await expect.element(screen.getByText("Adopt hybrid memory cache")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: /Round summary.*1 decision/ }).click();
  expect(onJump).toHaveBeenCalledWith({
    audience: null,
    turn: 0,
    rowId: "summary-0",
    kind: "summary",
  });

  // Expand round 1 (turn 0) via chevron to reveal and jump to individual member replies.
  await screen.getByRole("button", { name: "Expand round 1" }).click();
  await expect.element(screen.getByText("Antigravity converges on hybrid cache")).toBeVisible();

  await screen
    .getByRole("button", { name: /Antigravity.*Antigravity converges on hybrid cache/ })
    .click();
  expect(onJump).toHaveBeenCalledWith({
    audience: null,
    turn: 0,
    rowId: "reply-0-1-0",
    kind: "reply",
    replyName: "reply-0-1-0",
  });

  // Cross-view private turn displays member badge and passes its audience on click.
  await screen.getByRole("button", { name: /Private benchmark check/ }).click();
  expect(onJump).toHaveBeenCalledWith({
    audience: [0],
    turn: 1,
    rowId: "message-1",
    kind: "turn",
  });
});

it("collapses static workspace details once a discussion starts and shows the discussion timeline in DiscussionDetailsPanel", async () => {
  const onJumpToTarget = vi.fn();
  const threadRef = {
    environmentId,
    threadId: ThreadId.make("discussion-details-test"),
  };
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  useRightPanelStore.getState().setThreadPanelOpen(threadRef, "inline", true);

  const anchor = document.createElement("div");
  document.body.append(anchor);
  using _anchorCleanup = { [Symbol.dispose]: () => anchor.remove() };
  const handle = PopoverCreateHandle();
  const container = { width: 1200, height: 800 };
  const placement = { x: 908, y: 0, right: 12, width: 280, height: 760 } as const;
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Hybrid memory cache agreed",
      conclusions: [],
      disagreements: [],
      decisions: [],
    }),
  ]);
  const baseHost = {
    threadRef,
    anchor: { current: anchor },
    handle,
    keybindings: [],
    availableEditors: [],
    showOpenInPicker: false,
    openInShortcutEnabled: false,
    activeProjectScripts: undefined,
    preferredScriptId: null,
    onRunProjectScript: vi.fn(),
    onAddProjectScript: vi.fn(),
    onUpdateProjectScript: vi.fn(),
    onDeleteProjectScript: vi.fn(),
  };
  const renderPanel = (started: boolean) => (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        measureDetailsCard: () => {},
        detailsCardTopInset: 0,
        preferredDetailsCard: placement,
        detailsCardPlacement: placement,
      }}
    >
      <DiscussionDetailsPanel
        host={baseHost}
        environmentId={environmentId}
        gitCwd={null}
        baseRef={"a".repeat(40)}
        members={fixture.data.discussion!.participants}
        selections={[
          { instanceId: agyInstanceId, model: "gemini-4-neon" },
          { instanceId: codexInstanceId, model: "gpt-5.4" },
        ]}
        providers={providers}
        options={options}
        timeline={started ? fixture.allTimeline : []}
        steps={started ? fixture.data.steps : []}
        activeTurn={0}
        onJumpToTarget={onJumpToTarget}
        runActive
        canEditModels={false}
        audience={null}
        onViewAudience={vi.fn()}
        onMemberModel={vi.fn()}
      />
    </ChatCanvasContext>
  );

  // Before the discussion starts, workspace controls stay expanded and no timeline section renders.
  await using screen = await render(renderPanel(false));
  await expect.element(screen.getByText("Base commit")).toBeVisible();
  await expect.element(screen.getByText(/Discussion timeline/)).not.toBeInTheDocument();

  // After the discussion starts, workspace collapses to a single expandable row and timeline renders.
  await screen.rerender(renderPanel(true));
  const workspaceToggle = screen.getByRole("button", { name: /Workspace.*aaaaaaaa/ });
  await expect.element(workspaceToggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Base commit")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Discussion timeline · 1 round")).toBeVisible();
  await expect.element(screen.getByText("Round summary")).toBeVisible();
  await expect.element(screen.getByText("Hybrid memory cache agreed")).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("No side chats yet")).toBeVisible();

  await workspaceToggle.click();
  await expect.element(workspaceToggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Base commit")).toBeVisible();

  await screen.getByRole("button", { name: "Round summary" }).click();
  expect(onJumpToTarget).toHaveBeenCalledWith({
    audience: null,
    turn: 0,
    rowId: "summary-0",
    kind: "summary",
  });
});

it("opens the narrow-screen top bar timeline popover and auto-expands collapsed process and reply on jump", async () => {
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Converge on hybrid cache",
      conclusions: [],
      disagreements: [],
      decisions: [],
    }),
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Follow-up eviction policy",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-1", "Antigravity suggests LRU"),
    completedStep("reply-1-0-1", "t-codex-1", "Codex confirms LRU"),
  ]);

  let latestTarget: DiscussionJumpTarget | null = null;
  const onJumpToTarget = vi.fn((target: DiscussionJumpTarget) => {
    latestTarget = target;
  });

  await using screen = await render(
    renderView(fixture, null, {
      activeTurn: 1,
      onJumpToTarget,
      jumpRequest: null,
    }),
  );

  // Turn 0 process is collapsed by default because it has a completed summary.
  await expect
    .element(screen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();

  // Narrow-screen top bar shows the compact timeline trigger.
  const timelineTrigger = screen.getByRole("button", { name: "Round 2 / 2" });
  await expect.element(timelineTrigger).toBeVisible();
  await timelineTrigger.click();

  const popover = page.getByRole("dialog");
  await expect.element(popover.getByText("Discussion timeline")).toBeVisible();
  await popover.getByRole("button", { name: "Expand round 1" }).click();
  await popover
    .getByRole("button", { name: /Antigravity.*Antigravity initial cache proposal/ })
    .click();

  expect(onJumpToTarget).toHaveBeenCalledWith({
    audience: null,
    turn: 0,
    rowId: "reply-0-0-0",
    kind: "reply",
    replyName: "reply-0-0-0",
  });
  await expect.element(popover).not.toBeInTheDocument();

  // Applying the jumpRequest auto-expands turn 0's collapsed process and briefly highlights the row.
  await screen.rerender(
    renderView(fixture, null, {
      activeTurn: 0,
      onJumpToTarget,
      jumpRequest: { id: 1, target: latestTarget! },
    }),
  );

  await expect.element(screen.getByText("Antigravity initial cache proposal")).toBeVisible();
  const targetRow = screen.container.querySelector('[data-timeline-row-id="reply-0-0-0"]');
  expect(targetRow).not.toBeNull();
  expect(targetRow?.getAttribute("data-jump-highlight")).toBe("true");

  // Collapsing an individual reply on turn 1 and jumping to it re-expands that reply.
  await screen.getByRole("button", { name: "Collapse reply" }).last().click();
  const collapsedCodex = screen.getByRole("button", { name: /Codex.*Codex confirms LRU/ });
  await expect.element(collapsedCodex).toHaveAttribute("aria-expanded", "false");

  await screen.rerender(
    renderView(fixture, null, {
      activeTurn: 1,
      onJumpToTarget,
      jumpRequest: {
        id: 2,
        target: {
          audience: null,
          turn: 1,
          rowId: "reply-1-0-1",
          kind: "reply",
          replyName: "reply-1-0-1",
        },
      },
    }),
  );
  await expect.element(collapsedCodex).not.toBeInTheDocument();
  await expect.element(screen.getByText("Codex confirms LRU")).toBeVisible();
});

it("auto-expands collapsed independent card and reply on jump and renders natural Chinese timeline copy", async () => {
  const fixture = makeFixture();
  const onJumpToTarget = vi.fn();
  await using screen = await render(
    renderView(fixture, null, {
      activeTurn: 3,
      onJumpToTarget,
      jumpRequest: null,
    }),
    { locale: "zh" },
  );

  // Narrow-screen top bar shows natural Chinese progress copy and zero 单聊.
  const trigger = screen.getByRole("button", { name: "第 4 / 4 轮" });
  await expect.element(trigger).toBeVisible();
  expect(screen.container.textContent).not.toContain("单聊");

  // Turn 1 independent card is collapsed because later turns exist.
  await expect.element(screen.getByText("Round 1 agy independent")).not.toBeInTheDocument();

  await screen.rerender(
    renderView(fixture, null, {
      activeTurn: 1,
      onJumpToTarget,
      jumpRequest: {
        id: 1,
        target: {
          audience: null,
          turn: 1,
          rowId: "reply-1-0-0",
          kind: "reply",
          replyName: "reply-1-0-0",
        },
      },
    }),
  );

  // Jumping to an independent reply opens the card and expands that member's full answer.
  await expect.element(screen.getByText("Round 1 agy independent")).toBeVisible();
  const targetRow = screen.container.querySelector('[data-timeline-row-id="reply-1-0-0"]');
  expect(targetRow?.getAttribute("data-jump-highlight")).toBe("true");
});

it("folds long round summary conclusions and decisions beyond 4 items and auto-expands on active find match", async () => {
  const onUseDecision = vi.fn();
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Consolidate cache and routing policies",
      conclusions: [
        { text: "Conclusion one", members: ["Antigravity"] },
        { text: "Conclusion two", members: ["Codex"] },
        { text: "Conclusion three", members: ["Antigravity"] },
        { text: "Conclusion four", members: ["Codex"] },
        { text: "Conclusion five hidden by default", members: ["Antigravity"] },
        { text: "Conclusion six hidden by default", members: ["Codex"] },
      ],
      disagreements: [],
      decisions: [
        "Decision one",
        "Decision two",
        "Decision three",
        "Decision four",
        "Decision five hidden by default",
        "Decision six hidden by default",
      ],
    }),
  ]);

  await using screen = await render(renderView(fixture, null, { onUseDecision }));

  await expect.element(screen.getByText("Conclusion four")).toBeVisible();
  await expect
    .element(screen.getByText("Conclusion five hidden by default"))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Decision four")).toBeVisible();
  await expect.element(screen.getByText("Decision five hidden by default")).not.toBeInTheDocument();

  const expandConclusions = screen.getByRole("button", { name: "Show 2 more conclusions" });
  await expect.element(expandConclusions).toHaveAttribute("aria-expanded", "false");
  await expandConclusions.click();
  await expect.element(screen.getByText("Conclusion five hidden by default")).toBeVisible();
  await expect.element(screen.getByText("Conclusion six hidden by default")).toBeVisible();

  const collapseConclusions = screen.getByRole("button", { name: "Collapse" });
  await expect.element(collapseConclusions).toHaveAttribute("aria-expanded", "true");
  await collapseConclusions.click();
  await expect
    .element(screen.getByText("Conclusion five hidden by default"))
    .not.toBeInTheDocument();

  const expandDecisions = screen.getByRole("button", { name: "Show 2 more decisions" });
  await expandDecisions.click();
  const sixthDecision = screen.getByRole("button", { name: "Decision six hidden by default" });
  await expect.element(sixthDecision).toBeVisible();
  await sixthDecision.click();
  expect(onUseDecision).toHaveBeenCalledWith("Decision six hidden by default");

  // Re-collapse decisions, then activate a find match targeting summary-0 -> auto-expands everything.
  await screen.getByRole("button", { name: "Collapse" }).click();
  await expect.element(screen.getByText("Decision six hidden by default")).not.toBeInTheDocument();

  await screen.rerender(
    renderView(fixture, null, {
      onUseDecision,
      findOpen: true,
      findQuery: "hidden by default",
      activeFindMatch: {
        id: "summary-0",
        turn: 0,
        kind: "summary",
        member: 1,
        replyName: null,
        isIndependent: false,
        scope: "public",
        audience: null,
      },
      findNavigationId: 1,
    }),
  );
  await expect.element(screen.getByText("Conclusion five hidden by default")).toBeVisible();
  await expect.element(screen.getByText("Decision six hidden by default")).toBeVisible();

  // Verify Chinese folding copy has zero 单聊.
  await using zhScreen = await render(renderView(fixture, null, { onUseDecision }), {
    locale: "zh",
  });
  await expect.element(zhScreen.getByRole("button", { name: "展开其余 2 条结论" })).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "展开其余 2 项" })).toBeVisible();
  expect(zhScreen.container.textContent).not.toContain("单聊");
  await zhScreen.getByRole("button", { name: "展开其余 2 条结论" }).click();
  await expect.element(zhScreen.getByRole("button", { name: "收起" })).toBeVisible();
});

it("gates the SidebarDiscussionRow end button by cancelWorkflowRun permission and run state", async () => {
  const onOpen = vi.fn();
  const onEnd = vi.fn();
  const activeDiscussion = {
    environmentId,
    projectId: ProjectId.make("project-1"),
    run: {
      runId: "run-active",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Active sidebar discussion",
      status: "waiting" as const,
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      tags: ["project/project-1"],
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:01:00.000Z",
      endedAt: null,
    },
  };
  const endedDiscussion = {
    ...activeDiscussion,
    run: {
      ...activeDiscussion.run,
      runId: "run-ended",
      title: "Ended sidebar discussion",
      status: "cancelled" as const,
      endedAt: "2026-06-01T10:05:00.000Z",
    },
  };

  const allowedRegistry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId), true),
    ],
  });
  await using allowedScreen = await render(
    <RegistryContext.Provider value={allowedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={activeDiscussion}
            variant="card"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onEnd={onEnd}
          />
          <SidebarDiscussionRow
            discussion={endedDiscussion}
            variant="slim"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onEnd={onEnd}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  const endButton = allowedScreen.getByRole("button", { name: "End discussion" });
  expect(
    allowedScreen.container.querySelectorAll('button[aria-label="End discussion"]').length,
  ).toBe(1);
  await endButton.click();
  expect(onEnd).toHaveBeenCalledTimes(1);
  expect(onEnd).toHaveBeenCalledWith(activeDiscussion);
  expect(onOpen).not.toHaveBeenCalled();

  const deniedRegistry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId), false),
    ],
  });
  await using deniedScreen = await render(
    <RegistryContext.Provider value={deniedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={activeDiscussion}
            variant="card"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onEnd={onEnd}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  await expect
    .element(deniedScreen.getByRole("button", { name: "End discussion" }))
    .not.toBeInTheDocument();
});
