import { RegistryContext } from "@effect/atom-react";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextClipboardHtml,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import appCss from "../../index.css?inline";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import type { VcsImplementationStatusItem } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_PINNED_TAG,
  DISCUSSION_WORKFLOW,
  discussionAutopilotStep,
  discussionDeliveryStep,
  discussionStageReviewStep,
  type DiscussionAutopilotRecord,
  type DiscussionInput,
  type DiscussionStageReviewRecord,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useRef, useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { hostRightPanel, rightPanelHostRef } from "../../rightPanelStore";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { filesystemEnvironment } from "../../state/filesystem";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { readPastedComposerClipboard } from "../composerInlineTokenPaste";
import { SidebarDiscussionRow } from "../sidebar/SidebarDiscussionRow";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider, useSidebarVisibility } from "../ui/sidebar";
import { ToastProvider } from "../ui/toast";
import {
  discussionCollapsibleProcessState,
  discussionOutlineTurns,
  discussionSources,
  discussionTimeline,
  discussionViewItems,
  setDiscussionProcessOverrides,
} from "./discussion.logic";
import { DiscussionAutopilotDialog } from "./DiscussionAutopilotDialog";
import { DiscussionAutopilotStatusBar } from "./DiscussionAutopilotStatusBar";
import {
  resolveDiscussionImplementSummary,
  usePendingDiscussionShareResolution,
} from "./DiscussionComposer";
import { DiscussionFindBar } from "./DiscussionFindBar";
import { DiscussionImplementationMergeDialog } from "./DiscussionImplementationMergeDialog";
import { DiscussionImplementDialog } from "./DiscussionImplementDialog";
import { DiscussionMessages } from "./DiscussionMessages";
import { DiscussionRoomSidebar } from "./DiscussionRoomSidebar";
import { DiscussionModeBar, type Audience, type ResponseMode } from "./DiscussionShare";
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
  overrides: Partial<ComponentProps<typeof DiscussionMessages>> & {
    readonly sidebarOpen?: boolean;
  } = {},
) {
  const { sidebarOpen = true, ...messageOverrides } = overrides;
  const viewTimeline = discussionViewItems(
    fixture.allTimeline,
    audience,
    fixture.data.discussion!.participants.length,
  );
  return (
    <SidebarProvider defaultOpen={sidebarOpen}>
      <DiscussionMessages
        environmentId={environmentId}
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
        {...messageOverrides}
      />
    </SidebarProvider>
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

function selectElementRange(startEl: HTMLElement, endEl: HTMLElement = startEl) {
  startEl.dispatchEvent(
    new PointerEvent("pointerdown", { button: 0, isPrimary: true, bubbles: true }),
  );
  const range = document.createRange();
  range.setStart(startEl, 0);
  range.setEnd(endEl, endEl.childNodes.length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  window.dispatchEvent(
    new PointerEvent("pointerup", { button: 0, isPrimary: true, bubbles: true }),
  );
  window.dispatchEvent(new MouseEvent("mouseup", { button: 0, detail: 1, bubbles: true }));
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

it("renders running, free-Markdown, legacy structured, and failed round summary cards with neutral copy and compact attribution", async () => {
  const onSummarize = vi.fn();

  const runningFixture = makeOpenFloorFixture([
    {
      ...completedStep("summary-0", "t-sum-0", null),
      status: "running",
      endedAt: null,
    },
  ]);

  await using screen = await render(renderView(runningFixture, null, { onSummarize }));
  expect(screen.container.querySelector('[data-discussion-turn="0"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-timeline-row-id="summary-0"]')).not.toBeNull();
  await expect.element(screen.getByText("Summarizing this round…")).toBeVisible();
  await expect.element(screen.getByText("Synthesizing this round's replies…")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Summarize this round" }))
    .not.toBeInTheDocument();

  // Free-Markdown completed summary on the latest turn keeps replies expanded and uses compact attribution.
  const markdownFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Adopt hybrid memory cache",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown:
        "### Adopt hybrid memory cache\n\n- Keep one L1 tier for MVP\n\n| Model | Default TTL |\n| --- | --- |\n| Antigravity | 30 seconds |\n| Codex | 5 minutes |",
    }),
  ]);

  await screen.rerender(renderView(markdownFixture, null, { onSummarize }));
  const summarySection = screen.container.querySelector<HTMLElement>(
    '[data-timeline-row-id="summary-0"]',
  )!;
  await expect.element(screen.getByText("Round summary")).toBeVisible();
  expect(summarySection.textContent).toContain("·");
  expect(summarySection.textContent).toContain("Codex");
  expect(summarySection.textContent).not.toContain("Summarized by");
  await expect.element(screen.getByText("Adopt hybrid memory cache")).toBeVisible();
  await expect.element(screen.getByText("Keep one L1 tier for MVP")).toBeVisible();
  await expect.element(screen.getByText("30 seconds")).toBeVisible();
  await expect.element(screen.getByText("5 minutes")).toBeVisible();
  await expect.element(screen.getByText("Key conclusions")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Open disagreements")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Needs your decision")).not.toBeInTheDocument();

  // Latest turn stays expanded even after its round summary completes.
  await expect.element(screen.getByText("Antigravity initial cache proposal")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Show full discussion/ }))
    .not.toBeInTheDocument();

  // Summary quote source stays neutral ("Round summary"), never attributed to the summarizer member.
  const summaryQuoteSource = summarySection.querySelector<HTMLElement>(
    '[data-discussion-quote-source="summary-0"]',
  )!;
  expect(summaryQuoteSource.dataset.discussionQuoteAuthor).toBe("Round summary");
  expect(summaryQuoteSource.dataset.discussionQuoteMember).toBeUndefined();

  await screen.getByRole("button", { name: "Re-summarize" }).click();
  const resummarizeDialog = page.getByRole("dialog");
  await expect.element(resummarizeDialog.getByText("Summarize with")).toBeVisible();
  await resummarizeDialog.getByRole("button", { name: "Antigravity" }).click();
  expect(onSummarize).toHaveBeenCalledWith(0, 0);

  // Legacy structured summary renders cleanly through unified Markdown without 4-item folding or decision buttons.
  const legacyFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Converge on an LRU memory cache with SQLite fallback",
      conclusions: [
        {
          text: "Use `?pure=1` for read-through cache validation",
          members: ["Antigravity", "Codex"],
        },
        { text: "Conclusion two" },
        { text: "Conclusion three" },
        { text: "Conclusion four" },
        { text: "Conclusion five stays visible without folding" },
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
      decisions: ["Choose default cache TTL (30s vs 5m)", "Confirm mock-* fallback rule"],
    }),
  ]);
  await screen.rerender(renderView(legacyFixture, null, { onSummarize }));
  await expect
    .element(screen.getByText("Converge on an LRU memory cache with SQLite fallback"))
    .toBeVisible();
  await expect.element(screen.getByText("Key conclusions")).toBeVisible();
  await expect
    .element(screen.getByText("Conclusion five stays visible without folding"))
    .toBeVisible();
  await expect.element(screen.getByText("Open disagreements")).toBeVisible();
  await expect.element(screen.getByText("Default TTL")).toBeVisible();
  await expect.element(screen.getByText("Needs your decision")).toBeVisible();
  await expect.element(screen.getByText("Choose default cache TTL (30s vs 5m)")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Choose default cache TTL (30s vs 5m)" }))
    .not.toBeInTheDocument();

  const failedFixture = makeOpenFloorFixture([
    {
      ...completedStep("summary-0", "t-sum-0", null),
      status: "failed",
      detail: "Rate limit exceeded",
    },
  ]);
  await screen.rerender(renderView(failedFixture, null, { onSummarize }));
  await expect.element(screen.getByText("Round summary failed")).toBeVisible();
  await expect.element(screen.getByText("Rate limit exceeded")).toBeVisible();
  await screen.getByRole("button", { name: "Retry summary" }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, 0);

  // Verify Chinese running & completed summary copy renders neutrally with zero 单聊.
  await using zhSummaryScreen = await render(renderView(runningFixture, null, { onSummarize }), {
    locale: "zh",
  });
  await expect.element(zhSummaryScreen.getByText("正在汇总本轮结论…")).toBeVisible();
  await expect.element(zhSummaryScreen.getByText("正在整理本轮讨论…")).toBeVisible();
  await zhSummaryScreen.rerender(renderView(markdownFixture, null, { onSummarize }));
  const zhQuoteSource = zhSummaryScreen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="summary-0"]',
  )!;
  expect(zhQuoteSource.dataset.discussionQuoteAuthor).toBe("本轮结论");
  expect(zhSummaryScreen.container.textContent).not.toContain("单聊");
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

  await screen.getByRole("button", { name: "Choose model to summarize" }).last().click();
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

  // Round 1 shows its clean 1-line Round summary shortcut without decision badges or the headline.
  await expect.element(screen.getByText("Round summary")).toBeVisible();
  await expect.element(screen.getByText(/decision/i)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Adopt hybrid memory cache")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Round summary" }).click();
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

  // Active running round renders its running dot inline without overlapping the scope icon.
  const runningFixture = makeOpenFloorFixture([
    {
      ...completedStep("reply-0-1-1", "t-codex-run", "Working on analysis"),
      status: "running",
      endedAt: null,
    },
    {
      ...completedStep("summary-0", "t-sum-run", null),
      status: "running",
      endedAt: null,
    },
  ]);
  const runningOutlineTurns = discussionOutlineTurns(
    runningFixture.allTimeline,
    runningFixture.data.steps,
    runningFixture.data.discussion!.participants,
  );
  await screen.rerender(
    <div style={{ width: 240 }}>
      <DiscussionTimelineNav
        turns={runningOutlineTurns}
        members={runningFixture.data.discussion!.participants}
        providers={providers}
        activeScope="public"
        activeTurn={0}
        onJump={onJump}
        compact
      />
    </div>,
  );
  const roundButton = screen.getByRole("button", { name: /How should we structure/ }).element();
  const roundIcon = roundButton.querySelector("svg")!;
  const roundDot = roundButton.querySelector("[data-timeline-running-dot]")!;
  expect(roundDot).not.toBeNull();
  expect(roundDot.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    roundIcon.getBoundingClientRect().right,
  );
  const summaryButton = screen.getByRole("button", { name: /Summarizing…/ }).element();
  const summaryIcon = summaryButton.querySelector("svg")!;
  const summaryDot = summaryButton.querySelector("[data-timeline-running-dot]")!;
  expect(summaryDot).not.toBeNull();
  expect(summaryDot.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    summaryIcon.getBoundingClientRect().right,
  );
});

it("renders DiscussionRoomSidebar two-tab navigation, channels, timeline jumps without pending decisions, inline member effort & anchored picker, and lifecycle permission gating", async () => {
  await page.viewport(1280, 800);
  const onBackToAllThreads = vi.fn();
  const onArchiveDiscussion = vi.fn();
  const onUnarchiveDiscussion = vi.fn();
  const onReopenDiscussion = vi.fn();
  const onViewAudience = vi.fn();
  const onJumpToTarget = vi.fn();
  const onMemberModelChange = vi.fn();
  const onMemberModelOptionsChange = vi.fn();
  const codexCapabilities: ServerProviderModel["capabilities"] = {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning effort",
        type: "select",
        currentValue: "high",
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "Extra High" },
        ],
      },
      {
        id: "serviceTier",
        label: "Speed",
        type: "select",
        currentValue: "default",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "fast", label: "Fast" },
        ],
      },
    ],
  };
  const codexServerModels: ReadonlyArray<ServerProviderModel> = [
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: codexCapabilities },
    {
      slug: "gpt-5.4-mini",
      name: "GPT-5.4 Mini",
      isCustom: false,
      capabilities: codexCapabilities,
    },
  ];
  const sidebarProviders: ReadonlyArray<ProviderInstanceEntry> = providers.map((entry) =>
    entry.instanceId === codexInstanceId
      ? {
          ...entry,
          models: codexServerModels,
          snapshot: {
            ...entry.snapshot,
            models: codexServerModels,
          },
        }
      : entry,
  );
  const sidebarOptions = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>([
    [agyInstanceId, [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }]],
    [
      codexInstanceId,
      [
        { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false },
        { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", isCustom: false },
      ],
    ],
  ]);
  const defaultSelections: ReadonlyArray<ModelSelection> = [
    { instanceId: agyInstanceId, model: "gemini-4-neon" },
    { instanceId: codexInstanceId, model: "gpt-5.4" },
  ];
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Hybrid memory cache agreed",
      conclusions: [{ text: "Keep L1 cache in memory", members: ["Antigravity", "Codex"] }],
      disagreements: [],
      decisions: ["Choose default cache TTL (30s vs 5m)", "Confirm mock-* fallback rule"],
    }),
    completedStep("message-1", null, {
      visibility: "single",
      audience: [0],
      recipients: [0],
      automatic: false,
      quotes: [],
      question: "Private latency check",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-priv", "Latency under 2ms"),
  ]);
  const workspaceHost = {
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

  const allowedRegistry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId), true),
    ],
  });

  const renderSidebar = (
    overrides: {
      readonly registry?: AtomRegistry.AtomRegistry;
      readonly runActive?: boolean;
      readonly isArchived?: boolean;
      readonly isEnded?: boolean;
      readonly mutatingLifecycle?: boolean;
      readonly canEditModels?: boolean;
      readonly selections?: ReadonlyArray<ModelSelection>;
      readonly showSummaryModel?: boolean;
    } = {},
  ) => (
    <RegistryContext.Provider value={overrides.registry ?? allowedRegistry}>
      <SharedTooltipProvider>
        <div style={{ width: 256 }}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={workspaceHost}
            members={fixture.data.discussion!.participants}
            selections={overrides.selections ?? defaultSelections}
            providers={sidebarProviders}
            options={sidebarOptions}
            pickerOptions={sidebarOptions}
            effortDisplay="label"
            timeline={fixture.allTimeline}
            steps={fixture.data.steps}
            activeTurn={0}
            onJumpToTarget={onJumpToTarget}
            runActive={overrides.runActive ?? true}
            isArchived={overrides.isArchived ?? false}
            isEnded={overrides.isEnded ?? false}
            mutatingLifecycle={overrides.mutatingLifecycle ?? false}
            canEditModels={overrides.canEditModels ?? true}
            audience={null}
            onViewAudience={onViewAudience}
            onMemberModelChange={onMemberModelChange}
            onMemberModelOptionsChange={onMemberModelOptionsChange}
            onBackToAllThreads={onBackToAllThreads}
            onArchiveDiscussion={onArchiveDiscussion}
            onUnarchiveDiscussion={onUnarchiveDiscussion}
            onReopenDiscussion={onReopenDiscussion}
            {...(overrides.showSummaryModel
              ? {
                  summaryModel: null,
                  canEditSummaryModel: true,
                  onSummaryModelChange: vi.fn(),
                }
              : {})}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext.Provider>
  );

  await using screen = await render(renderSidebar());

  // No floating right-hand ThreadDetailsCard exists in the discussion room sidebar.
  expect(screen.container.querySelector("[data-thread-details-card]")).toBeNull();

  // Top action row: "All threads" and permission-gated Archive / Unarchive / Reopen lifecycle actions.
  await screen.getByRole("button", { name: "All threads" }).click();
  expect(onBackToAllThreads).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Archive discussion" }).click();
  expect(onArchiveDiscussion).toHaveBeenCalledTimes(1);

  await screen.rerender(renderSidebar({ isArchived: true }));
  await screen.getByRole("button", { name: "Unarchive discussion" }).click();
  expect(onUnarchiveDiscussion).toHaveBeenCalledTimes(1);

  await screen.rerender(renderSidebar({ runActive: false, isEnded: true }));
  await screen.getByRole("button", { name: "Reopen discussion" }).click();
  expect(onReopenDiscussion).toHaveBeenCalledTimes(1);

  await screen.rerender(
    renderSidebar({ runActive: false, isEnded: true, mutatingLifecycle: true }),
  );
  await expect.element(screen.getByRole("button", { name: "Reopen discussion" })).toBeDisabled();

  await screen.rerender(renderSidebar());

  // Default Tab 1 ("Channels & timeline") shows Channels and Timeline — never Workspace or Pending decisions.
  const channelsTab = screen.getByRole("tab", { name: "Channels & timeline" });
  const membersTab = screen.getByRole("tab", { name: /Members \(2\)/ });
  await expect.element(channelsTab).toHaveAttribute("aria-selected", "true");
  await expect.element(membersTab).toHaveAttribute("aria-selected", "false");
  await expect.element(screen.getByText("Base commit")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Needs your decision")).not.toBeInTheDocument();

  // Channels list: Main room active + private branch clickable.
  await expect
    .element(screen.getByRole("button", { name: /Main room/ }))
    .toHaveAttribute("aria-current", "true");
  await screen.getByRole("button", { name: /Private chat with Antigravity/ }).click();
  expect(onViewAudience).toHaveBeenCalledWith([0]);

  // Clean Round summary timeline jump without decision count badges.
  await expect.element(screen.getByText(/decisions?/i)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Round summary" }).click();
  expect(onJumpToTarget).toHaveBeenCalledWith({
    audience: null,
    turn: 0,
    rowId: "summary-0",
    kind: "summary",
  });

  // Switch to Tab 2 ("Members (2)") to access members and workspace details.
  await membersTab.click();
  await expect.element(membersTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Base commit")).toBeVisible();
  await expect.element(screen.getByText("Gemini 4 Neon")).toBeVisible();
  await expect.element(screen.getByText("GPT-5.4")).toBeVisible();
  await expect.element(screen.getByText("High")).toBeVisible();
  await expect.element(screen.getByText("Main room")).not.toBeInTheDocument();

  // Hovering a member row anchors its tooltip to the right of the full <li> (clear of row actions)
  // and includes the member's effort detail; opening the picker suppresses the tooltip immediately.
  const codexMemberButton = screen.getByRole("button", { name: "Change model for Codex" });
  const codexRowRect = codexMemberButton.element().closest("li")!.getBoundingClientRect();
  await codexMemberButton.hover();
  const tooltipSummary = page.getByText("GPT-5.4 · High · Done");
  await expect.element(tooltipSummary).toBeVisible();
  expect(
    tooltipSummary.element().closest('[data-slot="tooltip-popup"]')!.getBoundingClientRect().left,
  ).toBeGreaterThanOrEqual(codexRowRect.right);

  // Clicking a member row opens the anchored model + effort picker directly from the sidebar.
  await codexMemberButton.click();
  await expect.element(tooltipSummary).not.toBeInTheDocument();
  const memberDialog = page.getByRole("dialog");
  await expect.element(memberDialog.getByPlaceholder("Search models...")).toBeVisible();
  expect(memberDialog.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
    codexRowRect.right,
  );
  expect(document.querySelector("[data-model-picker-sidebar]")).toBeNull();
  expect(document.querySelector("[data-model-picker-effort]")).not.toBeNull();
  expect(document.querySelector("[data-composer-permissions-trigger]")).toBeNull();

  // Select a model and an effort level directly inside the anchored sidebar popover.
  await memberDialog.getByRole("option", { name: /GPT-5\.4 Mini/ }).click();
  expect(onMemberModelChange).toHaveBeenCalledWith(1, "gpt-5.4-mini");
  await memberDialog.getByRole("radio", { name: "Extra High" }).click();
  expect(onMemberModelOptionsChange).toHaveBeenCalledWith(1, [
    { id: "reasoningEffort", value: "xhigh" },
    { id: "serviceTier", value: "default" },
  ]);
  await memberDialog.getByRole("radio", { name: "Fast" }).click();
  expect(onMemberModelOptionsChange).toHaveBeenLastCalledWith(1, [
    { id: "reasoningEffort", value: "high" },
    { id: "serviceTier", value: "fast" },
  ]);

  // Updated selection reflects inline model + effort immediately on the member row.
  await screen.rerender(
    renderSidebar({
      selections: [
        { instanceId: agyInstanceId, model: "gemini-4-neon" },
        {
          instanceId: codexInstanceId,
          model: "gpt-5.4-mini",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
      ],
    }),
  );
  await expect.element(codexMemberButton.getByText("GPT-5.4 Mini")).toBeVisible();
  await expect.element(codexMemberButton.getByText("Extra High")).toBeVisible();

  // Switching away from Members tab closes the anchored picker and keeps it closed on return.
  await channelsTab.click();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await membersTab.click();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();

  // Disabling model editing closes an open picker immediately.
  await codexMemberButton.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await screen.rerender(renderSidebar({ canEditModels: false }));
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await screen.rerender(renderSidebar({ canEditModels: true }));

  await screen.getByRole("button", { name: "Private chat with Codex" }).click();
  expect(onViewAudience).toHaveBeenCalledWith([1]);

  // Archive / Unarchive / Reopen top-bar buttons hide when updateDiscussion permission is denied.
  const deniedRegistry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId), false),
    ],
  });
  await screen.rerender(renderSidebar({ registry: deniedRegistry }));
  await expect
    .element(screen.getByRole("button", { name: "Archive discussion" }))
    .not.toBeInTheDocument();
  await screen.rerender(renderSidebar({ registry: deniedRegistry, isArchived: true }));
  await expect
    .element(screen.getByRole("button", { name: "Unarchive discussion" }))
    .not.toBeInTheDocument();
  await screen.rerender(
    renderSidebar({ registry: deniedRegistry, runActive: false, isEnded: true }),
  );
  await expect
    .element(screen.getByRole("button", { name: "Reopen discussion" }))
    .not.toBeInTheDocument();

  // Verify Chinese locale labels cleanly and contain zero 单聊.
  const zhPermissionAtom = Atom.make(true);
  using _zhPermissionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockReturnValue(zhPermissionAtom);
  const zhRegistry = AtomRegistry.make();
  await using zhScreen = await render(
    renderSidebar({ registry: zhRegistry, showSummaryModel: true }),
    { locale: "zh" },
  );
  await expect.element(zhScreen.getByRole("button", { name: "所有会话" })).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "归档讨论" })).toBeVisible();
  await expect.element(zhScreen.getByRole("tab", { name: /频道与脉络/ })).toBeVisible();
  await expect.element(zhScreen.getByRole("tab", { name: /成员 \(2\)/ })).toBeVisible();
  await expect.element(zhScreen.getByText("主会场")).toBeVisible();
  await expect.element(zhScreen.getByText("讨论脉络")).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "本轮结论" })).toBeVisible();
  await expect.element(zhScreen.getByText("待你拍板")).not.toBeInTheDocument();
  expect(zhScreen.container.textContent).not.toContain("单聊");
  await zhScreen.getByRole("tab", { name: /成员 \(2\)/ }).click();
  await expect.element(zhScreen.getByText("结论汇总")).toBeVisible();
  await expect.element(zhScreen.getByText("自动（最后发言成员）")).toBeVisible();
  await expect.element(zhScreen.getByText("工作区")).toBeVisible();
  expect(zhScreen.container.textContent).not.toContain("单聊");
});

it("hides main-room top bar when sidebar is open, reveals collapsed-sidebar nav button, and auto-expands collapsed process and reply on jump", async () => {
  await page.viewport(1280, 800);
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

  // Expanded sidebar + main room: zero redundant top bar and zero floating right card.
  await using screen = await render(
    renderView(fixture, null, {
      sidebarOpen: true,
      activeTurn: 1,
      jumpRequest: null,
    }),
  );

  expect(screen.container.querySelector("[data-chat-canvas-top-bar]")).toBeNull();
  expect(screen.container.querySelector("[data-thread-details-card]")).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Details" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Discussion nav/ }))
    .not.toBeInTheDocument();

  // Expanded sidebar + private chat: single-line breadcrumb without Details or nav button.
  await screen.rerender(renderView(fixture, [0], { sidebarOpen: true }));
  await expect.element(screen.getByRole("button", { name: /Back to discussion/ })).toBeVisible();
  await expect.element(screen.getByText("Private chat with Antigravity")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Details" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Discussion nav/ }))
    .not.toBeInTheDocument();

  // Collapsed sidebar + main room: shows lightweight expand-navigation button with progress hint.
  await using collapsedScreen = await render(
    renderView(fixture, null, {
      sidebarOpen: false,
      activeTurn: 1,
      jumpRequest: null,
    }),
  );

  // Turn 0 process is collapsed by default because it has a completed summary.
  await expect
    .element(collapsedScreen.getByText("Antigravity initial cache proposal"))
    .not.toBeInTheDocument();

  const navTrigger = collapsedScreen.getByRole("button", { name: /Discussion nav/ });
  await expect.element(navTrigger).toBeVisible();
  await expect.element(collapsedScreen.getByText("2 members · Round 2 / 2")).toBeVisible();

  // Clicking Discussion nav toggles the sidebar open, removing the redundant main-room bar.
  await navTrigger.click();
  await expect.element(navTrigger).not.toBeInTheDocument();
  expect(collapsedScreen.container.querySelector("[data-chat-canvas-top-bar]")).toBeNull();

  // Applying a jumpRequest auto-expands turn 0's collapsed process and briefly highlights the row.
  await collapsedScreen.rerender(
    renderView(fixture, null, {
      sidebarOpen: false,
      activeTurn: 0,
      jumpRequest: {
        id: 1,
        target: {
          audience: null,
          turn: 0,
          rowId: "reply-0-0-0",
          kind: "reply",
          replyName: "reply-0-0-0",
        },
      },
    }),
  );

  await expect
    .element(collapsedScreen.getByText("Antigravity initial cache proposal"))
    .toBeVisible();
  const targetRow = collapsedScreen.container.querySelector('[data-timeline-row-id="reply-0-0-0"]');
  expect(targetRow).not.toBeNull();
  expect(targetRow?.getAttribute("data-jump-highlight")).toBe("true");

  // Collapsing an individual reply on turn 1 and jumping to it re-expands that reply.
  await collapsedScreen.getByRole("button", { name: "Collapse reply" }).last().click();
  const collapsedCodex = collapsedScreen.getByRole("button", {
    name: /Codex.*Codex confirms LRU/,
  });
  await expect.element(collapsedCodex).toHaveAttribute("aria-expanded", "false");

  await collapsedScreen.rerender(
    renderView(fixture, null, {
      sidebarOpen: false,
      activeTurn: 1,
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
  await expect.element(collapsedScreen.getByText("Codex confirms LRU")).toBeVisible();
});

it("auto-expands collapsed independent card and reply on jump and renders natural Chinese collapsed-sidebar nav copy", async () => {
  const fixture = makeFixture();
  await using screen = await render(
    renderView(fixture, null, {
      sidebarOpen: false,
      activeTurn: 3,
      jumpRequest: null,
    }),
    { locale: "zh" },
  );

  // Collapsed-sidebar top bar shows natural Chinese navigation copy and zero 单聊.
  await expect.element(screen.getByRole("button", { name: /讨论导航/ })).toBeVisible();
  await expect.element(screen.getByText("2 位成员 · 第 4 / 4 轮")).toBeVisible();
  expect(screen.container.textContent).not.toContain("单聊");

  // Turn 1 independent card is collapsed because later turns exist.
  await expect.element(screen.getByText("Round 1 agy independent")).not.toBeInTheDocument();

  await screen.rerender(
    renderView(fixture, null, {
      sidebarOpen: false,
      activeTurn: 1,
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

it("quotes summary cards with neutral Round summary author, preserves tab-separated Markdown table cells, and hides Summarize when fewer than 2 replies completed", async () => {
  const onCiteSelection = vi.fn();
  const onCiteSelectionInPrivate = vi.fn();
  const onSummarize = vi.fn();
  const onContinueOpenFloor = vi.fn();

  const summaryFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Cache TTL comparison",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown:
        "Keep L1 cache in memory.\n\n| Model | Default TTL |\n| --- | --- |\n| Antigravity | 30 seconds |\n| Codex | 5 minutes |",
    }),
  ]);

  await using screen = await render(
    renderView(summaryFixture, null, {
      onCiteSelection,
      onCiteSelectionInPrivate,
    }),
  );

  // Selecting prose in a summary card authored by Codex sends neutral author "Round summary" and hides Private chat.
  const summarySource = screen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="summary-0"]',
  )!;
  const summaryParagraph = summarySource.querySelector<HTMLElement>("p")!;
  selectElementRange(summaryParagraph);
  const proseToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(proseToolbar).toBeVisible();
  await expect
    .element(proseToolbar.getByRole("button", { name: "Private chat" }))
    .not.toBeInTheDocument();
  await proseToolbar.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCiteSelection).toHaveBeenCalledTimes(1);
  expect(onCiteSelection.mock.calls[0]![0]).toEqual([
    expect.objectContaining({
      sourceId: "summary-0",
      author: "Round summary",
      text: "Keep L1 cache in memory.",
    }),
  ]);

  // Selecting a Markdown table separates cells with "\t" and rows with "\n" (not "\n" per cell).
  const summaryTable = summarySource.querySelector<HTMLElement>("table")!;
  selectElementRange(summaryTable);
  const tableToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(tableToolbar).toBeVisible();
  await tableToolbar.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCiteSelection).toHaveBeenCalledTimes(2);
  expect(onCiteSelection.mock.calls[1]![0]).toEqual([
    expect.objectContaining({
      sourceId: "summary-0",
      author: "Round summary",
      text: "Model\tDefault TTL\nAntigravity\t30 seconds\nCodex\t5 minutes",
    }),
  ]);

  // When fewer than 2 replies completed on an open-floor turn, Summarize is hidden while Continue remains available.
  const singleCompletedDiscussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Should we enable WAL?",
    mode: "chat",
    chat: {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 2,
      quotes: [],
    },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const singleCompletedSteps: WorkflowStep[] = [
    completedStep("reply-0-0-0", "t-agy-0", "Enable WAL mode by default"),
    {
      ...completedStep("reply-0-0-1", "t-codex-0", null),
      status: "failed",
      detail: "Timed out",
    },
  ];
  const singleCompletedData: WorkflowRunDetail = {
    ...summaryFixture.data,
    discussion: singleCompletedDiscussion,
    steps: singleCompletedSteps,
  };
  const singleCompletedTimeline = discussionTimeline(
    singleCompletedDiscussion,
    singleCompletedSteps,
  );
  const singleCompletedFixture = {
    data: singleCompletedData,
    allTimeline: singleCompletedTimeline,
    sources: discussionSources(singleCompletedTimeline, singleCompletedDiscussion.participants),
  };

  await screen.rerender(
    renderView(singleCompletedFixture, null, {
      onSummarize,
      onContinueOpenFloor,
      canContinue: true,
    }),
  );
  await expect
    .element(screen.getByRole("button", { name: "Summarize this round" }))
    .not.toBeInTheDocument();
  const continueButton = screen.getByRole("button", { name: "Continue discussion" });
  await expect.element(continueButton).toBeVisible();
  await continueButton.click();
  expect(onContinueOpenFloor).toHaveBeenCalledWith(expect.objectContaining({ turn: 0 }));
});

it("gates SidebarDiscussionRow lifecycle buttons, pin unpin, and inline rename by updateDiscussion permission and run state", async () => {
  const onOpen = vi.fn();
  const onArchive = vi.fn();
  const onUnarchive = vi.fn();
  const onReopen = vi.fn();
  const onUnpin = vi.fn();
  const onStartRename = vi.fn();
  const onRenameTitleChange = vi.fn();
  const onCommitRename = vi.fn();
  const onCancelRename = vi.fn();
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
  const pinnedDiscussion = {
    ...activeDiscussion,
    run: {
      ...activeDiscussion.run,
      runId: "run-pinned",
      title: "Pinned sidebar discussion",
      tags: ["project/project-1", DISCUSSION_PINNED_TAG],
    },
  };
  const archivedDiscussion = {
    ...activeDiscussion,
    run: {
      ...activeDiscussion.run,
      runId: "run-archived",
      title: "Archived sidebar discussion",
      tags: ["project/project-1", DISCUSSION_ARCHIVED_TAG],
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
      Atom.initialValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId), true),
    ],
  });
  await using allowedScreen = await render(
    <RegistryContext.Provider value={allowedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={pinnedDiscussion}
            variant="card"
            isActive={false}
            isPinned
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onArchive={onArchive}
            onUnpin={onUnpin}
            onStartRename={onStartRename}
          />
          <SidebarDiscussionRow
            discussion={activeDiscussion}
            variant="card"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onArchive={onArchive}
            onStartRename={onStartRename}
          />
          <SidebarDiscussionRow
            discussion={archivedDiscussion}
            variant="slim"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onUnarchive={onUnarchive}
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
            onReopen={onReopen}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  await allowedScreen.getByRole("button", { name: "Unpin discussion" }).click();
  expect(onUnpin).toHaveBeenCalledExactlyOnceWith(pinnedDiscussion);

  const archiveButtons = allowedScreen.container.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="Archive discussion"]',
  );
  expect(archiveButtons.length).toBe(2);
  archiveButtons[1]!.click();
  expect(onArchive).toHaveBeenCalledExactlyOnceWith(activeDiscussion);

  await allowedScreen.getByRole("button", { name: "Unarchive discussion" }).click();
  expect(onUnarchive).toHaveBeenCalledExactlyOnceWith(archivedDiscussion);

  await allowedScreen.getByRole("button", { name: "Reopen discussion" }).click();
  expect(onReopen).toHaveBeenCalledExactlyOnceWith(endedDiscussion);
  expect(onOpen).not.toHaveBeenCalled();

  const rows = allowedScreen.container.querySelectorAll<HTMLElement>(
    '[data-testid="sidebar-discussion-row"]',
  );
  await userEvent.dblClick(rows[1]!);
  expect(onStartRename).toHaveBeenCalledExactlyOnceWith(activeDiscussion);

  // Inline rename input commits on Enter and cancels on Escape without double-committing on blur.
  await allowedScreen.rerender(
    <RegistryContext.Provider value={allowedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={activeDiscussion}
            variant="card"
            isActive={false}
            isRenaming
            renamingTitle="Updated sidebar title"
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onArchive={onArchive}
            onRenameTitleChange={onRenameTitleChange}
            onCommitRename={onCommitRename}
            onCancelRename={onCancelRename}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );
  const renameInput = allowedScreen.getByRole("textbox", { name: "Discussion title" });
  await expect.element(renameInput).toHaveValue("Updated sidebar title");
  await userEvent.keyboard("{Enter}");
  expect(onCommitRename).toHaveBeenCalledTimes(1);
  expect(onCancelRename).not.toHaveBeenCalled();

  await allowedScreen.rerender(
    <RegistryContext.Provider value={allowedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={pinnedDiscussion}
            variant="card"
            isActive={false}
            isRenaming
            renamingTitle="Cancel me"
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onArchive={onArchive}
            onRenameTitleChange={onRenameTitleChange}
            onCommitRename={onCommitRename}
            onCancelRename={onCancelRename}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );
  const cancelInput = allowedScreen.getByRole("textbox", { name: "Discussion title" });
  await expect.element(cancelInput).toHaveValue("Cancel me");
  await userEvent.keyboard("{Escape}");
  expect(onCancelRename).toHaveBeenCalledTimes(1);

  const deniedRegistry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId), false),
    ],
  });
  await using deniedScreen = await render(
    <RegistryContext.Provider value={deniedRegistry}>
      <SharedTooltipProvider>
        <ul>
          <SidebarDiscussionRow
            discussion={pinnedDiscussion}
            variant="card"
            isActive={false}
            isPinned
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onArchive={onArchive}
            onUnpin={onUnpin}
            onStartRename={onStartRename}
          />
          <SidebarDiscussionRow
            discussion={archivedDiscussion}
            variant="slim"
            isActive={false}
            project={null}
            projectDisplayName="T3 Code"
            environmentLabel={null}
            environmentMachine="server"
            onOpen={onOpen}
            onUnarchive={onUnarchive}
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
            onReopen={onReopen}
          />
        </ul>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  await expect
    .element(deniedScreen.getByRole("button", { name: "Archive discussion" }))
    .not.toBeInTheDocument();
  await expect
    .element(deniedScreen.getByRole("button", { name: "Unarchive discussion" }))
    .not.toBeInTheDocument();
  await expect
    .element(deniedScreen.getByRole("button", { name: "Reopen discussion" }))
    .not.toBeInTheDocument();
  await expect
    .element(deniedScreen.getByRole("button", { name: "Unpin discussion" }))
    .not.toBeInTheDocument();
  await expect.element(deniedScreen.getByRole("img", { name: "Pinned" })).toBeVisible();
});

