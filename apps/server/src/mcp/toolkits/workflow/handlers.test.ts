import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  type DiscussionAction,
  type WorkflowHook,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStartDiscussionImplementationInput,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { DISCUSSION_READ_RESULT_MAX_BYTES, type DiscussionReadResult } from "./discussionRead.ts";
import * as WorkflowHandlers from "./handlers.ts";
import { WorkflowToolkit } from "./tools.ts";

const fullAccess = { sessionId: "session-1", label: "t3 CLI", access: "full-access" } as const;
const supervised = { sessionId: "session-2", label: "Bot", access: "approval-required" } as const;

const handlersWith = (
  workflows: Partial<Workflows.Workflows["Service"]>,
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
) =>
  McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layer,
        ProviderRegistry.layerEmpty,
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:workflow"),
          requestNamespace: "client:workflow",
          thread: undefined,
          client: fullAccess,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          ...scope,
        }),
        Layer.succeed(
          Workflows.Workflows,
          Workflows.Workflows.of({ ...Workflows.disabled, ...workflows }),
        ),
      ),
    ),
  );

type WorkflowCallInput = { readonly [key: string]: Schema.Json };

const makeRun = (runId: string): WorkflowRun => ({
  runId,
  workflow: "review",
  version: 1,
  title: runId,
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-20T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  endedAt: "2026-11-20T00:00:00.000Z",
});

const emptyRun = { run: makeRun("run-1"), steps: [], references: [], questions: [] };
const call = (input: WorkflowCallInput) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("t3_workflow", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const changes: ReadonlyArray<WorkflowCallInput> = [
  { action: "updateDiscussion", runId: "run-1", turn: 0, change: { _tag: "delete" } },
  { action: "start", workflow: "release", idempotencyKey: "trial" },
  { action: "signal", runId: "run-1", wait: "review", value: { choice: "yes" } },
  { action: "resume", runId: "run-1" },
  { action: "cancel", runId: "run-1" },
  { action: "withdraw", runId: "run-1", wait: "review" },
  { action: "store_set", key: "switch", value: true },
  { action: "store_delete", key: "switch" },
];

it.effect("a caller below the broadest mode reads runs but does not start or change them", () =>
  Effect.gen(function* () {
    const reached: Array<string> = [];
    const reach = (name: string) => () => Effect.sync(() => void reached.push(name));
    const results = yield* Effect.forEach(
      [...changes, { action: "list" as const }, { action: "questions" as const }],
      call,
    ).pipe(
      Effect.provide(
        handlersWith(
          {
            start: () => Effect.sync(() => (reached.push("start"), { runId: "run-1" })),
            signal: () => Effect.sync(() => (reached.push("signal"), "delivered" as const)),
            resume: reach("resume"),
            cancel: reach("cancel"),
            updateDiscussion: reach("updateDiscussion"),
            withdraw: () => Effect.sync(() => (reached.push("withdraw"), "withdrawn" as const)),
            storeSet: reach("storeSet"),
            storeDelete: reach("storeDelete"),
            list: () => Effect.succeed([]),
            questions: Effect.succeed([]),
          },
          { client: supervised },
        ),
      ),
    );
    for (const result of results.slice(0, changes.length)) {
      expect(result).toMatchObject({ code: "capability_denied" });
    }
    expect(reached).toEqual([]);
    expect(results.slice(changes.length)).toEqual([{ runs: [] }, { questions: [] }]);
  }),
);

it.effect(
  "discussion reads and changes preserve the queued turn, and deletion needs no second read",
  () =>
    Effect.gen(function* () {
      const runId = "room";
      const participants = ["A", "B"].map((name) => ({
        name,
        instanceId: ProviderInstanceId.make("codex"),
        model: "test",
      }));
      const chat = { visibility: "public", recipients: [0], automatic: false, quotes: [] } as const;
      const discussion = {
        project: "project",
        baseRef: "main",
        question: "Start",
        mode: "chat",
        chat,
        participants,
      } as const;
      const queuedDiscussion = {
        turn: 1,
        message: {
          ...chat,
          question: "Next",
          models: participants.map(({ model }) => ({ model })),
        },
      };
      const updates: DiscussionAction[] = [];
      const detail = {
        ...emptyRun,
        run: { ...makeRun(runId), workflow: DISCUSSION_WORKFLOW },
        discussion,
        queuedDiscussion,
      };
      const results = yield* Effect.forEach(
        [
          { action: "read", runId },
          { action: "updateDiscussion", runId, turn: 0, change: { _tag: "pin" } },
          { action: "updateDiscussion", runId, turn: 1, change: { _tag: "delete" } },
        ] satisfies WorkflowCallInput[],
        call,
      ).pipe(
        Effect.provide(
          handlersWith({
            get: () => Effect.succeed(detail),
            updateDiscussion: (input) =>
              Effect.sync(() => {
                updates.push(input);
              }),
          }),
        ),
      );
      expect(updates).toEqual([
        { runId, turn: 0, action: { _tag: "pin" } },
        { runId, turn: 1, action: { _tag: "delete" } },
      ]);
      expect(results).toEqual([detail, detail, {}]);
    }),
);

it.effect("hook paths go only to a caller at the broadest mode", () =>
  Effect.gen(function* () {
    const hooks: ReadonlyArray<WorkflowHook> = [
      { workflow: "release", name: "push", path: "/api/hooks/wf-release.push/token" },
    ];
    const read = (client: McpInvocationContext.McpClientCaller) =>
      call({ action: "hooks" }).pipe(
        Effect.provide(handlersWith({ hooks: Effect.succeed(hooks) }, { client })),
      );
    expect(yield* read(fullAccess)).toEqual({ hooks });
    const refused = yield* read(supervised);
    expect(refused).toMatchObject({ code: "capability_denied" });
    expect(JSON.stringify(refused)).not.toContain("token");
  }),
);

it.effect("under an administrator's ceiling, a caller at the ceiling starts runs", () =>
  Effect.gen(function* () {
    const start: WorkflowCallInput = {
      action: "start",
      workflow: "release",
      idempotencyKey: "trial",
    };
    const started: Array<string> = [];
    const workflows = {
      start: (name: string) => Effect.sync(() => (started.push(name), { runId: "run-1" })),
      get: () => Effect.succeed(emptyRun),
    };
    const narrowedTo = (runtimeMode: "auto" | "approval-required") => ({
      runtimeModeCeiling: "auto" as const,
      client: { ...fullAccess, narrowedTo: { runtimeMode, interactionMode: "default" as const } },
    });
    expect(
      yield* call(start).pipe(Effect.provide(handlersWith(workflows, narrowedTo("auto")))),
    ).toEqual(emptyRun);
    expect(started).toEqual(["release"]);
    expect(
      yield* call(start).pipe(
        Effect.provide(handlersWith(workflows, narrowedTo("approval-required"))),
      ),
    ).toMatchObject({ code: "capability_denied" });
    expect(started).toEqual(["release"]);
  }),
);

it.effect(
  "the server refuses a thread's call, so no answer sent through the tool lacks a client",
  () =>
    Effect.gen(function* () {
      const named: Array<string | undefined> = [];
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:workflow"),
        requestNamespace: "client:workflow",
        thread: undefined,
        client: fullAccess,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      };
      const thread = {
        threadId: ThreadId.make("thread:triage"),
        providerSessionId: "provider:triage",
        providerInstanceId: ProviderInstanceId.make("codex"),
      };
      const result = yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const answer = (invocation: McpInvocationContext.McpInvocationScope) =>
          server
            .callTool({
              name: "t3_workflow",
              arguments: {
                action: "signal",
                runId: "run-1",
                wait: "review",
                value: { choice: "Yes" },
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
              Effect.provideService(
                McpSchema.McpServerClient,
                McpSchema.McpServerClient.of({
                  clientId: 1,
                  protocolVersion: "2025-06-18",
                  clientCapabilities: {},
                  clientInfo: { name: "workflow-test", version: "1" },
                  initializePayload: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "workflow-test", version: "1" },
                  },
                  getClient: Effect.die("unused"),
                }),
              ),
            );
        // A full-access thread with every capability, and with or without a client beside it.
        const refusals = yield* Effect.forEach(
          [
            { ...scope, client: undefined, thread },
            { ...scope, thread },
          ],
          (invocation) => answer(invocation).pipe(Effect.flip),
        );
        const sent = yield* answer(scope);
        return { refusals: refusals.map((error) => error.message), sent: sent.isError };
      }).pipe(
        Effect.provide(
          McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(ProviderRegistry.layerEmpty),
            Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provide(
              Layer.succeed(
                Workflows.Workflows,
                Workflows.Workflows.of({
                  ...Workflows.disabled,
                  signal: (_address, _value, options) =>
                    Effect.sync(() => (named.push(options.answeredBy), "delivered" as const)),
                }),
              ),
            ),
          ),
        ),
      );
      expect(result.refusals).toEqual([
        "Tool 't3_workflow' not found",
        "Tool 't3_workflow' not found",
      ]);
      expect(result.sent).toBe(false);
      expect(named).toEqual(["t3 CLI"]);
    }),
);

