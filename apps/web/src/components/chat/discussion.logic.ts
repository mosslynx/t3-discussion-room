import { workflowAnswer } from "@t3tools/client-runtime/workflows";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { foldSearchQuery, foldWords } from "@t3tools/shared/paletteSearch";
import { foldLatinDiacritics } from "@t3tools/shared/path";
import {
  DISCUSSION_WORKFLOW,
  DISCUSSION_FOLLOW_UPS,
  DISCUSSION_PASS,
  discussionScope,
  DiscussionMessage,
  discussionMessageStep,
  discussionReplyStep,
  discussionProjectTag,
  EnvironmentId,
  ProjectId,
  type ComposerContextRecord,
  type DiscussionInput,
  type ModelSelection,
  type RuntimeMode,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { markdownPlainText } from "./timelineMinimapItems";

export function toggleDiscussionModel(
  selections: ReadonlyArray<ModelSelection>,
  pick: ModelSelection,
) {
  const rest = selections.filter(
    ({ instanceId, model }) => instanceId !== pick.instanceId || model !== pick.model,
  );
  return rest.length === selections.length ? [...selections, pick] : rest;
}

export function discussionInput(
  project: string,
  baseRef: string | null,
  question: string,
  mode: DiscussionInput["mode"],
  selections: ReadonlyArray<ModelSelection>,
  names: ReadonlyMap<string, string>,
  runtimeMode?: RuntimeMode,
): DiscussionInput | null {
  if (!baseRef || !question.trim() || selections.length < 2) return null;
  const participants = discussionMembers(selections, names);
  if (participants.length !== selections.length) return null;
  return {
    project,
    baseRef,
    question,
    mode,
    ...(runtimeMode !== undefined ? { runtimeMode } : {}),
    participants:
      mode === "chat"
        ? participants
        : participants.map(({ name, instanceId, model }) => ({ name, instanceId, model })),
  };
}

export function discussionMembers(
  selections: ReadonlyArray<ModelSelection>,
  names: ReadonlyMap<string, string>,
) {
  const participants = [];
  const used = new Set<string>();
  for (const { instanceId, model, options } of selections) {
    const label = names.get(instanceId)?.trim();
    if (!label || !model.trim()) return [];
    let name = label;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${label} (${n})`;
    used.add(name.toLowerCase());
    participants.push({ name, instanceId, model, ...(options ? { options } : {}) });
  }
  return participants;
}

// Mentions route the message without rewriting the user's text. A typo must not broadcast it.
export function discussionMentions(
  question: string,
  participants: DiscussionInput["participants"],
) {
  const names = participants
    .map(({ name }, index) => ({ name, index }))
    .sort((a, b) => b.name.length - a.name.length);
  let rest = question.trimStart();
  const recipients = new Set<number>();
  while (rest.startsWith("@")) {
    const match = names.find(
      ({ name }) =>
        rest.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)),
    );
    if (!match) return null;
    recipients.add(match.index);
    rest = rest.slice(match.name.length + 1).replace(/^[\s,:，：]+/, "");
  }
  return [...recipients];
}

export function discussionMentionedSkills(
  question: string,
  skills: ReadonlyArray<{ name: string }>,
) {
  return skills.filter(({ name }) => {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^A-Za-z0-9_-])\\$${escapedName}(?=$|[^A-Za-z0-9_-])`).test(question);
  });
}

export function discussionTurnItems<
  T extends { item: { threadId: string; runId: string | null; type: string } },
>(rows: readonly T[], threadId: string, turnId: string) {
  return rows.filter(
    ({ item }) =>
      item.threadId === threadId && item.runId === turnId && item.type !== "user_message",
  );
}

export function discussionStreamText(text: string) {
  return DISCUSSION_PASS.startsWith(text.trim()) ? "" : text;
}

export function discussionPlainSummary(text: string): string {
  return markdownPlainText(text, { singleTilde: false });
}

export function discussionWorkLabel(label: string, worktreePath: string | undefined): string {
  const worktreeName = worktreePath?.split(/[\\/]/).filter(Boolean).at(-1);
  if (!worktreeName) return label;
  const escapedName = worktreeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return label.replace(new RegExp(`${escapedName}[\\\\/](?=.)`, "gi"), "");
}

