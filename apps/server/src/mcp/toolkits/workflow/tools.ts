import {
  NonNegativeInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
} from "@t3tools/contracts/orchestratorMcp";
import {
  DiscussionAction,
  DiscussionStageReviewFollowUps,
  WorkflowHook,
  WorkflowRunDetail,
} from "@t3tools/contracts/workflow";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import { WorkflowRun, WorkflowRunStatus, WorkflowStep } from "../../../workflows/WorkflowStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  DISCUSSION_READ_MAX_CHARS,
  DISCUSSION_READ_MAX_LIMIT,
  DiscussionReadAutopilot,
  DiscussionReadResult,
  DiscussionReadView,
} from "./discussionRead.ts";

export const WORKFLOW_READ_ACTIONS = ["list", "read", "questions", "store"] as const;

// Wait names, store keys and channels match exactly, so they keep their spaces.
const ExactName = Schema.String.check(
  Schema.makeFilter((name: string) => name.trim().length > 0, { expected: "a non-blank string" }),
);

const WorkflowTool = Tool.make("t3_workflow", {
  description:
    "Durable workflow runs on this server. start with workflow, input and idempotencyKey (same key, same run). list previews newest first by status, tag or subject (URL or thread id). Page with limit and before (last run id), checking more. Pages omit top-level skipped runs unless filtered by status. read a runId for full results, steps and discussion. updateDiscussion takes runId, turn (zero-based) and a change such as {_tag:'pin'}. questions lists open questions by kind. hooks lists trigger paths. store lists keys by prefix, store_set writes key and value, store_delete removes a key. signal sends value to runId and wait or workflow and channel. Answer questions with {choice, reason?}. withdraw closes a question by runId and wait as timed out, with optional reason. resume retries a paused step. cancel ends a run.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...WORKFLOW_READ_ACTIONS,
      "hooks",
      "start",
      "updateDiscussion",
      "signal",
      "resume",
      "cancel",
      "withdraw",
      "store_set",
      "store_delete",
    ]),
    workflow: Schema.optional(TrimmedNonEmptyString),
    input: Schema.optional(Schema.Json),
    idempotencyKey: Schema.optional(TrimmedNonEmptyString),
    runId: Schema.optional(TrimmedNonEmptyString),
    turn: Schema.optional(DiscussionAction.fields.turn),
    change: Schema.optional(DiscussionAction.fields.action),
    status: Schema.optional(WorkflowRunStatus),
    tag: Schema.optional(ExactName),
    subject: Schema.optional(ExactName),
    kind: Schema.optional(ExactName),
    wait: Schema.optional(ExactName),
    key: Schema.optional(ExactName),
    channel: Schema.optional(ExactName),
    value: Schema.optional(Schema.Json),
    signalId: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description: "Reuse it to retry the same signal. A new signal gets a new id.",
      }),
    ),
    reason: Schema.optional(Schema.String),
    before: Schema.optional(TrimmedNonEmptyString),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: Schema.Struct({
    run: Schema.optional(WorkflowRun),
    discussion: WorkflowRunDetail.fields.discussion,
    queuedDiscussion: WorkflowRunDetail.fields.queuedDiscussion,
    steps: Schema.optional(Schema.Array(WorkflowStep)),
    runs: Schema.optional(Schema.Array(WorkflowRun)),
    more: Schema.optional(Schema.Boolean),
    questions: Schema.optional(Schema.Array(Workflows.WorkflowQuestion)),
    hooks: Schema.optional(Schema.Array(WorkflowHook)),
    entries: Schema.optional(
      Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Json })),
    ),
    delivery: Schema.optional(Schema.Literals(["delivered", "buffered"])),
    alreadyDelivered: Schema.optional(Schema.Boolean),
    withdrawal: Schema.optional(Schema.Literals(["withdrawn", "not_open"])),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Workflows.Workflows,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Workflow runs")
  .annotate(Tool.Destructive, true)
  // Outside clients and the CLI drive workflows. An agent in a thread reaches them through the
  // CLI, so the tool costs no thread any context.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const DiscussionReadTool = Tool.make("t3_discussion_read", {
  description:
    "Read a multi-agent discussion's public turns by `runId` (excludes private, group, and unshared replies). View `public` (default) or `summary`. Page with `afterTurn=nextAfterTurn` and `limit`. Drill down with `turn`, or read cut-off text with `step` and `textOffset=nextTextOffset`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    runId: TrimmedNonEmptyString,
    view: Schema.optional(DiscussionReadView),
    afterTurn: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: DISCUSSION_READ_MAX_LIMIT })),
    ),
    maxCharsPerReply: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: DISCUSSION_READ_MAX_CHARS })),
    ),
    turn: Schema.optional(NonNegativeInt),
    step: Schema.optional(TrimmedNonEmptyString),
    textOffset: Schema.optional(NonNegativeInt),
  }),
  success: DiscussionReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, Workflows.Workflows],
})
  .annotate(Tool.Title, "Read a discussion")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkflowsOff);

