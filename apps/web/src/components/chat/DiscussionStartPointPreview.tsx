import { discussionHandoffBranchWarning } from "@t3tools/client-runtime/discussion";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DiscussionInput } from "@t3tools/contracts/workflow";
import { T, Var } from "gt-react";
import { AlertTriangleIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";

export function useDiscussionStartPoint(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string | null;
  readonly runId: string | null;
  readonly discussion: Pick<DiscussionInput, "baseRef" | "handoff"> | null;
  readonly initialBaseRef?: string | null | undefined;
  readonly enabled: boolean;
}) {
  const [selection, setSelection] = useState<{ branch: string | null; fallback: boolean } | null>(
    null,
  );
  const initialBranch =
    props.initialBaseRef === undefined
      ? props.discussion?.handoff?.sourceBranch
      : props.initialBaseRef;
  const branch = (selection ? selection.branch : initialBranch)?.trim() || null;
  const query = useEnvironmentQuery(
    props.enabled && props.projectId !== null
      ? serverEnvironment.discussionImplementationStartPoint({
          environmentId: props.environmentId,
          input: {
            project: props.projectId,
            ...(props.runId ? { runId: props.runId } : {}),
            ...(branch ? { baseRef: branch } : {}),
          },
        })
      : null,
  );
  const preview = query.error === null ? query.data : null;
  const warning = discussionHandoffBranchWarning(props.discussion, branch, preview);
  if (selection === null && warning === "unavailable" && !query.isPending) {
    setSelection({ branch: null, fallback: true });
  }
  const matches =
    branch !== null
      ? preview?.source === "selected_ref"
      : preview?.source === "workspace_head" || preview?.source === "discussion_base";
  const expectedStartOid = matches ? (preview?.commitOid ?? undefined) : undefined;
  const pending = props.enabled && query.error === null && (query.isPending || !preview);
  return {
    query,
    branch,
    selectBranch: (next: string | null) => setSelection({ branch: next, fallback: false }),
    fallback: selection?.fallback === true,
    changed: warning === "changed",
    expectedStartOid,
    pending,
    blocksSubmit: props.enabled && (pending || !expectedStartOid),
  };
}