it.effect("a paged list asks for one run more than its limit to say whether more follow", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const runs = ["r1", "r2", "r3"].map(makeRun);
    const workflows = {
      list: (filter?: { readonly limit?: number }) =>
        Effect.sync(() => (asked.push(filter), runs.slice(0, filter?.limit))),
    };
    const listed = (input: WorkflowCallInput) =>
      call({ action: "list", ...input }).pipe(Effect.provide(handlersWith(workflows)));
    expect(yield* listed({ limit: 2 })).toEqual({ runs: runs.slice(0, 2), more: true });
    expect(yield* listed({ limit: 3, before: "r0" })).toEqual({ runs, more: false });
    expect(yield* listed({})).toEqual({ runs });
    expect(asked).toEqual([
      { result: "preview", limit: 3 },
      { result: "preview", limit: 4, before: "r0" },
      { result: "preview" },
    ]);
  }),
);

const callDiscussionRead = (input: WorkflowCallInput) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("t3_discussion_read", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const makeStep = (
  name: string,
  result: Schema.Json,
  overrides: Partial<WorkflowStep> = {},
): WorkflowStep => ({
  name,
  kind: "agent",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: `thread-secret-${name}`,
  turnId: `turn-secret-${name}`,
  environmentId: null,
  result,
  said: null,
  startedAt: "2026-11-20T00:00:00.000Z",
  endedAt: "2026-11-20T00:00:01.000Z",
  ...overrides,
});

const makeParticipants = (names: ReadonlyArray<string>) =>
  names.map((name, index) => ({
    name,
    instanceId: ProviderInstanceId.make("codex"),
    model: `model-${index}`,
  }));

it.effect(
  "t3_discussion_read returns only public turns, summaries, and published quotes without leaking private chats or thread ids",
  () =>
    Effect.gen(function* () {
      const participants = makeParticipants(["Alice", "Bob", "Carol"]);
      const dave = {
        name: "Dave",
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "model-dave",
      };
      const models = participants.map(({ model }) => ({ model }));
      const turn4Members = [...participants, dave];
      const turn4Models = turn4Members.map(({ model }) => ({ model }));

      const detail = {
        run: {
          ...makeRun("disc-1"),
          workflow: DISCUSSION_WORKFLOW,
          title: "Sync protocol room",
          status: "waiting" as const,
        },
        discussion: {
          project: "project:core",
          baseRef: "main",
          question: "Design the sync protocol",
          mode: "chat",
          chat: {
            visibility: "public",
            recipients: [0, 1, 2],
            automatic: true,
            followUps: 2,
            quotes: [],
          },
          participants,
        },
        queuedDiscussion: {
          turn: 5,
          message: {
            visibility: "single",
            recipients: [0],
            automatic: false,
            quotes: [],
            question: "Queued private secret",
            models: turn4Models,
          },
        },
        references: [
          {
            kind: "thread",
            key: "thread-ref-secret",
            address: { threadId: "thread-ref-secret" },
            title: "Discussion · Alice",
            url: null,
            state: null,
            steps: ["reply-0-0-0"],
            origin: "step",
          },
        ],
        questions: [],
        steps: [
          makeStep("reply-0-0-0", "Alice public opening"),
          makeStep("reply-0-0-1", "Bob public opening"),
          makeStep("reply-0-1-0", DISCUSSION_PASS),
          makeStep("reply-0-1-1", "Bob public follow-up"),
          makeStep("summary-0", {
            member: 0,
            instanceId: ProviderInstanceId.make("codex"),
            author: "Alice",
            model: "model-0",
            headline: "Protocol consensus",
            conclusions: [],
            disagreements: [],
            decisions: [],
            markdown: "## Consensus\nUse cursor-based sync.",
          }),
          makeStep(
            "message-1",
            {
              visibility: "single",
              recipients: [0],
              automatic: false,
              quotes: [],
              question: "Private DM secret",
              models,
            },
            { kind: "wait", threadId: null, turnId: undefined },
          ),
          makeStep("reply-1-0-0", "Shared private Alice answer"),
          makeStep("summary-1", {
            author: "Alice",
            model: "model-0",
            headline: "Private summary secret",
            conclusions: [],
            disagreements: [],
            decisions: [],
            markdown: "Private summary body secret",
          }),
          makeStep(
            "message-2",
            {
              visibility: "group",
              audience: [0, 1],
              recipients: [0, 1],
              automatic: true,
              quotes: [],
              question: "Group side chat secret",
              models,
            },
            { kind: "wait", threadId: null, turnId: undefined },
          ),
          makeStep("reply-2-0-0", "Group Alice secret"),
          makeStep("summary-2", {
            author: "Bob",
            model: "model-1",
            headline: "Group summary secret",
            conclusions: [],
            disagreements: [],
            decisions: [],
            markdown: "Group summary body secret",
          }),
          makeStep(
            "message-3",
            {
              visibility: "independent",
              recipients: [0, 1],
              automatic: false,
              quotes: [],
              question: "Independent question secret",
              models,
            },
            { kind: "wait", threadId: null, turnId: undefined },
          ),
          makeStep("reply-3-0-0", "Published independent insight"),
          makeStep("reply-3-0-1", "Unshared independent secret"),
          makeStep(
            "member-0",
            { _tag: "add", participant: dave },
            { kind: "step", threadId: null, turnId: undefined },
          ),
          makeStep(
            "member-1",
            { _tag: "remove", member: 2 },
            { kind: "step", threadId: null, turnId: undefined },
          ),
          makeStep(
            "message-4",
            {
              visibility: "public",
              recipients: [0, 3],
              automatic: false,
              quotes: ["reply-3-0-0"],
              shares: ["reply-1-0-0"],
              question: "Bring those into the public room",
              models: turn4Models,
              members: turn4Members,
              removedMembers: [2],
            },
            { kind: "wait", threadId: null, turnId: undefined },
          ),
          makeStep("reply-4-0-3", "Dave public synthesis"),
          makeStep("summary-4", {
            author: "Dave",
            model: "model-dave",
            headline: "Legacy structured summary",
            conclusions: [{ text: "Adopt v2", members: ["Alice", "Dave"] }],
            disagreements: [],
            decisions: ["Ship milestone 1"],
          }),
        ],
      } satisfies WorkflowRunDetail;

      const layer = handlersWith({ get: () => Effect.succeed(detail) }, { workflows: true });

      const publicResult = (yield* callDiscussionRead({ runId: "disc-1" }).pipe(
        Effect.provide(layer),
      )) as DiscussionReadResult;

      expect(publicResult.runId).toBe("disc-1");
      expect(publicResult.title).toBe("Sync protocol room");
      expect(publicResult.project).toBe("project:core");
      expect(publicResult.view).toBe("public");
      expect(publicResult.totalPublicTurns).toBe(2);
      expect(publicResult.hasMore).toBe(false);
      expect(publicResult.nextAfterTurn).toBeNull();
      expect(publicResult.participants).toEqual([
        { name: "Alice", model: "model-0" },
        { name: "Bob", model: "model-1" },
        { name: "Carol", model: "model-2", removed: true },
        { name: "Dave", model: "model-dave" },
      ]);
      expect(publicResult.turns.map((turn) => turn.turn)).toEqual([0, 4]);
      expect(
        publicResult.turns[0]?.replies?.map((reply) => [reply.step, reply.pass, reply.author]),
      ).toEqual([
        ["reply-0-0-0", 0, "Alice"],
        ["reply-0-0-1", 0, "Bob"],
        ["reply-0-1-1", 1, "Bob"],
      ]);
      expect(publicResult.turns[0]?.summary).toMatchObject({
        step: "summary-0",
        author: "Alice",
        headline: "Protocol consensus",
        text: "## Consensus\nUse cursor-based sync.",
      });
      expect(publicResult.turns[1]?.quotes).toEqual([
        {
          step: "reply-3-0-0",
          author: "Alice",
          text: "Published independent insight",
          textTruncated: false,
        },
        {
          step: "reply-1-0-0",
          author: "Alice",
          text: "Shared private Alice answer",
          textTruncated: false,
        },
      ]);
      expect(publicResult.turns[1]?.summary?.text).toContain("Adopt v2 (Alice, Dave)");
      expect(publicResult.turns[1]?.summary?.text).toContain("Ship milestone 1");

      const serialized = JSON.stringify(publicResult);
      for (const secret of [
        "Private DM secret",
        "Private summary",
        "Group side chat secret",
        "Group Alice secret",
        "Group summary",
        "Independent question secret",
        "Unshared independent secret",
        "Queued private secret",
        "thread-secret",
        "turn-secret",
        "thread-ref-secret",
        DISCUSSION_PASS,
      ]) {
        expect(serialized).not.toContain(secret);
      }

      const summaryView = (yield* callDiscussionRead({
        runId: "disc-1",
        view: "summary",
      }).pipe(Effect.provide(layer))) as DiscussionReadResult;
      expect(summaryView.turns.map((turn) => [turn.turn, turn.replyCount, turn.replies])).toEqual([
        [0, 3, undefined],
        [4, 1, undefined],
      ]);
      expect(summaryView.turns[0]?.summary?.headline).toBe("Protocol consensus");

      const publishedQuoteStep = (yield* callDiscussionRead({
        runId: "disc-1",
        step: "reply-3-0-0",
      }).pipe(Effect.provide(layer))) as DiscussionReadResult;
      expect(publishedQuoteStep.step).toMatchObject({
        step: "reply-3-0-0",
        turn: 4,
        kind: "quote",
        text: "Published independent insight",
      });

      for (const forbidden of [
        { runId: "disc-1", turn: 1 },
        { runId: "disc-1", turn: 2 },
        { runId: "disc-1", turn: 3 },
        { runId: "disc-1", step: "reply-3-0-1" },
        { runId: "disc-1", step: "reply-2-0-0" },
        { runId: "disc-1", step: "summary-2" },
        { runId: "disc-1", step: "message-1" },
      ]) {
        expect(yield* callDiscussionRead(forbidden).pipe(Effect.provide(layer))).toMatchObject({
          code: "invalid_request",
        });
      }
    }),
);

it.effect(
  "t3_discussion_read reports active public replies and summaries while the workflow waits",
  () =>
    Effect.gen(function* () {
      const participants = makeParticipants(["Alice", "Bob", "Carol"]);
      const runId = "disc-live";
      const detail = {
        ...emptyRun,
        run: { ...makeRun(runId), workflow: DISCUSSION_WORKFLOW, status: "waiting" },
        discussion: {
          project: "project:core",
          baseRef: "main",
          question: "Opening",
          mode: "chat",
          chat: { visibility: "public", recipients: [0], automatic: false, quotes: [] },
          participants,
        },
      } satisfies WorkflowRunDetail;
      const running = (name: string) =>
        makeStep(name, "unfinished text", { status: "running", endedAt: null });
      const read = (
        steps: WorkflowStep[],
        discussion: WorkflowRunDetail["discussion"] = detail.discussion,
      ) =>
        callDiscussionRead({ runId }).pipe(
          Effect.provide(
            handlersWith(
              { get: () => Effect.succeed({ ...detail, discussion, steps }) },
              { workflows: true },
            ),
          ),
        );
      const message = {
        question: "Review",
        recipients: [1],
        automatic: false,
        quotes: [],
        models: [{ model: "model-0" }, { model: "chosen" }, { model: "model-2" }],
      };
      const result = (yield* read([
        makeStep("message-32", { ...message, visibility: "public" }),
        running("reply-32-0-1"),
      ])) as DiscussionReadResult;
      expect(result.status).toBe("running");
      expect(result.turns.at(-1)).toEqual({
        turn: 32,
        question: "Review",
        replyCount: 0,
        replies: [],
        inProgressReplies: [{ step: "reply-32-0-1", pass: 0, author: "Bob", model: "chosen" }],
      });
      expect(yield* read([running("summary-0")])).toMatchObject({
        status: "running",
        turns: [{ turn: 0, summaryInProgress: true }],
      });

      for (const scope of [
        { visibility: "single" },
        { visibility: "group", audience: [0, 1] },
        { visibility: "independent", recipients: [0, 1] },
      ]) {
        const privateResult = (yield* read([
          makeStep("message-1", { ...message, ...scope }),
          running("reply-1-0-1"),
          running("summary-1"),
        ])) as DiscussionReadResult;
        expect(privateResult.status).toBe("waiting");
        expect(privateResult.turns).toEqual([
          { turn: 0, question: "Opening", replyCount: 0, replies: [] },
        ]);
      }

      const { chat: _, ...legacy } = detail.discussion;
      expect(
        yield* read(
          [makeStep("publish", { choice: "Only Bob" }, { kind: "ask" }), running("second-0")],
          { ...legacy, mode: "host" },
        ),
      ).toMatchObject({
        status: "running",
        turns: [
          { inProgressReplies: [{ step: "second-0", pass: 1, author: "Bob", model: "model-1" }] },
        ],
      });
    }),
);

it.effect(
  "t3_discussion_read enforces the 30 KB UTF-8 budget, pages public turns, and slices long steps safely across surrogate pairs",
  () =>
    Effect.gen(function* () {
      const participants = makeParticipants(["Alice", "Bob"]);
      const models = participants.map(({ model }) => ({ model }));
      const longReply = "你好🔥".repeat(4_000);
      const makePublicMessage = (question: string) => ({
        visibility: "public" as const,
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question,
        models,
      });

      const steps: Array<WorkflowStep> = [
        makeStep("reply-0-0-0", longReply),
        makeStep("reply-0-0-1", "测".repeat(5_000)),
        makeStep("reply-0-1-1", null, { status: "running", endedAt: null }),
      ];
      for (let turn = 1; turn <= 4; turn++) {
        steps.push(
          makeStep(`message-${turn}`, makePublicMessage(`Turn ${turn} question`), {
            kind: "wait",
            threadId: null,
            turnId: undefined,
          }),
          makeStep(`reply-${turn}-0-0`, `Turn ${turn} ` + "汉".repeat(4_000)),
          makeStep(`reply-${turn}-0-1`, `Turn ${turn} ` + "字".repeat(4_000)),
        );
      }

      const detail = {
        run: {
          ...makeRun("disc-big"),
          workflow: DISCUSSION_WORKFLOW,
          title: "Large CJK discussion",
          status: "waiting" as const,
        },
        discussion: {
          project: "project:core",
          baseRef: "main",
          question: "Turn 0 question",
          mode: "chat" as const,
          chat: { visibility: "public" as const, recipients: [0, 1], automatic: true, quotes: [] },
          participants,
        },
        references: [],
        questions: [],
        steps,
      } satisfies WorkflowRunDetail;
      const layer = handlersWith({ get: () => Effect.succeed(detail) }, { workflows: true });

      const seenTurns: Array<number> = [];
      let afterTurn: number | undefined;
      for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
        const page = (yield* callDiscussionRead({
          runId: "disc-big",
          maxCharsPerReply: 5_000,
          ...(afterTurn === undefined ? {} : { afterTurn }),
        }).pipe(Effect.provide(layer))) as DiscussionReadResult;

        expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThanOrEqual(
          DISCUSSION_READ_RESULT_MAX_BYTES,
        );
        expect(page.turns.length).toBeGreaterThan(0);
        if (pageIndex === 0) {
          expect(page.turns[0]?.inProgressReplies).toEqual([
            { step: "reply-0-1-1", pass: 1, author: "Bob", model: "model-1" },
          ]);
        }
        seenTurns.push(...page.turns.map((turn) => turn.turn));
        if (!page.hasMore) {
          expect(page.nextAfterTurn).toBeNull();
          break;
        }
        expect(page.nextAfterTurn).toBe(page.turns.at(-1)?.turn);
        afterTurn = page.nextAfterTurn!;
      }
      expect(seenTurns).toEqual([0, 1, 2, 3, 4]);

      let reconstructed = "";
      let textOffset = 0;
      let chunks = 0;
      while (chunks < 10) {
        chunks++;
        const chunk = (yield* callDiscussionRead({
          runId: "disc-big",
          step: "reply-0-0-0",
          textOffset,
        }).pipe(Effect.provide(layer))) as DiscussionReadResult;

        expect(Buffer.byteLength(JSON.stringify(chunk), "utf8")).toBeLessThanOrEqual(
          DISCUSSION_READ_RESULT_MAX_BYTES,
        );
        expect(chunk.step?.text.isWellFormed()).toBe(true);
        reconstructed += chunk.step?.text ?? "";
        if (!chunk.step?.textTruncated) {
          expect(chunk.nextTextOffset).toBeUndefined();
          break;
        }
        expect(chunk.nextTextOffset).toBe(chunk.step.nextTextOffset);
        textOffset = chunk.nextTextOffset!;
      }
      expect(chunks).toBeGreaterThan(1);
      expect(reconstructed).toBe(longReply);
    }),
);

