import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type {
  ContextMenuSource,
  EnvironmentId,
  EnvironmentMachineKind,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { attachSidebarTree } from "../../lib/sidebarTree";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { textDirection } from "../../textDirection";
import { resolveProjectExpanded } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { sidebarFolderExpansionKeys } from "../Sidebar.logic";
import {
  discussionSidebarStatus,
  groupSidebarProjectEntries,
  sidebarDiscussionKey,
  visibleEndedSidebarDiscussions,
  type SidebarDiscussionItem,
} from "../chat/discussion.logic";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarDiscussionRow } from "./SidebarDiscussionRow";
import {
  SIDEBAR_REVEAL_ROW_CLASS_NAME,
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./SidebarProjectFolderHeader";

const EMPTY_FALLBACK_PROJECTS: ReadonlyArray<EnvironmentProject> = [];
const EMPTY_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];

// Seeded dev databases or relocated T3 homes can leave a "No project" row whose workspaceRoot
// no longer matches the current server's scratchWorkspaceRoot, leaving `isScratch` unset.
export function isScratchDiscussionProject(
  project: Pick<
    EnvironmentProject,
    "workspaceRoot" | "isScratch" | "title" | "projectIcon" | "repositoryIdentity"
  >,
  scratchWorkspaceRoot: string | null | undefined,
): boolean {
  if (isScratchProject(project, scratchWorkspaceRoot)) return true;
  if (project.repositoryIdentity != null) return false;
  return (
    project.title === SCRATCH_PROJECT_TITLE ||
    (project.projectIcon?.kind === "lucide" && project.projectIcon.name === "message-square-dashed")
  );
}

export interface NewDiscussionProjectOption {
  readonly key: string;
  readonly projectRef: ScopedProjectRef;
  readonly project: EnvironmentProject;
  readonly displayName: string;
  readonly iconFallbacks: ReadonlyArray<EnvironmentProject>;
  readonly environmentLabel: string | null;
}

