import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DISCUSSION_WORKFLOW,
  resolveDiscussionImplementations,
  resolveDiscussionStageReviews,
  type DiscussionAutopilotRecord,
  type DiscussionMessage,
  type DiscussionStageReport,
  type DiscussionStageReviewRecord,
  type DiscussionStageVerdict,
} from "@t3tools/contracts/workflow";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  collectImplementationRunCohort,
  hasIndependentRunOrUserSteerSinceAnchor,
  parseStageReviewCollectReportParentRunId,
  stageReviewCollectReportMessageId,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowStepMessageMigration from "../persistence/Migrations/182_WorkflowStepMessage.ts";
import { ServerConfig } from "../config.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { discussion, inspectAttachmentLimitFailure } from "./discussion.ts";
import {
  decideAutopilot,
  detectRepeatedBlockerHint,
  evaluateAutopilotFinalDeliveryAcceptance,
  formatAutopilotAdvancePrompt,
  formatAutopilotCollectReportPrompt,
  formatAutopilotContinueDiscussionPrompt,
  formatAutopilotFinalAuditQuestion,
  formatAutopilotKickoffPrompt,
  formatAutopilotRevisePrompt,
  formatTrustedPauseRuleBlock,
  isAutopilotGoalCompleted,
  isGitCommitOid,
  parsePlanVerdictSummaryResult,
} from "./discussionAutopilot.ts";
import {
  buildBudgetedDiscussionCatchUpPrompt,
  writeFrozenDiscussionHistoryAttachment,
} from "./discussionHistoryBudget.ts";
import {
  assembleDiscussionImplementationPrompt,
  formatStageReviewPromptNote,
  launchDiscussionImplementation,
} from "./discussionImplementation.ts";
import {
  cloneRetainedStageReviewScreenshots,
  evaluateStageReviewVerdict,
} from "./discussionStageReview.ts";
import {
  buildDiscussionSummaryPrompt,
  discussionReviewCoverage,
  parseStageReviewSummaryResult,
} from "./discussionSummary.ts";
import { DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX } from "./stepServices.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import {
  DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX,
  KeyValues,
  layerKeyValues,
} from "./stepServices.ts";
import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as Workflows from "./Workflows.ts";

const PROVIDER_A = ProviderInstanceId.make("provider-a");
const ENV_LOCAL = EnvironmentId.make("env-local");

const SUMMARY_BY = {
  member: 0,
  instanceId: PROVIDER_A,
  author: "Codex",
  model: "gpt-5.4",
} as const;

const makeAutopilotRecord = (
  overrides: Partial<DiscussionAutopilotRecord> = {},
): DiscussionAutopilotRecord => ({
  autopilotId: "ap-1",
  status: "running",
  phase: "discussing",
  implementer: {
    member: 0,
    workspace: "worktree",
    runtimeMode: "full-access",
    inheritMemberMemory: true,
    followUps: 2,
  },
  stageCount: 1,
  revisionCount: 0,
  discussionRoundCount: 1,
  createdAt: "2026-12-21T00:00:00.000Z",
  updatedAt: "2026-12-21T00:00:00.000Z",
  ...overrides,
});

const baseReport: DiscussionStageReport = {
  stage: "Stage 1",
  status: "ready_for_review",
  completed: ["Implemented core state machine"],
  verification: ["vp test run passed"],
};

const passVerdict: DiscussionStageVerdict = {
  decision: "pass",
  reason: "All stage requirements verified.",
  blockers: [],
};

const reviseVerdict: DiscussionStageVerdict = {
  decision: "revise",
  reason: "Two concrete defects remain.",
  blockers: ["Handle null response in parser", "Fix mobile status badge overflow"],
};

