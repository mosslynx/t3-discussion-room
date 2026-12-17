import {
  DiscussionAction,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
  WorkflowHook,
  WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import { WorkflowRun, WorkflowRunStatus, WorkflowStep } from "../../../workflows/WorkflowStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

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

export const WorkflowToolkit = Toolkit.make(WorkflowTool);
