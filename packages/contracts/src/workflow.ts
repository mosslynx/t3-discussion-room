import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
  TurnId,
} from "./baseSchemas.ts";
import { ChatAttachment, PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { IssueRef } from "./issue.ts";
import { ProviderOptionSelection } from "./model.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import { PullRequestRef } from "./pullRequest.ts";

export const DISCUSSION_WORKFLOW = "t3.discussion";
export const discussionProjectTag = (project: string) => `project/${project}`;
export const DISCUSSION_ARCHIVED_TAG = "discussion/archived";
export const DISCUSSION_PINNED_TAG = "discussion/pinned";
export const isDiscussionArchived = (run: Pick<WorkflowRun, "tags">): boolean =>
  run.tags?.includes(DISCUSSION_ARCHIVED_TAG) ?? false;
export const isDiscussionPinned = (run: Pick<WorkflowRun, "tags">): boolean =>
  run.tags?.includes(DISCUSSION_PINNED_TAG) ?? false;

const question = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS),
);
const discussionModel = Schema.Struct({
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(Schema.Array(ProviderOptionSelection)),
});
export const DiscussionSummaryModel = Schema.Struct({
  instanceId: ProviderInstanceId,
  ...discussionModel.fields,
});
export type DiscussionSummaryModel = typeof DiscussionSummaryModel.Type;
export const DiscussionSummaryConfigChange = Schema.Struct({
  summaryModel: Schema.NullOr(DiscussionSummaryModel),
});
export type DiscussionSummaryConfigChange = typeof DiscussionSummaryConfigChange.Type;
export const discussionSummaryConfigStep = (seq: number) => `summary-model-${seq}`;
const decodeSummaryChange = Schema.decodeUnknownOption(DiscussionSummaryConfigChange);

interface DiscussionStep {
  readonly name: string;
  readonly status: string;
  readonly result: unknown;
}

export function resolveDiscussionSummaryModel(
  initialSummaryModel: DiscussionSummaryModel | null | undefined,
  steps: ReadonlyArray<DiscussionStep>,
) {
  let summaryModel = initialSummaryModel ?? null;
  let nextStepSeq = 0;
  let applied = -1;
  // Each change replaces the whole setting. Only the last valid completed write wins.
  for (const step of steps) {
    const match = /^summary-model-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
    if (step.status !== "completed" || seq < applied) continue;
    const change = decodeSummaryChange(step.result);
    if (Option.isSome(change)) {
      summaryModel = change.value.summaryModel;
      applied = seq;
    }
  }
  return { summaryModel, nextStepSeq };
}

export const DiscussionParticipant = Schema.Struct({
  name: TrimmedNonEmptyString,
  ...DiscussionSummaryModel.fields,
});
export type DiscussionParticipant = typeof DiscussionParticipant.Type;
export const DiscussionMemberChange = Schema.Union([
  Schema.TaggedStruct("add", { participant: DiscussionParticipant }),
  Schema.TaggedStruct("remove", { member: NonNegativeInt }),
  Schema.TaggedStruct("restore", { member: NonNegativeInt }),
]);
export type DiscussionMemberChange = typeof DiscussionMemberChange.Type;
export const discussionMemberStep = (seq: number) => `member-${seq}`;
const decodeMemberChange = Schema.decodeUnknownOption(DiscussionMemberChange);

export function resolveDiscussionRoster(
  initialParticipants: ReadonlyArray<DiscussionParticipant>,
  steps: ReadonlyArray<DiscussionStep>,
): {
  readonly participants: ReadonlyArray<DiscussionParticipant>;
  readonly removedMembers: ReadonlyArray<number>;
  readonly activeMembers: ReadonlyArray<number>;
  readonly nextStepSeq: number;
} {
  const participants = [...initialParticipants];
  const removed = new Set<number>();
  const changes: Array<{ seq: number; change: DiscussionMemberChange }> = [];
  let nextStepSeq = 0;
  for (const step of steps) {
    const match = /^member-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
    if (step.status !== "completed") continue;
    const change = decodeMemberChange(step.result);
    if (Option.isSome(change)) changes.push({ seq, change: change.value });
  }
  for (const { change } of changes.sort((a, b) => a.seq - b.seq)) {
    if (change._tag === "add") participants.push(change.participant);
    else if (change.member < participants.length) {
      if (change._tag === "remove") removed.add(change.member);
      else removed.delete(change.member);
    }
  }
  const indices = participants.map((_, index) => index);
  return {
    participants,
    removedMembers: indices.filter((index) => removed.has(index)),
    activeMembers: indices.filter((index) => !removed.has(index)),
    nextStepSeq,
  };
}

export const MIN_DISCUSSION_FOLLOW_UPS = 1;
export const MAX_DISCUSSION_FOLLOW_UPS = 50;

export const DiscussionVisibility = Schema.Literals(["single", "independent", "public", "group"]);
export type DiscussionVisibility = typeof DiscussionVisibility.Type;

export const DiscussionMaterials = Schema.Struct({
  attachments: Schema.Array(ChatAttachment).check(Schema.isMaxLength(100)),
  context: Schema.optionalKey(OrchestrationMessageContext),
});
export type DiscussionMaterials = typeof DiscussionMaterials.Type;
const discussionAudience = Schema.Struct({
  materials: Schema.optionalKey(DiscussionMaterials),
  visibility: DiscussionVisibility,
  audience: Schema.optionalKey(Schema.Array(NonNegativeInt).check(Schema.isMinLength(1))),
  shares: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  shareOnly: Schema.optionalKey(Schema.Boolean),
  includeHistory: Schema.optionalKey(Schema.Boolean),
  followUps: Schema.optionalKey(
    NonNegativeInt.check(
      Schema.isBetween({
        minimum: MIN_DISCUSSION_FOLLOW_UPS,
        maximum: MAX_DISCUSSION_FOLLOW_UPS,
      }),
    ),
  ),
  recipients: Schema.Array(NonNegativeInt).check(Schema.isMinLength(1)),
  automatic: Schema.Boolean,
  autoSummarize: Schema.optionalKey(Schema.Union([Schema.Literal(true), NonNegativeInt])),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  t3Tools: Schema.optionalKey(Schema.Boolean),
  quotes: Schema.Array(TrimmedNonEmptyString),
});
export const DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS = 4;
export const DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS = [0, 2, 4] as const;
export const DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS = 2;
export const DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS = [0, 1, 2, 3] as const;
export const MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS = 50;
export const DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS = 4_000;

export const DiscussionStageReviewFollowUps = NonNegativeInt.check(
  Schema.isBetween({
    minimum: 0,
    maximum: MAX_DISCUSSION_FOLLOW_UPS,
  }),
);
export type DiscussionStageReviewFollowUps = typeof DiscussionStageReviewFollowUps.Type;

export const DiscussionStageReviewMaxAutoRevisions = Schema.Literals(
  DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS,
);
export type DiscussionStageReviewMaxAutoRevisions =
  typeof DiscussionStageReviewMaxAutoRevisions.Type;

export const DiscussionStageReviewActionKind = Schema.Literals([
  "revise",
  "advance",
  "collect_report",
]);
export type DiscussionStageReviewActionKind = typeof DiscussionStageReviewActionKind.Type;

export const DiscussionAutopilotPauseRule = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS),
);
export type DiscussionAutopilotPauseRule = typeof DiscussionAutopilotPauseRule.Type;

const DiscussionAutopilotPauseRuleInput = TrimmedString.check(
  Schema.isMaxLength(DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS),
);

export const DiscussionAutopilotStatus = Schema.Literals([
  "running",
  "waiting_on_user",
  "paused",
  "stopped",
  "delivered",
]);
export type DiscussionAutopilotStatus = typeof DiscussionAutopilotStatus.Type;

export const DiscussionAutopilotPhase = Schema.Literals(["discussing", "implementing"]);
export type DiscussionAutopilotPhase = typeof DiscussionAutopilotPhase.Type;

