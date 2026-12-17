import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ContextMenuSource, EnvironmentMachineKind } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { T, useGT } from "gt-react";
import { CheckIcon, MessagesSquareIcon } from "lucide-react";
import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { serverEnvironment } from "../../state/server";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveSidebarRowAccessibility } from "../Sidebar.logic";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  discussionDisplayTitle,
  discussionSidebarStatus,
  sidebarDiscussionKey,
  type SidebarDiscussionItem,
  type SidebarDiscussionStatus,
} from "../chat/discussion.logic";
import { RelativeTimeLabel } from "./SidebarThreadRow";

const STATUS_DOT_CLASS_NAME: Partial<Record<SidebarDiscussionStatus, string>> = {
  running: "bg-info",
  paused: "bg-warning",
};

function discussionStatusLabel(
  status: SidebarDiscussionStatus,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (status) {
    case "running":
      return gt({ context: "thread status" })`Working`;
    case "paused":
      return gt({ context: "discussion status" })`Paused`;
    case "waiting":
      return null;
    case "ended":
      return null;
  }
}

function DiscussionHoverCard({
  fullTitle,
  project,
  projectIconFallbacks,
  projectDisplayName,
  environmentLabel,
  environmentMachine,
  status,
}: {
  readonly fullTitle: string;
  readonly project: EnvironmentProject | null;
  readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject>;
  readonly projectDisplayName: string | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine: EnvironmentMachineKind;
  readonly status: SidebarDiscussionStatus;
}) {
  const gt = useGT();
  const statusText =
    status === "running"
      ? gt({ context: "thread status" })`Working`
      : status === "paused"
        ? gt({ context: "discussion status" })`Paused`
        : status === "ended"
          ? gt({ context: "discussion status" })`Ended`
          : gt`Multi-agent discussion`;
  const dotClassName = STATUS_DOT_CLASS_NAME[status];
  return (
    <ThreadHoverCard title={fullTitle}>
      <div className="flex min-w-0 items-center gap-2">
        <MessagesSquareIcon aria-hidden className="size-3 shrink-0 stroke-muted-foreground" />
        <div className="flex min-w-0 items-center gap-1.5 text-foreground/75">
          {dotClassName ? (
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClassName)} />
          ) : null}
          <span className="min-w-0 truncate">{statusText}</span>
        </div>
      </div>
      {projectDisplayName ? (
        <div className="flex min-w-0 items-center gap-2">
          {project ? (
            <ProjectFavicon
              project={project}
              fallbackProjects={projectIconFallbacks}
              className="size-3 shrink-0"
            />
          ) : null}
          <div
            className="min-w-0 truncate text-foreground/75"
            dir={textDirection(projectDisplayName)}
          >
            {projectDisplayName}
          </div>
        </div>
      ) : null}
      {environmentLabel ? (
        <div className="flex min-w-0 items-center gap-2">
          <EnvironmentMachineIcon
            kind={environmentMachine}
            className="size-3 shrink-0 stroke-muted-foreground"
          />
          <div
            className="min-w-0 truncate text-foreground/75"
            dir={textDirection(environmentLabel)}
          >
            {environmentLabel}
          </div>
        </div>
      ) : null}
    </ThreadHoverCard>
  );
}

const EMPTY_FALLBACK_PROJECTS: ReadonlyArray<EnvironmentProject> = [];

