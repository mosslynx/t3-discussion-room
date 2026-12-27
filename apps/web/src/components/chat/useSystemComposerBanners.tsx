import { useOwnerWindow } from "../../lib/ownerWindow";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  deriveDiscussionStageReviewDisplay,
  discussionDisplayTitle,
  discussionRunProjectId,
  discussionTimeline,
  findDiscussionSourcesFromMessages,
  formatDiscussionStageReviewReason,
  formatDiscussionStageReviewStage,
  hasDiscussionReviewAfterFailedStageReview,
  resolveDiscussionPublicTitle,
  resolveDiscussionStageReviewForThread,
  resolveDiscussionStageReviewRearmPlan,
  resolveDiscussionStageReviewRerunPlan,
  resolveStageReviewActiveStepThreadRefs,
  resolveStageReviewReplyProgress,
  selectDiscussionImplementationTargetTurn,
} from "@t3tools/client-runtime/discussion";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useStableCallback } from "../../hooks/useStableCallback";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import {
  DISCUSSION_WORKFLOW,
  indexDiscussionStageReviews,
  isDiscussionArchived,
  resolveDiscussionImplementationThreads,
  resolveDiscussionRoster,
  type DiscussionImplementationLink,
  type WorkflowRunDetail,
} from "@t3tools/contracts/workflow";
import { type EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AlertTriangleIcon, MessagesSquareIcon, WifiOffIcon } from "lucide-react";
import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { openProjectDiscussion } from "../sidebar/discussionNavigation";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { environmentCatalog } from "../../connection/catalog";
import { retryClerkLoad } from "../clerk/clerkLoadFailure";
import { ConnectionDiagnosisHeadline } from "../settings/ConnectionDiagnosisDetails";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import {
  useEnvironmentDisconnectDelay,
  useEnvironmentStateHeldFor,
} from "../../hooks/useEnvironmentDisconnectDelay";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { type EnvironmentPresentation } from "../../state/environments";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { collectDiscussionPublicTurns } from "./discussion.logic";
import {
  cancelDiscussionStageReview,
  readRememberedDiscussionImplementationSource,
  rearmDiscussionStageReview,
  rerunDiscussionStageReview,
  stageDiscussionAudience,
  stageDiscussionReviewAndOpen,
  useDiscussionWorkflowRunDetails,
  type RememberedDiscussionImplementationSource,
} from "./discussionLoopState";
import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../ChatView.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { serverUpdateFailureText } from "@t3tools/client-runtime/state/server";
import {
  ServerUpdateAction,
  ServerUpdateErrorText,
  serverUpdateStageLabel,
} from "../ServerUpdateAction";
import { useAutoBalanceUpdateBanner } from "./useAutoBalanceUpdateBanner";
import { ComposerServerUpdateIcon } from "./ComposerServerUpdateStatus";
import {
  dismissServerUpdateFailure,
  isServerUpdateFailureDismissed,
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "../../versionSkew";

const EMPTY_FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-system-banners:empty-false"));
const EMPTY_ZERO_ATOM = Atom.make(0).pipe(Atom.withLabel("web-system-banners:empty-zero"));

const stageReviewPendingApprovalCountAtom = Atom.family((serializedRefs: string) =>
  Atom.make((get) => {
    if (!serializedRefs) return 0;
    let count = 0;
    for (const entry of serializedRefs.split("\n")) {
      const separator = entry.indexOf("\u0000");
      if (separator <= 0) continue;
      const ref = scopeThreadRef(
        EnvironmentId.make(entry.slice(0, separator)),
        ThreadId.make(entry.slice(separator + 1)),
      );
      const pending = get(environmentThreadDetails.pendingRequestsAtom(ref));
      if (pending && (pending.approvals.length > 0 || pending.userInputs.length > 0)) {
        count += 1;
      }
    }
    return count;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-system-banners:stage-review-pending:${serializedRefs}`),
  ),
);

export type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
};

interface SystemComposerBannersInput {
  readonly activeEnvironment: EnvironmentPresentation | null;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableState: EnvironmentUnavailableState | null;
  readonly activeThreadEnvironmentId: EnvironmentId | null;
  readonly serverConfig: EnvironmentPresentation["serverConfig"] | null;
  readonly hasMultipleRegisteredEnvironments: boolean;
  readonly automaticEnvironment: boolean;
  readonly autoUpdateEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly discussionBackLink?: {
    readonly thread: EnvironmentThreadShell;
    readonly messages: ReadonlyArray<{
      readonly role: string;
      readonly context?:
        | { readonly records: ReadonlyArray<ComposerContextRecord> }
        | null
        | undefined;
    }>;
    readonly isWorking: boolean;
    readonly hasWorkingTreeChanges: boolean;
    readonly handleNewThread: NewThreadHandler;
  } | null;
}

/**
 * The composer banners about the machine itself: offline or reconnecting,
 * a server update, and auto-balanced machines that need one.
 */
export function useSystemComposerBanners(input: SystemComposerBannersInput) {
  const {
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId,
    serverConfig,
    hasMultipleRegisteredEnvironments,
    automaticEnvironment,
    autoUpdateEnvironments,
    discussionBackLink = null,
  } = input;
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const onRoute = useOwnerWindow() === window;
  const workflowEnvironmentIds = useWorkflowEnvironmentIds();
  const rawRememberedDiscussionSource = discussionBackLink
    ? readRememberedDiscussionImplementationSource(
        discussionBackLink.thread.environmentId,
        discussionBackLink.thread.id,
      )
    : null;
  const rememberedDiscussionSource =
    rawRememberedDiscussionSource !== null &&
    discussionBackLink !== null &&
    rawRememberedDiscussionSource.environmentId === discussionBackLink.thread.environmentId &&
    rawRememberedDiscussionSource.projectId === discussionBackLink.thread.projectId
      ? rawRememberedDiscussionSource
      : null;
  const discussionWorkflowsEnabled =
    discussionBackLink !== null &&
    workflowEnvironmentIds.includes(discussionBackLink.thread.environmentId);
  const candidateDiscussionRunIds: string[] = [];
  if (discussionBackLink !== null && discussionWorkflowsEnabled) {
    if (rememberedDiscussionSource !== null) {
      candidateDiscussionRunIds.push(rememberedDiscussionSource.runId);
    }
    for (const source of findDiscussionSourcesFromMessages(discussionBackLink.messages)) {
      if (source.environmentId !== discussionBackLink.thread.environmentId) continue;
      if (!candidateDiscussionRunIds.includes(source.runId)) {
        candidateDiscussionRunIds.push(source.runId);
      }
    }
  }
  const discussionRunDetails = useDiscussionWorkflowRunDetails(
    discussionBackLink !== null && discussionWorkflowsEnabled
      ? discussionBackLink.thread.environmentId
      : null,
    candidateDiscussionRunIds,
  );
  const resolvedDiscussionBackLink:
    | {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly runId: string;
        readonly detail: WorkflowRunDetail;
        readonly link: DiscussionImplementationLink;
        readonly remembered: null;
      }
    | {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly runId: string;
        readonly detail: null;
        readonly link: null;
        readonly remembered: RememberedDiscussionImplementationSource;
      }
    | null = (() => {
    if (discussionBackLink === null || !discussionWorkflowsEnabled) return null;
    for (const runId of candidateDiscussionRunIds) {
      const result = discussionRunDetails.get(runId);
      const detail = result ? Option.getOrUndefined(AsyncResult.value(result)) : undefined;
      if (!detail || detail.run.workflow !== DISCUSSION_WORKFLOW) continue;
      const detailProjectId =
        discussionRunProjectId(detail.run) ??
        (detail.discussion?.project ? ProjectId.make(detail.discussion.project) : null);
      if (detailProjectId !== discussionBackLink.thread.projectId) continue;
      const matchedLink =
        resolveDiscussionImplementationThreads(detail.steps).find(
          (link) => link.threadId === discussionBackLink.thread.id,
        ) ?? null;
      if (matchedLink === null) continue;
      return {
        environmentId: discussionBackLink.thread.environmentId,
        projectId: detailProjectId,
        runId,
        detail,
        link: matchedLink,
        remembered: null,
      };
    }
    if (rememberedDiscussionSource !== null) {
      const rememberedResult = discussionRunDetails.get(rememberedDiscussionSource.runId);
      if (rememberedResult === undefined || rememberedResult._tag === "Initial") {
        return {
          environmentId: rememberedDiscussionSource.environmentId,
          projectId: rememberedDiscussionSource.projectId,
          runId: rememberedDiscussionSource.runId,
          detail: null,
          link: null,
          remembered: rememberedDiscussionSource,
        };
      }
    }
    return null;
  })();
  const canUpdateSourceDiscussion = useAtomValue(
    resolvedDiscussionBackLink !== null
      ? serverEnvironment.updateDiscussion.permissionAtom(resolvedDiscussionBackLink.environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const canStartSourceImplementation = useAtomValue(
    resolvedDiscussionBackLink !== null
      ? serverEnvironment.startDiscussionImplementation.permissionAtom(
          resolvedDiscussionBackLink.environmentId,
        )
      : EMPTY_FALSE_ATOM,
  );
  const [stagingDiscussionReview, setStagingDiscussionReview] = useState(false);
  const [cancellingStageReview, setCancellingStageReview] = useState(false);
  const [rearmingStageReview, setRearmingStageReview] = useState(false);
  const sourceStageReviewIndex =
    resolvedDiscussionBackLink?.detail !== null && resolvedDiscussionBackLink?.detail !== undefined
      ? indexDiscussionStageReviews(resolvedDiscussionBackLink.detail.steps)
      : null;
  const threadStageReview =
    resolvedDiscussionBackLink?.detail && discussionBackLink
      ? resolveDiscussionStageReviewForThread(
          resolvedDiscussionBackLink.detail.steps,
          discussionBackLink.thread.id,
          discussionBackLink.thread.latestRun?.runId,
        )
      : null;
  const threadStageReviewMemberCount =
    resolvedDiscussionBackLink?.detail?.discussion !== undefined
      ? resolveDiscussionRoster(
          resolvedDiscussionBackLink.detail.discussion.participants,
          resolvedDiscussionBackLink.detail.steps,
        ).activeMembers.length
      : 0;
  const threadStageReviewProgress =
    threadStageReview?.status === "reviewing" &&
    threadStageReview.reviewTurn !== undefined &&
    resolvedDiscussionBackLink?.detail !== null &&
    resolvedDiscussionBackLink?.detail !== undefined
      ? resolveStageReviewReplyProgress(
          resolvedDiscussionBackLink.detail.steps,
          threadStageReview.reviewTurn,
          threadStageReviewMemberCount,
          threadStageReview.reviewId,
        )
      : null;
  const threadStageReviewActiveRefsKey =
    threadStageReview?.status === "reviewing" &&
    threadStageReview.reviewTurn !== undefined &&
    resolvedDiscussionBackLink?.detail !== null &&
    resolvedDiscussionBackLink?.detail !== undefined
      ? resolveStageReviewActiveStepThreadRefs(
          resolvedDiscussionBackLink.detail.steps,
          threadStageReview.reviewTurn,
          resolvedDiscussionBackLink.environmentId,
          threadStageReview.reviewId,
        )
          .map((ref) => `${ref.environmentId}\u0000${ref.threadId}`)
          .join("\n")
      : "";
  const threadStageReviewPendingApprovalCount = useAtomValue(
    threadStageReviewActiveRefsKey
      ? stageReviewPendingApprovalCountAtom(threadStageReviewActiveRefsKey)
      : EMPTY_ZERO_ATOM,
  );
  const discussionIsEnded =
    resolvedDiscussionBackLink?.detail !== null &&
    resolvedDiscussionBackLink?.detail !== undefined &&
    resolvedDiscussionBackLink.detail.run.endedAt !== null;
  const discussionIsPaused =
    resolvedDiscussionBackLink?.detail !== null &&
    resolvedDiscussionBackLink?.detail !== undefined &&
    resolvedDiscussionBackLink.detail.run.status === "paused";
  const discussionIsArchived =
    resolvedDiscussionBackLink?.detail !== null &&
    resolvedDiscussionBackLink?.detail !== undefined &&
    isDiscussionArchived(resolvedDiscussionBackLink.detail.run);
  const sourceHasBlockingStageReview =
    sourceStageReviewIndex?.active?.status === "armed" ||
    sourceStageReviewIndex?.active?.status === "reviewing";
  const sourceSupportsStageReview =
    serverConfig?.environment.capabilities.discussionStageReview === true;
  const sourceSupportsAutoRevise =
    serverConfig?.environment.capabilities.discussionStageAutoRevise === true;
  const sourceSupportsStageReviewRerun =
    serverConfig?.environment.capabilities.discussionStageReviewRerun === true;
  const stageReviewRerunPlan =
    resolvedDiscussionBackLink?.detail && discussionBackLink
      ? resolveDiscussionStageReviewRerunPlan({
          record: threadStageReview,
          steps: resolvedDiscussionBackLink.detail.steps,
          isWorking: discussionBackLink.isWorking,
          latestRunId: discussionBackLink.thread.latestRun?.runId,
          discussionEnded: discussionIsEnded,
          discussionPaused: discussionIsPaused,
          discussionArchived: discussionIsArchived,
          hasBlockingStageReview: sourceHasBlockingStageReview,
          supportsStageReviewRerun: sourceSupportsStageReviewRerun,
          resolve: messages,
        })
      : null;
  const stageReviewRearmPlan =
    resolvedDiscussionBackLink?.detail && discussionBackLink && !stageReviewRerunPlan
      ? resolveDiscussionStageReviewRearmPlan({
          record: threadStageReview,
          steps: resolvedDiscussionBackLink.detail.steps,
          isWorking: discussionBackLink.isWorking,
          latestRunId: discussionBackLink.thread.latestRun?.runId,
          discussionEnded: discussionIsEnded,
          discussionPaused: discussionIsPaused,
          discussionArchived: discussionIsArchived,
          hasBlockingStageReview: sourceHasBlockingStageReview,
          supportsStageReview: sourceSupportsStageReview,
          supportsAutoRevise: sourceSupportsAutoRevise,
          resolve: messages,
        })
      : null;
  const sourceDiscussionTitle = resolvedDiscussionBackLink
    ? resolvedDiscussionBackLink.detail !== null
      ? discussionDisplayTitle(
          resolveDiscussionPublicTitle({
            mode: resolvedDiscussionBackLink.detail.discussion?.mode ?? "chat",
            runTitle: resolvedDiscussionBackLink.detail.run.title,
            publicTurns: resolvedDiscussionBackLink.detail.discussion
              ? collectDiscussionPublicTurns(
                  discussionTimeline(
                    resolvedDiscussionBackLink.detail.discussion,
                    resolvedDiscussionBackLink.detail.steps,
                    resolvedDiscussionBackLink.detail.discussionHistory,
                  ),
                  resolveDiscussionRoster(
                    resolvedDiscussionBackLink.detail.discussion.participants,
                    resolvedDiscussionBackLink.detail.steps,
                  ).participants.length,
                )
              : [],
            fallbackTitle: gt`Discussion`,
            discussionHistory: resolvedDiscussionBackLink.detail.discussionHistory,
          }),
        ) || gt`Discussion`
      : discussionDisplayTitle(resolvedDiscussionBackLink.remembered.title) || gt`Discussion`
    : null;

  const handleOpenSourceDiscussion = async () => {
    if (!resolvedDiscussionBackLink || !discussionBackLink) return;
    await openProjectDiscussion({
      router,
      handleNewThread: discussionBackLink.handleNewThread,
      projectRef: scopeProjectRef(
        resolvedDiscussionBackLink.environmentId,
        resolvedDiscussionBackLink.projectId,
      ),
      runId: resolvedDiscussionBackLink.runId,
    });
  };
  const handleOpenSourceDiscussionStable = useStableCallback(handleOpenSourceDiscussion);

  const handleOpenStageReviewInDiscussion = async () => {
    if (!resolvedDiscussionBackLink || !discussionBackLink) return;
    if (threadStageReview?.reviewTurn !== undefined) {
      stageDiscussionAudience({
        environmentId: resolvedDiscussionBackLink.environmentId,
        runId: resolvedDiscussionBackLink.runId,
        audience: null,
        jumpTarget: {
          kind: "turn",
          turn: threadStageReview.reviewTurn,
          audience: null,
          rowId: `message-${threadStageReview.reviewTurn}`,
        },
      });
    }
    await handleOpenSourceDiscussion();
  };
  const handleOpenStageReviewInDiscussionStable = useStableCallback(
    handleOpenStageReviewInDiscussion,
  );

  const handleCancelStageReview = async () => {
    if (!resolvedDiscussionBackLink || !threadStageReview || cancellingStageReview) return;
    setCancellingStageReview(true);
    await cancelDiscussionStageReview({
      environmentId: resolvedDiscussionBackLink.environmentId,
      runId: resolvedDiscussionBackLink.runId,
      reviewId: threadStageReview.reviewId,
    });
    setCancellingStageReview(false);
  };
  const handleCancelStageReviewStable = useStableCallback(handleCancelStageReview);

  const handleRerunStageReview = async () => {
    if (!resolvedDiscussionBackLink || !stageReviewRerunPlan || rearmingStageReview) return;
    setRearmingStageReview(true);
    await rerunDiscussionStageReview({
      environmentId: resolvedDiscussionBackLink.environmentId,
      runId: resolvedDiscussionBackLink.runId,
      reviewId: stageReviewRerunPlan.record.reviewId,
    });
    setRearmingStageReview(false);
  };
  const handleRerunStageReviewStable = useStableCallback(handleRerunStageReview);

  const handleRearmStageReview = async () => {
    if (
      !resolvedDiscussionBackLink?.detail ||
      !discussionBackLink ||
      !stageReviewRearmPlan ||
      rearmingStageReview
    ) {
      return;
    }
    const detailTimeline = resolvedDiscussionBackLink.detail.discussion
      ? discussionTimeline(
          resolvedDiscussionBackLink.detail.discussion,
          resolvedDiscussionBackLink.detail.steps,
          resolvedDiscussionBackLink.detail.discussionHistory,
        )
      : [];
    const participantCount = resolvedDiscussionBackLink.detail.discussion
      ? resolveDiscussionRoster(
          resolvedDiscussionBackLink.detail.discussion.participants,
          resolvedDiscussionBackLink.detail.steps,
        ).participants.length
      : undefined;
    const targetTurn =
      selectDiscussionImplementationTargetTurn(
        detailTimeline,
        resolvedDiscussionBackLink.detail.steps,
        participantCount,
        resolvedDiscussionBackLink.detail.discussionHistory,
      )?.turn ??
      resolvedDiscussionBackLink.link?.turn ??
      0;
    setRearmingStageReview(true);
    await rearmDiscussionStageReview({
      environmentId: resolvedDiscussionBackLink.environmentId,
      runId: resolvedDiscussionBackLink.runId,
      threadId: discussionBackLink.thread.id,
      threadShell: discussionBackLink.thread,
      turn: targetTurn,
      plan: stageReviewRearmPlan,
    });
    setRearmingStageReview(false);
  };
  const handleRearmStageReviewStable = useStableCallback(handleRearmStageReview);

  const handleReviewInDiscussion = async () => {
    if (!resolvedDiscussionBackLink || !discussionBackLink || stagingDiscussionReview) return;
    setStagingDiscussionReview(true);
    await stageDiscussionReviewAndOpen({
      environmentId: resolvedDiscussionBackLink.environmentId,
      runId: resolvedDiscussionBackLink.runId,
      threadId: discussionBackLink.thread.id,
      discussionEnded: discussionIsEnded,
      dirty: discussionBackLink.hasWorkingTreeChanges,
      implementerLabel:
        resolvedDiscussionBackLink.link?.label ?? rememberedDiscussionSource?.label ?? null,
      branch: discussionBackLink.thread.branch,
      projectId: resolvedDiscussionBackLink.projectId,
      router,
      handleNewThread: discussionBackLink.handleNewThread,
    });
    setStagingDiscussionReview(false);
  };
  const handleReviewInDiscussionStable = useStableCallback(handleReviewInDiscussion);
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });
  const activeEnvironmentConnectionPhase = activeEnvironment?.connection.phase ?? "available";
  const activeReconnectingEnvironmentId =
    activeEnvironmentConnectionPhase === "connecting" ||
    activeEnvironmentConnectionPhase === "reconnecting"
      ? (activeEnvironment?.environmentId ?? null)
      : null;
  // Each reconnect attempt gets its own grace period, including a later one to
  // the same environment.
  const reconnectWarningGraceElapsed = useEnvironmentStateHeldFor(
    activeReconnectingEnvironmentId,
    ENVIRONMENT_RECONNECT_WARNING_GRACE_MS,
  );
  const handleReconnectActiveEnvironment = async (environmentId: EnvironmentId) => {
    // A retry does nothing while the environment is switched off.
    const result =
      activeEnvironment?.entry.enabled === false
        ? await setEnvironmentEnabled({ environmentId, enabled: true })
        : await retryEnvironment(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Could not reconnect environment")),
          description: thrownErrorMessage(error, messages) ?? messages(msg("Failed to reconnect.")),
        }),
      );
    }
  };
  const handleReconnectActiveEnvironmentStable = useStableCallback(
    handleReconnectActiveEnvironment,
  );
  const disconnectDelayElapsed = useEnvironmentDisconnectDelay(
    activeEnvironmentUnavailable && activeEnvironment ? activeEnvironment.environmentId : null,
  );
  const canDisconnectActiveEnvironment =
    disconnectDelayElapsed &&
    activeEnvironment !== null &&
    activeEnvironment.entry.target._tag !== "PrimaryConnectionTarget" &&
    !isDesktopLocalConnectionTarget(activeEnvironment.entry.target);
  const [disconnectingEnvironment, setDisconnectingEnvironment] = useState(false);
  const handleDisconnectActiveEnvironment = async (environmentId: EnvironmentId) => {
    setDisconnectingEnvironment(true);
    const pathname = router.latestLocation.pathname;
    const result = await setEnvironmentEnabled({ environmentId, enabled: false });
    setDisconnectingEnvironment(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: messages(msg("Could not disconnect server")),
            description:
              thrownErrorMessage(error, messages) ?? messages(msg("Failed to disconnect.")),
          }),
        );
      }
      return;
    }
    // The disconnect can outlast the user's stay on this thread; leave wherever they went since.
    // A thread pop-out is off the route, which shows another thread in the main window.
    if (!onRoute || router.latestLocation.pathname !== pathname) return;
    void navigate({ to: "/", replace: true });
  };
  const handleDisconnectActiveEnvironmentStable = useStableCallback(
    handleDisconnectActiveEnvironment,
  );
  const autoBalanceUpdateBanner = useAutoBalanceUpdateBanner(autoUpdateEnvironments);
  const versionMismatch = resolveServerConfigVersionMismatch(serverConfig, messages);
  const versionMismatchServerName =
    hasMultipleRegisteredEnvironments && activeThreadEnvironmentId !== null
      ? (activeEnvironment?.label ?? serverConfig?.environment.label ?? activeThreadEnvironmentId)
      : null;
  const versionMismatchServerLabel =
    versionMismatchServerName !== null
      ? gt`${{ environment: versionMismatchServerName }} server`
      : gt({ context: "noun, the T3 Code server" })`server`;
  const serverUpdateEnvironmentId = activeThreadEnvironmentId;
  const versionMismatchSelfUpdate = resolveServerSelfUpdateCapability(serverConfig);
  const versionMismatchInstallation = serverConfig?.environment.capabilities.serverInstallation;
  const versionMismatchDesktopAppUpdate = supportsDesktopAppUpdate(serverConfig);
  const serverUpdateState = useAtomValue(
    serverEnvironment.updateStateAtom(serverUpdateEnvironmentId),
  );
  const [dismissedServerUpdateState, setDismissedServerUpdateState] = useState<
    typeof serverUpdateState | null
  >(null);
  const serverUpdateFailureDismissed =
    serverUpdateState === dismissedServerUpdateState ||
    isServerUpdateFailureDismissed(serverUpdateState);
  return (() => {
    const items: ComposerBannerStackItem[] = [];
    const updateRunning = serverUpdateState.status === "running";
    const unavailableConnection = activeEnvironmentUnavailableState?.connection ?? null;
    const disconnectAction =
      canDisconnectActiveEnvironment && activeEnvironmentUnavailableState ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={disconnectingEnvironment}
          title={gt`Hide this server's threads. Switch it on again in Environments.`}
          onClick={() =>
            void handleDisconnectActiveEnvironmentStable(
              activeEnvironmentUnavailableState.environmentId,
            )
          }
        >
          <T>Disconnect server</T>
        </Button>
      ) : undefined;
    const environmentReconnecting =
      unavailableConnection !== null &&
      (unavailableConnection.phase === "connecting" ||
        unavailableConnection.phase === "reconnecting");
    const awaitingApproval = unavailableConnection?.awaitingApproval === true;
    const signInMissing = unavailableConnection?.signInMissing === true;
    const suppressUnavailableBanner =
      environmentReconnecting &&
      !awaitingApproval &&
      (updateRunning || !reconnectWarningGraceElapsed);
    const showUnavailableBanner =
      activeEnvironmentUnavailableState !== null &&
      unavailableConnection !== null &&
      !suppressUnavailableBanner;
    if (showUnavailableBanner) {
      items.push({
        id: `environment-unavailable:${activeEnvironmentUnavailableState.environmentId}`,
        variant: unavailableConnection.phase === "error" ? "error" : "warning",
        group: "environment",
        icon: <WifiOffIcon />,
        title: awaitingApproval
          ? gt`${{ environment: activeEnvironmentUnavailableState.label }} is waiting to approve this device`
          : signInMissing
            ? gt`T3 Connect sign-in did not load`
            : environmentReconnecting
              ? gt`${{ environment: activeEnvironmentUnavailableState.label }} is reconnecting`
              : gt`${{ environment: activeEnvironmentUnavailableState.label }} is offline`,
        description: awaitingApproval ? (
          (unavailableConnection.error ?? undefined)
        ) : signInMissing ? (
          gt`Reload to reconnect ${{ environment: activeEnvironmentUnavailableState.label }}.`
        ) : activeEnvironment ? (
          <ConnectionDiagnosisHeadline environment={activeEnvironment} />
        ) : undefined,
        // Actions are right-aligned, so the retry button stays last and stays mounted: Disconnect
        // appearing later or an attempt starting must never slide Disconnect under the cursor.
        actions: (
          <>
            {disconnectAction}
            <Button
              size="xs"
              variant="ghost"
              disabled={!signInMissing && unavailableConnection.phase === "connecting"}
              onClick={() =>
                signInMissing
                  ? retryClerkLoad()
                  : void handleReconnectActiveEnvironmentStable(
                      activeEnvironmentUnavailableState.environmentId,
                    )
              }
            >
              {signInMissing ? gt`Reload` : environmentReconnecting ? gt`Retry now` : gt`Reconnect`}
            </Button>
          </>
        ),
      });
    }
    // An available update is offered by the sidebar's update pill; the composer only shows one
    // that is running or failed, since either explains what this thread's server is doing.
    if (
      !automaticEnvironment &&
      serverUpdateEnvironmentId &&
      serverUpdateState.status !== "idle" &&
      !serverUpdateFailureDismissed
    ) {
      const updateFailed = serverUpdateState.status === "failed";
      items.push({
        id: `server-version:${serverUpdateEnvironmentId}`,
        variant: updateFailed ? "error" : "default",
        group: "environment",
        icon: <ComposerServerUpdateIcon status={serverUpdateState.status} />,
        title:
          versionMismatchServerName !== null
            ? updateFailed
              ? gt`Could not update ${{ environment: versionMismatchServerName }} server`
              : gt`Updating ${{ environment: versionMismatchServerName }} server`
            : updateFailed
              ? gt`Could not update server`
              : gt`Updating server`,
        description:
          serverUpdateState.status === "failed" ? (
            <ServerUpdateErrorText message={serverUpdateFailureText(serverUpdateState, messages)} />
          ) : (
            serverUpdateStageLabel(serverUpdateState.stage, messages)
          ),
        actions: !updateFailed ? (
          disconnectAction
        ) : !versionMismatch ||
          (versionMismatchSelfUpdate === "desktop-managed" &&
            !versionMismatchDesktopAppUpdate) ? undefined : (
          <ServerUpdateAction
            environmentId={serverUpdateEnvironmentId}
            serverLabel={versionMismatchServerLabel}
            selfUpdate={versionMismatchSelfUpdate}
            installation={versionMismatchInstallation}
            desktopAppUpdate={versionMismatchDesktopAppUpdate}
            targetVersion={versionMismatch.clientVersion}
            label={gt({ context: "verb, retries the server update" })`Retry`}
            variant="ghost"
          />
        ),
        ...(updateFailed
          ? {
              dismissLabel: gt`Dismiss update notice`,
              onDismiss: () => {
                dismissServerUpdateFailure(serverUpdateState);
                setDismissedServerUpdateState(serverUpdateState);
              },
            }
          : {}),
      });
    }
    if (autoBalanceUpdateBanner) items.push(autoBalanceUpdateBanner);
    if (
      resolvedDiscussionBackLink !== null &&
      discussionBackLink !== null &&
      sourceDiscussionTitle !== null
    ) {
      const canReviewNow = !discussionIsEnded || canUpdateSourceDiscussion;
      const stageStatus = threadStageReview?.status ?? null;
      const latestRunId = discussionBackLink.thread.latestRun?.runId ?? null;
      const stageReviewSupersededByManualReview =
        threadStageReview !== null &&
        (stageStatus === "failed" || stageStatus === "cancelled") &&
        resolvedDiscussionBackLink.detail !== null &&
        hasDiscussionReviewAfterFailedStageReview(
          resolvedDiscussionBackLink.detail.steps,
          discussionBackLink.thread.id,
          threadStageReview,
        );
      const showFailedStageReview =
        !stageReviewSupersededByManualReview &&
        !discussionBackLink.isWorking &&
        (stageReviewRerunPlan !== null ||
          (stageStatus === "failed" &&
            (threadStageReview?.implementationRunId === undefined ||
              latestRunId === null ||
              latestRunId === threadStageReview.implementationRunId ||
              (threadStageReview.settledRunId !== undefined &&
                latestRunId === threadStageReview.settledRunId))));

      if (threadStageReview && stageStatus === "armed") {
        const display = deriveDiscussionStageReviewDisplay({
          record: threadStageReview,
          resolve: messages,
        });
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}`,
          variant: "info",
          group: "attention",
          icon: <MessagesSquareIcon />,
          title: display.title,
          description: sourceDiscussionTitle,
          actions: (
            <>
              {canUpdateSourceDiscussion ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={cancellingStageReview}
                  onClick={() => void handleCancelStageReviewStable()}
                >
                  {display.stopActionLabel}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void handleOpenSourceDiscussionStable()}
              >
                <T context="verb, opens the source discussion">Open</T>
              </Button>
            </>
          ),
        });
      } else if (threadStageReview && stageStatus === "reviewing") {
        const display = deriveDiscussionStageReviewDisplay({
          record: threadStageReview,
          progress: threadStageReviewProgress,
          pendingApprovalCount: threadStageReviewPendingApprovalCount,
          resolve: messages,
        });
        const isApprovalWarning = display.tone === "warning";
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}`,
          variant: isApprovalWarning ? "warning" : "info",
          group: "attention",
          icon: isApprovalWarning ? <AlertTriangleIcon /> : <MessagesSquareIcon />,
          title: display.title,
          description: isApprovalWarning
            ? (display.description ?? sourceDiscussionTitle)
            : sourceDiscussionTitle,
          actions: (
            <>
              <Button
                size="xs"
                variant="default"
                onClick={() => void handleOpenStageReviewInDiscussionStable()}
              >
                <T>Open discussion</T>
              </Button>
              {canUpdateSourceDiscussion ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={cancellingStageReview}
                  onClick={() => void handleCancelStageReviewStable()}
                >
                  {display.stopActionLabel}
                </Button>
              ) : null}
            </>
          ),
        });
      } else if (threadStageReview && stageStatus === "awaiting_confirmation") {
        const display = deriveDiscussionStageReviewDisplay({
          record: threadStageReview,
          resolve: messages,
        });
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}`,
          variant: display.tone === "warning" ? "warning" : "default",
          group: "attention",
          icon: display.tone === "warning" ? <AlertTriangleIcon /> : <MessagesSquareIcon />,
          title: display.title,
          description: display.description ?? sourceDiscussionTitle,
          actions: (
            <Button
              size="xs"
              variant="default"
              onClick={() => void handleOpenStageReviewInDiscussionStable()}
            >
              <T>View review</T>
            </Button>
          ),
        });
      } else if (threadStageReview && showFailedStageReview) {
        const canRerunHere =
          stageReviewRerunPlan !== null &&
          canUpdateSourceDiscussion &&
          discussionBackLink.thread.archivedAt === null;
        const canRearmHere =
          !canRerunHere &&
          stageReviewRearmPlan !== null &&
          canStartSourceImplementation &&
          discussionBackLink.thread.archivedAt === null;
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}`,
          variant: "warning",
          group: "attention",
          icon: <AlertTriangleIcon />,
          title:
            stageReviewRerunPlan?.bannerTitle ??
            stageReviewRearmPlan?.bannerTitle ??
            gt`Auto-review skipped · ${{
              stage: formatDiscussionStageReviewStage(threadStageReview.stage, messages),
            }}`,
          description:
            stageReviewRerunPlan?.bannerDescription ??
            (threadStageReview.reasonCode !== undefined || threadStageReview.reason !== undefined
              ? formatDiscussionStageReviewReason(threadStageReview, messages)
              : sourceDiscussionTitle),
          actions: (
            <>
              {canRerunHere ? (
                <Button
                  size="xs"
                  variant="default"
                  disabled={rearmingStageReview}
                  onClick={() => void handleRerunStageReviewStable()}
                >
                  {stageReviewRerunPlan.actionLabel}
                </Button>
              ) : canRearmHere ? (
                <Button
                  size="xs"
                  variant="default"
                  disabled={rearmingStageReview}
                  onClick={() => void handleRearmStageReviewStable()}
                >
                  {stageReviewRearmPlan.actionLabel}
                </Button>
              ) : null}
              {canReviewNow ? (
                <Button
                  size="xs"
                  variant={canRerunHere || canRearmHere ? "outline" : "default"}
                  disabled={stagingDiscussionReview || !canUpdateSourceDiscussion}
                  onClick={() => void handleReviewInDiscussionStable()}
                >
                  {discussionIsEnded ? <T>Reopen & review</T> : <T>Review in discussion</T>}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void handleOpenSourceDiscussionStable()}
              >
                <T context="verb, opens the source discussion">Open</T>
              </Button>
            </>
          ),
        });
      } else if (
        stageReviewRearmPlan?.mode === "working_unarmed" &&
        canStartSourceImplementation &&
        discussionBackLink.thread.archivedAt === null
      ) {
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}:unarmed`,
          variant: "warning",
          group: "attention",
          icon: <AlertTriangleIcon />,
          title: stageReviewRearmPlan.bannerTitle,
          description: stageReviewRearmPlan.bannerDescription,
          actions: (
            <>
              <Button
                size="xs"
                variant="default"
                disabled={rearmingStageReview}
                onClick={() => void handleRearmStageReviewStable()}
              >
                {stageReviewRearmPlan.actionLabel}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void handleOpenSourceDiscussionStable()}
              >
                <T context="verb, opens the source discussion">Open</T>
              </Button>
            </>
          ),
        });
      } else {
        const canRearmCompleted =
          !discussionBackLink.isWorking &&
          stageReviewRearmPlan?.mode === "completed_after_failure" &&
          canStartSourceImplementation &&
          discussionBackLink.thread.archivedAt === null;
        items.push({
          id: `discussion-source:${resolvedDiscussionBackLink.environmentId}:${resolvedDiscussionBackLink.runId}:${discussionBackLink.thread.id}`,
          variant: "default",
          group: "attention",
          icon: <MessagesSquareIcon />,
          title: discussionBackLink.isWorking
            ? gt`From: ${{ title: sourceDiscussionTitle }}`
            : gt({ context: "implementation thread ready for review" })`Ready`,
          ...(!discussionBackLink.isWorking ? { description: sourceDiscussionTitle } : {}),
          actions: (
            <>
              {canReviewNow ? (
                <Button
                  size="xs"
                  variant={discussionBackLink.isWorking ? "outline" : "default"}
                  disabled={stagingDiscussionReview || !canUpdateSourceDiscussion}
                  onClick={() => void handleReviewInDiscussionStable()}
                >
                  {discussionIsEnded ? <T>Reopen & review</T> : <T>Review in discussion</T>}
                </Button>
              ) : null}
              {canRearmCompleted ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={rearmingStageReview}
                  onClick={() => void handleRearmStageReviewStable()}
                >
                  {stageReviewRearmPlan.actionLabel}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void handleOpenSourceDiscussionStable()}
              >
                <T context="verb, opens the source discussion">Open</T>
              </Button>
            </>
          ),
        });
      }
    }
    return items;
  })() as ComposerBannerStackItem[];
}
