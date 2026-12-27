import { discussionDisplayTitle, discussionRunProjectId } from "@t3tools/client-runtime/discussion";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { DiscussionContextRecord } from "@t3tools/contracts/composerContext";
import { DISCUSSION_WORKFLOW } from "@t3tools/contracts/workflow";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";

import { useProject } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { textDirection } from "~/textDirection";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { useWorkflowEnvironmentIds } from "./workflows/useWorkflowEnvironmentIds";

export function DiscussionContextChip(props: {
  record: Pick<DiscussionContextRecord, "environmentId" | "runId" | "title">;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const { environmentId, runId } = props.record;
  const workflowIds = useWorkflowEnvironmentIds();
  const workflowsEnabled = workflowIds.includes(environmentId);
  const live = useEnvironmentQuery(
    workflowsEnabled ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const liveRun =
    live.data?.runs.find((run) => run.runId === runId && run.workflow === DISCUSSION_WORKFLOW) ??
    null;
  const projectId = props.projectId ?? (liveRun ? discussionRunProjectId(liveRun) : null);
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const title =
    discussionDisplayTitle(liveRun?.title?.trim() || props.record.title) || gt`Discussion`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/discussions/$environmentId/$runId"
                params={{ environmentId, runId }}
                draggable={false}
              />
            }
            aria-label={gt`Discussion, ${{ title }}`}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {project ? (
              <ProjectFavicon project={project} className="size-[1em] self-center" />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top" className="max-w-72">
        <div className="flex flex-col gap-0.5 text-left">
          <div className="font-medium" dir={textDirection(title)}>
            {title}
          </div>
          {project ? <div className="text-xs text-muted-foreground">{project.title}</div> : null}
          {props.unreadable ? (
            <div className="text-xs text-destructive-foreground">
              <T>This machine&apos;s agent can&apos;t read this discussion.</T>
            </div>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
