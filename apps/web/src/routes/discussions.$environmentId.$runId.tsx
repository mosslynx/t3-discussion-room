import { discussionRunProjectId } from "@t3tools/client-runtime/discussion";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DISCUSSION_WORKFLOW } from "@t3tools/contracts/workflow";
import { Link, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { openProjectDiscussion } from "../components/sidebar/discussionNavigation";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import {
  useWorkflowEnvironmentIds,
  useWorkflowsStarting,
} from "../components/workflows/useWorkflowEnvironmentIds";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProject } from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironments } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

export const Route = createFileRoute("/discussions/$environmentId/$runId")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: DiscussionLinkRedirect,
});

function DiscussionLinkRedirect() {
  const params = Route.useParams();
  const environmentId = EnvironmentId.make(params.environmentId);
  const runId = params.runId;
  const router = useRouter();
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const { isReady: environmentsReady } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const workflowIds = useWorkflowEnvironmentIds();
  const workflowsStarting = useWorkflowsStarting(environmentId);

  const environmentConnected = connectedIds.includes(environmentId);
  const workflowsEnabled = workflowIds.includes(environmentId);

  const live = useEnvironmentQuery(
    workflowsEnabled ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const cachedRun =
    live.data?.runs.find(
      (candidate) => candidate.runId === runId && candidate.workflow === DISCUSSION_WORKFLOW,
    ) ?? null;
  const detail = useEnvironmentQuery(
    workflowsEnabled && cachedRun === null
      ? serverEnvironment.discussionRun({ environmentId, runId })
      : null,
  );

  const detailRun =
    detail.data !== null && detail.data.run.workflow === DISCUSSION_WORKFLOW
      ? detail.data.run
      : null;
  const resolvedRun = cachedRun ?? detailRun;
  const projectId =
    (resolvedRun ? discussionRunProjectId(resolvedRun) : null) ??
    (detail.data?.discussion?.project ? ProjectId.make(detail.data.discussion.project) : null);
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);

  const targetKey = `${environmentId}:${runId}`;
  const openedKeyRef = useRef<string | null>(null);
  const [openFailedKey, setOpenFailedKey] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- redirects to the discussion's project route once its run and project are loaded
  useEffect(() => {
    if (projectId === null || project === null) return;
    if (openedKeyRef.current === targetKey) return;
    openedKeyRef.current = targetKey;
    void openProjectDiscussion({
      router,
      handleNewThread,
      projectRef: scopeProjectRef(environmentId, projectId),
      runId,
    }).catch(() => {
      setOpenFailedKey(targetKey);
    });
  }, [environmentId, handleNewThread, project, projectId, router, runId, targetKey]);

  const waitingForRun =
    !environmentsReady ||
    workflowsStarting ||
    (workflowsEnabled &&
      resolvedRun === null &&
      ((live.isPending && !live.isSuccess) ||
        (detail.isPending && !detail.isSuccess && detail.error === null)));

  const opening = projectId !== null && project !== null && openFailedKey !== targetKey;

  if (waitingForRun || opening) {
    return (
      <SidebarInset className="h-dvh">
        <div className="flex h-full items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">{gt`Opening discussion…`}</p>
        </div>
      </SidebarInset>
    );
  }

  const message =
    openFailedKey === targetKey
      ? gt`Could not open this discussion.`
      : !environmentConnected
        ? gt`This discussion's machine isn't connected right now.`
        : !workflowsEnabled
          ? gt`Workflows aren't enabled on this machine.`
          : resolvedRun !== null && project === null
            ? gt`This discussion's project is no longer available.`
            : gt`Discussion not found.`;

  return (
    <SidebarInset className="h-dvh">
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="max-w-sm text-sm text-muted-foreground">{message}</p>
        <div className="flex items-center gap-2">
          {workflowsEnabled && detail.data !== null ? (
            <Button
              variant="outline"
              size="sm"
              render={<Link to="/workflows" search={{ env: environmentId, run: runId }} />}
            >
              <T>Open run</T>
            </Button>
          ) : null}
          <Button variant="outline" size="sm" render={<Link to="/" />}>
            <T>Back to home</T>
          </Button>
        </div>
      </div>
    </SidebarInset>
  );
}