export const DiscussionAutopilotImplementerConfig = Schema.Struct({
  continueThreadId: Schema.optionalKey(ThreadId),
  member: Schema.optionalKey(NonNegativeInt),
  modelSelection: Schema.optionalKey(ModelSelection),
  workspace: Schema.Literals(["worktree", "root"]),
  runtimeMode: RuntimeMode,
  inheritMemberMemory: Schema.Boolean,
  followUps: DiscussionStageReviewFollowUps,
  useSwarm: Schema.optionalKey(Schema.Boolean),
  includeHandoffReferences: Schema.optionalKey(Schema.Boolean),
  baseRef: Schema.optionalKey(TrimmedNonEmptyString),
  expectedStartOid: Schema.optionalKey(TrimmedNonEmptyString),
  deliveryCompareBase: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DiscussionAutopilotImplementerConfig = typeof DiscussionAutopilotImplementerConfig.Type;

export const DiscussionPlanVerdictDecision = Schema.Literals(["ready", "continue", "needs_human"]);
export type DiscussionPlanVerdictDecision = typeof DiscussionPlanVerdictDecision.Type;

export const DiscussionPlanVerdict = Schema.Struct({
  decision: DiscussionPlanVerdictDecision,
  reason: TrimmedNonEmptyString,
  openPoints: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  pauseTriggered: Schema.optionalKey(Schema.Boolean),
  pauseEvidence: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DiscussionPlanVerdict = typeof DiscussionPlanVerdict.Type;

export const DiscussionAutopilotTurnKind = Schema.Literals([
  "plan_converge",
  "stage_review",
  "final_audit",
]);
export type DiscussionAutopilotTurnKind = typeof DiscussionAutopilotTurnKind.Type;

export const DiscussionAutopilotTurn = Schema.Struct({
  autopilotId: TrimmedNonEmptyString,
  kind: DiscussionAutopilotTurnKind,
  pauseRule: Schema.optionalKey(DiscussionAutopilotPauseRule),
});
export type DiscussionAutopilotTurn = typeof DiscussionAutopilotTurn.Type;

export const DiscussionAutopilotBindingSnapshot = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  workspace: Schema.Literals(["worktree", "root"]),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
export type DiscussionAutopilotBindingSnapshot = typeof DiscussionAutopilotBindingSnapshot.Type;

export const DiscussionAutopilotBindingChangeField = Schema.Literals([
  "instance",
  "model",
  "modelOptions",
  "runtimeMode",
  "interactionMode",
]);
export type DiscussionAutopilotBindingChangeField =
  typeof DiscussionAutopilotBindingChangeField.Type;

export const DiscussionAutopilotResumeUnrecoverableReason = Schema.Literals([
  "discussion_inactive",
  "not_paused",
  "emergency_stopped",
  "auth_missing",
  "thread_unlinked",
  "thread_missing",
  "thread_archived_or_deleted",
  "thread_settled",
  "thread_project_mismatch",
  "thread_no_runs",
  "worktree_unverifiable",
  "workspace_changed",
  "worktree_path_changed",
  "runtime_mode_ceiling",
  "root_workspace_busy",
]);
export type DiscussionAutopilotResumeUnrecoverableReason =
  typeof DiscussionAutopilotResumeUnrecoverableReason.Type;

export const DiscussionAutopilotResumePreflightInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
});
export type DiscussionAutopilotResumePreflightInput =
  typeof DiscussionAutopilotResumePreflightInput.Type;

export const DiscussionAutopilotResumePreflightResult = Schema.Union([
  Schema.TaggedStruct("ready", {
    autopilotId: TrimmedNonEmptyString,
    pausedSeq: NonNegativeInt,
    binding: DiscussionAutopilotBindingSnapshot,
  }),
  Schema.TaggedStruct("reauthorize", {
    autopilotId: TrimmedNonEmptyString,
    pausedSeq: NonNegativeInt,
    previousBinding: DiscussionAutopilotBindingSnapshot,
    currentBinding: DiscussionAutopilotBindingSnapshot,
    changedFields: Schema.Array(DiscussionAutopilotBindingChangeField).check(Schema.isMinLength(1)),
  }),
  Schema.TaggedStruct("unrecoverable", {
    autopilotId: Schema.optionalKey(TrimmedNonEmptyString),
    pausedSeq: Schema.optionalKey(NonNegativeInt),
    reasonCode: DiscussionAutopilotResumeUnrecoverableReason,
    reason: TrimmedNonEmptyString,
  }),
]);
export type DiscussionAutopilotResumePreflightResult =
  typeof DiscussionAutopilotResumePreflightResult.Type;

export const DiscussionImplementationStartPointInput = Schema.Struct({
  project: TrimmedNonEmptyString,
  runId: Schema.optionalKey(TrimmedNonEmptyString),
  baseRef: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DiscussionImplementationStartPointInput =
  typeof DiscussionImplementationStartPointInput.Type;

export const DiscussionImplementationStartPointSource = Schema.Literals([
  "selected_ref",
  "workspace_head",
  "discussion_base",
  "unavailable",
]);
export type DiscussionImplementationStartPointSource =
  typeof DiscussionImplementationStartPointSource.Type;

export const DiscussionImplementationStartPointResult = Schema.Struct({
  source: DiscussionImplementationStartPointSource,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  commitOid: Schema.NullOr(TrimmedNonEmptyString),
  dirty: Schema.NullOr(Schema.Boolean),
  isDetached: Schema.Boolean,
  defaultBranch: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  deliveryCompareRef: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  deliveryCompareOid: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});
export type DiscussionImplementationStartPointResult =
  typeof DiscussionImplementationStartPointResult.Type;

export const DiscussionAutopilotRecord = Schema.Struct({
  autopilotId: TrimmedNonEmptyString,
  status: DiscussionAutopilotStatus,
  phase: DiscussionAutopilotPhase,
  implementer: DiscussionAutopilotImplementerConfig,
  pauseAfterStagePass: Schema.optionalKey(Schema.Boolean),
  pauseRule: Schema.optionalKey(DiscussionAutopilotPauseRule),
  initialBaseRef: Schema.optionalKey(TrimmedNonEmptyString),
  startBranch: Schema.optionalKey(TrimmedNonEmptyString),
  deliveryCompareBase: Schema.optionalKey(TrimmedNonEmptyString),
  deliveryCompareRef: Schema.optionalKey(TrimmedNonEmptyString),
  activeThreadId: Schema.optionalKey(ThreadId),
  activeReviewId: Schema.optionalKey(TrimmedNonEmptyString),
  stageCount: NonNegativeInt,
  revisionCount: NonNegativeInt,
  discussionRoundCount: NonNegativeInt,
  pauseReason: Schema.optionalKey(TrimmedNonEmptyString),
  pauseEvidence: Schema.optionalKey(TrimmedNonEmptyString),
  pauseTriggered: Schema.optionalKey(Schema.Boolean),
  deliverySummary: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type DiscussionAutopilotRecord = typeof DiscussionAutopilotRecord.Type;

export const DiscussionStageVerdictDecision = Schema.Literals(["pass", "revise", "needs_human"]);
export type DiscussionStageVerdictDecision = typeof DiscussionStageVerdictDecision.Type;

export const DiscussionStageVerdict = Schema.Struct({
  decision: DiscussionStageVerdictDecision,
  reason: TrimmedNonEmptyString,
  blockers: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  pauseTriggered: Schema.optionalKey(Schema.Boolean),
  pauseEvidence: Schema.optionalKey(TrimmedNonEmptyString),
  goalCompleted: Schema.optionalKey(Schema.Boolean),
});
export type DiscussionStageVerdict = typeof DiscussionStageVerdict.Type;

export const DiscussionStageReviewAutoStopReason = Schema.Literals([
  "verdict_unavailable",
  "needs_human",
  "pause_rule_triggered",
  "partial_passed",
  "report_blocked",
  "revision_limit_reached",
  "single_self_review",
  "incomplete_coverage",
  "authorization_changed",
  "implementation_changed",
  "discussion_changed",
  "revision_dispatch_failed",
]);
export type DiscussionStageReviewAutoStopReason = typeof DiscussionStageReviewAutoStopReason.Type;

export const DiscussionStageReviewRequest = Schema.Struct({
  stage: Schema.optionalKey(TrimmedNonEmptyString),
  focus: Schema.optionalKey(TrimmedNonEmptyString),
  followUps: Schema.optionalKey(DiscussionStageReviewFollowUps),
  autoSummarize: Schema.optionalKey(Schema.Boolean),
  maxAutoRevisions: Schema.optionalKey(DiscussionStageReviewMaxAutoRevisions),
});
export type DiscussionStageReviewRequest = typeof DiscussionStageReviewRequest.Type;

export const DiscussionStageReportStatus = Schema.Literals([
  "ready_for_review",
  "blocked",
  "partial",
]);
export type DiscussionStageReportStatus = typeof DiscussionStageReportStatus.Type;

export const DiscussionStageReport = Schema.Struct({
  stage: TrimmedNonEmptyString,
  status: DiscussionStageReportStatus,
  completed: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  verification: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  deviations: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20))),
  openQuestions: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  ),
  screenshots: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(
      Schema.isMaxLength(DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS),
    ),
  ),
  goalCompleted: Schema.optionalKey(Schema.Boolean),
  remainingStages: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(20)),
  ),
  pauseTriggered: Schema.optionalKey(Schema.Boolean),
});
export type DiscussionStageReport = typeof DiscussionStageReport.Type;

export const DISCUSSION_STAGE_REPORT_OUTPUT_SCHEMA: Readonly<Record<string, Schema.Json>> = {
  type: "object",
  additionalProperties: false,
  required: ["stage", "status", "completed", "verification"],
  properties: {
    stage: {
      type: "string",
      minLength: 1,
      description: "Name of the completed milestone or stage (for example, 'Phase 1').",
    },
    status: {
      type: "string",
      enum: ["ready_for_review", "blocked", "partial"],
      description:
        "Honest status of this stage: 'ready_for_review' when complete, 'partial' when some items remain incomplete or unverified, or 'blocked' when external decisions/permissions prevent progress.",
    },
    completed: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1 },
      description: "Concise list of concrete deliverables finished in this stage.",
    },
    verification: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1 },
      description: "Checks, tests, or manual visual checks performed and what remains unverified.",
    },
    deviations: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1 },
      description: "Any deviations from the agreed discussion plan and why.",
    },
    openQuestions: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1 },
      description: "Open trade-offs or risks you want the discussion room to review.",
    },
    screenshots: {
      type: "array",
      maxItems: DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS,
      items: { type: "string", minLength: 1 },
      description:
        "Optional absolute paths to up to 4 local visual verification screenshots (.png/.jpg/.webp). Save screenshots inside the implementation worktree/workspace directory (prefer an ignored directory inside it); paths outside the workspace are skipped for security.",
    },
    goalCompleted: {
      type: "boolean",
      description:
        "Optional. Set true when the entire overall discussion goal is complete and ready for final audit/delivery; omit or set false when additional stages remain.",
    },
    remainingStages: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1 },
      description:
        "Optional concise list of remaining stages or milestones still to be completed after this stage (empty when all stages are done).",
    },
    pauseTriggered: {
      type: "boolean",
      description:
        "Optional. Set true only when an explicit trusted user pause rule matched during this stage and needs user confirmation before continuing.",
    },
  },
};

export const DiscussionStageReviewStatus = Schema.Literals([
  "armed",
  "reviewing",
  "awaiting_confirmation",
  "completed",
  "cancelled",
  "failed",
]);
export type DiscussionStageReviewStatus = typeof DiscussionStageReviewStatus.Type;

export const DiscussionStageReviewResolution = Schema.Literals(["accepted", "continued"]);
export type DiscussionStageReviewResolution = typeof DiscussionStageReviewResolution.Type;

export const DiscussionStageReviewReasonCode = Schema.Literals([
  "cancelled_by_user",
  "discussion_archived",
  "discussion_reopened",
  "discussion_paused",
  "discussion_ended",
  "discussion_busy",
  "no_active_members",
  "thread_unlinked",
  "thread_deleted_or_archived",
  "implementation_stopped",
  "implementation_failed",
  "missing_stage_report",
  "workspace_unavailable",
  "multi_repo_unsupported",
  "git_unavailable",
  "shared_root_dirty",
  "newer_run_started",
  "snapshot_freeze_failed",
  "queued_replaced",
  "queued_cancelled",
  "round_stopped",
  "no_valid_reply",
  "dispatch_failed",
]);
export type DiscussionStageReviewReasonCode = typeof DiscussionStageReviewReasonCode.Type;

