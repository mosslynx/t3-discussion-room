import {
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  DiscussionAutopilotPhase,
  DiscussionAutopilotStatus,
  DiscussionMessage,
  DiscussionRoundSummary,
  NonNegativeInt,
  OrchestratorMcpFailure,
  WorkflowRunStatus,
  discussionMessageStep,
  discussionScope,
  resolveDiscussionAutopilot,
  resolveDiscussionRoster,
  type DiscussionParticipant,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  collectSafeReferenceLabelsByTurn,
  discussionTitle,
  sanitizeConversationReferenceText,
} from "../../../workflows/discussionMessage.ts";

export const DISCUSSION_READ_DEFAULT_LIMIT = 10;
export const DISCUSSION_READ_MAX_LIMIT = 50;
export const DISCUSSION_READ_DEFAULT_MAX_CHARS = 1_200;
export const DISCUSSION_READ_TURN_DEFAULT_MAX_CHARS = 4_000;
export const DISCUSSION_READ_MAX_CHARS = 20_000;
// Matches t3_thread_read's UTF-8 byte cap so CJK text never overflows client tool-output limits.
export const DISCUSSION_READ_RESULT_MAX_BYTES = 30_000;

const TRUNCATED_TEXT_NOTE =
  "Some text is cut off (`textTruncated`). Raise `maxCharsPerReply`, or read an entry with `step` and `textOffset=nextTextOffset`.";

export const DiscussionReadView = Schema.Literals(["public", "summary"]);
export type DiscussionReadView = typeof DiscussionReadView.Type;

export const DiscussionReadParticipant = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  removed: Schema.optional(Schema.Literal(true)),
});

export const DiscussionReadQuote = Schema.Struct({
  step: Schema.String,
  author: Schema.String,
  text: Schema.String,
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(NonNegativeInt),
});
export type DiscussionReadQuote = typeof DiscussionReadQuote.Type;

export const DiscussionReadReply = Schema.Struct({
  step: Schema.String,
  pass: NonNegativeInt,
  author: Schema.String,
  model: Schema.String,
  text: Schema.String,
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(NonNegativeInt),
});
export type DiscussionReadReply = typeof DiscussionReadReply.Type;

export const DiscussionReadSummary = Schema.Struct({
  step: Schema.String,
  author: Schema.String,
  model: Schema.String,
  headline: Schema.String,
  text: Schema.String,
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(NonNegativeInt),
});
export type DiscussionReadSummary = typeof DiscussionReadSummary.Type;

export const DiscussionReadTurn = Schema.Struct({
  turn: NonNegativeInt,
  question: Schema.String,
  questionTruncated: Schema.optional(Schema.Literal(true)),
  quotes: Schema.optional(Schema.Array(DiscussionReadQuote)),
  replyCount: NonNegativeInt,
  replies: Schema.optional(Schema.Array(DiscussionReadReply)),
  summary: Schema.optional(DiscussionReadSummary),
});
export type DiscussionReadTurn = typeof DiscussionReadTurn.Type;

export const DiscussionReadStep = Schema.Struct({
  step: Schema.String,
  turn: NonNegativeInt,
  kind: Schema.Literals(["reply", "summary", "quote"]),
  author: Schema.String,
  model: Schema.optional(Schema.String),
  pass: Schema.optional(NonNegativeInt),
  headline: Schema.optional(Schema.String),
  text: Schema.String,
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(NonNegativeInt),
});
export type DiscussionReadStep = typeof DiscussionReadStep.Type;

export const DiscussionReadAutopilot = Schema.Struct({
  autopilotId: Schema.String,
  status: DiscussionAutopilotStatus,
  phase: DiscussionAutopilotPhase,
  stageCount: NonNegativeInt,
  revisionCount: NonNegativeInt,
  discussionRoundCount: NonNegativeInt,
  activeThreadId: Schema.optional(Schema.String),
  activeReviewId: Schema.optional(Schema.String),
  pauseRule: Schema.optional(Schema.String),
  pauseReason: Schema.optional(Schema.String),
  pauseEvidence: Schema.optional(Schema.String),
  pauseTriggered: Schema.optional(Schema.Boolean),
  deliverySummary: Schema.optional(Schema.String),
});
export type DiscussionReadAutopilot = typeof DiscussionReadAutopilot.Type;

