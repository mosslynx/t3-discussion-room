// The workflow service on Effect's workflow engine. Loaded only when workflows are enabled: the
// engine's modules are not worth their load time on a server that registers none.
import * as Cause from "effect/Cause";
import * as ClusterWorkflowEngine from "effect/cluster/ClusterWorkflowEngine";
import * as EntityAddress from "effect/cluster/EntityAddress";
import * as EntityId from "effect/cluster/EntityId";
import * as EntityType from "effect/cluster/EntityType";
import * as MessageStorage from "effect/cluster/MessageStorage";
import * as Sharding from "effect/cluster/Sharding";
import * as SingleRunner from "effect/cluster/SingleRunner";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as DurableDeferred from "effect/workflow/DurableDeferred";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { AuthEnvironmentScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TurnId,
} from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  isRuntimeModeAbove,
  ProviderInteractionMode,
  RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import type { PullRequestListCursors } from "@t3tools/contracts/pullRequest";
import { DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT } from "@t3tools/contracts/settings";
import {
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_WORKFLOW,
  type DiscussionAction,
  type DiscussionAutopilotBindingChangeField,
  type DiscussionAutopilotBindingSnapshot,
  DiscussionAutopilotImplementerConfig,
  DiscussionAutopilotRecord,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionAutopilotResumeUnrecoverableReason,
  type DiscussionHistoryMeta,
  type DiscussionHistoryWindow,
  type DiscussionMemberLatestThread,
  type DiscussionTurnIndexEntry,
  type DiscussionVisibility,
  discussionAiFollowUpConfigStep,
  discussionAudienceOf,
  discussionAutopilotStep,
  DiscussionImplementationLink,
  DiscussionImplementationUnlink,
  discussionImplStep,
  DiscussionInput,
  type DiscussionMaterials,
  type DiscussionMemberChange,
  discussionMemberModelStep,
  discussionMemberStep,
  DiscussionMessage,
  discussionMessageStep,
  type DiscussionParticipant,
  type DiscussionReviewTarget,
  DiscussionRoundSummary,
  discussionScope,
  DiscussionStageReport,
  DiscussionStageReviewActionKind,
  DiscussionStageReviewAutoStopReason,
  DiscussionStageReviewMaxAutoRevisions,
  DiscussionStageReviewReasonCode,
  DiscussionStageReviewRecord,
  DiscussionStageReviewRequest,
  discussionStageReviewStep,
  DiscussionStageVerdict,
  discussionSummaryConfigStep,
  discussionSummaryStep,
  isDiscussionArchived,
  isDiscussionAutopilotActive,
  isDiscussionStageReviewActive,
  isDiscussionStageReviewSuperseded,
  isDiscussionValidReplyText,
  MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
  nextDiscussionAutopilotSeq,
  nextDiscussionImplementationSeq,
  nextDiscussionStageReviewSeq,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionImplementations,
  resolveDiscussionMemberModels,
  resolveDiscussionReviewSnapshot,
  resolveDiscussionRoster,
  resolveDiscussionStageReviews,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type WorkflowRunProgress,
  type WorkflowRunsUpdate,
  type WorkflowStepStatus,
  workflowQuestionKey,
} from "@t3tools/contracts/workflow";

import {
  discussionHandoffReferences,
  stripLeadingConversationContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import {
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  collectImplementationRunCohort,
  latestExecutedRun,
  runRanAfter,
  stageReviewCollectReportMessageId,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { isProjectionThreadNotFoundCause } from "../orchestration-v2/Orchestrator.ts";
import { stageRevisionSessionRefusal } from "../orchestration-v2/StageRevisionAuthorization.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { ServerConfig } from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import { checkOutput, rejectionText } from "../orchestration-v2/runOutput.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  DISCUSSION_IMPL_BASELINE_KEY_PREFIX,
  DISCUSSION_IMPL_IDEMPOTENCY_KEY_PREFIX,
  DiscussionImplementationError,
  discussionImplementationDerivedIds,
  discussionImplementationRequestFingerprint,
  discussionStageReviewAutoReviseDerivedIds,
  discussionStageReviewAutoReviseIdempotencyKey,
  inferInheritanceModeFromProjection,
  inspectWorkspaceRepoLayout,
  implementationUserMessages,
  readReviewUserInstructions,
  launchDiscussionImplementation,
  type LaunchDiscussionImplementationAutoContinueGuard,
  matchesDiscussionImplementationFingerprint,
  resolveConfirmedDiscussionImplementerMember,
  resolveDiscussionImplementationStartPoint,
  resolveDiscussionProjectWorkspace,
  resolveDiscussionPublicTitle,
  resolveRunByMessageId,
  sendStageReviewAutoRevisionMessage,
  validateDiscussionImplementationThread,
  verifyDiscussionAutopilotWorktreeCheckout,
  verifyStageReviewAutoRevisionWorkspace,
} from "./discussionImplementation.ts";
import {
  decideAutopilot,
  evaluateAutopilotFinalDeliveryAcceptance,
  formatAutopilotAdvancePrompt,
  formatAutopilotCollectReportPrompt,
  formatAutopilotContinueDiscussionPrompt,
  formatAutopilotFinalAuditQuestion,
  formatAutopilotKickoffPrompt,
  formatAutopilotRevisePrompt,
  formatPlanVerdictRepairPrompt,
  formatStageVerdictRepairPrompt,
  isAutopilotGoalCompleted,
  isGitCommitOid,
  parsePlanVerdictSummaryResult,
} from "./discussionAutopilot.ts";
import {
  collectSafeReferenceLabelsByTurn,
  discussionMessageProblem,
  discussionStopKey,
  sanitizeConversationReferenceText,
} from "./discussionMessage.ts";
import { validateDiscussionConversationReferences } from "./discussionReferences.ts";
import {
  buildStageReviewServerQuestion,
  checkNewerImplementationRun,
  cleanupPendingStageReviewAttachments,
  cloneRetainedStageReviewScreenshots,
  deleteStageReviewSnapshotRefFromCandidates,
  evaluateStageReviewVerdict,
  formatStageReviewAutoRevisePrompt,
  freezeDiscussionStageReviewSnapshot,
  stageReviewTitle,
  nowIsoTimestamp,
  sanitizeStageReportForPublicDisplay,
  verifyReusableStageReviewSnapshot,
} from "./discussionStageReview.ts";
import {
  discussionReviewCoverage,
  discussionSummaryAgent,
  discussionSummaryTarget,
  type DiscussionSummaryQuote,
  type DiscussionSummaryReply,
  isSummaryReply,
  parseDiscussionSummaryResult,
  parseStageReviewSummaryResult,
  unwrapMarkdownFence,
} from "./discussionSummary.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  makeSlotCorrections,
  nextScheduledRunAt,
  rezonedFixedTimeSlot,
} from "../scheduledTasks/Schedule.ts";
import { currentScheduleId } from "./triggers.ts";
import { constantTimeEquals } from "../scheduledTasks/webhookVerification.ts";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  answerStamped,
  END_STEP,
  type EngineWorkflow,
  engineTag,
  engineWorkflow,
  layerDefinition,
  text,
  wakeOf,
  type Woke,
  type WorkflowDefinition,
} from "./workflow.ts";
import { issueReference, noteFor, stepReferences, subjectSet } from "./runReferences.ts";
import {
  DISCUSSION_AUTOPILOT_AUTH_KEY_PREFIX,
  DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX,
  DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX,
  DISCUSSION_AUTOPILOT_RESUME_KEY_PREFIX,
  DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX,
  forStep,
  isReservedWorkflowStoreKey,
  KeyValues,
  layerKeyValues,
  EngineLink,
  layerEngineLink,
} from "./stepServices.ts";
import { isProjectPath, WorkflowAgents } from "./WorkflowAgents.ts";
import { answerProblem, settleTurn, TurnEnd, TurnWatch } from "./workflowAgent.ts";
import {
  answersPullRequestQuery,
  type Issue,
  isSettled,
  type PullRequest,
  type PullRequestAddress,
  type PullRequestPage,
  type PullRequestWatch,
  pullRequestReferenceOf,
  standingOf,
  plain,
  plainForge,
  unavailable,
  WorkflowForge,
} from "./WorkflowForge.ts";
import {
  hookId as hookIdOf,
  type StageReviewCallerAuthorization,
  WorkflowHookBusyError,
  WorkflowInputError,
  WorkflowNotRegisteredError,
  WorkflowRunNotFoundError,
  Workflows,
} from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { routineSpan, withoutRoutineSpans } from "@t3tools/shared/observability";

const SWEEP_EVERY = Duration.seconds(15);
const STOP_RETRY_EVERY = Duration.seconds(30);
const STAGE_REVIEW_RECOVERY_EVERY = Duration.seconds(5);
const STAGE_REVIEW_WAIT_SLICE_MS = 30_000;
const STAGE_REVIEW_LATE_OUTPUT_SLICE_MS = 2_000;
const STAGE_REVIEW_COLLECT_REPORT_MAX_ATTEMPTS = 2;
const STAGE_REVIEW_COLLECT_BACKOFF = Duration.seconds(2);
const STAGE_REVIEW_SEND_RETRY_EVERY = Duration.seconds(2);
const STAGE_REVIEW_SEND_MAX_RETRIES = 150;
const DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX = "discussion-stage-review-intent:";
const DISCUSSION_STAGE_REVIEW_AUTH_KEY_PREFIX = "discussion-stage-review-auth:";
const DISCUSSION_STAGE_REVIEW_STOP_KEY_PREFIX = "discussion-stage-review-stop:";
const DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX = "discussion-stage-review-autorevise:";
const DISCUSSION_STAGE_REVIEW_COLLECT_EPOCH_KEY_PREFIX = "discussion-stage-review-collect-epoch:";

const StageReviewLaunchIntent = Schema.Struct({
  runId: Schema.String,
  idempotencyKey: Schema.String,
  requestFingerprint: Schema.optionalKey(Schema.String),
  discussionExecutionId: Schema.String,
  expectedThreadId: ThreadId,
  continueThreadId: Schema.optionalKey(ThreadId),
  continueWasLinked: Schema.optionalKey(Schema.Boolean),
  initialImplStepSeq: Schema.optionalKey(Schema.Number),
  messageId: Schema.String,
  turn: Schema.Number,
  label: Schema.optionalKey(Schema.String),
  member: Schema.optionalKey(Schema.Number),
  stageReviewId: Schema.optionalKey(Schema.String),
  stageReview: Schema.optionalKey(DiscussionStageReviewRequest),
  resolveStageReviewId: Schema.optionalKey(Schema.String),
  authSessionId: Schema.optionalKey(AuthSessionId),
  authSubject: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.Literals(["worktree", "root"])),
  project: Schema.optionalKey(Schema.String),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
  modelSelection: Schema.optionalKey(ModelSelection),
  expectedWorktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedWorkspaceRoot: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
type StageReviewLaunchIntent = typeof StageReviewLaunchIntent.Type;
const StageReviewAuthorizedBinding = Schema.Struct({
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
type StageReviewAuthorizedBinding = typeof StageReviewAuthorizedBinding.Type;
const StageReviewAutoAuthRecord = Schema.Struct({
  runId: Schema.String,
  rootReviewId: Schema.String,
  autopilotId: Schema.optionalKey(Schema.String),
  discussionExecutionId: Schema.String,
  project: Schema.String,
  threadId: ThreadId,
  workspace: Schema.Literals(["worktree", "root"]),
  expectedWorktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedWorkspaceRoot: Schema.optionalKey(Schema.String),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  reauthorizedFromModelSelection: Schema.optionalKey(ModelSelection),
  reauthorizedFromRuntimeMode: Schema.optionalKey(RuntimeMode),
  reauthorizedFromInteractionMode: Schema.optionalKey(ProviderInteractionMode),
  reauthorizedHistory: Schema.optionalKey(Schema.Array(StageReviewAuthorizedBinding)),
  maxAutoRevisions: NonNegativeInt,
  authSessionId: Schema.optionalKey(AuthSessionId),
  authSubject: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  member: Schema.optionalKey(Schema.Number),
  disabledAutoStopReason: Schema.optionalKey(DiscussionStageReviewAutoStopReason),
  disabledReason: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
type StageReviewAutoAuthRecord = typeof StageReviewAutoAuthRecord.Type;
const StageReviewChainStopRecord = Schema.Struct({
  runId: Schema.String,
  rootReviewId: Schema.String,
  stoppedAt: Schema.String,
  reasonCode: DiscussionStageReviewReasonCode,
  reason: Schema.String,
});
type StageReviewChainStopRecord = typeof StageReviewChainStopRecord.Type;
const StageReviewAutoReviseIntent = Schema.Struct({
  runId: Schema.String,
  rootReviewId: Schema.String,
  parentReviewId: Schema.String,
  childReviewId: Schema.String,
  autopilotId: Schema.optionalKey(Schema.String),
  actionKind: Schema.optionalKey(DiscussionStageReviewActionKind),
  stageNumber: Schema.optionalKey(Schema.Number),
  discussionExecutionId: Schema.String,
  threadId: ThreadId,
  afterRunId: RunId,
  implementationRunId: Schema.optionalKey(RunId),
  reviewTurn: Schema.Number,
  autoRevisionIndex: Schema.Number,
  maxAutoRevisions: NonNegativeInt,
  stage: Schema.String,
  focus: Schema.optionalKey(Schema.String),
  followUps: Schema.Number,
  autoSummarize: Schema.optionalKey(Schema.Boolean),
  snapshotOid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  verdict: Schema.optionalKey(DiscussionStageVerdict),
  expectedPauseRule: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedSummaryKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  userApprovedContinuation: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: Schema.String,
  commandId: CommandId,
  messageId: MessageId,
  promptText: Schema.String,
  createdAt: Schema.String,
});
type StageReviewAutoReviseIntent = typeof StageReviewAutoReviseIntent.Type;
const AutopilotAuthRecord = Schema.Struct({
  runId: Schema.String,
  autopilotId: Schema.String,
  discussionExecutionId: Schema.String,
  project: Schema.String,
  workspaceRoot: Schema.String,
  workspace: Schema.Literals(["worktree", "root"]),
  expectedWorktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedInteractionMode: Schema.optionalKey(ProviderInteractionMode),
  implementer: DiscussionAutopilotImplementerConfig,
  resolvedModelSelection: ModelSelection,
  resolvedMember: Schema.optionalKey(Schema.Number),
  resolvedLabel: Schema.optionalKey(Schema.String),
  initialBaseRef: Schema.optionalKey(Schema.String),
  startBranch: Schema.optionalKey(Schema.String),
  deliveryCompareBase: Schema.optionalKey(Schema.String),
  deliveryCompareRef: Schema.optionalKey(Schema.String),
  authSessionId: AuthSessionId,
  authSubject: Schema.String,
  scopes: Schema.Array(AuthEnvironmentScope),
  pausedAtTurn: Schema.optionalKey(Schema.Number),
  pausedAtReviewId: Schema.optionalKey(Schema.String),
  pausedPauseRule: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pausedSummaryKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  resumedFromTurn: Schema.optionalKey(Schema.Number),
  resumedFromReviewId: Schema.optionalKey(Schema.String),
  resumedSeq: Schema.optionalKey(NonNegativeInt),
  resumedPauseRule: Schema.optionalKey(Schema.NullOr(Schema.String)),
  resumedSummaryKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ruleUpdatedAt: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
type AutopilotAuthRecord = typeof AutopilotAuthRecord.Type;
const AutopilotPendingDispatchRecord = Schema.Struct({
  dispatchId: Schema.String,
  kind: Schema.Literals(["launch_implementation", "auto_revise", "collect_report"]),
  runId: Schema.String,
  autopilotId: Schema.String,
  projectId: Schema.String,
  workspace: Schema.Literals(["worktree", "root"]),
  workspaceRoot: Schema.optionalKey(Schema.String),
  targetThreadId: Schema.optionalKey(ThreadId),
  deterministicThreadId: Schema.optionalKey(ThreadId),
  deterministicMessageId: MessageId,
  commandId: Schema.optionalKey(CommandId),
  phase: Schema.optionalKey(Schema.Literals(["pre_send", "rejected"])),
  createdAt: Schema.String,
});
type AutopilotPendingDispatchRecord = typeof AutopilotPendingDispatchRecord.Type;
const mergeAutopilotPendingDispatches = (
  existing: ReadonlyArray<AutopilotPendingDispatchRecord> | undefined,
  additions: ReadonlyArray<AutopilotPendingDispatchRecord>,
): Array<AutopilotPendingDispatchRecord> => {
  const seen = new Set<string>();
  const merged: Array<AutopilotPendingDispatchRecord> = [];
  for (const item of [...(existing ?? []), ...additions]) {
    if (seen.has(item.dispatchId)) continue;
    seen.add(item.dispatchId);
    merged.push(item);
  }
  return merged;
};
const AutopilotStopThreadRun = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
});
type AutopilotStopThreadRun = typeof AutopilotStopThreadRun.Type;
const AutopilotStopRecord = Schema.Struct({
  runId: Schema.String,
  autopilotId: Schema.String,
  stoppedAt: Schema.String,
  reason: Schema.String,
  cleanupPending: Schema.optionalKey(Schema.Boolean),
  discussionProject: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.Literals(["worktree", "root"])),
  workspaceRoot: Schema.optionalKey(Schema.String),
  activeThreadId: Schema.optionalKey(ThreadId),
  activeReviewId: Schema.optionalKey(Schema.String),
  targetReviewIds: Schema.optionalKey(Schema.Array(Schema.String)),
  targetThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  targetRunIds: Schema.optionalKey(Schema.Array(RunId)),
  targetThreadRuns: Schema.optionalKey(Schema.Array(AutopilotStopThreadRun)),
  pendingDispatches: Schema.optionalKey(Schema.Array(AutopilotPendingDispatchRecord)),
  ownedReviewTurns: Schema.optionalKey(Schema.Array(Schema.Number)),
  pendingIntentKeys: Schema.optionalKey(Schema.Array(Schema.String)),
});
type AutopilotStopRecord = typeof AutopilotStopRecord.Type;
const mergeAutopilotStopThreadRuns = (
  existing: ReadonlyArray<AutopilotStopThreadRun> | undefined,
  additions: ReadonlyArray<AutopilotStopThreadRun>,
): Array<AutopilotStopThreadRun> => {
  const seen = new Set<string>();
  const merged: Array<AutopilotStopThreadRun> = [];
  for (const item of [...(existing ?? []), ...additions]) {
    const key = `${item.threadId}\0${item.runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
};
const AutopilotPendingIntent = Schema.Struct({
  runId: Schema.String,
  autopilotId: Schema.String,
  discussionExecutionId: Schema.String,
  kind: Schema.Literals(["continue_discussion", "launch_implementation", "final_audit"]),
  idempotencyKey: Schema.String,
  sourceTurn: Schema.Number,
  parentReviewId: Schema.optionalKey(Schema.String),
  stageNumber: Schema.optionalKey(Schema.Number),
  initialImplStepSeq: Schema.optionalKey(Schema.Number),
  openPoints: Schema.optionalKey(Schema.Array(Schema.String)),
  planSummaryMarkdown: Schema.optionalKey(Schema.String),
  expectedPauseRule: Schema.optionalKey(Schema.NullOr(Schema.String)),
  verdict: Schema.optionalKey(DiscussionStageVerdict),
  createdAt: Schema.String,
});
type AutopilotPendingIntent = typeof AutopilotPendingIntent.Type;
const AutopilotResumeReceipt = Schema.Struct({
  runId: Schema.String,
  autopilotId: Schema.String,
  idempotencyKey: Schema.String,
  pausedSeq: Schema.Number,
  resumedSeq: Schema.Number,
  bindingFingerprint: Schema.optionalKey(Schema.String),
  resumedAt: Schema.String,
});
type AutopilotResumeReceipt = typeof AutopilotResumeReceipt.Type;

function canonicalAutopilotBindingOptions(
  modelSelection: ModelSelection,
): ReadonlyArray<readonly [string, string | boolean]> {
  return [...(modelSelection.options ?? [])]
    .map((option): readonly [string, string | boolean] => [option.id, option.value])
    .toSorted(([leftId], [rightId]) => (leftId < rightId ? -1 : leftId > rightId ? 1 : 0));
}

function autopilotBindingFingerprint(binding: DiscussionAutopilotBindingSnapshot): string {
  return JSON.stringify({
    threadId: binding.threadId ?? null,
    workspace: binding.workspace,
    instanceId: binding.modelSelection.instanceId,
    model: binding.modelSelection.model,
    options: canonicalAutopilotBindingOptions(binding.modelSelection),
    runtimeMode: binding.runtimeMode,
    interactionMode: binding.interactionMode,
  });
}

function autopilotBindingsEqual(
  left: DiscussionAutopilotBindingSnapshot,
  right: DiscussionAutopilotBindingSnapshot,
): boolean {
  return (
    left.threadId === right.threadId &&
    left.workspace === right.workspace &&
    left.runtimeMode === right.runtimeMode &&
    left.interactionMode === right.interactionMode &&
    modelSelectionsEqual(left.modelSelection, right.modelSelection)
  );
}

function diffAutopilotBindingFields(
  previous: DiscussionAutopilotBindingSnapshot,
  current: DiscussionAutopilotBindingSnapshot,
): Array<DiscussionAutopilotBindingChangeField> {
  const changed: Array<DiscussionAutopilotBindingChangeField> = [];
  if (previous.modelSelection.instanceId !== current.modelSelection.instanceId) {
    changed.push("instance");
  }
  if (previous.modelSelection.model !== current.modelSelection.model) {
    changed.push("model");
  }
  const previousOptionsAligned: ModelSelection = {
    instanceId: current.modelSelection.instanceId,
    model: current.modelSelection.model,
    ...(previous.modelSelection.options === undefined
      ? {}
      : { options: previous.modelSelection.options }),
  };
  if (!modelSelectionsEqual(previousOptionsAligned, current.modelSelection)) {
    changed.push("modelOptions");
  }
  if (previous.runtimeMode !== current.runtimeMode) {
    changed.push("runtimeMode");
  }
  if (previous.interactionMode !== current.interactionMode) {
    changed.push("interactionMode");
  }
  return changed;
}
const DiscussionImplAutoAuthBaseline = Schema.Struct({
  project: Schema.String,
  workspace: Schema.Literals(["worktree", "root"]),
  expectedWorktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedWorkspaceRoot: Schema.optionalKey(Schema.String),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  authSessionId: Schema.optionalKey(AuthSessionId),
  authSubject: Schema.optionalKey(Schema.String),
  member: Schema.optionalKey(Schema.Number),
  label: Schema.optionalKey(Schema.String),
});
type DiscussionImplAutoAuthBaseline = typeof DiscussionImplAutoAuthBaseline.Type;
const DiscussionImplLaunchBaseline = Schema.Struct({
  discussionExecutionId: Schema.String,
  initialImplStepSeq: Schema.Number,
  continueWasLinked: Schema.Boolean,
  requestFingerprint: Schema.optionalKey(Schema.String),
  autoAuthBaseline: Schema.optionalKey(DiscussionImplAutoAuthBaseline),
});
type DiscussionImplLaunchBaseline = typeof DiscussionImplLaunchBaseline.Type;
const decodeStoredJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));
const decodeStoredFingerprint = (raw: string): string =>
  Option.getOrElse(decodeStoredJsonString(raw), () => raw);
const decodeStageReviewLaunchIntent = Schema.decodeUnknownOption(
  Schema.fromJsonString(StageReviewLaunchIntent),
);
const decodeStageReviewAutoAuth = Schema.decodeUnknownOption(
  Schema.fromJsonString(StageReviewAutoAuthRecord),
);
const encodeStageReviewAutoAuth = Schema.encodeSync(Schema.toCodecJson(StageReviewAutoAuthRecord));
const decodeStageReviewChainStop = Schema.decodeUnknownOption(
  Schema.fromJsonString(StageReviewChainStopRecord),
);
const encodeStageReviewChainStop = Schema.encodeSync(
  Schema.toCodecJson(StageReviewChainStopRecord),
);
const decodeAutopilotPendingDispatch = Schema.decodeUnknownOption(
  Schema.fromJsonString(AutopilotPendingDispatchRecord),
);
const encodeAutopilotPendingDispatch = Schema.encodeSync(
  Schema.toCodecJson(AutopilotPendingDispatchRecord),
);
const decodeStageReviewAutoReviseIntent = Schema.decodeUnknownOption(
  Schema.fromJsonString(StageReviewAutoReviseIntent),
);
const encodeStageReviewAutoReviseIntent = Schema.encodeSync(
  Schema.toCodecJson(StageReviewAutoReviseIntent),
);
const decodeAutopilotAuth = Schema.decodeUnknownOption(Schema.fromJsonString(AutopilotAuthRecord));
const encodeAutopilotAuth = Schema.encodeSync(Schema.toCodecJson(AutopilotAuthRecord));
const decodeAutopilotStop = Schema.decodeUnknownOption(Schema.fromJsonString(AutopilotStopRecord));
const encodeAutopilotStop = Schema.encodeSync(Schema.toCodecJson(AutopilotStopRecord));
const decodeAutopilotPendingIntent = Schema.decodeUnknownOption(
  Schema.fromJsonString(AutopilotPendingIntent),
);
const encodeAutopilotPendingIntent = Schema.encodeSync(Schema.toCodecJson(AutopilotPendingIntent));
const decodeAutopilotResumeReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(AutopilotResumeReceipt),
);
const encodeAutopilotResumeReceipt = Schema.encodeSync(Schema.toCodecJson(AutopilotResumeReceipt));
const encodeAutopilotRecord = Schema.encodeSync(Schema.toCodecJson(DiscussionAutopilotRecord));
const decodeAutopilotRecord = Schema.decodeUnknownOption(DiscussionAutopilotRecord);
const decodeRoundSummary = Schema.decodeUnknownOption(DiscussionRoundSummary);
const decodeDiscussionImplLaunchBaseline = Schema.decodeUnknownOption(
  Schema.fromJsonString(DiscussionImplLaunchBaseline),
);
const encodeDiscussionImplLaunchBaseline = Schema.encodeSync(
  Schema.toCodecJson(DiscussionImplLaunchBaseline),
);
const decodeDiscussionImplUnlink = Schema.decodeUnknownOption(DiscussionImplementationUnlink);
const hasUnlinkForThreadSince = (
  steps: ReadonlyArray<WorkflowStore.StepRow>,
  threadId: ThreadId,
  sinceSeq: number,
): boolean => {
  for (const step of steps) {
    if (step.status !== "completed" || !step.result_json) continue;
    const match = /^impl-(\d+)$/.exec(step.name);
    if (!match) continue;
    const seq = Number(match[1]);
    if (!Number.isSafeInteger(seq) || seq < sinceSeq) continue;
    const decoded = decodeDiscussionImplUnlink(WorkflowStore.jsonValue(step.result_json));
    if (Option.isSome(decoded) && decoded.value.threadId === threadId) {
      return true;
    }
  }
  return false;
};
const encodeStageReviewRecord = Schema.encodeSync(Schema.toCodecJson(DiscussionStageReviewRecord));
const encodeStageReviewLaunchIntent = Schema.encodeSync(
  Schema.toCodecJson(StageReviewLaunchIntent),
);
// A remote peer may need time both to answer its probe and to start an MCP session.
const STOP_TIMEOUT = Duration.seconds(30);
const STOP_CONCURRENCY = 4;
const LOOK_EVERY = Duration.minutes(1);
const LOOK_AT_MOST = 100;
const DEFAULT_SIGNAL_TTL = Duration.days(7);
const RESUME_LOOK_EVERY = Duration.millis(25);
const RESUME_LOOKS = 80;
const WATCH_SETTLE = Duration.millis(100);
// What a watcher was last sent, as text to compare against, by run and by question.
interface Sent {
  readonly runs: Map<string, string>;
  readonly questions: Map<string, { runId: string; name: string; text: string }>;
}
const END_TRIES = 5;
// How long a cancelled run's cleanup rests after each failed try before the sweep tries again.
const END_AFTER = ["5 minutes", "20 minutes", "80 minutes", "5 hours"] as const;
// An ended run's engine journal only answers replays that will not come; the run's own rows stay.
const PRUNE_AFTER = Duration.hours(1);
const PRUNE_BATCH = 100;
// Skipped runs deleted per sweep, small enough that the writer lock is never held for long.
const SKIPPED_PRUNE_BATCH = 500;
// Delivery ids that common senders put on a request and keep when they send it again.
const DELIVERY_HEADERS = [
  "x-github-delivery",
  "x-gitea-delivery",
  "x-gitlab-event-uuid",
  "linear-delivery",
  "webhook-id",
  "idempotency-key",
];
// The relay's limit for one hook, kept here too: a hook's URL can be called without the relay.
const HOOK_RUNS_PER_MINUTE = 60;
const CANCEL_WAITS = Duration.seconds(30);
const decodeTurnWatch = Schema.decodeUnknownEffect(Schema.toCodecJson(TurnWatch));
const decodeDiscussion = Schema.decodeUnknownOption(DiscussionInput);
const decodeDiscussionImplLink = Schema.decodeUnknownOption(DiscussionImplementationLink);
const decodeStageReport = Schema.decodeUnknownOption(DiscussionStageReport);
const encodeDiscussion = Schema.encodeSync(Schema.toCodecJson(DiscussionInput));
const decodeDiscussionSignal = Schema.decodeUnknownOption(DiscussionMessage);
const decodeDiscussionMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(DiscussionMessage),
);
const encodeDiscussionMessage = Schema.encodeSync(Schema.toCodecJson(DiscussionMessage));
const nextDiscussionTurn = (steps: ReadonlyArray<WorkflowStore.StepRow>) => {
  // Turn zero comes from the run input, before the first message wait.
  let turn = 1;
  for (const step of steps) {
    if (step.kind !== "wait" || step.status !== "completed" || !step.result_json) continue;
    const match = /^message-(\d+)$/.exec(step.name);
    if (match) turn = Math.max(turn, Number(match[1]) + 1);
  }
  return turn;
};
const discussionRoster = (input: DiscussionInput, steps: ReadonlyArray<WorkflowStore.StepRow>) =>
  resolveDiscussionRoster(
    input.participants,
    steps
      .filter((step) => /^member-\d+$/.test(step.name))
      .map(({ name, status, result_json }) => ({
        name,
        status,
        result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
      })),
  );

const DEFAULT_DISCUSSION_TAIL_TURNS = 12;
const DEFAULT_DISCUSSION_PAGE_TURNS = 16;
const DISCUSSION_QUESTION_PREVIEW_MAX_CHARS = 180;
const DISCUSSION_IMPL_RECONCILE_CONCURRENCY = 8;

const isDiscussionVisibility = (value: unknown): value is DiscussionVisibility =>
  value === "single" || value === "independent" || value === "public" || value === "group";

const parseTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseTrimmedThreadId = (value: unknown): ThreadId | undefined => {
  const trimmed = parseTrimmedString(value);
  return trimmed === undefined ? undefined : ThreadId.make(trimmed);
};

const parseNumberArrayJson = (raw: string | null): ReadonlyArray<number> | undefined => {
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const result: Array<number> = [];
    for (const item of parsed) {
      if (typeof item === "number" && Number.isSafeInteger(item) && item >= 0) {
        result.push(item);
      }
    }
    return result;
  } catch {
    return undefined;
  }
};

const parseStringArrayJson = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: Array<string> = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim().length > 0) {
        result.push(item.trim());
      }
    }
    return result;
  } catch {
    return [];
  }
};

const formatDiscussionQuestionPreview = (raw: string): string => {
  const trimmed = stripLeadingConversationContextReferences(raw);
  const plain = trimmed.includes("](t3-context:")
    ? trimmed.replace(/\[([^\]]+)\]\(t3-context:[^)]+\)/g, "$1")
    : trimmed;
  const firstLine = plain.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const normalized = firstLine.replace(/\s+/g, " ").trim();
  if (normalized.length <= DISCUSSION_QUESTION_PREVIEW_MAX_CHARS) return normalized;
  const prefix = graphemePrefix(normalized, DISCUSSION_QUESTION_PREVIEW_MAX_CHARS - 1).trimEnd();
  return `${prefix}…`;
};

const resolveDiscussionViewScope = (input: {
  readonly visibility: DiscussionVisibility;
  readonly audience: ReadonlyArray<number> | undefined;
  readonly recipients: ReadonlyArray<number>;
  readonly removedMembers: ReadonlyArray<number> | undefined;
  readonly memberCount: number;
}): {
  readonly audience: ReadonlyArray<number> | null;
  readonly scope: string;
  readonly isStrictPublic: boolean;
} => {
  const explicitAudience =
    input.audience ?? (input.visibility === "single" ? input.recipients : undefined);
  const resolvedAudience = explicitAudience
    ? [...explicitAudience].sort((left, right) => left - right)
    : (() => {
        const removed = new Set(input.removedMembers);
        return Array.from({ length: input.memberCount }, (_, index) => index).filter(
          (index) => !removed.has(index),
        );
      })();
  const baseScopeIsPublic =
    input.visibility === "public" ||
    (input.visibility === "independent" && input.audience === undefined) ||
    (resolvedAudience.length === input.memberCount &&
      input.visibility !== "single" &&
      !(input.removedMembers && input.removedMembers.length > 0));
  const viewAudience =
    input.visibility === "group" ? resolvedAudience : baseScopeIsPublic ? null : resolvedAudience;
  return {
    audience: viewAudience,
    scope: viewAudience === null ? "public" : viewAudience.join(","),
    isStrictPublic: input.visibility === "public" && baseScopeIsPublic,
  };
};

const stageReviewStatusPriority = (status: string): number => {
  if (status === "armed" || status === "reviewing") return 2;
  if (status === "awaiting_confirmation") return 1;
  return 0;
};

const isActiveStageReviewStatus = (status: string): boolean =>
  status === "armed" || status === "reviewing" || status === "awaiting_confirmation";

const stepRowToDiscussionMetadata = (
  step: WorkflowStore.StepRow,
): WorkflowStore.DiscussionStepMetadataRow => {
  let parsed: unknown = null;
  if (step.status === "completed" && step.result_json !== null) {
    try {
      parsed = WorkflowStore.jsonValue(step.result_json);
    } catch {
      parsed = null;
    }
  }
  const obj =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const isMessage = step.name.startsWith("message-") && obj !== null;
  const isReply = step.name.startsWith("reply-") && step.status === "completed";
  const isSummary = step.name.startsWith("summary-") && obj !== null;
  const isAutopilot = step.name.startsWith("autopilot-") && obj !== null;
  const isReview = step.name.startsWith("review-") && obj !== null;
  const isStageReview = step.name.startsWith("stage-review-") && obj !== null;
  const reviewTarget =
    isMessage &&
    obj.reviewTarget !== null &&
    typeof obj.reviewTarget === "object" &&
    !Array.isArray(obj.reviewTarget)
      ? (obj.reviewTarget as Record<string, unknown>)
      : null;

  return {
    name: step.name,
    kind: step.kind,
    status: step.status,
    thread_id: step.thread_id,
    turn_id: step.turn_id,
    environment_id: step.environment_id,
    started_at: step.started_at,
    ended_at: step.ended_at,
    has_valid_reply: isReply && isDiscussionValidReplyText(parsed) ? 1 : 0,
    has_valid_summary: isSummary && obj.model !== undefined && obj.headline !== undefined ? 1 : 0,
    has_valid_autopilot: isAutopilot && obj.autopilotId !== undefined ? 1 : 0,
    visibility: isMessage && typeof obj.visibility === "string" ? obj.visibility : null,
    audience_json: isMessage && Array.isArray(obj.audience) ? JSON.stringify(obj.audience) : null,
    recipients_json:
      isMessage && Array.isArray(obj.recipients) ? JSON.stringify(obj.recipients) : null,
    removed_members_json:
      isMessage && Array.isArray(obj.removedMembers) ? JSON.stringify(obj.removedMembers) : null,
    members_count: isMessage && Array.isArray(obj.members) ? obj.members.length : null,
    models_count: isMessage && Array.isArray(obj.models) ? obj.models.length : null,
    automatic: isMessage && typeof obj.automatic === "boolean" ? (obj.automatic ? 1 : 0) : null,
    share_only: isMessage && typeof obj.shareOnly === "boolean" ? (obj.shareOnly ? 1 : 0) : null,
    question_prefix:
      isMessage && typeof obj.question === "string" ? obj.question.slice(0, 512) : null,
    shares_json: isMessage && Array.isArray(obj.shares) ? JSON.stringify(obj.shares) : null,
    quotes_json: isMessage && Array.isArray(obj.quotes) ? JSON.stringify(obj.quotes) : null,
    review_thread_id:
      isMessage && typeof reviewTarget?.threadId === "string"
        ? reviewTarget.threadId
        : isReview && typeof obj.threadId === "string"
          ? obj.threadId
          : null,
    stage_review_id:
      isMessage && typeof reviewTarget?.stageReviewId === "string"
        ? reviewTarget.stageReviewId
        : isStageReview && typeof obj.reviewId === "string"
          ? obj.reviewId
          : null,
    stage_review_stage:
      isMessage && typeof reviewTarget?.stage === "string"
        ? reviewTarget.stage
        : isStageReview && typeof obj.stage === "string"
          ? obj.stage
          : null,
    stage_review_status: isStageReview && typeof obj.status === "string" ? obj.status : null,
    stage_review_thread_id: isStageReview && typeof obj.threadId === "string" ? obj.threadId : null,
    stage_review_turn: isStageReview && typeof obj.reviewTurn === "number" ? obj.reviewTurn : null,
  };
};

interface ResolvedStageReviewMeta {
  firstSeq: number;
  latestSeq: number;
  stepName: string;
  readonly reviewId: string;
  threadId: string;
  status: string;
  reviewTurn: number | null;
  stage: string | null;
}

const planBoundedDiscussionFetch = (input: {
  readonly row: WorkflowStore.RunRow;
  readonly discussion: DiscussionInput & {
    readonly chat: NonNullable<DiscussionInput["chat"]>;
  };
  readonly metadataRows: ReadonlyArray<WorkflowStore.DiscussionStepMetadataRow>;
  readonly window: DiscussionHistoryWindow;
}): {
  readonly totalTurns: number;
  readonly discussionHistory: DiscussionHistoryMeta;
  readonly neededStepNames: ReadonlyArray<string>;
} => {
  const { row, discussion, metadataRows, window } = input;
  const metadataNameSet = new Set<string>();
  const messageMetaByTurn = new Map<number, WorkflowStore.DiscussionStepMetadataRow>();
  const hasMessageStepByTurn = new Set<number>();
  const replyCountByTurn = new Map<number, number>();
  const hasValidCompletedReplyByTurn = new Set<number>();
  const hasRunningReplyByTurn = new Set<number>();
  const validCompletedReplyMembersByTurn = new Map<number, Set<number>>();
  const startedPass0MembersByTurn = new Map<number, Set<number>>();
  const summaryMetaByTurn = new Map<
    number,
    {
      readonly status: WorkflowStepStatus;
      readonly hasSummary: boolean;
      readonly updatedAt: string;
    }
  >();
  const reviewThreadIdByTurn = new Map<number, ThreadId>();
  const stageReviewById = new Map<string, ResolvedStageReviewMeta>();
  const nonCompletedStageReviewNames: Array<string> = [];
  let latestCompletedAutopilot: { seq: number; name: string } | null = null;
  const nonCompletedAutopilotNames: Array<string> = [];
  const replyRowsForThreads: Array<{
    readonly turn: number;
    readonly pass: number;
    readonly member: number;
    readonly threadId: ThreadId | null;
    readonly turnId: TurnId | undefined;
    readonly environmentId: EnvironmentId | null;
    readonly status: WorkflowStepStatus;
  }> = [];

  let totalTurns = 1;

  for (const meta of metadataRows) {
    metadataNameSet.add(meta.name);
    if (meta.name.startsWith("message-")) {
      const match = /^message-(\d+)$/.exec(meta.name);
      if (!match) continue;
      const turn = Number(match[1]);
      if (!Number.isSafeInteger(turn)) continue;
      hasMessageStepByTurn.add(turn);
      if (
        meta.kind === "wait" &&
        meta.status === "completed" &&
        turn >= 1 &&
        isDiscussionVisibility(meta.visibility)
      ) {
        messageMetaByTurn.set(turn, meta);
        totalTurns = Math.max(totalTurns, turn + 1);
      }
      continue;
    }
    if (meta.name.startsWith("reply-")) {
      const match = /^reply-(\d+)-(\d+)-(\d+)$/.exec(meta.name);
      if (!match) continue;
      const turn = Number(match[1]);
      const pass = Number(match[2]);
      const member = Number(match[3]);
      if (
        !Number.isSafeInteger(turn) ||
        !Number.isSafeInteger(pass) ||
        !Number.isSafeInteger(member)
      ) {
        continue;
      }
      if (pass === 0) {
        let started = startedPass0MembersByTurn.get(turn);
        if (started === undefined) {
          started = new Set<number>();
          startedPass0MembersByTurn.set(turn, started);
        }
        started.add(member);
      }
      if (meta.status === "running") {
        hasRunningReplyByTurn.add(turn);
        replyCountByTurn.set(turn, (replyCountByTurn.get(turn) ?? 0) + 1);
      } else if (meta.status === "completed" && Number(meta.has_valid_reply) === 1) {
        hasValidCompletedReplyByTurn.add(turn);
        replyCountByTurn.set(turn, (replyCountByTurn.get(turn) ?? 0) + 1);
        let validMembers = validCompletedReplyMembersByTurn.get(turn);
        if (validMembers === undefined) {
          validMembers = new Set<number>();
          validCompletedReplyMembersByTurn.set(turn, validMembers);
        }
        validMembers.add(member);
      }
      const threadId = parseTrimmedThreadId(meta.thread_id) ?? null;
      const rawTurnId = parseTrimmedString(meta.turn_id);
      const rawEnvId = parseTrimmedString(meta.environment_id);
      replyRowsForThreads.push({
        turn,
        pass,
        member,
        threadId,
        turnId: rawTurnId === undefined ? undefined : TurnId.make(rawTurnId),
        environmentId: rawEnvId === undefined ? null : EnvironmentId.make(rawEnvId),
        status: meta.status,
      });
      continue;
    }
    if (meta.name.startsWith("summary-")) {
      const match = /^summary-(\d+)$/.exec(meta.name);
      if (!match) continue;
      const turn = Number(match[1]);
      if (!Number.isSafeInteger(turn)) continue;
      summaryMetaByTurn.set(turn, {
        status: meta.status,
        hasSummary: meta.status === "completed" && Number(meta.has_valid_summary) === 1,
        updatedAt: meta.ended_at ?? meta.started_at,
      });
      continue;
    }
    if (meta.name.startsWith("review-")) {
      const match = /^review-(\d+)$/.exec(meta.name);
      if (!match || meta.status !== "completed") continue;
      const turn = Number(match[1]);
      const reviewThreadId = parseTrimmedThreadId(meta.review_thread_id);
      if (Number.isSafeInteger(turn) && reviewThreadId !== undefined) {
        reviewThreadIdByTurn.set(turn, reviewThreadId);
      }
      continue;
    }
    if (meta.name.startsWith("stage-review-")) {
      const match = /^stage-review-(\d+)$/.exec(meta.name);
      if (!match) continue;
      if (meta.status !== "completed") {
        nonCompletedStageReviewNames.push(meta.name);
        continue;
      }
      const seq = Number(match[1]);
      const reviewId = parseTrimmedString(meta.stage_review_id);
      const reviewStatus = parseTrimmedString(meta.stage_review_status);
      const threadId = parseTrimmedString(meta.stage_review_thread_id);
      if (
        !Number.isSafeInteger(seq) ||
        reviewId === undefined ||
        reviewStatus === undefined ||
        threadId === undefined
      ) {
        continue;
      }
      const reviewTurn =
        meta.stage_review_turn !== null && Number.isSafeInteger(Number(meta.stage_review_turn))
          ? Number(meta.stage_review_turn)
          : null;
      const stage = parseTrimmedString(meta.stage_review_stage) ?? null;
      const existing = stageReviewById.get(reviewId);
      if (existing === undefined) {
        stageReviewById.set(reviewId, {
          firstSeq: seq,
          latestSeq: seq,
          stepName: meta.name,
          reviewId,
          threadId,
          status: reviewStatus,
          reviewTurn,
          stage,
        });
      } else {
        if (seq < existing.firstSeq) existing.firstSeq = seq;
        if (seq >= existing.latestSeq) {
          existing.latestSeq = seq;
          existing.stepName = meta.name;
          existing.threadId = threadId;
          existing.status = reviewStatus;
          existing.reviewTurn = reviewTurn;
          existing.stage = stage;
        }
      }
      continue;
    }
    if (meta.name.startsWith("autopilot-")) {
      const match = /^autopilot-(\d+)$/.exec(meta.name);
      if (!match) continue;
      if (meta.status !== "completed") {
        nonCompletedAutopilotNames.push(meta.name);
        continue;
      }
      const seq = Number(match[1]);
      if (
        Number.isSafeInteger(seq) &&
        Number(meta.has_valid_autopilot) === 1 &&
        (latestCompletedAutopilot === null || seq >= latestCompletedAutopilot.seq)
      ) {
        latestCompletedAutopilot = { seq, name: meta.name };
      }
    }
  }

  const resolvedStageReviews = [...stageReviewById.values()].sort(
    (left, right) => left.firstSeq - right.firstSeq,
  );
  const stageReviewsByTurn = new Map<number, Array<ResolvedStageReviewMeta>>();
  const latestStageReviewByThread = new Map<string, ResolvedStageReviewMeta>();
  const newestStageReviewByThread = new Map<string, ResolvedStageReviewMeta>();
  let activeStageReview: ResolvedStageReviewMeta | null = null;
  for (const review of resolvedStageReviews) {
    if (isActiveStageReviewStatus(review.status)) {
      if (
        activeStageReview === null ||
        stageReviewStatusPriority(review.status) >=
          stageReviewStatusPriority(activeStageReview.status)
      ) {
        activeStageReview = review;
      }
    }
    if (review.reviewTurn !== null) {
      const list = stageReviewsByTurn.get(review.reviewTurn);
      if (list) list.push(review);
      else stageReviewsByTurn.set(review.reviewTurn, [review]);
    }
    const existingForThread = latestStageReviewByThread.get(review.threadId);
    if (
      existingForThread === undefined ||
      stageReviewStatusPriority(review.status) >=
        stageReviewStatusPriority(existingForThread.status)
    ) {
      latestStageReviewByThread.set(review.threadId, review);
    }
    newestStageReviewByThread.set(review.threadId, review);
  }

  const runEnded = row.ended_at !== null;
  const turnIndex: Array<DiscussionTurnIndexEntry> = [];
  const turnScopeByTurn = new Map<
    number,
    { readonly scope: string; readonly isStrictPublic: boolean }
  >();
  const turnReferencesByTurn = new Map<number, ReadonlyArray<string>>();

  const buildTurnEntry = (params: {
    readonly turn: number;
    readonly visibility: DiscussionVisibility;
    readonly rawAudience: ReadonlyArray<number> | undefined;
    readonly recipients: ReadonlyArray<number>;
    readonly removedMembers: ReadonlyArray<number> | undefined;
    readonly memberCount: number;
    readonly automatic: boolean;
    readonly shareOnly: boolean;
    readonly questionRaw: string;
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly reviewThreadId: ThreadId | undefined;
    readonly stageReviewId: string | undefined;
    readonly stageReviewStage: string | undefined;
    readonly references: ReadonlyArray<string>;
  }) => {
    const scopeInfo = resolveDiscussionViewScope({
      visibility: params.visibility,
      audience: params.rawAudience,
      recipients: params.recipients,
      removedMembers: params.removedMembers,
      memberCount: params.memberCount,
    });
    turnScopeByTurn.set(params.turn, {
      scope: scopeInfo.scope,
      isStrictPublic: scopeInfo.isStrictPublic,
    });
    if (params.references.length > 0) {
      turnReferencesByTurn.set(params.turn, params.references);
    }
    const summaryMeta = summaryMetaByTurn.get(params.turn);
    const startedPass0 = startedPass0MembersByTurn.get(params.turn);
    const hasRunningReply = hasRunningReplyByTurn.has(params.turn);
    const hasPendingReply =
      !runEnded &&
      !params.shareOnly &&
      params.turn === totalTurns - 1 &&
      !hasMessageStepByTurn.has(params.turn + 1) &&
      params.recipients.some((member) => !(startedPass0?.has(member) ?? false));
    const isAwaitingFollowUp =
      !runEnded &&
      params.turn === totalTurns - 1 &&
      row.status === "running" &&
      !hasMessageStepByTurn.has(params.turn + 1) &&
      summaryMeta?.status !== "running";
    const isRunning =
      hasRunningReply || hasPendingReply || isAwaitingFollowUp || summaryMeta?.status === "running";
    const turnStageReviews = stageReviewsByTurn.get(params.turn);
    const matchedStageReview =
      params.stageReviewId !== undefined
        ? stageReviewById.get(params.stageReviewId)
        : turnStageReviews?.at(-1);
    const resolvedStageReviewId = params.stageReviewId ?? matchedStageReview?.reviewId;
    const resolvedStageReviewStage =
      params.stageReviewStage ?? matchedStageReview?.stage ?? undefined;
    const hasBlockedStageReview =
      turnStageReviews?.some(
        (review) =>
          review.status === "failed" ||
          review.status === "cancelled" ||
          review.status === "reviewing",
      ) ?? false;
    const independentReplyMembers =
      params.visibility === "independent"
        ? [...(validCompletedReplyMembersByTurn.get(params.turn) ?? [])].sort(
            (left, right) => left - right,
          )
        : undefined;
    const entry: DiscussionTurnIndexEntry = {
      turn: params.turn,
      visibility: params.visibility,
      ...(scopeInfo.audience !== null ? { audience: [...scopeInfo.audience] } : {}),
      scope: scopeInfo.scope,
      automatic: params.automatic,
      ...(params.shareOnly ? { shareOnly: true } : {}),
      questionPreview: formatDiscussionQuestionPreview(params.questionRaw),
      startedAt: params.startedAt,
      endedAt: params.endedAt,
      replyCount: replyCountByTurn.get(params.turn) ?? 0,
      hasSummary: summaryMeta?.hasSummary ?? false,
      ...(summaryMeta !== undefined
        ? { summaryStatus: summaryMeta.status, summaryUpdatedAt: summaryMeta.updatedAt }
        : {}),
      isRunning,
      ...(params.reviewThreadId !== undefined ? { reviewThreadId: params.reviewThreadId } : {}),
      ...(resolvedStageReviewId !== undefined ? { stageReviewId: resolvedStageReviewId } : {}),
      ...(resolvedStageReviewStage !== undefined
        ? { stageReviewStage: resolvedStageReviewStage }
        : {}),
      ...(params.reviewThreadId !== undefined
        ? {
            hasEffectiveReview:
              hasValidCompletedReplyByTurn.has(params.turn) && !hasBlockedStageReview,
          }
        : {}),
      ...(independentReplyMembers !== undefined ? { independentReplyMembers } : {}),
    };
    turnIndex.push(entry);
  };

  // Turn 0 comes from the run's discussion input.
  buildTurnEntry({
    turn: 0,
    visibility: discussion.chat.visibility,
    rawAudience: discussion.chat.audience,
    recipients: discussion.chat.recipients,
    removedMembers: undefined,
    memberCount: discussion.participants.length,
    automatic: discussion.chat.automatic,
    shareOnly: discussion.chat.shareOnly === true,
    questionRaw: discussion.question.slice(0, 512),
    startedAt: row.started_at,
    endedAt: row.started_at,
    reviewThreadId: reviewThreadIdByTurn.get(0),
    stageReviewId: undefined,
    stageReviewStage: undefined,
    references: [...(discussion.chat.shares ?? []), ...discussion.chat.quotes],
  });

  const sortedMessageTurns = [...messageMetaByTurn.keys()].sort((left, right) => left - right);
  for (const turn of sortedMessageTurns) {
    const meta = messageMetaByTurn.get(turn)!;
    if (!isDiscussionVisibility(meta.visibility)) continue;
    const recipients = parseNumberArrayJson(meta.recipients_json) ?? [];
    const rawAudience = parseNumberArrayJson(meta.audience_json);
    const removedMembers = parseNumberArrayJson(meta.removed_members_json);
    const memberCount =
      Number(meta.members_count ?? 0) ||
      Number(meta.models_count ?? 0) ||
      discussion.participants.length;
    const shares = parseStringArrayJson(meta.shares_json);
    const quotes = parseStringArrayJson(meta.quotes_json);
    buildTurnEntry({
      turn,
      visibility: meta.visibility,
      rawAudience,
      recipients,
      removedMembers,
      memberCount,
      automatic: meta.automatic === true || Number(meta.automatic) === 1,
      shareOnly: meta.share_only === true || Number(meta.share_only) === 1,
      questionRaw: meta.question_prefix ?? "",
      startedAt: meta.started_at,
      endedAt: meta.ended_at,
      reviewThreadId: parseTrimmedThreadId(meta.review_thread_id) ?? reviewThreadIdByTurn.get(turn),
      stageReviewId: parseTrimmedString(meta.stage_review_id),
      stageReviewStage: parseTrimmedString(meta.stage_review_stage),
      references: [...shares, ...quotes],
    });
  }

  // Compute latest thread + latest overall status per (member, scope), latest completed
  // strict-public reply per member, and optional bounded `memberMemoryThroughTurn` map.
  interface ReplyThreadCandidate {
    readonly member: number;
    readonly scope: string;
    readonly threadId: ThreadId | null;
    readonly turnId: TurnId | undefined;
    readonly environmentId: EnvironmentId | null;
    readonly turn: number;
    readonly pass: number;
    readonly status: WorkflowStepStatus;
  }
  const isNewerOrSameReply = (next: ReplyThreadCandidate, prev: ReplyThreadCandidate): boolean =>
    next.turn > prev.turn || (next.turn === prev.turn && next.pass >= prev.pass);
  const isStrictlyNewerReply = (next: ReplyThreadCandidate, prev: ReplyThreadCandidate): boolean =>
    next.turn > prev.turn || (next.turn === prev.turn && next.pass > prev.pass);

  const latestThreadedByMemberScope = new Map<string, ReplyThreadCandidate>();
  const latestOverallByMemberScope = new Map<string, ReplyThreadCandidate>();
  const latestCompletedPublicByMember = new Map<number, ReplyThreadCandidate>();
  const memoryThroughTurn = window.memberMemoryThroughTurn;
  const latestMemoryPublicByMember =
    memoryThroughTurn !== undefined ? new Map<number, ReplyThreadCandidate>() : null;

  for (const reply of replyRowsForThreads) {
    const turnScope = turnScopeByTurn.get(reply.turn);
    if (turnScope === undefined) continue;
    const candidate: ReplyThreadCandidate = {
      member: reply.member,
      scope: turnScope.scope,
      threadId: reply.threadId,
      turnId: reply.turnId,
      environmentId: reply.environmentId,
      turn: reply.turn,
      pass: reply.pass,
      status: reply.status,
    };
    const scopeKey = `${reply.member}\0${turnScope.scope}`;
    const prevOverall = latestOverallByMemberScope.get(scopeKey);
    if (prevOverall === undefined || isNewerOrSameReply(candidate, prevOverall)) {
      latestOverallByMemberScope.set(scopeKey, candidate);
    }
    if (candidate.threadId !== null) {
      const prevThreaded = latestThreadedByMemberScope.get(scopeKey);
      if (prevThreaded === undefined || isNewerOrSameReply(candidate, prevThreaded)) {
        latestThreadedByMemberScope.set(scopeKey, candidate);
      }
      if (turnScope.isStrictPublic && reply.status === "completed") {
        const prevPublic = latestCompletedPublicByMember.get(reply.member);
        if (prevPublic === undefined || isNewerOrSameReply(candidate, prevPublic)) {
          latestCompletedPublicByMember.set(reply.member, candidate);
        }
        if (
          latestMemoryPublicByMember !== null &&
          memoryThroughTurn !== undefined &&
          reply.turn <= memoryThroughTurn
        ) {
          const prevMem = latestMemoryPublicByMember.get(reply.member);
          if (prevMem === undefined || isNewerOrSameReply(candidate, prevMem)) {
            latestMemoryPublicByMember.set(reply.member, candidate);
          }
        }
      }
    }
  }

  const memberLatestThreads: Array<DiscussionMemberLatestThread> = [];
  const emittedCompletedPublicMembers = new Set<number>();
  for (const [scopeKey, overall] of latestOverallByMemberScope) {
    const threaded = latestThreadedByMemberScope.get(scopeKey);
    if (threaded !== undefined) {
      const completedPublic =
        threaded.scope === "public"
          ? latestCompletedPublicByMember.get(threaded.member)
          : undefined;
      const isSameAsCompletedPublic =
        completedPublic !== undefined &&
        completedPublic.turn === threaded.turn &&
        completedPublic.pass === threaded.pass &&
        completedPublic.threadId === threaded.threadId;
      if (isSameAsCompletedPublic) {
        emittedCompletedPublicMembers.add(threaded.member);
      }
      const hasNewerThreadlessStatus = isStrictlyNewerReply(overall, threaded);
      memberLatestThreads.push({
        member: threaded.member,
        scope: threaded.scope,
        threadId: threaded.threadId,
        ...(threaded.turnId !== undefined ? { turnId: threaded.turnId } : {}),
        environmentId: threaded.environmentId,
        turn: threaded.turn,
        pass: threaded.pass,
        status: threaded.status,
        ...(hasNewerThreadlessStatus
          ? {
              latestStatus: overall.status,
              latestStatusTurn: overall.turn,
              latestStatusPass: overall.pass,
            }
          : {}),
        ...(isSameAsCompletedPublic ? { completedPublic: true } : {}),
      });
    } else {
      memberLatestThreads.push({
        member: overall.member,
        scope: overall.scope,
        threadId: null,
        environmentId: overall.environmentId,
        turn: overall.turn,
        pass: overall.pass,
        status: overall.status,
        latestStatus: overall.status,
        latestStatusTurn: overall.turn,
        latestStatusPass: overall.pass,
      });
    }
  }
  for (const [member, candidate] of latestCompletedPublicByMember) {
    if (emittedCompletedPublicMembers.has(member)) continue;
    memberLatestThreads.push({
      member: candidate.member,
      scope: "public",
      threadId: candidate.threadId,
      ...(candidate.turnId !== undefined ? { turnId: candidate.turnId } : {}),
      environmentId: candidate.environmentId,
      turn: candidate.turn,
      pass: candidate.pass,
      status: candidate.status,
      completedPublic: true,
    });
  }
  memberLatestThreads.sort((left, right) => {
    if (left.member !== right.member) return left.member - right.member;
    if (left.scope !== right.scope) return left.scope < right.scope ? -1 : 1;
    if (left.turn !== right.turn) return left.turn - right.turn;
    if ((left.pass ?? 0) !== (right.pass ?? 0)) return (left.pass ?? 0) - (right.pass ?? 0);
    return (left.completedPublic === true ? 1 : 0) - (right.completedPublic === true ? 1 : 0);
  });

  const memberMemoryThreads: Array<DiscussionMemberLatestThread> | undefined =
    latestMemoryPublicByMember === null
      ? undefined
      : [...latestMemoryPublicByMember.values()]
          .sort((left, right) => left.member - right.member)
          .map((candidate) => ({
            member: candidate.member,
            scope: "public",
            threadId: candidate.threadId,
            ...(candidate.turnId !== undefined ? { turnId: candidate.turnId } : {}),
            environmentId: candidate.environmentId,
            turn: candidate.turn,
            pass: candidate.pass,
            status: candidate.status,
            completedPublic: true,
          }));

  const independentMemberSet =
    window.includeIndependentForMembers && window.includeIndependentForMembers.length > 0
      ? new Set(window.includeIndependentForMembers)
      : null;
  const matchesWindowScope = (entry: DiscussionTurnIndexEntry): boolean => {
    if (window.scope === undefined) return true;
    if (entry.scope === window.scope) return true;
    if (
      window.scope === "public" &&
      independentMemberSet !== null &&
      entry.visibility === "independent" &&
      entry.independentReplyMembers?.some((member) => independentMemberSet.has(member))
    ) {
      return true;
    }
    return false;
  };

  const eligibleTurns = turnIndex.filter(matchesWindowScope).map((entry) => entry.turn);

  let selectedTurns: Array<number>;
  if (window.throughTurn !== undefined) {
    const upperExclusive = window.beforeTurn ?? totalTurns;
    selectedTurns = eligibleTurns.filter(
      (turn) => turn >= window.throughTurn! && turn < upperExclusive,
    );
  } else if (window.beforeTurn !== undefined) {
    const limit = window.limitTurns ?? window.tailTurns ?? DEFAULT_DISCUSSION_PAGE_TURNS;
    const older = eligibleTurns.filter((turn) => turn < window.beforeTurn!);
    selectedTurns = older.slice(-limit);
  } else {
    const limit = window.tailTurns ?? window.limitTurns ?? DEFAULT_DISCUSSION_TAIL_TURNS;
    selectedTurns = eligibleTurns.slice(-limit);
  }

  const loadedTurns = [...new Set(selectedTurns)].sort((left, right) => left - right);
  const oldestLoadedTurn = loadedTurns[0] ?? null;
  const hasMoreEarlier =
    oldestLoadedTurn !== null && eligibleTurns.length > 0 && eligibleTurns[0]! < oldestLoadedTurn;

  // Steps fetched in full include loadedTurns plus active/running turns and active stageReview
  // reviewTurn on tail fetches without punching middle gaps into loadedTurns.
  const fullStepTurns = new Set<number>(loadedTurns);
  const isTailFetch = window.beforeTurn === undefined && window.throughTurn === undefined;
  if (isTailFetch) {
    for (const entry of turnIndex) {
      if (!entry.isRunning) continue;
      if (matchesWindowScope(entry)) {
        fullStepTurns.add(entry.turn);
      }
    }
    if (window.scope === undefined) {
      if (
        activeStageReview?.reviewTurn !== null &&
        activeStageReview?.reviewTurn !== undefined &&
        activeStageReview.reviewTurn >= 0 &&
        activeStageReview.reviewTurn < totalTurns
      ) {
        fullStepTurns.add(activeStageReview.reviewTurn);
      }
      for (const review of resolvedStageReviews) {
        if (
          review.status === "reviewing" &&
          review.reviewTurn !== null &&
          review.reviewTurn >= 0 &&
          review.reviewTurn < totalTurns
        ) {
          fullStepTurns.add(review.reviewTurn);
        }
      }
    }
  }

  const keptStageReviewIds = new Set<string>();
  for (const review of resolvedStageReviews) {
    if (isActiveStageReviewStatus(review.status)) {
      keptStageReviewIds.add(review.reviewId);
    }
    if (review.reviewTurn !== null && fullStepTurns.has(review.reviewTurn)) {
      keptStageReviewIds.add(review.reviewId);
    }
  }
  for (const review of latestStageReviewByThread.values()) {
    keptStageReviewIds.add(review.reviewId);
  }
  for (const review of newestStageReviewByThread.values()) {
    keptStageReviewIds.add(review.reviewId);
  }
  const globallyLatestStageReview = resolvedStageReviews.at(-1);
  if (globallyLatestStageReview !== undefined) {
    keptStageReviewIds.add(globallyLatestStageReview.reviewId);
  }

  const neededStepNames = new Set<string>();
  if (latestCompletedAutopilot !== null) {
    neededStepNames.add(latestCompletedAutopilot.name);
  }
  for (const name of nonCompletedAutopilotNames) {
    neededStepNames.add(name);
  }
  const keptStageReviews = resolvedStageReviews.filter((review) =>
    keptStageReviewIds.has(review.reviewId),
  );
  // Preserve `firstSeq` ordering if an older kept review was updated at a higher `seq` than a newer kept review.
  let minLaterLatestSeq = Number.POSITIVE_INFINITY;
  for (let index = keptStageReviews.length - 1; index >= 0; index -= 1) {
    const review = keptStageReviews[index]!;
    neededStepNames.add(review.stepName);
    if (review.latestSeq > minLaterLatestSeq && review.firstSeq < review.latestSeq) {
      neededStepNames.add(discussionStageReviewStep(review.firstSeq));
    }
    if (review.latestSeq < minLaterLatestSeq) {
      minLaterLatestSeq = review.latestSeq;
    }
  }
  for (const name of nonCompletedStageReviewNames) {
    neededStepNames.add(name);
  }

  for (const meta of metadataRows) {
    if (meta.name.startsWith("autopilot-") || meta.name.startsWith("stage-review-")) {
      continue;
    }
    if (meta.name.startsWith("message-")) {
      const match = /^message-(\d+)$/.exec(meta.name);
      if (match) {
        const turn = Number(match[1]);
        if (meta.status === "running" || (Number.isSafeInteger(turn) && fullStepTurns.has(turn))) {
          neededStepNames.add(meta.name);
        }
        continue;
      }
    }
    if (meta.name.startsWith("reply-")) {
      const match = /^reply-(\d+)-\d+-\d+$/.exec(meta.name);
      if (match) {
        const turn = Number(match[1]);
        if (Number.isSafeInteger(turn) && fullStepTurns.has(turn)) {
          neededStepNames.add(meta.name);
        }
        continue;
      }
    }
    if (meta.name.startsWith("summary-")) {
      const match = /^summary-(\d+)$/.exec(meta.name);
      if (match) {
        const turn = Number(match[1]);
        if (Number.isSafeInteger(turn) && fullStepTurns.has(turn)) {
          neededStepNames.add(meta.name);
        }
        continue;
      }
    }
    if (meta.name.startsWith("delivery-")) {
      const match = /^delivery-(\d+)$/.exec(meta.name);
      if (match) {
        const turn = Number(match[1]);
        if (Number.isSafeInteger(turn) && fullStepTurns.has(turn)) {
          neededStepNames.add(meta.name);
        }
        continue;
      }
    }
    if (meta.name.startsWith("refs-")) {
      const match = /^refs-(\d+)$/.exec(meta.name);
      if (match) {
        const turn = Number(match[1]);
        if (Number.isSafeInteger(turn) && fullStepTurns.has(turn)) {
          neededStepNames.add(meta.name);
        }
        continue;
      }
    }
    // Always include small global control steps (member-*, summary-model-*, impl-*, review-*, end).
    neededStepNames.add(meta.name);
  }

  // Fetch cross-turn shares/quotes step rows referenced by loaded turns without adding their turns to loadedTurns.
  for (const turn of loadedTurns) {
    const refs = turnReferencesByTurn.get(turn);
    if (!refs) continue;
    for (const refName of refs) {
      if (metadataNameSet.has(refName)) {
        neededStepNames.add(refName);
      }
    }
  }

  // Keep the latest superseding review message per kept stage review so client
  // `isDiscussionStageReviewSuperseded` stays accurate when that review message predates the window.
  for (const review of keptStageReviews) {
    let latestSuperseding: { readonly turn: number; readonly endedAtMs: number } | null = null;
    for (const [turn, meta] of messageMetaByTurn) {
      if (parseTrimmedString(meta.review_thread_id) !== review.threadId) continue;
      if (parseTrimmedString(meta.stage_review_id) === review.reviewId) continue;
      const endedAtMs = meta.ended_at ? Date.parse(meta.ended_at) : Number.NaN;
      const sortMs = Number.isFinite(endedAtMs) ? endedAtMs : -Infinity;
      if (
        latestSuperseding === null ||
        sortMs > latestSuperseding.endedAtMs ||
        (sortMs === latestSuperseding.endedAtMs && turn > latestSuperseding.turn)
      ) {
        latestSuperseding = { turn, endedAtMs: sortMs };
      }
    }
    if (latestSuperseding !== null) {
      neededStepNames.add(discussionMessageStep(latestSuperseding.turn));
    }
  }

  return {
    totalTurns,
    discussionHistory: {
      totalTurns,
      loadedTurns,
      oldestLoadedTurn,
      hasMoreEarlier,
      turnIndex,
      memberLatestThreads,
      ...(memberMemoryThreads !== undefined ? { memberMemoryThreads } : {}),
    },
    neededStepNames: [...neededStepNames],
  };
};
const encodeTurnEnd = Schema.encodeEffect(Schema.toCodecJson(TurnEnd));
// Times of day are the server's own, as they are for scheduled tasks.
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

const make = Effect.fn("WorkflowEngine.make")(function* (
  registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>,
) {
  const store = yield* WorkflowStore.WorkflowStore;
  const keyValues = yield* KeyValues;
  const link = yield* EngineLink;
  const forge = plainForge(
    Option.getOrElse(yield* Effect.serviceOption(WorkflowForge), () => unavailable),
  );
  const messages = yield* Effect.serviceOption(MessageStorage.MessageStorage);
  const sharding = yield* Effect.serviceOption(Sharding.Sharding);
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const threadLaunch = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  const threadManagement = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const checkpointStore = yield* Effect.serviceOption(CheckpointStore.CheckpointStore);
  const gitVcsDriver = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const taskFolders = yield* Effect.serviceOption(TaskFolders.TaskFolders);
  const serverConfig = yield* Effect.serviceOption(ServerConfig);
  const authSessions = yield* Effect.serviceOption(AuthSessions.AuthSessionRepository);
  const managedPolicy = yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy);
  const worktreeRestore = yield* Effect.serviceOption(ThreadWorktreeRestore);
  const provideDiscussionImplServices = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Option.isSome(threadLaunch)
        ? Effect.provideService(ThreadLaunch.ThreadLaunchService, threadLaunch.value)
        : (self) => self,
      Option.isSome(threadManagement)
        ? Effect.provideService(ThreadManagement.ThreadManagementService, threadManagement.value)
        : (self) => self,
      Option.isSome(projectService)
        ? Effect.provideService(ProjectService.ProjectService, projectService.value)
        : (self) => self,
      Option.isSome(fileSystem)
        ? Effect.provideService(FileSystem.FileSystem, fileSystem.value)
        : (self) => self,
      Option.isSome(path) ? Effect.provideService(Path.Path, path.value) : (self) => self,
      Option.isSome(serverEnvironment)
        ? Effect.provideService(ServerEnvironment.ServerEnvironment, serverEnvironment.value)
        : (self) => self,
      Option.isSome(checkpointStore)
        ? Effect.provideService(CheckpointStore.CheckpointStore, checkpointStore.value)
        : (self) => self,
      Option.isSome(gitVcsDriver)
        ? Effect.provideService(GitVcsDriver.GitVcsDriver, gitVcsDriver.value)
        : (self) => self,
      Option.isSome(taskFolders)
        ? Effect.provideService(TaskFolders.TaskFolders, taskFolders.value)
        : (self) => self,
      Option.isSome(serverConfig)
        ? Effect.provideService(ServerConfig, serverConfig.value)
        : (self) => self,
      Option.isSome(worktreeRestore)
        ? Effect.provideService(ThreadWorktreeRestore, worktreeRestore.value)
        : (self) => self,
      Effect.provideService(SqlClient.SafeIntegers, false),
    );
  const scope = yield* Scope.Scope;
  const discussionUpdates = yield* KeyedLock.make<string>();
  const discussionImplLaunches = yield* KeyedLock.make<string>();
  const stageReviewArmLocks = yield* KeyedLock.make<string>();
  const autopilotRootLocks = yield* KeyedLock.make<string>();
  const stageReviewWatchers = new Map<string, Fiber.Fiber<void>>();
  const autopilotWatchers = new Map<string, Fiber.Fiber<void>>();
  const autopilotPlanSummaryAttempted = new Set<string>();
  const inFlightAutopilotDispatches = new Map<string, number>();
  const autopilotDispatchKey = (runId: string, autopilotId: string) => `${runId}:${autopilotId}`;
  const stageReviewCohortCache = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly value: {
        readonly ok: true;
        readonly thread: OrchestrationV2ThreadShell;
        readonly cohortRuns: ReadonlyArray<OrchestrationV2Run>;
        readonly activeCohortRuns: ReadonlyArray<OrchestrationV2Run>;
        readonly latestCohortRun: OrchestrationV2Run | undefined;
        readonly decodedReport: DiscussionStageReport | undefined;
        readonly hasLiveCohortWork: boolean;
        readonly hasPendingUserRequest: boolean;
        readonly collectAttemptsDispatched: number;
      };
    }
  >();
  const STAGE_REVIEW_COHORT_CACHE_MAX = 200;
  const clearAutopilotPlanSummaryAttempts = (runId: string, autopilotId?: string) => {
    const prefix = autopilotId === undefined ? `${runId}:` : `${runId}:${autopilotId}:`;
    for (const key of autopilotPlanSummaryAttempted) {
      if (key.startsWith(prefix)) {
        autopilotPlanSummaryAttempted.delete(key);
      }
    }
  };
  const normalizeWorkspaceRootLockKey = (workspaceRoot: string) => {
    const normalized = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const activeLaunchIntents = new Set<string>();
  const agents = yield* WorkflowAgents;
  const stopTurn = plain(agents.interrupt);
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const context = yield* Effect.context<WorkflowEngine.WorkflowEngine>();
  const runner = yield* WorkflowEngine.WorkflowEngine;
  // The engine keeps 64-bit ids, which this SQLite client only reads when asked for BigInts.
  // Callers keep their own span annotations, so a user's start or cancel is not marked routine.
  const withEngine = <A, E>(effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>) =>
    Effect.flatMap(References.TracerSpanAnnotations, (annotations) =>
      effect.pipe(
        Effect.provideService(References.TracerSpanAnnotations, annotations),
        Effect.provideContext(context),
        Effect.provideService(SqlClient.SafeIntegers, true),
      ),
    );
  const byTag = new Map(registered.map(([, engine]) => [engine._tag, engine] as const));
  const definitionByTag = new Map(
    registered.map(([definition]) => [engineTag(definition), definition] as const),
  );
  // Only versions with an `onEnd` have anything to clean up once cancelled.
  const endTags = [...definitionByTag]
    .filter(([, definition]) => definition.onEnd !== undefined)
    .map(([tag]) => tag);
  const latest = (name: string) =>
    registered
      .filter(([definition]) => definition.name === name)
      .toSorted(([left], [right]) => right.version - left.version)[0];

  /** When the sweep resumes a paused run; undefined once it has used up its tries. */
  const resumesAt = (row: WorkflowStore.RunSummaryRow) => {
    if (row.status !== "paused" || Number(row.held) === 1) return undefined;
    const rest = definitionByTag.get(row.engine_tag)?.resumeAfter[Number(row.pauses) - 1];
    if (rest === undefined) return undefined;
    const due = DateTime.addDuration(DateTime.makeUnsafe(row.updated_at), rest);
    return Number.isNaN(DateTime.toDateUtc(due).getTime()) ? undefined : due;
  };
  const toRun = (row: WorkflowStore.RunSummaryRow): WorkflowStore.WorkflowRun => {
    const resumes = resumesAt(row);
    return toRunAt(row, resumes === undefined ? null : DateTime.formatIso(resumes));
  };
  const toRunAt = (
    row: WorkflowStore.RunSummaryRow,
    resumes: string | null,
  ): WorkflowStore.WorkflowRun => ({
    runId: row.run_id,
    workflow: row.workflow,
    version: Number(row.version),
    title: row.title,
    status: row.status,
    detail: row.detail,
    result: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
    pauses: Number(row.pauses),
    retired: row.ended_at === null && !byTag.has(row.engine_tag),
    resumesAt: resumes,
    parentRunId: row.parent_run_id,
    parentStep: row.parent_wait,
    // Left out of a run with none: most have none, and every run is in each whole list sent.
    ...(row.tags_json === "[]"
      ? {}
      : { tags: WorkflowStore.jsonValue(row.tags_json) as ReadonlyArray<string> }),
    ...(row.subject_json === null ? {} : { subject: WorkflowStore.subjectOf(row.subject_json) }),
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  });
  const requireRun = Effect.fn("WorkflowEngine.requireRun")(function* (runId: string) {
    const row = yield* store.run(runId);
    if (row === undefined) return yield* new WorkflowRunNotFoundError({ runId });
    return row;
  });
  const send = (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) =>
    withEngine(
      DurableDeferred.succeed(wakeOf(wait.name), {
        token: wait.token as DurableDeferred.Token,
        value,
      }),
    );
  // Runs being resumed now: ref-counted so overlapping resumes and pool handoffs
  // keep the sweep from taking a resuming run for paused.
  const resuming = new Map<string, number>();
  const holdResuming = (runId: string) => {
    resuming.set(runId, (resuming.get(runId) ?? 0) + 1);
  };
  const releaseResuming = (runId: string) => {
    const remaining = (resuming.get(runId) ?? 0) - 1;
    if (remaining <= 0) resuming.delete(runId);
    else resuming.set(runId, remaining);
  };
  // The engine would replay a paused run for the wake and run its failed step again unasked. The
  // claim keeps the value, and the resume sends it.
  const wake = Effect.fnUntraced(function* (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) {
    if (resuming.has(wait.run_id) || (yield* store.run(wait.run_id))?.status === "paused") return;
    // Resumed, but held back until it has its places again: the resume sends the wake.
    if (yield* store.placesReturning(wait.run_id)) return;
    yield* send(wait, value);
  });

  const wakeClaimed = Effect.fnUntraced(function* (runId: string) {
    for (const wait of yield* store.waitsClaimed(runId)) {
      yield* wake(wait, WorkflowStore.jsonValue(wait.woke_json ?? "null") as typeof Woke.Type);
    }
  });

  // Agent turns being watched now, by run and wait. The fibers live in the engine's scope, so a
  // reload stops them at once and the next engine picks the turns up from their open waits.
  const watchingTurns = new Set<string>();
  const turnTasks = new Map<string, Map<Fiber.Fiber<void>, number | undefined>>();
  const trackTurnTask = (runId: string, fiber: Fiber.Fiber<void>, manualSummaryTurn?: number) => {
    const tasks = turnTasks.get(runId) ?? new Map<Fiber.Fiber<void>, number | undefined>();
    turnTasks.set(runId, tasks);
    tasks.set(fiber, manualSummaryTurn);
    fiber.addObserver(() => {
      tasks.delete(fiber);
      if (tasks.size === 0) turnTasks.delete(runId);
    });
  };
  const seeTurn = Effect.fn("WorkflowEngine.seeTurn")(function* (wait: WorkflowStore.WaitRow) {
    const id = `${wait.run_id}/${wait.name}`;
    // Taken before the first yield: the wait's own step and the sweep can both ask at once.
    if (watchingTurns.has(id)) return;
    watchingTurns.add(id);
    const watch = yield* decodeTurnWatch(WorkflowStore.jsonValue(wait.watch_json ?? "null")).pipe(
      Effect.option,
    );
    if (Option.isNone(watch)) {
      watchingTurns.delete(id);
      return;
    }
    const fiber = yield* settleTurn(watch.value).pipe(
      Effect.flatMap((settled) =>
        settled === undefined
          ? Effect.void
          : encodeTurnEnd(settled).pipe(
              Effect.catch((error) => encodeTurnEnd({ lost: text(error) })),
              Effect.flatMap(
                Effect.fnUntraced(function* (end) {
                  const woke = { expired: false, value: end as Schema.Json };
                  if (yield* store.waitSignalled(wait.run_id, wait.name, woke))
                    yield* wake(wait, woke);
                }),
              ),
            ),
      ),
      Effect.provideService(WorkflowAgents, agents),
      Effect.provideContext(stepReferences(store, wait.run_id, watch.value.agent.step)),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("A workflow could not see an agent's turn through", cause).pipe(
              Effect.annotateLogs({ wait: id }),
            ),
      ),
      Effect.ensuring(Effect.sync(() => watchingTurns.delete(id))),
      Effect.forkIn(scope),
    );
    trackTurnTask(wait.run_id, fiber);
  });
  const watchTurn = Effect.fn("WorkflowEngine.watchTurn")(function* (runId: string, name: string) {
    const wait = yield* store.waitAt({ runId, wait: name });
    if (wait !== undefined) yield* seeTurn(wait);
  });

  // The cluster caches interrupts by execution ID beyond journal deletion. Each
  // reopen needs a new execution, while clients and step keys keep the original ID.
  const executionOf = (row: Pick<WorkflowStore.RunRow, "run_id" | "engine_tag">) =>
    definitionByTag.get(row.engine_tag)?.name === DISCUSSION_WORKFLOW
      ? store.discussionExecutionId(row.run_id)
      : Effect.succeed(row.run_id);
  const executionOptions = (row: WorkflowStore.RunRow, executionId: string) => ({
    executionId,
    payload: {
      idempotencyKey: row.idempotency_key,
      input: WorkflowStore.jsonValue(row.input_json!),
      ...(executionId === row.run_id ? {} : { discussionRunId: row.run_id }),
    },
  });
  const dispatch = Effect.fn("WorkflowEngine.dispatch")(function* (row: WorkflowStore.RunRow) {
    const engine = byTag.get(row.engine_tag);
    if (engine === undefined || row.input_json === null) return;
    const executionId = yield* executionOf(row);
    if (executionId === row.run_id) {
      yield* withEngine(
        engine.execute(executionOptions(row, executionId).payload, { discard: true }),
      );
    } else {
      yield* withEngine(
        runner.execute(engine, { ...executionOptions(row, executionId), discard: true }),
      ).pipe(Effect.orDie);
    }
  });
  const dispatched = new Set<string>();
  const handingOver = new Map<string, Deferred.Deferred<void>>();
  // A cancel's interrupt finds nothing the engine has not got yet, so a cancel waits for a
  // hand-off in flight, and a run being cancelled or ended since its row was read is not handed
  // over. Checked and marked with no yield between, as `cancelRun` marks and checks.
  const handOver = Effect.fn("WorkflowEngine.handOver")(function* <E, R>(
    runId: string,
    execute: Effect.Effect<unknown, E, R>,
  ) {
    return yield* Effect.uninterruptibleMask((restore) => {
      if (cancelling.has(runId) || handingOver.has(runId)) return Effect.succeed(false);
      const handedOver = Deferred.makeUnsafe<void>();
      handingOver.set(runId, handedOver);
      return restore(
        Effect.gen(function* () {
          const now = yield* store.run(runId);
          if (now === undefined || now.ended_at !== null) return false;
          yield* execute;
          return true;
        }),
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            handingOver.delete(runId);
            return Deferred.succeed(handedOver, undefined);
          }),
        ),
      );
    });
  });

  // Acknowledging a send releases temporary uploads on the client. Claim them before
  // journaling either the initial input or a subsequent signal, never in an async agent step.
  const retainMaterials = Effect.fn("Workflows.retainMaterials")(function* (
    key: string,
    materials: DiscussionMaterials,
    committed: Effect.Effect<boolean>,
  ) {
    if (!agents.retainMaterials)
      return yield* new WorkflowInputError({ problem: "Discussion uploads are not available." });
    const claim = yield* Effect.acquireRelease(
      agents
        .retainMaterials(key, materials)
        .pipe(Effect.mapError((error) => new WorkflowInputError({ problem: error.reason }))),
      ({ release }) => Effect.flatMap(committed, (kept) => (kept ? Effect.void : release)),
    );
    return claim.materials;
  });
  const start: Workflows["Service"]["start"] = Effect.fn("Workflows.start")(function* (
    name,
    input,
    options,
  ) {
    // A parent written against one version of a child must not get another one's payload.
    const found =
      options.version === undefined
        ? latest(name)
        : registered.find(
            ([candidate]) => candidate.name === name && candidate.version === options.version,
          );
    if (found === undefined) {
      return yield* new WorkflowNotRegisteredError({
        workflow: name,
        ...(options.version === undefined ? {} : { version: options.version }),
      });
    }
    const [definition, engine] = found;
    // A key is one run of the workflow: the engine's own id also counts the version, so a
    // start after a new version would otherwise begin the same work again.
    const other = Effect.fnUntraced(function* (earlier: WorkflowStore.RunRow) {
      if (
        options.parent !== undefined &&
        (earlier.parent_run_id !== options.parent.runId ||
          earlier.parent_wait !== options.parent.wait)
      ) {
        return yield* new WorkflowInputError({
          problem: `Run ${earlier.run_id} of ${name} was started by something else under this key, so it cannot be invoked. Give the invoke a key of its own.`,
        });
      }
      if (earlier.ended_at === null) yield* handOver(earlier.run_id, dispatch(earlier));
      return { runId: earlier.run_id };
    });
    const earlier = yield* store.runByKey(name, options.idempotencyKey);
    // An ended run's journal may be pruned, so executing it again would start the work over.
    if (
      earlier !== undefined &&
      (earlier.engine_tag !== engineTag(definition) || earlier.ended_at !== null)
    ) {
      return yield* other(earlier);
    }
    // A pruned run has no row to answer with, and its work must not start again. A live row
    // another start just wrote is not a receipt: it goes on to the holder check below.
    if (earlier === undefined && (yield* store.runPruned(name, options.idempotencyKey))) {
      return yield* new WorkflowInputError({
        problem: `The run of ${name} under this key was skipped and has since been deleted, so it is not started again. Give the start a key of its own.`,
      });
    }
    const payloadCodec = Schema.toCodecJson(definition.payload);
    const encode = Schema.encodeUnknownEffect(payloadCodec);
    const encoded = yield* encode(input).pipe(
      Effect.mapError(
        (error) =>
          new WorkflowInputError({
            problem: `The payload does not fit workflow ${name}: ${text(error)}`,
          }),
      ),
    );
    const payload = { idempotencyKey: options.idempotencyKey, input: encoded as Schema.Json };
    if (name === DISCUSSION_WORKFLOW) {
      const decoded = decodeDiscussion(encoded);
      if (Option.isSome(decoded) && decoded.value.mode === "chat" && decoded.value.chat) {
        if (earlier) return yield* other(earlier);
        const { chat, question, participants } = decoded.value;
        const problem = discussionMessageProblem(
          { ...chat, question, models: participants },
          participants.length,
          () => false,
        );
        if (problem) return yield* new WorkflowInputError({ problem });
        yield* validateDiscussionConversationReferences({
          materials: chat.materials,
          store,
        }).pipe(provideDiscussionImplServices);
        if (chat.materials?.attachments.length) {
          const materials = yield* retainMaterials(
            options.idempotencyKey,
            chat.materials,
            Effect.map(
              store.runByKey(name, options.idempotencyKey),
              (row) => row?.input_json === WorkflowStore.jsonText(payload.input),
            ),
          );
          payload.input = encodeDiscussion({ ...decoded.value, chat: { ...chat, materials } });
        }
      }
    }
    // The row is written first, with who waits for it: the run's own first step writes the same
    // row without that, and whichever write lands first is the one that stays.
    const runId = yield* engine.executionId(payload);
    yield* store.runStarted({
      runId,
      workflow: definition.name,
      version: definition.version,
      engineTag: engineTag(definition),
      idempotencyKey: options.idempotencyKey,
      input: payload.input,
      parent: options.parent,
    });
    // The key is unique, so the row holding it is the run, even one another version started.
    const holder = yield* store.runByKey(name, options.idempotencyKey);
    if (
      holder !== undefined &&
      (holder.run_id !== runId ||
        (name === DISCUSSION_WORKFLOW &&
          holder.input_json !== WorkflowStore.jsonText(payload.input)))
    )
      return yield* other(holder);
    if (earlier === undefined && options.subject !== undefined) {
      yield* subjectSet(store, runId, options.subject);
    }
    yield* handOver(runId, withEngine(engine.execute(payload, { discard: true })));
    if (options.parent !== undefined) {
      // The key named a run that someone else started: it would never tell this parent.
      const row = yield* store.run(runId);
      if (row?.parent_run_id !== options.parent.runId || row.parent_wait !== options.parent.wait) {
        return yield* new WorkflowInputError({
          problem: `Run ${runId} of ${name} was started by something else under this key, so it cannot be invoked. Give the invoke a key of its own.`,
        });
      }
    }
    return { runId };
  }, Effect.scoped);

  const latestDefinitions = [...new Set(registered.map(([definition]) => definition.name))].map(
    (name) => latest(name)![0],
  );
  // A daily schedule saved under an id that followed its spelling keeps that id, for its next
  // time and for the keys of its runs: a time it has started is then not started again.
  const savedIds = yield* store.triggerIds;
  const stateId = (
    definition: WorkflowDefinition,
    trigger: Exclude<WorkflowDefinition["triggers"][number], { readonly kind: "webhook" }>,
  ) => {
    const prefix = `${definition.name}/`;
    const id = `${prefix}${trigger.id}`;
    if (trigger.kind !== "schedule" || savedIds.includes(id)) return id;
    const earlier = savedIds
      .filter(
        (saved) =>
          saved.startsWith(prefix) && currentScheduleId(saved.slice(prefix.length)) === trigger.id,
      )
      .toSorted();
    return earlier[0] ?? id;
  };
  // A schedule taken out and put back is new again: its first run is one interval away.
  yield* store.triggersKeep(
    latestDefinitions.flatMap((definition) =>
      definition.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" ? [] : [stateId(definition, trigger)],
      ),
    ),
  );
  const unrepresentableSchedules = new Set<string>();
  const slotCorrections = makeSlotCorrections();
  let schedulesSweptAt: DateTime.DateTime | undefined;
  /** Start what each schedule is due for, once, however long ago that was. */
  const fireSchedules = Effect.gen(function* () {
    const now = yield* localNow;
    slotCorrections.observe(DateTime.toEpochMillis(now));
    for (const definition of latestDefinitions) {
      for (const trigger of definition.triggers) {
        if (trigger.kind !== "schedule") continue;
        const id = stateId(definition, trigger);
        const due = yield* store.triggerNext(id);
        let intervalDueAt: DateTime.DateTime | undefined;
        let nextAfter: DateTime.DateTime = now;
        if (due !== undefined) {
          const dueAt = DateTime.makeUnsafe(due);
          const corrected = slotCorrections.correct(
            id,
            trigger.schedule,
            dueAt,
            now,
            schedulesSweptAt,
          );
          if (corrected !== null) {
            yield* store.triggerSet(id, DateTime.formatIso(corrected));
            continue;
          }
          const rezoned = rezonedFixedTimeSlot(trigger.schedule, dueAt, now);
          if (rezoned !== null) {
            // A crash can leave a time saved whose run has started: its new time is that same run.
            if (!(yield* store.runSeen(definition.name, `trigger:${id}:${due}`))) {
              yield* store.triggerSet(id, DateTime.formatIso(rezoned));
              continue;
            }
            nextAfter = rezoned;
          }
          if (DateTime.isLessThan(now, dueAt)) continue;
          const missed = isMissedFixedTimeRun(trigger.schedule, dueAt, now);
          // A missed daily time does not skip a later one the server is back in time for.
          const slot = missed ? currentFixedTimeSlot(trigger.schedule, now) : dueAt;
          if (slot !== null) {
            const scheduledAt = missed ? DateTime.formatIso(slot) : due;
            // The key is the time it was due, so a crash before the next line starts no second run.
            const started = yield* start(
              definition.name,
              { scheduledAt },
              { idempotencyKey: `trigger:${id}:${scheduledAt}` },
            ).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning("A scheduled workflow run did not start", {
                    trigger: id,
                    error,
                  }),
                  false,
                ),
              ),
            );
            // Not moved past a time it has not started: the next sweep tries that one again.
            if (!started) continue;
          }
          if (!missed) intervalDueAt = dueAt;
        }
        const next = nextScheduledRunAt(trigger.schedule, nextAfter, intervalDueAt);
        if (next === null) continue;
        const nextAt = DateTime.toDateUtc(next);
        if (Number.isNaN(nextAt.getTime())) {
          if (!unrepresentableSchedules.has(id)) {
            unrepresentableSchedules.add(id);
            yield* Effect.logWarning("A scheduled workflow's next run time is out of range", {
              trigger: id,
            });
          }
          continue;
        }
        yield* store.triggerSet(id, nextAt.toISOString());
      }
    }
    schedulesSweptAt = now;
  }).pipe(Effect.withSpan("Workflows.fireSchedules"));

  // Trackers and hosts count requests, and nothing here is in that much of a hurry.
  const lookedAt = new Map<string, number>();
  // Said once per engine: the same item is in every look until newer ones push it out.
  const turnedDown = new Set<string>();
  const millisOf = (at: string) =>
    Option.match(DateTime.make(at), { onNone: () => undefined, onSome: DateTime.toEpochMillis });
  const openedPoll = yield* Semaphore.make(1);
  /**
   * Pull request listings put the most recently updated first, so a new one can sit behind any
   * number of older ones updated since. One is never updated before it was created. A page merges
   * repositories each listed on its own, so read on until every repository on the page has a row
   * last updated before the mark, and every one opened since has been read.
   */
  const pullRequestsUpdatedSince = Effect.fnUntraced(function* (
    trigger: { readonly project: string; readonly query?: string | undefined },
    sinceMillis: number,
  ) {
    const read: Array<PullRequest> = [];
    const excludedByQuery = new Set<PullRequest>();
    let cursors: PullRequestListCursors | undefined;
    let incomplete = false;
    do {
      const page: PullRequestPage = yield* forge.pullRequests.listPage({
        project: trigger.project,
        state: "all",
        limit: LOOK_AT_MOST,
        query: trigger.query,
        cursors,
      });
      read.push(...page.entries);
      // Nonmatches still count for paging and for advancing the trigger's mark.
      const matches = answersPullRequestQuery(page.localSearchHosts, trigger.query);
      incomplete ||= page.incomplete;
      const oldestByRepository = new Map<string, number>();
      for (const entry of page.entries) {
        if (!matches(entry)) excludedByQuery.add(entry);
        const key = `${entry.host}\n${entry.repository}`;
        const updated = millisOf(entry.updatedAt) ?? Number.POSITIVE_INFINITY;
        oldestByRepository.set(key, Math.min(oldestByRepository.get(key) ?? updated, updated));
      }
      const readOn = [...oldestByRepository.values()].some((oldest) => oldest >= sinceMillis);
      cursors = readOn ? page.cursors : undefined;
    } while (cursors !== undefined);
    return { entries: read, incomplete, excludedByQuery };
  });

  /**
   * Start a run for each issue or pull request opened since the trigger last looked. The first
   * look only notes the time, so a workflow never starts on everything that was already there.
   */
  const fireOpened = Effect.gen(function* () {
    const now = yield* DateTime.now;
    for (const definition of latestDefinitions) {
      for (const trigger of definition.triggers) {
        if (trigger.kind !== "issues" && trigger.kind !== "pullRequests") continue;
        const id = stateId(definition, trigger);
        const since = yield* store.triggerNext(id);
        if (since === undefined) {
          yield* store.triggerSet(id, DateTime.formatIso(now));
          continue;
        }
        const last = lookedAt.get(id);
        const at = DateTime.toEpochMillis(now);
        if (last !== undefined && at - last < Duration.toMillis(LOOK_EVERY)) continue;
        lookedAt.set(id, at);
        const sinceMillis = millisOf(since) ?? at;
        const found =
          trigger.kind === "issues"
            ? forge.issues.listPage({
                project: trigger.project,
                // Closed ones too: an item can open and close between two looks.
                state: "all",
                sort: "created",
                limit: LOOK_AT_MOST,
                labels: trigger.labels,
                query: trigger.query,
              })
            : pullRequestsUpdatedSince(trigger, sinceMillis);
        yield* found.pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* ({
              entries,
              incomplete,
              excludedByQuery,
            }: {
              entries: ReadonlyArray<Issue | PullRequest>;
              incomplete: boolean;
              excludedByQuery?: ReadonlySet<Issue | PullRequest>;
            }) {
              // From the mark on, not after it: two items can share a moment. As times, since a
              // host writes them in its own format and the mark is ours.
              const fresh = entries
                .flatMap((entry) => {
                  const created = millisOf(entry.createdAt);
                  return created === undefined || created < sinceMillis ? [] : [{ entry, created }];
                })
                .toSorted((a, b) => a.created - b.created);
              if (
                trigger.kind === "issues" &&
                entries.length >= LOOK_AT_MOST &&
                fresh.length === entries.length
              ) {
                yield* Effect.logWarning(
                  "More new items than one look reads; older ones among them start no run",
                  { trigger: id, read: entries.length },
                );
              }
              for (const { entry, created } of fresh) {
                // The key is the address, so an issue seen twice is still one run. One the
                // workflow turns down is passed over, so it does not hold back the ones after it.
                const key = `trigger:${id}:${entry.url}`;
                if (
                  !excludedByQuery?.has(entry) &&
                  !turnedDown.has(key) &&
                  !(yield* store.runSeen(definition.name, key))
                ) {
                  yield* start(definition.name, entry, { idempotencyKey: key }).pipe(
                    // What started the run is the first thing it touched.
                    Effect.flatMap(({ runId }) =>
                      noteFor(
                        store,
                        runId,
                        null,
                        "tracker" in entry
                          ? issueReference(entry, entry)
                          : pullRequestReferenceOf(entry, entry),
                      ),
                    ),
                    Effect.catchTags({
                      WorkflowInputError: (error) =>
                        Effect.andThen(
                          Effect.sync(() => turnedDown.add(key)),
                          Effect.logWarning("A workflow turned down an item it was started on", {
                            trigger: id,
                            item: entry.url,
                            error,
                          }),
                        ),
                    }),
                  );
                }
                // A failed repository or tracker scope read may hide an earlier opening until the next poll.
                if (!incomplete)
                  yield* store.triggerSet(id, DateTime.formatIso(DateTime.makeUnsafe(created)));
              }
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("A workflow could not look for new work", { trigger: id, error }),
          ),
        );
      }
    }
  }).pipe(openedPoll.withPermits(1), Effect.withSpan("Workflows.fireOpened"));

  const noChecksSince = new Map<string, number>();
  /** End each wait on a pull request that has got where the wait wanted it. */
  const fireWatches = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const wait of yield* store.watches) {
      const watched = WorkflowStore.jsonValue(wait.watch_json ?? "null");
      // An agent's turn is watched by a fiber of its own, started again here after a reload.
      if (typeof watched === "object" && watched !== null && "agent" in watched) {
        yield* seeTurn(wait);
        continue;
      }
      const id = `watch:${wait.run_id}/${wait.name}`;
      const last = lookedAt.get(id);
      if (last !== undefined && now - last < Duration.toMillis(LOOK_EVERY)) continue;
      lookedAt.set(id, now);
      const watch = watched as unknown as PullRequestWatch;
      yield* forge.pullRequests.read(watch.pullRequest as PullRequestAddress).pipe(
        // Each look keeps where the pull request stands on the wait's own step.
        Effect.provideContext(stepReferences(store, wait.run_id, wait.name)),
        Effect.flatMap(
          Effect.fnUntraced(function* (detail) {
            const standing = standingOf(detail);
            // How long the host has listed no checks, not how long the wait is open: a push can
            // clear the list for a moment in the middle of a long wait.
            if (standing.checks !== "none") noChecksSince.delete(id);
            else if (!noChecksSince.has(id)) noChecksSince.set(id, now);
            const without = now - (noChecksSince.get(id) ?? now);
            if (!isSettled(watch.until, standing, without)) return;
            const woke = { expired: false, value: standing };
            if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) return;
            lookedAt.delete(id);
            noChecksSince.delete(id);
            yield* wake(wait, woke);
          }),
        ),
        // The wait's own timeout is what ends a wait on something that cannot be read.
        Effect.catch((error) =>
          Effect.logWarning("A workflow could not look at a pull request", { wait: id, error }),
        ),
      );
    }
  }).pipe(Effect.withSpan("Workflows.fireWatches"));

  const hooks = yield* Effect.forEach(
    latestDefinitions.flatMap((definition) =>
      definition.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" ? [{ definition, trigger }] : [],
      ),
    ),
    Effect.fnUntraced(function* ({ definition, trigger }) {
      const hookId = hookIdOf(definition.name, trigger.name);
      const token = yield* store.hookToken(hookId, yield* random.uuidV4());
      return {
        hookId,
        token,
        trigger,
        workflow: definition.name,
        name: trigger.name,
        path: `/api/hooks/${encodeURIComponent(hookId)}/${token}`,
      };
    }),
  );
  const hookStarts = new Map<string, ReadonlyArray<number>>();
  const deliver: Workflows["Service"]["deliver"] = Effect.fn("Workflows.deliver")(
    function* (delivery) {
      const hook = hooks.find((candidate) => candidate.hookId === delivery.hookId);
      // A wrong token reads the same as an unknown hook, so the URL does not say which exist.
      const known =
        hook !== undefined &&
        (yield* constantTimeEquals(delivery.token, hook.token).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.orElseSucceed(() => false),
        ));
      if (!known) return Option.none();
      const authored = yield* Effect.try({
        try: () => hook.trigger.key?.(delivery.request),
        catch: (error) =>
          new WorkflowInputError({
            problem: `The key of hook ${hook.name} could not be read from the request: ${text(error)}`,
          }),
      });
      // A sender's own delivery id is kept on its retry, so the retry is the same run.
      const sent = DELIVERY_HEADERS.find((header) => delivery.request.headers[header]);
      const key =
        authored ??
        (sent === undefined ? undefined : `${sent}:${delivery.request.headers[sent]}`) ??
        delivery.deliveryId ??
        (yield* random.uuidV4());
      const idempotencyKey = `hook:${hook.hookId}:${key}`;
      // A retry of a run that exists starts nothing, so it takes none of the minute.
      if (!(yield* store.runSeen(hook.workflow, idempotencyKey))) {
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const recent = (hookStarts.get(hook.hookId) ?? []).filter((at) => now - at < 60_000);
        if (recent.length >= HOOK_RUNS_PER_MINUTE) {
          return yield* new WorkflowHookBusyError({ hook: hook.name });
        }
        hookStarts.set(hook.hookId, [...recent, now]);
      }
      return Option.some(yield* start(hook.workflow, delivery.request, { idempotencyKey }));
    },
  );

  // A place given to a queued step wakes its wait. A place given back to a resumed run, once it
  // has all it gave up, resumes it, apart from whatever handed the place out.
  const placeWake = (runId: string, name: string) =>
    Effect.ignore(
      signalWait({ runId, wait: name }, null, { id: `place:${runId}/${name}` }, "grant"),
    );
  // Typed, as it and the resume it starts refer to each other.
  const placesTaken: (given: ReadonlyArray<WorkflowStore.PlaceRow>) => Effect.Effect<void> =
    Effect.fnUntraced(function* (given) {
      // Several of one run's places can come back at once; the run is resumed once.
      const resumed = new Set<string>();
      for (const place of given) {
        if (place.state === "queued") {
          yield* placeWake(place.run_id, place.name);
          continue;
        }
        if (resumed.has(place.run_id)) continue;
        if (yield* store.placesReturning(place.run_id)) continue;
        resumed.add(place.run_id);
        yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            holdResuming(place.run_id);
            yield* restore(store.runResumed(place.run_id));
            yield* Effect.forkIn(
              Effect.ignore(resumeRun(place.run_id)).pipe(
                Effect.ensuring(Effect.sync(() => releaseResuming(place.run_id))),
                // This hold outlived the resume's own read of claimed waits.
                Effect.andThen(Effect.ignore(wakeClaimed(place.run_id))),
              ),
              scope,
            );
          }).pipe(Effect.onError(() => Effect.sync(() => releaseResuming(place.run_id)))),
        );
      }
    });
  const placesFreed: Effect.Effect<void> = Effect.flatMap(store.placesGiven, (given) =>
    placesTaken(given),
  );

  /** With `pause`, the sweep's own resume, which only resumes that pause and not a later one. */
  const resumeRun = Effect.fn("WorkflowEngine.resumeRun")(function* (
    runId: string,
    pause?: WorkflowStore.RunRow,
  ) {
    const row = yield* requireRun(runId);
    const engine = byTag.get(row.engine_tag);
    if (engine === undefined) {
      return yield* new WorkflowNotRegisteredError({ workflow: row.engine_tag });
    }
    if (row.ended_at !== null) return;
    holdResuming(runId);
    const resumed = yield* Effect.gen(function* () {
      // Marked first: once the engine is resumed, the step may fail again and pause the run, and
      // that must be the last word. A crash in between leaves `running`, which the sweep corrects.
      if (row.status === "paused") {
        const unpaused = yield* store.runUnpaused(
          runId,
          pause === undefined
            ? undefined
            : { pauses: Number(pause.pauses), updatedAt: pause.updated_at },
        );
        if (!unpaused && pause !== undefined) return false;
      }
      // The places its pause gave up come back first, in its old turn.
      if (yield* store.placesBack(runId)) {
        yield* placesFreed;
        return "queued" as const;
      }
      if (yield* store.placesReturning(runId)) {
        yield* placesFreed;
        return "queued" as const;
      }
      // The step marks its run paused from inside the engine, a moment before the engine records
      // the failure. Resuming in that moment would do nothing, so the record is waited for.
      const executionId = yield* executionOf(row);
      yield* withEngine(engine.poll(executionId)).pipe(
        Effect.repeat({
          until: (result) => Option.isSome(result) && result.value._tag === "Suspended",
          schedule: Schedule.spaced(RESUME_LOOK_EVERY),
          times: RESUME_LOOKS,
        }),
      );
      yield* withEngine(engine.resume(executionId));
      yield* store.runUnheld(runId);
      return true;
    }).pipe(Effect.ensuring(Effect.sync(() => releaseResuming(runId))));
    if (resumed === "queued" || !resumed) return;
    // Read once `resuming` is clear, so a wake held back meanwhile is among them.
    for (const wait of yield* store.waitsClaimed(runId)) {
      yield* send(wait, WorkflowStore.jsonValue(wait.woke_json ?? "null") as typeof Woke.Type);
    }
  });
  const resume: Workflows["Service"]["resume"] = (runId) => resumeRun(runId);

  /** A run the engine holds as failed while its row says it goes on: paused, after all. */
  const reconcile = Effect.fn("WorkflowEngine.reconcile")(function* (row: WorkflowStore.RunRow) {
    if (resuming.has(row.run_id)) return;
    const engine = byTag.get(row.engine_tag);
    if (engine === undefined) return;
    // Resumed already, and held back until it has its places again or its engine is resumed.
    if (yield* store.placesPending(row.run_id)) return;
    const result = yield* withEngine(engine.poll(yield* executionOf(row)));
    if (resuming.has(row.run_id)) return;
    // No result may be a start cut off before the engine got it: once a process is enough,
    // but a dispatch that failed is tried again by the next sweep.
    if (Option.isNone(result) && !dispatched.has(row.run_id)) {
      if (yield* handOver(row.run_id, dispatch(row))) dispatched.add(row.run_id);
      return;
    }
    if (Option.isNone(result) || result.value._tag !== "Suspended") return;
    if (result.value.failed !== true) return;
    if (resuming.has(row.run_id) || (yield* store.placesPending(row.run_id))) return;
    const cause = result.value.cause;
    // Held as it was: a run that waited for a person still does.
    const paused = yield* store.runPaused(
      row.run_id,
      cause === undefined ? "A step failed." : text(Cause.squash(cause)),
      undefined,
      {
        pauses: Number(row.pauses),
        updatedAt: row.updated_at,
        held: Number(row.held),
        status: row.status,
      },
    );
    if (paused) yield* placesFreed;
  });

  // A cancelled run's body is gone, so its `onEnd` runs here, outside the engine. The sweep asks
  // again after a failure or a restart, and `ending` keeps the two from running it at once.
  const ending = new Set<string>();
  const endCancelled = Effect.fn("WorkflowEngine.endCancelled")(function* (
    row: WorkflowStore.RunRow,
    first = false,
  ) {
    const definition = definitionByTag.get(row.engine_tag);
    if (definition?.onEnd === undefined || ending.has(row.run_id)) return;
    const onEnd = definition.onEnd;
    ending.add(row.run_id);
    yield* Effect.gen(function* () {
      // A step still running would race the cleanup: a machine deleted before it is made.
      yield* link.inFlight.settled(row.run_id);
      // The body may have run its own `onEnd` just as the run was cancelled: once is enough.
      const steps = yield* store.steps(row.run_id);
      if (
        steps.some((step) => step.name === END_STEP && step.status === "completed") ||
        !(yield* store.cancelStopReady(row.run_id))
      ) {
        return;
      }
      // The cancel's own try counts as the first. Tries the body made at its `onEnd`, before it
      // paused or while the cancel waited, are not this cleanup's.
      if (first) yield* store.stepTriesReset(row.run_id, END_STEP);
      const payloadCodec = Schema.toCodecJson(definition.payload);
      const decode = Schema.decodeEffect(payloadCodec);
      const cleanup = decode(
        row.input_json === null ? null : WorkflowStore.jsonValue(row.input_json),
      ).pipe(
        Effect.flatMap((input) =>
          withoutRoutineSpans(
            onEnd(input as never, {
              id: row.run_id,
              outcome: "cancelled",
              reason: row.detail ?? undefined,
            }),
          ),
        ),
        Effect.provideContext(forStep(store, keyValues, link, forge, row.run_id, END_STEP)),
        // The sweep that runs it reads the engine's BigInts; the cleanup's own code must not.
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.matchCauseEffect({
          onSuccess: () => store.stepEnded(row.run_id, END_STEP, "completed", null),
          onFailure: (cause) =>
            store.stepEnded(row.run_id, END_STEP, "failed", text(Cause.squash(cause))),
        }),
      );
      // A shutdown or a definitions reload cuts the cleanup off without a failure. That start is
      // given back, or a few restarts mid-cleanup would use up its tries and leave it running.
      yield* Effect.uninterruptibleMask((restore) =>
        Effect.andThen(
          store.stepStarted(row.run_id, END_STEP, "step"),
          restore(cleanup).pipe(Effect.onInterrupt(() => store.stepCutOff(row.run_id, END_STEP))),
        ),
      );
    }).pipe(Effect.ensuring(Effect.sync(() => ending.delete(row.run_id))));
  });

  const clearJournal = Effect.fn("WorkflowEngine.clearJournal")(function* (
    row: Pick<WorkflowStore.RunRow, "run_id" | "engine_tag">,
  ) {
    if (Option.isNone(messages) || Option.isNone(sharding)) return;
    const entityId = EntityId.make(yield* executionOf(row));
    const shardId = sharding.value.getShardId(entityId, "default");
    // Its sleeps are entities of their own under the same id.
    for (const type of [`Workflow/${row.engine_tag}`, "Workflow/-/DurableClock"]) {
      yield* messages.value.clearAddress(
        EntityAddress.make({ shardId, entityType: EntityType.make(type), entityId }),
      );
    }
  });
  const prune = Effect.fn("WorkflowEngine.prune")(function* (at: DateTime.Utc) {
    if (Option.isNone(messages) || Option.isNone(sharding)) return;
    const before = DateTime.formatIso(DateTime.subtractDuration(at, PRUNE_AFTER));
    for (const row of yield* store.prunable(before, PRUNE_BATCH)) {
      const pruneRun = clearJournal(row).pipe(
        Effect.andThen(store.enginePruned(row.run_id)),
        // Left unmarked, so the next sweep tries it again.
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not prune a workflow run's engine journal", cause),
        ),
      );
      if (definitionByTag.get(row.engine_tag)?.name === DISCUSSION_WORKFLOW) {
        yield* discussionUpdates.withLock(
          row.run_id,
          Effect.gen(function* () {
            if ((yield* store.run(row.run_id))?.ended_at) yield* pruneRun;
          }),
        );
      } else yield* pruneRun;
    }
    const kept = yield* Option.match(settings, {
      onNone: () => Effect.succeed(DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT),
      onSome: (service) =>
        service.getSettings.pipe(
          Effect.map((current) => current.workflowSkippedRunsKept),
          Effect.orElseSucceed(() => DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT),
        ),
    });
    yield* store.pruneSkipped(kept, SKIPPED_PRUNE_BATCH);
  });

  const sweep: Workflows["Service"]["sweep"] = Effect.gen(function* () {
    for (const wait of yield* store.waitsPastDeadline) {
      const woke = { expired: true, value: null };
      if (yield* store.waitSignalled(wait.run_id, wait.name, woke)) yield* wake(wait, woke);
    }
    // A claim whose wake a crash swallowed: the wake is made again. Waking twice is harmless.
    for (const wait of yield* store.waitsToWake) {
      if (wait.woke_json === null) continue;
      yield* wake(wait, WorkflowStore.jsonValue(wait.woke_json) as typeof Woke.Type);
    }
    // Places a pause or an end gave back, and places whose wake a crash swallowed.
    yield* placesFreed;
    // A run being resumed now has its places back already and is not resumed twice.
    const unwoken = yield* store.placesUnwoken;
    yield* placesTaken(unwoken.filter((place) => !resuming.has(place.run_id)));
    // A cancel that was cut short before it reached what the run had invoked.
    for (const child of yield* store.orphans) {
      yield* cancelRun(child, "the run that invoked it was cancelled", false);
    }
    // A run that ended without its parent hearing of it. Telling twice is harmless.
    for (const child of yield* store.untold) yield* ended(child.run_id);
    yield* store.mailExpire;
    yield* fireSchedules;
    yield* fireOpened;
    yield* fireWatches;
    const at = yield* DateTime.now;
    // A run with a step still going is ended by its cancel, which waits for that step.
    for (const row of yield* store.runsToEnd(END_STEP, END_TRIES, endTags)) {
      const rest = END_AFTER[Number(row.end_attempts ?? 0) - 1];
      if (row.end_ended_at !== null && rest !== undefined) {
        const due = DateTime.addDuration(
          DateTime.makeUnsafe(row.end_ended_at),
          Duration.fromInputUnsafe(rest),
        );
        if (DateTime.isLessThan(at, due)) continue;
      }
      if (!cancelling.has(row.run_id) && !link.inFlight.busy(row.run_id)) {
        // Forked: a cleanup can wait minutes, and the sweep delivers every other run's timeouts.
        yield* Effect.forkIn(
          endCancelled(row).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not clean up a cancelled workflow run", cause),
            ),
          ),
          scope,
        );
      }
    }
    const possiblyEnded = new Set(dispatched);
    for (const status of ["running", "waiting", "paused"] as const) {
      for (const row of yield* store.everyRun(status)) {
        possiblyEnded.delete(row.run_id);
        if (status !== "paused") {
          yield* reconcile(row);
          continue;
        }
        const due = resumesAt(row);
        if (due === undefined || DateTime.isLessThan(at, due)) continue;
        yield* Effect.ignore(resumeRun(row.run_id, row));
      }
    }
    // A run can move between statuses during these reads, so confirm it has ended.
    for (const runId of possiblyEnded) {
      const row = yield* store.run(runId);
      if (row === undefined || row.ended_at !== null) dispatched.delete(runId);
    }
    yield* prune(at);
  }).pipe(Effect.withSpan("Workflows.sweep"));

  const questionsOf = Effect.fnUntraced(function* (open: ReadonlyArray<WorkflowStore.WaitRow>) {
    const waits = open.filter((wait) => wait.request_json !== null);
    const threads = yield* store.latestThreads(waits.map((wait) => wait.run_id));
    return waits.map((wait) => {
      const request = WorkflowStore.jsonValue(wait.request_json ?? "null");
      const kind =
        request !== null && typeof request === "object" && !Array.isArray(request)
          ? (request as { readonly kind?: unknown }).kind
          : undefined;
      return {
        runId: wait.run_id,
        name: wait.name,
        request,
        ...(typeof kind === "string" ? { kind } : {}),
        askedAt: wait.opened_at,
        thread: threads.get(wait.run_id) ?? null,
      };
    });
  });
  const questions = Effect.flatMap(store.requests, questionsOf);
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const triggerText = (trigger: WorkflowDefinition["triggers"][number]) => {
    if (trigger.kind === "webhook") return `webhook ${trigger.name}`;
    if (trigger.kind !== "schedule") {
      return `new ${trigger.kind === "issues" ? "issues" : "pull requests"} in ${trigger.project}`;
    }
    if (trigger.schedule.type === "interval") {
      return `every ${Duration.format(Duration.millis(trigger.schedule.everyMs))}`;
    }
    // Read as the schedule does: repeats once, in order, and all seven are every day.
    const days = [...new Set(trigger.schedule.weekdays)].toSorted();
    return `daily at ${trigger.schedule.timeOfDay}${
      days.length > 0 && days.length < 7
        ? ` on ${days.map((day) => WEEKDAYS[day] ?? day).join(", ")}`
        : ""
    }`;
  };
  const summaries = [...new Set(registered.map(([definition]) => definition.name))].flatMap(
    (name) => {
      const found = latest(name);
      return found === undefined
        ? []
        : [
            {
              name,
              version: found[0].version,
              triggers: found[0].triggers.map(triggerText),
              ...(Object.keys(found[0].asks).length === 0
                ? {}
                : {
                    asks: Object.entries(found[0].asks).map(([kind, label]) => ({ kind, label })),
                  }),
            },
          ];
    },
  );
  const watch: Workflows["Service"]["watch"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribed before the first look, so a change in between is not missed.
      const changes = yield* PubSub.subscribe(store.changes);
      const dirtyRuns = new Set<string>();
      let progressByRun = new Map<string, WorkflowRunProgress | undefined>();
      const snapshot = Effect.gen(function* () {
        // The runs this watcher was last sent.
        const sent = [...progressByRun.keys()];
        for (const runId of dirtyRuns) progressByRun.delete(runId);
        dirtyRuns.clear();
        const newest = yield* store.runs(undefined, "preview");
        const listed = new Set(newest.map((row) => row.run_id));
        // A run sent stays while it waits on a person, though newer ones push it past the limit:
        // leaving the list would tell its open questions as closed. Past the limit again, the
        // watcher starts over on a whole list, which a client takes in place of what it holds.
        const kept = yield* store.waitingAmong(sent.filter((runId) => !listed.has(runId)));
        const whole = kept.length > WorkflowStore.WAITING_LISTED;
        const rows = whole ? newest : [...newest, ...kept];
        const missing = rows
          .filter((row) => !progressByRun.has(row.run_id))
          .map((row) => row.run_id);
        const fetched = missing.length > 0 ? yield* store.progress(missing) : undefined;
        const next = new Map<string, WorkflowRunProgress | undefined>();
        const runs = rows.map((row) => {
          const run = toRun(row);
          const progress = progressByRun.get(row.run_id) ?? fetched?.get(row.run_id);
          next.set(row.run_id, progress);
          return progress === undefined ? run : { ...run, progress };
        });
        progressByRun = next;
        const open = yield* questionsOf(yield* store.requestsOf(rows.map((row) => row.run_id)));
        const waiting = yield* store.waitingOnPerson;
        const asked = new Set(open.map((question) => question.runId));
        const listedWaiting = rows.filter(
          (row) => row.status === "paused" || asked.has(row.run_id),
        ).length;
        // Counted apart from the list, so a run that changed in between can make this slightly off.
        const unlisted = {
          runs: Math.max(0, waiting.runs - listedWaiting),
          questions: Math.max(0, waiting.questions - open.length),
        };
        return {
          whole,
          list: {
            workflows: summaries,
            runs,
            questions: open,
            ...(unlisted.runs === 0 && unlisted.questions === 0 ? {} : { unlisted }),
          },
        };
      });
      return Stream.concat(
        Stream.fromEffect(snapshot),
        // A run writes several rows per step; one list answers a burst of them.
        Stream.fromSubscription(changes).pipe(
          // Debounce keeps one notification, so record every run before it drops the rest.
          Stream.tap((runId) => Effect.sync(() => dirtyRuns.add(runId))),
          Stream.debounce(WATCH_SETTLE),
          Stream.mapEffect(() => snapshot),
        ),
      ).pipe(
        // Each list is told as what differs from the one before, which this watcher already has.
        // A list with no difference is still sent: a client reads an open run's steps again on it.
        Stream.mapAccum(
          () => undefined as Sent | undefined,
          (sent, { whole, list: next }) => {
            const now: Sent = {
              runs: new Map(next.runs.map((run) => [run.runId, JSON.stringify(run)])),
              questions: new Map(
                next.questions.map((question) => [
                  workflowQuestionKey(question),
                  { runId: question.runId, name: question.name, text: JSON.stringify(question) },
                ]),
              ),
            };
            const update: WorkflowRunsUpdate =
              sent === undefined || whole
                ? next
                : {
                    _tag: "changed",
                    runs: next.runs.filter(
                      (run) => sent.runs.get(run.runId) !== now.runs.get(run.runId),
                    ),
                    removed: [...sent.runs.keys()].filter((runId) => !now.runs.has(runId)),
                    questions: next.questions.filter((question) => {
                      const key = workflowQuestionKey(question);
                      return sent.questions.get(key)?.text !== now.questions.get(key)?.text;
                    }),
                    closed: [...sent.questions]
                      .filter(([key]) => !now.questions.has(key))
                      .map(([, { runId, name }]) => ({ runId, name })),
                    ...(next.unlisted === undefined ? {} : { unlisted: next.unlisted }),
                  };
            return [now, [update]] as const;
          },
        ),
      );
    }),
  );

  const counts: Workflows["Service"]["counts"] = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(store.changes);
      return Stream.concat(
        Stream.fromEffect(store.counts),
        Stream.fromSubscription(changes).pipe(
          Stream.debounce(WATCH_SETTLE),
          Stream.mapEffect(() => store.counts),
        ),
        // Most changes move no count, and a badge has no use for hearing of those.
      ).pipe(Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)));
    }),
  );

  /**
   * A signal to a question, as its wait receives it: with who sent it and when, which the sender
   * does not get to say. Undefined for a wait that is not a question, or one asked before answers
   * kept that, whose closed schema would refuse them.
   */
  const answerOf = Effect.fn("WorkflowEngine.answerOf")(function* (
    wait: { readonly request_json: string | null; readonly schema_json: string },
    value: Schema.Json,
    sender: WorkflowStore.SignalSender,
  ) {
    if (wait.request_json === null || typeof value !== "object" || value === null) return undefined;
    if (Array.isArray(value)) return undefined;
    const problem = answerProblem(WorkflowStore.jsonValue(wait.request_json), value);
    if (problem !== undefined) return yield* new WorkflowInputError({ problem });
    return stamped(wait, value, sender);
  });
  /** `answerOf` without the words for an answer that lacks its reason, which the schema refuses too. */
  const stamped = (
    wait: { readonly request_json: string | null; readonly schema_json: string },
    value: Schema.Json,
    sender: WorkflowStore.SignalSender,
  ) => {
    const answer = answerStamped(
      { request: wait.request_json !== null, schemaJson: wait.schema_json },
      value,
      sender,
    );
    return answer === undefined ? undefined : { expired: false, value: answer };
  };
  const notForQueue = (name: string) =>
    new WorkflowInputError({
      problem: `${name} waits for a place in a pool, and only the pool lets it in.`,
    });
  /** With `grant`, the pool letting a queued step in; nothing else wakes one. */
  const signalWait = Effect.fn("WorkflowEngine.signalWait")(function* (
    address: Parameters<Workflows["Service"]["signal"]>[0],
    value: Parameters<Workflows["Service"]["signal"]>[1],
    options: Parameters<Workflows["Service"]["signal"]>[2],
    source: "signal" | "grant" | { readonly questionToken: string } = "signal",
  ): Effect.fn.Return<"delivered" | "buffered" | "already_delivered", WorkflowInputError> {
    // A sender's retry of a signal that already woke a wait is not a second signal.
    if (yield* store.signalSeen(options.id)) return "already_delivered" as const;
    const valueJson = WorkflowStore.jsonText(value);
    const woke = { expired: false, value };
    // Who sent it and when it came, said once here and by no one else, however it is delivered.
    // A retry of a signal that is still kept is that signal: its first arrival says both.
    const arrived: WorkflowStore.SignalSender = {
      answeredBy: options.answeredBy,
      answeredBySession: options.answeredBySession,
      answeredAt: DateTime.formatIso(yield* DateTime.now),
    };
    let sender = (yield* store.mailSender(options.id)) ?? arrived;
    // One signal per wait: a wait another signal took first sends this one to the next.
    while (true) {
      const wait = yield* store.waitAt(address);
      // An answer belongs to one asking. If it closed, never keep the answer for another.
      if (typeof source === "object" && wait?.token !== source.questionToken) {
        return "already_delivered" as const;
      }
      if (wait === undefined) break;
      // Looked at on the wait itself: a queue step is written before its wait opens, so one
      // that opened since the sender was checked is still seen here.
      if (source !== "grant" && (yield* store.queuesForPlace(wait.run_id, wait.name))) {
        return yield* notForQueue(wait.name);
      }
      const answered = yield* answerOf(wait, value, sender);
      const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
      const checked = yield* checkOutput(
        schema,
        answered === undefined ? valueJson : WorkflowStore.jsonText(answered.value),
      );
      if (Result.isFailure(checked)) {
        return yield* new WorkflowInputError({
          problem: `The value does not fit what ${wait.name} waits for. ${rejectionText(checked.failure)}`,
        });
      }
      if (yield* store.waitSignalled(wait.run_id, wait.name, answered ?? woke, options.id)) {
        yield* wake(wait, answered ?? woke);
        return "delivered" as const;
      }
      // Refused for its id: the same signal, sent again at once, woke a wait.
      if (yield* store.signalSeen(options.id)) return "already_delivered" as const;
    }
    const ttl = Duration.fromInputUnsafe(options.ttl ?? DEFAULT_SIGNAL_TTL);
    const now = yield* DateTime.now;
    // Expiries compare as ISO text; an infinite ttl keeps the signal until the end of year 9999.
    const expiresAt = Duration.isFinite(ttl)
      ? DateTime.formatIso(DateTime.addDuration(now, ttl))
      : Duration.isNegative(ttl)
        ? DateTime.formatIso(now)
        : "9999-12-31T23:59:59.999Z";
    if (yield* store.signalSeen(options.id)) return "already_delivered" as const;
    yield* store.mailPut({ signalId: options.id, address, valueJson, expiresAt, sender });
    // A copy the same signal kept first, while this one looked for a wait, is the one that stays.
    sender = (yield* store.mailSender(options.id)) ?? sender;
    // The wait may have opened and looked for mail between the look above and this write.
    while (true) {
      const late = yield* store.waitAt(address);
      if (late === undefined) return "buffered" as const;
      // A queue that opened while this was being kept: the signal is dropped, not left for it.
      if (yield* store.queuesForPlace(late.run_id, late.name)) {
        yield* store.mailDelete(options.id);
        return yield* notForQueue(late.name);
      }
      const schema = WorkflowStore.jsonValue(late.schema_json) as Record<string, Schema.Json>;
      // Kept for a wait it fits; this one, the oldest on the channel, is not it.
      const answered = stamped(late, value, sender) ?? woke;
      if (Result.isFailure(yield* checkOutput(schema, WorkflowStore.jsonText(answered.value)))) {
        return "buffered" as const;
      }
      const outcome = yield* store.mailDeliver(options.id, late.run_id, late.name, answered);
      if (outcome === "delivered") {
        yield* wake(late, answered);
        return "delivered" as const;
      }
      if (outcome === "claimed") continue;
      // Not called a repeat: the opening wait may have taken this call's own kept copy.
      if (yield* store.signalSeen(options.id)) return "delivered" as const;
      return yield* new WorkflowInputError({ problem: "Buffered signal expired or was removed." });
    }
  });
  const waitFor: Workflows["Service"]["waitFor"] = Effect.fn("Workflows.waitFor")(function* (
    runId,
    done,
  ) {
    // Subscribed before the first look, so a change in between is not missed.
    const changes = yield* PubSub.subscribe(store.changes);
    while (true) {
      const row = yield* store.run(runId);
      if (row !== undefined && done(toRun(row))) return toRun(row);
      yield* Effect.repeat(PubSub.take(changes), { until: (changed) => changed === runId });
    }
  }, Effect.scoped);
  const stopManualSummaries = Effect.fn("WorkflowEngine.stopManualSummaries")(function* (
    runId: string,
    turn?: number,
  ) {
    const summaries = [...(turnTasks.get(runId) ?? [])].filter(
      ([, number]) => number !== undefined && (turn === undefined || number === turn),
    );
    yield* Effect.forEach(summaries, ([fiber]) => Fiber.interrupt(fiber), {
      concurrency: STOP_CONCURRENCY,
      discard: true,
    });
    return summaries.length > 0;
  });
  const stopDiscussionTurn = Effect.fn("Workflows.stopDiscussionTurn")(function* (
    runId: string,
    turn: number,
    ifRunning = false,
  ) {
    const manual = yield* stopManualSummaries(runId, turn);
    const prefix = `reply-${turn}-`;
    const belongs = ({ name }: { name: string }) =>
      name.startsWith(prefix) || name === discussionSummaryStep(turn);
    if (!manual && !(yield* store.runningThreads(runId)).some(belongs)) {
      // A stop can arrive before the first launch records its thread, or between follow-ups.
      const steps = yield* store.steps(runId);
      const accepted =
        turn === 0 ||
        steps.some(
          (step) => step.name === discussionMessageStep(turn) && step.status === "completed",
        );
      if (!accepted || steps.some((step) => step.name === discussionMessageStep(turn + 1))) {
        if (ifRunning) return;
        return yield* new WorkflowInputError({ problem: "This turn is not running." });
      }
    }
    yield* store.mark(runId, discussionStopKey(turn));
    // Re-read after marking to include a launch that finished while the stop was recorded.
    const turns = yield* store.runningThreads(runId);
    yield* Effect.forEach(
      turns.filter(belongs),
      ({ turn: target }) =>
        stopTurn(target).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Discussion interruption failed", { runId, turn, error }),
          ),
          Effect.mapError(
            () => new WorkflowInputError({ problem: "Could not interrupt a discussion turn." }),
          ),
        ),
      { concurrency: STOP_CONCURRENCY, discard: true },
    );
  });
  const queuedDiscussionAtTurn = Effect.fn("WorkflowEngine.queuedDiscussion")(function* (
    runId: string,
    turn: number,
  ) {
    const pending = yield* store.mailNext([{ runId, wait: discussionMessageStep(turn) }]);
    if (!pending) return;
    const message = decodeDiscussionMessage(pending.valueJson);
    if (Option.isNone(message)) return;
    const value = message.value;
    const sanitized =
      value.reviewTarget?.report?.screenshots !== undefined
        ? {
            ...value,
            reviewTarget: {
              ...value.reviewTarget,
              report: sanitizeStageReportForPublicDisplay(value.reviewTarget.report),
            },
          }
        : value;
    return { turn, message: sanitized };
  });
  const queuedDiscussion = (runId: string, steps: ReadonlyArray<WorkflowStore.StepRow>) =>
    queuedDiscussionAtTurn(runId, nextDiscussionTurn(steps));
  const quietDiscussion = Effect.fn("WorkflowEngine.quietDiscussion")(function* (runId: string) {
    yield* stopManualSummaries(runId);
    const before = yield* store.steps(runId);
    const turn = nextDiscussionTurn(before);
    const wait = discussionMessageStep(turn);
    const pending = yield* store.mailNext([{ runId, wait }]);
    if (pending) {
      yield* cancelStageReviewForMailLocked(
        runId,
        pending,
        turn,
        "Queued stage review was cancelled.",
        "queued_cancelled",
      );
    }
    // deliverEarly can claim the queued message before mailNext sees it.
    const steps = yield* store.steps(runId);
    const next = nextDiscussionTurn(steps);
    if (!steps.some((step) => step.name === discussionMessageStep(next))) {
      yield* stopDiscussionTurn(runId, next - 1, true);
    } else if (!(yield* store.waitAt({ runId, wait: discussionMessageStep(next) }))) {
      // The wait has already been claimed but its reply may not have launched yet.
      yield* store.mark(runId, discussionStopKey(next));
      yield* stopDiscussionTurn(runId, next, true);
    }
  });
  const interruptSummary = Effect.fn("WorkflowEngine.interruptSummary")(function* (target: {
    readonly threadId: string;
    readonly turnId: string;
  }) {
    yield* stopTurn(target).pipe(
      Effect.timeout(STOP_TIMEOUT),
      Effect.catch((error) => Effect.logWarning("Could not stop a discussion summary", { error })),
    );
  });
  // Only automatic summaries have a durable agent wait. A crashed manual attempt can be retried.
  if (latest(DISCUSSION_WORKFLOW)) {
    for (const row of yield* store.runningManualSummaries) {
      yield* store.stepEnded(row.run_id, row.name, "failed", "Summary interrupted.");
      if (row.thread_id && row.turn_id)
        yield* Effect.forkIn(
          interruptSummary({ threadId: row.thread_id, turnId: row.turn_id }),
          scope,
        );
    }
  }
  const summarize = Effect.fn("Workflows.summarizeDiscussion")(function* (
    runId: string,
    input: DiscussionInput,
    turn: number,
    action: Extract<DiscussionAction["action"], { _tag: "summarize" }>,
  ) {
    const name = discussionSummaryStep(turn);
    const steps = yield* store.steps(runId);
    const roster = discussionRoster(input, steps);
    const post = steps.find((step) => step.name === discussionMessageStep(turn));
    const message: DiscussionMessage | undefined =
      turn === 0 && input.chat
        ? { ...input.chat, question: input.question, models: input.participants }
        : post?.status === "completed" && post.result_json
          ? Option.getOrUndefined(decodeDiscussionMessage(post.result_json))
          : undefined;
    if (!message) return yield* new WorkflowInputError({ problem: "This turn does not exist." });
    const audience = discussionAudienceOf(
      message,
      message.members?.length ?? input.participants.length,
    );
    if (steps.some((step) => step.name === name && step.status === "running"))
      return yield* new WorkflowInputError({
        problem: "A summary is already running for this turn.",
      });
    // Between follow-ups there may be no running reply yet. The next wait seals the round.
    const prefix = `reply-${turn}-`;
    if (
      !steps.some((step) => step.name === discussionMessageStep(turn + 1)) ||
      steps.some((step) => step.name.startsWith(prefix) && step.status === "running")
    )
      return yield* new WorkflowInputError({
        problem: "Wait for this turn to finish before summarizing.",
      });
    const replies: DiscussionSummaryReply[] = [];
    const completedReviewers = new Set<number>();
    const failures = new Map<number, string>();
    for (const step of steps) {
      if (!step.name.startsWith(prefix)) continue;
      const match = /^(\d+)-(\d+)$/.exec(step.name.slice(prefix.length));
      if (!match || !audience.includes(Number(match[2]))) continue;
      if (step.status === "failed") failures.set(Number(match[2]), step.detail ?? "review failed");
      if (step.status !== "completed" || !step.result_json) continue;
      const author = roster.participants[Number(match[2])]?.name;
      const text = WorkflowStore.jsonValue(step.result_json);
      if (author && isSummaryReply(text)) {
        completedReviewers.add(Number(match[2]));
        replies.push({ author, pass: Number(match[1]), text });
      }
    }
    if (!replies.length)
      return yield* new WorkflowInputError({
        problem: "This turn has no completed replies to summarize.",
      });
    const choice =
      action.summaryModel ??
      action.member ??
      (yield* store.discussionSummaryConfig(runId, input.summaryModel)).summaryModel;
    const selected = discussionSummaryTarget(
      message,
      roster.participants,
      roster.removedMembers,
      replies,
      choice,
    );
    if (!selected)
      return yield* new WorkflowInputError({
        problem: "Choose an active member with access to this turn.",
      });
    // Rebuild sources and publication state up to `turn` so independent rounds match `post.quotes`
    // and never expose unpublished private quotes to a broader summary audience.
    const sources = new Map<string, DiscussionSummaryQuote>();
    const published = new Set<string>();
    const stepByName = new Map(steps.map((step) => [step.name, step] as const));
    const safeLabelsByTurn = collectSafeReferenceLabelsByTurn(steps);
    let quoted: DiscussionSummaryQuote[] = [];
    let hostLanguageSample = "";
    let targetSafeQuestion = sanitizeConversationReferenceText(message.question, {
      materials: message.materials,
      safeLabels: safeLabelsByTurn.get(turn),
    });
    for (let currentTurn = 0; currentTurn <= turn; currentTurn++) {
      const currentPost = stepByName.get(discussionMessageStep(currentTurn));
      const currentMessage: DiscussionMessage | undefined =
        currentTurn === 0 && input.chat
          ? { ...input.chat, question: input.question, models: input.participants }
          : currentPost?.status === "completed" && currentPost.result_json
            ? Option.getOrUndefined(decodeDiscussionMessage(currentPost.result_json))
            : undefined;
      if (!currentMessage) continue;
      const safeQuestion = sanitizeConversationReferenceText(currentMessage.question, {
        materials: currentMessage.materials,
        safeLabels: safeLabelsByTurn.get(currentTurn),
      });
      const selections = [
        ...new Set([...currentMessage.quotes, ...(currentMessage.shares ?? [])]),
      ].filter((id) => sources.has(id));
      const currentMessageName = discussionMessageStep(currentTurn);
      if (currentMessage.visibility === "public") {
        if (
          !currentMessage.reviewTarget?.stageReviewId &&
          !currentMessage.autopilotTurn &&
          safeQuestion.trim()
        )
          hostLanguageSample = safeQuestion;
        published.add(currentMessageName);
        for (const id of selections) published.add(id);
      }
      if (currentTurn === turn) {
        targetSafeQuestion = safeQuestion;
        const visible =
          currentMessage.visibility === "independent"
            ? selections.filter((id) => published.has(id))
            : selections;
        quoted = visible.map((id) => sources.get(id)!);
        break;
      }
      sources.set(currentMessageName, {
        author:
          currentMessage.reviewTarget?.stageReviewId !== undefined ||
          currentMessage.autopilotTurn !== undefined
            ? "system"
            : "user",
        text: safeQuestion,
      });
      const turnPrefix = `reply-${currentTurn}-`;
      for (const step of steps) {
        if (step.status !== "completed" || !step.result_json || !step.name.startsWith(turnPrefix))
          continue;
        const match = /^\d+-(\d+)$/.exec(step.name.slice(turnPrefix.length));
        if (!match) continue;
        const author = roster.participants[Number(match[1])]?.name;
        const value = WorkflowStore.jsonValue(step.result_json);
        if (!author || !isSummaryReply(value)) continue;
        sources.set(step.name, { author, text: value });
        if (currentMessage.visibility === "public") published.add(step.name);
      }
    }
    const { by, project, title, brief, model, ...launch } = discussionSummaryAgent(
      input.project,
      targetSafeQuestion,
      selected,
      replies,
      quoted,
      message.reviewTarget
        ? {
            requiresVerdict: false,
            hostLanguageSample: message.reviewTarget.stageReviewId ? hostLanguageSample : undefined,
            coverage: discussionReviewCoverage(
              message,
              message.members ?? input.participants,
              completedReviewers,
              failures,
            ),
            stage: message.reviewTarget.stage,
            focus: message.reviewTarget.focus,
            reportStatus: message.reviewTarget.report?.status,
            userInstructions: yield* readReviewUserInstructions(steps, turn).pipe(
              provideDiscussionImplServices,
            ),
          }
        : undefined,
    );
    // A background step must never become the run's active agent wait on resume.
    const attempt = yield* store.stepStarted(runId, name, "step", "replace");
    const execute = Effect.gen(function* () {
      const result = yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const target = yield* link.inFlight.track(
            runId,
            agents.start({
              key: `${runId}/${name}/manual/${attempt}`,
              origin: { runId, workflow: DISCUSSION_WORKFLOW, step: name },
              project,
              title,
              prompt: brief,
              launch,
              model,
              thread: undefined,
              environment: undefined,
              outputSchema: undefined,
            }),
          );
          return yield* Effect.gen(function* () {
            yield* store.stepThread(runId, name, target.threadId, null, target.turnId, attempt);
            if ((yield* store.run(runId))?.ended_at !== null)
              return yield* Effect.fail("Discussion ended.");
            return yield* restore(agents.result(target));
          }).pipe(Effect.onError(() => interruptSummary(target)));
        }),
      );
      if (result.ending !== "completed")
        return yield* store.stepEnded(
          runId,
          name,
          "failed",
          result.detail || result.ending,
          attempt,
        );
      if (!unwrapMarkdownFence(result.reply))
        return yield* store.stepEnded(
          runId,
          name,
          "failed",
          "The model returned an empty summary.",
          attempt,
        );
      const summary = parseDiscussionSummaryResult(result.reply, by);
      yield* discussionUpdates.withLock(
        runId,
        Effect.uninterruptible(
          Effect.gen(function* () {
            const currentStep = (yield* store.steps(runId)).find((step) => step.name === name);
            if (
              currentStep === undefined ||
              currentStep.status !== "running" ||
              Number(currentStep.attempts) !== attempt
            ) {
              return;
            }
            yield* store.stepResult(runId, name, summary, undefined, true);
            yield* store.stepEnded(runId, name, "completed", null, attempt);
          }),
        ),
      );
    });
    const fiber = yield* execute.pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.catchCause((cause) =>
        store.stepEnded(runId, name, "failed", text(Cause.squash(cause)), attempt),
      ),
      Effect.onInterrupt(() =>
        store.stepEnded(runId, name, "failed", "Summary interrupted.", attempt),
      ),
      Effect.interruptible,
      Effect.forkIn(scope, { startImmediately: true }),
    );
    trackTurnTask(runId, fiber, turn);
  }, Effect.uninterruptible);
  const sendDiscussionDetailed = Effect.fn("Workflows.sendDiscussion")(function* (
    runId: string,
    turn: number,
    first: DiscussionInput,
    message: DiscussionMessage,
    options: Parameters<Workflows["Service"]["signal"]>[2],
    interrupt = false,
    serverAuthored = false,
  ) {
    const address = { runId, wait: discussionMessageStep(turn) };
    const { id } = options;
    if (yield* store.signalSeen(id)) {
      return { delivery: "already_delivered" as const, retainedAttachmentIds: [] as string[] };
    }
    const pending = yield* store.mailNext([address]);
    if (pending && !interrupt) {
      if (pending.signalId === id) {
        return { delivery: "buffered" as const, retainedAttachmentIds: [] as string[] };
      }
      return yield* new WorkflowInputError({
        problem: "A message is already queued for this turn.",
      });
    }
    const steps = yield* store.steps(runId);
    const roster = discussionRoster(first, steps);
    // Only the server can pin a turn's membership. Old turns replay against the initial roster.
    const { members: _members, removedMembers: _removedMembers, ...post } = message;
    const stamped: DiscussionMessage = {
      ...post,
      ...(roster.participants.length > first.participants.length
        ? { members: roster.participants }
        : {}),
      ...(roster.removedMembers.length ? { removedMembers: roster.removedMembers } : {}),
    };
    if (!serverAuthored && stamped.autopilotTurn !== undefined) {
      return yield* new WorkflowInputError({
        problem: "Autopilot turn metadata is managed by the server.",
      });
    }
    if (
      !serverAuthored &&
      stamped.reviewTarget !== undefined &&
      (stamped.reviewTarget.stageReviewId !== undefined ||
        stamped.reviewTarget.autopilotId !== undefined ||
        stamped.reviewTarget.isFinalAudit !== undefined ||
        stamped.reviewTarget.stage !== undefined ||
        stamped.reviewTarget.focus !== undefined ||
        stamped.reviewTarget.frozenTargetOid !== undefined ||
        stamped.reviewTarget.frozenCompareBase !== undefined ||
        stamped.reviewTarget.frozenSnapshotRef !== undefined ||
        stamped.reviewTarget.frozenBranch !== undefined ||
        stamped.reviewTarget.frozenDirty !== undefined ||
        stamped.reviewTarget.report !== undefined ||
        stamped.reviewTarget.screenshotImport !== undefined ||
        stamped.reviewTarget.requiresVerdict !== undefined ||
        stamped.reviewTarget.skippedOutsideRootScreenshotCount !== undefined)
    ) {
      return yield* new WorkflowInputError({
        problem: "Stage review metadata is managed by the server.",
      });
    }
    const problem = discussionMessageProblem(
      stamped,
      roster.participants.length,
      (key) => {
        const match = /^reply-(\d+)-0-\d+$/.exec(key);
        if (!match || Number(match[1]) >= turn) return false;
        const reply = steps.find((step) => step.name === key);
        if (!reply?.result_json || reply.status !== "completed") return false;
        const text = WorkflowStore.jsonValue(reply.result_json);
        if (typeof text !== "string" || !text.trim()) return false;
        if (Number(match[1]) === 0) return first.chat?.visibility === "independent";
        const source = steps.find((step) => step.name === discussionMessageStep(Number(match[1])));
        if (!source?.result_json) return false;
        const decoded = decodeDiscussionMessage(source.result_json);
        return Option.isSome(decoded) && decoded.value.visibility === "independent";
      },
      (key) => {
        if (key === discussionMessageStep(0)) return turn > 0;
        const match = /^(?:reply-(\d+)-\d+-\d+|message-(\d+))$/.exec(key);
        if (!match || Number(match[1] ?? match[2]) >= turn) return false;
        const step = steps.find((item) => item.name === key);
        if (!step?.result_json || step.status !== "completed") return false;
        if (match[2]) return Option.isSome(decodeDiscussionMessage(step.result_json));
        const value = WorkflowStore.jsonValue(step.result_json);
        return isSummaryReply(value);
      },
      roster.removedMembers,
    );
    if (problem) return yield* new WorkflowInputError({ problem });
    yield* validateDiscussionConversationReferences({
      materials: stamped.materials,
      currentRunId: runId,
      store,
    }).pipe(provideDiscussionImplServices);
    if (stamped.reviewTarget !== undefined) {
      const linkedImplForReview = resolveDiscussionImplementations(
        steps
          .filter((step) => step.name.startsWith("impl-"))
          .map(({ name, status, result_json }) => ({
            name,
            status,
            result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          })),
      ).findLast((item) => item.threadId === stamped.reviewTarget!.threadId);
      yield* validateDiscussionImplementationThread({
        discussionProject: first.project,
        threadId: stamped.reviewTarget.threadId,
        forReview: stamped.reviewTarget.frozenTargetOid === undefined,
        runId,
        readFreshImplSteps: () =>
          stepsByPrefix(runId, "impl-").pipe(
            Effect.map((rows) =>
              rows
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                })),
            ),
          ),
        ...(linkedImplForReview?.workspace === undefined
          ? {}
          : { linkedWorkspace: linkedImplForReview.workspace }),
        ...(linkedImplForReview === undefined ? {} : { wasLinked: true }),
      }).pipe(
        provideDiscussionImplServices,
        Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
      );
    }
    const waiting = yield* store.waitAt(address);
    if (!waiting && !(yield* store.discussionCanQueue(runId, turn)))
      return yield* new WorkflowInputError({
        problem: "The discussion has changed. Check the latest messages.",
      });
    if (pending?.signalId === id) {
      if (!waiting) yield* stopDiscussionTurn(runId, turn - 1, true);
      return { delivery: "buffered" as const, retainedAttachmentIds: [] as string[] };
    }
    const pendingUserMessage =
      pending && stageReviewIdFromMail(pending) === null
        ? Option.getOrUndefined(decodeDiscussionMessage(pending.valueJson))
        : undefined;
    const pendingAttachmentsById = new Map(
      (pendingUserMessage?.materials?.attachments ?? []).map(
        (attachment) => [attachment.id, attachment] as const,
      ),
    );
    const reusesQueuedAttachments =
      interrupt &&
      Boolean(stamped.materials?.attachments.length) &&
      stamped.materials!.attachments.every((attachment) => {
        const queued = pendingAttachmentsById.get(attachment.id);
        return (
          queued !== undefined &&
          !AttachmentClaims.attachmentIsPendingUpload(attachment) &&
          queued.type === attachment.type &&
          queued.name === attachment.name &&
          queued.mimeType === attachment.mimeType &&
          queued.sizeBytes === attachment.sizeBytes
        );
      });
    let accepted = false;
    const retained =
      stamped.materials?.attachments.length && !reusesQueuedAttachments
        ? {
            ...stamped,
            materials: yield* retainMaterials(
              runId,
              stamped.materials,
              Effect.gen(function* () {
                // A wake can fail after the durable claim. Its recovery still needs the files.
                return (
                  accepted ||
                  (yield* store.signalSeen(id)) ||
                  (yield* store.mailSender(id)) !== undefined
                );
              }),
            ),
          }
        : stamped;
    if (pending) {
      const deleted = yield* cancelStageReviewForMailLocked(
        runId,
        pending,
        turn,
        "Queued stage review was replaced by another message.",
        "queued_replaced",
      );
      if (!deleted) {
        return yield* new WorkflowInputError({
          problem: "The discussion has changed. Check the latest messages.",
        });
      }
    }
    if (!waiting && interrupt) yield* stopDiscussionTurn(runId, turn - 1, true);
    // A discussion wait is unique per turn. Its durable mail bridges the last reply and wait opening.
    const delivered = yield* signalWait(
      address,
      encodeDiscussionMessage(retained),
      options,
      waiting ? { questionToken: waiting.token } : "signal",
    );
    const retainedAttachmentIds =
      retained.materials?.attachments.map((attachment) => attachment.id) ?? [];
    if (delivered === "delivered" || delivered === "buffered") {
      accepted = true;
      const row = yield* store.run(runId);
      if (row && row.ended_at === null && isDiscussionArchived(toRun(row)))
        yield* store.discussionTags(runId, "unarchive");
    }
    if (delivered === "buffered") {
      return { delivery: delivered, retainedAttachmentIds };
    }
    if (delivered !== "delivered" && !(yield* store.signalSeen(id))) {
      return yield* new WorkflowInputError({
        problem: "Another message arrived first. Check the latest messages.",
      });
    }
    return { delivery: delivered, retainedAttachmentIds };
  }, Effect.scoped);
  const sendDiscussion = (
    runId: string,
    turn: number,
    first: DiscussionInput,
    message: DiscussionMessage,
    options: Parameters<Workflows["Service"]["signal"]>[2],
    interrupt = false,
  ) =>
    sendDiscussionDetailed(runId, turn, first, message, options, interrupt, false).pipe(
      Effect.map(({ delivery }) => delivery),
    );

  const stageReviewsOf = (steps: ReadonlyArray<WorkflowStore.StepRow>) =>
    resolveDiscussionStageReviews(
      steps
        .filter((step) => step.name.startsWith("stage-review-"))
        .map(({ name, status, result_json }) => ({
          name,
          status,
          result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
        })),
    );
  const stageReviewSignalId = (reviewId: string, turn: number) =>
    `stage-review:${reviewId}:t${turn}`;
  const isStageReviewSignalId = (signalId: string, reviewId: string) =>
    signalId === `stage-review:${reviewId}` || signalId.startsWith(`stage-review:${reviewId}:t`);
  const stageReviewIdFromMail = (
    pending: { readonly signalId: string; readonly valueJson: string } | undefined,
  ): string | null => {
    if (!pending) return null;
    const decoded = decodeDiscussionMessage(pending.valueJson);
    if (Option.isSome(decoded) && decoded.value.reviewTarget?.stageReviewId !== undefined) {
      return decoded.value.reviewTarget.stageReviewId;
    }
    const match = /^stage-review:(.+?)(?::t\d+)?$/.exec(pending.signalId);
    return match ? match[1]! : null;
  };
  const findConsumedStageReviewTurn = (
    steps: ReadonlyArray<WorkflowStore.StepRow>,
    reviewId: string,
  ): { readonly turn: number; readonly message: DiscussionMessage } | null => {
    for (const step of steps) {
      if (step.status !== "completed" || !step.result_json) continue;
      const match = /^message-(\d+)$/.exec(step.name);
      if (!match) continue;
      const decoded = decodeDiscussionMessage(step.result_json);
      if (Option.isSome(decoded) && decoded.value.reviewTarget?.stageReviewId === reviewId) {
        return { turn: Number(match[1]), message: decoded.value };
      }
    }
    return null;
  };
  const turnBelongsToStageReview = (
    steps: ReadonlyArray<WorkflowStore.StepRow>,
    turn: number,
    reviewId: string,
  ): boolean => {
    const messageStep = steps.find((step) => step.name === discussionMessageStep(turn));
    if (!messageStep?.result_json) return false;
    const decoded = decodeDiscussionMessage(messageStep.result_json);
    return Option.isSome(decoded) && decoded.value.reviewTarget?.stageReviewId === reviewId;
  };
  const readLaunchIntents = (prefix: string) =>
    keyValues.list(prefix).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const decoded = decodeStageReviewLaunchIntent(row.valueJson);
          return Option.isSome(decoded) ? [{ key: row.key, intent: decoded.value }] : [];
        }),
      ),
    );
  const inspectImplementationThreadAvailability = Effect.fn(
    "WorkflowEngine.inspectImplementationThreadAvailability",
  )(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<
    | { readonly state: "available"; readonly projectId: ProjectId }
    | { readonly state: "archived_or_deleted" }
    | { readonly state: "transient_error" }
  > {
    if (Option.isNone(threadManagement)) {
      return { state: "transient_error" as const };
    }
    const res = yield* Effect.result(
      threadManagement.value
        .getThreadShell(threadId)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
    );
    if (Result.isFailure(res)) {
      return { state: "transient_error" as const };
    }
    const shell = res.success;
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
      return { state: "archived_or_deleted" as const };
    }
    return { state: "available" as const, projectId: shell.projectId };
  });
  const stageReviewWatcherKey = (runId: string, reviewId: string) => `${runId}/${reviewId}`;
  const stageReviewAutoReviseWatcherKey = (runId: string, reviewId: string) =>
    `${runId}/autorevise:${reviewId}`;
  const interruptStageReviewWatchers = Effect.fn("WorkflowEngine.interruptStageReviewWatchers")(
    function* (runId: string, reviewId?: string) {
      const fibers: Array<Fiber.Fiber<void>> = [];
      const primaryKey = reviewId !== undefined ? stageReviewWatcherKey(runId, reviewId) : null;
      const autoReviseKey =
        reviewId !== undefined ? stageReviewAutoReviseWatcherKey(runId, reviewId) : null;
      for (const [key, fiber] of stageReviewWatchers) {
        if (
          reviewId !== undefined
            ? key === primaryKey || key === autoReviseKey
            : key.startsWith(`${runId}/`)
        ) {
          stageReviewWatchers.delete(key);
          fibers.push(fiber);
        }
      }
      for (const fiber of fibers) {
        yield* Fiber.interrupt(fiber).pipe(Effect.forkIn(scope));
      }
    },
  );
  const resolveDiscussionProjectWorkspaceRoot = Effect.fn(
    "WorkflowEngine.resolveDiscussionProjectWorkspaceRoot",
  )(function* (discussionProject: string | undefined): Effect.fn.Return<string | null> {
    if (discussionProject === undefined) return null;
    if (isProjectPath(discussionProject)) return discussionProject;
    if (Option.isNone(projectService)) return null;
    const found = yield* projectService.value.getById(ProjectId.make(discussionProject)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.orElseSucceed(() => Option.none()),
    );
    return Option.isSome(found) ? found.value.workspaceRoot : null;
  });
  const cleanupUnpublishedStageReviewResources = Effect.fn(
    "WorkflowEngine.cleanupUnpublishedStageReviewResources",
  )(function* (input: {
    readonly runId: string;
    readonly reviewId: string;
    readonly record?: DiscussionStageReviewRecord | undefined;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly snapshotRef?: string | null | undefined;
    readonly implCwd?: string | null | undefined;
    readonly discussionProject?: string | undefined;
  }): Effect.fn.Return<void> {
    const latestSteps = yield* store.steps(input.runId);
    const latestRecord =
      stageReviewsOf(latestSteps).find((item) => item.reviewId === input.reviewId) ?? input.record;
    if (latestRecord === undefined) return;
    const isTerminalRejected =
      latestRecord.status === "cancelled" || latestRecord.status === "failed";
    const hasExplicitInFlight =
      (input.attachments !== undefined && input.attachments.length > 0) ||
      (input.snapshotRef !== undefined && input.snapshotRef !== null);
    if (!isTerminalRejected && !hasExplicitInFlight) return;
    const consumed = findConsumedStageReviewTurn(latestSteps, input.reviewId) !== null;
    const checkTurn = latestRecord.reviewTurn ?? latestRecord.preparedTurn;
    const publishedToQueueOrClaim =
      checkTurn !== undefined &&
      (yield* store.mailOrSignalState(
        { runId: input.runId, wait: discussionMessageStep(checkTurn) },
        [stageReviewSignalId(input.reviewId, checkTurn), `stage-review:${input.reviewId}`],
      )) !== "absent";
    if (consumed || publishedToQueueOrClaim) return;

    const attachmentsToClean =
      input.attachments !== undefined && input.attachments.length > 0
        ? input.attachments
        : (latestRecord.preparedAttachments ?? []);
    if (attachmentsToClean.length > 0) {
      yield* cleanupPendingStageReviewAttachments(attachmentsToClean).pipe(
        provideDiscussionImplServices,
        Effect.ignore,
      );
    }

    const refToClean = input.snapshotRef ?? latestRecord.snapshotRef ?? null;
    const allReviewsForCleanup = stageReviewsOf(latestSteps);
    // Keep frozen snapshot refs whenever the review itself is still recoverable for snapshot
    // re-review, borrowed by a rerun, or shared with another review (deleteDiscussion reclaims all).
    const unrecoverableReason =
      latestRecord.reasonCode === "thread_deleted_or_archived" ||
      latestRecord.reasonCode === "thread_unlinked" ||
      latestRecord.reasonCode === "newer_run_started";
    const refRecoverable =
      latestRecord.report !== undefined &&
      latestRecord.snapshotRef != null &&
      (latestRecord.status === "failed" || latestRecord.status === "cancelled") &&
      !unrecoverableReason &&
      !isDiscussionStageReviewSuperseded(
        latestSteps.map(({ name, status, result_json, ended_at }) => ({
          name,
          status,
          result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          endedAt: ended_at,
        })),
        latestRecord,
      );
    const refSharedOrRecoverable =
      refToClean !== null &&
      (latestRecord.parentReviewId !== undefined ||
        refRecoverable ||
        allReviewsForCleanup.some(
          (other) => other.reviewId !== input.reviewId && other.snapshotRef === refToClean,
        ));
    if (refToClean !== null && !refSharedOrRecoverable) {
      let discussionProject = input.discussionProject;
      if (discussionProject === undefined) {
        const row = yield* store.run(input.runId);
        if (row?.input_json != null) {
          const decoded = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
          if (Option.isSome(decoded)) discussionProject = decoded.value.project;
        }
      }
      let validatedCwd: string | null = null;
      if (discussionProject !== undefined) {
        const validated = yield* Effect.result(
          validateDiscussionImplementationThread({
            discussionProject,
            threadId: latestRecord.threadId,
          }).pipe(provideDiscussionImplServices),
        );
        if (Result.isSuccess(validated)) {
          validatedCwd = validated.success.cwd;
        }
      }
      // Always include the discussion project's main repository as fallback when the
      // implementation thread or its worktree directory has already been deleted on disk.
      const projectWorkspaceRoot = yield* resolveDiscussionProjectWorkspaceRoot(discussionProject);
      yield* deleteStageReviewSnapshotRefFromCandidates(
        [input.implCwd, validatedCwd, projectWorkspaceRoot],
        refToClean,
      ).pipe(provideDiscussionImplServices, Effect.ignore);
    }
  });
  const cleanupStageReviewResourcesIfEnded = Effect.fn(
    "WorkflowEngine.cleanupStageReviewResourcesIfEnded",
  )(function* (runId: string, record: DiscussionStageReviewRecord) {
    if (
      (record.status === "cancelled" || record.status === "failed") &&
      ((record.preparedAttachments !== undefined && record.preparedAttachments.length > 0) ||
        (record.snapshotRef !== undefined && record.snapshotRef !== null))
    ) {
      yield* cleanupUnpublishedStageReviewResources({
        runId,
        reviewId: record.reviewId,
        record,
      });
    }
  });
  const recordStageReviewLocked = Effect.fn("WorkflowEngine.recordStageReviewLocked")(function* (
    runId: string,
    record: DiscussionStageReviewRecord,
  ) {
    if ((yield* store.run(runId)) === undefined) return;
    const steps = yield* store.steps(runId);
    const seq = nextDiscussionStageReviewSeq(steps);
    const encoded = encodeStageReviewRecord(record);
    if (record.status === "cancelled") {
      // Every effective cancellation atomically persists the chain-wide stop marker so
      // concurrent crash recovery or follow-up actions can never continue a cancelled chain.
      const rootId = stageReviewRootId(record);
      const existingStop = yield* readStageReviewChainStop(runId, rootId);
      const kvSets =
        existingStop === undefined
          ? [
              {
                key: stageReviewStopKey(runId, rootId),
                valueJson: WorkflowStore.jsonText(
                  encodeStageReviewChainStop({
                    runId,
                    rootReviewId: rootId,
                    stoppedAt: record.updatedAt,
                    reasonCode: record.reasonCode ?? "cancelled_by_user",
                    reason: record.reason ?? "Cancelled.",
                  }),
                ),
              },
            ]
          : [];
      yield* store.recordDiscussionBatch(
        runId,
        [{ name: discussionStageReviewStep(seq), change: encoded }],
        kvSets.length > 0 ? { sets: kvSets } : undefined,
      );
    } else {
      yield* store.recordDiscussionChange(runId, discussionStageReviewStep(seq), encoded);
    }
    yield* cleanupStageReviewResourcesIfEnded(runId, record);
  });
  const cancelStageReviewForMailLocked = Effect.fn("WorkflowEngine.cancelStageReviewForMailLocked")(
    function* (
      runId: string,
      pending: { readonly signalId: string; readonly valueJson: string },
      candidateTurn: number,
      reason: string,
      reasonCode: DiscussionStageReviewReasonCode,
    ): Effect.fn.Return<boolean, WorkflowInputError> {
      const deleted = yield* store.mailDeleteIfPresent(pending.signalId);
      const targetReviewId = stageReviewIdFromMail(pending);
      if (targetReviewId === null) return deleted;
      const steps = yield* store.steps(runId);
      const existing = stageReviewsOf(steps).find((item) => item.reviewId === targetReviewId);
      if (!existing || (existing.status !== "armed" && existing.status !== "reviewing")) {
        return deleted;
      }
      if (!deleted) {
        // Mail was concurrently claimed by deliverEarly before deletion; stop the owned turn
        // before marking the stage review cancelled so stop failures are never silently swallowed.
        yield* stopOwnedStageReviewTurnLocked(
          runId,
          steps,
          existing.reviewId,
          existing.reviewTurn ?? existing.preparedTurn ?? candidateTurn,
        );
      }
      yield* recordStageReviewLocked(runId, {
        ...existing,
        status: "cancelled",
        reasonCode,
        reason,
        updatedAt: yield* nowIsoTimestamp,
      });
      yield* interruptStageReviewWatchers(runId, existing.reviewId);
      return deleted;
    },
  );
  const stopOwnedStageReviewTurnLocked = Effect.fn("WorkflowEngine.stopOwnedStageReviewTurnLocked")(
    function* (
      runId: string,
      steps: ReadonlyArray<WorkflowStore.StepRow>,
      reviewId: string,
      candidateTurn: number,
    ) {
      const pending = yield* store.mailNext([
        { runId, wait: discussionMessageStep(candidateTurn) },
      ]);
      if (
        pending &&
        (isStageReviewSignalId(pending.signalId, reviewId) ||
          stageReviewIdFromMail(pending) === reviewId)
      ) {
        if (yield* store.mailDeleteIfPresent(pending.signalId)) {
          return;
        }
      }
      const completedMessageStep = steps.find(
        (step) =>
          step.name === discussionMessageStep(candidateTurn) &&
          step.status === "completed" &&
          step.result_json !== null,
      );
      if (completedMessageStep !== undefined) {
        if (turnBelongsToStageReview(steps, candidateTurn, reviewId)) {
          yield* stopDiscussionTurn(runId, candidateTurn, true);
        }
        return;
      }
      // Mail can be claimed by waitSignalled/mailDeliver in the window before message-<turn>
      // writes its completed step row. `signalSeen` flips atomically in the claiming transaction,
      // proving this review owns candidateTurn so we can mark the turn stopped before it runs.
      const claimedByThisReview =
        (yield* store.signalSeen(stageReviewSignalId(reviewId, candidateTurn))) ||
        (yield* store.signalSeen(`stage-review:${reviewId}`));
      if (
        claimedByThisReview &&
        !steps.some((step) => step.name === discussionMessageStep(candidateTurn + 1))
      ) {
        yield* store.mark(runId, discussionStopKey(candidateTurn));
        yield* stopDiscussionTurn(runId, candidateTurn, true);
      }
    },
  );
  const stageReviewRootId = (
    record: Pick<DiscussionStageReviewRecord, "reviewId" | "rootReviewId">,
  ): string => record.rootReviewId ?? record.reviewId;
  const stageReviewAuthKey = (runId: string, rootReviewId: string) =>
    `${DISCUSSION_STAGE_REVIEW_AUTH_KEY_PREFIX}${runId}:${rootReviewId}`;
  const stageReviewStopKey = (runId: string, rootReviewId: string) =>
    `${DISCUSSION_STAGE_REVIEW_STOP_KEY_PREFIX}${runId}:${rootReviewId}`;
  const stageReviewAutoReviseKey = (runId: string, parentReviewId: string) =>
    `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:${parentReviewId}`;
  const stageReviewCollectEpochKey = (runId: string, reviewId: string, attempt: number) =>
    `${DISCUSSION_STAGE_REVIEW_COLLECT_EPOCH_KEY_PREFIX}${runId}:${reviewId}:${attempt}`;
  type StageReviewCollectEpochState = {
    readonly epoch: number;
    readonly dispatchedAfterRunId?: RunId | undefined;
  };
  const parseStageReviewCollectEpochState = (
    raw: string | undefined,
  ): StageReviewCollectEpochState => {
    if (raw === undefined) return { epoch: 0 };
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return { epoch: Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0 };
    }
    try {
      const parsed = JSON.parse(trimmed) as {
        readonly epoch?: unknown;
        readonly dispatchedAfterRunId?: unknown;
      };
      const epoch =
        typeof parsed?.epoch === "number" && Number.isSafeInteger(parsed.epoch) && parsed.epoch > 0
          ? parsed.epoch
          : 0;
      const dispatchedAfterRunId =
        typeof parsed?.dispatchedAfterRunId === "string" &&
        parsed.dispatchedAfterRunId.trim().length > 0
          ? RunId.make(parsed.dispatchedAfterRunId)
          : undefined;
      return {
        epoch,
        ...(dispatchedAfterRunId === undefined ? {} : { dispatchedAfterRunId }),
      };
    } catch {
      return { epoch: 0 };
    }
  };
  const readStageReviewChainStop = (runId: string, rootReviewId: string) =>
    keyValues.get(stageReviewStopKey(runId, rootReviewId)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((raw) =>
        raw === undefined ? undefined : Option.getOrUndefined(decodeStageReviewChainStop(raw)),
      ),
    );
  const readPendingAutoReviseIntents = (prefix: string) =>
    keyValues.list(prefix).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const decoded = decodeStageReviewAutoReviseIntent(row.valueJson);
          return Option.isSome(decoded) ? [{ key: row.key, intent: decoded.value }] : [];
        }),
      ),
    );
  const sanitizePublicStageStepResult = (stepName: string, value: Schema.Json): Schema.Json => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    if (stepName.startsWith("stage-review-")) {
      const record = value as Record<string, Schema.Json>;
      const report = record.report;
      if (
        report !== null &&
        typeof report === "object" &&
        !Array.isArray(report) &&
        "screenshots" in report &&
        (report as { readonly screenshots?: unknown }).screenshots !== undefined
      ) {
        return {
          ...record,
          report: sanitizeStageReportForPublicDisplay(
            report as unknown as DiscussionStageReport,
          ) as unknown as Schema.Json,
        };
      }
      return value;
    }
    if (stepName.startsWith("message-")) {
      const message = value as Record<string, Schema.Json>;
      const reviewTarget = message.reviewTarget;
      if (
        reviewTarget !== null &&
        typeof reviewTarget === "object" &&
        !Array.isArray(reviewTarget)
      ) {
        const target = reviewTarget as Record<string, Schema.Json>;
        const report = target.report;
        if (
          report !== null &&
          typeof report === "object" &&
          !Array.isArray(report) &&
          "screenshots" in report &&
          (report as { readonly screenshots?: unknown }).screenshots !== undefined
        ) {
          return {
            ...message,
            reviewTarget: {
              ...target,
              report: sanitizeStageReportForPublicDisplay(
                report as unknown as DiscussionStageReport,
              ) as unknown as Schema.Json,
            },
          };
        }
      }
    }
    return value;
  };
  const readStageReviewAutoAuth = (runId: string, rootReviewId: string) =>
    keyValues.get(stageReviewAuthKey(runId, rootReviewId)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((raw) =>
        raw === undefined ? undefined : Option.getOrUndefined(decodeStageReviewAutoAuth(raw)),
      ),
    );
  const autopilotLatestEntry = (
    steps: ReadonlyArray<WorkflowStore.StepRow>,
  ): { readonly seq: number; readonly record: DiscussionAutopilotRecord } | null =>
    resolveDiscussionAutopilotWithSeq(
      steps
        .filter((step) => step.name.startsWith("autopilot-"))
        .map(({ name, status, result_json }) => ({
          name,
          status,
          result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
        })),
    );
  const autopilotOf = (steps: ReadonlyArray<WorkflowStore.StepRow>) =>
    autopilotLatestEntry(steps)?.record ?? null;
  const autopilotAuthKey = (runId: string, autopilotId: string) =>
    `${DISCUSSION_AUTOPILOT_AUTH_KEY_PREFIX}${runId}:${autopilotId}`;
  const autopilotStopKey = (runId: string, autopilotId: string) =>
    `${DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX}${runId}:${autopilotId}`;
  const autopilotIntentKey = (runId: string, autopilotId: string) =>
    `${DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX}${runId}:${autopilotId}`;
  const autopilotDispatchPrefix = (runId: string, autopilotId: string) =>
    `${DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX}${runId}:${autopilotId}:`;
  const autopilotDispatchRecordKey = (runId: string, autopilotId: string, dispatchId: string) =>
    `${DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX}${runId}:${autopilotId}:${dispatchId}`;
  const computeSummaryStepKey = Effect.fn("WorkflowEngine.computeSummaryStepKey")(function* (
    steps: ReadonlyArray<WorkflowStore.StepRow>,
    turn: number | undefined,
  ): Effect.fn.Return<string | undefined> {
    if (turn === undefined) return undefined;
    const summaryStep = steps.find(
      (step) =>
        step.name === discussionSummaryStep(turn) &&
        step.status === "completed" &&
        step.result_json !== null,
    );
    if (summaryStep === undefined || summaryStep.result_json === null) return undefined;
    return yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${summaryStep.ended_at ?? ""}\0${summaryStep.result_json}`),
    );
  });
  const persistAutopilotPendingDispatchLocked = Effect.fn(
    "WorkflowEngine.persistAutopilotPendingDispatchLocked",
  )(function* (record: AutopilotPendingDispatchRecord) {
    if ((yield* readAutopilotStop(record.runId, record.autopilotId)) !== undefined) {
      return {
        ok: false as const,
        key: autopilotDispatchRecordKey(record.runId, record.autopilotId, record.dispatchId),
      };
    }
    const key = autopilotDispatchRecordKey(record.runId, record.autopilotId, record.dispatchId);
    yield* keyValues
      .set(key, WorkflowStore.jsonText(encodeAutopilotPendingDispatch(record)))
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    return { ok: true as const, key };
  });
  const autopilotResumeKey = Effect.fn("WorkflowEngine.autopilotResumeKey")(function* (
    runId: string,
    idempotencyKey: string,
  ) {
    const keyHash = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${runId}\0${idempotencyKey}`),
    );
    return `${DISCUSSION_AUTOPILOT_RESUME_KEY_PREFIX}${runId}:${keyHash.slice(0, 32)}`;
  });
  const readAutopilotResumeReceipt = Effect.fn("WorkflowEngine.readAutopilotResumeReceipt")(
    function* (runId: string, idempotencyKey: string) {
      const key = yield* autopilotResumeKey(runId, idempotencyKey);
      const raw = yield* keyValues
        .get(key)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      return {
        key,
        receipt:
          raw === undefined ? undefined : Option.getOrUndefined(decodeAutopilotResumeReceipt(raw)),
      };
    },
  );
  const projectPublicDiscussionTurns = (
    discussion: DiscussionInput,
    steps: ReadonlyArray<WorkflowStore.StepRow>,
  ) => {
    const roster = discussionRoster(discussion, steps);
    const messagesByTurn = new Map<number, DiscussionMessage>();
    if (discussion.chat) {
      messagesByTurn.set(0, {
        ...discussion.chat,
        question: discussion.question,
        models: discussion.participants,
      });
    }
    const repliesByTurn = new Map<
      number,
      Array<{
        readonly step: string;
        readonly pass: number;
        readonly member: number;
        readonly author: string;
        readonly text: string;
      }>
    >();
    const summariesByTurn = new Map<number, DiscussionRoundSummary>();
    const safeLabelsByTurn = collectSafeReferenceLabelsByTurn(steps);
    for (const step of steps) {
      if (step.status !== "completed" || step.result_json === null) continue;
      const msgMatch = /^message-(\d+)$/.exec(step.name);
      if (msgMatch) {
        const turn = Number(msgMatch[1]);
        const decoded = decodeDiscussionMessage(step.result_json);
        if (Option.isSome(decoded)) {
          messagesByTurn.set(turn, decoded.value);
        }
        continue;
      }
      const replyMatch = /^reply-(\d+)-(\d+)-(\d+)$/.exec(step.name);
      if (replyMatch) {
        const turn = Number(replyMatch[1]);
        const pass = Number(replyMatch[2]);
        const member = Number(replyMatch[3]);
        const textValue = WorkflowStore.jsonValue(step.result_json);
        if (isSummaryReply(textValue)) {
          const list = repliesByTurn.get(turn) ?? [];
          list.push({
            step: step.name,
            pass,
            member,
            author: roster.participants[member]?.name ?? `Member ${member}`,
            text: textValue,
          });
          repliesByTurn.set(turn, list);
        }
        continue;
      }
      const sumMatch = /^summary-(\d+)$/.exec(step.name);
      if (sumMatch) {
        const turn = Number(sumMatch[1]);
        const decoded = decodeRoundSummary(WorkflowStore.jsonValue(step.result_json));
        if (Option.isSome(decoded)) {
          summariesByTurn.set(turn, decoded.value);
        }
      }
    }
    const sources = new Map<string, DiscussionSummaryQuote>();
    const publicTurns: Array<{
      readonly turn: number;
      readonly message: DiscussionMessage;
      readonly replies: ReadonlyArray<{
        readonly step: string;
        readonly pass: number;
        readonly member: number;
        readonly author: string;
        readonly text: string;
      }>;
      readonly quotes: ReadonlyArray<DiscussionSummaryQuote>;
      readonly summary: DiscussionRoundSummary | undefined;
    }> = [];
    for (const [turn, message] of [...messagesByTurn.entries()].toSorted(([a], [b]) => a - b)) {
      const turnMembers = message.members ?? discussion.participants;
      const isPublic =
        message.visibility === "public" &&
        discussionScope(message, turnMembers.length) === "public";
      const safeQuestion = sanitizeConversationReferenceText(message.question, {
        materials: message.materials,
        safeLabels: safeLabelsByTurn.get(turn),
      });
      const safeMessage: DiscussionMessage =
        safeQuestion === message.question ? message : { ...message, question: safeQuestion };
      const selections = [...new Set([...message.quotes, ...(message.shares ?? [])])].filter((id) =>
        sources.has(id),
      );
      const quotes = selections.map((id) => sources.get(id)!);
      const turnAuthor =
        message.reviewTarget?.stageReviewId !== undefined || message.autopilotTurn !== undefined
          ? "system"
          : "user";
      sources.set(discussionMessageStep(turn), {
        author: turnAuthor,
        text: safeQuestion,
      });
      const turnReplies = (repliesByTurn.get(turn) ?? []).toSorted(
        (left, right) => left.pass - right.pass || left.member - right.member,
      );
      for (const reply of turnReplies) {
        sources.set(reply.step, { author: reply.author, text: reply.text });
      }
      if (!isPublic) continue;
      publicTurns.push({
        turn,
        message: safeMessage,
        replies: turnReplies,
        quotes,
        summary: summariesByTurn.get(turn),
      });
    }
    const firstPublicUserTurn = publicTurns.find(
      (entry) =>
        entry.message.reviewTarget?.stageReviewId === undefined &&
        entry.message.autopilotTurn === undefined &&
        entry.message.question.trim().length > 0,
    );
    const initialPublicRequirement =
      firstPublicUserTurn?.message.question.trim() ??
      publicTurns
        .find((entry) => entry.message.question.trim().length > 0)
        ?.message.question.trim() ??
      "";
    const latestPublicTurn = publicTurns.at(-1);
    return {
      publicTurns,
      initialPublicRequirement,
      latestPublicTurn,
      hasNewerPublicTurnAfter: (turn: number) => publicTurns.some((entry) => entry.turn > turn),
      getPublicTurn: (turn: number) => publicTurns.find((entry) => entry.turn === turn),
    };
  };
  const hasPendingPublicMail = Effect.fn("WorkflowEngine.hasPendingPublicMail")(function* (
    runId: string,
    discussion: DiscussionInput,
    steps: ReadonlyArray<WorkflowStore.StepRow>,
  ) {
    const nextTurn = nextDiscussionTurn(steps);
    const pending = yield* store.mailNext([{ runId, wait: discussionMessageStep(nextTurn) }]);
    if (pending === undefined) return false;
    const decoded = decodeDiscussionMessage(pending.valueJson);
    if (Option.isNone(decoded)) return false;
    const msg = decoded.value;
    const roster = discussionRoster(discussion, steps);
    const turnMembers = msg.members ?? roster.participants;
    return msg.visibility === "public" && discussionScope(msg, turnMembers.length) === "public";
  });
  const readAutopilotAuth = (runId: string, autopilotId: string) =>
    keyValues.get(autopilotAuthKey(runId, autopilotId)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((raw) =>
        raw === undefined ? undefined : Option.getOrUndefined(decodeAutopilotAuth(raw)),
      ),
    );
  const readAutopilotStop = (runId: string, autopilotId: string) =>
    keyValues.get(autopilotStopKey(runId, autopilotId)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((raw) =>
        raw === undefined ? undefined : Option.getOrUndefined(decodeAutopilotStop(raw)),
      ),
    );
  const readAutopilotPendingIntent = (runId: string, autopilotId: string) =>
    keyValues.get(autopilotIntentKey(runId, autopilotId)).pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.map((raw) =>
        raw === undefined ? undefined : Option.getOrUndefined(decodeAutopilotPendingIntent(raw)),
      ),
    );
  const interruptAutopilotWatcher = Effect.fn("WorkflowEngine.interruptAutopilotWatcher")(
    function* (runId: string) {
      const fiber = autopilotWatchers.get(runId);
      if (fiber === undefined) return;
      autopilotWatchers.delete(runId);
      yield* Fiber.interrupt(fiber).pipe(Effect.forkIn(scope));
    },
  );
  const recordAutopilotLocked = Effect.fn("WorkflowEngine.recordAutopilotLocked")(function* (
    runId: string,
    record: DiscussionAutopilotRecord,
    kv?: {
      readonly sets?: ReadonlyArray<{ readonly key: string; readonly valueJson: string }>;
      readonly deletes?: ReadonlyArray<string>;
    },
  ) {
    if ((yield* store.run(runId)) === undefined) return;
    const steps = yield* store.steps(runId);
    const seq = nextDiscussionAutopilotSeq(steps);
    yield* store.recordDiscussionBatch(
      runId,
      [{ name: discussionAutopilotStep(seq), change: encodeAutopilotRecord(record) }],
      kv,
    );
  });
  const verifyAutopilotAuthorization = Effect.fn("WorkflowEngine.verifyAutopilotAuthorization")(
    function* (
      auth: AutopilotAuthRecord,
    ): Effect.fn.Return<
      | { readonly ok: true }
      | { readonly ok: "retryable_error" }
      | { readonly ok: false; readonly reason: string }
    > {
      if (Option.isNone(authSessions)) {
        return { ok: false, reason: "Missing initiating session authorization." };
      }
      if (!auth.scopes.includes(AuthOrchestrationOperateScope)) {
        return {
          ok: false,
          reason: "Orchestration operate permission is required for Discussion Autopilot.",
        };
      }
      const sessionResult = yield* Effect.result(
        authSessions.value
          .getById({ sessionId: auth.authSessionId })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(sessionResult)) return { ok: "retryable_error" };
      const reason = stageRevisionSessionRefusal(
        Option.getOrUndefined(sessionResult.success),
        yield* DateTime.now,
        Option.getOrUndefined(serverConfig),
      );
      if (reason !== undefined) return { ok: false, reason };
      if (Option.isSome(managedPolicy)) {
        const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
        if (ceiling !== undefined && isRuntimeModeAbove(auth.implementer.runtimeMode, ceiling)) {
          return {
            ok: false,
            reason: "Administrator runtime mode limit no longer permits this execution mode.",
          };
        }
      }
      return { ok: true };
    },
  );
  const pauseAutopilotIfActiveLocked = Effect.fn("WorkflowEngine.pauseAutopilotIfActiveLocked")(
    function* (
      runId: string,
      autopilotId: string,
      params: {
        readonly reason: string;
        readonly pauseTriggered?: boolean | undefined;
        readonly pauseEvidence?: string | undefined;
        readonly pausedAtTurn?: number | undefined;
        readonly pausedAtReviewId?: string | undefined;
        readonly pausedPauseRule?: string | null | undefined;
        readonly pausedSummaryKey?: string | null | undefined;
      },
    ) {
      if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return;
      const steps = yield* store.steps(runId);
      const current = autopilotOf(steps);
      if (
        current === null ||
        current.autopilotId !== autopilotId ||
        !isDiscussionAutopilotActive(current)
      ) {
        return;
      }
      const now = yield* nowIsoTimestamp;
      const existingAuth = yield* readAutopilotAuth(runId, autopilotId);
      const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
      if (existingAuth !== undefined) {
        const pausedTurnForSummary =
          params.pausedAtTurn !== undefined
            ? params.pausedAtTurn
            : params.pausedAtReviewId !== undefined
              ? stageReviewsOf(steps).find((item) => item.reviewId === params.pausedAtReviewId)
                  ?.reviewTurn
              : undefined;
        const hasSummaryTurn =
          params.pausedAtTurn !== undefined || pausedTurnForSummary !== undefined;
        const pausedSummaryKey: string | null | undefined =
          params.pausedSummaryKey !== undefined
            ? params.pausedSummaryKey
            : hasSummaryTurn
              ? ((yield* computeSummaryStepKey(steps, pausedTurnForSummary)) ?? null)
              : undefined;
        const pausedPauseRule =
          params.pausedPauseRule !== undefined
            ? params.pausedPauseRule
            : (current.pauseRule ?? null);
        const {
          pausedAtTurn: _oldTurn,
          pausedAtReviewId: _oldReviewId,
          pausedPauseRule: _oldPausedRule,
          pausedSummaryKey: _oldPausedSummary,
          resumedFromTurn: _oldResumedTurn,
          resumedFromReviewId: _oldResumedReview,
          resumedSeq: _oldResumedSeq,
          resumedPauseRule: _oldResumedRule,
          resumedSummaryKey: _oldResumedSummary,
          ...restAuth
        } = existingAuth;
        kvSets.push({
          key: autopilotAuthKey(runId, autopilotId),
          valueJson: WorkflowStore.jsonText(
            encodeAutopilotAuth({
              ...restAuth,
              ...(params.pausedAtTurn === undefined ? {} : { pausedAtTurn: params.pausedAtTurn }),
              ...(params.pausedAtReviewId === undefined
                ? {}
                : { pausedAtReviewId: params.pausedAtReviewId }),
              ...(params.pausedAtTurn !== undefined || params.pausedAtReviewId !== undefined
                ? { pausedPauseRule }
                : {}),
              ...(pausedSummaryKey === undefined ? {} : { pausedSummaryKey }),
              updatedAt: now,
            }),
          ),
        });
      }
      const {
        pauseReason: _prevReason,
        pauseEvidence: _prevEvidence,
        pauseTriggered: _prevTriggered,
        ...baseRecord
      } = current;
      const trimmedReason = params.reason.trim() || "Autopilot paused.";
      const trimmedEvidence = params.pauseEvidence?.trim();
      yield* recordAutopilotLocked(
        runId,
        {
          ...baseRecord,
          status: "paused",
          pauseReason: trimmedReason,
          pauseTriggered: params.pauseTriggered === true,
          ...(trimmedEvidence ? { pauseEvidence: trimmedEvidence } : {}),
          updatedAt: now,
        },
        {
          ...(kvSets.length > 0 ? { sets: kvSets } : {}),
          deletes: [autopilotIntentKey(runId, autopilotId)],
        },
      );
    },
  );
  const syncAutopilotWaitingOnUserLocked = Effect.fn(
    "WorkflowEngine.syncAutopilotWaitingOnUserLocked",
  )(function* (runId: string, autopilotId: string, hasPendingUserRequest: boolean) {
    if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return;
    const steps = yield* store.steps(runId);
    const current = autopilotOf(steps);
    if (current === null || current.autopilotId !== autopilotId) return;
    if (hasPendingUserRequest && current.status === "running") {
      const { pauseReason: _r, pauseEvidence: _e, pauseTriggered: _t, ...baseRecord } = current;
      yield* recordAutopilotLocked(runId, {
        ...baseRecord,
        status: "waiting_on_user",
        pauseTriggered: false,
        updatedAt: yield* nowIsoTimestamp,
      });
    } else if (!hasPendingUserRequest && current.status === "waiting_on_user") {
      const { pauseReason: _r, pauseEvidence: _e, pauseTriggered: _t, ...baseRecord } = current;
      yield* recordAutopilotLocked(runId, {
        ...baseRecord,
        status: "running",
        updatedAt: yield* nowIsoTimestamp,
      });
    }
  });
  const stopAutopilotOwnedDiscussionTurnLocked = Effect.fn(
    "WorkflowEngine.stopAutopilotOwnedDiscussionTurnLocked",
  )(function* (runId: string, autopilotId: string, steps: ReadonlyArray<WorkflowStore.StepRow>) {
    const nextTurn = nextDiscussionTurn(steps);
    const wait = discussionMessageStep(nextTurn);
    const pending = yield* store.mailNext([{ runId, wait }]);
    if (pending !== undefined) {
      const decoded = decodeDiscussionMessage(pending.valueJson);
      const mailOwnedByAutopilot =
        Option.isSome(decoded) &&
        (decoded.value.autopilotTurn?.autopilotId === autopilotId ||
          decoded.value.reviewTarget?.autopilotId === autopilotId);
      if (mailOwnedByAutopilot) {
        yield* store.mailDeleteIfPresent(pending.signalId);
      }
    }
    const activeTurn = nextTurn - 1;
    if (activeTurn >= 0) {
      const msgStep = steps.find(
        (step) =>
          step.name === discussionMessageStep(activeTurn) &&
          step.status === "completed" &&
          step.result_json !== null,
      );
      const decoded =
        msgStep?.result_json != null ? decodeDiscussionMessage(msgStep.result_json) : Option.none();
      const turnOwnedByAutopilot =
        Option.isSome(decoded) &&
        (decoded.value.autopilotTurn?.autopilotId === autopilotId ||
          decoded.value.reviewTarget?.autopilotId === autopilotId);
      if (turnOwnedByAutopilot) {
        const replyPrefix = `reply-${activeTurn}-`;
        const summaryName = discussionSummaryStep(activeTurn);
        const hasRunningTurnStep = steps.some(
          (step) =>
            step.status === "running" &&
            (step.name.startsWith(replyPrefix) || step.name === summaryName),
        );
        if (
          hasRunningTurnStep ||
          !steps.some((step) => step.name === discussionMessageStep(activeTurn + 1))
        ) {
          yield* stopDiscussionTurn(runId, activeTurn, true);
        }
      }
    }
  });
  const stopActiveAutopilotLocked = Effect.fn("WorkflowEngine.stopActiveAutopilotLocked")(
    function* (runId: string, reason: string) {
      const steps = yield* store.steps(runId);
      const current = autopilotOf(steps);
      if (current === null) return null;
      const now = yield* nowIsoTimestamp;
      const trimmedReason = reason.trim() || "Stopped by user.";
      const existingStop = yield* readAutopilotStop(runId, current.autopilotId);
      if (current.status === "delivered") {
        return {
          record: current,
          stopRecord: existingStop,
          alreadyTerminal: true as const,
        };
      }
      if (current.status === "stopped") {
        return {
          record: current,
          stopRecord: existingStop,
          alreadyTerminal: true as const,
        };
      }

      const allReviews = stageReviewsOf(steps);
      const ownedReviews = allReviews.filter(
        (item) =>
          item.autopilotId === current.autopilotId ||
          (current.activeReviewId !== undefined && item.reviewId === current.activeReviewId),
      );
      const activeOwnedReviews = ownedReviews.filter((item) => isDiscussionStageReviewActive(item));
      const targetThreadIds = new Set<ThreadId>();
      if (current.activeThreadId !== undefined) {
        targetThreadIds.add(current.activeThreadId);
      }
      const targetRunIds = new Set<RunId>();
      const targetThreadRunsList: Array<AutopilotStopThreadRun> = [];
      const ownedReviewTurns = new Set<number>();
      for (const rev of ownedReviews) {
        targetThreadIds.add(rev.threadId);
        if (rev.implementationRunId !== undefined) {
          targetRunIds.add(rev.implementationRunId);
          targetThreadRunsList.push({ threadId: rev.threadId, runId: rev.implementationRunId });
        }
        if (rev.settledRunId !== undefined) {
          targetRunIds.add(rev.settledRunId);
          targetThreadRunsList.push({ threadId: rev.threadId, runId: rev.settledRunId });
        }
      }
      for (const rev of activeOwnedReviews) {
        if (rev.reviewTurn !== undefined) ownedReviewTurns.add(rev.reviewTurn);
        if (rev.preparedTurn !== undefined) ownedReviewTurns.add(rev.preparedTurn);
      }
      const pendingAutoIntents = yield* readPendingAutoReviseIntents(
        `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:`,
      );
      const pendingIntentKeys: Array<string> = [autopilotIntentKey(runId, current.autopilotId)];
      for (const { key, intent } of pendingAutoIntents) {
        if (intent.autopilotId !== current.autopilotId) continue;
        pendingIntentKeys.push(key);
        targetThreadIds.add(intent.threadId);
        targetRunIds.add(intent.afterRunId);
        targetThreadRunsList.push({ threadId: intent.threadId, runId: intent.afterRunId });
        if (intent.implementationRunId !== undefined) {
          targetRunIds.add(intent.implementationRunId);
          targetThreadRunsList.push({
            threadId: intent.threadId,
            runId: intent.implementationRunId,
          });
        }
      }
      const pendingDispatchRows = yield* keyValues
        .list(autopilotDispatchPrefix(runId, current.autopilotId))
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      const adoptedDispatches: Array<AutopilotPendingDispatchRecord> = [];
      const adoptedDispatchKeys: Array<string> = [];
      for (const dispatchRow of pendingDispatchRows) {
        adoptedDispatchKeys.push(dispatchRow.key);
        const decoded = decodeAutopilotPendingDispatch(dispatchRow.valueJson);
        if (Option.isSome(decoded)) {
          adoptedDispatches.push(decoded.value);
          if (decoded.value.targetThreadId !== undefined) {
            targetThreadIds.add(decoded.value.targetThreadId);
          }
          if (decoded.value.deterministicThreadId !== undefined) {
            targetThreadIds.add(decoded.value.deterministicThreadId);
          }
        }
      }
      const targetThreadRuns = mergeAutopilotStopThreadRuns(undefined, targetThreadRunsList);
      const stopAuth = yield* readAutopilotAuth(runId, current.autopilotId);
      const mergedPendingDispatches = mergeAutopilotPendingDispatches(
        existingStop?.pendingDispatches,
        adoptedDispatches,
      );
      const stopRecord: AutopilotStopRecord =
        existingStop === undefined
          ? {
              runId,
              autopilotId: current.autopilotId,
              stoppedAt: now,
              reason: trimmedReason,
              cleanupPending: true,
              workspace: current.implementer.workspace,
              ...(stopAuth === undefined
                ? {}
                : { discussionProject: stopAuth.project, workspaceRoot: stopAuth.workspaceRoot }),
              ...(current.activeThreadId === undefined
                ? {}
                : { activeThreadId: current.activeThreadId }),
              ...(current.activeReviewId === undefined
                ? {}
                : { activeReviewId: current.activeReviewId }),
              targetReviewIds: ownedReviews.map((item) => item.reviewId),
              targetThreadIds: [...targetThreadIds],
              targetRunIds: [...targetRunIds],
              targetThreadRuns,
              ...(mergedPendingDispatches.length > 0
                ? { pendingDispatches: mergedPendingDispatches }
                : {}),
              ownedReviewTurns: [...ownedReviewTurns],
              pendingIntentKeys,
            }
          : adoptedDispatches.length > 0
            ? {
                ...existingStop,
                cleanupPending: true,
                targetThreadIds: [
                  ...new Set([...(existingStop.targetThreadIds ?? []), ...targetThreadIds]),
                ],
                pendingDispatches: mergedPendingDispatches,
              }
            : existingStop;

      const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
      const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
      const kvDeletes: Array<string> = [...pendingIntentKeys, ...adoptedDispatchKeys];
      if (existingStop === undefined || adoptedDispatches.length > 0) {
        kvSets.push({
          key: autopilotStopKey(runId, current.autopilotId),
          valueJson: WorkflowStore.jsonText(encodeAutopilotStop(stopRecord)),
        });
      }
      const { pauseEvidence: _e, pauseTriggered: _t, ...baseRecord } = current;
      batchSteps.push({
        name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
        change: encodeAutopilotRecord({
          ...baseRecord,
          status: "stopped",
          pauseReason: trimmedReason,
          pauseTriggered: false,
          updatedAt: now,
        }),
      });

      const stoppedRoots = new Set<string>();
      let nextStageSeq = nextDiscussionStageReviewSeq(steps);
      for (const rev of activeOwnedReviews) {
        const rootId = stageReviewRootId(rev);
        if (!stoppedRoots.has(rootId)) {
          stoppedRoots.add(rootId);
          if ((yield* readStageReviewChainStop(runId, rootId)) === undefined) {
            kvSets.push({
              key: stageReviewStopKey(runId, rootId),
              valueJson: WorkflowStore.jsonText(
                encodeStageReviewChainStop({
                  runId,
                  rootReviewId: rootId,
                  stoppedAt: now,
                  reasonCode: "cancelled_by_user",
                  reason: trimmedReason,
                }),
              ),
            });
          }
        }
        batchSteps.push({
          name: discussionStageReviewStep(nextStageSeq++),
          change: encodeStageReviewRecord({
            ...rev,
            status: "cancelled",
            reasonCode: "cancelled_by_user",
            reason: trimmedReason,
            updatedAt: now,
          }),
        });
      }

      for (const { intent } of pendingAutoIntents) {
        if (intent.autopilotId !== current.autopilotId) continue;
        if (!stoppedRoots.has(intent.rootReviewId)) {
          stoppedRoots.add(intent.rootReviewId);
          if ((yield* readStageReviewChainStop(runId, intent.rootReviewId)) === undefined) {
            kvSets.push({
              key: stageReviewStopKey(runId, intent.rootReviewId),
              valueJson: WorkflowStore.jsonText(
                encodeStageReviewChainStop({
                  runId,
                  rootReviewId: intent.rootReviewId,
                  stoppedAt: now,
                  reasonCode: "cancelled_by_user",
                  reason: trimmedReason,
                }),
              ),
            });
          }
        }
      }

      // Phase 1 commits the durable stop marker + stopped status + review cancellations FIRST,
      // with zero fallible provider interrupts ahead of persistence.
      yield* store.recordDiscussionBatch(runId, batchSteps, {
        ...(kvSets.length > 0 ? { sets: kvSets } : {}),
        deletes: kvDeletes,
      });
      clearAutopilotPlanSummaryAttempts(runId, current.autopilotId);
      return {
        record: current,
        stopRecord,
        alreadyTerminal: false as const,
      };
    },
  );
  // A pending dispatch resolves only through its projected run or proof that its command was never
  // accepted; an empty projection alone cannot tell an unsent dispatch from an accepted one.
  const resolveAutopilotPendingDispatch = Effect.fn(
    "WorkflowEngine.resolveAutopilotPendingDispatch",
  )(function* (pd: AutopilotPendingDispatchRecord) {
    if (Option.isNone(threadManagement)) return { kind: "unknown" as const };
    const tm = threadManagement.value;
    const candidateThreads = [
      ...new Set(
        [pd.targetThreadId, pd.deterministicThreadId].filter(
          (id): id is ThreadId => id !== undefined,
        ),
      ),
    ];
    let hadTransientError = false;
    for (const candidateThreadId of candidateThreads) {
      const shellRes = yield* Effect.result(
        tm
          .getThreadShell(candidateThreadId)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(shellRes)) {
        if (!isProjectionThreadNotFoundCause(shellRes.failure)) hadTransientError = true;
        continue;
      }
      if (shellRes.success === null || shellRes.success.deletedAt !== null) continue;
      const recResult = yield* Effect.result(
        tm
          .getThreadRecords(candidateThreadId, ["runs", "messages"], {
            messageIds: [pd.deterministicMessageId],
          })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(recResult)) {
        if (!isProjectionThreadNotFoundCause(recResult.failure)) hadTransientError = true;
        continue;
      }
      if (recResult.success.thread.deletedAt !== null) continue;
      const matchedRun = resolveRunByMessageId(recResult.success, pd.deterministicMessageId);
      if (matchedRun !== undefined) {
        return { kind: "landed" as const, threadId: candidateThreadId, run: matchedRun };
      }
    }
    if (hadTransientError) return { kind: "unknown" as const };
    if (pd.phase === "rejected") return { kind: "never_accepted" as const };
    if (pd.commandId === undefined || tm.commandReceiptStatus === undefined) {
      return { kind: "unknown" as const };
    }
    // A persisted rejection is as final as no receipt; only "accepted" may still be projecting.
    const receipt = yield* Effect.result(
      tm
        .commandReceiptStatus(pd.commandId)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
    );
    if (Result.isFailure(receipt) || receipt.success === "accepted") {
      return { kind: "unknown" as const };
    }
    return { kind: "never_accepted" as const };
  });
  // Settles a dispatch whose send failed before acceptance: a stopped autopilot keeps it as
  // rejected evidence for cleanup, otherwise it is dropped.
  const settleRejectedAutopilotDispatch = Effect.fn(
    "WorkflowEngine.settleRejectedAutopilotDispatch",
  )(function* (runId: string, autopilotId: string, key: string) {
    yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const stop = yield* readAutopilotStop(runId, autopilotId);
        if (stop === undefined) {
          const raw = yield* keyValues
            .get(key)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          const decoded = raw === undefined ? Option.none() : decodeAutopilotPendingDispatch(raw);
          if (Option.isSome(decoded)) {
            const landing = yield* resolveAutopilotPendingDispatch({
              ...decoded.value,
              phase: "rejected",
            });
            const settled =
              landing.kind === "never_accepted" ||
              (landing.kind === "landed" &&
                landing.run.status !== "preparing" &&
                landing.run.status !== "starting" &&
                landing.run.status !== "running" &&
                landing.run.status !== "queued" &&
                landing.run.status !== "waiting");
            if (!settled) return;
          }
          yield* keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          return;
        }
        const raw = yield* keyValues
          .get(key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
        const decoded = raw === undefined ? Option.none() : decodeAutopilotPendingDispatch(raw);
        if (Option.isSome(decoded)) {
          yield* keyValues
            .set(
              key,
              WorkflowStore.jsonText(
                encodeAutopilotPendingDispatch({ ...decoded.value, phase: "rejected" }),
              ),
            )
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
        }
        // The stop marker may already hold a copy adopted before this send failed.
        const dispatchId = key.slice(autopilotDispatchPrefix(runId, autopilotId).length);
        if (stop.pendingDispatches?.some((pd) => pd.dispatchId === dispatchId) !== true) return;
        yield* keyValues
          .set(
            autopilotStopKey(runId, autopilotId),
            WorkflowStore.jsonText(
              encodeAutopilotStop({
                ...stop,
                pendingDispatches: stop.pendingDispatches.map((pd) =>
                  pd.dispatchId === dispatchId ? { ...pd, phase: "rejected" as const } : pd,
                ),
              }),
            ),
          )
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      }),
    );
  });
  const executeScopedAutopilotStopCleanup = Effect.fn(
    "WorkflowEngine.executeScopedAutopilotStopCleanup",
  )(function* (initialStopRecord: AutopilotStopRecord) {
    const latestPersisted = yield* readAutopilotStop(
      initialStopRecord.runId,
      initialStopRecord.autopilotId,
    );
    const stopRecord = latestPersisted ?? initialStopRecord;
    // Phase 2 (best-effort interrupts after Phase 1 committed): stop owned reviews, discussion
    // turns, watchers, and strictly scoped implementation cohort runs & delegated tasks.
    const lockCleanup = yield* Effect.result(
      discussionUpdates.withLock(
        stopRecord.runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(stopRecord.runId);
          const ownedReviewIds = new Set(stopRecord.targetReviewIds ?? []);
          if (stopRecord.activeReviewId !== undefined)
            ownedReviewIds.add(stopRecord.activeReviewId);
          const allOwned = stageReviewsOf(steps).filter(
            (item) =>
              item.autopilotId === stopRecord.autopilotId || ownedReviewIds.has(item.reviewId),
          );
          const activeOwned = allOwned.filter((item) => isDiscussionStageReviewActive(item));
          const now = yield* nowIsoTimestamp;
          if (activeOwned.length > 0) {
            let nextSeq = nextDiscussionStageReviewSeq(steps);
            const batch: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
            for (const rev of activeOwned) {
              batch.push({
                name: discussionStageReviewStep(nextSeq++),
                change: encodeStageReviewRecord({
                  ...rev,
                  status: "cancelled",
                  reasonCode: "cancelled_by_user",
                  reason: stopRecord.reason,
                  updatedAt: now,
                }),
              });
            }
            yield* store.recordDiscussionBatch(stopRecord.runId, batch);
          }
          const turnsToStop = new Set<number>(stopRecord.ownedReviewTurns ?? []);
          for (const rev of allOwned) {
            if (rev.status === "cancelled" || isDiscussionStageReviewActive(rev)) {
              const candidateTurn = rev.reviewTurn ?? rev.preparedTurn;
              if (candidateTurn !== undefined) turnsToStop.add(candidateTurn);
            }
          }
          for (const rev of allOwned) {
            const candidateTurn = rev.reviewTurn ?? rev.preparedTurn;
            if (candidateTurn !== undefined && turnsToStop.has(candidateTurn)) {
              yield* stopOwnedStageReviewTurnLocked(
                stopRecord.runId,
                steps,
                rev.reviewId,
                candidateTurn,
              );
              turnsToStop.delete(candidateTurn);
            }
            yield* cleanupStageReviewResourcesIfEnded(stopRecord.runId, {
              ...rev,
              status: "cancelled",
              reasonCode: "cancelled_by_user",
              reason: stopRecord.reason,
              updatedAt: now,
            });
            yield* interruptStageReviewWatchers(stopRecord.runId, rev.reviewId);
          }
          yield* stopAutopilotOwnedDiscussionTurnLocked(
            stopRecord.runId,
            stopRecord.autopilotId,
            steps,
          );
          yield* interruptAutopilotWatcher(stopRecord.runId);
        }),
      ),
    );

    let allClean = Result.isSuccess(lockCleanup);
    if (Result.isFailure(lockCleanup)) {
      yield* Effect.logWarning("Discussion autopilot emergency stop lock cleanup failed", {
        runId: stopRecord.runId,
        autopilotId: stopRecord.autopilotId,
        error: lockCleanup.failure,
      });
    }

    // Adopt any standalone pending-dispatch records for this stopped autopilot so crash recovery
    // and concurrent dispatches are reconciled strictly before clearing cleanupPending.
    const strayDispatchRows = yield* keyValues
      .list(autopilotDispatchPrefix(stopRecord.runId, stopRecord.autopilotId))
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    const strayDispatches: Array<AutopilotPendingDispatchRecord> = [];
    const strayDispatchKeys: Array<string> = [];
    for (const row of strayDispatchRows) {
      strayDispatchKeys.push(row.key);
      const decoded = decodeAutopilotPendingDispatch(row.valueJson);
      if (Option.isSome(decoded)) strayDispatches.push(decoded.value);
    }
    const pendingDispatchesToReconcile = mergeAutopilotPendingDispatches(
      stopRecord.pendingDispatches,
      strayDispatches,
    );
    const remainingPendingDispatches: Array<AutopilotPendingDispatchRecord> = [];
    const discoveredFromDispatches: Array<AutopilotStopThreadRun> = [];
    const discoveredThreads = new Set<ThreadId>();
    const discoveredRuns = new Set<RunId>();

    const hasInFlightBeforeReconcile =
      (inFlightAutopilotDispatches.get(
        autopilotDispatchKey(stopRecord.runId, stopRecord.autopilotId),
      ) ?? 0) > 0;

    if (Option.isSome(threadManagement)) {
      for (const pd of pendingDispatchesToReconcile) {
        const landing = yield* resolveAutopilotPendingDispatch(pd);
        if (landing.kind === "landed") {
          const foundMatch = { threadId: landing.threadId, runId: landing.run.id };
          discoveredFromDispatches.push(foundMatch);
          discoveredThreads.add(foundMatch.threadId);
          discoveredRuns.add(foundMatch.runId);
          // Persist discovered run onto stopRecord immediately and let the main scoped loop below
          // interrupt it and cancel its scoped delegated work.
        } else if (landing.kind === "unknown" || hasInFlightBeforeReconcile) {
          // Possibly accepted (or still dispatching): keep it until its run projects and is stopped.
          allClean = false;
          remainingPendingDispatches.push(pd);
        }
      }
    } else if (pendingDispatchesToReconcile.length > 0) {
      allClean = false;
      remainingPendingDispatches.push(...pendingDispatchesToReconcile);
    }

    if (
      Option.isSome(threadManagement) &&
      (discoveredFromDispatches.length > 0 || strayDispatches.length > 0)
    ) {
      yield* discussionUpdates.withLock(
        stopRecord.runId,
        Effect.gen(function* () {
          const currentStop = yield* readAutopilotStop(stopRecord.runId, stopRecord.autopilotId);
          if (currentStop === undefined) return;
          const nextThreads = [
            ...new Set([...(currentStop.targetThreadIds ?? []), ...discoveredThreads]),
          ];
          const nextRuns = [...new Set([...(currentStop.targetRunIds ?? []), ...discoveredRuns])];
          const nextPairs = mergeAutopilotStopThreadRuns(
            currentStop.targetThreadRuns,
            discoveredFromDispatches,
          );
          const nextPending = mergeAutopilotPendingDispatches(
            currentStop.pendingDispatches,
            strayDispatches,
          );
          yield* store.recordDiscussionBatch(stopRecord.runId, [], {
            sets: [
              {
                key: autopilotStopKey(stopRecord.runId, stopRecord.autopilotId),
                valueJson: WorkflowStore.jsonText(
                  encodeAutopilotStop({
                    ...currentStop,
                    cleanupPending: true,
                    targetThreadIds: nextThreads,
                    targetRunIds: nextRuns,
                    targetThreadRuns: nextPairs,
                    ...(nextPending.length > 0 ? { pendingDispatches: nextPending } : {}),
                  }),
                ),
              },
            ],
            ...(strayDispatchKeys.length > 0 ? { deletes: strayDispatchKeys } : {}),
          });
        }),
      );
    }

    if (Option.isSome(threadManagement)) {
      const targetThreads = new Set<ThreadId>([
        ...(stopRecord.targetThreadIds ?? []),
        ...discoveredThreads,
      ]);
      if (stopRecord.activeThreadId !== undefined) targetThreads.add(stopRecord.activeThreadId);
      const effectiveThreadRuns =
        stopRecord.targetThreadRuns !== undefined || discoveredFromDispatches.length > 0
          ? mergeAutopilotStopThreadRuns(stopRecord.targetThreadRuns, discoveredFromDispatches)
          : undefined;
      const hasPerThreadAnchors = effectiveThreadRuns !== undefined;
      const expectedRunsByThread = new Map<ThreadId, Set<RunId>>();
      if (effectiveThreadRuns !== undefined) {
        for (const pair of effectiveThreadRuns) {
          targetThreads.add(pair.threadId);
          const set = expectedRunsByThread.get(pair.threadId) ?? new Set<RunId>();
          set.add(pair.runId);
          expectedRunsByThread.set(pair.threadId, set);
        }
      }
      const scopedAnchorRunIds = new Set<RunId>([
        ...(stopRecord.targetRunIds ?? []),
        ...discoveredRuns,
      ]);
      const foundLegacyAnchorRunIds = new Set<RunId>();
      let hadMissingOrDeletedThread = false;

      for (const threadId of targetThreads) {
        const shellResult = yield* Effect.result(
          threadManagement.value
            .getThreadShell(threadId)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(shellResult)) {
          if (isProjectionThreadNotFoundCause(shellResult.failure)) {
            hadMissingOrDeletedThread = true;
          } else {
            allClean = false;
          }
          continue;
        }
        const shell = shellResult.success;
        if (shell === null || shell.deletedAt !== null) {
          hadMissingOrDeletedThread = true;
          continue;
        }
        const recordsResult = yield* Effect.result(
          threadManagement.value
            .getThreadRecords(threadId, ["runs", "messages"])
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(recordsResult)) {
          if (isProjectionThreadNotFoundCause(recordsResult.failure)) {
            hadMissingOrDeletedThread = true;
          } else {
            allClean = false;
          }
          continue;
        }
        const runs = recordsResult.success.runs ?? [];
        const messages = recordsResult.success.messages ?? [];
        let threadAnchorRuns: ReadonlyArray<(typeof runs)[number]>;
        if (hasPerThreadAnchors) {
          const expectedOnThisThread = expectedRunsByThread.get(threadId);
          if (expectedOnThisThread === undefined || expectedOnThisThread.size === 0) {
            continue;
          }
          threadAnchorRuns = runs.filter((run) => expectedOnThisThread.has(run.id));
          const foundOnThisThread = new Set(threadAnchorRuns.map((run) => run.id));
          for (const expectedRunId of expectedOnThisThread) {
            if (!foundOnThisThread.has(expectedRunId)) {
              // At least one anchor run expected on this thread is not yet visible in projection; retry.
              allClean = false;
              break;
            }
          }
          if (threadAnchorRuns.length === 0) continue;
        } else {
          threadAnchorRuns = runs.filter((run) => scopedAnchorRunIds.has(run.id));
          for (const anchor of threadAnchorRuns) foundLegacyAnchorRunIds.add(anchor.id);
          // Never widen scope to all runs on a reused thread when anchor runs cannot be resolved.
          if (threadAnchorRuns.length === 0) continue;
        }
        const cohortIds = new Set<RunId>();
        for (const anchor of threadAnchorRuns) {
          const cohort = collectImplementationRunCohort({
            runs,
            messages,
            implementationRunId: anchor.id,
          });
          for (const id of cohort) cohortIds.add(id);
        }
        const candidateRuns = runs.filter((run) => cohortIds.has(run.id));
        const activeRuns = candidateRuns.filter(
          (run) =>
            run.status === "preparing" ||
            run.status === "starting" ||
            run.status === "running" ||
            run.status === "queued" ||
            run.status === "waiting",
        );
        for (const run of activeRuns) {
          const interrupted = yield* Effect.result(
            threadManagement.value
              .interruptThread({
                projectId: shell.projectId,
                threadId,
                commandId: CommandId.make(`autopilot:stop:${stopRecord.autopilotId}:${run.id}`),
                runId: run.id,
                followRestart: true,
                reason: stopRecord.reason,
              })
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
          );
          if (Result.isFailure(interrupted)) {
            if (!isProjectionThreadNotFoundCause(interrupted.failure)) allClean = false;
            yield* Effect.logWarning(
              "Discussion autopilot emergency stop could not interrupt run",
              {
                runId: stopRecord.runId,
                threadId,
                targetRunId: run.id,
                error: interrupted.failure,
              },
            );
          }
        }
        if (threadManagement.value.stopDelegatedTasks !== undefined && cohortIds.size > 0) {
          const stoppedDelegated = yield* Effect.result(
            threadManagement.value
              .stopDelegatedTasks({
                threadId,
                commandId: CommandId.make(
                  `autopilot:stop-delegated:${stopRecord.autopilotId}:${threadId}`,
                ),
                reason: stopRecord.reason,
                parentRunIds: cohortIds,
              })
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
          );
          if (Result.isFailure(stoppedDelegated)) {
            if (!isProjectionThreadNotFoundCause(stoppedDelegated.failure)) allClean = false;
            yield* Effect.logWarning(
              "Discussion autopilot emergency stop could not stop delegated tasks",
              {
                runId: stopRecord.runId,
                threadId,
                error: stoppedDelegated.failure,
              },
            );
          }
        }
      }

      if (!hasPerThreadAnchors && scopedAnchorRunIds.size > 0 && !hadMissingOrDeletedThread) {
        for (const expectedRunId of scopedAnchorRunIds) {
          if (!foundLegacyAnchorRunIds.has(expectedRunId)) {
            allClean = false;
            break;
          }
        }
      }
    }

    const hasInFlightDispatch =
      (inFlightAutopilotDispatches.get(
        autopilotDispatchKey(stopRecord.runId, stopRecord.autopilotId),
      ) ?? 0) > 0;
    const resolvedDispatchIds = new Set(
      pendingDispatchesToReconcile
        .filter((pd) => !remainingPendingDispatches.some((rem) => rem.dispatchId === pd.dispatchId))
        .map((pd) => pd.dispatchId),
    );
    if (allClean && !hasInFlightDispatch && remainingPendingDispatches.length === 0) {
      yield* discussionUpdates.withLock(
        stopRecord.runId,
        Effect.gen(function* () {
          const currentStop = yield* readAutopilotStop(stopRecord.runId, stopRecord.autopilotId);
          if (currentStop === undefined || currentStop.cleanupPending !== true) return;
          // Only clear cleanupPending if no newer target runs/threads/dispatches arrived mid-cleanup.
          const currentThreads = new Set(currentStop.targetThreadIds ?? []);
          const currentRuns = new Set(currentStop.targetRunIds ?? []);
          const currentPairs = new Set(
            (currentStop.targetThreadRuns ?? []).map((item) => `${item.threadId}\0${item.runId}`),
          );
          const handledThreads = new Set([
            ...(stopRecord.targetThreadIds ?? []),
            ...discoveredThreads,
          ]);
          const handledRuns = new Set([...(stopRecord.targetRunIds ?? []), ...discoveredRuns]);
          const handledPairs = new Set(
            mergeAutopilotStopThreadRuns(stopRecord.targetThreadRuns, discoveredFromDispatches).map(
              (item) => `${item.threadId}\0${item.runId}`,
            ),
          );
          const unseenDispatches = (currentStop.pendingDispatches ?? []).filter(
            (pd) => !resolvedDispatchIds.has(pd.dispatchId),
          );
          const strayAfter = yield* keyValues
            .list(autopilotDispatchPrefix(stopRecord.runId, stopRecord.autopilotId))
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          const hasUnseenTargets =
            [...currentThreads].some((id) => !handledThreads.has(id)) ||
            [...currentRuns].some((id) => !handledRuns.has(id)) ||
            [...currentPairs].some((pair) => !handledPairs.has(pair)) ||
            unseenDispatches.length > 0 ||
            strayAfter.length > 0;
          if (hasUnseenTargets) return;
          const { pendingDispatches: _resolved, ...clearedStop } = currentStop;
          // A deleted discussion kept this marker only to finish cleanup; nothing else reads it.
          if ((yield* store.run(stopRecord.runId)) === undefined) {
            yield* keyValues
              .delete(autopilotStopKey(stopRecord.runId, stopRecord.autopilotId))
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return;
          }
          yield* keyValues
            .set(
              autopilotStopKey(stopRecord.runId, stopRecord.autopilotId),
              WorkflowStore.jsonText(
                encodeAutopilotStop({ ...clearedStop, cleanupPending: false }),
              ),
            )
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        }),
      );
    } else if (resolvedDispatchIds.size > 0) {
      yield* discussionUpdates.withLock(
        stopRecord.runId,
        Effect.gen(function* () {
          const currentStop = yield* readAutopilotStop(stopRecord.runId, stopRecord.autopilotId);
          if (currentStop === undefined || currentStop.pendingDispatches === undefined) return;
          const stillUnresolved = currentStop.pendingDispatches.filter(
            (pd) => !resolvedDispatchIds.has(pd.dispatchId),
          );
          const { pendingDispatches: _prevPending, ...restStop } = currentStop;
          yield* keyValues
            .set(
              autopilotStopKey(stopRecord.runId, stopRecord.autopilotId),
              WorkflowStore.jsonText(
                encodeAutopilotStop({
                  ...restStop,
                  ...(stillUnresolved.length > 0 ? { pendingDispatches: stillUnresolved } : {}),
                }),
              ),
            )
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        }),
      );
    }
  });
  const trackAutopilotDispatch = <A, E, R>(
    runId: string,
    autopilotId: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => {
    const key = autopilotDispatchKey(runId, autopilotId);
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        inFlightAutopilotDispatches.set(key, (inFlightAutopilotDispatches.get(key) ?? 0) + 1);
      }),
      () => effect,
      () =>
        Effect.gen(function* () {
          const next = (inFlightAutopilotDispatches.get(key) ?? 1) - 1;
          if (next <= 0) {
            inFlightAutopilotDispatches.delete(key);
            const stop = yield* readAutopilotStop(runId, autopilotId).pipe(
              Effect.orElseSucceed(() => undefined),
            );
            if (stop !== undefined && stop.cleanupPending === true) {
              yield* executeScopedAutopilotStopCleanup(stop).pipe(Effect.ignore);
            }
          } else {
            inFlightAutopilotDispatches.set(key, next);
          }
        }),
    );
  };
  const inspectReviewIndependentCoverage = (
    steps: ReadonlyArray<WorkflowStore.StepRow>,
    review: DiscussionStageReviewRecord,
    autoAuth: StageReviewAutoAuthRecord | undefined,
  ): {
    readonly singleSelfReview: boolean;
    readonly validIndependentReviewCount: number;
    readonly repliedCount: number;
  } => {
    if (review.reviewTurn === undefined) {
      return { singleSelfReview: false, validIndependentReviewCount: 0, repliedCount: 0 };
    }
    const replyPrefix = `reply-${review.reviewTurn}-`;
    const repliedMemberIndices = new Set<number>();
    for (const step of steps) {
      if (
        step.status !== "completed" ||
        step.result_json === null ||
        !step.name.startsWith(replyPrefix)
      ) {
        continue;
      }
      const value = WorkflowStore.jsonValue(step.result_json);
      if (!isDiscussionValidReplyText(value)) continue;
      const match = /^\d+-(\d+)$/.exec(step.name.slice(replyPrefix.length));
      if (match) repliedMemberIndices.add(Number(match[1]));
    }
    const links = resolveDiscussionImplementations(
      steps
        .filter((step) => step.name.startsWith("impl-"))
        .map(({ name, status, result_json }) => ({
          name,
          status,
          result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
        })),
    );
    const confirmedImplementerMember =
      autoAuth?.member ?? resolveConfirmedDiscussionImplementerMember(links, review.threadId);
    const singleSelfReview =
      repliedMemberIndices.size === 1 &&
      confirmedImplementerMember !== undefined &&
      repliedMemberIndices.has(confirmedImplementerMember);
    const validIndependentReviewCount = [...repliedMemberIndices].filter(
      (member) => confirmedImplementerMember === undefined || member !== confirmedImplementerMember,
    ).length;
    return {
      singleSelfReview,
      validIndependentReviewCount,
      repliedCount: repliedMemberIndices.size,
    };
  };
  const interruptRunawayAutopilotRun = Effect.fn("WorkflowEngine.interruptRunawayAutopilotRun")(
    function* (params: {
      readonly runId: string;
      readonly autopilotId: string;
      readonly threadId: ThreadId;
      readonly targetRunId?: RunId | undefined;
      readonly reason: string;
    }) {
      // Persist newly discovered target thread/run onto the durable stop marker FIRST with
      // cleanupPending: true so any interrupt failure or crash retries cleanly via recoverAutopilots.
      yield* discussionUpdates.withLock(
        params.runId,
        Effect.gen(function* () {
          const existing = yield* readAutopilotStop(params.runId, params.autopilotId);
          if (existing === undefined) return;
          const mergedThreads = [
            ...new Set([...(existing.targetThreadIds ?? []), params.threadId]),
          ];
          const mergedRuns =
            params.targetRunId === undefined
              ? [...(existing.targetRunIds ?? [])]
              : [...new Set([...(existing.targetRunIds ?? []), params.targetRunId])];
          const mergedThreadRuns =
            params.targetRunId === undefined
              ? existing.targetThreadRuns
              : mergeAutopilotStopThreadRuns(existing.targetThreadRuns, [
                  { threadId: params.threadId, runId: params.targetRunId },
                ]);
          yield* keyValues
            .set(
              autopilotStopKey(params.runId, params.autopilotId),
              WorkflowStore.jsonText(
                encodeAutopilotStop({
                  ...existing,
                  cleanupPending: true,
                  targetThreadIds: mergedThreads,
                  targetRunIds: mergedRuns,
                  ...(mergedThreadRuns === undefined ? {} : { targetThreadRuns: mergedThreadRuns }),
                }),
              ),
            )
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        }),
      );
      if (Option.isNone(threadManagement) || params.targetRunId === undefined) return;
      const shellResult = yield* Effect.result(
        threadManagement.value
          .getThreadShell(params.threadId)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(shellResult) || shellResult.success === null) return;
      const shell = shellResult.success;
      const targetRunId = params.targetRunId;
      let allClean = true;
      const interrupted = yield* Effect.result(
        threadManagement.value
          .interruptThread({
            projectId: shell.projectId,
            threadId: params.threadId,
            commandId: CommandId.make(`autopilot:stop:${params.autopilotId}:${targetRunId}`),
            runId: targetRunId,
            followRestart: true,
            reason: params.reason,
          })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(interrupted)) {
        if (!isProjectionThreadNotFoundCause(interrupted.failure)) allClean = false;
        yield* Effect.logWarning("Discussion autopilot runaway interrupt failed", {
          runId: params.runId,
          threadId: params.threadId,
          targetRunId,
          error: interrupted.failure,
        });
      }
      if (threadManagement.value.stopDelegatedTasks !== undefined) {
        const stoppedDelegated = yield* Effect.result(
          threadManagement.value
            .stopDelegatedTasks({
              threadId: params.threadId,
              commandId: CommandId.make(
                `autopilot:stop-delegated:${params.autopilotId}:${params.threadId}`,
              ),
              reason: params.reason,
              parentRunIds: new Set([targetRunId]),
            })
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(stoppedDelegated)) {
          if (!isProjectionThreadNotFoundCause(stoppedDelegated.failure)) allClean = false;
          yield* Effect.logWarning("Discussion autopilot runaway delegated stop failed", {
            runId: params.runId,
            threadId: params.threadId,
            error: stoppedDelegated.failure,
          });
        }
      }
      if (
        allClean &&
        (inFlightAutopilotDispatches.get(autopilotDispatchKey(params.runId, params.autopilotId)) ??
          0) === 0
      ) {
        const latestStop = yield* readAutopilotStop(params.runId, params.autopilotId);
        if (latestStop !== undefined && latestStop.cleanupPending === true) {
          yield* executeScopedAutopilotStopCleanup(latestStop);
        }
      }
    },
  );
  const inspectStageReviewCohortState = Effect.fn("WorkflowEngine.inspectStageReviewCohortState")(
    function* (params: {
      readonly threadId: ThreadId;
      readonly implementationRunId: RunId;
      readonly reviewId: string;
      readonly skipCache?: boolean | undefined;
    }) {
      if (Option.isNone(threadManagement)) {
        return { ok: false as const, kind: "transient_error" as const };
      }
      const cacheKey = `${params.threadId}:${params.implementationRunId}:${params.reviewId}`;
      const shellResult = yield* Effect.result(
        threadManagement.value
          .getThreadShell(params.threadId)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(shellResult)) {
        if (isProjectionThreadNotFoundCause(shellResult.failure)) {
          stageReviewCohortCache.delete(cacheKey);
          return { ok: false as const, kind: "thread_gone" as const };
        }
        return { ok: false as const, kind: "transient_error" as const };
      }
      const shell = shellResult.success;
      if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
        stageReviewCohortCache.delete(cacheKey);
        return { ok: false as const, kind: "thread_gone" as const };
      }
      const shellHasLiveMetadata =
        shell.latestRunId !== null || shell.activeRunId !== null || shell.itemCount > 0;
      const shellFingerprint = [
        DateTime.formatIso(shell.updatedAt),
        shell.status,
        shell.latestRunId ?? "",
        shell.activeRunId ?? "",
        shell.pendingRuntimeRequest?.id ?? "",
        String(shell.pendingBackgroundTasks?.length ?? 0),
        String(shell.itemCount),
        String(shell.runningSubagentCount ?? 0),
      ].join("|");
      if (params.skipCache !== true && shellHasLiveMetadata) {
        const cached = stageReviewCohortCache.get(cacheKey);
        if (cached !== undefined && cached.fingerprint === shellFingerprint) {
          return cached.value;
        }
      }

      const recordsResult = yield* Effect.result(
        threadManagement.value
          .getThreadRecords(
            params.threadId,
            ["runs", "messages", "subagents", "providerThreads", "turnItems", "runtimeRequests"],
            {
              messageRoles: ["user"],
              turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
              runtimeRequestStatuses: ["pending"],
            },
          )
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(recordsResult)) {
        if (isProjectionThreadNotFoundCause(recordsResult.failure)) {
          stageReviewCohortCache.delete(cacheKey);
          return { ok: false as const, kind: "thread_gone" as const };
        }
        return { ok: false as const, kind: "transient_error" as const };
      }
      const records = recordsResult.success;
      if (records.thread.archivedAt !== null || records.thread.deletedAt !== null) {
        stageReviewCohortCache.delete(cacheKey);
        return { ok: false as const, kind: "thread_gone" as const };
      }
      const runs = records.runs ?? [];
      const messages = records.messages ?? [];
      const subagents = records.subagents ?? [];
      const providerThreads = records.providerThreads ?? [];
      const turnItems = records.turnItems ?? [];
      const runtimeRequests =
        (records as { readonly runtimeRequests?: ReadonlyArray<{ readonly status?: string }> })
          .runtimeRequests ?? [];
      const hasPendingUserRequest =
        shell.pendingRuntimeRequest !== null ||
        runtimeRequests.some((req) => req.status === "pending");
      const root = runs.find((run) => run.id === params.implementationRunId);
      const cohortRuns = runs.filter(
        (run) => root !== undefined && (run === root || runRanAfter(run, root)),
      );
      const activeCohortRuns = runs.filter(
        (run) => run.status === "queued" || ThreadManagement.isActiveRun(run),
      );
      const latestCohortRun = latestExecutedRun(cohortRuns) ?? root;
      // A follow-up can submit its report to the earlier run that owns the output schema.
      let latestInstructionAt = 0;
      for (const message of implementationUserMessages(messages, cohortRuns)) {
        latestInstructionAt = Math.max(
          latestInstructionAt,
          DateTime.toEpochMillis(message.updatedAt),
        );
      }
      let decodedReport: DiscussionStageReport | undefined;
      let latestReportAt = latestInstructionAt;
      for (const { output } of cohortRuns) {
        if (output === undefined) continue;
        const submittedAt = Date.parse(output.submittedAt);
        if (submittedAt < latestReportAt) continue;
        const parsed = decodeStageReport(output.value);
        if (Option.isSome(parsed)) {
          latestReportAt = submittedAt;
          decodedReport = parsed.value;
        }
      }
      const pendingBackgroundTasks = derivePendingBackgroundWork({
        latestRun: latestCohortRun ?? null,
        providerThreads,
        turnItems,
        activeProviderThreadId: records.thread.activeProviderThreadId,
        hasActiveRun: activeCohortRuns.length > 0,
        runs,
      });
      const hasLiveBackgroundWork =
        subagents.some((task) => isOrchestrationV2WorkActive(task.status)) ||
        backgroundWorkHoldsCompletion(pendingBackgroundTasks) ||
        runs.some((run) => run.delegatedCompletion?.delivery != null);

      let collectAttemptsDispatched = 0;
      for (let attempt = 1; attempt <= STAGE_REVIEW_COLLECT_REPORT_MAX_ATTEMPTS; attempt += 1) {
        const msgId = stageReviewCollectReportMessageId({
          parentRunId: params.implementationRunId,
          reviewId: params.reviewId,
          attempt,
        });
        if (messages.some((msg) => msg.id === msgId)) collectAttemptsDispatched = attempt;
      }

      const result = {
        ok: true as const,
        thread: shell,
        cohortRuns,
        activeCohortRuns,
        latestCohortRun,
        decodedReport,
        hasLiveCohortWork: activeCohortRuns.length > 0 || hasLiveBackgroundWork,
        hasPendingUserRequest,
        collectAttemptsDispatched,
      };
      if (shellHasLiveMetadata) {
        if (stageReviewCohortCache.size >= STAGE_REVIEW_COHORT_CACHE_MAX) {
          const oldest = stageReviewCohortCache.keys().next().value;
          if (oldest !== undefined) stageReviewCohortCache.delete(oldest);
        }
        stageReviewCohortCache.set(cacheKey, { fingerprint: shellFingerprint, value: result });
      }
      return result;
    },
  );
  const persistStageReviewAutoAuthFromBaseline = Effect.fn(
    "WorkflowEngine.persistStageReviewAutoAuthFromBaseline",
  )(function* (params: {
    readonly runId: string;
    readonly rootReviewId: string;
    readonly autopilotId?: string | undefined;
    readonly discussionExecutionId: string;
    readonly project: string;
    readonly threadId: ThreadId;
    readonly workspace: "worktree" | "root";
    readonly expectedWorktreePath?: string | null | undefined;
    readonly expectedWorkspaceRoot?: string | undefined;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly maxAutoRevisions: number;
    readonly callerAuth?: {
      readonly sessionId: AuthSessionId;
      readonly subject: string;
    };
    readonly label?: string | undefined;
    readonly member?: number | undefined;
  }): Effect.fn.Return<void> {
    const authRecord: StageReviewAutoAuthRecord = {
      runId: params.runId,
      rootReviewId: params.rootReviewId,
      ...(params.autopilotId === undefined ? {} : { autopilotId: params.autopilotId }),
      discussionExecutionId: params.discussionExecutionId,
      project: params.project,
      threadId: params.threadId,
      workspace: params.workspace,
      ...(params.expectedWorktreePath === undefined
        ? {}
        : { expectedWorktreePath: params.expectedWorktreePath }),
      ...(params.expectedWorkspaceRoot === undefined
        ? {}
        : { expectedWorkspaceRoot: params.expectedWorkspaceRoot }),
      modelSelection: params.modelSelection,
      runtimeMode: params.runtimeMode,
      interactionMode: params.interactionMode,
      maxAutoRevisions: params.maxAutoRevisions,
      ...(params.callerAuth === undefined
        ? {}
        : {
            authSessionId: params.callerAuth.sessionId,
            authSubject: params.callerAuth.subject,
          }),
      ...(params.label === undefined ? {} : { label: params.label }),
      ...(params.member === undefined ? {} : { member: params.member }),
      createdAt: yield* nowIsoTimestamp,
    };
    yield* keyValues
      .set(
        stageReviewAuthKey(params.runId, params.rootReviewId),
        WorkflowStore.jsonText(encodeStageReviewAutoAuth(authRecord)),
      )
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
  });
  const disableStageReviewAutoAuth = Effect.fn("WorkflowEngine.disableStageReviewAutoAuth")(
    function* (
      runId: string,
      rootReviewId: string,
      existing: StageReviewAutoAuthRecord,
      autoStopReason: DiscussionStageReviewAutoStopReason,
      reason: string,
    ): Effect.fn.Return<void> {
      if (existing.disabledAutoStopReason !== undefined) return;
      yield* keyValues
        .set(
          stageReviewAuthKey(runId, rootReviewId),
          WorkflowStore.jsonText(
            encodeStageReviewAutoAuth({
              ...existing,
              disabledAutoStopReason: autoStopReason,
              disabledReason: reason,
            }),
          ),
        )
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    },
  );
  const verifyAndPinStageReviewFreezeAuth = Effect.fn(
    "WorkflowEngine.verifyAndPinStageReviewFreezeAuth",
  )(function* (params: {
    readonly runId: string;
    readonly rootReviewId: string;
    readonly frozenProjectId: string;
    readonly frozenWorktreePath: string | null;
    readonly anchorBoundWorktreePath?: string | null | undefined;
    readonly frozenWorkspaceRoot: string | null;
    readonly anchorBoundWorkspaceRoot?: string | undefined;
    readonly frozenModelSelection: ModelSelection;
    readonly frozenRuntimeMode: RuntimeMode;
    readonly frozenInteractionMode: ProviderInteractionMode;
    readonly anchorModelSelection?: ModelSelection | undefined;
    readonly anchorStartedRuntimeMode?: RuntimeMode | undefined;
    readonly anchorStartedInteractionMode?: ProviderInteractionMode | undefined;
  }): Effect.fn.Return<
    | { readonly ok: true }
    | { readonly ok: "retryable_error" }
    | {
        readonly ok: false;
        readonly autoStopReason: DiscussionStageReviewAutoStopReason;
        readonly staleWorkspaceOrModel: boolean;
      }
  > {
    const existing = yield* readStageReviewAutoAuth(params.runId, params.rootReviewId);
    if (existing === undefined) return { ok: true };
    if (existing.disabledAutoStopReason !== undefined) {
      return {
        ok: false,
        autoStopReason: existing.disabledAutoStopReason,
        staleWorkspaceOrModel: existing.disabledAutoStopReason === "implementation_changed",
      };
    }
    const failAndPersist = (
      autoStopReason: DiscussionStageReviewAutoStopReason,
      reason: string,
      staleWorkspaceOrModel: boolean,
    ) =>
      disableStageReviewAutoAuth(
        params.runId,
        params.rootReviewId,
        existing,
        autoStopReason,
        reason,
      ).pipe(Effect.as({ ok: false as const, autoStopReason, staleWorkspaceOrModel }));

    if (
      existing.project !== params.frozenProjectId ||
      existing.expectedWorkspaceRoot === undefined ||
      params.frozenWorkspaceRoot !== existing.expectedWorkspaceRoot ||
      (params.anchorBoundWorkspaceRoot !== undefined &&
        params.anchorBoundWorkspaceRoot !== existing.expectedWorkspaceRoot)
    ) {
      return yield* failAndPersist(
        "implementation_changed",
        "Implementation project or workspace root drifted before freeze.",
        true,
      );
    }
    let activeAuth = existing;
    if (existing.workspace === "root" || existing.expectedWorktreePath === null) {
      if (
        params.frozenWorktreePath !== null ||
        (params.anchorBoundWorktreePath !== undefined && params.anchorBoundWorktreePath !== null)
      ) {
        return yield* failAndPersist(
          "implementation_changed",
          "Implementation workspace drifted from shared root before freeze.",
          true,
        );
      }
    } else if (existing.expectedWorktreePath === undefined) {
      if (
        params.anchorBoundWorktreePath === undefined ||
        params.anchorBoundWorktreePath !== params.frozenWorktreePath ||
        (existing.workspace === "worktree" && params.anchorBoundWorktreePath === null)
      ) {
        return yield* failAndPersist(
          "implementation_changed",
          "Implementation worktree could not be verified against original run before freeze.",
          true,
        );
      }
      activeAuth = { ...existing, expectedWorktreePath: params.anchorBoundWorktreePath };
      yield* keyValues
        .set(
          stageReviewAuthKey(params.runId, params.rootReviewId),
          WorkflowStore.jsonText(encodeStageReviewAutoAuth(activeAuth)),
        )
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    } else if (
      existing.expectedWorktreePath !== params.frozenWorktreePath ||
      (params.anchorBoundWorktreePath !== undefined &&
        params.anchorBoundWorktreePath !== existing.expectedWorktreePath)
    ) {
      return yield* failAndPersist(
        "implementation_changed",
        "Implementation worktree moved before freeze.",
        true,
      );
    }
    const allowedAnchorBindings: Array<StageReviewAuthorizedBinding> = [
      {
        modelSelection: activeAuth.modelSelection,
        runtimeMode: activeAuth.runtimeMode,
        interactionMode: activeAuth.interactionMode,
      },
      ...(activeAuth.reauthorizedHistory ?? []),
      ...(activeAuth.reauthorizedFromModelSelection !== undefined
        ? [
            {
              modelSelection: activeAuth.reauthorizedFromModelSelection,
              runtimeMode: activeAuth.reauthorizedFromRuntimeMode ?? activeAuth.runtimeMode,
              interactionMode:
                activeAuth.reauthorizedFromInteractionMode ?? activeAuth.interactionMode,
            },
          ]
        : []),
    ];
    const anchorMatchesAuthorizedTuple = allowedAnchorBindings.some(
      (candidate) =>
        (params.anchorModelSelection === undefined ||
          modelSelectionsEqual(params.anchorModelSelection, candidate.modelSelection)) &&
        (params.anchorStartedRuntimeMode === undefined ||
          params.anchorStartedRuntimeMode === candidate.runtimeMode) &&
        (params.anchorStartedInteractionMode === undefined ||
          params.anchorStartedInteractionMode === candidate.interactionMode),
    );
    if (!modelSelectionsEqual(params.frozenModelSelection, activeAuth.modelSelection)) {
      return yield* failAndPersist(
        "implementation_changed",
        "Implementation model selection drifted before freeze.",
        true,
      );
    }
    if (
      params.frozenRuntimeMode !== activeAuth.runtimeMode ||
      params.frozenInteractionMode !== activeAuth.interactionMode
    ) {
      return yield* failAndPersist(
        "authorization_changed",
        "Implementation execution mode drifted before freeze.",
        false,
      );
    }
    if (!anchorMatchesAuthorizedTuple) {
      const anchorModelKnown =
        params.anchorModelSelection === undefined ||
        allowedAnchorBindings.some((candidate) =>
          modelSelectionsEqual(params.anchorModelSelection!, candidate.modelSelection),
        );
      return yield* failAndPersist(
        anchorModelKnown ? "authorization_changed" : "implementation_changed",
        anchorModelKnown
          ? "Implementation execution mode drifted before freeze."
          : "Implementation model selection drifted before freeze.",
        !anchorModelKnown,
      );
    }
    const authCheck = yield* verifyStageReviewAutoAuthorization(activeAuth);
    if (authCheck.ok === "retryable_error") {
      return { ok: "retryable_error" };
    }
    if (authCheck.ok === false) {
      return yield* failAndPersist("authorization_changed", authCheck.reason, false);
    }
    return { ok: true };
  });
  const verifyStageReviewAutoAuthorization = Effect.fn(
    "WorkflowEngine.verifyStageReviewAutoAuthorization",
  )(function* (
    auth: StageReviewAutoAuthRecord,
  ): Effect.fn.Return<
    | { readonly ok: true }
    | { readonly ok: "retryable_error" }
    | { readonly ok: false; readonly reason: string }
  > {
    if (Option.isNone(authSessions) || auth.authSessionId === undefined) {
      return { ok: false, reason: "Missing initiating session authorization." };
    }
    const sessionResult = yield* Effect.result(
      authSessions.value
        .getById({ sessionId: auth.authSessionId })
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
    );
    if (Result.isFailure(sessionResult)) return { ok: "retryable_error" };
    const reason = stageRevisionSessionRefusal(
      Option.getOrUndefined(sessionResult.success),
      yield* DateTime.now,
      Option.getOrUndefined(serverConfig),
    );
    if (reason !== undefined) return { ok: false, reason };
    if (Option.isSome(managedPolicy)) {
      const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
      if (ceiling !== undefined && isRuntimeModeAbove(auth.runtimeMode, ceiling)) {
        return {
          ok: false,
          reason: "Administrator runtime mode limit no longer permits this execution mode.",
        };
      }
    }
    return { ok: true };
  });
  const executeStageReviewAutoReviseIntent = Effect.fn(
    "WorkflowEngine.executeStageReviewAutoReviseIntent",
  )(function* (
    intentKey: string,
    options?: { readonly nonBlocking?: boolean },
  ): Effect.fn.Return<{
    readonly state: "done" | "pending";
    readonly watchChild?: { readonly runId: string; readonly reviewId: string };
  }> {
    const rawInitial = yield* keyValues
      .get(intentKey)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    if (rawInitial === undefined) return { state: "done" as const };
    const decodedInitial = decodeStageReviewAutoReviseIntent(rawInitial);
    if (Option.isNone(decodedInitial)) {
      yield* keyValues
        .delete(intentKey)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
      return { state: "done" as const };
    }
    const initialIntent = decodedInitial.value;
    const launchLockKey = `${initialIntent.runId}\0auto-revise\0${initialIntent.idempotencyKey}`;

    const body = Effect.gen(function* () {
      const rawCurrent = yield* keyValues
        .get(intentKey)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      if (rawCurrent === undefined) return { state: "done" as const };
      const decodedCurrent = decodeStageReviewAutoReviseIntent(rawCurrent);
      if (Option.isNone(decodedCurrent)) {
        yield* keyValues
          .delete(intentKey)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        return { state: "done" as const };
      }
      const intent = decodedCurrent.value;

      const fallBackParentLocked = Effect.fnUntraced(function* (
        autoStopReason: DiscussionStageReviewAutoStopReason,
      ) {
        const steps = yield* store.steps(intent.runId);
        const parent = stageReviewsOf(steps).find(
          (item) => item.reviewId === intent.parentReviewId,
        );
        const now = yield* nowIsoTimestamp;
        const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
        const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
        if (parent !== undefined && parent.status === "reviewing") {
          const nextSeq = nextDiscussionStageReviewSeq(steps);
          const preservedVerdict = parent.verdict ?? intent.verdict;
          batchSteps.push({
            name: discussionStageReviewStep(nextSeq),
            change: encodeStageReviewRecord({
              ...parent,
              status: "awaiting_confirmation",
              ...(preservedVerdict === undefined ? {} : { verdict: preservedVerdict }),
              autoStopReason,
              updatedAt: now,
            }),
          });
        }
        if (intent.autopilotId !== undefined) {
          const currentAutopilot = autopilotOf(steps);
          if (
            currentAutopilot !== null &&
            currentAutopilot.autopilotId === intent.autopilotId &&
            isDiscussionAutopilotActive(currentAutopilot) &&
            (yield* readAutopilotStop(intent.runId, intent.autopilotId)) === undefined
          ) {
            const existingApAuth = yield* readAutopilotAuth(intent.runId, intent.autopilotId);
            if (existingApAuth !== undefined) {
              const pausedSummaryKey: string | null | undefined =
                intent.expectedSummaryKey !== undefined
                  ? intent.expectedSummaryKey
                  : parent?.reviewTurn !== undefined
                    ? ((yield* computeSummaryStepKey(steps, parent.reviewTurn)) ?? null)
                    : undefined;
              const pausedPauseRule =
                intent.expectedPauseRule !== undefined
                  ? intent.expectedPauseRule
                  : (currentAutopilot.pauseRule ?? null);
              const {
                pausedAtTurn: _pt,
                pausedAtReviewId: _pr,
                pausedPauseRule: _ppr,
                pausedSummaryKey: _psk,
                resumedFromTurn: _rt,
                resumedFromReviewId: _rr,
                resumedSeq: _rs,
                resumedPauseRule: _rpr,
                resumedSummaryKey: _rsk,
                ...restApAuth
              } = existingApAuth;
              kvSets.push({
                key: autopilotAuthKey(intent.runId, intent.autopilotId),
                valueJson: WorkflowStore.jsonText(
                  encodeAutopilotAuth({
                    ...restApAuth,
                    pausedAtReviewId: intent.parentReviewId,
                    pausedPauseRule,
                    ...(pausedSummaryKey === undefined ? {} : { pausedSummaryKey }),
                    updatedAt: now,
                  }),
                ),
              });
            }
            const {
              pauseReason: _r,
              pauseEvidence: _e,
              pauseTriggered: _t,
              ...baseAutopilot
            } = currentAutopilot;
            const pauseReason =
              autoStopReason === "authorization_changed"
                ? "Autopilot paused: initiating session or execution authorization changed."
                : autoStopReason === "implementation_changed"
                  ? "Autopilot paused: implementation workspace or model changed."
                  : autoStopReason === "discussion_changed"
                    ? "Autopilot paused: discussion changed before dispatching follow-up."
                    : "Autopilot paused: could not dispatch autonomous implementation follow-up.";
            batchSteps.push({
              name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
              change: encodeAutopilotRecord({
                ...baseAutopilot,
                status: "paused",
                pauseReason,
                pauseTriggered: false,
                updatedAt: now,
              }),
            });
          }
        }
        yield* store.recordDiscussionBatch(intent.runId, batchSteps, {
          ...(kvSets.length > 0 ? { sets: kvSets } : {}),
          deletes: [intentKey],
        });
      });

      const fallBackParent = (autoStopReason: DiscussionStageReviewAutoStopReason) =>
        discussionUpdates.withLock(intent.runId, fallBackParentLocked(autoStopReason));

      const autopilotStop =
        intent.autopilotId === undefined
          ? undefined
          : yield* readAutopilotStop(intent.runId, intent.autopilotId);
      if (autopilotStop !== undefined) {
        yield* discussionUpdates.withLock(
          intent.runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(intent.runId);
            const parent = stageReviewsOf(steps).find(
              (item) => item.reviewId === intent.parentReviewId,
            );
            const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
            if (parent !== undefined && isDiscussionStageReviewActive(parent)) {
              batchSteps.push({
                name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                change: encodeStageReviewRecord({
                  ...parent,
                  status: "cancelled",
                  reasonCode: "cancelled_by_user",
                  reason: autopilotStop.reason,
                  updatedAt: yield* nowIsoTimestamp,
                }),
              });
            }
            yield* store.recordDiscussionBatch(intent.runId, batchSteps, {
              deletes: [intentKey],
            });
          }),
        );
        return { state: "done" as const };
      }

      const stopRecord = yield* readStageReviewChainStop(intent.runId, intent.rootReviewId);
      if (stopRecord !== undefined) {
        yield* discussionUpdates.withLock(
          intent.runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(intent.runId);
            const parent = stageReviewsOf(steps).find(
              (item) => item.reviewId === intent.parentReviewId,
            );
            const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
            if (parent !== undefined && isDiscussionStageReviewActive(parent)) {
              batchSteps.push({
                name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                change: encodeStageReviewRecord({
                  ...parent,
                  status: "cancelled",
                  reasonCode: stopRecord.reasonCode,
                  reason: stopRecord.reason,
                  updatedAt: yield* nowIsoTimestamp,
                }),
              });
            }
            yield* store.recordDiscussionBatch(intent.runId, batchSteps, {
              deletes: [intentKey],
            });
          }),
        );
        return { state: "done" as const };
      }

      const auth = yield* readStageReviewAutoAuth(intent.runId, intent.rootReviewId);
      if (auth === undefined || auth.threadId !== intent.threadId) {
        yield* fallBackParent("authorization_changed");
        return { state: "done" as const };
      }

      let expectedWorktreePath =
        auth.expectedWorktreePath !== undefined
          ? auth.expectedWorktreePath
          : auth.workspace === "root"
            ? null
            : undefined;
      let backfilledExpectedWorktreePath: string | undefined;
      const expectedWorkspaceRoot = auth.expectedWorkspaceRoot;
      // Phase A (unlocked): check already-landed run or run slow Git workspace verification
      // without holding discussionUpdates.withLock during Git I/O.
      let alreadyLandedRunId: RunId | undefined;
      let verifiedProjectId: ProjectId | undefined;
      if (Option.isSome(threadManagement)) {
        const existingRecordsResult = yield* Effect.result(
          threadManagement.value
            .getThreadRecords(intent.threadId, ["runs", "messages"], {
              messageIds: [intent.messageId],
            })
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(existingRecordsResult)) {
          if (isProjectionThreadNotFoundCause(existingRecordsResult.failure)) {
            yield* fallBackParent("implementation_changed");
            return { state: "done" as const };
          }
          return { state: "pending" as const };
        }
        const alreadyLanded = resolveRunByMessageId(
          existingRecordsResult.success,
          intent.messageId,
        );
        if (alreadyLanded !== undefined) {
          if (
            alreadyLanded.status === "preparing" &&
            alreadyLanded.workspacePreparation !== undefined &&
            Option.isSome(threadLaunch)
          ) {
            yield* threadLaunch.value
              .prepareRun({
                commandId: CommandId.make(`${intent.commandId}:prepare:${yield* random.uuidV4()}`),
                threadId: intent.threadId,
                runId: alreadyLanded.id,
              })
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          }
          alreadyLandedRunId = alreadyLanded.id;
        } else if (
          expectedWorktreePath === undefined &&
          auth.workspace === "worktree" &&
          intent.implementationRunId !== undefined
        ) {
          // Async worktree preparation binds boundWorktreePath on the anchor run after launch;
          // if that run failed before snapshot/collect_report, backfill from the anchor run here.
          const anchorRun = existingRecordsResult.success.runs.find(
            (candidate) => candidate.id === intent.implementationRunId,
          );
          const resolvedAnchorWorktree =
            typeof anchorRun?.boundWorktreePath === "string" &&
            anchorRun.boundWorktreePath.trim().length > 0
              ? anchorRun.boundWorktreePath
              : undefined;
          if (
            resolvedAnchorWorktree !== undefined &&
            resolvedAnchorWorktree === existingRecordsResult.success.thread.worktreePath &&
            (anchorRun?.boundWorkspaceRoot === undefined ||
              anchorRun.boundWorkspaceRoot === expectedWorkspaceRoot)
          ) {
            expectedWorktreePath = resolvedAnchorWorktree;
            backfilledExpectedWorktreePath = resolvedAnchorWorktree;
          }
        }
      }

      if (alreadyLandedRunId === undefined) {
        if (expectedWorktreePath === undefined || expectedWorkspaceRoot === undefined) {
          yield* fallBackParent("implementation_changed");
          return { state: "done" as const };
        }
        const verified = yield* verifyStageReviewAutoRevisionWorkspace({
          discussionProject: auth.project,
          threadId: intent.threadId,
          commandId: intent.commandId,
          messageId: intent.messageId,
          expectedProjectId: ProjectId.make(auth.project),
          expectedRuntimeMode: auth.runtimeMode,
          expectedInteractionMode: auth.interactionMode,
          expectedWorktreePath,
          expectedWorkspaceRoot,
          expectedModelSelection: auth.modelSelection,
          expectedSnapshotOid: intent.snapshotOid,
        }).pipe(provideDiscussionImplServices);
        if (!verified.ok) {
          if (verified.retryable) {
            return { state: "pending" as const };
          }
          yield* fallBackParent(verified.autoStopReason);
          return { state: "done" as const };
        }
        verifiedProjectId = verified.projectId;
        alreadyLandedRunId = verified.alreadyLandedRunId;
      }

      // Phase B (serialized under discussionUpdates.withLock): re-verify chain stop, discussion
      // state, and live authorization right before sending, then commit parent/child/link and
      // intent deletion in ONE atomic SQLite transaction. Autopilot sends between two runs of it.
      const lockedPhase = discussionUpdates.withLock(
        intent.runId,
        Effect.gen(function* () {
          const latestStop = yield* readStageReviewChainStop(intent.runId, intent.rootReviewId);
          const row = yield* store.run(intent.runId);
          const executionId = yield* store.discussionExecutionId(intent.runId);
          const steps = yield* store.steps(intent.runId);
          const parent = stageReviewsOf(steps).find(
            (item) => item.reviewId === intent.parentReviewId,
          );
          const existingLinks = resolveDiscussionImplementations(
            steps
              .filter((step) => step.name.startsWith("impl-"))
              .map(({ name, status, result_json }) => ({
                name,
                status,
                result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
              })),
          );
          const existingLink = existingLinks.findLast((item) => item.threadId === intent.threadId);
          const discussionStillValid =
            latestStop === undefined &&
            row !== undefined &&
            row.ended_at === null &&
            row.status !== "paused" &&
            !isDiscussionArchived(toRun(row)) &&
            executionId === intent.discussionExecutionId &&
            existingLink !== undefined;

          const latestAutopilotStop =
            intent.autopilotId === undefined
              ? undefined
              : yield* readAutopilotStop(intent.runId, intent.autopilotId);
          const latestAutopilot = intent.autopilotId === undefined ? null : autopilotOf(steps);
          const autopilotPausedOrGone =
            intent.autopilotId !== undefined &&
            (latestAutopilotStop !== undefined ||
              latestAutopilot === null ||
              latestAutopilot.autopilotId !== intent.autopilotId ||
              latestAutopilot.status !== "running");
          const parentEligible =
            parent !== undefined &&
            (parent.status === "reviewing" ||
              (intent.autopilotId !== undefined &&
                (parent.status === "awaiting_confirmation" ||
                  parent.status === "failed" ||
                  parent.status === "cancelled")));

          if (alreadyLandedRunId === undefined) {
            if (autopilotPausedOrGone) {
              if (latestAutopilotStop !== undefined) {
                const cancelBatch: Array<{ readonly name: string; readonly change: Schema.Json }> =
                  [];
                if (parent !== undefined && isDiscussionStageReviewActive(parent)) {
                  cancelBatch.push({
                    name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                    change: encodeStageReviewRecord({
                      ...parent,
                      status: "cancelled",
                      reasonCode: "cancelled_by_user",
                      reason: latestAutopilotStop.reason,
                      updatedAt: yield* nowIsoTimestamp,
                    }),
                  });
                }
                yield* store.recordDiscussionBatch(intent.runId, cancelBatch, {
                  deletes: [intentKey],
                });
              } else {
                yield* fallBackParentLocked("needs_human");
              }
              return { state: "done" as const };
            }
            if (!discussionStillValid || !parentEligible) {
              const cancelBatch: Array<{ readonly name: string; readonly change: Schema.Json }> =
                [];
              const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
              if (parent !== undefined && parent.status === "reviewing") {
                const now = yield* nowIsoTimestamp;
                const reasonCode: DiscussionStageReviewReasonCode =
                  latestStop !== undefined
                    ? latestStop.reasonCode
                    : row !== undefined && isDiscussionArchived(toRun(row))
                      ? "discussion_archived"
                      : executionId !== intent.discussionExecutionId
                        ? "discussion_reopened"
                        : existingLink === undefined
                          ? "thread_unlinked"
                          : row !== undefined && row.ended_at === null && row.status === "paused"
                            ? "discussion_paused"
                            : "discussion_ended";
                const reason =
                  latestStop !== undefined
                    ? latestStop.reason
                    : reasonCode === "discussion_paused"
                      ? "Discussion was paused before automatic revision could start."
                      : "Discussion changed before automatic revision could start.";
                cancelBatch.push({
                  name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                  change: encodeStageReviewRecord({
                    ...parent,
                    status: "cancelled",
                    reasonCode,
                    reason,
                    updatedAt: now,
                  }),
                });
                if (latestStop === undefined) {
                  kvSets.push({
                    key: stageReviewStopKey(intent.runId, intent.rootReviewId),
                    valueJson: WorkflowStore.jsonText(
                      encodeStageReviewChainStop({
                        runId: intent.runId,
                        rootReviewId: intent.rootReviewId,
                        stoppedAt: now,
                        reasonCode,
                        reason,
                      }),
                    ),
                  });
                }
              }
              yield* store.recordDiscussionBatch(intent.runId, cancelBatch, {
                ...(kvSets.length > 0 ? { sets: kvSets } : {}),
                deletes: [intentKey],
              });
              return { state: "done" as const };
            }

            const discussion =
              row.input_json !== null
                ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
                : Option.none();
            if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
              yield* store.recordDiscussionBatch(intent.runId, [], { deletes: [intentKey] });
              return { state: "done" as const };
            }

            // Autopilot-owned revise/advance only yields to newer PUBLIC discussion turns/mail;
            // private or group side-chats never block autonomous continuation.
            const hasNewerTurnOrQueue =
              intent.autopilotId !== undefined
                ? projectPublicDiscussionTurns(discussion.value, steps).hasNewerPublicTurnAfter(
                    intent.reviewTurn,
                  ) || (yield* hasPendingPublicMail(intent.runId, discussion.value, steps))
                : nextDiscussionTurn(steps) !== intent.reviewTurn + 1 ||
                  (yield* store.hasDiscussionActivityAfterTurn(intent.runId, intent.reviewTurn));
            if (hasNewerTurnOrQueue) {
              yield* fallBackParentLocked("discussion_changed");
              return { state: "done" as const };
            }

            if (expectedWorktreePath === undefined || expectedWorkspaceRoot === undefined) {
              yield* fallBackParentLocked("implementation_changed");
              return { state: "done" as const };
            }
            const latestStageAuth = yield* readStageReviewAutoAuth(
              intent.runId,
              intent.rootReviewId,
            );
            if (latestStageAuth === undefined || latestStageAuth.threadId !== intent.threadId) {
              yield* fallBackParentLocked("authorization_changed");
              return { state: "done" as const };
            }
            if (latestStageAuth.disabledAutoStopReason !== undefined) {
              yield* fallBackParentLocked(latestStageAuth.disabledAutoStopReason);
              return { state: "done" as const };
            }
            if (
              latestStageAuth.expectedWorktreePath !== undefined &&
              latestStageAuth.expectedWorktreePath !== expectedWorktreePath
            ) {
              yield* fallBackParentLocked("implementation_changed");
              return { state: "done" as const };
            }
            if (
              backfilledExpectedWorktreePath !== undefined &&
              latestStageAuth.expectedWorktreePath === undefined
            ) {
              yield* keyValues
                .set(
                  stageReviewAuthKey(intent.runId, intent.rootReviewId),
                  WorkflowStore.jsonText(
                    encodeStageReviewAutoAuth({
                      ...latestStageAuth,
                      expectedWorktreePath: backfilledExpectedWorktreePath,
                    }),
                  ),
                )
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
            }
            const authCheck = yield* verifyStageReviewAutoAuthorization(latestStageAuth);
            if (authCheck.ok === "retryable_error") {
              return { state: "pending" as const };
            }
            if (authCheck.ok === false) {
              yield* fallBackParentLocked("authorization_changed");
              return { state: "done" as const };
            }
            if (intent.autopilotId !== undefined) {
              const apAuth = yield* readAutopilotAuth(intent.runId, intent.autopilotId);
              if (apAuth === undefined) {
                yield* fallBackParentLocked("authorization_changed");
                return { state: "done" as const };
              }
              const apAuthCheck = yield* verifyAutopilotAuthorization(apAuth);
              if (apAuthCheck.ok === "retryable_error") {
                return { state: "pending" as const };
              }
              if (apAuthCheck.ok === false) {
                yield* fallBackParentLocked("authorization_changed");
                return { state: "done" as const };
              }
            }

            // Autopilot revise/advance follows only the pause rule and summary it was decided under;
            // otherwise the parent re-evaluates over its existing reviewer replies.
            if (intent.autopilotId !== undefined && latestAutopilot !== null) {
              const ruleChanged =
                intent.expectedPauseRule !== undefined &&
                (latestAutopilot.pauseRule ?? null) !== intent.expectedPauseRule;
              const summaryChanged =
                intent.expectedSummaryKey !== undefined &&
                ((yield* computeSummaryStepKey(steps, intent.reviewTurn)) ?? null) !==
                  intent.expectedSummaryKey;
              if (ruleChanged || summaryChanged) {
                // An earlier attempt may have been accepted before a retryable failure; its run
                // must project and be adopted rather than voided.
                const earlierAttemptAccepted =
                  Option.isSome(threadManagement) &&
                  threadManagement.value.commandReceiptStatus !== undefined
                    ? (yield* threadManagement.value.commandReceiptStatus(intent.commandId).pipe(
                        Effect.provideService(SqlClient.SafeIntegers, false),
                        Effect.orElseSucceed(() => "accepted" as const),
                      )) === "accepted"
                    : false;
                if (earlierAttemptAccepted) return { state: "pending" as const };
                const reopenBatch: Array<{ readonly name: string; readonly change: Schema.Json }> =
                  [];
                if (parent !== undefined && parent.status === "awaiting_confirmation") {
                  const { verdict: _v, autoStopReason: _s, ...baseParent } = parent;
                  reopenBatch.push({
                    name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                    change: encodeStageReviewRecord({
                      ...baseParent,
                      status: "reviewing",
                      updatedAt: yield* nowIsoTimestamp,
                    }),
                  });
                }
                yield* store.recordDiscussionBatch(intent.runId, reopenBatch, {
                  deletes: [
                    intentKey,
                    autopilotDispatchRecordKey(
                      intent.runId,
                      intent.autopilotId,
                      `autorevise:${intent.childReviewId}`,
                    ),
                  ],
                });
                return { state: "pending" as const };
              }
            }

            let pendingAutoReviseDispatchKey: string | undefined;
            if (intent.autopilotId !== undefined) {
              const dispatchWrite = yield* persistAutopilotPendingDispatchLocked({
                dispatchId: `autorevise:${intent.childReviewId}`,
                kind: "auto_revise",
                runId: intent.runId,
                autopilotId: intent.autopilotId,
                projectId: auth.project,
                workspace: auth.workspace,
                workspaceRoot: expectedWorkspaceRoot,
                targetThreadId: intent.threadId,
                deterministicMessageId: intent.messageId,
                commandId: intent.commandId,
                createdAt: yield* nowIsoTimestamp,
              });
              if (!dispatchWrite.ok) {
                yield* store.recordDiscussionBatch(intent.runId, [], { deletes: [intentKey] });
                return { state: "done" as const };
              }
              pendingAutoReviseDispatchKey = dispatchWrite.key;
            }

            const sendInput = {
              runId: intent.runId,
              discussionTitle: resolveDiscussionPublicTitle({
                discussion: discussion.value,
                runTitle: row.title,
                steps,
              }),
              projectId: verifiedProjectId ?? ProjectId.make(auth.project),
              threadId: intent.threadId,
              commandId: intent.commandId,
              messageId: intent.messageId,
              promptText: intent.promptText,
              afterRunId: intent.afterRunId,
              ...(intent.implementationRunId === undefined
                ? {}
                : { implementationRunId: intent.implementationRunId }),
              ...(intent.userApprovedContinuation === true
                ? { allowTerminalNonCompletedAnchor: true }
                : {}),
              expectedProjectId: ProjectId.make(auth.project),
              expectedRuntimeMode: auth.runtimeMode,
              expectedInteractionMode: auth.interactionMode,
              expectedWorktreePath,
              expectedWorkspaceRoot,
              expectedModelSelection: auth.modelSelection,
              ...(auth.authSessionId === undefined
                ? {}
                : { expectedAuthSessionId: auth.authSessionId }),
            };
            if (intent.autopilotId !== undefined) {
              // Autopilot sends outside the discussion lock so an emergency stop never waits on
              // provider I/O; the durable dispatch record and the re-locked commit cover the gap.
              return { state: "send" as const, sendInput, pendingAutoReviseDispatchKey };
            }
            const sent = yield* sendStageReviewAutoRevisionMessage(sendInput).pipe(
              provideDiscussionImplServices,
            );
            if (!sent.ok) {
              if (sent.retryable) {
                return { state: "pending" as const };
              }
              yield* fallBackParentLocked(sent.autoStopReason);
              return { state: "done" as const };
            }
            alreadyLandedRunId = sent.runId;
          } else if (!discussionStillValid || !parentEligible || autopilotPausedOrGone) {
            // Do not arm a new child review if the user stopped/cancelled the parent or chain
            // or changed the discussion while recovery found an already-landed run.
            yield* store.recordDiscussionBatch(intent.runId, [], {
              deletes: [
                intentKey,
                // The landed run is known; only a stopped autopilot still needs the record.
                ...(intent.autopilotId !== undefined && latestAutopilotStop === undefined
                  ? [
                      autopilotDispatchRecordKey(
                        intent.runId,
                        intent.autopilotId,
                        `autorevise:${intent.childReviewId}`,
                      ),
                    ]
                  : []),
              ],
            });
            return {
              state: "done" as const,
              ...(intent.autopilotId !== undefined && latestAutopilotStop !== undefined
                ? {
                    stopRun: {
                      autopilotId: intent.autopilotId,
                      threadId: intent.threadId,
                      runId: alreadyLandedRunId,
                      reason: latestAutopilotStop.reason,
                    },
                  }
                : {}),
            };
          }

          const finalRunId = alreadyLandedRunId;
          const now = yield* nowIsoTimestamp;
          const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
          const confirmedMember =
            auth.member ??
            resolveConfirmedDiscussionImplementerMember(existingLinks, intent.threadId);
          if (
            !existingLinks.some(
              (item) => item.threadId === intent.threadId && item.turn === intent.reviewTurn,
            )
          ) {
            const nextImplSeq = nextDiscussionImplementationSeq(steps);
            const continuedLink: DiscussionImplementationLink = {
              threadId: intent.threadId,
              turn: intent.reviewTurn,
              ...(existingLink!.label === undefined ? {} : { label: existingLink!.label }),
              ...(confirmedMember === undefined ? {} : { member: confirmedMember }),
              ...(existingLink!.inheritedFrom === undefined
                ? {}
                : { inheritedFrom: existingLink!.inheritedFrom }),
              linkedAt: now,
            };
            batchSteps.push({
              name: discussionImplStep(nextImplSeq),
              change: continuedLink,
            });
          }

          let nextStageSeq = nextDiscussionStageReviewSeq(steps);
          const currentReviews = stageReviewsOf(steps);
          const parentReview = currentReviews.find(
            (item) => item.reviewId === intent.parentReviewId,
          );
          if (
            parentReview !== undefined &&
            (parentReview.status === "reviewing" ||
              (intent.autopilotId !== undefined && parentReview.status === "awaiting_confirmation"))
          ) {
            const preservedVerdict = parentReview.verdict ?? intent.verdict;
            batchSteps.push({
              name: discussionStageReviewStep(nextStageSeq),
              change: encodeStageReviewRecord({
                ...parentReview,
                status: "completed",
                resolution: "continued",
                ...(preservedVerdict === undefined ? {} : { verdict: preservedVerdict }),
                ...(intent.userApprovedContinuation === true
                  ? { userApprovedContinuation: true, userApprovedAt: now }
                  : {}),
                continuedByIdempotencyKey: `internal:${intent.commandId}`,
                updatedAt: now,
              }),
            });
            nextStageSeq += 1;
          }

          const existingChild = currentReviews.find(
            (item) => item.reviewId === intent.childReviewId,
          );
          let watchChild: { readonly runId: string; readonly reviewId: string } | undefined;
          if (existingChild === undefined) {
            const hasConflicting = currentReviews.some(
              (item) =>
                (item.status === "armed" || item.status === "reviewing") &&
                item.reviewId !== intent.parentReviewId &&
                item.reviewId !== intent.childReviewId,
            );
            if (!hasConflicting) {
              batchSteps.push({
                name: discussionStageReviewStep(nextStageSeq),
                change: encodeStageReviewRecord({
                  reviewId: intent.childReviewId,
                  rootReviewId: intent.rootReviewId,
                  parentReviewId: intent.parentReviewId,
                  ...(intent.autopilotId === undefined ? {} : { autopilotId: intent.autopilotId }),
                  ...(intent.actionKind === undefined ? {} : { actionKind: intent.actionKind }),
                  threadId: intent.threadId,
                  implementationRunId: finalRunId,
                  stage: intent.stage,
                  ...(intent.focus === undefined ? {} : { focus: intent.focus }),
                  followUps: intent.followUps,
                  ...(intent.autoSummarize === undefined
                    ? {}
                    : { autoSummarize: intent.autoSummarize }),
                  maxAutoRevisions: intent.maxAutoRevisions,
                  autoRevisionCount: intent.autoRevisionIndex,
                  discussionExecutionId: intent.discussionExecutionId,
                  status: "armed",
                  createdAt: now,
                  updatedAt: now,
                }),
              });
              watchChild = { runId: intent.runId, reviewId: intent.childReviewId };
            }
          } else if (existingChild.status === "armed" || existingChild.status === "reviewing") {
            watchChild = { runId: intent.runId, reviewId: existingChild.reviewId };
          }

          if (
            intent.autopilotId !== undefined &&
            latestAutopilot !== null &&
            latestAutopilot.autopilotId === intent.autopilotId &&
            latestAutopilot.status === "running"
          ) {
            const isAdvance = intent.actionKind === "advance";
            batchSteps.push({
              name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
              change: encodeAutopilotRecord({
                ...latestAutopilot,
                phase: "implementing",
                activeThreadId: intent.threadId,
                activeReviewId: intent.childReviewId,
                stageCount: isAdvance
                  ? (intent.stageNumber ?? latestAutopilot.stageCount + 1)
                  : latestAutopilot.stageCount,
                revisionCount: isAdvance ? 0 : latestAutopilot.revisionCount + 1,
                updatedAt: now,
              }),
            });
          }

          const commitDeletes = [
            intentKey,
            ...(intent.autopilotId !== undefined
              ? [
                  autopilotDispatchRecordKey(
                    intent.runId,
                    intent.autopilotId,
                    `autorevise:${intent.childReviewId}`,
                  ),
                ]
              : []),
          ];
          yield* store.recordDiscussionBatch(intent.runId, batchSteps, {
            deletes: commitDeletes,
          });
          return {
            state: "done" as const,
            ...(watchChild === undefined ? {} : { watchChild }),
          };
        }),
      );
      let lockedOutcome = yield* lockedPhase;
      if (lockedOutcome.state === "send") {
        const { sendInput, pendingAutoReviseDispatchKey } = lockedOutcome;
        const sent = yield* sendStageReviewAutoRevisionMessage(sendInput).pipe(
          provideDiscussionImplServices,
        );
        if (!sent.ok) {
          if (sent.retryable) return { state: "pending" as const };
          if (pendingAutoReviseDispatchKey !== undefined && intent.autopilotId !== undefined) {
            yield* settleRejectedAutopilotDispatch(
              intent.runId,
              intent.autopilotId,
              pendingAutoReviseDispatchKey,
            );
          }
          yield* fallBackParent(sent.autoStopReason);
          return { state: "done" as const };
        }
        alreadyLandedRunId = sent.runId;
        // Re-locked commit: a stop that landed during the send turns this into a runaway interrupt.
        lockedOutcome = yield* lockedPhase;
        if (lockedOutcome.state === "send") return { state: "pending" as const };
      }
      if ("stopRun" in lockedOutcome && lockedOutcome.stopRun !== undefined) {
        yield* interruptRunawayAutopilotRun({
          runId: intent.runId,
          autopilotId: lockedOutcome.stopRun.autopilotId,
          threadId: lockedOutcome.stopRun.threadId,
          targetRunId: lockedOutcome.stopRun.runId,
          reason: lockedOutcome.stopRun.reason,
        });
      }
      return {
        state: lockedOutcome.state,
        ...("watchChild" in lockedOutcome && lockedOutcome.watchChild !== undefined
          ? { watchChild: lockedOutcome.watchChild }
          : {}),
      };
    });

    const trackedBody =
      initialIntent.autopilotId === undefined
        ? body
        : trackAutopilotDispatch(
            initialIntent.runId,
            initialIntent.autopilotId,
            body.pipe(
              Effect.onInterrupt(() =>
                Effect.gen(function* () {
                  const postInterruptStop = yield* readAutopilotStop(
                    initialIntent.runId,
                    initialIntent.autopilotId!,
                  );
                  if (postInterruptStop === undefined) return;
                  const landedRecords = Option.isSome(threadManagement)
                    ? yield* threadManagement.value
                        .getThreadRecords(initialIntent.threadId, ["runs", "messages"], {
                          messageIds: [initialIntent.messageId],
                        })
                        .pipe(
                          Effect.provideService(SqlClient.SafeIntegers, false),
                          Effect.orElseSucceed(() => null),
                        )
                    : null;
                  const landedRun =
                    landedRecords === null
                      ? undefined
                      : resolveRunByMessageId(landedRecords, initialIntent.messageId);
                  if (landedRun !== undefined) {
                    yield* interruptRunawayAutopilotRun({
                      runId: initialIntent.runId,
                      autopilotId: initialIntent.autopilotId!,
                      threadId: initialIntent.threadId,
                      targetRunId: landedRun.id,
                      reason: postInterruptStop.reason,
                    });
                  }
                }).pipe(Effect.ignore),
              ),
            ),
          );

    if (options?.nonBlocking) {
      const locked = yield* stageReviewArmLocks.tryWithLock(
        initialIntent.runId,
        discussionImplLaunches.tryWithLock(launchLockKey, trackedBody),
      );
      if (Option.isNone(locked) || Option.isNone(locked.value)) {
        return { state: "pending" as const };
      }
      return locked.value.value;
    }
    return yield* stageReviewArmLocks.withLock(
      initialIntent.runId,
      discussionImplLaunches.withLock(launchLockKey, trackedBody),
    );
  });
  const cancelActiveStageReviewsLocked = Effect.fn("WorkflowEngine.cancelActiveStageReviewsLocked")(
    function* (
      runId: string,
      options?: {
        readonly threadId?: ThreadId;
        readonly reason?: string;
        readonly reasonCode?: DiscussionStageReviewReasonCode;
      },
    ) {
      const steps = yield* store.steps(runId);
      const allReviews = stageReviewsOf(steps);
      const active = allReviews.filter(
        (item) =>
          isDiscussionStageReviewActive(item) &&
          (options?.threadId === undefined || item.threadId === options.threadId),
      );
      const pendingIntents = (yield* readPendingAutoReviseIntents(
        `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:`,
      )).filter(
        ({ intent }) => options?.threadId === undefined || intent.threadId === options.threadId,
      );
      const pendingLaunchIntents = (yield* readLaunchIntents(
        `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${runId}:`,
      )).filter(
        ({ intent }) =>
          options?.threadId === undefined ||
          intent.expectedThreadId === options.threadId ||
          intent.continueThreadId === options.threadId,
      );
      if (active.length === 0 && pendingIntents.length === 0 && pendingLaunchIntents.length === 0) {
        return;
      }
      const now = yield* nowIsoTimestamp;
      const reasonCode = options?.reasonCode ?? "cancelled_by_user";
      const reason = options?.reason ?? "Cancelled.";
      const stoppedRoots = new Set<string>();
      const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
      const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
      let nextSeq = nextDiscussionStageReviewSeq(steps);

      for (const item of active) {
        const candidateTurn = item.reviewTurn ?? item.preparedTurn;
        if (candidateTurn !== undefined) {
          yield* stopOwnedStageReviewTurnLocked(runId, steps, item.reviewId, candidateTurn);
        }
        const rootId = stageReviewRootId(item);
        if (!stoppedRoots.has(rootId)) {
          stoppedRoots.add(rootId);
          if ((yield* readStageReviewChainStop(runId, rootId)) === undefined) {
            kvSets.push({
              key: stageReviewStopKey(runId, rootId),
              valueJson: WorkflowStore.jsonText(
                encodeStageReviewChainStop({
                  runId,
                  rootReviewId: rootId,
                  stoppedAt: now,
                  reasonCode,
                  reason,
                }),
              ),
            });
          }
        }
        batchSteps.push({
          name: discussionStageReviewStep(nextSeq),
          change: encodeStageReviewRecord({
            ...item,
            status: "cancelled",
            ...(options?.reasonCode === undefined ? {} : { reasonCode: options.reasonCode }),
            ...(options?.reason === undefined ? {} : { reason: options.reason }),
            updatedAt: now,
          }),
        });
        nextSeq += 1;
      }

      for (const { intent } of pendingIntents) {
        if (!stoppedRoots.has(intent.rootReviewId)) {
          stoppedRoots.add(intent.rootReviewId);
          if ((yield* readStageReviewChainStop(runId, intent.rootReviewId)) === undefined) {
            kvSets.push({
              key: stageReviewStopKey(runId, intent.rootReviewId),
              valueJson: WorkflowStore.jsonText(
                encodeStageReviewChainStop({
                  runId,
                  rootReviewId: intent.rootReviewId,
                  stoppedAt: now,
                  reasonCode,
                  reason,
                }),
              ),
            });
          }
        }
      }

      for (const { intent } of pendingLaunchIntents) {
        const launchRootIds: Array<string> = [];
        if (intent.stageReviewId !== undefined) {
          launchRootIds.push(intent.stageReviewId);
        }
        if (intent.resolveStageReviewId !== undefined) {
          const prior = allReviews.find((item) => item.reviewId === intent.resolveStageReviewId);
          launchRootIds.push(stageReviewRootId(prior ?? { reviewId: intent.resolveStageReviewId }));
        }
        for (const rootId of launchRootIds) {
          if (stoppedRoots.has(rootId)) continue;
          stoppedRoots.add(rootId);
          if ((yield* readStageReviewChainStop(runId, rootId)) === undefined) {
            kvSets.push({
              key: stageReviewStopKey(runId, rootId),
              valueJson: WorkflowStore.jsonText(
                encodeStageReviewChainStop({
                  runId,
                  rootReviewId: rootId,
                  stoppedAt: now,
                  reasonCode,
                  reason,
                }),
              ),
            });
          }
        }
      }

      yield* store.recordDiscussionBatch(
        runId,
        batchSteps,
        kvSets.length > 0 ? { sets: kvSets } : undefined,
      );
      for (const item of active) {
        yield* cleanupStageReviewResourcesIfEnded(runId, {
          ...item,
          status: "cancelled",
          ...(options?.reasonCode === undefined ? {} : { reasonCode: options.reasonCode }),
          ...(options?.reason === undefined ? {} : { reason: options.reason }),
          updatedAt: now,
        });
        yield* interruptStageReviewWatchers(runId, item.reviewId);
      }
      for (const { intent } of pendingIntents) {
        yield* interruptStageReviewWatchers(runId, intent.parentReviewId);
      }
    },
  );
  const latestDiscussionMessageDefaults = (
    discussion: DiscussionInput,
    steps: ReadonlyArray<WorkflowStore.StepRow>,
    participants: ReadonlyArray<DiscussionParticipant>,
  ): {
    readonly models: ReadonlyArray<DiscussionMessage["models"][number]>;
    readonly runtimeMode: RuntimeMode;
  } => {
    let latestMessageStep: { readonly name: string; readonly value: DiscussionMessage } | undefined;
    let latestRuntimeMode: RuntimeMode | undefined = discussion.chat?.runtimeMode;
    let latestTurn = -1;
    const modelSteps: Array<{
      readonly name: string;
      readonly status: string;
      readonly result: unknown;
    }> = [];
    for (const step of steps) {
      if (step.status !== "completed" || !step.result_json) continue;
      if (step.name.startsWith("member-model-")) {
        modelSteps.push({
          name: step.name,
          status: step.status,
          result: WorkflowStore.jsonValue(step.result_json),
        });
        continue;
      }
      const match = /^message-(\d+)$/.exec(step.name);
      if (!match) continue;
      const turn = Number(match[1]);
      if (turn <= latestTurn) continue;
      const decoded = decodeDiscussionMessage(step.result_json);
      if (Option.isSome(decoded)) {
        latestTurn = turn;
        latestMessageStep = { name: step.name, value: decoded.value };
        latestRuntimeMode = decoded.value.runtimeMode;
      }
    }
    if (latestMessageStep !== undefined) {
      modelSteps.push({
        name: latestMessageStep.name,
        status: "completed",
        result: latestMessageStep.value,
      });
    }
    const { models } = resolveDiscussionMemberModels(participants, modelSteps);
    return { models, runtimeMode: latestRuntimeMode ?? "approval-required" };
  };
  const executeAutopilotFinalAuditIntent = Effect.fn(
    "WorkflowEngine.executeAutopilotFinalAuditIntent",
  )(function* (
    runId: string,
    autopilotId: string,
  ): Effect.fn.Return<{
    readonly state: "done" | "pending";
    readonly watchChild?: { readonly runId: string; readonly reviewId: string };
  }> {
    const intentKey = autopilotIntentKey(runId, autopilotId);
    const initialIntent = yield* readAutopilotPendingIntent(runId, autopilotId);
    if (initialIntent === undefined || initialIntent.kind !== "final_audit") {
      return { state: "done" as const };
    }
    if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
      yield* keyValues
        .delete(intentKey)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
      return { state: "done" as const };
    }
    const auth = yield* readAutopilotAuth(runId, autopilotId);
    if (auth === undefined) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: "Autopilot paused: initiating session authorization is missing.",
        }),
      );
      return { state: "done" as const };
    }
    const authCheck = yield* verifyAutopilotAuthorization(auth);
    if (authCheck.ok === "retryable_error") return { state: "pending" as const };
    if (authCheck.ok === false) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: `Autopilot paused: ${authCheck.reason}`,
        }),
      );
      return { state: "done" as const };
    }

    const precheck = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const row = yield* store.run(runId);
        if (
          row === undefined ||
          row.ended_at !== null ||
          row.status === "paused" ||
          isDiscussionArchived(toRun(row)) ||
          row.input_json === null
        ) {
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: "Autopilot paused: discussion is no longer active.",
          });
          return null;
        }
        const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
        if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const steps = yield* store.steps(runId);
        const autopilot = autopilotOf(steps);
        if (
          autopilot === null ||
          autopilot.autopilotId !== autopilotId ||
          autopilot.status !== "running"
        ) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const allReviews = stageReviewsOf(steps);
        const parent = allReviews.find((item) => item.reviewId === initialIntent.parentReviewId);
        if (
          parent === undefined ||
          parent.report === undefined ||
          (parent.status !== "reviewing" &&
            parent.status !== "awaiting_confirmation" &&
            parent.status !== "failed" &&
            parent.status !== "cancelled")
        ) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const consumedSource = findConsumedStageReviewTurn(steps, parent.reviewId);
        const verifiedConsumed =
          consumedSource !== null &&
          consumedSource.message.visibility === "public" &&
          consumedSource.message.reviewTarget?.stageReviewId === parent.reviewId &&
          consumedSource.message.reviewTarget.threadId === parent.threadId
            ? consumedSource
            : null;
        const consumedImageAttachments =
          verifiedConsumed?.message.materials?.attachments.filter(
            (attachment) => attachment.type === "image",
          ) ?? [];
        const nameById = new Map(
          consumedImageAttachments.map((attachment) => [attachment.id, attachment.name] as const),
        );
        const preparedImages =
          parent.preparedAttachments?.filter((attachment) => attachment.type === "image") ?? [];
        const rawIds =
          parent.screenshotAttachmentIds && parent.screenshotAttachmentIds.length > 0
            ? parent.screenshotAttachmentIds
            : consumedImageAttachments.map((attachment) => attachment.id);
        const retainedScreenshots = rawIds.map((id, index) => {
          const name =
            nameById.get(id) ??
            preparedImages.find((attachment) => attachment.id === id)?.name ??
            (preparedImages.length === rawIds.length ? preparedImages[index]?.name : undefined);
          return name === undefined ? { id } : { id, name };
        });
        return {
          discussion: discussion.value,
          autopilot,
          parent,
          retainedScreenshots,
        };
      }),
    );
    if (precheck === null) return { state: "done" as const };

    const keyHash = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(
        `${runId}\0final-audit\0${autopilotId}\0${initialIntent.idempotencyKey}`,
      ),
    );
    const finalAuditReviewId = `stage-review:final-audit:${keyHash.slice(0, 24)}`;

    // Prefer deliveryCompareBase (split from feature start commit), falling back cleanly to initialBaseRef for legacy records.
    const resolvedCompareBase =
      (isGitCommitOid(precheck.autopilot.deliveryCompareBase)
        ? precheck.autopilot.deliveryCompareBase.trim()
        : null) ??
      (isGitCommitOid(auth.deliveryCompareBase) ? auth.deliveryCompareBase.trim() : null) ??
      (isGitCommitOid(precheck.autopilot.initialBaseRef)
        ? precheck.autopilot.initialBaseRef.trim()
        : null) ??
      (isGitCommitOid(auth.initialBaseRef) ? auth.initialBaseRef.trim() : null) ??
      null;
    if (resolvedCompareBase === null) {
      yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const parent = stageReviewsOf(steps).find(
            (item) => item.reviewId === precheck.parent.reviewId,
          );
          if (parent !== undefined && parent.status === "reviewing") {
            yield* recordStageReviewLocked(runId, {
              ...parent,
              status: "awaiting_confirmation",
              ...(initialIntent.verdict === undefined ? {} : { verdict: initialIntent.verdict }),
              updatedAt: yield* nowIsoTimestamp,
            });
          }
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused before final audit: initial Git baseline commit could not be resolved.",
            pausedAtReviewId: precheck.parent.reviewId,
          });
        }),
      );
      return { state: "done" as const };
    }

    const verified = yield* verifyReusableStageReviewSnapshot({
      discussionProject: precheck.discussion.project,
      threadId: precheck.parent.threadId,
      implementationRunId: precheck.parent.implementationRunId,
      settledRunId: precheck.parent.settledRunId,
      snapshotOid: precheck.parent.snapshotOid,
      snapshotRef: precheck.parent.snapshotRef,
      preparedBranch: precheck.parent.preparedBranch,
      preparedDirty: precheck.parent.preparedDirty,
    }).pipe(provideDiscussionImplServices);
    if (!verified.ok) {
      yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const parent = stageReviewsOf(steps).find(
            (item) => item.reviewId === precheck.parent.reviewId,
          );
          if (parent !== undefined && parent.status === "reviewing") {
            yield* recordStageReviewLocked(runId, {
              ...parent,
              status: "awaiting_confirmation",
              ...(initialIntent.verdict === undefined ? {} : { verdict: initialIntent.verdict }),
              autoStopReason: "implementation_changed",
              updatedAt: yield* nowIsoTimestamp,
            });
          }
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: `Autopilot paused before final audit: ${verified.reason}`,
            pausedAtReviewId: precheck.parent.reviewId,
          });
        }),
      );
      return { state: "done" as const };
    }

    const clonedAttachments = yield* cloneRetainedStageReviewScreenshots(
      precheck.retainedScreenshots,
    ).pipe(provideDiscussionImplServices);
    let ownershipTransferred = false;

    return yield* Effect.ensuring(
      discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const steps = yield* store.steps(runId);
          const autopilot = autopilotOf(steps);
          if (
            autopilot === null ||
            autopilot.autopilotId !== autopilotId ||
            autopilot.status !== "running"
          ) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const allReviews = stageReviewsOf(steps);
          const existingFinal = allReviews.find((item) => item.reviewId === finalAuditReviewId);
          if (existingFinal !== undefined) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return {
              state: "done" as const,
              ...(existingFinal.status === "armed" || existingFinal.status === "reviewing"
                ? { watchChild: { runId, reviewId: existingFinal.reviewId } }
                : {}),
            };
          }
          const parent = allReviews.find((item) => item.reviewId === precheck.parent.reviewId);
          if (
            parent === undefined ||
            parent.report === undefined ||
            (parent.status !== "reviewing" &&
              parent.status !== "awaiting_confirmation" &&
              parent.status !== "failed" &&
              parent.status !== "cancelled")
          ) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const now = yield* nowIsoTimestamp;
          const executionId = yield* store.discussionExecutionId(runId);
          const parentRootId = stageReviewRootId(parent);
          const sanitizedReport = sanitizeStageReportForPublicDisplay(parent.report);
          const targetTurn = nextDiscussionTurn(steps);
          const compareBase = isGitCommitOid(autopilot.deliveryCompareBase)
            ? autopilot.deliveryCompareBase.trim()
            : isGitCommitOid(auth.deliveryCompareBase)
              ? auth.deliveryCompareBase.trim()
              : isGitCommitOid(autopilot.initialBaseRef)
                ? autopilot.initialBaseRef.trim()
                : isGitCommitOid(auth.initialBaseRef)
                  ? auth.initialBaseRef.trim()
                  : resolvedCompareBase;
          const screenshotImport =
            parent.screenshotImport !== undefined
              ? {
                  submitted: parent.screenshotImport.submitted,
                  imported: clonedAttachments.length,
                }
              : clonedAttachments.length > 0
                ? { submitted: clonedAttachments.length, imported: clonedAttachments.length }
                : undefined;

          let nextStageSeq = nextDiscussionStageReviewSeq(steps);
          const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
          if (parent.status === "reviewing" || parent.status === "awaiting_confirmation") {
            batchSteps.push({
              name: discussionStageReviewStep(nextStageSeq++),
              change: encodeStageReviewRecord({
                ...parent,
                status: "completed",
                resolution: "continued",
                ...(initialIntent.verdict === undefined && parent.verdict === undefined
                  ? {}
                  : { verdict: parent.verdict ?? initialIntent.verdict }),
                continuedByIdempotencyKey: `internal:final-audit:${finalAuditReviewId}`,
                updatedAt: now,
              }),
            });
          }
          batchSteps.push(
            {
              name: discussionStageReviewStep(nextStageSeq++),
              change: encodeStageReviewRecord({
                reviewId: finalAuditReviewId,
                rootReviewId: parentRootId,
                parentReviewId: parent.reviewId,
                autopilotId,
                isFinalAudit: true,
                threadId: parent.threadId,
                ...(parent.implementationRunId === undefined
                  ? {}
                  : { implementationRunId: parent.implementationRunId }),
                ...(parent.settledRunId === undefined ? {} : { settledRunId: parent.settledRunId }),
                stage: "Final Audit",
                ...(parent.focus === undefined ? {} : { focus: parent.focus }),
                followUps: autopilot.implementer.followUps,
                maxAutoRevisions: 0,
                autoRevisionCount: parent.autoRevisionCount ?? 0,
                discussionExecutionId: executionId,
                preparedTurn: targetTurn,
                preparedBranch: verified.branch,
                preparedDirty: verified.dirty,
                preparedCompareBase: compareBase,
                ...(clonedAttachments.length > 0 ? { preparedAttachments: clonedAttachments } : {}),
                snapshotOid: verified.targetOid,
                snapshotRef: verified.snapshotRef,
                report: sanitizedReport,
                ...(screenshotImport ? { screenshotImport } : {}),
                ...(parent.skippedOutsideRootScreenshotCount !== undefined &&
                parent.skippedOutsideRootScreenshotCount > 0
                  ? {
                      skippedOutsideRootScreenshotCount: parent.skippedOutsideRootScreenshotCount,
                    }
                  : {}),
                stale: false,
                status: "armed",
                createdAt: now,
                updatedAt: now,
              }),
            },
            {
              name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
              change: encodeAutopilotRecord({
                ...autopilot,
                phase: "implementing",
                activeThreadId: parent.threadId,
                activeReviewId: finalAuditReviewId,
                updatedAt: now,
              }),
            },
          );

          yield* store.recordDiscussionBatch(runId, batchSteps, {
            deletes: [intentKey],
          });
          ownershipTransferred = true;
          return {
            state: "done" as const,
            watchChild: { runId, reviewId: finalAuditReviewId },
          };
        }),
      ),
      Effect.suspend(() =>
        ownershipTransferred || clonedAttachments.length === 0
          ? Effect.void
          : cleanupPendingStageReviewAttachments(clonedAttachments).pipe(
              provideDiscussionImplServices,
              Effect.ignore,
            ),
      ),
    );
  });
  const commitAutopilotFinalDeliveryOrRecover = Effect.fn(
    "WorkflowEngine.commitAutopilotFinalDeliveryOrRecover",
  )(function* (params: {
    readonly runId: string;
    readonly autopilotId: string;
    readonly reviewId: string;
    readonly expectedRunId?: RunId | undefined;
    readonly verdict?: DiscussionStageVerdict | undefined;
    readonly retainedAttachmentIds?: ReadonlyArray<string> | undefined;
    readonly deliverySummary: string;
    readonly discussionProject: string;
    readonly fromResume?: boolean | undefined;
    readonly confirmedPauseReasons?: ReadonlyArray<DiscussionStageReviewAutoStopReason> | undefined;
  }): Effect.fn.Return<{
    readonly state: "done" | "pending";
    readonly watchChild?: { readonly runId: string; readonly reviewId: string };
    readonly routeToAdvance?: boolean;
    readonly routeToRevise?: boolean;
  }> {
    const { runId, autopilotId, reviewId } = params;
    const precheck = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return null;
        const row = yield* store.run(runId);
        if (
          row === undefined ||
          row.ended_at !== null ||
          row.status === "paused" ||
          isDiscussionArchived(toRun(row)) ||
          row.input_json === null
        ) {
          return null;
        }
        const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
        if (Option.isNone(discussion) || discussion.value.mode !== "chat") return null;
        const steps = yield* store.steps(runId);
        const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
        const currentAp = autopilotOf(steps);
        if (
          current === undefined ||
          currentAp === null ||
          currentAp.autopilotId !== autopilotId ||
          currentAp.status !== "running"
        ) {
          return null;
        }
        const validStatus =
          params.fromResume === true
            ? current.status === "awaiting_confirmation" || current.status === "reviewing"
            : current.status === "reviewing";
        if (!validStatus) return null;
        const parentReview =
          current.parentReviewId === undefined
            ? undefined
            : stageReviewsOf(steps).find((item) => item.reviewId === current.parentReviewId);
        const parentWasFinalAuditSameSnapshot =
          parentReview?.isFinalAudit === true &&
          parentReview.snapshotOid != null &&
          parentReview.snapshotOid === current.snapshotOid;
        const publicProjection = projectPublicDiscussionTurns(discussion.value, steps);
        return {
          discussion: discussion.value,
          current,
          executionId: yield* store.discussionExecutionId(runId),
          parentWasFinalAuditSameSnapshot,
          latestPublicTurn: publicProjection.latestPublicTurn?.turn ?? null,
        };
      }),
    );
    if (precheck === null) return { state: "done" as const };

    const anchorRunId = precheck.current.implementationRunId ?? precheck.current.settledRunId;
    let hasLiveCohortWork = false;
    let preLockShellVersion: {
      readonly updatedAt: string;
      readonly latestRunId: RunId | null;
      readonly activeRunId: RunId | null;
      readonly itemCount: number;
      readonly pendingRequestId: string | null;
      readonly pendingBackgroundCount: number;
      readonly runningSubagentCount: number;
    } | null = null;
    if (anchorRunId !== undefined) {
      const cohortState = yield* inspectStageReviewCohortState({
        threadId: precheck.current.threadId,
        implementationRunId: anchorRunId,
        reviewId,
        skipCache: true,
      });
      if (!cohortState.ok) {
        if (cohortState.kind === "transient_error") return { state: "pending" as const };
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: "Autopilot paused before delivery: implementation thread is unavailable.",
            pausedAtReviewId: reviewId,
          }),
        );
        return { state: "done" as const };
      }
      hasLiveCohortWork = cohortState.hasLiveCohortWork;
      if (hasLiveCohortWork || cohortState.hasPendingUserRequest) {
        return { state: "pending" as const };
      }
      preLockShellVersion = {
        updatedAt: DateTime.formatIso(cohortState.thread.updatedAt),
        latestRunId: cohortState.thread.latestRunId,
        activeRunId: cohortState.thread.activeRunId,
        itemCount: cohortState.thread.itemCount,
        pendingRequestId: cohortState.thread.pendingRuntimeRequest?.id ?? null,
        pendingBackgroundCount: cohortState.thread.pendingBackgroundTasks?.length ?? 0,
        runningSubagentCount: cohortState.thread.runningSubagentCount ?? 0,
      };
    }

    let hasNewerImplementationRun = false;
    if (
      (precheck.current.settledRunId !== undefined ||
        precheck.current.implementationRunId !== undefined) &&
      Option.isSome(threadManagement)
    ) {
      const checked = yield* checkNewerImplementationRun(
        threadManagement.value,
        precheck.current.threadId,
        {
          implementationRunId: precheck.current.implementationRunId,
          settledRunId: precheck.current.settledRunId,
        },
      );
      if (checked === "transient_error") {
        return { state: "pending" as const };
      }
      if (checked === "thread_gone") {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: "Autopilot paused before delivery: implementation thread was deleted.",
            pausedAtReviewId: reviewId,
          }),
        );
        return { state: "done" as const };
      }
      hasNewerImplementationRun = checked === "newer";
    }

    const verifiedSnapshot = yield* verifyReusableStageReviewSnapshot({
      discussionProject: params.discussionProject,
      threadId: precheck.current.threadId,
      implementationRunId: precheck.current.implementationRunId,
      settledRunId: precheck.current.settledRunId,
      snapshotOid: precheck.current.snapshotOid,
      snapshotRef: precheck.current.snapshotRef,
      preparedBranch: precheck.current.preparedBranch,
      preparedDirty: precheck.current.preparedDirty,
    }).pipe(provideDiscussionImplServices);
    const actualSnapshotOid = verifiedSnapshot.ok ? verifiedSnapshot.targetOid : null;
    const snapshotStale = precheck.current.stale === true || !verifiedSnapshot.ok;

    const lockedOutcome = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
          return { outcome: "done" as const };
        }
        const row = yield* store.run(runId);
        if (
          row === undefined ||
          row.ended_at !== null ||
          row.status === "paused" ||
          isDiscussionArchived(toRun(row)) ||
          row.input_json === null
        ) {
          return { outcome: "done" as const };
        }
        const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
        if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
          return { outcome: "done" as const };
        }
        const steps = yield* store.steps(runId);
        const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
        const currentAp = autopilotOf(steps);
        if (
          current === undefined ||
          currentAp === null ||
          currentAp.autopilotId !== autopilotId ||
          currentAp.status !== "running"
        ) {
          return { outcome: "done" as const };
        }
        const validStatus =
          params.fromResume === true
            ? current.status === "awaiting_confirmation" || current.status === "reviewing"
            : current.status === "reviewing";
        if (!validStatus) return { outcome: "done" as const };

        const apAuth = yield* readAutopilotAuth(runId, autopilotId);
        // P1-2: Verify the final-audit summary was evaluated under the live pauseRule before delivering.
        const livePauseRule = currentAp.pauseRule ?? null;
        let liveReviewSummaryVerdict: DiscussionStageVerdict | undefined;
        if (current.reviewTurn !== undefined) {
          const sumStep = steps.find(
            (step) =>
              step.name === discussionSummaryStep(current.reviewTurn!) &&
              step.status === "completed" &&
              step.result_json !== null,
          );
          const decodedSum =
            sumStep?.result_json != null
              ? Option.getOrUndefined(
                  decodeRoundSummary(WorkflowStore.jsonValue(sumStep.result_json)),
                )
              : undefined;
          if (decodedSum?.stageVerdict !== undefined) {
            liveReviewSummaryVerdict = decodedSum.stageVerdict;
          }
          const userClearedConfirmedPause =
            params.fromResume === true &&
            livePauseRule === null &&
            params.confirmedPauseReasons?.includes("pause_rule_triggered") === true;
          const summaryStaleForRule =
            !userClearedConfirmedPause &&
            decodedSum !== undefined &&
            ((decodedSum.evaluatedPauseRule ?? null) !== livePauseRule ||
              (sumStep?.ended_at != null &&
                apAuth?.ruleUpdatedAt !== undefined &&
                sumStep.ended_at < apAuth.ruleUpdatedAt &&
                (livePauseRule !== null || decodedSum.stageVerdict?.pauseTriggered === true)));
          if (summaryStaleForRule) {
            return {
              outcome: "resummarize_stale_rule" as const,
              discussion: discussion.value,
              review: current,
              pauseRule: currentAp.pauseRule,
            };
          }
        }

        // P1-5: Backfill initialBaseRef and deliveryCompareBase ONLY from trustworthy pre-implementation auth baseline.
        const effectiveAp: DiscussionAutopilotRecord = {
          ...currentAp,
          ...(!isGitCommitOid(currentAp.initialBaseRef) && isGitCommitOid(apAuth?.initialBaseRef)
            ? { initialBaseRef: apAuth.initialBaseRef }
            : {}),
          ...(currentAp.startBranch === undefined && apAuth?.startBranch !== undefined
            ? { startBranch: apAuth.startBranch }
            : {}),
          ...(!isGitCommitOid(currentAp.deliveryCompareBase) &&
          isGitCommitOid(apAuth?.deliveryCompareBase)
            ? { deliveryCompareBase: apAuth.deliveryCompareBase }
            : {}),
          ...(currentAp.deliveryCompareRef === undefined && apAuth?.deliveryCompareRef !== undefined
            ? { deliveryCompareRef: apAuth.deliveryCompareRef }
            : {}),
        };

        const publicProjection = projectPublicDiscussionTurns(discussion.value, steps);
        const hasNewerPublicDiscussion =
          current.reviewTurn !== undefined
            ? publicProjection.hasNewerPublicTurnAfter(current.reviewTurn) ||
              (yield* hasPendingPublicMail(runId, discussion.value, steps))
            : false;
        const reviewSnapshot =
          current.reviewTurn === undefined
            ? null
            : resolveDiscussionReviewSnapshot(
                steps.map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                })),
                current.reviewTurn,
              );
        const expectedTargetOid = actualSnapshotOid ?? current.snapshotOid ?? null;
        const verifiedReviewEvidence =
          reviewSnapshot !== null &&
          reviewSnapshot.reviewed === true &&
          reviewSnapshot.threadId === current.threadId &&
          reviewSnapshot.targetOid !== null &&
          expectedTargetOid !== null &&
          reviewSnapshot.targetOid === expectedTargetOid &&
          reviewSnapshot.compareBase !== null;
        const actualCompareBase = verifiedReviewEvidence ? reviewSnapshot.compareBase : null;
        const parentAuth = yield* readStageReviewAutoAuth(runId, stageReviewRootId(current));
        const coverage = inspectReviewIndependentCoverage(steps, current, parentAuth);
        const effectiveVerdict = liveReviewSummaryVerdict ?? params.verdict ?? current.verdict;
        const acceptance = evaluateAutopilotFinalDeliveryAcceptance({
          autopilot: effectiveAp,
          review: {
            ...current,
            ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
            stale: current.stale === true || snapshotStale,
          },
          expectedReviewId: reviewId,
          ...(params.expectedRunId === undefined ? {} : { expectedRunId: params.expectedRunId }),
          actualCompareBase,
          actualSnapshotOid,
          singleSelfReview: coverage.singleSelfReview,
          validIndependentReviewCount: coverage.validIndependentReviewCount,
          hasNewerImplementationRun,
          hasNewerPublicDiscussion,
          hasLiveCohortWork,
          ...(params.confirmedPauseReasons === undefined
            ? {}
            : { confirmedPauseReasons: params.confirmedPauseReasons }),
        });

        const now = yield* nowIsoTimestamp;
        if (acceptance.accepted) {
          // P1-6: In-lock state-version verification immediately before writing status="delivered".
          const reviewMutated =
            current.status !== precheck.current.status ||
            current.updatedAt !== precheck.current.updatedAt ||
            current.stale === true;
          const publicMutated =
            (publicProjection.latestPublicTurn?.turn ?? null) !== precheck.latestPublicTurn ||
            hasNewerPublicDiscussion;
          if (reviewMutated || publicMutated) {
            return { outcome: "retry_pending" as const };
          }
          // Deliver under the implementation thread's command lock (taken after the discussion lock;
          // the orchestrator never takes the discussion lock), so no run start, wake, or message on
          // that thread commits between these checks and the delivered write.
          const verifyAndDeliver = Effect.gen(function* () {
            if (anchorRunId !== undefined) {
              const inLockCohort = yield* inspectStageReviewCohortState({
                threadId: current.threadId,
                implementationRunId: anchorRunId,
                reviewId,
                skipCache: true,
              });
              if (
                !inLockCohort.ok ||
                inLockCohort.hasLiveCohortWork ||
                inLockCohort.hasPendingUserRequest
              ) {
                return { outcome: "retry_pending" as const };
              }
              if (preLockShellVersion !== null) {
                const shellMutated =
                  DateTime.formatIso(inLockCohort.thread.updatedAt) !==
                    preLockShellVersion.updatedAt ||
                  inLockCohort.thread.latestRunId !== preLockShellVersion.latestRunId ||
                  inLockCohort.thread.activeRunId !== preLockShellVersion.activeRunId ||
                  inLockCohort.thread.itemCount !== preLockShellVersion.itemCount ||
                  (inLockCohort.thread.pendingRuntimeRequest?.id ?? null) !==
                    preLockShellVersion.pendingRequestId ||
                  (inLockCohort.thread.pendingBackgroundTasks?.length ?? 0) !==
                    preLockShellVersion.pendingBackgroundCount ||
                  (inLockCohort.thread.runningSubagentCount ?? 0) !==
                    preLockShellVersion.runningSubagentCount;
                if (shellMutated) {
                  return { outcome: "retry_pending" as const };
                }
              }
            }
            if (
              (current.settledRunId !== undefined || current.implementationRunId !== undefined) &&
              Option.isSome(threadManagement)
            ) {
              const inLockNewer = yield* checkNewerImplementationRun(
                threadManagement.value,
                current.threadId,
                {
                  implementationRunId: current.implementationRunId,
                  settledRunId: current.settledRunId,
                },
              );
              if (inLockNewer !== "none") {
                return { outcome: "retry_pending" as const };
              }
            }

            const inBarrierSnapshot = yield* verifyReusableStageReviewSnapshot({
              discussionProject: params.discussionProject,
              threadId: current.threadId,
              implementationRunId: current.implementationRunId,
              settledRunId: current.settledRunId,
              snapshotOid: current.snapshotOid,
              snapshotRef: current.snapshotRef,
              preparedBranch: current.preparedBranch,
              preparedDirty: current.preparedDirty,
            }).pipe(provideDiscussionImplServices);
            if (!inBarrierSnapshot.ok || inBarrierSnapshot.targetOid !== actualSnapshotOid) {
              return { outcome: "retry_pending" as const };
            }

            const {
              pauseReason: _r,
              pauseEvidence: _e,
              pauseTriggered: _t,
              ...baseAp
            } = effectiveAp;
            yield* store.recordDiscussionBatch(
              runId,
              [
                {
                  name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                  change: encodeStageReviewRecord({
                    ...current,
                    status: "completed",
                    resolution: "accepted",
                    ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
                    ...(current.screenshotAttachmentIds === undefined &&
                    params.retainedAttachmentIds !== undefined &&
                    params.retainedAttachmentIds.length > 0
                      ? { screenshotAttachmentIds: params.retainedAttachmentIds }
                      : {}),
                    updatedAt: now,
                  }),
                },
                {
                  name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
                  change: encodeAutopilotRecord({
                    ...baseAp,
                    status: "delivered",
                    deliverySummary: params.deliverySummary,
                    updatedAt: now,
                  }),
                },
              ],
              { deletes: [autopilotIntentKey(runId, autopilotId)] },
            );
            return { outcome: "delivered" as const };
          });
          const withImplThreadLock = Option.isSome(threadManagement)
            ? threadManagement.value.withThreadCommandLock
            : undefined;
          return yield* withImplThreadLock === undefined
            ? verifyAndDeliver
            : withImplThreadLock(current.threadId, verifyAndDeliver);
        }

        // P1-1: Confirmed final-audit `needs_human` with concrete blockers routes to implementer revise
        // first; without blockers it falls through to `canAutoReAudit` for a fresh final audit pass.
        if (
          acceptance.code === "confirmed_needs_human_recheck" &&
          params.fromResume === true &&
          effectiveVerdict !== undefined &&
          effectiveVerdict.blockers.length > 0
        ) {
          return { outcome: "revise" as const };
        }

        if (acceptance.code === "newer_public_discussion") {
          const { activeReviewId: _ar, ...baseAp } = currentAp;
          const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
          if (current.status === "reviewing") {
            batchSteps.push({
              name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
              change: encodeStageReviewRecord({
                ...current,
                status: "awaiting_confirmation",
                stale: current.stale === true || snapshotStale || hasNewerImplementationRun,
                ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
                autoStopReason: "discussion_changed",
                ...(current.screenshotAttachmentIds === undefined &&
                params.retainedAttachmentIds !== undefined &&
                params.retainedAttachmentIds.length > 0
                  ? { screenshotAttachmentIds: params.retainedAttachmentIds }
                  : {}),
                updatedAt: now,
              }),
            });
          }
          batchSteps.push({
            name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
            change: encodeAutopilotRecord({
              ...baseAp,
              phase: "discussing",
              updatedAt: now,
            }),
          });
          yield* store.recordDiscussionBatch(runId, batchSteps, {
            deletes: [autopilotIntentKey(runId, autopilotId)],
          });
          return { outcome: "done" as const };
        }

        if (acceptance.action === "advance") {
          if (params.fromResume === true) {
            return { outcome: "advance" as const };
          }
          if (current.status === "reviewing") {
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "awaiting_confirmation",
              ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
              updatedAt: now,
            });
          }
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: acceptance.reason,
            pausedAtReviewId: reviewId,
          });
          return { outcome: "done" as const };
        }

        const canAutoReAudit =
          acceptance.action === "re_audit" &&
          verifiedSnapshot.ok &&
          !hasNewerImplementationRun &&
          current.report !== undefined &&
          (params.fromResume === true ||
            (!precheck.parentWasFinalAuditSameSnapshot &&
              acceptance.code !== "single_self_review" &&
              acceptance.code !== "insufficient_independent_reviews"));
        if (canAutoReAudit) {
          const finalIntent: AutopilotPendingIntent = {
            runId,
            autopilotId,
            discussionExecutionId: current.discussionExecutionId ?? precheck.executionId,
            kind: "final_audit",
            idempotencyKey: `autopilot:${autopilotId}:final-audit:${acceptance.code}:${current.reviewId}`,
            sourceTurn: current.reviewTurn ?? 0,
            parentReviewId: current.reviewId,
            ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
            createdAt: now,
          };
          yield* store.recordDiscussionBatch(
            runId,
            current.status === "reviewing"
              ? [
                  {
                    name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                    change: encodeStageReviewRecord({
                      ...current,
                      status: "reviewing",
                      ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
                      stale: current.stale === true,
                      ...(current.screenshotAttachmentIds === undefined &&
                      params.retainedAttachmentIds !== undefined &&
                      params.retainedAttachmentIds.length > 0
                        ? { screenshotAttachmentIds: params.retainedAttachmentIds }
                        : {}),
                      updatedAt: now,
                    }),
                  },
                ]
              : [],
            {
              sets: [
                {
                  key: autopilotIntentKey(runId, autopilotId),
                  valueJson: WorkflowStore.jsonText(encodeAutopilotPendingIntent(finalIntent)),
                },
              ],
            },
          );
          return { outcome: "re_audit" as const };
        }

        const pauseStopReason: DiscussionStageReviewAutoStopReason | undefined =
          acceptance.code === "single_self_review"
            ? "single_self_review"
            : acceptance.code === "insufficient_independent_reviews"
              ? "incomplete_coverage"
              : acceptance.code === "stale_snapshot" ||
                  acceptance.code === "newer_implementation_run" ||
                  acceptance.code === "missing_snapshot"
                ? "implementation_changed"
                : current.autoStopReason;
        if (current.status === "reviewing") {
          yield* recordStageReviewLocked(runId, {
            ...current,
            status: "awaiting_confirmation",
            stale: current.stale === true || snapshotStale || hasNewerImplementationRun,
            ...(effectiveVerdict === undefined ? {} : { verdict: effectiveVerdict }),
            ...(pauseStopReason === undefined ? {} : { autoStopReason: pauseStopReason }),
            ...(current.screenshotAttachmentIds === undefined &&
            params.retainedAttachmentIds !== undefined &&
            params.retainedAttachmentIds.length > 0
              ? { screenshotAttachmentIds: params.retainedAttachmentIds }
              : {}),
            updatedAt: now,
          });
        }
        yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: acceptance.reason,
          pausedAtReviewId: reviewId,
        });
        return { outcome: "done" as const };
      }),
    );

    if (lockedOutcome.outcome === "delivered") {
      clearAutopilotPlanSummaryAttempts(runId, autopilotId);
      return { state: "done" as const };
    }
    if (lockedOutcome.outcome === "retry_pending") {
      return { state: "pending" as const };
    }
    if (lockedOutcome.outcome === "resummarize_stale_rule") {
      const refreshed = yield* refreshStageReviewSummaryVerdict(
        runId,
        lockedOutcome.discussion,
        lockedOutcome.review,
        lockedOutcome.pauseRule,
        { forceRerun: true },
      );
      // A transient or superseded refresh kept the old summary; retry instead of pausing.
      if (refreshed.kind === "retry") return { state: "pending" as const };
      const refreshedVerdict = refreshed.kind === "verdict" ? refreshed.verdict : undefined;
      if (refreshedVerdict === undefined) {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const latestSteps = yield* store.steps(runId);
            const curRev = stageReviewsOf(latestSteps).find((item) => item.reviewId === reviewId);
            const curAp = autopilotOf(latestSteps);
            if (
              curRev === undefined ||
              curAp === null ||
              curAp.autopilotId !== autopilotId ||
              curAp.status !== "running"
            ) {
              return;
            }
            const { verdict: _staleVerdict, ...baseRev } = curRev;
            yield* recordStageReviewLocked(runId, {
              ...baseRev,
              status: "awaiting_confirmation",
              autoStopReason: "verdict_unavailable",
              updatedAt: yield* nowIsoTimestamp,
            });
            yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason:
                "Autopilot paused: refreshed final-audit summary did not produce a valid stage verdict.",
              pausedAtReviewId: reviewId,
            });
          }),
        );
        return { state: "done" as const };
      }
      const hasPauseRule = Boolean(lockedOutcome.pauseRule?.trim());
      const shouldPauseOnFreshVerdict =
        refreshedVerdict.decision === "needs_human" ||
        (hasPauseRule && refreshedVerdict.pauseTriggered === true);
      yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const latestSteps = yield* store.steps(runId);
          const curRev = stageReviewsOf(latestSteps).find((item) => item.reviewId === reviewId);
          const curAp = autopilotOf(latestSteps);
          if (
            curRev === undefined ||
            curAp === null ||
            curAp.autopilotId !== autopilotId ||
            curAp.status !== "running"
          ) {
            return;
          }
          if (shouldPauseOnFreshVerdict) {
            const stopReason: DiscussionStageReviewAutoStopReason =
              hasPauseRule && refreshedVerdict.pauseTriggered === true
                ? "pause_rule_triggered"
                : "needs_human";
            yield* recordStageReviewLocked(runId, {
              ...curRev,
              status: "awaiting_confirmation",
              verdict: refreshedVerdict,
              autoStopReason: stopReason,
              updatedAt: yield* nowIsoTimestamp,
            });
            yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason:
                refreshedVerdict.reason ||
                (stopReason === "pause_rule_triggered"
                  ? "User pause rule was triggered during final audit."
                  : "Final audit requires human input before delivery."),
              pauseTriggered: stopReason === "pause_rule_triggered",
              pauseEvidence: refreshedVerdict.pauseEvidence,
              pausedAtReviewId: reviewId,
            });
          } else {
            const { autoStopReason: _clearedStop, ...baseRev } = curRev;
            yield* recordStageReviewLocked(runId, {
              ...baseRev,
              verdict: refreshedVerdict,
              updatedAt: yield* nowIsoTimestamp,
            });
          }
        }),
      );
      return { state: shouldPauseOnFreshVerdict ? ("done" as const) : ("pending" as const) };
    }
    if (lockedOutcome.outcome === "re_audit") {
      return yield* executeAutopilotFinalAuditIntent(runId, autopilotId);
    }
    if (lockedOutcome.outcome === "advance") {
      return { state: "done" as const, routeToAdvance: true };
    }
    if (lockedOutcome.outcome === "revise") {
      return { state: "done" as const, routeToRevise: true };
    }
    return { state: "done" as const };
  });
  const reconcileReviewingStageReview = Effect.fn("WorkflowEngine.reconcileReviewingStageReview")(
    function* (
      runId: string,
      reviewId: string,
    ): Effect.fn.Return<{
      readonly state: "pending" | "done";
      readonly watchChild?: { readonly runId: string; readonly reviewId: string };
    }> {
      const pendingAutoReviseKey = stageReviewAutoReviseKey(runId, reviewId);
      const existingAutoRevise = yield* keyValues
        .get(pendingAutoReviseKey)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      if (existingAutoRevise !== undefined) {
        return yield* executeStageReviewAutoReviseIntent(pendingAutoReviseKey);
      }

      const precheck = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const record = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
          if (!record || record.status !== "reviewing" || record.reviewTurn === undefined) {
            return null;
          }
          return record;
        }),
      );
      if (precheck === null) return { state: "done" as const };

      const rootId = stageReviewRootId(precheck);
      const chainStop = yield* readStageReviewChainStop(runId, rootId);
      if (chainStop !== undefined) {
        const cancelled = yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(runId);
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "reviewing") return true;
            if (current.reviewTurn !== undefined) {
              const stopResult = yield* Effect.result(
                stopOwnedStageReviewTurnLocked(runId, steps, reviewId, current.reviewTurn),
              );
              if (Result.isFailure(stopResult)) return false;
            }
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: chainStop.reasonCode,
              reason: chainStop.reason,
              updatedAt: yield* nowIsoTimestamp,
            });
            return true;
          }),
        );
        return { state: cancelled ? ("done" as const) : ("pending" as const) };
      }

      const threadAvailability = yield* inspectImplementationThreadAvailability(precheck.threadId);
      if (threadAvailability.state === "archived_or_deleted") {
        const cancelled = yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(runId);
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "reviewing") return true;
            if (current.reviewTurn !== undefined) {
              const stopResult = yield* Effect.result(
                stopOwnedStageReviewTurnLocked(runId, steps, reviewId, current.reviewTurn),
              );
              if (Result.isFailure(stopResult)) {
                // Keep watcher pending so it retries stopping the owned turn instead of marking
                // cancelled while member replies continue running.
                return false;
              }
            }
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: "thread_deleted_or_archived",
              reason: "Implementation thread was deleted or archived.",
              updatedAt: yield* nowIsoTimestamp,
            });
            return true;
          }),
        );
        return { state: cancelled ? ("done" as const) : ("pending" as const) };
      }

      const inspection = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const row = yield* store.run(runId);
          const steps = yield* store.steps(runId);
          const record = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
          if (!record || record.status !== "reviewing" || record.reviewTurn === undefined) {
            return { state: "done" as const };
          }
          const executionId = yield* store.discussionExecutionId(runId);
          if (
            row === undefined ||
            row.ended_at !== null ||
            (record.discussionExecutionId !== undefined &&
              executionId !== record.discussionExecutionId)
          ) {
            yield* recordStageReviewLocked(runId, {
              ...record,
              status: "cancelled",
              reasonCode: "discussion_ended",
              reason: "Discussion ended or reopened before stage review finished.",
              updatedAt: yield* nowIsoTimestamp,
            });
            return { state: "done" as const };
          }
          const reviewTurn = record.reviewTurn;
          const reviewMessageStep = steps.find(
            (step) =>
              step.name === discussionMessageStep(reviewTurn) &&
              step.status === "completed" &&
              step.result_json !== null,
          );
          if (reviewMessageStep !== undefined) {
            if (!turnBelongsToStageReview(steps, reviewTurn, reviewId)) {
              yield* recordStageReviewLocked(runId, {
                ...record,
                status: "cancelled",
                reasonCode: "queued_replaced",
                reason: "Queued stage review was replaced by another message.",
                updatedAt: yield* nowIsoTimestamp,
              });
              return { state: "done" as const };
            }
          }
          const nextMessageName = discussionMessageStep(reviewTurn + 1);
          const replyPrefix = `reply-${reviewTurn}-`;
          const ownedTurn = turnBelongsToStageReview(steps, reviewTurn, reviewId);
          const sealed =
            ownedTurn &&
            steps.some((step) => step.name === nextMessageName) &&
            !steps.some((step) => step.name.startsWith(replyPrefix) && step.status === "running") &&
            !steps.some(
              (step) =>
                step.name === discussionSummaryStep(reviewTurn) && step.status === "running",
            );
          if (!sealed) {
            // Check buffered mail and claimed signal receipt in ONE SQLite transaction so
            // deliverEarly cannot interleave and cause a false cancellation.
            const legacySignalId = `stage-review:${reviewId}`;
            const turnSignalId = stageReviewSignalId(reviewId, reviewTurn);
            const mailState = yield* store.mailOrSignalState(
              { runId, wait: discussionMessageStep(reviewTurn) },
              [turnSignalId, legacySignalId],
            );
            if (reviewMessageStep === undefined && mailState === "absent") {
              yield* recordStageReviewLocked(runId, {
                ...record,
                status: "cancelled",
                reasonCode: "queued_cancelled",
                reason: "Queued stage review was cancelled before starting.",
                updatedAt: yield* nowIsoTimestamp,
              });
              return { state: "done" as const };
            }
            return { state: "pending" as const };
          }
          if (yield* store.marked(runId, discussionStopKey(reviewTurn))) {
            yield* recordStageReviewLocked(runId, {
              ...record,
              status: "cancelled",
              reasonCode: "round_stopped",
              reason: "Stage review round was stopped.",
              updatedAt: yield* nowIsoTimestamp,
            });
            if (record.autopilotId !== undefined) {
              yield* pauseAutopilotIfActiveLocked(runId, record.autopilotId, {
                reason: "Stage review round was stopped.",
                pausedAtReviewId: record.reviewId,
              });
            }
            return { state: "done" as const };
          }
          const repliedMemberIndices = new Set<number>();
          for (const step of steps) {
            if (
              step.status !== "completed" ||
              step.result_json === null ||
              !step.name.startsWith(replyPrefix)
            ) {
              continue;
            }
            const text = WorkflowStore.jsonValue(step.result_json);
            if (!isDiscussionValidReplyText(text)) continue;
            const match = /^\d+-(\d+)$/.exec(step.name.slice(replyPrefix.length));
            if (match) repliedMemberIndices.add(Number(match[1]));
          }
          if (repliedMemberIndices.size === 0) {
            yield* recordStageReviewLocked(runId, {
              ...record,
              status: "failed",
              reasonCode: "no_valid_reply",
              reason: "No discussion member completed a valid review reply for this stage.",
              updatedAt: yield* nowIsoTimestamp,
            });
            if (record.autopilotId !== undefined) {
              yield* pauseAutopilotIfActiveLocked(runId, record.autopilotId, {
                reason: "No discussion member completed a valid review reply for this stage.",
                pausedAtReviewId: record.reviewId,
              });
            }
            return { state: "done" as const };
          }
          const decodedReviewMessage =
            reviewMessageStep?.result_json != null
              ? decodeDiscussionMessage(reviewMessageStep.result_json)
              : Option.none();
          const retainedAttachmentIds = Option.isSome(decodedReviewMessage)
            ? (decodedReviewMessage.value.materials?.attachments.map((item) => item.id) ?? [])
            : [];
          const summaryStep = steps.find(
            (step) =>
              step.name === discussionSummaryStep(reviewTurn) &&
              step.status === "completed" &&
              step.result_json !== null,
          );
          const decodedSummary =
            summaryStep?.result_json != null
              ? decodeRoundSummary(WorkflowStore.jsonValue(summaryStep.result_json))
              : Option.none();
          const summaryVerdict = Option.isSome(decodedSummary)
            ? decodedSummary.value.stageVerdict
            : undefined;
          const summaryMarkdown = Option.isSome(decodedSummary)
            ? decodedSummary.value.markdown?.trim() || decodedSummary.value.headline
            : undefined;
          const summaryEvaluatedPauseRule = Option.isSome(decodedSummary)
            ? decodedSummary.value.evaluatedPauseRule
            : undefined;
          const summaryStepPresent = Option.isSome(decodedSummary);
          const summaryEndedAt = summaryStep?.ended_at ?? null;
          const links = resolveDiscussionImplementations(
            steps
              .filter((step) => step.name.startsWith("impl-"))
              .map(({ name, status, result_json }) => ({
                name,
                status,
                result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
              })),
          );
          const link = links.findLast((item) => item.threadId === record.threadId);
          const autoAuth = yield* readStageReviewAutoAuth(runId, stageReviewRootId(record));
          const confirmedImplementerMember =
            autoAuth?.member ?? resolveConfirmedDiscussionImplementerMember(links, record.threadId);
          const singleSelfReview =
            repliedMemberIndices.size === 1 &&
            confirmedImplementerMember !== undefined &&
            repliedMemberIndices.has(confirmedImplementerMember);
          const validIndependentReviewCount = [...repliedMemberIndices].filter(
            (member) =>
              confirmedImplementerMember === undefined || member !== confirmedImplementerMember,
          ).length;
          const parentReview =
            record.parentReviewId === undefined
              ? undefined
              : stageReviewsOf(steps).find((item) => item.reviewId === record.parentReviewId);
          const previousBlockers = parentReview?.verdict?.blockers;
          const invitedMembers = Option.isSome(decodedReviewMessage)
            ? [...new Set(decodedReviewMessage.value.recipients)]
            : [];
          const incompleteCoverage =
            invitedMembers.length > 1 &&
            invitedMembers.some((member) => !repliedMemberIndices.has(member));
          const hasActivityAfterTurn = yield* store.hasDiscussionActivityAfterTurn(
            runId,
            reviewTurn,
          );
          const discussionUnavailable =
            isDiscussionArchived(toRun(row)) || row.status === "paused" || link === undefined;
          const discussionChanged = hasActivityAfterTurn || discussionUnavailable;
          const decodedDiscussionInput =
            row.input_json !== null
              ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
              : Option.none();
          const publicProjection = Option.isSome(decodedDiscussionInput)
            ? projectPublicDiscussionTurns(decodedDiscussionInput.value, steps)
            : null;
          const hasPublicActivityAfterTurn =
            Option.isSome(decodedDiscussionInput) && publicProjection !== null
              ? publicProjection.hasNewerPublicTurnAfter(reviewTurn) ||
                (yield* hasPendingPublicMail(runId, decodedDiscussionInput.value, steps))
              : hasActivityAfterTurn;
          const originalQuestion =
            record.autopilotId !== undefined
              ? (publicProjection?.initialPublicRequirement ?? "")
              : Option.isSome(decodedDiscussionInput)
                ? sanitizeConversationReferenceText(decodedDiscussionInput.value.question, {
                    materials: decodedDiscussionInput.value.chat?.materials,
                    safeLabels: collectSafeReferenceLabelsByTurn(steps).get(0),
                  })
                : "";
          const reviewSnapshot = resolveDiscussionReviewSnapshot(
            steps.map(({ name, status, result_json }) => ({
              name,
              status,
              result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
            })),
            reviewTurn,
          );
          const actualCompareBase =
            record.isFinalAudit === true
              ? reviewSnapshot !== null &&
                reviewSnapshot.reviewed === true &&
                reviewSnapshot.threadId === record.threadId &&
                reviewSnapshot.targetOid !== null &&
                record.snapshotOid != null &&
                reviewSnapshot.targetOid === record.snapshotOid &&
                reviewSnapshot.compareBase !== null
                ? reviewSnapshot.compareBase
                : null
              : Option.isSome(decodedReviewMessage)
                ? (decodedReviewMessage.value.reviewTarget?.frozenCompareBase ??
                  record.preparedCompareBase ??
                  null)
                : (record.preparedCompareBase ?? null);
          const discussionProject = Option.isSome(decodedDiscussionInput)
            ? decodedDiscussionInput.value.project
            : "";
          const parentWasFinalAuditSameSnapshot =
            parentReview?.isFinalAudit === true &&
            parentReview.snapshotOid != null &&
            parentReview.snapshotOid === record.snapshotOid;
          return {
            state: "ready" as const,
            record,
            executionId,
            retainedAttachmentIds,
            summaryVerdict,
            summaryMarkdown,
            summaryEvaluatedPauseRule,
            summaryStepPresent,
            summaryEndedAt,
            summaryKey: yield* computeSummaryStepKey(steps, reviewTurn),
            discussion: Option.getOrUndefined(decodedDiscussionInput),
            singleSelfReview,
            validIndependentReviewCount,
            previousBlockers,
            incompleteCoverage,
            hasActivityAfterTurn,
            hasPublicActivityAfterTurn,
            discussionUnavailable,
            discussionChanged,
            originalQuestion,
            actualCompareBase,
            discussionProject,
            parentWasFinalAuditSameSnapshot,
          };
        }),
      );
      if (inspection.state !== "ready") return { state: inspection.state };
      let stale = inspection.record.stale === true;
      if (
        !stale &&
        (inspection.record.settledRunId !== undefined ||
          inspection.record.implementationRunId !== undefined) &&
        Option.isSome(threadManagement)
      ) {
        const checked = yield* checkNewerImplementationRun(
          threadManagement.value,
          inspection.record.threadId,
          {
            implementationRunId: inspection.record.implementationRunId,
            settledRunId: inspection.record.settledRunId,
          },
        );
        if (checked === "transient_error") {
          return { state: "pending" as const };
        }
        if (checked === "thread_gone") {
          yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              if (!current || current.status !== "reviewing") return;
              yield* recordStageReviewLocked(runId, {
                ...current,
                status: "cancelled",
                reasonCode: "thread_deleted_or_archived",
                reason: "Implementation thread was deleted.",
                updatedAt: yield* nowIsoTimestamp,
              });
            }),
          );
          return { state: "done" as const };
        }
        stale = checked === "newer";
      }

      const isAutopilotReview = inspection.record.autopilotId !== undefined;
      if (isAutopilotReview) {
        const autopilotId = inspection.record.autopilotId!;
        const apStop = yield* readAutopilotStop(runId, autopilotId);
        if (apStop !== undefined) {
          yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              if (!current || current.status !== "reviewing") return;
              yield* recordStageReviewLocked(runId, {
                ...current,
                status: "cancelled",
                reasonCode: "cancelled_by_user",
                reason: apStop.reason,
                updatedAt: yield* nowIsoTimestamp,
              });
            }),
          );
          return { state: "done" as const };
        }
        const liveAutopilot = yield* discussionUpdates.withLock(
          runId,
          Effect.map(store.steps(runId), autopilotOf),
        );
        if (
          liveAutopilot === null ||
          liveAutopilot.autopilotId !== autopilotId ||
          !isDiscussionAutopilotActive(liveAutopilot)
        ) {
          yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              if (!current || current.status !== "reviewing") return;
              const now = yield* nowIsoTimestamp;
              const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
              const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
              const currentAp = autopilotOf(steps);
              const isPausedHere =
                currentAp !== null &&
                currentAp.autopilotId === autopilotId &&
                currentAp.status === "paused";
              let settledStopReason: DiscussionStageReviewAutoStopReason | undefined;
              if (isPausedHere) {
                const hasPauseRule = Boolean(currentAp.pauseRule?.trim());
                const ruleTriggered =
                  hasPauseRule &&
                  (inspection.summaryVerdict?.pauseTriggered === true ||
                    current.report?.pauseTriggered === true);
                const reportBlocked = current.report?.status === "blocked";
                const needsHuman = inspection.summaryVerdict?.decision === "needs_human";
                const verdictUnavailable = inspection.summaryVerdict === undefined;
                settledStopReason = ruleTriggered
                  ? "pause_rule_triggered"
                  : reportBlocked
                    ? "report_blocked"
                    : needsHuman
                      ? "needs_human"
                      : verdictUnavailable
                        ? "verdict_unavailable"
                        : inspection.singleSelfReview
                          ? "single_self_review"
                          : undefined;
                if (settledStopReason !== undefined) {
                  const surfacedReason = ruleTriggered
                    ? (inspection.summaryVerdict?.reason ??
                      "User pause rule was triggered during implementation.")
                    : reportBlocked
                      ? (inspection.summaryVerdict?.reason ??
                        current.report?.openQuestions?.[0] ??
                        "Implementer reported status blocked.")
                      : needsHuman
                        ? (inspection.summaryVerdict?.reason ??
                          "Stage review requires human input before continuing.")
                        : verdictUnavailable
                          ? "Stage review summary did not produce a valid verdict."
                          : "Stage review requires at least one independent reviewer.";
                  const surfacedEvidence = ruleTriggered
                    ? (inspection.summaryVerdict?.pauseEvidence ??
                      current.report?.openQuestions?.[0] ??
                      current.report?.deviations?.[0])
                    : hasPauseRule
                      ? inspection.summaryVerdict?.pauseEvidence
                      : undefined;
                  const {
                    pauseReason: _prevReason,
                    pauseEvidence: _prevEvidence,
                    pauseTriggered: _prevTriggered,
                    ...basePausedAp
                  } = currentAp;
                  batchSteps.push({
                    name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
                    change: encodeAutopilotRecord({
                      ...basePausedAp,
                      status: "paused",
                      pauseReason: surfacedReason.trim() || "Autopilot paused.",
                      pauseTriggered: ruleTriggered,
                      ...(surfacedEvidence?.trim()
                        ? { pauseEvidence: surfacedEvidence.trim() }
                        : {}),
                      updatedAt: now,
                    }),
                  });
                }
                const existingAuth = yield* readAutopilotAuth(runId, autopilotId);
                if (existingAuth !== undefined) {
                  const pausedSummaryKey: string | null | undefined =
                    inspection.summaryKey !== undefined
                      ? inspection.summaryKey
                      : current.reviewTurn !== undefined
                        ? null
                        : undefined;
                  const pausedPauseRule =
                    inspection.summaryEvaluatedPauseRule !== undefined
                      ? inspection.summaryEvaluatedPauseRule
                      : (currentAp.pauseRule ?? null);
                  const {
                    pausedAtTurn: _oldTurn,
                    pausedAtReviewId: _oldReviewId,
                    pausedPauseRule: _oldPausedRule,
                    pausedSummaryKey: _oldPausedSummary,
                    resumedFromTurn: _oldResumedTurn,
                    resumedFromReviewId: _oldResumedReview,
                    resumedSeq: _oldResumedSeq,
                    resumedPauseRule: _oldResumedRule,
                    resumedSummaryKey: _oldResumedSummary,
                    ...restAuth
                  } = existingAuth;
                  kvSets.push({
                    key: autopilotAuthKey(runId, autopilotId),
                    valueJson: WorkflowStore.jsonText(
                      encodeAutopilotAuth({
                        ...restAuth,
                        pausedAtReviewId: reviewId,
                        pausedPauseRule,
                        ...(pausedSummaryKey === undefined ? {} : { pausedSummaryKey }),
                        updatedAt: now,
                      }),
                    ),
                  });
                }
              }
              batchSteps.unshift({
                name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                change: encodeStageReviewRecord({
                  ...current,
                  status: "awaiting_confirmation",
                  stale: current.stale === true || stale,
                  ...(inspection.summaryVerdict === undefined
                    ? {}
                    : { verdict: inspection.summaryVerdict }),
                  ...(settledStopReason === undefined ? {} : { autoStopReason: settledStopReason }),
                  ...(current.screenshotAttachmentIds === undefined &&
                  inspection.retainedAttachmentIds.length > 0
                    ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                    : {}),
                  updatedAt: now,
                }),
              });
              yield* store.recordDiscussionBatch(
                runId,
                batchSteps,
                kvSets.length > 0 ? { sets: kvSets } : undefined,
              );
            }),
          );
          return { state: "done" as const };
        }
        // User intervened with a new PUBLIC discussion turn while autopilot was running -> absorb and re-align.
        if (inspection.hasPublicActivityAfterTurn && !inspection.discussionUnavailable) {
          yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              const currentAp = autopilotOf(steps);
              const now = yield* nowIsoTimestamp;
              const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
              if (current !== undefined && current.status === "reviewing") {
                batchSteps.push({
                  name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                  change: encodeStageReviewRecord({
                    ...current,
                    status: "awaiting_confirmation",
                    stale: current.stale === true || stale,
                    ...(inspection.summaryVerdict === undefined
                      ? {}
                      : { verdict: inspection.summaryVerdict }),
                    autoStopReason: "discussion_changed",
                    ...(current.screenshotAttachmentIds === undefined &&
                    inspection.retainedAttachmentIds.length > 0
                      ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                      : {}),
                    updatedAt: now,
                  }),
                });
              }
              if (
                currentAp !== null &&
                currentAp.autopilotId === autopilotId &&
                currentAp.status === "running"
              ) {
                const { activeReviewId: _ar, ...baseAp } = currentAp;
                batchSteps.push({
                  name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
                  change: encodeAutopilotRecord({
                    ...baseAp,
                    phase: "discussing",
                    updatedAt: now,
                  }),
                });
              }
              if (batchSteps.length > 0) {
                yield* store.recordDiscussionBatch(runId, batchSteps);
              }
            }),
          );
          return { state: "done" as const };
        }
        const existingAutoAuthForVerdict = yield* readStageReviewAutoAuth(runId, rootId);
        const persistedDisabledStop =
          inspection.record.autoStopReason ?? existingAutoAuthForVerdict?.disabledAutoStopReason;
        // P1-2: If pauseRule changed mid-stage-review summary, re-run ONLY the summary/verdict
        // over existing completed reviewer replies under the live rule (preserving all replies!).
        const livePauseRule = liveAutopilot.pauseRule ?? null;
        const apAuthForRule = yield* readAutopilotAuth(runId, autopilotId);
        const effectiveLiveAutopilot: DiscussionAutopilotRecord = {
          ...liveAutopilot,
          ...(!isGitCommitOid(liveAutopilot.initialBaseRef) &&
          isGitCommitOid(apAuthForRule?.initialBaseRef)
            ? { initialBaseRef: apAuthForRule.initialBaseRef }
            : {}),
          ...(liveAutopilot.startBranch === undefined && apAuthForRule?.startBranch !== undefined
            ? { startBranch: apAuthForRule.startBranch }
            : {}),
          ...(!isGitCommitOid(liveAutopilot.deliveryCompareBase) &&
          isGitCommitOid(apAuthForRule?.deliveryCompareBase)
            ? { deliveryCompareBase: apAuthForRule.deliveryCompareBase }
            : {}),
          ...(liveAutopilot.deliveryCompareRef === undefined &&
          apAuthForRule?.deliveryCompareRef !== undefined
            ? { deliveryCompareRef: apAuthForRule.deliveryCompareRef }
            : {}),
        };
        const reviewSummaryRuleStale =
          inspection.summaryStepPresent &&
          inspection.discussion !== undefined &&
          ((inspection.summaryEvaluatedPauseRule ?? null) !== livePauseRule ||
            (inspection.summaryEndedAt != null &&
              apAuthForRule?.ruleUpdatedAt !== undefined &&
              inspection.summaryEndedAt < apAuthForRule.ruleUpdatedAt &&
              (livePauseRule !== null || inspection.summaryVerdict?.pauseTriggered === true)));
        if (reviewSummaryRuleStale) {
          yield* recoverStageReviewSummaryVerdict(
            runId,
            inspection.discussion!,
            inspection.record,
            liveAutopilot.pauseRule,
            { forceRerun: true },
          );
          return { state: "pending" as const };
        }
        const apVerdict = inspection.summaryVerdict;
        const isFinalAudit = inspection.record.isFinalAudit === true;
        const apEvaluation = evaluateStageReviewVerdict({
          report: inspection.record.report,
          verdict: apVerdict,
          singleSelfReview: inspection.singleSelfReview,
          incompleteCoverage: inspection.incompleteCoverage,
          autoRevisionCount: inspection.record.autoRevisionCount ?? 0,
          maxAutoRevisions: MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
          stale: inspection.record.stale === true || stale,
          autopilotMode: true,
          isFinalAudit,
          validIndependentReviewCount: inspection.validIndependentReviewCount,
          hasPauseRule: Boolean(liveAutopilot.pauseRule?.trim()),
        });
        const decision =
          persistedDisabledStop !== undefined
            ? ({
                _tag: "pause" as const,
                reason:
                  persistedDisabledStop === "authorization_changed"
                    ? "Autopilot paused: initiating session or execution authorization changed."
                    : "Autopilot paused: implementation workspace or model changed.",
                pauseTriggered: false,
              } as const)
            : inspection.discussionUnavailable
              ? ({
                  _tag: "pause" as const,
                  reason: "Autopilot paused: discussion was archived, paused, or unlinked.",
                  pauseTriggered: false,
                } as const)
              : decideAutopilot(effectiveLiveAutopilot, {
                  phase: "implementing",
                  reviewId: inspection.record.reviewId,
                  ...(inspection.record.autopilotId === undefined
                    ? {}
                    : { reviewAutopilotId: inspection.record.autopilotId }),
                  reviewTurn: inspection.record.reviewTurn,
                  ...(inspection.record.implementationRunId === undefined
                    ? {}
                    : { implementationRunId: inspection.record.implementationRunId }),
                  ...(inspection.record.settledRunId === undefined
                    ? {}
                    : { settledRunId: inspection.record.settledRunId }),
                  snapshotOid: inspection.record.snapshotOid ?? null,
                  actualCompareBase: inspection.actualCompareBase,
                  report: inspection.record.report,
                  verdict: apVerdict,
                  summaryMarkdown: inspection.summaryMarkdown,
                  singleSelfReview: inspection.singleSelfReview,
                  validIndependentReviewCount: inspection.validIndependentReviewCount,
                  isFinalAudit,
                  previousBlockers: inspection.previousBlockers,
                  stale: inspection.record.stale === true || stale,
                  hasNewerImplementationRun: stale,
                  hasNewerPublicDiscussion: inspection.hasPublicActivityAfterTurn,
                  ...(apEvaluation.outcome === "await_human" &&
                  apEvaluation.autoStopReason !== undefined
                    ? { stopReason: apEvaluation.autoStopReason }
                    : {}),
                });

        if (decision._tag === "pause") {
          const stopReason: DiscussionStageReviewAutoStopReason | undefined =
            persistedDisabledStop ??
            (decision.pauseTriggered
              ? "pause_rule_triggered"
              : apEvaluation.outcome === "await_human"
                ? apEvaluation.autoStopReason
                : undefined);
          const committedPause = yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              if (current === undefined || current.status !== "reviewing") {
                return "done" as const;
              }
              const currentAp = autopilotOf(steps);
              const expectedSummaryKey: string | null = inspection.summaryKey ?? null;
              const currentSummaryKey =
                (yield* computeSummaryStepKey(steps, current.reviewTurn)) ?? null;
              if (
                currentAp === null ||
                currentAp.autopilotId !== autopilotId ||
                !isDiscussionAutopilotActive(currentAp) ||
                currentSummaryKey !== expectedSummaryKey ||
                currentAp.pauseAfterStagePass !== liveAutopilot.pauseAfterStagePass ||
                (currentAp.pauseRule ?? null) !== livePauseRule
              ) {
                return "recheck" as const;
              }
              yield* recordStageReviewLocked(runId, {
                ...current,
                status: "awaiting_confirmation",
                stale: current.stale === true || stale,
                ...(apVerdict === undefined ? {} : { verdict: apVerdict }),
                ...(stopReason === undefined ? {} : { autoStopReason: stopReason }),
                ...(current.screenshotAttachmentIds === undefined &&
                inspection.retainedAttachmentIds.length > 0
                  ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                  : {}),
                updatedAt: yield* nowIsoTimestamp,
              });
              yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason: decision.reason,
                pauseTriggered: decision.pauseTriggered,
                pauseEvidence: decision.pauseEvidence,
                pausedAtReviewId: reviewId,
                pausedPauseRule: livePauseRule,
                pausedSummaryKey: expectedSummaryKey,
              });
              return "done" as const;
            }),
          );
          return {
            state: committedPause === "recheck" ? ("pending" as const) : ("done" as const),
          };
        }

        if (decision._tag === "deliver") {
          const delivered = yield* commitAutopilotFinalDeliveryOrRecover({
            runId,
            autopilotId,
            reviewId,
            expectedRunId: inspection.record.settledRunId ?? inspection.record.implementationRunId,
            ...(apVerdict === undefined ? {} : { verdict: apVerdict }),
            retainedAttachmentIds: inspection.retainedAttachmentIds,
            deliverySummary: decision.summary,
            discussionProject: inspection.discussionProject,
          });
          return {
            state: delivered.state,
            ...(delivered.watchChild === undefined ? {} : { watchChild: delivered.watchChild }),
          };
        }

        if (decision._tag === "final_audit") {
          if (isFinalAudit && inspection.parentWasFinalAuditSameSnapshot) {
            const committedFinalAuditPause = yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                const steps = yield* store.steps(runId);
                const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
                if (current === undefined || current.status !== "reviewing") {
                  return "done" as const;
                }
                const currentAp = autopilotOf(steps);
                const expectedSummaryKey: string | null = inspection.summaryKey ?? null;
                const currentSummaryKey =
                  (yield* computeSummaryStepKey(steps, current.reviewTurn)) ?? null;
                if (
                  currentAp === null ||
                  currentAp.autopilotId !== autopilotId ||
                  !isDiscussionAutopilotActive(currentAp) ||
                  currentSummaryKey !== expectedSummaryKey ||
                  (currentAp.pauseRule ?? null) !== livePauseRule
                ) {
                  return "recheck" as const;
                }
                yield* recordStageReviewLocked(runId, {
                  ...current,
                  status: "awaiting_confirmation",
                  stale: current.stale === true || stale,
                  ...(apVerdict === undefined ? {} : { verdict: apVerdict }),
                  ...(current.screenshotAttachmentIds === undefined &&
                  inspection.retainedAttachmentIds.length > 0
                    ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                    : {}),
                  updatedAt: yield* nowIsoTimestamp,
                });
                yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                  reason: decision.reason,
                  pausedAtReviewId: reviewId,
                  pausedPauseRule: livePauseRule,
                  pausedSummaryKey: expectedSummaryKey,
                });
                return "done" as const;
              }),
            );
            return {
              state:
                committedFinalAuditPause === "recheck" ? ("pending" as const) : ("done" as const),
            };
          }
          const persistedFinalAudit = yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return false;
              const steps = yield* store.steps(runId);
              const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
              if (!current || current.status !== "reviewing") return false;
              const now = yield* nowIsoTimestamp;
              const finalIntent: AutopilotPendingIntent = {
                runId,
                autopilotId,
                discussionExecutionId: current.discussionExecutionId ?? inspection.executionId,
                kind: "final_audit",
                idempotencyKey: `autopilot:${autopilotId}:final-audit:${current.reviewId}`,
                sourceTurn: current.reviewTurn ?? 0,
                parentReviewId: current.reviewId,
                ...(apVerdict === undefined ? {} : { verdict: apVerdict }),
                createdAt: now,
              };
              yield* store.recordDiscussionBatch(
                runId,
                [
                  {
                    name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                    change: encodeStageReviewRecord({
                      ...current,
                      status: "reviewing",
                      ...(apVerdict === undefined ? {} : { verdict: apVerdict }),
                      stale: current.stale === true || stale,
                      ...(current.screenshotAttachmentIds === undefined &&
                      inspection.retainedAttachmentIds.length > 0
                        ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                        : {}),
                      updatedAt: now,
                    }),
                  },
                ],
                {
                  sets: [
                    {
                      key: autopilotIntentKey(runId, autopilotId),
                      valueJson: WorkflowStore.jsonText(encodeAutopilotPendingIntent(finalIntent)),
                    },
                  ],
                },
              );
              return true;
            }),
          );
          if (!persistedFinalAudit) return { state: "done" as const };
          return yield* executeAutopilotFinalAuditIntent(runId, autopilotId);
        }

        if (decision._tag !== "revise" && decision._tag !== "advance") {
          return { state: "done" as const };
        }
        const afterRunId = inspection.record.settledRunId ?? inspection.record.implementationRunId;
        if (afterRunId === undefined || apVerdict === undefined) {
          yield* discussionUpdates.withLock(
            runId,
            pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: "Autopilot paused: missing implementation anchor or verdict for follow-up.",
              pausedAtReviewId: reviewId,
            }),
          );
          return { state: "done" as const };
        }
        const executionId = inspection.record.discussionExecutionId ?? inspection.executionId;
        const isAdvance = decision._tag === "advance";
        const idempotencyKey = isAdvance
          ? `autopilot:${autopilotId}:advance:${inspection.record.reviewId}`
          : discussionStageReviewAutoReviseIdempotencyKey(executionId, inspection.record.reviewId);
        const keyHash = yield* digest.digestHex(
          Digest.sha256,
          new TextEncoder().encode(`${runId}\0auto-revise\0${idempotencyKey}`),
        );
        const derivedIds = discussionStageReviewAutoReviseDerivedIds(keyHash);
        const reviewTurn = inspection.record.reviewTurn!;
        const nextStageNumber = isAdvance
          ? liveAutopilot.stageCount + 1
          : Math.max(1, liveAutopilot.stageCount);
        const nextStageTitle = isAdvance
          ? decision.nextHint?.trim() || `Stage ${nextStageNumber}`
          : inspection.record.stage;
        const autoRevisionIndex = isAdvance ? 0 : (inspection.record.autoRevisionCount ?? 0) + 1;
        const targetRootReviewId = isAdvance ? derivedIds.stageReviewId : rootId;
        const promptText =
          decision._tag === "advance"
            ? formatAutopilotAdvancePrompt({
                runId,
                reviewTurn,
                stageNumber: nextStageNumber,
                completedStage: inspection.record.stage,
                originalQuestion: inspection.originalQuestion,
                reviewSummaryMarkdown: inspection.summaryMarkdown,
                nextStageHint: decision.nextHint,
                remainingStages: inspection.record.report?.remainingStages,
                pauseAfterStagePass: liveAutopilot.pauseAfterStagePass,
                pauseRule: liveAutopilot.pauseRule,
              })
            : formatAutopilotRevisePrompt({
                runId,
                reviewTurn,
                stage: inspection.record.stage,
                revisionIndex: liveAutopilot.revisionCount + 1,
                focus: inspection.record.focus,
                snapshotOid: inspection.record.snapshotOid,
                verdict: apVerdict,
                repeatedBlockerHint: decision.repeatedBlockerHint,
                pauseRule: liveAutopilot.pauseRule,
              });
        const intentKey = stageReviewAutoReviseKey(runId, inspection.record.reviewId);
        const persistedIntent = yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return false;
            const latestStop = yield* readStageReviewChainStop(runId, rootId);
            const steps = yield* store.steps(runId);
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "reviewing") return false;
            // The decision is only valid under the rule and summary it was made from.
            const currentAutopilot = autopilotOf(steps);
            if (
              currentAutopilot?.pauseAfterStagePass !== liveAutopilot.pauseAfterStagePass ||
              (currentAutopilot?.pauseRule ?? null) !== (liveAutopilot.pauseRule ?? null) ||
              (yield* computeSummaryStepKey(steps, reviewTurn)) !== inspection.summaryKey
            ) {
              return "stale" as const;
            }
            if (latestStop !== undefined) {
              yield* recordStageReviewLocked(runId, {
                ...current,
                status: "cancelled",
                reasonCode: latestStop.reasonCode,
                reason: latestStop.reason,
                updatedAt: yield* nowIsoTimestamp,
              });
              return false;
            }
            const parentAuth = yield* readStageReviewAutoAuth(runId, rootId);
            if (parentAuth === undefined) {
              yield* recordStageReviewLocked(runId, {
                ...current,
                status: "awaiting_confirmation",
                verdict: apVerdict,
                autoStopReason: "authorization_changed",
                updatedAt: yield* nowIsoTimestamp,
              });
              yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason: "Autopilot paused: missing implementation authorization baseline.",
                pausedAtReviewId: reviewId,
              });
              return false;
            }
            const now = yield* nowIsoTimestamp;
            const intent: StageReviewAutoReviseIntent = {
              runId,
              rootReviewId: targetRootReviewId,
              parentReviewId: current.reviewId,
              childReviewId: derivedIds.stageReviewId,
              autopilotId,
              actionKind: isAdvance ? "advance" : "revise",
              stageNumber: nextStageNumber,
              discussionExecutionId: executionId,
              threadId: current.threadId,
              afterRunId,
              ...(current.implementationRunId === undefined
                ? {}
                : { implementationRunId: current.implementationRunId }),
              reviewTurn,
              autoRevisionIndex,
              maxAutoRevisions: 0,
              stage: nextStageTitle,
              ...(current.focus === undefined ? {} : { focus: current.focus }),
              followUps: liveAutopilot.implementer.followUps,
              ...(current.snapshotOid === undefined ? {} : { snapshotOid: current.snapshotOid }),
              verdict: apVerdict,
              expectedPauseRule: liveAutopilot.pauseRule ?? null,
              expectedSummaryKey: inspection.summaryKey ?? null,
              idempotencyKey,
              commandId: derivedIds.commandId,
              messageId: derivedIds.messageId,
              promptText,
              createdAt: now,
            };
            const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [
              {
                key: intentKey,
                valueJson: WorkflowStore.jsonText(encodeStageReviewAutoReviseIntent(intent)),
              },
            ];
            if (isAdvance) {
              const {
                disabledAutoStopReason: _dr,
                disabledReason: _dm,
                ...cleanParentAuth
              } = parentAuth;
              kvSets.push({
                key: stageReviewAuthKey(runId, targetRootReviewId),
                valueJson: WorkflowStore.jsonText(
                  encodeStageReviewAutoAuth({
                    ...cleanParentAuth,
                    rootReviewId: targetRootReviewId,
                    autopilotId,
                    createdAt: now,
                  }),
                ),
              });
            }
            yield* store.recordDiscussionBatch(
              runId,
              [
                {
                  name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                  change: encodeStageReviewRecord({
                    ...current,
                    status: "reviewing",
                    verdict: apVerdict,
                    stale: current.stale === true || stale,
                    ...(current.screenshotAttachmentIds === undefined &&
                    inspection.retainedAttachmentIds.length > 0
                      ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                      : {}),
                    updatedAt: now,
                  }),
                },
              ],
              { sets: kvSets },
            );
            return true;
          }),
        );
        if (persistedIntent === "stale") return { state: "pending" as const };
        if (!persistedIntent) return { state: "done" as const };
        return yield* executeStageReviewAutoReviseIntent(intentKey);
      }

      const maxAutoRevisions = inspection.record.maxAutoRevisions ?? 0;
      if (maxAutoRevisions === 0) {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(runId);
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "reviewing") return;
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "awaiting_confirmation",
              stale: current.stale === true || stale,
              ...(current.screenshotAttachmentIds === undefined &&
              inspection.retainedAttachmentIds.length > 0
                ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                : {}),
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
        return { state: "done" as const };
      }

      const verdict = inspection.summaryVerdict;
      const evaluation = evaluateStageReviewVerdict({
        report: inspection.record.report,
        verdict,
        singleSelfReview: inspection.singleSelfReview,
        incompleteCoverage: inspection.incompleteCoverage,
        autoRevisionCount: inspection.record.autoRevisionCount ?? 0,
        maxAutoRevisions,
        stale: inspection.record.stale === true || stale,
      });

      const existingAutoAuthForVerdict = yield* readStageReviewAutoAuth(runId, rootId);
      const persistedDisabledStop =
        inspection.record.autoStopReason ?? existingAutoAuthForVerdict?.disabledAutoStopReason;
      const afterRunId = inspection.record.settledRunId ?? inspection.record.implementationRunId;
      const autoStopReason: DiscussionStageReviewAutoStopReason | undefined =
        persistedDisabledStop !== undefined
          ? persistedDisabledStop
          : evaluation.outcome === "await_human"
            ? evaluation.autoStopReason
            : inspection.discussionChanged
              ? "discussion_changed"
              : afterRunId === undefined
                ? "implementation_changed"
                : undefined;

      if (evaluation.outcome === "await_human" || autoStopReason !== undefined || !verdict) {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const steps = yield* store.steps(runId);
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "reviewing") return;
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "awaiting_confirmation",
              stale: current.stale === true || stale,
              ...(verdict === undefined ? {} : { verdict }),
              ...(autoStopReason === undefined ? {} : { autoStopReason }),
              ...(current.screenshotAttachmentIds === undefined &&
              inspection.retainedAttachmentIds.length > 0
                ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
                : {}),
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
        return { state: "done" as const };
      }

      const executionId = inspection.record.discussionExecutionId ?? inspection.executionId;
      const idempotencyKey = discussionStageReviewAutoReviseIdempotencyKey(
        executionId,
        inspection.record.reviewId,
      );
      const keyHash = yield* digest.digestHex(
        Digest.sha256,
        new TextEncoder().encode(`${runId}\0auto-revise\0${idempotencyKey}`),
      );
      const derivedIds = discussionStageReviewAutoReviseDerivedIds(keyHash);
      const autoRevisionIndex = (inspection.record.autoRevisionCount ?? 0) + 1;
      const reviewTurn = inspection.record.reviewTurn!;
      const promptText = formatStageReviewAutoRevisePrompt({
        runId,
        reviewTurn,
        stage: inspection.record.stage,
        focus: inspection.record.focus,
        autoRevisionIndex,
        maxAutoRevisions,
        snapshotOid: inspection.record.snapshotOid,
        verdict,
      });
      const intentKey = stageReviewAutoReviseKey(runId, inspection.record.reviewId);
      const persistedIntent = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const latestStop = yield* readStageReviewChainStop(runId, rootId);
          const steps = yield* store.steps(runId);
          const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
          if (!current || current.status !== "reviewing") return false;
          if (latestStop !== undefined) {
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: latestStop.reasonCode,
              reason: latestStop.reason,
              updatedAt: yield* nowIsoTimestamp,
            });
            return false;
          }
          const now = yield* nowIsoTimestamp;
          const intent: StageReviewAutoReviseIntent = {
            runId,
            rootReviewId: rootId,
            parentReviewId: current.reviewId,
            childReviewId: derivedIds.stageReviewId,
            discussionExecutionId: executionId,
            threadId: current.threadId,
            afterRunId: afterRunId!,
            ...(current.implementationRunId === undefined
              ? {}
              : { implementationRunId: current.implementationRunId }),
            reviewTurn,
            autoRevisionIndex,
            maxAutoRevisions: maxAutoRevisions as DiscussionStageReviewMaxAutoRevisions,
            stage: current.stage,
            ...(current.focus === undefined ? {} : { focus: current.focus }),
            followUps: current.followUps,
            ...(current.autoSummarize === undefined
              ? {}
              : { autoSummarize: current.autoSummarize }),
            ...(current.snapshotOid === undefined ? {} : { snapshotOid: current.snapshotOid }),
            verdict,
            idempotencyKey,
            commandId: derivedIds.commandId,
            messageId: derivedIds.messageId,
            promptText,
            createdAt: now,
          };
          yield* recordStageReviewLocked(runId, {
            ...current,
            status: "reviewing",
            verdict,
            stale: current.stale === true || stale,
            ...(current.screenshotAttachmentIds === undefined &&
            inspection.retainedAttachmentIds.length > 0
              ? { screenshotAttachmentIds: inspection.retainedAttachmentIds }
              : {}),
            updatedAt: now,
          });
          yield* keyValues
            .set(intentKey, WorkflowStore.jsonText(encodeStageReviewAutoReviseIntent(intent)))
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          return true;
        }),
      );
      if (!persistedIntent) return { state: "done" as const };
      return yield* executeStageReviewAutoReviseIntent(intentKey);
    },
  );
  const stepsByPrefix = (runId: string, prefix: string) =>
    store.stepsByPrefix ? store.stepsByPrefix(runId, prefix) : store.steps(runId);

  const reconcileAwaitingStageReview = Effect.fn("WorkflowEngine.reconcileAwaitingStageReview")(
    function* (
      runId: string,
      reviewId: string,
      initialRecord?: DiscussionStageReviewRecord,
    ): Effect.fn.Return<void> {
      const record =
        initialRecord !== undefined
          ? initialRecord.status === "awaiting_confirmation"
            ? initialRecord
            : null
          : yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                const row = yield* store.run(runId);
                if (row === undefined || row.ended_at !== null) return null;
                const steps = yield* stepsByPrefix(runId, "stage-review-");
                const found = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
                if (!found || found.status !== "awaiting_confirmation") return null;
                return found;
              }),
            );
      if (record === null) return;
      const chainStop = yield* readStageReviewChainStop(runId, stageReviewRootId(record));
      if (chainStop !== undefined) {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const row = yield* store.run(runId);
            if (row === undefined || row.ended_at !== null) return;
            const steps = yield* stepsByPrefix(runId, "stage-review-");
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "awaiting_confirmation") return;
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: chainStop.reasonCode,
              reason: chainStop.reason,
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
        return;
      }
      const availability = yield* inspectImplementationThreadAvailability(record.threadId);
      if (availability.state === "archived_or_deleted") {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const row = yield* store.run(runId);
            if (row === undefined || row.ended_at !== null) return;
            const steps = yield* stepsByPrefix(runId, "stage-review-");
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "awaiting_confirmation") return;
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: "thread_deleted_or_archived",
              reason: "Implementation thread was deleted or archived.",
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
        return;
      }
      if (
        record.stale === true ||
        Option.isNone(threadManagement) ||
        (record.implementationRunId === undefined && record.settledRunId === undefined)
      ) {
        return;
      }
      const checked = yield* checkNewerImplementationRun(threadManagement.value, record.threadId, {
        implementationRunId: record.implementationRunId,
        settledRunId: record.settledRunId,
      });
      if (checked === "thread_gone") {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const row = yield* store.run(runId);
            if (row === undefined || row.ended_at !== null) return;
            const steps = yield* stepsByPrefix(runId, "stage-review-");
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "awaiting_confirmation") return;
            yield* recordStageReviewLocked(runId, {
              ...current,
              status: "cancelled",
              reasonCode: "thread_deleted_or_archived",
              reason: "Implementation thread was deleted.",
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
        return;
      }
      if (checked === "newer") {
        yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const row = yield* store.run(runId);
            if (row === undefined || row.ended_at !== null) return;
            const steps = yield* stepsByPrefix(runId, "stage-review-");
            const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
            if (!current || current.status !== "awaiting_confirmation" || current.stale === true) {
              return;
            }
            yield* recordStageReviewLocked(runId, {
              ...current,
              stale: true,
              updatedAt: yield* nowIsoTimestamp,
            });
          }),
        );
      }
    },
  );
  const watchStageReview = Effect.fn("WorkflowEngine.watchStageReview")(function* (
    runId: string,
    reviewId: string,
  ): Effect.fn.Return<void> {
    const key = stageReviewWatcherKey(runId, reviewId);
    if (stageReviewWatchers.has(key)) return;

    const failArmed = (
      reason: string,
      status: "failed" | "cancelled" = "failed",
      reasonCode?: DiscussionStageReviewReasonCode,
      settledRunId?: RunId,
    ) =>
      discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
          if (!current || current.status !== "armed") return;
          yield* recordStageReviewLocked(runId, {
            ...current,
            ...(settledRunId === undefined ? {} : { settledRunId }),
            status,
            ...(reasonCode === undefined ? {} : { reasonCode }),
            reason,
            updatedAt: yield* nowIsoTimestamp,
          });
          if (current.autopilotId !== undefined) {
            yield* pauseAutopilotIfActiveLocked(runId, current.autopilotId, {
              reason,
              pausedAtReviewId: reviewId,
            });
          }
        }),
      );

    const readArmedContext = Effect.gen(function* () {
      const row = yield* store.run(runId);
      if (row === undefined || row.ended_at !== null) return null;
      if (isDiscussionArchived(toRun(row))) return { archived: true as const };
      const steps = yield* store.steps(runId);
      const record = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
      if (!record || record.status !== "armed") return null;
      const executionId = yield* store.discussionExecutionId(runId);
      if (
        record.discussionExecutionId !== undefined &&
        executionId !== record.discussionExecutionId
      ) {
        return { staleExecution: true as const };
      }
      const linked = resolveDiscussionImplementations(
        steps
          .filter((step) => step.name.startsWith("impl-"))
          .map(({ name, status, result_json }) => ({
            name,
            status,
            result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          })),
      );
      const link = linked.findLast((item) => item.threadId === record.threadId);
      if (link === undefined) return { unlinked: true as const };
      const discussion =
        row.input_json !== null
          ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
          : Option.none();
      if (Option.isNone(discussion) || discussion.value.mode !== "chat") return null;
      return {
        row,
        steps,
        record,
        link,
        discussion: discussion.value,
      };
    });

    const supervise = Effect.gen(function* () {
      // Phase 1: armed -> wait for bound implementation run + delegated work, freeze snapshot, dispatch review turn.
      while (true) {
        const ctx = yield* readArmedContext;
        if (ctx === null) break;
        if ("archived" in ctx) {
          yield* failArmed("Discussion was archived.", "cancelled", "discussion_archived");
          return;
        }
        if ("staleExecution" in ctx) {
          yield* failArmed("Discussion was reopened.", "cancelled", "discussion_reopened");
          return;
        }
        if ("unlinked" in ctx) {
          yield* failArmed("Implementation thread was unlinked.", "cancelled", "thread_unlinked");
          return;
        }
        const { record } = ctx;
        const rootId = stageReviewRootId(record);
        const isAutopilotReview = record.autopilotId !== undefined;
        const hasAutoAuth = (record.maxAutoRevisions ?? 0) > 0 || isAutopilotReview;
        if (record.autopilotId !== undefined) {
          const apStop = yield* readAutopilotStop(runId, record.autopilotId);
          if (apStop !== undefined) {
            yield* failArmed(apStop.reason, "cancelled", "cancelled_by_user");
            return;
          }
        }
        const chainStop = yield* readStageReviewChainStop(runId, rootId);
        if (chainStop !== undefined) {
          yield* failArmed(chainStop.reason, "cancelled", chainStop.reasonCode);
          return;
        }
        const implementationRunId = record.implementationRunId;
        const isPrePreparedRecovery =
          record.preparedTurn !== undefined && record.report !== undefined;
        if (
          !isPrePreparedRecovery &&
          (implementationRunId === undefined || Option.isNone(threadManagement))
        ) {
          yield* failArmed(
            "Implementation run could not be tracked.",
            "failed",
            "implementation_failed",
          );
          return;
        }

        let activeAttachments: ReadonlyArray<ChatAttachment> = [];
        let activeSnapshotRef: string | null = null;
        let activeImplCwd: string | null = null;
        let activeDiscussionProject: string = ctx.discussion.project;
        let keepPersistedForRestart = false;
        let handoffPublished = false;
        let dispatched = false;

        yield* Effect.gen(function* () {
          // Crash recovery: if a frozen snapshot was already persisted before delivery, never re-freeze live disk.
          let preparedPayload: {
            readonly settledRunId?: RunId | undefined;
            readonly targetOid: string | null;
            readonly snapshotRef: string | null;
            readonly compareBase?: string | null | undefined;
            readonly branch: string | null;
            readonly dirty: boolean;
            readonly alreadyStale: boolean;
            readonly disabledAutoStopReason?: DiscussionStageReviewAutoStopReason | undefined;
            readonly report: DiscussionStageReport;
            readonly attachments: ReadonlyArray<ChatAttachment>;
            readonly screenshotImport: DiscussionReviewTarget["screenshotImport"];
            readonly skippedOutsideRootScreenshotCount: number;
            readonly implCwd: string | null;
            readonly fromPersistedRecovery: boolean;
          };

          if (record.preparedTurn !== undefined && record.report !== undefined) {
            let recoveredDisabledStop = record.autoStopReason;
            let recoveredStale = record.stale === true;
            if (
              hasAutoAuth &&
              recoveredDisabledStop === undefined &&
              Option.isSome(threadManagement) &&
              (record.settledRunId ?? implementationRunId) !== undefined
            ) {
              const anchorRunId = (record.settledRunId ?? implementationRunId)!;
              const existingAutoAuth = yield* readStageReviewAutoAuth(runId, rootId);
              if (existingAutoAuth?.disabledAutoStopReason !== undefined) {
                recoveredDisabledStop = existingAutoAuth.disabledAutoStopReason;
                if (recoveredDisabledStop === "implementation_changed") recoveredStale = true;
              } else if (existingAutoAuth !== undefined) {
                const validated = yield* Effect.result(
                  validateDiscussionImplementationThread({
                    discussionProject: existingAutoAuth.project,
                    threadId: record.threadId,
                  }).pipe(provideDiscussionImplServices),
                );
                if (Result.isFailure(validated)) {
                  if (validated.failure.retryable === true) {
                    yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                    return;
                  }
                  yield* disableStageReviewAutoAuth(
                    runId,
                    rootId,
                    existingAutoAuth,
                    "implementation_changed",
                    validated.failure.reason,
                  );
                  recoveredDisabledStop = "implementation_changed";
                  recoveredStale = true;
                } else {
                  let anchorModelSelection: ModelSelection | undefined;
                  let anchorStartedRuntimeMode: RuntimeMode | undefined;
                  let anchorStartedInteractionMode: ProviderInteractionMode | undefined;
                  let anchorBoundWorktreePath: string | null | undefined;
                  let anchorBoundWorkspaceRoot: string | undefined;
                  const anchorRecords = yield* Effect.result(
                    threadManagement.value
                      .getThreadRecords(record.threadId, ["runs", "attempts"], {
                        runIds: [anchorRunId],
                      })
                      .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                  );
                  if (Result.isFailure(anchorRecords)) {
                    yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                    return;
                  }
                  const anchorRun = anchorRecords.success.runs.find(
                    (candidate) => candidate.id === anchorRunId,
                  );
                  if (anchorRun !== undefined) {
                    anchorModelSelection = anchorRun.modelSelection;
                    anchorBoundWorktreePath = anchorRun.boundWorktreePath;
                    anchorBoundWorkspaceRoot = anchorRun.boundWorkspaceRoot;
                    const anchorAttempt = (anchorRecords.success.attempts ?? []).find(
                      (candidate) =>
                        candidate.runId === anchorRun.id &&
                        (anchorRun.activeAttemptId !== null
                          ? candidate.id === anchorRun.activeAttemptId
                          : true),
                    );
                    if (anchorAttempt?.startedModes !== undefined) {
                      anchorStartedRuntimeMode = anchorAttempt.startedModes.runtimeMode;
                      anchorStartedInteractionMode = anchorAttempt.startedModes.interactionMode;
                    }
                  }
                  const recoveryAuth = yield* verifyAndPinStageReviewFreezeAuth({
                    runId,
                    rootReviewId: rootId,
                    frozenProjectId: validated.success.thread.projectId,
                    frozenWorktreePath: validated.success.thread.worktreePath,
                    anchorBoundWorktreePath,
                    frozenWorkspaceRoot: validated.success.project?.workspaceRoot ?? null,
                    anchorBoundWorkspaceRoot,
                    frozenModelSelection: validated.success.thread.modelSelection,
                    frozenRuntimeMode: validated.success.thread.runtimeMode,
                    frozenInteractionMode: validated.success.thread.interactionMode,
                    anchorModelSelection,
                    anchorStartedRuntimeMode,
                    anchorStartedInteractionMode,
                  });
                  if (recoveryAuth.ok === "retryable_error") {
                    yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                    return;
                  }
                  if (recoveryAuth.ok === false) {
                    recoveredDisabledStop = recoveryAuth.autoStopReason;
                    if (recoveryAuth.staleWorkspaceOrModel) recoveredStale = true;
                  }
                }
              }
            }
            keepPersistedForRestart = true;
            activeAttachments = record.preparedAttachments ?? [];
            activeSnapshotRef = record.snapshotRef ?? null;
            preparedPayload = {
              ...(record.settledRunId !== undefined || implementationRunId !== undefined
                ? { settledRunId: record.settledRunId ?? implementationRunId }
                : {}),
              targetOid: record.snapshotOid ?? null,
              snapshotRef: record.snapshotRef ?? null,
              ...(record.preparedCompareBase !== undefined
                ? { compareBase: record.preparedCompareBase }
                : {}),
              branch: record.preparedBranch ?? null,
              dirty: record.preparedDirty === true,
              alreadyStale: recoveredStale,
              ...(recoveredDisabledStop === undefined
                ? {}
                : { disabledAutoStopReason: recoveredDisabledStop }),
              report: sanitizeStageReportForPublicDisplay(record.report),
              attachments: record.preparedAttachments ?? [],
              screenshotImport: record.screenshotImport,
              skippedOutsideRootScreenshotCount: record.skippedOutsideRootScreenshotCount ?? 0,
              implCwd: null,
              fromPersistedRecovery: true,
            };
          } else {
            if (implementationRunId === undefined || Option.isNone(threadManagement)) {
              yield* failArmed(
                "Implementation run could not be tracked.",
                "failed",
                "implementation_failed",
              );
              return;
            }
            const availability = yield* inspectImplementationThreadAvailability(record.threadId);
            if (availability.state === "archived_or_deleted") {
              yield* failArmed(
                "Implementation thread was deleted or archived.",
                "cancelled",
                "thread_deleted_or_archived",
              );
              return;
            }
            if (availability.state === "transient_error") {
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }
            // Inspect cohort before waiting so an active subordinate collect_report run is
            // awaited directly instead of returning immediately on an earlier completed run.
            // Also reuses the shell-keyed cohort cache so unchanged wait slices skip redundant
            // getThreadRecords reads (including prepCheck once preparation is past).
            let preCohort = yield* inspectStageReviewCohortState({
              threadId: record.threadId,
              implementationRunId,
              reviewId,
            });
            if (!preCohort.ok) {
              if (preCohort.kind === "thread_gone") {
                yield* failArmed(
                  "Implementation thread was deleted or archived.",
                  "cancelled",
                  "thread_deleted_or_archived",
                );
                return;
              }
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }
            if (Option.isSome(threadLaunch)) {
              const prepRun = preCohort.cohortRuns.find(
                (candidate) =>
                  candidate.id === implementationRunId &&
                  candidate.status === "preparing" &&
                  candidate.workspacePreparation !== undefined,
              );
              if (prepRun !== undefined) {
                yield* threadLaunch.value
                  .prepareRun({
                    commandId: CommandId.make(`${reviewId}:prepare:${yield* random.uuidV4()}`),
                    threadId: record.threadId,
                    runId: prepRun.id,
                  })
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                const refreshed = yield* inspectStageReviewCohortState({
                  threadId: record.threadId,
                  implementationRunId,
                  reviewId,
                  skipCache: true,
                });
                if (!refreshed.ok) {
                  if (refreshed.kind === "thread_gone") {
                    yield* failArmed(
                      "Implementation thread was deleted or archived.",
                      "cancelled",
                      "thread_deleted_or_archived",
                    );
                    return;
                  }
                  yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                  return;
                }
                preCohort = refreshed;
              }
            }
            if (record.autopilotId !== undefined) {
              yield* discussionUpdates.withLock(
                runId,
                syncAutopilotWaitingOnUserLocked(
                  runId,
                  record.autopilotId,
                  preCohort.hasPendingUserRequest,
                ),
              );
            }
            const waitTargetRunId =
              preCohort.activeCohortRuns.at(-1)?.id ??
              preCohort.latestCohortRun?.id ??
              implementationRunId;
            const waitSliceMs =
              record.autopilotId !== undefined && preCohort.hasPendingUserRequest
                ? Duration.toMillis(STAGE_REVIEW_RECOVERY_EVERY)
                : STAGE_REVIEW_WAIT_SLICE_MS;
            const waitedResult = yield* Effect.result(
              threadManagement.value
                .waitForThread({
                  projectId: availability.projectId,
                  threadId: record.threadId,
                  runId: waitTargetRunId,
                  timeoutMs: waitSliceMs,
                  untilDelegatedWorkSettled: true,
                })
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            if (Result.isFailure(waitedResult)) {
              const failure = waitedResult.failure;
              if (
                failure._tag === "ThreadManagementThreadNotFoundError" ||
                failure._tag === "ThreadManagementRunNotFoundError"
              ) {
                yield* failArmed(
                  "Implementation thread or run is no longer available.",
                  "cancelled",
                  "thread_deleted_or_archived",
                );
                return;
              }
              yield* Effect.logWarning("Stage review wait transient error", {
                runId,
                reviewId,
                error: failure,
              });
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }
            const waited = waitedResult.success;
            if (waited.timedOut || waited.run === null) return;

            const inspectSettledThread = () =>
              inspectStageReviewCohortState({
                threadId: record.threadId,
                implementationRunId,
                reviewId,
                skipCache: true,
              });
            let cohortState = yield* inspectSettledThread();
            if (
              cohortState.ok &&
              !cohortState.hasLiveCohortWork &&
              cohortState.latestCohortRun?.status === "completed" &&
              cohortState.decodedReport === undefined
            ) {
              const schemaRun = cohortState.cohortRuns.findLast(
                (run) => run.outputSchema !== undefined,
              );
              if (schemaRun !== undefined && schemaRun.output === undefined) {
                yield* threadManagement.value
                  .waitForThread({
                    projectId: availability.projectId,
                    threadId: record.threadId,
                    runId: schemaRun.id,
                    timeoutMs: STAGE_REVIEW_LATE_OUTPUT_SLICE_MS,
                    untilOutput: true,
                  })
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
                cohortState = yield* inspectSettledThread();
              }
            }
            if (!cohortState.ok) {
              if (cohortState.kind === "thread_gone") {
                yield* failArmed(
                  "Implementation thread was deleted or archived.",
                  "cancelled",
                  "thread_deleted_or_archived",
                );
                return;
              }
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }
            if (record.autopilotId !== undefined) {
              yield* discussionUpdates.withLock(
                runId,
                syncAutopilotWaitingOnUserLocked(
                  runId,
                  record.autopilotId,
                  cohortState.hasPendingUserRequest,
                ),
              );
            }
            if (cohortState.hasLiveCohortWork || cohortState.hasPendingUserRequest) {
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }
            const finalRun = cohortState.latestCohortRun ?? waited.run;
            if (finalRun.status !== "completed") {
              const endedStatus = finalRun.status;
              const stoppedByStatus = endedStatus === "interrupted" || endedStatus === "cancelled";
              const message = stoppedByStatus
                ? "Implementation stopped before submitting a stage report. You can still review the changes manually."
                : `Implementation ended with status "${endedStatus}" before submitting a stage report. You can still review the changes manually.`;
              yield* failArmed(
                message,
                "failed",
                stoppedByStatus ? "implementation_stopped" : "implementation_failed",
                finalRun.id,
              );
              return;
            }

            const { decodedReport } = cohortState;
            if (decodedReport === undefined) {
              const liveApForMissing =
                record.autopilotId === undefined ? null : autopilotOf(yield* store.steps(runId));
              if (
                record.autopilotId !== undefined &&
                liveApForMissing !== null &&
                liveApForMissing.autopilotId === record.autopilotId &&
                liveApForMissing.status === "paused"
              ) {
                // Manual pause defers collect_report cleanly without failing missing_stage_report.
                yield* Effect.scoped(
                  Effect.gen(function* () {
                    const changes = yield* PubSub.subscribe(store.changes);
                    yield* Effect.repeat(PubSub.take(changes), {
                      until: (changed) => changed === runId,
                    }).pipe(Effect.timeoutOption(STAGE_REVIEW_RECOVERY_EVERY));
                  }),
                );
                return;
              }
              const nextAttempt = cohortState.collectAttemptsDispatched + 1;
              if (hasAutoAuth && nextAttempt <= STAGE_REVIEW_COLLECT_REPORT_MAX_ATTEMPTS) {
                const existingAuth = yield* readStageReviewAutoAuth(runId, rootId);
                const liveAp =
                  record.autopilotId === undefined ? null : autopilotOf(yield* store.steps(runId));
                const apStopped =
                  record.autopilotId !== undefined &&
                  (yield* readAutopilotStop(runId, record.autopilotId)) !== undefined;
                const apStillRunning =
                  record.autopilotId === undefined ||
                  (!apStopped &&
                    liveAp !== null &&
                    liveAp.autopilotId === record.autopilotId &&
                    isDiscussionAutopilotActive(liveAp));
                if (
                  apStillRunning &&
                  existingAuth !== undefined &&
                  existingAuth.disabledAutoStopReason === undefined
                ) {
                  const authCheck = yield* verifyStageReviewAutoAuthorization(existingAuth);
                  if (authCheck.ok === "retryable_error") {
                    yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                    return;
                  }
                  let apAuthCheck:
                    | { readonly ok: true }
                    | { readonly ok: "retryable_error" }
                    | { readonly ok: false; readonly reason: string } = { ok: true };
                  if (record.autopilotId !== undefined) {
                    const apAuth = yield* readAutopilotAuth(runId, record.autopilotId);
                    apAuthCheck =
                      apAuth === undefined
                        ? { ok: false, reason: "Missing autopilot authorization." }
                        : yield* verifyAutopilotAuthorization(apAuth);
                  }
                  if (apAuthCheck.ok === "retryable_error") {
                    yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                    return;
                  }
                  if (authCheck.ok === true && apAuthCheck.ok === true) {
                    const validatedCollect = yield* Effect.result(
                      validateDiscussionImplementationThread({
                        discussionProject: existingAuth.project,
                        threadId: record.threadId,
                      }).pipe(provideDiscussionImplServices),
                    );
                    if (Result.isFailure(validatedCollect)) {
                      if (validatedCollect.failure.retryable === true) {
                        yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                        return;
                      }
                    } else {
                      const threadShell = validatedCollect.success.thread;
                      let expectedWorktreePath = existingAuth.expectedWorktreePath;
                      const anchorRunForCollect = cohortState.cohortRuns.find(
                        (candidate) => candidate.id === implementationRunId,
                      );
                      const resolvedAnchorWorktree =
                        typeof anchorRunForCollect?.boundWorktreePath === "string" &&
                        anchorRunForCollect.boundWorktreePath.trim().length > 0
                          ? anchorRunForCollect.boundWorktreePath
                          : undefined;
                      if (expectedWorktreePath === undefined) {
                        if (existingAuth.workspace === "root") {
                          expectedWorktreePath = null;
                        } else if (
                          resolvedAnchorWorktree !== undefined &&
                          resolvedAnchorWorktree === threadShell.worktreePath
                        ) {
                          expectedWorktreePath = resolvedAnchorWorktree;
                          yield* keyValues
                            .set(
                              stageReviewAuthKey(runId, rootId),
                              WorkflowStore.jsonText(
                                encodeStageReviewAutoAuth({
                                  ...existingAuth,
                                  expectedWorktreePath,
                                }),
                              ),
                            )
                            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                        }
                      }
                      const expectedWorkspaceRoot = existingAuth.expectedWorkspaceRoot;
                      const workspaceMatches =
                        expectedWorktreePath !== undefined &&
                        expectedWorkspaceRoot !== undefined &&
                        threadShell.projectId === existingAuth.project &&
                        threadShell.worktreePath === expectedWorktreePath &&
                        validatedCollect.success.project?.workspaceRoot === expectedWorkspaceRoot &&
                        threadShell.runtimeMode === existingAuth.runtimeMode &&
                        threadShell.interactionMode === existingAuth.interactionMode &&
                        modelSelectionsEqual(
                          threadShell.modelSelection,
                          existingAuth.modelSelection,
                        );
                      if (
                        workspaceMatches &&
                        expectedWorktreePath !== undefined &&
                        expectedWorkspaceRoot !== undefined
                      ) {
                        const verifiedWorktreePath = expectedWorktreePath;
                        const verifiedWorkspaceRoot = expectedWorkspaceRoot;
                        if (nextAttempt > 1) {
                          yield* Effect.sleep(STAGE_REVIEW_COLLECT_BACKOFF);
                        }
                        const collectMsgId = stageReviewCollectReportMessageId({
                          parentRunId: implementationRunId,
                          reviewId,
                          attempt: nextAttempt,
                        });
                        const collectEpochKey = stageReviewCollectEpochKey(
                          runId,
                          reviewId,
                          nextAttempt,
                        );
                        const collectEpochRawResult = yield* Effect.result(
                          keyValues
                            .get(collectEpochKey)
                            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                        );
                        if (Result.isFailure(collectEpochRawResult)) {
                          yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                          return;
                        }
                        const collectEpochState = parseStageReviewCollectEpochState(
                          collectEpochRawResult.success,
                        );
                        const collectEpoch = collectEpochState.epoch;
                        const collectCmdId = CommandId.make(
                          collectEpoch === 0
                            ? `command:stage-review:collect:${reviewId}:${nextAttempt}`
                            : `command:stage-review:collect:${reviewId}:${nextAttempt}:r${collectEpoch}`,
                        );
                        const collectDispatchId =
                          collectEpoch === 0
                            ? `collect:${reviewId}:${nextAttempt}`
                            : `collect:${reviewId}:${nextAttempt}:r${collectEpoch}`;
                        const collectAfterRunId = finalRun.id;
                        const collectAnchorRunId =
                          collectEpochState.dispatchedAfterRunId ?? collectAfterRunId;
                        const latestCtx = yield* readArmedContext;
                        if (latestCtx !== null && "discussion" in latestCtx) {
                          if (collectEpochState.dispatchedAfterRunId === undefined) {
                            const savedCollectAnchor = yield* Effect.result(
                              keyValues
                                .set(
                                  collectEpochKey,
                                  WorkflowStore.jsonText({
                                    epoch: collectEpoch,
                                    dispatchedAfterRunId: collectAnchorRunId,
                                  }),
                                )
                                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                            );
                            if (Result.isFailure(savedCollectAnchor)) {
                              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                              return;
                            }
                          }
                          const sendCollectEffect = sendStageReviewAutoRevisionMessage({
                            runId,
                            discussionTitle: resolveDiscussionPublicTitle({
                              discussion: latestCtx.discussion,
                              runTitle: latestCtx.row!.title,
                              steps: latestCtx.steps!,
                            }),
                            projectId: threadShell.projectId,
                            threadId: record.threadId,
                            commandId: collectCmdId,
                            messageId: collectMsgId,
                            promptText: formatAutopilotCollectReportPrompt({
                              stage: record.stage,
                              attempt: nextAttempt,
                              pauseRule: liveAp?.pauseRule,
                            }),
                            afterRunId: collectAfterRunId,
                            implementationRunId,
                            expectedProjectId: ProjectId.make(existingAuth.project),
                            expectedRuntimeMode: existingAuth.runtimeMode,
                            expectedInteractionMode: existingAuth.interactionMode,
                            expectedWorktreePath: verifiedWorktreePath,
                            expectedWorkspaceRoot: verifiedWorkspaceRoot,
                            expectedModelSelection: existingAuth.modelSelection,
                            ...(existingAuth.authSessionId === undefined
                              ? {}
                              : { expectedAuthSessionId: existingAuth.authSessionId }),
                          }).pipe(provideDiscussionImplServices);
                          let collectRunId: RunId | undefined;
                          let collectDispatchKey: string | undefined;
                          const dispatchCollect = Effect.gen(function* () {
                            if (record.autopilotId !== undefined) {
                              const persisted = yield* discussionUpdates.withLock(
                                runId,
                                persistAutopilotPendingDispatchLocked({
                                  dispatchId: collectDispatchId,
                                  kind: "collect_report",
                                  runId,
                                  autopilotId: record.autopilotId,
                                  projectId: existingAuth.project,
                                  workspace: existingAuth.workspace,
                                  workspaceRoot: verifiedWorkspaceRoot,
                                  targetThreadId: record.threadId,
                                  deterministicMessageId: collectMsgId,
                                  commandId: collectCmdId,
                                  createdAt: yield* nowIsoTimestamp,
                                }),
                              );
                              if (!persisted.ok) {
                                return {
                                  ok: false as const,
                                  retryable: false as const,
                                  autoStopReason: "cancelled_by_user" as const,
                                };
                              }
                              collectDispatchKey = persisted.key;
                            }
                            const sentCollect = yield* sendCollectEffect;
                            if (sentCollect.ok) {
                              collectRunId = sentCollect.runId;
                              if (record.autopilotId !== undefined) {
                                const postCollectStop = yield* readAutopilotStop(
                                  runId,
                                  record.autopilotId,
                                );
                                if (postCollectStop !== undefined) {
                                  yield* interruptRunawayAutopilotRun({
                                    runId,
                                    autopilotId: record.autopilotId,
                                    threadId: record.threadId,
                                    targetRunId: sentCollect.runId,
                                    reason: postCollectStop.reason,
                                  });
                                } else if (collectDispatchKey !== undefined) {
                                  const keyToDelete = collectDispatchKey;
                                  yield* discussionUpdates.withLock(
                                    runId,
                                    Effect.gen(function* () {
                                      if (
                                        (yield* readAutopilotStop(runId, record.autopilotId!)) ===
                                        undefined
                                      ) {
                                        yield* keyValues
                                          .delete(keyToDelete)
                                          .pipe(
                                            Effect.provideService(SqlClient.SafeIntegers, false),
                                            Effect.ignore,
                                          );
                                      }
                                    }),
                                  );
                                }
                              }
                            } else if (
                              !sentCollect.retryable &&
                              collectDispatchKey !== undefined &&
                              record.autopilotId !== undefined
                            ) {
                              yield* settleRejectedAutopilotDispatch(
                                runId,
                                record.autopilotId,
                                collectDispatchKey,
                              ).pipe(Effect.ignore);
                            }
                            return sentCollect;
                          }).pipe(
                            Effect.onInterrupt(() =>
                              record.autopilotId === undefined
                                ? Effect.void
                                : Effect.gen(function* () {
                                    const postInterruptStop = yield* readAutopilotStop(
                                      runId,
                                      record.autopilotId!,
                                    );
                                    if (postInterruptStop === undefined) return;
                                    let runawayRunId = collectRunId;
                                    if (
                                      runawayRunId === undefined &&
                                      Option.isSome(threadManagement)
                                    ) {
                                      const landedRecords = yield* threadManagement.value
                                        .getThreadRecords(record.threadId, ["runs", "messages"], {
                                          messageIds: [collectMsgId],
                                        })
                                        .pipe(
                                          Effect.provideService(SqlClient.SafeIntegers, false),
                                          Effect.orElseSucceed(() => null),
                                        );
                                      runawayRunId =
                                        landedRecords === null
                                          ? undefined
                                          : resolveRunByMessageId(landedRecords, collectMsgId)?.id;
                                    }
                                    if (runawayRunId !== undefined) {
                                      yield* interruptRunawayAutopilotRun({
                                        runId,
                                        autopilotId: record.autopilotId!,
                                        threadId: record.threadId,
                                        targetRunId: runawayRunId,
                                        reason: postInterruptStop.reason,
                                      });
                                    }
                                  }).pipe(Effect.ignore),
                            ),
                          );
                          const sentCollect =
                            record.autopilotId === undefined
                              ? yield* dispatchCollect
                              : yield* trackAutopilotDispatch(
                                  runId,
                                  record.autopilotId,
                                  dispatchCollect,
                                );
                          if (sentCollect.ok) {
                            return;
                          }
                          if (sentCollect.retryable) {
                            yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                            return;
                          }
                          if (sentCollect.autoStopReason === "cancelled_by_user") {
                            return;
                          }
                          // A late cohort continuation run or t3_submit_output can land while
                          // collect_report is being dispatched; re-check before declaring failure.
                          const recheckedAfterCollectReject = yield* inspectStageReviewCohortState({
                            threadId: record.threadId,
                            implementationRunId,
                            reviewId,
                            skipCache: true,
                          });
                          if (!recheckedAfterCollectReject.ok) {
                            if (recheckedAfterCollectReject.kind === "thread_gone") {
                              yield* failArmed(
                                "Implementation thread was deleted or archived.",
                                "cancelled",
                                "thread_deleted_or_archived",
                                finalRun.id,
                              );
                              return;
                            }
                            yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                            return;
                          }
                          if (recheckedAfterCollectReject.decodedReport !== undefined) {
                            return;
                          }
                          const cohortProgressed =
                            sentCollect.autoStopReason !== "authorization_changed" &&
                            (recheckedAfterCollectReject.hasLiveCohortWork ||
                              (recheckedAfterCollectReject.latestCohortRun !== undefined &&
                                recheckedAfterCollectReject.latestCohortRun.id !==
                                  collectAnchorRunId));
                          if (cohortProgressed) {
                            if (
                              recheckedAfterCollectReject.collectAttemptsDispatched < nextAttempt
                            ) {
                              const receiptStatus =
                                threadManagement.value.commandReceiptStatus === undefined
                                  ? ("rejected" as const)
                                  : yield* threadManagement.value
                                      .commandReceiptStatus(collectCmdId)
                                      .pipe(
                                        Effect.provideService(SqlClient.SafeIntegers, false),
                                        Effect.orElseSucceed(() => "unknown" as const),
                                      );
                              if (receiptStatus === "rejected" || receiptStatus === "missing") {
                                const savedNextEpoch = yield* Effect.result(
                                  keyValues
                                    .set(
                                      collectEpochKey,
                                      WorkflowStore.jsonText({ epoch: collectEpoch + 1 }),
                                    )
                                    .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                                );
                                if (Result.isFailure(savedNextEpoch)) {
                                  yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                                  return;
                                }
                                return;
                              }
                              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                              return;
                            }
                            return;
                          }
                        }
                      }
                    }
                  }
                }
              }

              yield* failArmed(
                "Implementation finished without submitting a structured stage report. You can still review the changes manually.",
                "failed",
                "missing_stage_report",
                finalRun.id,
              );
              return;
            }

            const beforeFreezeAvailability = yield* inspectImplementationThreadAvailability(
              record.threadId,
            );
            if (beforeFreezeAvailability.state === "archived_or_deleted") {
              yield* failArmed(
                "Implementation thread was deleted or archived.",
                "cancelled",
                "thread_deleted_or_archived",
                finalRun.id,
              );
              return;
            }
            if (beforeFreezeAvailability.state === "transient_error") {
              yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
              return;
            }

            const beforeFreeze = yield* readArmedContext;
            if (beforeFreeze === null) return;
            if ("archived" in beforeFreeze) {
              yield* failArmed(
                "Discussion was archived.",
                "cancelled",
                "discussion_archived",
                finalRun.id,
              );
              return;
            }
            if ("staleExecution" in beforeFreeze) {
              yield* failArmed(
                "Discussion was reopened.",
                "cancelled",
                "discussion_reopened",
                finalRun.id,
              );
              return;
            }
            if ("unlinked" in beforeFreeze) {
              yield* failArmed(
                "Implementation thread was unlinked.",
                "cancelled",
                "thread_unlinked",
                finalRun.id,
              );
              return;
            }
            if (record.autopilotId !== undefined) {
              const liveApBeforeFreeze = autopilotOf(beforeFreeze.steps);
              if (
                liveApBeforeFreeze !== null &&
                liveApBeforeFreeze.autopilotId === record.autopilotId &&
                liveApBeforeFreeze.status === "paused"
              ) {
                // In-flight implementation finished while paused; defer review dispatch until resume.
                yield* Effect.scoped(
                  Effect.gen(function* () {
                    const changes = yield* PubSub.subscribe(store.changes);
                    yield* Effect.repeat(PubSub.take(changes), {
                      until: (changed) => changed === runId,
                    }).pipe(Effect.timeoutOption(STAGE_REVIEW_RECOVERY_EVERY));
                  }),
                );
                return;
              }
            }

            activeDiscussionProject = beforeFreeze.discussion.project;
            const existingAutoAuth = hasAutoAuth
              ? yield* readStageReviewAutoAuth(runId, rootId)
              : undefined;
            const frozen = yield* freezeDiscussionStageReviewSnapshot({
              runId,
              reviewId,
              discussionProject: beforeFreeze.discussion.project,
              threadId: record.threadId,
              implementationRunId,
              settledRunId: finalRun.id,
              ...(existingAutoAuth?.expectedWorktreePath === undefined
                ? {}
                : { expectedWorktreePath: existingAutoAuth.expectedWorktreePath }),
              ...(existingAutoAuth?.expectedWorkspaceRoot === undefined
                ? {}
                : { expectedWorkspaceRoot: existingAutoAuth.expectedWorkspaceRoot }),
              report: decodedReport,
            }).pipe(provideDiscussionImplServices);
            if (!frozen.ok) {
              if (frozen.reasonCode === "newer_run_started" || frozen.retryable === true) {
                yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                return;
              }
              yield* failArmed(
                frozen.reason,
                frozen.status ?? "failed",
                frozen.reasonCode,
                finalRun.id,
              );
              return;
            }

            activeAttachments = frozen.attachments;
            activeSnapshotRef = frozen.snapshotRef;
            activeImplCwd = frozen.implCwd;
            let freezeAuthStale = false;
            let disabledAutoStopReason: DiscussionStageReviewAutoStopReason | undefined;
            if (hasAutoAuth) {
              const freezeAuth = yield* verifyAndPinStageReviewFreezeAuth({
                runId,
                rootReviewId: rootId,
                frozenProjectId: frozen.frozenProjectId,
                frozenWorktreePath: frozen.frozenWorktreePath,
                anchorBoundWorktreePath: frozen.anchorBoundWorktreePath,
                frozenWorkspaceRoot: frozen.frozenWorkspaceRoot,
                anchorBoundWorkspaceRoot: frozen.anchorBoundWorkspaceRoot,
                frozenModelSelection: frozen.frozenModelSelection,
                frozenRuntimeMode: frozen.frozenRuntimeMode,
                frozenInteractionMode: frozen.frozenInteractionMode,
                anchorModelSelection: frozen.anchorModelSelection,
                anchorStartedRuntimeMode: frozen.anchorStartedRuntimeMode,
                anchorStartedInteractionMode: frozen.anchorStartedInteractionMode,
              });
              if (freezeAuth.ok === "retryable_error") {
                yield* Effect.sleep(STAGE_REVIEW_RECOVERY_EVERY);
                return;
              }
              if (freezeAuth.ok === false) {
                disabledAutoStopReason = freezeAuth.autoStopReason;
                freezeAuthStale = freezeAuth.staleWorkspaceOrModel;
              }
            }
            preparedPayload = {
              settledRunId: finalRun.id,
              targetOid: frozen.targetOid,
              snapshotRef: frozen.snapshotRef,
              branch: frozen.branch,
              dirty: frozen.dirty,
              alreadyStale: freezeAuthStale,
              ...(disabledAutoStopReason === undefined ? {} : { disabledAutoStopReason }),
              report: sanitizeStageReportForPublicDisplay(decodedReport),
              attachments: frozen.attachments,
              screenshotImport: frozen.screenshotImport,
              skippedOutsideRootScreenshotCount: frozen.skippedOutsideRootScreenshotCount,
              implCwd: frozen.implCwd,
              fromPersistedRecovery: false,
            };
          }

          for (
            let attempt = 0;
            isAutopilotReview || attempt < STAGE_REVIEW_SEND_MAX_RETRIES;
            attempt += 1
          ) {
            const outcome = yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                const row = yield* store.run(runId);
                if (
                  row === undefined ||
                  row.ended_at !== null ||
                  isDiscussionArchived(toRun(row))
                ) {
                  return "abort" as const;
                }
                const steps = yield* store.steps(runId);
                const current = stageReviewsOf(steps).find((item) => item.reviewId === reviewId);
                if (!current || current.status !== "armed") return "abort" as const;
                if (current.autopilotId !== undefined) {
                  const apStop = yield* readAutopilotStop(runId, current.autopilotId);
                  if (apStop !== undefined) {
                    yield* recordStageReviewLocked(runId, {
                      ...current,
                      status: "cancelled",
                      reasonCode: "cancelled_by_user",
                      reason: apStop.reason,
                      updatedAt: yield* nowIsoTimestamp,
                    });
                    return "abort" as const;
                  }
                }
                const latestStop = yield* readStageReviewChainStop(
                  runId,
                  stageReviewRootId(current),
                );
                if (latestStop !== undefined) {
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    status: "cancelled",
                    reasonCode: latestStop.reasonCode,
                    reason: latestStop.reason,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  return "abort" as const;
                }
                const executionId = yield* store.discussionExecutionId(runId);
                if (
                  current.discussionExecutionId !== undefined &&
                  executionId !== current.discussionExecutionId
                ) {
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    status: "cancelled",
                    reasonCode: "discussion_reopened",
                    reason: "Discussion was reopened.",
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  return "abort" as const;
                }
                const linked = resolveDiscussionImplementations(
                  steps
                    .filter((step) => step.name.startsWith("impl-"))
                    .map(({ name, status, result_json }) => ({
                      name,
                      status,
                      result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                    })),
                );
                const link = linked.findLast((item) => item.threadId === current.threadId);
                if (link === undefined) {
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    status: "cancelled",
                    reasonCode: "thread_unlinked",
                    reason: "Implementation thread was unlinked.",
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  return "abort" as const;
                }
                // Crash recovery check 1: was this review already consumed into a discussion turn?
                const alreadyConsumed = findConsumedStageReviewTurn(steps, reviewId);
                if (alreadyConsumed !== null) {
                  const consumedAttachmentIds =
                    alreadyConsumed.message.materials?.attachments.map((item) => item.id) ?? [];
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    status: "reviewing",
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    reviewTurn: alreadyConsumed.turn,
                    snapshotOid:
                      alreadyConsumed.message.reviewTarget?.frozenTargetOid ??
                      preparedPayload.targetOid,
                    snapshotRef:
                      alreadyConsumed.message.reviewTarget?.frozenSnapshotRef ??
                      preparedPayload.snapshotRef,
                    report:
                      alreadyConsumed.message.reviewTarget?.report !== undefined
                        ? sanitizeStageReportForPublicDisplay(
                            alreadyConsumed.message.reviewTarget.report,
                          )
                        : preparedPayload.report,
                    stale: current.stale === true || preparedPayload.alreadyStale,
                    ...(preparedPayload.disabledAutoStopReason === undefined
                      ? {}
                      : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                    ...(consumedAttachmentIds.length > 0
                      ? { screenshotAttachmentIds: consumedAttachmentIds }
                      : {}),
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  return "sent" as const;
                }
                // Crash recovery check 2 & 3: check buffered mail and claimed signal atomically
                // at preparedTurn.
                if (current.preparedTurn !== undefined) {
                  const existingMail = yield* store.mailNext([
                    { runId, wait: discussionMessageStep(current.preparedTurn) },
                  ]);
                  if (
                    existingMail &&
                    (isStageReviewSignalId(existingMail.signalId, reviewId) ||
                      stageReviewIdFromMail(existingMail) === reviewId)
                  ) {
                    const decodedMail = decodeDiscussionMessage(existingMail.valueJson);
                    const mailAttachmentIds = Option.isSome(decodedMail)
                      ? (decodedMail.value.materials?.attachments.map((item) => item.id) ?? [])
                      : [];
                    yield* recordStageReviewLocked(runId, {
                      ...current,
                      status: "reviewing",
                      ...(preparedPayload.settledRunId === undefined
                        ? {}
                        : { settledRunId: preparedPayload.settledRunId }),
                      reviewTurn: current.preparedTurn,
                      snapshotOid: preparedPayload.targetOid,
                      snapshotRef: preparedPayload.snapshotRef,
                      report: preparedPayload.report,
                      stale: current.stale === true || preparedPayload.alreadyStale,
                      ...(preparedPayload.disabledAutoStopReason === undefined
                        ? {}
                        : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                      ...(mailAttachmentIds.length > 0
                        ? { screenshotAttachmentIds: mailAttachmentIds }
                        : {}),
                      updatedAt: yield* nowIsoTimestamp,
                    });
                    return "sent" as const;
                  }
                  const alreadyClaimed =
                    (yield* store.signalSeen(
                      stageReviewSignalId(reviewId, current.preparedTurn),
                    )) || (yield* store.signalSeen(`stage-review:${reviewId}`));
                  if (alreadyClaimed) {
                    // Read official retained attachment IDs from the claimed wait or completed
                    // step —never record temporary pending-* IDs from preparedPayload.
                    let claimedAttachmentIds: ReadonlyArray<string> = [];
                    const claimedWait = (yield* store.waitsClaimed(runId)).find(
                      (wait) => wait.name === discussionMessageStep(current.preparedTurn!),
                    );
                    if (claimedWait?.woke_json) {
                      const wokeParsed = WorkflowStore.jsonValue(claimedWait.woke_json);
                      if (
                        wokeParsed !== null &&
                        typeof wokeParsed === "object" &&
                        !Array.isArray(wokeParsed) &&
                        "value" in wokeParsed
                      ) {
                        const decodedClaimed = decodeDiscussionSignal(
                          (wokeParsed as { readonly value: unknown }).value,
                        );
                        if (Option.isSome(decodedClaimed)) {
                          claimedAttachmentIds =
                            decodedClaimed.value.materials?.attachments.map((item) => item.id) ??
                            [];
                        }
                      }
                    }
                    if (claimedAttachmentIds.length === 0) {
                      const rechecked = findConsumedStageReviewTurn(
                        yield* store.steps(runId),
                        reviewId,
                      );
                      if (rechecked !== null) {
                        claimedAttachmentIds =
                          rechecked.message.materials?.attachments.map((item) => item.id) ?? [];
                      }
                    }
                    yield* recordStageReviewLocked(runId, {
                      ...current,
                      status: "reviewing",
                      ...(preparedPayload.settledRunId === undefined
                        ? {}
                        : { settledRunId: preparedPayload.settledRunId }),
                      reviewTurn: current.preparedTurn,
                      snapshotOid: preparedPayload.targetOid,
                      snapshotRef: preparedPayload.snapshotRef,
                      report: preparedPayload.report,
                      stale: current.stale === true || preparedPayload.alreadyStale,
                      ...(preparedPayload.disabledAutoStopReason === undefined
                        ? {}
                        : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                      ...(claimedAttachmentIds.length > 0
                        ? { screenshotAttachmentIds: claimedAttachmentIds }
                        : {}),
                      updatedAt: yield* nowIsoTimestamp,
                    });
                    return "sent" as const;
                  }
                }
                // Older servers could persist a stale fallback checkpoint before publishing it.
                if (
                  current.preparedTurn !== undefined &&
                  (current.stale === true || !current.snapshotOid)
                ) {
                  const staleReason =
                    "Could not confirm the saved snapshot belongs to the final implementation. Start a new review.";
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    status: "failed",
                    reasonCode: current.stale ? "newer_run_started" : "workspace_unavailable",
                    reason: staleReason,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  if (current.autopilotId !== undefined) {
                    yield* pauseAutopilotIfActiveLocked(runId, current.autopilotId, {
                      reason: staleReason,
                      pausedAtReviewId: reviewId,
                    });
                  }
                  return "abort" as const;
                }
                if (row.status === "paused") {
                  const pausedReason =
                    "Discussion is paused; resume it and trigger review manually.";
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    status: "failed",
                    reasonCode: "discussion_paused",
                    reason: pausedReason,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  if (current.autopilotId !== undefined) {
                    yield* pauseAutopilotIfActiveLocked(runId, current.autopilotId, {
                      reason: pausedReason,
                      pausedAtReviewId: reviewId,
                    });
                  }
                  return "abort" as const;
                }
                const discussion =
                  row.input_json !== null
                    ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
                    : Option.none();
                if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
                  return "abort" as const;
                }
                const turn = nextDiscussionTurn(steps);
                const signalId = stageReviewSignalId(reviewId, turn);
                const address = { runId, wait: discussionMessageStep(turn) };
                const pending = yield* store.mailNext([address]);
                if (pending !== undefined && !isStageReviewSignalId(pending.signalId, reviewId)) {
                  return "retry" as const;
                }
                const waiting = yield* store.waitAt(address);
                if (!waiting && !(yield* store.discussionCanQueue(runId, turn))) {
                  return "retry" as const;
                }
                const roster = discussionRoster(discussion.value, steps);
                const activeMembers = roster.activeMembers;
                if (activeMembers.length === 0) {
                  const noMembersReason = "Discussion has no active members available to review.";
                  yield* recordStageReviewLocked(runId, {
                    ...current,
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    status: "failed",
                    reasonCode: "no_active_members",
                    reason: noMembersReason,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  if (current.autopilotId !== undefined) {
                    yield* pauseAutopilotIfActiveLocked(runId, current.autopilotId, {
                      reason: noMembersReason,
                      pausedAtReviewId: reviewId,
                    });
                  }
                  return "abort" as const;
                }
                // Persist frozen snapshot and chosen turn BEFORE signalling so a post-signal crash
                // recovers the exact turn, snapshot, and attachments without re-reading disk.
                const now = yield* nowIsoTimestamp;
                const activeRecord = {
                  ...current,
                  stage: stageReviewTitle(current.stage, preparedPayload.report),
                  ...(preparedPayload.screenshotImport
                    ? { screenshotImport: preparedPayload.screenshotImport }
                    : {}),
                };
                if (current.preparedTurn !== turn) {
                  const preparedRecord = {
                    ...activeRecord,
                    status: "armed" as const,
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    preparedTurn: turn,
                    preparedBranch: preparedPayload.branch,
                    preparedDirty: preparedPayload.dirty,
                    ...(preparedPayload.compareBase === undefined
                      ? {}
                      : { preparedCompareBase: preparedPayload.compareBase }),
                    ...(preparedPayload.attachments.length > 0
                      ? { preparedAttachments: preparedPayload.attachments }
                      : {}),
                    ...(preparedPayload.skippedOutsideRootScreenshotCount > 0
                      ? {
                          skippedOutsideRootScreenshotCount:
                            preparedPayload.skippedOutsideRootScreenshotCount,
                        }
                      : {}),
                    snapshotOid: preparedPayload.targetOid,
                    snapshotRef: preparedPayload.snapshotRef,
                    report: preparedPayload.report,
                    stale: current.stale === true || preparedPayload.alreadyStale,
                    ...(preparedPayload.disabledAutoStopReason === undefined
                      ? {}
                      : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                    updatedAt: now,
                  };
                  yield* recordStageReviewLocked(runId, preparedRecord);
                  keepPersistedForRestart = true;
                }
                const { models, runtimeMode } = latestDiscussionMessageDefaults(
                  discussion.value,
                  steps,
                  roster.participants,
                );
                const liveAutopilot =
                  activeRecord.autopilotId === undefined ? null : autopilotOf(steps);
                const activeAutopilotForTurn =
                  activeRecord.autopilotId !== undefined &&
                  liveAutopilot !== null &&
                  liveAutopilot.autopilotId === activeRecord.autopilotId
                    ? liveAutopilot
                    : null;
                if (activeAutopilotForTurn?.status === "paused") {
                  keepPersistedForRestart = true;
                  return "paused" as const;
                }
                const automatic = activeRecord.followUps > 0 && activeMembers.length >= 2;
                const requiresVerdict =
                  (activeRecord.maxAutoRevisions ?? 0) > 0 ||
                  activeRecord.autopilotId !== undefined;
                const isFinalAudit = activeRecord.isFinalAudit === true;
                const implementerLabel =
                  link.label ??
                  (link.member !== undefined ? roster.participants[link.member]?.name : undefined);
                const publicProjectionForAudit = isFinalAudit
                  ? projectPublicDiscussionTurns(discussion.value, steps)
                  : null;
                const question = isFinalAudit
                  ? formatAutopilotFinalAuditQuestion({
                      originalQuestion: publicProjectionForAudit?.initialPublicRequirement ?? "",
                      initialBaseRef:
                        activeAutopilotForTurn?.deliveryCompareBase ??
                        activeAutopilotForTurn?.initialBaseRef ??
                        preparedPayload.compareBase,
                      implementerLabel,
                      branch: preparedPayload.branch,
                      pauseRule: activeAutopilotForTurn?.pauseRule,
                    })
                  : buildStageReviewServerQuestion({
                      stage: activeRecord.stage,
                      focus: activeRecord.focus,
                      implementerLabel,
                      branch: preparedPayload.branch,
                    });
                const reviewTarget: DiscussionReviewTarget = {
                  threadId: activeRecord.threadId,
                  stageReviewId: activeRecord.reviewId,
                  ...(activeRecord.autopilotId === undefined
                    ? {}
                    : { autopilotId: activeRecord.autopilotId }),
                  ...(isFinalAudit ? { isFinalAudit: true } : {}),
                  stage: activeRecord.stage,
                  ...(activeRecord.focus === undefined ? {} : { focus: activeRecord.focus }),
                  frozenTargetOid: preparedPayload.targetOid,
                  ...(preparedPayload.compareBase === undefined
                    ? {}
                    : { frozenCompareBase: preparedPayload.compareBase }),
                  frozenSnapshotRef: preparedPayload.snapshotRef,
                  frozenBranch: preparedPayload.branch,
                  frozenDirty: preparedPayload.dirty,
                  report: preparedPayload.report,
                  ...(activeRecord.screenshotImport
                    ? { screenshotImport: activeRecord.screenshotImport }
                    : {}),
                  ...(requiresVerdict ? { requiresVerdict: true } : {}),
                  ...(preparedPayload.skippedOutsideRootScreenshotCount > 0
                    ? {
                        skippedOutsideRootScreenshotCount:
                          preparedPayload.skippedOutsideRootScreenshotCount,
                      }
                    : {}),
                };
                const shouldAutoSummarize =
                  requiresVerdict || (automatic && (activeRecord.autoSummarize ?? true));
                const reviewMessage: DiscussionMessage = {
                  question,
                  visibility: "public",
                  recipients: activeMembers,
                  automatic,
                  ...(automatic ? { followUps: activeRecord.followUps } : {}),
                  ...(shouldAutoSummarize ? { autoSummarize: true } : {}),
                  quotes: [],
                  models,
                  runtimeMode,
                  reviewTarget,
                  ...(activeRecord.autopilotId === undefined
                    ? {}
                    : {
                        autopilotTurn: {
                          autopilotId: activeRecord.autopilotId,
                          kind: isFinalAudit ? ("final_audit" as const) : ("stage_review" as const),
                          ...(activeAutopilotForTurn?.pauseRule === undefined
                            ? {}
                            : { pauseRule: activeAutopilotForTurn.pauseRule }),
                        },
                      }),
                  ...(preparedPayload.attachments.length > 0
                    ? { materials: { attachments: preparedPayload.attachments } }
                    : {}),
                };
                const sent = yield* Effect.result(
                  sendDiscussionDetailed(
                    runId,
                    turn,
                    discussion.value,
                    reviewMessage,
                    { id: signalId },
                    false,
                    true,
                  ),
                );
                if (Result.isFailure(sent)) {
                  let preservedScreenshotIds: ReadonlyArray<string> =
                    activeRecord.screenshotAttachmentIds ?? [];
                  if (
                    preservedScreenshotIds.length === 0 &&
                    preparedPayload.attachments.length > 0 &&
                    agents.retainMaterials
                  ) {
                    const retained = yield* Effect.result(
                      agents.retainMaterials(runId, {
                        attachments: [...preparedPayload.attachments],
                      }),
                    );
                    if (Result.isSuccess(retained)) {
                      preservedScreenshotIds = retained.success.materials.attachments.map(
                        (item) => item.id,
                      );
                    }
                  }
                  yield* recordStageReviewLocked(runId, {
                    ...activeRecord,
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    preparedBranch: preparedPayload.branch,
                    preparedDirty: preparedPayload.dirty,
                    ...(preparedPayload.compareBase === undefined
                      ? {}
                      : { preparedCompareBase: preparedPayload.compareBase }),
                    snapshotOid: preparedPayload.targetOid,
                    snapshotRef: preparedPayload.snapshotRef,
                    report: preparedPayload.report,
                    ...(preparedPayload.skippedOutsideRootScreenshotCount > 0
                      ? {
                          skippedOutsideRootScreenshotCount:
                            preparedPayload.skippedOutsideRootScreenshotCount,
                        }
                      : {}),
                    ...(preservedScreenshotIds.length > 0
                      ? { screenshotAttachmentIds: preservedScreenshotIds }
                      : {}),
                    status: "failed",
                    reasonCode: "dispatch_failed",
                    reason: sent.failure.problem,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  if (activeRecord.autopilotId !== undefined) {
                    yield* pauseAutopilotIfActiveLocked(runId, activeRecord.autopilotId, {
                      reason: sent.failure.problem,
                      pausedAtReviewId: reviewId,
                    });
                  }
                  return "abort" as const;
                }
                if (sent.success.delivery === "already_delivered") {
                  const postSteps = yield* store.steps(runId);
                  const consumed = findConsumedStageReviewTurn(postSteps, reviewId);
                  const actualTurn = consumed?.turn ?? turn;
                  const actualAttachments =
                    consumed?.message.materials?.attachments.map((item) => item.id) ??
                    sent.success.retainedAttachmentIds;
                  yield* recordStageReviewLocked(runId, {
                    ...activeRecord,
                    status: "reviewing",
                    ...(preparedPayload.settledRunId === undefined
                      ? {}
                      : { settledRunId: preparedPayload.settledRunId }),
                    reviewTurn: actualTurn,
                    snapshotOid: preparedPayload.targetOid,
                    snapshotRef: preparedPayload.snapshotRef,
                    report: preparedPayload.report,
                    ...(preparedPayload.skippedOutsideRootScreenshotCount > 0
                      ? {
                          skippedOutsideRootScreenshotCount:
                            preparedPayload.skippedOutsideRootScreenshotCount,
                        }
                      : {}),
                    stale: current.stale === true || preparedPayload.alreadyStale,
                    ...(preparedPayload.disabledAutoStopReason === undefined
                      ? {}
                      : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                    ...(actualAttachments.length > 0
                      ? { screenshotAttachmentIds: actualAttachments }
                      : {}),
                    updatedAt: yield* nowIsoTimestamp,
                  });
                  return "sent" as const;
                }
                yield* recordStageReviewLocked(runId, {
                  ...activeRecord,
                  status: "reviewing",
                  ...(preparedPayload.settledRunId === undefined
                    ? {}
                    : { settledRunId: preparedPayload.settledRunId }),
                  reviewTurn: turn,
                  snapshotOid: preparedPayload.targetOid,
                  snapshotRef: preparedPayload.snapshotRef,
                  report: preparedPayload.report,
                  ...(preparedPayload.skippedOutsideRootScreenshotCount > 0
                    ? {
                        skippedOutsideRootScreenshotCount:
                          preparedPayload.skippedOutsideRootScreenshotCount,
                      }
                    : {}),
                  stale: current.stale === true || preparedPayload.alreadyStale,
                  ...(preparedPayload.disabledAutoStopReason === undefined
                    ? {}
                    : { autoStopReason: preparedPayload.disabledAutoStopReason }),
                  ...(sent.success.retainedAttachmentIds.length > 0
                    ? { screenshotAttachmentIds: sent.success.retainedAttachmentIds }
                    : {}),
                  updatedAt: yield* nowIsoTimestamp,
                });
                return "sent" as const;
              }),
            );
            if (outcome === "sent") {
              handoffPublished = true;
              dispatched = true;
              // Original pending-* files were copied by retainMaterials; remove temp copies promptly.
              if (activeAttachments.length > 0) {
                yield* cleanupPendingStageReviewAttachments(activeAttachments).pipe(
                  provideDiscussionImplServices,
                );
              }
              break;
            }
            if (outcome === "abort") {
              keepPersistedForRestart = false;
              return;
            }
            if (outcome === "paused") {
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const changes = yield* PubSub.subscribe(store.changes);
                  yield* Effect.repeat(PubSub.take(changes), {
                    until: (changed) => changed === runId,
                  }).pipe(Effect.timeoutOption(STAGE_REVIEW_RECOVERY_EVERY));
                }),
              );
              continue;
            }
            yield* Effect.sleep(STAGE_REVIEW_SEND_RETRY_EVERY);
          }
          if (!dispatched) {
            keepPersistedForRestart = false;
            yield* failArmed(
              "Discussion remained busy with queued messages; trigger review manually when ready.",
              "failed",
              "discussion_busy",
              preparedPayload.settledRunId,
            );
          }
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              if (handoffPublished) return;
              // Re-read latest persisted review state so an active cancel/fail during recovery
              // still reclaims unpublished temporary refs and attachments, while a shutdown of a
              // genuinely still-armed review preserves them for restart recovery.
              const latestSteps = yield* store.steps(runId);
              const latestRecord = stageReviewsOf(latestSteps).find(
                (item) => item.reviewId === reviewId,
              );
              const stillArmedForRestart =
                keepPersistedForRestart && latestRecord?.status === "armed";
              if (stillArmedForRestart) return;
              yield* cleanupUnpublishedStageReviewResources({
                runId,
                reviewId,
                record: latestRecord ?? record,
                attachments: activeAttachments,
                snapshotRef: activeSnapshotRef,
                implCwd: activeImplCwd,
                discussionProject: activeDiscussionProject,
              });
            }),
          ),
        );
        if (!dispatched) {
          // If still armed (transient wait slice/error), continue waiting; if failed/cancelled, exit.
          const latest = yield* readArmedContext;
          if (
            latest === null ||
            "archived" in latest ||
            "staleExecution" in latest ||
            "unlinked" in latest
          ) {
            return;
          }
          continue;
        }
        break;
      }

      // Phase 2: reviewing -> reconcile when the review round seals.
      let watchChildReview: { readonly runId: string; readonly reviewId: string } | undefined;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(store.changes);
          while (true) {
            const result = yield* reconcileReviewingStageReview(runId, reviewId);
            if (result.state === "done") {
              watchChildReview = result.watchChild;
              return;
            }
            yield* Effect.repeat(PubSub.take(changes), {
              until: (changed) => changed === runId,
            }).pipe(Effect.timeoutOption(STAGE_REVIEW_RECOVERY_EVERY));
          }
        }),
      );
      if (watchChildReview !== undefined) {
        yield* watchStageReview(watchChildReview.runId, watchChildReview.reviewId);
      }
    });

    const fiber = yield* supervise.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Discussion stage review watcher failed", cause).pipe(
              Effect.annotateLogs({ runId, reviewId }),
            ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (stageReviewWatchers.get(key) === fiber) {
            stageReviewWatchers.delete(key);
          }
        }),
      ),
      Effect.forkIn(scope),
    );
    stageReviewWatchers.set(key, fiber);
  });
  const recoverOrphanedStageReviewIntents = Effect.gen(function* () {
    const intents = yield* readLaunchIntents(DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX);
    for (const { key, intent } of intents) {
      if (Option.isNone(threadManagement)) continue;
      const launchLockKey = `${intent.runId}\0${intent.idempotencyKey}`;
      if (activeLaunchIntents.has(key)) continue;
      // Atomically try the per-key lock without blocking so an in-flight launch on one discussion
      // can never stall another discussion's recovery or active watcher re-attachment, while still
      // serializing recovery against overlapping same-key launches under `discussionImplLaunches`.
      const recoveredOption = yield* discussionImplLaunches.tryWithLock(
        launchLockKey,
        Effect.gen(function* () {
          if (activeLaunchIntents.has(key)) return null;
          const currentRaw = yield* keyValues
            .get(key)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          if (currentRaw === undefined) return null;
          const decodedCurrent = decodeStageReviewLaunchIntent(currentRaw);
          if (Option.isNone(decodedCurrent)) {
            yield* discussionUpdates.withLock(
              intent.runId,
              keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            return null;
          }
          const currentIntent = decodedCurrent.value;
          // Re-verify deterministic derived identities before acting on any stored intent row.
          const expectedKeyHash = yield* digest.digestHex(
            Digest.sha256,
            new TextEncoder().encode(`${currentIntent.runId}\0${currentIntent.idempotencyKey}`),
          );
          const expectedKey = `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${currentIntent.runId}:${expectedKeyHash}`;
          const expectedDerived = discussionImplementationDerivedIds(expectedKeyHash);
          if (
            key !== expectedKey ||
            currentIntent.expectedThreadId !== expectedDerived.threadId ||
            currentIntent.messageId !== expectedDerived.messageId ||
            (currentIntent.stageReviewId !== undefined &&
              currentIntent.stageReviewId !== expectedDerived.stageReviewId)
          ) {
            yield* discussionUpdates.withLock(
              currentIntent.runId,
              keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            return null;
          }
          // Refuse automatic recovery for legacy fingerprintless intents or any fingerprint
          // mismatch against the persisted idempotency / baseline record so a conflicting retry
          // can never hijack recovery for an earlier run with the same deterministic messageId.
          const baselineKeyForIntent = `${DISCUSSION_IMPL_BASELINE_KEY_PREFIX}${currentIntent.runId}:${expectedKeyHash}`;
          if (currentIntent.requestFingerprint === undefined) {
            // Preserve a fail-closed baseline marker before deleting a legacy fingerprintless
            // intent so later same-key retries cannot reconstruct a fresh authorization baseline.
            yield* discussionUpdates.withLock(
              currentIntent.runId,
              Effect.gen(function* () {
                const existingLegacyBaseline = yield* keyValues
                  .get(baselineKeyForIntent)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                if (existingLegacyBaseline === undefined) {
                  yield* keyValues
                    .set(
                      baselineKeyForIntent,
                      WorkflowStore.jsonText(
                        encodeDiscussionImplLaunchBaseline({
                          discussionExecutionId: currentIntent.discussionExecutionId,
                          initialImplStepSeq: currentIntent.initialImplStepSeq ?? 0,
                          continueWasLinked: currentIntent.continueWasLinked ?? false,
                        }),
                      ),
                    )
                    .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                }
                yield* keyValues
                  .delete(key)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
              }),
            );
            return null;
          }
          const intentFingerprint = currentIntent.requestFingerprint;
          const idempotencyKeyForIntent = `${DISCUSSION_IMPL_IDEMPOTENCY_KEY_PREFIX}${currentIntent.runId}:${expectedKeyHash}`;
          const rawStoredFp = yield* keyValues
            .get(idempotencyKeyForIntent)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          const storedFp =
            rawStoredFp === undefined ? undefined : decodeStoredFingerprint(rawStoredFp);
          const rawBaselineForIntent = yield* keyValues
            .get(baselineKeyForIntent)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          const baselineForIntent =
            rawBaselineForIntent === undefined
              ? undefined
              : Option.getOrUndefined(decodeDiscussionImplLaunchBaseline(rawBaselineForIntent));
          if (
            storedFp === undefined ||
            storedFp !== intentFingerprint ||
            (baselineForIntent?.requestFingerprint !== undefined &&
              baselineForIntent.requestFingerprint !== intentFingerprint)
          ) {
            yield* discussionUpdates.withLock(
              currentIntent.runId,
              keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            return null;
          }
          const targetThreadId = currentIntent.continueThreadId ?? currentIntent.expectedThreadId;
          const shellResult = yield* Effect.result(
            threadManagement.value
              .getThreadShell(targetThreadId)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
          );
          if (Result.isFailure(shellResult)) return null;
          const shell = shellResult.success;
          let matchedRun: {
            readonly id: RunId;
            readonly status: string;
            readonly workspacePreparation?: unknown;
          } | null = null;
          if (shell !== null) {
            const recordsResult = yield* Effect.result(
              threadManagement.value
                .getThreadRecords(targetThreadId, ["runs", "messages"], {
                  messageIds: [currentIntent.messageId as MessageId],
                })
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            if (Result.isFailure(recordsResult)) return null;
            matchedRun =
              resolveRunByMessageId(recordsResult.success, currentIntent.messageId as MessageId) ??
              null;
          }
          const outcome = yield* discussionUpdates.withLock(
            currentIntent.runId,
            Effect.gen(function* () {
              if (activeLaunchIntents.has(key)) return null;
              const row = yield* store.run(currentIntent.runId);
              if (matchedRun === null || row === undefined) {
                yield* keyValues
                  .delete(key)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                return null;
              }
              const latestRawBaseline = yield* keyValues
                .get(baselineKeyForIntent)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
              const latestBaseline =
                latestRawBaseline === undefined
                  ? undefined
                  : Option.getOrUndefined(decodeDiscussionImplLaunchBaseline(latestRawBaseline));
              const expectedExecutionId =
                latestBaseline?.discussionExecutionId ?? currentIntent.discussionExecutionId;
              const expectedInitialImplStepSeq =
                latestBaseline?.initialImplStepSeq ?? currentIntent.initialImplStepSeq ?? 0;
              const expectedContinueWasLinked =
                latestBaseline?.continueWasLinked ??
                currentIntent.continueWasLinked ??
                currentIntent.continueThreadId !== undefined;
              // Backfill durable baseline for upgraded fingerprinted intents BEFORE deleting the
              // temporary intent so later same-key retries keep the original unlink/execution baseline.
              if (latestBaseline === undefined) {
                yield* keyValues
                  .set(
                    baselineKeyForIntent,
                    WorkflowStore.jsonText(
                      encodeDiscussionImplLaunchBaseline({
                        discussionExecutionId: expectedExecutionId,
                        initialImplStepSeq: expectedInitialImplStepSeq,
                        continueWasLinked: expectedContinueWasLinked,
                        requestFingerprint: intentFingerprint,
                      }),
                    ),
                  )
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
              }
              const executionId = yield* store.discussionExecutionId(currentIntent.runId);
              if (
                row.ended_at !== null ||
                row.status === "paused" ||
                isDiscussionArchived(toRun(row)) ||
                executionId !== expectedExecutionId
              ) {
                yield* keyValues
                  .delete(key)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                return null;
              }
              const steps = yield* store.steps(currentIntent.runId);
              const existingLinks = resolveDiscussionImplementations(
                steps
                  .filter((step) => step.name.startsWith("impl-"))
                  .map(({ name, status, result_json }) => ({
                    name,
                    status,
                    result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                  })),
              );
              const unlinkedAfterStart = hasUnlinkForThreadSince(
                steps,
                targetThreadId,
                expectedInitialImplStepSeq,
              );
              if (
                unlinkedAfterStart ||
                (currentIntent.continueThreadId !== undefined &&
                  expectedContinueWasLinked &&
                  !existingLinks.some((item) => item.threadId === currentIntent.continueThreadId))
              ) {
                yield* keyValues
                  .delete(key)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
                return null;
              }
              const now = yield* nowIsoTimestamp;
              if (
                !existingLinks.some(
                  (item) => item.threadId === targetThreadId && item.turn === currentIntent.turn,
                )
              ) {
                const nextSeq = nextDiscussionImplementationSeq(steps);
                const recoveredLink: DiscussionImplementationLink = {
                  threadId: targetThreadId,
                  turn: currentIntent.turn,
                  ...(currentIntent.label === undefined ? {} : { label: currentIntent.label }),
                  ...(currentIntent.member === undefined ? {} : { member: currentIntent.member }),
                  linkedAt: now,
                };
                yield* store.recordDiscussionChange(
                  currentIntent.runId,
                  discussionImplStep(nextSeq),
                  recoveredLink,
                );
              }
              const refreshedSteps = yield* store.steps(currentIntent.runId);
              if (currentIntent.resolveStageReviewId !== undefined) {
                const prior = stageReviewsOf(refreshedSteps).find(
                  (item) => item.reviewId === currentIntent.resolveStageReviewId,
                );
                if (prior !== undefined && prior.status === "awaiting_confirmation") {
                  const priorStop = yield* readStageReviewChainStop(
                    currentIntent.runId,
                    stageReviewRootId(prior),
                  );
                  if (priorStop !== undefined) {
                    yield* recordStageReviewLocked(currentIntent.runId, {
                      ...prior,
                      status: "cancelled",
                      reasonCode: priorStop.reasonCode,
                      reason: priorStop.reason,
                      updatedAt: now,
                    });
                  } else {
                    yield* recordStageReviewLocked(currentIntent.runId, {
                      ...prior,
                      status: "completed",
                      resolution: "continued",
                      continuedByIdempotencyKey: currentIntent.idempotencyKey,
                      updatedAt: now,
                    });
                  }
                }
              }
              let armed: string | undefined;
              if (
                currentIntent.stageReview !== undefined &&
                currentIntent.stageReviewId !== undefined &&
                shell !== null &&
                shell.archivedAt === null
              ) {
                const postResolveReviews = stageReviewsOf(yield* store.steps(currentIntent.runId));
                const existingReview = postResolveReviews.find(
                  (item) => item.reviewId === currentIntent.stageReviewId,
                );
                const hasConflicting = postResolveReviews.some(
                  (item) =>
                    (item.status === "armed" || item.status === "reviewing") &&
                    item.reviewId !== currentIntent.stageReviewId,
                );
                const maxAutoRevisions = currentIntent.stageReview.maxAutoRevisions ?? 0;
                const chainStopped =
                  (yield* readStageReviewChainStop(
                    currentIntent.runId,
                    currentIntent.stageReviewId,
                  )) !== undefined ||
                  (currentIntent.resolveStageReviewId !== undefined &&
                    (yield* readStageReviewChainStop(
                      currentIntent.runId,
                      stageReviewRootId(
                        postResolveReviews.find(
                          (item) => item.reviewId === currentIntent.resolveStageReviewId,
                        ) ?? { reviewId: currentIntent.resolveStageReviewId },
                      ),
                    )) !== undefined);
                if (existingReview === undefined && !hasConflicting && !chainStopped) {
                  let autoAuthReady = true;
                  if (maxAutoRevisions > 0) {
                    if (
                      currentIntent.project !== undefined &&
                      currentIntent.runtimeMode !== undefined &&
                      currentIntent.interactionMode !== undefined &&
                      currentIntent.modelSelection !== undefined
                    ) {
                      const expectedWorkspace: "worktree" | "root" =
                        currentIntent.continueThreadId !== undefined
                          ? currentIntent.expectedWorktreePath === null
                            ? "root"
                            : "worktree"
                          : (currentIntent.workspace ?? "worktree");
                      if (currentIntent.expectedWorkspaceRoot === undefined) {
                        autoAuthReady = false;
                      } else {
                        const confirmedMember =
                          currentIntent.member ??
                          resolveConfirmedDiscussionImplementerMember(
                            existingLinks,
                            targetThreadId,
                          );
                        yield* persistStageReviewAutoAuthFromBaseline({
                          runId: currentIntent.runId,
                          rootReviewId: currentIntent.stageReviewId,
                          discussionExecutionId: expectedExecutionId,
                          project: currentIntent.project,
                          threadId: targetThreadId,
                          workspace: expectedWorkspace,
                          ...(currentIntent.expectedWorktreePath === undefined
                            ? {}
                            : { expectedWorktreePath: currentIntent.expectedWorktreePath }),
                          expectedWorkspaceRoot: currentIntent.expectedWorkspaceRoot,
                          modelSelection: currentIntent.modelSelection,
                          runtimeMode: currentIntent.runtimeMode,
                          interactionMode: currentIntent.interactionMode,
                          maxAutoRevisions:
                            maxAutoRevisions as DiscussionStageReviewMaxAutoRevisions,
                          ...(currentIntent.authSessionId !== undefined &&
                          currentIntent.authSubject !== undefined
                            ? {
                                callerAuth: {
                                  sessionId: currentIntent.authSessionId,
                                  subject: currentIntent.authSubject,
                                },
                              }
                            : {}),
                          label: currentIntent.label,
                          member: confirmedMember,
                        });
                      }
                    } else {
                      // Legacy pre-immutable-baseline intent cannot prove original mode/model.
                      autoAuthReady = false;
                    }
                  }
                  const effectiveMaxAuto = autoAuthReady ? maxAutoRevisions : 0;
                  yield* recordStageReviewLocked(currentIntent.runId, {
                    reviewId: currentIntent.stageReviewId,
                    ...(effectiveMaxAuto > 0 ? { rootReviewId: currentIntent.stageReviewId } : {}),
                    threadId: targetThreadId,
                    implementationRunId: matchedRun.id,
                    stage: currentIntent.stageReview.stage?.trim() || "Stage review",
                    ...(currentIntent.stageReview.focus === undefined
                      ? {}
                      : { focus: currentIntent.stageReview.focus }),
                    followUps:
                      currentIntent.stageReview.followUps ??
                      DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
                    ...(currentIntent.stageReview.autoSummarize === undefined
                      ? {}
                      : { autoSummarize: currentIntent.stageReview.autoSummarize }),
                    ...(effectiveMaxAuto > 0
                      ? {
                          maxAutoRevisions:
                            effectiveMaxAuto as DiscussionStageReviewMaxAutoRevisions,
                          autoRevisionCount: 0,
                        }
                      : {}),
                    discussionExecutionId: expectedExecutionId,
                    status: "armed",
                    createdAt: now,
                    updatedAt: now,
                  });
                  armed = currentIntent.stageReviewId;
                } else if (
                  existingReview !== undefined &&
                  (existingReview.status === "armed" || existingReview.status === "reviewing")
                ) {
                  armed = existingReview.reviewId;
                }
              }
              const prepare =
                matchedRun.status === "preparing" &&
                matchedRun.workspacePreparation !== undefined &&
                Option.isSome(threadLaunch)
                  ? {
                      commandId: expectedDerived.commandId,
                      threadId: targetThreadId,
                      runId: matchedRun.id,
                    }
                  : undefined;
              // Keep the durable intent persisted until `prepareRun` completes so a hot-reload or
              // interruption before scheduling still retains recovery proof for the preparing run.
              if (prepare === undefined) {
                yield* keyValues
                  .delete(key)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
              }
              return {
                runId: currentIntent.runId,
                armedReviewId: armed,
                prepare,
              };
            }),
          );
          if (outcome?.prepare !== undefined && Option.isSome(threadLaunch)) {
            yield* threadLaunch.value
              .prepareRun({
                commandId: CommandId.make(
                  `${outcome.prepare.commandId}:prepare:${yield* random.uuidV4()}`,
                ),
                threadId: outcome.prepare.threadId,
                runId: outcome.prepare.runId,
              })
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
            yield* discussionUpdates.withLock(
              currentIntent.runId,
              keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
          }
          return outcome;
        }),
      );
      const recovered = Option.getOrElse(recoveredOption, () => null);
      if (recovered?.armedReviewId !== undefined) {
        yield* watchStageReview(recovered.runId, recovered.armedReviewId);
      }
    }
  });
  const recoverOrphanedAutoReviseIntents = Effect.gen(function* () {
    const rows = yield* keyValues
      .list(DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const row of rows) {
      const decoded = decodeStageReviewAutoReviseIntent(row.valueJson);
      if (Option.isNone(decoded)) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        continue;
      }
      const intent = decoded.value;
      const watcherKey = stageReviewAutoReviseWatcherKey(intent.runId, intent.parentReviewId);
      if (stageReviewWatchers.has(watcherKey)) continue;
      let childToWatch: { readonly runId: string; readonly reviewId: string } | undefined;
      const fiber = yield* executeStageReviewAutoReviseIntent(row.key, {
        nonBlocking: true,
      }).pipe(
        Effect.tap((outcome) =>
          Effect.sync(() => {
            childToWatch = outcome.watchChild;
          }),
        ),
        Effect.asVoid,
        Effect.ensuring(
          Effect.sync(() => {
            if (stageReviewWatchers.get(watcherKey) === fiber) {
              stageReviewWatchers.delete(watcherKey);
            }
          }),
        ),
        Effect.forkIn(scope),
      );
      stageReviewWatchers.set(watcherKey, fiber);
      const exit = yield* Fiber.await(fiber);
      if (Exit.isSuccess(exit) && childToWatch !== undefined) {
        yield* watchStageReview(childToWatch.runId, childToWatch.reviewId);
      }
    }
  });
  const assertRootWorkspaceAvailable = Effect.fn("WorkflowEngine.assertRootWorkspaceAvailable")(
    function* (params: {
      readonly runId: string;
      readonly discussionProject: string;
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly resumingAutopilotId?: string | undefined;
    }) {
      const normalizedTargetRoot = normalizeWorkspaceRootLockKey(params.workspaceRoot);
      const isSameRootProject = Effect.fnUntraced(function* (otherProject: string) {
        if (otherProject === params.discussionProject) return true;
        const otherResolved = yield* Effect.result(
          resolveDiscussionProjectWorkspace(otherProject).pipe(provideDiscussionImplServices),
        );
        if (Result.isFailure(otherResolved)) {
          if (otherResolved.failure.retryable === true) {
            return yield* new WorkflowInputError({
              problem:
                "Could not verify whether another Discussion Autopilot shares this project root workspace. Retry in a moment or use an isolated worktree.",
            });
          }
          return false;
        }
        return (
          otherResolved.success.projectId === params.projectId ||
          (otherResolved.success.workspaceRoot !== undefined &&
            normalizeWorkspaceRootLockKey(otherResolved.success.workspaceRoot) ===
              normalizedTargetRoot)
        );
      });

      const candidateRunIds = yield* store.nonTerminalAutopilotDiscussionRunIds;
      for (const otherRunId of candidateRunIds) {
        const otherRow = yield* store.run(otherRunId);
        if (otherRow === undefined || otherRow.ended_at !== null || otherRow.input_json === null) {
          continue;
        }
        const otherSteps = yield* store.steps(otherRunId);
        const otherAp = autopilotOf(otherSteps);
        if (otherAp === null || otherAp.implementer.workspace !== "root") continue;
        if (otherAp.status === "stopped" || otherAp.status === "delivered") continue;
        if (
          otherRunId === params.runId &&
          params.resumingAutopilotId !== undefined &&
          otherAp.autopilotId === params.resumingAutopilotId
        ) {
          continue;
        }
        const otherDisc = decodeDiscussion(WorkflowStore.jsonValue(otherRow.input_json));
        if (Option.isNone(otherDisc)) continue;
        if (!(yield* isSameRootProject(otherDisc.value.project))) continue;

        if (isDiscussionAutopilotActive(otherAp)) {
          return yield* new WorkflowInputError({
            problem:
              "Another Discussion Autopilot is already running in the shared project root workspace for this project. Use an isolated worktree or stop the other autopilot first.",
          });
        }
        // Keep shared root occupied while a paused autopilot's implementation run/cohort is still actively executing.
        if (otherAp.status === "paused" && otherAp.activeThreadId !== undefined) {
          const otherReviews = stageReviewsOf(otherSteps);
          const otherActiveRev =
            otherAp.activeReviewId === undefined
              ? undefined
              : otherReviews.find((item) => item.reviewId === otherAp.activeReviewId);
          const anchorRunId = otherActiveRev?.implementationRunId ?? otherActiveRev?.settledRunId;
          let stillExecuting = false;
          if (anchorRunId !== undefined && otherActiveRev !== undefined) {
            const cohort = yield* inspectStageReviewCohortState({
              threadId: otherAp.activeThreadId,
              implementationRunId: anchorRunId,
              reviewId: otherActiveRev.reviewId,
              skipCache: true,
            });
            if (!cohort.ok) {
              if (cohort.kind === "transient_error") {
                return yield* new WorkflowInputError({
                  problem:
                    "Could not verify whether a paused Discussion Autopilot in this shared project root workspace has finished executing. Retry in a moment or use an isolated worktree.",
                });
              }
            } else if (cohort.hasLiveCohortWork) {
              stillExecuting = true;
            }
          } else if (Option.isSome(threadManagement)) {
            const recsResult = yield* Effect.result(
              threadManagement.value
                .getThreadRecords(otherAp.activeThreadId, ["runs"])
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            if (Result.isFailure(recsResult)) {
              if (!isProjectionThreadNotFoundCause(recsResult.failure)) {
                return yield* new WorkflowInputError({
                  problem:
                    "Could not verify whether a paused Discussion Autopilot in this shared project root workspace has finished executing. Retry in a moment or use an isolated worktree.",
                });
              }
            } else if (
              recsResult.success.runs.some(
                (run) =>
                  run.status === "preparing" ||
                  run.status === "starting" ||
                  run.status === "running" ||
                  run.status === "queued" ||
                  run.status === "waiting",
              )
            ) {
              stillExecuting = true;
            }
          }
          if (stillExecuting) {
            return yield* new WorkflowInputError({
              problem:
                "Another paused Discussion Autopilot still has an active implementation running in the shared project root workspace for this project. Use an isolated worktree or wait for/stop it first.",
            });
          }
        }
      }

      // Also block shared root while a stopped autopilot still has cleanupPending: true.
      const stopRows = yield* keyValues
        .list(DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      for (const row of stopRows) {
        const decodedStop = decodeAutopilotStop(row.valueJson);
        if (Option.isNone(decodedStop) || decodedStop.value.cleanupPending !== true) continue;
        const stopRec = decodedStop.value;
        if (
          stopRec.runId === params.runId &&
          params.resumingAutopilotId !== undefined &&
          stopRec.autopilotId === params.resumingAutopilotId
        ) {
          continue;
        }
        const stopAuth = yield* readAutopilotAuth(stopRec.runId, stopRec.autopilotId);
        let isSameRootStop = false;
        if (stopRec.workspace !== undefined) {
          // The marker carries its own workspace, so this holds even after its discussion is deleted.
          if (stopRec.workspace !== "root") continue;
          isSameRootStop =
            (stopRec.workspaceRoot !== undefined &&
              normalizeWorkspaceRootLockKey(stopRec.workspaceRoot) === normalizedTargetRoot) ||
            (stopRec.discussionProject !== undefined &&
              (yield* isSameRootProject(stopRec.discussionProject)));
        } else if (stopAuth !== undefined) {
          if (stopAuth.workspace !== "root") continue;
          isSameRootStop =
            stopAuth.project === params.projectId ||
            normalizeWorkspaceRootLockKey(stopAuth.workspaceRoot) === normalizedTargetRoot;
        } else if (
          stopRec.pendingDispatches?.some(
            (pd) =>
              pd.workspace === "root" &&
              (pd.projectId === params.projectId ||
                (pd.workspaceRoot !== undefined &&
                  normalizeWorkspaceRootLockKey(pd.workspaceRoot) === normalizedTargetRoot)),
          )
        ) {
          isSameRootStop = true;
        } else {
          const stopRunRow = yield* store.run(stopRec.runId);
          if (stopRunRow?.input_json == null) continue;
          const stopSteps = yield* store.steps(stopRec.runId);
          const stopAp = autopilotOf(stopSteps);
          if (stopAp !== null && stopAp.implementer.workspace !== "root") continue;
          const stopDisc = decodeDiscussion(WorkflowStore.jsonValue(stopRunRow.input_json));
          if (Option.isSome(stopDisc)) {
            isSameRootStop = yield* isSameRootProject(stopDisc.value.project);
          }
        }
        if (isSameRootStop) {
          return yield* new WorkflowInputError({
            problem:
              "A stopped Discussion Autopilot in this shared project root workspace is still finishing emergency stop cleanup. Wait a moment or use an isolated worktree.",
          });
        }
      }

      // Also block shared root while ANY other autopilot holds a durable pending-dispatch record
      // (covering pre-commit launch/revise/collect crashes or in-flight dispatches across all states).
      const pendingDispatchRows = yield* keyValues
        .list(DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      for (const row of pendingDispatchRows) {
        const decodedDispatch = decodeAutopilotPendingDispatch(row.valueJson);
        if (Option.isNone(decodedDispatch)) continue;
        const pd = decodedDispatch.value;
        if (pd.workspace !== "root") continue;
        if (
          pd.runId === params.runId &&
          params.resumingAutopilotId !== undefined &&
          pd.autopilotId === params.resumingAutopilotId
        ) {
          continue;
        }
        const sameRootDispatch =
          pd.projectId === params.projectId ||
          (pd.workspaceRoot !== undefined &&
            normalizeWorkspaceRootLockKey(pd.workspaceRoot) === normalizedTargetRoot) ||
          (pd.workspaceRoot === undefined && (yield* isSameRootProject(pd.projectId)));
        if (sameRootDispatch) {
          return yield* new WorkflowInputError({
            problem:
              "Another Discussion Autopilot has a pending implementation dispatch in this shared project root workspace. Wait a moment or use an isolated worktree.",
          });
        }
      }
    },
  );
  const verifyAutopilotCallerAuth = Effect.fn("WorkflowEngine.verifyAutopilotCallerAuth")(
    function* (callerAuth: StageReviewCallerAuthorization | undefined) {
      if (Option.isNone(authSessions) || callerAuth === undefined) {
        return yield* new WorkflowInputError({
          problem: "Discussion Autopilot requires an authenticated session.",
        });
      }
      if (!callerAuth.scopes.includes(AuthOrchestrationOperateScope)) {
        return yield* new WorkflowInputError({
          problem: "Orchestration operate permission is required for Discussion Autopilot.",
        });
      }
      const sessionResult = yield* Effect.result(
        authSessions.value
          .getById({ sessionId: callerAuth.sessionId })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(sessionResult)) {
        return yield* new WorkflowInputError({
          problem: "Could not verify initiating session authorization.",
        });
      }
      const sessionRefusal = stageRevisionSessionRefusal(
        Option.getOrUndefined(sessionResult.success),
        yield* DateTime.now,
        Option.getOrUndefined(serverConfig),
      );
      if (sessionRefusal !== undefined) {
        return yield* new WorkflowInputError({ problem: sessionRefusal });
      }
      return callerAuth;
    },
  );
  const validateAutopilotPreflight = Effect.fn("WorkflowEngine.validateAutopilotPreflight")(
    function* (params: {
      readonly runId: string;
      readonly discussion: DiscussionInput;
      readonly steps: ReadonlyArray<WorkflowStore.StepRow>;
      readonly implementer: DiscussionAutopilotImplementerConfig;
      readonly callerAuth: StageReviewCallerAuthorization | undefined;
    }) {
      const verifiedCallerAuth = yield* verifyAutopilotCallerAuth(params.callerAuth);
      if (Option.isSome(managedPolicy)) {
        const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
        if (ceiling !== undefined && isRuntimeModeAbove(params.implementer.runtimeMode, ceiling)) {
          return yield* new WorkflowInputError({
            problem: "Administrator runtime mode limit does not permit this execution mode.",
          });
        }
      }
      const roster = discussionRoster(params.discussion, params.steps);
      if (roster.activeMembers.length === 0) {
        return yield* new WorkflowInputError({
          problem: "Discussion has no active members available for Autopilot.",
        });
      }
      const resolvedProject = yield* resolveDiscussionProjectWorkspace(
        params.discussion.project,
      ).pipe(
        provideDiscussionImplServices,
        Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
      );
      if (resolvedProject.workspaceRoot === undefined) {
        return yield* new WorkflowInputError({
          problem: "Discussion Autopilot requires a project with a local workspace root.",
        });
      }
      const repoLayout = yield* inspectWorkspaceRepoLayout(resolvedProject.projectId).pipe(
        provideDiscussionImplServices,
      );
      if (repoLayout !== "single") {
        return yield* new WorkflowInputError({
          problem:
            repoLayout === "multi"
              ? "Discussion Autopilot requires a single Git repository project."
              : "Could not verify single Git repository layout for this project.",
        });
      }
      if (Option.isSome(checkpointStore)) {
        const isGit = yield* Effect.result(
          checkpointStore.value
            .isGitRepository(resolvedProject.workspaceRoot)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(isGit) || !isGit.success) {
          return yield* new WorkflowInputError({
            problem: "Discussion Autopilot requires a Git repository workspace.",
          });
        }
      }

      let resolvedContinueThreadId: ThreadId | undefined;
      let resolvedWorkspace: "worktree" | "root" = params.implementer.workspace;
      let expectedWorktreePath: string | null | undefined =
        params.implementer.workspace === "root" ? null : undefined;
      let resolvedRuntimeMode: RuntimeMode = params.implementer.runtimeMode;
      let resolvedInteractionMode: ProviderInteractionMode = "default";
      let resolvedModelSelection: ModelSelection | undefined = params.implementer.modelSelection;
      let resolvedMember: number | undefined = params.implementer.member;
      let resolvedLabel: string | undefined;

      if (params.implementer.continueThreadId !== undefined) {
        if (Option.isNone(threadManagement)) {
          return yield* new WorkflowInputError({
            problem: "Thread management service is unavailable.",
          });
        }
        const continueThreadId = params.implementer.continueThreadId;
        const linkedImpls = resolveDiscussionImplementations(
          params.steps
            .filter((step) => step.name.startsWith("impl-"))
            .map(({ name, status, result_json }) => ({
              name,
              status,
              result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
            })),
        );
        const linkedImpl = linkedImpls.findLast((item) => item.threadId === continueThreadId);
        if (linkedImpl === undefined) {
          return yield* new WorkflowInputError({
            problem: "Choose an implementation thread linked to this discussion.",
          });
        }
        const continueShellResult = yield* Effect.result(
          threadManagement.value
            .getThreadShell(continueThreadId)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(continueShellResult) || continueShellResult.success === null) {
          return yield* new WorkflowInputError({
            problem: "Could not verify the target implementation thread for Discussion Autopilot.",
          });
        }
        const continueShell = continueShellResult.success;
        if (continueShell.archivedAt !== null || continueShell.deletedAt !== null) {
          return yield* new WorkflowInputError({
            problem: "The selected implementation thread was archived or deleted.",
          });
        }
        if (continueShell.settledOverride === "settled") {
          return yield* new WorkflowInputError({
            problem: "The selected implementation thread was settled by the user.",
          });
        }
        if (continueShell.projectId !== resolvedProject.projectId) {
          return yield* new WorkflowInputError({
            problem: "The selected implementation thread belongs to a different project.",
          });
        }
        if (continueShell.worktreePath !== null && continueShell.worktreePath.trim().length === 0) {
          return yield* new WorkflowInputError({
            problem: "Could not verify the target implementation worktree path.",
          });
        }
        const freshImplStepsExit = yield* Effect.exit(stepsByPrefix(params.runId, "impl-"));
        if (Exit.isFailure(freshImplStepsExit)) {
          if (Cause.hasInterruptsOnly(freshImplStepsExit.cause)) {
            return yield* Effect.interrupt;
          }
          return yield* new WorkflowInputError({
            problem:
              "Could not verify whether this implementation thread is still linked to the discussion.",
          });
        }
        const freshDecodedImplSteps = freshImplStepsExit.value
          .filter((step) => step.name.startsWith("impl-"))
          .map(({ name, status, result_json }) => ({
            name,
            status,
            result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          }));
        const freshLinkedImpl = resolveDiscussionImplementations(freshDecodedImplSteps).findLast(
          (item) => item.threadId === continueThreadId,
        );
        if (freshLinkedImpl === undefined) {
          return yield* new WorkflowInputError({
            problem: "This implementation thread is no longer linked to the discussion.",
          });
        }
        const hadHistoricalWorktree = freshDecodedImplSteps.some(
          (step) =>
            /^impl-\d+$/.test(step.name) &&
            step.status === "completed" &&
            typeof step.result === "object" &&
            step.result !== null &&
            "threadId" in step.result &&
            step.result.threadId === continueThreadId &&
            "workspace" in step.result &&
            step.result.workspace === "worktree",
        );
        if (continueShell.worktreePath === null) {
          const effectiveContinueWorkspace =
            hadHistoricalWorktree ||
            freshLinkedImpl.workspace === "worktree" ||
            linkedImpl.workspace === "worktree"
              ? ("worktree" as const)
              : (freshLinkedImpl.workspace ?? linkedImpl.workspace);
          if (effectiveContinueWorkspace === "worktree") {
            return yield* new WorkflowInputError({
              problem:
                "This implementation thread's worktree was removed. Start a new Autopilot thread instead of continuing in the project root.",
            });
          }
          const threadBranch = continueShell.branch?.trim() || null;
          if (threadBranch !== null && Option.isSome(gitVcsDriver)) {
            const rootBranchRes = yield* gitVcsDriver.value
              .execute({
                operation: "DiscussionAutopilot.checkRootBranchForContinue",
                cwd: resolvedProject.workspaceRoot,
                args: ["symbolic-ref", "--quiet", "HEAD"],
                allowNonZeroExit: true,
                timeoutMs: 15_000,
              })
              .pipe(
                Effect.provideService(SqlClient.SafeIntegers, false),
                Effect.orElseSucceed(() => null),
              );
            const rootBranch =
              rootBranchRes !== null && rootBranchRes.exitCode === 0
                ? rootBranchRes.stdout.trim().replace(/^refs\/heads\//, "")
                : null;
            if (rootBranch !== threadBranch) {
              return yield* new WorkflowInputError({
                problem:
                  "This implementation thread's worktree was removed and its branch is not checked out in the project workspace. Start a new Autopilot thread instead.",
              });
            }
          }
        }
        if (continueShell.latestRunId === null) {
          return yield* new WorkflowInputError({
            problem:
              "The selected implementation thread has no run history yet; wait for its first run or start a new Autopilot thread.",
          });
        }
        if (Option.isSome(managedPolicy)) {
          const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
          if (ceiling !== undefined && isRuntimeModeAbove(continueShell.runtimeMode, ceiling)) {
            return yield* new WorkflowInputError({
              problem: "Administrator runtime mode limit does not permit this execution mode.",
            });
          }
        }
        resolvedContinueThreadId = continueThreadId;
        resolvedWorkspace = continueShell.worktreePath === null ? "root" : "worktree";
        expectedWorktreePath = continueShell.worktreePath;
        resolvedRuntimeMode = continueShell.runtimeMode;
        resolvedInteractionMode = continueShell.interactionMode;
        resolvedModelSelection = continueShell.modelSelection;
        resolvedMember = resolveConfirmedDiscussionImplementerMember(linkedImpls, continueThreadId);
        resolvedLabel =
          linkedImpl.label ??
          (resolvedMember !== undefined ? roster.participants[resolvedMember]?.name : undefined);
      } else {
        if (resolvedMember !== undefined) {
          const participant = roster.participants[resolvedMember];
          if (participant === undefined) {
            return yield* new WorkflowInputError({
              problem: "Choose an implementer member belonging to this discussion.",
            });
          }
          resolvedLabel = participant.name;
          if (resolvedModelSelection === undefined) {
            resolvedModelSelection = {
              instanceId: participant.instanceId,
              model: participant.model,
              ...(participant.options === undefined ? {} : { options: participant.options }),
            };
          }
        }
        if (resolvedModelSelection === undefined) {
          return yield* new WorkflowInputError({
            problem: "Choose an implementer member or model for Discussion Autopilot.",
          });
        }
      }

      const rawDiscussionBaseRef = params.discussion.baseRef?.trim() || undefined;
      // Only Git decides what a commit OID is (and its object format); a 40/64-hex string alone is not proof.
      let initialBaseRef: string | undefined;
      let startBranch: string | undefined;
      let deliveryCompareBase: string | undefined;
      let deliveryCompareRef: string | undefined;
      if (Option.isSome(gitVcsDriver)) {
        const git = gitVcsDriver.value;
        const resolveOid = (cwd: string, ref: string) =>
          git
            .execute({
              operation: "DiscussionAutopilot.readInitialBaseRef",
              cwd,
              args: ["rev-parse", "--verify", `${ref}^{commit}`],
              allowNonZeroExit: true,
              timeoutMs: 15_000,
            })
            .pipe(
              Effect.provideService(SqlClient.SafeIntegers, false),
              Effect.map((res) => {
                const trimmed = res.exitCode === 0 ? res.stdout.trim() : "";
                return isGitCommitOid(trimmed) ? trimmed : undefined;
              }),
              Effect.orElseSucceed(() => undefined),
            );
        const resolveMergeBase = (cwd: string, left: string, right: string) =>
          git
            .execute({
              operation: "DiscussionAutopilot.readMergeBase",
              cwd,
              args: ["merge-base", left, right],
              allowNonZeroExit: true,
              timeoutMs: 15_000,
            })
            .pipe(
              Effect.provideService(SqlClient.SafeIntegers, false),
              Effect.map((res) => {
                const trimmed = res.exitCode === 0 ? res.stdout.trim() : "";
                return isGitCommitOid(trimmed) ? trimmed : undefined;
              }),
              Effect.orElseSucceed(() => undefined),
            );
        if (resolvedContinueThreadId !== undefined) {
          let worktreeHeadOid: string | undefined;
          if (typeof expectedWorktreePath === "string") {
            worktreeHeadOid = yield* resolveOid(expectedWorktreePath, "HEAD");
            if (worktreeHeadOid === undefined) {
              return yield* new WorkflowInputError({
                problem: "Could not verify the target implementation worktree in Git.",
              });
            }
          }
          const priorAutopilotRecord = params.steps
            .filter((step) => step.name.startsWith("autopilot-") && step.result_json !== null)
            .map((step) =>
              Option.getOrUndefined(
                decodeAutopilotRecord(WorkflowStore.jsonValue(step.result_json!)),
              ),
            )
            .findLast(
              (record) =>
                record !== undefined &&
                record.activeThreadId === resolvedContinueThreadId &&
                isGitCommitOid(record.initialBaseRef),
            );
          if (priorAutopilotRecord?.initialBaseRef !== undefined) {
            initialBaseRef = yield* resolveOid(
              resolvedProject.workspaceRoot,
              priorAutopilotRecord.initialBaseRef,
            );
            startBranch = priorAutopilotRecord.startBranch;
            if (isGitCommitOid(priorAutopilotRecord.deliveryCompareBase)) {
              deliveryCompareBase = yield* resolveOid(
                resolvedProject.workspaceRoot,
                priorAutopilotRecord.deliveryCompareBase,
              );
              deliveryCompareRef = priorAutopilotRecord.deliveryCompareRef;
            }
          }
          if (initialBaseRef === undefined) {
            const priorReviewBase = stageReviewsOf(params.steps).find(
              (review) =>
                review.threadId === resolvedContinueThreadId &&
                isGitCommitOid(review.preparedCompareBase),
            )?.preparedCompareBase;
            if (typeof priorReviewBase === "string") {
              initialBaseRef = yield* resolveOid(resolvedProject.workspaceRoot, priorReviewBase);
            }
          }
          if (initialBaseRef === undefined && worktreeHeadOid !== undefined) {
            initialBaseRef = yield* resolveMergeBase(
              resolvedProject.workspaceRoot,
              "HEAD",
              worktreeHeadOid,
            );
            if (initialBaseRef === undefined) {
              return yield* new WorkflowInputError({
                problem:
                  "Could not determine the Git merge-base between the target worktree and project HEAD. Retry in a moment or start a new Autopilot worktree.",
              });
            }
          }
          if (deliveryCompareBase === undefined) {
            const startPoint = yield* resolveDiscussionImplementationStartPoint({
              workspaceRoot: resolvedProject.workspaceRoot,
              discussionBaseRef: rawDiscussionBaseRef,
            }).pipe(provideDiscussionImplServices);
            deliveryCompareRef = startPoint.deliveryCompareRef ?? undefined;
            if (worktreeHeadOid !== undefined && startPoint.deliveryCompareRef) {
              const targetHeadOid = yield* resolveOid(
                resolvedProject.workspaceRoot,
                `refs/heads/${startPoint.deliveryCompareRef}`,
              );
              deliveryCompareBase =
                targetHeadOid !== undefined
                  ? ((yield* resolveMergeBase(
                      resolvedProject.workspaceRoot,
                      targetHeadOid,
                      worktreeHeadOid,
                    )) ?? initialBaseRef)
                  : initialBaseRef;
            } else {
              deliveryCompareBase = initialBaseRef;
            }
          }
        } else {
          const requestedBaseRef =
            resolvedWorkspace === "worktree" ? params.implementer.baseRef?.trim() : undefined;
          const startPoint = yield* resolveDiscussionImplementationStartPoint({
            workspaceRoot: resolvedProject.workspaceRoot,
            discussionBaseRef: rawDiscussionBaseRef,
            ...(requestedBaseRef ? { baseRef: requestedBaseRef } : {}),
          }).pipe(provideDiscussionImplServices);
          if (
            requestedBaseRef !== undefined &&
            (startPoint.source === "unavailable" || startPoint.commitOid === null)
          ) {
            return yield* new WorkflowInputError({
              problem: "Selected start branch or commit could not be resolved in Git.",
            });
          }
          if (startPoint.commitOid !== null && isGitCommitOid(startPoint.commitOid)) {
            initialBaseRef = startPoint.commitOid;
            startBranch = startPoint.branch ?? undefined;
          }
          if (params.implementer.expectedStartOid !== undefined) {
            if (
              initialBaseRef === undefined ||
              initialBaseRef.toLowerCase() !==
                params.implementer.expectedStartOid.trim().toLowerCase()
            ) {
              return yield* new WorkflowInputError({
                problem: "Selected start branch moved since preview. Refresh and confirm again.",
              });
            }
          }
          const explicitDelivery = params.implementer.deliveryCompareBase?.trim();
          if (explicitDelivery) {
            // Check refs/heads/<raw> first so a literal branch named `refs/heads/main` is not mangled.
            const directDeliveryOid = yield* resolveOid(
              resolvedProject.workspaceRoot,
              `refs/heads/${explicitDelivery}`,
            );
            const strippedDelivery =
              directDeliveryOid === undefined && explicitDelivery.startsWith("refs/heads/")
                ? explicitDelivery.slice("refs/heads/".length)
                : null;
            const strippedDeliveryOid =
              strippedDelivery !== null && strippedDelivery.length > 0
                ? yield* resolveOid(resolvedProject.workspaceRoot, `refs/heads/${strippedDelivery}`)
                : undefined;
            const normalizedDelivery =
              directDeliveryOid !== undefined ? explicitDelivery : strippedDelivery;
            const deliveryBranchOid = directDeliveryOid ?? strippedDeliveryOid;
            if (deliveryBranchOid !== undefined && normalizedDelivery !== null) {
              deliveryCompareRef = normalizedDelivery;
              deliveryCompareBase =
                initialBaseRef !== undefined &&
                deliveryBranchOid.toLowerCase() !== initialBaseRef.toLowerCase()
                  ? ((yield* resolveMergeBase(
                      resolvedProject.workspaceRoot,
                      deliveryBranchOid,
                      initialBaseRef,
                    )) ?? deliveryBranchOid)
                  : deliveryBranchOid;
            } else if (isGitCommitOid(explicitDelivery)) {
              const verifiedDeliveryOid = yield* resolveOid(
                resolvedProject.workspaceRoot,
                explicitDelivery,
              );
              if (verifiedDeliveryOid === undefined) {
                return yield* new WorkflowInputError({
                  problem: "Selected delivery comparison commit could not be resolved in Git.",
                });
              }
              deliveryCompareBase = verifiedDeliveryOid;
            } else {
              return yield* new WorkflowInputError({
                problem: "Selected delivery comparison branch could not be resolved in Git.",
              });
            }
          } else {
            deliveryCompareRef = startPoint.deliveryCompareRef ?? undefined;
            deliveryCompareBase =
              startPoint.deliveryCompareOid && isGitCommitOid(startPoint.deliveryCompareOid)
                ? startPoint.deliveryCompareOid
                : initialBaseRef;
          }
        }
      }
      if (resolvedContinueThreadId !== undefined && initialBaseRef === undefined) {
        return yield* new WorkflowInputError({
          problem: "Could not verify a Git baseline commit for the target implementation thread.",
        });
      }
      return {
        projectId: resolvedProject.projectId,
        workspaceRoot: resolvedProject.workspaceRoot,
        resolvedContinueThreadId,
        resolvedWorkspace,
        expectedWorktreePath,
        resolvedRuntimeMode,
        resolvedInteractionMode,
        resolvedModelSelection,
        resolvedMember,
        resolvedLabel,
        initialBaseRef,
        startBranch,
        deliveryCompareBase,
        deliveryCompareRef,
        callerAuth: verifiedCallerAuth,
      };
    },
  );
  const summarizeForAutopilotPlanVerdict = Effect.fn(
    "WorkflowEngine.summarizeForAutopilotPlanVerdict",
  )(function* (
    runId: string,
    autopilotId: string,
    discussion: DiscussionInput,
    turn: number,
    pauseRule: string | undefined,
  ): Effect.fn.Return<
    | {
        readonly kind: "summary";
        readonly summary: DiscussionRoundSummary;
        readonly summaryKey: string | null;
      }
    | { readonly kind: "stale" }
    | { readonly kind: "failed" }
  > {
    const attemptKey = `${runId}:${autopilotId}:${turn}`;
    if (autopilotPlanSummaryAttempted.has(attemptKey)) return { kind: "failed" as const };
    autopilotPlanSummaryAttempted.add(attemptKey);

    const steps = yield* store.steps(runId);
    const roster = discussionRoster(discussion, steps);
    const publicProjection = projectPublicDiscussionTurns(discussion, steps);
    const publicTurn = publicProjection.getPublicTurn(turn);
    if (publicTurn === undefined || publicTurn.replies.length === 0) {
      return { kind: "failed" as const };
    }

    const message = publicTurn.message;
    const replies: DiscussionSummaryReply[] = publicTurn.replies.map((entry) => ({
      author: entry.author,
      pass: entry.pass,
      text: entry.text,
    }));

    const choice = (yield* store.discussionSummaryConfig(runId, discussion.summaryModel))
      .summaryModel;
    const selected = discussionSummaryTarget(
      message,
      roster.participants,
      roster.removedMembers,
      replies,
      choice,
    );
    if (!selected) return { kind: "failed" as const };

    const hostLanguageSample =
      !message.autopilotTurn && message.question.trim()
        ? message.question
        : publicProjection.initialPublicRequirement;
    const { by, project, title, brief, model, ...launch } = discussionSummaryAgent(
      discussion.project,
      message.question,
      selected,
      replies,
      publicTurn.quotes,
      undefined,
      {
        ...(hostLanguageSample.trim() ? { hostLanguageSample } : {}),
        ...(pauseRule ? { pauseRule } : {}),
      },
    );
    const name = discussionSummaryStep(turn);
    // A completed summary stays until its replacement succeeds; a provider failure then retries.
    const started = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const currentStep = (yield* store.steps(runId)).find((step) => step.name === name);
        if (
          currentStep !== undefined &&
          currentStep.status === "completed" &&
          currentStep.result_json !== null
        ) {
          return { keepExisting: true as const, attemptKey: yield* random.uuidV4() };
        }
        const stepAttempt = yield* store.stepStarted(runId, name, "step", "replace");
        return {
          keepExisting: false as const,
          attemptKey: String(stepAttempt),
          stepAttempt,
        };
      }),
    );
    const keepExisting = started.keepExisting;
    const attempt = started.attemptKey;
    const ownedStepAttempt = started.keepExisting ? undefined : started.stepAttempt;
    let stepFinalized = false;
    let activeTarget: { readonly threadId: string; readonly turnId?: string } | undefined;
    const failAttempt = Effect.fn("WorkflowEngine.summarizeForAutopilotPlanVerdict.fail")(
      function* (detail: string, transient: boolean) {
        stepFinalized = true;
        if (ownedStepAttempt !== undefined) {
          yield* store.stepEnded(runId, name, "failed", detail, ownedStepAttempt);
          return { kind: "failed" as const };
        }
        yield* Effect.logWarning(
          "Autopilot plan summary refresh failed; kept the previous summary",
          {
            runId,
            turn,
            detail,
          },
        );
        if (!transient) return { kind: "failed" as const };
        autopilotPlanSummaryAttempted.delete(attemptKey);
        return { kind: "stale" as const };
      },
    );

    return yield* Effect.gen(function* () {
      const target = yield* Effect.result(
        link.inFlight.track(
          runId,
          agents.start({
            key: `${runId}/${name}/autopilot-plan/${attempt}`,
            origin: { runId, workflow: DISCUSSION_WORKFLOW, step: name },
            project,
            title,
            prompt: brief,
            launch,
            model,
            thread: undefined,
            environment: undefined,
            outputSchema: undefined,
          }),
        ),
      );
      if (Result.isFailure(target)) {
        return yield* failAttempt(target.failure.message, true);
      }
      activeTarget = target.success;
      if (ownedStepAttempt !== undefined) {
        yield* store.stepThread(
          runId,
          name,
          target.success.threadId,
          null,
          target.success.turnId,
          ownedStepAttempt,
        );
      }
      const firstResult = yield* Effect.result(agents.result(target.success));
      if (Result.isFailure(firstResult) || firstResult.success.ending !== "completed") {
        return yield* failAttempt(
          Result.isFailure(firstResult)
            ? text(firstResult.failure)
            : firstResult.success.detail || firstResult.success.ending,
          true,
        );
      }
      let parsed = parsePlanVerdictSummaryResult(firstResult.success.reply, by);
      if (parsed === null || parsed.planVerdict === undefined) {
        const repairTarget = yield* Effect.result(
          link.inFlight.track(
            runId,
            agents.start({
              key: `${runId}/${name}/autopilot-plan/${attempt}/repair/1`,
              origin: { runId, workflow: DISCUSSION_WORKFLOW, step: name },
              project,
              title,
              prompt: formatPlanVerdictRepairPrompt(Boolean(pauseRule?.trim())),
              launch: undefined,
              model,
              thread: target.success.threadId,
              environment: target.success.environment,
              outputSchema: undefined,
            }),
          ),
        );
        if (Result.isSuccess(repairTarget)) activeTarget = repairTarget.success;
        const repairResult = Result.isSuccess(repairTarget)
          ? yield* Effect.result(agents.result(repairTarget.success))
          : undefined;
        const repairCompleted =
          repairResult !== undefined &&
          Result.isSuccess(repairResult) &&
          repairResult.success.ending === "completed";
        // A repair that never ran to completion is a provider glitch, not a format verdict.
        if (!repairCompleted && keepExisting) {
          return yield* failAttempt("Plan verdict format repair did not complete.", true);
        }
        if (repairCompleted) {
          const repaired = parsePlanVerdictSummaryResult(repairResult.success.reply, by);
          if (repaired !== null) parsed = repaired;
        }
      }
      if (parsed === null) {
        return yield* failAttempt("The model returned an empty summary.", false);
      }
      const stampedSummary: DiscussionRoundSummary = {
        ...parsed,
        evaluatedPauseRule: pauseRule ?? null,
      };
      // Re-verify public turn, pending public mail, and pauseRule BEFORE persisting a plan verdict
      // so stale verdicts generated under an outdated pauseRule or superseded turn never leak.
      const committedSummary = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return null;
          const latestSteps = yield* store.steps(runId);
          const currentAp = autopilotOf(latestSteps);
          if (
            currentAp === null ||
            currentAp.autopilotId !== autopilotId ||
            currentAp.status !== "running" ||
            currentAp.phase !== "discussing"
          ) {
            return null;
          }
          if ((currentAp.pauseRule ?? null) !== (pauseRule ?? null)) return null;
          const latestProjection = projectPublicDiscussionTurns(discussion, latestSteps);
          if (latestProjection.latestPublicTurn?.turn !== turn) return null;
          if (yield* hasPendingPublicMail(runId, discussion, latestSteps)) return null;
          const currentSummaryStep = latestSteps.find((step) => step.name === name);
          const stillOwnsRunningStep =
            ownedStepAttempt !== undefined &&
            currentSummaryStep !== undefined &&
            currentSummaryStep.status === "running" &&
            Number(currentSummaryStep.attempts) === ownedStepAttempt;
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const commitAttempt = stillOwnsRunningStep
                ? ownedStepAttempt
                : yield* store.stepStarted(runId, name, "step", "replace");
              yield* store.stepResult(runId, name, stampedSummary, undefined, true);
              yield* store.stepEnded(runId, name, "completed", null, commitAttempt);
              stepFinalized = true;
              const summaryKey =
                (yield* computeSummaryStepKey(yield* store.steps(runId), turn)) ?? null;
              return { summaryKey };
            }),
          );
        }),
      );
      if (committedSummary === null) {
        autopilotPlanSummaryAttempted.delete(attemptKey);
        stepFinalized = true;
        if (ownedStepAttempt !== undefined) {
          yield* store.stepEnded(
            runId,
            name,
            "failed",
            "Superseded by updated discussion or pause rule.",
            ownedStepAttempt,
          );
        }
        return { kind: "stale" as const };
      }
      return {
        kind: "summary" as const,
        summary: stampedSummary,
        summaryKey: committedSummary.summaryKey,
      };
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          // Ensure manual pause or stop never leaves summary-<turn> stuck running forever
          // and allows resume to cleanly retry generating the plan verdict.
          autopilotPlanSummaryAttempted.delete(attemptKey);
          if (activeTarget !== undefined) {
            yield* stopTurn(activeTarget).pipe(Effect.timeoutOption(STOP_TIMEOUT), Effect.ignore);
          }
          if (!stepFinalized && ownedStepAttempt !== undefined) {
            stepFinalized = true;
            yield* store
              .stepEnded(
                runId,
                name,
                "failed",
                "Interrupted before summary completed.",
                ownedStepAttempt,
              )
              .pipe(Effect.ignore);
          }
        }),
      ),
    );
  });
  type StageSummaryRefresh =
    | {
        readonly kind: "verdict";
        readonly verdict: DiscussionStageVerdict;
        readonly summaryKey: string | null;
      }
    | { readonly kind: "no_verdict"; readonly summaryKey: string | null }
    | { readonly kind: "retry"; readonly superseded?: boolean | undefined };
  // A completed summary stays in place until its replacement succeeds, so a provider failure or a
  // superseded attempt never erases it; "retry" tells the caller to try again rather than pause.
  const refreshStageReviewSummaryVerdict = Effect.fn(
    "WorkflowEngine.refreshStageReviewSummaryVerdict",
  )(function* (
    runId: string,
    discussion: DiscussionInput,
    review: DiscussionStageReviewRecord,
    pauseRule: string | undefined,
    options?: { readonly forceRerun?: boolean | undefined },
  ): Effect.fn.Return<StageSummaryRefresh> {
    const retry: StageSummaryRefresh = { kind: "retry" };
    if (review.reviewTurn === undefined) return { kind: "no_verdict", summaryKey: null };
    const steps = yield* store.steps(runId);
    const turn = review.reviewTurn;
    const existingSummaryKey = (yield* computeSummaryStepKey(steps, turn)) ?? null;
    const noVerdict: StageSummaryRefresh = {
      kind: "no_verdict",
      summaryKey: existingSummaryKey,
    };
    const existingSumStep = steps.find(
      (step) =>
        step.name === discussionSummaryStep(turn) &&
        step.status === "completed" &&
        step.result_json !== null,
    );
    const existingSummary =
      existingSumStep?.result_json != null
        ? Option.getOrUndefined(
            decodeRoundSummary(WorkflowStore.jsonValue(existingSumStep.result_json)),
          )
        : undefined;
    if (options?.forceRerun !== true && existingSummary?.stageVerdict !== undefined) {
      return {
        kind: "verdict",
        verdict: existingSummary.stageVerdict,
        summaryKey: existingSummaryKey,
      };
    }

    const publicProjection = projectPublicDiscussionTurns(discussion, steps);
    const publicTurn = publicProjection.getPublicTurn(turn);
    if (publicTurn === undefined || publicTurn.replies.length === 0) return noVerdict;
    const roster = discussionRoster(discussion, steps);
    const replies: DiscussionSummaryReply[] = publicTurn.replies.map((entry) => ({
      author: entry.author,
      pass: entry.pass,
      text: entry.text,
    }));
    const choice = (yield* store.discussionSummaryConfig(runId, discussion.summaryModel))
      .summaryModel;
    const selected = discussionSummaryTarget(
      publicTurn.message,
      roster.participants,
      roster.removedMembers,
      replies,
      choice,
    );
    if (!selected) return noVerdict;
    const isFinalAudit = review.isFinalAudit === true;
    const hasPauseRule = Boolean(pauseRule?.trim());
    const completedReviewers = new Set(publicTurn.replies.map((entry) => entry.member));
    const coverage = discussionReviewCoverage(
      publicTurn.message,
      roster.participants,
      completedReviewers,
      new Map(),
    );
    const { by, project, title, brief, model, ...launch } = discussionSummaryAgent(
      discussion.project,
      publicTurn.message.question,
      selected,
      replies,
      publicTurn.quotes,
      {
        stage: review.stage,
        ...(review.focus === undefined ? {} : { focus: review.focus }),
        ...(review.report === undefined ? {} : { reportStatus: review.report.status }),
        requiresVerdict: true,
        userInstructions: yield* readReviewUserInstructions(steps, turn).pipe(
          provideDiscussionImplServices,
        ),
        autopilotMode: true,
        coverage,
        ...(isFinalAudit ? { isFinalAudit: true } : {}),
        ...(hasPauseRule && pauseRule ? { pauseRule } : {}),
        ...(publicProjection.initialPublicRequirement
          ? { hostLanguageSample: publicProjection.initialPublicRequirement }
          : {}),
      },
    );
    const name = discussionSummaryStep(turn);
    const started = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const currentStep = (yield* store.steps(runId)).find((step) => step.name === name);
        if (
          currentStep !== undefined &&
          currentStep.status === "completed" &&
          currentStep.result_json !== null
        ) {
          return { keepExisting: true as const, attemptKey: yield* random.uuidV4() };
        }
        const stepAttempt = yield* store.stepStarted(runId, name, "step", "replace");
        return {
          keepExisting: false as const,
          attemptKey: String(stepAttempt),
          stepAttempt,
        };
      }),
    );
    const keepExisting = started.keepExisting;
    const attempt = started.attemptKey;
    const ownedStepAttempt = started.keepExisting ? undefined : started.stepAttempt;
    let stepFinalized = false;
    let activeTarget: { readonly threadId: string; readonly turnId?: string } | undefined;
    const failAttempt = Effect.fn("WorkflowEngine.refreshStageReviewSummaryVerdict.fail")(
      function* (detail: string) {
        stepFinalized = true;
        if (ownedStepAttempt === undefined) {
          yield* Effect.logWarning(
            "Stage review summary refresh failed; kept the previous summary",
            {
              runId,
              turn,
              detail,
            },
          );
          return;
        }
        yield* store.stepEnded(runId, name, "failed", detail, ownedStepAttempt);
      },
    );

    return yield* Effect.gen(function* () {
      const target = yield* Effect.result(
        link.inFlight.track(
          runId,
          agents.start({
            key: `${runId}/${name}/autopilot-verdict-recover/${attempt}`,
            origin: { runId, workflow: DISCUSSION_WORKFLOW, step: name },
            project,
            title,
            prompt: brief,
            launch,
            model,
            thread: undefined,
            environment: undefined,
            outputSchema: undefined,
          }),
        ),
      );
      if (Result.isFailure(target)) {
        yield* failAttempt(target.failure.message);
        return retry;
      }
      activeTarget = target.success;
      if (ownedStepAttempt !== undefined) {
        yield* store.stepThread(
          runId,
          name,
          target.success.threadId,
          null,
          target.success.turnId,
          ownedStepAttempt,
        );
      }
      const firstResult = yield* Effect.result(agents.result(target.success));
      if (Result.isFailure(firstResult) || firstResult.success.ending !== "completed") {
        yield* failAttempt("Verdict recovery summary did not complete.");
        return retry;
      }
      let parsed = parseStageReviewSummaryResult(firstResult.success.reply, by);
      if (parsed === null || parsed.stageVerdict === undefined) {
        const repairTarget = yield* Effect.result(
          link.inFlight.track(
            runId,
            agents.start({
              key: `${runId}/${name}/autopilot-verdict-recover/${attempt}/repair/1`,
              origin: { runId, workflow: DISCUSSION_WORKFLOW, step: name },
              project,
              title,
              prompt: formatStageVerdictRepairPrompt(isFinalAudit, hasPauseRule),
              launch: undefined,
              model,
              thread: target.success.threadId,
              environment: target.success.environment,
              outputSchema: undefined,
            }),
          ),
        );
        if (Result.isSuccess(repairTarget)) activeTarget = repairTarget.success;
        const repairResult = Result.isSuccess(repairTarget)
          ? yield* Effect.result(agents.result(repairTarget.success))
          : undefined;
        const repairCompleted =
          repairResult !== undefined &&
          Result.isSuccess(repairResult) &&
          repairResult.success.ending === "completed";
        // A repair that never ran to completion is a provider glitch, not a format verdict.
        if (!repairCompleted && keepExisting) {
          yield* failAttempt("Stage verdict format repair did not complete.");
          return retry;
        }
        if (repairCompleted) {
          const repaired = parseStageReviewSummaryResult(repairResult.success.reply, by);
          if (repaired !== null) parsed = repaired;
        }
      }
      if (parsed === null) {
        yield* failAttempt("The model returned an empty summary.");
        return noVerdict;
      }
      const stampedSummary: DiscussionRoundSummary = {
        ...parsed,
        evaluatedPauseRule: pauseRule ?? null,
      };
      // Re-verify pauseRule and replace the summary under one lock, so a mid-flight rule change
      // triggers another clean re-evaluation rather than committing a stale verdict.
      const committed = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const latestSteps = yield* store.steps(runId);
          if (review.autopilotId !== undefined) {
            if ((yield* readAutopilotStop(runId, review.autopilotId)) !== undefined) return null;
            const latestAp = autopilotOf(latestSteps);
            if (
              latestAp === null ||
              latestAp.autopilotId !== review.autopilotId ||
              (latestAp.pauseRule ?? null) !== (pauseRule ?? null)
            ) {
              return null;
            }
          }
          const currentSummaryStep = latestSteps.find((step) => step.name === name);
          const stillOwnsRunningStep =
            ownedStepAttempt !== undefined &&
            currentSummaryStep !== undefined &&
            currentSummaryStep.status === "running" &&
            Number(currentSummaryStep.attempts) === ownedStepAttempt;
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const commitAttempt = stillOwnsRunningStep
                ? ownedStepAttempt
                : yield* store.stepStarted(runId, name, "step", "replace");
              yield* store.stepResult(runId, name, stampedSummary, undefined, true);
              yield* store.stepEnded(runId, name, "completed", null, commitAttempt);
              stepFinalized = true;
              const summaryKey =
                (yield* computeSummaryStepKey(yield* store.steps(runId), turn)) ?? null;
              return { summaryKey };
            }),
          );
        }),
      );
      if (committed === null) {
        yield* failAttempt("Superseded by updated autopilot pause rule.");
        return { kind: "retry" as const, superseded: true };
      }
      return stampedSummary.stageVerdict === undefined
        ? { kind: "no_verdict" as const, summaryKey: committed.summaryKey }
        : {
            kind: "verdict" as const,
            verdict: stampedSummary.stageVerdict,
            summaryKey: committed.summaryKey,
          };
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          if (activeTarget !== undefined) {
            yield* stopTurn(activeTarget).pipe(Effect.timeoutOption(STOP_TIMEOUT), Effect.ignore);
          }
          if (!stepFinalized && ownedStepAttempt !== undefined) {
            stepFinalized = true;
            yield* store
              .stepEnded(
                runId,
                name,
                "failed",
                "Interrupted before verdict recovery completed.",
                ownedStepAttempt,
              )
              .pipe(Effect.ignore);
          }
        }),
      ),
    );
  });
  const recoverStageReviewSummaryVerdict = (
    ...args: Parameters<typeof refreshStageReviewSummaryVerdict>
  ) =>
    refreshStageReviewSummaryVerdict(...args).pipe(
      Effect.map((refresh) => (refresh.kind === "verdict" ? refresh.verdict : undefined)),
    );
  const executeAutopilotIntent = Effect.fn("WorkflowEngine.executeAutopilotIntent")(function* (
    runId: string,
    autopilotId: string,
  ): Effect.fn.Return<{
    readonly state: "done" | "pending";
    readonly watchReview?: { readonly runId: string; readonly reviewId: string };
  }> {
    const intentKey = autopilotIntentKey(runId, autopilotId);
    const intent = yield* readAutopilotPendingIntent(runId, autopilotId);
    if (intent === undefined) return { state: "done" as const };
    if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
      yield* keyValues
        .delete(intentKey)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
      return { state: "done" as const };
    }
    if (intent.kind === "final_audit") {
      const res = yield* executeAutopilotFinalAuditIntent(runId, autopilotId);
      return {
        state: res.state,
        ...(res.watchChild === undefined ? {} : { watchReview: res.watchChild }),
      };
    }

    const auth = yield* readAutopilotAuth(runId, autopilotId);
    if (auth === undefined) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: "Autopilot paused: initiating session authorization is missing.",
        }),
      );
      return { state: "done" as const };
    }
    const authCheck = yield* verifyAutopilotAuthorization(auth);
    if (authCheck.ok === "retryable_error") return { state: "pending" as const };
    if (authCheck.ok === false) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: `Autopilot paused: ${authCheck.reason}`,
        }),
      );
      return { state: "done" as const };
    }

    if (intent.kind === "continue_discussion") {
      return yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const row = yield* store.run(runId);
          const steps = yield* store.steps(runId);
          const autopilot = autopilotOf(steps);
          if (
            row === undefined ||
            row.ended_at !== null ||
            row.status === "paused" ||
            isDiscussionArchived(toRun(row)) ||
            row.input_json === null ||
            autopilot === null ||
            autopilot.autopilotId !== autopilotId ||
            autopilot.status !== "running"
          ) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
          if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          const targetTurn = intent.sourceTurn + 1;
          const currentNextTurn = nextDiscussionTurn(steps);
          if (currentNextTurn > targetTurn) {
            // Already consumed or superseded by a newer turn.
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            return { state: "done" as const };
          }
          // Re-check pauseRule and pending public user input before dispatching a convergence turn.
          const pauseRuleChanged =
            intent.expectedPauseRule !== undefined &&
            (autopilot.pauseRule ?? null) !== intent.expectedPauseRule;
          const pendingPublic = yield* hasPendingPublicMail(runId, discussion.value, steps);
          if (pauseRuleChanged || pendingPublic) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            clearAutopilotPlanSummaryAttempts(runId, autopilotId);
            return { state: "pending" as const };
          }
          const address = { runId, wait: discussionMessageStep(targetTurn) };
          const waiting = yield* store.waitAt(address);
          if (!waiting && !(yield* store.discussionCanQueue(runId, targetTurn))) {
            return { state: "pending" as const };
          }
          const roster = discussionRoster(discussion.value, steps);
          const activeMembers = roster.activeMembers;
          if (activeMembers.length === 0) {
            yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: "Discussion has no active members available to continue.",
            });
            return { state: "done" as const };
          }
          const { models, runtimeMode } = latestDiscussionMessageDefaults(
            discussion.value,
            steps,
            roster.participants,
          );
          const nextRound = autopilot.discussionRoundCount + 1;
          const automatic = autopilot.implementer.followUps > 0 && activeMembers.length >= 2;
          const question = formatAutopilotContinueDiscussionPrompt({
            openPoints: intent.openPoints ?? [],
            roundNumber: nextRound,
            pauseRule: autopilot.pauseRule,
          });
          const message: DiscussionMessage = {
            question,
            visibility: "public",
            recipients: activeMembers,
            automatic,
            ...(automatic ? { followUps: autopilot.implementer.followUps } : {}),
            autoSummarize: true,
            quotes: [],
            models,
            runtimeMode,
            autopilotTurn: {
              autopilotId,
              kind: "plan_converge",
              ...(autopilot.pauseRule === undefined ? {} : { pauseRule: autopilot.pauseRule }),
            },
          };
          const signalId = `autopilot:${autopilotId}:converge:${targetTurn}`;
          const sent = yield* Effect.result(
            sendDiscussionDetailed(
              runId,
              targetTurn,
              discussion.value,
              message,
              { id: signalId },
              false,
              true,
            ),
          );
          if (Result.isFailure(sent)) {
            yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: `Autopilot paused: could not send convergence turn (${sent.failure.problem}).`,
            });
            return { state: "done" as const };
          }
          yield* recordAutopilotLocked(
            runId,
            {
              ...autopilot,
              discussionRoundCount: nextRound,
              updatedAt: yield* nowIsoTimestamp,
            },
            { deletes: [intentKey] },
          );
          return { state: "done" as const };
        }),
      );
    }

    // intent.kind === "launch_implementation"
    const launchContext = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const row = yield* store.run(runId);
        const steps = yield* store.steps(runId);
        const autopilot = autopilotOf(steps);
        if (
          row === undefined ||
          row.ended_at !== null ||
          row.status === "paused" ||
          isDiscussionArchived(toRun(row)) ||
          row.input_json === null ||
          autopilot === null ||
          autopilot.autopilotId !== autopilotId ||
          autopilot.status !== "running"
        ) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
        if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return null;
        }
        // Re-check public discussion version, pending public user input, and pauseRule staleness before launch.
        const publicProjection = projectPublicDiscussionTurns(discussion.value, steps);
        const latestPublicTurn = publicProjection.latestPublicTurn?.turn;
        const nextWaitName = discussionMessageStep(nextDiscussionTurn(steps));
        const waitingNow = yield* store.waitAt({ runId, wait: nextWaitName });
        const pendingPublic = yield* hasPendingPublicMail(runId, discussion.value, steps);
        const pauseRuleChanged =
          intent.expectedPauseRule !== undefined &&
          (autopilot.pauseRule ?? null) !== intent.expectedPauseRule;
        if (
          latestPublicTurn !== intent.sourceTurn ||
          !waitingNow ||
          pendingPublic ||
          pauseRuleChanged
        ) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          clearAutopilotPlanSummaryAttempts(runId, autopilotId);
          return null;
        }
        const executionId = yield* store.discussionExecutionId(runId);
        const initialImplStepSeq =
          intent.initialImplStepSeq ??
          (autopilot.implementer.continueThreadId === undefined
            ? 0
            : nextDiscussionImplementationSeq(steps));
        if (intent.initialImplStepSeq === undefined) {
          yield* keyValues
            .set(
              intentKey,
              WorkflowStore.jsonText(
                encodeAutopilotPendingIntent({ ...intent, initialImplStepSeq }),
              ),
            )
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
        }
        const title = resolveDiscussionPublicTitle({
          discussion: discussion.value,
          runTitle: row.title,
          steps,
        });
        return {
          discussion: discussion.value,
          steps,
          autopilot,
          executionId,
          initialImplStepSeq,
          title,
          initialPublicRequirement: publicProjection.initialPublicRequirement,
        };
      }),
    );
    if (launchContext === null) return { state: "done" as const };

    const stageNumber = intent.stageNumber ?? 1;
    const stageName = `Stage ${stageNumber}`;
    const environmentId = Option.isSome(serverEnvironment)
      ? yield* serverEnvironment.value.getEnvironmentId
      : null;
    const kickoff = formatAutopilotKickoffPrompt({
      discussionRef: {
        environmentId: environmentId ?? EnvironmentId.make("local"),
        runId,
      },
      discussionTitle: launchContext.title,
      handoffReferences:
        launchContext.autopilot.activeThreadId === undefined &&
        launchContext.autopilot.implementer.includeHandoffReferences === true
          ? discussionHandoffReferences(launchContext.discussion)
          : undefined,
      originalQuestion: launchContext.initialPublicRequirement,
      planSummaryMarkdown: intent.planSummaryMarkdown,
      turn: intent.sourceTurn,
      stageName,
      pauseRule: launchContext.autopilot.pauseRule,
      pauseAfterStagePass: launchContext.autopilot.pauseAfterStagePass,
      useSwarm: launchContext.autopilot.implementer.useSwarm,
      includeTrailingReference: false,
    });
    const keyHash = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${runId}\0${intent.idempotencyKey}`),
    );
    const derivedIds = discussionImplementationDerivedIds(keyHash);
    const stageReviewId = derivedIds.stageReviewId;
    // When re-entering implementation after user intervention in discussion, preserve the existing
    // linked worktree/thread instead of creating a new worktree from initialBaseRef. Retry on
    // transient availability errors rather than silently discarding Stage 1 commits.
    let continueThreadId: ThreadId | undefined;
    let autoContinueGuard: LaunchDiscussionImplementationAutoContinueGuard | undefined;
    if (launchContext.autopilot.activeThreadId !== undefined) {
      const linkedImpls = resolveDiscussionImplementations(
        launchContext.steps
          .filter((step) => step.name.startsWith("impl-"))
          .map(({ name, status, result_json }) => ({
            name,
            status,
            result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          })),
      );
      if (!linkedImpls.some((item) => item.threadId === launchContext.autopilot.activeThreadId)) {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation thread was unlinked; start a new Autopilot to launch a new worktree.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      if (Option.isNone(threadManagement)) {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: thread management is unavailable to verify the existing implementation thread.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      const availability = yield* inspectImplementationThreadAvailability(
        launchContext.autopilot.activeThreadId,
      );
      if (availability.state === "transient_error") {
        return { state: "pending" as const };
      }
      if (availability.state === "archived_or_deleted") {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation thread was archived or deleted; unlink it or start a fresh autopilot to launch a new worktree.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      continueThreadId = launchContext.autopilot.activeThreadId;
      const existingRecordsResult = yield* Effect.result(
        threadManagement.value
          .getThreadRecords(continueThreadId, ["runs"])
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(existingRecordsResult)) {
        if (!isProjectionThreadNotFoundCause(existingRecordsResult.failure)) {
          return { state: "pending" as const };
        }
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation thread was deleted; unlink it or start a fresh autopilot to launch a new worktree.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      const existingRecords = existingRecordsResult.success;
      if (existingRecords.thread.settledOverride === "settled") {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation thread was settled by the user; reopen it or start a fresh autopilot to launch a new worktree.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      const latestRun = existingRecords.runs.at(-1);
      if (latestRun === undefined) {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation thread has no run anchor to guard continuation.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      if (
        latestRun.status === "preparing" ||
        latestRun.status === "queued" ||
        latestRun.status === "starting" ||
        latestRun.status === "running" ||
        latestRun.status === "waiting"
      ) {
        return { state: "pending" as const };
      }
      const latestThreadReview = stageReviewsOf(launchContext.steps).findLast(
        (item) => item.threadId === continueThreadId,
      );
      const latestStageAuth =
        latestThreadReview === undefined
          ? undefined
          : yield* readStageReviewAutoAuth(runId, stageReviewRootId(latestThreadReview));
      let guardedWorktreePath: string | null | undefined;
      if (auth.expectedWorktreePath !== undefined) {
        guardedWorktreePath = auth.expectedWorktreePath;
      } else if (auth.workspace === "root") {
        guardedWorktreePath = null;
      } else {
        const candidateWorktree =
          typeof latestStageAuth?.expectedWorktreePath === "string" &&
          latestStageAuth.expectedWorktreePath.trim().length > 0
            ? latestStageAuth.expectedWorktreePath
            : typeof latestRun.boundWorktreePath === "string" &&
                latestRun.boundWorktreePath.trim().length > 0
              ? latestRun.boundWorktreePath
              : typeof existingRecords.thread.worktreePath === "string" &&
                  existingRecords.thread.worktreePath.trim().length > 0
                ? existingRecords.thread.worktreePath
                : undefined;
        guardedWorktreePath = candidateWorktree;
      }
      if (guardedWorktreePath === undefined) {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: existing implementation worktree path could not be verified.",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      const latestRunIsTerminalNonCompleted =
        latestRun.status === "failed" ||
        latestRun.status === "interrupted" ||
        latestRun.status === "cancelled";
      const belongsToThisAutopilot =
        latestThreadReview !== undefined && latestThreadReview.autopilotId === autopilotId;
      autoContinueGuard = {
        afterRunId: latestRun.id,
        ...(belongsToThisAutopilot && latestThreadReview.implementationRunId !== undefined
          ? { implementationRunId: latestThreadReview.implementationRunId }
          : {}),
        ...(latestRunIsTerminalNonCompleted ? { allowTerminalNonCompletedAnchor: true } : {}),
        expectedProjectId: ProjectId.make(auth.project),
        expectedRuntimeMode: auth.implementer.runtimeMode,
        expectedInteractionMode: auth.expectedInteractionMode ?? "default",
        expectedWorktreePath: guardedWorktreePath,
        expectedWorkspaceRoot: auth.workspaceRoot,
        expectedModelSelection: auth.resolvedModelSelection,
        expectedAuthSessionId: auth.authSessionId,
      };
    }
    // Pin a Git-verified commit OID (SHA-1 or SHA-256 repository) for initialBaseRef BEFORE the
    // first launch side effect: never a branch name, an unverified hex string, or post-impl HEAD.
    const storedBaseCandidate = isGitCommitOid(launchContext.autopilot.initialBaseRef)
      ? launchContext.autopilot.initialBaseRef
      : isGitCommitOid(auth.initialBaseRef)
        ? auth.initialBaseRef
        : undefined;
    const isPreFirstLaunch =
      launchContext.autopilot.activeThreadId === undefined &&
      launchContext.autopilot.stageCount === 0;
    if (Option.isNone(gitVcsDriver)) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason:
            "Autopilot paused: Git driver unavailable to verify the initial baseline commit OID before launch.",
          pausedAtTurn: intent.sourceTurn,
        }),
      );
      return { state: "done" as const };
    }
    const git = gitVcsDriver.value;
    const resolveCommit = (ref: string) =>
      Effect.result(
        git
          .execute({
            operation: "DiscussionAutopilot.pinInitialBaseRef",
            cwd: auth.workspaceRoot,
            args: ["rev-parse", "--verify", `${ref}^{commit}`],
            allowNonZeroExit: true,
            timeoutMs: 15_000,
          })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
    let pinnedInitialBaseRef: string | undefined;
    if (storedBaseCandidate !== undefined) {
      const verified = yield* resolveCommit(storedBaseCandidate);
      if (Result.isFailure(verified)) return { state: "pending" as const };
      const resolved = verified.success.exitCode === 0 ? verified.success.stdout.trim() : "";
      if (resolved.toLowerCase() === storedBaseCandidate.toLowerCase()) {
        pinnedInitialBaseRef = resolved;
      }
    }
    if (pinnedInitialBaseRef === undefined) {
      if (!isPreFirstLaunch) {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              "Autopilot paused: missing verified pre-implementation Git commit OID baseline (initialBaseRef).",
            pausedAtTurn: intent.sourceTurn,
          }),
        );
        return { state: "done" as const };
      }
      const headRes = yield* resolveCommit("HEAD");
      if (Result.isFailure(headRes) || headRes.success.exitCode !== 0) {
        return { state: "pending" as const };
      }
      const candidateOid = headRes.success.stdout.trim();
      if (!isGitCommitOid(candidateOid)) {
        return { state: "pending" as const };
      }
      pinnedInitialBaseRef = candidateOid;
    }
    if (
      launchContext.autopilot.initialBaseRef !== pinnedInitialBaseRef ||
      auth.initialBaseRef !== pinnedInitialBaseRef
    ) {
      const oidToPersist = pinnedInitialBaseRef;
      const persistedBase = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return false;
          const latestSteps = yield* store.steps(runId);
          const curAp = autopilotOf(latestSteps);
          if (curAp === null || curAp.autopilotId !== autopilotId || curAp.status !== "running") {
            return false;
          }
          const latestAuth = yield* readAutopilotAuth(runId, autopilotId);
          const now = yield* nowIsoTimestamp;
          yield* recordAutopilotLocked(
            runId,
            { ...curAp, initialBaseRef: oidToPersist, updatedAt: now },
            latestAuth === undefined
              ? undefined
              : {
                  sets: [
                    {
                      key: autopilotAuthKey(runId, autopilotId),
                      valueJson: WorkflowStore.jsonText(
                        encodeAutopilotAuth({
                          ...latestAuth,
                          initialBaseRef: oidToPersist,
                          updatedAt: now,
                        }),
                      ),
                    },
                  ],
                },
          );
          return true;
        }),
      );
      if (!persistedBase) return { state: "done" as const };
    }

    const launchInput = {
      runId,
      turn: intent.sourceTurn,
      idempotencyKey: intent.idempotencyKey,
      text: kickoff.text,
      context: kickoff.context,
      titleSeed: launchContext.title,
      ...(continueThreadId === undefined ? {} : { continueThreadId }),
      ...(auth.resolvedMember === undefined ? {} : { member: auth.resolvedMember }),
      ...(auth.resolvedLabel === undefined ? {} : { label: auth.resolvedLabel }),
      modelSelection: auth.resolvedModelSelection,
      workspace: launchContext.autopilot.implementer.workspace,
      baseRef: pinnedInitialBaseRef,
      runtimeMode: launchContext.autopilot.implementer.runtimeMode,
      inheritMemberMemory: launchContext.autopilot.implementer.inheritMemberMemory,
      ...(launchContext.autopilot.implementer.useSwarm === undefined
        ? {}
        : { useSwarm: launchContext.autopilot.implementer.useSwarm }),
      stageReview: {
        stage: stageName,
        followUps: launchContext.autopilot.implementer.followUps,
        maxAutoRevisions: 0 as const,
      },
    };
    const targetLaunchThreadId = continueThreadId ?? derivedIds.threadId;
    const launchDispatchId = `launch:${intent.idempotencyKey}`;
    const launchDispatchKey = autopilotDispatchRecordKey(runId, autopilotId, launchDispatchId);
    let capturedLaunchThreadId: ThreadId = targetLaunchThreadId;
    let capturedLaunchRunId: RunId | undefined;
    return yield* trackAutopilotDispatch(
      runId,
      autopilotId,
      Effect.gen(function* () {
        const persistedDispatch = yield* discussionUpdates.withLock(
          runId,
          persistAutopilotPendingDispatchLocked({
            dispatchId: launchDispatchId,
            kind: "launch_implementation",
            runId,
            autopilotId,
            projectId: auth.project,
            workspace: auth.workspace,
            workspaceRoot: auth.workspaceRoot,
            ...(continueThreadId === undefined ? {} : { targetThreadId: continueThreadId }),
            deterministicThreadId: derivedIds.threadId,
            deterministicMessageId: derivedIds.messageId,
            commandId: derivedIds.commandId,
            createdAt: yield* nowIsoTimestamp,
          }),
        );
        if (!persistedDispatch.ok) {
          yield* keyValues
            .delete(intentKey)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          return { state: "done" as const };
        }
        const launchedResult = yield* Effect.result(
          launchDiscussionImplementation({
            input: launchInput,
            discussion: launchContext.discussion,
            discussionTitle: launchContext.title,
            steps: launchContext.steps,
            automatedOrigin: true,
            autopilot: {
              allowAutonomousMilestones: true,
              pauseAfterStagePass: launchContext.autopilot.pauseAfterStagePass,
              ...(launchContext.autopilot.pauseRule === undefined
                ? {}
                : { pauseRule: launchContext.autopilot.pauseRule }),
            },
            trailingReference: kickoff.trailingReference,
            ...(autoContinueGuard === undefined ? {} : { autoContinueGuard }),
            ...(continueThreadId === undefined ? {} : { continueWasLinked: true }),
            readFreshImplSteps: () =>
              stepsByPrefix(runId, "impl-").pipe(
                Effect.map((rows) =>
                  rows
                    .filter((step) => step.name.startsWith("impl-"))
                    .map(({ name, status, result_json }) => ({
                      name,
                      status,
                      result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                    })),
                ),
              ),
            idempotencyStore: {
              read: (key) =>
                keyValues.get(key).pipe(
                  Effect.map((raw) => {
                    if (raw === undefined) return undefined;
                    try {
                      const parsed = JSON.parse(raw);
                      return typeof parsed === "string" ? parsed : raw;
                    } catch {
                      return raw;
                    }
                  }),
                  Effect.provideService(SqlClient.SafeIntegers, false),
                ),
              write: (key, fingerprint) =>
                keyValues
                  .set(key, WorkflowStore.jsonText(fingerprint))
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
              delete: (key) =>
                keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            },
            linkImplementation: (link) =>
              discussionUpdates.withLock(
                runId,
                Effect.gen(function* () {
                  const stopRecord = yield* readAutopilotStop(runId, autopilotId);
                  if (stopRecord !== undefined) {
                    return yield* new DiscussionImplementationError({
                      reason: stopRecord.reason,
                    });
                  }
                  const implSteps = yield* store.steps(runId);
                  const existing = resolveDiscussionImplementations(
                    implSteps
                      .filter((step) => step.name.startsWith("impl-"))
                      .map(({ name, status, result_json }) => ({
                        name,
                        status,
                        result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                      })),
                  );
                  if (
                    hasUnlinkForThreadSince(
                      implSteps,
                      link.threadId,
                      launchContext.initialImplStepSeq,
                    ) ||
                    (continueThreadId !== undefined &&
                      !existing.some((item) => item.threadId === continueThreadId))
                  ) {
                    return yield* new DiscussionImplementationError({
                      reason: "Implementation thread was unlinked while launching autopilot.",
                    });
                  }
                  const currentAutopilot = autopilotOf(implSteps);
                  if (
                    currentAutopilot === null ||
                    currentAutopilot.autopilotId !== autopilotId ||
                    currentAutopilot.status !== "running"
                  ) {
                    return yield* new DiscussionImplementationError({
                      reason: "Discussion Autopilot is no longer running.",
                    });
                  }
                  if (
                    existing.some(
                      (item) => item.threadId === link.threadId && item.turn === link.turn,
                    )
                  ) {
                    return;
                  }
                  yield* store.recordDiscussionChange(
                    runId,
                    discussionImplStep(nextDiscussionImplementationSeq(implSteps)),
                    link,
                  );
                }),
              ),
          }).pipe(Effect.provideService(Digest.Digest, digest), provideDiscussionImplServices),
        );
        if (Result.isFailure(launchedResult)) {
          if (launchedResult.failure.retryable === true) {
            return { state: "pending" as const };
          }
          // A run the launch did land still wins in reconciliation: projection is read first.
          yield* settleRejectedAutopilotDispatch(runId, autopilotId, launchDispatchKey);
          yield* discussionUpdates.withLock(
            runId,
            pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: `Autopilot paused: could not launch implementation (${launchedResult.failure.reason}).`,
              pausedAtTurn: intent.sourceTurn,
            }),
          );
          return { state: "done" as const };
        }
        const launched = launchedResult.success;
        const launchedImplRunId = launched.implementationRunId;
        capturedLaunchThreadId = launched.threadId;
        capturedLaunchRunId = launchedImplRunId;
        if (launchedImplRunId === undefined || launched.linkError !== undefined) {
          const postLaunchOutcome = yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const postLaunchStop = yield* readAutopilotStop(runId, autopilotId);
              if (postLaunchStop !== undefined) {
                yield* keyValues
                  .delete(intentKey)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
                return { kind: "stopped" as const, reason: postLaunchStop.reason };
              }
              yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason: `Autopilot paused: ${launched.linkError ?? "implementation run could not be tracked."}`,
                pausedAtTurn: intent.sourceTurn,
              });
              yield* keyValues
                .delete(intentKey)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
              return { kind: "paused" as const };
            }),
          );
          if (postLaunchOutcome.kind === "stopped") {
            yield* interruptRunawayAutopilotRun({
              runId,
              autopilotId,
              threadId: launched.threadId,
              ...(launchedImplRunId === undefined ? {} : { targetRunId: launchedImplRunId }),
              reason: postLaunchOutcome.reason,
            });
          }
          return { state: "done" as const };
        }

        // Tri-state worktree binding: `null` ONLY for explicit root; `undefined` while async worktree
        // preparation is pending; non-empty string once bound on the run or existing continued thread.
        let expectedWorktreePath: string | null | undefined =
          auth.expectedWorktreePath !== undefined
            ? auth.expectedWorktreePath
            : auth.workspace === "root"
              ? null
              : undefined;
        if (
          expectedWorktreePath === undefined &&
          auth.workspace === "worktree" &&
          Option.isSome(threadManagement)
        ) {
          const launchedRecords = yield* threadManagement.value
            .getThreadRecords(launched.threadId, ["runs"])
            .pipe(
              Effect.provideService(SqlClient.SafeIntegers, false),
              Effect.orElseSucceed(() => null),
            );
          const matchedRun = launchedRecords?.runs.find(
            (candidate) => candidate.id === launchedImplRunId,
          );
          if (
            typeof matchedRun?.boundWorktreePath === "string" &&
            matchedRun.boundWorktreePath.trim().length > 0
          ) {
            expectedWorktreePath = matchedRun.boundWorktreePath;
          } else if (
            continueThreadId !== undefined &&
            typeof launchedRecords?.thread.worktreePath === "string" &&
            launchedRecords.thread.worktreePath.trim().length > 0
          ) {
            expectedWorktreePath = launchedRecords.thread.worktreePath;
          }
        }

        const armed = yield* discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const stopRecord = yield* readAutopilotStop(runId, autopilotId);
            if (stopRecord !== undefined) {
              yield* keyValues
                .delete(intentKey)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
              return { kind: "stopped" as const, reason: stopRecord.reason };
            }
            const steps = yield* store.steps(runId);
            const autopilot = autopilotOf(steps);
            if (
              autopilot === null ||
              autopilot.autopilotId !== autopilotId ||
              autopilot.status !== "running"
            ) {
              yield* keyValues
                .delete(intentKey)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
              return { kind: "inactive" as const };
            }
            if (
              hasUnlinkForThreadSince(steps, launched.threadId, launchContext.initialImplStepSeq)
            ) {
              yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason: "Implementation thread was unlinked.",
                pausedAtTurn: intent.sourceTurn,
              });
              yield* keyValues
                .delete(intentKey)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
              return { kind: "inactive" as const };
            }
            const now = yield* nowIsoTimestamp;
            const existingReviews = stageReviewsOf(steps);
            const existingReview = existingReviews.find((item) => item.reviewId === stageReviewId);
            const batchSteps: Array<{ readonly name: string; readonly change: Schema.Json }> = [];
            const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [];
            if (existingReview === undefined) {
              const authRecord: StageReviewAutoAuthRecord = {
                runId,
                rootReviewId: stageReviewId,
                autopilotId,
                discussionExecutionId: launchContext.executionId,
                project: auth.project,
                threadId: launched.threadId,
                workspace: auth.workspace,
                ...(expectedWorktreePath === undefined ? {} : { expectedWorktreePath }),
                expectedWorkspaceRoot: auth.workspaceRoot,
                modelSelection: auth.resolvedModelSelection,
                runtimeMode: auth.implementer.runtimeMode,
                interactionMode: auth.expectedInteractionMode ?? "default",
                maxAutoRevisions: 0,
                authSessionId: auth.authSessionId,
                authSubject: auth.authSubject,
                ...(auth.resolvedLabel === undefined ? {} : { label: auth.resolvedLabel }),
                ...(auth.resolvedMember === undefined ? {} : { member: auth.resolvedMember }),
                createdAt: now,
              };
              kvSets.push({
                key: stageReviewAuthKey(runId, stageReviewId),
                valueJson: WorkflowStore.jsonText(encodeStageReviewAutoAuth(authRecord)),
              });
              if (expectedWorktreePath !== undefined) {
                const latestApAuth = yield* readAutopilotAuth(runId, autopilotId);
                if (latestApAuth !== undefined && latestApAuth.expectedWorktreePath === undefined) {
                  kvSets.push({
                    key: autopilotAuthKey(runId, autopilotId),
                    valueJson: WorkflowStore.jsonText(
                      encodeAutopilotAuth({
                        ...latestApAuth,
                        expectedWorktreePath,
                        updatedAt: now,
                      }),
                    ),
                  });
                }
              }
              batchSteps.push({
                name: discussionStageReviewStep(nextDiscussionStageReviewSeq(steps)),
                change: encodeStageReviewRecord({
                  reviewId: stageReviewId,
                  rootReviewId: stageReviewId,
                  autopilotId,
                  threadId: launched.threadId,
                  implementationRunId: launchedImplRunId,
                  stage: stageName,
                  followUps: autopilot.implementer.followUps,
                  maxAutoRevisions: 0,
                  autoRevisionCount: 0,
                  discussionExecutionId: launchContext.executionId,
                  status: "armed",
                  createdAt: now,
                  updatedAt: now,
                }),
              });
            }
            batchSteps.push({
              name: discussionAutopilotStep(nextDiscussionAutopilotSeq(steps)),
              change: encodeAutopilotRecord({
                ...autopilot,
                phase: "implementing",
                activeThreadId: launched.threadId,
                activeReviewId: stageReviewId,
                stageCount: stageNumber,
                revisionCount: 0,
                updatedAt: now,
              }),
            });
            yield* store.recordDiscussionBatch(runId, batchSteps, {
              ...(kvSets.length > 0 ? { sets: kvSets } : {}),
              deletes: [intentKey, launchDispatchKey],
            });
            return { kind: "armed" as const, reviewId: stageReviewId };
          }),
        );
        if (armed.kind === "stopped") {
          yield* interruptRunawayAutopilotRun({
            runId,
            autopilotId,
            threadId: launched.threadId,
            targetRunId: launchedImplRunId,
            reason: armed.reason,
          });
          return { state: "done" as const };
        }
        return {
          state: "done" as const,
          ...(armed.kind === "armed" ? { watchReview: { runId, reviewId: armed.reviewId } } : {}),
        };
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            const postInterruptStop = yield* readAutopilotStop(runId, autopilotId);
            if (postInterruptStop === undefined) return;
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
            let runawayRunId = capturedLaunchRunId;
            if (runawayRunId === undefined && Option.isSome(threadManagement)) {
              const landedRecords = yield* threadManagement.value
                .getThreadRecords(capturedLaunchThreadId, ["runs", "messages"], {
                  messageIds: [derivedIds.messageId],
                })
                .pipe(
                  Effect.provideService(SqlClient.SafeIntegers, false),
                  Effect.orElseSucceed(() => null),
                );
              runawayRunId =
                landedRecords === null
                  ? undefined
                  : resolveRunByMessageId(landedRecords, derivedIds.messageId)?.id;
            }
            if (runawayRunId !== undefined) {
              yield* interruptRunawayAutopilotRun({
                runId,
                autopilotId,
                threadId: capturedLaunchThreadId,
                targetRunId: runawayRunId,
                reason: postInterruptStop.reason,
              });
            }
          }).pipe(Effect.ignore),
        ),
      ),
    );
  });
  const reconcileAutopilotStep = Effect.fn("WorkflowEngine.reconcileAutopilotStep")(function* (
    runId: string,
    autopilotId: string,
  ): Effect.fn.Return<{
    readonly state: "pending" | "done";
    readonly watchReview?: { readonly runId: string; readonly reviewId: string };
  }> {
    if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) {
      yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const current = autopilotOf(steps);
          if (
            current !== null &&
            current.autopilotId === autopilotId &&
            current.status !== "stopped" &&
            current.status !== "delivered"
          ) {
            const stop = yield* readAutopilotStop(runId, autopilotId);
            yield* recordAutopilotLocked(
              runId,
              {
                ...current,
                status: "stopped",
                pauseReason: stop?.reason ?? "Stopped by user.",
                pauseTriggered: false,
                updatedAt: yield* nowIsoTimestamp,
              },
              { deletes: [autopilotIntentKey(runId, autopilotId)] },
            );
          }
        }),
      );
      return { state: "done" as const };
    }

    const existingIntent = yield* readAutopilotPendingIntent(runId, autopilotId);
    if (existingIntent !== undefined) {
      return yield* executeAutopilotIntent(runId, autopilotId);
    }

    const snapshot = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const row = yield* store.run(runId);
        if (row === undefined || row.ended_at !== null || row.input_json === null) {
          return { kind: "done" as const };
        }
        const steps = yield* store.steps(runId);
        const autopilot = autopilotOf(steps);
        if (
          autopilot === null ||
          autopilot.autopilotId !== autopilotId ||
          !isDiscussionAutopilotActive(autopilot)
        ) {
          return { kind: "done" as const };
        }
        if (isDiscussionArchived(toRun(row)) || row.status === "paused") {
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason:
              row.status === "paused"
                ? "Autopilot paused because the discussion is paused."
                : "Autopilot paused because the discussion was archived.",
          });
          return { kind: "done" as const };
        }
        const discussion = decodeDiscussion(WorkflowStore.jsonValue(row.input_json));
        if (Option.isNone(discussion) || discussion.value.mode !== "chat") {
          return { kind: "done" as const };
        }
        const auth = yield* readAutopilotAuth(runId, autopilotId);
        const executionId = yield* store.discussionExecutionId(runId);
        return {
          kind: "active" as const,
          row,
          steps,
          autopilot,
          discussion: discussion.value,
          auth,
          executionId,
        };
      }),
    );
    if (snapshot.kind !== "active") return { state: "done" as const };

    const { steps, autopilot, discussion, auth, executionId } = snapshot;

    // Handle resuming from a paused stage review in implementing phase.
    if (autopilot.phase === "implementing") {
      if (
        auth?.resumedFromReviewId !== undefined &&
        autopilot.activeReviewId === auth.resumedFromReviewId
      ) {
        const resumedReview = stageReviewsOf(steps).find(
          (item) => item.reviewId === auth.resumedFromReviewId,
        );
        const authCheck = yield* verifyAutopilotAuthorization(auth);
        if (authCheck.ok === "retryable_error") return { state: "pending" as const };
        if (authCheck.ok === false) {
          yield* discussionUpdates.withLock(
            runId,
            pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: `Autopilot paused: ${authCheck.reason}`,
              ...(resumedReview === undefined ? {} : { pausedAtReviewId: resumedReview.reviewId }),
            }),
          );
          return { state: "done" as const };
        }

        const clearResumedMarker = discussionUpdates.withLock(
          runId,
          Effect.gen(function* () {
            const latestAuth = yield* readAutopilotAuth(runId, autopilotId);
            if (latestAuth === undefined || latestAuth.resumedFromReviewId === undefined) return;
            const {
              resumedFromReviewId: _clrRev,
              resumedSeq: _clrSeq,
              resumedPauseRule: _clrRule,
              resumedSummaryKey: _clrSum,
              ...restAuth
            } = latestAuth;
            yield* keyValues
              .set(
                autopilotAuthKey(runId, autopilotId),
                WorkflowStore.jsonText(
                  encodeAutopilotAuth({ ...restAuth, updatedAt: yield* nowIsoTimestamp }),
                ),
              )
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
          }),
        );

        if (resumedReview === undefined) {
          yield* clearResumedMarker;
          yield* discussionUpdates.withLock(
            runId,
            pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason: "Autopilot paused: active stage review record could not be found.",
            }),
          );
          return { state: "done" as const };
        }
        if (resumedReview.status === "armed" || resumedReview.status === "reviewing") {
          yield* clearResumedMarker;
          return {
            state: "pending" as const,
            watchReview: { runId, reviewId: resumedReview.reviewId },
          };
        }

        const rootId = stageReviewRootId(resumedReview);
        const parentAuth = yield* readStageReviewAutoAuth(runId, rootId);
        const afterRunId = resumedReview.settledRunId ?? resumedReview.implementationRunId;
        const hasReusableSnapshot =
          resumedReview.report !== undefined &&
          (resumedReview.snapshotOid != null || resumedReview.snapshotRef != null);

        const dispatchFinalAuditRetry = Effect.fn("WorkflowEngine.dispatchFinalAuditRetry")(
          function* (idempotencySuffix: string) {
            if (!hasReusableSnapshot) {
              yield* discussionUpdates.withLock(
                runId,
                pauseAutopilotIfActiveLocked(runId, autopilotId, {
                  reason:
                    "Autopilot paused: final audit requires a frozen snapshot and independent review before delivery.",
                  pausedAtReviewId: resumedReview.reviewId,
                }),
              );
              return { state: "done" as const };
            }
            yield* discussionUpdates.withLock(
              runId,
              keyValues
                .set(
                  autopilotIntentKey(runId, autopilotId),
                  WorkflowStore.jsonText(
                    encodeAutopilotPendingIntent({
                      runId,
                      autopilotId,
                      discussionExecutionId: executionId,
                      kind: "final_audit",
                      idempotencyKey: `autopilot:${autopilotId}:final-audit:${idempotencySuffix}:${resumedReview.reviewId}`,
                      sourceTurn: resumedReview.reviewTurn ?? 0,
                      parentReviewId: resumedReview.reviewId,
                      ...(resumedReview.verdict === undefined
                        ? {}
                        : { verdict: resumedReview.verdict }),
                      createdAt: yield* nowIsoTimestamp,
                    }),
                  ),
                )
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            return yield* executeAutopilotIntent(runId, autopilotId);
          },
        );

        const dispatchResumeImplementationFollowUp = Effect.fn(
          "WorkflowEngine.dispatchResumeImplementationFollowUp",
        )(function* (params: {
          readonly isAdvance: boolean;
          readonly verdict?: DiscussionStageVerdict | undefined;
          readonly userApprovedContinuation?: boolean | undefined;
          readonly expectedPauseRule?: string | null | undefined;
          readonly expectedSummaryKey?: string | null | undefined;
          readonly afterRunIdOverride?: RunId | undefined;
          readonly promptVerdictFallback: DiscussionStageVerdict;
          readonly summaryNote: string;
        }) {
          const targetAfterRunId = params.afterRunIdOverride ?? afterRunId;
          if (targetAfterRunId === undefined || parentAuth === undefined) {
            yield* discussionUpdates.withLock(
              runId,
              pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason:
                  "Autopilot paused: missing implementation run or authorization baseline to continue.",
                pausedAtReviewId: resumedReview.reviewId,
              }),
            );
            return { state: "done" as const };
          }
          const publicProjection = projectPublicDiscussionTurns(discussion, steps);
          const resumeEpoch = auth.resumedSeq === undefined ? "" : `:seq:${auth.resumedSeq}`;
          const idempotencyKey = `autopilot:${autopilotId}:resume:${params.isAdvance ? "advance" : "revise"}:${resumedReview.reviewId}${resumeEpoch}`;
          const keyHash = yield* digest.digestHex(
            Digest.sha256,
            new TextEncoder().encode(`${runId}\0auto-revise\0${idempotencyKey}`),
          );
          const derivedIds = discussionStageReviewAutoReviseDerivedIds(keyHash);
          const reviewTurn = resumedReview.reviewTurn ?? Math.max(0, nextDiscussionTurn(steps) - 1);
          const nextStageNumber = params.isAdvance
            ? autopilot.stageCount + 1
            : Math.max(1, autopilot.stageCount);
          const nextStageTitle = params.isAdvance
            ? resumedReview.report?.remainingStages?.[0]?.trim() || `Stage ${nextStageNumber}`
            : resumedReview.stage;
          const targetRootId = params.isAdvance ? derivedIds.stageReviewId : rootId;
          const promptText = params.isAdvance
            ? formatAutopilotAdvancePrompt({
                runId,
                reviewTurn,
                stageNumber: nextStageNumber,
                completedStage: resumedReview.stage,
                originalQuestion: publicProjection.initialPublicRequirement,
                reviewSummaryMarkdown: params.summaryNote,
                nextStageHint: resumedReview.report?.remainingStages?.[0],
                remainingStages: resumedReview.report?.remainingStages,
                pauseAfterStagePass: autopilot.pauseAfterStagePass,
                pauseRule: autopilot.pauseRule,
              })
            : formatAutopilotRevisePrompt({
                runId,
                reviewTurn,
                stage: resumedReview.stage,
                revisionIndex: autopilot.revisionCount + 1,
                focus: resumedReview.focus,
                snapshotOid: resumedReview.snapshotOid,
                verdict: params.verdict ?? params.promptVerdictFallback,
                pauseRule: autopilot.pauseRule,
              });
          const now = yield* nowIsoTimestamp;
          const intentKey = stageReviewAutoReviseKey(runId, resumedReview.reviewId);
          const {
            disabledAutoStopReason: _dr,
            disabledReason: _dm,
            reauthorizedFromModelSelection: _rfm,
            reauthorizedFromRuntimeMode: _rfr,
            reauthorizedFromInteractionMode: _rfi,
            reauthorizedHistory: _rfh,
            ...cleanAuth
          } = parentAuth;
          const refreshedAuth: StageReviewAutoAuthRecord = {
            ...cleanAuth,
            rootReviewId: targetRootId,
            autopilotId,
            modelSelection: auth.resolvedModelSelection,
            runtimeMode: auth.implementer.runtimeMode,
            interactionMode: auth.expectedInteractionMode ?? cleanAuth.interactionMode,
            ...(auth.expectedWorktreePath === undefined
              ? {}
              : { expectedWorktreePath: auth.expectedWorktreePath }),
            authSessionId: auth.authSessionId,
            authSubject: auth.authSubject,
            createdAt: now,
          };
          const autoIntent: StageReviewAutoReviseIntent = {
            runId,
            rootReviewId: targetRootId,
            parentReviewId: resumedReview.reviewId,
            childReviewId: derivedIds.stageReviewId,
            autopilotId,
            actionKind: params.isAdvance ? "advance" : "revise",
            stageNumber: nextStageNumber,
            discussionExecutionId: executionId,
            threadId: resumedReview.threadId,
            afterRunId: targetAfterRunId,
            ...(resumedReview.implementationRunId === undefined
              ? {}
              : { implementationRunId: resumedReview.implementationRunId }),
            reviewTurn,
            autoRevisionIndex: params.isAdvance ? 0 : (resumedReview.autoRevisionCount ?? 0) + 1,
            maxAutoRevisions: 0,
            stage: nextStageTitle,
            ...(resumedReview.focus === undefined ? {} : { focus: resumedReview.focus }),
            followUps: autopilot.implementer.followUps,
            ...(resumedReview.snapshotOid === undefined
              ? {}
              : { snapshotOid: resumedReview.snapshotOid }),
            ...(params.verdict === undefined ? {} : { verdict: params.verdict }),
            ...(params.userApprovedContinuation === true ? { userApprovedContinuation: true } : {}),
            ...(params.expectedPauseRule === undefined
              ? {}
              : { expectedPauseRule: params.expectedPauseRule }),
            ...(params.expectedSummaryKey === undefined
              ? {}
              : { expectedSummaryKey: params.expectedSummaryKey }),
            idempotencyKey,
            commandId: derivedIds.commandId,
            messageId: derivedIds.messageId,
            promptText,
            createdAt: now,
          };
          yield* store.recordDiscussionBatch(runId, [], {
            sets: [
              {
                key: stageReviewAuthKey(runId, targetRootId),
                valueJson: WorkflowStore.jsonText(encodeStageReviewAutoAuth(refreshedAuth)),
              },
              {
                key: intentKey,
                valueJson: WorkflowStore.jsonText(encodeStageReviewAutoReviseIntent(autoIntent)),
              },
            ],
          });
          const executed = yield* executeStageReviewAutoReviseIntent(intentKey);
          return {
            state: executed.state,
            ...(executed.watchChild === undefined ? {} : { watchReview: executed.watchChild }),
          };
        });

        if (resumedReview.status === "awaiting_confirmation") {
          const livePauseRule = autopilot.pauseRule ?? null;
          const currentReviewSummaryKey: string | null | undefined =
            resumedReview.reviewTurn !== undefined
              ? ((yield* computeSummaryStepKey(steps, resumedReview.reviewTurn)) ?? null)
              : undefined;
          const ruleMatchesReviewConfirmation =
            auth.resumedPauseRule === undefined ||
            auth.resumedPauseRule === livePauseRule ||
            (livePauseRule === null && resumedReview.autoStopReason === "pause_rule_triggered");
          const summaryMatchesReviewConfirmation =
            auth.resumedSummaryKey === undefined ||
            auth.resumedSummaryKey === currentReviewSummaryKey;
          if (!ruleMatchesReviewConfirmation || !summaryMatchesReviewConfirmation) {
            yield* clearResumedMarker;
            yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                const latestSteps = yield* store.steps(runId);
                const curRev = stageReviewsOf(latestSteps).find(
                  (item) => item.reviewId === resumedReview.reviewId,
                );
                if (curRev === undefined || curRev.status !== "awaiting_confirmation") return;
                const { verdict: _staleVerdict, autoStopReason: _staleStop, ...baseRev } = curRev;
                yield* recordStageReviewLocked(runId, {
                  ...baseRev,
                  status: "reviewing",
                  updatedAt: yield* nowIsoTimestamp,
                });
              }),
            );
            return {
              state: "pending" as const,
              watchReview: { runId, reviewId: resumedReview.reviewId },
            };
          }
          let resumedVerdict = resumedReview.verdict;
          let evaluatedSummaryKey: string | null | undefined = currentReviewSummaryKey;
          const evaluatedPauseRule = livePauseRule;
          const isFinalAudit = resumedReview.isFinalAudit === true;
          if (
            resumedVerdict === undefined &&
            resumedReview.autoStopReason === "verdict_unavailable"
          ) {
            const refreshed = yield* refreshStageReviewSummaryVerdict(
              runId,
              discussion,
              resumedReview,
              autopilot.pauseRule,
            );
            if (refreshed.kind === "retry" && refreshed.superseded === true) {
              return { state: "pending" as const };
            }
            if (refreshed.kind === "no_verdict") {
              evaluatedSummaryKey = refreshed.summaryKey;
            }
            if (refreshed.kind === "verdict") {
              const recovered = refreshed.verdict;
              resumedVerdict = recovered;
              evaluatedSummaryKey = refreshed.summaryKey;
              // If recovering the previously missing verdict reveals a brand-new pause condition
              // (needs_human or active pauseRule trigger), surface it and pause for user review!
              const freshApAndCoverage = yield* discussionUpdates.withLock(
                runId,
                Effect.gen(function* () {
                  const latestSteps = yield* store.steps(runId);
                  const latestAp = autopilotOf(latestSteps);
                  if (
                    latestAp === null ||
                    latestAp.autopilotId !== autopilotId ||
                    latestAp.status !== "running"
                  ) {
                    return null;
                  }
                  const latestCoverage = inspectReviewIndependentCoverage(
                    latestSteps,
                    resumedReview,
                    parentAuth,
                  );
                  return { latestAp, latestCoverage };
                }),
              );
              if (freshApAndCoverage !== null) {
                const { latestAp, latestCoverage } = freshApAndCoverage;
                const hasPauseRule = Boolean(latestAp.pauseRule?.trim());
                const newlySurfacedPause =
                  recovered.decision === "needs_human" ||
                  (latestAp.pauseAfterStagePass && recovered.decision === "pass") ||
                  (hasPauseRule && recovered.pauseTriggered === true);
                if (newlySurfacedPause) {
                  const recoveredDecision = decideAutopilot(latestAp, {
                    phase: "implementing",
                    reviewId: resumedReview.reviewId,
                    ...(resumedReview.autopilotId === undefined
                      ? {}
                      : { reviewAutopilotId: resumedReview.autopilotId }),
                    reviewTurn: resumedReview.reviewTurn,
                    report: resumedReview.report,
                    verdict: recovered,
                    singleSelfReview: latestCoverage.singleSelfReview,
                    validIndependentReviewCount: latestCoverage.validIndependentReviewCount,
                    isFinalAudit,
                    stale: resumedReview.stale === true,
                  });
                  if (recoveredDecision._tag === "pause") {
                    const surfacedStopReason = recoveredDecision.pauseTriggered
                      ? "pause_rule_triggered"
                      : recovered.decision === "needs_human"
                        ? "needs_human"
                        : undefined;
                    yield* clearResumedMarker;
                    const committedRecoveredPause = yield* discussionUpdates.withLock(
                      runId,
                      Effect.gen(function* () {
                        const latestSteps = yield* store.steps(runId);
                        const curAp = autopilotOf(latestSteps);
                        const curRev = stageReviewsOf(latestSteps).find(
                          (item) => item.reviewId === resumedReview.reviewId,
                        );
                        if (
                          curAp === null ||
                          curAp.autopilotId !== autopilotId ||
                          !isDiscussionAutopilotActive(curAp) ||
                          curRev === undefined ||
                          curRev.status !== "awaiting_confirmation"
                        ) {
                          return "done" as const;
                        }
                        const liveSummaryKey =
                          (yield* computeSummaryStepKey(latestSteps, curRev.reviewTurn)) ?? null;
                        if (
                          liveSummaryKey !== evaluatedSummaryKey ||
                          curAp.pauseAfterStagePass !== latestAp.pauseAfterStagePass ||
                          (curAp.pauseRule ?? null) !== evaluatedPauseRule
                        ) {
                          const { verdict: _staleV, autoStopReason: _staleS, ...baseRev } = curRev;
                          yield* recordStageReviewLocked(runId, {
                            ...baseRev,
                            status: "reviewing",
                            updatedAt: yield* nowIsoTimestamp,
                          });
                          return "recheck" as const;
                        }
                        const { autoStopReason: _missingVerdict, ...baseReview } = curRev;
                        yield* recordStageReviewLocked(runId, {
                          ...baseReview,
                          verdict: recovered,
                          ...(surfacedStopReason ? { autoStopReason: surfacedStopReason } : {}),
                          updatedAt: yield* nowIsoTimestamp,
                        });
                        yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
                          reason: recoveredDecision.reason,
                          pauseTriggered: recoveredDecision.pauseTriggered,
                          pauseEvidence: recoveredDecision.pauseEvidence,
                          pausedAtReviewId: resumedReview.reviewId,
                          pausedPauseRule: evaluatedPauseRule,
                          ...(evaluatedSummaryKey === undefined
                            ? {}
                            : { pausedSummaryKey: evaluatedSummaryKey }),
                        });
                        return "done" as const;
                      }),
                    );
                    if (committedRecoveredPause === "recheck") {
                      return {
                        state: "pending" as const,
                        watchReview: { runId, reviewId: resumedReview.reviewId },
                      };
                    }
                    return { state: "done" as const };
                  }
                }
              }
            }
          }
          const shouldRevise =
            resumedVerdict?.decision === "revise" ||
            resumedReview.autoStopReason === "report_blocked" ||
            resumedReview.report?.status === "blocked";
          const goalCompleted = isAutopilotGoalCompleted({
            report: resumedReview.report,
            verdict: resumedVerdict,
            isFinalAudit,
          });

          if (isFinalAudit && !shouldRevise) {
            const summaryText =
              resumedVerdict?.reason ?? "Final independent audit passed and goal is delivered.";
            const confirmedPauseReasons:
              | ReadonlyArray<DiscussionStageReviewAutoStopReason>
              | undefined =
              resumedReview.autoStopReason === "pause_rule_triggered" ||
              resumedReview.autoStopReason === "needs_human"
                ? [resumedReview.autoStopReason]
                : undefined;
            const delivered = yield* commitAutopilotFinalDeliveryOrRecover({
              runId,
              autopilotId,
              reviewId: resumedReview.reviewId,
              expectedRunId: resumedReview.settledRunId ?? resumedReview.implementationRunId,
              ...(resumedVerdict === undefined ? {} : { verdict: resumedVerdict }),
              deliverySummary: summaryText,
              discussionProject: discussion.project,
              fromResume: true,
              ...(confirmedPauseReasons === undefined ? {} : { confirmedPauseReasons }),
            });
            if (delivered.state === "pending") {
              return { state: "pending" as const };
            }
            yield* clearResumedMarker;
            if (delivered.routeToRevise === true) {
              return yield* dispatchResumeImplementationFollowUp({
                isAdvance: false,
                ...(resumedVerdict === undefined
                  ? { userApprovedContinuation: true }
                  : { verdict: resumedVerdict }),
                expectedPauseRule: evaluatedPauseRule,
                ...(evaluatedSummaryKey === undefined
                  ? {}
                  : { expectedSummaryKey: evaluatedSummaryKey }),
                promptVerdictFallback: {
                  decision: "revise",
                  reason:
                    resumedVerdict?.reason ??
                    "Address the clarified final-audit blockers before re-running final audit.",
                  blockers: resumedVerdict?.blockers ?? [],
                },
                summaryNote:
                  "The user confirmed the final-audit clarification point. Resolve the remaining blockers so a fresh final audit can verify the full goal.",
              });
            }
            if (delivered.routeToAdvance === true) {
              return yield* dispatchResumeImplementationFollowUp({
                isAdvance: true,
                ...(resumedVerdict === undefined
                  ? { userApprovedContinuation: true }
                  : { verdict: resumedVerdict }),
                expectedPauseRule: evaluatedPauseRule,
                ...(evaluatedSummaryKey === undefined
                  ? {}
                  : { expectedSummaryKey: evaluatedSummaryKey }),
                promptVerdictFallback: {
                  decision: "pass",
                  reason: "User resumed Discussion Autopilot to finish remaining stages.",
                  blockers: [],
                },
                summaryNote:
                  "Final audit indicated remaining work before delivery. Continue cleanly toward finishing the remaining goal.",
              });
            }
            return {
              state: delivered.state,
              ...(delivered.watchChild === undefined ? {} : { watchReview: delivered.watchChild }),
            };
          }

          yield* clearResumedMarker;
          if (goalCompleted && !isFinalAudit) {
            return yield* dispatchFinalAuditRetry("initial");
          }
          const isAdvance = !shouldRevise;
          return yield* dispatchResumeImplementationFollowUp({
            isAdvance,
            ...(resumedVerdict === undefined
              ? { userApprovedContinuation: true }
              : { verdict: resumedVerdict }),
            expectedPauseRule: evaluatedPauseRule,
            ...(evaluatedSummaryKey === undefined
              ? {}
              : { expectedSummaryKey: evaluatedSummaryKey }),
            promptVerdictFallback: {
              decision: isAdvance ? "pass" : "revise",
              reason: "User resumed Discussion Autopilot and approved continuing.",
              blockers: [],
            },
            summaryNote:
              resumedVerdict === undefined
                ? "No structured stage verdict was recovered; the user explicitly approved continuing Discussion Autopilot."
                : "The user reviewed the pause condition and resumed Discussion Autopilot. Continue cleanly toward finishing the remaining goal.",
          });
        }

        let resumeAfterRunIdOverride: RunId | undefined;
        if (
          resumedReview.status === "failed" &&
          resumedReview.reasonCode === "missing_stage_report" &&
          resumedReview.isFinalAudit !== true &&
          resumedReview.implementationRunId !== undefined &&
          parentAuth !== undefined
        ) {
          const recoveryCohort = yield* inspectStageReviewCohortState({
            threadId: resumedReview.threadId,
            implementationRunId: resumedReview.implementationRunId,
            reviewId: resumedReview.reviewId,
            skipCache: true,
          });
          if (!recoveryCohort.ok) {
            if (recoveryCohort.kind === "transient_error") {
              return { state: "pending" as const };
            }
            yield* clearResumedMarker;
            yield* discussionUpdates.withLock(
              runId,
              pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason:
                  resumedReview.reason ??
                  "Autopilot paused: implementation thread is no longer available.",
                pausedAtReviewId: resumedReview.reviewId,
              }),
            );
            return { state: "done" as const };
          }
          if (recoveryCohort.hasLiveCohortWork || recoveryCohort.hasPendingUserRequest) {
            yield* discussionUpdates.withLock(
              runId,
              syncAutopilotWaitingOnUserLocked(
                runId,
                autopilotId,
                recoveryCohort.hasPendingUserRequest,
              ),
            );
            return { state: "pending" as const };
          }
          if (
            recoveryCohort.decodedReport === undefined ||
            recoveryCohort.latestCohortRun?.status !== "completed"
          ) {
            yield* discussionUpdates.withLock(
              runId,
              syncAutopilotWaitingOnUserLocked(runId, autopilotId, false),
            );
            resumeAfterRunIdOverride = recoveryCohort.latestCohortRun?.id;
          } else {
            const validatedRecovery = yield* Effect.result(
              validateDiscussionImplementationThread({
                discussionProject: parentAuth.project,
                threadId: resumedReview.threadId,
              }).pipe(provideDiscussionImplServices),
            );
            if (Result.isFailure(validatedRecovery)) {
              if (validatedRecovery.failure.retryable === true) {
                return { state: "pending" as const };
              }
              yield* clearResumedMarker;
              yield* discussionUpdates.withLock(
                runId,
                pauseAutopilotIfActiveLocked(runId, autopilotId, {
                  reason: "Autopilot paused: implementation thread is no longer available.",
                  pausedAtReviewId: resumedReview.reviewId,
                }),
              );
              return { state: "done" as const };
            }
            const threadShell = validatedRecovery.success.thread;
            let expectedWorktreePath = parentAuth.expectedWorktreePath;
            if (expectedWorktreePath === undefined) {
              if (parentAuth.workspace === "root") {
                expectedWorktreePath = null;
              } else {
                const anchorRun = recoveryCohort.cohortRuns.find(
                  (candidate) => candidate.id === resumedReview.implementationRunId,
                );
                if (
                  typeof anchorRun?.boundWorktreePath === "string" &&
                  anchorRun.boundWorktreePath.trim().length > 0 &&
                  anchorRun.boundWorktreePath === threadShell.worktreePath
                ) {
                  expectedWorktreePath = anchorRun.boundWorktreePath;
                }
              }
            }
            const workspaceAndModelMatch =
              expectedWorktreePath !== undefined &&
              parentAuth.expectedWorkspaceRoot !== undefined &&
              threadShell.projectId === parentAuth.project &&
              threadShell.worktreePath === expectedWorktreePath &&
              validatedRecovery.success.project?.workspaceRoot ===
                parentAuth.expectedWorkspaceRoot &&
              threadShell.runtimeMode === parentAuth.runtimeMode &&
              threadShell.interactionMode === parentAuth.interactionMode &&
              modelSelectionsEqual(threadShell.modelSelection, parentAuth.modelSelection);
            if (!workspaceAndModelMatch || expectedWorktreePath === undefined) {
              yield* clearResumedMarker;
              yield* discussionUpdates.withLock(
                runId,
                pauseAutopilotIfActiveLocked(runId, autopilotId, {
                  reason: "Autopilot paused: implementation workspace or model changed.",
                  pausedAtReviewId: resumedReview.reviewId,
                }),
              );
              return { state: "done" as const };
            }
            const verifiedWorktreePath = expectedWorktreePath;
            const { disabledAutoStopReason: _dr, disabledReason: _dm, ...cleanAuth } = parentAuth;
            const rearmed = yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                if ((yield* store.run(runId)) === undefined) return false;
                const latestSteps = yield* store.steps(runId);
                const curAp = autopilotOf(latestSteps);
                const curRev = stageReviewsOf(latestSteps).find(
                  (item) => item.reviewId === resumedReview.reviewId,
                );
                if (
                  curAp === null ||
                  curAp.autopilotId !== autopilotId ||
                  !isDiscussionAutopilotActive(curAp) ||
                  curRev === undefined ||
                  curRev.status !== "failed" ||
                  curRev.reasonCode !== "missing_stage_report"
                ) {
                  return false;
                }
                const now = yield* nowIsoTimestamp;
                const latestAuth = yield* readAutopilotAuth(runId, autopilotId);
                const nextKvSets: Array<{ readonly key: string; readonly valueJson: string }> = [
                  {
                    key: stageReviewAuthKey(runId, rootId),
                    valueJson: WorkflowStore.jsonText(
                      encodeStageReviewAutoAuth({
                        ...cleanAuth,
                        rootReviewId: rootId,
                        autopilotId,
                        expectedWorktreePath: verifiedWorktreePath,
                        authSessionId: auth.authSessionId,
                        authSubject: auth.authSubject,
                        createdAt: now,
                      }),
                    ),
                  },
                ];
                if (latestAuth !== undefined && latestAuth.resumedFromReviewId !== undefined) {
                  const {
                    resumedFromReviewId: _clrRev,
                    resumedSeq: _clrSeq,
                    resumedPauseRule: _clrRule,
                    resumedSummaryKey: _clrSum,
                    ...restAuth
                  } = latestAuth;
                  nextKvSets.push({
                    key: autopilotAuthKey(runId, autopilotId),
                    valueJson: WorkflowStore.jsonText(
                      encodeAutopilotAuth({ ...restAuth, updatedAt: now }),
                    ),
                  });
                }
                const {
                  reason: _prevReason,
                  reasonCode: _prevReasonCode,
                  settledRunId: _prevSettledRunId,
                  verdict: _prevVerdict,
                  autoStopReason: _prevAutoStopReason,
                  ...baseRev
                } = curRev;
                const rearmedReview: DiscussionStageReviewRecord = {
                  ...baseRev,
                  status: "armed",
                  updatedAt: now,
                };
                const seq = nextDiscussionStageReviewSeq(latestSteps);
                yield* store.recordDiscussionBatch(
                  runId,
                  [
                    {
                      name: discussionStageReviewStep(seq),
                      change: encodeStageReviewRecord(rearmedReview),
                    },
                  ],
                  { sets: nextKvSets },
                );
                return true;
              }),
            );
            if (!rearmed) {
              return { state: "done" as const };
            }
            return {
              state: "pending" as const,
              watchReview: { runId, reviewId: resumedReview.reviewId },
            };
          }
        }

        yield* clearResumedMarker;
        if (resumedReview.status === "failed" || resumedReview.status === "cancelled") {
          if (
            resumedReview.reasonCode === "thread_deleted_or_archived" ||
            resumedReview.reasonCode === "thread_unlinked"
          ) {
            yield* discussionUpdates.withLock(
              runId,
              pauseAutopilotIfActiveLocked(runId, autopilotId, {
                reason:
                  resumedReview.reason ??
                  "Autopilot paused: implementation thread is no longer available.",
                pausedAtReviewId: resumedReview.reviewId,
              }),
            );
            return { state: "done" as const };
          }
          if (resumedReview.isFinalAudit === true && hasReusableSnapshot) {
            return yield* dispatchFinalAuditRetry("retry");
          }
          if ((resumeAfterRunIdOverride ?? afterRunId) !== undefined && parentAuth !== undefined) {
            const failureNote =
              resumedReview.reason?.trim() ||
              "The previous stage review failed before finishing; verify implementation and submit a valid stage report.";
            return yield* dispatchResumeImplementationFollowUp({
              isAdvance: false,
              userApprovedContinuation: true,
              ...(resumeAfterRunIdOverride === undefined
                ? {}
                : { afterRunIdOverride: resumeAfterRunIdOverride }),
              promptVerdictFallback: {
                decision: "revise",
                reason: failureNote,
                blockers: [failureNote],
              },
              summaryNote: failureNote,
            });
          }
          yield* discussionUpdates.withLock(
            runId,
            pauseAutopilotIfActiveLocked(runId, autopilotId, {
              reason:
                resumedReview.reason ??
                "Autopilot paused: previous stage review failed and could not be resumed automatically.",
              pausedAtReviewId: resumedReview.reviewId,
            }),
          );
          return { state: "done" as const };
        }

        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: "Autopilot paused: active stage review is already completed.",
            pausedAtReviewId: resumedReview.reviewId,
          }),
        );
        return { state: "done" as const };
      }

      // Ensure active stage review watcher is attached if armed/reviewing; if awaiting_confirmation
      // became stale because pauseRule changed while paused, re-evaluate only its summary under the
      // live rule and re-attach review reconciliation instead of failing with a generic pause.
      const activeRev =
        autopilot.activeReviewId === undefined
          ? undefined
          : stageReviewsOf(steps).find((item) => item.reviewId === autopilot.activeReviewId);
      if (
        activeRev !== undefined &&
        (activeRev.status === "armed" || activeRev.status === "reviewing")
      ) {
        return {
          state: "pending" as const,
          watchReview: { runId, reviewId: activeRev.reviewId },
        };
      }
      if (
        activeRev !== undefined &&
        activeRev.status === "awaiting_confirmation" &&
        activeRev.reviewTurn !== undefined
      ) {
        const revSumStep = steps.find(
          (step) =>
            step.name === discussionSummaryStep(activeRev.reviewTurn!) &&
            step.status === "completed" &&
            step.result_json !== null,
        );
        const revDecodedSum =
          revSumStep?.result_json != null
            ? Option.getOrUndefined(
                decodeRoundSummary(WorkflowStore.jsonValue(revSumStep.result_json)),
              )
            : undefined;
        const liveRule = autopilot.pauseRule ?? null;
        const awaitingRuleStale =
          revDecodedSum !== undefined &&
          ((revDecodedSum.evaluatedPauseRule ?? null) !== liveRule ||
            (revSumStep?.ended_at != null &&
              auth?.ruleUpdatedAt !== undefined &&
              revSumStep.ended_at < auth.ruleUpdatedAt &&
              (liveRule !== null || revDecodedSum.stageVerdict?.pauseTriggered === true)));
        if (awaitingRuleStale) {
          const refreshedSummary = yield* refreshStageReviewSummaryVerdict(
            runId,
            discussion,
            activeRev,
            autopilot.pauseRule,
            { forceRerun: true },
          );
          if (refreshedSummary.kind === "retry") return { state: "pending" as const };
          const refreshed =
            refreshedSummary.kind === "verdict" ? refreshedSummary.verdict : undefined;
          if (refreshed !== undefined) {
            yield* discussionUpdates.withLock(
              runId,
              Effect.gen(function* () {
                const latestSteps = yield* store.steps(runId);
                const curRev = stageReviewsOf(latestSteps).find(
                  (item) => item.reviewId === activeRev.reviewId,
                );
                if (curRev === undefined || curRev.status !== "awaiting_confirmation") return;
                const { autoStopReason: _oldStop, ...baseRev } = curRev;
                yield* recordStageReviewLocked(runId, {
                  ...baseRev,
                  status: "reviewing",
                  verdict: refreshed,
                  updatedAt: yield* nowIsoTimestamp,
                });
              }),
            );
            return {
              state: "pending" as const,
              watchReview: { runId, reviewId: activeRev.reviewId },
            };
          }
        }
      }
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason:
            activeRev?.reason?.trim() ||
            "Autopilot paused: active stage review is no longer running.",
          ...(activeRev === undefined ? {} : { pausedAtReviewId: activeRev.reviewId }),
        }),
      );
      return { state: "done" as const };
    }

    // Phase === "discussing" (Hook 1): strictly public discussion turns only (P0-3).
    if (autopilot.status !== "running") return { state: "pending" as const };
    const latestTurn = nextDiscussionTurn(steps) - 1;
    const nextMessageName = discussionMessageStep(latestTurn + 1);
    const replyPrefix = `reply-${latestTurn}-`;
    const sealed =
      (yield* store.waitAt({ runId, wait: nextMessageName })) &&
      !steps.some((step) => step.name.startsWith(replyPrefix) && step.status === "running") &&
      !steps.some(
        (step) => step.name === discussionSummaryStep(latestTurn) && step.status === "running",
      ) &&
      (yield* store.mailNext([{ runId, wait: nextMessageName }])) === undefined;
    if (!sealed) return { state: "pending" as const };

    const publicProjection = projectPublicDiscussionTurns(discussion, steps);
    const latestPublic = publicProjection.latestPublicTurn;
    if (latestPublic === undefined) {
      yield* discussionUpdates.withLock(
        runId,
        pauseAutopilotIfActiveLocked(runId, autopilotId, {
          reason: "Discussion Autopilot requires at least one public discussion round.",
          pausedAtTurn: latestTurn,
        }),
      );
      return { state: "done" as const };
    }
    const targetPublicTurn = latestPublic.turn;
    const targetPublicMessage = latestPublic.message;
    const turnWasStopped = yield* store.marked(runId, discussionStopKey(targetPublicTurn));
    const snapshotPauseRule = autopilot.pauseRule ?? null;
    const clearResumedTurnMarkerLocked = discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const latestAuth = yield* readAutopilotAuth(runId, autopilotId);
        if (latestAuth === undefined || latestAuth.resumedFromTurn !== targetPublicTurn) return;
        const {
          resumedFromTurn: _clrTurn,
          resumedPauseRule: _clrRule,
          resumedSummaryKey: _clrSum,
          ...restAuth
        } = latestAuth;
        yield* keyValues
          .set(
            autopilotAuthKey(runId, autopilotId),
            WorkflowStore.jsonText(
              encodeAutopilotAuth({ ...restAuth, updatedAt: yield* nowIsoTimestamp }),
            ),
          )
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      }),
    );

    const currentTurnSummaryKey: string | null =
      (yield* computeSummaryStepKey(steps, targetPublicTurn)) ?? null;
    const resumedTurnConfirmedForCurrentState =
      auth?.resumedFromTurn === targetPublicTurn &&
      (auth.resumedPauseRule === undefined || auth.resumedPauseRule === snapshotPauseRule) &&
      (auth.resumedSummaryKey === undefined || auth.resumedSummaryKey === currentTurnSummaryKey);

    const isEmptyOrStoppedTurn =
      latestPublic.replies.length === 0 ||
      (turnWasStopped && targetPublicMessage.autopilotTurn !== undefined);
    let summary: DiscussionRoundSummary | undefined;
    let generatedFreshSummary = false;
    let evaluatedTurnSummaryKey: string | null = currentTurnSummaryKey;
    let decision: ReturnType<typeof decideAutopilot>;
    if (isEmptyOrStoppedTurn) {
      if (resumedTurnConfirmedForCurrentState) {
        yield* clearResumedTurnMarkerLocked;
        decision = {
          _tag: "continue_discussion",
          reason: "User resumed Discussion Autopilot after an empty or stopped discussion turn.",
          openPoints: [
            "The previous discussion round was stopped or produced no valid reply; resume planning and confirm readiness.",
          ],
        };
      } else {
        yield* discussionUpdates.withLock(
          runId,
          pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: turnWasStopped
              ? "Discussion turn was stopped before a plan verdict could be formed."
              : "No discussion member produced a valid public reply for this turn.",
            pausedAtTurn: targetPublicTurn,
          }),
        );
        return { state: "done" as const };
      }
    } else {
      const summaryStepRow = steps.find(
        (step) =>
          step.name === discussionSummaryStep(targetPublicTurn) &&
          step.status === "completed" &&
          step.result_json !== null,
      );
      const userClearedRuleOnResumedTurn =
        snapshotPauseRule === null && resumedTurnConfirmedForCurrentState;
      const summaryRuleMismatch =
        !userClearedRuleOnResumedTurn &&
        latestPublic.summary !== undefined &&
        (latestPublic.summary.evaluatedPauseRule ?? null) !== snapshotPauseRule;
      const summaryTimestampInvalidated =
        !userClearedRuleOnResumedTurn &&
        summaryStepRow?.ended_at != null &&
        auth?.ruleUpdatedAt !== undefined &&
        summaryStepRow.ended_at < auth.ruleUpdatedAt &&
        (snapshotPauseRule !== null || latestPublic.summary?.planVerdict?.pauseTriggered === true);
      const summaryInvalidatedByRule = summaryRuleMismatch || summaryTimestampInvalidated;
      if (summaryInvalidatedByRule) {
        autopilotPlanSummaryAttempted.delete(`${runId}:${autopilotId}:${targetPublicTurn}`);
      }
      summary = summaryInvalidatedByRule ? undefined : latestPublic.summary;
      const isAlreadyPlanConvergeTurn = targetPublicMessage.autopilotTurn?.kind === "plan_converge";
      if (
        summary?.planVerdict === undefined &&
        (!isAlreadyPlanConvergeTurn || summaryInvalidatedByRule)
      ) {
        const generated = yield* summarizeForAutopilotPlanVerdict(
          runId,
          autopilotId,
          discussion,
          targetPublicTurn,
          autopilot.pauseRule,
        );
        if (generated.kind === "stale") {
          return { state: "pending" as const };
        }
        if (generated.kind === "summary") {
          summary = generated.summary;
          generatedFreshSummary = true;
          evaluatedTurnSummaryKey = generated.summaryKey;
        }
      }

      const planVerdict = summary?.planVerdict;
      decision = decideAutopilot(autopilot, {
        phase: "discussing",
        turn: targetPublicTurn,
        ...(summary === undefined ? {} : { summary }),
        ...(planVerdict === undefined ? {} : { planVerdict }),
      });

      // Only honor resumedFromTurn when it matches the exact rule + summary version the user
      // confirmed at pause time (never overriding a freshly re-evaluated summary or new pause rule).
      if (resumedTurnConfirmedForCurrentState && !generatedFreshSummary) {
        yield* clearResumedTurnMarkerLocked;
        if (decision._tag === "pause") {
          decision =
            planVerdict?.decision === "ready"
              ? {
                  _tag: "launch_implementation",
                  reason: planVerdict.reason,
                  openPoints: planVerdict.openPoints,
                }
              : {
                  _tag: "continue_discussion",
                  reason: "User resumed Discussion Autopilot.",
                  openPoints:
                    planVerdict && planVerdict.openPoints.length > 0
                      ? planVerdict.openPoints
                      : ["The user resumed Autopilot; converge the plan and confirm readiness."],
                };
        }
      } else if (auth?.resumedFromTurn === targetPublicTurn) {
        yield* clearResumedTurnMarkerLocked;
      }
    }

    if (decision._tag === "pause") {
      const committedPlanPause = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const latestSteps = yield* store.steps(runId);
          const curAp = autopilotOf(latestSteps);
          if (
            curAp === null ||
            curAp.autopilotId !== autopilotId ||
            !isDiscussionAutopilotActive(curAp)
          ) {
            return "done" as const;
          }
          const liveSummaryKey =
            (yield* computeSummaryStepKey(latestSteps, targetPublicTurn)) ?? null;
          if (
            (curAp.pauseRule ?? null) !== snapshotPauseRule ||
            liveSummaryKey !== evaluatedTurnSummaryKey
          ) {
            return "recheck" as const;
          }
          yield* pauseAutopilotIfActiveLocked(runId, autopilotId, {
            reason: decision.reason,
            pauseTriggered: decision.pauseTriggered,
            pauseEvidence: decision.pauseEvidence,
            pausedAtTurn: targetPublicTurn,
            pausedPauseRule: snapshotPauseRule,
            pausedSummaryKey: evaluatedTurnSummaryKey,
          });
          return "done" as const;
        }),
      );
      return {
        state: committedPlanPause === "recheck" ? ("pending" as const) : ("done" as const),
      };
    }

    const now = yield* nowIsoTimestamp;
    const summaryMarkdown = summary?.markdown?.trim() || summary?.headline || undefined;
    const pendingIntent: AutopilotPendingIntent =
      decision._tag === "continue_discussion"
        ? {
            runId,
            autopilotId,
            discussionExecutionId: executionId,
            kind: "continue_discussion",
            idempotencyKey: `autopilot:${autopilotId}:converge:${latestTurn + 1}`,
            sourceTurn: latestTurn,
            openPoints: [...decision.openPoints],
            expectedPauseRule: snapshotPauseRule,
            createdAt: now,
          }
        : {
            runId,
            autopilotId,
            discussionExecutionId: executionId,
            kind: "launch_implementation",
            idempotencyKey: `autopilot:${autopilotId}:stage:${autopilot.stageCount + 1}`,
            sourceTurn: targetPublicTurn,
            stageNumber: autopilot.stageCount + 1,
            ...(summaryMarkdown === undefined ? {} : { planSummaryMarkdown: summaryMarkdown }),
            expectedPauseRule: snapshotPauseRule,
            createdAt: now,
          };

    const persisted = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        if ((yield* readAutopilotStop(runId, autopilotId)) !== undefined) return "done" as const;
        const latestSteps = yield* store.steps(runId);
        const currentAp = autopilotOf(latestSteps);
        if (
          currentAp === null ||
          currentAp.autopilotId !== autopilotId ||
          currentAp.status !== "running" ||
          currentAp.phase !== "discussing"
        ) {
          return "done" as const;
        }
        // Re-check public discussion version, pending public user input, and pauseRule before committing.
        const freshProjection = projectPublicDiscussionTurns(discussion, latestSteps);
        const freshWait = discussionMessageStep(nextDiscussionTurn(latestSteps));
        const stillWaiting = yield* store.waitAt({ runId, wait: freshWait });
        const hasQueuedPublic = yield* hasPendingPublicMail(runId, discussion, latestSteps);
        if (
          freshProjection.latestPublicTurn?.turn !== targetPublicTurn ||
          !stillWaiting ||
          hasQueuedPublic ||
          (currentAp.pauseRule ?? null) !== snapshotPauseRule
        ) {
          clearAutopilotPlanSummaryAttempts(runId, autopilotId);
          return "stale" as const;
        }
        const persistedIntent: AutopilotPendingIntent =
          pendingIntent.kind === "launch_implementation"
            ? { ...pendingIntent, initialImplStepSeq: nextDiscussionImplementationSeq(latestSteps) }
            : pendingIntent;
        yield* keyValues
          .set(
            autopilotIntentKey(runId, autopilotId),
            WorkflowStore.jsonText(encodeAutopilotPendingIntent(persistedIntent)),
          )
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
        return "persisted" as const;
      }),
    );
    if (persisted === "stale") return { state: "pending" as const };
    if (persisted !== "persisted") return { state: "done" as const };
    return yield* executeAutopilotIntent(runId, autopilotId);
  });
  const watchAutopilot = Effect.fn("WorkflowEngine.watchAutopilot")(function* (
    runId: string,
    autopilotId: string,
  ): Effect.fn.Return<void> {
    if (autopilotWatchers.has(runId)) return;
    const supervise = Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.subscribe(store.changes);
        while (true) {
          const outcome = yield* reconcileAutopilotStep(runId, autopilotId);
          if (outcome.watchReview !== undefined) {
            yield* watchStageReview(outcome.watchReview.runId, outcome.watchReview.reviewId);
          }
          if (outcome.state === "done") {
            const latestAp = autopilotOf(yield* store.steps(runId));
            if (
              latestAp === null ||
              latestAp.autopilotId !== autopilotId ||
              !isDiscussionAutopilotActive(latestAp)
            ) {
              return;
            }
          }
          yield* Effect.repeat(PubSub.take(changes), {
            until: (changed) => changed === runId,
          }).pipe(Effect.timeoutOption(STAGE_REVIEW_RECOVERY_EVERY));
        }
      }),
    );
    const fiber = yield* supervise.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Discussion autopilot watcher failed", cause).pipe(
              Effect.annotateLogs({ runId, autopilotId }),
            ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (autopilotWatchers.get(runId) === fiber) {
            autopilotWatchers.delete(runId);
          }
        }),
      ),
      Effect.forkIn(scope),
    );
    autopilotWatchers.set(runId, fiber);
  });
  const recoverAutopilots = Effect.gen(function* () {
    // Reconcile any crash-interrupted emergency stop markers with cleanupPending === true,
    // and adopt any stray durable pending-dispatch records left behind by a crash.
    const orphanDispatchRows = yield* keyValues
      .list(DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const row of orphanDispatchRows) {
      const decoded = decodeAutopilotPendingDispatch(row.valueJson);
      if (Option.isNone(decoded)) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        continue;
      }
      const pd = decoded.value;
      const stop = yield* readAutopilotStop(pd.runId, pd.autopilotId);
      if (stop !== undefined) {
        yield* executeScopedAutopilotStopCleanup(stop);
        continue;
      }
      if (
        (inFlightAutopilotDispatches.get(autopilotDispatchKey(pd.runId, pd.autopilotId)) ?? 0) > 0
      ) {
        continue;
      }
      const discRow = yield* store.run(pd.runId);
      const discSteps = discRow === undefined ? [] : yield* store.steps(pd.runId);
      const discAp = autopilotOf(discSteps);
      const stillActiveAutopilot =
        discRow !== undefined &&
        discRow.ended_at === null &&
        discAp !== null &&
        discAp.autopilotId === pd.autopilotId &&
        isDiscussionAutopilotActive(discAp);
      if (stillActiveAutopilot) continue;
      // Non-active/paused/deleted autopilot left a crash-orphaned pending dispatch: delete the marker
      // once its run is terminal or its command provably never landed, so root isn't stuck.
      const landing = yield* resolveAutopilotPendingDispatch(pd);
      const settled =
        landing.kind === "never_accepted" ||
        (landing.kind === "landed" &&
          landing.run.status !== "preparing" &&
          landing.run.status !== "starting" &&
          landing.run.status !== "running" &&
          landing.run.status !== "queued" &&
          landing.run.status !== "waiting");
      if (settled) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
      }
    }

    const stopRows = yield* keyValues
      .list(DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const row of stopRows) {
      const decoded = decodeAutopilotStop(row.valueJson);
      if (Option.isNone(decoded)) continue;
      if (decoded.value.cleanupPending === true) {
        yield* executeScopedAutopilotStopCleanup(decoded.value);
      }
    }

    const intentRows = yield* keyValues
      .list(DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const row of intentRows) {
      const decoded = decodeAutopilotPendingIntent(row.valueJson);
      if (Option.isNone(decoded)) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        continue;
      }
      const intent = decoded.value;
      const stop = yield* readAutopilotStop(intent.runId, intent.autopilotId);
      if (stop !== undefined) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        continue;
      }
      const steps = yield* stepsByPrefix(intent.runId, "autopilot-");
      const ap = autopilotOf(steps);
      if (
        ap === null ||
        ap.autopilotId !== intent.autopilotId ||
        !isDiscussionAutopilotActive(ap)
      ) {
        yield* keyValues
          .delete(row.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
        continue;
      }
      yield* watchAutopilot(intent.runId, intent.autopilotId);
    }
    const activeRunIds = yield* store.activeAutopilotDiscussionRunIds;
    for (const runId of activeRunIds) {
      const steps = yield* stepsByPrefix(runId, "autopilot-");
      const ap = autopilotOf(steps);
      if (ap === null || !isDiscussionAutopilotActive(ap)) continue;
      const stop = yield* readAutopilotStop(runId, ap.autopilotId);
      if (stop !== undefined) {
        const stopped = yield* Effect.result(
          discussionUpdates.withLock(runId, stopActiveAutopilotLocked(runId, stop.reason)),
        );
        if (Result.isSuccess(stopped) && stopped.success?.stopRecord?.cleanupPending === true) {
          yield* executeScopedAutopilotStopCleanup(stopped.success.stopRecord);
        }
        continue;
      }
      yield* watchAutopilot(runId, ap.autopilotId);
    }
  }).pipe(Effect.withSpan("Workflows.recoverAutopilots"));
  const recoverStageReviews = Effect.gen(function* () {
    yield* recoverOrphanedStageReviewIntents;
    yield* recoverOrphanedAutoReviseIntents;
    const runIds = yield* store.activeStageReviewDiscussionRunIds;
    for (const runId of runIds) {
      const row = yield* store.run(runId);
      if (row === undefined || row.ended_at !== null) continue;
      const steps = yield* stepsByPrefix(runId, "stage-review-");
      for (const review of stageReviewsOf(steps)) {
        if (review.status === "armed" || review.status === "reviewing") {
          yield* watchStageReview(runId, review.reviewId);
        } else if (review.status === "awaiting_confirmation") {
          yield* reconcileAwaitingStageReview(runId, review.reviewId, review);
        }
      }
    }
    yield* recoverAutopilots;
  }).pipe(Effect.withSpan("Workflows.recoverStageReviews"));
  const discussionInput = Effect.fn("Workflows.discussionInput")(function* (
    row: WorkflowStore.RunRow,
    reopening = false,
  ) {
    const input =
      row.workflow === DISCUSSION_WORKFLOW && row.input_json !== null
        ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
        : Option.none();
    if (
      Option.isNone(input) ||
      input.value.mode !== "chat" ||
      !input.value.chat ||
      (row.ended_at !== null && !reopening)
    ) {
      return yield* new WorkflowInputError({
        problem: reopening
          ? "Only an ended chat discussion can be reopened."
          : "This discussion is not open for messages.",
      });
    }
    return input.value;
  });
  const signal: Workflows["Service"]["signal"] = Effect.fn("Workflows.signal")(
    function* (address, value, options) {
      // A step queued for a place goes in when the pool gives it one, never on a signal. Refused
      // here too, so a signal to a queue step that is done is not kept for nothing.
      if ("wait" in address && (yield* store.queuesForPlace(address.runId, address.wait))) {
        return yield* notForQueue(address.wait);
      }
      // The CLI and MCP can also address a discussion wait directly.
      if ("wait" in address && /^message-[1-9]\d*$/.test(address.wait)) {
        const row = yield* store.run(address.runId);
        if (row?.workflow === DISCUSSION_WORKFLOW) {
          if (yield* store.signalSeen(options.id)) return "already_delivered" as const;
          const turn = Number(address.wait.slice("message-".length));
          const message = decodeDiscussionSignal(value);
          if (Option.isNone(message))
            return yield* new WorkflowInputError({ problem: "Choose a valid discussion message." });
          return yield* discussionUpdates.withLock(
            address.runId,
            Effect.gen(function* () {
              const current = yield* store.run(address.runId);
              if (!current)
                return yield* new WorkflowInputError({
                  problem: "This discussion no longer exists.",
                });
              const input = yield* discussionInput(current);
              return yield* sendDiscussion(address.runId, turn, input, message.value, options);
            }),
          );
        }
      }
      return yield* signalWait(address, value, options);
    },
  );
  const rerunStageReview = Effect.fn("WorkflowEngine.rerunStageReview")(function* (
    runId: string,
    action: { readonly reviewId: string; readonly idempotencyKey: string },
  ) {
    const keyHash = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${runId}\0rerun\0${action.reviewId}\0${action.idempotencyKey}`),
    );
    const rerunReviewId = `stage-review:rerun:${keyHash.slice(0, 24)}`;

    const toSupersededSteps = (rows: ReadonlyArray<WorkflowStore.StepRow>) =>
      rows.map(({ name, status, result_json, ended_at }) => ({
        name,
        status,
        result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
        endedAt: ended_at,
      }));

    // Phase 1 (locked precheck): verify discussion, target stage review, compareBase, and retained screenshots.
    const precheck = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const row = yield* requireRun(runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        if (row.ended_at !== null || row.status === "paused" || isDiscussionArchived(toRun(row))) {
          return yield* new WorkflowInputError({
            problem: "Stage review can only be re-run on an active, unarchived discussion.",
          });
        }
        const discussion = yield* discussionInput(row);
        const steps = yield* store.steps(runId);
        const allReviews = stageReviewsOf(steps);
        const alreadyCreated = allReviews.find((item) => item.reviewId === rerunReviewId);
        if (alreadyCreated !== undefined) {
          return {
            kind: "idempotent" as const,
            watch: alreadyCreated.status === "armed" || alreadyCreated.status === "reviewing",
          };
        }
        const source = allReviews.find((item) => item.reviewId === action.reviewId);
        if (source === undefined) {
          return yield* new WorkflowInputError({ problem: "Stage review not found." });
        }
        if (isDiscussionStageReviewSuperseded(toSupersededSteps(steps), source)) {
          return yield* new WorkflowInputError({
            problem: "This stage review has already been superseded by a newer review.",
          });
        }
        if (source.status !== "failed" && source.status !== "cancelled") {
          return yield* new WorkflowInputError({
            problem: "Only a failed or cancelled stage review can be re-run from its snapshot.",
          });
        }
        if (
          source.reasonCode === "thread_deleted_or_archived" ||
          source.reasonCode === "thread_unlinked" ||
          source.reasonCode === "newer_run_started"
        ) {
          return yield* new WorkflowInputError({
            problem: "This stage review can no longer be re-run from its snapshot.",
          });
        }
        if (
          source.report === undefined ||
          (source.snapshotOid == null && source.snapshotRef == null)
        ) {
          return yield* new WorkflowInputError({
            problem: "This stage review does not have a frozen snapshot and stage report to reuse.",
          });
        }
        if (allReviews.some((item) => item.status === "armed" || item.status === "reviewing")) {
          return yield* new WorkflowInputError({
            problem: "Another automatic stage review is already active in this discussion.",
          });
        }
        const pendingIntents = yield* readLaunchIntents(
          `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${runId}:`,
        );
        if (pendingIntents.some(({ intent }) => intent.stageReview !== undefined)) {
          return yield* new WorkflowInputError({
            problem: "Another automatic stage review is already being started in this discussion.",
          });
        }
        const pendingAutoRevise = yield* readPendingAutoReviseIntents(
          `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:`,
        );
        if (pendingAutoRevise.length > 0) {
          return yield* new WorkflowInputError({
            problem: "Another automatic stage review is already active in this discussion.",
          });
        }
        const roster = discussionRoster(discussion, steps);
        if (roster.activeMembers.length === 0) {
          return yield* new WorkflowInputError({
            problem: "Discussion has no active members available to review.",
          });
        }
        const linked = resolveDiscussionImplementations(
          steps
            .filter((step) => step.name.startsWith("impl-"))
            .map(({ name, status, result_json }) => ({
              name,
              status,
              result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
            })),
        );
        const link = linked.findLast((item) => item.threadId === source.threadId);
        if (link === undefined) {
          return yield* new WorkflowInputError({
            problem: "Implementation thread is no longer linked to this discussion.",
          });
        }
        // Only fall back to a turn's message attachments or compareBase when that turn was
        // verified as a public message belonging to THIS exact stage review and thread.
        const consumedSource = findConsumedStageReviewTurn(steps, source.reviewId);
        const verifiedConsumed =
          consumedSource !== null &&
          consumedSource.message.visibility === "public" &&
          consumedSource.message.reviewTarget?.stageReviewId === source.reviewId &&
          consumedSource.message.reviewTarget.threadId === source.threadId
            ? consumedSource
            : null;
        const consumedImageAttachments =
          verifiedConsumed?.message.materials?.attachments.filter(
            (attachment) => attachment.type === "image",
          ) ?? [];
        const nameById = new Map(
          consumedImageAttachments.map((attachment) => [attachment.id, attachment.name] as const),
        );
        const preparedImages =
          source.preparedAttachments?.filter((attachment) => attachment.type === "image") ?? [];
        let retainedScreenshotIds: ReadonlyArray<string> = source.screenshotAttachmentIds ?? [];
        if (retainedScreenshotIds.length === 0 && consumedImageAttachments.length > 0) {
          retainedScreenshotIds = consumedImageAttachments.map((attachment) => attachment.id);
        }
        const retainedScreenshots = retainedScreenshotIds.map((id, index) => {
          const name =
            nameById.get(id) ??
            preparedImages.find((attachment) => attachment.id === id)?.name ??
            (preparedImages.length === retainedScreenshotIds.length
              ? preparedImages[index]?.name
              : undefined);
          return name === undefined ? { id } : { id, name };
        });
        let hasCompareBase = false;
        let compareBase: string | null = null;
        if ("preparedCompareBase" in source && source.preparedCompareBase !== undefined) {
          hasCompareBase = true;
          compareBase = source.preparedCompareBase;
        } else if (verifiedConsumed !== null) {
          const priorReviewSnapshot = resolveDiscussionReviewSnapshot(
            steps
              .filter((step) => step.name.startsWith("review-"))
              .map(({ name, status, result_json }) => ({
                name,
                status,
                result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
              })),
            verifiedConsumed.turn,
          );
          if (priorReviewSnapshot !== null) {
            hasCompareBase = true;
            compareBase = priorReviewSnapshot.compareBase;
          }
        }
        const precheckExecutionId = yield* store.discussionExecutionId(runId);
        return {
          kind: "proceed" as const,
          discussion,
          source,
          executionId: precheckExecutionId,
          retainedScreenshotIds,
          retainedScreenshots,
          hasCompareBase,
          compareBase,
        };
      }),
    );
    if (precheck.kind === "idempotent") {
      if (precheck.watch) yield* watchStageReview(runId, rerunReviewId);
      return;
    }

    // Phase 2 (unlocked Git + attachment cloning): verify snapshot freshness without holding the discussion lock.
    const verified = yield* verifyReusableStageReviewSnapshot({
      discussionProject: precheck.discussion.project,
      threadId: precheck.source.threadId,
      implementationRunId: precheck.source.implementationRunId,
      settledRunId: precheck.source.settledRunId,
      snapshotOid: precheck.source.snapshotOid,
      snapshotRef: precheck.source.snapshotRef,
      preparedBranch: precheck.source.preparedBranch,
      preparedDirty: precheck.source.preparedDirty,
    }).pipe(provideDiscussionImplServices);
    if (!verified.ok) {
      return yield* new WorkflowInputError({ problem: verified.reason });
    }

    const clonedAttachments = yield* cloneRetainedStageReviewScreenshots(
      precheck.retainedScreenshots,
    ).pipe(provideDiscussionImplServices);
    let keepPendingForRestart = false;

    const dispatched = yield* Effect.ensuring(
      discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const row = yield* requireRun(runId);
          if (
            row.ended_at !== null ||
            row.status === "paused" ||
            isDiscussionArchived(toRun(row))
          ) {
            return yield* new WorkflowInputError({
              problem: "Stage review can only be re-run on an active, unarchived discussion.",
            });
          }
          const discussion = yield* discussionInput(row);
          const currentExecutionId = yield* store.discussionExecutionId(runId);
          if (currentExecutionId !== precheck.executionId) {
            return yield* new WorkflowInputError({
              problem: "Discussion was reopened while preparing re-review. Please retry.",
            });
          }
          const steps = yield* store.steps(runId);
          const allReviews = stageReviewsOf(steps);
          const existing = allReviews.find((item) => item.reviewId === rerunReviewId);
          if (existing !== undefined) {
            return {
              watch: existing.status === "armed" || existing.status === "reviewing",
            };
          }
          const currentSource = allReviews.find((item) => item.reviewId === action.reviewId);
          if (
            currentSource === undefined ||
            currentSource.reasonCode === "thread_deleted_or_archived" ||
            currentSource.reasonCode === "thread_unlinked" ||
            currentSource.reasonCode === "newer_run_started" ||
            isDiscussionStageReviewSuperseded(toSupersededSteps(steps), currentSource)
          ) {
            return yield* new WorkflowInputError({
              problem: "This stage review has already been superseded by a newer review.",
            });
          }
          if (allReviews.some((item) => item.status === "armed" || item.status === "reviewing")) {
            return yield* new WorkflowInputError({
              problem: "Another automatic stage review is already active in this discussion.",
            });
          }
          const pendingIntents = yield* readLaunchIntents(
            `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${runId}:`,
          );
          if (pendingIntents.some(({ intent }) => intent.stageReview !== undefined)) {
            return yield* new WorkflowInputError({
              problem:
                "Another automatic stage review is already being started in this discussion.",
            });
          }
          const pendingAutoRevise = yield* readPendingAutoReviseIntents(
            `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:`,
          );
          if (pendingAutoRevise.length > 0) {
            return yield* new WorkflowInputError({
              problem: "Another automatic stage review is already active in this discussion.",
            });
          }
          const roster = discussionRoster(discussion, steps);
          const activeMembers = roster.activeMembers;
          if (activeMembers.length === 0) {
            return yield* new WorkflowInputError({
              problem: "Discussion has no active members available to review.",
            });
          }
          const linked = resolveDiscussionImplementations(
            steps
              .filter((step) => step.name.startsWith("impl-"))
              .map(({ name, status, result_json }) => ({
                name,
                status,
                result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
              })),
          );
          const link = linked.findLast((item) => item.threadId === precheck.source.threadId);
          if (link === undefined) {
            return yield* new WorkflowInputError({
              problem: "Implementation thread is no longer linked to this discussion.",
            });
          }
          if (Option.isSome(threadManagement)) {
            const postShellResult = yield* Effect.result(
              threadManagement.value
                .getThreadShell(precheck.source.threadId)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            if (Result.isFailure(postShellResult)) {
              return yield* new WorkflowInputError({
                problem: "Could not verify implementation thread state. Please retry in a moment.",
              });
            }
            const postShell = postShellResult.success;
            if (
              postShell === null ||
              postShell.archivedAt !== null ||
              postShell.deletedAt !== null
            ) {
              return yield* new WorkflowInputError({
                problem: "Implementation thread was deleted or archived.",
              });
            }
            if (
              postShell.projectId !== verified.projectId ||
              postShell.worktreePath !== verified.worktreePath ||
              postShell.runtimeMode !== verified.runtimeMode ||
              postShell.interactionMode !== verified.interactionMode ||
              !modelSelectionsEqual(postShell.modelSelection, verified.modelSelection)
            ) {
              return yield* new WorkflowInputError({
                problem:
                  "Implementation thread workspace or settings changed while preparing re-review. Please retry.",
              });
            }
            if (Option.isSome(projectService) && verified.workspaceRoot !== null) {
              const postProjectResult = yield* Effect.result(
                projectService.value
                  .getById(ProjectId.make(verified.projectId))
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
              );
              if (
                Result.isFailure(postProjectResult) ||
                Option.isNone(postProjectResult.success) ||
                postProjectResult.success.value.workspaceRoot !== verified.workspaceRoot
              ) {
                return yield* new WorkflowInputError({
                  problem:
                    "Project workspace root changed while preparing re-review. Please retry.",
                });
              }
            }
            if (
              precheck.source.implementationRunId !== undefined ||
              precheck.source.settledRunId !== undefined
            ) {
              const freshCheck = yield* checkNewerImplementationRun(
                threadManagement.value,
                precheck.source.threadId,
                {
                  implementationRunId: precheck.source.implementationRunId,
                  settledRunId: precheck.source.settledRunId,
                },
              );
              if (freshCheck === "thread_gone") {
                return yield* new WorkflowInputError({
                  problem: "Implementation thread was deleted or archived.",
                });
              }
              if (freshCheck === "newer") {
                return yield* new WorkflowInputError({
                  problem:
                    "Implementation has newer runs since this snapshot was frozen. Start a fresh stage review or review manually instead.",
                });
              }
              if (freshCheck === "transient_error") {
                return yield* new WorkflowInputError({
                  problem: "Could not verify implementation run history. Please retry in a moment.",
                });
              }
            }
          }

          const targetTurn = nextDiscussionTurn(steps);
          const signalId = stageReviewSignalId(rerunReviewId, targetTurn);
          const address = { runId, wait: discussionMessageStep(targetTurn) };
          const pendingMail = yield* store.mailNext([address]);
          if (
            pendingMail !== undefined &&
            !isStageReviewSignalId(pendingMail.signalId, rerunReviewId)
          ) {
            return yield* new WorkflowInputError({
              problem:
                "Discussion already has a queued message. Wait for it or dequeue it before re-running stage review.",
            });
          }
          const waiting = yield* store.waitAt(address);
          if (!waiting && !(yield* store.discussionCanQueue(runId, targetTurn))) {
            return yield* new WorkflowInputError({
              problem: "Discussion is currently busy; wait for the active turn to finish.",
            });
          }

          const executionId = yield* store.discussionExecutionId(runId);
          const sanitizedReport = sanitizeStageReportForPublicDisplay(precheck.source.report!);
          const stage = stageReviewTitle(precheck.source.stage, sanitizedReport);
          const { models, runtimeMode } = latestDiscussionMessageDefaults(
            discussion,
            steps,
            roster.participants,
          );
          const automatic = precheck.source.followUps > 0 && activeMembers.length >= 2;
          const implementerLabel =
            link.label ??
            (link.member !== undefined ? roster.participants[link.member]?.name : undefined);
          const question = buildStageReviewServerQuestion({
            stage,
            focus: precheck.source.focus,
            implementerLabel,
            branch: verified.branch,
          });
          const screenshotImport =
            precheck.source.screenshotImport !== undefined
              ? {
                  submitted: precheck.source.screenshotImport.submitted,
                  imported: clonedAttachments.length,
                }
              : clonedAttachments.length > 0
                ? { submitted: clonedAttachments.length, imported: clonedAttachments.length }
                : undefined;

          // Snapshot re-review never re-enables unattended auto-revise or wakes the implementation
          // thread; it always settles at awaiting_confirmation for explicit human decision.
          const reviewTarget: DiscussionReviewTarget = {
            threadId: precheck.source.threadId,
            stageReviewId: rerunReviewId,
            stage,
            ...(precheck.source.focus === undefined ? {} : { focus: precheck.source.focus }),
            frozenTargetOid: verified.targetOid,
            ...(precheck.hasCompareBase ? { frozenCompareBase: precheck.compareBase } : {}),
            frozenSnapshotRef: verified.snapshotRef,
            frozenBranch: verified.branch,
            frozenDirty: verified.dirty,
            report: sanitizedReport,
            ...(screenshotImport ? { screenshotImport } : {}),
            ...(precheck.source.skippedOutsideRootScreenshotCount !== undefined &&
            precheck.source.skippedOutsideRootScreenshotCount > 0
              ? {
                  skippedOutsideRootScreenshotCount:
                    precheck.source.skippedOutsideRootScreenshotCount,
                }
              : {}),
          };
          const reviewMessage: DiscussionMessage = {
            question,
            visibility: "public",
            recipients: activeMembers,
            automatic,
            ...(automatic ? { followUps: precheck.source.followUps } : {}),
            ...(automatic && (precheck.source.autoSummarize ?? true)
              ? { autoSummarize: true }
              : {}),
            quotes: [],
            models,
            runtimeMode,
            reviewTarget,
            ...(clonedAttachments.length > 0
              ? { materials: { attachments: clonedAttachments } }
              : {}),
          };

          // Persist armed record with fixed preparedTurn and attachments BEFORE sending so a crash
          // between send and record converges cleanly on restart or retry without duplicate sends.
          const armedAt = yield* nowIsoTimestamp;
          const baseRecord = {
            reviewId: rerunReviewId,
            rootReviewId: rerunReviewId,
            parentReviewId: precheck.source.reviewId,
            threadId: precheck.source.threadId,
            ...(precheck.source.implementationRunId === undefined
              ? {}
              : { implementationRunId: precheck.source.implementationRunId }),
            ...(precheck.source.settledRunId === undefined
              ? {}
              : { settledRunId: precheck.source.settledRunId }),
            stage,
            ...(precheck.source.focus === undefined ? {} : { focus: precheck.source.focus }),
            followUps: precheck.source.followUps,
            ...(precheck.source.autoSummarize === undefined
              ? {}
              : { autoSummarize: precheck.source.autoSummarize }),
            discussionExecutionId: executionId,
            preparedTurn: targetTurn,
            preparedBranch: verified.branch,
            preparedDirty: verified.dirty,
            ...(precheck.hasCompareBase ? { preparedCompareBase: precheck.compareBase } : {}),
            ...(clonedAttachments.length > 0 ? { preparedAttachments: clonedAttachments } : {}),
            snapshotOid: verified.targetOid,
            snapshotRef: verified.snapshotRef,
            report: sanitizedReport,
            ...(screenshotImport ? { screenshotImport } : {}),
            ...(precheck.source.skippedOutsideRootScreenshotCount !== undefined &&
            precheck.source.skippedOutsideRootScreenshotCount > 0
              ? {
                  skippedOutsideRootScreenshotCount:
                    precheck.source.skippedOutsideRootScreenshotCount,
                }
              : {}),
            stale: false,
            createdAt: armedAt,
          };
          yield* recordStageReviewLocked(runId, {
            ...baseRecord,
            status: "armed",
            updatedAt: armedAt,
          });
          keepPendingForRestart = true;

          const sent = yield* Effect.result(
            sendDiscussionDetailed(
              runId,
              targetTurn,
              discussion,
              reviewMessage,
              { id: signalId },
              false,
              true,
            ),
          );
          if (Result.isFailure(sent)) {
            keepPendingForRestart = false;
            const { preparedAttachments: _discardPending, ...durableBase } = baseRecord;
            yield* recordStageReviewLocked(runId, {
              ...durableBase,
              ...(precheck.retainedScreenshotIds.length > 0
                ? { screenshotAttachmentIds: [...precheck.retainedScreenshotIds] }
                : {}),
              status: "failed",
              reasonCode: "dispatch_failed",
              reason: sent.failure.problem,
              updatedAt: yield* nowIsoTimestamp,
            });
            return yield* sent.failure;
          }

          let actualTurn = targetTurn;
          let actualAttachments = sent.success.retainedAttachmentIds;
          if (sent.success.delivery === "already_delivered") {
            const postSteps = yield* store.steps(runId);
            const consumed = findConsumedStageReviewTurn(postSteps, rerunReviewId);
            actualTurn = consumed?.turn ?? targetTurn;
            if (consumed?.message.materials?.attachments.length) {
              actualAttachments = consumed.message.materials.attachments.map((item) => item.id);
            }
          }
          yield* recordStageReviewLocked(runId, {
            ...baseRecord,
            status: "reviewing",
            reviewTurn: actualTurn,
            ...(actualAttachments.length > 0 ? { screenshotAttachmentIds: actualAttachments } : {}),
            updatedAt: yield* nowIsoTimestamp,
          });
          // retainMaterials copied pending-* files to retained workflow-* IDs; reclaim temp copies.
          keepPendingForRestart = false;
          return { watch: true as const };
        }),
      ),
      Effect.suspend(() =>
        keepPendingForRestart
          ? Effect.void
          : cleanupPendingStageReviewAttachments(clonedAttachments).pipe(
              provideDiscussionImplServices,
            ),
      ),
    );
    if (dispatched.watch) {
      yield* watchStageReview(runId, rerunReviewId);
    }
  });
  const startAutopilotAction = Effect.fn("WorkflowEngine.startAutopilotAction")(function* (
    runId: string,
    action: Extract<DiscussionAction["action"], { readonly _tag: "startAutopilot" }>,
    callerAuth: StageReviewCallerAuthorization | undefined,
  ) {
    const preRead = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const row = yield* requireRun(runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        if (row.ended_at !== null || row.status === "paused" || isDiscussionArchived(toRun(row))) {
          return yield* new WorkflowInputError({
            problem:
              "Discussion Autopilot can only be started on an active, unarchived discussion.",
          });
        }
        const discussion = yield* discussionInput(row);
        const steps = yield* store.steps(runId);
        return { discussion, steps };
      }),
    );
    const keyHash = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${runId}\0autopilot\0${action.idempotencyKey}`),
    );
    const autopilotId = `autopilot:${keyHash.slice(0, 24)}`;
    // Recognize idempotent retries before live branch-OID drift checks in preflight.
    const existingForKey = preRead.steps
      .filter((step) => step.name.startsWith("autopilot-") && step.result_json !== null)
      .map((step) =>
        Option.getOrUndefined(decodeAutopilotRecord(WorkflowStore.jsonValue(step.result_json!))),
      )
      .findLast((record) => record !== undefined && record.autopilotId === autopilotId);
    if (existingForKey !== undefined) {
      yield* verifyAutopilotCallerAuth(callerAuth);
      const shouldWatch = yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const steps = yield* store.steps(runId);
          const latest = autopilotOf(steps);
          return latest?.autopilotId === autopilotId && isDiscussionAutopilotActive(latest);
        }),
      );
      if (shouldWatch) {
        yield* interruptAutopilotWatcher(runId);
        yield* watchAutopilot(runId, autopilotId);
      }
      return;
    }
    const preflight = yield* validateAutopilotPreflight({
      runId,
      discussion: preRead.discussion,
      steps: preRead.steps,
      implementer: action.implementer,
      callerAuth,
    });
    const pauseRule = action.pauseRule?.trim() || undefined;
    const normalizedImplementer: DiscussionAutopilotImplementerConfig =
      preflight.resolvedContinueThreadId === undefined
        ? action.implementer
        : {
            continueThreadId: preflight.resolvedContinueThreadId,
            ...(preflight.resolvedMember === undefined ? {} : { member: preflight.resolvedMember }),
            modelSelection: preflight.resolvedModelSelection,
            workspace: preflight.resolvedWorkspace,
            runtimeMode: preflight.resolvedRuntimeMode,
            inheritMemberMemory: false,
            followUps: action.implementer.followUps,
          };

    const commitStart = Effect.gen(function* () {
      if (preflight.resolvedWorkspace === "root") {
        yield* assertRootWorkspaceAvailable({
          runId,
          discussionProject: preRead.discussion.project,
          projectId: preflight.projectId,
          workspaceRoot: preflight.workspaceRoot,
        });
      }
      return yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const row = yield* requireRun(runId);
          if (
            row.ended_at !== null ||
            row.status === "paused" ||
            isDiscussionArchived(toRun(row))
          ) {
            return yield* new WorkflowInputError({
              problem:
                "Discussion Autopilot can only be started on an active, unarchived discussion.",
            });
          }
          const steps = yield* store.steps(runId);
          const existing = autopilotOf(steps);
          if (existing?.autopilotId === autopilotId) {
            return {
              autopilotId,
              shouldWatch: isDiscussionAutopilotActive(existing),
            };
          }
          if (existing !== null && isDiscussionAutopilotActive(existing)) {
            return yield* new WorkflowInputError({
              problem: "Discussion Autopilot is already active on this discussion.",
            });
          }
          if (preflight.resolvedContinueThreadId !== undefined) {
            const latestLinkedImpls = resolveDiscussionImplementations(
              steps
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                })),
            );
            if (
              !latestLinkedImpls.some(
                (item) => item.threadId === preflight.resolvedContinueThreadId,
              )
            ) {
              return yield* new WorkflowInputError({
                problem: "Choose an implementation thread linked to this discussion.",
              });
            }
            const blockingReview = stageReviewsOf(steps).find(
              (review) =>
                review.threadId === preflight.resolvedContinueThreadId &&
                (review.status === "armed" || review.status === "reviewing"),
            );
            if (blockingReview !== undefined) {
              return yield* new WorkflowInputError({
                problem:
                  "An active stage review is already running on this implementation thread. Finish or cancel it before starting Autopilot.",
              });
            }
          }
          const now = yield* nowIsoTimestamp;
          const executionId = yield* store.discussionExecutionId(runId);
          const authRecord: AutopilotAuthRecord = {
            runId,
            autopilotId,
            discussionExecutionId: executionId,
            project: preflight.projectId,
            workspaceRoot: preflight.workspaceRoot,
            workspace: preflight.resolvedWorkspace,
            ...(preflight.expectedWorktreePath === undefined
              ? {}
              : { expectedWorktreePath: preflight.expectedWorktreePath }),
            expectedInteractionMode: preflight.resolvedInteractionMode,
            implementer: normalizedImplementer,
            resolvedModelSelection: preflight.resolvedModelSelection,
            ...(preflight.resolvedMember === undefined
              ? {}
              : { resolvedMember: preflight.resolvedMember }),
            ...(preflight.resolvedLabel === undefined
              ? {}
              : { resolvedLabel: preflight.resolvedLabel }),
            ...(preflight.initialBaseRef === undefined
              ? {}
              : { initialBaseRef: preflight.initialBaseRef }),
            ...(preflight.startBranch === undefined ? {} : { startBranch: preflight.startBranch }),
            ...(preflight.deliveryCompareBase === undefined
              ? {}
              : { deliveryCompareBase: preflight.deliveryCompareBase }),
            ...(preflight.deliveryCompareRef === undefined
              ? {}
              : { deliveryCompareRef: preflight.deliveryCompareRef }),
            authSessionId: preflight.callerAuth.sessionId,
            authSubject: preflight.callerAuth.subject,
            scopes: [...preflight.callerAuth.scopes],
            createdAt: now,
            updatedAt: now,
          };
          const record: DiscussionAutopilotRecord = {
            autopilotId,
            status: "running",
            phase: "discussing",
            implementer: normalizedImplementer,
            ...(action.pauseAfterStagePass ? { pauseAfterStagePass: true } : {}),
            ...(pauseRule === undefined ? {} : { pauseRule }),
            ...(preflight.initialBaseRef === undefined
              ? {}
              : { initialBaseRef: preflight.initialBaseRef }),
            ...(preflight.startBranch === undefined ? {} : { startBranch: preflight.startBranch }),
            ...(preflight.deliveryCompareBase === undefined
              ? {}
              : { deliveryCompareBase: preflight.deliveryCompareBase }),
            ...(preflight.deliveryCompareRef === undefined
              ? {}
              : { deliveryCompareRef: preflight.deliveryCompareRef }),
            ...(preflight.resolvedContinueThreadId === undefined
              ? {}
              : { activeThreadId: preflight.resolvedContinueThreadId }),
            stageCount: 0,
            revisionCount: 0,
            discussionRoundCount: 0,
            createdAt: now,
            updatedAt: now,
          };
          yield* recordAutopilotLocked(runId, record, {
            sets: [
              {
                key: autopilotAuthKey(runId, autopilotId),
                valueJson: WorkflowStore.jsonText(encodeAutopilotAuth(authRecord)),
              },
            ],
          });
          return { autopilotId, shouldWatch: true };
        }),
      );
    });
    const committed =
      preflight.resolvedWorkspace === "root"
        ? yield* autopilotRootLocks.withLock(
            normalizeWorkspaceRootLockKey(preflight.workspaceRoot),
            commitStart,
          )
        : yield* commitStart;
    if (committed.shouldWatch) {
      yield* interruptAutopilotWatcher(runId);
      yield* watchAutopilot(runId, committed.autopilotId);
    }
  });
  const evaluateAutopilotResumeState = Effect.fn("WorkflowEngine.evaluateAutopilotResumeState")(
    function* (runId: string, callerAuth: StageReviewCallerAuthorization | undefined) {
      if (Option.isNone(authSessions) || callerAuth === undefined) {
        return yield* new WorkflowInputError({
          problem: "Discussion Autopilot requires an authenticated session.",
        });
      }
      if (!callerAuth.scopes.includes(AuthOrchestrationOperateScope)) {
        return yield* new WorkflowInputError({
          problem: "Orchestration operate permission is required for Discussion Autopilot.",
        });
      }
      const sessionResult = yield* Effect.result(
        authSessions.value
          .getById({ sessionId: callerAuth.sessionId })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(sessionResult)) {
        return yield* new WorkflowInputError({
          problem: "Could not verify initiating session authorization.",
        });
      }
      const sessionRefusal = stageRevisionSessionRefusal(
        Option.getOrUndefined(sessionResult.success),
        yield* DateTime.now,
        Option.getOrUndefined(serverConfig),
      );
      if (sessionRefusal !== undefined) {
        return yield* new WorkflowInputError({ problem: sessionRefusal });
      }

      const row = yield* requireRun(runId);
      if (row.workflow !== DISCUSSION_WORKFLOW) {
        return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
      }
      const discussion = yield* discussionInput(row, true);
      const steps = yield* store.steps(runId);
      const latestEntry = autopilotLatestEntry(steps);
      const current = latestEntry?.record ?? null;
      const unrecoverable = (
        reasonCode: DiscussionAutopilotResumeUnrecoverableReason,
        reason: string,
      ) => ({
        kind: "unrecoverable" as const,
        result: {
          _tag: "unrecoverable" as const,
          ...(current === null ? {} : { autopilotId: current.autopilotId }),
          ...(latestEntry === null ? {} : { pausedSeq: latestEntry.seq }),
          reasonCode,
          reason,
        } satisfies DiscussionAutopilotResumePreflightResult,
      });

      if (row.ended_at !== null || row.status === "paused" || isDiscussionArchived(toRun(row))) {
        return unrecoverable(
          "discussion_inactive",
          "Discussion Autopilot can only be resumed on an active, unarchived discussion.",
        );
      }
      if (current === null) {
        return unrecoverable("not_paused", "No Discussion Autopilot exists on this discussion.");
      }
      if ((yield* readAutopilotStop(runId, current.autopilotId)) !== undefined) {
        return unrecoverable(
          "emergency_stopped",
          "This Discussion Autopilot was emergency-stopped and cannot be resumed.",
        );
      }
      if (current.status === "stopped" || current.status === "delivered") {
        return unrecoverable(
          "not_paused",
          "A stopped or delivered Discussion Autopilot cannot be resumed. Start a new Autopilot instead.",
        );
      }
      if (current.status !== "paused" && current.status !== "waiting_on_user") {
        return unrecoverable("not_paused", "Only a paused Discussion Autopilot can be resumed.");
      }
      const existingAuth = yield* readAutopilotAuth(runId, current.autopilotId);
      if (existingAuth === undefined) {
        return unrecoverable(
          "auth_missing",
          "Autopilot authorization is missing; start a new Autopilot instead.",
        );
      }
      const resolvedProjectResult = yield* Effect.result(
        resolveDiscussionProjectWorkspace(discussion.project).pipe(provideDiscussionImplServices),
      );
      if (
        Result.isFailure(resolvedProjectResult) ||
        resolvedProjectResult.success.workspaceRoot === undefined
      ) {
        return unrecoverable(
          "worktree_unverifiable",
          "Discussion Autopilot requires a project with a local workspace root.",
        );
      }
      const resolvedProject = resolvedProjectResult.success;
      const workspaceRoot = resolvedProject.workspaceRoot!;
      const repoLayout = yield* inspectWorkspaceRepoLayout(resolvedProject.projectId).pipe(
        provideDiscussionImplServices,
      );
      if (repoLayout !== "single") {
        return unrecoverable(
          "worktree_unverifiable",
          repoLayout === "multi"
            ? "Discussion Autopilot requires a single Git repository project."
            : "Could not verify single Git repository layout for this project.",
        );
      }
      if (Option.isSome(checkpointStore)) {
        const isGit = yield* Effect.result(
          checkpointStore.value
            .isGitRepository(workspaceRoot)
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(isGit) || !isGit.success) {
          return unrecoverable(
            "worktree_unverifiable",
            "Discussion Autopilot requires a Git repository workspace.",
          );
        }
      }

      const targetThreadId = current.activeThreadId ?? current.implementer.continueThreadId;
      const previousBinding: DiscussionAutopilotBindingSnapshot = {
        ...(targetThreadId === undefined ? {} : { threadId: targetThreadId }),
        workspace: existingAuth.workspace,
        modelSelection: existingAuth.resolvedModelSelection,
        runtimeMode: existingAuth.implementer.runtimeMode,
        interactionMode: existingAuth.expectedInteractionMode ?? "default",
      };

      const checkRootAvailable = (workspace: "worktree" | "root") =>
        workspace === "root"
          ? Effect.result(
              assertRootWorkspaceAvailable({
                runId,
                discussionProject: discussion.project,
                projectId: resolvedProject.projectId,
                workspaceRoot,
                resumingAutopilotId: current.autopilotId,
              }),
            )
          : Effect.succeed(Result.succeed(undefined));

      if (targetThreadId === undefined) {
        if (Option.isSome(managedPolicy)) {
          const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
          if (ceiling !== undefined && isRuntimeModeAbove(previousBinding.runtimeMode, ceiling)) {
            return unrecoverable(
              "runtime_mode_ceiling",
              "Administrator runtime mode limit does not permit this execution mode.",
            );
          }
        }
        const rootCheck = yield* checkRootAvailable(previousBinding.workspace);
        if (Result.isFailure(rootCheck)) {
          return unrecoverable("root_workspace_busy", rootCheck.failure.problem);
        }
        return {
          kind: "ok" as const,
          result: {
            _tag: "ready" as const,
            autopilotId: current.autopilotId,
            pausedSeq: latestEntry!.seq,
            binding: previousBinding,
          } satisfies DiscussionAutopilotResumePreflightResult,
          projectId: resolvedProject.projectId,
          workspaceRoot,
          targetThreadId: undefined,
          pinnedExpectedWorktreePath: existingAuth.expectedWorktreePath,
          currentWorktreePath: existingAuth.expectedWorktreePath,
          callerAuth,
        };
      }

      if (Option.isNone(threadManagement)) {
        return unrecoverable("thread_missing", "Thread management service is unavailable.");
      }
      const linkedImpls = resolveDiscussionImplementations(
        steps
          .filter((step) => step.name.startsWith("impl-"))
          .map(({ name, status, result_json }) => ({
            name,
            status,
            result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
          })),
      );
      if (!linkedImpls.some((item) => item.threadId === targetThreadId)) {
        return unrecoverable(
          "thread_unlinked",
          "Implementation thread was unlinked; start a new Autopilot instead.",
        );
      }
      const shellResult = yield* Effect.result(
        threadManagement.value
          .getThreadShell(targetThreadId)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      );
      if (Result.isFailure(shellResult) || shellResult.success === null) {
        return unrecoverable(
          "thread_missing",
          "Could not verify the target implementation thread for Discussion Autopilot.",
        );
      }
      const shell = shellResult.success;
      if (shell.archivedAt !== null || shell.deletedAt !== null) {
        return unrecoverable(
          "thread_archived_or_deleted",
          "The implementation thread was archived or deleted.",
        );
      }
      if (shell.settledOverride === "settled") {
        return unrecoverable(
          "thread_settled",
          "The implementation thread was settled by the user.",
        );
      }
      if (shell.projectId !== resolvedProject.projectId) {
        return unrecoverable(
          "thread_project_mismatch",
          "The implementation thread belongs to a different project.",
        );
      }
      if (shell.latestRunId === null) {
        return unrecoverable(
          "thread_no_runs",
          "The implementation thread has no run history yet; wait for its first run or start a new Autopilot thread.",
        );
      }
      const currentWorkspace: "worktree" | "root" =
        shell.worktreePath === null ? "root" : "worktree";
      const currentWorktreePath = shell.worktreePath;
      let pinnedExpectedWorktreePath = existingAuth.expectedWorktreePath;
      if (pinnedExpectedWorktreePath === undefined && existingAuth.workspace === "worktree") {
        if (current.activeReviewId !== undefined) {
          const activeRev = stageReviewsOf(steps).find(
            (item) => item.reviewId === current.activeReviewId,
          );
          if (activeRev !== undefined) {
            const revAuth = yield* readStageReviewAutoAuth(runId, stageReviewRootId(activeRev));
            if (revAuth?.expectedWorktreePath !== undefined) {
              pinnedExpectedWorktreePath = revAuth.expectedWorktreePath;
            }
          }
        }
        if (pinnedExpectedWorktreePath === undefined) {
          const runRecords = yield* Effect.result(
            threadManagement.value
              .getThreadRecords(targetThreadId, ["runs"])
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
          );
          if (Result.isSuccess(runRecords)) {
            const bound = runRecords.success.runs.find(
              (run) =>
                typeof run.boundWorktreePath === "string" &&
                run.boundWorktreePath.trim().length > 0,
            )?.boundWorktreePath;
            if (bound !== undefined) {
              pinnedExpectedWorktreePath = bound;
            }
          }
        }
      }
      if (currentWorkspace !== existingAuth.workspace) {
        if (
          existingAuth.workspace === "worktree" &&
          currentWorkspace === "root" &&
          pinnedExpectedWorktreePath === undefined
        ) {
          return unrecoverable(
            "worktree_unverifiable",
            "Could not verify the target implementation worktree path.",
          );
        }
        return unrecoverable(
          "workspace_changed",
          "Implementation thread workspace changed; restore the original workspace or start a new Autopilot.",
        );
      }
      if (
        pinnedExpectedWorktreePath !== undefined &&
        currentWorktreePath !== pinnedExpectedWorktreePath
      ) {
        return unrecoverable(
          "worktree_path_changed",
          "Implementation thread worktree path changed; restore the original worktree or start a new Autopilot.",
        );
      }
      if (currentWorkspace === "worktree") {
        if (currentWorktreePath === null || currentWorktreePath.trim().length === 0) {
          return unrecoverable(
            "worktree_unverifiable",
            "Could not verify the target implementation worktree path.",
          );
        }
        if (Option.isSome(gitVcsDriver)) {
          const worktreeVerified = yield* verifyDiscussionAutopilotWorktreeCheckout({
            worktreePath: currentWorktreePath,
            workspaceRoot,
          }).pipe(provideDiscussionImplServices);
          if (!worktreeVerified) {
            return unrecoverable(
              "worktree_unverifiable",
              "Could not verify the target implementation worktree in Git.",
            );
          }
        }
      }
      if (Option.isSome(managedPolicy)) {
        const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
        if (ceiling !== undefined && isRuntimeModeAbove(shell.runtimeMode, ceiling)) {
          return unrecoverable(
            "runtime_mode_ceiling",
            "Administrator runtime mode limit does not permit this execution mode.",
          );
        }
      }
      const rootCheck = yield* checkRootAvailable(currentWorkspace);
      if (Result.isFailure(rootCheck)) {
        return unrecoverable("root_workspace_busy", rootCheck.failure.problem);
      }
      const currentBinding: DiscussionAutopilotBindingSnapshot = {
        threadId: targetThreadId,
        workspace: currentWorkspace,
        modelSelection: shell.modelSelection,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
      };
      const changedFields = diffAutopilotBindingFields(previousBinding, currentBinding);
      const effectivePinnedWorktree = pinnedExpectedWorktreePath ?? currentWorktreePath;
      if (changedFields.length > 0) {
        return {
          kind: "ok" as const,
          result: {
            _tag: "reauthorize" as const,
            autopilotId: current.autopilotId,
            pausedSeq: latestEntry!.seq,
            previousBinding,
            currentBinding,
            changedFields,
          } satisfies DiscussionAutopilotResumePreflightResult,
          projectId: resolvedProject.projectId,
          workspaceRoot,
          targetThreadId,
          pinnedExpectedWorktreePath: effectivePinnedWorktree,
          currentWorktreePath,
          callerAuth,
        };
      }
      return {
        kind: "ok" as const,
        result: {
          _tag: "ready" as const,
          autopilotId: current.autopilotId,
          pausedSeq: latestEntry!.seq,
          binding: currentBinding,
        } satisfies DiscussionAutopilotResumePreflightResult,
        projectId: resolvedProject.projectId,
        workspaceRoot,
        targetThreadId,
        pinnedExpectedWorktreePath: effectivePinnedWorktree,
        currentWorktreePath,
        callerAuth,
      };
    },
  );
  const preflightDiscussionAutopilotResume: Workflows["Service"]["preflightDiscussionAutopilotResume"] =
    Effect.fn("Workflows.preflightDiscussionAutopilotResume")(function* (input, callerAuth) {
      const evaluated = yield* evaluateAutopilotResumeState(input.runId, callerAuth);
      return evaluated.result;
    });
  const previewDiscussionImplementationStart: Workflows["Service"]["previewDiscussionImplementationStart"] =
    Effect.fn("Workflows.previewDiscussionImplementationStart")(function* (input) {
      if (input.runId !== undefined) {
        const row = yield* requireRun(input.runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        const discussion = yield* discussionInput(row, true);
        const [discussionProject, requestedProject] = yield* Effect.all(
          [
            resolveDiscussionProjectWorkspace(discussion.project).pipe(
              provideDiscussionImplServices,
              Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
            ),
            resolveDiscussionProjectWorkspace(input.project).pipe(
              provideDiscussionImplServices,
              Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
            ),
          ],
          { concurrency: 2 },
        );
        if (discussionProject.projectId !== requestedProject.projectId) {
          return yield* new WorkflowInputError({
            problem: "Discussion does not belong to the requested project.",
          });
        }
        return yield* resolveDiscussionImplementationStartPoint({
          workspaceRoot: requestedProject.workspaceRoot,
          discussionBaseRef: discussion.baseRef,
          ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
        }).pipe(provideDiscussionImplServices);
      }
      const resolvedProject = yield* resolveDiscussionProjectWorkspace(input.project).pipe(
        provideDiscussionImplServices,
        Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
      );
      return yield* resolveDiscussionImplementationStartPoint({
        workspaceRoot: resolvedProject.workspaceRoot,
        ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
      }).pipe(provideDiscussionImplServices);
    });
  const resumeAutopilotAction = Effect.fn("WorkflowEngine.resumeAutopilotAction")(function* (
    runId: string,
    action: Extract<DiscussionAction["action"], { readonly _tag: "resumeAutopilot" }>,
    callerAuth: StageReviewCallerAuthorization | undefined,
  ) {
    const requestedBindingFingerprint =
      action.confirmedBinding === undefined
        ? undefined
        : autopilotBindingFingerprint(action.confirmedBinding);
    const preRead = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const row = yield* requireRun(runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        if (row.ended_at !== null || row.status === "paused" || isDiscussionArchived(toRun(row))) {
          return yield* new WorkflowInputError({
            problem:
              "Discussion Autopilot can only be resumed on an active, unarchived discussion.",
          });
        }
        const discussion = yield* discussionInput(row);
        const steps = yield* store.steps(runId);
        const latestEntry = autopilotLatestEntry(steps);
        const current = latestEntry?.record ?? null;
        if (current === null) {
          return yield* new WorkflowInputError({
            problem: "No Discussion Autopilot exists on this discussion.",
          });
        }
        // Check cross-instance atomic resume idempotency receipt BEFORE rejecting or re-confirming.
        const existingReceipt = yield* readAutopilotResumeReceipt(runId, action.idempotencyKey);
        if (existingReceipt.receipt !== undefined) {
          if (existingReceipt.receipt.autopilotId !== current.autopilotId) {
            return yield* new WorkflowInputError({
              problem:
                "This resume idempotencyKey was already used by a different Discussion Autopilot instance.",
            });
          }
          if (
            requestedBindingFingerprint !== undefined &&
            existingReceipt.receipt.bindingFingerprint !== undefined &&
            existingReceipt.receipt.bindingFingerprint !== requestedBindingFingerprint
          ) {
            return yield* new WorkflowInputError({
              problem:
                "This resume idempotencyKey was already used for different Discussion Autopilot settings.",
            });
          }
          return {
            kind: "idempotent" as const,
            discussion,
            steps,
            current,
            resumeReceiptKey: existingReceipt.key,
          };
        }
        // Legacy compatibility policy: expectedAutopilotId / expectedPausedSeq stay optional for
        // older clients; first-party Web/Mobile clients always send both, and cross-instance
        // idempotencyKey rejection above is unconditionally enforced for all callers.
        if (
          action.expectedAutopilotId !== undefined &&
          current.autopilotId !== action.expectedAutopilotId
        ) {
          return yield* new WorkflowInputError({
            problem: "Discussion Autopilot instance changed; refresh and retry.",
          });
        }
        if (
          action.expectedPausedSeq !== undefined &&
          latestEntry !== null &&
          latestEntry.seq !== action.expectedPausedSeq
        ) {
          return yield* new WorkflowInputError({
            problem:
              "Discussion Autopilot pause state changed; review the latest pause reason before resuming.",
          });
        }
        if (current.status === "running") {
          return {
            kind: "already_running" as const,
            discussion,
            steps,
            current,
            resumeReceiptKey: existingReceipt.key,
          };
        }
        if (current.status === "stopped" || current.status === "delivered") {
          return yield* new WorkflowInputError({
            problem:
              "A stopped or delivered Discussion Autopilot cannot be resumed. Start a new Autopilot instead.",
          });
        }
        if ((yield* readAutopilotStop(runId, current.autopilotId)) !== undefined) {
          return yield* new WorkflowInputError({
            problem: "This Discussion Autopilot was emergency-stopped and cannot be resumed.",
          });
        }
        return {
          kind: "proceed" as const,
          discussion,
          steps,
          current,
          resumeReceiptKey: existingReceipt.key,
        };
      }),
    );
    if (preRead.kind === "idempotent" || preRead.kind === "already_running") {
      return;
    }

    const evaluation = yield* evaluateAutopilotResumeState(runId, callerAuth);
    if (evaluation.kind === "unrecoverable") {
      return yield* new WorkflowInputError({ problem: evaluation.result.reason });
    }
    const evaluatedResult = evaluation.result;
    if (evaluatedResult._tag === "reauthorize") {
      if (action.confirmedBinding === undefined) {
        return yield* new WorkflowInputError({
          problem:
            "Implementation thread workspace, model, or permissions changed; confirm the updated settings to resume Autopilot.",
        });
      }
      if (
        action.expectedAutopilotId !== evaluatedResult.autopilotId ||
        action.expectedPausedSeq !== evaluatedResult.pausedSeq
      ) {
        return yield* new WorkflowInputError({
          problem:
            "Discussion Autopilot pause state changed; review the latest changes before resuming.",
        });
      }
      if (!autopilotBindingsEqual(action.confirmedBinding, evaluatedResult.currentBinding)) {
        return yield* new WorkflowInputError({
          problem:
            "Implementation thread settings changed again; review the latest changes before resuming.",
        });
      }
    } else if (
      action.confirmedBinding !== undefined &&
      !autopilotBindingsEqual(action.confirmedBinding, evaluatedResult.binding)
    ) {
      return yield* new WorkflowInputError({
        problem:
          "Implementation thread settings changed; review the latest settings before resuming.",
      });
    }
    const acceptedBinding =
      evaluatedResult._tag === "reauthorize"
        ? evaluatedResult.currentBinding
        : evaluatedResult.binding;
    const acceptedBindingFingerprint = autopilotBindingFingerprint(acceptedBinding);

    const commitResume = Effect.gen(function* () {
      if (acceptedBinding.workspace === "root") {
        yield* assertRootWorkspaceAvailable({
          runId,
          discussionProject: preRead.discussion.project,
          projectId: evaluation.projectId,
          workspaceRoot: evaluation.workspaceRoot,
          resumingAutopilotId: preRead.current.autopilotId,
        });
      }
      return yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          const row = yield* requireRun(runId);
          if (
            row.ended_at !== null ||
            row.status === "paused" ||
            isDiscussionArchived(toRun(row))
          ) {
            return yield* new WorkflowInputError({
              problem:
                "Discussion Autopilot can only be resumed on an active, unarchived discussion.",
            });
          }
          const steps = yield* store.steps(runId);
          const latestEntry = autopilotLatestEntry(steps);
          const current = latestEntry?.record ?? null;
          if (current === null || current.autopilotId !== preRead.current.autopilotId) {
            return yield* new WorkflowInputError({
              problem: "Discussion Autopilot changed while resuming.",
            });
          }
          const recheckedReceipt = yield* readAutopilotResumeReceipt(runId, action.idempotencyKey);
          if (recheckedReceipt.receipt !== undefined) {
            if (recheckedReceipt.receipt.autopilotId !== current.autopilotId) {
              return yield* new WorkflowInputError({
                problem:
                  "This resume idempotencyKey was already used by a different Discussion Autopilot instance.",
              });
            }
            if (
              requestedBindingFingerprint !== undefined &&
              recheckedReceipt.receipt.bindingFingerprint !== undefined &&
              recheckedReceipt.receipt.bindingFingerprint !== requestedBindingFingerprint
            ) {
              return yield* new WorkflowInputError({
                problem:
                  "This resume idempotencyKey was already used for different Discussion Autopilot settings.",
              });
            }
            return { autopilotId: current.autopilotId, shouldWatch: false as const };
          }
          if (
            action.expectedAutopilotId !== undefined &&
            current.autopilotId !== action.expectedAutopilotId
          ) {
            return yield* new WorkflowInputError({
              problem: "Discussion Autopilot instance changed; refresh and retry.",
            });
          }
          if (
            action.expectedPausedSeq !== undefined &&
            latestEntry !== null &&
            latestEntry.seq !== action.expectedPausedSeq
          ) {
            return yield* new WorkflowInputError({
              problem:
                "Discussion Autopilot pause state changed; review the latest pause reason before resuming.",
            });
          }
          if ((yield* readAutopilotStop(runId, current.autopilotId)) !== undefined) {
            return yield* new WorkflowInputError({
              problem: "This Discussion Autopilot was emergency-stopped and cannot be resumed.",
            });
          }
          if (current.status === "running") {
            return { autopilotId: current.autopilotId, shouldWatch: false as const };
          }
          if (current.status !== "paused" && current.status !== "waiting_on_user") {
            return yield* new WorkflowInputError({
              problem: "Only a paused Discussion Autopilot can be resumed.",
            });
          }
          const now = yield* nowIsoTimestamp;
          const executionId = yield* store.discussionExecutionId(runId);
          const existingAuth = yield* readAutopilotAuth(runId, current.autopilotId);
          if (existingAuth === undefined) {
            return yield* new WorkflowInputError({
              problem: "Autopilot authorization is missing; start a new Autopilot instead.",
            });
          }
          const lockedTargetThreadId =
            current.activeThreadId ?? current.implementer.continueThreadId;
          if (lockedTargetThreadId !== acceptedBinding.threadId) {
            return yield* new WorkflowInputError({
              problem:
                "Discussion Autopilot target thread changed while resuming; review and retry.",
            });
          }
          let reauthorizedBinding = false;
          let lockedExpectedWorktreePath =
            existingAuth.expectedWorktreePath ?? evaluation.pinnedExpectedWorktreePath;
          if (lockedTargetThreadId !== undefined) {
            const latestLinkedImpls = resolveDiscussionImplementations(
              steps
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                })),
            );
            if (!latestLinkedImpls.some((item) => item.threadId === lockedTargetThreadId)) {
              return yield* new WorkflowInputError({
                problem: "Implementation thread was unlinked; start a new Autopilot instead.",
              });
            }
            if (Option.isNone(threadManagement)) {
              return yield* new WorkflowInputError({
                problem: "Thread management service is unavailable.",
              });
            }
            const lockedShellResult = yield* Effect.result(
              threadManagement.value
                .getThreadShell(lockedTargetThreadId)
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            );
            if (Result.isFailure(lockedShellResult) || lockedShellResult.success === null) {
              return yield* new WorkflowInputError({
                problem:
                  "Could not verify the target implementation thread for Discussion Autopilot.",
              });
            }
            const lockedShell = lockedShellResult.success;
            if (lockedShell.archivedAt !== null || lockedShell.deletedAt !== null) {
              return yield* new WorkflowInputError({
                problem: "The implementation thread was archived or deleted.",
              });
            }
            if (lockedShell.settledOverride === "settled") {
              return yield* new WorkflowInputError({
                problem: "The implementation thread was settled by the user.",
              });
            }
            if (lockedShell.projectId !== evaluation.projectId) {
              return yield* new WorkflowInputError({
                problem: "The implementation thread belongs to a different project.",
              });
            }
            const lockedWorkspace: "worktree" | "root" =
              lockedShell.worktreePath === null ? "root" : "worktree";
            if (lockedWorkspace !== existingAuth.workspace) {
              return yield* new WorkflowInputError({
                problem:
                  "Implementation thread workspace changed; restore the original workspace or start a new Autopilot.",
              });
            }
            if (
              lockedExpectedWorktreePath !== undefined &&
              lockedShell.worktreePath !== lockedExpectedWorktreePath
            ) {
              return yield* new WorkflowInputError({
                problem:
                  "Implementation thread worktree path changed; restore the original worktree or start a new Autopilot.",
              });
            }
            if (Option.isSome(managedPolicy)) {
              const ceiling = managedPolicy.value.document?.limits?.maxRuntimeMode;
              if (ceiling !== undefined && isRuntimeModeAbove(lockedShell.runtimeMode, ceiling)) {
                return yield* new WorkflowInputError({
                  problem: "Administrator runtime mode limit does not permit this execution mode.",
                });
              }
            }
            const lockedLiveBinding: DiscussionAutopilotBindingSnapshot = {
              threadId: lockedTargetThreadId,
              workspace: lockedWorkspace,
              modelSelection: lockedShell.modelSelection,
              runtimeMode: lockedShell.runtimeMode,
              interactionMode: lockedShell.interactionMode,
            };
            const lockedPreviousBinding: DiscussionAutopilotBindingSnapshot = {
              threadId: lockedTargetThreadId,
              workspace: existingAuth.workspace,
              modelSelection: existingAuth.resolvedModelSelection,
              runtimeMode: existingAuth.implementer.runtimeMode,
              interactionMode: existingAuth.expectedInteractionMode ?? "default",
            };
            const lockedChanged =
              diffAutopilotBindingFields(lockedPreviousBinding, lockedLiveBinding).length > 0;
            if (!autopilotBindingsEqual(lockedLiveBinding, acceptedBinding)) {
              return yield* new WorkflowInputError({
                problem:
                  "Implementation thread settings changed while resuming; review the latest changes before resuming.",
              });
            }
            if (lockedChanged) {
              if (
                action.confirmedBinding === undefined ||
                !autopilotBindingsEqual(action.confirmedBinding, lockedLiveBinding)
              ) {
                return yield* new WorkflowInputError({
                  problem:
                    "Implementation thread workspace, model, or permissions changed; confirm the updated settings to resume Autopilot.",
                });
              }
              reauthorizedBinding = true;
            }
            lockedExpectedWorktreePath = lockedExpectedWorktreePath ?? lockedShell.worktreePath;
          }
          const nextPauseRule =
            action.pauseRule === undefined
              ? current.pauseRule
              : action.pauseRule === null
                ? undefined
                : action.pauseRule.trim() || undefined;
          const pauseRuleChangedOnResume = (nextPauseRule ?? null) !== (current.pauseRule ?? null);
          const preservedRuleUpdatedAt = pauseRuleChangedOnResume
            ? now
            : existingAuth.ruleUpdatedAt;
          const updatedImplementer: DiscussionAutopilotImplementerConfig = {
            ...current.implementer,
            modelSelection: acceptedBinding.modelSelection,
            runtimeMode: acceptedBinding.runtimeMode,
          };
          const {
            pauseReason: _r,
            pauseEvidence: _e,
            pauseTriggered: _t,
            pauseRule: _prevRule,
            ...baseRecord
          } = current;
          const updatedRecord: DiscussionAutopilotRecord = {
            ...baseRecord,
            implementer: updatedImplementer,
            status: "running",
            ...(action.pauseAfterStagePass === undefined
              ? {}
              : { pauseAfterStagePass: action.pauseAfterStagePass }),
            ...(nextPauseRule === undefined ? {} : { pauseRule: nextPauseRule }),
            updatedAt: now,
          };
          const publicProjection = projectPublicDiscussionTurns(preRead.discussion, steps);
          const latestPublicTurn = publicProjection.latestPublicTurn?.turn;
          const introducedNewPauseRuleOnResume =
            pauseRuleChangedOnResume && nextPauseRule !== undefined;
          const pausedRuleStillMatchesCurrent =
            existingAuth.pausedPauseRule === undefined ||
            existingAuth.pausedPauseRule === (current.pauseRule ?? null);
          const pausedTurnMatchesLatest =
            !introducedNewPauseRuleOnResume &&
            pausedRuleStillMatchesCurrent &&
            latestPublicTurn !== undefined &&
            existingAuth.pausedAtTurn !== undefined &&
            existingAuth.pausedAtTurn === latestPublicTurn;
          const isSummarylessPausedReview = (
            rev: DiscussionStageReviewRecord | undefined,
          ): boolean => {
            if (rev === undefined) return false;
            if (rev.status === "failed" || rev.status === "cancelled") return true;
            if (
              rev.status !== "awaiting_confirmation" ||
              rev.autoStopReason !== "verdict_unavailable"
            ) {
              return false;
            }
            if (rev.reviewTurn === undefined) return true;
            const sumStep = steps.find(
              (step) =>
                step.name === discussionSummaryStep(rev.reviewTurn!) &&
                step.status === "completed" &&
                step.result_json !== null,
            );
            const decodedSum =
              sumStep?.result_json != null
                ? Option.getOrUndefined(
                    decodeRoundSummary(WorkflowStore.jsonValue(sumStep.result_json)),
                  )
                : undefined;
            return decodedSum?.stageVerdict === undefined;
          };
          const activeRevForResume =
            current.activeReviewId === undefined
              ? undefined
              : stageReviewsOf(steps).find((item) => item.reviewId === current.activeReviewId);
          const pausedReviewMatchesActive =
            existingAuth.pausedAtReviewId !== undefined &&
            current.activeReviewId === existingAuth.pausedAtReviewId &&
            (isSummarylessPausedReview(activeRevForResume) ||
              (!introducedNewPauseRuleOnResume && pausedRuleStillMatchesCurrent));
          // When the user manually paused while Stage N was still running and then stopped the
          // stuck/quota-exhausted turn before resuming, the stage review settled to failed/cancelled
          // while already paused (without stamping pausedAtReviewId); resume it directly in one click.
          const settledFailedWhileManuallyPaused =
            existingAuth.pausedAtReviewId === undefined &&
            activeRevForResume !== undefined &&
            (activeRevForResume.status === "failed" || activeRevForResume.status === "cancelled");
          const resumedReviewIdForResume =
            pausedReviewMatchesActive && existingAuth.pausedAtReviewId !== undefined
              ? existingAuth.pausedAtReviewId
              : settledFailedWhileManuallyPaused
                ? activeRevForResume.reviewId
                : undefined;
          const preservedInitialBaseRef = isGitCommitOid(current.initialBaseRef)
            ? current.initialBaseRef
            : isGitCommitOid(existingAuth.initialBaseRef)
              ? existingAuth.initialBaseRef
              : undefined;
          const preservedStartBranch = current.startBranch ?? existingAuth.startBranch;
          const preservedDeliveryCompareBase = isGitCommitOid(current.deliveryCompareBase)
            ? current.deliveryCompareBase
            : isGitCommitOid(existingAuth.deliveryCompareBase)
              ? existingAuth.deliveryCompareBase
              : undefined;
          const preservedDeliveryCompareRef =
            current.deliveryCompareRef ?? existingAuth.deliveryCompareRef;
          const resumedSeq = nextDiscussionAutopilotSeq(steps);
          const refreshedAuth: AutopilotAuthRecord = {
            runId,
            autopilotId: current.autopilotId,
            discussionExecutionId: executionId,
            project: evaluation.projectId,
            workspaceRoot: evaluation.workspaceRoot,
            workspace: acceptedBinding.workspace,
            ...(lockedExpectedWorktreePath === undefined
              ? {}
              : { expectedWorktreePath: lockedExpectedWorktreePath }),
            expectedInteractionMode: acceptedBinding.interactionMode,
            implementer: updatedImplementer,
            resolvedModelSelection: acceptedBinding.modelSelection,
            ...(existingAuth.resolvedMember === undefined
              ? {}
              : { resolvedMember: existingAuth.resolvedMember }),
            ...(existingAuth.resolvedLabel === undefined
              ? {}
              : { resolvedLabel: existingAuth.resolvedLabel }),
            ...(preservedInitialBaseRef === undefined
              ? {}
              : { initialBaseRef: preservedInitialBaseRef }),
            ...(preservedStartBranch === undefined ? {} : { startBranch: preservedStartBranch }),
            ...(preservedDeliveryCompareBase === undefined
              ? {}
              : { deliveryCompareBase: preservedDeliveryCompareBase }),
            ...(preservedDeliveryCompareRef === undefined
              ? {}
              : { deliveryCompareRef: preservedDeliveryCompareRef }),
            authSessionId: evaluation.callerAuth.sessionId,
            authSubject: evaluation.callerAuth.subject,
            scopes: [...evaluation.callerAuth.scopes],
            ...(pausedTurnMatchesLatest && latestPublicTurn !== undefined
              ? {
                  resumedFromTurn: latestPublicTurn,
                  resumedSeq,
                  resumedPauseRule: nextPauseRule ?? null,
                  ...(existingAuth.pausedSummaryKey === undefined
                    ? {}
                    : { resumedSummaryKey: existingAuth.pausedSummaryKey }),
                }
              : {}),
            ...(resumedReviewIdForResume !== undefined
              ? {
                  resumedFromReviewId: resumedReviewIdForResume,
                  resumedSeq,
                  resumedPauseRule: nextPauseRule ?? null,
                  ...(existingAuth.pausedSummaryKey === undefined
                    ? {}
                    : { resumedSummaryKey: existingAuth.pausedSummaryKey }),
                }
              : {}),
            ...(preservedRuleUpdatedAt === undefined
              ? {}
              : { ruleUpdatedAt: preservedRuleUpdatedAt }),
            createdAt: existingAuth.createdAt,
            updatedAt: now,
          };
          const resumeReceipt: AutopilotResumeReceipt = {
            runId,
            autopilotId: current.autopilotId,
            idempotencyKey: action.idempotencyKey,
            pausedSeq: latestEntry!.seq,
            resumedSeq,
            bindingFingerprint: acceptedBindingFingerprint,
            resumedAt: now,
          };
          const kvSets: Array<{ readonly key: string; readonly valueJson: string }> = [
            {
              key: autopilotAuthKey(runId, current.autopilotId),
              valueJson: WorkflowStore.jsonText(encodeAutopilotAuth(refreshedAuth)),
            },
            {
              key: recheckedReceipt.key,
              valueJson: WorkflowStore.jsonText(encodeAutopilotResumeReceipt(resumeReceipt)),
            },
          ];
          if (current.activeReviewId !== undefined) {
            const activeRev = stageReviewsOf(steps).find(
              (item) => item.reviewId === current.activeReviewId,
            );
            if (activeRev !== undefined) {
              const revRootId = stageReviewRootId(activeRev);
              const revAuth = yield* readStageReviewAutoAuth(runId, revRootId);
              if (revAuth !== undefined) {
                const {
                  disabledAutoStopReason: _dr,
                  disabledReason: _dm,
                  ...cleanRevAuth
                } = revAuth;
                const syncRevBinding =
                  lockedTargetThreadId !== undefined && revAuth.threadId === lockedTargetThreadId;
                const priorHistory: Array<StageReviewAuthorizedBinding> = [
                  ...(revAuth.reauthorizedHistory ?? []),
                  ...(revAuth.reauthorizedFromModelSelection !== undefined
                    ? [
                        {
                          modelSelection: revAuth.reauthorizedFromModelSelection,
                          runtimeMode: revAuth.reauthorizedFromRuntimeMode ?? revAuth.runtimeMode,
                          interactionMode:
                            revAuth.reauthorizedFromInteractionMode ?? revAuth.interactionMode,
                        },
                      ]
                    : []),
                ];
                const previousRevBinding: StageReviewAuthorizedBinding = {
                  modelSelection: revAuth.modelSelection,
                  runtimeMode: revAuth.runtimeMode,
                  interactionMode: revAuth.interactionMode,
                };
                const nextReauthorizedHistory =
                  reauthorizedBinding &&
                  !priorHistory.some(
                    (entry) =>
                      modelSelectionsEqual(
                        entry.modelSelection,
                        previousRevBinding.modelSelection,
                      ) &&
                      entry.runtimeMode === previousRevBinding.runtimeMode &&
                      entry.interactionMode === previousRevBinding.interactionMode,
                  )
                    ? [...priorHistory, previousRevBinding]
                    : priorHistory;
                kvSets.push({
                  key: stageReviewAuthKey(runId, revRootId),
                  valueJson: WorkflowStore.jsonText(
                    encodeStageReviewAutoAuth({
                      ...cleanRevAuth,
                      ...(syncRevBinding
                        ? {
                            modelSelection: acceptedBinding.modelSelection,
                            runtimeMode: acceptedBinding.runtimeMode,
                            interactionMode: acceptedBinding.interactionMode,
                            ...(lockedExpectedWorktreePath === undefined
                              ? {}
                              : { expectedWorktreePath: lockedExpectedWorktreePath }),
                            ...(reauthorizedBinding
                              ? {
                                  reauthorizedFromModelSelection:
                                    revAuth.reauthorizedFromModelSelection ??
                                    revAuth.modelSelection,
                                  reauthorizedFromRuntimeMode:
                                    revAuth.reauthorizedFromRuntimeMode ?? revAuth.runtimeMode,
                                  reauthorizedFromInteractionMode:
                                    revAuth.reauthorizedFromInteractionMode ??
                                    revAuth.interactionMode,
                                  reauthorizedHistory: nextReauthorizedHistory,
                                }
                              : {}),
                          }
                        : {}),
                      authSessionId: evaluation.callerAuth.sessionId,
                      authSubject: evaluation.callerAuth.subject,
                    }),
                  ),
                });
              }
            }
          }
          clearAutopilotPlanSummaryAttempts(runId, current.autopilotId);
          yield* recordAutopilotLocked(runId, updatedRecord, { sets: kvSets });
          return { autopilotId: current.autopilotId, shouldWatch: true as const };
        }),
      );
    });
    const resumed =
      acceptedBinding.workspace === "root"
        ? yield* autopilotRootLocks.withLock(
            normalizeWorkspaceRootLockKey(evaluation.workspaceRoot),
            commitResume,
          )
        : yield* commitResume;
    if (resumed.shouldWatch) {
      yield* interruptAutopilotWatcher(runId);
      yield* watchAutopilot(runId, resumed.autopilotId);
    }
  });
  const stopAutopilotAction = Effect.fn("WorkflowEngine.stopAutopilotAction")(function* (
    runId: string,
    action: Extract<DiscussionAction["action"], { readonly _tag: "stopAutopilot" }>,
  ) {
    const stopReason = action.reason?.trim() || "Emergency stop requested.";
    // Phase 1 (locked): atomically persist the scoped durable stop marker + status="stopped" FIRST
    // so no future dispatch or restart can revive it. Never sweep unrelated reviews/runs on terminal autopilots.
    const stopOutcome = yield* discussionUpdates.withLock(
      runId,
      Effect.gen(function* () {
        const row = yield* requireRun(runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        const stopped = yield* stopActiveAutopilotLocked(runId, stopReason);
        if (stopped === null) {
          return yield* new WorkflowInputError({
            problem: "No Discussion Autopilot exists on this discussion.",
          });
        }
        return stopped;
      }),
    );
    // Phase 2 (unlocked): interrupt strictly scoped implementation runs and delegated tasks,
    // clearing cleanupPending once complete (and recoverable on restart if interrupted mid-cleanup).
    if (stopOutcome.alreadyTerminal) {
      if (
        stopOutcome.record.status === "stopped" &&
        stopOutcome.stopRecord?.cleanupPending === true
      ) {
        yield* executeScopedAutopilotStopCleanup(stopOutcome.stopRecord);
      }
      return;
    }
    if (stopOutcome.stopRecord !== undefined) {
      yield* executeScopedAutopilotStopCleanup(stopOutcome.stopRecord);
    }
  });
  const updateDiscussion: Workflows["Service"]["updateDiscussion"] = Effect.fn(
    "Workflows.updateDiscussion",
  )(
    function* ({ runId, turn, action }, callerAuth?: StageReviewCallerAuthorization) {
      if (action._tag === "rerunStageReview") {
        return yield* rerunStageReview(runId, action);
      }
      if (action._tag === "startAutopilot") {
        return yield* startAutopilotAction(runId, action, callerAuth);
      }
      if (action._tag === "resumeAutopilot") {
        return yield* resumeAutopilotAction(runId, action, callerAuth);
      }
      if (action._tag === "stopAutopilot") {
        return yield* stopAutopilotAction(runId, action);
      }
      const row = yield* requireRun(runId);
      if (row.workflow !== DISCUSSION_WORKFLOW)
        return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
      if (action._tag === "pauseAutopilot") {
        const steps = yield* store.steps(runId);
        const current = autopilotOf(steps);
        if (current === null) {
          return yield* new WorkflowInputError({
            problem: "No Discussion Autopilot exists on this discussion.",
          });
        }
        if (current.status === "paused") return;
        if (current.status === "stopped" || current.status === "delivered") {
          return yield* new WorkflowInputError({
            problem: "Discussion Autopilot has already finished.",
          });
        }
        const activeImplReview =
          current.phase === "implementing" && current.activeReviewId !== undefined
            ? stageReviewsOf(steps).find((item) => item.reviewId === current.activeReviewId)
            : undefined;
        // Never stamp pausedAtTurn on a manual discussing pause (so resuming never bypasses an
        // unseen pauseRule/needs_human verdict), and only stamp pausedAtReviewId when the active
        // stage review has already settled (in-flight reviews stamp it upon settlement).
        const settledPausedReviewId =
          activeImplReview !== undefined &&
          activeImplReview.status !== "armed" &&
          activeImplReview.status !== "reviewing"
            ? activeImplReview.reviewId
            : undefined;
        yield* pauseAutopilotIfActiveLocked(runId, current.autopilotId, {
          reason: action.reason?.trim() || "Paused by user.",
          pauseTriggered: false,
          ...(settledPausedReviewId === undefined
            ? {}
            : { pausedAtReviewId: settledPausedReviewId }),
        });
        clearAutopilotPlanSummaryAttempts(runId, current.autopilotId);
        yield* interruptAutopilotWatcher(runId);
        return;
      }
      if (action._tag === "updateAutopilotRule") {
        if (Option.isNone(authSessions) || callerAuth === undefined) {
          return yield* new WorkflowInputError({
            problem: "Updating autopilot rules requires an authenticated session.",
          });
        }
        if (!callerAuth.scopes.includes(AuthOrchestrationOperateScope)) {
          return yield* new WorkflowInputError({
            problem: "Orchestration operate permission is required to update autopilot rules.",
          });
        }
        const sessionResult = yield* Effect.result(
          authSessions.value
            .getById({ sessionId: callerAuth.sessionId })
            .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
        );
        if (Result.isFailure(sessionResult)) {
          return yield* new WorkflowInputError({
            problem: "Could not verify initiating session authorization.",
          });
        }
        const sessionRefusal = stageRevisionSessionRefusal(
          Option.getOrUndefined(sessionResult.success),
          yield* DateTime.now,
          Option.getOrUndefined(serverConfig),
        );
        if (sessionRefusal !== undefined) {
          return yield* new WorkflowInputError({ problem: sessionRefusal });
        }
        const steps = yield* store.steps(runId);
        const current = autopilotOf(steps);
        if (current === null) {
          return yield* new WorkflowInputError({
            problem: "No Discussion Autopilot exists on this discussion.",
          });
        }
        if (current.status === "stopped" || current.status === "delivered") {
          return yield* new WorkflowInputError({
            problem: "Cannot update pause rule on a finished Discussion Autopilot.",
          });
        }
        const nextPauseRule =
          action.pauseRule === undefined
            ? current.pauseRule
            : action.pauseRule?.trim() || undefined;
        const ruleChanged = (nextPauseRule ?? null) !== (current.pauseRule ?? null);
        const { pauseRule: _prevRule, ...baseRecord } = current;
        const now = yield* nowIsoTimestamp;
        const existingAuth = yield* readAutopilotAuth(runId, current.autopilotId);
        let updatedAuth: AutopilotAuthRecord | undefined;
        if (existingAuth !== undefined) {
          if (ruleChanged) {
            const activeRevForRule =
              current.activeReviewId === undefined
                ? undefined
                : stageReviewsOf(steps).find((item) => item.reviewId === current.activeReviewId);
            const revSumStepForRule =
              activeRevForRule?.reviewTurn === undefined
                ? undefined
                : steps.find(
                    (step) =>
                      step.name === discussionSummaryStep(activeRevForRule.reviewTurn!) &&
                      step.status === "completed" &&
                      step.result_json !== null,
                  );
            const revDecodedSumForRule =
              revSumStepForRule?.result_json != null
                ? Option.getOrUndefined(
                    decodeRoundSummary(WorkflowStore.jsonValue(revSumStepForRule.result_json)),
                  )
                : undefined;
            const keepSummarylessPausedReview =
              existingAuth.pausedAtReviewId !== undefined &&
              existingAuth.pausedAtReviewId === current.activeReviewId &&
              activeRevForRule !== undefined &&
              (activeRevForRule.status === "failed" ||
                activeRevForRule.status === "cancelled" ||
                (activeRevForRule.status === "awaiting_confirmation" &&
                  activeRevForRule.autoStopReason === "verdict_unavailable" &&
                  revDecodedSumForRule?.stageVerdict === undefined));
            const keepPendingMissingReportResume =
              isDiscussionAutopilotActive(current) &&
              existingAuth.resumedFromReviewId !== undefined &&
              existingAuth.resumedFromReviewId === current.activeReviewId &&
              activeRevForRule !== undefined &&
              activeRevForRule.status === "failed" &&
              activeRevForRule.reasonCode === "missing_stage_report" &&
              activeRevForRule.isFinalAudit !== true;
            const {
              pausedAtTurn: _pt,
              pausedAtReviewId: _pr,
              pausedPauseRule: _ppr,
              pausedSummaryKey: _psk,
              resumedFromTurn: _rt,
              resumedFromReviewId: _rr,
              resumedSeq: _rs,
              resumedPauseRule: _rpr,
              resumedSummaryKey: _rsk,
              ...restAuth
            } = existingAuth;
            updatedAuth = {
              ...restAuth,
              ...(keepSummarylessPausedReview && existingAuth.pausedAtReviewId !== undefined
                ? {
                    pausedAtReviewId: existingAuth.pausedAtReviewId,
                    pausedPauseRule: nextPauseRule ?? null,
                  }
                : {}),
              ...(keepPendingMissingReportResume && existingAuth.resumedFromReviewId !== undefined
                ? {
                    resumedFromReviewId: existingAuth.resumedFromReviewId,
                    ...(existingAuth.resumedSeq === undefined
                      ? {}
                      : { resumedSeq: existingAuth.resumedSeq }),
                    resumedPauseRule: nextPauseRule ?? null,
                  }
                : {}),
              ruleUpdatedAt: now,
              updatedAt: now,
            };
          } else {
            updatedAuth = { ...existingAuth, ruleUpdatedAt: now, updatedAt: now };
          }
        }
        yield* recordAutopilotLocked(
          runId,
          {
            ...baseRecord,
            ...(action.pauseAfterStagePass === undefined
              ? {}
              : { pauseAfterStagePass: action.pauseAfterStagePass }),
            ...(nextPauseRule === undefined ? {} : { pauseRule: nextPauseRule }),
            updatedAt: now,
          },
          updatedAuth === undefined
            ? undefined
            : {
                sets: [
                  {
                    key: autopilotAuthKey(runId, current.autopilotId),
                    valueJson: WorkflowStore.jsonText(encodeAutopilotAuth(updatedAuth)),
                  },
                ],
              },
        );
        clearAutopilotPlanSummaryAttempts(runId, current.autopilotId);
        return;
      }
      if (action._tag === "rename") {
        const title = action.title.trim();
        if (!title) return yield* new WorkflowInputError({ problem: "Enter a discussion title." });
        return yield* store.runTitle(runId, title);
      }
      if (action._tag === "delete") return yield* deleteDiscussion(row);
      if (action._tag === "reopen") {
        yield* discussionInput(row, true);
        if (row.ended_at === null)
          return yield* new WorkflowInputError({ problem: "This discussion is already open." });
        return yield* reopenDiscussion(row);
      }
      if (action._tag === "unlinkImplementation") {
        // Stop and cancel active stage reviews BEFORE persisting the unlink tombstone so a
        // failed stop never locks out retries behind the early return below.
        yield* cancelActiveStageReviewsLocked(runId, {
          threadId: action.threadId,
          reasonCode: "thread_unlinked",
          reason: "Implementation thread was unlinked.",
        });
        const implSteps = yield* store.steps(runId);
        const activeAp = autopilotOf(implSteps);
        if (
          activeAp !== null &&
          isDiscussionAutopilotActive(activeAp) &&
          activeAp.activeThreadId === action.threadId
        ) {
          yield* pauseAutopilotIfActiveLocked(runId, activeAp.autopilotId, {
            reason: "Implementation thread was unlinked.",
          });
        }
        const existing = resolveDiscussionImplementations(
          implSteps
            .filter((step) => step.name.startsWith("impl-"))
            .map(({ name, status, result_json }) => ({
              name,
              status,
              result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
            })),
        );
        if (!existing.some((item) => item.threadId === action.threadId)) {
          return;
        }
        const nextStepSeq = nextDiscussionImplementationSeq(implSteps);
        const unlinkRecord: DiscussionImplementationUnlink = {
          _tag: "unlink",
          threadId: action.threadId,
          unlinkedAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* store.recordDiscussionChange(runId, discussionImplStep(nextStepSeq), unlinkRecord);
        return;
      }
      if (action._tag === "cancelStageReview") {
        const steps = yield* store.steps(runId);
        const allReviews = stageReviewsOf(steps);
        const existing = allReviews.find((item) => item.reviewId === action.reviewId);
        const pendingAutoReviseIntents = yield* readPendingAutoReviseIntents(
          `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${runId}:`,
        );
        let rootId: string;
        if (existing !== undefined) {
          rootId = stageReviewRootId(existing);
        } else {
          const matchingAutoRevise = pendingAutoReviseIntents.find(
            ({ intent }) => intent.runId === runId && intent.childReviewId === action.reviewId,
          );
          if (matchingAutoRevise !== undefined) {
            rootId = matchingAutoRevise.intent.rootReviewId;
          } else {
            const pendingLaunchIntents = yield* readLaunchIntents(
              `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${runId}:`,
            );
            const matchingLaunchIntent = pendingLaunchIntents.find(
              ({ intent }) => intent.runId === runId && intent.stageReviewId === action.reviewId,
            );
            const existingStop = yield* readStageReviewChainStop(runId, action.reviewId);
            if (matchingLaunchIntent === undefined && existingStop === undefined) {
              return yield* new WorkflowInputError({ problem: "Stage review not found." });
            }
            if (existingStop === undefined) {
              const now = yield* nowIsoTimestamp;
              yield* store.recordDiscussionBatch(runId, [], {
                sets: [
                  {
                    key: stageReviewStopKey(runId, action.reviewId),
                    valueJson: WorkflowStore.jsonText(
                      encodeStageReviewChainStop({
                        runId,
                        rootReviewId: action.reviewId,
                        stoppedAt: now,
                        reasonCode: "cancelled_by_user",
                        reason: "Cancelled by user.",
                      }),
                    ),
                  },
                ],
              });
            }
            return;
          }
        }
        const activeInChain = allReviews.filter(
          (item) => stageReviewRootId(item) === rootId && isDiscussionStageReviewActive(item),
        );
        const pendingChainIntents = pendingAutoReviseIntents.filter(
          ({ intent }) => intent.rootReviewId === rootId,
        );
        const now = yield* nowIsoTimestamp;
        for (const item of activeInChain) {
          const candidateTurn = item.reviewTurn ?? item.preparedTurn;
          if (candidateTurn !== undefined) {
            yield* stopOwnedStageReviewTurnLocked(runId, steps, item.reviewId, candidateTurn);
          }
        }
        let nextSeq = nextDiscussionStageReviewSeq(steps);
        const batchSteps = activeInChain.map((item) => ({
          name: discussionStageReviewStep(nextSeq++),
          change: encodeStageReviewRecord({
            ...item,
            status: "cancelled",
            reasonCode: "cancelled_by_user",
            reason: "Cancelled by user.",
            updatedAt: now,
          }),
        }));
        const existingStop = yield* readStageReviewChainStop(runId, rootId);
        const kvSets =
          existingStop === undefined
            ? [
                {
                  key: stageReviewStopKey(runId, rootId),
                  valueJson: WorkflowStore.jsonText(
                    encodeStageReviewChainStop({
                      runId,
                      rootReviewId: rootId,
                      stoppedAt: now,
                      reasonCode: "cancelled_by_user",
                      reason: "Cancelled by user.",
                    }),
                  ),
                },
              ]
            : [];
        if (batchSteps.length > 0 || kvSets.length > 0) {
          yield* store.recordDiscussionBatch(
            runId,
            batchSteps,
            kvSets.length > 0 ? { sets: kvSets } : undefined,
          );
        }
        for (const item of activeInChain) {
          yield* cleanupStageReviewResourcesIfEnded(runId, {
            ...item,
            status: "cancelled",
            reasonCode: "cancelled_by_user",
            reason: "Cancelled by user.",
            updatedAt: now,
          });
          yield* interruptStageReviewWatchers(runId, item.reviewId);
        }
        for (const { intent } of pendingChainIntents) {
          yield* interruptStageReviewWatchers(runId, intent.parentReviewId);
        }
        return;
      }
      if (action._tag === "resolveStageReview") {
        const steps = yield* store.steps(runId);
        const existing = stageReviewsOf(steps).find((item) => item.reviewId === action.reviewId);
        if (!existing) {
          return yield* new WorkflowInputError({ problem: "Stage review not found." });
        }
        const chainStop = yield* readStageReviewChainStop(runId, stageReviewRootId(existing));
        if (chainStop !== undefined) {
          if (isDiscussionStageReviewActive(existing)) {
            yield* recordStageReviewLocked(runId, {
              ...existing,
              status: "cancelled",
              reasonCode: chainStop.reasonCode,
              reason: chainStop.reason,
              updatedAt: yield* nowIsoTimestamp,
            });
          }
          return yield* new WorkflowInputError({
            problem: "Stage review was cancelled and can no longer be resolved.",
          });
        }
        if (existing.status === "completed" && existing.resolution === action.resolution) {
          return;
        }
        if (existing.status !== "awaiting_confirmation") {
          return yield* new WorkflowInputError({
            problem: "Only a stage review awaiting confirmation can be resolved.",
          });
        }
        const pendingIntents = yield* readLaunchIntents(
          `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${runId}:`,
        );
        if (pendingIntents.some(({ intent }) => intent.resolveStageReviewId === action.reviewId)) {
          return yield* new WorkflowInputError({
            problem: "Revisions are currently being dispatched for this stage review.",
          });
        }
        yield* recordStageReviewLocked(runId, {
          ...existing,
          status: "completed",
          resolution: action.resolution,
          updatedAt: yield* nowIsoTimestamp,
        });
        return;
      }
      if (row.ended_at !== null)
        return yield* new WorkflowInputError({
          problem: "This discussion is not open for messages.",
        });
      if (
        action._tag === "archive" ||
        action._tag === "unarchive" ||
        action._tag === "pin" ||
        action._tag === "unpin"
      ) {
        if (action._tag === "archive") {
          yield* stopActiveAutopilotLocked(runId, "Discussion was archived.");
          yield* quietDiscussion(runId);
          yield* cancelActiveStageReviewsLocked(runId, {
            reasonCode: "discussion_archived",
            reason: "Discussion was archived.",
          });
        }
        return yield* store.discussionTags(runId, action._tag);
      }
      const input = yield* discussionInput(row);
      if (action._tag === "setSummaryModel") {
        if (row.status === "paused")
          return yield* new WorkflowInputError({
            problem: "Resume this discussion before changing its summary model.",
          });
        const { nextStepSeq } = yield* store.discussionSummaryConfig(runId, input.summaryModel);
        return yield* store.recordDiscussionChange(
          runId,
          discussionSummaryConfigStep(nextStepSeq),
          {
            summaryModel: action.summaryModel,
          },
        );
      }
      if (action._tag === "setAiFollowUpConfig") {
        if (row.status === "paused")
          return yield* new WorkflowInputError({
            problem: "Resume this discussion before changing follow-up options.",
          });
        const stepRows = yield* store.steps(runId);
        const decodedSteps = stepRows.map(({ name, status, result_json }) => ({
          name,
          status,
          result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
        }));
        const { latestUserGroupTurn, nextStepSeq } =
          resolveEffectiveDiscussionAiStageReviewDefaults(decodedSteps, input.chat);
        return yield* store.recordDiscussionChange(
          runId,
          discussionAiFollowUpConfigStep(nextStepSeq),
          {
            enabled: action.enabled,
            ...(action.followUps === undefined ? {} : { followUps: action.followUps }),
            ...(action.autoSummarize === undefined ? {} : { autoSummarize: action.autoSummarize }),
            afterTurn: latestUserGroupTurn,
          },
        );
      }
      if (action._tag === "setMemberModel") {
        if (row.status === "paused")
          return yield* new WorkflowInputError({
            problem: "Resume this discussion before changing member models.",
          });
        const { roster, nextStepSeq, latestCompletedTurn } =
          yield* store.discussionMemberModelConfig(runId, input.participants);
        if (!roster.participants[action.member])
          return yield* new WorkflowInputError({ problem: "Choose a member of this discussion." });
        return yield* store.recordDiscussionMemberModelChange(
          runId,
          discussionMemberModelStep(nextStepSeq),
          {
            member: action.member,
            model: action.model,
            ...(action.options?.length ? { options: action.options } : {}),
            ...(latestCompletedTurn >= 0 ? { afterTurn: latestCompletedTurn } : {}),
          },
        );
      }
      if (action._tag === "summarize") return yield* summarize(runId, input, turn, action);
      if (action._tag === "stop" || action._tag === "dequeue") {
        const targetTurn = action._tag === "stop" ? turn + 1 : turn;
        const wait = discussionMessageStep(targetTurn);
        const pending = yield* store.mailNext([{ runId, wait }]);
        if (pending) {
          const pendingReviewId = stageReviewIdFromMail(pending);
          // Old clients omitting `stageReviewId` may only dequeue regular user messages;
          // cancelling a queued stage review via `dequeue` requires an exact reviewId match.
          const skipMismatchedDequeue =
            action._tag === "dequeue" &&
            (pendingReviewId !== null
              ? action.stageReviewId !== pendingReviewId
              : typeof action.stageReviewId === "string");
          if (!skipMismatchedDequeue) {
            yield* cancelStageReviewForMailLocked(
              runId,
              pending,
              targetTurn,
              "Queued stage review was cancelled.",
              "queued_cancelled",
            );
          }
        } else if (action._tag === "dequeue" && typeof action.stageReviewId === "string") {
          // Mail may have been claimed by deliverEarly right before mailNext ran; only cancel
          // the exact stage review explicitly named by the dequeue request.
          const expectedReviewId = action.stageReviewId;
          const currentSteps = yield* store.steps(runId);
          const claimedStageReview = stageReviewsOf(currentSteps).find(
            (item) =>
              item.reviewId === expectedReviewId &&
              (item.status === "armed" || item.status === "reviewing") &&
              (item.reviewTurn ?? item.preparedTurn) === targetTurn,
          );
          if (claimedStageReview !== undefined) {
            const ownedOrClaimed =
              turnBelongsToStageReview(currentSteps, targetTurn, claimedStageReview.reviewId) ||
              (yield* store.mailOrSignalState({ runId, wait }, [
                stageReviewSignalId(claimedStageReview.reviewId, targetTurn),
                `stage-review:${claimedStageReview.reviewId}`,
              ])) !== "absent";
            if (ownedOrClaimed) {
              yield* stopOwnedStageReviewTurnLocked(
                runId,
                currentSteps,
                claimedStageReview.reviewId,
                targetTurn,
              );
              yield* recordStageReviewLocked(runId, {
                ...claimedStageReview,
                status: "cancelled",
                reasonCode: "queued_cancelled",
                reason: "Queued stage review was cancelled.",
                updatedAt: yield* nowIsoTimestamp,
              });
              yield* interruptStageReviewWatchers(runId, claimedStageReview.reviewId);
            }
          }
        }
        if (action._tag === "stop") yield* stopDiscussionTurn(runId, turn);
        return;
      }
      if (action._tag === "send") {
        const id = WorkflowStore.jsonText(["discussion", runId, turn, action.id]);
        yield* sendDiscussion(runId, turn, input, action.message, { id }, action.interrupt);
        return;
      }
      if (action._tag === "linkImplementation") {
        const validatedLink = yield* validateDiscussionImplementationThread({
          discussionProject: input.project,
          threadId: action.threadId,
        }).pipe(
          provideDiscussionImplServices,
          Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
        );
        const implSteps = yield* store.steps(runId);
        const existing = resolveDiscussionImplementations(
          implSteps
            .filter((step) => step.name.startsWith("impl-"))
            .map(({ name, status, result_json }) => ({
              name,
              status,
              result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
            })),
        );
        let inheritedFrom =
          action.inheritedFrom ??
          existing.findLast((item) => item.threadId === action.threadId)?.inheritedFrom;
        if (inheritedFrom?.mode === "native_fork" && Option.isSome(threadManagement)) {
          const records = yield* threadManagement.value
            .getThreadRecords(action.threadId, ["runs", "contextTransfers", "contextHandoffs"])
            .pipe(
              Effect.provideService(SqlClient.SafeIntegers, false),
              Effect.orElseSucceed(() => null),
            );
          if (
            records !== null &&
            inferInheritanceModeFromProjection(records) === "portable_context"
          ) {
            inheritedFrom = { ...inheritedFrom, mode: "portable_context" };
          }
        }
        const existingMatch = existing.find(
          (item) => item.threadId === action.threadId && item.turn === action.turn,
        );
        const resolvedWorkspace =
          action.workspace ??
          existing.findLast((item) => item.threadId === action.threadId)?.workspace ??
          (validatedLink.thread.worktreePath !== null
            ? ("worktree" as const)
            : validatedLink.thread.branch === null
              ? ("root" as const)
              : undefined);
        if (
          existingMatch !== undefined &&
          existingMatch.inheritedFrom?.mode === inheritedFrom?.mode &&
          existingMatch.inheritedFrom?.member === inheritedFrom?.member &&
          existingMatch.workspace === resolvedWorkspace
        ) {
          return;
        }
        const nextStepSeq = nextDiscussionImplementationSeq(implSteps);
        const preservedMember =
          action.member ??
          resolveConfirmedDiscussionImplementerMember(existing, action.threadId) ??
          inheritedFrom?.member;
        const preservedLabel =
          action.label ?? existing.findLast((item) => item.threadId === action.threadId)?.label;
        const implLink: DiscussionImplementationLink = {
          threadId: action.threadId,
          turn: action.turn,
          ...(preservedLabel === undefined ? {} : { label: preservedLabel }),
          ...(preservedMember === undefined ? {} : { member: preservedMember }),
          ...(resolvedWorkspace === undefined ? {} : { workspace: resolvedWorkspace }),
          ...(inheritedFrom === undefined ? {} : { inheritedFrom }),
          linkedAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* store.recordDiscussionChange(runId, discussionImplStep(nextStepSeq), implLink);
        return;
      }
      const steps = yield* store.steps(runId);
      const wait = discussionMessageStep(turn);
      if (
        row.status !== "waiting" ||
        row.detail !== wait ||
        steps.some((step) => step.status === "running" && step.name.startsWith("reply-")) ||
        (yield* queuedDiscussion(runId, steps)) ||
        !(yield* store.waitAt({ runId, wait }))
      )
        return yield* new WorkflowInputError({
          problem: "Wait for the current round to finish before changing members.",
        });
      const roster = discussionRoster(input, steps);
      let change: DiscussionMemberChange;
      if (action._tag === "addMember") {
        const name = action.participant.name.trim().toLowerCase();
        if (roster.participants.some((participant) => participant.name.toLowerCase() === name))
          return yield* new WorkflowInputError({
            problem: "Each participant needs a distinct name.",
          });
        change = { _tag: "add", participant: action.participant };
      } else {
        const { member } = action;
        if (!roster.participants[member])
          return yield* new WorkflowInputError({ problem: "Choose a member of this discussion." });
        const removed = roster.removedMembers.includes(member);
        if (action._tag === "removeMember") {
          if (removed)
            return yield* new WorkflowInputError({ problem: "This member is already removed." });
          if (roster.activeMembers.length < 2)
            return yield* new WorkflowInputError({
              problem: "Keep at least one active member in the discussion.",
            });
          change = { _tag: "remove", member };
        } else {
          if (!removed)
            return yield* new WorkflowInputError({ problem: "This member is already active." });
          change = { _tag: "restore", member };
        }
      }
      yield* store.recordDiscussionChange(runId, discussionMemberStep(roster.nextStepSeq), change);
    },
    (effect, input) =>
      input.action._tag === "rerunStageReview" ||
      input.action._tag === "startAutopilot" ||
      input.action._tag === "resumeAutopilot" ||
      input.action._tag === "stopAutopilot"
        ? effect
        : discussionUpdates.withLock(input.runId, effect),
  );
  const startDiscussionImplementation: Workflows["Service"]["startDiscussionImplementation"] =
    Effect.fn("Workflows.startDiscussionImplementation")(
      function* (input, callerAuth?: StageReviewCallerAuthorization) {
        const row = yield* requireRun(input.runId);
        if (row.workflow !== DISCUSSION_WORKFLOW) {
          return yield* new WorkflowInputError({ problem: "Choose a discussion run." });
        }
        const discussion = yield* discussionInput(row, true);
        if ((input.stageReview?.maxAutoRevisions ?? 0) > 0) {
          if (Option.isNone(authSessions) || callerAuth === undefined) {
            return yield* new WorkflowInputError({
              problem: "Automatic stage revision requires an authenticated session.",
            });
          }
          if (!callerAuth.scopes.includes(AuthOrchestrationOperateScope)) {
            return yield* new WorkflowInputError({
              problem: "Orchestration operate permission is required for automatic stage revision.",
            });
          }
        }
        const keyHash = yield* digest.digestHex(
          Digest.sha256,
          new TextEncoder().encode(`${input.runId}\0${input.idempotencyKey}`),
        );
        const derivedIds = discussionImplementationDerivedIds(keyHash);
        const requestFingerprint = discussionImplementationRequestFingerprint(input);
        const idempotencyRecordKey = `${DISCUSSION_IMPL_IDEMPOTENCY_KEY_PREFIX}${input.runId}:${keyHash}`;
        const baselineKey = `${DISCUSSION_IMPL_BASELINE_KEY_PREFIX}${input.runId}:${keyHash}`;
        const stageReviewId =
          input.stageReview === undefined ? undefined : derivedIds.stageReviewId;
        const needsIntent =
          input.stageReview !== undefined || input.resolveStageReviewId !== undefined;
        const intentKey = `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${input.runId}:${keyHash}`;

        const precheck = yield* discussionUpdates.withLock(
          input.runId,
          Effect.gen(function* () {
            const currentRow = yield* requireRun(input.runId);
            const currentSteps = yield* store.steps(input.runId);
            const rawStoredFingerprint = yield* keyValues
              .get(idempotencyRecordKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
            if (rawStoredFingerprint !== undefined) {
              const storedFingerprint = decodeStoredFingerprint(rawStoredFingerprint);
              if (!matchesDiscussionImplementationFingerprint(storedFingerprint, input)) {
                return yield* new WorkflowInputError({
                  problem:
                    "Idempotency key was already used with different implementation parameters.",
                });
              }
            }

            const rawBaseline = yield* keyValues
              .get(baselineKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
            const existingBaseline =
              rawBaseline === undefined
                ? undefined
                : Option.getOrUndefined(decodeDiscussionImplLaunchBaseline(rawBaseline));
            if (
              existingBaseline?.requestFingerprint !== undefined &&
              existingBaseline.requestFingerprint !== requestFingerprint
            ) {
              return yield* new WorkflowInputError({
                problem:
                  "Idempotency key was already used with different implementation parameters.",
              });
            }

            const existingIntents = yield* readLaunchIntents(
              `${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${input.runId}:`,
            );
            const existingSameKeyIntent = existingIntents.find(
              (entry) => entry.key === intentKey,
            )?.intent;
            if (
              existingSameKeyIntent?.requestFingerprint !== undefined &&
              existingSameKeyIntent.requestFingerprint !== requestFingerprint
            ) {
              return yield* new WorkflowInputError({
                problem:
                  "Idempotency key was already used with different implementation parameters.",
              });
            }
            const verifiedSameKeyIntent =
              existingSameKeyIntent?.requestFingerprint === requestFingerprint
                ? existingSameKeyIntent
                : undefined;

            const currentExecutionId = yield* store.discussionExecutionId(input.runId);
            const existingReviews = stageReviewsOf(currentSteps);
            const existingLinks = resolveDiscussionImplementations(
              currentSteps
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                })),
            );
            // Persist the original execution ID, unlink step baseline, and link state across the
            // full idempotency-key lifecycle so repeated retries or post-recovery retries cannot
            // reset the unlink baseline after the temporary launch intent is cleared.
            const initialExecutionId =
              existingBaseline?.discussionExecutionId ??
              verifiedSameKeyIntent?.discussionExecutionId ??
              currentExecutionId;
            const initialImplStepSeq =
              existingBaseline?.initialImplStepSeq ??
              verifiedSameKeyIntent?.initialImplStepSeq ??
              nextDiscussionImplementationSeq(currentSteps);
            const continueWasLinked =
              existingBaseline?.continueWasLinked ??
              verifiedSameKeyIntent?.continueWasLinked ??
              (input.continueThreadId !== undefined &&
                existingLinks.some((item) => item.threadId === input.continueThreadId));

            let rearmReview: DiscussionStageReviewRecord | undefined;
            if (input.resolveStageReviewId !== undefined) {
              const targetPrior = existingReviews.find(
                (item) => item.reviewId === input.resolveStageReviewId,
              );
              if (targetPrior === undefined) {
                return yield* new WorkflowInputError({ problem: "Stage review not found." });
              }
              const sameKeyAlreadyContinued =
                targetPrior.status === "completed" &&
                targetPrior.resolution === "continued" &&
                targetPrior.continuedByIdempotencyKey === input.idempotencyKey &&
                (rawStoredFingerprint !== undefined ||
                  existingBaseline?.requestFingerprint === requestFingerprint ||
                  verifiedSameKeyIntent !== undefined);
              const priorStop = yield* readStageReviewChainStop(
                input.runId,
                stageReviewRootId(targetPrior),
              );
              if (!sameKeyAlreadyContinued && priorStop !== undefined) {
                if (isDiscussionStageReviewActive(targetPrior)) {
                  yield* recordStageReviewLocked(input.runId, {
                    ...targetPrior,
                    status: "cancelled",
                    reasonCode: priorStop.reasonCode,
                    reason: priorStop.reason,
                    updatedAt: yield* nowIsoTimestamp,
                  });
                }
                return yield* new WorkflowInputError({
                  problem: "Stage review was cancelled and can no longer be resolved.",
                });
              }
              if (
                targetPrior.status === "failed" &&
                targetPrior.report === undefined &&
                input.stageReview !== undefined &&
                targetPrior.threadId === input.continueThreadId &&
                continueWasLinked
              ) {
                rearmReview = targetPrior;
              } else if (
                !sameKeyAlreadyContinued &&
                targetPrior.status !== "awaiting_confirmation"
              ) {
                return yield* new WorkflowInputError({
                  problem: "Only a stage review awaiting confirmation can be resolved.",
                });
              }
              const conflictingIntent = existingIntents.find(
                ({ intent }) =>
                  intent.idempotencyKey !== input.idempotencyKey &&
                  intent.resolveStageReviewId === input.resolveStageReviewId,
              );
              if (conflictingIntent !== undefined) {
                return yield* new WorkflowInputError({
                  problem: "Revisions are already being dispatched for this stage review.",
                });
              }
            }

            if (input.stageReview !== undefined) {
              if (
                currentRow.ended_at !== null ||
                currentRow.status === "paused" ||
                isDiscussionArchived(toRun(currentRow))
              ) {
                return yield* new WorkflowInputError({
                  problem:
                    "Automatic stage review can only be enabled on an active, unarchived discussion.",
                });
              }
              // Only the exact same idempotent launch replay may match its own reviewId.
              const conflicting = existingReviews.find(
                (item) =>
                  (item.status === "armed" || item.status === "reviewing") &&
                  item.reviewId !== stageReviewId,
              );
              if (conflicting !== undefined) {
                return yield* new WorkflowInputError({
                  problem: "Another automatic stage review is already active in this discussion.",
                });
              }
              const conflictingStageIntent = existingIntents.find(
                ({ intent }) =>
                  intent.idempotencyKey !== input.idempotencyKey &&
                  intent.stageReview !== undefined,
              );
              if (conflictingStageIntent !== undefined) {
                return yield* new WorkflowInputError({
                  problem:
                    "Another automatic stage review is already being started in this discussion.",
                });
              }
              const pendingAutoReviseIntents = yield* readPendingAutoReviseIntents(
                `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${input.runId}:`,
              );
              if (pendingAutoReviseIntents.length > 0) {
                return yield* new WorkflowInputError({
                  problem: "Another automatic stage review is already active in this discussion.",
                });
              }
            }

            // Capture an immutable authorization baseline BEFORE launch so crash recovery,
            // idempotent retries, or concurrent thread mutations can never shift expected mode,
            // model, workspace, or initiating session.
            let existingRunForMessageId = false;
            if (
              (input.stageReview?.maxAutoRevisions ?? 0) > 0 &&
              rawStoredFingerprint === undefined &&
              rawBaseline === undefined &&
              existingSameKeyIntent === undefined &&
              Option.isSome(threadManagement)
            ) {
              const targetThreadId = input.continueThreadId ?? derivedIds.threadId;
              const shellCheck = yield* Effect.result(
                threadManagement.value
                  .getThreadShell(targetThreadId)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
              );
              if (Result.isFailure(shellCheck)) {
                return yield* new WorkflowInputError({
                  problem:
                    "Could not verify existing implementation runs for automatic stage revisions.",
                });
              }
              if (shellCheck.success !== null) {
                if (input.continueThreadId === undefined) {
                  // Deterministic new-thread ID already exists from a prior launch of this key.
                  existingRunForMessageId = true;
                } else {
                  const runsCheck = yield* Effect.result(
                    threadManagement.value
                      .getThreadRecords(targetThreadId, ["runs", "messages"], {
                        messageIds: [derivedIds.messageId as MessageId],
                      })
                      .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                  );
                  if (Result.isFailure(runsCheck)) {
                    return yield* new WorkflowInputError({
                      problem:
                        "Could not verify existing implementation runs for automatic stage revisions.",
                    });
                  }
                  existingRunForMessageId =
                    runsCheck.success.runs.some(
                      (run) => run.userMessageId === (derivedIds.messageId as MessageId),
                    ) ||
                    (runsCheck.success.messages ?? []).some(
                      (msg) => msg.id === (derivedIds.messageId as MessageId),
                    );
                }
              }
            }
            const isSameKeyRetry =
              rawStoredFingerprint !== undefined ||
              rawBaseline !== undefined ||
              existingSameKeyIntent !== undefined ||
              existingRunForMessageId;
            let immutableAuthBaseline: DiscussionImplAutoAuthBaseline | undefined;
            if ((input.stageReview?.maxAutoRevisions ?? 0) > 0) {
              if (isSameKeyRetry) {
                if (existingBaseline?.autoAuthBaseline?.expectedWorkspaceRoot !== undefined) {
                  immutableAuthBaseline = existingBaseline.autoAuthBaseline;
                } else if (
                  verifiedSameKeyIntent !== undefined &&
                  verifiedSameKeyIntent.project !== undefined &&
                  verifiedSameKeyIntent.runtimeMode !== undefined &&
                  verifiedSameKeyIntent.interactionMode !== undefined &&
                  verifiedSameKeyIntent.modelSelection !== undefined
                ) {
                  const intentWorkspace: "worktree" | "root" =
                    verifiedSameKeyIntent.continueThreadId !== undefined
                      ? verifiedSameKeyIntent.expectedWorktreePath === null
                        ? "root"
                        : "worktree"
                      : (verifiedSameKeyIntent.workspace ?? input.workspace);
                  if (verifiedSameKeyIntent.expectedWorkspaceRoot !== undefined) {
                    immutableAuthBaseline = {
                      project: verifiedSameKeyIntent.project,
                      workspace: intentWorkspace,
                      ...(verifiedSameKeyIntent.expectedWorktreePath === undefined
                        ? {}
                        : { expectedWorktreePath: verifiedSameKeyIntent.expectedWorktreePath }),
                      expectedWorkspaceRoot: verifiedSameKeyIntent.expectedWorkspaceRoot,
                      modelSelection: verifiedSameKeyIntent.modelSelection,
                      runtimeMode: verifiedSameKeyIntent.runtimeMode,
                      interactionMode: verifiedSameKeyIntent.interactionMode,
                      ...(verifiedSameKeyIntent.authSessionId === undefined
                        ? {}
                        : { authSessionId: verifiedSameKeyIntent.authSessionId }),
                      ...(verifiedSameKeyIntent.authSubject === undefined
                        ? {}
                        : { authSubject: verifiedSameKeyIntent.authSubject }),
                      ...(verifiedSameKeyIntent.member === undefined
                        ? {}
                        : { member: verifiedSameKeyIntent.member }),
                      ...(verifiedSameKeyIntent.label === undefined
                        ? {}
                        : { label: verifiedSameKeyIntent.label }),
                    };
                  }
                }
                // Retries without a provable original baseline fail closed to manual confirmation.
              } else if (input.continueThreadId !== undefined) {
                if (Option.isNone(threadManagement)) {
                  return yield* new WorkflowInputError({
                    problem: "Thread management service is unavailable.",
                  });
                }
                const continueShellResult = yield* Effect.result(
                  threadManagement.value
                    .getThreadShell(input.continueThreadId)
                    .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                );
                if (Result.isFailure(continueShellResult) || continueShellResult.success === null) {
                  return yield* new WorkflowInputError({
                    problem:
                      "Could not verify the target implementation thread for automatic stage revisions.",
                  });
                }
                const continueShell = continueShellResult.success;
                const resolvedProject = yield* resolveDiscussionProjectWorkspace(
                  continueShell.projectId,
                ).pipe(
                  provideDiscussionImplServices,
                  Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
                );
                if (resolvedProject.workspaceRoot === undefined) {
                  return yield* new WorkflowInputError({
                    problem:
                      "Could not verify the project workspace root for automatic stage revisions.",
                  });
                }
                const confirmedMember =
                  input.member ??
                  resolveConfirmedDiscussionImplementerMember(
                    existingLinks,
                    input.continueThreadId,
                  );
                const confirmedLabel =
                  input.label ??
                  existingLinks.findLast((item) => item.threadId === input.continueThreadId)?.label;
                immutableAuthBaseline = {
                  project: continueShell.projectId,
                  workspace: continueShell.worktreePath === null ? "root" : "worktree",
                  expectedWorktreePath: continueShell.worktreePath,
                  expectedWorkspaceRoot: resolvedProject.workspaceRoot,
                  modelSelection: continueShell.modelSelection,
                  runtimeMode: input.runtimeMode,
                  interactionMode: continueShell.interactionMode,
                  ...(callerAuth === undefined
                    ? {}
                    : {
                        authSessionId: callerAuth.sessionId,
                        authSubject: callerAuth.subject,
                      }),
                  ...(confirmedMember === undefined ? {} : { member: confirmedMember }),
                  ...(confirmedLabel === undefined ? {} : { label: confirmedLabel }),
                };
              } else {
                const resolvedProject = yield* resolveDiscussionProjectWorkspace(
                  discussion.project,
                ).pipe(
                  provideDiscussionImplServices,
                  Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
                );
                if (resolvedProject.workspaceRoot === undefined) {
                  return yield* new WorkflowInputError({
                    problem:
                      "Could not verify the project workspace root for automatic stage revisions.",
                  });
                }
                immutableAuthBaseline = {
                  project: resolvedProject.projectId,
                  workspace: input.workspace,
                  expectedWorkspaceRoot: resolvedProject.workspaceRoot,
                  ...(input.workspace === "root" ? { expectedWorktreePath: null } : {}),
                  modelSelection: input.modelSelection,
                  runtimeMode: input.runtimeMode,
                  interactionMode: "default",
                  ...(callerAuth === undefined
                    ? {}
                    : {
                        authSessionId: callerAuth.sessionId,
                        authSubject: callerAuth.subject,
                      }),
                  ...(input.member === undefined ? {} : { member: input.member }),
                  ...(input.label === undefined ? {} : { label: input.label }),
                };
              }
            }

            const createdBaseline = rawBaseline === undefined;
            if (createdBaseline) {
              yield* keyValues
                .set(
                  baselineKey,
                  WorkflowStore.jsonText(
                    encodeDiscussionImplLaunchBaseline({
                      discussionExecutionId: initialExecutionId,
                      initialImplStepSeq,
                      continueWasLinked,
                      requestFingerprint,
                      ...(immutableAuthBaseline === undefined
                        ? {}
                        : { autoAuthBaseline: immutableAuthBaseline }),
                    }),
                  ),
                )
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
            }

            if (needsIntent) {
              if (existingSameKeyIntent === undefined) {
                const intentAuthSessionId =
                  immutableAuthBaseline !== undefined
                    ? immutableAuthBaseline.authSessionId
                    : isSameKeyRetry
                      ? undefined
                      : callerAuth?.sessionId;
                const intentAuthSubject =
                  immutableAuthBaseline !== undefined
                    ? immutableAuthBaseline.authSubject
                    : isSameKeyRetry
                      ? undefined
                      : callerAuth?.subject;
                const intentRecord: StageReviewLaunchIntent = {
                  runId: input.runId,
                  idempotencyKey: input.idempotencyKey,
                  requestFingerprint,
                  discussionExecutionId: initialExecutionId,
                  expectedThreadId: derivedIds.threadId,
                  ...(input.continueThreadId === undefined
                    ? {}
                    : { continueThreadId: input.continueThreadId }),
                  continueWasLinked,
                  initialImplStepSeq,
                  messageId: derivedIds.messageId,
                  turn: input.turn,
                  ...(immutableAuthBaseline?.label !== undefined
                    ? { label: immutableAuthBaseline.label }
                    : input.label === undefined
                      ? {}
                      : { label: input.label }),
                  ...(immutableAuthBaseline?.member !== undefined
                    ? { member: immutableAuthBaseline.member }
                    : input.member === undefined
                      ? {}
                      : { member: input.member }),
                  ...(stageReviewId === undefined ? {} : { stageReviewId }),
                  ...(input.stageReview === undefined ? {} : { stageReview: input.stageReview }),
                  ...(input.resolveStageReviewId === undefined
                    ? {}
                    : { resolveStageReviewId: input.resolveStageReviewId }),
                  ...(intentAuthSessionId === undefined || intentAuthSubject === undefined
                    ? {}
                    : {
                        authSessionId: intentAuthSessionId,
                        authSubject: intentAuthSubject,
                      }),
                  workspace: immutableAuthBaseline?.workspace ?? input.workspace,
                  ...(immutableAuthBaseline === undefined
                    ? {}
                    : {
                        project: immutableAuthBaseline.project,
                        runtimeMode: immutableAuthBaseline.runtimeMode,
                        interactionMode: immutableAuthBaseline.interactionMode,
                        modelSelection: immutableAuthBaseline.modelSelection,
                        ...(immutableAuthBaseline.expectedWorktreePath === undefined
                          ? {}
                          : { expectedWorktreePath: immutableAuthBaseline.expectedWorktreePath }),
                        ...(immutableAuthBaseline.expectedWorkspaceRoot === undefined
                          ? {}
                          : { expectedWorkspaceRoot: immutableAuthBaseline.expectedWorkspaceRoot }),
                      }),
                  createdAt: yield* nowIsoTimestamp,
                };
                yield* keyValues
                  .set(
                    intentKey,
                    WorkflowStore.jsonText(encodeStageReviewLaunchIntent(intentRecord)),
                  )
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
              }
              activeLaunchIntents.add(intentKey);
            }

            return {
              steps: currentSteps,
              initialExecutionId,
              initialImplStepSeq,
              continueWasLinked,
              createdBaseline,
              immutableAuthBaseline,
              rearmReview,
              existingReview: existingReviews.find((record) => record.reviewId === stageReviewId),
            };
          }),
        );

        const clearIntent = Effect.fnUntraced(function* (deleteDurable: boolean) {
          if (deleteDurable && needsIntent) {
            yield* keyValues
              .delete(intentKey)
              .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
          }
          activeLaunchIntents.delete(intentKey);
        });

        const publicDiscussionTitle = resolveDiscussionPublicTitle({
          discussion,
          runTitle: row.title,
          steps: precheck.steps,
        });

        let finalized = false;
        return yield* Effect.gen(function* () {
          const { rearmReview, existingReview } = precheck;
          let reuseImplementationRunId = rearmReview
            ? existingReview?.implementationRunId
            : undefined;
          if (rearmReview?.implementationRunId !== undefined && existingReview === undefined) {
            const settled = yield* inspectStageReviewCohortState({
              threadId: rearmReview.threadId,
              implementationRunId: rearmReview.implementationRunId,
              reviewId: rearmReview.reviewId,
              skipCache: true,
            });
            if (
              settled.ok &&
              !settled.hasLiveCohortWork &&
              !settled.hasPendingUserRequest &&
              settled.latestCohortRun?.status === "completed" &&
              settled.decodedReport !== undefined
            ) {
              reuseImplementationRunId = rearmReview.implementationRunId;
            }
          }
          const launchedResult = yield* Effect.result(
            launchDiscussionImplementation({
              input,
              reuseImplementationRunId,
              discussion,
              discussionTitle: publicDiscussionTitle,
              steps: precheck.steps,
              continueWasLinked: precheck.continueWasLinked,
              readFreshImplSteps: () =>
                stepsByPrefix(input.runId, "impl-").pipe(
                  Effect.map((rows) =>
                    rows
                      .filter((step) => step.name.startsWith("impl-"))
                      .map(({ name, status, result_json }) => ({
                        name,
                        status,
                        result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                      })),
                  ),
                ),
              idempotencyStore: {
                read: (key) =>
                  keyValues.get(key).pipe(
                    Effect.map((raw) => {
                      if (raw === undefined) return undefined;
                      try {
                        const parsed = JSON.parse(raw);
                        return typeof parsed === "string" ? parsed : raw;
                      } catch {
                        return raw;
                      }
                    }),
                    Effect.provideService(SqlClient.SafeIntegers, false),
                  ),
                write: (key, fingerprint) =>
                  keyValues
                    .set(key, WorkflowStore.jsonText(fingerprint))
                    .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                delete: (key) =>
                  keyValues.delete(key).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
              },
              linkImplementation: (link) =>
                discussionUpdates.withLock(
                  input.runId,
                  Effect.gen(function* () {
                    const currentRow = yield* store.run(input.runId);
                    if (currentRow === undefined) {
                      return yield* new DiscussionImplementationError({
                        reason: "Discussion run no longer exists.",
                      });
                    }
                    const currentExecutionId = yield* store.discussionExecutionId(input.runId);
                    if (
                      needsIntent &&
                      (currentRow.ended_at !== null ||
                        currentRow.status === "paused" ||
                        isDiscussionArchived(toRun(currentRow)) ||
                        currentExecutionId !== precheck.initialExecutionId)
                    ) {
                      return yield* new DiscussionImplementationError({
                        reason: "Discussion state changed while starting implementation.",
                      });
                    }
                    const implSteps = yield* store.steps(input.runId);
                    const existing = resolveDiscussionImplementations(
                      implSteps
                        .filter((step) => step.name.startsWith("impl-"))
                        .map(({ name, status, result_json }) => ({
                          name,
                          status,
                          result:
                            result_json === null ? null : WorkflowStore.jsonValue(result_json),
                        })),
                    );
                    if (
                      hasUnlinkForThreadSince(
                        implSteps,
                        link.threadId,
                        precheck.initialImplStepSeq,
                      ) ||
                      (input.continueThreadId !== undefined &&
                        precheck.continueWasLinked &&
                        !existing.some((item) => item.threadId === input.continueThreadId))
                    ) {
                      return yield* new DiscussionImplementationError({
                        reason: "Implementation thread was unlinked while sending revisions.",
                      });
                    }
                    const existingMatch = existing.find(
                      (item) => item.threadId === link.threadId && item.turn === link.turn,
                    );
                    if (
                      existingMatch !== undefined &&
                      existingMatch.inheritedFrom?.mode === link.inheritedFrom?.mode &&
                      existingMatch.inheritedFrom?.member === link.inheritedFrom?.member
                    ) {
                      return;
                    }
                    const nextStepSeq = nextDiscussionImplementationSeq(implSteps);
                    yield* store.recordDiscussionChange(
                      input.runId,
                      discussionImplStep(nextStepSeq),
                      link,
                    );
                  }),
                ),
            }).pipe(
              Effect.provideService(Digest.Digest, digest),
              provideDiscussionImplServices,
              Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })),
            ),
          );

          if (Result.isFailure(launchedResult)) {
            // Only delete the durable intent and newly created baseline if we positively confirm
            // the deterministic messageId was NEVER persisted to the target thread. On uncertain
            // post-dispatch read errors or when the message already landed, keep both durable rows.
            let confirmedNotDispatched = false;
            if (Option.isSome(threadManagement)) {
              const targetThreadId = input.continueThreadId ?? derivedIds.threadId;
              const shellCheck = yield* Effect.result(
                threadManagement.value
                  .getThreadShell(targetThreadId)
                  .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
              );
              if (Result.isSuccess(shellCheck)) {
                if (shellCheck.success === null) {
                  confirmedNotDispatched = true;
                } else {
                  const runsCheck = yield* Effect.result(
                    threadManagement.value
                      .getThreadRecords(targetThreadId, ["runs", "messages"], {
                        messageIds: [derivedIds.messageId as MessageId],
                      })
                      .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
                  );
                  if (Result.isSuccess(runsCheck)) {
                    const alreadyPersisted =
                      runsCheck.success.runs.some(
                        (run) => run.userMessageId === (derivedIds.messageId as MessageId),
                      ) ||
                      (runsCheck.success.messages ?? []).some(
                        (msg) => msg.id === (derivedIds.messageId as MessageId),
                      );
                    confirmedNotDispatched = !alreadyPersisted;
                  }
                }
              }
            }
            yield* discussionUpdates.withLock(
              input.runId,
              Effect.gen(function* () {
                yield* clearIntent(confirmedNotDispatched);
                if (confirmedNotDispatched && precheck.createdBaseline) {
                  yield* keyValues
                    .delete(baselineKey)
                    .pipe(Effect.provideService(SqlClient.SafeIntegers, false), Effect.ignore);
                }
              }),
            );
            finalized = true;
            return yield* launchedResult.failure;
          }

          const launched = launchedResult.success;
          const finalizedReview = yield* discussionUpdates.withLock(
            input.runId,
            Effect.gen(function* () {
              const now = yield* nowIsoTimestamp;
              const currentRow = yield* store.run(input.runId);
              const currentExecutionId = yield* store.discussionExecutionId(input.runId);
              const currentSteps = yield* store.steps(input.runId);
              const currentLinks = resolveDiscussionImplementations(
                currentSteps
                  .filter((step) => step.name.startsWith("impl-"))
                  .map(({ name, status, result_json }) => ({
                    name,
                    status,
                    result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                  })),
              );
              const unlinkedAfterStart = hasUnlinkForThreadSince(
                currentSteps,
                launched.threadId,
                precheck.initialImplStepSeq,
              );
              const threadStillLinked =
                !unlinkedAfterStart &&
                currentLinks.some((item) => item.threadId === launched.threadId);
              const discussionStillValid =
                currentRow !== undefined &&
                currentRow.ended_at === null &&
                currentRow.status !== "paused" &&
                !isDiscussionArchived(toRun(currentRow)) &&
                currentExecutionId === precheck.initialExecutionId &&
                threadStillLinked;

              // Only resolve the prior stage review and arm the new one when linking succeeded,
              // the thread remained linked without an intervening unlink, and the discussion stayed
              // open on the same execution.
              if (launched.linkError !== undefined || !discussionStillValid) {
                yield* clearIntent(true);
                return { stageReviewId: undefined, watchReviewId: undefined };
              }

              if (input.resolveStageReviewId !== undefined) {
                const prior = stageReviewsOf(currentSteps).find(
                  (item) => item.reviewId === input.resolveStageReviewId,
                );
                if (prior !== undefined && prior.status === "awaiting_confirmation") {
                  const priorStop = yield* readStageReviewChainStop(
                    input.runId,
                    stageReviewRootId(prior),
                  );
                  if (priorStop !== undefined) {
                    yield* recordStageReviewLocked(input.runId, {
                      ...prior,
                      status: "cancelled",
                      reasonCode: priorStop.reasonCode,
                      reason: priorStop.reason,
                      updatedAt: now,
                    });
                  } else {
                    yield* recordStageReviewLocked(input.runId, {
                      ...prior,
                      status: "completed",
                      resolution: "continued",
                      continuedByIdempotencyKey: input.idempotencyKey,
                      updatedAt: now,
                    });
                  }
                }
              }

              let returnedId: string | undefined;
              let watchId: string | undefined;
              if (
                input.stageReview !== undefined &&
                stageReviewId !== undefined &&
                launched.implementationRunId !== undefined
              ) {
                const postResolveSteps = yield* store.steps(input.runId);
                const postResolveReviews = stageReviewsOf(postResolveSteps);
                const existing = postResolveReviews.find((item) => item.reviewId === stageReviewId);
                const priorStopped =
                  input.resolveStageReviewId !== undefined &&
                  (yield* readStageReviewChainStop(
                    input.runId,
                    stageReviewRootId(
                      postResolveReviews.find(
                        (item) => item.reviewId === input.resolveStageReviewId,
                      ) ?? { reviewId: input.resolveStageReviewId },
                    ),
                  )) !== undefined;
                const ownStopped =
                  (yield* readStageReviewChainStop(input.runId, stageReviewId)) !== undefined;
                if (existing === undefined && !priorStopped && !ownStopped) {
                  const conflicting = postResolveReviews.find(
                    (item) =>
                      (item.status === "armed" || item.status === "reviewing") &&
                      item.reviewId !== stageReviewId,
                  );
                  const pendingAutoRevise = yield* readPendingAutoReviseIntents(
                    `${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${input.runId}:`,
                  );
                  const hasPendingAutoRevise = pendingAutoRevise.length > 0;
                  if (conflicting === undefined && !hasPendingAutoRevise) {
                    const maxAutoRevisions = input.stageReview.maxAutoRevisions ?? 0;
                    const effectiveMaxAuto =
                      maxAutoRevisions > 0 && precheck.immutableAuthBaseline !== undefined
                        ? maxAutoRevisions
                        : 0;
                    if (effectiveMaxAuto > 0 && precheck.immutableAuthBaseline !== undefined) {
                      let expectedWorktreePath =
                        precheck.immutableAuthBaseline.expectedWorktreePath;
                      if (
                        expectedWorktreePath === undefined &&
                        precheck.immutableAuthBaseline.workspace === "worktree" &&
                        Option.isSome(threadManagement)
                      ) {
                        const launchedRecords = yield* threadManagement.value
                          .getThreadRecords(launched.threadId, ["runs"])
                          .pipe(
                            Effect.provideService(SqlClient.SafeIntegers, false),
                            Effect.orElseSucceed(() => null),
                          );
                        const launchedRun = launchedRecords?.runs.find(
                          (candidate) => candidate.id === launched.implementationRunId,
                        );
                        if (
                          launchedRun?.boundWorktreePath !== undefined &&
                          launchedRun.boundWorktreePath !== null
                        ) {
                          expectedWorktreePath = launchedRun.boundWorktreePath;
                        }
                      }
                      const confirmedMember =
                        precheck.immutableAuthBaseline.member ??
                        resolveConfirmedDiscussionImplementerMember(
                          currentLinks,
                          launched.threadId,
                        );
                      yield* persistStageReviewAutoAuthFromBaseline({
                        runId: input.runId,
                        rootReviewId: stageReviewId,
                        discussionExecutionId: precheck.initialExecutionId,
                        project: precheck.immutableAuthBaseline.project,
                        threadId: launched.threadId,
                        workspace: precheck.immutableAuthBaseline.workspace,
                        ...(expectedWorktreePath === undefined ? {} : { expectedWorktreePath }),
                        ...(precheck.immutableAuthBaseline.expectedWorkspaceRoot === undefined
                          ? {}
                          : {
                              expectedWorkspaceRoot:
                                precheck.immutableAuthBaseline.expectedWorkspaceRoot,
                            }),
                        modelSelection: precheck.immutableAuthBaseline.modelSelection,
                        runtimeMode: precheck.immutableAuthBaseline.runtimeMode,
                        interactionMode: precheck.immutableAuthBaseline.interactionMode,
                        maxAutoRevisions: effectiveMaxAuto as DiscussionStageReviewMaxAutoRevisions,
                        ...(precheck.immutableAuthBaseline.authSessionId !== undefined &&
                        precheck.immutableAuthBaseline.authSubject !== undefined
                          ? {
                              callerAuth: {
                                sessionId: precheck.immutableAuthBaseline.authSessionId,
                                subject: precheck.immutableAuthBaseline.authSubject,
                              },
                            }
                          : {}),
                        label: precheck.immutableAuthBaseline.label,
                        member: confirmedMember,
                      });
                    }
                    yield* recordStageReviewLocked(input.runId, {
                      reviewId: stageReviewId,
                      ...(effectiveMaxAuto > 0 ? { rootReviewId: stageReviewId } : {}),
                      threadId: launched.threadId,
                      implementationRunId: launched.implementationRunId,
                      stage: input.stageReview.stage?.trim() || "Stage review",
                      ...(input.stageReview.focus === undefined
                        ? {}
                        : { focus: input.stageReview.focus }),
                      followUps:
                        input.stageReview.followUps ?? DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
                      ...(input.stageReview.autoSummarize === undefined
                        ? {}
                        : { autoSummarize: input.stageReview.autoSummarize }),
                      ...(effectiveMaxAuto > 0
                        ? {
                            maxAutoRevisions:
                              effectiveMaxAuto as DiscussionStageReviewMaxAutoRevisions,
                            autoRevisionCount: 0,
                          }
                        : {}),
                      discussionExecutionId: precheck.initialExecutionId,
                      status: "armed",
                      createdAt: now,
                      updatedAt: now,
                    });
                    returnedId = stageReviewId;
                    watchId = stageReviewId;
                  }
                } else if (existing !== undefined) {
                  returnedId = existing.reviewId;
                  if (existing.status === "armed" || existing.status === "reviewing") {
                    watchId = existing.reviewId;
                  }
                }
              }

              yield* clearIntent(true);
              return { stageReviewId: returnedId, watchReviewId: watchId };
            }),
          );
          finalized = true;
          if (finalizedReview.watchReviewId !== undefined) {
            yield* watchStageReview(input.runId, finalizedReview.watchReviewId);
          }
          return {
            ...launched,
            ...(finalizedReview.stageReviewId === undefined
              ? {}
              : { stageReviewId: finalizedReview.stageReviewId }),
          };
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (!finalized) {
                // Keep durable intent if interrupted mid-flight so crash recovery can inspect whether the run started.
                activeLaunchIntents.delete(intentKey);
              }
            }),
          ),
        );
      },
      // Serialize duplicate retries for the same (runId, idempotencyKey) and serialize stage-review reservations per discussion.
      (effect, input) => {
        const byKey = discussionImplLaunches.withLock(
          `${input.runId}\0${input.idempotencyKey}`,
          effect,
        );
        return input.stageReview === undefined && input.resolveStageReviewId === undefined
          ? byKey
          : stageReviewArmLocks.withLock(input.runId, byKey);
      },
    );
  const answer: Workflows["Service"]["answer"] = Effect.fn("Workflows.answer")(
    function* (runId, name, value, answeredBy) {
      const wait = yield* store.waitAt({ runId, wait: name });
      // Answered already, or never asked: kept, it would answer whatever asks there next.
      if (wait === undefined || wait.request_json === null) return;
      // Named by this asking of the question, so every answer to it is one signal.
      yield* signalWait(
        { runId, wait: name },
        value,
        {
          id: `answer:${wait.token}`,
          answeredBy: answeredBy?.label,
          answeredBySession: answeredBy?.sessionId,
        },
        { questionToken: wait.token },
      );
    },
  );
  const withdraw: Workflows["Service"]["withdraw"] = Effect.fn("Workflows.withdraw")(
    function* (runId, name, options) {
      yield* requireRun(runId);
      const wait = yield* store.waitAt({ runId, wait: name });
      // Only a question: a plain wait is something a run sleeps on, not something it asked.
      if (wait === undefined || wait.request_json === null) return "not_open" as const;
      const woke = {
        expired: true,
        value: null,
        withdrawn: { by: options.by, reason: options.reason ?? null },
      };
      if (!(yield* store.waitSignalled(runId, name, woke))) return "not_open" as const;
      yield* wake(wait, woke);
      return "withdrawn" as const;
    },
  );
  const signalAll = Effect.fn("WorkflowEngine.signalAll")(function* (
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: Schema.Json,
  ) {
    const valueJson = WorkflowStore.jsonText(value);
    let woken = 0;
    for (const wait of yield* store.waitsOn(address.channel, address.workflow)) {
      const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
      // A wait this value does not fit was not waiting for it; the others are still woken.
      if (Result.isFailure(yield* checkOutput(schema, valueJson))) continue;
      const woke = { expired: false, value };
      if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) continue;
      yield* wake(wait, woke);
      woken++;
    }
    return woken;
  });
  /** Tell the run that invoked this one, if one did, how it ended. */
  const ended = Effect.fn("WorkflowEngine.ended")(function* (runId: string) {
    const row = yield* store.run(runId);
    if (row === undefined || row.parent_run_id === null || row.parent_wait === null) return;
    if (row.ended_at === null) return;
    yield* signal(
      { runId: row.parent_run_id, wait: row.parent_wait },
      {
        outcome: row.status,
        value: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
        ...(row.detail === null ? {} : { reason: row.detail }),
      },
      { id: `${runId}/ended` },
    ).pipe(Effect.ignore);
  });

  /** A step in flight cannot be interrupted, so the agent it waits on is stopped instead. */
  const stopSteps = Effect.fn("WorkflowEngine.stopSteps")(function* (runId: string) {
    // A launch already in flight can still record its turn after the run is cancelled.
    const idleBeforeStops = !link.inFlight.busy(runId);
    const threads = yield* store.runningThreads(runId);
    const stopped = yield* Effect.filter(
      threads,
      ({ name, turn }) =>
        Effect.gen(function* () {
          const result = yield* stopTurn(turn, { once: true }).pipe(
            Effect.result,
            Effect.timeoutOption(STOP_TIMEOUT),
          );
          if (Option.isNone(result)) return false;
          if (Result.isSuccess(result.value)) return true;
          if (!result.value.failure.final) return false;
          yield* Effect.logWarning("Workflow agent stop refused", {
            runId,
            step: name,
            error: result.value.failure,
          });
          return true;
        }),
      { concurrency: STOP_CONCURRENCY },
    );
    yield* store.stepsCancelled(
      runId,
      END_STEP,
      stopped,
      idleBeforeStops && !link.inFlight.busy(runId),
    );
  });

  // Initial cancellation and retry sweeps must not both stop the same turn.
  const cancelling = new Set<string>();
  const recovery = yield* Semaphore.make(1);
  const recoverCancels = recovery.withPermit(
    Effect.flatMap(store.cancelsCutShort(END_STEP), (rows) =>
      Effect.forEach(
        rows,
        (row) => {
          const recover = Effect.gen(function* () {
            if (row.ended_at === null || cancelling.has(row.run_id)) return;
            if (
              row.workflow === DISCUSSION_WORKFLOW &&
              (yield* store.run(row.run_id))?.status !== "cancelled"
            )
              return;
            const engine = byTag.get(row.engine_tag);
            if (engine !== undefined) yield* withEngine(engine.interrupt(yield* executionOf(row)));
            yield* stopSteps(row.run_id);
          });
          return row.workflow === DISCUSSION_WORKFLOW
            ? discussionUpdates.withLock(row.run_id, recover)
            : recover;
        },
        { discard: true, concurrency: STOP_CONCURRENCY },
      ),
    ),
  );
  const cancelRun = Effect.fn("WorkflowEngine.cancelRun")(function* (
    row: WorkflowStore.RunRow,
    reason: string | undefined,
    stopNow: boolean,
  ) {
    const runId = row.run_id;
    if (row.ended_at !== null || cancelling.has(runId)) return;
    const engine = byTag.get(row.engine_tag);
    cancelling.add(runId);
    const cleanup = yield* Effect.gen(function* () {
      const handedOver = handingOver.get(runId);
      if (handedOver !== undefined) yield* Deferred.await(handedOver);
      // Ended first, so nothing the run still does can be recorded as its outcome. A run that
      // finished in the meantime keeps its own ending, and its cleanup is its own. Not cut off
      // midway: the engine would go on with a cancelled run, or its parent wait forever.
      const endedNow = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if (!(yield* store.runEnded(runId, "cancelled", reason ?? null, null))) return false;
          if (engine !== undefined) yield* withEngine(engine.interrupt(yield* executionOf(row)));
          yield* ended(runId);
          yield* placesFreed;
          return true;
        }),
      );
      if (!endedNow || !stopNow) return undefined;
      yield* stopSteps(runId);
      // What this run invoked was part of it.
      yield* Effect.forEach(
        yield* store.children(runId, "unfinished"),
        (child) => Effect.ignore(cancel(child.run_id, reason)),
        { discard: true },
      );
      // Started at once and while `cancelling` holds the sweep off, so this cleanup claims the
      // run and its first try is counted as the first.
      return yield* Effect.forkIn(endCancelled({ ...row, detail: reason ?? null }, true), scope, {
        startImmediately: true,
      });
    }).pipe(Effect.ensuring(Effect.sync(() => cancelling.delete(runId))));
    if (cleanup === undefined) return;
    // Waited for briefly, so the caller usually hears of a run that is cleaned up. A cleanup
    // can take minutes; it goes on by itself, and the sweep finishes one that is cut short.
    yield* Fiber.join(cleanup).pipe(Effect.timeoutOption(CANCEL_WAITS));
  });
  const cancel: Workflows["Service"]["cancel"] = Effect.fn("Workflows.cancel")(
    function* (runId, reason) {
      const row = yield* requireRun(runId);
      if (row.workflow !== DISCUSSION_WORKFLOW) return yield* cancelRun(row, reason, true);
      yield* discussionUpdates.withLock(
        runId,
        Effect.gen(function* () {
          yield* stopActiveAutopilotLocked(runId, reason ?? "Discussion was cancelled.");
          yield* cancelActiveStageReviewsLocked(runId, {
            reasonCode: "discussion_ended",
            reason: reason ?? "Discussion was cancelled.",
          });
          yield* cancelRun(yield* requireRun(runId), reason, true);
        }),
      );
    },
  );

  const retireDiscussion = Effect.fn("WorkflowEngine.retireDiscussion")(function* (
    row: WorkflowStore.RunRow,
  ) {
    const runId = row.run_id;
    clearAutopilotPlanSummaryAttempts(runId);
    yield* interruptAutopilotWatcher(runId);
    yield* interruptStageReviewWatchers(runId);
    const engine = byTag.get(row.engine_tag);
    if (row.ended_at === null) yield* cancelRun(row, undefined, true);
    if (engine && row.input_json !== null && Option.isSome(messages) && Option.isSome(sharding)) {
      const executionId = yield* executionOf(row);
      const entityId = EntityId.make(executionId);
      const address = EntityAddress.make({
        entityId,
        entityType: EntityType.make(`Workflow/${row.engine_tag}`),
        shardId: sharding.value.getShardId(entityId, "default"),
      });
      // Interrupt is a durable signal. Wait for the old execution to settle before
      // clearing its address, but never submit an already-pruned run to the engine.
      const request = yield* messages.value
        .requestIdForPrimaryKey({ address, tag: "run", id: "" })
        .pipe(Effect.orDie);
      if (Option.isSome(request)) {
        yield* withEngine(engine.interrupt(executionId));
        yield* withEngine(runner.execute(engine, executionOptions(row, executionId))).pipe(
          Effect.exit,
        );
      }
    }
    yield* link.inFlight.settled(runId);
    yield* Effect.forEach([...(turnTasks.get(runId)?.keys() ?? [])], Fiber.interrupt, {
      discard: true,
    });
    if ((yield* store.runningThreads(runId)).length) yield* stopSteps(runId);
    if ((yield* store.runningThreads(runId)).length)
      return yield* new WorkflowInputError({ problem: "Could not stop all discussion turns." });
    yield* clearJournal(row).pipe(Effect.orDie);
    dispatched.delete(runId);
  });
  const deleteDiscussion = Effect.fn("WorkflowEngine.deleteDiscussion")(function* (
    row: WorkflowStore.RunRow,
  ) {
    // Runs under the discussion lock (updateDiscussion). A live autopilot is stopped first so its
    // cleaning stop marker survives below; its cleanup then finishes outside this lock.
    const deletedStop = yield* stopActiveAutopilotLocked(row.run_id, "Discussion was deleted.");
    yield* cancelActiveStageReviewsLocked(row.run_id, {
      reasonCode: "discussion_ended",
      reason: "Discussion was deleted.",
    });
    if (deletedStop?.stopRecord?.cleanupPending === true) {
      yield* executeScopedAutopilotStopCleanup(deletedStop.stopRecord).pipe(
        Effect.ignore,
        Effect.forkIn(scope),
      );
    }
    yield* retireDiscussion(row);
    const stepsBeforeDelete = yield* store.steps(row.run_id);
    for (const review of stageReviewsOf(stepsBeforeDelete)) {
      if (review.preparedAttachments && review.preparedAttachments.length > 0) {
        yield* cleanupPendingStageReviewAttachments(review.preparedAttachments).pipe(
          provideDiscussionImplServices,
          Effect.ignore,
        );
      }
    }
    if (agents.deleteDiscussion)
      yield* agents
        .deleteDiscussion(row.run_id, row.idempotency_key)
        .pipe(Effect.mapError((error) => new WorkflowInputError({ problem: error.reason })));
    yield* store.deleteDiscussion(row.run_id);
    const idempotencyEntries = yield* keyValues
      .list(`${DISCUSSION_IMPL_IDEMPOTENCY_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of idempotencyEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const baselineEntries = yield* keyValues
      .list(`${DISCUSSION_IMPL_BASELINE_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of baselineEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const intentEntries = yield* keyValues
      .list(`${DISCUSSION_STAGE_REVIEW_INTENT_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of intentEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const autoAuthEntries = yield* keyValues
      .list(`${DISCUSSION_STAGE_REVIEW_AUTH_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of autoAuthEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const collectEpochEntries = yield* keyValues
      .list(`${DISCUSSION_STAGE_REVIEW_COLLECT_EPOCH_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of collectEpochEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const chainStopEntries = yield* keyValues
      .list(`${DISCUSSION_STAGE_REVIEW_STOP_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of chainStopEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    const autoReviseEntries = yield* keyValues
      .list(`${DISCUSSION_STAGE_REVIEW_AUTOREVISE_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    for (const entry of autoReviseEntries) {
      yield* keyValues.delete(entry.key).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
    }
    // A stop still interrupting its runs outlives its discussion (with the dispatch records it may
    // still have to reconcile); recoverAutopilots finishes it and then drops the marker.
    const stopsStillCleaning = new Set<string>();
    const autopilotsStillCleaning = new Set<string>();
    for (const entry of yield* keyValues
      .list(`${DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX}${row.run_id}:`)
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false))) {
      const decoded = decodeAutopilotStop(entry.valueJson);
      if (Option.isSome(decoded) && decoded.value.cleanupPending === true) {
        stopsStillCleaning.add(entry.key);
        autopilotsStillCleaning.add(decoded.value.autopilotId);
      }
    }
    const dispatchesOfStopsStillCleaning = (entry: {
      readonly key: string;
      readonly valueJson: string;
    }) => {
      if (!entry.key.startsWith(DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX)) return false;
      const decoded = decodeAutopilotPendingDispatch(entry.valueJson);
      return Option.isSome(decoded) && autopilotsStillCleaning.has(decoded.value.autopilotId);
    };
    for (const autopilotPrefix of [
      DISCUSSION_AUTOPILOT_AUTH_KEY_PREFIX,
      DISCUSSION_AUTOPILOT_DISPATCH_KEY_PREFIX,
      DISCUSSION_AUTOPILOT_INTENT_KEY_PREFIX,
      DISCUSSION_AUTOPILOT_RESUME_KEY_PREFIX,
      DISCUSSION_AUTOPILOT_STOP_KEY_PREFIX,
    ]) {
      const entries = yield* keyValues
        .list(`${autopilotPrefix}${row.run_id}:`)
        .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      for (const entry of entries) {
        if (stopsStillCleaning.has(entry.key) || dispatchesOfStopsStillCleaning(entry)) continue;
        yield* keyValues
          .delete(entry.key)
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      }
    }
    yield* placesFreed;
  });
  const reopenDiscussion = Effect.fn("WorkflowEngine.reopenDiscussion")(function* (
    row: WorkflowStore.RunRow,
  ) {
    const runId = row.run_id;
    if (!byTag.has(row.engine_tag))
      return yield* new WorkflowNotRegisteredError({ workflow: row.engine_tag });
    yield* retireDiscussion(row);
    yield* stopActiveAutopilotLocked(runId, "Discussion was reopened.");
    yield* cancelActiveStageReviewsLocked(runId, {
      reasonCode: "discussion_reopened",
      reason: "Discussion was reopened.",
    });
    const next = nextDiscussionTurn(yield* store.steps(runId));
    yield* store.reopenDiscussion(runId, next, yield* random.uuidV4());
    yield* handOver(runId, dispatch(row));
  });

  const repeatSweep = (work: Effect.Effect<void>, interval: Duration.Duration) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Workflow sweep failed", cause)),
      Effect.andThen(Effect.sleep(interval)),
      Effect.forever,
      Effect.forkScoped,
    );
  // Definition-dependent work needs loaded workflows. Pending stops only need the store.
  if (registered.length > 0) {
    yield* repeatSweep(sweep, SWEEP_EVERY);
    yield* repeatSweep(recoverStageReviews, STAGE_REVIEW_RECOVERY_EVERY);
  }
  yield* repeatSweep(recoverCancels, STOP_RETRY_EVERY);

  // Steps were registered before this engine existed; now they can reach it.
  link.current = {
    // A retried step sends its numbered signals again; to its code they were delivered.
    signal: (address, value, options) =>
      Effect.map(signal(address, value, options), (delivery) =>
        delivery === "already_delivered" ? "delivered" : delivery,
      ),
    signalAll,
    start,
    ended,
    watchTurn,
    placeAsked: Effect.fn("WorkflowEngine.placeAsked")(function* (place) {
      const asked = yield* store.placeAsked(place);
      yield* placesTaken(asked.given);
      if (asked.held) yield* placeWake(place.runId, place.name);
      return asked.held;
    }),
    placeLeft: Effect.fn("WorkflowEngine.placeLeft")(function* (runId, name) {
      yield* store.placeLeft(runId, name);
      yield* placesFreed;
    }),
    placesFreed,
    cancel: (runId, reason) => cancel(runId, reason),
    withdraw,
    list: Effect.fn("WorkflowEngine.list")(function* (filter) {
      if (filter.before !== undefined && !(yield* store.runExists(filter.before))) {
        return yield* Effect.die(new Error(`runs' \`before\` names no run: ${filter.before}.`));
      }
      return (yield* store.runsWhere({ ...filter, omitResult: true })).map((row) => ({
        id: row.run_id,
        workflow: row.workflow,
        key: row.idempotency_key,
        title: row.title,
        status: row.status,
        detail: row.detail,
        tags: WorkflowStore.jsonValue(row.tags_json) as ReadonlyArray<string>,
        subject: row.subject_json === null ? null : WorkflowStore.subjectOf(row.subject_json),
        startedAt: row.started_at,
        endedAt: row.ended_at,
      }));
    }),
  };

  return Workflows.of({
    start,
    hooks: Effect.succeed(hooks.map(({ workflow, name, path }) => ({ workflow, name, path }))),
    // A cancelled run whose cleanup has not worked yet still needs its version to run it.
    unfinished: Effect.map(
      Effect.all([store.unfinished, store.runsToEnd(END_STEP, END_TRIES, endTags)]),
      ([open, ending]) => [
        ...open,
        ...ending.map((row) => ({ workflow: row.workflow, version: Number(row.version) })),
      ],
    ),
    deliver,
    signal,
    updateDiscussion,
    startDiscussionImplementation,
    previewDiscussionImplementationStart,
    preflightDiscussionAutopilotResume,
    getThreadWorktreeCleanupBlocker: Effect.fn("Workflows.getThreadWorktreeCleanupBlocker")(
      function* (threadId) {
        const activeAutopilotRuns = yield* store.activeAutopilotDiscussionRunIds;
        for (const runId of activeAutopilotRuns) {
          const steps = yield* stepsByPrefix(runId, "autopilot-");
          const ap = autopilotOf(steps);
          if (
            ap !== null &&
            isDiscussionAutopilotActive(ap) &&
            (ap.activeThreadId === threadId || ap.implementer.continueThreadId === threadId)
          ) {
            return "Cannot remove worktree while Discussion Autopilot is active for this thread.";
          }
        }
        const activeReviewRuns = yield* store.activeStageReviewDiscussionRunIds;
        for (const runId of activeReviewRuns) {
          const steps = yield* stepsByPrefix(runId, "stage-review-");
          const blocking = stageReviewsOf(steps).find(
            (review) =>
              review.threadId === threadId &&
              (review.status === "armed" || review.status === "reviewing"),
          );
          if (blocking !== undefined) {
            return "Cannot remove worktree while a discussion stage review is active for this thread.";
          }
        }
        return null;
      },
    ),
    markImplementationWorktreeCleanedUp: Effect.fn("Workflows.markImplementationWorktreeCleanedUp")(
      function* (threadId) {
        const runIds = yield* store.discussionRunIdsLinkingThread(threadId);
        for (const runId of runIds) {
          yield* discussionUpdates.withLock(
            runId,
            Effect.gen(function* () {
              const implSteps = yield* stepsByPrefix(runId, "impl-");
              const completedSteps = implSteps
                .filter((step) => step.name.startsWith("impl-"))
                .map(({ name, status, result_json }) => ({
                  name,
                  status,
                  result: result_json === null ? null : WorkflowStore.jsonValue(result_json),
                }));
              // Track latest persisted workspace per turn BEFORE propagation so earlier legacy
              // rounds get stamped explicitly in SQLite too.
              const persistedWorkspaceByTurn = new Map<number, string | undefined>();
              const orderedRaw = completedSteps
                .map((step) => {
                  const match = /^impl-(\d+)$/.exec(step.name);
                  return match && step.status === "completed"
                    ? { seq: Number(match[1]), result: step.result }
                    : null;
                })
                .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
                .sort((left, right) => left.seq - right.seq);
              for (const entry of orderedRaw) {
                const decoded = decodeDiscussionImplLink(entry.result);
                if (Option.isSome(decoded) && decoded.value.threadId === threadId) {
                  persistedWorkspaceByTurn.set(decoded.value.turn, decoded.value.workspace);
                }
              }
              const existing = resolveDiscussionImplementations(completedSteps).filter(
                (item) => item.threadId === threadId,
              );
              let nextSeq = nextDiscussionImplementationSeq(implSteps);
              for (const link of existing) {
                if (persistedWorkspaceByTurn.get(link.turn) === "worktree") continue;
                const updatedLink: DiscussionImplementationLink = {
                  ...link,
                  workspace: "worktree",
                };
                yield* store.recordDiscussionChange(
                  runId,
                  discussionImplStep(nextSeq),
                  updatedLink,
                );
                nextSeq += 1;
              }
            }),
          );
        }
      },
    ),
    answer,
    resume,
    cancel,
    withdraw,
    get: Effect.fn("Workflows.get")(function* (runId, options) {
      const row = yield* requireRun(runId);
      const children = yield* store.children(runId, "all", "preview");
      const discussion =
        row.workflow === DISCUSSION_WORKFLOW && row.input_json !== null
          ? decodeDiscussion(WorkflowStore.jsonValue(row.input_json))
          : Option.none();
      const discussionWindow = options?.discussionWindow;
      let steps: ReadonlyArray<WorkflowStore.StepRow>;
      let discussionHistory: DiscussionHistoryMeta | undefined;
      let queued: { readonly turn: number; readonly message: DiscussionMessage } | undefined;

      if (
        discussionWindow !== undefined &&
        Option.isSome(discussion) &&
        discussion.value.mode === "chat" &&
        discussion.value.chat !== undefined
      ) {
        const metadataRows = store.discussionStepMetadata
          ? yield* store.discussionStepMetadata(runId)
          : (yield* store.steps(runId)).map(stepRowToDiscussionMetadata);
        const planned = planBoundedDiscussionFetch({
          row,
          discussion: { ...discussion.value, chat: discussion.value.chat },
          metadataRows,
          window: discussionWindow,
        });
        discussionHistory = planned.discussionHistory;
        steps = store.stepsByNames
          ? yield* store.stepsByNames(runId, planned.neededStepNames)
          : yield* store.steps(runId).pipe(
              Effect.map((all) => {
                const wanted = new Set(planned.neededStepNames);
                return all.filter((step) => wanted.has(step.name));
              }),
            );
        queued =
          row.ended_at === null
            ? yield* queuedDiscussionAtTurn(runId, planned.totalTurns)
            : undefined;
      } else {
        steps = yield* store.steps(runId);
        queued =
          row.ended_at === null && Option.isSome(discussion) && discussion.value.mode === "chat"
            ? yield* queuedDiscussion(runId, steps)
            : undefined;
      }

      // Reconcile native_fork impl links whose async fork transfer fell back to portable_context.
      const reconciledImplResults = new Map<string, DiscussionImplementationLink>();
      if (Option.isSome(discussion) && Option.isSome(threadManagement)) {
        const nativeForkLinks: Array<{
          readonly stepName: string;
          readonly link: DiscussionImplementationLink;
        }> = [];
        const nativeForkThreadIds = new Set<ThreadId>();
        for (const step of steps) {
          if (
            !step.name.startsWith("impl-") ||
            step.status !== "completed" ||
            step.result_json === null
          ) {
            continue;
          }
          const decoded = decodeDiscussionImplLink(WorkflowStore.jsonValue(step.result_json));
          if (Option.isSome(decoded) && decoded.value.inheritedFrom?.mode === "native_fork") {
            nativeForkLinks.push({ stepName: step.name, link: decoded.value });
            nativeForkThreadIds.add(decoded.value.threadId);
          }
        }
        if (nativeForkThreadIds.size > 0) {
          const downgradedThreads = new Set<ThreadId>();
          yield* Effect.forEach(
            nativeForkThreadIds,
            (threadId) =>
              threadManagement.value
                .getThreadRecords(threadId, ["runs", "contextTransfers", "contextHandoffs"])
                .pipe(
                  Effect.provideService(SqlClient.SafeIntegers, false),
                  Effect.orElseSucceed(() => null),
                  Effect.tap((records) =>
                    Effect.sync(() => {
                      if (
                        records !== null &&
                        inferInheritanceModeFromProjection(records) === "portable_context"
                      ) {
                        downgradedThreads.add(threadId);
                      }
                    }),
                  ),
                ),
            { concurrency: DISCUSSION_IMPL_RECONCILE_CONCURRENCY, discard: true },
          );
          for (const { stepName, link } of nativeForkLinks) {
            if (link.inheritedFrom !== undefined && downgradedThreads.has(link.threadId)) {
              reconciledImplResults.set(stepName, {
                ...link,
                inheritedFrom: { ...link.inheritedFrom, mode: "portable_context" },
              });
            }
          }
        }
      }
      return {
        run: toRun(row),
        ...(Option.isSome(discussion) ? { discussion: discussion.value } : {}),
        ...(queued ? { queuedDiscussion: queued } : {}),
        references: yield* store.references(runId),
        questions: yield* questionsOf(yield* store.requestsOf([runId])),
        ...(children.length === 0 ? {} : { children: children.map(toRun) }),
        ...(discussionHistory !== undefined ? { discussionHistory } : {}),
        steps: steps.map((step) => ({
          name: step.name,
          kind: step.kind,
          status: step.status,
          attempts: Number(step.attempts),
          detail: step.detail,
          threadId: step.thread_id,
          ...(Option.isSome(discussion) && step.turn_id ? { turnId: step.turn_id } : {}),
          environmentId: step.environment_id,
          result:
            reconciledImplResults.get(step.name) ??
            (step.result_json === null
              ? null
              : sanitizePublicStageStepResult(
                  step.name,
                  WorkflowStore.jsonValue(step.result_json),
                )),
          said: step.said,
          ...(step.ahead === null ? {} : { ahead: Number(step.ahead) }),
          startedAt: step.started_at,
          endedAt: step.ended_at,
        })),
      };
    }),
    list: Effect.fn("Workflows.list")(function* (filter) {
      if (filter?.before !== undefined || filter?.limit !== undefined) {
        if (filter.before !== undefined && !(yield* store.runExists(filter.before))) {
          return yield* new WorkflowInputError({
            problem: `No run ${filter.before} to list after.`,
          });
        }
        // One ordered list, so a page ends where the next begins. As in `t3 workflow list`, a
        // skipped run no other run invoked is listed only when asked for by status.
        const rows = yield* store.runsWhere({
          result: filter.result,
          status: filter.status,
          tag: filter.tag,
          subject: filter.subject,
          before: filter.before,
          limit: filter.limit,
          skippedTopLevel: filter.status === undefined ? false : undefined,
        });
        return rows.map(toRun);
      }
      if (filter?.tag === undefined && filter?.subject === undefined)
        return (yield* store.runs(filter?.status, filter?.result)).map(toRun);
      const where = {
        status: filter.status,
        tag: filter.tag,
        subject: filter.subject,
        result: filter.result,
      };
      if (filter.status !== undefined) return (yield* store.runsWhere(where)).map(toRun);
      // Skipped runs are counted apart, as in the unfiltered list, so they cannot push out the rest.
      const rows = [
        ...(yield* store.runsWhere({ ...where, skippedTopLevel: false })),
        ...(yield* store.runsWhere({ ...where, skippedTopLevel: true })),
      ];
      // The two reads are separate, so a run that turned skipped between them can be in both.
      return [...new Map(rows.map((row) => [row.run_id, row])).values()]
        .toSorted((a, b) => b.started_at.localeCompare(a.started_at))
        .map(toRun);
    }),
    about: Effect.fn("Workflows.about")(function* (item) {
      // Keyed as the subject was kept, so an item named without its address is found too.
      const identity =
        item.issue !== undefined
          ? issueReference(item.issue)
          : item.pullRequest !== undefined
            ? pullRequestReferenceOf(item.pullRequest, { url: item.subject })
            : undefined;
      // Each partition is capped on its own, as in `list`, so skipped runs cannot push out the rest.
      const newestFirst = (left: { started_at: string }, right: { started_at: string }) =>
        right.started_at.localeCompare(left.started_at);
      const found = [];
      for (const skippedTopLevel of [false, true]) {
        const rows = [
          ...(yield* store.runsWhere({ subject: item.subject, skippedTopLevel })),
          ...(identity === undefined
            ? []
            : yield* store.runsWhere({
                subject: { kind: identity.kind, key: identity.key },
                skippedTopLevel,
              })),
        ];
        found.push(
          ...[...new Map(rows.map((row) => [row.run_id, row])).values()]
            .toSorted(newestFirst)
            .slice(0, 500),
        );
      }
      // The two lookups are separate reads, so a run that turned skipped between them can be in both.
      const runs = [...new Map(found.map((row) => [row.run_id, row])).values()]
        .toSorted(newestFirst)
        .map(toRun);
      const about = new Set(runs.map((run) => run.runId));
      const open = yield* questions;
      return { runs, questions: open.filter((question) => about.has(question.runId)) };
    }),
    waitFor,
    questions,
    counts,
    stored: Effect.fn("Workflows.stored")(function* (prefix) {
      return (yield* keyValues.list(prefix))
        .filter((row) => !isReservedWorkflowStoreKey(row.key))
        .map((row) => ({
          key: row.key,
          value: WorkflowStore.jsonValue(row.valueJson),
        }));
    }),
    storeSet: Effect.fn("Workflows.storeSet")(function* (key, value) {
      if (isReservedWorkflowStoreKey(key)) {
        return yield* new WorkflowInputError({
          problem: "This storage key is reserved for internal workflow state.",
        });
      }
      yield* keyValues.set(key, WorkflowStore.jsonText(value));
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (key) {
      if (isReservedWorkflowStoreKey(key)) {
        return yield* new WorkflowInputError({
          problem: "This storage key is reserved for internal workflow state.",
        });
      }
      yield* keyValues.delete(key);
    }),
    watch,
    sweep: Effect.all([sweep, recoverCancels, recoverStageReviews], {
      concurrency: 3,
      discard: true,
    }),
  });
});

/**
 * The workflow service with these definitions registered, on the SQLite database provided to it.
 * Only one process may run this layer against a database.
 */
export const layer = (
  definitions: ReadonlyArray<WorkflowDefinition>,
  store: typeof WorkflowStore.layer = WorkflowStore.layer,
) => {
  const registered = definitions.map(
    (definition) => [definition, engineWorkflow(definition)] as const,
  );
  const layerDefinitions = Layer.mergeAll(
    Layer.empty,
    ...registered.map(([definition, engine]) => layerDefinition(definition, engine)),
  );
  return Layer.effect(Workflows, make(registered)).pipe(
    Layer.provide(layerDefinitions),
    Layer.provide(store),
    Layer.provide(Layer.merge(layerKeyValues, layerEngineLink)),
    Layer.provide(
      registered.length === 0
        ? WorkflowEngine.layerMemory
        : ClusterWorkflowEngine.layer.pipe(
            // Merged so the sweep can prune ended runs' journals from the same storage. Shard locks
            // stay in memory: the server ownership lock already keeps other processes off this
            // database, and a slow SQL lock refresh would otherwise interrupt every running step.
            Layer.provideMerge(SingleRunner.layer({ runnerStorage: "memory" })),
          ),
    ),
    Layer.provide(Layer.succeed(SqlClient.SafeIntegers, true)),
    // Engine fibers fork from this build, so polls, activities and their store calls are all marked.
    Layer.provide(Layer.succeed(References.TracerSpanAnnotations, routineSpan)),
  );
};
