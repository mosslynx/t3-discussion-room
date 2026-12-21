import {
  DISCUSSION_NEW_PARAM,
  MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
  discussionRunProjectId,
  effectiveDiscussionReviewTurns,
  discussionTurnSummary,
  isDiscussionPublicTurn,
  selectDiscussionSearchParam,
  type DiscussionImplementationMode,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import {
  DISCUSSION_WORKFLOW,
  ProjectId,
  resolveDiscussionImplementationThreads,
  resolveDiscussionReviewSnapshot,
  type DiscussionImplementationInheritedFrom,
  type DiscussionInput,
  type DiscussionReviewSnapshot,
  type DiscussionRoundSummary,
  type ThreadId,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts";
import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";

export * from "@t3tools/client-runtime/discussion";

export const DISCUSSION_COMPARE_MAX_WIDTH = 1152;
const SUMMARY_BRIEF_TRUNCATION_SUFFIX = "\n...[truncated]";

export function truncateDiscussionSummaryForBrief(summaryMarkdown: string): string {
  const trimmed = summaryMarkdown.trim();
  if (trimmed.length <= MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS) return trimmed;
  let end = MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS - SUMMARY_BRIEF_TRUNCATION_SUFFIX.length;
  const prevCode = trimmed.charCodeAt(end - 1);
  if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) {
    end -= 1;
  }
  return `${trimmed.slice(0, end).trimEnd()}${SUMMARY_BRIEF_TRUNCATION_SUFFIX}`;
}

export function formatDiscussionImplementationInitialBrief(input: {
  readonly mode: DiscussionImplementationMode;
  readonly defaultNewInstruction: string;
  readonly defaultContinueInstruction: string;
  readonly summaryMarkdown?: string | null | undefined;
  readonly includeSummaryInContinue?: boolean | undefined;
}): { readonly brief: string; readonly includesSummary: boolean } {
  const summary = input.summaryMarkdown
    ? truncateDiscussionSummaryForBrief(input.summaryMarkdown)
    : "";
  if (input.mode === "continue") {
    if (input.includeSummaryInContinue && summary) {
      return {
        brief: `${input.defaultContinueInstruction}\n\n${summary}`,
        includesSummary: true,
      };
    }
    return {
      brief: input.defaultContinueInstruction,
      includesSummary: false,
    };
  }
  if (!summary) {
    return {
      brief: input.defaultNewInstruction,
      includesSummary: false,
    };
  }
  return {
    brief: `${input.defaultNewInstruction}\n\n${summary}`,
    includesSummary: true,
  };
}

export function collectLatestReviewedTurnByThreadId(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>,
): ReadonlyMap<ThreadId, number> {
  const latestByThreadId = new Map<ThreadId, number>();
  const effective = effectiveDiscussionReviewTurns(steps);
  for (const step of steps) {
    const match = /^review-(\d+)$/.exec(step.name);
    if (!match || step.status !== "completed") continue;
    const turn = Number(match[1]);
    if (!Number.isSafeInteger(turn)) continue;
    const snapshot = resolveDiscussionReviewSnapshot([step], turn);
    if (snapshot === null || snapshot.reviewed === false || !effective.has(turn)) continue;
    const prev = latestByThreadId.get(snapshot.threadId);
    if (prev === undefined || turn > prev) {
      latestByThreadId.set(snapshot.threadId, turn);
    }
  }
  return latestByThreadId;
}

export interface DiscussionReviewSnapshotPresentation {
  readonly branch: string | null;
  readonly shortSha: string | null;
  readonly dirty: boolean;
  readonly totalMembers: number;
  readonly syncedCount: number;
  readonly allUnsynced: boolean;
  readonly affectedMembers: ReadonlyArray<string>;
  readonly dirtyMembers: ReadonlyArray<string>;
  readonly failedMembers: ReadonlyArray<string>;
  readonly nonGitMembers: ReadonlyArray<string>;
  readonly hasWarnings: boolean;
}

export function describeDiscussionReviewSnapshot(
  snapshot: DiscussionReviewSnapshot,
  members: ReadonlyArray<Pick<DiscussionInput["participants"][number], "name">>,
): DiscussionReviewSnapshotPresentation {
  const shortSha = snapshot.targetOid ? snapshot.targetOid.slice(0, 7) : null;
  let totalMembers = 0;
  let syncedCount = 0;
  const affectedMembers: string[] = [];
  const dirtyMembers: string[] = [];
  const failedMembers: string[] = [];
  const nonGitMembers: string[] = [];

  for (const [key, status] of Object.entries(snapshot.memberSync)) {
    totalMembers += 1;
    if (status === "synced") {
      syncedCount += 1;
      continue;
    }
    const index = Number(key);
    const label =
      Number.isInteger(index) && index >= 0 && members[index]?.name ? members[index]!.name : key;
    affectedMembers.push(label);
    if (status === "skipped_dirty") dirtyMembers.push(label);
    else if (status === "failed") failedMembers.push(label);
    else if (status === "non_git") nonGitMembers.push(label);
  }

  return {
    branch: snapshot.branch?.trim() || null,
    shortSha,
    dirty: snapshot.dirty,
    totalMembers,
    syncedCount,
    allUnsynced: totalMembers > 0 && syncedCount === 0,
    affectedMembers,
    dirtyMembers,
    failedMembers,
    nonGitMembers,
    hasWarnings: affectedMembers.length > 0,
  };
}

export interface ChatThreadDiscussionSearch {
  readonly discussion?: string | undefined;
  readonly discussionRoom?: string | undefined;
}

export function validateChatThreadDiscussionSearch(
  raw: Record<string, unknown>,
): ChatThreadDiscussionSearch {
  const discussion = typeof raw.discussion === "string" ? raw.discussion.trim() : "";
  if (discussion.length > 0) {
    return { discussion };
  }
  const discussionRoom = typeof raw.discussionRoom === "string" ? raw.discussionRoom.trim() : "";
  if (discussionRoom.length > 0 && discussionRoom !== DISCUSSION_NEW_PARAM) {
    return { discussionRoom };
  }
  return {};
}

export function selectDiscussionRoomSearchParam(location: {
  readonly search: Record<string, unknown>;
}): string | null {
  if (selectDiscussionSearchParam(location) !== null) return null;
  const raw = location.search.discussionRoom;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed !== DISCUSSION_NEW_PARAM ? trimmed : null;
}

export function collectDiscussionPublicTurns(
  timeline: DiscussionTimeline,
  participantCount?: number,
): ReadonlyArray<{ readonly turn: number; readonly question: string }> {
  return timeline
    .filter((item) =>
      isDiscussionPublicTurn(
        item.message,
        participantCount ?? item.message.members?.length ?? item.message.models.length,
      ),
    )
    .map((item) => ({ turn: item.turn, question: item.message.question }));
}

export function selectDiscussionImplementationTargetTurn(
  timeline: DiscussionTimeline,
  steps: ReadonlyArray<WorkflowStep>,
  participantCount?: number,
): { readonly turn: number; readonly summary: DiscussionRoundSummary | null } | null {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index]!;
    if (
      !isDiscussionPublicTurn(
        item.message,
        participantCount ?? item.message.members?.length ?? item.message.models.length,
      )
    ) {
      continue;
    }
    const summaryInfo = discussionTurnSummary(steps, item.turn);
    return {
      turn: item.turn,
      summary: summaryInfo.status === "completed" ? summaryInfo.summary : null,
    };
  }
  return null;
}