it.effect(
  "t3_discussion_read enforces workflows gating, rejects non-discussions, stays callable by threads while t3_workflow stays hidden, and forwards remote environmentId",
  () =>
    Effect.gen(function* () {
      let localGets = 0;
      const nonDiscussionLayer = handlersWith(
        {
          get: () =>
            Effect.sync(() => {
              localGets++;
              return emptyRun;
            }),
        },
        { workflows: true },
      );

      expect(
        yield* callDiscussionRead({ runId: "run-1" }).pipe(Effect.provide(nonDiscussionLayer)),
      ).toMatchObject({ code: "invalid_request" });
      expect(localGets).toBe(1);

      expect(
        yield* callDiscussionRead({ runId: "run-1" }).pipe(
          Effect.provide(
            handlersWith(
              {
                get: () => Effect.die("must not query workflows while setting is off"),
              },
              { workflows: false },
            ),
          ),
        ),
      ).toMatchObject({ code: "capability_denied" });

      const forwarded: Array<{
        readonly target: EnvironmentId;
        readonly tool: string;
        readonly arguments: Record<string, unknown>;
      }> = [];
      const remoteEnv = EnvironmentId.make("environment:remote-peer");
      const remoteResult: DiscussionReadResult = {
        runId: "disc-remote",
        title: "Remote room",
        status: "waiting",
        project: "project:remote",
        participants: [{ name: "Alice", model: "m0" }],
        view: "public",
        totalPublicTurns: 0,
        turns: [],
        hasMore: false,
        nextAfterTurn: null,
      };
      const layerPeerClient = Layer.succeed(
        PeerMcpClient.PeerMcpClient,
        PeerMcpClient.PeerMcpClient.of({
          call: (input) =>
            Effect.sync(() => {
              forwarded.push({
                target: input.environmentId,
                tool: input.tool,
                arguments: input.arguments,
              });
              return remoteResult as never;
            }),
        }),
      );
      const layerPeerForwarding = PeerForwarding.layer.pipe(
        Layer.provide(layerPeerClient),
        Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "workflow-forwarding" })),
      );
      const forwardingLayer = handlersWith(
        { get: () => Effect.die("remote environmentId should not hit local workflows") },
        { workflows: true },
      ).pipe(Layer.provide(layerPeerForwarding));
      expect(
        yield* callDiscussionRead({
          runId: "disc-remote",
          environmentId: remoteEnv,
        }).pipe(Effect.provide(forwardingLayer)),
      ).toEqual(remoteResult);
      expect(forwarded).toEqual([
        {
          target: remoteEnv,
          tool: "t3_discussion_read",
          arguments: { runId: "disc-remote" },
        },
      ]);

      const discussionDetail = {
        run: {
          ...makeRun("disc-live"),
          workflow: DISCUSSION_WORKFLOW,
          title: "Live room",
          status: "waiting" as const,
        },
        discussion: {
          project: "project:core",
          baseRef: "main",
          question: "Hello",
          mode: "chat" as const,
          chat: { visibility: "public" as const, recipients: [0, 1], automatic: false, quotes: [] },
          participants: makeParticipants(["Alice", "Bob"]),
        },
        references: [],
        questions: [],
        steps: [makeStep("reply-0-0-0", "Hi from Alice")],
      } satisfies WorkflowRunDetail;

      const baseScope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:workflow"),
        requestNamespace: "thread:caller",
        thread: {
          threadId: ThreadId.make("thread:caller"),
          providerSessionId: "provider:caller",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      };

      const serverChecks = yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const invoke = (
          name: string,
          args: Record<string, unknown>,
          scope: McpInvocationContext.McpInvocationScope,
        ) =>
          server.callTool({ name, arguments: args }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(
              McpSchema.McpServerClient,
              McpSchema.McpServerClient.of({
                clientId: 1,
                protocolVersion: "2025-06-18",
                clientCapabilities: {},
                clientInfo: { name: "workflow-test", version: "1" },
                initializePayload: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "workflow-test", version: "1" },
                },
                getClient: Effect.die("unused"),
              }),
            ),
          );

        const offRefusal = yield* invoke(
          "t3_discussion_read",
          { runId: "disc-live" },
          { ...baseScope, workflows: false },
        ).pipe(Effect.flip);
        const workflowRefusal = yield* invoke(
          "t3_workflow",
          { action: "read", runId: "disc-live" },
          { ...baseScope, workflows: true },
        ).pipe(Effect.flip);
        const threadRead = yield* invoke(
          "t3_discussion_read",
          { runId: "disc-live" },
          { ...baseScope, workflows: true },
        );
        const readOnlyClientRead = yield* invoke(
          "t3_discussion_read",
          { runId: "disc-live" },
          {
            ...baseScope,
            thread: undefined,
            client: { sessionId: "ro-1", label: "Reader", access: "read-only" },
            workflows: true,
          },
        );
        return {
          offMessage: offRefusal.message,
          workflowMessage: workflowRefusal.message,
          threadReadError: threadRead.isError,
          readOnlyError: readOnlyClientRead.isError,
        };
      }).pipe(
        Effect.provide(
          McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(ProviderRegistry.layerEmpty),
            Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provide(
              Layer.succeed(
                Workflows.Workflows,
                Workflows.Workflows.of({
                  ...Workflows.disabled,
                  get: () => Effect.succeed(discussionDetail),
                }),
              ),
            ),
          ),
        ),
      );

      expect(serverChecks).toEqual({
        offMessage: "Tool 't3_discussion_read' not found",
        workflowMessage: "Tool 't3_workflow' not found",
        threadReadError: false,
        readOnlyError: false,
      });
    }),
);

