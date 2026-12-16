import { workflowAnswer } from "@t3tools/client-runtime/workflows";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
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
