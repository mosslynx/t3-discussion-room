// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; a sync hash keeps agentMessageId a plain function.
import * as NodeCrypto from "node:crypto";

import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2ProviderFailureClass,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { DiscussionMaterials } from "@t3tools/contracts/workflow";
import { isWindowsDrivePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config.ts";
import { estimateFinalProviderInputChars } from "./discussionHistoryBudget.ts";
import type { IssueAddress } from "./WorkflowForge.ts";

export class WorkflowAgentError extends Schema.TaggedError<WorkflowAgentError>()(
  "WorkflowAgentError",
  { reason: Schema.String, final: Schema.optional(Schema.Boolean) },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface AgentModel {
  readonly instanceId: string;
  readonly model: string;
  /** The model's own options, such as reasoning effort, as `{ id, value }` pairs. */
  readonly options?: ModelSelection["options"];
}

/** How a new thread starts, as `t3_thread_launch` takes it. Unset fields follow the project. */
export interface AgentLaunch {
  /** Where its files are: the project's checkout by default, or a worktree of its own. */
  readonly workspace?: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  /** A local discussion thread has no T3 MCP tools and returns only the assistant's own text. */
  readonly discussion?: true | undefined;
  /** The exact turn whose context the new discussion branch would inherit. */
  readonly forkFrom?: { readonly threadId: string; readonly turnId?: string } | undefined;
  /** Build the full transcript only when the provider cannot fork. */
  readonly forkFallback?: () => {
    readonly brief: string;
    readonly materials?: DiscussionMaterials;
  };
}

const isMaterials = Schema.is(DiscussionMaterials);
export const discussionTranscript = Effect.fn("WorkflowAgents.discussionTranscript")(function* (
  build: NonNullable<AgentLaunch["forkFallback"]>,
) {
  const { brief, materials } = build();
  const configOption = yield* Effect.serviceOption(ServerConfig);
  const attachmentsDir = Option.isSome(configOption) ? configOption.value.attachmentsDir : null;
  const finalLength = estimateFinalProviderInputChars({ brief, materials, attachmentsDir });
  if (
    finalLength > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
    (materials &&
      (!isMaterials(materials) || getProviderAttachmentLimitError(materials.attachments)))
  ) {
    return yield* new WorkflowAgentError({
      reason: "The discussion transcript exceeds the input limit.",
    });
  }
  return { brief, materials };
});

export const AgentTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  /** Fork dispatch already fell back to a new thread with the full transcript. */
  usedForkFallback: Schema.optional(Schema.Boolean),
  /** The linked environment the thread is in. Absent for this one. */
  environment: Schema.optional(Schema.String),
  /** When the step's first turn started, which its time limit counts from. */
  startedAt: Schema.optional(Schema.Number),
  /** Why no turn was started, for a step that takes that as an answer. The ids are then empty. */
  failed: Schema.optional(Schema.String),
  /** True when a post-launch stop arrived and interrupting this turn failed; engine retries stop. */
  stopPending: Schema.optional(Schema.Boolean),
});
export type AgentTurn = typeof AgentTurn.Type;

export const AgentResult = Schema.Struct({
  /**
   * How the turn ended. `stopped` is someone ending it on purpose, which is not a reason to try
   * again; `failed` is the turn dying underneath the agent. `unreadable` means the turn failed
   * but its cause could not be read.
   */
  ending: Schema.Literals(["completed", "failed", "stopped", "unreadable"]),
  failureClass: Schema.optionalKey(OrchestrationV2ProviderFailureClass),
  /** True when the turn ended because its step timeout expired rather than an explicit stop. */
  timedOut: Schema.optional(Schema.Boolean),
  detail: Schema.String,
  reply: Schema.String,
  /** What the agent submitted against the output schema, when it did. */
  output: Schema.optional(Schema.Json),
  /** The turn failed on a provider usage limit, which a try at once only meets again. */
  usageLimited: Schema.optional(Schema.Boolean),
});
export type AgentResult = typeof AgentResult.Type;

