import {
  DiscussionStartInput,
  EnvironmentId,
  ProviderInstanceId,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  discussionInput,
  discussionMentionedSkills,
  discussionMentions,
  discussionTimeline,
  discussionTurnItems,
  discussionStreamText,
  discussionSources,
  shareSelection,
  discussionRounds,
  toggleDiscussionModel,
  discussionViewItems,
  discussionPublicBackground,
  discussionBranchSummaries,
  discussionSearchItems,
  discussionReplyTo,
  independentTurnState,
  discussionRunningScopes,
  discussionStepEnvironmentId,
  discussionPlainSummary,
  discussionWorkLabel,
  discussionDisplayTitle,
} from "./discussion.logic";

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "a" };
const agy = { instanceId: ProviderInstanceId.make("agy"), model: "b" };
const other = { instanceId: codex.instanceId, model: "c" };
const names = new Map([
  [codex.instanceId, "Codex"],
  [agy.instanceId, "AGY"],
]);
const question = "  第一行\n  What do you think?  ";
const sha = "a".repeat(40);
const participants = [codex, agy, other];
const input = discussionInput("project", sha, question, "host", participants, names)!;

function step(name: string, threadId: string | null, result: WorkflowStep["result"]): WorkflowStep {
  return {
    name,
    threadId,
    result,
    kind: threadId === null ? "ask" : "agent",
    status: "completed",
    attempts: 1,
    environmentId: null,
    said: null,
    detail: null,
    startedAt: "",
    endedAt: "",
  };
}

