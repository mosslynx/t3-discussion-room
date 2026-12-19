import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DISCUSSION_WORKFLOW,
  ProjectId,
  isDiscussionArchived,
  resolveDiscussionRoster,
  resolveDiscussionSummaryModel,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { createPortal } from "react-dom";

import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  formatDiscussionSidebarKey,
  useClaimDiscussionSidebarSlot,
  useDiscussionSidebarSlot,
} from "../sidebar/discussionSidebarSlot";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  collectDiscussionPublicTurns,
  discussionRunProjectId,
  discussionTimeline,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionPublicTitle,
  type DiscussionJumpTarget,
  type DiscussionLinkableImplementation,
} from "./discussion.logic";
import {
  clearStagedDiscussionReview,
  rememberDiscussionImplementationSource,
  stageDiscussionAudience,
  stageDiscussionReviewAndOpen,
  useDiscussionImplementationShells,
} from "./discussionLoopState";
import { DiscussionRoomSidebar, type DiscussionWorkspaceHostProps } from "./DiscussionRoomSidebar";
import type { Audience } from "./DiscussionShare";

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
  } = props;
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const settings = useEnvironmentSettings(environmentId);
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    reportFailure: false,
  });
  const [mutatingLifecycle, setMutatingLifecycle] = useState(false);
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const data = detail.data;
  const detailProjectId = data
    ? (discussionRunProjectId(data.run) ??
      (data.discussion?.project &&
      !data.discussion.project.includes("/") &&
      !data.discussion.project.includes("\\")
        ? ProjectId.make(data.discussion.project)
        : null))
    : null;
  const isValidDiscussion =
    data !== null &&
    data.run.workflow === DISCUSSION_WORKFLOW &&
    data.discussion !== undefined &&
    (detailProjectId === null || detailProjectId === projectId);
  const isMissingOrInvalid = detail.error !== null || (detail.isSuccess && !isValidDiscussion);
  const isLoading = !data && !isMissingOrInvalid;
  const shouldClaimSlot = !isMissingOrInvalid && (isValidDiscussion || isLoading);
  const currentDiscussionKey = shouldClaimSlot
    ? formatDiscussionSidebarKey(environmentId, runId)
    : null;
  useClaimDiscussionSidebarSlot(currentDiscussionKey);

  const implementationThreadsById = useDiscussionImplementationShells(
    environmentId,
    isValidDiscussion ? data.steps : undefined,
    activeThreadId,
  );

  if (!shouldClaimSlot || !discussionSidebarSlot?.slotElement) {
    return null;
  }

  const input = isValidDiscussion ? data.discussion! : null;
  const roster = input && data ? resolveDiscussionRoster(input.participants, data.steps) : null;
  const members = roster?.participants ?? [];
  const removedMembers = roster?.removedMembers ?? [];
  const timeline = input && data ? discussionTimeline(input, data.steps) : [];
  const latest = timeline.at(-1)?.message;
  const selections: ReadonlyArray<ModelSelection> = roster
    ? roster.participants.map((participant, index) => {
        const latestModel = latest?.models[index];
        if (latestModel) {
          return {
            instanceId: participant.instanceId,
            model: latestModel.model,
            ...(latestModel.options ? { options: latestModel.options } : {}),
          };
        }
        return {
          instanceId: participant.instanceId,
          model: participant.model,
          ...(participant.options ? { options: participant.options } : {}),
        };
      })
    : [];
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
    steps: isValidDiscussion ? data.steps : [],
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
      loading={isLoading}
      implementations={linkableImplementations.implementations}
      onOpenImplementationThread={handleOpenImplementationThread}
      onOpenImplementationInAllThreads={handleOpenImplementationInAllThreads}
      onReviewImplementationThread={(item) => void handleReviewImplementationThread(item)}
    />,
    discussionSidebarSlot.slotElement,
  );
}
