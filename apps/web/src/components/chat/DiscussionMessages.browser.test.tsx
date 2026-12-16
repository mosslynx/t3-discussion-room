import {
  DISCUSSION_WORKFLOW,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type DiscussionInput,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { discussionSources, discussionTimeline, discussionViewItems } from "./discussion.logic";
import { DiscussionMessages } from "./DiscussionMessages";
import type { Audience } from "./DiscussionShare";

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