function DiscussionModeBarHarness({
  audience,
  sharesCount = 0,
  speakers = [],
  priorDiscussionCount = 2,
  canUseMultiMemberModes = true,
}: {
  readonly audience: Audience;
  readonly sharesCount?: number;
  readonly speakers?: readonly number[];
  readonly priorDiscussionCount?: number;
  readonly canUseMultiMemberModes?: boolean;
}) {
  const [response, setResponse] = useState<ResponseMode>("normal");
  const [lastGroupResponse, setLastGroupResponse] = useState<"normal" | "free">("normal");
  const [followUps, setFollowUps] = useState(3);
  const [autoSummarize, setAutoSummarize] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [t3Tools, setT3Tools] = useState(false);
  return (
    <div style={{ paddingTop: 260 }}>
      <DiscussionModeBar
        audience={audience}
        members={[{ name: "Antigravity" }, { name: "Codex" }]}
        response={response}
        followUps={followUps}
        autoSummarize={autoSummarize}
        includeHistory={includeHistory}
        priorDiscussionCount={priorDiscussionCount}
        sharesCount={sharesCount}
        speakers={speakers}
        disabled={false}
        canUseMultiMemberModes={canUseMultiMemberModes}
        t3Tools={t3Tools}
        onT3ToolsChange={setT3Tools}
        onSelectGroup={() => {
          if (response === "normal" || response === "free") return;
          setResponse(lastGroupResponse);
        }}
        onSelectIndependent={() => setResponse("independent")}
        onDisableAutoFollowUp={() => {
          setResponse("normal");
          setLastGroupResponse("normal");
        }}
        onSelectFollowUps={(count) => {
          setFollowUps(count);
          setResponse("free");
          setLastGroupResponse("free");
        }}
        onAutoSummarizeChange={setAutoSummarize}
        onIncludeHistoryChange={setIncludeHistory}
        onToggleShareOnly={() => setResponse(response === "share" ? "normal" : "share")}
      />
    </div>
  );
}

