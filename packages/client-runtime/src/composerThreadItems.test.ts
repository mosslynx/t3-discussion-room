import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerDiscussionItems,
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerDiscussionCandidate,
  type ComposerProjectCandidate,
  type ComposerThreadCandidate,
} from "./composerThreadItems.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";

const environmentId = EnvironmentId.make("env-composer");

it("references projects by their host folder, leaving out other machines, archives and scratch", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("archived"), archivedAt: "2026-10-01T00:00:00.000Z" },
    { ...project, id: ProjectId.make("scratch"), isScratch: true as const },
  ];
  const expected = [
    {
      id: "project:env-composer:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "/work/Shared code",
    },
  ];
  expect(matchComposerProjectItems({ projects, environmentId, query: " COMMON " })).toEqual(
    expected,
  );
  expect(matchComposerProjectItems({ projects, environmentId, query: "shared" })).toEqual(expected);
  expect(matchComposerProjectItems({ projects, environmentId, query: "" })).toEqual([]);
  expect(matchComposerProjectItems({ projects, environmentId, query: "missing" })).toEqual([]);

  const crowded = [
    ...["web-a", "web-b", "web-c", "web-d", "web-e"].map((name) => ({
      ...project,
      id: ProjectId.make(name),
      title: name,
      workspaceRoot: `/work/${name}`,
    })),
    { ...project, id: ProjectId.make("web"), title: "Web", workspaceRoot: "/work/site" },
    { ...project, id: ProjectId.make("folder"), title: "Site", workspaceRoot: "/work/web" },
  ];
  expect(
    matchComposerProjectItems({ projects: crowded, environmentId, query: "web" }).map(
      (item) => item.label,
    ),
  ).toEqual(["Web", "Site", "web-a", "web-b", "web-c"]);
});

function shell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  return {
    environmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

it("ranks thread mentions like the palette and leaves out subagent, remote-delegate, and departed threads", () => {
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("newer-mid-word", "Remodel the settings page", {
        updatedAt: "2026-10-20T00:00:00.000Z",
      }),
      shell("word", "Fix model picker"),
      shell("subagent", "Model review", {
        lineage: {
          rootThreadId: ThreadId.make("word"),
          parentThreadId: ThreadId.make("word"),
          relationshipToParent: "subagent",
        },
      }),
      shell("remote-delegate", "Model task", {
        delegatedFrom: {
          environmentId: EnvironmentId.make("env-parent"),
          threadId: ThreadId.make("parent"),
          title: "Model task",
        },
      }),
      shell("departed", "Model handoff", {
        handoff: {
          handoffId: "h-1",
          state: "departed",
          environmentId: EnvironmentId.make("env-dest"),
          label: "Dest",
          threadId: ThreadId.make("dest"),
        },
      }),
      shell("other-environment", "Model docs", { environmentId: EnvironmentId.make("env-other") }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "model",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual(["word", "newer-mid-word"]);
});

it("also offers threads on linked machines, naming the machine, but no other machine's", () => {
  const vps = EnvironmentId.make("env-vps");
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("here", "Deploy script"),
      shell("there", "Deploy script", { environmentId: vps }),
      shell("unlinked", "Deploy notes", { environmentId: EnvironmentId.make("env-unlinked") }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: null,
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, label, description }) => ({ thread, label, description }))).toEqual([
    { thread: { environmentId, threadId: "here" }, label: "Deploy script", description: "Thread" },
    {
      thread: { environmentId: vps, threadId: "there" },
      label: "Deploy script",
      description: "Thread on Hetzner VPS",
    },
  ]);

  const sameIdItems = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("same", "Deploy script"),
      shell("same", "Deploy script", { environmentId: vps }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: ThreadId.make("same"),
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(sameIdItems.map(({ thread, description }) => ({ thread, description }))).toEqual([
    {
      thread: { environmentId: vps, threadId: "same" },
      description: "Thread on Hetzner VPS",
    },
  ]);
});