it.effect("t3_discussion_read never exposes a private opening turn's question via run.title", () =>
  Effect.gen(function* () {
    const participants = makeParticipants(["Alice", "Bob"]);
    const models = participants.map(({ model }) => ({ model }));
    const secretOpening = "Top-secret HR compensation plan";

    const privateOnly = {
      run: {
        ...makeRun("disc-private-open"),
        workflow: DISCUSSION_WORKFLOW,
        title: secretOpening,
        status: "waiting" as const,
      },
      discussion: {
        project: "project:core",
        baseRef: "main",
        question: secretOpening,
        mode: "chat" as const,
        chat: { visibility: "single" as const, recipients: [0], automatic: false, quotes: [] },
        participants,
      },
      references: [],
      questions: [],
      steps: [makeStep("reply-0-0-0", "Private opening reply")],
    } satisfies WorkflowRunDetail;

    const withZeroPublic = (yield* callDiscussionRead({ runId: "disc-private-open" }).pipe(
      Effect.provide(handlersWith({ get: () => Effect.succeed(privateOnly) }, { workflows: true })),
    )) as DiscussionReadResult;

    expect(withZeroPublic.title).toBe("Multi-agent discussion");
    expect(withZeroPublic.turns).toEqual([]);
    expect(JSON.stringify(withZeroPublic)).not.toContain(secretOpening);

    const withLaterPublic = {
      ...privateOnly,
      steps: [
        ...privateOnly.steps,
        makeStep(
          "message-1",
          {
            visibility: "public",
            recipients: [0, 1],
            automatic: false,
            quotes: [],
            question: "Public architecture review",
            models,
          },
          { kind: "wait", threadId: null, turnId: undefined },
        ),
        makeStep("reply-1-0-0", "Public reply from Alice"),
      ],
    } satisfies WorkflowRunDetail;

    const afterPublicTurn = (yield* callDiscussionRead({ runId: "disc-private-open" }).pipe(
      Effect.provide(
        handlersWith({ get: () => Effect.succeed(withLaterPublic) }, { workflows: true }),
      ),
    )) as DiscussionReadResult;

    expect(afterPublicTurn.title).toBe("Public architecture review");
    expect(afterPublicTurn.turns.map((turn) => turn.turn)).toEqual([1]);
    expect(JSON.stringify(afterPublicTurn)).not.toContain(secretOpening);
  }),
);

