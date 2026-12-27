import {
  liveThoughtLine,
  workEntriesViewedImages,
  workEntryDisplayIndicatesToolFailure,
  workEntryHiddenByToolCallVisibility,
  type ViewedImage,
} from "@t3tools/client-runtime/work-log/presentation";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";

import {
  workEntryIndicatesToolSuccess,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import { discussionTurnItems } from "./discussion.logic";
import { workEntryIsVisibleInGroup, type MessagesTimelineRow } from "./MessagesTimeline.logic";

/**
 * Expands a step's `turnId` across server-restart continuation runs linked via
 * `restartContinuationOfRunId` so activity and replies stay attached after a restart.
 */
export function expandRestartContinuationRunIds(
  seedTurnId: string,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId">> | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>([seedTurnId]);
  if (!runs || runs.length === 0) return ids;
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of runs) {
      const parent = run.restartContinuationOfRunId;
      if (!parent) continue;
      if (ids.has(parent) && !ids.has(run.id)) {
        ids.add(run.id);
        grew = true;
      } else if (ids.has(run.id) && !ids.has(parent)) {
        ids.add(parent);
        grew = true;
      }
    }
  }
  return ids;
}

export function discussionContinuationTurnItems<
  T extends {
    readonly item: {
      readonly threadId: string;
      readonly runId: string | null;
      readonly type: string;
    };
  },
>(rows: readonly T[], threadId: string, turnIds: ReadonlySet<string>): T[] {
  if (turnIds.size === 0) return [];
  if (turnIds.size === 1) {
    const [onlyTurnId] = turnIds;
    return discussionTurnItems(rows, threadId, onlyTurnId!);
  }
  return rows.filter(
    ({ item }) =>
      item.threadId === threadId &&
      item.runId !== null &&
      turnIds.has(item.runId) &&
      item.type !== "user_message",
  );
}

function isStandaloneLiveWorkEntry(entry: WorkLogEntry): boolean {
  if (
    (entry.itemType === "error" && entry.toolLifecycleStatus === "failed") ||
    entry.tone === "error" ||
    entry.sourceActivityKind === "runtime.error"
  ) {
    return true;
  }
  const notice = entry.structuredPayload;
  return (
    notice?.type === "system_notice" &&
    notice.mcpSignIn?.requested === true &&
    notice.providerThreadId !== null
  );
}

export type DiscussionTurnProposedPlanRow = Extract<MessagesTimelineRow, { kind: "proposed-plan" }>;
export type DiscussionTurnEventRow = Extract<MessagesTimelineRow, { kind: "event" }>;

export type DiscussionTurnSettledRow =
  | {
      readonly kind: "work-batch";
      readonly id: string;
      readonly entries: WorkLogEntry[];
    }
  | {
      readonly kind: "proposed-plan";
      readonly row: DiscussionTurnProposedPlanRow;
    }
  | {
      readonly kind: "event";
      readonly row: DiscussionTurnEventRow;
    };

export type DiscussionTurnLiveRow =
  | DiscussionTurnSettledRow
  | {
      readonly kind: "live-work-group";
      readonly id: string;
      readonly entries: WorkLogEntry[];
      readonly isTrigger: boolean;
    };

type ChronologicalActivityItem =
  | {
      readonly kind: "work";
      readonly entry: WorkLogEntry;
      readonly standalone: boolean;
      readonly runId: RunId | null;
    }
  | {
      readonly kind: "proposed-plan";
      readonly row: DiscussionTurnProposedPlanRow;
      readonly runId: RunId | null;
    }
  | {
      readonly kind: "event";
      readonly row: DiscussionTurnEventRow;
      readonly runId: RunId | null;
    };

