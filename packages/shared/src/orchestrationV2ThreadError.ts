import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type ErrorTurnItem = Extract<OrchestrationV2TurnItem, { type: "error" }>;
/** Only error items are read, so callers may pass items stripped of other fields. */
type FailureScanTurnItem =
  | ErrorTurnItem
  | { readonly type: Exclude<OrchestrationV2TurnItem["type"], "error"> };

export function latestRootProviderFailure(
  run: OrchestrationV2Run | null,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
): OrchestrationV2ProviderFailure | null {
  return latestRootProviderFailureItem(run, turnItems)?.failure ?? null;
}

export function latestRootProviderFailureItem(
  run: OrchestrationV2Run | null,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
): ErrorTurnItem | null {
  if (run?.status !== "failed") return null;
  let latest: ErrorTurnItem | null = null;
  for (const item of turnItems) {
    if (
      item.type !== "error" ||
      item.status !== "failed" ||
      item.runId !== run.id ||
      item.nodeId !== run.rootNodeId
    )
      continue;
    if (
      latest === null ||
      DateTime.toEpochMillis(item.updatedAt) > DateTime.toEpochMillis(latest.updatedAt) ||
      (DateTime.toEpochMillis(item.updatedAt) === DateTime.toEpochMillis(latest.updatedAt) &&
        (item.ordinal > latest.ordinal || (item.ordinal === latest.ordinal && item.id > latest.id)))
    ) {
      latest = item;
    }
  }
  return latest;
}

export function threadErrorSummary(
  failure: OrchestrationV2ProviderFailure | null,
  sessionError: string | null,
) {
  const currentFailure =
    sessionError !== null && sessionError !== failure?.message ? null : failure;
  return {
    usageLimitResetAt:
      currentFailure?.class === "usage_limit" ? (currentFailure.resetAt ?? null) : null,
    lastError: sessionError ?? failure?.message ?? null,
    lastErrorClass: currentFailure?.class ?? null,
    lastErrorCode: currentFailure?.code ?? null,
  };
}

export function latestExecutedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
): OrchestrationV2Run | null {
  let latest: OrchestrationV2Run | null = null;
  for (const run of runs) {
    if (run.status === "queued") continue;
    if (run.status === "cancelled" && run.startedAt === null) continue;
    if (latest === null || runRanAfter(run, latest)) latest = run;
  }
  return latest;
}

/**
 * Work started now would run in the project checkout, not the worktree the thread asked for. A
 * failed or interrupted setup leaves the request standing until a worktree exists or later work
 * has run past it.
 */
export function orchestrationV2WorktreePending(
  worktreePath: string | null,
  runs: ReadonlyArray<OrchestrationV2Run>,
): boolean {
  if (worktreePath !== null) return false;
  const latest = latestExecutedRun(runs);
  if (latest !== null) {
    return (
      (latest.status === "preparing" ||
        latest.status === "failed" ||
        latest.status === "interrupted") &&
      latest.startedAt === null &&
      latest.workspacePreparation?.type === "worktree"
    );
  }
  return runs.some(
    (run) =>
      run.status === "cancelled" &&
      run.startedAt === null &&
      run.workspacePreparation?.type === "worktree",
  );
}

/** Held queues can execute out of ordinal order; unfinished runs count as latest. */
export function runRanAfter(
  run: Pick<OrchestrationV2Run, "ordinal" | "completedAt">,
  other: Pick<OrchestrationV2Run, "ordinal" | "completedAt">,
): boolean {
  const end = (candidate: typeof run) =>
    !candidate.completedAt
      ? Number.POSITIVE_INFINITY
      : DateTime.toEpochMillis(candidate.completedAt);
  return end(run) === end(other) ? run.ordinal > other.ordinal : end(run) > end(other);
}

/** Collects an implementation run together with its automatic continuations and system delegated wakes. */
export function collectImplementationRunCohort(input: {
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId">
  >;
  readonly messages?: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      "role" | "runId" | "delegatedCompletion" | "notification" | "createdBy"
    >
  >;
  readonly implementationRunId?: RunId | undefined;
  readonly settledRunId?: RunId | undefined;
}): ReadonlySet<RunId> {
  const cohort = new Set<RunId>();
  if (input.implementationRunId !== undefined) cohort.add(input.implementationRunId);
  if (input.settledRunId !== undefined) cohort.add(input.settledRunId);
  const messagesByRun = new Map<
    RunId,
    Array<
      Pick<
        OrchestrationV2ConversationMessage,
        "role" | "runId" | "delegatedCompletion" | "notification" | "createdBy"
      >
    >
  >();
  for (const message of input.messages ?? []) {
    if (message.role !== "user" || message.runId === null) continue;
    const list = messagesByRun.get(message.runId);
    if (list) list.push(message);
    else messagesByRun.set(message.runId, [message]);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of input.runs) {
      if (cohort.has(run.id)) {
        if (
          run.restartContinuationOfRunId !== undefined &&
          !cohort.has(run.restartContinuationOfRunId)
        ) {
          cohort.add(run.restartContinuationOfRunId);
          grew = true;
        }
        if (
          run.usageLimitContinuationOfRunId !== undefined &&
          !cohort.has(run.usageLimitContinuationOfRunId)
        ) {
          cohort.add(run.usageLimitContinuationOfRunId);
          grew = true;
        }
        for (const msg of messagesByRun.get(run.id) ?? []) {
          const parentId =
            msg.delegatedCompletion?.parentRunId ??
            (msg.createdBy !== "user" ? msg.notification?.sourceRunId : undefined);
          if (parentId !== undefined && !cohort.has(parentId)) {
            cohort.add(parentId);
            grew = true;
          }
        }
        continue;
      }
      const isAutoContinuation =
        (run.restartContinuationOfRunId !== undefined &&
          cohort.has(run.restartContinuationOfRunId)) ||
        (run.usageLimitContinuationOfRunId !== undefined &&
          cohort.has(run.usageLimitContinuationOfRunId));
      const isSystemDelegatedWake = (messagesByRun.get(run.id) ?? []).some((msg) => {
        const parentId =
          msg.delegatedCompletion?.parentRunId ??
          (msg.createdBy !== "user" ? msg.notification?.sourceRunId : undefined);
        return parentId !== undefined && cohort.has(parentId);
      });
      if (isAutoContinuation || isSystemDelegatedWake) {
        cohort.add(run.id);
        grew = true;
      }
    }
  }
  return cohort;
}

