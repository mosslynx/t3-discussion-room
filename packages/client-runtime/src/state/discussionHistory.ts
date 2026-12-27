import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  discussionSummaryStep,
  type DiscussionHistoryMeta,
  type DiscussionHistoryWindow,
  type DiscussionTurnIndexEntry,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
  type WorkflowStep,
  type WorkflowStepStatus,
} from "@t3tools/contracts/workflow";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import { workflowRunRefreshKey } from "../workflows.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

export const DEFAULT_DISCUSSION_TAIL_TURNS = 12;
const DISCUSSION_LOAD_EARLIER_PAGE_TURNS = 16;
const MAX_ENSURE_TURN_SUMMARY_RETRIES = 2;

const DISCUSSION_HISTORY_IDLE_TTL_MS = 5 * 60_000;

class DiscussionTurnSummaryStaleError extends Schema.TaggedError<DiscussionTurnSummaryStaleError>()(
  "DiscussionTurnSummaryStaleError",
  {
    runId: Schema.String,
    turn: Schema.Number,
    detail: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail
      ? `Discussion turn ${this.turn} summary is out of date (${this.detail}); retry loading the turn.`
      : `Discussion turn ${this.turn} summary is out of date; retry loading the turn.`;
  }
}

export interface DiscussionRunTarget {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}

export interface DiscussionMemberMemoryTarget {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly throughTurn: number;
}

export interface DiscussionEnsureTurnLoadedInput {
  readonly runId: string;
  readonly turn: number;
  readonly forceReload?: boolean | undefined;
  readonly mergeIntoOverlay?: boolean | undefined;
}

export interface DiscussionLoadEarlierOptions {
  readonly beforeTurn?: number | undefined;
  readonly throughTurn?: number | undefined;
  readonly limitTurns?: number | undefined;
  readonly scope?: string | undefined;
  readonly includeIndependentForMembers?: ReadonlyArray<number> | undefined;
  readonly loadAll?: boolean | undefined;
  readonly retry?: boolean | undefined;
}

export interface DiscussionLoadEarlierInput {
  readonly runId: string;
  readonly options?: DiscussionLoadEarlierOptions | undefined;
}

export interface DiscussionHistoryOverlayState {
  readonly generation: number;
  readonly loadedStepsByName: ReadonlyMap<string, WorkflowStep>;
  readonly loadedTurns: ReadonlyArray<number>;
  readonly tailLoadedTurns: ReadonlyArray<number>;
  readonly expanded: boolean;
  readonly loadingEarlier: boolean;
  readonly earlierError: unknown | null;
  readonly lastFailedOptions: DiscussionLoadEarlierOptions | null;
}

export interface DiscussionHistoryViewState {
  readonly hasMoreEarlier: boolean;
  readonly unloadedEarlierCount: number;
  readonly oldestLoadedTurn: number | null;
  readonly nextBeforeTurn: number | null;
  readonly totalTurnsInScope: number;
  readonly totalTurns: number;
  readonly expanded: boolean;
  readonly loadingEarlier: boolean;
  readonly earlierError: unknown | null;
  readonly hasBoundedHistory: boolean;
}

const EMPTY_STEPS_MAP: ReadonlyMap<string, WorkflowStep> = new Map();
const EMPTY_TURNS: ReadonlyArray<number> = [];

export const EMPTY_DISCUSSION_HISTORY_OVERLAY: DiscussionHistoryOverlayState = {
  generation: 0,
  loadedStepsByName: EMPTY_STEPS_MAP,
  loadedTurns: EMPTY_TURNS,
  tailLoadedTurns: EMPTY_TURNS,
  expanded: false,
  loadingEarlier: false,
  earlierError: null,
  lastFailedOptions: null,
};

const PER_TURN_STEP_PATTERN = /^(?:message|summary|delivery|refs)-(\d+)$|^reply-(\d+)-\d+-\d+$/;
const MESSAGE_STEP_PATTERN = /^message-(\d+)$/;

export function parseDiscussionPerTurnStepNumber(stepName: string): number | null {
  const match = PER_TURN_STEP_PATTERN.exec(stepName);
  if (!match) return null;
  const raw = match[1] ?? match[2];
  if (raw === undefined) return null;
  const turn = Number(raw);
  return Number.isSafeInteger(turn) && turn >= 0 ? turn : null;
}

function isRetainedOverlayStep(step: Pick<WorkflowStep, "name" | "status">): boolean {
  if (MESSAGE_STEP_PATTERN.test(step.name)) {
    return step.status === "completed";
  }
  if (parseDiscussionPerTurnStepNumber(step.name) !== null) {
    return true;
  }
  return step.name.startsWith("stage-review-") || step.name.startsWith("review-");
}