export const SidebarDiscussionRow = memo(function SidebarDiscussionRow(props: {
  readonly discussion: SidebarDiscussionItem;
  readonly variant: "card" | "slim" | "folder" | "folder-multiline";
  readonly navigationParent?: string | undefined;
  readonly isActive: boolean;
  readonly isEnding?: boolean | undefined;
  readonly revealRef?: ((row: HTMLElement, rowKey: string) => (() => void) | undefined) | undefined;
  readonly project: EnvironmentProject | null;
  readonly projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
  readonly projectDisplayName: string | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine: EnvironmentMachineKind;
  readonly onOpen: (discussion: SidebarDiscussionItem) => void;
  readonly onEnd?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onContextMenu?:
    | ((
        discussion: SidebarDiscussionItem,
        position: { x: number; y: number },
        source: ContextMenuSource,
      ) => void)
    | undefined;
}) {
  const gt = useGT();
  const { discussion, variant, isActive, onOpen, onEnd, onContextMenu, revealRef } = props;
  const rowId = sidebarDiscussionKey(discussion.environmentId, discussion.run.runId);
  const status = discussionSidebarStatus(discussion.run);
  const statusLabel = discussionStatusLabel(status, gt);
  const statusDotClassName = STATUS_DOT_CLASS_NAME[status];
  const fullTitle =
    replaceComposerContextReferences(discussion.run.title, (entry) => entry.label).trim() ||
    gt`Multi-agent discussion`;
  const displayTitle = discussionDisplayTitle(discussion.run.title) || gt`Multi-agent discussion`;
  const accessibility = resolveSidebarRowAccessibility({
    title: displayTitle,
    statusLabel: statusLabel ?? gt`Multi-agent discussion`,
    projectDisplayName: props.projectDisplayName,
    isActive,
  });
  const projectIconFallbacks = props.projectIconFallbacks ?? EMPTY_FALLBACK_PROJECTS;
  const hasEndPermission = useAtomValue(
    serverEnvironment.cancelWorkflowRun.permissionAtom(discussion.environmentId),
  );
  const rowRef = (row: HTMLElement | null) => (row === null ? undefined : revealRef?.(row, rowId));
  const handleActivate = () => onOpen(discussion);
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen(discussion);
  };
  const handleContextMenu = (event: ReactMouseEvent) => {
    if (!onContextMenu) return;
    event.preventDefault();
    onContextMenu(discussion, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleEndClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onEnd?.(discussion);
  };
  const isEnded = status === "ended";
  const canEndDiscussion = !isEnded && onEnd !== undefined && hasEndPermission;
  const timeTimestamp = isEnded
    ? (discussion.run.endedAt ?? discussion.run.updatedAt)
    : discussion.run.updatedAt;
  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    isActive
      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
      : isEnded
        ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
  );
  const hoverCard = (
    <DiscussionHoverCard
      fullTitle={fullTitle}
      project={props.project}
      projectIconFallbacks={projectIconFallbacks}
      projectDisplayName={props.projectDisplayName}
      environmentLabel={props.environmentLabel}
      environmentMachine={props.environmentMachine}
      status={status}
    />
  );

  if (variant !== "card") {
    const isSlim = variant === "slim";
    const multiline = variant === "folder-multiline";
    return (
      <li
        data-discussion-item={rowId}
        className={cn(
          "list-none [content-visibility:auto]",
          multiline
            ? "[contain-intrinsic-size:auto_--spacing(13.5)]"
            : "[contain-intrinsic-size:auto_--spacing(9)]",
        )}
      >
        <ThreadHoverCardTrigger
          card={hoverCard}
          render={
            <div
              ref={rowRef}
              role="button"
              tabIndex={0}
              data-sidebar-row={rowId}
              data-sidebar-parent={props.navigationParent}
              aria-label={accessibility.label}
              aria-current={accessibility.current}
              data-testid="sidebar-discussion-row"
              className={cn(
                rowSurfaceClassName,
                multiline
                  ? "flex flex-col justify-center px-2.5 py-1.5 ps-9"
                  : isSlim
                    ? "flex h-9 items-center gap-2.5 px-2.5"
                    : "flex h-9 items-center gap-2 px-2.5 ps-9",
              )}
              onClick={handleActivate}
              onKeyDown={handleKeyDown}
              onContextMenu={handleContextMenu}
            />
          }
        >
          <div className={multiline ? "flex h-6 min-w-0 items-center gap-2" : "contents"}>
            <MessagesSquareIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                isActive ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-start text-sm",
                isEnded && !isActive
                  ? isSlim
                    ? "font-normal text-secondary-label group-hover/sidebar-row:text-foreground group-focus-within/sidebar-row:text-foreground"
                    : "font-normal text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                  : "font-medium text-sidebar-foreground",
              )}
              dir={textDirection(displayTitle)}
            >
              {displayTitle}
            </span>
            <span className="group/sidebar-status-slot relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end">
              <span
                className={cn(
                  "inline-flex items-center justify-end gap-1.5 text-xs tabular-nums text-secondary-label transition-opacity",
                  canEndDiscussion &&
                    "group-any-hover/sidebar-row:opacity-0 group-has-[:focus-visible]/sidebar-status-slot:opacity-0",
                )}
              >
                {statusDotClassName ? (
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", statusDotClassName)}
                  />
                ) : null}
                {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
                <RelativeTimeLabel timestamp={timeTimestamp} />
              </span>
              {canEndDiscussion ? (
                <SharedTooltipTrigger
                  side="right"
                  render={
                    <button
                      type="button"
                      aria-label={gt`End discussion`}
                      disabled={props.isEnding}
                      onClick={handleEndClick}
                      onDoubleClick={(event) => event.stopPropagation()}
                      className="pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100 disabled:cursor-default disabled:opacity-50"
                    />
                  }
                  label={
                    <>
                      <T>End discussion</T>
                    </>
                  }
                >
                  <CheckIcon className="size-3" aria-hidden />
                </SharedTooltipTrigger>
              ) : null}
            </span>
          </div>
          {multiline ? (
            <div className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 text-xs text-secondary-label">
              <span className="truncate">{statusLabel ?? gt`Discussion`}</span>
            </div>
          ) : null}
        </ThreadHoverCardTrigger>
      </li>
    );
  }

  return (
    <li
      data-discussion-item={rowId}
      className="list-none py-0.5 [content-visibility:auto] [contain-intrinsic-size:auto_3.75rem]"
    >
      <ThreadHoverCardTrigger
        card={hoverCard}
        render={
          <div
            ref={rowRef}
            role="button"
            tabIndex={0}
            data-sidebar-row={rowId}
            data-sidebar-parent={props.navigationParent}
            aria-label={accessibility.label}
            aria-current={accessibility.current}
            data-testid="sidebar-discussion-row"
            className={rowSurfaceClassName}
            onClick={handleActivate}
            onKeyDown={handleKeyDown}
            onContextMenu={handleContextMenu}
          />
        }
      >
        <div className="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {props.project ? (
              <ProjectFavicon
                project={props.project}
                fallbackProjects={projectIconFallbacks}
                className="size-4 shrink-0"
              />
            ) : null}
            {props.projectDisplayName ? (
              <span
                className="min-w-0 flex-1 truncate text-xs font-medium text-secondary-label"
                dir={textDirection(props.projectDisplayName)}
              >
                {props.projectDisplayName}
              </span>
            ) : (
              <span className="min-w-0 flex-1" />
            )}
            <span className="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs">
              <span
                className={cn(
                  "flex items-center self-center justify-self-end gap-1.5 tabular-nums text-secondary-label",
                  canEndDiscussion &&
                    "pointer-events-none group-has-[:focus-visible]/sidebar-status-slot:absolute group-has-[:focus-visible]/sidebar-status-slot:right-0 group-has-[:focus-visible]/sidebar-status-slot:opacity-0 group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0 group-any-hover/sidebar-row:opacity-0",
                )}
              >
                {statusDotClassName ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      status === "running" ? "text-info-foreground" : "text-warning-foreground",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-1.5 shrink-0 rounded-full", statusDotClassName)}
                    />
                    {statusLabel}
                  </span>
                ) : null}
                <RelativeTimeLabel timestamp={timeTimestamp} />
              </span>
              {canEndDiscussion ? (
                <span className="pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100">
                  <SharedTooltipTrigger
                    side="right"
                    render={
                      <button
                        type="button"
                        aria-label={gt`End discussion`}
                        disabled={props.isEnding}
                        onClick={handleEndClick}
                        onDoubleClick={(event) => event.stopPropagation()}
                        className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50"
                      />
                    }
                    label={
                      <>
                        <T>End discussion</T>
                      </>
                    }
                  >
                    <CheckIcon className="size-3.5" aria-hidden />
                    <T context="verb, ends a sidebar discussion">End</T>
                  </SharedTooltipTrigger>
                </span>
              ) : null}
            </span>
          </div>
          <div className="mt-1 flex h-5 min-w-0 items-center gap-1.5">
            <MessagesSquareIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                isActive ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-start text-sm",
                isEnded && !isActive
                  ? "font-normal text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                  : "font-medium text-sidebar-foreground",
              )}
              dir={textDirection(displayTitle)}
            >
              {displayTitle}
            </span>
          </div>
        </div>
      </ThreadHoverCardTrigger>
    </li>
  );
});

