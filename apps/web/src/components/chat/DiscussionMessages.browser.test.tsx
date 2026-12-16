import {
  DISCUSSION_WORKFLOW,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type DiscussionInput,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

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

function renderView(fixture: ReturnType<typeof makeFixture>, audience: Audience) {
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
    />
  );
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
