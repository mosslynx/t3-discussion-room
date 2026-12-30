import {
  buildDiscussionHandoffSeed,
  type DiscussionHandoffSeed,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isDiscussionArchived,
  resolveDiscussionMemberModels,
  resolveDiscussionRoster,
  resolveDiscussionSummaryModel,
  WorkflowRequestError,
} from "@t3tools/contracts/workflow";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, isThreadRoutePathname } from "../../threadRoutes";
import {
  formatDiscussionSidebarKey,
  useClaimDiscussionSidebarSlot,
  useDiscussionSidebarSlot,
} from "../sidebar/discussionSidebarSlot";
import { useSidebarMobile, useSidebarVisibility } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  collectDiscussionPublicTurns,
  discussionTimeline,
  isDiscussionRoomDetailValidForThread,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionPublicTitle,
  selectDiscussionRoomSearchParam,
  type DiscussionJumpTarget,
  type DiscussionLinkableImplementation,
} from "./discussion.logic";
import {
  clearStagedDiscussionReview,
  forgetRememberedDiscussionImplementationSource,
  readRememberedDiscussionImplementationSource,
  rememberDiscussionImplementationSource,
  stageDiscussionAudience,
  stageDiscussionReviewAndOpen,
  unlinkDiscussionImplementation,
  useDiscussionImplementationShells,
} from "./discussionLoopState";
import { DiscussionRoomSidebar, type DiscussionWorkspaceHostProps } from "./DiscussionRoomSidebar";
import type { Audience } from "./DiscussionShare";

const isWorkflowRequestError = Schema.is(WorkflowRequestError);

export interface DiscussionRoomSidebarHostProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly activeThreadId: ThreadId;
  readonly runId: string;
  readonly gitCwd: string | null;
  readonly baseRef: string | null;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly workspaceHost: DiscussionWorkspaceHostProps | null;
  readonly hasWorkingTreeChanges: boolean;
  readonly handleNewThread: NewThreadHandler;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly onInvalidDiscussionRoom?: ((runId: string) => void) | undefined;
  readonly onHandoff?: ((seed: DiscussionHandoffSeed) => void) | undefined;
}

