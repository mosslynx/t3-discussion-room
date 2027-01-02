import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import {
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_WORKFLOW,
  isDiscussionAutopilotActive,
  resolveDiscussionAutopilot,
  resolveDiscussionImplementations,
  resolveDiscussionImplementationThreads,
  resolveDiscussionMemberModels,
  resolveDiscussionRoster,
  resolveDiscussionStageReviews,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionImplementationLink,
  type DiscussionStageReviewFollowUps,
  type WorkflowStartDiscussionImplementationInput,
} from "@t3tools/contracts/workflow";
import {
  discussionContextRecord,
  discussionHandoffReferences,
  discussionImplementationReferences,
  missingDiscussionReferenceTokens,
} from "@t3tools/shared/composerContextReferences";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import {
  providerOptionDescriptors,
  refuseAgentModePick,
  resolveInteractionMode,
  resolveRuntimeMode,
} from "../../delegatedTaskModes.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertNotInternalDiscussionThread,
  assertSendableThread,
  assertTargetWithinLimits,
  readCaller,
  threadNotFound,
  unavailable,
} from "../../threadAccess.ts";
import { readPublicDiscussion, summarizePublicAutopilot } from "./discussionRead.ts";
import { WORKFLOW_READ_ACTIONS, WorkflowToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const refused = (error: Workflows.WorkflowError) => invalid(error.message);
const isRead = (action: string): action is (typeof WORKFLOW_READ_ACTIONS)[number] =>
  (WORKFLOW_READ_ACTIONS as ReadonlyArray<string>).includes(action);

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const workflowsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.workflows === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Workflows is off on this machine. The user can turn it on in its Settings → Labs.",
          }),
        ),
  ),
);