export function discussionDisplayTitle(title: string, maxChars = 48): string {
  const plain = replaceComposerContextReferences(title, (entry) => entry.label);
  const firstLine = plain.split(/\r?\n/).find((line) => line.trim()) ?? "";
  const normalized = firstLine.replace(/\s+/g, " ").trim();
  const body = normalized.replace(/^(?:@[\p{L}\p{N}_.-]+[\s,:，：]*)+/u, "").trim() || normalized;
  if (Array.from(body).length <= maxChars) return body;
  const chars = Array.from(body);
  const sentenceEnd = chars.findIndex((char) => /[。？！?!]/.test(char));
  if (sentenceEnd >= 11 && sentenceEnd + 1 <= maxChars)
    return chars.slice(0, sentenceEnd + 1).join("");
  let shortened = chars.slice(0, Math.max(0, maxChars - 1)).join("");
  const lastSpace = shortened.lastIndexOf(" ");
  if (lastSpace >= 12) shortened = shortened.slice(0, lastSpace);
  return `${shortened.trimEnd()}…`;
}

const decodeMessage = Schema.decodeUnknownOption(DiscussionMessage);
export function discussionTimeline(input: DiscussionInput, steps: ReadonlyArray<WorkflowStep>) {
  if (!input.chat) return [];
  const byName = new Map(steps.map((step) => [step.name, step]));
  const messages: DiscussionMessage[] = [
    {
      ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
      ...input.chat,
      question: input.question,
      models: input.participants,
    },
  ];
  for (let turn = 1; turn <= steps.length; turn++) {
    const step = byName.get(discussionMessageStep(turn));
    if (step?.status !== "completed") break;
    const next = decodeMessage(step.result);
    if (Option.isNone(next)) break;
    messages.push(next.value);
  }
  return messages.map((message, turn) => {
    const reply = (member: number, pass: number) => {
      const name = discussionReplyStep(turn, pass, member);
      return { name, member, step: byName.get(name) };
    };
    const replies = message.shareOnly ? [] : message.recipients.map((member) => reply(member, 0));
    if (message.automatic) {
      for (let pass = 1; pass <= (message.followUps ?? DISCUSSION_FOLLOW_UPS); pass++) {
        const member = input.participants.findIndex((_, index) =>
          byName.has(discussionReplyStep(turn, pass, index)),
        );
        if (member < 0) break;
        const next = reply(member, pass);
        if (typeof next.step?.result !== "string" || next.step.result.trim() !== DISCUSSION_PASS)
          replies.push(next);
      }
    }
    return { turn, message, replies };
  });
}

export type DiscussionTimeline = ReturnType<typeof discussionTimeline>;

export function discussionStepEnvironmentId(
  stepEnvironmentId: string | null,
  discussionEnvironmentId: EnvironmentId,
): EnvironmentId {
  return EnvironmentId.make(stepEnvironmentId ?? discussionEnvironmentId);
}

export function discussionRunningScopes(
  timeline: DiscussionTimeline,
  members: number,
  runActive: boolean,
): ReadonlySet<string> {
  if (!runActive) return new Set();
  return new Set(
    timeline.flatMap(({ message, replies }) =>
      replies.some(({ step }) => step?.status === "running")
        ? [discussionScope(message, members)]
        : [],
    ),
  );
}

export function discussionViewItems(
  timeline: DiscussionTimeline,
  audience: readonly number[] | null,
  members: number,
) {
  const scope = audience === null ? "public" : audience.join(",");
  return timeline.filter(({ message }) => {
    if (audience === null)
      return (
        message.visibility === "public" ||
        (message.visibility === "independent" && !message.audience)
      );
    return discussionScope(message, members) === scope;
  });
}

export function discussionPublicBackground(timeline: DiscussionTimeline) {
  return timeline.filter(({ message }) => message.visibility === "public");
}

