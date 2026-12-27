import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_PINNED_TAG,
  DISCUSSION_WORKFLOW,
  discussionProjectTag,
  type WorkflowRun,
} from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import { sidebarDiscussionKey, type SidebarDiscussionItem } from "../chat/discussion.logic";
import {
  buildSidebarDiscussionMenuItems,
  discussionLifecycleStatus,
  partitionSidebarDiscussionGroups,
  visibleArchivedSidebarDiscussions,
} from "./sidebarDiscussions.logic";

const ENV_ID = EnvironmentId.make("local");
const PROJECT_ID = ProjectId.make("project-1");

function makeDiscussion(
  runId: string,
  overrides: Partial<WorkflowRun> = {},
): SidebarDiscussionItem {
  return {
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    run: {
      runId,
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: `Discussion ${runId}`,
      status: "waiting",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      tags: [discussionProjectTag(PROJECT_ID)],
      startedAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
      endedAt: null,
      ...overrides,
    },
  };
}

describe("discussionLifecycleStatus", () => {
  it("prioritizes ended over archived, then paused, running, and waiting", () => {
    expect(
      discussionLifecycleStatus(
        makeDiscussion("legacy-ended-and-archived", {
          status: "cancelled",
          endedAt: "2026-06-01T11:00:00.000Z",
          tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_ARCHIVED_TAG],
        }).run,
      ),
    ).toBe("ended");

    expect(
      discussionLifecycleStatus(
        makeDiscussion("archived-running", {
          status: "running",
          tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_ARCHIVED_TAG],
        }).run,
      ),
    ).toBe("archived");

    expect(discussionLifecycleStatus(makeDiscussion("paused", { status: "paused" }).run)).toBe(
      "paused",
    );
    expect(discussionLifecycleStatus(makeDiscussion("running", { status: "running" }).run)).toBe(
      "running",
    );
    expect(discussionLifecycleStatus(makeDiscussion("waiting", { status: "waiting" }).run)).toBe(
      "waiting",
    );
  });
});

describe("partitionSidebarDiscussionGroups", () => {
  it("partitions pinned, active, and archived/ended while preserving relative order", () => {
    const pinnedFirst = makeDiscussion("pin-1", {
      tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_PINNED_TAG],
    });
    const activeFirst = makeDiscussion("act-1");
    const archivedPinnedConflict = makeDiscussion("arch-pin", {
      tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_PINNED_TAG, DISCUSSION_ARCHIVED_TAG],
    });
    const pinnedSecond = makeDiscussion("pin-2", {
      tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_PINNED_TAG],
    });
    const legacyEndedPinned = makeDiscussion("end-pin", {
      status: "cancelled",
      endedAt: "2026-06-01T12:00:00.000Z",
      tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_PINNED_TAG],
    });
    const activeSecond = makeDiscussion("act-2");

    const groups = partitionSidebarDiscussionGroups([
      pinnedFirst,
      activeFirst,
      archivedPinnedConflict,
      pinnedSecond,
      legacyEndedPinned,
      activeSecond,
    ]);

    expect(groups.pinned.map((d) => d.run.runId)).toEqual(["pin-1", "pin-2"]);
    expect(groups.active.map((d) => d.run.runId)).toEqual(["act-1", "act-2"]);
    expect(groups.archived.map((d) => d.run.runId)).toEqual(["arch-pin", "end-pin"]);
  });
});

describe("visibleArchivedSidebarDiscussions", () => {
  it("keeps the active archived or ended discussion visible even while the shelf is collapsed", () => {
    const archived = makeDiscussion("arch-1", {
      tags: [discussionProjectTag(PROJECT_ID), DISCUSSION_ARCHIVED_TAG],
    });
    const ended = makeDiscussion("end-1", {
      status: "completed",
      endedAt: "2026-06-01T12:00:00.000Z",
    });

    expect(
      visibleArchivedSidebarDiscussions({
        archivedDiscussions: [archived, ended],
        activeDiscussionKey: null,
        archivedShelfExpanded: false,
      }),
    ).toEqual([]);

    expect(
      visibleArchivedSidebarDiscussions({
        archivedDiscussions: [archived, ended],
        activeDiscussionKey: sidebarDiscussionKey(ENV_ID, "end-1"),
        archivedShelfExpanded: false,
      }).map((d) => d.run.runId),
    ).toEqual(["end-1"]);

    expect(
      visibleArchivedSidebarDiscussions({
        archivedDiscussions: [archived, ended],
        activeDiscussionKey: null,
        archivedShelfExpanded: true,
      }).map((d) => d.run.runId),
    ).toEqual(["arch-1", "end-1"]);
  });
});

