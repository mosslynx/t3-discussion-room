import { useAtomValue } from "@effect/atom-react";
import {
  canConfirmDiscussionWorktreeCleanup,
  isDiscussionImplementationVerifiedIncluded,
  type DiscussionWorktreeCleanupBlockReason,
  type VcsImplementationStatusItem,
} from "@t3tools/client-runtime/discussion";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, FolderMinusIcon, InfoIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentThreadRefs, readProjects, readThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { formatWorktreePathForDisplay } from "../../worktreeCleanup";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";

export interface DiscussionWorktreeCleanupTarget {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly projectCwd: string;
  readonly worktreePath: string;
  readonly branch: string | null;
  readonly isThreadActive: boolean;
  readonly initialStatus?: VcsImplementationStatusItem | null | undefined;
}

export interface DiscussionWorktreeCleanupDialogProps {
  readonly environmentId: EnvironmentId;
  readonly target: DiscussionWorktreeCleanupTarget;
  readonly onCleanedUp?: (() => void) | undefined;
  readonly onClose: () => void;
}

function describeCleanupBlock(
  reason: DiscussionWorktreeCleanupBlockReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "no_worktree":
      return gt`This worktree folder is already absent or unavailable.`;
    case "thread_active":
      return gt`This implementation thread is currently active. Wait for it to finish before cleaning up its worktree.`;
    case "merge_in_progress":
      return gt`A Git merge is currently in progress. Resolve or abort it before cleaning up the worktree.`;
    case "source_dirty":
      return gt`This worktree has uncommitted changes. Commit, stash, or discard them before cleaning up.`;
    case "detached_unreferenced_head":
      return gt`This worktree is on a detached HEAD commit that is not part of any local branch. Create a branch first so its commits are not orphaned when the worktree is removed.`;
    case "status_unknown":
      return gt`Could not verify whether this worktree is clean. Refresh status before cleaning up.`;
  }
}