/**
 * Returns true if any independent run started after the earliest cohort run (including runs
 * interleaved between an implementation run and its delegated wake) OR any user steer /
 * promote-to-steer / restart was injected into a cohort run.
 */
export function hasIndependentRunOrUserSteerSinceAnchor(input: {
  readonly runs: ReadonlyArray<
    Pick<
      OrchestrationV2Run,
      | "id"
      | "ordinal"
      | "status"
      | "startedAt"
      | "completedAt"
      | "restartContinuationOfRunId"
      | "usageLimitContinuationOfRunId"
    >
  >;
  readonly messages?: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      | "id"
      | "role"
      | "runId"
      | "createdBy"
      | "delegatedCompletion"
      | "notification"
      | "scheduledTaskId"
    >
  >;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly implementationRunId?: RunId | undefined;
  readonly settledRunId?: RunId | undefined;
}): boolean {
  const cohort = collectImplementationRunCohort(input);
  if (cohort.size === 0) return false;
  const cohortRuns = input.runs.filter((run) => cohort.has(run.id));
  if (cohortRuns.length === 0) return false;

  let earliestCohortRun = cohortRuns[0]!;
  for (let i = 1; i < cohortRuns.length; i += 1) {
    const candidate = cohortRuns[i]!;
    if (candidate.ordinal < earliestCohortRun.ordinal) {
      earliestCohortRun = candidate;
    }
  }

  const hasIndependentLaterRun = input.runs.some((run) => {
    if (cohort.has(run.id)) return false;
    if (run.status === "queued" || (run.status === "cancelled" && run.startedAt === null)) {
      return false;
    }
    return run.ordinal > earliestCohortRun.ordinal || runRanAfter(run, earliestCohortRun);
  });
  if (hasIndependentLaterRun) return true;

  const initialRunId = input.implementationRunId ?? earliestCohortRun.id;
  for (const item of input.turnItems ?? []) {
    if (
      item.runId !== null &&
      cohort.has(item.runId) &&
      item.type === "user_message" &&
      item.createdBy === "user" &&
      (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
    ) {
      return true;
    }
  }
  const directPromptsByCohortRun = new Map<RunId, { total: number; userAuthored: number }>();
  for (const message of input.messages ?? []) {
    if (
      message.role !== "user" ||
      message.runId === null ||
      !cohort.has(message.runId) ||
      message.delegatedCompletion !== undefined ||
      message.notification !== undefined ||
      message.scheduledTaskId !== undefined
    ) {
      continue;
    }
    const counts = directPromptsByCohortRun.get(message.runId) ?? { total: 0, userAuthored: 0 };
    counts.total += 1;
    if (message.createdBy === "user") counts.userAuthored += 1;
    directPromptsByCohortRun.set(message.runId, counts);
  }
  for (const [runId, counts] of directPromptsByCohortRun) {
    if (runId === initialRunId) {
      if (counts.total >= 2 && counts.userAuthored >= 1) return true;
    } else if (counts.userAuthored >= 1) {
      return true;
    }
  }
  return false;
}

export function usageLimitBlockedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
  sessionError: string | null,
): OrchestrationV2Run | null {
  const executed = latestExecutedRun(runs);
  if (executed?.status !== "failed") return null;
  const summary = threadErrorSummary(latestRootProviderFailure(executed, turnItems), sessionError);
  return summary.lastErrorClass === "usage_limit" ? executed : null;
}

/** Retains a limited run's outcome when higher-ordinal runs never started. */
export function usageLimitRunPresentedAsLatest(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
  sessionError: string | null,
): OrchestrationV2Run | null {
  const blocked = usageLimitBlockedRun(runs, turnItems, sessionError);
  return blocked !== null && runs.some((run) => run.ordinal > blocked.ordinal) ? blocked : null;
}

export function latestUnheldRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
): OrchestrationV2Run | null {
  let latest: OrchestrationV2Run | null = null;
  for (const run of runs) {
    if (run.status === "queued" && run.queueHeld === true) continue;
    if (outlivedBeforeStart(run, runs)) continue;
    if (latest === null || run.ordinal > latest.ordinal) latest = run;
  }
  return latest;
}

// Steering a queued message cancels its run before it starts and hands the message to the
// earlier run, which outlives the cancellation; that earlier run then presents as latest.
function outlivedBeforeStart(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): boolean {
  if (run.status !== "cancelled" || run.startedAt !== null || !run.completedAt) return false;
  const cancelledAt = DateTime.toEpochMillis(run.completedAt);
  return runs.some(
    (earlier) =>
      earlier.ordinal < run.ordinal &&
      earlier.status !== "queued" &&
      (!earlier.completedAt || DateTime.toEpochMillis(earlier.completedAt) >= cancelledAt),
  );
}
