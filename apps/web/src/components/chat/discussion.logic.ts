import { workflowAnswer } from "@t3tools/client-runtime/workflows";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { parseSideChatCommand } from "@t3tools/shared/composerTrigger";
import { foldSearchQuery, foldWords } from "@t3tools/shared/paletteSearch";
import { foldLatinDiacritics } from "@t3tools/shared/path";
import { countThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";
import {
  DISCUSSION_WORKFLOW,
  DISCUSSION_FOLLOW_UPS,
  DISCUSSION_PASS,
  discussionAudienceOf,
  discussionScope,
  DiscussionMessage,
  DiscussionRoundSummary,
  discussionMessageStep,
  discussionReplyStep,
  discussionSummaryStep,
  discussionProjectTag,
  resolveDiscussionRoster,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ComposerContextRecord,
  type DiscussionInput,
  type ModelSelection,
  type ProviderInstanceId,
  type ResponseContextRecord,
  type RuntimeMode,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import { removeInlineContextReference } from "../../lib/composerContextReferences";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";
import { hasAvailableCompactionProvider } from "./compaction.logic";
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
  summaryModel?: ModelSelection | null,
): DiscussionInput | null {
  if (!baseRef || !question.trim() || selections.length < 2) return null;
  const participants = discussionMembers(selections, names);
  if (participants.length !== selections.length) return null;
  const normalizedSummaryModel =
    summaryModel && summaryModel.model.trim()
      ? {
          instanceId: summaryModel.instanceId,
          model: summaryModel.model.trim(),
          ...(summaryModel.options?.length ? { options: summaryModel.options } : {}),
        }
      : undefined;
  return {
    project,
    baseRef,
    question,
    mode,
    ...(runtimeMode !== undefined ? { runtimeMode } : {}),
    ...(normalizedSummaryModel ? { summaryModel: normalizedSummaryModel } : {}),
    participants:
      mode === "chat"
        ? participants
        : participants.map(({ name, instanceId, model }) => ({ name, instanceId, model })),
  };
}

export function nextDiscussionMemberName(
  existingMembers: ReadonlyArray<{ readonly name: string }>,
  instanceId: string,
  names: ReadonlyMap<string, string>,
): string {
  const base = names.get(instanceId)?.trim() || instanceId;
  const used = new Set(existingMembers.map((member) => member.name.trim().toLowerCase()));
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) {
    candidate = `${base} (${n})`;
  }
  return candidate;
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

export function isTypingLeadingDiscussionMention(
  question: string,
  members: ReadonlyArray<{ readonly name: string }>,
  activeEligible: ReadonlyArray<number>,
): boolean {
  const names = members
    .map(({ name }) => name)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let rest = question.trimStart();
  while (rest.startsWith("@")) {
    const match = names.find(
      (name) =>
        rest.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)),
    );
    if (!match) break;
    rest = rest.slice(match.length + 1).replace(/^[\s,:，：]+/, "");
  }
  if (!rest.startsWith("@") || /[\r\n]/.test(rest)) return false;
  const query = rest.slice(1).toLowerCase();
  if (query === "") return true;
  const hasWhitespace = /\s/.test(query);
  return activeEligible.some((index) => {
    const memberName = (members[index]?.name ?? "").toLowerCase();
    if (!memberName) return false;
    return hasWhitespace ? memberName.startsWith(query) : memberName.includes(query);
  });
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

const DISCUSSION_WORKTREE_WINDOWS_PREFIX =
  /(?<![A-Za-z0-9_])[A-Za-z]:[\\/](?:[^\s"'`]*?[\\/])?worktrees[\\/][^\\/\s"'`]+[\\/]discussion-[^\\/\s"'`]+[\\/]+(?=[^\s"'`)])/gi;
const DISCUSSION_WORKTREE_POSIX_OR_RELATIVE_PREFIX =
  /(?<=^|[\s"'`([,;=：])(?:[\\/]|[^\s"'`]*?[\\/])?worktrees[\\/][^\\/\s"'`]+[\\/]discussion-[^\\/\s"'`]+[\\/]+(?=[^\s"'`)])/gi;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function discussionWorkLabel(label: string, worktreePath: string | undefined): string {
  let result = label;
  const trimmedWorktree = worktreePath?.trim().replace(/[\\/]+$/, "");
  const segments = trimmedWorktree ? trimmedWorktree.split(/[\\/]+/) : [];
  const nonEmptySegments = segments.filter(Boolean);
  const rawName = nonEmptySegments.at(-1);
  const worktreeName = rawName && !/^[A-Za-z]:$/.test(rawName) ? rawName : undefined;

  if (worktreeName && trimmedWorktree) {
    const isWindowsDrive = /^[A-Za-z]:[\\/]/.test(trimmedWorktree);
    const hasRootPrefix = /^[\\/]/.test(trimmedWorktree);
    if (nonEmptySegments.length > 1 || hasRootPrefix) {
      const boundary = isWindowsDrive ? "(?<![A-Za-z0-9_])" : "(?<=^|[\\s\"'`([,;=：])";
      const fullPattern = segments.map(escapeRegexLiteral).join("[\\\\/]+");
      result = result.replace(
        new RegExp(`${boundary}${fullPattern}[\\\\/]+(?=[^\\s"'\`)])`, "gi"),
        "",
      );
      if (/^discussion-/i.test(worktreeName)) {
        const parentSegments = segments.slice(0, -1);
        if (parentSegments.some(Boolean) || hasRootPrefix) {
          const parentPattern = parentSegments.map(escapeRegexLiteral).join("[\\\\/]+");
          result = result.replace(
            new RegExp(
              `${boundary}${parentPattern}[\\\\/]+discussion-[^\\\\/\\s"'\`]+[\\\\/]+(?=[^\\s"'\`)])`,
              "gi",
            ),
            "",
          );
        }
      }
    }
  }

  result = result
    .replace(DISCUSSION_WORKTREE_WINDOWS_PREFIX, "")
    .replace(DISCUSSION_WORKTREE_POSIX_OR_RELATIVE_PREFIX, "");

  if (worktreeName) {
    const escapedName = escapeRegexLiteral(worktreeName);
    result = result.replace(new RegExp(`${escapedName}[\\\\/]+(?=[^\\s"'\`)])`, "gi"), "");
  }

  return result;
}

function stripLeadingDiscussionMentions(
  text: string,
  participants?: ReadonlyArray<{ readonly name: string }>,
): string {
  const names = participants
    ? participants
        .map(({ name }) => name.trim())
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
    : [];
  let rest = text;
  while (rest.startsWith("@")) {
    const matchedName = names.find(
      (name) =>
        rest.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)),
    );
    if (matchedName) {
      rest = rest.slice(matchedName.length + 1).replace(/^[\s,:，：]+/, "");
      continue;
    }
    const genericMatch = rest.match(
      /^@[\p{L}\p{N}_.-]+(?:(?:\s+[\p{L}\p{N}_.-]+)?\s*\(\d+\))?[\s,:，：]*/u,
    );
    if (!genericMatch) break;
    rest = rest.slice(genericMatch[0].length);
  }
  return rest.trim();
}