export function resolveNewDiscussionProjects(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectGroups: ReadonlyArray<Pick<SidebarProjectSnapshot, "memberProjects">>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly preferredProjectRef: ScopedProjectRef | null;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly projectIconFallbacksByKey: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
}): NewDiscussionProjectOption[] {
  const orderedProjects: EnvironmentProject[] = [];
  const seenKeys = new Set<string>();
  const appendProject = (project: EnvironmentProject) => {
    const key = `${project.environmentId}:${project.id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    orderedProjects.push(project);
  };
  for (const group of input.projectGroups) {
    for (const member of group.memberProjects) {
      appendProject(member);
    }
  }
  for (const project of input.projects) {
    appendProject(project);
  }

  const eligible: NewDiscussionProjectOption[] = [];
  for (const project of orderedProjects) {
    const serverConfig = input.serverConfigs.get(project.environmentId);
    if (
      project.archivedAt != null ||
      isScratchDiscussionProject(project, serverConfig?.scratchWorkspaceRoot)
    ) {
      continue;
    }
    if (serverConfig?.settings.workflowsEnabled !== true) {
      continue;
    }
    const key = `${project.environmentId}:${project.id}`;
    if (input.scopedProjectKeys !== null && !input.scopedProjectKeys.has(key)) continue;
    eligible.push({
      key,
      projectRef: scopeProjectRef(project.environmentId, project.id),
      project,
      displayName: input.projectDisplayNameByKey.get(key) ?? project.title,
      iconFallbacks: input.projectIconFallbacksByKey.get(key) ?? EMPTY_FALLBACK_PROJECTS,
      environmentLabel: input.environmentLabelById.get(project.environmentId) ?? null,
    });
  }

  if (input.preferredProjectRef !== null) {
    const preferredKey = `${input.preferredProjectRef.environmentId}:${input.preferredProjectRef.projectId}`;
    const preferredIndex = eligible.findIndex((option) => option.key === preferredKey);
    if (preferredIndex > 0) {
      const [preferred] = eligible.splice(preferredIndex, 1);
      if (preferred) eligible.unshift(preferred);
    }
  }

  return eligible;
}

export interface SidebarDiscussionsPanelProps {
  readonly activeDiscussions: ReadonlyArray<SidebarDiscussionItem>;
  readonly endedDiscussions: ReadonlyArray<SidebarDiscussionItem>;
  readonly unfilteredDiscussionCount: number;
  readonly activeDiscussionKey: string | null;
  readonly endingDiscussionKeys: ReadonlySet<string>;
  readonly eligibleProjects: ReadonlyArray<NewDiscussionProjectOption>;
  readonly showEnvironmentLabels: boolean;
  readonly scopedProjectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly folderGroups: ReadonlyArray<SidebarProjectSnapshot> | null;
  readonly folderRowsMultiline: boolean;
  readonly projectExpandedById: Readonly<Record<string, boolean>>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectIconFallbacksByKey: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly revealActiveRow: (row: HTMLElement, rowKey: string) => (() => void) | undefined;
  readonly onToggleProjectFolder: (group: SidebarProjectSnapshot) => void;
  readonly onDragProject: ((key: string | null) => void) | undefined;
  readonly draggedProject: SidebarProjectSnapshot | undefined;
  readonly onDropProject: (group: SidebarProjectSnapshot) => void;
  readonly canStartFolderDiscussion: (group: SidebarProjectSnapshot) => boolean;
  readonly onNewFolderDiscussion: (group: SidebarProjectSnapshot) => void;
  readonly onProjectFolderContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onNewDiscussion: (projectRef: ScopedProjectRef) => void;
  readonly onOpenDiscussion: (discussion: SidebarDiscussionItem) => void;
  readonly onEndDiscussion: (discussion: SidebarDiscussionItem) => void;
  readonly onDiscussionContextMenu: (
    discussion: SidebarDiscussionItem,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onShowAllProjects: () => void;
}

export function SidebarDiscussionsPanel({
  activeDiscussions,
  endedDiscussions,
  unfilteredDiscussionCount,
  activeDiscussionKey,
  endingDiscussionKeys,
  eligibleProjects,
  showEnvironmentLabels,
  scopedProjectGroups,
  folderGroups,
  folderRowsMultiline,
  projectExpandedById,
  projectByKey,
  projectIconFallbacksByKey,
  projectDisplayNameByKey,
  environmentLabelById,
  environmentMachineById,
  revealActiveRow,
  onToggleProjectFolder,
  onDragProject,
  draggedProject,
  onDropProject,
  canStartFolderDiscussion,
  onNewFolderDiscussion,
  onProjectFolderContextMenu,
  onNewDiscussion,
  onOpenDiscussion,
  onEndDiscussion,
  onDiscussionContextMenu,
  onShowAllProjects,
}: SidebarDiscussionsPanelProps) {
  const gt = useGT();
  const [endedExpanded, setEndedExpanded] = useState(false);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFolderShowAll = (projectKey: string) =>
    setShowAllFolderKeys((current) => {
      const next = new Set(current);
      if (!next.delete(projectKey)) next.add(projectKey);
      return next;
    });
  const renderedEndedDiscussions = visibleEndedSidebarDiscussions({
    endedDiscussions,
    activeDiscussionKey,
    settledShelfExpanded: endedExpanded,
  });
  const discussionFolders =
    folderGroups === null
      ? null
      : groupSidebarProjectEntries({
          groups: folderGroups,
          threads: EMPTY_THREADS,
          discussions: activeDiscussions,
          keepEmpty: () => false,
          getThreadSortMs: () => 0,
        }).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open discussion stays listed.
          const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
          const discussions = folder.entries.flatMap((entry) =>
            entry.kind === "discussion" ? [entry.discussion] : [],
          );
          const isActiveDiscussion = (discussion: SidebarDiscussionItem) =>
            sidebarDiscussionKey(discussion.environmentId, discussion.run.runId) ===
            activeDiscussionKey;
          const tail = discussions.slice(previewCount);
          const hiddenDiscussions = tail.filter((discussion) => !isActiveDiscussion(discussion));
          const listsAll = showAll || hiddenDiscussions.length === 0;
          const visibleDiscussions = listsAll
            ? discussions
            : [...discussions.slice(0, previewCount), ...tail.filter(isActiveDiscussion)];
          return {
            group: folder.group,
            collapsed,
            discussions: visibleDiscussions,
            hiddenCount: listsAll ? 0 : hiddenDiscussions.length,
            hasHiddenRunningDiscussion:
              !listsAll &&
              hiddenDiscussions.some(
                (discussion) => discussionSidebarStatus(discussion.run) === "running",
              ),
            canShowLess: showAll && hiddenDiscussions.length > 0,
          };
        });

  const renderDiscussionRow = (
    discussion: SidebarDiscussionItem,
    variant: "card" | "slim" | "folder" | "folder-multiline",
    navigationParent?: string,
  ) => {
    const discussionKey = sidebarDiscussionKey(discussion.environmentId, discussion.run.runId);
    const projectKey = `${discussion.environmentId}:${discussion.projectId}` as const;
    const isActive = activeDiscussionKey === discussionKey;
    return (
      <SidebarDiscussionRow
        key={discussionKey}
        discussion={discussion}
        variant={variant}
        navigationParent={navigationParent}
        isActive={isActive}
        isEnding={endingDiscussionKeys.has(discussionKey)}
        revealRef={isActive ? revealActiveRow : undefined}
        project={projectByKey.get(projectKey) ?? null}
        projectIconFallbacks={projectIconFallbacksByKey.get(projectKey)}
        projectDisplayName={projectDisplayNameByKey.get(projectKey) ?? null}
        environmentLabel={environmentLabelById.get(discussion.environmentId) ?? null}
        environmentMachine={environmentMachineById.get(discussion.environmentId) ?? "server"}
        onOpen={onOpenDiscussion}
        onEnd={onEndDiscussion}
        onContextMenu={onDiscussionContextMenu}
      />
    );
  };

  return (
    <div
      id="sidebar-view-panel-discussions"
      role="tabpanel"
      aria-labelledby="sidebar-view-tab-discussions"
      data-testid="sidebar-discussions-panel"
      className="flex flex-1 flex-col"
    >
      <div className="mb-1.5 shrink-0 px-0.5">
        {eligibleProjects.length === 0 ? (
          <Button
            size="compact"
            variant="outline"
            className="w-full justify-start"
            disabled
            data-testid="sidebar-new-discussion-button"
            aria-label={gt`New discussion (no eligible projects)`}
          >
            <PlusIcon aria-hidden />
            <span className="min-w-0 truncate">
              <T>New discussion</T>
            </span>
          </Button>
        ) : eligibleProjects.length === 1 ? (
          <Button
            size="compact"
            variant="outline"
            className="w-full justify-start"
            data-testid="sidebar-new-discussion-button"
            onClick={() => onNewDiscussion(eligibleProjects[0]!.projectRef)}
          >
            <PlusIcon aria-hidden />
            <span className="min-w-0 truncate">
              <T>New discussion</T>
            </span>
          </Button>
        ) : (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="compact"
                  variant="outline"
                  className="w-full justify-start"
                  data-testid="sidebar-new-discussion-button"
                />
              }
            >
              <PlusIcon aria-hidden />
              <span className="min-w-0 truncate">
                <T>New discussion</T>
              </span>
              <ChevronDownIcon className="ms-auto opacity-70" aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start" data-testid="sidebar-new-discussion-project-menu">
              {eligibleProjects.map((option) => (
                <MenuItem
                  key={option.key}
                  data-testid="sidebar-new-discussion-project-option"
                  onClick={() => onNewDiscussion(option.projectRef)}
                >
                  <ProjectFavicon
                    project={option.project}
                    fallbackProjects={option.iconFallbacks}
                    className="size-4 shrink-0"
                  />
                  <MenuItemLabel dir={textDirection(option.displayName)}>
                    {option.displayName}
                  </MenuItemLabel>
                  {showEnvironmentLabels && option.environmentLabel ? (
                    <MenuItemDetail>{option.environmentLabel}</MenuItemDetail>
                  ) : null}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
      </div>

      {activeDiscussions.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
          <span>
            {scopedProjectGroups.length > 0 ? (
              endedDiscussions.length > 0 ? (
                scopedProjectGroups.length > 1 ? (
                  gt`No active discussions in these projects`
                ) : (
                  gt`No active discussions in ${{ project: scopedProjectGroups[0]!.displayName }}`
                )
              ) : scopedProjectGroups.length > 1 ? (
                gt`No discussions in these projects yet`
              ) : (
                gt`No discussions in ${{ project: scopedProjectGroups[0]!.displayName }} yet`
              )
            ) : (
              <T>No active discussions</T>
            )}
          </span>
          {scopedProjectGroups.length > 0 && unfilteredDiscussionCount > 0 ? (
            <button
              type="button"
              onClick={onShowAllProjects}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <T>Show all projects</T>
            </button>
          ) : null}
        </div>
      ) : null}

      {activeDiscussions.length > 0 || endedDiscussions.length > 0 ? (
        <ul ref={attachSidebarTree} role="presentation" className="flex flex-1 flex-col gap-px">
          {discussionFolders !== null
            ? discussionFolders.flatMap((folder) => {
                const folderRow = sidebarFolderRowId(folder.group.projectKey);
                const showMore = !folder.collapsed && folder.hiddenCount > 0;
                const folderItems: ReactNode[] = [
                  <SidebarProjectFolderHeader
                    key={`discussion-folder:${folder.group.projectKey}`}
                    group={folder.group}
                    collapsed={folder.collapsed}
                    hiddenThreads={EMPTY_THREADS}
                    hiddenCount={folder.hiddenCount}
                    hasHiddenRunningDiscussion={folder.hasHiddenRunningDiscussion}
                    onDragProject={onDragProject}
                    draggedProject={draggedProject}
                    onDropProject={onDropProject}
                    onToggle={onToggleProjectFolder}
                    onNewDiscussion={
                      canStartFolderDiscussion(folder.group) ? onNewFolderDiscussion : undefined
                    }
                    onContextMenu={onProjectFolderContextMenu}
                  />,
                  ...folder.discussions.map((discussion) =>
                    renderDiscussionRow(
                      discussion,
                      folderRowsMultiline ? "folder-multiline" : "folder",
                      folderRow,
                    ),
                  ),
                ];
                if (showMore || folder.canShowLess) {
                  folderItems.push(
                    <li
                      key={`discussion-folder-more:${folder.group.projectKey}`}
                      className="list-none"
                    >
                      <button
                        type="button"
                        data-sidebar-row={`${folderRow}:more`}
                        data-sidebar-parent={folderRow}
                        onClick={() => toggleFolderShowAll(folder.group.projectKey)}
                        className={SIDEBAR_REVEAL_ROW_CLASS_NAME}
                      >
                        <ChevronDownIcon
                          aria-hidden
                          className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                        />
                        {showMore
                          ? gt`${plural(
                              { count: folder.hiddenCount },
                              {
                                one: part`Show ${{ count: folder.hiddenCount }} more`,
                                other: part`Show ${{ count: folder.hiddenCount }} more`,
                              },
                            )}`
                          : gt`Show less`}
                      </button>
                    </li>,
                  );
                }
                return folderItems;
              })
            : activeDiscussions.map((discussion) => renderDiscussionRow(discussion, "card"))}
          {endedDiscussions.length > 0 ? (
            <li className="relative mx-0.5 mt-auto h-8 list-none">
              <CollapsibleSectionHeader
                data-sidebar-row="shelf:ended"
                data-testid="sidebar-ended-discussions-toggle"
                expanded={endedExpanded}
                tone="muted"
                onClick={() => setEndedExpanded((expanded) => !expanded)}
                accessory={
                  <span className="font-normal tabular-nums">{endedDiscussions.length}</span>
                }
              >
                {gt({ context: "sidebar section" })`Ended`}
              </CollapsibleSectionHeader>
            </li>
          ) : null}
          {renderedEndedDiscussions.map((discussion) =>
            renderDiscussionRow(discussion, "slim", "shelf:ended"),
          )}
        </ul>
      ) : null}
    </div>
  );
}
