import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  discussionContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";

export type ThreadContextDropRef = ScopedThreadRef & {
  readonly kind?: "thread" | undefined;
  readonly title?: string | undefined;
};

export interface DiscussionContextDropRef {
  readonly kind: "discussion";
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title?: string | undefined;
}

export type ConversationContextDropItem = ThreadContextDropRef | DiscussionContextDropRef;

export function isDiscussionContextDropRef(
  ref: ConversationContextDropItem,
): ref is DiscussionContextDropRef {
  return ref.kind === "discussion";
}

export function droppedThreadContextRecord(
  ref: ThreadContextDropRef,
  shell: { readonly title: string } | null,
) {
  const title = ref.title ?? shell?.title;
  return title === undefined ? null : threadContextRecord(ref, title);
}

export function droppedDiscussionContextRecord(
  ref: DiscussionContextDropRef,
  cachedTitle?: string | undefined,
) {
  const title = ref.title?.trim() || cachedTitle?.trim() || "Discussion";
  return discussionContextRecord({ environmentId: ref.environmentId, runId: ref.runId }, title);
}
