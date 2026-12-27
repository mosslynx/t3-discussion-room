import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DISCUSSION_WORKFLOW,
  DiscussionStartInput,
  discussionMemberStep,
  discussionProjectTag,
  discussionReviewStep,
  discussionSummaryStep,
  resolveDiscussionRoster,
  type DiscussionMessage,
  type DiscussionReviewSnapshot,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { appendMissingStageVerdictBlockers } from "@t3tools/client-runtime/discussion";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  DISCUSSION_NEW_PARAM,
  DISCUSSION_THREAD_SOURCE_PARAM,
  MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
  appendDiscussionDraftQuotes,
  clampDiscussionFollowUps,
  collectDiscussionPublicTurns,
  collectLatestReviewedTurnByThreadId,
  collectSidebarDiscussions,
  createDiscussionDraftQuote,
  describeDiscussionReviewSnapshot,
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
  discussionMessageAudience,
  discussionOutlineTurns,
  discussionProcessCollapseDefault,
  discussionQueuedCancelDraftRestore,
  discussionQueuedSummary,
  discussionQuotePreview,
  discussionReplyChainPreview,
  discussionRunProjectId,
  discussionSearchParamValue,
  discussionSendActionMode,
  parseDiscussionFollowUpsInput,
  resolveContinueDiscussionFollowUps,
  discussionSummaryMarkdown,
  discussionTimeline,
  discussionTurnItems,
  discussionTurnSummary,
  discussionVisibleTurnFromRects,
  discussionStreamText,
  discussionSources,
  discussionUnsupportedSlashCommand,
  formatDiscussionImplementationInitialBrief,
  formatDiscussionQueuedScope,
  formatDiscussionQuotedSourceQuestion,
  formatDiscussionQuotedSourcesQuestion,
  formatDiscussionReplyToQuestion,
  groupSidebarProjectEntries,
  interleaveSidebarEntries,
  isDiscussionRoomDetailValidForThread,
  isTypingLeadingDiscussionMention,
  mergeSidebarSearchResults,
  nextCustomFollowUpsDraft,
  nextDiscussionMemberName,
  parseDiscussionSearchParam,
  removeDiscussionDraftQuote,
  resolveDiscussionBaseRefCwd,
  resolveDiscussionCompareLayout,
  resolveDiscussionImplementationInheritanceMode,
  resolveDiscussionImplementationInheritedFrom,
  resolveDiscussionPublicTitle,
  resolveDiscussionSummaryAttribution,
  resolveNextDiscussionButtonRunId,
  resolvePendingDiscussionShares,
  searchSidebarDiscussions,
  selectDiscussionImplementationTargetTurn,
  selectDiscussionRoomSearchParam,
  selectDiscussionSearchParam,
  selectDiscussionSourceSearchParam,
  setDiscussionProcessOverrides,
  shareSelection,
  shouldShowDiscussionScrollToBottom,
  sidebarDiscussionKey,
  discussionRounds,
  toggleDiscussionModel,
  truncateDiscussionSummaryForBrief,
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
  validateChatThreadDiscussionSearch,
} from "./discussion.logic";
import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";
import { markdownPlainText } from "./timelineMinimapItems";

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

    const parityCases = [
      "```sh\necho hi\n> file\n```",
      "~~~sh\n```\n> file\n~~~",
      "> ```sh\n> echo hi\n> > file\n> ```",
      "> ```sh\n> > file\n**outside**",
      "- ```sh\n  > file\n  ```",
      "1. Run:\n    ```sh\n    > file\n    ```",
      "Example:\n\n    > file\n    **literal** &amp; #",
      "````md\n```\n> file\n````",
      "Track issue #",
      "Compare C# and F# #",
      "####### not heading ##",
      "#hashtag #",
      "## Heading ##   ",
      "### Heading###",
      "## Heading \\#",
      "### ###",
      "## - Not a list",
      "Title\n===",
      "===",
      "Done.\n\n> [!warning]\n> The cache is cold.\n\n> [!TIP] Keep this.",
      "> First\n>\n> [!NOTE]\n> Second",
      "A &amp; B &lt;T&gt; &quot;q&quot; &#39;ok&#x27; foo&nbsp;bar &mdash; \\&amp; `&amp;` &amp;amp; &unknown; &#x1F680;",
      "[&amp;amp;](https://example.com)",
      "Press <kbd><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd>, then <b>`vp test`.</b>",
      "<mark>**Note**: run</mark> <u>`vp test`.</u> <small>See *docs*.</small>",
      "<details>\n<summary>Test output (<code>vp test</code>)</summary>\n\nAll 12 tests passed.\n\n</details>",
      "<dl><dt><code>--force</code>:</dt><dd><p>Skips &amp; runs.</p><p>Two.</p></dd></dl>",
      '<img src="a.png" alt="A &amp; B">',
      "Before <!-- hidden --> After",
      "Before\n\n<!--\nmulti-line\n\ncomment\n-->\n\nAfter",
      "Map<string, number> and a < b && c > d",
      "See <t3-thread://v1/thread-1> and https://app.t3.codes/threads/env-1/thread-1. and [Design](t3-thread://v1/thread-1)",
      "Link [t3-thread://v1/thread-1](t3-thread://v1/thread-1) and [**t3-thread://v2/env-1/thread-1**](https://example.com) and [`t3-thread://v1/thread-1`](t3-thread://v1/thread-1)",
      "![t3-thread://v1/thread-1](img.png)",
      '<a href="t3-thread://v1/thread-1">t3-thread://v1/thread-1</a>',
      "看 https://app.t3.codes/threads/env-1/thread-1。",
      "https://app.t3.codes/threads/env-1/thread-1?tab=diff",
      'See :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} and :codex-followup[**run** `vp test`]{prompt="Run the tests"}.\n\n::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/hello" display_name="Hello World" artifact_kind="document"}',
      ':codex-followup[check :codex-file-citation{path="/repo/src/app.ts"}]{prompt="check"}',
      ':codex-file-citation{path="sandbox:C:\\Users\\test\\report.md" line_range_start="7"}',
      '[outer :codex-file-citation{path="/a.ts"}](https://example.com)',
      'In `:codex-file-citation{path="/a.ts"}` and `<t3-thread://v1/thread-1>`',
      "Body[^1].\n\n[^1]: Footnote body",
      "See [Docs][d].\n\n[d]: https://example.com",
      "arr[i][j]",
      "1. First\n2. Second\n3. Third",
      "In the year\n1986. Great season.",
      "Open C:\\me\\.t3\\shot.png and \\*literal\\*",
      "Line 1\\\nLine 2",
      "[x] not a list\n\n- [x] done\n- [ ] todo",
      // Nested & complex emphasis (including inside Codex follow-up directives and CJK)
      "**outer *inner***",
      "*outer **inner***",
      "***both***",
      "***inner** outer*",
      "***inner* outer**",
      "__outer _inner___",
      "_outer __inner___",
      "___inner__ outer_",
      "___inner_ outer__",
      "**a *b* c** and __d _e_ f__",
      "**bold ~~strike~~ bold** and ~~strike **bold** strike~~",
      "~~**outer *inner***~~",
      "~not strike~ and ~~~not strike~~~ and ~~strike~~",
      "a * b * c and a ** b ** c",
      "foo_bar_baz and _foo_bar_ and __foo_bar__",
      "src/**/*.ts and **/*.tsx and a*b*c",
      "**a \\*b\\* c**",
      "**a _b** c_",
      "中文**“引号”**测试和**SQLite**（~~旧方案~~）",
      "中文**外 *内***文本",
      ':codex-followup[**outer *inner***]{prompt="Run"}',
      ':codex-followup[*outer **inner*** and ~~old~~]{prompt="Run"}',
      "[**outer *inner***](https://example.com)",
      "[![alt **text**](img.png)](https://example.com)",
      // Multiline reference-style link definitions
      "[docs][ref]\n\n[ref]:\n  https://example.com",
      '[docs][ref]\n\n[ref]:\n  https://example.com\n  "Title"',
      '[docs][ref]\n\n[ref]: https://example.com\n  "Multi-line\n  title"',
      '[docs][ref]\n\n[ref]: https://example.com\n  "Not title" trailing text',
      "[docs][ref]\n\n[ref]:<https://example.com/a b>",
      "[docs][ref]\n\n[ref]:\n\nhttps://example.com",
      "[ref][] and [ref]\n\n[ref]:\n  https://example.com/foo_(bar)",
      "[**bold** *ref*][r]\n\n[r]:\n  https://example.com",
      "> [quoted][r]\n>\n> [r]:\n>   https://example.com",
      "[a][one] and [b][two]\n\n[one]:\n  https://one.test\n[two]:\n  https://two.test",
      "[multi\nline]\n\n[multi\nline]: https://example.com",
      "![alt text][img]\n\n[img]:\n  https://example.com/a.png",
      // GFM tables (overflow, underflow, pipes, inline formatting)
      "| a | b |\n| - | - |\n| 1 | 2 | 3 |",
      "a | b\n- | -\n1 | 2 | 3",
      "| a | b |\n| - | - |\n| 1 | 2 | 3 | 4 |\n| | x | overflow |",
      "| a | b | c |\n| :--- | :---: | ---: |\n| 1 |",
      "| a | b |\n| - | - |\n| **outer *inner*** | `x\\|y` | dropped |",
      "| a |\n| - |\n| 1 | 2 |",
      "| a | b |\n| - | - |\n| 1 | 2 | 3 |\n\nAfter **table**",
      "| a | b |\n| - | - |\njust one cell",
      // Bare autolinks containing emphasis/strikethrough/entities/parens/CJK
      "https://example.test/a*b*c",
      "https://example.test/a_b_c and https://example.test/_a_",
      "https://example.test/a~~b~~c",
      "www.example.test/a*b*c and www.example.test/_x_",
      "**https://example.test/a*b*c**",
      "*https://example.test/a_b_c*",
      "(https://example.test/foo_(bar)*baz*)",
      "See https://example.test/a*b*c.",
      "看 https://example.test/a*b*c。继续",
      "https://example.test/?a=1&amp;b=2",
      "https://example.test/a*b*c&amp;",
      "Contact foo_bar_baz@example.test or a_b@sub.example.test.",
      "<https://example.test/a*b*c> and <a_b_c@example.test>",
      "http://localhost:3000/a*b*c",
      // <pre> and HTML blocks containing fences, emphasis, entities, tags
      "<pre>\n```\nfoo\n```\n</pre>",
      "<pre>\n~~~\nbar\n~~~\n</pre>",
      "<pre><code>\n```\nfoo\n```\n</code></pre>",
      "<pre>\n**not bold** &amp; `not code`\n</pre>\n\n**bold**",
      "<pre>inline *star*</pre> *same line*\n*next line*",
      "> <pre>\n> ```\n> foo\n> ```\n> </pre>",
      "<div>\n```\nfoo\n```\n</div>",
      "<div>\n**not bold**\n</div>\n\n**bold**",
      "<table><tr><td>**literal**</td><td>&amp;</td></tr></table>",
      "<pre>\n# not heading\n- not list\n> not quote\n</pre>",
      "<textarea>\n```\nfoo\n```\n</textarea>",
      "<script>\nconst a = '**b**';\n</script>",
      "<style>\n.x { color: red; }\n</style>",
      "Inline <script>alert(1)</script> and <iframe>x</iframe>",
      "``a ` b`` and `code with **stars**`",
      "\\`not code\\` with *italic*",
      "- Item 1\n  - Nested **outer *inner***\n  - [nested][r]\n\n[r]:\n  https://example.com",
      "> | h1 | h2 |\n> | - | - |\n> | v1 | v2 | v3 |",
      "***deep **emphasis** inside *triple****",
      "[link **outer *inner***](https://example.test/a*b*c)",
      "Check https://example.test/a*b*c and **outer *inner*** together",
      "Path /tmp/a_b/c_d.ts and C:\\Users\\foo_bar\\a*b.txt",
      "Setext **outer *inner***\n---",
      "---\n\n***\n\n___",
      "![alt](a.png) and ![](b.png) end",
      "See [ref][MISSING] and [ok][OK]\n\n[ok]:\n  <https://example.com>",
      // Adversarial differential cases
      "https://example.test/a*b*c*",
      "*italic https://example.test/a*b* end*",
      "www.example.test/a_b_c_",
      "https://example.test/foo(bar) and (https://example.test/foo(bar))",
      "https://example.test/foo\\*bar",
      "foo_bar@example.test and foo_bar@example_bad.test",
      "https://a_b.c_d.example.test/a*b*c and https://bad_domain.test/a*b*c",
      "**bold _italic `code`_** and **bold [link *inner*](https://example.com)**",
      "****quad**** and ***a** **b*** and _a __b__ c_",
      "a*b*c and a**b**c and a_b_c and a__b__c",
      "foo**bar**baz and foo__bar__baz",
      ':codex-followup[**a *b***]{prompt="1"} and :codex-followup[__c _d___]{prompt="2"}',
      '| :codex-followup[**outer *inner***]{prompt="go"} | b |\n| - | - |\n| 1 | 2 | 3 |',
      "[docs][ref]\n\n[ref]:\n  https://example.com\n  'Single title'",
      "[docs][ref]\n\n[ref]:\n  https://example.com\n  (Paren title)",
      "[docs][My   Ref]\n\n[my ref]:\n    https://example.com",
      "[docs][ref]\n\n[ref]:\n  https://one.test\n[ref]:\n  https://two.test",
      "[ref]:\n  https://example.com\n\n[docs][ref]",
      "| [docs][ref] | b |\n| - | - |\n| 1 | 2 |\n\n[ref]:\n  https://example.com",
      '<pre class="code">\n```\nfoo\n```\n</pre>',
      "<PRE>\n```\nfoo\n```\n</PRE>",
      "<pre>\nline1\n\nline2\n```\nfoo\n```\n</pre>",
      "Before\n<pre>\n```\nfoo\n```\n</pre>\n**after**",
      "<pre>\n```\nfoo\n```",
      "<pre>\n<t3-thread://v1/thread-1>\n</pre>",
      '<pre>\n:codex-followup[**outer *inner***]{prompt="go"}\n</pre>',
      "| a\\|b | c |\n| - | - |\n| 1\\|x | 2 | 3 |",
      "| a | b |\n| - | - |\n| 1 | 2 | 3 |\n<pre>\n```\nfoo\n```\n</pre>",
      "| a | b |\n| - | - |\n| 1 | 2 | 3 |\n## Heading",
      "![https://app.t3.codes/threads/env-1/thread-1](img.png)",
      "![<t3-thread://v1/thread-1>](img.png)",
      // Astra Round 3 exact repros & HTML tree separation
      "<pre><b>foo</b><i>bar</i></pre>",
      "<https://example.test/a&amp;b>",
      "[https://example.test/_x_](https://other.test)",
      "<pre>foo<b>bar</b>baz</pre>",
      "<pre><span>foo</span><span>bar</span></pre>",
      "<pre><code><b>foo</b><i>bar</i></code></pre>",
      "<pre><code>foo</code><code>bar</code></pre>",
      "<pre>\n<b>foo</b><i>bar</i>\n</pre>",
      "<pre><b>foo</b><i>bar</i></pre> **after**",
      "<pre><b>foo</b><i>bar</i></pre>\n**after**",
      "text <pre><b>foo</b><i>bar</i></pre> more",
      "a<pre><b>foo</b><i>bar</i></pre>b",
      "a<b>x<pre><i>b</i><u>c</u></pre>y</b>z",
      "<div><b>foo</b><i>bar</i></div>",
      "<div>foo<span>bar</span>baz</div>",
      "a<div><b>foo</b><i>bar</i></div>b",
      "<span><b>foo</b><i>bar</i></span>",
      "a<span><b>foo</b><i>bar</i></span>b",
      "<code><b>foo</b><i>bar</i></code>",
      "a<code><b>foo</b><i>bar</i></code>b",
      "<span>foo<div>bar</div>baz</span>",
      "<b>foo<div>a<span>b</span>c</div>bar</b>",
      "<section><b>foo</b><i>bar</i></section>",
      "<article><b>foo</b><i>bar</i></article>",
      "<aside><b>foo</b><i>bar</i></aside>",
      "<header><b>foo</b><i>bar</i></header>",
      "<footer><b>foo</b><i>bar</i></footer>",
      "<nav><b>foo</b><i>bar</i></nav>",
      "<main><b>foo</b><i>bar</i></main>",
      "<button><b>foo</b><i>bar</i></button>",
      "<label><b>foo</b><i>bar</i></label>",
      "<details><b>foo</b><i>bar</i></details>",
      "<details><summary><b>foo</b><i>bar</i></summary><b>a</b><i>b</i></details>",
      "<blockquote><b>foo</b><i>bar</i></blockquote>",
      "<blockquote><p><b>foo</b><i>bar</i></p></blockquote>",
      "<table><tr><th><b>a</b><i>b</i></th><td><b>c</b><i>d</i></td></tr></table>",
      "<ul><li><b>a</b><i>b</i></li><li><b>c</b><i>d</i></li></ul>",
      '<figure><img alt="fig"><figcaption><b>cap</b><i>tion</i></figcaption></figure>',
      "foo<custom><b>a</b><i>b</i></custom>bar",
      '<pre><img alt="one"><img alt="two"></pre>',
      '<div><img alt="one"><img alt="two"></div>',
      '<span><img alt="one"><img alt="two"></span>',
      '<p><img alt="one"><img alt="two"></p>',
      "<pre>a<hr>b</pre>",
      "<div>a<wbr>b</div>",
      "<span>a<wbr>b</span>",
      "<pre>a<!-- c -->b</pre>",
      "<div>a<!-- c -->b</div>",
      "<!-- c --><b>foo</b><i>bar</i>",
      "<!DOCTYPE html>\n**bold**",
      '<?xml version="1.0"?>\n**bold**',
      "<![CDATA[**bold**]]>",
      "<span>\n**bold**\n</span>\n\n**after**",
      '<code class="x">\n<b>foo</b><i>bar</i>\n</code>',
      '<a href="x"><b>foo</b><i>bar</i></a>',
      '<a href="t3-thread://v1/thread-1"><b>t3-thread://v1/thread-1</b></a>',
      '<a href="t3-thread://v1/thread-1"><span>t3-thread://v1/</span><span>thread-1</span></a>',
      '<a href="t3-thread://v1/thread-1"> t3-thread://v1/thread-1 </a>',
      '<pre><a href="t3-thread://v1/thread-1"><b>t3-thread://v1/thread-1</b></a></pre>',
      '<pre><a href="x">foo</a><a href="y">bar</a></pre>',
      "<a>unclosed",
      "<a>closed</a>",
      '<a href="x">unclosed',
      "<td>a</td><td>b</td>",
      "a</br>b",
      "a<br/>b",
      "a</p>b",
      "<div/><b>foo</b><i>bar</i>",
      "<pre/>**bold**",
      "<script><b>a</b><i>b</i></script>",
      "Inline <textarea><b>a</b><i>b</i></textarea> end",
      'Inline <script src="https://example.test/_x_">alert(1)</script>',
      "> <pre><b>foo</b><i>bar</i></pre>",
      "- <pre><b>foo</b><i>bar</i></pre>",
      "| <pre><b>foo</b><i>bar</i></pre> | b |\n| - | - |\n| 1 | 2 |",
      "foo<span>_bar_</span>baz",
      "foo_<b>bar</b>_baz",
      "a<b>*b*</b>c",
      "a*<b>b</b>*c",
      // Angle-bracket autolinks with entities, escapes, emails, thread links
      "<https://example.test/a&lt;b&gt;c>",
      "<https://example.test/a&#38;b&#x26;c>",
      "<https://example.test/a&quot;b&apos;c>",
      "<https://example.test/a&nbsp;b>",
      "<https://example.test/a&copy;b&mdash;c>",
      "<https://example.test/a&#x1F680;b>",
      "<https://example.test/a&#0;b>",
      "<https://example.test/a&amp;amp;b>",
      "<https://example.test/a&unknown;b>",
      "<https://example.test/a&b>",
      "<https://example.test/a\\*b\\_c>",
      "<mailto:user+a&amp;b@example.test>",
      "<ftp://example.test/a&amp;b>",
      "<a&b@example.test>",
      "<a&amp;b@example.test>",
      "<user+tag@example.test>",
      "<user*a*b@example.test>",
      "<t3-thread://v1/thread&amp;1>",
      "<https://app.t3.codes/threads/env-1/thread-1?a=1&amp;b=2>",
      "\\<https://example.test/a&amp;b>",
      "\\<a@example.test>",
      "[<https://example.test/a&amp;b>](https://other.test)",
      "[<https://example.test/_x_>](https://other.test)",
      "[<t3-thread://v1/thread-1>](https://other.test)",
      "![<https://example.test/a&amp;b>](img.png)",
      "![<https://example.test/_x_>](img.png)",
      "| <https://example.test/a&amp;b> | [https://example.test/_x_](https://other.test) |\n| - | - |\n| 1 | 2 |",
      "# <https://example.test/a&amp;b>",
      "> <https://example.test/a&amp;b>",
      "- <https://example.test/a&amp;b>",
      // URL-shaped link labels, nested links/images, entities in destinations/titles, image alt HTML
      "[https://example.test/*x*](https://other.test)",
      "[https://example.test/**x**](https://other.test)",
      "[https://example.test/~~x~~](https://other.test)",
      "[https://example.test/a*b*c](https://other.test)",
      "[https://example.test/`_x_`](https://other.test)",
      "[https://example.test/a&amp;b](https://other.test)",
      "[www.example.test/_x_](https://other.test)",
      "[foo https://example.test/_x_](https://other.test)",
      "[_user_@example.test](https://other.test)",
      "[user_x_@example.test](https://other.test)",
      "[https://example.test/_x_][r]\n\n[r]: https://other.test",
      "[https://example.test/*x*][r]\n\n[r]: https://other.test",
      "[https://example.test/_x_][]\n\n[https://example.test/_x_]: https://other.test",
      "[https://example.test/_x_]\n\n[https://example.test/_x_]: https://other.test",
      "![https://example.test/_x_](img.png)",
      "![https://example.test/*x*](img.png)",
      "![https://example.test/a*b*c](img.png)",
      "![https://example.test/a&amp;b](img.png)",
      "![https://example.test/_x_][r]\n\n[r]: https://other.test/a.png",
      "[![https://example.test/_x_](img.png)](https://other.test)",
      "[![t3-thread://v1/thread-1](img.png)](https://other.test)",
      "[[https://example.test/_x_](https://a.test)](https://b.test)",
      "[a [b](https://x.test) c](https://y.test)",
      "[a [b][r] c](https://y.test)\n\n[r]: https://x.test",
      "[a [b][r] c][r]\n\n[r]: https://x.test",
      "[a [b] c](https://other.test)",
      "[a ![b](x.png) c](https://other.test)",
      "![a [b](https://x.test) c](img.png)",
      "![a ![b](x.png) c](img.png)",
      "![a<b>b</b>c](img.png)",
      "![a<br>b](img.png)",
      "![a <!-- c --> b](img.png)",
      '![a <img alt="]"> b](img.png)',
      '[a <img alt="]"> b](https://other.test)',
      "[a <https://example.test/a]b>](https://other.test)",
      "[`a]b`](https://example.test)",
      "[`a]b`][r]\n\n[r]: https://example.test",
      "[label][undef]\n\n[label]: https://example.test",
      '[foo](https://example.test/a&amp;b "title &amp; *em*")',
      "[foo](<https://example.test/a &amp; b> 'title &amp; *em*')",
      "[foo](https://example.test/a&amp;b (title &amp; *em*))",
      "[foo](<>)",
      "[](https://example.test)",
      "[ t3-thread://v1/thread-1 ](https://other.test)",
      "[https://app.t3.codes/threads/env-1/thread-1](https://other.test)",
      "[https://app.t3.codes/threads/env-1/_thread-1_](https://other.test)",
      "a*`code`*b and a_`code`_b and *`code`*",
      "a*[x](y)*b and a_[x](y)_b",
      // Bare autolinks adjacent to punctuation, brackets, emphasis, entities
      "https://example.test/_x_ and _y_",
      "https://example.test/a_b_c_ and _y_",
      "https://example.test/a~~b~~ and ~~y~~",
      "_https://example.test/_x__ and _y_",
      "__https://example.test/_x___",
      "_italic https://example.test/_x_ end_",
      "~~strike https://example.test/a~~b~~ end~~",
      "_foo https://example.test/a_ and https://example.test/b_ and _c_",
      "_https://example.test/a_b_.",
      "_https://example.test/a_b._",
      "https://example.test/a_b_.",
      "https://example.test/a*b*.",
      "https://example.test/a;",
      "https://example.test/a;&amp;",
      "https://example.test/a&amp;.",
      "https://example.test/a&#38;",
      "https://app.t3.codes/threads/env-1/thread-1;",
      "(https://app.t3.codes/threads/env-1/thread-1).",
      "_https://app.t3.codes/threads/env-1/thread-1_",
      "~~https://app.t3.codes/threads/env-1/thread-1~~",
      "[https://example.test/_x_]",
      "[foo https://example.test/_x_ and text",
      "[foo] https://example.test/_x_",
      "\\[https://example.test/_x_",
      "[https://app.t3.codes/threads/env-1/thread-1]",
      "0https://example.test/a*b*c",
      "看www.example.test/_x_。",
      "<b>www.example.test/_x_</b>",
      "<b>https://example.test/_x_</b>",
      "<b>foo@example.test</b>",
      "foo*a@example.test*bar",
      "_a_b@example.test_",
      "(_a_@example.test)",
      "[foo@example.test]",
      "foo@example.test;",
      // Additional stress cases: multi-line HTML blocks, implicit closing, complex links/refs/directives
      "<div>\n\n<b>a</b><i>b</i>\n\n</div>",
      "<div>\n<b>a</b><i>b</i>\n\n<b>c</b><i>d</i>\n</div>",
      "<pre>\n<b>a</b><i>b</i>\n\n<b>c</b><i>d</i>\n</pre>",
      "<table>\n<tr><td><b>a</b><i>b</i></td><td>c</td></tr>\n</table>",
      "<details>\n<summary><b>a</b><i>b</i></summary>\n\n**bold** <b>c</b><i>d</i>\n\n</details>",
      "<p><b>a</b><i>b</i></p>\n<p><b>c</b><i>d</i></p>",
      "<pre>a</pre><pre>b</pre>",
      "<pre>a</pre><b>b</b><i>c</i>",
      "<pre>a</pre>\n<b>b</b><i>c</i>",
      "<span>\n<b>a</b><i>b</i>\n</span>",
      "<section>\n<b>a</b><i>b</i>\n</section>",
      "<custom>\n<b>a</b><i>b</i>\n</custom>",
      "Before\n<span>\n**bold**\n</span>",
      "Before\n<div>\n**bold**\n</div>",
      "Before\n<!-- comment -->\n**bold**",
      "Before\n<!-- multi\nline -->\n**bold**",
      '<img src="a.png"alt="A &amp; B">',
      '<img alt="a" alt="b">',
      '<a href="x" title="<https://b.test>">foo</a>',
      '<a href="https://example.test/_x_">foo</a>',
      '<span title="a*b*c">x</span>',
      '<a href="t3-thread://v1/thread-1">**t3-thread://v1/thread-1**</a>',
      '<a href="x">a<a href="y">b</a></a>',
      '<a>a<a href="y">b</a></a>',
      "<p>a<div>b</div>c</p>",
      "<h1>a<h2>b</h1>",
      "<ul><li>a<li>b</ul>",
      "<dl><dt>a<dd>b<dt>c<dd>d</dl>",
      "<table><tr><td><b>a</b><i>b</i><td><b>c</b><i>d</i><tr><td>e</table>",
      "<ruby>漢<rt>かん<rp>(<rt>じ</ruby>",
      "Inline <TITLE>a &amp; b</TITLE> and <IFRAME><b>x</b><i>y</i></IFRAME>",
      "<plaintext><b>a</b><i>b</i>",
      "<xmp><b>a</b><i>b</i></xmp>",
      "[https://example.test/_a_ and https://example.test/_b_](https://other.test)",
      "[foo](https://example.test/a(b(c))d)",
      "[foo](https://example.test/a\\)b)",
      "[foo](<https://example.test/a)b>)",
      '[foo](https://example.test "a \\"quoted\\" title")',
      "[foo](https://example.test 'a \\'quoted\\' title')",
      "[foo](https://example.test (a \\(paren\\) title))",
      '[foo](https://example.test "multi\nline title")',
      '[a &amp; *b*](https://example.test "t &amp; *b*")',
      "[`code`]\n\n[`code`]: https://example.test",
      "[`code`][]\n\n[`code`]: https://example.test",
      "[a ![b][r] c](https://other.test)\n\n[r]: https://x.test/a.png",
      "![a [b][r] c](img.png)\n\n[r]: https://x.test",
      "![a ![b][r] c](img.png)\n\n[r]: https://x.test/a.png",
      "[a &amp; b][a &amp; b]\n\n[a &amp; b]: https://example.test",
      "[a][foo   bar]\n\n[FOO\nBAR]: https://example.test",
      "\\\\![alt](img.png)",
      "\\![alt](img.png)",
      "\\\\[foo](https://example.test)",
      "\\[foo](https://example.test)",
      "[foo\\\\](https://example.test)",
      "[foo\\]](https://example.test)",
      "[foo <https://example.test/_x_> bar](https://other.test)",
      "[<https://example.test/a&amp;b> and _x_](https://other.test)",
      "![<https://example.test/a&amp;b> and _x_](img.png)",
      "[a *b](https://example.test) c*",
      "*a [b*](https://example.test)",
      "<https://example.test/a&amp;b&lt;c&gt;d&quot;e&apos;f>",
      "<mailto:foo+bar&amp;baz@example.test>",
      "<tel:+1-555-0100>",
      "<urn:isbn:0451450523>",
      "<foo@bar>",
      "<https://example.test/_a_*b*~~c~~>",
      "https://example.test/a&amp;b?c=1&lt;2",
      "https://example.test/a&amp;b&amp;",
      "https://example.test/a(b(c))",
      "https://example.test/a(b(c)))",
      "((https://example.test/a))",
      "https://example.test/a!?:.,;'\"*",
      "**https://example.test/a_b_c_**",
      "__https://example.test/a*b*c__",
      "~~https://example.test/a_b_c~~",
      "_https://example.test/a_ and _https://example.test/b_",
      "https://example.test/a_b_ and https://example.test/c_d_",
      "www.example.test/a_b_ and _y_",
      "www.example.test/a*b* and *y*",
      "www.example.test/a~~b~~ and ~~y~~",
      "www.example.test/a&amp;b&amp;",
      "(_www.example.test/a_)",
      "(*www.example.test/a*)",
      "(~~www.example.test/a~~)",
      "foo@example.test, bar@example.test; baz@example.test.",
      "user_1@example.test and _x_",
      "foo_bar@example.test_ and _x_",
      "(_a_b@example.test_)",
      "https://app.t3.codes/threads/env-1/thread-1, https://app.t3.codes/threads/env-1/thread-2.",
      "https://app.t3.codes/threads/env-1/thread-1&amp;",
      '<a href="x">https://app.t3.codes/threads/env-1/thread-1</a>',
      "<pre>https://app.t3.codes/threads/env-1/thread-1</pre>",
      "| <pre><b>a</b><i>b</i></pre> | <https://example.test/a&amp;b> | [https://example.test/_x_](https://other.test) |\n| - | - | - |\n| 1 | 2 | 3 |",
      ':codex-followup[<https://example.test/a&amp;b> and [https://example.test/_x_](https://other.test)]{prompt="Go"}',
      ':codex-followup[<span><b>foo</b><i>bar</i></span>]{prompt="Go"}',
      ':codex-followup[Run <pre><b>foo</b><i>bar</i></pre>]{prompt="Go"}',
      "> <pre>\n> <b>foo</b><i>bar</i>\n> </pre>",
      "> [!NOTE]\n> <https://example.test/a&amp;b> and [https://example.test/_x_](https://other.test)",
      "- <pre><b>foo</b><i>bar</i></pre>\n- <https://example.test/a&amp;b>\n- [https://example.test/_x_](https://other.test)",
      "\\\\*not escaped* and \\\\_not escaped_",
      // Round 2 deep adversarial sweep
      '<a\nhref="https://example.test">foo</a>',
      '<pre\nclass="x"><b>foo</b><i>bar</i></pre>',
      '<span title="a > b"><b>foo</b><i>bar</i></span>',
      '<div\nclass="x"><b>foo</b><i>bar</i></div>',
      '<span\nclass="x"><b>foo</b><i>bar</i></span>',
      "<pre>\nfoo </script> bar\n</pre>",
      "> <div>\n> <b>a</b><i>b</i>\n> </div>\n> **after**",
      "> <pre><b>foo</b><i>bar</i></pre>\n> **after**",
      "- <div>\n  <b>a</b><i>b</i>\n  </div>",
      "- <pre>\n  <b>a</b><i>b</i>\n  </pre>",
      "[foo][a&amp;b]\n\n[a&amp;b]: https://example.test",
      "[foo][a\\]b]\n\n[a\\]b]: https://example.test",
      "[foo][bar]\n\n[bar]: <>",
      '[foo][bar]\n\n[bar]: https://example.test "title"\n**after**',
      "[foo][bar]\n\n[bar]: https://example.test\n**not title**",
      "Some paragraph\n[ref]: https://example.com",
      "[[a][r]](https://b.test)\n\n[r]: https://a.test",
      "[![a][r]](https://b.test)\n\n[r]: https://a.test/img.png",
      "| a\\\\|b |\n| - | - |\n| 1 | 2 |",
      "| `a\\|b` | c |\n| - | - |\n| 1 | 2 |",
      "a_b_c and a*b*c and _a_b_ and *a*b*",
      "**a**b**c** and ***a*** and a***b***c",
      "___a___ and a___b___c and ~~a~~b~~c~~ and a~~b~~c",
      "~a~ and ~~a~~ and ~~~a~~~ and ~~~~a~~~~",
      "**a*b*c** and __a_b_c__ and *_a_* and _*a*_",
      "**a _b* c_**",
      "中文*斜体*中文 中文_斜体_中文 中文__“加粗”__中文 中文~~“删除”~~中文",
      "a**“b”**c and **a**。 and （**a**） and “**a**”",
      "http://127.0.0.1:8080/a*b*c",
      "https://example.test:443/_x_",
      "HTTP://EXAMPLE.TEST/_x_",
      "WWW.EXAMPLE.TEST/_x_",
      "mailto:user@example.test",
      "ftp://example.test/_x_",
      "foo@sub_ok.example.test and foo@example.sub_bad and foo@bar and foo@bar.c",
      "[www.example.test/*x*](https://example.test/b)",
      "[www.example.test/~~x~~](https://example.test/b)",
      "[a*b*@example.test](https://example.test/b)",
      "[~~a~~@example.test](https://example.test/b)",
      "`` `a` `` and ` ` and `  a  ` and ` a ` and `a\nb`",
      "\\`not code\\` and \\\\`code\\\\` and \\\\`code`",
      "C:\\Users\\me\\*bold* and C:\\a\\b\\_x_ and C:\\a\\&amp;",
      "Line 1  \nLine 2 and Line 1\\\\\nLine 2",
      "&#X26; &#0; &#x0; &#9999999; &NotAnEntity; &hellip;",
      "> [!NOTE]\n> body",
      "> [!TIP]\n> body",
      "> [!IMPORTANT]\n> body",
      "> [!CAUTION]\n> body",
      "> [!NOTE]",
      "> [!NOTE]\n>\n> second para",
      "> > [!NOTE]\n> > nested alert",
      "- [x]\n- [ ] todo\n- [X] done",
      "1) one\n2) two",
      "1. item\n\n    indented code **raw**",
      "#h1 and # # and ## ##",
      "> foo\n---",
      "```a`b\n*italic*\n```",
      "~~~a~b\n*italic*\n~~~",
      "```\n**unclosed**",
      "Hello[^a][^b][^missing].\n\n[^a]: One\n    continuation\n\n[^b]: Two",
      "Hello[^1].\n\n> [^1]: Footnote in quote",
      "\tconst x = '**a**';",
      "Para\n    not code **bold**",
      "Para\n\n    is code **literal**",
      "a**（b）**c",
      "[<pre><b>foo</b><i>bar</i></pre>](https://other.test)",
      "[a <div><b>foo</b><i>bar</i></div> b](https://other.test)",
      '[<img alt="a &amp; b">](https://other.test)',
      "<https://a.test/x&amp;y> https://b.test/_z_ [https://c.test/_w_](https://d.test)",
      "\uFEFF<pre><b>a</b><i>b</i></pre>",
      "\uFEFF<https://example.test/a&amp;b>",
      "a~~（https://example.test/a~~",
      "[![build](https://x/b.svg)](https://x/ci)[![coverage](https://x/c.svg)](https://x/cov)![](https://x/e.svg)![license](https://x/l.svg)",
      '![one](https://x/1.svg)<img src="https://x/2.svg" alt="two">[![three](https://x/3.svg)](https://x/3)',
      "![a](x)*![b](y)*",
      "**![a](x)**![b](y)",
      "**![a](x)![b](y)**",
      "![a](x)[](z)![b](y)<i>z</i>",
      '<img alt="a">*<img alt="b">*',
      "![a](x)[^1]![b](y)\n\n[^1]: foo",
      '<img alt="a">[^1]<img alt="b">\n\n[^1]: foo',
      'x <img alt="a[^1]b">\n\n[^1]: foo',
    ];
    const uniqueParityCases = Array.from(new Set(parityCases));
    expect(uniqueParityCases.length).toBeGreaterThanOrEqual(220);
    const mismatches: Array<{ sample: string; actual: string; expected: string }> = [];
    for (const sample of uniqueParityCases) {
      const actual = discussionPlainSummary(sample);
      const expected = markdownPlainText(sample, { singleTilde: false });
      if (actual !== expected) mismatches.push({ sample, actual, expected });
    }
    expect(mismatches).toEqual([]);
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
    // Removed or nonexistent numbered duplicate mentions must never fall back to the shorter base name.
    const withoutDuplicate = [input.participants[0]!, input.participants[1]!];
    expect(discussionMentions("@Codex (2) hello", withoutDuplicate)).toBeNull();
    expect(discussionMentions("@Codex (3) hello", input.participants)).toBeNull();
    expect(discussionMentions("@AGY @Codex (2) hello", withoutDuplicate)).toBeNull();
    expect(discussionMentions("@Codex, (2) second point", withoutDuplicate)).toEqual([0]);
    expect(discussionMentions("@Codex (note) hello", withoutDuplicate)).toEqual([0]);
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

  it("keeps branch thread refs scoped to the active view without falling back to overall thread refs", () => {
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
      { index: 1, threadId: null, hasScopedThread: false },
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

    expect(validateChatThreadDiscussionSearch({})).toEqual({});
    expect(validateChatThreadDiscussionSearch({ discussionRoom: "   " })).toEqual({});
    expect(validateChatThreadDiscussionSearch({ discussionRoom: DISCUSSION_NEW_PARAM })).toEqual(
      {},
    );
    expect(validateChatThreadDiscussionSearch({ discussionRoom: 42 })).toEqual({});
    expect(validateChatThreadDiscussionSearch({ discussionRoom: " run-42 " })).toEqual({
      discussionRoom: "run-42",
    });
    expect(
      validateChatThreadDiscussionSearch({ discussion: " run-1 ", discussionRoom: "run-42" }),
    ).toEqual({
      discussion: "run-1",
    });

    expect(selectDiscussionRoomSearchParam({ search: {} })).toBeNull();
    expect(selectDiscussionRoomSearchParam({ search: { discussionRoom: "new" } })).toBeNull();
    expect(selectDiscussionRoomSearchParam({ search: { discussionRoom: "  run-8  " } })).toBe(
      "run-8",
    );
    expect(
      selectDiscussionRoomSearchParam({
        search: { discussion: "run-1", discussionRoom: "run-8" },
      }),
    ).toBeNull();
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

    const unstartedPrivateTarget = discussionCompactMemberTarget({
      scopedTimeline: discussionViewItems(timeline, [1], 3),
      allTimeline: timeline,
      participants: input.participants,
      selections: participants,
      discussionEnvironmentId: EnvironmentId.make("local"),
      runActive: true,
      memberIndex: 1,
    });
    expect(unstartedPrivateTarget).toBeNull();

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

  it("preserves historical group scope across roster changes, keeps explicit public public, and shows explicit all-member independent turns in Main", () => {
    const models3 = participants.map(({ model }) => ({ model }));
    const claudeParticipant = {
      name: "Claude",
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    };
    const steps: WorkflowStep[] = [
      step("reply-0-0-0", "t0-0", "initial 0"),
      step(discussionMemberStep(0), null, { _tag: "remove", member: 2 }),
      // Repro 1: 3-member room with member 2 removed, group message with omitted audience
      step("message-1", null, {
        visibility: "group",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Private group of 0 and 1 while 2 is removed",
        models: models3,
        removedMembers: [2],
      }),
      step("reply-1-0-0", "t1-0", "group reply 0"),
      step("reply-1-0-1", "t1-1", "group reply 1"),
      // Restore member 2 and add member 3
      step(discussionMemberStep(1), null, { _tag: "restore", member: 2 }),
      step(discussionMemberStep(2), null, { _tag: "add", participant: claudeParticipant }),
      // Repro 3: explicit all-member independent message in 4-member roster
      step("message-2", null, {
        visibility: "independent",
        audience: [0, 1, 2, 3],
        recipients: [0, 1, 2, 3],
        automatic: false,
        quotes: [],
        question: "Explicit all-member independent check",
        models: [...models3, { model: claudeParticipant.model }],
        members: [...input.participants, claudeParticipant],
      }),
      step("reply-2-0-0", "t2-0", "ind 0"),
    ];

    const roster = resolveDiscussionRoster(input.participants, steps);
    expect(roster.participants).toHaveLength(4);

    const timeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      steps,
    );

    // Historical group turn stays [0, 1] (never public, never expanded to [0, 1, 3]).
    expect(discussionMessageAudience(timeline[1]!.message, roster.participants.length)).toEqual([
      0, 1,
    ]);
    expect(discussionMessageAudience(timeline[1]!.message)).toEqual([0, 1]);
    expect(discussionBranchSummaries(timeline, roster.participants.length)).toEqual([
      { audience: [0, 1], count: 1 },
    ]);
    expect(
      discussionViewItems(timeline, [0, 1], roster.participants.length).map((item) => item.turn),
    ).toEqual([1]);
    expect(
      discussionViewItems(timeline, [0, 1, 3], roster.participants.length).map((item) => item.turn),
    ).toEqual([]);

    // Explicit all-member independent turn stays visible in Main room.
    expect(discussionMessageAudience(timeline[2]!.message, roster.participants.length)).toBeNull();
    expect(
      discussionViewItems(timeline, null, roster.participants.length).map((item) => item.turn),
    ).toEqual([0, 2]);

    // Repro 2: 2-member room with explicit visibility "public" and audience [0, 1] stays public (null).
    const twoMemberPublic: DiscussionMessage = {
      visibility: "public",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Public with explicit audience",
      models: [{ model: codex.model }, { model: agy.model }],
    };
    expect(discussionMessageAudience(twoMemberPublic, 2)).toBeNull();
    expect(discussionMessageAudience(twoMemberPublic)).toBeNull();

    // Branch context does not leak historical group turn into public background.
    expect(discussionBranchContext(timeline, [0, 1]).map((item) => item.turn)).toEqual([0]);
    // Summary target for historical group turn stays restricted to [0, 1] even after restore/add.
    expect(discussionDefaultSummaryMember(timeline[1]!, roster.participants.length)).toBe(1);
  });

  it("formats discussion implementation briefs, tracks latest review turns, describes review snapshots, and picks latest Main-room target", () => {
    const emojiSummary = "🚀".repeat(4_000);
    const truncated = truncateDiscussionSummaryForBrief(emojiSummary);
    expect(truncated.length).toBeLessThanOrEqual(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS);
    expect(truncated.endsWith("\n...[truncated]")).toBe(true);
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(truncated),
    ).toBe(false);

    expect(
      formatDiscussionImplementationInitialBrief({
        mode: "new",
        defaultNewInstruction: "Implement agreed changes.",
        defaultContinueInstruction: "Apply revisions.",
        summaryMarkdown: "## Summary\nUse approach A.",
      }),
    ).toEqual({
      brief: "Implement agreed changes.\n\n## Summary\nUse approach A.",
      includesSummary: true,
    });

    expect(
      formatDiscussionImplementationInitialBrief({
        mode: "continue",
        defaultNewInstruction: "Implement agreed changes.",
        defaultContinueInstruction: "Apply revisions.",
        summaryMarkdown: "## Summary\nUse approach A.",
      }),
    ).toEqual({
      brief: "Apply revisions.",
      includesSummary: false,
    });

    const implA = ThreadId.make("impl-a");
    const implB = ThreadId.make("impl-b");
    const snapshot1: DiscussionReviewSnapshot = {
      threadId: implA,
      targetOid: "1234567890abcdef1234567890abcdef12345678",
      compareBase: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      snapshotRef: null,
      branch: "feat/loop",
      dirty: true,
      memberSync: { "0": "synced", "1": "skipped_dirty", "2": "failed" },
      createdAt: "2026-12-18T12:00:00.000Z",
    };
    const snapshot2: DiscussionReviewSnapshot = {
      ...snapshot1,
      branch: "feat/loop-v2",
      dirty: false,
      memberSync: { "0": "synced", "1": "synced" },
    };
    const reviewSteps: WorkflowStep[] = [
      step(discussionReviewStep(1), null, snapshot1),
      step("reply-1-0-0", "reviewer", "Reviewed"),
      step(discussionReviewStep(3), null, snapshot2),
      step("reply-3-0-0", "reviewer", "Reviewed"),
      step(discussionReviewStep(5), null, { ...snapshot2, reviewed: false }),
      step("reply-5-0-0", "reviewer", "Partial reply before stop"),
      step(discussionReviewStep(6), null, snapshot2),
      step("reply-6-0-0", "reviewer", "[[PASS]]"),
      {
        ...step(discussionReviewStep(4), null, { ...snapshot1, threadId: implB }),
        status: "running",
      },
    ];
    expect(collectLatestReviewedTurnByThreadId(reviewSteps)).toEqual(new Map([[implA, 3]]));

    expect(describeDiscussionReviewSnapshot(snapshot1, input.participants)).toEqual({
      branch: "feat/loop",
      shortSha: "1234567",
      dirty: true,
      totalMembers: 3,
      syncedCount: 1,
      allUnsynced: false,
      affectedMembers: ["AGY", "Codex (2)"],
      dirtyMembers: ["AGY"],
      failedMembers: ["Codex (2)"],
      nonGitMembers: [],
      hasWarnings: true,
    });
    expect(describeDiscussionReviewSnapshot(snapshot2, input.participants)).toEqual({
      branch: "feat/loop-v2",
      shortSha: "1234567",
      dirty: false,
      totalMembers: 2,
      syncedCount: 2,
      allUnsynced: false,
      affectedMembers: [],
      dirtyMembers: [],
      failedMembers: [],
      nonGitMembers: [],
      hasWarnings: false,
    });
    expect(
      describeDiscussionReviewSnapshot(
        {
          ...snapshot1,
          memberSync: { "0": "skipped_dirty", "1": "failed", "2": "non_git" },
        },
        input.participants,
      ),
    ).toEqual({
      branch: "feat/loop",
      shortSha: "1234567",
      dirty: true,
      totalMembers: 3,
      syncedCount: 0,
      allUnsynced: true,
      affectedMembers: ["Codex", "AGY", "Codex (2)"],
      dirtyMembers: ["Codex"],
      failedMembers: ["AGY"],
      nonGitMembers: ["Codex (2)"],
      hasWarnings: true,
    });

    const models = participants.map(({ model }) => ({ model }));
    const summaryResult = {
      model: codex.model,
      headline: "Agreed plan",
      conclusions: [],
      disagreements: [],
      decisions: [],
      markdown: "## Plan\nShip step 1.",
    };
    const roomSteps: WorkflowStep[] = [
      step("reply-0-0-0", "t0-0", "public reply"),
      step(discussionSummaryStep(0), null, summaryResult),
      step("message-1", null, {
        visibility: "single",
        audience: [0],
        recipients: [0],
        automatic: false,
        quotes: [],
        question: "Private side note",
        models,
      }),
      step("reply-1-0-0", "t1-0", "private reply"),
      step("message-2", null, {
        visibility: "independent",
        audience: [0, 1, 2],
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Independent poll should not be dispatched",
        models,
      }),
      step("reply-2-0-0", "t2-0", "independent reply"),
    ];
    const roomTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      roomSteps,
    );
    expect(selectDiscussionImplementationTargetTurn(roomTimeline, roomSteps)).toEqual({
      turn: 0,
      summary: summaryResult,
    });

    // Private or independent-only discussions have no public implementation target and redact private turn-0 titles.
    const privateStartSteps: WorkflowStep[] = [
      step("reply-0-0-0", "t0-0", "private reply 0"),
      step("message-1", null, {
        visibility: "independent",
        audience: [0, 1, 2],
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Independent check",
        models,
      }),
      step("reply-1-0-0", "t1-0", "independent reply 1"),
    ];
    const privateOnlyTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Secret private turn 0",
        chat: {
          visibility: "single",
          audience: [0],
          recipients: [0],
          automatic: false,
          quotes: [],
        },
      },
      privateStartSteps,
    );
    expect(collectDiscussionPublicTurns(privateOnlyTimeline)).toEqual([]);
    expect(selectDiscussionImplementationTargetTurn(privateOnlyTimeline, privateStartSteps)).toBe(
      null,
    );
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private turn 0",
        publicTurns: collectDiscussionPublicTurns(privateOnlyTimeline),
        fallbackTitle: "Multi-agent discussion",
      }),
    ).toBe("Multi-agent discussion");

    const laterPublicSteps: WorkflowStep[] = [
      ...privateStartSteps,
      step("message-2", null, {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Public API design plan",
        models,
      }),
      step("reply-2-0-0", "t2-0", "public reply 2"),
    ];
    const laterPublicTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        question: "Secret private turn 0",
        chat: {
          visibility: "single",
          audience: [0],
          recipients: [0],
          automatic: false,
          quotes: [],
        },
      },
      laterPublicSteps,
    );
    expect(collectDiscussionPublicTurns(laterPublicTimeline)).toEqual([
      { turn: 2, question: "Public API design plan" },
    ]);
    expect(selectDiscussionImplementationTargetTurn(laterPublicTimeline, laterPublicSteps)).toEqual(
      {
        turn: 2,
        summary: null,
      },
    );
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private turn 0",
        publicTurns: collectDiscussionPublicTurns(laterPublicTimeline),
        fallbackTitle: "Multi-agent discussion",
      }),
    ).toBe("Public API design plan");

    // All-member group and independent turns carry discussionScope === "public" yet are excluded by strict isDiscussionPublicTurn.
    const nonPublicVisibilitySteps: WorkflowStep[] = [
      step("reply-0-0-0", "t0-0", "public reply 0"),
      step("message-1", null, {
        visibility: "group",
        audience: [0, 1, 2],
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "All-member group turn",
        models,
      }),
      step("reply-1-0-0", "t1-0", "group reply 1"),
      step("message-2", null, {
        visibility: "independent",
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Independent turn without explicit audience",
        models,
      }),
      step("reply-2-0-0", "t2-0", "independent reply 2"),
    ];
    const nonPublicVisibilityTimeline = discussionTimeline(
      {
        ...input,
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1, 2], automatic: false, quotes: [] },
      },
      nonPublicVisibilitySteps,
    );
    expect(collectDiscussionPublicTurns(nonPublicVisibilityTimeline, 3)).toEqual([
      { turn: 0, question: input.question },
    ]);
    expect(
      selectDiscussionImplementationTargetTurn(
        nonPublicVisibilityTimeline,
        nonPublicVisibilitySteps,
        3,
      ),
    ).toEqual({
      turn: 0,
      summary: null,
    });
  });

  it("supports custom discussion follow-up counts from 1 to 50 for composer and continue actions", () => {
    expect(clampDiscussionFollowUps(1)).toBe(1);
    expect(clampDiscussionFollowUps(20)).toBe(20);
    expect(clampDiscussionFollowUps(50)).toBe(50);
    expect(clampDiscussionFollowUps(0)).toBe(1);
    expect(clampDiscussionFollowUps(51)).toBe(50);

    expect(parseDiscussionFollowUpsInput("15")).toBe(15);
    expect(parseDiscussionFollowUpsInput("99")).toBe(50);
    expect(parseDiscussionFollowUpsInput("0")).toBe(1);
    expect(parseDiscussionFollowUpsInput("")).toBeNull();

    expect(
      resolveContinueDiscussionFollowUps({
        responseMode: "free",
        composerFollowUps: 24,
        turnFollowUps: 3,
      }),
    ).toBe(24);
    expect(
      resolveContinueDiscussionFollowUps({
        responseMode: "normal",
        composerFollowUps: 3,
        turnFollowUps: 18,
      }),
    ).toBe(18);

    // Strict integer draft guard rejects decimals, signs, letters, and whitespace-only pastes.
    expect(nextCustomFollowUpsDraft("")).toBe("");
    expect(nextCustomFollowUpsDraft("15")).toBe("15");
    expect(nextCustomFollowUpsDraft(" 20 ")).toBe("20");
    expect(nextCustomFollowUpsDraft("0")).toBe("0");
    expect(nextCustomFollowUpsDraft("1.5")).toBeNull();
    expect(nextCustomFollowUpsDraft("-10")).toBeNull();
    expect(nextCustomFollowUpsDraft("+10")).toBeNull();
    expect(nextCustomFollowUpsDraft("abc")).toBeNull();
    expect(nextCustomFollowUpsDraft("   ")).toBeNull();
  });

  it("resolves live fork fallback inheritance modes, validates discussionRoom thread membership, and ignores stale memorized runs", () => {
    const implThreadId = ThreadId.make("impl-fork-1");
    const unrelatedThreadId = ThreadId.make("unrelated-thread");
    const projectId = ProjectId.make("proj-1");

    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: undefined,
        threadId: implThreadId,
      }),
    ).toBeNull();
    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: implThreadId,
        contextTransfers: [
          {
            type: "fork",
            targetThreadId: implThreadId,
            status: "pending",
            resolution: null,
          },
        ],
      }),
    ).toBe("native_fork");
    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: implThreadId,
        contextTransfers: [
          {
            type: "fork",
            targetThreadId: implThreadId,
            status: "consumed",
            resolution: { strategy: "portable_context" },
          },
        ],
      }),
    ).toBe("portable_context");
    expect(
      resolveDiscussionImplementationInheritedFrom({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: implThreadId,
        contextTransfers: [
          {
            type: "fork",
            targetThreadId: implThreadId,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
        ],
      }),
    ).toEqual({ member: 0, mode: "portable_context" });
    // Later provider_handoff or merge_back transfers must never downgrade an initial native_fork.
    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: implThreadId,
        contextTransfers: [
          {
            type: "provider_handoff",
            targetThreadId: implThreadId,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
          {
            type: "merge_back",
            targetThreadId: implThreadId,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
          {
            type: "fork",
            targetThreadId: implThreadId,
            status: "consumed",
            resolution: { strategy: "native_fork" },
          },
        ],
      }),
    ).toBe("native_fork");

    const detail: WorkflowRunDetail = {
      run: {
        runId: "run-1",
        workflow: DISCUSSION_WORKFLOW,
        version: 1,
        title: "Architecture",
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
        updatedAt: "2026-06-01T10:01:00.000Z",
        endedAt: null,
      },
      discussion: {
        project: projectId,
        baseRef: sha,
        question: "Architecture",
        mode: "chat",
        chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
        participants: [
          { name: "Codex", instanceId: codex.instanceId, model: codex.model },
          { name: "AGY", instanceId: agy.instanceId, model: agy.model },
        ],
      },
      steps: [
        step("impl-0", null, {
          threadId: implThreadId,
          turn: 0,
          label: "Codex",
          member: 0,
          linkedAt: "2026-06-01T10:01:00.000Z",
        }),
      ],
      references: [],
    };
    expect(
      isDiscussionRoomDetailValidForThread({ detail, projectId, activeThreadId: implThreadId }),
    ).toEqual({ validDiscussion: true, linkedThread: true });
    expect(
      isDiscussionRoomDetailValidForThread({
        detail,
        projectId,
        activeThreadId: unrelatedThreadId,
      }),
    ).toEqual({ validDiscussion: true, linkedThread: false });
    expect(
      isDiscussionRoomDetailValidForThread({
        detail,
        projectId: ProjectId.make("proj-other"),
        activeThreadId: implThreadId,
      }),
    ).toEqual({ validDiscussion: false, linkedThread: false });

    // Valid active ?discussionRoom= overrides stale memorized run; deleted/invalid runs never win.
    expect(
      resolveNextDiscussionButtonRunId({
        activeDiscussionRoomRunId: "run-room",
        activeDiscussionRoomValid: true,
        memorizedDiscussionRunId: "run-stale",
        threadWorkflowDiscussionRunId: null,
        liveRunIds: new Set(["run-room", "run-stale"]),
      }),
    ).toBe("run-room");
    expect(
      resolveNextDiscussionButtonRunId({
        activeDiscussionRoomRunId: "run-invalid",
        activeDiscussionRoomValid: false,
        memorizedDiscussionRunId: "run-deleted",
        threadWorkflowDiscussionRunId: "run-deleted",
        liveRunIds: new Set(["run-live"]),
      }),
    ).toBeNull();
    expect(
      resolveNextDiscussionButtonRunId({
        activeDiscussionRoomRunId: null,
        activeDiscussionRoomValid: false,
        memorizedDiscussionRunId: "run-live",
        threadWorkflowDiscussionRunId: null,
        liveRunIds: new Set(["run-live"]),
      }),
    ).toBe("run-live");

    // P2-13: long summaries MUST retain every structured blocker in Web revision drafts —
    // including blockers that originally appeared near the tail of the prose before truncation.
    const longSummary = "B".repeat(6_500);
    const enriched = appendMissingStageVerdictBlockers(longSummary, [
      "Prevent worktree drift during async launch",
      "Guard empty fallback",
    ]);
    const webBrief = formatDiscussionImplementationInitialBrief({
      mode: "continue",
      defaultNewInstruction: "Implement.",
      defaultContinueInstruction: "Revise.",
      summaryMarkdown: enriched,
      includeSummaryInContinue: true,
    });
    expect(webBrief.includesSummary).toBe(true);
    expect(webBrief.brief).toContain("Prevent worktree drift during async launch");
    expect(webBrief.brief).toContain("Guard empty fallback");

    const tailOnlySummary = `${"B".repeat(6_500)} Fix crash`;
    const tailOnlyBrief = formatDiscussionImplementationInitialBrief({
      mode: "continue",
      defaultNewInstruction: "Implement.",
      defaultContinueInstruction: "Revise.",
      summaryMarkdown: appendMissingStageVerdictBlockers(tailOnlySummary, ["Fix crash"]),
      includeSummaryInContinue: true,
    });
    expect(tailOnlyBrief.brief).toContain("Fix crash");

    const boundarySummary = `${"B".repeat(5_980)} Fix crash`;
    const boundaryBrief = formatDiscussionImplementationInitialBrief({
      mode: "continue",
      defaultNewInstruction: "Implement.",
      defaultContinueInstruction: "Revise.",
      summaryMarkdown: appendMissingStageVerdictBlockers(boundarySummary, [
        "Fix crash",
        "Add missing regression guard",
      ]),
      includeSummaryInContinue: true,
    });
    expect(boundaryBrief.brief).toContain("Fix crash");
    expect(boundaryBrief.brief).toContain("Add missing regression guard");

    // R4 P2-2: 20 valid max-length (400-char) blockers MUST all remain represented within 6,000 chars,
    // and whitespace-padded summaries with empty blockers MUST never exceed MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS.
    const twentyBlockers = Array.from(
      { length: 20 },
      (_, idx) => `B${String(idx + 1).padStart(2, "0")}: ${"x".repeat(390)}`,
    );
    const twentyResult = appendMissingStageVerdictBlockers("Short prose.", twentyBlockers);
    expect(twentyResult).not.toBeNull();
    expect(twentyResult!.length).toBeLessThanOrEqual(6_000);
    for (let idx = 1; idx <= 20; idx += 1) {
      expect(twentyResult).toContain(`B${String(idx).padStart(2, "0")}:`);
    }
    const paddedEmpty = appendMissingStageVerdictBlockers(`  ${"P".repeat(6_000)}  `, []);
    expect(paddedEmpty!.length).toBeLessThanOrEqual(6_000);
  });

  it("preserves pending share snapshots across history collapse, keeps ID order, flags unresolved shares, and resolves bounded re-enable target turn", () => {
    const chatInput = {
      ...input,
      mode: "chat" as const,
      chat: { visibility: "public" as const, recipients: [0, 1], automatic: false, quotes: [] },
    };
    const turn2Source = {
      id: "reply-2-0-0",
      turn: 2,
      scope: "public",
      author: "Codex",
      text: "Older insight from turn 2",
      files: [],
      context: [],
    };
    const turn14Source = {
      id: "reply-14-0-1",
      turn: 14,
      scope: "public",
      author: "AGY",
      text: "Recent insight from turn 14",
      files: [],
      context: [],
    };

    // After collapsing earlier rounds, turn 2 leaves live `sources`, but its snapshot survives in exact ID order.
    const collapsedResolved = resolvePendingDiscussionShares({
      shareIds: ["reply-14-0-1", "reply-2-0-0", "message-0"],
      sources: [turn14Source],
      stepByName: new Map(),
      snapshots: new Map([["reply-2-0-0", turn2Source]]),
      members: chatInput.participants,
      discussionInput: chatInput,
      canFetchMissing: true,
    });
    expect(collapsedResolved.map((item) => [item.id, item.status, item.source?.turn])).toEqual([
      ["reply-14-0-1", "resolved", 14],
      ["reply-2-0-0", "resolved", 2],
      ["message-0", "resolved", 0],
    ]);

    // Unresolved restored share without snapshot is marked loading (while fetchable) or failed (after failure / non-step id).
    const unresolved = resolvePendingDiscussionShares({
      shareIds: ["reply-3-0-0", "reply-4-0-0", "not-a-step"],
      sources: [],
      stepByName: new Map(),
      members: chatInput.participants,
      discussionInput: chatInput,
      fetchStates: new Map([["reply-4-0-0", "failed"]]),
      canFetchMissing: true,
    });
    expect(unresolved.map((item) => [item.id, item.status, item.source])).toEqual([
      ["reply-3-0-0", "loading", null],
      ["reply-4-0-0", "failed", null],
      ["not-a-step", "failed", null],
    ]);

    // P2-6: selectDiscussionImplementationTargetTurn resolves latest public turn from turnIndex
    // even when recent turns are private/unloaded from `timeline`.
    const target = selectDiscussionImplementationTargetTurn([], [], chatInput.participants.length, {
      turnIndex: [
        {
          turn: 0,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Root",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:01:00.000Z",
          replyCount: 2,
          hasSummary: false,
          isRunning: false,
        },
        {
          turn: 12,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Latest public",
          startedAt: "2026-06-01T10:12:00.000Z",
          endedAt: "2026-06-01T10:13:00.000Z",
          replyCount: 2,
          hasSummary: true,
          summaryStatus: "completed",
          isRunning: false,
        },
        {
          turn: 13,
          visibility: "single",
          audience: [0],
          scope: "0",
          automatic: false,
          questionPreview: "Private follow-up",
          startedAt: "2026-06-01T10:13:00.000Z",
          endedAt: "2026-06-01T10:14:00.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
        },
      ],
    });
    expect(target?.turn).toBe(12);
  });

  it("validates thread-sourced new discussion search params and resolves baseRef cwd without leaking host worktrees", () => {
    expect(
      validateChatThreadDiscussionSearch({
        discussion: "new",
        discussionSource: "thread",
      }),
    ).toEqual({
      discussion: DISCUSSION_NEW_PARAM,
      discussionSource: DISCUSSION_THREAD_SOURCE_PARAM,
    });
    expect(
      validateChatThreadDiscussionSearch({
        discussion: " new ",
        discussionSource: " thread ",
      }),
    ).toEqual({
      discussion: DISCUSSION_NEW_PARAM,
      discussionSource: DISCUSSION_THREAD_SOURCE_PARAM,
    });
    // Existing runs and invalid source values drop discussionSource.
    expect(
      validateChatThreadDiscussionSearch({
        discussion: "run-42",
        discussionSource: "thread",
      }),
    ).toEqual({ discussion: "run-42" });
    expect(
      validateChatThreadDiscussionSearch({
        discussion: "new",
        discussionSource: "sidebar",
      }),
    ).toEqual({ discussion: DISCUSSION_NEW_PARAM });
    expect(validateChatThreadDiscussionSearch({ discussionSource: "thread" })).toEqual({});

    expect(
      selectDiscussionSourceSearchParam({
        search: { discussion: "new", discussionSource: "thread" },
      }),
    ).toBe(DISCUSSION_THREAD_SOURCE_PARAM);
    expect(
      selectDiscussionSourceSearchParam({
        search: { discussion: "run-42", discussionSource: "thread" },
      }),
    ).toBeNull();
    expect(
      selectDiscussionSourceSearchParam({
        search: { discussion: "new" },
      }),
    ).toBeNull();

    const projectA = ProjectId.make("proj-a");
    const projectB = ProjectId.make("proj-b");
    expect(
      resolveDiscussionBaseRefCwd({
        projectWorkspaceRoot: "/repo",
        projectId: projectA,
        inheritThreadWorktree: true,
        threadProjectId: projectA,
        threadWorktreePath: " /repo-wt ",
      }),
    ).toBe("/repo-wt");
    expect(
      resolveDiscussionBaseRefCwd({
        projectWorkspaceRoot: "/repo",
        projectId: projectA,
        inheritThreadWorktree: false,
        threadProjectId: projectA,
        threadWorktreePath: "/repo-wt",
      }),
    ).toBe("/repo");
    expect(
      resolveDiscussionBaseRefCwd({
        projectWorkspaceRoot: "/repo",
        projectId: projectA,
        inheritThreadWorktree: true,
        threadProjectId: projectB,
        threadWorktreePath: "/repo-wt",
      }),
    ).toBe("/repo");
    expect(
      resolveDiscussionBaseRefCwd({
        projectWorkspaceRoot: "/repo",
        projectId: projectA,
        inheritThreadWorktree: true,
        threadProjectId: projectA,
        threadWorktreePath: "   ",
      }),
    ).toBe("/repo");
    expect(
      resolveDiscussionBaseRefCwd({
        projectWorkspaceRoot: null,
        projectId: projectA,
        inheritThreadWorktree: true,
        threadProjectId: projectA,
        threadWorktreePath: "/repo-wt",
      }),
    ).toBeNull();
  });
});