export function DiscussionRoomSidebarHost(props: DiscussionRoomSidebarHostProps) {
  const {
    environmentId,
    projectId,
    activeThreadId,
    runId,
    gitCwd,
    baseRef,
    providers,
    workspaceHost,
    hasWorkingTreeChanges,
    handleNewThread,
    onOpenProviderSetup,
    onInvalidDiscussionRoom,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const { deleteThread } = useThreadActions();
  const removingActiveThreadRef = useRef(false);
  const settings = useEnvironmentSettings(environmentId);
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const sidebarVisible = useSidebarVisibility();
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    reportFailure: false,
  });
  const [mutatingLifecycle, setMutatingLifecycle] = useState(false);
  const detail = useEnvironmentQuery(serverEnvironment.discussionRun({ environmentId, runId }));
  const data = detail.data;
  const { validDiscussion: isValidDiscussion, linkedThread: isThreadLinkedInDetail } =
    isDiscussionRoomDetailValidForThread({
      detail: data,
      projectId,
      activeThreadId,
    });
  const rememberedSource = readRememberedDiscussionImplementationSource(
    environmentId,
    activeThreadId,
  );
  const isRememberedMatch =
    rememberedSource !== null &&
    rememberedSource.environmentId === environmentId &&
    rememberedSource.projectId === projectId &&
    rememberedSource.runId === runId;
  // Only a definitive server refusal (WorkflowRequestError) or a settled non-matching/unlinked
  // payload invalidates the room; transient disconnects/timeouts keep ?discussionRoom= intact.
  const isDefinitiveFailure =
    detail.error !== null && !detail.isPending && isWorkflowRequestError(detail.failure);
  const hasTransientError =
    detail.error !== null && !detail.isPending && !isWorkflowRequestError(detail.failure);
  const isWaitingForFreshLink =
    isValidDiscussion &&
    !isThreadLinkedInDetail &&
    isRememberedMatch &&
    (detail.isPending || hasTransientError);
  const isMissingOrInvalid =
    isDefinitiveFailure ||
    (detail.isSuccess &&
      (!isValidDiscussion || (!isThreadLinkedInDetail && !isWaitingForFreshLink)));
  const isLoading = (!data || isWaitingForFreshLink) && !isMissingOrInvalid;
  const shouldClaimSlot =
    !isMissingOrInvalid && ((isValidDiscussion && isThreadLinkedInDetail) || isLoading);
  const currentDiscussionKey = shouldClaimSlot
    ? formatDiscussionSidebarKey(environmentId, runId)
    : null;
  useClaimDiscussionSidebarSlot(currentDiscussionKey);

  const cleanedInvalidRouteKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- strips stale or unlinked ?discussionRoom= from the active thread URL once workflowRun detail settles
  useEffect(() => {
    if (!isMissingOrInvalid || removingActiveThreadRef.current) {
      cleanedInvalidRouteKeyRef.current = null;
      return;
    }
    const routeKey = `${environmentId}\0${activeThreadId}\0${runId}`;
    if (cleanedInvalidRouteKeyRef.current === routeKey) return;
    cleanedInvalidRouteKeyRef.current = routeKey;
    forgetRememberedDiscussionImplementationSource(environmentId, activeThreadId, runId);
    discussionSidebarSlot?.setPeekedDiscussionKey(null);
    onInvalidDiscussionRoom?.(runId);
    const targetRef = scopeThreadRef(environmentId, activeThreadId);
    if (
      !isThreadRoutePathname(router.state.location.pathname, targetRef) ||
      selectDiscussionRoomSearchParam(router.state.location) !== runId
    ) {
      return;
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(targetRef),
      search: {},
      replace: true,
    });
  }, [
    activeThreadId,
    discussionSidebarSlot,
    environmentId,
    isMissingOrInvalid,
    onInvalidDiscussionRoom,
    router,
    runId,
  ]);

  const implementationThreadsById = useDiscussionImplementationShells(
    environmentId,
    isValidDiscussion && data !== null ? data.steps : undefined,
    activeThreadId,
  );

  if (!shouldClaimSlot || !discussionSidebarSlot?.slotElement) {
    return null;
  }

  const input = isValidDiscussion && data !== null ? (data.discussion ?? null) : null;
  const roster = input && data ? resolveDiscussionRoster(input.participants, data.steps) : null;
  const members = roster?.participants ?? [];
  const removedMembers = roster?.removedMembers ?? [];
  const timeline =
    input && data ? discussionTimeline(input, data.steps, data.discussionHistory) : [];
  const selections: ReadonlyArray<ModelSelection> =
    roster && data ? resolveDiscussionMemberModels(roster.participants, data.steps).selections : [];
  const visibleProviders = providers.filter(isProviderInstancePickerVisible);
  const readyProviders = providers.filter(isProviderInstancePickerReady);
  const options = new Map(
    readyProviders.map(
      (entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)] as const,
    ),
  );
  const pickerOptions = new Map(
    visibleProviders.map(
      (entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)] as const,
    ),
  );
  const summaryModel =
    input && data
      ? resolveDiscussionSummaryModel(input.summaryModel, data.steps).summaryModel
      : null;
  const linkableImplementations = resolveDiscussionLinkableImplementations({
    steps: isValidDiscussion && data !== null ? data.steps : [],
    threadsById: implementationThreadsById,
  });
  const ended = data !== null && data.run.endedAt !== null;
  const archived = data !== null && !ended && isDiscussionArchived(data.run);
  const paused = data !== null && !ended && data.run.status === "paused";
  const publicTurns = collectDiscussionPublicTurns(timeline, members.length);
  const publicDiscussionTitle = data
    ? resolveDiscussionPublicTitle({
        mode: input?.mode,
        runTitle: data.run.title,
        publicTurns,
        fallbackTitle: gt`Multi-agent discussion`,
        discussionHistory: data.discussionHistory,
      })
    : gt`Multi-agent discussion`;

  const runLifecycleAction = async (
    action:
      | { readonly _tag: "archive" }
      | { readonly _tag: "unarchive" }
      | { readonly _tag: "reopen" },
    errorTitle: string,
  ) => {
    if (!data || mutatingLifecycle) return;
    setMutatingLifecycle(true);
    const result = await updateDiscussion({
      environmentId,
      input: { runId: data.run.runId, turn: 0, action },
    });
    setMutatingLifecycle(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: errorTitle,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        });
      }
      return;
    }
    detail.refresh();
  };

  const handleHandoff = () => {
    if (!input || !roster) return;
    const latest = timeline.at(-1)?.message;
    props.onHandoff?.(
      buildDiscussionHandoffSeed({
        environmentId,
        projectId,
        runId,
        title: publicDiscussionTitle,
        activeMembers: roster.activeMembers,
        implementations: linkableImplementations,
        selections,
        summaryModel,
        runtimeMode: latest?.runtimeMode ?? input.runtimeMode ?? "approval-required",
        responseMode:
          latest?.visibility === "independent"
            ? "independent"
            : latest?.automatic
              ? "free"
              : "normal",
        followUps: latest?.followUps ?? 3,
        autoSummarize: latest?.autoSummarize === true || typeof latest?.autoSummarize === "number",
      }),
    );
  };

  const handleBackToAllThreads = () => {
    discussionSidebarSlot.setPeekedDiscussionKey(null);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, activeThreadId)),
      search: {},
    });
  };

  const handleViewAudience = (nextAudience: Audience) => {
    discussionSidebarSlot.setPeekedDiscussionKey(null);
    stageDiscussionAudience({
      environmentId,
      runId,
      audience: nextAudience,
    });
    if (nextAudience !== null) {
      clearStagedDiscussionReview(environmentId, runId);
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, activeThreadId)),
      search: { discussion: runId },
    });
  };

  const handleJumpToTarget = (target: DiscussionJumpTarget) => {
    discussionSidebarSlot.setPeekedDiscussionKey(null);
    stageDiscussionAudience({
      environmentId,
      runId,
      audience: target.audience,
      jumpTarget: target,
    });
    if (target.audience !== null) {
      clearStagedDiscussionReview(environmentId, runId);
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, activeThreadId)),
      search: { discussion: runId },
    });
  };

  const rememberImpl = (targetThreadId: ThreadId) => {
    const matched = linkableImplementations.implementations.find(
      (item) => item.link.threadId === targetThreadId,
    );
    rememberDiscussionImplementationSource({
      environmentId,
      projectId,
      threadId: targetThreadId,
      runId,
      title: publicDiscussionTitle,
      label: matched?.link.label ?? null,
    });
  };

  const handleOpenImplementationThread = (targetThreadId: ThreadId) => {
    if (targetThreadId === activeThreadId) return;
    rememberImpl(targetThreadId);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, targetThreadId)),
      search: { discussionRoom: runId },
    });
  };

  const handleOpenImplementationInAllThreads = (targetThreadId: ThreadId) => {
    discussionSidebarSlot.setPeekedDiscussionKey(null);
    rememberImpl(targetThreadId);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, targetThreadId)),
      search: {},
    });
  };

  const handleReviewImplementationThread = async (item: DiscussionLinkableImplementation) => {
    discussionSidebarSlot.setPeekedDiscussionKey(null);
    await stageDiscussionReviewAndOpen({
      environmentId,
      runId,
      threadId: item.link.threadId,
      discussionEnded: ended,
      dirty: item.link.threadId === activeThreadId ? hasWorkingTreeChanges : false,
      implementerLabel: item.link.label ?? null,
      branch: item.thread?.branch ?? null,
      projectId,
      router,
      handleNewThread,
      onReopened: detail.refresh,
    });
  };

  const handleUnlinkImplementationThread = async (item: DiscussionLinkableImplementation) => {
    const isActive = item.link.threadId === activeThreadId;
    if (isActive) removingActiveThreadRef.current = true;
    try {
      const unlinked = await unlinkDiscussionImplementation({
        environmentId,
        runId,
        threadId: item.link.threadId,
        onUnlinked: detail.refresh,
      });
      if (unlinked && isActive) {
        handleViewAudience(null);
      } else if (isActive) {
        removingActiveThreadRef.current = false;
      }
    } catch (error) {
      if (isActive) removingActiveThreadRef.current = false;
      throw error;
    }
  };

  const handleDeleteImplementationThread = async (item: DiscussionLinkableImplementation) => {
    const isActive = item.link.threadId === activeThreadId;
    if (isActive) removingActiveThreadRef.current = true;
    try {
      const deleted = await deleteThread(scopeThreadRef(environmentId, item.link.threadId), {
        onThreadDeleted: async () => {
          await unlinkDiscussionImplementation({
            environmentId,
            runId,
            threadId: item.link.threadId,
            onUnlinked: detail.refresh,
          });
        },
      });
      if (deleted._tag !== "Success" && isActive) {
        removingActiveThreadRef.current = false;
      }
    } catch (error) {
      if (isActive) removingActiveThreadRef.current = false;
      throw error;
    }
  };

  return createPortal(
    <DiscussionRoomSidebar
      environmentId={environmentId}
      gitCwd={gitCwd}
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
      onJumpToTarget={handleJumpToTarget}
      runActive={data !== null && !ended}
      isStarted={Boolean(input)}
      canEditModels={false}
      canManageMembers={false}
      summaryModel={summaryModel}
      canEditSummaryModel={false}
      audience={null}
      activeImplementationThreadId={activeThreadId}
      onViewAudience={handleViewAudience}
      onOpenProviderSetup={onOpenProviderSetup}
      onBackToAllThreads={handleBackToAllThreads}
      onHandoff={input && props.onHandoff ? handleHandoff : undefined}
      isArchived={archived}
      isEnded={ended}
      isPaused={paused}
      mutatingLifecycle={mutatingLifecycle}
      onArchiveDiscussion={
        data && !ended && !archived
          ? () => void runLifecycleAction({ _tag: "archive" }, gt`Could not archive discussion`)
          : undefined
      }
      onUnarchiveDiscussion={
        data && !ended && archived
          ? () => void runLifecycleAction({ _tag: "unarchive" }, gt`Could not unarchive discussion`)
          : undefined
      }
      onReopenDiscussion={
        data && ended
          ? () => void runLifecycleAction({ _tag: "reopen" }, gt`Could not reopen discussion`)
          : undefined
      }
      onCloseMobile={isMobile ? () => setOpenMobile(false) : undefined}
      visible={sidebarVisible}
      loading={isLoading}
      implementations={linkableImplementations.implementations}
      onOpenImplementationThread={handleOpenImplementationThread}
      onOpenImplementationInAllThreads={handleOpenImplementationInAllThreads}
      onReviewImplementationThread={(item) => void handleReviewImplementationThread(item)}
      onUnlinkImplementationThread={handleUnlinkImplementationThread}
      onDeleteImplementationThread={handleDeleteImplementationThread}
    />,
    discussionSidebarSlot.slotElement,
  );
}
