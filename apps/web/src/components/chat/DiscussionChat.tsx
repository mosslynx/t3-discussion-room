import { useAtomValue } from "@effect/atom-react";
import { Link, useRouter } from "@tanstack/react-router";
import { discussionStepEnvironmentId } from "@t3tools/client-runtime/discussion";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { discussionChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DISCUSSION_WORKFLOW,
  isDiscussionArchived,
  isDiscussionPinned,
  resolveDiscussionRoster,
  type DiscussionAction,
} from "@t3tools/contracts/workflow";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowUpRightIcon,
  BotIcon,
  ChevronDownIcon,
  CopyIcon,
  FolderIcon,
  HashIcon,
  LinkIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { configuredHostedAppUrl } from "../../hostedPairing";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { readLocalApi } from "../../localApi";
import { hostRightPanel } from "../../rightPanelStore";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";

import {
  formatDiscussionSidebarKey,
  useClaimDiscussionSidebarSlot,
  useDiscussionSidebarSlot,
} from "../sidebar/discussionSidebarSlot";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { useSidebarMobile, useSidebarVisibility } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { DiscussionProps } from "./DiscussionButton";
import { DiscussionComposer } from "./DiscussionComposer";
import { DiscussionRoomSidebar } from "./DiscussionRoomSidebar";
import { DiscussionRounds } from "./DiscussionRounds";
import {
  discussionDisplayTitle,
  discussionSearchParamValue,
  recentDiscussions,
} from "./discussion.logic";
import {
  discussionHandoffDraftOwner,
  useDiscussionAutopilotController,
  useDiscussionImplementController,
} from "./discussionLoopState";

