import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_DISCUSSION_HISTORY_OVERLAY,
  parseDiscussionPerTurnStepNumber,
  resolveDiscussionHistoryViewState,
  type DiscussionLoadEarlierOptions,
} from "@t3tools/client-runtime/state/discussion-history";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import * as Atom from "effect/reactivity/Atom";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  discussionScope,
  indexDiscussionStageReviews,
  isDiscussionArchived,
  resolveDiscussionAiFollowUpConfig,
  resolveDiscussionMemberModels,
  resolveDiscussionRoster,
  resolveDiscussionSummaryModel,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  discussionMessageStep,
  type DiscussionMessage,
  type DiscussionRoundSummary,
  type DiscussionStageReviewRecord,
  type WorkflowRunDetail,
} from "@t3tools/contracts/workflow";
import {
  buildDiscussionHandoffSeed,
  deriveDiscussionAutopilotDisplay,
  deriveDiscussionStageReviewDisplay,
  formatDiscussionAutopilotResumeUnrecoverableReason,
  formatDiscussionStageReviewStage,
  hasDiscussionHandoffText,
  isDiscussionAutopilotActive,
  isDiscussionAutopilotOwningStageReviewBanner,
  reconcileDraftAutopilotOnMemberRemoved,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionStageReviewRearmPlan,
  resolveDiscussionStageReviewRerunPlan,
  resolveStageReviewReplyProgress,
  type DiscussionStageReviewRearmPlan,
  type DiscussionStageReviewRerunPlan,
} from "@t3tools/client-runtime/discussion";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { resolveDiscussionAccountDisplay } from "@t3tools/client-runtime/state/provider-instance-display";
import { useRouter } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  Clock3Icon,
  GitBranchIcon,
  PlayIcon,
  ReplyIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  dedupeProviderSkillsByName,
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { parseSideChatCommand } from "@t3tools/shared/composerTrigger";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";
import {
  ignoredBareMentionNames,
  type ComposerPromptTokenOptions,
} from "@t3tools/client-runtime/composer-editor/mentions";
import {
  composerTargetKey,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { buildMessageContext } from "../../lib/composerContextRecords";
import {
  awaitAttachmentUploads,
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import {
  boundAttachmentIds,
  deriveComposerSendState,
  snapshotComposerSend,
} from "../ChatView.logic";
import { prepareTurnAttachments, resolveMultipleModelTargets } from "./chatViewSend";
import {
  composerDraftContentChanged,
  referencedDiscussionContexts,
  referencedThreadContexts,
} from "./composerSend.logic";
import type { ChatComposerHandle, ChatComposerProps } from "./ChatComposer";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  DiscussionModeBar,
  DiscussionShare,
  DiscussionSideChatDialog,
  SourcePreview,
  type Audience,
  type ResponseMode,
} from "./DiscussionShare";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";

import { cn, newMessageId, randomUUID } from "../../lib/utils";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
} from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readThreadShell,
  useQuietThreadProjection,
  useQuietThreadShell,
} from "../../state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  RuntimeModeLimitsTargetContext,
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "../../types";

import {
  formatDiscussionSidebarKey,
  useDiscussionSidebarSlot,
} from "../sidebar/discussionSidebarSlot";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile, useSidebarVisibility } from "../ui/sidebar";
import { toastManager } from "../ui/toast";

import { hasAvailableCompactionProvider } from "./compaction.logic";
import { ComposerControl } from "./ComposerControl";
import { DiscussionAudience } from "./DiscussionAudience";
import {
  DiscussionAutopilotDialog,
  type DiscussionAutopilotDraftConfig,
} from "./DiscussionAutopilotDialog";
import { DiscussionAutopilotStatusBar } from "./DiscussionAutopilotStatusBar";
import { DiscussionFindBar } from "./DiscussionFindBar";
import {
  DiscussionImplementDialog,
  type DiscussionImplementDialogRequest,
} from "./DiscussionImplementDialog";
import { discussionMemberMentionBadgeClass } from "./DiscussionMemberMention";
import { DiscussionRoomSidebar } from "./DiscussionRoomSidebar";
import { ComposerFooterModeControls } from "./ComposerFooterControls";
import {
  ComposerEffortColumn,
  ComposerModelTraitsFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import { ComposerSurface } from "./ComposerSurface";
import type { DiscussionProps } from "./DiscussionButton";
import { DiscussionMessages } from "./DiscussionMessages";
import { hasProviderSetup } from "./ProviderStatusBanner";
import { notifyIfDraftWorkPending } from "./pendingDraftWork";
import { hasPendingKeys } from "./pendingKeys";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
  runtimeModeDenial,
} from "./runtimeModeConfig";
import {
  EMPTY_DISCUSSION_FIND_RESULT,
  appendDiscussionDraftQuotes,
  clampDiscussionFollowUps,
  collectDiscussionPublicTurns,
  collectLatestReviewedTurnByThreadId,
  createDiscussionDraftQuote,
  discussionCollapsibleProcessState,
  discussionCompactableMembers,
  discussionCompactMemberTarget,
  discussionFindResult,
  discussionFindRevealTargets,
  discussionIndependentPriorRoundCount,
  discussionInheritedContextCounts,
  discussionInput,
  discussionMentionedSkills,
  discussionMembers,
  discussionMentions,
  discussionNextTurn,
  discussionPlainSummary,
  discussionQueuedCancelDraftRestore,
  discussionQueuedSummary,
  discussionQuotePreview,
  discussionResolveReferencedSource,
  discussionSearchParamValue,
  discussionSendActionMode,
  discussionSummaryMarkdown,
  discussionTimeline,
  discussionSources,
  discussionTurnSummary,
  discussionUnsupportedSlashCommand,
  discussionViewItems,
  formatDiscussionQueuedScope,
  formatDiscussionQuotedSourcesQuestion,
  formatDiscussionReplyToQuestion,
  isTypingLeadingDiscussionMention,
  nextDiscussionMemberName,
  removeDiscussionDraftQuote,
  resolveContinueDiscussionFollowUps,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionPublicTitle,
  resolveDiscussionReviewStagedState,
  resolvePendingDiscussionShares,
  selectDiscussionImplementationTargetTurn,
  setDiscussionProcessOverrides,
  type DiscussionActiveMemberSummary,
  type DiscussionCollapsibleProcessState,
  type DiscussionDraftQuote,
  type DiscussionJumpTarget,
  type DiscussionLinkableImplementation,
  type DiscussionMemberSummary,
  type DiscussionSource,
  type DiscussionTimeline,
  toggleDiscussionModel,
} from "./discussion.logic";
import {
  cancelDiscussionStageReview,
  clearStagedDiscussionAudience,
  clearStagedDiscussionReview,
  discussionHandoffDraftOwner,
  pauseDiscussionAutopilot,
  preflightDiscussionAutopilotResume,
  readStagedDiscussionAudience,
  readStagedDiscussionReview,
  rearmDiscussionStageReview,
  registerDiscussionAutopilotController,
  registerDiscussionImplementController,
  rememberDiscussionImplementationSource,
  rerunDiscussionStageReview,
  resolveDiscussionStageReview,
  resumeDiscussionAutopilot,
  stageDiscussionReviewAndOpen,
  startDiscussionAutopilot,
  stopDiscussionAutopilot,
  unlinkDiscussionImplementation,
  useDiscussionImplementationShells,
  useHasPendingDiscussionMemberRequest,
  useStagedDiscussionAudience,
  useStagedDiscussionReview,
} from "./discussionLoopState";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { stepThreadFindIndex } from "./threadFind";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";

function DiscussionMemberWorkspaceSnapshotSync(props: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string;
  readonly instanceId: ProviderInstanceId;
}) {
  useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.gitCwd,
    instanceId: props.instanceId,
  });
  return null;
}

function discussionDraftKey(ownerKey: string, scope: string): string {
  return `meeting-${ownerKey}-${scope}-chat`;
}

const EMPTY_REPLY_QUOTES: readonly DiscussionDraftQuote[] = [];

function useStableScopedThreadRef(environmentId: EnvironmentId, threadId: string) {
  const [ref, setRef] = useState(() => scopeThreadRef(environmentId, ThreadId.make(threadId)));
  if (ref.environmentId !== environmentId || ref.threadId !== threadId) {
    const next = scopeThreadRef(environmentId, ThreadId.make(threadId));
    setRef(next);
    return next;
  }
  return ref;
}

function useStablePromptTokenOptions(
  members: ReadonlyArray<{ readonly name: string }>,
): ComposerPromptTokenOptions | undefined {
  const signature = members.map((member) => member.name).join("\0");
  const [state, setState] = useState<{
    readonly signature: string;
    readonly options: ComposerPromptTokenOptions | undefined;
  }>(() => {
    const ignoredBareMentions = ignoredBareMentionNames(members.map((member) => member.name));
    return { signature, options: ignoredBareMentions ? { ignoredBareMentions } : undefined };
  });
  if (state.signature !== signature) {
    const ignoredBareMentions = ignoredBareMentionNames(members.map((member) => member.name));
    const next = {
      signature,
      options: ignoredBareMentions ? { ignoredBareMentions } : undefined,
    };
    setState(next);
    return next.options;
  }
  return state.options;
}

const EMPTY_SHARES: readonly string[] = [];
const EMPTY_STEP_MAP: ReadonlyMap<string, WorkflowRunDetail["steps"][number]> = new Map();
const EMPTY_DISCUSSION_HISTORY_OVERLAY_ATOM = Atom.make(EMPTY_DISCUSSION_HISTORY_OVERLAY);

interface PendingShareResolverState {
  readonly inFlightKeys: Set<string>;
  selectedScopeIds: Set<string>;
}

let nextPendingShareResolverId = 0;
const pendingShareResolversByInstance = new Map<number, PendingShareResolverState>();

export async function resolveDiscussionImplementSummary<
  TResult extends
    | { readonly _tag: "Success"; readonly value: WorkflowRunDetail | null }
    | { readonly _tag: "Failure"; readonly cause: unknown },
>(params: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly data: WorkflowRunDetail;
  readonly targetTurn: number;
  readonly knownSummaryMarkdown?: string | null | undefined;
  readonly formatSummaryMarkdown: (
    summary: DiscussionRoundSummary | null | undefined,
  ) => string | null;
  readonly ensureTurnLoaded: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly runId: string;
      readonly turn: number;
      readonly forceReload?: boolean | undefined;
    };
  }) => Promise<TResult>;
}): Promise<
  | { readonly ok: true; readonly summaryMarkdown: string | null }
  | { readonly ok: false; readonly result: Extract<TResult, { readonly _tag: "Failure" }> }
> {
  const {
    environmentId,
    runId,
    data,
    targetTurn,
    knownSummaryMarkdown,
    formatSummaryMarkdown,
    ensureTurnLoaded,
  } = params;
  const turnEntry = data.discussionHistory?.turnIndex.find((entry) => entry.turn === targetTurn);
  const localSummary = discussionTurnSummary(data.steps, targetTurn);
  if (turnEntry === undefined) {
    const resolvedLocalMarkdown =
      knownSummaryMarkdown ??
      (localSummary.status === "completed" ? formatSummaryMarkdown(localSummary.summary) : null);
    return { ok: true, summaryMarkdown: resolvedLocalMarkdown };
  }
  const missingCompletedSummary =
    localSummary.status !== "completed" &&
    turnEntry.hasSummary &&
    turnEntry.summaryStatus === "completed";
  const result = await ensureTurnLoaded({
    environmentId,
    input: {
      runId,
      turn: targetTurn,
      ...(missingCompletedSummary ? { forceReload: true } : {}),
    },
  });
  if (result._tag === "Failure") {
    return {
      ok: false,
      result: result as Extract<TResult, { readonly _tag: "Failure" }>,
    };
  }
  const reconciledSummary = result.value
    ? discussionTurnSummary(result.value.steps, targetTurn)
    : null;
  return {
    ok: true,
    summaryMarkdown:
      reconciledSummary?.status === "completed"
        ? formatSummaryMarkdown(reconciledSummary.summary)
        : null,
  };
}

