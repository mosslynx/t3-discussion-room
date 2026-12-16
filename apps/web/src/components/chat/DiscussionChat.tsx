import { Link } from "@tanstack/react-router";
import { DISCUSSION_WORKFLOW } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon, ArrowUpRightIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

import { Menu, MenuItem, MenuPopup, MenuTrigger, MenuSeparator } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { DiscussionProps } from "./DiscussionButton";
import { DiscussionComposer } from "./DiscussionComposer";
import { DiscussionRounds } from "./DiscussionRounds";
import { discussionDisplayTitle, recentDiscussions } from "./discussion.logic";

export function DiscussionTitle({
  environmentId,
  project,
  runId,
  onRunChange,
}: Pick<DiscussionProps, "project" | "environmentId" | "onRunChange"> & { runId: string | null }) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const recent = recentDiscussions(live.data?.runs ?? [], project);
  const title = recent.find((run) => run.runId === runId)?.title ?? gt`Multi-agent discussion`;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  className="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-label={gt`Recent discussions`}
                />
              }
            />
          }
        >
          <span className="truncate" dir="auto">
            {discussionDisplayTitle(title)}
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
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
        {runId ? (
          <MenuItem render={<Link to="/workflows" search={{ env: environmentId, run: runId }} />}>
            <ArrowUpRightIcon />
            <T>Open run</T>
          </MenuItem>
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
  const {
    environmentId,
    project,
    state: { runId },
    onRunChange,
  } = props;
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const detail = useEnvironmentQuery(
    runId === null ? null : serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const available = live.data?.workflows.some(
    (item) => item.name === DISCUSSION_WORKFLOW && item.version === 1,
  );
  const data = detail.data;
  return (
    <section
      aria-label={gt`Multi-agent discussion`}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {live.error || detail.error ? (
        <p role="alert" className="px-3 text-sm text-destructive sm:px-6">
          {live.error ?? detail.error}
        </p>
      ) : null}
      {runId && !data ? (
        detail.error ? null : (
          <p role="status" className="px-3 sm:px-6">
            <T>Loading…</T>
          </p>
        )
      ) : data && (!data.discussion || data.discussion.project !== project) ? (
        <p role="alert" className="px-3 sm:px-6">
          <T>This server doesn’t support discussions.</T>
        </p>
      ) : data && data.discussion?.mode !== "chat" ? (
        <div className="mx-auto flex min-h-0 w-full max-w-(--chat-content-max-width) flex-1 flex-col px-3 sm:px-6">
          <DiscussionRounds
            key={runId}
            data={data}
            environmentId={environmentId}
            onBack={() => onRunChange(null)}
          />
        </div>
      ) : (
        <DiscussionComposer
          key={runId}
          {...props}
          data={data}
          available={available}
          refresh={detail.refresh}
        />
      )}
    </section>
  );
}
