import { useAtomValue } from "@effect/atom-react";
import {
  canConfirmDiscussionImplementationMerge,
  canConfirmDiscussionWorktreeCleanup,
  discussionBranchSummaries,
  discussionMemberSummaries,
  discussionOutlineTurns,
  discussionPlainSummary,
  discussionQueuedSummary,
  discussionRunningScopes,
  discussionTurnTimestamp,
  isDiscussionAutopilotActive,
  isDiscussionImplementationVerifiedIncluded,
  partitionDiscussionImplementationRows,
  resolveAutopilotDeliveryCompareBase,
  type DiscussionLinkableImplementation,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VcsImplementationStatusItem, VcsMergeBranchResult } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import type {
  DiscussionAutopilotRecord,
  DiscussionHistoryMeta,
  DiscussionInput,
  WorkflowStep,
} from "@t3tools/contracts/workflow";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import type { DiscussionAudience } from "./contracts";
import {
  audienceScopeKey,
  canCreatePrivateGroup,
  canOfferDiscussionImplementationAbortMergeAction,
  canOfferDiscussionImplementationMergeAction,
  canOfferDiscussionImplementationWorktreeCleanupAction,
  canReviewDiscussionImplementation,
  createEmptyDiscussionImplementationStatusCache,
  formatAudienceLabel,
  formatCompareTargetDisplayLabel,
  formatDiscussionImplementationLabel,
  formatDiscussionMergeBlockReason,
  formatShortCommitOid,
  isDiscussionImplementationReviewed,
  isDiscussionImplementationVerifiedIncludedInMergeTarget,
  isDiscussionMergeAbortConfirmationActive,
  mergeDiscussionImplementationStatusCache,
  modelDisplayLabel,
  providerForInstance,
  resolveCachedImplementationStatus,
  resolveDiscussionImplementationGitChips,
  resolveDiscussionImplementationInheritanceMode,
  resolveDiscussionMergeConflictDisplay,
  resolveDiscussionMergeSheetActiveConflict,
  resetDiscussionImplementationStatusCache,
  sameAudience,
  selectDiscussionImplementationStatusQueryItems,
  shouldApplyDiscussionImplementationStatusResult,
  validatePrivateGroupSelection,
  type DiscussionImplementationStatusCacheState,
  type DiscussionMergeAbortConfirmation,
} from "./discussionHelpers";

const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-discussion-room-sheet:empty-thread-structure"),
);