export function usePendingDiscussionShareResolution(params: {
  readonly environmentId: EnvironmentId;
  readonly activeRunId: string | null;
  readonly scope: string;
  readonly sources: readonly DiscussionSource[];
  readonly stepByName: ReadonlyMap<string, WorkflowRunDetail["steps"][number]>;
  readonly members: ReadonlyArray<{ readonly name: string }>;
  readonly discussionInput: WorkflowRunDetail["discussion"];
  readonly canFetchMissing: boolean;
  readonly ensureTurnLoaded: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly runId: string; readonly turn: number };
  }) => Promise<
    | { readonly _tag: "Success"; readonly value: WorkflowRunDetail | null }
    | { readonly _tag: "Failure"; readonly cause: unknown }
  >;
}) {
  const {
    environmentId,
    activeRunId,
    scope,
    sources,
    stepByName,
    members,
    discussionInput: input,
    canFetchMissing,
    ensureTurnLoaded,
  } = params;
  const [resolverInstanceId] = useState(() => {
    nextPendingShareResolverId += 1;
    return nextPendingShareResolverId;
  });
  const [sharesByScope, setSharesByScope] = useState<ReadonlyMap<string, readonly string[]>>(
    () => new Map(),
  );
  const [shareSnapshotsByScope, setShareSnapshotsByScope] = useState<
    ReadonlyMap<string, ReadonlyMap<string, DiscussionSource>>
  >(() => new Map());
  const [shareFetchStateByScopeId, setShareFetchStateByScopeId] = useState<
    ReadonlyMap<string, "loading" | "failed">
  >(() => new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime and cleans up per-instance pending share resolver state on unmount
  useEffect(() => {
    if (!pendingShareResolversByInstance.has(resolverInstanceId)) {
      pendingShareResolversByInstance.set(resolverInstanceId, {
        inFlightKeys: new Set(),
        selectedScopeIds: new Set(),
      });
    }
    return () => {
      pendingShareResolversByInstance.delete(resolverInstanceId);
    };
  }, [resolverInstanceId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps per-instance selected share keys synchronized so late failures only commit for still-selected sources
  useEffect(() => {
    const instance = pendingShareResolversByInstance.get(resolverInstanceId);
    if (!instance) return;
    const nextSelected = new Set<string>();
    for (const [scopeKey, scopeIds] of sharesByScope) {
      for (const id of scopeIds) {
        nextSelected.add(`${scopeKey}\0${id}`);
      }
    }
    instance.selectedScopeIds = nextSelected;
  }, [resolverInstanceId, sharesByScope]);

  const shares = sharesByScope.get(scope) ?? EMPTY_SHARES;
  const clearAllShares = () => {
    setSharesByScope(new Map());
    setShareSnapshotsByScope(new Map());
    setShareFetchStateByScopeId(new Map());
  };
  const setSharesForScope = (
    targetScope: string,
    ids: readonly string[],
    snapshotSources?: readonly DiscussionSource[],
  ) => {
    const uniqueIds = [...new Set(ids)];
    const previousIds = new Set(sharesByScope.get(targetScope) ?? EMPTY_SHARES);
    setSharesByScope((previous) => {
      const next = new Map(previous);
      if (uniqueIds.length > 0) next.set(targetScope, uniqueIds);
      else next.delete(targetScope);
      return next;
    });
    const sourceLookup = new Map(
      (snapshotSources ?? sources).map((source) => [source.id, source] as const),
    );
    setShareSnapshotsByScope((previous) => {
      const next = new Map(previous);
      if (uniqueIds.length === 0) {
        next.delete(targetScope);
        return next;
      }
      const existing = previous.get(targetScope);
      const nextScopeSnapshots = new Map<string, DiscussionSource>();
      for (const id of uniqueIds) {
        const resolved =
          discussionResolveReferencedSource(
            id,
            sourceLookup,
            stepByName,
            members as NonNullable<WorkflowRunDetail["discussion"]>["participants"],
            input,
          ) ??
          existing?.get(id) ??
          null;
        if (resolved !== null) {
          nextScopeSnapshots.set(id, resolved);
        }
      }
      next.set(targetScope, nextScopeSnapshots);
      return next;
    });
    const retainedIds = new Set(uniqueIds);
    setShareFetchStateByScopeId((previous) => {
      const prefix = `${targetScope}\0`;
      let changed = false;
      const next = new Map(previous);
      for (const key of previous.keys()) {
        if (!key.startsWith(prefix)) continue;
        const id = key.slice(prefix.length);
        // Clear both removed IDs and newly re-added IDs so a prior failure never sticks across remove + re-add.
        if (!retainedIds.has(id) || !previousIds.has(id)) {
          next.delete(key);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  const scopeFetchStates = new Map<string, "loading" | "failed">();
  const scopePrefix = `${scope}\0`;
  for (const [key, state] of shareFetchStateByScopeId) {
    if (key.startsWith(scopePrefix)) {
      scopeFetchStates.set(key.slice(scopePrefix.length), state);
    }
  }
  const pendingShares = resolvePendingDiscussionShares({
    shareIds: shares,
    sources,
    stepByName,
    snapshots: shareSnapshotsByScope.get(scope),
    members: members as NonNullable<WorkflowRunDetail["discussion"]>["participants"],
    discussionInput: input,
    fetchStates: scopeFetchStates,
    canFetchMissing,
  });
  const missingShareKey =
    activeRunId === null
      ? ""
      : pendingShares
          .filter((item) => item.source === null && item.status !== "failed")
          .map((item) => item.id)
          .join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches unloaded turns per pending share independently without aborting siblings on rerender or scope switch
  useEffect(() => {
    if (activeRunId === null || missingShareKey.length === 0) return;
    let instance = pendingShareResolversByInstance.get(resolverInstanceId);
    if (instance === undefined) {
      instance = { inFlightKeys: new Set(), selectedScopeIds: new Set() };
      pendingShareResolversByInstance.set(resolverInstanceId, instance);
    }
    const { inFlightKeys } = instance;
    const targetEnvironmentId = environmentId;
    const targetRunId = activeRunId;
    const targetScope = scope;
    const targetMembers = members as NonNullable<WorkflowRunDetail["discussion"]>["participants"];
    const targetInput = input;
    const missingIds = missingShareKey.split("\0").filter(Boolean);
    for (const id of missingIds) {
      const turnNum = parseDiscussionPerTurnStepNumber(id);
      if (turnNum === null) continue;
      const requestKey = `${targetEnvironmentId}\0${targetRunId}\0${targetScope}\0${id}`;
      if (inFlightKeys.has(requestKey)) continue;
      inFlightKeys.add(requestKey);
      const stateKey = `${targetScope}\0${id}`;
      void ensureTurnLoaded({
        environmentId: targetEnvironmentId,
        input: { runId: targetRunId, turn: turnNum },
      }).then(
        (result) => {
          inFlightKeys.delete(requestKey);
          const currentInstance = pendingShareResolversByInstance.get(resolverInstanceId);
          if (!currentInstance || !currentInstance.selectedScopeIds.has(stateKey)) return;
          if (result._tag === "Failure") {
            setShareFetchStateByScopeId((previous) => new Map(previous).set(stateKey, "failed"));
            return;
          }
          const fetchedDetail = result.value;
          const fetchedSteps = fetchedDetail
            ? new Map(fetchedDetail.steps.map((step) => [step.name, step] as const))
            : EMPTY_STEP_MAP;
          const resolved = discussionResolveReferencedSource(
            id,
            new Map(),
            fetchedSteps,
            targetMembers,
            fetchedDetail?.discussion ?? targetInput,
          );
          if (resolved !== null) {
            setShareSnapshotsByScope((previous) => {
              const next = new Map(previous);
              const scopeMap = new Map(previous.get(targetScope));
              scopeMap.set(id, resolved);
              next.set(targetScope, scopeMap);
              return next;
            });
            setShareFetchStateByScopeId((previous) => {
              if (!previous.has(stateKey)) return previous;
              const next = new Map(previous);
              next.delete(stateKey);
              return next;
            });
            return;
          }
          setShareFetchStateByScopeId((previous) => new Map(previous).set(stateKey, "failed"));
        },
        () => {
          inFlightKeys.delete(requestKey);
          const currentInstance = pendingShareResolversByInstance.get(resolverInstanceId);
          if (!currentInstance || !currentInstance.selectedScopeIds.has(stateKey)) return;
          setShareFetchStateByScopeId((previous) => new Map(previous).set(stateKey, "failed"));
        },
      );
    }
  }, [
    activeRunId,
    ensureTurnLoaded,
    environmentId,
    input,
    members,
    missingShareKey,
    resolverInstanceId,
    scope,
  ]);

  return {
    sharesByScope,
    shares,
    pendingShares,
    hasUnresolvedShares: pendingShares.some((item) => item.source === null),
    hasLoadingShares: pendingShares.some((item) => item.status === "loading"),
    setSharesForScope,
    clearAllShares,
  };
}
const EMPTY_PROCESS_OPEN_OVERRIDES: ReadonlyMap<number, boolean> = new Map();
const EMPTY_COLLAPSIBLE_PROCESS_STATE: DiscussionCollapsibleProcessState = {
  collapsibleTurns: [],
  expandedTurns: [],
};

async function runWithBusyFlag(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>,
): Promise<void> {
  setBusy(true);
  try {
    await work();
  } finally {
    setBusy(false);
  }
}

function sameSummaryModelSelection(
  left: ModelSelection | null,
  right: ModelSelection | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const leftOptions = left.options ?? [];
  const rightOptions = right.options ?? [];
  if (leftOptions.length !== rightOptions.length) return false;
  return leftOptions.every(
    (option, index) =>
      option.id === rightOptions[index]?.id && option.value === rightOptions[index]?.value,
  );
}

export function DiscussionComposer({
  renderComposer,
  gitCwd,
  hostThreadRef,
  environmentId,
  project,
  baseRef,
  handoffBase,
  providers,
  state: { draft, runId, threadKey: routeThreadKey, handoff },
  onRunChange,
  onHandoff,
  controls,
  workspaceHost,
  findOpen,
  onFindOpenChange,
  onOpenProviderSetup,
  onAddProvider,
  onUsageLimitsCommand,
  usageLimitsBanner,
  data,
  available,
  refresh,
}: DiscussionProps & {
  data: WorkflowRunDetail | null;
  available: boolean | undefined;
  refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const sidebarVisible = useSidebarVisibility();
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const input = data?.discussion;
  const threadKey = handoff ? discussionHandoffDraftOwner(handoff) : routeThreadKey;
  const roster = input && data ? resolveDiscussionRoster(input.participants, data.steps) : null;
  const timeline =
    input && data ? discussionTimeline(input, data.steps, data.discussionHistory) : [];
  const latest = timeline.at(-1)?.message;
  const run = data?.run;
  const activeRunId = run?.runId ?? runId;
  const historyOverlay = useAtomValue(
    activeRunId === null
      ? EMPTY_DISCUSSION_HISTORY_OVERLAY_ATOM
      : serverEnvironment.discussionHistoryOverlay({ environmentId, runId: activeRunId }),
  );
  const loadEarlierHistory = useAtomCommand(serverEnvironment.loadEarlierDiscussionHistory, {
    reportFailure: false,
  });
  const ensureTurnLoaded = useAtomCommand(serverEnvironment.ensureDiscussionTurnLoaded, {
    reportFailure: false,
  });
  const [loadingImplementTurn, setLoadingImplementTurn] = useState(false);
  const queuedDiscussion = data?.queuedDiscussion;
  const turn = discussionNextTurn(data, timeline);
  const ready = !run || (run.status === "waiting" && run.detail === discussionMessageStep(turn));
  const ended = !!run && run.endedAt !== null;
  const archived = !!run && !ended && isDiscussionArchived(run);
  const canStart = useAtomValue(serverEnvironment.startDiscussion.permissionAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId));
  const canStartImplementation = useAtomValue(
    serverEnvironment.startDiscussionImplementation.permissionAtom(environmentId),
  );
  const environmentServerConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supportsDiscussionStageReview =
    environmentServerConfig?.environment.capabilities.discussionStageReview === true;
  const supportsDiscussionStageAutoRevise =
    environmentServerConfig?.environment.capabilities.discussionStageAutoRevise === true;
  const supportsDiscussionStageReviewRerun =
    environmentServerConfig?.environment.capabilities.discussionStageReviewRerun === true;
  const supportsDiscussionAutopilot =
    environmentServerConfig?.environment.capabilities.discussionAutopilot === true;
  const supportsDiscussionMemberModelUpdates =
    environmentServerConfig?.environment.capabilities.discussionMemberModelUpdates === true;
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const start = useAtomCommand(serverEnvironment.startDiscussion, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateDiscussion, { reportFailure: false });
  const resumeWorkflow = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [mutatingMembers, setMutatingMembers] = useState(false);
  const [updatingSummaryModel, setUpdatingSummaryModel] = useState(false);
  const [mutatingLifecycle, setMutatingLifecycle] = useState(false);
  const [submitted, setSubmitted] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discussionMenuAnchor, setDiscussionMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [sideChatPickerOpen, setSideChatPickerOpen] = useState(false);
  const [pendingSideChatPrompt, setPendingSideChatPrompt] = useState("");
  const [compactingMemberIndices, setCompactingMemberIndices] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [summarizingTurns, setSummarizingTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [activeTurn, setActiveTurn] = useState<number | null>(null);
  const [implementDialogRequest, setImplementDialogRequest] =
    useState<DiscussionImplementDialogRequest | null>(null);
  const [autopilotDialogMode, setAutopilotDialogMode] = useState<"edit" | "start" | null>(null);
  const draftAutopilotOwnerKey = `${environmentId}\0${project}\0${threadKey}`;
  const [draftAutopilotState, setDraftAutopilotState] = useState<{
    readonly ownerKey: string;
    readonly config: DiscussionAutopilotDraftConfig | null;
  }>({ ownerKey: draftAutopilotOwnerKey, config: null });
  const draftAutopilotConfig =
    draftAutopilotState.ownerKey === draftAutopilotOwnerKey ? draftAutopilotState.config : null;
  const setDraftAutopilotConfig = (
    next:
      | DiscussionAutopilotDraftConfig
      | null
      | ((
          previous: DiscussionAutopilotDraftConfig | null,
        ) => DiscussionAutopilotDraftConfig | null),
  ) => {
    setDraftAutopilotState((current) => {
      const previous = current.ownerKey === draftAutopilotOwnerKey ? current.config : null;
      const resolved = typeof next === "function" ? next(previous) : next;
      return { ownerKey: draftAutopilotOwnerKey, config: resolved };
    });
  };
  const [mutatingAutopilot, setMutatingAutopilot] = useState(false);
  const stagedReview = useStagedDiscussionReview(environmentId, run?.runId ?? null);
  const stagedAudience = useStagedDiscussionAudience(environmentId, run?.runId ?? runId);
  const implementationThreadsById = useDiscussionImplementationShells(
    environmentId,
    data?.steps,
    stagedReview?.threadId ?? null,
  );
  const linkableImplementations = resolveDiscussionLinkableImplementations({
    steps: data?.steps ?? [],
    threadsById: implementationThreadsById,
  });
  const latestReviewedTurnByThreadId = data
    ? collectLatestReviewedTurnByThreadId(data.steps, data.discussionHistory)
    : new Map<ThreadId, number>();
  const [lastAppliedStagedAt, setLastAppliedStagedAt] = useState<number | null>(
    () => readStagedDiscussionReview(environmentId, run?.runId ?? runId)?.stagedAt ?? null,
  );
  const [lastAppliedAudienceAt, setLastAppliedAudienceAt] = useState<number | null>(
    () => readStagedDiscussionAudience(environmentId, run?.runId ?? runId)?.requestedAt ?? null,
  );
  const [jumpRequest, setJumpRequest] = useState<{
    readonly id: number;
    readonly target: DiscussionJumpTarget;
  } | null>(() => {
    const initialJump = readStagedDiscussionAudience(
      environmentId,
      run?.runId ?? runId,
    )?.jumpTarget;
    if (!initialJump) return null;
    const normalized =
      initialJump.audience === null ? null : [...initialJump.audience].sort((a, b) => a - b);
    return { id: 1, target: { ...initialJump, audience: normalized } };
  });
  const currentRunKey = run?.runId ?? "";
  const [processOverridesState, setProcessOverridesState] = useState<{
    readonly runKey: string;
    readonly overrides: ReadonlyMap<number, boolean>;
  }>(() => {
    const initialJump = readStagedDiscussionAudience(
      environmentId,
      run?.runId ?? runId,
    )?.jumpTarget;
    if (initialJump && (initialJump.kind === "reply" || initialJump.kind === "turn")) {
      return { runKey: currentRunKey, overrides: new Map([[initialJump.turn, true]]) };
    }
    return { runKey: currentRunKey, overrides: EMPTY_PROCESS_OPEN_OVERRIDES };
  });
  const [lastFindRevealKey, setLastFindRevealKey] = useState<string | null>(null);
  const processOpenOverrides =
    processOverridesState.runKey === currentRunKey
      ? processOverridesState.overrides
      : EMPTY_PROCESS_OPEN_OVERRIDES;
  const updateProcessOpenOverrides = (
    updater: (previous: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>,
  ) => {
    setProcessOverridesState((previous) => {
      const base =
        previous.runKey === currentRunKey ? previous.overrides : EMPTY_PROCESS_OPEN_OVERRIDES;
      const next = updater(base);
      if (previous.runKey === currentRunKey && next === previous.overrides) {
        return previous;
      }
      return { runKey: currentRunKey, overrides: next };
    });
  };
  const attempt = useRef<{ id: string; payload: string } | null>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Set the editor caret after the originating menu restores focus.
  useEffect(() => {
    if (!handoff) return;
    const frame = requestAnimationFrame(() => composerRef.current?.focusAt(0));
    return () => cancelAnimationFrame(frame);
  }, [handoff]);
  const promptRef = useRef("");
  const composerImagesRef = useRef<ChatComposerProps["composerImagesRef"]["current"]>([]);
  const composerFilesRef = useRef<ChatComposerProps["composerFilesRef"]["current"]>([]);
  const composerTerminalContextsRef = useRef<
    ChatComposerProps["composerTerminalContextsRef"]["current"]
  >([]);
  const jumpToEnd = useRef<(() => void) | null>(null);
  const anchorProcessCollapse = useRef<((turns: readonly number[] | null) => void) | null>(null);
  const [audience, setAudience] = useState<Audience>(() => {
    const initialStagedAudience = readStagedDiscussionAudience(environmentId, run?.runId ?? runId);
    if (initialStagedAudience !== null) {
      return initialStagedAudience.audience === null
        ? null
        : [...initialStagedAudience.audience].sort((a, b) => a - b);
    }
    return readStagedDiscussionReview(environmentId, run?.runId ?? runId) !== null
      ? null
      : (latest?.audience ?? (latest?.visibility === "single" ? latest.recipients : null));
  });
  const [response, setResponse] = useState<ResponseMode>(() => {
    if (handoff) return handoff.responseMode;
    const initialStagedAudience = readStagedDiscussionAudience(environmentId, run?.runId ?? runId);
    if (initialStagedAudience?.audience?.length === 1) return "normal";
    return latest?.visibility === "independent"
      ? "independent"
      : latest?.automatic
        ? "free"
        : "normal";
  });
  if (stagedAudience !== null && stagedAudience.requestedAt !== lastAppliedAudienceAt) {
    setLastAppliedAudienceAt(stagedAudience.requestedAt);
    const nextAudience =
      stagedAudience.audience === null ? null : [...stagedAudience.audience].sort((a, b) => a - b);
    setAudience(nextAudience);
    if (nextAudience?.length === 1 || response === "share") {
      setResponse("normal");
    }
    if (stagedAudience.jumpTarget) {
      const targetJump = stagedAudience.jumpTarget;
      if (targetJump.kind === "reply" || targetJump.kind === "turn") {
        const turnToOpen = targetJump.turn;
        updateProcessOpenOverrides((previous) =>
          previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
        );
      }
      setActiveTurn(targetJump.turn);
      setJumpRequest((previous) => ({
        id: (previous?.id ?? 0) + 1,
        target: { ...targetJump, audience: nextAudience },
      }));
    }
  }
  const stagedAudienceRunId = run?.runId ?? runId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears consumed one-shot audience handoff from external navigation store after commit
  useEffect(() => {
    if (stagedAudience === null || stagedAudienceRunId === null) return;
    clearStagedDiscussionAudience(environmentId, stagedAudienceRunId, stagedAudience.requestedAt);
  }, [environmentId, stagedAudience, stagedAudienceRunId]);
  if (stagedReview !== null && stagedReview.stagedAt !== lastAppliedStagedAt) {
    setLastAppliedStagedAt(stagedReview.stagedAt);
    if (audience !== null) {
      setAudience(null);
    }
    if (response === "share") {
      setResponse("normal");
    }
  }
  const [lastGroupResponse, setLastGroupResponse] = useState<"normal" | "free">(
    handoff?.responseMode === "free" || latest?.automatic ? "free" : "normal",
  );
  const [followUps, setFollowUps] = useState(() =>
    clampDiscussionFollowUps(handoff?.followUps ?? latest?.followUps ?? 3),
  );
  const [autoSummarize, setAutoSummarize] = useState(
    handoff?.autoSummarize ??
      (latest?.autoSummarize === true || typeof latest?.autoSummarize === "number"),
  );
  const [includeHistory, setIncludeHistory] = useState(latest?.includeHistory ?? false);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    handoff?.runtimeMode ?? latest?.runtimeMode ?? input?.runtimeMode ?? "approval-required",
  );
  const [t3Tools, setT3Tools] = useState(
    handoff?.t3Tools ?? latest?.t3Tools ?? input?.chat?.t3Tools ?? false,
  );
  const [replyQuotesByScope, setReplyQuotesByScope] = useState<
    ReadonlyMap<string, readonly DiscussionDraftQuote[]>
  >(() => new Map());
  const [sharing, setSharing] = useState<DiscussionSource | null>(null);
  const [addressed, setAddressed] = useState<readonly number[]>([]);
  const [findQuery, setFindQuery] = useState("");
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findNavigationId, setFindNavigationId] = useState(0);
  const [findFocusRequestId, setFindFocusRequestId] = useState(0);
  const [active, setActive] = useState(latest?.recipients[0] ?? 0);
  const [picker, setPicker] = useState<"members" | "model" | null>(null);
  const editingMember = !!input || audience !== null || picker === "model";
  const visibleProviders = providers.filter(isProviderInstancePickerVisible);
  const entries = providers.filter(isProviderInstancePickerReady);
  const options = new Map(
    entries.map(
      (entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)] as const,
    ),
  );
  const pickerOptions = new Map(
    visibleProviders.map(
      (entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)] as const,
    ),
  );
  // Instance labels can be account emails. Meeting authors also appear in other providers' prompts.
  const names = new Map(
    providers.map(
      ({ instanceId, displayName, driverKind }) =>
        [
          instanceId,
          displayName.includes("@")
            ? (PROVIDER_DISPLAY_NAMES[driverKind] ?? driverKind)
            : displayName,
        ] as const,
    ),
  );
  const [draftSelections, setDraftSelections] = useState<ReadonlyArray<ModelSelection>>(() => {
    if (input) return [];
    if (handoff) return handoff.selections;
    const initial = draft?.multipleModelSelections ?? (draft ? [draft.selectedModelSelection] : []);
    return initial.filter((item) =>
      options
        .get(item.instanceId)
        ?.some((model) => !model.isUnavailable && model.slug === item.model),
    );
  });
  const [draftSummaryModel, setDraftSummaryModel] = useState<ModelSelection | null>(
    handoff?.summaryModel ?? null,
  );
  const [pendingSummaryModel, setPendingSummaryModel] = useState<{
    readonly id: number;
    readonly value: ModelSelection | null;
    readonly expectedStepSeq: number;
  } | null>(null);
  const nextSummaryModelRequestIdRef = useRef(0);
  const serverSummaryResolution =
    input && data ? resolveDiscussionSummaryModel(input.summaryModel, data.steps) : null;
  const serverSummaryStepSeq = serverSummaryResolution?.nextStepSeq ?? 0;
  const activePendingSummaryModel =
    pendingSummaryModel !== null && serverSummaryStepSeq < pendingSummaryModel.expectedStepSeq
      ? pendingSummaryModel
      : null;
  const effectiveSummaryModel: ModelSelection | null = input
    ? activePendingSummaryModel !== null
      ? activePendingSummaryModel.value
      : (serverSummaryResolution?.summaryModel ?? null)
    : draftSummaryModel;
  const [draftAiFollowUpInherit, setDraftAiFollowUpInherit] = useState(true);
  const [pendingAiFollowUpConfig, setPendingAiFollowUpConfig] = useState<{
    readonly id: number;
    readonly enabled: boolean;
    readonly expectedStepSeq: number;
  } | null>(null);
  const nextAiFollowUpRequestIdRef = useRef(0);
  const serverAiFollowUpResolution =
    input && data ? resolveDiscussionAiFollowUpConfig(data.steps) : null;
  const serverAiFollowUpStepSeq = serverAiFollowUpResolution?.nextStepSeq ?? 0;
  const activePendingAiFollowUpConfig =
    pendingAiFollowUpConfig !== null &&
    serverAiFollowUpStepSeq < pendingAiFollowUpConfig.expectedStepSeq
      ? pendingAiFollowUpConfig
      : null;
  const effectiveAiFollowUpInherit = input
    ? activePendingAiFollowUpConfig !== null
      ? activePendingAiFollowUpConfig.enabled
      : (serverAiFollowUpResolution?.enabled ?? true)
    : draftAiFollowUpInherit;
  const canEditAiFollowUpConfig =
    !input || (!!run && !ended && !archived && run.status !== "paused" && canUpdate);
  const [pendingMemberModels, setPendingMemberModels] = useState<
    ReadonlyMap<
      number,
      {
        readonly runId: string;
        readonly id: string;
        readonly value: ModelSelection;
        readonly expectedStepSeq: number;
      }
    >
  >(() => new Map());
  const [memberSelectionOverrides, setMemberSelectionOverrides] = useState<
    ReadonlyMap<number, { readonly runId: string; readonly value: ModelSelection }>
  >(() => new Map());
  const serverMemberModelResolution =
    roster && data ? resolveDiscussionMemberModels(roster.participants, data.steps) : null;
  const serverMemberModelStepSeq = serverMemberModelResolution?.nextStepSeq ?? 0;
  const selections: ReadonlyArray<ModelSelection> = roster
    ? roster.participants.map((participant, index) => {
        const pending = pendingMemberModels.get(index);
        if (
          pending !== undefined &&
          pending.runId === currentRunKey &&
          serverMemberModelStepSeq < pending.expectedStepSeq
        ) {
          return pending.value;
        }
        const legacyOverride = !supportsDiscussionMemberModelUpdates
          ? memberSelectionOverrides.get(index)
          : undefined;
        if (legacyOverride !== undefined && legacyOverride.runId === currentRunKey) {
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
    : draftSelections;
  const members = roster?.participants ?? discussionMembers(draftSelections, names);
  const promptTokenOptions = useStablePromptTokenOptions(members);
  const removedMembers = roster?.removedMembers ?? [];
  const removedMemberSet = new Set(removedMembers);
  const activeMemberIndices = roster?.activeMembers ?? members.map((_, index) => index);
  const activeSelections = selections.filter((_, index) => !removedMemberSet.has(index));
  const eligible = audience ?? activeMemberIndices;
  const removedInAudience = audience ? audience.filter((index) => removedMemberSet.has(index)) : [];
  const activeEligible = eligible.filter((index) => !removedMemberSet.has(index));
  const canUseMultiMemberModes = !input || eligible.length >= 2;
  const effectiveResponse: ResponseMode =
    input && eligible.length < 2 && (response === "independent" || response === "free")
      ? "normal"
      : response;
  const labels = {
    single: gt`Private chat`,
    independent: gt`Independent answers`,
    public: gt`Public discussion`,
    group: gt`Group discussion`,
  };
  const scope = audience === null ? "public" : [...audience].sort((a, b) => a - b).join(",");
  const stepByName = data
    ? new Map(data.steps.map((step) => [step.name, step] as const))
    : EMPTY_STEP_MAP;
  const sources = discussionSources(timeline, members);
  const {
    sharesByScope,
    shares,
    pendingShares,
    hasUnresolvedShares,
    hasLoadingShares,
    setSharesForScope,
    clearAllShares,
  } = usePendingDiscussionShareResolution({
    environmentId,
    activeRunId,
    scope,
    sources,
    stepByName,
    members,
    discussionInput: input,
    canFetchMissing: activeRunId !== null && data?.discussionHistory !== undefined,
    ensureTurnLoaded,
  });
  const removeShareIdForScope = (targetScope: string, idToRemove: string) => {
    const currentIds = sharesByScope.get(targetScope) ?? EMPTY_SHARES;
    const nextIds = currentIds.filter((id) => id !== idToRemove);
    setSharesForScope(targetScope, nextIds);
    if (nextIds.length === 0 && targetScope === scope && response === "share") {
      setResponse("normal");
    }
  };
  const replyQuotes = replyQuotesByScope.get(scope) ?? EMPTY_REPLY_QUOTES;
  const addReplyQuotesForScope = (
    targetScope: string,
    incoming: readonly DiscussionDraftQuote[],
  ) => {
    if (incoming.length === 0) return;
    setReplyQuotesByScope((previous) => {
      const current = previous.get(targetScope) ?? EMPTY_REPLY_QUOTES;
      const merged = appendDiscussionDraftQuotes(current, incoming);
      if (merged === current) return previous;
      const next = new Map(previous);
      next.set(targetScope, merged);
      return next;
    });
  };
  const removeReplyQuoteForScope = (targetScope: string, quoteId: string) => {
    setReplyQuotesByScope((previous) => {
      const current = previous.get(targetScope);
      if (!current) return previous;
      const filtered = removeDiscussionDraftQuote(current, quoteId);
      if (filtered === current) return previous;
      const next = new Map(previous);
      if (filtered.length > 0) next.set(targetScope, filtered);
      else next.delete(targetScope);
      return next;
    });
  };
  const clearReplyQuotesForScope = (targetScope: string) => {
    setReplyQuotesByScope((previous) => {
      if (!previous.has(targetScope)) return previous;
      const next = new Map(previous);
      next.delete(targetScope);
      return next;
    });
  };
  const mode =
    effectiveResponse === "independent"
      ? "independent"
      : audience === null
        ? "public"
        : audience.length === 1
          ? "single"
          : "group";
  const draftKey = discussionDraftKey(run?.runId ?? threadKey, scope);
  const target = useStableScopedThreadRef(environmentId, draftKey);
  const currentDraft = useComposerThreadDraft(target);
  const scopedTimeline = discussionViewItems(timeline, audience, members.length);
  const scopedHistoryView = resolveDiscussionHistoryViewState(data, historyOverlay, scope);
  const globalHistoryView = resolveDiscussionHistoryViewState(data, historyOverlay);
  const inheritedContextCounts = discussionInheritedContextCounts(
    timeline,
    audience,
    data?.discussionHistory,
  );
  const requestLoadEarlier = (options?: DiscussionLoadEarlierOptions) => {
    if (activeRunId === null) return;
    void loadEarlierHistory({
      environmentId,
      input: {
        runId: activeRunId,
        ...(options !== undefined ? { options } : {}),
      },
    });
  };
  const handleLoadEarlier = () => {
    requestLoadEarlier({ scope });
  };
  const handleRetryLoadEarlier = () => {
    requestLoadEarlier({ retry: true });
  };
  const handleCollapseEarlier = () => {
    if (activeRunId === null) return;
    serverEnvironment.collapseEarlierDiscussionHistory(appAtomRegistry, {
      environmentId,
      runId: activeRunId,
    });
  };
  const handleLoadAllHistory = () => {
    requestLoadEarlier({ loadAll: true });
  };
  const handleLoadEarlierContext = () => {
    const includeIndependentForMembers =
      audience !== null && audience.length === 1 ? [audience[0]!] : undefined;
    requestLoadEarlier({
      scope: "public",
      ...(includeIndependentForMembers !== undefined ? { includeIndependentForMembers } : {}),
    });
  };
  const autoLoadedScopeKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-fetches the latest page when switching into a private or group scope whose historical turns lie outside the bounded tail
  useEffect(() => {
    if (activeRunId === null || audience === null) {
      autoLoadedScopeKeyRef.current = null;
      return;
    }
    const scopeKey = `${activeRunId}:${scope}`;
    if (
      scopedTimeline.length > 0 ||
      !scopedHistoryView.hasMoreEarlier ||
      historyOverlay.loadingEarlier ||
      historyOverlay.earlierError !== null
    ) {
      return;
    }
    if (autoLoadedScopeKeyRef.current === scopeKey) return;
    autoLoadedScopeKeyRef.current = scopeKey;
    void loadEarlierHistory({
      environmentId,
      input: { runId: activeRunId, options: { scope } },
    });
  }, [
    activeRunId,
    audience,
    environmentId,
    historyOverlay.earlierError,
    historyOverlay.loadingEarlier,
    loadEarlierHistory,
    scope,
    scopedHistoryView.hasMoreEarlier,
    scopedTimeline.length,
  ]);
  const loadedJumpRequestKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches earlier history through an unloaded target turn when jumping from the outline or a cross-route review banner
  useEffect(() => {
    if (activeRunId === null || jumpRequest === null) return;
    const history = data?.discussionHistory;
    if (!history) return;
    if (history.loadedTurns.includes(jumpRequest.target.turn)) return;
    const requestKey = `${activeRunId}:${jumpRequest.id}`;
    if (loadedJumpRequestKeyRef.current === requestKey) return;
    loadedJumpRequestKeyRef.current = requestKey;
    const targetScope =
      jumpRequest.target.audience === null
        ? "public"
        : [...jumpRequest.target.audience].sort((a, b) => a - b).join(",");
    void loadEarlierHistory({
      environmentId,
      input: {
        runId: activeRunId,
        options: { throughTurn: jumpRequest.target.turn, scope: targetScope },
      },
    });
  }, [activeRunId, data?.discussionHistory, environmentId, jumpRequest, loadEarlierHistory]);
  const priorDiscussionCount = discussionIndependentPriorRoundCount(
    timeline,
    data?.discussionHistory,
  );
  const effectiveIncludeHistory = includeHistory && priorDiscussionCount > 0;
  const privateCompactTarget =
    run && !ended && run.status !== "paused" && mode === "single" && audience?.length === 1
      ? discussionCompactMemberTarget({
          scopedTimeline,
          allTimeline: timeline,
          participants: members,
          selections,
          discussionEnvironmentId: environmentId,
          runActive: !ended,
          memberIndex: audience[0]!,
          audience,
          discussionHistory: data?.discussionHistory,
        })
      : null;
  const privateCompactScopedRef = privateCompactTarget?.threadRef
    ? scopeThreadRef(
        privateCompactTarget.threadRef.environmentId,
        privateCompactTarget.threadRef.threadId,
      )
    : null;
  const canOperatePrivateMember = useEnvironmentScope(
    privateCompactTarget?.threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const privateCompactProjection =
    useQuietThreadProjection(privateCompactScopedRef)?.projection ?? null;
  const runtimeModeLimitsFor = runtimeModeLimitsTarget(
    environmentId,
    draftRuntimeModeLimitsInstance(
      undefined,
      activeSelections.length ? activeSelections : entries.length ? entries : null,
    ),
    gitCwd,
  );
  const runtimeModeLimits = useProviderRuntimeModeLimits(runtimeModeLimitsFor);
  const { modes: supportedRuntimeModes, mode: providerCompatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      draftSupportedRuntimeModes(
        undefined,
        activeSelections.length ? activeSelections : entries.length ? entries : null,
        providers.map((item) => item.snapshot),
      ),
    );
  const compatibleRuntimeMode =
    clampManagedRuntimeMode(managedPolicy, providerCompatibleRuntimeMode, supportedRuntimeModes) ??
    providerCompatibleRuntimeMode;
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    supportedRuntimeModes,
    managedPolicy,
    m,
    runtimeModeLimits,
  );
  const runtimeModeCeilingDenial = runtimeModeDenial(managedPolicy, compatibleRuntimeMode, m);
  const question = currentDraft.prompt;
  const mentioned = discussionMentions(question, members);
  const activeMentionedMembers =
    mode === "single" || effectiveResponse === "share"
      ? []
      : (mentioned ?? []).filter(
          (index) => activeEligible.includes(index) && members[index] !== undefined,
        );
  const effectiveAddressed = addressed.filter((index) => activeEligible.includes(index));
  const speakers = [...new Set([...effectiveAddressed, ...(mentioned ?? [])])];
  const recipients = effectiveResponse === "share" || !speakers.length ? eligible : speakers;
  const automatic = effectiveResponse === "free" && (mode === "public" || mode === "group");
  const activeMemberInstanceIds = [
    ...new Set(
      activeMemberIndices
        .map((index) => members[index]?.instanceId)
        .filter((instanceId): instanceId is ProviderInstanceId => instanceId !== undefined),
    ),
  ];
  const memberProviders = members.map(({ instanceId }) =>
    entries.find((item) => item.instanceId === instanceId),
  );
  const skillLists = memberProviders.map((provider) =>
    provider ? resolveProviderSkillsForCwd(provider.snapshot, gitCwd) : [],
  );
  const skills = dedupeProviderSkillsByName(skillLists.flat());
  const mentionedSkills = new Set(
    discussionMentionedSkills(question, skills).map(({ name }) => name),
  );
  const unsupported = skills
    .filter((skill) => mentionedSkills.has(skill.name))
    .flatMap((skill) =>
      recipients
        .filter((i) => {
          // Generic ACP registry agents don't scan local skill folders, so an empty list is unknown rather than missing.
          if (
            memberProviders[i]?.snapshot.driver === "acpRegistry" &&
            (skillLists[i]?.length ?? 0) === 0
          ) {
            return false;
          }
          return !skillLists[i]?.some((s) => s.name === skill.name);
        })
        .map((i) => `${members[i]?.name} · ${skill.name}`),
    );
  const fallbackActiveIndex = activeEligible[0] ?? activeMemberIndices[0] ?? 0;
  const resolvedActive =
    active >= 0 && active < selections.length && !removedMemberSet.has(active)
      ? active
      : fallbackActiveIndex;
  const oneModel = picker === "model" || mode === "single";
  const targetIndex =
    picker !== "model" && oneModel ? (recipients[0] ?? resolvedActive) : resolvedActive;
  const selected = selections[targetIndex];
  const entry = entries.find((item) => item.instanceId === selected?.instanceId);
  const currentId = selected?.instanceId ?? entries[0]?.instanceId;
  const canManageMembers = !input
    ? !busy
    : ready &&
      !ended &&
      !busy &&
      !queuedDiscussion &&
      canUpdate &&
      run?.status !== "paused" &&
      !mutatingMembers;
  const memberManageDisabledReason = !input
    ? busy
      ? gt`Wait for the current round to finish before changing members`
      : null
    : canManageMembers
      ? null
      : ended
        ? gt`This discussion has ended`
        : run?.status === "paused"
          ? gt`This discussion is paused`
          : !canUpdate
            ? gt`You don’t have permission to update this discussion.`
            : mutatingMembers
              ? gt`Updating members…`
              : gt`Wait for the current round to finish before changing members`;
  const canEditModels =
    (input ? canUpdate : canStart) &&
    !ended &&
    !busy &&
    !mutatingMembers &&
    run?.status !== "paused";
  const canEditSummaryModel = !input ? !busy : !ended && run?.status !== "paused" && canUpdate;
  const summaryModelDisabledReason = !input
    ? busy
      ? gt`Updating summary model…`
      : null
    : canEditSummaryModel
      ? updatingSummaryModel
        ? gt`Updating summary model…`
        : null
      : ended
        ? gt`This discussion has ended`
        : run?.status === "paused"
          ? gt`This discussion is paused`
          : !canUpdate
            ? gt`You don’t have permission to update this discussion.`
            : null;
  const handleSummaryModelChange = async (next: ModelSelection | null) => {
    const normalizedNext = next
      ? {
          instanceId: next.instanceId,
          model: next.model,
          ...(next.options?.length ? { options: next.options } : {}),
        }
      : null;
    if (sameSummaryModelSelection(normalizedNext, effectiveSummaryModel)) return;
    if (!input) {
      if (busy) return;
      setDraftSummaryModel(normalizedNext);
      return;
    }
    if (!run || !canEditSummaryModel || updatingSummaryModel) return;
    const requestId = (nextSummaryModelRequestIdRef.current += 1);
    const expectedStepSeq =
      Math.max(serverSummaryStepSeq, activePendingSummaryModel?.expectedStepSeq ?? 0) + 1;
    setPendingSummaryModel({ id: requestId, value: normalizedNext, expectedStepSeq });
    setUpdatingSummaryModel(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn: 0,
        action: { _tag: "setSummaryModel", summaryModel: normalizedNext },
      },
    });
    setUpdatingSummaryModel(false);
    if (result._tag === "Failure") {
      setPendingSummaryModel((current) => (current?.id === requestId ? null : current));
      if (!isAtomCommandInterrupted(result)) {
        const failureMessage = formatEnvironmentQueryError(result.cause, m);
        setError(failureMessage);
        toastManager.add({
          type: "error",
          title: gt`Could not update summary model`,
          description: failureMessage,
        });
      }
      return;
    }
    refresh();
  };
  const syncAiFollowUpConfig = async (params: {
    readonly enabled: boolean;
    readonly responseOverride?: "normal" | "free" | undefined;
    readonly followUpsOverride?: number | undefined;
    readonly autoSummarizeOverride?: boolean | undefined;
  }) => {
    if (!input) {
      if (busy) return;
      setDraftAiFollowUpInherit(params.enabled);
      return;
    }
    if (!run || !data || !canEditAiFollowUpConfig) return;
    const currentResponse = params.responseOverride ?? effectiveResponse;
    const targetFollowUps =
      currentResponse === "free"
        ? clampDiscussionFollowUps(params.followUpsOverride ?? followUps)
        : 0;
    const targetAutoSummarize =
      currentResponse === "free" ? (params.autoSummarizeOverride ?? autoSummarize) : false;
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
    setPendingAiFollowUpConfig({ id: requestId, enabled: params.enabled, expectedStepSeq });
    const result = await update({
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
    refresh();
  };
  const updateMemberSelection = (index: number, next: ModelSelection) => {
    const normalizedNext: ModelSelection = {
      instanceId: next.instanceId,
      model: next.model,
      ...(next.options?.length ? { options: next.options } : {}),
    };
    if (roster) {
      const currentSelection = selections[index];
      if (currentSelection && modelSelectionsEqual(currentSelection, normalizedNext)) return;
      if (!supportsDiscussionMemberModelUpdates) {
        setMemberSelectionOverrides((previous) =>
          new Map(previous).set(index, { runId: currentRunKey, value: normalizedNext }),
        );
        return;
      }
      if (!run || !canEditModels) return;
      const targetRunId = run.runId;
      const requestId = randomUUID();
      setPendingMemberModels((previous) => {
        let maxPendingSeq = serverMemberModelStepSeq;
        for (const entry of previous.values()) {
          if (entry.runId === targetRunId && serverMemberModelStepSeq < entry.expectedStepSeq) {
            maxPendingSeq = Math.max(maxPendingSeq, entry.expectedStepSeq);
          }
        }
        const updated = new Map(previous);
        updated.set(index, {
          runId: targetRunId,
          id: requestId,
          value: normalizedNext,
          expectedStepSeq: maxPendingSeq + 1,
        });
        return updated;
      });
      setError(null);
      void update({
        environmentId,
        input: {
          runId: targetRunId,
          turn,
          action: {
            _tag: "setMemberModel",
            member: index,
            model: normalizedNext.model,
            ...(normalizedNext.options?.length ? { options: normalizedNext.options } : {}),
          },
        },
      }).then((result) => {
        if (result._tag === "Failure") {
          setPendingMemberModels((previous) => {
            const current = previous.get(index);
            if (!current || current.id !== requestId) return previous;
            const updated = new Map(previous);
            updated.delete(index);
            return updated;
          });
          if (!isAtomCommandInterrupted(result)) {
            const failureMessage = formatEnvironmentQueryError(result.cause, m);
            setError(failureMessage);
            toastManager.add({
              type: "error",
              title: gt`Could not update member model`,
              description: failureMessage,
            });
          }
          return;
        }
        refresh();
      });
      return;
    }
    setDraftSelections((previous) =>
      previous.map((item, i) => (i === index ? normalizedNext : item)),
    );
    setDraftAutopilotConfig((previous) => {
      if (previous === null || previous.implementer.member !== index) return previous;
      if (
        previous.implementer.modelSelection &&
        previous.implementer.modelSelection.instanceId !== normalizedNext.instanceId
      ) {
        return null;
      }
      return {
        ...previous,
        implementer: {
          ...previous.implementer,
          modelSelection: normalizedNext,
        },
      };
    });
  };
  const toggle = (instanceId: ProviderInstanceId, model: string) => {
    if (input || audience !== null) return;
    const next = toggleDiscussionModel(draftSelections, { instanceId, model });
    if (next.length < draftSelections.length) {
      const removedIndices: number[] = [];
      for (let i = 0; i < draftSelections.length; i += 1) {
        const item = draftSelections[i]!;
        if (item.instanceId === instanceId && item.model === model) {
          removedIndices.push(i);
        }
      }
      if (removedIndices.length > 0) {
        setDraftAutopilotConfig((previous) =>
          reconcileDraftAutopilotOnMemberRemoved(previous, removedIndices, next.length),
        );
      }
    }
    setDraftSelections(next);
    setActive(Math.max(0, next.length - 1));
    setAddressed([]);
    clearAllShares();
  };
  const choose = (instanceId: ProviderInstanceId, model: string) => {
    if (!editingMember) {
      const index = draftSelections.findIndex(
        (item) => item.instanceId === instanceId && item.model === model,
      );
      if (index === -1) toggle(instanceId, model);
      else setActive(index);
      return;
    }
    const match = selections.findIndex(
      (item, index) =>
        !removedMemberSet.has(index) && item.instanceId === instanceId && item.model === model,
    );
    const target =
      !oneModel && match !== -1
        ? match
        : instanceId === currentId && !removedMemberSet.has(targetIndex)
          ? targetIndex
          : selections.findIndex(
              (item, index) => !removedMemberSet.has(index) && item.instanceId === instanceId,
            );
    if (target < 0) return;
    if (!oneModel) setActive(target);
    if (model !== selections[target]?.model) {
      updateMemberSelection(target, { instanceId, model });
    }
  };
  const handleMemberModelChange = (index: number, model: string) => {
    const current = selections[index];
    if (!current || model === current.model) return;
    updateMemberSelection(index, { instanceId: current.instanceId, model });
  };
  const handleMemberModelOptionsChange = (
    index: number,
    nextOptions: ModelSelection["options"],
  ) => {
    const current = selections[index];
    if (!current) return;
    updateMemberSelection(index, {
      instanceId: current.instanceId,
      model: current.model,
      ...(nextOptions ? { options: nextOptions } : {}),
    });
  };
  const handleAddMember = async (instanceId: ProviderInstanceId, model: string) => {
    if (!input) {
      if (busy) return;
      const next = [...draftSelections, { instanceId, model }];
      setDraftSelections(next);
      setActive(next.length - 1);
      setAddressed([]);
      clearAllShares();
      return;
    }
    if (!run || !canManageMembers) return;
    const name = nextDiscussionMemberName(members, instanceId, names);
    setMutatingMembers(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: { _tag: "addMember", participant: { name, instanceId, model } },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failureMessage = formatEnvironmentQueryError(result.cause, m);
        setError(failureMessage);
        toastManager.add({
          type: "error",
          title: gt`Could not add member`,
          description: failureMessage,
        });
      }
      return;
    }
    refresh();
  };
  const handleRemoveMember = async (index: number) => {
    if (!input) {
      if (busy || index < 0 || index >= draftSelections.length) return;
      const next = draftSelections.filter((_, i) => i !== index);
      setDraftSelections(next);
      setDraftAutopilotConfig((previous) =>
        reconcileDraftAutopilotOnMemberRemoved(previous, [index], next.length),
      );
      setActive((current) =>
        next.length === 0
          ? 0
          : current === index
            ? Math.max(0, Math.min(index, next.length - 1))
            : current > index
              ? current - 1
              : current,
      );
      setAddressed((previous) =>
        previous.flatMap((i) => (i === index ? [] : [i > index ? i - 1 : i])),
      );
      if (audience !== null) {
        const nextAudience = audience.flatMap((i) => (i === index ? [] : [i > index ? i - 1 : i]));
        setAudience(
          nextAudience.length === 0 || nextAudience.length === next.length ? null : nextAudience,
        );
      }
      clearAllShares();
      return;
    }
    if (!run || !canManageMembers || activeMemberIndices.length < 2) return;
    setMutatingMembers(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: { _tag: "removeMember", member: index },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failureMessage = formatEnvironmentQueryError(result.cause, m);
        setError(failureMessage);
        toastManager.add({
          type: "error",
          title: gt`Could not remove member`,
          description: failureMessage,
        });
      }
      return;
    }
    setAddressed((previous) => previous.filter((i) => i !== index));
    refresh();
  };
  const handleRestoreMembers = async (indices: ReadonlyArray<number>) => {
    if (!run || !canManageMembers || indices.length === 0) return;
    setMutatingMembers(true);
    setError(null);
    let restoredAny = false;
    for (const index of indices) {
      const result = await update({
        environmentId,
        input: {
          runId: run.runId,
          turn,
          action: { _tag: "restoreMember", member: index },
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const failureMessage = formatEnvironmentQueryError(result.cause, m);
          setError(failureMessage);
          toastManager.add({
            type: "error",
            title: gt`Could not restore member`,
            description: failureMessage,
          });
        }
        break;
      }
      restoredAny = true;
    }
    setMutatingMembers(false);
    if (restoredAny) {
      refresh();
    }
  };
  const handleRestoreMember = (index: number) => handleRestoreMembers([index]);
  const changeAudience = (value: Audience, next: ResponseMode = response) => {
    const resolvedResponse: ResponseMode =
      value?.length === 1 && next !== "share" ? "normal" : next;
    if (value !== null && run) {
      clearStagedDiscussionReview(environmentId, run.runId);
    }
    setAudience(value);
    setActive(value?.[0] ?? active);
    setAddressed([]);
    setResponse(resolvedResponse);
    if (value?.length !== 1 && (resolvedResponse === "normal" || resolvedResponse === "free")) {
      setLastGroupResponse(resolvedResponse);
    }
    if (value !== null && implementDialogRequest !== null) {
      setImplementDialogRequest(null);
    }
    if (value !== null && autopilotDialogMode !== null) {
      setAutopilotDialogMode(null);
    }
    setError(null);
    setShowScrollToBottom(false);
    setActiveTurn(null);
    if (findOpen) {
      setFindActiveIndex(0);
      setFindNavigationId((count) => count + 1);
    }
  };
  const handleJumpToTarget = (jumpTarget: DiscussionJumpTarget) => {
    const targetAudience =
      jumpTarget.audience === null ? null : [...jumpTarget.audience].sort((a, b) => a - b);
    const targetScope = targetAudience === null ? "public" : targetAudience.join(",");
    if (targetScope !== scope) {
      changeAudience(targetAudience);
    }
    if (jumpTarget.kind === "reply" || jumpTarget.kind === "turn") {
      const targetTurnItem = timeline.find((item) => item.turn === jumpTarget.turn);
      const shouldOpenProcess =
        targetTurnItem === undefined ||
        (targetTurnItem.message.visibility !== "independent" && targetTurnItem.replies.length >= 2);
      if (shouldOpenProcess) {
        const turnToOpen = jumpTarget.turn;
        updateProcessOpenOverrides((previous) =>
          previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
        );
      }
    }
    setActiveTurn(jumpTarget.turn);
    setJumpRequest((previous) => ({
      id: (previous?.id ?? 0) + 1,
      target: {
        ...jumpTarget,
        audience: targetAudience,
      },
    }));
  };
  const address = (index: number) => {
    if (!activeEligible.includes(index)) return;
    setActive(index);
    setAddressed(
      effectiveAddressed.includes(index)
        ? effectiveAddressed.filter((i) => i !== index)
        : [...effectiveAddressed, index],
    );
  };
  const canStop = !!run && !ended && !ready && !busy && canUpdate && turn > 0;
  const discussionHasNonPromptContent =
    currentDraft.images.length > 0 ||
    currentDraft.files.length > 0 ||
    currentDraft.terminalContexts.length > 0 ||
    currentDraft.previewAnnotations.length > 0 ||
    currentDraft.reviewComments.length > 0 ||
    currentDraft.threadContexts.length > 0 ||
    currentDraft.discussionContexts.length > 0 ||
    currentDraft.environmentContexts.length > 0 ||
    currentDraft.replyTo !== null ||
    shares.length > 0;
  const discussionUsageLimitsCommand =
    onUsageLimitsCommand && !discussionHasNonPromptContent ? onUsageLimitsCommand : undefined;
  const privateCompactProvider = privateCompactTarget
    ? providers.find((item) => item.instanceId === privateCompactTarget.instanceId)
    : undefined;
  const privateCompactThreadBusy =
    privateCompactTarget?.status === "running" ||
    (privateCompactProjection?.runs.some(
      (item) =>
        item.status === "preparing" ||
        item.status === "queued" ||
        item.status === "starting" ||
        item.status === "running",
    ) ??
      false);
  const privateCompactAvailable =
    privateCompactTarget !== null &&
    canOperatePrivateMember &&
    privateCompactProvider !== undefined &&
    hasAvailableCompactionProvider({
      providers,
      driverKind: privateCompactProvider.driverKind,
      instanceId: privateCompactTarget.instanceId,
      lockedInstanceId: privateCompactTarget.instanceId,
    });
  const privateCompactEnabled =
    privateCompactAvailable &&
    !privateCompactThreadBusy &&
    !canStop &&
    !busy &&
    compactingMemberIndices.size === 0;
  const canStartSideChat =
    activeMemberIndices.length >= 2 &&
    (run ? canUpdate && !ended && run.status !== "paused" : canStart);
  const sideChatCommandAvailable = canStartSideChat && !discussionHasNonPromptContent;
  const localCommandDraft =
    !discussionHasNonPromptContent &&
    ((discussionUsageLimitsCommand !== undefined && isUsageLimitsCommand(question)) ||
      (sideChatCommandAvailable && parseSideChatCommand(question) !== null) ||
      (privateCompactEnabled && /^\s*\/compact\s*$/i.test(question)));
  const unavailable = selections.some(
    ({ instanceId, model }, i) =>
      (!input || recipients.includes(i) || (automatic && activeEligible.includes(i))) &&
      !options.get(instanceId)?.some((item) => item.slug === model && !item.isUnavailable),
  );
  const invalidMentionError = mentioned === null ? gt`Check the name after @.` : null;
  const skillNotice =
    unsupported.length > 0 && effectiveResponse !== "share"
      ? gt`May not be installed for ${{ members: unsupported.join(", ") }} (you can still send).`
      : null;
  const activeThreadRefs = referencedThreadContexts(currentDraft);
  const activeDiscussionRefs = referencedDiscussionContexts(currentDraft);
  const distinctConversationRefCount = new Set<string>([
    ...activeThreadRefs.map((record) => `thread:${record.environmentId}/${record.threadId}`),
    ...activeDiscussionRefs.map((record) => `discussion:${record.environmentId}/${record.runId}`),
  ]).size;
  const totalDraftAttachmentCount =
    currentDraft.images.length +
    currentDraft.files.length +
    currentDraft.persistedAttachments.length;
  const emptyHandoff =
    !!handoff && !totalDraftAttachmentCount && !hasDiscussionHandoffText(question);
  const hasUnsupportedConversationRef =
    currentDraft.environmentContexts.length > 0 ||
    activeThreadRefs.some((record) => {
      if (record.environmentId !== environmentId) return true;
      const shell = readThreadShell({
        environmentId: record.environmentId,
        threadId: record.threadId,
      });
      return shell !== null && (shell.deletedAt !== null || shell.workflowRun?.discussion === true);
    }) ||
    activeDiscussionRefs.some(
      (record) =>
        record.environmentId !== environmentId || (run != null && record.runId === run.runId),
    );
  const blocked = recipients.some((i) => !activeEligible.includes(i))
    ? gt`Choose speakers within the audience.`
    : hasUnresolvedShares
      ? hasLoadingShares
        ? gt`Wait for shared messages to finish loading.`
        : gt`Remove unavailable shared messages before sending.`
      : hasUnsupportedConversationRef
        ? gt`Share selected text instead of linking another thread.`
        : distinctConversationRefCount > 5
          ? gt`Attach at most 5 referenced threads or discussions per message.`
          : distinctConversationRefCount > 0 &&
              totalDraftAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
            ? gt`Remove an attachment before referencing another thread or discussion.`
            : discussionUnsupportedSlashCommand({
                  question,
                  allowUsageLimits: discussionUsageLimitsCommand !== undefined,
                  allowSideChat: sideChatCommandAvailable,
                  allowCompact: privateCompactEnabled && !discussionHasNonPromptContent,
                })
              ? gt`Open the member thread to run this command.`
              : !(run ? canUpdate : canStart)
                ? run
                  ? gt`You don’t have permission to update this discussion.`
                  : gt`You don’t have permission to start a discussion.`
                : available === false
                  ? gt`This server doesn’t support discussions.`
                  : !input && !baseRef
                    ? gt`Open a Git project with at least one commit.`
                    : !entries.length || unavailable
                      ? gt`Choose available models.`
                      : runtimeModeCeilingDenial
                        ? runtimeModeCeilingDenial
                        : invalidMentionError !== null
                          ? invalidMentionError
                          : selections.length < 2
                            ? null
                            : mode === "single" && recipients.length !== 1
                              ? gt`Choose one person`
                              : mode === "independent" && recipients.length < 2
                                ? gt`Choose at least two models`
                                : !recipients.length
                                  ? gt`Who should respond?`
                                  : null;
  const clearSent = (sent: typeof currentDraft) => {
    const store = useComposerDraftStore.getState();
    if (
      !composerDraftContentChanged(sent, store.getComposerDraft(target) ?? null) &&
      !hasPendingKeys(composerTargetKey(target))
    ) {
      store.clearComposerContent(target);
      releaseDraftAttachments([...sent.images, ...sent.files]);
      promptRef.current = "";
      composerRef.current?.resetCursorState();
    } else if (sent.replyTo !== null && store.getComposerDraft(target)?.replyTo === sent.replyTo) {
      store.setReplyTo(target, null);
    }
    setAddressed([]);
    setSharesForScope(scope, []);
    clearReplyQuotesForScope(scope);
    if (response === "share") setResponse("normal");
  };
  const runMemberCompaction = async (
    member: DiscussionMemberSummary,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string | null }> => {
    if (!member.threadRef) return { ok: false, message: null };
    const memberSelection = selections[member.index] ?? {
      instanceId: member.instanceId,
      model: member.model,
      ...(member.options ? { options: member.options } : {}),
    };
    const memberProvider = providers.find((item) => item.instanceId === member.instanceId);
    if (
      !memberProvider ||
      !hasAvailableCompactionProvider({
        providers,
        driverKind: memberProvider.driverKind,
        instanceId: member.instanceId,
        lockedInstanceId: member.instanceId,
      })
    ) {
      return {
        ok: false,
        message: gt`This provider does not support manual context compaction.`,
      };
    }
    const result = await startThreadTurn({
      environmentId: member.threadRef.environmentId,
      input: {
        threadId: member.threadRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: "/compact",
          attachments: [],
        },
        modelSelection: memberSelection,
        runtimeMode: compatibleRuntimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) {
        return { ok: false, message: null };
      }
      const cause = squashAtomCommandFailure(result);
      return {
        ok: false,
        message: thrownErrorMessage(cause, m) ?? gt`Failed to compact context.`,
      };
    }
    return { ok: true };
  };
  const compactMember = async (member: DiscussionMemberSummary) => {
    if (compactingMemberIndices.size > 0 || !member.threadRef) return;
    setCompactingMemberIndices(new Set([member.index]));
    setError(null);
    const outcome = await runMemberCompaction(member);
    setCompactingMemberIndices(new Set());
    if (!outcome.ok) {
      if (outcome.message) setError(outcome.message);
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Compacting context for ${{ name: member.name }}`,
    });
  };
  const compactAllMembers = async (targets: ReadonlyArray<DiscussionActiveMemberSummary>) => {
    if (compactingMemberIndices.size > 0 || busy || canStop || ended || run?.status === "paused") {
      return;
    }
    const operableEnvironments = new Set(
      targets.flatMap((member) =>
        member.threadRef &&
        readEnvironmentScope(member.threadRef.environmentId, AuthOrchestrationOperateScope)
          ? [member.threadRef.environmentId]
          : [],
      ),
    );
    const eligibleTargets = discussionCompactableMembers({
      members: targets,
      providers,
      operableEnvironments,
      idleOnly: true,
    }).filter((member) => {
      const ref = member.threadRef;
      if (!ref) return false;
      const projection = appAtomRegistry.get(
        environmentThreadDetails.quietThreadAtom(scopeThreadRef(ref.environmentId, ref.threadId)),
      )?.projection;
      return !(
        projection?.runs.some(
          (item) =>
            item.status === "preparing" ||
            item.status === "queued" ||
            item.status === "starting" ||
            item.status === "running",
        ) ?? false
      );
    });
    if (eligibleTargets.length === 0) return;
    setCompactingMemberIndices(new Set(eligibleTargets.map((member) => member.index)));
    setError(null);
    const outcomes = await Promise.all(
      eligibleTargets.map(async (member) => ({
        member,
        outcome: await runMemberCompaction(member),
      })),
    );
    setCompactingMemberIndices(new Set());
    const succeeded = outcomes.filter(({ outcome }) => outcome.ok);
    const failures = outcomes.flatMap(({ member, outcome }) =>
      !outcome.ok && outcome.message ? [{ member, message: outcome.message }] : [],
    );
    if (failures.length > 0) {
      setError(
        eligibleTargets.length === 1
          ? failures[0]!.message
          : gt`Failed to compact context: ${{
              details: failures
                .map(({ member, message }) => `${member.name}: ${message}`)
                .join(" · "),
            }}`,
      );
    }
    if (succeeded.length === 1) {
      toastManager.add({
        type: "info",
        title: gt`Compacting context for ${{ name: succeeded[0]!.member.name }}`,
      });
    } else if (succeeded.length > 1) {
      toastManager.add({
        type: "info",
        title: gt`${plural(
          { count: succeeded.length },
          {
            one: part`Compacting context for ${{ count: succeeded.length }} member`,
            other: part`Compacting context for ${{ count: succeeded.length }} members`,
          },
        )}`,
      });
    }
  };
  const stagedLink =
    stagedReview !== null
      ? (linkableImplementations.implementations.find(
          (item) => item.link.threadId === stagedReview.threadId,
        )?.link ?? null)
      : null;
  const stagedThreadShell =
    stagedReview !== null ? (implementationThreadsById.get(stagedReview.threadId) ?? null) : null;
  const activeStagedReviewState =
    audience === null && run && !ended && run.status !== "paused" && stagedReview !== null
      ? resolveDiscussionReviewStagedState({
          thread: stagedThreadShell,
          link: stagedLink,
          existingDraft: question,
          discussionEnded: ended,
          dirty: stagedReview.dirty,
          implementerLabel: stagedReview.implementerLabel,
        })
      : null;
  const publicTurns = collectDiscussionPublicTurns(timeline, members.length);
  const publicDiscussionTitle = run
    ? resolveDiscussionPublicTitle({
        mode: input?.mode,
        runTitle: run.title,
        publicTurns,
        fallbackTitle: gt`Multi-agent discussion`,
        discussionHistory: data?.discussionHistory,
      })
    : gt`Multi-agent discussion`;
  const fallbackImplementTarget =
    run && input && data
      ? selectDiscussionImplementationTargetTurn(
          timeline,
          data.steps,
          members.length,
          data.discussionHistory,
        )
      : null;
  const canDispatchImplementation =
    !!run &&
    !!input &&
    input.mode === "chat" &&
    !ended &&
    run.status !== "paused" &&
    audience === null &&
    canOperateThread &&
    canUpdate &&
    (entries.length > 0 || linkableImplementations.continueCandidates.length > 0) &&
    fallbackImplementTarget !== null;
  const hasContinueTarget = linkableImplementations.continueCandidates.length > 0;
  const formatSummaryMarkdown = (summary: DiscussionRoundSummary | null | undefined) =>
    summary
      ? discussionSummaryMarkdown(summary, {
          conclusions: gt`Key conclusions`,
          disagreements: gt`Open disagreements`,
          decisions: gt`Needs your decision`,
        })
      : null;
  const openImplementDialogWithSummaryCheck = async (
    targetTurn: number,
    preferredMember: number | null,
    knownSummaryMarkdown?: string | null,
  ) => {
    if (!canDispatchImplementation || !run || !data || loadingImplementTurn) return;
    await runWithBusyFlag(setLoadingImplementTurn, async () => {
      const resolved = await resolveDiscussionImplementSummary({
        environmentId,
        runId: run.runId,
        data,
        targetTurn,
        knownSummaryMarkdown,
        formatSummaryMarkdown,
        ensureTurnLoaded,
      });
      if (!resolved.ok) {
        if (!isAtomCommandInterrupted(resolved.result)) {
          toastManager.add({
            type: "error",
            title: gt`Could not load round summary`,
            description:
              thrownErrorMessage(squashAtomCommandFailure(resolved.result), m) ??
              gt`Try again before starting implementation.`,
            actionProps: {
              children: gt`Retry`,
              onClick: () => {
                void openImplementDialogWithSummaryCheck(targetTurn, preferredMember, null);
              },
            },
          });
        }
        return;
      }
      setImplementDialogRequest({
        turn: targetTurn,
        preferredMember,
        summaryMarkdown: resolved.summaryMarkdown,
      });
    });
  };
  const openImplementDialogForTurn = (targetTurn: number, summaryMarkdown?: string | null) => {
    void openImplementDialogWithSummaryCheck(targetTurn, null, summaryMarkdown ?? null);
  };
  const openImplementDialogFromMenu = (preferredMember: number | null) => {
    if (!canDispatchImplementation || !fallbackImplementTarget) return;
    void openImplementDialogWithSummaryCheck(
      fallbackImplementTarget.turn,
      preferredMember,
      formatSummaryMarkdown(fallbackImplementTarget.summary),
    );
  };
  const openImplementFromTitleMenuStable = useStableCallback(() =>
    openImplementDialogFromMenu(null),
  );
  const handoffStable = useStableCallback(() => {
    if (!run || !roster || !canStart) return;
    onHandoff(
      buildDiscussionHandoffSeed({
        environmentId,
        projectId: project,
        runId: run.runId,
        title: publicDiscussionTitle,
        activeMembers: roster.activeMembers,
        implementations: linkableImplementations,
        selections,
        summaryModel: effectiveSummaryModel,
        runtimeMode: compatibleRuntimeMode,
        responseMode: response,
        followUps,
        autoSummarize,
        t3Tools,
      }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the active discussion's implement trigger for DiscussionTitle's overflow menu
  useEffect(() => {
    if (!run) return;
    return registerDiscussionImplementController(environmentId, run.runId, {
      handoff: canStart ? handoffStable : undefined,
      canImplement: canDispatchImplementation,
      hasContinueTarget,
      openImplement: openImplementFromTitleMenuStable,
    });
  }, [
    canDispatchImplementation,
    canStart,
    environmentId,
    handoffStable,
    hasContinueTarget,
    openImplementFromTitleMenuStable,
    run,
  ]);
  const autopilotState =
    supportsDiscussionAutopilot && data ? resolveDiscussionAutopilotWithSeq(data.steps) : null;
  const autopilotRecord = autopilotState?.record ?? null;
  const autopilotSeq = autopilotState?.seq ?? null;
  const hasPendingDiscussionRequest = useHasPendingDiscussionMemberRequest(
    environmentId,
    data?.steps,
    supportsDiscussionAutopilot &&
      autopilotRecord?.status === "running" &&
      autopilotRecord.phase === "discussing",
  );
  const canMutateAutopilot =
    supportsDiscussionAutopilot &&
    !!run &&
    !!input &&
    input.mode === "chat" &&
    !ended &&
    run.status !== "paused" &&
    canOperateThread &&
    canUpdate;
  const shouldPreflightAutopilotResume = canMutateAutopilot && autopilotRecord?.status === "paused";
  const autopilotTargetThreadId =
    autopilotRecord?.activeThreadId ?? autopilotRecord?.implementer.continueThreadId;
  const autopilotTargetShell = useQuietThreadShell(
    shouldPreflightAutopilotResume && autopilotTargetThreadId !== undefined
      ? scopeThreadRef(environmentId, autopilotTargetThreadId)
      : null,
  );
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
    hasPendingDiscussionRequest,
    resumePreflight: autopilotResumePreflight,
  });
  const canStopActiveAutopilot =
    supportsDiscussionAutopilot &&
    !!run &&
    !!input &&
    input.mode === "chat" &&
    !ended &&
    canOperateThread &&
    canUpdate;
  const canPreConfigureAutopilot =
    supportsDiscussionAutopilot &&
    !run &&
    audience === null &&
    canStart &&
    canOperateThread &&
    canUpdate &&
    selections.length >= 2;
  const canConfigureAutopilot =
    canMutateAutopilot &&
    audience === null &&
    (autopilotDisplay?.canEditRule === true || entries.length > 0);
  const canStartNewAutopilot =
    canConfigureAutopilot &&
    (autopilotRecord === null ||
      !isDiscussionAutopilotActive(autopilotRecord) ||
      canStopActiveAutopilot);
  const autopilotOwnsStageReviewBanner = (
    stageReview: Pick<DiscussionStageReviewRecord, "reviewId" | "autopilotId"> | null | undefined,
  ) =>
    supportsDiscussionAutopilot &&
    audience === null &&
    isDiscussionAutopilotOwningStageReviewBanner(autopilotRecord, stageReview);
  const handlePauseAutopilot = async () => {
    if (!run || !canMutateAutopilot || mutatingAutopilot) return false;
    setMutatingAutopilot(true);
    const ok = await pauseDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      onUpdated: refresh,
    });
    setMutatingAutopilot(false);
    return ok;
  };
  const handleResumeAutopilot = async (resumeOptions?: {
    readonly confirmedReauthorization?: boolean | undefined;
  }) => {
    if (!run || !canMutateAutopilot || mutatingAutopilot) return false;
    setMutatingAutopilot(true);
    let expectedAutopilotId = autopilotRecord?.autopilotId;
    let expectedPausedSeq = autopilotSeq ?? undefined;
    let confirmedBinding =
      resumeOptions?.confirmedReauthorization === true &&
      autopilotResumePreflight?._tag === "reauthorize" &&
      autopilotResumePreflight.autopilotId === autopilotRecord?.autopilotId &&
      autopilotResumePreflight.pausedSeq === autopilotSeq
        ? autopilotResumePreflight.currentBinding
        : undefined;
    if (confirmedBinding === undefined) {
      const check = await preflightDiscussionAutopilotResume({
        environmentId,
        runId: run.runId,
      });
      if (check.ok) {
        if (check.preflight._tag === "unrecoverable") {
          appAtomRegistry.refresh(
            serverEnvironment.discussionAutopilotResumePreflight({
              environmentId,
              input: { runId: run.runId },
            }),
          );
          toastManager.add({
            type: "error",
            title: gt`Could not resume Autopilot`,
            description: formatDiscussionAutopilotResumeUnrecoverableReason(
              check.preflight.reasonCode,
              check.preflight.reason,
              m,
            ),
          });
          setMutatingAutopilot(false);
          return false;
        }
        if (check.preflight._tag === "reauthorize") {
          appAtomRegistry.refresh(
            serverEnvironment.discussionAutopilotResumePreflight({
              environmentId,
              input: { runId: run.runId },
            }),
          );
          // Never confirm updated bindings from an unconfirmed entry point (e.g., Command Palette);
          // open the confirmation dialog so the user reviews the exact Old -> New diff first.
          if (canConfigureAutopilot) {
            setAutopilotDialogMode("edit");
          }
          setMutatingAutopilot(false);
          return false;
        }
        expectedAutopilotId = check.preflight.autopilotId;
        expectedPausedSeq = check.preflight.pausedSeq;
        confirmedBinding = check.preflight.binding;
      }
    }
    const outcome = await resumeDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      expectedAutopilotId,
      expectedPausedSeq,
      ...(confirmedBinding === undefined ? {} : { confirmedBinding }),
      onUpdated: refresh,
    });
    setMutatingAutopilot(false);
    return outcome.ok;
  };
  const handleStopAutopilot = async () => {
    if (!run || !canStopActiveAutopilot || mutatingAutopilot) return false;
    setMutatingAutopilot(true);
    const ok = await stopDiscussionAutopilot({
      environmentId,
      runId: run.runId,
      onUpdated: refresh,
    });
    setMutatingAutopilot(false);
    return ok;
  };
  const openAutopilotConfigStable = useStableCallback(() => {
    if (autopilotDisplay?.canEditRule === true) {
      if (!canConfigureAutopilot) return;
      setAutopilotDialogMode("edit");
      return;
    }
    if (!canStartNewAutopilot) return;
    setAutopilotDialogMode("start");
  });
  const pauseAutopilotStable = useStableCallback(handlePauseAutopilot);
  const resumeAutopilotStable = useStableCallback(() => handleResumeAutopilot());
  const stopAutopilotStable = useStableCallback(handleStopAutopilot);
  const autopilotControllerCanPause = canMutateAutopilot && autopilotDisplay?.canPause === true;
  const autopilotControllerCanResume = canMutateAutopilot && autopilotDisplay?.canResume === true;
  const autopilotControllerCanStop = canStopActiveAutopilot && autopilotDisplay?.canStop === true;
  const autopilotControllerCanEditRule =
    canMutateAutopilot && autopilotDisplay?.canEditRule === true;
  const autopilotControllerIsActive = isDiscussionAutopilotActive(autopilotRecord);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the active discussion's autopilot actions for DiscussionTitle and CommandPalette
  useEffect(() => {
    if (!run || !supportsDiscussionAutopilot) return;
    return registerDiscussionAutopilotController(environmentId, run.runId, {
      canConfigure: canConfigureAutopilot,
      canEditRule: autopilotControllerCanEditRule,
      canPause: autopilotControllerCanPause,
      canResume: autopilotControllerCanResume,
      canStop: autopilotControllerCanStop,
      isActive: autopilotControllerIsActive,
      openConfig: openAutopilotConfigStable,
      pause: pauseAutopilotStable,
      resume: resumeAutopilotStable,
      stop: stopAutopilotStable,
    });
  }, [
    autopilotControllerCanEditRule,
    autopilotControllerCanPause,
    autopilotControllerCanResume,
    autopilotControllerCanStop,
    autopilotControllerIsActive,
    canConfigureAutopilot,
    environmentId,
    openAutopilotConfigStable,
    pauseAutopilotStable,
    resumeAutopilotStable,
    run,
    stopAutopilotStable,
    supportsDiscussionAutopilot,
  ]);
  const rememberImplementationSource = (threadId: ThreadId) => {
    if (!run) return;
    const matched = linkableImplementations.implementations.find(
      (item) => item.link.threadId === threadId,
    );
    rememberDiscussionImplementationSource({
      environmentId,
      projectId: project,
      threadId,
      runId: run.runId,
      title: publicDiscussionTitle,
      label: matched?.link.label ?? null,
    });
  };
  const handleOpenImplementationThread = (threadId: ThreadId) => {
    discussionSidebarSlot?.setPeekedDiscussionKey(null);
    rememberImplementationSource(threadId);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      search: run ? { discussionRoom: run.runId } : {},
    });
  };
  const handleOpenImplementationInAllThreads = (threadId: ThreadId) => {
    discussionSidebarSlot?.setPeekedDiscussionKey(null);
    rememberImplementationSource(threadId);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      search: {},
    });
  };
  const { deleteThread } = useThreadActions();
  const handleUnlinkImplementationThread = async (item: DiscussionLinkableImplementation) => {
    if (!run) return;
    await unlinkDiscussionImplementation({
      environmentId,
      runId: run.runId,
      threadId: item.link.threadId,
    });
  };
  const handleDeleteImplementationThread = async (item: DiscussionLinkableImplementation) => {
    if (!run) return;
    await deleteThread(scopeThreadRef(environmentId, item.link.threadId), {
      onThreadDeleted: async () => {
        await unlinkDiscussionImplementation({
          environmentId,
          runId: run.runId,
          threadId: item.link.threadId,
        });
      },
    });
  };
  const handleReviewImplementationThread = async (item: DiscussionLinkableImplementation) => {
    if (!run) return;
    const outcome = await stageDiscussionReviewAndOpen({
      environmentId,
      runId: run.runId,
      threadId: item.link.threadId,
      discussionEnded: ended,
      dirty: false,
      implementerLabel: item.link.label ?? null,
      branch: item.thread?.branch ?? null,
      onReopened: refresh,
    });
    if (!outcome.ok) return;
    if (audience !== null) {
      changeAudience(null, response === "share" ? "normal" : response);
    }
    if (outcome.prefilled) {
      promptRef.current = outcome.prompt;
      composerRef.current?.resetCursorState({
        prompt: outcome.prompt,
        cursor: outcome.prompt.length,
      });
    }
    requestAnimationFrame(() => composerRef.current?.focusAtEnd());
  };
  const deliver = async (post: {
    turn: number;
    id: string;
    message: DiscussionMessage;
    interrupt: boolean;
    sentDraft: typeof currentDraft;
  }) => {
    if (!run) return;
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn: post.turn,
        action: {
          _tag: "send",
          id: post.id,
          message: post.message,
          ...(post.interrupt ? { interrupt: true } : {}),
        },
      },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    else {
      attempt.current = null;
      if (ready) setSubmitted(post.turn);
      if (post.message.reviewTarget !== undefined) {
        clearStagedDiscussionReview(environmentId, run.runId);
      }
      jumpToEnd.current?.();
      clearSent(post.sentDraft);
      refresh();
    }
  };
  const sendQueuedNow = async () => {
    if (
      busy ||
      !run ||
      !queuedDiscussion ||
      queuedDiscussion.message.reviewTarget?.stageReviewId !== undefined ||
      !canUpdate ||
      ended ||
      run.status === "paused"
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn: queuedDiscussion.turn,
        action: {
          _tag: "send",
          id: randomUUID(),
          message: queuedDiscussion.message,
          interrupt: true,
        },
      },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    else {
      attempt.current = null;
      jumpToEnd.current?.();
      refresh();
    }
    setBusy(false);
  };
  const cancelQueued = async () => {
    if (busy || !run || !queuedDiscussion || !canUpdate || ended || run.status === "paused") return;
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn: queuedDiscussion.turn,
        action: {
          _tag: "dequeue",
          stageReviewId: queuedDiscussion.message.reviewTarget?.stageReviewId ?? null,
        },
      },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    else {
      attempt.current = null;
      if (queuedDiscussion.message.reviewTarget?.stageReviewId !== undefined) {
        refresh();
        setBusy(false);
        return;
      }
      const queuedScope = discussionScope(queuedDiscussion.message, members.length);
      const queuedTarget =
        queuedScope === scope
          ? target
          : scopeThreadRef(
              environmentId,
              ThreadId.make(discussionDraftKey(run.runId, queuedScope)),
            );
      const store = useComposerDraftStore.getState();
      const targetPrompt = store.getComposerDraft(queuedTarget)?.prompt ?? "";
      const restored = discussionQueuedCancelDraftRestore({
        queued: queuedDiscussion.message,
        memberCount: members.length,
        targetPrompt,
        targetSharesCount: sharesByScope.get(queuedScope)?.length ?? 0,
      });
      if (restored.prompt !== null) {
        store.setPrompt(queuedTarget, restored.prompt);
        if (queuedScope === scope) {
          promptRef.current = restored.prompt;
          composerRef.current?.resetCursorState({
            prompt: restored.prompt,
            cursor: restored.prompt.length,
          });
          composerRef.current?.focusAtEnd();
        }
      }
      if (restored.shares.length > 0) {
        setSharesForScope(queuedScope, restored.shares);
        if (queuedScope === scope && restored.shareOnly) {
          setResponse("share");
        }
      }
      refresh();
    }
    setBusy(false);
  };
  const send = async (sendOptions?: { readonly interrupt?: boolean }) => {
    const liveDraft = useComposerDraftStore.getState().getComposerDraft(target) ?? currentDraft;
    const liveQuestion = liveDraft.prompt;
    const liveTotalAttachmentCount =
      liveDraft.images.length + liveDraft.files.length + liveDraft.persistedAttachments.length;
    if (handoff && !liveTotalAttachmentCount && !hasDiscussionHandoffText(liveQuestion)) return;
    const targetKey = composerTargetKey(target);
    if (notifyIfDraftWorkPending(targetKey, m)) return;
    const liveHasNonPromptContent =
      liveDraft.images.length > 0 ||
      liveDraft.files.length > 0 ||
      liveDraft.terminalContexts.length > 0 ||
      liveDraft.previewAnnotations.length > 0 ||
      liveDraft.reviewComments.length > 0 ||
      liveDraft.threadContexts.length > 0 ||
      liveDraft.discussionContexts.length > 0 ||
      liveDraft.environmentContexts.length > 0 ||
      liveDraft.replyTo !== null ||
      shares.length > 0;
    const liveUsageLimitsCommand =
      onUsageLimitsCommand && !liveHasNonPromptContent ? onUsageLimitsCommand : undefined;
    const liveSideChatCommandAvailable = canStartSideChat && !liveHasNonPromptContent;
    if (liveUsageLimitsCommand && isUsageLimitsCommand(liveQuestion)) {
      liveUsageLimitsCommand();
      clearSent(liveDraft);
      return;
    }
    const sideCommand = liveSideChatCommandAvailable ? parseSideChatCommand(liveQuestion) : null;
    if (sideCommand !== null) {
      setPendingSideChatPrompt(sideCommand.prompt);
      setSideChatPickerOpen(true);
      clearSent(liveDraft);
      return;
    }
    if (
      privateCompactTarget !== null &&
      privateCompactEnabled &&
      !liveHasNonPromptContent &&
      /^\s*\/compact\s*$/i.test(liveQuestion)
    ) {
      clearSent(liveDraft);
      void compactMember(privateCompactTarget);
      return;
    }
    const liveMentioned = discussionMentions(liveQuestion, members);
    const liveSpeakers = [...new Set([...effectiveAddressed, ...(liveMentioned ?? [])])];
    const liveRecipients =
      effectiveResponse === "share" || !liveSpeakers.length ? eligible : liveSpeakers;
    const liveThreadRefs = referencedThreadContexts(liveDraft);
    const liveDiscussionRefs = referencedDiscussionContexts(liveDraft);
    const liveDistinctRefCount = new Set<string>([
      ...liveThreadRefs.map((record) => `thread:${record.environmentId}/${record.threadId}`),
      ...liveDiscussionRefs.map((record) => `discussion:${record.environmentId}/${record.runId}`),
    ]).size;
    const liveHasUnsupportedRef =
      liveDraft.environmentContexts.length > 0 ||
      liveThreadRefs.some((record) => {
        if (record.environmentId !== environmentId) return true;
        const shell = readThreadShell({
          environmentId: record.environmentId,
          threadId: record.threadId,
        });
        return (
          shell !== null && (shell.deletedAt !== null || shell.workflowRun?.discussion === true)
        );
      }) ||
      liveDiscussionRefs.some(
        (record) =>
          record.environmentId !== environmentId || (run != null && record.runId === run.runId),
      );
    const liveUnavailable = selections.some(
      ({ instanceId, model }, i) =>
        (!input || liveRecipients.includes(i) || (automatic && activeEligible.includes(i))) &&
        !options.get(instanceId)?.some((item) => item.slug === model && !item.isUnavailable),
    );
    const liveBlocked =
      liveRecipients.some((i) => !activeEligible.includes(i)) ||
      hasUnresolvedShares ||
      liveHasUnsupportedRef ||
      liveDistinctRefCount > 5 ||
      (liveDistinctRefCount > 0 &&
        liveTotalAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) ||
      discussionUnsupportedSlashCommand({
        question: liveQuestion,
        allowUsageLimits: liveUsageLimitsCommand !== undefined,
        allowSideChat: liveSideChatCommandAvailable,
        allowCompact: privateCompactEnabled && !liveHasNonPromptContent,
      }) ||
      !(run ? canUpdate : canStart) ||
      available === false ||
      (!input && !baseRef) ||
      !entries.length ||
      liveUnavailable ||
      Boolean(runtimeModeCeilingDenial) ||
      liveMentioned === null ||
      (selections.length >= 2 &&
        ((mode === "single" && liveRecipients.length !== 1) ||
          (mode === "independent" && liveRecipients.length < 2) ||
          !liveRecipients.length));
    if (
      busy ||
      removedInAudience.length > 0 ||
      !(ready || canStop) ||
      liveBlocked ||
      hasUnresolvedShares ||
      !available ||
      selections.length < 2 ||
      (ready && submitted === turn)
    )
      return;
    const actionMode = discussionSendActionMode({
      canStop,
      hasQueued: queuedDiscussion !== undefined,
      interruptRequested: sendOptions?.interrupt === true,
    });
    if (actionMode === "blocked-by-queue") {
      setError(
        gt`A message is already queued. Send or cancel it above, or stop the current round to replace it.`,
      );
      return;
    }
    const interrupt = actionMode === "interrupt";
    const composer = composerRef.current;
    const content = composer?.getSendContext();
    if (
      !content ||
      !composer ||
      composer.hasPendingAttachments() ||
      content.prompt !== liveQuestion
    )
      return;
    const { sendableTerminalContexts } = deriveComposerSendState({
      prompt: liveQuestion,
      imageCount: content.images.length + content.files.length,
      terminalContexts: content.terminalContexts,
      elementContextCount: content.previewAnnotations.length + content.reviewComments.length,
    });
    if (sendableTerminalContexts.length !== content.terminalContexts.length) {
      setError(gt`Reattach the expired terminal selection.`);
      return;
    }
    const snapshot = snapshotComposerSend({ ...content, sendableTerminalContexts, replyTo: null });
    const questionWithReply = formatDiscussionQuotedSourcesQuestion(
      formatDiscussionReplyToQuestion(liveQuestion.trim() ? liveQuestion : "", liveDraft.replyTo),
      replyQuotes,
    );
    const text = questionWithReply.trim()
      ? questionWithReply
      : snapshot.attachments.length
        ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
        : shares.length
          ? gt`Shared messages`
          : "";
    if (!text || !composer.validateProviderInput(text)) return;
    for (const resolved of resolveMultipleModelTargets(
      {
        selections: selections.filter((_, index) => liveRecipients.includes(index)),
        providerInstanceEntries: entries,
        messageText: text,
      },
      m,
    )) {
      if ("error" in resolved) {
        setError(resolved.error);
        return;
      }
    }
    await runWithBusyFlag(setBusy, async () => {
      setError(null);
      for (const image of snapshot.attachments) {
        const upload =
          readAttachmentUpload(image.id)?.status === "failed"
            ? retryAttachmentUpload
            : startAttachmentUpload;
        upload({ environmentId, image, draftTarget: target });
      }
      const uploaded = await awaitAttachmentUploads(snapshot.attachments.map((file) => file.id))
        .then(() =>
          prepareTurnAttachments({
            environmentId,
            attachments: snapshot.attachments,
            usesAttachmentUploads: true,
            draftTarget: target,
          }),
        )
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : gt`Upload failed`);
          return null;
        });
      if (!uploaded) return;
      const attachments = uploaded.filter(
        (attachment): attachment is ChatAttachment => !("dataUrl" in attachment),
      );
      if (
        attachments.length !== uploaded.length ||
        composerDraftContentChanged(
          liveDraft,
          useComposerDraftStore.getState().getComposerDraft(target) ?? liveDraft,
        ) ||
        hasPendingKeys(targetKey)
      ) {
        setError(gt`Draft changed while preparing this message. Review it and send again.`);
        return;
      }
      const ids = boundAttachmentIds(attachments, snapshot.attachments);
      const context = buildMessageContext({
        ...snapshot,
        threadContexts: referencedThreadContexts({
          prompt: text,
          threadContexts: snapshot.threadContexts,
        }),
        discussionContexts: referencedDiscussionContexts({
          prompt: text,
          discussionContexts: snapshot.discussionContexts,
        }),
        environmentContexts: [],
        attachments: snapshot.attachments.map((attachment, index) => ({
          attachment,
          attachmentId: ids[index]!,
        })),
      });
      const stagedReviewTarget =
        audience === null && effectiveResponse !== "share"
          ? (activeStagedReviewState?.reviewTarget ?? null)
          : null;
      const routing = {
        visibility: mode,
        recipients: liveRecipients,
        automatic,
        runtimeMode: compatibleRuntimeMode,
        quotes: [],
        ...(audience ? { audience } : {}),
        ...(shares.length ? { shares: [...shares] } : {}),
        ...(effectiveResponse === "share" ? { shareOnly: true } : {}),
        ...(t3Tools && effectiveResponse !== "share" ? { t3Tools: true } : {}),
        ...(automatic ? { followUps: clampDiscussionFollowUps(followUps) } : {}),
        ...(automatic && autoSummarize ? { autoSummarize: true as const } : {}),
        ...(mode === "independent" && effectiveIncludeHistory ? { includeHistory: true } : {}),
        ...(context || attachments.length
          ? { materials: { attachments, ...(context ? { context } : {}) } }
          : {}),
        ...(stagedReviewTarget ? { reviewTarget: stagedReviewTarget } : {}),
      } as const;
      const models = selections.map(({ model, options }) => ({
        model,
        ...(options ? { options } : {}),
      }));
      const message: DiscussionMessage = { ...routing, question: text, models };
      const initial = run
        ? null
        : discussionInput(
            project,
            baseRef,
            text,
            "chat",
            selections,
            names,
            compatibleRuntimeMode,
            draftSummaryModel,
          );
      if (!run && !initial) return;
      const payload = JSON.stringify([
        turn,
        interrupt,
        message,
        initial,
        audience === null ? handoffBase?.handoff : null,
      ]);
      const id = attempt.current?.payload === payload ? attempt.current.id : randomUUID();
      attempt.current = { payload, id };
      setError(null);
      if (!run && initial) {
        const armedAutopilot = audience === null ? draftAutopilotConfig : null;
        const result = await start({
          environmentId,
          input: {
            idempotencyKey: id,
            discussion: {
              ...initial,
              chat: routing,
              ...(handoffBase && audience === null ? { handoff: handoffBase.handoff } : {}),
            },
          },
        });
        if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
        else {
          attempt.current = null;
          clearSent(liveDraft);
          if (!draftAiFollowUpInherit) {
            void update({
              environmentId,
              input: {
                runId: result.value.runId,
                turn: 0,
                action: { _tag: "setAiFollowUpConfig", enabled: false },
              },
            });
          }
          if (armedAutopilot !== null) {
            setDraftAutopilotConfig(null);
            const rawImpl = armedAutopilot.implementer;
            const memberValid = rawImpl.member !== undefined && rawImpl.member < selections.length;
            const { member: _omittedMember, modelSelection: _omittedModel, ...restImpl } = rawImpl;
            const resolvedModelSelection = memberValid
              ? (selections[rawImpl.member!] ?? rawImpl.modelSelection)
              : rawImpl.modelSelection;
            const resolvedImplementer = {
              ...restImpl,
              ...(memberValid ? { member: rawImpl.member! } : {}),
              ...(resolvedModelSelection !== undefined
                ? { modelSelection: resolvedModelSelection }
                : {}),
            };
            const autopilotOutcome = await startDiscussionAutopilot({
              environmentId,
              runId: result.value.runId,
              idempotencyKey: randomUUID(),
              implementer: resolvedImplementer,
              pauseAfterStagePass: armedAutopilot.pauseAfterStagePass,
              pauseRule: armedAutopilot.pauseRule,
            });
            if (!autopilotOutcome.ok && !autopilotOutcome.cancelled && autopilotOutcome.error) {
              toastManager.add({
                type: "error",
                title: gt`Discussion started, but Autopilot could not start`,
                description: autopilotOutcome.error,
              });
            }
          }
          onRunChange(result.value.runId);
        }
      } else if (run) {
        await deliver({ turn, id, message, interrupt, sentDraft: liveDraft });
      }
    });
  };
  const stop = async () => {
    if (!canStop || !run) return false;
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { runId: run.runId, turn: turn - 1, action: { _tag: "stop" } },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    refresh();
    setBusy(false);
    return result._tag === "Success";
  };
  const canContinue =
    !!run &&
    !ended &&
    run.status !== "paused" &&
    ready &&
    !busy &&
    !mutatingMembers &&
    removedInAudience.length === 0 &&
    activeEligible.length >= 2 &&
    canUpdate &&
    available !== false &&
    !queuedDiscussion &&
    selections.length >= 2 &&
    !unavailable &&
    !runtimeModeCeilingDenial &&
    submitted !== turn;
  const summarizeTurn = async (targetTurn: number, memberIndex?: number) => {
    if (
      !run ||
      ended ||
      run.status === "paused" ||
      !canUpdate ||
      summarizingTurns.has(targetTurn)
    ) {
      return;
    }
    setSummarizingTurns((previous) => new Set(previous).add(targetTurn));
    setError(null);
    const result = await update({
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
      if (!previous.has(targetTurn)) return previous;
      const next = new Set(previous);
      next.delete(targetTurn);
      return next;
    });
    if (result._tag === "Failure") {
      const failureMessage = formatEnvironmentQueryError(result.cause, m);
      setError(failureMessage);
      toastManager.add({ type: "error", title: failureMessage });
      return;
    }
    refresh();
  };
  const continueOpenFloor = async (turnItem: DiscussionTimeline[number]) => {
    if (!canContinue || !run) return;
    const continueEligible = activeEligible;
    if (continueEligible.length < 2) return;
    const continueFollowUps = resolveContinueDiscussionFollowUps({
      responseMode: effectiveResponse,
      composerFollowUps: followUps,
      turnFollowUps: turnItem.message.followUps,
    });
    const continueMessage: DiscussionMessage = {
      visibility: audience === null ? "public" : "group",
      ...(audience ? { audience } : {}),
      recipients: continueEligible,
      automatic: true,
      followUps: continueFollowUps,
      ...(autoSummarize ? { autoSummarize: true } : {}),
      ...(t3Tools ? { t3Tools: true } : {}),
      runtimeMode: compatibleRuntimeMode,
      quotes: [],
      question: gt`Please continue the discussion and address any remaining open points.`,
      models: selections.map(({ model, options }) => ({
        model,
        ...(options ? { options } : {}),
      })),
    };
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "send",
          id: randomUUID(),
          message: continueMessage,
        },
      },
    });
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
    } else {
      attempt.current = null;
      setSubmitted(turn);
      jumpToEnd.current?.();
      refresh();
    }
    setBusy(false);
  };
  const runLifecycleAction = async (
    action:
      | { readonly _tag: "archive" }
      | { readonly _tag: "unarchive" }
      | { readonly _tag: "reopen" },
    errorTitle: string,
  ) => {
    if (!run || !canUpdate || mutatingLifecycle) return;
    setMutatingLifecycle(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { runId: run.runId, turn: 0, action },
    });
    setMutatingLifecycle(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failureMessage = formatEnvironmentQueryError(result.cause, m);
        setError(failureMessage);
        toastManager.add({
          type: "error",
          title: errorTitle,
          description: failureMessage,
        });
      }
      return;
    }
    refresh();
  };
  const archiveDiscussion = () => {
    if (!run || ended || archived) return;
    void runLifecycleAction({ _tag: "archive" }, gt`Could not archive discussion`);
  };
  const unarchiveDiscussion = () => {
    if (!run || ended || !archived) return;
    void runLifecycleAction({ _tag: "unarchive" }, gt`Could not unarchive discussion`);
  };
  const reopenDiscussion = () => {
    if (!run || !ended) return;
    void runLifecycleAction({ _tag: "reopen" }, gt`Could not reopen discussion`);
  };
  const resumeDiscussion = async () => {
    if (!run || ended || run.status !== "paused" || run.retired || !canResume || mutatingLifecycle)
      return;
    setMutatingLifecycle(true);
    const result = await resumeWorkflow({
      environmentId,
      input: { runId: run.runId },
    });
    setMutatingLifecycle(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not resume the run`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        });
      }
      return;
    }
    refresh();
  };
  const currentDiscussionKey = formatDiscussionSidebarKey(
    environmentId,
    discussionSearchParamValue(run?.runId ?? runId),
  );
  useImperativeHandle(controls, () => ({
    find: () => {
      if (!run) return;
      onFindOpenChange(true);
      setFindFocusRequestId((count) => count + 1);
      if (findQuery.trim().length > 0) setFindNavigationId((count) => count + 1);
    },
    closeFind: () => {
      onFindOpenChange(false);
    },
    editor: () => composerRef.current,
    addPreview: (annotation, image) => {
      const store = useComposerDraftStore.getState();
      if (image && !store.addImage(target, image)) {
        setError(gt`Could not attach the screenshot.`);
        return;
      }
      store.addPreviewAnnotation(target, annotation);
      composerRef.current?.focusAtEnd();
    },
    toggleModelPicker: () => setPicker((open) => (open ? null : "members")),
    stop: () => {
      if (!canStop || picker) return false;
      void stop();
      return true;
    },
  }));
  const traits =
    entry && selected
      ? {
          provider: entry.driverKind,
          instanceId: entry.instanceId,
          models: entry.snapshot.models,
          model: selected.model,
          modelOptions: selected.options,
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (nextOptions: ModelSelection["options"]) =>
            handleMemberModelOptionsChange(targetIndex, nextOptions),
        }
      : null;

  const effort = oneModel
    ? describeComposerEffort(traits, settings.effortDisplay, "xs", m)
    : { suffix: null, detail: null };
  const providerSetupInstanceId = !currentId
    ? providers.find((item) => hasProviderSetup(item.snapshot))?.instanceId
    : undefined;

  const suppressMentionAlert =
    invalidMentionError !== null &&
    blocked === invalidMentionError &&
    isTypingLeadingDiscussionMention(question, members, activeEligible);
  const problem =
    (suppressMentionAlert || (handoffBase?.pending && !baseRef) ? null : blocked) ?? error;
  const controlsBar = (
    <RuntimeModeLimitsTargetContext value={runtimeModeLimitsFor}>
      {members.length > 0 && (input || members.length > 1) ? (
        <DiscussionAudience
          members={members.map(({ name, instanceId }, i) => {
            const account = resolveDiscussionAccountDisplay({
              instanceId,
              providers,
              protocolName: name,
              peerInstanceIds: members.map((item) => item.instanceId),
            });
            return {
              name,
              accountTag: account.tag,
              accountFullLabel: account.fullLabel,
              showIconBadge: account.showIconBadge,
              iconBadgeText: account.iconBadgeText,
              provider: providers.find((item) => item.instanceId === instanceId),
              selection: selections[i]!,
              modelLabel:
                options.get(instanceId)?.find((option) => option.slug === selections[i]?.model)
                  ?.name ?? selections[i]!.model,
            };
          })}
          recipients={recipients}
          disabled={busy}
          mentioned={!!mentioned?.length || effectiveResponse === "share"}
          allowed={activeEligible}
          onRemove={input || audience ? undefined : (index) => void handleRemoveMember(index)}
          onAddress={address}
          onModel={(index) => {
            setActive(index);
            setPicker("model");
          }}
        />
      ) : (
        <Button
          size="xs"
          variant="ghost-muted"
          className={cn("min-w-0 shrink", currentId && "@max-[480px]/composer-surface:hidden")}
          disabled={!entries.length || busy}
          onClick={() => setPicker("members")}
        >
          <span className="truncate">
            <T>Choose at least two models</T>
          </span>
        </Button>
      )}
      <div className="min-w-0 flex-1" />
      <div className="min-w-0 shrink-0 @max-[560px]/composer-surface:[&_[data-composer-control-label]]:sr-only">
        <ComposerFooterModeControls
          runtimeMode={compatibleRuntimeMode}
          runtimeModeOptions={compatibleRuntimeModeOptions}
          size="xs"
          accessDisplay="label"
          emphasized={compatibleRuntimeMode !== "approval-required"}
          onRuntimeModeChange={setRuntimeMode}
        />
      </div>
      {currentId ? (
        <ProviderModelPicker
          isComposerOwned
          environmentId={environmentId}
          workspaceCwd={gitCwd}
          activeInstanceId={currentId}
          model={selected?.model ?? ""}
          size="xs"
          triggerClassName={cn(
            "group/model-trigger data-popup-open:bg-accent data-popup-open:text-foreground @max-[480px]/composer-surface:[&_[data-chat-provider-model-picker-label]+span]:hidden @max-[480px]/composer-surface:[&_[data-composer-secondary-trait]]:hidden @max-[480px]/composer-surface:[&_[data-composer-control-label]]:hidden",
            (input && mode !== "single") || (!input && draftSelections.length === 0)
              ? "shrink-0"
              : "min-w-24 shrink-[3]",
          )}
          triggerSuffix={effort.suffix}
          triggerDetail={effort.detail}
          instanceEntries={
            oneModel
              ? visibleProviders.filter((item) => item.instanceId === currentId)
              : input || audience
                ? visibleProviders.filter((item) =>
                    activeEligible.some((index) => members[index]?.instanceId === item.instanceId),
                  )
                : visibleProviders
          }
          modelOptionsByInstance={pickerOptions}
          lockedProvider={null}
          {...(!oneModel && (activeEligible.length > 1 || (!input && draftSelections.length === 0))
            ? {
                selectedModels: selections.filter((_, index) => activeEligible.includes(index)),
              }
            : {})}
          {...(!editingMember ? { onToggleModel: toggle, toggleOnSelect: true } : {})}
          {...(input && mode !== "single"
            ? {
                triggerLabel: gt`${plural(
                  { count: activeEligible.length },
                  {
                    one: part`${{ count: activeEligible.length }} model`,
                    other: part`${{ count: activeEligible.length }} models`,
                  },
                )}`,
              }
            : !input && draftSelections.length === 0
              ? { triggerLabel: gt`Choose models` }
              : {})}
          open={picker !== null}
          onOpenChange={(open) => setPicker(open ? "members" : null)}
          disabled={busy}
          onInstanceModelChange={choose}
          {...(!oneModel
            ? {
                onViewedInstanceChange: (instanceId: ProviderInstanceId | "favorites") => {
                  if (instanceId === "favorites") return;
                  if (selections[resolvedActive]?.instanceId === instanceId) return;
                  const nextMember = activeEligible.find(
                    (index) => members[index]?.instanceId === instanceId,
                  );
                  if (nextMember !== undefined) setActive(nextMember);
                },
              }
            : {})}
          onOpenProviderSetup={onOpenProviderSetup}
          {...(onAddProvider ? { onAddProvider } : {})}
          popupAlign="end"
          effortColumn={<ComposerEffortColumn traits={traits} />}
          footer={<ComposerModelTraitsFooter traits={traits} />}
        />
      ) : (
        <ComposerControl
          type="button"
          size="xs"
          disabled={!providerSetupInstanceId}
          onClick={() => {
            if (providerSetupInstanceId) {
              onOpenProviderSetup(providerSetupInstanceId);
            }
          }}
          data-chat-provider-unavailable="true"
          className="shrink-0"
        >
          <CircleAlertIcon className="size-4" />
          {providerSetupInstanceId ? gt`Open provider settings` : gt`No provider available`}
        </ComposerControl>
      )}
    </RuntimeModeLimitsTargetContext>
  );
  const chooseShare = (ids: string[], to: Audience, next: ResponseMode) => {
    const normalizedTo = to === null ? null : [...to].sort((a, b) => a - b);
    const nextScope = normalizedTo === null ? "public" : normalizedTo.join(",");
    changeAudience(normalizedTo, next);
    setSharesForScope(nextScope, ids);
    setSharing(null);
  };
  const [mutatingStageReviewId, setMutatingStageReviewId] = useState<string | null>(null);
  const queuedStageReviewId = queuedDiscussion?.message.reviewTarget?.stageReviewId ?? null;
  const queuedBannerItems: readonly ComposerBannerStackItem[] =
    run && queuedDiscussion && !ended && run.status !== "paused"
      ? [
          {
            id: `discussion-queued:${run.runId}:${queuedDiscussion.turn}`,
            variant: "info",
            icon: <Clock3Icon />,
            title:
              queuedStageReviewId !== null
                ? gt`Queued stage review · ${{
                    stage: formatDiscussionStageReviewStage(
                      queuedDiscussion.message.reviewTarget?.stage,
                      m,
                    ),
                  }}`
                : formatDiscussionQueuedScope(queuedDiscussion.message, members, m),
            description:
              queuedStageReviewId !== null
                ? gt`Waiting for the current discussion round to finish before starting automatic stage review.`
                : discussionQueuedSummary(queuedDiscussion.message, m),
            actions: (
              <>
                {queuedStageReviewId === null ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy || !canUpdate}
                    onClick={() => void sendQueuedNow()}
                  >
                    <ArrowUpIcon />
                    <T>Send now</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy || !canUpdate || mutatingStageReviewId !== null}
                  aria-label={
                    queuedStageReviewId !== null
                      ? gt`Cancel queued stage review`
                      : gt`Cancel queued message`
                  }
                  onClick={() => {
                    if (queuedStageReviewId !== null) {
                      void cancelDiscussionStageReview({
                        environmentId,
                        runId: run.runId,
                        reviewId: queuedStageReviewId,
                        onUpdated: refresh,
                      });
                    } else {
                      void cancelQueued();
                    }
                  }}
                >
                  <T>Cancel</T>
                </Button>
              </>
            ),
          },
        ]
      : [];
  const archivedBannerItems: readonly ComposerBannerStackItem[] =
    run && archived && run.status !== "paused"
      ? [
          {
            id: `discussion-archived:${run.runId}`,
            variant: "default",
            icon: <ArchiveIcon />,
            title: canUpdate ? gt`This discussion is archived` : gt`This discussion is archived.`,
            ...(canUpdate
              ? {
                  description: gt`Send a message to unarchive and continue, or unarchive now.`,
                  actions: (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={mutatingLifecycle}
                      onClick={unarchiveDiscussion}
                    >
                      <ArchiveRestoreIcon />
                      <T context="verb, unarchives a discussion">Unarchive</T>
                    </Button>
                  ),
                }
              : {}),
          },
        ]
      : [];
  const singleReplyQuote = replyQuotes.length === 1 ? replyQuotes[0]! : null;
  const replyQuoteBannerItems: readonly ComposerBannerStackItem[] =
    run && replyQuotes.length > 0 && !ended && run.status !== "paused"
      ? singleReplyQuote !== null
        ? [
            {
              id: `discussion-reply-quote:${singleReplyQuote.id}`,
              variant: "default",
              icon: <ReplyIcon />,
              title: singleReplyQuote.author
                ? gt({
                    context: "banner title; the quoted discussion author follows",
                  })`Quoting ${{ author: singleReplyQuote.author }}`
                : gt({ context: "banner title; the message being quoted follows" })`Quoting`,
              description: <span dir="auto">{discussionQuotePreview(singleReplyQuote)}</span>,
              dismissLabel: gt`Cancel quote`,
              onDismiss: () => removeReplyQuoteForScope(scope, singleReplyQuote.id),
            },
          ]
        : [
            {
              id: `discussion-reply-quotes:${scope}`,
              variant: "default",
              icon: <ReplyIcon />,
              title: gt`${plural(
                { count: replyQuotes.length },
                {
                  one: part`Quoting ${{ count: replyQuotes.length }} excerpt`,
                  other: part`Quoting ${{ count: replyQuotes.length }} excerpts`,
                },
              )}`,
              actions: (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => clearReplyQuotesForScope(scope)}
                >
                  <T context="verb, clears all quoted discussion excerpts">Clear all</T>
                </Button>
              ),
              children: (
                <div className="max-h-32 space-y-1 overflow-y-auto pt-0.5">
                  {replyQuotes.map((quote) => (
                    <div
                      key={quote.id}
                      className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted/45 px-2 py-1 text-xs"
                    >
                      {quote.author ? (
                        <span className="max-w-28 shrink-0 truncate font-medium text-foreground/90">
                          {quote.author}
                        </span>
                      ) : null}
                      <span dir="auto" className="min-w-0 flex-1 truncate text-muted-foreground">
                        {discussionQuotePreview(quote)}
                      </span>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Remove quote`}
                        onClick={() => removeReplyQuoteForScope(scope, quote.id)}
                      >
                        <XIcon aria-hidden />
                      </Button>
                    </div>
                  ))}
                </div>
              ),
            },
          ]
      : [];
  const reviewBannerItems: readonly ComposerBannerStackItem[] =
    run && activeStagedReviewState && stagedReview
      ? [
          {
            id: `discussion-review-stage:${run.runId}:${activeStagedReviewState.threadId}`,
            variant: "info",
            icon: <GitBranchIcon />,
            title: (() => {
              const label =
                stagedReview.implementerLabel ?? stagedLink?.label ?? activeStagedReviewState.title;
              const location = activeStagedReviewState.isDirtyRootWorkspace
                ? gt`Current workspace (uncommitted)`
                : activeStagedReviewState.isRootWorkspace
                  ? gt`Current workspace`
                  : (activeStagedReviewState.branch ?? gt`Worktree`);
              return gt`Review: ${{ label }} · ${{ location }}`;
            })(),
            ...(activeStagedReviewState.isRunning
              ? { description: gt`Implementation thread is still running` }
              : {}),
            dismissLabel: gt`Remove review target`,
            onDismiss: () => clearStagedDiscussionReview(environmentId, run.runId),
          },
        ]
      : [];
  const stageReviewIndex = data ? indexDiscussionStageReviews(data.steps) : null;
  const activeStageReview = stageReviewIndex?.active ?? null;
  const latestRecoverableStageReview = stageReviewIndex?.latestRecoverable ?? null;
  const recoverableStageReviewThread = latestRecoverableStageReview
    ? (implementationThreadsById.get(latestRecoverableStageReview.threadId) ?? null)
    : null;
  const recoverableStageReviewWorking = recoverableStageReviewThread
    ? threadRuntimeIsActive(recoverableStageReviewThread.runtime)
    : false;
  const failedStageReviewRerunPlan =
    !activeStageReview && latestRecoverableStageReview && run && data
      ? resolveDiscussionStageReviewRerunPlan({
          record: latestRecoverableStageReview,
          steps: data.steps,
          isWorking: recoverableStageReviewWorking,
          latestRunId: recoverableStageReviewThread?.latestRun?.runId,
          discussionEnded: ended,
          discussionPaused: run.status === "paused",
          discussionArchived: archived,
          hasBlockingStageReview: false,
          supportsStageReviewRerun: supportsDiscussionStageReviewRerun,
          resolve: m,
        })
      : null;
  const failedStageReviewRearmPlan =
    !activeStageReview && !failedStageReviewRerunPlan && latestRecoverableStageReview && run && data
      ? resolveDiscussionStageReviewRearmPlan({
          record: latestRecoverableStageReview,
          steps: data.steps,
          isWorking: recoverableStageReviewWorking,
          latestRunId: recoverableStageReviewThread?.latestRun?.runId,
          discussionEnded: ended,
          discussionPaused: run.status === "paused",
          discussionArchived: archived,
          hasBlockingStageReview: false,
          supportsStageReview: supportsDiscussionStageReview,
          supportsAutoRevise: supportsDiscussionStageAutoRevise,
          resolve: m,
        })
      : null;
  const activeStageReviewProgress =
    activeStageReview?.status === "reviewing" &&
    activeStageReview.reviewTurn !== undefined &&
    data !== null &&
    data !== undefined
      ? resolveStageReviewReplyProgress(
          data.steps,
          activeStageReview.reviewTurn,
          activeMemberIndices.length,
          activeStageReview.reviewId,
        )
      : null;
  const handleRerunStageReview = async (plan: DiscussionStageReviewRerunPlan) => {
    if (!run || mutatingStageReviewId !== null) return;
    setMutatingStageReviewId(plan.record.reviewId);
    await rerunDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: plan.record.reviewId,
      onUpdated: refresh,
    });
    setMutatingStageReviewId(null);
  };
  const handleRearmStageReview = async (plan: DiscussionStageReviewRearmPlan) => {
    if (!run || mutatingStageReviewId !== null) return;
    const targetTurn =
      fallbackImplementTarget?.turn ??
      linkableImplementations.implementations.find(
        (item) => item.link.threadId === plan.record.threadId,
      )?.link.turn ??
      0;
    setMutatingStageReviewId(plan.record.reviewId);
    await rearmDiscussionStageReview({
      environmentId,
      runId: run.runId,
      threadId: plan.record.threadId,
      turn: targetTurn,
      plan,
      onUpdated: refresh,
    });
    setMutatingStageReviewId(null);
  };
  const handleCancelStageReview = async (review: DiscussionStageReviewRecord) => {
    if (!run || mutatingStageReviewId !== null) return;
    setMutatingStageReviewId(review.reviewId);
    await cancelDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: review.reviewId,
      onUpdated: refresh,
    });
    setMutatingStageReviewId(null);
  };
  const handleAcceptStageReview = async (review: DiscussionStageReviewRecord) => {
    if (!run || mutatingStageReviewId !== null) return;
    setMutatingStageReviewId(review.reviewId);
    await resolveDiscussionStageReview({
      environmentId,
      runId: run.runId,
      reviewId: review.reviewId,
      resolution: "accepted",
      onUpdated: refresh,
    });
    setMutatingStageReviewId(null);
  };
  const handleEditStageRevisions = (
    review: DiscussionStageReviewRecord,
    summaryMarkdown?: string | null,
  ) => {
    const targetTurn = review.reviewTurn ?? timeline.at(-1)?.turn ?? 0;
    setImplementDialogRequest({
      turn: targetTurn,
      summaryMarkdown: summaryMarkdown ?? null,
      initialContinueThreadId: review.threadId,
      resolveStageReviewId: review.reviewId,
    });
  };
  const activeStageReviewDisplay =
    activeStageReview &&
    (activeStageReview.status === "armed" || activeStageReview.status === "reviewing")
      ? deriveDiscussionStageReviewDisplay({
          record: activeStageReview,
          progress: activeStageReviewProgress,
          resolve: m,
        })
      : null;
  const stageReviewBannerItems: readonly ComposerBannerStackItem[] =
    run &&
    activeStageReview &&
    activeStageReviewDisplay &&
    !autopilotOwnsStageReviewBanner(activeStageReview) &&
    !ended &&
    run.status !== "paused"
      ? [
          {
            id: `discussion-stage-review:${run.runId}:${activeStageReview.reviewId}:${activeStageReview.status}:${activeStageReview.verdict?.decision ?? ""}`,
            variant: "info",
            icon: <GitBranchIcon />,
            title: activeStageReviewDisplay.title,
            description: activeStageReviewDisplay.description,
            actions: (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => handleOpenImplementationThread(activeStageReview.threadId)}
                >
                  <T>Open thread</T>
                </Button>
                {canUpdate ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={mutatingStageReviewId === activeStageReview.reviewId}
                    onClick={() => void handleCancelStageReview(activeStageReview)}
                  >
                    {activeStageReviewDisplay.stopActionLabel}
                  </Button>
                ) : null}
              </>
            ),
          },
        ]
      : run &&
          failedStageReviewRerunPlan &&
          !autopilotOwnsStageReviewBanner(failedStageReviewRerunPlan.record) &&
          !ended &&
          !archived &&
          run.status !== "paused" &&
          recoverableStageReviewThread !== null &&
          recoverableStageReviewThread.archivedAt === null
        ? [
            {
              id: `discussion-stage-review-rerun:${run.runId}:${failedStageReviewRerunPlan.record.reviewId}`,
              variant: "warning",
              icon: <CircleAlertIcon />,
              title: failedStageReviewRerunPlan.bannerTitle,
              description: failedStageReviewRerunPlan.bannerDescription,
              actions: (
                <>
                  {canUpdate ? (
                    <Button
                      size="xs"
                      variant="default"
                      disabled={
                        mutatingStageReviewId === failedStageReviewRerunPlan.record.reviewId
                      }
                      onClick={() => void handleRerunStageReview(failedStageReviewRerunPlan)}
                    >
                      {failedStageReviewRerunPlan.actionLabel}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      handleOpenImplementationThread(failedStageReviewRerunPlan.record.threadId)
                    }
                  >
                    <T>Open thread</T>
                  </Button>
                </>
              ),
            },
          ]
        : run &&
            failedStageReviewRearmPlan &&
            !autopilotOwnsStageReviewBanner(failedStageReviewRearmPlan.record) &&
            !ended &&
            !archived &&
            run.status !== "paused" &&
            recoverableStageReviewThread !== null &&
            recoverableStageReviewThread.archivedAt === null
          ? [
              {
                id: `discussion-stage-review-failed:${run.runId}:${failedStageReviewRearmPlan.record.reviewId}:${failedStageReviewRearmPlan.mode}`,
                variant: "warning",
                icon: <CircleAlertIcon />,
                title: failedStageReviewRearmPlan.bannerTitle,
                description: failedStageReviewRearmPlan.bannerDescription,
                actions: (
                  <>
                    {canStartImplementation ? (
                      <Button
                        size="xs"
                        variant="default"
                        disabled={
                          mutatingStageReviewId === failedStageReviewRearmPlan.record.reviewId
                        }
                        onClick={() => void handleRearmStageReview(failedStageReviewRearmPlan)}
                      >
                        {failedStageReviewRearmPlan.actionLabel}
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        handleOpenImplementationThread(failedStageReviewRearmPlan.record.threadId)
                      }
                    >
                      <T>Open thread</T>
                    </Button>
                  </>
                ),
              },
            ]
          : [];
  const discussionBannerItems: readonly ComposerBannerStackItem[] = [
    ...(usageLimitsBanner ? [usageLimitsBanner] : []),
    ...archivedBannerItems,
    ...queuedBannerItems,
    ...stageReviewBannerItems,
    ...reviewBannerItems,
    ...replyQuoteBannerItems,
  ];
  const findResult =
    findOpen && run && data
      ? discussionFindResult(timeline, sources, audience, members.length, findQuery, data.steps)
      : EMPTY_DISCUSSION_FIND_RESULT;
  const findMatchCount = findResult.matches.length;
  const clampedFindActiveIndex =
    findMatchCount > 0 ? Math.min(findActiveIndex, findMatchCount - 1) : 0;
  const activeFindMatch = findResult.matches[clampedFindActiveIndex] ?? null;
  const findRevealTargets = findOpen && run ? discussionFindRevealTargets(activeFindMatch) : null;
  const findRevealKey =
    findRevealTargets && findRevealTargets.expandProcessTurn !== null
      ? `${currentRunKey}:${findNavigationId}:${activeFindMatch?.id ?? ""}:${activeFindMatch?.occurrence ?? 0}`
      : null;
  if (
    findRevealTargets !== null &&
    findRevealTargets.expandProcessTurn !== null &&
    findRevealKey !== null &&
    findRevealKey !== lastFindRevealKey
  ) {
    setLastFindRevealKey(findRevealKey);
    const turnToOpen = findRevealTargets.expandProcessTurn;
    updateProcessOpenOverrides((previous) =>
      previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
    );
  }
  const collapsibleProcessState =
    run && data
      ? discussionCollapsibleProcessState({
          allTimeline: timeline,
          memberCount: members.length,
          steps: data.steps,
          processOpenOverrides,
          latestAllTurn: timeline.at(-1)?.turn ?? -1,
          runEnded: ended,
          runStatus: run.status,
        })
      : EMPTY_COLLAPSIBLE_PROCESS_STATE;
  const readyMemberNames = members.map((member) => member.name).join(" · ");
  return (
    <>
      {sharing ? (
        <DiscussionShare
          anchor={sharing}
          sources={sources}
          members={members}
          activeMemberIndices={activeMemberIndices}
          followUps={followUps}
          onFollowUpsChange={(count) => setFollowUps(clampDiscussionFollowUps(count))}
          autoSummarize={autoSummarize}
          onAutoSummarizeChange={setAutoSummarize}
          onCancel={() => setSharing(null)}
          onConfirm={chooseShare}
        />
      ) : null}
      {implementDialogRequest && canDispatchImplementation && run && input && data ? (
        <DiscussionImplementDialog
          environmentId={environmentId}
          projectId={project}
          gitCwd={gitCwd ?? null}
          baseRef={baseRef ?? input.baseRef}
          runId={run.runId}
          discussionInput={input}
          discussionTitle={publicDiscussionTitle}
          request={implementDialogRequest}
          steps={data.steps}
          discussionHistory={data.discussionHistory}
          threadsById={implementationThreadsById}
          members={members}
          activeMemberIndices={activeMemberIndices}
          selections={selections}
          providers={providers}
          visibleProviders={visibleProviders}
          options={options}
          pickerOptions={pickerOptions}
          onOpenProviderSetup={onOpenProviderSetup}
          onLinked={refresh}
          onClose={() => setImplementDialogRequest(null)}
        />
      ) : null}
      {autopilotDialogMode !== null &&
      ((canConfigureAutopilot && run && input && data) || canPreConfigureAutopilot) ? (
        <DiscussionAutopilotDialog
          environmentId={environmentId}
          projectId={project}
          gitCwd={gitCwd ?? null}
          runId={run ? run.runId : null}
          discussionInput={input ?? null}
          draftHandoff={
            handoff
              ? {
                  handoff: handoffBase?.handoff ?? { sourceRunId: handoff.discussion.runId },
                  baseRef: baseRef ?? "",
                  hasReferences: audience === null && distinctConversationRefCount > 0,
                }
              : undefined
          }
          steps={data?.steps ?? []}
          discussionHistory={data?.discussionHistory}
          threadsById={run ? implementationThreadsById : undefined}
          members={members}
          activeMemberIndices={activeMemberIndices}
          selections={selections}
          providers={providers}
          visibleProviders={visibleProviders}
          options={options}
          pickerOptions={pickerOptions}
          autopilotRecord={run ? autopilotRecord : null}
          autopilotSeq={run ? autopilotSeq : null}
          resumePreflight={run ? autopilotResumePreflight : null}
          forceStartNew={autopilotDialogMode === "start"}
          draftConfig={!run ? draftAutopilotConfig : null}
          initialRuntimeMode={compatibleRuntimeMode}
          onOpenProviderSetup={onOpenProviderSetup}
          onUpdated={refresh}
          onSaveDraft={!run ? setDraftAutopilotConfig : undefined}
          onClose={() => setAutopilotDialogMode(null)}
        />
      ) : null}
      {sideChatPickerOpen && canStartSideChat ? (
        <DiscussionSideChatDialog
          members={members}
          activeMemberIndices={activeMemberIndices}
          providers={providers}
          onCancel={() => {
            if (pendingSideChatPrompt.trim().length > 0) {
              const store = useComposerDraftStore.getState();
              if (!store.getComposerDraft(target)?.prompt.trim()) {
                store.setPrompt(target, pendingSideChatPrompt);
                promptRef.current = pendingSideChatPrompt;
              }
            }
            setPendingSideChatPrompt("");
            setSideChatPickerOpen(false);
          }}
          onConfirm={(nextAudience) => {
            const nextResponse: ResponseMode = nextAudience?.length === 1 ? "normal" : response;
            changeAudience(nextAudience, nextResponse);
            const carriedPrompt = pendingSideChatPrompt;
            setPendingSideChatPrompt("");
            setSideChatPickerOpen(false);
            if (carriedPrompt.trim().length > 0) {
              const nextScope = nextAudience?.join(",") ?? "public";
              const nextDraftKey = discussionDraftKey(run?.runId ?? threadKey, nextScope);
              const nextTarget = scopeThreadRef(environmentId, ThreadId.make(nextDraftKey));
              const store = useComposerDraftStore.getState();
              if (!store.getComposerDraft(nextTarget)?.prompt.trim()) {
                store.setPrompt(nextTarget, carriedPrompt);
              }
            }
          }}
        />
      ) : null}
      {data ? (
        <DiscussionMessages
          environmentId={environmentId}
          workspaceRoot={gitCwd}
          hostThreadRef={hostThreadRef}
          jumpToEnd={jumpToEnd}
          data={data}
          timeline={scopedTimeline}
          viewTimeline={scopedTimeline}
          allTimeline={timeline}
          sources={sources}
          onShare={setSharing}
          selectedQuotes={shares}
          labels={labels}
          providers={providers}
          options={options}
          canUpdate={canUpdate}
          disabled={busy}
          onQuote={(ids) => chooseShare(ids, null, "normal")}
          onReply={(index, sourceId) => {
            changeAudience([index], "normal");
            if (sourceId && !removedMemberSet.has(index)) {
              const source = sources.find((item) => item.id === sourceId);
              const quote = source
                ? createDiscussionDraftQuote({
                    sourceId: source.id,
                    author: source.author,
                    text: source.text,
                  })
                : null;
              if (quote) addReplyQuotesForScope(String(index), [quote]);
            }
            requestAnimationFrame(() => composerRef.current?.focusAtEnd());
          }}
          onReplyQuote={(sourceId) => {
            const source = sources.find((item) => item.id === sourceId);
            const quote = source
              ? createDiscussionDraftQuote({
                  sourceId: source.id,
                  author: source.author,
                  text: source.text,
                })
              : null;
            if (quote) addReplyQuotesForScope(scope, [quote]);
            requestAnimationFrame(() => composerRef.current?.focusAtEnd());
          }}
          onCiteSelection={(quotes) => {
            addReplyQuotesForScope(scope, quotes);
            requestAnimationFrame(() => composerRef.current?.focusAtEnd());
          }}
          onCiteSelectionInPrivate={(memberIndex, quotes) => {
            changeAudience([memberIndex], "normal");
            if (!removedMemberSet.has(memberIndex)) {
              addReplyQuotesForScope(String(memberIndex), quotes);
            }
            requestAnimationFrame(() => composerRef.current?.focusAtEnd());
          }}
          summaryModel={effectiveSummaryModel}
          onSummarize={
            canUpdate && !ended && run?.status !== "paused"
              ? (targetTurn, memberIndex) => void summarizeTurn(targetTurn, memberIndex)
              : undefined
          }
          onContinueOpenFloor={
            canContinue ? (turnItem) => void continueOpenFloor(turnItem) : undefined
          }
          canContinue={canContinue}
          summarizingTurns={summarizingTurns}
          audience={audience}
          removedMembers={removedMembers}
          onViewAudience={(value) => changeAudience(value)}
          findOpen={findOpen && !!run}
          findQuery={findQuery}
          activeFindMatch={activeFindMatch}
          findNavigationId={findNavigationId}
          findBar={
            run ? (
              <DiscussionFindBar
                open={findOpen}
                query={findQuery}
                matchCount={findMatchCount}
                activeIndex={clampedFindActiveIndex}
                navigationId={findNavigationId}
                focusRequestId={findFocusRequestId}
                onQueryChange={(nextQuery) => {
                  setFindQuery(nextQuery);
                  setFindActiveIndex(0);
                  setFindNavigationId((count) => count + 1);
                }}
                onNext={() => {
                  if (findMatchCount === 0) return;
                  setFindActiveIndex(
                    stepThreadFindIndex(clampedFindActiveIndex, findMatchCount, 1),
                  );
                  setFindNavigationId((count) => count + 1);
                }}
                onPrevious={() => {
                  if (findMatchCount === 0) return;
                  setFindActiveIndex(
                    stepThreadFindIndex(clampedFindActiveIndex, findMatchCount, -1),
                  );
                  setFindNavigationId((count) => count + 1);
                }}
                onClose={() => {
                  onFindOpenChange(false);
                  composerRef.current?.focusAtEnd();
                }}
                otherViews={findResult.otherViews}
                members={members}
                onSelectAudience={(branch) => changeAudience(branch)}
                hasUnloadedHistory={globalHistoryView.hasMoreEarlier}
                loadingHistory={globalHistoryView.loadingEarlier}
                onLoadAllHistory={handleLoadAllHistory}
              />
            ) : null
          }
          historyView={scopedHistoryView}
          onLoadEarlier={handleLoadEarlier}
          onRetryLoadEarlier={handleRetryLoadEarlier}
          onCollapseEarlier={handleCollapseEarlier}
          onLoadEarlierContext={
            inheritedContextCounts.unloadedTotal > 0 ? handleLoadEarlierContext : undefined
          }
          showScrollToBottom={showScrollToBottom}
          onShowScrollToBottomChange={setShowScrollToBottom}
          activeTurn={activeTurn}
          onActiveTurnChange={setActiveTurn}
          jumpRequest={jumpRequest}
          processOpenOverrides={processOpenOverrides}
          onProcessOpenOverridesChange={updateProcessOpenOverrides}
          anchorProcessCollapse={anchorProcessCollapse}
          canImplement={canDispatchImplementation}
          hasContinueTarget={hasContinueTarget}
          implementationsByTurn={linkableImplementations.byTurn}
          latestReviewedTurnByThreadId={latestReviewedTurnByThreadId}
          onImplementTurn={canDispatchImplementation ? openImplementDialogForTurn : undefined}
          onOpenImplementationThread={handleOpenImplementationThread}
          onReviewImplementationThread={(item) => void handleReviewImplementationThread(item)}
          mutatingStageReviewId={mutatingStageReviewId}
          onEditStageRevisions={canDispatchImplementation ? handleEditStageRevisions : undefined}
          onAcceptStageReview={
            canUpdate && !ended ? (review) => void handleAcceptStageReview(review) : undefined
          }
          onCancelStageReview={
            canUpdate && !ended ? (review) => void handleCancelStageReview(review) : undefined
          }
        />
      ) : null}
      {ended || run?.status === "paused" ? (
        <div className="chat-composer-lane w-full shrink-0">
          {supportsDiscussionAutopilot && autopilotRecord && audience === null ? (
            <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) pt-2">
              <DiscussionAutopilotStatusBar
                environmentId={environmentId}
                gitCwd={gitCwd ?? null}
                record={autopilotRecord}
                resumePreflight={autopilotResumePreflight}
                providers={providers}
                options={options}
                canMutate={canMutateAutopilot}
                canStopActive={canStopActiveAutopilot}
                mutating={mutatingAutopilot}
                onOpenThread={handleOpenImplementationThread}
                onEditRule={
                  canConfigureAutopilot ? () => setAutopilotDialogMode("edit") : undefined
                }
                onPause={canMutateAutopilot ? () => void handlePauseAutopilot() : undefined}
                onResume={
                  canMutateAutopilot
                    ? () =>
                        void handleResumeAutopilot({
                          confirmedReauthorization:
                            autopilotDisplay?.resumeActionKind === "reauthorize",
                        })
                    : undefined
                }
                onStop={canStopActiveAutopilot ? () => void handleStopAutopilot() : undefined}
                onStart={canStartNewAutopilot ? () => setAutopilotDialogMode("start") : undefined}
              />
            </div>
          ) : null}
          <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-wrap items-center justify-between gap-3 py-4 text-sm text-muted-foreground">
            <span role="status" className="min-w-0 flex-1 truncate">
              {run?.detail ?? (ended ? gt`This discussion has ended` : gt`Stopped`)}
            </span>
            {ended && canUpdate ? (
              <Button
                size="xs"
                variant="outline"
                disabled={mutatingLifecycle}
                onClick={reopenDiscussion}
              >
                <RotateCcwIcon aria-hidden />
                <T>Reopen discussion</T>
              </Button>
            ) : !ended && run?.status === "paused" && canResume && !run.retired ? (
              <Button
                size="xs"
                variant="outline"
                disabled={mutatingLifecycle}
                onClick={() => void resumeDiscussion()}
              >
                <PlayIcon aria-hidden />
                <T>Resume</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : removedInAudience.length > 0 ? (
        <div className="chat-composer-lane w-full shrink-0">
          <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-wrap items-center justify-between gap-3 py-4 text-sm text-muted-foreground">
            <span role="status" className="min-w-0 flex-1 truncate">
              {removedInAudience.length === 1
                ? gt`${{ name: members[removedInAudience[0]!]?.name ?? "" }} was removed from this discussion`
                : gt`Removed members in this group: ${{
                    names: removedInAudience
                      .map((index) => members[index]?.name)
                      .filter(Boolean)
                      .join(", "),
                  }}`}
            </span>
            <SharedTooltipTrigger
              render={
                <span className="inline-flex shrink-0">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canManageMembers}
                    onClick={() => void handleRestoreMembers(removedInAudience)}
                  >
                    <RotateCcwIcon aria-hidden />
                    {removedInAudience.length === 1 ? (
                      <T>Restore to reply</T>
                    ) : (
                      <T>Restore members</T>
                    )}
                  </Button>
                </span>
              }
              label={
                !canManageMembers && memberManageDisabledReason
                  ? memberManageDisabledReason
                  : removedInAudience.length === 1
                    ? gt`Restore ${{ name: members[removedInAudience[0]!]?.name ?? "" }} to discussion`
                    : gt`Restore removed members to discussion`
              }
              side="top"
            />
          </div>
        </div>
      ) : (
        <>
          {/* oxlint-disable-next-line t3code/require-centered-scroll-gutter -- empty composer uses the requested centered, scrollable draft layout */}
          <div
            className={
              input
                ? "chat-composer-lane w-full shrink-0 pb-4 pt-2"
                : "chat-composer-lane flex min-h-0 flex-1 overflow-y-auto"
            }
          >
            <div
              className={
                input
                  ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
                  : "m-auto w-full min-w-0 max-w-(--chat-content-max-width) py-6"
              }
            >
              {!input ? (
                <div className="mb-6 space-y-1.5 text-center">
                  <h2 className="text-2xl font-medium tracking-tight sm:text-3xl">
                    <T>What should everyone discuss?</T>
                  </h2>
                  <p className="px-4 text-xs text-muted-foreground">
                    {members.length >= 2
                      ? gt`${plural(
                          { count: members.length },
                          {
                            one: part`${{ count: members.length }} model ready: ${{ names: readyMemberNames }}`,
                            other: part`${{ count: members.length }} models ready: ${{ names: readyMemberNames }}`,
                          },
                        )}`
                      : gt`Add at least two models from Members or the model menu below`}
                  </p>
                </div>
              ) : null}
              <div className="relative min-w-0">
                {supportsDiscussionAutopilot && autopilotRecord && audience === null ? (
                  <DiscussionAutopilotStatusBar
                    environmentId={environmentId}
                    gitCwd={gitCwd ?? null}
                    record={autopilotRecord}
                    hasPendingDiscussionRequest={hasPendingDiscussionRequest}
                    resumePreflight={autopilotResumePreflight}
                    providers={providers}
                    options={options}
                    canMutate={canMutateAutopilot}
                    canStopActive={canStopActiveAutopilot}
                    mutating={mutatingAutopilot}
                    onOpenThread={handleOpenImplementationThread}
                    onEditRule={
                      canConfigureAutopilot ? () => setAutopilotDialogMode("edit") : undefined
                    }
                    onPause={canMutateAutopilot ? () => void handlePauseAutopilot() : undefined}
                    onResume={
                      canMutateAutopilot
                        ? () =>
                            void handleResumeAutopilot({
                              confirmedReauthorization:
                                autopilotDisplay?.resumeActionKind === "reauthorize",
                            })
                        : undefined
                    }
                    onStop={canStopActiveAutopilot ? () => void handleStopAutopilot() : undefined}
                    onStart={
                      canStartNewAutopilot ? () => setAutopilotDialogMode("start") : undefined
                    }
                  />
                ) : null}
                <div
                  ref={setDiscussionMenuAnchor}
                  aria-hidden="true"
                  data-chat-composer-menu-anchor="true"
                  className="pointer-events-none absolute inset-x-0 -top-6 h-0 [--chat-composer-drawer-inset:1.375rem]"
                />
                <DiscussionModeBar
                  audience={audience}
                  members={members}
                  response={effectiveResponse}
                  followUps={followUps}
                  autoSummarize={autoSummarize}
                  includeHistory={includeHistory}
                  priorDiscussionCount={priorDiscussionCount}
                  sharesCount={shares.length}
                  speakers={speakers}
                  disabled={busy}
                  canUseMultiMemberModes={canUseMultiMemberModes}
                  showAutopilotAction={
                    (canConfigureAutopilot && autopilotRecord === null) || canPreConfigureAutopilot
                  }
                  autopilotArmed={!run && draftAutopilotConfig !== null}
                  onOpenAutopilot={() => setAutopilotDialogMode("start")}
                  t3Tools={effectiveResponse === "share" ? false : t3Tools}
                  onT3ToolsChange={effectiveResponse === "share" ? undefined : setT3Tools}
                  aiFollowUpInherit={effectiveAiFollowUpInherit}
                  onAiFollowUpInheritChange={
                    canEditAiFollowUpConfig
                      ? (enabled, override) =>
                          void syncAiFollowUpConfig({
                            enabled,
                            responseOverride: override?.response,
                            followUpsOverride: override?.followUps,
                          })
                      : undefined
                  }
                  onFollowUpPopoverClose={(override) => {
                    if (input && effectiveAiFollowUpInherit) {
                      void syncAiFollowUpConfig({
                        enabled: true,
                        responseOverride: override?.response,
                        followUpsOverride: override?.followUps,
                      });
                    }
                  }}
                  onSelectGroup={() => {
                    if (effectiveResponse === "normal" || effectiveResponse === "free") return;
                    setResponse(canUseMultiMemberModes ? lastGroupResponse : "normal");
                    setError(null);
                  }}
                  onSelectIndependent={() => {
                    if (!canUseMultiMemberModes) return;
                    setResponse("independent");
                    setError(null);
                  }}
                  onDisableAutoFollowUp={() => {
                    setResponse("normal");
                    setLastGroupResponse("normal");
                    setError(null);
                  }}
                  onSelectFollowUps={(count) => {
                    if (!canUseMultiMemberModes) return;
                    setFollowUps(clampDiscussionFollowUps(count));
                    setResponse("free");
                    setLastGroupResponse("free");
                    setError(null);
                  }}
                  onAutoSummarizeChange={setAutoSummarize}
                  onIncludeHistoryChange={setIncludeHistory}
                  onToggleShareOnly={() => {
                    setResponse(effectiveResponse === "share" ? "normal" : "share");
                    setError(null);
                  }}
                />
                {activeMentionedMembers.length > 0 ? (
                  <div
                    data-discussion-active-mentions="true"
                    className="mb-1.5 flex min-w-0 flex-wrap items-center gap-1.5 px-1 text-xs"
                  >
                    {activeMentionedMembers.map((memberIndex) => (
                      <span
                        key={`${memberIndex}:${members[memberIndex]!.name}`}
                        data-discussion-member-mention={memberIndex}
                        className={discussionMemberMentionBadgeClass(memberIndex)}
                      >
                        @{members[memberIndex]!.name}
                      </span>
                    ))}
                  </div>
                ) : null}
                {shares.length ? (
                  <div className="mb-2 max-h-44 overflow-auto rounded-lg border px-3 py-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        <T>Shared messages</T>
                      </span>
                      <div className="flex items-center gap-1">
                        {canStop ? (
                          queuedDiscussion ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy || !!blocked}
                              onClick={() => void send({ interrupt: true })}
                            >
                              {gt`Stop and replace`}
                            </Button>
                          ) : (
                            <>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy || !!blocked}
                                onClick={() => void send({ interrupt: false })}
                              >
                                {gt`Queue after round`}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                disabled={busy || !!blocked}
                                onClick={() => void send({ interrupt: true })}
                              >
                                {gt`Stop and send`}
                              </Button>
                            </>
                          )
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy || !!blocked}
                            onClick={() => void send()}
                          >
                            {gt`Send`}
                          </Button>
                        )}
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          disabled={busy}
                          aria-label={gt`Cancel`}
                          onClick={() => {
                            setSharesForScope(scope, []);
                            if (response === "share") setResponse("normal");
                          }}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    </div>
                    {pendingShares.map(({ id, source, status }) => {
                      if (source === null) {
                        return (
                          <div
                            key={id}
                            data-discussion-unresolved-share={status}
                            className="mt-1 flex items-center justify-between gap-2 border-l-2 pl-2 text-xs text-muted-foreground"
                          >
                            <span className="min-w-0 truncate">
                              {status === "loading"
                                ? gt`Loading shared item…`
                                : gt`Unavailable shared item`}
                            </span>
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={busy}
                              onClick={() => removeShareIdForScope(scope, id)}
                            >
                              {gt`Remove`}
                            </Button>
                          </div>
                        );
                      }
                      const summary = discussionPlainSummary(source.text);
                      return (
                        <div key={id} className="mt-1 flex items-start justify-between gap-2">
                          <details className="min-w-0 flex-1 border-l-2 pl-2">
                            <summary className="cursor-pointer truncate text-xs">
                              {source.author ?? gt`You`} · {summary.slice(0, 60)}
                              {summary.length > 60 ? "…" : null}
                            </summary>
                            <SourcePreview source={source} />
                          </details>
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            disabled={busy}
                            aria-label={gt`Remove`}
                            onClick={() => removeShareIdForScope(scope, id)}
                          >
                            <XIcon />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                <ComposerSurface.Shell>
                  <ComposerSurface.Host>
                    <div key={draftKey} className="min-w-0">
                      {renderComposer({
                        composerDraftTarget: target,
                        routeThreadRef: target,
                        routeKind: "server",
                        draftId: null,
                        composerRef,
                        promptRef,
                        composerImagesRef,
                        composerFilesRef,
                        composerTerminalContextsRef,
                        activeThread: undefined,
                        activeThreadId: target.threadId,
                        setThreadError: (_, message) => setError(message),
                        activeThreadRuns: [],
                        activePendingApproval: null,
                        pendingApprovals: [],
                        pendingUserInputs: [],
                        activePendingIsResponding: false,
                        respondingRequestIds: [],
                        bannerItems: discussionBannerItems,
                        multipleModelSelections: selections.filter((_, i) =>
                          recipients.includes(i),
                        ),
                        reportedModelSelection: null,
                        activeThreadModelSelection: selected,
                        lockedProvider: null,
                        runtimeMode: compatibleRuntimeMode,
                        handleRuntimeModeChange: setRuntimeMode,
                        supportsMultipleModels: false,
                        phase: canStop ? "running" : "ready",
                        canInterrupt: canStop,
                        canSteer: canStop,
                        canResume: false,
                        isPreparingWorktree: false,
                        isRevertingCheckpoint: false,
                        resumeCompactionTokens: null,
                        scrollToEndShown: showScrollToBottom && !findOpen,
                        compactThreadUnavailable: !privateCompactAvailable,
                        compactDisabled: !privateCompactEnabled,
                        onCompactContext: () => {
                          if (privateCompactTarget && privateCompactEnabled) {
                            void compactMember(privateCompactTarget);
                          }
                        },
                        sideChatAvailable: canStartSideChat,
                        sideChatDisabledReason: null,
                        onForkLatest: undefined,
                        onFreshSession: undefined,
                        onUsageLimitsCommand: discussionUsageLimitsCommand,
                        editingQueuedAttachments: null,
                        removedEditingQueuedAttachments: [],
                        isSendBusy: busy,
                        sendDisabledReason: localCommandDraft
                          ? null
                          : (blocked ??
                            (selections.length < 2
                              ? gt`Choose at least two models`
                              : emptyHandoff
                                ? gt`Add a message or attachment`
                                : null)),
                        onSend: (event, dispatchMode, submissionIntent) => {
                          event?.preventDefault();
                          const interrupt =
                            canStop &&
                            (dispatchMode === "steer" || submissionIntent === "alternate");
                          void send({ interrupt });
                        },
                        onInterrupt: () => void stop(),
                        onSteerNextQueuedMessage: () => {
                          if (
                            busy ||
                            !run ||
                            !queuedDiscussion ||
                            !canUpdate ||
                            ended ||
                            run.status === "paused"
                          ) {
                            return false;
                          }
                          void sendQueuedNow();
                          return true;
                        },
                        captureDetachedSend: undefined,
                        onProviderModelSelect: choose,
                        readPromptHistory: () => ({
                          earlier: null,
                          entries: timeline
                            .filter(
                              (row) =>
                                discussionScope(row.message, members.length) === scope &&
                                (row.message.visibility === "independent") ===
                                  (effectiveResponse === "independent") &&
                                !row.message.materials,
                            )
                            .map(({ turn, message }) => ({
                              id: String(turn),
                              prompt: message.question,
                              mentions: { threadContexts: [], environmentContexts: [] },
                            })),
                        }),
                        discussion: {
                          runId: run?.runId ?? null,
                          controls: controlsBar,
                          members:
                            mode === "single" || mode === "independent"
                              ? []
                              : activeEligible.map((index) => {
                                  const member = members[index];
                                  const account = member
                                    ? resolveDiscussionAccountDisplay({
                                        instanceId: member.instanceId,
                                        providers,
                                        protocolName: member.name,
                                        peerInstanceIds: members.map((item) => item.instanceId),
                                      })
                                    : null;
                                  return {
                                    index,
                                    name: member?.name ?? "",
                                    accountTag: account?.tag ?? null,
                                  };
                                }),
                          promptTokenOptions,
                          skills,
                          onModel: () => setPicker("members"),
                          onSideChat: canStartSideChat
                            ? () => {
                                setPendingSideChatPrompt("");
                                setSideChatPickerOpen(true);
                              }
                            : undefined,
                          hasQueuedMessage: queuedDiscussion !== undefined,
                          emptyDraft: emptyHandoff,
                          menuAnchor: discussionMenuAnchor,
                        },
                      })}
                    </div>
                  </ComposerSurface.Host>
                </ComposerSurface.Shell>
              </div>
              {gitCwd
                ? activeMemberInstanceIds.map((instanceId) => (
                    <DiscussionMemberWorkspaceSnapshotSync
                      key={instanceId}
                      environmentId={environmentId}
                      gitCwd={gitCwd}
                      instanceId={instanceId}
                    />
                  ))
                : null}
              {problem ? (
                <p role="alert" className="mt-2 px-2 text-xs text-destructive">
                  {problem}
                </p>
              ) : skillNotice ? (
                <p className="mt-2 px-2 text-xs text-muted-foreground">{skillNotice}</p>
              ) : null}
              {handoff && handoffBase ? (
                <div
                  role="status"
                  className="mt-2 flex min-w-0 items-center justify-center gap-1.5 overflow-hidden px-2 text-xs whitespace-nowrap text-muted-foreground"
                >
                  <GitBranchIcon className="size-3 shrink-0" aria-hidden />
                  <span className="shrink-0">{gt`Code baseline`}</span>
                  <SharedTooltipTrigger
                    label={handoffBase.branch ?? "HEAD"}
                    render={
                      <span className="truncate font-mono" dir="ltr">
                        {handoffBase.branch ?? "HEAD"}
                      </span>
                    }
                  />
                  <span className="shrink-0 font-mono">{baseRef?.slice(0, 7) ?? "…"}</span>
                  {handoffBase.fallback ? (
                    <span className="truncate text-warning">{gt`Worktree unavailable, using project HEAD`}</span>
                  ) : null}
                  {handoffBase.dirty ? (
                    <span className="truncate text-warning">{gt`Uncommitted changes excluded`}</span>
                  ) : null}
                  {handoff.running ? (
                    <span className="truncate text-warning">{gt`Implementation in progress`}</span>
                  ) : null}
                </div>
              ) : !input ? (
                <p className="mt-3 px-3 text-center text-xs text-muted-foreground">
                  <T>
                    Each model uses your quota and a separate worktree at commit{" "}
                    <Var>{baseRef?.slice(0, 8) ?? "…"}</Var>. Attach uncommitted changes to share
                    them.
                  </T>
                </p>
              ) : null}
            </div>
          </div>
        </>
      )}
      {discussionSidebarSlot?.slotElement
        ? createPortal(
            <DiscussionRoomSidebar
              environmentId={environmentId}
              gitCwd={gitCwd ?? null}
              baseRef={input?.baseRef ?? baseRef}
              workspace={workspaceHost}
              members={members}
              removedMembers={removedMembers}
              selections={selections}
              providers={providers}
              visibleProviders={visibleProviders}
              options={options}
              pickerOptions={pickerOptions}
              effortDisplay={settings.effortDisplay}
              timeline={timeline}
              steps={data?.steps}
              discussionHistory={data?.discussionHistory}
              runStartedAt={data?.run.startedAt}
              activeTurn={activeTurn}
              onJumpToTarget={handleJumpToTarget}
              collapsibleProcessCount={collapsibleProcessState.collapsibleTurns.length}
              expandedProcessCount={collapsibleProcessState.expandedTurns.length}
              onToggleAllProcesses={
                collapsibleProcessState.collapsibleTurns.length > 0
                  ? () => {
                      const nextExpanded = collapsibleProcessState.expandedTurns.length === 0;
                      anchorProcessCollapse.current?.(
                        nextExpanded ? null : collapsibleProcessState.expandedTurns,
                      );
                      updateProcessOpenOverrides((previous) =>
                        setDiscussionProcessOverrides(
                          previous,
                          collapsibleProcessState.collapsibleTurns,
                          nextExpanded,
                        ),
                      );
                    }
                  : undefined
              }
              runActive={!!run && !ended}
              isStarted={Boolean(input)}
              canEditModels={canEditModels}
              canManageMembers={canManageMembers}
              memberManageDisabledReason={memberManageDisabledReason}
              summaryModel={effectiveSummaryModel}
              canEditSummaryModel={canEditSummaryModel}
              summaryModelDisabledReason={summaryModelDisabledReason}
              updatingSummaryModel={updatingSummaryModel}
              audience={audience}
              onViewAudience={(value) => changeAudience(value)}
              onSummaryModelChange={(next) => void handleSummaryModelChange(next)}
              onMemberModelChange={handleMemberModelChange}
              onMemberModelOptionsChange={handleMemberModelOptionsChange}
              onAddMember={(instanceId, model) => void handleAddMember(instanceId, model)}
              onRemoveMember={(index) => void handleRemoveMember(index)}
              onRestoreMember={input ? (index) => void handleRestoreMember(index) : undefined}
              onOpenProviderSetup={onOpenProviderSetup}
              onChooseMembers={!input ? () => setPicker("members") : undefined}
              onCompactMember={
                !ended && run?.status !== "paused"
                  ? (member) => void compactMember(member)
                  : undefined
              }
              onCompactAllMembers={
                !ended && run?.status !== "paused"
                  ? (targets) => void compactAllMembers(targets)
                  : undefined
              }
              compactingMemberIndices={compactingMemberIndices}
              isDiscussionRunning={canStop || busy}
              onHandoff={run && canStart ? handoffStable : undefined}
              onBackToAllThreads={() =>
                discussionSidebarSlot.setPeekedDiscussionKey(currentDiscussionKey)
              }
              isArchived={archived}
              isEnded={ended}
              isPaused={!ended && run?.status === "paused"}
              mutatingLifecycle={mutatingLifecycle}
              onArchiveDiscussion={run && !ended && !archived ? archiveDiscussion : undefined}
              onUnarchiveDiscussion={run && !ended && archived ? unarchiveDiscussion : undefined}
              onReopenDiscussion={run && ended ? reopenDiscussion : undefined}
              onCloseMobile={isMobile ? () => setOpenMobile(false) : undefined}
              visible={sidebarVisible}
              implementations={linkableImplementations.implementations}
              onImplementWithMember={
                canDispatchImplementation
                  ? (memberIndex) => openImplementDialogFromMenu(memberIndex)
                  : undefined
              }
              onOpenImplementationThread={handleOpenImplementationThread}
              onOpenImplementationInAllThreads={handleOpenImplementationInAllThreads}
              onReviewImplementationThread={(item) => void handleReviewImplementationThread(item)}
              onUnlinkImplementationThread={run ? handleUnlinkImplementationThread : undefined}
              onDeleteImplementationThread={run ? handleDeleteImplementationThread : undefined}
            />,
            discussionSidebarSlot.slotElement,
          )
        : null}
    </>
  );
}