export const layer = McpToolAccess.toLayer(WorkflowToolkit, {
  t3_workflow: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        if (input.action === "questions") {
          const questions = yield* workflows.questions.pipe(Effect.mapError(refused));
          return {
            questions:
              input.kind === undefined
                ? questions
                : questions.filter((question) => question.kind === input.kind),
          };
        }
        if (input.action === "store") {
          return {
            entries: yield* workflows.stored(input.key ?? "").pipe(Effect.mapError(refused)),
          };
        }
        if (input.action === "list") {
          const paged = input.limit !== undefined || input.before !== undefined;
          const limit = input.limit ?? 500;
          const runs = yield* workflows
            .list({
              result: "preview",
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.tag === undefined ? {} : { tag: input.tag }),
              ...(input.subject === undefined ? {} : { subject: input.subject }),
              // One more than asked, to tell whether more follow.
              ...(paged ? { limit: limit + 1 } : {}),
              ...(input.before === undefined ? {} : { before: input.before }),
            })
            .pipe(Effect.mapError(refused));
          return paged ? { runs: runs.slice(0, limit), more: runs.length > limit } : { runs };
        }
        const runId = yield* required(input.runId, "runId");
        return yield* workflows.get(runId).pipe(Effect.mapError(refused));
      }),
    ),
    McpToolAccess.writesOwnerWork("start or change workflow runs, or read hook paths", (input) =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        // A hook's path holds its secret, and posting to it starts a run.
        if (input.action === "hooks") {
          return { hooks: yield* workflows.hooks.pipe(Effect.mapError(refused)) };
        }
        if (input.action === "start") {
          const name = yield* required(input.workflow, "workflow");
          const idempotencyKey = yield* required(input.idempotencyKey, "idempotencyKey");
          const { runId } = yield* workflows
            .start(name, input.input === undefined ? {} : input.input, { idempotencyKey })
            .pipe(Effect.mapError(refused));
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
        if (input.action === "updateDiscussion") {
          const runId = yield* required(input.runId, "runId");
          const turn = yield* required(input.turn, "turn");
          const action = yield* required(input.change, "change");
          if (
            action._tag === "startAutopilot" ||
            action._tag === "resumeAutopilot" ||
            action._tag === "updateAutopilotRule"
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                "MCP tools may only read, pause, or stop discussion autopilot. Starting, resuming, or changing autopilot rules requires an authenticated user session.",
            });
          }
          yield* workflows.updateDiscussion({ runId, turn, action }).pipe(Effect.mapError(refused));
          if (action._tag === "delete") return {};
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
        if (input.action === "signal") {
          const value = yield* required(input.value, "value");
          const byRun = input.runId !== undefined || input.wait !== undefined;
          const byChannel = input.workflow !== undefined || input.channel !== undefined;
          if (byRun && byChannel) {
            return yield* invalid(
              "Address a signal with `runId` and `wait`, or with `workflow` and `channel`, not both.",
            );
          }
          const address =
            input.runId !== undefined && input.wait !== undefined
              ? { runId: input.runId, wait: input.wait }
              : input.workflow !== undefined && input.channel !== undefined
                ? { workflow: input.workflow, channel: input.channel }
                : undefined;
          if (address === undefined) {
            return yield* invalid(
              "Address a signal with `runId` and `wait`, or `workflow` and `channel`.",
            );
          }
          const random = yield* SecureRandom.SecureRandom;
          const id = input.signalId ?? (yield* random.uuidV4());
          // The server refuses a thread's call to this tool, so the caller is a client. An agent
          // answers through the CLI, a client it names after its thread.
          const answeredBy = (yield* McpInvocationContext.McpInvocationContext).client?.label;
          const delivery = yield* workflows
            .signal(address, value, { id, ...(answeredBy === undefined ? {} : { answeredBy }) })
            .pipe(Effect.mapError(refused));
          // Older CLIs read only `delivered` and `buffered`.
          return delivery === "already_delivered"
            ? { delivery: "delivered", alreadyDelivered: true }
            : { delivery };
        }
        if (input.action === "withdraw") {
          const runId = yield* required(input.runId, "runId");
          const wait = yield* required(input.wait, "wait");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const by =
            scope.thread !== undefined
              ? `thread ${scope.thread.threadId}`
              : (scope.client?.label ?? "a person");
          const withdrawal = yield* workflows
            .withdraw(runId, wait, { by, reason: input.reason })
            .pipe(Effect.mapError(refused));
          return { withdrawal, ...(yield* workflows.get(runId).pipe(Effect.mapError(refused))) };
        }
        if (input.action === "store_set" || input.action === "store_delete") {
          const key = yield* required(input.key, "key");
          const value =
            input.action === "store_set" ? yield* required(input.value, "value") : undefined;
          yield* (
            value === undefined ? workflows.storeDelete(key) : workflows.storeSet(key, value)
          ).pipe(Effect.mapError(refused));
          return { entries: yield* workflows.stored(key).pipe(Effect.mapError(refused)) };
        }
        const runId = yield* required(input.runId, "runId");
        yield* (
          input.action === "resume"
            ? workflows.resume(runId)
            : workflows.cancel(runId, input.reason)
        ).pipe(Effect.mapError(refused));
        return yield* workflows.get(runId).pipe(Effect.mapError(refused));
      }),
    ),
  ),
  t3_discussion_read: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      yield* workflowsOn;
      const workflows = yield* Workflows.Workflows;
      const detail = yield* workflows.get(input.runId).pipe(Effect.mapError(refused));
      return yield* readPublicDiscussion(detail, input);
    }),
  ),
  t3_discussion_implement: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        yield* workflowsOn;
        const caller = yield* readCaller();
        const workflows = yield* Workflows.Workflows;
        const random = yield* SecureRandom.SecureRandom;

        const { member, modelSelection } = input;
        if (
          input.threadId !== undefined &&
          (input.createNew === true ||
            member !== undefined ||
            modelSelection !== undefined ||
            input.workspace !== undefined)
        ) {
          return yield* invalid(
            "`threadId` continues a thread as-is. Omit `createNew`, `member`, `modelSelection` and `workspace`.",
          );
        }
        if (member !== undefined && modelSelection !== undefined) {
          return yield* invalid("Choose either `member` or `modelSelection`.");
        }

        const callerDiscussionRunId =
          caller.caller?.workflowRun?.discussion === true
            ? caller.caller.workflowRun.runId
            : undefined;
        if (
          callerDiscussionRunId !== undefined &&
          input.runId !== undefined &&
          input.runId !== callerDiscussionRunId
        ) {
          return yield* invalid(
            `This discussion member belongs to discussion \`${callerDiscussionRunId}\`, not \`${input.runId}\`. Omit \`runId\` or pass \`${callerDiscussionRunId}\`.`,
          );
        }
        const runId = input.runId ?? callerDiscussionRunId;
        if (runId === undefined) {
          return yield* invalid(
            "Pass `runId` when calling `t3_discussion_implement` from outside a discussion member thread.",
          );
        }

        const detail = yield* workflows.get(runId).pipe(Effect.mapError(refused));
        if (
          detail.run.workflow !== DISCUSSION_WORKFLOW ||
          detail.discussion === undefined ||
          detail.discussion.mode !== "chat"
        ) {
          return yield* invalid("Choose a chat discussion run.");
        }
        const discussion = detail.discussion;
        const steps = detail.steps;
        if (isDiscussionAutopilotActive(resolveDiscussionAutopilot(steps))) {
          return yield* invalid(
            "Discussion autopilot is currently active. Pause or stop autopilot before dispatching manual implementation work.",
          );
        }

        let turn = 0;
        for (const step of steps) {
          if (step.kind !== "wait" || step.status !== "completed" || step.result === null) {
            continue;
          }
          const match = /^message-(\d+)$/.exec(step.name);
          if (match) turn = Math.max(turn, Number(match[1]));
        }

        const roster = resolveDiscussionRoster(discussion.participants, steps);
        const resolvedModels = resolveDiscussionMemberModels(roster.participants, steps);
        let requestedMember: number | undefined;
        if (member !== undefined) {
          const target =
            typeof member === "string" ? member.replace(/^@/, "").trim().toLowerCase() : member;
          requestedMember = roster.activeMembers.find((index) =>
            typeof target === "number"
              ? index === target
              : roster.participants[index]!.name.toLowerCase() === target,
          );
          if (requestedMember === undefined) {
            const options = roster.activeMembers
              .map((index) => `${index}=${JSON.stringify(roster.participants[index]!.name)}`)
              .join(", ");
            return yield* invalid(
              `Choose an active discussion member. Active members: ${options || "none"}.`,
            );
          }
        }
        const stageReviews = resolveDiscussionStageReviews(steps);
        const allLinks = resolveDiscussionImplementations(steps);
        const uniqueLinks = resolveDiscussionImplementationThreads(steps);
        const worktreeThreadIds = new Set(
          allLinks.filter((item) => item.workspace === "worktree").map((item) => item.threadId),
        );

        const isCleanedUpWorktree = (
          shell: OrchestrationV2ThreadShell,
          link: DiscussionImplementationLink | undefined,
        ) =>
          (shell.worktreePath === null || shell.worktreePath.trim() === "") &&
          (worktreeThreadIds.has(shell.id) ||
            link?.workspace === "worktree" ||
            (link?.workspace === undefined && Boolean(shell.branch?.trim())));

        let continueTarget: {
          readonly threadId: OrchestrationV2ThreadShell["id"];
          readonly shell: OrchestrationV2ThreadShell;
          readonly link: DiscussionImplementationLink | undefined;
        } | null = null;

        if (input.threadId !== undefined) {
          const shell = yield* caller.threads
            .getThreadShell(input.threadId)
            .pipe(Effect.mapError(unavailable));
          if (shell === null || shell.deletedAt !== null) {
            return yield* threadNotFound(
              caller.threads,
              caller.scope,
              input.threadId,
              "The implementation thread was not found.",
            );
          }
          yield* assertNotInternalDiscussionThread(caller.scope, shell);
          yield* assertSendableThread(shell, caller.scope.thread?.threadId);
          yield* assertTargetWithinLimits(caller.limits, shell, caller.scope.client);
          yield* assertSameLink(caller, shell);
          continueTarget = {
            threadId: input.threadId,
            shell,
            link: uniqueLinks.findLast((item) => item.threadId === input.threadId),
          };
        } else if (!input.createNew) {
          for (let index = uniqueLinks.length - 1; index >= 0; index -= 1) {
            const link = uniqueLinks[index]!;
            const shell = yield* caller.threads
              .getThreadShell(link.threadId)
              .pipe(Effect.mapError(unavailable));
            if (
              shell === null ||
              shell.deletedAt !== null ||
              shell.archivedAt !== null ||
              shell.workflowRun?.discussion === true ||
              isProviderNativeSubagentThread(shell) ||
              isCleanedUpWorktree(shell, link)
            ) {
              continue;
            }
            yield* assertTargetWithinLimits(caller.limits, shell, caller.scope.client);
            yield* assertSameLink(caller, shell);
            const existing = shell.modelSelection;
            const workspace = shell.worktreePath === null ? "root" : "worktree";
            const requested =
              requestedMember === undefined
                ? modelSelection
                : resolvedModels.selections[requestedMember];
            const matches =
              requestedMember !== undefined && link.member !== undefined
                ? link.member === requestedMember
                : requested === undefined ||
                  (existing.instanceId === requested.instanceId &&
                    existing.model === requested.model);
            if (!matches || (input.workspace !== undefined && input.workspace !== workspace)) {
              const owner = link.member === undefined ? "" : `member ${link.member} on `;
              return yield* invalid(
                `Linked implementation thread ${link.threadId} uses ${owner}${existing.instanceId}/${existing.model} in workspace ${workspace}. Pass \`createNew: true\` for the requested target. To continue as-is, omit \`member\`, \`modelSelection\` and \`workspace\` or specify only \`threadId\`.`,
              );
            }
            continueTarget = { threadId: link.threadId, shell, link };
            break;
          }
        }

        if (modelSelection !== undefined) {
          const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
          const held = continueTarget?.shell.modelSelection ?? caller.caller?.modelSelection;
          yield* refuseAgentModePick({
            callerRuntimeMode: caller.limits.runtimeMode,
            picked: modelSelection.options,
            descriptors: providerOptionDescriptors(
              providers.find((provider) => provider.instanceId === modelSelection.instanceId),
            ),
            held: held?.instanceId === modelSelection.instanceId ? held.options : undefined,
          });
        }

        const wantStageReview = input.stageReview === true;
        const awaitingReview =
          continueTarget === null
            ? undefined
            : stageReviews.findLast(
                (review) =>
                  review.status === "awaiting_confirmation" &&
                  review.threadId === continueTarget.threadId,
              );
        const resolveStageReviewId = awaitingReview?.reviewId;
        const aiReviewDefaults = resolveEffectiveDiscussionAiStageReviewDefaults(
          steps,
          discussion.chat,
        );
        const previousReview =
          (continueTarget !== null
            ? stageReviews.findLast((item) => item.threadId === continueTarget.threadId)
            : undefined) ?? stageReviews.at(-1);
        const inheritedFollowUps: DiscussionStageReviewFollowUps =
          (aiReviewDefaults.enabled ? aiReviewDefaults.followUps : undefined) ??
          previousReview?.followUps ??
          DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS;
        const resolvedFollowUps = input.followUps ?? inheritedFollowUps;
        const inheritedAutoSummarize =
          (aiReviewDefaults.enabled ? aiReviewDefaults.autoSummarize : undefined) ??
          previousReview?.autoSummarize;
        const resolvedAutoSummarize = input.autoSummarize ?? inheritedAutoSummarize;
        const stageReview = wantStageReview
          ? {
              ...(input.stage === undefined ? {} : { stage: input.stage }),
              ...(input.focus === undefined ? {} : { focus: input.focus }),
              followUps: resolvedFollowUps,
              ...(resolvedAutoSummarize === undefined
                ? {}
                : { autoSummarize: resolvedAutoSummarize }),
              maxAutoRevisions: 0 as const,
            }
          : undefined;

        const idempotencyKey =
          input.clientRequestId !== undefined
            ? `mcp:${caller.scope.requestNamespace}:${input.clientRequestId}`
            : `mcp:${yield* random.uuidV4()}`;
        const discussionTitle =
          detail.run.title.trim() ||
          discussion.question.trim().split(/\r?\n/, 1)[0]?.slice(0, 80) ||
          "Discussion";

        let launchInput: WorkflowStartDiscussionImplementationInput;
        let targetTitle: string | undefined;

        if (continueTarget !== null) {
          targetTitle = continueTarget.shell.title.trim() || continueTarget.link?.label;
          launchInput = {
            idempotencyKey,
            runId,
            turn,
            titleSeed:
              continueTarget.shell.title.trim() ||
              continueTarget.link?.label?.trim() ||
              discussionTitle,
            text: input.prompt,
            modelSelection: continueTarget.shell.modelSelection,
            runtimeMode: continueTarget.shell.runtimeMode,
            workspace: continueTarget.shell.worktreePath === null ? "root" : "worktree",
            baseRef: discussion.baseRef,
            ...(continueTarget.link?.label === undefined
              ? {}
              : { label: continueTarget.link.label }),
            ...(continueTarget.link?.member === undefined
              ? {}
              : { member: continueTarget.link.member }),
            inheritMemberMemory: false,
            useSwarm: false,
            continueThreadId: continueTarget.threadId,
            ...(stageReview === undefined ? {} : { stageReview }),
            ...(resolveStageReviewId === undefined ? {} : { resolveStageReviewId }),
          };
        } else {
          yield* resolveInteractionMode(caller.limits.interactionMode, "default");
          const preferredRuntimeMode = discussion.runtimeMode ?? caller.limits.runtimeMode;
          const cappedRuntimeMode = isRuntimeModeAbove(
            preferredRuntimeMode,
            caller.limits.runtimeMode,
          )
            ? caller.limits.runtimeMode
            : preferredRuntimeMode;
          const runtimeMode = yield* resolveRuntimeMode(
            caller.limits.runtimeMode,
            cappedRuntimeMode,
          );

          let chosenMember = requestedMember;
          if (
            modelSelection === undefined &&
            chosenMember === undefined &&
            caller.caller !== undefined &&
            callerDiscussionRunId === runId
          ) {
            for (let index = steps.length - 1; index >= 0; index -= 1) {
              const step = steps[index]!;
              if (step.threadId !== caller.caller.id) continue;
              const match = /^reply-\d+-\d+-(\d+)$/.exec(step.name);
              if (!match) continue;
              const candidate = Number(match[1]);
              if (Number.isSafeInteger(candidate) && roster.activeMembers.includes(candidate)) {
                chosenMember = candidate;
                break;
              }
            }
          }
          if (modelSelection === undefined) chosenMember ??= roster.activeMembers[0];

          const launchSelection =
            modelSelection ??
            (chosenMember !== undefined ? resolvedModels.selections[chosenMember] : undefined) ??
            caller.caller?.modelSelection;
          if (launchSelection === undefined) {
            return yield* invalid(
              "This discussion has no active member model available to start an implementation thread.",
            );
          }

          const label =
            chosenMember !== undefined ? roster.participants[chosenMember]?.name : undefined;
          const workspace = input.workspace ?? "worktree";
          const discussionRecord = discussionContextRecord(
            { environmentId: caller.scope.environmentId, runId },
            discussionTitle,
          );
          const records = discussionImplementationReferences(
            discussionRecord,
            discussionHandoffReferences(discussion),
          );
          const tokens = missingDiscussionReferenceTokens(input.prompt, records);
          const text = tokens ? `${input.prompt}\n\n${tokens}` : input.prompt;
          targetTitle = discussionTitle;

          launchInput = {
            idempotencyKey,
            runId,
            turn,
            titleSeed: discussionTitle,
            text,
            context: { version: 1, records },
            modelSelection: launchSelection,
            runtimeMode,
            workspace,
            ...(discussion.handoff !== undefined ? { baseRef: discussion.baseRef } : {}),
            ...(label === undefined ? {} : { label }),
            ...(chosenMember === undefined ? {} : { member: chosenMember }),
            inheritMemberMemory: false,
            useSwarm: false,
            ...(stageReview === undefined ? {} : { stageReview }),
          };
        }

        const refusedLimit = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
        const launched = yield* workflows.startDiscussionImplementation(launchInput).pipe(
          Effect.provideService(DispatchModeLimit, { ...caller.limits, refused: refusedLimit }),
          Effect.mapError(refused),
          Effect.catch((error) =>
            Effect.flatMap(Ref.get(refusedLimit), (refusal) =>
              Effect.fail(
                refusal === undefined
                  ? error
                  : new OrchestratorMcpFailure({
                      code:
                        refusal.mode === "runtime"
                          ? "runtime_mode_escalation_denied"
                          : "interaction_mode_escalation_denied",
                      message: `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this caller's. Its user changed it while this call ran.`,
                    }),
              ),
            ),
          ),
        );

        return {
          runId,
          turn,
          mode: continueTarget !== null ? ("continued" as const) : ("created" as const),
          threadId: launched.threadId,
          link: McpInvocationContext.threadLinkFor(caller.scope, launched.threadId, targetTitle),
          implementationRunId: launched.implementationRunId ?? null,
          stageReviewArmed: launched.stageReviewId !== undefined,
          stageReviewId: launched.stageReviewId ?? null,
          resolvedStageReviewId:
            launched.linkError === undefined ? (resolveStageReviewId ?? null) : null,
          ...(launched.linkError === undefined ? {} : { linkError: launched.linkError }),
        };
      }),
    {
      linkedCallers: {
        refused: "dispatch discussion implementation work on this environment",
      },
    },
  ),
  t3_discussion_autopilot_pause: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        yield* workflowsOn;
        const workflows = yield* Workflows.Workflows;
        const mode = input.mode ?? "pause";
        yield* workflows
          .updateDiscussion({
            runId: input.runId,
            turn: 0,
            action:
              mode === "stop"
                ? {
                    _tag: "stopAutopilot",
                    ...(input.reason === undefined ? {} : { reason: input.reason }),
                  }
                : {
                    _tag: "pauseAutopilot",
                    ...(input.reason === undefined ? {} : { reason: input.reason }),
                  },
          })
          .pipe(Effect.mapError(refused));
        const detail = yield* workflows.get(input.runId).pipe(Effect.mapError(refused));
        return {
          runId: input.runId,
          action: mode,
          autopilot: summarizePublicAutopilot(detail) ?? null,
        };
      }),
    {
      linkedCallers: {
        refused: "pause or stop discussion autopilot on this environment",
      },
    },
  ),
});