export function discussionBranchSummaries(timeline: DiscussionTimeline, members: number) {
  const branches = new Map<string, { audience: number[]; count: number }>();
  for (const { message } of timeline) {
    const scope = discussionScope(message, members);
    if (scope === "public") continue;
    const audience =
      message.visibility === "single"
        ? message.recipients
        : (message.audience ?? Array.from({ length: members }, (_, index) => index));
    const branch = branches.get(scope);
    if (branch) branch.count++;
    else branches.set(scope, { audience: [...audience], count: 1 });
  }
  return [...branches.values()];
}

export function discussionSearchItems(
  timeline: DiscussionTimeline,
  sources: readonly DiscussionSource[],
  query: string,
) {
  const filter = query.trim().toLocaleLowerCase();
  if (!filter) return timeline;
  const turns = new Set(
    sources
      .filter((source) => source.text.toLocaleLowerCase().includes(filter))
      .map((source) => source.turn),
  );
  return timeline.filter(({ turn }) => turns.has(turn));
}

export function discussionReplyTo(
  reply: { member: number; name?: string; step?: WorkflowStep | undefined },
  pass: number,
  replies: ReadonlyArray<{ member: number; name?: string; step?: WorkflowStep | undefined }>,
  members: ReadonlyArray<{ name: string }>,
) {
  if (pass === 0) return null;
  const index = reply.name ? replies.findIndex((item) => item.name === reply.name) : -1;
  const previous = index > 0 ? replies[index - 1] : undefined;
  const answer = reply.step?.result;
  const addressed =
    typeof answer === "string"
      ? members.find(({ name }) => {
          const text = answer.trimStart();
          return (
            text.startsWith("@" + name) &&
            (!text[name.length + 1] || /[\s,:，：]/.test(text[name.length + 1]!))
          );
        })
      : undefined;
  return addressed?.name ?? (previous ? members[previous.member]?.name : null);
}

export function independentTurnState(
  replies: ReadonlyArray<{ step?: WorkflowStep | undefined }>,
  sharedCount: number,
  hasLaterTurn: boolean,
) {
  const completed = replies.filter(({ step }) => step?.status === "completed").length;
  const finished =
    replies.length > 0 &&
    replies.every(({ step }) => step?.status === "completed" || step?.status === "failed");
  return {
    completed,
    total: replies.length,
    finished,
    sharedCount,
    collapsed: finished && (sharedCount > 0 || hasLaterTurn),
  };
}

export type DiscussionSource = {
  id: string;
  turn: number;
  scope: string;
  author: string | null;
  text: string;
  files: readonly { id: string; name: string }[];
  context: readonly ComposerContextRecord[];
};

export function discussionSources(
  timeline: ReturnType<typeof discussionTimeline>,
  members: DiscussionInput["participants"],
) {
  return timeline.flatMap(({ turn, message, replies }): DiscussionSource[] => {
    const scope =
      message.visibility === "independent"
        ? `independent-${turn}`
        : discussionScope(message, members.length);
    return [
      {
        id: discussionMessageStep(turn),
        turn,
        scope,
        author: null,
        text: replaceComposerContextReferences(message.question, (entry) =>
          (entry.kind === "file" || entry.kind === "image") &&
          message.materials?.attachments.some((file) => file.name === entry.label)
            ? ""
            : entry.label,
        ),
        files: message.materials?.attachments ?? [],
        context:
          message.materials?.context?.records.filter(
            (record) => record.kind !== "image" && record.kind !== "file",
          ) ?? [],
      },
      ...replies.flatMap(({ name, member, step }) =>
        step?.status === "completed" &&
        typeof step.result === "string" &&
        step.result.trim() &&
        step.result.trim() !== DISCUSSION_PASS
          ? [
              {
                id: name,
                turn,
                scope,
                author: members[member]!.name,
                text: step.result,
                files: [],
                context: [],
              },
            ]
          : [],
      ),
    ];
  });
}

export function shareSelection(
  sources: readonly DiscussionSource[],
  anchor: DiscussionSource,
  mode: "one" | "pair" | "all",
) {
  return sources
    .filter(
      (item) =>
        item.id === anchor.id ||
        (mode === "pair" && item.turn === anchor.turn && item.author === null) ||
        (mode === "all" && item.scope === anchor.scope),
    )
    .map((item) => item.id);
}

