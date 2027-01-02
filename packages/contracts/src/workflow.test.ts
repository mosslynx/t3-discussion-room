import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, RunId, ThreadId, TurnId } from "./baseSchemas.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { AuthOrchestrationOperateScope } from "./auth.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { WS_METHODS } from "./rpc.ts";
import {
  DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS,
  DISCUSSION_STAGE_REPORT_OUTPUT_SCHEMA,
  DiscussionAction,
  DiscussionAutopilotRecord,
  DiscussionDeliveryMemberRecord,
  DiscussionHistoryMeta,
  DiscussionHistoryWindow,
  DiscussionImplementationInheritanceMode,
  DiscussionImplementationLink,
  DiscussionImplementationStartPointInput,
  DiscussionImplementationStartPointResult,
  DiscussionInput,
  DiscussionMemberLatestThread,
  DiscussionMessage,
  DiscussionPlanVerdict,
  DiscussionReviewSnapshot,
  DiscussionRoundSummary,
  DiscussionStageReport,
  DiscussionStageReviewActionKind,
  DiscussionStageReviewRecord,
  DiscussionStageReviewRequest,
  DiscussionTurnIndexEntry,
  MAX_DISCUSSION_FOLLOW_UPS,
  MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
  MIN_DISCUSSION_FOLLOW_UPS,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowStartDiscussionImplementationInput,
  WorkflowStartDiscussionImplementationResult,
  discussionAiFollowUpConfigStep,
  discussionAutopilotStep,
  discussionImplStep,
  discussionMemberModelStep,
  discussionMessageStep,
  discussionReviewStep,
  discussionStageReviewStep,
  indexDiscussionStageReviews,
  indexDiscussionStageReviewsByTurn,
  isDiscussionAutopilotActive,
  isDiscussionAutopilotTerminal,
  isDiscussionStageReviewActive,
  isDiscussionValidReplyText,
  nextDiscussionAutopilotSeq,
  nextDiscussionImplementationSeq,
  nextDiscussionStageReviewSeq,
  resolveActiveDiscussionStageReview,
  resolveDiscussionAiFollowUpConfig,
  resolveDiscussionAutopilot,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionImplementationThreads,
  resolveDiscussionImplementations,
  resolveDiscussionMemberModels,
  resolveDiscussionReviewSnapshot,
  resolveDiscussionStageReviewByTurn,
  resolveDiscussionStageReviewForThread,
  resolveDiscussionStageReviews,
  resolveEffectiveDiscussionAiStageReviewDefaults,
} from "./workflow.ts";

const decodeAction = Schema.decodeSync(DiscussionAction);
const decodeInputOption = Schema.decodeUnknownOption(DiscussionInput);
const decodeMessage = Schema.decodeSync(DiscussionMessage);
const decodeMessageOption = Schema.decodeUnknownOption(DiscussionMessage);
const decodeSnapshot = Schema.decodeSync(DiscussionReviewSnapshot);
const decodeSnapshotOption = Schema.decodeUnknownOption(DiscussionReviewSnapshot);

const decodeAutopilotRecord = Schema.decodeSync(DiscussionAutopilotRecord);
const decodeAutopilotOption = Schema.decodeUnknownOption(DiscussionAutopilotRecord);
const decodePlanVerdict = Schema.decodeSync(DiscussionPlanVerdict);
const decodeSummary = Schema.decodeSync(DiscussionRoundSummary);
const decodeStageReport = Schema.decodeSync(DiscussionStageReport);
const decodeActionKind = Schema.decodeSync(DiscussionStageReviewActionKind);
const decodeStageReviewRecord = Schema.decodeSync(DiscussionStageReviewRecord);
const decodeStageReviewRecordOption = Schema.decodeUnknownOption(DiscussionStageReviewRecord);
const decodeActionOption = Schema.decodeUnknownOption(DiscussionAction);
const decodeDeliveryMemberRecord = Schema.decodeSync(DiscussionDeliveryMemberRecord);
const decodeDeliveryMemberRecordOption = Schema.decodeUnknownOption(DiscussionDeliveryMemberRecord);

