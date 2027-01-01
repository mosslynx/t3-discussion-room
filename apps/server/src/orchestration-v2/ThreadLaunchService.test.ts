import { assert, it } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import type * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

const projectId = ProjectId.make("project:launch-test");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

interface LaunchFixtureOptions {
  readonly workspaceRoot: string;
  readonly extraProjects?: ReadonlyArray<{
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly taskFolders?: Layer.Layer<TaskFolders.TaskFolders>;
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly isScratch?: boolean;
  readonly wrapThreads?: (
    service: ThreadManagement.ThreadManagementService["Service"],
  ) => ThreadManagement.ThreadManagementService["Service"];
  readonly wrapSetupTracker?: (
    service: WorktreeSetupTracker.WorktreeSetupTracker["Service"],
  ) => WorktreeSetupTracker.WorktreeSetupTracker["Service"];
}

const makeLaunchFixture = (options: LaunchFixtureOptions) => {
  const project = {
    id: projectId,
    title: "Project" as string,
    workspaceRoot: options.workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: modelSelection,
    defaultThreadEnvMode: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-06-20T00:00:00.000Z",
    updatedAt: "2026-06-20T00:00:00.000Z",
    deletedAt: null,
  } as const;

  const projectsById = new Map<ProjectId, typeof project>([
    [projectId, project],
    ...(options.extraProjects ?? []).map(
      (extra) =>
        [
          extra.id,
          {
            ...project,
            id: extra.id,
            title: extra.title,
            workspaceRoot: extra.workspaceRoot,
          },
        ] as const,
    ),
  ]);

  const setupCalls: Array<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput> = [];
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-launch-test-",
    name: "thread-launch",
    baseDir: options.workspaceRoot,
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
    ...(options.serverSettings === undefined ? {} : { settings: options.serverSettings }),
  });
  const overrides = Layer.mergeAll(
    Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (service) =>
        options.wrapThreads === undefined ? service : options.wrapThreads(service),
      ),
    ),
    Layer.effect(
      WorktreeSetupTracker.WorktreeSetupTracker,
      Effect.map(WorktreeSetupTracker.WorktreeSetupTracker, (service) =>
        options.wrapSetupTracker === undefined ? service : options.wrapSetupTracker(service),
      ),
    ),
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (service) =>
        ProjectService.ProjectService.of({
          ...service,
          getById: (id) => Effect.succeed(Option.fromUndefinedOr(projectsById.get(id))),
          getByWorkspaceRoot: (workspaceRoot) =>
            Effect.succeed(
              Option.fromUndefinedOr(
                [...projectsById.values()].find((entry) => entry.workspaceRoot === workspaceRoot) ??
                  project,
              ),
            ),
        }),
      ),
    ),
    Layer.succeed(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        runForThread: (input) => {
          setupCalls.push(input);
          return options.runSetup?.(input) ?? Effect.succeed({ status: "no-script" as const });
        },
      }),
    ),
    Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (service) =>
        TextGeneration.TextGeneration.of({
          ...service,
          generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
          generateBranchName:
            options.generateBranchName ?? (() => Effect.succeed({ branch: "generated-branch" })),
        }),
      ),
    ),
    options.taskFolders ??
      layerTaskFoldersWithGit({
        workspaceRoot: options.workspaceRoot,
        trackedFolders: [],
        thread: null,
      }).pipe(Layer.orDie),
    Layer.effect(
      ManagedProjectFolders.ManagedProjectFolders,
      Effect.map(ManagedProjectFolders.ManagedProjectFolders, (service) =>
        ManagedProjectFolders.ManagedProjectFolders.of({
          ...service,
          scratchRoot: Effect.succeedNone,
          settledScratchRoot: Effect.succeedNone,
          isScratchProject: () => Effect.succeed(options.isScratch === true),
          folderForThread: () => Effect.succeedNone,
          namedProjectsRoot: "/projects",
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(Layer.provideMerge(overrides));
  return {
    setupCalls,
    layer: Layer.merge(layerLaunch, EffectOutbox.layer.pipe(Layer.provide(overrides))),
  };
};

const makeGitRepo = Effect.fn("launchTest.makeGitRepo")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const repo = path.join(tmp, "repo");
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "launch@example.test"],
    ["config", "user.name", "Launch"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "launch-test", cwd: repo, args });
  }
  return { tmp, repo, git };
});

