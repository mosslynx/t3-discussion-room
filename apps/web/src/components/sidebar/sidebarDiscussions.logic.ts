import {
  isDiscussionArchived,
  isDiscussionPinned,
  type ContextMenuItem,
  type WorkflowRun,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { sidebarDiscussionKey, type SidebarDiscussionItem } from "../chat/discussion.logic";
import { joinMenuGroups } from "../threadActionMenu.logic";

export type SidebarDiscussionLifecycleStatus =
  | "running"
  | "paused"
  | "waiting"
  | "archived"
  | "ended";

export function discussionLifecycleStatus(
  run: Pick<WorkflowRun, "status" | "endedAt" | "tags">,
): SidebarDiscussionLifecycleStatus {
  if (run.endedAt !== null) return "ended";
  if (isDiscussionArchived(run)) return "archived";
  if (run.status === "paused") return "paused";
  if (run.status === "running") return "running";
  return "waiting";
}

export function partitionSidebarDiscussionGroups(
  discussions: ReadonlyArray<SidebarDiscussionItem>,
): {
  readonly pinned: SidebarDiscussionItem[];
  readonly active: SidebarDiscussionItem[];
  readonly archived: SidebarDiscussionItem[];
} {
  const pinned: SidebarDiscussionItem[] = [];
  const active: SidebarDiscussionItem[] = [];
  const archived: SidebarDiscussionItem[] = [];
  for (const discussion of discussions) {
    if (discussion.run.endedAt !== null || isDiscussionArchived(discussion.run)) {
      archived.push(discussion);
    } else if (isDiscussionPinned(discussion.run)) {
      pinned.push(discussion);
    } else {
      active.push(discussion);
    }
  }
  return { pinned, active, archived };
}

export function visibleArchivedSidebarDiscussions(input: {
  readonly archivedDiscussions: ReadonlyArray<SidebarDiscussionItem>;
  readonly activeDiscussionKey: string | null;
  readonly archivedShelfExpanded: boolean;
}): SidebarDiscussionItem[] {
  if (input.archivedShelfExpanded) return [...input.archivedDiscussions];
  if (input.activeDiscussionKey === null) return [];
  return input.archivedDiscussions.filter(
    (discussion) =>
      sidebarDiscussionKey(discussion.environmentId, discussion.run.runId) ===
      input.activeDiscussionKey,
  );
}

export type SidebarDiscussionMenuId =
  | "open-discussion"
  | "open-run"
  | "pin"
  | "unpin"
  | "rename"
  | "archive"
  | "unarchive"
  | "reopen"
  | "delete";

export interface SidebarDiscussionMenuState {
  readonly status: SidebarDiscussionLifecycleStatus;
  readonly isPinned: boolean;
  readonly canUpdate: boolean;
  readonly confirmsDelete: boolean;
  readonly fromSearch?: boolean | undefined;
}

export function buildSidebarDiscussionMenuItems(
  state: SidebarDiscussionMenuState,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> {
  const navigation: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    { id: "open-discussion", label: resolve(msg("Open discussion")) },
    { id: "open-run", label: resolve(msg("Open run")) },
  ];
  if (!state.canUpdate) return navigation;

  const isLegacyEnded = state.status === "ended";
  const isArchived = state.status === "archived";
  const edit: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    ...(!isLegacyEnded
      ? [
          state.isPinned && !isArchived
            ? {
                id: "unpin" as const,
                label: resolve(msg({ context: "verb, unpin the discussion" })`Unpin`),
              }
            : {
                id: "pin" as const,
                label: resolve(msg({ context: "verb, pin the discussion" })`Pin`),
              },
        ]
      : []),
    ...(!state.fromSearch ? [{ id: "rename" as const, label: resolve(msg("Rename…")) }] : []),
  ];

  const lifecycle: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    isLegacyEnded
      ? {
          id: "reopen",
          label: resolve(msg({ context: "verb, reopens an ended discussion" })`Reopen`),
        }
      : isArchived
        ? {
            id: "unarchive",
            label: resolve(msg({ context: "verb, unarchives a discussion" })`Unarchive`),
          }
        : {
            id: "archive",
            label: resolve(msg({ context: "verb, archives a sidebar discussion" })`Archive`),
          },
    {
      id: "delete",
      label: state.confirmsDelete
        ? resolve(msg({ context: "verb, delete the discussion" })`Delete…`)
        : resolve(msg({ context: "verb, delete the discussion" })`Delete`),
      destructive: true,
    },
  ];

  return joinMenuGroups([navigation, edit, lifecycle]);
}