export function resolveDiscussionCompareLayout(input: {
  readonly containerWidth: number;
  readonly lanePadding: number;
  readonly chatLeft: number;
  readonly chatWidth: number;
  readonly chatInsetStart: number;
  readonly inlineDetailsCardX: number | null;
  readonly maxCompareWidth?: number;
}): { readonly marginInlineStart: number; readonly maxWidth: number } | null {
  if (input.containerWidth <= 0) return null;
  const maxCompareWidth = input.maxCompareWidth ?? DISCUSSION_COMPARE_MAX_WIDTH;
  const laneStart = input.lanePadding + input.chatInsetStart;
  const laneEnd =
    input.inlineDetailsCardX !== null
      ? input.inlineDetailsCardX - DETAILS_CARD_CLEARANCE
      : input.containerWidth - input.lanePadding;
  const availableWidth = Math.max(0, laneEnd - laneStart);
  if (availableWidth <= 0) return null;
  const width = Math.min(maxCompareWidth, availableWidth);
  const idealLeft = input.chatLeft + (input.chatWidth - width) / 2;
  const left = Math.max(laneStart, Math.min(idealLeft, laneEnd - width));
  return {
    marginInlineStart: Math.max(0, Math.round(left - laneStart)),
    maxWidth: Math.round(width),
  };
}