describe("decideAutopilot", () => {
  it("handles discussing phase verdicts without any arbitrary round cap", () => {
    const deepRoundRecord = makeAutopilotRecord({
      phase: "discussing",
      discussionRoundCount: 12,
    });

    expect(
      decideAutopilot(deepRoundRecord, {
        phase: "discussing",
        turn: 12,
        planVerdict: {
          decision: "continue",
          reason: "Still aligning on SQLite migration boundaries.",
          openPoints: ["Confirm rollback strategy for autopilot steps"],
        },
      }),
    ).toEqual({
      _tag: "continue_discussion",
      reason: "Still aligning on SQLite migration boundaries.",
      openPoints: ["Confirm rollback strategy for autopilot steps"],
    });

    expect(
      decideAutopilot(deepRoundRecord, {
        phase: "discussing",
        turn: 13,
        planVerdict: {
          decision: "ready",
          reason: "Plan converged with clear verification steps.",
          openPoints: ["Double-check i18n key naming during implementation"],
        },
      }),
    ).toEqual({
      _tag: "launch_implementation",
      reason: "Plan converged with clear verification steps.",
      openPoints: ["Double-check i18n key naming during implementation"],
    });

    expect(
      decideAutopilot(
        makeAutopilotRecord({
          phase: "discussing",
          discussionRoundCount: 12,
          pauseRule: "Pause before touching production credentials",
        }),
        {
          phase: "discussing",
          turn: 13,
          planVerdict: {
            decision: "needs_human",
            reason: "Pause rule matched: requires production API credentials.",
            openPoints: [],
            pauseTriggered: true,
            pauseEvidence: "Pause before touching production credentials",
          },
        },
      ),
    ).toEqual({
      _tag: "pause",
      reason: "Pause rule matched: requires production API credentials.",
      pauseTriggered: true,
      pauseEvidence: "Pause before touching production credentials",
    });

    expect(
      decideAutopilot(deepRoundRecord, {
        phase: "discussing",
        turn: 13,
      }),
    ).toEqual({
      _tag: "pause",
      reason: "Discussion round summary did not produce a valid plan verdict.",
      pauseTriggered: false,
    });
  });

  it("handles implementing phase revisions without low caps and adds soft repeated-blocker guidance", () => {
    const record = makeAutopilotRecord({
      phase: "implementing",
      revisionCount: 14,
      stageCount: 2,
    });

    const freshRevise = decideAutopilot(record, {
      phase: "implementing",
      report: baseReport,
      verdict: reviseVerdict,
      singleSelfReview: false,
      validIndependentReviewCount: 2,
      isFinalAudit: false,
      previousBlockers: ["Add missing TypeScript export"],
    });
    expect(freshRevise._tag).toBe("revise");
    if (freshRevise._tag === "revise") {
      expect(freshRevise.blockers).toEqual(reviseVerdict.blockers);
      expect(freshRevise.repeatedBlockerHint).toBeUndefined();
    }

    const repeatedRevise = decideAutopilot(record, {
      phase: "implementing",
      report: baseReport,
      verdict: reviseVerdict,
      singleSelfReview: false,
      validIndependentReviewCount: 1,
      isFinalAudit: false,
      previousBlockers: ["Handle null response in parser cleanly"],
    });
    expect(repeatedRevise._tag).toBe("revise");
    if (repeatedRevise._tag === "revise") {
      expect(repeatedRevise.repeatedBlockerHint).toContain("fresh approach");
    }
  });

  it("advances on partial+pass and intermediate stages, requires final audit before deliver, and enforces independent coverage on final audit", () => {
    const record = makeAutopilotRecord({
      phase: "implementing",
      initialBaseRef: "a".repeat(40),
    });

    // partial + pass => advance (never pause/stop!)
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: {
          ...baseReport,
          status: "partial",
          remainingStages: ["Finish mobile sheet"],
        },
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toEqual({
      _tag: "advance",
      reason: "Continue remaining partial work",
      nextHint: "Finish mobile sheet",
    });

    // stage pass with remaining stages => advance
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: {
          ...baseReport,
          remainingStages: ["Stage 2: UI wiring"],
        },
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toEqual({
      _tag: "advance",
      reason: passVerdict.reason,
      nextHint: "Stage 2: UI wiring",
    });

    // goalCompleted on normal review => triggers final_audit first
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: { ...baseReport, goalCompleted: true },
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toMatchObject({ _tag: "final_audit" });

    // remainingStages: [] also counts as goalCompleted and triggers final_audit first
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: { ...baseReport, remainingStages: [] },
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toMatchObject({ _tag: "final_audit" });

    // final_audit + pass + independent coverage => deliver!
    const delivered = decideAutopilot(record, {
      phase: "implementing",
      report: { ...baseReport, goalCompleted: true },
      verdict: { ...passVerdict, goalCompleted: true },
      singleSelfReview: false,
      validIndependentReviewCount: 1,
      isFinalAudit: true,
    });
    expect(delivered._tag).toBe("deliver");
    if (delivered._tag === "deliver") {
      expect(delivered.summary).toContain("All stage requirements verified.");
      expect(delivered.summary).toContain("Implemented core state machine");
    }

    // final_audit + singleSelfReview => pause (must NOT deliver without independent review!)
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: { ...baseReport, goalCompleted: true },
        verdict: { ...passVerdict, goalCompleted: true },
        singleSelfReview: true,
        validIndependentReviewCount: 0,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "pause", pauseTriggered: false });

    // final_audit where verdict explicitly sets goalCompleted: false => advance, do not deliver
    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: { ...baseReport, goalCompleted: true },
        verdict: { ...passVerdict, goalCompleted: false },
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "advance" });
  });

  it("pauses immediately on pauseTriggered (verdict or report) when a pauseRule is configured, blocked report, stale thread, or non-running record", () => {
    const record = makeAutopilotRecord({
      phase: "implementing",
      pauseRule: "Ask before changing database schema or using prod secrets",
    });

    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: { ...baseReport, pauseTriggered: true, openQuestions: ["Need prod secret"] },
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toMatchObject({
      _tag: "pause",
      pauseTriggered: true,
      pauseEvidence: "Need prod secret",
    });

    expect(
      decideAutopilot(record, {
        phase: "implementing",
        report: baseReport,
        verdict: {
          decision: "needs_human",
          reason: "Matched user pause rule.",
          blockers: [],
          pauseTriggered: true,
          pauseEvidence: "About to alter database schema",
        },
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toEqual({
      _tag: "pause",
      reason: "Matched user pause rule.",
      pauseTriggered: true,
      pauseEvidence: "About to alter database schema",
    });

    expect(
      decideAutopilot(makeAutopilotRecord({ status: "paused", pauseReason: "Manual pause" }), {
        phase: "implementing",
        report: baseReport,
        verdict: passVerdict,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toEqual({
      _tag: "pause",
      reason: "Manual pause",
      pauseTriggered: false,
    });
  });

  it("ignores stray pauseTriggered when user left pauseRule blank while still pausing on needs_human", () => {
    const noRuleDiscussing = makeAutopilotRecord({ phase: "discussing" });
    const noRuleImplementing = makeAutopilotRecord({
      phase: "implementing",
      initialBaseRef: "a".repeat(40),
    });

    // Stray pauseTriggered alongside ready/pass MUST NOT pause when pauseRule is blank
    expect(
      decideAutopilot(noRuleDiscussing, {
        phase: "discussing",
        turn: 1,
        planVerdict: {
          decision: "ready",
          reason: "Plan is ready.",
          openPoints: [],
          pauseTriggered: true,
          pauseEvidence: "Hallucinated rule",
        },
      }),
    ).toEqual({
      _tag: "launch_implementation",
      reason: "Plan is ready.",
      openPoints: [],
    });

    expect(
      decideAutopilot(noRuleDiscussing, {
        phase: "discussing",
        turn: 1,
        planVerdict: {
          decision: "needs_human",
          reason: "Need external OAuth credentials.",
          openPoints: [],
          pauseTriggered: true,
          pauseEvidence: "Hallucinated rule",
        },
      }),
    ).toEqual({
      _tag: "pause",
      reason: "Need external OAuth credentials.",
      pauseTriggered: false,
    });

    expect(
      decideAutopilot(noRuleImplementing, {
        phase: "implementing",
        report: { ...baseReport, goalCompleted: true, pauseTriggered: true },
        verdict: { ...passVerdict, goalCompleted: true, pauseTriggered: true },
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "deliver" });

    expect(
      decideAutopilot(noRuleImplementing, {
        phase: "implementing",
        report: baseReport,
        verdict: {
          decision: "needs_human",
          reason: "Need product choice.",
          blockers: [],
          pauseTriggered: true,
          pauseEvidence: "Hallucinated rule",
        },
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: false,
      }),
    ).toEqual({
      _tag: "pause",
      reason: "Need product choice.",
      pauseTriggered: false,
    });

    // evaluateStageReviewVerdict with hasPauseRule: false also ignores stray pauseTriggered
    expect(
      evaluateStageReviewVerdict({
        report: { ...baseReport, pauseTriggered: true },
        verdict: { ...passVerdict, pauseTriggered: true },
        singleSelfReview: false,
        autoRevisionCount: 0,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
        hasPauseRule: false,
      }),
    ).toEqual({ outcome: "await_human" });

    expect(
      evaluateStageReviewVerdict({
        report: baseReport,
        verdict: {
          decision: "needs_human",
          reason: "Need external key.",
          blockers: [],
          pauseTriggered: true,
        },
        singleSelfReview: false,
        autoRevisionCount: 0,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
        hasPauseRule: false,
      }),
    ).toEqual({ outcome: "await_human", autoStopReason: "needs_human" });

    // Summary prompts omit pauseTriggered / pauseEvidence when no pauseRule is active
    const planPromptNoRule = buildDiscussionSummaryPrompt({
      question: "Converge",
      replies: [{ author: "Codex", pass: 0, text: "Ready." }],
      planVerdict: { hostLanguageSample: "Build X" },
    });
    expect(planPromptNoRule).not.toContain("pauseTriggered");
    expect(planPromptNoRule).not.toContain("pauseEvidence");

    const stagePromptNoRule = buildDiscussionSummaryPrompt({
      question: "Review",
      replies: [{ author: "Claude", pass: 0, text: "Looks good." }],
      stageVerdict: {
        hostLanguageSample: "Build X",
        requiresVerdict: true,
        autopilotMode: true,
        isFinalAudit: true,
      },
    });
    expect(stagePromptNoRule).not.toContain("pauseTriggered");
    expect(stagePromptNoRule).not.toContain("pauseEvidence");
  });
});

describe("verdict parsing and evaluation", () => {
  it("parses plan-verdict fences, JSON fallback, and fails closed on conflicts or untagged fences", () => {
    const parsed = parsePlanVerdictSummaryResult(
      [
        "### Alignment",
        "- Core architecture agreed.",
        "",
        "```plan-verdict",
        JSON.stringify({
          decision: "ready",
          reason: "Ready to implement.",
          openPoints: ["Verify mobile spacing"],
          pauseTriggered: false,
        }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(parsed?.markdown).toBe("### Alignment\n- Core architecture agreed.");
    expect(parsed?.planVerdict).toEqual({
      decision: "ready",
      reason: "Ready to implement.",
      openPoints: ["Verify mobile spacing"],
      pauseTriggered: false,
    });

    const jsonFallback = parsePlanVerdictSummaryResult(
      [
        "Need one more round.",
        "",
        "```json",
        JSON.stringify({
          decision: "continue",
          reason: "Need consensus on persistence.",
          openPoints: ["Choose KV prefix"],
        }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(jsonFallback?.planVerdict?.decision).toBe("continue");

    const normalJson = parsePlanVerdictSummaryResult(
      ["Example:", "", "```json", '{"port": 3774}', "```"].join("\n"),
      SUMMARY_BY,
    );
    expect(normalJson?.planVerdict).toBeUndefined();
    expect(normalJson?.markdown).toContain('{"port": 3774}');

    const conflicting = parsePlanVerdictSummaryResult(
      [
        "Summary.",
        "",
        "```plan-verdict",
        JSON.stringify({ decision: "ready", reason: "Go", openPoints: [] }),
        "```",
        "",
        "```json",
        JSON.stringify({ decision: "needs_human", reason: "Stop", openPoints: [] }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(conflicting?.planVerdict).toBeUndefined();

    const untagged = parsePlanVerdictSummaryResult(
      [
        "Example:",
        "",
        "```",
        JSON.stringify({ decision: "ready", reason: "Go", openPoints: [] }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(untagged?.planVerdict).toBeUndefined();
  });

  it("parses extended autopilot stage-verdict fields while preserving conflict safety", () => {
    const parsed = parseStageReviewSummaryResult(
      [
        "Final audit passed across all requirements.",
        "",
        "```stage-verdict",
        JSON.stringify({
          decision: "pass",
          reason: "Complete end-to-end verification passed.",
          blockers: [],
          goalCompleted: true,
          pauseTriggered: false,
        }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(parsed?.stageVerdict).toEqual({
      decision: "pass",
      reason: "Complete end-to-end verification passed.",
      blockers: [],
      goalCompleted: true,
      pauseTriggered: false,
    });

    const paused = parseStageReviewSummaryResult(
      [
        "Pause rule matched.",
        "",
        "```stage-verdict",
        JSON.stringify({
          decision: "needs_human",
          reason: "Triggered pause rule.",
          blockers: [],
          pauseTriggered: true,
          pauseEvidence: "Migration drops column users.legacy_token",
        }),
        "```",
      ].join("\n"),
      SUMMARY_BY,
    );
    expect(paused?.stageVerdict?.pauseTriggered).toBe(true);
    expect(paused?.stageVerdict?.pauseEvidence).toBe("Migration drops column users.legacy_token");
  });

  it("keeps manual evaluateStageReviewVerdict unchanged while applying autopilot rules when autopilotMode is true", () => {
    const partialReport: DiscussionStageReport = { ...baseReport, status: "partial" };

    // Manual mode unchanged
    expect(
      evaluateStageReviewVerdict({
        report: partialReport,
        verdict: passVerdict,
        singleSelfReview: false,
        incompleteCoverage: false,
        autoRevisionCount: 0,
        maxAutoRevisions: 2,
        stale: false,
      }),
    ).toEqual({ outcome: "await_human", autoStopReason: "partial_passed" });
    expect(
      evaluateStageReviewVerdict({
        report: baseReport,
        verdict: reviseVerdict,
        singleSelfReview: true,
        incompleteCoverage: true,
        autoRevisionCount: 3,
        maxAutoRevisions: 2,
        stale: false,
      }),
    ).toEqual({ outcome: "await_human", autoStopReason: "single_self_review" });

    // Autopilot mode: no stop on partial+pass, incompleteCoverage, singleSelfReview during revise, or > maxAutoRevisions
    expect(
      evaluateStageReviewVerdict({
        report: partialReport,
        verdict: passVerdict,
        singleSelfReview: false,
        incompleteCoverage: true,
        validIndependentReviewCount: 2,
        autoRevisionCount: 0,
        maxAutoRevisions: 2,
        stale: false,
        autopilotMode: true,
      }),
    ).toEqual({ outcome: "await_human" });

    expect(
      evaluateStageReviewVerdict({
        report: baseReport,
        verdict: reviseVerdict,
        singleSelfReview: true,
        incompleteCoverage: true,
        validIndependentReviewCount: 0,
        autoRevisionCount: 10,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
      }),
    ).toEqual({ outcome: "auto_revise" });

    // Autopilot final audit blocks delivery if singleSelfReview or 0 independent reviewers, allows >= 1 independent even with incompleteCoverage
    expect(
      evaluateStageReviewVerdict({
        report: baseReport,
        verdict: passVerdict,
        singleSelfReview: true,
        incompleteCoverage: true,
        validIndependentReviewCount: 0,
        autoRevisionCount: 0,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
        isFinalAudit: true,
      }),
    ).toEqual({ outcome: "await_human", autoStopReason: "single_self_review" });

    expect(
      evaluateStageReviewVerdict({
        report: baseReport,
        verdict: passVerdict,
        singleSelfReview: false,
        incompleteCoverage: true,
        validIndependentReviewCount: 1,
        autoRevisionCount: 0,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
        isFinalAudit: true,
      }),
    ).toEqual({ outcome: "await_human" });

    // Pause rule triggered => pause_rule_triggered
    expect(
      evaluateStageReviewVerdict({
        report: { ...baseReport, pauseTriggered: true },
        verdict: passVerdict,
        singleSelfReview: false,
        autoRevisionCount: 0,
        maxAutoRevisions: 3,
        stale: false,
        autopilotMode: true,
      }),
    ).toEqual({ outcome: "await_human", autoStopReason: "pause_rule_triggered" });
  });
});

describe("prompts, coverage, and cohort tracking", () => {
  it("builds autopilot summary prompts, stage notes, coverage timeout classification, and helper prompts", () => {
    const planPrompt = buildDiscussionSummaryPrompt({
      question: "Continue discussion",
      replies: [{ author: "Codex", pass: 0, text: "Let's use SQLite steps." }],
      planVerdict: {
        hostLanguageSample: "请实现自动讨论闭环",
        pauseRule: "Pause before dropping tables",
      },
    });
    expect(planPrompt).toContain("```plan-verdict");
    expect(planPrompt).toContain("<trusted_user_pause_rule>");
    expect(planPrompt).toContain("Pause before dropping tables");

    const finalAuditSummaryPrompt = buildDiscussionSummaryPrompt({
      question: "Final audit",
      replies: [{ author: "Claude", pass: 0, text: "Verified end-to-end." }],
      stageVerdict: {
        hostLanguageSample: "Build feature X",
        requiresVerdict: true,
        autopilotMode: true,
        isFinalAudit: true,
        pauseRule: "Ask before changing auth scopes",
      },
    });
    expect(finalAuditSummaryPrompt).toContain("FINAL INDEPENDENT DELIVERY AUDIT");
    expect(finalAuditSummaryPrompt).toContain("goalCompleted");
    expect(finalAuditSummaryPrompt).toContain("<trusted_user_pause_rule>");
    expect(finalAuditSummaryPrompt).toContain("environment or hardware limits");
    expect(finalAuditSummaryPrompt).toContain("do NOT override a reviewer pass");

    const coverage = discussionReviewCoverage(
      {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "Review",
        models: [{ model: "a" }, { model: "b" }],
      },
      [
        { name: "Codex", instanceId: PROVIDER_A, model: "a" },
        { name: "Claude", instanceId: PROVIDER_A, model: "b" },
      ],
      new Set([0]),
      new Map([[1, "the agent's turn was stopped: it was not done after 10m"]]),
    );
    expect(coverage.completed).toBe(1);
    expect(coverage.members[1]).toEqual({
      member: 1,
      name: "Claude",
      status: "missing",
      reason: "timed out",
    });

    const autopilotNote = formatStageReviewPromptNote(
      { stage: "Stage 1", focus: "Core engine" },
      { allowAutonomousMilestones: true, pauseRule: "Ask before editing auth" },
    );
    expect(autopilotNote).toContain("You own milestone pacing");
    expect(autopilotNote).toContain("<trusted_user_pause_rule>");
    expect(formatStageReviewPromptNote({ stage: "Stage 1" })).toContain(
      "stop before starting subsequent stages",
    );

    expect(formatTrustedPauseRuleBlock("   ")).toBeNull();
    expect(detectRepeatedBlockerHint(["Fix parser bug"], ["Fix parser bug"])).toBeDefined();
    expect(
      formatAutopilotContinueDiscussionPrompt({
        openPoints: ["Pick error format"],
        roundNumber: 3,
        pauseRule: "Ask before shipping breaking API",
      }),
    ).toContain("Pick error format");
    expect(
      formatAutopilotKickoffPrompt({
        discussionRef: { environmentId: ENV_LOCAL, runId: "run-1" },
        discussionTitle: "Autopilot",
        originalQuestion: "Build X",
      }).text,
    ).toContain("Build X");
    expect(
      formatAutopilotAdvancePrompt({
        runId: "run-1",
        reviewTurn: 2,
        stageNumber: 2,
        completedStage: "Stage 1",
        originalQuestion: "Build X",
      }),
    ).toContain("Stage 2");
    expect(formatAutopilotCollectReportPrompt({ stage: "Stage 1", attempt: 1 })).toContain(
      "t3_submit_output",
    );
    expect(formatAutopilotFinalAuditQuestion({ originalQuestion: "Build X" })).toContain(
      "Final independent delivery audit",
    );
    expect(
      formatAutopilotRevisePrompt({
        runId: "run-1",
        reviewTurn: 3,
        stage: "Stage 1",
        revisionIndex: 4,
        verdict: reviseVerdict,
        repeatedBlockerHint: "Try a fresh strategy.",
        pauseRule: "Pause before schema drops",
      }),
    ).toContain("Try a fresh strategy.");
  });

  it("includes subordinate system collect_report runs in the parent cohort without masking user steers or cross-stage runs", () => {
    const run1 = RunId.make("run:impl:1");
    const collectRun = RunId.make("run:collect:2");
    const otherStageRun = RunId.make("run:impl:3");
    const otherCollectRun = RunId.make("run:collect:4");
    const collectMsgId = stageReviewCollectReportMessageId({
      parentRunId: run1,
      reviewId: "review-1",
      attempt: 1,
    });
    expect(parseStageReviewCollectReportParentRunId(collectMsgId)).toBe(run1);

    const makeRun = (id: RunId, ordinal: number) => ({
      id,
      ordinal,
      status: "completed" as const,
      startedAt: DateTime.makeUnsafe("2026-12-21T00:00:00.000Z"),
      completedAt: DateTime.makeUnsafe(`2026-12-21T00:0${ordinal}:00.000Z`),
      restartContinuationOfRunId: undefined,
      usageLimitContinuationOfRunId: undefined,
    });

    const runs = [makeRun(run1, 1), makeRun(collectRun, 2)];
    const messages = [
      {
        id: MessageId.make("message:discussion-impl:1"),
        role: "user" as const,
        runId: run1,
        createdBy: "system" as const,
        delegatedCompletion: undefined,
        notification: undefined,
        scheduledTaskId: undefined,
      },
      {
        id: collectMsgId,
        role: "user" as const,
        runId: collectRun,
        createdBy: "system" as const,
        delegatedCompletion: undefined,
        notification: undefined,
        scheduledTaskId: undefined,
      },
    ];

    const cohort = collectImplementationRunCohort({
      runs,
      messages,
      implementationRunId: run1,
    });
    expect(cohort.has(run1)).toBe(true);
    expect(cohort.has(collectRun)).toBe(true);

    // Subordinate collect_report run does NOT trigger interference when settling on collectRun
    expect(
      hasIndependentRunOrUserSteerSinceAnchor({
        runs,
        messages,
        implementationRunId: run1,
        settledRunId: collectRun,
      }),
    ).toBe(false);

    // A later stage's collect_report run belongs ONLY to otherStageRun, NOT run1
    const otherCollectMsgId = stageReviewCollectReportMessageId({
      parentRunId: otherStageRun,
      reviewId: "review-2",
      attempt: 1,
    });
    const crossStageCohort = collectImplementationRunCohort({
      runs: [...runs, makeRun(otherStageRun, 3), makeRun(otherCollectRun, 4)],
      messages: [
        ...messages,
        {
          id: otherCollectMsgId,
          role: "user" as const,
          runId: otherCollectRun,
          createdBy: "system" as const,
          delegatedCompletion: undefined,
          notification: undefined,
          scheduledTaskId: undefined,
        },
      ],
      implementationRunId: run1,
    });
    expect(crossStageCohort.has(otherStageRun)).toBe(false);
    expect(crossStageCohort.has(otherCollectRun)).toBe(false);

    // A user-authored message spoofing the collect prefix MUST NOT join the cohort
    const forgedMessages = [messages[0]!, { ...messages[1]!, createdBy: "user" as const }];
    expect(
      hasIndependentRunOrUserSteerSinceAnchor({
        runs,
        messages: forgedMessages,
        implementationRunId: run1,
        settledRunId: run1,
      }),
    ).toBe(true);

    // Failed anchor is rejected for unattended auto-revise, but permitted when user explicitly resumes.
    const failedRun = { ...makeRun(run1, 1), status: "failed" as const };
    expect(
      hasIndependentRunOrUserSteerSinceAnchor({
        runs: [failedRun],
        messages: [messages[0]!],
        implementationRunId: run1,
        settledRunId: run1,
      }),
    ).toBe(true);
    expect(
      hasIndependentRunOrUserSteerSinceAnchor({
        runs: [failedRun],
        messages: [messages[0]!],
        implementationRunId: run1,
        settledRunId: run1,
        allowTerminalNonCompletedAnchor: true,
      }),
    ).toBe(false);
    expect(
      hasIndependentRunOrUserSteerSinceAnchor({
        runs: [failedRun, makeRun(otherStageRun, 2)],
        messages: [messages[0]!],
        implementationRunId: run1,
        settledRunId: run1,
        allowTerminalNonCompletedAnchor: true,
      }),
    ).toBe(true);
  });
});

const makeDiscussionTestRuntime = Effect.fn("makeDiscussionTestRuntime")(function* (
  extraLayers: Layer.Layer<never> = Layer.empty,
) {
  type Started = Parameters<WorkflowAgents["Service"]["start"]>[0];
  const starts = yield* Queue.unbounded<Started>();
  const turns = new Map<string, Deferred.Deferred<AgentResult>>();
  const stopImmediately = new Set<string>();
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-discussion-autopilot-" });
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowStepMessageMigration),
    ),
    database,
  );
  const agents = WorkflowAgents.of({
    retainMaterials: (_runId, materials) => Effect.succeed({ materials, release: Effect.void }),
    start: (input) =>
      Effect.gen(function* () {
        turns.set(input.key, yield* Deferred.make<AgentResult>());
        yield* Queue.offer(starts, input);
        return {
          threadId: input.thread ?? `thread-${input.origin.step}`,
          turnId: input.key,
        };
      }),
    result: ({ turnId }) => Deferred.await(turns.get(turnId)!),
    interrupt: ({ turnId }) =>
      Effect.gen(function* () {
        if (turnId && stopImmediately.has(turnId)) {
          yield* Deferred.succeed(turns.get(turnId)!, {
            ending: "stopped",
            detail: "interrupted",
            reply: "",
          });
        }
        return "stopped" as const;
      }),
  });
  const sessionId = AuthSessionId.make("session-ap-test");
  const callerAuth = {
    sessionId,
    subject: "user-ap-test",
    scopes: [AuthOrchestrationOperateScope],
  } as const;
  const mockAuthSessions = Layer.succeed(AuthSessions.AuthSessionRepository, {
    getById: ({ sessionId: requestedId }: { readonly sessionId: AuthSessionId }) =>
      Effect.succeed(
        requestedId === sessionId
          ? Option.some({
              sessionId,
              subject: "user-ap-test",
              scopes: [AuthOrchestrationOperateScope],
              method: "browser-session-cookie",
              client: {
                label: null,
                ipAddress: null,
                userAgent: null,
                deviceType: "desktop",
                os: "windows",
                browser: null,
              },
              issuedAt: DateTime.makeUnsafe("2026-06-01T00:00:00.000Z"),
              expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
              lastConnectedAt: null,
              revokedAt: null,
            })
          : Option.none(),
      ),
  } as unknown as AuthSessions.AuthSessionRepository["Service"]);
  const mockProjects = Layer.succeed(ProjectService.ProjectService, {
    listProjects: Effect.succeed([
      {
        id: ProjectId.make("proj-1"),
        title: "Project 1",
        workspaceRoot: home,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
        deletedAt: null,
      },
    ]),
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === ProjectId.make("proj-1")
          ? Option.some({
              id: ProjectId.make("proj-1"),
              title: "Project 1",
              workspaceRoot: home,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-06-01T00:00:00.000Z",
              updatedAt: "2026-06-01T00:00:00.000Z",
              deletedAt: null,
            })
          : Option.none(),
      ),
  } as unknown as ProjectService.ProjectService["Service"]);
  const mockTaskFolders = Layer.succeed(TaskFolders.TaskFolders, {
    plan: () => Effect.succeed(null),
  } as unknown as TaskFolders.TaskFolders["Service"]);
  const runtime = WorkflowEngine.layer([discussion]).pipe(
    Layer.provide(extraLayers),
    Layer.provide(Layer.succeed(WorkflowAgents, agents)),
    Layer.provide(mockAuthSessions),
    Layer.provide(mockProjects),
    Layer.provide(mockTaskFolders),
    Layer.provide(database),
    Layer.provide(NodeCrypto.layer),
  );
  const take = (count: number) =>
    Effect.map(
      Effect.forEach(Array.from({ length: count }), () => Queue.take(starts)),
      (values) => values.toSorted((a, b) => a.origin.step.localeCompare(b.origin.step)),
    );
  const end = (input: Started, reply: string, ending: AgentResult["ending"] = "completed") =>
    Deferred.succeed(turns.get(input.key)!, { ending, detail: ending, reply });
  return { runtime, database, home, starts, take, end, stopImmediately, callerAuth };
});

const fourMembers = [
  { name: "Codex", instanceId: PROVIDER_A, model: "gpt-5.4" },
  { name: "Claude", instanceId: PROVIDER_A, model: "claude-sonnet" },
  { name: "Gemini", instanceId: PROVIDER_A, model: "gemini-pro" },
  { name: "Cursor", instanceId: PROVIDER_A, model: "cursor-fast" },
] as const;

it.effect(
  "long-running member survives past 10 minutes and isolated single-member stop does not stop a 4-member round",
  () =>
    Effect.gen(function* () {
      const { runtime, starts, take, end } = yield* makeDiscussionTestRuntime();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: "a".repeat(40),
            question: "Design the caching layer",
            mode: "chat",
            participants: [...fourMembers],
            chat: {
              visibility: "public",
              recipients: [0, 1, 2, 3],
              automatic: true,
              followUps: 1,
              autoSummarize: 0,
              quotes: [],
            },
          },
          { idempotencyKey: "timeout-isolation-4-members" },
        );

        const pass0 = yield* take(4);
        // 3 healthy members finish; member 3 keeps running well past 10 minutes.
        yield* end(pass0[0]!, "Use LRU in memory.");
        yield* end(pass0[1]!, "Add bounded TTL eviction.");
        yield* end(pass0[2]!, "Expose hit-rate metrics.");

        yield* TestClock.adjust("15 minutes");
        yield* Effect.yieldNow;
        const afterFifteenMinutes = yield* workflows.get(runId);
        const slowMemberStep = afterFifteenMinutes.steps.find(
          (step) => step.name === "reply-0-0-3",
        );
        assert.equal(slowMemberStep?.status, "running");
        assert.equal(yield* Queue.size(starts), 0);

        // Single-thread interruption without discussionStopKey isolates only member 3.
        yield* end(pass0[3]!, "", "stopped");

        // Follow-up pass 1 continues among the 3 healthy members.
        const followUp = yield* Queue.take(starts);
        assert.isTrue(followUp.origin.step.startsWith("reply-0-1-"));
        assert.notEqual(followUp.origin.step, "reply-0-1-3");
        yield* end(followUp, "[[PASS]]");

        // Round summary MUST still run with the 3 healthy members' replies and also survive past 10 minutes.
        const summaryStart = yield* Queue.take(starts);
        assert.equal(summaryStart.origin.step, "summary-0");
        assert.include(summaryStart.prompt, "Use LRU in memory.");
        assert.include(summaryStart.prompt, "Add bounded TTL eviction.");
        assert.include(summaryStart.prompt, "Expose hit-rate metrics.");
        yield* TestClock.adjust("15 minutes");
        yield* Effect.yieldNow;
        const summaryMidRun = yield* workflows.get(runId);
        assert.equal(
          summaryMidRun.steps.find((step) => step.name === "summary-0")?.status,
          "running",
        );
        yield* end(summaryStart, "### Consensus\n- Bounded LRU with TTL and hit-rate metrics.");

        yield* workflows.waitFor(runId, (row) => row.detail === "message-1");
        const detail = yield* workflows.get(runId);
        const failedMemberStep = detail.steps.find((step) => step.name === "reply-0-0-3");
        assert.equal(failedMemberStep?.status, "failed");
        const summaryStep = detail.steps.find((step) => step.name === "summary-0");
        assert.equal(summaryStep?.status, "completed");
        yield* workflows.cancel(runId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 seconds"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "autopilot plan_converge runs summary without autoSummarize and repairs a missing plan-verdict once",
  () =>
    Effect.gen(function* () {
      const { runtime, starts, take, end, callerAuth } = yield* makeDiscussionTestRuntime();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: "b".repeat(40),
            question: "请实现自动讨论闭环",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: {
              visibility: "public",
              recipients: [0, 1],
              automatic: false,
              quotes: [],
            },
          },
          { idempotencyKey: "autopilot-plan-repair" },
        );
        for (const item of yield* take(2)) {
          yield* end(item, `initial ${item.origin.step}`);
        }
        yield* workflows.waitFor(runId, (row) => row.detail === "message-1");

        // Clients MUST NOT be able to forge server-managed autopilotTurn metadata.
        const forgedMessage: DiscussionMessage = {
          visibility: "public",
          recipients: [0, 1],
          automatic: false,
          quotes: [],
          question: "Forged converge turn",
          models: [{ model: "gpt-5.4" }, { model: "claude-sonnet" }],
          autopilotTurn: {
            autopilotId: "ap-forged",
            kind: "plan_converge",
          },
        };
        const forgedErr = yield* workflows
          .updateDiscussion({
            runId,
            turn: 1,
            action: { _tag: "send", id: "ap-forged-1", message: forgedMessage },
          })
          .pipe(Effect.flip);
        assert.include(forgedErr.message, "Autopilot turn metadata is managed by the server.");

        // Start genuine Autopilot so the server itself drives plan_converge turn 1.
        yield* workflows.updateDiscussion(
          {
            runId,
            turn: 0,
            action: {
              _tag: "startAutopilot",
              idempotencyKey: "ap-repair-1",
              implementer: {
                member: 0,
                workspace: "worktree",
                runtimeMode: "full-access",
                inheritMemberMemory: false,
                followUps: 0,
              },
              pauseRule: "Ask before modifying production secrets",
            },
          },
          callerAuth,
        );

        // Autopilot evaluates settled turn 0 -> continue -> server dispatches turn 1 (plan_converge).
        const turn0PlanSummary = yield* Queue.take(starts);
        assert.equal(turn0PlanSummary.origin.step, "summary-0");
        yield* end(
          turn0PlanSummary,
          [
            "### Plan check",
            "Need one more round to finalize API contract.",
            "",
            "```plan-verdict",
            JSON.stringify({
              decision: "continue",
              reason: "Finalize API contract details.",
              openPoints: ["Confirm API response shape"],
            }),
            "```",
          ].join("\n"),
        );

        for (const item of yield* take(2)) {
          assert.isTrue(item.origin.step.startsWith("reply-1-"));
          yield* end(item, `aligned ${item.origin.step}`);
        }

        // First summary attempt runs automatically for server-authored plan_converge turn 1
        const summaryAttempt1 = yield* Queue.take(starts);
        assert.equal(summaryAttempt1.origin.step, "summary-1");
        assert.include(summaryAttempt1.prompt, "```plan-verdict");
        assert.include(summaryAttempt1.prompt, "Ask before modifying production secrets");
        // Format slip: forgot the trailing ```plan-verdict fence
        yield* end(summaryAttempt1, "### Summary\nWe agreed on the design.");

        // Engine automatically issues 1 corrective format-repair retry on the same summary thread!
        const summaryRepair = yield* Queue.take(starts);
        assert.equal(summaryRepair.origin.step, "summary-1");
        assert.equal(summaryRepair.thread, "thread-summary-1");
        assert.include(summaryRepair.prompt, "```plan-verdict");
        yield* end(
          summaryRepair,
          [
            "### Summary",
            "We agreed on the design.",
            "",
            "```plan-verdict",
            JSON.stringify({
              decision: "ready",
              reason: "Design is ready for implementation.",
              openPoints: [],
            }),
            "```",
          ].join("\n"),
        );

        yield* workflows.waitFor(runId, (row) => row.detail === "message-2");
        const detail = yield* workflows.get(runId);
        const summaryStep = detail.steps.find((step) => step.name === "summary-1");
        assert.equal(summaryStep?.status, "completed");
        expect(summaryStep?.result).toMatchObject({
          evaluatedPauseRule: "Ask before modifying production secrets",
          planVerdict: {
            decision: "ready",
            reason: "Design is ready for implementation.",
            openPoints: [],
          },
        });
        yield* workflows.cancel(runId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

it.effect(
  "cloneRetainedStageReviewScreenshots preserves sanitized original filenames and rejects traversal",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-clone-screenshots-",
      });
      const id1 = "workflow-abc12345-1111-4111-8111-111111111111-png";
      const id2 = "workflow-abc12345-2222-4222-8222-222222222222-png";
      const id3 = "workflow-abc12345-3333-4333-8333-333333333333-png";
      const id4 = "workflow-abc12345-4444-4444-8444-444444444444-png";
      for (const id of [id1, id2, id3, id4]) {
        yield* fileSystem.writeFile(path.join(attachmentsDir, `${id}.png`), ONE_PIXEL_PNG);
      }

      const cloned = yield* cloneRetainedStageReviewScreenshots([
        { id: id1, name: "shelf.png" },
        { id: id2, name: "nested/dir/bookmark.png" },
        { id: id3, name: "../../etc/passwd" },
        id4,
      ]).pipe(
        Effect.provideService(ServerConfig, {
          attachmentsDir,
        } as ServerConfig["Service"]),
      );

      expect(cloned).toHaveLength(4);
      expect(cloned[0]?.name).toBe("shelf.png");
      expect(cloned[1]?.name).toBe("bookmark.png");
      expect(cloned[2]?.name).toBe(`${id3}.png`);
      expect(cloned[3]?.name).toBe(`${id4}.png`);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "pre-send input-limit failures emit structured reasonCode and char counts in budget helper and discussion delivery step",
  () =>
    Effect.gen(function* () {
      const zeroBudget = buildBudgetedDiscussionCatchUpPrompt({
        allowedScope: "public",
        priorRecords: [],
        currentTurn: 0,
        currentEntries: [{ author: "user", text: "Hello" }],
        currentQuoted: [],
        reviewPrefix: null,
        isStageReview: false,
        isolated: false,
        includeHistory: false,
        pass: 0,
        followUps: undefined,
        summariesByTurn: new Map(),
        historyDocument: null,
        historyAttachmentName: null,
        maxBriefChars: 0,
      });
      expect(zeroBudget).toMatchObject({
        ok: false,
        reasonCode: "input_limit_exceeded",
        limitChars: 0,
        maxInputChars: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
      });

      const overBudget = buildBudgetedDiscussionCatchUpPrompt({
        allowedScope: "public",
        priorRecords: [],
        currentTurn: 0,
        currentEntries: [{ author: "user", text: "X".repeat(500) }],
        currentQuoted: [],
        reviewPrefix: null,
        isStageReview: false,
        isolated: false,
        includeHistory: false,
        pass: 0,
        followUps: undefined,
        summariesByTurn: new Map(),
        historyDocument: null,
        historyAttachmentName: null,
        maxBriefChars: 200,
      });
      expect(overBudget).toMatchObject({
        ok: false,
        reasonCode: "input_limit_exceeded",
        limitChars: 200,
        maxInputChars: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
      });
      if (!overBudget.ok) {
        expect(overBudget.actualChars).toBeGreaterThan(200);
      }

      const { runtime } = yield* makeDiscussionTestRuntime();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: "c".repeat(40),
            question: "Y".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 50),
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: {
              visibility: "public",
              recipients: [0, 1],
              automatic: false,
              quotes: [],
            },
          },
          { idempotencyKey: "structured-pre-send-input-limit" },
        );
        yield* workflows.waitFor(runId, (row) => row.detail === "message-1");
        const detail = yield* workflows.get(runId);
        const deliveryStep = detail.steps.find((step) => step.name === "delivery-0");
        expect(deliveryStep?.status).toBe("completed");
        expect(deliveryStep?.result).toMatchObject({
          turn: 0,
          members: {
            "0": {
              mode: "failed_pre_send",
              reasonCode: "input_limit_exceeded",
              limitChars: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
              maxInputChars: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
            },
          },
        });
        const member0 = (
          deliveryStep?.result as {
            readonly members?: Record<string, { readonly actualChars?: number }>;
          } | null
        )?.members?.["0"];
        expect(member0?.actualChars).toBeGreaterThan(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
        yield* workflows.cancel(runId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

describe("P0-2 unified final-delivery acceptance and goal completion", () => {
  const baseSha = "1111111111111111111111111111111111111111";
  const otherSha = "2222222222222222222222222222222222222222";
  const snapSha = "3333333333333333333333333333333333333333";
  const implRunId = RunId.make("run:impl:1");
  const settledRunId = RunId.make("run:impl:2");

  const validAutopilot = makeAutopilotRecord({
    phase: "implementing",
    initialBaseRef: baseSha,
    activeReviewId: "review-final",
  });

  const validReview: DiscussionStageReviewRecord = {
    reviewId: "review-final",
    autopilotId: "ap-1",
    isFinalAudit: true,
    threadId: ThreadId.make("thread:impl:1"),
    implementationRunId: implRunId,
    settledRunId,
    stage: "Final delivery audit",
    followUps: 2,
    status: "awaiting_confirmation",
    snapshotOid: snapSha,
    preparedCompareBase: baseSha,
    report: { ...baseReport, goalCompleted: true, remainingStages: [] },
    verdict: { ...passVerdict, goalCompleted: true },
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
  };

  it("enforces contradictory completion checks and explicit goalCompleted on final audit while keeping intermediate fields optional", () => {
    expect(
      isAutopilotGoalCompleted({
        report: baseReport,
        verdict: passVerdict,
        isFinalAudit: false,
      }),
    ).toBe(false);
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, remainingStages: [] },
        verdict: passVerdict,
        isFinalAudit: false,
      }),
    ).toBe(true);
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: true },
        verdict: passVerdict,
        isFinalAudit: false,
      }),
    ).toBe(true);

    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: true, remainingStages: ["Finish docs"] },
        verdict: { ...passVerdict, goalCompleted: true },
        isFinalAudit: true,
      }),
    ).toBe(false);
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, status: "partial", goalCompleted: true },
        verdict: { ...passVerdict, goalCompleted: true },
        isFinalAudit: true,
      }),
    ).toBe(false);
    // R2 P0-1: report.goalCompleted === false + verdict.goalCompleted === true (even with remainingStages omitted) is contradictory
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: false },
        verdict: { ...passVerdict, goalCompleted: true },
        isFinalAudit: true,
      }),
    ).toBe(false);
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: false },
        verdict: { ...passVerdict, goalCompleted: true },
        isFinalAudit: false,
      }),
    ).toBe(false);

    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: true, remainingStages: [] },
        verdict: passVerdict,
        isFinalAudit: true,
      }),
    ).toBe(false);
    expect(
      isAutopilotGoalCompleted({
        report: { ...baseReport, goalCompleted: true, remainingStages: [] },
        verdict: { ...passVerdict, goalCompleted: true },
        isFinalAudit: true,
      }),
    ).toBe(true);

    expect(
      decideAutopilot(validAutopilot, {
        phase: "implementing",
        reviewId: "review-final",
        report: { ...baseReport, goalCompleted: true, remainingStages: [] },
        verdict: passVerdict,
        snapshotOid: snapSha,
        actualCompareBase: baseSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "final_audit" });

    expect(
      decideAutopilot(validAutopilot, {
        phase: "implementing",
        reviewId: "review-final",
        report: { ...baseReport, goalCompleted: false },
        verdict: { ...passVerdict, goalCompleted: true },
        snapshotOid: snapSha,
        actualCompareBase: baseSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "final_audit" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: validAutopilot,
        review: {
          ...validReview,
          report: { ...baseReport, goalCompleted: false },
          verdict: { ...passVerdict, goalCompleted: true },
        },
        actualCompareBase: baseSha,
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toMatchObject({
      accepted: false,
      action: "re_audit",
      code: "contradictory_completion_evidence",
    });

    expect(
      decideAutopilot(validAutopilot, {
        phase: "implementing",
        reviewId: "review-final",
        report: { ...baseReport, goalCompleted: true, remainingStages: ["Polish UX"] },
        verdict: { ...passVerdict, goalCompleted: true },
        snapshotOid: snapSha,
        actualCompareBase: baseSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "advance", nextHint: "Polish UX" });
  });

  it("checks the entire final-delivery acceptance checklist consistently", () => {
    const baseInput = {
      autopilot: validAutopilot,
      review: validReview,
      expectedReviewId: "review-final",
      expectedRunId: settledRunId,
      actualCompareBase: baseSha,
      actualSnapshotOid: snapSha,
      singleSelfReview: false,
      validIndependentReviewCount: 2,
      hasNewerImplementationRun: false,
      hasNewerPublicDiscussion: false,
      hasLiveCohortWork: false,
    };

    expect(evaluateAutopilotFinalDeliveryAcceptance(baseInput)).toEqual({
      accepted: true,
      action: "deliver",
    });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autopilotId: "ap-other" },
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "autopilot_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        expectedReviewId: "review-newer",
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "review_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        expectedRunId: RunId.make("run:other"),
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "run_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        actualCompareBase: null,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "compare_base_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        actualCompareBase: otherSha,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "compare_base_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        actualSnapshotOid: null,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "missing_snapshot" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, stale: true },
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "stale_snapshot" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "single_self_review" },
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "single_self_review" });

    expect(
      decideAutopilot(validAutopilot, {
        phase: "implementing",
        reviewId: "review-final",
        report: { ...baseReport, goalCompleted: true, remainingStages: [] },
        verdict: { ...passVerdict, goalCompleted: true },
        snapshotOid: snapSha,
        actualCompareBase: baseSha,
        singleSelfReview: true,
        validIndependentReviewCount: 0,
        isFinalAudit: true,
        stopReason: "single_self_review",
      }),
    ).toMatchObject({ _tag: "pause", pauseTriggered: false });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "authorization_changed" },
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "unsafe_stop_reason" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        singleSelfReview: true,
        validIndependentReviewCount: 0,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "single_self_review" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        hasNewerImplementationRun: true,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "newer_implementation_run" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        hasNewerPublicDiscussion: true,
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "newer_public_discussion" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        hasLiveCohortWork: true,
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "live_cohort_work" });

    // R2 P1-2: confirmedPauseReasons permits user-confirmed pause_rule_triggered / needs_human on valid final audit
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "pause_rule_triggered" },
        confirmedPauseReasons: ["pause_rule_triggered"],
      }),
    ).toEqual({ accepted: true, action: "deliver" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "needs_human" },
        confirmedPauseReasons: ["needs_human"],
      }),
    ).toEqual({ accepted: true, action: "deliver" });

    // Without confirmation, pause_rule_triggered / needs_human still pause
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "pause_rule_triggered" },
      }),
    ).toMatchObject({ accepted: false, action: "pause", code: "unsafe_stop_reason" });

    // confirmedPauseReasons MUST NEVER bypass single_self_review, incomplete_coverage, verdict_unavailable, or report_blocked
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "single_self_review" },
        confirmedPauseReasons: ["single_self_review", "pause_rule_triggered"],
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "single_self_review" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "verdict_unavailable" },
        confirmedPauseReasons: ["verdict_unavailable"],
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "unsafe_stop_reason" });

    // Even with confirmed pause_rule_triggered, missing independent coverage or wrong compareBase still blocks delivery
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "pause_rule_triggered" },
        confirmedPauseReasons: ["pause_rule_triggered"],
        actualCompareBase: otherSha,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "compare_base_mismatch" });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: { ...validReview, autoStopReason: "pause_rule_triggered" },
        confirmedPauseReasons: ["pause_rule_triggered"],
        singleSelfReview: true,
        validIndependentReviewCount: 0,
      }),
    ).toMatchObject({ accepted: false, action: "re_audit", code: "single_self_review" });
  });

  it("R3 P1-1 routes confirmed final_audit needs_human verdicts to confirmed_needs_human_recheck instead of pausing or delivering", () => {
    const baseInput = {
      autopilot: validAutopilot,
      expectedReviewId: "review-final",
      expectedRunId: settledRunId,
      actualCompareBase: baseSha,
      actualSnapshotOid: snapSha,
      singleSelfReview: false,
      validIndependentReviewCount: 2,
      hasNewerImplementationRun: false,
      hasNewerPublicDiscussion: false,
      hasLiveCohortWork: false,
    };

    const needsHumanVerdict: DiscussionStageVerdict = {
      decision: "needs_human",
      reason: "Confirm whether legacy CLI flag should remain supported.",
      blockers: [],
      goalCompleted: false,
    };

    // Real final_audit needs_human confirmed by user -> re_audit / confirmed_needs_human_recheck (NEVER pause, NEVER deliver)
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          autoStopReason: "needs_human",
          verdict: needsHumanVerdict,
        },
        confirmedPauseReasons: ["needs_human"],
      }),
    ).toMatchObject({
      accepted: false,
      action: "re_audit",
      code: "confirmed_needs_human_recheck",
    });

    // With concrete blockers/clarification items, still returns confirmed_needs_human_recheck for engine routing
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          autoStopReason: "needs_human",
          verdict: {
            ...needsHumanVerdict,
            blockers: ["Document confirmed CLI flag retention policy"],
          },
        },
        confirmedPauseReasons: ["needs_human"],
      }),
    ).toMatchObject({
      accepted: false,
      action: "re_audit",
      code: "confirmed_needs_human_recheck",
    });

    // Real final_audit pause_rule_triggered with needs_human verdict confirmed by user -> confirmed_needs_human_recheck
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          autoStopReason: "pause_rule_triggered",
          verdict: {
            ...needsHumanVerdict,
            pauseTriggered: true,
            pauseEvidence: "Touches auth configuration",
          },
        },
        confirmedPauseReasons: ["pause_rule_triggered"],
      }),
    ).toMatchObject({
      accepted: false,
      action: "re_audit",
      code: "confirmed_needs_human_recheck",
    });

    // Unconfirmed needs_human verdict still pauses and never re-audits or delivers
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          autoStopReason: "needs_human",
          verdict: needsHumanVerdict,
        },
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "unsafe_stop_reason",
    });

    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          verdict: needsHumanVerdict,
        },
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "verdict_not_pass",
    });

    // Mismatched confirmation reason cannot bypass needs_human stop gate
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        ...baseInput,
        review: {
          ...validReview,
          autoStopReason: "needs_human",
          verdict: needsHumanVerdict,
        },
        confirmedPauseReasons: ["pause_rule_triggered"],
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "unsafe_stop_reason",
    });
  });

  it("R3/R4 P1-5 validates 40-hex SHA-1 and 64-hex SHA-256 Git commit OIDs and pauses on missing or non-OID initialBaseRef instead of looping re_audit", () => {
    const sha256Base = "b".repeat(64);
    const sha256Snap = "c".repeat(64);
    expect(isGitCommitOid("a".repeat(40))).toBe(true);
    expect(isGitCommitOid("ABCDEF0123456789abcdef0123456789ABCDEF01")).toBe(true);
    expect(isGitCommitOid(` ${"f".repeat(40)} `)).toBe(true);
    expect(isGitCommitOid(sha256Base)).toBe(true);
    expect(isGitCommitOid("0123456789abcdefABCDEF01234567890123456789abcdefABCDEF0123456789")).toBe(
      true,
    );
    expect(isGitCommitOid(` ${sha256Snap} `)).toBe(true);
    expect(isGitCommitOid("main")).toBe(false);
    expect(isGitCommitOid("HEAD")).toBe(false);
    expect(isGitCommitOid("refs/heads/main")).toBe(false);
    expect(isGitCommitOid("a".repeat(7))).toBe(false);
    expect(isGitCommitOid("a".repeat(39))).toBe(false);
    expect(isGitCommitOid("a".repeat(41))).toBe(false);
    expect(isGitCommitOid("a".repeat(63))).toBe(false);
    expect(isGitCommitOid("a".repeat(65))).toBe(false);
    expect(isGitCommitOid("g".repeat(40))).toBe(false);
    expect(isGitCommitOid("g".repeat(64))).toBe(false);
    expect(isGitCommitOid("")).toBe(false);
    expect(isGitCommitOid(null)).toBe(false);
    expect(isGitCommitOid(undefined)).toBe(false);

    // 64-hex SHA-256 Git repository commit OIDs are accepted for final delivery
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: { ...validAutopilot, initialBaseRef: sha256Base },
        review: { ...validReview, preparedCompareBase: sha256Base, snapshotOid: sha256Snap },
        expectedReviewId: "review-final",
        expectedRunId: settledRunId,
        actualCompareBase: sha256Base.toUpperCase(),
        actualSnapshotOid: sha256Snap,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toEqual({ accepted: true, action: "deliver" });

    // Non-OID branch name initialBaseRef pauses cleanly even if compareBase matches "main"
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: { ...validAutopilot, initialBaseRef: "main" },
        review: { ...validReview, preparedCompareBase: "main" },
        expectedReviewId: "review-final",
        expectedRunId: settledRunId,
        actualCompareBase: "main",
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "missing_initial_base_oid",
    });

    // Missing initialBaseRef pauses instead of looping re_audit
    const { initialBaseRef: _omitted, ...autopilotWithoutBase } = validAutopilot;
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: autopilotWithoutBase,
        review: validReview,
        expectedReviewId: "review-final",
        expectedRunId: settledRunId,
        actualCompareBase: baseSha,
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "missing_initial_base_oid",
    });

    // Confirmed needs_human with broken non-OID initialBaseRef pauses instead of re-auditing on broken baseline
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: { ...validAutopilot, initialBaseRef: "main" },
        review: {
          ...validReview,
          autoStopReason: "needs_human",
          verdict: {
            decision: "needs_human",
            reason: "Confirm policy.",
            blockers: [],
            goalCompleted: false,
          },
        },
        confirmedPauseReasons: ["needs_human"],
        actualCompareBase: "main",
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toMatchObject({
      accepted: false,
      action: "pause",
      code: "missing_initial_base_oid",
    });

    // decideAutopilot also pauses on non-OID branch baseline instead of looping final_audit or delivering
    expect(
      decideAutopilot(
        { ...validAutopilot, initialBaseRef: "main" },
        {
          phase: "implementing",
          reviewId: "review-final",
          report: { ...baseReport, goalCompleted: true, remainingStages: [] },
          verdict: { ...passVerdict, goalCompleted: true },
          snapshotOid: snapSha,
          actualCompareBase: "main",
          singleSelfReview: false,
          validIndependentReviewCount: 2,
          isFinalAudit: true,
        },
      ),
    ).toMatchObject({ _tag: "pause", pauseTriggered: false });

    // P1-1: When Autopilot starts on a feature branch (initialBaseRef !== deliveryCompareBase),
    // final delivery acceptance MUST verify against deliveryCompareBase rather than initialBaseRef.
    const deliverySha = "c".repeat(40);
    const splitAutopilot = {
      ...validAutopilot,
      initialBaseRef: baseSha,
      deliveryCompareBase: deliverySha,
    };
    const splitReview = {
      ...validReview,
      preparedCompareBase: deliverySha,
    };
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: splitAutopilot,
        review: splitReview,
        expectedReviewId: "review-final",
        expectedRunId: settledRunId,
        actualCompareBase: deliverySha,
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toEqual({ accepted: true, action: "deliver" });
    expect(
      decideAutopilot(splitAutopilot, {
        phase: "implementing",
        reviewId: "review-final",
        report: { ...baseReport, goalCompleted: true, remainingStages: [] },
        verdict: { ...passVerdict, goalCompleted: true },
        snapshotOid: snapSha,
        actualCompareBase: deliverySha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
        isFinalAudit: true,
      }),
    ).toMatchObject({ _tag: "deliver" });
    // Auditing only against feature start commit (initialBaseRef) when deliveryCompareBase differs is rejected.
    expect(
      evaluateAutopilotFinalDeliveryAcceptance({
        autopilot: splitAutopilot,
        review: validReview,
        expectedReviewId: "review-final",
        expectedRunId: settledRunId,
        actualCompareBase: baseSha,
        actualSnapshotOid: snapSha,
        singleSelfReview: false,
        validIndependentReviewCount: 2,
      }),
    ).toMatchObject({
      accepted: false,
      action: "re_audit",
      code: "compare_base_mismatch",
    });
  });
});

