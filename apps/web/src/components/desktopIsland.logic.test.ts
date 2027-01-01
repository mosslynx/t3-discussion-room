import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_WORKFLOW,
  discussionProjectTag,
  type WorkflowRun,
} from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDesktopIslandSnapshot,
  cleanIslandSnippet,
  evaluateEnvironmentDiscussionsForIsland,
  evaluateEnvironmentThreadsForIsland,
  pickHighestPriorityTransition,
  resolveDesktopIslandLocale,
  sameDesktopIslandSnapshot,
} from "./desktopIsland.logic";

const ENV_ID = EnvironmentId.make("env-1");
const BASE_NOW_ISO = "2027-01-01T12:00:00.000Z";
const BASE_NOW_MS = Date.parse(BASE_NOW_ISO);

function makeThreadShell(
  overrides: Partial<{
    id: string;
    projectId: string;
    title: string;
    status: OrchestrationV2ThreadShell["status"];
    latestRunId: string | null;
    activeRunId: string | null;
    updatedAt: string;
    latestRunStartedAt: string | null;
    activityRunStartedAt: string | null;
    completedAt: string | null;
    archivedAt: string | null;
    lineage: OrchestrationV2ThreadShell["lineage"];
    workflowRun: OrchestrationV2ThreadShell["workflowRun"];
    pendingRuntimeRequest: OrchestrationV2ThreadShell["pendingRuntimeRequest"];
    latestVisibleMessage: OrchestrationV2ThreadShell["latestVisibleMessage"];
    pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"];
    runningSubagentCount: number;
    lastError: string | null;
    lastErrorClass: OrchestrationV2ThreadShell["lastErrorClass"];
  }> = {},
): OrchestrationV2ThreadShell {
  const id = ThreadId.make(overrides.id ?? "thread-1");
  const updatedAt = DateTime.makeUnsafe(overrides.updatedAt ?? BASE_NOW_ISO);
  const completedAt =
    overrides.completedAt === undefined
      ? null
      : overrides.completedAt === null
        ? null
        : DateTime.makeUnsafe(overrides.completedAt);
  return {
    id,
    projectId: ProjectId.make(overrides.projectId ?? "proj-video"),
    title: overrides.title ?? "Implement video pipeline",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: overrides.lineage ?? {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    ...(overrides.workflowRun !== undefined ? { workflowRun: overrides.workflowRun } : {}),
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeProviderThreadId: null,
    latestRunId:
      overrides.latestRunId === null ? null : RunId.make(overrides.latestRunId ?? "run-1"),
    activeRunId:
      overrides.activeRunId === undefined
        ? null
        : overrides.activeRunId === null
          ? null
          : RunId.make(overrides.activeRunId),
    status: overrides.status ?? "running",
    lastError: overrides.lastError ?? null,
    lastErrorClass: overrides.lastErrorClass ?? null,
    pendingRuntimeRequest: overrides.pendingRuntimeRequest ?? null,
    latestVisibleMessage: overrides.latestVisibleMessage ?? null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: overrides.pendingBackgroundTasks ?? [],
    ...(overrides.runningSubagentCount !== undefined
      ? { runningSubagentCount: overrides.runningSubagentCount }
      : {}),
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: updatedAt,
    updatedAt,
    latestRunRequestedAt: updatedAt,
    latestRunStartedAt:
      overrides.latestRunStartedAt === undefined
        ? updatedAt
        : overrides.latestRunStartedAt === null
          ? null
          : DateTime.makeUnsafe(overrides.latestRunStartedAt),
    ...(overrides.activityRunStartedAt !== undefined
      ? {
          activityRunStartedAt:
            overrides.activityRunStartedAt === null
              ? null
              : DateTime.makeUnsafe(overrides.activityRunStartedAt),
        }
      : {}),
    latestRunCompletedAt: completedAt,
    archivedAt: overrides.archivedAt ? DateTime.makeUnsafe(overrides.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } as OrchestrationV2ThreadShell;
}

function makeDiscussionRun(
  overrides: Partial<{
    runId: string;
    projectId: string;
    title: string;
    status: WorkflowRun["status"];
    detail: string | null;
    startedAt: string;
    updatedAt: string;
    endedAt: string | null;
    progress: WorkflowRun["progress"];
    archived: boolean;
  }> = {},
): WorkflowRun {
  const projectId = overrides.projectId ?? "proj-video";
  const tags = [discussionProjectTag(projectId)];
  if (overrides.archived) tags.push(DISCUSSION_ARCHIVED_TAG);
  return {
    runId: overrides.runId ?? "disc-1",
    workflow: DISCUSSION_WORKFLOW,
    version: 1,
    title: overrides.title ?? "Architecture discussion",
    status: overrides.status ?? "running",
    detail: overrides.detail ?? null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags,
    ...(overrides.progress !== undefined ? { progress: overrides.progress } : {}),
    startedAt: overrides.startedAt ?? BASE_NOW_ISO,
    updatedAt: overrides.updatedAt ?? BASE_NOW_ISO,
    endedAt: overrides.endedAt ?? null,
  };
}

function createBannerIdFactory() {
  let seq = 0;
  return () => `banner-${(seq += 1)}`;
}

describe("desktopIsland.logic", () => {
  it("resolves locale and cleans concise markdown progress snippets", () => {
    expect(resolveDesktopIslandLocale("zh", [], ["en-US"])).toBe("zh");
    expect(resolveDesktopIslandLocale("system", ["zh-CN"], ["en-US"])).toBe("zh");
    expect(resolveDesktopIslandLocale("en", ["zh-CN"], ["zh-CN"])).toBe("en");

    expect(cleanIslandSnippet("  ## Heading\n\n- Running `vp test`  \n```ts\ncode\n```  ")).toBe(
      "Heading Running vp test",
    );
    expect(cleanIslandSnippet("a".repeat(90), 20)).toBe(`${"a".repeat(19)}…`);
  });

  it("rolls up active and cross-project child subagents onto top-level implementation threads", () => {
    const projects = new Map<string, string>([
      [`${ENV_ID}:proj-video`, "video"],
      [`${ENV_ID}:proj-xianfa`, "仙法对波"],
      [`${ENV_ID}:proj-yunhai`, "云海狂飙"],
    ]);

    const parent = makeThreadShell({
      id: "parent-1",
      projectId: "proj-video",
      title: "Build rendering pipeline",
      status: "running",
      latestVisibleMessage: {
        id: MessageId.make("m-1"),
        role: "assistant",
        text: "Compiling shaders and running tests",
        updatedAt: DateTime.makeUnsafe(BASE_NOW_ISO),
      },
    });
    const sub1 = makeThreadShell({
      id: "sub-1",
      projectId: "proj-xianfa",
      title: "Shader subagent",
      status: "running",
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const sub2 = makeThreadShell({
      id: "sub-2",
      projectId: "proj-yunhai",
      title: "Physics subagent",
      status: "running",
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const workflowStepThread = makeThreadShell({
      id: "wf-step-1",
      projectId: "proj-video",
      title: "Internal discussion step",
      status: "running",
      lineage: {
        rootThreadId: ThreadId.make("wf-step-1"),
        parentThreadId: null,
        relationshipToParent: null,
        workflowStep: true,
      },
    });

    const result = evaluateEnvironmentThreadsForIsland({
      environmentId: ENV_ID,
      threads: [parent, sub1, sub2, workflowStepThread],
      pendingSubagentRequests: new Map(),
      delegatedUnderParent: new Set(),
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "zh",
      nowMs: BASE_NOW_MS,
      nextBannerId: createBannerIdFactory(),
    });

    // Only top-level non-workflowStep thread appears; subagents roll up into subagentSummary.
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: "Build rendering pipeline",
      status: "running",
      statusLabel: "实施中",
      progressDetail: "Compiling shaders and running tests",
      subagentSummary: "2 个子代理运行中 · 仙法对波、云海狂飙",
      progressRatio: 0.06,
      startedAtMs: BASE_NOW_MS,
      needsUser: false,
    });
    // Hydration baseline does not emit transition banners.
    expect(result.transitions).toEqual([]);
  });

  it("derives real progressRatio and startedAtMs for single-agent, multi-subagent, completed, and discussion items", () => {
    const projects = new Map<string, string>([[`${ENV_ID}:proj-video`, "video"]]);
    const runStartIso = "2027-01-01T11:58:00.000Z";
    const runStartMs = Date.parse(runStartIso);

    const singleAgent = makeThreadShell({
      id: "single-1",
      title: "Single agent coding",
      status: "running",
      activityRunStartedAt: runStartIso,
    });

    const parentPartial = makeThreadShell({
      id: "multi-1",
      title: "Coordinated build",
      status: "running",
      latestRunStartedAt: runStartIso,
    });
    const doneSub = makeThreadShell({
      id: "multi-sub-1",
      status: "completed",
      completedAt: BASE_NOW_ISO,
      lineage: {
        rootThreadId: parentPartial.id,
        parentThreadId: parentPartial.id,
        relationshipToParent: "subagent",
      },
    });
    const runningSub = makeThreadShell({
      id: "multi-sub-2",
      status: "running",
      lineage: {
        rootThreadId: parentPartial.id,
        parentThreadId: parentPartial.id,
        relationshipToParent: "subagent",
      },
    });

    const finished = makeThreadShell({
      id: "done-1",
      title: "Completed task",
      status: "completed",
      completedAt: BASE_NOW_ISO,
    });

    const threadResult = evaluateEnvironmentThreadsForIsland({
      environmentId: ENV_ID,
      threads: [singleAgent, parentPartial, doneSub, runningSub, finished],
      pendingSubagentRequests: new Map(),
      delegatedUnderParent: new Set(),
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "en",
      nowMs: BASE_NOW_MS,
      nextBannerId: createBannerIdFactory(),
    });

    const singleItem = threadResult.items.find((item) => item.id === `thread:${ENV_ID}:single-1`);
    expect(singleItem?.progressRatio).toBeNull();
    expect(singleItem?.startedAtMs).toBe(runStartMs);

    const multiItem = threadResult.items.find((item) => item.id === `thread:${ENV_ID}:multi-1`);
    expect(multiItem?.progressRatio).toBe(0.5);
    expect(multiItem?.startedAtMs).toBe(runStartMs);

    const doneItem = threadResult.items.find((item) => item.id === `thread:${ENV_ID}:done-1`);
    expect(doneItem?.progressRatio).toBe(1);
    expect(doneItem?.startedAtMs).toBeNull();

    const stepStartIso = "2027-01-01T11:59:30.000Z";
    const stepStartMs = Date.parse(stepStartIso);
    const discussionResult = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: [
        makeDiscussionRun({
          runId: "d-indet",
          status: "running",
          detail: "Collecting opinions",
          startedAt: runStartIso,
        }),
        makeDiscussionRun({
          runId: "d-counted",
          status: "running",
          detail: "Round 2/4",
          startedAt: runStartIso,
          progress: {
            done: 3,
            failed: 0,
            step: {
              name: "reply-1-0-2",
              kind: "agent",
              status: "running",
              startedAt: stepStartIso,
            },
          },
        }),
        makeDiscussionRun({
          runId: "d-done",
          status: "waiting",
          detail: "Round ready",
        }),
      ],
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "en",
      nowMs: BASE_NOW_MS,
      nextBannerId: createBannerIdFactory(),
    });

    const indetDisc = discussionResult.items.find(
      (item) => item.id === `discussion:${ENV_ID}:d-indet`,
    );
    expect(indetDisc?.progressRatio).toBeNull();
    expect(indetDisc?.startedAtMs).toBe(runStartMs);

    const countedDisc = discussionResult.items.find(
      (item) => item.id === `discussion:${ENV_ID}:d-counted`,
    );
    expect(countedDisc?.progressRatio).toBe(0.5);
    expect(countedDisc?.startedAtMs).toBe(stepStartMs);

    const doneDisc = discussionResult.items.find(
      (item) => item.id === `discussion:${ENV_ID}:d-done`,
    );
    expect(doneDisc?.progressRatio).toBe(1);
    expect(doneDisc?.startedAtMs).toBeNull();
  });

  it("emits thread completion, attention, and failure transition banners only after hydration", () => {
    const projects = new Map<string, string>([[`${ENV_ID}:proj-video`, "video"]]);
    const nextBannerId = createBannerIdFactory();

    const initialThreads = [
      makeThreadShell({ id: "t-done", status: "running", latestRunId: "r-1" }),
      makeThreadShell({ id: "t-ask", status: "running", latestRunId: "r-2" }),
      makeThreadShell({ id: "t-fail", status: "running", latestRunId: "r-3" }),
    ];

    const seed = evaluateEnvironmentThreadsForIsland({
      environmentId: ENV_ID,
      threads: initialThreads,
      pendingSubagentRequests: new Map(),
      delegatedUnderParent: new Set(),
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "zh",
      nowMs: BASE_NOW_MS,
      nextBannerId,
    });
    expect(seed.transitions).toEqual([]);

    const updatedThreads = [
      makeThreadShell({
        id: "t-done",
        title: "Refactor audio",
        status: "completed",
        latestRunId: "r-1",
        completedAt: "2027-01-01T12:01:00.000Z",
      }),
      makeThreadShell({
        id: "t-ask",
        title: "Run migration",
        status: "running",
        latestRunId: "r-2",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "command",
          createdAt: DateTime.makeUnsafe("2027-01-01T12:01:05.000Z"),
        },
      }),
      makeThreadShell({
        id: "t-fail",
        title: "Build release",
        status: "failed",
        latestRunId: "r-3",
        lastError: "Exit code 1",
        updatedAt: "2027-01-01T12:01:02.000Z",
      }),
    ];

    const next = evaluateEnvironmentThreadsForIsland({
      environmentId: ENV_ID,
      threads: updatedThreads,
      pendingSubagentRequests: new Map(),
      delegatedUnderParent: new Set(),
      projectTitlesByKey: projects,
      previousBaselines: seed.baselines,
      hydrated: true,
      locale: "zh",
      nowMs: BASE_NOW_MS + 65_000,
      nextBannerId,
    });

    expect(next.transitions.map((t) => [t.cue, t.banner.title])).toEqual([
      ["completion", "实施已完成"],
      ["attention", "需要审批"],
      ["error", "任务执行失败"],
    ]);

    const highest = pickHighestPriorityTransition(next.transitions);
    expect(highest?.cue).toBe("attention");
    expect(highest?.banner.tone).toBe("attention");
    expect(highest?.banner.expiresAtMs).toBe(BASE_NOW_MS + 65_000 + 5_500);

    // Re-evaluating the exact same snapshot does not emit duplicate transitions.
    const repeat = evaluateEnvironmentThreadsForIsland({
      environmentId: ENV_ID,
      threads: updatedThreads,
      pendingSubagentRequests: new Map(),
      delegatedUnderParent: new Set(),
      projectTitlesByKey: projects,
      previousBaselines: next.baselines,
      hydrated: true,
      locale: "zh",
      nowMs: BASE_NOW_MS + 66_000,
      nextBannerId,
    });
    expect(repeat.transitions).toEqual([]);
  });

  it("detects discussion room completion, confirmation pause, and failure transitions", () => {
    const projects = new Map<string, string>([[`${ENV_ID}:proj-game`, "game"]]);
    const nextBannerId = createBannerIdFactory();

    const initialRuns = [
      makeDiscussionRun({
        runId: "d-1",
        projectId: "proj-game",
        title: "Combat balance",
        status: "running",
      }),
      makeDiscussionRun({
        runId: "d-2",
        projectId: "proj-game",
        title: "Boss AI",
        status: "running",
      }),
      makeDiscussionRun({
        runId: "d-3",
        projectId: "proj-game",
        title: "Audio mix",
        status: "running",
      }),
      makeDiscussionRun({
        runId: "d-archived",
        projectId: "proj-game",
        title: "Old archived room",
        status: "running",
        archived: true,
      }),
    ];

    const seed = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: initialRuns,
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "zh",
      nowMs: BASE_NOW_MS,
      nextBannerId,
    });
    expect(seed.transitions).toEqual([]);
    expect(seed.items).toHaveLength(3);
    expect(seed.items.every((item) => item.kindLabel === "讨论室")).toBe(true);

    const updatedRuns = [
      makeDiscussionRun({
        runId: "d-1",
        projectId: "proj-game",
        title: "Combat balance",
        status: "waiting",
        detail: "Round 2 summary ready",
        updatedAt: "2027-01-01T12:02:00.000Z",
      }),
      makeDiscussionRun({
        runId: "d-2",
        projectId: "proj-game",
        title: "Boss AI",
        status: "paused",
        detail: "进入下一阶段前暂停，等我确认",
        updatedAt: "2027-01-01T12:02:05.000Z",
      }),
      makeDiscussionRun({
        runId: "d-3",
        projectId: "proj-game",
        title: "Audio mix",
        status: "stopped",
        detail: "Model timeout",
        updatedAt: "2027-01-01T12:02:03.000Z",
        endedAt: "2027-01-01T12:02:03.000Z",
      }),
    ];

    const next = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: updatedRuns,
      projectTitlesByKey: projects,
      previousBaselines: seed.baselines,
      hydrated: true,
      locale: "zh",
      nowMs: BASE_NOW_MS + 130_000,
      nextBannerId,
    });

    expect(next.transitions.map((t) => [t.cue, t.banner.title])).toEqual([
      ["attention", "讨论室等待你确认"],
      ["error", "讨论室执行异常"],
      ["completion", "讨论室本轮已完成"],
    ]);

    const pausedItem = next.items.find((item) => item.id === `discussion:${ENV_ID}:d-2`);
    expect(pausedItem).toMatchObject({
      status: "attention",
      statusLabel: "待确认",
      needsUser: true,
    });

    const completedItem = next.items.find((item) => item.id === `discussion:${ENV_ID}:d-1`);
    expect(completedItem).toMatchObject({
      status: "completed",
      statusLabel: "本轮完成",
      needsUser: false,
    });
  });

  it("treats waiting discussion runs with active agent steps as live running items with member progress", () => {
    const projects = new Map<string, string>([
      [`${ENV_ID}:proj-game`, "game"],
      [`${ENV_ID}:proj-huaban`, "huaban"],
    ]);
    const nextBannerId = createBannerIdFactory();
    const roomCreatedIso = "2027-01-01T09:30:00.000Z";
    const round4StartIso = "2027-01-01T11:59:10.000Z";
    const round4StartMs = Date.parse(round4StartIso);
    const piDoneIso = "2027-01-01T11:59:42.000Z";

    const stepLineage = (id: string): OrchestrationV2ThreadShell["lineage"] => ({
      rootThreadId: ThreadId.make(id),
      parentThreadId: null,
      relationshipToParent: null,
      workflowStep: true,
    });
    const discussionRunRef: NonNullable<OrchestrationV2ThreadShell["workflowRun"]> = {
      environmentId: ENV_ID,
      runId: "disc-game",
      workflow: DISCUSSION_WORKFLOW,
      step: "reply-0-0-0",
      discussion: true,
    };

    const round4Threads = [
      makeThreadShell({
        id: "step-agy",
        projectId: "proj-game",
        title: "Discussion · Antigravity · public",
        status: "running",
        updatedAt: round4StartIso,
        latestRunStartedAt: round4StartIso,
        activityRunStartedAt: round4StartIso,
        lineage: stepLineage("step-agy"),
        workflowRun: discussionRunRef,
      }),
      makeThreadShell({
        id: "step-pi-1",
        projectId: "proj-game",
        title: "Discussion · Oh My Pi · public",
        status: "completed",
        updatedAt: piDoneIso,
        latestRunStartedAt: round4StartIso,
        completedAt: piDoneIso,
        lineage: stepLineage("step-pi-1"),
        workflowRun: discussionRunRef,
      }),
      makeThreadShell({
        id: "step-pi-2",
        projectId: "proj-game",
        title: "Discussion · Oh My Pi (2) · public",
        status: "running",
        updatedAt: round4StartIso,
        latestRunStartedAt: round4StartIso,
        activityRunStartedAt: round4StartIso,
        lineage: stepLineage("step-pi-2"),
        workflowRun: discussionRunRef,
      }),
    ];

    const activeEval = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: [
        makeDiscussionRun({
          runId: "disc-game",
          projectId: "proj-game",
          title: "「同步一下：以后媒体生产（生图、生视频、抠图打包",
          status: "waiting",
          detail: "agent reply-3-0-1",
          startedAt: roomCreatedIso,
          updatedAt: round4StartIso,
        }),
      ],
      threads: round4Threads,
      projectTitlesByKey: projects,
      previousBaselines: new Map(),
      hydrated: false,
      locale: "zh",
      nowMs: BASE_NOW_MS,
      nextBannerId,
    });

    expect(activeEval.items).toHaveLength(1);
    expect(activeEval.items[0]).toMatchObject({
      status: "running",
      statusLabel: "讨论中",
      progressDetail: "第 4 轮 · 1/3 位已发言 · Antigravity、Oh My Pi (2) 思考中",
      progressRatio: 0.25,
      startedAtMs: round4StartMs,
      needsUser: false,
    });

    const huabanImplItem = {
      id: `thread:${ENV_ID}:huaban-impl`,
      target: {
        kind: "thread" as const,
        environmentId: ENV_ID,
        projectId: "proj-huaban",
        threadId: "huaban-impl",
      },
      title: "音频重制：双音量控制",
      kindLabel: "实施",
      status: "running" as const,
      statusLabel: "实施中",
      progressDetail: null,
      subagentSummary: null,
      progressRatio: null,
      startedAtMs: BASE_NOW_MS - 300_000,
      updatedAtMs: BASE_NOW_MS - 1_000,
      needsUser: false,
    };

    const snap = buildDesktopIslandSnapshot({
      enabled: true,
      idleMode: "compact",
      motionStyle: "laser",
      soundMuted: false,
      locale: "zh",
      items: [huabanImplItem, ...activeEval.items],
      projectTitlesByKey: projects,
      banner: null,
      nowMs: BASE_NOW_MS,
    });
    expect(snap.runningProjectCount).toBe(2);
    expect(snap.runningTaskCount).toBe(2);
    expect(snap.headline).toBe("2 个项目进行中");
    expect(snap.groups.find((g) => g.projectTitle === "game")?.runningCount).toBe(1);

    // Move into round summary agent step: still running, no premature completion transition.
    const summaryStartIso = "2027-01-01T12:00:20.000Z";
    const summaryThreads = [
      ...round4Threads.map((thread) =>
        makeThreadShell({
          id: thread.id,
          projectId: "proj-game",
          title: thread.title,
          status: "completed",
          updatedAt: summaryStartIso,
          latestRunStartedAt: round4StartIso,
          completedAt: summaryStartIso,
          lineage: thread.lineage,
          workflowRun: discussionRunRef,
        }),
      ),
      makeThreadShell({
        id: "step-summary",
        projectId: "proj-game",
        title: "Discussion · Summary",
        status: "running",
        updatedAt: summaryStartIso,
        latestRunStartedAt: summaryStartIso,
        activityRunStartedAt: summaryStartIso,
        lineage: stepLineage("step-summary"),
        workflowRun: { ...discussionRunRef, step: "summary-3" },
      }),
    ];

    const summaryEval = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: [
        makeDiscussionRun({
          runId: "disc-game",
          projectId: "proj-game",
          title: "「同步一下：以后媒体生产（生图、生视频、抠图打包",
          status: "waiting",
          detail: "agent summary-3",
          startedAt: roomCreatedIso,
          updatedAt: summaryStartIso,
        }),
      ],
      threads: summaryThreads,
      projectTitlesByKey: projects,
      previousBaselines: activeEval.baselines,
      hydrated: true,
      locale: "zh",
      nowMs: BASE_NOW_MS + 25_000,
      nextBannerId,
    });

    expect(summaryEval.transitions).toEqual([]);
    expect(summaryEval.items[0]).toMatchObject({
      status: "running",
      statusLabel: "讨论中",
      progressDetail: "第 4 轮 · 正在汇总本轮结论",
      progressRatio: 0.88,
    });

    // Settle onto inter-round wait ("message-4"): now emits round completion & clean detail.
    const settledIso = "2027-01-01T12:00:45.000Z";
    const settledEval = evaluateEnvironmentDiscussionsForIsland({
      environmentId: ENV_ID,
      runs: [
        makeDiscussionRun({
          runId: "disc-game",
          projectId: "proj-game",
          title: "「同步一下：以后媒体生产（生图、生视频、抠图打包",
          status: "waiting",
          detail: "message-4",
          startedAt: roomCreatedIso,
          updatedAt: settledIso,
        }),
      ],
      threads: summaryThreads.map((thread) =>
        makeThreadShell({
          id: thread.id,
          projectId: "proj-game",
          title: thread.title,
          status: "completed",
          updatedAt: settledIso,
          latestRunStartedAt: round4StartIso,
          completedAt: settledIso,
          lineage: thread.lineage,
          workflowRun: thread.workflowRun,
        }),
      ),
      projectTitlesByKey: projects,
      previousBaselines: summaryEval.baselines,
      hydrated: true,
      locale: "zh",
      nowMs: BASE_NOW_MS + 50_000,
      nextBannerId,
    });

    expect(settledEval.transitions.map((t) => [t.cue, t.banner.title])).toEqual([
      ["completion", "讨论室本轮已完成"],
    ]);
    expect(settledEval.items[0]).toMatchObject({
      status: "completed",
      statusLabel: "本轮完成",
      progressDetail: "已完成第 4 轮讨论",
      progressRatio: 1,
      startedAtMs: null,
    });
  });

  it("groups multi-project items with attention-first sorting and crisp collapsed headlines", () => {
    const projects = new Map<string, string>([
      [`${ENV_ID}:p-video`, "video"],
      [`${ENV_ID}:p-game`, "game"],
      [`${ENV_ID}:p-huaban`, "huaban"],
    ]);

    const runningItems = [
      {
        id: "t-1",
        target: {
          kind: "thread" as const,
          environmentId: ENV_ID,
          projectId: "p-video",
          threadId: "t-1",
        },
        title: "Encode trailer",
        kindLabel: "实施",
        status: "running" as const,
        statusLabel: "实施中",
        progressDetail: null,
        subagentSummary: null,
        progressRatio: null,
        startedAtMs: BASE_NOW_MS,
        updatedAtMs: BASE_NOW_MS + 1000,
        needsUser: false,
      },
      {
        id: "d-1",
        target: {
          kind: "discussion" as const,
          environmentId: ENV_ID,
          projectId: "p-game",
          runId: "d-1",
        },
        title: "Level pacing",
        kindLabel: "讨论室",
        status: "running" as const,
        statusLabel: "讨论中",
        progressDetail: null,
        subagentSummary: null,
        progressRatio: 0.5,
        startedAtMs: BASE_NOW_MS + 500,
        updatedAtMs: BASE_NOW_MS + 2000,
        needsUser: false,
      },
      {
        id: "t-2",
        target: {
          kind: "thread" as const,
          environmentId: ENV_ID,
          projectId: "p-huaban",
          threadId: "t-2",
        },
        title: "Export palette",
        kindLabel: "实施",
        status: "running" as const,
        statusLabel: "实施中",
        progressDetail: null,
        subagentSummary: null,
        progressRatio: null,
        startedAtMs: BASE_NOW_MS,
        updatedAtMs: BASE_NOW_MS + 500,
        needsUser: false,
      },
    ];

    const multiProjectSnap = buildDesktopIslandSnapshot({
      enabled: true,
      idleMode: "compact",
      motionStyle: "laser",
      soundMuted: false,
      locale: "zh",
      items: runningItems,
      projectTitlesByKey: projects,
      banner: null,
      nowMs: BASE_NOW_MS + 3000,
    });

    expect(multiProjectSnap.runningProjectCount).toBe(3);
    expect(multiProjectSnap.runningTaskCount).toBe(3);
    expect(multiProjectSnap.attentionCount).toBe(0);
    expect(multiProjectSnap.motionStyle).toBe("laser");
    expect(multiProjectSnap.headline).toBe("3 个项目进行中");
    expect(multiProjectSnap.subheadline).toBe("game · video · huaban");
    expect(sameDesktopIslandSnapshot(multiProjectSnap, { ...multiProjectSnap })).toBe(true);
    expect(
      sameDesktopIslandSnapshot(multiProjectSnap, { ...multiProjectSnap, motionStyle: "halo" }),
    ).toBe(false);
    expect(
      sameDesktopIslandSnapshot(
        multiProjectSnap,
        buildDesktopIslandSnapshot({
          enabled: true,
          idleMode: "compact",
          motionStyle: "laser",
          soundMuted: false,
          locale: "zh",
          items: runningItems.map((item, idx) =>
            idx === 1 ? { ...item, progressRatio: 0.75 } : item,
          ),
          projectTitlesByKey: projects,
          banner: null,
          nowMs: BASE_NOW_MS + 3000,
        }),
      ),
    ).toBe(false);

    // Adding an attention item sorts that project first and switches the headline to attention.
    const withAttention = buildDesktopIslandSnapshot({
      enabled: true,
      idleMode: "compact",
      motionStyle: "waveform",
      soundMuted: false,
      locale: "zh",
      items: [
        ...runningItems,
        {
          id: "t-attn",
          target: {
            kind: "thread",
            environmentId: ENV_ID,
            projectId: "p-huaban",
            threadId: "t-attn",
          },
          title: "Confirm SVG overwrite",
          kindLabel: "实施",
          status: "attention",
          statusLabel: "待审批",
          progressDetail: "Waiting for approval",
          subagentSummary: null,
          progressRatio: null,
          startedAtMs: null,
          updatedAtMs: BASE_NOW_MS + 4000,
          needsUser: true,
        },
      ],
      projectTitlesByKey: projects,
      banner: null,
      nowMs: BASE_NOW_MS + 4500,
    });

    expect(withAttention.groups[0]?.projectTitle).toBe("huaban");
    expect(withAttention.motionStyle).toBe("waveform");
    expect(withAttention.headline).toBe("huaban · 待审批");
    expect(withAttention.subheadline).toBe("Confirm SVG overwrite");

    // Idle snapshot when no active items exist.
    const idleSnap = buildDesktopIslandSnapshot({
      enabled: true,
      idleMode: "auto-hide",
      motionStyle: "telemetry",
      soundMuted: true,
      locale: "en",
      items: [],
      projectTitlesByKey: projects,
      banner: null,
      nowMs: BASE_NOW_MS + 5000,
    });
    expect(idleSnap.headline).toBe("T3 Idle");
    expect(idleSnap.subheadline).toBeNull();
    expect(idleSnap.motionStyle).toBe("telemetry");
    expect(sameDesktopIslandSnapshot(withAttention, idleSnap)).toBe(false);
  });
});