it("switches main-room segmented modes and auto follow-up popover, and hides mode switches in private chat", async () => {
  await using screen = await render(<DiscussionModeBarHarness audience={null} />);

  const groupButton = screen.getByRole("button", { name: "Group chat" });
  const independentButton = screen.getByRole("button", { name: "Independent" });
  const t3ToolsButton = screen.getByRole("button", { name: "T3 tools" });
  await expect.element(groupButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(independentButton).toHaveAttribute("aria-pressed", "false");
  await expect.element(t3ToolsButton).toHaveAttribute("aria-pressed", "false");
  await t3ToolsButton.click();
  await expect.element(t3ToolsButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: "Share only" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();

  // Open Auto follow-up popover -> Off / 2 / 3 / 6; Auto-summarize appears only once enabled.
  const autoFollowUpTrigger = screen.getByRole("button", { name: "Auto follow-up" });
  await autoFollowUpTrigger.click();
  const popover = page.getByRole("dialog");
  await expect.element(popover.getByRole("button", { name: "Off (single round)" })).toBeVisible();
  await expect.element(popover.getByRole("button", { name: "Up to 2 follow-ups" })).toBeVisible();
  await expect.element(popover.getByRole("button", { name: "Up to 3 follow-ups" })).toBeVisible();
  await expect.element(popover.getByRole("button", { name: "Up to 6 follow-ups" })).toBeVisible();
  await expect
    .element(popover.getByRole("checkbox", { name: "Auto-summarize when done" }))
    .not.toBeInTheDocument();

  await popover.getByRole("button", { name: "Up to 3 follow-ups" }).click();
  await expect.element(screen.getByRole("button", { name: "Auto follow-up · 3" })).toBeVisible();
  const autoSummarizeCheckbox = popover.getByRole("checkbox", {
    name: "Auto-summarize when done",
  });
  await expect.element(autoSummarizeCheckbox).toBeInTheDocument();
  await expect.element(autoSummarizeCheckbox).not.toBeChecked();
  await popover.getByText("Auto-summarize when done").click();
  await expect.element(autoSummarizeCheckbox).toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 3 · Auto-summarize" }))
    .toBeVisible();

  await popover.getByRole("button", { name: "Up to 6 follow-ups" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 6 · Auto-summarize" }))
    .toBeVisible();

  // Custom follow-up stepper and direct numeric entry (1-50, clamps out-of-range on commit).
  const customInput = popover.getByRole("textbox", { name: "Custom follow-up count" });
  await expect.element(customInput).toHaveValue("6");
  await popover.getByRole("button", { name: "Increase follow-up count" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 7 · Auto-summarize" }))
    .toBeVisible();
  // Non-integer input ("1.5", "-10", "abc") is ignored instead of mangling into "15" or "10".
  await customInput.fill("1.5");
  await expect.element(customInput).toHaveValue("7");
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 7 · Auto-summarize" }))
    .toBeVisible();
  await customInput.fill("-10");
  await expect.element(customInput).toHaveValue("7");
  await customInput.fill("abc");
  await expect.element(customInput).toHaveValue("7");
  await customInput.fill("15");
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 15 · Auto-summarize" }))
    .toBeVisible();
  // Temporary clear does not fight typing and restores current count on blur.
  await customInput.fill("");
  await expect.element(customInput).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 15 · Auto-summarize" }))
    .toBeVisible();
  await customInput.fill("99");
  await popover.getByRole("button", { name: "Decrease follow-up count" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 49 · Auto-summarize" }))
    .toBeVisible();
  await customInput.fill("0");
  await popover.getByRole("button", { name: "Increase follow-up count" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 2 · Auto-summarize" }))
    .toBeVisible();
  await popover.getByRole("button", { name: "Up to 6 follow-ups" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Auto follow-up · 6 · Auto-summarize" }))
    .toBeVisible();

  // Switching to Independent hides Auto follow-up, shows prior-discussion toggle and quiet status.
  await independentButton.click();
  await expect.element(independentButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(groupButton).toHaveAttribute("aria-pressed", "false");
  await expect
    .element(screen.getByRole("button", { name: /Auto follow-up/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("checkbox", { name: "Include prior discussion (2 rounds)" }))
    .toBeInTheDocument();
  await expect.element(screen.getByText("Include prior discussion (2 rounds)")).toBeVisible();
  await expect.element(screen.getByText("Replies hidden from each other")).toBeVisible();

  // Switching back to Group chat preserves recent Auto follow-up configuration; Off turns it off.
  await groupButton.click();
  const restoredTrigger = screen.getByRole("button", {
    name: "Auto follow-up · 6 · Auto-summarize",
  });
  await expect.element(restoredTrigger).toBeVisible();
  await restoredTrigger.click();
  await page.getByRole("dialog").getByRole("button", { name: "Off (single round)" }).click();
  await expect.element(screen.getByRole("button", { name: "Auto follow-up" })).toBeVisible();

  // Mentioning a speaker shows concise status; Share only appears only when sharesCount > 0.
  await screen.rerender(
    <DiscussionModeBarHarness audience={null} sharesCount={1} speakers={[1]} />,
  );
  await expect.element(screen.getByText("Only Codex will reply")).toBeVisible();
  const shareOnlyButton = screen.getByRole("button", { name: "Share only" });
  await expect.element(shareOnlyButton).toHaveAttribute("aria-pressed", "false");
  await shareOnlyButton.click();
  await expect.element(shareOnlyButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("No immediate reply")).toBeVisible();
  await shareOnlyButton.click();
  await expect.element(shareOnlyButton).toHaveAttribute("aria-pressed", "false");

  // Single-member private chat hides mode switches and auto follow-up, showing only privacy hint.
  await screen.rerender(<DiscussionModeBarHarness audience={[0]} sharesCount={0} />);
  await expect.element(screen.getByRole("button", { name: "Group chat" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Independent" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Auto follow-up/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Share only" })).not.toBeInTheDocument();
  await expect
    .element(
      screen.getByText("Only visible to you and Antigravity, and won’t flow back to the main room"),
    )
    .toBeVisible();

  await screen.rerender(<DiscussionModeBarHarness audience={[0]} sharesCount={1} />);
  await expect.element(screen.getByRole("button", { name: "Share only" })).toBeVisible();

  // Chinese locale copy for main room + popover + private chat has zero 单聊.
  await using zhScreen = await render(<DiscussionModeBarHarness audience={null} />, {
    locale: "zh",
  });
  await expect.element(zhScreen.getByRole("button", { name: "群聊讨论" })).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "独立盲答" })).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "T3 工具" })).toBeVisible();
  await zhScreen.getByRole("button", { name: "自动接话" }).click();
  const zhPopover = page.getByRole("dialog");
  await expect.element(zhPopover.getByRole("button", { name: "关闭（仅答本轮）" })).toBeVisible();
  await expect.element(zhPopover.getByRole("button", { name: "最多 2 次" })).toBeVisible();
  await expect.element(zhPopover.getByRole("button", { name: "最多 3 次" })).toBeVisible();
  await expect.element(zhPopover.getByRole("button", { name: "最多 6 次" })).toBeVisible();
  await zhPopover.getByRole("button", { name: "最多 3 次" }).click();
  await zhPopover.getByText("结束后自动汇总结论").click();
  await expect
    .element(zhPopover.getByRole("checkbox", { name: "结束后自动汇总结论" }))
    .toBeChecked();
  await expect
    .element(zhScreen.getByRole("button", { name: "自动接话 · 3 次 · 自动汇总" }))
    .toBeVisible();
  expect(zhScreen.container.textContent).not.toContain("单聊");

  await zhScreen.rerender(<DiscussionModeBarHarness audience={[0]} />);
  await expect.element(zhScreen.getByText("仅你与 Antigravity 可见，不会回流主会场")).toBeVisible();
  await expect.element(zhScreen.getByRole("button", { name: "群聊讨论" })).not.toBeInTheDocument();
  await expect.element(zhScreen.getByRole("button", { name: "自动接话" })).not.toBeInTheDocument();
  expect(zhScreen.container.textContent).not.toContain("单聊");
});

it("disables Independent and Auto follow-up in DiscussionModeBar when fewer than 2 active members remain", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <DiscussionModeBarHarness audience={null} canUseMultiMemberModes={false} />
    </SharedTooltipProvider>,
  );

  await expect.element(screen.getByRole("button", { name: "Group chat" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Independent" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Auto follow-up" })).toBeDisabled();

  await using zhScreen = await render(
    <SharedTooltipProvider>
      <DiscussionModeBarHarness audience={null} canUseMultiMemberModes={false} />
    </SharedTooltipProvider>,
    { locale: "zh" },
  );
  await expect.element(zhScreen.getByRole("button", { name: "独立盲答" })).toBeDisabled();
  await expect.element(zhScreen.getByRole("button", { name: "自动接话" })).toBeDisabled();
  expect(zhScreen.container.textContent).not.toContain("单聊");
});

it("supports pre-start and mid-discussion member add, remove, restore, menu actions, and active-only side chat picker in DiscussionRoomSidebar", async () => {
  await page.viewport(1280, 800);
  const onAddMember = vi.fn();
  const onRemoveMember = vi.fn();
  const onRestoreMember = vi.fn();
  const onCompactMember = vi.fn();
  const onViewAudience = vi.fn();
  const claudeInstanceId = ProviderInstanceId.make("claude");
  const threeProviders: ReadonlyArray<ProviderInstanceEntry> = [
    ...providers,
    {
      instanceId: claudeInstanceId,
      driverKind: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      status: "ready",
      isDefault: false,
      isAvailable: true,
      models: [
        {
          slug: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
      snapshot: {
        instanceId: claudeInstanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
    },
  ];
  const threeOptions = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>([
    [agyInstanceId, [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false }]],
    [codexInstanceId, [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }]],
    [claudeInstanceId, [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", isCustom: false }]],
  ]);
  const threeMembers: DiscussionInput["participants"] = [
    { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
    { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    { name: "Claude", instanceId: claudeInstanceId, model: "claude-sonnet-4-6" },
  ];
  const threeSelections: ReadonlyArray<ModelSelection> = threeMembers.map(
    ({ instanceId, model }) => ({ instanceId, model }),
  );
  const fixture = makeOpenFloorFixture([
    completedStep("message-1", null, {
      visibility: "single",
      audience: [1],
      recipients: [1],
      automatic: false,
      quotes: [],
      question: "Private Codex check",
      models: [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }, { model: "claude-sonnet-4-6" }],
      members: threeMembers,
    }),
    completedStep("reply-1-0-1", "t-codex-priv", "Codex private check done"),
  ]);
  const allowedPermissionAtom = Atom.make(true);
  using _startPermissionSpy = vi
    .spyOn(serverEnvironment.startDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  using _updatePermissionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  const registry = AtomRegistry.make();

  // 1. Pre-start defaults to Members tab and transitions back to Channels & timeline on start.
  const renderPreStartSidebar = (overrides: {
    readonly isStarted: boolean;
    readonly loading?: boolean;
  }) => (
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <div style={{ width: 256 }}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={threeMembers.slice(0, 2)}
            selections={threeSelections.slice(0, 2)}
            providers={threeProviders}
            visibleProviders={threeProviders}
            options={threeOptions}
            pickerOptions={threeOptions}
            timeline={overrides.isStarted ? fixture.allTimeline : []}
            steps={overrides.isStarted ? fixture.data.steps : undefined}
            runActive={overrides.isStarted}
            isStarted={overrides.isStarted}
            loading={overrides.loading}
            canEditModels={true}
            canManageMembers={true}
            audience={null}
            onViewAudience={onViewAudience}
            onAddMember={onAddMember}
            onRemoveMember={onRemoveMember}
            onBackToAllThreads={vi.fn()}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext.Provider>
  );

  await using preStartScreen = await render(renderPreStartSidebar({ isStarted: false }));

  // Pre-start opens directly on Members tab so + Add member and member rows are immediately accessible.
  await expect
    .element(preStartScreen.getByRole("tab", { name: /Members \(2\)/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(preStartScreen.getByRole("tab", { name: /Channels & timeline/ }))
    .toHaveAttribute("aria-selected", "false");
  // Pre-start shows clean X remove button rather than mid-discussion private chat / overflow menu.
  await expect
    .element(preStartScreen.getByRole("button", { name: "Private chat with Codex" }))
    .not.toBeInTheDocument();
  await preStartScreen.getByRole("button", { name: "Remove Codex" }).click();
  expect(onRemoveMember).toHaveBeenCalledWith(1);

  // Clicking + opens anchored right-side ProviderModelPicker with provider rail and adds in 1 click.
  await preStartScreen.getByRole("button", { name: "Add member" }).click();
  const addDialog = page.getByRole("dialog");
  await expect.element(addDialog.getByPlaceholder("Search models...")).toBeVisible();
  expect(document.querySelector("[data-model-picker-sidebar]")).not.toBeNull();
  await addDialog.getByRole("option", { name: /Gemini 4 Neon/ }).click();
  expect(onAddMember).toHaveBeenCalledWith(agyInstanceId, "gemini-4-neon");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();

  // Transitioning isStarted from false -> true automatically switches back to Channels & timeline,
  // while allowing the user to switch back to Members afterwards.
  await preStartScreen.rerender(renderPreStartSidebar({ isStarted: true }));
  await expect
    .element(preStartScreen.getByRole("tab", { name: /Channels & timeline/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(preStartScreen.getByRole("tab", { name: /Members \(2\)/ }))
    .toHaveAttribute("aria-selected", "false");
  await preStartScreen.getByRole("tab", { name: /Members \(2\)/ }).click();
  await expect
    .element(preStartScreen.getByRole("tab", { name: /Members \(2\)/ }))
    .toHaveAttribute("aria-selected", "true");

  // Loading an existing discussion stays on Channels & timeline so the loading status is visible.
  await using loadingScreen = await render(
    renderPreStartSidebar({ isStarted: false, loading: true }),
  );
  await expect
    .element(loadingScreen.getByRole("tab", { name: /Channels & timeline/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(loadingScreen.getByText("Loading discussion…")).toBeVisible();

  // 2. Mid-discussion lifecycle: 3 members with Codex (index 1) removed -> 2 active (0, 2), 1 removed (1).
  const renderMidSidebar = (overrides: {
    readonly removedMembers: ReadonlyArray<number>;
    readonly canManageMembers?: boolean;
    readonly memberManageDisabledReason?: string | null;
  }) => (
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <div style={{ width: 256 }}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={threeMembers}
            removedMembers={overrides.removedMembers}
            selections={threeSelections}
            providers={threeProviders}
            visibleProviders={threeProviders}
            options={threeOptions}
            pickerOptions={threeOptions}
            timeline={fixture.allTimeline}
            steps={fixture.data.steps}
            runActive={true}
            isStarted={true}
            canEditModels={true}
            canManageMembers={overrides.canManageMembers ?? true}
            memberManageDisabledReason={overrides.memberManageDisabledReason ?? null}
            audience={null}
            onViewAudience={onViewAudience}
            onAddMember={onAddMember}
            onRemoveMember={onRemoveMember}
            onRestoreMember={onRestoreMember}
            onCompactMember={onCompactMember}
            onBackToAllThreads={vi.fn()}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext.Provider>
  );

  await using midScreen = await render(renderMidSidebar({ removedMembers: [1] }));

  // Tab badge counts ONLY active members (2), while Channels keeps removed member's branch with Removed badge.
  const midMembersTab = midScreen.getByRole("tab", { name: /Members \(2\)/ });
  await expect.element(midMembersTab).toBeVisible();
  const removedBranchButton = midScreen.getByRole("button", { name: /Private chat with Codex/ });
  await expect.element(removedBranchButton).toBeVisible();
  await expect.element(removedBranchButton.getByText("Removed")).toBeVisible();

  // NewSideChatPopover excludes removed Codex and preserves original index 2 for Claude.
  await midScreen.getByRole("button", { name: "New side chat" }).click();
  const sidePopover = page.getByRole("dialog");
  await expect.element(sidePopover.getByText("Antigravity")).toBeVisible();
  await expect.element(sidePopover.getByText("Claude")).toBeVisible();
  await expect.element(sidePopover.getByText("Codex")).not.toBeInTheDocument();
  await sidePopover.getByText("Claude").click();
  await sidePopover.getByRole("button", { name: "Start private chat" }).click();
  expect(onViewAudience).toHaveBeenCalledWith([2]);

  // Switch to Members tab: active rows have Lock + More menu; Removed shelf is expanded by default with Restore.
  await midMembersTab.click();
  const removedToggle = midScreen.getByRole("button", { name: /Removed\s*1/ });
  await expect.element(removedToggle).toBeVisible();
  await expect.element(removedToggle).toHaveAttribute("aria-expanded", "true");
  await midScreen.getByRole("button", { name: "Private chat history with Codex" }).click();
  expect(onViewAudience).toHaveBeenLastCalledWith([1]);
  await midScreen.getByRole("button", { name: "Restore Codex" }).click();
  expect(onRestoreMember).toHaveBeenCalledWith(1);
  // Collapsing and re-expanding the Removed shelf hides and reveals the removed member list.
  await removedToggle.click();
  await expect.element(removedToggle).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(midScreen.getByRole("button", { name: "Restore Codex" }))
    .not.toBeInTheDocument();
  await removedToggle.click();
  await expect.element(midScreen.getByRole("button", { name: "Restore Codex" })).toBeVisible();

  // Opening More actions menu for Antigravity shows Open member thread & Remove from discussion.
  await midScreen.getByRole("button", { name: "More actions for Antigravity" }).click();
  const moreMenu = page.getByRole("menu");
  await expect
    .element(moreMenu.getByRole("menuitem", { name: "Open member thread" }))
    .toBeVisible();
  const removeItem = moreMenu.getByRole("menuitem", { name: /Remove from discussion/ });
  await expect.element(removeItem).not.toHaveAttribute("aria-disabled", "true");
  await removeItem.click();
  expect(onRemoveMember).toHaveBeenLastCalledWith(0);

  // When only 1 active member remains (indices 1 & 2 removed), Remove from discussion is disabled with clear reason
  // and Channels hides the + New side chat button.
  await midScreen.rerender(renderMidSidebar({ removedMembers: [1, 2] }));
  await expect.element(midScreen.getByRole("tab", { name: /Members \(1\)/ })).toBeVisible();
  await midScreen.getByRole("button", { name: "More actions for Antigravity" }).click();
  const singleActiveMenu = page.getByRole("menu");
  const disabledRemoveItem = singleActiveMenu.getByRole("menuitem", {
    name: /Remove from discussion.*Keep at least 1 active member/,
  });
  await expect.element(disabledRemoveItem).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  await midScreen.getByRole("tab", { name: /Channels & timeline/ }).click();
  await expect
    .element(midScreen.getByRole("button", { name: "New side chat" }))
    .not.toBeInTheDocument();

  // When canManageMembers is false (round running/queued), Add member and Restore are disabled.
  await midScreen.rerender(
    renderMidSidebar({
      removedMembers: [1],
      canManageMembers: false,
      memberManageDisabledReason: "Wait for the current round to finish before changing members",
    }),
  );
  await midScreen.getByRole("tab", { name: /Members \(2\)/ }).click();
  await expect.element(midScreen.getByRole("button", { name: "Add member" })).toBeDisabled();
  await expect.element(midScreen.getByRole("button", { name: "Restore Codex" })).toBeDisabled();

  // Verify Chinese labels in sidebar with zero 单聊.
  await using zhMidScreen = await render(renderMidSidebar({ removedMembers: [1, 2] }), {
    locale: "zh",
  });
  await zhMidScreen.getByRole("tab", { name: /成员 \(1\)/ }).click();
  await expect.element(zhMidScreen.getByRole("button", { name: "添加成员" })).toBeVisible();
  await expect.element(zhMidScreen.getByRole("button", { name: /已移出\s*2/ })).toBeVisible();
  await expect.element(zhMidScreen.getByRole("button", { name: "拉回 Codex" })).toBeVisible();
  await zhMidScreen.getByRole("button", { name: "Antigravity 的更多操作" }).click();
  await expect
    .element(
      page.getByRole("menu").getByRole("menuitem", { name: /移出讨论.*至少保留 1 位活跃成员/ }),
    )
    .toHaveAttribute("aria-disabled", "true");
  expect(zhMidScreen.container.textContent).not.toContain("单聊");
});

it("marks removed members on historical replies and excludes removed members from summarize controls in DiscussionMessages", async () => {
  const onSummarize = vi.fn();
  const fixture = makeOpenFloorFixture();

  // Codex (index 1) removed -> Codex replies show subtle Removed badge, summarize defaults to active Antigravity (0)
  // and hides the multi-member chooser since only 1 active member remains.
  await using screen = await render(
    renderView(fixture, null, {
      removedMembers: [1],
      onSummarize,
    }),
  );

  await expect.element(screen.getByText("Removed")).toBeVisible();
  const summarizeButton = screen.getByRole("button", { name: "Summarize this round" });
  await expect.element(summarizeButton).toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Choose model to summarize" }))
    .not.toBeInTheDocument();
  await summarizeButton.click();
  expect(onSummarize).toHaveBeenCalledWith(0, 0);

  // If all members from that turn's audience are removed, Summarize this round is disabled.
  await screen.rerender(
    renderView(fixture, null, {
      removedMembers: [0, 1],
      onSummarize,
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Summarize this round" })).toBeDisabled();

  // Independent reply headers also show the subtle Removed badge for removed members.
  const independentFixture = makeFixture();
  await using independentScreen = await render(
    renderView(independentFixture, null, {
      removedMembers: [1],
    }),
  );
  await expect.element(independentScreen.getByText("Removed").first()).toBeVisible();

  // Top breadcrumb bar shows subtle Removed badge for removed private/group views and omits it for active views.
  await using removedPrivateScreen = await render(
    renderView(independentFixture, [1], {
      removedMembers: [1],
    }),
  );
  const privateTopBar = removedPrivateScreen.container.querySelector("[data-chat-canvas-top-bar]")!;
  expect(privateTopBar.textContent).toContain("Private chat with Codex");
  expect(privateTopBar.textContent).toContain("Removed");

  await removedPrivateScreen.rerender(
    renderView(independentFixture, [0, 1], {
      removedMembers: [1],
    }),
  );
  const groupTopBar = removedPrivateScreen.container.querySelector("[data-chat-canvas-top-bar]")!;
  expect(groupTopBar.textContent).toContain("Group · Antigravity, Codex");
  expect(groupTopBar.textContent).toContain("Removed");

  await removedPrivateScreen.rerender(
    renderView(independentFixture, [0], {
      removedMembers: [1],
    }),
  );
  const activePrivateTopBar = removedPrivateScreen.container.querySelector(
    "[data-chat-canvas-top-bar]",
  )!;
  expect(activePrivateTopBar.textContent).toContain("Private chat with Antigravity");
  expect(activePrivateTopBar.textContent).not.toContain("Removed");

  await using zhRemovedPrivateScreen = await render(
    renderView(independentFixture, [1], {
      removedMembers: [1],
    }),
    { locale: "zh" },
  );
  const zhTopBar = zhRemovedPrivateScreen.container.querySelector("[data-chat-canvas-top-bar]")!;
  expect(zhTopBar.textContent).toContain("已移出");
});

it("supports dedicated summary models in DiscussionMessages summary cards, dropdowns, retry, and removed-member fallback", async () => {
  const onSummarize = vi.fn();
  const claudeInstanceId = ProviderInstanceId.make("claude-summary");
  const summaryModel: ModelSelection = {
    instanceId: claudeInstanceId,
    model: "claude-sonnet-4-6",
  };
  const providersWithClaude: ReadonlyArray<ProviderInstanceEntry> = [
    ...providers,
    {
      instanceId: claudeInstanceId,
      driverKind: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      status: "ready",
      isDefault: false,
      isAvailable: true,
      models: [
        {
          slug: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
      snapshot: {
        instanceId: claudeInstanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
    },
  ];
  const optionsWithClaude = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>([
    ...options,
    [claudeInstanceId, [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", isCustom: false }]],
  ]);

  // Wrap-up bar with dedicated summary model: primary button calls onSummarize(0, undefined),
  // and dropdown shows the configured summary model at top with Default badge + active members.
  const openFloorFixture = makeOpenFloorFixture();
  await using screen = await render(
    renderView(openFloorFixture, null, {
      providers: providersWithClaude,
      options: optionsWithClaude,
      summaryModel,
      removedMembers: [1],
      onSummarize,
    }),
  );

  const summarizeButton = screen.getByRole("button", { name: "Summarize this round" });
  await expect.element(summarizeButton).toBeEnabled();
  await summarizeButton.click();
  expect(onSummarize).toHaveBeenCalledWith(0, undefined);

  // Even with only 1 active member remaining, dedicated summaryModel makes 2 choices -> dropdown visible.
  await screen.getByRole("button", { name: "Choose model to summarize" }).click();
  const summarizeDialog = page.getByRole("dialog");
  await expect
    .element(summarizeDialog.getByRole("button", { name: /Claude Sonnet 4\.6.*Default/ }))
    .toBeVisible();
  await summarizeDialog.getByRole("button", { name: /Claude Sonnet 4\.6.*Default/ }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, undefined);

  await screen.getByRole("button", { name: "Choose model to summarize" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Antigravity" }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, 0);

  // Even when all turn members are removed, dedicated summary model keeps Summarize enabled and hides dropdown.
  await screen.rerender(
    renderView(openFloorFixture, null, {
      providers: providersWithClaude,
      options: optionsWithClaude,
      summaryModel,
      removedMembers: [0, 1],
      onSummarize,
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Summarize this round" })).toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Choose model to summarize" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Summarize this round" }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, undefined);

  // Completed dedicated summary card shows non-participant provider attribution and Re-summarize option.
  const dedicatedSummaryFixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      instanceId: claudeInstanceId,
      author: "claude-sonnet-4-6",
      model: "claude-sonnet-4-6",
      headline: "Neutral synthesis recommends hybrid LRU cache",
      conclusions: [{ text: "Keep hot entries in memory", members: ["Antigravity", "Codex"] }],
      disagreements: [],
      decisions: ["Pick cache size cap"],
    }),
  ]);
  await screen.rerender(
    renderView(dedicatedSummaryFixture, null, {
      providers: providersWithClaude,
      options: optionsWithClaude,
      summaryModel,
      removedMembers: [0, 1],
      onSummarize,
    }),
  );
  const dedicatedSummarySection = screen.container.querySelector<HTMLElement>(
    '[data-timeline-row-id="summary-0"]',
  )!;
  await expect.element(screen.getByText("Claude Sonnet 4.6")).toBeVisible();
  expect(dedicatedSummarySection.textContent).toContain("·");
  expect(dedicatedSummarySection.textContent).not.toContain("Summarized by");
  await screen.getByRole("button", { name: "Re-summarize" }).click();
  const resummarizeDialog = page.getByRole("dialog");
  await expect
    .element(resummarizeDialog.getByRole("button", { name: /Claude Sonnet 4\.6.*Default/ }))
    .toBeVisible();
  await resummarizeDialog.getByRole("button", { name: /Claude Sonnet 4\.6.*Default/ }).click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, undefined);

  // Failed summary card keeps Retry enabled with dedicated summaryModel even if all members are removed.
  const failedSummaryFixture = makeOpenFloorFixture([
    {
      ...completedStep("summary-0", "t-sum-0", null),
      status: "failed",
      detail: "Upstream timeout",
    },
  ]);
  await screen.rerender(
    renderView(failedSummaryFixture, null, {
      providers: providersWithClaude,
      options: optionsWithClaude,
      summaryModel,
      removedMembers: [0, 1],
      onSummarize,
    }),
  );
  const retryButton = screen.getByRole("button", { name: "Retry summary" });
  await expect.element(retryButton).toBeEnabled();
  await retryButton.click();
  expect(onSummarize).toHaveBeenLastCalledWith(0, undefined);
});

it("renders DiscussionRoomSidebar Summary model row, opens multi-provider picker outside participants, updates effort, and resets to Auto", async () => {
  await page.viewport(1280, 800);
  const claudeInstanceId = ProviderInstanceId.make("claude-summary-sidebar");
  const claudeCapabilities: ServerProviderModel["capabilities"] = {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning effort",
        type: "select",
        currentValue: "high",
        options: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "max", label: "Max" },
        ],
      },
    ],
  };
  const claudeModels: ReadonlyArray<ServerProviderModel> = [
    {
      slug: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      isCustom: false,
      capabilities: claudeCapabilities,
    },
  ];
  const sidebarProviders: ReadonlyArray<ProviderInstanceEntry> = [
    ...providers,
    {
      instanceId: claudeInstanceId,
      driverKind: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      status: "ready",
      isDefault: false,
      isAvailable: true,
      models: claudeModels,
      snapshot: {
        instanceId: claudeInstanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: claudeModels,
        slashCommands: [],
        skills: [],
      },
    },
  ];
  const sidebarOptions = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>([
    ...options,
    [claudeInstanceId, [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", isCustom: false }]],
  ]);
  const fixture = makeOpenFloorFixture();
  const onSummaryModelChange = vi.fn();
  const allowedPermissionAtom = Atom.make(true);
  using _startPermissionSpy = vi
    .spyOn(serverEnvironment.startDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  using _updatePermissionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  const registry = AtomRegistry.make();

  const renderSummarySidebar = (
    overrides: {
      readonly summaryModel?: ModelSelection | null;
      readonly canEditSummaryModel?: boolean;
      readonly updatingSummaryModel?: boolean;
    } = {},
  ) => (
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <div style={{ width: 256 }}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={fixture.data.discussion!.participants}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={sidebarProviders}
            visibleProviders={sidebarProviders}
            options={sidebarOptions}
            pickerOptions={sidebarOptions}
            effortDisplay="label"
            timeline={fixture.allTimeline}
            steps={fixture.data.steps}
            runActive={true}
            isStarted={true}
            canEditModels={true}
            summaryModel={overrides.summaryModel ?? null}
            canEditSummaryModel={overrides.canEditSummaryModel ?? true}
            updatingSummaryModel={overrides.updatingSummaryModel ?? false}
            audience={null}
            onViewAudience={vi.fn()}
            onSummaryModelChange={onSummaryModelChange}
            onBackToAllThreads={vi.fn()}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext.Provider>
  );

  await using screen = await render(renderSummarySidebar());
  const membersTab = screen.getByRole("tab", { name: /Members \(2\)/ });
  await membersTab.click();

  // Auto state shows Auto (last speaker) + secondary helper copy and no reset button.
  await expect.element(screen.getByText("Summary model")).toBeVisible();
  await expect.element(screen.getByText("Auto (last speaker)")).toBeVisible();
  await expect.element(screen.getByText("Uses the last active member")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Reset summary model to Auto" }))
    .not.toBeInTheDocument();

  // Opening picker in Auto mode omits the misleading empty effort pane and pre-selects 0 rows.
  const summaryRowButton = screen.getByRole("button", { name: "Change summary model" });
  await summaryRowButton.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByPlaceholder("Search models...")).toBeVisible();
  expect(document.querySelector("[data-model-picker-sidebar]")).not.toBeNull();
  expect(document.querySelector("[data-model-picker-effort]")).toBeNull();
  await expect.element(dialog.getByText("No effort levels")).not.toBeInTheDocument();
  expect(dialog.element().querySelector('[role="option"][aria-selected="true"]')).toBeNull();

  // Pick Claude (not a discussion member!) -> Claude Sonnet 4.6; picker stays open for effort tuning.
  await dialog.getByRole("button", { name: "Claude" }).click();
  await dialog.getByRole("option", { name: /Claude Sonnet 4\.6/ }).click();
  expect(onSummaryModelChange).toHaveBeenCalledWith({
    instanceId: claudeInstanceId,
    model: "claude-sonnet-4-6",
  });
  await expect.element(dialog.getByPlaceholder("Search models...")).toBeVisible();

  // Rerender with custom summary model + effort; effort updates work in docked column and footer resets to Auto.
  const customSelection: ModelSelection = {
    instanceId: claudeInstanceId,
    model: "claude-sonnet-4-6",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  await screen.rerender(renderSummarySidebar({ summaryModel: customSelection }));
  await expect.element(screen.getByText("Claude Sonnet 4.6")).toBeVisible();
  expect(document.querySelector("[data-model-picker-effort]")).not.toBeNull();
  await expect.element(dialog.getByRole("radio", { name: "Max" })).toBeVisible();
  await dialog.getByRole("radio", { name: "Max" }).click();
  expect(onSummaryModelChange).toHaveBeenLastCalledWith({
    instanceId: claudeInstanceId,
    model: "claude-sonnet-4-6",
    options: [{ id: "reasoningEffort", value: "max" }],
  });

  // While updatingSummaryModel is true, effort controls are disabled so clicks aren't silently dropped.
  await screen.rerender(
    renderSummarySidebar({ summaryModel: customSelection, updatingSummaryModel: true }),
  );
  await expect.element(dialog.getByRole("radio", { name: "Max" })).toBeDisabled();
  await screen.rerender(
    renderSummarySidebar({ summaryModel: customSelection, updatingSummaryModel: false }),
  );
  await expect.element(dialog.getByRole("radio", { name: "Max" })).toBeEnabled();

  // Footer "Use Auto (last speaker)" resets to null and closes picker.
  await dialog.getByRole("button", { name: "Use Auto (last speaker)" }).click();
  expect(onSummaryModelChange).toHaveBeenLastCalledWith(null);
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();

  // Missing/removed configured summary provider shows Unavailable badge and opens picker on a ready fallback provider.
  const missingProviderSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("removed-summary-provider"),
    model: "legacy-summary-model",
  };
  await screen.rerender(renderSummarySidebar({ summaryModel: missingProviderSelection }));
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  await expect.element(screen.getByText("legacy-summary-model")).toBeVisible();
  await summaryRowButton.click();
  const fallbackDialog = page.getByRole("dialog");
  await expect.element(fallbackDialog.getByPlaceholder("Search models...")).toBeVisible();
  await expect.element(fallbackDialog.getByText("No models found")).not.toBeInTheDocument();
  await expect.element(fallbackDialog.getByRole("option", { name: /Gemini 4 Neon/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();

  // Restore valid custom selection and verify hover reset + disabled gating.
  await screen.rerender(renderSummarySidebar({ summaryModel: customSelection }));

  // One-click reset button appears on hover/focus when custom model is active and calls onSummaryModelChange(null).
  await summaryRowButton.hover();
  const resetButton = screen.getByRole("button", { name: "Reset summary model to Auto" });
  await expect.element(resetButton).toBeVisible();
  await resetButton.click();
  expect(onSummaryModelChange).toHaveBeenLastCalledWith(null);

  // Disabling canEditSummaryModel closes an open picker immediately and disables trigger/reset.
  await summaryRowButton.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await screen.rerender(
    renderSummarySidebar({ summaryModel: customSelection, canEditSummaryModel: false }),
  );
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Change summary model" })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Reset summary model to Auto" }))
    .toBeDisabled();
});

it("disables New side chat on ended discussions, highlights multi-occurrence find matches, and guards missing clipboard", async () => {
  await page.viewport(1280, 800);
  const allowedPermissionAtom = Atom.make(true);
  using _startPermissionSpy = vi
    .spyOn(serverEnvironment.startDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  using _updatePermissionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  const registry = AtomRegistry.make();
  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Cache layer keeps cache warm",
      conclusions: [{ text: "Keep warm cache entries", members: ["Antigravity"] }],
      disagreements: [],
      decisions: [],
    }),
  ]);

  // 1. Ended discussion disables + New side chat in DiscussionRoomSidebar.
  await using sidebarScreen = await render(
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <div style={{ width: 256 }}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"b".repeat(40)}
            workspace={null}
            members={fixture.data.discussion!.participants}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={fixture.allTimeline}
            steps={fixture.data.steps}
            runActive={false}
            isStarted={true}
            isEnded={true}
            canEditModels={false}
            audience={null}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
          />
        </div>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  await expect.element(sidebarScreen.getByRole("button", { name: "New side chat" })).toBeDisabled();
  await expect
    .element(sidebarScreen.getByText("Click + to start a private or group chat"))
    .not.toBeInTheDocument();

  // 2. Multi-occurrence find highlights the requested occurrence index inside a reply.
  const multiFixture = makeOpenFloorFixture([
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Check repeated cache occurrences",
      models: [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }],
    }),
    completedStep("reply-1-0-0", "t-agy-1", "First cache mention and second cache mention."),
    completedStep("summary-1", "t-sum-1", {
      member: 0,
      model: "gemini-4-neon",
      headline: "Cache summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "Keep cache warm across restarts.",
    }),
  ]);

  await using messagesScreen = await render(
    renderView(multiFixture, null, {
      findOpen: true,
      findQuery: "cache",
      activeFindMatch: {
        id: "reply-1-0-0",
        turn: 1,
        kind: "reply",
        member: 0,
        replyName: "reply-1-0-0",
        isIndependent: false,
        scope: "public",
        audience: null,
        occurrence: 0,
      },
      findNavigationId: 1,
    }),
  );

  const readActiveHighlightOffset = () => {
    const highlight = CSS.highlights?.get("t3-thread-find-active");
    if (!highlight) return null;
    const [firstRange] = [...highlight] as AbstractRange[];
    return firstRange?.startOffset ?? null;
  };
  await expect.poll(readActiveHighlightOffset).toBe(6);

  await messagesScreen.rerender(
    renderView(multiFixture, null, {
      findOpen: true,
      findQuery: "cache",
      activeFindMatch: {
        id: "reply-1-0-0",
        turn: 1,
        kind: "reply",
        member: 0,
        replyName: "reply-1-0-0",
        isIndependent: false,
        scope: "public",
        audience: null,
        occurrence: 1,
      },
      findNavigationId: 2,
    }),
  );
  await expect.poll(readActiveHighlightOffset).toBe(31);

  // 3. Missing navigator.clipboard (insecure HTTP LAN) never throws on reply Copy, summary Copy, or Base commit copy.
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    value: undefined,
    configurable: true,
  });
  try {
    await messagesScreen.getByRole("button", { name: "Copy" }).first().click();
    await messagesScreen.getByRole("button", { name: "Copy" }).last().click();
    await sidebarScreen.getByRole("tab", { name: /Members \(2\)/ }).click();
    await sidebarScreen.getByRole("button", { name: /Copy base commit/ }).click();
  } finally {
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  }

  // 4. Mobile 390x844 hides redundant Discussion nav button and keeps expanded reply avatar & chevron on row 1.
  await page.viewport(390, 844);
  try {
    const mobileFixture = makeFixture();
    await using mobileScreen = await render(
      renderView(mobileFixture, null, { sidebarOpen: false }),
    );
    await expect
      .element(mobileScreen.getByRole("button", { name: /Discussion nav/ }))
      .not.toBeInTheDocument();

    // Expand an independent reply on Turn 3 and verify avatar top-alignment, pinned collapse button, and clean header (no hover actions inside header).
    await mobileScreen.getByRole("button", { name: /Round 3 agy independent/ }).click();
    const replyArticle = mobileScreen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="reply-3-0-0"]',
    )!;
    const avatarButton = replyArticle.querySelector<HTMLElement>(
      'button[aria-label="Private chat with Antigravity"]',
    )!;
    const authorButton = replyArticle.querySelector<HTMLElement>("button.font-medium")!;
    const collapseButton = replyArticle.querySelector<HTMLElement>(
      'button[aria-label="Collapse reply"]',
    )!;
    const headerRow = collapseButton.parentElement!;
    expect(avatarButton.classList.contains("self-start")).toBe(true);
    expect(collapseButton.classList.contains("shrink-0")).toBe(true);
    expect(headerRow.contains(authorButton)).toBe(true);
    expect(headerRow.textContent).not.toContain("Copy");
    expect(headerRow.textContent).not.toContain("Share");
    expect(replyArticle.textContent).toContain("Copy");
  } finally {
    await page.viewport(1280, 800);
  }
});

it("shows native floating Cite toolbar for single-reply and cross-reply text selections without leaking chrome", async () => {
  const fixture = makeFixture();
  const onCiteSelection = vi.fn();
  const onCiteSelectionInPrivate = vi.fn();
  const onReplyQuote = vi.fn();
  await using screen = await render(
    renderView(fixture, null, {
      processOpenOverrides: new Map([[0, true]]),
      onCiteSelection,
      onCiteSelectionInPrivate,
      onReplyQuote,
    }),
  );

  // 1. Clicking Quote button under replies calls onReplyQuote for each reply.
  const quoteButtons = screen.container.querySelectorAll<HTMLButtonElement>("button");
  const visibleQuoteButtons = [...quoteButtons].filter(
    (btn) => btn.textContent?.trim() === "Quote",
  );
  expect(visibleQuoteButtons.length).toBeGreaterThanOrEqual(2);
  visibleQuoteButtons[0]!.click();
  visibleQuoteButtons[1]!.click();
  expect(onReplyQuote).toHaveBeenCalledTimes(2);

  // 2. Selecting text inside a single reply opens floating toolbar with Cite + Private chat.
  const reply0Source = screen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="reply-0-0-0"]',
  )!;
  const reply1Source = screen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="reply-0-0-1"]',
  )!;
  selectElementRange(reply0Source);
  await expect.element(page.getByRole("toolbar", { name: "Selection actions" })).toBeVisible();
  const singleToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(singleToolbar.getByRole("button", { name: "Private chat" })).toBeVisible();
  await singleToolbar.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCiteSelection).toHaveBeenCalledTimes(1);
  expect(onCiteSelection.mock.calls[0]![0]).toEqual([
    expect.objectContaining({
      sourceId: "reply-0-0-0",
      author: "Antigravity",
      text: "Round 0 agy reply",
    }),
  ]);

  // 3. Dragging selection across TWO replies opens "Cite (2)" (without single-member Private chat) and captures both cleanly.
  selectElementRange(reply0Source, reply1Source);
  const multiToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(multiToolbar).toBeVisible();
  const multiCiteButton = multiToolbar.getByRole("button", { name: "Cite selection in composer" });
  await expect.element(multiCiteButton).toHaveTextContent("Cite (2)");
  await expect
    .element(multiToolbar.getByRole("button", { name: "Private chat" }))
    .not.toBeInTheDocument();
  await multiCiteButton.click();
  expect(onCiteSelection).toHaveBeenCalledTimes(2);
  expect(onCiteSelection.mock.calls[1]![0]).toEqual([
    expect.objectContaining({
      sourceId: "reply-0-0-0",
      author: "Antigravity",
      text: "Round 0 agy reply",
    }),
    expect.objectContaining({
      sourceId: "reply-0-0-1",
      author: "Codex",
      text: "Round 0 codex reply",
    }),
  ]);

  // 4. Selecting a single reply and clicking Private chat hands that member + excerpt to onCiteSelectionInPrivate.
  selectElementRange(reply1Source);
  const privateToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(privateToolbar).toBeVisible();
  await privateToolbar.getByRole("button", { name: "Private chat" }).click();
  expect(onCiteSelectionInPrivate).toHaveBeenCalledTimes(1);
  expect(onCiteSelectionInPrivate).toHaveBeenCalledWith(1, [
    expect.objectContaining({
      sourceId: "reply-0-0-1",
      author: "Codex",
      text: "Round 0 codex reply",
    }),
  ]);
});

it("keeps expanded round headers sticky across replies and summary cards, avoids desktop find bar overlap, anchors scroll on single and batch collapse, and toggles all rounds from the sidebar", async () => {
  await page.viewport(1280, 800);
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const longParagraph = Array.from(
    { length: 14 },
    (_, index) =>
      `Paragraph ${index + 1}: detailed architectural reasoning for the multi-round cache plan.`,
  ).join("\n\n");
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const fixture = makeOpenFloorFixture([
    completedStep("reply-0-0-0", "t-agy-0", `Antigravity tall round 0\n\n${longParagraph}`),
    completedStep("reply-0-0-1", "t-codex-0", `Codex tall round 0\n\n${longParagraph}`),
    completedStep("reply-0-1-0", "t-agy-0-2", `Antigravity follow-up round 0\n\n${longParagraph}`),
    completedStep("summary-0", "t-sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Round 0 converged summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: `### Round 0 converged summary\n\n${longParagraph}`,
    }),
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 2,
      quotes: [],
      question: "Round 1 follow-up architecture",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-1", `Antigravity tall round 1\n\n${longParagraph}`),
    completedStep("reply-1-0-1", "t-codex-1", `Codex tall round 1\n\n${longParagraph}`),
    completedStep("message-2", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 2 rollout checklist",
      models,
    }),
    completedStep("reply-2-0-0", "t-agy-2", `Antigravity tall round 2\n\n${longParagraph}`),
    completedStep("reply-2-0-1", "t-codex-2", `Codex tall round 2\n\n${longParagraph}`),
  ]);
  const dedupedSteps = fixture.data.steps.slice(3);
  const tallData: WorkflowRunDetail = { ...fixture.data, steps: dedupedSteps };
  const allTimeline = discussionTimeline(tallData.discussion!, dedupedSteps);
  const viewTimeline = discussionViewItems(
    allTimeline,
    null,
    tallData.discussion!.participants.length,
  );
  const sources = discussionSources(allTimeline, tallData.discussion!.participants);
  const allowedPermissionAtom = Atom.make(true);
  using _startPermissionSpy = vi
    .spyOn(serverEnvironment.startDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  using _updatePermissionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockReturnValue(allowedPermissionAtom);
  const registry = AtomRegistry.make();

  function ControlledDiscussionHarness({
    hideCollapsibleControl = false,
    findOpen = false,
  }: {
    readonly hideCollapsibleControl?: boolean;
    readonly findOpen?: boolean;
  }) {
    const [overrides, setOverrides] = useState<ReadonlyMap<number, boolean>>(() => new Map());
    const anchorProcessCollapse = useRef<((turns: readonly number[] | null) => void) | null>(null);
    const collapsibleState = discussionCollapsibleProcessState({
      allTimeline,
      memberCount: tallData.discussion!.participants.length,
      steps: dedupedSteps,
      processOpenOverrides: overrides,
      latestAllTurn: allTimeline.at(-1)?.turn ?? -1,
      runEnded: false,
      runStatus: tallData.run.status,
    });
    const toggleAll = () => {
      const nextExpanded = collapsibleState.expandedTurns.length === 0;
      anchorProcessCollapse.current?.(nextExpanded ? null : collapsibleState.expandedTurns);
      setOverrides((previous) =>
        setDiscussionProcessOverrides(previous, collapsibleState.collapsibleTurns, nextExpanded),
      );
    };
    return (
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider defaultOpen={true}>
            <div className="flex h-[360px] w-full overflow-hidden">
              <div style={{ width: 240 }} className="flex shrink-0 flex-col border-r">
                <DiscussionRoomSidebar
                  environmentId={environmentId}
                  gitCwd={null}
                  baseRef={"a".repeat(40)}
                  workspace={null}
                  members={tallData.discussion!.participants}
                  selections={[
                    { instanceId: agyInstanceId, model: "gemini-4-neon" },
                    { instanceId: codexInstanceId, model: "gpt-5.4" },
                  ]}
                  providers={providers}
                  options={options}
                  timeline={allTimeline}
                  steps={dedupedSteps}
                  onJumpToTarget={vi.fn()}
                  collapsibleProcessCount={
                    hideCollapsibleControl ? 0 : collapsibleState.collapsibleTurns.length
                  }
                  expandedProcessCount={
                    hideCollapsibleControl ? 0 : collapsibleState.expandedTurns.length
                  }
                  onToggleAllProcesses={hideCollapsibleControl ? undefined : toggleAll}
                  runActive={true}
                  isStarted={true}
                  canEditModels={true}
                  audience={null}
                  onViewAudience={vi.fn()}
                  onBackToAllThreads={vi.fn()}
                />
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <DiscussionMessages
                  environmentId={environmentId}
                  data={tallData}
                  jumpToEnd={{ current: null }}
                  timeline={viewTimeline}
                  viewTimeline={viewTimeline}
                  allTimeline={allTimeline}
                  audience={null}
                  onViewAudience={vi.fn()}
                  sources={sources}
                  onShare={vi.fn()}
                  selectedQuotes={[]}
                  labels={labels}
                  providers={providers}
                  options={options}
                  onQuote={vi.fn()}
                  onReply={vi.fn()}
                  disabled={false}
                  findOpen={findOpen}
                  findQuery=""
                  activeFindMatch={null}
                  findNavigationId={0}
                  findBar={
                    <DiscussionFindBar
                      open={findOpen}
                      query=""
                      matchCount={0}
                      activeIndex={0}
                      navigationId={0}
                      focusRequestId={0}
                      onQueryChange={vi.fn()}
                      onNext={vi.fn()}
                      onPrevious={vi.fn()}
                      onClose={vi.fn()}
                      otherViews={[]}
                      members={tallData.discussion!.participants}
                      onSelectAudience={vi.fn()}
                    />
                  }
                  showScrollToBottom={false}
                  onShowScrollToBottomChange={vi.fn()}
                  processOpenOverrides={overrides}
                  onProcessOpenOverridesChange={setOverrides}
                  anchorProcessCollapse={anchorProcessCollapse}
                />
              </div>
            </div>
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>
    );
  }

  await using screen = await render(<ControlledDiscussionHarness />);
  await expect.element(screen.getByRole("button", { name: "Collapse all" })).toBeVisible();

  // 1. Expand Turn 0 and verify Option B sticky header spans replies + summary card.
  screen.container
    .querySelector<HTMLButtonElement>('[data-discussion-process-toggle="0"]')!
    .click();
  await expect.element(screen.getByText("Antigravity tall round 0")).toBeVisible();

  const header0 = screen.container.querySelector<HTMLElement>(
    '[data-discussion-process-header="0"]',
  )!;
  const summary0 = screen.container.querySelector<HTMLElement>(
    '[data-timeline-row-id="summary-0"]',
  )!;
  expect(getComputedStyle(header0).position).toBe("sticky");
  expect(getComputedStyle(header0).top).toBe("0px");
  expect(header0.parentElement?.contains(summary0)).toBe(true);

  const scrollContainer = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const containerRect = scrollContainer.getBoundingClientRect();
  scrollContainer.scrollTop = Math.max(
    0,
    scrollContainer.scrollTop + summary0.getBoundingClientRect().top - containerRect.top - 48,
  );
  await vi.waitFor(() => {
    expect(Math.abs(header0.getBoundingClientRect().top - containerRect.top)).toBeLessThanOrEqual(
      2,
    );
  });

  // 2. Desktop FindBar does not overlap the sticky Collapse discussion button on wide or narrow panes (including 20px root font size).
  await screen.rerender(<ControlledDiscussionHarness findOpen={true} />);
  await vi.waitFor(() => {
    const findBar = screen.container.querySelector<HTMLElement>("[data-thread-find-bar]");
    const stickyCollapseBtn = header0.querySelector<HTMLButtonElement>("button");
    expect(findBar).not.toBeNull();
    expect(stickyCollapseBtn).not.toBeNull();
    expect(stickyCollapseBtn!.getBoundingClientRect().right).toBeLessThanOrEqual(
      findBar!.getBoundingClientRect().left,
    );
  });

  const previousFontSize = document.documentElement.style.fontSize;
  stack.defer(() => {
    document.documentElement.style.fontSize = previousFontSize;
  });
  document.documentElement.style.fontSize = "20px";
  await page.viewport(768, 800);
  await vi.waitFor(() => {
    const findBarRect = screen.container
      .querySelector<HTMLElement>("[data-thread-find-bar]")!
      .getBoundingClientRect();
    const stickyBtnRect = header0
      .querySelector<HTMLButtonElement>("button")!
      .getBoundingClientRect();
    const disjoint =
      stickyBtnRect.right <= findBarRect.left || stickyBtnRect.top >= findBarRect.bottom - 1;
    expect(disjoint).toBe(true);
  });
  document.documentElement.style.fontSize = previousFontSize;
  await page.viewport(1280, 800);
  await screen.rerender(<ControlledDiscussionHarness findOpen={false} />);

  // 3. Single-turn deep-scroll collapse anchors Turn 0 toggle into the viewport.
  header0.querySelector<HTMLButtonElement>("button")!.click();
  await expect.element(screen.getByText("Antigravity tall round 0")).not.toBeInTheDocument();
  await vi.waitFor(() => {
    const toggle0Rect = screen.container
      .querySelector<HTMLElement>('[data-discussion-process-toggle="0"]')!
      .getBoundingClientRect();
    expect(toggle0Rect.top).toBeGreaterThanOrEqual(containerRect.top - 1);
    expect(toggle0Rect.bottom).toBeLessThanOrEqual(containerRect.bottom + 1);
  });

  // 3b. Batch Collapse all while scrolled deep inside an already-collapsed round's summary preserves reading offset.
  const collapsedSummary0 = screen.container.querySelector<HTMLElement>(
    '[data-timeline-row-id="summary-0"]',
  )!;
  const summaryScrollTop = Math.max(
    0,
    scrollContainer.scrollTop +
      collapsedSummary0.getBoundingClientRect().top -
      containerRect.top +
      160,
  );
  scrollContainer.scrollTop = summaryScrollTop;
  await screen.getByRole("button", { name: "Collapse all" }).click();
  await expect.element(screen.getByText("Antigravity tall round 2")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Expand all" })).toBeVisible();
  expect(Math.abs(scrollContainer.scrollTop - summaryScrollTop)).toBeLessThanOrEqual(2);

  // 4. Sidebar batch Collapse all from deep scroll inside an expanded round anchors that round's toggle in view.
  await screen.getByRole("button", { name: "Expand all" }).click();
  await expect.element(screen.getByText("Antigravity tall round 0")).toBeVisible();
  const summary0AfterReopen = screen.container.querySelector<HTMLElement>(
    '[data-timeline-row-id="summary-0"]',
  )!;
  scrollContainer.scrollTop = Math.max(
    0,
    scrollContainer.scrollTop +
      summary0AfterReopen.getBoundingClientRect().top -
      containerRect.top -
      48,
  );
  await screen.getByRole("button", { name: "Collapse all" }).click();
  await expect.element(screen.getByText("Antigravity tall round 0")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Antigravity tall round 2")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Expand all" })).toBeVisible();
  await vi.waitFor(() => {
    const batchToggle0Rect = screen.container
      .querySelector<HTMLElement>('[data-discussion-process-toggle="0"]')!
      .getBoundingClientRect();
    expect(batchToggle0Rect.top).toBeGreaterThanOrEqual(containerRect.top - 1);
    expect(batchToggle0Rect.bottom).toBeLessThanOrEqual(containerRect.bottom + 1);
  });

  // 5. Re-expanding a single turn flips sidebar control back to Collapse all; Expand all restores all.
  screen.container
    .querySelector<HTMLButtonElement>('[data-discussion-process-toggle="0"]')!
    .click();
  await expect.element(screen.getByText("Antigravity tall round 0")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Collapse all" })).toBeVisible();
  await screen.getByRole("button", { name: "Collapse all" }).click();
  await screen.getByRole("button", { name: "Expand all" }).click();
  await expect.element(screen.getByText("Antigravity tall round 0")).toBeVisible();
  await expect.element(screen.getByText("Antigravity tall round 1")).toBeVisible();
  await expect.element(screen.getByText("Antigravity tall round 2")).toBeVisible();

  // 6. Hiding control when collapsibleProcessCount is 0.
  await screen.rerender(<ControlledDiscussionHarness hideCollapsibleControl={true} />);
  await expect
    .element(screen.getByRole("button", { name: "Collapse all" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Expand all" })).not.toBeInTheDocument();
});

it("renders DiscussionImplementDialog member memory inheritance toggle, handles eligibility and overrides, dispatches startDiscussionImplementation with fallback toasts, and preserves legacy/continue paths", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const projectId = ProjectId.make("proj-fork");
  const runId = "run-member-fork";
  const implThreadFork = ThreadId.make("impl-thread-fork");
  const implThreadFresh = ThreadId.make("impl-thread-fresh");
  const existingImplThread = ThreadId.make("impl-thread-existing");

  const dialogInput: DiscussionInput = {
    project: projectId,
    baseRef: "a".repeat(40),
    question: "Should we adopt member memory inheritance?",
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

  // Member 0 completed a public reply on turn 0; member 1 only replied in a private turn 1.
  const dialogSteps: ReadonlyArray<WorkflowStep> = [
    {
      name: "reply-0-0-0",
      kind: "agent",
      status: "completed",
      attempts: 1,
      detail: null,
      threadId: "member-0-public",
      turnId: "run-0",
      environmentId: null,
      result: "Public answer from Antigravity",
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
        question: "Private side note for Codex",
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
      threadId: "member-1-private",
      turnId: "run-1",
      environmentId: null,
      result: "Private answer from Codex",
      said: null,
      startedAt: "2026-06-01T10:01:01.000Z",
      endedAt: "2026-06-01T10:01:05.000Z",
    },
  ];

  const makePresentationAtom = (
    discussionMemberFork: boolean,
  ): ReturnType<typeof environmentPresentations.presentationAtom> =>
    Atom.make({
      entry: {
        id: environmentId,
        enabled: true,
        pinned: false,
        target: { _tag: "PrimaryConnectionTarget" as const, label: "Local" },
      },
      connection: { phase: "connected" as const, error: null, traceId: null },
      serverConfig: {
        cwd: "/repo",
        keybindingsConfigPath: "/repo/keybindings.json",
        keybindings: [],
        issues: [],
        providers: providers.map((p) => p.snapshot),
        availableEditors: [],
        settings: DEFAULT_SERVER_SETTINGS,
        environment: {
          environmentId,
          label: "Local",
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "1.0.0",
          capabilities: discussionMemberFork ? { discussionMemberFork: true } : {},
        },
      },
    } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;

  const forkCapableAtom = makePresentationAtom(true);
  const legacyAtom = makePresentationAtom(false);
  let activePresentationAtom = forkCapableAtom;

  const presentationSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockImplementation(() => activePresentationAtom);
  stack.defer(() => presentationSpy.mockRestore());

  const permAtom = Atom.make(true);
  const permSpy = vi
    .spyOn(serverEnvironment.startDiscussionImplementation, "permissionAtom")
    .mockReturnValue(permAtom);
  stack.defer(() => permSpy.mockRestore());

  const sessionStateAtom = Atom.make(
    AsyncResult.success({
      authenticated: true,
      sessionId: "sess-1",
      scopes: [AuthOrchestrationOperateScope, AuthFilesystemReadScope],
    } as never),
  );
  const sessionSpy = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(sessionStateAtom);
  stack.defer(() => sessionSpy.mockRestore());

  const layoutCommandsSpy = vi
    .spyOn(filesystemEnvironment.readLayoutCommands, "run")
    .mockImplementation(() => Effect.succeed({ commands: [] } as never));
  stack.defer(() => layoutCommandsSpy.mockRestore());

  const startPointAtom = Atom.make(
    AsyncResult.success({
      source: "workspace_head" as const,
      branch: "main",
      commitOid: "a".repeat(40),
      dirty: false,
      isDetached: false,
      defaultBranch: "main",
      deliveryCompareRef: "main",
      deliveryCompareOid: "a".repeat(40),
    }),
  );
  const startPointSpy = vi
    .spyOn(serverEnvironment, "discussionImplementationStartPoint")
    .mockImplementation(() => startPointAtom as never);
  stack.defer(() => startPointSpy.mockRestore());

  const startImplSpy = vi
    .spyOn(serverEnvironment.startDiscussionImplementation, "run")
    .mockImplementation(() =>
      Effect.succeed({
        threadId: implThreadFork,
        inheritanceMode: "native_fork" as const,
      }),
    );
  stack.defer(() => startImplSpy.mockRestore());

  const legacyStartTurnSpy = vi
    .spyOn(threadEnvironment.startTurn, "run")
    .mockImplementation(() => Effect.void as never);
  stack.defer(() => legacyStartTurnSpy.mockRestore());

  const updateDiscussionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "run")
    .mockImplementation(() => Effect.void);
  stack.defer(() => updateDiscussionSpy.mockRestore());

  const onClose = vi.fn();
  const dialogProviders: ReadonlyArray<ProviderInstanceEntry> = providers.map((entry) => {
    const providerModels: ReadonlyArray<ServerProviderModel> = (
      options.get(entry.instanceId) ?? []
    ).map((opt) => ({
      slug: opt.slug,
      name: opt.name,
      isCustom: false,
      capabilities: null,
    }));
    return {
      ...entry,
      models: providerModels,
      snapshot: { ...entry.snapshot, models: providerModels },
    };
  });
  const baseProps: ComponentProps<typeof DiscussionImplementDialog> = {
    environmentId,
    projectId,
    gitCwd: "/repo",
    baseRef: "a".repeat(40),
    runId,
    discussionInput: dialogInput,
    discussionTitle: "Member fork design",
    request: { turn: 0, preferredMember: 0 },
    steps: dialogSteps,
    threadsById: new Map(),
    members: dialogInput.participants,
    activeMemberIndices: [0, 1],
    selections: [
      { instanceId: agyInstanceId, model: "gemini-4-neon" },
      { instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
    providers: dialogProviders,
    visibleProviders: dialogProviders,
    options,
    pickerOptions: options,
    onClose,
  };

  // 1. Capable server: eligible member defaults ON, ineligible member disabled & unchecked, Other model disabled & unchecked.
  const screen = await render(
    <ToastProvider timeout={0}>
      <SharedTooltipProvider>
        <DiscussionImplementDialog key="capable-new" {...baseProps} />
      </SharedTooltipProvider>
    </ToastProvider>,
    { router: `/${environmentId}/host-thread?discussion=${runId}` },
  );
  try {
    const memoryCheckbox = page.getByRole("checkbox", {
      name: "Inherit Antigravity's discussion memory",
    });
    await expect.element(memoryCheckbox).toBeVisible();
    await expect.element(memoryCheckbox).toBeChecked();
    await expect.element(memoryCheckbox).toBeEnabled();
    await expect
      .element(
        page.getByText(
          /Carries Antigravity's public discussion context into a writable thread \(private chats excluded\)\./,
        ),
      )
      .toBeVisible();

    // Reverse state: user can uncheck it.
    await userEvent.click(memoryCheckbox);
    await expect.element(memoryCheckbox).not.toBeChecked();
    await expect
      .element(page.getByText(/Starts a fresh thread\. Public rounds remain readable via/))
      .toBeVisible();

    // Switching to ineligible member (Codex only replied privately) disables & unchecks the checkbox.
    await userEvent.click(page.getByRole("button", { name: "Codex" }));
    const codexCheckbox = page.getByRole("checkbox", {
      name: "Inherit Codex's discussion memory",
    });
    await expect.element(codexCheckbox).toBeDisabled();
    await expect.element(codexCheckbox).not.toBeChecked();
    await expect
      .element(
        page.getByText("Codex hasn't completed a public reply yet, so this will start fresh."),
      )
      .toBeVisible();

    // Switching to "Other model…" disables & unchecks the checkbox with generic label & helper text.
    await userEvent.click(page.getByRole("button", { name: "Other model…" }));
    await page.getByRole("option", { name: /Gemini 4 Neon/ }).click();
    await expect
      .element(page.getByRole("option", { name: /Gemini 4 Neon/ }))
      .not.toBeInTheDocument();
    const otherModelCheckbox = page.getByRole("checkbox", {
      name: "Inherit member's discussion memory",
    });
    await expect.element(otherModelCheckbox).toBeDisabled();
    await expect.element(otherModelCheckbox).not.toBeChecked();
    await expect
      .element(page.getByText("Only available when implementing with a discussion member."))
      .toBeVisible();

    // Switching back to Antigravity preserves the user's explicit unchecked override, then re-enabling works.
    await userEvent.click(page.getByRole("button", { name: "Antigravity" }));
    await expect.element(memoryCheckbox).toBeEnabled();
    await expect.element(memoryCheckbox).not.toBeChecked();
    await userEvent.click(memoryCheckbox);
    await expect.element(memoryCheckbox).toBeChecked();

    // Submit with worktree -> checks layout commands, calls startDiscussionImplementation, navigates with discussionRoom, silent on native_fork.
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await vi.waitFor(() => expect(startImplSpy).toHaveBeenCalledTimes(1));
    expect(layoutCommandsSpy).toHaveBeenCalledTimes(1);
    expect(legacyStartTurnSpy).not.toHaveBeenCalled();
    const firstCall = startImplSpy.mock.calls[0]![1];
    expect(firstCall.environmentId).toBe(environmentId);
    expect(firstCall.input.runId).toBe(runId);
    expect(firstCall.input.member).toBe(0);
    expect(firstCall.input.inheritMemberMemory).toBe(true);
    expect(firstCall.input.workspace).toBe("worktree");
    expect(firstCall.input.context).toMatchObject({
      version: 1,
      records: [expect.objectContaining({ kind: "discussion", runId })],
    });
    expect(firstCall.input.idempotencyKey.length).toBeGreaterThan(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.router?.state.location.pathname).toBe(`/${environmentId}/${implThreadFork}`);
    expect(screen.router?.state.location.search).toEqual({ discussionRoom: runId });
    await expect
      .element(page.getByText("Started fresh implementation thread"))
      .not.toBeInTheDocument();

    // 2. Fallback to "fresh" + linkError keeps dialog open with Retry (reusing full frozen payload
    // even if another device renames the discussion title or updates baseRef) and Open thread.
    startImplSpy
      .mockImplementationOnce(() =>
        Effect.succeed({
          threadId: implThreadFresh,
          inheritanceMode: "fresh" as const,
          fallbackReason: "Source discussion thread was unavailable.",
          linkError: "Could not write impl step.",
        }),
      )
      .mockImplementationOnce(() =>
        Effect.succeed({
          threadId: implThreadFresh,
          inheritanceMode: "fresh" as const,
        }),
      );
    await screen.rerender(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog key="capable-fallback" {...baseProps} />
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.element(page.getByText("Started fresh implementation thread")).toBeVisible();
    await expect
      .element(page.getByText("Implementation started, but could not link to discussion"))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open thread" })).toBeVisible();
    expect(onClose).toHaveBeenCalledTimes(1);
    const failedLinkCall = startImplSpy.mock.calls[1]![1];

    // Simulate another device renaming the discussion title and advancing baseRef before Retry.
    await screen.rerender(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            key="capable-fallback"
            {...baseProps}
            discussionTitle="Renamed from another device"
            baseRef={"b".repeat(40)}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();

    // Retrying replays the EXACT frozen request payload without relaunching or drifting fingerprint.
    await userEvent.click(page.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(startImplSpy).toHaveBeenCalledTimes(3));
    const retryLinkCall = startImplSpy.mock.calls[2]![1];
    expect(retryLinkCall.input).toEqual(failedLinkCall.input);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.router?.state.location.pathname).toBe(`/${environmentId}/${implThreadFresh}`);
    expect(screen.router?.state.location.search).toEqual({ discussionRoom: runId });

    // 2b. Explicitly editing a dialog field after linkError clears Retry readiness and submits a new key.
    startImplSpy
      .mockImplementationOnce(() =>
        Effect.succeed({
          threadId: implThreadFresh,
          inheritanceMode: "native_fork" as const,
          linkError: "Transient lock",
        }),
      )
      .mockImplementationOnce(() =>
        Effect.succeed({
          threadId: ThreadId.make("impl-after-edit"),
          inheritanceMode: "native_fork" as const,
        }),
      );
    await screen.rerender(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog key="capable-edit-after-link-error" {...baseProps} />
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
    const beforeEditCall = startImplSpy.mock.calls[3]![1];
    const briefInput = page.getByLabelText("Brief");
    await userEvent.fill(briefInput, "Updated instructions after link error");
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await vi.waitFor(() => expect(startImplSpy).toHaveBeenCalledTimes(5));
    const afterEditCall = startImplSpy.mock.calls[4]![1];
    expect(afterEditCall.input.idempotencyKey).not.toBe(beforeEditCall.input.idempotencyKey);
    expect(afterEditCall.input.text).toContain("Updated instructions after link error");
    expect(onClose).toHaveBeenCalledTimes(3);

    // 3. Continue mode hides memory inheritance checkbox and preserves inheritedFrom on linkImplementation.
    const continueSteps: ReadonlyArray<WorkflowStep> = [
      ...dialogSteps,
      {
        name: "impl-0",
        kind: "step",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: null,
        environmentId: null,
        result: {
          threadId: existingImplThread,
          turn: 0,
          label: "Antigravity",
          member: 0,
          inheritedFrom: { member: 0, mode: "native_fork" },
          linkedAt: "2026-06-01T10:02:00.000Z",
        },
        said: null,
        startedAt: "2026-06-01T10:02:00.000Z",
        endedAt: "2026-06-01T10:02:00.000Z",
      },
    ];
    await screen.rerender(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            key="capable-continue"
            {...baseProps}
            steps={continueSteps}
            threadsById={
              new Map([
                [
                  existingImplThread,
                  {
                    id: existingImplThread,
                    title: "Existing impl",
                    branch: "feat/existing",
                    worktreePath: "/repo-wt",
                    deletedAt: null,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    runtime: null,
                  },
                ],
              ])
            }
          />
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await expect.element(page.getByRole("button", { name: "Send revisions" })).toBeVisible();
    await expect
      .element(page.getByRole("checkbox", { name: /Inherit .* discussion memory/ }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Send revisions" }));
    await vi.waitFor(() => expect(updateDiscussionSpy).toHaveBeenCalledTimes(1));
    expect(updateDiscussionSpy.mock.calls[0]![1].input.action).toMatchObject({
      _tag: "linkImplementation",
      threadId: existingImplThread,
      member: 0,
      inheritedFrom: { member: 0, mode: "native_fork" },
    });

    // 4. Legacy server lacking discussionMemberFork hides toggle and falls back to threadEnvironment.startTurn.
    activePresentationAtom = legacyAtom;
    legacyStartTurnSpy.mockClear();
    await screen.rerender(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog key="legacy-new" {...baseProps} />
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await expect
      .element(page.getByRole("checkbox", { name: /Inherit .* discussion memory/ }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await vi.waitFor(() => expect(legacyStartTurnSpy).toHaveBeenCalledTimes(1));
  } finally {
    await screen[Symbol.asyncDispose]();
  }
});

it("renders DiscussionRoomSidebar inheritance badges, active implementation row state, and separate Open in all threads action", async () => {
  const implForkId = ThreadId.make("impl-fork-row");
  const implSummaryId = ThreadId.make("impl-summary-row");
  const onOpenImplementationThread = vi.fn();
  const onOpenImplementationInAllThreads = vi.fn();
  const onViewAudience = vi.fn();

  const implementations = [
    {
      link: {
        threadId: implSummaryId,
        turn: 0,
        label: "Codex impl",
        member: 1,
        inheritedFrom: { member: 1, mode: "portable_context" as const },
        linkedAt: "2026-06-01T10:02:00.000Z",
      },
      thread: {
        id: implSummaryId,
        title: "Codex impl",
        branch: "feat/codex",
        worktreePath: "/repo-wt-2",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
    {
      link: {
        threadId: implForkId,
        turn: 0,
        label: "Antigravity impl",
        member: 0,
        inheritedFrom: { member: 0, mode: "native_fork" as const },
        linkedAt: "2026-06-01T10:03:00.000Z",
      },
      thread: {
        id: implForkId,
        title: "Antigravity impl",
        branch: "feat/agy",
        worktreePath: "/repo-wt-1",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
  ];

  const registry = AtomRegistry.make();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <SidebarProvider defaultOpen={true}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            activeImplementationThreadId={implForkId}
            onViewAudience={onViewAudience}
            onBackToAllThreads={vi.fn()}
            implementations={implementations}
            onOpenImplementationThread={onOpenImplementationThread}
            onOpenImplementationInAllThreads={onOpenImplementationInAllThreads}
          />
        </SidebarProvider>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  // Badges appear for both native_fork ("Fork") and portable_context ("Summary").
  await expect.element(screen.getByText("Fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Summary", { exact: true })).toBeVisible();

  // Active implementation row has aria-current="true", while Main room does NOT.
  const mainRoomButton = screen.getByRole("button", { name: /^Main room/ });
  expect(mainRoomButton.element().getAttribute("aria-current")).toBeNull();
  const activeImplRow = screen.getByRole("button", { name: /^Antigravity impl/ });
  expect(activeImplRow.element().getAttribute("aria-current")).toBe("true");
  const otherImplRow = screen.getByRole("button", { name: /^Codex impl/ });
  expect(otherImplRow.element().getAttribute("aria-current")).toBeNull();

  // Clicking another implementation row calls onOpenImplementationThread.
  await userEvent.click(otherImplRow);
  expect(onOpenImplementationThread).toHaveBeenCalledExactlyOnceWith(implSummaryId);
  expect(onOpenImplementationInAllThreads).not.toHaveBeenCalled();

  // Clicking the external arrow button calls onOpenImplementationInAllThreads ("Open in all threads").
  await userEvent.click(
    screen.getByRole("button", { name: "Open Antigravity impl in all threads" }),
  );
  expect(onOpenImplementationInAllThreads).toHaveBeenCalledExactlyOnceWith(implForkId);
  expect(onOpenImplementationThread).toHaveBeenCalledTimes(1);
});

it("DiscussionRoomSidebar removes unavailable implementations directly and confirms unlink vs delete for live implementations", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const onUnlink = vi.fn();
  const onDelete = vi.fn();
  const liveId = ThreadId.make("impl-remove-live");
  const unavailableId = ThreadId.make("impl-remove-unavailable");

  const implementations = [
    {
      link: {
        threadId: unavailableId,
        turn: 1,
        label: "Stale impl",
        member: 0,
        linkedAt: "2026-06-01T10:00:00.000Z",
      },
      thread: null,
      status: "unavailable" as const,
      isLive: false,
      isRunning: false,
      isSettled: false,
      canContinue: false,
      canReview: false,
    },
    {
      link: {
        threadId: liveId,
        turn: 2,
        label: "Live impl",
        member: 1,
        linkedAt: "2026-06-01T10:01:00.000Z",
      },
      thread: {
        id: liveId,
        title: "Live impl",
        branch: "t3/live-impl",
        worktreePath: "/tmp/wt-live",
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
  ];

  const sessionStateAtom = Atom.make(
    AsyncResult.success({
      authenticated: true,
      sessionId: "sess-remove",
      scopes: [AuthOrchestrationOperateScope],
    } as never),
  );
  using _sessionSpy = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(sessionStateAtom);

  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId), true),
    ],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <SidebarProvider defaultOpen={true}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={implementations}
            onOpenImplementationThread={vi.fn()}
            onUnlinkImplementationThread={onUnlink}
            onDeleteImplementationThread={onDelete}
          />
        </SidebarProvider>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  // Unavailable implementation removes directly without confirmation dialog.
  await userEvent.click(screen.getByRole("button", { name: "Remove Stale impl" }));
  expect(onUnlink).toHaveBeenCalledTimes(1);
  expect(onUnlink.mock.calls[0]?.[0]?.link.threadId).toBe(unavailableId);
  expect(onDelete).not.toHaveBeenCalled();

  // Live implementation reveals remove button on hover and opens confirmation dialog
  // with both "Remove from list" and "Delete thread".
  await userEvent.hover(screen.getByRole("button", { name: /^Live impl/ }));
  await userEvent.click(screen.getByRole("button", { name: "Remove Live impl" }));
  await expect.element(page.getByRole("heading", { name: "Remove implementation" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Remove from list" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Delete thread" }));
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onDelete.mock.calls[0]?.[0]?.link.threadId).toBe(liveId);
});

it("updates DiscussionRoomSidebar badge from Fork to Summary when live fork transfer falls back to portable_context", async () => {
  const implForkFallbackId = ThreadId.make("impl-fork-fallback");
  const { environmentThreadDetails } = await import("../../state/threads");
  const fallbackProjectionAtom = Atom.make({
    projection: {
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: implForkFallbackId,
          status: "resolved_portable",
          resolution: { strategy: "portable_context" },
        },
      ],
    },
  } as never);
  using _quietThreadSpy = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockImplementation((ref) =>
      ref.threadId === implForkFallbackId
        ? (fallbackProjectionAtom as never)
        : (Atom.make(null) as never),
    );

  const registry = AtomRegistry.make();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <SidebarProvider defaultOpen={true}>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={null}
            baseRef={"a".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={[
              {
                link: {
                  threadId: implForkFallbackId,
                  turn: 0,
                  label: "Antigravity impl",
                  member: 0,
                  inheritedFrom: { member: 0, mode: "native_fork" },
                  linkedAt: "2026-06-01T10:03:00.000Z",
                },
                thread: {
                  id: implForkFallbackId,
                  title: "Antigravity impl",
                  branch: "feat/agy",
                  worktreePath: "/repo-wt-1",
                  deletedAt: null,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  runtime: null,
                },
                status: "ready",
                isLive: true,
                isRunning: false,
                isSettled: false,
                canContinue: true,
                canReview: true,
              },
            ]}
            onOpenImplementationThread={vi.fn()}
          />
        </SidebarProvider>
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByText("Summary", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Fork", { exact: true })).not.toBeInTheDocument();
});

it("renders DiscussionStageHandoffCard and ConfirmationBar with stale warning and actions", async () => {
  const implThreadId = ThreadId.make("impl-stage-ui-1");
  const reviewId = "stage-review:ui-test-1";
  const stageRecord: DiscussionStageReviewRecord = {
    reviewId,
    threadId: implThreadId,
    implementationRunId: RunId.make("impl-run-ui-1"),
    stage: "Phase 1",
    focus: "Check typography and layout",
    followUps: 2,
    discussionExecutionId: "exec-1",
    status: "awaiting_confirmation",
    reviewTurn: 1,
    snapshotOid: "f".repeat(40),
    stale: true,
    report: {
      stage: "Phase 1",
      status: "ready_for_review",
      completed: ["Implemented stage handoff card"],
      verification: ["vp run check passed"],
      deviations: ["Skipped V2 autonomous retries"],
      openQuestions: ["Is follow-up budget default 2 optimal?"],
    },
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:05:00.000Z",
  };

  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Plan Phase 1",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  const steps: WorkflowStep[] = [
    completedStep("reply-0-0-0", "t-agy-0", "Agreed."),
    completedStep("reply-0-0-1", "t-codex-0", "Agreed."),
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 2,
      autoSummarize: true,
      quotes: [],
      question: "Stage review for Phase 1",
      models,
      reviewTarget: {
        threadId: implThreadId,
        stageReviewId: reviewId,
        stage: "Phase 1",
        focus: "Check typography and layout",
        frozenTargetOid: "f".repeat(40),
        frozenBranch: "feat/stage-review",
        frozenDirty: false,
        screenshotImport: { submitted: 4, imported: 0 },
        report: stageRecord.report,
      },
    }),
    completedStep("reply-1-0-0", "t-agy-1", "Looks clean."),
    completedStep("reply-1-0-1", "t-codex-1", "Suggest one spacing polish."),
    completedStep("summary-1", "t-sum-1", {
      model: "gpt-5.4",
      headline: "Phase 1 review summary",
      conclusions: [{ text: "Core layout passes." }],
      disagreements: [],
      decisions: ["Polish button spacing."],
      markdown: "## Phase 1 Review\n- Polish button spacing.",
    }),
    completedStep(discussionStageReviewStep(0), null, stageRecord),
  ];

  const data: WorkflowRunDetail = {
    run: {
      runId: "run-stage-ui",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Stage review UI test",
      status: "waiting",
      detail: "message-2",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:05:00.000Z",
      endedAt: null,
    },
    discussion,
    references: [],
    questions: [],
    steps,
  };

  const timeline = discussionTimeline(discussion, steps);
  const sources = discussionSources(timeline, discussion.participants);
  const onEditRevisions = vi.fn();
  const onAccept = vi.fn();
  const onCancel = vi.fn();
  const onOpenImpl = vi.fn();
  const registry = AtomRegistry.make();

  function Harness() {
    const jumpToEnd = useRef<(() => void) | null>(null);
    return (
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider defaultOpen={true}>
            <DiscussionMessages
              environmentId={environmentId}
              data={data}
              jumpToEnd={jumpToEnd}
              timeline={timeline}
              viewTimeline={timeline}
              allTimeline={timeline}
              audience={null}
              onViewAudience={vi.fn()}
              sources={sources}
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
              onOpenImplementationThread={onOpenImpl}
              onEditStageRevisions={onEditRevisions}
              onAcceptStageReview={onAccept}
              onCancelStageReview={onCancel}
            />
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>
    );
  }

  await using screen = await render(<Harness />);
  await expect.element(screen.getByText("Implemented stage handoff card")).toBeVisible();
  await expect.element(screen.getByText("vp run check passed")).toBeVisible();
  await expect.element(screen.getByText("Skipped V2 autonomous retries")).toBeVisible();
  await expect
    .element(screen.getByText("Untrusted implementation report · Frozen snapshot"))
    .toBeVisible();
  await expect
    .element(screen.getByText(/New turns ran on the implementation thread after this snapshot/))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Edit & send revisions…" }));
  expect(onEditRevisions).toHaveBeenCalledTimes(1);
  expect(onEditRevisions.mock.calls[0]?.[0]?.reviewId).toBe(reviewId);
  expect(onEditRevisions.mock.calls[0]?.[1]).toContain("Polish button spacing");

  await expect.element(screen.getByText(/Screenshots submitted: 4 · Imported: 0/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Accept anyway" }));
  expect(onAccept).toHaveBeenCalledTimes(1);
  expect(onAccept.mock.calls[0]?.[0]?.reviewId).toBe(reviewId);

  await userEvent.click(screen.getByRole("button", { name: "End handoff" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onCancel.mock.calls[0]?.[0]?.reviewId).toBe(reviewId);
});

it("shows opt-in Auto-review controls in DiscussionImplementDialog and disables when another stage review is active", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const stageCapablePresentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: { _tag: "PrimaryConnectionTarget" as const, label: "Local" },
    },
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: providers.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: {
          discussionMemberFork: true,
          discussionStageReview: true,
        },
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  using _presentationSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockImplementation(() => stageCapablePresentationAtom);
  const permAtom = Atom.make(true);
  using _permSpy = vi
    .spyOn(serverEnvironment.startDiscussionImplementation, "permissionAtom")
    .mockImplementation(() => permAtom as never);

  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Plan Phase 1",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  // 1. Default OFF -> checking expands stage name, focus, and follow-up presets.
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={"a".repeat(40)}
            runId="run-dialog-stage"
            discussionInput={discussion}
            discussionTitle="Plan Phase 1"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            visibleProviders={providers}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-dialog-stage` },
    );

    const toggle = page.getByRole("checkbox", { name: "Auto-review in discussion when done" });
    await expect.element(toggle).toBeVisible();
    await expect.element(toggle).not.toBeChecked();
    await expect.element(page.getByLabelText("Stage name")).not.toBeInTheDocument();

    await userEvent.click(toggle);
    await expect.element(toggle).toBeChecked();
    await expect.element(page.getByLabelText("Stage name")).toBeVisible();
    await expect.element(page.getByLabelText("Review focus (optional)")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Single pass" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "2 rounds" }))
      .toHaveAttribute("aria-pressed", "true");

    // Switching to Current workspace reveals the clean-commit requirement hint.
    await userEvent.click(page.getByRole("button", { name: "Current workspace" }));
    await expect
      .element(page.getByText(/Current workspace requires a clean commit before auto-review/))
      .toBeVisible();
  }

  // 2. When another stage review is already armed, the opt-in toggle is disabled with clear explanation.
  {
    const armedStep = completedStep(discussionStageReviewStep(0), null, {
      reviewId: "stage-review:active-other",
      threadId: ThreadId.make("impl-other"),
      stage: "Phase 0",
      followUps: 2,
      status: "armed",
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={"a".repeat(40)}
            runId="run-dialog-stage-blocked"
            discussionInput={discussion}
            discussionTitle="Plan Phase 1"
            request={{ turn: 0 }}
            steps={[armedStep]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            visibleProviders={providers}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-dialog-stage-blocked` },
    );

    const toggle = page.getByRole("checkbox", { name: "Auto-review in discussion when done" });
    await expect.element(toggle).toBeDisabled();
    await expect
      .element(
        page.getByText("Another automatic stage review is already active in this discussion."),
      )
      .toBeVisible();
  }
});

it("DiscussionAutopilotStatusBar renders live status, evidence, delivery summary, and gates guest mutations", async () => {
  const baseImplementer = {
    member: 0,
    workspace: "worktree" as const,
    runtimeMode: "full-access" as const,
    inheritMemberMemory: true,
    followUps: 2 as const,
  };

  // 1. Running state: shows status, counters, pause rule, Pause + Emergency stop + Edit rule.
  {
    const onPause = vi.fn();
    const onStop = vi.fn();
    const onEditRule = vi.fn();
    const runningRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "running",
      phase: "implementing",
      implementer: baseImplementer,
      pauseAfterStagePass: true,
      pauseRule: "Pause before touching production DB migrations",
      activeThreadId: ThreadId.make("impl-auto-1"),
      stageCount: 2,
      revisionCount: 1,
      discussionRoundCount: 3,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:05:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={runningRecord}
        canMutate
        canStopActive
        mutating={false}
        onPause={onPause}
        onStop={onStop}
        onEditRule={onEditRule}
      />,
    );

    await expect.element(page.getByText("Autopilot · Implementing")).toBeVisible();
    await expect.element(page.getByText("Stage 2 · Rev 1")).toBeVisible();
    await expect.element(page.getByText(/Pause before starting the next stage/)).toBeVisible();
    await expect
      .element(page.getByText(/Pause before touching production DB migrations/))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Pause" }));
    expect(onPause).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Emergency stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Edit rule" }));
    expect(onEditRule).toHaveBeenCalledTimes(1);
  }

  // 2. Paused state with matched rule evidence: shows Resume + Stop + exact evidence.
  {
    const onResume = vi.fn();
    const onStop = vi.fn();
    const pausedRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "paused",
      phase: "implementing",
      implementer: baseImplementer,
      pauseRule: "Ask before editing auth middleware",
      pauseReason: "Custom pause rule matched during stage review.",
      pauseEvidence: "Diff modified apps/server/src/auth/middleware.ts",
      pauseTriggered: true,
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:08:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={pausedRecord}
        canMutate
        canStopActive
        mutating={false}
        onResume={onResume}
        onStop={onStop}
      />,
    );

    await expect.element(page.getByText("Autopilot · Paused")).toBeVisible();
    await expect.element(page.getByText("Rule matched")).toBeVisible();
    await expect
      .element(page.getByText(/Diff modified apps\/server\/src\/auth\/middleware\.ts/))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  }

  // 2b. Waiting-on-user state: renders prominent Open thread CTA + Pause + Emergency stop, and gates mutations for guests.
  {
    const onOpenThread = vi.fn();
    const onPause = vi.fn();
    const onStop = vi.fn();
    const waitingThreadId = ThreadId.make("impl-auto-wait-1");
    const waitingRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "waiting_on_user",
      phase: "implementing",
      implementer: baseImplementer,
      activeThreadId: waitingThreadId,
      pauseReason: "Tool approval requested on implementation thread.",
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:06:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={waitingRecord}
        canMutate
        canStopActive
        mutating={false}
        onOpenThread={onOpenThread}
        onPause={onPause}
        onStop={onStop}
      />,
    );

    await expect.element(page.getByText("Autopilot · Waiting on you")).toBeVisible();
    await expect.element(page.getByText("Waiting")).toBeVisible();
    await expect
      .element(page.getByText("Tool approval requested on implementation thread."))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Open thread" }));
    expect(onOpenThread).toHaveBeenCalledWith(waitingThreadId);
    await userEvent.click(page.getByRole("button", { name: "Pause" }));
    expect(onPause).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Emergency stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  }

  // 2c. P2-1 waiting_on_user in non-English locale: default localized copy when pauseReason is omitted, verbatim when set.
  {
    const waitingDefaultRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "waiting_on_user",
      phase: "implementing",
      implementer: baseImplementer,
      activeThreadId: ThreadId.make("impl-auto-wait-zh"),
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:06:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={waitingDefaultRecord}
        canMutate={false}
        canStopActive={false}
        mutating={false}
        onOpenThread={vi.fn()}
      />,
      { locale: "zh" },
    );

    await expect.element(page.getByText("自动驾驶 · 等待你处理")).toBeVisible();
    await expect.element(page.getByText("等待中")).toBeVisible();
    await expect.element(page.getByText("需要你的审批或回复后，自动驾驶才能继续。")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "打开会话" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "暂停" })).not.toBeInTheDocument();
  }

  {
    const waitingCustomRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "waiting_on_user",
      phase: "implementing",
      implementer: baseImplementer,
      pauseReason: "Custom pending approval reason",
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:06:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={waitingCustomRecord}
        canMutate={false}
        canStopActive={false}
        mutating={false}
      />,
      { locale: "zh" },
    );

    await expect.element(page.getByText("自动驾驶 · 等待你处理")).toBeVisible();
    await expect.element(page.getByText("Custom pending approval reason")).toBeVisible();
  }

  // 3. Delivered state + Guest read-only gating: shows deliverySummary, hides all mutation buttons for guests.
  {
    const deliveredRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:1",
      status: "delivered",
      phase: "implementing",
      implementer: baseImplementer,
      deliverySummary: "All 3 stages implemented and verified by independent final audit.",
      stageCount: 3,
      revisionCount: 2,
      discussionRoundCount: 2,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:30:00.000Z",
    };

    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        record={deliveredRecord}
        canMutate={false}
        canStopActive={false}
        mutating={false}
        onStart={vi.fn()}
      />,
    );

    await expect.element(page.getByText("Autopilot · Delivered")).toBeVisible();
    await expect
      .element(page.getByText("All 3 stages implemented and verified by independent final audit."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Autopilot…" })).not.toBeInTheDocument();
  }
});

it("DiscussionAutopilotDialog configures start options with approval-required warning and live pauseRule editing", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const autopilotPresentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: { _tag: "PrimaryConnectionTarget" as const, label: "Local" },
    },
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: providers.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: {
          discussionMemberFork: true,
          discussionAutopilot: true,
        },
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  using _presentationSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockImplementation(() => autopilotPresentationAtom);

  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Build autopilot P0",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  // 1. Start mode: shows worktree default, supervised approval warning, and blank pauseRule placeholder.
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionAutopilotDialog
            environmentId={environmentId}
            gitCwd="/repo"
            runId="run-autopilot-config"
            discussionInput={discussion}
            steps={[]}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            visibleProviders={providers}
            options={options}
            pickerOptions={options}
            autopilotRecord={null}
            initialRuntimeMode="approval-required"
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-autopilot-config` },
    );

    await expect.element(page.getByText("Start Discussion Autopilot")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "New worktree" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(
        page.getByText("In supervised mode, tool approvals will pause Autopilot and wait for you."),
      )
      .toBeVisible();
    await expect
      .element(page.getByPlaceholder("Optional: leave blank to run autonomously to completion"))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start Autopilot" })).toBeVisible();
  }

  // 2. Live Edit Rule mode on a paused autopilot: pre-fills pauseRule and Save & resume passes expectedAutopilotId + expectedPausedSeq.
  {
    const sessionStateAtom = Atom.make(
      AsyncResult.success({
        authenticated: true,
        sessionId: "sess-1",
        scopes: [AuthOrchestrationOperateScope, AuthFilesystemReadScope],
      } as never),
    );
    using _sessionSpy = vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(sessionStateAtom);
    using updateDiscussionSpy = vi
      .spyOn(serverEnvironment.updateDiscussion, "run")
      .mockImplementation(() => Effect.void);

    const pausedRecord: DiscussionAutopilotRecord = {
      autopilotId: "autopilot:live",
      status: "paused",
      phase: "discussing",
      implementer: {
        member: 1,
        workspace: "worktree",
        runtimeMode: "full-access",
        inheritMemberMemory: true,
        followUps: 2,
      },
      pauseRule: "Ask before deleting files",
      pauseAfterStagePass: true,
      stageCount: 0,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:02:00.000Z",
    };
    const pausedStep = completedStep(discussionAutopilotStep(4), null, pausedRecord);

    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionAutopilotDialog
            environmentId={environmentId}
            gitCwd="/repo"
            runId="run-autopilot-edit"
            discussionInput={discussion}
            steps={[pausedStep]}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            visibleProviders={providers}
            options={options}
            pickerOptions={options}
            autopilotRecord={pausedRecord}
            autopilotSeq={4}
            initialRuntimeMode="full-access"
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-autopilot-edit` },
    );

    await expect.element(page.getByText("Edit Autopilot pause rule")).toBeVisible();
    await expect
      .element(page.getByLabelText("Pause and ask me when…"))
      .toHaveValue("Ask before deleting files");
    await expect.element(page.getByRole("button", { name: "Update rule" })).toBeVisible();
    const pauseAfterStage = page.getByRole("checkbox", {
      name: "Pause before starting the next stage",
    });
    await expect.element(pauseAfterStage).toBeChecked();
    await userEvent.click(pauseAfterStage);
    await userEvent.click(page.getByRole("button", { name: "Save & resume" }));
    await expect.poll(() => updateDiscussionSpy.mock.calls.length).toBe(1);
    expect(updateDiscussionSpy.mock.calls[0]?.[1]?.input).toMatchObject({
      runId: "run-autopilot-edit",
      action: {
        _tag: "resumeAutopilot",
        pauseAfterStagePass: false,
        pauseRule: "Ask before deleting files",
        expectedAutopilotId: "autopilot:live",
        expectedPausedSeq: 4,
      },
    });
  }
});

it("localizes pre-send input-limit failures in Chinese and English and falls back to raw unknown errors", async () => {
  const models: ReadonlyArray<ModelSelection> = [
    { instanceId: agyInstanceId, model: "gemini-4-neon" },
    { instanceId: codexInstanceId, model: "gpt-5.4" },
  ];
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Audit large payload",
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

  const makeFailureFixture = (steps: WorkflowStep[]) => {
    const data: WorkflowRunDetail = {
      run: {
        runId: "run-presend-i18n",
        workflow: DISCUSSION_WORKFLOW,
        version: 1,
        title: "Pre-send localization",
        status: "waiting",
        detail: "message-1",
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
  };

  // 1. Structured failed_pre_send (missing reply step) + legacy English failed step detail in zh & en.
  const structuredSteps: WorkflowStep[] = [
    completedStep(discussionDeliveryStep(0), null, {
      turn: 0,
      members: {
        "0": {
          mode: "failed_pre_send",
          reasonCode: "input_limit_exceeded",
          maxInputChars: 120_000,
          actualChars: 145_000,
          limitChars: 100_000,
          reason:
            "Current turn and attachments exceed the 120,000-character input limit (145,000 / 100,000 available chars) and were not sent.",
        },
      },
    }),
    {
      ...completedStep("reply-0-0-1", "t-codex-0", null),
      status: "failed",
      detail:
        "Input exceeds the 120,000-character limit (140,000 chars after expansion) and was not sent.",
    },
  ];
  const structuredFixture = makeFailureFixture(structuredSteps);

  {
    await using screen = await render(renderView(structuredFixture, null), { locale: "zh" });
    await expect
      .element(
        screen.getByText(
          "当前消息及附件超出了 120,000 字符输入上限（145,000 / 可用 100,000 字符），因此未发送。",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("输入内容超出了 120,000 字符上限（共 140,000 字符），因此未发送。"))
      .toBeVisible();
  }

  {
    await using screen = await render(renderView(structuredFixture, null), { locale: "en" });
    await expect
      .element(
        screen.getByText(
          "Current turn and attachments exceed the 120,000-character input limit (145,000 / 100,000 available chars) and were not sent.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Input exceeds the 120,000-character limit (140,000 chars) and was not sent.",
        ),
      )
      .toBeVisible();
  }

  // 2. Unknown raw failure detail falls back verbatim in non-English locales.
  const unknownFixture = makeFailureFixture([
    completedStep("reply-0-0-0", "t-agy-0", "Antigravity succeeded"),
    {
      ...completedStep("reply-0-0-1", "t-codex-0", null),
      status: "failed",
      detail: "Upstream rate limit 429",
    },
  ]);

  {
    await using screen = await render(renderView(unknownFixture, null), { locale: "zh" });
    await expect.element(screen.getByText("Upstream rate limit 429")).toBeVisible();
  }

  // 3. P2-1 attachment count, total image bytes, zero-char budget, and catch-up input limit localize in zh & en.
  const attachmentAndHistoryFixture = makeFailureFixture([
    completedStep(discussionDeliveryStep(0), null, {
      turn: 0,
      members: {
        "0": {
          mode: "failed_pre_send",
          reasonCode: "attachment_limit_exceeded",
          attachmentCount: 12,
          maxAttachments: 8,
        },
        "1": {
          mode: "failed_pre_send",
          reasonCode: "input_limit_exceeded",
          limitChars: 0,
          maxInputChars: 120_000,
        },
      },
    }),
  ]);

  {
    await using screen = await render(renderView(attachmentAndHistoryFixture, null), {
      locale: "zh",
    });
    await expect
      .element(screen.getByText("附件数量过多（12 / 最多 8 个），因此未发送。"))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("附件已占满 120,000 字符输入上限，剩余可用字符数为 0，因此未发送。"),
      )
      .toBeVisible();
  }

  {
    await using screen = await render(renderView(attachmentAndHistoryFixture, null), {
      locale: "en",
    });
    await expect
      .element(screen.getByText("Too many attachments (12 / 8 max) and the message was not sent."))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Attachments leave no character budget within the 120,000-character input limit and the message was not sent.",
        ),
      )
      .toBeVisible();
  }
});

it("renders unified inline and standalone context chips in discussion user bubbles, preserves copy serialization, and includes interactive chip labels in Cite", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const threadCtxId = ComposerContextId.make("thread-ctx-1");
  const discCtxId = ComposerContextId.make("disc-ctx-1");
  const reviewCtxId = ComposerContextId.make("review-ctx-1");
  const terminalCtxId = ComposerContextId.make("term-ctx-1");
  const standaloneTermCtxId = ComposerContextId.make("term-ctx-2");
  const mentionCtxId = ComposerContextId.make("mention-ctx-1");
  const turn1MentionCtxId = ComposerContextId.make("mention-ctx-2");
  const missingCtxId = ComposerContextId.make("missing-ctx-1");
  const sharedSourceTermCtxId = ComposerContextId.make("shared-term-ctx-1");
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: `Review [foo.ts L1](t3-context://v1/review-comment/${reviewCtxId}) and [Terminal 1:1-3](t3-context://v1/terminal/${terminalCtxId}) with [API Fix](t3-context://v1/thread/${threadCtxId}), [Prior Design](t3-context://v1/discussion/${discCtxId}), and [Stale Ref](t3-context://v1/thread/${missingCtxId}) again.`,
    mode: "chat",
    chat: {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      materials: {
        attachments: [],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "review-comment",
              contextId: reviewCtxId,
              label: "foo.ts L1",
              sectionId: "working-tree",
              sectionTitle: "File comment",
              filePath: "src/foo.ts",
              startIndex: 0,
              endIndex: 0,
              rangeLabel: "L1",
              text: "Check null handling",
              diff: "+if (!value) return;",
            },
            {
              version: 1,
              kind: "terminal",
              contextId: terminalCtxId,
              label: "Terminal 1:1-3",
              terminalId: "term-1",
              terminalLabel: "Terminal 1",
              lineStart: 1,
              lineEnd: 3,
              text: "pnpm test failed",
            },
            {
              version: 1,
              kind: "thread",
              contextId: threadCtxId,
              label: "API Fix",
              environmentId,
              threadId: ThreadId.make("t-ref"),
              title: "API Fix",
            },
            {
              version: 1,
              kind: "discussion",
              contextId: discCtxId,
              label: "Prior Design",
              environmentId,
              runId: "run-ref",
              title: "Prior Design",
            },
            {
              version: 1,
              kind: "terminal",
              contextId: standaloneTermCtxId,
              label: "Terminal 2:5-8",
              terminalId: "term-2",
              terminalLabel: "Terminal 2",
              lineStart: 5,
              lineEnd: 8,
              text: "lint error on line 5",
            },
            {
              version: 1,
              kind: "mention",
              contextId: mentionCtxId,
              label: "src/app.ts",
              path: "src/app.ts",
            },
          ],
        },
      },
    },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const data: WorkflowRunDetail = {
    run: {
      runId: "run-chips",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Unified context chips test",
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
    steps: [
      completedStep(
        "reply-0-0-0",
        "t-agy-0",
        `${"Quoted reply preview line ".repeat(3).trim()}\nSECRET_QUOTED_REPLY_BODY`,
      ),
      completedStep("message-1", null, {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        shares: ["message-0"],
        quotes: ["reply-0-0-0"],
        question: `First line\n   second line [src/next.ts](t3-context://v1/mention/${turn1MentionCtxId})\nthird line`,
        models: [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }],
        materials: {
          attachments: [],
          context: {
            version: 1,
            records: [
              {
                version: 1,
                kind: "mention",
                contextId: turn1MentionCtxId,
                label: "src/next.ts",
                path: "src/next.ts",
              },
            ],
          },
        },
      }),
      completedStep("reply-1-0-0", "t-agy-1", "Done"),
    ],
    references: [],
    questions: [],
    discussion,
  };
  const allTimeline = discussionTimeline(discussion, data.steps);
  const rawSources = discussionSources(allTimeline, discussion.participants);
  // Attach a nested terminal context record on the shared source to verify collapsed <details> never leaks it.
  const sources = rawSources.map((source) =>
    source.id === "message-0"
      ? {
          ...source,
          text: `${"Shared turn summary preview ".repeat(3).trim()}\nSECRET_SHARED_BODY_LINE`,
          context: [
            {
              version: 1 as const,
              kind: "terminal" as const,
              contextId: sharedSourceTermCtxId,
              label: "Nested terminal",
              terminalId: "term-shared",
              terminalLabel: "Shared Terminal",
              lineStart: 1,
              lineEnd: 2,
              text: "SECRET_NESTED_TERMINAL_OUTPUT",
            },
          ],
        }
      : source,
  );
  const onCiteSelection = vi.fn();

  await using screen = await render(
    renderView({ data, allTimeline, sources }, null, { onCiteSelection }),
    { locale: "en" },
  );

  await expect.element(screen.getByText("foo.ts L1")).toBeVisible();
  await expect.element(screen.getByText("API Fix")).toBeVisible();
  await expect.element(screen.getByText("Prior Design")).toBeVisible();
  await expect.element(screen.getByText("src/app.ts")).toBeVisible();
  const quoteSource = screen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="message-0"]',
  )!;
  const turn1QuoteSource = screen.container.querySelector<HTMLElement>(
    '[data-discussion-quote-source="message-1"]',
  )!;
  expect(quoteSource).not.toBeNull();
  expect(turn1QuoteSource).not.toBeNull();
  // Inline references render inside the prompt sentence without duplicating into the standalone chip row.
  expect(quoteSource.querySelectorAll("[data-markdown-copy]").length).toBe(5);
  const bubble0 = quoteSource.closest<HTMLElement>("[data-timeline-row-id]")!;
  const bubble1 = turn1QuoteSource.closest<HTMLElement>("[data-timeline-row-id]")!;
  expect(bubble0.querySelectorAll("[data-markdown-copy]").length).toBe(7);
  expect(screen.container.textContent).not.toContain('"contextId"');
  expect(screen.container.textContent).not.toContain('"terminalLabel"');

  const dispatchCopy = (target: Node) => {
    const clipboardData = new DataTransfer();
    const event = new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    });
    target.dispatchEvent(event);
    return { event, clipboardData };
  };

  const dragAcross = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    window.getSelection()?.removeAllRanges();
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: from.x,
      y: from.y,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: from.x,
      y: from.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: to.x,
      y: to.y,
      button: "left",
      buttons: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: to.x,
      y: to.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  };

  const visibleHtmlText = (html: string) => {
    const parsed = document.createElement("div");
    parsed.innerHTML = html;
    return parsed.textContent?.replace(/\s+/g, " ").trim() ?? "";
  };

  // 1. Copying the sentence with inline review-comment/terminal/thread/discussion chips PLUS an
  // unresolved chip preserves valid markdown tokens/records, degrades the unresolved chip to plain
  // text (no orphan token), AND preserves visible button chip labels in text/html.
  selectElementRange(quoteSource);
  const inlineCopy = dispatchCopy(quoteSource);
  expect(inlineCopy.event.defaultPrevented).toBe(true);
  const inlinePlain = inlineCopy.clipboardData.getData("text/plain");
  expect(inlinePlain).toContain(`[foo.ts L1](t3-context://v1/review-comment/${reviewCtxId})`);
  expect(inlinePlain).toContain(`[Terminal 1:1-3](t3-context://v1/terminal/${terminalCtxId})`);
  expect(inlinePlain).toContain("and Stale Ref again.");
  expect(inlinePlain).not.toContain(missingCtxId);
  const inlineHtml = inlineCopy.clipboardData.getData("text/html");
  expect(visibleHtmlText(inlineHtml)).toBe(
    "Review foo.ts L1 and Terminal 1 lines 1-3 with API Fix, Prior Design, and Stale Ref again.",
  );
  const inlineFragment = decodeComposerContextFragment(
    inlineCopy.clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME),
  );
  expect(inlineFragment?.records.map((record) => record.contextId)).toEqual([
    reviewCtxId,
    terminalCtxId,
    threadCtxId,
    discCtxId,
  ]);
  const inlineHtmlFragment = decodeComposerContextClipboardHtml(inlineHtml);
  expect(inlineHtmlFragment?.records.map((record) => record.contextId)).toEqual([
    reviewCtxId,
    terminalCtxId,
    threadCtxId,
    discCtxId,
  ]);
  const repasted = readPastedComposerClipboard(inlineCopy.clipboardData);
  expect(repasted.text).not.toContain(missingCtxId);
  expect(repasted.context?.records.map((record) => record.contextId)).toEqual([
    reviewCtxId,
    terminalCtxId,
    threadCtxId,
    discCtxId,
  ]);

  // 2. Copying the standalone chips exports their tokens separated by space, visible HTML, and their records only.
  const standaloneRow = bubble0.querySelector<HTMLElement>(".mb-2.flex.flex-wrap.gap-1\\.5")!;
  expect(standaloneRow).not.toBeNull();
  selectElementRange(standaloneRow);
  const standaloneCopy = dispatchCopy(standaloneRow);
  expect(standaloneCopy.event.defaultPrevented).toBe(true);
  expect(standaloneCopy.clipboardData.getData("text/plain")).toBe(
    `[Terminal 2:5-8](t3-context://v1/terminal/${standaloneTermCtxId}) [src/app.ts](t3-context://v1/mention/${mentionCtxId})`,
  );
  expect(visibleHtmlText(standaloneCopy.clipboardData.getData("text/html"))).toBe(
    "Terminal 2 lines 5-8 src/app.ts",
  );
  expect(
    decodeComposerContextFragment(
      standaloneCopy.clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME),
    )?.records.map((record) => record.contextId),
  ).toEqual([standaloneTermCtxId, mentionCtxId]);

  // 3. Real Chromium mouse drag across an interactive <button> terminal chip creates a selection
  // without opening its popover, copies full markdown/HTML/fragment, AND preserving that selection
  // still allows keyboard activation (Enter/Space) and first-click popover open.
  const terminalLabel = [
    ...standaloneRow.querySelectorAll<HTMLElement>('[data-slot="context-chip-label"]'),
  ].find((el) => el.textContent === "Terminal 2 lines 5-8")!;
  const terminalButton = terminalLabel.closest<HTMLButtonElement>("button[data-context-chip]")!;
  expect(terminalButton).not.toBeNull();
  const dragTerminalChip = async () => {
    const labelRect = terminalLabel.getBoundingClientRect();
    const y = labelRect.top + labelRect.height / 2;
    await dragAcross({ x: labelRect.left + 1, y }, { x: labelRect.right - 1, y });
  };
  await dragTerminalChip();
  expect(window.getSelection()?.toString().trim()).toBe("Terminal 2 lines 5-8");
  expect(document.body.textContent).not.toContain("lint error on line 5");
  const draggedTerminalCopy = dispatchCopy(terminalLabel);
  expect(draggedTerminalCopy.event.defaultPrevented).toBe(true);
  expect(draggedTerminalCopy.clipboardData.getData("text/plain")).toBe(
    `[Terminal 2:5-8](t3-context://v1/terminal/${standaloneTermCtxId})`,
  );
  expect(visibleHtmlText(draggedTerminalCopy.clipboardData.getData("text/html"))).toBe(
    "Terminal 2 lines 5-8",
  );
  expect(
    decodeComposerContextFragment(
      draggedTerminalCopy.clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME),
    )?.records.map((record) => record.contextId),
  ).toEqual([standaloneTermCtxId]);

  // Keeping the selection active: Enter, Space, and a single ordinary click all open the popover.
  terminalButton.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("lint error on line 5")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("lint error on line 5")).not.toBeInTheDocument();

  await dragTerminalChip();
  expect(window.getSelection()?.toString().trim()).toBe("Terminal 2 lines 5-8");
  terminalButton.focus();
  await userEvent.keyboard(" ");
  await expect.element(page.getByText("lint error on line 5")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("lint error on line 5")).not.toBeInTheDocument();

  await dragTerminalChip();
  expect(window.getSelection()?.toString().trim()).toBe("Terminal 2 lines 5-8");
  // Single ordinary click WITHOUT clearing selection opens on the first click.
  await userEvent.click(terminalButton);
  await expect.element(page.getByText("lint error on line 5")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("lint error on line 5")).not.toBeInTheDocument();

  // 3b. Real Chromium mouse drag across thread and discussion <a> link chips selects text
  // without triggering link click navigation.
  const apiFixLabel = [
    ...quoteSource.querySelectorAll<HTMLElement>('[data-slot="context-chip-label"]'),
  ].find((el) => el.textContent === "API Fix")!;
  const priorDesignLabel = [
    ...quoteSource.querySelectorAll<HTMLElement>('[data-slot="context-chip-label"]'),
  ].find((el) => el.textContent === "Prior Design")!;
  for (const linkLabel of [apiFixLabel, priorDesignLabel]) {
    const anchor = linkLabel.closest<HTMLAnchorElement>("a[data-context-chip]")!;
    expect(anchor).not.toBeNull();
    const clickSpy = vi.fn((event: MouseEvent) => event.preventDefault());
    anchor.addEventListener("click", clickSpy);
    const rect = linkLabel.getBoundingClientRect();
    const y = rect.top + rect.height / 2;
    await dragAcross({ x: rect.left + 1, y }, { x: rect.right - 1, y });
    expect(window.getSelection()?.toString().trim()).toBe(linkLabel.textContent);
    expect(clickSpy).not.toHaveBeenCalled();
    // Ordinary click while selection remains active still fires the link normally.
    await userEvent.click(anchor);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    anchor.removeEventListener("click", clickSpy);
  }

  // 4. Partial chip selections never leak full tokens/records (neither half-chip nor ending at offset 0).
  const reviewLabel = [
    ...quoteSource.querySelectorAll<HTMLElement>('[data-slot="context-chip-label"]'),
  ].find((el) => el.textContent === "foo.ts L1")!;
  const terminal1Label = [
    ...quoteSource.querySelectorAll<HTMLElement>('[data-slot="context-chip-label"]'),
  ].find((el) => el.textContent === "Terminal 1 lines 1-3")!;

  const partialOnlyRange = document.createRange();
  partialOnlyRange.setStart(apiFixLabel.firstChild!, 0);
  partialOnlyRange.setEnd(apiFixLabel.firstChild!, "API".length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(partialOnlyRange);
  expect(dispatchCopy(quoteSource).event.defaultPrevented).toBe(false);

  const offsetZeroRange = document.createRange();
  offsetZeroRange.setStart(quoteSource.firstChild!, 0);
  offsetZeroRange.setEnd(reviewLabel.firstChild!, 0);
  selection.removeAllRanges();
  selection.addRange(offsetZeroRange);
  expect(dispatchCopy(quoteSource).event.defaultPrevented).toBe(false);

  // One full chip (foo.ts L1) + partial second chip ("Terminal") exports only the full chip's token/record.
  const mixedPartialRange = document.createRange();
  mixedPartialRange.setStart(quoteSource.firstChild!, 0);
  mixedPartialRange.setEnd(terminal1Label.firstChild!, "Terminal".length);
  selection.removeAllRanges();
  selection.addRange(mixedPartialRange);
  const mixedCopy = dispatchCopy(quoteSource);
  expect(mixedCopy.event.defaultPrevented).toBe(true);
  expect(mixedCopy.clipboardData.getData("text/plain")).toBe(
    `Review [foo.ts L1](t3-context://v1/review-comment/${reviewCtxId}) and Terminal`,
  );
  expect(visibleHtmlText(mixedCopy.clipboardData.getData("text/html"))).toBe(
    "Review foo.ts L1 and Terminal",
  );
  expect(
    decodeComposerContextFragment(
      mixedCopy.clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME),
    )?.records.map((record) => record.contextId),
  ).toEqual([reviewCtxId]);

  // 5. Cross-bubble selection does not hijack copy or export incomplete fragments.
  const crossBubbleRange = document.createRange();
  crossBubbleRange.setStart(quoteSource.firstChild!, 0);
  crossBubbleRange.setEnd(turn1QuoteSource, turn1QuoteSource.childNodes.length);
  selection.removeAllRanges();
  selection.addRange(crossBubbleRange);
  expect(dispatchCopy(bubble0).event.defaultPrevented).toBe(false);

  // 6. Copying across collapsed <details> (shares + legacy quotes) keeps summaries and omits collapsed bodies,
  // and multiline body HTML preserves line breaks and indentation when rendered into a rich-text target.
  const collapsedSummary = bubble1.querySelector<HTMLElement>("details > summary")!;
  expect(collapsedSummary).not.toBeNull();
  const collapsedRange = document.createRange();
  collapsedRange.setStart(collapsedSummary, 0);
  collapsedRange.setEnd(turn1QuoteSource, turn1QuoteSource.childNodes.length);
  selection.removeAllRanges();
  selection.addRange(collapsedRange);
  const collapsedCopy = dispatchCopy(bubble1);
  expect(collapsedCopy.event.defaultPrevented).toBe(true);
  const collapsedPlain = collapsedCopy.clipboardData.getData("text/plain");
  const collapsedHtml = collapsedCopy.clipboardData.getData("text/html");
  expect(collapsedPlain).toContain("Shared turn summary");
  expect(collapsedPlain).toContain(
    `First line\n   second line [src/next.ts](t3-context://v1/mention/${turn1MentionCtxId})\nthird line`,
  );
  expect(collapsedPlain).not.toContain("SECRET_SHARED_BODY_LINE");
  expect(collapsedPlain).not.toContain("SECRET_NESTED_TERMINAL_OUTPUT");
  expect(collapsedPlain).not.toContain("SECRET_QUOTED_REPLY_BODY");
  expect(collapsedHtml).not.toContain("SECRET_SHARED_BODY_LINE");
  expect(collapsedHtml).not.toContain("SECRET_NESTED_TERMINAL_OUTPUT");
  expect(collapsedHtml).not.toContain("SECRET_QUOTED_REPLY_BODY");

  // Render the multiline HTML payload into a real visible container and verify line breaks & indentation.
  selectElementRange(turn1QuoteSource);
  const multilineCopy = dispatchCopy(turn1QuoteSource);
  expect(multilineCopy.event.defaultPrevented).toBe(true);
  const richHost = document.createElement("div");
  richHost.innerHTML = multilineCopy.clipboardData.getData("text/html");
  document.body.append(richHost);
  stack.defer(() => richHost.remove());
  expect(richHost.innerText.trimEnd()).toBe("First line\n   second line src/next.ts\nthird line");

  // Expanding the outer share <details> while keeping the nested terminal <details> closed
  // includes the visible share body but still omits the collapsed nested terminal output.
  const shareDetails = collapsedSummary.closest<HTMLDetailsElement>("details")!;
  shareDetails.open = true;
  const nestedRange = document.createRange();
  nestedRange.setStart(collapsedSummary, 0);
  nestedRange.setEnd(turn1QuoteSource, turn1QuoteSource.childNodes.length);
  selection.removeAllRanges();
  selection.addRange(nestedRange);
  const nestedCopy = dispatchCopy(bubble1);
  expect(nestedCopy.event.defaultPrevented).toBe(true);
  expect(nestedCopy.clipboardData.getData("text/plain")).toContain("SECRET_SHARED_BODY_LINE");
  expect(nestedCopy.clipboardData.getData("text/plain")).toContain("Nested terminal");
  expect(nestedCopy.clipboardData.getData("text/plain")).not.toContain(
    "SECRET_NESTED_TERMINAL_OUTPUT",
  );
  expect(nestedCopy.clipboardData.getData("text/html")).not.toContain(
    "SECRET_NESTED_TERMINAL_OUTPUT",
  );
  shareDetails.open = false;

  // 7. Copying plain text without any chip leaves native copy untouched.
  const firstTextNode = quoteSource.firstChild!;
  const plainRange = document.createRange();
  plainRange.setStart(firstTextNode, 0);
  plainRange.setEnd(firstTextNode, "Review".length);
  selection.removeAllRanges();
  selection.addRange(plainRange);
  const plainCopy = dispatchCopy(quoteSource);
  expect(plainCopy.event.defaultPrevented).toBe(false);

  // 8. Real Chromium mouse drag starting ON an interactive <button> chip (terminal) and extending
  // into prose triggers the floating Cite toolbar and preserves visible chip labels.
  const terminal1Rect = terminal1Label.getBoundingClientRect();
  const apiFixRect = apiFixLabel.getBoundingClientRect();
  await dragAcross(
    { x: terminal1Rect.left + 1, y: terminal1Rect.top + terminal1Rect.height / 2 },
    { x: apiFixRect.left - 2, y: apiFixRect.top + apiFixRect.height / 2 },
  );
  const dragToolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(dragToolbar).toBeVisible();
  await dragToolbar.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCiteSelection).toHaveBeenCalledTimes(1);
  expect(onCiteSelection.mock.calls[0]![0]).toEqual([
    expect.objectContaining({
      text: expect.stringContaining("Terminal 1 lines 1-3 with"),
    }),
  ]);

  // 9. Citing the full sentence across interactive button chips preserves every visible chip label.
  selectElementRange(quoteSource);
  const toolbar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect.element(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCiteSelection).toHaveBeenCalledTimes(2);
  expect(onCiteSelection.mock.calls[1]![0]).toEqual([
    expect.objectContaining({
      text: "Review foo.ts L1 and Terminal 1 lines 1-3 with API Fix, Prior Design, and Stale Ref again.",
    }),
  ]);
});

