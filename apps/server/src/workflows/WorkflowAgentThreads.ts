// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DISCUSSION_WORKFLOW } from "@t3tools/contracts/workflow";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  finalAssistantTextForRun,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { toSafeThreadAttachmentSegment } from "../attachmentStore.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  DiscussionFork,
  OrchestratorCommandRejectedError,
} from "../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  cleanupDiscussionReviewRefs,
  discussionMemberBranchName,
} from "./discussionImplementation.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";
import {
  agentMessageId,
  discussionTranscript,
  isProjectPath,
  launchOnContinue,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import { type IssueAddress, linkedPullRequestReferences, WorkflowForge } from "./WorkflowForge.ts";
import { withoutRoutineSpans } from "@t3tools/shared/observability";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
const ISSUE_LINK_TIMEOUT = Duration.seconds(30);

// A message refused before it was stored says why (such as its length), so the script can fix it.
const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isLaunchError = Schema.is(ThreadLaunch.ThreadLaunchError);
const refusalOf = (cause: unknown): string | undefined =>
  isRejected(cause)
    ? typeof cause.cause === "string"
      ? cause.cause
      : undefined
    : isLaunchError(cause)
      ? refusalOf(cause.cause)
      : undefined;

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${refusalOf(cause) ?? (cause instanceof Error ? cause.message : String(cause))}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  const files = yield* Effect.context<
    FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
  >();
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const setup = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const linked = yield* WorkflowAgentLinks.make;
  const forge = yield* WorkflowForge;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const checkpoints = yield* Effect.serviceOption(CheckpointStore.CheckpointStore);
  const scope = yield* Effect.scope;
  // The step records its turn only once `start` returns, so a slow or down tracker must not
  // hold that up or cost the step its agent.
  const showIssue = (issue: IssueAddress | undefined, threadId: string) =>
    issue === undefined
      ? Effect.void
      : forge.issues.read(issue).pipe(
          Effect.flatMap((detail) =>
            threadIssues.link({
              threadId: ThreadId.make(threadId),
              ref: {
                projectId: detail.projectId,
                tracker: detail.tracker,
                host: detail.host,
                scope: detail.scope,
                key: detail.key,
              },
              url: detail.url,
              displayKey: detail.displayKey,
              title: detail.title,
              source: "agent",
            }),
          ),
          Effect.timeout(ISSUE_LINK_TIMEOUT),
          Effect.catch((error) =>
            Effect.logWarning("Could not link a workflow agent's thread to its issue", {
              threadId,
              cause: error,
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.logWarning("Stopped linking a workflow agent's thread to its issue", {
              threadId,
            }),
          ),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
  // What the agent opened or linked while it worked is part of what its step touched.
  const noteLinked = (threadId: ThreadId, sinceMillis: number | undefined) =>
    threads.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : Effect.forEach(linkedPullRequestReferences(shell, sinceMillis), noteReference, {
              discard: true,
            }),
      ),
      Effect.ignore,
    );
  const here = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  /** The linked environment a step names, or nothing when it names this one. */
  const elsewhere = (environment: string | undefined) =>
    environment === here ? undefined : environment;

  const projectDefaults = Effect.fn("WorkflowAgentThreads.projectDefaults")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project)) {
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} was not found.` });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings")),
    );
    return resolveProjectSettings(current, projectId, project.value).settings;
  });

  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  const agents = WorkflowAgents.of({
    findStartedTurn: Effect.fn("WorkflowAgentThreads.findStartedTurn")(function* (input) {
      const id = agentMessageId(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined) return undefined;
      const targetThreadId = ThreadId.make(input.thread ?? id);
      const shell = yield* threads
        .getThreadShell(targetThreadId)
        .pipe(
          Effect.provideService(SqlClient.SafeIntegers, false),
          Effect.mapError(failed("Could not inspect existing workflow turn")),
        );
      if (shell === null || shell.deletedAt !== null) return undefined;
      const records = yield* threads
        .getThreadRecords(targetThreadId, ["runs"])
        .pipe(
          Effect.provideService(SqlClient.SafeIntegers, false),
          Effect.mapError(failed("Could not inspect existing workflow runs")),
        );
      const existing = records.runs.find((run) => run.userMessageId === MessageId.make(id));
      if (existing === undefined) return undefined;
      if (existing.status === "preparing" && existing.workspacePreparation !== undefined) {
        yield* launches
          .prepareRun({
            commandId: CommandId.make(`${id}:prepare:${yield* randomUuidV4}`),
            threadId: targetThreadId,
            runId: existing.id,
          })
          .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
      }
      return { threadId: targetThreadId, turnId: existing.id };
    }),
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      const id = agentMessageId(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined && input.launch?.discussion) {
        return yield* new WorkflowAgentError({
          reason: "Discussion threads require a local project.",
        });
      }
      if (environment !== undefined) return yield* linked.start(input, environment, id, here);
      const commandId = CommandId.make(id);
      const messageId = MessageId.make(id);
      const outputSchema =
        input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema };

      if (input.thread !== undefined) {
        if (input.launch !== undefined) return yield* launchOnContinue;
        const threadId = ThreadId.make(input.thread);
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the thread to continue")));
        if (shell === null || shell.deletedAt !== null) {
          return yield* new WorkflowAgentError({
            reason: `Thread ${input.thread} no longer exists, so it cannot be continued.`,
          });
        }
        if (shell.workflowRun?.discussion && input.outputSchema !== undefined) {
          return yield* new WorkflowAgentError({
            reason: "Discussion threads cannot submit structured output.",
          });
        }
        const discussion = input.origin.workflow === DISCUSSION_WORKFLOW;
        if (
          discussion &&
          (!shell.workflowRun?.discussion || shell.workflowRun.runId !== input.origin.runId)
        ) {
          return yield* new WorkflowAgentError({
            reason: "Cannot continue another discussion's thread.",
          });
        }
        if (discussion && (shell.toolOverrides?.t3Tools === true) !== (input.t3Tools === true)) {
          const { t3Tools: _prev, ...restOverrides } = shell.toolOverrides ?? {};
          yield* threads
            .dispatch({
              type: "thread.tool-overrides.set",
              commandId: CommandId.make(`${id}:t3-tools`),
              threadId,
              toolOverrides:
                input.t3Tools === true ? { ...restOverrides, t3Tools: true } : restOverrides,
            })
            .pipe(Effect.mapError(failed("Could not update the discussion thread's tools")));
        }
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: input.prompt,
            ...(input.materials ?? { attachments: [] }),
            mode: "queue",
            ...(discussion && input.model
              ? {
                  modelSelection: {
                    instanceId: ProviderInstanceId.make(input.model.instanceId),
                    model: input.model.model,
                    ...(input.model.options ? { options: input.model.options } : {}),
                  },
                  freshContext: input.freshContext === true,
                }
              : {}),
            ...(discussion && input.runtimeMode !== undefined
              ? { runtimeMode: input.runtimeMode }
              : {}),
            ...outputSchema,
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the thread")));
        yield* showIssue(input.issue, threadId);
        return { threadId, turnId: sent.run.id };
      }

      if (input.project === undefined) {
        return yield* new WorkflowAgentError({
          reason: "An agent step needs a `project` to start in, or a `thread` to continue.",
        });
      }
      const projectId = yield* projectIdOf(input.project);
      const defaults = yield* projectDefaults(projectId);
      const modelSelection: ModelSelection | undefined =
        input.model === undefined
          ? (resolveNewThreadModelSelection({
              defaultSelection: defaults.defaultModelSelection,
              fallbackSelection: defaults.fallbackModelSelection,
              providers: yield* providers.getProviders,
              settings: defaults,
              projectId,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            }).selection ?? undefined)
          : {
              instanceId: ProviderInstanceId.make(input.model.instanceId),
              model: input.model.model,
              ...(input.model.options === undefined ? {} : { options: input.model.options }),
            };
      if (modelSelection === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Project ${input.project} has no default model. Give the agent step a \`model\`.`,
        });
      }
      const workspace = input.launch?.workspace;
      // A generated branch name would also send the question to the project's writing model.
      const workspaceStrategy =
        input.launch?.discussion && workspace?.type === "worktree" && !workspace.branch
          ? { ...workspace, branch: discussionMemberBranchName(id) }
          : (workspace ?? ({ type: "root" } as const));
      const threadId = ThreadId.make(id);
      const launch = {
        commandId,
        threadId,
        projectId,
        title: input.title,
        titleRenamed: true,
        modelSelection,
        runtimeMode: input.launch?.runtimeMode ?? defaults.defaultRuntimeMode,
        interactionMode: input.launch?.interactionMode ?? "default",
        workspaceStrategy,
        createdBy: "system",
        creationSource: "server",
        ...(input.launch?.discussion && input.t3Tools === true
          ? { toolOverrides: { t3Tools: true } }
          : {}),
        workflowRun: {
          environmentId: here,
          ...input.origin,
          ...(input.launch?.discussion ? { discussion: true } : {}),
        },
      } satisfies ThreadLaunch.ThreadLaunchInput;
      let text = input.prompt;
      let materials = input.materials;
      const { forkFrom, forkFallback } = input.launch ?? {};
      if (
        forkFrom &&
        forkFallback &&
        input.launch?.discussion &&
        input.origin.workflow === DISCUSSION_WORKFLOW &&
        workspaceStrategy.type === "worktree"
      ) {
        const forked = yield* Effect.result(
          threads
            .dispatch({
              type: "thread.fork",
              commandId: CommandId.make(`${id}:fork`),
              sourceThreadId: ThreadId.make(forkFrom.threadId),
              sourcePoint: forkFrom.turnId
                ? { type: "run", runId: RunId.make(forkFrom.turnId) }
                : { type: "latest_stable" },
              targetThreadId: threadId,
              title: input.title,
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(
              Effect.provideService(DiscussionFork, {
                projectId,
                modelSelection,
                runtimeMode: launch.runtimeMode,
                workflowRun: launch.workflowRun,
              }),
            ),
        );
        if (forked._tag === "Success") {
          // Fork dispatch consumes the context on the first send, even with defer_start.
          // Prepare the empty fork first so no provider can start in the source checkout.
          yield* launches
            .launch({
              ...launch,
              commandId: CommandId.make(`${id}:workspace-claim`),
              reuseExistingThread: true,
            })
            .pipe(Effect.mapError(failed("Could not prepare the discussion branch")));
          yield* setup.awaitWorkspaceRelease(threadId);
          const shell = yield* threads
            .getThreadShell(threadId)
            .pipe(Effect.mapError(failed("Could not read the discussion branch")));
          if (
            !shell?.worktreePath ||
            (yield* setup.workspaceFailure(threadId)) !== null ||
            !shell.workflowRun?.discussion ||
            shell.workflowRun.runId !== input.origin.runId ||
            shell.workflowRun.step !== input.origin.step
          ) {
            return yield* new WorkflowAgentError({ reason: "The discussion branch is not ready." });
          }
          if ((shell.toolOverrides?.t3Tools === true) !== (input.t3Tools === true)) {
            const { t3Tools: _prev, ...restOverrides } = shell.toolOverrides ?? {};
            yield* threads
              .dispatch({
                type: "thread.tool-overrides.set",
                commandId: CommandId.make(`${id}:fork-t3-tools`),
                threadId,
                toolOverrides:
                  input.t3Tools === true ? { ...restOverrides, t3Tools: true } : restOverrides,
              })
              .pipe(Effect.mapError(failed("Could not update the discussion branch's tools")));
          }
          const sent = yield* threads
            .sendToThread({
              projectId,
              commandId,
              threadId,
              messageId,
              text,
              ...(materials ?? { attachments: [] }),
              modelSelection,
              runtimeMode: launch.runtimeMode,
              mode: "queue",
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(Effect.mapError(failed("Could not send to the discussion branch")));
          return { threadId, turnId: sent.run.id };
        }
        yield* Effect.logDebug("Starting a discussion branch with its transcript", {
          threadId,
          errorTag: forked.failure._tag,
        });
        const fallback = yield* discussionTranscript(forkFallback);
        text = fallback.brief;
        materials = fallback.materials;
      }
      const launched = yield* launches
        .launch({
          ...launch,
          initialMessage: {
            messageId,
            text,
            ...(materials ?? { attachments: [] }),
            ...outputSchema,
          },
        })
        .pipe(Effect.mapError(failed("Could not start the thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${launched.threadId} started without a turn for its first message.`,
        });
      }
      yield* showIssue(input.issue, launched.threadId);
      return {
        threadId: launched.threadId,
        turnId: run.id,
        ...(forkFrom ? { usedForkFallback: true } : {}),
      };
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      const environment = elsewhere(turn.environment);
      if (environment !== undefined) return yield* linked.result(turn, environment, options);
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      }
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let quietSince = -1;
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            runId: turn.turnId as RunId,
            timeoutMs: Duration.toMillis(WAIT_SLICE),
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        let run = waited.run;
        if (waited.timedOut || run === null) continue;
        // The agent may have ended its turn to wait for something that will wake it.
        const quiet = options?.quiet;
        const owes = (candidate: NonNullable<typeof waited.run>) =>
          candidate.status === "completed" &&
          candidate.outputSchema !== undefined &&
          candidate.output === undefined;
        while (owes(run)) {
          if (quiet === undefined) break;
          const owed: ThreadManagement.ThreadManagementWaitResult = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: run.id,
              untilOutput: true,
              timeoutMs: Duration.toMillis(quiet),
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn's result")));
          if (owed.run === null) break;
          run = owed.run;
          if (!owed.timedOut) continue;
          // Quiet is counted from the thread's last turn, so one under way is waited out first.
          const latest = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              timeoutMs: Duration.toMillis(WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the thread")));
          if (latest.run === null || latest.run.id === run.id) break;
          if (!latest.timedOut && latest.run.ordinal <= quietSince) break;
          quietSince = latest.timedOut ? quietSince : latest.run.ordinal;
        }
        yield* noteLinked(threadId, turn.startedAt);
        if (run.status !== "completed") {
          // Interrupted or cancelled is someone stopping it; the rest is the turn dying.
          const ending = run.status === "failed" ? ("failed" as const) : ("stopped" as const);
          const records = yield* threads
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemRunId: run.id,
              turnItemTypes: ["error"],
            })
            .pipe(Effect.mapError(failed("Could not read the turn's failure")), Effect.result);
          if (Result.isFailure(records)) {
            // A stopped turn only needs the detail for display. A failed turn needs it to decide
            // whether to start another turn.
            if (ending === "stopped") return { ending, detail: run.status, reply: "" };
            return { ending: "unreadable" as const, detail: records.failure.reason, reply: "" };
          }
          const items = records.success.turnItems;
          const failure = items.findLast((item) => item.type === "error")?.failure;
          const limited = latestRootProviderFailure(run, items)?.class === "usage_limit";
          return {
            ending,
            ...(failure ? { failureClass: failure.class } : {}),
            detail: failure ? `${run.status}: ${failure.message}` : run.status,
            reply: "",
            ...(limited ? { usageLimited: true } : {}),
          };
        }
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
            turnItemRunId: run.id,
            turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
            providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
          })
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply: shell.workflowRun?.discussion
            ? (finalAssistantTextForRun(records, run) ?? "")
            : subagentResultForRun(records, run).text,
          ...(run.output === undefined ? {} : { output: run.output.value }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target, options) {
      const environment = elsewhere(target.environment);
      if (environment !== undefined)
        return yield* linked.interrupt(target.threadId, environment, target.turnId, options);
      const thread = target.threadId;
      const threadId = ThreadId.make(thread);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${target.turnId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(target.turnId === undefined
            ? {}
            : { runId: target.turnId as RunId, followRestart: true }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
  // Thread launches and sends are user work, not engine bookkeeping, so they are never sampled.
  return WorkflowAgents.of({
    deleteDiscussion: Effect.fn("WorkflowAgentThreads.deleteDiscussion")(
      function* (runId, idempotencyKey) {
        // A retry replaces the step's pointer, but every fork retains its original owner.
        // Linked launches cannot create discussion threads. A peer can use the same run id.
        const owned = yield* sql<{ thread_id: string; project_id: string | null }>`
        SELECT thread_id, json_extract(payload_json, '$.projectId') AS project_id
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL AND json_extract(payload_json, '$.lineage.workflowStep') = 1
          AND json_extract(payload_json, '$.workflowRun.workflow') = ${DISCUSSION_WORKFLOW}
          AND json_extract(payload_json, '$.workflowRun.runId') = ${runId}
          AND json_extract(payload_json, '$.workflowRun.environmentId') = ${here}
      `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError(failed("Could not find discussion threads")),
        );
        const projectFromRun = yield* sql<{ project: string | null }>`
          SELECT json_extract(input_json, '$.project') AS project
          FROM workflow_runs
          WHERE run_id = ${runId} AND workflow = ${DISCUSSION_WORKFLOW}
          LIMIT 1
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.map((rows) => rows[0]?.project ?? null),
          Effect.orElseSucceed(() => null),
        );
        const projectRef =
          projectFromRun ?? owned.find((row) => row.project_id)?.project_id ?? null;
        for (const { thread_id } of owned) {
          const threadId = ThreadId.make(thread_id);
          yield* threads
            .dispatch({
              type: "thread.delete",
              commandId: CommandId.make(`${threadId}:discussion-delete`),
              threadId,
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.gen(function* () {
                  const shell = yield* threads
                    .getThreadShell(threadId)
                    .pipe(Effect.mapError(failed("Could not check discussion thread")));
                  if (shell?.deletedAt === null)
                    return yield* failed("Could not delete discussion thread")(cause);
                }),
              ),
            );
        }
        const prefixes = [idempotencyKey, runId].map(
          (key) => `${toSafeThreadAttachmentSegment(agentMessageId(key))}-`,
        );
        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { attachmentsDir } = yield* ServerConfig.ServerConfig;
          const files = yield* fs.readDirectory(attachmentsDir).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.succeed([]),
            ),
          );
          for (const relativePath of files) {
            if (!prefixes.some((prefix) => relativePath.startsWith(prefix))) continue;
            const path = resolveAttachmentRelativePath({ attachmentsDir, relativePath });
            if (path) yield* fs.remove(path, { force: true });
          }
        }).pipe(
          Effect.provideContext(files),
          Effect.mapError(failed("Could not remove discussion files")),
        );
        if (projectRef !== null) {
          const workspaceRoot = isProjectPath(projectRef)
            ? projectRef
            : yield* projects.getById(ProjectId.make(projectRef)).pipe(
                Effect.provideService(SqlClient.SafeIntegers, false),
                Effect.map((found) => (Option.isSome(found) ? found.value.workspaceRoot : null)),
                Effect.orElseSucceed(() => null),
              );
          if (workspaceRoot !== null) {
            yield* cleanupDiscussionReviewRefs(workspaceRoot, runId).pipe(
              Option.isSome(git)
                ? Effect.provideService(GitVcsDriver.GitVcsDriver, git.value)
                : (self) => self,
              Option.isSome(checkpoints)
                ? Effect.provideService(CheckpointStore.CheckpointStore, checkpoints.value)
                : (self) => self,
              Effect.ignore,
            );
          }
        }
      },
    ),
    retainMaterials: Effect.fn("WorkflowAgentThreads.retainMaterials")(
      function* (runId, materials) {
        const { attachments, context } = materials;
        if (!attachments.every(AttachmentClaims.attachmentIsPendingUpload))
          return yield* new WorkflowAgentError({
            reason: "Choose fresh uploads from this discussion.",
          });
        // The meeting owns the files, including for listeners who may first speak after uploads expire.
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: agentMessageId(runId),
          attachments,
        }).pipe(
          Effect.provideContext(files),
          Effect.mapError(failed("Could not save discussion files")),
        );
        const retained = {
          attachments: claimed.attachments,
          ...(context
            ? {
                context:
                  remapComposerContextAttachments(context, attachments, claimed.attachments) ??
                  context,
              }
            : {}),
        };
        return {
          materials: retained,
          release: AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths).pipe(
            Effect.provideContext(files),
          ),
        };
      },
    ),
    findStartedTurn: Effect.fnUntraced(function* (input) {
      return yield* withoutRoutineSpans(agents.findStartedTurn!(input));
    }),
    start: Effect.fnUntraced(function* (input) {
      return yield* withoutRoutineSpans(agents.start(input));
    }),
    result: Effect.fnUntraced(function* (turn, options) {
      return yield* withoutRoutineSpans(agents.result(turn, options));
    }),
    interrupt: Effect.fnUntraced(function* (target, options) {
      return yield* withoutRoutineSpans(agents.interrupt(target, options));
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make).pipe(Layer.provide(DocumentText.layer));