it.effect("MCP autopilot tools are strictly read and pause/stop-only", () =>
  Effect.gen(function* () {
    const participants = makeParticipants(["Alice", "Bob"]);
    const autopilotStep = makeStep("autopilot-0", {
      autopilotId: "ap-1",
      status: "running",
      phase: "implementing",
      implementer: {
        member: 0,
        workspace: "worktree",
        runtimeMode: "full-access",
        inheritMemberMemory: true,
        followUps: 2,
      },
      pauseRule: "Pause before touching production DB",
      stageCount: 1,
      revisionCount: 0,
      discussionRoundCount: 2,
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    });
    const detail = {
      run: {
        ...makeRun("disc-ap"),
        workflow: DISCUSSION_WORKFLOW,
        title: "Autopilot room",
        status: "waiting" as const,
      },
      discussion: {
        project: "project:core",
        baseRef: "main",
        question: "Build feature",
        mode: "chat" as const,
        chat: { visibility: "public" as const, recipients: [0, 1], automatic: false, quotes: [] },
        participants,
      },
      references: [],
      questions: [],
      steps: [autopilotStep],
    } satisfies WorkflowRunDetail;

    const updates: DiscussionAction[] = [];
    const callPause = (input: WorkflowCallInput) =>
      Effect.gen(function* () {
        const toolkit = yield* WorkflowToolkit;
        return yield* toolkit.handle("t3_discussion_autopilot_pause", input).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );
      });

    const env = handlersWith(
      {
        get: () => Effect.succeed(detail),
        updateDiscussion: (input) =>
          Effect.sync(() => {
            updates.push(input);
          }),
      },
      { workflows: true },
    );

    const readRes = (yield* callDiscussionRead({ runId: "disc-ap" }).pipe(
      Effect.provide(env),
    )) as DiscussionReadResult;
    expect(readRes.autopilot).toMatchObject({
      autopilotId: "ap-1",
      status: "running",
      phase: "implementing",
      stageCount: 1,
      pauseRule: "Pause before touching production DB",
    });

    const pauseRes = yield* callPause({ runId: "disc-ap", reason: "Check tests" }).pipe(
      Effect.provide(env),
    );
    expect(pauseRes).toMatchObject({ runId: "disc-ap", action: "pause" });

    const stopRes = yield* callPause({
      runId: "disc-ap",
      mode: "stop",
      reason: "Emergency stop",
    }).pipe(Effect.provide(env));
    expect(stopRes).toMatchObject({ runId: "disc-ap", action: "stop" });

    // t3_workflow refuses startAutopilot / resumeAutopilot / updateAutopilotRule
    const startRefused = yield* call({
      action: "updateDiscussion",
      runId: "disc-ap",
      turn: 0,
      change: {
        _tag: "startAutopilot",
        idempotencyKey: "k1",
        implementer: {
          workspace: "worktree",
          runtimeMode: "full-access",
          inheritMemberMemory: false,
          followUps: 2,
        },
      },
    }).pipe(Effect.provide(env));
    const resumeRefused = yield* call({
      action: "updateDiscussion",
      runId: "disc-ap",
      turn: 0,
      change: { _tag: "resumeAutopilot", idempotencyKey: "k2" },
    }).pipe(Effect.provide(env));
    const ruleRefused = yield* call({
      action: "updateDiscussion",
      runId: "disc-ap",
      turn: 0,
      change: { _tag: "updateAutopilotRule", pauseRule: null },
    }).pipe(Effect.provide(env));
    expect(startRefused).toMatchObject({ code: "capability_denied" });
    expect(resumeRefused).toMatchObject({ code: "capability_denied" });
    expect(ruleRefused).toMatchObject({ code: "capability_denied" });

    // Read-only client cannot pause/stop
    const roRefused = yield* callPause({ runId: "disc-ap" }).pipe(
      Effect.provide(
        handlersWith(
          {
            get: () => Effect.succeed(detail),
            updateDiscussion: (input) =>
              Effect.sync(() => {
                updates.push(input);
              }),
          },
          {
            workflows: true,
            client: { sessionId: "ro-1", label: "Reader", access: "read-only" },
          },
        ),
      ),
    );
    expect(roRefused).toMatchObject({ code: "capability_denied" });

    expect(updates).toEqual([
      { runId: "disc-ap", turn: 0, action: { _tag: "pauseAutopilot", reason: "Check tests" } },
      { runId: "disc-ap", turn: 0, action: { _tag: "stopAutopilot", reason: "Emergency stop" } },
    ]);
  }),
);

