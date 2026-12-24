import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  canConfirmDiscussionImplementationMerge,
  isDiscussionImplementationStatusVerifiedCheckout,
  isDiscussionImplementationVerifiedIncluded,
  type DiscussionImplementationMergeBlockReason,
  type VcsImplementationStatusItem,
  type VcsMergeBranchFailureReason,
  type VcsMergeBranchResult,
} from "@t3tools/client-runtime/discussion";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  InfoIcon,
  MergeIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { useContext, useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { formatWorktreePathForDisplay } from "../../worktreeCleanup";
import { Badge } from "../ui/badge";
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

export interface DiscussionImplementationMergeTarget {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly projectCwd: string;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly compareTargetRef?: string | null | undefined;
  readonly initialStatus?: VcsImplementationStatusItem | null | undefined;
}

export interface DiscussionImplementationMergeDialogProps {
  readonly environmentId: EnvironmentId;
  readonly target: DiscussionImplementationMergeTarget;
  readonly onMerged?:
    | ((result: Extract<VcsMergeBranchResult, { readonly _tag: "merged" }>) => void)
    | undefined;
  readonly onClose: () => void;
}

type ConflictOutcome = Extract<VcsMergeBranchResult, { readonly _tag: "conflict" }>;
type BlockedOutcome = Extract<VcsMergeBranchResult, { readonly _tag: "blocked" }>;

const GIT_COMMIT_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

function shortOid(oid: string | null | undefined): string | null {
  const trimmed = oid?.trim();
  return trimmed ? trimmed.slice(0, 7) : null;
}

function formatRefLabel(refName: string | null | undefined): string | null {
  const trimmed = refName?.trim();
  if (!trimmed) return null;
  return GIT_COMMIT_OID_PATTERN.test(trimmed) ? trimmed.slice(0, 7) : trimmed;
}

function isConflictSupersededByStatus(
  status: VcsImplementationStatusItem | null,
  conflict: ConflictOutcome,
): boolean {
  return (
    status !== null &&
    isDiscussionImplementationStatusVerifiedCheckout(status) &&
    (!status.mergeInProgress ||
      status.activeMergeOperationId !== conflict.operationId ||
      status.targetCheckoutPath !== conflict.targetCheckoutPath)
  );
}

function readLiveAmbientStatusSnapshot(
  result: AsyncResult.AsyncResult<
    { readonly items: ReadonlyArray<VcsImplementationStatusItem> },
    unknown
  >,
): {
  readonly data: { readonly items: ReadonlyArray<VcsImplementationStatusItem> } | null;
  readonly updatedAt: number;
} {
  const data = AsyncResult.getOrElse(result, () => null);
  const updatedAt =
    result._tag === "Success"
      ? result.timestamp
      : result._tag === "Failure"
        ? (Option.getOrNull(result.previousSuccess)?.timestamp ?? 0)
        : 0;
  return { data, updatedAt };
}

function describeMergeReadinessBlock(
  reason: DiscussionImplementationMergeBlockReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "source_dirty":
      return gt`The implementation worktree has uncommitted changes. Commit or stash them before merging.`;
    case "target_dirty":
      return gt`The target checkout has uncommitted changes. Commit or stash them before merging.`;
    case "same_branch":
      return gt`The implementation branch and target branch are the same branch.`;
    case "branch_unavailable":
      return gt`Could not resolve the implementation branch or its latest commit.`;
    case "target_unavailable":
      return gt`Could not resolve the target branch checkout in this repository.`;
    case "target_not_checked_out":
      return gt`The target branch is not currently checked out in the target workspace.`;
    case "operation_in_progress":
      return gt`A Git merge or other repository operation is already in progress in the target checkout.`;
    case "status_unavailable":
      return gt`Git status could not be verified. Refresh status before merging.`;
  }
}