const DiscussionScreenshotImport = Schema.Struct({
  submitted: NonNegativeInt,
  imported: NonNegativeInt,
});

export const DiscussionStageReviewRecord = Schema.Struct({
  reviewId: TrimmedNonEmptyString,
  rootReviewId: Schema.optionalKey(TrimmedNonEmptyString),
  parentReviewId: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: ThreadId,
  implementationRunId: Schema.optionalKey(RunId),
  settledRunId: Schema.optionalKey(RunId),
  stage: TrimmedNonEmptyString,
  focus: Schema.optionalKey(TrimmedNonEmptyString),
  followUps: NonNegativeInt.check(
    Schema.isBetween({
      minimum: 0,
      maximum: MAX_DISCUSSION_FOLLOW_UPS,
    }),
  ),
  autoSummarize: Schema.optionalKey(Schema.Boolean),
  maxAutoRevisions: Schema.optionalKey(
    NonNegativeInt.check(
      Schema.isBetween({
        minimum: 0,
        maximum: MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
      }),
    ),
  ),
  autoRevisionCount: Schema.optionalKey(NonNegativeInt),
  autopilotId: Schema.optionalKey(TrimmedNonEmptyString),
  isFinalAudit: Schema.optionalKey(Schema.Boolean),
  actionKind: Schema.optionalKey(DiscussionStageReviewActionKind),
  discussionExecutionId: Schema.optionalKey(TrimmedNonEmptyString),
  status: DiscussionStageReviewStatus,
  reviewTurn: Schema.optionalKey(NonNegativeInt),
  preparedTurn: Schema.optionalKey(NonNegativeInt),
  preparedBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  preparedDirty: Schema.optionalKey(Schema.Boolean),
  preparedCompareBase: Schema.optionalKey(Schema.NullOr(Schema.String)),
  preparedAttachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  snapshotOid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  report: Schema.optionalKey(DiscussionStageReport),
  screenshotImport: Schema.optionalKey(DiscussionScreenshotImport),
  screenshotAttachmentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  skippedOutsideRootScreenshotCount: Schema.optionalKey(NonNegativeInt),
  verdict: Schema.optionalKey(DiscussionStageVerdict),
  autoStopReason: Schema.optionalKey(DiscussionStageReviewAutoStopReason),
  reasonCode: Schema.optionalKey(DiscussionStageReviewReasonCode),
  reason: Schema.optionalKey(TrimmedNonEmptyString),
  stale: Schema.optionalKey(Schema.Boolean),
  resolution: Schema.optionalKey(DiscussionStageReviewResolution),
  continuedByIdempotencyKey: Schema.optionalKey(TrimmedNonEmptyString),
  userApprovedContinuation: Schema.optionalKey(Schema.Boolean),
  userApprovedAt: Schema.optionalKey(IsoDateTime),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type DiscussionStageReviewRecord = typeof DiscussionStageReviewRecord.Type;

export const DiscussionReviewTarget = Schema.Struct({
  threadId: ThreadId,
  stageReviewId: Schema.optionalKey(TrimmedNonEmptyString),
  autopilotId: Schema.optionalKey(TrimmedNonEmptyString),
  isFinalAudit: Schema.optionalKey(Schema.Boolean),
  stage: Schema.optionalKey(TrimmedNonEmptyString),
  focus: Schema.optionalKey(TrimmedNonEmptyString),
  frozenTargetOid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  frozenCompareBase: Schema.optionalKey(Schema.NullOr(Schema.String)),
  frozenSnapshotRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  frozenBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  frozenDirty: Schema.optionalKey(Schema.Boolean),
  report: Schema.optionalKey(DiscussionStageReport),
  screenshotImport: Schema.optionalKey(DiscussionScreenshotImport),
  requiresVerdict: Schema.optionalKey(Schema.Boolean),
  skippedOutsideRootScreenshotCount: Schema.optionalKey(NonNegativeInt),
});
export type DiscussionReviewTarget = typeof DiscussionReviewTarget.Type;

export const DiscussionImplementationInheritanceMode = Schema.Literals([
  "native_fork",
  "portable_context",
  "fresh",
]);
export type DiscussionImplementationInheritanceMode =
  typeof DiscussionImplementationInheritanceMode.Type;

export const DiscussionImplementationInheritedFrom = Schema.Struct({
  member: NonNegativeInt,
  mode: Schema.Literals(["native_fork", "portable_context"]),
});
export type DiscussionImplementationInheritedFrom =
  typeof DiscussionImplementationInheritedFrom.Type;

export const DiscussionImplementationLink = Schema.Struct({
  threadId: ThreadId,
  turn: NonNegativeInt,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  member: Schema.optionalKey(NonNegativeInt),
  workspace: Schema.optionalKey(Schema.Literals(["worktree", "root"])),
  inheritedFrom: Schema.optionalKey(DiscussionImplementationInheritedFrom),
  linkedAt: Schema.String,
});
export type DiscussionImplementationLink = typeof DiscussionImplementationLink.Type;

export const DiscussionImplementationUnlink = Schema.TaggedStruct("unlink", {
  threadId: ThreadId,
  unlinkedAt: Schema.String,
});
export type DiscussionImplementationUnlink = typeof DiscussionImplementationUnlink.Type;

export const WorkflowStartDiscussionImplementationInput = Schema.Struct({
  idempotencyKey: TrimmedNonEmptyString,
  runId: TrimmedNonEmptyString,
  turn: NonNegativeInt,
  titleSeed: TrimmedNonEmptyString,
  text: question,
  context: Schema.optionalKey(OrchestrationMessageContext),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  workspace: Schema.Literals(["worktree", "root"]),
  baseRef: Schema.optionalKey(TrimmedNonEmptyString),
  expectedStartOid: Schema.optionalKey(TrimmedNonEmptyString),
  label: Schema.optionalKey(TrimmedNonEmptyString),
  member: Schema.optionalKey(NonNegativeInt),
  inheritMemberMemory: Schema.optionalKey(Schema.Boolean),
  useSwarm: Schema.optionalKey(Schema.Boolean),
  continueThreadId: Schema.optionalKey(ThreadId),
  stageReview: Schema.optionalKey(DiscussionStageReviewRequest),
  resolveStageReviewId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkflowStartDiscussionImplementationInput =
  typeof WorkflowStartDiscussionImplementationInput.Type;

export const WorkflowStartDiscussionImplementationResult = Schema.Struct({
  threadId: ThreadId,
  inheritanceMode: DiscussionImplementationInheritanceMode,
  fallbackReason: Schema.optionalKey(TrimmedNonEmptyString),
  linkError: Schema.optionalKey(TrimmedNonEmptyString),
  implementationRunId: Schema.optionalKey(RunId),
  stageReviewId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkflowStartDiscussionImplementationResult =
  typeof WorkflowStartDiscussionImplementationResult.Type;

export const DiscussionMemberSyncStatus = Schema.Literals([
  "synced",
  "skipped_dirty",
  "failed",
  "non_git",
]);
export type DiscussionMemberSyncStatus = typeof DiscussionMemberSyncStatus.Type;

export const DiscussionReviewSnapshot = Schema.Struct({
  reviewed: Schema.optionalKey(Schema.Boolean),
  threadId: ThreadId,
  targetOid: Schema.NullOr(Schema.String),
  compareBase: Schema.NullOr(Schema.String),
  snapshotRef: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  dirty: Schema.Boolean,
  memberSync: Schema.Record(Schema.String, DiscussionMemberSyncStatus),
  createdAt: Schema.String,
});
export type DiscussionReviewSnapshot = typeof DiscussionReviewSnapshot.Type;

export const DiscussionDeliveryMemberMode = Schema.Literals([
  "full",
  "budgeted_history_attachment",
  "budgeted_inline",
  "failed_pre_send",
]);
export type DiscussionDeliveryMemberMode = typeof DiscussionDeliveryMemberMode.Type;

export const DiscussionDeliveryFailureReasonCode = Schema.Literals([
  "input_limit_exceeded",
  "context_limit_exceeded",
  "attachment_limit_exceeded",
]);
export type DiscussionDeliveryFailureReasonCode = typeof DiscussionDeliveryFailureReasonCode.Type;

export const DiscussionDeliveryMemberRecord = Schema.Struct({
  mode: DiscussionDeliveryMemberMode,
  originalChars: Schema.optionalKey(NonNegativeInt),
  sentChars: Schema.optionalKey(NonNegativeInt),
  omittedTurns: Schema.optionalKey(NonNegativeInt),
  historyAttachmentId: Schema.optionalKey(TrimmedNonEmptyString),
  reason: Schema.optionalKey(TrimmedNonEmptyString),
  reasonCode: Schema.optionalKey(DiscussionDeliveryFailureReasonCode),
  actualChars: Schema.optionalKey(NonNegativeInt),
  limitChars: Schema.optionalKey(NonNegativeInt),
  maxInputChars: Schema.optionalKey(NonNegativeInt),
  attachmentCount: Schema.optionalKey(NonNegativeInt),
  maxAttachments: Schema.optionalKey(NonNegativeInt),
  totalImageBytes: Schema.optionalKey(NonNegativeInt),
  maxTotalImageBytes: Schema.optionalKey(NonNegativeInt),
  historyFileBytes: Schema.optionalKey(NonNegativeInt),
  maxHistoryFileBytes: Schema.optionalKey(NonNegativeInt),
});
export type DiscussionDeliveryMemberRecord = typeof DiscussionDeliveryMemberRecord.Type;

export const DiscussionTurnDelivery = Schema.Struct({
  turn: NonNegativeInt,
  members: Schema.Record(Schema.String, DiscussionDeliveryMemberRecord),
  passes: Schema.optionalKey(Schema.Record(Schema.String, DiscussionDeliveryMemberRecord)),
  stopReason: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DiscussionTurnDelivery = typeof DiscussionTurnDelivery.Type;

export function resolveDiscussionMemberDelivery(
  turnDelivery: DiscussionTurnDelivery | null | undefined,
  pass: number,
  member: number,
): DiscussionDeliveryMemberRecord | undefined {
  if (!turnDelivery) return undefined;
  if (turnDelivery.passes !== undefined) {
    return turnDelivery.passes[`${pass}:${member}`];
  }
  return pass === 0 ? turnDelivery.members[String(member)] : undefined;
}

export const discussionImplStep = (seq: number) => `impl-${seq}`;
export const discussionReviewStep = (turn: number) => `review-${turn}`;
export const discussionStageReviewStep = (seq: number) => `stage-review-${seq}`;
export const discussionAutopilotStep = (seq: number) => `autopilot-${seq}`;
export const discussionDeliveryStep = (turn: number) => `delivery-${turn}`;

const decodeImplementationLink = Schema.decodeUnknownOption(DiscussionImplementationLink);
const decodeImplementationUnlink = Schema.decodeUnknownOption(DiscussionImplementationUnlink);
const decodeReviewSnapshot = Schema.decodeUnknownOption(DiscussionReviewSnapshot);
const decodeStageReviewRecord = Schema.decodeUnknownOption(DiscussionStageReviewRecord);
const decodeAutopilotRecord = Schema.decodeUnknownOption(DiscussionAutopilotRecord);
const decodeTurnDelivery = Schema.decodeUnknownOption(DiscussionTurnDelivery);

export function nextDiscussionAutopilotSeq(
  steps: ReadonlyArray<Pick<DiscussionStep, "name">>,
): number {
  let nextStepSeq = 0;
  for (const step of steps) {
    const match = /^autopilot-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
  }
  return nextStepSeq;
}

export function resolveDiscussionAutopilotWithSeq(
  steps: ReadonlyArray<DiscussionStep>,
): { readonly seq: number; readonly record: DiscussionAutopilotRecord } | null {
  let latest: DiscussionAutopilotRecord | null = null;
  let latestSeq = -1;
  for (const step of steps) {
    const match = /^autopilot-(\d+)$/.exec(step.name);
    if (!match || step.status !== "completed") continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq) || seq < latestSeq) continue;
    const decoded = decodeAutopilotRecord(step.result);
    if (Option.isNone(decoded)) continue;
    latestSeq = seq;
    latest = decoded.value;
  }
  return latest === null ? null : { seq: latestSeq, record: latest };
}

export function resolveDiscussionAutopilot(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionAutopilotRecord | null {
  return resolveDiscussionAutopilotWithSeq(steps)?.record ?? null;
}

export function isDiscussionAutopilotActive(
  record: Pick<DiscussionAutopilotRecord, "status"> | null | undefined,
): boolean {
  return record?.status === "running" || record?.status === "waiting_on_user";
}

export function isDiscussionAutopilotTerminal(
  record: Pick<DiscussionAutopilotRecord, "status"> | null | undefined,
): boolean {
  return record?.status === "stopped" || record?.status === "delivered";
}

export function resolveDiscussionTurnDeliveries(
  steps: ReadonlyArray<DiscussionStep>,
): ReadonlyMap<number, DiscussionTurnDelivery> {
  const byTurn = new Map<number, DiscussionTurnDelivery>();
  for (const step of steps) {
    if (step.status !== "completed" || !step.name.startsWith("delivery-")) continue;
    const raw = step.name.slice("delivery-".length);
    if (!/^\d+$/.test(raw)) continue;
    const decoded = decodeTurnDelivery(step.result);
    if (Option.isNone(decoded)) continue;
    byTurn.set(Number(raw), decoded.value);
  }
  return byTurn;
}

export function nextDiscussionStageReviewSeq(
  steps: ReadonlyArray<Pick<DiscussionStep, "name">>,
): number {
  let nextStepSeq = 0;
  for (const step of steps) {
    const match = /^stage-review-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
  }
  return nextStepSeq;
}

export function isDiscussionStageReviewActive(
  record: Pick<DiscussionStageReviewRecord, "status">,
): boolean {
  return (
    record.status === "armed" ||
    record.status === "reviewing" ||
    record.status === "awaiting_confirmation"
  );
}

export interface DiscussionStageReviewIndex {
  readonly all: ReadonlyArray<DiscussionStageReviewRecord>;
  readonly active: DiscussionStageReviewRecord | null;
  readonly latestFailed: DiscussionStageReviewRecord | null;
  readonly latestRecoverable: DiscussionStageReviewRecord | null;
  readonly byTurn: ReadonlyMap<number, ReadonlyArray<DiscussionStageReviewRecord>>;
  readonly latestByThread: ReadonlyMap<ThreadId, DiscussionStageReviewRecord>;
}

/**
 * Latest stage-review handoff state per `reviewId`, scanning append-only `stage-review-<seq>`
 * steps in a single pass and tracking the highest sequence number per review without sorting all
 * historical steps.
 */
export function resolveDiscussionStageReviews(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionStageReviewRecord[] {
  const byReviewId = new Map<
    string,
    { firstSeq: number; latestSeq: number; record: DiscussionStageReviewRecord }
  >();
  for (const step of steps) {
    const match = /^stage-review-(\d+)$/.exec(step.name);
    if (!match || step.status !== "completed") continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    const decoded = decodeStageReviewRecord(step.result);
    if (Option.isNone(decoded)) continue;
    const prev = byReviewId.get(decoded.value.reviewId);
    if (prev === undefined) {
      byReviewId.set(decoded.value.reviewId, {
        firstSeq: seq,
        latestSeq: seq,
        record: decoded.value,
      });
    } else {
      if (seq < prev.firstSeq) prev.firstSeq = seq;
      if (seq >= prev.latestSeq) {
        prev.latestSeq = seq;
        prev.record = decoded.value;
      }
    }
  }
  if (byReviewId.size <= 1) {
    return [...byReviewId.values()].map((entry) => entry.record);
  }
  return [...byReviewId.values()]
    .sort((left, right) => left.firstSeq - right.firstSeq)
    .map((entry) => entry.record);
}

const stageReviewPriority = (record: Pick<DiscussionStageReviewRecord, "status">): number => {
  if (record.status === "armed" || record.status === "reviewing") return 2;
  if (record.status === "awaiting_confirmation") return 1;
  return 0;
};

/**
 * Parses `stage-review-<seq>` steps once and builds lookup indexes by turn, thread, and status.
 */
export function indexDiscussionStageReviews(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionStageReviewIndex {
  const all = resolveDiscussionStageReviews(steps);
  let active: DiscussionStageReviewRecord | null = null;
  const byTurn = new Map<number, Array<DiscussionStageReviewRecord>>();
  const latestByThread = new Map<ThreadId, DiscussionStageReviewRecord>();
  for (const review of all) {
    if (isDiscussionStageReviewActive(review)) {
      if (active === null || stageReviewPriority(review) >= stageReviewPriority(active)) {
        active = review;
      }
    }
    if (review.reviewTurn !== undefined) {
      const list = byTurn.get(review.reviewTurn);
      if (list) list.push(review);
      else byTurn.set(review.reviewTurn, [review]);
    }
    const existingForThread = latestByThread.get(review.threadId);
    if (
      existingForThread === undefined ||
      stageReviewPriority(review) >= stageReviewPriority(existingForThread)
    ) {
      latestByThread.set(review.threadId, review);
    }
  }
  const latest = all.at(-1);
  const latestFailed = latest?.status === "failed" ? latest : null;
  const latestRecoverable =
    latest &&
    (latest.status === "failed" ||
      (latest.status === "cancelled" &&
        latest.report !== undefined &&
        (latest.snapshotOid != null || latest.snapshotRef != null)))
      ? latest
      : null;
  return { all, active, latestFailed, latestRecoverable, byTurn, latestByThread };
}

export function resolveActiveDiscussionStageReview(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionStageReviewRecord | null {
  return indexDiscussionStageReviews(steps).active;
}

export function isDiscussionValidReplyText(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed !== DISCUSSION_PASS;
}

export function indexDiscussionStageReviewsByTurn(
  steps: ReadonlyArray<DiscussionStep>,
): ReadonlyMap<number, ReadonlyArray<DiscussionStageReviewRecord>> {
  return indexDiscussionStageReviews(steps).byTurn;
}

export function resolveDiscussionStageReviewByTurn(
  steps: ReadonlyArray<DiscussionStep>,
  turn: number,
  expectedReviewId?: string | null,
): DiscussionStageReviewRecord | null {
  const list = indexDiscussionStageReviews(steps).byTurn.get(turn);
  if (!list || list.length === 0) return null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const candidate = list[index]!;
    if (expectedReviewId != null && candidate.reviewId !== expectedReviewId) continue;
    return candidate;
  }
  return null;
}

export function resolveDiscussionStageReviewForThread(
  steps: ReadonlyArray<DiscussionStep>,
  threadId: ThreadId,
  latestRunId?: RunId | null,
): DiscussionStageReviewRecord | null {
  const index = indexDiscussionStageReviews(steps);
  const forThread = index.all.filter((review) => review.threadId === threadId);
  if (forThread.length === 0) return null;
  const activeInFlight = forThread.findLast(
    (review) => review.status === "armed" || review.status === "reviewing",
  );
  if (activeInFlight !== undefined) return activeInFlight;
  const latestForThread = forThread.at(-1)!;
  if (latestRunId != null) {
    const matchesLatestRun =
      latestForThread.implementationRunId === latestRunId ||
      latestForThread.settledRunId === latestRunId;
    if (matchesLatestRun) {
      const isRecoverableLatest =
        latestForThread.status === "failed" ||
        (latestForThread.status === "cancelled" &&
          latestForThread.report !== undefined &&
          (latestForThread.snapshotOid != null || latestForThread.snapshotRef != null));
      if (isRecoverableLatest) return latestForThread;
    }
  }
  return index.latestByThread.get(threadId) ?? null;
}

export function nextDiscussionImplementationSeq(
  steps: ReadonlyArray<Pick<DiscussionStep, "name">>,
): number {
  let nextStepSeq = 0;
  for (const step of steps) {
    const match = /^impl-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
  }
  return nextStepSeq;
}

/**
 * Completed implementation links recorded as `impl-<seq>` steps, ordered by step sequence and
 * deduplicated on `(threadId, turn)` keeping the latest record so per-turn milestones stay intact.
 * Subsequent unlink tombstones remove prior entries for that `threadId`, while later links can re-add it.
 */
export function resolveDiscussionImplementations(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionImplementationLink[] {
  const entries: Array<
    | { readonly seq: number; readonly kind: "link"; readonly link: DiscussionImplementationLink }
    | { readonly seq: number; readonly kind: "unlink"; readonly threadId: ThreadId }
  > = [];
  for (const step of steps) {
    const match = /^impl-(\d+)$/.exec(step.name);
    if (!match || step.status !== "completed") continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    const decodedUnlink = decodeImplementationUnlink(step.result);
    if (Option.isSome(decodedUnlink)) {
      entries.push({ seq, kind: "unlink", threadId: decodedUnlink.value.threadId });
      continue;
    }
    const decoded = decodeImplementationLink(step.result);
    if (Option.isSome(decoded)) entries.push({ seq, kind: "link", link: decoded.value });
  }
  entries.sort((left, right) => left.seq - right.seq);
  const byThreadTurn = new Map<string, DiscussionImplementationLink>();
  for (const entry of entries) {
    if (entry.kind === "unlink") {
      for (const [key, value] of byThreadTurn) {
        if (value.threadId === entry.threadId) byThreadTurn.delete(key);
      }
      continue;
    }
    const key = `${entry.link.threadId}\0${entry.link.turn}`;
    // Update in place so backfilling metadata on an earlier turn preserves chronological order.
    byThreadTurn.set(key, entry.link);
  }
  const resolved = [...byThreadTurn.values()];
  const worktreeThreadIds = new Set<ThreadId>();
  for (const link of resolved) {
    if (link.workspace === "worktree") {
      worktreeThreadIds.add(link.threadId);
    }
  }
  if (worktreeThreadIds.size === 0) return resolved;
  return resolved.map((link) =>
    link.workspace !== "worktree" && worktreeThreadIds.has(link.threadId)
      ? { ...link, workspace: "worktree" as const }
      : link,
  );
}

/**
 * Unique implementation threads linked to a discussion, keeping the latest link metadata per
 * `threadId` in ascending order of their latest link.
 */
export function resolveDiscussionImplementationThreads(
  steps: ReadonlyArray<DiscussionStep>,
): DiscussionImplementationLink[] {
  const byThread = new Map<ThreadId, DiscussionImplementationLink>();
  for (const link of resolveDiscussionImplementations(steps)) {
    byThread.delete(link.threadId);
    byThread.set(link.threadId, link);
  }
  return [...byThread.values()];
}

export function resolveDiscussionReviewSnapshot(
  steps: ReadonlyArray<DiscussionStep>,
  turn: number,
): DiscussionReviewSnapshot | null {
  const targetName = discussionReviewStep(turn);
  let snapshot: DiscussionReviewSnapshot | null = null;
  for (const step of steps) {
    if (step.name !== targetName || step.status !== "completed") continue;
    const decoded = decodeReviewSnapshot(step.result);
    if (Option.isSome(decoded)) snapshot = decoded.value;
  }
  return snapshot;
}

export const DiscussionMessage = Schema.Struct({
  ...discussionAudience.fields,
  question,
  models: Schema.Array(discussionModel),
  members: Schema.optionalKey(Schema.Array(DiscussionParticipant)),
  removedMembers: Schema.optionalKey(Schema.Array(NonNegativeInt)),
  reviewTarget: Schema.optionalKey(DiscussionReviewTarget),
  autopilotTurn: Schema.optionalKey(DiscussionAutopilotTurn),
});
export type DiscussionMessage = typeof DiscussionMessage.Type;
export const discussionMessageStep = (turn: number) => `message-${turn}`;
export const discussionReplyStep = (turn: number, round: number, member: number) =>
  `reply-${turn}-${round}-${member}`;
export const discussionSummaryStep = (turn: number) => `summary-${turn}`;

const decodeDiscussionMessageOption = Schema.decodeUnknownOption(DiscussionMessage);

export const DiscussionMemberModelChange = Schema.Struct({
  member: NonNegativeInt,
  ...discussionModel.fields,
  afterTurn: Schema.optionalKey(NonNegativeInt),
});
export type DiscussionMemberModelChange = typeof DiscussionMemberModelChange.Type;
export const discussionMemberModelStep = (seq: number) => `member-model-${seq}`;
const decodeMemberModelChange = Schema.decodeUnknownOption(DiscussionMemberModelChange);

export function resolveDiscussionMemberModels(
  participants: ReadonlyArray<DiscussionParticipant>,
  steps: ReadonlyArray<DiscussionStep>,
): {
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly models: ReadonlyArray<DiscussionMessage["models"][number]>;
  readonly latestMessageTurn: number;
  readonly nextStepSeq: number;
} {
  let nextStepSeq = 0;
  const overrides = new Map<number, { seq: number; change: DiscussionMemberModelChange }>();
  const messageCandidates: Array<{ turn: number; result: unknown }> = [];

  for (const step of steps) {
    if (step.name.startsWith("member-model-")) {
      const match = /^member-model-(\d+)$/.exec(step.name);
      if (!match) continue;
      const seq = Number(match[1]);
      if (!Number.isSafeInteger(seq)) continue;
      nextStepSeq = Math.max(nextStepSeq, seq + 1);
      if (step.status !== "completed") continue;
      const decoded = decodeMemberModelChange(step.result);
      if (!Option.isSome(decoded)) continue;
      const existing = overrides.get(decoded.value.member);
      if (existing === undefined || seq >= existing.seq) {
        overrides.set(decoded.value.member, { seq, change: decoded.value });
      }
      continue;
    }
    if (step.status === "completed" && step.name.startsWith("message-")) {
      const match = /^message-(\d+)$/.exec(step.name);
      if (!match) continue;
      const turn = Number(match[1]);
      if (Number.isSafeInteger(turn)) {
        messageCandidates.push({ turn, result: step.result });
      }
    }
  }

  let latestMessageTurn = -1;
  let latestMessageModels: ReadonlyArray<DiscussionMessage["models"][number]> | undefined;
  messageCandidates.sort((left, right) => right.turn - left.turn);
  for (const candidate of messageCandidates) {
    const decoded = decodeDiscussionMessageOption(candidate.result);
    if (Option.isSome(decoded)) {
      latestMessageTurn = candidate.turn;
      latestMessageModels = decoded.value.models;
      break;
    }
  }

  const selections: Array<ModelSelection> = [];
  const models: Array<DiscussionMessage["models"][number]> = [];
  for (let index = 0; index < participants.length; index += 1) {
    const participant = participants[index]!;
    const fromMessage = latestMessageModels?.[index];
    const baseTurn = fromMessage !== undefined ? latestMessageTurn : -1;
    const base = fromMessage ?? participant;
    const override = overrides.get(index)?.change;
    const chosen =
      override !== undefined && (override.afterTurn ?? -1) >= baseTurn ? override : base;
    const options = chosen.options?.length ? chosen.options : undefined;
    models.push({
      model: chosen.model,
      ...(options !== undefined ? { options } : {}),
    });
    selections.push({
      instanceId: participant.instanceId,
      model: chosen.model,
      ...(options !== undefined ? { options } : {}),
    });
  }

  return { selections, models, latestMessageTurn, nextStepSeq };
}

/**
 * Shared server/client superseding check scoped to a single implementation thread:
 * returns true if a newer stage review or a subsequent manual/auto review message for the
 * same `threadId` already superseded `review`.
 */
export function isDiscussionStageReviewSuperseded(
  steps: ReadonlyArray<DiscussionStep & { readonly endedAt?: string | null | undefined }>,
  review: Pick<DiscussionStageReviewRecord, "reviewId" | "threadId" | "status" | "updatedAt">,
): boolean {
  const forThread = resolveDiscussionStageReviews(steps).filter(
    (item) => item.threadId === review.threadId,
  );
  const reviewIdx = forThread.findIndex((item) => item.reviewId === review.reviewId);
  if (reviewIdx >= 0 && reviewIdx < forThread.length - 1) {
    return true;
  }

  let reviewStepIndex = -1;
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]!;
    if (!step.name.startsWith("stage-review-")) continue;
    const decoded = decodeStageReviewRecord(step.result);
    if (Option.isSome(decoded) && decoded.value.reviewId === review.reviewId) {
      reviewStepIndex = index;
      break;
    }
  }
  const reviewAtMs = Date.parse(review.updatedAt);
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (!step.name.startsWith("message-") || step.status !== "completed") continue;
    const endedAtMs = step.endedAt ? Date.parse(step.endedAt) : Number.NaN;
    if (Number.isFinite(reviewAtMs) && Number.isFinite(endedAtMs)) {
      if (endedAtMs < reviewAtMs) continue;
    } else if (reviewStepIndex < 0 || index <= reviewStepIndex) {
      continue;
    }
    const decoded = decodeDiscussionMessageOption(step.result);
    if (
      Option.isSome(decoded) &&
      decoded.value.reviewTarget?.threadId === review.threadId &&
      decoded.value.reviewTarget.stageReviewId !== review.reviewId
    ) {
      return true;
    }
  }
  return false;
}
export const DISCUSSION_FOLLOW_UPS = 2;
export const DISCUSSION_PASS = "[[PASS]]";

export const DiscussionAiFollowUpConfigChange = Schema.Struct({
  enabled: Schema.Boolean,
  followUps: Schema.optionalKey(DiscussionStageReviewFollowUps),
  autoSummarize: Schema.optionalKey(Schema.Boolean),
  afterTurn: Schema.optionalKey(Schema.Int),
});
export type DiscussionAiFollowUpConfigChange = typeof DiscussionAiFollowUpConfigChange.Type;
export const discussionAiFollowUpConfigStep = (seq: number) => `ai-follow-up-${seq}`;
const decodeAiFollowUpConfigChange = Schema.decodeUnknownOption(DiscussionAiFollowUpConfigChange);

export function resolveDiscussionAiFollowUpConfig(steps: ReadonlyArray<DiscussionStep>): {
  readonly enabled: boolean;
  readonly followUps: DiscussionStageReviewFollowUps | undefined;
  readonly autoSummarize: boolean | undefined;
  readonly afterTurn: number | undefined;
  readonly nextStepSeq: number;
} {
  let enabled = true;
  let followUps: DiscussionStageReviewFollowUps | undefined;
  let autoSummarize: boolean | undefined;
  let afterTurn: number | undefined;
  let nextStepSeq = 0;
  let applied = -1;
  for (const step of steps) {
    const match = /^ai-follow-up-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq)) continue;
    nextStepSeq = Math.max(nextStepSeq, seq + 1);
    if (step.status !== "completed" || seq < applied) continue;
    const decoded = decodeAiFollowUpConfigChange(step.result);
    if (Option.isSome(decoded)) {
      enabled = decoded.value.enabled;
      followUps = decoded.value.followUps;
      autoSummarize = decoded.value.autoSummarize;
      afterTurn = decoded.value.afterTurn;
      applied = seq;
    }
  }
  return { enabled, followUps, autoSummarize, afterTurn, nextStepSeq };
}

function isUserGroupDiscussionAudience(
  message: Pick<DiscussionMessage, "visibility" | "shareOnly"> & {
    readonly reviewTarget?: DiscussionMessage["reviewTarget"];
    readonly autopilotTurn?: DiscussionMessage["autopilotTurn"];
  },
): boolean {
  return (
    (message.visibility === "public" || message.visibility === "group") &&
    message.shareOnly !== true &&
    message.reviewTarget === undefined &&
    message.autopilotTurn === undefined
  );
}

function extractAudienceFollowUpDefaults(
  audience: Pick<NonNullable<DiscussionInput["chat"]>, "automatic" | "followUps" | "autoSummarize">,
): {
  readonly followUps: DiscussionStageReviewFollowUps | undefined;
  readonly autoSummarize: boolean | undefined;
} {
  if (!audience.automatic) {
    return { followUps: 0, autoSummarize: false };
  }
  if (audience.followUps === undefined) {
    return {
      followUps: undefined,
      autoSummarize:
        audience.autoSummarize === undefined
          ? undefined
          : audience.autoSummarize === true || typeof audience.autoSummarize === "number",
    };
  }
  const clamped = Math.min(
    MAX_DISCUSSION_FOLLOW_UPS,
    Math.max(MIN_DISCUSSION_FOLLOW_UPS, audience.followUps),
  );
  return {
    followUps: clamped,
    autoSummarize: audience.autoSummarize === true || typeof audience.autoSummarize === "number",
  };
}

export function resolveEffectiveDiscussionAiStageReviewDefaults(
  steps: ReadonlyArray<DiscussionStep>,
  initialChat?: DiscussionInput["chat"] | null,
): {
  readonly enabled: boolean;
  readonly followUps: DiscussionStageReviewFollowUps | undefined;
  readonly autoSummarize: boolean | undefined;
  readonly latestUserGroupTurn: number;
  readonly nextStepSeq: number;
} {
  const config = resolveDiscussionAiFollowUpConfig(steps);
  let latestUserGroupTurn = -1;
  let latestFromTurn: {
    readonly followUps: DiscussionStageReviewFollowUps | undefined;
    readonly autoSummarize: boolean | undefined;
  } | null = null;

  for (const step of steps) {
    if (step.status !== "completed" || !step.name.startsWith("message-")) continue;
    const match = /^message-(\d+)$/.exec(step.name);
    if (!match) continue;
    const turn = Number(match[1]);
    if (!Number.isSafeInteger(turn) || turn <= latestUserGroupTurn) continue;
    const decoded = decodeDiscussionMessageOption(step.result);
    if (Option.isNone(decoded) || !isUserGroupDiscussionAudience(decoded.value)) continue;
    latestUserGroupTurn = turn;
    latestFromTurn = extractAudienceFollowUpDefaults(decoded.value);
  }

  if (latestFromTurn === null && initialChat && isUserGroupDiscussionAudience(initialChat)) {
    latestUserGroupTurn = 0;
    latestFromTurn = extractAudienceFollowUpDefaults(initialChat);
  }

  if (!config.enabled) {
    return {
      enabled: false,
      followUps: undefined,
      autoSummarize: undefined,
      latestUserGroupTurn,
      nextStepSeq: config.nextStepSeq,
    };
  }

  if (
    config.followUps !== undefined &&
    (config.afterTurn === undefined || config.afterTurn >= latestUserGroupTurn)
  ) {
    return {
      enabled: true,
      followUps: config.followUps,
      autoSummarize: config.autoSummarize ?? config.followUps > 0,
      latestUserGroupTurn,
      nextStepSeq: config.nextStepSeq,
    };
  }

  if (latestFromTurn !== null) {
    return {
      enabled: true,
      followUps: latestFromTurn.followUps,
      autoSummarize: latestFromTurn.autoSummarize,
      latestUserGroupTurn,
      nextStepSeq: config.nextStepSeq,
    };
  }

  return {
    enabled: true,
    followUps: config.followUps,
    autoSummarize: config.autoSummarize,
    latestUserGroupTurn,
    nextStepSeq: config.nextStepSeq,
  };
}

export const DiscussionSummaryPoint = Schema.Struct({
  text: TrimmedNonEmptyString,
  members: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type DiscussionSummaryPoint = typeof DiscussionSummaryPoint.Type;
export const DiscussionSummaryDisagreement = Schema.Struct({
  topic: TrimmedNonEmptyString,
  positions: Schema.Array(
    Schema.Struct({ member: TrimmedNonEmptyString, stance: TrimmedNonEmptyString }),
  ),
});
export type DiscussionSummaryDisagreement = typeof DiscussionSummaryDisagreement.Type;
// Legacy structured fields (conclusions/disagreements/decisions) remain in the wire schema so
// existing SQLite runs and older clients stay compatible; new summaries render from `markdown`.
export const DiscussionRoundSummary = Schema.Struct({
  member: Schema.optionalKey(NonNegativeInt),
  instanceId: Schema.optionalKey(ProviderInstanceId),
  author: Schema.optionalKey(TrimmedNonEmptyString),
  model: TrimmedNonEmptyString,
  headline: TrimmedNonEmptyString,
  conclusions: Schema.Array(DiscussionSummaryPoint),
  disagreements: Schema.Array(DiscussionSummaryDisagreement),
  decisions: Schema.Array(TrimmedNonEmptyString),
  markdown: Schema.optionalKey(Schema.String),
  stageVerdict: Schema.optionalKey(DiscussionStageVerdict),
  planVerdict: Schema.optionalKey(DiscussionPlanVerdict),
  evaluatedPauseRule: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type DiscussionRoundSummary = typeof DiscussionRoundSummary.Type;

export function discussionAudienceOf(message: DiscussionMessage, count: number) {
  const audience =
    message.audience ?? (message.visibility === "single" ? message.recipients : undefined);
  if (audience) return Array.from(audience).sort((a, b) => a - b);
  const removed = new Set(message.removedMembers);
  return Array.from({ length: message.members?.length ?? count }, (_, i) => i).filter(
    (index) => !removed.has(index),
  );
}

export function discussionScope(message: DiscussionMessage, count: number) {
  if (
    message.visibility === "public" ||
    (message.visibility === "independent" && message.audience === undefined)
  )
    return "public";
  const audience = discussionAudienceOf(message, count);
  return audience.length === (message.members?.length ?? count) &&
    message.visibility !== "single" &&
    !message.removedMembers?.length
    ? "public"
    : audience.join(",");
}
export const DiscussionAction = Schema.Struct({
  runId: TrimmedNonEmptyString,
  turn: NonNegativeInt,
  action: Schema.Union([
    Schema.TaggedStruct("send", {
      id: TrimmedNonEmptyString,
      message: DiscussionMessage,
      interrupt: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.TaggedStruct("dequeue", {
      stageReviewId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
    }),
    Schema.TaggedStruct("stop", {}),
    Schema.TaggedStruct("summarize", {
      member: Schema.optionalKey(NonNegativeInt),
      summaryModel: Schema.optionalKey(DiscussionSummaryModel),
    }),
    Schema.TaggedStruct("setSummaryModel", DiscussionSummaryConfigChange.fields),
    Schema.TaggedStruct("setAiFollowUpConfig", {
      enabled: Schema.Boolean,
      followUps: Schema.optionalKey(DiscussionStageReviewFollowUps),
      autoSummarize: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.TaggedStruct("setMemberModel", {
      member: NonNegativeInt,
      ...discussionModel.fields,
    }),
    Schema.TaggedStruct("archive", {}),
    Schema.TaggedStruct("unarchive", {}),
    Schema.TaggedStruct("reopen", {}),
    Schema.TaggedStruct("rename", { title: TrimmedNonEmptyString }),
    Schema.TaggedStruct("pin", {}),
    Schema.TaggedStruct("unpin", {}),
    Schema.TaggedStruct("delete", {}),
    Schema.TaggedStruct("addMember", { participant: DiscussionParticipant }),
    Schema.TaggedStruct("removeMember", { member: NonNegativeInt }),
    Schema.TaggedStruct("restoreMember", { member: NonNegativeInt }),
    Schema.TaggedStruct("linkImplementation", {
      threadId: ThreadId,
      turn: NonNegativeInt,
      label: Schema.optionalKey(TrimmedNonEmptyString),
      member: Schema.optionalKey(NonNegativeInt),
      workspace: Schema.optionalKey(Schema.Literals(["worktree", "root"])),
      inheritedFrom: Schema.optionalKey(DiscussionImplementationInheritedFrom),
    }),
    Schema.TaggedStruct("unlinkImplementation", {
      threadId: ThreadId,
    }),
    Schema.TaggedStruct("cancelStageReview", {
      reviewId: TrimmedNonEmptyString,
    }),
    Schema.TaggedStruct("resolveStageReview", {
      reviewId: TrimmedNonEmptyString,
      resolution: Schema.Literal("accepted"),
    }),
    Schema.TaggedStruct("rerunStageReview", {
      reviewId: TrimmedNonEmptyString,
      idempotencyKey: TrimmedNonEmptyString,
    }),
    Schema.TaggedStruct("startAutopilot", {
      idempotencyKey: TrimmedNonEmptyString,
      implementer: DiscussionAutopilotImplementerConfig,
      pauseAfterStagePass: Schema.optionalKey(Schema.Boolean),
      pauseRule: Schema.optionalKey(DiscussionAutopilotPauseRuleInput),
    }),
    Schema.TaggedStruct("pauseAutopilot", {
      reason: Schema.optionalKey(TrimmedString),
    }),
    Schema.TaggedStruct("resumeAutopilot", {
      idempotencyKey: TrimmedNonEmptyString,
      pauseAfterStagePass: Schema.optionalKey(Schema.Boolean),
      pauseRule: Schema.optionalKey(Schema.NullOr(DiscussionAutopilotPauseRuleInput)),
      expectedAutopilotId: Schema.optionalKey(TrimmedNonEmptyString),
      expectedPausedSeq: Schema.optionalKey(NonNegativeInt),
      confirmedBinding: Schema.optionalKey(DiscussionAutopilotBindingSnapshot),
    }),
    Schema.TaggedStruct("stopAutopilot", {
      reason: Schema.optionalKey(TrimmedString),
    }),
    Schema.TaggedStruct("updateAutopilotRule", {
      pauseAfterStagePass: Schema.optionalKey(Schema.Boolean),
      pauseRule: Schema.optionalKey(Schema.NullOr(DiscussionAutopilotPauseRuleInput)),
    }),
  ]),
});
export type DiscussionAction = typeof DiscussionAction.Type;

export const DiscussionInput = Schema.Struct({
  project: TrimmedNonEmptyString,
  baseRef: TrimmedNonEmptyString,
  handoff: Schema.optionalKey(
    Schema.Struct({
      sourceRunId: TrimmedNonEmptyString,
      sourceBranch: Schema.optionalKey(TrimmedNonEmptyString),
    }),
  ),
  question,
  mode: Schema.Literals(["host", "automatic", "chat"]),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  chat: Schema.optionalKey(discussionAudience),
  summaryModel: Schema.optionalKey(DiscussionSummaryModel),
  participants: Schema.Array(DiscussionParticipant).check(Schema.isMinLength(2)),
});
export type DiscussionInput = typeof DiscussionInput.Type;

export const DiscussionStartInput = Schema.Struct({
  idempotencyKey: TrimmedNonEmptyString,
  discussion: Schema.Struct({
    ...DiscussionInput.fields,
    baseRef: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)),
  }),
});

export const WorkflowRunStatus = Schema.Literals([
  "running",
  "waiting",
  "paused",
  "completed",
  "stopped",
  /** Ended by the workflow as not its to do. Lists leave these out unless asked. */
  "skipped",
  "cancelled",
]);
export type WorkflowRunStatus = typeof WorkflowRunStatus.Type;

/**
 * The one thing a run is about, as the workflow declared it: an issue, a pull request, a thread
 * or a web address. Its `kind`, `key` and `address` read as a `WorkflowRunReference`'s.
 */
export const WorkflowRunSubject = Schema.Struct({
  kind: Schema.String,
  key: Schema.String,
  address: Schema.Json,
  /** Empty until something that touched it knew its title. */
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type WorkflowRunSubject = typeof WorkflowRunSubject.Type;

/**
 * Where a run is, in a line: how many of its steps finished and failed, and the step it is on
 * now. Lists draw progress from it without reading each run's steps.
 */
export const WorkflowRunProgress = Schema.Struct({
  done: Schema.Number,
  failed: Schema.Number,
  /** The step started last, with what kind it is and where it stands. */
  step: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      status: Schema.String,
      startedAt: Schema.String,
    }),
  ),
});
export type WorkflowRunProgress = typeof WorkflowRunProgress.Type;

export const WorkflowRun = Schema.Struct({
  runId: Schema.String,
  workflow: Schema.String,
  version: Schema.Number,
  title: Schema.String,
  status: WorkflowRunStatus,
  /** Why it is paused, what it waits on, or how it ended. */
  detail: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Json),
  /** How many times in a row it has been paused by a failing step. */
  pauses: Schema.Number,
  /** Its version is no longer registered, so it cannot go on until that version is back. */
  retired: Schema.Boolean,
  /** When a paused run is resumed without anyone asking; null when it waits for a person. */
  resumesAt: Schema.NullOr(Schema.String),
  /** The run that invoked this one and waits for it; null for a run started by itself. */
  parentRunId: Schema.NullOr(Schema.String),
  /** The step of that run this one was invoked as. */
  parentStep: Schema.NullOr(Schema.String),
  /** What the workflow tagged the run with, for filtering. Absent for a run with no tags. */
  tags: Schema.optional(Schema.Array(Schema.String)),
  /** What the run is about. Absent for a run that declared nothing. */
  subject: Schema.optional(WorkflowRunSubject),
  /** In lists only: where the run is. Absent for a run with no steps yet. */
  progress: Schema.optional(WorkflowRunProgress),
  startedAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowRun = typeof WorkflowRun.Type;

export const WorkflowStepStatus = Schema.Literals(["running", "completed", "failed"]);
export type WorkflowStepStatus = typeof WorkflowStepStatus.Type;

export const WorkflowStep = Schema.Struct({
  name: Schema.String,
  // A sleep's `detail` is when it wakes, as an ISO time. A `queue` step waits for a place in a pool.
  kind: Schema.Literals(["step", "wait", "agent", "ask", "sleep", "queue"]),
  status: WorkflowStepStatus,
  attempts: Schema.Number,
  detail: Schema.NullOr(Schema.String),
  /** The thread an agent step ran in. */
  threadId: Schema.NullOr(Schema.String),
  /** The member's run within a reused discussion thread. Older servers omit it. */
  turnId: Schema.optional(Schema.String),
  /** The linked environment that thread is in; null when it is this one. */
  environmentId: Schema.NullOr(Schema.String),
  /** What it produced: a step's value, an agent's data or reply, the answer to a question. */
  result: Schema.NullOr(Schema.Json),
  /** What an agent said in closing, when its result is data and not that reply. */
  said: Schema.NullOr(Schema.String),
  /** For a `queue` step still waiting, how many asked for a place in its pool before it. */
  ahead: Schema.optional(Schema.Number),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowStep = typeof WorkflowStep.Type;

/** A question a run asked. Answer it with a signal to its run and name. */
export const WorkflowQuestion = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  /** What `ask` was given: a title, the choices, and data to lay out. */
  request: Schema.Json,
  /** The kind of question its workflow declared for it. Absent for a question asked without one. */
  kind: Schema.optional(Schema.String),
  askedAt: Schema.String,
  /** The run's latest agent thread, for talking it through before answering. */
  thread: Schema.NullOr(
    Schema.Struct({ threadId: Schema.String, environmentId: Schema.NullOr(Schema.String) }),
  ),
});
export type WorkflowQuestion = typeof WorkflowQuestion.Type;

/** Where a workflow takes requests. `path` holds the hook's secret. */
export const WorkflowHook = Schema.Struct({
  workflow: Schema.String,
  name: Schema.String,
  path: Schema.String,
});
export type WorkflowHook = typeof WorkflowHook.Type;

/** What a client shows of workflows: recent runs, newest first, and the questions still open. */
/** A workflow this server has registered, at its newest version, and what starts it. */
export const WorkflowSummary = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
  /** In words: "every 1h", "daily at 09:00", "webhook issues". Empty when only started by hand. */
  triggers: Schema.Array(Schema.String),
  /** The kinds of question it declares, in that order, each with its label. Absent when none. */
  asks: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, label: Schema.String }))),
});
export type WorkflowSummary = typeof WorkflowSummary.Type;

/** Something wrong with the definitions: in `file` when it is one file's, at `line` when it names one. */
export const WorkflowDefinitionProblem = Schema.Struct({
  message: Schema.String,
  file: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Number),
});
export type WorkflowDefinitionProblem = typeof WorkflowDefinitionProblem.Type;

/** Which loading of the definitions file is running, and what is wrong with the file now. */
export const WorkflowDefinitionState = Schema.Struct({
  /** Goes up whenever the file is loaded or found wrong, so a client knows to read it again. */
  revision: Schema.Number,
  /** Why the file on disk is not what runs. The last version that loaded keeps running. */
  problem: Schema.NullOr(Schema.String),
});

export const WorkflowDefinitionFile = Schema.Struct({
  name: Schema.String,
  /** The file as it is on disk, which is not what runs while it has problems. */
  source: Schema.String,
  /** The workflows its last good version defines, each as `name@version`. */
  workflows: Schema.Array(Schema.String),
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionFile = typeof WorkflowDefinitionFile.Type;

/** The files that define this server's workflows. */
export const WorkflowDefinitionFiles = Schema.Struct({
  /** The folder the files are in. */
  directory: Schema.String,
  /** The server was pointed at one file: no file can be added beside it or taken away. */
  single: Schema.Boolean,
  files: Schema.Array(WorkflowDefinitionFile),
  /** What is wrong between files, such as one workflow defined in two of them. */
  problems: Schema.Array(WorkflowDefinitionProblem),
  ...WorkflowDefinitionState.fields,
});
export type WorkflowDefinitionFiles = typeof WorkflowDefinitionFiles.Type;

export const WorkflowDefinitionGetInput = Schema.Struct({});
/** A file by its name in the folder. Saving a name that is not there yet makes the file. */
export const WorkflowDefinitionSaveInput = Schema.Struct({
  name: Schema.String,
  source: Schema.String,
});
export const WorkflowDefinitionDeleteInput = Schema.Struct({ name: Schema.String });
export const WorkflowDefinitionChangeResult = Schema.Struct({
  /** The file was written or deleted. */
  changed: Schema.Boolean,
  /** Empty when the change is what runs now. With `changed`, why it does not run yet. */
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionChangeResult = typeof WorkflowDefinitionChangeResult.Type;

/**
 * What waits on a person that the list leaves out: it holds only the newest runs paused or with a
 * question open. `WorkflowCounts` counts them all.
 */
export const WorkflowRunsUnlisted = Schema.Struct({
  runs: Schema.Number,
  questions: Schema.Number,
});
export type WorkflowRunsUnlisted = typeof WorkflowRunsUnlisted.Type;

export const WorkflowRunsSnapshot = Schema.Struct({
  workflows: Schema.Array(WorkflowSummary),
  /** In a list, a large `result` is cut to its first line; the run alone has all of it. */
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
  definition: Schema.optional(WorkflowDefinitionState),
  /** Absent when the list leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/** How much is going on, for a badge that must not cost a list of runs to keep current. */
export const WorkflowCounts = Schema.Struct({
  /** Open questions and paused runs: what waits on a person. */
  needsYou: Schema.Number,
  /** Runs that have not ended. */
  active: Schema.Number,
  /** Runs there have ever been, so a client knows whether workflows are in use at all. */
  total: Schema.Number,
});
export type WorkflowCounts = typeof WorkflowCounts.Type;
export type WorkflowRunsSnapshot = typeof WorkflowRunsSnapshot.Type;

/** What changed in the runs list since the last frame a watcher was sent. */
export const WorkflowRunsChange = Schema.TaggedStruct("changed", {
  /** Runs new to the list or different from what was last sent. */
  runs: Schema.Array(WorkflowRun),
  /** Runs that left the list. */
  removed: Schema.Array(Schema.String),
  /** Questions newly asked or different from what was last sent. */
  questions: Schema.Array(WorkflowQuestion),
  /** Questions no longer open, by run and question name. */
  closed: Schema.Array(Schema.Struct({ runId: Schema.String, name: Schema.String })),
  /** What the list leaves out now. Absent when it leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/**
 * A frame of `workflows.subscribe`: the whole list, or with `changes` asked for, what changed
 * since the last frame. A server older than `changes` ignores it and sends whole lists.
 */
export const WorkflowRunsUpdate = Schema.Union([WorkflowRunsSnapshot, WorkflowRunsChange]);
export type WorkflowRunsUpdate = typeof WorkflowRunsUpdate.Type;

/** The list once `update` is applied, in the order the server lists runs: newest first. */
export function applyWorkflowRunsUpdate(
  snapshot: WorkflowRunsSnapshot | undefined,
  update: WorkflowRunsUpdate,
): WorkflowRunsSnapshot {
  if (!("_tag" in update)) return update;
  const { unlisted: _, ...base } = snapshot ?? { workflows: [], runs: [], questions: [] };
  // Stable sorts, so entries of the same moment keep the order they were sent in.
  const runs = merged(base.runs, update.runs, update.removed, (run) => run.runId).sort(
    (left, right) =>
      left.startedAt === right.startedAt ? 0 : left.startedAt < right.startedAt ? 1 : -1,
  );
  const questions = merged(
    base.questions,
    update.questions,
    update.closed.map(workflowQuestionKey),
    workflowQuestionKey,
  ).sort(
    (left, right) =>
      // As the server orders them, so a question added later sits where a whole list puts it.
      byText(left.askedAt, right.askedAt) ||
      byText(left.runId, right.runId) ||
      byText(left.name, right.name),
  );
  return {
    ...base,
    runs,
    questions,
    ...(update.unlisted === undefined ? {} : { unlisted: update.unlisted }),
  };
}

const byText = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1);

/** What names an open question: one run asks one question of a name at a time. */
export const workflowQuestionKey = (question: { readonly runId: string; readonly name: string }) =>
  JSON.stringify([question.runId, question.name]);

/** `held` with `changed` put in place of their earlier versions and `gone` left out. */
function merged<A>(
  held: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
  gone: ReadonlyArray<string>,
  key: (entry: A) => string,
): Array<A> {
  const fresh = new Map(changed.map((entry) => [key(entry), entry]));
  const left = new Set(gone);
  const kept = held.flatMap((entry) => {
    const id = key(entry);
    if (left.has(id)) return [];
    const next = fresh.get(id);
    fresh.delete(id);
    return [next ?? entry];
  });
  return [...fresh.values(), ...kept];
}

export const WorkflowRunsSubscribeInput = Schema.Struct({
  /** Send what changed after the first list instead of the whole list every time. */
  changes: Schema.optionalKey(Schema.Boolean),
});

export const DiscussionHistoryWindow = Schema.Struct({
  tailTurns: Schema.optionalKey(PositiveInt),
  beforeTurn: Schema.optionalKey(NonNegativeInt),
  throughTurn: Schema.optionalKey(NonNegativeInt),
  limitTurns: Schema.optionalKey(PositiveInt),
  scope: Schema.optionalKey(TrimmedNonEmptyString),
  memberMemoryThroughTurn: Schema.optionalKey(NonNegativeInt),
  includeIndependentForMembers: Schema.optionalKey(Schema.Array(NonNegativeInt)),
});
export type DiscussionHistoryWindow = typeof DiscussionHistoryWindow.Type;

export const WorkflowRunGetInput = Schema.Struct({
  runId: Schema.String,
  discussionWindow: Schema.optionalKey(DiscussionHistoryWindow),
});
export type WorkflowRunGetInput = typeof WorkflowRunGetInput.Type;

export const DiscussionTurnIndexEntry = Schema.Struct({
  turn: NonNegativeInt,
  visibility: DiscussionVisibility,
  audience: Schema.optionalKey(Schema.Array(NonNegativeInt)),
  scope: Schema.String,
  automatic: Schema.Boolean,
  shareOnly: Schema.optionalKey(Schema.Boolean),
  questionPreview: Schema.String,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  replyCount: NonNegativeInt,
  hasSummary: Schema.Boolean,
  summaryStatus: Schema.optionalKey(WorkflowStepStatus),
  summaryUpdatedAt: Schema.optionalKey(IsoDateTime),
  isRunning: Schema.Boolean,
  reviewThreadId: Schema.optionalKey(ThreadId),
  stageReviewId: Schema.optionalKey(TrimmedNonEmptyString),
  stageReviewStage: Schema.optionalKey(Schema.String),
  hasEffectiveReview: Schema.optionalKey(Schema.Boolean),
  independentReplyMembers: Schema.optionalKey(Schema.Array(NonNegativeInt)),
});
export type DiscussionTurnIndexEntry = typeof DiscussionTurnIndexEntry.Type;

export const DiscussionMemberLatestThread = Schema.Struct({
  member: NonNegativeInt,
  scope: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  turnId: Schema.optionalKey(TurnId),
  environmentId: Schema.NullOr(EnvironmentId),
  turn: NonNegativeInt,
  pass: Schema.optionalKey(NonNegativeInt),
  status: WorkflowStepStatus,
  latestStatus: Schema.optionalKey(WorkflowStepStatus),
  latestStatusTurn: Schema.optionalKey(NonNegativeInt),
  latestStatusPass: Schema.optionalKey(NonNegativeInt),
  completedPublic: Schema.optionalKey(Schema.Boolean),
});
export type DiscussionMemberLatestThread = typeof DiscussionMemberLatestThread.Type;

export const DiscussionHistoryMeta = Schema.Struct({
  totalTurns: NonNegativeInt,
  loadedTurns: Schema.Array(NonNegativeInt),
  oldestLoadedTurn: Schema.NullOr(NonNegativeInt),
  hasMoreEarlier: Schema.Boolean,
  turnIndex: Schema.Array(DiscussionTurnIndexEntry),
  memberLatestThreads: Schema.Array(DiscussionMemberLatestThread),
  memberMemoryThreads: Schema.optionalKey(Schema.Array(DiscussionMemberLatestThread)),
});
export type DiscussionHistoryMeta = typeof DiscussionHistoryMeta.Type;

/**
 * Runs whose subject is at the web address `subject`, or is the `issue` or `pullRequest` given:
 * a listing and an item's own view do not always write one item's address the same way.
 */
export const WorkflowRunsAboutInput = Schema.Struct({
  subject: Schema.String,
  issue: Schema.optionalKey(IssueRef),
  pullRequest: Schema.optionalKey(PullRequestRef),
});
export type WorkflowRunsAboutInput = typeof WorkflowRunsAboutInput.Type;
/** Those runs, newest first and 500 at most, with the questions they have open. */
export const WorkflowRunsAbout = Schema.Struct({
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
});
export type WorkflowRunsAbout = typeof WorkflowRunsAbout.Type;

/**
 * Something a run touched: an issue, a pull request, or a kind added later. `kind` is open, so a
 * client shows a kind it does not know by its title and `url`. `key` is the thing's identity in
 * its kind; `address` is whatever that kind needs to open it.
 */
export const WorkflowRunReference = Schema.Struct({
  ...WorkflowRunSubject.fields,
  /** A word for where it stands, such as `open`, `merged` or `closed`. */
  state: Schema.NullOr(Schema.String),
  /** The steps that touched it, in the order they first did. */
  steps: Schema.Array(Schema.String),
  origin: Schema.Literals(["trigger", "step"]),
});
export type WorkflowRunReference = typeof WorkflowRunReference.Type;

/**
 * The kinds of reference runs record today. `address` is an `IssueRef`, a `PullRequestRef`,
 * `{ threadId }` or `{ url }`.
 */
export const WorkflowReferenceKind = {
  issue: "issue",
  pullRequest: "pullRequest",
  thread: "thread",
  url: "url",
} as const;
export const WorkflowIssueAddress = IssueRef;
export const WorkflowPullRequestAddress = PullRequestRef;

/** One run with its steps, in the order they started, and what it touched. */
export const WorkflowRunDetail = Schema.Struct({
  run: WorkflowRun,
  /** Only the built-in discussion exposes its question and participants, never arbitrary workflow payloads. */
  discussion: Schema.optional(DiscussionInput),
  queuedDiscussion: Schema.optional(
    Schema.Struct({ turn: NonNegativeInt, message: DiscussionMessage }),
  ),
  steps: Schema.Array(WorkflowStep),
  references: Schema.Array(WorkflowRunReference),
  /** The questions it has open, for a run the list leaves out. Absent from an older server. */
  questions: Schema.optional(Schema.Array(WorkflowQuestion)),
  /** Summaries of the runs it directly invoked, including runs the list leaves out. */
  children: Schema.optional(Schema.Array(WorkflowRun)),
  /** Present when a discussion chat run is fetched with `discussionWindow`. */
  discussionHistory: Schema.optionalKey(DiscussionHistoryMeta),
});
export type WorkflowRunDetail = typeof WorkflowRunDetail.Type;

/** A person's answer to a `WorkflowQuestion`: one of its choices and, if they gave one, why. */
export const WorkflowAnswerInput = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  choice: Schema.String,
  reason: Schema.optional(Schema.String),
});

export const WorkflowRunResumeInput = Schema.Struct({ runId: Schema.String });

export const WorkflowRunCancelInput = Schema.Struct({
  runId: Schema.String,
  reason: Schema.optional(Schema.String),
});

export class WorkflowRequestError extends Schema.TaggedError<WorkflowRequestError>()(
  "WorkflowRequestError",
  { message: Schema.String },
) {}