const callImplement = (input: WorkflowCallInput) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("t3_discussion_implement", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

it.effect("t3_discussion_implement resolves active names against the current member models", () =>
  Effect.gen(function* () {
    const runId = "discussion";
    const participants = makeParticipants(["Host", "Former", "Reviewer"]);
    const captured: Array<WorkflowStartDiscussionImplementationInput> = [];
    const env = handlersWith(
      {
        get: () =>
          Effect.succeed({
            ...emptyRun,
            run: { ...makeRun(runId), workflow: DISCUSSION_WORKFLOW },
            discussion: {
              project: "project",
              baseRef: "main",
              question: "Plan",
              mode: "chat",
              participants,
            },
            steps: [
              makeStep("member-0", { _tag: "remove", member: 1 }),
              makeStep("member-model-0", { member: 2, model: "updated" }),
            ],
          }),
        startDiscussionImplementation: (input) =>
          Effect.sync(() => {
            captured.push(input);
            return { threadId: ThreadId.make("thread:new"), inheritanceMode: "fresh" as const };
          }),
      },
      { workflows: true },
    );
    const modelSelection = { instanceId: "codex", model: "updated" };
    const threadId = "thread:existing";
    const results = yield* Effect.forEach(
      [
        { member: "@reVIEWer" },
        { member: "Former" },
        { member: "Reviewer", modelSelection },
        { threadId, member: 0 },
        { threadId, modelSelection },
        { threadId, workspace: "root" },
        { threadId, createNew: true },
      ],
      (target) => callImplement({ runId, prompt: "Implement", ...target }),
    ).pipe(Effect.provide(env));
    expect(results[0]).toMatchObject({ mode: "created" });
    expect(results[1]).toMatchObject({
      message: expect.stringContaining('0="Host", 2="Reviewer"'),
    });
    for (const refusal of results.slice(1))
      expect(refusal).toMatchObject({ code: "invalid_request" });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ member: 2, label: "Reviewer", modelSelection });
  }),
);