const DiscussionAutopilotPauseTool = Tool.make("t3_discussion_autopilot_pause", {
  description:
    "Pause or emergency-stop an active multi-agent discussion autopilot by `runId`. Read/pause/stop only: cannot start, resume, or change autopilot rules.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    runId: TrimmedNonEmptyString,
    mode: Schema.optional(Schema.Literals(["pause", "stop"])),
    reason: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    runId: Schema.String,
    action: Schema.Literals(["pause", "stop"]),
    autopilot: Schema.NullOr(DiscussionReadAutopilot),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Workflows.Workflows,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Pause or stop discussion autopilot")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkflowsOff);

const DiscussionImplementTool = Tool.make("t3_discussion_implement", {
  description:
    "Dispatch implementation work for a discussion. Members can omit `runId`. Continues the latest active linked thread or starts one (default workspace: worktree). Use `createNew: true` to start another. Choose `member` (active name, @name or zero-based index) or `modelSelection` from `orchestrator_capabilities`. On continuation these and `workspace` must match. Pass `threadId` alone to continue a specific thread as-is. Enable `stageReview: true` (optional `stage`, `focus`, `followUps` 0-50, `autoSummarize`; defaults inherit the room's auto follow-up config when enabled) only when the user asks for automatic stage review.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    runId: Schema.optional(TrimmedNonEmptyString),
    prompt: TrimmedNonEmptyString,
    threadId: Schema.optional(ThreadId),
    createNew: Schema.optional(Schema.Boolean),
    stageReview: Schema.optional(Schema.Boolean),
    stage: Schema.optional(TrimmedNonEmptyString),
    focus: Schema.optional(TrimmedNonEmptyString),
    followUps: Schema.optional(DiscussionStageReviewFollowUps),
    autoSummarize: Schema.optional(Schema.Boolean),
    workspace: Schema.optional(Schema.Literals(["worktree", "root"])),
    member: Schema.optional(Schema.Union([NonNegativeInt, TrimmedNonEmptyString])),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
    clientRequestId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    runId: Schema.String,
    turn: NonNegativeInt,
    mode: Schema.Literals(["continued", "created"]),
    threadId: ThreadId,
    link: Schema.String,
    implementationRunId: Schema.NullOr(RunId),
    stageReviewArmed: Schema.Boolean,
    stageReviewId: Schema.NullOr(Schema.String),
    resolvedStageReviewId: Schema.NullOr(Schema.String),
    linkError: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Workflows.Workflows,
    ThreadManagementService.ThreadManagementService,
    ProviderRegistry.ProviderRegistry,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Dispatch discussion implementation")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkflowsOff);

export const WorkflowToolkit = Toolkit.make(
  WorkflowTool,
  DiscussionReadTool,
  DiscussionImplementTool,
  DiscussionAutopilotPauseTool,
);