export const DiscussionReadResult = Schema.Struct({
  runId: Schema.String,
  title: Schema.String,
  status: WorkflowRunStatus,
  project: Schema.String,
  participants: Schema.Array(DiscussionReadParticipant),
  autopilot: Schema.optional(DiscussionReadAutopilot),
  view: DiscussionReadView,
  totalPublicTurns: NonNegativeInt,
  turns: Schema.Array(DiscussionReadTurn),
  step: Schema.optional(DiscussionReadStep),
  hasMore: Schema.Boolean,
  nextAfterTurn: Schema.NullOr(NonNegativeInt),
  nextTextOffset: Schema.optional(NonNegativeInt),
  note: Schema.optional(Schema.String),
});
export type DiscussionReadResult = typeof DiscussionReadResult.Type;

const AUTOPILOT_READ_FIELD_MAX_CHARS = 1_000;

export function summarizePublicAutopilot(
  detail: WorkflowRunDetail,
): DiscussionReadAutopilot | undefined {
  const autopilot = resolveDiscussionAutopilot(detail.steps);
  if (autopilot === null) return undefined;
  const clip = (text: string) => sliceText(text, 0, AUTOPILOT_READ_FIELD_MAX_CHARS).text;
  return {
    autopilotId: autopilot.autopilotId,
    status: autopilot.status,
    phase: autopilot.phase,
    stageCount: autopilot.stageCount,
    revisionCount: autopilot.revisionCount,
    discussionRoundCount: autopilot.discussionRoundCount,
    ...(autopilot.activeThreadId === undefined ? {} : { activeThreadId: autopilot.activeThreadId }),
    ...(autopilot.activeReviewId === undefined ? {} : { activeReviewId: autopilot.activeReviewId }),
    ...(autopilot.pauseRule === undefined ? {} : { pauseRule: clip(autopilot.pauseRule) }),
    ...(autopilot.pauseReason === undefined ? {} : { pauseReason: clip(autopilot.pauseReason) }),
    ...(autopilot.pauseEvidence === undefined
      ? {}
      : { pauseEvidence: clip(autopilot.pauseEvidence) }),
    ...(autopilot.pauseTriggered === undefined ? {} : { pauseTriggered: autopilot.pauseTriggered }),
    ...(autopilot.deliverySummary === undefined
      ? {}
      : { deliverySummary: clip(autopilot.deliverySummary) }),
  };
}

export interface DiscussionReadParams {
  readonly runId: string;
  readonly view?: DiscussionReadView | undefined;
  readonly afterTurn?: number | undefined;
  readonly limit?: number | undefined;
  readonly maxCharsPerReply?: number | undefined;
  readonly turn?: number | undefined;
  readonly step?: string | undefined;
  readonly textOffset?: number | undefined;
}

interface RawQuote {
  readonly step: string;
  readonly author: string;
  readonly model?: string | undefined;
  readonly text: string;
}

interface RawReply {
  readonly step: string;
  readonly pass: number;
  readonly author: string;
  readonly model: string;
  readonly text: string;
}

interface RawSummary {
  readonly step: string;
  readonly author: string;
  readonly model: string;
  readonly headline: string;
  readonly text: string;
}

interface RawPublicTurn {
  readonly turn: number;
  readonly question: string;
  readonly quotes: ReadonlyArray<RawQuote>;
  readonly replies: ReadonlyArray<RawReply>;
  readonly summary?: RawSummary | undefined;
}

interface RawPublicStep {
  readonly step: string;
  readonly turn: number;
  readonly kind: "reply" | "summary" | "quote";
  readonly author: string;
  readonly model?: string | undefined;
  readonly pass?: number | undefined;
  readonly headline?: string | undefined;
  readonly text: string;
}

