import { useAtomValue } from "@effect/atom-react";
import { type LegendListRef } from "@legendapp/list/react";
import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  RunId,
  ThreadId,
  type EnvironmentId,
  type RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  deriveTimelineEntriesFromVisibleTurnItems,
  type PendingApproval,
} from "../../session-logic";
import {
  useAssistantMessageText,
  useQuietThreadProjection,
  useThreadError,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";
import {
  deriveDiscussionTurnActivity,
  discussionContinuationTurnItems,
  expandRestartContinuationRunIds,
  type DiscussionTurnActivityState,
  type DiscussionTurnSettledRow,
} from "./DiscussionTurn.logic";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { expandedImageKey, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { McpServerIconsProvider } from "./McpServerIconsContext";
import { ProposedPlanTimelineRow } from "./TimelineAssistantRows";
import { V2EventTimelineRow } from "./TimelineV2EventRow";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import {
  LiveWorkEntryTimelineRow,
  ThinkingTimelineRow,
  WorkGroupSection,
} from "./TimelineWorkGroupRows";
import { type HandoffTimelineRun } from "./V2LifecycleRow";
import { WorkLogBlock } from "./WorkLog";
import { discussionStreamText } from "./discussion.logic";
import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineRowActivityState,
  type TimelineRowSharedState,
  type WorkGroupViewState,
} from "./timelineRowContext";
import { useStableHandoffRuns } from "./useTimelineRows";

const EMPTY_RESPONDING_REQUEST_IDS: ReadonlyArray<RuntimeRequestId> = [];
const EMPTY_SKILLS: ReadonlyArray<ProviderMentionSkill> = [];
const EMPTY_RETRYABLE_RUN_IDS: ReadonlySet<RunId> = new Set();
const NOOP = () => {};

function MemberText({
  threadRef,
  itemId,
  streaming,
  cwd,
}: {
  threadRef: ScopedThreadRef;
  itemId: string;
  streaming: boolean;
  cwd: string | undefined;
}) {
  const text = discussionStreamText(useAssistantMessageText(threadRef, itemId) ?? "");
  return text ? (
    <ChatMarkdown
      text={text}
      cwd={cwd}
      threadRef={threadRef}
      isStreaming={streaming}
      streamingId={itemId}
      className="text-sm leading-relaxed"
    />
  ) : null;
}

function renderActivityRow(
  row: DiscussionTurnSettledRow,
  anchorPrefix: string,
  continues: boolean,
) {
  if (row.kind === "proposed-plan") {
    return (
      <div key={row.row.id} className="pb-2">
        <ProposedPlanTimelineRow row={row.row} />
      </div>
    );
  }
  if (row.kind === "event") {
    const isWorkLogEvent =
      row.row.projectedItem.item.type === "subagent" ||
      row.row.projectedItem.item.type === "run_interrupt_result";
    const eventRow = isWorkLogEvent ? { ...row.row, continuesWorkLog: continues } : row.row;
    return (
      <div key={row.row.id} className={isWorkLogEvent ? undefined : "pb-2"}>
        <V2EventTimelineRow row={eventRow} />
      </div>
    );
  }
  return (
    <WorkLogBlock key={row.id} continues={continues}>
      <WorkGroupSection
        anchorKey={`${anchorPrefix}:${row.id}`}
        groupedEntries={row.entries}
        isExpandedToolGroup={false}
      />
    </WorkLogBlock>
  );
}

function MemberActivity({
  environmentId,
  threadRef,
  turnId,
  running,
  pendingApprovals,
  awaitingUser,
  hasStreamingReply,
  cwd,
  runs,
  activity,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  turnId: string;
  running: boolean;
  pendingApprovals: ReadonlyArray<PendingApproval>;
  awaitingUser: boolean;
  hasStreamingReply: boolean;
  cwd: string | undefined;
  runs: ReadonlyArray<HandoffTimelineRun>;
  activity: DiscussionTurnActivityState;
}) {
  const router = useRouter();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const resolvedTheme = useRenderedAppearance();
  const windowsHost =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.platform.os ===
    "windows";
  const openPullRequest = useOpenPrLink(threadRef);
  const stableRuns = useStableHandoffRuns(runs);
  const listRef = useRef<LegendListRef | null>(null);
  const [liveExpanded, setLiveExpanded] = useState(false);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [workGroupViewState] = useState<WorkGroupViewState>(() => ({
    scrollPositions: new Map(),
    expandedEntries: new Set(),
  }));

  if (!activity.hasActivity) {
    return running ? null : (
      <p className="text-xs text-muted-foreground">
        <T>No activity yet.</T>
      </p>
    );
  }

  const routeThreadKey = scopedThreadKey(threadRef);
  const liveGroupId = `discussion-live:${turnId}`;
  const liveRowId = `discussion-live-row:${turnId}`;

  const onOpenThread: TimelineRowSharedState["onOpenThread"] = (
    targetThreadId,
    targetEnvironmentId,
  ) => {
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(targetEnvironmentId ?? environmentId, targetThreadId),
      ),
    });
  };

  // Discussions disable the host chat's right diff panel, so open the member thread's diff view directly.
  const onOpenToolDiff: TimelineRowSharedState["onOpenToolDiff"] = (target) => {
    const targetRef = scopeThreadRef(environmentId, target.threadId);
    useDiffPanelStore.getState().selectToolCall(targetRef, target);
    useRightPanelStore.getState().open(targetRef, "diff");
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(targetRef),
    });
  };

  const pendingApprovalsByRequestId = new Map(
    pendingApprovals.map((approval) => [approval.requestId, approval] as const),
  );

  const sharedState: TimelineRowSharedState = {
    pendingApprovals: pendingApprovalsByRequestId,
    respondingRequestIds: EMPTY_RESPONDING_REQUEST_IDS,
    canOperateThread: false,
    onRespondToApproval: undefined,
    onCiteAssistantText: undefined,
    onAskAssistantTextInSideChat: undefined,
    citationRequest: null,
    onReplyToResponse: undefined,
    listRef,
    timestampFormat,
    routeThreadKey,
    threadRef,
    readAloudEnabled: false,
    markdownCwd: cwd,
    resolvedTheme,
    workspaceRoot: cwd,
    windowsHost,
    skills: EMPTY_SKILLS,
    runs: stableRuns,
    activeThreadEnvironmentId: environmentId,
    onRevertToTurnCount: NOOP,
    onUseArtifactTemplate: NOOP,
    onSendAppMessage: undefined,
    onAppFullscreenChange: NOOP,
    onRunShellCommand: undefined,
    findActive: false,
    onFileOpen: NOOP,
    onFileDownload: NOOP,
    openPullRequest,
    onImageExpand: setExpandedImage,
    onOpenToolDiff,
    renderHtmlRender: undefined,
    turnItemSource: undefined,
    onOpenThread,
    workflowOpening: null,
    onForkFromRun: undefined,
    onToggleTurnFold: NOOP,
    onToggleAttemptFold: NOOP,
    onToggleWorkGroup: (groupId) => {
      if (groupId === liveGroupId) setLiveExpanded((open) => !open);
    },
    onToggleWorkEntry: NOOP,
    onCancelWorktreeSetup: null,
    retryableWorkspacePreparationRunIds: EMPTY_RETRYABLE_RUN_IDS,
    onRetryWorkspacePreparation: null,
    onWorktreeSetupWorkLocally: null,
    onOpenWorktreeSetupTerminal: null,
    workGroupViewState,
  };

  const activityState: TimelineRowActivityState = {
    isWorking: running,
    isCompacting: false,
    isRevertingCheckpoint: false,
    awaitingUser,
    isPreparingWorktree: false,
    providerStartingLabel: null,
    providerStarting: null,
    latestRunId: activity.latestMatchedRunId,
    backgroundWorktreeSetup: null,
    liveAnswerPreview: activity.liveZenPreview,
  };

  const showLiveThinkingTrigger =
    running &&
    activity.liveEntry === null &&
    activity.liveGroupEntries.length > 0 &&
    (liveExpanded || (!hasStreamingReply && !awaitingUser));
  const liveViewedImages = liveExpanded ? activity.allViewedImages : activity.collapsedViewedImages;
  const viewedImagesCreatedAt = activity.allVisibleEntries[0]?.createdAt ?? "";

  return (
    <McpServerIconsProvider environmentId={environmentId}>
      <TimelineRowCtx value={sharedState}>
        <TimelineRowActivityCtx value={activityState}>
          <div className="min-w-0">
            {running ? (
              <>
                {activity.liveRows.map((row, index) => {
                  const hasNext =
                    index < activity.liveRows.length - 1 || liveViewedImages.length > 0;
                  if (row.kind !== "live-work-group") {
                    return renderActivityRow(row, `discussion-live:${turnId}`, hasNext);
                  }
                  const showsTrigger =
                    row.isTrigger && (activity.liveEntry !== null || showLiveThinkingTrigger);
                  const showsEntries = liveExpanded && row.entries.length > 0;
                  if (!showsTrigger && !showsEntries) return null;
                  return (
                    <div key={row.id} className="min-w-0">
                      {row.isTrigger && activity.liveEntry !== null ? (
                        <WorkLogBlock
                          continues={showsEntries || hasNext}
                          layout={showsEntries ? "group-header" : "standalone"}
                        >
                          <LiveWorkEntryTimelineRow
                            row={{
                              kind: "work-live",
                              id: liveRowId,
                              createdAt: activity.liveEntry.createdAt,
                              entry: activity.liveEntry,
                              groupedEntries: activity.liveGroupEntries,
                              groupId: liveGroupId,
                              expanded: liveExpanded,
                              active: activity.liveActive,
                              ...(activity.liveThought ? { thought: activity.liveThought } : {}),
                            }}
                          />
                        </WorkLogBlock>
                      ) : row.isTrigger && showLiveThinkingTrigger ? (
                        <WorkLogBlock
                          continues={showsEntries || hasNext}
                          layout={showsEntries ? "group-header" : "standalone"}
                        >
                          <ThinkingTimelineRow
                            row={{
                              kind: "thinking",
                              id: liveRowId,
                              createdAt: activity.liveGroupEntries[0]?.createdAt ?? null,
                              groupId: liveGroupId,
                              expanded: liveExpanded,
                            }}
                          />
                        </WorkLogBlock>
                      ) : null}
                      {showsEntries ? (
                        <WorkLogBlock
                          continues={hasNext}
                          layout={showsTrigger ? "group-content" : "standalone"}
                        >
                          <WorkGroupSection
                            anchorKey={`${liveGroupId}:${row.id}`}
                            groupedEntries={row.entries}
                            isExpandedToolGroup
                          />
                        </WorkLogBlock>
                      ) : null}
                    </div>
                  );
                })}
                {liveViewedImages.length > 0 ? (
                  <ViewedImagesTimelineRow
                    row={{
                      kind: "viewed-images",
                      id: `discussion-viewed-images:${turnId}`,
                      createdAt: viewedImagesCreatedAt,
                      images: liveViewedImages,
                    }}
                  />
                ) : null}
              </>
            ) : (
              <>
                {activity.settledRows.map((row, index) =>
                  renderActivityRow(
                    row,
                    `discussion-activity:${turnId}`,
                    index < activity.settledRows.length - 1 || activity.allViewedImages.length > 0,
                  ),
                )}
                {activity.allViewedImages.length > 0 ? (
                  <ViewedImagesTimelineRow
                    row={{
                      kind: "viewed-images",
                      id: `discussion-viewed-images:${turnId}`,
                      createdAt: viewedImagesCreatedAt,
                      images: activity.allViewedImages,
                    }}
                  />
                ) : null}
              </>
            )}
          </div>
          {expandedImage ? (
            <ExpandedImageDialog
              key={expandedImageKey(expandedImage)}
              preview={expandedImage}
              onClose={() => setExpandedImage(null)}
            />
          ) : null}
        </TimelineRowActivityCtx>
      </TimelineRowCtx>
    </McpServerIconsProvider>
  );
}