function pushEventRow(
  target: Array<DiscussionTurnSettledRow | DiscussionTurnLiveRow>,
  row: DiscussionTurnEventRow,
): void {
  const previous = target.at(-1);
  if (
    row.projectedItem.item.type === "subagent" &&
    previous?.kind === "event" &&
    previous.row.projectedItem.item.type === "subagent" &&
    previous.row.projectedItem.item.runId === row.projectedItem.item.runId &&
    previous.row.projectedItem.item.providerTurnId === row.projectedItem.item.providerTurnId
  ) {
    target[target.length - 1] = {
      kind: "event",
      row: {
        ...previous.row,
        subagents: [...(previous.row.subagents ?? [previous.row.projectedItem]), row.projectedItem],
      },
    };
    return;
  }
  target.push({ kind: "event", row });
}

function pushWorkBatchEntry(
  target: Array<DiscussionTurnSettledRow | DiscussionTurnLiveRow>,
  entry: WorkLogEntry,
): void {
  const previous = target.at(-1);
  if (previous?.kind === "work-batch") {
    previous.entries.push(entry);
    return;
  }
  target.push({ kind: "work-batch", id: entry.id, entries: [entry] });
}

function pushLiveWorkGroupEntry(target: DiscussionTurnLiveRow[], entry: WorkLogEntry): void {
  const previous = target.at(-1);
  if (previous?.kind === "live-work-group") {
    previous.entries.push(entry);
    return;
  }
  target.push({
    kind: "live-work-group",
    id: `live-work-group:${entry.id}`,
    entries: [entry],
    isTrigger: false,
  });
}

export interface DiscussionTurnActivityState {
  readonly hasActivity: boolean;
  readonly settledRows: ReadonlyArray<DiscussionTurnSettledRow>;
  readonly liveRows: ReadonlyArray<DiscussionTurnLiveRow>;
  readonly allVisibleEntries: WorkLogEntry[];
  readonly standaloneLiveEntries: WorkLogEntry[];
  readonly liveGroupEntries: WorkLogEntry[];
  readonly collapsedLiveEntries: WorkLogEntry[];
  readonly liveEntry: WorkLogEntry | null;
  readonly liveThought: WorkLogEntry | undefined;
  readonly liveActive: boolean;
  readonly liveZenPreview: string | null;
  readonly allViewedImages: ReadonlyArray<ViewedImage>;
  readonly collapsedViewedImages: ReadonlyArray<ViewedImage>;
  readonly latestMatchedRunId: RunId;
}