export function recentDiscussions(runs: ReadonlyArray<WorkflowRun>, project: string) {
  return runs.filter(
    (run) =>
      run.workflow === DISCUSSION_WORKFLOW && run.tags?.includes(discussionProjectTag(project)),
  );
}

export const DISCUSSION_NEW_PARAM = "new";
const DISCUSSION_PROJECT_TAG_PREFIX = discussionProjectTag("");

export interface ChatDiscussionSearch {
  readonly discussion?: string | undefined;
}

export type DiscussionRouteParam =
  | { readonly kind: "new" }
  | { readonly kind: "run"; readonly runId: string };

export function validateChatDiscussionSearch(raw: Record<string, unknown>): ChatDiscussionSearch {
  const value = typeof raw.discussion === "string" ? raw.discussion.trim() : "";
  return value.length > 0 ? { discussion: value } : {};
}

export function parseDiscussionSearchParam(value: unknown): DiscussionRouteParam | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === DISCUSSION_NEW_PARAM) return { kind: "new" };
  return { kind: "run", runId: trimmed };
}

export function discussionSearchParamValue(runId: string | null): string {
  const trimmed = runId?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : DISCUSSION_NEW_PARAM;
}

export function selectDiscussionSearchParam(location: {
  readonly search: Record<string, unknown>;
}): string | null {
  const raw = location.search.discussion;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface SidebarDiscussionItem {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly run: WorkflowRun;
}

export type SidebarDiscussionStatus = "running" | "paused" | "waiting" | "ended";

export function sidebarDiscussionKey(environmentId: EnvironmentId, runId: string): string {
  return `discussion:${environmentId}:${runId}`;
}

export function discussionRunProjectId(run: Pick<WorkflowRun, "tags">): ProjectId | null {
  const tag = run.tags?.find(
    (entry) =>
      entry.startsWith(DISCUSSION_PROJECT_TAG_PREFIX) &&
      entry.length > DISCUSSION_PROJECT_TAG_PREFIX.length,
  );
  return tag ? ProjectId.make(tag.slice(DISCUSSION_PROJECT_TAG_PREFIX.length)) : null;
}

export function discussionSortTimestampMs(
  run: Pick<WorkflowRun, "updatedAt" | "startedAt">,
): number {
  const updated = Date.parse(run.updatedAt);
  if (Number.isFinite(updated)) return updated;
  const started = Date.parse(run.startedAt);
  return Number.isFinite(started) ? started : 0;
}

export function discussionSidebarStatus(
  run: Pick<WorkflowRun, "status" | "endedAt">,
): SidebarDiscussionStatus {
  if (run.endedAt !== null) return "ended";
  if (run.status === "running") return "running";
  if (run.status === "paused") return "paused";
  if (run.status === "waiting") return "waiting";
  return "ended";
}

export function sortSidebarDiscussions(
  discussions: ReadonlyArray<SidebarDiscussionItem>,
): SidebarDiscussionItem[] {
  return [...discussions].sort(
    (left, right) =>
      discussionSortTimestampMs(right.run) - discussionSortTimestampMs(left.run) ||
      left.run.runId.localeCompare(right.run.runId) ||
      left.environmentId.localeCompare(right.environmentId),
  );
}

export function collectSidebarDiscussions(input: {
  readonly runsByEnvironment: ReadonlyArray<readonly [EnvironmentId, ReadonlyArray<WorkflowRun>]>;
  readonly projectKeys?: ReadonlySet<string> | undefined;
  readonly scopedProjectKeys?: ReadonlySet<string> | null | undefined;
}): SidebarDiscussionItem[] {
  const collected: SidebarDiscussionItem[] = [];
  for (const [environmentId, runs] of input.runsByEnvironment) {
    for (const run of runs) {
      if (run.workflow !== DISCUSSION_WORKFLOW || run.status === "skipped") continue;
      const projectId = discussionRunProjectId(run);
      if (projectId === null) continue;
      const projectKey = `${environmentId}:${projectId}`;
      if (input.projectKeys !== undefined && !input.projectKeys.has(projectKey)) continue;
      if (
        input.scopedProjectKeys !== null &&
        input.scopedProjectKeys !== undefined &&
        !input.scopedProjectKeys.has(projectKey)
      ) {
        continue;
      }
      collected.push({ environmentId, projectId, run });
    }
  }
  return sortSidebarDiscussions(collected);
}

export type SidebarMixedEntry<TThread, TDiscussion = SidebarDiscussionItem> =
  | { readonly kind: "thread"; readonly thread: TThread }
  | { readonly kind: "discussion"; readonly discussion: TDiscussion };

/**
 * Interleaves already-ordered threads and updatedAt-descending discussions by timestamp
 * descending while preserving the relative order of threads.
 */
export function interleaveSidebarEntries<
  TThread,
  TDiscussion extends { readonly run: Pick<WorkflowRun, "updatedAt" | "startedAt"> },
>(
  threads: ReadonlyArray<TThread>,
  discussions: ReadonlyArray<TDiscussion>,
  getThreadSortMs: (thread: TThread) => number,
): Array<SidebarMixedEntry<TThread, TDiscussion>> {
  if (discussions.length === 0) {
    return threads.map((thread) => ({ kind: "thread", thread }));
  }
  if (threads.length === 0) {
    return discussions.map((discussion) => ({ kind: "discussion", discussion }));
  }
  const merged: Array<SidebarMixedEntry<TThread, TDiscussion>> = [];
  let discussionIndex = 0;
  for (const thread of threads) {
    const threadMs = getThreadSortMs(thread);
    while (discussionIndex < discussions.length) {
      const candidate = discussions[discussionIndex]!;
      if (discussionSortTimestampMs(candidate.run) < threadMs) break;
      merged.push({ kind: "discussion", discussion: candidate });
      discussionIndex += 1;
    }
    merged.push({ kind: "thread", thread });
  }
  while (discussionIndex < discussions.length) {
    merged.push({ kind: "discussion", discussion: discussions[discussionIndex]! });
    discussionIndex += 1;
  }
  return merged;
}

export function groupSidebarProjectEntries<
  TGroup extends {
    readonly memberProjectRefs: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly projectId: string;
    }>;
  },
  TThread extends { readonly environmentId: EnvironmentId; readonly projectId: string },
  TDiscussion extends SidebarDiscussionItem,