export function DiscussionWorktreeCleanupDialog(props: DiscussionWorktreeCleanupDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const environment = useEnvironment(props.environmentId);
  const canRemoveWorktreeScope = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(props.environmentId),
  );
  const canOperateThreads = useAtomValue(
    serverEnvironment.updateDiscussion.permissionAtom(props.environmentId),
  );
  const canRemoveWorktree = canRemoveWorktreeScope && canOperateThreads;
  const removeWorktree = useAtomCommand(vcsEnvironment.removeWorktree, { reportFailure: false });
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });

  const statusQuery = useEnvironmentQuery(
    vcsEnvironment.implementationStatuses({
      environmentId: props.environmentId,
      input: {
        items: [
          {
            id: props.target.threadId,
            projectCwd: props.target.projectCwd,
            worktreePath: props.target.worktreePath,
            ...(props.target.branch !== null ? { branch: props.target.branch } : {}),
          },
        ],
        refresh: true,
      },
    }),
  );

  const shouldQueryOccupants = environment?.serverConfig?.shellThreadFamilies === true;
  const occupantsQuery = useEnvironmentQuery(
    shouldQueryOccupants
      ? orchestrationEnvironment.worktreeThreadIds({
          environmentId: props.environmentId,
          input: { worktreePath: props.target.worktreePath },
        })
      : null,
  );

  const [removing, setRemoving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const freshStatus = statusQuery.data?.items[0] ?? null;
  const effectiveStatus = freshStatus ?? props.target.initialStatus ?? null;
  const loadingStatus = effectiveStatus === null && statusQuery.isPending;

  const worktreePath = props.target.worktreePath;
  const localOverlapsProject = readProjects().some(
    (project) =>
      project.environmentId === props.environmentId &&
      isSameOrInsideProjectPath(worktreePath, project.workspaceRoot),
  );
  const localOverlapsOtherThread = readEnvironmentThreadRefs(props.environmentId).some((ref) => {
    if (ref.threadId === props.target.threadId) return false;
    const shell = readThreadShell(ref);
    return (
      shell !== null &&
      shell.worktreePath !== null &&
      isSameOrInsideProjectPath(worktreePath, shell.worktreePath)
    );
  });
  const serverOverlapsOtherThread =
    shouldQueryOccupants &&
    occupantsQuery.data !== null &&
    occupantsQuery.data.threadIds.some((threadId) => threadId !== props.target.threadId);
  const occupancyChecking = shouldQueryOccupants && occupantsQuery.isPending;
  const occupancyCheckFailed =
    shouldQueryOccupants && !occupantsQuery.isPending && occupantsQuery.error !== null;
  const occupiedByOther =
    localOverlapsProject || localOverlapsOtherThread || serverOverlapsOtherThread;

  const cleanupReadiness = canConfirmDiscussionWorktreeCleanup(effectiveStatus, {
    isThreadActive: props.target.isThreadActive,
  });
  const isDetachedUnreferencedHead =
    cleanupReadiness.blockReason === "detached_unreferenced_head" ||
    effectiveStatus?.headDetachedUnreferenced === true;
  const verifiedIncluded = isDiscussionImplementationVerifiedIncluded(effectiveStatus);
  const displayFolder = formatWorktreePathForDisplay(worktreePath);
  const branchName = isDetachedUnreferencedHead
    ? null
    : (effectiveStatus?.branch ?? props.target.branch);

  const blockingMessage = !canRemoveWorktree
    ? gt`This connection does not have permission to remove Git worktrees.`
    : occupiedByOther
      ? gt`Another thread or project checkout is using this worktree folder.`
      : occupancyCheckFailed
        ? gt`Could not verify whether another thread is using this worktree.`
        : !loadingStatus && !cleanupReadiness.allowed && cleanupReadiness.blockReason !== null
          ? describeCleanupBlock(cleanupReadiness.blockReason, gt)
          : null;

  const confirmDisabled =
    removing ||
    loadingStatus ||
    occupancyChecking ||
    !canRemoveWorktree ||
    occupiedByOther ||
    occupancyCheckFailed ||
    !cleanupReadiness.allowed;

  const handleRefresh = () => {
    if (removing) return;
    setErrorMessage(null);
    vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
    statusQuery.refresh();
    if (shouldQueryOccupants) {
      occupantsQuery.refresh();
    }
  };

  const handleConfirmCleanup = async () => {
    if (confirmDisabled) return;
    setRemoving(true);
    setErrorMessage(null);
    const result = await removeWorktree({
      environmentId: props.environmentId,
      input: {
        cwd: props.target.projectCwd,
        path: worktreePath,
        force: false,
        detachIdleThreadId: props.target.threadId,
      },
    });
    setRemoving(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setErrorMessage(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not remove worktree.`,
        );
      }
      return;
    }

    vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
    void refreshVcsStatus({
      environmentId: props.environmentId,
      input: { cwd: props.target.projectCwd, omitResult: true, localOnly: true },
    });
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Worktree removed`,
        description: branchName
          ? gt`Removed ${{ folder: displayFolder }}. Local branch ${{ branch: branchName }} was kept.`
          : gt`Removed ${{ folder: displayFolder }}. The local branch was kept.`,
      }),
    );
    props.onCleanedUp?.();
    props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !removing) props.onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Clean up worktree</T>
          </DialogTitle>
          <DialogDescription>
            {isDetachedUnreferencedHead ? (
              <T>
                This worktree for <Var>{props.target.label}</Var> cannot be removed yet because its
                detached HEAD commit is not saved on any local branch.
              </T>
            ) : (
              <T>
                Remove the worktree checkout for <Var>{props.target.label}</Var> while keeping the
                local Git branch intact.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="grid gap-3.5" data-discussion-worktree-cleanup-dialog="">
            <div className="grid gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono font-medium text-foreground">
                  {displayFolder}
                </span>
                <Button
                  size="micro"
                  variant="ghost-muted"
                  disabled={removing || statusQuery.isPending}
                  onClick={handleRefresh}
                >
                  <RefreshCwIcon aria-hidden />
                  <T context="verb, refreshes worktree status">Refresh</T>
                </Button>
              </div>
              <code className="wrap-anywhere font-mono text-2xs text-muted-foreground">
                {worktreePath}
              </code>
              {branchName ? (
                <p className="text-2xs text-muted-foreground">
                  <T>
                    Local branch kept:{" "}
                    <code className="font-mono text-foreground/85">
                      <Var>{branchName}</Var>
                    </code>
                  </T>
                </p>
              ) : null}
            </div>

            {loadingStatus || occupancyChecking ? (
              <p role="status" className="text-xs text-muted-foreground">
                <T>Checking worktree status and occupancy…</T>
              </p>
            ) : null}

            {blockingMessage ? (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-foreground"
              >
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <span>{blockingMessage}</span>
              </p>
            ) : null}

            {!verifiedIncluded && effectiveStatus !== null && blockingMessage === null ? (
              <p className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
                <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  <T>
                    Commits on this branch are not verified as included in the target branch yet.
                    Removing only the worktree keeps the local branch and its commits intact.
                  </T>
                </span>
              </p>
            ) : null}

            {!isDetachedUnreferencedHead ? (
              <p className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
                <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  {branchName ? (
                    <T>
                      This removes only the worktree folder from disk. The local branch{" "}
                      <code className="font-mono text-foreground/85">
                        <Var>{branchName}</Var>
                      </code>{" "}
                      and thread history are not deleted.
                    </T>
                  ) : (
                    <T>
                      This removes only the worktree folder from disk. Your local Git branch and
                      thread history are not deleted.
                    </T>
                  )}
                </span>
              </p>
            ) : null}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="ghost" disabled={removing} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            variant="destructive"
            disabled={confirmDisabled}
            onClick={() => void handleConfirmCleanup()}
          >
            <FolderMinusIcon aria-hidden />
            {removing ? gt`Removing worktree…` : gt`Remove worktree`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