function describeServerMergeBlock(
  reason: VcsMergeBranchFailureReason,
  detail: string,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "source_oid_drift":
      return gt`The implementation branch moved to a newer commit since you opened this dialog. Review the updated commits and confirm again.`;
    case "target_oid_drift":
      return gt`The target branch moved to a newer commit since you opened this dialog. Review the updated commits and confirm again.`;
    case "source_dirty":
      return gt`The implementation worktree has uncommitted changes. Commit or stash them before merging.`;
    case "target_dirty":
      return gt`The target checkout has uncommitted changes. Commit or stash them before merging.`;
    case "target_not_checked_out":
      return gt`The target branch is no longer checked out in the target workspace.`;
    case "target_checked_out_elsewhere":
      return gt`The target branch is checked out in another worktree. Switch or merge from that checkout instead.`;
    case "operation_in_progress":
      return gt`A Git operation is already in progress in the target checkout.`;
    case "checkout_busy":
      return gt`Another Git operation is running on this checkout. Wait for it to finish and try again.`;
    case "operation_mismatch":
      return gt`This merge conflict was started by a different operation and cannot be aborted from here.`;
    case "merge_not_in_progress":
      return gt`There is no merge in progress to abort.`;
    case "same_branch":
      return gt`The implementation branch and target branch are the same branch.`;
    case "repo_mismatch":
      return gt`The implementation worktree does not belong to the same Git repository as the target checkout.`;
    case "untrusted_workspace":
      return gt`This workspace is not authorized for local Git merges.`;
    case "not_a_repository":
      return gt`The target path is not a Git repository.`;
    case "source_ref_not_found":
      return gt`The implementation branch could not be found in this repository.`;
    case "target_ref_not_found":
      return gt`The target branch could not be found in this repository.`;
    case "merge_failed":
    case "abort_failed":
      return detail;
  }
}

