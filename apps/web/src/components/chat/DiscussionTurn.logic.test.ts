import {
  MessageId,
  NodeId,
  PlanId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import {
  deriveDiscussionTurnActivity,
  discussionContinuationTurnItems,
  expandRestartContinuationRunIds,
} from "./DiscussionTurn.logic";

const threadId = ThreadId.make("thread-1");
const run1 = RunId.make("run-1");
const run2 = RunId.make("run-2");
const run3 = RunId.make("run-3");
const otherRun = RunId.make("run-other");
const now = DateTime.makeUnsafe("2026-06-01T10:00:00.000Z");

function projectedRow(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
}

function baseFields(id: string, ordinal: number, runId: RunId = run1) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
  };
}

describe("expandRestartContinuationRunIds", () => {
  it("expands multi-hop continuation chains forward and backward", () => {
    const runs = [
      { id: run1 },
      { id: run2, restartContinuationOfRunId: run1 },
      { id: run3, restartContinuationOfRunId: run2 },
      { id: otherRun },
    ];

    expect([...expandRestartContinuationRunIds(run1, runs)]).toEqual([run1, run2, run3]);
    expect([...expandRestartContinuationRunIds(run3, runs)]).toEqual([run3, run2, run1]);
  });

  it("scopes items across all matched continuation run IDs and drops user messages", () => {
    const rows = [
      projectedRow(
        {
          ...baseFields("user-1", 0, run1),
          type: "user_message",
          status: "completed",
          messageId: MessageId.make("msg-u1"),
          text: "prompt",
          inputIntent: "turn_start",
          createdBy: "user",
          creationSource: "web",
          attachments: [],
        },
        0,
      ),
      projectedRow(
        {
          ...baseFields("reason-1", 1, run1),
          type: "reasoning",
          status: "completed",
          streaming: false,
          text: "Initial thought before restart",
        },
        1,
      ),
      projectedRow(
        {
          ...baseFields("cmd-2", 2, run2),
          type: "command_execution",
          status: "completed",
          input: "vp test run",
          exitCode: 0,
        },
        2,
      ),
      projectedRow(
        {
          ...baseFields("other-1", 3, otherRun),
          type: "reasoning",
          status: "completed",
          streaming: false,
          text: "Unrelated turn",
        },
        3,
      ),
    ];

    const matched = expandRestartContinuationRunIds(run1, [
      { id: run1 },
      { id: run2, restartContinuationOfRunId: run1 },
    ]);
    const scoped = discussionContinuationTurnItems(rows, threadId, matched);
    expect(scoped.map((row) => row.item.id)).toEqual(["reason-1", "cmd-2"]);
  });
});

