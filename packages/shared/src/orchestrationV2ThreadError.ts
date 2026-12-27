import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2LimitRecovery,
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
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

export const STAGE_REVIEW_COLLECT_REPORT_MESSAGE_PREFIX = "message:stage-review:collect:";

export function stageReviewCollectReportMessageId(input: {
  readonly parentRunId: RunId;
  readonly reviewId: string;
  readonly attempt: number;
}): MessageId {
  return MessageId.make(
    `${STAGE_REVIEW_COLLECT_REPORT_MESSAGE_PREFIX}${encodeURIComponent(input.parentRunId)}:${encodeURIComponent(input.reviewId)}:${input.attempt}`,
  );
}

export function parseStageReviewCollectReportParentRunId(messageId: string): RunId | undefined {
  if (!messageId.startsWith(STAGE_REVIEW_COLLECT_REPORT_MESSAGE_PREFIX)) return undefined;
  const rest = messageId.slice(STAGE_REVIEW_COLLECT_REPORT_MESSAGE_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return undefined;
  try {
    const decoded = decodeURIComponent(rest.slice(0, sep)).trim();
    return decoded.length > 0 ? RunId.make(decoded) : undefined;
  } catch {
    return undefined;
  }
}

function isSubordinateCollectReportMessage(
  message: Pick<OrchestrationV2ConversationMessage, "role" | "createdBy"> & {
    readonly id?: MessageId | undefined;
  },
): boolean {
  return (
    message.role === "user" &&
    message.createdBy === "system" &&
    message.id !== undefined &&
    parseStageReviewCollectReportParentRunId(message.id) !== undefined
  );
}

/** Collects an implementation run together with its automatic continuations, system delegated wakes, and subordinate stage-report collection nudges. */
export function collectImplementationRunCohort(input: {
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId">
  >;
  readonly messages?: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      "role" | "runId" | "delegatedCompletion" | "notification" | "createdBy"
    > & { readonly id?: MessageId | undefined }
  >;
  readonly implementationRunId?: RunId | undefined;
  readonly settledRunId?: RunId | undefined;
}): ReadonlySet<RunId> {
  const root = input.implementationRunId ?? input.settledRunId;
  const cohort = new Set<RunId>();
  if (root === undefined) return cohort;
  // Restart and quota recovery inherit any work still pending from the interrupted run.
  const recoveryParents = new Map<RunId, RunId>();
  const children = new Map<RunId, RunId[]>();
  const link = (parent: RunId | undefined, child: RunId) => {
    if (parent === undefined) return;
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  };
  for (const run of input.runs) {
    const parent = run.restartContinuationOfRunId ?? run.usageLimitContinuationOfRunId;
    if (parent !== undefined) recoveryParents.set(run.id, parent);
    link(parent, run.id);
  }
  for (const message of input.messages ?? []) {
    if (message.role !== "user" || message.runId === null || message.createdBy === "user") continue;
    const collectParentRunId =
      message.createdBy === "system" && message.id !== undefined
        ? parseStageReviewCollectReportParentRunId(message.id)
        : undefined;
    link(
      message.delegatedCompletion?.parentRunId ??
        message.notification?.sourceRunId ??
        collectParentRunId,
      message.runId,
    );
  }
  // A waiter result alone never establishes ancestry.
  for (
    let id: RunId | undefined = root;
    id !== undefined && !cohort.has(id);
    id = recoveryParents.get(id)
  ) {
    cohort.add(id);
  }
  for (const parent of cohort) {
    for (const child of children.get(parent) ?? []) cohort.add(child);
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
  readonly allowTerminalNonCompletedAnchor?: boolean | undefined;
}): boolean {
  const cohort = collectImplementationRunCohort(input);
  if (cohort.size === 0) return false;
  if (input.settledRunId !== undefined && !cohort.has(input.settledRunId)) return true;
  const cohortRuns = input.runs.filter((run) => cohort.has(run.id));
  const root = input.implementationRunId ?? input.settledRunId;
  if (
    !cohortRuns.some((run) => run.id === root) ||
    (input.settledRunId !== undefined && !cohortRuns.some((run) => run.id === input.settledRunId))
  )
    return true;
  if (input.settledRunId !== undefined) {
    const origin = cohortRuns.find((run) => run.id === root);
    const originStatusAllowed =
      origin?.status === "completed" ||
      (input.allowTerminalNonCompletedAnchor === true &&
        (origin?.status === "failed" ||
          origin?.status === "interrupted" ||
          origin?.status === "cancelled"));
    if (
      !originStatusAllowed &&
      !cohortRuns.some(
        (run) =>
          run.restartContinuationOfRunId === root || run.usageLimitContinuationOfRunId === root,
      )
    )
      return true;
  }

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
      message.scheduledTaskId !== undefined ||
      isSubordinateCollectReportMessage(message)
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

const REFUSED_CONTINUATION_BACKOFF_MINUTES = [2, 5, 15] as const;

/** A usage-limit failure's reset when it is after the run ended; null when not limited. */
function laterUsageLimitReset(
  run: OrchestrationV2Run,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
): { readonly resetAt: string | null } | null {
  const failure = latestRootProviderFailure(run, turnItems);
  if (failure?.class !== "usage_limit") return null;
  const endedMs = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
  return {
    resetAt: failure.resetAt && Date.parse(failure.resetAt) > endedMs ? failure.resetAt : null,
  };
}

/**
 * When usage-limit recovery may resume `run`: the provider's reset when it is after the run
 * ended. A continuation refused with no later reset retries after a backoff, giving up after
 * the last step; any other limited run without a later reset has nothing to wait for.
 */
export function usageLimitRecoveryResetAt(
  run: OrchestrationV2Run | null,
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<FailureScanTurnItem>,
): string | null {
  const limit = run === null ? null : laterUsageLimitReset(run, turnItems);
  if (run === null || limit === null) return null;
  if (limit.resetAt !== null) return limit.resetAt;
  let refusals = 0;
  for (const current of usageLimitContinuationChain(run, runs)) {
    if (current.usageLimitContinuationOfRunId === undefined) break;
    const refused = laterUsageLimitReset(current, turnItems);
    if (refused === null || refused.resetAt !== null) break;
    refusals += 1;
  }
  return refusedContinuationRetryAt(run.completedAt ?? run.requestedAt, refusals);
}

/** When recovery retries a continuation refused `refusals` times in a row; null once it gives up. */
export function refusedContinuationRetryAt(endedAt: DateTime.Utc, refusals: number): string | null {
  const minutes = REFUSED_CONTINUATION_BACKOFF_MINUTES[refusals - 1];
  return minutes === undefined ? null : DateTime.formatIso(DateTime.add(endedAt, { minutes }));
}

/**
 * `run` and the runs its continuation chain retries, as far as the backoff can count, so a
 * long or cyclic chain costs at most one more step than the backoff has.
 */
export function usageLimitContinuationChain(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> {
  const chain = [run];
  let current: OrchestrationV2Run | undefined = run;
  while (
    chain.length <= REFUSED_CONTINUATION_BACKOFF_MINUTES.length &&
    current.usageLimitContinuationOfRunId !== undefined
  ) {
    const sourceRunId: string = current.usageLimitContinuationOfRunId;
    current = runs.find((candidate) => candidate.id === sourceRunId);
    if (current === undefined) break;
    chain.push(current);
  }
  return chain;
}

/**
 * The reset a usage-limit notice offers for `runId`, which stopped at `stoppedAtMs`: the
 * provider's reset when it is later. Otherwise a recovery still armed for the run (auto-resume
 * on, or its snooze still ahead) carries the server's retry time; else the provider's reset.
 */
export function usageLimitNoticeResetAt(input: {
  readonly runId: string | null | undefined;
  readonly resetAt: string | null | undefined;
  readonly stoppedAtMs: number;
  readonly recovery: OrchestrationV2LimitRecovery | null | undefined;
  readonly snoozedUntilMs: number | null;
  readonly nowMs: number;
}): string | null {
  const { runId, resetAt, stoppedAtMs, recovery, snoozedUntilMs, nowMs } = input;
  if (resetAt != null && Date.parse(resetAt) > stoppedAtMs) return resetAt;
  if (runId == null || recovery?.runId !== runId) return resetAt ?? null;
  const retryMs = Date.parse(recovery.resetAt);
  const armed =
    recovery.autoResume ||
    (recovery.snooze === true && snoozedUntilMs === retryMs && retryMs > nowMs);
  return armed && retryMs > stoppedAtMs ? recovery.resetAt : (resetAt ?? null);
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
