import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { isDiscussionPinned } from "@t3tools/contracts/workflow";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  MessagesSquareIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
} from "lucide-react";
import {
  memo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { serverEnvironment } from "../../state/server";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveSidebarRowAccessibility } from "../Sidebar.logic";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "../chat/threadContextDrag";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  discussionDisplayTitle,
  sidebarDiscussionKey,
  type SidebarDiscussionItem,
} from "../chat/discussion.logic";
import {
  discussionLifecycleStatus,
  type SidebarDiscussionLifecycleStatus,
} from "./sidebarDiscussions.logic";
import { RelativeTimeLabel } from "./SidebarThreadRow";

const STATUS_DOT_CLASS_NAME: Partial<Record<SidebarDiscussionLifecycleStatus, string>> = {
  running: "bg-info",
  paused: "bg-warning",
};

function discussionStatusLabel(
  status: SidebarDiscussionLifecycleStatus,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (status) {
    case "running":
      return gt({ context: "thread status" })`Working`;
    case "paused":
      return gt({ context: "discussion status" })`Paused`;
    case "waiting":
    case "archived":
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
  readonly status: SidebarDiscussionLifecycleStatus;
}) {
  const gt = useGT();
  const statusText =
    status === "running"
      ? gt({ context: "thread status" })`Working`
      : status === "paused"
        ? gt({ context: "discussion status" })`Paused`
        : status === "archived"
          ? gt({ context: "discussion status" })`Archived`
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

// Mounted only while renaming, so each rename starts uncommitted.
function DiscussionRenameInput(props: {
  readonly title: string;
  readonly onTitleChange: (title: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
  readonly className?: string | undefined;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const gt = useGT();
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      value={props.title}
      dir="auto"
      aria-label={gt`Discussion title`}
      onChange={(event) => props.onTitleChange(event.target.value)}
      onFocus={(event) => {
        const input = event.currentTarget;
        input.setSelectionRange(0, input.value.length, "backward");
        input.scrollLeft = 0;
        const view = input.ownerDocument.defaultView ?? window;
        view.requestAnimationFrame(() => {
          if (input.isConnected && input.ownerDocument.activeElement === input) {
            input.scrollLeft = 0;
          }
        });
      }}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground",
        props.className,
      )}
    />
  );
}

const EMPTY_FALLBACK_PROJECTS: ReadonlyArray<EnvironmentProject> = [];
const DOUBLE_CLICK_OPEN_DELAY_MS = 220;

export interface DiscussionPendingOpenCoordinator {
  readonly schedule: (rowId: string, open: () => void, delayMs: number) => void;
  readonly cancel: () => void;
  readonly cancelForPointerDown: (targetRowId: string | null) => void;
  readonly cancelRow: (rowId: string) => void;
  readonly isSameRowRepeatClick: (rowId: string) => boolean;
}