const withGitRepo = <A, E>(
  prefix: string,
  run: (ctx: {
    readonly tmp: string;
    readonly repo: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const ctx = yield* makeGitRepo(prefix);
    return yield* run(ctx);
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

function launchInput(options: {
  readonly command: string;
  readonly thread?: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchInput["workspaceStrategy"];
}): ThreadLaunch.ThreadLaunchInput {
  return {
    commandId: CommandId.make(options.command),
    ...(options.thread === undefined ? {} : { threadId: ThreadId.make(options.thread) }),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: options.workspace ?? { type: "root" },
    ...(options.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${options.command}:message`),
            text: options.message,
            attachments: [],
          },
        }),
    createdBy: "user",
    creationSource: "web",
  };
}

const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const initial = yield* threads.getThreadProjection(threadId);
    const initialStatus = initial.runs[0]?.status;
    if (
      initialStatus === "starting" ||
      initialStatus === "failed" ||
      initialStatus === "cancelled"
    ) {
      return initial;
    }
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter((stored) => {
        if (stored.event.type !== "run.updated") return false;
        const status = stored.event.payload.status;
        return status === "starting" || status === "failed" || status === "cancelled";
      }),
      Stream.take(1),
      Stream.runDrain,
    );
    return yield* threads.getThreadProjection(threadId);
  });

it.live("bounds concurrent first launches to one thread per command and replays idempotently", () =>
  withGitRepo("launch-concurrent-", ({ repo }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const reviewPullRequest = {
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        };
        const request = {
          reviewPullRequest,
          ...launchInput({
            command: "command:launch:concurrent",
            message: "Race me",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        };
        const results = yield* Effect.all(
          [launches.launch(request).pipe(Effect.exit), launches.launch(request).pipe(Effect.exit)],
          { concurrency: "unbounded" },
        );
        const winner = results.find(Exit.isSuccess);
        assert.isDefined(winner);
        const threadId = winner!.value.threadId;
        for (const result of results) {
          if (Exit.isSuccess(result)) {
            assert.equal(result.value.threadId, threadId);
            continue;
          }
          const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
          assert.equal(error._tag, "ThreadLaunchError");
          const retried = yield* launches.launch(request);
          assert.equal(retried.threadId, threadId);
        }

        const replayed = yield* launches.launch(request);
        assert.equal(replayed.threadId, threadId);

        const listed = yield* threads.listProjectThreads({
          projectId,
          includeSubagents: false,
        });
        assert.equal(listed.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(projection.thread.pullRequests, [
          {
            ...reviewPullRequest,
            source: "agent",
            reviewTarget: true,
            linkedAt: DateTime.formatIso(projection.thread.createdAt),
            snapshot: null,
            stack: null,
          },
        ]);
        assert.equal(projection.messages.length, 1);
        assert.equal(projection.runs.length, 1);
        yield* Deferred.await(setupEntered);
        assert.equal(fixture.setupCalls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
        const settled = yield* preparationSettled(threadId);
        assert.equal(settled.runs[0]?.status, "starting");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a client without a base can launch in a plain folder but must choose a branch in a Git repository",
  () =>
    withGitRepo("launch-check-project-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const plain = (yield* Path.Path).join(tmp, "plain");
        yield* fs.makeDirectory(plain);
        const request = { projectId, workspaceStrategy: { type: "worktree" } } as const;
        const resolve = Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy(request),
        );
        assert.deepEqual(
          yield* resolve.pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: plain }).layer)),
          { type: "root" },
        );
        const error = yield* resolve.pipe(
          Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer),
          Effect.flip,
        );
        assert.instanceOf(error, ThreadLaunch.ThreadLaunchBaseRefRequiredError);
        const selected = yield* Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy({
            projectId,
            workspaceStrategy: {
              type: "worktree",
              plainProjectBaseRef: "release",
              repositories: [{ path: repo }],
            },
          }),
        ).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: tmp }).layer));
        assert.deepEqual(selected, {
          type: "worktree",
          baseRef: "release",
          repositories: [{ path: repo }],
        });
      }),
    ),
);

it.live("an agent's launch never starts work above the modes it asks for", () =>
  withGitRepo("launch-mode-ceiling-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const created = yield* launches.launch(
        launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
      );
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: "command:launch:narrowed-retry",
            thread: "thread:narrowed",
            message: "Run this",
          }),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadLaunchError");
      if (failed._tag === "ThreadLaunchError") {
        assert.equal(failed.operation, "dispatch-message");
      }
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(projection.runs.length, 0);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live("a run asked for a result stores what its agent submits once it fits the schema", () =>
  withGitRepo("launch-output-schema-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo, runSetup: () => Effect.never });
    const outputSchema = {
      type: "object",
      properties: { verdict: { enum: ["merge", "fix-first"] } },
      required: ["verdict"],
    };
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:output:launch",
        thread: "thread:output",
        message: "Review it",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch({
        ...input,
        initialMessage: { ...input.initialMessage!, outputSchema },
      });
      const submit = (command: string, json: string) =>
        threads.submitRunOutput({
          threadId: launched.threadId,
          commandId: CommandId.make(command),
          json,
        });

      const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
      assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
      const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
      assert.include(unparsed.message, "not valid JSON");

      const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
      const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
        (run) => run.id === accepted.runId,
      );
      assert.deepStrictEqual(stored?.outputSchema, outputSchema);
      assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

      // Asking for a structured result queues instead of steering into an active run.
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:output:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:next"),
        text: "Review it again",
        attachments: [],
        mode: "steer",
        outputSchema,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(next.delivery, "queued");
      assert.deepStrictEqual(next.run.outputSchema, outputSchema);
      assert.isUndefined(next.run.output);

      const unusable = yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make("command:output:unusable"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:output:unusable"),
          text: "Review it again",
          attachments: [],
          mode: "queue",
          outputSchema: { $ref: "#/$defs/Missing" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(unusable));
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "a worktree launch runs setup scripts and layout commands only with full-access permission",
  () =>
    withGitRepo("launch-layout-auth-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ran = path.join(tmp, "ran");
        yield* fs.writeFileString(
          path.join(repo, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        );
        const state: TaskFoldersTestState = {
          workspaceRoot: repo,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(repo, { prefix: "t3-launch-layout-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );
        const readRan = fs.readFileString(ran).pipe(
          Effect.map((content) => content.replaceAll("\r\n", "\n").replaceAll(/ +\n/g, "\n")),
          Effect.orElseSucceed(() => ""),
        );

        yield* Effect.gen(function* () {
          yield* approveLayoutCommands;
          const fixture = makeLaunchFixture({
            workspaceRoot: repo,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const threads = yield* ThreadManagement.ThreadManagementService;

            // Link below full access is refused before running the layout command.
            const limitedLink = yield* launches.launch({
              ...launchInput({
                command: "launch:limited-link",
                thread: "thread:limited-link",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/limited-link" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "auto-accept-edits",
              },
            });
            const limitedResult = yield* preparationSettled(limitedLink.threadId);
            assert.equal(limitedResult.runs[0]?.status, "failed");
            assert.isNull(limitedResult.thread.worktreePath);
            assert.equal(yield* readRan, "");

            // Agent asker below full access is also refused even when requesting full-access child.
            const askerId = ThreadId.make("thread:asker-auto");
            yield* threads.dispatch({
              type: "thread.create",
              commandId: CommandId.make("asker:auto"),
              threadId: askerId,
              projectId,
              title: "Asker",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const belowInput = launchInput({
              command: "launch:below-asker",
              thread: "thread:below-asker",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/below-asker" },
            });
            const below = yield* launches.launch({
              ...belowInput,
              initialMessage: { ...belowInput.initialMessage!, senderThreadId: askerId },
              createdBy: "agent",
              creationSource: "mcp",
            });
            assert.equal((yield* preparationSettled(below.threadId)).runs[0]?.status, "failed");
            assert.equal(yield* readRan, "");

            // Full-access link runs both the approved layout command and setup script.
            const full = yield* launches.launch({
              ...launchInput({
                command: "launch:full",
                thread: "thread:full",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/full" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "full-access",
              },
            });
            const fullSettled = yield* preparationSettled(full.threadId);
            assert.equal(fullSettled.runs[0]?.status, "starting");
            assert.equal(yield* readRan, "create\n");
            assert.equal(fixture.setupCalls.length, 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live("a plain worktree checkout skips project setup scripts for links below full access", () =>
  withGitRepo("launch-plain-setup-auth-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const limited = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-limited",
          thread: "thread:plain-limited",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-limited" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      });
      assert.equal((yield* preparationSettled(limited.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 0);

      const full = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-full",
          thread: "thread:plain-full",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-full" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "full-access",
        },
      });
      assert.equal((yield* preparationSettled(full.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "cancels tracked worktree setup before provider work is released and cleans up the worktree",
  () =>
    withGitRepo("launch-cancel-setup-", ({ repo, git }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const input = launchInput({
            command: "command:launch:cancel-setup",
            thread: "thread:cancel-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          });
          const launched = yield* launches.launch(input);
          yield* Deferred.await(setupEntered);
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
          assert.isTrue(yield* tracker.cancel(launched.threadId));
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.isNull(projection.thread.worktreePath);
          assert.isEmpty(
            yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
          );
          assert.notInclude(yield* git.listLocalBranchNames(repo), "generated-branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live.each([
  // The agent already works in the worktree, so its packages must still finish installing.
  {
    name: "leaves a background setup script running",
    holdsAgent: false,
    expected: { phase: "done", script: "done", keepsWorktree: true },
  },
  {
    name: "cancels a setup script the agent waits for",
    holdsAgent: true,
    expected: { phase: "cancelled", script: "skipped", keepsWorktree: false },
  },
])("Stop $name", ({ holdsAgent, expected }) =>
  withGitRepo("launch-stop-setup-", ({ repo }) =>
    Effect.gen(function* () {
      const scriptStarted = yield* Deferred.make<void>();
      const scriptExited = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: ({ worktreePath }) =>
          Effect.succeed({
            status: "started" as const,
            scriptId: "install",
            scriptName: "Install",
            scriptCommand: "npm install",
            terminalId: "setup-install",
            cwd: worktreePath,
            async: !holdsAgent,
            completion: Deferred.succeed(scriptStarted, undefined).pipe(
              Effect.andThen(Deferred.await(scriptExited)),
              Effect.as({ exitCode: 0, durationMs: 0 }),
            ),
          }),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { threadId, projection } = yield* launches.launch(
          launchInput({
            command: "command:launch:stop-setup",
            thread: "thread:stop-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        yield* Deferred.await(scriptStarted);
        if (!holdsAgent) {
          assert.equal((yield* preparationSettled(threadId)).runs[0]?.status, "starting");
        }
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("command:stop-setup"),
          threadId,
          runId: projection.runs[0]!.id,
        });
        yield* threads.streamStoredEventsFrom({ threadId }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              (event.payload.status === "interrupted" || event.payload.status === "cancelled"),
          ),
          Stream.runHead,
        );
        if (!holdsAgent) yield* Deferred.succeed(scriptExited, undefined);
        const setup = yield* tracker.stream({ threadId }).pipe(
          Stream.filter((snapshot) => snapshot !== null && snapshot.phase !== "running"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        yield* tracker.awaitWorkspaceRelease(threadId);
        const { thread } = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(
          {
            phase: setup!.phase,
            script: setup!.stages.find((stage) => stage.id === "setup-script")!.status,
            keepsWorktree: thread.worktreePath !== null,
          },
          expected,
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

const launchInExistingTaskFolder = <E>(
  prefix: string,
  run: (folder: {
    readonly projectPath: string;
    readonly api: string;
    readonly branch: string;
    readonly current: (cwd: string) => Effect.Effect<string>;
  }) => Effect.Effect<
    void,
    E,
    ThreadLaunch.ThreadLaunchService | ThreadManagement.ThreadManagementService
  >,
) =>
  withGitRepo(prefix, ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({ operation: "launch-test", cwd: repo, args: ["clone", repo, "api"] });
      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const folders = yield* TaskFolders.TaskFolders;
        const branch = "t3/aaaa1111";
        const plan = yield* folders.plan({ projectId });
        assert(plan !== null);
        const { taskFolder } = yield* folders.create({
          plan,
          branch,
          projectStart: { refName: "main", baseRefName: "main" },
          startFromOrigin: false,
          projectCommands: "permitted",
        });
        const current = (cwd: string) =>
          git.execute({ operation: "launch-test", cwd, args: ["branch", "--show-current"] }).pipe(
            Effect.map(({ stdout }) => stdout.trim()),
            Effect.orDie,
          );
        yield* run({
          projectPath: taskFolder.projectPath,
          api: taskFolder.repositories[0]!.worktreePath,
          branch,
          current,
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

it.live("an existing task folder moves every checkout and its threads to the new branch", () =>
  launchInExistingTaskFolder("launch-existing-folder-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const siblingId = ThreadId.make("thread:api-sibling");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("sibling:create"),
        threadId: siblingId,
        projectId,
        title: "API",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch,
        worktreePath: api,
        createdBy: "user",
        creationSource: "web",
      });
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-folder",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: projectPath, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(projectPath), "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(
        (yield* threads.getThreadProjection(siblingId)).thread.branch,
        "generated-branch",
      );
    }),
  ),
);

it.live("a thread on one checkout of a task folder renames only that checkout", () =>
  launchInExistingTaskFolder("launch-existing-nested-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-nested",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: api, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(yield* current(projectPath), branch);
    }),
  ),
);

it.live("a chosen thread or task title names the branch without asking a model", () =>
  withGitRepo("launch-title-branch-", ({ repo }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const workspace = { type: "worktree", baseRef: "main" } as const;
      const launch = Effect.fnUntraced(function* (name: string, title: string) {
        const launched = yield* launches.launch({
          ...launchInput({
            command: `command:launch:${name}`,
            thread: `thread:${name}`,
            message: "Fix the login redirect",
            workspace,
          }),
          title,
          titleRenamed: true,
        });
        return yield* preparationSettled(launched.threadId);
      });
      const parent = yield* launch("first", "Expired sessions");
      assert.equal(parent.thread.branch, "t3/expired-sessions");
      assert.equal(
        (yield* launch("second", "Expired sessions")).thread.branch,
        "t3/expired-sessions-1",
      );
      // The start of the prompt was not chosen, so the model still names it.
      assert.equal((yield* launch("prompt", "Fix the login")).thread.branch, "generated-branch");

      const delegate = Effect.fnUntraced(function* (name: string, title?: string) {
        const run = parent.runs[0]!;
        const commandId = CommandId.make(`command:delegate:${name}`);
        const { storedEvents } = yield* threads.dispatch({
          type: "delegated_task.request",
          commandId,
          parentThreadId: parent.thread.id,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Check how long a session lasts",
          ...(title === undefined ? {} : { title }),
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: workspace,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const child = storedEvents.flatMap(({ event }) =>
          event.type === "run.created" ? [event.payload] : [],
        )[0]!;
        yield* launches.prepareRun({ commandId, threadId: child.threadId, runId: child.id });
        return (yield* preparationSettled(child.threadId)).thread.branch;
      });
      assert.equal(yield* delegate("titled", "Session length"), "t3/session-length");
      assert.equal(yield* delegate("untitled"), "generated-branch-1");
    }).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer)),
  ),
);

it.live(
  "cross-project delegated_task.request prepares a target-project worktree, isolates shared children, and checks target provider enablement",
  () =>
    withGitRepo("launch-cross-parent-", ({ tmp, repo: parentRepo, git }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const targetRepo = path.join(tmp, "target-game");
        yield* fs.makeDirectory(targetRepo);
        for (const args of [
          ["init", "-b", "master"],
          ["config", "user.email", "launch@example.test"],
          ["config", "user.name", "Launch"],
          ["commit", "--allow-empty", "-m", "target-master-commit"],
        ]) {
          yield* git.execute({ operation: "launch-cross-test", cwd: targetRepo, args });
        }
        const parentHead = (yield* git.resolveCommit({ cwd: parentRepo, revision: "HEAD" }))
          .commitSha;
        const targetHead = (yield* git.resolveCommit({ cwd: targetRepo, revision: "HEAD" }))
          .commitSha;
        assert.notEqual(parentHead, targetHead);

        const targetProjectId = ProjectId.make("project:launch-cross-target");
        const disabledProjectId = ProjectId.make("project:launch-cross-disabled");
        const fixture = makeLaunchFixture({
          workspaceRoot: parentRepo,
          extraProjects: [
            { id: targetProjectId, title: "Target Game", workspaceRoot: targetRepo },
            { id: disabledProjectId, title: "Disabled Game", workspaceRoot: targetRepo },
          ],
          serverSettings: {
            projectSettingsOverrides: {
              [disabledProjectId]: {
                providerInstances: {
                  [modelSelection.instanceId]: { enabled: false },
                },
              },
            },
          },
        });

        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const projectStore = yield* ProjectStore.ProjectStoreV2;
          for (const [index, extra] of [
            { id: targetProjectId, title: "Target Game", workspaceRoot: targetRepo },
            { id: disabledProjectId, title: "Disabled Game", workspaceRoot: targetRepo },
          ].entries()) {
            yield* projectStore.apply({
              sequence: index + 1,
              eventId: EventId.make(`event-cross-project-${index + 1}`),
              aggregateKind: "project",
              aggregateId: extra.id,
              occurredAt: "2026-06-20T00:00:00.000Z",
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: extra.id,
                title: extra.title,
                workspaceRoot: extra.workspaceRoot,
                defaultModelSelection: modelSelection,
                scripts: [],
                createdAt: "2026-06-20T00:00:00.000Z",
                updatedAt: "2026-06-20T00:00:00.000Z",
              },
            });
          }
          const launched = yield* launches.launch({
            ...launchInput({
              command: "command:launch:cross-parent",
              message: "Parent implementation",
              workspace: { type: "worktree", baseRef: "main" },
            }),
            title: "Parent work",
          });
          const parent = yield* preparationSettled(launched.threadId);
          assert.isNotNull(parent.thread.worktreePath);
          assert.isNotNull(parent.thread.branch);
          const parentRun = parent.runs[0]!;

          // 1. Cross-project worktree delegation creates a worktree in targetRepo from master.
          const wtCommandId = CommandId.make("command:delegate:cross-wt");
          const wtDispatched = yield* threads.dispatch({
            type: "delegated_task.request",
            commandId: wtCommandId,
            parentThreadId: parent.thread.id,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            projectId: targetProjectId,
            task: "Update game docs",
            title: "Game docs update",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "worktree", baseRef: "master", startFromOrigin: false },
            createdBy: "agent",
            creationSource: "mcp",
          });
          const wtChildRun = wtDispatched.storedEvents.flatMap(({ event }) =>
            event.type === "run.created" ? [event.payload] : [],
          )[0]!;
          yield* launches.prepareRun({
            commandId: wtCommandId,
            threadId: wtChildRun.threadId,
            runId: wtChildRun.id,
          });
          const wtChild = yield* preparationSettled(wtChildRun.threadId);
          assert.equal(wtChild.thread.projectId, targetProjectId);
          assert.equal(wtChild.thread.lineage.parentThreadId, parent.thread.id);
          assert.equal(wtChild.thread.lineage.relationshipToParent, "subagent");
          assert.equal(wtChild.thread.branch, "t3/game-docs-update");
          assert.isNotNull(wtChild.thread.worktreePath);
          const childHead = (yield* git.resolveCommit({
            cwd: wtChild.thread.worktreePath!,
            revision: "HEAD",
          })).commitSha;
          assert.equal(childHead, targetHead);

          // 2. Cross-project shared delegation clears parent worktree/branch instead of leaking them.
          const sharedDispatched = yield* threads.dispatch({
            type: "delegated_task.request",
            commandId: CommandId.make("command:delegate:cross-shared"),
            parentThreadId: parent.thread.id,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            projectId: targetProjectId,
            task: "Read game docs",
            title: "Game docs read",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "mcp",
          });
          const sharedChildRun = sharedDispatched.storedEvents.flatMap(({ event }) =>
            event.type === "run.created" ? [event.payload] : [],
          )[0]!;
          const sharedChild = yield* threads.getThreadProjection(sharedChildRun.threadId);
          assert.equal(sharedChild.thread.projectId, targetProjectId);
          assert.isNull(sharedChild.thread.worktreePath);
          assert.isNull(sharedChild.thread.branch);

          // 3. Target project provider enablement is enforced even when parent project enables it.
          const disabledError = yield* Effect.flip(
            threads.dispatch({
              type: "delegated_task.request",
              commandId: CommandId.make("command:delegate:cross-disabled"),
              parentThreadId: parent.thread.id,
              parentRunId: parentRun.id,
              parentNodeId: parentRun.rootNodeId!,
              projectId: disabledProjectId,
              task: "Should be rejected",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          );
          assert.equal(disabledError._tag, "ThreadManagementProviderInstanceDisabledError");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live("a custom generated branch name that is taken gets a free suffix", () =>
  withGitRepo("launch-custom-taken-", ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({
        operation: "launch-test",
        cwd: repo,
        args: ["branch", "generated-branch"],
      });
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        serverSettings: { branchNamingMode: "custom" },
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const launched = yield* launches.launch(
          launchInput({
            command: "command:launch:custom-taken",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        const settled = yield* preparationSettled(launched.threadId);
        assert.equal(settled.runs[0]?.status, "starting");
        assert.equal(settled.thread.branch, "generated-branch-1");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live("refuses a new worktree whose explicit branch already exists", () =>
  withGitRepo("launch-branch-exists-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const temporaryBranch = "t3code/0b5e7a1c-3f2d-4e8a-9b6c-1d2e3f4a5b6c";
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "launch-test", cwd: repo, args });
      yield* command(["branch", "feature/idle"]);
      yield* command(["branch", temporaryBranch]);
      yield* command(["tag", "refs/heads/feature/tagged"]);
      yield* command(["worktree", "add", "-b", "feature/taken", `${tmp}/taken`]);

      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const check = (branch: string, baseRef = "main") =>
          launches
            .checkWorktreeBase({
              projectId,
              workspaceStrategy: { type: "worktree", baseRef, branch },
            })
            .pipe(
              Effect.match({
                onSuccess: () => [branch, "accepted"],
                onFailure: (error) => [branch, error._tag],
              }),
            );
        assert.deepEqual(
          yield* Effect.forEach(
            ["feature/idle", "feature/taken", temporaryBranch, "feature/fresh", "feature/tagged"],
            (branch) => check(branch),
          ),
          [
            ["feature/idle", "ThreadLaunchBranchExistsError"],
            ["feature/taken", "ThreadLaunchBranchExistsError"],
            [temporaryBranch, "ThreadLaunchBranchExistsError"],
            ["feature/fresh", "accepted"],
            ["feature/tagged", "accepted"],
          ],
        );
        assert.deepEqual(yield* check("feature/taken", ":/initial"), [
          "feature/taken",
          "ThreadLaunchBranchExistsError",
        ]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a worktree child of a thread at the root of a plain folder with more than 8 repositories gets a checkout",
  () =>
    withGitRepo("launch-child-many-repos-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: 9 }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: repositories.map((repository) => ({
            path: repository,
            name: path.basename(repository),
          })),
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-many-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            // delegate_task has no way to name repositories, so a parent at the project root
            // must still get a worktree child that holds some of them.
            const exit = yield* Effect.exit(
              launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
            assert.isTrue(Exit.isSuccess(exit), String(exit));
            assert.deepStrictEqual(
              Exit.isSuccess(exit) ? exit.value?.map((repository) => repository.path) : null,
              repositories,
            );
            // A layout command chooses its own checkouts from an empty selection.
            yield* fs.writeFileString(
              path.join(umbrella, "t3.json"),
              JSON.stringify({ worktreeLayout: { create: "true" } }),
            );
            assert.isUndefined(
              yield* launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live(
  "a worktree child of a root thread with more than 8 discovered repositories skips a broken one",
  () =>
    withGitRepo("launch-child-broken-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const count = 9;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: count }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        // Make one auto-discovered nested repository unable to create a worktree.
        yield* fs.writeFileString(path.join(repositories.at(-1)!, ".git", "worktrees"), "");
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-broken-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const taskFolders = yield* TaskFolders.TaskFolders;
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, taskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const childRepositories = yield* launches.childWorktreeRepositories({
              projectId,
              parentWorktreePath: null,
            });
            const launched = yield* launches.launch({
              ...launchInput({
                command: "launch:child-broken",
                thread: "thread:child-broken",
                message: "Start",
                workspace: {
                  type: "worktree",
                  baseRef: "HEAD",
                  // As delegate_task passes them for a parent at the project root.
                  ...(childRepositories === undefined
                    ? {}
                    : { repositories: childRepositories, discoveredOptional: true }),
                },
              }),
              createdBy: "agent",
              creationSource: "mcp",
            });
            const settled = yield* preparationSettled(launched.threadId);
            assert.equal(settled.runs[0]?.status, "starting");
            const worktreePath = settled.thread.worktreePath;
            assert(worktreePath !== null);
            const createdFolder = yield* taskFolders.find(worktreePath);
            assert.lengthOf(createdFolder?.repositories ?? [], count - 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live(
  "rejects explicit strictWorktree requests on Scratch projects instead of degrading to root",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const scratchDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-launch-scratch-" });
      const fixture = makeLaunchFixture({ workspaceRoot: scratchDir, isScratch: true });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const baseCheckError = yield* launches
          .checkWorktreeBase({
            projectId,
            workspaceStrategy: { type: "worktree", baseRef: "HEAD" },
            strictWorktree: true,
          })
          .pipe(Effect.flip);
        assert.equal(baseCheckError._tag, "ThreadLaunchNotRepositoryError");

        const launchError = yield* launches
          .launch({
            ...launchInput({
              command: "launch:strict-scratch",
              thread: "thread:strict-scratch",
              message: "Start in worktree",
              workspace: { type: "worktree", baseRef: "HEAD" },
            }),
            strictWorktree: true,
          })
          .pipe(Effect.flip);
        assert(launchError._tag === "ThreadLaunchError");
        assert.equal(launchError.operation, "provision-worktree");
        assert.include(String(launchError.cause), "is not a Git repository");
      }).pipe(Effect.provide(fixture.layer));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "deduplicates concurrent background worktree preparations by runId across distinct commandIds",
  () =>
    withGitRepo("launch-dedup-runid-", ({ repo }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const allowSetup = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(
              Effect.andThen(Deferred.await(allowSetup)),
              Effect.as({ status: "no-script" as const }),
            ),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const initialCommandId = CommandId.make("command:launch:dedup-runid:initial");
          const launched = yield* launches.launch(
            launchInput({
              command: initialCommandId,
              thread: "thread:dedup-runid",
              message: "Prepare once",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;
          yield* Deferred.await(setupEntered);
          assert.equal(fixture.setupCalls.length, 1);

          // Concurrent prepareRun calls with BOTH fresh and original commandIds must be deduplicated by runId.
          yield* Effect.all(
            [
              launches.prepareRun({
                commandId: initialCommandId,
                threadId: launched.threadId,
                runId,
              }),
              launches.prepareRun({
                commandId: CommandId.make("command:launch:dedup-runid:fresh-1"),
                threadId: launched.threadId,
                runId,
              }),
              launches.prepareRun({
                commandId: CommandId.make("command:launch:dedup-runid:fresh-2"),
                threadId: launched.threadId,
                runId,
              }),
            ],
            { concurrency: "unbounded" },
          );
          assert.equal(fixture.setupCalls.length, 1);

          yield* Deferred.succeed(allowSetup, undefined);
          const settled = yield* preparationSettled(launched.threadId);
          assert.equal(settled.runs[0]?.status, "starting");
          assert.equal(fixture.setupCalls.length, 1);
          assert.isNotNull((yield* threads.getThreadShell(launched.threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "overlapping prepareRun checks reservation before reading runs and never fails an active preparation on transient read errors",
  () =>
    withGitRepo("launch-prepare-reservation-first-", ({ repo }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const allowSetup = yield* Deferred.make<void>();
        let failRunReads = false;
        let runReadsWhileArmed = 0;
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(
              Effect.andThen(Deferred.await(allowSetup)),
              Effect.as({ status: "no-script" as const }),
            ),
          wrapThreads: (service) => ({
            ...service,
            getThreadRecords: ((threadId, sections, opts) => {
              if (failRunReads) {
                runReadsWhileArmed += 1;
                return Effect.fail({
                  _tag: "MockTransientReadError",
                  message: "Transient projection read outage",
                }) as never;
              }
              return service.getThreadRecords(threadId, sections, opts);
            }) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const launched = yield* launches.launch(
            launchInput({
              command: CommandId.make("command:launch:res-first:initial"),
              thread: "thread:res-first",
              message: "Prepare with active reservation",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;
          yield* Deferred.await(setupEntered);

          // Simulate a transient getThreadRecords outage while an overlapping recovery/watcher
          // probe calls prepareRun for the already-reserved preparation: prepareRun MUST return
          // immediately without reading runs or dispatching `prepared-run.fail`!
          failRunReads = true;
          yield* launches.prepareRun({
            commandId: CommandId.make("command:launch:res-first:watcher-probe"),
            threadId: launched.threadId,
            runId,
          });
          failRunReads = false;
          assert.equal(runReadsWhileArmed, 0);
          assert.equal(
            (yield* threads.getThreadProjection(launched.threadId)).runs[0]?.status,
            "preparing",
          );

          yield* Deferred.succeed(allowSetup, undefined);
          const settled = yield* preparationSettled(launched.threadId);
          assert.equal(settled.runs[0]?.status, "starting");
          assert.equal(fixture.setupCalls.length, 1);
          assert.isNotNull((yield* threads.getThreadShell(launched.threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "stale prepareRun probe on a cancelled run serializes with concurrent retryPreparation and never swallows the retry",
  () =>
    withGitRepo("launch-stale-probe-vs-retry-", ({ repo }) =>
      Effect.gen(function* () {
        let setupCount = 0;
        const firstSetupEntered = yield* Deferred.make<void>();
        const retrySetupEntered = yield* Deferred.make<void>();
        const allowRetrySetup = yield* Deferred.make<void>();
        const staleProbeEntered = yield* Deferred.make<void>();
        const releaseStaleProbe = yield* Deferred.make<void>();
        const retryInitialReadSeen = yield* Deferred.make<void>();
        let gateNextRunRead = false;
        let signalRetryInitialRead = false;
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Effect.suspend(() => {
              setupCount += 1;
              if (setupCount === 1) {
                return Deferred.succeed(firstSetupEntered, undefined).pipe(
                  Effect.andThen(Effect.never),
                );
              }
              return Deferred.succeed(retrySetupEntered, undefined).pipe(
                Effect.andThen(Deferred.await(allowRetrySetup)),
                Effect.as({ status: "no-script" as const }),
              );
            }),
          wrapThreads: (service) => ({
            ...service,
            getThreadRecords: ((threadId, sections, opts) =>
              Effect.gen(function* () {
                const res = yield* service.getThreadRecords(threadId, sections, opts);
                if ((sections as ReadonlyArray<string>).includes("runs")) {
                  if (gateNextRunRead) {
                    gateNextRunRead = false;
                    yield* Deferred.succeed(staleProbeEntered, undefined);
                    yield* Deferred.await(releaseStaleProbe);
                  } else if (signalRetryInitialRead) {
                    signalRetryInitialRead = false;
                    yield* Deferred.succeed(retryInitialReadSeen, undefined);
                  }
                }
                return res;
              })) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const launched = yield* launches.launch(
            launchInput({
              command: CommandId.make("command:launch:stale-probe:initial"),
              thread: "thread:stale-probe",
              message: "Cancel then race probe against retry",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;
          yield* Deferred.await(firstSetupEntered);

          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("command:launch:stale-probe:archive"),
            threadId: launched.threadId,
          });
          yield* threads.dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make("command:launch:stale-probe:unarchive"),
            threadId: launched.threadId,
          });
          // Wait for the original background preparation fiber to finish releasing its workspace
          // hold and reservation before arming the stale probe gate so we never gate cleanup reads.
          yield* setupTracker.awaitWorkspaceRelease(launched.threadId);

          // Start a stale prepareRun probe on the cancelled run and pause it mid-read.
          gateNextRunRead = true;
          const staleProbe = yield* launches
            .prepareRun({
              commandId: CommandId.make("command:launch:stale-probe:old-probe"),
              threadId: launched.threadId,
              runId,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(staleProbeEntered);

          // While the stale probe holds the transition lock, start retryPreparation and wait until
          // it completes its initial status read and proceeds to the transition lock.
          signalRetryInitialRead = true;
          const retryFiber = yield* launches
            .retryPreparation({
              commandId: CommandId.make("command:launch:stale-probe:retry"),
              threadId: launched.threadId,
              runId,
            })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(retryInitialReadSeen);

          yield* Deferred.succeed(releaseStaleProbe, undefined);
          yield* Fiber.join(staleProbe);
          yield* Fiber.join(retryFiber);

          // The retried run MUST actually be scheduled and reach setup, never stuck in `preparing`!
          yield* Deferred.await(retrySetupEntered);
          assert.equal(fixture.setupCalls.length, 2);

          const afterRetrySequence = yield* threads.getThreadEventSequence(launched.threadId);
          yield* Deferred.succeed(allowRetrySetup, undefined);
          yield* threads
            .streamStoredEventsFrom({
              threadId: launched.threadId,
              afterSequence: afterRetrySequence,
            })
            .pipe(
              Stream.filter(
                (stored) =>
                  stored.event.type === "run.updated" && stored.event.payload.status === "starting",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          assert.isNotNull((yield* threads.getThreadShell(launched.threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "retryPreparation waits for a doomed background reservation spawned after awaitWorkspaceRelease before dispatching retry",
  () =>
    withGitRepo("launch-doomed-bg-vs-retry-", ({ repo }) =>
      Effect.gen(function* () {
        const probeMessageReadEntered = yield* Deferred.make<void>();
        const releaseProbeMessageRead = yield* Deferred.make<void>();
        const retryPassedWorkspaceWait = yield* Deferred.make<void>();
        const bgFiberSeqEntered = yield* Deferred.make<void>();
        const releaseBgFiberSeq = yield* Deferred.make<void>();
        const retryEnteredReservationWait = yield* Deferred.make<void>();
        const retrySetupEntered = yield* Deferred.make<void>();
        const allowRetrySetup = yield* Deferred.make<void>();
        let gateProbeMessages = false;
        let gateBgFiberSeq = false;
        let awaitingReservationWait = false;
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(retrySetupEntered, undefined).pipe(
              Effect.andThen(Deferred.await(allowRetrySetup)),
              Effect.as({ status: "no-script" as const }),
            ),
          wrapSetupTracker: (service) => ({
            ...service,
            awaitWorkspaceRelease: (threadId) =>
              service.awaitWorkspaceRelease(threadId).pipe(
                Effect.tap(() =>
                  Effect.suspend(() => {
                    if (awaitingReservationWait) return Effect.void;
                    awaitingReservationWait = true;
                    return Deferred.succeed(retryPassedWorkspaceWait, undefined).pipe(
                      Effect.asVoid,
                    );
                  }),
                ),
              ),
            trackWorkspaceRetry: (threadId) =>
              service.trackWorkspaceRetry(threadId).pipe(
                Effect.map((retry) => ({
                  ...retry,
                  // Armed strictly AFTER B's Step 4 `awaitWorkspaceRelease` finished, so
                  // subscribing here proves B completed its lock-internal check, exited
                  // `preparationTransitions`, and entered `Effect.raceFirst(attempt.waiter, retry.awaitStop)`.
                  awaitStop: Effect.suspend(() => {
                    if (awaitingReservationWait) {
                      return Deferred.succeed(retryEnteredReservationWait, undefined).pipe(
                        Effect.andThen(retry.awaitStop),
                      );
                    }
                    return retry.awaitStop;
                  }),
                })),
              ),
          }),
          wrapThreads: (service) => ({
            ...service,
            // Only the background preparation fiber calls `getThreadEventSequence`; `retryPreparation`
            // never calls it, so pausing here isolates A's background fiber with zero ambiguity.
            getThreadEventSequence: (threadId) =>
              Effect.gen(function* () {
                const seq = yield* service.getThreadEventSequence(threadId);
                if (gateBgFiberSeq) {
                  gateBgFiberSeq = false;
                  yield* Deferred.succeed(bgFiberSeqEntered, undefined);
                  yield* Deferred.await(releaseBgFiberSeq);
                }
                return seq;
              }),
            getThreadRecords: ((threadId, sections, opts) =>
              Effect.gen(function* () {
                const res = yield* service.getThreadRecords(threadId, sections, opts);
                const sectionList = sections as ReadonlyArray<string>;
                if (gateProbeMessages && sectionList.includes("messages")) {
                  gateProbeMessages = false;
                  yield* Deferred.succeed(probeMessageReadEntered, undefined);
                  yield* Deferred.await(releaseProbeMessageRead);
                }
                return res;
              })) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const threadId = ThreadId.make("thread:doomed-bg-vs-retry");
          yield* threads.dispatch({
            type: "thread.create",
            commandId: CommandId.make("command:doomed-bg:create"),
            threadId,
            projectId,
            title: "Doomed background vs retry",
            branch: null,
            worktreePath: null,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            initialMessage: {
              messageId: MessageId.make("message:doomed-bg:1"),
              text: "Unstarted preparing run",
              attachments: [],
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            },
          });
          const runId = (yield* threads.getThreadProjection(threadId)).runs[0]!.id;

          // Step 1-2: Probe A acquires transition lock + reservation, reads `preparing`, and pauses
          // after reading messages (BEFORE `schedulePreparation` creates any workspace hold).
          gateProbeMessages = true;
          const probeA = yield* launches
            .prepareRun({
              commandId: CommandId.make("command:doomed-bg:probe-a"),
              threadId,
              runId,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(probeMessageReadEntered);

          // Step 3: Archive and unarchive -> run becomes `cancelled` while A holds no workspace hold.
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("command:doomed-bg:archive"),
            threadId,
          });
          yield* threads.dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make("command:doomed-bg:unarchive"),
            threadId,
          });

          // Step 4: Retry B reads `cancelled`, finishes `awaitWorkspaceRelease` immediately
          // (`retryPassedWorkspaceWait`), and blocks waiting on the transition lock held by A.
          const retryB = yield* launches
            .retryPreparation({
              commandId: CommandId.make("command:doomed-bg:retry-b"),
              threadId,
              runId,
            })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(retryPassedWorkspaceWait);

          // Step 5-6: Resume A; A forks its doomed background fiber (holding reservation!) which
          // pauses exclusively in `getThreadEventSequence`, while A drops the transition lock so
          // B reads `cancelled` + active reservation, exits the transition lock, and ACTUALLY
          // enters `Effect.raceFirst(Deferred.await(attempt.waiter), retry.awaitStop)`!
          gateBgFiberSeq = true;
          yield* Deferred.succeed(releaseProbeMessageRead, undefined);
          yield* Fiber.join(probeA);
          yield* Deferred.await(bgFiberSeqEntered);
          yield* Deferred.await(retryEnteredReservationWait);
          assert.isUndefined(retryB.pollUnsafe());
          assert.equal(fixture.setupCalls.length, 0);

          // Step 7-8: Release A's doomed background fiber. It sees `cancelled`, exits, and resolves
          // the reservation waiter -> B wakes up, dispatches retry, and runs setup to `starting`!
          yield* Deferred.succeed(releaseBgFiberSeq, undefined);
          yield* Fiber.join(retryB);
          yield* Deferred.await(retrySetupEntered);
          assert.equal(fixture.setupCalls.length, 1);

          const afterRetrySequence = yield* threads.getThreadEventSequence(threadId);
          yield* Deferred.succeed(allowRetrySetup, undefined);
          yield* threads
            .streamStoredEventsFrom({
              threadId,
              afterSequence: afterRetrySequence,
            })
            .pipe(
              Stream.filter(
                (stored) =>
                  stored.event.type === "run.updated" && stored.event.payload.status === "starting",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          assert.equal((yield* threads.getThreadProjection(threadId)).runs[0]?.status, "starting");
          assert.isNotNull((yield* threads.getThreadShell(threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "retryPreparation rejects a competing retry behind an active preparing reservation, persists its rejected receipt across stop, and allows a fresh commandId",
  () =>
    withGitRepo("launch-competing-retry-interrupt-", ({ repo }) =>
      Effect.gen(function* () {
        let setupCount = 0;
        const firstSetupEntered = yield* Deferred.make<void>();
        const retrySetupEntered = yield* Deferred.make<void>();
        const allowRetrySetup = yield* Deferred.make<void>();
        const lockCheckPaused = yield* Deferred.make<void>();
        const releaseLockCheck = yield* Deferred.make<void>();
        let competingRunReadsRemaining = 0;
        let retryBDispatched = false;
        const retryBCommandId = CommandId.make("command:competing-retry:retry-b");
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Effect.suspend(() => {
              setupCount += 1;
              if (setupCount === 1) {
                return Deferred.succeed(firstSetupEntered, undefined).pipe(
                  Effect.andThen(Effect.never),
                );
              }
              return Deferred.succeed(retrySetupEntered, undefined).pipe(
                Effect.andThen(Deferred.await(allowRetrySetup)),
                Effect.as({ status: "no-script" as const }),
              );
            }),
          wrapThreads: (service) => ({
            ...service,
            getThreadRecords: ((threadId, sections, opts) =>
              Effect.gen(function* () {
                const res = yield* service.getThreadRecords(threadId, sections, opts);
                if (
                  competingRunReadsRemaining > 0 &&
                  (sections as ReadonlyArray<string>).includes("runs") &&
                  "runs" in res &&
                  (res.runs as ReadonlyArray<{ readonly status: string }>)[0]?.status ===
                    "preparing"
                ) {
                  competingRunReadsRemaining -= 1;
                  if (competingRunReadsRemaining === 0) {
                    // Pause B's 2nd `runs` read (inside `preparationTransitions`) right after it
                    // observes `preparing` and before it decides whether to reject.
                    yield* Deferred.succeed(lockCheckPaused, undefined);
                    yield* Deferred.await(releaseLockCheck);
                  }
                }
                return res;
              })) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
            dispatch: ((command) => {
              if (command.type === "prepared-run.retry" && command.commandId === retryBCommandId) {
                retryBDispatched = true;
              }
              return service.dispatch(command);
            }) as ThreadManagement.ThreadManagementService["Service"]["dispatch"],
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const initialCommandId = CommandId.make("command:competing-retry:initial");
          const launched = yield* launches.launch(
            launchInput({
              command: initialCommandId,
              thread: "thread:competing-retry",
              message: "Active preparing run",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;
          yield* Deferred.await(firstSetupEntered);

          // P2-14-01: Reusing a same-thread accepted commandId from a different commandType
          // (`thread.create`) MUST fail with OrchestratorDispatchError rather than replaying
          // `thread.create` as a successful retry!
          const crossTypeError = yield* launches
            .retryPreparation({
              commandId: initialCommandId,
              threadId: launched.threadId,
              runId,
            })
            .pipe(Effect.flip);
          assert.equal(crossTypeError._tag, "OrchestratorDispatchError");

          // Competing retry B arrives while A's background fiber still holds reservation.
          // Even if an independent `run.interrupt` commits right after B's lock-internal read
          // observes `preparing`, B MUST reject directly without dispatching behind A AND persist
          // its rejected command receipt!
          competingRunReadsRemaining = 2;
          const retryB = yield* Effect.exit(
            launches.retryPreparation({
              commandId: retryBCommandId,
              threadId: launched.threadId,
              runId,
            }),
          ).pipe(Effect.forkChild);
          yield* Deferred.await(lockCheckPaused);

          yield* threads.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("command:competing-retry:interrupt"),
            threadId: launched.threadId,
            runId,
            reason: "Independent interrupt",
          });
          yield* Deferred.succeed(releaseLockCheck, undefined);

          const outcome = yield* Fiber.join(retryB);
          assert.isTrue(Exit.isFailure(outcome));
          assert.isFalse(retryBDispatched);

          // Wait for A's interrupted preparation to finish releasing its workspace + reservation.
          yield* setupTracker.awaitWorkspaceRelease(launched.threadId);

          // P1-13-01: Resending the SAME previously-rejected commandId after Stop/cleanup MUST
          // stay rejected with OrchestratorCommandPreviouslyRejectedError and NOT restart setup!
          const resendError = yield* launches
            .retryPreparation({
              commandId: retryBCommandId,
              threadId: launched.threadId,
              runId,
            })
            .pipe(Effect.flip);
          assert.equal(resendError._tag, "OrchestratorCommandPreviouslyRejectedError");
          assert.equal(fixture.setupCalls.length, 1);

          // Contrast: a FRESH commandId succeeds normally and restarts preparation to `starting`!
          const freshRetryCommandId = CommandId.make("command:competing-retry:retry-fresh");
          yield* launches.retryPreparation({
            commandId: freshRetryCommandId,
            threadId: launched.threadId,
            runId,
          });
          yield* Deferred.await(retrySetupEntered);
          assert.equal(fixture.setupCalls.length, 2);

          const afterFreshSeq = yield* threads.getThreadEventSequence(launched.threadId);
          yield* Deferred.succeed(allowRetrySetup, undefined);
          yield* threads
            .streamStoredEventsFrom({
              threadId: launched.threadId,
              afterSequence: afterFreshSeq,
            })
            .pipe(
              Stream.filter(
                (stored) =>
                  stored.event.type === "run.updated" && stored.event.payload.status === "starting",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          assert.isNotNull((yield* threads.getThreadShell(launched.threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "retryPreparation rejects post-release provider-start failures promptly while a long-running async setup script remains live",
  () =>
    withGitRepo("launch-async-setup-no-block-", ({ repo }) =>
      Effect.gen(function* () {
        const asyncSetupDone =
          yield* Deferred.make<ProjectSetupScriptRunner.ProjectSetupScriptCompletion>();
        let asyncSetupInterrupted = false;
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: (setupInput) =>
            Effect.succeed({
              status: "started" as const,
              scriptId: "script-async-setup",
              async: true,
              scriptName: "async-setup",
              scriptCommand: "sleep 999",
              terminalId: "term-async-setup",
              cwd: setupInput.worktreePath,
              completion: Deferred.await(asyncSetupDone).pipe(
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    asyncSetupInterrupted = true;
                  }),
                ),
              ),
            }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const eventSink = yield* EventSink.EventSinkV2;
          const launched = yield* launches.launch(
            launchInput({
              command: CommandId.make("command:async-setup:initial"),
              thread: "thread:async-setup",
              message: "Launch with async setup script",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;

          // Wait until `prepared-run.release` moves the run to `starting` while `asyncSetupDone`
          // is still unresolved (long-running async setup script still running).
          const settled = yield* preparationSettled(launched.threadId);
          const releasedRun = settled.runs[0]!;
          assert.equal(releasedRun.status, "starting");

          // Simulate a post-release provider-start failure (`status: "failed"`, `startedAt: null`,
          // NO workspace preparation failure turn item — does NOT trigger `interruption` stream).
          const failedAt = yield* DateTime.now;
          yield* eventSink.commitCommand({
            commandId: CommandId.make("command:async-setup:provider-start-fail"),
            threadId: launched.threadId,
            commandType: "test.provider-start-failed",
            acceptedAt: failedAt,
            events: [
              {
                id: EventId.make("event:async-setup:provider-start-fail"),
                type: "run.updated",
                threadId: launched.threadId,
                runId: releasedRun.id,
                ...(releasedRun.rootNodeId === null ? {} : { nodeId: releasedRun.rootNodeId }),
                providerInstanceId: releasedRun.providerInstanceId,
                occurredAt: failedAt,
                payload: { ...releasedRun, status: "failed", completedAt: failedAt },
              },
            ],
            effects: [],
          });
          assert.equal(
            (yield* threads.getThreadProjection(launched.threadId)).runs[0]?.status,
            "failed",
          );
          assert.isFalse(asyncSetupInterrupted);

          // retryPreparation MUST reject immediately while the async setup script is STILL live
          // and uninterrupted (if reservation had not been released on `prepared-run.release`,
          // this would time out waiting for `asyncSetupDone`!).
          const retryExit = yield* Effect.exit(
            launches.retryPreparation({
              commandId: CommandId.make("command:async-setup:retry"),
              threadId: launched.threadId,
              runId,
            }),
          ).pipe(Effect.timeoutOption("2 seconds"));
          assert.isTrue(Option.isSome(retryExit));
          assert.isTrue(Option.isSome(retryExit) && Exit.isFailure(retryExit.value));
          assert.isFalse(asyncSetupInterrupted);

          yield* Deferred.succeed(asyncSetupDone, { exitCode: 0, durationMs: 0 });
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "failing prepareRun keeps its reservation and transition lock until prepared-run.fail completes",
  () =>
    withGitRepo("launch-fail-before-release-", ({ repo }) =>
      Effect.gen(function* () {
        const failDispatchEntered = yield* Deferred.make<void>();
        const releaseFailDispatch = yield* Deferred.make<void>();
        const timeline: Array<string> = [];
        let failNextMessagesRead = false;
        let recordRunReadsAfterPause = false;
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          wrapThreads: (service) => ({
            ...service,
            getThreadRecords: ((threadId, sections, opts) => {
              const sectionList = sections as ReadonlyArray<string>;
              if (recordRunReadsAfterPause && sectionList.includes("runs")) {
                timeline.push("probe-b-read-runs");
              }
              if (failNextMessagesRead && sectionList.includes("messages")) {
                failNextMessagesRead = false;
                return Effect.fail({
                  _tag: "MockTransientMessageReadError",
                  message: "Transient message read failure",
                }) as never;
              }
              return service.getThreadRecords(threadId, sections, opts);
            }) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
            dispatch: ((command) => {
              if (command.type === "prepared-run.fail") {
                return Effect.gen(function* () {
                  yield* Deferred.succeed(failDispatchEntered, undefined);
                  yield* Deferred.await(releaseFailDispatch);
                  const res = yield* service.dispatch(command);
                  timeline.push("fail-dispatch-finished");
                  return res;
                });
              }
              return service.dispatch(command);
            }) as ThreadManagement.ThreadManagementService["Service"]["dispatch"],
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const threadId = ThreadId.make("thread:fail-before-release");
          const created = yield* threads.dispatch({
            type: "thread.create",
            commandId: CommandId.make("command:fail-before-release:create"),
            threadId,
            projectId,
            title: "Unprepared run",
            branch: null,
            worktreePath: null,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            initialMessage: {
              messageId: MessageId.make("message:fail-before-release:1"),
              text: "Unstarted preparing run",
              attachments: [],
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            },
          });
          const runId = (yield* threads.getThreadProjection(threadId)).runs[0]!.id;
          assert.isDefined(created);

          // Probe A acquires reservation, reads `preparing`, fails reading messages, and pauses
          // while persisting `prepared-run.fail`.
          failNextMessagesRead = true;
          const probeA = yield* launches
            .prepareRun({
              commandId: CommandId.make("command:fail-before-release:probe-a"),
              threadId,
              runId,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(failDispatchEntered);

          // While A is persisting `prepared-run.fail`, concurrent Probe B MUST wait on the
          // transition lock rather than claiming the run and starting a doomed preparation!
          recordRunReadsAfterPause = true;
          const probeB = yield* launches
            .prepareRun({
              commandId: CommandId.make("command:fail-before-release:probe-b"),
              threadId,
              runId,
            })
            .pipe(Effect.forkChild({ startImmediately: true }));
          assert.deepStrictEqual(timeline, []);

          yield* Deferred.succeed(releaseFailDispatch, undefined);
          yield* Fiber.join(probeA);
          yield* Fiber.join(probeB);

          assert.deepStrictEqual(timeline, ["fail-dispatch-finished", "probe-b-read-runs"]);
          assert.equal(fixture.setupCalls.length, 0);
          assert.equal((yield* threads.getThreadProjection(threadId)).runs[0]?.status, "failed");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live(
  "retries cancelled unstarted worktree preparation and deduplicates retryPreparation against concurrent prepareRun",
  () =>
    withGitRepo("launch-retry-cancelled-dedup-", ({ repo }) =>
      Effect.gen(function* () {
        let setupCount = 0;
        const firstSetupEntered = yield* Deferred.make<void>();
        const retrySetupEntered = yield* Deferred.make<void>();
        const allowRetrySetup = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Effect.suspend(() => {
              setupCount += 1;
              if (setupCount === 1) {
                return Deferred.succeed(firstSetupEntered, undefined).pipe(
                  Effect.andThen(Effect.never),
                );
              }
              return Deferred.succeed(retrySetupEntered, undefined).pipe(
                Effect.andThen(Deferred.await(allowRetrySetup)),
                Effect.as({ status: "no-script" as const }),
              );
            }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const initialCommandId = CommandId.make("command:launch:retry-cancelled:initial");
          const launched = yield* launches.launch(
            launchInput({
              command: initialCommandId,
              thread: "thread:retry-cancelled",
              message: "Prepare then archive",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          );
          const runId = launched.projection.runs[0]!.id;
          yield* Deferred.await(firstSetupEntered);

          // Archive while preparing cancels the unstarted worktree-prep run and cleans up its checkout.
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("command:launch:retry-cancelled:archive"),
            threadId: launched.threadId,
          });
          yield* threads.dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make("command:launch:retry-cancelled:unarchive"),
            threadId: launched.threadId,
          });
          assert.equal(
            (yield* threads.getThreadProjection(launched.threadId)).runs[0]?.status,
            "cancelled",
          );

          // retryPreparation with a fresh commandId re-prepares the cancelled run; a concurrent
          // prepareRun with the original launchCommandId must NOT launch an overlapping worktree!
          yield* launches.retryPreparation({
            commandId: CommandId.make("command:launch:retry-cancelled:retry-1"),
            threadId: launched.threadId,
            runId,
          });
          yield* Deferred.await(retrySetupEntered);
          assert.equal(fixture.setupCalls.length, 2);

          yield* launches.prepareRun({
            commandId: initialCommandId,
            threadId: launched.threadId,
            runId,
          });
          assert.equal(fixture.setupCalls.length, 2);

          const afterRetrySequence = yield* threads.getThreadEventSequence(launched.threadId);
          yield* Deferred.succeed(allowRetrySetup, undefined);
          yield* threads
            .streamStoredEventsFrom({
              threadId: launched.threadId,
              afterSequence: afterRetrySequence,
            })
            .pipe(
              Stream.filter(
                (stored) =>
                  stored.event.type === "run.updated" && stored.event.payload.status === "starting",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          const settled = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(settled.runs[0]?.status, "starting");
          assert.equal(fixture.setupCalls.length, 2);
          assert.isNotNull((yield* threads.getThreadShell(launched.threadId))?.worktreePath);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);
