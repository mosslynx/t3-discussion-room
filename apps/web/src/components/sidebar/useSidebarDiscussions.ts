import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { collectSidebarDiscussions, type SidebarDiscussionItem } from "../chat/discussion.logic";

const EMPTY_DISCUSSIONS: ReadonlyArray<SidebarDiscussionItem> = [];

function sameTags(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  const leftLength = left?.length ?? 0;
  const rightLength = right?.length ?? 0;
  if (leftLength !== rightLength) return false;
  for (let index = 0; index < leftLength; index += 1) {
    if (left![index] !== right![index]) return false;
  }
  return true;
}

function sameSidebarDiscussions(
  left: ReadonlyArray<SidebarDiscussionItem>,
  right: ReadonlyArray<SidebarDiscussionItem>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < right.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.environmentId !== b.environmentId ||
      a.projectId !== b.projectId ||
      a.run.runId !== b.run.runId ||
      a.run.title !== b.run.title ||
      a.run.status !== b.run.status ||
      a.run.updatedAt !== b.run.updatedAt ||
      a.run.startedAt !== b.run.startedAt ||
      a.run.endedAt !== b.run.endedAt ||
      a.run.detail !== b.run.detail ||
      !sameTags(a.run.tags, b.run.tags)
    ) {
      return false;
    }
  }
  return true;
}

// Reuses each environment's live workflow subscription once and suppresses re-renders when
// non-discussion workflows update.
const sidebarDiscussionsByEnvironmentsAtom = Atom.family((idsKey: string) =>
  Atom.make((get): ReadonlyArray<SidebarDiscussionItem> => {
    if (idsKey === "") return EMPTY_DISCUSSIONS;
    const environmentIds = idsKey.split("\n") as EnvironmentId[];
    const runsByEnvironment: Array<readonly [EnvironmentId, ReadonlyArray<WorkflowRun>]> = [];
    for (const environmentId of environmentIds) {
      const snapshot = AsyncResult.getOrElse(
        get(serverEnvironment.workflowsLive({ environmentId, input: {} })),
        () => null,
      );
      if (snapshot !== null && snapshot.runs.length > 0) {
        runsByEnvironment.push([environmentId, snapshot.runs]);
      }
    }
    const next =
      runsByEnvironment.length === 0
        ? EMPTY_DISCUSSIONS
        : collectSidebarDiscussions({ runsByEnvironment });
    const previous = Option.getOrNull(get.self<ReadonlyArray<SidebarDiscussionItem>>());
    return previous !== null && sameSidebarDiscussions(previous, next) ? previous : next;
  }).pipe(Atom.withLabel(`sidebar-discussions:${idsKey}`)),
);

export function useActiveEnvironmentDiscussions(
  workflowEnvironmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<SidebarDiscussionItem> {
  return useAtomValue(
    sidebarDiscussionsByEnvironmentsAtom(environmentIdsKey(workflowEnvironmentIds)),
  );
}

export function useSidebarDiscussions(
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
): ReadonlyArray<SidebarDiscussionItem> {
  const workflowEnvironmentIds = connectedEnvironmentIds.filter(
    (environmentId) => serverConfigs.get(environmentId)?.settings.workflowsEnabled === true,
  );
  return useActiveEnvironmentDiscussions(workflowEnvironmentIds);
}