describe("multi-agent discussion", () => {
  it("removes discussion worktree names from activity labels while keeping file paths", () => {
    const path = "C:\\work\\discussion-ad4c137707d1-7b13a4aa0705da14\\";
    const name = "discussion-ad4c137707d1-7b13a4aa0705da14";
    expect(discussionWorkLabel(`Read ${name}/src/a.ts and ${name}\\src\\b.ts`, path)).toBe(
      "Read src/a.ts and src\\b.ts",
    );
    expect(discussionWorkLabel(`Read ${name}/src/a.ts`, path)).toBe("Read src/a.ts");
    expect(discussionWorkLabel(`Read ${name}\\src\\a.ts`, path)).toBe("Read src\\a.ts");
    expect(discussionWorkLabel(`Read ${name.toUpperCase()}/src/a.ts`, path)).toBe("Read src/a.ts");
    expect(discussionWorkLabel(`Read ${name}`, path)).toBe(`Read ${name}`);
    expect(discussionWorkLabel("Read src/a.ts", undefined)).toBe("Read src/a.ts");
  });

  it("keeps discussion titles concise and preserves short questions", () => {
    expect(
      discussionDisplayTitle(
        "比较这两种实现方式是否适合当前架构？然后继续补充更多背景与实现细节以便团队讨论并说明迁移计划与风险控制措施",
      ),
    ).toBe("比较这两种实现方式是否适合当前架构？");
    expect(discussionDisplayTitle("Compare approaches")).toBe("Compare approaches");
    expect(discussionDisplayTitle("Should we use SQLite?")).toBe("Should we use SQLite?");
    expect(discussionDisplayTitle("@Codex @AGY: Compare the available approaches carefully")).toBe(
      "Compare the available approaches carefully",
    );
    expect(
      discussionDisplayTitle("A very long question with no punctuation before the cutoff", 24),
    ).toBe("A very long question…");
  });

  it("strips Markdown and paths from reply summaries without damaging identifiers", () => {
    expect(
      discussionPlainSummary(
        "# **Ready** [open](file:///C:/Users/me/a.ts) ![diagram](image.png) `foo_bar.ts` foo_bar.ts ~~old~~ *new*\n> - next",
      ),
    ).toBe("Ready open diagram foo_bar.ts foo_bar.ts old new next");
    expect(
      discussionPlainSummary("```ts\nconst x = 1;\n```\n* __bold__  _italic_\tfoo_bar_baz"),
    ).toBe("const x = 1; bold italic foo_bar_baz");
  });

  it("keeps progress in the current member turn and never streams a prompt or partial pass", () => {
    const row = (threadId: string, runId: string | null, type = "assistant_message") => ({
      item: { threadId, runId, type },
    });
    const work = row("one", "next", "command_execution");
    const reply = row("one", "next");
    const rows = [
      row("one", "prior"),
      row("two", "next"),
      row("one", null),
      row("one", "next", "user_message"),
      work,
      reply,
    ];
    expect(discussionTurnItems(rows, "one", "next")).toEqual([work, reply]);
    for (const chunk of [" [", "[[PAS", "[[PASS]]\n"]) expect(discussionStreamText(chunk)).toBe("");
    expect(discussionStreamText("[Design](notes.md)")).toBe("[Design](notes.md)");
  });

  it("shares only selected posts, stays in one audience and never relays nested shares", () => {
    const models = participants.map(({ model }) => ({ model }));
    const privatePost = {
      visibility: "single",
      recipients: [0],
      automatic: false,
      quotes: [],
    } as const;
    const timeline = discussionTimeline({ ...input, mode: "chat", chat: privatePost }, [
      step("reply-0-0-0", "one", "first private response"),
      step("message-1", null, {
        ...privatePost,
        models,
        question: "other private question",
        recipients: [1],
      }),
      step("reply-1-0-1", "two", "other private response"),
      step("message-2", null, {
        ...privatePost,
        models,
        question: "second question",
        shares: ["reply-1-0-1"],
      }),
      step("reply-2-0-0", "one", "second private response"),
      step("message-3", null, {
        ...privatePost,
        models,
        visibility: "group",
        audience: [1, 2],
        recipients: [1, 2],
        shareOnly: true,
        shares: ["reply-0-0-0"],
        question: "FYI",
      }),
    ]);
    const sources = discussionSources(timeline, input.participants);
    const anchor = sources.find((source) => source.id === "reply-2-0-0")!;
    expect(shareSelection(sources, anchor, "one")).toEqual(["reply-2-0-0"]);
    expect(shareSelection(sources, anchor, "pair")).toEqual(["message-2", "reply-2-0-0"]);
    expect(shareSelection(sources, anchor, "all")).toEqual([
      "message-0",
      "reply-0-0-0",
      "message-2",
      "reply-2-0-0",
    ]);
    expect(timeline[3]?.replies).toEqual([]);
  });
  it("routes only leading mentions, distinguishing similar names without falling back to everyone", () => {
    expect(discussionMentions("  @codex (2)，@AGY @agy 观点？", input.participants)).toEqual([
      2, 1,
    ]);
    expect(discussionMentions("What about @Codex?", input.participants)).toEqual([]);
    expect(discussionMentions("@CodexX who?", input.participants)).toBeNull();
    expect(discussionMentions("@Codex @typo", input.participants)).toBeNull();
  });

  it("detects skill mentions across punctuation and Chinese text without partial matches", () => {
    const skills = [{ name: "code-review" }, { name: "plan" }];
    for (const question of ["$code-review，帮我看看", "使用$code-review检查", "($code-review)"]) {
      expect(discussionMentionedSkills(question, skills).map(({ name }) => name)).toEqual([
        "code-review",
      ]);
    }
    expect(discussionMentionedSkills("$code-review-extra", skills)).toEqual([]);
    expect(discussionMentionedSkills("foo$code-review", skills)).toEqual([]);
  });

  it("restores private, independent and public posts with their original models, quotes and follow-ups", () => {
    const initial = discussionInput(
      "project",
      sha,
      question,
      "chat",
      [{ ...codex, options: [{ id: "effort", value: "high" }] }, agy, other],
      names,
    )!;
    const models = [{ model: "updated" }, { model: "b" }, { model: "c" }];
    const post = {
      question: "  next  ",
      models,
      visibility: "independent",
      recipients: [0, 2],
      automatic: false,
      quotes: [],
    };
    const timeline = discussionTimeline(
      { ...initial, chat: { visibility: "single", recipients: [1], automatic: false, quotes: [] } },
      [
        step("reply-2-2-0", "a", "automatic 2"),
        step("message-2", null, {
          ...post,
          visibility: "public",
          recipients: [1],
          automatic: true,
          quotes: ["reply-1-0-2"],
        }),
        step("reply-1-0-2", "c", "answer"),
        step("message-1", null, post),
        step("reply-2-1-2", "c", "automatic 1"),
        { ...step("message-3", null, null), status: "running" },
      ],
    );
    expect(timeline.map((row) => row.message.visibility)).toEqual([
      "single",
      "independent",
      "public",
    ]);
    expect(timeline[0]?.message.models[0]).toMatchObject({
      model: "a",
      options: [{ id: "effort", value: "high" }],
    });
    expect(timeline[1]?.message).toEqual(post);
    expect(timeline[1]?.replies[1]?.step?.result).toBe("answer");
    expect(timeline[2]?.message.quotes).toEqual(["reply-1-0-2"]);
    expect(timeline[2]?.replies.map((reply) => reply.member)).toEqual([1, 2, 0]);
  });

  it("restores the actual speaker after an open-floor handoff and hides a pass", () => {
    const meeting = discussionInput("project", sha, question, "chat", participants, names)!;
    const timeline = discussionTimeline(
      {
        ...meeting,
        chat: {
          visibility: "public",
          recipients: [0, 1, 2],
          automatic: true,
          followUps: 3,
          quotes: [],
        },
      },
      [
        step("reply-0-1-0", "a", "More context"),
        step("reply-0-2-2", "c", "  [[PASS]]\n"),
        step("reply-0-3-1", "b", "A different point"),
      ],
    );
    expect(timeline[0]?.replies.map((reply) => reply.member)).toEqual([0, 1, 2, 0, 1]);
    expect(discussionSources(timeline, meeting.participants).map((item) => item.id)).toEqual([
      "message-0",
      "reply-0-1-0",
      "reply-0-3-1",
    ]);
  });

  it("partitions discussion views, public background, branches and cross-view search", () => {
    const models = participants.map(({ model }) => ({ model }));
    const base = { models, automatic: false, quotes: [] as string[] };
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { ...base, visibility: "public", recipients: [0, 1, 2] },
      },
      [
        step("message-1", null, {
          ...base,
          visibility: "single",
          recipients: [0],
          question: "private hit",
        }),
        step("message-2", null, {
          ...base,
          visibility: "group",
          audience: [0, 1],
          recipients: [0, 1],
          question: "group hit",
        }),
        step("message-3", null, {
          ...base,
          visibility: "independent",
          recipients: [0, 1],
          question: "independent",
        }),
        step("message-4", null, {
          ...base,
          visibility: "independent",
          audience: [0, 1],
          recipients: [0, 1],
          question: "scoped independent",
        }),
      ],
    );
    expect(discussionViewItems(timeline, null, 3).map(({ turn }) => turn)).toEqual([0, 3]);
    expect(discussionViewItems(timeline, [0], 3).map(({ turn }) => turn)).toEqual([1]);
    expect(discussionViewItems(timeline, [0, 1], 3).map(({ turn }) => turn)).toEqual([2, 4]);
    expect(discussionPublicBackground(timeline).map(({ turn }) => turn)).toEqual([0]);
    expect(discussionBranchSummaries(timeline, 3)).toEqual([
      { audience: [0], count: 1 },
      { audience: [0, 1], count: 2 },
    ]);
    expect(
      discussionSearchItems(timeline, discussionSources(timeline, input.participants), "hit").map(
        ({ turn }) => turn,
      ),
    ).toEqual([1, 2]);
  });

  it("derives the reply target for an open-floor follow-up", () => {
    const replies = [
      { name: "reply-0-0-0", member: 0, step: step("reply-0-0-0", "a", "first") },
      { name: "reply-0-1-1", member: 1, step: step("reply-0-1-1", "b", "@Codex consider this") },
      { name: "reply-0-2-2", member: 2, step: step("reply-0-2-2", "c", "another point") },
    ];
    expect(discussionReplyTo(replies[0]!, 0, replies, input.participants)).toBeNull();
    expect(discussionReplyTo(replies[1]!, 1, replies, input.participants)).toBe("Codex");
    expect(discussionReplyTo(replies[2]!, 2, replies, input.participants)).toBe("AGY");
  });

  it("collapses finished independent cards after sharing or a later turn", () => {
    const finishedReplies = [
      { step: step("reply-0-0-0", "a", "answer A") },
      { step: step("reply-0-0-1", "b", "answer B") },
    ];
    expect(independentTurnState(finishedReplies, 0, false)).toMatchObject({
      finished: true,
      collapsed: false,
      total: 2,
    });
    expect(independentTurnState(finishedReplies, 1, false).collapsed).toBe(true);
    expect(independentTurnState(finishedReplies, 0, true).collapsed).toBe(true);
    expect(
      independentTurnState([{ step: { ...finishedReplies[0]!.step!, status: "running" } }], 0, true)
        .collapsed,
    ).toBe(false);
  });

  it("uses the discussion environment for legacy steps and reports active reply scopes", () => {
    const active = { ...step("reply-0-0-0", "thread", "partial"), status: "running" as const };
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "single", recipients: [0], automatic: false, quotes: [] },
      },
      [active],
    );
    expect(discussionStepEnvironmentId(null, EnvironmentId.make("discussion-env"))).toBe(
      "discussion-env",
    );
    expect(discussionRunningScopes(timeline, participants.length, true)).toEqual(new Set(["0"]));
    expect(discussionRunningScopes(timeline, participants.length, false)).toEqual(new Set());
  });

  it("retains the exact question and distinguishes models on one instance without sending provider options", () => {
    const selected = toggleDiscussionModel(toggleDiscussionModel([codex, agy], other), codex);
    expect(selected).toEqual([agy, other]);
    const decode = Schema.decodeUnknownSync(DiscussionStartInput);
    const wire = decode({ idempotencyKey: "once", discussion: input });
    expect(wire.discussion.question).toBe(question);
    expect(wire.discussion.runtimeMode).toBeUndefined();
    const withMode = discussionInput(
      "project",
      sha,
      question,
      "chat",
      participants,
      names,
      "full-access",
    )!;
    const timeline = discussionTimeline(
      {
        ...withMode,
        chat: {
          visibility: "public",
          recipients: [0, 1],
          automatic: false,
          quotes: [],
        },
      },
      [
        step("message-1", null, {
          visibility: "public",
          recipients: [0, 1],
          automatic: false,
          runtimeMode: "auto",
          quotes: [],
          question: "next",
          models: participants.map(({ model }) => ({ model })),
        }),
      ],
    );
    expect(timeline.map((row) => row.message.runtimeMode)).toEqual(["full-access", "auto"]);
    expect(wire.discussion.participants.map((item) => item.name)).toEqual([
      "Codex",
      "AGY",
      "Codex (2)",
    ]);
    expect(discussionInput("project", sha, question, "host", [codex], names)).toBeNull();
    expect(discussionInput("project", sha, question, "host", selected, new Map())).toBeNull();
    expect(discussionInput("project", sha, "   ", "host", selected, names)).toBeNull();
    expect(() =>
      decode({ idempotencyKey: "once", discussion: { ...input, baseRef: "HEAD" } }),
    ).toThrow();
  });

  it("keeps authors aligned when replies arrive out of order and only the second participant responds", () => {
    const first = [
      step("first-1", "b", "reply B"),
      step("first-0", "a", "reply A"),
      step("first-2", "c", "reply C"),
    ];
    const waiting = discussionRounds(input, first);
    expect(waiting.first.map((row) => row.step?.result)).toEqual(["reply A", "reply B", "reply C"]);
    expect(waiting.second).toEqual([]);
    expect(
      discussionRounds(input, [...first, step("publish", null, { choice: "Finish" })]).second,
    ).toEqual([]);
    const peer = step("second-0", "b", "Revised");
    const single = discussionRounds(input, [
      ...first,
      step("publish", null, { choice: "Only AGY" }),
      peer,
    ]);
    expect(single.second).toEqual([{ participant: input.participants[1], step: peer }]);
    const all = discussionRounds({ ...input, mode: "automatic" }, [
      ...first,
      step("second-1", "b", "B2"),
    ]);
    expect(all.second.map((row) => row.step?.result)).toEqual([undefined, "B2", undefined]);
  });
});
