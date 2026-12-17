import { Link } from "@tanstack/react-router";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { DISCUSSION_WORKFLOW, resolveDiscussionRoster } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, PlusIcon, ArrowUpRightIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

import {
  formatDiscussionSidebarKey,
  useDiscussionSidebarSlot,
} from "../sidebar/discussionSidebarSlot";
import { Menu, MenuItem, MenuPopup, MenuTrigger, MenuSeparator, MenuShortcut } from "../ui/menu";
import { useSidebarMobile } from "../ui/sidebar";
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
        {onFind ? (
          <MenuItem onClick={onFind}>
            <SearchIcon />
            <T>Find in discussion</T>
            {findShortcutLabel ? <MenuShortcut>{findShortcutLabel}</MenuShortcut> : null}
          </MenuItem>
        ) : null}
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
  const m = useMessages();
  const {
    environmentId,
    project,
    state: { runId },
    onRunChange,
  } = props;
  const discussionSidebarSlot = useDiscussionSidebarSlot();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const cancelWorkflowRun = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    reportFailure: false,
  });
  const [endingDiscussion, setEndingDiscussion] = useState(false);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const detail = useEnvironmentQuery(
    runId === null ? null : serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const available = live.data?.workflows.some(
    (item) => item.name === DISCUSSION_WORKFLOW && item.version === 1,
  );
  const data = detail.data;
  const currentDiscussionKey = formatDiscussionSidebarKey(
    environmentId,
    discussionSearchParamValue(runId),
  );
  const endFallbackDiscussion = async () => {
    if (!data || data.run.endedAt !== null || endingDiscussion) return;
    setEndingDiscussion(true);
    const result = await cancelWorkflowRun({
      environmentId,
      input: { runId: data.run.runId },
    });
    setEndingDiscussion(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not end discussion`,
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
            runActive={data ? data.run.endedAt === null : false}
            isStarted={Boolean(data?.discussion)}
            canEditModels={false}
            canManageMembers={false}
            audience={null}
            onViewAudience={() => {}}
            onBackToAllThreads={() =>
              discussionSidebarSlot.setPeekedDiscussionKey(currentDiscussionKey)
            }
            onEndDiscussion={
              data && data.run.endedAt === null ? () => void endFallbackDiscussion() : undefined
            }
            endingDiscussion={endingDiscussion}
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
        <div className="chat-composer-lane flex min-h-0 w-full flex-1 flex-col">
          <div className="mx-auto flex min-h-0 w-full max-w-(--chat-content-max-width) flex-1 flex-col">
            <DiscussionRounds
              key={runId}
              data={data}
              environmentId={environmentId}
              onBack={() => onRunChange(null)}
            />
          </div>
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
      {fallbackRoomSidebar}
    </section>
  );
}