export function DiscussionTitle({
  environmentId,
  project,
  runId,
  onRunChange,
  onFind,
  findShortcutLabel,
}: Pick<DiscussionProps, "project" | "environmentId" | "onRunChange"> & {
  runId: string | null;
  onFind?: (() => void) | undefined;
  findShortcutLabel?: string | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const projectRecord = useProject(scopeProjectRef(environmentId, project));
  const workspacePath = projectRecord?.workspaceRoot ?? null;
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Failed to copy path`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      });
    },
  });
  const { copyToClipboard: copyDiscussionIdToClipboard } = useCopyToClipboard<{
    discussionId: string;
  }>({
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Failed to copy discussion ID`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      });
    },
  });
  const canUpdate = useAtomValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId));
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    reportFailure: false,
  });
  const [mutating, setMutating] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<{
    readonly runId: string;
    readonly originalTitle: string;
  } | null>(null);
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const implementController = useDiscussionImplementController(environmentId, runId);
  const autopilotController = useDiscussionAutopilotController(environmentId, runId);
  const recent = recentDiscussions(live.data?.runs ?? [], project);
  const activeRun = runId
    ? (recent.find((run) => run.runId === runId) ??
      live.data?.runs.find((run) => run.runId === runId) ??
      null)
    : null;
  const isRenaming = renaming !== null && activeRun !== null && renaming.runId === activeRun.runId;
  const title = activeRun?.title ?? gt`Multi-agent discussion`;
  const isEnded = activeRun !== null && activeRun.endedAt !== null;
  const isArchived = activeRun !== null && !isEnded && isDiscussionArchived(activeRun);
  const isPinned = activeRun !== null && !isEnded && !isArchived && isDiscussionPinned(activeRun);

  const runAction = async (
    action: DiscussionAction["action"],
    errorTitle: string,
  ): Promise<boolean> => {
    if (!activeRun || !canUpdate || mutating) return false;
    setMutating(true);
    const result = await updateDiscussion({
      environmentId,
      input: { runId: activeRun.runId, turn: 0, action },
    });
    setMutating(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: errorTitle,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        });
      }
      return false;
    }
    return true;
  };

  const startRename = () => {
    if (!activeRun || !canUpdate || mutating) return;
    renameCommittedRef.current = false;
    setMenuOpen(false);
    setRenaming({
      runId: activeRun.runId,
      originalTitle: discussionDisplayTitle(activeRun.title) || activeRun.title,
    });
  };

  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };

  const commitRename = async (rawTitle: string, originalTitle: string) => {
    setRenaming(null);
    if (!activeRun || !canUpdate || mutating) return;
    const trimmed = rawTitle.trim();
    if (trimmed.length === 0) {
      toastManager.add({ type: "warning", title: gt`Discussion title cannot be empty` });
      return;
    }
    if (trimmed === originalTitle.trim()) return;
    await runAction({ _tag: "rename", title: trimmed }, gt`Could not rename discussion`);
  };

  const handleTogglePin = async () => {
    if (!activeRun || isEnded) return;
    await runAction({ _tag: isPinned ? "unpin" : "pin" }, gt`Could not update pin state`);
  };

  const handleArchive = async () => {
    if (!activeRun || isEnded || isArchived) return;
    await runAction({ _tag: "archive" }, gt`Could not archive discussion`);
  };

  const handleUnarchive = async () => {
    if (!activeRun || isEnded || !isArchived) return;
    await runAction({ _tag: "unarchive" }, gt`Could not unarchive discussion`);
  };

  const handleReopen = async () => {
    if (!activeRun || !isEnded) return;
    await runAction({ _tag: "reopen" }, gt`Could not reopen discussion`);
  };

  const handleDelete = async () => {
    if (!activeRun || !canUpdate || mutating) return;
    const api = readLocalApi();
    if (confirmThreadDelete && api) {
      const displayTitle = discussionDisplayTitle(activeRun.title) || gt`Multi-agent discussion`;
      const confirmed = await api.dialogs
        .confirm(
          [
            gt`Delete discussion "${{ title: displayTitle }}"?`,
            gt`This permanently removes this discussion and its transcript.`,
          ].join("\n"),
          { variant: "destructive" },
        )
        .then(
          (ok) => ok,
          () => false,
        );
      if (!confirmed) return;
    }
    const deleted = await runAction({ _tag: "delete" }, gt`Could not delete discussion`);
    if (!deleted) return;
    discussionSidebarSlot?.setPeekedDiscussionKey(null);
    const currentTarget = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (currentTarget?.kind === "server") {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(currentTarget.threadRef),
        search: {},
        replace: true,
      });
    } else if (currentTarget?.kind === "draft") {
      void router.navigate({
        to: "/draft/$draftId",
        params: { draftId: currentTarget.draftId },
        search: {},
        replace: true,
      });
    }
  };

  if (isRenaming) {
    return (
      <input
        autoFocus
        dir="auto"
        aria-label={gt`Discussion title`}
        defaultValue={renaming.originalTitle}
        className="min-w-0 flex-1 rounded-sm bg-transparent px-1 text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
        onFocus={(event) => {
          const input = event.currentTarget;
          input.setSelectionRange(0, input.value.length, "backward");
          input.scrollLeft = 0;
        }}
        onBlur={(event) => {
          if (renameCommittedRef.current) return;
          renameCommittedRef.current = true;
          void commitRename(event.currentTarget.value, renaming.originalTitle);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            renameCommittedRef.current = true;
            const nextTitle = event.currentTarget.value;
            const originalTitle = renaming.originalTitle;
            closeRename();
            void commitRename(nextTitle, originalTitle);
          } else if (event.key === "Escape") {
            event.preventDefault();
            renameCommittedRef.current = true;
            closeRename();
          }
        }}
      />
    );
  }

  return (
    <Menu open={menuOpen} onOpenChange={setMenuOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  ref={titleButtonRef}
                  type="button"
                  className="flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-label={gt`Recent discussions`}
                  onDoubleClick={
                    canUpdate && activeRun && !mutating
                      ? (event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                            return;
                          }
                          if (
                            (event.target as HTMLElement).closest(
                              "[data-discussion-title-chevron]",
                            ) !== null
                          ) {
                            return;
                          }
                          event.preventDefault();
                          startRename();
                        }
                      : undefined
                  }
                />
              }
            />
          }
        >
          <span className="truncate" dir="auto">
            {discussionDisplayTitle(title)}
          </span>
          <ChevronDownIcon
            data-discussion-title-chevron
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </TooltipTrigger>
        <TooltipPopup>
          {replaceComposerContextReferences(title, (entry) => entry.label)}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="start">
        <MenuItem onClick={() => onRunChange(null)}>
          <PlusIcon />
          <T>New discussion</T>
        </MenuItem>
        {implementController?.handoff ? (
          <MenuItem onClick={implementController.handoff}>
            <MessageSquarePlusIcon />
            <T>Hand off to new discussion</T>
          </MenuItem>
        ) : null}
        {onFind ? (
          <MenuItem onClick={onFind}>
            <SearchIcon />
            <T>Find in discussion</T>
            {findShortcutLabel ? <MenuShortcut>{findShortcutLabel}</MenuShortcut> : null}
          </MenuItem>
        ) : null}
        {implementController?.canImplement ? (
          <MenuItem
            onClick={() => {
              setMenuOpen(false);
              implementController.openImplement();
            }}
          >
            <PlayIcon />
            {implementController.hasContinueTarget ? <T>Send revisions…</T> : <T>Implement…</T>}
          </MenuItem>
        ) : null}
        {autopilotController?.canConfigure ? (
          <MenuItem
            onClick={() => {
              setMenuOpen(false);
              autopilotController.openConfig();
            }}
          >
            <BotIcon />
            {autopilotController.canEditRule ? <T>Edit Autopilot rule…</T> : <T>Autopilot…</T>}
          </MenuItem>
        ) : null}
        {runId ? (
          <>
            <MenuItem render={<Link to="/workflows" search={{ env: environmentId, run: runId }} />}>
              <ArrowUpRightIcon />
              <T>Open run</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onClick={() =>
                void copyThreadReference(
                  discussionChipCopyTarget(
                    { environmentId, runId },
                    activeRun?.title ?? title,
                    configuredHostedAppUrl(),
                    m,
                  ),
                  { notifySuccess: true },
                )
              }
            >
              <LinkIcon />
              <T>Copy link</T>
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger>
                <CopyIcon />
                <T context="submenu of other things to copy">Copy other</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {workspacePath ? (
                  <MenuItem
                    onClick={() => copyPathToClipboard(workspacePath, { path: workspacePath })}
                  >
                    <FolderIcon />
                    <T context="copy the file path">Path</T>
                  </MenuItem>
                ) : null}
                <MenuItem
                  onClick={() => copyDiscussionIdToClipboard(runId, { discussionId: runId })}
                >
                  <HashIcon />
                  <T>Discussion ID</T>
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          </>
        ) : null}
        {canUpdate && activeRun ? (
          <>
            <MenuSeparator />
            <MenuItem disabled={mutating} onClick={startRename}>
              <PencilIcon />
              <T>Rename…</T>
            </MenuItem>
            {!isEnded ? (
              <MenuItem disabled={mutating} onClick={() => void handleTogglePin()}>
                {isPinned ? <PinOffIcon /> : <PinIcon />}
                {isPinned ? (
                  <T context="verb, unpin the discussion">Unpin</T>
                ) : (
                  <T context="verb, pin the discussion">Pin</T>
                )}
              </MenuItem>
            ) : null}
            {isEnded ? (
              <MenuItem disabled={mutating} onClick={() => void handleReopen()}>
                <RotateCcwIcon />
                <T context="verb, reopens an ended discussion">Reopen</T>
              </MenuItem>
            ) : isArchived ? (
              <MenuItem disabled={mutating} onClick={() => void handleUnarchive()}>
                <ArchiveRestoreIcon />
                <T context="verb, unarchives a discussion">Unarchive</T>
              </MenuItem>
            ) : (
              <MenuItem disabled={mutating} onClick={() => void handleArchive()}>
                <ArchiveIcon />
                <T context="verb, archives a sidebar discussion">Archive</T>
              </MenuItem>
            )}
            <MenuItem variant="destructive" disabled={mutating} onClick={() => void handleDelete()}>
              <Trash2Icon />
              {confirmThreadDelete ? (
                <T context="verb, delete the discussion">Delete…</T>
              ) : (
                <T context="verb, delete the discussion">Delete</T>
              )}
            </MenuItem>
          </>
        ) : null}
        {recent.length ? <MenuSeparator /> : null}
        {recent.map((run) => (
          <MenuItem key={run.runId} onClick={() => onRunChange(run.runId)}>
            <span dir="auto" className="max-w-64 truncate">
              {replaceComposerContextReferences(run.title, (entry) => entry.label)}
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export default function DiscussionChat(props: DiscussionProps) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    project,
    state: { runId },
    onRunChange,
  } = props;
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const sidebarVisible = useSidebarVisibility();
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    reportFailure: false,
  });
  const [mutatingLifecycle, setMutatingLifecycle] = useState(false);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const detail = useEnvironmentQuery(
    runId === null ? null : serverEnvironment.discussionRun({ environmentId, runId }),
  );
  const available = live.data?.workflows.some(
    (item) => item.name === DISCUSSION_WORKFLOW && item.version === 1,
  );
  const data = detail.data;
  const currentDiscussionKey = formatDiscussionSidebarKey(
    environmentId,
    discussionSearchParamValue(runId),
  );
  useClaimDiscussionSidebarSlot(currentDiscussionKey);
  const hostThreadRef = props.hostThreadRef ?? null;
  const hostedStepThreadsKey =
    hostThreadRef && data
      ? [
          ...new Set(
            data.steps.flatMap((step) => {
              if (!step.threadId) return [];
              const stepEnvId = discussionStepEnvironmentId(step.environmentId, environmentId);
              if (
                stepEnvId === hostThreadRef.environmentId &&
                step.threadId === hostThreadRef.threadId
              ) {
                return [];
              }
              return [scopedThreadKey(scopeThreadRef(stepEnvId, ThreadId.make(step.threadId)))];
            }),
          ),
        ]
          .toSorted()
          .join("\n")
      : "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes discussion member and summary step threads' file and browser opens to the active route's panel
  useEffect(() => {
    if (!hostThreadRef || !hostedStepThreadsKey) return;
    const cleanups = hostedStepThreadsKey.split("\n").flatMap((key) => {
      const ref = parseScopedThreadKey(key);
      return ref ? [hostRightPanel(ref, hostThreadRef)] : [];
    });
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [hostThreadRef, hostedStepThreadsKey]);
  const fallbackEnded = data ? data.run.endedAt !== null : false;
  const fallbackArchived = data ? !fallbackEnded && isDiscussionArchived(data.run) : false;
  const fallbackPaused = data ? !fallbackEnded && data.run.status === "paused" : false;
  const runFallbackLifecycleAction = async (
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
  const fallbackRoster = data?.discussion
    ? resolveDiscussionRoster(data.discussion.participants, data.steps)
    : null;
  const fallbackRoomSidebar =
    discussionSidebarSlot?.slotElement &&
    runId !== null &&
    (!data || data.discussion?.mode !== "chat")
      ? createPortal(
          <DiscussionRoomSidebar
            environmentId={environmentId}
            gitCwd={props.gitCwd ?? null}
            baseRef={data?.discussion?.baseRef ?? props.baseRef}
            workspace={props.workspaceHost}
            members={fallbackRoster?.participants ?? []}
            removedMembers={fallbackRoster?.removedMembers ?? []}
            selections={[]}
            providers={props.providers}
            visibleProviders={props.providers}
            options={new Map()}
            timeline={[]}
            discussionHistory={data?.discussionHistory}
            runStartedAt={data?.run.startedAt}
            runActive={data ? data.run.endedAt === null : false}
            isStarted={Boolean(data?.discussion)}
            visible={sidebarVisible}
            canEditModels={false}
            canManageMembers={false}
            audience={null}
            onViewAudience={() => {}}
            onBackToAllThreads={() =>
              discussionSidebarSlot.setPeekedDiscussionKey(currentDiscussionKey)
            }
            isArchived={fallbackArchived}
            isEnded={fallbackEnded}
            isPaused={fallbackPaused}
            mutatingLifecycle={mutatingLifecycle}
            onArchiveDiscussion={
              data && !fallbackEnded && !fallbackArchived
                ? () =>
                    void runFallbackLifecycleAction(
                      { _tag: "archive" },
                      gt`Could not archive discussion`,
                    )
                : undefined
            }
            onUnarchiveDiscussion={
              data && !fallbackEnded && fallbackArchived
                ? () =>
                    void runFallbackLifecycleAction(
                      { _tag: "unarchive" },
                      gt`Could not unarchive discussion`,
                    )
                : undefined
            }
            onReopenDiscussion={
              data && fallbackEnded && data.discussion?.mode === "chat"
                ? () =>
                    void runFallbackLifecycleAction(
                      { _tag: "reopen" },
                      gt`Could not reopen discussion`,
                    )
                : undefined
            }
            onCloseMobile={isMobile ? () => setOpenMobile(false) : undefined}
            loading={!data && !detail.error}
          />,
          discussionSidebarSlot.slotElement,
        )
      : null;
  return (
    <section
      aria-label={gt`Multi-agent discussion`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {live.error || detail.error ? (
        <div className="chat-composer-lane w-full shrink-0">
          <p
            role="alert"
            className="mx-auto w-full max-w-(--chat-content-max-width) text-sm text-destructive"
          >
            {live.error ?? detail.error}
          </p>
        </div>
      ) : null}
      {runId && !data ? (
        detail.error ? null : (
          <div className="chat-composer-lane w-full">
            <p role="status" className="mx-auto w-full max-w-(--chat-content-max-width) py-4">
              <T>Loading…</T>
            </p>
          </div>
        )
      ) : data && (!data.discussion || data.discussion.project !== project) ? (
        <div className="chat-composer-lane w-full">
          <p role="alert" className="mx-auto w-full max-w-(--chat-content-max-width) py-4">
            <T>This server doesn’t support discussions.</T>
          </p>
        </div>
      ) : data && data.discussion?.mode !== "chat" ? (
        <FileLinkOpenerContext value={openFileLinkFromChat}>
          <div className="chat-composer-lane flex min-h-0 w-full flex-1 flex-col">
            <div className="mx-auto flex min-h-0 w-full max-w-(--chat-content-max-width) flex-1 flex-col">
              <DiscussionRounds
                key={runId}
                data={data}
                environmentId={environmentId}
                gitCwd={props.gitCwd}
                hostThreadRef={hostThreadRef}
                onBack={() => onRunChange(null)}
              />
            </div>
          </div>
        </FileLinkOpenerContext>
      ) : (
        <FileLinkOpenerContext value={openFileLinkFromChat}>
          <DiscussionComposer
            key={props.state.handoff ? discussionHandoffDraftOwner(props.state.handoff) : runId}
            {...props}
            data={data}
            available={available}
            refresh={detail.refresh}
          />
        </FileLinkOpenerContext>
      )}
      {fallbackRoomSidebar}
    </section>
  );
}