function DiscussionRoomSheetImplementationRow(props: {
  readonly environmentId: EnvironmentId;
  readonly impl: DiscussionLinkableImplementation;
  readonly gitStatus: VcsImplementationStatusItem | null;
  readonly isAutopilot: boolean;
  readonly isAutopilotActive: boolean;
  readonly hasProjectCwd: boolean;
  readonly isLast: boolean;
  readonly members: DiscussionInput["participants"];
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined;
  readonly fallbackImplLabel: string;
  readonly runActive: boolean;
  readonly canStageReview: boolean | undefined;
  readonly canReopenForReview: boolean | undefined;
  readonly canMergeBranch: boolean | undefined;
  readonly canAbortMerge: boolean | undefined;
  readonly canRemoveWorktree: boolean | undefined;
  readonly onOpenImplementation: ((threadId: ThreadId) => void) | undefined;
  readonly onReviewImplementation: ((impl: DiscussionLinkableImplementation) => void) | undefined;
  readonly onMergeImplementation:
    | ((impl: DiscussionLinkableImplementation, status: VcsImplementationStatusItem | null) => void)
    | undefined;
  readonly onAbortImplementationMerge:
    | ((impl: DiscussionLinkableImplementation, status: VcsImplementationStatusItem) => void)
    | undefined;
  readonly onCleanupImplementationWorktree:
    | ((impl: DiscussionLinkableImplementation, status: VcsImplementationStatusItem) => void)
    | undefined;
  readonly onRemoveImplementation: ((impl: DiscussionLinkableImplementation) => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { impl, isLast, gitStatus } = props;
  const shouldObserveForkTransfer =
    impl.status !== "unavailable" && impl.link.inheritedFrom?.mode === "native_fork";
  const quietThread = useAtomValue(
    shouldObserveForkTransfer
      ? environmentThreadDetails.quietThreadAtom(
          scopeThreadRef(props.environmentId, impl.link.threadId),
        )
      : EMPTY_THREAD_STRUCTURE_ATOM,
  );
  const resolvedInheritanceMode = resolveDiscussionImplementationInheritanceMode({
    inheritedFrom: impl.link.inheritedFrom,
    threadId: impl.link.threadId,
    contextTransfers: quietThread?.projection.contextTransfers,
  });
  const implLabel = formatDiscussionImplementationLabel(
    impl,
    props.members,
    props.fallbackImplLabel,
  );
  const rowTitle = impl.thread?.title?.trim() || implLabel;
  const reviewed =
    impl.status === "ready" &&
    isDiscussionImplementationReviewed(impl, props.steps, props.discussionHistory);
  const statusLabel =
    impl.status === "needs_approval"
      ? gt`Needs approval`
      : impl.status === "implementing"
        ? gt`Implementing…`
        : impl.status === "failed"
          ? gt`Failed`
          : impl.status === "unavailable"
            ? gt`Unavailable`
            : reviewed
              ? gt`Reviewed`
              : gt`Ready`;
  const branchLabel = gitStatus?.branch?.trim() || impl.thread?.branch?.trim() || null;
  const subtitleParts = [
    statusLabel,
    branchLabel,
    rowTitle !== implLabel ? implLabel : null,
  ].filter((entry): entry is string => Boolean(entry));
  const inheritedBadgeLabel =
    resolvedInheritanceMode === "native_fork"
      ? gt({
          context:
            "compact badge for implementation thread forked natively from a discussion member",
        })`Fork`
      : resolvedInheritanceMode === "portable_context"
        ? gt({
            context:
              "compact badge for implementation thread carrying summarized public discussion context",
          })`Summary`
        : null;
  const gitChips = resolveDiscussionImplementationGitChips({
    status: gitStatus,
    isAutopilot: props.isAutopilot,
    resolve: m,
  });
  const canOfferReview =
    canReviewDiscussionImplementation(impl) &&
    props.onReviewImplementation !== undefined &&
    (props.canStageReview === true || (!props.runActive && props.canReopenForReview === true));
  const canOfferAbort =
    props.onAbortImplementationMerge !== undefined &&
    canOfferDiscussionImplementationAbortMergeAction({
      status: gitStatus,
      canAbortMerge: props.canAbortMerge === true,
    });
  const canOfferMerge =
    props.onMergeImplementation !== undefined &&
    canOfferDiscussionImplementationMergeAction({
      impl,
      status: gitStatus,
      canMergeBranch: props.canMergeBranch === true,
      hasProjectCwd: props.hasProjectCwd,
    });
  const canOfferWorktreeCleanup =
    props.onCleanupImplementationWorktree !== undefined &&
    gitStatus !== null &&
    canOfferDiscussionImplementationWorktreeCleanupAction({
      impl,
      status: gitStatus,
      canRemoveWorktree: props.canRemoveWorktree === true,
      isAutopilotActive: props.isAutopilotActive,
    });
  const hasSecondaryActions =
    (impl.status !== "unavailable" && canOfferReview) ||
    canOfferAbort ||
    canOfferMerge ||
    canOfferWorktreeCleanup;

  return (
    <View
      className={cn(
        "gap-1.5 bg-grouped-card px-3.5 py-2.5",
        !isLast && "border-b border-border-subtle",
      )}
    >
      <View className="flex-row items-center gap-2.5">
        <View
          className={cn(
            "size-2.5 shrink-0 rounded-full",
            gitStatus?.mergeInProgress
              ? "bg-danger-foreground"
              : impl.status === "needs_approval"
                ? "bg-warning-foreground"
                : impl.status === "implementing"
                  ? "bg-primary"
                  : impl.status === "failed"
                    ? "bg-danger-foreground"
                    : impl.status === "unavailable"
                      ? "bg-icon-subtle"
                      : "bg-adaptive-emerald-600-400",
          )}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            numberOfLines={1}
            className={cn(
              "font-t3-medium text-sm",
              impl.status === "unavailable" ? "text-foreground-muted" : "text-foreground",
            )}
          >
            {rowTitle}
          </Text>
          <Text
            numberOfLines={1}
            className={cn(
              "min-w-0 shrink text-xs",
              impl.status === "needs_approval"
                ? "text-warning-foreground"
                : impl.status === "failed"
                  ? "text-danger-foreground"
                  : "text-foreground-muted",
            )}
          >
            {subtitleParts.join(" · ")}
          </Text>
        </View>
        {impl.status !== "unavailable" || props.onRemoveImplementation ? (
          <View className="shrink-0 flex-row items-center gap-1.5">
            {impl.status !== "unavailable" && props.onOpenImplementation ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Open implementation thread`}
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onClose();
                  props.onOpenImplementation?.(impl.link.threadId);
                }}
                className="rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
              >
                <Text className="font-t3-medium text-2xs text-foreground-secondary">
                  {gt({ context: "verb, opens the implementation thread" })`Open`}
                </Text>
              </Pressable>
            ) : null}
            {props.onRemoveImplementation ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Remove ${{ label: rowTitle }}`}
                hitSlop={8}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onRemoveImplementation?.(impl);
                }}
                className="size-7 items-center justify-center rounded-full active:opacity-60"
              >
                <SymbolView name="trash" size={15} tintColorClassName="accent-icon-muted" />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {inheritedBadgeLabel || gitChips.length > 0 ? (
        <View className="flex-row flex-wrap items-center gap-1.5 pl-5">
          {inheritedBadgeLabel ? (
            <View className="shrink-0 rounded-full border border-border-subtle bg-card px-1.5 py-0.5">
              <Text className="font-t3-medium text-3xs leading-none text-foreground-secondary">
                {inheritedBadgeLabel}
              </Text>
            </View>
          ) : null}
          {gitChips.map((chip) => (
            <View
              key={chip.key}
              className={cn(
                "shrink-0 rounded-full border px-1.5 py-0.5",
                chip.tone === "success"
                  ? "border-border-subtle bg-card"
                  : chip.tone === "warning"
                    ? "border-warning-border bg-warning"
                    : chip.tone === "danger"
                      ? "border-danger-border bg-danger"
                      : chip.tone === "info"
                        ? "border-primary/30 bg-update"
                        : "border-border-subtle bg-card",
              )}
            >
              <Text
                className={cn(
                  "font-t3-medium text-3xs leading-none",
                  chip.tone === "success"
                    ? "text-adaptive-emerald-600-400"
                    : chip.tone === "warning"
                      ? "text-warning-foreground"
                      : chip.tone === "danger"
                        ? "text-danger-foreground"
                        : chip.tone === "info"
                          ? "text-update-foreground"
                          : "text-foreground-secondary",
                )}
              >
                {chip.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {hasSecondaryActions ? (
        <View className="flex-row flex-wrap items-center gap-1.5 pl-5 pt-0.5">
          {impl.status !== "unavailable" && canOfferReview ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={!props.runActive ? gt`Reopen and review` : gt`Review`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onReviewImplementation?.(impl);
              }}
              className="rounded-full bg-primary px-2.5 py-1 active:opacity-75"
            >
              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                {!props.runActive
                  ? gt`Reopen & review`
                  : gt({
                      context: "verb, stage implementation for discussion review",
                    })`Review`}
              </Text>
            </Pressable>
          ) : null}
          {canOfferAbort && gitStatus ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Abort merge`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onAbortImplementationMerge?.(impl, gitStatus);
              }}
              className="flex-row items-center gap-1 rounded-full border border-danger-border bg-danger px-2.5 py-1 active:opacity-75"
            >
              <SymbolView
                name="arrow.uturn.backward"
                size={11}
                tintColorClassName="accent-danger-foreground"
              />
              <Text className="font-t3-semibold text-2xs text-danger-foreground">
                {gt`Abort merge`}
              </Text>
            </Pressable>
          ) : null}
          {canOfferMerge ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Merge local branch`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onMergeImplementation?.(impl, gitStatus);
              }}
              className="flex-row items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
            >
              <SymbolView
                name={PullRequestGlyph.merged}
                size={11}
                tintColorClassName="accent-foreground-secondary"
              />
              <Text className="font-t3-medium text-2xs text-foreground">
                {gt({ context: "verb, opens local branch merge confirmation" })`Merge`}
              </Text>
            </Pressable>
          ) : null}
          {canOfferWorktreeCleanup && gitStatus ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Clean up worktree`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onCleanupImplementationWorktree?.(impl, gitStatus);
              }}
              className="flex-row items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
            >
              <SymbolView name="folder" size={11} tintColorClassName="accent-icon-muted" />
              <Text className="font-t3-medium text-2xs text-foreground-secondary">
                {gt`Clean up worktree`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export type DiscussionRoomSheetTab = "channels" | "rounds" | "members";

export interface DiscussionRoomSheetProps {
  readonly environmentId: EnvironmentId;
  readonly initialTab?: DiscussionRoomSheetTab;
  readonly timeline: DiscussionTimeline;
  readonly scopedTimeline: DiscussionTimeline;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly discussionHistory?: DiscussionHistoryMeta | null | undefined;
  readonly runStartedAt?: string | null;
  readonly formatMessageTime?: (input: string) => string;
  readonly members: DiscussionInput["participants"];
  readonly activeMembers: ReadonlyArray<number>;
  readonly removedMembers: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly serverConfig: ServerConfig | null;
  readonly audience: DiscussionAudience;
  readonly runActive: boolean;
  readonly summaryModel: ModelSelection | null;
  readonly collapsibleTurnNumbers: ReadonlyArray<number>;
  readonly runningTurnNumbers: ReadonlySet<number>;
  readonly hasExpandedProcesses: boolean;
  readonly canEditModels: boolean;
  readonly canManageMembers: boolean;
  readonly memberManageDisabledReason: string | null;
  readonly canEditSummaryModel: boolean;
  readonly mutating: boolean;
  readonly onSelectAudience: (audience: DiscussionAudience) => void;
  readonly onCollapseAllProcesses: () => void;
  readonly onExpandAllProcesses: () => void;
  readonly onJumpToTurn: (turn: number, target?: "prompt" | "summary") => void;
  readonly onEditMemberModel: (memberIndex: number) => void;
  readonly onAddMember: () => void;
  readonly onRemoveMember: (memberIndex: number) => void;
  readonly onRestoreMember: (memberIndex: number) => void;
  readonly onEditSummaryModel: () => void;
  readonly onClearSummaryModel: () => void;
  readonly implementations?: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly projectCwd?: string | null | undefined;
  readonly autopilotRecord?: DiscussionAutopilotRecord | null | undefined;
  readonly canStageReview?: boolean;
  readonly canReopenForReview?: boolean;
  readonly canMergeBranch?: boolean;
  readonly canAbortMerge?: boolean;
  readonly canRemoveWorktree?: boolean;
  readonly onOpenImplementation?: (threadId: ThreadId) => void;
  readonly onReviewImplementation?: (impl: DiscussionLinkableImplementation) => void;
  readonly onMergeImplementation?: (
    impl: DiscussionLinkableImplementation,
    status: VcsImplementationStatusItem | null,
  ) => void;
  readonly onAbortImplementationMerge?: (
    impl: DiscussionLinkableImplementation,
    status: VcsImplementationStatusItem,
  ) => void;
  readonly onCleanupImplementationWorktree?: (
    impl: DiscussionLinkableImplementation,
    status: VcsImplementationStatusItem,
  ) => void;
  readonly onRemoveImplementation?: (impl: DiscussionLinkableImplementation) => void;
  readonly onClose: () => void;
}

export function DiscussionRoomSheet(props: DiscussionRoomSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const bottomInset = useSheetContentBottomInset();
  const [tab, setTab] = useState<DiscussionRoomSheetTab>(props.initialTab ?? "channels");
  const [trackedInitialTab, setTrackedInitialTab] = useState(props.initialTab);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupDraft, setGroupDraft] = useState<ReadonlyArray<number>>([]);
  const [showCompletedImplementations, setShowCompletedImplementations] = useState(false);
  const [cachedStatusesState, setCachedStatusesState] =
    useState<DiscussionImplementationStatusCacheState>(() =>
      createEmptyDiscussionImplementationStatusCache(),
    );
  if (props.initialTab !== trackedInitialTab) {
    setTrackedInitialTab(props.initialTab);
    if (props.initialTab !== undefined) {
      if (props.initialTab === "channels" && tab !== "channels") {
        setCachedStatusesState((prev) => resetDiscussionImplementationStatusCache(prev));
      }
      setTab(props.initialTab);
    }
  }

  const runningScopes = discussionRunningScopes(
    props.timeline,
    props.members.length,
    props.runActive,
    props.discussionHistory,
  );
  const branches = discussionBranchSummaries(
    props.timeline,
    props.members.length,
    props.discussionHistory,
  );
  const activeScope = audienceScopeKey(props.audience);
  const outlineTurns = discussionOutlineTurns(
    props.timeline,
    props.steps,
    props.members,
    props.discussionHistory,
  ).filter((item) => item.scope === activeScope);
  const scopedTurnByTurn = new Map(props.scopedTimeline.map((item) => [item.turn, item] as const));
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
  const memberSummaries = discussionMemberSummaries(
    props.timeline,
    props.members,
    props.selections,
    props.environmentId,
    props.runActive,
    props.discussionHistory?.memberLatestThreads
      ? { memberLatestThreads: props.discussionHistory.memberLatestThreads }
      : undefined,
  );
  const removedSet = new Set(props.removedMembers);
  const accountProviders = serverProvidersToDiscussionAccountEntries(
    props.serverConfig?.providers ?? [],
    props.serverConfig?.settings.providerInstances,
  );
  const peerInstanceIds = props.members.map((item) => item.instanceId);
  const groupBranches = branches.filter((branch) => branch.audience.length > 1);

  const privateCountByMember = new Map<number, number>();
  for (const branch of branches) {
    if (branch.audience.length === 1) {
      privateCountByMember.set(branch.audience[0]!, branch.count);
    }
  }

  const canCreateGroup = canCreatePrivateGroup(props.activeMembers.length, props.members.length);
  const groupValidation = validatePrivateGroupSelection({
    selected: groupDraft,
    activeMembers: props.activeMembers,
    totalMemberCount: props.members.length,
  });

  const toggleGroupDraftMember = (index: number) => {
    void Haptics.selectionAsync();
    setGroupDraft((previous) =>
      previous.includes(index) ? previous.filter((item) => item !== index) : [...previous, index],
    );
  };

  const openCreatedGroup = () => {
    const validated = validatePrivateGroupSelection({
      selected: groupDraft,
      activeMembers: props.activeMembers,
      totalMemberCount: props.members.length,
    });
    if (!validated.valid) return;
    setCreatingGroup(false);
    setGroupDraft([]);
    props.onSelectAudience(validated.audience);
    props.onClose();
  };

  const statusTextFor = (status: (typeof memberSummaries)[number]["status"]) => {
    switch (status) {
      case "running":
        return gt`Running`;
      case "failed":
        return gt`Failed`;
      case "completed":
        return gt`Replied`;
      case "idle":
        return gt`Idle`;
    }
  };

  const roundsTabLabel =
    outlineTurns.length > 0
      ? gt({
          context: "discussion room sheet tab for rounds timeline with count",
        })`Rounds (${{ count: outlineTurns.length }})`
      : gt({ context: "discussion room sheet tab for rounds timeline" })`Rounds`;
  const roundsCountLabel = gt`${plural(
    { count: outlineTurns.length },
    {
      one: part`${{ count: outlineTurns.length }} round`,
      other: part`${{ count: outlineTurns.length }} rounds`,
    },
  )}`;

  const fallbackImplLabel = gt`Implementation`;
  const implementations = props.implementations ?? [];
  const projectCwd = props.projectCwd?.trim() || null;
  const autopilotDeliveryCompare = props.autopilotRecord
    ? resolveAutopilotDeliveryCompareBase(props.autopilotRecord)
    : null;
  const autopilotCompareRef =
    autopilotDeliveryCompare?.refName ?? autopilotDeliveryCompare?.oid ?? null;
  const autopilotThreadIds = new Set<string>(
    [
      props.autopilotRecord?.activeThreadId,
      props.autopilotRecord?.implementer.continueThreadId,
    ].filter((id): id is ThreadId => id !== undefined),
  );
  const isAutopilotImplementation = (threadId: ThreadId): boolean =>
    autopilotThreadIds.has(threadId);
  const autopilotIsActive = isDiscussionAutopilotActive(props.autopilotRecord);

  // Query Git status on demand only while the Channels tab is displaying implementation rows.
  // Collapsed Integrated rows are excluded from subsequent batches so they never starve row #21+.
  const statusQueryItems =
    tab === "channels"
      ? selectDiscussionImplementationStatusQueryItems({
          implementations,
          cachedByThreadId: cachedStatusesState.map,
          showCompleted: showCompletedImplementations,
          projectCwd,
          autopilotThreadIds,
          autopilotCompareRef,
        })
      : [];
  const implementationStatusesQuery = useEnvironmentQuery(
    statusQueryItems.length > 0
      ? vcsEnvironment.implementationStatuses({
          environmentId: props.environmentId,
          input: { items: statusQueryItems },
        })
      : null,
  );
  const settledStatusItems = implementationStatusesQuery.successResult?.value.items ?? null;
  const hasFreshSettledStatus =
    settledStatusItems !== null &&
    shouldApplyDiscussionImplementationStatusResult(
      cachedStatusesState,
      implementationStatusesQuery.successResult,
    );
  if (hasFreshSettledStatus) {
    setCachedStatusesState(
      mergeDiscussionImplementationStatusCache({
        current: cachedStatusesState,
        successResult: implementationStatusesQuery.successResult,
        items: settledStatusItems,
        implementations,
        autopilotThreadIds,
        autopilotCompareRef,
      }),
    );
  }
  const statusByThreadId = new Map<string, VcsImplementationStatusItem>();
  for (const impl of implementations) {
    const cached = resolveCachedImplementationStatus(
      impl,
      cachedStatusesState.map,
      isAutopilotImplementation(impl.link.threadId) ? autopilotCompareRef : null,
    );
    if (cached !== null) {
      statusByThreadId.set(impl.link.threadId, cached);
    }
  }
  if (hasFreshSettledStatus) {
    for (const item of settledStatusItems) {
      statusByThreadId.set(item.id, item);
    }
  }
  const hasRefreshableImplementations =
    projectCwd !== null &&
    implementations.some(
      (impl) =>
        impl.status !== "unavailable" &&
        Boolean(impl.thread?.worktreePath?.trim() || impl.thread?.branch?.trim()),
    );
  const partitionedImplementations = partitionDiscussionImplementationRows(
    implementations,
    (impl) => statusByThreadId.get(impl.link.threadId),
    {
      isActive: (impl) => impl.status === "implementing" || impl.status === "needs_approval",
    },
  );

  return (
    <Sheet title={gt`Room`} onClose={props.onClose} dismissDisabled={props.mutating}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: bottomInset + 20,
          gap: 16,
        }}
      >
        <SegmentedControl
          size="compact"
          role="tab"
          selected={tab}
          onSelect={(next) => {
            void Haptics.selectionAsync();
            if (next === "channels" && tab !== "channels") {
              setCachedStatusesState((prev) =>
                resetDiscussionImplementationStatusCache(
                  prev,
                  implementationStatusesQuery.successResult,
                ),
              );
              vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
            }
            setTab(next);
          }}
          options={[
            { value: "channels", label: gt`Channels` },
            { value: "rounds", label: roundsTabLabel },
            { value: "members", label: gt`Members (${{ count: props.activeMembers.length }})` },
          ]}
        />

        {tab === "channels" ? (
          <View className="gap-4">
            <ListSection title={gt`Main room`}>
              <SelectionRow
                isFirst
                isLast
                icon="bubble.left.and.bubble.right"
                title={gt`Main room`}
                subtitle={
                  runningScopes.has("public")
                    ? gt`Active now`
                    : gt`${{ count: props.activeMembers.length }} active members`
                }
                selected={props.audience === null}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onSelectAudience(null);
                  props.onClose();
                }}
              />
            </ListSection>

            {implementations.length > 0 ? (
              <ListSection
                title={gt`Implementation`}
                trailing={
                  hasRefreshableImplementations ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Refresh Git status`}
                      disabled={implementationStatusesQuery.isPending}
                      hitSlop={6}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setCachedStatusesState((prev) =>
                          resetDiscussionImplementationStatusCache(
                            prev,
                            implementationStatusesQuery.successResult,
                          ),
                        );
                        vcsEnvironment.invalidateImplementationStatuses(
                          appAtomRegistry,
                          props.environmentId,
                        );
                      }}
                      className={cn(
                        "flex-row items-center gap-1 rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1 active:opacity-70",
                        implementationStatusesQuery.isPending && "opacity-50",
                      )}
                    >
                      <SymbolView
                        name="arrow.clockwise"
                        size={11}
                        tintColorClassName="accent-icon-muted"
                      />
                      <Text className="font-t3-medium text-2xs text-foreground-secondary">
                        {gt({ context: "verb, refreshes implementation git status" })`Refresh`}
                      </Text>
                    </Pressable>
                  ) : undefined
                }
              >
                {partitionedImplementations.active.map((impl, idx) => (
                  <DiscussionRoomSheetImplementationRow
                    key={`channel-impl:${impl.link.threadId}`}
                    environmentId={props.environmentId}
                    impl={impl}
                    gitStatus={statusByThreadId.get(impl.link.threadId) ?? null}
                    isAutopilot={isAutopilotImplementation(impl.link.threadId)}
                    isAutopilotActive={
                      autopilotIsActive && isAutopilotImplementation(impl.link.threadId)
                    }
                    hasProjectCwd={projectCwd !== null}
                    isLast={
                      idx === partitionedImplementations.active.length - 1 &&
                      partitionedImplementations.completed.length === 0
                    }
                    members={props.members}
                    steps={props.steps}
                    discussionHistory={props.discussionHistory}
                    fallbackImplLabel={fallbackImplLabel}
                    runActive={props.runActive}
                    canStageReview={props.canStageReview}
                    canReopenForReview={props.canReopenForReview}
                    canMergeBranch={props.canMergeBranch}
                    canAbortMerge={props.canAbortMerge}
                    canRemoveWorktree={props.canRemoveWorktree}
                    onOpenImplementation={props.onOpenImplementation}
                    onReviewImplementation={props.onReviewImplementation}
                    onMergeImplementation={props.onMergeImplementation}
                    onAbortImplementationMerge={props.onAbortImplementationMerge}
                    onCleanupImplementationWorktree={props.onCleanupImplementationWorktree}
                    onRemoveImplementation={props.onRemoveImplementation}
                    onClose={props.onClose}
                  />
                ))}
                {partitionedImplementations.completed.length > 0 ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: showCompletedImplementations }}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setShowCompletedImplementations((current) => !current);
                      }}
                      className={cn(
                        "flex-row items-center justify-between gap-2 bg-grouped-card px-3.5 py-2.5 active:opacity-75",
                        showCompletedImplementations && "border-b border-border-subtle",
                      )}
                    >
                      <View className="flex-row items-center gap-2">
                        <SymbolView
                          name="checkmark.circle"
                          size={14}
                          tintColorClassName="accent-adaptive-emerald-600-400"
                        />
                        <Text className="font-t3-medium text-xs text-foreground-secondary">
                          {gt`Integrated (${{ count: partitionedImplementations.completed.length }})`}
                        </Text>
                      </View>
                      <SymbolView
                        name={showCompletedImplementations ? "chevron.down" : "chevron.right"}
                        size={12}
                        tintColorClassName="accent-chevron"
                      />
                    </Pressable>
                    {showCompletedImplementations
                      ? partitionedImplementations.completed.map((impl, idx) => (
                          <DiscussionRoomSheetImplementationRow
                            key={`channel-impl-completed:${impl.link.threadId}`}
                            environmentId={props.environmentId}
                            impl={impl}
                            gitStatus={statusByThreadId.get(impl.link.threadId) ?? null}
                            isAutopilot={isAutopilotImplementation(impl.link.threadId)}
                            isAutopilotActive={
                              autopilotIsActive && isAutopilotImplementation(impl.link.threadId)
                            }
                            hasProjectCwd={projectCwd !== null}
                            isLast={idx === partitionedImplementations.completed.length - 1}
                            members={props.members}
                            steps={props.steps}
                            fallbackImplLabel={fallbackImplLabel}
                            runActive={props.runActive}
                            canStageReview={props.canStageReview}
                            canReopenForReview={props.canReopenForReview}
                            canMergeBranch={props.canMergeBranch}
                            canAbortMerge={props.canAbortMerge}
                            canRemoveWorktree={props.canRemoveWorktree}
                            onOpenImplementation={props.onOpenImplementation}
                            onReviewImplementation={props.onReviewImplementation}
                            onMergeImplementation={props.onMergeImplementation}
                            onAbortImplementationMerge={props.onAbortImplementationMerge}
                            onCleanupImplementationWorktree={props.onCleanupImplementationWorktree}
                            onRemoveImplementation={props.onRemoveImplementation}
                            onClose={props.onClose}
                          />
                        ))
                      : null}
                  </>
                ) : null}
              </ListSection>
            ) : null}

            <ListSection title={gt`Private chats`}>
              {props.members.map((member, index) => {
                const isRemoved = removedSet.has(index);
                const privateCount = privateCountByMember.get(index) ?? 0;
                if (isRemoved && privateCount === 0) return null;
                const memberAudience = [index];
                const scopeKey = audienceScopeKey(memberAudience);
                const isRunning = runningScopes.has(scopeKey);
                const provider = providerForInstance(props.serverConfig, member.instanceId);
                const subtitleParts = [
                  isRemoved ? gt`Removed` : null,
                  isRunning ? gt`Replying…` : null,
                  privateCount > 0 ? gt`${{ count: privateCount }} turns` : null,
                ].filter((part): part is string => Boolean(part));

                return (
                  <SelectionRow
                    key={`private:${member.instanceId}:${member.name}`}
                    leading={
                      provider ? (
                        <ProviderIcon
                          provider={provider.driver}
                          iconUrl={provider.iconUrl}
                          size={20}
                        />
                      ) : (
                        <SymbolView name="robot" size={20} tintColorClassName="accent-icon-muted" />
                      )
                    }
                    title={member.name}
                    subtitle={subtitleParts.length > 0 ? subtitleParts.join(" · ") : undefined}
                    selected={sameAudience(props.audience, memberAudience)}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectAudience(memberAudience);
                      props.onClose();
                    }}
                  />
                );
              })}
            </ListSection>

            <ListSection title={gt`Group channels`}>
              {groupBranches.map((branch, idx) => {
                const scopeKey = audienceScopeKey(branch.audience);
                const label = formatAudienceLabel(branch.audience, props.members, gt`Main room`);
                const isRunning = runningScopes.has(scopeKey);
                return (
                  <SelectionRow
                    key={scopeKey}
                    isFirst={idx === 0}
                    icon="person.2"
                    title={label}
                    subtitle={isRunning ? gt`Replying…` : gt`${{ count: branch.count }} turns`}
                    selected={sameAudience(props.audience, branch.audience)}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectAudience(branch.audience);
                      props.onClose();
                    }}
                  />
                );
              })}

              {canCreateGroup ? (
                creatingGroup ? (
                  <View className="gap-2 bg-grouped-card px-4 py-3">
                    <Text className="font-t3-medium text-xs text-foreground-muted">
                      <T>Select 2 or more active members (fewer than the full room):</T>
                    </Text>
                    <View className="gap-1.5">
                      {props.activeMembers.map((memberIndex) => {
                        const member = props.members[memberIndex];
                        if (!member) return null;
                        const checked = groupDraft.includes(memberIndex);
                        return (
                          <Pressable
                            key={`group-pick:${memberIndex}`}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked }}
                            onPress={() => toggleGroupDraftMember(memberIndex)}
                            className={cn(
                              "flex-row items-center gap-2.5 rounded-xl border px-3 py-2 active:opacity-75",
                              checked ? "border-primary bg-update" : "border-border-subtle bg-card",
                            )}
                          >
                            <SymbolView
                              name={checked ? "checkmark.circle.fill" : "circle"}
                              size={18}
                              tintColorClassName={checked ? "accent-primary" : "accent-icon-muted"}
                            />
                            <Text className="font-t3-medium text-sm text-foreground">
                              {member.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    {!groupValidation.valid && groupValidation.reason === "matches-full-roster" ? (
                      <Text className="text-xs text-warning-foreground">
                        <T>Select fewer than all members, or use the Main room instead.</T>
                      </Text>
                    ) : !groupValidation.valid && groupDraft.length > 0 ? (
                      <Text className="text-xs text-foreground-muted">
                        <T>Select at least 2 active members.</T>
                      </Text>
                    ) : null}
                    <View className="flex-row items-center gap-2 pt-1">
                      <Button
                        tone="primary"
                        size="compact"
                        label={gt`Open channel`}
                        disabled={!groupValidation.valid}
                        onPress={openCreatedGroup}
                      />
                      <Button
                        tone="secondary"
                        size="compact"
                        label={gt`Cancel`}
                        onPress={() => {
                          setCreatingGroup(false);
                          setGroupDraft([]);
                        }}
                      />
                    </View>
                  </View>
                ) : (
                  <ListActionRow
                    icon="plus"
                    label={gt`New group channel`}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setGroupDraft([]);
                      setCreatingGroup(true);
                    }}
                  />
                )
              ) : (
                <View className="bg-grouped-card px-4 py-3">
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      Private group channels need at least 3 members in the room so they stay
                      separate from the Main room.
                    </T>
                  </Text>
                </View>
              )}
            </ListSection>
          </View>
        ) : tab === "rounds" ? (
          <View className="gap-4">
            {outlineTurns.length === 0 ? (
              <ListSection>
                <View className="items-center gap-1.5 bg-grouped-card px-4 py-8">
                  <SymbolView
                    name="list.bullet.indent"
                    size={22}
                    tintColorClassName="accent-icon-subtle"
                  />
                  <Text className="font-t3-medium text-sm text-foreground-muted">
                    <T>No rounds yet.</T>
                  </Text>
                </View>
              </ListSection>
            ) : (
              <ListSection
                title={roundsCountLabel}
                trailing={
                  props.collapsibleTurnNumbers.length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        props.hasExpandedProcesses
                          ? gt`Collapse all discussions`
                          : gt`Expand all discussions`
                      }
                      hitSlop={6}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        if (props.hasExpandedProcesses) {
                          props.onCollapseAllProcesses();
                        } else {
                          props.onExpandAllProcesses();
                        }
                      }}
                      className="flex-row items-center gap-1 rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1 active:opacity-70"
                    >
                      <SymbolView
                        name={
                          props.hasExpandedProcesses
                            ? "arrow.down.right.and.arrow.up.left"
                            : "arrow.up.left.and.arrow.down.right"
                        }
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                      <Text className="font-t3-medium text-2xs text-foreground-secondary">
                        {props.hasExpandedProcesses
                          ? gt({ context: "verb, collapses all discussion rounds" })`Collapse all`
                          : gt({ context: "verb, expands all discussion rounds" })`Expand all`}
                      </Text>
                    </Pressable>
                  ) : undefined
                }
              >
                {outlineTurns.map((outlineTurn, index) => {
                  const scopedTurn = scopedTurnByTurn.get(outlineTurn.turn);
                  const isLast = index === outlineTurns.length - 1;
                  const isRunning =
                    outlineTurn.isRunning || props.runningTurnNumbers.has(outlineTurn.turn);
                  const hasFailed =
                    !isRunning &&
                    (outlineTurn.summary?.status === "failed" ||
                      (scopedTurn?.replies.some(({ step }) => step?.status === "failed") ?? false));
                  const hasCompletedSummary =
                    outlineTurn.summary?.status === "completed" && outlineTurn.summary.hasContent;
                  const isSummarizing = outlineTurn.summary?.status === "running";
                  const promptSummary =
                    discussionPlainSummary(outlineTurn.title) ||
                    outlineTurn.title ||
                    (scopedTurn && discussionQueuedSummary(scopedTurn.message, m)) ||
                    gt`Round ${{ number: index + 1 }}`;

                  const modeLabel =
                    outlineTurn.visibility === "independent"
                      ? gt`Independent`
                      : outlineTurn.visibility === "single"
                        ? gt({
                            context: "discussion round mode badge for 1:1 private chat",
                          })`Private`
                        : outlineTurn.visibility === "group"
                          ? gt({
                              context: "discussion round mode badge for private group channel",
                            })`Group`
                          : outlineTurn.automatic
                            ? gt`Open floor`
                            : null;
                  const replyCount = outlineTurn.replyCount ?? outlineTurn.replies.length;
                  const replyCountLabel =
                    replyCount > 0
                      ? gt`${plural(
                          { count: replyCount },
                          {
                            one: part`${{ count: replyCount }} reply`,
                            other: part`${{ count: replyCount }} replies`,
                          },
                        )}`
                      : null;
                  const statusLabel = isSummarizing
                    ? gt`Summarizing…`
                    : isRunning
                      ? gt`Replying…`
                      : hasFailed
                        ? gt`Failed`
                        : null;
                  const rawTurnTimestamp =
                    outlineTurn.timestamp ??
                    discussionTurnTimestamp(outlineTurn.turn, stepByName, props.runStartedAt);
                  const timeLabel =
                    rawTurnTimestamp && props.formatMessageTime
                      ? props.formatMessageTime(rawTurnTimestamp) || null
                      : null;
                  const subtitleParts = [modeLabel, replyCountLabel, statusLabel, timeLabel].filter(
                    (entry): entry is string => Boolean(entry),
                  );

                  return (
                    <View
                      key={`round:${outlineTurn.turn}`}
                      className={cn(
                        "flex-row items-center gap-2.5 bg-grouped-card px-3.5 py-2.5",
                        !isLast && "border-b border-border-subtle",
                      )}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Jump to round ${{ number: index + 1 }}: ${{ summary: promptSummary }}`}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onJumpToTurn(outlineTurn.turn, "prompt");
                          props.onClose();
                        }}
                        className="min-w-0 flex-1 flex-row items-center gap-2.5 py-0.5 active:opacity-70"
                      >
                        <View className="relative size-6 shrink-0 items-center justify-center rounded-full bg-card">
                          <Text className="font-t3-semibold text-xs tabular-nums text-foreground-secondary">
                            {index + 1}
                          </Text>
                          {isRunning ? (
                            <View className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-grouped-card bg-primary" />
                          ) : hasFailed ? (
                            <View className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-grouped-card bg-danger-foreground" />
                          ) : null}
                        </View>

                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            numberOfLines={1}
                            className="font-t3-medium text-sm text-foreground"
                          >
                            {promptSummary}
                          </Text>
                          {subtitleParts.length > 0 ? (
                            <Text
                              numberOfLines={1}
                              className={cn(
                                "text-xs tabular-nums",
                                isRunning
                                  ? "text-primary-text"
                                  : hasFailed
                                    ? "text-danger-foreground"
                                    : "text-foreground-muted",
                              )}
                            >
                              {subtitleParts.join(" · ")}
                            </Text>
                          ) : null}
                        </View>

                        {!hasCompletedSummary ? (
                          <SymbolView
                            name="chevron.right"
                            size={14}
                            tintColorClassName="accent-chevron"
                          />
                        ) : null}
                      </Pressable>

                      {hasCompletedSummary ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Jump to round ${{ number: index + 1 }} summary`}
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              props.onJumpToTurn(outlineTurn.turn, "summary");
                              props.onClose();
                            }}
                            className="shrink-0 flex-row items-center gap-1 rounded-full border border-border-subtle bg-card px-2 py-1 active:opacity-70"
                          >
                            <SymbolView
                              name="doc.text"
                              size={11}
                              tintColorClassName="accent-primary"
                            />
                            <Text className="font-t3-medium text-2xs text-foreground-secondary">
                              {gt({ context: "jump chip to round summary" })`Summary`}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessible={false}
                            importantForAccessibility="no-hide-descendants"
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              props.onJumpToTurn(outlineTurn.turn, "prompt");
                              props.onClose();
                            }}
                            className="shrink-0 py-1 active:opacity-60"
                          >
                            <SymbolView
                              name="chevron.right"
                              size={14}
                              tintColorClassName="accent-chevron"
                            />
                          </Pressable>
                        </>
                      ) : null}
                    </View>
                  );
                })}
              </ListSection>
            )}
          </View>
        ) : (
          <View className="gap-4">
            <ListSection
              title={gt`Active members`}
              footer={props.memberManageDisabledReason ?? undefined}
            >
              {props.activeMembers.map((memberIndex) => {
                const summary = memberSummaries[memberIndex];
                if (!summary) return null;
                const provider = providerForInstance(props.serverConfig, summary.instanceId);
                const account = resolveDiscussionAccountDisplay({
                  instanceId: summary.instanceId,
                  providers: accountProviders,
                  protocolName: summary.name,
                  peerInstanceIds,
                });
                const modelLabel = modelDisplayLabel(props.serverConfig, {
                  instanceId: summary.instanceId,
                  model: summary.model,
                  options: summary.options,
                });
                const memberSubtitle = [account.tag, modelLabel].filter(Boolean).join(" · ");
                const canRemove =
                  props.canManageMembers && props.activeMembers.length > 1 && !props.mutating;

                return (
                  <View
                    key={`active-member:${memberIndex}`}
                    className="flex-row items-center gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
                  >
                    <Pressable
                      accessibilityRole="button"
                      disabled={!props.canEditModels}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onEditMemberModel(memberIndex);
                      }}
                      className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
                    >
                      <View className="size-7 items-center justify-center rounded-full bg-card">
                        {provider ? (
                          <ProviderIcon
                            provider={provider.driver}
                            iconUrl={provider.iconUrl}
                            size={18}
                          />
                        ) : (
                          <SymbolView
                            name="robot"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                          />
                        )}
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-center gap-1.5">
                          <Text
                            numberOfLines={1}
                            className="shrink font-t3-medium text-base text-foreground"
                          >
                            {summary.name}
                          </Text>
                          <Text
                            className={cn(
                              "text-3xs font-t3-medium",
                              summary.status === "running"
                                ? "text-primary-text"
                                : summary.status === "failed"
                                  ? "text-danger-foreground"
                                  : "text-foreground-muted",
                            )}
                          >
                            {statusTextFor(summary.status)}
                          </Text>
                        </View>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {memberSubtitle}
                        </Text>
                      </View>
                      {props.canEditModels ? (
                        <SymbolView
                          name="chevron.right"
                          size={14}
                          tintColorClassName="accent-chevron"
                        />
                      ) : null}
                    </Pressable>

                    {canRemove ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Remove ${{ name: summary.name }}`}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onRemoveMember(memberIndex);
                        }}
                        hitSlop={8}
                        className="size-8 items-center justify-center rounded-full active:opacity-60"
                      >
                        <SymbolView
                          name="xmark.circle"
                          size={18}
                          tintColorClassName="accent-icon-muted"
                        />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}

              {props.canManageMembers ? (
                <ListActionRow
                  icon="person.badge.plus"
                  label={gt`Add member`}
                  disabled={props.mutating}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onAddMember();
                  }}
                />
              ) : null}
            </ListSection>

            {props.removedMembers.length > 0 ? (
              <ListSection title={gt`Removed`}>
                {props.removedMembers.map((memberIndex) => {
                  const member = props.members[memberIndex];
                  if (!member) return null;
                  const provider = providerForInstance(props.serverConfig, member.instanceId);
                  const account = resolveDiscussionAccountDisplay({
                    instanceId: member.instanceId,
                    providers: accountProviders,
                    protocolName: member.name,
                    peerInstanceIds,
                  });
                  const removedSubtitle = [
                    account.tag,
                    modelDisplayLabel(props.serverConfig, member),
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <View
                      key={`removed-member:${memberIndex}`}
                      className="flex-row items-center justify-between gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-3">
                        {provider ? (
                          <ProviderIcon
                            provider={provider.driver}
                            iconUrl={provider.iconUrl}
                            size={18}
                          />
                        ) : (
                          <SymbolView
                            name="robot"
                            size={18}
                            tintColorClassName="accent-icon-subtle"
                          />
                        )}
                        <View className="min-w-0 flex-1">
                          <Text
                            numberOfLines={1}
                            className="font-t3-medium text-sm text-foreground-muted"
                          >
                            {member.name}
                          </Text>
                          <Text numberOfLines={1} className="text-xs text-foreground-tertiary">
                            {removedSubtitle}
                          </Text>
                        </View>
                      </View>
                      <Button
                        tone="secondary"
                        size="compact"
                        label={gt`Restore`}
                        disabled={!props.canManageMembers || props.mutating}
                        onPress={() => props.onRestoreMember(memberIndex)}
                      />
                    </View>
                  );
                })}
              </ListSection>
            ) : null}

            <ListSection
              title={gt`Summary model`}
              footer={gt`Used when summarizing rounds automatically or on demand.`}
            >
              <ListActionRow
                icon="doc.text"
                label={
                  props.summaryModel
                    ? modelDisplayLabel(props.serverConfig, props.summaryModel)
                    : gt`Automatic`
                }
                description={
                  props.summaryModel
                    ? gt`Dedicated summary model`
                    : gt`Uses the latest active speaker in each round`
                }
                disabled={!props.canEditSummaryModel || props.mutating}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onEditSummaryModel();
                }}
              />
              {props.summaryModel && props.canEditSummaryModel ? (
                <ListActionRow
                  icon="arrow.uturn.backward"
                  label={gt`Reset to automatic`}
                  disabled={props.mutating}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onClearSummaryModel();
                  }}
                />
              ) : null}
            </ListSection>
          </View>
        )}
      </ScrollView>
    </Sheet>
  );
}

export interface DiscussionMergeSheetState {
  readonly impl: DiscussionLinkableImplementation;
  readonly label: string;
  readonly operationId: string;
  readonly status: VcsImplementationStatusItem | null;
  readonly refreshing: boolean;
  readonly submitting: boolean;
  readonly aborting: boolean;
  readonly cleaningUp: boolean;
  readonly error: string | null;
  readonly result: VcsMergeBranchResult | null;
  readonly confirmingAbort: DiscussionMergeAbortConfirmation | null;
  readonly worktreeRemoved: boolean;
}

export function DiscussionMergeBranchSheet(props: {
  readonly state: DiscussionMergeSheetState;
  readonly canMergeBranch: boolean;
  readonly canAbortMerge: boolean;
  readonly canRemoveWorktree: boolean;
  readonly onRefreshStatus: () => void;
  readonly onConfirmMerge: () => void;
  readonly onStartAbortConfirm: (targetCheckoutPath: string, operationId: string) => void;
  readonly onCancelAbortConfirm: () => void;
  readonly onConfirmAbort: (targetCheckoutPath: string, operationId: string) => void;
  readonly onRequestCleanupWorktree: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { state } = props;
  const busy = state.submitting || state.aborting || state.cleaningUp;
  const status = state.status;
  const readiness = canConfirmDiscussionImplementationMerge(status);
  const verifiedIncluded = isDiscussionImplementationVerifiedIncluded(status);
  const cleanupReadiness = canConfirmDiscussionWorktreeCleanup(status, {
    isThreadActive: state.impl.status === "implementing" || state.impl.status === "needs_approval",
  });
  const canOfferCleanup =
    !state.worktreeRemoved &&
    props.canRemoveWorktree &&
    Boolean(state.impl.thread?.worktreePath?.trim()) &&
    (state.result?._tag === "merged"
      ? status?.worktreePresent !== false
      : cleanupReadiness.allowed);

  const sourceRef =
    (state.result?._tag === "merged" || state.result?._tag === "conflict"
      ? state.result.sourceRef
      : null) ??
    readiness.sourceRef ??
    state.impl.thread?.branch?.trim() ??
    null;
  const targetRef =
    (state.result?._tag === "merged" || state.result?._tag === "conflict"
      ? state.result.targetRef
      : null) ??
    readiness.targetRef ??
    null;
  const compareTargetLabel = formatCompareTargetDisplayLabel(status?.compareTarget?.refName);
  const verifiedIncludedInMergeTarget = isDiscussionImplementationVerifiedIncludedInMergeTarget(
    status,
    targetRef,
  );
  const includedBranchLabel = compareTargetLabel ?? targetRef;
  const sourceShortOid = formatShortCommitOid(
    (state.result?._tag === "merged" || state.result?._tag === "conflict"
      ? state.result.sourceOid
      : null) ?? readiness.sourceOid,
  );
  const targetShortOid = formatShortCommitOid(
    (state.result?._tag === "merged"
      ? state.result.newTargetOid
      : state.result?._tag === "conflict"
        ? state.result.targetOid
        : null) ?? readiness.targetOid,
  );

  const activeConflict = resolveDiscussionMergeSheetActiveConflict({
    result: state.result,
    status,
  });
  const conflictResult = activeConflict.conflictResult;
  const isConflictView = activeConflict.isConflictView;
  const conflictTargetCheckoutPath = activeConflict.targetCheckoutPath;
  const conflictOperationId = activeConflict.operationId;
  const abortConfirmActive = isDiscussionMergeAbortConfirmationActive({
    confirmingAbort: state.confirmingAbort,
    targetCheckoutPath: conflictTargetCheckoutPath,
    operationId: conflictOperationId,
  });
  const conflictDisplay =
    conflictResult !== null
      ? resolveDiscussionMergeConflictDisplay({
          conflictedPaths: conflictResult.conflictedPaths,
          totalConflictedCount: conflictResult.totalConflictedCount,
          conflictedPathsTruncated: conflictResult.conflictedPathsTruncated,
          conflictedPathsError: conflictResult.conflictedPathsError,
          resolve: m,
        })
      : null;

  return (
    <Sheet title={gt`Merge local branch`} onClose={props.onClose} dismissDisabled={busy}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 20,
          gap: 14,
        }}
      >
        {state.error ? <ErrorBanner message={state.error} /> : null}

        {state.result?._tag === "merged" ? (
          <View className="gap-3">
            <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3">
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name="checkmark.circle.fill"
                  size={16}
                  tintColorClassName="accent-adaptive-emerald-600-400"
                />
                <Text className="font-t3-semibold text-sm text-foreground">
                  {state.result.strategy === "fast_forward"
                    ? gt`Fast-forward merged`
                    : state.result.strategy === "already_up_to_date"
                      ? gt`Already up to date`
                      : gt`Merged locally`}
                </Text>
              </View>
              <Text className="font-mono text-xs text-foreground">
                {`${state.result.sourceRef}${sourceShortOid ? ` (${sourceShortOid})` : ""} → ${state.result.targetRef}${targetShortOid ? ` (${targetShortOid})` : ""}`}
              </Text>
              <Text className="text-2xs leading-relaxed text-foreground-muted">
                <T>
                  Local merge complete. Nothing was pushed to a remote, and your local branch and
                  worktree were kept.
                </T>
              </Text>
            </View>

            {state.worktreeRemoved ? (
              <Text className="px-1 text-xs text-foreground-muted">
                <T>Worktree removed. Local branch kept.</T>
              </Text>
            ) : canOfferCleanup ? (
              <Button
                tone="secondary"
                fullWidth
                icon="folder"
                label={gt`Clean up worktree`}
                loading={state.cleaningUp}
                disabled={busy || state.refreshing}
                onPress={props.onRequestCleanupWorktree}
              />
            ) : null}

            <Button
              tone="primary"
              fullWidth
              label={gt`Done`}
              disabled={busy}
              onPress={props.onClose}
            />
          </View>
        ) : isConflictView ? (
          <View className="gap-3">
            <View className="gap-2 rounded-2xl border border-danger-border bg-danger px-3.5 py-3">
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name="exclamationmark.triangle"
                  size={15}
                  tintColorClassName="accent-danger-foreground"
                />
                <Text className="font-t3-semibold text-sm text-danger-foreground">
                  {gt`Merge conflict preserved`}
                </Text>
              </View>
              {sourceRef && targetRef ? (
                <Text className="font-mono text-xs text-danger-foreground">
                  {`${sourceRef}${sourceShortOid ? ` (${sourceShortOid})` : ""} → ${targetRef}${targetShortOid ? ` (${targetShortOid})` : ""}`}
                </Text>
              ) : null}
              <Text className="text-2xs leading-relaxed text-danger-foreground">
                {conflictTargetCheckoutPath
                  ? gt`Conflict state is preserved in ${{ path: conflictTargetCheckoutPath }}. Resolve the conflicts there, or abort this merge to restore the target checkout.`
                  : gt`Conflict state is preserved in the target checkout. Resolve the conflicts there, or abort this merge to restore the target checkout.`}
              </Text>
            </View>

            {conflictDisplay !== null &&
            (conflictDisplay.paths.length > 0 ||
              conflictDisplay.overflowNote !== null ||
              conflictDisplay.diagnosticError !== null) ? (
              <View className="gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3">
                <Text className="font-t3-semibold text-xs text-foreground-secondary">
                  {conflictDisplay.headerLabel}
                </Text>
                <View className="gap-1">
                  {conflictDisplay.paths.map((filePath) => (
                    <Text
                      key={filePath}
                      numberOfLines={2}
                      className="font-mono text-2xs text-foreground"
                    >
                      {filePath}
                    </Text>
                  ))}
                  {conflictDisplay.overflowNote ? (
                    <Text className="pt-0.5 text-2xs text-foreground-muted">
                      {conflictDisplay.overflowNote}
                    </Text>
                  ) : null}
                  {conflictDisplay.diagnosticError ? (
                    <Text className="pt-0.5 font-mono text-2xs text-warning-foreground">
                      {conflictDisplay.diagnosticError}
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}

            {props.canAbortMerge && conflictTargetCheckoutPath && conflictOperationId ? (
              abortConfirmActive && state.confirmingAbort !== null ? (
                <View className="gap-2.5 rounded-2xl border border-danger-border bg-grouped-card px-3.5 py-3">
                  <Text className="font-t3-semibold text-xs text-foreground">
                    {gt`Abort merge?`}
                  </Text>
                  <Text className="text-2xs leading-relaxed text-foreground-secondary">
                    {gt`Abort the in-progress merge in ${{ path: state.confirmingAbort.targetCheckoutPath }} and restore its previous state? Your implementation branch and worktree will be kept.`}
                  </Text>
                  <View className="flex-row gap-2">
                    <View className="flex-1">
                      <Button
                        tone="secondary"
                        fullWidth
                        label={gt`Cancel`}
                        disabled={busy}
                        onPress={props.onCancelAbortConfirm}
                      />
                    </View>
                    <View className="flex-1">
                      <Button
                        tone="danger"
                        fullWidth
                        icon="arrow.uturn.backward"
                        label={gt`Abort merge`}
                        loading={state.aborting}
                        disabled={busy || state.refreshing}
                        onPress={() => {
                          if (!state.confirmingAbort) return;
                          props.onConfirmAbort(
                            state.confirmingAbort.targetCheckoutPath,
                            state.confirmingAbort.operationId,
                          );
                        }}
                      />
                    </View>
                  </View>
                </View>
              ) : (
                <Button
                  tone="danger"
                  fullWidth
                  icon="arrow.uturn.backward"
                  label={gt`Abort merge`}
                  loading={state.aborting}
                  disabled={busy || state.refreshing}
                  onPress={() =>
                    props.onStartAbortConfirm(conflictTargetCheckoutPath, conflictOperationId)
                  }
                />
              )
            ) : null}

            <Button
              tone="secondary"
              fullWidth
              icon="arrow.clockwise"
              label={gt`Refresh status`}
              loading={state.refreshing}
              disabled={busy || state.refreshing}
              onPress={props.onRefreshStatus}
            />
          </View>
        ) : (
          <View className="gap-3">
            <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3">
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  numberOfLines={1}
                  className="min-w-0 flex-1 font-t3-semibold text-xs text-foreground"
                >
                  {state.label}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Refresh Git status`}
                  disabled={busy || state.refreshing}
                  hitSlop={8}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onRefreshStatus();
                  }}
                  className={cn(
                    "size-7 items-center justify-center rounded-full active:opacity-60",
                    (busy || state.refreshing) && "opacity-45",
                  )}
                >
                  <SymbolView
                    name="arrow.clockwise"
                    size={14}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>
              </View>

              {state.refreshing && status === null ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Checking Git branch status…</T>
                </Text>
              ) : (
                <>
                  <View className="gap-1 rounded-xl border border-border-subtle bg-card px-3 py-2">
                    <Text className="font-mono text-xs text-foreground">
                      {`${sourceRef ?? gt`Unknown branch`}${sourceShortOid ? ` (${sourceShortOid})` : ""} → ${targetRef ?? gt`Unknown target`}${targetShortOid ? ` (${targetShortOid})` : ""}`}
                    </Text>
                    {readiness.targetCheckoutPath ? (
                      <Text numberOfLines={2} className="font-mono text-2xs text-foreground-muted">
                        {gt`Target checkout: ${{ path: readiness.targetCheckoutPath }}`}
                      </Text>
                    ) : null}
                  </View>
                  <Text className="text-2xs leading-relaxed text-foreground-muted">
                    <T>
                      Local merge only. Does not push to any remote and does not delete the branch
                      or worktree.
                    </T>
                  </Text>
                </>
              )}
            </View>

            {verifiedIncluded ? (
              <View className="flex-row items-start gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-2.5">
                <SymbolView
                  name="checkmark.circle"
                  size={14}
                  tintColorClassName="accent-adaptive-emerald-600-400"
                />
                <Text className="flex-1 text-xs leading-relaxed text-foreground-secondary">
                  {includedBranchLabel
                    ? gt`This branch's commits are already included in ${{ target: includedBranchLabel }}.`
                    : gt`This branch's commits are already included in the target branch.`}
                </Text>
              </View>
            ) : null}

            {!verifiedIncludedInMergeTarget &&
            !state.refreshing &&
            !readiness.allowed &&
            readiness.blockReason !== null ? (
              <View className="flex-row items-start gap-2 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                <SymbolView
                  name="exclamationmark.triangle"
                  size={14}
                  tintColorClassName="accent-warning-foreground"
                />
                <Text className="flex-1 text-xs leading-relaxed text-warning-foreground">
                  {formatDiscussionMergeBlockReason({
                    reason: readiness.blockReason,
                    resolve: m,
                  })}
                </Text>
              </View>
            ) : null}

            {!verifiedIncludedInMergeTarget ? (
              <Button
                tone="primary"
                fullWidth
                icon={PullRequestGlyph.merged}
                label={
                  state.submitting
                    ? gt`Merging…`
                    : targetRef
                      ? gt`Merge into ${{ target: targetRef }}`
                      : gt`Merge branch`
                }
                loading={state.submitting}
                disabled={!props.canMergeBranch || !readiness.allowed || state.refreshing || busy}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  props.onConfirmMerge();
                }}
              />
            ) : null}

            {canOfferCleanup ? (
              <Button
                tone="secondary"
                fullWidth
                icon="folder"
                label={gt`Clean up worktree`}
                loading={state.cleaningUp}
                disabled={busy}
                onPress={props.onRequestCleanupWorktree}
              />
            ) : null}

            {!readiness.allowed || state.error !== null ? (
              <Button
                tone="secondary"
                fullWidth
                icon="arrow.clockwise"
                label={gt`Refresh status`}
                loading={state.refreshing}
                disabled={busy}
                onPress={props.onRefreshStatus}
              />
            ) : null}
          </View>
        )}
      </SheetScrollView>
    </Sheet>
  );
}