/** What a continued thread says to options that only shape a new one. */
export const launchOnContinue = new WorkflowAgentError({
  reason:
    "`workspace`, `runtimeMode`, `interactionMode` and `discussion` shape a new thread. A continued `thread` keeps how it started.",
});

/** A project named by its folder instead of its id. */
export const isProjectPath = (project: string) =>
  project.startsWith("/") || isWindowsDrivePath(project);

/** Where agent steps run. The server implements it with threads; tests stand in for it. */
/**
 * Thread, message and command ids all derive from the step's key, so a start that is asked for
 * again after a crash finds the turn it already started.
 */
export const agentMessageId = (key: string) =>
  `workflow:${NodeCrypto.createHash("sha256").update(key).digest("hex")}`;

export class WorkflowAgents extends Context.Service<
  WorkflowAgents,
  {
    readonly retainMaterials?: (
      runId: string,
      materials: DiscussionMaterials,
    ) => Effect.Effect<
      {
        readonly materials: DiscussionMaterials;
        readonly release: Effect.Effect<void>;
      },
      WorkflowAgentError
    >;
    readonly deleteDiscussion?: (
      runId: string,
      idempotencyKey: string,
    ) => Effect.Effect<void, WorkflowAgentError>;
    /** Look up an already-persisted deterministic turn for `key` before starting a new launch. */
    readonly findStartedTurn?: (input: {
      readonly key: string;
      readonly thread: string | undefined;
      readonly environment: string | undefined;
    }) => Effect.Effect<AgentTurn | undefined, WorkflowAgentError>;
    /** Start a turn. The same `key` is the same turn, however often it is asked for. */
    readonly start: (input: {
      readonly key: string;
      /** The run and step this turn is for, which a new thread is marked with. */
      readonly origin: { readonly runId: string; readonly workflow: string; readonly step: string };
      readonly title: string;
      readonly prompt: string;
      readonly materials?: DiscussionMaterials;
      readonly outputSchema: Readonly<Record<string, Schema.Json>> | undefined;
      readonly model: AgentModel | undefined;
      readonly runtimeMode?: RuntimeMode | undefined;
      readonly t3Tools?: boolean | undefined;
      /** The project a new thread is made in: its id, or its folder. Not needed to continue `thread`. */
      readonly project: string | undefined;
      /** The linked environment to run in. Absent for this one. */
      readonly environment: string | undefined;
      /** Continue this thread instead of starting one. */
      readonly thread: string | undefined;
      readonly freshContext?: boolean;
      /** An issue the thread is about, which it is linked to. */
      readonly issue?: IssueAddress | undefined;
      /** How a new thread starts. Refused with `thread`, which keeps how it started. */
      readonly launch?: AgentLaunch | undefined;
    }) => Effect.Effect<AgentTurn, WorkflowAgentError>;
    /**
     * Wait for the turn to end and return what it produced. With `quiet`, a turn that ended
     * without the output it owes is waited past: its agent may be waiting to be woken, and
     * submits from a later turn. Only once the thread has done nothing for `quiet` is the turn
     * returned without output.
     */
    readonly result: (
      turn: AgentTurn,
      options?: { readonly quiet?: Duration.Duration | undefined },
    ) => Effect.Effect<AgentResult, WorkflowAgentError>;
    /**
     * Stop whatever the thread is doing, when its run is cancelled. `ended` when there was nothing
     * to stop: the turn had already ended.
     */
    readonly interrupt: (
      thread: {
        readonly threadId: string;
        readonly environment?: string | undefined;
        /** The step's own turn. With it, a turn of someone else's on the same thread is left alone. */
        readonly turnId?: string | undefined;
      },
      options?: { readonly once?: boolean },
    ) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
  }
>()("t3/workflows/WorkflowAgents") {}