export function DiscussionImplementationMergeDialog(
  props: DiscussionImplementationMergeDialogProps,
) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const canMerge = useAtomValue(vcsEnvironment.mergeBranch.permissionAtom(props.environmentId));
  const canAbort = useAtomValue(vcsEnvironment.abortMerge.permissionAtom(props.environmentId));
  const runMergeBranch = useAtomCommand(vcsEnvironment.mergeBranch, { reportFailure: false });
  const runAbortMerge = useAtomCommand(vcsEnvironment.abortMerge, { reportFailure: false });
  const readImplementationStatuses = useAtomCommand(vcsEnvironment.readImplementationStatuses, {
    reportFailure: false,
  });

  const statusQueryItem = {
    id: props.target.threadId,
    projectCwd: props.target.projectCwd,
    ...(props.target.worktreePath !== null ? { worktreePath: props.target.worktreePath } : {}),
    ...(props.target.branch !== null ? { branch: props.target.branch } : {}),
    ...(props.target.compareTargetRef ? { compareTargetRef: props.target.compareTargetRef } : {}),
  };

  const statusQueryAtom = vcsEnvironment.implementationStatuses({
    environmentId: props.environmentId,
    input: {
      items: [statusQueryItem],
      refresh: true,
    },
  });
  const statusQuery = useEnvironmentQuery(statusQueryAtom);

  const [conflictState, setConflictState] = useState<{
    readonly outcome: ConflictOutcome;
    readonly baselineStatusData: typeof statusQuery.data;
    readonly baselineUpdatedAt: number;
    readonly createdAtEpoch: number;
  } | null>(null);
  const [preservedConflictStatus, setPreservedConflictStatus] =
    useState<VcsImplementationStatusItem | null>(() =>
      props.target.initialStatus != null &&
      isDiscussionImplementationStatusVerifiedCheckout(props.target.initialStatus) &&
      props.target.initialStatus.mergeInProgress
        ? props.target.initialStatus
        : null,
    );
  const [unverifiedProbeState, setUnverifiedProbeState] = useState<{
    readonly observedStatus: VcsImplementationStatusItem | null;
    readonly baselineStatusData: typeof statusQuery.data;
    readonly baselineUpdatedAt: number;
    readonly createdAtEpoch: number;
  } | null>(null);
  const [manualStatusState, setManualStatusState] = useState<{
    readonly item: VcsImplementationStatusItem;
    readonly ambientDataAtCapture: typeof statusQuery.data;
    readonly ambientUpdatedAtAtCapture: number;
    readonly epoch: number;
  } | null>(null);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [refreshingManual, setRefreshingManual] = useState(false);
  const mutatingRef = useRef(false);
  const refreshingManualRef = useRef(false);
  const requestGenerationRef = useRef(0);
  const activeRefreshGenerationRef = useRef(0);
  const [blockedOutcome, setBlockedOutcome] = useState<BlockedOutcome | null>(null);
  const [confirmingAbort, setConfirmingAbort] = useState<{
    readonly targetCheckoutPath: string;
    readonly operationId: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const unverifiedStatusCopy = gt`Git status could not be verified. Refresh status before merging.`;
  const ambientFreshStatus =
    !statusQuery.isPending && statusQuery.isSuccess ? (statusQuery.data?.items[0] ?? null) : null;
  const manualStatusSuperseded =
    manualStatusState !== null &&
    !statusQuery.isPending &&
    statusQuery.isSuccess &&
    statusQuery.data !== null &&
    (statusQuery.data !== manualStatusState.ambientDataAtCapture ||
      statusQuery.dataUpdatedAt !== manualStatusState.ambientUpdatedAtAtCapture);
  const activeManualStatusState = manualStatusSuperseded ? null : manualStatusState;
  const rawFreshStatus =
    activeManualStatusState !== null ? activeManualStatusState.item : ambientFreshStatus;

  const hasFreshPostConflictStatus =
    conflictState !== null &&
    ((activeManualStatusState !== null &&
      activeManualStatusState.epoch > conflictState.createdAtEpoch) ||
      (!statusQuery.isPending &&
        statusQuery.isSuccess &&
        statusQuery.data !== null &&
        (statusQuery.data !== conflictState.baselineStatusData ||
          statusQuery.dataUpdatedAt !== conflictState.baselineUpdatedAt)));
  const conflictSupersededByFreshStatus =
    hasFreshPostConflictStatus &&
    isConflictSupersededByStatus(rawFreshStatus, conflictState.outcome);

  const rawFreshVerified =
    rawFreshStatus !== null && isDiscussionImplementationStatusVerifiedCheckout(rawFreshStatus);
  const rawFreshUnverified = rawFreshStatus !== null && !rawFreshVerified;
  const nextPreservedConflictStatus: VcsImplementationStatusItem | null =
    conflictState !== null && !conflictSupersededByFreshStatus
      ? preservedConflictStatus
      : rawFreshVerified
        ? rawFreshStatus.mergeInProgress
          ? rawFreshStatus
          : null
        : preservedConflictStatus;
  const effectiveStatus = rawFreshVerified
    ? rawFreshStatus
    : nextPreservedConflictStatus !== null
      ? nextPreservedConflictStatus
      : (rawFreshStatus ?? props.target.initialStatus ?? null);
  const loadingInitialStatus = effectiveStatus === null && statusQuery.isPending;

  if (manualStatusSuperseded) {
    setManualStatusState(null);
  }
  if (conflictSupersededByFreshStatus) {
    setConflictState(null);
    setConfirmingAbort(null);
  }
  if (preservedConflictStatus !== nextPreservedConflictStatus) {
    setPreservedConflictStatus(nextPreservedConflictStatus);
  }
  const unverifiedProbeInConflict =
    rawFreshUnverified &&
    ((conflictState !== null && hasFreshPostConflictStatus) ||
      nextPreservedConflictStatus !== null);
  const hasVerifiedStatusAfterUnverifiedProbe =
    unverifiedProbeState !== null &&
    rawFreshVerified &&
    ((activeManualStatusState !== null &&
      activeManualStatusState.epoch > unverifiedProbeState.createdAtEpoch) ||
      (!statusQuery.isPending &&
        statusQuery.isSuccess &&
        statusQuery.data !== null &&
        (statusQuery.data !== unverifiedProbeState.baselineStatusData ||
          statusQuery.dataUpdatedAt !== unverifiedProbeState.baselineUpdatedAt)));
  if (
    unverifiedProbeInConflict &&
    (unverifiedProbeState === null ||
      unverifiedProbeState.observedStatus !== rawFreshStatus ||
      (!statusQuery.isPending &&
        statusQuery.isSuccess &&
        statusQuery.dataUpdatedAt !== unverifiedProbeState.baselineUpdatedAt))
  ) {
    setUnverifiedProbeState({
      observedStatus: rawFreshStatus,
      baselineStatusData: statusQuery.data,
      baselineUpdatedAt: statusQuery.dataUpdatedAt,
      createdAtEpoch: refreshEpoch,
    });
    setConfirmingAbort(null);
    setErrorMessage(unverifiedStatusCopy);
  } else if (hasVerifiedStatusAfterUnverifiedProbe) {
    setUnverifiedProbeState(null);
    if (errorMessage === unverifiedStatusCopy) {
      setErrorMessage(null);
    }
  } else if (
    !unverifiedProbeInConflict &&
    statusQuery.isPending &&
    unverifiedProbeState?.observedStatus != null
  ) {
    setUnverifiedProbeState({
      ...unverifiedProbeState,
      observedStatus: null,
    });
  }
  const conflictOutcome = conflictSupersededByFreshStatus ? null : (conflictState?.outcome ?? null);

  const readiness = canConfirmDiscussionImplementationMerge(effectiveStatus);
  const alreadyIncluded = isDiscussionImplementationVerifiedIncluded(effectiveStatus);

  const inConflictMode = conflictOutcome !== null || effectiveStatus?.mergeInProgress === true;
  const activeAbortOperationId =
    conflictOutcome?.operationId ?? effectiveStatus?.activeMergeOperationId ?? null;
  const abortTargetCwd =
    conflictOutcome?.targetCheckoutPath ??
    effectiveStatus?.targetCheckoutPath ??
    props.target.projectCwd;

  const abortConfirmationMatchesActive =
    confirmingAbort !== null &&
    inConflictMode &&
    activeAbortOperationId !== null &&
    confirmingAbort.operationId === activeAbortOperationId &&
    confirmingAbort.targetCheckoutPath === abortTargetCwd;
  if (confirmingAbort !== null && !abortConfirmationMatchesActive) {
    setConfirmingAbort(null);
  }
  const activeAbortConfirmation = abortConfirmationMatchesActive ? confirmingAbort : null;

  const displaySourceBranch =
    conflictOutcome?.sourceRef ??
    readiness.sourceRef ??
    effectiveStatus?.branch ??
    props.target.branch;
  const displaySourceOid = shortOid(
    conflictOutcome?.sourceOid ?? readiness.sourceOid ?? effectiveStatus?.sourceOid,
  );
  const displayTargetBranch =
    conflictOutcome?.targetRef ??
    readiness.targetRef ??
    effectiveStatus?.targetBranch ??
    formatRefLabel(effectiveStatus?.compareTarget?.refName) ??
    null;
  const compareTargetLabel =
    formatRefLabel(effectiveStatus?.compareTarget?.refName) ??
    formatRefLabel(effectiveStatus?.compareTarget?.oid) ??
    displayTargetBranch;
  const displayTargetOid = shortOid(
    conflictOutcome?.targetOid ??
      readiness.targetOid ??
      effectiveStatus?.targetBranchOid ??
      effectiveStatus?.compareTarget?.oid,
  );
  const displayTargetCheckout =
    conflictOutcome?.targetCheckoutPath ??
    readiness.targetCheckoutPath ??
    effectiveStatus?.targetCheckoutPath ??
    props.target.projectCwd;

  const busy = submitting || aborting;

  const handleRefreshStatus = async () => {
    if (busy || refreshingManual || mutatingRef.current || refreshingManualRef.current) return;
    const requestGeneration = ++requestGenerationRef.current;
    activeRefreshGenerationRef.current = requestGeneration;
    refreshingManualRef.current = true;
    setBlockedOutcome(null);
    setErrorMessage(null);
    setRefreshingManual(true);
    vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
    statusQuery.refresh();
    let refreshed: Awaited<ReturnType<typeof readImplementationStatuses>>;
    try {
      refreshed = await readImplementationStatuses({
        environmentId: props.environmentId,
        input: {
          items: [statusQueryItem],
          refresh: true,
        },
      });
    } finally {
      if (activeRefreshGenerationRef.current === requestGeneration) {
        refreshingManualRef.current = false;
        setRefreshingManual(false);
      }
    }
    if (requestGenerationRef.current !== requestGeneration) {
      return;
    }
    if (refreshed._tag !== "Success") {
      if (!isAtomCommandInterrupted(refreshed)) {
        setErrorMessage(
          thrownErrorMessage(squashAtomCommandFailure(refreshed), m) ?? unverifiedStatusCopy,
        );
      }
      return;
    }
    const nextStatus = refreshed.value.items[0] ?? null;
    if (nextStatus === null) return;
    const liveResult = registry.get(statusQueryAtom);
    const liveAmbient = readLiveAmbientStatusSnapshot(liveResult);
    const liveAmbientItem =
      !liveResult.waiting && AsyncResult.isSuccess(liveResult)
        ? (liveAmbient.data?.items[0] ?? null)
        : null;
    const liveAmbientInConflict =
      liveAmbientItem !== null &&
      isDiscussionImplementationStatusVerifiedCheckout(liveAmbientItem) &&
      liveAmbientItem.mergeInProgress;
    if (!isDiscussionImplementationStatusVerifiedCheckout(nextStatus)) {
      setConfirmingAbort(null);
      if (conflictState !== null || nextPreservedConflictStatus !== null || liveAmbientInConflict) {
        setUnverifiedProbeState({
          observedStatus: null,
          baselineStatusData: liveAmbient.data,
          baselineUpdatedAt: liveAmbient.updatedAt,
          createdAtEpoch: refreshEpoch,
        });
        setErrorMessage(unverifiedStatusCopy);
      } else {
        const nextEpoch = refreshEpoch + 1;
        setRefreshEpoch(nextEpoch);
        setManualStatusState({
          item: nextStatus,
          ambientDataAtCapture: liveAmbient.data,
          ambientUpdatedAtAtCapture: liveAmbient.updatedAt,
          epoch: nextEpoch,
        });
      }
      return;
    }
    setUnverifiedProbeState(null);
    const nextEpoch = refreshEpoch + 1;
    setRefreshEpoch(nextEpoch);
    setManualStatusState({
      item: nextStatus,
      ambientDataAtCapture: liveAmbient.data,
      ambientUpdatedAtAtCapture: liveAmbient.updatedAt,
      epoch: nextEpoch,
    });
    const supersededConflict =
      conflictState !== null && isConflictSupersededByStatus(nextStatus, conflictState.outcome);
    if (conflictState === null || supersededConflict) {
      setPreservedConflictStatus(nextStatus.mergeInProgress ? nextStatus : null);
    }
    if (supersededConflict) {
      setConflictState(null);
      setConfirmingAbort(null);
    } else if (
      confirmingAbort !== null &&
      (!nextStatus.mergeInProgress ||
        nextStatus.activeMergeOperationId !== confirmingAbort.operationId ||
        nextStatus.targetCheckoutPath !== confirmingAbort.targetCheckoutPath)
    ) {
      setConfirmingAbort(null);
    }
  };

  const handleConfirmMerge = async () => {
    if (busy || refreshingManual || mutatingRef.current || !canMerge || !readiness.allowed) return;
    if (
      !readiness.targetCheckoutPath ||
      !readiness.sourceRef ||
      !readiness.targetRef ||
      !readiness.sourceOid ||
      !readiness.targetOid
    ) {
      return;
    }

    mutatingRef.current = true;
    requestGenerationRef.current += 1;
    setSubmitting(true);
    setErrorMessage(null);
    setBlockedOutcome(null);

    const operationId = randomUUID();
    let result: Awaited<ReturnType<typeof runMergeBranch>>;
    try {
      result = await runMergeBranch({
        environmentId: props.environmentId,
        input: {
          cwd: readiness.targetCheckoutPath,
          ...(effectiveStatus?.worktreePresent === true && props.target.worktreePath !== null
            ? { sourceWorktreePath: props.target.worktreePath }
            : {}),
          sourceRef: readiness.sourceRef,
          targetRef: readiness.targetRef,
          expectedSourceOid: readiness.sourceOid,
          expectedTargetOid: readiness.targetOid,
          operationId,
        },
      });
    } finally {
      mutatingRef.current = false;
      setSubmitting(false);
    }

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setErrorMessage(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not merge branch.`,
        );
      }
      return;
    }

    const value = result.value;
    if (value._tag === "merged") {
      vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
      const toastDescription =
        value.strategy === "already_up_to_date"
          ? gt`${{ source: value.sourceRef }} is already included in ${{ target: value.targetRef }}.`
          : value.strategy === "fast_forward"
            ? gt`Fast-forwarded ${{ target: value.targetRef }} to ${{ source: value.sourceRef }}.`
            : gt`Merged ${{ source: value.sourceRef }} into ${{ target: value.targetRef }} locally.`;
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title:
            value.strategy === "already_up_to_date"
              ? gt`Already up to date`
              : gt`Merged into ${{ target: value.targetRef }}`,
          description: toastDescription,
        }),
      );
      props.onMerged?.(value);
      props.onClose();
      return;
    }

    if (value._tag === "conflict") {
      requestGenerationRef.current += 1;
      const liveAmbient = readLiveAmbientStatusSnapshot(registry.get(statusQueryAtom));
      setManualStatusState(null);
      setConflictState({
        outcome: value,
        baselineStatusData: liveAmbient.data,
        baselineUpdatedAt: liveAmbient.updatedAt,
        createdAtEpoch: refreshEpoch,
      });
      setConfirmingAbort(null);
      vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
      statusQuery.refresh();
      return;
    }

    requestGenerationRef.current += 1;
    setBlockedOutcome(value);
    vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
    statusQuery.refresh();
  };

  const handleConfirmAbort = async (confirmed: {
    readonly targetCheckoutPath: string;
    readonly operationId: string;
  }) => {
    if (busy || refreshingManual || mutatingRef.current) return;
    if (
      !canAbort ||
      activeAbortOperationId === null ||
      confirmed.operationId !== activeAbortOperationId ||
      confirmed.targetCheckoutPath !== abortTargetCwd
    ) {
      setConfirmingAbort(null);
      return;
    }
    mutatingRef.current = true;
    requestGenerationRef.current += 1;
    setAborting(true);
    setErrorMessage(null);
    let result: Awaited<ReturnType<typeof runAbortMerge>>;
    try {
      result = await runAbortMerge({
        environmentId: props.environmentId,
        input: {
          cwd: confirmed.targetCheckoutPath,
          operationId: confirmed.operationId,
        },
      });
    } finally {
      mutatingRef.current = false;
      setAborting(false);
    }

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setErrorMessage(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not abort merge.`,
        );
      }
      return;
    }

    requestGenerationRef.current += 1;
    const value = result.value;
    if (value._tag === "aborted") {
      vcsEnvironment.invalidateImplementationStatuses(appAtomRegistry, props.environmentId);
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt`Merge aborted`,
          description: gt`Restored ${{ path: formatWorktreePathForDisplay(value.targetCheckoutPath) }} to its pre-merge state.`,
        }),
      );
      setConflictState(null);
      setPreservedConflictStatus(null);
      setConfirmingAbort(null);
      statusQuery.refresh();
      props.onClose();
      return;
    }

    setConfirmingAbort(null);
    setErrorMessage(describeServerMergeBlock(value.reason, value.detail, gt));
    statusQuery.refresh();
  };

  const readinessBlockMessage =
    !inConflictMode && !loadingInitialStatus && !readiness.allowed && readiness.blockReason !== null
      ? describeMergeReadinessBlock(readiness.blockReason, gt)
      : null;

  const confirmDisabled =
    busy ||
    refreshingManual ||
    loadingInitialStatus ||
    !canMerge ||
    !readiness.allowed ||
    inConflictMode;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {inConflictMode ? (
              <T>Merge stopped with conflicts</T>
            ) : (
              <T>Merge implementation branch</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {inConflictMode ? (
              <T>
                The merge conflict is preserved in the target checkout so you can resolve it
                manually or abort the merge.
              </T>
            ) : (
              <T>
                Review the local source and target commits for <Var>{props.target.label}</Var>{" "}
                before merging.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="grid gap-3.5" data-discussion-merge-dialog="">
            <div className="grid gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex min-w-0 items-center gap-1 font-mono font-medium text-foreground">
                  <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{displaySourceBranch ?? gt`Unknown branch`}</span>
                </span>
                {displaySourceOid ? (
                  <Badge size="sm" variant="secondary">
                    <span className="font-mono">{displaySourceOid}</span>
                  </Badge>
                ) : null}
                <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="inline-flex min-w-0 items-center gap-1 font-mono font-medium text-foreground">
                  <span className="truncate">{displayTargetBranch ?? gt`Unknown target`}</span>
                </span>
                {displayTargetOid ? (
                  <Badge size="sm" variant="secondary">
                    <span className="font-mono">{displayTargetOid}</span>
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span className="min-w-0 truncate">
                  <T>
                    Target checkout:{" "}
                    <code className="font-mono text-foreground/85">
                      <Var>{formatWorktreePathForDisplay(displayTargetCheckout)}</Var>
                    </code>
                  </T>
                </span>
                <Button
                  size="micro"
                  variant="ghost-muted"
                  disabled={busy || refreshingManual || statusQuery.isPending}
                  onClick={() => void handleRefreshStatus()}
                >
                  <RefreshCwIcon aria-hidden />
                  <T context="verb, refreshes git status">Refresh</T>
                </Button>
              </div>
              {!inConflictMode &&
              effectiveStatus?.aheadCount != null &&
              effectiveStatus.aheadCount > 0 &&
              compareTargetLabel ? (
                <p className="text-2xs text-muted-foreground">
                  {gt`${plural(
                    { count: effectiveStatus.aheadCount },
                    {
                      one: part`${{ count: effectiveStatus.aheadCount }} commit ahead of ${{ target: compareTargetLabel }} by Git ancestry.`,
                      other: part`${{ count: effectiveStatus.aheadCount }} commits ahead of ${{ target: compareTargetLabel }} by Git ancestry.`,
                    },
                  )}`}
                </p>
              ) : null}
            </div>

            {loadingInitialStatus ? (
              <p role="status" className="text-xs text-muted-foreground">
                <T>Checking local branch status…</T>
              </p>
            ) : null}

            {inConflictMode ? (
              <div
                role="alert"
                data-discussion-merge-conflict="true"
                className="grid gap-2.5 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2.5 text-xs"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="grid min-w-0 gap-1">
                    <p className="font-medium text-foreground">
                      <T>Conflict state preserved in target checkout</T>
                    </p>
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      <T>
                        Open{" "}
                        <code className="font-mono text-foreground/90">
                          <Var>{abortTargetCwd}</Var>
                        </code>{" "}
                        to resolve conflicts manually, or abort the merge below to restore the
                        target checkout.
                      </T>
                    </p>
                  </div>
                </div>

                {conflictOutcome && conflictOutcome.conflictedPaths.length > 0 ? (
                  <div className="grid gap-1 border-t border-warning/30 pt-2">
                    <span className="text-2xs font-medium text-foreground">
                      {conflictOutcome.totalConflictedCount !== null ? (
                        gt`${plural(
                          { count: conflictOutcome.totalConflictedCount },
                          {
                            one: part`${{ count: conflictOutcome.totalConflictedCount }} conflicted file`,
                            other: part`${{ count: conflictOutcome.totalConflictedCount }} conflicted files`,
                          },
                        )}`
                      ) : (
                        <T>Conflicted files</T>
                      )}
                    </span>
                    <ul
                      data-discussion-merge-conflict-paths=""
                      className="m-0 max-h-40 list-none space-y-0.5 overflow-y-auto rounded-md bg-background/70 px-2.5 py-1.5 font-mono text-2xs text-foreground"
                    >
                      {conflictOutcome.conflictedPaths.map((filePath) => (
                        <li key={filePath} className="wrap-anywhere">
                          {filePath}
                        </li>
                      ))}
                    </ul>
                    {conflictOutcome.totalConflictedCount !== null &&
                    conflictOutcome.totalConflictedCount >
                      conflictOutcome.conflictedPaths.length ? (
                      <p className="text-2xs text-muted-foreground">
                        {gt`Showing ${{ shown: conflictOutcome.conflictedPaths.length }} of ${{ total: conflictOutcome.totalConflictedCount }} conflicted files.`}
                      </p>
                    ) : conflictOutcome.conflictedPathsTruncated === true ||
                      conflictOutcome.totalConflictedCount === null ? (
                      <p className="text-2xs text-muted-foreground">
                        {gt`Showing the first ${{ shown: conflictOutcome.conflictedPaths.length }} conflicted files; additional conflicted files could not be listed.`}
                      </p>
                    ) : null}
                    {conflictOutcome.conflictedPathsError ? (
                      <p className="text-2xs text-muted-foreground">
                        {conflictOutcome.conflictedPathsError}
                      </p>
                    ) : null}
                  </div>
                ) : conflictOutcome &&
                  (conflictOutcome.totalConflictedCount === null ||
                    conflictOutcome.conflictedPathsTruncated === true ||
                    Boolean(conflictOutcome.conflictedPathsError)) ? (
                  <div className="grid gap-1 border-t border-warning/30 pt-2">
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      <T>
                        Some conflicted paths could not be listed automatically. Check git status in
                        the target checkout to inspect all conflicts.
                      </T>
                    </p>
                    {conflictOutcome.conflictedPathsError ? (
                      <p className="text-2xs text-muted-foreground">
                        {conflictOutcome.conflictedPathsError}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {activeAbortOperationId === null ? (
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    <T>
                      This merge was not started from this action. Resolve or abort it directly in
                      the target checkout.
                    </T>
                  </p>
                ) : !canAbort ? (
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    <T>This connection does not have permission to abort Git merges.</T>
                  </p>
                ) : activeAbortConfirmation !== null ? (
                  <div
                    data-discussion-merge-abort-confirm="true"
                    className="grid gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2"
                  >
                    <p className="text-2xs leading-relaxed text-foreground">
                      <T>
                        Abort this merge and discard conflict resolution progress in the target
                        checkout?
                      </T>
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={busy || refreshingManual}
                        onClick={() => void handleConfirmAbort(activeAbortConfirmation)}
                      >
                        <Undo2Icon aria-hidden />
                        {aborting ? gt`Aborting merge…` : gt`Confirm abort merge`}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={aborting}
                        onClick={() => setConfirmingAbort(null)}
                      >
                        <T>Keep conflict</T>
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                {alreadyIncluded && compareTargetLabel ? (
                  <p
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs text-foreground"
                  >
                    <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    <span>
                      <T>
                        Verified by Git ancestry: this commit is already included in{" "}
                        <code className="font-mono">
                          <Var>{compareTargetLabel}</Var>
                        </code>
                        .
                      </T>
                    </span>
                  </p>
                ) : null}

                {!canMerge ? (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>
                      <T>This connection does not have permission to merge local Git branches.</T>
                    </span>
                  </p>
                ) : null}

                {blockedOutcome ? (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-foreground"
                  >
                    <AlertTriangleIcon
                      className="mt-0.5 size-4 shrink-0 text-warning"
                      aria-hidden
                    />
                    <span>
                      {describeServerMergeBlock(blockedOutcome.reason, blockedOutcome.detail, gt)}
                    </span>
                  </p>
                ) : readinessBlockMessage ? (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-foreground"
                  >
                    <AlertTriangleIcon
                      className="mt-0.5 size-4 shrink-0 text-warning"
                      aria-hidden
                    />
                    <span>{readinessBlockMessage}</span>
                  </p>
                ) : null}

                {statusQuery.error && effectiveStatus === null ? (
                  <p role="alert" className="text-xs text-destructive">
                    {statusQuery.error}
                  </p>
                ) : null}

                <p className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>
                    <T>
                      Local merge only. Nothing will be pushed to a remote, and neither the local
                      branch nor its worktree will be deleted.
                    </T>
                  </span>
                </p>
              </>
            )}

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          {inConflictMode ? (
            <>
              <Button variant="outline" disabled={busy} onClick={props.onClose}>
                <T>Close (resolve manually)</T>
              </Button>
              {activeAbortOperationId !== null && canAbort && activeAbortConfirmation === null ? (
                <Button
                  variant="destructive-outline"
                  disabled={busy || refreshingManual}
                  onClick={() =>
                    setConfirmingAbort({
                      targetCheckoutPath: abortTargetCwd,
                      operationId: activeAbortOperationId,
                    })
                  }
                >
                  <Undo2Icon aria-hidden />
                  <T>Abort merge</T>
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={props.onClose}>
                <T>Cancel</T>
              </Button>
              <Button disabled={confirmDisabled} onClick={() => void handleConfirmMerge()}>
                <MergeIcon aria-hidden />
                {submitting
                  ? gt`Merging…`
                  : displayTargetBranch
                    ? gt`Merge into ${{ target: displayTargetBranch }}`
                    : gt`Confirm merge`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
