import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DISCUSSION_WORKFLOW,
  discussionImplStep,
  discussionMemberStep,
  discussionMessageStep,
  discussionProjectTag,
  discussionReplyStep,
  discussionStageReviewStep,
  discussionSummaryStep,
  type DiscussionHistoryMeta,
  type DiscussionHistoryWindow,
  type DiscussionTurnIndexEntry,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import {
  DEFAULT_DISCUSSION_TAIL_TURNS,
  EMPTY_DISCUSSION_HISTORY_OVERLAY,
  absorbDiscussionTailIntoOverlay,
  applyDiscussionSummaryRefetch,
  buildDiscussionLoadEarlierWindow,
  collapseDiscussionHistoryOverlay,
  createDiscussionHistoryAtoms,
  mergeDiscussionEarlierPage,
  mergeDiscussionTailWithOverlay,
  parseDiscussionPerTurnStepNumber,
  reconcileDiscussionCachedSummaries,
  resolveDiscussionHistoryViewState,
} from "./discussionHistory.ts";

const ENV_ID = EnvironmentId.make("env-discussion-history");
const PROJ_ID = ProjectId.make("proj-discussion-history");
const RUN_ID = "run-discussion-1";

const TEST_TARGET = new PrimaryConnectionTarget({
  environmentId: ENV_ID,
  label: "Test environment",
  httpBaseUrl: "https://discussion.example.test",
  wsBaseUrl: "wss://discussion.example.test",
});

class TestLoadError extends Schema.TaggedError<TestLoadError>()("TestLoadError", {
  message: Schema.String,
}) {}

function makeStep(
  name: string,
  threadId: string | null,
  result: WorkflowStep["result"],
  overrides: Partial<WorkflowStep> = {},
): WorkflowStep {
  return {
    name,
    threadId,
    result,
    kind: threadId === null ? "ask" : "agent",
    status: "completed",
    attempts: 1,
    environmentId: null,
    said: null,
    detail: null,
    startedAt: "2026-06-01T10:00:00.000Z",
    endedAt: "2026-06-01T10:00:05.000Z",
    ...overrides,
  };
}

function makeTurnEntry(
  turn: number,
  overrides: Partial<DiscussionTurnIndexEntry> = {},
): DiscussionTurnIndexEntry {
  return {
    turn,
    visibility: "public",
    scope: "public",
    automatic: false,
    questionPreview: `Round ${turn} question`,
    startedAt: `2026-06-01T10:${String(turn).padStart(2, "0")}:00.000Z`,
    endedAt: `2026-06-01T10:${String(turn).padStart(2, "0")}:30.000Z`,
    replyCount: 2,
    hasSummary: false,
    isRunning: false,
    ...overrides,
  };
}

function makeTurnSteps(turn: number, scope?: ReadonlyArray<number>): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  if (turn > 0) {
    steps.push(
      makeStep(discussionMessageStep(turn), null, {
        visibility: scope ? (scope.length === 1 ? "single" : "group") : "public",
        ...(scope ? { audience: [...scope] } : {}),
        recipients: scope ? [...scope] : [0, 1],
        automatic: false,
        quotes: [],
        question: `Round ${turn} question`,
      }),
    );
  }
  steps.push(
    makeStep(discussionReplyStep(turn, 0, 0), `t-${turn}-0`, `Codex reply ${turn}`),
    makeStep(discussionReplyStep(turn, 0, 1), `t-${turn}-1`, `AGY reply ${turn}`),
  );
  return steps;
}

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId: RUN_ID,
    workflow: DISCUSSION_WORKFLOW,
    version: 1,
    title: "Long discussion",
    status: "waiting",
    detail: discussionMessageStep(10),
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags: [discussionProjectTag(PROJ_ID)],
    startedAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:10:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeDetail(options: {
  readonly totalTurns: number;
  readonly loadedTurns: ReadonlyArray<number>;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly turnIndex?: ReadonlyArray<DiscussionTurnIndexEntry>;
  readonly omitHistory?: boolean;
  readonly run?: Partial<WorkflowRun>;
}): WorkflowRunDetail {
  const turnIndex =
    options.turnIndex ??
    Array.from({ length: options.totalTurns }, (_, turn) => makeTurnEntry(turn));
  const loadedTurns = [...options.loadedTurns].sort((a, b) => a - b);
  const loadedSet = new Set(loadedTurns);
  const discussionHistory: DiscussionHistoryMeta | undefined = options.omitHistory
    ? undefined
    : {
        totalTurns: options.totalTurns,
        loadedTurns,
        oldestLoadedTurn: loadedTurns[0] ?? null,
        hasMoreEarlier: turnIndex.some((entry) => !loadedSet.has(entry.turn)),
        turnIndex,
        memberLatestThreads: [
          {
            member: 0,
            scope: "public",
            threadId: ThreadId.make(`t-${options.totalTurns - 1}-0`),
            environmentId: ENV_ID,
            turn: options.totalTurns - 1,
            status: "completed",
            completedPublic: true,
          },
        ],
      };
  return {
    run: makeRun({
      detail: discussionMessageStep(options.totalTurns),
      ...options.run,
    }),
    steps: [...options.steps],
    references: [],
    ...(discussionHistory !== undefined ? { discussionHistory } : {}),
  };
}

const makeAtomHarness = Effect.fn("DiscussionHistoryTest.makeAtomHarness")(function* (
  workflowsGet: (input: {
    readonly runId: string;
    readonly discussionWindow?: DiscussionHistoryWindow | undefined;
  }) => Effect.Effect<WorkflowRunDetail, TestLoadError>,
) {
  const connectionState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const supervisorState = yield* SubscriptionRef.make(connectionState);
  const rpcSession = {
    client: {
      [WS_METHODS.workflowsGet]: workflowsGet,
    },
  } as unknown as RpcSession.RpcSession;
  const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TEST_TARGET,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const snapshotAtom = Atom.make<WorkflowRunsSnapshot | undefined>(undefined);
  const atoms = createDiscussionHistoryAtoms(runtime, {
    liveWorkflowSnapshot: () => (get) => get(snapshotAtom),
    tailTurns: 2,
  });
  const registry = AtomRegistry.make();
  const detailAtom = atoms.discussionRun({ environmentId: ENV_ID, runId: RUN_ID });
  const overlayAtom = atoms.discussionHistoryOverlay({ environmentId: ENV_ID, runId: RUN_ID });
  const unmountDetail = registry.mount(detailAtom);
  const unmountOverlay = registry.mount(overlayAtom);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unmountOverlay();
      unmountDetail();
      registry.dispose();
    }),
  );
  return { atoms, registry, detailAtom, overlayAtom, snapshotAtom };
});