it("DiscussionRoomSidebar queries implementation Git status on demand only when visible/expanded, renders truthful badges, and collapses verified merged rows", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const rootThreadId = ThreadId.make("impl-root-row");
  const activeAutoThreadId = ThreadId.make("impl-auto-ahead");
  const unknownThreadId = ThreadId.make("impl-unknown-status");
  const mergedThreadId = ThreadId.make("impl-verified-merged");

  const implementations = [
    {
      link: {
        threadId: rootThreadId,
        turn: 0,
        label: "Root impl",
        member: 0,
        linkedAt: "2026-06-01T10:00:00.000Z",
      },
      thread: {
        id: rootThreadId,
        title: "Root impl",
        branch: null,
        worktreePath: null,
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
    {
      link: {
        threadId: mergedThreadId,
        turn: 1,
        label: "Merged impl",
        member: 1,
        linkedAt: "2026-06-01T10:01:00.000Z",
      },
      thread: {
        id: mergedThreadId,
        title: "Merged impl",
        branch: "feat/merged",
        worktreePath: "/repo-wt-merged",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
    {
      link: {
        threadId: unknownThreadId,
        turn: 2,
        label: "Unknown impl",
        member: 0,
        linkedAt: "2026-06-01T10:02:00.000Z",
      },
      thread: {
        id: unknownThreadId,
        title: "Unknown impl",
        branch: "feat/unknown",
        worktreePath: "/repo-wt-unknown",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
    {
      link: {
        threadId: activeAutoThreadId,
        turn: 3,
        label: "Autopilot impl",
        member: 0,
        linkedAt: "2026-06-01T10:03:00.000Z",
      },
      thread: {
        id: activeAutoThreadId,
        title: "Autopilot impl",
        branch: "feat/autopilot",
        worktreePath: "/repo-wt-auto",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
    },
  ];

  const statusItems: ReadonlyArray<VcsImplementationStatusItem> = [
    {
      id: activeAutoThreadId,
      worktreePresent: true,
      branch: "feat/autopilot",
      sourceOid: "1".repeat(40),
      dirty: true,
      compareTarget: { refName: "main", oid: "0".repeat(40), source: "default_branch" },
      mergeState: "not_in_target_history",
      confidence: "ancestry_only",
      aheadCount: 2,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo",
      targetBranch: "main",
      targetBranchOid: "0".repeat(40),
      targetDirty: false,
    },
    {
      id: unknownThreadId,
      worktreePresent: true,
      branch: "feat/unknown",
      sourceOid: null,
      dirty: null,
      compareTarget: null,
      mergeState: "unknown",
      confidence: "unknown",
      aheadCount: null,
      behindCount: null,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo",
      targetBranch: "main",
      targetBranchOid: "0".repeat(40),
      targetDirty: false,
    },
    {
      id: mergedThreadId,
      worktreePresent: true,
      branch: "feat/merged",
      sourceOid: "2".repeat(40),
      dirty: false,
      compareTarget: { refName: "main", oid: "2".repeat(40), source: "default_branch" },
      mergeState: "included_in_target",
      confidence: "verified_ancestry",
      aheadCount: 0,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo",
      targetBranch: "main",
      targetBranchOid: "2".repeat(40),
      targetDirty: false,
    },
  ];

  const statusAtom = Atom.make(AsyncResult.success({ items: statusItems }));
  using implStatusesSpy = vi
    .spyOn(vcsEnvironment, "implementationStatuses")
    .mockImplementation(() => statusAtom as never);

  const activeAutopilotStep = completedStep(discussionAutopilotStep(0), null, {
    autopilotId: "autopilot:sidebar-test",
    status: "running",
    phase: "implementing",
    implementer: {
      member: 0,
      workspace: "worktree",
      runtimeMode: "full-access",
      inheritMemberMemory: true,
      followUps: 2,
    },
    activeThreadId: activeAutoThreadId,
    stageCount: 1,
    revisionCount: 0,
    discussionRoundCount: 1,
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:03:00.000Z",
  } satisfies DiscussionAutopilotRecord);

  const registry = AtomRegistry.make();

  // 1. Hidden sidebar does NOT query implementationStatuses at all.
  {
    await using _hiddenScreen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd="/repo"
            baseRef={"a".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            steps={[activeAutopilotStep]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            visible={false}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={implementations}
            onOpenImplementationThread={vi.fn()}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );
    expect(implStatusesSpy).not.toHaveBeenCalled();
  }

  // 2. Visible sidebar queries ONLY worktree rows (excluding root row), renders badges, and collapses verified merged rows.
  {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd="/repo"
            baseRef={"a".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            steps={[activeAutopilotStep]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            visible={true}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={implementations}
            onOpenImplementationThread={vi.fn()}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    expect(implStatusesSpy).toHaveBeenCalled();
    const queriedItems = implStatusesSpy.mock.calls[0]?.[0]?.input.items ?? [];
    expect(queriedItems.map((entry) => entry.id)).toEqual([
      activeAutoThreadId,
      unknownThreadId,
      mergedThreadId,
    ]);
    expect(queriedItems.some((entry) => entry.id === rootThreadId)).toBe(false);

    // Active worktree badges: Autopilot, +2 ahead, Uncommitted; unknown shows Status unavailable (never Merged).
    await expect.element(screen.getByText("Autopilot", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("+2 ahead", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Uncommitted", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Status unavailable", { exact: true })).toBeVisible();

    // Verified merged row is collapsed under "Merged" subsection by default.
    await expect.element(screen.getByText("Merged impl")).not.toBeInTheDocument();
    const mergedSectionToggle = screen.getByRole("button", { name: /^Merged/ });
    await expect.element(mergedSectionToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(mergedSectionToggle);
    await expect.element(screen.getByText("Merged impl")).toBeVisible();
    await expect.element(screen.getByText("In main", { exact: true })).toBeVisible();

    // Collapsing Implementation section stops querying implementationStatuses.
    const callsBeforeCollapse = implStatusesSpy.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: /^Implementation/ }));
    await expect.element(screen.getByText("Autopilot impl")).not.toBeInTheDocument();
    expect(implStatusesSpy.mock.calls.length).toBe(callsBeforeCollapse);
  }

  // 3. Collapsed desktop SidebarProvider (defaultOpen={false}) hides visibility via useSidebarVisibility and never queries.
  {
    implStatusesSpy.mockClear();
    function SidebarHostVisibilityProbe() {
      const visible = useSidebarVisibility();
      return (
        <DiscussionRoomSidebar
          environmentId={environmentId}
          gitCwd="/repo"
          baseRef={"a".repeat(40)}
          workspace={null}
          members={[
            { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
            { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
          ]}
          selections={[
            { instanceId: agyInstanceId, model: "gemini-4-neon" },
            { instanceId: codexInstanceId, model: "gpt-5.4" },
          ]}
          providers={providers}
          options={options}
          timeline={[]}
          runActive={true}
          isStarted={true}
          canEditModels={false}
          audience={null}
          visible={visible}
          onViewAudience={vi.fn()}
          onBackToAllThreads={vi.fn()}
          implementations={implementations}
          onOpenImplementationThread={vi.fn()}
        />
      );
    }
    await using _collapsedDesktopScreen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider defaultOpen={false}>
          <SharedTooltipProvider>
            <SidebarHostVisibilityProbe />
          </SharedTooltipProvider>
        </SidebarProvider>
      </RegistryContext.Provider>,
    );
    expect(implStatusesSpy).not.toHaveBeenCalled();
  }

  // 4. More than 20 worktree rows: once 20 collapsed Merged rows are discovered, they are excluded from
  // subsequent batches so row #21 and #22 are queried and never starved.
  {
    const manyImplementations = Array.from({ length: 22 }, (_, idx) => {
      const id = ThreadId.make(`impl-many-${idx + 1}`);
      return {
        link: {
          threadId: id,
          turn: 0,
          label: `Impl ${idx + 1}`,
          member: 0,
          linkedAt: `2026-06-01T10:${String(idx).padStart(2, "0")}:00.000Z`,
        },
        thread: {
          id,
          title: `Impl ${idx + 1}`,
          branch: `feat/many-${idx + 1}`,
          worktreePath: `/repo-wt-many-${idx + 1}`,
          deletedAt: null,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          runtime: null,
        },
        status: "ready" as const,
        isLive: true,
        isRunning: false,
        isSettled: false,
        canContinue: true,
        canReview: true,
      };
    });
    const statusById = new Map<string, VcsImplementationStatusItem>(
      manyImplementations.map((entry, idx) => {
        // orderedImplementations is reversed (22 down to 1), so indices 2..21 (Impl 3..22) are
        // the first 20 rows (all verified merged), while Impl 1 & 2 are rows #21 and #22 (ahead).
        const isMerged = idx >= 2;
        return [
          entry.link.threadId,
          {
            id: entry.link.threadId,
            worktreePresent: true,
            branch: entry.thread.branch,
            sourceOid: isMerged ? "2".repeat(40) : "4".repeat(40),
            dirty: false,
            compareTarget: { refName: "main", oid: "2".repeat(40), source: "default_branch" },
            mergeState: isMerged ? "included_in_target" : "not_in_target_history",
            confidence: isMerged ? "verified_ancestry" : "ancestry_only",
            aheadCount: isMerged ? 0 : 3,
            behindCount: 0,
            mergeInProgress: false,
            activeMergeOperationId: null,
            targetCheckoutPath: "/repo",
            targetBranch: "main",
            targetBranchOid: "2".repeat(40),
            targetDirty: false,
          } satisfies VcsImplementationStatusItem,
        ];
      }),
    );
    const dynamicAtomCache = new Map<string, unknown>();
    implStatusesSpy.mockClear();
    implStatusesSpy.mockImplementation((target) => {
      const key = target.input.items.map((item) => item.id).join(",");
      let atom = dynamicAtomCache.get(key);
      if (atom === undefined) {
        atom = Atom.make(
          AsyncResult.success({
            items: target.input.items
              .map((item) => statusById.get(item.id))
              .filter((item): item is VcsImplementationStatusItem => item !== undefined),
          }),
        );
        dynamicAtomCache.set(key, atom);
      }
      return atom as never;
    });

    await using screen = await render(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <SharedTooltipProvider>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd="/repo"
            baseRef={"2".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            visible={true}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={manyImplementations}
            onOpenImplementationThread={vi.fn()}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    // Rows #21 (Impl 2) and #22 (Impl 1) are visible and show their live +3 ahead badges while
    // the 20 verified-merged rows collapse under Merged and drop out of the follow-up query batch.
    // P2-A: initial batch passes all 22 rows into chunked implementationStatuses (no 20-item starvation).
    await expect.element(screen.getByText("Impl 1")).toBeVisible();
    await expect.element(screen.getByText("Impl 2")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^Merged.*20/ })).toBeVisible();
    expect(implStatusesSpy.mock.calls[0]?.[0]?.input.items.length).toBe(22);
    const lastBatchIds = implStatusesSpy.mock.calls.at(-1)?.[0]?.input.items.map((i) => i.id) ?? [];
    expect(lastBatchIds).toEqual([ThreadId.make("impl-many-2"), ThreadId.make("impl-many-1")]);
  }

  // 5. Post-cleanup thread (worktreePath: null, branch preserved) still queries status and stays in Merged,
  // hides Review (P1-G), while root-workspace threads (worktreePath: null, branch: null) stay excluded.
  // Also tests P2-C (thread rebind invalidates cached Merged) and P2-D (manual Refresh + window focus).
  {
    const cleanedUpThreadId = ThreadId.make("impl-cleaned-up");
    const invalidateSpy = vi.spyOn(vcsEnvironment, "invalidateImplementationStatuses");
    stack.defer(() => invalidateSpy.mockRestore());

    const mergedInitialStatus: VcsImplementationStatusItem = {
      id: cleanedUpThreadId,
      worktreePresent: false,
      branch: "feat/cleaned-up",
      sourceOid: "2".repeat(40),
      dirty: null,
      compareTarget: { refName: "main", oid: "2".repeat(40), source: "default_branch" },
      mergeState: "included_in_target",
      confidence: "verified_ancestry",
      aheadCount: 0,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo",
      targetBranch: "main",
      targetBranchOid: "2".repeat(40),
      targetDirty: false,
    };
    const mergedSuccessResult = AsyncResult.success({ items: [mergedInitialStatus] });
    const sidebarRegistry = AtomRegistry.make();
    const cleanedUpAtom =
      Atom.make<
        AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
      >(mergedSuccessResult);
    const reboundAtom = Atom.make<
      AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
    >(
      AsyncResult.success({
        items: [
          {
            ...mergedInitialStatus,
            worktreePresent: true,
            branch: "feat/rebound-branch",
            sourceOid: "5".repeat(40),
            dirty: false,
            mergeState: "not_in_target_history",
            confidence: "ancestry_only",
            aheadCount: 2,
          } satisfies VcsImplementationStatusItem,
        ],
      }),
    );
    implStatusesSpy.mockClear();
    implStatusesSpy.mockImplementation((target) => {
      if (target.input.items[0]?.branch === "feat/rebound-branch") {
        return reboundAtom as never;
      }
      return cleanedUpAtom as never;
    });

    const onReviewSpy = vi.fn();
    const renderSidebar = (threadBranch: string, threadWorktreePath: string | null) => (
      <RegistryContext.Provider value={sidebarRegistry}>
        <SharedTooltipProvider>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd="/repo"
            baseRef={"2".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            visible={true}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={[
              implementations[0]!, // rootThreadId (worktreePath: null, branch: null)
              {
                link: {
                  threadId: cleanedUpThreadId,
                  turn: 0,
                  label: "Cleaned-up merged impl",
                  member: 0,
                  workspace: "worktree",
                  linkedAt: "2026-06-01T10:05:00.000Z",
                },
                thread: {
                  id: cleanedUpThreadId,
                  title: "Cleaned-up merged impl",
                  branch: threadBranch,
                  worktreePath: threadWorktreePath,
                  deletedAt: null,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  runtime: null,
                },
                status: "ready",
                isLive: true,
                isRunning: false,
                isSettled: false,
                canContinue: true,
                canReview: true,
              },
            ]}
            onOpenImplementationThread={vi.fn()}
            onReviewImplementationThread={onReviewSpy}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>
    );

    await using screen = await render(renderSidebar("feat/cleaned-up", null));

    expect(implStatusesSpy).toHaveBeenCalled();
    const firstQueryItems = implStatusesSpy.mock.calls[0]?.[0]?.input.items ?? [];
    expect(firstQueryItems).toEqual([
      {
        id: cleanedUpThreadId,
        projectCwd: "/repo",
        branch: "feat/cleaned-up",
      },
    ]);
    // P2-D: manual Refresh button triggers invalidation; simulate waiting -> settled reuseUnchanged
    // (same data reference) and confirm row re-collapses cleanly under Merged once settled.
    const refreshBtn = screen.getByRole("button", { name: "Refresh implementation Git status" });
    await expect.element(refreshBtn).toBeVisible();
    await userEvent.click(refreshBtn);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    sidebarRegistry.set(cleanedUpAtom, AsyncResult.waiting(mergedSuccessResult));
    await expect.element(refreshBtn).toBeDisabled();
    sidebarRegistry.set(cleanedUpAtom, mergedSuccessResult);

    const mergedToggle = screen.getByRole("button", { name: /^Merged/ });
    await expect.element(mergedToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(mergedToggle);
    await expect.element(screen.getByText("Cleaned-up merged impl")).toBeVisible();
    await expect.element(screen.getByText("In main", { exact: true })).toBeVisible();
    // P1-G: cleaned-up worktree row must NOT render Review button even if fixture has canReview: true.
    await expect
      .element(screen.getByRole("button", { name: /Review Cleaned-up merged impl/ }))
      .not.toBeInTheDocument();

    // R4-P2-4 + #78-1: Equal-value refetch advances lastSettledData/UpdatedAt so a subsequent
    // focus rejects that snapshot (even pre-waiting) and keeps querying [t] until aheadCount=4 settles.
    const newerEqualMergedResult = AsyncResult.success({ items: [{ ...mergedInitialStatus }] });
    sidebarRegistry.set(cleanedUpAtom, newerEqualMergedResult);
    await expect.element(screen.getByText("Cleaned-up merged impl")).toBeVisible();
    await userEvent.click(mergedToggle);
    await expect.element(screen.getByText("Cleaned-up merged impl")).not.toBeInTheDocument();
    implStatusesSpy.mockClear();
    // Fire focus while atom STILL synchronously holds newerEqualMergedResult (pre-waiting),
    // then transition to AsyncResult.waiting(newerEqualMergedResult): row must stay uncollapsed
    // and query must keep requesting [cleanedUpThreadId] throughout!
    window.dispatchEvent(new Event("focus"));
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    await expect.poll(() => implStatusesSpy.mock.calls.length).toBeGreaterThan(0);
    expect(implStatusesSpy.mock.calls.at(-1)?.[0]?.input.items.map((entry) => entry.id)).toEqual([
      cleanedUpThreadId,
    ]);
    await expect.element(screen.getByRole("button", { name: /^Merged/ })).not.toBeInTheDocument();
    sidebarRegistry.set(cleanedUpAtom, AsyncResult.waiting(newerEqualMergedResult));
    await expect.element(refreshBtn).toBeDisabled();
    expect(implStatusesSpy.mock.calls.at(-1)?.[0]?.input.items.map((entry) => entry.id)).toEqual([
      cleanedUpThreadId,
    ]);
    await expect.element(screen.getByRole("button", { name: /^Merged/ })).not.toBeInTheDocument();
    // Settle delayed refetch with aheadCount: 4 -> promotes cleanly back to Active with +4 ahead.
    sidebarRegistry.set(
      cleanedUpAtom,
      AsyncResult.success({
        items: [
          {
            ...mergedInitialStatus,
            sourceOid: "6".repeat(40),
            mergeState: "not_in_target_history",
            confidence: "ancestry_only",
            aheadCount: 4,
          },
        ],
      }),
    );
    await expect.element(screen.getByText("Cleaned-up merged impl")).toBeVisible();
    await expect.element(screen.getByText("+4 ahead", { exact: true })).toBeVisible();

    // Restore merged state -> collapses back into Merged, then rebind threadId to a new branch + worktree (P2-C).
    await userEvent.click(refreshBtn);
    sidebarRegistry.set(cleanedUpAtom, AsyncResult.success({ items: [mergedInitialStatus] }));
    await expect.element(screen.getByRole("button", { name: /^Merged/ })).toBeVisible();

    await screen.rerender(renderSidebar("feat/rebound-branch", "/repo-wt-rebound"));
    await expect.element(screen.getByText("Cleaned-up merged impl")).toBeVisible();
    await expect.element(screen.getByText("+2 ahead", { exact: true })).toBeVisible();
  }
});

it("opens shared DiscussionImplementationMergeDialog from Sidebar, accepted StageReview banner, and Autopilot delivered banner with conflict preservation and confirmed Abort merge", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const implThreadId = ThreadId.make("impl-merge-shared");
  const sourceOid = "1234567890abcdef1234567890abcdef12345678";
  const targetOid = "abcdef1234567890abcdef1234567890abcdef12";

  const dirtyStatus: VcsImplementationStatusItem = {
    id: implThreadId,
    worktreePresent: true,
    branch: "feat/merge-me",
    sourceOid,
    dirty: true,
    compareTarget: { refName: "main", oid: targetOid, source: "default_branch" },
    mergeState: "not_in_target_history",
    confidence: "ancestry_only",
    aheadCount: 1,
    behindCount: 0,
    mergeInProgress: false,
    activeMergeOperationId: null,
    targetCheckoutPath: "/repo",
    targetBranch: "main",
    targetBranchOid: targetOid,
    targetDirty: false,
  };
  const cleanStatus: VcsImplementationStatusItem = {
    ...dirtyStatus,
    dirty: false,
  };

  let currentStatus: VcsImplementationStatusItem = dirtyStatus;
  let cachedStatusFor: VcsImplementationStatusItem | null = null;
  let cachedStatusAtom: unknown = null;
  using _statusSpy = vi.spyOn(vcsEnvironment, "implementationStatuses").mockImplementation(() => {
    if (cachedStatusFor !== currentStatus) {
      cachedStatusFor = currentStatus;
      cachedStatusAtom = Atom.make(AsyncResult.success({ items: [currentStatus] }));
    }
    return cachedStatusAtom as never;
  });

  const allowMergeAtom = Atom.make(true);
  const denyMergeAtom = Atom.make(false);
  let allowMerge = true;
  using _mergePermSpy = vi
    .spyOn(vcsEnvironment.mergeBranch, "permissionAtom")
    .mockImplementation(() => (allowMerge ? allowMergeAtom : denyMergeAtom) as never);
  using _abortPermSpy = vi
    .spyOn(vcsEnvironment.abortMerge, "permissionAtom")
    .mockImplementation(() => allowMergeAtom as never);
  using _removePermSpy = vi
    .spyOn(vcsEnvironment.removeWorktree, "permissionAtom")
    .mockImplementation(() => allowMergeAtom as never);
  using refreshVcsSpy = vi
    .spyOn(vcsEnvironment.refreshStatus, "run")
    .mockImplementation(() => Effect.succeed({ omitted: true } as never));

  let capturedOperationId = "";
  let nextConflictOverride: {
    readonly conflictedPaths: ReadonlyArray<string>;
    readonly totalConflictedCount: number | null;
    readonly conflictedPathsTruncated?: boolean;
    readonly conflictedPathsError?: string;
  } | null = null;
  using mergeRunSpy = vi
    .spyOn(vcsEnvironment.mergeBranch, "run")
    .mockImplementation((_registry, target) => {
      capturedOperationId = target.input.operationId;
      const conflictPayload = nextConflictOverride ?? {
        conflictedPaths: ["src/a.ts", "src/b.ts"],
        totalConflictedCount: 3,
      };
      return Effect.succeed({
        _tag: "conflict" as const,
        operationId: target.input.operationId,
        sourceRef: target.input.sourceRef,
        targetRef: target.input.targetRef,
        sourceOid: target.input.expectedSourceOid,
        targetOid: target.input.expectedTargetOid,
        targetCheckoutPath: target.input.cwd,
        ...conflictPayload,
      });
    });
  using abortRunSpy = vi
    .spyOn(vcsEnvironment.abortMerge, "run")
    .mockImplementation((_registry, target) =>
      Effect.succeed({
        _tag: "aborted" as const,
        operationId: target.input.operationId,
        targetCheckoutPath: target.input.cwd,
        headOid: targetOid,
      }),
    );

  // 1. Sidebar entry point: dirty blocks Confirm, clean submits merge, conflict preserves paths, confirmed Abort calls abortMerge with exact operationId.
  {
    const registry = AtomRegistry.make();
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ToastProvider timeout={0}>
          <SharedTooltipProvider>
            <DiscussionRoomSidebar
              environmentId={environmentId}
              gitCwd="/repo"
              baseRef={targetOid}
              workspace={null}
              members={[
                { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
                { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
              ]}
              selections={[
                { instanceId: agyInstanceId, model: "gemini-4-neon" },
                { instanceId: codexInstanceId, model: "gpt-5.4" },
              ]}
              providers={providers}
              options={options}
              timeline={[]}
              runActive={true}
              isStarted={true}
              canEditModels={false}
              audience={null}
              onViewAudience={vi.fn()}
              onBackToAllThreads={vi.fn()}
              implementations={[
                {
                  link: {
                    threadId: implThreadId,
                    turn: 0,
                    label: "Mergeable impl",
                    member: 0,
                    linkedAt: "2026-06-01T10:00:00.000Z",
                  },
                  thread: {
                    id: implThreadId,
                    title: "Mergeable impl",
                    branch: "feat/merge-me",
                    worktreePath: "/repo-wt-merge",
                    deletedAt: null,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    runtime: null,
                  },
                  status: "ready",
                  isLive: true,
                  isRunning: false,
                  isSettled: false,
                  canContinue: true,
                  canReview: true,
                },
              ]}
              onOpenImplementationThread={vi.fn()}
            />
          </SharedTooltipProvider>
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.click(page.getByRole("button", { name: "Git actions for Mergeable impl" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Merge into main…" }));

    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByText("1234567")).toBeVisible();
    await expect.element(page.getByText("abcdef1")).toBeVisible();
    await expect
      .element(page.getByText(/Local merge only\. Nothing will be pushed to a remote/))
      .toBeVisible();
    await expect
      .element(page.getByText(/implementation worktree has uncommitted changes/))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeDisabled();

    // Close, switch to clean status, reopen, confirm merge -> conflict -> confirmed abort.
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    currentStatus = cleanStatus;
    await userEvent.click(page.getByRole("button", { name: "Git actions for Mergeable impl" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Merge into main…" }));

    const confirmBtn = page.getByRole("button", { name: "Merge into main" });
    await expect.element(confirmBtn).toBeEnabled();
    await userEvent.click(confirmBtn);

    await expect.poll(() => mergeRunSpy.mock.calls.length).toBe(1);
    expect(mergeRunSpy.mock.calls[0]?.[1]?.input).toMatchObject({
      cwd: "/repo",
      sourceWorktreePath: "/repo-wt-merge",
      sourceRef: "feat/merge-me",
      targetRef: "main",
      expectedSourceOid: sourceOid,
      expectedTargetOid: targetOid,
    });

    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    await expect.element(page.getByText("src/b.ts")).toBeVisible();
    await expect.element(page.getByText("Showing 2 of 3 conflicted files.")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Confirm abort merge" }));

    await expect.poll(() => abortRunSpy.mock.calls.length).toBe(1);
    expect(abortRunSpy.mock.calls[0]?.[1]?.input).toEqual({
      cwd: "/repo",
      operationId: capturedOperationId,
    });
  }

  // 2. Autopilot delivered banner + Stage-review accepted banner both open the shared merge dialog and obey permissionAtom.
  const implShellAtom = Atom.make({
    id: implThreadId,
    title: "Delivered impl",
    branch: "feat/merge-me",
    worktreePath: "/repo-wt-merge",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    runtime: null,
    modelSelection: { instanceId: agyInstanceId, model: "gemini-4-neon" },
    runtimeMode: "full-access",
    interactionMode: "default",
    projectId: ProjectId.make("project-1"),
  } as never);
  using _shellSpy = vi
    .spyOn(environmentThreadShells, "quietThreadShellAtom")
    .mockImplementation(() => implShellAtom as never);

  const deliveredRecord: DiscussionAutopilotRecord = {
    autopilotId: "autopilot:delivered-merge",
    status: "delivered",
    phase: "implementing",
    implementer: {
      member: 0,
      workspace: "worktree",
      runtimeMode: "full-access",
      inheritMemberMemory: true,
      followUps: 2,
    },
    activeThreadId: implThreadId,
    deliverySummary: "Ready to merge.",
    stageCount: 1,
    revisionCount: 0,
    discussionRoundCount: 1,
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:10:00.000Z",
  };

  // Denied permission hides Merge… on Autopilot delivered banner.
  allowMerge = false;
  {
    await using _screen = await render(
      <DiscussionAutopilotStatusBar
        environmentId={environmentId}
        gitCwd="/repo"
        record={deliveredRecord}
        canMutate={false}
        canStopActive={false}
        mutating={false}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Merge…" })).not.toBeInTheDocument();
  }

  // Allowed permission opens shared Merge dialog from Autopilot delivered banner;
  // when the worktree folder was already removed on disk (worktreePresent: false), confirming merge omits sourceWorktreePath.
  allowMerge = true;
  currentStatus = { ...cleanStatus, worktreePresent: false };
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <DiscussionAutopilotStatusBar
          environmentId={environmentId}
          gitCwd="/repo"
          record={deliveredRecord}
          canMutate
          canStopActive
          mutating={false}
        />
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Merge into main" }));
    await expect.poll(() => mergeRunSpy.mock.calls.length).toBe(2);
    expect(mergeRunSpy.mock.calls[1]?.[1]?.input).toMatchObject({
      cwd: "/repo",
      sourceRef: "feat/merge-me",
      targetRef: "main",
      expectedSourceOid: sourceOid,
      expectedTargetOid: targetOid,
    });
    expect(mergeRunSpy.mock.calls[1]?.[1]?.input.sourceWorktreePath).toBeUndefined();
  }
  currentStatus = cleanStatus;

  // Accepted stage-review banner in DiscussionMessages opens shared Merge dialog.
  {
    const acceptedReview: DiscussionStageReviewRecord = {
      reviewId: "stage-review:accepted-merge",
      threadId: implThreadId,
      stage: "Phase 1",
      followUps: 2,
      status: "completed",
      resolution: "accepted",
      reviewTurn: 1,
      preparedBranch: "feat/merge-me",
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:05:00.000Z",
    };
    const discussion: DiscussionInput = {
      project: "project-1",
      baseRef: targetOid,
      question: "Stage review",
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
      completedStep("reply-0-0-0", "t-agy-0", "Plan ready."),
      completedStep("message-1", null, {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Stage review for Phase 1",
        models: [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }],
        reviewTarget: {
          threadId: implThreadId,
          stageReviewId: acceptedReview.reviewId,
          stage: "Phase 1",
        },
      }),
      completedStep("reply-1-0-0", "t-agy-1", "Approved."),
      completedStep(discussionStageReviewStep(0), null, acceptedReview),
    ];
    const data: WorkflowRunDetail = {
      run: {
        runId: "run-accepted-merge",
        workflow: DISCUSSION_WORKFLOW,
        version: 1,
        title: "Stage review merge",
        status: "waiting",
        detail: "message-1",
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: "2026-06-01T10:00:00.000Z",
        updatedAt: "2026-06-01T10:05:00.000Z",
        endedAt: null,
      },
      steps,
      references: [],
      questions: [],
      discussion,
    };
    const timeline = discussionTimeline(discussion, steps);
    const sources = discussionSources(timeline, discussion.participants);
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <SidebarProvider defaultOpen={true}>
            <DiscussionMessages
              environmentId={environmentId}
              workspaceRoot="/repo"
              data={data}
              jumpToEnd={{ current: null }}
              timeline={timeline}
              viewTimeline={timeline}
              allTimeline={timeline}
              audience={null}
              onViewAudience={vi.fn()}
              sources={sources}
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
            />
          </SidebarProvider>
        </SharedTooltipProvider>
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
  }

  // When compareTarget (e.g. default branch main) differs from checked-out targetBranch (develop),
  // ancestry banner attributes inclusion to compareTarget ("main") while Confirm still targets "develop".
  currentStatus = {
    ...cleanStatus,
    compareTarget: { refName: "main", oid: targetOid, source: "default_branch" },
    mergeState: "included_in_target",
    confidence: "verified_ancestry",
    aheadCount: 0,
    targetBranch: "develop",
    targetBranchOid: "fedcba9876543210fedcba9876543210fedcba98",
  };
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <DiscussionAutopilotStatusBar
          environmentId={environmentId}
          gitCwd="/repo"
          record={deliveredRecord}
          canMutate
          canStopActive
          mutating={false}
        />
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await expect
      .element(
        page.getByText(/Verified by Git ancestry: this commit is already included in main\./),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into develop" })).toBeEnabled();
  }

  // Raw 40-hex compareTarget.refName (legacy Autopilot baseline) shortens to 7 chars in aheadCount copy.
  currentStatus = {
    ...cleanStatus,
    compareTarget: { refName: targetOid, oid: targetOid, source: "delivery_compare_base" },
    mergeState: "not_in_target_history",
    confidence: "ancestry_only",
    aheadCount: 2,
    targetBranch: "develop",
    targetBranchOid: "fedcba9876543210fedcba9876543210fedcba98",
  };
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <DiscussionAutopilotStatusBar
          environmentId={environmentId}
          gitCwd="/repo"
          record={deliveredRecord}
          canMutate
          canStopActive
          mutating={false}
        />
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await expect
      .element(page.getByText("2 commits ahead of abcdef1 by Git ancestry."))
      .toBeVisible();
  }

  // P2-8: null totalConflictedCount with truncated partial paths and with empty errored paths
  // never displays a fake "0 conflicted files" count; P1-7: refreshStatus is never called on merge/abort.
  currentStatus = cleanStatus;
  nextConflictOverride = {
    conflictedPaths: ["src/a.ts", "src/b.ts"],
    totalConflictedCount: null,
    conflictedPathsTruncated: true,
  };
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <DiscussionAutopilotStatusBar
          environmentId={environmentId}
          gitCwd="/repo"
          record={deliveredRecord}
          canMutate
          canStopActive
          mutating={false}
        />
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await userEvent.click(page.getByRole("button", { name: "Merge into main" }));
    await expect.element(page.getByText("Conflicted files", { exact: true })).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Showing the first 2 conflicted files; additional conflicted files could not be listed.",
        ),
      )
      .toBeVisible();
  }
  nextConflictOverride = {
    conflictedPaths: [],
    totalConflictedCount: null,
    conflictedPathsTruncated: true,
    conflictedPathsError: "git diff failed",
  };
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <DiscussionAutopilotStatusBar
          environmentId={environmentId}
          gitCwd="/repo"
          record={deliveredRecord}
          canMutate
          canStopActive
          mutating={false}
        />
      </ToastProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await userEvent.click(page.getByRole("button", { name: "Merge into main" }));
    await expect
      .element(
        page.getByText(
          /Some conflicted paths could not be listed automatically\. Check git status in the target checkout/,
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText("git diff failed")).toBeVisible();
  }
  // P2-G + NEW-P1-1: Refresh exits conflict mode even on same-reference ambient atom reuse,
  // and Abort confirmation for operation A cancels when Refresh returns operation B.
  nextConflictOverride = {
    conflictedPaths: ["src/a.ts"],
    totalConflictedCount: 1,
  };
  {
    const conflictStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: "op-external-check",
    };
    // Keep the ambient atom pinned to the EXACT same object reference to simulate reuseUnchanged.
    const samePreMergeResult = AsyncResult.success({ items: [cleanStatus] });
    const statusAtomRef = Atom.make(samePreMergeResult);
    _statusSpy.mockImplementation(() => statusAtomRef as never);
    let nextManualReadStatus: VcsImplementationStatusItem = cleanStatus;
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() => Effect.succeed({ items: [nextManualReadStatus] }));
    const registryForRecovery = AtomRegistry.make();
    const abortCallsBefore = abortRunSpy.mock.calls.length;

    await using _screen = await render(
      <RegistryContext.Provider value={registryForRecovery}>
        <ToastProvider timeout={0}>
          <DiscussionAutopilotStatusBar
            environmentId={environmentId}
            gitCwd="/repo"
            record={deliveredRecord}
            canMutate
            canStopActive
            mutating={false}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await userEvent.click(page.getByRole("button", { name: "Merge into main" }));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();

    // NEW-P1-1: Open Abort confirmation bound to conflict A (capturedOperationId), then Refresh returns conflict B.
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();
    const refreshInConflictBtn = page.getByRole("button", { name: "Refresh" });
    await expect.element(refreshInConflictBtn).toBeVisible();

    // R4-P2-6: Unverified repo probe (confidence: "unknown", targetCheckoutPath: null, mergeInProgress: false)
    // preserves conflict mode + conflictedPaths, cancels confirmingAbort, and surfaces verification error.
    nextManualReadStatus = {
      ...cleanStatus,
      confidence: "unknown",
      mergeState: "unknown",
      targetCheckoutPath: null,
      targetBranch: null,
      targetBranchOid: null,
      targetDirty: null,
      mergeInProgress: false,
      activeMergeOperationId: null,
    };
    await userEvent.click(refreshInConflictBtn);
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Confirm abort merge" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .toBeVisible();

    // Re-open Abort confirmation for conflict A, then Refresh returns conflict B -> cancels confirmation.
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();
    nextManualReadStatus = {
      ...conflictStatus,
      activeMergeOperationId: "op-conflict-B",
    };
    await userEvent.click(refreshInConflictBtn);
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(2);
    // Abort confirmation for A MUST be cancelled when active conflict switches to B; abortMerge never fires for B.
    await expect
      .element(page.getByRole("button", { name: "Confirm abort merge" }))
      .not.toBeInTheDocument();
    expect(abortRunSpy.mock.calls.length).toBe(abortCallsBefore);

    // P2-G: External CLI abort resolves mergeInProgress -> clicking Refresh exits conflict mode
    // even though statusAtomRef still holds the exact same samePreMergeResult reference!
    nextManualReadStatus = cleanStatus;
    await userEvent.click(refreshInConflictBtn);
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(3);
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
  }

  // R4-P2-3: Background refresh returning the SAME operationId with a DIFFERENT targetCheckoutPath
  // (/repo -> /repo2) clears stale conflictOutcome, cancels confirmingAbort, and targets /repo2.
  {
    const backgroundStatusAtom = Atom.make(AsyncResult.success({ items: [cleanStatus] }));
    _statusSpy.mockImplementation(() => backgroundStatusAtom as never);
    const backgroundRegistry = AtomRegistry.make();
    const abortCallsBeforeBg = abortRunSpy.mock.calls.length;

    await using _screen = await render(
      <RegistryContext.Provider value={backgroundRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionAutopilotStatusBar
            environmentId={environmentId}
            gitCwd="/repo"
            record={deliveredRecord}
            canMutate
            canStopActive
            mutating={false}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await userEvent.click(page.getByRole("button", { name: "Merge into main" }));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();

    // Background refresh reports same operationId but relocated checkout /repo2.
    backgroundRegistry.set(
      backgroundStatusAtom,
      AsyncResult.success({
        items: [
          {
            ...cleanStatus,
            mergeInProgress: true,
            activeMergeOperationId: capturedOperationId,
            targetCheckoutPath: "/repo2",
          },
        ],
      }),
    );
    // Stale conflictOutcome (/repo + src/a.ts) clears, Abort confirmation cancels, and /repo2 is shown.
    await expect
      .element(page.getByRole("button", { name: "Confirm abort merge" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("src/a.ts")).not.toBeInTheDocument();
    await expect.element(page.getByText("/repo2")).toBeVisible();
    expect(abortRunSpy.mock.calls.length).toBe(abortCallsBeforeBg);
  }

  // #78-2: Status-only mergeInProgress conflict preserves conflict mode on unverified Refresh
  // (ambient + manual), cancels Confirm abort merge, surfaces verification error, and exits on verified clean.
  {
    const existingConflictStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: "op-status-only-conflict",
      targetCheckoutPath: "/repo",
    };
    const unverifiedProbeStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      confidence: "unknown",
      mergeState: "unknown",
      targetCheckoutPath: null,
      targetBranch: null,
      targetBranchOid: null,
      targetDirty: null,
      mergeInProgress: false,
      activeMergeOperationId: null,
    };
    const statusOnlyAtom = Atom.make(AsyncResult.success({ items: [existingConflictStatus] }));
    _statusSpy.mockImplementation(() => statusOnlyAtom as never);
    const statusOnlyRegistry = AtomRegistry.make();
    let nextReadStatus: VcsImplementationStatusItem = unverifiedProbeStatus;
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() => {
        statusOnlyRegistry.set(statusOnlyAtom, AsyncResult.success({ items: [nextReadStatus] }));
        return Effect.succeed({ items: [nextReadStatus] });
      });

    await using _screen = await render(
      <RegistryContext.Provider value={statusOnlyRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionAutopilotStatusBar
            environmentId={environmentId}
            gitCwd="/repo"
            record={deliveredRecord}
            canMutate
            canStopActive
            mutating={false}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Merge…" }));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Confirm abort merge" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .toBeVisible();

    // Subsequent verified clean refresh exits conflict mode cleanly.
    nextReadStatus = cleanStatus;
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(2);
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
  }

  // R5-P2-3: Opening with initialStatus=conflict while statusQuery is pending with stale
  // previousSuccess=clean keeps conflict mode until settled; unverified settlement cancels
  // Confirm abort merge + shows verification error; verified clean settlement exits + clears error.
  {
    const initialConflictStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: "op-initial-conflict",
      targetCheckoutPath: "/repo",
    };
    const unverifiedProbeStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      confidence: "unknown",
      mergeState: "unknown",
      targetCheckoutPath: null,
      targetBranch: null,
      targetBranchOid: null,
      targetDirty: null,
      mergeInProgress: false,
      activeMergeOperationId: null,
    };
    const pendingStaleCleanAtom = Atom.make<
      AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
    >(AsyncResult.waiting(AsyncResult.success({ items: [cleanStatus] })));
    _statusSpy.mockImplementation(() => pendingStaleCleanAtom as never);
    const pendingRegistry = AtomRegistry.make();

    await using _screen = await render(
      <RegistryContext.Provider value={pendingRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionImplementationMergeDialog
            environmentId={environmentId}
            target={{
              threadId: implThreadId,
              label: "Initial conflict impl",
              projectCwd: "/repo",
              worktreePath: "/repo-wt-merge",
              branch: "feat/merge-me",
              initialStatus: initialConflictStatus,
            }}
            onClose={vi.fn()}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    // Pending stale previousSuccess=clean must NOT wipe preservedConflictStatus or exit conflict mode.
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeVisible();

    // Settle with unverified probe -> stays in conflict mode, cancels Confirm abort merge, shows error.
    const unverifiedResult = AsyncResult.success({ items: [unverifiedProbeStatus] });
    pendingRegistry.set(pendingStaleCleanAtom, unverifiedResult);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Confirm abort merge" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .toBeVisible();

    // Waiting revalidation keeps the unverified error visible until verified clean settles and clears it.
    pendingRegistry.set(pendingStaleCleanAtom, AsyncResult.waiting(unverifiedResult));
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .toBeVisible();
    pendingRegistry.set(pendingStaleCleanAtom, AsyncResult.success({ items: [cleanStatus] }));
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .not.toBeInTheDocument();
  }

  // R6-P2-1: Superseded manualStatusState is evicted permanently once newer ambient data settles,
  // so subsequent pending refetches neither resurrect stale manual clean nor loop on manual unverified.
  for (const manualRefreshKind of ["clean", "unverified"] as const) {
    const ambientConflictStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: `op-ambient-conflict-${manualRefreshKind}`,
      targetCheckoutPath: "/repo",
    };
    const manualStatus: VcsImplementationStatusItem =
      manualRefreshKind === "clean"
        ? cleanStatus
        : {
            ...cleanStatus,
            confidence: "unknown",
            mergeState: "unknown",
            targetCheckoutPath: null,
            targetBranch: null,
            targetBranchOid: null,
            targetDirty: null,
            mergeInProgress: false,
            activeMergeOperationId: null,
          };
    const initialAtomResult = AsyncResult.success({ items: [dirtyStatus] });
    const statusAtom =
      Atom.make<
        AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
      >(initialAtomResult);
    _statusSpy.mockImplementation(() => statusAtom as never);
    const caseRegistry = AtomRegistry.make();
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() => Effect.succeed({ items: [manualStatus] }));

    await using _screen = await render(
      <RegistryContext.Provider value={caseRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionImplementationMergeDialog
            environmentId={environmentId}
            target={{
              threadId: implThreadId,
              label: `Evict manual ${manualRefreshKind}`,
              projectCwd: "/repo",
              worktreePath: "/repo-wt-merge",
              branch: "feat/merge-me",
            }}
            onClose={vi.fn()}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    // 1. Manual Refresh populates manualStatusState (clean or unverified) while ambient stays at D0.
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);
    if (manualRefreshKind === "clean") {
      await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
    } else {
      await expect
        .element(page.getByText("Could not resolve the target branch checkout in this repository."))
        .toBeVisible();
      await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeDisabled();
    }

    // 2. Settled ambient conflict supersedes and permanently evicts manualStatusState.
    const conflictResult = AsyncResult.success({ items: [ambientConflictStatus] });
    caseRegistry.set(statusAtom, conflictResult);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();

    // 3. Subsequent pending refetch must keep conflict mode and converge with zero re-render loops.
    caseRegistry.set(statusAtom, AsyncResult.waiting(conflictResult));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await expect
      .element(page.getByText("Git status could not be verified. Refresh status before merging."))
      .not.toBeInTheDocument();
  }

  // R7-P2-2: reuseUnchanged background refetch returning the EXACT same conflict object reference
  // with a newer dataUpdatedAt (100 -> 200) evicts stale manual clean and restores conflict mode.
  {
    const conflictObj: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: "op-reuse-unchanged-conflict",
      targetCheckoutPath: "/repo",
    };
    const sharedConflictData = { items: [conflictObj] } as const;
    const reuseStatusAtom = Atom.make<
      AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
    >(AsyncResult.success(sharedConflictData, { timestamp: 100 }));
    _statusSpy.mockImplementation(() => reuseStatusAtom as never);
    const reuseRegistry = AtomRegistry.make();
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() => Effect.succeed({ items: [cleanStatus] }));

    await using _screen = await render(
      <RegistryContext.Provider value={reuseRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionImplementationMergeDialog
            environmentId={environmentId}
            target={{
              threadId: implThreadId,
              label: "Reuse unchanged timestamp eviction",
              projectCwd: "/repo",
              worktreePath: "/repo-wt-merge",
              branch: "feat/merge-me",
            }}
            onClose={vi.fn()}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();

    // Manual Refresh returns clean while ambient stays at (sharedConflictData, timestamp=100).
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();

    // Background refetch settles via reuseUnchanged: SAME sharedConflictData ref, timestamp=200.
    const newerSameRefResult = AsyncResult.success(sharedConflictData, { timestamp: 200 });
    reuseRegistry.set(reuseStatusAtom, newerSameRefResult);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Merge into main" }))
      .not.toBeInTheDocument();

    // Subsequent pending refetch stays in conflict mode without resurrecting stale manual clean.
    reuseRegistry.set(reuseStatusAtom, AsyncResult.waiting(newerSameRefResult));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Refresh" })).toBeDisabled();
  }

  // R8-P2-5: Reverse completion race: ambient settles clean@200 (same ref) BEFORE manual Refresh
  // resolves with verified conflict -> post-await live registry read captures @200 so manual
  // conflict is kept through pending and only exits when a later @300 background refresh settles clean.
  {
    const sharedCleanData = { items: [cleanStatus] } as const;
    const verifiedConflictStatus: VcsImplementationStatusItem = {
      ...cleanStatus,
      mergeInProgress: true,
      activeMergeOperationId: "op-reverse-race-conflict",
      targetCheckoutPath: "/repo",
    };
    const reverseStatusAtom = Atom.make<
      AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
    >(AsyncResult.success(sharedCleanData, { timestamp: 100 }));
    _statusSpy.mockImplementation(() => reverseStatusAtom as never);
    const reverseRegistry = AtomRegistry.make();
    let resolveManualRead:
      | ((value: { readonly items: ReadonlyArray<VcsImplementationStatusItem> }) => void)
      | null = null;
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() =>
        Effect.promise(
          () =>
            new Promise<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>(
              (resolve) => {
                resolveManualRead = resolve;
              },
            ),
        ),
      );

    await using _screen = await render(
      <RegistryContext.Provider value={reverseRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionImplementationMergeDialog
            environmentId={environmentId}
            target={{
              threadId: implThreadId,
              label: "Reverse refresh race",
              projectCwd: "/repo",
              worktreePath: "/repo-wt-merge",
              branch: "feat/merge-me",
            }}
            onClose={vi.fn()}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);

    // 1. Background statusQuery settles FIRST with clean@200 (reuseUnchanged same ref).
    const clean200Result = AsyncResult.success(sharedCleanData, { timestamp: 200 });
    reverseRegistry.set(reverseStatusAtom, clean200Result);

    // 2. Manual readImplementationStatuses resolves SECOND with verified conflict.
    expect(resolveManualRead).not.toBeNull();
    resolveManualRead!({ items: [verifiedConflictStatus] });

    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Merge into main" }))
      .not.toBeInTheDocument();

    // 3. Subsequent pending refetch keeps conflict mode.
    reverseRegistry.set(reverseStatusAtom, AsyncResult.waiting(clean200Result));
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Refresh" })).toBeDisabled();

    // 4. Only a LATER background refresh settling clean@300 exits conflict mode.
    reverseRegistry.set(
      reverseStatusAtom,
      AsyncResult.success(sharedCleanData, { timestamp: 300 }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
  }

  // R9-P2-5: Manual Refresh disables Merge/Abort while in-flight (even if ambient settles first),
  // AND same-tick Refresh + Merge conflict overlap drops the stale Refresh response via generation.
  {
    const sharedCleanData = { items: [cleanStatus] } as const;
    const overlapStatusAtom = Atom.make<
      AsyncResult.AsyncResult<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>
    >(AsyncResult.success(sharedCleanData, { timestamp: 100 }));
    _statusSpy.mockImplementation(() => overlapStatusAtom as never);
    const overlapRegistry = AtomRegistry.make();
    const pendingManualResolvers: Array<
      (value: { readonly items: ReadonlyArray<VcsImplementationStatusItem> }) => void
    > = [];
    using readStatusesSpy = vi
      .spyOn(vcsEnvironment.readImplementationStatuses, "run")
      .mockImplementation(() =>
        Effect.promise(
          () =>
            new Promise<{ readonly items: ReadonlyArray<VcsImplementationStatusItem> }>(
              (resolve) => {
                pendingManualResolvers.push(resolve);
              },
            ),
        ),
      );
    nextConflictOverride = {
      conflictedPaths: ["src/a.ts"],
      totalConflictedCount: 1,
    };

    await using _screen = await render(
      <RegistryContext.Provider value={overlapRegistry}>
        <ToastProvider timeout={0}>
          <DiscussionImplementationMergeDialog
            environmentId={environmentId}
            target={{
              threadId: implThreadId,
              label: "Overlap refresh guard",
              projectCwd: "/repo",
              worktreePath: "/repo-wt-merge",
              branch: "feat/merge-me",
            }}
            onClose={vi.fn()}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    // Layer 1: clicking Refresh disables Merge even after ambient clean@200 settles first.
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(1);
    overlapRegistry.set(
      overlapStatusAtom,
      AsyncResult.success(sharedCleanData, { timestamp: 200 }),
    );
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeDisabled();
    pendingManualResolvers.shift()!({ items: [cleanStatus] });
    await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeEnabled();

    // Layer 2: same-tick Refresh + Merge returning conflict discards stale clean Refresh response.
    const refreshEl = page.getByRole("button", { name: "Refresh" }).element() as HTMLButtonElement;
    const mergeEl = page
      .getByRole("button", { name: "Merge into main" })
      .element() as HTMLButtonElement;
    refreshEl.click();
    mergeEl.click();
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(2);
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    // Resolve the earlier-started manual Refresh with clean -> conflict mode MUST stay intact.
    pendingManualResolvers.shift()!({ items: [cleanStatus] });
    await expect.element(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Merge into main" }))
      .not.toBeInTheDocument();

    // Abort buttons are also disabled while manual Refresh is pending in conflict mode.
    await userEvent.click(page.getByRole("button", { name: "Abort merge" }));
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeEnabled();
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.poll(() => readStatusesSpy.mock.calls.length).toBe(3);
    await expect.element(page.getByRole("button", { name: "Confirm abort merge" })).toBeDisabled();
    pendingManualResolvers.shift()!({ items: [cleanStatus] });
    await expect
      .element(page.getByRole("heading", { name: "Merge implementation branch" }))
      .toBeVisible();

    // Same-tick reverse order (mergeEl.click(); refreshEl.click();) blocks duplicate Merge and
    // concurrent Refresh synchronously via mutatingRef so 0 extra Refresh RPCs fire.
    const mergeCallsBeforeReverse = mergeRunSpy.mock.calls.length;
    const refreshCallsBeforeReverse = readStatusesSpy.mock.calls.length;
    const mergeBtnAfterClean = page
      .getByRole("button", { name: "Merge into main" })
      .element() as HTMLButtonElement;
    const refreshBtnAfterClean = page
      .getByRole("button", { name: "Refresh" })
      .element() as HTMLButtonElement;
    mergeBtnAfterClean.click();
    mergeBtnAfterClean.click();
    refreshBtnAfterClean.click();
    await expect
      .element(page.getByRole("heading", { name: "Merge stopped with conflicts" }))
      .toBeVisible();
    await expect.element(page.getByText("src/a.ts")).toBeVisible();
    expect(mergeRunSpy.mock.calls.length).toBe(mergeCallsBeforeReverse + 1);
    expect(readStatusesSpy.mock.calls.length).toBe(refreshCallsBeforeReverse);
  }
  expect(refreshVcsSpy).not.toHaveBeenCalled();
  nextConflictOverride = null;
  currentStatus = cleanStatus;
});

it("DiscussionWorktreeCleanupDialog enforces clean-only and occupancy checks and removes worktree without force or branch deletion", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const implThreadId = ThreadId.make("impl-cleanup-1");
  const otherThreadId = ThreadId.make("impl-cleanup-other");

  const presentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: {
        _tag: "PrimaryConnectionTarget" as const,
        environmentId,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
      },
    },
    routes: [],
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: providers.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      shellThreadFamilies: true,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: {},
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  using _presentationSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockImplementation(() => presentationAtom);

  const allowAtom = Atom.make(true);
  using _mergePermSpy = vi
    .spyOn(vcsEnvironment.mergeBranch, "permissionAtom")
    .mockImplementation(() => allowAtom as never);
  using _removePermSpy = vi
    .spyOn(vcsEnvironment.removeWorktree, "permissionAtom")
    .mockImplementation(() => allowAtom as never);
  using _operatePermSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "permissionAtom")
    .mockImplementation(() => allowAtom as never);
  using refreshVcsSpy = vi
    .spyOn(vcsEnvironment.refreshStatus, "run")
    .mockImplementation(() => Effect.succeed({ omitted: true } as never));
  using removeWorktreeSpy = vi
    .spyOn(vcsEnvironment.removeWorktree, "run")
    .mockImplementation(() => Effect.void);

  let currentDirty = true;
  let currentHeadDetachedUnreferenced = false;
  let currentOccupants: ReadonlyArray<ThreadId> = [implThreadId];
  let cachedCleanupStatusKey: string | null = null;
  let cachedCleanupStatusAtom: unknown = null;
  using _statusSpy = vi.spyOn(vcsEnvironment, "implementationStatuses").mockImplementation(() => {
    const key = `${currentDirty}:${currentHeadDetachedUnreferenced}`;
    if (cachedCleanupStatusKey !== key) {
      cachedCleanupStatusKey = key;
      cachedCleanupStatusAtom = Atom.make(
        AsyncResult.success({
          items: [
            {
              id: implThreadId,
              worktreePresent: true,
              branch: currentHeadDetachedUnreferenced ? null : "feat/cleanup-branch",
              sourceOid: "3".repeat(40),
              dirty: currentDirty,
              ...(currentHeadDetachedUnreferenced ? { headDetachedUnreferenced: true } : {}),
              compareTarget: { refName: "main", oid: "3".repeat(40), source: "default_branch" },
              mergeState: "included_in_target",
              confidence: "verified_ancestry",
              aheadCount: 0,
              behindCount: 0,
              mergeInProgress: false,
              activeMergeOperationId: null,
              targetCheckoutPath: "/repo",
              targetBranch: "main",
              targetBranchOid: "3".repeat(40),
              targetDirty: false,
            } satisfies VcsImplementationStatusItem,
          ],
        }),
      );
    }
    return cachedCleanupStatusAtom as never;
  });
  using _occupantsSpy = vi
    .spyOn(orchestrationEnvironment, "worktreeThreadIds")
    .mockImplementation(
      () => Atom.make(AsyncResult.success({ threadIds: currentOccupants })) as never,
    );

  const registry = AtomRegistry.make();
  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd="/repo"
            baseRef={"3".repeat(40)}
            workspace={null}
            members={[
              { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
              { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={providers}
            options={options}
            timeline={[]}
            runActive={true}
            isStarted={true}
            canEditModels={false}
            audience={null}
            activeImplementationThreadId={implThreadId}
            onViewAudience={vi.fn()}
            onBackToAllThreads={vi.fn()}
            implementations={[
              {
                link: {
                  threadId: implThreadId,
                  turn: 0,
                  label: "Cleanup impl",
                  member: 0,
                  linkedAt: "2026-06-01T10:00:00.000Z",
                },
                thread: {
                  id: implThreadId,
                  title: "Cleanup impl",
                  branch: "feat/cleanup-branch",
                  worktreePath: "/repo-wt-cleanup",
                  deletedAt: null,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  runtime: null,
                },
                status: "ready",
                isLive: true,
                isRunning: false,
                isSettled: false,
                canContinue: true,
                canReview: true,
              },
            ]}
            onOpenImplementationThread={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>
    </RegistryContext.Provider>,
  );

  // 1. Dirty worktree blocks removal.
  await userEvent.click(page.getByRole("button", { name: "Git actions for Cleanup impl" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Clean up worktree…" }));
  await expect.element(page.getByRole("heading", { name: "Clean up worktree" })).toBeVisible();
  await expect.element(page.getByText(/This worktree has uncommitted changes/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Remove worktree" })).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));

  // 2. Clean but occupied by another thread blocks removal.
  currentDirty = false;
  currentOccupants = [implThreadId, otherThreadId];
  await userEvent.click(page.getByRole("button", { name: "Git actions for Cleanup impl" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Clean up worktree…" }));
  await expect
    .element(page.getByText("Another thread or project checkout is using this worktree folder."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Remove worktree" })).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));

  // 2b. P1-F: Clean & unoccupied but detached unreferenced HEAD blocks removal and does NOT promise commits/branch are kept.
  currentOccupants = [implThreadId];
  currentHeadDetachedUnreferenced = true;
  await userEvent.click(page.getByRole("button", { name: "Git actions for Cleanup impl" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Clean up worktree…" }));
  await expect
    .element(page.getByText(/detached HEAD commit that is not part of any local branch/))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Remove worktree" })).toBeDisabled();
  await expect
    .element(page.getByText(/and thread history are not deleted/))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  currentHeadDetachedUnreferenced = false;

  // 3. Clean & unoccupied states local branch is NOT deleted and calls removeWorktree with force: false.
  currentOccupants = [implThreadId];
  await userEvent.click(page.getByRole("button", { name: "Git actions for Cleanup impl" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Clean up worktree…" }));
  await expect
    .element(page.getByText(/This removes only the worktree folder from disk/))
    .toBeVisible();
  await expect.element(page.getByText(/and thread history are not deleted/)).toBeVisible();
  const removeBtn = page.getByRole("button", { name: "Remove worktree" });
  await expect.element(removeBtn).toBeEnabled();
  await userEvent.click(removeBtn);

  await expect.poll(() => removeWorktreeSpy.mock.calls.length).toBe(1);
  expect(removeWorktreeSpy.mock.calls[0]?.[1]?.input).toEqual({
    cwd: "/repo",
    path: "/repo-wt-cleanup",
    force: false,
    detachIdleThreadId: implThreadId,
  });
  await expect.poll(() => refreshVcsSpy.mock.calls.length).toBe(1);
  expect(refreshVcsSpy.mock.calls[0]?.[1]?.input).toEqual({
    cwd: "/repo",
    omitResult: true,
    localOnly: true,
  });
});

it("allows selecting a local start branch in DiscussionImplementDialog and DiscussionAutopilotDialog, refreshes preview with deliveryCompareBase, and forwards baseRef + expectedStartOid", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const mainOid = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const featBaseOid = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const dialogProviders: ReadonlyArray<ProviderInstanceEntry> = providers.map((entry) => {
    const providerModels: ReadonlyArray<ServerProviderModel> = (
      options.get(entry.instanceId) ?? []
    ).map((opt) => ({
      slug: opt.slug,
      name: opt.name,
      isCustom: false,
      capabilities: null,
    }));
    return {
      ...entry,
      models: providerModels,
      snapshot: { ...entry.snapshot, models: providerModels },
    };
  });

  const presentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: {
        _tag: "PrimaryConnectionTarget" as const,
        environmentId,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
      },
    },
    routes: [],
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: dialogProviders.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: {
          discussionMemberFork: true,
          discussionAutopilot: true,
        },
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  using _presentationSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockImplementation(() => presentationAtom);
  const permAtom = Atom.make(true);
  using _implPermSpy = vi
    .spyOn(serverEnvironment.startDiscussionImplementation, "permissionAtom")
    .mockImplementation(() => permAtom as never);
  const sessionStateAtom = Atom.make(
    AsyncResult.success({
      authenticated: true,
      sessionId: "sess-branch",
      scopes: [AuthOrchestrationOperateScope, AuthFilesystemReadScope],
    } as never),
  );
  using _sessionSpy = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(sessionStateAtom);

  const refsAtom = Atom.make(
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 2,
      refs: [
        { name: "main", current: true, isDefault: true, worktreePath: "/repo" },
        { name: "feat/base", current: false, isDefault: false, worktreePath: null },
      ],
    }),
  );
  using _refsSpy = vi.spyOn(vcsEnvironment, "listRefs").mockImplementation(() => refsAtom as never);

  const defaultStartPointAtom = Atom.make(
    AsyncResult.success({
      source: "workspace_head" as const,
      branch: "main",
      commitOid: mainOid,
      dirty: false,
      isDetached: false,
      defaultBranch: "main",
      deliveryCompareRef: "main",
      deliveryCompareOid: mainOid,
    }),
  );
  const selectedStartPointAtom = Atom.make(
    AsyncResult.success({
      source: "selected_ref" as const,
      branch: "feat/base",
      commitOid: featBaseOid,
      dirty: true,
      isDetached: false,
      defaultBranch: "main",
      deliveryCompareRef: "main",
      deliveryCompareOid: mainOid,
    }),
  );
  using _startPointSpy = vi
    .spyOn(serverEnvironment, "discussionImplementationStartPoint")
    .mockImplementation((target) =>
      target.input.baseRef === "feat/base"
        ? (selectedStartPointAtom as never)
        : (defaultStartPointAtom as never),
    );

  using _layoutSpy = vi
    .spyOn(filesystemEnvironment.readLayoutCommands, "run")
    .mockImplementation(() => Effect.succeed({ commands: [] } as never));
  using startImplSpy = vi
    .spyOn(serverEnvironment.startDiscussionImplementation, "run")
    .mockImplementation(() =>
      Effect.succeed({
        threadId: ThreadId.make("impl-started-branch"),
        inheritanceMode: "fresh" as const,
      }),
    );
  using updateDiscussionSpy = vi
    .spyOn(serverEnvironment.updateDiscussion, "run")
    .mockImplementation(() => Effect.void);

  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: mainOid,
    question: "Pick start branch",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };

  const sourceThread = threadContextRecord(
    { environmentId, threadId: ThreadId.make("source-implementation") },
    "Original implementation",
  );
  const handoffDiscussion: DiscussionInput = {
    ...discussion,
    handoff: { sourceRunId: "prior-discussion", sourceBranch: "feat/base" },
    chat: {
      ...discussion.chat!,
      materials: { attachments: [], context: { version: 1, records: [sourceThread] } },
    },
  };

  // 1. DiscussionImplementDialog: select feat/base -> updates OID preview + uncommitted reminder -> forwards baseRef + expectedStartOid.
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-impl"
            discussionInput={{ ...handoffDiscussion, handoff: { sourceRunId: "prior-discussion" } }}
            discussionTitle="Pick start branch"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-impl` },
    );

    await expect.element(page.getByText("(1111111)")).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await userEvent.click(page.getByRole("option", { name: "feat/base" }));

    await expect.element(page.getByText("(2222222)")).toBeVisible();
    await expect
      .element(
        page.getByText(/Uncommitted changes stay in your current workspace and are not moved/),
      )
      .toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.poll(() => startImplSpy.mock.calls.length).toBe(1);
    expect(startImplSpy.mock.calls[0]?.[1]?.input).toMatchObject({
      runId: "run-start-branch-impl",
      text: expect.stringContaining(formatComposerContextReference(sourceThread)),
      context: { records: expect.arrayContaining([sourceThread]) },
      workspace: "worktree",
      baseRef: "feat/base",
      expectedStartOid: featBaseOid,
    });
  }

  // 2. DiscussionAutopilotDialog: select feat/base -> shows delivery comparison target main (1111111) -> passes baseRef + expectedStartOid without overriding deliveryCompareBase.
  {
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionAutopilotDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            runId="run-start-branch-autopilot"
            discussionInput={handoffDiscussion}
            steps={[]}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            autopilotRecord={null}
            initialRuntimeMode="full-access"
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-autopilot` },
    );

    await expect.element(page.getByText("The branch has changed since handoff.")).toBeVisible();
    const includeSources = page.getByRole("checkbox", { name: "Include handoff references" });
    await expect.element(includeSources).toBeChecked();
    await userEvent.click(includeSources);
    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await userEvent.click(page.getByRole("option", { name: /main/ }));
    await expect.element(page.getByText("(1111111)")).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await userEvent.click(page.getByRole("option", { name: "feat/base" }));

    await expect.element(page.getByText("(2222222)")).toBeVisible();
    await expect.element(page.getByText(/Delivery comparison target:/)).toBeVisible();
    await expect.element(page.getByText("1111111")).toBeVisible();

    const pauseAfterStage = page.getByRole("checkbox", {
      name: "Pause before starting the next stage",
    });
    await expect.element(pauseAfterStage).not.toBeChecked();
    await userEvent.click(pauseAfterStage);
    await userEvent.click(page.getByRole("button", { name: "Start Autopilot" }));
    await expect.poll(() => updateDiscussionSpy.mock.calls.length).toBe(1);
    const startAction = updateDiscussionSpy.mock.calls[0]?.[1]?.input.action;
    expect(startAction).toMatchObject({
      _tag: "startAutopilot",
      pauseAfterStagePass: true,
      implementer: {
        workspace: "worktree",
        baseRef: "feat/base",
        expectedStartOid: featBaseOid,
        includeHandoffReferences: false,
      },
    });
    if (startAction && startAction._tag === "startAutopilot") {
      expect(startAction.implementer.deliveryCompareBase).toBeUndefined();
    }
  }

  // 3. Detached workspace HEAD with stale discussion baseRef: leaving Start branch on default
  // omits baseRef and passes expectedStartOid matching the detached HEAD preview (no OID drift).
  {
    const detachedOid = "3333333ccccccccccccccccccccccccccccccccc";
    const staleDiscussionBaseRef = "9999999ddddddddddddddddddddddddddddddddd";
    const detachedStartPointAtom = Atom.make(
      AsyncResult.success({
        source: "workspace_head" as const,
        branch: null,
        commitOid: detachedOid,
        dirty: false,
        isDetached: true,
        defaultBranch: "main",
        deliveryCompareRef: "main",
        deliveryCompareOid: mainOid,
      }),
    );
    const missingBranch = Atom.make(
      AsyncResult.success({ source: "unavailable", commitOid: null }),
    );
    _startPointSpy.mockImplementation(
      ({ input }) => (input.baseRef ? missingBranch : detachedStartPointAtom) as never,
    );

    await using _screen = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={staleDiscussionBaseRef}
            runId="run-start-branch-detached"
            discussionInput={handoffDiscussion}
            discussionTitle="Detached HEAD start"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-detached` },
    );

    await expect.element(page.getByText(/3333333/)).toBeVisible();
    await expect.element(page.getByText(/Handoff branch unavailable/)).toBeVisible();
    await expect.element(page.getByText(/detached HEAD/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.poll(() => startImplSpy.mock.calls.length).toBe(2);
    expect(startImplSpy.mock.calls[1]?.[1]?.input).toMatchObject({
      runId: "run-start-branch-detached",
      workspace: "worktree",
      expectedStartOid: detachedOid,
    });
    expect(startImplSpy.mock.calls[1]?.[1]?.input.baseRef).toBeUndefined();
  }

  // 4. P2-6: pending or unavailable/failed start-point preview disables submit in both dialogs
  // so baseRef is never submitted without expectedStartOid; switching to Current workspace unblocks.
  {
    const pendingAtom = Atom.make(AsyncResult.initial());
    _startPointSpy.mockImplementation(() => pendingAtom as never);
    await using _pendingImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-pending"
            discussionInput={discussion}
            discussionTitle="Pending start point"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-pending` },
    );
    await expect.element(page.getByText("Checking Git start point…")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeDisabled();
  }
  {
    const failedAtom = Atom.make(AsyncResult.fail(new Error("start point failed")));
    _startPointSpy.mockImplementation(() => failedAtom as never);
    await using _failedImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-failed"
            discussionInput={discussion}
            discussionTitle="Failed start point"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-failed` },
    );
    await expect
      .element(page.getByText("Could not verify the Git start point for this workspace."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeDisabled();
    // Switching to Current workspace unblocks submit cleanly.
    await userEvent.click(page.getByRole("button", { name: "Current workspace" }));
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeEnabled();
  }
  {
    const unavailableAtom = Atom.make(
      AsyncResult.success({
        source: "unavailable" as const,
        branch: null,
        commitOid: null,
        dirty: null,
        isDetached: false,
        defaultBranch: null,
        deliveryCompareRef: null,
        deliveryCompareOid: null,
      }),
    );
    _startPointSpy.mockImplementation(() => unavailableAtom as never);
    await using _unavailableAutopilot = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionAutopilotDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            runId="run-start-branch-autopilot-unavailable"
            discussionInput={discussion}
            steps={[]}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            autopilotRecord={null}
            initialRuntimeMode="full-access"
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-autopilot-unavailable` },
    );
    await expect
      .element(page.getByText("Could not verify the Git start point for this workspace."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start Autopilot" })).toBeDisabled();
  }

  // 5. P2-B: stale previousSuccess data alongside a query error STILL blocks submit in both dialogs,
  // and non-discussionMemberFork servers still enforce the start-point submit gate.
  {
    const staleSuccess = AsyncResult.success({
      source: "workspace_head" as const,
      branch: "main",
      commitOid: mainOid,
      dirty: false,
      isDetached: false,
      defaultBranch: "main",
      deliveryCompareRef: "main",
      deliveryCompareOid: mainOid,
    });
    const staleErrorAtom = Atom.make(
      AsyncResult.failure(Cause.fail(new Error("refresh failed")), {
        previousSuccess: Option.some(staleSuccess),
      }),
    );
    _startPointSpy.mockImplementation(() => staleErrorAtom as never);

    await using _staleImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-stale-error"
            discussionInput={discussion}
            discussionTitle="Stale error impl"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-stale-error` },
    );
    await expect
      .element(page.getByText("Could not verify the Git start point for this workspace."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeDisabled();

    await using _staleAutopilot = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionAutopilotDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            runId="run-start-branch-stale-error-ap"
            discussionInput={discussion}
            steps={[]}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            autopilotRecord={null}
            initialRuntimeMode="full-access"
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-stale-error-ap` },
    );
    await expect.element(page.getByRole("button", { name: "Start Autopilot" })).toBeDisabled();

    // Non-discussionMemberFork path also enforces start-point submit gate when preview fails.
    const legacyPresentationAtom = Atom.make({
      entry: {
        id: environmentId,
        enabled: true,
        pinned: false,
        target: { _tag: "PrimaryConnectionTarget" as const, label: "Local" },
      },
      connection: { phase: "connected" as const, error: null, traceId: null },
      serverConfig: {
        cwd: "/repo",
        keybindingsConfigPath: "/repo/keybindings.json",
        keybindings: [],
        issues: [],
        providers: dialogProviders.map((p) => p.snapshot),
        availableEditors: [],
        settings: DEFAULT_SERVER_SETTINGS,
        environment: {
          environmentId,
          label: "Local",
          platform: { os: "linux" as const, arch: "x64" },
          serverVersion: "0.1.17",
          capabilities: {},
        },
      },
    } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
    _presentationSpy.mockImplementation(() => legacyPresentationAtom);
    await using _legacyBlocked = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-legacy-blocked"
            discussionInput={discussion}
            discussionTitle="Legacy blocked impl"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-legacy-blocked` },
    );
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeDisabled();
    _presentationSpy.mockImplementation(() => presentationAtom);
  }

  // 6. P2-F: Start branch selector supports Load more branches (cursor pagination) and server-side query past 100 branches.
  {
    const branch102Oid = "4444444eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const page1Atom = Atom.make(
      AsyncResult.success({
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: 100,
        totalCount: 102,
        refs: [
          { name: "main", current: true, isDefault: true, worktreePath: "/repo" },
          { name: "feat/branch-001", current: false, isDefault: false, worktreePath: null },
        ],
      }),
    );
    const page2Atom = Atom.make(
      AsyncResult.success({
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 102,
        refs: [{ name: "feat/branch-101", current: false, isDefault: false, worktreePath: null }],
      }),
    );
    const search102Atom = Atom.make(
      AsyncResult.success({
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 1,
        refs: [{ name: "feat/branch-102", current: false, isDefault: false, worktreePath: null }],
      }),
    );
    _refsSpy.mockImplementation((target) => {
      if (target.input.query === "102") return search102Atom as never;
      if (target.input.cursor === 100) return page2Atom as never;
      return page1Atom as never;
    });
    const branch102StartPointAtom = Atom.make(
      AsyncResult.success({
        source: "selected_ref" as const,
        branch: "feat/branch-102",
        commitOid: branch102Oid,
        dirty: false,
        isDetached: false,
        defaultBranch: "main",
        deliveryCompareRef: "main",
        deliveryCompareOid: mainOid,
      }),
    );
    _startPointSpy.mockImplementation((target) =>
      target.input.baseRef === "feat/branch-102"
        ? (branch102StartPointAtom as never)
        : (defaultStartPointAtom as never),
    );

    await using _paginatedImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-102"
            discussionInput={discussion}
            discussionTitle="Paginated start branch"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-102` },
    );

    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await expect.element(page.getByRole("button", { name: "Load more branches" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Load more branches" }));
    await expect.element(page.getByRole("option", { name: "feat/branch-101" })).toBeVisible();

    const searchInput = page.getByRole("textbox", { name: "Search local branches" });
    await userEvent.fill(searchInput, "102");
    await expect.element(page.getByRole("option", { name: "feat/branch-102" })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "feat/branch-102" }));
    await expect.element(page.getByText("(4444444)")).toBeVisible();
  }

  // 7. P2-F sentinel collision: selecting a real Git branch literally named "__workspace_head__"
  // submits baseRef: "__workspace_head__" (never null/undefined).
  {
    const literalBranchOid = "5555555fffffffffffffffffffffffffffffffff";
    const literalRefsAtom = Atom.make(
      AsyncResult.success({
        isRepo: true,
        hasPrimaryRemote: false,
        nextCursor: null,
        totalCount: 2,
        refs: [
          { name: "main", current: true, isDefault: true, worktreePath: "/repo" },
          { name: "__workspace_head__", current: false, isDefault: false, worktreePath: null },
        ],
      }),
    );
    const literalStartPointAtom = Atom.make(
      AsyncResult.success({
        source: "selected_ref" as const,
        branch: "__workspace_head__",
        commitOid: literalBranchOid,
        dirty: false,
        isDetached: false,
        defaultBranch: "main",
        deliveryCompareRef: "main",
        deliveryCompareOid: mainOid,
      }),
    );
    _refsSpy.mockImplementation(() => literalRefsAtom as never);
    _startPointSpy.mockImplementation((target) =>
      target.input.baseRef === "__workspace_head__"
        ? (literalStartPointAtom as never)
        : (defaultStartPointAtom as never),
    );
    const callsBefore = startImplSpy.mock.calls.length;

    await using _sentinelBranchImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-start-branch-sentinel"
            discussionInput={discussion}
            discussionTitle="Literal sentinel branch"
            request={{ turn: 0 }}
            steps={[]}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-start-branch-sentinel` },
    );

    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await userEvent.click(page.getByRole("option", { name: "__workspace_head__" }));
    await expect.element(page.getByText("(5555555)")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.poll(() => startImplSpy.mock.calls.length).toBe(callsBefore + 1);
    expect(startImplSpy.mock.calls[callsBefore]?.[1]?.input).toMatchObject({
      runId: "run-start-branch-sentinel",
      baseRef: "__workspace_head__",
      expectedStartOid: literalBranchOid,
    });
  }

  // 8. NEW-P1-2: cleaned-up worktree thread is excluded from Continue choices so Implement defaults to New,
  // and NEW-P2-1: legacy non-discussionMemberFork worktree dispatch pins verified preview commitOid (not mutable branch name).
  {
    const cleanedImplThread = ThreadId.make("impl-cleaned-no-continue");
    const cleanedLinkStep: WorkflowStep = completedStep("impl-0", null, {
      threadId: cleanedImplThread,
      turn: 0,
      label: "Cleaned feature",
      member: 0,
      workspace: "worktree",
      linkedAt: "2026-06-01T10:02:00.000Z",
    });
    const legacyPresentationAtom = Atom.make({
      entry: {
        id: environmentId,
        enabled: true,
        pinned: false,
        target: { _tag: "PrimaryConnectionTarget" as const, label: "Local" },
      },
      connection: { phase: "connected" as const, error: null, traceId: null },
      serverConfig: {
        cwd: "/repo",
        keybindingsConfigPath: "/repo/keybindings.json",
        keybindings: [],
        issues: [],
        providers: dialogProviders.map((p) => p.snapshot),
        availableEditors: [],
        settings: DEFAULT_SERVER_SETTINGS,
        environment: {
          environmentId,
          label: "Local",
          platform: { os: "linux" as const, arch: "x64" },
          serverVersion: "0.1.17",
          capabilities: {},
        },
      },
    } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
    _presentationSpy.mockImplementation(() => legacyPresentationAtom);
    _refsSpy.mockImplementation(() => refsAtom as never);
    _startPointSpy.mockImplementation((target) =>
      target.input.baseRef === "feat/base"
        ? (selectedStartPointAtom as never)
        : (defaultStartPointAtom as never),
    );
    using legacyStartTurnSpy = vi
      .spyOn(threadEnvironment.startTurn, "run")
      .mockImplementation(() => Effect.void as never);

    await using _legacyCleanedImpl = await render(
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={mainOid}
            runId="run-cleaned-legacy-pin"
            discussionInput={discussion}
            discussionTitle="Cleaned continue + legacy pin"
            request={{ turn: 0 }}
            steps={[cleanedLinkStep]}
            threadsById={
              new Map([
                [
                  cleanedImplThread,
                  {
                    id: cleanedImplThread,
                    title: "Cleaned feature",
                    branch: "feat/cleaned",
                    worktreePath: null,
                    deletedAt: null,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    runtime: null,
                  },
                ],
              ])
            }
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>,
      { router: `/${environmentId}/host-thread?discussion=run-cleaned-legacy-pin` },
    );

    // NEW-P1-2: Cleaned-up worktree thread is excluded from Continue -> defaults to New ("Start implementation").
    await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Send revisions" }))
      .not.toBeInTheDocument();

    // NEW-P2-1: Selecting "feat/base" on legacy non-fork path pins prepareWorktree.baseBranch to featBaseOid (not "feat/base").
    await userEvent.click(page.getByRole("combobox", { name: "Start branch" }));
    await userEvent.click(page.getByRole("option", { name: "feat/base" }));
    await expect.element(page.getByText("(2222222)")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Start implementation" }));
    await expect.poll(() => legacyStartTurnSpy.mock.calls.length).toBe(1);
    expect(legacyStartTurnSpy.mock.calls[0]?.[1]?.input.bootstrap?.prepareWorktree).toMatchObject({
      projectCwd: "/repo",
      baseBranch: featBaseOid,
      requireWorktree: true,
    });
    _presentationSpy.mockImplementation(() => presentationAtom);
  }
});

it("renders bounded discussion history controls, preserves scroll on prepend, shows unloaded quote fallback, find hint, and outline jump", async () => {
  await page.viewport(1280, 800);
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const models = [{ model: "gemini-4-neon" }, { model: "gpt-5.4" }];
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Round 0 initial question",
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

  const turn0Steps: WorkflowStep[] = [
    completedStep("reply-0-0-0", "t-agy-0", "Round 0 agy reply\n".repeat(12)),
    completedStep("reply-0-0-1", "t-codex-0", "Round 0 codex reply\n".repeat(12)),
  ];
  const turn1Steps: WorkflowStep[] = [
    completedStep("message-1", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 1 earlier question",
      models,
    }),
    completedStep("reply-1-0-0", "t-agy-1", "Round 1 agy reply\n".repeat(12)),
    completedStep("reply-1-0-1", "t-codex-1", "Round 1 codex reply\n".repeat(12)),
  ];
  const tailSteps: WorkflowStep[] = [
    completedStep("message-2", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: ["reply-0-0-0"],
      question: "Round 2 tail question",
      models,
    }),
    completedStep("reply-2-0-0", "t-agy-2", "Round 2 agy reply"),
    completedStep("reply-2-0-1", "t-codex-2", "Round 2 codex reply"),
    completedStep("message-3", null, {
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Round 3 latest question",
      models,
    }),
    completedStep("reply-3-0-0", "t-agy-3", "Round 3 agy reply"),
    completedStep("reply-3-0-1", "t-codex-3", "Round 3 codex reply"),
  ];

  const turnIndex = [
    {
      turn: 0,
      visibility: "public" as const,
      scope: "public",
      automatic: false,
      questionPreview: "Round 0 initial question",
      startedAt: "2026-06-01T10:00:00.000Z",
      endedAt: "2026-06-01T10:01:00.000Z",
      replyCount: 2,
      hasSummary: false,
      isRunning: false,
    },
    {
      turn: 1,
      visibility: "public" as const,
      scope: "public",
      automatic: false,
      questionPreview: "Round 1 earlier question",
      startedAt: "2026-06-01T10:02:00.000Z",
      endedAt: "2026-06-01T10:03:00.000Z",
      replyCount: 2,
      hasSummary: false,
      isRunning: false,
    },
    {
      turn: 2,
      visibility: "public" as const,
      scope: "public",
      automatic: false,
      questionPreview: "Round 2 tail question",
      startedAt: "2026-06-01T10:04:00.000Z",
      endedAt: "2026-06-01T10:05:00.000Z",
      replyCount: 2,
      hasSummary: false,
      isRunning: false,
    },
    {
      turn: 3,
      visibility: "public" as const,
      scope: "public",
      automatic: false,
      questionPreview: "Round 3 latest question",
      startedAt: "2026-06-01T10:06:00.000Z",
      endedAt: "2026-06-01T10:07:00.000Z",
      replyCount: 2,
      hasSummary: false,
      isRunning: false,
    },
  ];

  const buildDetail = (
    loadedTurns: readonly number[],
    steps: WorkflowStep[],
  ): WorkflowRunDetail => ({
    run: {
      runId: "run-bounded-ui",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Bounded discussion UI",
      status: "waiting",
      detail: "message-4",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:07:00.000Z",
      endedAt: null,
    },
    steps,
    references: [],
    questions: [],
    discussion,
    discussionHistory: {
      totalTurns: 4,
      loadedTurns: [...loadedTurns],
      oldestLoadedTurn: loadedTurns[0] ?? null,
      hasMoreEarlier: loadedTurns.length < 4,
      turnIndex,
      memberLatestThreads: [],
    },
  });

  const onCollapseSpy = vi.fn();
  const onRetrySpy = vi.fn();
  const onLoadAllSpy = vi.fn();
  const onJumpSpy = vi.fn();

  function BoundedHarness({ initialError = null }: { readonly initialError?: unknown | null }) {
    const [expanded, setExpanded] = useState(false);
    const [earlierError, setEarlierError] = useState<unknown | null>(initialError);
    const detail = expanded
      ? buildDetail([0, 1, 2, 3], [...turn0Steps, ...turn1Steps, ...tailSteps])
      : buildDetail([2, 3], tailSteps);
    const allTimeline = discussionTimeline(discussion, detail.steps, detail.discussionHistory);
    const viewTimeline = discussionViewItems(allTimeline, null, discussion.participants.length);
    const sources = discussionSources(allTimeline, discussion.participants);
    const outline = discussionOutlineTurns(
      allTimeline,
      detail.steps,
      discussion.participants,
      detail.discussionHistory,
    );
    return (
      <SidebarProvider defaultOpen>
        <div className="flex h-[420px] w-full overflow-hidden">
          <div className="w-60 shrink-0 overflow-y-auto border-r p-2">
            <DiscussionTimelineNav
              turns={outline}
              members={discussion.participants}
              providers={providers}
              steps={detail.steps}
              runStartedAt={detail.run.startedAt}
              activeScope="public"
              activeTurn={3}
              onJump={onJumpSpy}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <DiscussionMessages
              environmentId={environmentId}
              data={detail}
              jumpToEnd={{ current: null }}
              timeline={viewTimeline}
              viewTimeline={viewTimeline}
              allTimeline={allTimeline}
              audience={null}
              onViewAudience={vi.fn()}
              sources={sources}
              onShare={vi.fn()}
              selectedQuotes={[]}
              labels={labels}
              providers={providers}
              options={options}
              onQuote={vi.fn()}
              onReply={vi.fn()}
              disabled={false}
              findOpen
              findQuery="tail"
              activeFindMatch={null}
              findNavigationId={0}
              findBar={
                <DiscussionFindBar
                  open
                  query="tail"
                  matchCount={1}
                  activeIndex={0}
                  navigationId={0}
                  focusRequestId={0}
                  onQueryChange={vi.fn()}
                  onNext={vi.fn()}
                  onPrevious={vi.fn()}
                  onClose={vi.fn()}
                  otherViews={[]}
                  members={discussion.participants}
                  onSelectAudience={vi.fn()}
                  hasUnloadedHistory={!expanded}
                  loadingHistory={false}
                  onLoadAllHistory={onLoadAllSpy}
                />
              }
              showScrollToBottom={false}
              onShowScrollToBottomChange={vi.fn()}
              historyView={{
                hasMoreEarlier: !expanded,
                unloadedEarlierCount: expanded ? 0 : 2,
                oldestLoadedTurn: expanded ? 0 : 2,
                nextBeforeTurn: expanded ? null : 2,
                totalTurnsInScope: 4,
                totalTurns: 4,
                expanded,
                loadingEarlier: false,
                earlierError,
                hasBoundedHistory: true,
              }}
              onLoadEarlier={() => {
                setEarlierError(null);
                setExpanded(true);
              }}
              onRetryLoadEarlier={() => {
                onRetrySpy();
                setEarlierError(null);
                setExpanded(true);
              }}
              onCollapseEarlier={() => {
                onCollapseSpy();
                setExpanded(false);
              }}
            />
          </div>
        </div>
      </SidebarProvider>
    );
  }

  await using screen = await render(<BoundedHarness initialError={new Error("offline")} />);

  // Unloaded cross-turn quote renders fallback instead of disappearing.
  await expect.element(screen.getByText("Quoted from an earlier round")).toBeVisible();
  // FindBar warns that search only covers loaded rounds and exposes Load all rounds.
  await expect.element(screen.getByText("Searching loaded rounds only")).toBeVisible();
  await screen.getByRole("button", { name: "Load all rounds" }).click();
  expect(onLoadAllSpy).toHaveBeenCalledTimes(1);
  // Outline shows unloaded Turn 0 from turnIndex and fires jump callback.
  await screen.getByRole("button", { name: /Round 0 initial question/ }).click();
  expect(onJumpSpy).toHaveBeenCalledWith(expect.objectContaining({ turn: 0, kind: "turn" }));

  // Error status + Retry and Load earlier divider are visible.
  await expect.element(screen.getByText("Could not load earlier rounds.")).toBeVisible();
  const loadEarlierBtn = screen.getByRole("button", { name: "Load earlier (2 rounds)" });
  await expect.element(loadEarlierBtn).toBeVisible();

  // Scroll up to the top (as a user reading the top to click Load earlier / Retry), capture Turn 2 offset, then click Retry.
  const scrollEl = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  scrollEl.scrollTop = 0;
  const turn2Before = screen.container.querySelector<HTMLElement>('[data-discussion-turn="2"]')!;
  const offsetBefore =
    turn2Before.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;

  await screen.getByRole("button", { name: "Retry" }).click();
  expect(onRetrySpy).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.container.querySelector<HTMLElement>('[data-discussion-turn="0"]')!)
    .toBeInTheDocument();

  // Scroll anchoring preserved Turn 2's relative viewport position after prepend.
  const turn2After = screen.container.querySelector<HTMLElement>('[data-discussion-turn="2"]')!;
  const offsetAfter = turn2After.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
  expect(scrollEl.scrollTop).toBeGreaterThan(100);
  expect(Math.abs(offsetAfter - offsetBefore)).toBeLessThan(8);

  // Reverse state: scroll back to top and click Collapse earlier rounds to reset to bounded tail.
  scrollEl.scrollTop = 0;
  const collapseBtn = screen.getByRole("button", { name: "Collapse earlier rounds" });
  await expect.element(collapseBtn).toBeVisible();
  await collapseBtn.click();
  expect(onCollapseSpy).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByRole("button", { name: "Load earlier (2 rounds)" }))
    .toBeVisible();
});

it("shows inherited context for private chat with only unloaded eligible independent replies and hides it for non-replying members", async () => {
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Independent round 0",
    mode: "chat",
    chat: {
      visibility: "independent",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
    },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const data: WorkflowRunDetail = {
    run: {
      runId: "run-indep-context",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Independent context",
      status: "waiting",
      detail: "message-2",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:02:00.000Z",
      endedAt: null,
    },
    steps: [],
    references: [],
    questions: [],
    discussion,
    discussionHistory: {
      totalTurns: 2,
      loadedTurns: [],
      oldestLoadedTurn: null,
      hasMoreEarlier: true,
      turnIndex: [
        {
          turn: 0,
          visibility: "independent",
          scope: "public",
          automatic: false,
          questionPreview: "Independent round 0",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:01:00.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
          independentReplyMembers: [0],
        },
      ],
      memberLatestThreads: [],
    },
  };
  const onLoadContext = vi.fn();

  // Member 0 (Antigravity) has 1 unloaded eligible independent turn and 0 public turns -> shows branch context + Show earlier.
  await using member0Screen = await render(
    <SidebarProvider defaultOpen>
      <DiscussionMessages
        environmentId={environmentId}
        data={data}
        jumpToEnd={{ current: null }}
        timeline={[]}
        viewTimeline={[]}
        allTimeline={[]}
        audience={[0]}
        onViewAudience={vi.fn()}
        sources={[]}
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
        onLoadEarlierContext={onLoadContext}
      />
    </SidebarProvider>,
  );
  const contextToggle = member0Screen.getByRole("button", {
    name: /Inherited context \(1 independent round from Antigravity\)/,
  });
  await expect.element(contextToggle).toBeVisible();
  await contextToggle.click();
  const showEarlierBtn = member0Screen.getByRole("button", { name: "Show earlier (1)" });
  await expect.element(showEarlierBtn).toBeVisible();
  await showEarlierBtn.click();
  expect(onLoadContext).toHaveBeenCalledTimes(1);

  // Member 1 (Codex) did NOT complete a valid reply in Turn 0 -> no inherited context banner.
  await using member1Screen = await render(
    <SidebarProvider defaultOpen>
      <DiscussionMessages
        environmentId={environmentId}
        data={data}
        jumpToEnd={{ current: null }}
        timeline={[]}
        viewTimeline={[]}
        allTimeline={[]}
        audience={[1]}
        onViewAudience={vi.fn()}
        sources={[]}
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
        onLoadEarlierContext={onLoadContext}
      />
    </SidebarProvider>,
  );
  await expect
    .element(member1Screen.getByRole("button", { name: /Inherited context/ }))
    .not.toBeInTheDocument();
});

it("resolves pending shares independently across out-of-order turns, scope switches, remove/re-add, and failure recovery", async () => {
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Root",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const makePageDetail = (turn: number, text: string): WorkflowRunDetail => ({
    run: {
      runId: "run-share-race",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Share race",
      status: "waiting",
      detail: "message-10",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:02:00.000Z",
      endedAt: null,
    },
    steps: [completedStep(`reply-${turn}-0-0`, `t-${turn}-0`, text)],
    references: [],
    questions: [],
    discussion,
  });

  const resolvers = new Map<
    number,
    Array<
      (
        res:
          | { readonly _tag: "Success"; readonly value: WorkflowRunDetail | null }
          | { readonly _tag: "Failure"; readonly cause: unknown },
      ) => void
    >
  >();
  const ensureTurnLoaded = vi.fn(
    (args: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly runId: string; readonly turn: number };
    }) =>
      new Promise<
        | { readonly _tag: "Success"; readonly value: WorkflowRunDetail | null }
        | { readonly _tag: "Failure"; readonly cause: unknown }
      >((resolve) => {
        const list = resolvers.get(args.input.turn) ?? [];
        list.push(resolve);
        resolvers.set(args.input.turn, list);
      }),
  );

  function PendingShareHarness() {
    const [scope, setScope] = useState("public");
    const state = usePendingDiscussionShareResolution({
      environmentId,
      activeRunId: "run-share-race",
      scope,
      sources: [],
      stepByName: new Map(),
      members: discussion.participants,
      discussionInput: discussion,
      canFetchMissing: true,
      ensureTurnLoaded,
    });
    return (
      <div>
        <button
          type="button"
          onClick={() => state.setSharesForScope("public", ["reply-2-0-0", "reply-3-0-0"])}
        >
          restore-two
        </button>
        <button type="button" onClick={() => setScope(scope === "public" ? "0" : "public")}>
          toggle-scope
        </button>
        <button type="button" onClick={() => state.setSharesForScope("public", ["reply-4-0-0"])}>
          add-turn4
        </button>
        <button
          type="button"
          onClick={() => state.setSharesForScope("public", ["reply-5-0-0", "reply-6-0-0"])}
        >
          add-interrupt-pair
        </button>
        <button type="button" onClick={() => state.setSharesForScope("public", ["reply-6-0-0"])}>
          remove-turn5
        </button>
        <button type="button" onClick={() => state.setSharesForScope("public", [])}>
          clear-public
        </button>
        <div data-testid="scope">{scope}</div>
        <div data-testid="blocked">{String(state.hasUnresolvedShares)}</div>
        <div data-testid="loading">{String(state.hasLoadingShares)}</div>
        <div data-testid="summary">
          {state.pendingShares
            .map((item) => `${item.id}:${item.status}:${item.source?.text ?? ""}`)
            .join("|")}
        </div>
      </div>
    );
  }

  await using screen = await render(<PendingShareHarness />);

  // 1. Out-of-order 2-source restore: Turn 2 resolves while Turn 3 is still in flight; Turn 3 must NOT be aborted.
  await screen.getByRole("button", { name: "restore-two" }).click();
  await expect.poll(() => resolvers.get(2)?.length ?? 0).toBe(1);
  await expect.poll(() => resolvers.get(3)?.length ?? 0).toBe(1);
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("true");

  resolvers.get(2)!.shift()!({
    _tag: "Success",
    value: makePageDetail(2, "Turn 2 text"),
  });
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent("reply-2-0-0:resolved:Turn 2 text|reply-3-0-0:loading:");

  // 2. Scope switch mid-fetch + return: switch to "0", resolve Turn 3, switch back -> Turn 3 is resolved, never stuck loading.
  await screen.getByRole("button", { name: "toggle-scope" }).click();
  await expect.element(screen.getByTestId("scope")).toHaveTextContent("0");
  resolvers.get(3)!.shift()!({
    _tag: "Success",
    value: makePageDetail(3, "Turn 3 text"),
  });
  await screen.getByRole("button", { name: "toggle-scope" }).click();
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent("reply-2-0-0:resolved:Turn 2 text|reply-3-0-0:resolved:Turn 3 text");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("false");

  // 3. Failure -> Remove -> Re-add -> Recovery succeeds cleanly.
  await screen.getByRole("button", { name: "add-turn4" }).click();
  await expect.poll(() => resolvers.get(4)?.length ?? 0).toBe(1);
  resolvers.get(4)!.shift()!({
    _tag: "Failure",
    cause: Cause.fail(new Error("offline")),
  });
  await expect.element(screen.getByTestId("summary")).toHaveTextContent("reply-4-0-0:failed:");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("true");

  await screen.getByRole("button", { name: "clear-public" }).click();
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("false");

  await screen.getByRole("button", { name: "add-turn4" }).click();
  await expect.poll(() => resolvers.get(4)?.length ?? 0).toBe(1);
  resolvers.get(4)!.shift()!({
    _tag: "Success",
    value: makePageDetail(4, "Turn 4 recovered"),
  });
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent("reply-4-0-0:resolved:Turn 4 recovered");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("false");

  // 4. Pure interrupt failure (e.g. WebSocket disconnect) alongside sibling completing normally:
  // Turn 5 must commit as "failed" (0 orphaned "loading" items), Turn 6 resolves, and remove + re-add recovers Turn 5.
  await screen.getByRole("button", { name: "add-interrupt-pair" }).click();
  await expect.poll(() => resolvers.get(5)?.length ?? 0).toBe(1);
  await expect.poll(() => resolvers.get(6)?.length ?? 0).toBe(1);
  await expect.element(screen.getByTestId("loading")).toHaveTextContent("true");

  resolvers.get(5)!.shift()!({
    _tag: "Failure",
    cause: Cause.interrupt(),
  });
  resolvers.get(6)!.shift()!({
    _tag: "Success",
    value: makePageDetail(6, "Turn 6 ok"),
  });
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent("reply-5-0-0:failed:|reply-6-0-0:resolved:Turn 6 ok");
  await expect.element(screen.getByTestId("loading")).toHaveTextContent("false");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("true");

  await screen.getByRole("button", { name: "remove-turn5" }).click();
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent("reply-6-0-0:resolved:Turn 6 ok");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("false");

  await screen.getByRole("button", { name: "add-interrupt-pair" }).click();
  await expect.poll(() => resolvers.get(5)?.length ?? 0).toBe(1);
  resolvers.get(5)!.shift()!({
    _tag: "Success",
    value: makePageDetail(5, "Turn 5 recovered after interrupt"),
  });
  await expect
    .element(screen.getByTestId("summary"))
    .toHaveTextContent(
      "reply-5-0-0:resolved:Turn 5 recovered after interrupt|reply-6-0-0:resolved:Turn 6 ok",
    );
  await expect.element(screen.getByTestId("loading")).toHaveTextContent("false");
  await expect.element(screen.getByTestId("blocked")).toHaveTextContent("false");
});

it("handles DiscussionImplementDialog historical member memory error + Retry + opt-out + custom-model unblocking", async () => {
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Root question",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const dialogProviders: ReadonlyArray<ProviderInstanceEntry> = providers.map((entry) => {
    const models: ReadonlyArray<ServerProviderModel> = (options.get(entry.instanceId) ?? []).map(
      (model) => ({
        slug: model.slug,
        name: model.name,
        isCustom: false,
        capabilities: null,
      }),
    );
    return {
      ...entry,
      models,
      snapshot: {
        ...entry.snapshot,
        models,
      },
    };
  });
  const presentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: {
        _tag: "PrimaryConnectionTarget" as const,
        environmentId,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
      },
    },
    routes: [],
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: dialogProviders.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: { discussionMemberFork: true },
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  const startPointAtom = Atom.make(
    AsyncResult.success({
      source: "workspace_head" as const,
      branch: "main",
      commitOid: "a".repeat(40),
    }),
  );
  const refsAtom = Atom.make(AsyncResult.success({ refs: [], nextCursor: null, totalCount: 0 }));
  const memoryStateAtom = Atom.make<AsyncResult.AsyncResult<WorkflowRunDetail, unknown>>(
    AsyncResult.fail(new Error("memory probe failed")),
  );
  const resolvedMemoryDetail: WorkflowRunDetail = {
    run: {
      runId: "run-hist-mem",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: "Historical memory",
      status: "waiting",
      detail: "message-21",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:21:00.000Z",
      endedAt: null,
    },
    steps: [],
    references: [],
    questions: [],
    discussion,
    discussionHistory: {
      totalTurns: 21,
      loadedTurns: [20],
      oldestLoadedTurn: 20,
      hasMoreEarlier: true,
      turnIndex: [],
      memberLatestThreads: [],
      memberMemoryThreads: [
        {
          member: 0,
          scope: "public",
          threadId: ThreadId.make("t-2-0"),
          environmentId,
          turn: 2,
          pass: 0,
          status: "completed",
          completedPublic: true,
        },
      ],
    },
  };
  const registry = AtomRegistry.make();
  let memoryRefreshCount = 0;
  const memoryAtom = Atom.readable((get) => get(memoryStateAtom)).pipe(
    Atom.withLabel("test:discussion-member-memory"),
  );
  const refreshableMemoryAtom = Object.assign(
    Object.create(Object.getPrototypeOf(memoryAtom)),
    memoryAtom,
    {
      refresh: () => {
        memoryRefreshCount += 1;
        registry.set(memoryStateAtom, AsyncResult.success(resolvedMemoryDetail));
      },
    },
  );

  using _presSpy = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockReturnValue(presentationAtom);
  using _spSpy = vi
    .spyOn(serverEnvironment, "discussionImplementationStartPoint")
    .mockReturnValue(startPointAtom as never);
  using _refsSpy = vi.spyOn(vcsEnvironment, "listRefs").mockReturnValue(refsAtom as never);
  using _memSpy = vi
    .spyOn(serverEnvironment, "discussionMemberMemory")
    .mockReturnValue(refreshableMemoryAtom as never);

  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <ToastProvider timeout={0}>
        <SharedTooltipProvider>
          <DiscussionImplementDialog
            environmentId={environmentId}
            projectId={ProjectId.make("project-1")}
            gitCwd="/repo"
            baseRef={"a".repeat(40)}
            runId="run-hist-mem"
            discussionInput={discussion}
            discussionTitle="Historical memory"
            request={{ turn: 12, preferredMember: 0 }}
            steps={[]}
            discussionHistory={{
              hasMoreEarlier: true,
              totalTurns: 21,
              memberLatestThreads: [
                {
                  member: 0,
                  scope: "public",
                  threadId: ThreadId.make("t-18-0"),
                  environmentId,
                  turn: 18,
                  pass: 0,
                  status: "completed",
                  completedPublic: true,
                },
              ],
            }}
            threadsById={new Map()}
            members={discussion.participants}
            activeMemberIndices={[0, 1]}
            selections={[
              { instanceId: agyInstanceId, model: "gemini-4-neon" },
              { instanceId: codexInstanceId, model: "gpt-5.4" },
            ]}
            providers={dialogProviders}
            visibleProviders={dialogProviders}
            options={options}
            pickerOptions={options}
            onClose={vi.fn()}
          />
        </SharedTooltipProvider>
      </ToastProvider>
    </RegistryContext.Provider>,
    { router: `/${environmentId}/host-thread?discussion=run-hist-mem` },
  );

  // 1. Error state: shows error + Retry and blocks new member implementation while inherit-memory is still desired.
  await expect
    .element(page.getByText("Could not verify discussion memory for this round."))
    .toBeVisible();
  const submitBtn = page.getByRole("button", { name: "Start implementation" });
  await expect.element(submitBtn).toBeDisabled();

  // 2. Explicit user opt-out unchecks memory and unblocks submission cleanly.
  const memoryLabel = page.getByText("Inherit Antigravity's discussion memory");
  await memoryLabel.click();
  await expect.element(submitBtn).toBeEnabled();

  // 3. Re-enabling memory restores error + Retry; clicking Retry recovers eligibility and enables submit.
  await memoryLabel.click();
  await expect.element(submitBtn).toBeDisabled();
  await page.getByRole("button", { name: "Retry" }).click();
  expect(memoryRefreshCount).toBe(1);
  await expect.element(submitBtn).toBeEnabled();
  await expect
    .element(page.getByText("Could not verify discussion memory for this round."))
    .not.toBeInTheDocument();
});

it("reconciles cached v1 summary to v2 (and strips deleted summary) before opening DiscussionImplementDialog when turnIndex advances", async () => {
  const discussion: DiscussionInput = {
    project: "project-1",
    baseRef: "a".repeat(40),
    question: "Root question",
    mode: "chat",
    chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    participants: [
      { name: "Antigravity", instanceId: agyInstanceId, model: "gemini-4-neon" },
      { name: "Codex", instanceId: codexInstanceId, model: "gpt-5.4" },
    ],
  };
  const dialogProviders: ReadonlyArray<ProviderInstanceEntry> = providers.map((entry) => {
    const models: ReadonlyArray<ServerProviderModel> = (options.get(entry.instanceId) ?? []).map(
      (model) => ({
        slug: model.slug,
        name: model.name,
        isCustom: false,
        capabilities: null,
      }),
    );
    return {
      ...entry,
      models,
      snapshot: {
        ...entry.snapshot,
        models,
      },
    };
  });
  const presentationAtom = Atom.make({
    entry: {
      id: environmentId,
      enabled: true,
      pinned: false,
      target: {
        _tag: "PrimaryConnectionTarget" as const,
        environmentId,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
      },
    },
    routes: [],
    connection: { phase: "connected" as const, error: null, traceId: null },
    serverConfig: {
      cwd: "/repo",
      keybindingsConfigPath: "/repo/keybindings.json",
      keybindings: [],
      issues: [],
      providers: dialogProviders.map((p) => p.snapshot),
      availableEditors: [],
      settings: DEFAULT_SERVER_SETTINGS,
      environment: {
        environmentId,
        label: "Local",
        platform: { os: "linux" as const, arch: "x64" },
        serverVersion: "0.1.17",
        capabilities: { discussionMemberFork: true },
      },
    },
  } as never) as unknown as ReturnType<typeof environmentPresentations.presentationAtom>;
  const startPointAtom = Atom.make(
    AsyncResult.success({
      source: "workspace_head" as const,
      branch: "main",
      commitOid: "a".repeat(40),
    }),
  );
  const refsAtom = Atom.make(AsyncResult.success({ refs: [], nextCursor: null, totalCount: 0 }));

  const baseRun: WorkflowRunDetail["run"] = {
    runId: "run-impl-reconcile",
    workflow: DISCUSSION_WORKFLOW,
    version: 1,
    title: "Implement reconcile",
    status: "waiting",
    detail: "message-20",
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:20:00.000Z",
    endedAt: null,
  };
  const v1SummaryStep = {
    ...completedStep("summary-0", "sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Stale v1 summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "Stale v1 summary prose",
    }),
    endedAt: "2026-06-01T10:00:20.000Z",
  };
  const v2SummaryStep = {
    ...completedStep("summary-0", "sum-0", {
      member: 1,
      model: "gpt-5.4",
      headline: "Fresh v2 summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "Fresh v2 reconciled summary prose",
    }),
    endedAt: "2026-06-01T10:00:40.000Z",
  };
  const baseSteps: ReadonlyArray<WorkflowStep> = [
    completedStep("reply-0-0-0", "t-0-0", "Round 0 reply"),
    v1SummaryStep,
  ];
  const turn19Entry = {
    turn: 19,
    visibility: "public" as const,
    scope: "public",
    automatic: false,
    questionPreview: "Latest round",
    startedAt: "2026-06-01T10:19:00.000Z",
    endedAt: "2026-06-01T10:19:30.000Z",
    replyCount: 1,
    hasSummary: false,
    isRunning: false,
  };
  const cachedV1WithV2Index: WorkflowRunDetail = {
    run: baseRun,
    steps: baseSteps,
    references: [],
    questions: [],
    discussion,
    discussionHistory: {
      totalTurns: 20,
      loadedTurns: [0, 19],
      oldestLoadedTurn: 0,
      hasMoreEarlier: true,
      turnIndex: [
        {
          turn: 0,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Root question",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:00:30.000Z",
          replyCount: 1,
          hasSummary: true,
          summaryStatus: "completed",
          summaryUpdatedAt: "2026-06-01T10:00:40.000Z",
          isRunning: false,
        },
        turn19Entry,
      ],
      memberLatestThreads: [],
    },
  };
  const cachedV1WithDeletedIndex: WorkflowRunDetail = {
    ...cachedV1WithV2Index,
    discussionHistory: {
      ...cachedV1WithV2Index.discussionHistory!,
      turnIndex: [
        {
          turn: 0,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Root question",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:00:30.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
        },
        turn19Entry,
      ],
    },
  };
  const reconciledV2Detail: WorkflowRunDetail = {
    ...cachedV1WithV2Index,
    steps: [completedStep("reply-0-0-0", "t-0-0", "Round 0 reply"), v2SummaryStep],
  };
  const deletedReconciledDetail: WorkflowRunDetail = {
    ...cachedV1WithDeletedIndex,
    steps: [completedStep("reply-0-0-0", "t-0-0", "Round 0 reply")],
  };

  vi.spyOn(environmentPresentations, "presentationAtom").mockImplementation(() => presentationAtom);
  vi.spyOn(serverEnvironment, "discussionImplementationStartPoint").mockImplementation(
    () => startPointAtom as never,
  );
  vi.spyOn(vcsEnvironment, "listRefs").mockImplementation(() => refsAtom as never);
  vi.spyOn(serverEnvironment, "discussionMemberMemory").mockImplementation(
    () => Atom.make(AsyncResult.success(reconciledV2Detail)) as never,
  );

  type EnsureResult =
    | { readonly _tag: "Success"; readonly value: WorkflowRunDetail | null }
    | { readonly _tag: "Failure"; readonly cause: unknown };
  const pendingResolvers: Array<(result: EnsureResult) => void> = [];
  const ensureCalls: Array<{ runId: string; turn: number; forceReload?: boolean | undefined }> = [];
  const ensureTurnLoaded = (args: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly runId: string;
      readonly turn: number;
      readonly forceReload?: boolean | undefined;
    };
  }) =>
    new Promise<EnsureResult>((resolve) => {
      ensureCalls.push(args.input);
      pendingResolvers.push(resolve);
    });

  const registry = AtomRegistry.make();

  function ImplementReconcileHarness({ detail }: { readonly detail: WorkflowRunDetail }) {
    const [request, setRequest] = useState<{
      readonly turn: number;
      readonly summaryMarkdown: string | null;
    } | null>(null);
    const [failedCount, setFailedCount] = useState(0);
    const allTimeline = discussionTimeline(discussion, detail.steps, detail.discussionHistory);
    return (
      <RegistryContext.Provider value={registry}>
        <ToastProvider timeout={0}>
          <SharedTooltipProvider>
            <SidebarProvider defaultOpen>
              <div data-testid="implement-failed-count">{failedCount}</div>
              <div className="flex h-[520px] w-full flex-col overflow-hidden">
                <DiscussionMessages
                  environmentId={environmentId}
                  data={detail}
                  jumpToEnd={{ current: null }}
                  timeline={allTimeline}
                  viewTimeline={allTimeline}
                  allTimeline={allTimeline}
                  audience={null}
                  onViewAudience={vi.fn()}
                  sources={[]}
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
                  canUpdate
                  canImplement
                  onImplementTurn={(turn, knownSummaryMarkdown) => {
                    void resolveDiscussionImplementSummary({
                      environmentId,
                      runId: detail.run.runId,
                      data: detail,
                      targetTurn: turn,
                      knownSummaryMarkdown,
                      formatSummaryMarkdown: (summary) =>
                        summary ? (summary.markdown ?? summary.headline) : null,
                      ensureTurnLoaded,
                    }).then((resolved) => {
                      if (!resolved.ok) {
                        setFailedCount((count) => count + 1);
                        return;
                      }
                      setRequest({ turn, summaryMarkdown: resolved.summaryMarkdown });
                    });
                  }}
                />
              </div>
              {request ? (
                <DiscussionImplementDialog
                  environmentId={environmentId}
                  projectId={ProjectId.make("project-1")}
                  gitCwd="/repo"
                  baseRef={"a".repeat(40)}
                  runId={detail.run.runId}
                  discussionInput={discussion}
                  discussionTitle={detail.run.title}
                  request={request}
                  steps={detail.steps}
                  discussionHistory={detail.discussionHistory}
                  threadsById={new Map()}
                  members={discussion.participants}
                  activeMemberIndices={[0, 1]}
                  selections={[
                    { instanceId: agyInstanceId, model: "gemini-4-neon" },
                    { instanceId: codexInstanceId, model: "gpt-5.4" },
                  ]}
                  providers={dialogProviders}
                  visibleProviders={dialogProviders}
                  options={options}
                  pickerOptions={options}
                  onClose={() => setRequest(null)}
                />
              ) : null}
            </SidebarProvider>
          </SharedTooltipProvider>
        </ToastProvider>
      </RegistryContext.Provider>
    );
  }

  await using screen = await render(<ImplementReconcileHarness detail={cachedV1WithV2Index} />, {
    router: `/${environmentId}/host-thread?discussion=run-impl-reconcile`,
  });

  // 1. Click real Implement button on Turn 0's cached v1 summary card while turnIndex has advanced to v2:
  // dialog must wait for deferred ensureTurnLoaded (never open prematurely with v1), then display v2 prose.
  await screen.getByRole("button", { name: "Implement…" }).click();
  await expect.poll(() => ensureCalls.length).toBe(1);
  expect(ensureCalls[0]).toEqual({ runId: baseRun.runId, turn: 0 });
  await expect
    .element(page.getByRole("button", { name: "Start implementation" }))
    .not.toBeInTheDocument();

  pendingResolvers.shift()!({ _tag: "Success", value: reconciledV2Detail });
  await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeVisible();
  const briefBoxV2 = page.getByRole("textbox").element() as HTMLTextAreaElement;
  expect(briefBoxV2.value).toContain("Fresh v2 reconciled summary prose");
  expect(briefBoxV2.value).not.toContain("Stale v1 summary prose");

  // Close dialog before testing deleted-summary reconciliation.
  await page.getByRole("button", { name: "Cancel" }).click({ force: true });
  await expect
    .element(page.getByRole("button", { name: "Start implementation" }))
    .not.toBeInTheDocument();

  // 2. Real server deletion metadata (hasSummary: false, summaryStatus: undefined) while cached step still holds v1:
  // clicking Implement reconciles, clears stale v1, and opens cleanly without v1 prose.
  await screen.rerender(<ImplementReconcileHarness detail={cachedV1WithDeletedIndex} />);
  await screen.getByRole("button", { name: "Implement…" }).click();
  await expect.poll(() => ensureCalls.length).toBe(2);
  expect(ensureCalls[1]).toEqual({ runId: baseRun.runId, turn: 0 });

  pendingResolvers.shift()!({ _tag: "Success", value: deletedReconciledDetail });
  await expect.element(page.getByRole("button", { name: "Start implementation" })).toBeVisible();
  const briefBoxDeleted = page.getByRole("textbox").element() as HTMLTextAreaElement;
  expect(briefBoxDeleted.value).toContain("Implement the agreed approach from the discussion.");
  expect(briefBoxDeleted.value).not.toContain("Stale v1 summary prose");

  // 3. Failure from ensureTurnLoaded keeps dialog closed (never falls back to stale v1).
  await page.getByRole("button", { name: "Cancel" }).click({ force: true });
  await expect
    .element(page.getByRole("button", { name: "Start implementation" }))
    .not.toBeInTheDocument();

  await screen.rerender(<ImplementReconcileHarness detail={cachedV1WithV2Index} />);
  await screen.getByRole("button", { name: "Implement…" }).click();
  await expect.poll(() => ensureCalls.length).toBe(3);
  pendingResolvers.shift()!({
    _tag: "Failure",
    cause: Cause.fail(new Error("summary out of date")),
  });
  await expect.element(screen.getByTestId("implement-failed-count")).toHaveTextContent("1");
  await expect
    .element(page.getByRole("button", { name: "Start implementation" }))
    .not.toBeInTheDocument();
});

it("opens code and media file links from round summary cards through the hosted route thread", async () => {
  const hostRef = scopeThreadRef(environmentId, ThreadId.make("host-thread"));
  const summaryStepRef = scopeThreadRef(environmentId, ThreadId.make("workflow:summary-0"));
  using _hosted = { [Symbol.dispose]: hostRightPanel(summaryStepRef, hostRef) };

  const fixture = makeOpenFloorFixture([
    completedStep("summary-0", summaryStepRef.threadId, {
      instanceId: "antigravity",
      author: "gemini-4-neon",
      model: "gemini-4-neon",
      headline: "Summary with files",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: [
        "- Script: [build_previews.py](file:///C:/worktrees/discussion-1/tools/build_previews.py:18)",
        "- Video: [preview.mp4](file:///C:/worktrees/discussion-1/docs/preview.mp4)",
      ].join("\n"),
    }),
  ]);
  const allTimeline = discussionTimeline(fixture.data.discussion!, fixture.data.steps);
  const sources = discussionSources(allTimeline, fixture.data.discussion!.participants);
  const openedLinks: Array<{
    readonly hostThreadId: string;
    readonly path: string;
    readonly line: number | undefined;
  }> = [];

  await using screen = await render(
    <FileLinkOpenerContext
      value={(ref, relativePath, line) => {
        openedLinks.push({
          hostThreadId: rightPanelHostRef(ref).threadId,
          path: relativePath,
          line,
        });
      }}
    >
      {renderView({ data: fixture.data, allTimeline, sources }, null, {
        workspaceRoot: "E:/myproject/game",
        hostThreadRef: hostRef,
      })}
    </FileLinkOpenerContext>,
  );

  await screen.getByRole("link", { name: /build_previews\.py/i }).click();
  await expect.poll(() => openedLinks.length).toBe(1);
  expect(openedLinks[0]).toEqual({
    hostThreadId: "host-thread",
    path: "C:/worktrees/discussion-1/tools/build_previews.py",
    line: 18,
  });

  await expect.element(screen.getByRole("link", { name: /preview\.mp4/i })).toBeVisible();
});
