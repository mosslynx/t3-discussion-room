import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  AuthSessionId,
  CheckpointScopeId,
  CommandId,
  ContextHandoffId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2ContextHandoff,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Adapter from "@t3tools/provider-opencode/server/v2/adapter";
import * as OpenCode2Client from "@t3tools/provider-opencode/server/v2/OpenCode2Client";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import { PersistenceSqlError } from "../persistence/Errors.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as CommandPolicy from "./CommandPolicy.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import { restartContinuationRun } from "./RestartContinuation.ts";
import { STAGE_REVISION_RUN_AUTH_PREFIX } from "./StageRevisionAuthorization.ts";
import * as ProviderSwitchService from "./ProviderSwitchService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadForkService from "./ThreadForkService.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import { runOutcome } from "./RestartBackgroundNote.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("codex");
const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("ThreadManagementService test does not execute provider turns"),
});

const revisionSessionId = AuthSessionId.make("session-auto-revision-test");
const revisionSessions = (revokeOnRunningRead?: number) =>
  Layer.effect(
    AuthSessions.AuthSessionRepository,
    Effect.gen(function* () {
      const sessions = yield* AuthSessions.make;
      const sql = yield* SqlClient.SqlClient;
      yield* sessions.create({
        sessionId: revisionSessionId,
        subject: "tester",
        scopes: [AuthOrchestrationOperateScope],
        method: "browser-session-cookie",
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
        issuedAt: yield* DateTime.now,
        expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
      });
      if (revokeOnRunningRead === undefined) return sessions;
      let reads = 0;
      return AuthSessions.AuthSessionRepository.of({
        ...sessions,
        getById: (input) =>
          Effect.gen(function* () {
            const running =
              yield* sql`SELECT run_id FROM orchestration_v2_projection_runs WHERE status = 'running'`.pipe(
                Effect.orDie,
              );
            if (running.length > 0) {
              expect(Option.isSome(yield* Effect.serviceOption(sql.transactionService))).toBe(true);
              if (++reads === revokeOnRunningRead) {
                yield* sessions.revoke({
                  sessionId: input.sessionId,
                  revokedAt: yield* DateTime.now,
                });
              }
            }
            return yield* sessions.getById(input);
          }),
      });
    }).pipe(Effect.orDie),
  ).pipe(Layer.provide(SqlitePersistence.layerMemory), Layer.orDie);

const makeLayer = (options?: {
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly wrapProjectionStore?: ProviderReplayHarness.ProviderReplayLayerOptions["wrapProjectionStore"];
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]>;
  readonly worktreeRestore?: Layer.Layer<ThreadWorktreeRestore>;
  readonly worktreeSetup?: ProviderReplayHarness.ProviderReplayLayerOptions["worktreeSetup"];
  readonly runtimePolicyOverride?: RuntimePolicy.RuntimePolicyV2Override;
  readonly agentScope?: Layer.Layer<never>;
  readonly authSessions?: Layer.Layer<AuthSessions.AuthSessionRepository>;
  readonly runEffectWorker?: boolean;
}) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest(options?.settings);
  const layerCoreBase = ProviderReplayHarness.layerWithRegistry(
    {
      name: "thread-management-test",
      ...(options?.runtimePolicyOverride === undefined
        ? {}
        : { runtimePolicyOverride: options.runtimePolicyOverride }),
    },
    ProviderAdapterRegistry.layerFromAdapters(
      options?.adapters ?? [makeStubAdapter(codexInstanceId)],
    ),
    {
      databaseLayer: layerDb,
      runEffectWorker: options?.runEffectWorker ?? false,
      ...(options?.settings === undefined ? {} : { settings: options.settings }),
      ...(options?.worktreeSetup === undefined ? {} : { worktreeSetup: options.worktreeSetup }),
      ...(options?.wrapProjectionStore === undefined
        ? {}
        : { wrapProjectionStore: options.wrapProjectionStore }),
    },
  );
  const layerCore = layerCoreBase.pipe(
    Layer.provideMerge(options?.authSessions ?? revisionSessions()),
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerProjects = ProjectStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(
      options?.worktreeRestore === undefined
        ? Layer.mergeAll(layerCore, layerReceipts, layerSettings)
        : Layer.mergeAll(
            layerCore,
            layerReceipts,
            layerSettings,
            LegacyV1ThreadImporter.layer.pipe(Layer.provide(Layer.mergeAll(layerCore, layerDb))),
            options.worktreeRestore,
          ),
    ),
  );
  const base = Layer.mergeAll(
    layerDb,
    layerCore,
    layerReceipts,
    layerProjects,
    layerSettings,
    layerMgmt,
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
  return options?.agentScope === undefined ? base : base.pipe(Layer.provide(options.agentScope));
};

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    reviewPullRequest: {
      host: "github.com",
      repository: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    },
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      text: "Forged",
      attachments: [],
    },
    workflowRun: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      runId: "run-1",
      workflow: "fix",
      step: "write",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("reviewPullRequest");
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("initialMessage");
  expect(stamped).not.toHaveProperty("workflowRun");
});

it.effect(
  "refuses continuation dispatch on a project-disabled instance but allows replaying an accepted command",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const layer = makeLayer({
      adapters: [makeStubAdapter(instanceId)],
      settings: {
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:chokepoint:create"),
        threadId,
        projectId,
        title: "Chokepoint",
        modelSelection: { instanceId, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:chokepoint:disabled"),
          threadId,
          messageId: MessageId.make("message:chokepoint:disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(0);

      const replayCommandId = CommandId.make("command:chokepoint:replay");
      yield* receipts.insertIfAbsent({
        commandId: replayCommandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: replayCommandId,
        threadId,
        messageId: MessageId.make("message:chokepoint:replay"),
        text: "Replay accepted.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    }).pipe(Effect.provide(layer));
  },
);

const startRunningTurn = Effect.fn(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${threadId}:first`),
    threadId,
    messageId: MessageId.make(`${threadId}:first`),
    text: "Running turn",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const run = projection.runs[0]!;
  const now = yield* DateTime.now;
  const providerThreadId = run.providerThreadId ?? ProviderThreadId.make(`${threadId}:pt`);
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`${threadId}:run-running`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "running", startedAt: now },
      },
      {
        id: EventId.make(`${threadId}:turn-running`),
        type: "provider-turn.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: ProviderTurnId.make(`${threadId}:turn`),
          providerThreadId,
          nodeId: run.rootNodeId!,
          runAttemptId: run.activeAttemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
        },
      },
    ],
  });
  return { run: { ...run, status: "running" as const, startedAt: now }, now };
});

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with an unrecoverable missing worktree $label", ({ running }) => {
  const projectId = ProjectId.make(`project:worktree-gone:${running}`);
  const threadId = ThreadId.make(`thread:worktree-gone:${running}`);
  const layer = makeLayer({
    worktreeRestore: Layer.succeed(ThreadWorktreeRestore, {
      markSetupPending: () => Effect.void,
      pendingSetup: () => Effect.undefined,
      setupState: () => Effect.succeed("clear" as const),
      setupDone: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      restoreLeased: () => Effect.void,
      restore: () =>
        Effect.fail(
          new WorktreeRecreateError({
            worktreePath: "/worktrees/gone",
            branch: "t3/gone",
            cause: new Error("branch_checked_out_in_worktree"),
          }),
        ),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Missing worktree",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "t3/gone",
      worktreePath: "/worktrees/gone",
      createdBy: "user",
      creationSource: "web",
    });

    if (running) {
      yield* startRunningTurn(threadId);
    }

    const result = yield* Effect.result(
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:send`),
        messageId: MessageId.make(`${threadId}:send`),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );

    if (running) {
      expect(result._tag).toBe("Success");
    } else {
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("ThreadManagementWorktreeRestoreError");
      }
    }
  }).pipe(Effect.provide(layer));
});