describe("discussionHistory pure merge and windowing", () => {
  it("parses per-turn discussion step names accurately", () => {
    expect(parseDiscussionPerTurnStepNumber("message-0")).toBe(0);
    expect(parseDiscussionPerTurnStepNumber("message-14")).toBe(14);
    expect(parseDiscussionPerTurnStepNumber("reply-7-1-2")).toBe(7);
    expect(parseDiscussionPerTurnStepNumber("summary-3")).toBe(3);
    expect(parseDiscussionPerTurnStepNumber("delivery-9")).toBe(9);
    expect(parseDiscussionPerTurnStepNumber("refs-12")).toBe(12);
    expect(parseDiscussionPerTurnStepNumber("member-0")).toBeNull();
    expect(parseDiscussionPerTurnStepNumber("impl-1")).toBeNull();
    expect(parseDiscussionPerTurnStepNumber("stage-review-2")).toBeNull();
    expect(parseDiscussionPerTurnStepNumber("autopilot-1")).toBeNull();
  });

  it("passes through details transparently when server omits discussionHistory", () => {
    const legacy = makeDetail({
      totalTurns: 2,
      loadedTurns: [0, 1],
      steps: [...makeTurnSteps(0), ...makeTurnSteps(1)],
      omitHistory: true,
    });
    expect(mergeDiscussionTailWithOverlay(legacy, EMPTY_DISCUSSION_HISTORY_OVERLAY)).toBe(legacy);
    expect(buildDiscussionLoadEarlierWindow(legacy)).toBeNull();
    expect(
      resolveDiscussionHistoryViewState(legacy, EMPTY_DISCUSSION_HISTORY_OVERLAY),
    ).toMatchObject({
      hasBoundedHistory: false,
      hasMoreEarlier: false,
      unloadedEarlierCount: 0,
    });
  });

  it("merges loaded older turns with live tail while keeping control steps and tail turns authoritative", () => {
    const olderStageReview = makeStep(discussionStageReviewStep(1), null, {
      reviewId: "sr-1",
      turn: 1,
    });
    const staleMember = makeStep(discussionMemberStep(0), null, { _tag: "add", stale: true });
    const freshMember = makeStep(discussionMemberStep(0), null, { _tag: "add", fresh: true });
    const freshImpl = makeStep(discussionImplStep(1), null, { threadId: "t-impl", turn: 5 });
    const openWait = makeStep(discussionMessageStep(6), null, null, { status: "running" });

    const initialTail = makeDetail({
      totalTurns: 6,
      loadedTurns: [4, 5],
      steps: [staleMember, ...makeTurnSteps(4), ...makeTurnSteps(5), openWait],
    });
    const earlierPage = makeDetail({
      totalTurns: 6,
      loadedTurns: [1, 2],
      steps: [
        staleMember,
        olderStageReview,
        ...makeTurnSteps(1),
        ...makeTurnSteps(2),
        makeStep(discussionSummaryStep(2), "sum-2", { headline: "Summary 2" }),
      ],
    });

    const overlay = mergeDiscussionEarlierPage(
      EMPTY_DISCUSSION_HISTORY_OVERLAY,
      earlierPage,
      initialTail,
    );
    expect(overlay.expanded).toBe(true);
    expect(overlay.loadedTurns).toEqual([1, 2, 4, 5]);
    // Control steps and open wait steps must never be retained inside the overlay.
    expect(overlay.loadedStepsByName.has(discussionMemberStep(0))).toBe(false);
    expect(overlay.loadedStepsByName.has(discussionMessageStep(6))).toBe(false);
    expect(overlay.loadedStepsByName.has(discussionStageReviewStep(1))).toBe(true);

    // Live refresh updates turn 5 reply, replaces member/impl control steps, and adds turn 6 (sliding turn 4 off tail).
    const updatedTurn5Reply = makeStep(discussionReplyStep(5, 0, 0), "t-5-0", "Updated reply 5");
    const nextTail = makeDetail({
      totalTurns: 7,
      loadedTurns: [5, 6],
      steps: [
        freshMember,
        freshImpl,
        makeStep(discussionMessageStep(5), null, {
          visibility: "public",
          recipients: [0, 1],
          automatic: false,
          quotes: [],
          question: "Round 5 question",
        }),
        updatedTurn5Reply,
        makeStep(discussionReplyStep(5, 0, 1), "t-5-1", "AGY reply 5"),
        ...makeTurnSteps(6),
      ],
    });

    const absorbed = absorbDiscussionTailIntoOverlay(overlay, nextTail);
    const merged = mergeDiscussionTailWithOverlay(nextTail, absorbed);
    // Turn 4 was absorbed before sliding off the tail, so no gap opened between 4 and 5.
    expect(merged.discussionHistory?.loadedTurns).toEqual([1, 2, 4, 5, 6]);
    expect(merged.discussionHistory?.oldestLoadedTurn).toBe(1);
    expect(merged.discussionHistory?.hasMoreEarlier).toBe(true);
    const byName = new Map(merged.steps.map((step) => [step.name, step]));
    expect(byName.get(discussionReplyStep(5, 0, 0))?.result).toBe("Updated reply 5");
    expect(byName.get(discussionMemberStep(0))?.result).toEqual({ _tag: "add", fresh: true });
    expect(byName.get(discussionImplStep(1))?.result).toEqual({ threadId: "t-impl", turn: 5 });
    expect(byName.get(discussionStageReviewStep(1))?.result).toEqual({ reviewId: "sr-1", turn: 1 });
    expect(byName.get(discussionSummaryStep(2))?.result).toEqual({ headline: "Summary 2" });
    expect(byName.has(discussionReplyStep(4, 0, 0))).toBe(true);
    expect(byName.has(discussionMessageStep(6))).toBe(true);

    const collapsed = collapseDiscussionHistoryOverlay(absorbed);
    expect(collapsed).toEqual({
      ...EMPTY_DISCUSSION_HISTORY_OVERLAY,
      generation: absorbed.generation + 1,
    });
    const collapsedDetail = mergeDiscussionTailWithOverlay(nextTail, collapsed);
    expect(collapsedDetail.discussionHistory?.loadedTurns).toEqual([5, 6]);
  });

  it("computes scoped view state and load-earlier windows for pagination, jumps, and loadAll", () => {
    const turnIndex: DiscussionTurnIndexEntry[] = [
      makeTurnEntry(0, { visibility: "public", scope: "public" }),
      makeTurnEntry(1, { visibility: "single", audience: [0], scope: "0" }),
      makeTurnEntry(2, { visibility: "public", scope: "public" }),
      makeTurnEntry(3, { visibility: "single", audience: [0], scope: "0" }),
      makeTurnEntry(4, { visibility: "public", scope: "public" }),
      makeTurnEntry(5, { visibility: "public", scope: "public" }),
    ];
    const detail = makeDetail({
      totalTurns: 6,
      loadedTurns: [4, 5],
      turnIndex,
      steps: [...makeTurnSteps(4), ...makeTurnSteps(5)],
    });

    // Global view
    expect(resolveDiscussionHistoryViewState(detail, EMPTY_DISCUSSION_HISTORY_OVERLAY)).toEqual({
      hasMoreEarlier: true,
      unloadedEarlierCount: 4,
      oldestLoadedTurn: 4,
      nextBeforeTurn: 4,
      totalTurnsInScope: 6,
      totalTurns: 6,
      expanded: false,
      loadingEarlier: false,
      earlierError: null,
      hasBoundedHistory: true,
    });

    // Public scope only counts public turns (turns 0 and 2 unloaded)
    expect(
      resolveDiscussionHistoryViewState(detail, EMPTY_DISCUSSION_HISTORY_OVERLAY, "public"),
    ).toMatchObject({
      hasMoreEarlier: true,
      unloadedEarlierCount: 2,
      oldestLoadedTurn: 4,
      nextBeforeTurn: 3,
      totalTurnsInScope: 4,
    });

    // Empty private scope "0" still sees unloaded historical turns 1 and 3
    expect(
      resolveDiscussionHistoryViewState(detail, EMPTY_DISCUSSION_HISTORY_OVERLAY, "0"),
    ).toMatchObject({
      hasMoreEarlier: true,
      unloadedEarlierCount: 2,
      oldestLoadedTurn: null,
      nextBeforeTurn: 4,
      totalTurnsInScope: 2,
    });

    // Scoped page request
    expect(buildDiscussionLoadEarlierWindow(detail, { scope: "0", limitTurns: 10 })).toEqual({
      beforeTurn: 4,
      limitTurns: 10,
      scope: "0",
    });

    // Jump to unloaded turn 1
    expect(buildDiscussionLoadEarlierWindow(detail, { throughTurn: 1, scope: "0" })).toEqual({
      throughTurn: 1,
      beforeTurn: 4,
      scope: "0",
    });
    // Jump to already-loaded turn is a no-op
    expect(buildDiscussionLoadEarlierWindow(detail, { throughTurn: 4 })).toBeNull();

    // Load all unloaded turns
    expect(buildDiscussionLoadEarlierWindow(detail, { loadAll: true })).toEqual({
      throughTurn: 0,
      beforeTurn: 4,
    });
  });

  it("only marks a scope collapsible when collapsing hides earlier turns without emptying the scope", () => {
    const turnIndex: DiscussionTurnIndexEntry[] = [
      makeTurnEntry(0, { visibility: "public", scope: "public" }),
      makeTurnEntry(1, { visibility: "single", audience: [1], scope: "1" }),
      makeTurnEntry(2, { visibility: "single", audience: [0], scope: "0" }),
      makeTurnEntry(3, { visibility: "public", scope: "public" }),
      makeTurnEntry(4, { visibility: "single", audience: [0], scope: "0" }),
      makeTurnEntry(5, { visibility: "public", scope: "public" }),
    ];
    // Tail contains turns [4, 5] (1 private-0 turn, 1 public turn, 0 private-1 turns).
    const tail = makeDetail({
      totalTurns: 6,
      loadedTurns: [4, 5],
      turnIndex,
      steps: [...makeTurnSteps(4, [0]), ...makeTurnSteps(5)],
    });

    // Auto-loading private-1's only turn (Turn 1) expands the overlay globally,
    // but collapsing would empty scope "1" and hides nothing in "public" or "0".
    const private1Page = makeDetail({
      totalTurns: 6,
      loadedTurns: [1],
      turnIndex,
      steps: makeTurnSteps(1, [1]),
    });
    const afterPrivate1 = mergeDiscussionEarlierPage(
      EMPTY_DISCUSSION_HISTORY_OVERLAY,
      private1Page,
      tail,
    );
    const mergedAfterPrivate1 = mergeDiscussionTailWithOverlay(tail, afterPrivate1);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate1, afterPrivate1, "1").expanded,
    ).toBe(false);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate1, afterPrivate1, "public").expanded,
    ).toBe(false);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate1, afterPrivate1, "0").expanded,
    ).toBe(false);

    // Expanding private-0's older turn (Turn 2) while Turn 4 is in tail makes scope "0" collapsible,
    // while "public" and "1" remain non-collapsible.
    const private0Page = makeDetail({
      totalTurns: 6,
      loadedTurns: [2],
      turnIndex,
      steps: makeTurnSteps(2, [0]),
    });
    const afterPrivate0 = mergeDiscussionEarlierPage(afterPrivate1, private0Page, tail);
    const mergedAfterPrivate0 = mergeDiscussionTailWithOverlay(tail, afterPrivate0);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate0, afterPrivate0, "0").expanded,
    ).toBe(true);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate0, afterPrivate0, "1").expanded,
    ).toBe(false);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPrivate0, afterPrivate0, "public").expanded,
    ).toBe(false);

    // Expanding earlier public turns makes "public" collapsible too.
    const publicPage = makeDetail({
      totalTurns: 6,
      loadedTurns: [0, 3],
      turnIndex,
      steps: [...makeTurnSteps(0), ...makeTurnSteps(3)],
    });
    const afterPublic = mergeDiscussionEarlierPage(afterPrivate0, publicPage, tail);
    const mergedAfterPublic = mergeDiscussionTailWithOverlay(tail, afterPublic);
    expect(
      resolveDiscussionHistoryViewState(mergedAfterPublic, afterPublic, "public").expanded,
    ).toBe(true);
    expect(resolveDiscussionHistoryViewState(mergedAfterPublic, afterPublic, "1").expanded).toBe(
      false,
    );
  });
});