describe("discussion implementation & review workflow contracts", () => {
  it("decodes linkImplementation actions, reviewTarget messages, and review snapshots", () => {
    const action = decodeAction({
      runId: "run-1",
      turn: 0,
      action: {
        _tag: "linkImplementation",
        threadId: "thread-impl-1",
        turn: 0,
        label: "  Neon  ",
        member: 1,
      },
    });
    expect(action.action).toEqual({
      _tag: "linkImplementation",
      threadId: ThreadId.make("thread-impl-1"),
      turn: 0,
      label: "Neon",
      member: 1,
    });

    const message = decodeMessage({
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Review the patch",
      models: [{ model: "gpt-5.4" }, { model: "gemini-4-neon" }],
      reviewTarget: { threadId: "thread-impl-1" },
    });
    expect(message.reviewTarget).toEqual({ threadId: ThreadId.make("thread-impl-1") });

    const snapshot = decodeSnapshot({
      threadId: "thread-impl-1",
      targetOid: "a".repeat(40),
      compareBase: "b".repeat(40),
      snapshotRef: "refs/t3/discussion-review/0123456789abcdef/turn-1",
      branch: "feat/loop",
      dirty: true,
      memberSync: {
        "0": "synced",
        "1": "skipped_dirty",
        "2": "failed",
        "3": "non_git",
      },
      createdAt: "2026-06-01T10:00:00.000Z",
    });
    expect(snapshot.memberSync).toEqual({
      "0": "synced",
      "1": "skipped_dirty",
      "2": "failed",
      "3": "non_git",
    });

    expect(
      Option.isNone(
        decodeSnapshotOption({
          ...snapshot,
          memberSync: { "0": "invalid_status" },
        }),
      ),
    ).toBe(true);
  });

  it("resolves implementation links per (threadId, turn), unique threads, and next sequence", () => {
    const t1 = ThreadId.make("thread-1");
    const t2 = ThreadId.make("thread-2");
    const link0: DiscussionImplementationLink = {
      threadId: t1,
      turn: 0,
      label: "Neon",
      member: 1,
      linkedAt: "2026-06-01T10:00:00.000Z",
    };
    const link0Updated: DiscussionImplementationLink = {
      threadId: t1,
      turn: 0,
      label: "Neon (updated)",
      member: 1,
      linkedAt: "2026-06-01T10:01:00.000Z",
    };
    const link1Other: DiscussionImplementationLink = {
      threadId: t2,
      turn: 1,
      label: "Codex",
      member: 0,
      linkedAt: "2026-06-01T10:02:00.000Z",
    };
    const link2Continue: DiscussionImplementationLink = {
      threadId: t1,
      turn: 2,
      label: "Neon",
      member: 1,
      linkedAt: "2026-06-01T10:03:00.000Z",
    };

    const steps = [
      { name: discussionImplStep(3), status: "completed", result: link2Continue },
      { name: discussionImplStep(1), status: "completed", result: link0Updated },
      { name: discussionImplStep(0), status: "completed", result: link0 },
      { name: discussionImplStep(2), status: "completed", result: link1Other },
      { name: discussionImplStep(4), status: "failed", result: link0 },
      { name: discussionImplStep(5), status: "completed", result: { bad: true } },
      { name: "reply-0-0-0", status: "completed", result: "hello" },
    ];

    expect(nextDiscussionImplementationSeq(steps)).toBe(6);
    expect(resolveDiscussionImplementations(steps)).toEqual([
      link0Updated,
      link1Other,
      link2Continue,
    ]);
    expect(resolveDiscussionImplementationThreads(steps)).toEqual([link1Other, link2Continue]);

    // Unlink tombstones remove all prior entries for that threadId, and a later link re-adds it.
    const unlinkedSteps = [
      ...steps,
      {
        name: discussionImplStep(6),
        status: "completed",
        result: { _tag: "unlink", threadId: t1, unlinkedAt: "2026-06-01T10:04:00.000Z" },
      },
    ];
    expect(resolveDiscussionImplementations(unlinkedSteps)).toEqual([link1Other]);
    expect(resolveDiscussionImplementationThreads(unlinkedSteps)).toEqual([link1Other]);

    const relinkedSteps = [
      ...unlinkedSteps,
      { name: discussionImplStep(7), status: "completed", result: link2Continue },
    ];
    expect(resolveDiscussionImplementations(relinkedSteps)).toEqual([link1Other, link2Continue]);
    expect(resolveDiscussionImplementationThreads(relinkedSteps)).toEqual([
      link1Other,
      link2Continue,
    ]);

    // R5-P2-4: Backfilling workspace: "worktree" on an earlier turn preserves chronological order
    // so the latest turn's label and turn number stay last.
    const tMulti = ThreadId.make("thread-multi-backfill");
    const backfillSteps = [
      {
        name: discussionImplStep(0),
        status: "completed",
        result: {
          threadId: tMulti,
          turn: 0,
          label: "label-0",
          linkedAt: "2026-06-01T10:00:00.000Z",
        },
      },
      {
        name: discussionImplStep(1),
        status: "completed",
        result: {
          threadId: tMulti,
          turn: 1,
          label: "label-1",
          workspace: "worktree",
          linkedAt: "2026-06-01T10:05:00.000Z",
        },
      },
      {
        name: discussionImplStep(2),
        status: "completed",
        result: {
          threadId: tMulti,
          turn: 0,
          label: "label-0",
          workspace: "worktree",
          linkedAt: "2026-06-01T10:00:00.000Z",
        },
      },
    ];
    const resolvedBackfill = resolveDiscussionImplementations(backfillSteps);
    expect(
      resolvedBackfill.map((item) => ({
        turn: item.turn,
        label: item.label,
        workspace: item.workspace,
      })),
    ).toEqual([
      { turn: 0, label: "label-0", workspace: "worktree" },
      { turn: 1, label: "label-1", workspace: "worktree" },
    ]);
    const latestThreadLink = resolveDiscussionImplementationThreads(backfillSteps)[0];
    expect(latestThreadLink?.turn).toBe(1);
    expect(latestThreadLink?.label).toBe("label-1");
    expect(latestThreadLink?.workspace).toBe("worktree");
  });

  it("resolves review snapshots for completed review-<turn> steps only", () => {
    const snap: DiscussionReviewSnapshot = {
      threadId: ThreadId.make("thread-impl"),
      targetOid: "c".repeat(40),
      compareBase: "d".repeat(40),
      snapshotRef: null,
      branch: "main",
      dirty: false,
      memberSync: { "0": "synced" },
      createdAt: "2026-06-01T10:05:00.000Z",
    };
    const steps = [
      { name: discussionReviewStep(1), status: "completed", result: snap },
      { name: discussionReviewStep(2), status: "failed", result: snap },
      { name: discussionReviewStep(3), status: "completed", result: { invalid: true } },
    ];

    expect(resolveDiscussionReviewSnapshot(steps, 1)).toEqual(snap);
    expect(resolveDiscussionReviewSnapshot(steps, 2)).toBeNull();
    expect(resolveDiscussionReviewSnapshot(steps, 3)).toBeNull();
    expect(resolveDiscussionReviewSnapshot(steps, 4)).toBeNull();
  });

  it("decodes DiscussionImplementationLink with and without inheritedFrom and validates startDiscussionImplementation contracts", () => {
    const decodeLink = Schema.decodeUnknownSync(DiscussionImplementationLink);
    const decodeLinkOption = Schema.decodeUnknownOption(DiscussionImplementationLink);
    const decodeStartInput = Schema.decodeUnknownSync(WorkflowStartDiscussionImplementationInput);
    const decodeStartInputOption = Schema.decodeUnknownOption(
      WorkflowStartDiscussionImplementationInput,
    );
    const decodeStartResult = Schema.decodeUnknownSync(WorkflowStartDiscussionImplementationResult);
    const decodeMode = Schema.decodeUnknownSync(DiscussionImplementationInheritanceMode);

    expect(decodeMode("native_fork")).toBe("native_fork");
    expect(decodeMode("portable_context")).toBe("portable_context");
    expect(decodeMode("fresh")).toBe("fresh");

    // Existing SQLite rows without inheritedFrom stay backwards-compatible.
    const legacyLink = decodeLink({
      threadId: "thread-legacy",
      turn: 0,
      label: "Neon",
      member: 1,
      linkedAt: "2026-06-01T10:00:00.000Z",
    });
    expect(legacyLink.inheritedFrom).toBeUndefined();

    const inheritedLink = decodeLink({
      threadId: "thread-inherited",
      turn: 2,
      member: 1,
      inheritedFrom: { member: 1, mode: "native_fork" },
      linkedAt: "2026-06-01T10:05:00.000Z",
    });
    expect(inheritedLink.inheritedFrom).toEqual({ member: 1, mode: "native_fork" });
    expect(
      Option.isNone(
        decodeLinkOption({
          threadId: "thread-bad-mode",
          turn: 0,
          inheritedFrom: { member: 0, mode: "fresh" },
          linkedAt: "2026-06-01T10:05:00.000Z",
        }),
      ),
    ).toBe(true);

    const startInput = decodeStartInput({
      idempotencyKey: "impl-key-1",
      runId: "run-disc-1",
      turn: 1,
      titleSeed: "Implement caching fix",
      text: "/swarm Implement caching fix",
      modelSelection: {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
      },
      runtimeMode: "full-access",
      workspace: "worktree",
      baseRef: "main",
      label: "Neon",
      member: 1,
      inheritMemberMemory: true,
      useSwarm: true,
    });
    expect(startInput.inheritMemberMemory).toBe(true);
    expect(startInput.useSwarm).toBe(true);
    expect(
      Option.isNone(
        decodeStartInputOption({
          ...startInput,
          text: "   ",
        }),
      ),
    ).toBe(true);

    const result = decodeStartResult({
      threadId: "thread-impl-new",
      inheritanceMode: "portable_context",
      fallbackReason: "Used public-only context.",
    });
    expect(result).toEqual({
      threadId: ThreadId.make("thread-impl-new"),
      inheritanceMode: "portable_context",
      fallbackReason: "Used public-only context.",
    });
  });

  it("validates discussion followUps bounds from 1 to 50", () => {
    expect(MIN_DISCUSSION_FOLLOW_UPS).toBe(1);
    expect(MAX_DISCUSSION_FOLLOW_UPS).toBe(50);

    const baseMessage = {
      visibility: "public" as const,
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Debate trade-offs",
      models: [{ model: "gpt-5.4" }, { model: "gemini-4-neon" }],
    };

    for (const count of [1, 20, 50]) {
      expect(decodeMessage({ ...baseMessage, followUps: count }).followUps).toBe(count);
      expect(
        Option.isSome(
          decodeInputOption({
            project: "proj-1",
            baseRef: "a".repeat(40),
            question: "Debate trade-offs",
            mode: "chat",
            chat: {
              visibility: "public",
              recipients: [0, 1],
              automatic: true,
              followUps: count,
              quotes: [],
            },
            participants: [
              { name: "Codex", instanceId: "codex", model: "gpt-5.4" },
              { name: "AGY", instanceId: "antigravity", model: "gemini-4-neon" },
            ],
          }),
        ),
      ).toBe(true);
    }

    for (const invalid of [0, -1, 51]) {
      expect(Option.isNone(decodeMessageOption({ ...baseMessage, followUps: invalid }))).toBe(true);
    }
  });

  it("decodes stage review contracts, actions, and step resolvers", () => {
    const decodeReportOption = Schema.decodeUnknownOption(DiscussionStageReport);
    const decodeRecord = Schema.decodeSync(DiscussionStageReviewRecord);
    const decodeStartInput = Schema.decodeSync(WorkflowStartDiscussionImplementationInput);
    const decodeStartResult = Schema.decodeSync(WorkflowStartDiscussionImplementationResult);

    expect(DISCUSSION_STAGE_REPORT_OUTPUT_SCHEMA.type).toBe("object");
    expect(
      Option.isSome(
        decodeReportOption({
          stage: "Phase 1",
          status: "ready_for_review",
          completed: ["Implemented stage handoff card"],
          verification: ["vp run check passed"],
          deviations: ["Skipped legacy endpoint"],
          openQuestions: ["Should follow-ups default to 2?"],
          screenshots: ["/tmp/stage-1.png"],
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeReportOption({
          stage: "Phase 1",
          status: "unknown_status",
          completed: [],
          verification: [],
        }),
      ),
    ).toBe(true);

    const cancelAction = decodeAction({
      runId: "run-1",
      turn: 0,
      action: { _tag: "cancelStageReview", reviewId: "stage-review:abc" },
    });
    expect(cancelAction.action).toEqual({
      _tag: "cancelStageReview",
      reviewId: "stage-review:abc",
    });

    const resolveAction = decodeAction({
      runId: "run-1",
      turn: 0,
      action: { _tag: "resolveStageReview", reviewId: "stage-review:abc", resolution: "accepted" },
    });
    expect(resolveAction.action).toEqual({
      _tag: "resolveStageReview",
      reviewId: "stage-review:abc",
      resolution: "accepted",
    });

    const startInput = decodeStartInput({
      idempotencyKey: "impl-stage-1",
      runId: "run-disc-1",
      turn: 2,
      titleSeed: "Phase 1",
      text: "Implement phase 1",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      runtimeMode: "full-access",
      workspace: "worktree",
      continueThreadId: "thread-impl-1",
      stageReview: {
        stage: "Phase 1",
        focus: "Check visual layout",
        followUps: 2,
      },
      resolveStageReviewId: "stage-review:prev",
    });
    expect(startInput.continueThreadId).toBe(ThreadId.make("thread-impl-1"));
    expect(startInput.stageReview).toEqual({
      stage: "Phase 1",
      focus: "Check visual layout",
      followUps: 2,
    });
    expect(startInput.resolveStageReviewId).toBe("stage-review:prev");

    const startResult = decodeStartResult({
      threadId: "thread-impl-1",
      inheritanceMode: "fresh",
      implementationRunId: "run-impl-1",
      stageReviewId: "stage-review:abc",
    });
    expect(startResult.implementationRunId).toBe(RunId.make("run-impl-1"));
    expect(startResult.stageReviewId).toBe("stage-review:abc");

    const t1 = ThreadId.make("thread-impl-1");
    const armed = decodeRecord({
      reviewId: "stage-review:1",
      threadId: t1,
      implementationRunId: "run-impl-1",
      stage: "Phase 1",
      followUps: 2,
      discussionExecutionId: "exec-1",
      status: "armed",
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    const awaiting = decodeRecord({
      ...armed,
      status: "awaiting_confirmation",
      reviewTurn: 3,
      snapshotOid: "a".repeat(40),
      stale: false,
      updatedAt: "2026-06-01T10:05:00.000Z",
    });
    const steps = [
      { name: discussionStageReviewStep(1), status: "completed", result: awaiting },
      { name: discussionStageReviewStep(0), status: "completed", result: armed },
      { name: discussionStageReviewStep(2), status: "failed", result: { bad: true } },
    ];
    expect(nextDiscussionStageReviewSeq(steps)).toBe(3);
    expect(resolveDiscussionStageReviews(steps)).toEqual([awaiting]);
    expect(isDiscussionStageReviewActive(awaiting)).toBe(true);
    expect(resolveActiveDiscussionStageReview(steps)).toEqual(awaiting);
    expect(resolveDiscussionStageReviewByTurn(steps, 3)).toEqual(awaiting);
    expect(resolveDiscussionStageReviewByTurn(steps, 3, "stage-review:1")).toEqual(awaiting);
    expect(resolveDiscussionStageReviewByTurn(steps, 3, "stage-review:other")).toBeNull();
    expect(resolveDiscussionStageReviewByTurn(steps, 2)).toBeNull();
    expect(indexDiscussionStageReviewsByTurn(steps).get(3)).toEqual([awaiting]);
    expect(resolveDiscussionStageReviewForThread(steps, t1)).toEqual(awaiting);
    const indexed = indexDiscussionStageReviews(steps);
    expect(indexed.all).toEqual([awaiting]);
    expect(indexed.active).toEqual(awaiting);
    expect(indexed.latestFailed).toBeNull();
    expect(indexed.byTurn.get(3)).toEqual([awaiting]);
    expect(indexed.latestByThread.get(t1)).toEqual(awaiting);
    const failedWithReasonCode = decodeRecord({
      ...armed,
      reviewId: "stage-review:2",
      status: "failed",
      reasonCode: "shared_root_dirty",
      reason: "Current workspace has uncommitted changes.",
      updatedAt: "2026-06-01T10:06:00.000Z",
    });
    expect(failedWithReasonCode.reasonCode).toBe("shared_root_dirty");
    expect(
      indexDiscussionStageReviews([
        ...steps,
        { name: discussionStageReviewStep(3), status: "completed", result: failedWithReasonCode },
      ]).latestFailed,
    ).toEqual(failedWithReasonCode);

    // R13: an older awaiting_confirmation review appending stale:true at a higher seq must NOT
    // reorder ahead of a newer armed review or shadow active/latestByThread priority.
    const review2Armed = decodeRecord({
      ...armed,
      reviewId: "stage-review:2",
      stage: "Phase 2",
      status: "armed",
      createdAt: "2026-06-01T10:06:00.000Z",
      updatedAt: "2026-06-01T10:06:00.000Z",
    });
    const review1Stale = decodeRecord({
      ...awaiting,
      stale: true,
      updatedAt: "2026-06-01T10:07:00.000Z",
    });
    const interleaved = indexDiscussionStageReviews([
      { name: discussionStageReviewStep(0), status: "completed", result: armed },
      { name: discussionStageReviewStep(1), status: "completed", result: awaiting },
      { name: discussionStageReviewStep(2), status: "completed", result: review2Armed },
      { name: discussionStageReviewStep(3), status: "completed", result: review1Stale },
    ]);
    expect(interleaved.all.map((item) => item.reviewId)).toEqual([
      "stage-review:1",
      "stage-review:2",
    ]);
    expect(interleaved.active).toEqual(review2Armed);
    expect(interleaved.latestByThread.get(t1)).toEqual(review2Armed);

    // Stage review followUps accepts 0..50, autoSummarize is optional boolean,
    // V2 maxAutoRevisions must be strictly 0 | 1 | 2 | 3, and standalone resolveStageReview only accepts "accepted".
    const decodeStageReq = Schema.decodeUnknownOption(DiscussionStageReviewRequest);
    expect(Option.isSome(decodeStageReq({ followUps: 0 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ followUps: 1 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ followUps: 2 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ followUps: 4 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ followUps: 20, autoSummarize: false }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ followUps: 50, autoSummarize: true }))).toBe(true);
    expect(Option.isNone(decodeStageReq({ followUps: -1 }))).toBe(true);
    expect(Option.isNone(decodeStageReq({ followUps: 51 }))).toBe(true);
    expect(Option.isNone(decodeStageReq({ followUps: 1.5 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ maxAutoRevisions: 0 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ maxAutoRevisions: 1 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ maxAutoRevisions: 2 }))).toBe(true);
    expect(Option.isSome(decodeStageReq({ maxAutoRevisions: 3 }))).toBe(true);
    expect(Option.isNone(decodeStageReq({ maxAutoRevisions: 4 }))).toBe(true);
    expect(Option.isNone(decodeStageReq({ maxAutoRevisions: -1 }))).toBe(true);

    const v2Chained = decodeRecord({
      ...awaiting,
      reviewId: "stage-review:child-1",
      rootReviewId: "stage-review:1",
      parentReviewId: "stage-review:1",
      maxAutoRevisions: 2,
      autoRevisionCount: 1,
      skippedOutsideRootScreenshotCount: 2,
      verdict: {
        decision: "revise",
        reason: "Two blockers found.",
        blockers: ["Fix layout collapse", "Guard empty input"],
      },
      autoStopReason: "revision_limit_reached",
    });
    expect(v2Chained.rootReviewId).toBe("stage-review:1");
    expect(v2Chained.verdict?.decision).toBe("revise");
    expect(v2Chained.skippedOutsideRootScreenshotCount).toBe(2);
    expect(v2Chained.autoStopReason).toBe("revision_limit_reached");

    const decodeActionOption = Schema.decodeUnknownOption(DiscussionAction);
    expect(
      Option.isSome(
        decodeActionOption({
          runId: "run-1",
          turn: 0,
          action: {
            _tag: "resolveStageReview",
            reviewId: "stage-review:1",
            resolution: "accepted",
          },
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeActionOption({
          runId: "run-1",
          turn: 0,
          action: {
            _tag: "resolveStageReview",
            reviewId: "stage-review:1",
            resolution: "continued",
          },
        }),
      ),
    ).toBe(true);

    expect(
      Option.isSome(
        decodeActionOption({
          runId: "run-1",
          turn: 0,
          action: {
            _tag: "setAiFollowUpConfig",
            enabled: true,
            followUps: 20,
            autoSummarize: false,
          },
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeActionOption({
          runId: "run-1",
          turn: 0,
          action: {
            _tag: "setAiFollowUpConfig",
            enabled: true,
            followUps: 51,
          },
        }),
      ),
    ).toBe(true);
    const aiFollowUpSteps = [
      {
        name: discussionMessageStep(1),
        status: "completed" as const,
        result: {
          visibility: "public",
          recipients: [0, 1],
          automatic: true,
          followUps: 20,
          quotes: [],
          question: "Use 20 follow-ups",
          models: [{ model: "gpt-5.4" }, { model: "claude-opus-4-6" }],
        },
      },
      {
        name: discussionAiFollowUpConfigStep(0),
        status: "completed" as const,
        result: {
          enabled: true,
          followUps: 15,
          autoSummarize: true,
          afterTurn: 1,
        },
      },
    ];
    expect(resolveDiscussionAiFollowUpConfig(aiFollowUpSteps)).toEqual({
      enabled: true,
      followUps: 15,
      autoSummarize: true,
      afterTurn: 1,
      nextStepSeq: 1,
    });
    expect(resolveEffectiveDiscussionAiStageReviewDefaults(aiFollowUpSteps)).toEqual({
      enabled: true,
      followUps: 15,
      autoSummarize: true,
      latestUserGroupTurn: 1,
      nextStepSeq: 1,
    });
    // A newer user group turn supersedes an older explicit ai-follow-up snapshot when enabled.
    expect(
      resolveEffectiveDiscussionAiStageReviewDefaults([
        ...aiFollowUpSteps,
        {
          name: discussionMessageStep(2),
          status: "completed" as const,
          result: {
            visibility: "public",
            recipients: [0, 1],
            automatic: true,
            followUps: 12,
            autoSummarize: true,
            quotes: [],
            question: "Use 12 follow-ups with summary",
            models: [{ model: "gpt-5.4" }, { model: "claude-opus-4-6" }],
          },
        },
      ]),
    ).toEqual({
      enabled: true,
      followUps: 12,
      autoSummarize: true,
      latestUserGroupTurn: 2,
      nextStepSeq: 1,
    });

    expect(isDiscussionValidReplyText("Looks good")).toBe(true);
    expect(isDiscussionValidReplyText("   ")).toBe(false);
    expect(isDiscussionValidReplyText("[[PASS]]")).toBe(false);
  });

  it("decodes discussion autopilot contracts, actions, relaxed record bounds, and step resolvers", () => {
    expect(decodeActionKind("revise")).toBe("revise");
    expect(decodeActionKind("advance")).toBe("advance");
    expect(decodeActionKind("collect_report")).toBe("collect_report");

    // Record maxAutoRevisions accepts up to 50 while request stays strictly 0..3.
    const highRevisionRecord = decodeStageReviewRecord({
      reviewId: "stage-review:ap-1",
      threadId: "thread-impl-1",
      stage: "Stage 1",
      followUps: 2,
      maxAutoRevisions: MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
      autoRevisionCount: 8,
      autopilotId: "ap-1",
      isFinalAudit: true,
      actionKind: "advance",
      status: "awaiting_confirmation",
      verdict: {
        decision: "needs_human",
        reason: "Pause rule matched",
        blockers: [],
        pauseTriggered: true,
        pauseEvidence: "Migration touches production schema",
        goalCompleted: false,
      },
      autoStopReason: "pause_rule_triggered",
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:05:00.000Z",
    });
    expect(highRevisionRecord.maxAutoRevisions).toBe(50);
    expect(highRevisionRecord.autoStopReason).toBe("pause_rule_triggered");
    expect(highRevisionRecord.verdict?.pauseTriggered).toBe(true);
    expect(highRevisionRecord.verdict?.pauseEvidence).toBe("Migration touches production schema");
    expect(highRevisionRecord.verdict?.goalCompleted).toBe(false);
    expect(
      Option.isNone(
        decodeStageReviewRecordOption({
          ...highRevisionRecord,
          maxAutoRevisions: MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS + 1,
        }),
      ),
    ).toBe(true);

    // Stage report optional autopilot fields stay optional in both schema and output JSON schema.
    expect(DISCUSSION_STAGE_REPORT_OUTPUT_SCHEMA.required).toEqual([
      "stage",
      "status",
      "completed",
      "verification",
    ]);
    const report = decodeStageReport({
      stage: "Phase 2",
      status: "ready_for_review",
      completed: ["Implemented state machine"],
      verification: ["vp test run passed"],
      goalCompleted: true,
      remainingStages: [],
      pauseTriggered: false,
    });
    expect(report.goalCompleted).toBe(true);
    expect(report.remainingStages).toEqual([]);
    expect(report.pauseTriggered).toBe(false);

    const planVerdict = decodePlanVerdict({
      decision: "continue",
      reason: "Clarify retry semantics",
      openPoints: ["Confirm crash recovery order"],
      pauseTriggered: false,
    });
    const summary = decodeSummary({
      model: "gpt-5.4",
      headline: "Plan convergence",
      conclusions: [],
      disagreements: [],
      decisions: [],
      planVerdict,
      evaluatedPauseRule: "Pause before schema drops",
    });
    expect(summary.planVerdict).toEqual(planVerdict);
    expect(summary.evaluatedPauseRule).toBe("Pause before schema drops");
    expect(
      decodeSummary({
        model: "gpt-5.4",
        headline: "No rule",
        conclusions: [],
        disagreements: [],
        decisions: [],
        evaluatedPauseRule: null,
      }).evaluatedPauseRule,
    ).toBeNull();

    const autopilotMsg = decodeMessage({
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Converge open points",
      models: [{ model: "gpt-5.4" }, { model: "gemini-4-neon" }],
      reviewTarget: {
        threadId: "thread-impl-1",
        autopilotId: "ap-1",
        isFinalAudit: true,
      },
      autopilotTurn: {
        autopilotId: "ap-1",
        kind: "final_audit",
        pauseRule: "Pause before deleting tables",
      },
    });
    expect(autopilotMsg.reviewTarget?.autopilotId).toBe("ap-1");
    expect(autopilotMsg.reviewTarget?.isFinalAudit).toBe(true);
    expect(autopilotMsg.autopilotTurn).toEqual({
      autopilotId: "ap-1",
      kind: "final_audit",
      pauseRule: "Pause before deleting tables",
    });

    const implementer = {
      member: 0,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      workspace: "worktree" as const,
      runtimeMode: "full-access" as const,
      inheritMemberMemory: true,
      followUps: 2 as const,
      useSwarm: false,
    };

    const record0 = decodeAutopilotRecord({
      pauseAfterStagePass: true,
      autopilotId: "ap-1",
      status: "running",
      phase: "discussing",
      implementer,
      pauseRule: "Ask before touching auth",
      initialBaseRef: "a".repeat(40),
      stageCount: 0,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    });
    const record1 = decodeAutopilotRecord({
      ...record0,
      status: "delivered",
      phase: "implementing",
      activeThreadId: "thread-impl-1",
      activeReviewId: "stage-review:ap-2",
      stageCount: 2,
      revisionCount: 1,
      deliverySummary: "All stages verified and delivered.",
      updatedAt: "2026-12-21T10:30:00.000Z",
    });

    expect(record0.pauseAfterStagePass).toBe(true);
    expect(isDiscussionAutopilotActive(record0)).toBe(true);
    expect(isDiscussionAutopilotTerminal(record0)).toBe(false);
    expect(isDiscussionAutopilotActive(record1)).toBe(false);
    expect(isDiscussionAutopilotTerminal(record1)).toBe(true);
    expect(
      Option.isNone(
        decodeAutopilotOption({
          ...record0,
          pauseRule: "x".repeat(DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS + 1),
        }),
      ),
    ).toBe(true);

    const autopilotSteps = [
      { name: discussionAutopilotStep(1), status: "completed", result: record1 },
      { name: discussionAutopilotStep(0), status: "completed", result: record0 },
      { name: discussionAutopilotStep(2), status: "failed", result: { bad: true } },
    ];
    expect(nextDiscussionAutopilotSeq(autopilotSteps)).toBe(3);
    expect(resolveDiscussionAutopilot(autopilotSteps)).toEqual(record1);
    expect(resolveDiscussionAutopilotWithSeq(autopilotSteps)).toEqual({ seq: 1, record: record1 });
    expect(resolveDiscussionAutopilot([])).toBeNull();
    expect(resolveDiscussionAutopilotWithSeq([])).toBeNull();

    for (const action of [
      {
        _tag: "startAutopilot",
        idempotencyKey: "ap-start-1",
        pauseAfterStagePass: true,
        implementer,
        pauseRule: "  Ask before billing changes  ",
      },
      { _tag: "pauseAutopilot", reason: "Taking a quick look" },
      { _tag: "resumeAutopilot", idempotencyKey: "ap-resume-1", pauseRule: null },
      {
        _tag: "resumeAutopilot",
        idempotencyKey: "ap-resume-2",
        pauseAfterStagePass: false,
        expectedAutopilotId: "ap-1",
        expectedPausedSeq: 1,
      },
      { _tag: "stopAutopilot", reason: "Emergency stop" },
      { _tag: "updateAutopilotRule", pauseAfterStagePass: true },
      { _tag: "updateAutopilotRule", pauseRule: null },
      { _tag: "updateAutopilotRule", pauseRule: "Ask before deploy" },
    ]) {
      expect(Option.isSome(decodeActionOption({ runId: "run-1", turn: 0, action }))).toBe(true);
    }

    expect(
      Option.isNone(
        decodeActionOption({
          runId: "run-1",
          turn: 0,
          action: {
            _tag: "updateAutopilotRule",
            pauseRule: "x".repeat(DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS + 1),
          },
        }),
      ),
    ).toBe(true);

    expect(clientRpcRequiredScopes(WS_METHODS.workflowsUpdateDiscussion, undefined)).toEqual([
      AuthOrchestrationOperateScope,
    ]);

    const legacyFailure = decodeDeliveryMemberRecord({
      mode: "failed_pre_send",
      originalChars: 132_450,
      reason:
        "Input exceeds the 120,000-character limit (132,450 chars after expansion) and was not sent.",
    });
    expect(legacyFailure.reasonCode).toBeUndefined();

    const structuredFailure = decodeDeliveryMemberRecord({
      mode: "failed_pre_send",
      originalChars: 145_230,
      reason:
        "Current turn and attachments exceed the 120,000-character input limit (145,230 / 118,000 available chars) and were not sent.",
      reasonCode: "input_limit_exceeded",
      actualChars: 145_230,
      limitChars: 118_000,
      maxInputChars: 120_000,
    });
    expect(structuredFailure.reasonCode).toBe("input_limit_exceeded");
    expect(structuredFailure.actualChars).toBe(145_230);
    expect(structuredFailure.limitChars).toBe(118_000);
    expect(structuredFailure.maxInputChars).toBe(120_000);

    const attachmentFailure = decodeDeliveryMemberRecord({
      mode: "failed_pre_send",
      reason: "You can attach up to 8 files per message or question response.",
      reasonCode: "attachment_limit_exceeded",
      attachmentCount: 10,
      maxAttachments: 8,
      totalImageBytes: 90 * 1024 * 1024,
      maxTotalImageBytes: 80 * 1024 * 1024,
      historyFileBytes: 60 * 1024 * 1024,
      maxHistoryFileBytes: 50 * 1024 * 1024,
    });
    expect(attachmentFailure.attachmentCount).toBe(10);
    expect(attachmentFailure.maxAttachments).toBe(8);
    expect(attachmentFailure.totalImageBytes).toBe(90 * 1024 * 1024);
    expect(attachmentFailure.maxTotalImageBytes).toBe(80 * 1024 * 1024);
    expect(attachmentFailure.historyFileBytes).toBe(60 * 1024 * 1024);
    expect(attachmentFailure.maxHistoryFileBytes).toBe(50 * 1024 * 1024);

    const { verdict: _verdict, ...withoutVerdict } = highRevisionRecord;
    const userApprovedReview = decodeStageReviewRecord({
      ...withoutVerdict,
      autoStopReason: "verdict_unavailable",
      userApprovedContinuation: true,
      userApprovedAt: "2026-12-21T10:06:00.000Z",
    });
    expect(userApprovedReview.verdict).toBeUndefined();
    expect(userApprovedReview.userApprovedContinuation).toBe(true);
    expect(userApprovedReview.userApprovedAt).toBe("2026-12-21T10:06:00.000Z");

    expect(
      Option.isNone(
        decodeDeliveryMemberRecordOption({
          ...structuredFailure,
          reasonCode: "unknown_code",
        }),
      ),
    ).toBe(true);
  });

  it("decodes selectable start-branch preview and split Autopilot start vs delivery compare base with legacy compat", () => {
    const decodeStartInput = Schema.decodeSync(DiscussionImplementationStartPointInput);
    const decodeStartResult = Schema.decodeSync(DiscussionImplementationStartPointResult);
    expect(decodeStartInput({ project: "proj-1", baseRef: "  feature/auth  " })).toEqual({
      project: "proj-1",
      baseRef: "feature/auth",
    });
    expect(
      decodeStartResult({
        source: "selected_ref",
        branch: "feature/auth",
        commitOid: "a".repeat(40),
        dirty: true,
        isDetached: false,
        defaultBranch: "main",
        deliveryCompareRef: "main",
        deliveryCompareOid: "b".repeat(40),
      }),
    ).toMatchObject({
      source: "selected_ref",
      branch: "feature/auth",
      deliveryCompareRef: "main",
    });

    const splitRecord = decodeAutopilotRecord({
      autopilotId: "ap-split",
      status: "running",
      phase: "implementing",
      implementer: {
        workspace: "worktree",
        runtimeMode: "full-access",
        inheritMemberMemory: false,
        followUps: 2,
        baseRef: "feature/auth",
        expectedStartOid: "a".repeat(40),
      },
      initialBaseRef: "a".repeat(40),
      startBranch: "feature/auth",
      deliveryCompareBase: "b".repeat(40),
      deliveryCompareRef: "main",
      stageCount: 0,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    expect(splitRecord.initialBaseRef).toBe("a".repeat(40));
    expect(splitRecord.deliveryCompareBase).toBe("b".repeat(40));
    expect(splitRecord.deliveryCompareRef).toBe("main");
    expect(splitRecord.startBranch).toBe("feature/auth");

    // Legacy persisted Autopilot records without split fields must still decode cleanly.
    const legacyRecord = decodeAutopilotRecord({
      autopilotId: "ap-legacy",
      status: "running",
      phase: "implementing",
      implementer: {
        workspace: "worktree",
        runtimeMode: "full-access",
        inheritMemberMemory: false,
        followUps: 2,
      },
      initialBaseRef: "c".repeat(40),
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 1,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    expect(legacyRecord.initialBaseRef).toBe("c".repeat(40));
    expect(legacyRecord.deliveryCompareBase).toBeUndefined();
    expect(legacyRecord.deliveryCompareRef).toBeUndefined();
  });

  it("decodes opt-in bounded discussion history window and detail metadata while staying backward compatible", () => {
    const decodeGetInput = Schema.decodeUnknownSync(WorkflowRunGetInput);
    const decodeGetInputOption = Schema.decodeUnknownOption(WorkflowRunGetInput);
    const decodeWindowOption = Schema.decodeUnknownOption(DiscussionHistoryWindow);
    const decodeTurnEntry = Schema.decodeUnknownSync(DiscussionTurnIndexEntry);
    const decodeMemberThread = Schema.decodeUnknownSync(DiscussionMemberLatestThread);
    const decodeHistoryMeta = Schema.decodeUnknownSync(DiscussionHistoryMeta);
    const decodeRunDetail = Schema.decodeUnknownSync(WorkflowRunDetail);

    // Unbounded legacy call without discussionWindow still decodes cleanly.
    expect(decodeGetInput({ runId: "run-1" })).toEqual({ runId: "run-1" });

    // Bounded call with window options decodes and trims scope.
    expect(
      decodeGetInput({
        runId: "run-1",
        discussionWindow: {
          tailTurns: 12,
          beforeTurn: 10,
          throughTurn: 2,
          limitTurns: 16,
          scope: " 0,2 ",
          memberMemoryThroughTurn: 8,
          includeIndependentForMembers: [0, 2],
        },
      }),
    ).toEqual({
      runId: "run-1",
      discussionWindow: {
        tailTurns: 12,
        beforeTurn: 10,
        throughTurn: 2,
        limitTurns: 16,
        scope: "0,2",
        memberMemoryThroughTurn: 8,
        includeIndependentForMembers: [0, 2],
      },
    });

    // Rejects invalid bounds and blank scope.
    expect(Option.isNone(decodeWindowOption({ tailTurns: 0 }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ limitTurns: 0 }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ beforeTurn: -1 }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ throughTurn: -1 }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ memberMemoryThroughTurn: -1 }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ includeIndependentForMembers: [-1] }))).toBe(true);
    expect(Option.isNone(decodeWindowOption({ scope: "   " }))).toBe(true);
    expect(
      Option.isNone(decodeGetInputOption({ runId: "run-1", discussionWindow: { tailTurns: -2 } })),
    ).toBe(true);

    const turnEntry = decodeTurnEntry({
      turn: 3,
      visibility: "group",
      audience: [0, 2],
      scope: "0,2",
      automatic: true,
      shareOnly: false,
      questionPreview: "Review the bounded query plan",
      startedAt: "2026-06-01T10:00:00.000Z",
      endedAt: "2026-06-01T10:01:00.000Z",
      replyCount: 2,
      hasSummary: true,
      summaryStatus: "completed",
      summaryUpdatedAt: "2026-06-01T10:02:00.000Z",
      isRunning: false,
      reviewThreadId: "thread-impl-1",
      stageReviewId: "stage-review:1",
      stageReviewStage: "Phase 1",
      hasEffectiveReview: true,
      independentReplyMembers: [0, 2],
    });
    expect(turnEntry.reviewThreadId).toBe(ThreadId.make("thread-impl-1"));
    expect(turnEntry.summaryUpdatedAt).toBe("2026-06-01T10:02:00.000Z");
    expect(turnEntry.independentReplyMembers).toEqual([0, 2]);

    const memberThread = decodeMemberThread({
      member: 1,
      scope: "public",
      threadId: "thread-member-1",
      turnId: "turn-42",
      environmentId: "env-remote",
      turn: 4,
      pass: 1,
      status: "completed",
      latestStatus: "failed",
      latestStatusTurn: 5,
      latestStatusPass: 0,
      completedPublic: true,
    });
    expect(memberThread.threadId).toBe(ThreadId.make("thread-member-1"));
    expect(memberThread.turnId).toBe(TurnId.make("turn-42"));
    expect(memberThread.environmentId).toBe(EnvironmentId.make("env-remote"));
    expect(memberThread.pass).toBe(1);
    expect(memberThread.latestStatus).toBe("failed");

    const threadlessMember = decodeMemberThread({
      member: 2,
      scope: "public",
      threadId: null,
      environmentId: null,
      turn: 4,
      pass: 0,
      status: "failed",
      latestStatus: "failed",
      latestStatusTurn: 4,
      latestStatusPass: 0,
    });
    expect(threadlessMember.threadId).toBeNull();

    const history = decodeHistoryMeta({
      totalTurns: 5,
      loadedTurns: [3, 4],
      oldestLoadedTurn: 3,
      hasMoreEarlier: true,
      turnIndex: [turnEntry],
      memberLatestThreads: [memberThread, threadlessMember],
      memberMemoryThreads: [memberThread],
    });
    expect(history.hasMoreEarlier).toBe(true);
    expect(history.memberMemoryThreads).toEqual([memberThread]);

    const baseRun = {
      runId: "run-1",
      workflow: "t3.discussion",
      version: 1,
      title: "Bounded discussion",
      status: "waiting" as const,
      detail: "message-5",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:05:00.000Z",
      endedAt: null,
    };
    const withoutHistory = decodeRunDetail({
      run: baseRun,
      steps: [],
      references: [],
    });
    expect(withoutHistory.discussionHistory).toBeUndefined();

    const withHistory = decodeRunDetail({
      run: baseRun,
      steps: [],
      references: [],
      discussionHistory: history,
    });
    expect(withHistory.discussionHistory).toEqual(history);
  });

  it("decodes setMemberModel actions and resolves persisted member model overrides across turns", () => {
    const action = decodeAction({
      runId: "run-1",
      turn: 2,
      action: {
        _tag: "setMemberModel",
        member: 1,
        model: "  gemini-3.1-pro  ",
        options: [{ id: "thinkingLevel", value: "high" }],
      },
    });
    expect(action.action).toEqual({
      _tag: "setMemberModel",
      member: 1,
      model: "gemini-3.1-pro",
      options: [{ id: "thinkingLevel", value: "high" }],
    });

    const participants = [
      {
        name: "Codex",
        instanceId: ProviderInstanceId.make("inst-codex"),
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      {
        name: "Gemini",
        instanceId: ProviderInstanceId.make("inst-gemini"),
        model: "gemini-3.2-flash",
        options: [{ id: "thinkingLevel", value: "low" }],
      },
    ];
    const turn1Message = decodeMessage({
      visibility: "public",
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Turn 1",
      models: [
        { model: "gpt-5.4", options: [{ id: "reasoningEffort", value: "high" }] },
        { model: "gemini-3.2-flash", options: [{ id: "thinkingLevel", value: "medium" }] },
      ],
    });

    // Override recorded after turn 1 wins even when open wait step `message-2` precedes it in steps order,
    // and omitting options clears stale options from turn 1.
    const afterOverride = resolveDiscussionMemberModels(participants, [
      { name: discussionMessageStep(1), status: "completed", result: turn1Message },
      { name: discussionMessageStep(2), status: "running", result: null },
      {
        name: discussionMemberModelStep(0),
        status: "completed",
        result: {
          member: 1,
          model: "gemini-3.1-pro",
          options: [{ id: "thinkingLevel", value: "high" }],
          afterTurn: 1,
        },
      },
      {
        name: discussionMemberModelStep(1),
        status: "completed",
        result: {
          member: 0,
          model: "gpt-5.4-mini",
          afterTurn: 1,
        },
      },
      {
        name: discussionMemberModelStep(2),
        status: "failed",
        result: {
          member: 1,
          model: "broken-model",
          afterTurn: 1,
        },
      },
    ]);
    expect(afterOverride.latestMessageTurn).toBe(1);
    expect(afterOverride.nextStepSeq).toBe(3);
    expect(afterOverride.selections).toEqual([
      {
        instanceId: ProviderInstanceId.make("inst-codex"),
        model: "gpt-5.4-mini",
      },
      {
        instanceId: ProviderInstanceId.make("inst-gemini"),
        model: "gemini-3.1-pro",
        options: [{ id: "thinkingLevel", value: "high" }],
      },
    ]);

    // A later completed turn (`message-2`) supersedes earlier `afterTurn: 1` overrides.
    const turn2Message = decodeMessage({
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Turn 2",
      models: [
        { model: "gpt-5.4-mini" },
        { model: "gemini-4-carbon", options: [{ id: "thinkingLevel", value: "high" }] },
      ],
    });
    const afterTurn2 = resolveDiscussionMemberModels(participants, [
      { name: discussionMessageStep(1), status: "completed", result: turn1Message },
      { name: discussionMessageStep(2), status: "completed", result: turn2Message },
      {
        name: discussionMemberModelStep(0),
        status: "completed",
        result: {
          member: 1,
          model: "gemini-3.1-pro",
          options: [{ id: "thinkingLevel", value: "high" }],
          afterTurn: 1,
        },
      },
    ]);
    expect(afterTurn2.latestMessageTurn).toBe(2);
    expect(afterTurn2.selections[1]).toEqual({
      instanceId: ProviderInstanceId.make("inst-gemini"),
      model: "gemini-4-carbon",
      options: [{ id: "thinkingLevel", value: "high" }],
    });
  });
});