it.effect("sendToThread steer starts one turn when no turn is running", () => {
  const projectId = ProjectId.make("project:steer-idle");
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const create = (threadId: ThreadId) =>
      orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "Steer",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    const send = (threadId: ThreadId, mode: "steer" | "restart", key: string) =>
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:${key}`),
        messageId: MessageId.make(`${threadId}:${key}`),
        text: key,
        attachments: [],
        mode,
        createdBy: "agent",
        creationSource: "mcp",
      });

    const idle = ThreadId.make("thread:steer-idle");
    yield* create(idle);
    expect((yield* Effect.flip(send(idle, "restart", "restart")))._tag).toBe(
      "ThreadManagementNoSteerableRunError",
    );
    const started = yield* send(idle, "steer", "steer");
    expect(started.delivery).toBe("started");
    const retried = yield* send(idle, "steer", "steer");
    expect(retried).toMatchObject({ delivery: "started", dispatch: { replayed: true } });
    expect(retried.run.id).toBe(started.run.id);
    // The new turn has not reached its provider, so the next steer waits behind it.
    expect((yield* send(idle, "steer", "second")).delivery).toBe("queued");
    const projection = yield* orchestrator.getThreadProjection(idle);
    expect(projection.messages.map((message) => message.text)).toEqual(["steer", "second"]);

    // The turn is stopped after the send picks it and before the dispatch takes the thread lock.
    const ending = ThreadId.make("thread:steer-ending");
    yield* create(ending);
    const { run, now } = yield* startRunningTurn(ending);
    const getThreadRecords = orchestrator.getThreadRecords;
    vi.spyOn(orchestrator, "getThreadRecords").mockImplementationOnce((...args) =>
      getThreadRecords(...args).pipe(
        Effect.tap(() =>
          eventSink
            .write({
              events: [
                {
                  id: EventId.make(`${ending}:run-interrupted`),
                  type: "run.updated",
                  threadId: ending,
                  runId: run.id,
                  occurredAt: now,
                  payload: { ...run, status: "interrupted", completedAt: now },
                },
              ],
            })
            .pipe(Effect.orDie),
        ),
      ),
    );
    const late = yield* send(ending, "steer", "late");
    expect(late.delivery).toBe("started");
    expect(late.run.id).not.toBe(run.id);
  }).pipe(Effect.provide(makeLayer()));
});

it.effect(
  "waitForThread waits past an ended run for delegated work, not for an independent queued message",
  () => {
    const projectId = ProjectId.make("project:thread-management:wait");
    const parentId = ThreadId.make("thread:thread-management:wait-parent");
    const layer = makeLayer();

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("wait:parent:create"),
        threadId: parentId,
        projectId,
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:first"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:first"),
        text: "Delegate work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:queued"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:queued"),
        text: "Independent queued send",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const firstRun = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;

      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("wait:delegate"),
        parentThreadId: parentId,
        parentRunId: firstRun.id,
        parentNodeId: firstRun.rootNodeId!,
        task: "Do child work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parentAfterDelegate = yield* orchestrator.getThreadProjection(parentId);
      const subagent = parentAfterDelegate.subagents[0]!;
      const childId = subagent.childThreadId!;

      // Parent's first run completes while its delegated child is still running.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:parent:run1-complete"),
            type: "run.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: { ...firstRun, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // Waiting with untilDelegatedWorkSettled stays open while the child is still running.
      const waiter = yield* threads
        .waitForThread({
          projectId,
          threadId: parentId,
          runId: firstRun.id,
          untilDelegatedWorkSettled: true,
          timeoutMs: 60_000,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("50 millis");
      expect(waiter.pollUnsafe()).toBeUndefined();

      // Completing the delegated child (without finishing the unrelated queued run) resolves the wait.
      const childRun = (yield* orchestrator.getThreadProjection(childId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:child:complete"),
            type: "run.updated",
            threadId: childId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("wait:task:complete"),
            type: "subagent.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: {
              ...subagent,
              status: "completed",
              result: "Done",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("wait:task:dispose"),
        parentThreadId: parentId,
        taskId: subagent.id,
      });

      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(firstRun.id);
      expect(waited.run?.status).toBe("completed");
    }).pipe(Effect.provide(layer));
  },
);

/** A queued message that Send now moved into the running turn, and named waits on it. */
const promotedMessage = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("thread:promoted"), now);
  const active = makeRun(thread.id, RunId.make("active"), now, { status: "running" });
  const original = makeRun(thread.id, RunId.make("original"), now, {
    ordinal: 2,
    status: "cancelled",
    startedAt: null,
    completedAt: now,
  });
  const message = makeMessage(thread.id, original.userMessageId, now, {
    role: "user",
    runId: active.id,
  });
  const steer = {
    id: IdAllocator.derive.userTurnItem({ messageId: message.id }),
    type: "user_message",
    threadId: thread.id,
    runId: active.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "pending",
    title: null,
    createdBy: "user",
    creationSource: "web",
    messageId: message.id,
    inputIntent: "promoted_queued_to_steer",
    text: message.text,
    attachments: [],
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } satisfies OrchestrationV2TurnItem;
  yield* sink.write({
    events: [
      threadCreatedEvent("thread", thread),
      runEvent("active", "run.created", active),
      runEvent("original", "run.created", original),
      messageUpdatedEvent("promoted", message),
      turnItemUpdatedEvent("steer", steer),
    ],
  });
  const wait = Effect.fnUntraced(function* (
    options: Pick<
      Parameters<typeof threads.waitForThread>[0],
      "questionCursor" | "untilDelegatedWorkSettled" | "untilStarted"
    > = {},
  ) {
    const waiter = yield* threads
      .waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        runId: original.id,
        timeoutMs: 15_000,
        ...options,
      })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(0);
    return waiter;
  });
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const hasUnreadSteer = orchestrator.hasUnreadSteer;
  const sawUnread = yield* Deferred.make<void>();
  vi.spyOn(orchestrator, "hasUnreadSteer").mockImplementation((...args) =>
    hasUnreadSteer(...args).pipe(
      Effect.tap((unread) => (unread ? Deferred.succeed(sawUnread, undefined) : Effect.void)),
    ),
  );
  const retry = makeRun(active.threadId, RunId.make("retry"), now, {
    ordinal: 3,
    userMessageId: message.id,
    status: "queued",
  });
  const requeue = sink.write({
    events: [
      runEvent("retry", "run.created", retry),
      messageUpdatedEvent("requeued", { ...message, runId: retry.id }),
      turnItemUpdatedEvent("steer-requeued", {
        ...steer,
        runId: retry.id,
        inputIntent: "queued_turn",
      }),
    ],
  });
  const endHost = sink.write({
    events: [
      runEvent("active-done", "run.updated", { ...active, status: "completed", completedAt: now }),
    ],
  });
  const endRetry = sink.write({
    events: [
      runEvent("retry-done", "run.updated", {
        ...retry,
        status: "completed",
        startedAt: now,
        completedAt: now,
      }),
    ],
  });
  return {
    sink,
    now,
    active,
    steer,
    wait,
    retry,
    requeue,
    endHost,
    endRetry,
    sawUnread: Deferred.await(sawUnread),
  };
});

it.effect.each([
  { label: "", options: {} },
  { label: " when its question cursor changed", options: { questionCursor: "answered" } },
])("waitForThread holds an ended host for its unread promoted message$label", ({ options }) =>
  Effect.gen(function* () {
    const { wait, retry, requeue, endHost, endRetry, sawUnread } = yield* promotedMessage;
    yield* endHost;
    const waiter = yield* wait(options);
    const premature = yield* Effect.raceFirst(Fiber.join(waiter), sawUnread);
    expect(premature).toBeUndefined();
    yield* requeue;
    yield* endRetry;
    expect(yield* Fiber.join(waiter)).toMatchObject({ timedOut: false, run: { id: retry.id } });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread untilStarted settles on an ended host with an unread message", () =>
  Effect.gen(function* () {
    const { wait, active, endHost } = yield* promotedMessage;
    yield* endHost;
    const waiter = yield* wait({ untilStarted: true });
    yield* TestClock.adjust(15_000);
    expect(yield* Fiber.join(waiter)).toMatchObject({ timedOut: false, run: { id: active.id } });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread sees a declined promoted message cancelled while its host runs", () =>
  Effect.gen(function* () {
    const { sink, now, wait, retry, requeue } = yield* promotedMessage;
    const waiter = yield* wait();
    yield* requeue;
    yield* sink.write({
      events: [
        runEvent("retry-cancelled", "run.updated", {
          ...retry,
          status: "cancelled",
          completedAt: now,
        }),
      ],
    });
    expect(yield* Fiber.join(waiter)).toMatchObject({
      timedOut: false,
      run: { id: retry.id, status: "cancelled" },
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread follows a promoted message back to the queue when steering is declined",
  () =>
    Effect.gen(function* () {
      const { wait, retry, requeue, endHost, endRetry } = yield* promotedMessage;
      const waiter = yield* wait({ untilDelegatedWorkSettled: true });
      yield* requeue;
      yield* endHost;
      yield* endRetry;
      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(retry.id);
      expect(waited.resultRun?.id).toBe(retry.id);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread settles once Stop discards the promoted message's unread steer", () =>
  Effect.gen(function* () {
    const { sink, now, active, steer, wait, sawUnread } = yield* promotedMessage;
    const waiter = yield* wait({ untilDelegatedWorkSettled: true });
    yield* sink.write({
      events: [
        runEvent("active-stopped", "run.updated", {
          ...active,
          status: "interrupted",
          completedAt: now,
        }),
      ],
    });
    yield* sawUnread;
    yield* sink.write({
      events: [
        turnItemUpdatedEvent("steer-discarded", {
          ...steer,
          status: "cancelled",
          completedAt: now,
        }),
      ],
    });
    const waited = yield* Fiber.join(waiter);
    expect(waited).toMatchObject({ timedOut: false, resultRun: { id: active.id } });
  }).pipe(Effect.provide(makeLayer())),
);

// The first run awaits a command that a later message's run leaves open.
const awaitedCommandBeforeLaterRun = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sink = yield* EventSink.EventSinkV2;
  const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("thread:restart-wait"), now);
  const session = makeProviderSession(ProviderSessionId.make("session:restart-wait"), now);
  const providerThreadId = ProviderThreadId.make("provider-thread:restart-wait");
  const awaiting = makeRun(thread.id, RunId.make("awaiting"), now, { providerThreadId });
  const later = makeRun(thread.id, RunId.make("later"), now, { ordinal: 2, providerThreadId });
  yield* sink.write({
    events: [
      threadCreatedEvent("thread", thread),
      {
        id: EventId.make("session"),
        type: "provider-session.attached",
        threadId: thread.id,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: session,
      },
      ...[awaiting, later].flatMap((run) => [
        runEvent(`run:${run.id}`, "run.created", run),
        messageUpdatedEvent(
          `message:${run.id}`,
          makeMessage(thread.id, run.userMessageId, now, { role: "user", runId: run.id }),
        ),
      ]),
      providerThreadUpdatedEvent(
        "roster",
        makeProviderThread(thread.id, providerThreadId, now, {
          providerSessionId: session.id,
          nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
          lastRunOrdinal: 2,
          pendingBackgroundTasks: [
            { taskId: "build", kind: "command", awaited: true, runId: awaiting.id },
          ],
        }),
      ),
    ],
  });
  return { threads, sink, recovery, now, thread, providerThreadId, awaiting, later };
});

it.effect(
  "waitForThread holds a run whose awaited command a restart cut after a later message",
  () =>
    Effect.gen(function* () {
      const { threads, sink, recovery, now, thread, providerThreadId, awaiting, later } =
        yield* awaitedCommandBeforeLaterRun;
      const wait = threads.waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        runId: awaiting.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: 15_000,
      });
      const waiter = yield* wait.pipe(Effect.forkChild);
      yield* TestClock.adjust(0);

      yield* recovery.reconcile("startup");
      yield* TestClock.adjust(15_000);

      // The restart continuation, still to run, restarts the command and gives the final reply.
      const waited = yield* Fiber.join(waiter);
      expect(waited.resultRun?.id).toBeUndefined();
      expect(waited.timedOut).toBe(true);

      const continuation = makeRun(thread.id, RunId.make("continuation"), now, {
        ordinal: 3,
        providerThreadId,
        restartContinuationOfRunId: later.id,
      });
      yield* sink.commitCommand({
        commandId: CommandId.make("continued"),
        threadId: thread.id,
        commandType: "message.dispatch",
        acceptedAt: now,
        events: [runEvent("run:continuation", "run.created", continuation)],
        effects: [],
        cancelUnsettledEffects: {
          effectTypes: ["provider-runtime.continue"],
          reason: "The continuation ran.",
        },
      });
      expect((yield* wait).resultRun?.id).toBe(continuation.id);

      // Claude reports each stopped shell after resuming. Those wakes have no report of their own.
      const wakes = ["wake-1", "wake-2"].map((id, index) =>
        makeRun(thread.id, RunId.make(id), now, { ordinal: 4 + index, providerThreadId }),
      );
      const reply = (run: typeof continuation, text: string) =>
        turnItemUpdatedEvent(
          `reply:${run.id}`,
          makeTurnItem(thread.id, TurnItemId.make(`reply:${run.id}`), now, {
            type: "assistant_message",
            messageId: MessageId.make(`answer:${run.id}`),
            runId: run.id,
            text,
            streaming: false,
          }),
        );
      yield* sink.write({
        events: [
          reply(continuation, "FINAL"),
          ...wakes.flatMap((wake) => [
            runEvent(`run:${wake.id}`, "run.created", wake),
            messageUpdatedEvent(
              `message:${wake.id}`,
              makeMessage(thread.id, wake.userMessageId, now, {
                role: "user",
                runId: wake.id,
                notification: {
                  source: { kind: "background_task" },
                  outcome: "updated",
                  summary: "Background activity updated",
                },
              }),
            ),
          ]),
        ],
      });
      const named = yield* wait;
      yield* sink.write({ events: wakes.map((wake) => reply(wake, "  ")) });
      const waitUnscoped = threads.waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        untilDelegatedWorkSettled: true,
        timeoutMs: 1000,
      });
      const unscoped = yield* waitUnscoped;
      expect([named.resultRun?.id, unscoped.resultRun?.id]).toEqual([
        continuation.id,
        continuation.id,
      ]);

      // A question steered into the last wake went unanswered; FINAL is not its answer.
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "steer",
            makeMessage(thread.id, MessageId.make("steer"), now, {
              role: "user",
              runId: RunId.make("wake-2"),
            }),
          ),
        ],
      });
      expect((yield* waitUnscoped).resultRun?.id).toBe("wake-2");
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread names the reporting run when a delegated completion wake says nothing",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:silent-completion-wake"), now);
      const parent = makeRun(thread.id, RunId.make("parent"), now);
      const wake = makeRun(thread.id, RunId.make("wake"), now, { ordinal: 2 });
      yield* sink.write({
        events: [
          threadCreatedEvent("thread", thread),
          runEvent("run:parent", "run.created", parent),
          messageUpdatedEvent(
            "message:parent",
            makeMessage(thread.id, parent.userMessageId, now, { role: "user", runId: parent.id }),
          ),
          turnItemUpdatedEvent(
            "reply:parent",
            makeTurnItem(thread.id, TurnItemId.make("reply:parent"), now, {
              type: "assistant_message",
              messageId: MessageId.make("answer:parent"),
              runId: parent.id,
              text: "FINAL",
              streaming: false,
            }),
          ),
          runEvent("run:wake", "run.created", wake),
          messageUpdatedEvent(
            "message:wake",
            makeMessage(thread.id, wake.userMessageId, now, {
              role: "user",
              runId: wake.id,
              delegatedCompletion: {
                parentRunId: parent.id,
                generation: 1,
                taskIds: [NodeId.make("task")],
              },
            }),
          ),
        ],
      });
      const wait = (runId?: RunId) =>
        threads
          .waitForThread({
            threadId: thread.id,
            projectId: thread.projectId,
            ...(runId === undefined ? {} : { runId }),
            untilDelegatedWorkSettled: true,
            timeoutMs: 1000,
          })
          .pipe(Effect.map(({ resultRun }) => resultRun?.id));
      expect([yield* wait(parent.id), yield* wait()]).toEqual([parent.id, parent.id]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread answers for a finished run while a restart reruns an earlier run's command",
  () =>
    Effect.gen(function* () {
      const { threads, sink, recovery, now, thread, providerThreadId, awaiting, later } =
        yield* awaitedCommandBeforeLaterRun;
      yield* recovery.reconcile("startup");
      yield* sink.commitCommand({
        commandId: CommandId.make("continued"),
        threadId: thread.id,
        commandType: "message.dispatch",
        acceptedAt: now,
        events: [
          runEvent(
            "run:continuation",
            "run.created",
            makeRun(thread.id, RunId.make("continuation"), now, {
              ordinal: 3,
              providerThreadId,
              restartContinuationOfRunId: later.id,
              status: "running",
              completedAt: null,
            }),
          ),
        ],
        effects: [],
        cancelUnsettledEffects: {
          effectTypes: ["provider-runtime.continue"],
          reason: "The continuation ran.",
        },
      });

      const waiter = yield* threads
        .waitForThread({
          threadId: thread.id,
          projectId: thread.projectId,
          runId: later.id,
          untilDelegatedWorkSettled: true,
          timeoutMs: 1000,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust(1000);
      const waited = yield* Fiber.join(waiter);
      expect({ timedOut: waited.timedOut, resultRun: waited.resultRun?.id }).toEqual({
        timedOut: false,
        resultRun: later.id,
      });
      expect(runOutcome(waited.resultRun!)).toBe("completed");

      // The rerun command finishes and wakes the agent, which reports for the earlier run.
      const wake = makeRun(thread.id, RunId.make("wake"), now, { ordinal: 4, providerThreadId });
      yield* sink.write({
        events: [
          runEvent(
            "run:continuation:done",
            "run.updated",
            makeRun(thread.id, RunId.make("continuation"), now, {
              ordinal: 3,
              providerThreadId,
              restartContinuationOfRunId: later.id,
            }),
          ),
          runEvent("run:wake", "run.created", wake),
          messageUpdatedEvent(
            "message:wake",
            makeMessage(thread.id, wake.userMessageId, now, {
              role: "user",
              runId: wake.id,
              notification: {
                source: { kind: "command", commandCount: 1 },
                outcome: "completed",
                summary: "Build finished",
              },
            }),
          ),
        ],
      });
      const resultFor = (runId: RunId) =>
        threads
          .waitForThread({
            threadId: thread.id,
            projectId: thread.projectId,
            runId,
            untilDelegatedWorkSettled: true,
            timeoutMs: 1000,
          })
          .pipe(Effect.map(({ resultRun }) => resultRun?.id));
      expect([yield* resultFor(later.id), yield* resultFor(awaiting.id)]).toEqual([
        later.id,
        wake.id,
      ]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect.each([
  { step: "that ran the cut command stops the restart's run", target: "awaiting", stops: true },
  { step: "that had finished leaves the restart's run alone", target: "later", stops: false },
  {
    step: "that ran the cut command stops a continuation still to start",
    target: "awaiting",
    stops: true,
    pending: true,
  },
  {
    step: "that had finished leaves a continuation still to start alone",
    target: "later",
    stops: false,
    pending: true,
  },
])("interruptThread following a restart from a run $step", ({ target, stops, pending }) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:restart-interrupt");
    const projectId = ProjectId.make("project:restart-interrupt");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId,
      title: "Restart interrupt",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const { run: started, now } = yield* startRunningTurn(threadId);
    const providerThreadId = started.providerThreadId!;
    const awaiting = makeRun(threadId, RunId.make("awaiting"), now, {
      ordinal: 2,
      providerThreadId,
      rootNodeId: started.rootNodeId,
    });
    const later = makeRun(threadId, RunId.make("later"), now, {
      ordinal: 3,
      providerThreadId,
      rootNodeId: started.rootNodeId,
      restartCancelledBackgroundWork: [
        { kind: "shell", label: "build", awaited: true, runId: awaiting.id },
      ],
    });
    const continuation = {
      ...started,
      ordinal: 4,
      restartContinuationOfRunId: later.id,
    };
    yield* sink.writeWithEffects({
      events: [
        runEvent("awaiting", "run.created", awaiting),
        runEvent("later", "run.created", later),
        runEvent(
          "continuation",
          "run.updated",
          pending ? { ...started, status: "completed", completedAt: now } : continuation,
        ),
      ],
      effects: pending
        ? [
            {
              id: `effect:restart-continuation:${later.id}`,
              commandId: CommandId.make("continue"),
              threadId,
              request: { type: "provider-runtime.continue", sourceRunId: later.id },
            },
          ]
        : [],
    });

    const result = yield* threads.interruptThread({
      projectId,
      threadId,
      commandId: CommandId.make("cancel-step"),
      runId: RunId.make(target),
      followRestart: true,
    });

    expect(result).toMatchObject(
      stops
        ? { type: "interrupt_requested", run: { id: pending ? awaiting.id : continuation.id } }
        : { type: "already_terminal", run: { id: later.id } },
    );
    if (!stops) return;

    if (pending) {
      // The effect was already on its way when the cancel committed.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("late-continuation"),
        threadId,
        messageId: MessageId.make("late-continuation"),
        text: "Restart the build",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: later.id,
      });
      const { runs, turnItems } = yield* threads.getThreadRecords(threadId, ["runs", "turnItems"]);
      expect(runs.some((run) => run.restartContinuationOfRunId === later.id)).toBe(false);
      expect(
        turnItems.flatMap((item) => (item.type === "run_interrupt_request" ? [item.runId] : [])),
      ).toEqual([awaiting.id]);
      return;
    }
    yield* sink.write({
      events: [
        runEvent("stopped", "run.updated", {
          ...continuation,
          status: "interrupted",
          completedAt: now,
        }),
      ],
    });
    // The other step's turn keeps its own ending.
    const waited = yield* threads.waitForThread({
      projectId,
      threadId,
      runId: later.id,
      timeoutMs: 1,
    });
    expect(waited.run).toMatchObject({ id: later.id, status: "completed" });
  }).pipe(Effect.provide(makeLayer())),
);

// Every run here has ended; `older` sits below the child's newest run.
it.effect.each([
  { label: "leaves a finished child alone", stopped: false },
  {
    label: "stops a child whose older run still owes a wake",
    older: {
      delegatedCompletion: {
        disposition: "open",
        nextGeneration: 2,
        delivery: { generation: 1, messageId: MessageId.make("wake"), taskIds: [] },
      },
    },
    stopped: true,
  },
  { label: "stops a child whose older run left work open", openItem: true, stopped: true },
  {
    label: "ignores open work of a rolled-back run",
    older: { status: "rolled_back" },
    openItem: true,
    stopped: false,
  },
] satisfies ReadonlyArray<{
  label: string;
  older?: Partial<OrchestrationV2Run>;
  openItem?: boolean;
  stopped: boolean;
}>)("stopDelegatedTasks $label without reading its finished runs", (scenario) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const parent = makeThread(ThreadId.make("thread:stop-parent"), now);
    const child = makeThread(ThreadId.make("thread:stop-child"), now);
    const parentRun = makeRun(parent.id, RunId.make("parent-run"), now);
    const older = makeRun(child.id, RunId.make("older"), now, {
      ordinal: 2,
      completedAt: now,
      ...("older" in scenario ? scenario.older : {}),
    });
    const newest = makeRun(child.id, RunId.make("newest"), now, { ordinal: 3 });
    yield* sink.write({
      events: [
        threadCreatedEvent("parent", parent),
        threadCreatedEvent("child", child),
        runEvent("parent-run", "run.created", parentRun),
        {
          id: EventId.make("task"),
          type: "subagent.updated",
          threadId: parent.id,
          runId: parentRun.id,
          occurredAt: now,
          payload: {
            id: NodeId.make("task"),
            threadId: parent.id,
            runId: parentRun.id,
            parentNodeId: NodeId.make("parent-node"),
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: codexInstanceId,
            providerThreadId: null,
            childThreadId: child.id,
            nativeTaskRef: null,
            prompt: "Do child work",
            title: null,
            model: null,
            status: "completed",
            result: "Done",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
        runEvent("older", "run.created", older),
        runEvent("newest", "run.created", newest),
        ...("openItem" in scenario
          ? [
              turnItemUpdatedEvent(
                "open-item",
                makeDynamicToolItem(child.id, TurnItemId.make("open-item"), now, {
                  runId: older.id,
                  status: "running",
                }),
              ),
            ]
          : []),
      ],
    });
    // Reading this run fails.
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
      VALUES ('obsolete-run', ${child.id}, 1, 'codex', 'completed', '1969-01-01T00:00:00.000Z',
        '1969-01-01T00:00:00.000Z', '{"obsolete":true}')`;

    yield* threads.stopDelegatedTasks({
      threadId: parent.id,
      commandId: CommandId.make("stop-parent"),
    });
    const receipt = yield* receipts.getByCommandId(CommandId.make(`stop-parent:stop:${child.id}`));
    expect(Option.isSome(receipt)).toBe(scenario.stopped);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("stopDelegatedTasks reads no finished child on its own", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const now = yield* DateTime.now;
    const stopFamily = Effect.fnUntraced(function* (finished: number) {
      const parentId = ThreadId.make(`thread:stop-${finished}`);
      // Its own records look finished, but the parent's task is still running.
      const busyId = ThreadId.make(`${parentId}:busy`);
      const childIds = [
        ...Array.from({ length: finished }, (_, index) => ThreadId.make(`${parentId}:${index}`)),
        busyId,
      ];
      yield* sink.write({
        events: [
          threadCreatedEvent(parentId, makeThread(parentId, now)),
          ...childIds.flatMap((childId) => [
            threadCreatedEvent(`created:${childId}`, makeThread(childId, now)),
            runEvent(`run:${childId}`, "run.created", makeRun(childId, RunId.make(childId), now)),
            {
              id: EventId.make(`task:${childId}`),
              type: "subagent.updated" as const,
              threadId: parentId,
              occurredAt: now,
              payload: {
                id: NodeId.make(`task:${childId}`),
                threadId: parentId,
                runId: null,
                parentNodeId: NodeId.make("parent-node"),
                origin: "app_owned" as const,
                createdBy: "agent" as const,
                driver,
                providerInstanceId: codexInstanceId,
                providerThreadId: null,
                childThreadId: childId,
                nativeTaskRef: null,
                prompt: "Do child work",
                title: null,
                model: null,
                status: childId === busyId ? ("running" as const) : ("completed" as const),
                result: childId === busyId ? null : "Done",
                startedAt: now,
                completedAt: childId === busyId ? null : now,
                updatedAt: now,
              },
            },
          ]),
        ],
      });
      let queries = 0;
      const tracer = Tracer.make({
        span(options) {
          if (options.name === "sqlite") queries += 1;
          return new Tracer.NativeSpan(options);
        },
      });
      const commandId = CommandId.make(parentId);
      yield* threads
        .stopDelegatedTasks({ threadId: parentId, commandId })
        .pipe(Effect.withTracer(tracer));
      const stopped = yield* receipts.getByCommandId(CommandId.make(`${commandId}:stop:${busyId}`));
      expect(Option.isSome(stopped)).toBe(true);
      return queries;
    });
    const one = yield* stopFamily(1);
    expect(one).toBeGreaterThan(0);
    expect(yield* stopFamily(20)).toBe(one);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("interruptThread reports a named run that finishes before the interrupt commits", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:interrupt-race");
    const projectId = ProjectId.make("project:interrupt-race");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId,
      title: "Interrupt race",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const { run, now } = yield* startRunningTurn(threadId);
    const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
    const finish = sink.write({
      events: [
        {
          id: EventId.make("turn-completed"),
          type: "provider-turn.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...turn, status: "completed", completedAt: now },
        },
        runEvent("run-completed", "run.updated", { ...run, status: "completed", completedAt: now }),
      ],
    });
    const dispatch = orchestrator.dispatch;
    const finishFirst = vi
      .spyOn(orchestrator, "dispatch")
      .mockImplementation((command) =>
        finish.pipe(Effect.orDie, Effect.andThen(dispatch(command))),
      );
    yield* Effect.addFinalizer(() => Effect.sync(() => finishFirst.mockRestore()));

    const result = yield* threads.interruptThread({
      projectId,
      threadId,
      commandId: CommandId.make("interrupt"),
      runId: run.id,
    });

    expect(result).toMatchObject({
      type: "already_terminal",
      run: { id: run.id, status: "completed" },
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("forceStopThread refuses once a newer run has started without killing anything", () => {
  const projectId = ProjectId.make("project:thread-management:force-stop");
  const threadId = ThreadId.make("thread:thread-management:force-stop");
  let killed = false;
  const layer = makeLayer({
    agentScope: Layer.succeed(AgentScope, {
      ...AgentScope.defaultValue(),
      kill: () => Effect.sync(() => (killed = true)),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("force-stop:create"),
      threadId,
      projectId,
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run1"),
      threadId,
      messageId: MessageId.make("force-stop:run1"),
      text: "First run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("force-stop:run1-done"),
          type: "run.updated",
          threadId,
          runId: run1.id,
          occurredAt: now,
          payload: { ...run1, status: "completed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run2"),
      threadId,
      messageId: MessageId.make("force-stop:run2"),
      text: "Newer run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });

    const error = yield* Effect.flip(threads.forceStopThread({ threadId, runId: run1.id }));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }).pipe(Effect.provide(layer));
});

it.effect("forceStopThread ends the OpenCode server when no other thread is working", () =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make("opencode");
    const selection = { instanceId, model: "opencode/big-pickle" };
    const threadId = ThreadId.make("thread:force-stop-opencode");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop-opencode");
    let running = 0;
    const server = yield* OpenCode2Server.make({
      binaryPath: "opencode",
      serverUrl: "",
      serverPassword: "",
      directory: "/project",
      environment: {},
    }).pipe(
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
        startOpenCodeServerProcess: ({
          verify,
        }: Parameters<
          OpenCodeRuntime.OpenCodeRuntime["Service"]["startOpenCodeServerProcess"]
        >[0]) =>
          Effect.gen(function* () {
            const url = "http://127.0.0.1:4096";
            yield* Effect.acquireRelease(
              Effect.sync(() => (running += 1)),
              () => Effect.sync(() => (running -= 1)),
            );
            const version = yield* verify!(url);
            // A frozen process never exits by itself and still counts as running.
            return { url, version, isRunning: Effect.succeed(true), exitCode: Effect.never };
          }),
      } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
      Effect.provide(
        OpenCode2Client.layer.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request, url) =>
                Effect.sync(() =>
                  HttpClientResponse.fromWeb(
                    request,
                    url.pathname === "/api/event"
                      ? new Response(new ReadableStream(), {
                          headers: { "content-type": "text/event-stream" },
                        })
                      : Response.json(
                          url.pathname === "/api/info"
                            ? { version: "2.0.18", pid: 1, urls: [], paths: { tmp: "/tmp" } }
                            : { location: { directory: "/project" }, data: [] },
                        ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    const adapter = yield* OpenCode2Adapter.make(instanceId).pipe(
      Effect.provideService(OpenCode2Server.OpenCode2Server, server),
      Effect.provide(
        Layer.mergeAll(
          TestProviderHost.layer(),
          IdAllocator.layer,
          McpProviderSessions.layer,
          ProviderContinuationRequests.layer,
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          threadCreatedEvent("force-stop-opencode:thread", {
            ...makeThread(threadId, now),
            modelSelection: selection,
            providerInstanceId: instanceId,
          }),
        ],
      });
      yield* sessions
        .open({
          threadId,
          providerSessionId,
          modelSelection: selection,
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
          },
        })
        .pipe(Effect.scoped);
      yield* sink.write({
        events: [
          providerThreadUpdatedEvent(
            "force-stop-opencode:provider-thread",
            makeProviderThread(threadId, ProviderThreadId.make("pt:force-stop-opencode"), now, {
              driver: adapter.driver,
              providerInstanceId: instanceId,
              providerSessionId,
            }),
          ),
        ],
      });
      expect(running).toBe(1);

      expect(yield* threads.forceStopThread({ threadId })).toEqual({
        outcome: "released",
        sharedWithThreadIds: [],
      });
      expect(running).toBe(0);
    }).pipe(Effect.provide(makeLayer({ adapters: [adapter] })));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("item, timeline and transcript reads carry a running command's live output", () => {
  const projectId = ProjectId.make("project:thread-management:live-output");
  const threadId = ThreadId.make("thread:thread-management:live-output");
  const itemId = TurnItemId.make("item:thread-management:live-output");
  const layer = makeLayer();

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Live output",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    const command: OrchestrationV2TurnItem = {
      id: itemId,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "serve",
      output: "starting\n",
    };
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:item`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: command,
        },
      ],
    });
    yield* hub.append({ threadId, itemId, chunk: "starting\nready\n" });

    const outputOf = (item: OrchestrationV2TurnItem | null | undefined) =>
      item?.type === "command_execution" ? item.output : undefined;
    expect(outputOf((yield* threads.getTurnItem({ threadId, itemId })).item)).toBe(
      "starting\nready\n",
    );
    const page = yield* threads.getTimelinePage(threadId, { view: "activity", limit: 10 });
    expect(outputOf(page.items[0]?.item)).toBe("starting\nready\n");
    const transcript = yield* threads.getThreadTranscript(threadId);
    expect(outputOf(transcript.items[0]?.item)).toBe("starting\nready\n");
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:live-output")),
    }),
  );
});

it.effect(
  "requireIdleAfterRun dispatches only when idle after the anchor run with matching thread state and refuses non-server or drifted sends",
  () => {
    const projectId = ProjectId.make("project:thread-management:require-idle");
    const threadId = ThreadId.make("thread:thread-management:require-idle");
    const activeSessionId = AuthSessionId.make("session-live-auto-revise");
    let revokedAt: DateTime.Utc | null = null;
    const layer = makeLayer({
      authSessions: Layer.succeed(AuthSessions.AuthSessionRepository, {
        getById: ({ sessionId }: { readonly sessionId: AuthSessionId }) =>
          Effect.succeed(
            sessionId === activeSessionId
              ? Option.some({
                  sessionId,
                  subject: "tester",
                  scopes: [AuthOrchestrationOperateScope],
                  createdAt: DateTime.makeUnsafe("2026-06-01T00:00:00.000Z"),
                  expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
                  revokedAt,
                  lastConnectedAt: null,
                })
              : Option.none(),
          ),
      } as unknown as AuthSessions.AuthSessionRepository["Service"]),
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      const rootDirA = "/tmp/shared-root-a";

      const nowIso = DateTime.formatIso(now);
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Shared Root Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "Require idle",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Initial implementation run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;

      // Anchor run still active -> MUST refuse with OrchestratorRequireIdleMismatchError without queueing.
      const activeCommandId = CommandId.make(`${threadId}:auto-while-active`);
      const activeFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: activeCommandId,
          messageId: MessageId.make(`${threadId}:auto-m-active`),
          text: "Auto revise while active",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
        }),
      );
      expect(activeFailure._tag).toBe("OrchestratorRequireIdleMismatchError");
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);

      // Replaying the rejected commandId MUST preserve the mismatch marker on the receipt error.
      const replayedFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: activeCommandId,
          messageId: MessageId.make(`${threadId}:auto-m-active`),
          text: "Auto revise while active",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
        }),
      );
      expect(replayedFailure._tag).toBe("OrchestratorCommandPreviouslyRejectedError");
      if (replayedFailure._tag === "OrchestratorCommandPreviouslyRejectedError") {
        expect(replayedFailure.detail).toContain(
          Orchestrator.REQUIRE_IDLE_AFTER_RUN_MISMATCH_MARKER,
        );
      }
      expect(yield* threads.commandReceiptStatus!(CommandId.make(`${threadId}:create`))).toBe(
        "accepted",
      );
      expect(yield* threads.commandReceiptStatus!(activeCommandId)).toBe("rejected");
      expect(
        yield* threads.commandReceiptStatus!(CommandId.make(`${threadId}:never-dispatched`)),
      ).toBe("missing");

      // Mark run 1 completed and snooze the thread to verify auto-revise preserves snoozedUntil.
      const currentProjection = yield* orchestrator.getThreadProjection(threadId);
      const snoozedUntil = DateTime.add(now, { hours: 4 });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1-done`),
            type: "run.updated",
            threadId,
            runId: r1.id,
            occurredAt: now,
            payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
          },
          {
            id: EventId.make(`${threadId}:snoozed`),
            type: "thread.snoozed",
            threadId,
            occurredAt: now,
            payload: {
              ...currentProjection.thread,
              snoozedUntil,
              snoozedAt: now,
              updatedAt: now,
            },
          },
        ],
      });

      // Forged client provenance stripped by withCreationProvenance & rejected by Orchestrator.
      const stripped = ThreadManagementService.withCreationProvenance(
        {
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:forged`),
          threadId,
          messageId: MessageId.make(`${threadId}:forged`),
          text: "Forged",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
          createdBy: "system",
          creationSource: "server",
        },
        { createdBy: "user", creationSource: "web" },
      );
      expect(stripped).not.toHaveProperty("requireIdleAfterRun");

      const nonServerExit = yield* Effect.exit(
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:non-server`),
          threadId,
          messageId: MessageId.make(`${threadId}:non-server`),
          text: "Forged non-server",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
          createdBy: "user",
          creationSource: "web",
        }),
      );
      expect(nonServerExit._tag).toBe("Failure");

      // Mismatched projectId or runtimeMode -> MUST refuse with OrchestratorRequireIdleMismatchError.
      const projectDriftFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:project-drift`),
          messageId: MessageId.make(`${threadId}:project-drift`),
          text: "Wrong project root",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: ProjectId.make("project:other-root"),
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
        }),
      );
      expect(projectDriftFailure._tag).toBe("OrchestratorRequireIdleMismatchError");

      const driftFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:drift`),
          messageId: MessageId.make(`${threadId}:drift`),
          text: "Drifted runtime mode",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "approval-required",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: activeSessionId,
            expectedModelSelection: modelSelection,
          },
        }),
      );
      expect(driftFailure._tag).toBe("OrchestratorRequireIdleMismatchError");
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);

      // Exact idle match -> verify R4 P1-2, P1-4, P1-5, and P2-4 guards inside dispatch lock!
      expect(r1.boundWorkspaceRoot).toBe(rootDirA);

      // P1-2: Shared root moved (project.workspaceRoot changed) -> MUST refuse inside dispatch lock.
      const movedRootFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:moved-root`),
          messageId: MessageId.make(`${threadId}:moved-root`),
          text: "Moved shared root",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: "/tmp/shared-root-other",
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(movedRootFailure._tag).toBe("OrchestratorRequireIdleMismatchError");

      // P1-4: Explicitly settled thread -> MUST refuse without clearing settledOverride.
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`${threadId}:settle`),
        threadId,
      });
      const settledFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:while-settled`),
          messageId: MessageId.make(`${threadId}:while-settled`),
          text: "While settled",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(settledFailure._tag).toBe("OrchestratorRequireIdleMismatchError");
      expect((yield* orchestrator.getThreadProjection(threadId)).thread.settledOverride).toBe(
        "settled",
      );
      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make(`${threadId}:unsettle`),
        threadId,
        reason: "user",
      });
      // Re-apply snooze (cleared by thread.settle) so we also verify automaticWake preserves it.
      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`${threadId}:resnooze`),
        threadId,
        snoozedUntil: DateTime.formatIso(snoozedUntil),
      });

      // P1-5: Revoked auth session inside dispatch lock -> MUST refuse with authorizationChanged.
      revokedAt = now;
      const revokedAuthFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:revoked-auth`),
          messageId: MessageId.make(`${threadId}:revoked-auth`),
          text: "Revoked session",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(revokedAuthFailure._tag).toBe("OrchestratorRequireIdleMismatchError");
      expect(revokedAuthFailure.message).toContain(
        Orchestrator.REQUIRE_IDLE_AFTER_RUN_AUTH_MISMATCH_MARKER,
      );
      revokedAt = null;

      // P2-4: Completed delegated task leaves disposition: "open" with delivery: null & subagent
      // completionDelivery: "delivered" — MUST NOT block auto-revise!
      const completedR1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1:delegated-open`),
            type: "run.updated",
            threadId,
            runId: completedR1.id,
            occurredAt: now,
            payload: {
              ...completedR1,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: null,
              },
            },
          },
          {
            id: EventId.make(`${threadId}:r1:subagent-delivered`),
            type: "subagent.updated",
            threadId,
            runId: completedR1.id,
            nodeId: NodeId.make(`${threadId}:subagent:1`),
            driver,
            providerInstanceId: codexInstanceId,
            occurredAt: now,
            payload: {
              id: NodeId.make(`${threadId}:subagent:1`),
              threadId,
              runId: completedR1.id,
              parentNodeId: completedR1.rootNodeId!,
              origin: "app_owned",
              createdBy: "agent",
              driver,
              providerInstanceId: codexInstanceId,
              providerThreadId: completedR1.providerThreadId,
              childThreadId: null,
              nativeTaskRef: null,
              prompt: "Help with subtask",
              title: "Finished helper",
              model: modelSelection.model,
              status: "completed",
              result: "Done",
              completionDelivery: { state: "delivered", observedByRunId: null },
              startedAt: now,
              updatedAt: now,
              completedAt: now,
            },
          },
        ],
      });

      const outbox = yield* EffectOutbox.EffectOutboxV2;
      // Drain r1's earlier provider-turn.start so checkpoint.capture becomes claimable on housekeeping.
      const claimedPriorTurn = yield* outbox.claimNext({
        lane: "turns",
        workerId: "test-turn-worker",
      });
      if (Option.isSome(claimedPriorTurn)) {
        yield* outbox.succeed({
          effectId: claimedPriorTurn.value.id,
          workerId: "test-turn-worker",
        });
      }
      // In-flight turn-end checkpoint capture for r1 MUST be awaited outside the thread lock
      // instead of rejecting requireIdleAfterRun with OrchestratorRequireIdleMismatchError.
      const outboxCaptureEffectId = `effect:checkpoint.capture:${r1.id}`;
      yield* outbox.enqueue([
        {
          id: outboxCaptureEffectId,
          commandId: CommandId.make(`command:${outboxCaptureEffectId}`),
          threadId,
          request: {
            type: "checkpoint.capture",
            runId: r1.id,
            scopeId: CheckpointScopeId.make(`${threadId}:scope:root`),
          },
        },
      ]);

      // Exact idle match -> transient capture read errors (both pre-lock and under-lock) MUST
      // fail with retryable OrchestratorRequireIdleReadError without committing or recording
      // a rejected receipt, then retrying the same commandId awaits capture settle and succeeds.
      const autoOkCommandId = CommandId.make(`${threadId}:auto-ok`);
      const autoOkInput = {
        projectId,
        threadId,
        commandId: autoOkCommandId,
        messageId: MessageId.make(`${threadId}:auto-m-ok`),
        text: "Auto revise ok",
        attachments: [],
        mode: "auto" as const,
        createdBy: "system" as const,
        creationSource: "server" as const,
        requireIdleAfterRun: {
          afterRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access" as const,
          expectedInteractionMode: "default" as const,
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedModelSelection: modelSelection,
          expectedAuthSessionId: activeSessionId,
        },
      };
      const originalOutboxGet = outbox.get;
      const outboxGetSpy = vi.spyOn(outbox, "get");
      // 1) Pre-lock capture check fails transiently -> retryable OrchestratorRequireIdleReadError.
      outboxGetSpy.mockImplementationOnce((effectId) =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "get",
            effectId,
            cause: new Error("transient pre-lock capture read error"),
          }),
        ),
      );
      const preLockCaptureReadFailure = yield* Effect.flip(threads.sendToThread(autoOkInput));
      expect(preLockCaptureReadFailure._tag).toBe("OrchestratorRequireIdleReadError");
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);

      // 2) Under-lock capture check fails transiently after holdRunAwaitingCapture swallows error ->
      //    guarded dispatch still refuses with retryable OrchestratorRequireIdleReadError instead of
      //    committing before capture settles.
      let captureChecks = 0;
      outboxGetSpy.mockImplementation((effectId) => {
        if (effectId === outboxCaptureEffectId) {
          captureChecks += 1;
          if (captureChecks === 1) return Effect.succeedNone;
          if (captureChecks <= 3) {
            return Effect.fail(
              new EffectOutbox.EffectOutboxError({
                operation: "get",
                effectId,
                cause: new Error("transient under-lock capture read error"),
              }),
            );
          }
        }
        return originalOutboxGet(effectId);
      });
      const underLockCaptureReadFailure = yield* Effect.flip(threads.sendToThread(autoOkInput));
      expect(underLockCaptureReadFailure._tag).toBe("OrchestratorRequireIdleReadError");
      expect(captureChecks).toBe(3);
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);
      outboxGetSpy.mockRestore();

      const sendFiber = yield* threads.sendToThread(autoOkInput).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(sendFiber.pollUnsafe()).toBeUndefined();
      const claimedCapture = yield* outbox.claimNext({
        lane: "housekeeping",
        workerId: "test-checkpoint-worker",
      });
      expect(Option.isSome(claimedCapture)).toBe(true);
      if (Option.isSome(claimedCapture)) {
        expect(claimedCapture.value.id).toBe(outboxCaptureEffectId);
        yield* outbox.succeed({
          effectId: claimedCapture.value.id,
          workerId: "test-checkpoint-worker",
        });
      }
      const ok = yield* Fiber.join(sendFiber);
      expect(ok.delivery).toBe("started");
      const afterProjection = yield* orchestrator.getThreadProjection(threadId);
      expect(afterProjection.runs).toHaveLength(2);
      expect(afterProjection.thread.snoozedUntil).toEqual(snoozedUntil);

      // P1-5: Replaying an already-accepted command receipt MUST still succeed even if the
      // session is revoked afterwards!
      revokedAt = now;
      const replayed = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: autoOkCommandId,
        messageId: MessageId.make(`${threadId}:auto-m-ok`),
        text: "Auto revise ok",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedModelSelection: modelSelection,
          expectedAuthSessionId: activeSessionId,
        },
      });
      expect(replayed.run.id).toBe(ok.run.id);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "requireIdleAfterRun enforces commit-time auth/root checks, transient read retries, user steers, interleaved runs, and boundWorkspaceRoot before provider turn start",
  () => {
    const projectId = ProjectId.make("project:thread-management:r5-guards");
    const threadId = ThreadId.make("thread:thread-management:r5-guards");
    const activeSessionId = AuthSessionId.make("session-r5-live");
    let revokedAt: DateTime.Utc | null = null;
    let failAuthReadOnce = false;
    let revokeOnSecondAuthRead = false;
    let onFirstAuthRead: (() => Effect.Effect<void>) | undefined;
    let authReadCount = 0;
    let openSessionCalls = 0;
    const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: codexInstanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () =>
        Effect.sync(() => {
          openSessionCalls += 1;
        }).pipe(Effect.andThen(Effect.die("Should never open provider session after root drift"))),
    };

    const layer = makeLayer({
      adapters: [trackingAdapter],
      runEffectWorker: false,
      authSessions: Layer.succeed(AuthSessions.AuthSessionRepository, {
        getById: ({ sessionId }: { readonly sessionId: AuthSessionId }) =>
          Effect.gen(function* () {
            authReadCount += 1;
            if (failAuthReadOnce) {
              failAuthReadOnce = false;
              return yield* new PersistenceSqlError({
                operation: "AuthSessionRepository.getById",
                detail: "SQLITE_BUSY transient auth read",
              });
            }
            if (revokeOnSecondAuthRead && authReadCount === 2) {
              revokeOnSecondAuthRead = false;
              revokedAt = DateTime.makeUnsafe("2026-06-01T12:00:00.000Z");
            }
            if (onFirstAuthRead !== undefined && authReadCount === 1) {
              const hook = onFirstAuthRead;
              onFirstAuthRead = undefined;
              yield* hook();
            }
            return sessionId === activeSessionId
              ? Option.some({
                  sessionId,
                  subject: "tester",
                  scopes: [AuthOrchestrationOperateScope],
                  createdAt: DateTime.makeUnsafe("2026-06-01T00:00:00.000Z"),
                  expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
                  revokedAt,
                  lastConnectedAt: null,
                })
              : Option.none();
          }),
      } as unknown as AuthSessions.AuthSessionRepository["Service"]),
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const rootDirA = "/tmp/r5-shared-root-a";
      const rootDirB = "/tmp/r5-shared-root-b";

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R5 Shared Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R5 Guard Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Initial implementation run A",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      expect(r1.boundWorkspaceRoot).toBe(rootDirA);

      // Complete run A.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1:done`),
            type: "run.updated",
            threadId,
            runId: r1.id,
            occurredAt: now,
            payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // R5 P1-5: Revocation occurring AFTER planning pre-check and BEFORE commitCommand MUST be
      // rejected atomically inside EventSink.commitCommand with zero runs created!
      authReadCount = 0;
      revokeOnSecondAuthRead = true;
      const raceRevokeFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:race-revoke`),
          messageId: MessageId.make(`${threadId}:race-revoke`),
          text: "Should fail at commitCommand",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            implementationRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(raceRevokeFailure._tag).toBe("OrchestratorCommandPreviouslyRejectedError");
      expect(raceRevokeFailure.message).toContain(
        Orchestrator.REQUIRE_IDLE_AFTER_RUN_AUTH_MISMATCH_MARKER,
      );
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);
      revokedAt = null;

      // R5 P1-4a: Shared project workspaceRoot migrated AFTER dispatch pre-check and BEFORE
      // commitCommand MUST be rejected atomically inside EventSink.commitCommand!
      authReadCount = 0;
      onFirstAuthRead = () =>
        projects
          .apply({
            sequence: 2,
            eventId: EventId.make(`${projectId}:mid-plan-drift`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: nowIso,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.meta-updated",
            payload: {
              projectId,
              workspaceRoot: rootDirB,
              updatedAt: nowIso,
            },
          })
          .pipe(Effect.orDie);
      const midPlanRootDrift = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:race-root-drift`),
          messageId: MessageId.make(`${threadId}:race-root-drift`),
          text: "Should fail at commitCommand after root drift",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            implementationRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(midPlanRootDrift._tag).toBe("OrchestratorCommandPreviouslyRejectedError");
      expect(midPlanRootDrift.message).toContain(
        Orchestrator.REQUIRE_IDLE_AFTER_RUN_MISMATCH_MARKER,
      );
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);
      // Restore rootDirA for subsequent checks.
      yield* projects.apply({
        sequence: 3,
        eventId: EventId.make(`${projectId}:restore-root-a`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.meta-updated",
        payload: {
          projectId,
          workspaceRoot: rootDirA,
          updatedAt: nowIso,
        },
      });

      // R5 P2-1: Transient auth read error MUST return OrchestratorRequireIdleReadError WITHOUT
      // recording a permanent rejected receipt, so retrying the EXACT same commandId succeeds!
      const retryableCommandId = CommandId.make(`${threadId}:transient-read-retry`);
      const retryableMessageId = MessageId.make(`${threadId}:transient-read-retry`);
      failAuthReadOnce = true;
      const transientFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: retryableCommandId,
          messageId: retryableMessageId,
          text: "Retry after transient auth read failure",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            implementationRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(transientFailure._tag).toBe("OrchestratorRequireIdleReadError");
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);

      // Retrying the exact same commandId now succeeds!
      const retriedOk = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: retryableCommandId,
        messageId: retryableMessageId,
        text: "Retry after transient auth read failure",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r1.id,
          implementationRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedModelSelection: modelSelection,
          expectedAuthSessionId: activeSessionId,
        },
      });
      expect(retriedOk.delivery).toBe("started");
      const r2 = retriedOk.run;
      expect(r2.boundWorkspaceRoot).toBe(rootDirA);

      // R5 P1-2 (steer into run A): add a user steer message/turn item onto r2, mark r2 complete,
      // and verify requireIdleAfterRun refuses to auto-revise past a user-steered run!
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r2:user-steer-msg`),
            type: "message.updated",
            threadId,
            runId: r2.id,
            nodeId: r2.rootNodeId!,
            providerInstanceId: codexInstanceId,
            occurredAt: now,
            payload: {
              id: MessageId.make(`${threadId}:r2:user-steer`),
              threadId,
              runId: r2.id,
              nodeId: r2.rootNodeId!,
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text: "Actually please do X instead",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make(`${threadId}:r2:done`),
            type: "run.updated",
            threadId,
            runId: r2.id,
            occurredAt: now,
            payload: { ...r2, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      const steerRejected = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:after-steer`),
          messageId: MessageId.make(`${threadId}:after-steer`),
          text: "Should refuse after user steer into r2",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r2.id,
            implementationRunId: r2.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(steerRejected._tag).toBe("OrchestratorRequireIdleMismatchError");

      // R5 P1-2 (interleaved independent user run U between A and A's delegated wake W):
      // r3 (A) -> r4 (U, user run) -> r5 (W, delegated completion wake of r3) -> MUST refuse!
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r3`),
        threadId,
        messageId: MessageId.make(`${threadId}:m3`),
        text: "Run A",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r3 = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      const wakeMsgId5 = MessageId.make(`${threadId}:m5-wake`);
      const childTaskId1 = NodeId.make(`${threadId}:child-task`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r3:done`),
            type: "run.updated",
            threadId,
            runId: r3.id,
            occurredAt: now,
            payload: {
              ...r3,
              status: "completed",
              startedAt: now,
              completedAt: now,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: {
                  generation: 1,
                  messageId: wakeMsgId5,
                  taskIds: [childTaskId1],
                },
              },
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r4-user`),
        threadId,
        messageId: MessageId.make(`${threadId}:m4-user`),
        text: "Independent user run U",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r4User = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r4:done`),
            type: "run.updated",
            threadId,
            runId: r4User.id,
            occurredAt: now,
            payload: { ...r4User, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r5-wake`),
        threadId,
        messageId: wakeMsgId5,
        text: "Delegated wake W of r3",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        delegatedCompletion: {
          parentRunId: r3.id,
          generation: 1,
          taskIds: [childTaskId1],
        },
        createdBy: "agent",
        creationSource: "server",
      });
      const r5Wake = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r3:delivery-settled`),
            type: "run.updated",
            threadId,
            runId: r3.id,
            occurredAt: now,
            payload: {
              ...r3,
              status: "completed",
              startedAt: now,
              completedAt: now,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: null,
              },
            },
          },
          {
            id: EventId.make(`${threadId}:r5:done`),
            type: "run.updated",
            threadId,
            runId: r5Wake.id,
            occurredAt: now,
            payload: { ...r5Wake, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      const interleavedRejected = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`${threadId}:after-interleaved`),
          messageId: MessageId.make(`${threadId}:after-interleaved`),
          text: "Should refuse when U ran between A and W",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r5Wake.id,
            implementationRunId: r3.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedModelSelection: modelSelection,
            expectedAuthSessionId: activeSessionId,
          },
        }),
      );
      expect(interleavedRejected._tag).toBe("OrchestratorRequireIdleMismatchError");

      // Clean A -> W (no interleaved U) MUST still be allowed!
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r6-clean-a`),
        threadId,
        messageId: MessageId.make(`${threadId}:m6-clean-a`),
        text: "Clean run A2",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r6CleanA = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      const wakeMsgId7 = MessageId.make(`${threadId}:m7-clean-w`);
      const childTaskId2 = NodeId.make(`${threadId}:child-task-2`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r6:done`),
            type: "run.updated",
            threadId,
            runId: r6CleanA.id,
            occurredAt: now,
            payload: {
              ...r6CleanA,
              status: "completed",
              startedAt: now,
              completedAt: now,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: {
                  generation: 1,
                  messageId: wakeMsgId7,
                  taskIds: [childTaskId2],
                },
              },
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r7-clean-w`),
        threadId,
        messageId: wakeMsgId7,
        text: "Clean delegated wake W2 of r6",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        delegatedCompletion: {
          parentRunId: r6CleanA.id,
          generation: 1,
          taskIds: [childTaskId2],
        },
        createdBy: "agent",
        creationSource: "server",
      });
      const r7CleanW = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r6:delivery-settled`),
            type: "run.updated",
            threadId,
            runId: r6CleanA.id,
            occurredAt: now,
            payload: {
              ...r6CleanA,
              status: "completed",
              startedAt: now,
              completedAt: now,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: null,
              },
            },
          },
          {
            id: EventId.make(`${threadId}:r7:done`),
            type: "run.updated",
            threadId,
            runId: r7CleanW.id,
            occurredAt: now,
            payload: { ...r7CleanW, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      // A provider wake can finish work begun by a delegated completion on the same thread.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r8-background`),
        threadId,
        messageId: MessageId.make(`${threadId}:m8-background`),
        text: "Background activity updated",
        notification: {
          source: { kind: "background_task" },
          sourceRunId: r7CleanW.id,
          outcome: "updated",
          summary: "Background activity updated",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      const r8 = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r8:done`),
            type: "run.updated",
            threadId,
            runId: r8.id,
            occurredAt: now,
            payload: { ...r8, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      const settled = yield* threads.waitForThread({
        projectId,
        threadId,
        runId: r6CleanA.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: 1000,
      });
      expect(settled.resultRun?.id).toBe(r8.id);
      const cleanWakeOk = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:after-clean-wake`),
        messageId: MessageId.make(`${threadId}:after-clean-wake`),
        text: "Clean wake auto-revise allowed",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r8.id,
          implementationRunId: r6CleanA.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedModelSelection: modelSelection,
          expectedAuthSessionId: activeSessionId,
        },
      });
      expect(cleanWakeOk.delivery).toBe("started");
      expect(cleanWakeOk.run.boundWorkspaceRoot).toBe(rootDirA);

      // R5 P1-4b: Migrate project.workspaceRoot from rootDirA -> rootDirB AFTER command accepted,
      // and verify starting the provider turn aborts BEFORE openSession is ever invoked!
      yield* projects.apply({
        sequence: 4,
        eventId: EventId.make(`${projectId}:repaired`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.meta-updated",
        payload: {
          projectId,
          workspaceRoot: rootDirB,
          updatedAt: nowIso,
        },
      });
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      // Drain the queued provider-turn.start effect for cleanWakeOk.run.id through real ProviderTurnStartService.
      yield* worker.drain(20);
      expect(openSessionCalls).toBe(0);
      const driftedRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === cleanWakeOk.run.id,
      );
      expect(driftedRun?.status).toBe("failed");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "aborts provider turn start before restore/setup when a shared-root run switches to a worktree before start",
  () => {
    const projectId = ProjectId.make("project:thread-management:r6-p1-1a");
    const threadId = ThreadId.make("thread:thread-management:r6-p1-1a");
    const rootDirA = "/tmp/r6-p1-1a-shared-root-a";
    const worktreeW = "/tmp/r6-p1-1a-worktree-w";
    let openSessionCalls = 0;
    let pendingSetupCalls = 0;
    let setupScriptCalls = 0;
    const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: codexInstanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () =>
        Effect.sync(() => {
          openSessionCalls += 1;
        }).pipe(
          Effect.andThen(Effect.die("Should never open provider session after workspace drift")),
        ),
    };

    const layer = makeLayer({
      adapters: [trackingAdapter],
      runEffectWorker: false,
      worktreeSetup: {
        pending: () =>
          Effect.sync(() => {
            pendingSetupCalls += 1;
            return undefined;
          }),
        run: () =>
          Effect.sync(() => {
            setupScriptCalls += 1;
            return { status: "no-script" as const };
          }),
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R6 P1-1a Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R6 P1-1a Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Run bound to shared root A",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const startedRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      expect(startedRun.boundWorktreePath).toBeNull();
      expect(startedRun.boundWorkspaceRoot).toBe(rootDirA);

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`${threadId}:switch-to-worktree`),
        threadId,
        worktreePath: worktreeW,
        branch: "feat/r6-p1-1a",
      });
      expect((yield* orchestrator.getThreadProjection(threadId)).thread.worktreePath).toBe(
        worktreeW,
      );

      yield* worker.drain(20);

      expect(openSessionCalls).toBe(0);
      expect(pendingSetupCalls).toBe(0);
      expect(setupScriptCalls).toBe(0);
      const finalProjection = yield* orchestrator.getThreadProjection(threadId);
      const driftedRun = finalProjection.runs.find((run) => run.id === startedRun.id);
      expect(driftedRun?.status).toBe("failed");
      const errorItem = finalProjection.turnItems.find(
        (item) => item.runId === startedRun.id && item.type === "error",
      );
      expect(errorItem?.title).toBe("Workspace directory changed before start");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "aborts provider turn start before restore/setup when a worktree run switches to the shared project root before start",
  () => {
    const projectId = ProjectId.make("project:thread-management:r6-p1-1b");
    const threadId = ThreadId.make("thread:thread-management:r6-p1-1b");
    const rootDirA = "/tmp/r6-p1-1b-shared-root-a";
    const worktreeW = "/tmp/r6-p1-1b-worktree-w";
    let openSessionCalls = 0;
    let pendingSetupCalls = 0;
    let setupScriptCalls = 0;
    const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: codexInstanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () =>
        Effect.sync(() => {
          openSessionCalls += 1;
        }).pipe(
          Effect.andThen(Effect.die("Should never open provider session after workspace drift")),
        ),
    };

    const layer = makeLayer({
      adapters: [trackingAdapter],
      runEffectWorker: false,
      // Ensures resolvedRuntimePolicy.cwd equals boundWorkspaceRoot (rootDirA) after switching to root.
      runtimePolicyOverride: { cwd: rootDirA },
      worktreeSetup: {
        pending: () =>
          Effect.sync(() => {
            pendingSetupCalls += 1;
            return undefined;
          }),
        run: () =>
          Effect.sync(() => {
            setupScriptCalls += 1;
            return { status: "no-script" as const };
          }),
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R6 P1-1b Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R6 P1-1b Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feat/r6-p1-1b",
        worktreePath: worktreeW,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Run bound to worktree W",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const startedRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      expect(startedRun.boundWorktreePath).toBe(worktreeW);
      expect(startedRun.boundWorkspaceRoot).toBe(rootDirA);

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`${threadId}:switch-to-root`),
        threadId,
        worktreePath: null,
        branch: null,
      });
      expect((yield* orchestrator.getThreadProjection(threadId)).thread.worktreePath).toBeNull();

      yield* worker.drain(20);

      expect(openSessionCalls).toBe(0);
      expect(pendingSetupCalls).toBe(0);
      expect(setupScriptCalls).toBe(0);
      const finalProjection = yield* orchestrator.getThreadProjection(threadId);
      const driftedRun = finalProjection.runs.find((run) => run.id === startedRun.id);
      expect(driftedRun?.status).toBe("failed");
      const errorItem = finalProjection.turnItems.find(
        (item) => item.runId === startedRun.id && item.type === "error",
      );
      expect(errorItem?.title).toBe("Workspace directory changed before start");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "aborts provider turn start when requireIdleAfterRun runtimeMode drifts before start",
  () => {
    const projectId = ProjectId.make("project:thread-management:r6-p1-3a");
    const threadId = ThreadId.make("thread:thread-management:r6-p1-3a");
    const rootDirA = "/tmp/r6-p1-3a-shared-root-a";
    let openSessionCalls = 0;
    let pendingSetupCalls = 0;
    let setupScriptCalls = 0;
    const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: codexInstanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () =>
        Effect.sync(() => {
          openSessionCalls += 1;
        }).pipe(Effect.andThen(Effect.die("Should never open provider session after mode drift"))),
    };

    const layer = makeLayer({
      adapters: [trackingAdapter],
      runEffectWorker: false,
      runtimePolicyOverride: { cwd: rootDirA },
      worktreeSetup: {
        pending: () =>
          Effect.sync(() => {
            pendingSetupCalls += 1;
            return undefined;
          }),
        run: () =>
          Effect.sync(() => {
            setupScriptCalls += 1;
            return { status: "no-script" as const };
          }),
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R6 P1-3a Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R6 P1-3a Thread",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Initial implementation run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1:done`),
            type: "run.updated",
            threadId,
            runId: r1.id,
            occurredAt: now,
            payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      const accepted = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:auto-revise`),
        messageId: MessageId.make(`${threadId}:auto-revise`),
        text: "Auto-revise under approval-required",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r1.id,
          implementationRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "approval-required",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedAuthSessionId: revisionSessionId,
          expectedModelSelection: modelSelection,
        },
      });
      expect(accepted.delivery).toBe("started");
      expect(accepted.run.expectedRuntimeMode).toBe("approval-required");
      expect(accepted.run.expectedInteractionMode).toBe("default");

      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`${threadId}:raise-runtime-mode`),
        threadId,
        runtimeMode: "full-access",
      });
      expect((yield* orchestrator.getThreadProjection(threadId)).thread.runtimeMode).toBe(
        "full-access",
      );

      yield* worker.drain(20);

      expect(openSessionCalls).toBe(0);
      expect(pendingSetupCalls).toBe(0);
      expect(setupScriptCalls).toBe(0);
      const finalProjection = yield* orchestrator.getThreadProjection(threadId);
      const driftedRun = finalProjection.runs.find((run) => run.id === accepted.run.id);
      expect(driftedRun?.status).toBe("failed");
      const errorItem = finalProjection.turnItems.find(
        (item) => item.runId === accepted.run.id && item.type === "error",
      );
      expect(errorItem?.title).toBe("Execution mode changed before start");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "aborts provider turn start when requireIdleAfterRun interactionMode drifts before start",
  () => {
    const projectId = ProjectId.make("project:thread-management:r6-p1-3b");
    const threadId = ThreadId.make("thread:thread-management:r6-p1-3b");
    const rootDirA = "/tmp/r6-p1-3b-shared-root-a";
    let openSessionCalls = 0;
    let pendingSetupCalls = 0;
    let setupScriptCalls = 0;
    const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: codexInstanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () =>
        Effect.sync(() => {
          openSessionCalls += 1;
        }).pipe(Effect.andThen(Effect.die("Should never open provider session after mode drift"))),
    };

    const layer = makeLayer({
      adapters: [trackingAdapter],
      runEffectWorker: false,
      runtimePolicyOverride: { cwd: rootDirA },
      worktreeSetup: {
        pending: () =>
          Effect.sync(() => {
            pendingSetupCalls += 1;
            return undefined;
          }),
        run: () =>
          Effect.sync(() => {
            setupScriptCalls += 1;
            return { status: "no-script" as const };
          }),
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R6 P1-3b Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R6 P1-3b Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Initial implementation run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1:done`),
            type: "run.updated",
            threadId,
            runId: r1.id,
            occurredAt: now,
            payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      const accepted = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:auto-revise`),
        messageId: MessageId.make(`${threadId}:auto-revise`),
        text: "Auto-revise under default interaction mode",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r1.id,
          implementationRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedAuthSessionId: revisionSessionId,
          expectedModelSelection: modelSelection,
        },
      });
      expect(accepted.delivery).toBe("started");
      expect(accepted.run.expectedRuntimeMode).toBe("full-access");
      expect(accepted.run.expectedInteractionMode).toBe("default");

      yield* orchestrator.dispatch({
        type: "thread.interaction-mode.set",
        commandId: CommandId.make(`${threadId}:switch-interaction-mode`),
        threadId,
        interactionMode: "plan",
      });
      expect((yield* orchestrator.getThreadProjection(threadId)).thread.interactionMode).toBe(
        "plan",
      );

      yield* worker.drain(20);

      expect(openSessionCalls).toBe(0);
      expect(pendingSetupCalls).toBe(0);
      expect(setupScriptCalls).toBe(0);
      const finalProjection = yield* orchestrator.getThreadProjection(threadId);
      const driftedRun = finalProjection.runs.find((run) => run.id === accepted.run.id);
      expect(driftedRun?.status).toBe("failed");
      const errorItem = finalProjection.turnItems.find(
        (item) => item.runId === accepted.run.id && item.type === "error",
      );
      expect(errorItem?.title).toBe("Execution mode changed before start");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "returns OrchestratorRequireIdleReadError without recording a rejected receipt when resolveCheckpointCwd hits a transient project read failure",
  () => {
    const projectId = ProjectId.make("project:thread-management:r6-p2-1");
    const threadId = ThreadId.make("thread:thread-management:r6-p2-1");
    const rootDirA = "/tmp/r6-p2-1-shared-root-a";
    let injectSecondReadFailure = false;
    let projectReadCount = 0;

    const layerDb = SqlitePersistence.layerMemory;
    const layerSettings = ServerSettings.layerTest();
    const layerCoreBase = ProviderReplayHarness.layerWithRegistry(
      { name: "thread-management-r6-p2-1" },
      ProviderAdapterRegistry.layerFromAdapters([makeStubAdapter(codexInstanceId)]),
      {
        databaseLayer: layerDb,
        runEffectWorker: false,
      },
    );
    const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
    const layerProjectsBase = ProjectStore.layer.pipe(Layer.provide(layerDb));
    const layerProjects = Layer.effect(
      ProjectStore.ProjectStoreV2,
      Effect.map(ProjectStore.ProjectStoreV2, (real) =>
        ProjectStore.ProjectStoreV2.of({
          ...real,
          get: (targetProjectId, options) =>
            Effect.gen(function* () {
              if (injectSecondReadFailure && targetProjectId === projectId) {
                projectReadCount += 1;
                if (projectReadCount === 2) {
                  injectSecondReadFailure = false;
                  return yield* new ProjectStore.ProjectStoreV2Error({
                    operation: "get",
                    cause: new PersistenceSqlError({
                      operation: "ProjectStoreV2.get",
                      detail: "SQLITE_BUSY transient project read",
                    }),
                  });
                }
              }
              return yield* real.get(targetProjectId, options);
            }),
        }),
      ),
    ).pipe(Layer.provide(layerProjectsBase));
    const layerWorkspaceFolders = Layer.succeed(
      WorkspaceFolders.WorkspaceFolders,
      WorkspaceFolders.WorkspaceFolders.of({
        forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
        submodules: () => Effect.succeed([]),
        list: () => Effect.succeed({ folders: [] }),
        scan: () =>
          Effect.succeed({
            workspaceRoot: rootDirA,
            isGitRepository: false,
            codeWorkspaceFile: null,
            folders: [],
          }),
      }),
    );
    const layerRuntimePolicy = Layer.fresh(RuntimePolicy.layerFromProjectStore).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerProjects,
          ProviderInstanceRegistry.layerEmpty,
          layerSettings,
          layerWorkspaceFolders,
          AgentSourceControlEnvironment.layerNone,
        ),
      ),
    );
    const layerIdAllocator = IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer));
    const layerCheckpointService = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          CheckpointStore.layer.pipe(
            Layer.provide(VcsDriverRegistry.layer),
            Layer.provide(VcsProcess.layer),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          layerIdAllocator,
          layerWorkspaceFolders,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    );
    const layerOrchestrator = Layer.fresh(Orchestrator.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerCoreBase,
          layerReceipts,
          layerProjects,
          revisionSessions(),
          layerRuntimePolicy,
          layerSettings,
          layerIdAllocator,
          layerCheckpointService,
          CommandPolicy.layer,
          ContextHandoffService.layer.pipe(
            Layer.provide(layerIdAllocator),
            Layer.provide(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-management-r6-" }),
            ),
            Layer.provide(NodeServices.layer),
          ),
          ProviderSwitchService.layer.pipe(Layer.provide(layerCoreBase)),
          ThreadForkService.layer,
          TaskFolderStore.layer.pipe(Layer.provide(Layer.mergeAll(layerDb, NodeServices.layer))),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    );
    const layerMgmt = Layer.fresh(ThreadManagementService.layer).pipe(
      Layer.provide(Layer.mergeAll(layerCoreBase, layerOrchestrator, layerReceipts, layerSettings)),
    );
    const layer = Layer.mergeAll(
      layerCoreBase,
      layerOrchestrator,
      layerReceipts,
      layerProjects,
      layerSettings,
      layerMgmt,
    );

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);

      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make(`${projectId}:created`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: nowIso,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "R6 P2-1 Project",
          workspaceRoot: rootDirA,
          defaultModelSelection: null,
          scripts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "R6 P2-1 Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:r1`),
        threadId,
        messageId: MessageId.make(`${threadId}:m1`),
        text: "Initial implementation run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:r1:done`),
            type: "run.updated",
            threadId,
            runId: r1.id,
            occurredAt: now,
            payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      const retryableCommandId = CommandId.make(`${threadId}:checkpoint-cwd-read-retry`);
      const retryableMessageId = MessageId.make(`${threadId}:checkpoint-cwd-read-retry`);
      projectReadCount = 0;
      injectSecondReadFailure = true;

      const transientFailure = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: retryableCommandId,
          messageId: retryableMessageId,
          text: "Auto-revise with transient resolveCheckpointCwd project read error",
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
          requireIdleAfterRun: {
            afterRunId: r1.id,
            implementationRunId: r1.id,
            expectedProjectId: projectId,
            expectedRuntimeMode: "full-access",
            expectedInteractionMode: "default",
            expectedWorktreePath: null,
            expectedWorkspaceRoot: rootDirA,
            expectedAuthSessionId: revisionSessionId,
            expectedModelSelection: modelSelection,
          },
        }),
      );
      expect(projectReadCount).toBe(2);
      expect(transientFailure._tag).toBe("OrchestratorRequireIdleReadError");
      expect(Option.isNone(yield* receipts.getByCommandId(retryableCommandId))).toBe(true);
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);

      const retriedOk = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: retryableCommandId,
        messageId: retryableMessageId,
        text: "Auto-revise with transient resolveCheckpointCwd project read error",
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
        requireIdleAfterRun: {
          afterRunId: r1.id,
          implementationRunId: r1.id,
          expectedProjectId: projectId,
          expectedRuntimeMode: "full-access",
          expectedInteractionMode: "default",
          expectedWorktreePath: null,
          expectedWorkspaceRoot: rootDirA,
          expectedAuthSessionId: revisionSessionId,
          expectedModelSelection: modelSelection,
        },
      });
      expect(retriedOk.delivery).toBe("started");
      expect(retriedOk.run.boundWorktreePath).toBeNull();
      expect(retriedOk.run.boundWorkspaceRoot).toBe(rootDirA);
      expect(retriedOk.run.expectedRuntimeMode).toBe("full-access");
      expect(retriedOk.run.expectedInteractionMode).toBe("default");
      const acceptedReceipt = yield* receipts.getByCommandId(retryableCommandId);
      expect(Option.isSome(acceptedReceipt)).toBe(true);
      if (Option.isSome(acceptedReceipt)) {
        expect(acceptedReceipt.value.status).toBe("accepted");
      }
    }).pipe(Effect.provide(layer));
  },
);

