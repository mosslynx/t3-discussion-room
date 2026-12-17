import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import {
  DISCUSSION_WORKFLOW,
  DiscussionStartInput,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  discussionMemberStep,
  discussionProjectTag,
  resolveDiscussionRoster,
  type DiscussionMessage,
  type ServerProvider,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  DISCUSSION_NEW_PARAM,
  appendDiscussionDraftQuotes,
  collectSidebarDiscussions,
  createDiscussionDraftQuote,
  discussionActiveMemberSummaries,
  discussionBranchContext,
  discussionCollapsibleProcessState,
  discussionCompactableMembers,
  discussionCompactMemberTarget,
  discussionDefaultSummaryMember,
  discussionFindResult,
  discussionFindRevealTargets,
  discussionIndependentPriorRoundCount,
  discussionInput,
  discussionMemberSummaries,
  discussionMentionedSkills,
  discussionMentions,
  discussionOutlineTurns,
  discussionProcessCollapseDefault,
  discussionQueuedCancelDraftRestore,
  discussionQueuedSummary,
  discussionQuotePreview,
  discussionReplyChainPreview,
  discussionRunProjectId,
  discussionSearchParamValue,
  discussionSendActionMode,
  discussionSummaryMarkdown,
  discussionTimeline,
  discussionTurnItems,
  discussionTurnSummary,
  discussionVisibleTurnFromRects,
  discussionStreamText,
  discussionSources,
  discussionUnsupportedSlashCommand,
  formatDiscussionQueuedScope,
  formatDiscussionQuotedSourceQuestion,
  formatDiscussionQuotedSourcesQuestion,
  formatDiscussionReplyToQuestion,
  groupSidebarProjectEntries,
  interleaveSidebarEntries,
  isTypingLeadingDiscussionMention,
  mergeSidebarSearchResults,
  nextDiscussionMemberName,
  parseDiscussionSearchParam,
  removeDiscussionDraftQuote,
  resolveDiscussionCompareLayout,
  resolveDiscussionSummaryAttribution,
  searchSidebarDiscussions,
  selectDiscussionSearchParam,
  setDiscussionProcessOverrides,
  shareSelection,
  shouldShowDiscussionScrollToBottom,
  sidebarDiscussionKey,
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
  validateChatDiscussionSearch,
} from "./discussion.logic";
import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";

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
const decodeDiscussionStartInput = Schema.decodeSync(DiscussionStartInput);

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
  it("removes discussion worktree names and absolute worktree paths from activity labels while keeping file paths", () => {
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

    // Full own Windows & POSIX worktree paths (mixed slashes and spaces).
    const ownWindowsPath =
      "C:\\Users\\yz\\T3DiscussionProxy\\profile\\worktrees\\game\\discussion-child-1111";
    const parentWindowsPrefix =
      "C:/Users/yz/T3DiscussionProxy/profile/worktrees/game/discussion-79b8c134eab6-3da97821f2231695";
    expect(
      discussionWorkLabel(
        `Read C:/Users/yz/T3DiscussionProxy/profile/worktrees/game/discussion-child-1111/src/ui/Panel.tsx`,
        ownWindowsPath,
      ),
    ).toBe("Read src/ui/Panel.tsx");
    expect(
      discussionWorkLabel(
        `Read ${parentWindowsPrefix}/src/ui/HostControlPanel.tsx`,
        ownWindowsPath,
      ),
    ).toBe("Read src/ui/HostControlPanel.tsx");
    expect(
      discussionWorkLabel(
        `Read ${parentWindowsPrefix.replaceAll("/", "\\")}\\src\\ui\\HostControlPanel.tsx`,
        ownWindowsPath,
      ),
    ).toBe("Read src\\ui\\HostControlPanel.tsx");
    expect(
      discussionWorkLabel(
        `Read ${parentWindowsPrefix.toUpperCase()}/src/ui/HostControlPanel.tsx`,
        undefined,
      ),
    ).toBe("Read src/ui/HostControlPanel.tsx");
    expect(
      discussionWorkLabel(
        "Read C:/Users/John Doe/worktrees/game/discussion-parent-2222/src/app.ts",
        "C:\\Users\\John Doe\\worktrees\\game\\discussion-child-1111",
      ),
    ).toBe("Read src/app.ts");

    // POSIX absolute and relative worktree paths, multiple paths in one label, and bare directory guard.
    expect(
      discussionWorkLabel(
        "Read /Users/yz/.t3/worktrees/game/discussion-79b8c134eab6/src/main.ts and /Users/yz/.t3/worktrees/game/discussion-other/src/util.ts",
        "/Users/yz/.t3/worktrees/game/discussion-fork",
      ),
    ).toBe("Read src/main.ts and src/util.ts");
    expect(
      discussionWorkLabel(
        "Read profile/worktrees/game/discussion-79b8c134eab6/src/main.ts",
        undefined,
      ),
    ).toBe("Read src/main.ts");
    expect(
      discussionWorkLabel("Read worktrees/game/discussion-79b8c134eab6/src/main.ts", undefined),
    ).toBe("Read src/main.ts");
    expect(discussionWorkLabel(`Read ${parentWindowsPrefix}`, ownWindowsPath)).toBe(
      `Read ${parentWindowsPrefix}`,
    );
    expect(discussionWorkLabel(`Read ${parentWindowsPrefix}/`, ownWindowsPath)).toBe(
      `Read ${parentWindowsPrefix}/`,
    );
  });

  it("normalizes whitespace and newlines in discussion titles without stripping mentions or hard-truncating", () => {
    const longChinese =
      "比较这两种实现方式是否适合当前架构？然后继续补充更多背景与实现细节以便团队讨论并说明迁移计划与风险控制措施";
    expect(discussionDisplayTitle(longChinese)).toBe(longChinese);
    expect(discussionDisplayTitle("Compare approaches")).toBe("Compare approaches");
    expect(discussionDisplayTitle("Should we use SQLite?")).toBe("Should we use SQLite?");
    expect(
      discussionDisplayTitle("@team Q3 Architecture Review — Multi-Agent Lifecycle Design & Notes"),
    ).toBe("@team Q3 Architecture Review — Multi-Agent Lifecycle Design & Notes");
    expect(discussionDisplayTitle("\n  @Codex   Compare\tapproaches \nSecond line")).toBe(
      "@Codex Compare approaches",
    );
  });

  it("recognizes incomplete multi-word leading @mentions without false positives", () => {
    const multiWordMembers = [
      { name: "Claude Code" },
      { name: "MiniMax Code" },
      { name: "Codex (2)" },
    ];
    const allEligible = [0, 1, 2];

    expect(isTypingLeadingDiscussionMention("@", multiWordMembers, allEligible)).toBe(true);
    expect(isTypingLeadingDiscussionMention("@Cl", multiWordMembers, allEligible)).toBe(true);
    expect(isTypingLeadingDiscussionMention("@Claude ", multiWordMembers, allEligible)).toBe(true);
    expect(isTypingLeadingDiscussionMention("@Claude Co", multiWordMembers, allEligible)).toBe(
      true,
    );
    expect(isTypingLeadingDiscussionMention("@MiniMax ", multiWordMembers, allEligible)).toBe(true);
    expect(isTypingLeadingDiscussionMention("@Codex (", multiWordMembers, allEligible)).toBe(true);
    expect(isTypingLeadingDiscussionMention("@Codex (2", multiWordMembers, allEligible)).toBe(true);
    expect(
      isTypingLeadingDiscussionMention("@Claude Code @MiniMax ", multiWordMembers, allEligible),
    ).toBe(true);

    expect(isTypingLeadingDiscussionMention("@Claude hello", multiWordMembers, allEligible)).toBe(
      false,
    );
    expect(isTypingLeadingDiscussionMention("@typo", multiWordMembers, allEligible)).toBe(false);
    expect(isTypingLeadingDiscussionMention("@Claude \nnext", multiWordMembers, allEligible)).toBe(
      false,
    );
    expect(isTypingLeadingDiscussionMention("@MiniMax ", multiWordMembers, [0])).toBe(false);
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

  it("builds private and group branch context without leaking other members' unpublished independent replies", () => {
    const models = participants.map(({ model }) => ({ model }));
    const base = { models, automatic: false, quotes: [] as string[] };
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Round 0 independent question",
        chat: { ...base, visibility: "independent", recipients: [0, 1, 2] },
      },
      [
        step("reply-0-0-0", "ind-0", "Codex independent 0"),
        step("reply-0-0-1", "ind-1", "AGY independent 0"),
        { ...step("reply-0-0-2", "ind-2", null), status: "failed" },
        step("message-1", null, {
          ...base,
          visibility: "public",
          recipients: [0, 1],
          question: "Round 1 public question",
        }),
        step("reply-1-0-0", "pub-0", "Codex public 1"),
        step("reply-1-0-1", "pub-1", "AGY public 1"),
        step("message-2", null, {
          ...base,
          visibility: "independent",
          recipients: [0, 1, 2],
          question: "Round 2 independent question",
        }),
        step("reply-2-0-0", "ind-0b", "Codex independent 2"),
        { ...step("reply-2-0-1", "ind-1b", "partial text"), status: "running" },
        step("reply-2-0-2", "ind-2b", "   "),
        step("message-3", null, {
          ...base,
          visibility: "single",
          recipients: [1],
          question: "AGY private question",
        }),
        step("reply-3-0-1", "priv-1", "AGY private reply"),
        step("message-4", null, {
          ...base,
          visibility: "group",
          audience: [0, 1],
          recipients: [0, 1],
          question: "Group question",
        }),
        step("reply-4-0-0", "grp-0", "Codex group reply"),
      ],
    );

    expect(discussionBranchContext(timeline, null)).toEqual([]);
    expect(discussionBranchContext(timeline, [])).toEqual([]);

    const codexPrivate = discussionBranchContext(timeline, [0]);
    expect(
      codexPrivate.map((item) => ({
        kind: item.kind,
        turn: item.turn,
        replyMembers: item.replies.map((reply) => reply.member),
        replyTexts: item.replies.map((reply) => reply.step?.result),
      })),
    ).toEqual([
      {
        kind: "independent",
        turn: 0,
        replyMembers: [0],
        replyTexts: ["Codex independent 0"],
      },
      {
        kind: "public",
        turn: 1,
        replyMembers: [0, 1],
        replyTexts: ["Codex public 1", "AGY public 1"],
      },
      {
        kind: "independent",
        turn: 2,
        replyMembers: [0],
        replyTexts: ["Codex independent 2"],
      },
    ]);

    const agyPrivate = discussionBranchContext(timeline, [1]);
    expect(
      agyPrivate.map((item) => ({
        kind: item.kind,
        turn: item.turn,
        replyMembers: item.replies.map((reply) => reply.member),
        replyTexts: item.replies.map((reply) => reply.step?.result),
      })),
    ).toEqual([
      {
        kind: "independent",
        turn: 0,
        replyMembers: [1],
        replyTexts: ["AGY independent 0"],
      },
      {
        kind: "public",
        turn: 1,
        replyMembers: [0, 1],
        replyTexts: ["Codex public 1", "AGY public 1"],
      },
    ]);

    const codexTwoPrivate = discussionBranchContext(timeline, [2]);
    expect(codexTwoPrivate.map((item) => ({ kind: item.kind, turn: item.turn }))).toEqual([
      { kind: "public", turn: 1 },
    ]);

    const groupContext = discussionBranchContext(timeline, [0, 1]);
    expect(groupContext.map((item) => ({ kind: item.kind, turn: item.turn }))).toEqual([
      { kind: "public", turn: 1 },
    ]);
  });

  it("prefers the active view thread ref per member and falls back to overall thread ref", () => {
    const models = participants.map(({ model }) => ({ model }));
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      [
        step("reply-0-0-0", "pub-0", "public 0"),
        step("reply-0-0-1", "pub-1", "public 1"),
        step("message-1", null, {
          visibility: "single",
          recipients: [0],
          automatic: false,
          quotes: [],
          question: "private 0",
          models,
        }),
        step("reply-1-0-0", "priv-0", "private reply 0"),
        step("message-2", null, {
          visibility: "public",
          recipients: [0],
          automatic: false,
          quotes: [],
          question: "later public",
          models,
        }),
        step("reply-2-0-0", "pub-0", "public 0 later"),
      ],
    );

    const privateSummaries = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: [0],
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
    });
    expect(
      privateSummaries.map((member) => ({
        index: member.index,
        threadId: member.threadRef?.threadId ?? null,
        hasScopedThread: member.hasScopedThread,
      })),
    ).toEqual([
      { index: 0, threadId: "priv-0", hasScopedThread: true },
      { index: 1, threadId: "pub-1", hasScopedThread: false },
      { index: 2, threadId: null, hasScopedThread: false },
    ]);

    const publicSummaries = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: null,
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
    });
    expect(publicSummaries[0]?.threadRef?.threadId).toBe("pub-0");
    expect(publicSummaries[0]?.hasScopedThread).toBe(true);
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

  it("indexes in-page find matches across questions and replies, counts cross-view hits, and computes auto-expand targets", () => {
    const models = participants.map(({ model }) => ({ model }));
    const base = { models, automatic: false, quotes: [] as string[] };
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Compare SQLite and Postgres",
        chat: { ...base, visibility: "public", recipients: [0, 1] },
      },
      [
        step("reply-0-0-0", "t-0", "Use **SQLite** for local speed"),
        step("reply-0-0-1", "t-1", "[[PASS]]"),
        step("message-1", null, {
          ...base,
          visibility: "independent",
          recipients: [0, 1],
          question: "Independent check",
        }),
        step("reply-1-0-0", "t-0", "No mention here"),
        step("reply-1-0-1", "t-1", "Hidden `sqlite` details inside independent card"),
        step("message-2", null, {
          ...base,
          visibility: "single",
          recipients: [1],
          question: "Private sqlite question",
        }),
        step("reply-2-0-1", "t-1", "Private SQLITE reply"),
        step("message-3", null, {
          ...base,
          visibility: "group",
          audience: [0, 2],
          recipients: [0, 2],
          question: "Group topic",
        }),
        step("reply-3-0-2", "t-2", "Group sqlite note"),
      ],
    );
    const sources = discussionSources(timeline, input.participants);

    expect(discussionFindResult(timeline, sources, null, 3, "   ")).toEqual({
      matches: [],
      otherViews: [],
    });

    const publicFind = discussionFindResult(timeline, sources, null, 3, "SQLITE");
    expect(
      publicFind.matches.map((match) => ({
        id: match.id,
        turn: match.turn,
        kind: match.kind,
        isIndependent: match.isIndependent,
      })),
    ).toEqual([
      { id: "message-0", turn: 0, kind: "question", isIndependent: false },
      { id: "reply-0-0-0", turn: 0, kind: "reply", isIndependent: false },
      { id: "reply-1-0-1", turn: 1, kind: "reply", isIndependent: true },
    ]);
    expect(publicFind.otherViews).toEqual([
      { scope: "1", audience: [1], count: 2 },
      { scope: "0,2", audience: [0, 2], count: 1 },
    ]);

    expect(discussionFindRevealTargets(publicFind.matches[0]!)).toEqual({
      expandCardTurn: null,
      expandProcessTurn: null,
      expandReplyName: null,
    });
    expect(discussionFindRevealTargets(publicFind.matches[1]!)).toEqual({
      expandCardTurn: null,
      expandProcessTurn: 0,
      expandReplyName: "reply-0-0-0",
    });
    expect(discussionFindRevealTargets(publicFind.matches[2]!)).toEqual({
      expandCardTurn: 1,
      expandProcessTurn: null,
      expandReplyName: "reply-1-0-1",
    });
    expect(discussionFindRevealTargets(null)).toEqual({
      expandCardTurn: null,
      expandProcessTurn: null,
      expandReplyName: null,
    });

    const privateFind = discussionFindResult(timeline, sources, [1], 3, "sqlite");
    expect(privateFind.matches.map((match) => match.id)).toEqual(["message-2", "reply-2-0-1"]);
    expect(privateFind.otherViews).toEqual([
      { scope: "public", audience: null, count: 3 },
      { scope: "0,2", audience: [0, 2], count: 1 },
    ]);

    const multiTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "SQLite vs sqlite",
        chat: { ...base, visibility: "public", recipients: [0, 1] },
      },
      [
        step("reply-0-0-0", "t-0", "SQLite first, **sqlite** second, `SQLITE` third"),
        step("summary-0", "sum-0", {
          member: 0,
          model: "a",
          headline: "SQLite summary",
          conclusions: [{ text: "Keep sqlite WAL", members: ["Codex"] }],
          disagreements: [],
          decisions: [],
        }),
        step("message-1", null, {
          ...base,
          visibility: "single",
          recipients: [1],
          question: "Private sqlite and sqlite note",
        }),
      ],
    );
    const multiSteps = [
      step("reply-0-0-0", "t-0", "SQLite first, **sqlite** second, `SQLITE` third"),
      step("summary-0", "sum-0", {
        member: 0,
        model: "a",
        headline: "SQLite summary",
        conclusions: [{ text: "Keep sqlite WAL", members: ["Codex"] }],
        disagreements: [],
        decisions: [],
      }),
    ];
    const multiSources = discussionSources(multiTimeline, input.participants);
    const multiFind = discussionFindResult(
      multiTimeline,
      multiSources,
      null,
      3,
      "sqlite",
      multiSteps,
    );
    expect(multiFind.matches.map((match) => `${match.id}#${match.occurrence}`)).toEqual([
      "message-0#0",
      "message-0#1",
      "reply-0-0-0#0",
      "reply-0-0-0#1",
      "reply-0-0-0#2",
      "summary-0#0",
      "summary-0#1",
    ]);
    expect(multiFind.otherViews).toEqual([{ scope: "1", audience: [1], count: 2 }]);
  });

  it("summarizes member statuses, latest thread refs, and live model selections", () => {
    const models = participants.map(({ model }) => ({ model }));
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      [
        { ...step("reply-0-0-0", "thread-a", "done"), environmentId: "remote-env" },
        { ...step("reply-0-0-1", "thread-b", null), status: "running" },
        { ...step("reply-0-0-2", null, null), status: "failed" },
        step("message-1", null, {
          visibility: "public",
          recipients: [0],
          automatic: false,
          quotes: [],
          question: "follow-up",
          models,
        }),
        { ...step("reply-1-0-0", null, null), status: "failed" },
      ],
    );
    const updatedSelections = [
      { ...codex, model: "gpt-5.4" },
      agy,
      { ...other, options: [{ id: "effort", value: "high" }] },
    ];
    const summaries = discussionMemberSummaries(
      timeline,
      input.participants,
      updatedSelections,
      EnvironmentId.make("local-env"),
      true,
    );
    expect(summaries).toEqual([
      {
        index: 0,
        name: "Codex",
        instanceId: codex.instanceId,
        model: "gpt-5.4",
        options: undefined,
        status: "failed",
        threadRef: { environmentId: "remote-env", threadId: "thread-a" },
      },
      {
        index: 1,
        name: "AGY",
        instanceId: agy.instanceId,
        model: "b",
        options: undefined,
        status: "running",
        threadRef: { environmentId: "local-env", threadId: "thread-b" },
      },
      {
        index: 2,
        name: "Codex (2)",
        instanceId: other.instanceId,
        model: "c",
        options: [{ id: "effort", value: "high" }],
        status: "failed",
        threadRef: null,
      },
    ]);
  });

  it("keeps side-by-side compare cards clear of the inline details card across viewports", () => {
    const narrow = resolveDiscussionCompareLayout({
      containerWidth: 900,
      lanePadding: 48,
      chatLeft: 66,
      chatWidth: 768,
      chatInsetStart: 0,
      inlineDetailsCardX: null,
    });
    expect(narrow).toEqual({ marginInlineStart: 0, maxWidth: 804 });

    const desktop1360 = resolveDiscussionCompareLayout({
      containerWidth: 1360,
      lanePadding: 48,
      chatLeft: 268,
      chatWidth: 768,
      chatInsetStart: 0,
      inlineDetailsCardX: 1068,
    });
    expect(desktop1360).toEqual({ marginInlineStart: 0, maxWidth: 988 });
    expect(48 + desktop1360!.marginInlineStart + desktop1360!.maxWidth).toBeLessThanOrEqual(
      1068 - DETAILS_CARD_CLEARANCE,
    );

    const desktop1440 = resolveDiscussionCompareLayout({
      containerWidth: 1440,
      lanePadding: 48,
      chatLeft: 336,
      chatWidth: 768,
      chatInsetStart: 0,
      inlineDetailsCardX: 1148,
    });
    expect(desktop1440).toEqual({ marginInlineStart: 0, maxWidth: 1068 });
    expect(48 + desktop1440!.marginInlineStart + desktop1440!.maxWidth).toBeLessThanOrEqual(
      1148 - DETAILS_CARD_CLEARANCE,
    );

    const desktop1920 = resolveDiscussionCompareLayout({
      containerWidth: 1920,
      lanePadding: 48,
      chatLeft: 576,
      chatWidth: 768,
      chatInsetStart: 0,
      inlineDetailsCardX: 1628,
    });
    expect(desktop1920).toEqual({ marginInlineStart: 336, maxWidth: 1152 });
    expect(48 + desktop1920!.marginInlineStart + desktop1920!.maxWidth).toBeLessThanOrEqual(
      1628 - DETAILS_CARD_CLEARANCE,
    );
  });
});