const scrollHighlightedResultIntoView = (node: HTMLLIElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

export const SidebarDiscussionSearchResultRow = memo(
  function SidebarDiscussionSearchResultRow(props: {
    readonly discussion: SidebarDiscussionItem;
    readonly project: EnvironmentProject | null;
    readonly projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
    readonly projectDisplayName: string | null;
    readonly environmentLabel: string | null;
    readonly environmentMachine: EnvironmentMachineKind;
    readonly isHighlighted: boolean;
    readonly scrollIntoView: boolean;
    readonly isRouteActive: boolean;
    readonly resultId: string;
    readonly onHighlight: () => void;
    readonly onSelect: () => void;
    readonly onContextMenu?:
      | ((
          discussion: SidebarDiscussionItem,
          position: { x: number; y: number },
          source: ContextMenuSource,
        ) => void)
      | undefined;
  }) {
    const gt = useGT();
    const { discussion, isHighlighted, isRouteActive, onContextMenu } = props;
    const status = discussionSidebarStatus(discussion.run);
    const statusLabel = discussionStatusLabel(status, gt);
    const statusDotClassName = STATUS_DOT_CLASS_NAME[status];
    const fullTitle =
      replaceComposerContextReferences(discussion.run.title, (entry) => entry.label).trim() ||
      gt`Multi-agent discussion`;
    const displayTitle = discussionDisplayTitle(discussion.run.title) || gt`Multi-agent discussion`;
    const accessibility = resolveSidebarRowAccessibility({
      title: displayTitle,
      statusLabel: statusLabel ?? gt`Multi-agent discussion`,
      projectDisplayName: props.projectDisplayName,
      isActive: isRouteActive,
    });
    const projectIconFallbacks = props.projectIconFallbacks ?? EMPTY_FALLBACK_PROJECTS;

    return (
      <li
        ref={props.scrollIntoView ? scrollHighlightedResultIntoView : undefined}
        role="presentation"
        className="list-none"
      >
        <ThreadHoverCardTrigger
          card={
            <DiscussionHoverCard
              fullTitle={fullTitle}
              project={props.project}
              projectIconFallbacks={projectIconFallbacks}
              projectDisplayName={props.projectDisplayName}
              environmentLabel={props.environmentLabel}
              environmentMachine={props.environmentMachine}
              status={status}
            />
          }
          render={
            <button
              id={props.resultId}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={isHighlighted}
              aria-current={accessibility.current}
              aria-label={accessibility.label}
              data-testid="sidebar-discussion-search-result"
              onMouseMove={props.onHighlight}
              // Keep focus in the search input, matching normal thread search results.
              onPointerDown={(event) => {
                event.preventDefault();
              }}
              onClick={props.onSelect}
              onContextMenu={(event) => {
                if (!onContextMenu) return;
                event.preventDefault();
                onContextMenu(
                  discussion,
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                );
              }}
              className={cn(
                "group/sidebar-row flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
                isHighlighted || isRouteActive
                  ? "bg-sidebar-row-active text-sidebar-foreground"
                  : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            />
          }
        >
          <MessagesSquareIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              isHighlighted || isRouteActive
                ? "text-sidebar-foreground"
                : "text-sidebar-muted-foreground",
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  status === "ended" ? "font-normal" : "font-medium",
                  status === "ended" && !isHighlighted && !isRouteActive
                    ? "text-secondary-label/70 group-hover/sidebar-row:text-foreground"
                    : "text-foreground",
                )}
                dir={textDirection(displayTitle)}
              >
                {displayTitle}
              </span>
              <span className="inline-flex min-w-8 shrink-0 items-center justify-end gap-1.5 text-right text-xs text-muted-foreground/55 tabular-nums">
                {statusDotClassName ? (
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", statusDotClassName)}
                  />
                ) : null}
                {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
                <RelativeTimeLabel timestamp={discussion.run.updatedAt} />
              </span>
            </span>
            {props.projectDisplayName ? (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/70">
                {props.project ? (
                  <ProjectFavicon
                    project={props.project}
                    fallbackProjects={projectIconFallbacks}
                    className="size-3 shrink-0"
                  />
                ) : null}
                <span className="min-w-0 truncate" dir={textDirection(props.projectDisplayName)}>
                  {props.projectDisplayName}
                </span>
              </span>
            ) : null}
          </span>
        </ThreadHoverCardTrigger>
      </li>
    );
  },
);