const makePausingAdapter = (input: {
  readonly onOpenSession?: () => Effect.Effect<void>;
  readonly onEnsureThread?: () => Effect.Effect<void>;
  readonly onStartTurn: () => void;
}): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId: codexInstanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: (openInput) =>
    Effect.gen(function* () {
      if (input.onOpenSession !== undefined) {
        yield* input.onOpenSession();
      }
      const now = yield* DateTime.now;
      const session: ProviderAdapter.ProviderAdapterSessionRuntime = {
        instanceId: codexInstanceId,
        driver,
        providerSessionId: openInput.providerSessionId,
        providerSession: {
          id: openInput.providerSessionId,
          driver,
          providerInstanceId: codexInstanceId,
          status: "ready",
          cwd: openInput.runtimePolicy.cwd ?? process.cwd(),
          model: openInput.modelSelection.model,
          capabilities: CodexProviderCapabilities,
          extensionStatuses: [],
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
        events: Stream.never,
        ensureThread: ({ existingProviderThread }) =>
          Effect.gen(function* () {
            if (input.onEnsureThread !== undefined) {
              yield* input.onEnsureThread();
            }
            const updatedAt = yield* DateTime.now;
            return {
              ...existingProviderThread!,
              nativeThreadRef: {
                driver,
                nativeId: "native-r7-thread-1",
                strength: "strong" as const,
              },
              status: "idle" as const,
              updatedAt,
            };
          }),
        resumeThread: () => Effect.die("unexpected resumeThread in R7 test"),
        startTurn: () => Effect.sync(input.onStartTurn),
        steerTurn: () => Effect.die("unexpected steerTurn in R7 test"),
        interruptTurn: () => Effect.die("unexpected interruptTurn in R7 test"),
        respondToRuntimeRequest: () => Effect.die("unexpected respondToRuntimeRequest in R7 test"),
        readThreadSnapshot: () => Effect.die("unexpected readThreadSnapshot in R7 test"),
        rollbackThread: () => Effect.die("unexpected rollbackThread in R7 test"),
        forkThread: () => Effect.die("unexpected forkThread in R7 test"),
      };
      return session;
    }),
});