describe("deriveDiscussionTurnActivity", () => {
  it("keeps reasoning alongside tools and settles superseded in-progress reasoning", () => {
    const rows: OrchestrationV2ProjectedTurnItem[] = [
      projectedRow(
        {
          ...baseFields("reason-empty", 0),
          type: "reasoning",
          status: "running",
          completedAt: null,
          streaming: true,
          text: "",
        },
        0,
      ),
      projectedRow(
        {
          ...baseFields("reason-1", 1),
          type: "reasoning",
          status: "running",
          completedAt: null,
          streaming: true,
          text: "**Checking files**\nInspecting DiscussionTurn.tsx",
        },
        1,
      ),
      projectedRow(
        {
          ...baseFields("tool-1", 2),
          type: "command_execution",
          status: "running",
          completedAt: null,
          input: "git status",
        },
        2,
      ),
      projectedRow(
        {
          ...baseFields("reason-omitted", 3, run2),
          type: "reasoning",
          status: "completed",
          streaming: false,
          text: "",
          textOmitted: true,
        },
        3,
      ),
    ];
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: rows,
      optimisticMessages: [],
    });

    const state = deriveDiscussionTurnActivity({
      timelineEntries,
      running: true,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });

    expect(state.allVisibleEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-1",
      "reason-omitted",
    ]);
    expect(state.allVisibleEntries[0]?.toolLifecycleStatus).toBe("completed");
    expect(state.liveEntry?.id).toBe("tool-1");
    expect(state.liveThought?.id).toBe("reason-1");
    expect(state.liveActive).toBe(true);
    expect(state.latestMatchedRunId).toBe(run2);
  });

  it("respects toolCallVisibility in collapsed live preview while preserving full entries on expand and settled activity", () => {
    const rows: OrchestrationV2ProjectedTurnItem[] = [
      projectedRow(
        {
          ...baseFields("reason-1", 0),
          type: "reasoning",
          status: "completed",
          streaming: false,
          text: "**Step 1**\nPlanning the fix.",
        },
        0,
      ),
      projectedRow(
        {
          ...baseFields("tool-ok", 1),
          type: "command_execution",
          status: "completed",
          input: "echo ok",
          exitCode: 0,
        },
        1,
      ),
      projectedRow(
        {
          ...baseFields("tool-fail", 2),
          type: "command_execution",
          status: "failed",
          input: "echo fail",
          exitCode: 1,
        },
        2,
      ),
      projectedRow(
        {
          ...baseFields("err-1", 3),
          type: "error",
          status: "failed",
          failure: {
            class: "provider_error",
            code: "err",
            message: "Provider failed",
            retryable: false,
          },
        },
        3,
      ),
    ];
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: rows,
      optimisticMessages: [],
    });

    const hideSuccessful = deriveDiscussionTurnActivity({
      timelineEntries,
      running: true,
      visibility: "hideSuccessful",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(hideSuccessful.standaloneLiveEntries.map((entry) => entry.id)).toEqual(["err-1"]);
    expect(hideSuccessful.collapsedLiveEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-fail",
    ]);
    expect(hideSuccessful.liveGroupEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-ok",
      "tool-fail",
    ]);

    const hideAll = deriveDiscussionTurnActivity({
      timelineEntries,
      running: true,
      visibility: "hideAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(hideAll.collapsedLiveEntries.map((entry) => entry.id)).toEqual(["reason-1"]);
    expect(hideAll.liveGroupEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-ok",
      "tool-fail",
    ]);

    const zen = deriveDiscussionTurnActivity({
      timelineEntries,
      running: true,
      visibility: "zen",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(zen.collapsedLiveEntries).toEqual([]);
    expect(zen.liveZenPreview).toBe("Step 1");
    expect(zen.liveGroupEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-ok",
      "tool-fail",
    ]);

    const settled = deriveDiscussionTurnActivity({
      timelineEntries,
      running: false,
      visibility: "zen",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(settled.allVisibleEntries.map((entry) => entry.id)).toEqual([
      "reason-1",
      "tool-ok",
      "tool-fail",
      "err-1",
    ]);
  });

  it("omits currently pending approval/user_input requests while retaining resolved ones", () => {
    const pendingApprovalId = RuntimeRequestId.make("req-approval-pending");
    const resolvedApprovalId = RuntimeRequestId.make("req-approval-resolved");
    const rows: OrchestrationV2ProjectedTurnItem[] = [
      projectedRow(
        {
          ...baseFields("approval-pending", 0),
          type: "approval_request",
          status: "waiting",
          completedAt: null,
          requestId: pendingApprovalId,
          requestKind: "command",
          prompt: "Run rm -rf",
        },
        0,
      ),
      projectedRow(
        {
          ...baseFields("approval-resolved", 1),
          type: "approval_request",
          status: "completed",
          requestId: resolvedApprovalId,
          requestKind: "command",
          prompt: "Run git status",
        },
        1,
      ),
    ];
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: rows,
      optimisticMessages: [],
    });

    const state = deriveDiscussionTurnActivity({
      timelineEntries,
      running: true,
      visibility: "showAll",
      awaitingUser: true,
      hasStreamingReply: false,
      pendingApprovalIds: new Set([pendingApprovalId]),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });

    expect(state.allVisibleEntries.map((entry) => entry.id)).toEqual(["approval-resolved"]);
    expect(state.liveActive).toBe(false);
  });

  it("preserves proposed-plan and event entries in chronological order and reports hasActivity for plan/event-only turns", () => {
    const mixedRows: OrchestrationV2ProjectedTurnItem[] = [
      projectedRow(
        {
          ...baseFields("reason-1", 0),
          type: "reasoning",
          status: "completed",
          streaming: false,
          text: "Drafting plan",
        },
        0,
      ),
      projectedRow(
        {
          ...baseFields("plan-1", 1),
          type: "proposed_plan",
          status: "completed",
          streaming: false,
          planId: PlanId.make("plan-id-1"),
          markdown: "# Proposed Plan\n\n1. Ship native activity.",
        },
        1,
      ),
      projectedRow(
        {
          ...baseFields("interrupt-req", 2),
          type: "run_interrupt_request",
          status: "completed",
          message: "Stopped by user",
        },
        2,
      ),
      projectedRow(
        {
          ...baseFields("sub-1", 3),
          type: "subagent",
          status: "completed",
          origin: "app_owned",
          subagentId: NodeId.make("subagent-1"),
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          childThreadId: ThreadId.make("child-1"),
          prompt: "Check diff",
          result: "Looks good",
        },
        3,
      ),
      projectedRow(
        {
          ...baseFields("sub-2", 4),
          type: "subagent",
          status: "completed",
          origin: "app_owned",
          subagentId: NodeId.make("subagent-2"),
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          childThreadId: ThreadId.make("child-2"),
          prompt: "Run tests",
          result: "All green",
        },
        4,
      ),
      projectedRow(
        {
          ...baseFields("cmd-1", 5),
          type: "command_execution",
          status: "completed",
          input: "git status",
          exitCode: 0,
        },
        5,
      ),
    ];

    const mixedEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: mixedRows,
      optimisticMessages: [],
    });

    const settled = deriveDiscussionTurnActivity({
      timelineEntries: mixedEntries,
      running: false,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });

    expect(settled.hasActivity).toBe(true);
    expect(settled.settledRows.map((row) => row.kind)).toEqual([
      "work-batch",
      "proposed-plan",
      "event",
      "work-batch",
    ]);
    const coalescedSubagents = settled.settledRows[2];
    expect(coalescedSubagents?.kind).toBe("event");
    if (coalescedSubagents?.kind === "event") {
      expect(coalescedSubagents.row.subagents?.map((item) => item.item.id)).toEqual([
        "sub-1",
        "sub-2",
      ]);
    }

    const live = deriveDiscussionTurnActivity({
      timelineEntries: mixedEntries,
      running: true,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(live.liveRows.map((row) => row.kind)).toEqual([
      "live-work-group",
      "proposed-plan",
      "event",
      "live-work-group",
    ]);
    const firstLiveGroup = live.liveRows[0];
    const lastLiveGroup = live.liveRows[3];
    expect(firstLiveGroup?.kind === "live-work-group" && firstLiveGroup.isTrigger).toBe(false);
    expect(
      firstLiveGroup?.kind === "live-work-group"
        ? firstLiveGroup.entries.map((entry) => entry.id)
        : [],
    ).toEqual(["reason-1"]);
    expect(lastLiveGroup?.kind === "live-work-group" && lastLiveGroup.isTrigger).toBe(true);
    expect(
      lastLiveGroup?.kind === "live-work-group"
        ? lastLiveGroup.entries.map((entry) => entry.id)
        : [],
    ).toEqual(["cmd-1"]);

    const errorSplitRows: OrchestrationV2ProjectedTurnItem[] = [
      mixedRows[0]!,
      projectedRow(
        {
          ...baseFields("err-mid", 2),
          type: "error",
          status: "failed",
          failure: {
            class: "provider_error",
            code: "err",
            message: "Transient failure",
            retryable: false,
          },
        },
        2,
      ),
      mixedRows[5]!,
    ];
    const errorSplit = deriveDiscussionTurnActivity({
      timelineEntries: deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: errorSplitRows,
        optimisticMessages: [],
      }),
      running: true,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(errorSplit.liveRows.map((row) => row.kind)).toEqual([
      "live-work-group",
      "work-batch",
      "live-work-group",
    ]);
    expect(
      errorSplit.liveRows.map((row) =>
        row.kind === "live-work-group"
          ? { ids: row.entries.map((entry) => entry.id), isTrigger: row.isTrigger }
          : row.kind === "work-batch"
            ? { ids: row.entries.map((entry) => entry.id) }
            : row.kind,
      ),
    ).toEqual([
      { ids: ["reason-1"], isTrigger: false },
      { ids: ["err-mid"] },
      { ids: ["cmd-1"], isTrigger: true },
    ]);

    const planOnlyEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [mixedRows[1]!],
      optimisticMessages: [],
    });
    const planOnly = deriveDiscussionTurnActivity({
      timelineEntries: planOnlyEntries,
      running: false,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(planOnly.hasActivity).toBe(true);
    expect(planOnly.settledRows.map((row) => row.kind)).toEqual(["proposed-plan"]);

    const eventOnlyEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [mixedRows[3]!],
      optimisticMessages: [],
    });
    const eventOnly = deriveDiscussionTurnActivity({
      timelineEntries: eventOnlyEntries,
      running: true,
      visibility: "showAll",
      awaitingUser: false,
      hasStreamingReply: false,
      pendingApprovalIds: new Set(),
      pendingUserInputIds: new Set(),
      fallbackRunId: run1,
    });
    expect(eventOnly.hasActivity).toBe(true);
    expect(eventOnly.liveRows.map((row) => row.kind)).toEqual(["event"]);
  });
});
