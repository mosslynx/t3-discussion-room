import { useAtomValue } from "@effect/atom-react";
import {
  appendMissingStageVerdictBlockers,
  buildDiscussionHandoffSeed,
  canConfirmDiscussionImplementationMerge,
  canConfirmDiscussionWorktreeCleanup,
  canUseDiscussionSwarmToggle,
  clampDiscussionFollowUps,
  deriveDiscussionAutopilotDisplay,
  deriveDiscussionStageReviewDisplay,
  formatDiscussionAutopilotBindingFieldLabel,
  formatDiscussionAutopilotInteractionModeLabel,
  formatDiscussionAutopilotModelOptionsSummary,
  formatDiscussionAutopilotResumeUnrecoverableReason,
  isDiscussionAutopilotOwningStageReviewBanner,
  resolveAutopilotDeliveryCompareBase,
  resolveDiscussionAutopilotContinueTargets,
  resolveDiscussionAutopilotWithSeq,
  stageReviewNeedsOverride,
  stageReviewAcceptance,
  discussionBranchContext,
  discussionBranchSummaries,
  discussionDisplayTitle,
  discussionHandoffBranchWarning,
  discussionIndependentPriorRoundCount,
  discussionInheritedContextCounts,
  discussionInput,
  discussionMembers,
  discussionMentions,
  discussionNextTurn,
  discussionPlainSummary,
  discussionPublicTurnCount,
  discussionQueuedCancelDraftRestore,
  discussionQueuedSummary,
  discussionRunningScopes,
  discussionSendActionMode,
  discussionSources,
  discussionStepEnvironmentId,
  discussionSummaryMarkdown,
  discussionTimeline,
  discussionTurnSummary,
  discussionViewItems,
  formatDiscussionStageReviewReason,
  formatDiscussionStageReviewStage,
  hasDiscussionHandoffText,
  hasDiscussionReviewAfterFailedStageReview,
  isDiscussionAutopilotActive,
  isDiscussionPublicTurn,
  isDiscussionTurnRunning,
  nextDiscussionMemberName,
  resolveDiscussionHandoffBase,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionMemberDelivery,
  resolveDiscussionMemberMemoryEligibility,
  resolveDiscussionPublicTitle,
  resolveDiscussionStageReviewRearmPlan,
  resolveDiscussionStageReviewRerunPlan,
  resolveDiscussionTurnDeliveries,
  resolveNewDiscussionProjects,
  resolveStageReviewReplyProgress,
  shouldShowDiscussionScrollToBottom,
  type DiscussionHandoffSeed,
  type DiscussionLinkableImplementation,
  type DiscussionMemberMemoryEligibility,
  type DiscussionStageReviewRearmPlan,
  type DiscussionStageReviewRerunPlan,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveDiscussionHistoryViewState } from "@t3tools/client-runtime/state/discussion-history";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadStructure,
} from "@t3tools/client-runtime/state/models";
import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { threadErrorText, type ThreadSyncError } from "@t3tools/client-runtime/state/threads";
import { discussionChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  discussionHandoffReferences,
} from "@t3tools/shared/composerContextReferences";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsImplementationStatusItem } from "@t3tools/contracts/git";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  DISCUSSION_PASS,
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_WORKFLOW,
  discussionMessageStep,
  discussionScope,
  indexDiscussionStageReviews,
  isDiscussionArchived,
  isDiscussionPinned,
  isDiscussionValidReplyText,
  resolveDiscussionAiFollowUpConfig,
  resolveDiscussionMemberModels,
  resolveDiscussionRoster,
  resolveDiscussionSummaryModel,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionStageReviewRecord,
  type DiscussionStageReviewRequest,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import {
  StackActions,
  useFocusEffect,
  useNavigation,
  useRoute,
  type StaticScreenProps,
} from "@react-navigation/native";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { msg, part, plural, T, useGT, useMessages, type M } from "gt-react-native";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextInputInstance,
} from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { Toast } from "../../components/ui/Toast";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { prepareTurnAttachments } from "../../lib/attachmentUpload";
import { useHardwareBack } from "../../lib/backHandler";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { buildModelOptions, serverConfigForCwd } from "../../lib/modelOptions";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { uploadComposerAttachmentShared } from "../../state/composer-attachment-uploads";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShell,
  useServerConfigs,
  useVisibleThreadShells,
} from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue, usePaginatedBranches } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  environmentThreads,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { vcsEnvironment } from "../../state/vcs";
import { useWorkspaceState } from "../../state/workspace";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useNewTaskProjectDefaults } from "../threads/use-new-task-project-defaults";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import type {
  DiscussionAudience,
  DiscussionResponseMode,
  DiscussionRoomViewProps,
  DiscussionRouteParams,
} from "./contracts";
import {
  DiscussionComposer,
  type DiscussionComposerPendingApprovalTarget,
  type DiscussionComposerRunningProgress,
} from "./DiscussionComposer";
import {
  applyDiscussionImplementCustomModelOptions,
  applyDiscussionImplementCustomModelSelection,
  applyDiscussionMergeSheetRefreshError,
  applyDiscussionMergeSheetRefreshStart,
  applyDiscussionMergeSheetRefreshSuccess,
  areDraftMentionTargetsStale,
  audienceScopeKey,
  buildDiscussionFeedRows,
  buildDiscussionImplementDefaultBrief,
  buildDiscussionMessagePayload,
  extractDiscussionConversationReferencesFromText,
  type DiscussionConversationReference,
  buildDiscussionProcessToggleOverrides,
  canOfferDiscussionImplementationMergeAction,
  canReopenDiscussion,
  canReviewDiscussionImplementation,
  createDraftMentionPin,
  createInitialComposerRoomState,
  deriveInitialDraftSelections,
  DISCUSSION_WINDOW_STEP_TURNS,
  discussionDestructiveStateSnapshot,
  discussionProcessCollapsedRowKey,
  discussionPromptRowKey,
  discussionReplyRowKey,
  discussionSummaryRowKey,
  expandDiscussionTurnWindowEarlier,
  expandDiscussionTurnWindowNewer,
  filterPendingRequestsForTurn,
  findFeedRowIndexByKey,
  formatAudienceLabel,
  formatDiscussionImplementationLabel,
  formatDiscussionMergeBlockReason,
  formatDiscussionWorktreeCleanupBlockReason,
  formatShortCommitOid,
  hasUnrestorableQueuedPayload,
  insertMemberMention,
  isDestructiveSnapshotUnchanged,
  isDiscussionMergeAbortConfirmationActive,
  isDiscussionRunActiveForArchive,
  latestReplyKeyByThread,
  modelDisplayLabel,
  needsDiscussionTurnLoadForImplement,
  needsHistoricalDiscussionMemberMemory,
  normalizeBaseRefSha,
  providerDisplayNamesMap,
  providerForInstance,
  reconcileComposerRoomState,
  resolveDiscussionCompactStatusPriority,
  resolveDiscussionImplementationInheritedFrom,
  resolveDiscussionImplementationRuntimeMode,
  resolveDiscussionImplementSheetDefaults,
  resolveDiscussionImplementSubmitTransition,
  resolveDiscussionJumpPlan,
  resolveDiscussionMainRoomFocusWindow,
  resolveDiscussionMemberMemoryToggleState,
  resolveDiscussionMergeSheetActiveConflict,
  resolveDiscussionPublicTurns,
  resolveDiscussionRuntimeModeState,
  resolveDiscussionStartBranchOptions,
  resolveDiscussionStartPointSubmission,
  resolveDiscussionTopStrip,
  resolveDiscussionWorktreeStartSubmitGate,
  resolveDiscussionTurnJumpRowKey,
  resolveDiscussionTurnWindow,
  resolveDiscussionTurnWindowForJump,
  resolveDiscussionViewCollapsibleProcesses,
  resolveFirstDiscussionRecipients,
  resolveRuntimeModeTargetSelections,
  resolveSourceThreadBaseRefCwd,
  resolveTurnSummaryTarget,
  sameAudience,
  selectDiscussionImplementationTargetTurn,
  sharedRuntimeModeLimitsInstance,
  shouldRedirectDiscussionToWorkflowRun,
  shouldSuppressDiscussionTopStripForCompactStatus,
  updateDraftMentionPinOnPromptChange,
  type DiscussionComposerRoomState,
  type DiscussionDestructiveSnapshot,
  type DiscussionFeedRow,
  type DiscussionImplementationLaunchNotice,
  type DiscussionImplementFrozenNewPayload,
  type DiscussionImplementPendingLinkRetry,
  type DispatchDiscussionImplementationContinueInput,
  type DiscussionIndependentTabSelection,
  type DiscussionProviderLimitsState,
  type DiscussionTurn,
  type DiscussionTurnWindow,
  type DraftDiscussionMember,
  type DraftMentionPin,
} from "./discussionHelpers";
import {
  abortDiscussionImplementationMerge,
  cancelDiscussionStageReview,
  cleanupDiscussionImplementationWorktree,
  deleteAndUnlinkDiscussionImplementation,
  dispatchDiscussionImplementation,
  fetchDiscussionImplementationStatus,
  mergeDiscussionImplementationBranch,
  pauseDiscussionAutopilot,
  preflightDiscussionAutopilotResume,
  rearmDiscussionStageReview,
  reopenAndStageDiscussionReview,
  rerunDiscussionStageReview,
  resolveDiscussionStageReview,
  resumeDiscussionAutopilot,
  startDiscussionAutopilot,
  stopDiscussionAutopilot,
  unlinkDiscussionImplementation,
  updateDiscussionAutopilotRule,
} from "./discussionImplementationActions";
import {
  DiscussionAutopilotSheet,
  type DiscussionAutopilotDraft,
} from "./DiscussionAutopilotSheet";
import {
  DiscussionImplementSheet,
  type DiscussionImplementDraft,
} from "./DiscussionImplementSheet";
import { DiscussionReferencePickerSheet } from "./DiscussionReferencePickerSheet";
import { newDiscussionDraftKey, validateDiscussionRouteParams } from "./discussionLinking";
import { loadSavedDiscussionLineup, saveDiscussionLineup } from "./discussionPrefs";
import {
  DiscussionMergeBranchSheet,
  DiscussionRoomSheet,
  type DiscussionMergeSheetState,
  type DiscussionRoomSheetTab,
} from "./DiscussionRoomSheet";
import {
  cancelPendingDiscussionModelPicker,
  clearDiscussionModelPickerSessionsForOwner,
  clearRequestedDiscussionFocus,
  clearStagedDiscussionReview,
  fetchFreshDiscussionDetail,
  openDiscussionModelPicker,
  openImplementationThreadRoute,
  openSourceDiscussionRoute,
  readDiscussionDraftsForRun,
  requestDiscussionFocus,
  scheduleDiscussionModelPicker,
  setDiscussionDraftForScope,
  updateDiscussionDraftsForRun,
  useDiscussionActions,
  useDiscussionDraftsForRun,
  useDiscussionImplementationThreads,
  useRequestedDiscussionFocus,
  useStagedDiscussionReview,
} from "./discussionState";
import {
  DiscussionProcessCollapsedRow,
  DiscussionProcessFooterRow,
  DiscussionProcessHeaderRow,
  DiscussionReplyRow,
  DiscussionTurnPromptRow,
  DiscussionTurnSummaryRow,
} from "./DiscussionTurnCard";
import { DiscussionMarkdownLinkProvider } from "./DiscussionMarkdownLinkContext";
import { DiscussionTurnOptionsSheet } from "./DiscussionTurnOptionsSheet";

const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-discussion:empty-thread-structure"),
);
const EMPTY_THREAD_ERROR_ATOM = Atom.make<ThreadSyncError | null>(null).pipe(
  Atom.withLabel("mobile-discussion:empty-thread-error"),
);

const COPY_TOAST_DURATION_MS = 1800;
const NOTICE_TOAST_DURATION_MS = 4500;
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_PROCESS_OVERRIDES: ReadonlyMap<number, boolean> = new Map();
const BRANCH_CONTEXT_RECENT_LIMIT = 3;
const EMPTY_MEMBER_MEMORY_ELIGIBILITY: ReadonlyMap<number, DiscussionMemberMemoryEligibility> =
  new Map();

function LatestTurnReplyApprovalObserver(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly turnId: string | undefined;
  readonly isLatestTurnForThread: boolean;
  readonly replyKey: string;
  readonly onPendingChange: (replyKey: string, hasPending: boolean) => void;
}) {
  const threadRef = scopeThreadRef(props.environmentId, ThreadId.make(props.threadId));
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const quietThread = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef));
  const scoped = filterPendingRequestsForTurn({
    approvals: pending?.approvals ?? [],
    userInputs: pending?.userInputs ?? [],
    turnItems: quietThread?.projection.turnItems,
    runs: quietThread?.projection.runs,
    runtimeRequests: quietThread?.projection.runtimeRequests,
    nodes: quietThread?.projection.nodes,
    turnId: props.turnId,
    isLatestTurnForThread: props.isLatestTurnForThread,
  });
  const hasPending = scoped.approvals.length > 0 || scoped.userInputs.length > 0;
  const { onPendingChange, replyKey } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Propagate active-turn approval state from observed member thread atoms into parent badges.
  useEffect(() => {
    onPendingChange(replyKey, hasPending);
    return () => {
      onPendingChange(replyKey, false);
    };
  }, [hasPending, onPendingChange, replyKey]);

  return null;
}

async function prepareDiscussionPrompt(input: {
  readonly draftKey: string;
  readonly prompt: string;
  readonly environmentId: EnvironmentId;
  readonly currentRunId?: string;
  readonly handoff?: boolean;
  readonly selectedReferences: ReadonlyArray<DiscussionConversationReference>;
  readonly resolve: M;
  readonly onError: (error: string) => void;
}) {
  const { environmentId, resolve } = input;
  const { attachments } = getComposerDraftSnapshot(input.draftKey);
  const text = input.prompt.trim();
  if (!attachments.length && (!text || (input.handoff && !hasDiscussionHandoffText(text))))
    return null;
  const extracted = extractDiscussionConversationReferencesFromText({
    text: text || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    environmentId,
    currentRunId: input.currentRunId,
    selectedReferences: input.selectedReferences,
    readThreadShell: (ref) => appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)),
    readDiscussionTitle: (ref) => serverEnvironment.readCachedDiscussionTitle(ref),
  });
  if (!attachments.length) return extracted;
  const prepared = await Effect.runPromise(
    Effect.result(
      prepareTurnAttachments({
        environmentId,
        attachments,
        supportsImageUploads: true,
        uploadAttachment: (attachment) => uploadComposerAttachmentShared(environmentId, attachment),
      }),
    ),
  );
  if (prepared._tag === "Failure") {
    input.onError(
      errorDisplayMessage(prepared.failure, resolve) ??
        resolve(msg("An attachment could not upload.")),
    );
    return null;
  }
  if (prepared.success.status !== "ready") return null;
  const uploaded = prepared.success.attachments.flatMap((attachment) =>
    "dataUrl" in attachment ? [] : [attachment],
  );
  if (uploaded.length !== attachments.length) {
    input.onError(resolve(msg("An attachment could not upload.")));
    return null;
  }
  return {
    text: extracted.text,
    materials: { ...extracted.materials, attachments: uploaded },
  };
}

function DiscussionNewView(props: {
  readonly draftKey: string;
  readonly environmentId: EnvironmentId;
  readonly projectId?: string;
  readonly initialBaseRef?: string;
  readonly sourceThreadId?: ThreadId;
  readonly handoff?: DiscussionHandoffSeed | undefined;
}) {
  const { handoff } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const composerBottomInset = useComposerBottomInset();
  const composerInputRef = useRef<TextInputInstance | null>(null);
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const rawConfig = useEnvironmentServerConfig(props.environmentId);
  const { environments, state: workspaceState } = useWorkspaceState();
  const canStart = useAtomValue(
    serverEnvironment.startDiscussion.permissionAtom(props.environmentId),
  );
  const startDiscussion = useAtomCommand(serverEnvironment.startDiscussion, {
    label: "discussion start",
    reportFailure: false,
  });
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    label: "discussion update",
    reportFailure: false,
  });

  const ownerKey = `new:${useRoute().key}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear orphaned model picker sessions when leaving the new-discussion setup screen.
  useEffect(() => {
    return () => {
      clearDiscussionModelPickerSessionsForOwner(ownerKey);
    };
  }, [ownerKey]);

  useFocusEffect(
    useCallback(() => {
      return () => {
        cancelPendingDiscussionModelPicker(ownerKey);
      };
    }, [ownerKey]),
  );

  const live = useEnvironmentQuery(
    serverEnvironment.workflowsLive({ environmentId: props.environmentId, input: {} }),
  );
  const discussionAvailable = live.data?.workflows.some(
    (item) => item.name === DISCUSSION_WORKFLOW && item.version === 1,
  );

  const explicitBaseRef = normalizeBaseRefSha(props.initialBaseRef);
  const sourceThreadRef = props.sourceThreadId
    ? scopeThreadRef(props.environmentId, props.sourceThreadId)
    : null;
  const sourceThreadShell = useQuietThreadShell(sourceThreadRef);
  const needsSourceThreadDetail =
    sourceThreadRef !== null &&
    sourceThreadShell === null &&
    (explicitBaseRef === null || !props.projectId);
  const sourceThreadDetail = useAtomValue(
    needsSourceThreadDetail
      ? environmentThreadDetails.quietThreadAtom(sourceThreadRef)
      : EMPTY_THREAD_STRUCTURE_ATOM,
  );
  const rawSourceThreadDetailError = useAtomValue(
    needsSourceThreadDetail
      ? environmentThreadDetails.errorAtom(sourceThreadRef)
      : EMPTY_THREAD_ERROR_ATOM,
  );
  const sourceThreadDetailError =
    rawSourceThreadDetailError === null ? null : threadErrorText(rawSourceThreadDetailError, m);
  const sourceThreadMeta = useEnvironmentQuery(
    !props.projectId &&
      sourceThreadRef !== null &&
      sourceThreadShell === null &&
      sourceThreadDetail === null
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: props.environmentId,
          input: { threadIds: [sourceThreadRef.threadId] },
        })
      : null,
  );
  const sourceProjectId =
    sourceThreadShell?.projectId !== undefined
      ? String(sourceThreadShell.projectId)
      : sourceThreadDetail?.projection.thread.projectId !== undefined
        ? String(sourceThreadDetail.projection.thread.projectId)
        : sourceThreadRef && sourceThreadMeta.data?.[sourceThreadRef.threadId]?.projectId
          ? String(sourceThreadMeta.data[sourceThreadRef.threadId]!.projectId)
          : undefined;
  const sourceThreadWorktreePath =
    sourceThreadShell?.worktreePath ?? sourceThreadDetail?.projection.thread.worktreePath ?? null;
  const requestedProjectId = props.projectId ?? sourceProjectId;
  const hasExplicitTarget = Boolean(props.projectId || props.sourceThreadId);

  const targetEnv = environments.find((env) => env.environmentId === props.environmentId);
  const isResolvingProject =
    workspaceState.isLoadingConnections ||
    workspaceState.hasPendingShellSnapshot ||
    workspaceState.hasSyncingConnectedEnvironment ||
    targetEnv?.connectionState === "connecting" ||
    targetEnv?.connectionState === "reconnecting" ||
    sourceThreadMeta.isPending ||
    (needsSourceThreadDetail &&
      !props.projectId &&
      sourceThreadDetail === null &&
      sourceThreadDetailError === null);

  const explicitProject = requestedProjectId
    ? projects.find(
        (candidate) =>
          candidate.environmentId === props.environmentId &&
          String(candidate.id) === requestedProjectId,
      )
    : undefined;
  const fallbackProject = !hasExplicitTarget
    ? resolveNewDiscussionProjects({
        projects: projects.filter((item) => item.environmentId === props.environmentId),
        serverConfigs,
      })[0]?.project
    : undefined;
  const project = hasExplicitTarget ? (explicitProject ?? null) : (fallbackProject ?? null);
  const explicitProjectMissing = hasExplicitTarget && project === null && !isResolvingProject;

  const isResolvingSourceWorktree =
    needsSourceThreadDetail &&
    sourceThreadDetail === null &&
    sourceThreadDetailError === null &&
    (sourceProjectId === undefined || (project !== null && sourceProjectId === String(project.id)));
  const sourceWorktreeFailed =
    needsSourceThreadDetail &&
    explicitBaseRef === null &&
    sourceThreadDetail === null &&
    sourceThreadDetailError !== null;
  const baseRefCwd = resolveSourceThreadBaseRefCwd({
    project,
    sourceThreadProjectId: sourceProjectId,
    sourceThreadWorktreePath,
  });
  const worktreeStatus = useEnvironmentQuery(
    handoff?.worktreePath && project
      ? vcsEnvironment.status({
          environmentId: props.environmentId,
          input: { cwd: handoff.worktreePath, includeRemote: false, omitWorkingTreeFiles: true },
        })
      : null,
  );
  const worktree = worktreeStatus.error ? null : worktreeStatus.data;
  const useProjectHead =
    !handoff?.worktreePath ||
    (!worktreeStatus.isPending && !normalizeBaseRefSha(worktree?.headSha));
  const vcsStatus = useEnvironmentQuery(
    useProjectHead &&
      explicitBaseRef === null &&
      baseRefCwd &&
      !isResolvingSourceWorktree &&
      !sourceWorktreeFailed
      ? vcsEnvironment.status({
          environmentId: props.environmentId,
          input: {
            cwd: baseRefCwd,
            includeRemote: false,
            omitWorkingTreeFiles: true,
          },
        })
      : null,
  );
  const handoffBase = handoff
    ? resolveDiscussionHandoffBase(handoff, worktree, useProjectHead ? vcsStatus.data : null)
    : null;
  const effectiveBaseRef = sourceWorktreeFailed
    ? null
    : (handoffBase?.baseRef ?? explicitBaseRef ?? normalizeBaseRefSha(vcsStatus.data?.headSha));
  const resolvingBase =
    isResolvingSourceWorktree || worktreeStatus.isPending || vcsStatus.isPending;

  const effectiveCwd = baseRefCwd ?? project?.workspaceRoot ?? null;
  const serverConfig = serverConfigForCwd(rawConfig, effectiveCwd);
  const names = providerDisplayNamesMap(serverConfig?.providers ?? []);
  const defaultSelections = deriveInitialDraftSelections(serverConfig, project?.id ?? null);
  const defaultDraftMembers: ReadonlyArray<DraftDiscussionMember> = defaultSelections.map(
    (selection, index) => ({
      draftId: `default:${index}:${selection.instanceId}:${selection.model}`,
      selection,
    }),
  );

  const lineupScopeKey = `${props.environmentId}:${project?.id ?? ""}`;
  const [loadedSavedLineup, setLoadedSavedLineup] = useState<{
    readonly key: string;
    readonly selections: ReadonlyArray<DraftDiscussionMember>;
    readonly summaryModel: ModelSelection | null;
  } | null>(null);
  const [customDraftMembers, setCustomDraftMembers] =
    useState<ReadonlyArray<DraftDiscussionMember> | null>(
      () =>
        handoff?.selections.map((selection, index) => ({
          draftId: `handoff:${index}`,
          selection,
        })) ?? null,
    );
  const [customSummaryModel, setCustomSummaryModel] = useState<ModelSelection | null | undefined>(
    handoff?.summaryModel,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate the last-used discussion lineup from local preferences once available models resolve.
  useEffect(() => {
    if (handoff || !serverConfig) return;
    const availableModelOptions = buildModelOptions(
      serverConfig,
      null,
      undefined,
      project?.id ?? null,
    );
    if (availableModelOptions.length === 0) return;
    let cancelled = false;
    void loadSavedDiscussionLineup({
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      availableOptions: availableModelOptions,
    }).then((saved) => {
      if (cancelled || !saved) return;
      setLoadedSavedLineup({
        key: lineupScopeKey,
        selections: saved.selections.map((selection, index) => ({
          draftId: `saved:${index}:${selection.instanceId}:${selection.model}`,
          selection,
        })),
        summaryModel: saved.summaryModel,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [handoff, lineupScopeKey, project?.id, props.environmentId, serverConfig]);

  const activeSavedLineup = loadedSavedLineup?.key === lineupScopeKey ? loadedSavedLineup : null;
  const baseDraftMembers = activeSavedLineup?.selections ?? defaultDraftMembers;
  const draftMembers = customDraftMembers ?? baseDraftMembers;
  const selections = draftMembers.map((entry) => entry.selection);
  const previewMembers = discussionMembers(selections, names);
  const draftSummaryModel =
    customSummaryModel !== undefined
      ? customSummaryModel
      : (activeSavedLineup?.summaryModel ?? null);

  const { text: prompt } = useComposerDraft(props.draftKey);
  const [pinnedMention, setPinnedMention] = useState<DraftMentionPin | null>(null);
  const [responseMode, setResponseMode] = useState<DiscussionResponseMode>(
    handoff?.responseMode ?? "free",
  );
  const [followUps, setFollowUps] = useState(handoff?.followUps ?? 3);
  const [autoSummarize, setAutoSummarize] = useState(handoff?.autoSummarize ?? false);
  const [draftAiFollowUpInherit, setDraftAiFollowUpInherit] = useState(true);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    handoff?.runtimeMode ?? "approval-required",
  );
  const [t3Tools, setT3Tools] = useState(handoff?.t3Tools ?? false);
  const [optionsSheetOpen, setOptionsSheetOpen] = useState(false);
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [selectedReferences, setSelectedReferences] = useState<
    ReadonlyArray<DiscussionConversationReference>
  >(() => (handoff ? [handoff.discussion, ...(handoff.thread ? [handoff.thread] : [])] : []));
  const pickerThreadShells = useVisibleThreadShells(referencePickerOpen);
  const pickerDiscussions = useMemo(
    () =>
      (live.data?.runs ?? [])
        .filter((candidate) => candidate.workflow === DISCUSSION_WORKFLOW)
        .map((candidate) => ({
          environmentId: props.environmentId,
          runId: candidate.runId,
          title: candidate.title,
          updatedAt: candidate.updatedAt,
          archived: isDiscussionArchived(candidate),
        })),
    [live.data?.runs, props.environmentId],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef<{ readonly payload: string; readonly id: string } | null>(null);

  useHardwareBack(optionsSheetOpen, () => {
    cancelPendingDiscussionModelPicker(ownerKey);
    setOptionsSheetOpen(false);
    return true;
  });

  const handlePromptChange = (nextPrompt: string) => {
    setComposerDraftText(props.draftKey, nextPrompt);
    setPinnedMention((previousPin) =>
      updateDraftMentionPinOnPromptChange({
        previousPin,
        nextPrompt,
        participants: previewMembers,
        draftMembers,
      }),
    );
  };

  const confirmUpdatedMentions = () => {
    void Haptics.selectionAsync();
    setPinnedMention(createDraftMentionPin(prompt, previewMembers, draftMembers));
  };

  const mentionsStale = areDraftMentionTargetsStale({
    prompt,
    participants: previewMembers,
    draftMembers,
    pinned: pinnedMention,
  });

  const firstRecipientsResult = resolveFirstDiscussionRecipients({
    prompt,
    participants: previewMembers,
    responseMode,
  });

  const allDraftIndices = selections.map((_, index) => index);
  const firstRecipients = firstRecipientsResult.ok
    ? firstRecipientsResult.recipients
    : allDraftIndices;
  const runtimeModeTargets = resolveRuntimeModeTargetSelections({
    responseMode,
    followUps,
    recipients: firstRecipients,
    activeEligible: allDraftIndices,
    selections,
  });
  const limitsInstanceId = sharedRuntimeModeLimitsInstance(runtimeModeTargets);
  const runtimeModeLimits = useEnvironmentQuery(
    limitsInstanceId && effectiveCwd
      ? serverEnvironment.providerRuntimeModeLimits({
          environmentId: props.environmentId,
          input: { instanceId: limitsInstanceId, cwd: effectiveCwd },
        })
      : null,
  );
  const providerLimitsState: DiscussionProviderLimitsState =
    !limitsInstanceId || !effectiveCwd
      ? { status: "idle" }
      : runtimeModeLimits.isPending
        ? { status: "loading" }
        : runtimeModeLimits.error
          ? { status: "error", error: runtimeModeLimits.error }
          : { status: "ready", limits: runtimeModeLimits.data?.limits };
  const runtimeModeState = resolveDiscussionRuntimeModeState({
    requestedMode: runtimeMode,
    selections: runtimeModeTargets,
    serverConfig,
    providerLimitsState,
    resolve: m,
  });
  const effectiveRuntimeMode = runtimeModeState.effectiveMode;

  const openAddModelPicker = () => {
    openDiscussionModelPicker(navigation, {
      ownerKey,
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      cwd: effectiveCwd,
      selectedModel: null,
      runtimeMode: effectiveRuntimeMode,
      onSelectModel: (selection) => {
        setCustomDraftMembers((current) => [
          ...(current ?? baseDraftMembers),
          { draftId: uuidv4(), selection },
        ]);
      },
      onUpdateOptionSelections: () => {},
      onUpdateRuntimeMode: setRuntimeMode,
    });
  };

  const openEditModelPicker = (index: number) => {
    const current = selections[index];
    if (!current) return;
    openDiscussionModelPicker(navigation, {
      ownerKey,
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      cwd: effectiveCwd,
      selectedModel: current,
      runtimeMode: effectiveRuntimeMode,
      onSelectModel: (selection) => {
        setCustomDraftMembers((prev) => {
          const base = prev ?? baseDraftMembers;
          return base.map((item, i) => (i === index ? { ...item, selection } : item));
        });
      },
      onUpdateOptionSelections: (options) => {
        setCustomDraftMembers((prev) => {
          const base = prev ?? baseDraftMembers;
          return base.map((item, i) =>
            i === index ? { ...item, selection: { ...item.selection, options } } : item,
          );
        });
      },
      onUpdateRuntimeMode: setRuntimeMode,
    });
  };

  const openSummaryModelPickerFromSheet = () => {
    setOptionsSheetOpen(false);
    scheduleDiscussionModelPicker(ownerKey, () => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId: props.environmentId,
        projectId: project?.id ?? null,
        cwd: effectiveCwd,
        selectedModel: draftSummaryModel,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => setCustomSummaryModel(selection),
        onUpdateOptionSelections: (options) =>
          setCustomSummaryModel((current) => {
            const base = current !== undefined ? current : draftSummaryModel;
            return base ? { ...base, options } : base;
          }),
      });
    });
  };

  const removeDraftMember = (index: number) => {
    void Haptics.selectionAsync();
    setCustomDraftMembers((prev) => {
      const base = prev ?? baseDraftMembers;
      return base.filter((_, i) => i !== index);
    });
  };

  const retrySourceThreadLoad = () => {
    if (sourceThreadRef) {
      appAtomRegistry.refresh(
        environmentThreads.stateAtom(sourceThreadRef.environmentId, sourceThreadRef.threadId),
      );
    }
    sourceThreadMeta.refresh();
  };

  const disabledReason = !canStart
    ? gt`You do not have permission to start a discussion.`
    : discussionAvailable === false
      ? gt`This server does not support discussions.`
      : project === null
        ? isResolvingProject
          ? gt`Loading project…`
          : hasExplicitTarget
            ? gt`The requested project could not be found in this environment.`
            : gt`Choose a project with Workflows enabled.`
        : sourceWorktreeFailed
          ? gt`Could not load the source thread to determine its Git branch. Retry before starting.`
          : effectiveBaseRef === null
            ? resolvingBase
              ? gt`Reading Git base commit…`
              : gt`Open a Git project with at least one commit.`
            : runtimeModeState.denialReason !== null
              ? runtimeModeState.denialReason
              : selections.length < 2
                ? gt`Add at least two models to start.`
                : mentionsStale
                  ? gt`Mentioned members changed after editing the roster. Review @mentions before sending.`
                  : !firstRecipientsResult.ok
                    ? firstRecipientsResult.reason === "invalid-mention"
                      ? gt`Check the name after @.`
                      : firstRecipientsResult.reason === "independent-needs-two"
                        ? gt`Independent answers need at least two members.`
                        : gt`Add at least two models to start.`
                    : null;

  const handleStart = async () => {
    if (
      busy ||
      !project ||
      sourceWorktreeFailed ||
      !effectiveBaseRef ||
      selections.length < 2 ||
      !canStart ||
      mentionsStale ||
      runtimeModeState.denialReason !== null ||
      !firstRecipientsResult.ok
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    const extracted = await prepareDiscussionPrompt({
      draftKey: props.draftKey,
      prompt,
      handoff: !!handoff,
      environmentId: project.environmentId,
      selectedReferences,
      resolve: m,
      onError: setError,
    });
    if (!extracted) {
      setBusy(false);
      return;
    }
    const { routing } = buildDiscussionMessagePayload({
      question: extracted.text,
      audience: null,
      recipients: firstRecipientsResult.recipients,
      responseMode,
      followUps,
      autoSummarize,
      includeHistory: false,
      runtimeMode: effectiveRuntimeMode,
      t3Tools,
      selections,
      materials: extracted.materials,
    });
    const initial = discussionInput(
      String(project.id),
      effectiveBaseRef,
      extracted.text,
      "chat",
      selections,
      names,
      effectiveRuntimeMode,
      draftSummaryModel,
    );
    if (!initial) {
      setBusy(false);
      setError(gt`Choose at least two available models before starting.`);
      return;
    }

    const discussion = {
      ...initial,
      chat: routing,
      ...(handoffBase ? { handoff: handoffBase.handoff } : {}),
    };
    const payloadKey = JSON.stringify(discussion);
    const idempotencyKey =
      attemptRef.current?.payload === payloadKey ? attemptRef.current.id : uuidv4();
    attemptRef.current = { payload: payloadKey, id: idempotencyKey };

    const result = await startDiscussion({
      environmentId: props.environmentId,
      input: {
        idempotencyKey,
        discussion,
      },
    });
    setBusy(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    attemptRef.current = null;
    clearComposerDraftContent(props.draftKey);
    if (!draftAiFollowUpInherit) {
      void updateDiscussion({
        environmentId: props.environmentId,
        input: {
          runId: result.value.runId,
          turn: 0,
          action: { _tag: "setAiFollowUpConfig", enabled: false },
        },
      });
    }
    void saveDiscussionLineup({
      environmentId: props.environmentId,
      projectId: project.id,
      selections,
      summaryModel: draftSummaryModel,
    });
    navigation.dispatch(
      StackActions.replace("Discussion", {
        environmentId: String(props.environmentId),
        runId: result.value.runId,
      }),
    );
  };

  const gitStatusBannerMessage =
    project === null
      ? isResolvingProject
        ? gt`Connecting to environment…`
        : !hasExplicitTarget
          ? gt`Choose a project with Workflows enabled.`
          : null
      : effectiveBaseRef === null && !sourceWorktreeFailed && !handoff
        ? resolvingBase
          ? gt`Resolving Git base commit…`
          : gt`Requires a Git repository with at least one commit.`
        : null;

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`New discussion`}
        subtitle={project?.title ?? undefined}
        onBackToList={goBack}
      />

      <ScreenContent surface="screen">
        <View className="flex-1">
          {/* Compact tappable Member Pill Row */}
          <View className="border-b border-border-subtle px-3.5 py-2.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              {draftMembers.map((draftMember, index) => {
                const { selection } = draftMember;
                const memberName = previewMembers[index]?.name ?? selection.model;
                const provider = providerForInstance(serverConfig, selection.instanceId);
                return (
                  <View
                    key={draftMember.draftId}
                    className="max-w-full flex-row items-center gap-1 rounded-full border border-border-subtle bg-card py-1 pl-2.5 pr-1.5"
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Edit model for ${{ name: memberName }}`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        openEditModelPicker(index);
                      }}
                      className="min-w-0 shrink flex-row items-center gap-1.5 active:opacity-70"
                    >
                      {provider ? (
                        <ProviderIcon
                          provider={provider.driver}
                          iconUrl={provider.iconUrl}
                          size={14}
                        />
                      ) : (
                        <SymbolView name="robot" size={14} tintColorClassName="accent-icon-muted" />
                      )}
                      <Text
                        numberOfLines={1}
                        className="shrink font-t3-medium text-xs text-foreground"
                      >
                        {memberName}
                      </Text>
                      <Text
                        numberOfLines={1}
                        className="max-w-28 shrink text-2xs text-foreground-muted"
                      >
                        {`· ${modelDisplayLabel(serverConfig, selection)}`}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Remove ${{ name: memberName }}`}
                      hitSlop={6}
                      onPress={() => removeDraftMember(index)}
                      className="size-6 items-center justify-center rounded-full active:opacity-60"
                    >
                      <SymbolView name="xmark" size={11} tintColorClassName="accent-icon-muted" />
                    </Pressable>
                  </View>
                );
              })}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Add model`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  openAddModelPicker();
                }}
                className="flex-row items-center gap-1 rounded-full border border-border bg-subtle px-2.5 py-1.5 active:opacity-70"
              >
                <SymbolView name="plus" size={12} tintColorClassName="accent-icon-muted" />
                <Text className="font-t3-medium text-xs text-foreground-secondary">{gt`Add`}</Text>
              </Pressable>
            </View>
          </View>

          {/* Open canvas */}
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="flex-grow gap-3 px-4 pb-6 pt-4"
          >
            {error ? <ErrorBanner message={error} /> : null}
            {live.error ? <ErrorBanner message={live.error} /> : null}
            {sourceThreadMeta.error ? <ErrorBanner message={sourceThreadMeta.error} /> : null}
            {sourceWorktreeFailed ? (
              <View className="gap-2 rounded-2xl border border-danger-border bg-danger p-3.5">
                <Text className="text-xs text-danger-foreground">
                  {sourceThreadDetailError ||
                    gt`Could not load the source thread to verify its Git branch.`}
                </Text>
                <View className="self-start">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Retry`}
                    onPress={retrySourceThreadLoad}
                  />
                </View>
              </View>
            ) : sourceThreadDetailError ? (
              <ErrorBanner message={sourceThreadDetailError} />
            ) : null}
            {explicitProjectMissing && !sourceThreadMeta.error && !sourceThreadDetailError ? (
              <ErrorBanner
                message={gt`The requested project could not be found in this environment.`}
              />
            ) : null}
            {gitStatusBannerMessage ? (
              <View className="rounded-2xl border border-border-subtle bg-card px-3.5 py-2.5">
                <Text className="text-xs text-foreground-muted">{gitStatusBannerMessage}</Text>
              </View>
            ) : null}
            {mentionsStale ? (
              <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
                  <T>
                    Mentioned members changed after editing the roster. Review @mentions before
                    sending.
                  </T>
                </Text>
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Keep @mentions`}
                  onPress={confirmUpdatedMentions}
                />
              </View>
            ) : null}

            <View className="flex-1 items-center justify-center gap-2 py-8">
              <SymbolView
                name="bubble.left.and.bubble.right"
                size={28}
                tintColorClassName="accent-icon-subtle"
              />
              <EmptyState
                variant="plain"
                title={gt`Start a discussion`}
                detail={gt`Tap any member pill above to switch models, or ask your question below.`}
              />
            </View>
          </ScreenScrollView>

          <KeyboardStickyView offset={{ closed: 0, opened: Math.max(0, composerBottomInset - 8) }}>
            <DiscussionComposer
              environmentId={props.environmentId}
              draftKey={props.draftKey}
              label={gt`Start a discussion`}
              serverConfig={serverConfig}
              recipientSelections={selections.filter((_, i) => firstRecipients.includes(i))}
              readPrompt={() => getComposerDraftSnapshot(props.draftKey).text}
              prompt={prompt}
              onChangePrompt={handlePromptChange}
              placeholder={gt`Ask the room a question…`}
              inputRef={composerInputRef}
              responseMode={responseMode}
              canUseMultiMemberModes
              followUps={followUps}
              autoSummarize={autoSummarize}
              includeHistory={false}
              priorRoundCount={0}
              runtimeMode={effectiveRuntimeMode}
              runtimeModeChoices={runtimeModeState.choices}
              t3Tools={t3Tools}
              onOpenOptions={() => {
                cancelPendingDiscussionModelPicker(ownerKey);
                setOptionsSheetOpen(true);
              }}
              mentionMembers={previewMembers.map((member, index) => {
                const provider = providerForInstance(serverConfig, member.instanceId);
                const account = resolveDiscussionAccountDisplay({
                  instanceId: member.instanceId,
                  providers: serverProvidersToDiscussionAccountEntries(
                    serverConfig?.providers ?? [],
                    serverConfig?.settings.providerInstances,
                  ),
                  protocolName: member.name,
                  peerInstanceIds: previewMembers.map((item) => item.instanceId),
                });
                return {
                  index,
                  name: member.name,
                  accountTag: account.tag,
                  ...(provider
                    ? { provider: { driver: provider.driver, iconUrl: provider.iconUrl } }
                    : {}),
                };
              })}
              allMembers={previewMembers}
              queuedMessage={null}
              canStop={false}
              handoffBase={
                handoffBase && handoff ? { ...handoffBase, running: handoff.running } : null
              }
              selectedReferences={selectedReferences}
              onRemoveReference={(contextId) =>
                setSelectedReferences((current) =>
                  current.filter((item) => item.contextId !== contextId),
                )
              }
              onOpenReferencePicker={() => setReferencePickerOpen(true)}
              busy={busy}
              disabledReason={disabledReason}
              onSend={() => void handleStart()}
              bottomInset={composerBottomInset}
            />
          </KeyboardStickyView>

          {referencePickerOpen ? (
            <DiscussionReferencePickerSheet
              environmentId={props.environmentId}
              threadShells={pickerThreadShells}
              discussions={pickerDiscussions}
              selectedReferences={selectedReferences}
              onChangeReferences={setSelectedReferences}
              onClose={() => setReferencePickerOpen(false)}
            />
          ) : null}

          {optionsSheetOpen ? (
            <DiscussionTurnOptionsSheet
              responseMode={responseMode}
              onChangeResponseMode={setResponseMode}
              canUseMultiMemberModes
              followUps={followUps}
              onChangeFollowUps={(next) => setFollowUps(clampDiscussionFollowUps(next))}
              autoSummarize={autoSummarize}
              onChangeAutoSummarize={setAutoSummarize}
              includeHistory={false}
              onChangeIncludeHistory={() => {}}
              priorRoundCount={0}
              runtimeMode={effectiveRuntimeMode}
              runtimeModeChoices={runtimeModeState.choices}
              onChangeRuntimeMode={setRuntimeMode}
              t3Tools={t3Tools}
              onChangeT3Tools={setT3Tools}
              aiFollowUpInherit={draftAiFollowUpInherit}
              onChangeAiFollowUpInherit={setDraftAiFollowUpInherit}
              showSummaryModelRow
              summaryModel={draftSummaryModel}
              serverConfig={serverConfig}
              canEditSummaryModel
              onEditSummaryModel={openSummaryModelPickerFromSheet}
              onClearSummaryModel={() => setCustomSummaryModel(null)}
              busy={busy}
              onClose={() => setOptionsSheetOpen(false)}
            />
          ) : null}
        </View>
      </ScreenContent>
    </View>
  );
}