function mergeSortedTurns(
  existing: ReadonlyArray<number>,
  incoming: ReadonlyArray<number>,
  maxExclusive?: number | undefined,
): ReadonlyArray<number> {
  const set = new Set<number>();
  for (const turn of existing) {
    if (
      Number.isSafeInteger(turn) &&
      turn >= 0 &&
      (maxExclusive === undefined || turn < maxExclusive)
    ) {
      set.add(turn);
    }
  }
  for (const turn of incoming) {
    if (
      Number.isSafeInteger(turn) &&
      turn >= 0 &&
      (maxExclusive === undefined || turn < maxExclusive)
    ) {
      set.add(turn);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Absorbs the current live tail turns into an expanded overlay so turns sliding out of the fixed
 * tail window as new rounds arrive never open a gap in the middle of an expanded history.
 */
export function absorbDiscussionTailIntoOverlay(
  overlay: DiscussionHistoryOverlayState,
  tail: WorkflowRunDetail,
): DiscussionHistoryOverlayState {
  const tailHistory = tail.discussionHistory;
  if (!overlay.expanded || tailHistory === undefined) return overlay;
  const freshTurnSet = new Set(tailHistory.loadedTurns);
  const nextSteps = new Map<string, WorkflowStep>();
  for (const [name, step] of overlay.loadedStepsByName) {
    const turn = parseDiscussionPerTurnStepNumber(name);
    if (turn !== null && (turn >= tailHistory.totalTurns || freshTurnSet.has(turn))) {
      continue;
    }
    nextSteps.set(name, step);
  }
  for (const step of tail.steps) {
    if (isRetainedOverlayStep(step)) {
      nextSteps.set(step.name, step);
    }
  }
  const nextLoadedTurns = mergeSortedTurns(
    overlay.loadedTurns,
    tailHistory.loadedTurns,
    tailHistory.totalTurns,
  );
  return {
    ...overlay,
    loadedStepsByName: nextSteps,
    loadedTurns: nextLoadedTurns,
    tailLoadedTurns: [...tailHistory.loadedTurns],
  };
}

/**
 * Merges a newly fetched earlier page into the overlay without overwriting fresher live tail turns.
 */
export function mergeDiscussionEarlierPage(
  overlay: DiscussionHistoryOverlayState,
  page: WorkflowRunDetail,
  currentTail?: WorkflowRunDetail | null | undefined,
): DiscussionHistoryOverlayState {
  const pageHistory = page.discussionHistory;
  if (pageHistory === undefined) {
    return {
      ...overlay,
      loadingEarlier: false,
      earlierError: null,
      lastFailedOptions: null,
    };
  }
  const base =
    !overlay.expanded && currentTail?.discussionHistory !== undefined
      ? absorbDiscussionTailIntoOverlay({ ...overlay, expanded: true }, currentTail)
      : overlay;
  const tailTurnSet = new Set(currentTail?.discussionHistory?.loadedTurns ?? EMPTY_TURNS);
  const nextSteps = new Map(base.loadedStepsByName);
  for (const step of page.steps) {
    if (!isRetainedOverlayStep(step)) continue;
    const turn = parseDiscussionPerTurnStepNumber(step.name);
    if (turn !== null && tailTurnSet.has(turn) && nextSteps.has(step.name)) {
      continue;
    }
    if (!nextSteps.has(step.name) || turn !== null) {
      if (step.name.startsWith("summary-")) {
        const existing = nextSteps.get(step.name);
        if (existing !== undefined) {
          const existingUpdated = stepUpdatedAt(existing);
          const incomingUpdated = stepUpdatedAt(step);
          if (
            existingUpdated !== null &&
            incomingUpdated !== null &&
            existingUpdated > incomingUpdated
          ) {
            continue;
          }
        }
      }
      nextSteps.set(step.name, step);
    }
  }
  const maxTurns = currentTail?.discussionHistory?.totalTurns ?? pageHistory.totalTurns;
  const nextLoadedTurns = mergeSortedTurns(base.loadedTurns, pageHistory.loadedTurns, maxTurns);
  const nextTailLoadedTurns = currentTail?.discussionHistory
    ? [...currentTail.discussionHistory.loadedTurns]
    : base.tailLoadedTurns;
  return {
    ...base,
    loadedStepsByName: nextSteps,
    loadedTurns: nextLoadedTurns,
    tailLoadedTurns: nextTailLoadedTurns,
    expanded: base.expanded || pageHistory.loadedTurns.length > 0,
    loadingEarlier: false,
    earlierError: null,
    lastFailedOptions: null,
  };
}

/**
 * Combines the latest live tail snapshot with any earlier turns loaded in memory.
 * Control steps (`member-*`, `summary-model-*`, `impl-*`, `autopilot-*`, `end`, open wait
 * `message-*`) and fresh tail turns always come authoritatively from `tail`.
 */
export function mergeDiscussionTailWithOverlay(
  tail: WorkflowRunDetail,
  overlay: DiscussionHistoryOverlayState,
): WorkflowRunDetail {
  const tailHistory = tail.discussionHistory;
  if (tailHistory === undefined) return tail;
  if (overlay.loadedStepsByName.size === 0 && overlay.loadedTurns.length === 0) return tail;

  const freshTurnSet = new Set(tailHistory.loadedTurns);
  const mergedStepsByName = new Map<string, WorkflowStep>();
  for (const [name, step] of overlay.loadedStepsByName) {
    const turn = parseDiscussionPerTurnStepNumber(name);
    if (turn !== null) {
      if (turn >= tailHistory.totalTurns || freshTurnSet.has(turn)) continue;
      mergedStepsByName.set(name, step);
      continue;
    }
    if (name.startsWith("stage-review-") || name.startsWith("review-")) {
      mergedStepsByName.set(name, step);
    }
  }
  for (const step of tail.steps) {
    mergedStepsByName.set(step.name, step);
  }

  const mergedLoadedTurns = mergeSortedTurns(
    overlay.loadedTurns,
    tailHistory.loadedTurns,
    tailHistory.totalTurns,
  );
  const mergedLoadedSet = new Set(mergedLoadedTurns);
  const oldestLoadedTurn = mergedLoadedTurns[0] ?? null;
  const hasMoreEarlier =
    tailHistory.turnIndex.length > 0
      ? tailHistory.turnIndex.some((entry) => !mergedLoadedSet.has(entry.turn))
      : oldestLoadedTurn !== null && oldestLoadedTurn > 0;

  const mergedHistory: DiscussionHistoryMeta = {
    ...tailHistory,
    loadedTurns: mergedLoadedTurns,
    oldestLoadedTurn,
    hasMoreEarlier,
  };

  return {
    ...tail,
    steps: [...mergedStepsByName.values()],
    discussionHistory: mergedHistory,
  };
}

export function collapseDiscussionHistoryOverlay(
  overlay: DiscussionHistoryOverlayState,
): DiscussionHistoryOverlayState {
  return {
    generation: overlay.generation + 1,
    loadedStepsByName: EMPTY_STEPS_MAP,
    loadedTurns: EMPTY_TURNS,
    tailLoadedTurns: EMPTY_TURNS,
    expanded: false,
    loadingEarlier: false,
    earlierError: null,
    lastFailedOptions: null,
  };
}

function isScopeCollapsible(
  loadedTurnsInScope: ReadonlyArray<number>,
  totalTurns: number,
  overlay: Pick<DiscussionHistoryOverlayState, "expanded"> & {
    readonly tailLoadedTurns?: ReadonlyArray<number> | undefined;
  },
): boolean {
  if (!overlay.expanded || loadedTurnsInScope.length === 0) return false;
  if (overlay.tailLoadedTurns !== undefined && overlay.tailLoadedTurns.length > 0) {
    const tailSet = new Set(overlay.tailLoadedTurns);
    let tailInScopeCount = 0;
    for (const turn of loadedTurnsInScope) {
      if (tailSet.has(turn)) tailInScopeCount += 1;
    }
    return tailInScopeCount > 0 && loadedTurnsInScope.length > tailInScopeCount;
  }
  if (totalTurns > DEFAULT_DISCUSSION_TAIL_TURNS) {
    const tailStart = totalTurns - DEFAULT_DISCUSSION_TAIL_TURNS;
    let tailInScopeCount = 0;
    for (const turn of loadedTurnsInScope) {
      if (turn >= tailStart) tailInScopeCount += 1;
    }
    return tailInScopeCount > 0 && loadedTurnsInScope.length > tailInScopeCount;
  }
  return true;
}

export function resolveDiscussionHistoryViewState(
  detail: WorkflowRunDetail | null | undefined,
  overlay: Pick<DiscussionHistoryOverlayState, "expanded" | "loadingEarlier" | "earlierError"> & {
    readonly tailLoadedTurns?: ReadonlyArray<number> | undefined;
  },
  scope?: string | null | undefined,
): DiscussionHistoryViewState {
  const history = detail?.discussionHistory;
  if (history === undefined) {
    return {
      hasMoreEarlier: false,
      unloadedEarlierCount: 0,
      oldestLoadedTurn: null,
      nextBeforeTurn: null,
      totalTurnsInScope: 0,
      totalTurns: 0,
      expanded: false,
      loadingEarlier: false,
      earlierError: null,
      hasBoundedHistory: false,
    };
  }
  const loadedSet = new Set(history.loadedTurns);
  const trimmedScope = scope?.trim() || null;
  if (trimmedScope !== null && history.turnIndex.length > 0) {
    const scopedEntries = history.turnIndex.filter((entry) => entry.scope === trimmedScope);
    const loadedEntries = scopedEntries.filter((entry) => loadedSet.has(entry.turn));
    const unloadedEntries = scopedEntries.filter((entry) => !loadedSet.has(entry.turn));
    const oldestLoadedTurn = loadedEntries[0]?.turn ?? null;
    const highestUnloaded = unloadedEntries.at(-1)?.turn ?? null;
    return {
      hasMoreEarlier: unloadedEntries.length > 0,
      unloadedEarlierCount: unloadedEntries.length,
      oldestLoadedTurn,
      nextBeforeTurn: highestUnloaded !== null ? highestUnloaded + 1 : null,
      totalTurnsInScope: scopedEntries.length,
      totalTurns: history.totalTurns,
      expanded: isScopeCollapsible(
        loadedEntries.map((entry) => entry.turn),
        history.totalTurns,
        overlay,
      ),
      loadingEarlier: overlay.loadingEarlier,
      earlierError: overlay.earlierError,
      hasBoundedHistory: true,
    };
  }
  const unloadedEntries =
    history.turnIndex.length > 0
      ? history.turnIndex.filter((entry) => !loadedSet.has(entry.turn))
      : [];
  const oldestLoadedTurn = history.oldestLoadedTurn;
  const highestUnloaded = unloadedEntries.at(-1)?.turn ?? null;
  const unloadedEarlierCount =
    history.turnIndex.length > 0
      ? unloadedEntries.length
      : history.hasMoreEarlier && oldestLoadedTurn !== null
        ? oldestLoadedTurn
        : 0;
  const nextBeforeTurn =
    highestUnloaded !== null
      ? highestUnloaded + 1
      : history.hasMoreEarlier && oldestLoadedTurn !== null && oldestLoadedTurn > 0
        ? oldestLoadedTurn
        : null;
  return {
    hasMoreEarlier: unloadedEarlierCount > 0 || history.hasMoreEarlier,
    unloadedEarlierCount,
    oldestLoadedTurn,
    nextBeforeTurn,
    totalTurnsInScope: history.totalTurns,
    totalTurns: history.totalTurns,
    expanded: isScopeCollapsible(history.loadedTurns, history.totalTurns, overlay),
    loadingEarlier: overlay.loadingEarlier,
    earlierError: overlay.earlierError,
    hasBoundedHistory: true,
  };
}

export interface DiscussionStaleSummaryRefetch {
  readonly turn: number;
  readonly expectedStatus: WorkflowStepStatus | null;
  readonly expectedUpdatedAt: string | null;
  readonly versionKey: string;
}

function summaryVersionKey(
  status: WorkflowStepStatus | null | undefined,
  updatedAt: string | null | undefined,
): string {
  return `${status ?? ""}|${updatedAt ?? ""}`;
}

function stepUpdatedAt(step: Pick<WorkflowStep, "startedAt" | "endedAt">): string | null {
  return step.endedAt ?? step.startedAt ?? null;
}

function hasSummaryStepInIndex(
  entry: Pick<DiscussionTurnIndexEntry, "hasSummary" | "summaryStatus">,
) {
  return entry.summaryStatus !== undefined || entry.hasSummary;
}

function isSummaryStepStale(
  step: WorkflowStep | undefined,
  entry: Pick<DiscussionTurnIndexEntry, "hasSummary" | "summaryStatus" | "summaryUpdatedAt">,
): boolean {
  if (!hasSummaryStepInIndex(entry)) return false;
  if (step === undefined) return true;
  const expectedStatus = entry.summaryStatus ?? null;
  const expectedUpdatedAt = entry.summaryUpdatedAt ?? null;
  const actualStatus = step.status;
  const actualUpdatedAt = stepUpdatedAt(step);
  if (expectedUpdatedAt !== null && actualUpdatedAt !== null) {
    if (actualUpdatedAt > expectedUpdatedAt) return false;
    if (actualUpdatedAt < expectedUpdatedAt) return true;
    return expectedStatus !== null && actualStatus !== expectedStatus;
  }
  if (expectedUpdatedAt !== null && actualUpdatedAt === null) {
    return true;
  }
  return expectedStatus !== null && actualStatus !== expectedStatus;
}

function findOutOfTailTurnIndexEntry(
  tail: WorkflowRunDetail | null,
  turn: number,
): DiscussionTurnIndexEntry | null {
  const history = tail?.discussionHistory;
  if (history === undefined || history.turnIndex.length === 0) return null;
  if (history.loadedTurns.includes(turn)) return null;
  return history.turnIndex.find((entry) => entry.turn === turn) ?? null;
}

function stripDeletedTargetSummary(
  detail: WorkflowRunDetail,
  turn: number,
  tail: WorkflowRunDetail | null,
): WorkflowRunDetail {
  const entry = findOutOfTailTurnIndexEntry(tail, turn);
  if (!entry || hasSummaryStepInIndex(entry)) return detail;
  const summaryName = discussionSummaryStep(turn);
  if (!detail.steps.some((step) => step.name === summaryName)) return detail;
  return {
    ...detail,
    steps: detail.steps.filter((step) => step.name !== summaryName),
  };
}

function checkTargetTurnSummaryStaleness(
  detail: WorkflowRunDetail,
  turn: number,
  tail: WorkflowRunDetail | null,
): { readonly stale: boolean; readonly versionKey: string | null } {
  const entry = findOutOfTailTurnIndexEntry(tail, turn);
  if (!entry || !hasSummaryStepInIndex(entry)) {
    return { stale: false, versionKey: null };
  }
  const summaryName = discussionSummaryStep(turn);
  const fetchedSummary = detail.steps.find((step) => step.name === summaryName);
  if (!isSummaryStepStale(fetchedSummary, entry)) {
    return { stale: false, versionKey: null };
  }
  return {
    stale: true,
    versionKey: summaryVersionKey(entry.summaryStatus ?? null, entry.summaryUpdatedAt ?? null),
  };
}

/**
 * Compares cached out-of-window turns in an expanded overlay against the latest tail's `turnIndex`
 * summary metadata: deletes removed summaries synchronously and returns stale/missing summaries
 * that need a targeted single-turn refetch.
 */
export function reconcileDiscussionCachedSummaries(
  overlay: DiscussionHistoryOverlayState,
  tail: WorkflowRunDetail,
): {
  readonly overlay: DiscussionHistoryOverlayState;
  readonly staleSummaries: ReadonlyArray<DiscussionStaleSummaryRefetch>;
} {
  const tailHistory = tail.discussionHistory;
  if (!overlay.expanded || tailHistory === undefined || tailHistory.turnIndex.length === 0) {
    return { overlay, staleSummaries: [] };
  }
  const tailTurnSet = new Set(tailHistory.loadedTurns);
  const entryByTurn = new Map(tailHistory.turnIndex.map((entry) => [entry.turn, entry] as const));
  let nextSteps: Map<string, WorkflowStep> | null = null;
  const staleSummaries: DiscussionStaleSummaryRefetch[] = [];

  for (const turn of overlay.loadedTurns) {
    if (tailTurnSet.has(turn)) continue;
    const entry = entryByTurn.get(turn);
    if (!entry) continue;
    const summaryName = discussionSummaryStep(turn);
    const cachedSummary = overlay.loadedStepsByName.get(summaryName);
    if (!hasSummaryStepInIndex(entry)) {
      if (cachedSummary !== undefined) {
        if (nextSteps === null) nextSteps = new Map(overlay.loadedStepsByName);
        nextSteps.delete(summaryName);
      }
      continue;
    }
    if (isSummaryStepStale(cachedSummary, entry)) {
      const expectedStatus = entry.summaryStatus ?? null;
      const expectedUpdatedAt = entry.summaryUpdatedAt ?? null;
      staleSummaries.push({
        turn,
        expectedStatus,
        expectedUpdatedAt,
        versionKey: summaryVersionKey(expectedStatus, expectedUpdatedAt),
      });
    }
  }

  return {
    overlay: nextSteps === null ? overlay : { ...overlay, loadedStepsByName: nextSteps },
    staleSummaries,
  };
}

/**
 * Applies a targeted single-turn summary refetch result to the overlay if the summary is still
 * current against the latest observed `turnIndex` metadata.
 */
export function applyDiscussionSummaryRefetch(
  overlay: DiscussionHistoryOverlayState,
  turn: number,
  page: WorkflowRunDetail,
  latestExpected?: {
    readonly hasSummary: boolean;
    readonly summaryStatus: WorkflowStepStatus | null;
    readonly summaryUpdatedAt: string | null;
  } | null,
): DiscussionHistoryOverlayState {
  if (!overlay.expanded || !overlay.loadedTurns.includes(turn)) return overlay;
  const summaryName = discussionSummaryStep(turn);
  const fetchedSummary = page.steps.find((step) => step.name === summaryName);
  const nextSteps = new Map(overlay.loadedStepsByName);
  const latestHasSummaryStep =
    latestExpected !== undefined && latestExpected !== null
      ? latestExpected.summaryStatus !== null || latestExpected.hasSummary
      : null;

  if (latestHasSummaryStep === false) {
    if (!nextSteps.has(summaryName)) return overlay;
    nextSteps.delete(summaryName);
    return { ...overlay, loadedStepsByName: nextSteps };
  }

  if (!fetchedSummary) {
    if (latestHasSummaryStep === true) return overlay;
    if (!nextSteps.has(summaryName)) return overlay;
    nextSteps.delete(summaryName);
    return { ...overlay, loadedStepsByName: nextSteps };
  }

  const fetchedUpdatedAt = stepUpdatedAt(fetchedSummary);
  if (latestExpected !== undefined && latestExpected !== null && latestHasSummaryStep === true) {
    if (
      latestExpected.summaryUpdatedAt !== null &&
      fetchedUpdatedAt !== null &&
      fetchedUpdatedAt < latestExpected.summaryUpdatedAt
    ) {
      return overlay;
    }
    const cached = overlay.loadedStepsByName.get(summaryName);
    if (cached !== undefined) {
      const cachedMatchesLatest =
        (latestExpected.summaryStatus === null || cached.status === latestExpected.summaryStatus) &&
        (latestExpected.summaryUpdatedAt === null ||
          stepUpdatedAt(cached) === latestExpected.summaryUpdatedAt);
      const fetchedMatchesLatest =
        (latestExpected.summaryStatus === null ||
          fetchedSummary.status === latestExpected.summaryStatus) &&
        (latestExpected.summaryUpdatedAt === null ||
          fetchedUpdatedAt === latestExpected.summaryUpdatedAt);
      if (cachedMatchesLatest && !fetchedMatchesLatest) {
        return overlay;
      }
    }
  }

  nextSteps.set(summaryName, fetchedSummary);
  return { ...overlay, loadedStepsByName: nextSteps };
}

export function buildDiscussionLoadEarlierWindow(
  detail: WorkflowRunDetail,
  options: DiscussionLoadEarlierOptions = {},
): DiscussionHistoryWindow | null {
  const history = detail.discussionHistory;
  if (history === undefined) return null;
  const loadedSet = new Set(history.loadedTurns);
  const scope = options.scope?.trim() || undefined;
  const includeIndependentForMembers =
    options.includeIndependentForMembers && options.includeIndependentForMembers.length > 0
      ? [...new Set(options.includeIndependentForMembers)]
          .filter((member) => Number.isSafeInteger(member) && member >= 0)
          .sort((a, b) => a - b)
      : undefined;
  const matchesScopedContext = (entry: DiscussionHistoryMeta["turnIndex"][number]) => {
    if (scope === undefined) return true;
    if (entry.scope === scope) return true;
    if (
      scope === "public" &&
      includeIndependentForMembers !== undefined &&
      entry.visibility === "independent"
    ) {
      return (
        entry.independentReplyMembers !== undefined &&
        entry.independentReplyMembers.some((member) =>
          includeIndependentForMembers.includes(member),
        )
      );
    }
    return false;
  };
  const extraWindowFields = {
    ...(scope !== undefined ? { scope } : {}),
    ...(scope === "public" && includeIndependentForMembers !== undefined
      ? { includeIndependentForMembers }
      : {}),
  };

  if (options.loadAll === true) {
    const candidates = history.turnIndex.filter(
      (entry) => matchesScopedContext(entry) && !loadedSet.has(entry.turn),
    );
    if (candidates.length > 0) {
      return {
        throughTurn: candidates[0]!.turn,
        beforeTurn: candidates.at(-1)!.turn + 1,
        ...extraWindowFields,
      };
    }
    if (!history.hasMoreEarlier) return null;
    const fallbackBefore = history.oldestLoadedTurn ?? history.totalTurns;
    if (fallbackBefore <= 0) return null;
    return {
      throughTurn: 0,
      beforeTurn: fallbackBefore,
      ...extraWindowFields,
    };
  }

  if (options.throughTurn !== undefined) {
    const targetTurn = Math.max(0, Math.floor(options.throughTurn));
    if (loadedSet.has(targetTurn)) return null;
    const view = resolveDiscussionHistoryViewState(detail, EMPTY_DISCUSSION_HISTORY_OVERLAY, scope);
    const defaultBefore =
      view.nextBeforeTurn ??
      history.oldestLoadedTurn ??
      Math.max(targetTurn + 1, history.totalTurns);
    const beforeTurn = Math.max(options.beforeTurn ?? defaultBefore, targetTurn + 1);
    return {
      throughTurn: targetTurn,
      beforeTurn,
      ...extraWindowFields,
    };
  }

  let beforeTurn = options.beforeTurn;
  if (beforeTurn === undefined) {
    if (
      scope === "public" &&
      includeIndependentForMembers !== undefined &&
      history.turnIndex.length > 0
    ) {
      const unloaded = history.turnIndex.filter(
        (entry) => matchesScopedContext(entry) && !loadedSet.has(entry.turn),
      );
      const highestUnloaded = unloaded.at(-1)?.turn ?? null;
      beforeTurn = highestUnloaded !== null ? highestUnloaded + 1 : undefined;
    } else {
      const view = resolveDiscussionHistoryViewState(
        detail,
        EMPTY_DISCUSSION_HISTORY_OVERLAY,
        scope,
      );
      beforeTurn = view.nextBeforeTurn ?? undefined;
    }
  }
  if (beforeTurn === undefined || beforeTurn <= 0) return null;
  const limitTurns = Math.max(
    1,
    Math.floor(options.limitTurns ?? DISCUSSION_LOAD_EARLIER_PAGE_TURNS),
  );
  return {
    beforeTurn,
    limitTurns,
    ...extraWindowFields,
  };
}

function discussionHistoryKey(environmentId: EnvironmentId, runId: string): string {
  return JSON.stringify([environmentId, runId]);
}

export function createDiscussionHistoryAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  options: {
    readonly liveWorkflowSnapshot: (
      environmentId: EnvironmentId,
    ) => (get: Atom.AtomContext) => WorkflowRunsSnapshot | undefined;
    readonly tailTurns?: number | undefined;
  },
) {
  const tailTurns = options.tailTurns ?? DEFAULT_DISCUSSION_TAIL_TURNS;
  const overlayAtomFamily = Atom.family((key: string) =>
    Atom.make<DiscussionHistoryOverlayState>(EMPTY_DISCUSSION_HISTORY_OVERLAY).pipe(
      Atom.setIdleTTL(DISCUSSION_HISTORY_IDLE_TTL_MS),
      Atom.withLabel(`environment-data:server:workflows:discussion-overlay:${key}`),
    ),
  );
  const overlayFor = (target: DiscussionRunTarget) =>
    overlayAtomFamily(discussionHistoryKey(target.environmentId, target.runId));

  const latestObservedSummaryByKey = new Map<
    string,
    {
      readonly hasSummary: boolean;
      readonly summaryStatus: WorkflowStepStatus | null;
      readonly summaryUpdatedAt: string | null;
    }
  >();
  const summaryKeyFor = (environmentId: EnvironmentId, runId: string, turn: number) =>
    `${discussionHistoryKey(environmentId, runId)}:${turn}`;

  const summaryRefetchScheduler = createAtomCommandScheduler();
  const refetchCachedSummaryEffect = Effect.fn("DiscussionHistory.refetchCachedSummary")(function* (
    input: {
      readonly runId: string;
      readonly turn: number;
      readonly versionKey: string;
      readonly startGeneration: number;
    },
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) {
    const overlayAtom = overlayFor({ environmentId, runId: input.runId });
    const exit = yield* request(WS_METHODS.workflowsGet, {
      runId: input.runId,
      discussionWindow: {
        throughTurn: input.turn,
        beforeTurn: input.turn + 1,
      },
    }).pipe(Effect.exit);
    if (Exit.isFailure(exit)) return;
    const latestOverlay = registry.get(overlayAtom);
    if (latestOverlay.generation !== input.startGeneration || !latestOverlay.expanded) {
      return;
    }
    const latestExpected =
      latestObservedSummaryByKey.get(summaryKeyFor(environmentId, input.runId, input.turn)) ?? null;
    const nextOverlay = applyDiscussionSummaryRefetch(
      latestOverlay,
      input.turn,
      exit.value,
      latestExpected,
    );
    if (nextOverlay !== latestOverlay) {
      registry.set(overlayAtom, nextOverlay);
    }
  });

  const refetchCachedSummary = createEnvironmentCommand(runtime, {
    label: "environment-data:server:workflows:discussion-summary-refetch",
    scheduler: summaryRefetchScheduler,
    concurrency: {
      mode: "singleFlight",
      key: ({
        environmentId,
        input,
      }: {
        readonly environmentId: EnvironmentId;
        readonly input: {
          readonly runId: string;
          readonly turn: number;
          readonly versionKey: string;
          readonly startGeneration: number;
        };
      }) => `${summaryKeyFor(environmentId, input.runId, input.turn)}:${input.versionKey}`,
    },
    execute: (
      input: {
        readonly runId: string;
        readonly turn: number;
        readonly versionKey: string;
        readonly startGeneration: number;
      },
      registry,
      environmentId,
    ) => refetchCachedSummaryEffect(input, registry, environmentId),
  });

  const scheduleStaleSummaryRefetches = Effect.fn(
    "DiscussionHistory.scheduleStaleSummaryRefetches",
  )(function* (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    runId: string,
    staleSummaries: ReadonlyArray<DiscussionStaleSummaryRefetch>,
    startGeneration: number,
  ) {
    for (const stale of staleSummaries) {
      yield* Effect.forkDetach(
        refetchCachedSummary
          .run(registry, {
            environmentId,
            input: {
              runId,
              turn: stale.turn,
              versionKey: stale.versionKey,
              startGeneration,
            },
          })
          .pipe(Effect.ignore),
      );
    }
  });

  const tailQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:workflows:discussion-tail",
    tag: WS_METHODS.workflowsGet,
    refreshTrigger: ({ environmentId, input }) => {
      const snapshot = options.liveWorkflowSnapshot(environmentId);
      return Atom.make((get) => workflowRunRefreshKey(snapshot(get), input.runId));
    },
    onAnswer: Effect.fn("DiscussionHistory.onTailAnswer")(function* (target, value, registry) {
      if (value.discussionHistory === undefined) return;
      for (const entry of value.discussionHistory.turnIndex) {
        latestObservedSummaryByKey.set(
          summaryKeyFor(target.environmentId, target.input.runId, entry.turn),
          {
            hasSummary: entry.hasSummary,
            summaryStatus: entry.summaryStatus ?? null,
            summaryUpdatedAt: entry.summaryUpdatedAt ?? null,
          },
        );
      }
      const overlayAtom = overlayFor({
        environmentId: target.environmentId,
        runId: target.input.runId,
      });
      const current = registry.get(overlayAtom);
      if (!current.expanded) return;
      const absorbed = absorbDiscussionTailIntoOverlay(current, value);
      const { overlay: reconciled, staleSummaries } = reconcileDiscussionCachedSummaries(
        absorbed,
        value,
      );
      if (reconciled !== current) {
        registry.set(overlayAtom, reconciled);
      }
      yield* scheduleStaleSummaryRefetches(
        registry,
        target.environmentId,
        target.input.runId,
        staleSummaries,
        reconciled.generation,
      );
    }),
  });

  const memberMemoryQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:workflows:discussion-member-memory",
    tag: WS_METHODS.workflowsGet,
    staleTimeMs: 5_000,
    idleTtlMs: 30_000,
  });

  const discussionMemberMemory = (target: DiscussionMemberMemoryTarget) =>
    memberMemoryQuery({
      environmentId: target.environmentId,
      input: {
        runId: target.runId,
        discussionWindow: {
          tailTurns: 1,
          memberMemoryThroughTurn: Math.max(0, Math.floor(target.throughTurn)),
        },
      },
    });

  const tailAtomFor = (target: DiscussionRunTarget) =>
    tailQuery({
      environmentId: target.environmentId,
      input: {
        runId: target.runId,
        discussionWindow: { tailTurns },
      },
    });

  const detailAtomFamily = Atom.family((key: string) => {
    const [environmentId, runId] = JSON.parse(key) as [EnvironmentId, string];
    const target: DiscussionRunTarget = { environmentId, runId };
    const tail = tailAtomFor(target);
    const overlayAtom = overlayFor(target);
    return Atom.transform(
      tail,
      (get) => {
        const tailResult = get(tail);
        const overlay = get(overlayAtom);
        return AsyncResult.map(tailResult, (detail) =>
          mergeDiscussionTailWithOverlay(detail, overlay),
        );
      },
      { initialValueTarget: tail },
    ).pipe(Atom.withLabel(`environment-data:server:workflows:discussion-run:${key}`));
  });

  const scheduler = createAtomCommandScheduler();
  const loadEarlierEffect = Effect.fn("DiscussionHistory.loadEarlier")(function* (
    input: DiscussionLoadEarlierInput,
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) {
    const target: DiscussionRunTarget = { environmentId, runId: input.runId };
    const tailAtom = tailAtomFor(target);
    const overlayAtom = overlayFor(target);
    const tailResult = registry.get(tailAtom);
    const tail = AsyncResult.getOrElse(tailResult, () => null);
    if (tail === null || tail.discussionHistory === undefined) {
      return tail;
    }
    const initialOverlay = registry.get(overlayAtom);
    const effectiveOptions =
      input.options?.retry === true
        ? (initialOverlay.lastFailedOptions ?? input.options)
        : (input.options ?? {});
    const merged = mergeDiscussionTailWithOverlay(tail, initialOverlay);
    const discussionWindow = buildDiscussionLoadEarlierWindow(merged, effectiveOptions);
    if (discussionWindow === null) {
      if (initialOverlay.earlierError !== null || initialOverlay.loadingEarlier) {
        registry.set(overlayAtom, {
          ...initialOverlay,
          loadingEarlier: false,
          earlierError: null,
          lastFailedOptions: null,
        });
      }
      return merged;
    }

    const startGeneration = initialOverlay.generation;
    registry.set(overlayAtom, {
      ...initialOverlay,
      loadingEarlier: true,
      earlierError: null,
    });

    const exit = yield* request(WS_METHODS.workflowsGet, {
      runId: input.runId,
      discussionWindow,
    }).pipe(Effect.exit);

    const latestOverlay = registry.get(overlayAtom);
    if (latestOverlay.generation !== startGeneration) {
      return null;
    }
    if (Exit.isFailure(exit)) {
      if (Cause.hasInterruptsOnly(exit.cause)) {
        registry.set(overlayAtom, { ...latestOverlay, loadingEarlier: false });
      } else {
        registry.set(overlayAtom, {
          ...latestOverlay,
          loadingEarlier: false,
          earlierError: Cause.squash(exit.cause),
          lastFailedOptions: effectiveOptions,
        });
      }
      return yield* Effect.failCause(exit.cause);
    }

    const latestTail = AsyncResult.getOrElse(registry.get(tailAtom), () => tail);
    const seededOverlay =
      !latestOverlay.expanded && latestTail !== tail && tail.discussionHistory !== undefined
        ? absorbDiscussionTailIntoOverlay(
            absorbDiscussionTailIntoOverlay({ ...latestOverlay, expanded: true }, tail),
            latestTail,
          )
        : latestOverlay;
    const mergedOverlay = mergeDiscussionEarlierPage(seededOverlay, exit.value, latestTail);
    const { overlay: reconciledOverlay, staleSummaries } = reconcileDiscussionCachedSummaries(
      mergedOverlay,
      latestTail,
    );
    registry.set(overlayAtom, reconciledOverlay);
    yield* scheduleStaleSummaryRefetches(
      registry,
      environmentId,
      input.runId,
      staleSummaries,
      reconciledOverlay.generation,
    );
    return mergeDiscussionTailWithOverlay(latestTail, reconciledOverlay);
  });

  const loadEarlier = createEnvironmentCommand(runtime, {
    label: "environment-data:server:workflows:discussion-load-earlier",
    scheduler,
    concurrency: {
      mode: "serial",
      key: ({
        environmentId,
        input,
      }: {
        readonly environmentId: EnvironmentId;
        readonly input: DiscussionLoadEarlierInput;
      }) => discussionHistoryKey(environmentId, input.runId),
    },
    execute: (input: DiscussionLoadEarlierInput, registry, environmentId) =>
      loadEarlierEffect(input, registry, environmentId),
  });

  const ensureTurnScheduler = createAtomCommandScheduler();
  const ensureTurnLoadedEffect = Effect.fn("DiscussionHistory.ensureTurnLoaded")(function* (
    input: DiscussionEnsureTurnLoadedInput,
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) {
    const target: DiscussionRunTarget = { environmentId, runId: input.runId };
    const tailAtom = tailAtomFor(target);
    const overlayAtom = overlayFor(target);
    const initialTail = AsyncResult.getOrElse(registry.get(tailAtom), () => null);
    const initialOverlay = registry.get(overlayAtom);
    const merged =
      initialTail === null ? null : mergeDiscussionTailWithOverlay(initialTail, initialOverlay);
    const targetTurn = Math.max(0, Math.floor(input.turn));
    if (
      !input.forceReload &&
      merged !== null &&
      (merged.discussionHistory === undefined ||
        merged.discussionHistory.loadedTurns.includes(targetTurn))
    ) {
      const cleaned = stripDeletedTargetSummary(merged, targetTurn, initialTail);
      if (!checkTargetTurnSummaryStaleness(cleaned, targetTurn, initialTail).stale) {
        return cleaned;
      }
    }

    const startGeneration = initialOverlay.generation;
    const fetchTargetPage = () =>
      request(WS_METHODS.workflowsGet, {
        runId: input.runId,
        discussionWindow: {
          throughTurn: targetTurn,
          beforeTurn: targetTurn + 1,
        },
      });

    let page = yield* fetchTargetPage();
    let latestTail = AsyncResult.getOrElse(registry.get(tailAtom), () => initialTail);
    const triedVersionKeys = new Set<string>();
    let retries = 0;

    while (latestTail !== null && latestTail.discussionHistory !== undefined) {
      page = stripDeletedTargetSummary(page, targetTurn, latestTail);
      const { stale, versionKey } = checkTargetTurnSummaryStaleness(page, targetTurn, latestTail);
      if (!stale) break;
      if (
        retries >= MAX_ENSURE_TURN_SUMMARY_RETRIES ||
        (versionKey !== null && triedVersionKeys.has(versionKey))
      ) {
        return yield* new DiscussionTurnSummaryStaleError({
          runId: input.runId,
          turn: targetTurn,
        });
      }
      if (versionKey !== null) {
        triedVersionKeys.add(versionKey);
      }
      retries += 1;
      page = yield* fetchTargetPage().pipe(
        Effect.mapError((error) => {
          const detail =
            error instanceof Error && error.message.length > 0
              ? error.message
              : typeof error === "object" &&
                  error !== null &&
                  "message" in error &&
                  typeof error.message === "string" &&
                  error.message.length > 0
                ? error.message
                : undefined;
          return new DiscussionTurnSummaryStaleError({
            runId: input.runId,
            turn: targetTurn,
            ...(detail !== undefined ? { detail } : {}),
            cause: error,
          });
        }),
      );
      latestTail = AsyncResult.getOrElse(registry.get(tailAtom), () => latestTail);
    }

    const latestOverlay = registry.get(overlayAtom);
    if (latestTail === null || latestTail.discussionHistory === undefined) {
      return page;
    }
    const shouldPersistInOverlay =
      latestOverlay.generation === startGeneration &&
      (input.mergeIntoOverlay === true ||
        (latestOverlay.expanded && latestOverlay.loadedTurns.includes(targetTurn)));
    if (shouldPersistInOverlay) {
      const mergedOverlay = mergeDiscussionEarlierPage(latestOverlay, page, latestTail);
      const { overlay: reconciledOverlay, staleSummaries } = reconcileDiscussionCachedSummaries(
        mergedOverlay,
        latestTail,
      );
      registry.set(overlayAtom, reconciledOverlay);
      yield* scheduleStaleSummaryRefetches(
        registry,
        environmentId,
        input.runId,
        staleSummaries.filter((item) => item.turn !== targetTurn),
        reconciledOverlay.generation,
      );
      return stripDeletedTargetSummary(
        mergeDiscussionTailWithOverlay(latestTail, reconciledOverlay),
        targetTurn,
        latestTail,
      );
    }
    const ephemeralOverlay = mergeDiscussionEarlierPage(latestOverlay, page, latestTail);
    const { overlay: reconciledEphemeral } = reconcileDiscussionCachedSummaries(
      ephemeralOverlay,
      latestTail,
    );
    return stripDeletedTargetSummary(
      mergeDiscussionTailWithOverlay(latestTail, reconciledEphemeral),
      targetTurn,
      latestTail,
    );
  });

  const ensureTurnLoaded = createEnvironmentCommand(runtime, {
    label: "environment-data:server:workflows:discussion-ensure-turn-loaded",
    scheduler: ensureTurnScheduler,
    concurrency: {
      mode: "singleFlight",
      key: ({
        environmentId,
        input,
      }: {
        readonly environmentId: EnvironmentId;
        readonly input: DiscussionEnsureTurnLoadedInput;
      }) => `${discussionHistoryKey(environmentId, input.runId)}:${input.turn}`,
    },
    execute: (input: DiscussionEnsureTurnLoadedInput, registry, environmentId) =>
      ensureTurnLoadedEffect(input, registry, environmentId),
  });

  const collapseEarlier = (registry: AtomRegistry.AtomRegistry, target: DiscussionRunTarget) => {
    const overlayAtom = overlayFor(target);
    const current = registry.get(overlayAtom);
    registry.set(overlayAtom, collapseDiscussionHistoryOverlay(current));
  };

  const refresh = (registry: AtomRegistry.AtomRegistry, target: DiscussionRunTarget) => {
    registry.refresh(tailAtomFor(target));
  };

  return {
    discussionRun: (target: DiscussionRunTarget) =>
      detailAtomFamily(discussionHistoryKey(target.environmentId, target.runId)),
    discussionHistoryOverlay: overlayFor,
    discussionMemberMemory,
    loadEarlierDiscussionHistory: loadEarlier,
    ensureDiscussionTurnLoaded: ensureTurnLoaded,
    collapseEarlierDiscussionHistory: collapseEarlier,
    refreshDiscussionRun: refresh,
  };
}
