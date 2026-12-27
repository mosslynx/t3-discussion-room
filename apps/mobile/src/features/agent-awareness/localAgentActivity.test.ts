import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_WORKFLOW,
  type WorkflowRun,
} from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import {
  createLocalAgentActivityTrackerState,
  reconcileLocalAgentActivity,
  resolveLocalNotificationCoordinatorAction,
} from "./localAgentActivity";

const ENV_ID = EnvironmentId.make("env-1");
const ENV_ID_2 = EnvironmentId.make("env-2");
const PROJECT_ID = ProjectId.make("proj-1");

function makeProject(title = "game", environmentId = ENV_ID): EnvironmentProject {
  return {
    environmentId,
    id: PROJECT_ID,
    title,
  } as unknown as EnvironmentProject;
}

function makeThread(overrides: {
  readonly environmentId?: EnvironmentId;
  readonly id?: string;
  readonly title?: string;
  readonly status?: NonNullable<EnvironmentThreadShell["runtime"]>["status"];
  readonly activeRunId?: string | null;
  readonly latestRunId?: string;
  readonly latestRunStatus?: NonNullable<EnvironmentThreadShell["latestRun"]>["status"];
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly discussionRunId?: string;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly updatedAt?: string;
}): EnvironmentThreadShell {
  const updatedAt = overrides.updatedAt ?? "2026-12-25T13:00:00.000Z";
  return {
    environmentId: overrides.environmentId ?? ENV_ID,
    id: ThreadId.make(overrides.id ?? "thread-1"),
    projectId: PROJECT_ID,
    title: overrides.title ?? "Wave 3B",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    workflowRun: overrides.discussionRunId
      ? {
          runId: overrides.discussionRunId,
          stepName: "reply-1-0-0",
          discussion: true as const,
        }
      : null,
    latestRun: overrides.latestRunStatus
      ? {
          runId: overrides.latestRunId ?? "run-1",
          status: overrides.latestRunStatus,
          requestedAt: updatedAt,
          startedAt: updatedAt,
          completedAt: updatedAt,
          assistantMessageId: null,
        }
      : null,
    runtime: {
      status: overrides.status ?? "idle",
      activeRunId: overrides.activeRunId ?? null,
      providerInstanceId: ProviderInstanceId.make("antigravity"),
      providerName: "Antigravity",
      lastError: null,
      updatedAt,
    },
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    archivedAt: overrides.archivedAt ?? null,
    deletedAt: overrides.deletedAt ?? null,
    updatedAt,
  } as unknown as EnvironmentThreadShell;
}

function makeDiscussion(overrides: {
  readonly environmentId?: EnvironmentId;
  readonly runId?: string;
  readonly title?: string;
  readonly status?: WorkflowRun["status"];
  readonly detail?: string | null;
  readonly updatedAt?: string;
  readonly tags?: ReadonlyArray<string>;
}): { readonly environmentId: EnvironmentId; readonly run: WorkflowRun } {
  const updatedAt = overrides.updatedAt ?? "2026-12-25T13:00:00.000Z";
  return {
    environmentId: overrides.environmentId ?? ENV_ID,
    run: {
      runId: overrides.runId ?? "disc-1",
      workflow: DISCUSSION_WORKFLOW,
      version: 1,
      title: overrides.title ?? "游戏特效讨论室",
      status: overrides.status ?? "waiting",
      detail: overrides.detail ?? null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      ...(overrides.tags ? { tags: [...overrides.tags] } : {}),
      startedAt: updatedAt,
      updatedAt,
      endedAt: null,
    },
  };
}