export function DiscussionRoomView(props: DiscussionRoomViewProps) {
  const { environmentId, runId } = props;
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const navigation = useNavigation();
  const { panes } = useWorkspacePaneState();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const composerBottomInset = useComposerBottomInset();
  const formatMessageTime = useMessageTimeFormatter();
  const listRef = useRef<LegendListRef>(null);
  const composerInputRef = useRef<TextInputInstance | null>(null);
  const pendingJumpRef = useRef<{
    readonly scopeKey: string;
    readonly rowKey: string;
    readonly turn?: number | undefined;
    readonly target?: "prompt" | "summary" | undefined;
  } | null>(null);
  const listReadyScopeRef = useRef<string | null>(null);
  const pendingScrollToEndScopeRef = useRef<string | null>(null);

  const projects = useProjects();
  const rawConfig = useEnvironmentServerConfig(environmentId);
  const canUpdate = useAtomValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId));
  const canStartDiscussion = useAtomValue(
    serverEnvironment.startDiscussion.permissionAtom(environmentId),
  );
  const canDeleteThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canStartDiscussionImplementation = useAtomValue(
    serverEnvironment.startDiscussionImplementation.permissionAtom(environmentId),
  );
  const canMergeBranch = useAtomValue(vcsEnvironment.mergeBranch.permissionAtom(environmentId));
  const canAbortMerge = useAtomValue(vcsEnvironment.abortMerge.permissionAtom(environmentId));
  const canRemoveWorktree = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(environmentId),
  );
  const canCleanupWorktree = canRemoveWorktree && canDeleteThread;
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    label: "discussion update",
    reportFailure: false,
  });
  const resumeWorkflow = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "discussion resume",
    reportFailure: false,
  });
  const loadEarlierHistory = useAtomCommand(serverEnvironment.loadEarlierDiscussionHistory, {
    label: "discussion load earlier",
    reportFailure: false,
  });
  const ensureDiscussionTurnLoaded = useAtomCommand(serverEnvironment.ensureDiscussionTurnLoaded, {
    label: "discussion ensure turn loaded",
    reportFailure: false,
  });
  const lifecycleActions = useDiscussionActions();

  const detail = useEnvironmentQuery(serverEnvironment.discussionRun({ environmentId, runId }));
  const historyOverlay = useAtomValue(
    serverEnvironment.discussionHistoryOverlay({ environmentId, runId }),
  );
  const refreshDiscussionDetail = () => {
    serverEnvironment.refreshDiscussionRun(appAtomRegistry, { environmentId, runId });
  };
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const data = detail.data;
  const run = data?.run ?? null;
  const input = data?.discussion ?? null;
  const redirectToWorkflowRun = shouldRedirectDiscussionToWorkflowRun(data);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Redirect non-chat workflow runs to WorkflowRun so legacy host-mode discussions reach their publish prompt.
  useEffect(() => {
    if (!redirectToWorkflowRun) return;
    navigation.dispatch(
      StackActions.replace("WorkflowRun", {
        environmentId: String(environmentId),
        runId,
      }),
    );
  }, [environmentId, navigation, redirectToWorkflowRun, runId]);

  const project = input
    ? (projects.find(
        (candidate) =>
          candidate.environmentId === environmentId && String(candidate.id) === input.project,
      ) ?? null)
    : null;
  const projectDefaults = useNewTaskProjectDefaults(project);
  const serverConfig = serverConfigForCwd(rawConfig, project?.workspaceRoot ?? null);
  const names = providerDisplayNamesMap(serverConfig?.providers ?? []);
  const implThreadsById = useDiscussionImplementationThreads(environmentId, data?.steps ?? []);
  const resolvedImplementations = useMemo(
    () =>
      resolveDiscussionLinkableImplementations({
        steps: data?.steps ?? [],
        threadsById: implThreadsById,
      }),
    [data?.steps, implThreadsById],
  );
  const hasLiveImplementation = resolvedImplementations.continueCandidates.length > 0;
  const handoffReferences = discussionHandoffReferences(input);
  const stagedReview = useStagedDiscussionReview(environmentId, runId);
  const requestedFocus = useRequestedDiscussionFocus(environmentId, runId);

  const roster = useMemo(
    () => (input && data ? resolveDiscussionRoster(input.participants, data.steps) : null),
    [input, data],
  );
  const members = useMemo(() => roster?.participants ?? [], [roster]);
  const activeMembers = useMemo(() => roster?.activeMembers ?? [], [roster]);
  const removedMembers = useMemo(() => roster?.removedMembers ?? [], [roster]);
  const removedMemberSet = useMemo(() => new Set(removedMembers), [removedMembers]);

  const timeline = useMemo(
    () => (input && data ? discussionTimeline(input, data.steps, data.discussionHistory) : []),
    [input, data],
  );
  const publicTurns = useMemo(
    () => resolveDiscussionPublicTurns(timeline, members.length),
    [timeline, members.length],
  );
  const publicTurnCount = useMemo(
    () => discussionPublicTurnCount(timeline, data?.discussionHistory),
    [timeline, data?.discussionHistory],
  );
  const sourceById = useMemo(
    () =>
      new Map(discussionSources(timeline, members).map((source) => [source.id, source] as const)),
    [timeline, members],
  );
  const quoteById = useMemo(() => {
    const map = new Map<
      string,
      { readonly member: number; readonly step?: WorkflowStep | undefined }
    >();
    for (const entry of timeline) {
      for (const reply of entry.replies) {
        map.set(reply.name, { member: reply.member, step: reply.step });
      }
    }
    return map;
  }, [timeline]);
  const latest = timeline.at(-1)?.message;
  const turn = discussionNextTurn(data, timeline);
  const latestAllTurn = Math.max(
    timeline.at(-1)?.turn ?? -1,
    (data?.discussionHistory?.totalTurns ?? 0) - 1,
  );
  const ended = run !== null && run.endedAt !== null;
  const allowReopen = canReopenDiscussion(input, run);
  const archived = run !== null && !ended && isDiscussionArchived(run);
  const pinned = run !== null && !ended && !archived && isDiscussionPinned(run);
  const ready =
    run !== null && run.status === "waiting" && run.detail === discussionMessageStep(turn);
  const queuedDiscussion = data?.queuedDiscussion ?? null;

  const runKey = `${environmentId}:${runId}`;
  const ownerKey = `run:${runKey}`;
  const hasChatDetail = Boolean(data && input && !redirectToWorkflowRun);

  const [rawComposerState, setRawComposerState] = useState<DiscussionComposerRoomState>(() =>
    createInitialComposerRoomState({
      runKey,
      hasDetail: hasChatDetail,
      latest,
      memberCount: members.length,
      inputRuntimeMode: input?.runtimeMode,
    }),
  );
  const composerState = reconcileComposerRoomState(rawComposerState, {
    runKey,
    hasDetail: hasChatDetail,
    latest,
    memberCount: members.length,
    inputRuntimeMode: input?.runtimeMode,
  });
  if (composerState !== rawComposerState) {
    setRawComposerState(composerState);
  }

  const audience = composerState.audience;
  const responseMode = composerState.responseMode;
  const followUps = composerState.followUps;
  const autoSummarize = composerState.autoSummarize;
  const includeHistory = composerState.includeHistory;
  const requestedRuntimeMode = composerState.runtimeMode;
  const t3Tools = composerState.t3Tools;

  const setAudience = (next: DiscussionAudience) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, audience: next }));
  const setResponseMode = (next: DiscussionResponseMode) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, responseMode: next }));
  const setFollowUps = (next: number) =>
    setRawComposerState((prev) => ({
      ...prev,
      initializedFromDetail: true,
      followUps: clampDiscussionFollowUps(next),
    }));
  const setAutoSummarize = (next: boolean) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, autoSummarize: next }));
  const setIncludeHistory = (next: boolean) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, includeHistory: next }));
  const setRuntimeMode = (next: RuntimeMode) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, runtimeMode: next }));
  const setT3Tools = (next: boolean) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, t3Tools: next }));

  const draftsByScope = useDiscussionDraftsForRun(environmentId, runId);
  const [pendingMemberModels, setPendingMemberModels] = useState<
    ReadonlyMap<
      number,
      {
        readonly runKey: string;
        readonly id: number;
        readonly value: ModelSelection;
        readonly expectedStepSeq: number;
      }
    >
  >(() => new Map());
  const [pendingAiFollowUpConfig, setPendingAiFollowUpConfig] = useState<{
    readonly runKey: string;
    readonly id: number;
    readonly enabled: boolean;
    readonly expectedStepSeq: number;
  } | null>(null);
  const nextAiFollowUpRequestIdRef = useRef(0);
  const nextMemberModelRequestIdRef = useRef(0);
  const [memberSelectionOverrides, setMemberSelectionOverrides] = useState<
    ReadonlyMap<number, { readonly runKey: string; readonly value: ModelSelection }>
  >(() => new Map());
  const [independentTabByTurn, setIndependentTabByTurn] = useState<
    Readonly<Record<number, DiscussionIndependentTabSelection>>
  >({});
  const [collapsedReplyKeys, setCollapsedReplyKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [activityOpenState, setActivityOpenState] = useState<{
    readonly scopeKey: string;
    readonly keys: ReadonlySet<string>;
  }>(() => ({ scopeKey: "", keys: EMPTY_STRING_SET }));
  const [processOpenOverridesState, setProcessOpenOverridesState] = useState<{
    readonly scopeKey: string;
    readonly overrides: ReadonlyMap<number, boolean>;
  }>(() => ({ scopeKey: "", overrides: EMPTY_PROCESS_OVERRIDES }));
  const [pendingApprovalReplyKeys, setPendingApprovalReplyKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [turnWindowState, setTurnWindowState] = useState<{
    readonly scopeKey: string;
    readonly window: DiscussionTurnWindow | null;
  }>(() => ({ scopeKey: "", window: null }));
  const [openBranchContextScopes, setOpenBranchContextScopes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expandedAllBranchContextScopes, setExpandedAllBranchContextScopes] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [scopeVisitSeq, setScopeVisitSeq] = useState(0);
  const attemptedScopeAutoloadKeysRef = useRef<Set<string>>(new Set());
  const [statusSheetOpen, setStatusSheetOpen] = useState(false);
  const [copyToast, setCopyToast] = useState<{
    readonly id: number;
    readonly message: string;
  } | null>(null);
  const [noticeToast, setNoticeToast] = useState<{
    readonly id: number;
    readonly message: string;
    readonly description?: string | undefined;
    readonly tone: "default" | "warning";
  } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetTab, setSheetTab] = useState<DiscussionRoomSheetTab>("channels");
  const [optionsSheetOpen, setOptionsSheetOpen] = useState(false);
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [selectedReferencesByScope, setSelectedReferencesByScope] = useState<
    Readonly<Record<string, ReadonlyArray<DiscussionConversationReference>>>
  >({});
  const pickerThreadShells = useVisibleThreadShells(referencePickerOpen);
  const pickerDiscussions = useMemo(
    () =>
      (live.data?.runs ?? [])
        .filter((candidate) => candidate.workflow === DISCUSSION_WORKFLOW)
        .map((candidate) => ({
          environmentId,
          runId: candidate.runId,
          title: candidate.title,
          updatedAt: candidate.updatedAt,
          archived: isDiscussionArchived(candidate),
        })),
    [live.data?.runs, environmentId],
  );
  const [rawImplementDraft, setImplementDraft] = useState<DiscussionImplementDraft | null>(null);
  const [implementSheetOpen, setImplementSheetOpen] = useState(false);
  const [loadingImplementTurn, setLoadingImplementTurn] = useState(false);
  const [implementSubmitting, setImplementSubmitting] = useState(false);
  const [implementError, setImplementError] = useState<string | null>(null);
  const [startBranchSearchQuery, setStartBranchSearchQuery] = useState("");
  const debouncedStartBranchSearchQuery = useDebouncedValue(startBranchSearchQuery.trim(), 150);
  const [rawAutopilotDraft, setAutopilotDraft] = useState<DiscussionAutopilotDraft | null>(null);
  const [autopilotSheetOpen, setAutopilotSheetOpen] = useState(false);
  const [autopilotSheetForceNew, setAutopilotSheetForceNew] = useState(false);
  const [autopilotStoppedReplaceId, setAutopilotStoppedReplaceId] = useState<string | null>(null);
  const [autopilotSubmitting, setAutopilotSubmitting] = useState(false);
  const [autopilotError, setAutopilotError] = useState<string | null>(null);
  const [mutatingAutopilot, setMutatingAutopilot] = useState(false);
  const [mergeSheet, setMergeSheet] = useState<DiscussionMergeSheetState | null>(null);
  const mergeSheetRequestSeqRef = useRef(0);
  const [implementPendingLink, setImplementPendingLink] =
    useState<DiscussionImplementPendingLinkRetry | null>(null);
  const [consumedReviewStagedAt, setConsumedReviewStagedAt] = useState<number | null>(null);
  const [consumedFocusToken, setConsumedFocusToken] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [mutatingMembers, setMutatingMembers] = useState(false);
  const [summarizingTurns, setSummarizingTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef<{ readonly payload: string; readonly id: string } | null>(null);
  const [frozenImplementAttempt, setFrozenImplementAttempt] = useState<
    | {
        readonly mode: "new";
        readonly payload: DiscussionImplementFrozenNewPayload;
      }
    | {
        readonly mode: "continue";
        readonly payload: Omit<DispatchDiscussionImplementationContinueInput, "mode" | "resolve">;
      }
    | null
  >(null);
  const [implementContinuePendingLink, setImplementContinuePendingLink] = useState<{
    readonly threadId: ThreadId;
    readonly payload: Omit<DispatchDiscussionImplementationContinueInput, "mode" | "resolve">;
    readonly dirty: boolean;
  } | null>(null);
  const reopenImplementSheetOnFocusRef = useRef(false);
  const reopenAutopilotSheetOnFocusRef = useRef(false);

  const showCopyToast = (message: string) => {
    setCopyToast((previous) => ({ id: (previous?.id ?? 0) + 1, message }));
  };

  const showNoticeToast = (notice: DiscussionImplementationLaunchNotice) => {
    setNoticeToast((previous) => ({
      id: (previous?.id ?? 0) + 1,
      ...notice,
    }));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss the transient copy confirmation toast after a short delay.
  useEffect(() => {
    if (!copyToast) return;
    const timer = setTimeout(() => {
      setCopyToast((current) => (current?.id === copyToast.id ? null : current));
    }, COPY_TOAST_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copyToast]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss transient implementation fallback/link notices after a short delay.
  useEffect(() => {
    if (!noticeToast) return;
    const timer = setTimeout(() => {
      setNoticeToast((current) => (current?.id === noticeToast.id ? null : current));
    }, NOTICE_TOAST_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [noticeToast]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending picker transitions and clear orphaned picker sessions on unmount.
  useEffect(() => {
    return () => {
      clearDiscussionModelPickerSessionsForOwner(ownerKey);
    };
  }, [ownerKey]);

  useFocusEffect(
    useCallback(() => {
      if (reopenImplementSheetOnFocusRef.current) {
        reopenImplementSheetOnFocusRef.current = false;
        setImplementSheetOpen(true);
      }
      if (reopenAutopilotSheetOnFocusRef.current) {
        reopenAutopilotSheetOnFocusRef.current = false;
        setAutopilotSheetOpen(true);
      }
      return () => {
        cancelPendingDiscussionModelPicker(ownerKey);
      };
    }, [ownerKey]),
  );

  useHardwareBack(
    sheetOpen ||
      optionsSheetOpen ||
      referencePickerOpen ||
      implementSheetOpen ||
      autopilotSheetOpen ||
      statusSheetOpen ||
      mergeSheet !== null,
    () => {
      cancelPendingDiscussionModelPicker(ownerKey);
      if (mergeSheet !== null) {
        if (!mergeSheet.submitting && !mergeSheet.aborting && !mergeSheet.cleaningUp) {
          setMergeSheet(null);
        }
      } else if (autopilotSheetOpen) {
        if (!autopilotSubmitting) {
          setAutopilotSheetOpen(false);
        }
      } else if (implementSheetOpen) {
        if (!implementSubmitting) {
          setImplementSheetOpen(false);
        }
      } else if (referencePickerOpen) {
        setReferencePickerOpen(false);
      } else if (statusSheetOpen) {
        setStatusSheetOpen(false);
      } else if (optionsSheetOpen) {
        setOptionsSheetOpen(false);
      } else {
        setSheetOpen(false);
      }
      return true;
    },
  );

  const handlePendingApprovalChange = useCallback((replyKey: string, hasPending: boolean) => {
    setPendingApprovalReplyKeys((previous) => {
      if (previous.has(replyKey) === hasPending) return previous;
      const next = new Set(previous);
      if (hasPending) {
        next.add(replyKey);
      } else {
        next.delete(replyKey);
      }
      return next;
    });
  }, []);

  const selectAudience = (next: DiscussionAudience) => {
    setShowScrollToBottom(false);
    setActivityOpenState({ scopeKey: "", keys: EMPTY_STRING_SET });
    setProcessOpenOverridesState({ scopeKey: "", overrides: EMPTY_PROCESS_OVERRIDES });
    setScopeVisitSeq((prev) => prev + 1);
    if (next !== null) {
      clearStagedDiscussionReview(environmentId, runId);
      cancelPendingDiscussionModelPicker(ownerKey);
      setImplementSheetOpen(false);
      setAutopilotSheetOpen(false);
      setStatusSheetOpen(false);
    }
    setAudience(next);
  };

  if (stagedReview !== null && hasChatDetail && consumedReviewStagedAt !== stagedReview.stagedAt) {
    setConsumedReviewStagedAt(stagedReview.stagedAt);
    setShowScrollToBottom(false);
    setActivityOpenState({ scopeKey: "", keys: EMPTY_STRING_SET });
    setProcessOpenOverridesState({ scopeKey: "", overrides: EMPTY_PROCESS_OVERRIDES });
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, audience: null }));
  }

  if (requestedFocus !== null && hasChatDetail && consumedFocusToken !== requestedFocus.token) {
    setConsumedFocusToken(requestedFocus.token);
    if (!sameAudience(audience, requestedFocus.audience)) {
      setShowScrollToBottom(false);
      setActivityOpenState({ scopeKey: "", keys: EMPTY_STRING_SET });
      setProcessOpenOverridesState({ scopeKey: "", overrides: EMPTY_PROCESS_OVERRIDES });
      setAudience(requestedFocus.audience);
    }
    if (requestedFocus.turn !== undefined && data?.discussionHistory === undefined) {
      const targetScopeKey = `${runKey}:public`;
      const currentWindow =
        turnWindowState.scopeKey === targetScopeKey ? turnWindowState.window : null;
      const nextWindow = resolveDiscussionMainRoomFocusWindow({
        timeline,
        memberCount: members.length,
        targetTurn: requestedFocus.turn,
        currentWindow,
      });
      if (nextWindow !== currentWindow || turnWindowState.scopeKey !== targetScopeKey) {
        setTurnWindowState({ scopeKey: targetScopeKey, window: nextWindow });
      }
    }
  }

  const supportsDiscussionMemberModelUpdates =
    serverConfig?.environment.capabilities.discussionMemberModelUpdates === true;
  const serverMemberModelResolution =
    roster && data ? resolveDiscussionMemberModels(roster.participants, data.steps) : null;
  const serverMemberModelStepSeq = serverMemberModelResolution?.nextStepSeq ?? 0;
  const selections: ReadonlyArray<ModelSelection> = roster
    ? roster.participants.map((participant, index) => {
        const pending = pendingMemberModels.get(index);
        if (
          pending !== undefined &&
          pending.runKey === runKey &&
          serverMemberModelStepSeq < pending.expectedStepSeq
        ) {
          return pending.value;
        }
        const legacyOverride = !supportsDiscussionMemberModelUpdates
          ? memberSelectionOverrides.get(index)
          : undefined;
        if (legacyOverride !== undefined && legacyOverride.runKey === runKey) {
          return legacyOverride.value;
        }
        return (
          serverMemberModelResolution?.selections[index] ?? {
            instanceId: participant.instanceId,
            model: participant.model,
            ...(participant.options ? { options: participant.options } : {}),
          }
        );
      })
    : [];

  const summaryModel =
    input && data
      ? resolveDiscussionSummaryModel(input.summaryModel, data.steps).summaryModel
      : null;

  const scope = audienceScopeKey(audience);
  const draftKey = `${environmentId}:discussion:room:${runId}:${scope}`;
  const viewScopeKey = `${runKey}:${scope}`;
  const activityOpenReplyKeys =
    activityOpenState.scopeKey === viewScopeKey ? activityOpenState.keys : EMPTY_STRING_SET;
  const processOpenOverrides =
    processOpenOverridesState.scopeKey === viewScopeKey
      ? processOpenOverridesState.overrides
      : EMPTY_PROCESS_OVERRIDES;
  const currentPrompt = draftsByScope[scope] ?? "";
  const currentSelectedReferences = selectedReferencesByScope[scope] ?? [];
  const setSelectedReferencesForScope = (
    targetScope: string,
    next: ReadonlyArray<DiscussionConversationReference>,
  ) => {
    setSelectedReferencesByScope((current) => ({ ...current, [targetScope]: next }));
  };
  const setPromptForScope = (targetScope: string, value: string) => {
    setDiscussionDraftForScope(environmentId, runId, targetScope, value);
  };

  const eligible = audience ?? activeMembers;
  const removedInAudience = audience ? audience.filter((index) => removedMemberSet.has(index)) : [];
  const activeEligible = eligible.filter((index) => !removedMemberSet.has(index));
  const canUseMultiMemberModes = eligible.length >= 2;
  const effectiveResponseMode: DiscussionResponseMode =
    !canUseMultiMemberModes && (responseMode === "independent" || responseMode === "free")
      ? "normal"
      : responseMode;

  const scopedTimeline = discussionViewItems(timeline, audience, members.length);
  const historyViewState = resolveDiscussionHistoryViewState(data, historyOverlay, scope);
  // Compute fallback request ownership across the FULL timeline so reused independent threads
  // never render turnId-less requests in two channels at once.
  const latestReplyKeyMap = useMemo(
    () => latestReplyKeyByThread(timeline, environmentId),
    [timeline, environmentId],
  );
  const priorRoundCount = useMemo(
    () => discussionIndependentPriorRoundCount(timeline, data?.discussionHistory),
    [timeline, data?.discussionHistory],
  );
  const runningScopes = useMemo(
    () => discussionRunningScopes(timeline, members.length, !ended, data?.discussionHistory),
    [timeline, members.length, ended, data?.discussionHistory],
  );
  const branches = useMemo(
    () => discussionBranchSummaries(timeline, members.length, data?.discussionHistory),
    [timeline, members.length, data?.discussionHistory],
  );

  const mentioned = discussionMentions(currentPrompt, members);
  const recipients = mentioned && mentioned.length > 0 ? mentioned : activeEligible;

  const runtimeModeTargets = resolveRuntimeModeTargetSelections({
    responseMode: effectiveResponseMode,
    followUps,
    recipients,
    activeEligible,
    selections,
  });
  const limitsInstanceId = sharedRuntimeModeLimitsInstance(runtimeModeTargets);
  const runtimeModeLimits = useEnvironmentQuery(
    limitsInstanceId && project?.workspaceRoot
      ? serverEnvironment.providerRuntimeModeLimits({
          environmentId,
          input: { instanceId: limitsInstanceId, cwd: project.workspaceRoot },
        })
      : null,
  );
  const providerLimitsState: DiscussionProviderLimitsState =
    !limitsInstanceId || !project?.workspaceRoot
      ? { status: "idle" }
      : runtimeModeLimits.isPending
        ? { status: "loading" }
        : runtimeModeLimits.error
          ? { status: "error", error: runtimeModeLimits.error }
          : { status: "ready", limits: runtimeModeLimits.data?.limits };
  const runtimeModeState = resolveDiscussionRuntimeModeState({
    requestedMode: requestedRuntimeMode,
    selections: runtimeModeTargets,
    serverConfig,
    providerLimitsState,
    resolve: m,
  });
  const effectiveRuntimeMode = runtimeModeState.effectiveMode;

  const canStop = run !== null && !ended && !ready && !busy && canUpdate && turn > 0;
  const canResume = Boolean(run && run.status === "paused" && !ended && canUpdate && !run.retired);
  const canMutateQueue = Boolean(run && !ended && run.status !== "paused" && canUpdate && !busy);
  const queueDisabledReason = !canUpdate
    ? gt`You do not have permission to update this discussion.`
    : ended
      ? gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume this discussion before editing the queue.`
        : null;
  const canManageMembers =
    ready && !ended && !busy && queuedDiscussion === null && canUpdate && !mutatingMembers;
  const memberManageDisabledReason = canManageMembers
    ? null
    : ended
      ? gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume the discussion to edit members.`
        : !canUpdate
          ? gt`You do not have permission to update this discussion.`
          : mutatingMembers
            ? gt`Updating members…`
            : gt`Wait for the current round to finish before changing members.`;
  const canEditSummaryModel = !ended && run?.status !== "paused" && canUpdate;
  const canEditModels = !ended && run?.status !== "paused" && canUpdate;
  const supportsDiscussionMemberFork =
    serverConfig?.environment.capabilities.discussionMemberFork === true;
  const supportsDiscussionStageReview =
    serverConfig?.environment.capabilities.discussionStageReview === true;
  const supportsDiscussionStageAutoRevise =
    serverConfig?.environment.capabilities.discussionStageAutoRevise === true;
  const supportsDiscussionStageReviewRerun =
    serverConfig?.environment.capabilities.discussionStageReviewRerun === true;
  const supportsDiscussionAutopilot =
    serverConfig?.environment.capabilities.discussionAutopilot === true;
  const supportsDiscussionAutopilotContinue =
    supportsDiscussionAutopilot &&
    serverConfig?.environment.capabilities.discussionAutopilotContinue === true;
  const autopilotState =
    supportsDiscussionAutopilot && data ? resolveDiscussionAutopilotWithSeq(data.steps) : null;
  const autopilotRecord = autopilotState?.record ?? null;
  const autopilotSeq = autopilotState?.seq ?? null;
  const canMutateAutopilot = Boolean(
    supportsDiscussionAutopilot &&
    run &&
    input?.mode === "chat" &&
    !ended &&
    run.status !== "paused" &&
    canUpdate &&
    canDeleteThread,
  );
  const shouldPreflightAutopilotResume = canMutateAutopilot && autopilotRecord?.status === "paused";
  const autopilotResumePreflightQuery = useEnvironmentQuery(
    shouldPreflightAutopilotResume && run
      ? serverEnvironment.discussionAutopilotResumePreflight({
          environmentId,
          input: { runId: run.runId },
        })
      : null,
  );
  const autopilotResumePreflight =
    shouldPreflightAutopilotResume && autopilotResumePreflightQuery.data
      ? autopilotResumePreflightQuery.data
      : null;
  const previewDraft =
    implementSheetOpen &&
    rawImplementDraft?.mode === "new" &&
    rawImplementDraft.workspaceMode === "worktree"
      ? rawImplementDraft
      : autopilotSheetOpen &&
          rawAutopilotDraft?.workspace === "worktree" &&
          (autopilotSheetForceNew || !isDiscussionAutopilotActive(autopilotRecord)) &&
          !(supportsDiscussionAutopilotContinue && rawAutopilotDraft.targetMode === "continue")
        ? rawAutopilotDraft
        : null;
  const shouldPreviewImplementationStart = Boolean(run && input && previewDraft);
  const requestedBranch = previewDraft?.startBranch ?? null;
  const requestedStartQuery = useEnvironmentQuery(
    shouldPreviewImplementationStart && run && input
      ? serverEnvironment.discussionImplementationStartPoint({
          environmentId,
          input: {
            project: input.project,
            runId: run.runId,
            ...(requestedBranch !== null ? { baseRef: requestedBranch } : {}),
          },
        })
      : null,
  );
  const handoffBranchWarning = discussionHandoffBranchWarning(
    input,
    requestedBranch,
    requestedStartQuery.successResult?.value,
  );
  const useDefaultStart = handoffBranchWarning === "unavailable";
  const defaultStartQuery = useEnvironmentQuery(
    useDefaultStart && run && input
      ? serverEnvironment.discussionImplementationStartPoint({
          environmentId,
          input: { project: input.project, runId: run.runId },
        })
      : null,
  );
  const implementationStartPointQuery = useDefaultStart ? defaultStartQuery : requestedStartQuery;
  const selectedStartBranchForPreview = useDefaultStart ? null : requestedBranch;
  const implementDraft =
    useDefaultStart && implementSheetOpen && rawImplementDraft
      ? { ...rawImplementDraft, startBranch: null }
      : rawImplementDraft;
  const autopilotDraft =
    useDefaultStart && autopilotSheetOpen && rawAutopilotDraft
      ? { ...rawAutopilotDraft, startBranch: null }
      : rawAutopilotDraft;
  const implementationStartPointPreview =
    shouldPreviewImplementationStart && implementationStartPointQuery.data
      ? implementationStartPointQuery.data
      : null;
  const implementationStartPointLoading =
    shouldPreviewImplementationStart && implementationStartPointQuery.isPending;
  const implementationStartPointError =
    shouldPreviewImplementationStart && implementationStartPointQuery.error
      ? implementationStartPointQuery.error
      : null;
  const unfilteredStartBranches = usePaginatedBranches({
    environmentId: shouldPreviewImplementationStart ? environmentId : null,
    cwd: project?.workspaceRoot ?? null,
    query: null,
    refKind: "local",
  });
  const searchedStartBranches = usePaginatedBranches({
    environmentId:
      shouldPreviewImplementationStart && debouncedStartBranchSearchQuery.length > 0
        ? environmentId
        : null,
    cwd: project?.workspaceRoot ?? null,
    query: debouncedStartBranchSearchQuery.length > 0 ? debouncedStartBranchSearchQuery : null,
    refKind: "local",
  });
  const activeStartBranchPages =
    debouncedStartBranchSearchQuery.length > 0 ? searchedStartBranches : unfilteredStartBranches;
  const autopilotDeliveryCompare = autopilotRecord
    ? resolveAutopilotDeliveryCompareBase(autopilotRecord)
    : null;
  const autopilotDeliveredImplementation =
    autopilotRecord?.status === "delivered" && autopilotRecord.activeThreadId
      ? (resolvedImplementations.implementations.find(
          (item) => item.link.threadId === autopilotRecord.activeThreadId,
        ) ?? null)
      : null;
  const canMergeDeliveredAutopilot =
    autopilotDeliveredImplementation !== null &&
    canOfferDiscussionImplementationMergeAction({
      impl: autopilotDeliveredImplementation,
      canMergeBranch,
      hasProjectCwd: Boolean(project?.workspaceRoot),
    });
  const autopilotTargetThreadId =
    autopilotRecord?.activeThreadId ?? autopilotRecord?.implementer.continueThreadId;
  const autopilotTargetShell =
    autopilotTargetThreadId !== undefined
      ? (implThreadsById.get(autopilotTargetThreadId) ?? null)
      : null;
  const autopilotTargetBindingKey =
    shouldPreflightAutopilotResume && autopilotRecord
      ? JSON.stringify([
          autopilotRecord.autopilotId,
          autopilotSeq,
          autopilotTargetThreadId ?? null,
          autopilotTargetShell?.modelSelection ?? null,
          autopilotTargetShell?.runtimeMode ?? null,
          autopilotTargetShell?.interactionMode ?? null,
          autopilotTargetShell?.worktreePath ?? null,
          autopilotTargetShell?.archivedAt ?? null,
          autopilotTargetShell?.deletedAt ?? null,
          autopilotTargetShell?.settledOverride ?? null,
        ])
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes Autopilot resume preflight when the bound implementation thread changes while paused
  useEffect(() => {
    if (!shouldPreflightAutopilotResume || !run || autopilotTargetBindingKey === null) return;
    appAtomRegistry.refresh(
      serverEnvironment.discussionAutopilotResumePreflight({
        environmentId,
        input: { runId: run.runId },
      }),
    );
  }, [autopilotTargetBindingKey, environmentId, run, shouldPreflightAutopilotResume]);
  const autopilotDisplay = deriveDiscussionAutopilotDisplay(autopilotRecord, m, {
    hasPendingDiscussionRequest: pendingApprovalReplyKeys.size > 0,
    resumePreflight: autopilotResumePreflight,
  });
  const autopilotAccountProviders = serverProvidersToDiscussionAccountEntries(
    serverConfig?.providers ?? [],
    serverConfig?.settings.providerInstances,
  );
  const autopilotOwnsStageReviewBanner = (
    stageReview: DiscussionStageReviewRecord | null | undefined,
  ): boolean =>
    supportsDiscussionAutopilot &&
    audience === null &&
    isDiscussionAutopilotOwningStageReviewBanner(autopilotRecord, stageReview);
  const canStopActiveAutopilot = Boolean(
    supportsDiscussionAutopilot &&
    run &&
    input?.mode === "chat" &&
    !ended &&
    canUpdate &&
    canDeleteThread,
  );
  const canConfigureAutopilot = Boolean(
    canMutateAutopilot && audience === null && project !== null,
  );
  const canStartNewAutopilot = Boolean(
    canConfigureAutopilot &&
    (autopilotRecord === null ||
      !isDiscussionAutopilotActive(autopilotRecord) ||
      canStopActiveAutopilot),
  );
  const autopilotEffectiveTargetMode =
    supportsDiscussionAutopilotContinue && autopilotDraft !== null
      ? autopilotDraft.targetMode
      : "new";
  const autopilotContinueCandidate =
    autopilotDraft !== null &&
    autopilotEffectiveTargetMode === "continue" &&
    autopilotDraft.continueThreadId !== null
      ? (resolvedImplementations.continueCandidates.find(
          (item) => item.link.threadId === autopilotDraft.continueThreadId,
        ) ?? null)
      : null;
  const autopilotContinueShell =
    autopilotContinueCandidate !== null
      ? (implThreadsById.get(autopilotContinueCandidate.link.threadId) ?? null)
      : null;
  const autopilotSelectedModel =
    autopilotDraft !== null
      ? autopilotEffectiveTargetMode === "continue"
        ? (autopilotContinueShell?.modelSelection ?? null)
        : (autopilotDraft.customModelSelection ??
          (autopilotDraft.selectedMemberIndex !== null
            ? (selections[autopilotDraft.selectedMemberIndex] ?? null)
            : null))
      : null;
  const autopilotRuntimeLimits = useEnvironmentQuery(
    autopilotSheetOpen && autopilotSelectedModel && project?.workspaceRoot
      ? serverEnvironment.providerRuntimeModeLimits({
          environmentId,
          input: { instanceId: autopilotSelectedModel.instanceId, cwd: project.workspaceRoot },
        })
      : null,
  );
  const autopilotProviderLimitsState: DiscussionProviderLimitsState =
    !autopilotSheetOpen || !autopilotSelectedModel || !project?.workspaceRoot
      ? { status: "idle" }
      : autopilotRuntimeLimits.isPending
        ? { status: "loading" }
        : autopilotRuntimeLimits.error
          ? { status: "error", error: autopilotRuntimeLimits.error }
          : { status: "ready", limits: autopilotRuntimeLimits.data?.limits };
  const autopilotRuntimeModeState = resolveDiscussionRuntimeModeState({
    requestedMode:
      autopilotEffectiveTargetMode === "continue" && autopilotContinueShell !== null
        ? autopilotContinueShell.runtimeMode
        : (autopilotDraft?.runtimeMode ?? effectiveRuntimeMode),
    selections: autopilotSelectedModel ? [autopilotSelectedModel] : [],
    serverConfig,
    providerLimitsState: autopilotProviderLimitsState,
    resolve: m,
  });
  const formatAutopilotBindingChangeLines = (
    preflight: typeof autopilotResumePreflight,
  ): ReadonlyArray<string> => {
    if (!preflight || preflight._tag !== "reauthorize") return [];
    const { previousBinding, currentBinding, changedFields } = preflight;
    const formatRuntimeLabel = (mode: RuntimeMode) => {
      const choice = autopilotRuntimeModeState.choices.find((item) => item.mode === mode);
      return choice ? m(choice.label) : mode;
    };
    return changedFields.map((field) => {
      const label = formatDiscussionAutopilotBindingFieldLabel(field, m);
      switch (field) {
        case "instance": {
          const prev = resolveDiscussionAccountDisplay({
            instanceId: previousBinding.modelSelection.instanceId,
            providers: autopilotAccountProviders,
          }).fullLabel;
          const next = resolveDiscussionAccountDisplay({
            instanceId: currentBinding.modelSelection.instanceId,
            providers: autopilotAccountProviders,
          }).fullLabel;
          return `${label}: ${prev} → ${next}`;
        }
        case "model":
          return `${label}: ${modelDisplayLabel(serverConfig, previousBinding.modelSelection)} → ${modelDisplayLabel(serverConfig, currentBinding.modelSelection)}`;
        case "modelOptions":
          return `${label}: ${formatDiscussionAutopilotModelOptionsSummary(previousBinding.modelSelection.options, m)} → ${formatDiscussionAutopilotModelOptionsSummary(currentBinding.modelSelection.options, m)}`;
        case "runtimeMode":
          return `${label}: ${formatRuntimeLabel(previousBinding.runtimeMode)} → ${formatRuntimeLabel(currentBinding.runtimeMode)}`;
        case "interactionMode":
          return `${label}: ${formatDiscussionAutopilotInteractionModeLabel(previousBinding.interactionMode, m)} → ${formatDiscussionAutopilotInteractionModeLabel(currentBinding.interactionMode, m)}`;
      }
    });
  };
  const autopilotBindingChangeLines = formatAutopilotBindingChangeLines(autopilotResumePreflight);
  const stageReviewIndex = data ? indexDiscussionStageReviews(data.steps) : null;
  const deliveriesByTurn = data ? resolveDiscussionTurnDeliveries(data.steps) : null;
  const activeStageReview = stageReviewIndex?.active ?? null;
  const activeStageReviewProgress =
    activeStageReview?.status === "reviewing" &&
    activeStageReview.reviewTurn !== undefined &&
    data !== null &&
    data !== undefined
      ? resolveStageReviewReplyProgress(
          data.steps,
          activeStageReview.reviewTurn,
          activeMembers.length,
          activeStageReview.reviewId,
        )
      : null;
  const activeStageReviewDisplay = activeStageReview
    ? deriveDiscussionStageReviewDisplay({
        record: activeStageReview,
        progress: activeStageReviewProgress,
        hasSummary:
          activeStageReview.reviewTurn !== undefined && data !== null && data !== undefined
            ? discussionTurnSummary(data.steps, activeStageReview.reviewTurn).status === "completed"
            : false,
        resolve: m,
      })
    : null;
  const acceptLabel =
    activeStageReview && stageReviewNeedsOverride(activeStageReview)
      ? gt`Accept anyway`
      : gt`Accept`;
  const latestFailedStageReview =
    stageReviewIndex?.latestRecoverable &&
    data &&
    !hasDiscussionReviewAfterFailedStageReview(
      data.steps,
      stageReviewIndex.latestRecoverable.threadId,
      stageReviewIndex.latestRecoverable,
    )
      ? stageReviewIndex.latestRecoverable
      : null;
  const failedStageReviewThread = latestFailedStageReview
    ? (implThreadsById.get(latestFailedStageReview.threadId) ?? null)
    : null;
  const failedStageReviewWorking = failedStageReviewThread
    ? threadRuntimeIsActive(failedStageReviewThread.runtime)
    : false;
  const failedStageReviewRerunPlan =
    !activeStageReview && latestFailedStageReview && run && data
      ? resolveDiscussionStageReviewRerunPlan({
          record: latestFailedStageReview,
          steps: data.steps,
          isWorking: failedStageReviewWorking,
          latestRunId: failedStageReviewThread?.latestRun?.runId,
          discussionEnded: ended,
          discussionPaused: run.status === "paused",
          discussionArchived: archived,
          hasBlockingStageReview: false,
          supportsStageReviewRerun: supportsDiscussionStageReviewRerun,
          resolve: m,
        })
      : null;
  const failedStageReviewRearmPlan =
    !activeStageReview && !failedStageReviewRerunPlan && latestFailedStageReview && run && data
      ? resolveDiscussionStageReviewRearmPlan({
          record: latestFailedStageReview,
          steps: data.steps,
          isWorking: failedStageReviewWorking,
          latestRunId: failedStageReviewThread?.latestRun?.runId,
          discussionEnded: ended,
          discussionPaused: run.status === "paused",
          discussionArchived: archived,
          hasBlockingStageReview: false,
          supportsStageReview: supportsDiscussionStageReview,
          supportsAutoRevise: supportsDiscussionStageAutoRevise,
          resolve: m,
        })
      : null;
  const stageReviewsByTurn =
    stageReviewIndex?.byTurn ?? new Map<number, ReadonlyArray<DiscussionStageReviewRecord>>();
  const [mutatingStageReview, setMutatingStageReview] = useState(false);
  const canImplement = Boolean(
    run &&
    input?.mode === "chat" &&
    audience === null &&
    !ended &&
    (supportsDiscussionMemberFork ? canStartDiscussionImplementation : canUpdate) &&
    project !== null &&
    publicTurnCount > 0,
  );
  const implementVcsStatus = useEnvironmentQuery(
    implementSheetOpen && project?.workspaceRoot
      ? vcsEnvironment.status({
          environmentId,
          input: {
            cwd: project.workspaceRoot,
            includeRemote: false,
            omitWorkingTreeFiles: true,
          },
        })
      : null,
  );
  const hasAttachedVcsBranch = Boolean(implementVcsStatus.data?.refName?.trim());
  const isWorkspaceDetached =
    (implementationStartPointPreview?.source === "workspace_head" &&
      implementationStartPointPreview.isDetached) ||
    (!hasAttachedVcsBranch &&
      unfilteredStartBranches.data !== null &&
      unfilteredStartBranches.refs.some((branch) => !branch.isRemote) &&
      !unfilteredStartBranches.refs.some((branch) => !branch.isRemote && branch.current));
  const resolvedUnfilteredStartBranches = resolveDiscussionStartBranchOptions({
    refs: unfilteredStartBranches.refs,
    currentWorkspaceBranch: isWorkspaceDetached
      ? null
      : implementationStartPointPreview?.source === "workspace_head"
        ? implementationStartPointPreview.branch
        : (implementVcsStatus.data?.refName ?? null),
    isDetached: isWorkspaceDetached,
    defaultBranch: implementationStartPointPreview?.defaultBranch ?? null,
    selectedStartBranch: selectedStartBranchForPreview,
  });
  const resolvedStartBranches =
    debouncedStartBranchSearchQuery.length > 0
      ? resolveDiscussionStartBranchOptions({
          refs: searchedStartBranches.refs,
          currentWorkspaceBranch: resolvedUnfilteredStartBranches.currentBranch,
          isDetached: isWorkspaceDetached,
          defaultBranch: implementationStartPointPreview?.defaultBranch ?? null,
        })
      : resolvedUnfilteredStartBranches;
  const startBranchLoading =
    shouldPreviewImplementationStart &&
    unfilteredStartBranches.isPending &&
    resolvedUnfilteredStartBranches.options.length === 0;
  const startBranchSearching =
    shouldPreviewImplementationStart &&
    (startBranchSearchQuery.trim() !== debouncedStartBranchSearchQuery ||
      (debouncedStartBranchSearchQuery.length > 0 && searchedStartBranches.isPending));
  const hasMoreStartBranches = activeStartBranchPages.data?.nextCursor != null;
  const startBranchTotalCount =
    debouncedStartBranchSearchQuery.length > 0
      ? (searchedStartBranches.data?.totalCount ?? resolvedStartBranches.options.length)
      : (unfilteredStartBranches.data?.totalCount ??
        resolvedUnfilteredStartBranches.options.length);
  const shouldFetchImplementMemberMemory = Boolean(
    implementSheetOpen &&
    implementDraft !== null &&
    run !== null &&
    supportsDiscussionMemberFork &&
    needsHistoricalDiscussionMemberMemory({
      discussionHistory: data?.discussionHistory,
      throughTurn: implementDraft.turn,
    }),
  );
  const implementMemberMemoryQuery = useEnvironmentQuery(
    shouldFetchImplementMemberMemory && run && implementDraft !== null
      ? serverEnvironment.discussionMemberMemory({
          environmentId,
          runId: run.runId,
          throughTurn: implementDraft.turn,
        })
      : null,
  );
  const implementMemberMemoryLoading =
    shouldFetchImplementMemberMemory &&
    (implementMemberMemoryQuery.isPending ||
      (!implementMemberMemoryQuery.isSuccess && implementMemberMemoryQuery.error === null));
  const implementMemberMemoryError =
    shouldFetchImplementMemberMemory && !implementMemberMemoryQuery.isPending
      ? implementMemberMemoryQuery.error
      : null;
  const implementMemberMemoryEligibility =
    implementDraft !== null && input && data
      ? implementMemberMemoryQuery.data &&
        implementMemberMemoryQuery.data.discussionHistory === undefined
        ? resolveDiscussionMemberMemoryEligibility(input, implementMemberMemoryQuery.data.steps, {
            throughTurn: implementDraft.turn,
          })
        : resolveDiscussionMemberMemoryEligibility(input, data.steps, {
            throughTurn: implementDraft.turn,
            discussionHistory: data.discussionHistory,
            ...(implementMemberMemoryQuery.data?.discussionHistory?.memberMemoryThreads !==
            undefined
              ? {
                  memberMemoryThreads:
                    implementMemberMemoryQuery.data.discussionHistory.memberMemoryThreads,
                }
              : {}),
          })
      : EMPTY_MEMBER_MEMORY_ELIGIBILITY;
  const canStageReview = Boolean(run && input?.mode === "chat" && !ended && canUpdate);
  const canReopenForReview = Boolean(run && ended && allowReopen && canUpdate);

  const composerDisabledReason = !canUpdate
    ? gt`You do not have permission to update this discussion.`
    : ended
      ? allowReopen
        ? gt`Reopen this discussion to continue messaging.`
        : gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume this discussion before sending a message.`
        : removedInAudience.length > 0
          ? gt`Restore the removed member above to message this channel.`
          : runtimeModeState.denialReason !== null
            ? runtimeModeState.denialReason
            : mentioned === null
              ? gt`Check the name after @.`
              : recipients.some((index) => !activeEligible.includes(index))
                ? gt`Mentioned member is not in this channel.`
                : effectiveResponseMode === "independent" && recipients.length < 2
                  ? gt`Independent answers need at least two members.`
                  : recipients.length === 0
                    ? gt`No active members available in this channel.`
                    : null;

  const stepByName = useMemo(
    () => new Map((data?.steps ?? []).map((step) => [step.name, step])),
    [data?.steps],
  );
  const latestScopedTurnItem = scopedTimeline.at(-1) ?? null;
  const latestScopedSummary = latestScopedTurnItem
    ? discussionTurnSummary(data?.steps ?? [], latestScopedTurnItem.turn, stepByName)
    : null;
  const latestScopedRunning =
    latestScopedTurnItem !== null && run !== null
      ? isDiscussionTurnRunning({
          turn: latestScopedTurnItem.turn,
          message: latestScopedTurnItem.message,
          replies: latestScopedTurnItem.replies,
          stepNames: stepByName,
          summaryStatus: latestScopedSummary?.status ?? null,
          latestAllTurn,
          runEnded: ended,
          runStatus: run.status,
        })
      : false;
  const latestScopedHasReplies =
    latestScopedTurnItem?.replies.some(
      ({ step }) =>
        step?.status === "completed" &&
        typeof step.result === "string" &&
        step.result.trim().length > 0 &&
        step.result.trim() !== DISCUSSION_PASS,
    ) ?? false;
  const latestSummaryTarget = latestScopedTurnItem
    ? resolveTurnSummaryTarget({
        turnItem: latestScopedTurnItem,
        members,
        removedMembers: removedMemberSet,
        summaryModel,
      })
    : ({ canSummarize: false, memberIndex: undefined } as const);
  const canSummarizeAnyTurn = Boolean(run && !ended && run.status !== "paused" && canUpdate);
  const canSummarizeLatest =
    canSummarizeAnyTurn &&
    latestScopedTurnItem !== null &&
    !latestScopedRunning &&
    latestScopedHasReplies &&
    latestSummaryTarget.canSummarize &&
    !summarizingTurns.has(latestScopedTurnItem.turn);

  // Observe thread approval requests ONLY for the latest/active turn's 2–5 members (never historical turns).
  const observedLatestReplies: Array<{
    readonly replyKey: string;
    readonly replyName: string;
    readonly rowKey: string;
    readonly turn: number;
    readonly memberIndex: number;
    readonly memberName: string;
    readonly stepEnvironmentId: EnvironmentId;
    readonly threadId: string;
    readonly turnId: string | undefined;
    readonly isLatestTurnForThread: boolean;
  }> = [];
  if (!ended && latestScopedTurnItem !== null) {
    const candidateByMember = new Map<number, DiscussionTurn["replies"][number]>();
    for (const reply of latestScopedTurnItem.replies) {
      if (!reply.step?.threadId) continue;
      const existing = candidateByMember.get(reply.member);
      if (!existing || reply.step.status === "running" || existing.step?.status !== "running") {
        candidateByMember.set(reply.member, reply);
      }
    }
    for (const [memberIndex, reply] of candidateByMember) {
      const step = reply.step;
      if (!step?.threadId) continue;
      const stepEnvironmentId = discussionStepEnvironmentId(step.environmentId, environmentId);
      const stepThreadKey = `${stepEnvironmentId}:${step.threadId}`;
      const isLatestTurnForThread = latestReplyKeyMap.get(stepThreadKey) === reply.name;
      const rowKey = discussionReplyRowKey(latestScopedTurnItem.turn, reply.name);
      observedLatestReplies.push({
        replyKey: rowKey,
        replyName: reply.name,
        rowKey,
        turn: latestScopedTurnItem.turn,
        memberIndex,
        memberName: members[memberIndex]?.name ?? gt`Member ${{ index: memberIndex + 1 }}`,
        stepEnvironmentId,
        threadId: step.threadId,
        turnId: step.turnId,
        isLatestTurnForThread,
      });
    }
  }

  const activePendingObserved = observedLatestReplies.filter((entry) =>
    pendingApprovalReplyKeys.has(entry.replyKey),
  );
  const pendingMemberIndicesForLatestTurn = new Set(
    activePendingObserved.map((entry) => entry.memberIndex),
  );
  const pendingReplyNamesForLatestTurn = new Set(
    activePendingObserved.map((entry) => entry.replyName),
  );
  const pendingMembersByTurn =
    latestScopedTurnItem !== null && pendingMemberIndicesForLatestTurn.size > 0
      ? new Map<number, ReadonlySet<number>>([
          [latestScopedTurnItem.turn, pendingMemberIndicesForLatestTurn],
        ])
      : undefined;
  const firstPendingObserved = activePendingObserved[0] ?? null;
  const pendingApprovalTarget: DiscussionComposerPendingApprovalTarget | null = firstPendingObserved
    ? {
        memberName: firstPendingObserved.memberName,
        rowKey: firstPendingObserved.rowKey,
        turn: firstPendingObserved.turn,
        memberIndex: firstPendingObserved.memberIndex,
      }
    : null;

  let runningProgress: DiscussionComposerRunningProgress | null = null;
  if (latestScopedTurnItem !== null && latestScopedRunning) {
    const roundMembers = new Set(latestScopedTurnItem.replies.map((reply) => reply.member));
    const runningMembers = new Set(
      latestScopedTurnItem.replies
        .filter((reply) => reply.step?.status === "running")
        .map((reply) => reply.member),
    );
    runningProgress = {
      activeCount: runningMembers.size,
      totalCount:
        roundMembers.size > 0 ? roundMembers.size : latestScopedTurnItem.message.recipients.length,
      summarizing: latestScopedSummary?.status === "running",
    };
  }

  const collapsibleProcessState = resolveDiscussionViewCollapsibleProcesses({
    turns: scopedTimeline,
    steps: data?.steps,
    stepByName,
    latestAllTurn,
    runEnded: ended,
    runStatus: run?.status ?? "waiting",
    processOpenOverrides,
  });

  const activeTurnWindow =
    turnWindowState.scopeKey === viewScopeKey ? turnWindowState.window : null;
  const resolvedWindow = resolveDiscussionTurnWindow(scopedTimeline.length, activeTurnWindow);
  const windowedTurns = historyViewState.hasBoundedHistory
    ? scopedTimeline
    : scopedTimeline.slice(resolvedWindow.startIndex, resolvedWindow.endIndex);
  const effectiveIsAtLatest = historyViewState.hasBoundedHistory ? true : resolvedWindow.isAtLatest;
  const effectiveHasMoreEarlier = historyViewState.hasBoundedHistory
    ? historyViewState.hasMoreEarlier
    : resolvedWindow.hiddenEarlierCount > 0;
  const effectiveHiddenEarlierCount = historyViewState.hasBoundedHistory
    ? historyViewState.unloadedEarlierCount
    : resolvedWindow.hiddenEarlierCount;
  const effectiveHiddenNewerCount = historyViewState.hasBoundedHistory
    ? 0
    : resolvedWindow.hiddenNewerCount;

  const branchContext = discussionBranchContext(timeline, audience);
  const inheritedContextCounts = discussionInheritedContextCounts(
    timeline,
    audience,
    data?.discussionHistory,
  );
  const totalPublicContextCount = inheritedContextCounts.publicCount;
  const totalIndependentContextCount = inheritedContextCounts.independentCount;
  const totalBranchContextCount = inheritedContextCounts.total;
  const unloadedBranchContextCount = inheritedContextCounts.unloadedTotal;
  const isBranchContextOpen =
    audience !== null && totalBranchContextCount > 0 && openBranchContextScopes.has(viewScopeKey);
  const isAllBranchContextExpanded = expandedAllBranchContextScopes.has(viewScopeKey);
  const hiddenLocalBranchContextCount =
    !isAllBranchContextExpanded && branchContext.length > BRANCH_CONTEXT_RECENT_LIMIT
      ? branchContext.length - BRANCH_CONTEXT_RECENT_LIMIT
      : 0;
  const visibleBranchContext =
    hiddenLocalBranchContextCount > 0
      ? branchContext.slice(-BRANCH_CONTEXT_RECENT_LIMIT)
      : branchContext;
  const remainingEarlierBranchContextCount =
    hiddenLocalBranchContextCount + unloadedBranchContextCount;

  const feedRows = buildDiscussionFeedRows({
    turns: windowedTurns,
    members,
    steps: data?.steps,
    stepByName,
    latestAllTurn,
    runEnded: ended,
    runStatus: run?.status ?? "waiting",
    processOpenOverrides,
    independentTabByTurn,
    pendingMembersByTurn,
    shouldIncludeSummary: (turnItem) => {
      const summaryState = discussionTurnSummary(data?.steps ?? [], turnItem.turn, stepByName);
      if (summaryState.status !== null) return true;
      if ((resolvedImplementations.byTurn.get(turnItem.turn)?.length ?? 0) > 0) return true;
      const turnRunning = isDiscussionTurnRunning({
        turn: turnItem.turn,
        message: turnItem.message,
        replies: turnItem.replies,
        stepNames: stepByName,
        summaryStatus: null,
        latestAllTurn,
        runEnded: ended,
        runStatus: run?.status ?? "waiting",
      });
      if (turnRunning) return false;
      const hasCompletedReply = turnItem.replies.some(
        ({ step }) =>
          step?.status === "completed" &&
          typeof step.result === "string" &&
          step.result.trim().length > 0 &&
          step.result.trim() !== DISCUSSION_PASS,
      );
      if (!hasCompletedReply) return false;
      if (canImplement && isDiscussionPublicTurn(turnItem.message, members.length)) return true;
      if (!canSummarizeAnyTurn) return false;
      return resolveTurnSummaryTarget({
        turnItem,
        members,
        removedMembers: removedMemberSet,
        summaryModel,
      }).canSummarize;
    },
  });

  const flushPendingScroll = (snapshot: {
    readonly viewScopeKey: string;
    readonly effectiveIsAtLatest: boolean;
    readonly feedRows: ReadonlyArray<DiscussionFeedRow>;
  }) => {
    if (listReadyScopeRef.current !== snapshot.viewScopeKey) return;
    if (
      pendingScrollToEndScopeRef.current === snapshot.viewScopeKey &&
      snapshot.effectiveIsAtLatest &&
      snapshot.feedRows.length > 0
    ) {
      pendingScrollToEndScopeRef.current = null;
      void listRef.current?.scrollToEnd({ animated: false });
      return;
    }
    const pending = pendingJumpRef.current;
    if (pending === null) return;
    if (pending.scopeKey !== snapshot.viewScopeKey) {
      pendingJumpRef.current = null;
      return;
    }
    const resolvedKey =
      pending.turn !== undefined && pending.target !== undefined
        ? resolveDiscussionTurnJumpRowKey({
            rows: snapshot.feedRows,
            turn: pending.turn,
            target: pending.target,
          })
        : pending.rowKey;
    const index = findFeedRowIndexByKey(snapshot.feedRows, resolvedKey);
    if (index < 0 || index >= snapshot.feedRows.length) return;
    pendingJumpRef.current = null;
    void listRef.current?.scrollToIndex({ index, animated: true, viewOffset: 8 });
  };
  const flushPendingScrollEffect = useEffectEvent(
    (snapshot: {
      readonly viewScopeKey: string;
      readonly effectiveIsAtLatest: boolean;
      readonly feedRows: ReadonlyArray<DiscussionFeedRow>;
    }) => {
      flushPendingScroll(snapshot);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-load the first bounded history page when switching to a channel whose turns are all earlier than the loaded tail.
  useEffect(() => {
    if (!hasChatDetail || !historyViewState.hasBoundedHistory) return;
    if (scopedTimeline.length > 0) return;
    if (!historyViewState.hasMoreEarlier || historyViewState.totalTurnsInScope <= 0) return;
    if (historyViewState.loadingEarlier || historyViewState.earlierError !== null) return;
    const attemptKey = `${viewScopeKey}:${scopeVisitSeq}`;
    if (attemptedScopeAutoloadKeysRef.current.has(attemptKey)) return;
    attemptedScopeAutoloadKeysRef.current.add(attemptKey);
    void loadEarlierHistory({
      environmentId,
      input: {
        runId,
        options: { scope },
      },
    });
  }, [
    environmentId,
    hasChatDetail,
    historyViewState.earlierError,
    historyViewState.hasBoundedHistory,
    historyViewState.hasMoreEarlier,
    historyViewState.loadingEarlier,
    historyViewState.totalTurnsInScope,
    loadEarlierHistory,
    runId,
    scope,
    scopeVisitSeq,
    scopedTimeline.length,
    viewScopeKey,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the requested stage review turn and clear the external navigation focus atom once matched.
  useEffect(() => {
    if (requestedFocus === null || !hasChatDetail) return;
    if (requestedFocus.turn === undefined) {
      clearRequestedDiscussionFocus(environmentId, runId);
      return;
    }
    const targetScopeKey = `${runKey}:public`;
    if (viewScopeKey !== targetScopeKey) return;
    const targetTurn = requestedFocus.turn;
    const targetIndex = scopedTimeline.findIndex((item) => item.turn === targetTurn);
    clearRequestedDiscussionFocus(environmentId, runId);
    const targetRowKey = discussionPromptRowKey(targetTurn);
    if (targetIndex < 0) {
      if (!historyViewState.hasBoundedHistory) return;
      const existsInPublicHistory =
        data?.discussionHistory?.turnIndex.some(
          (entry) => entry.turn === targetTurn && entry.scope === "public",
        ) ?? targetTurn < (data?.discussionHistory?.totalTurns ?? 0);
      if (!existsInPublicHistory) return;
      pendingScrollToEndScopeRef.current = null;
      pendingJumpRef.current = {
        scopeKey: targetScopeKey,
        rowKey: targetRowKey,
        turn: targetTurn,
        target: "prompt",
      };
      void loadEarlierHistory({
        environmentId,
        input: {
          runId,
          options: { throughTurn: targetTurn, scope: "public" },
        },
      });
      return;
    }
    pendingScrollToEndScopeRef.current = null;
    if (listReadyScopeRef.current === targetScopeKey) {
      const index = findFeedRowIndexByKey(feedRows, targetRowKey);
      if (index >= 0 && index < feedRows.length) {
        pendingJumpRef.current = null;
        void listRef.current?.scrollToIndex({ index, animated: true, viewOffset: 8 });
        return;
      }
    }
    pendingJumpRef.current = {
      scopeKey: targetScopeKey,
      rowKey: targetRowKey,
      turn: targetTurn,
      target: "prompt",
    };
  }, [
    data?.discussionHistory,
    environmentId,
    feedRows,
    hasChatDetail,
    historyViewState.hasBoundedHistory,
    loadEarlierHistory,
    requestedFocus,
    runId,
    runKey,
    scopedTimeline,
    viewScopeKey,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to a deferred target row or latest bottom once LegendList commits updated rows after window change, tab switch, or process expand/collapse.
  useEffect(() => {
    flushPendingScrollEffect({ viewScopeKey, effectiveIsAtLatest, feedRows });
  }, [effectiveIsAtLatest, feedRows, viewScopeKey]);

  const setProcessOpenOverride = (targetTurn: number, open: boolean) => {
    setProcessOpenOverridesState((previous) => {
      const base =
        previous.scopeKey === viewScopeKey ? previous.overrides : EMPTY_PROCESS_OVERRIDES;
      if (previous.scopeKey === viewScopeKey && base.get(targetTurn) === open) {
        return previous;
      }
      const next = new Map(base);
      next.set(targetTurn, open);
      return { scopeKey: viewScopeKey, overrides: next };
    });
  };

  const handleExpandProcess = (targetTurn: number) => {
    pendingJumpRef.current = null;
    setProcessOpenOverride(targetTurn, true);
  };

  const handleCollapseProcess = (targetTurn: number) => {
    pendingJumpRef.current = {
      scopeKey: viewScopeKey,
      rowKey: discussionProcessCollapsedRowKey(targetTurn),
    };
    setProcessOpenOverride(targetTurn, false);
  };

  const setAllProcessOverrides = (expanded: boolean) => {
    pendingJumpRef.current = null;
    setProcessOpenOverridesState((previous) => {
      const updated = buildDiscussionProcessToggleOverrides({
        previousScopeKey: previous.scopeKey,
        previousOverrides: previous.overrides,
        targetScopeKey: viewScopeKey,
        collapsibleTurnNumbers: collapsibleProcessState.collapsibleTurnNumbers,
        expanded,
      });
      return updated ?? previous;
    });
  };

  const handleJumpToRow = (rowKey: string) => {
    const plan = resolveDiscussionJumpPlan({
      rows: feedRows,
      rowKey,
      collapsedReplyKeys,
    });
    if (plan.expandReplyKey !== null) {
      setCollapsedReplyKeys((previous) => {
        if (!previous.has(plan.expandReplyKey!)) return previous;
        const next = new Set(previous);
        next.delete(plan.expandReplyKey!);
        return next;
      });
    }
    if (plan.expandProcessTurn !== null) {
      pendingJumpRef.current = { scopeKey: viewScopeKey, rowKey: plan.targetRowKey };
      setProcessOpenOverride(plan.expandProcessTurn, true);
      return;
    }
    if (plan.immediateRowIndex >= 0 && plan.immediateRowIndex < feedRows.length) {
      pendingJumpRef.current = null;
      listRef.current?.scrollToIndex({
        index: plan.immediateRowIndex,
        animated: true,
        viewOffset: 8,
      });
    }
  };

  const handleLoadEarlier = () => {
    void Haptics.selectionAsync();
    if (historyViewState.hasBoundedHistory) {
      if (historyViewState.loadingEarlier) return;
      void loadEarlierHistory({
        environmentId,
        input: {
          runId,
          options: { scope },
        },
      });
      return;
    }
    setTurnWindowState({
      scopeKey: viewScopeKey,
      window: expandDiscussionTurnWindowEarlier(scopedTimeline.length, activeTurnWindow),
    });
  };

  const handleRetryLoadEarlier = () => {
    void Haptics.selectionAsync();
    if (historyViewState.loadingEarlier) return;
    void loadEarlierHistory({
      environmentId,
      input: {
        runId,
        options: { retry: true },
      },
    });
  };

  const handleCollapseEarlier = () => {
    void Haptics.selectionAsync();
    pendingJumpRef.current = null;
    pendingScrollToEndScopeRef.current = viewScopeKey;
    serverEnvironment.collapseEarlierDiscussionHistory(appAtomRegistry, {
      environmentId,
      runId,
    });
  };

  const handleToggleBranchContext = () => {
    void Haptics.selectionAsync();
    const opening = !isBranchContextOpen;
    setOpenBranchContextScopes((previous) => {
      const next = new Set(previous);
      if (next.has(viewScopeKey)) {
        next.delete(viewScopeKey);
      } else {
        next.add(viewScopeKey);
      }
      return next;
    });
    if (
      opening &&
      branchContext.length === 0 &&
      unloadedBranchContextCount > 0 &&
      historyViewState.hasBoundedHistory &&
      !historyViewState.loadingEarlier
    ) {
      const includeIndependentForMembers =
        audience !== null && audience.length === 1 ? audience : undefined;
      void loadEarlierHistory({
        environmentId,
        input: {
          runId,
          options: {
            scope: "public",
            ...(includeIndependentForMembers !== undefined ? { includeIndependentForMembers } : {}),
          },
        },
      });
    }
  };

  const handleShowEarlierBranchContext = () => {
    void Haptics.selectionAsync();
    if (hiddenLocalBranchContextCount > 0) {
      setExpandedAllBranchContextScopes((previous) => {
        if (previous.has(viewScopeKey)) return previous;
        const next = new Set(previous);
        next.add(viewScopeKey);
        return next;
      });
    }
    if (
      unloadedBranchContextCount > 0 &&
      historyViewState.hasBoundedHistory &&
      !historyViewState.loadingEarlier
    ) {
      const includeIndependentForMembers =
        audience !== null && audience.length === 1 ? audience : undefined;
      void loadEarlierHistory({
        environmentId,
        input: {
          runId,
          options: {
            scope: "public",
            ...(includeIndependentForMembers !== undefined ? { includeIndependentForMembers } : {}),
          },
        },
      });
    }
  };

  const handleJumpToTurn = (targetTurn: number, target: "prompt" | "summary" = "prompt") => {
    setSheetOpen(false);
    const targetIndex = scopedTimeline.findIndex((item) => item.turn === targetTurn);
    if (targetIndex < 0) {
      if (!historyViewState.hasBoundedHistory) return;
      pendingScrollToEndScopeRef.current = null;
      pendingJumpRef.current = {
        scopeKey: viewScopeKey,
        rowKey:
          target === "summary"
            ? discussionSummaryRowKey(targetTurn)
            : discussionPromptRowKey(targetTurn),
        turn: targetTurn,
        target,
      };
      void loadEarlierHistory({
        environmentId,
        input: {
          runId,
          options: { throughTurn: targetTurn, scope },
        },
      });
      return;
    }
    if (!historyViewState.hasBoundedHistory) {
      const nextWindow = resolveDiscussionTurnWindowForJump(
        scopedTimeline.length,
        targetIndex,
        activeTurnWindow,
      );
      if (nextWindow !== activeTurnWindow) {
        pendingScrollToEndScopeRef.current = null;
        pendingJumpRef.current = {
          scopeKey: viewScopeKey,
          rowKey: discussionPromptRowKey(targetTurn),
          turn: targetTurn,
          target,
        };
        setTurnWindowState({ scopeKey: viewScopeKey, window: nextWindow });
        return;
      }
    }
    handleJumpToRow(
      resolveDiscussionTurnJumpRowKey({
        rows: feedRows,
        turn: targetTurn,
        target,
      }),
    );
  };

  const handleJumpToLatest = () => {
    void Haptics.selectionAsync();
    pendingJumpRef.current = null;
    if (!effectiveIsAtLatest) {
      pendingScrollToEndScopeRef.current = viewScopeKey;
      setTurnWindowState({ scopeKey: viewScopeKey, window: null });
      return;
    }
    if (feedRows.length > 0) {
      void listRef.current?.scrollToEnd({ animated: true });
    }
  };

  const handleJumpToPendingApproval = (target: DiscussionComposerPendingApprovalTarget) => {
    const targetIndex = scopedTimeline.findIndex((item) => item.turn === target.turn);
    if (!historyViewState.hasBoundedHistory && targetIndex >= 0) {
      const nextWindow = resolveDiscussionTurnWindowForJump(
        scopedTimeline.length,
        targetIndex,
        activeTurnWindow,
      );
      if (nextWindow !== activeTurnWindow) {
        pendingScrollToEndScopeRef.current = null;
        pendingJumpRef.current = { scopeKey: viewScopeKey, rowKey: target.rowKey };
        if (
          latestScopedTurnItem !== null &&
          latestScopedTurnItem.turn === target.turn &&
          latestScopedTurnItem.message.visibility === "independent"
        ) {
          setIndependentTabByTurn((previous) => ({
            ...previous,
            [target.turn]: target.memberIndex,
          }));
        }
        setTurnWindowState({ scopeKey: viewScopeKey, window: nextWindow });
        return;
      }
    }
    const plan = resolveDiscussionJumpPlan({
      rows: feedRows,
      rowKey: target.rowKey,
      collapsedReplyKeys,
    });
    if (plan.expandReplyKey !== null) {
      setCollapsedReplyKeys((previous) => {
        if (!previous.has(plan.expandReplyKey!)) return previous;
        const next = new Set(previous);
        next.delete(plan.expandReplyKey!);
        return next;
      });
    }
    if (
      latestScopedTurnItem !== null &&
      latestScopedTurnItem.turn === target.turn &&
      latestScopedTurnItem.message.visibility === "independent"
    ) {
      setIndependentTabByTurn((previous) => ({
        ...previous,
        [target.turn]: target.memberIndex,
      }));
    } else if (plan.expandProcessTurn !== null) {
      setProcessOpenOverride(plan.expandProcessTurn, true);
    }
    if (plan.immediateRowIndex >= 0 && plan.immediateRowIndex < feedRows.length) {
      pendingJumpRef.current = null;
      listRef.current?.scrollToIndex({
        index: plan.immediateRowIndex,
        animated: true,
        viewOffset: 8,
      });
    } else {
      pendingJumpRef.current = { scopeKey: viewScopeKey, rowKey: plan.targetRowKey };
    }
  };

  const handleToggleReplyCollapse = (rowKey: string, anchorToRow?: boolean) => {
    const isCollapsing = !collapsedReplyKeys.has(rowKey);
    setCollapsedReplyKeys((previous) => {
      const next = new Set(previous);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
    if (anchorToRow && isCollapsing) {
      const index = findFeedRowIndexByKey(feedRows, rowKey);
      if (index >= 0 && index < feedRows.length) {
        requestAnimationFrame(() => {
          listRef.current?.scrollToIndex({ index, animated: true, viewOffset: 8 });
        });
      }
    }
  };

  const handleToggleReplyActivity = (rowKey: string) => {
    setActivityOpenState((previous) => {
      const base = previous.scopeKey === viewScopeKey ? previous.keys : EMPTY_STRING_SET;
      const next = new Set(base);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return { scopeKey: viewScopeKey, keys: next };
    });
  };

  const handleSelectIndependentTab = (
    targetTurn: number,
    selection: DiscussionIndependentTabSelection,
  ) => {
    setIndependentTabByTurn((previous) => ({ ...previous, [targetTurn]: selection }));
  };

  const handleMentionMember = (memberName: string) => {
    void Haptics.selectionAsync();
    updateDiscussionDraftsForRun(environmentId, runId, (previous) => ({
      ...previous,
      [scope]: insertMemberMention(previous[scope] ?? "", memberName),
    }));
    composerInputRef.current?.focus();
  };

  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const nextShow = shouldShowDiscussionScrollToBottom({
      scrollHeight: contentSize.height,
      scrollTop: contentOffset.y,
      clientHeight: layoutMeasurement.height,
      following: false,
    });
    setShowScrollToBottom((previous) => (previous === nextShow ? previous : nextShow));
  };

  const handleSummarize = async (targetTurn: number, memberIndex?: number) => {
    if (
      !run ||
      ended ||
      run.status === "paused" ||
      !canUpdate ||
      (summaryModel === null && memberIndex === undefined) ||
      summarizingTurns.has(targetTurn)
    ) {
      return;
    }
    setSummarizingTurns((previous) => new Set(previous).add(targetTurn));
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: targetTurn,
        action: {
          _tag: "summarize",
          ...(memberIndex !== undefined ? { member: memberIndex } : {}),
        },
      },
    });
    setSummarizingTurns((previous) => {
      const next = new Set(previous);
      next.delete(targetTurn);
      return next;
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    refreshDiscussionDetail();
  };

  const handleSend = async (options?: { readonly interrupt?: boolean }) => {
    if (
      !run ||
      busy ||
      composerDisabledReason !== null ||
      !(ready || canStop) ||
      selections.length === 0
    ) {
      return;
    }
    const mode = discussionSendActionMode({
      canStop,
      hasQueued: queuedDiscussion !== null,
      interruptRequested: options?.interrupt === true,
    });
    if (mode === "blocked-by-queue") {
      setError(gt`A message is already queued. Send or cancel it first.`);
      return;
    }
    const interrupt = mode === "interrupt";
    if (runtimeModeState.denialReason !== null) {
      setError(runtimeModeState.denialReason);
      return;
    }
    setBusy(true);
    setError(null);
    const extracted = await prepareDiscussionPrompt({
      draftKey,
      prompt: currentPrompt,
      environmentId,
      currentRunId: run.runId,
      selectedReferences: currentSelectedReferences,
      resolve: m,
      onError: setError,
    });
    if (!extracted) {
      setBusy(false);
      return;
    }
    const { message } = buildDiscussionMessagePayload({
      question: extracted.text,
      audience,
      recipients,
      responseMode: effectiveResponseMode,
      followUps,
      autoSummarize,
      includeHistory: includeHistory && priorRoundCount > 0,
      runtimeMode: effectiveRuntimeMode,
      t3Tools,
      selections,
      materials: extracted.materials,
      reviewTarget:
        audience === null && stagedReview !== null
          ? { threadId: stagedReview.threadId }
          : undefined,
    });
    const payloadKey = JSON.stringify([turn, interrupt, message]);
    const id = attemptRef.current?.payload === payloadKey ? attemptRef.current.id : uuidv4();
    attemptRef.current = { payload: payloadKey, id };

    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "send",
          id,
          message,
          ...(interrupt ? { interrupt: true } : {}),
        },
      },
    });
    setBusy(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    attemptRef.current = null;
    pendingJumpRef.current = null;
    clearStagedDiscussionReview(environmentId, runId);
    clearComposerDraftContent(draftKey);
    setPromptForScope(scope, "");
    if (currentSelectedReferences.length > 0) {
      setSelectedReferencesForScope(scope, []);
    }
    if (!effectiveIsAtLatest) {
      pendingScrollToEndScopeRef.current = viewScopeKey;
      setTurnWindowState({ scopeKey: viewScopeKey, window: null });
    } else {
      void listRef.current?.scrollToEnd({ animated: true });
    }
    refreshDiscussionDetail();
  };

  const verifyFreshDestructiveSnapshot = async (
    expectedSnapshot: DiscussionDestructiveSnapshot,
    checkEligible: (fresh: WorkflowRunDetail) => boolean,
  ): Promise<WorkflowRunDetail | null> => {
    if (!run) return null;
    const fresh = await fetchFreshDiscussionDetail(environmentId, run.runId);
    if (!fresh.ok) {
      if (!fresh.interrupted) {
        setError(gt`Could not verify current discussion state. Please try again.`);
      }
      return null;
    }
    if (
      !isDestructiveSnapshotUnchanged(expectedSnapshot, fresh.detail) ||
      !checkEligible(fresh.detail)
    ) {
      setError(
        gt`Discussion state changed on another device and has been refreshed. Review it before trying again.`,
      );
      refreshDiscussionDetail();
      return null;
    }
    return fresh.detail;
  };

  const executeStop = async (expectedSnapshot: DiscussionDestructiveSnapshot) => {
    if (!canStop || !run) return;
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(expectedSnapshot, (fresh) => {
      if (fresh.run.endedAt !== null || fresh.run.status === "paused") return false;
      const freshTimeline = fresh.discussion
        ? discussionTimeline(fresh.discussion, fresh.steps, fresh.discussionHistory)
        : [];
      const freshTurn = discussionNextTurn(fresh, freshTimeline);
      const freshReady =
        fresh.run.status === "waiting" && fresh.run.detail === discussionMessageStep(freshTurn);
      return !freshReady && freshTurn > 0;
    });
    if (!verifiedDetail) {
      setBusy(false);
      return;
    }
    const result = await updateDiscussion({
      environmentId,
      input: { runId: run.runId, turn: turn - 1, action: { _tag: "stop" } },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
    }
    refreshDiscussionDetail();
  };

  const handleStop = () => {
    if (!canStop || !run || !data) return;
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    if (queuedDiscussion !== null) {
      void Dialog.confirm({
        title: gt`Stop round and discard queued message?`,
        message: gt`Stopping the active round will also remove your queued message.`,
        confirmText: gt({ context: "verb, stops the discussion round" })`Stop`,
        destructive: true,
        onConfirm: () => void executeStop(expectedSnapshot),
      });
      return;
    }
    void executeStop(expectedSnapshot);
  };

  const handleSendQueuedNow = async () => {
    if (
      !run ||
      !data ||
      !queuedDiscussion ||
      queuedDiscussion.message.reviewTarget?.stageReviewId !== undefined ||
      !canMutateQueue
    ) {
      return;
    }
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(
      expectedSnapshot,
      (fresh) =>
        fresh.queuedDiscussion !== undefined &&
        fresh.run.endedAt === null &&
        fresh.run.status !== "paused",
    );
    const verifiedQueue = verifiedDetail?.queuedDiscussion;
    if (!verifiedDetail || !verifiedQueue) {
      setBusy(false);
      return;
    }
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: verifiedQueue.turn,
        action: {
          _tag: "send",
          id: uuidv4(),
          message: verifiedQueue.message,
          interrupt: true,
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    attemptRef.current = null;
    refreshDiscussionDetail();
  };

  const executeCancelQueued = async (expectedSnapshot: DiscussionDestructiveSnapshot) => {
    if (!run || !queuedDiscussion || !canMutateQueue) return;
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(
      expectedSnapshot,
      (fresh) =>
        fresh.queuedDiscussion !== undefined &&
        fresh.run.endedAt === null &&
        fresh.run.status !== "paused",
    );
    const verifiedQueue = verifiedDetail?.queuedDiscussion;
    if (!verifiedDetail || !verifiedQueue) {
      setBusy(false);
      return;
    }
    const queuedMessage = verifiedQueue.message;
    const queuedTurn = verifiedQueue.turn;
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: queuedTurn,
        action: {
          _tag: "dequeue",
          stageReviewId: queuedMessage.reviewTarget?.stageReviewId ?? null,
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    if (queuedMessage.reviewTarget?.stageReviewId === undefined) {
      updateDiscussionDraftsForRun(environmentId, runId, (previous) => {
        const queuedScope = discussionScope(queuedMessage, members.length);
        const restored = discussionQueuedCancelDraftRestore({
          queued: queuedMessage,
          memberCount: members.length,
          targetPrompt: previous[queuedScope] ?? "",
        });
        if (restored.prompt === null) return previous;
        return { ...previous, [restored.scope]: restored.prompt };
      });
    }
    refreshDiscussionDetail();
  };

  const handleCancelQueued = () => {
    if (!run || !data || !queuedDiscussion || !canMutateQueue) return;
    const queuedStageReviewId = queuedDiscussion.message.reviewTarget?.stageReviewId ?? null;
    if (queuedStageReviewId !== null) {
      const matchingReview = stageReviewIndex?.all.find(
        (item) => item.reviewId === queuedStageReviewId,
      );
      if (matchingReview) {
        void handleCancelStageReview(matchingReview);
        return;
      }
    }
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    const queuedMessage = queuedDiscussion.message;
    const queuedScope = discussionScope(queuedMessage, members.length);
    const existingDraft = draftsByScope[queuedScope] ?? "";
    const restored = discussionQueuedCancelDraftRestore({
      queued: queuedMessage,
      memberCount: members.length,
      targetPrompt: existingDraft,
    });
    const losesRichPayload =
      hasUnrestorableQueuedPayload(queuedMessage) ||
      restored.shares.length > 0 ||
      restored.shareOnly;
    const existingDraftBlocksRestore =
      restored.prompt === null &&
      !queuedMessage.shareOnly &&
      queuedMessage.question.trim().length > 0 &&
      existingDraft.trim().length > 0;
    if (losesRichPayload) {
      void Dialog.confirm({
        title: gt`Cancel queued message?`,
        message: gt`This queued message includes shared items, quotes, or attachments that mobile cannot restore into the composer.`,
        confirmText: gt`Discard queued message`,
        destructive: true,
        onConfirm: () => void executeCancelQueued(expectedSnapshot),
      });
      return;
    }
    if (existingDraftBlocksRestore) {
      void Dialog.confirm({
        title: gt`Cancel queued message?`,
        message: gt`You already have a draft in that channel, so the queued message text will not overwrite your draft and will be discarded.`,
        confirmText: gt`Discard queued message`,
        destructive: true,
        onConfirm: () => void executeCancelQueued(expectedSnapshot),
      });
      return;
    }
    void executeCancelQueued(expectedSnapshot);
  };

  const handleResumeRun = async () => {
    if (!run || busy || !canUpdate) return;
    setBusy(true);
    setError(null);
    const result = await resumeWorkflow({
      environmentId,
      input: { runId: run.runId },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    refreshDiscussionDetail();
  };

  const handleAddMemberSelection = async (selection: ModelSelection) => {
    if (!run || !canManageMembers) return;
    const name = nextDiscussionMemberName(members, selection.instanceId, names);
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "addMember",
          participant: {
            name,
            instanceId: selection.instanceId,
            model: selection.model,
            ...(selection.options?.length ? { options: selection.options } : {}),
          },
        },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    refreshDiscussionDetail();
  };

  const handleRemoveMember = async (memberIndex: number) => {
    if (!run || !canManageMembers || activeMembers.length < 2) return;
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: { _tag: "removeMember", member: memberIndex },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    refreshDiscussionDetail();
  };

  const handleRestoreMembers = async (indices: ReadonlyArray<number>) => {
    if (!run || !canManageMembers || indices.length === 0) return;
    setMutatingMembers(true);
    setError(null);
    for (const index of indices) {
      const result = await updateDiscussion({
        environmentId,
        input: {
          runId: run.runId,
          turn,
          action: { _tag: "restoreMember", member: index },
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          setError(formatEnvironmentQueryError(result.cause, m));
        }
        break;
      }
    }
    setMutatingMembers(false);
    refreshDiscussionDetail();
  };

  const handleSetSummaryModel = async (nextModel: ModelSelection | null) => {
    if (!run || !canEditSummaryModel) return;
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "setSummaryModel",
          summaryModel: nextModel
            ? {
                instanceId: nextModel.instanceId,
                model: nextModel.model,
                ...(nextModel.options?.length ? { options: nextModel.options } : {}),
              }
            : null,
        },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    refreshDiscussionDetail();
  };

  const serverAiFollowUpResolution =
    input && data ? resolveDiscussionAiFollowUpConfig(data.steps) : null;
  const serverAiFollowUpStepSeq = serverAiFollowUpResolution?.nextStepSeq ?? 0;
  const activePendingAiFollowUpConfig =
    pendingAiFollowUpConfig !== null &&
    pendingAiFollowUpConfig.runKey === runKey &&
    serverAiFollowUpStepSeq < pendingAiFollowUpConfig.expectedStepSeq
      ? pendingAiFollowUpConfig
      : null;
  const effectiveAiFollowUpInherit =
    activePendingAiFollowUpConfig !== null
      ? activePendingAiFollowUpConfig.enabled
      : (serverAiFollowUpResolution?.enabled ?? true);
  const canEditAiFollowUpConfig = Boolean(
    run && !ended && !archived && run.status !== "paused" && canUpdate,
  );

  const syncAiFollowUpConfig = async (params: {
    readonly enabled: boolean;
    readonly followUpsOverride?: number | undefined;
  }) => {
    if (!run || !input || !data || !canEditAiFollowUpConfig) return;
    const currentMode = params.followUpsOverride !== undefined ? "free" : effectiveResponseMode;
    const targetFollowUps =
      currentMode === "free" ? clampDiscussionFollowUps(params.followUpsOverride ?? followUps) : 0;
    const targetAutoSummarize = currentMode === "free" ? autoSummarize : false;
    const currentDefaults = resolveEffectiveDiscussionAiStageReviewDefaults(data.steps, input.chat);
    if (!params.enabled && effectiveAiFollowUpInherit === false) return;
    if (
      params.enabled &&
      effectiveAiFollowUpInherit === true &&
      currentDefaults.enabled &&
      currentDefaults.followUps === targetFollowUps &&
      (currentDefaults.autoSummarize ?? targetFollowUps > 0) === targetAutoSummarize
    ) {
      return;
    }
    const requestId = (nextAiFollowUpRequestIdRef.current += 1);
    const expectedStepSeq =
      Math.max(serverAiFollowUpStepSeq, activePendingAiFollowUpConfig?.expectedStepSeq ?? 0) + 1;
    setPendingAiFollowUpConfig({
      runKey,
      id: requestId,
      enabled: params.enabled,
      expectedStepSeq,
    });
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: 0,
        action: {
          _tag: "setAiFollowUpConfig",
          enabled: params.enabled,
          ...(params.enabled
            ? { followUps: targetFollowUps, autoSummarize: targetAutoSummarize }
            : {}),
        },
      },
    });
    if (result._tag === "Failure") {
      setPendingAiFollowUpConfig((current) => (current?.id === requestId ? null : current));
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    refreshDiscussionDetail();
  };

  const handleSetMemberModel = async (
    memberIndex: number,
    nextSelection: ModelSelection,
    previousSelection: ModelSelection,
  ) => {
    const normalizedNext: ModelSelection = {
      instanceId: nextSelection.instanceId,
      model: nextSelection.model,
      ...(nextSelection.options?.length ? { options: nextSelection.options } : {}),
    };
    if (modelSelectionsEqual(previousSelection, normalizedNext)) return;
    if (!supportsDiscussionMemberModelUpdates) {
      setMemberSelectionOverrides((previous) => {
        const next = new Map(previous);
        next.set(memberIndex, { runKey, value: normalizedNext });
        return next;
      });
      return;
    }
    if (!run || !canEditModels) return;
    const targetRunKey = runKey;
    const requestId = (nextMemberModelRequestIdRef.current += 1);
    setPendingMemberModels((previous) => {
      let maxPendingSeq = serverMemberModelStepSeq;
      for (const entry of previous.values()) {
        if (entry.runKey === targetRunKey && serverMemberModelStepSeq < entry.expectedStepSeq) {
          maxPendingSeq = Math.max(maxPendingSeq, entry.expectedStepSeq);
        }
      }
      const next = new Map(previous);
      next.set(memberIndex, {
        runKey: targetRunKey,
        id: requestId,
        value: normalizedNext,
        expectedStepSeq: maxPendingSeq + 1,
      });
      return next;
    });
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "setMemberModel",
          member: memberIndex,
          model: normalizedNext.model,
          ...(normalizedNext.options?.length ? { options: normalizedNext.options } : {}),
        },
      },
    });
    if (result._tag === "Failure") {
      setPendingMemberModels((previous) => {
        const current = previous.get(memberIndex);
        if (!current || current.id !== requestId) return previous;
        const next = new Map(previous);
        next.delete(memberIndex);
        return next;
      });
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    refreshDiscussionDetail();
  };

  const openPickerAfterClosingSheet = (open: () => void) => {
    setSheetOpen(false);
    scheduleDiscussionModelPicker(ownerKey, open);
  };

  const openEditMemberModelPicker = (memberIndex: number, fromSheet = true) => {
    const member = members[memberIndex];
    const currentSelection = selections[memberIndex];
    if (!member || !currentSelection) return;
    let latestSelection = currentSelection;
    const launch = () => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        lockedProviderInstanceId: member.instanceId,
        strictInstanceLock: true,
        selectedModel: currentSelection,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          if (selection.instanceId !== member.instanceId) return;
          const previousSelection = latestSelection;
          latestSelection = {
            instanceId: member.instanceId,
            model: selection.model,
            ...(selection.options?.length ? { options: selection.options } : {}),
          };
          void handleSetMemberModel(memberIndex, latestSelection, previousSelection);
        },
        onUpdateOptionSelections: (options: ReadonlyArray<ProviderOptionSelection>) => {
          const previousSelection = latestSelection;
          latestSelection = {
            instanceId: member.instanceId,
            model: latestSelection.model,
            ...(options.length > 0 ? { options } : {}),
          };
          void handleSetMemberModel(memberIndex, latestSelection, previousSelection);
        },
        onUpdateRuntimeMode: setRuntimeMode,
      });
    };
    if (fromSheet) {
      openPickerAfterClosingSheet(launch);
    } else {
      launch();
    }
  };

  const openAddMemberPicker = () => {
    openPickerAfterClosingSheet(() => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: null,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          void handleAddMemberSelection(selection);
        },
        onUpdateOptionSelections: () => {},
      });
    });
  };

  const openSummaryModelPicker = () => {
    openPickerAfterClosingSheet(() => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: summaryModel,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          void handleSetSummaryModel(selection);
        },
        onUpdateOptionSelections: (options) => {
          if (!summaryModel) return;
          void handleSetSummaryModel({ ...summaryModel, options });
        },
      });
    });
  };

  const title = run ? discussionDisplayTitle(run.title) || gt`Discussion` : gt`Discussion`;
  const publicDiscussionTitle = run
    ? resolveDiscussionPublicTitle({
        mode: input?.mode,
        runTitle: discussionDisplayTitle(run.title) || run.title,
        publicTurns: publicTurns.map((item) => ({
          turn: item.turn,
          question: item.message.question,
        })),
        fallbackTitle: gt`Multi-agent discussion`,
        discussionHistory: data?.discussionHistory,
      })
    : gt`Multi-agent discussion`;

  const openImplementSheet = async (options?: {
    readonly turn?: number;
    readonly summaryMarkdown?: string | null;
    readonly preferredMember?: number | null;
    readonly targetThreadId?: ThreadId | null;
    readonly resolveStageReviewId?: string | null;
  }) => {
    if (!canImplement || !data || !run || loadingImplementTurn) return;
    const targetTurn = selectDiscussionImplementationTargetTurn({
      publicTurns,
      requestedTurn: options?.turn,
      discussionHistory: data.discussionHistory,
    });
    if (targetTurn === null) return;

    let effectiveDetail = data;
    let reconciledFromServer = false;
    if (
      needsDiscussionTurnLoadForImplement({
        targetTurn,
        summaryMarkdownOption: options?.summaryMarkdown,
        resolveStageReviewId: options?.resolveStageReviewId,
        steps: data.steps,
        discussionHistory: data.discussionHistory,
      })
    ) {
      setLoadingImplementTurn(true);
      const loaded = await ensureDiscussionTurnLoaded({
        environmentId,
        input: { runId: run.runId, turn: targetTurn },
      });
      setLoadingImplementTurn(false);
      if (loaded._tag === "Failure") {
        if (!isAtomCommandInterrupted(loaded)) {
          void Dialog.confirm({
            title: gt`Could not load round summary`,
            message: formatEnvironmentQueryError(loaded.cause, m),
            confirmText: gt`Retry`,
            onConfirm: () => {
              void openImplementSheet(options);
            },
          });
        }
        return;
      }
      effectiveDetail = loaded.value;
      reconciledFromServer = true;
    }

    const effectiveStepByName =
      effectiveDetail === data
        ? stepByName
        : new Map(effectiveDetail.steps.map((step) => [step.name, step]));
    const effectiveTimeline =
      effectiveDetail === data
        ? timeline
        : effectiveDetail.discussion
          ? discussionTimeline(
              effectiveDetail.discussion,
              effectiveDetail.steps,
              effectiveDetail.discussionHistory,
            )
          : timeline;

    let summaryMarkdown: string | null =
      !reconciledFromServer &&
      typeof options?.summaryMarkdown === "string" &&
      options.summaryMarkdown.trim().length > 0
        ? options.summaryMarkdown
        : null;
    if (summaryMarkdown === null) {
      const turnSummary = discussionTurnSummary(
        effectiveDetail.steps,
        targetTurn,
        effectiveStepByName,
      );
      if (turnSummary.status === "completed" && turnSummary.summary !== null) {
        summaryMarkdown = discussionSummaryMarkdown(turnSummary.summary, {
          conclusions: gt`Key conclusions`,
          disagreements: gt`Open disagreements`,
          decisions: gt`Needs your decision`,
        });
      } else if (options?.resolveStageReviewId) {
        const turnEntry = effectiveTimeline.find((entry) => entry.turn === targetTurn);
        if (turnEntry) {
          const notes = turnEntry.replies
            .filter(
              (reply) =>
                reply.step?.status === "completed" && isDiscussionValidReplyText(reply.step.result),
            )
            .map((reply) => `**${reply.name}**\n${(reply.step!.result as string).trim()}`);
          if (notes.length > 0) summaryMarkdown = notes.join("\n\n");
        }
      }
    }
    if (options?.resolveStageReviewId) {
      const effectiveStageReviewIndex =
        effectiveDetail === data
          ? stageReviewIndex
          : indexDiscussionStageReviews(effectiveDetail.steps);
      const targetReview =
        effectiveStageReviewIndex?.all.find(
          (item) => item.reviewId === options.resolveStageReviewId,
        ) ?? activeStageReview;
      summaryMarkdown = appendMissingStageVerdictBlockers(
        summaryMarkdown,
        targetReview?.verdict?.blockers,
        m,
      );
    }
    const resolvedForSheet = resolveDiscussionLinkableImplementations({
      steps: effectiveDetail.steps,
      threadsById: implThreadsById,
      preferredMember: options?.preferredMember,
    });
    const defaults = resolveDiscussionImplementSheetDefaults({
      resolved: resolvedForSheet,
      activeMembers,
      preferredMember: options?.preferredMember,
    });
    const requestedTargetMissing =
      options?.targetThreadId != null &&
      !resolvedForSheet.continueCandidates.some(
        (candidate) => candidate.link.threadId === options.targetThreadId,
      );
    const preferredTarget =
      options?.targetThreadId != null && !requestedTargetMissing ? options.targetThreadId : null;
    const effectiveInitialMode =
      requestedTargetMissing || preferredTarget !== null ? "continue" : defaults.mode;
    const effectiveTargetThreadId = requestedTargetMissing
      ? (options?.targetThreadId ?? null)
      : (preferredTarget ?? defaults.targetThreadId);
    const includeSummaryInContinue = Boolean(options?.resolveStageReviewId);
    const brief = buildDiscussionImplementDefaultBrief({
      mode: effectiveInitialMode,
      summaryMarkdown,
      newInstruction: gt`Implement the agreed plan from this discussion.`,
      continueInstruction: gt`Apply the latest feedback from this discussion.`,
      includeSummaryInContinue,
    });
    setFrozenImplementAttempt(null);
    setImplementContinuePendingLink(null);
    setImplementDraft({
      draftId: uuidv4(),
      turn: targetTurn,
      summaryMarkdown,
      mode: effectiveInitialMode,
      targetThreadId: effectiveTargetThreadId,
      selectedMemberIndex: defaults.selectedMemberIndex,
      customModelSelection: null,
      workspaceMode: "worktree",
      startBranch: input?.handoff?.sourceBranch ?? null,
      includeHandoffReferences: handoffReferences.length > 0 ? true : null,
      inheritMemberMemory: true,
      useSwarm: false,
      stageReviewEnabled: false,
      stageName: "",
      stageFocus: "",
      stageFollowUps:
        (() => {
          const inherited = resolveEffectiveDiscussionAiStageReviewDefaults(
            data?.steps ?? [],
            input?.chat,
          );
          return inherited.enabled ? inherited.followUps : undefined;
        })() ?? DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
      stageAutoSummarize: (() => {
        const inherited = resolveEffectiveDiscussionAiStageReviewDefaults(
          data?.steps ?? [],
          input?.chat,
        );
        return inherited.enabled ? inherited.autoSummarize : undefined;
      })(),
      stageMaxAutoRevisions: 0,
      resolveStageReviewId: options?.resolveStageReviewId ?? null,
      brief,
      briefEditedByUser: false,
      briefIncludesSummarySeed:
        (effectiveInitialMode === "new" || includeSummaryInContinue) &&
        Boolean(summaryMarkdown?.trim()),
    });
    setImplementError(null);
    setImplementPendingLink(null);
    setStartBranchSearchQuery("");
    setImplementSheetOpen(true);
  };

  const openAutopilotSheet = (options?: { readonly forceStartNew?: boolean | undefined }) => {
    const forceStartNew = options?.forceStartNew === true;
    if (!run || !input) return;
    if (forceStartNew ? !canStartNewAutopilot : !canConfigureAutopilot) return;
    const prev = autopilotRecord?.implementer;
    const prevMember =
      prev?.member !== undefined && activeMembers.includes(prev.member) && members[prev.member]
        ? prev.member
        : null;
    const initialMemberIndex =
      prevMember !== null
        ? prevMember
        : prev?.modelSelection && prev.member === undefined
          ? null
          : (activeMembers[0] ?? null);
    const isEditingLiveRule =
      !forceStartNew &&
      autopilotRecord !== null &&
      (autopilotRecord.status === "running" ||
        autopilotRecord.status === "waiting_on_user" ||
        autopilotRecord.status === "paused");
    const replaceAutopilotId =
      forceStartNew &&
      autopilotRecord !== null &&
      (autopilotRecord.status === "running" ||
        autopilotRecord.status === "waiting_on_user" ||
        autopilotRecord.status === "paused")
        ? autopilotRecord.autopilotId
        : null;
    setAutopilotStoppedReplaceId(null);
    setAutopilotSheetForceNew(forceStartNew);
    const continueTargets = resolveDiscussionAutopilotContinueTargets({
      supportsContinue: supportsDiscussionAutopilotContinue,
      isEditingLiveRule,
      continueCandidates: resolvedImplementations.continueCandidates,
      defaultContinueTarget: resolvedImplementations.defaultContinueTarget,
      preferredThreadIds: [prev?.continueThreadId, autopilotRecord?.activeThreadId],
    });
    setAutopilotDraft({
      idempotencyKey: uuidv4(),
      replaceAutopilotId,
      targetMode: continueTargets.initialTargetMode,
      continueThreadId: continueTargets.initialContinueThreadId,
      selectedMemberIndex: initialMemberIndex,
      customModelSelection: initialMemberIndex === null ? (prev?.modelSelection ?? null) : null,
      workspace: prev?.workspace ?? "worktree",
      startBranch: input.handoff?.sourceBranch ?? null,
      includeHandoffReferences: handoffReferences.length > 0 ? true : null,
      runtimeMode:
        prev?.runtimeMode ??
        projectDefaults.projectSettings.settings.defaultRuntimeMode ??
        effectiveRuntimeMode,
      inheritMemberMemory: prev?.inheritMemberMemory ?? true,
      followUps:
        prev?.followUps ??
        (() => {
          const inherited = resolveEffectiveDiscussionAiStageReviewDefaults(
            data?.steps ?? [],
            input?.chat,
          );
          return inherited.enabled ? inherited.followUps : undefined;
        })() ??
        DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
      useSwarm: prev?.useSwarm === true,
      pauseAfterStagePass: autopilotRecord?.pauseAfterStagePass ?? false,
      pauseRule: autopilotRecord?.pauseRule ?? "",
    });
    setAutopilotError(null);
    setStartBranchSearchQuery("");
    setAutopilotSheetOpen(true);
  };

  const handleOpenAutopilotOtherModelPicker = () => {
    if (!autopilotDraft) return;
    const currentSelection =
      autopilotDraft.customModelSelection ??
      (autopilotDraft.selectedMemberIndex !== null
        ? (selections[autopilotDraft.selectedMemberIndex] ?? null)
        : null);
    reopenAutopilotSheetOnFocusRef.current = true;
    setAutopilotSheetOpen(false);
    scheduleDiscussionModelPicker(ownerKey, () => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: currentSelection,
        runtimeMode: autopilotRuntimeModeState.effectiveMode,
        onSelectModel: (selection) => {
          const nextDriver =
            providerForInstance(serverConfig, selection.instanceId)?.driver ?? null;
          setAutopilotDraft((current) =>
            current
              ? {
                  ...current,
                  idempotencyKey: uuidv4(),
                  selectedMemberIndex: null,
                  customModelSelection: selection,
                  useSwarm: canUseDiscussionSwarmToggle(nextDriver, "new")
                    ? current.useSwarm
                    : false,
                }
              : current,
          );
        },
        onUpdateOptionSelections: (options) => {
          setAutopilotDraft((current) => {
            if (!current) return current;
            const base =
              current.customModelSelection ??
              (current.selectedMemberIndex !== null
                ? (selections[current.selectedMemberIndex] ?? null)
                : null);
            if (!base) return current;
            return {
              ...current,
              idempotencyKey: uuidv4(),
              selectedMemberIndex: null,
              customModelSelection: { ...base, options },
            };
          });
        },
      });
    });
  };

  const handleSubmitStartAutopilot = async () => {
    if (!autopilotDraft || !run || autopilotSubmitting || !canMutateAutopilot) return;
    const stopReplacedAutopilotIfNeeded = async (): Promise<boolean> => {
      const targetId = autopilotDraft.replaceAutopilotId ?? null;
      if (
        targetId === null ||
        autopilotStoppedReplaceId === targetId ||
        autopilotRecord?.autopilotId !== targetId ||
        (autopilotRecord.status !== "running" &&
          autopilotRecord.status !== "waiting_on_user" &&
          autopilotRecord.status !== "paused")
      ) {
        return true;
      }
      const stopped = await stopDiscussionAutopilot({
        environmentId,
        runId: run.runId,
        reason: "Replaced with a new Autopilot run.",
        resolve: m,
      });
      if (!stopped.ok) {
        setAutopilotError(stopped.error);
        return false;
      }
      setAutopilotStoppedReplaceId(targetId);
      return true;
    };
    if (supportsDiscussionAutopilotContinue && autopilotEffectiveTargetMode === "continue") {
      if (!autopilotContinueCandidate || !autopilotContinueShell) {
        setAutopilotError(
          gt`Selected thread is no longer active. Pick another target or switch to New thread.`,
        );
        return;
      }
      if (autopilotRuntimeModeState.denialReason !== null) {
        setAutopilotError(autopilotRuntimeModeState.denialReason);
        return;
      }
      const continueWorkspace: "worktree" | "root" =
        autopilotContinueShell.worktreePath === null ? "root" : "worktree";
      setAutopilotSubmitting(true);
      setAutopilotError(null);
      if (!(await stopReplacedAutopilotIfNeeded())) {
        setAutopilotSubmitting(false);
        return;
      }
      const result = await startDiscussionAutopilot({
        environmentId,
        runId: run.runId,
        idempotencyKey: autopilotDraft.idempotencyKey,
        implementer: {
          continueThreadId: autopilotContinueCandidate.link.threadId,
          ...(autopilotContinueCandidate.link.member !== undefined
            ? { member: autopilotContinueCandidate.link.member }
            : {}),
          modelSelection: autopilotContinueShell.modelSelection,
          workspace: continueWorkspace,
          runtimeMode: autopilotContinueShell.runtimeMode,
          inheritMemberMemory: false,
          followUps: autopilotDraft.followUps,
        },
        pauseAfterStagePass: autopilotDraft.pauseAfterStagePass,
        pauseRule: autopilotDraft.pauseRule,
        resolve: m,
      });
      setAutopilotSubmitting(false);
      if (!result.ok) {
        if (!result.interrupted && result.error) setAutopilotError(result.error);
        return;
      }
      setAutopilotStoppedReplaceId(null);
      setAutopilotSheetOpen(false);
      setAutopilotSheetForceNew(false);
      setAutopilotDraft(null);
      refreshDiscussionDetail();
      return;
    }
    const modelSelection =
      autopilotDraft.customModelSelection ??
      (autopilotDraft.selectedMemberIndex !== null
        ? (selections[autopilotDraft.selectedMemberIndex] ?? null)
        : null);
    if (!modelSelection) {
      setAutopilotError(gt`Choose an available model to implement with.`);
      return;
    }
    if (autopilotRuntimeModeState.denialReason !== null) {
      setAutopilotError(autopilotRuntimeModeState.denialReason);
      return;
    }
    const autopilotStartPointGate = resolveDiscussionWorktreeStartSubmitGate({
      isWorktreeNew: autopilotDraft.workspace === "worktree",
      selectedStartBranch: autopilotDraft.startBranch,
      preview: implementationStartPointPreview,
      previewLoading: implementationStartPointLoading,
      previewError: implementationStartPointError,
    });
    if (autopilotStartPointGate.blocked) {
      setAutopilotError(
        autopilotStartPointGate.reason === "loading" ||
          autopilotStartPointGate.reason === "stale_preview"
          ? gt`Wait for the Git start point to finish verifying.`
          : gt`Could not verify the Git start point for this workspace.`,
      );
      return;
    }
    const driver = providerForInstance(serverConfig, modelSelection.instanceId)?.driver ?? null;
    const useSwarm = canUseDiscussionSwarmToggle(driver, "new") && autopilotDraft.useSwarm;
    const memberIndex =
      autopilotDraft.customModelSelection === null ? autopilotDraft.selectedMemberIndex : null;
    setAutopilotSubmitting(true);
    setAutopilotError(null);
    if (!(await stopReplacedAutopilotIfNeeded())) {
      setAutopilotSubmitting(false);
      return;
    }
    const startPointSubmission = resolveDiscussionStartPointSubmission({
      workspaceMode: autopilotDraft.workspace,
      selectedStartBranch: autopilotDraft.startBranch,
      startPointPreview: implementationStartPointPreview,
    });
    const result = await startDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      idempotencyKey: autopilotDraft.idempotencyKey,
      implementer: {
        ...(memberIndex !== null ? { member: memberIndex } : {}),
        modelSelection,
        workspace: autopilotDraft.workspace,
        ...(startPointSubmission.baseRef !== undefined
          ? { baseRef: startPointSubmission.baseRef }
          : {}),
        ...(startPointSubmission.expectedStartOid !== undefined
          ? { expectedStartOid: startPointSubmission.expectedStartOid }
          : {}),
        runtimeMode: autopilotRuntimeModeState.effectiveMode,
        inheritMemberMemory:
          supportsDiscussionMemberFork &&
          memberIndex !== null &&
          autopilotDraft.inheritMemberMemory,
        followUps: autopilotDraft.followUps,
        ...(autopilotDraft.includeHandoffReferences ? { includeHandoffReferences: true } : {}),
        ...(useSwarm ? { useSwarm: true } : {}),
      },
      pauseAfterStagePass: autopilotDraft.pauseAfterStagePass,
      pauseRule: autopilotDraft.pauseRule,
      resolve: m,
    });
    setAutopilotSubmitting(false);
    if (!result.ok) {
      if (!result.interrupted && result.error) setAutopilotError(result.error);
      return;
    }
    setAutopilotStoppedReplaceId(null);
    setAutopilotSheetOpen(false);
    setAutopilotSheetForceNew(false);
    setAutopilotDraft(null);
    refreshDiscussionDetail();
  };

  const handleSubmitUpdateAutopilotRule = async (andResume: boolean) => {
    if (!autopilotDraft || !run || autopilotSubmitting || !canMutateAutopilot) return;
    setAutopilotSubmitting(true);
    setAutopilotError(null);
    const trimmed = autopilotDraft.pauseRule.trim();
    if (!andResume) {
      const result = await updateDiscussionAutopilotRule({
        environmentId,
        runId: run.runId,
        pauseAfterStagePass: autopilotDraft.pauseAfterStagePass,
        pauseRule: trimmed ? trimmed : null,
        resolve: m,
      });
      setAutopilotSubmitting(false);
      if (!result.ok) {
        if (!result.interrupted && result.error) setAutopilotError(result.error);
        return;
      }
      setAutopilotSheetOpen(false);
      setAutopilotDraft(null);
      refreshDiscussionDetail();
      return;
    }

    let expectedAutopilotId = autopilotRecord?.autopilotId;
    let expectedPausedSeq = autopilotSeq ?? undefined;
    let confirmedBinding =
      autopilotResumePreflight?._tag === "reauthorize" &&
      autopilotResumePreflight.autopilotId === autopilotRecord?.autopilotId &&
      autopilotResumePreflight.pausedSeq === autopilotSeq
        ? autopilotResumePreflight.currentBinding
        : undefined;
    if (confirmedBinding === undefined) {
      const check = await preflightDiscussionAutopilotResume({
        environmentId,
        runId: run.runId,
        resolve: m,
      });
      if (check.ok) {
        if (check.preflight._tag === "unrecoverable") {
          appAtomRegistry.refresh(
            serverEnvironment.discussionAutopilotResumePreflight({
              environmentId,
              input: { runId: run.runId },
            }),
          );
          setAutopilotSubmitting(false);
          setAutopilotError(
            formatDiscussionAutopilotResumeUnrecoverableReason(
              check.preflight.reasonCode,
              check.preflight.reason,
              m,
            ),
          );
          return;
        }
        if (check.preflight._tag === "reauthorize") {
          appAtomRegistry.refresh(
            serverEnvironment.discussionAutopilotResumePreflight({
              environmentId,
              input: { runId: run.runId },
            }),
          );
          setAutopilotSubmitting(false);
          return;
        }
        expectedAutopilotId = check.preflight.autopilotId;
        expectedPausedSeq = check.preflight.pausedSeq;
        confirmedBinding = check.preflight.binding;
      }
    }

    const result = await resumeDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      idempotencyKey: autopilotDraft.idempotencyKey,
      pauseAfterStagePass: autopilotDraft.pauseAfterStagePass,
      pauseRule: trimmed ? trimmed : null,
      expectedAutopilotId,
      expectedPausedSeq,
      ...(confirmedBinding === undefined ? {} : { confirmedBinding }),
      resolve: m,
    });
    setAutopilotSubmitting(false);
    if (!result.ok) {
      if (!result.interrupted && result.error) setAutopilotError(result.error);
      return;
    }
    setAutopilotSheetOpen(false);
    setAutopilotDraft(null);
    refreshDiscussionDetail();
  };

  const handlePauseAutopilot = async () => {
    if (!run || !canMutateAutopilot || mutatingAutopilot) return;
    setMutatingAutopilot(true);
    const result = await pauseDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      resolve: m,
    });
    setMutatingAutopilot(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not pause Autopilot`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleResumeAutopilot = async () => {
    if (!run || !canMutateAutopilot || mutatingAutopilot) return;
    setMutatingAutopilot(true);
    const check = await preflightDiscussionAutopilotResume({
      environmentId,
      runId: run.runId,
      resolve: m,
    });
    let expectedAutopilotId = autopilotRecord?.autopilotId;
    let expectedPausedSeq = autopilotSeq ?? undefined;
    let confirmedBinding = undefined;
    if (check.ok) {
      if (check.preflight._tag === "unrecoverable") {
        appAtomRegistry.refresh(
          serverEnvironment.discussionAutopilotResumePreflight({
            environmentId,
            input: { runId: run.runId },
          }),
        );
        setMutatingAutopilot(false);
        Dialog.alert(
          gt`Could not resume Autopilot`,
          formatDiscussionAutopilotResumeUnrecoverableReason(
            check.preflight.reasonCode,
            check.preflight.reason,
            m,
          ),
        );
        return;
      }
      if (check.preflight._tag === "reauthorize") {
        const lines = formatAutopilotBindingChangeLines(check.preflight);
        setMutatingAutopilot(false);
        const approved = await new Promise<boolean>((resolve) => {
          void Dialog.confirm({
            title: gt`Confirm updated Autopilot settings`,
            message: lines.join("\n"),
            confirmText: gt`Confirm & resume`,
            onConfirm: () => resolve(true),
            onCancel: () => resolve(false),
          });
        });
        if (!approved) return;
        setMutatingAutopilot(true);
        expectedAutopilotId = check.preflight.autopilotId;
        expectedPausedSeq = check.preflight.pausedSeq;
        confirmedBinding = check.preflight.currentBinding;
      } else {
        expectedAutopilotId = check.preflight.autopilotId;
        expectedPausedSeq = check.preflight.pausedSeq;
        confirmedBinding = check.preflight.binding;
      }
    }
    const result = await resumeDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      expectedAutopilotId,
      expectedPausedSeq,
      ...(confirmedBinding === undefined ? {} : { confirmedBinding }),
      resolve: m,
    });
    setMutatingAutopilot(false);
    if (!result.ok && !result.interrupted && result.error) {
      Dialog.alert(gt`Could not resume Autopilot`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleStopAutopilot = async () => {
    if (!run || !canStopActiveAutopilot || mutatingAutopilot) return;
    setMutatingAutopilot(true);
    const result = await stopDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      resolve: m,
    });
    setMutatingAutopilot(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not stop Autopilot`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleCancelStageReview = async (review: DiscussionStageReviewRecord) => {
    if (!run || mutatingStageReview) return;
    setMutatingStageReview(true);
    const result = await cancelDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: review.reviewId,
      resolve: m,
    });
    setMutatingStageReview(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not cancel stage review`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleAcceptStageReview = async (review: DiscussionStageReviewRecord) => {
    if (!run || mutatingStageReview) return;
    setMutatingStageReview(true);
    const result = await resolveDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: review.reviewId,
      resolution: "accepted",
      resolve: m,
    });
    setMutatingStageReview(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not update stage review`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleRerunStageReview = async (plan: DiscussionStageReviewRerunPlan) => {
    if (!run || mutatingStageReview) return;
    setMutatingStageReview(true);
    const result = await rerunDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: plan.record.reviewId,
      resolve: m,
    });
    setMutatingStageReview(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not re-run stage review`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleRearmStageReview = async (plan: DiscussionStageReviewRearmPlan) => {
    if (!run || mutatingStageReview) return;
    const thread = implThreadsById.get(plan.record.threadId);
    if (!thread || thread.archivedAt !== null) {
      Dialog.alert(
        gt`Could not re-arm automatic stage review`,
        gt`Implementation thread is no longer available.`,
      );
      return;
    }
    const targetTurn =
      selectDiscussionImplementationTargetTurn({
        publicTurns,
        discussionHistory: data?.discussionHistory,
      }) ??
      resolvedImplementations.implementations.find(
        (item) => item.link.threadId === plan.record.threadId,
      )?.link.turn ??
      0;
    setMutatingStageReview(true);
    const result = await rearmDiscussionStageReview({
      environmentId,
      runId: run.runId,
      thread,
      turn: targetTurn,
      plan,
      resolve: m,
    });
    setMutatingStageReview(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not re-arm automatic stage review`, result.error);
      return;
    }
    refreshDiscussionDetail();
  };

  const handleOpenImplementOtherModelPicker = () => {
    if (!implementDraft) return;
    const currentSelection =
      implementDraft.customModelSelection ??
      (implementDraft.selectedMemberIndex !== null
        ? (selections[implementDraft.selectedMemberIndex] ?? null)
        : null);
    const implRuntimeMode = resolveDiscussionImplementationRuntimeMode({
      defaultRuntimeMode: projectDefaults.projectSettings.settings.defaultRuntimeMode,
      serverConfig,
      instanceId: currentSelection?.instanceId,
    });
    reopenImplementSheetOnFocusRef.current = true;
    setImplementSheetOpen(false);
    scheduleDiscussionModelPicker(ownerKey, () => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: currentSelection,
        runtimeMode: implRuntimeMode,
        onSelectModel: (selection) => {
          const nextDriver =
            providerForInstance(serverConfig, selection.instanceId)?.driver ?? null;
          setFrozenImplementAttempt(null);
          setImplementPendingLink((current) =>
            current !== null && !current.dirty ? { ...current, dirty: true } : current,
          );
          setImplementDraft((current) =>
            current
              ? applyDiscussionImplementCustomModelSelection(current, selection, nextDriver)
              : current,
          );
        },
        onUpdateOptionSelections: (options) => {
          setFrozenImplementAttempt(null);
          setImplementPendingLink((current) =>
            current !== null && !current.dirty ? { ...current, dirty: true } : current,
          );
          setImplementDraft((current) =>
            current
              ? applyDiscussionImplementCustomModelOptions(current, options, selections)
              : current,
          );
        },
      });
    });
  };

  const handleSubmitImplementation = async () => {
    if (!implementDraft || !run || !project || implementSubmitting) return;
    const effectiveMode = implementDraft.mode;

    setImplementSubmitting(true);
    setImplementError(null);

    // Replay the exact frozen submit payload + idempotency key on retry after uncertain response
    // until the user explicitly edits the draft.
    if (frozenImplementAttempt !== null) {
      const frozenAttempt = frozenImplementAttempt;
      if (frozenAttempt.mode === "continue") {
        const result = await dispatchDiscussionImplementation({
          mode: "continue",
          ...frozenAttempt.payload,
          resolve: m,
        });
        setImplementSubmitting(false);
        if (!result.ok) {
          if (!result.interrupted && result.error) setImplementError(result.error);
          return;
        }
        if (result.linkError !== undefined) {
          setImplementContinuePendingLink({
            threadId: result.threadId,
            payload: frozenAttempt.payload,
            dirty: false,
          });
          setImplementError(result.notice?.message ?? result.linkError);
          return;
        }
        setFrozenImplementAttempt(null);
        setImplementContinuePendingLink(null);
        setImplementPendingLink(null);
        setImplementSheetOpen(false);
        setImplementDraft(null);
        openImplementationThreadRoute(navigation, environmentId, result.threadId);
        return;
      }
      const result = await dispatchDiscussionImplementation({
        mode: "new",
        ...frozenAttempt.payload,
        resolve: m,
      });
      setImplementSubmitting(false);
      const transition = resolveDiscussionImplementSubmitTransition({
        result,
        submittedPayload: frozenAttempt.payload,
        previousPendingLinkRetry: implementPendingLink,
      });
      if (!transition.keepAttemptKey) {
        setFrozenImplementAttempt(null);
      }
      setImplementPendingLink(transition.pendingLinkRetry);
      if (transition.error) {
        setImplementError(transition.error);
      }
      if (transition.notice) {
        showNoticeToast(transition.notice);
      }
      if (transition.closeSheet) {
        setImplementSheetOpen(false);
        setImplementDraft(null);
      }
      if (transition.navigateToThreadId) {
        openImplementationThreadRoute(navigation, environmentId, transition.navigateToThreadId);
      }
      return;
    }

    const hasBlockingStageReviewForSubmit =
      activeStageReview !== null &&
      (activeStageReview.status === "armed" || activeStageReview.status === "reviewing");
    const stageReviewRequest: DiscussionStageReviewRequest | undefined =
      supportsDiscussionStageReview &&
      implementDraft.stageReviewEnabled &&
      !hasBlockingStageReviewForSubmit
        ? {
            ...(implementDraft.stageName.trim() ? { stage: implementDraft.stageName.trim() } : {}),
            ...(implementDraft.stageFocus.trim()
              ? { focus: implementDraft.stageFocus.trim() }
              : {}),
            followUps: implementDraft.stageFollowUps,
            ...(implementDraft.stageAutoSummarize === undefined
              ? {}
              : { autoSummarize: implementDraft.stageAutoSummarize }),
            ...(supportsDiscussionStageAutoRevise && implementDraft.stageMaxAutoRevisions > 0
              ? { maxAutoRevisions: implementDraft.stageMaxAutoRevisions }
              : {}),
          }
        : undefined;
    const resolveStageReviewId = implementDraft.resolveStageReviewId?.trim() || undefined;

    if (effectiveMode === "continue") {
      const isRetryingContinueLink =
        implementContinuePendingLink !== null && !implementContinuePendingLink.dirty;
      let continuePayload: Omit<DispatchDiscussionImplementationContinueInput, "mode" | "resolve">;
      if (isRetryingContinueLink) {
        continuePayload = implementContinuePendingLink.payload;
      } else {
        const targetImpl =
          implementDraft.targetThreadId !== null
            ? (resolvedImplementations.continueCandidates.find(
                (item) => item.link.threadId === implementDraft.targetThreadId,
              ) ?? null)
            : null;
        const targetShell = targetImpl
          ? (implThreadsById.get(targetImpl.link.threadId) ?? null)
          : null;
        if (!targetImpl || !targetShell) {
          setImplementSubmitting(false);
          setImplementError(
            gt`Selected thread is no longer active. Pick another target or switch to New thread.`,
          );
          return;
        }
        const targetDriver =
          providerForInstance(serverConfig, targetShell.modelSelection.instanceId)?.driver ?? null;
        const liveProjection =
          appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom(
              scopeThreadRef(environmentId, targetImpl.link.threadId),
            ),
          )?.projection ?? null;
        const preservedInheritedFrom = resolveDiscussionImplementationInheritedFrom({
          inheritedFrom: targetImpl.link.inheritedFrom,
          threadId: targetImpl.link.threadId,
          contextTransfers: liveProjection?.contextTransfers,
        });
        continuePayload = {
          environmentId,
          runId: run.runId,
          turn: implementDraft.turn,
          projectId: project.id,
          discussionTitle: publicDiscussionTitle,
          brief: implementDraft.brief,
          targetThread: targetShell,
          targetIsRunning: targetImpl.isRunning,
          driverKind: targetDriver,
          idempotencyKey: uuidv4(),
          supportsStageReview: supportsDiscussionStageReview,
          ...(stageReviewRequest !== undefined ? { stageReview: stageReviewRequest } : {}),
          ...(resolveStageReviewId !== undefined ? { resolveStageReviewId } : {}),
          label: formatDiscussionImplementationLabel(targetImpl, members, gt`Implementation`),
          ...(targetImpl.link.member !== undefined ? { member: targetImpl.link.member } : {}),
          ...(preservedInheritedFrom !== undefined
            ? { inheritedFrom: preservedInheritedFrom }
            : {}),
        };
      }
      setFrozenImplementAttempt({ mode: "continue", payload: continuePayload });
      const result = await dispatchDiscussionImplementation({
        mode: "continue",
        ...continuePayload,
        resolve: m,
      });
      setImplementSubmitting(false);
      if (!result.ok) {
        if (!result.interrupted && result.error) {
          setImplementError(result.error);
        }
        return;
      }
      if (result.linkError !== undefined) {
        setImplementContinuePendingLink({
          threadId: result.threadId,
          payload: continuePayload,
          dirty: false,
        });
        setImplementError(result.notice?.message ?? result.linkError);
        return;
      }
      setFrozenImplementAttempt(null);
      setImplementContinuePendingLink(null);
      setImplementPendingLink(null);
      setImplementSheetOpen(false);
      setImplementDraft(null);
      openImplementationThreadRoute(navigation, environmentId, result.threadId);
      return;
    }

    const isRetryingPendingLink = implementPendingLink !== null && !implementPendingLink.dirty;
    let submittedPayload: DiscussionImplementFrozenNewPayload;
    if (isRetryingPendingLink) {
      submittedPayload = implementPendingLink.payload;
    } else {
      const memoryToggle = resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: implementDraft.selectedMemberIndex,
        customModelSelection: implementDraft.customModelSelection,
        inheritMemberMemory: implementDraft.inheritMemberMemory,
        eligibility: implementMemberMemoryEligibility,
        loading: implementMemberMemoryLoading,
        error: implementMemberMemoryError,
      });
      if (supportsDiscussionMemberFork && memoryToggle.blocksSubmit) {
        setImplementSubmitting(false);
        setImplementError(
          memoryToggle.reason === "error"
            ? gt`Could not verify discussion memory. Retry or turn off memory inheritance to start fresh.`
            : gt`Wait for discussion memory eligibility to finish checking.`,
        );
        return;
      }
      const memberIndex = memoryToggle.selectedMemberIndex;
      const modelSelection =
        implementDraft.customModelSelection ??
        (memberIndex !== null ? (selections[memberIndex] ?? null) : null);
      if (!modelSelection) {
        setImplementSubmitting(false);
        setImplementError(gt`Choose a model before starting implementation.`);
        return;
      }
      const selectedProvider = providerForInstance(serverConfig, modelSelection.instanceId);
      const driverKind = selectedProvider?.driver ?? null;
      const implRuntimeMode = resolveDiscussionImplementationRuntimeMode({
        defaultRuntimeMode: projectDefaults.projectSettings.settings.defaultRuntimeMode,
        serverConfig,
        instanceId: modelSelection.instanceId,
      });
      const label =
        memberIndex !== null
          ? (members[memberIndex]?.name ?? modelDisplayLabel(serverConfig, modelSelection))
          : modelDisplayLabel(serverConfig, modelSelection);
      const useSwarm = canUseDiscussionSwarmToggle(driverKind, "new") && implementDraft.useSwarm;
      const inheritMemberMemory =
        supportsDiscussionMemberFork && memoryToggle.effectiveInheritMemberMemory;
      const implementStartPointGate = resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: implementDraft.workspaceMode === "worktree",
        selectedStartBranch: implementDraft.startBranch,
        preview: implementationStartPointPreview,
        previewLoading: implementationStartPointLoading,
        previewError: implementationStartPointError,
      });
      if (implementStartPointGate.blocked) {
        setImplementSubmitting(false);
        setImplementError(
          implementStartPointGate.reason === "loading" ||
            implementStartPointGate.reason === "stale_preview"
            ? gt`Wait for the Git start point to finish verifying.`
            : gt`Could not verify the Git start point for this workspace.`,
        );
        return;
      }
      const startPointSubmission = resolveDiscussionStartPointSubmission({
        workspaceMode: implementDraft.workspaceMode,
        selectedStartBranch: implementDraft.startBranch,
        startPointPreview: implementationStartPointPreview,
        fallbackHeadSha: implementVcsStatus.data?.headSha ?? null,
      });
      const summaryMarkdown = implementDraft.briefIncludesSummarySeed
        ? undefined
        : implementDraft.summaryMarkdown;
      submittedPayload = {
        environmentId,
        runId: run.runId,
        turn: implementDraft.turn,
        projectId: project.id,
        projectCwd: project.workspaceRoot,
        discussionTitle: publicDiscussionTitle,
        brief: implementDraft.brief,
        summaryMarkdown,
        ...(implementDraft.includeHandoffReferences ? { handoffReferences } : {}),
        modelSelection,
        runtimeMode: implRuntimeMode,
        driverKind,
        workspaceMode: implementDraft.workspaceMode,
        baseRef: startPointSubmission.baseRef,
        expectedStartOid: startPointSubmission.expectedStartOid,
        idempotencyKey: uuidv4(),
        supportsMemberMemoryFork: supportsDiscussionMemberFork,
        inheritMemberMemory,
        useSwarm,
        ...(stageReviewRequest !== undefined ? { stageReview: stageReviewRequest } : {}),
        ...(resolveStageReviewId !== undefined ? { resolveStageReviewId } : {}),
        label,
        ...(memberIndex !== null ? { member: memberIndex } : {}),
      };
    }
    setFrozenImplementAttempt({ mode: "new", payload: submittedPayload });

    const result = await dispatchDiscussionImplementation({
      mode: "new",
      ...submittedPayload,
      resolve: m,
    });
    setImplementSubmitting(false);
    const transition = resolveDiscussionImplementSubmitTransition({
      result,
      submittedPayload,
      previousPendingLinkRetry: implementPendingLink,
    });
    if (!transition.keepAttemptKey) {
      setFrozenImplementAttempt(null);
    }
    if (transition.pendingLinkRetry !== null) {
      setImplementPendingLink(transition.pendingLinkRetry);
    } else if (transition.closeSheet) {
      setImplementPendingLink(null);
    }
    if (transition.error !== null) {
      setImplementError(transition.error);
    }
    if (transition.closeSheet) {
      setImplementSheetOpen(false);
      setImplementDraft(null);
    }
    if (transition.notice) {
      showNoticeToast(transition.notice);
    }
    if (transition.navigateToThreadId !== null) {
      openImplementationThreadRoute(navigation, environmentId, transition.navigateToThreadId);
    }
  };

  const handleOpenImplementationThread = (threadId: ThreadId) => {
    openImplementationThreadRoute(navigation, environmentId, threadId);
  };

  const buildStatusQueryItemForImplementation = (
    impl: DiscussionLinkableImplementation,
  ): {
    readonly id: string;
    readonly projectCwd: string;
    readonly worktreePath?: string | null;
    readonly branch?: string | null;
    readonly compareTargetRef?: string | null;
  } | null => {
    const projectCwd = project?.workspaceRoot?.trim();
    if (!projectCwd) return null;
    const isAutopilotTarget =
      autopilotRecord !== null &&
      (autopilotRecord.activeThreadId === impl.link.threadId ||
        autopilotRecord.implementer.continueThreadId === impl.link.threadId);
    const compareTargetRef = isAutopilotTarget
      ? (autopilotDeliveryCompare?.refName ?? autopilotDeliveryCompare?.oid ?? null)
      : null;
    const worktreePath = impl.thread?.worktreePath?.trim() || null;
    const branch = impl.thread?.branch?.trim() || null;
    return {
      id: impl.link.threadId,
      projectCwd,
      ...(worktreePath !== null ? { worktreePath } : {}),
      ...(branch !== null ? { branch } : {}),
      ...(compareTargetRef !== null ? { compareTargetRef } : {}),
    };
  };

  const refreshMergeSheetStatus = async (impl: DiscussionLinkableImplementation) => {
    const item = buildStatusQueryItemForImplementation(impl);
    if (!item) return;
    const reqSeq = ++mergeSheetRequestSeqRef.current;
    setMergeSheet((current) =>
      current && current.impl.link.threadId === impl.link.threadId
        ? applyDiscussionMergeSheetRefreshStart(current)
        : current,
    );
    const fetched = await fetchDiscussionImplementationStatus({
      environmentId,
      item,
      refresh: true,
      resolve: m,
    });
    if (mergeSheetRequestSeqRef.current !== reqSeq) return;
    setMergeSheet((current) => {
      if (!current || current.impl.link.threadId !== impl.link.threadId) return current;
      if (!fetched.ok) {
        return applyDiscussionMergeSheetRefreshError(
          current,
          !fetched.interrupted ? fetched.error : null,
        );
      }
      return applyDiscussionMergeSheetRefreshSuccess(current, {
        nextStatus: fetched.status,
        fallbackOperationId: uuidv4(),
        unverifiedStatusError: formatDiscussionMergeBlockReason({
          reason: "status_unavailable",
          resolve: m,
        }),
      });
    });
  };

  const openMergeSheet = (
    impl: DiscussionLinkableImplementation,
    initialStatus?: VcsImplementationStatusItem | null,
  ) => {
    if (!project?.workspaceRoot || (!canMergeBranch && !canAbortMerge)) return;
    const label =
      impl.thread?.title?.trim() ||
      formatDiscussionImplementationLabel(impl, members, gt`Implementation`);
    setSheetOpen(false);
    setStatusSheetOpen(false);
    setMergeSheet({
      impl,
      label,
      operationId: initialStatus?.activeMergeOperationId ?? uuidv4(),
      status: initialStatus ?? null,
      refreshing: true,
      submitting: false,
      aborting: false,
      cleaningUp: false,
      error: null,
      result: null,
      confirmingAbort: null,
      worktreeRemoved: false,
    });
    void refreshMergeSheetStatus(impl);
  };

  const handleConfirmLocalMerge = async () => {
    if (!mergeSheet || !canMergeBranch || mergeSheet.submitting || mergeSheet.refreshing) return;
    const readiness = canConfirmDiscussionImplementationMerge(mergeSheet.status);
    if (
      !readiness.allowed ||
      !readiness.targetCheckoutPath ||
      !readiness.sourceRef ||
      !readiness.targetRef ||
      !readiness.sourceOid ||
      !readiness.targetOid
    ) {
      setMergeSheet((current) =>
        current
          ? {
              ...current,
              error: formatDiscussionMergeBlockReason({
                reason: readiness.blockReason ?? "status_unavailable",
                resolve: m,
              }),
            }
          : current,
      );
      return;
    }

    const activeTargetThreadId = mergeSheet.impl.link.threadId;
    const activeOperationId = mergeSheet.operationId;
    setMergeSheet((current) =>
      current && current.impl.link.threadId === activeTargetThreadId
        ? { ...current, submitting: true, error: null }
        : current,
    );
    const outcome = await mergeDiscussionImplementationBranch({
      environmentId,
      cwd: readiness.targetCheckoutPath,
      sourceWorktreePath: mergeSheet.status?.worktreePresent
        ? (mergeSheet.impl.thread?.worktreePath ?? null)
        : null,
      sourceRef: readiness.sourceRef,
      targetRef: readiness.targetRef,
      expectedSourceOid: readiness.sourceOid,
      expectedTargetOid: readiness.targetOid,
      operationId: activeOperationId,
      resolve: m,
    });
    if (!outcome.ok) {
      setMergeSheet((current) =>
        current && current.impl.link.threadId === activeTargetThreadId
          ? {
              ...current,
              submitting: false,
              error: !outcome.interrupted ? outcome.error : current.error,
            }
          : current,
      );
      return;
    }

    if (outcome.result._tag === "blocked") {
      const blockedResult = outcome.result;
      setMergeSheet((current) =>
        current && current.impl.link.threadId === activeTargetThreadId
          ? {
              ...current,
              submitting: false,
              error: formatDiscussionMergeBlockReason({
                reason: blockedResult.reason,
                detail: blockedResult.detail,
                resolve: m,
              }),
            }
          : current,
      );
      return;
    }

    const mergeResult = outcome.result;
    setMergeSheet((current) =>
      current && current.impl.link.threadId === activeTargetThreadId
        ? {
            ...current,
            submitting: false,
            error: null,
            result: mergeResult,
            confirmingAbort: null,
          }
        : current,
    );
    if (mergeResult._tag === "merged") {
      showCopyToast(
        gt`Merged ${{ source: mergeResult.sourceRef }} into ${{ target: mergeResult.targetRef }}`,
      );
      void refreshMergeSheetStatus(mergeSheet.impl);
    }
  };

  const executeAbortMerge = async (
    targetCheckoutPath: string,
    operationId: string,
    options?: {
      readonly impl?: DiscussionLinkableImplementation | undefined;
      readonly fromMergeSheet?: boolean | undefined;
    },
  ) => {
    const targetThreadId = options?.impl?.link.threadId ?? null;
    const matchesSheet = (current: DiscussionMergeSheetState | null): boolean =>
      current !== null &&
      (targetThreadId === null || current.impl.link.threadId === targetThreadId);

    setMergeSheet((current) =>
      matchesSheet(current) && current
        ? { ...current, aborting: true, error: null, confirmingAbort: null }
        : current,
    );
    const outcome = await abortDiscussionImplementationMerge({
      environmentId,
      cwd: targetCheckoutPath,
      operationId,
      resolve: m,
    });
    if (!outcome.ok) {
      setMergeSheet((current) =>
        matchesSheet(current) && current
          ? {
              ...current,
              aborting: false,
              confirmingAbort: null,
              error: !outcome.interrupted ? outcome.error : current.error,
            }
          : current,
      );
      if (!outcome.interrupted && outcome.error && !options?.fromMergeSheet) {
        Dialog.alert(gt`Could not abort merge`, outcome.error);
      }
      return;
    }
    if (outcome.result._tag === "blocked") {
      const blockedMessage = formatDiscussionMergeBlockReason({
        reason: outcome.result.reason,
        detail: outcome.result.detail,
        resolve: m,
      });
      setMergeSheet((current) =>
        matchesSheet(current) && current
          ? { ...current, aborting: false, confirmingAbort: null, error: blockedMessage }
          : current,
      );
      if (!options?.fromMergeSheet) {
        Dialog.alert(gt`Could not abort merge`, blockedMessage);
      }
      return;
    }
    showCopyToast(gt`Merge aborted. Target checkout restored.`);
    setMergeSheet((current) =>
      matchesSheet(current) && current
        ? { ...current, aborting: false, result: null, confirmingAbort: null, error: null }
        : current,
    );
    const targetImpl = options?.impl ?? mergeSheet?.impl;
    if (targetImpl && (options?.fromMergeSheet || mergeSheet !== null)) {
      void refreshMergeSheetStatus(targetImpl);
    }
  };

  const handleRequestAbortMerge = (
    targetCheckoutPath: string,
    operationId: string,
    options?: { readonly impl?: DiscussionLinkableImplementation | undefined },
  ) => {
    if (!canAbortMerge) return;
    void Dialog.confirm({
      title: gt`Abort merge?`,
      message: gt`Abort the in-progress merge in ${{ path: targetCheckoutPath }} and restore its previous state? Your implementation branch and worktree will be kept.`,
      confirmText: gt`Abort merge`,
      destructive: true,
      onConfirm: () => {
        void executeAbortMerge(targetCheckoutPath, operationId, {
          impl: options?.impl,
          fromMergeSheet: false,
        });
      },
    });
  };

  const handleConfirmSheetAbortMerge = (targetCheckoutPath: string, operationId: string) => {
    if (!canAbortMerge || !mergeSheet || mergeSheet.refreshing || mergeSheet.aborting) return;
    const activeConflict = resolveDiscussionMergeSheetActiveConflict({
      result: mergeSheet.result,
      status: mergeSheet.status,
    });
    if (
      !isDiscussionMergeAbortConfirmationActive({
        confirmingAbort: mergeSheet.confirmingAbort,
        targetCheckoutPath,
        operationId,
      }) ||
      !isDiscussionMergeAbortConfirmationActive({
        confirmingAbort: mergeSheet.confirmingAbort,
        targetCheckoutPath: activeConflict.targetCheckoutPath,
        operationId: activeConflict.operationId,
      })
    ) {
      setMergeSheet((current) => (current ? { ...current, confirmingAbort: null } : null));
      return;
    }
    void executeAbortMerge(targetCheckoutPath, operationId, {
      impl: mergeSheet.impl,
      fromMergeSheet: true,
    });
  };

  const handleRequestCleanupWorktree = (
    impl: DiscussionLinkableImplementation,
    initialStatus?: VcsImplementationStatusItem | null,
  ) => {
    const projectCwd = project?.workspaceRoot?.trim();
    const worktreePath = impl.thread?.worktreePath?.trim();
    if (!canCleanupWorktree || !projectCwd || !worktreePath) return;
    const isBoundActiveAutopilot =
      isDiscussionAutopilotActive(autopilotRecord) &&
      (autopilotRecord?.activeThreadId === impl.link.threadId ||
        autopilotRecord?.implementer.continueThreadId === impl.link.threadId);
    if (isBoundActiveAutopilot) {
      const message = gt`Stop Autopilot before removing its implementation worktree.`;
      if (mergeSheet !== null && mergeSheet.impl.link.threadId === impl.link.threadId) {
        setMergeSheet((current) => (current ? { ...current, error: message } : null));
      } else {
        Dialog.alert(gt`Cannot remove worktree`, message);
      }
      return;
    }
    const isThreadActive = impl.status === "implementing" || impl.status === "needs_approval";
    const runPrompt = (verifiedStatus: VcsImplementationStatusItem | null) => {
      const readiness = canConfirmDiscussionWorktreeCleanup(verifiedStatus, { isThreadActive });
      if (!readiness.allowed && readiness.blockReason !== null) {
        const message = formatDiscussionWorktreeCleanupBlockReason(readiness.blockReason, m);
        if (mergeSheet !== null && mergeSheet.impl.link.threadId === impl.link.threadId) {
          setMergeSheet((current) => (current ? { ...current, error: message } : null));
        } else {
          Dialog.alert(gt`Cannot remove worktree`, message);
        }
        return;
      }
      const branchLabel = verifiedStatus?.branch?.trim() || impl.thread?.branch?.trim() || null;
      void Dialog.confirm({
        title: gt`Clean up worktree?`,
        message: branchLabel
          ? gt`Remove the clean worktree at ${{ path: worktreePath }}? The local branch ${{ branch: branchLabel }} and thread history will be kept.`
          : gt`Remove the clean worktree at ${{ path: worktreePath }}? Your local Git branches and thread history will be kept.`,
        confirmText: gt`Remove worktree`,
        destructive: true,
        onConfirm: () => {
          void (async () => {
            setMergeSheet((current) =>
              current && current.impl.link.threadId === impl.link.threadId
                ? { ...current, cleaningUp: true, error: null }
                : current,
            );
            const outcome = await cleanupDiscussionImplementationWorktree({
              environmentId,
              projectCwd,
              worktreePath,
              detachIdleThreadId: impl.link.threadId,
              resolve: m,
            });
            if (!outcome.ok) {
              setMergeSheet((current) =>
                current && current.impl.link.threadId === impl.link.threadId
                  ? {
                      ...current,
                      cleaningUp: false,
                      error: !outcome.interrupted ? outcome.error : current.error,
                    }
                  : current,
              );
              if (!outcome.interrupted && outcome.error && mergeSheet === null) {
                Dialog.alert(gt`Could not remove worktree`, outcome.error);
              }
              return;
            }
            showCopyToast(gt`Worktree removed. Local branch kept.`);
            setMergeSheet((current) =>
              current && current.impl.link.threadId === impl.link.threadId
                ? { ...current, cleaningUp: false, worktreeRemoved: true, error: null }
                : current,
            );
            if (mergeSheet !== null && mergeSheet.impl.link.threadId === impl.link.threadId) {
              void refreshMergeSheetStatus(impl);
            }
          })();
        },
      });
    };

    if (initialStatus !== undefined && initialStatus !== null) {
      runPrompt(initialStatus);
      return;
    }
    const queryItem = buildStatusQueryItemForImplementation(impl);
    if (!queryItem) return;
    void fetchDiscussionImplementationStatus({
      environmentId,
      item: queryItem,
      refresh: true,
      resolve: m,
    }).then((fetched) => {
      if (!fetched.ok) {
        if (!fetched.interrupted && fetched.error) {
          Dialog.alert(gt`Could not check worktree`, fetched.error);
        }
        return;
      }
      runPrompt(fetched.status);
    });
  };

  const handleRemoveImplementation = (impl: DiscussionLinkableImplementation) => {
    if (!run) return;
    const runIdToUpdate = run.runId;
    const implLabel =
      impl.thread?.title?.trim() ||
      formatDiscussionImplementationLabel(impl, members, gt`Implementation`);
    const runUnlink = async () => {
      const result = await unlinkDiscussionImplementation({
        environmentId,
        runId: runIdToUpdate,
        threadId: impl.link.threadId,
        resolve: m,
      });
      if (!result.ok) {
        setError(result.error);
      }
    };
    const runDeleteAndUnlink = async () => {
      const result = await deleteAndUnlinkDiscussionImplementation({
        environmentId,
        runId: runIdToUpdate,
        threadId: impl.link.threadId,
        resolve: m,
      });
      if (!result.ok) {
        setError(result.error);
      }
    };
    if (impl.status === "unavailable") {
      void runUnlink();
      return;
    }
    Dialog.alert(
      gt`Remove implementation`,
      canDeleteThread
        ? gt`Delete the implementation thread for ${{ label: implLabel }} or only remove it from this discussion?`
        : gt`Remove ${{ label: implLabel }} from this discussion's implementation list?`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove from list`,
          onPress: () => void runUnlink(),
        },
        ...(canDeleteThread
          ? [
              {
                text: gt`Delete thread`,
                style: "destructive" as const,
                onPress: () => void runDeleteAndUnlink(),
              },
            ]
          : []),
      ],
    );
  };

  const handleStageReviewForImplementation = async (impl: DiscussionLinkableImplementation) => {
    if (!run) return;
    if (!canReviewDiscussionImplementation(impl)) {
      setError(
        gt`This implementation worktree was removed and cannot be reviewed until checked out again.`,
      );
      return;
    }
    if (ended && !allowReopen) {
      setError(gt`This legacy discussion has ended and cannot be reopened.`);
      return;
    }
    const implLabel = formatDiscussionImplementationLabel(impl, members, gt`Implementation`);
    // Read cached VCS status synchronously if available (ZERO eager git.status polling).
    const cachedCwd = impl.thread?.worktreePath ?? project?.workspaceRoot ?? null;
    const cachedVcs = cachedCwd
      ? AsyncResult.getOrElse(
          appAtomRegistry.get(
            vcsEnvironment.status({
              environmentId,
              input: { cwd: cachedCwd },
            }),
          ),
          () => null,
        )
      : null;
    const result = await reopenAndStageDiscussionReview({
      environmentId,
      runId: run.runId,
      threadId: impl.link.threadId,
      discussionEnded: ended,
      implementerLabel: implLabel,
      branch: impl.thread?.branch ?? null,
      isRootWorkspace: impl.thread ? impl.thread.worktreePath === null : false,
      dirty: cachedVcs?.hasWorkingTreeChanges === true,
      resolve: m,
    });
    if (!result.ok && !result.interrupted && result.error) {
      setError(result.error);
    }
  };

  const scopeLabel = formatAudienceLabel(audience, members, gt`Main room`);

  const memberCountText = gt`${plural(
    { count: activeMembers.length },
    {
      one: part`${{ count: activeMembers.length }} member`,
      other: part`${{ count: activeMembers.length }} members`,
    },
  )}`;
  const scopedTotalRounds = historyViewState.hasBoundedHistory
    ? historyViewState.totalTurnsInScope
    : scopedTimeline.length;
  const roundsCountText = gt`${plural(
    { count: scopedTotalRounds },
    {
      one: part`${{ count: scopedTotalRounds }} round`,
      other: part`${{ count: scopedTotalRounds }} rounds`,
    },
  )}`;

  const headerSubtitle =
    input?.mode === "chat"
      ? audience === null
        ? runningProgress && runningProgress.activeCount > 0 && runningProgress.totalCount > 0
          ? gt`${{ active: runningProgress.activeCount }}/${{ total: runningProgress.totalCount }} replying`
          : runningScopes.has("public")
            ? gt`Main room · Replying…`
            : gt`Main room · ${{ members: memberCountText }}`
        : audience.length === 1
          ? gt`Private · ${{ channel: scopeLabel }}`
          : gt`Group · ${{ channel: scopeLabel }}`
      : undefined;

  const openRoomSheet = (nextTab: DiscussionRoomSheetTab) => {
    cancelPendingDiscussionModelPicker(ownerKey);
    if (nextTab === "channels") {
      vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, environmentId);
    }
    setSheetTab(nextTab);
    setSheetOpen(true);
  };

  // Keep titleMenu item ids stable so AndroidAnchoredMenu never remounts mid-stream and iOS stays steady.
  const titleMenuItems: AppBarMenuItem[] = [];
  if (input && input.mode === "chat") {
    titleMenuItems.push({
      id: "scope:public",
      title: gt`Main room`,
      subtitle: runningScopes.has("public") ? gt`Replying…` : memberCountText,
      icon: "bubble.left.and.bubble.right",
      selected: audience === null,
      onPress: () => {
        void Haptics.selectionAsync();
        selectAudience(null);
      },
    });
    for (const branch of branches) {
      const branchKey = audienceScopeKey(branch.audience);
      const branchLabel = formatAudienceLabel(branch.audience, members, gt`Main room`);
      titleMenuItems.push({
        id: `scope:${branchKey}`,
        title: branchLabel,
        ...(runningScopes.has(branchKey) ? { subtitle: gt`Replying…` } : {}),
        icon: branch.audience.length === 1 ? "person.fill" : "person.2",
        selected: sameAudience(audience, branch.audience),
        onPress: () => {
          void Haptics.selectionAsync();
          selectAudience(branch.audience);
        },
      });
    }
    if (audience !== null && !branches.some((branch) => sameAudience(branch.audience, audience))) {
      titleMenuItems.push({
        id: `scope:${scope}`,
        title: scopeLabel,
        icon: audience.length === 1 ? "person.fill" : "person.2",
        selected: true,
        onPress: () => {},
      });
    }
    const dmSubItems: AppBarMenuItem[] = activeMembers.flatMap((memberIndex) => {
      const member = members[memberIndex];
      if (!member) return [];
      return [
        {
          id: `dm:${memberIndex}`,
          title: member.name,
          icon: "person.fill",
          selected: sameAudience(audience, [memberIndex]),
          onPress: () => {
            void Haptics.selectionAsync();
            selectAudience([memberIndex]);
          },
        },
      ];
    });
    if (dmSubItems.length > 0) {
      titleMenuItems.push({
        id: "private-chat-menu",
        title: gt`Private chat with…`,
        icon: "person.fill",
        items: dmSubItems,
      });
    }
    titleMenuItems.push({
      id: "rounds-timeline",
      title: gt({
        context: "discussion app bar menu item opening rounds timeline",
      })`Discussion timeline`,
      ...(scopedTotalRounds > 0 ? { subtitle: roundsCountText } : {}),
      icon: "list.bullet.indent",
      onPress: () => {
        void Haptics.selectionAsync();
        openRoomSheet("rounds");
      },
    });
    titleMenuItems.push({
      id: "manage-channels",
      title: gt`Manage channels…`,
      icon: "slider.horizontal.3",
      onPress: () => {
        void Haptics.selectionAsync();
        openRoomSheet("channels");
      },
    });
  }

  // Max 2 trailing chrome items: person.2 (Members) + ellipsis menu (freeing ~48dp for the title).
  const appBarActions: AppBarAction[] = [];
  if (input && input.mode === "chat") {
    appBarActions.push({
      accessibilityLabel: gt`Members`,
      icon: "person.2",
      onPress: () => {
        void Haptics.selectionAsync();
        openRoomSheet("members");
      },
    });
  }

  const roomMenuItems: AppBarMenuItem[] = [];
  if (canStartDiscussion && run && project && roster && input?.mode === "chat") {
    roomMenuItems.push({
      id: "handoff",
      title: gt`Hand off to new discussion`,
      icon: "bubble.left.and.bubble.right",
      onPress: () => {
        void Haptics.selectionAsync();
        navigation.dispatch(
          StackActions.push("Discussion", {
            mode: "new",
            environmentId,
            projectId: project.id,
            handoff: buildDiscussionHandoffSeed({
              environmentId,
              projectId: project.id,
              runId: run.runId,
              title: publicDiscussionTitle,
              implementations: resolvedImplementations,
              activeMembers,
              selections,
              summaryModel,
              runtimeMode: effectiveRuntimeMode,
              responseMode,
              followUps,
              autoSummarize,
              t3Tools,
            }),
          } satisfies DiscussionRouteParams),
        );
      },
    });
  }
  if (run) {
    roomMenuItems.push({
      id: "copy-link",
      title: gt`Copy discussion link`,
      icon: "link",
      onPress: () => {
        const target = discussionChipCopyTarget(
          { environmentId, runId: run.runId },
          run.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (didCopy) {
            showCopyToast(gt`Copied discussion link`);
          } else {
            Dialog.alert(target.failureTitle, gt`Try copying this discussion again.`);
          }
        });
      },
    });
    roomMenuItems.push({
      id: "copy-id",
      title: gt`Copy discussion ID`,
      icon: "doc.on.doc",
      onPress: () => {
        copyTextWithHaptic(run.runId, { target: "discussion-id" });
        showCopyToast(gt`Copied discussion ID`);
      },
    });
  }
  if (input && input.mode === "chat") {
    roomMenuItems.push({
      id: "rounds-timeline",
      title: gt({
        context: "discussion app bar menu item opening rounds timeline",
      })`Discussion timeline`,
      icon: "list.bullet.indent",
      onPress: () => {
        void Haptics.selectionAsync();
        openRoomSheet("rounds");
      },
    });
    if (canImplement) {
      roomMenuItems.push({
        id: "implement",
        title: hasLiveImplementation ? gt`Send revisions…` : gt`Implement…`,
        icon: "hammer",
        onPress: () => {
          void Haptics.selectionAsync();
          void openImplementSheet();
        },
      });
    }
    if (autopilotDisplay?.canEditRule ? canConfigureAutopilot : canStartNewAutopilot) {
      roomMenuItems.push({
        id: "autopilot",
        title: autopilotDisplay?.canEditRule ? gt`Edit Autopilot rule…` : gt`Autopilot…`,
        icon: "bolt.circle",
        onPress: () => {
          void Haptics.selectionAsync();
          openAutopilotSheet({ forceStartNew: !autopilotDisplay?.canEditRule });
        },
      });
    }
    roomMenuItems.push({
      id: "summarize-latest",
      title: gt`Summarize latest round`,
      icon: "doc.text",
      disabled: !canSummarizeLatest,
      onPress: () => {
        if (!latestScopedTurnItem || !latestSummaryTarget.canSummarize) return;
        void handleSummarize(latestScopedTurnItem.turn, latestSummaryTarget.memberIndex);
      },
    });
  }
  if (run && canUpdate) {
    roomMenuItems.push({
      id: "rename",
      title: gt`Rename…`,
      icon: "pencil",
      onPress: () => lifecycleActions.renameDiscussion(environmentId, run),
    });
    if (!ended) {
      roomMenuItems.push({
        id: pinned ? "unpin" : "pin",
        title: pinned
          ? gt({ context: "verb, unpin the discussion" })`Unpin`
          : gt({ context: "verb, pin the discussion" })`Pin`,
        icon: pinned ? "pin.slash" : "pin",
        onPress: () => {
          void lifecycleActions.togglePin(environmentId, run).then((ok) => {
            if (ok) refreshDiscussionDetail();
          });
        },
      });
    }
    if (ended) {
      if (allowReopen) {
        roomMenuItems.push({
          id: "reopen",
          title: gt({ context: "verb, reopens an ended discussion" })`Reopen`,
          icon: "arrow.uturn.backward",
          onPress: () => {
            void lifecycleActions.reopenDiscussion(environmentId, run, input).then((ok) => {
              if (ok) refreshDiscussionDetail();
            });
          },
        });
      }
    } else if (archived) {
      roomMenuItems.push({
        id: "unarchive",
        title: gt({ context: "verb, unarchives a discussion" })`Unarchive`,
        icon: "arrow.uturn.backward",
        onPress: () => {
          void lifecycleActions.unarchiveDiscussion(environmentId, run).then((ok) => {
            if (ok) refreshDiscussionDetail();
          });
        },
      });
    } else {
      roomMenuItems.push({
        id: "archive",
        title: gt({ context: "verb, archives a sidebar discussion" })`Archive`,
        icon: "archivebox",
        onPress: () => {
          if (!data) return;
          const expectedSnapshot = discussionDestructiveStateSnapshot(data);
          const doArchive = () => {
            void lifecycleActions
              .archiveDiscussion(environmentId, run, {
                expectedSnapshot,
                skipConfirm: true,
              })
              .then((ok) => {
                if (ok) refreshDiscussionDetail();
              });
          };
          if (queuedDiscussion !== null || isDiscussionRunActiveForArchive(run)) {
            void Dialog.confirm({
              title:
                queuedDiscussion !== null
                  ? gt`Archive and discard queued message?`
                  : gt`Archive active discussion?`,
              message:
                queuedDiscussion !== null
                  ? gt`Archiving this discussion will stop any in-flight replies and remove your queued message.`
                  : gt`Archiving this discussion will stop any in-flight replies and discard any queued message.`,
              confirmText: gt({ context: "verb, archives a sidebar discussion" })`Archive`,
              destructive: true,
              onConfirm: doArchive,
            });
            return;
          }
          doArchive();
        },
      });
    }
    roomMenuItems.push({
      id: "delete",
      title: gt({ context: "verb, delete the discussion" })`Delete…`,
      icon: "trash",
      destructive: true,
      onPress: () => lifecycleActions.deleteDiscussion(environmentId, run),
    });
  }
  const appBarMenus: AppBarMenu[] =
    roomMenuItems.length > 0
      ? [{ title: gt`Discussion options`, icon: "ellipsis", items: roomMenuItems }]
      : [];

  const runningBackgroundBranch =
    audience === null
      ? (branches.find((branch) => runningScopes.has(audienceScopeKey(branch.audience))) ?? null)
      : null;
  const topStrip = resolveDiscussionTopStrip({
    implementations: resolvedImplementations.implementations,
    steps: data?.steps ?? [],
    discussionHistory: data?.discussionHistory,
    audience,
    runningBackgroundBranch,
  });

  const showAutopilotBanner = Boolean(
    audience === null && supportsDiscussionAutopilot && autopilotRecord && autopilotDisplay,
  );
  const showActiveStageReviewBanner = Boolean(
    !autopilotOwnsStageReviewBanner(activeStageReview) &&
    audience === null &&
    activeStageReview &&
    activeStageReviewDisplay &&
    !ended &&
    run?.status !== "paused",
  );
  const showFailedStageReviewBanner = Boolean(
    !showActiveStageReviewBanner &&
    !autopilotOwnsStageReviewBanner(latestFailedStageReview) &&
    audience === null &&
    latestFailedStageReview &&
    !ended &&
    !archived &&
    run?.status !== "paused",
  );
  const compactStatus = resolveDiscussionCompactStatusPriority({
    hasAutopilot: showAutopilotBanner,
    autopilotStatus: autopilotRecord?.status ?? null,
    hasActiveStageReview: showActiveStageReviewBanner,
    activeStageReviewStatus: activeStageReview?.status ?? null,
    hasFailedStageReview: showFailedStageReviewBanner,
  });
  const hideTopStripForCompactStatus = shouldSuppressDiscussionTopStripForCompactStatus(
    topStrip?.kind ?? null,
    compactStatus.primary !== null,
  );
  const effectiveTopStrip = hideTopStripForCompactStatus ? null : topStrip;

  const listExtraData = {
    stepsLength: data?.steps.length ?? 0,
    loadedTurnsKey: data?.discussionHistory?.loadedTurns.join(",") ?? "",
    runStartedAt: data?.run.startedAt ?? null,
    formatMessageTime,
    latestAllTurn,
    summarizingTurns,
    summaryModel,
    canUpdate,
    runStatus: run?.status,
    collapsedReplyKeys,
    activityOpenReplyKeys,
    pendingApprovalReplyKeys,
    independentTabByTurn,
    processOpenOverrides,
    canImplement,
    hasLiveImplementation,
    implementations: resolvedImplementations.implementations,
  };

  const renderFeedRow = ({ item: row }: { readonly item: DiscussionFeedRow }) => {
    if (!data) return null;
    if (row.kind === "turn-prompt") {
      const isObservedTurn =
        latestScopedTurnItem !== null && row.turn.turn === latestScopedTurnItem.turn;
      return (
        <DiscussionTurnPromptRow
          environmentId={environmentId}
          turnItem={row.turn}
          activeIndependentMember={row.activeIndependentMember}
          processCollapsed={row.processCollapsed}
          members={members}
          discussionInput={input}
          steps={data.steps}
          sourceById={sourceById}
          quoteById={quoteById}
          runStartedAt={data.run.startedAt}
          formatMessageTime={formatMessageTime}
          pendingMemberIndices={isObservedTurn ? pendingMemberIndicesForLatestTurn : undefined}
          pendingReplyNames={isObservedTurn ? pendingReplyNamesForLatestTurn : undefined}
          onSelectIndependentTab={handleSelectIndependentTab}
          onJumpToRow={handleJumpToRow}
          onOpenReferencedThread={(ref) =>
            openImplementationThreadRoute(navigation, ref.environmentId, ref.threadId)
          }
          onOpenReferencedDiscussion={(ref) =>
            openSourceDiscussionRoute(navigation, ref.environmentId, ref.runId)
          }
        />
      );
    }
    if (row.kind === "process-collapsed") {
      return (
        <DiscussionProcessCollapsedRow
          turn={row.turnIndex}
          replyCount={row.replyCount}
          participatingMembers={row.participatingMembers}
          replyChain={row.replyChain}
          members={members}
          serverConfig={serverConfig}
          onExpand={handleExpandProcess}
        />
      );
    }
    if (row.kind === "process-header") {
      return (
        <DiscussionProcessHeaderRow
          turn={row.turnIndex}
          visibility={row.turn.message.visibility}
          automatic={row.turn.message.automatic}
          replyCount={row.replyCount}
          isTurnRunning={row.isTurnRunning}
          onCollapse={handleCollapseProcess}
        />
      );
    }
    if (row.kind === "process-footer") {
      return <DiscussionProcessFooterRow turn={row.turnIndex} onCollapse={handleCollapseProcess} />;
    }
    if (row.kind === "reply") {
      const rowKey = row.key;
      const hasPending = pendingApprovalReplyKeys.has(rowKey);
      const replyPass = Number(/^reply-\d+-(\d+)-/.exec(row.reply.name)?.[1] ?? 0);
      const turnDelivery = deliveriesByTurn?.get(row.turn.turn);
      const turnFinished =
        ended ||
        row.turn.turn < latestAllTurn ||
        (run !== null &&
          run.status === "waiting" &&
          run.detail === discussionMessageStep(row.turn.turn + 1));
      return (
        <DiscussionReplyRow
          environmentId={environmentId}
          runId={runId}
          runEnded={ended}
          turnFinished={turnFinished}
          runDetail={run?.detail}
          delivery={resolveDiscussionMemberDelivery(turnDelivery, replyPass, row.reply.member)}
          turnStopReason={turnDelivery?.stopReason}
          turnItem={row.turn}
          reply={row.reply}
          latestReplyKeyByThreadMap={latestReplyKeyMap}
          members={members}
          serverConfig={serverConfig}
          formatMessageTime={formatMessageTime}
          collapsed={collapsedReplyKeys.has(rowKey)}
          activityOpen={activityOpenReplyKeys.has(rowKey)}
          hasPendingApproval={hasPending}
          canEditModels={canEditModels}
          canPrivateChat={
            !removedMemberSet.has(row.reply.member) && !sameAudience(audience, [row.reply.member])
          }
          onToggleCollapse={handleToggleReplyCollapse}
          onToggleActivity={handleToggleReplyActivity}
          onMentionMember={handleMentionMember}
          onPrivateChatMember={(memberIndex) => {
            void Haptics.selectionAsync();
            selectAudience([memberIndex]);
          }}
          onEditMemberModel={(memberIndex) => openEditMemberModelPicker(memberIndex, false)}
          onImplementWithMember={
            canImplement &&
            isDiscussionPublicTurn(row.turn.message, members.length) &&
            !removedMemberSet.has(row.reply.member)
              ? (targetTurn, memberIndex) => {
                  void openImplementSheet({ turn: targetTurn, preferredMember: memberIndex });
                }
              : undefined
          }
          onCopiedReply={() => showCopyToast(gt`Copied reply`)}
        />
      );
    }
    const turnStageReviewId = row.turn.message.reviewTarget?.stageReviewId ?? null;
    const turnStageReview =
      audience === null && turnStageReviewId !== null
        ? (stageReviewsByTurn
            .get(row.turn.turn)
            ?.findLast((candidate) => candidate.reviewId === turnStageReviewId) ?? null)
        : null;
    const suppressSummaryImplementForStageReview =
      turnStageReview !== null && turnStageReview.status === "awaiting_confirmation";
    const canImplementTurn =
      canImplement &&
      !suppressSummaryImplementForStageReview &&
      isDiscussionPublicTurn(row.turn.message, members.length);
    return (
      <DiscussionTurnSummaryRow
        environmentId={environmentId}
        runStatus={run?.status ?? "waiting"}
        runEnded={ended}
        latestAllTurn={latestAllTurn}
        turnItem={row.turn}
        steps={data.steps}
        discussionHistory={data.discussionHistory}
        members={members}
        removedMembers={removedMemberSet}
        serverConfig={serverConfig}
        summaryModel={summaryModel}
        formatMessageTime={formatMessageTime}
        canSummarize={canSummarizeAnyTurn}
        summarizing={summarizingTurns.has(row.turn.turn)}
        onSummarize={(targetTurn, memberIndex) => void handleSummarize(targetTurn, memberIndex)}
        canImplement={canImplementTurn}
        hasLiveImplementation={hasLiveImplementation}
        stageReviewSettled={turnStageReview !== null && turnStageReview.status !== "failed"}
        acceptance={
          turnStageReview?.status === "completed" && turnStageReview.resolution === "accepted"
            ? {
                text: stageReviewAcceptance(turnStageReview, m),
                warning: stageReviewNeedsOverride(turnStageReview),
              }
            : undefined
        }
        canStageReview={canStageReview}
        canReopenForReview={canReopenForReview}
        turnImplementations={resolvedImplementations.byTurn.get(row.turn.turn)}
        onImplement={
          canImplementTurn
            ? (targetTurn, summaryMarkdown) => {
                void openImplementSheet({ turn: targetTurn, summaryMarkdown });
              }
            : undefined
        }
        onOpenImplementation={handleOpenImplementationThread}
        onReviewImplementation={(impl) => void handleStageReviewForImplementation(impl)}
      />
    );
  };

  return (
    <DiscussionMarkdownLinkProvider
      environmentId={environmentId}
      workspaceRoot={project?.workspaceRoot ?? null}
    >
      <View className="flex-1 bg-screen">
        <AppBar
          title={title}
          titleMenu={
            titleMenuItems.length > 0
              ? { items: titleMenuItems, paneWidth: panes.contentPaneWidth }
              : undefined
          }
          subtitle={headerSubtitle}
          subtitleAccent={audience !== null}
          onBackToList={goBack}
          actions={appBarActions}
          menus={appBarMenus}
        />

        {/* Lightweight headless approval observers for ONLY the latest turn's 2–5 member threads */}
        {observedLatestReplies.map((entry) => (
          <LatestTurnReplyApprovalObserver
            key={`${entry.stepEnvironmentId}:${entry.threadId}:${entry.replyKey}`}
            environmentId={entry.stepEnvironmentId}
            threadId={entry.threadId}
            turnId={entry.turnId}
            isLatestTurnForThread={entry.isLatestTurnForThread}
            replyKey={entry.replyKey}
            onPendingChange={handlePendingApprovalChange}
          />
        ))}

        <ScreenContent surface="screen">
          {!data ? (
            <View className="flex-1 justify-center px-4">
              <EmptyState
                variant="plain"
                title={
                  detail.error || live.error
                    ? gt`Could not load discussion`
                    : gt`Loading discussion…`
                }
                detail={detail.error ?? live.error ?? gt`One moment.`}
                actionLabel={detail.error || live.error ? gt`Retry` : undefined}
                onAction={
                  detail.error || live.error
                    ? () => {
                        refreshDiscussionDetail();
                        live.refresh();
                      }
                    : undefined
                }
              />
            </View>
          ) : redirectToWorkflowRun ? (
            <View className="flex-1 justify-center px-4">
              <EmptyState
                variant="plain"
                title={gt`Opening workflow run…`}
                detail={gt`This run uses the standard workflow view.`}
              />
            </View>
          ) : (
            <View className="flex-1">
              {/* Single conditional 32dp top strip (never stacked): Needs approval > Private back > Implementing / Ready > Background branch */}
              {effectiveTopStrip !== null ? (
                <View style={barOverlap > 0 ? { marginTop: barOverlap } : undefined}>
                  {effectiveTopStrip.kind === "impl-needs-approval" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Open implementation needing approval`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        handleOpenImplementationThread(
                          effectiveTopStrip.implementation.link.threadId,
                        );
                      }}
                      className="h-8 flex-row items-center justify-between gap-2 border-b border-warning-border bg-warning px-3.5 active:opacity-75"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <SymbolView
                          name="exclamationmark.triangle"
                          size={13}
                          tintColorClassName="accent-warning-foreground"
                        />
                        <Text
                          numberOfLines={1}
                          className="min-w-0 shrink font-t3-semibold text-xs text-warning-foreground"
                        >
                          {gt`${{
                            label: formatDiscussionImplementationLabel(
                              effectiveTopStrip.implementation,
                              members,
                              gt`Implementation`,
                            ),
                          }} needs approval`}
                        </Text>
                      </View>
                      <Text className="shrink-0 font-t3-semibold text-xs text-warning-foreground">
                        {gt({ context: "verb, opens the implementation thread" })`Open`}
                      </Text>
                    </Pressable>
                  ) : effectiveTopStrip.kind === "private-back" ? (
                    <View className="h-8 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/40 px-3.5">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Back to Main room`}
                        hitSlop={6}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          selectAudience(null);
                        }}
                        className="flex-row items-center gap-1.5 active:opacity-70"
                      >
                        <SymbolView
                          name="arrow.left"
                          size={13}
                          tintColorClassName="accent-primary"
                        />
                        <Text className="font-t3-medium text-xs text-primary-text">{gt`Main room`}</Text>
                        {runningScopes.has("public") ? (
                          <View className="size-1.5 rounded-full bg-primary" />
                        ) : null}
                      </Pressable>
                      <Text numberOfLines={1} className="shrink text-2xs text-foreground-muted">
                        {gt`Keeps main room context`}
                      </Text>
                    </View>
                  ) : effectiveTopStrip.kind === "impl-running" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Open running implementation`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        handleOpenImplementationThread(
                          effectiveTopStrip.implementation.link.threadId,
                        );
                      }}
                      className="h-8 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/40 px-3.5 active:opacity-75"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <View className="size-1.5 shrink-0 rounded-full bg-primary" />
                        <Text
                          numberOfLines={1}
                          className="min-w-0 shrink font-t3-medium text-xs text-foreground-secondary"
                        >
                          {gt`${{
                            label: formatDiscussionImplementationLabel(
                              effectiveTopStrip.implementation,
                              members,
                              gt`Implementation`,
                            ),
                          }} · Implementing…`}
                        </Text>
                      </View>
                      <Text className="shrink-0 font-t3-medium text-xs text-primary-text">
                        {gt({ context: "verb, opens the implementation thread" })`Open`}
                      </Text>
                    </Pressable>
                  ) : effectiveTopStrip.kind === "impl-ready" ? (
                    <View className="h-8 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/40 px-3.5">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Open ready implementation`}
                        hitSlop={6}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          handleOpenImplementationThread(
                            effectiveTopStrip.implementation.link.threadId,
                          );
                        }}
                        className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-70"
                      >
                        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
                        <Text
                          numberOfLines={1}
                          className="min-w-0 shrink font-t3-medium text-xs text-foreground"
                        >
                          {gt`${{
                            label: formatDiscussionImplementationLabel(
                              effectiveTopStrip.implementation,
                              members,
                              gt`Implementation`,
                            ),
                          }} · Ready`}
                        </Text>
                      </Pressable>
                      <View className="shrink-0 flex-row items-center gap-2">
                        {canOfferDiscussionImplementationMergeAction({
                          impl: effectiveTopStrip.implementation,
                          canMergeBranch,
                          hasProjectCwd: Boolean(project?.workspaceRoot),
                        }) ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Merge local branch`}
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              openMergeSheet(effectiveTopStrip.implementation);
                            }}
                            className="h-6 items-center justify-center rounded-full border border-border bg-card px-2.5 py-0 active:opacity-75"
                          >
                            <Text className="font-t3-medium text-2xs leading-none text-foreground">
                              {gt({
                                context: "verb, opens local branch merge confirmation",
                              })`Merge`}
                            </Text>
                          </Pressable>
                        ) : null}
                        {canReviewDiscussionImplementation(effectiveTopStrip.implementation) &&
                        (canStageReview || canReopenForReview) ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={ended ? gt`Reopen and review` : gt`Review changes`}
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              void handleStageReviewForImplementation(
                                effectiveTopStrip.implementation,
                              );
                            }}
                            className="h-6 items-center justify-center rounded-full bg-primary px-2.5 py-0 active:opacity-75"
                          >
                            <Text className="font-t3-semibold text-2xs leading-none text-primary-foreground">
                              {ended
                                ? gt`Reopen & review`
                                : gt({
                                    context: "verb, stage implementation for discussion review",
                                  })`Review`}
                            </Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Open implementation thread`}
                          hitSlop={6}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            handleOpenImplementationThread(
                              effectiveTopStrip.implementation.link.threadId,
                            );
                          }}
                          className="active:opacity-70"
                        >
                          <Text className="font-t3-medium text-xs text-primary-text">
                            {gt({ context: "verb, opens the implementation thread" })`Open`}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Jump to active channel`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        selectAudience(effectiveTopStrip.branch.audience);
                      }}
                      className="h-8 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/40 px-3.5 active:opacity-75"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <View className="size-1.5 rounded-full bg-primary" />
                        <Text
                          numberOfLines={1}
                          className="min-w-0 shrink font-t3-medium text-xs text-foreground-secondary"
                        >
                          {gt`${{
                            channel: formatAudienceLabel(
                              effectiveTopStrip.branch.audience,
                              members,
                              gt`Main room`,
                            ),
                          }} is replying…`}
                        </Text>
                      </View>
                      <Text className="shrink-0 font-t3-medium text-xs text-primary-text">
                        {gt({ context: "verb, jump to active channel" })`Open`}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ) : null}

              {/* Status banners */}
              {live.error || detail.error ? (
                <View className="px-3.5 pt-2">
                  <ErrorBanner
                    message={
                      live.error ??
                      detail.error ??
                      gt`Live updates interrupted. Showing last synced state.`
                    }
                  />
                </View>
              ) : null}

              {error ? (
                <View className="px-3.5 pt-2">
                  <ErrorBanner message={error} />
                </View>
              ) : null}

              {archived ? (
                <View className="mx-3.5 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5">
                  <Text className="min-w-0 flex-1 text-xs text-foreground-secondary">
                    <T>
                      This discussion is archived. Sending a message unarchives it automatically.
                    </T>
                  </Text>
                  {canUpdate ? (
                    <Button
                      tone="secondary"
                      size="compact"
                      label={gt`Unarchive`}
                      onPress={() => {
                        if (!run) return;
                        void lifecycleActions.unarchiveDiscussion(environmentId, run).then((ok) => {
                          if (ok) refreshDiscussionDetail();
                        });
                      }}
                    />
                  ) : null}
                </View>
              ) : null}

              {ended ? (
                <View className="mx-3.5 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5">
                  <Text className="min-w-0 flex-1 text-xs text-foreground-secondary">
                    {allowReopen ? (
                      <T>This discussion has ended.</T>
                    ) : (
                      <T>This legacy discussion has ended and cannot be reopened.</T>
                    )}
                  </Text>
                  {canUpdate && allowReopen ? (
                    <Button
                      tone="primary"
                      size="compact"
                      label={gt`Reopen`}
                      onPress={() => {
                        if (!run) return;
                        void lifecycleActions
                          .reopenDiscussion(environmentId, run, input)
                          .then((ok) => {
                            if (ok) refreshDiscussionDetail();
                          });
                      }}
                    />
                  ) : null}
                </View>
              ) : null}

              {run && run.status === "paused" && !ended ? (
                <View className="mx-3.5 mt-2 gap-2 rounded-2xl border border-danger-border bg-danger p-3.5">
                  <Text className="font-t3-semibold text-sm text-danger-foreground">
                    {run.detail?.trim() || gt`This discussion paused after a step failed.`}
                  </Text>
                  {canResume ? (
                    <Button
                      tone="primary"
                      size="compact"
                      label={gt`Resume`}
                      disabled={busy}
                      onPress={() => void handleResumeRun()}
                    />
                  ) : null}
                </View>
              ) : null}

              {removedInAudience.length > 0 ? (
                <View className="mx-3.5 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                  <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
                    <T>This channel includes a removed member and is read-only until restored.</T>
                  </Text>
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Restore`}
                    disabled={!canManageMembers || mutatingMembers}
                    onPress={() => void handleRestoreMembers(removedInAudience)}
                  />
                </View>
              ) : null}

              {/* Compact single-row status bar (keeps transcript space open; full details in Sheet) */}
              {compactStatus.primary !== null ? (
                <View
                  style={
                    effectiveTopStrip === null && barOverlap > 0
                      ? { marginTop: barOverlap }
                      : undefined
                  }
                  className={`flex-row items-center justify-between gap-2 border-b px-3.5 py-2 ${
                    (compactStatus.primary === "autopilot" &&
                      autopilotDisplay?.tone === "warning") ||
                    (compactStatus.primary === "stage-review" &&
                      activeStageReviewDisplay?.tone === "warning") ||
                    compactStatus.primary === "stage-review-failed"
                      ? "border-warning-border bg-warning"
                      : "border-border-subtle bg-grouped-card"
                  }`}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Details`}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setStatusSheetOpen(true);
                    }}
                    className="min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
                  >
                    <View
                      className={`size-2 shrink-0 rounded-full ${
                        (compactStatus.primary === "autopilot" &&
                          autopilotDisplay?.tone === "warning") ||
                        (compactStatus.primary === "stage-review" &&
                          activeStageReviewDisplay?.tone === "warning") ||
                        compactStatus.primary === "stage-review-failed"
                          ? "bg-warning-foreground"
                          : (compactStatus.primary === "autopilot" &&
                                autopilotDisplay?.tone === "success") ||
                              (compactStatus.primary === "stage-review" &&
                                (activeStageReviewDisplay?.tone === "success" ||
                                  activeStageReview?.status === "awaiting_confirmation"))
                            ? "bg-adaptive-emerald-600-400"
                            : "bg-primary"
                      }`}
                    />
                    <Text
                      numberOfLines={1}
                      className={`min-w-0 shrink font-t3-semibold text-xs ${
                        (compactStatus.primary === "autopilot" &&
                          autopilotDisplay?.tone === "warning") ||
                        (compactStatus.primary === "stage-review" &&
                          activeStageReviewDisplay?.tone === "warning") ||
                        compactStatus.primary === "stage-review-failed"
                          ? "text-warning-foreground"
                          : "text-foreground"
                      }`}
                    >
                      {compactStatus.primary === "autopilot"
                        ? autopilotDisplay?.title
                        : compactStatus.primary === "stage-review"
                          ? activeStageReviewDisplay?.title
                          : (failedStageReviewRerunPlan?.bannerTitle ??
                            failedStageReviewRearmPlan?.bannerTitle ??
                            gt`Auto-review skipped · ${{
                              stage: latestFailedStageReview
                                ? formatDiscussionStageReviewStage(latestFailedStageReview.stage, m)
                                : "",
                            }}`)}
                    </Text>
                    {compactStatus.statusCount > 1 ? (
                      <View className="shrink-0 rounded-full bg-card/85 px-1.5 py-0.5">
                        <Text className="font-t3-semibold text-3xs text-foreground">
                          {`+${compactStatus.statusCount - 1}`}
                        </Text>
                      </View>
                    ) : null}
                    <SymbolView
                      name="chevron.down"
                      size={11}
                      tintColorClassName={
                        (compactStatus.primary === "autopilot" &&
                          autopilotDisplay?.tone === "warning") ||
                        (compactStatus.primary === "stage-review" &&
                          activeStageReviewDisplay?.tone === "warning") ||
                        compactStatus.primary === "stage-review-failed"
                          ? "accent-warning-foreground"
                          : "accent-icon-muted"
                      }
                    />
                  </Pressable>

                  <View className="shrink-0 flex-row items-center gap-1.5">
                    {compactStatus.primary === "stage-review" &&
                    activeStageReview &&
                    activeStageReviewDisplay ? (
                      activeStageReview.status === "awaiting_confirmation" ? (
                        activeStageReviewDisplay.tone === "success" && canUpdate ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={acceptLabel}
                            disabled={mutatingStageReview}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              void handleAcceptStageReview(activeStageReview);
                            }}
                            className={`h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75 ${
                              mutatingStageReview ? "opacity-50" : ""
                            }`}
                          >
                            <Text className="font-t3-semibold text-2xs text-primary-foreground">
                              {acceptLabel}
                            </Text>
                          </Pressable>
                        ) : canImplement ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Edit & send revisions…`}
                            disabled={mutatingStageReview}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              void openImplementSheet({
                                ...(activeStageReview.reviewTurn !== undefined
                                  ? { turn: activeStageReview.reviewTurn }
                                  : {}),
                                targetThreadId: activeStageReview.threadId,
                                resolveStageReviewId: activeStageReview.reviewId,
                              });
                            }}
                            className={`h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75 ${
                              mutatingStageReview ? "opacity-50" : ""
                            }`}
                          >
                            <Text className="font-t3-semibold text-2xs text-primary-foreground">
                              {gt`Edit & send revisions…`}
                            </Text>
                          </Pressable>
                        ) : null
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Open thread`}
                          hitSlop={4}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            handleOpenImplementationThread(activeStageReview.threadId);
                          }}
                          className="h-7 items-center justify-center rounded-full border border-border bg-card px-2.5 active:opacity-75"
                        >
                          <Text className="font-t3-medium text-2xs text-foreground">
                            {gt`Open thread`}
                          </Text>
                        </Pressable>
                      )
                    ) : compactStatus.primary === "autopilot" &&
                      autopilotRecord &&
                      autopilotDisplay ? (
                      <>
                        {autopilotRecord.status === "waiting_on_user" &&
                        autopilotRecord.activeThreadId ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Open thread`}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              if (autopilotRecord.activeThreadId) {
                                handleOpenImplementationThread(autopilotRecord.activeThreadId);
                              }
                            }}
                            className="h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75"
                          >
                            <Text className="font-t3-semibold text-2xs text-primary-foreground">
                              {gt`Open thread`}
                            </Text>
                          </Pressable>
                        ) : null}
                        {canMutateAutopilot && autopilotDisplay.canResume ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={
                              autopilotDisplay.resumeActionKind === "reauthorize"
                                ? gt`Confirm & resume`
                                : gt({
                                    context: "verb, resumes discussion autopilot",
                                  })`Resume`
                            }
                            disabled={mutatingAutopilot}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              void handleResumeAutopilot();
                            }}
                            className={`h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75 ${
                              mutatingAutopilot ? "opacity-50" : ""
                            }`}
                          >
                            <Text className="font-t3-semibold text-2xs text-primary-foreground">
                              {autopilotDisplay.resumeActionKind === "reauthorize"
                                ? gt`Confirm & resume`
                                : gt({ context: "verb, resumes discussion autopilot" })`Resume`}
                            </Text>
                          </Pressable>
                        ) : null}
                        {canStopActiveAutopilot && autopilotDisplay.canStop ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={
                              autopilotRecord.status === "running" ||
                              autopilotRecord.status === "waiting_on_user"
                                ? gt`Emergency stop`
                                : gt({ context: "verb, stops discussion autopilot" })`Stop`
                            }
                            disabled={mutatingAutopilot}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                              void handleStopAutopilot();
                            }}
                            className={`h-7 items-center justify-center rounded-full px-2.5 active:opacity-75 ${
                              autopilotRecord.status === "running" ||
                              autopilotRecord.status === "waiting_on_user"
                                ? "bg-danger"
                                : "border border-danger-border bg-danger"
                            } ${mutatingAutopilot ? "opacity-50" : ""}`}
                          >
                            <Text className="font-t3-semibold text-2xs text-danger-foreground">
                              {autopilotRecord.status === "running" ||
                              autopilotRecord.status === "waiting_on_user"
                                ? gt`Emergency stop`
                                : gt({ context: "verb, stops discussion autopilot" })`Stop`}
                            </Text>
                          </Pressable>
                        ) : null}
                        {canMergeDeliveredAutopilot && autopilotDeliveredImplementation ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Merge local branch`}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              openMergeSheet(autopilotDeliveredImplementation);
                            }}
                            className="h-7 items-center justify-center rounded-full border border-border bg-card px-2.5 active:opacity-75"
                          >
                            <Text className="font-t3-medium text-2xs text-foreground">
                              {gt({
                                context: "verb, opens local branch merge confirmation",
                              })`Merge`}
                            </Text>
                          </Pressable>
                        ) : null}
                        {canStartNewAutopilot &&
                        autopilotDisplay.canStart &&
                        !autopilotDisplay.canStop ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Autopilot…`}
                            disabled={mutatingAutopilot}
                            hitSlop={4}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              openAutopilotSheet({ forceStartNew: true });
                            }}
                            className={`h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75 ${
                              mutatingAutopilot ? "opacity-50" : ""
                            }`}
                          >
                            <Text className="font-t3-semibold text-2xs text-primary-foreground">
                              {gt`Autopilot…`}
                            </Text>
                          </Pressable>
                        ) : null}
                      </>
                    ) : compactStatus.primary === "stage-review-failed" &&
                      latestFailedStageReview ? (
                      failedStageReviewRerunPlan &&
                      canUpdate &&
                      failedStageReviewThread !== null &&
                      failedStageReviewThread.archivedAt === null ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={mutatingStageReview}
                          hitSlop={4}
                          onPress={() => void handleRerunStageReview(failedStageReviewRerunPlan)}
                          className="h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75"
                        >
                          <Text className="font-t3-semibold text-2xs text-primary-foreground">
                            {failedStageReviewRerunPlan.actionLabel}
                          </Text>
                        </Pressable>
                      ) : failedStageReviewRearmPlan &&
                        canStartDiscussionImplementation &&
                        failedStageReviewThread !== null &&
                        failedStageReviewThread.archivedAt === null ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={mutatingStageReview}
                          hitSlop={4}
                          onPress={() => void handleRearmStageReview(failedStageReviewRearmPlan)}
                          className="h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75"
                        >
                          <Text className="font-t3-semibold text-2xs text-primary-foreground">
                            {failedStageReviewRearmPlan.actionLabel}
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          hitSlop={4}
                          onPress={() =>
                            openImplementationThreadRoute(
                              navigation,
                              environmentId,
                              latestFailedStageReview.threadId,
                            )
                          }
                          className="h-7 items-center justify-center rounded-full border border-warning-border bg-card/70 px-2.5 active:opacity-75"
                        >
                          <Text className="font-t3-medium text-2xs text-foreground">
                            {gt`Open thread`}
                          </Text>
                        </Pressable>
                      )
                    ) : null}
                  </View>
                </View>
              ) : null}

              {/* Flattened scrollable transcript + floating scroll-to-bottom button */}
              <View className="relative flex-1">
                <LegendList
                  key={viewScopeKey}
                  ref={listRef}
                  renderScrollComponent={NativeScrollView}
                  recycleItems={false}
                  scrollsChildToFocus={false}
                  maintainVisibleContentPosition
                  initialScrollAtEnd={effectiveIsAtLatest && requestedFocus === null}
                  onReady={() => {
                    listReadyScopeRef.current = viewScopeKey;
                    flushPendingScroll({ viewScopeKey, effectiveIsAtLatest, feedRows });
                  }}
                  data={feedRows}
                  keyExtractor={(row) => row.key}
                  getItemType={(row) => row.kind}
                  extraData={listExtraData}
                  estimatedItemSize={260}
                  className="flex-1"
                  contentInsetAdjustmentBehavior="automatic"
                  keyboardDismissMode="on-drag"
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ paddingBottom: 20, paddingTop: 4 }}
                  onScroll={handleListScroll}
                  scrollEventThrottle={64}
                  ListHeaderComponent={
                    (audience !== null && totalBranchContextCount > 0) ||
                    (feedRows.length > 0 &&
                      (effectiveHasMoreEarlier ||
                        historyViewState.loadingEarlier ||
                        historyViewState.earlierError !== null ||
                        historyViewState.expanded)) ? (
                      <View className="gap-2 px-3.5 py-2.5">
                        {audience !== null && totalBranchContextCount > 0 ? (
                          <View className="overflow-hidden rounded-2xl border border-border-subtle bg-grouped-card">
                            <Pressable
                              accessibilityRole="button"
                              accessibilityState={{ expanded: isBranchContextOpen }}
                              onPress={handleToggleBranchContext}
                              className="flex-row items-center justify-between gap-2 px-3.5 py-2.5 active:opacity-75"
                            >
                              <View className="min-w-0 flex-1 flex-row items-center gap-2">
                                <SymbolView
                                  name="bubble.left.and.bubble.right"
                                  size={13}
                                  tintColorClassName="accent-icon-muted"
                                />
                                <Text
                                  numberOfLines={1}
                                  className="min-w-0 flex-1 font-t3-medium text-xs text-foreground-secondary"
                                >
                                  {totalPublicContextCount > 0 && totalIndependentContextCount > 0
                                    ? gt`${plural(
                                        { count: totalBranchContextCount },
                                        {
                                          one: part`Inherited context (${{ count: totalBranchContextCount }} round · ${{ publicCount: totalPublicContextCount }} public, ${{ independentCount: totalIndependentContextCount }} independent)`,
                                          other: part`Inherited context (${{ count: totalBranchContextCount }} rounds · ${{ publicCount: totalPublicContextCount }} public, ${{ independentCount: totalIndependentContextCount }} independent)`,
                                        },
                                      )}`
                                    : totalPublicContextCount > 0
                                      ? gt`${plural(
                                          { count: totalPublicContextCount },
                                          {
                                            one: part`Inherited context (${{ count: totalPublicContextCount }} public round)`,
                                            other: part`Inherited context (${{ count: totalPublicContextCount }} public rounds)`,
                                          },
                                        )}`
                                      : gt`${plural(
                                          { count: totalIndependentContextCount },
                                          {
                                            one: part`Inherited context (${{ count: totalIndependentContextCount }} independent round)`,
                                            other: part`Inherited context (${{ count: totalIndependentContextCount }} independent rounds)`,
                                          },
                                        )}`}
                                </Text>
                              </View>
                              <SymbolView
                                name={isBranchContextOpen ? "chevron.down" : "chevron.right"}
                                size={12}
                                tintColorClassName="accent-chevron"
                              />
                            </Pressable>

                            {isBranchContextOpen ? (
                              <View className="gap-2 border-t border-border-subtle px-3.5 py-2.5">
                                {remainingEarlierBranchContextCount > 0 ? (
                                  <View className="items-center gap-1.5">
                                    <Button
                                      tone="secondary"
                                      size="compact"
                                      icon="chevron.up"
                                      loading={historyViewState.loadingEarlier}
                                      disabled={historyViewState.loadingEarlier}
                                      label={
                                        historyViewState.loadingEarlier
                                          ? gt`Loading earlier rounds…`
                                          : gt`${plural(
                                              { count: remainingEarlierBranchContextCount },
                                              {
                                                one: part`Show earlier (${{ count: remainingEarlierBranchContextCount }} round)`,
                                                other: part`Show earlier (${{ count: remainingEarlierBranchContextCount }} rounds)`,
                                              },
                                            )}`
                                      }
                                      onPress={handleShowEarlierBranchContext}
                                    />
                                    {unloadedBranchContextCount > 0 &&
                                    historyViewState.earlierError !== null &&
                                    !historyViewState.loadingEarlier ? (
                                      <View className="items-center gap-1">
                                        <Text className="text-center text-xs text-foreground-muted">
                                          {gt`Could not load earlier rounds.`}
                                        </Text>
                                        <Button
                                          tone="secondary"
                                          size="compact"
                                          label={gt`Retry`}
                                          onPress={handleRetryLoadEarlier}
                                        />
                                      </View>
                                    ) : null}
                                  </View>
                                ) : null}

                                {visibleBranchContext.map((item) => {
                                  const questionSummary = discussionQueuedSummary(item.message, m);
                                  const completedReplies = item.replies.filter(
                                    (reply) =>
                                      reply.step?.status === "completed" &&
                                      typeof reply.step.result === "string" &&
                                      reply.step.result.trim().length > 0 &&
                                      reply.step.result.trim() !== DISCUSSION_PASS,
                                  );
                                  return (
                                    <View
                                      key={`branch-ctx:${item.kind}:${item.turn}`}
                                      className="gap-1 rounded-xl border border-border-subtle bg-card px-3 py-2"
                                    >
                                      <View className="flex-row items-center justify-between gap-2">
                                        <Text className="font-t3-medium text-3xs text-foreground-muted">
                                          {item.kind === "independent"
                                            ? gt`Independent`
                                            : gt`Main room`}
                                        </Text>
                                        <Text className="text-3xs tabular-nums text-foreground-tertiary">
                                          {gt`Round ${{ count: item.turn + 1 }}`}
                                        </Text>
                                      </View>
                                      {questionSummary ? (
                                        <Text
                                          numberOfLines={2}
                                          className="font-t3-medium text-xs text-foreground"
                                        >
                                          {questionSummary}
                                        </Text>
                                      ) : null}
                                      {completedReplies.slice(0, 3).map((reply) => {
                                        const memberName =
                                          members[reply.member]?.name ??
                                          gt`Member ${{ index: reply.member + 1 }}`;
                                        const replyPreview = discussionPlainSummary(
                                          typeof reply.step?.result === "string"
                                            ? reply.step.result
                                            : "",
                                        );
                                        if (!replyPreview) return null;
                                        return (
                                          <Text
                                            key={`branch-ctx-reply:${item.turn}:${reply.name}`}
                                            numberOfLines={2}
                                            className="text-2xs text-foreground-secondary"
                                          >
                                            {[memberName, replyPreview].join(" · ")}
                                          </Text>
                                        );
                                      })}
                                    </View>
                                  );
                                })}
                              </View>
                            ) : null}
                          </View>
                        ) : null}

                        {feedRows.length > 0 &&
                        (effectiveHasMoreEarlier ||
                          historyViewState.loadingEarlier ||
                          historyViewState.earlierError !== null ||
                          historyViewState.expanded) ? (
                          <View className="items-center gap-2">
                            <View className="flex-row flex-wrap items-center justify-center gap-2">
                              {effectiveHasMoreEarlier || historyViewState.loadingEarlier ? (
                                <Button
                                  tone="secondary"
                                  size="compact"
                                  icon="chevron.up"
                                  loading={historyViewState.loadingEarlier}
                                  disabled={historyViewState.loadingEarlier}
                                  label={
                                    historyViewState.loadingEarlier
                                      ? gt`Loading earlier rounds…`
                                      : effectiveHiddenEarlierCount > 0
                                        ? gt`${plural(
                                            { count: effectiveHiddenEarlierCount },
                                            {
                                              one: part`Load earlier (${{ count: effectiveHiddenEarlierCount }} round)`,
                                              other: part`Load earlier (${{ count: effectiveHiddenEarlierCount }} rounds)`,
                                            },
                                          )}`
                                        : gt`Load earlier rounds`
                                  }
                                  accessibilityLabel={gt`Load earlier rounds`}
                                  onPress={handleLoadEarlier}
                                />
                              ) : null}

                              {historyViewState.hasBoundedHistory &&
                              historyViewState.expanded &&
                              !historyViewState.loadingEarlier ? (
                                <Button
                                  tone="secondary"
                                  size="compact"
                                  icon="chevron.down"
                                  label={gt`Show recent rounds`}
                                  accessibilityLabel={gt`Show recent rounds`}
                                  onPress={handleCollapseEarlier}
                                />
                              ) : null}
                            </View>

                            {historyViewState.earlierError !== null &&
                            !historyViewState.loadingEarlier ? (
                              <View className="items-center gap-1.5">
                                <Text className="text-center text-xs text-foreground-muted">
                                  {gt`Could not load earlier rounds.`}
                                </Text>
                                <Button
                                  tone="secondary"
                                  size="compact"
                                  label={gt`Retry`}
                                  onPress={handleRetryLoadEarlier}
                                />
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    ) : null
                  }
                  ListFooterComponent={
                    effectiveHiddenNewerCount > 0 ||
                    (historyViewState.hasBoundedHistory &&
                      historyViewState.expanded &&
                      !historyViewState.loadingEarlier &&
                      feedRows.length > 0) ? (
                      <View className="flex-row flex-wrap items-center justify-center gap-2 px-4 py-3">
                        {effectiveHiddenNewerCount > 0 ? (
                          <>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Show more`}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setTurnWindowState({
                                  scopeKey: viewScopeKey,
                                  window: expandDiscussionTurnWindowNewer(
                                    scopedTimeline.length,
                                    activeTurnWindow,
                                  ),
                                });
                              }}
                              className="flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 active:opacity-75"
                            >
                              <Text className="font-t3-medium text-xs text-foreground-secondary">
                                {gt`Show more (+${{
                                  count: Math.min(
                                    DISCUSSION_WINDOW_STEP_TURNS,
                                    effectiveHiddenNewerCount,
                                  ),
                                }})`}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Latest turn`}
                              onPress={handleJumpToLatest}
                              className="flex-row items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 active:opacity-75"
                            >
                              <Text className="font-t3-semibold text-xs text-primary-foreground">
                                {gt`Latest turn`}
                              </Text>
                            </Pressable>
                          </>
                        ) : null}
                        {historyViewState.hasBoundedHistory &&
                        historyViewState.expanded &&
                        !historyViewState.loadingEarlier ? (
                          <Button
                            tone="secondary"
                            size="compact"
                            icon="chevron.down"
                            label={gt`Show recent rounds`}
                            accessibilityLabel={gt`Show recent rounds`}
                            onPress={handleCollapseEarlier}
                          />
                        ) : null}
                      </View>
                    ) : null
                  }
                  ListEmptyComponent={
                    <View className="px-4 pt-12">
                      {historyViewState.loadingEarlier ? (
                        <EmptyState
                          variant="plain"
                          title={gt`Loading earlier rounds…`}
                          detail={gt`One moment.`}
                        />
                      ) : historyViewState.earlierError !== null && effectiveHasMoreEarlier ? (
                        <EmptyState
                          variant="plain"
                          title={gt`Could not load earlier rounds.`}
                          detail={gt`Check your connection and try again.`}
                          actionLabel={gt`Retry`}
                          onAction={handleRetryLoadEarlier}
                        />
                      ) : effectiveHasMoreEarlier ? (
                        <EmptyState
                          variant="plain"
                          title={
                            effectiveHiddenEarlierCount > 0
                              ? gt`${plural(
                                  { count: effectiveHiddenEarlierCount },
                                  {
                                    one: part`${{ count: effectiveHiddenEarlierCount }} earlier round`,
                                    other: part`${{ count: effectiveHiddenEarlierCount }} earlier rounds`,
                                  },
                                )}`
                              : gt`Load earlier rounds`
                          }
                          detail={gt`Earlier rounds in ${{ channel: scopeLabel }} have not been loaded yet.`}
                          actionLabel={gt`Load earlier rounds`}
                          onAction={handleLoadEarlier}
                        />
                      ) : (
                        <EmptyState
                          variant="plain"
                          title={gt`No messages in ${{ channel: scopeLabel }}`}
                          detail={
                            audience === null
                              ? gt`Send a message below to kick off the next round.`
                              : gt`Start a private side conversation with ${{ channel: scopeLabel }}. They keep context from the main room.`
                          }
                        />
                      )}
                    </View>
                  }
                  renderItem={renderFeedRow}
                />

                {(showScrollToBottom || !effectiveIsAtLatest) && feedRows.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Scroll to bottom`}
                    hitSlop={6}
                    onPress={handleJumpToLatest}
                    className="absolute bottom-3 right-3 size-10 items-center justify-center rounded-full border border-border bg-card shadow-sm active:opacity-75"
                  >
                    <SymbolView
                      name="arrow.down"
                      size={16}
                      tintColorClassName="accent-foreground"
                    />
                  </Pressable>
                ) : null}

                {copyToast ? (
                  <View pointerEvents="box-none" className="absolute inset-x-3 bottom-3">
                    <Toast
                      singleLine
                      tone="success"
                      message={copyToast.message}
                      onDismiss={() => setCopyToast(null)}
                    />
                  </View>
                ) : null}
              </View>

              {/* Composer pinned above keyboard */}
              <KeyboardStickyView
                offset={{ closed: 0, opened: Math.max(0, composerBottomInset - 8) }}
              >
                <DiscussionComposer
                  environmentId={environmentId}
                  draftKey={draftKey}
                  label={title}
                  serverConfig={serverConfig}
                  recipientSelections={selections.filter((_, i) => recipients.includes(i))}
                  readPrompt={() => readDiscussionDraftsForRun(environmentId, runId)[scope] ?? ""}
                  onOpenDraft={() => requestDiscussionFocus(environmentId, runId, audience)}
                  prompt={currentPrompt}
                  onChangePrompt={(text) => setPromptForScope(scope, text)}
                  placeholder={
                    audience === null
                      ? gt`Message the room…`
                      : gt`Message ${{ channel: scopeLabel }}…`
                  }
                  inputRef={composerInputRef}
                  responseMode={effectiveResponseMode}
                  canUseMultiMemberModes={canUseMultiMemberModes}
                  followUps={followUps}
                  autoSummarize={autoSummarize}
                  includeHistory={includeHistory}
                  priorRoundCount={priorRoundCount}
                  runtimeMode={effectiveRuntimeMode}
                  runtimeModeChoices={runtimeModeState.choices}
                  t3Tools={t3Tools}
                  onOpenOptions={() => {
                    cancelPendingDiscussionModelPicker(ownerKey);
                    setOptionsSheetOpen(true);
                  }}
                  mentionMembers={activeEligible.flatMap((index) => {
                    const member = members[index];
                    if (!member) return [];
                    const provider = providerForInstance(serverConfig, member.instanceId);
                    const account = resolveDiscussionAccountDisplay({
                      instanceId: member.instanceId,
                      providers: autopilotAccountProviders,
                      protocolName: member.name,
                      peerInstanceIds: members.map((item) => item.instanceId),
                    });
                    return [
                      {
                        index,
                        name: member.name,
                        accountTag: account.tag,
                        ...(provider
                          ? { provider: { driver: provider.driver, iconUrl: provider.iconUrl } }
                          : {}),
                      },
                    ];
                  })}
                  allMembers={members}
                  queuedMessage={queuedDiscussion?.message ?? null}
                  canMutateQueue={canMutateQueue}
                  queueDisabledReason={queueDisabledReason}
                  onSendQueuedNow={
                    queuedDiscussion?.message.reviewTarget?.stageReviewId === undefined
                      ? () => void handleSendQueuedNow()
                      : undefined
                  }
                  onCancelQueued={handleCancelQueued}
                  canStop={canStop}
                  onStop={handleStop}
                  canResume={canResume}
                  onResume={() => void handleResumeRun()}
                  pendingApprovalTarget={pendingApprovalTarget}
                  onPressPendingApproval={handleJumpToPendingApproval}
                  runningProgress={runningProgress}
                  stagedReview={audience === null && !ended ? stagedReview : null}
                  onClearStagedReview={() => clearStagedDiscussionReview(environmentId, runId)}
                  selectedReferences={currentSelectedReferences}
                  onRemoveReference={(contextId) =>
                    setSelectedReferencesForScope(
                      scope,
                      currentSelectedReferences.filter((item) => item.contextId !== contextId),
                    )
                  }
                  onOpenReferencePicker={!ended ? () => setReferencePickerOpen(true) : undefined}
                  busy={busy}
                  disabledReason={composerDisabledReason}
                  onSend={(opts) => void handleSend(opts)}
                  bottomInset={composerBottomInset}
                />
              </KeyboardStickyView>

              {referencePickerOpen ? (
                <DiscussionReferencePickerSheet
                  environmentId={environmentId}
                  currentRunId={runId}
                  threadShells={pickerThreadShells}
                  discussions={pickerDiscussions}
                  selectedReferences={currentSelectedReferences}
                  onChangeReferences={(next) => setSelectedReferencesForScope(scope, next)}
                  onClose={() => setReferencePickerOpen(false)}
                />
              ) : null}

              {/* Turn options native Sheet */}
              {optionsSheetOpen ? (
                <DiscussionTurnOptionsSheet
                  responseMode={effectiveResponseMode}
                  onChangeResponseMode={setResponseMode}
                  canUseMultiMemberModes={canUseMultiMemberModes}
                  followUps={followUps}
                  onChangeFollowUps={setFollowUps}
                  autoSummarize={autoSummarize}
                  onChangeAutoSummarize={setAutoSummarize}
                  includeHistory={includeHistory}
                  onChangeIncludeHistory={setIncludeHistory}
                  priorRoundCount={priorRoundCount}
                  runtimeMode={effectiveRuntimeMode}
                  runtimeModeChoices={runtimeModeState.choices}
                  onChangeRuntimeMode={setRuntimeMode}
                  t3Tools={t3Tools}
                  onChangeT3Tools={setT3Tools}
                  aiFollowUpInherit={effectiveAiFollowUpInherit}
                  onChangeAiFollowUpInherit={
                    canEditAiFollowUpConfig
                      ? (enabled, committedFollowUps) =>
                          void syncAiFollowUpConfig({
                            enabled,
                            followUpsOverride: committedFollowUps,
                          })
                      : undefined
                  }
                  busy={busy}
                  onClose={(committedFollowUps) => {
                    setOptionsSheetOpen(false);
                    if (effectiveAiFollowUpInherit) {
                      void syncAiFollowUpConfig({
                        enabled: true,
                        followUpsOverride: committedFollowUps,
                      });
                    }
                  }}
                />
              ) : null}

              {/* Channels, Rounds & Members native Sheet */}
              {sheetOpen ? (
                <DiscussionRoomSheet
                  environmentId={environmentId}
                  initialTab={sheetTab}
                  timeline={timeline}
                  scopedTimeline={scopedTimeline}
                  steps={data.steps}
                  discussionHistory={data.discussionHistory}
                  runStartedAt={data.run.startedAt}
                  formatMessageTime={formatMessageTime}
                  members={members}
                  activeMembers={activeMembers}
                  removedMembers={removedMembers}
                  selections={selections}
                  serverConfig={serverConfig}
                  audience={audience}
                  runActive={!ended}
                  summaryModel={summaryModel}
                  collapsibleTurnNumbers={collapsibleProcessState.collapsibleTurnNumbers}
                  runningTurnNumbers={collapsibleProcessState.runningTurnNumbers}
                  hasExpandedProcesses={collapsibleProcessState.hasExpandedProcesses}
                  canEditModels={canEditModels}
                  canManageMembers={canManageMembers}
                  memberManageDisabledReason={memberManageDisabledReason}
                  canEditSummaryModel={canEditSummaryModel}
                  mutating={mutatingMembers}
                  onSelectAudience={selectAudience}
                  onCollapseAllProcesses={() => setAllProcessOverrides(false)}
                  onExpandAllProcesses={() => setAllProcessOverrides(true)}
                  onJumpToTurn={handleJumpToTurn}
                  onEditMemberModel={(memberIndex) => openEditMemberModelPicker(memberIndex, true)}
                  onAddMember={openAddMemberPicker}
                  onRemoveMember={(memberIndex) => {
                    const memberName = members[memberIndex]?.name ?? "";
                    void Dialog.confirm({
                      title: gt`Remove member?`,
                      message: gt`Remove ${{ name: memberName }} from future rounds? You can restore them later.`,
                      confirmText: gt`Remove`,
                      destructive: true,
                      onConfirm: () => void handleRemoveMember(memberIndex),
                    });
                  }}
                  onRestoreMember={(memberIndex) => void handleRestoreMembers([memberIndex])}
                  onEditSummaryModel={openSummaryModelPicker}
                  onClearSummaryModel={() => void handleSetSummaryModel(null)}
                  implementations={resolvedImplementations.implementations}
                  projectCwd={project?.workspaceRoot ?? null}
                  autopilotRecord={autopilotRecord}
                  canStageReview={canStageReview}
                  canReopenForReview={canReopenForReview}
                  canMergeBranch={canMergeBranch}
                  canAbortMerge={canAbortMerge}
                  canRemoveWorktree={canCleanupWorktree}
                  onOpenImplementation={handleOpenImplementationThread}
                  onReviewImplementation={(impl) => void handleStageReviewForImplementation(impl)}
                  onMergeImplementation={(impl, status) => openMergeSheet(impl, status)}
                  onAbortImplementationMerge={(impl, status) => {
                    if (status.targetCheckoutPath && status.activeMergeOperationId) {
                      handleRequestAbortMerge(
                        status.targetCheckoutPath,
                        status.activeMergeOperationId,
                        { impl },
                      );
                    }
                  }}
                  onCleanupImplementationWorktree={(impl, status) =>
                    handleRequestCleanupWorktree(impl, status)
                  }
                  onRemoveImplementation={run && canUpdate ? handleRemoveImplementation : undefined}
                  onClose={() => setSheetOpen(false)}
                />
              ) : null}

              {/* Local branch merge confirmation & conflict resolution Sheet */}
              {!sheetOpen && !statusSheetOpen && mergeSheet !== null ? (
                <DiscussionMergeBranchSheet
                  state={mergeSheet}
                  canMergeBranch={canMergeBranch}
                  canAbortMerge={canAbortMerge}
                  canRemoveWorktree={
                    canCleanupWorktree &&
                    !(
                      isDiscussionAutopilotActive(autopilotRecord) &&
                      (autopilotRecord?.activeThreadId === mergeSheet.impl.link.threadId ||
                        autopilotRecord?.implementer.continueThreadId ===
                          mergeSheet.impl.link.threadId)
                    )
                  }
                  onRefreshStatus={() => void refreshMergeSheetStatus(mergeSheet.impl)}
                  onConfirmMerge={() => void handleConfirmLocalMerge()}
                  onStartAbortConfirm={(targetCheckoutPath, operationId) => {
                    setMergeSheet((current) =>
                      current && current.impl.link.threadId === mergeSheet.impl.link.threadId
                        ? { ...current, confirmingAbort: { targetCheckoutPath, operationId } }
                        : current,
                    );
                  }}
                  onCancelAbortConfirm={() => {
                    setMergeSheet((current) =>
                      current ? { ...current, confirmingAbort: null } : null,
                    );
                  }}
                  onConfirmAbort={(targetCheckoutPath, operationId) =>
                    handleConfirmSheetAbortMerge(targetCheckoutPath, operationId)
                  }
                  onRequestCleanupWorktree={() =>
                    handleRequestCleanupWorktree(mergeSheet.impl, mergeSheet.status)
                  }
                  onClose={() => {
                    if (!mergeSheet.submitting && !mergeSheet.aborting && !mergeSheet.cleaningUp) {
                      setMergeSheet(null);
                    }
                  }}
                />
              ) : null}

              {/* Expanded Autopilot & Stage Review status Sheet */}
              {statusSheetOpen && compactStatus.statusCount > 0 ? (
                <Sheet
                  title={
                    compactStatus.primary === "autopilot"
                      ? gt`Discussion Autopilot`
                      : gt`Stage review`
                  }
                  onClose={() => setStatusSheetOpen(false)}
                >
                  <ScrollView
                    contentContainerStyle={{
                      paddingHorizontal: 16,
                      paddingTop: 12,
                      paddingBottom: 24,
                      gap: 12,
                    }}
                  >
                    {hideTopStripForCompactStatus &&
                    topStrip &&
                    (topStrip.kind === "impl-ready" || topStrip.kind === "impl-running") ? (
                      <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-2.5">
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setStatusSheetOpen(false);
                            handleOpenImplementationThread(topStrip.implementation.link.threadId);
                          }}
                          className="min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
                        >
                          <View
                            className={`size-2 shrink-0 rounded-full ${
                              topStrip.kind === "impl-ready"
                                ? "bg-adaptive-emerald-600-400"
                                : "bg-primary"
                            }`}
                          />
                          <Text
                            numberOfLines={1}
                            className="min-w-0 shrink font-t3-medium text-xs text-foreground"
                          >
                            {topStrip.kind === "impl-ready"
                              ? gt`${{
                                  label: formatDiscussionImplementationLabel(
                                    topStrip.implementation,
                                    members,
                                    gt`Implementation`,
                                  ),
                                }} · Ready`
                              : gt`${{
                                  label: formatDiscussionImplementationLabel(
                                    topStrip.implementation,
                                    members,
                                    gt`Implementation`,
                                  ),
                                }} · Implementing…`}
                          </Text>
                        </Pressable>
                        <View className="shrink-0 flex-row items-center gap-2">
                          {topStrip.kind === "impl-ready" &&
                          canOfferDiscussionImplementationMergeAction({
                            impl: topStrip.implementation,
                            canMergeBranch,
                            hasProjectCwd: Boolean(project?.workspaceRoot),
                          }) ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Merge local branch`}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                openMergeSheet(topStrip.implementation);
                              }}
                              className="h-7 items-center justify-center rounded-full border border-border bg-card px-2.5 active:opacity-75"
                            >
                              <Text className="font-t3-medium text-2xs text-foreground">
                                {gt({
                                  context: "verb, opens local branch merge confirmation",
                                })`Merge`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {topStrip.kind === "impl-ready" &&
                          canReviewDiscussionImplementation(topStrip.implementation) &&
                          (canStageReview || canReopenForReview) ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                void handleStageReviewForImplementation(topStrip.implementation);
                              }}
                              className="h-7 items-center justify-center rounded-full bg-primary px-2.5 active:opacity-75"
                            >
                              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                                {ended
                                  ? gt`Reopen & review`
                                  : gt({
                                      context: "verb, stage implementation for discussion review",
                                    })`Review`}
                              </Text>
                            </Pressable>
                          ) : null}
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setStatusSheetOpen(false);
                              handleOpenImplementationThread(topStrip.implementation.link.threadId);
                            }}
                            className="active:opacity-70"
                          >
                            <Text className="font-t3-medium text-xs text-primary-text">
                              {gt({ context: "verb, opens the implementation thread" })`Open`}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : null}

                    {showAutopilotBanner && autopilotRecord && autopilotDisplay ? (
                      <View
                        className={`gap-2 rounded-2xl border px-3.5 py-2.5 ${
                          autopilotDisplay.tone === "warning"
                            ? "border-warning-border bg-warning"
                            : "border-border-subtle bg-grouped-card"
                        }`}
                      >
                        <View className="gap-1">
                          <View className="flex-row flex-wrap items-center justify-between gap-2">
                            <View className="min-w-0 flex-1 flex-row items-center gap-2">
                              <View
                                className={`size-2 shrink-0 rounded-full ${
                                  autopilotDisplay.tone === "warning"
                                    ? "bg-warning-foreground"
                                    : autopilotDisplay.tone === "success"
                                      ? "bg-adaptive-emerald-600-400"
                                      : autopilotDisplay.tone === "info"
                                        ? "bg-primary"
                                        : "bg-foreground-muted"
                                }`}
                              />
                              <Text
                                numberOfLines={1}
                                className={`min-w-0 shrink font-t3-semibold text-xs ${
                                  autopilotDisplay.tone === "warning"
                                    ? "text-warning-foreground"
                                    : "text-foreground"
                                }`}
                              >
                                {autopilotDisplay.title}
                              </Text>
                              <View className="shrink-0 rounded-full bg-card/80 px-2 py-0.5">
                                <Text className="font-t3-medium text-2xs text-foreground-secondary">
                                  {autopilotDisplay.badge}
                                </Text>
                              </View>
                            </View>
                          </View>

                          {autopilotRecord.discussionRoundCount > 0 ||
                          autopilotRecord.stageCount > 0 ||
                          autopilotRecord.revisionCount > 0 ? (
                            <Text
                              className={`text-2xs ${
                                autopilotDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground-muted"
                              }`}
                            >
                              {[
                                autopilotRecord.discussionRoundCount > 0
                                  ? gt`${plural(
                                      { count: autopilotRecord.discussionRoundCount },
                                      {
                                        one: part`${{ count: autopilotRecord.discussionRoundCount }} round`,
                                        other: part`${{ count: autopilotRecord.discussionRoundCount }} rounds`,
                                      },
                                    )}`
                                  : null,
                                autopilotRecord.stageCount > 0
                                  ? gt`${plural(
                                      { count: autopilotRecord.stageCount },
                                      {
                                        one: part`${{ count: autopilotRecord.stageCount }} stage`,
                                        other: part`${{ count: autopilotRecord.stageCount }} stages`,
                                      },
                                    )}`
                                  : null,
                                autopilotRecord.revisionCount > 0
                                  ? gt`${plural(
                                      { count: autopilotRecord.revisionCount },
                                      {
                                        one: part`${{ count: autopilotRecord.revisionCount }} revision`,
                                        other: part`${{ count: autopilotRecord.revisionCount }} revisions`,
                                      },
                                    )}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                          ) : null}

                          {autopilotDisplay.description ? (
                            <Text
                              className={`text-2xs leading-relaxed ${
                                autopilotDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : autopilotRecord.status === "delivered" &&
                                      autopilotRecord.deliverySummary
                                    ? "text-foreground"
                                    : "text-foreground-muted"
                              }`}
                            >
                              {autopilotDisplay.description}
                            </Text>
                          ) : null}

                          {autopilotDeliveryCompare?.differsFromStart &&
                          (autopilotDeliveryCompare.refName || autopilotDeliveryCompare.oid) ? (
                            <Text
                              className={`text-2xs ${
                                autopilotDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground-muted"
                              }`}
                            >
                              {(() => {
                                const startLabel =
                                  autopilotRecord.startBranch?.trim() ||
                                  formatShortCommitOid(autopilotRecord.initialBaseRef) ||
                                  null;
                                const compareLabel =
                                  autopilotDeliveryCompare.refName ||
                                  formatShortCommitOid(autopilotDeliveryCompare.oid) ||
                                  "";
                                return startLabel
                                  ? gt`Start: ${{ start: startLabel }} · Delivery compare: ${{ target: compareLabel }}`
                                  : gt`Delivery compare: ${{ target: compareLabel }}`;
                              })()}
                            </Text>
                          ) : null}

                          {autopilotBindingChangeLines.length > 0 ? (
                            <View className="gap-1 rounded-xl border border-warning-border bg-card/70 px-2.5 py-1.5">
                              {autopilotBindingChangeLines.map((line) => (
                                <Text
                                  key={line}
                                  className="text-2xs leading-relaxed text-foreground"
                                >
                                  {line}
                                </Text>
                              ))}
                            </View>
                          ) : null}

                          {autopilotRecord.pauseEvidence ? (
                            <View className="rounded-xl border border-warning-border bg-card/70 px-2.5 py-1.5">
                              <Text className="text-2xs leading-relaxed text-foreground">
                                {gt`Matched evidence: ${{ evidence: autopilotRecord.pauseEvidence }}`}
                              </Text>
                            </View>
                          ) : null}

                          {autopilotRecord.pauseAfterStagePass ? (
                            <Text className="text-2xs text-foreground-muted">
                              {gt`Pause before starting the next stage`}
                            </Text>
                          ) : null}

                          {autopilotRecord.pauseRule ? (
                            <Text
                              className={`text-2xs ${
                                autopilotDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground-muted"
                              }`}
                            >
                              {gt`Pause rule: ${{ rule: autopilotRecord.pauseRule }}`}
                            </Text>
                          ) : autopilotDisplay.canEditRule &&
                            !autopilotRecord.pauseAfterStagePass ? (
                            <Text
                              className={`text-2xs ${
                                autopilotDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground-muted"
                              }`}
                            >
                              {gt`Pause rule: None (runs autonomously to completion)`}
                            </Text>
                          ) : null}
                        </View>

                        <View className="flex-row flex-wrap items-center gap-1.5">
                          {canMergeDeliveredAutopilot && autopilotDeliveredImplementation ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Merge local branch`}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                openMergeSheet(autopilotDeliveredImplementation);
                              }}
                              className="h-8 flex-row items-center justify-center gap-1 rounded-full bg-primary px-3 active:opacity-75"
                            >
                              <SymbolView
                                name={PullRequestGlyph.merged}
                                size={12}
                                tintColorClassName="accent-primary-foreground"
                              />
                              <Text className="font-t3-semibold text-xs text-primary-foreground">
                                {gt`Merge branch`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {autopilotRecord.activeThreadId ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Open thread`}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                if (autopilotRecord.activeThreadId) {
                                  handleOpenImplementationThread(autopilotRecord.activeThreadId);
                                }
                              }}
                              className={`h-8 items-center justify-center rounded-full px-3 active:opacity-75 ${
                                autopilotRecord.status === "waiting_on_user"
                                  ? "bg-primary"
                                  : "border border-border bg-card"
                              }`}
                            >
                              <Text
                                className={`text-xs ${
                                  autopilotRecord.status === "waiting_on_user"
                                    ? "font-t3-semibold text-primary-foreground"
                                    : "font-t3-medium text-foreground"
                                }`}
                              >
                                {gt`Open thread`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {canMutateAutopilot && autopilotDisplay.canPause ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt({
                                context: "verb, pauses discussion autopilot",
                              })`Pause`}
                              disabled={mutatingAutopilot}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                void handlePauseAutopilot();
                              }}
                              className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                mutatingAutopilot ? "opacity-50" : ""
                              }`}
                            >
                              <Text className="font-t3-medium text-xs text-foreground">
                                {gt({ context: "verb, pauses discussion autopilot" })`Pause`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {canMutateAutopilot && autopilotDisplay.canResume ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={
                                autopilotDisplay.resumeActionKind === "reauthorize"
                                  ? gt`Confirm & resume`
                                  : gt({
                                      context: "verb, resumes discussion autopilot",
                                    })`Resume`
                              }
                              disabled={mutatingAutopilot}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                void handleResumeAutopilot();
                              }}
                              className={`h-8 items-center justify-center rounded-full bg-primary px-3 active:opacity-75 ${
                                mutatingAutopilot ? "opacity-50" : ""
                              }`}
                            >
                              <Text className="font-t3-semibold text-xs text-primary-foreground">
                                {autopilotDisplay.resumeActionKind === "reauthorize"
                                  ? gt`Confirm & resume`
                                  : gt({ context: "verb, resumes discussion autopilot" })`Resume`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {canConfigureAutopilot && autopilotDisplay.canEditRule ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Edit rule`}
                              disabled={mutatingAutopilot}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                openAutopilotSheet();
                              }}
                              className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                mutatingAutopilot ? "opacity-50" : ""
                              }`}
                            >
                              <Text className="font-t3-medium text-xs text-foreground-secondary">
                                {gt`Edit rule`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {canStopActiveAutopilot && autopilotDisplay.canStop ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={
                                autopilotRecord.status === "running" ||
                                autopilotRecord.status === "waiting_on_user"
                                  ? gt`Emergency stop`
                                  : gt({ context: "verb, stops discussion autopilot" })`Stop`
                              }
                              disabled={mutatingAutopilot}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                                setStatusSheetOpen(false);
                                void handleStopAutopilot();
                              }}
                              className={`h-8 items-center justify-center rounded-full px-3 active:opacity-75 ${
                                autopilotRecord.status === "running" ||
                                autopilotRecord.status === "waiting_on_user"
                                  ? "bg-danger"
                                  : "border border-danger-border bg-danger"
                              } ${mutatingAutopilot ? "opacity-50" : ""}`}
                            >
                              <Text className="font-t3-semibold text-xs text-danger-foreground">
                                {autopilotRecord.status === "running" ||
                                autopilotRecord.status === "waiting_on_user"
                                  ? gt`Emergency stop`
                                  : gt({ context: "verb, stops discussion autopilot" })`Stop`}
                              </Text>
                            </Pressable>
                          ) : null}
                          {canStartNewAutopilot && autopilotDisplay.canStart ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Autopilot…`}
                              disabled={mutatingAutopilot}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                openAutopilotSheet({ forceStartNew: true });
                              }}
                              className={`h-8 items-center justify-center rounded-full bg-primary px-3 active:opacity-75 ${
                                mutatingAutopilot ? "opacity-50" : ""
                              }`}
                            >
                              <Text className="font-t3-semibold text-xs text-primary-foreground">
                                {gt`Autopilot…`}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    ) : null}

                    {showActiveStageReviewBanner &&
                    activeStageReview &&
                    activeStageReviewDisplay ? (
                      <View
                        className={`gap-2 rounded-2xl border px-3.5 py-2.5 ${
                          activeStageReviewDisplay.tone === "warning"
                            ? "border-warning-border bg-warning"
                            : "border-border-subtle bg-grouped-card"
                        }`}
                      >
                        <View className="gap-1">
                          <View className="flex-row items-center gap-2">
                            <View
                              className={`size-2 shrink-0 rounded-full ${
                                activeStageReviewDisplay.tone === "warning"
                                  ? "bg-warning-foreground"
                                  : activeStageReviewDisplay.tone === "success" ||
                                      activeStageReview.status === "awaiting_confirmation"
                                    ? "bg-adaptive-emerald-600-400"
                                    : "bg-primary"
                              }`}
                            />
                            <Text
                              className={`min-w-0 flex-1 font-t3-semibold text-xs ${
                                activeStageReviewDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground"
                              }`}
                            >
                              {activeStageReviewDisplay.title}
                            </Text>
                          </View>
                          {activeStageReviewDisplay.description ? (
                            <Text
                              className={`text-2xs ${
                                activeStageReviewDisplay.tone === "warning"
                                  ? "text-warning-foreground"
                                  : "text-foreground-muted"
                              }`}
                            >
                              {activeStageReviewDisplay.description}
                            </Text>
                          ) : null}
                          {activeStageReviewDisplay.verdictBlockers.length > 0 ? (
                            <View className="gap-0.5 pt-0.5">
                              {(() => {
                                const seen = new Map<string, number>();
                                return activeStageReviewDisplay.verdictBlockers.map((blocker) => {
                                  const count = (seen.get(blocker) ?? 0) + 1;
                                  seen.set(blocker, count);
                                  return (
                                    <Text
                                      key={`blocker:${blocker}:${count}`}
                                      className={`text-2xs ${
                                        activeStageReviewDisplay.tone === "warning"
                                          ? "text-warning-foreground"
                                          : "text-foreground"
                                      }`}
                                    >
                                      {`• ${blocker}`}
                                    </Text>
                                  );
                                });
                              })()}
                            </View>
                          ) : null}
                        </View>
                        {activeStageReview.status === "awaiting_confirmation" ? (
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            {activeStageReviewDisplay.tone === "success" ? (
                              <>
                                {canUpdate ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={acceptLabel}
                                    disabled={mutatingStageReview}
                                    hitSlop={4}
                                    onPress={() => {
                                      void Haptics.selectionAsync();
                                      setStatusSheetOpen(false);
                                      void handleAcceptStageReview(activeStageReview);
                                    }}
                                    className={`h-8 items-center justify-center rounded-full bg-primary px-3 active:opacity-75 ${
                                      mutatingStageReview ? "opacity-50" : ""
                                    }`}
                                  >
                                    <Text className="font-t3-semibold text-xs text-primary-foreground">
                                      {acceptLabel}
                                    </Text>
                                  </Pressable>
                                ) : null}
                                {canImplement ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={gt`Edit & send revisions…`}
                                    disabled={mutatingStageReview}
                                    hitSlop={4}
                                    onPress={() => {
                                      void Haptics.selectionAsync();
                                      setStatusSheetOpen(false);
                                      void openImplementSheet({
                                        ...(activeStageReview.reviewTurn !== undefined
                                          ? { turn: activeStageReview.reviewTurn }
                                          : {}),
                                        targetThreadId: activeStageReview.threadId,
                                        resolveStageReviewId: activeStageReview.reviewId,
                                      });
                                    }}
                                    className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                      mutatingStageReview ? "opacity-50" : ""
                                    }`}
                                  >
                                    <Text className="font-t3-medium text-xs text-foreground">
                                      {gt`Edit & send revisions…`}
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </>
                            ) : (
                              <>
                                {canImplement ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={gt`Edit & send revisions…`}
                                    disabled={mutatingStageReview}
                                    hitSlop={4}
                                    onPress={() => {
                                      void Haptics.selectionAsync();
                                      setStatusSheetOpen(false);
                                      void openImplementSheet({
                                        ...(activeStageReview.reviewTurn !== undefined
                                          ? { turn: activeStageReview.reviewTurn }
                                          : {}),
                                        targetThreadId: activeStageReview.threadId,
                                        resolveStageReviewId: activeStageReview.reviewId,
                                      });
                                    }}
                                    className={`h-8 items-center justify-center rounded-full bg-primary px-3 active:opacity-75 ${
                                      mutatingStageReview ? "opacity-50" : ""
                                    }`}
                                  >
                                    <Text className="font-t3-semibold text-xs text-primary-foreground">
                                      {gt`Edit & send revisions…`}
                                    </Text>
                                  </Pressable>
                                ) : null}
                                {canUpdate ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={acceptLabel}
                                    disabled={mutatingStageReview}
                                    hitSlop={4}
                                    onPress={() => {
                                      void Haptics.selectionAsync();
                                      setStatusSheetOpen(false);
                                      void handleAcceptStageReview(activeStageReview);
                                    }}
                                    className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                      mutatingStageReview ? "opacity-50" : ""
                                    }`}
                                  >
                                    <Text className="font-t3-medium text-xs text-foreground">
                                      {acceptLabel}
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </>
                            )}
                            {canUpdate ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={activeStageReviewDisplay.stopActionLabel}
                                disabled={mutatingStageReview}
                                hitSlop={4}
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  setStatusSheetOpen(false);
                                  void handleCancelStageReview(activeStageReview);
                                }}
                                className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                  mutatingStageReview ? "opacity-50" : ""
                                }`}
                              >
                                <Text className="font-t3-medium text-xs text-foreground-secondary">
                                  {activeStageReviewDisplay.stopActionLabel}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : (
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={gt`Open thread`}
                              hitSlop={4}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setStatusSheetOpen(false);
                                handleOpenImplementationThread(activeStageReview.threadId);
                              }}
                              className="h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75"
                            >
                              <Text className="font-t3-medium text-xs text-foreground">
                                {gt`Open thread`}
                              </Text>
                            </Pressable>
                            {canUpdate ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={activeStageReviewDisplay.stopActionLabel}
                                disabled={mutatingStageReview}
                                hitSlop={4}
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  setStatusSheetOpen(false);
                                  void handleCancelStageReview(activeStageReview);
                                }}
                                className={`h-8 items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-75 ${
                                  mutatingStageReview ? "opacity-50" : ""
                                }`}
                              >
                                <Text className="font-t3-medium text-xs text-foreground-secondary">
                                  {activeStageReviewDisplay.stopActionLabel}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        )}
                      </View>
                    ) : showFailedStageReviewBanner && latestFailedStageReview ? (
                      <View className="gap-2 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                        <View className="gap-1">
                          <Text className="font-t3-semibold text-xs text-warning-foreground">
                            {failedStageReviewRerunPlan?.bannerTitle ??
                              failedStageReviewRearmPlan?.bannerTitle ??
                              gt`Auto-review skipped · ${{
                                stage: formatDiscussionStageReviewStage(
                                  latestFailedStageReview.stage,
                                  m,
                                ),
                              }}`}
                          </Text>
                          {failedStageReviewRerunPlan?.bannerDescription ||
                          failedStageReviewRearmPlan?.bannerDescription ||
                          latestFailedStageReview.reasonCode !== undefined ||
                          latestFailedStageReview.reason !== undefined ? (
                            <Text className="text-2xs text-warning-foreground">
                              {failedStageReviewRerunPlan?.bannerDescription ??
                                failedStageReviewRearmPlan?.bannerDescription ??
                                formatDiscussionStageReviewReason(latestFailedStageReview, m)}
                            </Text>
                          ) : null}
                        </View>
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          {failedStageReviewRerunPlan &&
                          canUpdate &&
                          failedStageReviewThread !== null &&
                          failedStageReviewThread.archivedAt === null ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={mutatingStageReview}
                              onPress={() => {
                                setStatusSheetOpen(false);
                                void handleRerunStageReview(failedStageReviewRerunPlan);
                              }}
                              className="h-7 flex-row items-center justify-center rounded-full bg-primary px-3 active:opacity-75"
                            >
                              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                                {failedStageReviewRerunPlan.actionLabel}
                              </Text>
                            </Pressable>
                          ) : failedStageReviewRearmPlan &&
                            canStartDiscussionImplementation &&
                            failedStageReviewThread !== null &&
                            failedStageReviewThread.archivedAt === null ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={mutatingStageReview}
                              onPress={() => {
                                setStatusSheetOpen(false);
                                void handleRearmStageReview(failedStageReviewRearmPlan);
                              }}
                              className="h-7 flex-row items-center justify-center rounded-full bg-primary px-3 active:opacity-75"
                            >
                              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                                {failedStageReviewRearmPlan.actionLabel}
                              </Text>
                            </Pressable>
                          ) : null}
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setStatusSheetOpen(false);
                              openImplementationThreadRoute(
                                navigation,
                                environmentId,
                                latestFailedStageReview.threadId,
                              );
                            }}
                            className="h-7 flex-row items-center justify-center rounded-full border border-warning-border bg-card/70 px-3 active:opacity-75"
                          >
                            <Text className="font-t3-medium text-2xs text-foreground">
                              {gt`Open thread`}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : null}
                  </ScrollView>
                </Sheet>
              ) : null}

              {/* Autopilot native Sheet (Main room only) */}
              {autopilotSheetOpen && autopilotDraft !== null && audience === null ? (
                <DiscussionAutopilotSheet
                  draft={autopilotDraft}
                  autopilotRecord={autopilotRecord}
                  resumePreflight={autopilotResumePreflight}
                  startBranchOptions={resolvedStartBranches.options}
                  defaultStartBranchLabel={resolvedUnfilteredStartBranches.currentBranch}
                  isDetachedStartHead={isWorkspaceDetached}
                  startBranchLoading={startBranchLoading}
                  startBranchSearchQuery={startBranchSearchQuery}
                  onChangeStartBranchSearchQuery={setStartBranchSearchQuery}
                  startBranchTotalCount={startBranchTotalCount}
                  hasMoreStartBranches={hasMoreStartBranches}
                  loadingMoreStartBranches={activeStartBranchPages.isFetchingNextPage}
                  searchingStartBranches={startBranchSearching}
                  onLoadMoreStartBranches={activeStartBranchPages.loadNext}
                  startPointPreview={implementationStartPointPreview}
                  startPointPreviewLoading={implementationStartPointLoading}
                  startPointPreviewError={implementationStartPointError}
                  handoffBranchWarning={handoffBranchWarning}
                  forceStartNew={autopilotSheetForceNew}
                  supportsContinue={supportsDiscussionAutopilotContinue}
                  existingThreadBranch={
                    autopilotRecord?.activeThreadId
                      ? (implThreadsById.get(autopilotRecord.activeThreadId)?.branch ?? null)
                      : null
                  }
                  continueCandidates={
                    supportsDiscussionAutopilotContinue
                      ? resolvedImplementations.continueCandidates
                      : []
                  }
                  selectedContinueDetails={
                    autopilotContinueShell
                      ? {
                          modelSelection: autopilotContinueShell.modelSelection,
                          runtimeMode: autopilotContinueShell.runtimeMode,
                          workspace:
                            autopilotContinueShell.worktreePath === null ? "root" : "worktree",
                          branch: autopilotContinueShell.branch,
                        }
                      : null
                  }
                  members={members}
                  activeMembers={activeMembers}
                  selections={selections}
                  serverConfig={serverConfig}
                  supportsMemberMemoryFork={supportsDiscussionMemberFork}
                  runtimeModeChoices={autopilotRuntimeModeState.choices}
                  effectiveRuntimeMode={autopilotRuntimeModeState.effectiveMode}
                  runtimeModeDenialReason={autopilotRuntimeModeState.denialReason}
                  submitting={autopilotSubmitting}
                  error={autopilotError}
                  onChangeDraft={(updater) => {
                    const next = updater(autopilotDraft);
                    setAutopilotDraft(
                      next === autopilotDraft ? next : { ...next, idempotencyKey: uuidv4() },
                    );
                    if (autopilotError) setAutopilotError(null);
                  }}
                  onOpenOtherModelPicker={handleOpenAutopilotOtherModelPicker}
                  onSubmitStart={() => void handleSubmitStartAutopilot()}
                  onSubmitUpdateRule={(andResume) =>
                    void handleSubmitUpdateAutopilotRule(andResume)
                  }
                  onClose={() => {
                    if (!autopilotSubmitting) {
                      setAutopilotStoppedReplaceId(null);
                      setAutopilotSheetOpen(false);
                      setAutopilotSheetForceNew(false);
                    }
                  }}
                />
              ) : null}

              {/* Implement native Sheet (Main room only) */}
              {implementSheetOpen && implementDraft !== null && audience === null ? (
                <DiscussionImplementSheet
                  draft={implementDraft}
                  members={members}
                  activeMembers={activeMembers}
                  selections={selections}
                  serverConfig={serverConfig}
                  supportsMemberMemoryFork={supportsDiscussionMemberFork}
                  supportsStageReview={supportsDiscussionStageReview}
                  supportsStageAutoRevise={supportsDiscussionStageAutoRevise}
                  hasBlockingStageReview={
                    activeStageReview !== null &&
                    (activeStageReview.status === "armed" ||
                      activeStageReview.status === "reviewing")
                  }
                  memberMemoryEligibility={implementMemberMemoryEligibility}
                  memberMemoryLoading={implementMemberMemoryLoading}
                  memberMemoryError={implementMemberMemoryError}
                  onRetryMemberMemory={
                    shouldFetchImplementMemberMemory
                      ? () => {
                          implementMemberMemoryQuery.refresh();
                        }
                      : undefined
                  }
                  continueCandidates={resolvedImplementations.continueCandidates}
                  startBranchOptions={resolvedStartBranches.options}
                  defaultStartBranchLabel={resolvedUnfilteredStartBranches.currentBranch}
                  isDetachedStartHead={isWorkspaceDetached}
                  startBranchLoading={startBranchLoading}
                  startBranchSearchQuery={startBranchSearchQuery}
                  onChangeStartBranchSearchQuery={setStartBranchSearchQuery}
                  startBranchTotalCount={startBranchTotalCount}
                  hasMoreStartBranches={hasMoreStartBranches}
                  loadingMoreStartBranches={activeStartBranchPages.isFetchingNextPage}
                  searchingStartBranches={startBranchSearching}
                  onLoadMoreStartBranches={activeStartBranchPages.loadNext}
                  startPointPreview={implementationStartPointPreview}
                  startPointPreviewLoading={implementationStartPointLoading}
                  startPointPreviewError={implementationStartPointError}
                  handoffBranchWarning={handoffBranchWarning}
                  submitting={implementSubmitting}
                  error={implementError}
                  pendingLinkThreadId={
                    implementDraft.mode === "continue"
                      ? (implementContinuePendingLink?.threadId ?? null)
                      : (implementPendingLink?.threadId ?? null)
                  }
                  isLinkRetryReady={
                    implementDraft.mode === "continue"
                      ? implementContinuePendingLink !== null && !implementContinuePendingLink.dirty
                      : implementPendingLink !== null && !implementPendingLink.dirty
                  }
                  onChangeDraft={(updater) => {
                    const next = updater(implementDraft);
                    setImplementDraft(next);
                    if (next !== implementDraft) {
                      setFrozenImplementAttempt(null);
                      setImplementContinuePendingLink((pending) =>
                        pending !== null && !pending.dirty ? { ...pending, dirty: true } : pending,
                      );
                      if (next.mode === "continue") {
                        setImplementPendingLink(null);
                      } else {
                        setImplementPendingLink((pending) =>
                          pending !== null && !pending.dirty
                            ? { ...pending, dirty: true }
                            : pending,
                        );
                      }
                    }
                  }}
                  onOpenOtherModelPicker={handleOpenImplementOtherModelPicker}
                  onOpenPendingThread={(pendingThreadId) => {
                    setFrozenImplementAttempt(null);
                    setImplementContinuePendingLink(null);
                    setImplementPendingLink(null);
                    setImplementSheetOpen(false);
                    setImplementDraft(null);
                    openImplementationThreadRoute(navigation, environmentId, pendingThreadId);
                  }}
                  onSubmit={() => void handleSubmitImplementation()}
                  onClose={() => {
                    if (!implementSubmitting) {
                      setImplementSheetOpen(false);
                    }
                  }}
                />
              ) : null}

              {noticeToast ? (
                <OverlayPortal>
                  <View
                    pointerEvents="box-none"
                    className="absolute inset-x-3"
                    style={{ top: insets.top + 64 }}
                  >
                    <Toast
                      tone={noticeToast.tone}
                      message={noticeToast.message}
                      description={noticeToast.description}
                      onDismiss={() => setNoticeToast(null)}
                    />
                  </View>
                </OverlayPortal>
              ) : null}
            </View>
          )}
        </ScreenContent>
      </View>
    </DiscussionMarkdownLinkProvider>
  );
}

