import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  discussionContextRecord,
  discussionHandoffReferences,
  formatComposerContextReference,
  projectComposerContextForProvider,
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_PASS,
  DISCUSSION_PINNED_TAG,
  DISCUSSION_WORKFLOW,
  discussionDeliveryStep,
  discussionImplStep,
  discussionMemberStep,
  discussionMessageStep,
  discussionProjectTag,
  discussionReplyStep,
  discussionStageReviewStep,
  resolveDiscussionStageReviewForThread,
  type DiscussionHistoryMeta,
  type DiscussionImplementationLink,
  type DiscussionInput,
  type DiscussionMessage,
  type DiscussionTurnIndexEntry,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "./state/providerInstanceDisplay.ts";
import {
  DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS,
  DISCUSSION_MEMBER_ACCENTS,
  DISCUSSION_MEMBER_MENTION_SCHEME,
  MAX_DISCUSSION_DRAFT_QUOTES,
  MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
  annotateDiscussionMemberMentionsMarkdown,
  appendDiscussionDraftQuotes,
  buildDiscussionHandoffSeed,
  buildDiscussionImplementationPrompt,
  buildDiscussionReviewDefaultPrompt,
  buildSidebarDiscussionMenuItems,
  canUseDiscussionSwarmToggle,
  buildDiscussionImplementationStatusQueryItems,
  canConfirmDiscussionImplementationMerge,
  canConfirmDiscussionWorktreeCleanup,
  chunkDiscussionImplementationStatusQueryItems,
  clampDiscussionFollowUps,
  isDiscussionImplementationStatusVerifiedCheckout,
  isDiscussionImplementationVerifiedIncluded,
  partitionDiscussionImplementationRows,
  resolveAutopilotDeliveryCompareBase,
  type VcsImplementationStatusItem,
  collectSidebarDiscussions,
  createDiscussionDraftQuote,
  deriveDiscussionAutopilotDisplay,
  deriveDiscussionStageReviewDisplay,
  discussionActiveMemberSummaries,
  discussionAutopilotStep,
  discussionBranchContext,
  discussionBranchSummaries,
  discussionCollapsibleProcessState,
  discussionCompactMemberTarget,
  discussionCompactableMembers,
  discussionDefaultSummaryMember,
  discussionDisplayTitle,
  discussionFindResult,
  discussionFindRevealTargets,
  discussionIndependentPriorRoundCount,
  discussionInheritedContextCount,
  discussionInheritedContextCounts,
  discussionInput,
  discussionLifecycleStatus,
  discussionMemberAccent,
  discussionMemberColorSlot,
  isDiscussionFollowUpPreset,
  parseDiscussionFollowUpsInput,
  resolveContinueDiscussionFollowUps,
  resolveDiscussionAutopilotContinueTargets,
  sanitizeDiscussionFollowUpsInput,
  discussionMentionedSkills,
  discussionMentions,
  discussionMessageAudience,
  discussionNextTurn,
  discussionOutlineTurns,
  discussionPlainSummary,
  discussionPublicTurnCount,
  discussionQuestionText,
  discussionQueuedCancelDraftRestore,
  discussionQueuedSummary,
  discussionQuotePreview,
  discussionReplyChainPreview,
  discussionReplyTo,
  discussionResolveReferencedQuote,
  discussionResolveReferencedSource,
  discussionRunningScopes,
  discussionSendActionMode,
  discussionSources,
  discussionStepTimestamp,
  discussionStreamText,
  discussionSummaryMarkdown,
  discussionTimeline,
  discussionTurnSummary,
  discussionTurnTimestamp,
  discussionUnsupportedSlashCommand,
  discussionViewItems,
  discussionVisibleTurnFromRects,
  discussionWorkLabel,
  effectiveDiscussionReviewTurns,
  findDiscussionMemberMentions,
  findDiscussionSourceFromMessages,
  findDiscussionSourcesFromMessages,
  formatDiscussionAutopilotPauseReason,
  formatDiscussionDeliveryBadge,
  formatDiscussionDeliveryTooltip,
  formatDiscussionMemberMentionHref,
  formatDiscussionPreSendFailureReason,
  formatDiscussionQueuedScope,
  formatDiscussionQuotedSourcesQuestion,
  formatDiscussionReplyToQuestion,
  formatDiscussionStageReviewAutoStopReason,
  formatDiscussionStageReviewStage,
  groupSidebarProjectEntries,
  hasDiscussionHandoffText,
  hasDiscussionReviewAfterFailedStageReview,
  independentTurnState,
  isDiscussionAutopilotOwningStageReviewBanner,
  isDiscussionPublicTurn,
  isScratchDiscussionProject,
  isTypingLeadingDiscussionMention,
  mergeSidebarSearchResults,
  nextDiscussionAutopilotSeq,
  nextDiscussionMemberName,
  parseDiscussionMemberMentionHref,
  parseDiscussionSearchParam,
  partitionSidebarDiscussionGroups,
  reconcileDraftAutopilotOnMemberRemoved,
  removeDiscussionDraftQuote,
  resolveDiscussionActiveMemberThreadIds,
  resolveDiscussionAutopilot,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionHandoffBase,
  resolveDiscussionPublicTitle,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionMemberDelivery,
  resolveDiscussionMemberMemoryEligibility,
  resolveDiscussionMissingReplyReason,
  resolveDiscussionReviewStagedState,
  resolveDiscussionStageReviewRearmPlan,
  resolveDiscussionStageReviewRerunPlan,
  resolveDiscussionSummaryAttribution,
  resolveDiscussionTurnDeliveries,
  resolveNewDiscussionProjects,
  searchSidebarDiscussions,
  selectDiscussionImplementationTargetTurn,
  setDiscussionProcessOverrides,
  shareSelection,
  shouldShowDiscussionScrollToBottom,
  sidebarDiscussionKey,
  toggleDiscussionModel,
  visibleArchivedSidebarDiscussions,
  type DiscussionImplementationThreadShell,
} from "./discussion.ts";
import type { EnvironmentProject } from "./state/models.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");
const PROJ_SCRATCH = ProjectId.make("proj-scratch");
const SHA = "a".repeat(40);

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const agy = { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" };
const claude = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };
const names = new Map<string, string>([
  [codex.instanceId, "Codex"],
  [agy.instanceId, "AGY"],
  [claude.instanceId, "Claude"],
]);

function makeStep(
  name: string,
  threadId: string | null,
  result: WorkflowStep["result"],
  overrides: Partial<WorkflowStep> = {},
): WorkflowStep {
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
    startedAt: "2026-06-01T10:00:00.000Z",
    endedAt: "2026-06-01T10:00:05.000Z",
    ...overrides,
  };
}