function makeWorkflowRun(overrides: Partial<WorkflowRun> & { runId: string }): WorkflowRun {
  return {
    workflow: DISCUSSION_WORKFLOW,
    version: 1,
    title: "Architecture review",
    status: "waiting",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags: [discussionProjectTag("proj-a")],
    startedAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

describe("sidebar discussion integration logic", () => {
  const envLocal = EnvironmentId.make("local");
  const envRemote = EnvironmentId.make("remote");
  const projA = ProjectId.make("proj-a");
  const projB = ProjectId.make("proj-b");

  it("validates, parses and formats discussion route search params", () => {
    expect(validateChatDiscussionSearch({})).toEqual({});
    expect(validateChatDiscussionSearch({ discussion: "   " })).toEqual({});
    expect(validateChatDiscussionSearch({ discussion: 42 })).toEqual({});
    expect(validateChatDiscussionSearch({ discussion: " run-1 " })).toEqual({
      discussion: "run-1",
    });
    expect(validateChatDiscussionSearch({ discussion: DISCUSSION_NEW_PARAM })).toEqual({
      discussion: "new",
    });

    expect(parseDiscussionSearchParam(null)).toBeNull();
    expect(parseDiscussionSearchParam("  ")).toBeNull();
    expect(parseDiscussionSearchParam("new")).toEqual({ kind: "new" });
    expect(parseDiscussionSearchParam(" run-99 ")).toEqual({ kind: "run", runId: "run-99" });

    expect(discussionSearchParamValue(null)).toBe("new");
    expect(discussionSearchParamValue("   ")).toBe("new");
    expect(discussionSearchParamValue("run-99")).toBe("run-99");

    expect(selectDiscussionSearchParam({ search: {} })).toBeNull();
    expect(selectDiscussionSearchParam({ search: { discussion: "  run-7  " } })).toBe("run-7");
  });

  it("collects, attributes, filters and sorts discussions by updatedAt descending", () => {
    expect(
      discussionRunProjectId(makeWorkflowRun({ runId: "r0", tags: ["other", "project/"] })),
    ).toBeNull();
    expect(
      discussionRunProjectId(makeWorkflowRun({ runId: "r0", tags: ["foo", "project/proj-a"] })),
    ).toBe(projA);

    const runsLocal = [
      makeWorkflowRun({
        runId: "old",
        updatedAt: "2026-06-01T08:00:00.000Z",
        tags: [discussionProjectTag(projA)],
      }),
      makeWorkflowRun({
        runId: "other-workflow",
        workflow: "t3.other",
        updatedAt: "2026-06-01T12:00:00.000Z",
      }),
      makeWorkflowRun({
        runId: "skipped",
        status: "skipped",
        updatedAt: "2026-06-01T12:30:00.000Z",
      }),
      makeWorkflowRun({
        runId: "no-project",
        tags: [],
        updatedAt: "2026-06-01T12:45:00.000Z",
      }),
      makeWorkflowRun({
        runId: "newest",
        status: "running",
        updatedAt: "2026-06-01T11:00:00.000Z",
        tags: [discussionProjectTag(projB)],
      }),
    ];
    const runsRemote = [
      makeWorkflowRun({
        runId: "mid",
        updatedAt: "2026-06-01T09:30:00.000Z",
        tags: [discussionProjectTag(projA)],
      }),
    ];

    const all = collectSidebarDiscussions({
      runsByEnvironment: [
        [envLocal, runsLocal],
        [envRemote, runsRemote],
      ],
      projectKeys: new Set([
        `${envLocal}:${projA}`,
        `${envLocal}:${projB}`,
        `${envRemote}:${projA}`,
      ]),
    });
    expect(all.map((item) => item.run.runId)).toEqual(["newest", "mid", "old"]);

    const scoped = collectSidebarDiscussions({
      runsByEnvironment: [
        [envLocal, runsLocal],
        [envRemote, runsRemote],
      ],
      scopedProjectKeys: new Set([`${envLocal}:${projA}`]),
    });
    expect(scoped.map((item) => item.run.runId)).toEqual(["old"]);
  });

  it("interleaves threads and discussions and keeps discussion-only project folders", () => {
    const tNew = {
      id: "t-new",
      environmentId: envLocal,
      projectId: projA,
      updatedAt: "2026-06-01T11:00:00.000Z",
    };
    const tOld = {
      id: "t-old",
      environmentId: envLocal,
      projectId: projA,
      updatedAt: "2026-06-01T09:00:00.000Z",
    };
    const dMid = {
      environmentId: envLocal,
      projectId: projA,
      run: makeWorkflowRun({
        runId: "d-mid",
        updatedAt: "2026-06-01T10:00:00.000Z",
        tags: [discussionProjectTag(projA)],
      }),
    };
    const dOnlyB = {
      environmentId: envLocal,
      projectId: projB,
      run: makeWorkflowRun({
        runId: "d-only-b",
        updatedAt: "2026-06-01T12:00:00.000Z",
        tags: [discussionProjectTag(projB)],
      }),
    };

    const mixed = interleaveSidebarEntries([tNew, tOld], [dMid], (thread) =>
      Date.parse(thread.updatedAt),
    );
    expect(
      mixed.map((entry) =>
        entry.kind === "thread" ? entry.thread.id : entry.discussion.run.runId,
      ),
    ).toEqual(["t-new", "d-mid", "t-old"]);

    const folders = groupSidebarProjectEntries({
      groups: [
        {
          projectKey: "group-a",
          memberProjectRefs: [{ environmentId: envLocal, projectId: projA }],
        },
        {
          projectKey: "group-b",
          memberProjectRefs: [{ environmentId: envLocal, projectId: projB }],
        },
        {
          projectKey: "group-empty",
          memberProjectRefs: [{ environmentId: envRemote, projectId: projB }],
        },
      ],
      threads: [tNew, tOld],
      discussions: [dOnlyB, dMid],
      keepEmpty: () => false,
      getThreadSortMs: (thread) => Date.parse(thread.updatedAt),
    });
    expect(folders.map((folder) => folder.group.projectKey)).toEqual(["group-a", "group-b"]);
    expect(
      folders[0]!.entries.map((entry) =>
        entry.kind === "thread" ? entry.thread.id : entry.discussion.run.runId,
      ),
    ).toEqual(["t-new", "d-mid", "t-old"]);
    expect(
      folders[1]!.entries.map((entry) =>
        entry.kind === "thread" ? entry.thread.id : entry.discussion.run.runId,
      ),
    ).toEqual(["d-only-b"]);
  });

  it("matches discussions by title and project name and merges them into sidebar search results", () => {
    const dTitle = {
      environmentId: envLocal,
      projectId: projA,
      run: makeWorkflowRun({
        runId: "d-title",
        title: "多智能体侧边栏架构方案",
        updatedAt: "2026-06-01T10:00:00.000Z",
        tags: [discussionProjectTag(projA)],
      }),
    };
    const dProject = {
      environmentId: envLocal,
      projectId: projB,
      run: makeWorkflowRun({
        runId: "d-project",
        title: "SQLite migration plan",
        updatedAt: "2026-06-01T11:00:00.000Z",
        tags: [discussionProjectTag(projB)],
      }),
    };
    const projectTitles = new Map([
      [`${envLocal}:${projA}`, "T3 Code"],
      [`${envLocal}:${projB}`, "侧边栏工具"],
    ]);
    const hits = searchSidebarDiscussions([dProject, dTitle], "侧边栏", {
      projectTitleOf: (item) =>
        projectTitles.get(`${item.environmentId}:${item.projectId}`) ?? null,
    });
    expect(hits.map((hit) => [hit.discussion.run.runId, hit.matchedTitle])).toEqual([
      ["d-title", true],
      ["d-project", false],
    ]);

    const crossField = searchSidebarDiscussions([dProject, dTitle], "T3 架构", {
      projectTitleOf: (item) =>
        projectTitles.get(`${item.environmentId}:${item.projectId}`) ?? null,
    });
    expect(crossField.map((hit) => hit.discussion.run.runId)).toEqual(["d-title"]);

    const merged = mergeSidebarSearchResults({
      threadTitleResults: [{ id: "t1" }],
      threadContentResults: [{ id: "t2" }],
      discussionResults: hits,
      threadKeyOf: (thread) => `thread:${thread.id}`,
    });
    expect(merged.map((item) => item.key)).toEqual([
      "thread:t1",
      sidebarDiscussionKey(envLocal, "d-title"),
      sidebarDiscussionKey(envLocal, "d-project"),
      "thread:t2",
    ]);
  });

  it("searches sidebar discussions across active and legacy ended runs", () => {
    const activeRun = {
      environmentId: envLocal,
      projectId: projA,
      run: makeWorkflowRun({
        runId: "d-active",
        title: "Active architecture review",
        status: "waiting",
        endedAt: null,
        updatedAt: "2026-06-01T12:00:00.000Z",
      }),
    };
    const endedOlder = {
      environmentId: envLocal,
      projectId: projB,
      run: makeWorkflowRun({
        runId: "d-ended-older",
        title: "Legacy audit",
        status: "completed",
        endedAt: "2026-06-01T09:00:00.000Z",
        updatedAt: "2026-06-01T09:00:00.000Z",
        tags: [discussionProjectTag(projB)],
      }),
    };

    expect(
      searchSidebarDiscussions([activeRun, endedOlder], "Legacy").map(
        (hit) => hit.discussion.run.runId,
      ),
    ).toEqual(["d-ended-older"]);
  });
});

describe("discussion queue, scroll, compaction, and slash command logic", () => {
  const models = participants.map(({ model }) => ({ model }));
  const baseMessage = {
    question: "Next **question**\nwith [notes.md](notes.md) details",
    models,
    automatic: false,
    quotes: [] as string[],
  };

  it("formats queued discussion scope labels and plain single-line summaries", () => {
    expect(
      formatDiscussionQueuedScope(
        { visibility: "public", recipients: [0, 1, 2] },
        input.participants,
      ),
    ).toBe("Queued · Everyone");
    expect(
      formatDiscussionQueuedScope({ visibility: "public", recipients: [0] }, input.participants),
    ).toBe("Queued · Codex");
    expect(
      formatDiscussionQueuedScope({ visibility: "single", recipients: [1] }, input.participants),
    ).toBe("Queued · Private chat with AGY");
    expect(
      formatDiscussionQueuedScope(
        { visibility: "group", audience: [0, 2], recipients: [0, 2] },
        input.participants,
      ),
    ).toBe("Queued · Group · Codex, Codex (2)");
    expect(
      formatDiscussionQueuedScope(
        { visibility: "independent", recipients: [0, 1, 2] },
        input.participants,
      ),
    ).toBe("Queued · Independent answers");
    expect(
      formatDiscussionQueuedScope(
        { visibility: "independent", audience: [0, 1], recipients: [0, 1] },
        input.participants,
      ),
    ).toBe("Queued · Independent answers · Codex, AGY");

    expect(discussionQueuedSummary(baseMessage)).toBe("Next question with notes.md details");
    expect(
      discussionQueuedSummary({
        question: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        materials: {
          attachments: [
            {
              type: "image",
              id: "img-1",
              name: "diagram.png",
              mimeType: "image/png",
              sizeBytes: 128,
            },
          ],
        },
      }),
    ).toBe("diagram.png");
    expect(
      discussionQueuedSummary({
        question: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        shares: ["reply-0-0-0"],
      }),
    ).toBe("Shared messages");
  });

  it("dispatches gentle queue by default while running and blocks silent queue overwrites", () => {
    expect(
      discussionSendActionMode({ canStop: false, hasQueued: false, interruptRequested: false }),
    ).toBe("send");
    expect(
      discussionSendActionMode({ canStop: true, hasQueued: false, interruptRequested: false }),
    ).toBe("queue");
    expect(
      discussionSendActionMode({ canStop: true, hasQueued: false, interruptRequested: true }),
    ).toBe("interrupt");
    expect(
      discussionSendActionMode({ canStop: true, hasQueued: true, interruptRequested: false }),
    ).toBe("blocked-by-queue");
    expect(
      discussionSendActionMode({ canStop: true, hasQueued: true, interruptRequested: true }),
    ).toBe("interrupt");
  });

  it("restores cancelled queued drafts and shares into the queued message's own scope", () => {
    const publicQueued: DiscussionMessage = {
      ...baseMessage,
      visibility: "public",
      recipients: [0, 1, 2],
    };
    const privateQueued: DiscussionMessage = {
      ...baseMessage,
      visibility: "single",
      audience: [1],
      recipients: [1],
      question: "Private follow-up",
      shares: ["reply-0-0-0"],
    };

    expect(
      discussionQueuedCancelDraftRestore({
        queued: publicQueued,
        memberCount: 3,
        targetPrompt: "   ",
      }),
    ).toEqual({
      scope: "public",
      prompt: publicQueued.question,
      shares: [],
      shareOnly: false,
    });
    expect(
      discussionQueuedCancelDraftRestore({
        queued: publicQueued,
        memberCount: 3,
        targetPrompt: "Already typing something else",
      }),
    ).toEqual({
      scope: "public",
      prompt: null,
      shares: [],
      shareOnly: false,
    });
    expect(
      discussionQueuedCancelDraftRestore({
        queued: privateQueued,
        memberCount: 3,
        targetPrompt: "",
        targetSharesCount: 0,
      }),
    ).toEqual({
      scope: "1",
      prompt: "Private follow-up",
      shares: ["reply-0-0-0"],
      shareOnly: false,
    });
    expect(
      discussionQueuedCancelDraftRestore({
        queued: privateQueued,
        memberCount: 3,
        targetPrompt: "",
        targetSharesCount: 1,
      }),
    ).toEqual({
      scope: "1",
      prompt: "Private follow-up",
      shares: [],
      shareOnly: false,
    });
    expect(
      discussionQueuedCancelDraftRestore({
        queued: { ...publicQueued, question: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT },
        memberCount: 3,
        targetPrompt: "",
      }),
    ).toEqual({
      scope: "public",
      prompt: null,
      shares: [],
      shareOnly: false,
    });
    expect(
      discussionQueuedCancelDraftRestore({
        queued: { ...publicQueued, shareOnly: true, shares: ["reply-0-0-1"] },
        memberCount: 3,
        targetPrompt: "",
      }),
    ).toEqual({
      scope: "public",
      prompt: null,
      shares: ["reply-0-0-1"],
      shareOnly: true,
    });
  });

  it("resolves private branch compaction target and gates supported slash commands", () => {
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      [
        step("reply-0-0-0", "public-t0", "public reply"),
        step("reply-0-0-1", "public-t1", "public reply 1"),
        step("message-1", null, {
          ...baseMessage,
          visibility: "single",
          audience: [0],
          recipients: [0],
        }),
        step("reply-1-0-0", "private-t0", "private reply"),
      ],
    );

    const privateTarget = discussionCompactMemberTarget({
      scopedTimeline: discussionViewItems(timeline, [0], 3),
      allTimeline: timeline,
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
      memberIndex: 0,
    });
    expect(privateTarget?.threadRef?.threadId).toBe("private-t0");

    const fallbackTarget = discussionCompactMemberTarget({
      scopedTimeline: discussionViewItems(timeline, [1], 3),
      allTimeline: timeline,
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
      memberIndex: 1,
    });
    expect(fallbackTarget?.threadRef?.threadId).toBe("public-t1");

    const missingTarget = discussionCompactMemberTarget({
      scopedTimeline: [],
      allTimeline: timeline,
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
      memberIndex: 2,
    });
    expect(missingTarget).toBeNull();

    expect(
      discussionUnsupportedSlashCommand({
        question: "/usage-limits",
        allowUsageLimits: true,
        allowSideChat: true,
        allowCompact: false,
      }),
    ).toBe(false);
    expect(
      discussionUnsupportedSlashCommand({
        question: "/side compare options",
        allowUsageLimits: false,
        allowSideChat: true,
        allowCompact: false,
      }),
    ).toBe(false);
    expect(
      discussionUnsupportedSlashCommand({
        question: "/compact",
        allowUsageLimits: false,
        allowSideChat: true,
        allowCompact: true,
      }),
    ).toBe(false);
    expect(
      discussionUnsupportedSlashCommand({
        question: "/compact",
        allowUsageLimits: false,
        allowSideChat: true,
        allowCompact: false,
      }),
    ).toBe(true);
    expect(
      discussionUnsupportedSlashCommand({
        question: "/clear",
        allowUsageLimits: true,
        allowSideChat: true,
        allowCompact: true,
      }),
    ).toBe(true);
  });

  it("shows scroll-to-bottom only when detached more than 80px above the end", () => {
    expect(
      shouldShowDiscussionScrollToBottom({
        scrollHeight: 1000,
        scrollTop: 500,
        clientHeight: 420,
        following: false,
      }),
    ).toBe(false);
    expect(
      shouldShowDiscussionScrollToBottom({
        scrollHeight: 1000,
        scrollTop: 499,
        clientHeight: 420,
        following: false,
      }),
    ).toBe(true);
    expect(
      shouldShowDiscussionScrollToBottom({
        scrollHeight: 1000,
        scrollTop: 200,
        clientHeight: 420,
        following: true,
      }),
    ).toBe(false);
  });

  it("counts only public rounds that server includeHistory passes to independent turns", () => {
    expect(discussionIndependentPriorRoundCount([])).toBe(0);

    const noPublicTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "independent", recipients: [0, 1], automatic: false, quotes: [] },
      },
      [
        step("reply-0-0-0", "ind-0", "independent 0"),
        step("message-1", null, {
          ...baseMessage,
          visibility: "single",
          audience: [0],
          recipients: [0],
        }),
        step("message-2", null, {
          ...baseMessage,
          visibility: "group",
          audience: [0, 1],
          recipients: [0, 1],
        }),
      ],
    );
    expect(discussionIndependentPriorRoundCount(noPublicTimeline)).toBe(0);

    const mixedTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      [
        step("reply-0-0-0", "pub-0", "public 0"),
        step("message-1", null, {
          ...baseMessage,
          visibility: "independent",
          recipients: [0, 1],
        }),
        step("message-2", null, {
          ...baseMessage,
          visibility: "group",
          audience: [0, 1],
          recipients: [0, 1],
        }),
        step("message-3", null, {
          ...baseMessage,
          visibility: "public",
          recipients: [0, 1, 2],
          shareOnly: true,
          shares: ["reply-0-0-0"],
        }),
        step("message-4", null, {
          ...baseMessage,
          visibility: "public",
          recipients: [1],
        }),
      ],
    );
    expect(discussionIndependentPriorRoundCount(mixedTimeline)).toBe(3);
  });

  it("selects compactable members by active thread, compaction support, operate scope, and idle status", () => {
    const localEnv = EnvironmentId.make("local");
    const remoteEnv = EnvironmentId.make("remote");
    const makeProvider = (
      instanceId: ProviderInstanceId,
      driver: ServerProvider["driver"],
      canCompact: boolean,
    ): ServerProvider => ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: canCompact ? [{ name: "compact", description: "Compact context" }] : [],
      skills: [],
    });
    const providerEntries = deriveProviderInstanceEntries([
      makeProvider(codex.instanceId, ProviderDriverKind.make("codex"), true),
      makeProvider(agy.instanceId, ProviderDriverKind.make("antigravity"), false),
    ]);
    const members = [
      {
        index: 0,
        name: "Codex",
        instanceId: codex.instanceId,
        model: codex.model,
        status: "completed" as const,
        threadRef: { environmentId: localEnv, threadId: ThreadId.make("t-0") },
        hasScopedThread: true,
      },
      {
        index: 1,
        name: "AGY",
        instanceId: agy.instanceId,
        model: agy.model,
        status: "completed" as const,
        threadRef: { environmentId: localEnv, threadId: ThreadId.make("t-1") },
        hasScopedThread: true,
      },
      {
        index: 2,
        name: "Codex (2)",
        instanceId: other.instanceId,
        model: other.model,
        status: "running" as const,
        threadRef: { environmentId: localEnv, threadId: ThreadId.make("t-2") },
        hasScopedThread: true,
      },
      {
        index: 3,
        name: "Codex remote",
        instanceId: codex.instanceId,
        model: codex.model,
        status: "idle" as const,
        threadRef: { environmentId: remoteEnv, threadId: ThreadId.make("t-3") },
        hasScopedThread: true,
      },
      {
        index: 4,
        name: "Codex no thread",
        instanceId: codex.instanceId,
        model: codex.model,
        status: "idle" as const,
        threadRef: null,
        hasScopedThread: false,
      },
      {
        index: 5,
        name: "Codex duplicate ref",
        instanceId: codex.instanceId,
        model: codex.model,
        status: "completed" as const,
        threadRef: { environmentId: localEnv, threadId: ThreadId.make("t-0") },
        hasScopedThread: true,
      },
    ];

    expect(
      discussionCompactableMembers({
        members,
        providers: providerEntries,
        operableEnvironments: new Set([localEnv]),
      }).map((member) => member.index),
    ).toEqual([0, 2]);

    expect(
      discussionCompactableMembers({
        members,
        providers: providerEntries,
        operableEnvironments: new Set([localEnv]),
        idleOnly: true,
      }).map((member) => member.index),
    ).toEqual([0]);

    expect(
      discussionCompactableMembers({
        members,
        providers: providerEntries,
        operableEnvironments: new Set(),
      }),
    ).toEqual([]);
  });

  it("formats native replyTo excerpts into a quoted discussion question prefix", () => {
    const contextId = toKindScopedComposerContextId("response", "msg-1");
    const citation = {
      version: 1 as const,
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      text: "Line one\r\n\r\nLine two",
      start: 0,
      end: 20,
      prefix: "",
      suffix: "",
    };

    expect(formatDiscussionReplyToQuestion("Plain question", null)).toBe("Plain question");

    expect(
      formatDiscussionReplyToQuestion("Can we benchmark WAL mode?", {
        contextId,
        label: "Line one",
        citation,
      }),
    ).toBe("> Line one\n>\n> Line two\n\nCan we benchmark WAL mode?");

    expect(
      formatDiscussionReplyToQuestion("Dig deeper on this", {
        contextId,
        label: "Line one",
        citation: { ...citation, comment: "Check write lock contention" },
        subagents: [{ threadId: ThreadId.make("sub-1"), title: "SQLite Researcher" }],
      }),
    ).toBe(
      "> SQLite Researcher:\n> Line one\n>\n> Line two\n\nCheck write lock contention\n\nDig deeper on this",
    );

    const inlineRef = formatInlineContextReference({
      kind: "response",
      contextId,
      label: "Fallback label",
    });
    expect(
      formatDiscussionReplyToQuestion(`${inlineRef} Follow up`, {
        contextId,
        label: "Fallback label",
        citation: { ...citation, text: "   " },
      }),
    ).toBe("> Fallback label\n\nFollow up");

    expect(
      formatDiscussionReplyToQuestion("   ", {
        contextId,
        label: "Short excerpt",
        citation: { ...citation, text: "Short excerpt" },
      }),
    ).toBe("> Short excerpt");
  });

  it("formats lightweight quoted discussion replies without allowing blank sends", () => {
    expect(discussionQuotePreview({ text: "**Bold** first line\n\nSecond line with `code`" })).toBe(
      "Bold first line Second line with code",
    );
    expect(discussionQuotePreview({ text: "a".repeat(200) })).toBe(`${"a".repeat(140)}…`);

    expect(formatDiscussionQuotedSourceQuestion("Plain question", null)).toBe("Plain question");
    expect(
      formatDiscussionQuotedSourceQuestion("   ", {
        author: "MiniMax Code",
        text: "Do not send without a prompt",
      }),
    ).toBe("   ");
    expect(
      formatDiscussionQuotedSourceQuestion("Why specifically point 2?", {
        author: "MiniMax Code",
        text: "Point 1\r\n\r\n\r\nPoint 2",
      }),
    ).toBe("> MiniMax Code:\n> Point 1\n>\n> Point 2\n\nWhy specifically point 2?");
    expect(
      formatDiscussionQuotedSourceQuestion("Explain this", {
        author: null,
        text: "b".repeat(520),
      }),
    ).toBe(`> ${"b".repeat(500)}…\n\nExplain this`);

    const q1 = createDiscussionDraftQuote({
      sourceId: "reply-0-0-0",
      author: "Codex",
      text: "Privacy risk is higher",
    })!;
    const q2 = createDiscussionDraftQuote({
      sourceId: "reply-0-0-1",
      author: "Antigravity",
      text: "Separate share-only vs follow-up",
    })!;
    const q1Dup = createDiscussionDraftQuote({
      sourceId: "reply-0-0-0",
      author: "Codex",
      text: "  Privacy risk is higher  ",
    })!;
    const merged = appendDiscussionDraftQuotes(appendDiscussionDraftQuotes([], [q1]), [q1Dup, q2]);
    expect(merged).toEqual([q1, q2]);
    expect(formatDiscussionQuotedSourcesQuestion("Reconcile both points", merged)).toBe(
      "> Codex:\n> Privacy risk is higher\n\n> Antigravity:\n> Separate share-only vs follow-up\n\nReconcile both points",
    );
    expect(removeDiscussionDraftQuote(merged, q1.id)).toEqual([q2]);
  });

  it("decodes round summaries, derives process collapse defaults, default summarizers, and reply chain previews", () => {
    const structuredSummary = {
      member: 1,
      model: "b",
      headline: "Adopt WAL mode first",
      conclusions: [{ text: "Enable `journal_mode=WAL`", members: ["Codex", "AGY"] }],
      disagreements: [
        {
          topic: "Sync mode",
          positions: [
            { member: "Codex", stance: "NORMAL is fast enough" },
            { member: "AGY", stance: "FULL for zero data loss" },
          ],
        },
      ],
      decisions: ["Pick synchronous=NORMAL or FULL"],
    };
    const fallbackSummary = {
      member: 0,
      model: "a",
      headline: "Fallback summary",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "## Summary\n- Keep single writer",
    };

    const steps: WorkflowStep[] = [
      step("summary-0", "sum-0", structuredSummary),
      { ...step("summary-1", "sum-1", null), status: "running" },
      { ...step("summary-2", "sum-2", null), status: "failed", detail: "Timeout" },
      step("summary-3", "sum-3", fallbackSummary),
      step("summary-4", "sum-4", { broken: true }),
    ];

    expect(discussionTurnSummary(steps, 0)).toMatchObject({
      status: "completed",
      summary: structuredSummary,
    });
    expect(discussionTurnSummary(steps, 1)).toMatchObject({
      status: "running",
      summary: null,
    });
    expect(discussionTurnSummary(steps, 2)).toMatchObject({
      status: "failed",
      summary: null,
    });
    expect(discussionTurnSummary(steps, 3)).toMatchObject({
      status: "completed",
      summary: fallbackSummary,
    });
    expect(discussionTurnSummary(steps, 4)).toMatchObject({
      status: "completed",
      summary: null,
    });
    expect(discussionTurnSummary(steps, 5)).toEqual({
      step: undefined,
      status: null,
      summary: null,
    });

    // Latest turn stays expanded even when its summary completes; only older turns auto-collapse.
    expect(
      discussionProcessCollapseDefault({
        turn: 1,
        latestTurnInView: 1,
        visibility: "public",
        automatic: false,
        replyCount: 2,
        hasCompletedSummary: true,
        isRunning: false,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 1,
        latestTurnInView: 1,
        visibility: "public",
        automatic: true,
        replyCount: 4,
        hasCompletedSummary: true,
        isRunning: false,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "public",
        automatic: false,
        replyCount: 2,
        hasCompletedSummary: true,
        isRunning: false,
      }),
    ).toBe(true);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "public",
        automatic: true,
        replyCount: 2,
        hasCompletedSummary: false,
        isRunning: false,
      }),
    ).toBe(true);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "group",
        automatic: false,
        replyCount: 4,
        hasCompletedSummary: false,
        isRunning: false,
      }),
    ).toBe(true);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "public",
        automatic: false,
        replyCount: 3,
        hasCompletedSummary: false,
        isRunning: false,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 1,
        latestTurnInView: 1,
        visibility: "public",
        automatic: true,
        replyCount: 6,
        hasCompletedSummary: false,
        isRunning: false,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "independent",
        automatic: true,
        replyCount: 4,
        hasCompletedSummary: true,
        isRunning: false,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "public",
        automatic: true,
        replyCount: 4,
        hasCompletedSummary: true,
        isRunning: true,
      }),
    ).toBe(false);
    expect(
      discussionProcessCollapseDefault({
        turn: 0,
        latestTurnInView: 1,
        visibility: "public",
        automatic: true,
        replyCount: 1,
        hasCompletedSummary: true,
        isRunning: false,
      }),
    ).toBe(false);

    const models = participants.map(({ model }) => ({ model }));
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: {
          visibility: "public",
          recipients: [0, 1],
          automatic: true,
          followUps: 4,
          quotes: [],
        },
      },
      [
        step("reply-0-0-0", "t0", "First"),
        step("reply-0-0-1", "t1", "Second"),
        step("reply-0-1-1", "t1", "Same speaker again"),
        step("reply-0-2-2", "t2", "[[PASS]]"),
        { ...step("reply-0-3-0", "t0", null), status: "failed" },
        step("message-1", null, {
          visibility: "group",
          audience: [1, 2],
          recipients: [1, 2],
          automatic: false,
          quotes: [],
          question: "Group check",
          models,
        }),
        { ...step("reply-1-0-1", "t1", null), status: "running" },
      ],
    );

    expect(discussionDefaultSummaryMember(timeline[0]!, 3)).toBe(1);
    expect(discussionDefaultSummaryMember(timeline[1]!, 3)).toBe(1);
    expect(
      discussionReplyChainPreview(
        [
          { member: 0, step: step("reply-0-0-0", "t0", "First") },
          { member: 0, step: step("reply-0-1-0", "t0", "Follow up same") },
          { member: 1, step: step("reply-0-2-1", "t1", "Peer") },
          { member: 2, step: step("reply-0-3-2", "t2", "[[PASS]]") },
          { member: 2, step: { ...step("reply-0-4-2", "t2", "Running"), status: "running" } },
          { member: 0, step: step("reply-0-5-0", "t0", "Closing") },
        ],
        input.participants,
      ),
    ).toEqual(["Codex", "AGY", "Codex"]);
  });

  it("formats free-Markdown, legacy structured, and headline-only summaries without duplicating headlines", () => {
    const legacyLabels = {
      conclusions: "Key conclusions",
      disagreements: "Open disagreements",
      decisions: "Needs your decision",
    };

    // Free Markdown is returned verbatim (trimmed) without prepending headline or legacy slots.
    expect(
      discussionSummaryMarkdown(
        {
          member: 1,
          model: "b",
          headline: "Adopt WAL mode",
          conclusions: [{ text: "Ignored legacy conclusion", members: ["Codex"] }],
          disagreements: [],
          decisions: ["Ignored legacy decision"],
          markdown: "  ### Adopt WAL mode\n\n| Option | Latency |\n| --- | --- |\n| WAL | 2ms |  ",
        },
        legacyLabels,
      ),
    ).toBe("### Adopt WAL mode\n\n| Option | Latency |\n| --- | --- |\n| WAL | 2ms |");

    // Legacy structured JSON renders cleanly with localized section headings (and omits them when labels omitted).
    const legacyStructured = {
      member: 1,
      model: "b",
      headline: "Adopt WAL mode first",
      conclusions: [
        { text: "Enable `journal_mode=WAL`", members: ["Codex", "AGY"] },
        { text: "Keep single writer" },
      ],
      disagreements: [
        {
          topic: "Sync mode",
          positions: [
            { member: "Codex", stance: "NORMAL is fast enough" },
            { member: "AGY", stance: "FULL for zero data loss" },
          ],
        },
      ],
      decisions: ["Pick synchronous=NORMAL or FULL"],
    };
    expect(discussionSummaryMarkdown(legacyStructured, legacyLabels)).toBe(
      [
        "### Adopt WAL mode first",
        "#### Key conclusions\n1. Enable `journal_mode=WAL` (Codex, AGY)\n2. Keep single writer",
        "#### Open disagreements\n- **Sync mode**\n  - **Codex**: NORMAL is fast enough\n  - **AGY**: FULL for zero data loss",
        "#### Needs your decision\n- Pick synchronous=NORMAL or FULL",
      ].join("\n\n"),
    );
    expect(discussionSummaryMarkdown(legacyStructured)).toBe(
      [
        "### Adopt WAL mode first",
        "1. Enable `journal_mode=WAL` (Codex, AGY)\n2. Keep single writer",
        "- **Sync mode**\n  - **Codex**: NORMAL is fast enough\n  - **AGY**: FULL for zero data loss",
        "- Pick synchronous=NORMAL or FULL",
      ].join("\n\n"),
    );

    // Legacy headline-only fallback omits heading markers; whitespace markdown falls back; ellipsis placeholder yields empty.
    expect(
      discussionSummaryMarkdown(
        {
          member: 0,
          model: "a",
          headline: "All members agree on keeping one cache tier",
          conclusions: [],
          disagreements: [],
          decisions: [],
          markdown: "   ",
        },
        legacyLabels,
      ),
    ).toBe("All members agree on keeping one cache tier");
    expect(
      discussionSummaryMarkdown(
        {
          member: 0,
          model: "a",
          headline: "…",
          conclusions: [],
          disagreements: [],
          decisions: [],
        },
        legacyLabels,
      ),
    ).toBe("");
  });

  it("indexes completed round summaries in discussion find across legacy structured fields and free Markdown without duplicating headlines", () => {
    const models = participants.map(({ model }) => ({ model }));
    const steps: WorkflowStep[] = [
      step("reply-0-0-0", "t0", "Initial reply"),
      step("reply-0-0-1", "t1", "Second reply"),
      step("summary-0", "sum-0", {
        member: 1,
        model: "b",
        headline: "Headline consensus",
        conclusions: [{ text: "Use `?pure=1` query flag", members: ["Codex"] }],
        disagreements: [
          {
            topic: "Cache TTL",
            positions: [{ member: "AGY", stance: "Keep 60s window" }],
          },
        ],
        decisions: ["Confirm rollout window"],
      }),
      step("message-1", null, {
        visibility: "group",
        audience: [0, 1],
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Group follow-up",
        models,
      }),
      step("reply-1-0-0", "t0", "Group reply A"),
      step("reply-1-0-1", "t1", "Group reply B"),
      step("summary-1", "sum-1", {
        member: 0,
        model: "a",
        headline: "Blue-green rollout",
        conclusions: [],
        disagreements: [],
        decisions: [],
        markdown: "### Blue-green rollout\n\nUse **blue-green** deploy",
      }),
    ];
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Main topic",
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      steps,
    );
    const sources = discussionSources(timeline, input.participants);

    const pureHit = discussionFindResult(timeline, sources, null, 3, "pure=1", steps);
    expect(pureHit.matches).toEqual([
      expect.objectContaining({ id: "summary-0", turn: 0, kind: "summary", member: 1 }),
    ]);
    expect(discussionFindRevealTargets(pureHit.matches[0]!)).toEqual({
      expandCardTurn: null,
      expandProcessTurn: null,
      expandReplyName: null,
    });

    const disagreementHit = discussionFindResult(timeline, sources, null, 3, "60s window", steps);
    expect(disagreementHit.matches.map((match) => match.id)).toEqual(["summary-0"]);

    const decisionHit = discussionFindResult(timeline, sources, null, 3, "rollout window", steps);
    expect(decisionHit.matches.map((match) => match.id)).toEqual(["summary-0"]);

    // Free-Markdown summary whose headline mirrors the first line must count occurrences once (2, not 3).
    const crossViewMarkdownHit = discussionFindResult(
      timeline,
      sources,
      null,
      3,
      "blue-green",
      steps,
    );
    expect(crossViewMarkdownHit.matches).toEqual([]);
    expect(crossViewMarkdownHit.otherViews).toEqual([{ scope: "0,1", audience: [0, 1], count: 2 }]);

    const groupViewMarkdownHit = discussionFindResult(
      timeline,
      sources,
      [0, 1],
      3,
      "blue-green",
      steps,
    );
    expect(groupViewMarkdownHit.matches.map((match) => `${match.id}#${match.occurrence}`)).toEqual([
      "summary-1#0",
      "summary-1#1",
    ]);
  });

  it("builds discussion outline turns across public, independent, private and group scopes and filters PASS replies", () => {
    const models = participants.map(({ model }) => ({ model }));
    const steps: WorkflowStep[] = [
      step("reply-0-0-0", "t0", "Use **SQLite** with WAL mode"),
      step("reply-0-0-1", "t1", "[[PASS]]"),
      step("reply-0-1-1", "t1", "@Codex let's benchmark WAL first"),
      step("reply-0-2-2", "t2", "[[PASS]]"),
      { ...step("reply-0-3-2", "t2", null), status: "failed" },
      step("summary-0", "sum-0", {
        member: 1,
        model: "b",
        headline: "Adopt SQLite WAL after benchmark",
        conclusions: [{ text: "Enable WAL mode", members: ["Codex", "AGY"] }],
        disagreements: [],
        decisions: ["Pick WAL checkpoint interval", "Confirm backup cadence"],
      }),
      step("message-1", null, {
        visibility: "independent",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Compare migration safety across both options without leaking answers",
        models,
      }),
      step("reply-1-0-0", "t0", "Option A stays reversible"),
      { ...step("reply-1-0-1", "t1", "Drafting answer"), status: "running" },
      step("message-2", null, {
        visibility: "single",
        recipients: [1],
        automatic: false,
        quotes: [],
        question: "Private follow-up with AGY",
        models,
      }),
      step("reply-2-0-1", "t1-priv", "Private detail"),
      step("message-3", null, {
        visibility: "group",
        audience: [0, 2],
        recipients: [0, 2],
        automatic: true,
        followUps: 2,
        quotes: [],
        question: "Group alignment",
        models,
      }),
      step("reply-3-0-0", "t0-grp", "Ready to ship"),
      { ...step("summary-3", "sum-3", null), status: "running" },
    ];
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "How should we design local persistence?",
        chat: {
          visibility: "public",
          recipients: [0, 1],
          automatic: true,
          followUps: 4,
          quotes: [],
        },
      },
      steps,
    );

    const outline = discussionOutlineTurns(timeline, steps, input.participants);
    expect(outline).toEqual([
      {
        turn: 0,
        scope: "public",
        audience: null,
        visibility: "public",
        automatic: true,
        title: "How should we design local…",
        rowId: "message-0",
        replies: [
          {
            name: "reply-0-0-0",
            member: 0,
            memberName: "Codex",
            pass: 0,
            replyTo: null,
            preview: "Use SQLite with WAL mode",
            status: "completed",
          },
          {
            name: "reply-0-1-1",
            member: 1,
            memberName: "AGY",
            pass: 1,
            replyTo: "Codex",
            preview: "@Codex let's benchmark WAL first",
            status: "completed",
          },
        ],
        summary: {
          status: "completed",
          hasContent: true,
        },
        isRunning: false,
      },
      {
        turn: 1,
        scope: "public",
        audience: null,
        visibility: "independent",
        automatic: false,
        title: "Compare migration safety across…",
        rowId: "message-1",
        replies: [
          {
            name: "reply-1-0-0",
            member: 0,
            memberName: "Codex",
            pass: 0,
            replyTo: null,
            preview: "Option A stays reversible",
            status: "completed",
          },
          {
            name: "reply-1-0-1",
            member: 1,
            memberName: "AGY",
            pass: 0,
            replyTo: null,
            preview: "Drafting answer",
            status: "running",
          },
        ],
        summary: null,
        isRunning: true,
      },
      {
        turn: 2,
        scope: "1",
        audience: [1],
        visibility: "single",
        automatic: false,
        title: "Private follow-up with AGY",
        rowId: "message-2",
        replies: [
          {
            name: "reply-2-0-1",
            member: 1,
            memberName: "AGY",
            pass: 0,
            replyTo: null,
            preview: "Private detail",
            status: "completed",
          },
        ],
        summary: null,
        isRunning: false,
      },
      {
        turn: 3,
        scope: "0,2",
        audience: [0, 2],
        visibility: "group",
        automatic: true,
        title: "Group alignment",
        rowId: "message-3",
        replies: [
          {
            name: "reply-3-0-0",
            member: 0,
            memberName: "Codex",
            pass: 0,
            replyTo: null,
            preview: "Ready to ship",
            status: "completed",
          },
        ],
        summary: {
          status: "running",
          hasContent: false,
        },
        isRunning: true,
      },
    ]);

    const emptySummarySteps = steps.map((entry) =>
      entry.name === "summary-0"
        ? step("summary-0", "sum-0", {
            member: 1,
            model: "b",
            headline: "…",
            conclusions: [],
            disagreements: [],
            decisions: [],
          })
        : entry,
    );
    expect(
      discussionOutlineTurns(timeline, emptySummarySteps, input.participants)[0]?.summary,
    ).toEqual({
      status: "completed",
      hasContent: false,
    });
  });

  it("picks the turn spanning the scroll-spy reading anchor or the closest visible turn", () => {
    expect(discussionVisibleTurnFromRects(100, [])).toBeNull();
    // Anchor line is containerTop + 120 = 220.
    expect(
      discussionVisibleTurnFromRects(100, [
        { turn: 0, top: 80, bottom: 260 },
        { turn: 1, top: 284, bottom: 520 },
      ]),
    ).toBe(0);
    // Anchor sits in the gap between turn 0 (bottom 200) and turn 1 (top 224) -> turn 1 is closer.
    expect(
      discussionVisibleTurnFromRects(100, [
        { turn: 0, top: -100, bottom: 200 },
        { turn: 1, top: 224, bottom: 520 },
      ]),
    ).toBe(1);
    // Turn 0 is completely scrolled above containerTop (bottom <= 100); pick visible turn 1.
    expect(
      discussionVisibleTurnFromRects(100, [
        { turn: 0, top: -200, bottom: 90 },
        { turn: 1, top: 400, bottom: 600 },
      ]),
    ).toBe(1);
    // Exact boundary at anchor prefers the newly entering turn.
    expect(
      discussionVisibleTurnFromRects(100, [
        { turn: 0, top: 40, bottom: 220 },
        { turn: 1, top: 220, bottom: 440 },
      ]),
    ).toBe(1);
  });

  it("discovers follow-up replies from mid-discussion added members and handles dynamic roster helpers", () => {
    const claudeId = ProviderInstanceId.make("claude");
    const addedParticipant = {
      name: "Claude",
      instanceId: claudeId,
      model: "claude-sonnet-4-6",
    };
    const twoMemberInput = discussionInput(
      "project",
      sha,
      "Initial topic",
      "chat",
      [codex, agy],
      names,
    )!;
    const expandedParticipants = [...twoMemberInput.participants, addedParticipant];
    const expandedModels = expandedParticipants.map(({ model }) => ({ model }));

    const steps: WorkflowStep[] = [
      step("reply-0-0-0", "t0-codex", "Codex initial reply"),
      step("reply-0-0-1", "t0-agy", "AGY initial reply"),
      step(discussionMemberStep(0), null, { _tag: "add", participant: addedParticipant }),
      step("message-1", null, {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        followUps: 3,
        quotes: [],
        question: "Open floor with newly added Claude",
        models: expandedModels,
        members: expandedParticipants,
      }),
      step("reply-1-0-0", "t1-codex", "Codex opens turn 1"),
      step("reply-1-0-1", "t1-agy", "AGY responds on turn 1"),
      step("reply-1-0-2", "t1-claude", "Claude joins turn 1"),
      // Follow-up reply from newly added member index 2 (>= input.participants.length = 2)
      step("reply-1-1-2", "t1-claude-fu", "Claude follow-up insight"),
      step(discussionMemberStep(1), null, { _tag: "remove", member: 1 }),
      step("message-2", null, {
        visibility: "single",
        audience: [1],
        recipients: [1],
        automatic: false,
        quotes: [],
        question: "Earlier private check with AGY",
        models: expandedModels,
        members: expandedParticipants,
      }),
      step("reply-2-0-1", "t2-agy-priv", "AGY private reply"),
      step("message-3", null, {
        visibility: "public",
        recipients: [0, 2],
        automatic: false,
        quotes: [],
        question: "Public turn after removing AGY",
        models: expandedModels,
        members: expandedParticipants,
        removedMembers: [1],
      }),
      step("reply-3-0-0", "t3-codex", "Codex reply after removal"),
      step("reply-3-0-2", "t3-claude", "Claude reply after removal"),
    ];

    const roster = resolveDiscussionRoster(twoMemberInput.participants, steps);
    expect(roster.participants).toHaveLength(3);
    expect(roster.activeMembers).toEqual([0, 2]);
    expect(roster.removedMembers).toEqual([1]);

    const timeline = discussionTimeline(
      {
        ...twoMemberInput,
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      steps,
    );

    // Follow-up reply from index 2 (Claude) must be discovered on turn 1.
    expect(timeline[1]?.replies.map((reply) => `${reply.name}:${reply.member}`)).toEqual([
      "reply-1-0-0:0",
      "reply-1-0-1:1",
      "reply-1-0-2:2",
      "reply-1-1-2:2",
    ]);

    // Public view includes turn 3 even with removedMembers set; removed member's private branch stays visible.
    expect(
      discussionViewItems(timeline, null, roster.participants.length).map((t) => t.turn),
    ).toEqual([0, 1, 3]);
    expect(
      discussionViewItems(timeline, [1], roster.participants.length).map((t) => t.turn),
    ).toEqual([2]);
    expect(discussionBranchSummaries(timeline, roster.participants.length)).toEqual([
      { audience: [1], count: 1 },
    ]);

    const sources = discussionSources(timeline, roster.participants);
    expect(sources.find((source) => source.id === "reply-1-1-2")).toMatchObject({
      author: "Claude",
      text: "Claude follow-up insight",
      scope: "public",
    });

    const outline = discussionOutlineTurns(timeline, steps, roster.participants);
    expect(outline[1]?.replies.map((reply) => reply.memberName)).toEqual([
      "Codex",
      "AGY",
      "Claude",
      "Claude",
    ]);

    const find = discussionFindResult(
      timeline,
      sources,
      null,
      roster.participants.length,
      "follow-up insight",
      steps,
    );
    expect(find.matches.map((match) => match.id)).toEqual(["reply-1-1-2"]);

    const envId = EnvironmentId.make("env-1");
    const summaries = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: null,
      participants: roster.participants,
      selections: expandedParticipants.map(({ instanceId, model }) => ({ instanceId, model })),
      discussionEnvironmentId: envId,
      runActive: true,
    });
    expect(summaries.map((member) => `${member.index}:${member.name}:${member.status}`)).toEqual([
      "0:Codex:completed",
      "1:AGY:completed",
      "2:Claude:completed",
    ]);

    // Default summary member skips removed members (e.g. turn 0 last responder AGY=1 is removed -> picks Codex=0).
    const removedSet = new Set(roster.removedMembers);
    expect(discussionDefaultSummaryMember(timeline[0]!, roster.participants.length)).toBe(1);
    expect(
      discussionDefaultSummaryMember(timeline[0]!, roster.participants.length, removedSet),
    ).toBe(0);
    // Turn 1 last responder is active Claude=2 -> picks 2.
    expect(
      discussionDefaultSummaryMember(timeline[1]!, roster.participants.length, removedSet),
    ).toBe(2);
  });

  it("disambiguates new discussion member names case-insensitively across active and removed participants", () => {
    const displayNames = new Map<string, string>([
      [codex.instanceId, "Codex"],
      [agy.instanceId, "Antigravity"],
    ]);

    expect(nextDiscussionMemberName([], codex.instanceId, displayNames)).toBe("Codex");
    expect(nextDiscussionMemberName([{ name: "codex" }], codex.instanceId, displayNames)).toBe(
      "Codex (2)",
    );
    // Still increments past names held by removed participants (caller passes full roster.participants).
    expect(
      nextDiscussionMemberName(
        [{ name: "Codex" }, { name: "CODEX (2)" }, { name: "Antigravity" }],
        codex.instanceId,
        displayNames,
      ),
    ).toBe("Codex (3)");
    // Falls back to instanceId when display name map has no entry.
    expect(nextDiscussionMemberName([{ name: "custom-agent" }], "custom-agent", displayNames)).toBe(
      "custom-agent (2)",
    );
  });

  it("includes optional summaryModel on discussionInput, resolves dedicated summary attribution, and indexes dedicated summaries in find", () => {
    const claudeInstanceId = ProviderInstanceId.make("claude-judge");
    const withSummary = discussionInput(
      "project",
      sha,
      question,
      "chat",
      participants,
      names,
      "full-access",
      {
        instanceId: claudeInstanceId,
        model: " claude-sonnet-4-6 ",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    )!;
    expect(withSummary.summaryModel).toEqual({
      instanceId: claudeInstanceId,
      model: "claude-sonnet-4-6",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(
      decodeDiscussionStartInput({
        idempotencyKey: "summary-model-key",
        discussion: withSummary,
      }).discussion.summaryModel,
    ).toEqual({
      instanceId: claudeInstanceId,
      model: "claude-sonnet-4-6",
      options: [{ id: "reasoningEffort", value: "high" }],
    });

    const withoutSummary = discussionInput(
      "project",
      sha,
      question,
      "chat",
      participants,
      names,
      "full-access",
      null,
    )!;
    expect("summaryModel" in withoutSummary).toBe(false);

    const emptyOptionsSummary = discussionInput(
      "project",
      sha,
      question,
      "chat",
      participants,
      names,
      "full-access",
      {
        instanceId: claudeInstanceId,
        model: "claude-sonnet-4-6",
        options: [],
      },
    )!;
    expect(emptyOptionsSummary.summaryModel).toEqual({
      instanceId: claudeInstanceId,
      model: "claude-sonnet-4-6",
    });

    const serverProviders: ServerProvider[] = [
      {
        instanceId: codex.instanceId,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [{ slug: "a", name: "GPT-5.4", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      },
      {
        instanceId: agy.instanceId,
        driver: ProviderDriverKind.make("antigravity"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [{ slug: "b", name: "Gemini 4 Neon", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      },
      {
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
    ];
    const providerEntries = deriveProviderInstanceEntries(serverProviders);
    const modelOptions = new Map<ProviderInstanceId, ReadonlyArray<{ slug: string; name: string }>>(
      [[claudeInstanceId, [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Custom)" }]]],
    );

    const participantAttr = resolveDiscussionSummaryAttribution(
      { member: 1, model: "b" },
      input.participants,
      providerEntries,
      modelOptions,
    );
    expect(participantAttr.label).toBe("AGY");
    expect(participantAttr.provider?.instanceId).toBe(agy.instanceId);
    expect(participantAttr.isDedicated).toBe(false);

    const dedicatedFromOptions = resolveDiscussionSummaryAttribution(
      {
        instanceId: claudeInstanceId,
        author: "claude-sonnet-4-6",
        model: "claude-sonnet-4-6",
      },
      input.participants,
      providerEntries,
      modelOptions,
    );
    expect(dedicatedFromOptions.label).toBe("Claude Sonnet 4.6 (Custom)");
    expect(dedicatedFromOptions.provider?.instanceId).toBe(claudeInstanceId);
    expect(dedicatedFromOptions.isDedicated).toBe(true);

    const dedicatedFromProviderModels = resolveDiscussionSummaryAttribution(
      {
        instanceId: claudeInstanceId,
        model: "claude-sonnet-4-6",
      },
      input.participants,
      providerEntries,
    );
    expect(dedicatedFromProviderModels.label).toBe("Claude Sonnet 4.6");
    expect(dedicatedFromProviderModels.provider?.instanceId).toBe(claudeInstanceId);
    expect(dedicatedFromProviderModels.isDedicated).toBe(true);

    const dedicatedWithCustomAuthor = resolveDiscussionSummaryAttribution(
      {
        instanceId: claudeInstanceId,
        author: "Independent Referee",
        model: "claude-sonnet-4-6",
      },
      input.participants,
      providerEntries,
      modelOptions,
    );
    expect(dedicatedWithCustomAuthor.label).toBe("Independent Referee");
    expect(dedicatedWithCustomAuthor.isDedicated).toBe(true);

    const dedicatedUnknown = resolveDiscussionSummaryAttribution(
      { model: "unlisted-judge-v1" },
      input.participants,
      providerEntries,
    );
    expect(dedicatedUnknown).toEqual({
      label: "unlisted-judge-v1",
      provider: undefined,
      isDedicated: true,
    });

    const dedicatedSteps: WorkflowStep[] = [
      step("reply-0-0-0", "t0", "Codex proposal"),
      step("reply-0-0-1", "t1", "AGY proposal"),
      step("summary-0", "sum-0", {
        instanceId: claudeInstanceId,
        author: "claude-sonnet-4-6",
        model: "claude-sonnet-4-6",
        headline: "Dedicated arbiter recommends phased rollout",
        conclusions: [{ text: "Roll out behind a feature flag", members: ["Codex", "AGY"] }],
        disagreements: [],
        decisions: ["Approve canary percentage"],
      }),
    ];
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      dedicatedSteps,
    );
    const sources = discussionSources(timeline, input.participants);
    const findHit = discussionFindResult(
      timeline,
      sources,
      null,
      3,
      "phased rollout",
      dedicatedSteps,
    );
    expect(findHit.matches).toEqual([
      expect.objectContaining({ id: "summary-0", turn: 0, kind: "summary", member: null }),
    ]);
  });

  it("derives collapsible/expanded discussion process state and applies batch overrides cleanly", () => {
    const models = participants.map(({ model }) => ({ model }));
    const base = { models, quotes: [] as string[] };
    const steps: WorkflowStep[] = [
      // Turn 0: open-floor multi-reply earlier turn (collapsed by default)
      step("reply-0-0-0", "t0-0", "Codex turn 0"),
      step("reply-0-0-1", "t0-1", "AGY turn 0"),
      // Turn 1: independent multi-reply turn (excluded)
      step("message-1", null, {
        ...base,
        visibility: "independent",
        recipients: [0, 1],
        automatic: false,
        question: "Independent check",
      }),
      step("reply-1-0-0", "t1-0", "Codex independent"),
      step("reply-1-0-1", "t1-1", "AGY independent"),
      // Turn 2: public single-reply turn (excluded)
      step("message-2", null, {
        ...base,
        visibility: "public",
        recipients: [0],
        automatic: false,
        question: "Single speaker check",
      }),
      step("reply-2-0-0", "t2-0", "Codex solo reply"),
      // Turn 3: group multi-reply turn (latest in its own scope, expanded by default)
      step("message-3", null, {
        ...base,
        visibility: "group",
        audience: [0, 1],
        recipients: [0, 1],
        automatic: true,
        followUps: 2,
        question: "Group follow-up",
      }),
      step("reply-3-0-0", "t3-0", "Codex group"),
      step("reply-3-0-1", "t3-1", "AGY group"),
      // Turn 4: private single-reply turn (excluded)
      step("message-4", null, {
        ...base,
        visibility: "single",
        audience: [0],
        recipients: [0],
        automatic: false,
        question: "Private follow-up",
      }),
      step("reply-4-0-0", "t4-0", "Codex private"),
      // Turn 5: latest public multi-reply turn (expanded by default)
      step("message-5", null, {
        ...base,
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        question: "Final public check",
      }),
      step("reply-5-0-0", "t5-0", "Codex turn 5"),
      step("reply-5-0-1", "t5-1", "AGY turn 5"),
    ];
    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Round 0 open floor",
        chat: { ...base, visibility: "public", recipients: [0, 1], automatic: true, followUps: 2 },
      },
      steps,
    );

    const initial = discussionCollapsibleProcessState({
      allTimeline: timeline,
      memberCount: participants.length,
      steps,
      processOpenOverrides: new Map(),
      latestAllTurn: 5,
      runEnded: false,
      runStatus: "waiting",
    });
    expect(initial).toEqual({
      collapsibleTurns: [0, 3, 5],
      expandedTurns: [3, 5],
    });

    // Running turns (in-flight reply or awaiting follow-up) are excluded from collapsibleTurns.
    const runningSteps = steps.map((entry) =>
      entry.name === "reply-5-0-1" ? { ...entry, status: "running" as const } : entry,
    );
    const runningTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Round 0 open floor",
        chat: { ...base, visibility: "public", recipients: [0, 1], automatic: true, followUps: 2 },
      },
      runningSteps,
    );
    expect(
      discussionCollapsibleProcessState({
        allTimeline: runningTimeline,
        memberCount: participants.length,
        steps: runningSteps,
        processOpenOverrides: new Map(),
        latestAllTurn: 5,
        runEnded: false,
        runStatus: "running",
      }),
    ).toEqual({
      collapsibleTurns: [0, 3],
      expandedTurns: [3],
    });

    // Batch collapse all collapses across public and group channels; repeating is a no-op.
    const collapsedAll = setDiscussionProcessOverrides(new Map(), initial.collapsibleTurns, false);
    expect(
      discussionCollapsibleProcessState({
        allTimeline: timeline,
        memberCount: participants.length,
        steps,
        processOpenOverrides: collapsedAll,
        latestAllTurn: 5,
        runEnded: false,
        runStatus: "waiting",
      }),
    ).toEqual({
      collapsibleTurns: [0, 3, 5],
      expandedTurns: [],
    });
    expect(setDiscussionProcessOverrides(collapsedAll, initial.collapsibleTurns, false)).toBe(
      collapsedAll,
    );
    expect(setDiscussionProcessOverrides(collapsedAll, [], true)).toBe(collapsedAll);

    // Individual override toggling one turn back open puts state back into mixed expanded mode.
    const reopenedOne = new Map(collapsedAll).set(0, true);
    expect(
      discussionCollapsibleProcessState({
        allTimeline: timeline,
        memberCount: participants.length,
        steps,
        processOpenOverrides: reopenedOne,
        latestAllTurn: 5,
        runEnded: false,
        runStatus: "waiting",
      }),
    ).toEqual({
      collapsibleTurns: [0, 3, 5],
      expandedTurns: [0],
    });

    // Batch expand all opens every collapsible turn across all channels.
    const expandedAll = setDiscussionProcessOverrides(collapsedAll, initial.collapsibleTurns, true);
    expect(
      discussionCollapsibleProcessState({
        allTimeline: timeline,
        memberCount: participants.length,
        steps,
        processOpenOverrides: expandedAll,
        latestAllTurn: 5,
        runEnded: false,
        runStatus: "waiting",
      }),
    ).toEqual({
      collapsibleTurns: [0, 3, 5],
      expandedTurns: [0, 3, 5],
    });
  });
});