const decodeMessage = Schema.decodeUnknownOption(DiscussionMessage);
const decodeSummary = Schema.decodeUnknownOption(DiscussionRoundSummary);
const legacyRoundEntry = Schema.Struct({ author: Schema.String });
const decodeLegacyResult = Schema.decodeUnknownOption(
  Schema.Struct({
    second: Schema.optional(Schema.Array(legacyRoundEntry)),
  }),
);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** A cut inside a surrogate pair would leave half an emoji on each page. */
function textPageEnd(text: string, offset: number, maxChars: number): number {
  const end = offset + maxChars;
  if (end >= text.length) return end;
  const last = text.charCodeAt(end - 1);
  if (last < 0xd800 || last > 0xdbff) return end;
  return end - 1 > offset ? end - 1 : end + 1;
}

function textPageStart(text: string, offset: number): number {
  if (offset <= 0 || offset >= text.length) return Math.max(offset, 0);
  const code = text.charCodeAt(offset);
  const prev = text.charCodeAt(offset - 1);
  return code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff ? offset - 1 : offset;
}

function sliceText(text: string, offset: number, maxChars: number) {
  const start = textPageStart(text, offset);
  const end = textPageEnd(text, start, maxChars);
  const textTruncated = text.length > end;
  return {
    text: text.slice(start, end),
    textTruncated,
    ...(textTruncated ? { nextTextOffset: end } : {}),
  };
}