export interface DiscussionForkTransferSnapshot {
  readonly type: string;
  readonly targetThreadId: ThreadId;
  readonly status: string;
  readonly resolution: { readonly strategy: string } | null;
}

/**
 * Resolves the effective implementation inheritance badge mode, preferring a live resolved fork
 * context transfer over the initially recorded link mode when an async fallback switched to
 * portable context.
 */
export function resolveDiscussionImplementationInheritanceMode(input: {
  readonly inheritedFrom: DiscussionImplementationInheritedFrom | undefined;
  readonly threadId: ThreadId;
  readonly contextTransfers?: ReadonlyArray<DiscussionForkTransferSnapshot> | null | undefined;
}): DiscussionImplementationInheritedFrom["mode"] | null {
  const recordedMode = input.inheritedFrom?.mode ?? null;
  if (recordedMode === null) return null;
  const forkTransfer = input.contextTransfers?.find(
    (transfer) => transfer.type === "fork" && transfer.targetThreadId === input.threadId,
  );
  if (forkTransfer !== undefined) {
    if (
      forkTransfer.resolution?.strategy === "portable_context" ||
      forkTransfer.status === "resolved_portable"
    ) {
      return "portable_context";
    }
    if (
      forkTransfer.resolution?.strategy === "native_fork" ||
      forkTransfer.status === "resolved_native"
    ) {
      return "native_fork";
    }
  }
  return recordedMode;
}

export function resolveDiscussionImplementationInheritedFrom(input: {
  readonly inheritedFrom: DiscussionImplementationInheritedFrom | undefined;
  readonly threadId: ThreadId;
  readonly contextTransfers?: ReadonlyArray<DiscussionForkTransferSnapshot> | null | undefined;
}): DiscussionImplementationInheritedFrom | undefined {
  if (input.inheritedFrom === undefined) return undefined;
  const mode = resolveDiscussionImplementationInheritanceMode(input);
  if (mode === null) return input.inheritedFrom;
  return mode === input.inheritedFrom.mode
    ? input.inheritedFrom
    : { member: input.inheritedFrom.member, mode };
}

export function isDiscussionRoomDetailValidForThread(input: {
  readonly detail: WorkflowRunDetail | null;
  readonly projectId: ProjectId;
  readonly activeThreadId: ThreadId;
}): { readonly validDiscussion: boolean; readonly linkedThread: boolean } {
  const { detail, projectId, activeThreadId } = input;
  if (detail === null) {
    return { validDiscussion: false, linkedThread: false };
  }
  const detailProjectId =
    discussionRunProjectId(detail.run) ??
    (detail.discussion?.project &&
    !detail.discussion.project.includes("/") &&
    !detail.discussion.project.includes("\\")
      ? ProjectId.make(detail.discussion.project)
      : null);
  const validDiscussion =
    detail.run.workflow === DISCUSSION_WORKFLOW &&
    detail.discussion !== undefined &&
    (detailProjectId === null || detailProjectId === projectId);
  if (!validDiscussion) {
    return { validDiscussion: false, linkedThread: false };
  }
  const linkedThread = resolveDiscussionImplementationThreads(detail.steps).some(
    (link) => link.threadId === activeThreadId,
  );
  return { validDiscussion: true, linkedThread };
}

export function resolveNextDiscussionButtonRunId(input: {
  readonly activeDiscussionRoomRunId: string | null;
  readonly activeDiscussionRoomValid: boolean;
  readonly memorizedDiscussionRunId: string | null;
  readonly threadWorkflowDiscussionRunId: string | null;
  readonly liveRunIds?: ReadonlySet<string> | null | undefined;
}): string | null {
  const isAlive = (runId: string | null): runId is string =>
    runId !== null && (input.liveRunIds == null || input.liveRunIds.has(runId));
  if (input.activeDiscussionRoomValid && isAlive(input.activeDiscussionRoomRunId)) {
    return input.activeDiscussionRoomRunId;
  }
  if (isAlive(input.memorizedDiscussionRunId)) {
    return input.memorizedDiscussionRunId;
  }
  if (isAlive(input.threadWorkflowDiscussionRunId)) {
    return input.threadWorkflowDiscussionRunId;
  }
  return null;
}

/**
 * Accepts only empty input (allowing temporary clear while typing) or pure non-negative ASCII
 * integer digits (ignoring decimals, signs, letters, or whitespace-only pastes).
 */
export function nextCustomFollowUpsDraft(raw: string): string | null {
  if (raw === "") return "";
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) ? trimmed : null;
}