describe("P2-2 final prompt budgeting and single pauseRule injection", () => {
  it("budgets 120k kickoff + stage-report tail + trailingReference strictly within maxChars without losing reference or duplicating pauseRule", () => {
    const pauseRule = "Ask me before altering auth tables";
    const kickoff = formatAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-p2-2" },
      discussionTitle: "Autopilot budget",
      originalQuestion: "Build the feature completely.",
      planSummaryMarkdown: "P".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS),
      pauseRule,
      includeTrailingReference: false,
    });

    const assembled = assembleDiscussionImplementationPrompt({
      baseText: kickoff.text,
      stageReview: { stage: "Stage 1", focus: "Core wiring" },
      autopilot: { allowAutonomousMilestones: true, pauseRule },
      trailingReference: kickoff.trailingReference,
    });

    expect(assembled.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    expect(assembled).toContain("t3_submit_output");
    expect(assembled).toContain("[Discussion Autopilot stage review enabled: Stage 1]");
    expect(assembled.match(/<trusted_user_pause_rule>/g)?.length).toBe(1);
    expect(assembled).toContain(pauseRule);
    expect(assembled).toContain(kickoff.trailingReference);
    expect(assembled.split(kickoff.trailingReference).length - 1).toBe(1);

    // Even when a caller kept the default embedded trailing reference on a 120k prompt, passing trailingReference deduplicates & preserves it
    const embeddedKickoff = formatAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-p2-2-embedded" },
      discussionTitle: "Embedded budget",
      originalQuestion: "Build the feature completely.",
      planSummaryMarkdown: "Q".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS),
      pauseRule,
    });
    const embeddedAssembled = assembleDiscussionImplementationPrompt({
      baseText: embeddedKickoff.text,
      stageReview: { stage: "Stage 1" },
      autopilot: { allowAutonomousMilestones: true, pauseRule },
      trailingReference: embeddedKickoff.trailingReference,
    });
    expect(embeddedAssembled.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    expect(embeddedAssembled).toContain(embeddedKickoff.trailingReference);
    expect(embeddedAssembled.split(embeddedKickoff.trailingReference).length - 1).toBe(1);
    expect(embeddedAssembled.match(/<trusted_user_pause_rule>/g)?.length).toBe(1);

    const smallKickoff = formatAutopilotKickoffPrompt({
      discussionRef: { environmentId: ENV_LOCAL, runId: "run-p2-2-small" },
      discussionTitle: "Small kickoff",
      originalQuestion: "Build feature Y.",
      planSummaryMarkdown: "Short plan.",
      pauseRule,
      includeTrailingReference: false,
    });
    const smallAssembled = assembleDiscussionImplementationPrompt({
      baseText: smallKickoff.text,
      stageReview: { stage: "Stage 1" },
      autopilot: { allowAutonomousMilestones: true, pauseRule },
      trailingReference: smallKickoff.trailingReference,
    });
    expect(smallAssembled.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
    expect(smallAssembled.match(/<trusted_user_pause_rule>/g)?.length).toBe(1);
    expect(smallAssembled).toContain("t3_submit_output");
    expect(smallAssembled).toContain(smallKickoff.trailingReference);
    expect(smallAssembled.split(smallKickoff.trailingReference).length - 1).toBe(1);
  });
});