describe("matchComposerEnvironmentItems", () => {
  const environments = [
    { environmentId: EnvironmentId.make("env-here"), label: "Laptop", machine: "laptop" },
    { environmentId: EnvironmentId.make("env-vps"), label: "Hetzner VPS", machine: "cloud" },
    { environmentId: EnvironmentId.make("env-mini"), label: "Mac mini", machine: "mac-mini" },
  ] as const;

  it("offers the other machines matching the query, never the composer's own", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "  vps ",
      }),
    ).toEqual([
      {
        id: "environment:env-vps",
        type: "environment",
        environmentId: "env-vps",
        machine: "cloud",
        label: "Hetzner VPS",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "lap",
      }),
    ).toEqual([]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
      }),
    ).toEqual([]);
    const labelsFor = (label: string, query: string) =>
      matchComposerEnvironmentItems({
        environments: [
          { environmentId: EnvironmentId.make("env-other"), label, machine: "laptop" },
        ],
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query,
      }).map((item) => item.label);
    expect(labelsFor("Ada’s MacBook Pro", "ada's")).toEqual(["Ada’s MacBook Pro"]);
    expect(labelsFor("Café Mac", "cafe")).toEqual(["Café Mac"]);
  });
});

it("excludes internal discussion member threads when excludeDiscussionMemberThreads is set", () => {
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("regular", "Auth refactor notes"),
      shell("member", "Auth refactor member", {
        workflowRun: {
          environmentId,
          runId: "disc-1",
          workflow: "t3.discussion",
          step: "reply-0-0-0",
          discussion: true,
        },
      }),
      shell("impl", "Auth refactor impl", {
        workflowRun: {
          environmentId,
          runId: "disc-1",
          workflow: "t3.discussion",
          step: "impl-1",
        },
      }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    excludeDiscussionMemberThreads: true,
    query: "auth",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual(["regular", "impl"]);
});

describe("matchComposerDiscussionItems", () => {
  const vps = EnvironmentId.make("env-vps");
  const discussions: ReadonlyArray<ComposerDiscussionCandidate> = [
    {
      environmentId,
      runId: "run-current",
      title: "WAL caching architecture",
      updatedAt: "2026-10-22T00:00:00.000Z",
    },
    {
      environmentId,
      runId: "run-prefix",
      title: "WAL mode rollout plan",
      updatedAt: "2026-10-20T00:00:00.000Z",
    },
    {
      environmentId,
      runId: "run-sub",
      title: "Compare SQLite WAL tuning",
      updatedAt: "2026-10-21T00:00:00.000Z",
    },
    {
      environmentId,
      runId: "run-archived",
      title: "WAL legacy notes",
      updatedAt: "2026-10-22T12:00:00.000Z",
      archived: true,
    },
    {
      environmentId: vps,
      runId: "run-remote",
      title: "WAL remote benchmark",
      updatedAt: "2026-10-19T00:00:00.000Z",
    },
    {
      environmentId: EnvironmentId.make("env-unlinked"),
      runId: "run-unlinked",
      title: "WAL unlinked",
      updatedAt: "2026-10-22T00:00:00.000Z",
    },
  ];

  it("matches local and linked discussions, excludes self and archived, and ranks prefix ahead of word match", () => {
    const items = matchComposerDiscussionItems({
      discussions,
      environmentId,
      linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
      excludeRunId: "run-current",
      query: "wal",
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
    expect(items).toEqual([
      {
        id: `discussion:${environmentId}:run-prefix`,
        type: "discussion",
        discussion: { environmentId, runId: "run-prefix" },
        label: "WAL mode rollout plan",
        description: "Discussion",
      },
      {
        id: `discussion:${vps}:run-remote`,
        type: "discussion",
        discussion: { environmentId: vps, runId: "run-remote" },
        label: "WAL remote benchmark",
        description: "Discussion on Hetzner VPS",
      },
      {
        id: `discussion:${environmentId}:run-sub`,
        type: "discussion",
        discussion: { environmentId, runId: "run-sub" },
        label: "Compare SQLite WAL tuning",
        description: "Discussion",
      },
    ]);
  });

  it("returns empty on blank query unless allowEmptyQuery is set (for mobile touch pickers)", () => {
    expect(
      matchComposerDiscussionItems({
        discussions,
        environmentId,
        linkedEnvironments: new Map(),
        excludeRunId: "run-current",
        query: "",
        now: Date.parse("2026-10-23T00:00:00.000Z"),
      }),
    ).toEqual([]);
    const recent = matchComposerDiscussionItems({
      discussions,
      environmentId,
      linkedEnvironments: new Map(),
      excludeRunId: "run-current",
      allowEmptyQuery: true,
      query: "",
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
    expect(recent.map((item) => item.discussion.runId)).toEqual(["run-sub", "run-prefix"]);
  });
});