export function createDiscussionPendingOpenCoordinator(): DiscussionPendingOpenCoordinator {
  let pending: { readonly rowId: string; readonly timer: ReturnType<typeof setTimeout> } | null =
    null;
  let lastDeferredRowId: string | null = null;

  const clearTimer = () => {
    if (pending !== null) {
      globalThis.clearTimeout(pending.timer);
      pending = null;
    }
  };

  return {
    schedule(rowId, open, delayMs) {
      clearTimer();
      lastDeferredRowId = rowId;
      const timer = globalThis.setTimeout(() => {
        if (pending?.timer === timer) {
          pending = null;
          lastDeferredRowId = null;
        }
        open();
      }, delayMs);
      pending = { rowId, timer };
    },
    cancel() {
      clearTimer();
      lastDeferredRowId = null;
    },
    cancelForPointerDown(targetRowId) {
      clearTimer();
      if (targetRowId === null || lastDeferredRowId !== targetRowId) {
        lastDeferredRowId = null;
      }
    },
    cancelRow(rowId) {
      if (pending?.rowId === rowId) {
        clearTimer();
      }
      if (lastDeferredRowId === rowId) {
        lastDeferredRowId = null;
      }
    },
    isSameRowRepeatClick(rowId) {
      return lastDeferredRowId === rowId;
    },
  };
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

function startSidebarDiscussionDrag(
  event: ReactPointerEvent,
  discussion: SidebarDiscussionItem,
  title: string,
  onStart?: () => void,
) {
  const native = event.nativeEvent;
  if (!native.isPrimary || native.button !== 0 || native.pointerType === "touch") return;
  if ((event.target as HTMLElement | null)?.closest("button, a, input")) return;
  const ownerDocument =
    native.target instanceof Node ? (native.target.ownerDocument ?? document) : document;
  return new SidebarPointerSensor({
    event: native,
    active: sidebarDiscussionKey(discussion.environmentId, discussion.run.runId),
    options: {
      distance: 6,
      onAttach: () => {},
      onFinish: endThreadContextDrag,
      onDrop: (point) =>
        dropThreadContext(
          point,
          [
            {
              kind: "discussion",
              environmentId: discussion.environmentId,
              runId: discussion.run.runId,
              title,
            },
          ],
          ownerDocument,
        ),
    },
    onStart: () => {
      onStart?.();
    },
    onMove: (point) => moveThreadContextDrag(point, { title, count: 1 }, ownerDocument),
    onPending: () => {},
    onAbort: () => {},
    onCancel: () => {},
    onEnd: () => {},
  });
}

type DiscussionHoverAction = "archive" | "unarchive" | "reopen";

export const SidebarDiscussionRow = memo(function SidebarDiscussionRow(props: {
  readonly discussion: SidebarDiscussionItem;
  readonly variant: "card" | "slim" | "folder" | "folder-multiline";
  readonly navigationParent?: string | undefined;
  readonly isActive: boolean;
  readonly isPinned?: boolean | undefined;
  readonly isMutating?: boolean | undefined;
  readonly isRenaming?: boolean | undefined;
  readonly renamingTitle?: string | undefined;
  readonly revealRef?: ((row: HTMLElement, rowKey: string) => (() => void) | undefined) | undefined;
  readonly project: EnvironmentProject | null;
  readonly projectIconFallbacks?: ReadonlyArray<EnvironmentProject> | undefined;
  readonly projectDisplayName: string | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine: EnvironmentMachineKind;
  readonly onOpen: (discussion: SidebarDiscussionItem) => void;
  readonly onArchive?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onUnarchive?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onReopen?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onUnpin?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onStartRename?: ((discussion: SidebarDiscussionItem) => void) | undefined;
  readonly onRenameTitleChange?: ((value: string) => void) | undefined;
  readonly onCommitRename?: (() => void) | undefined;
  readonly onCancelRename?: (() => void) | undefined;
  readonly pendingOpenCoordinator?: DiscussionPendingOpenCoordinator | undefined;
  readonly onContextMenu?:
    | ((
        discussion: SidebarDiscussionItem,
        position: { x: number; y: number },
        source: ContextMenuSource,
      ) => void)
    | undefined;
}) {
  const gt = useGT();
  const {
    discussion,
    variant,
    isActive,
    onOpen,
    onArchive,
    onUnarchive,
    onReopen,
    onUnpin,
    onStartRename,
    onRenameTitleChange,
    onCommitRename,
    onCancelRename,
    onContextMenu,
    revealRef,
  } = props;
  const rowId = sidebarDiscussionKey(discussion.environmentId, discussion.run.runId);
  const status = discussionLifecycleStatus(discussion.run);
  const isArchived = status === "archived";
  const isEnded = status === "ended";
  const isReceded = isArchived || isEnded;
  const isPinned = props.isPinned ?? (!isReceded && isDiscussionPinned(discussion.run));
  const isMutating = props.isMutating ?? false;
  const isRenaming = props.isRenaming === true;
  const statusLabel = discussionStatusLabel(status, gt);
  const statusDotClassName = STATUS_DOT_CLASS_NAME[status];
  const fullTitle =
    replaceComposerContextReferences(discussion.run.title, (entry) => entry.label).trim() ||
    gt`Multi-agent discussion`;
  const displayTitle = discussionDisplayTitle(discussion.run.title) || gt`Multi-agent discussion`;
  const accessibilityStatusLabel =
    statusLabel ??
    (isArchived
      ? gt({ context: "discussion status" })`Archived`
      : isEnded
        ? gt({ context: "discussion status" })`Ended`
        : gt`Multi-agent discussion`);
  const accessibility = resolveSidebarRowAccessibility({
    title: displayTitle,
    statusLabel: accessibilityStatusLabel,
    projectDisplayName: props.projectDisplayName,
    isActive,
  });
  const projectIconFallbacks = props.projectIconFallbacks ?? EMPTY_FALLBACK_PROJECTS;
  const hasUpdatePermission = useAtomValue(
    serverEnvironment.updateDiscussion.permissionAtom(discussion.environmentId),
  );
  const canStartRename = !isRenaming && onStartRename !== undefined && hasUpdatePermission;
  const hoverAction: DiscussionHoverAction | null = isEnded
    ? onReopen !== undefined && hasUpdatePermission
      ? "reopen"
      : null
    : isArchived
      ? onUnarchive !== undefined && hasUpdatePermission
        ? "unarchive"
        : null
      : onArchive !== undefined && hasUpdatePermission
        ? "archive"
        : null;
  const [fallbackCoordinator] = useState<DiscussionPendingOpenCoordinator | null>(() =>
    props.pendingOpenCoordinator === undefined ? createDiscussionPendingOpenCoordinator() : null,
  );
  const pendingOpenCoordinator = props.pendingOpenCoordinator ?? fallbackCoordinator;
  const clearPendingOpen = () => {
    pendingOpenCoordinator?.cancel();
  };
  const rowRef = (row: HTMLElement | null) => {
    if (row === null) {
      pendingOpenCoordinator?.cancelRow(rowId);
      return undefined;
    }
    const disposeReveal = revealRef?.(row, rowId);
    return () => {
      pendingOpenCoordinator?.cancelRow(rowId);
      disposeReveal?.();
    };
  };
  const handleActivate = (event: ReactMouseEvent) => {
    if (isRenaming) return;
    const hasModifier = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    const canDeferForRename = canStartRename && !hasModifier && !isCoarsePointer();
    if (
      canDeferForRename &&
      event.detail >= 2 &&
      pendingOpenCoordinator?.isSameRowRepeatClick(rowId)
    ) {
      pendingOpenCoordinator.cancelForPointerDown(rowId);
      return;
    }
    if (canDeferForRename && event.detail === 1 && pendingOpenCoordinator !== null) {
      // Opening swaps the left sidebar to the room view, so defer single-click briefly to let dblclick rename win.
      pendingOpenCoordinator.schedule(rowId, () => onOpen(discussion), DOUBLE_CLICK_OPEN_DELAY_MS);
      return;
    }
    clearPendingOpen();
    onOpen(discussion);
  };
  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (!canStartRename || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if ((event.target as HTMLElement).closest("button, a, input")) return;
    clearPendingOpen();
    event.preventDefault();
    onStartRename(discussion);
  };
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "F2" && canStartRename) {
      clearPendingOpen();
      event.preventDefault();
      onStartRename(discussion);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    clearPendingOpen();
    event.preventDefault();
    if (!isRenaming) onOpen(discussion);
  };
  const handleContextMenu = (event: ReactMouseEvent) => {
    clearPendingOpen();
    if (!onContextMenu) return;
    event.preventDefault();
    onContextMenu(discussion, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleHoverActionClick = (event: ReactMouseEvent) => {
    clearPendingOpen();
    event.preventDefault();
    event.stopPropagation();
    switch (hoverAction) {
      case "archive":
        onArchive?.(discussion);
        return;
      case "unarchive":
        onUnarchive?.(discussion);
        return;
      case "reopen":
        onReopen?.(discussion);
        return;
      case null:
        return;
    }
  };
  const handleUnpinClick = (event: ReactMouseEvent) => {
    clearPendingOpen();
    event.preventDefault();
    event.stopPropagation();
    onUnpin?.(discussion);
  };
  const timeTimestamp = isEnded
    ? (discussion.run.endedAt ?? discussion.run.updatedAt)
    : discussion.run.updatedAt;
  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    isActive
      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
      : isReceded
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
  const pinIndicator = isPinned ? (
    onUnpin !== undefined && hasUpdatePermission ? (
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt`Unpin discussion`}
            disabled={isMutating}
            onClick={handleUnpinClick}
            onDoubleClick={(event) => event.stopPropagation()}
            className="group/unpin inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
          />
        }
        label={
          <>
            <T>Unpin discussion</T>
          </>
        }
      >
        <PinIcon
          aria-hidden
          className="size-3 shrink-0 group-hover/unpin:hidden group-focus-visible/unpin:hidden"
        />
        <PinOffIcon
          aria-hidden
          className="hidden size-3 shrink-0 group-hover/unpin:block group-focus-visible/unpin:block"
        />
      </SharedTooltipTrigger>
    ) : (
      <PinIcon
        aria-label={gt`Pinned`}
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
    )
  ) : null;
  const hoverActionAriaLabel =
    hoverAction === "archive"
      ? gt`Archive discussion`
      : hoverAction === "unarchive"
        ? gt`Unarchive discussion`
        : hoverAction === "reopen"
          ? gt`Reopen discussion`
          : "";
  const hoverActionTooltipLabel =
    hoverAction === "archive" ? (
      <T>Archive discussion</T>
    ) : hoverAction === "unarchive" ? (
      <T>Unarchive discussion</T>
    ) : (
      <T>Reopen discussion</T>
    );
  const hoverActionCardText =
    hoverAction === "archive" ? (
      <T context="verb, archives a sidebar discussion">Archive</T>
    ) : hoverAction === "unarchive" ? (
      <T context="verb, unarchives a discussion">Unarchive</T>
    ) : (
      <T context="verb, reopens an ended discussion">Reopen</T>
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
          disabled={isRenaming}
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
              onPointerDown={(event) => {
                if (isRenaming) return;
                startSidebarDiscussionDrag(event, discussion, displayTitle, clearPendingOpen);
              }}
              onClick={handleActivate}
              onDoubleClick={handleDoubleClick}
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
            {isRenaming ? (
              <DiscussionRenameInput
                title={props.renamingTitle ?? displayTitle}
                onTitleChange={(value) => onRenameTitleChange?.(value)}
                onCommit={() => onCommitRename?.()}
                onCancel={() => onCancelRename?.()}
                className="-mx-1"
              />
            ) : (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-start text-sm",
                  isReceded && !isActive
                    ? isSlim
                      ? "font-normal text-secondary-label group-hover/sidebar-row:text-foreground group-focus-within/sidebar-row:text-foreground"
                      : "font-normal text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                    : "font-medium text-sidebar-foreground",
                )}
                dir={textDirection(displayTitle)}
              >
                {displayTitle}
              </span>
            )}
            {pinIndicator}
            <span className="group/sidebar-status-slot relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end">
              <span
                className={cn(
                  "inline-flex items-center justify-end gap-1.5 text-xs tabular-nums text-secondary-label transition-opacity",
                  hoverAction !== null &&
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
              {hoverAction !== null ? (
                <SharedTooltipTrigger
                  side="right"
                  render={
                    <button
                      type="button"
                      aria-label={hoverActionAriaLabel}
                      disabled={isMutating}
                      onClick={handleHoverActionClick}
                      onDoubleClick={(event) => event.stopPropagation()}
                      className="pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100 disabled:cursor-default disabled:opacity-50"
                    />
                  }
                  label={hoverActionTooltipLabel}
                >
                  {hoverAction === "archive" ? (
                    <ArchiveIcon className="size-3" aria-hidden />
                  ) : hoverAction === "unarchive" ? (
                    <ArchiveRestoreIcon className="size-3" aria-hidden />
                  ) : (
                    <RotateCcwIcon className="size-3" aria-hidden />
                  )}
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
        disabled={isRenaming}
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
            onPointerDown={(event) => {
              if (isRenaming) return;
              startSidebarDiscussionDrag(event, discussion, displayTitle, clearPendingOpen);
            }}
            onClick={handleActivate}
            onDoubleClick={handleDoubleClick}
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
            {pinIndicator}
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
                  hoverAction !== null &&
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
              {hoverAction !== null ? (
                <span className="pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100">
                  <SharedTooltipTrigger
                    side="right"
                    render={
                      <button
                        type="button"
                        aria-label={hoverActionAriaLabel}
                        disabled={isMutating}
                        onClick={handleHoverActionClick}
                        onDoubleClick={(event) => event.stopPropagation()}
                        className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50"
                      />
                    }
                    label={hoverActionTooltipLabel}
                  >
                    {hoverAction === "archive" ? (
                      <ArchiveIcon className="size-3.5" aria-hidden />
                    ) : hoverAction === "unarchive" ? (
                      <ArchiveRestoreIcon className="size-3.5" aria-hidden />
                    ) : (
                      <RotateCcwIcon className="size-3.5" aria-hidden />
                    )}
                    {hoverActionCardText}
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
            {isRenaming ? (
              <DiscussionRenameInput
                title={props.renamingTitle ?? displayTitle}
                onTitleChange={(value) => onRenameTitleChange?.(value)}
                onCommit={() => onCommitRename?.()}
                onCancel={() => onCancelRename?.()}
              />
            ) : (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-start text-sm",
                  isReceded && !isActive
                    ? "font-normal text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                    : "font-medium text-sidebar-foreground",
                )}
                dir={textDirection(displayTitle)}
              >
                {displayTitle}
              </span>
            )}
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
    const status = discussionLifecycleStatus(discussion.run);
    const isReceded = status === "archived" || status === "ended";
    const statusLabel = discussionStatusLabel(status, gt);
    const statusDotClassName = STATUS_DOT_CLASS_NAME[status];
    const fullTitle =
      replaceComposerContextReferences(discussion.run.title, (entry) => entry.label).trim() ||
      gt`Multi-agent discussion`;
    const displayTitle = discussionDisplayTitle(discussion.run.title) || gt`Multi-agent discussion`;
    const accessibilityStatusLabel =
      statusLabel ??
      (status === "archived"
        ? gt({ context: "discussion status" })`Archived`
        : status === "ended"
          ? gt({ context: "discussion status" })`Ended`
          : gt`Multi-agent discussion`);
    const accessibility = resolveSidebarRowAccessibility({
      title: displayTitle,
      statusLabel: accessibilityStatusLabel,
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
              // Keep focus in the search input, matching normal thread search results, while still allowing drag-to-chat.
              onPointerDown={(event) => {
                event.preventDefault();
                const native = event.nativeEvent;
                if (!native.isPrimary || native.button !== 0 || native.pointerType === "touch") {
                  return;
                }
                const ownerDocument =
                  native.target instanceof Node
                    ? (native.target.ownerDocument ?? document)
                    : document;
                return new SidebarPointerSensor({
                  event: native,
                  active: sidebarDiscussionKey(discussion.environmentId, discussion.run.runId),
                  options: {
                    distance: 6,
                    onAttach: () => {},
                    onFinish: endThreadContextDrag,
                    onDrop: (point) =>
                      dropThreadContext(
                        point,
                        [
                          {
                            kind: "discussion",
                            environmentId: discussion.environmentId,
                            runId: discussion.run.runId,
                            title: displayTitle,
                          },
                        ],
                        ownerDocument,
                      ),
                  },
                  onStart: () => {},
                  onMove: (point) =>
                    moveThreadContextDrag(point, { title: displayTitle, count: 1 }, ownerDocument),
                  onPending: () => {},
                  onAbort: () => {},
                  onCancel: () => {},
                  onEnd: () => {},
                });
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
                  isReceded ? "font-normal" : "font-medium",
                  isReceded && !isHighlighted && !isRouteActive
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