export function DiscussionRoomRouteScreen({ route }: StaticScreenProps<DiscussionRouteParams>) {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const validated = validateDiscussionRouteParams(route.params);

  if (!validated.ok) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt`Discussion`} onBackToList={goBack} />
        <EmptyState
          variant="plain"
          title={
            validated.reason === "missing-environment"
              ? gt`Discussion unavailable`
              : gt`Invalid discussion link`
          }
          detail={
            validated.reason === "missing-environment"
              ? gt`Missing environment information for this discussion link.`
              : gt`This discussion link contains invalid or duplicate parameters.`
          }
        />
      </View>
    );
  }

  if (validated.runId && validated.mode !== "new") {
    return (
      <DiscussionRoomView
        key={`${validated.environmentId}:${validated.runId}`}
        environmentId={validated.environmentId}
        runId={validated.runId}
      />
    );
  }

  const handoff = route.params.handoff;
  const draftKey = newDiscussionDraftKey(route.params);
  return (
    <DiscussionNewView
      key={draftKey}
      draftKey={draftKey}
      handoff={
        validated.mode === "new" &&
        handoff?.discussion?.environmentId === validated.environmentId &&
        handoff.projectId === validated.projectId &&
        !validated.sourceThreadId &&
        !validated.baseRef
          ? handoff
          : undefined
      }
      environmentId={validated.environmentId}
      projectId={validated.projectId}
      initialBaseRef={validated.baseRef}
      sourceThreadId={validated.sourceThreadId}
    />
  );
}
