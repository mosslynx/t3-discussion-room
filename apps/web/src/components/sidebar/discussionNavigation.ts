import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { type AnyRouter, useLocation } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { readThreadShell } from "../../state/entities";
import { isThreadPoppedOut } from "../../threadPopoutStore";
import {
  buildThreadRouteParams,
  isThreadRoutePathname,
  resolveThreadRouteTarget,
} from "../../threadRoutes";
import {
  type DiscussionSourceParam,
  discussionSearchParamValue,
  selectDiscussionRoomSearchParam,
  selectDiscussionSearchParam,
  selectDiscussionSourceSearchParam,
} from "../chat/discussion.logic";
import {
  getAppModalReturnDiscussionParam,
  getAppModalReturnDiscussionRoomParam,
} from "./mainAppLocation";

export function isDraftRoutePathname(pathname: string, draftId: string): boolean {
  const parts = pathname.replace(/\/$/, "").split("/");
  if (parts.length !== 3 || parts[0] !== "" || parts[1] !== "draft") return false;
  try {
    return decodeURIComponent(parts[2]!) === draftId;
  } catch {
    return false;
  }
}

interface PendingDiscussionNavigation {
  readonly token: number;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly param: string;
}

let nextPendingToken = 0;
let pendingDiscussion: PendingDiscussionNavigation | null = null;
const pendingListeners = new Set<() => void>();

function setPendingDiscussion(next: PendingDiscussionNavigation | null) {
  pendingDiscussion = next;
  for (const listener of pendingListeners) listener();
}

function subscribePendingDiscussion(listener: () => void) {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
}

function readPendingDiscussion() {
  return pendingDiscussion;
}

/**
 * Bridges the single tick between `handleNewThread` pushing `/draft/$draftId` and
 * our `replace: true` writing `?discussion=...`, so the empty draft hero never flashes.
 */
export function usePendingDiscussionParam(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): string | null {
  const pending = useSyncExternalStore(
    subscribePendingDiscussion,
    readPendingDiscussion,
    readPendingDiscussion,
  );
  if (
    pending === null ||
    projectId === null ||
    pending.environmentId !== environmentId ||
    pending.projectId !== projectId
  ) {
    return null;
  }
  return pending.param;
}

/**
 * Reads `?discussion=` only when the router location belongs to this chat route.
 * Returns `undefined` while another route (such as Settings over this thread) is active.
 */
export function useRouteDiscussionParam(
  routeKind: "server" | "draft",
  environmentId: EnvironmentId,
  threadId: ThreadId,
  draftId: DraftId | null,
): string | null | undefined {
  return useLocation({
    select: (location) => {
      const matches =
        routeKind === "draft" && draftId !== null
          ? isDraftRoutePathname(location.pathname, draftId)
          : isThreadRoutePathname(location.pathname, scopeThreadRef(environmentId, threadId));
      return matches ? selectDiscussionSearchParam(location) : undefined;
    },
  });
}

/**
 * Reads `?discussionSource=` only when the router location belongs to this server thread route.
 * Returns `undefined` while another route (such as Settings over this thread) is active.
 */
export function useRouteDiscussionSourceParam(
  routeKind: "server" | "draft",
  environmentId: EnvironmentId,
  threadId: ThreadId,
): DiscussionSourceParam | null | undefined {
  return useLocation({
    select: (location) => {
      if (routeKind !== "server") return null;
      const matches = isThreadRoutePathname(
        location.pathname,
        scopeThreadRef(environmentId, threadId),
      );
      return matches ? selectDiscussionSourceSearchParam(location) : undefined;
    },
  });
}

/**
 * Reads `?discussionRoom=` only when the router location belongs to this server thread route.
 * Returns `undefined` while another route (such as Settings over this thread) is active.
 */
export function useRouteDiscussionRoomParam(
  routeKind: "server" | "draft",
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null | undefined {
  return useLocation({
    select: (location) => {
      if (routeKind !== "server") return null;
      const matches = isThreadRoutePathname(
        location.pathname,
        scopeThreadRef(environmentId, threadId),
      );
      return matches ? selectDiscussionRoomSearchParam(location) : undefined;
    },
  });
}

/** Settings and Usage render over the route that opened them; keep its `?discussion=` active. */
export function useShownDiscussionParam(modalOpen: boolean): string | null {
  const locationParam = useLocation({ select: selectDiscussionSearchParam });
  const [backgroundParam, setBackgroundParam] = useState<string | null>(() =>
    modalOpen ? getAppModalReturnDiscussionParam() : locationParam,
  );
  if (!modalOpen && backgroundParam !== locationParam) {
    setBackgroundParam(locationParam);
  }
  return modalOpen ? backgroundParam : locationParam;
}

/** Settings and Usage render over the route that opened them; keep its `?discussionRoom=` active. */
export function useShownDiscussionRoomParam(modalOpen: boolean): string | null {
  const locationParam = useLocation({ select: selectDiscussionRoomSearchParam });
  const [backgroundParam, setBackgroundParam] = useState<string | null>(() =>
    modalOpen ? getAppModalReturnDiscussionRoomParam() : locationParam,
  );
  if (!modalOpen && backgroundParam !== locationParam) {
    setBackgroundParam(locationParam);
  }
  return modalOpen ? backgroundParam : locationParam;
}

export async function openProjectDiscussion(input: {
  readonly router: AnyRouter;
  readonly handleNewThread: NewThreadHandler;
  readonly projectRef: ScopedProjectRef;
  readonly runId: string | null;
}): Promise<void> {
  const { router, handleNewThread, projectRef, runId } = input;
  const nextParam = discussionSearchParamValue(runId);
  const currentTarget = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const currentParam = selectDiscussionSearchParam(router.state.location);

  if (currentTarget?.kind === "server") {
    const shell = readThreadShell(currentTarget.threadRef);
    if (
      shell !== null &&
      !isThreadPoppedOut(currentTarget.threadRef) &&
      shell.environmentId === projectRef.environmentId &&
      shell.projectId === projectRef.projectId
    ) {
      const currentSource = selectDiscussionSourceSearchParam(router.state.location);
      if (currentParam === nextParam && currentSource === null) return;
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(currentTarget.threadRef),
        search: { discussion: nextParam },
      });
      return;
    }
  } else if (currentTarget?.kind === "draft") {
    const session = useComposerDraftStore.getState().getDraftSession(currentTarget.draftId);
    if (
      session !== null &&
      session.promotedTo == null &&
      session.environmentId === projectRef.environmentId &&
      session.projectId === projectRef.projectId
    ) {
      if (currentParam === nextParam) return;
      await router.navigate({
        to: "/draft/$draftId",
        params: { draftId: currentTarget.draftId },
        search: { discussion: nextParam },
      });
      return;
    }
  }

  const token = (nextPendingToken += 1);
  setPendingDiscussion({
    token,
    environmentId: projectRef.environmentId,
    projectId: projectRef.projectId,
    param: nextParam,
  });
  try {
    const opened = await handleNewThread(projectRef, { search: { discussion: nextParam } });
    if (
      opened !== null &&
      pendingDiscussion?.token === token &&
      (!isDraftRoutePathname(router.state.location.pathname, opened.draftId) ||
        selectDiscussionSearchParam(router.state.location) !== nextParam)
    ) {
      await router.navigate({
        to: "/draft/$draftId",
        params: { draftId: opened.draftId },
        search: { discussion: nextParam },
        replace: true,
      });
    }
  } finally {
    if (pendingDiscussion?.token === token) {
      setPendingDiscussion(null);
    }
  }
}