>(input: {
  readonly groups: ReadonlyArray<TGroup>;
  readonly threads: ReadonlyArray<TThread>;
  readonly discussions: ReadonlyArray<TDiscussion>;
  readonly keepEmpty: (group: TGroup) => boolean;
  readonly getThreadSortMs: (thread: TThread) => number;
}): Array<{
  readonly group: TGroup;
  readonly entries: Array<SidebarMixedEntry<TThread, TDiscussion>>;
}> {
  const buckets = input.groups.map((group) => ({
    group,
    threads: [] as TThread[],
    discussions: [] as TDiscussion[],
  }));
  const bucketByProject = new Map<string, (typeof buckets)[number]>();
  for (const bucket of buckets) {
    for (const ref of bucket.group.memberProjectRefs) {
      bucketByProject.set(`${ref.environmentId}:${ref.projectId}`, bucket);
    }
  }
  for (const thread of input.threads) {
    bucketByProject.get(`${thread.environmentId}:${thread.projectId}`)?.threads.push(thread);
  }
  for (const discussion of input.discussions) {
    bucketByProject
      .get(`${discussion.environmentId}:${discussion.projectId}`)
      ?.discussions.push(discussion);
  }
  return buckets
    .filter(
      (bucket) =>
        bucket.threads.length > 0 || bucket.discussions.length > 0 || input.keepEmpty(bucket.group),
    )
    .map((bucket) => ({
      group: bucket.group,
      entries: interleaveSidebarEntries(bucket.threads, bucket.discussions, input.getThreadSortMs),
    }));
}

export interface SidebarDiscussionSearchHit {
  readonly discussion: SidebarDiscussionItem;
  readonly matchedTitle: boolean;
}