export function discussionDisplayTitle(title: string): string {
  const plain = replaceComposerContextReferences(title, (entry) => entry.label);
  const firstLine = plain.split(/\r?\n/).find((line) => line.trim()) ?? "";
  return firstLine.replace(/\s+/g, " ").trim();
}

function discussionOutlineTurnTitle(
  question: string,
  maxChars: number,
  participants?: ReadonlyArray<{ readonly name: string }>,
): string {
  const normalized = discussionDisplayTitle(question);
  const body = stripLeadingDiscussionMentions(normalized, participants) || normalized;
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
  const roster = resolveDiscussionRoster(input.participants, steps);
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
      const turnMemberCount =
        message.members?.length ?? Math.max(roster.participants.length, message.models.length);
      for (let pass = 1; pass <= (message.followUps ?? DISCUSSION_FOLLOW_UPS); pass++) {
        let member = -1;
        for (let index = 0; index < turnMemberCount; index += 1) {
          if (byName.has(discussionReplyStep(turn, pass, index))) {
            member = index;
            break;
          }
        }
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

const decodeRoundSummary = Schema.decodeUnknownOption(DiscussionRoundSummary);

export interface DiscussionTurnSummaryState {
  readonly step: WorkflowStep | undefined;
  readonly status: WorkflowStep["status"] | null;
  readonly summary: DiscussionRoundSummary | null;
}

export function discussionTurnSummary(
  steps: ReadonlyArray<WorkflowStep>,
  turn: number,
  stepByName?: ReadonlyMap<string, WorkflowStep>,
): DiscussionTurnSummaryState {
  const stepName = discussionSummaryStep(turn);
  const step = stepByName
    ? stepByName.get(stepName)
    : steps.find((entry) => entry.name === stepName);
  if (!step) {
    return { step: undefined, status: null, summary: null };
  }
  const parsed =
    step.status === "completed" ? Option.getOrNull(decodeRoundSummary(step.result)) : null;
  return {
    step,
    status: step.status,
    summary: parsed,
  };
}

export interface DiscussionSummaryAttribution {
  readonly label: string | null;
  readonly provider: ProviderInstanceEntry | undefined;
  readonly isDedicated: boolean;
}

export function resolveDiscussionSummaryAttribution(
  summary: Pick<DiscussionRoundSummary, "member" | "instanceId" | "author" | "model">,
  members: DiscussionInput["participants"],
  providers: ReadonlyArray<ProviderInstanceEntry>,
  options?: ReadonlyMap<
    ProviderInstanceId,
    ReadonlyArray<{ readonly slug: string; readonly name: string }>
  >,
): DiscussionSummaryAttribution {
  const participant = summary.member !== undefined ? members[summary.member] : undefined;
  const instanceId = participant?.instanceId ?? summary.instanceId;
  const provider = instanceId
    ? providers.find((item) => item.instanceId === instanceId)
    : undefined;
  const modelDisplayName = instanceId
    ? (options?.get(instanceId)?.find((option) => option.slug === summary.model)?.name ??
      provider?.models.find((option) => option.slug === summary.model)?.name ??
      provider?.snapshot.models.find((option) => option.slug === summary.model)?.name)
    : undefined;
  const trimmedAuthor = summary.author?.trim() || undefined;
  const trimmedModel = summary.model.trim() || undefined;

  if (summary.member !== undefined) {
    return {
      label: participant?.name ?? trimmedAuthor ?? modelDisplayName ?? trimmedModel ?? null,
      provider,
      isDedicated: false,
    };
  }

  const customAuthor = trimmedAuthor && trimmedAuthor !== trimmedModel ? trimmedAuthor : undefined;
  return {
    label: customAuthor ?? modelDisplayName ?? trimmedAuthor ?? trimmedModel ?? null,
    provider,
    isDedicated: true,
  };
}

export interface DiscussionJumpTarget {
  readonly audience: readonly number[] | null;
  readonly turn: number;
  readonly rowId: string;
  readonly kind: "turn" | "reply" | "summary";
  readonly replyName?: string | undefined;
}

export interface DiscussionOutlineReply {
  readonly name: string;
  readonly member: number;
  readonly memberName: string;
  readonly pass: number;
  readonly replyTo: string | null;
  readonly preview: string;
  readonly status: WorkflowStep["status"];
}

export interface DiscussionOutlineSummary {
  readonly status: WorkflowStep["status"];
  readonly hasContent: boolean;
}

export interface DiscussionOutlineTurn {
  readonly turn: number;
  readonly scope: string;
  readonly audience: readonly number[] | null;
  readonly visibility: DiscussionMessage["visibility"];
  readonly automatic: boolean;
  readonly title: string;
  readonly rowId: string;
  readonly replies: ReadonlyArray<DiscussionOutlineReply>;
  readonly summary: DiscussionOutlineSummary | null;
  readonly isRunning: boolean;
}

export function discussionOutlineTurns(
  allTimeline: DiscussionTimeline,
  steps: ReadonlyArray<WorkflowStep>,
  participants: DiscussionInput["participants"],
): DiscussionOutlineTurn[] {
  const stepByName = new Map(steps.map((step) => [step.name, step]));
  return allTimeline.map(({ turn, message, replies }) => {
    const scope = discussionScope(message, participants.length);
    const audience = scope === "public" ? null : discussionAudienceOf(message, participants.length);
    const outlineReplies: DiscussionOutlineReply[] = [];
    for (const reply of replies) {
      const { name, member, step } = reply;
      if (!step) continue;
      if (step.status === "running") {
        const pass = Number(name.match(/^reply-\d+-(\d+)-/)?.[1] ?? 0);
        const preview =
          typeof step.result === "string"
            ? discussionPlainSummary(discussionStreamText(step.result))
            : "";
        outlineReplies.push({
          name,
          member,
          memberName: participants[member]?.name ?? "",
          pass,
          replyTo: discussionReplyTo({ member, name, step }, pass, replies, participants) ?? null,
          preview,
          status: step.status,
        });
        continue;
      }
      if (step.status !== "completed" || typeof step.result !== "string") continue;
      const trimmed = step.result.trim();
      if (!trimmed || trimmed === DISCUSSION_PASS) continue;
      const pass = Number(name.match(/^reply-\d+-(\d+)-/)?.[1] ?? 0);
      outlineReplies.push({
        name,
        member,
        memberName: participants[member]?.name ?? "",
        pass,
        replyTo: discussionReplyTo({ member, name, step }, pass, replies, participants) ?? null,
        preview: discussionPlainSummary(step.result),
        status: step.status,
      });
    }

    const summaryState = discussionTurnSummary(steps, turn, stepByName);
    const summary: DiscussionOutlineSummary | null = summaryState.status
      ? {
          status: summaryState.status,
          hasContent:
            summaryState.summary !== null &&
            discussionSummaryMarkdown(summaryState.summary).length > 0,
        }
      : null;
    const isRunning =
      replies.some(({ step }) => step?.status === "running") || summary?.status === "running";

    return {
      turn,
      scope,
      audience,
      visibility: message.visibility,
      automatic: message.automatic,
      title: discussionOutlineTurnTitle(message.question, 36, participants),
      rowId: discussionMessageStep(turn),
      replies: outlineReplies,
      summary,
      isRunning,
    };
  });
}

export const DISCUSSION_SCROLL_SPY_OFFSET_PX = 120;

export function discussionVisibleTurnFromRects(
  containerTop: number,
  entries: ReadonlyArray<{ readonly turn: number; readonly top: number; readonly bottom: number }>,
): number | null {
  if (entries.length === 0) return null;
  const anchor = containerTop + DISCUSSION_SCROLL_SPY_OFFSET_PX;
  for (const entry of entries) {
    if (entry.top <= anchor && entry.bottom > anchor) {
      return entry.turn;
    }
  }
  const visible = entries.filter((entry) => entry.bottom > containerTop);
  const candidates = visible.length > 0 ? visible : entries;
  let best = candidates[0]!;
  let bestDistance =
    best.bottom < anchor ? anchor - best.bottom : best.top > anchor ? best.top - anchor : 0;
  for (let index = 1; index < candidates.length; index += 1) {
    const entry = candidates[index]!;
    const distance =
      entry.bottom < anchor ? anchor - entry.bottom : entry.top > anchor ? entry.top - anchor : 0;
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best.turn;
}

export function discussionProcessCollapseDefault(input: {
  readonly turn: number;
  readonly latestTurnInView: number;
  readonly visibility: DiscussionMessage["visibility"];
  readonly automatic: boolean;
  readonly replyCount: number;
  readonly hasCompletedSummary: boolean;
  readonly isRunning: boolean;
}): boolean {
  if (input.visibility === "independent" || input.isRunning || input.replyCount < 2) {
    return false;
  }
  return (
    input.turn < input.latestTurnInView &&
    (input.hasCompletedSummary || input.automatic || input.replyCount >= 4)
  );
}

export function isDiscussionTurnRunning(input: {
  readonly turn: number;
  readonly message: DiscussionMessage;
  readonly replies: DiscussionTimeline[number]["replies"];
  readonly stepNames: ReadonlySet<string> | ReadonlyMap<string, unknown>;
  readonly summaryStatus: WorkflowStep["status"] | null;
  readonly latestAllTurn: number;
  readonly runEnded: boolean;
  readonly runStatus: WorkflowRun["status"];
}): boolean {
  const hasNextMessageStep = input.stepNames.has(discussionMessageStep(input.turn + 1));
  const hasRunningReply = input.replies.some(({ step }) => step?.status === "running");
  const hasPendingReply =
    !input.runEnded &&
    !input.message.shareOnly &&
    input.replies.some(({ step }) => step === undefined);
  const isAwaitingFollowUp =
    !input.runEnded &&
    input.turn === input.latestAllTurn &&
    input.runStatus === "running" &&
    !hasNextMessageStep &&
    input.summaryStatus !== "running";
  return hasRunningReply || hasPendingReply || isAwaitingFollowUp;
}

export interface DiscussionCollapsibleProcessState {
  readonly collapsibleTurns: readonly number[];
  readonly expandedTurns: readonly number[];
}

function discussionViewScopeKey(message: DiscussionMessage, memberCount: number): string {
  if (
    message.visibility === "public" ||
    (message.visibility === "independent" && !message.audience)
  ) {
    return "public";
  }
  return discussionScope(message, memberCount);
}

export function discussionCollapsibleProcessState(input: {
  readonly allTimeline: DiscussionTimeline;
  readonly memberCount: number;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly processOpenOverrides: ReadonlyMap<number, boolean>;
  readonly latestAllTurn: number;
  readonly runEnded: boolean;
  readonly runStatus: WorkflowRun["status"];
}): DiscussionCollapsibleProcessState {
  const stepByName = new Map(input.steps.map((step) => [step.name, step]));
  const latestTurnByScope = new Map<string, number>();
  for (const { turn, message } of input.allTimeline) {
    latestTurnByScope.set(discussionViewScopeKey(message, input.memberCount), turn);
  }
  const collapsibleTurns: number[] = [];
  const expandedTurns: number[] = [];
  for (const { turn, message, replies } of input.allTimeline) {
    if (message.visibility === "independent" || replies.length < 2) continue;
    const summaryInfo = discussionTurnSummary(input.steps, turn, stepByName);
    const isRunning = isDiscussionTurnRunning({
      turn,
      message,
      replies,
      stepNames: stepByName,
      summaryStatus: summaryInfo.status,
      latestAllTurn: input.latestAllTurn,
      runEnded: input.runEnded,
      runStatus: input.runStatus,
    });
    if (isRunning) continue;
    collapsibleTurns.push(turn);
    const latestTurnInView =
      latestTurnByScope.get(discussionViewScopeKey(message, input.memberCount)) ?? -1;
    const hasCompletedSummary = summaryInfo.status === "completed" && summaryInfo.summary !== null;
    const collapsedByDefault = discussionProcessCollapseDefault({
      turn,
      latestTurnInView,
      visibility: message.visibility,
      automatic: message.automatic,
      replyCount: replies.length,
      hasCompletedSummary,
      isRunning,
    });
    if (input.processOpenOverrides.get(turn) ?? !collapsedByDefault) {
      expandedTurns.push(turn);
    }
  }
  return { collapsibleTurns, expandedTurns };
}

export function setDiscussionProcessOverrides(
  previous: ReadonlyMap<number, boolean>,
  turns: ReadonlyArray<number>,
  expanded: boolean,
): ReadonlyMap<number, boolean> {
  if (turns.length === 0) return previous;
  let changed = false;
  for (const turn of turns) {
    if (previous.get(turn) !== expanded) {
      changed = true;
      break;
    }
  }
  if (!changed) return previous;
  const next = new Map(previous);
  for (const turn of turns) {
    next.set(turn, expanded);
  }
  return next;
}

export function discussionDefaultSummaryMember(
  turnItem: DiscussionTimeline[number],
  memberCount: number,
  removedMembers?: ReadonlySet<number>,
): number {
  const turnMemberCount =
    turnItem.message.members?.length ?? (turnItem.message.models.length || memberCount);
  const rawAudience = discussionAudienceOf(turnItem.message, turnMemberCount);
  const audience = removedMembers
    ? rawAudience.filter((index) => !removedMembers.has(index))
    : rawAudience;
  for (let index = turnItem.replies.length - 1; index >= 0; index -= 1) {
    const reply = turnItem.replies[index]!;
    if (
      reply.step?.status === "completed" &&
      typeof reply.step.result === "string" &&
      reply.step.result.trim().length > 0 &&
      reply.step.result.trim() !== DISCUSSION_PASS &&
      audience.includes(reply.member)
    ) {
      return reply.member;
    }
  }
  return audience[0] ?? 0;
}

export function discussionReplyChainPreview(
  replies: ReadonlyArray<{ readonly member: number; readonly step?: WorkflowStep | undefined }>,
  members: ReadonlyArray<{ readonly name: string }>,
): string[] {
  const chain: string[] = [];
  for (const { member, step } of replies) {
    if (
      step?.status !== "completed" ||
      typeof step.result !== "string" ||
      !step.result.trim() ||
      step.result.trim() === DISCUSSION_PASS
    ) {
      continue;
    }
    const name = members[member]?.name;
    if (!name) continue;
    if (chain.at(-1) !== name) {
      chain.push(name);
    }
  }
  return chain;
}

export interface DiscussionLegacySummaryLabels {
  readonly conclusions: string;
  readonly disagreements: string;
  readonly decisions: string;
}

export function discussionSummaryMarkdown(
  summary: DiscussionRoundSummary,
  labels?: DiscussionLegacySummaryLabels,
): string {
  const markdown = summary.markdown?.trim();
  if (markdown) return markdown;

  const hasStructured =
    summary.conclusions.length > 0 ||
    summary.disagreements.length > 0 ||
    summary.decisions.length > 0;
  const sections: string[] = [];
  const headline = summary.headline.trim();
  if (headline && headline !== "…") {
    sections.push(hasStructured ? `### ${headline}` : headline);
  }
  if (summary.conclusions.length > 0) {
    const items = summary.conclusions
      .map((point, index) => {
        const attributed = point.members?.length ? ` (${point.members.join(", ")})` : "";
        return `${index + 1}. ${point.text}${attributed}`;
      })
      .join("\n");
    sections.push(labels ? `#### ${labels.conclusions}\n${items}` : items);
  }
  if (summary.disagreements.length > 0) {
    const items = summary.disagreements
      .map((entry) =>
        [
          `- **${entry.topic}**`,
          ...entry.positions.map((position) => `  - **${position.member}**: ${position.stance}`),
        ].join("\n"),
      )
      .join("\n");
    sections.push(labels ? `#### ${labels.disagreements}\n${items}` : items);
  }
  if (summary.decisions.length > 0) {
    const items = summary.decisions.map((decision) => `- ${decision}`).join("\n");
    sections.push(labels ? `#### ${labels.decisions}\n${items}` : items);
  }
  return sections.join("\n\n");
}

function discussionSummaryPlainText(summary: DiscussionRoundSummary): string {
  return discussionPlainSummary(discussionSummaryMarkdown(summary));
}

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
  const scope = audience === null ? "public" : [...audience].sort((a, b) => a - b).join(",");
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

// Server conversation() only injects public-scope history into independent turns when includeHistory is set.
export function discussionIndependentPriorRoundCount(timeline: DiscussionTimeline): number {
  return discussionPublicBackground(timeline).length;
}

export interface DiscussionBranchContextItem {
  readonly kind: "public" | "independent";
  readonly turn: number;
  readonly message: DiscussionMessage;
  readonly replies: DiscussionTimeline[number]["replies"];
}

export function discussionBranchContext(
  timeline: DiscussionTimeline,
  audience: readonly number[] | null,
): DiscussionBranchContextItem[] {
  if (audience === null || audience.length === 0) return [];
  const privateMember = audience.length === 1 ? audience[0]! : null;
  const items: DiscussionBranchContextItem[] = [];
  for (const { turn, message, replies } of timeline) {
    if (message.visibility === "public") {
      items.push({ kind: "public", turn, message, replies });
      continue;
    }
    if (privateMember === null || message.visibility !== "independent") continue;
    const ownReplies = replies.filter(
      ({ member, step }) =>
        member === privateMember &&
        step?.status === "completed" &&
        typeof step.result === "string" &&
        step.result.trim().length > 0 &&
        step.result.trim() !== DISCUSSION_PASS,
    );
    if (ownReplies.length === 0) continue;
    items.push({ kind: "independent", turn, message, replies: ownReplies });
  }
  return items;
}

export function discussionBranchSummaries(timeline: DiscussionTimeline, members: number) {
  const branches = new Map<string, { audience: number[]; count: number }>();
  for (const { message } of timeline) {
    const scope = discussionScope(message, members);
    if (scope === "public") continue;
    const audience = discussionAudienceOf(message, members);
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

export interface DiscussionFindMatch {
  readonly id: string;
  readonly turn: number;
  readonly kind: "question" | "reply" | "summary";
  readonly member: number | null;
  readonly replyName: string | null;
  readonly isIndependent: boolean;
  readonly scope: string;
  readonly audience: readonly number[] | null;
  readonly occurrence: number;
}

export interface DiscussionOtherViewMatchSummary {
  readonly scope: string;
  readonly audience: readonly number[] | null;
  readonly count: number;
}

export interface DiscussionFindResult {
  readonly matches: readonly DiscussionFindMatch[];
  readonly otherViews: readonly DiscussionOtherViewMatchSummary[];
}

export const EMPTY_DISCUSSION_FIND_RESULT: DiscussionFindResult = {
  matches: [],
  otherViews: [],
};

export function discussionFindResult(
  timeline: DiscussionTimeline,
  sources: readonly DiscussionSource[],
  activeAudience: readonly number[] | null,
  memberCount: number,
  query: string,
  steps?: ReadonlyArray<WorkflowStep>,
): DiscussionFindResult {
  const trimmed = query.trim();
  if (!trimmed) return EMPTY_DISCUSSION_FIND_RESULT;

  const sourceTextById = new Map(sources.map((source) => [source.id, source.text]));
  const stepByName = steps ? new Map(steps.map((step) => [step.name, step])) : undefined;
  const activeScope =
    activeAudience === null ? "public" : [...activeAudience].sort((a, b) => a - b).join(",");
  const matches: DiscussionFindMatch[] = [];
  const otherByScope = new Map<
    string,
    { scope: string; audience: readonly number[] | null; count: number }
  >();

  const recordMatches = (
    match: Omit<DiscussionFindMatch, "occurrence">,
    occurrenceCount: number,
  ) => {
    if (occurrenceCount <= 0) return;
    if (match.scope === activeScope) {
      for (let occurrence = 0; occurrence < occurrenceCount; occurrence += 1) {
        matches.push({ ...match, occurrence });
      }
      return;
    }
    const existing = otherByScope.get(match.scope);
    if (existing) existing.count += occurrenceCount;
    else
      otherByScope.set(match.scope, {
        scope: match.scope,
        audience: match.audience,
        count: occurrenceCount,
      });
  };

  for (const { turn, message, replies } of timeline) {
    const scope = discussionScope(message, memberCount);
    const audience = scope === "public" ? null : discussionAudienceOf(message, memberCount);
    const isIndependent = message.visibility === "independent";
    const questionId = discussionMessageStep(turn);
    const questionText = sourceTextById.get(questionId) ?? message.question;
    const questionOccurrences = countThreadSearchOccurrences(questionText, trimmed);
    if (questionOccurrences > 0) {
      recordMatches(
        {
          id: questionId,
          turn,
          kind: "question",
          member: null,
          replyName: null,
          isIndependent,
          scope,
          audience,
        },
        questionOccurrences,
      );
    }
    for (const { name, member, step } of replies) {
      if (typeof step?.result !== "string") continue;
      const trimmedResult = step.result.trim();
      if (!trimmedResult || trimmedResult === DISCUSSION_PASS) continue;
      const visibleText = discussionPlainSummary(step.result);
      const replyOccurrences = countThreadSearchOccurrences(visibleText, trimmed);
      if (replyOccurrences > 0) {
        recordMatches(
          {
            id: name,
            turn,
            kind: "reply",
            member,
            replyName: name,
            isIndependent,
            scope,
            audience,
          },
          replyOccurrences,
        );
      }
    }
    if (steps) {
      const { summary } = discussionTurnSummary(steps, turn, stepByName);
      if (summary) {
        const summaryText = discussionSummaryPlainText(summary);
        const summaryOccurrences = countThreadSearchOccurrences(summaryText, trimmed);
        if (summaryOccurrences > 0) {
          recordMatches(
            {
              id: discussionSummaryStep(turn),
              turn,
              kind: "summary",
              member: summary.member ?? null,
              replyName: null,
              isIndependent,
              scope,
              audience,
            },
            summaryOccurrences,
          );
        }
      }
    }
  }

  const otherViews = [...otherByScope.values()].sort((left, right) => {
    if (left.scope === "public") return -1;
    if (right.scope === "public") return 1;
    return 0;
  });

  return { matches, otherViews };
}

export function discussionFindRevealTargets(match: DiscussionFindMatch | null): {
  readonly expandCardTurn: number | null;
  readonly expandProcessTurn: number | null;
  readonly expandReplyName: string | null;
} {
  if (!match || match.kind !== "reply") {
    return { expandCardTurn: null, expandProcessTurn: null, expandReplyName: null };
  }
  if (match.isIndependent) {
    return {
      expandCardTurn: match.turn,
      expandProcessTurn: null,
      expandReplyName: match.replyName,
    };
  }
  return {
    expandCardTurn: null,
    expandProcessTurn: match.turn,
    expandReplyName: match.replyName,
  };
}

export type DiscussionMemberStatus = "running" | "completed" | "failed" | "idle";

export interface DiscussionMemberSummary {
  readonly index: number;
  readonly name: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: ModelSelection["options"] | undefined;
  readonly status: DiscussionMemberStatus;
  readonly threadRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
}

export function discussionMemberSummaries(
  timeline: DiscussionTimeline,
  participants: DiscussionInput["participants"],
  selections: ReadonlyArray<ModelSelection>,
  discussionEnvironmentId: EnvironmentId,
  runActive: boolean,
): DiscussionMemberSummary[] {
  const latestModelRow = timeline.at(-1)?.message.models;
  return participants.map((participant, index) => {
    let running = false;
    let latestStatus: WorkflowStep["status"] | null = null;
    let threadRef: DiscussionMemberSummary["threadRef"] = null;

    for (let turnIndex = timeline.length - 1; turnIndex >= 0; turnIndex -= 1) {
      const replies = timeline[turnIndex]!.replies;
      for (let replyIndex = replies.length - 1; replyIndex >= 0; replyIndex -= 1) {
        const reply = replies[replyIndex]!;
        if (reply.member !== index || !reply.step) continue;
        if (runActive && reply.step.status === "running") running = true;
        if (latestStatus === null) latestStatus = reply.step.status;
        if (threadRef === null && reply.step.threadId) {
          threadRef = {
            environmentId: discussionStepEnvironmentId(
              reply.step.environmentId,
              discussionEnvironmentId,
            ),
            threadId: ThreadId.make(reply.step.threadId),
          };
        }
      }
    }

    const status: DiscussionMemberStatus = running
      ? "running"
      : latestStatus === "failed"
        ? "failed"
        : latestStatus === "completed"
          ? "completed"
          : "idle";
    const selection = selections[index];
    const rowModel = latestModelRow?.[index];
    return {
      index,
      name: participant.name,
      instanceId: participant.instanceId,
      model: selection?.model ?? rowModel?.model ?? participant.model,
      options: selection?.options ?? rowModel?.options ?? participant.options,
      status,
      threadRef,
    };
  });
}

export interface DiscussionActiveMemberSummary extends DiscussionMemberSummary {
  readonly hasScopedThread: boolean;
}

export function discussionActiveMemberSummaries(input: {
  readonly allTimeline: DiscussionTimeline;
  readonly audience: readonly number[] | null;
  readonly participants: DiscussionInput["participants"];
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly discussionEnvironmentId: EnvironmentId;
  readonly runActive: boolean;
}): DiscussionActiveMemberSummary[] {
  const overall = discussionMemberSummaries(
    input.allTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
  );
  const scopedTimeline = discussionViewItems(
    input.allTimeline,
    input.audience,
    input.participants.length,
  );
  const scoped = discussionMemberSummaries(
    scopedTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
  );
  return overall.map((member, index) => {
    const scopedThreadRef = scoped[index]?.threadRef ?? null;
    return {
      ...member,
      threadRef: scopedThreadRef ?? member.threadRef,
      hasScopedThread: scopedThreadRef !== null,
    };
  });
}

export const DISCUSSION_COMPARE_MAX_WIDTH = 1152;

export function resolveDiscussionCompareLayout(input: {
  readonly containerWidth: number;
  readonly lanePadding: number;
  readonly chatLeft: number;
  readonly chatWidth: number;
  readonly chatInsetStart: number;
  readonly inlineDetailsCardX: number | null;
  readonly maxCompareWidth?: number;
}): { readonly marginInlineStart: number; readonly maxWidth: number } | null {
  if (input.containerWidth <= 0) return null;
  const maxCompareWidth = input.maxCompareWidth ?? DISCUSSION_COMPARE_MAX_WIDTH;
  const laneStart = input.lanePadding + input.chatInsetStart;
  const laneEnd =
    input.inlineDetailsCardX !== null
      ? input.inlineDetailsCardX - DETAILS_CARD_CLEARANCE
      : input.containerWidth - input.lanePadding;
  const availableWidth = Math.max(0, laneEnd - laneStart);
  if (availableWidth <= 0) return null;
  const width = Math.min(maxCompareWidth, availableWidth);
  const idealLeft = input.chatLeft + (input.chatWidth - width) / 2;
  const left = Math.max(laneStart, Math.min(idealLeft, laneEnd - width));
  return {
    marginInlineStart: Math.max(0, Math.round(left - laneStart)),
    maxWidth: Math.round(width),
  };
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
                author: members[member]?.name ?? "",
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

export const DISCUSSION_SCROLL_TO_BOTTOM_THRESHOLD_PX = 80;

export function shouldShowDiscussionScrollToBottom(input: {
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly following: boolean;
}): boolean {
  const distanceFromBottom = input.scrollHeight - input.scrollTop - input.clientHeight;
  return !input.following && distanceFromBottom > DISCUSSION_SCROLL_TO_BOTTOM_THRESHOLD_PX;
}

export type DiscussionSendActionMode = "send" | "queue" | "interrupt" | "blocked-by-queue";

export function discussionSendActionMode(input: {
  readonly canStop: boolean;
  readonly hasQueued: boolean;
  readonly interruptRequested: boolean;
}): DiscussionSendActionMode {
  if (!input.canStop) return "send";
  if (input.interruptRequested) return "interrupt";
  return input.hasQueued ? "blocked-by-queue" : "queue";
}

export function formatDiscussionQueuedScope(
  message: Pick<DiscussionMessage, "visibility" | "audience" | "recipients" | "shareOnly">,
  members: ReadonlyArray<{ readonly name: string }>,
  resolve: MessageResolver = mSource,
): string {
  const joinNames = (indices: ReadonlyArray<number>) =>
    indices
      .map((index) => members[index]?.name)
      .filter((name): name is string => Boolean(name))
      .join(", ");

  if (message.visibility === "independent") {
    const scoped =
      message.audience && message.audience.length < members.length
        ? joinNames(message.audience)
        : "";
    return scoped
      ? resolve(msg`Queued · Independent answers · ${{ names: scoped }}`)
      : resolve(msg("Queued · Independent answers"));
  }
  if (message.visibility === "single") {
    const target = message.audience?.[0] ?? message.recipients[0];
    const name = target === undefined ? "" : (members[target]?.name ?? "");
    return name
      ? resolve(msg`Queued · Private chat with ${{ name }}`)
      : resolve(msg("Queued · Private chat"));
  }
  if (message.visibility === "group") {
    const names = joinNames(message.audience ?? message.recipients);
    return names
      ? resolve(msg`Queued · Group · ${{ names }}`)
      : resolve(msg("Queued · Group discussion"));
  }
  if (
    !message.shareOnly &&
    message.recipients.length > 0 &&
    message.recipients.length < members.length
  ) {
    const names = joinNames(message.recipients);
    if (names) return resolve(msg`Queued · ${{ names }}`);
  }
  return resolve(msg("Queued · Everyone"));
}

export function discussionQueuedSummary(
  message: Pick<DiscussionMessage, "question" | "materials" | "shares">,
  resolve: MessageResolver = mSource,
): string {
  if (isAttachmentOnlyBootstrapPrompt(message.question)) {
    const fileNames = (message.materials?.attachments ?? [])
      .map((file) => file.name.trim())
      .filter(Boolean);
    if (fileNames.length > 0) return fileNames.join(", ");
    return message.shares?.length
      ? resolve(msg("Shared messages"))
      : resolve(msg("Attached files"));
  }
  const plain = discussionPlainSummary(
    composerFileLinksToPlainText(
      replaceComposerContextReferences(message.question, (entry) => entry.label),
    ),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (plain) return plain;
  const fileNames = (message.materials?.attachments ?? [])
    .map((file) => file.name.trim())
    .filter(Boolean);
  if (fileNames.length > 0) return fileNames.join(", ");
  return message.shares?.length ? resolve(msg("Shared messages")) : "";
}

export interface DiscussionQueuedCancelDraftRestore {
  readonly scope: string;
  readonly prompt: string | null;
  readonly shares: readonly string[];
  readonly shareOnly: boolean;
}

export function discussionQueuedCancelDraftRestore(input: {
  readonly queued: DiscussionMessage;
  readonly memberCount: number;
  readonly targetPrompt: string;
  readonly targetSharesCount?: number;
}): DiscussionQueuedCancelDraftRestore {
  const scope = discussionScope(input.queued, input.memberCount);
  const queuedShares = input.queued.shares ?? [];
  const shares =
    (input.targetSharesCount ?? 0) === 0 && queuedShares.length > 0 ? [...queuedShares] : [];
  const prompt =
    input.targetPrompt.trim().length === 0 &&
    !input.queued.shareOnly &&
    !isAttachmentOnlyBootstrapPrompt(input.queued.question) &&
    input.queued.question.trim().length > 0
      ? input.queued.question
      : null;
  return {
    scope,
    prompt,
    shares,
    shareOnly: input.queued.shareOnly === true && shares.length > 0,
  };
}

export function discussionCompactMemberTarget(input: {
  readonly scopedTimeline: DiscussionTimeline;
  readonly allTimeline: DiscussionTimeline;
  readonly participants: DiscussionInput["participants"];
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly discussionEnvironmentId: EnvironmentId;
  readonly runActive: boolean;
  readonly memberIndex: number;
}): DiscussionMemberSummary | null {
  const overall = discussionMemberSummaries(
    input.allTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
  )[input.memberIndex];
  if (!overall) return null;
  const scoped = discussionMemberSummaries(
    input.scopedTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
  )[input.memberIndex];
  const threadRef = scoped?.threadRef ?? overall.threadRef;
  if (threadRef === null) return null;
  return {
    ...overall,
    threadRef,
    status:
      overall.status === "running" || scoped?.status === "running" ? "running" : overall.status,
  };
}

export function discussionCompactableMembers(input: {
  readonly members: ReadonlyArray<DiscussionActiveMemberSummary>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
  readonly idleOnly?: boolean;
}): DiscussionActiveMemberSummary[] {
  const seenThreads = new Set<string>();
  return input.members.filter((member) => {
    if (!member.threadRef) return false;
    if (input.idleOnly && member.status === "running") return false;
    if (!input.operableEnvironments.has(member.threadRef.environmentId)) return false;
    const provider = input.providers.find((item) => item.instanceId === member.instanceId);
    if (
      !provider ||
      !hasAvailableCompactionProvider({
        providers: input.providers,
        driverKind: provider.driverKind,
        instanceId: member.instanceId,
        lockedInstanceId: member.instanceId,
      })
    ) {
      return false;
    }
    const threadKey = `${member.threadRef.environmentId}:${member.threadRef.threadId}`;
    if (seenThreads.has(threadKey)) return false;
    seenThreads.add(threadKey);
    return true;
  });
}

export function formatDiscussionReplyToQuestion(
  question: string,
  replyTo: Pick<ResponseContextRecord, "contextId" | "citation" | "label" | "subagents"> | null,
): string {
  if (!replyTo) return question;
  const cleanedQuestion = removeInlineContextReference(question, replyTo.contextId).prompt;
  const excerpt = (replyTo.citation.text.trim() || replyTo.label.trim()).replace(/\r\n/g, "\n");
  if (!excerpt) return cleanedQuestion;
  const quotedLines = excerpt.split("\n").map((line) => (line.length > 0 ? `> ${line}` : ">"));
  const subagentTitles = replyTo.subagents
    ?.map((subagent) => subagent.title.trim())
    .filter(Boolean)
    .join(", ");
  const header = subagentTitles ? [`> ${subagentTitles}:`] : [];
  const comment = replyTo.citation.comment?.trim();
  const trimmedQuestion = cleanedQuestion.trim();
  return [
    [...header, ...quotedLines].join("\n"),
    ...(comment ? [comment] : []),
    ...(trimmedQuestion ? [cleanedQuestion] : []),
  ].join("\n\n");
}

const DISCUSSION_QUOTE_PREVIEW_MAX_CHARS = 140;
const DISCUSSION_QUOTE_EXCERPT_MAX_CHARS = 500;
export const MAX_DISCUSSION_DRAFT_QUOTES = 10;

export interface DiscussionDraftQuote {
  readonly id: string;
  readonly sourceId: string;
  readonly author: string | null;
  readonly text: string;
}

function truncateAtCodePoint(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars;
  return `${text.slice(0, end).trimEnd()}…`;
}

function normalizeQuoteText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/\n{3,}/g, "\n\n");
}

export function createDiscussionDraftQuote(input: {
  readonly sourceId: string;
  readonly author: string | null;
  readonly text: string;
}): DiscussionDraftQuote | null {
  const normalized = normalizeQuoteText(input.text);
  if (!normalized) return null;
  const author = input.author?.trim() || null;
  return {
    id: `${input.sourceId}:${normalized.length}:${normalized.slice(0, 48)}:${normalized.slice(-24)}`,
    sourceId: input.sourceId,
    author,
    text: normalized,
  };
}

export function appendDiscussionDraftQuotes(
  existing: ReadonlyArray<DiscussionDraftQuote>,
  incoming: ReadonlyArray<DiscussionDraftQuote>,
): ReadonlyArray<DiscussionDraftQuote> {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((item) => item.id));
  const next = [...existing];
  for (const item of incoming) {
    if (seen.has(item.id)) continue;
    if (next.length >= MAX_DISCUSSION_DRAFT_QUOTES) break;
    seen.add(item.id);
    next.push(item);
  }
  return next.length === existing.length ? existing : next;
}

export function removeDiscussionDraftQuote(
  existing: ReadonlyArray<DiscussionDraftQuote>,
  quoteId: string,
): ReadonlyArray<DiscussionDraftQuote> {
  const next = existing.filter((item) => item.id !== quoteId);
  return next.length === existing.length ? existing : next;
}

export function discussionQuotePreview(source: Pick<DiscussionSource, "text">): string {
  const plain = markdownPlainText(source.text, { singleTilde: false }).replace(/\s+/g, " ").trim();
  return truncateAtCodePoint(plain, DISCUSSION_QUOTE_PREVIEW_MAX_CHARS);
}

export function formatDiscussionQuotedSourcesQuestion(
  question: string,
  quotes: ReadonlyArray<Pick<DiscussionSource, "author" | "text">>,
): string {
  if (quotes.length === 0 || !question.trim()) return question;
  const blocks: string[] = [];
  for (const source of quotes) {
    const normalized = normalizeQuoteText(source.text);
    if (!normalized) continue;
    const excerpt = truncateAtCodePoint(normalized, DISCUSSION_QUOTE_EXCERPT_MAX_CHARS);
    const quotedLines = excerpt.split("\n").map((line) => (line.length > 0 ? `> ${line}` : ">"));
    const author = source.author?.trim();
    const header = author ? [`> ${author}:`] : [];
    blocks.push([...header, ...quotedLines].join("\n"));
  }
  if (blocks.length === 0) return question;
  return [...blocks, question].join("\n\n");
}

export function formatDiscussionQuotedSourceQuestion(
  question: string,
  source: Pick<DiscussionSource, "author" | "text"> | null,
): string {
  return source ? formatDiscussionQuotedSourcesQuestion(question, [source]) : question;
}

export function discussionUnsupportedSlashCommand(input: {
  readonly question: string;
  readonly allowUsageLimits: boolean;
  readonly allowSideChat: boolean;
  readonly allowCompact: boolean;
}): boolean {
  const trimmed = input.question.trim();
  if (!trimmed.startsWith("/")) return false;
  if (input.allowUsageLimits && isUsageLimitsCommand(trimmed)) return false;
  if (input.allowSideChat && parseSideChatCommand(trimmed) !== null) return false;
  if (input.allowCompact && /^\/compact$/i.test(trimmed)) return false;
  return /^\/(?:clear|compact|goal|side|btw|logout|context|usage-limits)(?:\s|$)/i.test(trimmed);
}