describe("createDiscussionHistoryAtoms runtime behavior", () => {
  it.effect(
    "ignores stale in-flight loadEarlier results after collapseEarlier and supports retry",
    () =>
      Effect.gen(function* () {
        const requests: Array<DiscussionHistoryWindow | undefined> = [];
        const slowPageGate = yield* Deferred.make<void>();
        let pageAttempt = 0;

        const tailDetail = makeDetail({
          totalTurns: 4,
          loadedTurns: [2, 3],
          steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
        });
        const earlierPage = makeDetail({
          totalTurns: 4,
          loadedTurns: [0, 1],
          steps: [...makeTurnSteps(0), ...makeTurnSteps(1)],
        });

        const harness = yield* makeAtomHarness(({ discussionWindow }) => {
          requests.push(discussionWindow);
          if (discussionWindow?.tailTurns !== undefined) {
            return Effect.succeed(tailDetail);
          }
          pageAttempt += 1;
          if (pageAttempt === 1) {
            return Deferred.await(slowPageGate).pipe(Effect.as(earlierPage));
          }
          if (pageAttempt === 2) {
            return Effect.fail(new TestLoadError({ message: "network timeout" }));
          }
          return Effect.succeed(earlierPage);
        });

        const loadedTail = yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        expect(loadedTail.discussionHistory?.loadedTurns).toEqual([2, 3]);
        expect(requests[0]).toEqual({ tailTurns: 2 });

        // Start a slow loadEarlier and collapse before it resolves; stale response must be dropped.
        const slowFiber = yield* harness.atoms.loadEarlierDiscussionHistory
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID },
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        expect(harness.registry.get(harness.overlayAtom).loadingEarlier).toBe(true);

        harness.atoms.collapseEarlierDiscussionHistory(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(harness.registry.get(harness.overlayAtom).loadingEarlier).toBe(false);

        yield* Deferred.succeed(slowPageGate, undefined);
        yield* Fiber.await(slowFiber);

        const afterCollapse = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(afterCollapse?.discussionHistory?.loadedTurns).toEqual([2, 3]);
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);

        // Next attempt fails and records earlierError + lastFailedOptions.
        const failedExit = yield* harness.atoms.loadEarlierDiscussionHistory
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, options: { limitTurns: 8 } },
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(failedExit)).toBe(true);
        const failedOverlay = harness.registry.get(harness.overlayAtom);
        expect(failedOverlay.earlierError).toBeInstanceOf(TestLoadError);
        expect(failedOverlay.lastFailedOptions).toEqual({ limitTurns: 8 });

        // Retry replays the failed options and merges the earlier page.
        yield* harness.atoms.loadEarlierDiscussionHistory.run(harness.registry, {
          environmentId: ENV_ID,
          input: { runId: RUN_ID, options: { retry: true } },
        });
        expect(requests.at(-1)).toEqual({ beforeTurn: 2, limitTurns: 8 });
        const afterRetry = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(afterRetry?.discussionHistory?.loadedTurns).toEqual([0, 1, 2, 3]);
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(true);
        expect(harness.registry.get(harness.overlayAtom).earlierError).toBeNull();
        expect(DEFAULT_DISCUSSION_TAIL_TURNS).toBe(12);
      }),
  );

  it.effect("retains turns sliding off the tail while the first loadEarlier RPC is in flight", () =>
    Effect.gen(function* () {
      const firstPageGate = yield* Deferred.make<void>();
      let tailVersion = 0;

      const initialTail = makeDetail({
        totalTurns: 4,
        loadedTurns: [2, 3],
        steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
      });
      const slidTail = makeDetail({
        totalTurns: 5,
        loadedTurns: [3, 4],
        steps: [...makeTurnSteps(3), ...makeTurnSteps(4)],
      });
      const earlierPage = makeDetail({
        totalTurns: 4,
        loadedTurns: [0, 1],
        steps: [...makeTurnSteps(0), ...makeTurnSteps(1)],
      });

      const harness = yield* makeAtomHarness(({ discussionWindow }) => {
        if (discussionWindow?.tailTurns !== undefined) {
          tailVersion += 1;
          return Effect.succeed(tailVersion === 1 ? initialTail : slidTail);
        }
        return Deferred.await(firstPageGate).pipe(Effect.as(earlierPage));
      });

      const loadedInitial = yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
        suspendOnWaiting: true,
      });
      expect(loadedInitial.discussionHistory?.loadedTurns).toEqual([2, 3]);

      // Start first loadEarlier while unexpanded; before it resolves, turn 4 arrives and slides turn 2 off tail.
      const pageFiber = yield* harness.atoms.loadEarlierDiscussionHistory
        .run(harness.registry, {
          environmentId: ENV_ID,
          input: { runId: RUN_ID },
        })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;

      harness.atoms.refreshDiscussionRun(harness.registry, {
        environmentId: ENV_ID,
        runId: RUN_ID,
      });
      yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
        suspendOnWaiting: true,
      });

      yield* Deferred.succeed(firstPageGate, undefined);
      yield* Fiber.await(pageFiber);

      // Turn 2 must still be present (no gap between 1 and 3).
      const merged = AsyncResult.getOrElse(harness.registry.get(harness.detailAtom), () => null);
      expect(merged?.discussionHistory?.loadedTurns).toEqual([0, 1, 2, 3, 4]);
      expect(merged?.steps.some((step) => step.name === discussionReplyStep(2, 0, 0))).toBe(true);
    }),
  );

  it.effect(
    "reconciles stale/deleted out-of-window summaries on tail refresh and guards collapse + out-of-order responses",
    () =>
      Effect.gen(function* () {
        const refetchGate = yield* Deferred.make<void>();
        const collapseRefetchGate = yield* Deferred.make<void>();
        let tailPhase:
          | "initial"
          | "completed"
          | "failed"
          | "resummarized"
          | "deleted"
          | "collapseRace" = "initial";
        let summaryRefetchCalls = 0;

        const makeTailForPhase = (): WorkflowRunDetail => {
          const turn0Entry =
            tailPhase === "initial"
              ? makeTurnEntry(0, {
                  hasSummary: false,
                  summaryStatus: "running",
                  summaryUpdatedAt: "2026-06-01T10:00:10.000Z",
                })
              : tailPhase === "completed"
                ? makeTurnEntry(0, {
                    hasSummary: true,
                    summaryStatus: "completed",
                    summaryUpdatedAt: "2026-06-01T10:00:20.000Z",
                  })
                : tailPhase === "failed"
                  ? makeTurnEntry(0, {
                      hasSummary: false,
                      summaryStatus: "failed",
                      summaryUpdatedAt: "2026-06-01T10:00:30.000Z",
                    })
                  : tailPhase === "resummarized"
                    ? makeTurnEntry(0, {
                        hasSummary: true,
                        summaryStatus: "completed",
                        summaryUpdatedAt: "2026-06-01T10:00:40.000Z",
                      })
                    : tailPhase === "deleted"
                      ? makeTurnEntry(0, { hasSummary: false })
                      : makeTurnEntry(0, {
                          hasSummary: true,
                          summaryStatus: "completed",
                          summaryUpdatedAt: "2026-06-01T10:00:50.000Z",
                        });
          const turn1Entry =
            tailPhase === "completed"
              ? makeTurnEntry(1, {
                  hasSummary: true,
                  summaryStatus: "completed",
                  summaryUpdatedAt: "2026-06-01T10:01:20.000Z",
                })
              : makeTurnEntry(1, { hasSummary: false });
          return makeDetail({
            totalTurns: 4,
            loadedTurns: [2, 3],
            turnIndex: [turn0Entry, turn1Entry, makeTurnEntry(2), makeTurnEntry(3)],
            steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
          });
        };

        const harness = yield* makeAtomHarness(({ discussionWindow }) => {
          if (discussionWindow?.tailTurns !== undefined) {
            return Effect.succeed(makeTailForPhase());
          }
          if (discussionWindow?.throughTurn === 0 && discussionWindow?.beforeTurn === 1) {
            summaryRefetchCalls += 1;
            if (tailPhase === "collapseRace") {
              return Deferred.await(collapseRefetchGate).pipe(
                Effect.as(
                  makeDetail({
                    totalTurns: 4,
                    loadedTurns: [0],
                    steps: [
                      ...makeTurnSteps(0),
                      makeStep(
                        discussionSummaryStep(0),
                        "sum-0",
                        { headline: "Should be dropped after collapse" },
                        {
                          status: "completed",
                          endedAt: "2026-06-01T10:00:50.000Z",
                        },
                      ),
                    ],
                  }),
                ),
              );
            }
            const summaryStep =
              tailPhase === "completed"
                ? makeStep(
                    discussionSummaryStep(0),
                    "sum-0",
                    { headline: "Completed v1" },
                    { status: "completed", endedAt: "2026-06-01T10:00:20.000Z" },
                  )
                : tailPhase === "failed"
                  ? makeStep(discussionSummaryStep(0), "sum-0", null, {
                      status: "failed",
                      endedAt: "2026-06-01T10:00:30.000Z",
                    })
                  : makeStep(
                      discussionSummaryStep(0),
                      "sum-0",
                      { headline: "Resummarized v2" },
                      { status: "completed", endedAt: "2026-06-01T10:00:40.000Z" },
                    );
            const effect = Effect.succeed(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [0],
                steps: [...makeTurnSteps(0), summaryStep],
              }),
            );
            return tailPhase === "completed"
              ? Deferred.await(refetchGate).pipe(Effect.andThen(effect))
              : effect;
          }
          if (discussionWindow?.throughTurn === 1 && discussionWindow?.beforeTurn === 2) {
            return Effect.succeed(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [1],
                steps: [
                  ...makeTurnSteps(1),
                  makeStep(
                    discussionSummaryStep(1),
                    "sum-1",
                    { headline: "Remote device summary" },
                    { status: "completed", endedAt: "2026-06-01T10:01:20.000Z" },
                  ),
                ],
              }),
            );
          }
          return Effect.succeed(
            makeDetail({
              totalTurns: 4,
              loadedTurns: [0, 1],
              steps: [
                ...makeTurnSteps(0),
                makeStep(discussionSummaryStep(0), "sum-0", null, {
                  status: "running",
                  startedAt: "2026-06-01T10:00:10.000Z",
                  endedAt: null,
                }),
                ...makeTurnSteps(1),
              ],
            }),
          );
        });

        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* harness.atoms.loadEarlierDiscussionHistory.run(harness.registry, {
          environmentId: ENV_ID,
          input: { runId: RUN_ID },
        });
        const initialMerged = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(initialMerged?.steps.find((s) => s.name === discussionSummaryStep(0))?.status).toBe(
          "running",
        );

        // 1. running -> completed on Turn 0 + brand-new remote summary on Turn 1.
        tailPhase = "completed";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Deferred.succeed(refetchGate, undefined);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const afterCompleted = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(
          afterCompleted?.steps.find((s) => s.name === discussionSummaryStep(0)),
        ).toMatchObject({ status: "completed", result: { headline: "Completed v1" } });
        expect(
          afterCompleted?.steps.find((s) => s.name === discussionSummaryStep(1)),
        ).toMatchObject({ status: "completed", result: { headline: "Remote device summary" } });

        // 2. completed -> failed.
        tailPhase = "failed";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const afterFailed = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(afterFailed?.steps.find((s) => s.name === discussionSummaryStep(0))?.status).toBe(
          "failed",
        );

        // 3. re-summarize (updated timestamp).
        tailPhase = "resummarized";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const afterResummarized = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(
          afterResummarized?.steps.find((s) => s.name === discussionSummaryStep(0))?.result,
        ).toEqual({ headline: "Resummarized v2" });

        // 4. Out-of-order older refetch must NOT overwrite newer cached summary.
        const currentOverlay = harness.registry.get(harness.overlayAtom);
        const stalePage = makeDetail({
          totalTurns: 4,
          loadedTurns: [0],
          steps: [
            ...makeTurnSteps(0),
            makeStep(
              discussionSummaryStep(0),
              "sum-0",
              { headline: "Stale v1" },
              { status: "completed", endedAt: "2026-06-01T10:00:20.000Z" },
            ),
          ],
        });
        const protectedOverlay = applyDiscussionSummaryRefetch(currentOverlay, 0, stalePage, {
          hasSummary: true,
          summaryStatus: "completed",
          summaryUpdatedAt: "2026-06-01T10:00:40.000Z",
        });
        expect(protectedOverlay).toBe(currentOverlay);

        // 5. Summary deleted removes cached summary synchronously without triggering another refetch.
        const callsBeforeDelete = summaryRefetchCalls;
        tailPhase = "deleted";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        const afterDeleted = AsyncResult.getOrElse(
          harness.registry.get(harness.detailAtom),
          () => null,
        );
        expect(
          afterDeleted?.steps.find((s) => s.name === discussionSummaryStep(0)),
        ).toBeUndefined();
        expect(summaryRefetchCalls).toBe(callsBeforeDelete);

        // 6. Collapse while targeted summary refetch is in flight drops the stale response.
        tailPhase = "collapseRace";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Effect.yieldNow;
        harness.atoms.collapseEarlierDiscussionHistory(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* Deferred.succeed(collapseRefetchGate, undefined);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(
          harness.registry.get(harness.overlayAtom).loadedStepsByName.has(discussionSummaryStep(0)),
        ).toBe(false);
      }),
  );

  it.effect(
    "supports discussionMemberMemory query, non-polluting ensureDiscussionTurnLoaded, and includeIndependentForMembers windowing",
    () =>
      Effect.gen(function* () {
        const requests: Array<DiscussionHistoryWindow | undefined> = [];
        let failTurn1 = true;

        const tailDetail = makeDetail({
          totalTurns: 4,
          loadedTurns: [2, 3],
          turnIndex: [
            makeTurnEntry(0, {
              visibility: "independent",
              scope: "public",
              independentReplyMembers: [1],
            }),
            makeTurnEntry(1, {
              visibility: "public",
              scope: "public",
              hasSummary: true,
              summaryStatus: "completed",
            }),
            makeTurnEntry(2),
            makeTurnEntry(3),
          ],
          steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
        });

        expect(
          buildDiscussionLoadEarlierWindow(
            makeDetail({
              totalTurns: 4,
              loadedTurns: [1, 2, 3],
              turnIndex: [
                makeTurnEntry(0, {
                  visibility: "independent",
                  scope: "independent",
                  independentReplyMembers: [1],
                }),
                makeTurnEntry(1),
                makeTurnEntry(2),
                makeTurnEntry(3),
              ],
              steps: [...makeTurnSteps(1), ...makeTurnSteps(2), ...makeTurnSteps(3)],
            }),
            { scope: "public", includeIndependentForMembers: [1], limitTurns: 8 },
          ),
        ).toEqual({
          beforeTurn: 1,
          limitTurns: 8,
          scope: "public",
          includeIndependentForMembers: [1],
        });

        expect(
          reconcileDiscussionCachedSummaries(EMPTY_DISCUSSION_HISTORY_OVERLAY, tailDetail),
        ).toEqual({
          overlay: EMPTY_DISCUSSION_HISTORY_OVERLAY,
          staleSummaries: [],
        });

        const harness = yield* makeAtomHarness(({ discussionWindow }) => {
          requests.push(discussionWindow);
          if (discussionWindow?.memberMemoryThroughTurn !== undefined) {
            return Effect.succeed({
              ...tailDetail,
              discussionHistory: {
                ...tailDetail.discussionHistory!,
                memberMemoryThreads: [
                  {
                    member: 0,
                    scope: "public",
                    threadId: ThreadId.make("t-1-0"),
                    environmentId: ENV_ID,
                    turn: 1,
                    pass: 0,
                    status: "completed",
                    completedPublic: true,
                  },
                ],
              },
            });
          }
          if (discussionWindow?.throughTurn === 1 && discussionWindow?.beforeTurn === 2) {
            if (failTurn1) {
              return Effect.fail(new TestLoadError({ message: "turn 1 fetch failed" }));
            }
            return Effect.succeed(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [1],
                steps: [
                  ...makeTurnSteps(1),
                  makeStep(discussionSummaryStep(1), "sum-1", { headline: "Turn 1 summary" }),
                ],
              }),
            );
          }
          return Effect.succeed(tailDetail);
        });

        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });

        const memoryAtom = harness.atoms.discussionMemberMemory({
          environmentId: ENV_ID,
          runId: RUN_ID,
          throughTurn: 1,
        });
        const unmountMemory = harness.registry.mount(memoryAtom);
        const memoryDetail = yield* AtomRegistry.getResult(harness.registry, memoryAtom, {
          suspendOnWaiting: true,
        });
        unmountMemory();
        expect(requests.at(-1)).toEqual({ tailTurns: 1, memberMemoryThroughTurn: 1 });
        expect(memoryDetail.discussionHistory?.memberMemoryThreads?.[0]?.threadId).toBe(
          ThreadId.make("t-1-0"),
        );

        const failedEnsure = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 1 },
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(failedEnsure)).toBe(true);
        expect(harness.registry.get(harness.overlayAtom).earlierError).toBeNull();
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);

        failTurn1 = false;
        const loadedWithTurn1 = yield* harness.atoms.ensureDiscussionTurnLoaded.run(
          harness.registry,
          {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 1 },
          },
        );
        expect(
          loadedWithTurn1?.steps.find((s) => s.name === discussionSummaryStep(1))?.result,
        ).toEqual({ headline: "Turn 1 summary" });
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
      }),
  );

  it.effect(
    "reconciles stale older page against already-completed tail and retries failed summary refetches",
    () =>
      Effect.gen(function* () {
        const slowPageGate = yield* Deferred.make<void>();
        let tailCompleted = false;
        let summaryRefetchAttempts = 0;

        const harness = yield* makeAtomHarness(({ discussionWindow }) => {
          if (discussionWindow?.tailTurns !== undefined) {
            const turn0Entry = tailCompleted
              ? makeTurnEntry(0, {
                  hasSummary: true,
                  summaryStatus: "completed",
                  summaryUpdatedAt: "2026-06-01T10:00:25.000Z",
                })
              : makeTurnEntry(0, {
                  hasSummary: false,
                  summaryStatus: "running",
                  summaryUpdatedAt: "2026-06-01T10:00:10.000Z",
                });
            return Effect.succeed(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [2, 3],
                turnIndex: [turn0Entry, makeTurnEntry(1), makeTurnEntry(2), makeTurnEntry(3)],
                steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
              }),
            );
          }
          if (discussionWindow?.throughTurn === 0 && discussionWindow?.beforeTurn === 1) {
            summaryRefetchAttempts += 1;
            if (summaryRefetchAttempts === 1) {
              return Effect.fail(new TestLoadError({ message: "transient refetch failure" }));
            }
            return Effect.succeed(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [0],
                steps: [
                  ...makeTurnSteps(0),
                  makeStep(
                    discussionSummaryStep(0),
                    "sum-0",
                    { headline: "Retried completed summary" },
                    { status: "completed", endedAt: "2026-06-01T10:00:25.000Z" },
                  ),
                ],
              }),
            );
          }
          // Slow loadEarlier page captured Turn 0 while summary-0 was still running.
          return Deferred.await(slowPageGate).pipe(
            Effect.as(
              makeDetail({
                totalTurns: 4,
                loadedTurns: [0, 1],
                steps: [
                  ...makeTurnSteps(0),
                  makeStep(discussionSummaryStep(0), "sum-0", null, {
                    status: "running",
                    startedAt: "2026-06-01T10:00:10.000Z",
                    endedAt: null,
                  }),
                  ...makeTurnSteps(1),
                ],
              }),
            ),
          );
        });

        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });

        // Start slow loadEarlier; before it resolves, tail refreshes with Turn 0 summary already completed.
        const pageFiber = yield* harness.atoms.loadEarlierDiscussionHistory
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID },
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        tailCompleted = true;
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });

        // Slow page resolves with stale running summary; post-merge reconciliation immediately triggers refetch attempt #1 (which fails).
        yield* Deferred.succeed(slowPageGate, undefined);
        yield* Fiber.await(pageFiber);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(summaryRefetchAttempts).toBe(1);
        expect(
          AsyncResult.getOrElse(harness.registry.get(harness.detailAtom), () => null)?.steps.find(
            (s) => s.name === discussionSummaryStep(0),
          )?.status,
        ).toBe("running");

        // Next tail refresh sees cached summary is still stale and retries cleanly (not stuck in-flight).
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(summaryRefetchAttempts).toBe(2);
        expect(
          AsyncResult.getOrElse(harness.registry.get(harness.detailAtom), () => null)?.steps.find(
            (s) => s.name === discussionSummaryStep(0),
          ),
        ).toMatchObject({ status: "completed", result: { headline: "Retried completed summary" } });
      }),
  );

  it("advances includeIndependentForMembers paging cleanly past empty/non-matching independent turns to turn 0", () => {
    // 17 public turns (0..16) + 1 all-failed/all-PASS subset independent turn (17, independentReplyMembers: [])
    // + 12 private turns (18..29) in the tail.
    const turnIndex: DiscussionTurnIndexEntry[] = [
      ...Array.from({ length: 17 }, (_, turn) =>
        makeTurnEntry(turn, { visibility: "public", scope: "public" }),
      ),
      makeTurnEntry(17, {
        visibility: "independent",
        scope: "0,1",
        audience: [0, 1],
        independentReplyMembers: [],
      }),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeTurnEntry(18 + idx, {
          visibility: "single",
          audience: [0],
          scope: "0",
        }),
      ),
    ];
    let loadedTurns = Array.from({ length: 12 }, (_, idx) => 18 + idx);
    const seenBeforeTurns: number[] = [];

    for (let step = 0; step < 5; step += 1) {
      const detail = makeDetail({
        totalTurns: 30,
        loadedTurns,
        turnIndex,
        steps: [],
      });
      const win = buildDiscussionLoadEarlierWindow(detail, {
        scope: "public",
        includeIndependentForMembers: [0],
        limitTurns: 8,
      });
      if (win === null) break;
      expect(win.beforeTurn).toBeDefined();
      expect(seenBeforeTurns).not.toContain(win.beforeTurn!);
      seenBeforeTurns.push(win.beforeTurn!);
      // Simulate server returning up to `limitTurns` matching turns strictly below `beforeTurn`
      // (excluding turn 17 because `independentReplyMembers: []`).
      const matching = turnIndex
        .filter(
          (entry) =>
            entry.turn < win.beforeTurn! &&
            (entry.scope === "public" ||
              (entry.visibility === "independent" &&
                (entry.independentReplyMembers?.includes(0) ?? false))),
        )
        .slice(-(win.limitTurns ?? 8))
        .map((entry) => entry.turn);
      loadedTurns = [...new Set([...loadedTurns, ...matching])].sort((a, b) => a - b);
    }

    // Reached Turn 0 cleanly across 3 pages (beforeTurn: 17 -> 9 -> 1) without stalling on Turn 17!
    expect(seenBeforeTurns).toEqual([17, 9, 1]);
    expect(loadedTurns[0]).toBe(0);
    expect(loadedTurns).not.toContain(17);
  });

  it.effect(
    "reconciles ephemeral and persistent ensureDiscussionTurnLoaded races (completed v2, failed, deleted, and still-stale failure)",
    () =>
      Effect.gen(function* () {
        let gate: Deferred.Deferred<void> | null = null;
        let tailState: "v1" | "v2" | "failed" | "deleted" | "v3" = "v1";
        let pageResponseQueue: Array<WorkflowStep | null | "fail-network"> = [];
        let targetFetchCount = 0;

        const makeTail = (): WorkflowRunDetail => {
          const turn0Entry =
            tailState === "v1"
              ? makeTurnEntry(0, {
                  hasSummary: true,
                  summaryStatus: "completed",
                  summaryUpdatedAt: "2026-06-01T10:00:20.000Z",
                })
              : tailState === "v2"
                ? makeTurnEntry(0, {
                    hasSummary: true,
                    summaryStatus: "completed",
                    summaryUpdatedAt: "2026-06-01T10:00:40.000Z",
                  })
                : tailState === "failed"
                  ? makeTurnEntry(0, {
                      hasSummary: false,
                      summaryStatus: "failed",
                      summaryUpdatedAt: "2026-06-01T10:00:50.000Z",
                    })
                  : tailState === "deleted"
                    ? makeTurnEntry(0, { hasSummary: false })
                    : makeTurnEntry(0, {
                        hasSummary: true,
                        summaryStatus: "completed",
                        summaryUpdatedAt: "2026-06-01T10:01:00.000Z",
                      });
          return makeDetail({
            totalTurns: 4,
            loadedTurns: [2, 3],
            turnIndex: [turn0Entry, makeTurnEntry(1), makeTurnEntry(2), makeTurnEntry(3)],
            steps: [...makeTurnSteps(2), ...makeTurnSteps(3)],
          });
        };

        const summaryV1 = makeStep(
          discussionSummaryStep(0),
          "sum-0",
          { headline: "Stale v1" },
          { status: "completed", endedAt: "2026-06-01T10:00:20.000Z" },
        );
        const summaryV2 = makeStep(
          discussionSummaryStep(0),
          "sum-0",
          { headline: "Fresh v2" },
          { status: "completed", endedAt: "2026-06-01T10:00:40.000Z" },
        );
        const summaryFailed = makeStep(discussionSummaryStep(0), "sum-0", null, {
          status: "failed",
          endedAt: "2026-06-01T10:00:50.000Z",
        });
        const summaryV3 = makeStep(
          discussionSummaryStep(0),
          "sum-0",
          { headline: "Fresh v3" },
          { status: "completed", endedAt: "2026-06-01T10:01:00.000Z" },
        );

        const harness = yield* makeAtomHarness(({ discussionWindow }) => {
          if (discussionWindow?.tailTurns !== undefined) {
            return Effect.succeed(makeTail());
          }
          if (discussionWindow?.throughTurn === 0 && discussionWindow?.beforeTurn === 1) {
            targetFetchCount += 1;
            const nextResponse = pageResponseQueue.shift() ?? null;
            if (nextResponse === "fail-network") {
              return Effect.fail(new TestLoadError({ message: "summary refetch network error" }));
            }
            const summaryStep = nextResponse;
            const currentGate = gate;
            gate = null;
            const detail = makeDetail({
              totalTurns: 4,
              loadedTurns: [0],
              steps: [...makeTurnSteps(0), ...(summaryStep ? [summaryStep] : [])],
            });
            return currentGate !== null
              ? Deferred.await(currentGate).pipe(Effect.as(detail))
              : Effect.succeed(detail);
          }
          return Effect.succeed(makeTail());
        });

        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });

        // 1. Ephemeral race: completed v1 in flight -> tail advances to completed v2 -> refetches v2 without expanding overlay.
        gate = yield* Deferred.make<void>();
        const v2Gate = gate;
        pageResponseQueue = [summaryV1, summaryV2];
        const v2Fiber = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        tailState = "v2";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Deferred.succeed(v2Gate, undefined);
        const v2Result = yield* Fiber.join(v2Fiber);
        expect(v2Result?.steps.find((s) => s.name === discussionSummaryStep(0))).toMatchObject({
          status: "completed",
          result: { headline: "Fresh v2" },
        });
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(2);

        // 2. Ephemeral race: completed v2 in flight -> tail transitions to failed -> refetches failed without expanding overlay.
        gate = yield* Deferred.make<void>();
        const failedGate = gate;
        pageResponseQueue = [summaryV2, summaryFailed];
        const failedFiber = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        tailState = "failed";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Deferred.succeed(failedGate, undefined);
        const failedResult = yield* Fiber.join(failedFiber);
        expect(failedResult?.steps.find((s) => s.name === discussionSummaryStep(0))).toMatchObject({
          status: "failed",
          result: null,
        });
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(4);

        // 3. Ephemeral race: completed v2 in flight -> tail shows summary deleted -> strips summary-0 without extra refetch or expanding overlay.
        gate = yield* Deferred.make<void>();
        const deletedGate = gate;
        pageResponseQueue = [summaryV2];
        const deletedFiber = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        tailState = "deleted";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        yield* Deferred.succeed(deletedGate, undefined);
        const deletedResult = yield* Fiber.join(deletedFiber);
        expect(
          deletedResult?.steps.find((s) => s.name === discussionSummaryStep(0)),
        ).toBeUndefined();
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(5);

        // 4. Ephemeral still-stale failure: refetch keeps returning stale v1 while tail expects v3 -> fails with DiscussionTurnSummaryStaleError without leaking stale prose.
        tailState = "v3";
        harness.atoms.refreshDiscussionRun(harness.registry, {
          environmentId: ENV_ID,
          runId: RUN_ID,
        });
        yield* AtomRegistry.getResult(harness.registry, harness.detailAtom, {
          suspendOnWaiting: true,
        });
        pageResponseQueue = [summaryV1, summaryV1];
        const staleExit = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(staleExit)).toBe(true);
        if (Exit.isFailure(staleExit)) {
          expect(Cause.squash(staleExit.cause)).toMatchObject({
            _tag: "DiscussionTurnSummaryStaleError",
            runId: RUN_ID,
            turn: 0,
          });
        }
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(7);

        // 5. Ephemeral stale-refetch network error -> maps RPC error into DiscussionTurnSummaryStaleError preserving diagnostics, overlay stays unexpanded, and subsequent retry succeeds.
        pageResponseQueue = [summaryV1, "fail-network"];
        const refetchNetworkExit = yield* harness.atoms.ensureDiscussionTurnLoaded
          .run(harness.registry, {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(refetchNetworkExit)).toBe(true);
        if (Exit.isFailure(refetchNetworkExit)) {
          const squashed = Cause.squash(refetchNetworkExit.cause);
          expect(squashed).toMatchObject({
            _tag: "DiscussionTurnSummaryStaleError",
            runId: RUN_ID,
            turn: 0,
            detail: "summary refetch network error",
          });
          expect((squashed as { message?: string }).message).toContain(
            "summary refetch network error",
          );
        }
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(9);

        pageResponseQueue = [summaryV3];
        const retriedResult = yield* harness.atoms.ensureDiscussionTurnLoaded.run(
          harness.registry,
          {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          },
        );
        expect(retriedResult?.steps.find((s) => s.name === discussionSummaryStep(0))).toMatchObject(
          {
            status: "completed",
            result: { headline: "Fresh v3" },
          },
        );
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(false);
        expect(targetFetchCount).toBe(10);

        // 6. Persistent path (mergeIntoOverlay: true) also reconciles synchronously before returning and persisting.
        pageResponseQueue = [summaryV1, summaryV3];
        const persistentResult = yield* harness.atoms.ensureDiscussionTurnLoaded.run(
          harness.registry,
          {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0, mergeIntoOverlay: true },
          },
        );
        expect(
          persistentResult?.steps.find((s) => s.name === discussionSummaryStep(0)),
        ).toMatchObject({
          status: "completed",
          result: { headline: "Fresh v3" },
        });
        expect(harness.registry.get(harness.overlayAtom).expanded).toBe(true);
        expect(
          harness.registry.get(harness.overlayAtom).loadedStepsByName.get(discussionSummaryStep(0))
            ?.result,
        ).toEqual({ headline: "Fresh v3" });

        // 7. Cached fresh hit in expanded overlay returns in 0 RPCs; stale cached hit (v1 in overlay while tail moved to v3 and background refetch is pending) refetches synchronously without forceReload.
        const fetchesBeforeFreshHit = targetFetchCount;
        const freshCacheHit = yield* harness.atoms.ensureDiscussionTurnLoaded.run(
          harness.registry,
          {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          },
        );
        expect(targetFetchCount).toBe(fetchesBeforeFreshHit);
        expect(
          freshCacheHit?.steps.find((s) => s.name === discussionSummaryStep(0))?.result,
        ).toEqual({ headline: "Fresh v3" });

        const expandedOverlay = harness.registry.get(harness.overlayAtom);
        const staleSteps = new Map(expandedOverlay.loadedStepsByName);
        staleSteps.set(discussionSummaryStep(0), summaryV1);
        harness.registry.set(harness.overlayAtom, {
          ...expandedOverlay,
          loadedStepsByName: staleSteps,
        });
        pageResponseQueue = [summaryV3];
        const reconciledFromStaleCache = yield* harness.atoms.ensureDiscussionTurnLoaded.run(
          harness.registry,
          {
            environmentId: ENV_ID,
            input: { runId: RUN_ID, turn: 0 },
          },
        );
        expect(targetFetchCount).toBe(fetchesBeforeFreshHit + 1);
        expect(
          reconciledFromStaleCache?.steps.find((s) => s.name === discussionSummaryStep(0))?.result,
        ).toEqual({ headline: "Fresh v3" });
      }),
  );
});