it.effect(
  "t3_discussion_implement continues a matching implementer and only resolves its review on continuation",
  () =>
    Effect.gen(function* () {
      const memberThreadId = ThreadId.make("thread:disc-member-0");
      const implThreadId = ThreadId.make("thread:disc-impl-1");
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
        [
          memberThreadId,
          {
            ...McpToolAccessTestkit.liveThreadShell(memberThreadId),
            workflowRun: {
              environmentId: EnvironmentId.make("environment:workflow"),
              runId: "disc-room-1",
              workflow: DISCUSSION_WORKFLOW,
              step: "reply-3-0-0",
              discussion: true,
            },
          },
        ],
        [
          implThreadId,
          {
            ...McpToolAccessTestkit.liveThreadShell(implThreadId, { activeRunId: null }),
            title: "Colab 底座整合",
            worktreePath: "/tmp/worktrees/impl-1",
            branch: "t3/impl-1",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6.3-astra",
            },
          },
        ],
      ]);
      const customThreadsLayer = Layer.effect(
        ThreadManagement.ThreadManagementService,
        Effect.map(ThreadManagement.ThreadManagementService, (real) =>
          ThreadManagement.ThreadManagementService.of({
            ...real,
            getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
          }),
        ),
      ).pipe(
        Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-disc-impl-continue" })),
      );

      const participants = [
        { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
        {
          name: "Antigravity",
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-carbon",
        },
      ];
      const detail = {
        run: {
          ...makeRun("disc-room-1"),
          workflow: DISCUSSION_WORKFLOW,
          title: "视频配音讨论",
          status: "running" as const,
          endedAt: null,
        },
        discussion: {
          project: "project:mcp-test",
          baseRef: "a".repeat(40),
          question: "初始需求",
          mode: "chat" as const,
          runtimeMode: "full-access" as const,
          participants,
        },
        references: [],
        questions: [],
        steps: [
          {
            name: "message-3",
            kind: "wait" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              visibility: "public",
              recipients: [0, 1],
              automatic: true,
              t3Tools: true,
              quotes: [],
              question: "@Codex 派下一步任务给实施员",
              models: participants.map(({ model }) => ({ model })),
            },
            said: null,
            startedAt: "2027-01-01T00:00:00.000Z",
            endedAt: "2027-01-01T00:00:00.000Z",
          },
          {
            name: "impl-0",
            kind: "step" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              threadId: implThreadId,
              turn: 1,
              label: "Codex",
              member: 0,
              workspace: "worktree",
              linkedAt: "2027-01-01T00:01:00.000Z",
            },
            said: null,
            startedAt: "2027-01-01T00:01:00.000Z",
            endedAt: "2027-01-01T00:01:00.000Z",
          },
          {
            name: "stage-review-0",
            kind: "step" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              reviewId: "stage-review:prev-1",
              threadId: implThreadId,
              stage: "Stage 1",
              followUps: 4,
              status: "awaiting_confirmation",
              createdAt: "2027-01-01T00:02:00.000Z",
              updatedAt: "2027-01-01T00:05:00.000Z",
            },
            said: null,
            startedAt: "2027-01-01T00:05:00.000Z",
            endedAt: "2027-01-01T00:05:00.000Z",
          },
        ],
      };

      const captured: Array<WorkflowStartDiscussionImplementationInput> = [];
      const env = McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            NodeCrypto.layer,
            ProviderRegistry.layerEmpty,
            customThreadsLayer,
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:workflow"),
              requestNamespace: "thread:disc-member-0",
              thread: {
                threadId: memberThreadId,
                providerSessionId: "ps-1",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              workflows: true,
              issuedAt: 0,
            }),
            Layer.succeed(
              Workflows.Workflows,
              Workflows.Workflows.of({
                ...Workflows.disabled,
                get: () => Effect.succeed(detail),
                startDiscussionImplementation: (input) =>
                  Effect.sync(() => {
                    captured.push(input);
                    return {
                      threadId: input.continueThreadId ?? ThreadId.make("thread:new"),
                      inheritanceMode: "fresh" as const,
                      implementationRunId: RunId.make("run:impl-next"),
                      ...(input.stageReview ? { stageReviewId: "stage-review:next-2" } : {}),
                    };
                  }),
              }),
            ),
          ),
        ),
      );

      const crossRoom = yield* callImplement({
        runId: "wrong-room",
        prompt: "不应跨房间派单",
      }).pipe(Effect.provide(env));
      expect(crossRoom).toMatchObject({ code: "invalid_request" });
      const mismatches = yield* Effect.forEach(
        [
          { member: "Antigravity" },
          { modelSelection: { instanceId: "codex", model: "different" } },
          { workspace: "root" },
        ],
        (target) => callImplement({ prompt: "Use this target", ...target }),
      ).pipe(Effect.provide(env));
      for (const result of mismatches) {
        expect(result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("createNew: true"),
        });
      }
      expect(captured).toHaveLength(0);

      const withoutReview = yield* callImplement({
        prompt: "默认不挂自动审查，仅发送实施跟进",
        clientRequestId: "req-no-review",
      }).pipe(Effect.provide(env));
      expect(withoutReview).toMatchObject({
        runId: "disc-room-1",
        turn: 3,
        mode: "continued",
        threadId: implThreadId,
        stageReviewArmed: false,
        stageReviewId: null,
        resolvedStageReviewId: "stage-review:prev-1",
      });
      expect(captured[0]?.stageReview).toBeUndefined();

      const dispatched = yield* callImplement({
        prompt: "执行原创游戏选声与响度返修",
        member: 0,
        workspace: "worktree",
        stageReview: true,
        stage: "Stage 2 · 原创选声",
        focus: "核对 -16 LUFS 与盲听页角色分组",
        clientRequestId: "req-stage-2",
      }).pipe(Effect.provide(env));

      expect(dispatched).toMatchObject({
        runId: "disc-room-1",
        turn: 3,
        mode: "continued",
        threadId: implThreadId,
        implementationRunId: "run:impl-next",
        stageReviewArmed: true,
        stageReviewId: "stage-review:next-2",
        resolvedStageReviewId: "stage-review:prev-1",
      });
      expect(captured).toHaveLength(2);
      expect(captured[1]).toMatchObject({
        idempotencyKey: "mcp:thread:disc-member-0:req-stage-2",
        runId: "disc-room-1",
        turn: 3,
        continueThreadId: implThreadId,
        text: "执行原创游戏选声与响度返修",
        workspace: "worktree",
        runtimeMode: "full-access",
        resolveStageReviewId: "stage-review:prev-1",
        stageReview: {
          stage: "Stage 2 · 原创选声",
          focus: "核对 -16 LUFS 与盲听页角色分组",
          followUps: 4,
          maxAutoRevisions: 0,
        },
      });

      const fresh = yield* callImplement({
        prompt: "Start a separate implementation",
        createNew: true,
        member: 1,
      }).pipe(Effect.provide(env));
      expect(fresh).toMatchObject({
        mode: "created",
        threadId: "thread:new",
        stageReviewArmed: false,
        resolvedStageReviewId: null,
      });
      expect(captured[2]).toMatchObject({
        member: 1,
        label: "Antigravity",
        modelSelection: { instanceId: "antigravity", model: "gemini-4-carbon" },
      });
      expect(captured[2]?.continueThreadId).toBeUndefined();
      expect(captured[2]?.resolveStageReviewId).toBeUndefined();
    }),
);