describe("buildSidebarDiscussionMenuItems", () => {
  const copyGroup = [
    { id: "copy-link", label: "Copy link", separatorBefore: true },
    {
      id: "copy",
      label: "Copy other",
      children: [{ id: "copy-id", label: "Discussion ID" }],
    },
  ];

  it("returns navigation and read-only copy items when updates are not permitted", () => {
    expect(
      buildSidebarDiscussionMenuItems({
        status: "waiting",
        isPinned: false,
        canUpdate: false,
        confirmsDelete: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      ...copyGroup,
    ]);
  });

  it("builds grouped actions with separators and destructive delete for active, pinned, archived, and ended runs", () => {
    expect(
      buildSidebarDiscussionMenuItems({
        status: "running",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
        hasPath: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "pin", label: "Pin", separatorBefore: true },
      { id: "rename", label: "Rename…" },
      { id: "copy-link", label: "Copy link", separatorBefore: true },
      {
        id: "copy",
        label: "Copy other",
        children: [
          { id: "copy-path", label: "Path" },
          { id: "copy-id", label: "Discussion ID" },
        ],
      },
      { id: "archive", label: "Archive", separatorBefore: true },
      { id: "delete", label: "Delete…", destructive: true },
    ]);

    expect(
      buildSidebarDiscussionMenuItems({
        status: "waiting",
        isPinned: true,
        canUpdate: true,
        confirmsDelete: false,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "unpin", label: "Unpin", separatorBefore: true },
      { id: "rename", label: "Rename…" },
      ...copyGroup,
      { id: "archive", label: "Archive", separatorBefore: true },
      { id: "delete", label: "Delete", destructive: true },
    ]);

    expect(
      buildSidebarDiscussionMenuItems({
        status: "archived",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: false,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "pin", label: "Pin", separatorBefore: true },
      { id: "rename", label: "Rename…" },
      ...copyGroup,
      { id: "unarchive", label: "Unarchive", separatorBefore: true },
      { id: "delete", label: "Delete", destructive: true },
    ]);

    expect(
      buildSidebarDiscussionMenuItems({
        status: "ended",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "rename", label: "Rename…", separatorBefore: true },
      ...copyGroup,
      { id: "reopen", label: "Reopen", separatorBefore: true },
      { id: "delete", label: "Delete…", destructive: true },
    ]);
  });

  it("omits inline rename when opened from search results without leaving orphan separators", () => {
    expect(
      buildSidebarDiscussionMenuItems({
        status: "waiting",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: true,
        fromSearch: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "pin", label: "Pin", separatorBefore: true },
      ...copyGroup,
      { id: "archive", label: "Archive", separatorBefore: true },
      { id: "delete", label: "Delete…", destructive: true },
    ]);

    expect(
      buildSidebarDiscussionMenuItems({
        status: "ended",
        isPinned: false,
        canUpdate: true,
        confirmsDelete: false,
        fromSearch: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      ...copyGroup,
      { id: "reopen", label: "Reopen", separatorBefore: true },
      { id: "delete", label: "Delete", destructive: true },
    ]);
  });

  it("adds Add to chat before Copy link when canAddToChat is true", () => {
    expect(
      buildSidebarDiscussionMenuItems({
        status: "waiting",
        isPinned: false,
        canUpdate: false,
        canAddToChat: true,
        confirmsDelete: true,
      }),
    ).toEqual([
      { id: "open-discussion", label: "Open discussion" },
      { id: "open-run", label: "Open run" },
      { id: "add-to-chat", label: "Add to chat", separatorBefore: true },
      { id: "copy-link", label: "Copy link" },
      {
        id: "copy",
        label: "Copy other",
        children: [{ id: "copy-id", label: "Discussion ID" }],
      },
    ]);
  });
});