it.effect(
  "P2-1 emits structured attachment_limit_exceeded metadata for count, image bytes, and oversized frozen history",
  () =>
    Effect.gen(function* () {
      const oversizedHistory = yield* writeFrozenDiscussionHistoryAttachment({
        runId: "run-history-too-large",
        turn: 1,
        pass: 0,
        member: 0,
        document: {
          markdown: "x",
          byteLength: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
          indexEntries: [],
        },
      });
      expect(oversizedHistory).toMatchObject({
        kind: "too_large",
        historyFileBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
        maxHistoryFileBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      });

      const tooManyFiles = Array.from(
        { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1 },
        (_, i) => ({
          type: "file" as const,
          mimeType: "text/plain",
          sizeBytes: 128 + i,
        }),
      );
      expect(inspectAttachmentLimitFailure(tooManyFiles)).toMatchObject({
        reasonCode: "attachment_limit_exceeded",
        attachmentCount: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1,
        maxAttachments: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
      });

      const tooLargeImages = Array.from({ length: 9 }, () => ({
        type: "image" as const,
        mimeType: "image/png",
        sizeBytes: 10 * 1024 * 1024,
      }));
      expect(inspectAttachmentLimitFailure(tooLargeImages)).toMatchObject({
        reasonCode: "attachment_limit_exceeded",
        totalImageBytes: 90 * 1024 * 1024,
        maxTotalImageBytes: 80 * 1024 * 1024,
      });

      const { runtime, take, end } = yield* makeDiscussionTestRuntime();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const turn0Images = Array.from({ length: 5 }, (_, index) => ({
          type: "image" as const,
          id: ChatAttachmentId.make(`img-a-${index}`),
          name: `shot-a-${index}.png`,
          mimeType: "image/png",
          sizeBytes: 10 * 1024 * 1024,
        }));
        const turn1Images = Array.from({ length: 4 }, (_, index) => ({
          type: "image" as const,
          id: ChatAttachmentId.make(`img-b-${index}`),
          name: `shot-b-${index}.png`,
          mimeType: "image/png",
          sizeBytes: 10 * 1024 * 1024,
        }));
        const { runId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: "d".repeat(40),
            question: "First batch of screenshots",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: {
              visibility: "public",
              recipients: [0],
              automatic: false,
              quotes: [],
              materials: { attachments: turn0Images },
            },
          },
          { idempotencyKey: "structured-image-bytes-limit" },
        );
        for (const item of yield* take(1)) {
          yield* end(item, "Got batch 1.");
        }
        yield* workflows.waitFor(runId, (row) => row.detail === "message-1");
        yield* workflows.updateDiscussion({
          runId,
          turn: 1,
          action: {
            _tag: "send",
            id: "turn-1-images",
            message: {
              visibility: "public",
              recipients: [1],
              automatic: false,
              quotes: [],
              shares: ["message-0"],
              question: "Second batch of screenshots",
              models: [{ model: "gpt-5.4" }, { model: "claude-sonnet" }],
              materials: { attachments: turn1Images },
            },
          },
        });
        yield* workflows.waitFor(runId, (row) => row.detail === "message-2");
        const detail = yield* workflows.get(runId);
        const deliveryStep = detail.steps.find((step) => step.name === "delivery-1");
        expect(deliveryStep?.result).toMatchObject({
          turn: 1,
          members: {
            "1": {
              mode: "failed_pre_send",
              reasonCode: "attachment_limit_exceeded",
              totalImageBytes: 90 * 1024 * 1024,
              maxTotalImageBytes: 80 * 1024 * 1024,
            },
          },
        });
        yield* workflows.cancel(runId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "P1-5 launchDiscussionImplementation enforces autoContinueGuard binding, mode=auto, requireIdleAfterRun, and DispatchModeLimit",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("proj-1");
      const threadId = ThreadId.make("thread:impl:existing");
      const afterRunId = RunId.make("run:prev:1");
      const modelSelection = { instanceId: PROVIDER_A, model: "gpt-5.4" } as const;
      const capturedSends: Array<{
        readonly mode: string;
        readonly createdBy: string;
        readonly creationSource: string;
        readonly requireIdleAfterRun?: unknown;
        readonly limit?: { readonly runtimeMode: string; readonly interactionMode: string };
      }> = [];

      let threadState = {
        id: threadId,
        projectId,
        title: "Impl thread",
        worktreePath: "/repo/wt-1" as string | null,
        branch: "feat/impl",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null as "settled" | null,
        workflowRun: null,
        forkedFrom: null,
      };

      const mockThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadShell: () => Effect.succeed(threadState as never),
        getThreadRecords: () =>
          Effect.succeed({
            thread: threadState,
            runs: [],
            messages: [],
            contextTransfers: [],
            contextHandoffs: [],
          } as never),
        sendToThread: (input: {
          readonly mode: string;
          readonly createdBy: string;
          readonly creationSource: string;
          readonly requireIdleAfterRun?: unknown;
        }) =>
          Effect.gen(function* () {
            const limit = Option.getOrUndefined(yield* Effect.serviceOption(DispatchModeLimit));
            capturedSends.push({
              mode: input.mode,
              createdBy: input.createdBy,
              creationSource: input.creationSource,
              requireIdleAfterRun: input.requireIdleAfterRun,
              ...(limit === undefined ? {} : { limit }),
            });
            return { run: { id: RunId.make("run:continued:2") } } as never;
          }),
      } as never);
      const mockLaunches = Layer.succeed(ThreadLaunch.ThreadLaunchService, {} as never);
      const mockProjects = Layer.succeed(ProjectService.ProjectService, {
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" } as never),
      } as never);

      const guard = {
        afterRunId,
        implementationRunId: afterRunId,
        expectedProjectId: projectId,
        expectedRuntimeMode: "full-access" as const,
        expectedInteractionMode: "default" as const,
        expectedWorktreePath: "/repo/wt-1",
        expectedWorkspaceRoot: "/repo",
        expectedModelSelection: modelSelection,
      };

      const runLaunch = (idempotencyKey: string) =>
        launchDiscussionImplementation({
          input: {
            idempotencyKey,
            runId: "run-ap-1",
            turn: 2,
            titleSeed: "Continue autopilot",
            text: "Continue implementation",
            modelSelection,
            runtimeMode: "full-access",
            workspace: "worktree",
            continueThreadId: threadId,
            stageReview: { stage: "Stage 2" },
          },
          discussion: {
            project: projectId,
            baseRef: "a".repeat(40),
            question: "Original goal",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
          },
          discussionTitle: "Autopilot",
          steps: [],
          automatedOrigin: true,
          autopilot: { allowAutonomousMilestones: true },
          autoContinueGuard: guard,
          linkImplementation: () => Effect.void,
        }).pipe(
          Effect.provide(Layer.mergeAll(mockThreads, mockLaunches, mockProjects, NodeCrypto.layer)),
        );

      const ok = yield* runLaunch("continue-ok");
      expect(ok.threadId).toBe(threadId);
      expect(capturedSends).toHaveLength(1);
      expect(capturedSends[0]).toMatchObject({
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId,
          expectedProjectId: projectId,
          expectedWorktreePath: "/repo/wt-1",
          expectedWorkspaceRoot: "/repo",
        },
        limit: { runtimeMode: "full-access", interactionMode: "default" },
      });

      threadState = { ...threadState, worktreePath: "/repo/wt-other" };
      const moved = yield* Effect.result(runLaunch("continue-moved"));
      expect(Result.isFailure(moved)).toBe(true);
      if (Result.isFailure(moved)) {
        expect(moved.failure.reason).toContain("workspace or model selection changed");
      }

      threadState = { ...threadState, worktreePath: "/repo/wt-1", settledOverride: "settled" };
      const settled = yield* Effect.result(runLaunch("continue-settled"));
      expect(Result.isFailure(settled)).toBe(true);
      if (Result.isFailure(settled)) {
        expect(settled.failure.reason).toContain("settled by the user");
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "R2 P2-2 fresh launchDiscussionImplementation preserves trailingReference, stage note, and single pauseRule on 120k kickoff",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("proj-1");
      const modelSelection = { instanceId: PROVIDER_A, model: "gpt-5.4" } as const;
      const pauseRule = "Ask me before touching billing";
      const kickoff = formatAutopilotKickoffPrompt({
        discussionRef: { environmentId: ENV_LOCAL, runId: "run-ap-fresh" },
        discussionTitle: "Fresh 120k kickoff",
        originalQuestion: "Deliver the full feature end-to-end.",
        planSummaryMarkdown: "Z".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS),
        pauseRule,
        includeTrailingReference: false,
      });
      const launchedTexts: string[] = [];

      const mockThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadShell: () => Effect.succeed(null),
      } as never);
      const mockLaunches = Layer.succeed(ThreadLaunch.ThreadLaunchService, {
        checkWorktreeBase: () => Effect.void,
        launch: (input: {
          readonly threadId: ThreadId;
          readonly initialMessage?: { readonly messageId: MessageId; readonly text: string };
        }) => {
          if (input.initialMessage) launchedTexts.push(input.initialMessage.text);
          return Effect.succeed({
            threadId: input.threadId,
            projection: {
              thread: { id: input.threadId },
              runs: [
                {
                  id: RunId.make("run:fresh:1"),
                  userMessageId: input.initialMessage?.messageId,
                  contextHandoffId: null,
                },
              ],
              messages: [],
              contextTransfers: [],
              contextHandoffs: [],
            },
          } as never);
        },
      } as never);
      const mockProjects = Layer.succeed(ProjectService.ProjectService, {
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" } as never),
      } as never);

      yield* launchDiscussionImplementation({
        input: {
          idempotencyKey: "fresh-120k-kickoff",
          runId: "run-ap-fresh",
          turn: 1,
          titleSeed: "Fresh 120k kickoff",
          text: kickoff.text,
          context: kickoff.context,
          modelSelection,
          runtimeMode: "full-access",
          workspace: "worktree",
          stageReview: { stage: "Stage 1" },
        },
        discussion: {
          project: projectId,
          baseRef: "a".repeat(40),
          question: "Deliver the full feature end-to-end.",
          mode: "chat",
          participants: fourMembers.slice(0, 2),
        },
        discussionTitle: "Fresh 120k kickoff",
        steps: [],
        automatedOrigin: true,
        autopilot: { allowAutonomousMilestones: true, pauseRule },
        trailingReference: kickoff.trailingReference,
        linkImplementation: () => Effect.void,
      }).pipe(
        Effect.provide(Layer.mergeAll(mockThreads, mockLaunches, mockProjects, NodeCrypto.layer)),
      );

      expect(launchedTexts).toHaveLength(1);
      const sent = launchedTexts[0]!;
      expect(sent.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      expect(sent).toContain("t3_submit_output");
      expect(sent).toContain(kickoff.trailingReference);
      expect(sent.split(kickoff.trailingReference).length - 1).toBe(1);
      expect(sent.match(/<trusted_user_pause_rule>/g)?.length).toBe(1);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "R2 P1-7 stamps evaluatedPauseRule: null at summary start even if pauseRule changes mid-flight",
  () =>
    Effect.gen(function* () {
      const { runtime, starts, take, end, callerAuth } = yield* makeDiscussionTestRuntime();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: "e".repeat(40),
            question: "Design feature Z",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: {
              visibility: "public",
              recipients: [0, 1],
              automatic: false,
              quotes: [],
            },
          },
          { idempotencyKey: "evaluated-pause-rule-null" },
        );
        for (const item of yield* take(2)) {
          yield* end(item, `initial ${item.origin.step}`);
        }
        yield* workflows.waitFor(runId, (row) => row.detail === "message-1");
        yield* workflows.updateDiscussion(
          {
            runId,
            turn: 0,
            action: {
              _tag: "startAutopilot",
              idempotencyKey: "ap-null-rule-1",
              implementer: {
                member: 0,
                workspace: "worktree",
                runtimeMode: "full-access",
                inheritMemberMemory: false,
                followUps: 0,
              },
            },
          },
          callerAuth,
        );
        const turn0PlanSummary = yield* Queue.take(starts);
        assert.equal(turn0PlanSummary.origin.step, "summary-0");
        yield* end(
          turn0PlanSummary,
          [
            "Need one more round.",
            "",
            "```plan-verdict",
            JSON.stringify({
              decision: "continue",
              reason: "Confirm edge cases.",
              openPoints: ["Confirm edge cases"],
            }),
            "```",
          ].join("\n"),
        );
        for (const item of yield* take(2)) {
          assert.isTrue(item.origin.step.startsWith("reply-1-"));
          yield* end(item, `reply ${item.origin.step}`);
        }
        const summaryStart = yield* Queue.take(starts);
        assert.equal(summaryStart.origin.step, "summary-1");
        // Mutating pauseRule after summarization started must NOT retroactively change evaluatedPauseRule.
        yield* workflows.updateDiscussion(
          {
            runId,
            turn: 0,
            action: {
              _tag: "updateAutopilotRule",
              pauseRule: "Ask before touching billing",
            },
          },
          callerAuth,
        );
        // Pause autopilot before finishing summary-1 so we can inspect the exact snapshot stamped by
        // discussion.ts before Hook 1 re-summarizes under the updated pauseRule on resume.
        yield* workflows.updateDiscussion({
          runId,
          turn: 0,
          action: {
            _tag: "pauseAutopilot",
            reason: "Inspect start-time evaluatedPauseRule snapshot",
          },
        });
        yield* end(
          summaryStart,
          [
            "Needs confirmation.",
            "",
            "```plan-verdict",
            JSON.stringify({
              decision: "needs_human",
              reason: "Waiting on product choice.",
              openPoints: [],
            }),
            "```",
          ].join("\n"),
        );
        yield* workflows.waitFor(runId, (row) => row.detail === "message-2");
        const detail = yield* workflows.get(runId);
        const summaryStep = detail.steps.find((step) => step.name === "summary-1");
        expect(summaryStep?.result).toMatchObject({
          evaluatedPauseRule: null,
          planVerdict: {
            decision: "needs_human",
            reason: "Waiting on product choice.",
            openPoints: [],
          },
        });
        // Resuming autopilot must detect evaluatedPauseRule (null) !== "Ask before touching billing"
        // and re-run only summary-1 under the new pauseRule.
        yield* workflows.updateDiscussion(
          {
            runId,
            turn: 1,
            action: {
              _tag: "resumeAutopilot",
              idempotencyKey: "ap-null-rule-resume-1",
            },
          },
          callerAuth,
        );
        const reSummaryStart = yield* Queue.take(starts);
        assert.equal(reSummaryStart.origin.step, "summary-1");
        expect(reSummaryStart.prompt).toContain("Ask before touching billing");
        yield* end(
          reSummaryStart,
          [
            "Rule triggered.",
            "",
            "```plan-verdict",
            JSON.stringify({
              decision: "ready",
              reason: "Billing change requires approval.",
              openPoints: [],
              pauseTriggered: true,
              pauseEvidence: "Touches billing table",
            }),
            "```",
          ].join("\n"),
        );
        const refreshedSummary = yield* Stream.concat(
          Stream.succeed(undefined),
          workflows.watch,
        ).pipe(
          Stream.mapEffect(() => workflows.get(runId)),
          Stream.map((d) => d.steps.find((step) => step.name === "summary-1")),
          Stream.filter(
            (step) =>
              step?.status === "completed" &&
              (step.result as { readonly evaluatedPauseRule?: string | null } | null)
                ?.evaluatedPauseRule === "Ask before touching billing",
          ),
          Stream.runHead,
          Effect.map(Option.getOrNull),
        );
        expect(refreshedSummary?.result).toMatchObject({
          evaluatedPauseRule: "Ask before touching billing",
        });
        yield* workflows.cancel(runId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 seconds"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "P1-2 autopilot linkImplementation fails closed and does not resurrect a thread unlinked mid-dispatch or on idempotent retry",
  () =>
    Effect.gen(function* () {
      const baseSha = "f".repeat(40);
      const projectId = ProjectId.make("proj-1");
      const modelSelection = { instanceId: PROVIDER_A, model: "gpt-5.4" } as const;
      const midDispatchThreadId = ThreadId.make("thread:ap-unlink-mid-dispatch");
      const retryThreadId = ThreadId.make("thread:ap-unlink-retry");

      const enteredMidSend = yield* Deferred.make<void>();
      const releaseMidSend = yield* Deferred.make<void>();
      const enteredRetryLookup = yield* Deferred.make<void>();
      const releaseRetryLookup = yield* Deferred.make<void>();
      const enteredFreshPostLink = yield* Deferred.make<void>();
      const releaseFreshPostLink = yield* Deferred.make<void>();
      let sendCountForRetryThread = 0;
      let startThreadCount = 0;
      let retryPreparationCount = 0;
      let failFreshGetRecordsOnce = false;
      const interruptedCalls: Array<{ readonly threadId: ThreadId; readonly runId?: RunId }> = [];
      let freshThreadId: ThreadId | undefined;
      let freshLandedRun:
        | {
            readonly id: RunId;
            readonly status: "running" | "cancelled";
            readonly startedAt?: string | null;
            readonly workspacePreparation?: { readonly type: "worktree" };
            readonly userMessageId: MessageId;
            readonly boundWorktreePath: string;
            readonly contextHandoffId: null;
          }
        | undefined;

      const makeThreadShell = (id: ThreadId, worktreePath: string) => ({
        id,
        projectId,
        title: `Impl ${id}`,
        worktreePath,
        branch: "feat/impl",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        workflowRun: null,
        forkedFrom: null,
      });
      const shells = new Map<ThreadId, ReturnType<typeof makeThreadShell>>([
        [midDispatchThreadId, makeThreadShell(midDispatchThreadId, "/repo/wt-mid")],
        [retryThreadId, makeThreadShell(retryThreadId, "/repo/wt-retry")],
      ]);
      const priorRunFor = (id: ThreadId) => ({
        id: RunId.make(`run:prior:${id}`),
        status: "completed" as const,
        userMessageId: MessageId.make(`msg:prior:${id}`),
        boundWorktreePath: shells.get(id)!.worktreePath,
        contextHandoffId: null,
      });
      const landedMidRuns: Array<{
        readonly id: RunId;
        readonly status: "running";
        readonly userMessageId: MessageId;
        readonly boundWorktreePath: string;
        readonly contextHandoffId: null;
      }> = [];

      const mockThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
        getThreadShell: (threadId: ThreadId) => Effect.succeed(shells.get(threadId) ?? null),
        getThreadRecords: (
          threadId: ThreadId,
          _parts: ReadonlyArray<string>,
          options?: { readonly messageIds?: ReadonlyArray<MessageId> },
        ) =>
          Effect.gen(function* () {
            const thread = shells.get(threadId)!;
            if (
              threadId === retryThreadId &&
              options?.messageIds &&
              options.messageIds.length > 0
            ) {
              yield* Deferred.succeed(enteredRetryLookup, undefined);
              yield* Deferred.await(releaseRetryLookup);
              return {
                thread,
                runs: [
                  priorRunFor(threadId),
                  {
                    id: RunId.make("run:ap-retry-already-landed"),
                    status: "running" as const,
                    userMessageId: options.messageIds[0]!,
                    boundWorktreePath: thread.worktreePath,
                    contextHandoffId: null,
                  },
                ],
                messages: [],
                contextTransfers: [],
                contextHandoffs: [],
              };
            }
            if (
              freshThreadId !== undefined &&
              threadId === freshThreadId &&
              failFreshGetRecordsOnce
            ) {
              failFreshGetRecordsOnce = false;
              return yield* Effect.fail({
                _tag: "TransientProjectionReadError" as const,
                message: "transient projection read failure",
              });
            }
            if (
              freshThreadId !== undefined &&
              threadId === freshThreadId &&
              (options?.messageIds === undefined || options.messageIds.length === 0)
            ) {
              yield* Deferred.succeed(enteredFreshPostLink, undefined);
              yield* Deferred.await(releaseFreshPostLink);
            }
            return {
              thread,
              runs: [
                ...(threadId === freshThreadId
                  ? freshLandedRun === undefined
                    ? []
                    : [freshLandedRun]
                  : [priorRunFor(threadId)]),
                ...(threadId === midDispatchThreadId ? landedMidRuns : []),
              ],
              messages: [],
              contextTransfers: [],
              contextHandoffs: [],
            };
          }),
        interruptThread: (input: { readonly threadId: ThreadId; readonly runId?: RunId }) =>
          Effect.sync(() => {
            interruptedCalls.push(input);
          }),
        sendToThread: (input: { readonly threadId: ThreadId; readonly messageId: MessageId }) =>
          Effect.gen(function* () {
            if (input.threadId === retryThreadId) {
              sendCountForRetryThread += 1;
            }
            yield* Deferred.succeed(enteredMidSend, undefined);
            yield* Deferred.await(releaseMidSend);
            const run = {
              id: RunId.make("run:ap-mid-dispatch"),
              status: "running" as const,
              userMessageId: input.messageId,
              boundWorktreePath: shells.get(input.threadId)!.worktreePath,
              contextHandoffId: null,
            };
            if (input.threadId === midDispatchThreadId) {
              landedMidRuns.push(run);
            }
            return { run };
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);
      const mockLaunches = Layer.succeed(ThreadLaunch.ThreadLaunchService, {
        checkWorktreeBase: () => Effect.void,
        retryPreparation: () =>
          Effect.sync(() => {
            retryPreparationCount += 1;
          }),
        launch: (input: {
          readonly threadId?: ThreadId;
          readonly initialMessage?: { readonly messageId?: MessageId };
        }) =>
          Effect.sync(() => {
            startThreadCount += 1;
            const threadId = input.threadId ?? ThreadId.make("thread:ap-fresh-fallback");
            freshThreadId = threadId;
            const shell = makeThreadShell(threadId, "/repo/wt-fresh");
            shells.set(threadId, shell);
            freshLandedRun = {
              id: RunId.make("run:ap-fresh-1"),
              status: "running" as const,
              userMessageId: input.initialMessage?.messageId ?? MessageId.make("msg:ap-fresh-1"),
              boundWorktreePath: shell.worktreePath,
              contextHandoffId: null,
            };
            return {
              projection: {
                thread: shell,
                runs: [freshLandedRun],
                messages: [],
                contextTransfers: [],
                contextHandoffs: [],
              },
            };
          }),
      } as unknown as ThreadLaunch.ThreadLaunchService["Service"]);
      const mockGitDriver = Layer.succeed(GitVcsDriver.GitVcsDriver, {
        execute: () => Effect.succeed({ exitCode: 0, stdout: `${baseSha}\n`, stderr: "" }),
      } as unknown as GitVcsDriver.GitVcsDriver["Service"]);

      const { runtime, database, starts, take, end, callerAuth } = yield* makeDiscussionTestRuntime(
        Layer.mergeAll(mockThreads, mockLaunches, mockGitDriver),
      );
      const keyValuesLayer = layerKeyValues.pipe(Layer.provide(database));
      const waitForNoPendingIntent = (runId: string) =>
        Effect.gen(function* () {
          const kv = yield* KeyValues;
          yield* Effect.repeat(
            Effect.yieldNow.pipe(
              Effect.andThen(kv.list(`${DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX}${runId}:`)),
            ),
            { until: (entries) => entries.length === 0 },
          );
        }).pipe(Effect.provide(keyValuesLayer));
      const listPendingDispatches = (runId: string) =>
        Effect.gen(function* () {
          const kv = yield* KeyValues;
          return yield* kv.list(`${DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX}${runId}:`);
        }).pipe(Effect.provide(keyValuesLayer));
      const listPendingIntents = (runId: string) =>
        Effect.gen(function* () {
          const kv = yield* KeyValues;
          return yield* kv.list(`${DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX}${runId}:`);
        }).pipe(Effect.provide(keyValuesLayer));

      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;

        // Subcase 1: User unlinks the continued thread while Autopilot's `sendToThread` is
        // mid-flight -> late `linkImplementation` callback fails closed without resurrecting it.
        const { runId: midRunId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: baseSha,
            question: "Autopilot mid-dispatch unlink guard",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
          },
          { idempotencyKey: "ap-p1-2-mid-dispatch-unlink" },
        );
        for (const item of yield* take(2)) {
          yield* end(item, `reply ${item.origin.step}`);
        }
        yield* workflows.waitFor(midRunId, (row) => row.detail === "message-1");
        yield* workflows.updateDiscussion({
          runId: midRunId,
          turn: 0,
          action: {
            _tag: "linkImplementation",
            threadId: midDispatchThreadId,
            turn: 0,
            workspace: "worktree",
          },
        });
        yield* workflows.updateDiscussion(
          {
            runId: midRunId,
            turn: 0,
            action: {
              _tag: "startAutopilot",
              idempotencyKey: "ap-p1-2-mid-start",
              implementer: {
                continueThreadId: midDispatchThreadId,
                modelSelection,
                workspace: "worktree",
                runtimeMode: "full-access",
                inheritMemberMemory: false,
                followUps: 0,
              },
            },
          },
          callerAuth,
        );
        const midSummary = yield* Queue.take(starts);
        assert.equal(midSummary.origin.step, "summary-0");
        yield* end(
          midSummary,
          [
            "Plan ready.",
            "",
            "```plan-verdict",
            JSON.stringify({ decision: "ready", reason: "Ready to implement.", openPoints: [] }),
            "```",
          ].join("\n"),
        );
        yield* Deferred.await(enteredMidSend);
        yield* workflows.updateDiscussion({
          runId: midRunId,
          turn: 0,
          action: { _tag: "unlinkImplementation", threadId: midDispatchThreadId },
        });
        yield* Deferred.succeed(releaseMidSend, undefined);
        yield* waitForNoPendingIntent(midRunId);

        const midDetail = yield* workflows.get(midRunId);
        expect(resolveDiscussionImplementations(midDetail.steps)).toEqual([]);
        expect(resolveDiscussionStageReviews(midDetail.steps)).toEqual([]);
        const midApSteps = midDetail.steps
          .filter((step) => step.name.startsWith("autopilot-"))
          .map((step) => step.result as DiscussionAutopilotRecord);
        expect(midApSteps.at(-1)?.status).toBe("paused");
        // Pending dispatch record MUST stay alive while the launched run is still running so
        // emergency stop can find and interrupt it.
        expect((yield* listPendingDispatches(midRunId)).length).toBe(1);
        yield* workflows.updateDiscussion({
          runId: midRunId,
          turn: 0,
          action: { _tag: "stopAutopilot" },
        });
        expect(interruptedCalls).toMatchObject([
          { threadId: midDispatchThreadId, runId: RunId.make("run:ap-mid-dispatch") },
        ]);
        yield* workflows.cancel(midRunId);

        // Subcase 2: Idempotent retry where deterministic messageId already landed
        // (`existingContinuedRun !== undefined` skips pre-send unlink check) and user unlinks
        // before `linkImplementation` -> callback MUST still fail closed without resurrecting it.
        const { runId: retryRunId } = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: baseSha,
            question: "Autopilot idempotent retry unlink guard",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
          },
          { idempotencyKey: "ap-p1-2-retry-unlink" },
        );
        for (const item of yield* take(2)) {
          yield* end(item, `reply ${item.origin.step}`);
        }
        yield* workflows.waitFor(retryRunId, (row) => row.detail === "message-1");
        yield* workflows.updateDiscussion({
          runId: retryRunId,
          turn: 0,
          action: {
            _tag: "linkImplementation",
            threadId: retryThreadId,
            turn: 0,
            workspace: "worktree",
          },
        });
        yield* workflows.updateDiscussion(
          {
            runId: retryRunId,
            turn: 0,
            action: {
              _tag: "startAutopilot",
              idempotencyKey: "ap-p1-2-retry-start",
              implementer: {
                continueThreadId: retryThreadId,
                modelSelection,
                workspace: "worktree",
                runtimeMode: "full-access",
                inheritMemberMemory: false,
                followUps: 0,
              },
            },
          },
          callerAuth,
        );
        const retrySummary = yield* Queue.take(starts);
        assert.equal(retrySummary.origin.step, "summary-0");
        yield* end(
          retrySummary,
          [
            "Plan ready.",
            "",
            "```plan-verdict",
            JSON.stringify({ decision: "ready", reason: "Ready to implement.", openPoints: [] }),
            "```",
          ].join("\n"),
        );
        yield* Deferred.await(enteredRetryLookup);
        yield* workflows.updateDiscussion({
          runId: retryRunId,
          turn: 0,
          action: { _tag: "unlinkImplementation", threadId: retryThreadId },
        });
        yield* Deferred.succeed(releaseRetryLookup, undefined);
        yield* waitForNoPendingIntent(retryRunId);

        expect(sendCountForRetryThread).toBe(0);
        const retryDetail = yield* workflows.get(retryRunId);
        expect(resolveDiscussionImplementations(retryDetail.steps)).toEqual([]);
        expect(resolveDiscussionStageReviews(retryDetail.steps)).toEqual([]);
        const retryApSteps = retryDetail.steps
          .filter((step) => step.name.startsWith("autopilot-"))
          .map((step) => step.result as DiscussionAutopilotRecord);
        expect(retryApSteps.at(-1)?.status).toBe("paused");
        yield* workflows.cancel(retryRunId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 seconds"))),
      );

      // Subcase 3: Fresh thread is linked, user unlinks BEFORE `armed` (so `activeThreadId` is not
      // yet set and autopilot remains `running`), and the server restarts & retries the exact same
      // persisted intent. Reusing `intent.initialImplStepSeq` MUST block re-linking and arming.
      let freshRunId = "";
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const started = yield* workflows.start(
          DISCUSSION_WORKFLOW,
          {
            project: "proj-1",
            baseRef: baseSha,
            question: "Autopilot cross-retry fresh unlink guard",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
          },
          { idempotencyKey: "ap-p1-2-fresh-retry-unlink" },
        );
        freshRunId = started.runId;
        for (const item of yield* take(2)) {
          yield* end(item, `reply ${item.origin.step}`);
        }
        yield* workflows.waitFor(freshRunId, (row) => row.detail === "message-1");
        yield* workflows.updateDiscussion(
          {
            runId: freshRunId,
            turn: 0,
            action: {
              _tag: "startAutopilot",
              idempotencyKey: "ap-p1-2-fresh-start",
              implementer: {
                modelSelection,
                workspace: "worktree",
                runtimeMode: "full-access",
                inheritMemberMemory: false,
                followUps: 0,
              },
            },
          },
          callerAuth,
        );
        const freshSummary = yield* Queue.take(starts);
        assert.equal(freshSummary.origin.step, "summary-0");
        yield* end(
          freshSummary,
          [
            "Plan ready.",
            "",
            "```plan-verdict",
            JSON.stringify({ decision: "ready", reason: "Ready to implement.", openPoints: [] }),
            "```",
          ].join("\n"),
        );
        yield* Deferred.await(enteredFreshPostLink);
        expect(freshThreadId).toBeDefined();
        const linkedBeforeUnlink = yield* workflows.get(freshRunId);
        expect(resolveDiscussionImplementations(linkedBeforeUnlink.steps)).toHaveLength(1);
        expect(resolveDiscussionStageReviews(linkedBeforeUnlink.steps)).toHaveLength(0);
        const persistedIntents = yield* listPendingIntents(freshRunId);
        expect(persistedIntents).toHaveLength(1);
        expect(JSON.parse(persistedIntents[0]!.valueJson)).toMatchObject({
          kind: "launch_implementation",
          initialImplStepSeq: 0,
        });
        yield* workflows.updateDiscussion({
          runId: freshRunId,
          turn: 0,
          action: { _tag: "unlinkImplementation", threadId: freshThreadId! },
        });
        const afterUnlink = yield* workflows.get(freshRunId);
        expect(resolveDiscussionImplementations(afterUnlink.steps)).toEqual([]);
        const afterUnlinkAp = afterUnlink.steps
          .filter((step) => step.name.startsWith("autopilot-"))
          .map((step) => step.result as DiscussionAutopilotRecord);
        expect(afterUnlinkAp.at(-1)?.status).toBe("running");
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 seconds"))),
      );

      // Restart with a legacy intent (no persisted `initialImplStepSeq`) and a `getThreadRecords`
      // failure during `settleRejectedAutopilotDispatch` while the launched run is still running.
      yield* Effect.gen(function* () {
        const kv = yield* KeyValues;
        const [entry] = yield* kv.list(`${DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX}${freshRunId}:`);
        const parsed = JSON.parse(entry!.valueJson) as Record<string, unknown>;
        delete parsed.initialImplStepSeq;
        yield* kv.set(entry!.key, JSON.stringify(parsed));
      }).pipe(Effect.provide(keyValuesLayer));
      failFreshGetRecordsOnce = true;
      yield* Deferred.succeed(releaseFreshPostLink, undefined);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        yield* waitForNoPendingIntent(freshRunId);
        expect(startThreadCount).toBe(1);
        expect(retryPreparationCount).toBe(0);
        expect(failFreshGetRecordsOnce).toBe(false);
        const restartedDetail = yield* workflows.get(freshRunId);
        expect(resolveDiscussionImplementations(restartedDetail.steps)).toEqual([]);
        expect(resolveDiscussionStageReviews(restartedDetail.steps)).toEqual([]);
        const restartedAp = restartedDetail.steps
          .filter((step) => step.name.startsWith("autopilot-"))
          .map((step) => step.result as DiscussionAutopilotRecord);
        expect(restartedAp.at(-1)?.status).toBe("paused");
        expect((yield* listPendingDispatches(freshRunId)).length).toBe(1);

        yield* workflows.updateDiscussion({
          runId: freshRunId,
          turn: 0,
          action: { _tag: "stopAutopilot" },
        });
        expect(interruptedCalls).toMatchObject([
          { threadId: midDispatchThreadId, runId: RunId.make("run:ap-mid-dispatch") },
          { threadId: freshThreadId!, runId: RunId.make("run:ap-fresh-1") },
        ]);

        // Also verify a cancelled/unstarted worktree thread that was unlinked fails BEFORE
        // `retryPreparation` when `launchDiscussionImplementation` retries with the same key.
        freshLandedRun = {
          ...freshLandedRun!,
          status: "cancelled",
          startedAt: null,
          workspacePreparation: { type: "worktree" },
        };
        const rawSteps = yield* WorkflowStore.WorkflowStore.use((store) =>
          store.steps(freshRunId),
        ).pipe(Effect.provide(WorkflowStore.layer.pipe(Layer.provide(database))));
        const unlinkedCancelledErr = yield* launchDiscussionImplementation({
          input: {
            runId: freshRunId,
            turn: 0,
            idempotencyKey: `autopilot:${restartedAp.at(-1)!.autopilotId}:stage:1`,
            titleSeed: "Unlinked cancelled worktree retry",
            text: "Must fail before retryPreparation",
            modelSelection,
            workspace: "worktree",
            baseRef: baseSha,
            runtimeMode: "full-access",
          },
          discussion: {
            project: "proj-1",
            baseRef: baseSha,
            question: "Autopilot cross-retry fresh unlink guard",
            mode: "chat",
            participants: fourMembers.slice(0, 2),
            chat: { visibility: "public", recipients: [0, 1], automatic: false, quotes: [] },
          },
          discussionTitle: "Unlinked cancelled worktree retry",
          steps: rawSteps,
          readFreshImplSteps: () =>
            Effect.succeed(
              restartedDetail.steps
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result }) => ({ name, status, result })),
            ),
          linkImplementation: () => Effect.void,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(mockThreads, mockLaunches, mockGitDriver, NodeCrypto.layer),
          ),
          Effect.flip,
        );
        expect(unlinkedCancelledErr.reason).toBe(
          "This implementation thread is no longer linked to the discussion.",
        );
        expect(retryPreparationCount).toBe(0);
        yield* workflows.cancel(freshRunId);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("10 seconds"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