export function searchSidebarDiscussions(
  discussions: ReadonlyArray<SidebarDiscussionItem>,
  query: string,
  options: {
    readonly projectTitleOf?: (discussion: SidebarDiscussionItem) => string | null;
    readonly environmentLabelOf?: (discussion: SidebarDiscussionItem) => string | null;
  } = {},
): SidebarDiscussionSearchHit[] {
  const needle = foldSearchQuery(foldLatinDiacritics(query));
  if (needle.length === 0) return [];
  const words = needle.startsWith('"') ? [needle.slice(1, -1)] : needle.split(" ");
  if (words.every((word) => word.length === 0)) return [];
  const hits: SidebarDiscussionSearchHit[] = [];
  for (const discussion of discussions) {
    const plainTitle = replaceComposerContextReferences(
      discussion.run.title,
      (entry) => entry.label,
    );
    const foldedTitle = foldWords(foldLatinDiacritics(plainTitle));
    const projectTitle = options.projectTitleOf?.(discussion) ?? null;
    const environmentLabel = options.environmentLabelOf?.(discussion) ?? null;
    const combined = foldWords(
      foldLatinDiacritics([plainTitle, projectTitle, environmentLabel].filter(Boolean).join(" ")),
    );
    if (!words.every((word) => combined.includes(word))) continue;
    const matchedTitle = words.every((word) => foldedTitle.includes(word));
    hits.push({ discussion, matchedTitle });
  }
  return hits.sort(
    (left, right) =>
      Number(right.matchedTitle) - Number(left.matchedTitle) ||
      discussionSortTimestampMs(right.discussion.run) -
        discussionSortTimestampMs(left.discussion.run) ||
      left.discussion.run.runId.localeCompare(right.discussion.run.runId),
  );
}

export type SidebarSearchResult<TThread> =
  | { readonly kind: "thread"; readonly key: string; readonly thread: TThread }
  | {
      readonly kind: "discussion";
      readonly key: string;
      readonly discussion: SidebarDiscussionItem;
    };

export function mergeSidebarSearchResults<TThread>(input: {
  readonly threadTitleResults: ReadonlyArray<TThread>;
  readonly threadContentResults: ReadonlyArray<TThread>;
  readonly discussionResults: ReadonlyArray<SidebarDiscussionSearchHit>;
  readonly threadKeyOf: (thread: TThread) => string;
}): Array<SidebarSearchResult<TThread>> {
  const titleMatchedDiscussions: Array<SidebarSearchResult<TThread>> = [];
  const projectMatchedDiscussions: Array<SidebarSearchResult<TThread>> = [];
  for (const hit of input.discussionResults) {
    const entry: SidebarSearchResult<TThread> = {
      kind: "discussion",
      key: sidebarDiscussionKey(hit.discussion.environmentId, hit.discussion.run.runId),
      discussion: hit.discussion,
    };
    if (hit.matchedTitle) titleMatchedDiscussions.push(entry);
    else projectMatchedDiscussions.push(entry);
  }
  const threadTitles: Array<SidebarSearchResult<TThread>> = input.threadTitleResults.map(
    (thread) => ({ kind: "thread", key: input.threadKeyOf(thread), thread }),
  );
  const threadContents: Array<SidebarSearchResult<TThread>> = input.threadContentResults.map(
    (thread) => ({ kind: "thread", key: input.threadKeyOf(thread), thread }),
  );
  return [
    ...threadTitles,
    ...titleMatchedDiscussions,
    ...projectMatchedDiscussions,
    ...threadContents,
  ];
}

export function discussionRounds(input: DiscussionInput, steps: ReadonlyArray<WorkflowStep>) {
  const byName = new Map(steps.map((step) => [step.name, step]));
  const first = input.participants.map((participant, index) => ({
    participant,
    step: byName.get(`first-${index}`),
  }));
  const choice = workflowAnswer(byName.get("publish")?.result ?? null)?.choice;
  const speakers =
    input.mode === "automatic" || choice === "Everyone"
      ? first
      : first.filter(({ participant }) => choice === `Only ${participant.name}`);
  // A single invited speaker is second-0 regardless of their position in round one.
  const second = speakers.map(({ participant, step: original }, index) => {
    const step = byName.get(`second-${index}`);
    return {
      participant,
      step: step?.threadId && step.threadId !== original?.threadId ? undefined : step,
    };
  });
  return { first, second: second.some(({ step }) => step) ? second : [] };
}