function makeRun(runId: string, overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId,
    workflow: DISCUSSION_WORKFLOW,
    version: 1,
    title: `Discussion ${runId}`,
    status: "waiting",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags: [discussionProjectTag(PROJ_A)],
    startedAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeProvider(
  instanceId: ProviderInstanceId,
  driver: ServerProvider["driver"],
  options: {
    readonly modelSlug?: string;
    readonly modelName?: string;
    readonly canCompact?: boolean;
    readonly enabled?: boolean;
  } = {},
): ServerProvider {
  return {
    instanceId,
    driver,
    enabled: options.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-06-01T10:00:00.000Z",
    models: options.modelSlug
      ? [
          {
            slug: options.modelSlug,
            name: options.modelName ?? options.modelSlug,
            isCustom: false,
            capabilities: null,
          },
        ]
      : [],
    slashCommands: options.canCompact ? [{ name: "compact", description: "Compact context" }] : [],
    skills: [],
  };
}

function makeProject(
  id: ProjectId,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId: ENV_LOCAL,
    id,
    title: `Project ${id}`,
    workspaceRoot: `/repos/${id}`,
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity: {
      canonicalKey: `repo:${id}`,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `git@example.com:org/${id}.git`,
      },
      displayName: `org/${id}`,
      provider: SourceControlProviderKind.make("github"),
      owner: "org",
      name: id,
      rootPath: `/repos/${id}`,
    },
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("client-runtime discussion logic", () => {
  it("builds discussion inputs, disambiguates member names, and routes leading mentions", () => {
    const picked = toggleDiscussionModel([codex], agy);
    expect(picked).toEqual([codex, agy]);
    expect(toggleDiscussionModel(picked, codex)).toEqual([agy]);

    const secondCodex = { instanceId: codex.instanceId, model: "o3" };
    const built = discussionInput(
      PROJ_A,
      SHA,
      "Compare persistence designs",
      "chat",
      [codex, agy, secondCodex],
      names,
      "approval-required",
      { instanceId: claude.instanceId, model: " claude-sonnet-4-6 ", options: [] },
    )!;
    expect(built.participants.map((member) => member.name)).toEqual(["Codex", "AGY", "Codex (2)"]);
    expect(built.runtimeMode).toBe("approval-required");
    expect(built.summaryModel).toEqual({
      instanceId: claude.instanceId,
      model: "claude-sonnet-4-6",
    });
    expect(discussionInput(PROJ_A, null, "q", "chat", [codex, agy], names)).toBeNull();
    expect(discussionInput(PROJ_A, SHA, "q", "chat", [codex], names)).toBeNull();

    expect(nextDiscussionMemberName(built.participants, codex.instanceId, names)).toBe("Codex (3)");
    expect(discussionMentions("@Codex (2)，@AGY thoughts?", built.participants)).toEqual([2, 1]);
    expect(discussionMentions("@typo thoughts?", built.participants)).toBeNull();
    // Removed or nonexistent numbered duplicate mentions must never fall back to the shorter base name.
    const removedSecondCodex = [built.participants[0]!, built.participants[1]!];
    expect(discussionMentions("@Codex (2) hello", removedSecondCodex)).toBeNull();
    expect(discussionMentions("@Codex (3) hello", built.participants)).toBeNull();
    expect(discussionMentions("@AGY @Codex (2) hello", removedSecondCodex)).toBeNull();
    expect(discussionMentions("@Codex, (2) keep going", removedSecondCodex)).toEqual([0]);
    expect(discussionMentions("@Codex (note) keep going", removedSecondCodex)).toEqual([0]);
    expect(
      isTypingLeadingDiscussionMention(
        "@Codex (2) hello",
        [{ name: "Codex" }, { name: "AGY" }],
        [0, 1],
      ),
    ).toBe(false);
    expect(
      discussionReplyTo(
        { member: 1, name: "reply-0-1-1", step: makeStep("reply-0-1-1", "t1", "@Codex (2) check") },
        1,
        [
          { member: 0, name: "reply-0-0-0", step: makeStep("reply-0-0-0", "t0", "hi") },
          {
            member: 1,
            name: "reply-0-1-1",
            step: makeStep("reply-0-1-1", "t1", "@Codex (2) check"),
          },
        ],
        built.participants,
      ),
    ).toBe("Codex (2)");
    expect(
      isTypingLeadingDiscussionMention(
        "@Claude Co",
        [{ name: "Claude Code" }, { name: "AGY" }],
        [0, 1],
      ),
    ).toBe(true);
    expect(
      discussionMentionedSkills("请用$code-review检查", [
        { name: "code-review" },
        { name: "plan" },
      ]),
    ).toEqual([{ name: "code-review" }]);
  });

  it("strips Markdown cleanly for plain summaries without damaging identifiers, globs, or single tildes", () => {
    expect(
      discussionPlainSummary(
        "# **Ready** [open](file:///C:/Users/me/a.ts) ![diagram](image.png) `foo_bar.ts` foo_bar.ts ~~old~~ *new*\n> - next",
      ),
    ).toBe("Ready open diagram foo_bar.ts foo_bar.ts old new next");
    expect(
      discussionPlainSummary("```ts\nconst x = 1;\n```\n* __bold__  _italic_\tfoo_bar_baz"),
    ).toBe("const x = 1; bold italic foo_bar_baz");
    expect(
      discussionPlainSummary(
        "> [!NOTE]\n> Keep ~/notes ~10ms and src/**/*.ts with **SQLite**（~~旧方案~~）",
      ),
    ).toBe("Keep ~/notes ~10ms and src/**/*.ts with SQLite（旧方案）");
    expect(discussionPlainSummary("| Option | Latency |\n| --- | --- |\n| **WAL** | `2ms` |")).toBe(
      "Option Latency WAL 2ms",
    );
    expect(discussionStreamText("[[PAS")).toBe("");
    expect(discussionStreamText("Ready")).toBe("Ready");
    expect(
      discussionWorkLabel(
        "Read /Users/me/.t3/worktrees/app/discussion-abc/src/main.ts",
        "/Users/me/.t3/worktrees/app/discussion-abc",
      ),
    ).toBe("Read src/main.ts");
    expect(discussionDisplayTitle("\n  @Codex  Compare\toptions \nLine 2")).toBe(
      "@Codex Compare options",
    );
  });

  it("preserves fenced code block text, trailing plain-text hashes, quotes, entities, thread autolinks, and Codex directives", () => {
    // Fenced code blocks (backticks, tildes, blockquoted, list-nested, indented) keep literal `> file` and markup.
    expect(discussionPlainSummary("```sh\necho hi\n> file\n>> append\n```")).toBe(
      "echo hi > file >> append",
    );
    expect(discussionPlainSummary("~~~sh\n```\n> file\n~~~")).toBe("``` > file");
    expect(discussionPlainSummary("> ```sh\n> echo hi\n> > file\n> ```")).toBe("echo hi > file");
    expect(discussionPlainSummary("> > ```sh\n> > > nested\n> > ```")).toBe("> nested");
    expect(discussionPlainSummary("> ```sh\n> > file\n**outside**")).toBe("> file outside");
    expect(discussionPlainSummary("- Run:\n  ```sh\n  > file\n  ```")).toBe("Run: > file");
    expect(discussionPlainSummary("- ```sh\n  > file\n  ```")).toBe("> file");
    expect(discussionPlainSummary("1. Run:\n    ```sh\n    > file\n    ```")).toBe("Run: > file");
    expect(discussionPlainSummary("Example:\n\n    > file\n    **literal** &amp; #")).toBe(
      "Example: > file **literal** &amp; #",
    );
    expect(
      discussionPlainSummary(
        '```md\n# **bold** &amp; <div> <t3-thread://v1/t1> :codex-file-citation{path="/a.ts"} #\n```',
      ),
    ).toBe('# **bold** &amp; <div> <t3-thread://v1/t1> :codex-file-citation{path="/a.ts"} #');

    // Only closing ATX heading hashes are stripped; plain text ending with ` #` is preserved.
    expect(discussionPlainSummary("Track issue #")).toBe("Track issue #");
    expect(discussionPlainSummary("Compare C# and F# #")).toBe("Compare C# and F# #");
    expect(discussionPlainSummary("Section ###   ")).toBe("Section ###");
    expect(discussionPlainSummary("####### not heading ##")).toBe("####### not heading ##");
    expect(discussionPlainSummary("#hashtag #")).toBe("#hashtag #");
    expect(discussionPlainSummary("> Quoted line #")).toBe("Quoted line #");
    expect(discussionPlainSummary("- List item #")).toBe("List item #");
    expect(discussionPlainSummary("# Heading #")).toBe("Heading");
    expect(discussionPlainSummary("## Heading ##   ")).toBe("Heading");
    expect(discussionPlainSummary("### Heading###")).toBe("Heading###");
    expect(discussionPlainSummary("## Heading \\#")).toBe("Heading #");
    expect(discussionPlainSummary("### ###")).toBe("");
    expect(discussionPlainSummary("> ## Quoted heading ##")).toBe("Quoted heading");
    expect(discussionPlainSummary("Title\n===")).toBe("Title");

    // Quotes & GitHub alert callout markers.
    expect(
      discussionPlainSummary("Done.\n\n> [!warning]\n> The cache is cold.\n\n> [!TIP] Keep this."),
    ).toBe("Done. The cache is cold. [!TIP] Keep this.");
    expect(discussionPlainSummary("> First\n>\n> [!NOTE]\n> Second")).toBe("First [!NOTE] Second");

    // HTML entities & raw HTML outside code, kept literal inside code.
    expect(
      discussionPlainSummary(
        "A &amp; B &lt;T&gt; &quot;q&quot; &apos;s&apos; &#39;ok&#x27; foo&nbsp;bar &mdash; \\&amp; `&amp; &#39;`",
      ),
    ).toBe("A & B <T> \"q\" 's' 'ok' foo bar — &amp; &amp; &#39;");
    expect(
      discussionPlainSummary(
        "<dl><dt><code>--force</code>:</dt><dd><p>Skips &amp; runs.</p><p>Two.</p></dd></dl><!-- hidden -->",
      ),
    ).toBe("--force: Skips & runs. Two.");
    expect(discussionPlainSummary('<img src="a.png" alt="A &amp; B">')).toBe("A & B");
    expect(
      discussionPlainSummary(
        "[![build](https://x/b.svg)](https://x/ci)[![coverage](https://x/c.svg)](https://x/cov)![](https://x/e.svg)![license](https://x/l.svg)",
      ),
    ).toBe("build coverage license");
    expect(
      discussionPlainSummary(
        '![one](https://x/1.svg)<img src="https://x/2.svg" alt="two">[![three](https://x/3.svg)](https://x/3)',
      ),
    ).toBe("one two three");
    expect(
      discussionPlainSummary(
        "[foo ![build](https://x/b.svg)](https://x/ci)![license](https://x/l.svg)",
      ),
    ).toBe("foo buildlicense");
    expect(discussionPlainSummary("![a](x)*![b](y)*")).toBe("ab");
    expect(discussionPlainSummary("**![a](x)**![b](y)")).toBe("ab");
    expect(discussionPlainSummary("**![a](x)![b](y)**")).toBe("a b");
    expect(discussionPlainSummary("![a](x)[](z)![b](y)<i>z</i>")).toBe("abz");
    expect(discussionPlainSummary('<img alt="a">*<img alt="b">*')).toBe("ab");
    expect(discussionPlainSummary("![a](x)[^1]![b](y)\n\n[^1]: foo")).toBe("ab");
    expect(discussionPlainSummary('<img alt="a">[^1]<img alt="b">\n\n[^1]: foo')).toBe("ab");
    expect(discussionPlainSummary('x <img alt="a[^1]b">\n\n[^1]: foo')).toBe("x a[^1]b");

    // Thread autolinks match Web timelineMinimapItems behavior.
    expect(discussionPlainSummary("See <t3-thread://v1/thread-1>.")).toBe("See a thread.");
    expect(discussionPlainSummary("See <t3-thread://v2/env-1/thread-1>.")).toBe("See a thread.");
    expect(
      discussionPlainSummary("See <https://app.t3.codes/threads/env-1/thread-1> and continue."),
    ).toBe("See a thread and continue.");
    expect(discussionPlainSummary("See https://app.t3.codes/threads/env-1/thread-1.")).toBe(
      "See a thread.",
    );
    expect(discussionPlainSummary("Open [Design review](t3-thread://v1/thread-1) first.")).toBe(
      "Open Design review first.",
    );
    expect(
      discussionPlainSummary(
        "Link [t3-thread://v1/thread-1](t3-thread://v1/thread-1) and [**t3-thread://v2/env-1/thread-1**](https://example.com).",
      ),
    ).toBe("Link a thread and a thread.");
    expect(
      discussionPlainSummary(
        "Literal `<t3-thread://v1/thread-1>` and `https://app.t3.codes/threads/env-1/thread-1` and t3-thread://v1/thread-1",
      ),
    ).toBe(
      "Literal <t3-thread://v1/thread-1> and https://app.t3.codes/threads/env-1/thread-1 and t3-thread://v1/thread-1",
    );

    // Codex directives match Web renderCodexDirectivesForCopy + markdownPlainText.
    expect(
      discussionPlainSummary(
        'See :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} and :codex-followup[**run** `vp test`]{prompt="Run the tests"}.\n\n::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/hello" display_name="Hello World" artifact_kind="document"}',
      ),
    ).toBe("See app.ts and run vp test. Hello World (Document template)");
    expect(
      discussionPlainSummary(
        'In `:codex-file-citation{path="/a.ts"}` or :codex-file-citation{path="/repo/src/my_file[1].ts"}',
      ),
    ).toBe('In :codex-file-citation{path="/a.ts"} or my_file[1].ts');
    expect(discussionPlainSummary(":codex-followup[missing prompt]{}")).toBe(
      ":codex-followup[missing prompt]{}",
    );
    expect(discussionPlainSummary("**outer *inner***")).toBe("outer inner");
    expect(discussionPlainSummary(':codex-followup[**outer *inner***]{prompt="Run nested"}')).toBe(
      "outer inner",
    );
    expect(discussionPlainSummary("[docs][ref]\n\n[ref]:\n  https://example.com")).toBe("docs");
    expect(discussionPlainSummary("| a | b |\n| - | - |\n| 1 | 2 | 3 |")).toBe("a b 1 2");
    expect(discussionPlainSummary("https://example.test/a*b*c")).toBe("https://example.test/a*b*c");
    expect(discussionPlainSummary("<pre>\n```\nfoo\n```\n</pre>")).toBe("``` foo ```");

    // HTML tree token separation, angle-bracket autolink entities, and URL-shaped link labels.
    expect(discussionPlainSummary("<pre><b>foo</b><i>bar</i></pre>")).toBe("foo bar");
    expect(discussionPlainSummary("<pre><code><b>foo</b><i>bar</i></code></pre>")).toBe("foobar");
    expect(discussionPlainSummary("<div><b>foo</b><i>bar</i></div>")).toBe("foo bar");
    expect(discussionPlainSummary("<span><b>foo</b><i>bar</i></span>")).toBe("foobar");
    expect(discussionPlainSummary("a<pre><b>foo</b><i>bar</i></pre>b")).toBe("a foo bar b");
    expect(
      discussionPlainSummary(
        '<a href="t3-thread://v1/thread-1"><b>t3-thread://v1/thread-1</b></a>',
      ),
    ).toBe("a thread");
    expect(discussionPlainSummary("<https://example.test/a&amp;b>")).toBe(
      "https://example.test/a&b",
    );
    expect(discussionPlainSummary("<https://example.test/a&lt;b&gt;c>")).toBe(
      "https://example.test/a<b>c",
    );
    expect(discussionPlainSummary("<mailto:user+a&amp;b@example.test>")).toBe(
      "mailto:user+a&b@example.test",
    );
    expect(discussionPlainSummary("<https://example.test/a\\*b>")).toBe(
      "https://example.test/a\\*b",
    );
    expect(discussionPlainSummary("![<https://example.test/a&amp;b>](img.png)")).toBe(
      "https://example.test/a&b",
    );
    expect(discussionPlainSummary("[https://example.test/_x_](https://other.test)")).toBe(
      "https://example.test/x",
    );
    expect(discussionPlainSummary("[https://example.test/*x*](https://other.test)")).toBe(
      "https://example.test/x",
    );
    expect(discussionPlainSummary("[www.example.test/_x_](https://other.test)")).toBe(
      "www.example.test/x",
    );
    expect(discussionPlainSummary("[_user_@example.test](https://other.test)")).toBe(
      "user@example.test",
    );
    expect(discussionPlainSummary("![https://example.test/_x_](img.png)")).toBe(
      "https://example.test/x",
    );
    expect(discussionPlainSummary("[https://example.test/_x_][r]\n\n[r]: https://other.test")).toBe(
      "https://example.test/x",
    );
    expect(discussionPlainSummary("![a<b>b</b>c](img.png)")).toBe("a<b>b</b>c");
    expect(discussionPlainSummary("https://example.test/_x_ and _y_")).toBe(
      "https://example.test/_x_ and y",
    );
    expect(discussionPlainSummary("[https://example.test/_x_]")).toBe("[https://example.test/x]");
    expect(discussionPlainSummary("https://app.t3.codes/threads/env-1/thread-1;")).toBe(
      "a thread;",
    );
    expect(discussionPlainSummary("ftp://example.test/_x_")).toBe("ftp://example.test/_x_");
    expect(discussionPlainSummary("| a\\\\|b |\n| - | - |\n| 1 | 2 |")).toBe("a\\ b 1 2");

    // Consistency across outline, in-page find, and quote previews.
    const richReply =
      'Check <t3-thread://v2/env-1/thread-1> &amp; :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} for issue #\n```sh\n> file\n```';
    const expectedPlain = "Check a thread & app.ts for issue # > file";
    expect(discussionPlainSummary(richReply)).toBe(expectedPlain);
    expect(discussionQuotePreview({ text: richReply })).toBe(expectedPlain);

    const baseInput = discussionInput(PROJ_A, SHA, "Review changes", "chat", [codex, agy], names)!;
    const steps: WorkflowStep[] = [makeStep("reply-0-0-0", "t0-0", richReply)];
    const timeline = discussionTimeline(
      {
        ...baseInput,
        chat: { visibility: "public", recipients: [0], automatic: false, quotes: [] },
      },
      steps,
    );
    const outline = discussionOutlineTurns(timeline, steps, baseInput.participants);
    expect(outline[0]?.replies[0]?.preview).toBe(expectedPlain);

    const sources = discussionSources(timeline, baseInput.participants);
    expect(
      discussionFindResult(
        timeline,
        sources,
        null,
        baseInput.participants.length,
        "a thread & app.ts",
        steps,
      ).matches,
    ).toHaveLength(1);
    expect(
      discussionFindResult(
        timeline,
        sources,
        null,
        baseInput.participants.length,
        "issue # > file",
        steps,
      ).matches,
    ).toHaveLength(1);
  });

  it("derives timeline, views, branch context, outline turns, find matches, and collapsible state", () => {
    const baseInput = discussionInput(
      PROJ_A,
      SHA,
      "How should we structure SQLite WAL?",
      "chat",
      [codex, agy],
      names,
    )!;
    const addedClaude = { name: "Claude", instanceId: claude.instanceId, model: claude.model };
    const allMembers = [...baseInput.participants, addedClaude];
    const allModels = allMembers.map(({ model }) => ({ model }));

    const steps: WorkflowStep[] = [
      makeStep("reply-0-0-0", "t0-0", "Use **SQLite** WAL mode"),
      makeStep("reply-0-0-1", "t0-1", "Agree on WAL"),
      makeStep("summary-0", "sum-0", {
        instanceId: claude.instanceId,
        model: claude.model,
        headline: "Adopt SQLite WAL",
        conclusions: [],
        disagreements: [],
        decisions: [],
        markdown: "### Adopt SQLite WAL\n\nKeep single writer with **WAL**.",
      }),
      makeStep(discussionMemberStep(0), null, { _tag: "add", participant: addedClaude }),
      makeStep("message-1", null, {
        visibility: "independent",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Blind check",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-1-0-0", "t1-0", "Codex private blind note"),
      makeStep("reply-1-0-1", "t1-1", "AGY private blind note"),
      makeStep("message-2", null, {
        visibility: "single",
        audience: [0],
        recipients: [0],
        automatic: false,
        quotes: [],
        question: "Private follow-up on WAL",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-2-0-0", "t2-0", "Private WAL detail"),
      makeStep("message-3", null, {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        followUps: 2,
        quotes: [],
        question: "Open floor synthesis",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-3-0-0", "t3-0", "Codex synthesis"),
      makeStep("reply-3-0-1", "t3-1", "AGY synthesis"),
      makeStep("reply-3-0-2", "t3-2a", "Claude synthesis"),
      makeStep("reply-3-1-2", "t3-2", "@Codex Claude follow-up"),
    ];

    const timeline = discussionTimeline(
      {
        ...baseInput,
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
      },
      steps,
    );

    expect(timeline).toHaveLength(4);
    expect(timeline[3]?.replies.map((reply) => `${reply.name}:${reply.member}`)).toEqual([
      "reply-3-0-0:0",
      "reply-3-0-1:1",
      "reply-3-0-2:2",
      "reply-3-1-2:2",
    ]);
    expect(discussionViewItems(timeline, null, allMembers.length).map((t) => t.turn)).toEqual([
      0, 1, 3,
    ]);
    expect(discussionViewItems(timeline, [0], allMembers.length).map((t) => t.turn)).toEqual([2]);
    expect(discussionIndependentPriorRoundCount(timeline)).toBe(2);
    expect(discussionBranchSummaries(timeline, allMembers.length)).toEqual([
      { audience: [0], count: 1 },
    ]);

    const privateCtx = discussionBranchContext(timeline, [0]);
    expect(privateCtx.map((item) => `${item.kind}:${item.turn}`)).toEqual([
      "public:0",
      "independent:1",
      "public:3",
    ]);
    expect(privateCtx[1]?.replies.map((reply) => reply.member)).toEqual([0]);

    expect(discussionReplyTo(timeline[3]!.replies[3]!, 1, timeline[3]!.replies, allMembers)).toBe(
      "Codex",
    );
    expect(discussionReplyChainPreview(timeline[3]!.replies, allMembers)).toEqual([
      "Codex",
      "AGY",
      "Claude",
    ]);
    expect(discussionDefaultSummaryMember(timeline[3]!, allMembers.length, new Set([2]))).toBe(1);
    expect(independentTurnState(timeline[1]!.replies, 0, true).collapsed).toBe(true);

    const summaryState = discussionTurnSummary(steps, 0);
    expect(summaryState.status).toBe("completed");
    expect(discussionSummaryMarkdown(summaryState.summary!)).toBe(
      "### Adopt SQLite WAL\n\nKeep single writer with **WAL**.",
    );

    const serverProviders: ServerProvider[] = [
      makeProvider(codex.instanceId, ProviderDriverKind.make("codex"), {
        modelSlug: codex.model,
        modelName: "GPT-5.4",
        canCompact: true,
      }),
      makeProvider(agy.instanceId, ProviderDriverKind.make("antigravity"), {
        modelSlug: agy.model,
        modelName: "Gemini 4 Neon",
      }),
      makeProvider(claude.instanceId, ProviderDriverKind.make("claudeAgent"), {
        modelSlug: claude.model,
        modelName: "Claude Sonnet 4.6",
      }),
    ];
    const attribution = resolveDiscussionSummaryAttribution(
      summaryState.summary!,
      allMembers,
      serverProviders,
    );
    expect(attribution).toEqual({
      label: "Claude Sonnet 4.6",
      provider: serverProviders[2],
      isDedicated: true,
    });

    const outline = discussionOutlineTurns(timeline, steps, allMembers);
    expect(outline[0]?.summary).toEqual({ status: "completed", hasContent: true });
    expect(outline[3]?.replies.at(-1)).toMatchObject({
      memberName: "Claude",
      replyTo: "Codex",
      preview: "@Codex Claude follow-up",
    });

    const sources = discussionSources(timeline, allMembers);
    const find = discussionFindResult(timeline, sources, null, allMembers.length, "WAL", steps);
    expect(find.matches.some((match) => match.kind === "summary")).toBe(true);
    expect(find.otherViews).toEqual([{ scope: "0", audience: [0], count: 2 }]);
    expect(
      discussionFindRevealTargets(find.matches.find((m) => m.kind === "reply")!),
    ).toMatchObject({ expandProcessTurn: 0 });

    const collapsible = discussionCollapsibleProcessState({
      allTimeline: timeline,
      memberCount: allMembers.length,
      steps,
      processOpenOverrides: new Map(),
      latestAllTurn: 3,
      runEnded: false,
      runStatus: "waiting",
    });
    expect(collapsible).toEqual({ collapsibleTurns: [0, 3], expandedTurns: [3] });
    const allCollapsed = setDiscussionProcessOverrides(
      new Map(),
      collapsible.collapsibleTurns,
      false,
    );
    expect(
      discussionCollapsibleProcessState({
        allTimeline: timeline,
        memberCount: allMembers.length,
        steps,
        processOpenOverrides: allCollapsed,
        latestAllTurn: 3,
        runEnded: false,
        runStatus: "waiting",
      }).expandedTurns,
    ).toEqual([]);

    const activeMembers = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: [0],
      participants: allMembers,
      selections: [codex, agy, claude],
      discussionEnvironmentId: ENV_LOCAL,
      runActive: true,
    });
    expect(activeMembers[0]?.threadRef?.threadId).toBe(ThreadId.make("t2-0"));
    expect(activeMembers[0]?.hasScopedThread).toBe(true);
    // Unstarted branch members must not fall back to their public threadRef.
    expect(activeMembers[1]?.threadRef).toBeNull();
    expect(activeMembers[1]?.hasScopedThread).toBe(false);
    expect(
      discussionCompactMemberTarget({
        scopedTimeline: discussionViewItems(timeline, [0], allMembers.length),
        allTimeline: timeline,
        participants: allMembers,
        selections: [codex, agy, claude],
        discussionEnvironmentId: ENV_LOCAL,
        runActive: true,
        memberIndex: 0,
      })?.threadRef?.threadId,
    ).toBe(ThreadId.make("t2-0"));
    // Empty private chat must not fall back to compacting the public thread.
    expect(
      discussionCompactMemberTarget({
        scopedTimeline: discussionViewItems(timeline, [1], allMembers.length),
        allTimeline: timeline,
        participants: allMembers,
        selections: [codex, agy, claude],
        discussionEnvironmentId: ENV_LOCAL,
        runActive: true,
        memberIndex: 1,
      }),
    ).toBeNull();
    // Public view keeps public member threadRefs.
    const publicMembers = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: null,
      participants: allMembers,
      selections: [codex, agy, claude],
      discussionEnvironmentId: ENV_LOCAL,
      runActive: true,
    });
    expect(publicMembers[1]?.threadRef?.threadId).toBe(ThreadId.make("t3-1"));
    expect(
      discussionCompactableMembers({
        members: activeMembers,
        providers: serverProviders,
        operableEnvironments: new Set([ENV_LOCAL]),
      }).map((member) => member.index),
    ).toEqual([0]);
    expect(discussionRunningScopes(timeline, allMembers.length, true)).toEqual(new Set());
  });

  it("hides attached recordings in questions and shared sources while keeping other references", () => {
    const file = {
      type: "file",
      id: "workflow-recording-wav",
      name: "recording-1798792068955.wav",
      mimeType: "audio/wav",
      sizeBytes: 32_044,
    } as const;
    const record = {
      ...file,
      version: 1,
      kind: "file",
      contextId: toKindScopedComposerContextId("file", "6a613f9d"),
      label: file.name,
      attachmentId: file.id,
    } as const;
    const materials = {
      attachments: [file],
      context: { version: 1, records: [record] },
    } as const;
    const voice = `[Voice](t3-context://v1/file/${record.contextId})`;
    const thread = "[Thread](t3-context://v1/thread/thread_1)";
    const input: DiscussionInput = {
      ...discussionInput(PROJ_A, SHA, `${voice} `, "chat", [codex, agy], names)!,
      chat: { visibility: "public", recipients: [0], automatic: false, quotes: [], materials },
    };
    const timeline = discussionTimeline(input, []);
    expect(discussionQuestionText(timeline[0]!.message, "links")).toBe("");
    expect(discussionSources(timeline, input.participants)[0]).toMatchObject({
      text: "",
      files: [file],
    });
    expect(discussionOutlineTurns(timeline, [], input.participants)[0]?.title).toBe("Voice");

    const mixed = { question: `Check this ${voice} please`, materials };
    expect(discussionQuestionText(mixed)).toBe("Check this please");
    expect(discussionQuestionText(mixed, "links")).toBe("Check this please");
    const linked = { question: `${thread} ${voice}`, materials };
    expect(discussionQuestionText(linked, "links")).toBe(thread);
    expect(discussionQuestionText(linked)).toBe("Thread");
    expect(discussionQuestionText({ question: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, materials })).toBe(
      "",
    );
    expect(
      discussionQuestionText({
        question: `See [${file.name}](t3-context://v1/file/legacy)`,
        materials: { attachments: [file] },
      }),
    ).toBe("See");
    expect(
      discussionQuestionText({
        question: voice,
        materials: { ...materials, attachments: [{ ...file, id: "other" }] },
      }),
    ).toBe("Voice");
  });

  it("handles quotes, shares, queued messages, slash commands, and scroll helpers", () => {
    const q1 = createDiscussionDraftQuote({
      sourceId: "reply-0-0-0",
      author: "Codex",
      text: "  Keep writes serialized  ",
    })!;
    const quotes = appendDiscussionDraftQuotes([], [q1, q1]);
    expect(quotes).toHaveLength(1);
    expect(MAX_DISCUSSION_DRAFT_QUOTES).toBe(10);
    expect(discussionQuotePreview({ text: "**Bold** `code`" })).toBe("Bold code");
    expect(formatDiscussionQuotedSourcesQuestion("What about reads?", quotes)).toBe(
      "> Codex:\n> Keep writes serialized\n\nWhat about reads?",
    );
    expect(removeDiscussionDraftQuote(quotes, q1.id)).toEqual([]);

    const contextId = toKindScopedComposerContextId("response", "m1");
    const inlineRef = formatComposerContextReference({
      kind: "response",
      contextId,
      label: "Quoted snippet",
    });
    expect(
      formatDiscussionReplyToQuestion(`${inlineRef} Follow up`, {
        contextId,
        label: "Quoted snippet",
        citation: {
          version: 1,
          environmentId: ENV_LOCAL,
          threadId: ThreadId.make("t1"),
          messageId: MessageId.make("m1"),
          text: "Original reply",
          start: 0,
          end: 14,
          prefix: "",
          suffix: "",
        },
      }),
    ).toBe("> Original reply\n\nFollow up");

    expect(
      shareSelection(
        [
          { id: "message-0", turn: 0, scope: "0", author: null, text: "q", files: [], context: [] },
          {
            id: "reply-0-0-0",
            turn: 0,
            scope: "0",
            author: "Codex",
            text: "a",
            files: [],
            context: [],
          },
        ],
        {
          id: "reply-0-0-0",
          turn: 0,
          scope: "0",
          author: "Codex",
          text: "a",
          files: [],
          context: [],
        },
        "pair",
      ),
    ).toEqual(["message-0", "reply-0-0-0"]);

    expect(
      discussionSendActionMode({ canStop: true, hasQueued: false, interruptRequested: false }),
    ).toBe("queue");
    expect(
      formatDiscussionQueuedScope({ visibility: "single", recipients: [1] }, [
        { name: "Codex" },
        { name: "AGY" },
      ]),
    ).toBe("Queued · Private chat with AGY");
    expect(
      discussionQueuedSummary({
        question: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        shares: ["reply-0-0-0"],
      }),
    ).toBe("Shared messages");

    const queuedMessage: DiscussionMessage = {
      visibility: "group",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Group follow-up",
      models: [{ model: codex.model }, { model: agy.model }],
      shares: ["reply-0-0-0"],
    };
    expect(
      discussionQueuedCancelDraftRestore({
        queued: queuedMessage,
        memberCount: 3,
        targetPrompt: "",
      }),
    ).toEqual({
      scope: "0,1",
      prompt: "Group follow-up",
      shares: ["reply-0-0-0"],
      shareOnly: false,
    });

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
        question: "/clear",
        allowUsageLimits: true,
        allowSideChat: true,
        allowCompact: true,
      }),
    ).toBe(true);
    expect(
      shouldShowDiscussionScrollToBottom({
        scrollHeight: 1000,
        scrollTop: 400,
        clientHeight: 420,
        following: false,
      }),
    ).toBe(true);
    expect(
      discussionVisibleTurnFromRects(100, [
        { turn: 0, top: 80, bottom: 260 },
        { turn: 1, top: 280, bottom: 520 },
      ]),
    ).toBe(0);
    expect(parseDiscussionSearchParam("new")).toEqual({ kind: "new" });
    expect(parseDiscussionSearchParam("run-42")).toEqual({ kind: "run", runId: "run-42" });
  });

  it("collects, partitions, searches, builds menus, and filters scratch/eligible projects for sidebar discussions", () => {
    const pinnedRun = makeRun("run-pin", {
      title: "Architecture review",
      updatedAt: "2026-06-01T12:00:00.000Z",
      tags: [discussionProjectTag(PROJ_A), DISCUSSION_PINNED_TAG],
    });
    const activeRun = makeRun("run-active", {
      title: "SQLite WAL",
      status: "running",
      updatedAt: "2026-06-01T11:00:00.000Z",
      tags: [discussionProjectTag(PROJ_B)],
    });
    const archivedRun = makeRun("run-archived", {
      title: "Old review",
      updatedAt: "2026-06-01T09:00:00.000Z",
      tags: [discussionProjectTag(PROJ_A), DISCUSSION_ARCHIVED_TAG],
    });

    const collected = collectSidebarDiscussions({
      runsByEnvironment: [[ENV_LOCAL, [archivedRun, activeRun, pinnedRun]]],
    });
    expect(collected.map((item) => item.run.runId)).toEqual([
      "run-pin",
      "run-active",
      "run-archived",
    ]);
    expect(discussionLifecycleStatus(activeRun)).toBe("running");
    expect(discussionLifecycleStatus(archivedRun)).toBe("archived");
    expect(
      discussionLifecycleStatus(
        makeRun("run-agent-wait", {
          status: "waiting",
          detail: "agent reply-3-0-1",
        }),
      ),
    ).toBe("running");
    expect(
      discussionLifecycleStatus(
        makeRun("run-summary-wait", {
          status: "waiting",
          detail: "agent summary-3",
        }),
      ),
    ).toBe("running");
    expect(
      discussionLifecycleStatus(
        makeRun("run-idle-between-rounds", {
          status: "waiting",
          detail: "message-4",
        }),
      ),
    ).toBe("waiting");

    const partitioned = partitionSidebarDiscussionGroups(collected);
    expect(partitioned.pinned.map((d) => d.run.runId)).toEqual(["run-pin"]);
    expect(partitioned.active.map((d) => d.run.runId)).toEqual(["run-active"]);
    expect(partitioned.archived.map((d) => d.run.runId)).toEqual(["run-archived"]);
    expect(
      visibleArchivedSidebarDiscussions({
        archivedDiscussions: partitioned.archived,
        activeDiscussionKey: sidebarDiscussionKey(ENV_LOCAL, "run-archived"),
        archivedShelfExpanded: false,
      }).map((d) => d.run.runId),
    ).toEqual(["run-archived"]);

    expect(
      buildSidebarDiscussionMenuItems({
        status: "running",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
        hasPath: true,
      }).map((item) => item.id),
    ).toEqual([
      "open-discussion",
      "open-run",
      "pin",
      "rename",
      "copy-link",
      "copy",
      "archive",
      "delete",
    ]);
    expect(
      buildSidebarDiscussionMenuItems({
        status: "ended",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
      }).map((item) => item.id),
    ).toEqual(["open-discussion", "open-run", "rename", "copy-link", "copy", "reopen", "delete"]);
    expect(
      buildSidebarDiscussionMenuItems({
        status: "ended",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
        canReopen: false,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "rename", label: "Rename…", separatorBefore: true },
      { id: "copy-link", label: "Copy link", separatorBefore: true },
      {
        id: "copy",
        label: "Copy other",
        children: [{ id: "copy-id", label: "Discussion ID" }],
      },
      { id: "delete", label: "Delete…", destructive: true, separatorBefore: true },
    ]);
    expect(
      buildSidebarDiscussionMenuItems({
        status: "ended",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: false,
        canReopen: false,
        fromSearch: true,
        hasPath: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "copy-link", label: "Copy link", separatorBefore: true },
      {
        id: "copy",
        label: "Copy other",
        children: [
          { id: "copy-path", label: "Path" },
          { id: "copy-id", label: "Discussion ID" },
        ],
      },
      { id: "delete", label: "Delete", destructive: true, separatorBefore: true },
    ]);

    const searchHits = searchSidebarDiscussions(collected, "SQLite");
    expect(searchHits.map((hit) => hit.discussion.run.runId)).toEqual(["run-active"]);
    expect(
      mergeSidebarSearchResults({
        threadTitleResults: [{ id: "t-1" }],
        threadContentResults: [],
        discussionResults: searchHits,
        threadKeyOf: (thread) => `thread:${thread.id}`,
      }).map((entry) => entry.key),
    ).toEqual(["thread:t-1", sidebarDiscussionKey(ENV_LOCAL, "run-active")]);

    const grouped = groupSidebarProjectEntries({
      groups: [
        {
          id: "g-a",
          memberProjectRefs: [{ environmentId: ENV_LOCAL, projectId: PROJ_A }],
        },
      ],
      threads: [],
      discussions: collected,
      keepEmpty: () => false,
      getThreadSortMs: () => 0,
    });
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.entries).toHaveLength(2);

    const scratchProject = makeProject(PROJ_SCRATCH, {
      title: "No project",
      workspaceRoot: "/tmp/old-scratch",
      repositoryIdentity: null,
    });
    const projectA = makeProject(PROJ_A, { title: "Alpha" });
    const projectB = makeProject(PROJ_B, { title: "Beta" });
    const remoteDisabled = makeProject(ProjectId.make("proj-remote"), {
      environmentId: ENV_REMOTE,
      title: "Remote",
    });

    expect(isScratchDiscussionProject(scratchProject, "/tmp/new-scratch")).toBe(true);
    expect(isScratchDiscussionProject(projectA, "/tmp/new-scratch")).toBe(false);

    const eligible = resolveNewDiscussionProjects({
      projects: [scratchProject, projectA, projectB, remoteDisabled],
      projectGroups: [{ members: [{ project: projectB }] }],
      serverConfigs: new Map([
        [
          ENV_LOCAL,
          { scratchWorkspaceRoot: "/tmp/new-scratch", settings: { workflowsEnabled: true } },
        ],
        [ENV_REMOTE, { scratchWorkspaceRoot: null, settings: { workflowsEnabled: false } }],
      ]),
      preferredProjectRef: { environmentId: ENV_LOCAL, projectId: PROJ_A },
    });
    expect(eligible.map((option) => option.project.id)).toEqual([PROJ_A, PROJ_B]);
  });

  it("resolves historical message audience consistently across roster removal, restoration, addition, explicit public, and all-member independent turns", () => {
    const baseInput = discussionInput(
      PROJ_A,
      SHA,
      "Initial 3-member prompt",
      "chat",
      [codex, agy, claude],
      names,
    )!;
    const fourthMember = {
      name: "Codex (2)",
      instanceId: codex.instanceId,
      model: "o3",
    };
    const models3 = baseInput.participants.map(({ model }) => ({ model }));
    const expandedParticipants = [...baseInput.participants, fourthMember];
    const models4 = expandedParticipants.map(({ model }) => ({ model }));

    const steps: WorkflowStep[] = [
      makeStep("reply-0-0-0", "t0-0", "Initial Codex"),
      makeStep(discussionMemberStep(0), null, { _tag: "remove", member: 2 }),
      // Repro 1: 3-member room with member 2 removed, group [0, 1] with omitted audience
      makeStep("message-1", null, {
        visibility: "group",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Private group while Claude is removed",
        models: models3,
        removedMembers: [2],
      }),
      makeStep("reply-1-0-0", "t1-0", "Group Codex"),
      makeStep("reply-1-0-1", "t1-1", "Group AGY", { status: "running" }),
      // Restore member 2 and add member 3
      makeStep(discussionMemberStep(1), null, { _tag: "restore", member: 2 }),
      makeStep(discussionMemberStep(2), null, { _tag: "add", participant: fourthMember }),
      // Repro 3: explicit all-member independent turn stays visible in Main
      makeStep("message-2", null, {
        visibility: "independent",
        audience: [0, 1, 2, 3],
        recipients: [0, 1, 2, 3],
        automatic: false,
        quotes: [],
        question: "All-member independent turn",
        models: models4,
        members: expandedParticipants,
      }),
      makeStep("reply-2-0-0", "t2-0", "Independent Codex"),
    ];

    const timeline = discussionTimeline(
      {
        ...baseInput,
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      steps,
    );

    // Repro 1: historical group stays [0, 1] whether evaluated with 3, 4, or omitted fallback count.
    expect(discussionMessageAudience(timeline[1]!.message)).toEqual([0, 1]);
    expect(discussionMessageAudience(timeline[1]!.message, 3)).toEqual([0, 1]);
    expect(discussionMessageAudience(timeline[1]!.message, 4)).toEqual([0, 1]);
    expect(discussionBranchSummaries(timeline, 4)).toEqual([{ audience: [0, 1], count: 1 }]);
    expect(discussionViewItems(timeline, [0, 1], 4).map((t) => t.turn)).toEqual([1]);
    expect(discussionViewItems(timeline, [0, 1, 3], 4).map((t) => t.turn)).toEqual([]);
    expect(discussionRunningScopes(timeline, 4, true)).toEqual(new Set(["0,1"]));
    expect(discussionDefaultSummaryMember(timeline[1]!, 4)).toBe(0);
    expect(discussionBranchContext(timeline, [0, 1]).map((item) => item.turn)).toEqual([0]);

    // Repro 3: explicit all-member independent turn stays in Main (never lost from Main & branches).
    expect(discussionMessageAudience(timeline[2]!.message, 4)).toBeNull();
    expect(discussionViewItems(timeline, null, 4).map((t) => t.turn)).toEqual([0, 2]);
    expect(
      discussionOutlineTurns(timeline, steps, expandedParticipants).map((t) => t.audience),
    ).toEqual([null, [0, 1], null]);

    // Repro 2: 2-member room with explicit visibility "public" and audience [0, 1] stays public (null).
    const explicitPublic: DiscussionMessage = {
      visibility: "public",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Two-member explicit public",
      models: [{ model: codex.model }, { model: agy.model }],
    };
    expect(discussionMessageAudience(explicitPublic)).toBeNull();
    expect(discussionMessageAudience(explicitPublic, 2)).toBeNull();
    expect(discussionMessageAudience(explicitPublic, 3)).toBeNull();

    // Find & sources keep historical group scoped to "0,1" instead of expanding to "0,1,3".
    const sources = discussionSources(timeline, expandedParticipants);
    const find = discussionFindResult(timeline, sources, null, 4, "Group Codex", steps);
    expect(find.matches).toEqual([]);
    expect(find.otherViews).toEqual([{ scope: "0,1", audience: [0, 1], count: 1 }]);

    // Queued draft cancel restore preserves historical group scope [0, 1] after member addition.
    expect(
      discussionQueuedCancelDraftRestore({
        queued: timeline[1]!.message,
        memberCount: 4,
        targetPrompt: "",
      }).scope,
    ).toBe("0,1");
  });

  it("maps member accents, formats/parses mention hrefs, and matches member mentions safely", () => {
    expect(DISCUSSION_MEMBER_ACCENTS).toEqual([
      "#0096af",
      "#8a70dd",
      "#009f6e",
      "#b87501",
      "#b261be",
      "#7079e4",
    ]);
    expect(discussionMemberColorSlot(0)).toBe(0);
    expect(discussionMemberColorSlot(6)).toBe(0);
    expect(discussionMemberColorSlot(-1)).toBe(5);
    expect(discussionMemberColorSlot(2.9)).toBe(2);
    expect(discussionMemberColorSlot(Number.NaN)).toBe(0);
    expect(discussionMemberAccent(1)).toBe("#8a70dd");
    expect(discussionMemberAccent(7)).toBe("#8a70dd");

    expect(DISCUSSION_MEMBER_MENTION_SCHEME).toBe("t3-discussion-member:");
    expect(formatDiscussionMemberMentionHref(2)).toBe("t3-discussion-member:2");
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:0")).toBe(0);
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:12")).toBe(12);
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:")).toBeNull();
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:-1")).toBeNull();
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:1.5")).toBeNull();
    expect(parseDiscussionMemberMentionHref("t3-discussion-member:1abc")).toBeNull();
    expect(parseDiscussionMemberMentionHref("https://example.com")).toBeNull();

    const members = [
      { name: "Codex" },
      { name: "MiniMax Code" },
      { name: "Codex (2)" },
      { name: "   " },
    ];

    expect(findDiscussionMemberMentions("No mentions here", members)).toEqual([]);
    expect(findDiscussionMemberMentions("@Codex", [])).toEqual([]);

    expect(findDiscussionMemberMentions("给@Codex、@MiniMax Code看看", members)).toEqual([
      { start: 1, end: 7, memberIndex: 0, raw: "@Codex" },
      { start: 8, end: 21, memberIndex: 1, raw: "@MiniMax Code" },
    ]);

    expect(
      findDiscussionMemberMentions(
        "(@codex) @minimax code: @Codex (2)你看看，I agree with @Codex.",
        members,
      ),
    ).toEqual([
      { start: 1, end: 7, memberIndex: 0, raw: "@codex" },
      { start: 9, end: 22, memberIndex: 1, raw: "@minimax code" },
      { start: 24, end: 34, memberIndex: 2, raw: "@Codex (2)" },
      { start: 51, end: 57, memberIndex: 0, raw: "@Codex" },
    ]);

    // Numbered duplicate must not fall back to base name when the duplicate is absent.
    expect(findDiscussionMemberMentions("@Codex (2) hi", [{ name: "Codex" }])).toEqual([]);
    expect(findDiscussionMemberMentions("@Codex (note) hi", [{ name: "Codex" }])).toEqual([
      { start: 0, end: 6, memberIndex: 0, raw: "@Codex" },
    ]);

    // False-positive rejection: emails, domains, and identifier suffixes.
    expect(
      findDiscussionMemberMentions(
        "user@codex.com a_@codex foo+@codex @codex.com @codex_extra @codex_2 @codex-foo",
        members,
      ),
    ).toEqual([]);
  });

  it("annotates member mentions in Markdown while protecting code, links, images, and autolinks", () => {
    const members = [{ name: "Codex" }, { name: "MiniMax Code" }, { name: "Team [A]" }];

    expect(annotateDiscussionMemberMentionsMarkdown("Plain text", members)).toBe("Plain text");

    const source = [
      "给@Codex、@MiniMax Code看看 `inline @Codex` 和 ``double `@MiniMax Code` ``",
      "",
      "```ts",
      "const mention = '@Codex';",
      "```",
      "",
      "  ~~~md",
      "  ```",
      "  @MiniMax Code",
      "  ```",
      "  ~~~",
      "",
      "[@Codex](https://example.com) ![alt @Codex](https://example.com/@Codex.png)",
      "<mailto:a@codex> <https://example.com/@Codex> https://example.com/@Codex",
      "Escaped \\@Codex, literal \\\\@Codex, bracketed @Team [A], trailing `foo\\` @Codex",
    ].join("\r\n");

    const expected = [
      "给[@Codex](t3-discussion-member:0)、[@MiniMax Code](t3-discussion-member:1)看看 `inline @Codex` 和 ``double `@MiniMax Code` ``",
      "",
      "```ts",
      "const mention = '@Codex';",
      "```",
      "",
      "  ~~~md",
      "  ```",
      "  @MiniMax Code",
      "  ```",
      "  ~~~",
      "",
      "[@Codex](https://example.com) ![alt @Codex](https://example.com/@Codex.png)",
      "<mailto:a@codex> <https://example.com/@Codex> https://example.com/@Codex",
      "Escaped \\@Codex, literal \\\\[@Codex](t3-discussion-member:0), bracketed [@Team \\[A\\]](t3-discussion-member:2), trailing `foo\\` [@Codex](t3-discussion-member:0)",
    ].join("\r\n");

    const annotated = annotateDiscussionMemberMentionsMarkdown(source, members);
    expect(annotated).toBe(expected);
    // Idempotent when run a second time over already-annotated Markdown links.
    expect(annotateDiscussionMemberMentionsMarkdown(annotated, members)).toBe(expected);

    // Blockquote-nested fence ends when the blockquote exits, and unclosed ticks reset at blank lines.
    const edgeCase = "> ```\n> @Codex\n\n`unclosed\n\n@Codex";
    expect(annotateDiscussionMemberMentionsMarkdown(edgeCase, members)).toBe(
      "> ```\n> @Codex\n\n`unclosed\n\n[@Codex](t3-discussion-member:0)",
    );
  });

  it("protects reference-style links, images, and link reference definitions while annotating prose brackets", () => {
    const members = [{ name: "Codex" }, { name: "MiniMax Code" }];

    const source = [
      "[see @Codex][ref] [see @Codex][] ![alt @Codex][img] [see @Codex] [note] @Codex [@Codex]",
      "",
      '   [ref]: https://example.com/@Codex "Title for @Codex"',
      "[see @codex]: https://example.com/see",
      "[img]: https://example.com/img.png",
      "",
      "> [quoted @Codex]",
      ">",
      "> [quoted @codex]:",
      ">   https://example.com/@Codex",
      ">   'Quoted @Codex'",
      "",
      "[^note]: @MiniMax Code",
    ].join("\n");

    const expected = [
      "[see @Codex][ref] [see @Codex][] ![alt @Codex][img] [see @Codex] [note] [@Codex](t3-discussion-member:0) [[@Codex](t3-discussion-member:0)]",
      "",
      '   [ref]: https://example.com/@Codex "Title for @Codex"',
      "[see @codex]: https://example.com/see",
      "[img]: https://example.com/img.png",
      "",
      "> [quoted @Codex]",
      ">",
      "> [quoted @codex]:",
      ">   https://example.com/@Codex",
      ">   'Quoted @Codex'",
      "",
      "[^note]: [@MiniMax Code](t3-discussion-member:1)",
    ].join("\n");

    const annotated = annotateDiscussionMemberMentionsMarkdown(source, members);
    expect(annotated).toBe(expected);
    expect(annotateDiscussionMemberMentionsMarkdown(annotated, members)).toBe(expected);

    // Definitions inside fenced code blocks do not resolve outside links, and undefined brackets stay prose.
    const fencedDef =
      "```\n[see @Codex]: https://example.com\n```\n\n[note] @Codex and [@Codex] and [see @Codex]";
    expect(annotateDiscussionMemberMentionsMarkdown(fencedDef, members)).toBe(
      "```\n[see @Codex]: https://example.com\n```\n\n[note] [@Codex](t3-discussion-member:0) and [[@Codex](t3-discussion-member:0)] and [see [@Codex](t3-discussion-member:0)]",
    );

    // Multiline HTML comment blocks (even spanning blank lines) protect mentions inside and do not register definitions.
    const commentedDef = "<!-- comment @Codex\n\n[see @Codex]: /url\n-->\n\n[see @Codex]";
    expect(annotateDiscussionMemberMentionsMarkdown(commentedDef, members)).toBe(
      "<!-- comment @Codex\n\n[see @Codex]: /url\n-->\n\n[see [@Codex](t3-discussion-member:0)]",
    );
  });

  it("protects inline and display math spans while still annotating mentions in currency prose", () => {
    const members = [{ name: "Codex" }, { name: "MiniMax Code" }];

    const source = [
      "Inline $\\text{@Codex}$ and \\(\\text{@Codex}\\) plus @Codex",
      "Same-line $$\\text{@Codex}$$ and \\[\\text{@Codex}\\]",
      "",
      "$$",
      "\\text{@Codex}",
      "$$",
      "",
      "\\[",
      "\\text{@MiniMax Code}",
      "\\]",
      "",
      "It costs $5 for @Codex and $10 for @MiniMax Code (budget $5-$10).",
      "See [check $\\text{x}$ and @Codex](https://example.com) and $\\text{[}$ @Codex ](https://example.com) and \\(\\text{[}\\) @Codex ](https://example.com)",
    ].join("\n");

    const expected = [
      "Inline $\\text{@Codex}$ and \\(\\text{@Codex}\\) plus [@Codex](t3-discussion-member:0)",
      "Same-line $$\\text{@Codex}$$ and \\[\\text{@Codex}\\]",
      "",
      "$$",
      "\\text{@Codex}",
      "$$",
      "",
      "\\[",
      "\\text{@MiniMax Code}",
      "\\]",
      "",
      "It costs $5 for [@Codex](t3-discussion-member:0) and $10 for [@MiniMax Code](t3-discussion-member:1) (budget $5-$10).",
      "See [check $\\text{x}$ and @Codex](https://example.com) and $\\text{[}$ @Codex ](https://example.com) and \\(\\text{[}\\) [@Codex](t3-discussion-member:0) ](https://example.com)",
    ].join("\n");

    const annotated = annotateDiscussionMemberMentionsMarkdown(source, members);
    expect(annotated).toBe(expected);
    expect(annotateDiscussionMemberMentionsMarkdown(annotated, members)).toBe(expected);

    // Fake code fences and reference definitions inside display math do not leak outside.
    const mathFenceIsolation = [
      "$$",
      "```",
      "[see @Codex]: https://example.com",
      "$$",
      "",
      "[see @Codex] and @Codex",
    ].join("\n");
    expect(annotateDiscussionMemberMentionsMarkdown(mathFenceIsolation, members)).toBe(
      [
        "$$",
        "```",
        "[see @Codex]: https://example.com",
        "$$",
        "",
        "[see [@Codex](t3-discussion-member:0)] and [@Codex](t3-discussion-member:0)",
      ].join("\n"),
    );
  });

  it("resolves step and turn timestamps for discussion rounds", () => {
    expect(discussionStepTimestamp(null)).toBeNull();
    expect(discussionStepTimestamp(undefined)).toBeNull();
    expect(discussionStepTimestamp({ startedAt: "  ", endedAt: null })).toBeNull();
    expect(
      discussionStepTimestamp({
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: null,
      }),
    ).toBe("2026-06-01T10:00:00.000Z");
    expect(
      discussionStepTimestamp({
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "   ",
      }),
    ).toBe("2026-06-01T10:00:00.000Z");
    expect(
      discussionStepTimestamp({
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: " 2026-06-01T10:02:30.000Z ",
      }),
    ).toBe("2026-06-01T10:02:30.000Z");

    const runStartedAt = "2026-06-01T09:55:00.000Z";
    const steps: WorkflowStep[] = [
      makeStep("message-1", null, null, {
        kind: "wait",
        startedAt: "2026-06-01T09:56:00.000Z",
        endedAt: "2026-06-01T10:12:00.000Z",
      }),
      makeStep("message-2", null, null, {
        kind: "wait",
        status: "running",
        startedAt: "2026-06-01T10:13:00.000Z",
        endedAt: null,
      }),
    ];
    const stepMap = new Map(steps.map((step) => [step.name, step]));

    // Turn 0 uses runStartedAt when no message-0 step exists.
    expect(discussionTurnTimestamp(0, steps, runStartedAt)).toBe(runStartedAt);
    expect(discussionTurnTimestamp(0, stepMap, ` ${runStartedAt} `)).toBe(runStartedAt);
    expect(discussionTurnTimestamp(0, steps, "   ")).toBeNull();
    expect(discussionTurnTimestamp(0, steps)).toBeNull();

    // If a message-0 step exists, prefer its timestamp over runStartedAt.
    const withMessageZero = [
      makeStep("message-0", null, null, {
        kind: "wait",
        startedAt: "2026-06-01T09:55:01.000Z",
        endedAt: "2026-06-01T09:55:05.000Z",
      }),
      ...steps,
    ];
    expect(discussionTurnTimestamp(0, withMessageZero, runStartedAt)).toBe(
      "2026-06-01T09:55:05.000Z",
    );

    // Turn >= 1 prefers message-N endedAt (submission time) over startedAt (when wait began).
    expect(discussionTurnTimestamp(1, steps, runStartedAt)).toBe("2026-06-01T10:12:00.000Z");
    expect(discussionTurnTimestamp(1, stepMap, runStartedAt)).toBe("2026-06-01T10:12:00.000Z");

    // Running wait step falls back to startedAt; missing steps return null without leaking runStartedAt.
    expect(discussionTurnTimestamp(2, steps, runStartedAt)).toBe("2026-06-01T10:13:00.000Z");
    expect(discussionTurnTimestamp(2, stepMap, runStartedAt)).toBe("2026-06-01T10:13:00.000Z");
    expect(discussionTurnTimestamp(3, steps, runStartedAt)).toBeNull();
    expect(discussionTurnTimestamp(3, stepMap, runStartedAt)).toBeNull();
  });

  it("builds discussion implementation prompts with strict /swarm gating, summary inlining, and continue delta semantics", () => {
    const discussionRef = { environmentId: ENV_LOCAL, runId: "run-disc-1" };
    const discussionTitle = "WAL persistence plan";
    const expectedRecord = discussionContextRecord(discussionRef, discussionTitle);
    const expectedRef = formatComposerContextReference(expectedRecord);

    expect(canUseDiscussionSwarmToggle(ProviderDriverKind.make("antigravity"), "new")).toBe(true);
    expect(canUseDiscussionSwarmToggle(ProviderDriverKind.make("antigravity"), "continue")).toBe(
      false,
    );
    expect(canUseDiscussionSwarmToggle(ProviderDriverKind.make("codex"), "new")).toBe(false);
    expect(canUseDiscussionSwarmToggle(null, "new")).toBe(false);

    // Antigravity + new + useSwarm=true puts /swarm at index 0, inlines summary, and attaches DiscussionContextRecord.
    const agySwarm = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: "  Implement Slice 2  ",
      summaryMarkdown: "### Summary\nUse WAL mode.",
      discussionRef,
      discussionTitle,
      driverKind: ProviderDriverKind.make("antigravity"),
      useSwarm: true,
    });
    expect(agySwarm.usedSwarm).toBe(true);
    expect(agySwarm.text.startsWith("/swarm Implement Slice 2")).toBe(true);
    expect(agySwarm.text).toContain("### Summary\nUse WAL mode.");
    expect(agySwarm.text.endsWith(expectedRef)).toBe(true);
    expect(agySwarm.context).toEqual({ version: 1, records: [expectedRecord] });

    // Oversized summary is truncated cleanly <= 6 KB while keeping /swarm at index 0 and ref at end.
    const hugeSummary = "x".repeat(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS + 500);
    const truncated = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: "",
      summaryMarkdown: hugeSummary,
      discussionRef,
      discussionTitle,
      driverKind: ProviderDriverKind.make("antigravity"),
      useSwarm: true,
    });
    expect(truncated.text.startsWith("/swarm ")).toBe(true);
    expect(truncated.text).toContain("...[truncated]");
    expect(truncated.text.length).toBeLessThanOrEqual(
      "/swarm ".length +
        MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS +
        "\n\n".length +
        expectedRef.length,
    );

    // Non-antigravity hard-strips leading /swarm even if passed in brief or useSwarm=true.
    const codexNew = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: " /swarm /SWARM Implement with Codex ",
      summaryMarkdown: "### Consensus\nKeep it small.",
      discussionRef,
      discussionTitle,
      driverKind: ProviderDriverKind.make("codex"),
      useSwarm: true,
    });
    expect(codexNew.usedSwarm).toBe(false);
    expect(codexNew.text.startsWith("Implement with Codex")).toBe(true);
    expect(codexNew.text).not.toContain("/swarm");
    expect(codexNew.text).not.toContain("/SWARM");
    expect(codexNew.context?.records).toEqual([expectedRecord]);

    // Does not duplicate summary or discussion ref when brief already contains them.
    const alreadyIncluded = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: `Plan:\n### Consensus\nKeep it small.\n\n${expectedRef}`,
      summaryMarkdown: "### Consensus\nKeep it small.",
      discussionRef,
      discussionTitle,
      driverKind: ProviderDriverKind.make("antigravity"),
      useSwarm: false,
    });
    expect(alreadyIncluded.text.split("### Consensus").length - 1).toBe(1);
    expect(alreadyIncluded.text.split(expectedRef).length - 1).toBe(1);

    // Continue mode sends ONLY feedback delta without /swarm or duplicate DiscussionContextRecord.
    const continued = buildDiscussionImplementationPrompt({
      mode: "continue",
      brief: "/swarm Fix the race in review-1",
      summaryMarkdown: "### Consensus\nKeep it small.",
      discussionRef,
      discussionTitle,
      driverKind: ProviderDriverKind.make("antigravity"),
      useSwarm: true,
    });
    expect(continued).toEqual({
      text: "Fix the race in review-1",
      context: undefined,
      records: [],
      usedSwarm: false,
    });
  });

  it("projects only the handoff chips actually sent into a fresh implementer's prompt", () => {
    const thread = threadContextRecord(
      { environmentId: ENV_LOCAL, threadId: ThreadId.make("original-implementation") },
      "Implementation",
    );
    const token = formatComposerContextReference(thread);
    expect(hasDiscussionHandoffText(` ${token}\n`)).toBe(false);
    const sent: DiscussionInput = {
      ...discussionInput(PROJ_A, SHA, `Continue ${token}`, "chat", [codex, agy], names)!,
      handoff: { sourceRunId: "removed-source-discussion" },
      chat: {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        materials: { attachments: [], context: { version: 1, records: [thread] } },
      },
    };
    const prompt = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: "Finish the migration",
      discussionRef: { environmentId: ENV_LOCAL, runId: "new-discussion" },
      discussionTitle: "Migration",
      driverKind: "codex",
      handoffReferences: discussionHandoffReferences(sent),
    });
    const projected = projectComposerContextForProvider({
      text: prompt.text,
      records: prompt.context!.records,
    });
    expect(projected).toContain("runId: new-discussion");
    expect(projected).toContain("threadId: original-implementation");
    expect(projected).not.toContain("removed-source-discussion");
    expect(
      discussionHandoffReferences({
        ...sent,
        chat: { ...sent.chat!, visibility: "single", recipients: [0] },
      }),
    ).toEqual([]);
    expect(
      discussionHandoffReferences({
        ...sent,
        chat: { ...sent.chat!, audience: [0] },
      }),
    ).toEqual([]);
  });

  it("resolves linkable implementations, Step C staged review state, and 0-RTT discussion source from messages", () => {
    const tLive = ThreadId.make("impl-live");
    const tArchived = ThreadId.make("impl-archived");
    const tSettled = ThreadId.make("impl-settled");
    const tRunning = ThreadId.make("impl-running");
    const tDeleted = ThreadId.make("impl-deleted");

    const makeImplShell = (
      id: ThreadId,
      overrides: Partial<DiscussionImplementationThreadShell> = {},
    ): DiscussionImplementationThreadShell => ({
      id,
      title: `Impl ${id}`,
      branch: `feat/${id}`,
      worktreePath: `/worktrees/${id}`,
      deletedAt: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      runtime: {
        status: "idle",
        activeRunId: null,
        providerInstanceId: agy.instanceId,
        providerName: "AGY",
        lastError: null,
      },
      latestRun: { status: "completed" },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...overrides,
    });

    const links: DiscussionImplementationLink[] = [
      {
        threadId: tDeleted,
        turn: 0,
        label: "AGY",
        member: 1,
        linkedAt: "2026-06-01T10:00:00.000Z",
      },
      {
        threadId: tArchived,
        turn: 0,
        label: "AGY",
        member: 1,
        linkedAt: "2026-06-01T10:01:00.000Z",
      },
      {
        threadId: tSettled,
        turn: 0,
        label: "AGY",
        member: 1,
        linkedAt: "2026-06-01T10:02:00.000Z",
      },
      { threadId: tLive, turn: 0, label: "AGY", member: 1, linkedAt: "2026-06-01T10:03:00.000Z" },
      { threadId: tLive, turn: 1, label: "AGY", member: 1, linkedAt: "2026-06-01T10:04:00.000Z" },
      {
        threadId: tRunning,
        turn: 1,
        label: "Codex",
        member: 0,
        linkedAt: "2026-06-01T10:05:00.000Z",
      },
    ];
    const steps: WorkflowStep[] = links.map((link, index) =>
      makeStep(discussionImplStep(index), null, link, { kind: "step" }),
    );
    const threadsById = new Map<ThreadId, DiscussionImplementationThreadShell>([
      [tDeleted, makeImplShell(tDeleted, { deletedAt: "2026-06-01T10:10:00.000Z" })],
      [tArchived, makeImplShell(tArchived, { archivedAt: "2026-06-01T10:10:00.000Z" })],
      [tSettled, makeImplShell(tSettled, { settledAt: "2026-06-01T10:10:00.000Z" })],
      [tLive, makeImplShell(tLive)],
      [
        tRunning,
        makeImplShell(tRunning, {
          projectId: PROJ_A,
          runtime: {
            status: "running",
            activeRunId: null,
            providerInstanceId: codex.instanceId,
            providerName: "Codex",
            lastError: null,
          },
          hasPendingApprovals: true,
        }),
      ],
    ]);

    const resolved = resolveDiscussionLinkableImplementations({ steps, threadsById });
    expect(resolved.continueCandidates.map((item) => item.link.threadId)).toEqual([
      tLive,
      tRunning,
    ]);
    expect(resolved.defaultContinueTarget?.link.threadId).toBe(tRunning);
    expect(resolved.defaultContinueTarget?.status).toBe("needs_approval");
    expect(resolved.byTurn.get(0)?.map((item) => item.link.threadId)).toEqual([
      tDeleted,
      tArchived,
      tSettled,
      tLive,
    ]);
    expect(resolved.byTurn.get(1)?.map((item) => item.link.threadId)).toEqual([tLive, tRunning]);

    const updated = { ...claude, options: [{ id: "effort", value: "high" }] };
    const handoff = (projectId: ProjectId, history = steps) =>
      buildDiscussionHandoffSeed({
        environmentId: ENV_LOCAL,
        projectId,
        runId: "source",
        title: "Original discussion",
        activeMembers: [1, 3],
        selections: [agy, codex, claude, updated],
        summaryModel: agy,
        runtimeMode: "approval-required",
        responseMode: "free",
        followUps: 4,
        autoSummarize: true,
        implementations: resolveDiscussionLinkableImplementations({ steps: history, threadsById }),
      });
    const seed = handoff(PROJ_A);
    expect(seed.draftId).not.toBe(handoff(PROJ_A).draftId);
    expect(seed.selections).toEqual([codex, updated]);
    expect(seed.thread?.threadId).toBe(tRunning);
    expect(seed.running).toBe(true);
    expect(seed.worktreePath).toBe(`/worktrees/${tRunning}`);
    const root = { headSha: SHA, refName: "main", hasWorkingTreeChanges: false };
    const worktree = { headSha: "b".repeat(40), refName: "t3/impl", hasWorkingTreeChanges: true };
    expect(resolveDiscussionHandoffBase(seed, worktree, root)).toMatchObject({
      baseRef: worktree.headSha,
      dirty: true,
      handoff: { sourceRunId: "source", sourceBranch: "t3/impl" },
    });
    expect(
      resolveDiscussionHandoffBase(seed, { ...worktree, refName: "HEAD" }, root).handoff,
    ).toEqual({ sourceRunId: "source" });
    expect(resolveDiscussionHandoffBase(seed, null, root)).toMatchObject({
      baseRef: SHA,
      fallback: true,
    });
    expect(handoff(PROJ_B).worktreePath).toBeNull();
    expect(handoff(PROJ_A, steps.slice(0, 3)).thread?.threadId).toBe(tSettled);
    expect(handoff(PROJ_A, steps.slice(0, 1)).thread).toBeNull();

    // Guard #3: explicit preferredMember=1 routes to AGY's live thread, and preferredMember=2 falls back to New (null).
    expect(
      resolveDiscussionLinkableImplementations({ steps, threadsById, preferredMember: 1 })
        .defaultContinueTarget?.link.threadId,
    ).toBe(tLive);
    expect(
      resolveDiscussionLinkableImplementations({ steps, threadsById, preferredMember: 2 })
        .defaultContinueTarget,
    ).toBeNull();

    // Step C staged review preserves existing draft, detects dirty root workspace & ended discussion.
    const defaultPrompt = buildDiscussionReviewDefaultPrompt({
      implementerLabel: "Neon",
      branch: "feat/loop",
      dirty: true,
    });
    expect(defaultPrompt).toContain("Neon's implementation");
    expect(defaultPrompt).toContain("feat/loop (including uncommitted changes)");

    const stagedWithDraft = resolveDiscussionReviewStagedState({
      thread: makeImplShell(tLive, { worktreePath: null }),
      existingDraft: "Focus on lock contention",
      discussionEnded: true,
      dirty: true,
      implementerLabel: "Neon",
    })!;
    expect(stagedWithDraft.preservedExistingDraft).toBe(true);
    expect(stagedWithDraft.nextDraft).toBe("Focus on lock contention");
    expect(stagedWithDraft.isDirtyRootWorkspace).toBe(true);
    expect(stagedWithDraft.requiresReopen).toBe(true);
    expect(stagedWithDraft.reviewTarget).toEqual({ threadId: tLive });

    const stagedEmptyDraft = resolveDiscussionReviewStagedState({
      thread: makeImplShell(tLive),
      existingDraft: "   ",
      discussionEnded: false,
      dirty: false,
      implementerLabel: "Neon",
    })!;
    expect(stagedEmptyDraft.preservedExistingDraft).toBe(false);
    expect(stagedEmptyDraft.nextDraft).toContain("Neon's implementation");
    expect(stagedEmptyDraft.isDirtyRootWorkspace).toBe(false);
    expect(
      resolveDiscussionReviewStagedState({
        thread: threadsById.get(tDeleted)!,
        existingDraft: "",
        discussionEnded: false,
      }),
    ).toBeNull();

    // 0-RTT Impl Thread -> Discussion source lookup from messages.
    const discRecord = discussionContextRecord(
      { environmentId: ENV_LOCAL, runId: "run-disc-42" },
      "Cache architecture",
    );
    expect(
      findDiscussionSourceFromMessages([
        { role: "assistant", context: { records: [discRecord] } },
        { role: "user", context: { records: [discRecord] } },
      ]),
    ).toEqual({
      environmentId: ENV_LOCAL,
      runId: "run-disc-42",
      title: "Cache architecture",
      record: discRecord,
    });
    expect(
      findDiscussionSourceFromMessages([{ role: "user", context: { records: [] } }]),
    ).toBeNull();

    const discRecord2 = discussionContextRecord(
      { environmentId: ENV_LOCAL, runId: "run-disc-99" },
      "Follow-up discussion",
    );
    expect(
      findDiscussionSourcesFromMessages([
        { role: "user", context: { records: [discRecord, discRecord2, discRecord] } },
      ]).map((source) => source.runId),
    ).toEqual(["run-disc-42", "run-disc-99"]);

    // Private-first-turn title redaction mirrors server discussionRead.ts:755-761.
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private prompt",
        publicTurns: [{ turn: 1, question: "@Neon Public roadmap discussion" }],
      }),
    ).toBe("Public roadmap discussion");
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private prompt",
        publicTurns: [],
      }),
    ).toBe("Multi-agent discussion");
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Public turn zero title",
        publicTurns: [{ turn: 0, question: "Public turn zero question" }],
      }),
    ).toBe("Public turn zero title");
  });

  it("classifies strict public turns and resolves per-member memory inheritance eligibility", () => {
    const models = [{ model: "gpt-5.4" }, { model: "gemini-4-neon" }, { model: "claude-sonnet-4" }];
    const baseMessage = (overrides: {
      readonly visibility?: DiscussionMessage["visibility"];
      readonly audience?: ReadonlyArray<number>;
      readonly recipients?: ReadonlyArray<number>;
      readonly question?: string;
    }) => ({
      visibility: overrides.visibility ?? ("public" as const),
      ...(overrides.audience === undefined ? {} : { audience: [...overrides.audience] }),
      recipients: overrides.recipients ? [...overrides.recipients] : [0, 1, 2],
      automatic: true,
      quotes: [],
      question: overrides.question ?? "Turn question",
      models,
    });

    // Only visibility === "public" AND discussionScope === "public" is a strict public turn.
    expect(isDiscussionPublicTurn(baseMessage({ visibility: "public" }), 3)).toBe(true);
    expect(isDiscussionPublicTurn(baseMessage({ visibility: "independent" }), 3)).toBe(false);
    expect(
      isDiscussionPublicTurn(baseMessage({ visibility: "group", audience: [0, 1, 2] }), 3),
    ).toBe(false);
    expect(isDiscussionPublicTurn(baseMessage({ visibility: "single", recipients: [0] }), 3)).toBe(
      false,
    );

    const input: DiscussionInput = {
      project: "proj-1",
      baseRef: "main",
      question: "Public opening question",
      mode: "chat",
      chat: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
      },
      participants: [
        { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        {
          name: "Neon",
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
        {
          name: "Claude",
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4",
        },
      ],
    };

    const step = (
      name: string,
      status: WorkflowStep["status"],
      threadId: string | null,
      result: WorkflowStep["result"],
      turnId?: string,
    ): Pick<WorkflowStep, "name" | "status" | "threadId" | "turnId" | "result"> => ({
      name,
      status,
      threadId,
      ...(turnId === undefined ? {} : { turnId }),
      result,
    });

    const steps = [
      // Turn 0 (public): member 0 completed reply + [[PASS]] follow-up; member 1 failed.
      step(discussionReplyStep(0, 0, 0), "completed", "thread-pub-0", "My public reply", "run-0"),
      step(discussionReplyStep(0, 1, 0), "completed", "thread-pub-0", DISCUSSION_PASS, "run-1"),
      step(discussionReplyStep(0, 0, 1), "failed", "thread-pub-1", null, "run-fail"),
      // Turn 1 (private single to member 1) and Turn 2 (independent to member 2) must NEVER grant eligibility.
      step(
        discussionMessageStep(1),
        "completed",
        null,
        baseMessage({ visibility: "single", recipients: [1], question: "Private DM" }),
      ),
      step(discussionReplyStep(1, 0, 1), "completed", "thread-priv-1", "Private reply", "run-priv"),
      step(
        discussionMessageStep(2),
        "completed",
        null,
        baseMessage({ visibility: "independent", recipients: [2], question: "Independent Q" }),
      ),
      step(
        discussionReplyStep(2, 0, 2),
        "completed",
        "thread-ind-2",
        "Independent reply",
        "run-ind",
      ),
      // Turn 3 (full-roster group): still NOT public.
      step(
        discussionMessageStep(3),
        "completed",
        null,
        baseMessage({
          visibility: "group",
          audience: [0, 1, 2],
          recipients: [1],
          question: "Group Q",
        }),
      ),
      step(discussionReplyStep(3, 0, 1), "completed", "thread-grp-1", "Group reply", "run-grp"),
      // Turn 4 (public): member 1 is still running; member 2 completed.
      step(
        discussionMessageStep(4),
        "completed",
        null,
        baseMessage({ visibility: "public", recipients: [1, 2], question: "Later public Q" }),
      ),
      step(discussionReplyStep(4, 0, 1), "running", "thread-pub-1", null, "run-running"),
      step(
        discussionReplyStep(4, 0, 2),
        "completed",
        "thread-pub-2",
        "Public reply 2",
        "run-pub-2",
      ),
    ];

    const eligibility = resolveDiscussionMemberMemoryEligibility(input, steps);
    expect(eligibility.get(0)).toEqual({
      member: 0,
      eligible: true,
      latestPublicTurn: 0,
      latestPublicPass: 1,
      latestPublicStepName: "reply-0-1-0",
      threadId: ThreadId.make("thread-pub-0"),
      turnId: "run-1",
    });
    expect(eligibility.get(1)?.eligible).toBe(false);
    expect(eligibility.get(2)).toEqual({
      member: 2,
      eligible: true,
      latestPublicTurn: 4,
      latestPublicPass: 0,
      latestPublicStepName: "reply-4-0-2",
      threadId: ThreadId.make("thread-pub-2"),
      turnId: "run-pub-2",
    });

    const throughTurn2 = resolveDiscussionMemberMemoryEligibility(input, steps, { throughTurn: 2 });
    expect(throughTurn2.get(0)?.eligible).toBe(true);
    expect(throughTurn2.get(2)?.eligible).toBe(false);
  });

  it("clamps, parses, and resolves custom follow-up counts up to 50", () => {
    expect(isDiscussionFollowUpPreset(2)).toBe(true);
    expect(isDiscussionFollowUpPreset(6)).toBe(true);
    expect(isDiscussionFollowUpPreset(15)).toBe(false);

    expect(clampDiscussionFollowUps(0)).toBe(1);
    expect(clampDiscussionFollowUps(1)).toBe(1);
    expect(clampDiscussionFollowUps(20)).toBe(20);
    expect(clampDiscussionFollowUps(50)).toBe(50);
    expect(clampDiscussionFollowUps(51)).toBe(50);
    expect(clampDiscussionFollowUps(Number.NaN, 3)).toBe(3);

    expect(sanitizeDiscussionFollowUpsInput(" 15 ")).toBe("15");
    expect(sanitizeDiscussionFollowUpsInput("")).toBe("");
    expect(sanitizeDiscussionFollowUpsInput("1.5")).toBe("");
    expect(sanitizeDiscussionFollowUpsInput("-10")).toBe("");
    expect(sanitizeDiscussionFollowUpsInput(" 15abc-! ")).toBe("");
    expect(sanitizeDiscussionFollowUpsInput("1.5", "12")).toBe("12");
    expect(sanitizeDiscussionFollowUpsInput("-10", "12")).toBe("12");
    expect(sanitizeDiscussionFollowUpsInput("abc", "7")).toBe("7");
    expect(sanitizeDiscussionFollowUpsInput("25", "7")).toBe("25");
    expect(parseDiscussionFollowUpsInput("")).toBeNull();
    expect(parseDiscussionFollowUpsInput("abc")).toBeNull();
    expect(parseDiscussionFollowUpsInput("1.5")).toBeNull();
    expect(parseDiscussionFollowUpsInput("-10")).toBeNull();
    expect(parseDiscussionFollowUpsInput("15abc")).toBeNull();
    expect(parseDiscussionFollowUpsInput("0")).toBe(1);
    expect(parseDiscussionFollowUpsInput("99")).toBe(50);
    expect(parseDiscussionFollowUpsInput(" 25 ")).toBe(25);
    expect(parseDiscussionFollowUpsInput("0", { clamp: false })).toBeNull();
    expect(parseDiscussionFollowUpsInput("51", { clamp: false })).toBeNull();
    expect(parseDiscussionFollowUpsInput("50", { clamp: false })).toBe(50);

    expect(
      resolveContinueDiscussionFollowUps({
        responseMode: "free",
        composerFollowUps: 20,
        turnFollowUps: 3,
      }),
    ).toBe(20);
    expect(
      resolveContinueDiscussionFollowUps({
        responseMode: "normal",
        composerFollowUps: 3,
        turnFollowUps: 15,
      }),
    ).toBe(15);
    expect(
      resolveContinueDiscussionFollowUps({
        responseMode: "normal",
        composerFollowUps: 55,
      }),
    ).toBe(50);

    // Timeline collects follow-up passes beyond the legacy 12-pass ceiling.
    const steps: WorkflowStep[] = [
      {
        name: "reply-0-0-0",
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: "t0",
        environmentId: null,
        result: "Initial A",
        said: null,
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:01.000Z",
      },
      {
        name: "reply-0-0-1",
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: "t1",
        environmentId: null,
        result: "Initial B",
        said: null,
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:01.000Z",
      },
      ...Array.from({ length: 15 }, (_, index) => ({
        name: discussionReplyStep(0, index + 1, index % 2),
        kind: "agent" as const,
        status: "completed" as const,
        attempts: 1,
        detail: null,
        threadId: index % 2 === 0 ? "t0" : "t1",
        environmentId: null,
        result: `Follow-up ${index + 1}`,
        said: null,
        startedAt: "2026-06-01T10:00:02.000Z",
        endedAt: "2026-06-01T10:00:03.000Z",
      })),
    ];
    const timeline = discussionTimeline(
      {
        project: "proj-1",
        baseRef: "a".repeat(40),
        question: "Deep dive",
        mode: "chat",
        chat: {
          visibility: "public",
          recipients: [0, 1],
          automatic: true,
          followUps: 20,
          quotes: [],
        },
        participants: [
          { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          { name: "AGY", instanceId: ProviderInstanceId.make("agy"), model: "gemini-4-neon" },
        ],
      },
      steps,
    );
    expect(timeline[0]?.replies).toHaveLength(17);
    expect(timeline[0]?.replies.at(-1)?.name).toBe("reply-0-15-0");
  });

  it("localizes the default Stage review sentinel instead of leaking English", () => {
    const resolve: M = (encodedMsg, options) => {
      const english = mSource(encodedMsg, options);
      return (english === "Stage review" ? "阶段审查" : english) as typeof english;
    };
    expect(formatDiscussionStageReviewStage("Stage review", resolve)).toBe("阶段审查");
    expect(formatDiscussionStageReviewStage("   ", resolve)).toBe("阶段审查");
    expect(formatDiscussionStageReviewStage("Phase 1", resolve)).toBe("Phase 1");

    const armed = deriveDiscussionStageReviewDisplay({
      record: {
        reviewId: "stage-review:r0",
        rootReviewId: "stage-review:r0",
        threadId: ThreadId.make("t-impl"),
        stage: "Stage review",
        followUps: 2,
        maxAutoRevisions: 2,
        autoRevisionCount: 0,
        status: "armed",
        createdAt: "2026-06-01T10:00:00.000Z",
        updatedAt: "2026-06-01T10:00:00.000Z",
      },
      resolve,
    });
    expect(armed.title).toBe("Waiting for implementation · 阶段审查 (up to 2 auto-revisions)");

    const cancelled = deriveDiscussionStageReviewDisplay({
      record: {
        reviewId: "stage-review:r0",
        rootReviewId: "stage-review:r0",
        threadId: ThreadId.make("t-impl"),
        stage: "Stage review",
        followUps: 2,
        status: "cancelled",
        createdAt: "2026-06-01T10:00:00.000Z",
        updatedAt: "2026-06-01T10:00:00.000Z",
      },
      resolve,
    });
    expect(cancelled.title).toBe("阶段审查");
  });

  it("derives stage review re-arm plans across failed, manual continuation, and manual review superseding", () => {
    const resolve: M = (encodedMsg, options) => {
      const english = mSource(encodedMsg, options);
      return (english === "Stage review" ? "阶段审查" : english) as typeof english;
    };
    const implThreadId = ThreadId.make("t-impl");
    const run9 = RunId.make("run-9");
    const run10 = RunId.make("run-10");
    const failedRecord = {
      reviewId: "stage-review:r-failed",
      rootReviewId: "stage-review:r-failed",
      threadId: implThreadId,
      implementationRunId: run9,
      settledRunId: run9,
      stage: "Stage review",
      focus: "Check visual clarity",
      followUps: 4 as const,
      maxAutoRevisions: 2 as const,
      autoRevisionCount: 0,
      status: "failed" as const,
      reasonCode: "implementation_failed" as const,
      reason: 'Implementation ended with status "failed" before submitting a stage report.',
      createdAt: "2026-12-21T03:52:58.000Z",
      updatedAt: "2026-12-21T03:58:00.000Z",
    };

    const idleFailed = resolveDiscussionStageReviewRearmPlan({
      record: failedRecord,
      isWorking: false,
      latestRunId: run9,
      discussionEnded: false,
      supportsStageReview: true,
      supportsAutoRevise: true,
      resolve,
    });
    expect(idleFailed).toMatchObject({
      mode: "failed_idle",
      bannerTone: "warning",
      bannerTitle: "Auto-review skipped · 阶段审查",
      actionLabel: "Continue & auto-review",
      request: {
        focus: "Check visual clarity",
        followUps: 4,
        maxAutoRevisions: 2,
      },
    });

    const missingReport = resolveDiscussionStageReviewRearmPlan({
      record: { ...failedRecord, reasonCode: "missing_stage_report", stage: "Stage 2" },
      isWorking: false,
      latestRunId: run9,
      discussionEnded: false,
      supportsStageReview: true,
      supportsAutoRevise: false,
      resolve,
    });
    expect(missingReport).toMatchObject({
      resolveStageReviewId: failedRecord.reviewId,
      mode: "failed_idle",
      actionLabel: "Submit report & auto-review",
      request: {
        stage: "Stage 2",
        focus: "Check visual clarity",
        followUps: 4,
      },
    });
    expect(missingReport?.request.maxAutoRevisions).toBeUndefined();

    // User manually sent "继续" after 502 failure while run 10 is still running.
    const workingManualContinue = resolveDiscussionStageReviewRearmPlan({
      record: failedRecord,
      isWorking: true,
      latestRunId: run10,
      discussionEnded: false,
      supportsStageReview: true,
      supportsAutoRevise: true,
      resolve,
    });
    expect(workingManualContinue).toMatchObject({
      mode: "working_unarmed",
      bannerTone: "warning",
      bannerTitle: "Auto-review not armed · 阶段审查",
      actionLabel: "Re-arm auto-review",
    });

    // User manually continued and run 10 finished without re-arming.
    const completedAfterFailure = resolveDiscussionStageReviewRearmPlan({
      record: failedRecord,
      isWorking: false,
      latestRunId: run10,
      discussionEnded: false,
      supportsStageReview: true,
      supportsAutoRevise: true,
      resolve,
    });
    expect(completedAfterFailure).toMatchObject({
      resolveStageReviewId: failedRecord.reviewId,
      mode: "completed_after_failure",
      bannerTone: "default",
      actionLabel: "Submit report & auto-review",
    });

    // A manual review completed AFTER the failure supersedes it even when the wait step opened
    // earlier in rowid order than the failed stage-review step.
    const stepsWithManualReview = [
      {
        name: discussionMessageStep(27),
        status: "completed" as const,
        endedAt: "2026-12-21T04:25:00.000Z",
        result: {
          visibility: "public",
          recipients: [0, 1],
          automatic: true,
          quotes: [],
          question: "Please review latest changes",
          models: [],
          reviewTarget: { threadId: implThreadId },
        },
      },
      {
        name: discussionStageReviewStep(20),
        status: "completed" as const,
        endedAt: "2026-12-21T03:58:00.000Z",
        result: failedRecord,
      },
    ];
    expect(
      hasDiscussionReviewAfterFailedStageReview(stepsWithManualReview, implThreadId, failedRecord),
    ).toBe(true);
    expect(
      resolveDiscussionStageReviewRearmPlan({
        record: failedRecord,
        steps: stepsWithManualReview,
        isWorking: false,
        latestRunId: run10,
        discussionEnded: false,
        supportsStageReview: true,
        supportsAutoRevise: true,
        resolve,
      }),
    ).toBeNull();

    // Ended, paused, archived, or blocking reviews suppress re-arming.
    expect(
      resolveDiscussionStageReviewRearmPlan({
        record: failedRecord,
        isWorking: false,
        latestRunId: run9,
        discussionEnded: false,
        hasBlockingStageReview: true,
        supportsStageReview: true,
        supportsAutoRevise: true,
        resolve,
      }),
    ).toBeNull();
  });

  it("resolves snapshot re-review plans, incomplete coverage stop reason, and on-demand delivery badges", () => {
    const implThreadId = ThreadId.make("thread:impl:ca1def9");
    const run14 = RunId.make("run:impl:14");
    const run15 = RunId.make("run:impl:15");
    const cancelledWithSnapshot = {
      reviewId: "stage-review:rev6",
      threadId: implThreadId,
      implementationRunId: run14,
      settledRunId: run14,
      stage: "Phase 2 Rev6",
      followUps: 4,
      maxAutoRevisions: 3 as const,
      autoRevisionCount: 0,
      status: "cancelled" as const,
      reasonCode: "discussion_ended" as const,
      snapshotOid: "ca1def9000000000000000000000000000000000",
      snapshotRef: null,
      report: {
        stage: "Phase 2 Rev6",
        status: "ready_for_review" as const,
        completed: ["Fixed queue dispatch"],
        verification: ["pnpm test 55/55"],
      },
      createdAt: "2026-12-21T14:16:00.000Z",
      updatedAt: "2026-12-21T14:20:01.000Z",
    };

    const rerunPlan = resolveDiscussionStageReviewRerunPlan({
      record: cancelledWithSnapshot,
      isWorking: false,
      latestRunId: run14,
      discussionEnded: false,
      supportsStageReviewRerun: true,
    });
    expect(rerunPlan).toMatchObject({
      bannerTone: "warning",
      bannerTitle: "Auto-review interrupted · Phase 2 Rev6",
      actionLabel: "Re-review snapshot",
    });

    // Suppressed when implementation moved to a newer run, is actively running, or server lacks capability.
    expect(
      resolveDiscussionStageReviewRerunPlan({
        record: cancelledWithSnapshot,
        isWorking: false,
        latestRunId: run15,
        discussionEnded: false,
        supportsStageReviewRerun: true,
      }),
    ).toBeNull();
    expect(
      resolveDiscussionStageReviewRerunPlan({
        record: cancelledWithSnapshot,
        isWorking: true,
        latestRunId: run14,
        discussionEnded: false,
        supportsStageReviewRerun: true,
      }),
    ).toBeNull();
    expect(
      resolveDiscussionStageReviewRerunPlan({
        record: cancelledWithSnapshot,
        isWorking: false,
        latestRunId: run14,
        discussionEnded: false,
        supportsStageReviewRerun: false,
      }),
    ).toBeNull();

    // Incomplete coverage auto-stop reason and delivery metadata helpers.
    expect(formatDiscussionStageReviewAutoStopReason("incomplete_coverage")).toContain(
      "Not all invited discussion members",
    );
    const deliveries = resolveDiscussionTurnDeliveries([
      {
        name: discussionDeliveryStep(31),
        status: "completed",
        result: {
          turn: 31,
          members: {
            "0": { mode: "full", originalChars: 5661, sentChars: 5661 },
            "4": {
              mode: "budgeted_history_attachment",
              originalChars: 322031,
              sentChars: 24000,
              omittedTurns: 28,
              historyAttachmentId: "workflow-abc-123-md",
            },
            "5": {
              mode: "budgeted_inline",
              originalChars: 150000,
              sentChars: 20000,
              omittedTurns: 5,
            },
          },
          passes: {
            "0:4": { mode: "full", originalChars: 1200, sentChars: 1200 },
            "1:4": {
              mode: "budgeted_history_attachment",
              originalChars: 322031,
              sentChars: 24000,
              omittedTurns: 28,
              historyAttachmentId: "workflow-abc-123-md",
            },
          },
          stopReason: "Legacy stop reason preserved on reopen",
        },
      },
    ]);
    expect(formatDiscussionDeliveryBadge(deliveries.get(31)?.members["0"])).toBeNull();
    expect(formatDiscussionDeliveryBadge(deliveries.get(31)?.members["4"])).toBe(
      "On-demand history",
    );
    expect(resolveDiscussionMemberDelivery(deliveries.get(31), 0, 4)?.mode).toBe("full");
    expect(resolveDiscussionMemberDelivery(deliveries.get(31), 1, 4)?.mode).toBe(
      "budgeted_history_attachment",
    );
    // Strict pass scoping: when `passes` is present, missing pass entries must NOT fall back to `members`.
    const passOnlyFailed = resolveDiscussionTurnDeliveries([
      {
        name: discussionDeliveryStep(32),
        status: "completed",
        result: {
          turn: 32,
          members: {
            "4": {
              mode: "failed_pre_send",
              originalChars: 130_000,
              reason: "Pass 1 failed",
            },
          },
          passes: {
            "1:4": {
              mode: "failed_pre_send",
              originalChars: 130_000,
              reason: "Pass 1 failed",
            },
          },
        },
      },
    ]);
    expect(resolveDiscussionMemberDelivery(passOnlyFailed.get(32), 0, 4)).toBeUndefined();
    expect(resolveDiscussionMemberDelivery(passOnlyFailed.get(32), 1, 4)?.mode).toBe(
      "failed_pre_send",
    );
    for (const unrecoverableReason of [
      "thread_deleted_or_archived",
      "thread_unlinked",
      "newer_run_started",
    ] as const) {
      expect(
        resolveDiscussionStageReviewRerunPlan({
          record: { ...cancelledWithSnapshot, reasonCode: unrecoverableReason },
          isWorking: false,
          latestRunId: run14,
          discussionEnded: false,
          supportsStageReviewRerun: true,
        }),
      ).toBeNull();
    }
    for (const recoverableReason of ["queued_cancelled", "queued_replaced"] as const) {
      expect(
        resolveDiscussionStageReviewRerunPlan({
          record: { ...cancelledWithSnapshot, reasonCode: recoverableReason },
          isWorking: false,
          latestRunId: run14,
          discussionEnded: false,
          supportsStageReviewRerun: true,
        }),
      ).not.toBeNull();
    }
    expect(formatDiscussionDeliveryTooltip(deliveries.get(31)?.members["4"])).toContain(
      "discussion-history.md",
    );
    expect(formatDiscussionDeliveryBadge(deliveries.get(31)?.members["5"])).toBeNull();
    expect(formatDiscussionDeliveryTooltip(deliveries.get(31)?.members["5"])).toBeNull();
    expect(
      resolveDiscussionMissingReplyReason({
        turnStopReason: deliveries.get(31)?.stopReason,
        runEnded: false,
        runDetail: null,
      }),
    ).toBe("Legacy stop reason preserved on reopen");

    const failedA = {
      ...cancelledWithSnapshot,
      reviewId: "stage-review:failed-a",
      status: "failed" as const,
      reasonCode: "dispatch_failed" as const,
    };
    const cancelledB = {
      ...cancelledWithSnapshot,
      reviewId: "stage-review:cancelled-b",
      status: "cancelled" as const,
    };
    const pickedForThread = resolveDiscussionStageReviewForThread(
      [
        { name: discussionStageReviewStep(0), status: "completed", result: failedA },
        { name: discussionStageReviewStep(1), status: "completed", result: cancelledB },
      ],
      implThreadId,
      run14,
    );
    expect(pickedForThread?.reviewId).toBe("stage-review:cancelled-b");
  });

  it("derives autopilot display across states, supports pause_rule_triggered, and clamps high auto-revision records on manual re-arm", () => {
    expect(deriveDiscussionAutopilotDisplay(null)).toBeNull();
    expect(formatDiscussionStageReviewAutoStopReason("pause_rule_triggered")).toContain(
      "custom pause rule matched",
    );

    const implementer = {
      member: 0,
      modelSelection: codex,
      workspace: "worktree" as const,
      runtimeMode: "full-access" as const,
      inheritMemberMemory: true,
      followUps: 2 as const,
    };
    const baseRecord = {
      autopilotId: "ap-1",
      status: "running" as const,
      phase: "discussing" as const,
      implementer,
      stageCount: 0,
      revisionCount: 0,
      discussionRoundCount: 0,
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };

    expect(deriveDiscussionAutopilotDisplay(baseRecord)).toMatchObject({
      tone: "info",
      title: "Autopilot · Discussing",
      badge: "Discussing",
      canPause: true,
      canResume: false,
      canStop: true,
      canStart: false,
      canEditRule: true,
    });
    expect(
      deriveDiscussionAutopilotDisplay({ ...baseRecord, discussionRoundCount: 3 }),
    ).toMatchObject({
      badge: "Round 3",
    });
    expect(
      deriveDiscussionAutopilotDisplay(baseRecord, mSource, {
        hasPendingDiscussionRequest: true,
      }),
    ).toMatchObject({
      tone: "warning",
      title: "Autopilot · Waiting on you",
      badge: "Waiting",
      canPause: true,
      canStop: true,
      canEditRule: true,
    });

    const ownedReview = { reviewId: "stage-review:1", autopilotId: "ap-1" };
    const activeMatchedReview = { reviewId: "stage-review:active" };
    const independentManualReview = { reviewId: "stage-review:manual-1" };
    const otherAutopilotReview = { reviewId: "stage-review:other", autopilotId: "ap-2" };

    expect(isDiscussionAutopilotOwningStageReviewBanner(null, ownedReview)).toBe(false);
    expect(isDiscussionAutopilotOwningStageReviewBanner(baseRecord, null)).toBe(false);
    expect(isDiscussionAutopilotOwningStageReviewBanner(baseRecord, ownedReview)).toBe(true);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "waiting_on_user" },
        ownedReview,
      ),
    ).toBe(true);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "paused", activeReviewId: "stage-review:active" },
        activeMatchedReview,
      ),
    ).toBe(true);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "paused" },
        independentManualReview,
      ),
    ).toBe(false);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "paused" },
        otherAutopilotReview,
      ),
    ).toBe(false);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "delivered" },
        ownedReview,
      ),
    ).toBe(false);
    expect(
      isDiscussionAutopilotOwningStageReviewBanner(
        { ...baseRecord, status: "stopped" },
        ownedReview,
      ),
    ).toBe(false);

    const draftCfg = { implementer: { ...implementer, member: 1 } };
    expect(reconcileDraftAutopilotOnMemberRemoved(draftCfg, [0], 2)).toEqual({
      implementer: { ...implementer, member: 0 },
    });
    expect(reconcileDraftAutopilotOnMemberRemoved(draftCfg, [1], 2)).toBeNull();
    expect(reconcileDraftAutopilotOnMemberRemoved(draftCfg, [2], 2)).toBe(draftCfg);
    expect(reconcileDraftAutopilotOnMemberRemoved(draftCfg, [2], 1)).toBeNull();
    const customDraftCfg = {
      implementer: {
        modelSelection: codex,
        workspace: "worktree" as const,
        runtimeMode: "full-access" as const,
        inheritMemberMemory: false,
        followUps: 2 as const,
      },
    };
    expect(reconcileDraftAutopilotOnMemberRemoved(customDraftCfg, [0], 2)).toBe(customDraftCfg);
    expect(reconcileDraftAutopilotOnMemberRemoved(customDraftCfg, [0], 1)).toBeNull();

    expect(
      resolveDiscussionActiveMemberThreadIds([
        { name: "reply-0-0-1", status: "running", threadId: "t-b" },
        { name: "reply-0-0-0", status: "running", threadId: "t-a" },
        { name: "reply-0-0-2", status: "completed", threadId: "t-c" },
        { name: "summary-0", status: "running", threadId: "t-sum" },
      ]),
    ).toEqual([ThreadId.make("t-a"), ThreadId.make("t-b")]);

    const zhAutopilotResolve: M = (encodedMsg, options) => {
      const english = mSource(encodedMsg, options);
      if (english === "Final audit") return "最终审计" as typeof english;
      if (english === "Stage 2") return "阶段 2" as typeof english;
      if (
        english ===
        "Implementation failed before submitting a stage report. Resume to continue or review the changes manually."
      ) {
        return "实现在提交阶段报告前失败。点继续以恢复，或手动发起审查。" as typeof english;
      }
      if (
        english ===
        "Implementation finished without submitting a stage report. Resume to continue or review the changes manually."
      ) {
        return "实现已结束但未提交阶段报告。点继续以恢复，或手动发起审查。" as typeof english;
      }
      if (english === "Paused by you.") return "已由你暂停。" as typeof english;
      return english;
    };
    expect(formatDiscussionStageReviewStage("Final Audit", zhAutopilotResolve)).toBe("最终审计");
    expect(formatDiscussionStageReviewStage("Stage 2", zhAutopilotResolve)).toBe("阶段 2");
    expect(formatDiscussionStageReviewStage("Custom Milestone", zhAutopilotResolve)).toBe(
      "Custom Milestone",
    );
    expect(
      formatDiscussionAutopilotPauseReason(
        'Implementation ended with status "failed" before submitting a stage report. You can still review the changes manually.',
        zhAutopilotResolve,
      ),
    ).toBe("实现在提交阶段报告前失败。点继续以恢复，或手动发起审查。");
    expect(
      formatDiscussionAutopilotPauseReason(
        "Implementation finished without submitting a structured stage report. You can still review the changes manually.",
        zhAutopilotResolve,
      ),
    ).toBe("实现已结束但未提交阶段报告。点继续以恢复，或手动发起审查。");
    expect(formatDiscussionAutopilotPauseReason("Paused by user.", zhAutopilotResolve)).toBe(
      "已由你暂停。",
    );
    expect(
      formatDiscussionAutopilotPauseReason("命中自定义规则：涉及数据库迁移", zhAutopilotResolve),
    ).toBe("命中自定义规则：涉及数据库迁移");

    const sampleCandidate = {
      link: {
        threadId: ThreadId.make("thread:impl:existing-wt"),
        turn: 1,
        label: "Antigravity",
        member: 1,
        linkedAt: "2026-12-22T00:00:00.000Z",
      },
      thread: {
        id: ThreadId.make("thread:impl:existing-wt"),
        title: "Stage 2 polish",
        branch: "t3/rev2-artifact-effects-polish",
        worktreePath: "/tmp/wt",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
      status: "ready" as const,
      isLive: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
      isRunning: false,
      needsApproval: false,
    };
    // Old server without discussionAutopilotContinue capability hides continue mode and defaults to "new".
    expect(
      resolveDiscussionAutopilotContinueTargets({
        supportsContinue: false,
        continueCandidates: [sampleCandidate],
        defaultContinueTarget: sampleCandidate,
        preferredThreadIds: [sampleCandidate.link.threadId],
      }),
    ).toEqual({
      continueCandidates: [],
      initialTargetMode: "new",
      initialContinueThreadId: null,
    });
    expect(
      resolveDiscussionAutopilotContinueTargets({
        supportsContinue: true,
        continueCandidates: [sampleCandidate],
        defaultContinueTarget: sampleCandidate,
        preferredThreadIds: [sampleCandidate.link.threadId],
      }),
    ).toEqual({
      continueCandidates: [sampleCandidate],
      initialTargetMode: "continue",
      initialContinueThreadId: sampleCandidate.link.threadId,
    });
    expect(
      resolveDiscussionAutopilotContinueTargets({
        supportsContinue: true,
        isDraftMode: true,
        continueCandidates: [sampleCandidate],
        defaultContinueTarget: sampleCandidate,
      }),
    ).toEqual({
      continueCandidates: [],
      initialTargetMode: "new",
      initialContinueThreadId: null,
    });
    expect(
      resolveDiscussionAutopilotContinueTargets({
        supportsContinue: true,
        isEditingLiveRule: true,
        continueCandidates: [sampleCandidate],
        defaultContinueTarget: sampleCandidate,
      }),
    ).toEqual({
      continueCandidates: [sampleCandidate],
      initialTargetMode: "new",
      initialContinueThreadId: sampleCandidate.link.threadId,
    });

    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        phase: "implementing",
        stageCount: 2,
        revisionCount: 4,
      }),
    ).toMatchObject({
      tone: "info",
      title: "Autopilot · Implementing",
      badge: "Stage 2 · Rev 4",
      canPause: true,
      canResume: false,
      canStop: true,
    });

    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        status: "waiting_on_user",
        pauseReason: "Approval required for shell command.",
      }),
    ).toMatchObject({
      tone: "warning",
      title: "Autopilot · Waiting on you",
      description: "Approval required for shell command.",
      badge: "Waiting",
      canPause: true,
      canResume: false,
      canStop: true,
      canEditRule: true,
    });
    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        status: "waiting_on_user",
      }),
    ).toMatchObject({
      tone: "warning",
      title: "Autopilot · Waiting on you",
      description: "An approval or user response is needed before Autopilot can continue.",
      badge: "Waiting",
      canPause: true,
      canResume: false,
      canStop: true,
      canEditRule: true,
    });

    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        status: "paused",
        pauseTriggered: true,
        pauseReason: "Schema migration matched pause rule.",
      }),
    ).toMatchObject({
      tone: "warning",
      title: "Autopilot · Paused",
      description: "Schema migration matched pause rule.",
      badge: "Rule matched",
      canPause: false,
      canResume: true,
      canStop: true,
      canStart: false,
      canEditRule: true,
    });

    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        status: "delivered",
        phase: "implementing",
        deliverySummary: "Completed all 3 stages and passed final audit.",
      }),
    ).toMatchObject({
      tone: "success",
      title: "Autopilot · Delivered",
      description: "Completed all 3 stages and passed final audit.",
      badge: "Delivered",
      canPause: false,
      canResume: false,
      canStop: false,
      canStart: true,
      canEditRule: false,
    });

    expect(
      deriveDiscussionAutopilotDisplay({
        ...baseRecord,
        status: "stopped",
      }),
    ).toMatchObject({
      tone: "default",
      title: "Autopilot · Stopped",
      badge: "Stopped",
      canPause: false,
      canResume: false,
      canStop: false,
      canStart: true,
      canEditRule: false,
    });

    const autopilotSteps = [
      makeStep(discussionAutopilotStep(0), null, baseRecord),
      makeStep(discussionAutopilotStep(1), null, { ...baseRecord, status: "paused" }),
    ];
    expect(nextDiscussionAutopilotSeq(autopilotSteps)).toBe(2);
    expect(resolveDiscussionAutopilot(autopilotSteps)?.status).toBe("paused");
    expect(resolveDiscussionAutopilotWithSeq(autopilotSteps)).toEqual({
      seq: 1,
      record: { ...baseRecord, status: "paused" },
    });

    const rearmClamped = resolveDiscussionStageReviewRearmPlan({
      record: {
        reviewId: "stage-review:high-cap",
        threadId: ThreadId.make("t-impl"),
        stage: "Stage 1",
        followUps: 2,
        maxAutoRevisions: 12,
        status: "failed",
        reasonCode: "missing_stage_report",
        createdAt: "2026-12-21T10:00:00.000Z",
        updatedAt: "2026-12-21T10:01:00.000Z",
      },
      isWorking: false,
      discussionEnded: false,
      supportsStageReview: true,
      supportsAutoRevise: true,
    });
    expect(rearmClamped?.request.maxAutoRevisions).toBe(3);
  });

  it("localizes structured and legacy pre-send input-limit failures while preserving unknown errors verbatim", () => {
    const zhResolve: M = (encodedMsg, options) => {
      const english = mSource(encodedMsg, options);
      if (typeof english !== "string") return english;
      if (english.startsWith("Current turn and attachments exceed the ")) {
        return english
          .replace("Current turn and attachments exceed the ", "当前轮次和附件超过 ")
          .replace("-character input limit (", " 字符输入上限（")
          .replace(
            " available chars) and were not sent.",
            " 可用字符），未发送。",
          ) as typeof english;
      }
      if (english.startsWith("Input exceeds the ")) {
        return english
          .replace("Input exceeds the ", "输入超过 ")
          .replace("-character limit (", " 字符上限（")
          .replace(" chars) and was not sent.", " 字符），未发送。") as typeof english;
      }
      if (english === "The selected context exceeds the discussion limit.") {
        return "所选上下文超过讨论上限。" as typeof english;
      }
      if (english.startsWith("Attachments leave no character budget within the ")) {
        return english
          .replace("Attachments leave no character budget within the ", "附件耗尽了 ")
          .replace(
            "-character input limit and the message was not sent.",
            " 字符输入上限内的可用空间，消息未发送。",
          ) as typeof english;
      }
      if (english.startsWith("Budgeted catch-up exceeded the ")) {
        return english
          .replace("Budgeted catch-up exceeded the ", "压缩后的追赶上下文超过 ")
          .replace("-character input limit.", " 字符输入上限。") as typeof english;
      }
      if (english.startsWith("Too many attachments (")) {
        return english
          .replace("Too many attachments (", "附件过多（")
          .replace(
            " max) and the message was not sent.",
            " 上限），消息未发送。",
          ) as typeof english;
      }
      if (english.startsWith("You can attach up to ")) {
        return english
          .replace("You can attach up to ", "每条消息最多附加 ")
          .replace(" files per message or question response.", " 个文件。") as typeof english;
      }
      if (english.startsWith("Images exceed the ")) {
        return english
          .replace("Images exceed the ", "图片超过 ")
          .replace(" MiB total limit (", " MiB 总上限（")
          .replace(" MiB) and were not sent.", " MiB），未发送。") as typeof english;
      }
      if (english.startsWith("Images can total up to ")) {
        return english
          .replace("Images can total up to ", "图片总大小最多 ")
          .replace(
            " MiB per message or question response. Use smaller images or send fewer at once.",
            " MiB。",
          ) as typeof english;
      }
      if (english.startsWith("Frozen discussion history exceeds the ")) {
        return english
          .replace("Frozen discussion history exceeds the ", "历史讨论附件超过 ")
          .replace(" MiB file attachment limit.", " MiB 文件大小上限。") as typeof english;
      }
      return english;
    };

    // Structured pre-send failure with distinct available limit vs max input limit.
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            originalChars: 145_230,
            reason: "English fallback",
            reasonCode: "input_limit_exceeded",
            actualChars: 145_230,
            limitChars: 118_000,
            maxInputChars: 120_000,
          },
          detail: "English fallback",
        },
        zhResolve,
      ),
    ).toBe("当前轮次和附件超过 120,000 字符输入上限（145,230 / 118,000 可用字符），未发送。");

    // Structured pre-send failure when limitChars === maxInputChars.
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "input_limit_exceeded",
            actualChars: 132_450,
            limitChars: 120_000,
            maxInputChars: 120_000,
          },
        },
        zhResolve,
      ),
    ).toBe("输入超过 120,000 字符上限（132,450 字符），未发送。");

    // Legacy persisted English strings without reasonCode (both budget and expansion formats).
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail:
            "Current turn and attachments exceed the 120,000-character input limit (145,230 / 120,000 available chars) and were not sent.",
        },
        zhResolve,
      ),
    ).toBe("当前轮次和附件超过 120,000 字符输入上限（145,230 / 120,000 可用字符），未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail:
            "Input exceeds the 120,000-character limit (132,450 chars after expansion) and was not sent.",
        },
        zhResolve,
      ),
    ).toBe("输入超过 120,000 字符上限（132,450 字符），未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "context_limit_exceeded",
          },
        },
        zhResolve,
      ),
    ).toBe("所选上下文超过讨论上限。");

    // resolveDiscussionMissingReplyReason routes through the shared localized formatter.
    expect(
      resolveDiscussionMissingReplyReason({
        memberDelivery: {
          mode: "failed_pre_send",
          reasonCode: "input_limit_exceeded",
          actualChars: 125_000,
          maxInputChars: 120_000,
        },
        runEnded: false,
        resolve: zhResolve,
      }),
    ).toBe("输入超过 120,000 字符上限（125,000 字符），未发送。");

    // Structured zero-budget, attachment count, total image bytes, and history file limits.
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            originalChars: 130_000,
            reasonCode: "input_limit_exceeded",
            limitChars: 0,
            maxInputChars: 120_000,
          },
        },
        zhResolve,
      ),
    ).toBe("附件耗尽了 120,000 字符输入上限内的可用空间，消息未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "attachment_limit_exceeded",
            attachmentCount: 10,
            maxAttachments: 8,
          },
        },
        zhResolve,
      ),
    ).toBe("附件过多（10 / 8 上限），消息未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "attachment_limit_exceeded",
            totalImageBytes: 90 * 1024 * 1024,
            maxTotalImageBytes: 80 * 1024 * 1024,
          },
        },
        zhResolve,
      ),
    ).toBe("图片超过 80 MiB 总上限（90.0 MiB），未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "attachment_limit_exceeded",
            historyFileBytes: 60 * 1024 * 1024,
            maxHistoryFileBytes: 50 * 1024 * 1024,
          },
        },
        zhResolve,
      ),
    ).toBe("历史讨论附件超过 50 MiB 文件大小上限。");

    // Legacy persisted English strings for zero-budget, catch-up limit, and attachment limits.
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail:
            "Attachments leave no character budget within the 120,000-character input limit and the message was not sent.",
        },
        zhResolve,
      ),
    ).toBe("附件耗尽了 120,000 字符输入上限内的可用空间，消息未发送。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail: "Budgeted catch-up exceeded the 120,000-character input limit.",
        },
        zhResolve,
      ),
    ).toBe("压缩后的追赶上下文超过 120,000 字符输入上限。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail: "You can attach up to 8 files per message or question response.",
        },
        zhResolve,
      ),
    ).toBe("每条消息最多附加 8 个文件。");
    expect(
      formatDiscussionPreSendFailureReason(
        {
          detail:
            "Images can total up to 80 MiB per message or question response. Use smaller images or send fewer at once.",
        },
        zhResolve,
      ),
    ).toBe("图片总大小最多 80 MiB。");

    // Unknown error strings fall back verbatim without mangling.
    expect(
      formatDiscussionPreSendFailureReason(
        { detail: "Upstream provider returned HTTP 502" },
        zhResolve,
      ),
    ).toBe("Upstream provider returned HTTP 502");
    expect(
      resolveDiscussionMissingReplyReason({
        memberDelivery: {
          mode: "failed_pre_send",
          reason: "Provider quota exhausted",
        },
        runEnded: false,
        resolve: zhResolve,
      }),
    ).toBe("Provider quota exhausted");
  });

  it("disambiguates multi-account discussion members locally without exposing emails in protocol names", () => {
    const providers = [
      {
        instanceId: "codex",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        enabled: true,
      },
      {
        instanceId: "antigravity",
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "Antigravity",
        enabled: true,
      },
      {
        instanceId: "antigravity_londongava5",
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "londongava5@gmail.com",
        enabled: true,
      },
      {
        instanceId: "antigravity_mdhafiz9758",
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "mdhafiz9758@gmail.com",
        enabled: true,
      },
      {
        instanceId: "antigravity_work_a",
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "team@alpha.dev",
        enabled: true,
      },
      {
        instanceId: "antigravity_work_b",
        driverKind: ProviderDriverKind.make("antigravity"),
        displayName: "team@beta.dev",
        enabled: true,
      },
    ];

    // Single-account provider stays clean without a redundant tag.
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "codex",
        providers,
        protocolName: "Codex",
      }).tag,
    ).toBeNull();

    // Default generic-named instance stays clean while email-labeled siblings show @ local parts.
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "antigravity",
        providers,
        protocolName: "Antigravity",
      }).tag,
    ).toBeNull();
    const london = resolveDiscussionAccountDisplay({
      instanceId: "antigravity_londongava5",
      providers,
      protocolName: "Antigravity (5)",
    });
    expect(london.tag).toBe("londongava5");
    expect(london.fullLabel).toBe("londongava5@gmail.com");
    expect(london.showIconBadge).toBe(true);

    // Colliding email local parts fall back to the full email address.
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "antigravity_work_a",
        providers,
        protocolName: "Antigravity (6)",
      }).tag,
    ).toBe("team@alpha.dev");
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "antigravity_work_b",
        providers,
        protocolName: "Antigravity (7)",
      }).tag,
    ).toBe("team@beta.dev");

    // Single-account provider stays clean even when custom-named with an email (tooltip keeps fullLabel).
    const singleNamedCodex = resolveDiscussionAccountDisplay({
      instanceId: "codex",
      providers: [
        {
          instanceId: "codex",
          driverKind: ProviderDriverKind.make("codex"),
          displayName: "alice@example.com",
          enabled: true,
        },
      ],
      protocolName: "Codex",
    });
    expect(singleNamedCodex.tag).toBeNull();
    expect(singleNamedCodex.fullLabel).toBe("alice@example.com");
    expect(singleNamedCodex.showIconBadge).toBe(false);

    // Distinct ACP registry agents converted from ServerProvider keep their agentId separate
    // so two single-account ACP agents never collide or show redundant multi-account badges.
    const acpProviders = [
      {
        instanceId: ProviderInstanceId.make("acpRegistry_minimax_code"),
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "alex@minimax.dev",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [],
      },
      {
        instanceId: ProviderInstanceId.make("acpRegistry_opencode"),
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "alex@opencode.dev",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-06-01T10:00:00.000Z",
        models: [],
      },
    ] as unknown as ReadonlyArray<ServerProvider>;
    const distinctAcpEntries = serverProvidersToDiscussionAccountEntries(acpProviders, {
      [ProviderInstanceId.make("acpRegistry_minimax_code")]: {
        driver: ProviderDriverKind.make("acpRegistry"),
        config: { agentId: "minimax-code" },
      },
      [ProviderInstanceId.make("acpRegistry_opencode")]: {
        driver: ProviderDriverKind.make("acpRegistry"),
        config: { agentId: "opencode" },
      },
    });
    const minimaxOnly = resolveDiscussionAccountDisplay({
      instanceId: "acpRegistry_minimax_code",
      providers: distinctAcpEntries,
      protocolName: "MiniMax Code",
    });
    expect(minimaxOnly.tag).toBeNull();
    expect(minimaxOnly.showIconBadge).toBe(false);

    // Two accounts of the SAME ACP registry agent DO disambiguate cleanly.
    const sameAcpEntries = serverProvidersToDiscussionAccountEntries(
      [
        acpProviders[0]!,
        {
          ...acpProviders[0]!,
          instanceId: ProviderInstanceId.make("acpRegistry_minimax_code_2"),
          displayName: "second@minimax.dev",
        } as unknown as ServerProvider,
      ],
      {
        [ProviderInstanceId.make("acpRegistry_minimax_code")]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          config: { agentId: "minimax-code" },
        },
        [ProviderInstanceId.make("acpRegistry_minimax_code_2")]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          config: { agentId: "minimax-code" },
        },
      },
    );
    const secondMinimax = resolveDiscussionAccountDisplay({
      instanceId: "acpRegistry_minimax_code_2",
      providers: sameAcpEntries,
      protocolName: "MiniMax Code (2)",
    });
    expect(secondMinimax.tag).toBe("second");
    expect(secondMinimax.showIconBadge).toBe(true);

    // Email local-part colliding with a plain non-email sibling label must fall back to full email.
    const mixedCollisionProviders = [
      {
        instanceId: "codex:team-email",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "team@alpha.dev",
        enabled: true,
      },
      {
        instanceId: "codex:team-plain",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "team",
        enabled: true,
      },
    ];
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "codex:team-email",
        providers: mixedCollisionProviders,
        protocolName: "Codex",
      }).tag,
    ).toBe("team@alpha.dev");
    expect(
      resolveDiscussionAccountDisplay({
        instanceId: "codex:team-plain",
        providers: mixedCollisionProviders,
        protocolName: "Codex (2)",
      }).tag,
    ).toBe("team");

    // Identical sibling full labels append the instance identifier suffix to both tag and fullLabel
    // so inline badges and re-authorization diffs stay distinguishable.
    const identicalNameProviders = [
      {
        instanceId: "codex:work-a",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Work",
        enabled: true,
      },
      {
        instanceId: "codex:work-b",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Work",
        enabled: true,
      },
    ];
    const workA = resolveDiscussionAccountDisplay({
      instanceId: "codex:work-a",
      providers: identicalNameProviders,
      protocolName: "Codex",
    });
    const workB = resolveDiscussionAccountDisplay({
      instanceId: "codex:work-b",
      providers: identicalNameProviders,
      protocolName: "Codex (2)",
    });
    expect(workA.tag).toBe("Work (work-a)");
    expect(workA.fullLabel).toBe("Work (work-a)");
    expect(workB.tag).toBe("Work (work-b)");
    expect(workB.fullLabel).toBe("Work (work-b)");

    // When extracted suffixes also collide (e.g. `codex-work` vs `codex_work`), fall back to raw instanceId.
    const collidingSuffixProviders = [
      {
        instanceId: "codex-work",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Work",
        enabled: true,
      },
      {
        instanceId: "codex_work",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Work",
        enabled: true,
      },
    ];
    const dashWork = resolveDiscussionAccountDisplay({
      instanceId: "codex-work",
      providers: collidingSuffixProviders,
      protocolName: "Codex",
    });
    const underscoreWork = resolveDiscussionAccountDisplay({
      instanceId: "codex_work",
      providers: collidingSuffixProviders,
      protocolName: "Codex (2)",
    });
    expect(dashWork.tag).toBe("Work (codex-work)");
    expect(dashWork.fullLabel).toBe("Work (codex-work)");
    expect(underscoreWork.tag).toBe("Work (codex_work)");
    expect(underscoreWork.fullLabel).toBe("Work (codex_work)");

    // Transitive collision: a third sibling literally named `Work (codex-work)` stays distinct too.
    const transitiveCollisionProviders = [
      ...collidingSuffixProviders,
      {
        instanceId: "codex:other",
        driverKind: ProviderDriverKind.make("codex"),
        displayName: "Work (codex-work)",
        enabled: true,
      },
    ];
    const transDash = resolveDiscussionAccountDisplay({
      instanceId: "codex-work",
      providers: transitiveCollisionProviders,
      protocolName: "Codex",
    });
    const transUnderscore = resolveDiscussionAccountDisplay({
      instanceId: "codex_work",
      providers: transitiveCollisionProviders,
      protocolName: "Codex (2)",
    });
    const transOther = resolveDiscussionAccountDisplay({
      instanceId: "codex:other",
      providers: transitiveCollisionProviders,
      protocolName: "Codex (3)",
    });
    expect(new Set([transDash.tag, transUnderscore.tag, transOther.tag]).size).toBe(3);
    expect(
      new Set([transDash.fullLabel, transUnderscore.fullLabel, transOther.fullLabel]).size,
    ).toBe(3);
    expect(transOther.fullLabel).toBe("Work (codex-work) (codex:other)");

    // Deleted/unavailable instances fall back to a readable instanceId suffix.
    const removed = resolveDiscussionAccountDisplay({
      instanceId: "antigravity_oldaccount99",
      providers,
      protocolName: "Antigravity (2)",
    });
    expect(removed.tag).toBe("oldaccount99");
  });

  it("derives reauthorize and unrecoverable Autopilot pause displays from resume preflight", () => {
    const pausedRecord = {
      autopilotId: "ap-1",
      status: "paused" as const,
      phase: "implementing" as const,
      implementer: {
        workspace: "worktree" as const,
        runtimeMode: "full-access" as const,
        inheritMemberMemory: false,
        followUps: 0 as const,
      },
      activeThreadId: ThreadId.make("thread:impl-1"),
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 2,
      pauseReason: "Autopilot paused: implementation workspace or model changed.",
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:05:00.000Z",
    };

    const reauthDisplay = deriveDiscussionAutopilotDisplay(pausedRecord, mSource, {
      resumePreflight: {
        _tag: "reauthorize",
        autopilotId: "ap-1",
        pausedSeq: 2,
        previousBinding: {
          threadId: ThreadId.make("thread:impl-1"),
          workspace: "worktree",
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity_mdhafiz9758"),
            model: "gemini-4-neon",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        currentBinding: {
          threadId: ThreadId.make("thread:impl-1"),
          workspace: "worktree",
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity_londongava5"),
            model: "gemini-4-neon",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        changedFields: ["instance"],
      },
    });
    expect(reauthDisplay?.canResume).toBe(true);
    expect(reauthDisplay?.resumeActionKind).toBe("reauthorize");
    expect(reauthDisplay?.badge).toBe("Settings changed");

    const unrecoverableDisplay = deriveDiscussionAutopilotDisplay(pausedRecord, mSource, {
      resumePreflight: {
        _tag: "unrecoverable",
        autopilotId: "ap-1",
        pausedSeq: 2,
        reasonCode: "worktree_path_changed",
        reason: "Implementation thread worktree path changed.",
      },
    });
    expect(unrecoverableDisplay?.canResume).toBe(false);
    expect(unrecoverableDisplay?.resumeActionKind).toBe("none");
    expect(unrecoverableDisplay?.canStart).toBe(true);
    expect(unrecoverableDisplay?.badge).toBe("Cannot resume");
    expect(unrecoverableDisplay?.description).toContain("worktree path");
  });

  it("evaluates implementation Git status, merge/cleanup gating, row partitioning, and Autopilot delivery compare base", () => {
    const baseStatus: VcsImplementationStatusItem = {
      id: "thread-1",
      worktreePresent: true,
      branch: "feature/p1-2",
      sourceOid: "a".repeat(40),
      dirty: false,
      compareTarget: { refName: "main", oid: "b".repeat(40), source: "default_branch" },
      mergeState: "not_in_target_history",
      confidence: "ancestry_only",
      aheadCount: 2,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo",
      targetBranch: "main",
      targetBranchOid: "b".repeat(40),
      targetDirty: false,
    };

    expect(isDiscussionImplementationVerifiedIncluded(baseStatus)).toBe(false);
    expect(
      isDiscussionImplementationVerifiedIncluded({
        ...baseStatus,
        mergeState: "unknown",
        confidence: "unknown",
        aheadCount: null,
      }),
    ).toBe(false);
    expect(
      isDiscussionImplementationVerifiedIncluded({
        ...baseStatus,
        mergeState: "included_in_target",
        confidence: "verified_ancestry",
        aheadCount: 0,
        dirty: true,
      }),
    ).toBe(false);
    expect(
      isDiscussionImplementationVerifiedIncluded({
        ...baseStatus,
        mergeState: "included_in_target",
        confidence: "verified_ancestry",
        aheadCount: 0,
        dirty: false,
      }),
    ).toBe(true);
    // Cleaned-up worktree whose remaining local branch is verified in target counts as included.
    expect(
      isDiscussionImplementationVerifiedIncluded({
        ...baseStatus,
        worktreePresent: false,
        dirty: null,
        mergeState: "included_in_target",
        confidence: "verified_ancestry",
        aheadCount: 0,
      }),
    ).toBe(true);

    expect(canConfirmDiscussionImplementationMerge(baseStatus)).toMatchObject({
      allowed: true,
      blockReason: null,
      sourceRef: "feature/p1-2",
      targetRef: "main",
    });
    expect(
      canConfirmDiscussionImplementationMerge({ ...baseStatus, dirty: true }).blockReason,
    ).toBe("source_dirty");
    expect(
      canConfirmDiscussionImplementationMerge({ ...baseStatus, targetDirty: true }).blockReason,
    ).toBe("target_dirty");
    expect(
      canConfirmDiscussionImplementationMerge(baseStatus, { desiredTargetRef: "release" })
        .blockReason,
    ).toBe("target_not_checked_out");
    expect(
      canConfirmDiscussionImplementationMerge({ ...baseStatus, mergeInProgress: true }).blockReason,
    ).toBe("operation_in_progress");

    expect(canConfirmDiscussionWorktreeCleanup(baseStatus)).toEqual({
      allowed: true,
      blockReason: null,
    });
    expect(
      canConfirmDiscussionWorktreeCleanup(baseStatus, { isThreadActive: true }).blockReason,
    ).toBe("thread_active");
    expect(canConfirmDiscussionWorktreeCleanup({ ...baseStatus, dirty: true }).blockReason).toBe(
      "source_dirty",
    );
    expect(
      canConfirmDiscussionWorktreeCleanup({ ...baseStatus, worktreePresent: false }).blockReason,
    ).toBe("no_worktree");

    const rows = [
      { id: "ahead", active: false },
      { id: "merged-idle", active: false },
      { id: "merged-running", active: true },
      { id: "unknown", active: false },
    ];
    const statusMap = new Map<string, VcsImplementationStatusItem>([
      ["ahead", baseStatus],
      [
        "merged-idle",
        {
          ...baseStatus,
          id: "merged-idle",
          mergeState: "included_in_target",
          confidence: "verified_ancestry",
          aheadCount: 0,
        },
      ],
      [
        "merged-running",
        {
          ...baseStatus,
          id: "merged-running",
          mergeState: "included_in_target",
          confidence: "verified_ancestry",
          aheadCount: 0,
        },
      ],
      [
        "unknown",
        {
          ...baseStatus,
          id: "unknown",
          mergeState: "unknown",
          confidence: "unknown",
          aheadCount: null,
        },
      ],
    ]);
    const partitioned = partitionDiscussionImplementationRows(
      rows,
      (row) => statusMap.get(row.id),
      { isActive: (row) => row.active },
    );
    expect(partitioned.active.map((row) => row.id)).toEqual(["ahead", "merged-running", "unknown"]);
    expect(partitioned.completed.map((row) => row.id)).toEqual(["merged-idle"]);

    expect(
      resolveAutopilotDeliveryCompareBase({
        initialBaseRef: "a".repeat(40),
        deliveryCompareBase: "b".repeat(40),
        deliveryCompareRef: "main",
      }),
    ).toEqual({
      oid: "b".repeat(40),
      refName: "main",
      source: "delivery_compare_base",
      differsFromStart: true,
    });
    expect(
      resolveAutopilotDeliveryCompareBase({
        initialBaseRef: "a".repeat(40),
      }),
    ).toEqual({
      oid: "a".repeat(40),
      refName: null,
      source: "initial_base_fallback",
      differsFromStart: false,
    });
    expect(resolveAutopilotDeliveryCompareBase({})).toEqual({
      oid: null,
      refName: null,
      source: "unknown",
      differsFromStart: false,
    });

    const queryItems = buildDiscussionImplementationStatusQueryItems(
      Array.from({ length: 25 }, (_, index) => ({
        id: index === 1 ? "row-0" : `row-${index}`,
        projectCwd: "/repo",
        worktreePath: `/repo-wt-${index}`,
        branch: `feat/${index}`,
      })),
    );
    expect(queryItems).toHaveLength(20);
    expect(new Set(queryItems.map((item) => item.id)).size).toBe(20);

    // P2-2: 22 completed rows before active row #23 never starve active row #23, and excludeIds
    // drops already-known collapsed rows from subsequent batches.
    const mixedPriorityRows = [
      ...Array.from({ length: 22 }, (_, index) => ({
        id: `completed-${index}`,
        projectCwd: "/repo",
        worktreePath: `/repo-wt-done-${index}`,
        branch: `feat/done-${index}`,
        priority: "completed" as const,
      })),
      {
        id: "active-23",
        projectCwd: "/repo",
        worktreePath: "/repo-wt-active-23",
        branch: "feat/active-23",
        priority: "active" as const,
      },
      {
        id: "active-24",
        projectCwd: "/repo",
        worktreePath: "/repo-wt-active-24",
        branch: "feat/active-24",
        priority: "active" as const,
      },
    ];
    const prioritized = buildDiscussionImplementationStatusQueryItems(mixedPriorityRows, {
      excludeIds: new Set(["completed-0", "completed-1", "completed-2"]),
    });
    expect(prioritized).toHaveLength(20);
    expect(prioritized.slice(0, 2).map((item) => item.id)).toEqual(["active-23", "active-24"]);
    expect(prioritized.some((item) => item.id === "completed-0")).toBe(false);
    expect(prioritized.some((item) => item.id === "completed-3")).toBe(true);

    // P2-A: Chunked status query builder supports >20 active rows in bounded <=20 RPC chunks (max 100).
    const manyActive = Array.from({ length: 45 }, (_, index) => ({
      id: `active-${index}`,
      projectCwd: "/repo",
      worktreePath: `/repo-wt-${index}`,
      branch: `feat/active-${index}`,
      priority: "active" as const,
    }));
    const chunkableItems = buildDiscussionImplementationStatusQueryItems(manyActive, {
      maxItems: DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS,
      excludeIds: new Set(["active-0"]),
    });
    expect(chunkableItems).toHaveLength(44);
    const chunks = chunkDiscussionImplementationStatusQueryItems(chunkableItems);
    expect(chunks.map((chunk) => chunk.length)).toEqual([20, 20, 4]);
    expect(chunks.flat().some((item) => item.id === "active-44")).toBe(true);

    // P1-F: Unreferenced detached HEAD worktree blocks cleanup with dedicated reason.
    expect(
      canConfirmDiscussionWorktreeCleanup({
        ...baseStatus,
        branch: null,
        headDetachedUnreferenced: true,
      }),
    ).toEqual({
      allowed: false,
      blockReason: "detached_unreferenced_head",
    });

    // P1-G: Cleaned-up worktree threads cannot be reviewed against project root, while root
    // workspace threads and active worktree threads stay reviewable.
    const tCleanedExplicit = ThreadId.make("thread:impl:cleaned-explicit");
    const tCleanedLegacy = ThreadId.make("thread:impl:cleaned-legacy");
    const tRoot = ThreadId.make("thread:impl:root");
    const tActiveWt = ThreadId.make("thread:impl:active-wt");
    const baseShell = {
      title: "Impl",
      deletedAt: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      runtime: null,
    } as const;
    const resolvedImpls = resolveDiscussionLinkableImplementations({
      steps: [
        makeStep(discussionImplStep(1), null, {
          threadId: tCleanedExplicit,
          turn: 0,
          workspace: "worktree",
          linkedAt: "2026-06-01T10:00:00.000Z",
        }),
        makeStep(discussionImplStep(2), null, {
          threadId: tCleanedLegacy,
          turn: 0,
          linkedAt: "2026-06-01T10:01:00.000Z",
        }),
        makeStep(discussionImplStep(3), null, {
          threadId: tRoot,
          turn: 0,
          workspace: "root",
          linkedAt: "2026-06-01T10:02:00.000Z",
        }),
        makeStep(discussionImplStep(4), null, {
          threadId: tActiveWt,
          turn: 0,
          workspace: "worktree",
          linkedAt: "2026-06-01T10:03:00.000Z",
        }),
      ],
      threadsById: new Map([
        [
          tCleanedExplicit,
          { ...baseShell, id: tCleanedExplicit, worktreePath: null, branch: "feat/cleaned-1" },
        ],
        [
          tCleanedLegacy,
          { ...baseShell, id: tCleanedLegacy, worktreePath: null, branch: "feat/cleaned-2" },
        ],
        [tRoot, { ...baseShell, id: tRoot, worktreePath: null, branch: null }],
        [tActiveWt, { ...baseShell, id: tActiveWt, worktreePath: "/repo-wt", branch: "feat/live" }],
      ]),
    });
    const byId = new Map(resolvedImpls.implementations.map((item) => [item.link.threadId, item]));
    expect(byId.get(tCleanedExplicit)?.canReview).toBe(false);
    expect(byId.get(tCleanedExplicit)?.canContinue).toBe(false);
    expect(byId.get(tCleanedLegacy)?.canReview).toBe(false);
    expect(byId.get(tCleanedLegacy)?.canContinue).toBe(false);
    expect(byId.get(tRoot)?.canReview).toBe(true);
    expect(byId.get(tRoot)?.canContinue).toBe(true);
    expect(byId.get(tActiveWt)?.canReview).toBe(true);
    expect(byId.get(tActiveWt)?.canContinue).toBe(true);
    expect(resolvedImpls.continueCandidates.map((item) => item.link.threadId)).toEqual([
      tRoot,
      tActiveWt,
    ]);
    // Cleaned-up detached-HEAD thread marked workspace: "worktree" with branch: null is also excluded.
    const tCleanedDetached = ThreadId.make("thread:impl:cleaned-detached");
    const detachedResolved = resolveDiscussionLinkableImplementations({
      steps: [
        makeStep(discussionImplStep(1), null, {
          threadId: tCleanedDetached,
          turn: 0,
          workspace: "worktree",
          linkedAt: "2026-06-01T10:00:00.000Z",
        }),
      ],
      threadsById: new Map([
        [
          tCleanedDetached,
          { ...baseShell, id: tCleanedDetached, worktreePath: null, branch: null },
        ],
      ]),
    });
    expect(detachedResolved.implementations[0]?.canReview).toBe(false);
    expect(detachedResolved.implementations[0]?.canContinue).toBe(false);
    expect(detachedResolved.continueCandidates).toEqual([]);
    expect(detachedResolved.defaultContinueTarget).toBeNull();

    // R4-P2-6: Repo probe failures (targetCheckoutPath: null) must not count as verified checkouts.
    expect(isDiscussionImplementationStatusVerifiedCheckout(null)).toBe(false);
    expect(isDiscussionImplementationStatusVerifiedCheckout(undefined)).toBe(false);
    expect(
      isDiscussionImplementationStatusVerifiedCheckout({
        ...baseStatus,
        confidence: "unknown",
        mergeState: "unknown",
        targetCheckoutPath: null,
        mergeInProgress: false,
      }),
    ).toBe(false);
    expect(
      isDiscussionImplementationStatusVerifiedCheckout({
        ...baseStatus,
        targetCheckoutPath: "   ",
      }),
    ).toBe(false);
    expect(isDiscussionImplementationStatusVerifiedCheckout(baseStatus)).toBe(true);

    // R4-P2-2: Multi-round links propagate workspace: "worktree" across all rounds for the same threadId.
    const tMultiRound = ThreadId.make("thread:impl:multi-round-legacy");
    const multiRoundResolved = resolveDiscussionLinkableImplementations({
      steps: [
        makeStep(discussionImplStep(1), null, {
          threadId: tMultiRound,
          turn: 0,
          linkedAt: "2026-06-01T10:00:00.000Z",
        }),
        makeStep(discussionImplStep(2), null, {
          threadId: tMultiRound,
          turn: 1,
          workspace: "worktree",
          linkedAt: "2026-06-01T10:05:00.000Z",
        }),
      ],
      threadsById: new Map([
        [tMultiRound, { ...baseShell, id: tMultiRound, worktreePath: null, branch: null }],
      ]),
    });
    expect(multiRoundResolved.byTurn.get(0)?.[0]?.link.workspace).toBe("worktree");
    expect(multiRoundResolved.byTurn.get(0)?.[0]?.canReview).toBe(false);
    expect(multiRoundResolved.byTurn.get(0)?.[0]?.canContinue).toBe(false);
    expect(multiRoundResolved.byTurn.get(1)?.[0]?.link.workspace).toBe("worktree");
    expect(multiRoundResolved.byTurn.get(1)?.[0]?.canReview).toBe(false);
    expect(multiRoundResolved.byTurn.get(1)?.[0]?.canContinue).toBe(false);
    expect(multiRoundResolved.continueCandidates).toEqual([]);
  });

  it("supports bounded discussionHistory windows across timeline, outline, branches, members, collapse, and cross-turn quotes", () => {
    const baseInput = discussionInput(
      PROJ_A,
      SHA,
      "Initial round 0 question",
      "chat",
      [codex, agy],
      names,
    )!;
    const allMembers = baseInput.participants;
    const allModels = allMembers.map(({ model }) => ({ model }));
    const chatInput: DiscussionInput = {
      ...baseInput,
      chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
    };
    const turnIndex: DiscussionTurnIndexEntry[] = [
      {
        turn: 0,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Initial round 0 question",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:30.000Z",
        replyCount: 2,
        hasSummary: true,
        summaryStatus: "completed",
        isRunning: false,
        hasEffectiveReview: true,
      },
      {
        turn: 1,
        visibility: "single",
        audience: [0],
        scope: "0",
        automatic: false,
        questionPreview: "Private unloaded check",
        startedAt: "2026-06-01T10:01:00.000Z",
        endedAt: null,
        replyCount: 1,
        hasSummary: false,
        isRunning: true,
      },
      {
        turn: 2,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Public loaded round 2",
        startedAt: "2026-06-01T10:02:00.000Z",
        endedAt: "2026-06-01T10:02:30.000Z",
        replyCount: 2,
        hasSummary: false,
        isRunning: false,
      },
      {
        turn: 3,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Public loaded round 3",
        startedAt: "2026-06-01T10:03:00.000Z",
        endedAt: "2026-06-01T10:03:30.000Z",
        replyCount: 2,
        hasSummary: false,
        isRunning: false,
      },
      {
        turn: 4,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Public loaded round 4",
        startedAt: "2026-06-01T10:04:00.000Z",
        endedAt: "2026-06-01T10:04:30.000Z",
        replyCount: 2,
        hasSummary: false,
        isRunning: false,
      },
    ];
    const history: DiscussionHistoryMeta = {
      totalTurns: 5,
      loadedTurns: [2, 3, 4],
      oldestLoadedTurn: 2,
      hasMoreEarlier: true,
      turnIndex,
      memberLatestThreads: [
        {
          member: 0,
          scope: "public",
          threadId: ThreadId.make("t-0-0"),
          environmentId: ENV_LOCAL,
          turn: 0,
          status: "completed",
          completedPublic: true,
        },
        {
          member: 0,
          scope: "0",
          threadId: ThreadId.make("t-1-0"),
          environmentId: ENV_LOCAL,
          turn: 1,
          status: "completed",
        },
      ],
    };

    // Steps include cross-turn quoted step `reply-0-0-0` (turn 0 is NOT in loadedTurns) plus turns 2..4.
    const quotedStep = makeStep("reply-0-0-0", "t-0-0", "Quoted insight from turn 0");
    const steps: WorkflowStep[] = [
      quotedStep,
      makeStep(discussionMessageStep(2), null, {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Public loaded round 2",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-2-0-0", "t-2-0", "Codex turn 2"),
      makeStep("reply-2-0-1", "t-2-1", "AGY turn 2"),
      makeStep(discussionMessageStep(3), null, {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Public loaded round 3",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-3-0-0", "t-3-0", "Codex turn 3"),
      makeStep("reply-3-0-1", "t-3-1", "AGY turn 3"),
      makeStep(discussionMessageStep(4), null, {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: ["reply-0-0-0"],
        question: "Public loaded round 4",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-4-0-0", "t-4-0", "Codex turn 4"),
      makeStep("reply-4-0-1", "t-4-1", "AGY turn 4"),
    ];

    const timeline = discussionTimeline(chatInput, steps, history);
    // Turn 0 is not in loadedTurns so quotedStep does not spawn a partial turn 0.
    expect(timeline.map((item) => item.turn)).toEqual([2, 3, 4]);

    const detail = {
      run: makeRun("run-hist", { status: "running", title: "Discussion" }),
      input: baseInput,
      steps,
      discussionHistory: history,
    } as unknown as WorkflowRunDetail;
    expect(discussionNextTurn(detail, timeline)).toBe(5);

    // Tightened process collapse default: turn 2 is 2+ rounds behind latest (4) so it collapses even without summary;
    // turn 3 is 1 round behind latest (4) with 2 replies and no summary so it stays expanded.
    const collapsible = discussionCollapsibleProcessState({
      allTimeline: timeline,
      memberCount: allMembers.length,
      steps,
      processOpenOverrides: new Map(),
      latestAllTurn: 4,
      runEnded: false,
      runStatus: "waiting",
    });
    expect(collapsible.collapsibleTurns).toEqual([2, 3, 4]);
    expect(collapsible.expandedTurns).toEqual([3, 4]);

    // Outline includes unloaded turns 0 and 1 from turnIndex alongside loaded turns 2..4.
    const outline = discussionOutlineTurns(timeline, steps, allMembers, history);
    expect(outline.map((item) => [item.turn, item.loaded, item.replyCount])).toEqual([
      [0, false, 2],
      [1, false, 1],
      [2, true, 2],
      [3, true, 2],
      [4, true, 2],
    ]);
    expect(outline[0]?.summary).toEqual({ status: "completed", hasContent: true });

    // Branches, counts, running scopes, title, impl target, and review turns all honor history.
    expect(discussionBranchSummaries(timeline, allMembers.length, history)).toEqual([
      { audience: [0], count: 1 },
    ]);
    expect(discussionPublicTurnCount(timeline, history)).toBe(4);
    expect(discussionIndependentPriorRoundCount(timeline, history)).toBe(4);
    expect([...discussionRunningScopes(timeline, allMembers.length, true, history)]).toEqual(["0"]);
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Private initial title",
        publicTurns: [],
        discussionHistory: {
          turnIndex: [
            {
              ...turnIndex[0]!,
              visibility: "single",
              audience: [0],
              scope: "0",
              questionPreview: "Private initial title",
            },
            {
              turn: 1,
              visibility: "public",
              scope: "public",
              automatic: false,
              questionPreview: "First unloaded public question",
              startedAt: "2026-06-01T10:01:00.000Z",
              endedAt: "2026-06-01T10:01:30.000Z",
              replyCount: 2,
              hasSummary: false,
              isRunning: false,
            },
          ],
        },
      }),
    ).toBe("First unloaded public question");
    expect(
      selectDiscussionImplementationTargetTurn(timeline, steps, allMembers.length, history)?.turn,
    ).toBe(4);
    expect(effectiveDiscussionReviewTurns(steps, history).has(0)).toBe(true);

    // Member summaries & compact targets resolve unloaded private scope thread from memberLatestThreads,
    // while keeping unstarted member 1's private thread null (no fallback to public).
    const privateMembers = discussionActiveMemberSummaries({
      allTimeline: timeline,
      audience: [0],
      participants: allMembers,
      selections: [codex, agy],
      discussionEnvironmentId: ENV_LOCAL,
      runActive: true,
      discussionHistory: history,
    });
    expect(privateMembers[0]?.threadRef?.threadId).toBe(ThreadId.make("t-1-0"));
    expect(privateMembers[0]?.hasScopedThread).toBe(true);
    expect(privateMembers[1]?.threadRef).toBeNull();
    expect(privateMembers[1]?.hasScopedThread).toBe(false);
    expect(
      discussionCompactMemberTarget({
        scopedTimeline: [],
        allTimeline: timeline,
        participants: allMembers,
        selections: [codex, agy],
        discussionEnvironmentId: ENV_LOCAL,
        runActive: true,
        memberIndex: 0,
        audience: [0],
        discussionHistory: history,
      })?.threadRef?.threadId,
    ).toBe(ThreadId.make("t-1-0"));

    // Memory eligibility sees completed public history from memberLatestThreads even when turns were unloaded.
    const memoryEligibility = resolveDiscussionMemberMemoryEligibility(chatInput, [], {
      discussionHistory: history,
    });
    expect(memoryEligibility.get(0)?.eligible).toBe(true);
    expect(memoryEligibility.get(0)?.threadId).toBe(ThreadId.make("t-0-0"));
    expect(memoryEligibility.get(1)?.eligible).toBe(false);

    // Cross-turn quoted/shared step resolves from stepByName even when turn 0 is unloaded.
    const stepByName = new Map(steps.map((step) => [step.name, step]));
    const resolvedSource = discussionResolveReferencedSource(
      "reply-0-0-0",
      new Map(),
      stepByName,
      allMembers,
    );
    expect(resolvedSource).toMatchObject({
      id: "reply-0-0-0",
      turn: 0,
      author: "Codex",
      text: "Quoted insight from turn 0",
    });
    expect(
      discussionResolveReferencedSource("message-0", new Map(), stepByName, allMembers, chatInput),
    ).toMatchObject({
      id: "message-0",
      turn: 0,
      author: null,
      text: "Initial round 0 question",
    });
    expect(discussionResolveReferencedQuote("reply-0-0-0", new Map(), stepByName)).toEqual({
      member: 0,
      step: quotedStep,
    });
  });

  it("handles memberLatestThreads ordering with threadless failures, multi-pass replies, historical memberMemoryThreads, and independent inherited context counts", () => {
    const baseInput = discussionInput(
      PROJ_A,
      SHA,
      "Public root question",
      "chat",
      [codex, agy, claude],
      names,
    )!;
    const allMembers = baseInput.participants;
    const allModels = allMembers.map(({ model }) => ({ model }));
    const chatInput: DiscussionInput = {
      ...baseInput,
      chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
    };

    // P2-3: Out-of-order cross-channel loading + threadless newer failure + multi-pass ordering + completedPublic guard.
    const stepsForMembers: WorkflowStep[] = [
      makeStep(discussionMessageStep(2), null, {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        followUps: 2,
        quotes: [],
        question: "Loaded earlier public round 2",
        models: allModels,
        members: allMembers,
      }),
      makeStep("reply-2-0-0", "t-2-0-pub", "Codex public turn 2 pass 0"),
      makeStep("reply-2-0-1", "t-2-1-pub", "AGY public turn 2 pass 0"),
    ];
    const memberHistory: Pick<DiscussionHistoryMeta, "loadedTurns" | "memberLatestThreads"> = {
      loadedTurns: [2],
      memberLatestThreads: [
        // Member 0: Turn 10 private failure (newer than loaded Turn 2 public reply!)
        {
          member: 0,
          scope: "0",
          threadId: ThreadId.make("t-10-0-priv"),
          environmentId: ENV_LOCAL,
          turn: 10,
          pass: 0,
          status: "failed",
        },
        // Member 0: older completedPublic entry at Turn 2 must NOT overwrite Turn 10 status or thread.
        {
          member: 0,
          scope: "public",
          threadId: ThreadId.make("t-2-0-pub"),
          environmentId: ENV_LOCAL,
          turn: 2,
          pass: 0,
          status: "completed",
          completedPublic: true,
        },
        // Member 1: latest threaded reply at Turn 5 completed, plus newer threadless Turn 10 failure!
        {
          member: 1,
          scope: "public",
          threadId: ThreadId.make("t-5-1-pub"),
          environmentId: ENV_LOCAL,
          turn: 5,
          pass: 0,
          status: "completed",
          latestStatus: "failed",
          latestStatusTurn: 10,
          latestStatusPass: 0,
        },
        // Member 1: same-turn higher pass in public (pass 1 running beats pass 0).
        {
          member: 2,
          scope: "public",
          threadId: ThreadId.make("t-6-2-p0"),
          environmentId: ENV_LOCAL,
          turn: 6,
          pass: 0,
          status: "completed",
          completedPublic: true,
        },
        {
          member: 2,
          scope: "public",
          threadId: ThreadId.make("t-6-2-p1"),
          environmentId: ENV_LOCAL,
          turn: 6,
          pass: 1,
          status: "failed",
        },
      ],
    };

    const memberTimeline = discussionTimeline(chatInput, stepsForMembers, memberHistory);
    const activePublic = discussionActiveMemberSummaries({
      allTimeline: memberTimeline,
      audience: null,
      participants: allMembers,
      selections: [codex, agy, claude],
      discussionEnvironmentId: ENV_LOCAL,
      runActive: true,
      discussionHistory: memberHistory,
    });
    // Member 0 keeps Turn 10 failed status (not overwritten by loaded Turn 2) and public threadRef from Turn 2.
    expect(activePublic[0]?.status).toBe("failed");
    expect(activePublic[0]?.threadRef?.threadId).toBe(ThreadId.make("t-2-0-pub"));
    // Member 1 preserves Turn 5 threadRef AND Turn 10 threadless failed status.
    expect(activePublic[1]?.status).toBe("failed");
    expect(activePublic[1]?.threadRef?.threadId).toBe(ThreadId.make("t-5-1-pub"));
    // Member 2 picks Turn 6 pass 1 over pass 0 (and completedPublic pass 0 never overwrites pass 1).
    expect(activePublic[2]?.status).toBe("failed");
    expect(activePublic[2]?.threadRef?.threadId).toBe(ThreadId.make("t-6-2-p1"));

    // P2-4: Historical 21-turn repro (member 0 replied Turn 2 & Turn 18, throughTurn = 12 -> eligible from Turn 2;
    // member 1 has no public reply; member 2 has only private reply; removed member index 3 ignored cleanly).
    const eligibility = resolveDiscussionMemberMemoryEligibility(chatInput, [], {
      throughTurn: 12,
      discussionHistory: {
        memberLatestThreads: [
          {
            member: 0,
            scope: "public",
            threadId: ThreadId.make("t-18-0"),
            environmentId: ENV_LOCAL,
            turn: 18,
            pass: 0,
            status: "completed",
            completedPublic: true,
          },
          {
            member: 2,
            scope: "2",
            threadId: ThreadId.make("t-4-2-priv"),
            environmentId: ENV_LOCAL,
            turn: 4,
            pass: 0,
            status: "completed",
          },
        ],
        memberMemoryThreads: [
          {
            member: 0,
            scope: "public",
            threadId: ThreadId.make("t-2-0"),
            environmentId: ENV_LOCAL,
            turn: 2,
            pass: 1,
            status: "completed",
            completedPublic: true,
          },
          {
            member: 3,
            scope: "public",
            threadId: ThreadId.make("t-2-3-removed"),
            environmentId: ENV_LOCAL,
            turn: 2,
            pass: 0,
            status: "completed",
            completedPublic: true,
          },
        ],
      },
    });
    expect(eligibility.get(0)).toMatchObject({
      eligible: true,
      latestPublicTurn: 2,
      latestPublicPass: 1,
      threadId: ThreadId.make("t-2-0"),
    });
    expect(eligibility.get(1)?.eligible).toBe(false);
    expect(eligibility.get(2)?.eligible).toBe(false);
    expect(eligibility.get(3)).toBeUndefined();

    // P2-7: Independent turn where A(0) replied, B(1) passed ([[PASS]]), C(2) failed ->
    // A count is 1, B & C count are 0 across unloaded, loaded, and group states, including 0-public-turn rooms!
    const indepSteps: WorkflowStep[] = [
      makeStep("reply-0-0-0", "t-indep-0", "A valid answer"),
      makeStep("reply-0-0-1", "t-indep-1", DISCUSSION_PASS),
      makeStep("reply-0-0-2", null, null, { status: "failed" }),
    ];
    const indepInput: DiscussionInput = {
      ...baseInput,
      chat: { visibility: "independent", recipients: [0, 1, 2], automatic: false, quotes: [] },
    };
    const indepHistoryUnloaded: Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex"> = {
      loadedTurns: [],
      turnIndex: [
        {
          turn: 0,
          visibility: "independent",
          scope: "public",
          automatic: false,
          questionPreview: "Independent check",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:00:30.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
          independentReplyMembers: [0],
        },
      ],
    };
    const unloadedTimeline = discussionTimeline(indepInput, [], indepHistoryUnloaded);
    const loadedHistory: Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex"> = {
      ...indepHistoryUnloaded,
      loadedTurns: [0],
    };
    const loadedTimeline = discussionTimeline(indepInput, indepSteps, loadedHistory);

    // Unloaded state (0 public turns, 1 unloaded independent turn for member 0 only)
    expect(discussionInheritedContextCounts(unloadedTimeline, [0], indepHistoryUnloaded)).toEqual({
      total: 1,
      publicCount: 0,
      independentCount: 1,
      unloadedTotal: 1,
      unloadedPublicCount: 0,
      unloadedIndependentCount: 1,
    });
    expect(discussionInheritedContextCount(unloadedTimeline, indepHistoryUnloaded, [1])).toBe(0);
    expect(discussionInheritedContextCount(unloadedTimeline, indepHistoryUnloaded, [2])).toBe(0);
    // Group chat never inherits independent turns.
    expect(discussionInheritedContextCount(unloadedTimeline, indepHistoryUnloaded, [0, 1])).toBe(0);

    // Loaded state matches unloaded counts identically (and unloadedTotal drops to 0).
    expect(discussionInheritedContextCounts(loadedTimeline, [0], loadedHistory)).toEqual({
      total: 1,
      publicCount: 0,
      independentCount: 1,
      unloadedTotal: 0,
      unloadedPublicCount: 0,
      unloadedIndependentCount: 0,
    });
    expect(discussionInheritedContextCount(loadedTimeline, loadedHistory, [1])).toBe(0);
    expect(discussionInheritedContextCount(loadedTimeline, loadedHistory, [2])).toBe(0);
    expect(discussionInheritedContextCount(loadedTimeline, loadedHistory, [0, 1])).toBe(0);
  });
});