export function deriveDiscussionTurnActivity(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly running: boolean;
  readonly visibility: ToolCallVisibility;
  readonly awaitingUser: boolean;
  readonly hasStreamingReply: boolean;
  readonly pendingApprovalIds: ReadonlySet<string>;
  readonly pendingUserInputIds: ReadonlySet<string>;
  readonly fallbackRunId: RunId;
}): DiscussionTurnActivityState {
  const chronologicalItems: ChronologicalActivityItem[] = [];
  const allVisibleEntries: WorkLogEntry[] = [];
  const standaloneLiveEntries: WorkLogEntry[] = [];
  const liveGroupEntries: WorkLogEntry[] = [];

  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const timelineEntry = input.timelineEntries[index];
    if (!timelineEntry) continue;
    if (timelineEntry.kind === "proposed-plan") {
      chronologicalItems.push({
        kind: "proposed-plan",
        row: {
          kind: "proposed-plan",
          id: timelineEntry.id,
          historyEndOrdinal: timelineEntry.historyOrdinal,
          createdAt: timelineEntry.createdAt,
          proposedPlan: timelineEntry.proposedPlan,
        },
        runId: timelineEntry.proposedPlan.runId,
      });
      continue;
    }
    if (timelineEntry.kind === "event") {
      if (timelineEntry.projectedItem.item.type === "run_interrupt_request") continue;
      chronologicalItems.push({
        kind: "event",
        row: {
          kind: "event",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          projectedItem: timelineEntry.projectedItem,
        },
        runId: timelineEntry.projectedItem.item.runId,
      });
      continue;
    }
    if (timelineEntry.kind !== "work") continue;
    const rawEntry = timelineEntry.entry;
    const item = rawEntry.projectedItem?.item;
    if (item?.type === "approval_request" && input.pendingApprovalIds.has(item.requestId)) {
      continue;
    }
    if (item?.type === "user_input_request" && input.pendingUserInputIds.has(item.requestId)) {
      continue;
    }
    const entry =
      rawEntry.itemType === "reasoning" &&
      rawEntry.toolLifecycleStatus === "inProgress" &&
      (!input.running || index < input.timelineEntries.length - 1)
        ? { ...rawEntry, toolLifecycleStatus: "completed" as const }
        : rawEntry;
    if (!workEntryIsVisibleInGroup(entry, true)) continue;
    const standalone = isStandaloneLiveWorkEntry(entry);
    allVisibleEntries.push(entry);
    if (standalone) {
      standaloneLiveEntries.push(entry);
    } else {
      liveGroupEntries.push(entry);
    }
    chronologicalItems.push({
      kind: "work",
      entry,
      standalone,
      runId: entry.runId ?? null,
    });
  }

  const settledRows: DiscussionTurnSettledRow[] = [];
  const liveRows: DiscussionTurnLiveRow[] = [];

  for (const item of chronologicalItems) {
    if (item.kind === "proposed-plan") {
      settledRows.push({ kind: "proposed-plan", row: item.row });
      liveRows.push({ kind: "proposed-plan", row: item.row });
    } else if (item.kind === "event") {
      pushEventRow(settledRows, item.row);
      pushEventRow(liveRows, item.row);
    } else {
      pushWorkBatchEntry(settledRows, item.entry);
      if (item.standalone) {
        pushWorkBatchEntry(liveRows, item.entry);
      } else {
        pushLiveWorkGroupEntry(liveRows, item.entry);
      }
    }
  }

  for (let index = liveRows.length - 1; index >= 0; index -= 1) {
    const row = liveRows[index];
    if (row?.kind === "live-work-group") {
      liveRows[index] = { ...row, isTrigger: true };
      break;
    }
  }

  const collapsedLiveEntries =
    input.visibility === "zen"
      ? []
      : input.visibility === "showAll"
        ? liveGroupEntries
        : liveGroupEntries.filter(
            (entry) => !workEntryHiddenByToolCallVisibility(entry, input.visibility),
          );

  const latestRunning = collapsedLiveEntries.findLast(
    (entry) => entry.toolLifecycleStatus === "inProgress",
  );
  const latestVisible = collapsedLiveEntries.at(-1);
  const liveEntry = latestRunning ?? latestVisible ?? null;
  const liveThought = collapsedLiveEntries.findLast(
    (entry) => entry.itemType === "reasoning" && (entry.detail?.trim() ?? "") !== "",
  );
  const liveActive =
    liveEntry !== null &&
    input.running &&
    !input.awaitingUser &&
    (latestRunning !== undefined ||
      (!input.hasStreamingReply &&
        workEntryIndicatesToolSuccess(liveEntry) &&
        !workEntryDisplayIndicatesToolFailure(liveEntry)));

  let liveZenPreview: string | null = null;
  if (input.running && input.visibility === "zen") {
    for (let index = liveGroupEntries.length - 1; index >= 0; index -= 1) {
      const entry = liveGroupEntries[index];
      if (entry?.itemType !== "reasoning") continue;
      const line = liveThoughtLine(entry.detail ?? "");
      if (line !== "") {
        liveZenPreview = line;
        break;
      }
    }
  }

  const latestMatchedRunId =
    chronologicalItems.findLast((item) => item.runId !== null)?.runId ?? input.fallbackRunId;

  return {
    hasActivity: settledRows.length > 0,
    settledRows,
    liveRows,
    allVisibleEntries,
    standaloneLiveEntries,
    liveGroupEntries,
    collapsedLiveEntries,
    liveEntry,
    liveThought,
    liveActive,
    liveZenPreview,
    allViewedImages: workEntriesViewedImages(allVisibleEntries),
    collapsedViewedImages:
      input.visibility === "zen" ? [] : workEntriesViewedImages(collapsedLiveEntries),
    latestMatchedRunId,
  };
}