export function DiscussionStartPointPreview(props: {
  readonly startPoint: ReturnType<typeof useDiscussionStartPoint>;
  readonly showDeliveryCompareTarget?: boolean | undefined;
}) {
  const { query, branch: trimmedBaseRef, fallback, changed } = props.startPoint;
  if (query.error) {
    return (
      <div
        role="alert"
        data-discussion-start-point-preview="error"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-2xs leading-relaxed text-foreground"
      >
        <span className="flex min-w-0 items-start gap-1.5">
          <AlertTriangleIcon className="mt-0.5 size-3 shrink-0 text-warning" aria-hidden />
          <span>
            <T>Could not verify the Git start point for this workspace.</T>
          </span>
        </span>
        <Button
          size="micro"
          variant="ghost-muted"
          disabled={query.isPending}
          onClick={() => query.refresh()}
        >
          <RefreshCwIcon aria-hidden />
          <T context="verb, refreshes git status">Refresh</T>
        </Button>
      </div>
    );
  }
  if (!query.data) {
    return (
      <p data-discussion-start-point-preview="loading" className="text-2xs text-muted-foreground">
        <T>Checking Git start point…</T>
      </p>
    );
  }

  const startPoint = query.data;
  const shortSha = startPoint.commitOid ? startPoint.commitOid.slice(0, 7) : null;

  if (startPoint.source === "unavailable" || startPoint.commitOid === null) {
    return (
      <div
        role="alert"
        data-discussion-start-point-preview="unavailable"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-2xs leading-relaxed text-foreground"
      >
        <span className="flex min-w-0 items-start gap-1.5">
          <AlertTriangleIcon className="mt-0.5 size-3 shrink-0 text-warning" aria-hidden />
          <span>
            <T>Could not verify the Git start point for this workspace.</T>
          </span>
        </span>
        <Button
          size="micro"
          variant="ghost-muted"
          disabled={query.isPending}
          onClick={() => query.refresh()}
        >
          <RefreshCwIcon aria-hidden />
          <T context="verb, refreshes git status">Refresh</T>
        </Button>
      </div>
    );
  }

  const displayBranch = startPoint.branch?.trim() || trimmedBaseRef || null;
  const deliveryCompareRef = startPoint.deliveryCompareRef?.trim() || null;
  const deliveryCompareShortSha = startPoint.deliveryCompareOid
    ? startPoint.deliveryCompareOid.slice(0, 7)
    : null;
  const deliveryCompareDiffers =
    props.showDeliveryCompareTarget === true &&
    ((deliveryCompareRef !== null &&
      displayBranch !== null &&
      deliveryCompareRef !== displayBranch) ||
      (startPoint.deliveryCompareOid != null &&
        startPoint.commitOid != null &&
        startPoint.deliveryCompareOid.toLowerCase() !== startPoint.commitOid.toLowerCase()));

  return (
    <div
      data-discussion-start-point-preview={startPoint.source}
      className="grid gap-1 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-2xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        {startPoint.source === "selected_ref" || startPoint.source === "workspace_head" ? (
          displayBranch && !startPoint.isDetached ? (
            <span>
              <T>
                New worktree starts from{" "}
                <span className="font-mono font-medium text-foreground">
                  <Var>{displayBranch}</Var>
                </span>
              </T>
              {shortSha ? (
                <span className="ms-1 font-mono text-muted-foreground">({shortSha})</span>
              ) : null}
            </span>
          ) : (
            <span>
              <T>
                New worktree starts from{" "}
                <span className="font-mono font-medium text-foreground">
                  <Var>{shortSha ?? "HEAD"}</Var>
                </span>{" "}
                (detached HEAD)
              </T>
            </span>
          )
        ) : (
          <span>
            <T>
              New worktree starts from discussion baseline{" "}
              <span className="font-mono font-medium text-foreground">
                <Var>{shortSha ?? "HEAD"}</Var>
              </span>
            </T>
          </span>
        )}
      </div>
      {fallback || changed ? (
        <p className="text-warning">
          {fallback ? (
            <T>Handoff branch unavailable. Using the default start point.</T>
          ) : (
            <T>The branch has changed since handoff.</T>
          )}
        </p>
      ) : null}
      {deliveryCompareDiffers &&
      (deliveryCompareRef !== null || deliveryCompareShortSha !== null) ? (
        <p
          data-discussion-delivery-compare-preview="true"
          className="leading-relaxed text-muted-foreground"
        >
          {deliveryCompareRef !== null && deliveryCompareShortSha !== null ? (
            <T>
              Delivery comparison target:{" "}
              <span className="font-mono font-medium text-foreground">
                <Var>{deliveryCompareRef}</Var>
              </span>{" "}
              (
              <span className="font-mono">
                <Var>{deliveryCompareShortSha}</Var>
              </span>
              ). The new worktree starts from the commit above.
            </T>
          ) : deliveryCompareRef !== null ? (
            <T>
              Delivery comparison target:{" "}
              <span className="font-mono font-medium text-foreground">
                <Var>{deliveryCompareRef}</Var>
              </span>
              . The new worktree starts from the commit above.
            </T>
          ) : (
            <T>
              Delivery comparison baseline:{" "}
              <span className="font-mono font-medium text-foreground">
                <Var>{deliveryCompareShortSha}</Var>
              </span>
              . The new worktree starts from the commit above.
            </T>
          )}
        </p>
      ) : null}
      {startPoint.dirty === true ? (
        <p className="leading-relaxed text-muted-foreground">
          <T>
            Uncommitted changes stay in your current workspace and are not moved; the new worktree
            branches from this commit.
          </T>
        </p>
      ) : startPoint.dirty === null ? (
        <p className="leading-relaxed text-muted-foreground">
          <T>
            Could not check for uncommitted changes; any uncommitted changes stay in your current
            workspace and are not moved.
          </T>
        </p>
      ) : (
        <p className="leading-relaxed text-muted-foreground">
          <T>
            Uncommitted changes stay in your current workspace and are not moved to the new
            worktree.
          </T>
        </p>
      )}
    </div>
  );
}
