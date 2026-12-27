import { memo, useRef } from "react";
import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { act, render } from "../../../test/render";
import {
  THREAD_CONTEXT_DROP_EVENT,
  addConversationToActiveChat,
  canAddConversationToActiveChat,
  threadContextDropTargetProps,
  useThreadContextDrop,
} from "./threadContextDrag";
import {
  isDiscussionContextDropRef,
  type ConversationContextDropItem,
} from "./threadContextDrop.logic";

const ENVIRONMENT_ID = "environment-local" as EnvironmentId;
const LINKED_ENVIRONMENT_ID = "environment-linked" as EnvironmentId;
const UNLINKED_ENVIRONMENT_ID = "environment-unlinked" as EnvironmentId;

// ChatComposer is memoized and reused across thread navigation; each render's
// drop callback must write into the draft of the thread it last rendered.
const ComposerDropTarget = memo(function ComposerDropTarget({
  draftKey,
  drafts,
  meta,
}: {
  draftKey: string;
  drafts: Map<string, Array<string>>;
  meta?: Parameters<typeof threadContextDropTargetProps>[0];
}) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  useThreadContextDrop(targetRef, ENVIRONMENT_ID, draftKey, (refs, isActive) => {
    if (!isActive()) return;
    drafts
      .get(draftKey)
      ?.push(
        ...refs.map((ref) =>
          isDiscussionContextDropRef(ref) ? `discussion:${ref.runId}` : ref.threadId,
        ),
      );
  });
  return (
    <div
      data-drop-target
      ref={targetRef}
      style={{ width: 100, height: 40 }}
      {...(meta ? threadContextDropTargetProps(meta) : {})}
    />
  );
});

describe("useThreadContextDrop", () => {
  it("drops into the last rendered thread's draft when the memoized target is reused", async () => {
    const drafts = new Map<string, Array<string>>([
      ["thread-a", []],
      ["thread-b", []],
    ]);

    await using screen = await render(<ComposerDropTarget draftKey="thread-a" drafts={drafts} />);
    await screen.rerender(<ComposerDropTarget draftKey="thread-b" drafts={drafts} />);

    const dropped: ScopedThreadRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };
    const target = screen.container.querySelector("[data-drop-target]");
    expect(target).not.toBeNull();
    await act(() => {
      target!.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: [dropped] }));
    });

    expect(drafts.get("thread-b")).toEqual(["thread-dropped"]);
    expect(drafts.get("thread-a")).toEqual([]);
  });

  it("enforces add-to-chat eligibility and delivers discussion and thread items to the active composer", async () => {
    const drafts = new Map<string, Array<string>>([
      ["disc-1", []],
      ["thread-1", []],
    ]);

    await using screen = await render(
      <ComposerDropTarget
        draftKey="disc-1"
        drafts={drafts}
        meta={{
          environmentId: ENVIRONMENT_ID,
          mode: "discussion",
          activeDiscussionRunId: "disc-1",
          linkedEnvironmentIds: [LINKED_ENVIRONMENT_ID],
        }}
      />,
    );

    // Discussion rooms allow same-machine other discussions and threads, but block self and remote.
    expect(
      canAddConversationToActiveChat({
        kind: "discussion",
        environmentId: ENVIRONMENT_ID,
        runId: "disc-1",
      }),
    ).toBe(false);
    expect(
      canAddConversationToActiveChat({
        kind: "discussion",
        environmentId: ENVIRONMENT_ID,
        runId: "disc-2",
      }),
    ).toBe(true);
    expect(
      canAddConversationToActiveChat({
        kind: "discussion",
        environmentId: LINKED_ENVIRONMENT_ID,
        runId: "disc-remote",
      }),
    ).toBe(false);
    expect(
      canAddConversationToActiveChat({
        environmentId: ENVIRONMENT_ID,
        threadId: "thread-impl" as ThreadId,
      }),
    ).toBe(true);

    const droppedItems: ConversationContextDropItem[] = [
      { kind: "discussion", environmentId: ENVIRONMENT_ID, runId: "disc-2", title: "API Plan" },
      { environmentId: ENVIRONMENT_ID, threadId: "thread-impl" as ThreadId, title: "Impl" },
    ];
    await act(() => {
      expect(addConversationToActiveChat(droppedItems)).toBe(true);
    });
    expect(drafts.get("disc-1")).toEqual(["discussion:disc-2", "thread-impl"]);

    // Normal threads allow local and linked-machine discussions, but reject unlinked discussions and self-thread.
    await screen.rerender(
      <ComposerDropTarget
        draftKey="thread-1"
        drafts={drafts}
        meta={{
          environmentId: ENVIRONMENT_ID,
          mode: "thread",
          activeThreadId: "thread-1",
          linkedEnvironmentIds: [LINKED_ENVIRONMENT_ID],
        }}
      />,
    );
    expect(
      canAddConversationToActiveChat({
        kind: "discussion",
        environmentId: LINKED_ENVIRONMENT_ID,
        runId: "disc-linked",
      }),
    ).toBe(true);
    expect(
      canAddConversationToActiveChat({
        kind: "discussion",
        environmentId: UNLINKED_ENVIRONMENT_ID,
        runId: "disc-unlinked",
      }),
    ).toBe(false);
    expect(
      canAddConversationToActiveChat({
        environmentId: ENVIRONMENT_ID,
        threadId: "thread-1" as ThreadId,
      }),
    ).toBe(false);
  });
});
