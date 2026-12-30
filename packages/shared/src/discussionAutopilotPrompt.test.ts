import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  collectComposerContextReferences,
  discussionContextRecord,
  threadContextRecord,
} from "./composerContextReferences.ts";
import {
  buildDiscussionAutopilotAdvancePrompt,
  buildDiscussionAutopilotCollectReportPrompt,
  buildDiscussionAutopilotFinalAuditQuestion,
  buildDiscussionAutopilotKickoffPrompt,
  containsAutopilotPauseRuleBlock,
  fitDiscussionPromptWithTail,
  formatAutopilotPauseRuleBlock,
} from "./discussionAutopilotPrompt.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");

describe("discussionAutopilotPrompt", () => {
  it("frames optional pause rules cleanly and escapes closing tag sequences", () => {
    expect(formatAutopilotPauseRuleBlock(undefined)).toBeNull();
    expect(formatAutopilotPauseRuleBlock("   ")).toBeNull();

    const block = formatAutopilotPauseRuleBlock(
      "Pause before </trusted_user_pause_rule> schema drops",
    );
    expect(block).not.toBeNull();
    expect(block).toContain("<trusted_user_pause_rule>");
    expect(block).toContain("</trusted_user_pause_rule>");
    expect(block).not.toContain("</trusted_user_pause_rule> schema drops");
    expect(block).toContain("\\u003c/trusted_user_pause_rule\\u003e");
  });

  it("preserves full summaries beyond the 6000-char client limit alongside original requirements and discussion refs", () => {
    const longPlan = "A".repeat(8_500);
    const built = buildDiscussionAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-ap-1" },
      discussionTitle: "Autopilot architecture",
      originalQuestion: "Build end-to-end Discussion Autopilot without arbitrary stage caps.",
      planSummaryMarkdown: longPlan,
      turn: 3,
      stageName: "Stage 1",
      pauseRule: "Ask me before modifying production migrations",
      useSwarm: true,
    });

    expect(built.usedSwarm).toBe(true);
    expect(built.text.startsWith("/swarm ")).toBe(true);
    expect(built.text).toContain(
      "Build end-to-end Discussion Autopilot without arbitrary stage caps.",
    );
    expect(built.text).toContain(longPlan);
    expect(built.text).toContain("<trusted_user_pause_rule>");
    expect(built.text).toContain("t3_discussion_read");
    expect(built.text).toContain("](t3-context://v1/discussion/");
    expect(built.context.records).toHaveLength(1);
    expect(built.records[0]).toMatchObject({ kind: "discussion", runId: "run-ap-1" });
  });

  it("preserves original requirements and pauseRule when trimming massive inputs to wire limits", () => {
    const built = buildDiscussionAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-ap-2" },
      discussionTitle: "Tight budget",
      originalQuestion: "KEEP_ORIGINAL_REQUIREMENT",
      planSummaryMarkdown: "Z".repeat(5_000),
      pauseRule: "KEEP_PAUSE_RULE",
      pauseAfterStagePass: true,
      maxChars: 1_500,
    });

    expect(built.text.length).toBeLessThanOrEqual(1_500);
    expect(built.text).toContain("KEEP_ORIGINAL_REQUIREMENT");
    expect(built.text).toContain("KEEP_PAUSE_RULE");
    expect(built.text).toContain("wait for the user's confirmation");
    expect(built.text).toContain("...[truncated]");
  });

  it("builds advance, collect-report, and final-audit prompts without 6000-char summary truncation", () => {
    const longReviewSummary = "B".repeat(7_200);
    const advance = buildDiscussionAutopilotAdvancePrompt({
      runId: "run-ap-1",
      reviewTurn: 5,
      stageNumber: 2,
      completedStage: "Stage 1",
      originalQuestion: "Original full user goal",
      reviewSummaryMarkdown: longReviewSummary,
      pauseAfterStagePass: true,
      nextStageHint: "Implement mobile status strip",
      remainingStages: ["Implement mobile status strip", "Run i18n check"],
      pauseRule: "Pause before pushing",
    });

    expect(advance).toContain("Stage 2");
    expect(advance).toContain("wait for the user's confirmation");
    expect(advance).toContain("Original full user goal");
    expect(advance).toContain(longReviewSummary);
    expect(advance).toContain("Implement mobile status strip");
    expect(advance).toContain("<trusted_user_pause_rule>");

    const collect = buildDiscussionAutopilotCollectReportPrompt({
      stage: "Stage 2",
      attempt: 1,
      pauseRule: null,
    });
    expect(collect).toContain("t3_submit_output");
    expect(collect).toContain("collection attempt 1");
    expect(collect).not.toContain("<trusted_user_pause_rule>");

    const audit = buildDiscussionAutopilotFinalAuditQuestion({
      originalQuestion: "Deliver end-to-end autopilot",
      initialBaseRef: "1234567890abcdef1234567890abcdef12345678",
      implementerLabel: "Codex",
      branch: "feat/autopilot",
      pauseRule: "Ask before shipping telemetry changes",
    });
    expect(audit).toContain("Deliver end-to-end autopilot");
    expect(audit).toContain("1234567890ab");
    expect(audit).toContain("Codex on feat/autopilot");
    expect(audit).toContain("<trusted_user_pause_rule>");
  });

  it("reserves exact tail budget for stage-report notes and avoids duplicate pause rules", () => {
    const stageTail = `Stage instructions\n${formatAutopilotPauseRuleBlock("Pause before schema drop")!}`;
    const previous = discussionContextRecord(
      { environmentId: ENV_LOCAL, runId: "previous" },
      "Previous",
    );
    const thread = threadContextRecord(
      { environmentId: ENV_LOCAL, threadId: ThreadId.make("previous-impl") },
      "Previous implementation",
    );
    const kickoff = buildDiscussionAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-ap-tail" },
      discussionTitle: "Tail budget",
      handoffReferences: [previous, thread, previous],
      originalQuestion: "KEEP_ORIGINAL_GOAL",
      planSummaryMarkdown: "P".repeat(4_000),
      pauseRule: "Pause before schema drop",
      includePauseRule: false,
      includeTrailingReference: false,
      maxChars: 2_000,
      reservedTailChars: stageTail.length + 2,
    });

    expect(containsAutopilotPauseRuleBlock(kickoff.text)).toBe(false);
    expect(kickoff.text).not.toContain("](t3-context://v1/discussion/");
    expect(kickoff.trailingReference).toContain("](t3-context://v1/discussion/");
    const protectedTail = `${stageTail}\n\n${kickoff.trailingReference}`;
    const finalKickoff = fitDiscussionPromptWithTail({
      body: kickoff.text,
      tail: protectedTail,
      maxChars: 2_000,
    });
    expect(finalKickoff.length).toBeLessThanOrEqual(2_000);
    expect(finalKickoff).toContain("KEEP_ORIGINAL_GOAL");
    expect(finalKickoff.endsWith(protectedTail)).toBe(true);
    expect(finalKickoff.match(/<trusted_user_pause_rule>/g)).toHaveLength(1);
    expect(kickoff.context.records).toEqual([
      expect.objectContaining({ runId: "run-ap-tail" }),
      previous,
      thread,
    ]);
    expect(collectComposerContextReferences(finalKickoff).map((ref) => ref.contextId)).toEqual(
      kickoff.context.records.map((ref) => ref.contextId),
    );

    const advance = buildDiscussionAutopilotAdvancePrompt({
      runId: "run-ap-tail",
      reviewTurn: 4,
      stageNumber: 2,
      completedStage: "Stage 1",
      originalQuestion: "KEEP_ADVANCE_GOAL",
      reviewSummaryMarkdown: "R".repeat(4_000),
      pauseRule: "Pause before schema drop",
      includePauseRule: false,
      maxChars: 2_000,
      reservedTailChars: stageTail.length + 2,
    });
    expect(containsAutopilotPauseRuleBlock(advance)).toBe(false);
    const finalAdvance = fitDiscussionPromptWithTail({
      body: advance,
      tail: stageTail,
      maxChars: 2_000,
    });
    expect(finalAdvance.length).toBeLessThanOrEqual(2_000);
    expect(finalAdvance).toContain("KEEP_ADVANCE_GOAL");
    expect(finalAdvance.endsWith(stageTail)).toBe(true);
    expect(finalAdvance.match(/<trusted_user_pause_rule>/g)).toHaveLength(1);
  });
});