it.effect(
  "t3_discussion_implement starts a new implementer from calling member when none is linked and enforces runtime-mode limits",
  () =>
    Effect.gen(function* () {
      const memberThreadId = ThreadId.make("thread:disc-member-1");
      const privilegedImplId = ThreadId.make("thread:disc-impl-priv");
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
        [
          memberThreadId,
          {
            ...McpToolAccessTestkit.liveThreadShell(memberThreadId, {
              runtimeMode: "approval-required",
            }),
            workflowRun: {
              environmentId: EnvironmentId.make("environment:workflow"),
              runId: "disc-room-new",
              workflow: DISCUSSION_WORKFLOW,
              step: "reply-0-0-1",
              discussion: true,
            },
          },
        ],
        [
          privilegedImplId,
          {
            ...McpToolAccessTestkit.liveThreadShell(privilegedImplId, {
              runtimeMode: "full-access",
              activeRunId: null,
            }),
            worktreePath: "/tmp/worktrees/priv",
          },
        ],
      ]);
      const customThreadsLayer = Layer.effect(
        ThreadManagement.ThreadManagementService,
        Effect.map(ThreadManagement.ThreadManagementService, (real) =>
          ThreadManagement.ThreadManagementService.of({
            ...real,
            getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
          }),
        ),
      ).pipe(Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-disc-impl-new" })));

      const participants = [
        { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
        {
          name: "Antigravity",
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-carbon",
        },
      ];
      const baseDetail = {
        run: {
          ...makeRun("disc-room-new"),
          workflow: DISCUSSION_WORKFLOW,
          title: "新讨论交接",
          status: "running" as const,
          endedAt: null,
        },
        discussion: {
          project: "project:mcp-test",
          baseRef: "b".repeat(40),
          handoff: { sourceRunId: "disc-old" },
          question: "交接需求",
          mode: "chat" as const,
          runtimeMode: "full-access" as const,
          participants,
        },
        references: [],
        questions: [],
        steps: [
          {
            name: "reply-0-0-1",
            kind: "agent" as const,
            status: "running" as const,
            attempts: 1,
            detail: null,
            threadId: memberThreadId,
            environmentId: null,
            result: null,
            said: null,
            startedAt: "2027-01-01T00:00:00.000Z",
            endedAt: null,
          },
        ],
      };

      const captured: Array<WorkflowStartDiscussionImplementationInput> = [];
      const makeEnv = (
        detail: Omit<typeof baseDetail, "steps"> & { readonly steps: ReadonlyArray<WorkflowStep> },
      ) =>
        McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              NodeCrypto.layer,
              ProviderRegistry.layerEmpty,
              customThreadsLayer,
              Layer.succeed(McpInvocationContext.McpInvocationContext, {
                environmentId: EnvironmentId.make("environment:workflow"),
                requestNamespace: "thread:disc-member-1",
                thread: {
                  threadId: memberThreadId,
                  providerSessionId: "ps-2",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                },
                client: undefined,
                capabilities: new Set(["orchestration" as const]),
                workflows: true,
                issuedAt: 0,
              }),
              Layer.succeed(
                Workflows.Workflows,
                Workflows.Workflows.of({
                  ...Workflows.disabled,
                  get: () => Effect.succeed(detail),
                  startDiscussionImplementation: (input) =>
                    Effect.sync(() => {
                      captured.push(input);
                      return {
                        threadId: ThreadId.make("thread:spawned-impl"),
                        inheritanceMode: "fresh" as const,
                        implementationRunId: RunId.make("run:spawned-1"),
                        ...(input.stageReview ? { stageReviewId: "stage-review:spawned-1" } : {}),
                      };
                    }),
                }),
              ),
            ),
          ),
        );

      // Refuses continuing a full-access implementer from an approval-required calling turn.
      const refusedEscalation = yield* callImplement({
        threadId: privilegedImplId,
        prompt: "尝试越权续跑",
      }).pipe(Effect.provide(makeEnv(baseDetail)));
      expect(refusedEscalation).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(captured).toHaveLength(0);

      // Creates a new worktree implementer capped to caller's approval-required mode using calling member 1 when stageReview: true is requested.
      const created = yield* callImplement({
        prompt: "开始第一阶段实现",
        stageReview: true,
      }).pipe(Effect.provide(makeEnv(baseDetail)));
      expect(created).toMatchObject({
        runId: "disc-room-new",
        turn: 0,
        mode: "created",
        threadId: "thread:spawned-impl",
        stageReviewArmed: true,
        stageReviewId: "stage-review:spawned-1",
        resolvedStageReviewId: null,
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        runId: "disc-room-new",
        turn: 0,
        workspace: "worktree",
        baseRef: "b".repeat(40),
        runtimeMode: "approval-required",
        member: 1,
        label: "Antigravity",
        modelSelection: {
          instanceId: "antigravity",
          model: "gemini-4-carbon",
        },
        stageReview: {
          followUps: 2,
          maxAutoRevisions: 0,
        },
      });
      expect(captured[0]!.text).toContain("t3-context://v1/discussion/");
      expect(captured[0]!.context?.records).toHaveLength(1);

      const model = { instanceId: "other", model: "outside-roster" };
      const denied = yield* callImplement({
        prompt: "Change mode",
        modelSelection: { ...model, options: [{ id: "_t3/session-mode", value: "yolo" }] },
      }).pipe(Effect.provide(makeEnv(baseDetail)));
      expect(denied).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(captured).toHaveLength(1);

      const modelSelection = { ...model, options: [{ id: "effort", value: "high" }] };
      const explicit = yield* callImplement({
        prompt: "Use an external model",
        modelSelection,
      }).pipe(Effect.provide(makeEnv(baseDetail)));
      expect(explicit).toMatchObject({ mode: "created", stageReviewArmed: false });
      expect(captured[1]).toMatchObject({ modelSelection, runtimeMode: "approval-required" });
      expect(captured[1]?.member).toBeUndefined();
      expect(captured[1]?.label).toBeUndefined();

      // Inherits the room's user follow-up count (up to 50) and autoSummarize setting by default,
      // respects setAiFollowUpConfig overrides/disablement, and lets explicit tool args override.
      const inheritedFromTurnDetail = {
        ...baseDetail,
        steps: [
          {
            name: "message-0",
            kind: "wait" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              visibility: "public",
              recipients: [0, 1],
              automatic: true,
              followUps: 20,
              quotes: [],
              question: "派实施员并沿用我的20次接话与不自动汇总设置",
              models: participants.map(({ model: slug }) => ({ model: slug })),
            },
            said: null,
            startedAt: "2027-01-01T00:00:00.000Z",
            endedAt: "2027-01-01T00:00:00.000Z",
          },
          ...baseDetail.steps,
        ],
      };
      yield* callImplement({
        prompt: "沿用房间 20 次接话配置",
        stageReview: true,
      }).pipe(Effect.provide(makeEnv(inheritedFromTurnDetail)));
      expect(captured[2]?.stageReview).toEqual({
        followUps: 20,
        autoSummarize: false,
        maxAutoRevisions: 0,
      });

      const syncedPopoverDetail = {
        ...inheritedFromTurnDetail,
        steps: [
          ...inheritedFromTurnDetail.steps,
          {
            name: "ai-follow-up-0",
            kind: "step" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              enabled: true,
              followUps: 12,
              autoSummarize: true,
              afterTurn: 0,
            },
            said: null,
            startedAt: "2027-01-01T00:01:00.000Z",
            endedAt: "2027-01-01T00:01:00.000Z",
          },
        ],
      };
      yield* callImplement({
        prompt: "沿用刚在气泡里改的 12 次 + 自动汇总",
        stageReview: true,
      }).pipe(Effect.provide(makeEnv(syncedPopoverDetail)));
      expect(captured[3]?.stageReview).toEqual({
        followUps: 12,
        autoSummarize: true,
        maxAutoRevisions: 0,
      });

      yield* callImplement({
        prompt: "显式指定 30 次与关闭自动汇总",
        stageReview: true,
        followUps: 30,
        autoSummarize: false,
      }).pipe(Effect.provide(makeEnv(syncedPopoverDetail)));
      expect(captured[4]?.stageReview).toEqual({
        followUps: 30,
        autoSummarize: false,
        maxAutoRevisions: 0,
      });

      const disabledInheritDetail = {
        ...syncedPopoverDetail,
        steps: [
          ...syncedPopoverDetail.steps,
          {
            name: "ai-follow-up-1",
            kind: "step" as const,
            status: "completed" as const,
            attempts: 1,
            detail: null,
            threadId: null,
            environmentId: null,
            result: {
              enabled: false,
              afterTurn: 0,
            },
            said: null,
            startedAt: "2027-01-01T00:02:00.000Z",
            endedAt: "2027-01-01T00:02:00.000Z",
          },
        ],
      };
      yield* callImplement({
        prompt: "关闭沿用后回退默认 2 次",
        stageReview: true,
      }).pipe(Effect.provide(makeEnv(disabledInheritDetail)));
      expect(captured[5]?.stageReview).toEqual({
        followUps: 2,
        maxAutoRevisions: 0,
      });
    }),
);
