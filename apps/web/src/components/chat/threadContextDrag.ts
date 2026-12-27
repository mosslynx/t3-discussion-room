import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import {
  isDiscussionContextDropRef,
  type ConversationContextDropItem,
} from "./threadContextDrop.logic";

export const THREAD_CONTEXT_DROP_EVENT = "t3-thread-context-drop";

export function useThreadContextDrop(
  targetRef: RefObject<EventTarget | null>,
  environmentId: EnvironmentId,
  targetKey: string,
  onDrop: (refs: ReadonlyArray<ConversationContextDropItem>, isActive: () => boolean) => void,
) {
  const handleDrop = useEffectEvent(onDrop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the target element to thread-context drop events and marks old drops inactive
  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    let active = true;
    const listener = (event: Event) =>
      handleDrop(
        (event as CustomEvent<ReadonlyArray<ConversationContextDropItem>>).detail,
        () => active,
      );
    target.addEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    return () => {
      active = false;
      target.removeEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new environment or target ends the previous listener, so isActive reports false to drops still in flight for it.
    environmentId,
    targetKey,
    targetRef,
  ]);
}

const DROP_TARGET_ATTRIBUTE = "data-thread-context-drop";
const DROP_OVER_ATTRIBUTE = "data-thread-context-over";
const DROP_ENV_ATTRIBUTE = "data-thread-context-drop-env";
const DROP_MODE_ATTRIBUTE = "data-thread-context-drop-mode";
const DROP_THREAD_ATTRIBUTE = "data-thread-context-drop-thread";
const DROP_DISCUSSION_ATTRIBUTE = "data-thread-context-drop-discussion";
const DROP_LINKED_ENVS_ATTRIBUTE = "data-thread-context-drop-linked-envs";
const HIDDEN_ANCESTOR_SELECTOR = '[aria-hidden="true"], [inert]';

export interface ThreadContextDragGhost {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
}

let ghost: ThreadContextDragGhost | null = null;
const listeners = new Set<() => void>();

function setGhost(next: ThreadContextDragGhost | null) {
  if (ghost === next) return;
  ghost = next;
  for (const listener of listeners) listener();
}

export function useThreadContextDragGhost(): ThreadContextDragGhost | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ghost,
    () => null,
  );
}

let overTarget: HTMLElement | null = null;

function findDropTarget(
  point: { x: number; y: number },
  ownerDocument: Document = document,
): HTMLElement | null {
  return (
    ownerDocument
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>(`[${DROP_TARGET_ATTRIBUTE}]`) ?? null
  );
}

export function findActiveConversationDropTarget(
  ownerDocument: Document = document,
): HTMLElement | null {
  const candidates = ownerDocument.querySelectorAll<HTMLElement>(`[${DROP_TARGET_ATTRIBUTE}]`);
  for (const candidate of candidates) {
    if (candidate.closest(HIDDEN_ANCESTOR_SELECTOR) !== null) continue;
    if (candidate.getClientRects().length === 0) continue;
    return candidate;
  }
  return null;
}

export function canAddConversationToActiveChat(
  item: ConversationContextDropItem,
  ownerDocument: Document = document,
): boolean {
  const target = findActiveConversationDropTarget(ownerDocument);
  if (!target) return false;
  const targetEnv = target.getAttribute(DROP_ENV_ATTRIBUTE);
  const mode = target.getAttribute(DROP_MODE_ATTRIBUTE);
  if (!targetEnv || !mode) return true;
  if (mode === "discussion") {
    if (item.environmentId !== targetEnv) return false;
    if (isDiscussionContextDropRef(item)) {
      const activeRunId = target.getAttribute(DROP_DISCUSSION_ATTRIBUTE);
      return !activeRunId || item.runId !== activeRunId;
    }
    const activeThreadId = target.getAttribute(DROP_THREAD_ATTRIBUTE);
    return !activeThreadId || item.threadId !== activeThreadId;
  }
  if (isDiscussionContextDropRef(item)) {
    if (item.environmentId === targetEnv) return true;
    const linked = (target.getAttribute(DROP_LINKED_ENVS_ATTRIBUTE) ?? "").split("\n");
    return linked.includes(item.environmentId);
  }
  const activeThreadId = target.getAttribute(DROP_THREAD_ATTRIBUTE);
  return !(item.environmentId === targetEnv && activeThreadId && item.threadId === activeThreadId);
}

export function addConversationToActiveChat(
  items: ReadonlyArray<ConversationContextDropItem>,
  ownerDocument: Document = document,
): boolean {
  if (items.length === 0) return false;
  const target = findActiveConversationDropTarget(ownerDocument);
  if (!target) return false;
  target.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: items }));
  return true;
}

export function moveThreadContextDrag(
  point: { x: number; y: number },
  label: { title: string; count: number },
  ownerDocument: Document = document,
) {
  const target = findDropTarget(point, ownerDocument);
  if (target !== overTarget) {
    overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
    target?.setAttribute(DROP_OVER_ATTRIBUTE, "true");
    overTarget = target;
  }
  setGhost({ x: point.x, y: point.y, ...label });
}

export function endThreadContextDrag() {
  overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
  overTarget = null;
  setGhost(null);
}

export function dropThreadContext(
  point: { x: number; y: number },
  items: ReadonlyArray<ConversationContextDropItem>,
  ownerDocument: Document = document,
): boolean {
  const target = findDropTarget(point, ownerDocument);
  if (!target || items.length === 0) return false;
  target.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: items }));
  return true;
}

export function threadContextDropTargetProps(meta?: {
  readonly environmentId: EnvironmentId;
  readonly mode: "thread" | "discussion";
  readonly activeThreadId?: string | null | undefined;
  readonly activeDiscussionRunId?: string | null | undefined;
  readonly linkedEnvironmentIds?: ReadonlyArray<EnvironmentId> | undefined;
}) {
  return {
    [DROP_TARGET_ATTRIBUTE]: "true",
    ...(meta
      ? {
          [DROP_ENV_ATTRIBUTE]: meta.environmentId,
          [DROP_MODE_ATTRIBUTE]: meta.mode,
          ...(meta.activeThreadId ? { [DROP_THREAD_ATTRIBUTE]: meta.activeThreadId } : {}),
          ...(meta.activeDiscussionRunId
            ? { [DROP_DISCUSSION_ATTRIBUTE]: meta.activeDiscussionRunId }
            : {}),
          ...(meta.linkedEnvironmentIds && meta.linkedEnvironmentIds.length > 0
            ? { [DROP_LINKED_ENVS_ATTRIBUTE]: meta.linkedEnvironmentIds.join("\n") }
            : {}),
        }
      : {}),
  } as const;
}