describe("reconcileLocalAgentActivity", () => {
  const projects = [makeProject("game")];
  const environmentLabels = new Map<EnvironmentId, string>([
    [ENV_ID, "DESKTOP"],
    [ENV_ID_2, "LAPTOP"],
  ]);
  const baseNow = Date.parse("2026-12-25T13:00:00.000Z");

  it("hydrates without firing historical alerts, emits zero bridge calls on identical post-alert renders, and expires the retained card", () => {
    const initial = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [makeThread({ id: "t1", status: "running", title: "Build APK" })],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    expect(initial.shouldDeliver).toBe(true);
    expect(initial.deliveries).toHaveLength(1);
    expect(initial.deliveries[0]?.updateActivity).toBe(true);
    expect(initial.deliveries[0]?.data).toMatchObject({
      active: "true",
      activity_phase: "running",
      activity_path: "/threads/env-1/t1",
      activity_active_count: "1",
      activity_line_0: "Working\tBuild APK\tgame",
    });
    expect(initial.deliveries[0]?.data.alert_id).toBeUndefined();

    // Unchanged state does not redeliver.
    const unchanged = reconcileLocalAgentActivity(initial.state, {
      threads: [makeThread({ id: "t1", status: "running", title: "Build APK" })],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 2_000,
    });
    expect(unchanged.shouldDeliver).toBe(false);

    // Transition to completed emits alert + retained Done card.
    const completed = reconcileLocalAgentActivity(unchanged.state, {
      threads: [
        makeThread({ id: "t1", status: "idle", latestRunStatus: "completed", title: "Build APK" }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 10_000,
    });
    expect(completed.shouldDeliver).toBe(true);
    expect(completed.deliveries).toHaveLength(1);
    expect(completed.deliveries[0]?.updateActivity).toBe(true);
    expect(completed.deliveries[0]?.data).toMatchObject({
      active: "false",
      activity_phase: "completed",
      activity_line_0: "Done\tBuild APK\tgame",
      alert_title: "Build APK",
      alert_body: "Done · game",
      alert_path: "/threads/env-1/t1",
    });
    expect(completed.nextExpiryMs).toBe(baseNow + 10_000 + 180_000);

    // Immediately re-rendering the same state after an alert must NOT trigger a redundant delivery.
    const postAlertSame = reconcileLocalAgentActivity(completed.state, {
      threads: [
        makeThread({ id: "t1", status: "idle", latestRunStatus: "completed", title: "Build APK" }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 11_000,
    });
    expect(postAlertSame.shouldDeliver).toBe(false);
    expect(postAlertSame.deliveries).toHaveLength(0);

    // After retention expires, delivers empty inactive payload to clear the card.
    const expired = reconcileLocalAgentActivity(postAlertSame.state, {
      threads: [
        makeThread({ id: "t1", status: "idle", latestRunStatus: "completed", title: "Build APK" }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 10_000 + 180_001,
    });
    expect(expired.shouldDeliver).toBe(true);
    expect(expired.deliveries[0]?.updateActivity).toBe(true);
    expect(expired.deliveries[0]?.data.active).toBe("false");
    expect(expired.deliveries[0]?.data.activity_line_0).toBeUndefined();
    expect(expired.nextExpiryMs).toBeNull();
  });

  it("emits only one activity update plus alert-only deliveries when multiple alerts fire in one tick", () => {
    const seeded = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [
        makeThread({ id: "t-done", status: "running", title: "Routine run" }),
        makeThread({ id: "t-fail", status: "running", title: "Failing run" }),
        makeThread({ id: "t-approve", status: "running", title: "Needs signoff" }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: true,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    const transitioned = reconcileLocalAgentActivity(seeded.state, {
      threads: [
        makeThread({
          id: "t-done",
          status: "idle",
          latestRunStatus: "completed",
          title: "Routine run",
        }),
        makeThread({
          id: "t-fail",
          status: "failed",
          latestRunStatus: "failed",
          title: "Failing run",
        }),
        makeThread({
          id: "t-approve",
          status: "waiting",
          hasPendingApprovals: true,
          title: "Needs signoff",
        }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: true,
      ongoingEnabled: true,
      nowMs: baseNow + 5_000,
    });

    expect(transitioned.shouldDeliver).toBe(true);
    expect(transitioned.deliveries.map((entry) => entry.data.alert_title)).toEqual([
      "Needs signoff",
      "Failing run",
    ]);
    expect(transitioned.deliveries.map((entry) => entry.updateActivity)).toEqual([true, false]);
    expect(transitioned.deliveries[0]?.data).toMatchObject({
      active: "true",
      activity_phase: "waiting_for_approval",
      activity_path: "/threads/env-1/t-approve",
    });
    expect(transitioned.deliveries[1]?.data.activity_line_0).toBeUndefined();
  });

  it("tracks discussion rooms, rolls up member approvals, omits internal member threads, and links to /discussions/", () => {
    const running = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [
        makeThread({
          id: "member-1",
          title: "Discussion · Antigravity · public",
          status: "running",
          discussionRunId: "disc-99",
        }),
      ],
      projects,
      discussions: [
        makeDiscussion({ runId: "disc-99", title: "Wave 3B 验收讨论", status: "running" }),
      ],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    expect(running.deliveries[0]?.data).toMatchObject({
      active: "true",
      activity_phase: "running",
      activity_path: "/discussions/env-1/disc-99",
      activity_active_count: "1",
      activity_line_0: "Working\tWave 3B 验收讨论\tDiscussion · DESKTOP",
    });
    expect(running.deliveries[0]?.data.activity_line_1).toBeUndefined();

    // Member approval escalates the parent discussion to waiting_for_approval and fires alert.
    const needsApproval = reconcileLocalAgentActivity(running.state, {
      threads: [
        makeThread({
          id: "member-1",
          title: "Discussion · Antigravity · public",
          status: "waiting",
          hasPendingApprovals: true,
          discussionRunId: "disc-99",
        }),
      ],
      projects,
      discussions: [
        makeDiscussion({ runId: "disc-99", title: "Wave 3B 验收讨论", status: "running" }),
      ],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: true,
      ongoingEnabled: true,
      nowMs: baseNow + 3_000,
    });

    expect(needsApproval.shouldDeliver).toBe(true);
    expect(needsApproval.deliveries[0]?.data).toMatchObject({
      active: "true",
      activity_phase: "waiting_for_approval",
      activity_path: "/discussions/env-1/disc-99",
      activity_attention_count: "1",
      alert_path: "/discussions/env-1/disc-99",
      alert_title: "Wave 3B 验收讨论",
      alert_body: "Approval needed · Discussion · DESKTOP",
    });

    // Real workflow engine reports status="waiting" with detail="agent reply-..." while
    // discussion members are actively replying, then detail="message-<turn>" when done.
    const agentStepRunning = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [],
      projects,
      discussions: [
        makeDiscussion({
          runId: "disc-real",
          title: "游戏特效讨论室",
          status: "waiting",
          detail: "agent reply-11-1-0",
        }),
      ],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(agentStepRunning.deliveries[0]?.data).toMatchObject({
      active: "true",
      activity_phase: "running",
      activity_path: "/discussions/env-1/disc-real",
      activity_line_0: "Working\t游戏特效讨论室\tDiscussion · DESKTOP",
    });

    const turnDone = reconcileLocalAgentActivity(agentStepRunning.state, {
      threads: [],
      projects,
      discussions: [
        makeDiscussion({
          runId: "disc-real",
          title: "游戏特效讨论室",
          status: "waiting",
          detail: "message-11",
          updatedAt: "2026-12-25T13:02:00.000Z",
        }),
      ],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 120_000,
    });
    expect(turnDone.deliveries[0]?.data).toMatchObject({
      active: "false",
      activity_phase: "completed",
      alert_title: "游戏特效讨论室",
      alert_body: "Done · Discussion · DESKTOP",
      alert_path: "/discussions/env-1/disc-real",
    });
  });

  it("hydrates threads and discussions independently without firing historical alerts regardless of arrival order", () => {
    // Case A: threads arrive first, historical paused discussion arrives second.
    const threadsFirst = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [makeThread({ id: "t1", status: "idle", title: "Existing thread" })],
      projects,
      discussions: [],
      environmentLabels,
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(threadsFirst.shouldDeliver).toBe(false);

    const discussionsSecond = reconcileLocalAgentActivity(threadsFirst.state, {
      threads: [makeThread({ id: "t1", status: "idle", title: "Existing thread" })],
      projects,
      discussions: [
        makeDiscussion({ runId: "disc-hist", title: "Old paused discussion", status: "paused" }),
      ],
      environmentLabels,
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 1_000,
    });
    expect(discussionsSecond.shouldDeliver).toBe(true);
    expect(discussionsSecond.deliveries[0]?.data.activity_phase).toBe("waiting_for_input");
    expect(discussionsSecond.deliveries[0]?.data.alert_id).toBeUndefined();

    // Case B: discussions arrive first, historical member approval thread arrives second.
    const discussionsFirst = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [],
      projects,
      discussions: [
        makeDiscussion({ runId: "disc-live", title: "Active room", status: "running" }),
      ],
      environmentLabels,
      readyThreadEnvironmentIds: [],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(discussionsFirst.deliveries[0]?.data.alert_id).toBeUndefined();

    const memberApprovalArrives = reconcileLocalAgentActivity(discussionsFirst.state, {
      threads: [
        makeThread({
          id: "member-hist",
          status: "waiting",
          hasPendingApprovals: true,
          discussionRunId: "disc-live",
        }),
      ],
      projects,
      discussions: [
        makeDiscussion({ runId: "disc-live", title: "Active room", status: "running" }),
      ],
      environmentLabels,
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 1_000,
    });
    expect(memberApprovalArrives.deliveries[0]?.data.activity_phase).toBe("waiting_for_approval");
    expect(memberApprovalArrives.deliveries[0]?.data.alert_id).toBeUndefined();

    // Case C: empty environment hydrates via ready*EnvironmentIds and alerts on the first new run.
    const emptyHydrated = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(emptyHydrated.shouldDeliver).toBe(false);

    const firstLiveApproval = reconcileLocalAgentActivity(emptyHydrated.state, {
      threads: [
        makeThread({
          id: "first-thread",
          status: "waiting",
          hasPendingApprovals: true,
          title: "Brand new thread",
        }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 2_000,
    });
    expect(firstLiveApproval.deliveries[0]?.data.alert_title).toBe("Brand new thread");
  });

  it("prunes retained terminal items when threads or discussions are archived, deleted, or their environment is disabled", () => {
    const running = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [
        makeThread({ id: "t1", status: "running", title: "Archived soon" }),
        makeThread({ id: "t-del", status: "running", title: "Deleted soon" }),
        makeThread({
          environmentId: ENV_ID_2,
          id: "t2",
          status: "running",
          title: "Other machine",
        }),
      ],
      projects: [makeProject("game", ENV_ID), makeProject("ops", ENV_ID_2)],
      discussions: [makeDiscussion({ runId: "disc-arch", title: "Temp room", status: "running" })],
      environmentLabels,
      enabledEnvironmentIds: new Set([ENV_ID, ENV_ID_2]),
      alertsEnabled: false,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    const finished = reconcileLocalAgentActivity(running.state, {
      threads: [
        makeThread({
          id: "t1",
          status: "idle",
          latestRunStatus: "completed",
          title: "Archived soon",
        }),
        makeThread({
          id: "t-del",
          status: "idle",
          latestRunStatus: "completed",
          title: "Deleted soon",
        }),
        makeThread({
          environmentId: ENV_ID_2,
          id: "t2",
          status: "idle",
          latestRunStatus: "completed",
          title: "Other machine",
        }),
      ],
      projects: [makeProject("game", ENV_ID), makeProject("ops", ENV_ID_2)],
      discussions: [makeDiscussion({ runId: "disc-arch", title: "Temp room", status: "waiting" })],
      environmentLabels,
      enabledEnvironmentIds: new Set([ENV_ID, ENV_ID_2]),
      alertsEnabled: false,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 5_000,
    });
    expect(finished.deliveries[0]?.data.activity_line_3).toBeDefined();

    // Archive thread t1, hard-delete t-del (absent from threads), archive discussion disc-arch, and disable ENV_ID_2.
    const pruned = reconcileLocalAgentActivity(finished.state, {
      threads: [
        makeThread({
          id: "t1",
          status: "idle",
          latestRunStatus: "completed",
          title: "Archived soon",
          archivedAt: "2026-12-25T13:00:10.000Z",
        }),
      ],
      projects: [makeProject("game", ENV_ID)],
      discussions: [
        makeDiscussion({
          runId: "disc-arch",
          title: "Temp room",
          status: "waiting",
          tags: [DISCUSSION_ARCHIVED_TAG],
        }),
      ],
      environmentLabels,
      enabledEnvironmentIds: new Set([ENV_ID]),
      alertsEnabled: false,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 10_000,
    });
    expect(pruned.shouldDeliver).toBe(true);
    expect(pruned.deliveries[0]?.data.active).toBe("false");
    expect(pruned.deliveries[0]?.data.activity_line_0).toBeUndefined();
    expect(pruned.nextExpiryMs).toBeNull();
  });

  it("generates distinct alert IDs across restarts and across repeated approvals in the same run", () => {
    const runOneSession = () => {
      const start = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
        threads: [
          makeThread({ id: "t1", status: "running", activeRunId: "run-99", title: "Deploy" }),
        ],
        projects,
        discussions: [],
        environmentLabels,
        alertsEnabled: true,
        notificationsOnlyWhenNeeded: false,
        ongoingEnabled: true,
        nowMs: baseNow,
      });
      const firstApproval = reconcileLocalAgentActivity(start.state, {
        threads: [
          makeThread({
            id: "t1",
            status: "waiting",
            activeRunId: "run-99",
            hasPendingApprovals: true,
            title: "Deploy",
          }),
        ],
        projects,
        discussions: [],
        environmentLabels,
        alertsEnabled: true,
        notificationsOnlyWhenNeeded: false,
        ongoingEnabled: true,
        nowMs: baseNow + 1_000,
      });
      const resumed = reconcileLocalAgentActivity(firstApproval.state, {
        threads: [
          makeThread({ id: "t1", status: "running", activeRunId: "run-99", title: "Deploy" }),
        ],
        projects,
        discussions: [],
        environmentLabels,
        alertsEnabled: true,
        notificationsOnlyWhenNeeded: false,
        ongoingEnabled: true,
        nowMs: baseNow + 2_000,
      });
      const secondApproval = reconcileLocalAgentActivity(resumed.state, {
        threads: [
          makeThread({
            id: "t1",
            status: "waiting",
            activeRunId: "run-99",
            hasPendingApprovals: true,
            title: "Deploy",
          }),
        ],
        projects,
        discussions: [],
        environmentLabels,
        alertsEnabled: true,
        notificationsOnlyWhenNeeded: false,
        ongoingEnabled: true,
        nowMs: baseNow + 3_000,
      });
      return {
        firstId: firstApproval.deliveries[0]?.data.alert_id,
        secondId: secondApproval.deliveries[0]?.data.alert_id,
      };
    };

    const sessionA = runOneSession();
    const sessionB = runOneSession();
    expect(sessionA.firstId).toBeDefined();
    expect(sessionA.secondId).toBeDefined();
    expect(sessionA.firstId).not.toBe(sessionA.secondId);
    expect(sessionA.firstId).not.toBe(sessionB.firstId);
  });

  it("does not alert or retain a Done card when a run is interrupted or cancelled", () => {
    const running = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [makeThread({ id: "t-stop", status: "running", title: "Cancelled task" })],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    const interrupted = reconcileLocalAgentActivity(running.state, {
      threads: [
        makeThread({
          id: "t-stop",
          status: "idle",
          latestRunStatus: "interrupted",
          title: "Cancelled task",
        }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 4_000,
    });

    expect(interrupted.shouldDeliver).toBe(true);
    expect(interrupted.deliveries[0]?.data.active).toBe("false");
    expect(interrupted.deliveries[0]?.data.alert_id).toBeUndefined();
    expect(interrupted.deliveries[0]?.data.activity_line_0).toBeUndefined();
  });

  it("clears stale native cards once when the first complete cold-start snapshot is empty", () => {
    // Catalog/snapshots still loading: must not clear prematurely.
    const loading = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(loading.shouldDeliver).toBe(false);

    // First full empty snapshot arrives: emits one inactive card update without alerts.
    const firstEmpty = reconcileLocalAgentActivity(loading.state, {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 1_000,
    });
    expect(firstEmpty.shouldDeliver).toBe(true);
    expect(firstEmpty.deliveries).toHaveLength(1);
    expect(firstEmpty.deliveries[0]?.updateActivity).toBe(true);
    expect(firstEmpty.deliveries[0]?.data.active).toBe("false");
    expect(firstEmpty.deliveries[0]?.data.alert_id).toBeUndefined();

    // Subsequent empty snapshots make zero bridge calls.
    const repeatEmpty = reconcileLocalAgentActivity(firstEmpty.state, {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 2_000,
    });
    expect(repeatEmpty.shouldDeliver).toBe(false);

    // Zero enabled environments with catalogReady also clears once.
    const zeroEnvs = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [],
      projects: [],
      discussions: [],
      environmentLabels: new Map(),
      catalogReady: true,
      enabledEnvironmentIds: new Set(),
      readyThreadEnvironmentIds: [],
      readyDiscussionEnvironmentIds: [],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });
    expect(zeroEnvs.shouldDeliver).toBe(true);
    expect(zeroEnvs.deliveries[0]?.data.active).toBe("false");
  });

  it("preserves phases and retained terminals during transient resubscription, then prunes on a real live empty snapshot", () => {
    const running = reconcileLocalAgentActivity(createLocalAgentActivityTrackerState(), {
      threads: [
        makeThread({ id: "t-done", status: "running", title: "Done soon" }),
        makeThread({ id: "t-wait", status: "running", title: "Approval thread" }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow,
    });

    const liveState = reconcileLocalAgentActivity(running.state, {
      threads: [
        makeThread({
          id: "t-done",
          status: "idle",
          latestRunStatus: "completed",
          title: "Done soon",
        }),
        makeThread({
          id: "t-wait",
          status: "waiting",
          hasPendingApprovals: true,
          title: "Approval thread",
        }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 2_000,
    });
    expect(liveState.deliveries.map((d) => d.data.alert_title)).toEqual([
      "Approval thread",
      "Done soon",
    ]);

    // Transient resubscription drops thread readiness temporarily.
    const disconnected = reconcileLocalAgentActivity(liveState.state, {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 4_000,
    });
    expect(disconnected.nextExpiryMs).not.toBeNull();

    // Reconnecting with the same pending approval must NOT fire a duplicate alert.
    const reconnected = reconcileLocalAgentActivity(disconnected.state, {
      threads: [
        makeThread({
          id: "t-done",
          status: "idle",
          latestRunStatus: "completed",
          title: "Done soon",
        }),
        makeThread({
          id: "t-wait",
          status: "waiting",
          hasPendingApprovals: true,
          title: "Approval thread",
        }),
      ],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 6_000,
    });
    expect(reconnected.deliveries.some((d) => d.data.alert_id !== undefined)).toBe(false);
    expect(reconnected.deliveries[0]?.data.activity_line_1).toContain("Done soon");

    // Genuine live empty snapshot prunes the retained Done card.
    const realEmpty = reconcileLocalAgentActivity(reconnected.state, {
      threads: [],
      projects,
      discussions: [],
      environmentLabels,
      catalogReady: true,
      enabledEnvironmentIds: new Set([ENV_ID]),
      readyThreadEnvironmentIds: [ENV_ID],
      readyDiscussionEnvironmentIds: [ENV_ID],
      alertsEnabled: true,
      notificationsOnlyWhenNeeded: false,
      ongoingEnabled: true,
      nowMs: baseNow + 8_000,
    });
    expect(realEmpty.deliveries[0]?.data.activity_line_0).toBeUndefined();
    expect(realEmpty.nextExpiryMs).toBeNull();
  });
});

describe("resolveLocalNotificationCoordinatorAction", () => {
  it("waits on transient permission read errors, clears on genuine revocation or all switches off, and reconciles when either switch is on", () => {
    expect(
      resolveLocalNotificationCoordinatorAction({
        preferencesReady: true,
        permissionStatus: "error",
        alertsEnabled: false,
        ongoingEnabled: false,
      }),
    ).toBe("wait");
    expect(
      resolveLocalNotificationCoordinatorAction({
        preferencesReady: true,
        permissionStatus: "disabled",
        alertsEnabled: false,
        ongoingEnabled: false,
      }),
    ).toBe("clear");
    expect(
      resolveLocalNotificationCoordinatorAction({
        preferencesReady: true,
        permissionStatus: "enabled",
        alertsEnabled: false,
        ongoingEnabled: false,
      }),
    ).toBe("clear");
    expect(
      resolveLocalNotificationCoordinatorAction({
        preferencesReady: true,
        permissionStatus: "enabled",
        alertsEnabled: false,
        ongoingEnabled: true,
      }),
    ).toBe("reconcile");
  });
});