it.effect.each([
  { at: "open", change: "interaction", title: "Execution mode" },
  { at: "open", change: "runtime", title: "Execution mode" },
  { at: "ensure", change: "interaction", title: "Execution mode" },
  { at: "commit", change: "revoke", title: "Authorization" },
  { at: "commit", change: "expire", title: "Authorization" },
  { at: "commit", change: "scope", title: "Authorization" },
  { at: "commit", change: "delete", title: "Authorization" },
  { at: "commit", change: "model", title: "Model selection" },
  { at: "commit", change: "empty", title: "Workspace directory" },
  { at: "commit", change: "node_modules", title: "Workspace directory" },
  { at: "commit", change: ".next", title: "Workspace directory" },
  { at: "commit", change: "pending", title: "Workspace directory" },
  { at: "ensure", change: "revoke", title: "Authorization" },
  { at: "ensure", change: "model", title: "Model selection" },
  { at: "running", change: "revoke", title: "Authorization" },
  { at: "handoff", change: "revoke", title: "Authorization" },
  { at: "commit", change: "projection retry then revoke", title: "Authorization" },
  { at: "commit", change: "queue read retry then revoke", title: "Authorization" },
  { at: "commit", change: "missing authorization", title: "Authorization" },
  { at: "commit", change: "project moved", title: "Workspace directory" },
  { at: "dispatch", change: "project moved", title: "Workspace directory" },
  { at: "start", change: "manual restart", title: "Valid worktree" },
] as const)("checks auto-revision binding for $change at $at", ({ at, change, title }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDirA = yield* fs.makeTempDirectoryScoped({ prefix: "t3-binding-" });
      const projectId = ProjectId.make("project:thread-management:binding");
      const threadId = ThreadId.make("thread:thread-management:binding");
      const runtimeMode = change === "runtime" ? "approval-required" : "full-access";
      const worktreePath =
        title === "Workspace directory" || at === "start" ? path.join(rootDirA, "worktree") : null;
      if (worktreePath !== null) {
        yield* fs.makeDirectory(worktreePath);
        yield* fs.makeDirectory(path.join(worktreePath, ".git"));
      }
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const pause = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      let openSessionCalls = 0;
      let ensureThreadCalls = 0;
      let startTurnCalls = 0;
      let setupCalls = 0;
      let failProjection = false;
      const adapter = makePausingAdapter({
        onOpenSession: () => {
          openSessionCalls += 1;
          return at === "open" ? pause : Effect.void;
        },
        onEnsureThread: () => {
          ensureThreadCalls += 1;
          return at === "ensure" ? pause : Effect.void;
        },
        onStartTurn: () => {
          startTurnCalls += 1;
        },
      });
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const layer = makeLayer({
        adapters: [adapter],
        authSessions: revisionSessions(at === "running" ? 1 : at === "handoff" ? 3 : undefined),
        runtimePolicyOverride: { cwd: worktreePath ?? rootDirA },
        wrapProjectionStore: (store) => ({
          ...store,
          getThreadRecords: (tid, sections, filter) =>
            failProjection &&
            (change === "queue read retry then revoke"
              ? filter?.turnItemStatuses?.includes("pending") === true &&
                sections.length === 1 &&
                sections[0] === "turnItems"
              : filter?.omitSettledLeafNodes === true &&
                sections.some((field) => field === "attempts"))
              ? Effect.fail(
                  new ProjectionStore.ProjectionStoreReadError({
                    threadId: tid,
                    cause: new Error("SQLITE_BUSY"),
                  }),
                )
              : store.getThreadRecords(tid, sections, filter),
        }),
        worktreeSetup: {
          pending: () =>
            Effect.succeed(
              change === "pending" && worktreePath !== null
                ? {
                    worktreePath,
                    project: {
                      id: projectId,
                      title: "Workspace",
                      workspaceRoot: rootDirA,
                      defaultModelSelection: null,
                      scripts: [],
                      createdAt: nowIso,
                      updatedAt: nowIso,
                      deletedAt: null,
                    },
                  }
                : undefined,
            ),
          run: () =>
            Effect.sync(() => {
              setupCalls += 1;
              return { status: "no-script" as const };
            }),
        },
      });
      return yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

        yield* projects.apply({
          sequence: 1,
          eventId: EventId.make(`${projectId}:created`),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: nowIso,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Binding Project",
            workspaceRoot: rootDirA,
            defaultModelSelection: null,
            scripts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId,
          title: "Binding Thread",
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          branch: worktreePath === null ? null : "feat/test",
          worktreePath,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:r1`),
          threadId,
          messageId: MessageId.make(`${threadId}:m1`),
          text: "Initial implementation run",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:r1:done`),
              type: "run.updated",
              threadId,
              runId: r1.id,
              occurredAt: now,
              payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
            },
          ],
        });
        yield* worker.drain(20);
        const sql = yield* SqlClient.SqlClient;
        const sessions = yield* AuthSessions.AuthSessionRepository;
        const commandId = CommandId.make(`${threadId}:auto-revise`);
        const send = () =>
          threads.sendToThread({
            projectId,
            threadId,
            commandId,
            messageId: MessageId.make(`${threadId}:auto-revise`),
            text: "Auto-revise",
            attachments: [],
            mode: "auto",
            createdBy: "system",
            creationSource: "server",
            requireIdleAfterRun: {
              afterRunId: r1.id,
              implementationRunId: r1.id,
              expectedProjectId: projectId,
              expectedRuntimeMode: runtimeMode,
              expectedInteractionMode: "default",
              expectedWorktreePath: worktreePath,
              expectedWorkspaceRoot: rootDirA,
              expectedAuthSessionId: revisionSessionId,
              expectedModelSelection: modelSelection,
            },
          });
        const migrateRoot = sql`UPDATE projection_projects SET workspace_root = ${path.join(rootDirA, "moved")} WHERE project_id = ${projectId}`;
        if (at === "dispatch") {
          yield* migrateRoot;
          const failure = yield* Effect.flip(send());
          expect(failure._tag).toBe("OrchestratorRequireIdleMismatchError");
          expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);
          return;
        }
        if (
          change === "projection retry then revoke" ||
          change === "queue read retry then revoke"
        ) {
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          failProjection = true;
          const error = yield* Effect.flip(send());
          failProjection = false;
          expect(error._tag).toBe("OrchestratorProjectionError");
          expect(Option.isNone(yield* receipts.getByCommandId(commandId))).toBe(true);
        }
        const accepted = yield* send();
        expect(accepted.delivery).toBe("started");
        const authKey = STAGE_REVISION_RUN_AUTH_PREFIX + accepted.run.id;
        const privateAuth = yield* sql<{
          value_json: string;
        }>`SELECT value_json FROM workflow_store WHERE key = ${authKey}`;
        expect(privateAuth[0]?.value_json).toContain(revisionSessionId);
        expect(JSON.stringify(accepted.run)).not.toContain(revisionSessionId);
        if (at === "start") {
          expect((yield* send()).run.id).toBe(accepted.run.id);
          expect(yield* worker.runOnce({ lane: "turns" })).toBe(true);
          expect(startTurnCalls).toBe(1);
          expect(setupCalls).toBe(0);
          const running = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.id === accepted.run.id,
          )!;
          expect(running.status).toBe("running");
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}:running-turn`),
                type: "provider-turn.updated",
                threadId,
                runId: running.id,
                occurredAt: now,
                payload: {
                  id: ProviderTurnId.make(`${threadId}:turn`),
                  providerThreadId: running.providerThreadId!,
                  nodeId: running.rootNodeId!,
                  runAttemptId: running.activeAttemptId,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              },
            ],
          });
          yield* sessions.revoke({ sessionId: revisionSessionId, revokedAt: now });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make(`${threadId}:manual-restart`),
            messageId: MessageId.make(`${threadId}:manual-restart`),
            text: "Take over",
            attachments: [],
            dispatchMode: { type: "restart_active", targetRunId: running.id },
            createdBy: "user",
            creationSource: "web",
          });
          const restarted = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.id === running.id,
          )!;
          expect(restarted.activeAttemptId).not.toBe(running.activeAttemptId);
          expect(restarted.expectedRuntimeMode).toBeUndefined();
          expect(restarted.expectedInteractionMode).toBeUndefined();
          expect(yield* sql`SELECT 1 FROM workflow_store WHERE key = ${authKey}`).toHaveLength(0);
          return;
        }
        const pausedWorker =
          at === "ensure" || at === "open"
            ? yield* worker.runOnce({ lane: "turns" }).pipe(Effect.forkChild)
            : undefined;
        if (pausedWorker !== undefined) yield* Deferred.await(entered);
        if (change === "interaction") {
          yield* orchestrator.dispatch({
            type: "thread.interaction-mode.set",
            commandId: CommandId.make(`${threadId}:interaction`),
            threadId,
            interactionMode: "plan",
          });
        } else if (change === "runtime") {
          yield* orchestrator.dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make(`${threadId}:runtime`),
            threadId,
            runtimeMode: "full-access",
          });
        } else if (change === "model") {
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`${threadId}:model`),
            threadId,
            modelSelection: { ...modelSelection, model: "gpt-6" },
          });
        } else if (change === "expire") {
          yield* sql`UPDATE auth_sessions SET expires_at = ${nowIso} WHERE session_id = ${revisionSessionId}`;
        } else if (change === "scope") {
          yield* sql`UPDATE auth_sessions SET scopes = '[]' WHERE session_id = ${revisionSessionId}`;
        } else if (change === "delete") {
          yield* sql`DELETE FROM auth_sessions WHERE session_id = ${revisionSessionId}`;
        } else if (change === "missing authorization") {
          yield* sql`DELETE FROM workflow_store WHERE key = ${authKey}`;
        } else if (change === "project moved") {
          yield* migrateRoot;
        } else if (worktreePath !== null) {
          if (change !== "pending")
            yield* fs.remove(path.join(worktreePath, ".git"), { recursive: true });
          if (change === "node_modules" || change === ".next")
            yield* fs.makeDirectory(path.join(worktreePath, change));
        } else if (at !== "running" && at !== "handoff") {
          yield* sessions.revoke({ sessionId: revisionSessionId, revokedAt: now });
        }
        if (pausedWorker !== undefined) {
          yield* Deferred.succeed(release, undefined);
          expect(yield* Fiber.join(pausedWorker)).toBe(true);
        } else {
          expect(yield* worker.runOnce({ lane: "turns" })).toBe(true);
        }
        expect(openSessionCalls).toBe(at === "commit" ? 0 : 1);
        expect(ensureThreadCalls).toBe(at === "commit" || at === "open" ? 0 : 1);
        expect(startTurnCalls).toBe(0);
        expect(setupCalls).toBe(0);
        if (worktreePath !== null) {
          expect(yield* fs.exists(path.join(worktreePath, ".git"))).toBe(
            change === "pending" || change === "project moved",
          );
          if (change === "node_modules" || change === ".next")
            expect(yield* fs.exists(path.join(worktreePath, change))).toBe(true);
        }
        const finalProjection = yield* orchestrator.getThreadProjection(threadId);
        expect(finalProjection.runs).toHaveLength(2);
        const driftedRun = finalProjection.runs.find((run) => run.id === accepted.run.id);
        expect(driftedRun?.status).toBe("failed");
        if (at === "running" || at === "handoff") {
          expect(driftedRun?.startedAt).not.toBeNull();
          expect(
            finalProjection.providerThreads.find(
              (thread) => thread.id === driftedRun?.providerThreadId,
            )?.status,
          ).toBe("idle");
        } else {
          expect(driftedRun?.startedAt).toBeNull();
        }
        const errorItem = finalProjection.turnItems.find(
          (item) => item.runId === accepted.run.id && item.type === "error",
        );
        expect(errorItem?.title).toBe(`${title} changed before start`);
        expect(yield* sql`SELECT 1 FROM workflow_store WHERE key = ${authKey}`).toHaveLength(0);
      }).pipe(Effect.provide(layer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "aborts before worktree restore/setup when a bound worktree is deleted and the project workspaceRoot migrates A -> B",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootDirA = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r7-p1-2-root-a-" });
        const rootDirB = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r7-p1-2-root-b-" });
        const worktreeParent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r7-p1-2-wt-" });
        const worktreeW = path.join(worktreeParent, "worktree-w");
        yield* fs.makeDirectory(worktreeW, { recursive: true });
        const projectId = ProjectId.make("project:thread-management:r7-p1-2");
        const threadId = ThreadId.make("thread:thread-management:r7-p1-2");
        let openSessionCalls = 0;
        let pendingSetupCalls = 0;
        let setupScriptCalls = 0;
        const trackingAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
          instanceId: codexInstanceId,
          driver,
          getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: () =>
            Effect.sync(() => {
              openSessionCalls += 1;
            }).pipe(
              Effect.andThen(Effect.die("Should never open provider session after root migration")),
            ),
        };
        const layer = makeLayer({
          adapters: [trackingAdapter],
          runEffectWorker: false,
          worktreeSetup: {
            pending: () =>
              Effect.sync(() => {
                pendingSetupCalls += 1;
                return undefined;
              }),
            run: () =>
              Effect.sync(() => {
                setupScriptCalls += 1;
                return { status: "no-script" as const };
              }),
          },
        });

        return yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projects = yield* ProjectStore.ProjectStoreV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);

          yield* projects.apply({
            sequence: 1,
            eventId: EventId.make(`${projectId}:created`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: nowIso,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId,
              title: "R7 P1-2 Project",
              workspaceRoot: rootDirA,
              defaultModelSelection: null,
              scripts: [],
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`${threadId}:create`),
            threadId,
            projectId,
            title: "R7 P1-2 Thread",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "feat/r7-p1-2",
            worktreePath: worktreeW,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:r1`),
            threadId,
            messageId: MessageId.make(`${threadId}:m1`),
            text: "Run bound to worktree W under root A",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          const startedRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          expect(startedRun.boundWorktreePath).toBe(worktreeW);
          expect(startedRun.boundWorkspaceRoot).toBe(rootDirA);

          yield* fs.remove(worktreeW, { recursive: true });
          expect(yield* fs.exists(worktreeW)).toBe(false);
          yield* projects.apply({
            sequence: 2,
            eventId: EventId.make(`${projectId}:migrated`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: nowIso,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.meta-updated",
            payload: {
              projectId,
              workspaceRoot: rootDirB,
              updatedAt: nowIso,
            },
          });

          yield* worker.drain(20);

          expect(openSessionCalls).toBe(0);
          expect(pendingSetupCalls).toBe(0);
          expect(setupScriptCalls).toBe(0);
          expect(yield* fs.exists(worktreeW)).toBe(false);
          const finalProjection = yield* orchestrator.getThreadProjection(threadId);
          const driftedRun = finalProjection.runs.find((run) => run.id === startedRun.id);
          expect(driftedRun?.status).toBe("failed");
          const errorItem = finalProjection.turnItems.find(
            (item) => item.runId === startedRun.id && item.type === "error",
          );
          expect(errorItem?.title).toBe("Workspace directory changed before start");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "R9 P1-1 & P2-3: re-enqueues unstarted stage revision on crash recovery while refusing restart/usage-limit continuation for started stage revisions",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r9-recovery-" });
        const projectId = ProjectId.make("project:thread-management:r9-recovery");
        const threadId = ThreadId.make("thread:thread-management:r9-recovery");
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);
        let startTurnCalls = 0;
        const adapter = makePausingAdapter({
          onStartTurn: () => {
            startTurnCalls += 1;
          },
        });
        const layer = makeLayer({
          adapters: [adapter],
          runtimePolicyOverride: { cwd: rootDir },
        });

        return yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const projects = yield* ProjectStore.ProjectStoreV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sql = yield* SqlClient.SqlClient;

          yield* projects.apply({
            sequence: 1,
            eventId: EventId.make(`${projectId}:created`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: nowIso,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId,
              title: "R9 Recovery Project",
              workspaceRoot: rootDir,
              defaultModelSelection: null,
              scripts: [],
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`${threadId}:create`),
            threadId,
            projectId,
            title: "R9 Recovery Thread",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:r1`),
            threadId,
            messageId: MessageId.make(`${threadId}:m1`),
            text: "Initial run",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}:r1:done`),
                type: "run.updated",
                threadId,
                runId: r1.id,
                occurredAt: now,
                payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
          yield* worker.drain(20);

          // 1. P2-3: Unstarted accepted stage revision survives startup crash recovery via resend.
          const accepted = yield* threads.sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make(`${threadId}:auto-r1`),
            messageId: MessageId.make(`${threadId}:auto-r1`),
            text: "Auto-revise 1",
            attachments: [],
            mode: "auto",
            createdBy: "system",
            creationSource: "server",
            requireIdleAfterRun: {
              afterRunId: r1.id,
              implementationRunId: r1.id,
              expectedProjectId: projectId,
              expectedRuntimeMode: "full-access",
              expectedInteractionMode: "default",
              expectedWorktreePath: null,
              expectedWorkspaceRoot: rootDir,
              expectedAuthSessionId: revisionSessionId,
              expectedModelSelection: modelSelection,
            },
          });
          expect(accepted.delivery).toBe("started");
          const authKey = STAGE_REVISION_RUN_AUTH_PREFIX + accepted.run.id;

          yield* recovery.recover;
          const afterUnstartedRecover = yield* orchestrator.getThreadProjection(threadId);
          const resentRun = afterUnstartedRecover.runs.find((run) => run.id === accepted.run.id)!;
          expect(resentRun.status).toBe("starting");
          expect(yield* sql`SELECT 1 FROM workflow_store WHERE key = ${authKey}`).toHaveLength(1);
          const pendingResends = yield* outbox.listByCommandId(
            CommandId.make(`command:restart-resend:${accepted.run.id}`),
          );
          expect(pendingResends.some((e) => e.request.type === "provider-turn.start")).toBe(true);

          // Executing the re-enqueued effect starts the authorized turn cleanly.
          expect(yield* worker.runOnce({ lane: "turns" })).toBe(true);
          expect(startTurnCalls).toBe(1);

          // 2. P1-1a: Once running, startup recovery cancels it WITHOUT creating provider-runtime.continue.
          const running = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.id === accepted.run.id,
          )!;
          expect(running.status).toBe("running");
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}:r2:pturn`),
                type: "provider-turn.updated",
                threadId,
                runId: running.id,
                occurredAt: now,
                payload: {
                  id: ProviderTurnId.make(`${threadId}:r2:turn`),
                  providerThreadId: running.providerThreadId!,
                  nodeId: running.rootNodeId!,
                  runAttemptId: running.activeAttemptId,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              },
            ],
          });
          const recoveryState = yield* projections.getRuntimeRecoveryProjection(threadId);
          expect(restartContinuationRun(recoveryState, now)).toBeUndefined();
          yield* TestClock.adjust("1 second");
          yield* recovery.recover;
          const afterRunningRecover = yield* orchestrator.getThreadProjection(threadId);
          expect(afterRunningRecover.runs.find((run) => run.id === running.id)?.status).toBe(
            "cancelled",
          );
          expect(
            Option.isNone(yield* outbox.get(`effect:restart-continuation:${running.id}`)),
          ).toBe(true);
          expect(yield* sql`SELECT 1 FROM workflow_store WHERE key = ${authKey}`).toHaveLength(0);

          // Direct restartContinuationOfRunId dispatch is also refused without creating a run.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:direct-restart-cont`),
            threadId,
            messageId: MessageId.make(`${threadId}:direct-restart-cont`),
            text: "Continue",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            restartContinuationOfRunId: running.id,
          });
          expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(2);

          // 3. P1-1b: Usage-limit failed unattended stage revision cannot arm or auto-resume.
          const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 5 }));
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}:r2:limit-fail`),
                type: "run.updated",
                threadId,
                runId: running.id,
                occurredAt: now,
                payload: {
                  ...running,
                  status: "failed",
                  completedAt: now,
                },
              },
              {
                id: EventId.make(`${threadId}:r2:limit-err`),
                type: "turn-item.updated",
                threadId,
                runId: running.id,
                nodeId: running.rootNodeId!,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make(`${threadId}:r2:limit-err`),
                  threadId,
                  runId: running.id,
                  nodeId: running.rootNodeId!,
                  providerThreadId: running.providerThreadId!,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 5,
                  type: "error",
                  title: "Usage limit",
                  status: "failed",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  failure: {
                    class: "usage_limit",
                    message: "Rate limited",
                    code: null,
                    retryable: true,
                    resetAt,
                  },
                },
              },
            ],
          });
          const armCommandId = CommandId.make(`${threadId}:limit-arm`);
          yield* orchestrator.autoArmLimitRecovery({
            commandId: armCommandId,
            threadId,
            limitRecovery: {
              runId: running.id,
              resetAt,
              autoResume: true,
              snooze: false,
            },
          });
          const afterArm = yield* orchestrator.getThreadProjection(threadId);
          expect(afterArm.thread.limitRecovery?.autoResume).toBe(false);

          // Even if limitRecovery were armed in state, usageLimitContinuationOfRunId refuses to create a run.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:limit-resume`),
            threadId,
            messageId: MessageId.make(`${threadId}:limit-resume`),
            text: "Continue where you left off.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            usageLimitContinuationOfRunId: running.id,
            usageLimitRecoveryRequestId: armCommandId,
          });
          expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(2);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "R9 P1-2: aborts before abandon/replacement on resumeThread failure and before native injectHistory when revoked mid-flight",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r9-p1-2-" });
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);

        // Case A: Revocation during in-flight resumeThread prevents error mark, replacement ensureThread, and startTurn.
        {
          const projectId = ProjectId.make("project:thread-management:r9-resume");
          const threadId = ThreadId.make("thread:thread-management:r9-resume");
          const resumeEntered = yield* Deferred.make<void>();
          const resumeRelease = yield* Deferred.make<void>();
          let ensureCalls = 0;
          let startTurnCalls = 0;
          const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
            instanceId: codexInstanceId,
            driver,
            getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: (openInput) =>
              Effect.succeed({
                instanceId: codexInstanceId,
                driver,
                providerSessionId: openInput.providerSessionId,
                providerSession: {
                  id: openInput.providerSessionId,
                  driver,
                  providerInstanceId: codexInstanceId,
                  status: "ready",
                  cwd: openInput.runtimePolicy.cwd ?? process.cwd(),
                  model: openInput.modelSelection.model,
                  capabilities: CodexProviderCapabilities,
                  extensionStatuses: [],
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.never,
                ensureThread: ({ existingProviderThread }) =>
                  Effect.sync(() => {
                    ensureCalls += 1;
                    return {
                      ...existingProviderThread!,
                      nativeThreadRef: {
                        driver,
                        nativeId: `native-r9-${ensureCalls}`,
                        strength: "strong" as const,
                      },
                      status: "idle" as const,
                      updatedAt: now,
                    };
                  }),
                resumeThread: () =>
                  Deferred.succeed(resumeEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(resumeRelease)),
                    Effect.andThen(
                      Effect.fail(
                        new ProviderAdapter.ProviderAdapterProtocolError({
                          driver,
                          detail: "session lost",
                        }),
                      ),
                    ),
                  ),
                startTurn: () =>
                  Effect.sync(() => {
                    startTurnCalls += 1;
                  }),
                steerTurn: () => Effect.die("unexpected steerTurn"),
                interruptTurn: () => Effect.die("unexpected interruptTurn"),
                respondToRuntimeRequest: () => Effect.die("unexpected respondToRuntimeRequest"),
                readThreadSnapshot: () => Effect.die("unexpected readThreadSnapshot"),
                rollbackThread: () => Effect.die("unexpected rollbackThread"),
                forkThread: () => Effect.die("unexpected forkThread"),
              }),
          };
          const layer = makeLayer({
            adapters: [adapter],
            runtimePolicyOverride: { cwd: rootDir },
          });
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const eventSink = yield* EventSink.EventSinkV2;
            const projects = yield* ProjectStore.ProjectStoreV2;
            const sessions = yield* AuthSessions.AuthSessionRepository;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

            yield* projects.apply({
              sequence: 1,
              eventId: EventId.make(`${projectId}:created`),
              aggregateKind: "project",
              aggregateId: projectId,
              occurredAt: nowIso,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId,
                title: "R9 Resume Project",
                workspaceRoot: rootDir,
                defaultModelSelection: null,
                scripts: [],
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make(`${threadId}:create`),
              threadId,
              projectId,
              title: "R9 Resume Thread",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`${threadId}:r1`),
              threadId,
              messageId: MessageId.make(`${threadId}:m1`),
              text: "Initial run",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const projAfterR1 = yield* orchestrator.getThreadProjection(threadId);
            const r1 = projAfterR1.runs[0]!;
            const pt1 = projAfterR1.providerThreads[0]!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(`${threadId}:r1:done`),
                  type: "run.updated",
                  threadId,
                  runId: r1.id,
                  occurredAt: now,
                  payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
                },
                {
                  id: EventId.make(`${threadId}:pt1:loaded`),
                  type: "provider-thread.updated",
                  threadId,
                  providerInstanceId: codexInstanceId,
                  occurredAt: now,
                  payload: {
                    ...pt1,
                    nativeThreadRef: {
                      driver,
                      nativeId: "native-r9-prior",
                      strength: "strong" as const,
                    },
                    status: "idle",
                    updatedAt: now,
                  },
                },
              ],
            });
            yield* worker.drain(20);
            ensureCalls = 0;
            startTurnCalls = 0;

            const accepted = yield* threads.sendToThread({
              projectId,
              threadId,
              commandId: CommandId.make(`${threadId}:auto-resume`),
              messageId: MessageId.make(`${threadId}:auto-resume`),
              text: "Auto-revise resume",
              attachments: [],
              mode: "auto",
              createdBy: "system",
              creationSource: "server",
              requireIdleAfterRun: {
                afterRunId: r1.id,
                implementationRunId: r1.id,
                expectedProjectId: projectId,
                expectedRuntimeMode: "full-access",
                expectedInteractionMode: "default",
                expectedWorktreePath: null,
                expectedWorkspaceRoot: rootDir,
                expectedAuthSessionId: revisionSessionId,
                expectedModelSelection: modelSelection,
              },
            });
            const workerFiber = yield* worker.runOnce({ lane: "turns" }).pipe(Effect.forkChild);
            yield* Deferred.await(resumeEntered);
            yield* sessions.revoke({ sessionId: revisionSessionId, revokedAt: now });
            yield* Deferred.succeed(resumeRelease, undefined);
            expect(yield* Fiber.join(workerFiber)).toBe(true);

            expect(ensureCalls).toBe(0);
            expect(startTurnCalls).toBe(0);
            const finalProj = yield* orchestrator.getThreadProjection(threadId);
            const driftedRun = finalProj.runs.find((r) => r.id === accepted.run.id);
            expect(driftedRun?.status).toBe("failed");
            expect(finalProj.providerThreads.find((t) => t.id === pt1.id)?.status).not.toBe(
              "error",
            );
          }).pipe(Effect.provide(layer));
        }

        // Case B: Revocation after persist("pending") prevents native injectHistory and restores handoff.
        {
          const projectId = ProjectId.make("project:thread-management:r9-inject");
          const threadId = ThreadId.make("thread:thread-management:r9-inject");
          let injectHistoryCalls = 0;
          let startTurnCalls = 0;
          const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
            instanceId: codexInstanceId,
            driver,
            getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: (openInput) =>
              Effect.succeed({
                instanceId: codexInstanceId,
                driver,
                providerSessionId: openInput.providerSessionId,
                providerSession: {
                  id: openInput.providerSessionId,
                  driver,
                  providerInstanceId: codexInstanceId,
                  status: "ready",
                  cwd: openInput.runtimePolicy.cwd ?? process.cwd(),
                  model: openInput.modelSelection.model,
                  capabilities: CodexProviderCapabilities,
                  extensionStatuses: [],
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.never,
                ensureThread: ({ existingProviderThread }) =>
                  Effect.succeed({
                    ...existingProviderThread!,
                    nativeThreadRef: {
                      driver,
                      nativeId: "native-r9-inject-1",
                      strength: "strong" as const,
                    },
                    status: "idle" as const,
                    updatedAt: now,
                  }),
                resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
                injectHistory: () =>
                  Effect.sync(() => {
                    injectHistoryCalls += 1;
                    return true;
                  }),
                startTurn: () =>
                  Effect.sync(() => {
                    startTurnCalls += 1;
                  }),
                steerTurn: () => Effect.die("unexpected steerTurn"),
                interruptTurn: () => Effect.die("unexpected interruptTurn"),
                respondToRuntimeRequest: () => Effect.die("unexpected respondToRuntimeRequest"),
                readThreadSnapshot: () => Effect.die("unexpected readThreadSnapshot"),
                rollbackThread: () => Effect.die("unexpected rollbackThread"),
                forkThread: () => Effect.die("unexpected forkThread"),
              }),
          };
          // Running read 1 = shouldStartProviderTurn, read 2 = before deliverContextHandoffs, read 3 = inside inject before injectHistory.
          const layer = makeLayer({
            adapters: [adapter],
            authSessions: revisionSessions(3),
            runtimePolicyOverride: { cwd: rootDir },
          });
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const eventSink = yield* EventSink.EventSinkV2;
            const projects = yield* ProjectStore.ProjectStoreV2;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

            yield* projects.apply({
              sequence: 1,
              eventId: EventId.make(`${projectId}:created`),
              aggregateKind: "project",
              aggregateId: projectId,
              occurredAt: nowIso,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId,
                title: "R9 Inject Project",
                workspaceRoot: rootDir,
                defaultModelSelection: null,
                scripts: [],
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make(`${threadId}:create`),
              threadId,
              projectId,
              title: "R9 Inject Thread",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`${threadId}:r1`),
              threadId,
              messageId: MessageId.make(`${threadId}:m1`),
              text: "Initial run",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const r1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(`${threadId}:r1:done`),
                  type: "run.updated",
                  threadId,
                  runId: r1.id,
                  occurredAt: now,
                  payload: { ...r1, status: "completed", startedAt: now, completedAt: now },
                },
              ],
            });
            yield* worker.drain(20);

            const accepted = yield* threads.sendToThread({
              projectId,
              threadId,
              commandId: CommandId.make(`${threadId}:auto-inject`),
              messageId: MessageId.make(`${threadId}:auto-inject`),
              text: "Auto-revise with handoff",
              attachments: [],
              mode: "auto",
              createdBy: "system",
              creationSource: "server",
              requireIdleAfterRun: {
                afterRunId: r1.id,
                implementationRunId: r1.id,
                expectedProjectId: projectId,
                expectedRuntimeMode: "full-access",
                expectedInteractionMode: "default",
                expectedWorktreePath: null,
                expectedWorkspaceRoot: rootDir,
                expectedAuthSessionId: revisionSessionId,
                expectedModelSelection: modelSelection,
              },
            });
            const handoffId = ContextHandoffId.make(`${threadId}:handoff:1`);
            const handoff: OrchestrationV2ContextHandoff = {
              id: handoffId,
              threadId,
              targetRunId: accepted.run.id,
              transferId: null,
              fromProviderThreadIds: [r1.providerThreadId!],
              toProviderThreadId: accepted.run.providerThreadId!,
              createdByProviderInstanceId: codexInstanceId,
              coveredRunOrdinals: { from: 1, to: 1 },
              strategy: "full_thread_summary",
              summaryMessageId: null,
              summaryText: "Prior run summary",
              history: {
                messages: [
                  {
                    itemId: TurnItemId.make(`${threadId}:hist:1`),
                    threadId,
                    runId: r1.id,
                    providerThreadId: r1.providerThreadId!,
                    kind: "user_message",
                    role: "user",
                    status: "completed",
                    text: "Earlier prompt",
                  },
                ],
                coverage: "Prior context",
                omittedItems: 0,
              },
              status: "ready",
              createdAt: now,
              updatedAt: now,
            };
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(`${threadId}:handoff:add`),
                  type: "context-handoff.updated",
                  threadId,
                  runId: accepted.run.id,
                  providerInstanceId: codexInstanceId,
                  occurredAt: now,
                  payload: handoff,
                },
              ],
            });

            expect(yield* worker.runOnce({ lane: "turns" })).toBe(true);
            expect(injectHistoryCalls).toBe(0);
            expect(startTurnCalls).toBe(0);
            const finalProj = yield* orchestrator.getThreadProjection(threadId);
            const driftedRun = finalProj.runs.find((r) => r.id === accepted.run.id);
            expect(driftedRun?.status).toBe("failed");
            expect(
              finalProj.providerThreads.find((t) => t.id === driftedRun?.providerThreadId)?.status,
            ).toBe("idle");
            const restoredHandoff = finalProj.contextHandoffs.find((h) => h.id === handoffId);
            expect(restoredHandoff?.delivery).toBeUndefined();
          }).pipe(Effect.provide(layer));
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "stopDelegatedTasks with parentRunIds spares new user runs on reused child threads while stopping live owned delegated runs",
  () => {
    const projectId = ProjectId.make("project:thread-management:scoped-stop");
    const parentId = ThreadId.make("thread:thread-management:scoped-stop-parent");
    const layer = makeLayer();

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("scoped:parent:create"),
        threadId: parentId,
        projectId,
        title: "Scoped Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("scoped:parent:run1"),
        threadId: parentId,
        messageId: MessageId.make("scoped:parent:run1"),
        text: "Run 1 delegates two child tasks",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const parentRun1 = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;

      // Task 1: completes on childThreadA, after which the user starts a fresh unrelated run on childThreadA.
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("scoped:delegate:1"),
        parentThreadId: parentId,
        parentRunId: parentRun1.id,
        parentNodeId: parentRun1.rootNodeId!,
        task: "Completed child task",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      // Task 2: stays running on childThreadB and MUST be stopped by scoped parentRunIds.
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("scoped:delegate:2"),
        parentThreadId: parentId,
        parentRunId: parentRun1.id,
        parentNodeId: parentRun1.rootNodeId!,
        task: "Live child task",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parentSubagents = (yield* orchestrator.getThreadProjection(parentId)).subagents;
      const task1 = parentSubagents.find((t) => t.prompt === "Completed child task")!;
      const task2 = parentSubagents.find((t) => t.prompt === "Live child task")!;
      const childThreadA = task1.childThreadId!;
      const childThreadB = task2.childThreadId!;

      // Complete Task 1 and its child run cleanly.
      const task1ChildRun = (yield* orchestrator.getThreadProjection(childThreadA)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("scoped:childA:complete"),
            type: "run.updated",
            threadId: childThreadA,
            runId: task1ChildRun.id,
            occurredAt: now,
            payload: { ...task1ChildRun, status: "completed", startedAt: now, completedAt: now },
          },
          {
            id: EventId.make("scoped:task1:complete"),
            type: "subagent.updated",
            threadId: parentId,
            runId: parentRun1.id,
            occurredAt: now,
            payload: {
              ...task1,
              status: "completed",
              result: "Done",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });

      // User starts an independent follow-up run on reused childThreadA (NOT owned by task1!).
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("scoped:childA:user-followup"),
        threadId: childThreadA,
        messageId: MessageId.make("scoped:childA:user-followup"),
        text: "Unrelated user follow-up on reused child thread",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const userFollowUpRun = (yield* orchestrator.getThreadProjection(childThreadA)).runs.find(
        (r) => r.id !== task1ChildRun.id,
      )!;
      expect(userFollowUpRun.delegatedTaskId).not.toBe(task1.id);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("scoped:childA:user-running"),
            type: "run.updated",
            threadId: childThreadA,
            runId: userFollowUpRun.id,
            occurredAt: now,
            payload: { ...userFollowUpRun, status: "running", startedAt: now },
          },
        ],
      });

      // Mark Task 2's child run as running.
      const task2ChildRun = (yield* orchestrator.getThreadProjection(childThreadB)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("scoped:childB:running"),
            type: "run.updated",
            threadId: childThreadB,
            runId: task2ChildRun.id,
            occurredAt: now,
            payload: { ...task2ChildRun, status: "running", startedAt: now },
          },
        ],
      });

      // Scoped stop for parentRun1 MUST stop live Task 2 on childThreadB while sparing userFollowUpRun on childThreadA!
      yield* threads.stopDelegatedTasks({
        threadId: parentId,
        commandId: CommandId.make("scoped:stop-delegated"),
        reason: "Autopilot emergency stop",
        parentRunIds: new Set([parentRun1.id]),
      });

      const afterChildA = yield* orchestrator.getThreadProjection(childThreadA);
      const userRunAfter = afterChildA.runs.find((r) => r.id === userFollowUpRun.id)!;
      expect(userRunAfter.status).toBe("running");

      const afterChildB = yield* orchestrator.getThreadProjection(childThreadB);
      const liveOwnedAfter = afterChildB.runs.find((r) => r.id === task2ChildRun.id)!;
      expect(liveOwnedAfter.status).not.toBe("running");

      // A live scoped task whose child run has not projected yet must fail the scoped stop (so
      // autopilot cleanup retries) instead of widening to the child thread or reporting clean.
      const unprojectedChildId = ThreadId.make("thread:thread-management:scoped-stop-unprojected");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("scoped:unprojected:create"),
        threadId: unprojectedChildId,
        projectId,
        title: "Unprojected child",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("scoped:task3:live-unprojected"),
            type: "subagent.updated",
            threadId: parentId,
            runId: parentRun1.id,
            occurredAt: now,
            payload: {
              ...task2,
              id: `${task2.id}:unprojected` as typeof task2.id,
              prompt: "Live task without a projected child run",
              childThreadId: unprojectedChildId,
              status: "running",
              updatedAt: now,
            },
          },
        ],
      });
      const unresolved = yield* Effect.flip(
        threads.stopDelegatedTasks({
          threadId: parentId,
          commandId: CommandId.make("scoped:stop-delegated:unprojected"),
          reason: "Autopilot emergency stop",
          parentRunIds: new Set([parentRun1.id]),
        }),
      );
      expect(unresolved._tag).toBe("OrchestratorProjectionError");
      const userRunAfterRetry = (yield* orchestrator.getThreadProjection(childThreadA)).runs.find(
        (r) => r.id === userFollowUpRun.id,
      )!;
      expect(userRunAfterRetry.status).toBe("running");
    }).pipe(Effect.provide(layer));
  },
);