export function DiscussionTurn({
  environmentId,
  runId,
  threadId,
  turnId,
  running,
  memberName,
}: {
  environmentId: EnvironmentId;
  runId: string;
  threadId: string;
  turnId: string;
  running: boolean;
  memberName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const projection = useQuietThreadProjection(ref)?.projection;
  const rows = useTimelineVisibleTurnItems(ref);
  const error = useThreadError(ref);
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  if (
    !projection ||
    projection.thread.id !== threadId ||
    !projection.thread.workflowRun?.discussion ||
    projection.thread.workflowRun.runId !== runId
  ) {
    return (
      <p className="text-sm text-muted-foreground">
        {running ? gt`Waiting for reply…` : gt`Loading…`}
      </p>
    );
  }
  const cwd = projection.thread.worktreePath ?? undefined;
  const pending = derivePendingThreadRequests(projection);
  const pendingApprovals = derivePendingApprovals(pending.approvals);
  const pendingUserInputs = derivePendingUserInputs(pending.userInputs);
  const awaitingUser = pendingApprovals.length > 0 || pendingUserInputs.length > 0;
  const requests =
    running || awaitingUser ? (
      <DiscussionMemberRequests
        environmentId={environmentId}
        threadId={threadId}
        memberName={memberName}
        worktreePath={projection.thread.worktreePath}
        projection={projection}
      />
    ) : null;
  const matchedTurnIds = expandRestartContinuationRunIds(turnId, projection.runs);
  const items = discussionContinuationTurnItems(rows, threadId, matchedTurnIds);
  const messages = items.flatMap(({ item }) => (item.type === "assistant_message" ? [item] : []));
  const hasStreamingReply = messages.some((item) => item.streaming);
  const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: items,
    optimisticMessages: [],
    attempts: projection.attempts,
    nodes: projection.nodes,
    plans: projection.plans,
    resolve: m,
    ...(locale !== undefined ? { locale } : {}),
  });
  const activity = deriveDiscussionTurnActivity({
    timelineEntries,
    running,
    visibility,
    awaitingUser,
    hasStreamingReply,
    pendingApprovalIds: new Set(pendingApprovals.map((approval) => approval.requestId)),
    pendingUserInputIds: new Set(pendingUserInputs.map((prompt) => prompt.requestId)),
    fallbackRunId:
      items.findLast(({ item }) => item.runId !== null)?.item.runId ?? RunId.make(turnId),
  });
  return (
    <div className="min-w-0 space-y-1">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {threadErrorText(error, m)}
        </p>
      ) : null}
      {requests}
      <MemberActivity
        environmentId={environmentId}
        threadRef={ref}
        turnId={turnId}
        running={running}
        pendingApprovals={pendingApprovals}
        awaitingUser={awaitingUser}
        hasStreamingReply={hasStreamingReply}
        cwd={cwd}
        runs={projection.runs}
        activity={activity}
      />
      {running && !awaitingUser && messages.length === 0 && !activity.hasActivity ? (
        <p role="status" className="text-sm text-muted-foreground">
          {items.some(({ item }) => item.type === "reasoning") ? gt`Thinking` : gt`Working`}
        </p>
      ) : null}
      {running
        ? messages.map((item) => (
            <MemberText
              key={item.id}
              threadRef={ref}
              itemId={item.id}
              streaming={item.streaming}
              cwd={cwd}
            />
          ))
        : null}
    </div>
  );
}