function longestFitting(low: number, high: number, fits: (length: number) => boolean): number {
  let best = low - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function formatSummaryMarkdown(summary: DiscussionRoundSummary): string {
  if (summary.markdown !== undefined && summary.markdown.trim().length > 0) {
    return summary.markdown;
  }
  const sections: Array<string> = [summary.headline];
  if (summary.conclusions.length > 0) {
    sections.push(
      "### Conclusions\n" +
        summary.conclusions
          .map((point) =>
            point.members?.length
              ? `- ${point.text} (${point.members.join(", ")})`
              : `- ${point.text}`,
          )
          .join("\n"),
    );
  }
  if (summary.disagreements.length > 0) {
    sections.push(
      "### Disagreements\n" +
        summary.disagreements
          .map(
            (item) =>
              `- **${item.topic}**: ` +
              item.positions.map((pos) => `${pos.member}: ${pos.stance}`).join("; "),
          )
          .join("\n"),
    );
  }
  if (summary.decisions.length > 0) {
    sections.push(
      "### Decisions\n" + summary.decisions.map((decision) => `- ${decision}`).join("\n"),
    );
  }
  return sections.join("\n\n");
}

function buildRawSummary(
  stepName: string,
  summary: DiscussionRoundSummary,
  members: ReadonlyArray<DiscussionParticipant>,
  rosterParticipants: ReadonlyArray<DiscussionParticipant>,
): RawSummary {
  const participant =
    summary.member === undefined
      ? undefined
      : (members[summary.member] ?? rosterParticipants[summary.member]);
  return {
    step: stepName,
    author: summary.author ?? participant?.name ?? summary.model,
    model: summary.model,
    headline: summary.headline,
    text: formatSummaryMarkdown(summary),
  };
}

function extractChatTurns(
  detail: WorkflowRunDetail,
  rosterParticipants: ReadonlyArray<DiscussionParticipant>,
) {
  const discussion = detail.discussion!;
  const initialParticipants = discussion.participants;
  const messagesByTurn = new Map<number, DiscussionMessage>();
  if (discussion.chat !== undefined) {
    messagesByTurn.set(0, {
      ...discussion.chat,
      question: discussion.question,
      models: initialParticipants.map(({ model, options }) => ({
        model,
        ...(options ? { options } : {}),
      })),
    });
  }

  interface ParsedReplyStep {
    readonly step: string;
    readonly pass: number;
    readonly member: number;
    readonly text: string;
    readonly order: number;
  }

  const repliesByTurn = new Map<number, Array<ParsedReplyStep>>();
  const summariesByTurn = new Map<
    number,
    { readonly step: string; readonly summary: DiscussionRoundSummary }
  >();

  for (const [order, step] of detail.steps.entries()) {
    if (step.status !== "completed") continue;
    const messageMatch = /^message-(\d+)$/.exec(step.name);
    if (messageMatch) {
      const turn = Number(messageMatch[1]);
      if (!Number.isSafeInteger(turn) || turn === 0) continue;
      const decoded = decodeMessage(step.result);
      if (Option.isSome(decoded)) messagesByTurn.set(turn, decoded.value);
      continue;
    }
    const replyMatch = /^reply-(\d+)-(\d+)-(\d+)$/.exec(step.name);
    if (replyMatch) {
      if (typeof step.result !== "string") continue;
      const trimmed = step.result.trim();
      if (!trimmed || trimmed === DISCUSSION_PASS) continue;
      const turn = Number(replyMatch[1]);
      const pass = Number(replyMatch[2]);
      const member = Number(replyMatch[3]);
      if (
        !Number.isSafeInteger(turn) ||
        !Number.isSafeInteger(pass) ||
        !Number.isSafeInteger(member)
      ) {
        continue;
      }
      const list = repliesByTurn.get(turn) ?? [];
      list.push({ step: step.name, pass, member, text: step.result, order });
      repliesByTurn.set(turn, list);
      continue;
    }
    const summaryMatch = /^summary-(\d+)$/.exec(step.name);
    if (summaryMatch) {
      const turn = Number(summaryMatch[1]);
      if (!Number.isSafeInteger(turn)) continue;
      const decoded = decodeSummary(step.result);
      if (Option.isSome(decoded)) {
        summariesByTurn.set(turn, { step: step.name, summary: decoded.value });
      }
    }
  }

  // Track every earlier turn's speakable entries internally only so a later `visibility: "public"`
  // turn can resolve its explicitly shared/quoted items without exposing unshared private turns.
  const sources = new Map<string, RawQuote>();
  const publicTurns: Array<RawPublicTurn> = [];
  const publicSteps = new Map<string, RawPublicStep>();
  const safeLabelsByTurn = collectSafeReferenceLabelsByTurn(detail.steps);
  let fallbackPublicTitle: string | undefined;

  const turns = [...messagesByTurn.entries()].toSorted(([a], [b]) => a - b);
  for (const [turn, message] of turns) {
    const turnMembers = message.members ?? initialParticipants;
    // Both checks matter: unshared `independent` turns and full-roster `group` turns can still have
    // discussionScope === "public", so only `visibility === "public"` turns are public.
    const isPublic =
      message.visibility === "public" && discussionScope(message, turnMembers.length) === "public";
    const safeLabels = safeLabelsByTurn.get(turn);
    const safeQuestion = sanitizeConversationReferenceText(message.question, {
      materials: message.materials,
      safeLabels,
    });
    const selections = [...new Set([...message.quotes, ...(message.shares ?? [])])].filter((id) =>
      sources.has(id),
    );
    const quotes = selections.map((id) => sources.get(id)!);

    sources.set(discussionMessageStep(turn), {
      step: discussionMessageStep(turn),
      author:
        message.reviewTarget?.stageReviewId !== undefined || message.autopilotTurn !== undefined
          ? "system"
          : "user",
      text: safeQuestion,
    });

    const turnReplies = (repliesByTurn.get(turn) ?? [])
      .toSorted((left, right) => left.pass - right.pass || left.order - right.order)
      .map((entry): RawReply => {
        const participant = turnMembers[entry.member] ?? rosterParticipants[entry.member];
        const author = participant?.name ?? `Member ${entry.member}`;
        const model = message.models[entry.member]?.model ?? participant?.model ?? "unknown";
        sources.set(entry.step, { step: entry.step, author, model, text: entry.text });
        return {
          step: entry.step,
          pass: entry.pass,
          author,
          model,
          text: entry.text,
        };
      });

    if (!isPublic) continue;

    for (const quote of quotes) {
      if (!publicSteps.has(quote.step)) {
        publicSteps.set(quote.step, {
          step: quote.step,
          turn,
          kind: "quote",
          author: quote.author,
          ...(quote.model === undefined ? {} : { model: quote.model }),
          text: quote.text,
        });
      }
    }
    for (const reply of turnReplies) {
      publicSteps.set(reply.step, {
        step: reply.step,
        turn,
        kind: "reply",
        author: reply.author,
        model: reply.model,
        pass: reply.pass,
        text: reply.text,
      });
    }
    const rawSummaryEntry = summariesByTurn.get(turn);
    const summary = rawSummaryEntry
      ? buildRawSummary(
          rawSummaryEntry.step,
          rawSummaryEntry.summary,
          turnMembers,
          rosterParticipants,
        )
      : undefined;
    if (summary !== undefined) {
      publicSteps.set(summary.step, {
        step: summary.step,
        turn,
        kind: "summary",
        author: summary.author,
        model: summary.model,
        headline: summary.headline,
        text: summary.text,
      });
    }

    if (fallbackPublicTitle === undefined) {
      fallbackPublicTitle = discussionTitle(message.question, 48, safeLabels) || undefined;
    }

    publicTurns.push({
      turn,
      question: safeQuestion,
      quotes,
      replies: turnReplies,
      ...(summary === undefined ? {} : { summary }),
    });
  }

  return { publicTurns, publicSteps, fallbackPublicTitle };
}

function extractLegacyTurns(
  detail: WorkflowRunDetail,
  rosterParticipants: ReadonlyArray<DiscussionParticipant>,
) {
  const discussion = detail.discussion!;
  const participants = discussion.participants;
  const participantByName = new Map(participants.map((p) => [p.name, p] as const));
  const legacyResult = decodeLegacyResult(detail.run.result);
  const secondAuthors = Option.isSome(legacyResult) ? legacyResult.value.second : undefined;

  const replies: Array<RawReply> = [];
  let summary: RawSummary | undefined;

  for (const step of detail.steps) {
    if (step.status !== "completed") continue;
    const firstMatch = /^first-(\d+)$/.exec(step.name);
    if (firstMatch && typeof step.result === "string" && step.result.trim()) {
      const index = Number(firstMatch[1]);
      const participant = participants[index] ?? rosterParticipants[index];
      replies.push({
        step: step.name,
        pass: 0,
        author: participant?.name ?? `Member ${index}`,
        model: participant?.model ?? "unknown",
        text: step.result,
      });
      continue;
    }
    const secondMatch = /^second-(\d+)$/.exec(step.name);
    if (secondMatch && typeof step.result === "string" && step.result.trim()) {
      const index = Number(secondMatch[1]);
      const recordedAuthor = secondAuthors?.[index]?.author;
      const participant =
        (recordedAuthor ? participantByName.get(recordedAuthor) : undefined) ??
        participants[index] ??
        rosterParticipants[index];
      replies.push({
        step: step.name,
        pass: 1,
        author: recordedAuthor ?? participant?.name ?? `Member ${index}`,
        model: participant?.model ?? "unknown",
        text: step.result,
      });
      continue;
    }
    if (step.name === "summary-0") {
      const decoded = decodeSummary(step.result);
      if (Option.isSome(decoded)) {
        summary = buildRawSummary(step.name, decoded.value, participants, rosterParticipants);
      }
    }
  }

  const publicSteps = new Map<string, RawPublicStep>();
  for (const reply of replies) {
    publicSteps.set(reply.step, {
      step: reply.step,
      turn: 0,
      kind: "reply",
      author: reply.author,
      model: reply.model,
      pass: reply.pass,
      text: reply.text,
    });
  }
  if (summary !== undefined) {
    publicSteps.set(summary.step, {
      step: summary.step,
      turn: 0,
      kind: "summary",
      author: summary.author,
      model: summary.model,
      headline: summary.headline,
      text: summary.text,
    });
  }

  const publicTurns: Array<RawPublicTurn> = [
    {
      turn: 0,
      question: sanitizeConversationReferenceText(discussion.question),
      quotes: [],
      replies,
      ...(summary === undefined ? {} : { summary }),
    },
  ];
  return { publicTurns, publicSteps, fallbackPublicTitle: undefined };
}

function renderTurn(
  raw: RawPublicTurn,
  view: DiscussionReadView,
  maxChars: number,
  options?: {
    readonly maxReplies?: number | undefined;
    readonly maxQuotes?: number | undefined;
    readonly questionMaxChars?: number | undefined;
  },
): DiscussionReadTurn {
  const questionCap =
    options?.questionMaxChars ?? Math.max(maxChars, DISCUSSION_READ_DEFAULT_MAX_CHARS);
  const slicedQuestion = sliceText(raw.question, 0, questionCap);
  const summary =
    raw.summary === undefined
      ? undefined
      : {
          step: raw.summary.step,
          author: raw.summary.author,
          model: raw.summary.model,
          headline: raw.summary.headline,
          ...sliceText(raw.summary.text, 0, maxChars),
        };
  if (view === "summary") {
    return {
      turn: raw.turn,
      question: slicedQuestion.text,
      ...(slicedQuestion.textTruncated ? { questionTruncated: true as const } : {}),
      replyCount: raw.replies.length,
      ...(summary === undefined ? {} : { summary }),
    };
  }
  const visibleQuotes =
    options?.maxQuotes === undefined ? raw.quotes : raw.quotes.slice(0, options.maxQuotes);
  const quotes = visibleQuotes.map((quote) => ({
    step: quote.step,
    author: quote.author,
    ...sliceText(quote.text, 0, maxChars),
  }));
  const visibleReplies =
    options?.maxReplies === undefined ? raw.replies : raw.replies.slice(0, options.maxReplies);
  const replies = visibleReplies.map((reply) => ({
    step: reply.step,
    pass: reply.pass,
    author: reply.author,
    model: reply.model,
    ...sliceText(reply.text, 0, maxChars),
  }));
  return {
    turn: raw.turn,
    question: slicedQuestion.text,
    ...(slicedQuestion.textTruncated ? { questionTruncated: true as const } : {}),
    ...(quotes.length > 0 ? { quotes } : {}),
    replyCount: raw.replies.length,
    replies,
    ...(summary === undefined ? {} : { summary }),
  };
}

function hasTruncatedTurnText(turns: ReadonlyArray<DiscussionReadTurn>): boolean {
  for (const turn of turns) {
    if (turn.questionTruncated) return true;
    if (turn.summary?.textTruncated) return true;
    if (turn.quotes?.some((quote) => quote.textTruncated)) return true;
    if (turn.replies?.some((reply) => reply.textTruncated)) return true;
    if (turn.replies !== undefined && turn.replies.length < turn.replyCount) return true;
  }
  return false;
}

function fitEnvelopeTitle(
  base: Omit<
    DiscussionReadResult,
    "turns" | "step" | "hasMore" | "nextAfterTurn" | "nextTextOffset" | "note"
  >,
) {
  const sample = {
    ...base,
    turns: [],
    hasMore: true,
    nextAfterTurn: 999_999,
    note: TRUNCATED_TEXT_NOTE,
  };
  if (jsonBytes(sample) <= DISCUSSION_READ_RESULT_MAX_BYTES / 2) return base;
  const maxTitleChars = longestFitting(
    0,
    base.title.length,
    (chars) =>
      jsonBytes({
        ...sample,
        title: chars === 0 ? "" : base.title.slice(0, textPageEnd(base.title, 0, chars)),
      }) <=
      DISCUSSION_READ_RESULT_MAX_BYTES / 2,
  );
  const clamped = Math.max(maxTitleChars, 0);
  return {
    ...base,
    title: clamped === 0 ? "" : base.title.slice(0, textPageEnd(base.title, 0, clamped)),
  };
}

function fitStepWithinBudget(
  base: Omit<
    DiscussionReadResult,
    "turns" | "step" | "hasMore" | "nextAfterTurn" | "nextTextOffset" | "note"
  >,
  raw: RawPublicStep,
  offset: number,
  maxChars: number,
): DiscussionReadResult {
  const build = (headline: string | undefined, chars: number): DiscussionReadResult => {
    const sliced = sliceText(raw.text, offset, chars);
    const step: DiscussionReadStep = {
      step: raw.step,
      turn: raw.turn,
      kind: raw.kind,
      author: raw.author,
      ...(raw.model === undefined ? {} : { model: raw.model }),
      ...(raw.pass === undefined ? {} : { pass: raw.pass }),
      ...(headline === undefined ? {} : { headline }),
      ...sliced,
    };
    return {
      ...base,
      turns: [],
      step,
      hasMore: false,
      nextAfterTurn: null,
      ...(sliced.nextTextOffset === undefined ? {} : { nextTextOffset: sliced.nextTextOffset }),
      ...(sliced.textTruncated ? { note: TRUNCATED_TEXT_NOTE } : {}),
    };
  };

  const full = build(raw.headline, maxChars);
  if (jsonBytes(full) <= DISCUSSION_READ_RESULT_MAX_BYTES) return full;

  let headline = raw.headline;
  if (headline !== undefined && jsonBytes(build(headline, 1)) > DISCUSSION_READ_RESULT_MAX_BYTES) {
    const headlineChars = longestFitting(
      0,
      headline.length,
      (chars) =>
        jsonBytes(
          build(chars === 0 ? "" : headline!.slice(0, textPageEnd(headline!, 0, chars)), 1),
        ) <=
        DISCUSSION_READ_RESULT_MAX_BYTES / 2,
    );
    const clamped = Math.max(headlineChars, 0);
    headline = clamped === 0 ? "" : headline.slice(0, textPageEnd(headline, 0, clamped));
  }

  const remaining = Math.max(raw.text.length - textPageStart(raw.text, offset), 1);
  const upper = Math.min(maxChars, remaining);
  const fittingChars = longestFitting(
    1,
    upper,
    (chars) => jsonBytes(build(headline, chars)) <= DISCUSSION_READ_RESULT_MAX_BYTES,
  );
  return build(headline, Math.max(fittingChars, 1));
}

function fitSingleTurnWithinBudget(
  raw: RawPublicTurn,
  view: DiscussionReadView,
  maxChars: number,
  buildResponse: (turns: ReadonlyArray<DiscussionReadTurn>) => DiscussionReadResult,
): DiscussionReadTurn {
  const full = renderTurn(raw, view, maxChars);
  if (jsonBytes(buildResponse([full])) <= DISCUSSION_READ_RESULT_MAX_BYTES) return full;

  const fittingCap = longestFitting(
    1,
    maxChars,
    (cap) =>
      jsonBytes(buildResponse([renderTurn(raw, view, cap, { questionMaxChars: cap })])) <=
      DISCUSSION_READ_RESULT_MAX_BYTES,
  );
  if (fittingCap >= 1) {
    return renderTurn(raw, view, fittingCap, { questionMaxChars: fittingCap });
  }

  if (view === "public") {
    for (let maxReplies = raw.replies.length; maxReplies >= 0; maxReplies--) {
      const candidate = renderTurn(raw, view, 1, {
        questionMaxChars: 1,
        maxReplies,
        maxQuotes: maxReplies === 0 ? 0 : raw.quotes.length,
      });
      if (jsonBytes(buildResponse([candidate])) <= DISCUSSION_READ_RESULT_MAX_BYTES) {
        return candidate;
      }
    }
  }
  return renderTurn(raw, "summary", 1, { questionMaxChars: 1 });
}

export const readPublicDiscussion = Effect.fn("WorkflowToolkit.readPublicDiscussion")(function* (
  detail: WorkflowRunDetail,
  input: DiscussionReadParams,
) {
  if (detail.run.workflow !== DISCUSSION_WORKFLOW || detail.discussion === undefined) {
    return yield* invalid(`Workflow run "${input.runId}" is not a multi-agent discussion.`);
  }

  const roster = resolveDiscussionRoster(detail.discussion.participants, detail.steps);
  const removedSet = new Set(roster.removedMembers);
  const participants = roster.participants.map((participant, index) => ({
    name: participant.name,
    model: participant.model,
    ...(removedSet.has(index) ? { removed: true as const } : {}),
  }));

  const { publicTurns, publicSteps, fallbackPublicTitle } =
    detail.discussion.mode === "chat"
      ? extractChatTurns(detail, roster.participants)
      : extractLegacyTurns(detail, roster.participants);

  const isTurn0Public = detail.discussion.mode !== "chat" || publicTurns[0]?.turn === 0;
  // Turn 0's question seeds `run.title`, so hide it when the opening turn is not public.
  const title = isTurn0Public
    ? detail.run.title
    : (fallbackPublicTitle ?? "Multi-agent discussion");

  const view: DiscussionReadView = input.view ?? "public";
  const autopilot = summarizePublicAutopilot(detail);
  const base = fitEnvelopeTitle({
    runId: detail.run.runId,
    title,
    status: detail.run.status,
    project: detail.discussion.project,
    participants,
    ...(autopilot === undefined ? {} : { autopilot }),
    view,
    totalPublicTurns: publicTurns.length,
  });

  if (input.step !== undefined) {
    const entry = publicSteps.get(input.step);
    if (entry === undefined || (input.turn !== undefined && entry.turn !== input.turn)) {
      return yield* invalid(`Step "${input.step}" was not found in the public discussion.`);
    }
    const maxChars = input.maxCharsPerReply ?? DISCUSSION_READ_MAX_CHARS;
    return fitStepWithinBudget(base, entry, input.textOffset ?? 0, maxChars);
  }

  const buildPage = (
    turns: ReadonlyArray<DiscussionReadTurn>,
    hasMore: boolean,
    nextAfterTurn: number | null,
  ): DiscussionReadResult => ({
    ...base,
    turns,
    hasMore,
    nextAfterTurn,
    ...(hasTruncatedTurnText(turns) ? { note: TRUNCATED_TEXT_NOTE } : {}),
  });

  if (input.turn !== undefined) {
    const target = publicTurns.find((candidate) => candidate.turn === input.turn);
    if (target === undefined) {
      return yield* invalid(`Turn ${input.turn} was not found in the public discussion.`);
    }
    const maxChars = input.maxCharsPerReply ?? DISCUSSION_READ_TURN_DEFAULT_MAX_CHARS;
    const turn = fitSingleTurnWithinBudget(target, view, maxChars, (turns) =>
      buildPage(turns, false, null),
    );
    return buildPage([turn], false, null);
  }

  const afterTurn = input.afterTurn ?? -1;
  const limit = input.limit ?? DISCUSSION_READ_DEFAULT_LIMIT;
  const maxChars = input.maxCharsPerReply ?? DISCUSSION_READ_DEFAULT_MAX_CHARS;
  const matching = publicTurns.filter((candidate) => candidate.turn > afterTurn);
  const pageCandidates = matching.slice(0, limit);

  const kept: Array<DiscussionReadTurn> = [];
  for (const rawTurn of pageCandidates) {
    const rendered = renderTurn(rawTurn, view, maxChars);
    const nextTurns = [...kept, rendered];
    const remainingAfter = nextTurns.length < matching.length;
    const nextCursor = remainingAfter ? rendered.turn : null;
    if (
      jsonBytes(buildPage(nextTurns, remainingAfter, nextCursor)) <=
      DISCUSSION_READ_RESULT_MAX_BYTES
    ) {
      kept.push(rendered);
      continue;
    }
    if (kept.length === 0) {
      const hasMoreAfterFirst = matching.length > 1;
      const firstCursor = hasMoreAfterFirst ? rawTurn.turn : null;
      kept.push(
        fitSingleTurnWithinBudget(rawTurn, view, maxChars, (turns) =>
          buildPage(turns, hasMoreAfterFirst, firstCursor),
        ),
      );
    }
    break;
  }

  const hasMore = kept.length < matching.length;
  const nextAfterTurn = hasMore && kept.length > 0 ? kept.at(-1)!.turn : null;
  return buildPage(kept, hasMore, nextAfterTurn);
});
