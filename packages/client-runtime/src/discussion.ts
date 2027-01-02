import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ComposerContextRecord,
  DiscussionContextRecord,
  OrchestrationMessageContext,
  ResponseContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  VCS_IMPLEMENTATION_STATUS_MAX_BATCH,
  VCS_MERGE_CONFLICT_MAX_PATHS,
  type VcsAbortMergeInput,
  type VcsAbortMergeResult,
  type VcsImplementationCompareTarget,
  type VcsImplementationCompareTargetSource,
  type VcsImplementationMergeConfidence,
  type VcsImplementationMergeState,
  type VcsImplementationStatusItem,
  type VcsImplementationStatusQueryItem,
  type VcsImplementationStatusesInput,
  type VcsImplementationStatusesResult,
  type VcsMergeBranchFailureReason,
  type VcsMergeBranchInput,
  type VcsMergeBranchResult,
  type VcsMergeBranchStrategy,
  type VcsStatusResult,
} from "@t3tools/contracts/git";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderState,
} from "@t3tools/contracts/server";
import {
  DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS,
  DISCUSSION_FOLLOW_UPS,
  DISCUSSION_PASS,
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS,
  DISCUSSION_WORKFLOW,
  DiscussionAiFollowUpConfigChange,
  DiscussionAutopilotImplementerConfig,
  DiscussionAutopilotPauseRule,
  DiscussionAutopilotPhase,
  DiscussionAutopilotRecord,
  DiscussionAutopilotStatus,
  DiscussionAutopilotTurn,
  DiscussionAutopilotTurnKind,
  DiscussionMessage,
  DiscussionPlanVerdict,
  DiscussionPlanVerdictDecision,
  DiscussionRoundSummary,
  DiscussionStageReviewActionKind,
  DiscussionStageReviewRecord,
  MAX_DISCUSSION_FOLLOW_UPS,
  MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
  MIN_DISCUSSION_FOLLOW_UPS,
  discussionAiFollowUpConfigStep,
  discussionAudienceOf,
  discussionAutopilotStep,
  discussionDeliveryStep,
  discussionMessageStep,
  discussionProjectTag,
  discussionReplyStep,
  discussionScope,
  discussionSummaryStep,
  indexDiscussionStageReviews,
  indexDiscussionStageReviewsByTurn,
  isDiscussionArchived,
  isDiscussionAutopilotActive,
  isDiscussionAutopilotTerminal,
  isDiscussionPinned,
  isDiscussionStageReviewActive,
  isDiscussionStageReviewSuperseded,
  isDiscussionValidReplyText,
  nextDiscussionAutopilotSeq,
  resolveActiveDiscussionStageReview,
  resolveDiscussionAiFollowUpConfig,
  resolveDiscussionAutopilot,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionImplementationThreads,
  resolveDiscussionImplementations,
  resolveDiscussionMemberDelivery,
  resolveDiscussionRoster,
  resolveDiscussionStageReviewByTurn,
  resolveDiscussionStageReviewForThread,
  resolveDiscussionStageReviews,
  resolveDiscussionTurnDeliveries,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionAutopilotBindingChangeField,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionAutopilotResumeUnrecoverableReason,
  type DiscussionDeliveryFailureReasonCode,
  type DiscussionDeliveryMemberMode,
  type DiscussionDeliveryMemberRecord,
  type DiscussionHistoryMeta,
  type DiscussionImplementationLink,
  type DiscussionImplementationStartPointResult,
  type DiscussionInput,
  type DiscussionMemberLatestThread,
  type DiscussionReviewTarget,
  type DiscussionStageReport,
  type DiscussionStageReviewAutoStopReason,
  type DiscussionStageReviewFollowUps,
  type DiscussionStageReviewIndex,
  type DiscussionStageReviewMaxAutoRevisions,
  type DiscussionStageReviewReasonCode,
  type DiscussionStageReviewRequest,
  type DiscussionStageReviewResolution,
  type DiscussionStageReviewStatus,
  type DiscussionStageVerdict,
  type DiscussionStageVerdictDecision,
  type DiscussionTurnDelivery,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { renderCodexDirectivesForCopy } from "@t3tools/shared/codexMarkdownDirectives";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  collectComposerContextReferences,
  discussionContextRecord,
  discussionImplementationReferences,
  formatComposerContextReference,
  isAttachmentOnlyBootstrapPrompt,
  missingDiscussionReferenceTokens,
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
  stripLeadingConversationContextReferences,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import type { DiscussionLinkRef } from "@t3tools/shared/discussionLinks";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { parseSideChatCommand } from "@t3tools/shared/composerTrigger";
import {
  decodeMarkdownString,
  markdownLinkDestinationScanner,
  scriptPunctuationAfterAscii,
  UNFINISHED_DRIVE_PATH,
} from "@t3tools/shared/markdownLinks";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { foldSearchQuery, foldWords } from "@t3tools/shared/paletteSearch";
import { foldLatinDiacritics } from "@t3tools/shared/path";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { countThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";

import { scopeProjectRef, scopeThreadRef } from "./environment/scoped.ts";
import {
  threadRuntimeIsActive,
  type EnvironmentProject,
  type ThreadRunSummary,
  type ThreadStructureRuntime,
} from "./state/models.ts";
import { SCRATCH_PROJECT_TITLE } from "./state/scratchProjectTitle.ts";
import { isScratchProject } from "./state/projects.ts";
import { workflowAnswer } from "./workflows.ts";

export const DISCUSSION_FOLLOW_UP_PRESETS = [2, 3, 6] as const;

export function isDiscussionFollowUpPreset(count: number): boolean {
  return (DISCUSSION_FOLLOW_UP_PRESETS as ReadonlyArray<number>).includes(count);
}

export function clampDiscussionFollowUps(
  value: number,
  fallback: number = DISCUSSION_FOLLOW_UPS,
): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.max(MIN_DISCUSSION_FOLLOW_UPS, Math.min(MAX_DISCUSSION_FOLLOW_UPS, Math.round(fallback)))
    : DISCUSSION_FOLLOW_UPS;
  if (!Number.isFinite(value)) return safeFallback;
  return Math.max(
    MIN_DISCUSSION_FOLLOW_UPS,
    Math.min(MAX_DISCUSSION_FOLLOW_UPS, Math.round(value)),
  );
}

const PURE_ASCII_DIGITS = /^\d*$/;

export function sanitizeDiscussionFollowUpsInput(raw: string, previous = ""): string {
  const trimmed = raw.trim();
  if (PURE_ASCII_DIGITS.test(trimmed)) return trimmed;
  const fallback = previous.trim();
  return PURE_ASCII_DIGITS.test(fallback) ? fallback : "";
}

export function parseDiscussionFollowUpsInput(
  raw: string,
  options?: { readonly clamp?: boolean },
): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !PURE_ASCII_DIGITS.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  if (options?.clamp === false) {
    return parsed >= MIN_DISCUSSION_FOLLOW_UPS && parsed <= MAX_DISCUSSION_FOLLOW_UPS
      ? parsed
      : null;
  }
  return clampDiscussionFollowUps(parsed);
}

export function resolveContinueDiscussionFollowUps(input: {
  readonly responseMode: "normal" | "independent" | "free" | "share";
  readonly composerFollowUps: number;
  readonly turnFollowUps?: number | undefined;
}): number {
  return clampDiscussionFollowUps(
    input.responseMode === "free"
      ? input.composerFollowUps
      : (input.turnFollowUps ?? input.composerFollowUps),
  );
}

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

const NUMBERED_MEMBER_NAME_SUFFIX = / \(\d+\)$/;
const FOLLOWING_NUMBERED_MEMBER_SUFFIX = /^ \(\d+\)/;

function hasFollowingNumberedMemberSuffix(name: string, remainder: string): boolean {
  return (
    !NUMBERED_MEMBER_NAME_SUFFIX.test(name) && FOLLOWING_NUMBERED_MEMBER_SUFFIX.test(remainder)
  );
}

// Mentions route the message without rewriting the user's text. A typo must not broadcast it.
export function discussionMentions(
  question: string,
  participants: DiscussionInput["participants"],
) {
  const names = participants
    .map(({ name }, index) => ({ name, index }))
    .sort((a, b) => b.name.length - a.name.length);
  let rest = stripLeadingConversationContextReferences(question).trimStart();
  const recipients = new Set<number>();
  while (rest.startsWith("@")) {
    const match = names.find(
      ({ name }) =>
        rest.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)) &&
        !hasFollowingNumberedMemberSuffix(name, rest.slice(name.length + 1)),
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
  let rest = stripLeadingConversationContextReferences(question).trimStart();
  while (rest.startsWith("@")) {
    const match = names.find(
      (name) =>
        rest.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)) &&
        !hasFollowingNumberedMemberSuffix(name, rest.slice(name.length + 1)),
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
    const escapedName = escapeRegexLiteral(name);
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

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isEscapedAt(text: string, index: number): boolean {
  let slashes = 0;
  while (index - 1 - slashes >= 0 && text[index - 1 - slashes] === "\\") slashes += 1;
  return slashes % 2 === 1;
}

function decodeHtmlEntitiesOnly(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(?:#(?:\d{1,7}|[xX][\da-fA-F]{1,6})|[\da-zA-Z]{1,31});/g, (entity) =>
    decodeMarkdownString(entity),
  );
}

function decodeMarkdownEscapesAndEntities(text: string): string {
  if (!text.includes("\\") && !text.includes("&")) return text;
  return text.replace(
    /\\([!-/:-@[-`{-~])|&(?:#(?:\d{1,7}|[xX][\da-fA-F]{1,6})|[\da-zA-Z]{1,31});/g,
    (match, escaped: string | undefined, offset: number, source: string) => {
      if (escaped !== undefined) {
        const wordStart =
          Math.max(
            source.lastIndexOf(" ", offset),
            source.lastIndexOf("\t", offset),
            source.lastIndexOf("\n", offset),
          ) + 1;
        if (UNFINISHED_DRIVE_PATH.test(source.slice(wordStart, offset))) {
          return match;
        }
        return escaped;
      }
      return decodeMarkdownString(match);
    },
  );
}

function renderDiscussionCodexDirectives(markdown: string): string {
  if (!markdown.includes(":codex-followup")) {
    return renderCodexDirectivesForCopy(markdown);
  }
  let rendered = markdown;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = renderCodexDirectivesForCopy(rendered);
    if (next === rendered) break;
    rendered = next;
  }
  return rendered;
}

function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function expandMarkdownTabs(line: string): string {
  if (!line.includes("\t")) return line;
  let column = 0;
  return line.replace(/\t|[^\t]+/g, (part) => {
    if (part !== "\t") {
      column += part.length;
      return part;
    }
    const width = 4 - (column % 4);
    column += width;
    return " ".repeat(width);
  });
}

interface InlineSlot {
  readonly value: string;
  readonly leftBoundary: string;
  readonly rightBoundary: string;
  readonly rawSource?: string;
  readonly inlineImage?: boolean;
  readonly directImage?: boolean;
}

type ScannedHtmlToken =
  | { readonly kind: "skip"; readonly end: number }
  | {
      readonly kind: "tag";
      readonly end: number;
      readonly closing: boolean;
      readonly tagName: string;
      readonly rawTagName: string;
      readonly attrs: string;
      readonly selfClosing: boolean;
      readonly raw: string;
    };

type HtmlTreeTextNode = { readonly type: "text"; value: string };
type HtmlTreeBreakNode = { readonly type: "break" };
type HtmlTreeElementNode = {
  readonly type: "element";
  readonly tagName: string;
  readonly alt?: string;
  children: HtmlTreeNode[];
};
type HtmlTreeRootNode = { readonly type: "root"; children: HtmlTreeNode[] };
type HtmlTreeNode = HtmlTreeTextNode | HtmlTreeBreakNode | HtmlTreeElementNode;
type HtmlTreeContainer = HtmlTreeRootNode | HtmlTreeElementNode;

const HTML_HEADING_TAG = /^h[1-6]$/;
const HTML_ATTR_SCAN =
  /([^\t\n\f\r "'>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'<>`]+)))?/g;

const INLINE_HTML_PARENTS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
  "em",
  "strong",
  "del",
  "a",
  "code",
  "span",
  "sup",
  "sub",
  "b",
  "i",
  "s",
  "strike",
  "ins",
  "kbd",
  "q",
  "samp",
  "tt",
  "var",
  "summary",
  "dt",
  "dd",
  "u",
  "mark",
  "small",
  "big",
  "abbr",
  "cite",
  "dfn",
  "font",
  "time",
]);

const BLOCK_HTML_CHILDREN = new Set([
  "p",
  "div",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "dl",
  "table",
  "details",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

const VOID_HTML_TAGS = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);

const CLOSES_PARAGRAPH_HTML_TAGS = new Set(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul xmp dd dt".split(
    " ",
  ),
);

const PARAGRAPH_SCOPE_HTML_TAGS = new Set([
  "applet",
  "caption",
  "table",
  "td",
  "th",
  "marquee",
  "object",
  "template",
  "button",
]);

const LIST_ITEM_SCOPE_HTML_TAGS = new Set(
  "applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input li link listing main marquee menu meta nav noembed noframes noscript object ol param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp".split(
    " ",
  ),
);

const RUBY_PARTS_HTML_TAGS = new Set(["rb", "rp", "rt", "rtc"]);
const RUBY_READINGS_HTML_TAGS = new Set(["rb", "rp", "rt"]);
const TABLE_SCOPE_HTML_TAGS = new Set(["table", "tbody", "thead", "tfoot", "tr"]);
const TABLE_SECTIONS_HTML_TAGS = new Set(["thead", "tbody", "tfoot"]);
const TABLE_PARTS_HTML_TAGS = new Set("caption col colgroup tbody td tfoot th thead tr".split(" "));

function isHtmlSpace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAsciiLetter(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlTagNameChar(ch: string | undefined, lenient: boolean): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  if (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === "-"
  ) {
    return true;
  }
  return lenient && (ch === "_" || ch === ":");
}

function scanHtmlTagAt(source: string, start: number, lenient: boolean): ScannedHtmlToken | null {
  if (source[start] !== "<") return null;
  if (source.startsWith("<!--", start)) {
    if (source[start + 4] === ">") return { kind: "skip", end: start + 5 };
    if (source.startsWith("->", start + 4)) return { kind: "skip", end: start + 6 };
    const close = source.indexOf("-->", start + 4);
    return close >= 0 ? { kind: "skip", end: close + 3 } : null;
  }
  if (source.startsWith("<?", start)) {
    const close = source.indexOf("?>", start + 2);
    return close >= 0 ? { kind: "skip", end: close + 2 } : null;
  }
  if (source.startsWith("<![CDATA[", start)) {
    const close = source.indexOf("]]>", start + 9);
    return close >= 0 ? { kind: "skip", end: close + 3 } : null;
  }
  if (source[start + 1] === "!") {
    if (!lenient && !isAsciiLetter(source[start + 2])) return null;
    const close = source.indexOf(">", start + 2);
    return close >= 0 ? { kind: "skip", end: close + 1 } : null;
  }
  if (source[start + 1] === "/") {
    let pos = start + 2;
    if (!isAsciiLetter(source[pos])) return null;
    pos += 1;
    while (pos < source.length && isHtmlTagNameChar(source[pos], lenient)) pos += 1;
    const rawTagName = source.slice(start + 2, pos);
    while (pos < source.length && isHtmlSpace(source[pos])) pos += 1;
    if (source[pos] !== ">") return null;
    return {
      kind: "tag",
      end: pos + 1,
      closing: true,
      tagName: rawTagName.toLowerCase(),
      rawTagName,
      attrs: "",
      selfClosing: false,
      raw: source.slice(start, pos + 1),
    };
  }
  if (!isAsciiLetter(source[start + 1])) return null;
  let pos = start + 2;
  while (pos < source.length && isHtmlTagNameChar(source[pos], lenient)) pos += 1;
  const rawTagName = source.slice(start + 1, pos);
  const attrsStart = pos;
  let afterQuote = false;
  for (;;) {
    let sawSep = false;
    while (pos < source.length) {
      if (isHtmlSpace(source[pos])) {
        sawSep = true;
        pos += 1;
        continue;
      }
      if (lenient && (sawSep || afterQuote) && source[pos] === "/" && source[pos + 1] !== ">") {
        sawSep = true;
        pos += 1;
        continue;
      }
      break;
    }
    if (pos >= source.length) return null;
    if (source[pos] === ">") {
      return {
        kind: "tag",
        end: pos + 1,
        closing: false,
        tagName: rawTagName.toLowerCase(),
        rawTagName,
        attrs: source.slice(attrsStart, pos),
        selfClosing: false,
        raw: source.slice(start, pos + 1),
      };
    }
    if (source[pos] === "/" && source[pos + 1] === ">") {
      return {
        kind: "tag",
        end: pos + 2,
        closing: false,
        tagName: rawTagName.toLowerCase(),
        rawTagName,
        attrs: source.slice(attrsStart, pos),
        selfClosing: true,
        raw: source.slice(start, pos + 2),
      };
    }
    if (!sawSep && !(lenient && afterQuote)) return null;
    const nameStart = pos;
    if (lenient) {
      while (pos < source.length && !/[\t\n\f\r "'>/=]/.test(source[pos]!)) pos += 1;
    } else {
      if (!/[A-Za-z_:]/.test(source[pos]!)) return null;
      pos += 1;
      while (pos < source.length && /[A-Za-z0-9_.:-]/.test(source[pos]!)) pos += 1;
    }
    if (pos === nameStart) return null;
    afterQuote = false;
    const afterName = pos;
    while (pos < source.length && isHtmlSpace(source[pos])) pos += 1;
    if (source[pos] === "=") {
      pos += 1;
      while (pos < source.length && isHtmlSpace(source[pos])) pos += 1;
      const quote = source[pos];
      if (quote === '"' || quote === "'") {
        const closeQuote = source.indexOf(quote, pos + 1);
        if (closeQuote < 0) return null;
        pos = closeQuote + 1;
        afterQuote = true;
      } else {
        const valStart = pos;
        while (
          pos < source.length &&
          !(lenient ? /[\t\n\f\r "'<>`]/ : /[\s"'=<>`]/).test(source[pos]!)
        ) {
          pos += 1;
        }
        if (pos === valStart) return null;
      }
    } else {
      pos = afterName;
    }
  }
}

function extractHtmlAttribute(attrs: string, name: string): string | null {
  HTML_ATTR_SCAN.lastIndex = 0;
  for (let match = HTML_ATTR_SCAN.exec(attrs); match !== null; match = HTML_ATTR_SCAN.exec(attrs)) {
    if (match[1]?.toLowerCase() === name) {
      const raw = match[2] ?? match[3] ?? match[4];
      return raw === undefined ? "" : decodeHtmlEntitiesOnly(raw);
    }
  }
  return null;
}

function findOpenParagraphIndex(stack: readonly HtmlTreeContainer[]): number {
  for (let index = stack.length - 1; index > 0; index -= 1) {
    const node = stack[index]!;
    if (node.type !== "element") continue;
    if (node.tagName === "p") return index;
    if (PARAGRAPH_SCOPE_HTML_TAGS.has(node.tagName)) return -1;
  }
  return -1;
}

type HtmlStreamItem =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "image"; readonly alt: string }
  | { readonly kind: "break" }
  | { readonly kind: "token"; readonly token: ScannedHtmlToken };

function extractHtmlTreeText(
  items: readonly HtmlStreamItem[],
  options: { readonly rootTag: "root" | "p"; readonly convertThreadLinks: boolean },
): string {
  const root: HtmlTreeRootNode = { type: "root", children: [] };
  const stack: HtmlTreeContainer[] = [root];
  if (options.rootTag === "p") {
    const pNode: HtmlTreeElementNode = { type: "element", tagName: "p", children: [] };
    root.children.push(pNode);
    stack.push(pNode);
  }
  let svgDepth = 0;
  const anchors: Array<{
    element: HtmlTreeElementNode;
    parent: HtmlTreeContainer;
    tag: string;
    nested: boolean;
  } | null> = [];
  const links: number[] = [];
  const popAnchor = () => {
    const anchor = anchors.pop();
    if (links[links.length - 1] === anchors.length) links.pop();
    return anchor;
  };
  const unclosed = new Map<
    HtmlTreeElementNode,
    { readonly tag: string; readonly parent: HtmlTreeContainer }
  >();
  let link: HtmlTreeElementNode | undefined;

  const pushText = (value: string) => {
    if (!value) return;
    const parent = stack[stack.length - 1]!;
    const previous = parent.children[parent.children.length - 1];
    if (previous?.type === "text") previous.value += value;
    else parent.children.push({ type: "text", value });
  };

  for (const item of items) {
    if (item.kind === "text") {
      pushText(item.value);
      continue;
    }
    if (item.kind === "image") {
      stack[stack.length - 1]!.children.push({
        type: "element",
        tagName: "img",
        alt: item.alt,
        children: [],
      });
      continue;
    }
    if (item.kind === "break") {
      stack[stack.length - 1]!.children.push({ type: "break" });
      continue;
    }
    const { token } = item;
    if (token.kind === "skip") continue;
    const { tagName } = token;
    const endBreak = token.closing && tagName === "br" && svgDepth === 0;
    if (token.closing && !endBreak) {
      const anchor = tagName === "a" ? popAnchor() : undefined;
      if (tagName === "p" && findOpenParagraphIndex(stack) < 0) {
        stack[stack.length - 1]!.children.push({ type: "element", tagName: "p", children: [] });
        continue;
      }
      const heading = HTML_HEADING_TAG.test(tagName);
      let at = -1;
      for (let index = stack.length - 1; index > 0; index -= 1) {
        const node = stack[index]!;
        if (
          node.type === "element" &&
          (node.tagName === tagName || (heading && HTML_HEADING_TAG.test(node.tagName)))
        ) {
          at = index;
          break;
        }
      }
      if (at > 0) {
        for (let index = at; index < stack.length; index += 1) {
          const node = stack[index]!;
          if (node.type === "element" && node.tagName === "svg") svgDepth -= 1;
        }
        stack.length = at;
      }
      if (anchor?.nested) {
        popAnchor();
        let outer = -1;
        for (let index = stack.length - 1; index > 0; index -= 1) {
          const node = stack[index]!;
          if (node.type === "element" && node.tagName === "a") {
            outer = index;
            break;
          }
        }
        if (outer > 0) {
          stack.length = outer;
          const idx = anchor.parent.children.indexOf(anchor.element);
          if (idx >= 0) anchor.parent.children.splice(idx, 1);
          stack[stack.length - 1]!.children.push(anchor.element);
        }
      }
      continue;
    }

    const inSvg = svgDepth > 0 || tagName === "svg";
    if (
      !inSvg &&
      TABLE_PARTS_HTML_TAGS.has(tagName) &&
      !stack.some((node) => node.type === "element" && node.tagName === "table")
    ) {
      continue;
    }
    if (!inSvg && (tagName === "li" || tagName === "dd" || tagName === "dt")) {
      for (let index = stack.length - 1; index > 0; index -= 1) {
        const openTag = (stack[index] as HtmlTreeElementNode).tagName;
        if (tagName === "li" ? openTag === "li" : openTag === "dd" || openTag === "dt") {
          stack.length = index;
          break;
        }
        if (LIST_ITEM_SCOPE_HTML_TAGS.has(openTag)) break;
      }
    }
    if (!inSvg && (tagName === "td" || tagName === "th" || tagName === "tr")) {
      for (let index = stack.length - 1; index > 0; index -= 1) {
        const openTag = (stack[index] as HtmlTreeElementNode).tagName;
        if (tagName === "tr" ? openTag === "tr" : openTag === "td" || openTag === "th") {
          stack.length = index;
          break;
        }
        if (TABLE_SCOPE_HTML_TAGS.has(openTag)) break;
      }
    }
    if (!inSvg && TABLE_SECTIONS_HTML_TAGS.has(tagName)) {
      for (let index = stack.length - 1; index > 0; index -= 1) {
        const openTag = (stack[index] as HtmlTreeElementNode).tagName;
        if (TABLE_SECTIONS_HTML_TAGS.has(openTag)) stack.length = index;
        if (TABLE_SECTIONS_HTML_TAGS.has(openTag) || openTag === "table") break;
      }
    }
    if (
      !inSvg &&
      RUBY_PARTS_HTML_TAGS.has(tagName) &&
      stack.some((node) => node.type === "element" && node.tagName === "ruby")
    ) {
      const parts =
        tagName === "rb" || tagName === "rtc" ? RUBY_PARTS_HTML_TAGS : RUBY_READINGS_HTML_TAGS;
      while (stack.length > 1) {
        const top = stack[stack.length - 1]!;
        if (top.type === "element" && parts.has(top.tagName)) stack.pop();
        else break;
      }
    }
    if (!inSvg && CLOSES_PARAGRAPH_HTML_TAGS.has(tagName)) {
      const paragraph = findOpenParagraphIndex(stack);
      if (paragraph > 0) stack.length = paragraph;
    }
    const current = stack[stack.length - 1]!;
    if (!inSvg && HTML_HEADING_TAG.test(tagName) && current.type === "element") {
      if (HTML_HEADING_TAG.test(current.tagName)) stack.length -= 1;
    }
    const attributed = !endBreak && token.attrs.trim().length > 0;
    const outer = !inSvg && attributed && tagName === "a" ? (links.pop() ?? -1) : -1;
    if (outer >= 0) {
      for (const anchor of anchors.splice(outer)) {
        if (anchor) unclosed.set(anchor.element, anchor);
      }
      const at = link ? stack.indexOf(link) : -1;
      if (at > 0) stack.length = at;
    }

    const element: HtmlTreeElementNode = {
      type: "element",
      tagName: inSvg && tagName !== "svg" ? token.rawTagName : tagName,
      ...(tagName === "img" ? { alt: extractHtmlAttribute(token.attrs, "alt") ?? "" } : {}),
      children: [],
    };
    const parent = stack[stack.length - 1]!;
    parent.children.push(element);
    if (tagName === "a") {
      if (attributed && !inSvg) link = element;
      if (attributed) links.push(anchors.length);
      anchors.push(
        attributed
          ? null
          : { element, parent, tag: token.raw, nested: anchors[anchors.length - 1] === null },
      );
    }
    if (!VOID_HTML_TAGS.has(tagName) && (!token.selfClosing || !inSvg)) {
      stack.push(element);
      if (tagName === "svg") svgDepth += 1;
    }
  }

  for (const anchor of anchors) {
    if (anchor) unclosed.set(anchor.element, anchor);
  }
  for (const [element, { tag, parent }] of unclosed) {
    if (parent.type === "element" && unclosed.has(parent)) continue;
    const flat: HtmlTreeNode[] = [{ type: "text", value: tag }];
    const pending: HtmlTreeNode[] = [];
    for (let index = element.children.length - 1; index >= 0; index -= 1) {
      pending.push(element.children[index]!);
    }
    element.children = [];
    for (let node = pending.pop(); node; node = pending.pop()) {
      const nested = node.type === "element" ? unclosed.get(node) : undefined;
      if (node.type !== "element" || !nested) {
        flat.push(node);
        continue;
      }
      flat.push({ type: "text", value: nested.tag });
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        pending.push(node.children[index]!);
      }
      node.children = [];
    }
    const at = parent.children.indexOf(element);
    if (at >= 0) {
      parent.children = parent.children.slice(0, at).concat(flat, parent.children.slice(at + 1));
    }
  }

  const isInlineImage = (node: HtmlTreeNode | undefined): boolean => {
    if (node?.type !== "element") return false;
    if (node.tagName === "img") return true;
    if (node.tagName !== "a") return false;
    const children = node.children.filter(
      (child) => child.type !== "text" || child.value.trim() !== "",
    );
    const child = children[0];
    return children.length === 1 && child?.type === "element" && child.tagName === "img";
  };

  const inlineChildrenText = (children: ReadonlyArray<HtmlTreeNode>): string => {
    let text = "";
    let afterLabeledImage = false;
    for (const child of children) {
      if (child.type === "break") {
        afterLabeledImage = false;
        continue;
      }
      const value = walk(child);
      if (child.type === "element" && BLOCK_HTML_CHILDREN.has(child.tagName)) {
        text += ` ${value} `;
        afterLabeledImage = false;
        continue;
      }
      const image = isInlineImage(child);
      if (image && value === "") continue;
      text += image && afterLabeledImage ? ` ${value}` : value;
      afterLabeledImage = image;
    }
    return text;
  };

  const walk = (node: HtmlTreeRootNode | HtmlTreeNode): string => {
    if (node.type === "break") return "";
    if (node.type === "text") return node.value;
    if (node.type === "element" && node.tagName === "br") return " ";
    if (node.type === "element" && node.tagName === "img") return node.alt ?? "";
    const text =
      node.type === "element" && INLINE_HTML_PARENTS.has(node.tagName)
        ? inlineChildrenText(node.children)
        : node.children
            .filter((child) => child.type !== "break")
            .map(walk)
            .join(" ");
    return options.convertThreadLinks &&
      node.type === "element" &&
      node.tagName === "a" &&
      parseThreadLinkHref(text) !== null
      ? "a thread"
      : text;
  };

  return walk(root);
}

function scanReferenceLinkLabelEnd(
  text: string,
  openBracket: number,
  endLimit = text.length,
): number | null {
  if (openBracket >= endLimit || text[openBracket] !== "[") return null;
  let cursor = openBracket + 1;
  const maxEnd = Math.min(endLimit, cursor + 1000);
  while (cursor < maxEnd) {
    const ch = text[cursor]!;
    if (ch === "\n" || ch === "\r") {
      MENTION_MARKDOWN_BLANK_LINE_AT.lastIndex = cursor;
      const blankMatch = MENTION_MARKDOWN_BLANK_LINE_AT.exec(text);
      if (blankMatch && blankMatch.index + blankMatch[0].length <= endLimit) {
        return null;
      }
      cursor += 1;
      continue;
    }
    if (
      ch === "\\" &&
      cursor + 1 < endLimit &&
      MENTION_MARKDOWN_ASCII_PUNCT.test(text[cursor + 1]!)
    ) {
      cursor += 2;
      continue;
    }
    if (ch === "[") return null;
    if (ch === "]") return cursor;
    cursor += 1;
  }
  return null;
}

function stripMarkdownLinks(
  text: string,
  referenceLabels: ReadonlySet<string>,
  renderLinkLabel: (label: string, image: boolean) => string,
  restoreRawSource: (value: string) => string,
): string {
  if (!text.includes("[")) return text;
  const scan = text.includes("](") ? markdownLinkDestinationScanner(text) : null;
  const openers: Array<{
    index: number;
    labelStart: number;
    image: boolean;
    linkGeneration: number;
  }> = [];
  const matched: Array<{
    start: number;
    labelStart: number;
    labelEnd: number;
    end: number;
    image: boolean;
  }> = [];
  let linkGeneration = 0;

  for (let index = 0; index < text.length;) {
    const ch = text[index]!;
    if (ch === "\\" && index + 1 < text.length) {
      index += 2;
      continue;
    }
    if (ch === "<") {
      URI_AUTOLINK_AT.lastIndex = index;
      const uriMatch = URI_AUTOLINK_AT.exec(text);
      if (uriMatch) {
        index += uriMatch[0].length;
        continue;
      }
      EMAIL_AUTOLINK_AT.lastIndex = index;
      const emailMatch = EMAIL_AUTOLINK_AT.exec(text);
      if (emailMatch) {
        index += emailMatch[0].length;
        continue;
      }
      const htmlToken = scanHtmlTagAt(text, index, false);
      if (htmlToken) {
        index = htmlToken.end;
        continue;
      }
      index += 1;
      continue;
    }
    if (ch === "!" && text[index + 1] === "[") {
      openers.push({ index, labelStart: index + 2, image: true, linkGeneration });
      index += 2;
      continue;
    }
    if (ch === "[") {
      openers.push({ index, labelStart: index + 1, image: false, linkGeneration });
      index += 1;
      continue;
    }
    if (ch !== "]") {
      index += 1;
      continue;
    }

    const opener = openers.pop();
    if (opener === undefined) {
      index += 1;
      continue;
    }
    if (!opener.image && opener.linkGeneration !== linkGeneration) {
      index += 1;
      continue;
    }

    let linkEnd: number | null = null;
    if (scan !== null && text[index + 1] === "(") {
      const dest = scan(index + 1);
      if (dest !== null) linkEnd = dest.end;
    }
    if (linkEnd === null && referenceLabels.size > 0) {
      const rawLabel = text.slice(opener.labelStart, index);
      if (text[index + 1] === "[") {
        const refClose = scanReferenceLinkLabelEnd(text, index + 1);
        if (refClose !== null) {
          const refRaw = text.slice(index + 2, refClose);
          const lookupRaw = refRaw.length === 0 ? restoreRawSource(rawLabel) : refRaw;
          if (referenceLabels.has(normalizeReferenceLabel(lookupRaw))) {
            linkEnd = refClose + 1;
          }
        }
      } else if (referenceLabels.has(normalizeReferenceLabel(restoreRawSource(rawLabel)))) {
        linkEnd = index + 1;
      }
    }

    if (linkEnd === null) {
      index += 1;
      continue;
    }
    if (!opener.image) linkGeneration += 1;
    while (matched.length > 0 && matched[matched.length - 1]!.start >= opener.index) {
      matched.pop();
    }
    matched.push({
      start: opener.index,
      labelStart: opener.labelStart,
      labelEnd: index,
      end: linkEnd,
      image: opener.image,
    });
    index = linkEnd;
  }

  if (matched.length === 0) return text;

  let out = "";
  let cursor = 0;
  for (const link of matched) {
    out += text.slice(cursor, link.start);
    out += renderLinkLabel(text.slice(link.labelStart, link.labelEnd), link.image);
    cursor = link.end;
  }
  return out + text.slice(cursor);
}

function replaceInlineCodeSpans(
  text: string,
  store: (code: string, rawSource: string) => string,
): string {
  if (!text.includes("`")) return text;
  let out = "";
  let cursor = 0;
  let index = text.indexOf("`");
  while (index >= 0) {
    let slashes = 0;
    while (index - 1 - slashes >= cursor && text[index - 1 - slashes] === "\\") slashes += 1;
    if (slashes % 2 === 1) {
      out += text.slice(cursor, index + 1);
      cursor = index + 1;
      index = text.indexOf("`", cursor);
      continue;
    }
    let openEnd = index + 1;
    while (text[openEnd] === "`") openEnd += 1;
    const tickCount = openEnd - index;
    let search = openEnd;
    let closeStart = -1;
    while (search < text.length) {
      const nextTick = text.indexOf("`", search);
      if (nextTick < 0) break;
      let runEnd = nextTick + 1;
      while (text[runEnd] === "`") runEnd += 1;
      if (runEnd - nextTick === tickCount) {
        closeStart = nextTick;
        break;
      }
      search = runEnd;
    }
    if (closeStart < 0) {
      out += text.slice(cursor, openEnd);
      cursor = openEnd;
      index = text.indexOf("`", cursor);
      continue;
    }
    out += text.slice(cursor, index);
    let inner = text.slice(openEnd, closeStart).replace(/\r\n?|\n/g, " ");
    if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && /\S/.test(inner)) {
      inner = inner.slice(1, -1);
    }
    out += store(inner, text.slice(index, closeStart + tickCount));
    cursor = closeStart + tickCount;
    index = text.indexOf("`", cursor);
  }
  return out + text.slice(cursor);
}

const GITHUB_ALERT_LINE = /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
const THEMATIC_BREAK_LINE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT_UNDERLINE_LINE = /^(?:=+|-+)[ \t]*$/;
const FENCE_OPENER_LINE = /^(`{3,}|~{3,})([^\n]*)$/;
const FENCE_CLOSER_LINE = /^(`{3,}|~{3,})[ \t]*$/;
const ATX_HEADING_PREFIX = /^#{1,6}(?:[ \t]+|$)/;
const LIST_ITEM_PREFIX = /^([-*+]|(\d{1,9})[.)])([ \t]+|$)/;
const TASK_LIST_PREFIX = /^\[([ xX])\]([ \t]+)/;
const FOOTNOTE_DEFINITION_LINE = /^\[\^((?:\\[\\[\]]|[^\s\\[\]]){1,999})\]:(?:[ \t]|$)/;
const TABLE_DELIMITER_CELLS = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)*[ \t]*:?-+:?[ \t]*\|?[ \t]*$/;
const HTML_TYPE1_BLOCK_OPEN = /^<(pre|script|style|textarea)(?:[\t >]|$)/i;
const HTML_TYPE1_BLOCK_CLOSE = /<\/(?:pre|script|style|textarea)>/i;
const HTML_TYPE6_BLOCK_OPEN =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\t >]|\/>|$)/i;
const PARAGRAPH_INTERRUPTION_LINE =
  /^(?:>|`{3,}[^`]*$|~{3,}|#{1,6}(?:[ \t]|$)|(?:[-*+]|1[.)])(?:[ \t]|$)|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$|\[\^(?:\\[\\[\]]|[^\s\\[\]]){1,999}\]:(?:[ \t]|$)|<(?:pre|script|style|textarea)(?:[\t >]|$)|<!--|<\?|<![A-Za-z]|<!\[CDATA\[|<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\t >]|\/>|$))/i;
const URI_AUTOLINK_AT = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\x00-\x20<>]*)>/y;
const EMAIL_AUTOLINK_AT =
  /<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/y;
const GFM_TAGFILTER_NAME =
  /^(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)$/i;
const UNICODE_PUNCT_OR_SYMBOL = /^[\p{P}\p{S}]$/u;
const CJK_EMPHASIS_CHAR =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]$/u;
const BARE_URL_CANDIDATE = /(?:(?:https?|ftp):\/\/|www\.)[^\s<\uE000\uE001]+/gi;
const BARE_EMAIL_CANDIDATE = /[A-Za-z0-9.+_-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;
const BARE_TRAILING_PUNCT = /[?!.,:*'";]$/;
const BARE_TRAILING_ENTITY = /&[A-Za-z0-9]+;$/;

function firstCodePointChar(text: string): string {
  if (text.length === 0) return " ";
  const code = text.charCodeAt(0);
  if (code >= 0xd800 && code <= 0xdbff && text.length > 1) {
    const low = text.charCodeAt(1);
    if (low >= 0xdc00 && low <= 0xdfff) return text.slice(0, 2);
  }
  return text[0]!;
}

function lastCodePointChar(text: string): string {
  if (text.length === 0) return " ";
  const code = text.charCodeAt(text.length - 1);
  if (code >= 0xdc00 && code <= 0xdfff && text.length > 1) {
    const high = text.charCodeAt(text.length - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(text.length - 2);
  }
  return text[text.length - 1]!;
}

function prevCodePointChar(text: string, index: number): string {
  if (index <= 0) return " ";
  const code = text.charCodeAt(index - 1);
  if (code >= 0xdc00 && code <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return text.slice(index - 2, index);
    }
  }
  return text[index - 1]!;
}

function nextCodePointChar(text: string, index: number): string {
  if (index >= text.length) return " ";
  const code = text.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1);
    if (low >= 0xdc00 && low <= 0xdfff) {
      return text.slice(index, index + 2);
    }
  }
  return text[index]!;
}

interface SentinelBoundaryResolver {
  readonly prevChar: (text: string, index: number) => string;
  readonly nextChar: (text: string, index: number) => string;
}

function createSentinelBoundaryResolver(
  sentinelOpen: string,
  sentinelClose: string,
  slots: readonly InlineSlot[],
): SentinelBoundaryResolver {
  const resolveTagBoundary = (tag: string, side: "left" | "right"): string | null => {
    if (tag.startsWith("h")) return side === "left" ? "<" : ">";
    const slot = slots[Number(tag)];
    if (!slot) return null;
    return side === "left" ? slot.leftBoundary : slot.rightBoundary;
  };

  return {
    prevChar: (text, index) => {
      if (
        index >= sentinelClose.length &&
        text.slice(index - sentinelClose.length, index) === sentinelClose
      ) {
        const openIndex = text.lastIndexOf(sentinelOpen, index - sentinelClose.length - 1);
        if (openIndex >= 0) {
          const tag = text.slice(openIndex + sentinelOpen.length, index - sentinelClose.length);
          const resolved = resolveTagBoundary(tag, "right");
          if (resolved !== null) return resolved;
        }
      }
      return prevCodePointChar(text, index);
    },
    nextChar: (text, index) => {
      if (text.startsWith(sentinelOpen, index)) {
        const closeIndex = text.indexOf(sentinelClose, index + sentinelOpen.length);
        if (closeIndex >= 0) {
          const tag = text.slice(index + sentinelOpen.length, closeIndex);
          const resolved = resolveTagBoundary(tag, "left");
          if (resolved !== null) return resolved;
        }
      }
      return nextCodePointChar(text, index);
    },
  };
}

function isValidGfmAutolinkDomain(domain: string, requireDot: boolean): boolean {
  if (!domain || domain.startsWith(".") || domain.endsWith(".")) return false;
  const labels = domain.split(".");
  if (requireDot && labels.length < 2) return false;
  if (labels.some((label) => label.length === 0 || !/^[A-Za-z0-9_-]+$/.test(label))) return false;
  for (let index = Math.max(0, labels.length - 2); index < labels.length; index += 1) {
    if (labels[index]!.includes("_")) return false;
  }
  return true;
}

function trimGfmBareUrl(
  raw: string,
  trimTrailingUnderscore: boolean,
  trimTrailingDoubleTilde: boolean,
): string {
  const cut = scriptPunctuationAfterAscii(raw);
  let url = cut > 0 ? raw.slice(0, cut) : raw;
  for (;;) {
    const entityMatch = BARE_TRAILING_ENTITY.exec(url);
    if (entityMatch) {
      url = url.slice(0, -entityMatch[0].length);
      continue;
    }
    if (BARE_TRAILING_PUNCT.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith(")")) {
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < url.length; i += 1) {
        if (url[i] === "(") opens += 1;
        else if (url[i] === ")") closes += 1;
      }
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (trimTrailingUnderscore && url.endsWith("_")) {
      url = url.slice(0, -1);
      continue;
    }
    if (trimTrailingDoubleTilde && url.endsWith("~~")) {
      url = url.slice(0, -2);
      continue;
    }
    break;
  }
  return url;
}

function scanAutolinkPrefixState(
  text: string,
  start: number,
  end: number,
  state: { bracketDepth: number; openUnderscores: number[]; openTildes: number },
  boundary: SentinelBoundaryResolver,
): void {
  for (let index = start; index < end;) {
    const ch = text[index]!;
    if (ch === "\\" && index + 1 < end) {
      index += 2;
      continue;
    }
    if (ch === "[") {
      state.bracketDepth += 1;
      index += 1;
      continue;
    }
    if (ch === "]") {
      if (state.bracketDepth > 0) state.bracketDepth -= 1;
      index += 1;
      continue;
    }
    if (ch === "_" || ch === "~") {
      let runEnd = index + 1;
      while (runEnd < end && text[runEnd] === ch) runEnd += 1;
      const runLength = runEnd - index;
      const before = boundary.prevChar(text, index);
      const after = boundary.nextChar(text, runEnd);
      const beforeIsWhitespace = /\s/.test(before);
      const afterIsWhitespace = /\s/.test(after);
      const beforeIsCjk = CJK_EMPHASIS_CHAR.test(before);
      const afterIsCjk = CJK_EMPHASIS_CHAR.test(after);
      const beforeIsPunct = UNICODE_PUNCT_OR_SYMBOL.test(before) && !(ch !== "_" && beforeIsCjk);
      const afterIsPunct = UNICODE_PUNCT_OR_SYMBOL.test(after) && !(ch !== "_" && afterIsCjk);
      const leftFlanking =
        !afterIsWhitespace &&
        (!afterIsPunct || beforeIsWhitespace || beforeIsPunct || (ch !== "_" && beforeIsCjk));
      const rightFlanking =
        !beforeIsWhitespace &&
        (!beforeIsPunct || afterIsWhitespace || afterIsPunct || (ch !== "_" && afterIsCjk));
      if (ch === "_") {
        const canOpen = leftFlanking && (!rightFlanking || beforeIsPunct);
        const canClose = rightFlanking && (!leftFlanking || afterIsPunct);
        let remaining = runLength;
        if (canClose && state.openUnderscores.length > 0) {
          while (remaining > 0 && state.openUnderscores.length > 0) {
            const top = state.openUnderscores[state.openUnderscores.length - 1]!;
            const use = top >= 2 && remaining >= 2 ? 2 : 1;
            remaining -= use;
            if (top > use) state.openUnderscores[state.openUnderscores.length - 1] = top - use;
            else state.openUnderscores.pop();
          }
        }
        if (canOpen && remaining > 0) {
          state.openUnderscores.push(remaining);
        }
      } else if (runLength === 2) {
        if (rightFlanking && state.openTildes > 0) {
          state.openTildes -= 1;
        } else if (leftFlanking) {
          state.openTildes += 1;
        }
      }
      index = runEnd;
      continue;
    }
    index += 1;
  }
}

function replaceBareAutolinks(
  text: string,
  store: (value: string, leftBoundary: string, rightBoundary: string) => string,
  boundary: SentinelBoundaryResolver,
  convertThreadLinks = true,
): string {
  let out = text;
  if (out.includes("://") || /www\./i.test(out)) {
    const state = { bracketDepth: 0, openUnderscores: [] as number[], openTildes: 0 };
    let result = "";
    let cursor = 0;
    BARE_URL_CANDIDATE.lastIndex = 0;
    for (
      let match = BARE_URL_CANDIDATE.exec(out);
      match !== null;
      match = BARE_URL_CANDIDATE.exec(out)
    ) {
      const offset = match.index;
      const rawMatch = match[0];
      scanAutolinkPrefixState(out, cursor, offset, state, boundary);
      if (state.bracketDepth > 0) {
        result += out.slice(cursor, offset + rawMatch.length);
        scanAutolinkPrefixState(out, offset, offset + rawMatch.length, state, boundary);
        cursor = offset + rawMatch.length;
        continue;
      }
      const lower = rawMatch.toLowerCase();
      const isWww = lower.startsWith("www.");
      let validPrefix = true;
      if (offset > 0) {
        const before = boundary.prevChar(out, offset);
        if (isWww) {
          if (!/[\s(*_~]/.test(before)) validPrefix = false;
        } else if (/[A-Za-z]/.test(before)) {
          validPrefix = false;
        }
      }
      if (!validPrefix) {
        result += out.slice(cursor, offset + rawMatch.length);
        scanAutolinkPrefixState(out, offset, offset + rawMatch.length, state, boundary);
        cursor = offset + rawMatch.length;
        continue;
      }
      const trimmed = trimGfmBareUrl(
        rawMatch,
        state.openUnderscores.length > 0,
        state.openTildes > 0,
      );
      const afterScheme = isWww ? trimmed : trimmed.slice(trimmed.indexOf("://") + 3);
      const hostEnd = afterScheme.search(/[/?#:]/);
      const host = hostEnd < 0 ? afterScheme : afterScheme.slice(0, hostEnd);
      if (!isValidGfmAutolinkDomain(host, isWww)) {
        result += out.slice(cursor, offset + rawMatch.length);
        scanAutolinkPrefixState(out, offset, offset + rawMatch.length, state, boundary);
        cursor = offset + rawMatch.length;
        continue;
      }
      const tailStart = offset + trimmed.length;
      const tailEnd = offset + rawMatch.length;
      const rendered =
        convertThreadLinks && parseThreadLinkHref(trimmed) !== null ? "a thread" : trimmed;
      result += out.slice(cursor, offset);
      result += store(rendered, firstCodePointChar(trimmed), lastCodePointChar(trimmed));
      result += out.slice(tailStart, tailEnd);
      scanAutolinkPrefixState(out, tailStart, tailEnd, state, boundary);
      cursor = tailEnd;
    }
    if (cursor > 0) {
      out = result + out.slice(cursor);
    }
  }
  if (out.includes("@")) {
    const state = { bracketDepth: 0, openUnderscores: [] as number[], openTildes: 0 };
    let result = "";
    let cursor = 0;
    BARE_EMAIL_CANDIDATE.lastIndex = 0;
    for (
      let match = BARE_EMAIL_CANDIDATE.exec(out);
      match !== null;
      match = BARE_EMAIL_CANDIDATE.exec(out)
    ) {
      const offset = match.index;
      const rawMatch = match[0];
      scanAutolinkPrefixState(out, cursor, offset, state, boundary);
      if (state.bracketDepth > 0) {
        result += out.slice(cursor, offset + rawMatch.length);
        cursor = offset + rawMatch.length;
        continue;
      }
      if (offset > 0 && /[A-Za-z0-9.+_-]/.test(boundary.prevChar(out, offset))) {
        result += out.slice(cursor, offset + rawMatch.length);
        cursor = offset + rawMatch.length;
        continue;
      }
      let email = rawMatch;
      let tail = "";
      while (email.endsWith(".")) {
        tail = `.${tail}`;
        email = email.slice(0, -1);
      }
      if (!email || /[-_]$/.test(email)) {
        result += out.slice(cursor, offset + rawMatch.length);
        cursor = offset + rawMatch.length;
        continue;
      }
      const atIndex = email.indexOf("@");
      const domain = email.slice(atIndex + 1);
      const labels = domain.split(".");
      if (
        labels.length < 2 ||
        labels.some((label) => label.length === 0) ||
        labels[labels.length - 1]!.includes("_")
      ) {
        result += out.slice(cursor, offset + rawMatch.length);
        cursor = offset + rawMatch.length;
        continue;
      }
      result += out.slice(cursor, offset);
      result += store(email, firstCodePointChar(email), lastCodePointChar(email));
      result += tail;
      cursor = offset + rawMatch.length;
    }
    if (cursor > 0) {
      out = result + out.slice(cursor);
    }
  }
  return out;
}

interface EmphasisDelimiter {
  readonly char: "*" | "_" | "~";
  start: number;
  length: number;
  readonly originalLength: number;
  readonly canOpen: boolean;
  readonly canClose: boolean;
  prev: number;
  next: number;
  active: boolean;
}

function stripMarkdownEmphasis(
  text: string,
  boundary: SentinelBoundaryResolver,
  delimiterReplacement = "",
): string {
  if (!text.includes("*") && !text.includes("_") && !text.includes("~~")) return text;
  const delimiters: EmphasisDelimiter[] = [];
  for (let index = 0; index < text.length;) {
    const ch = text[index]!;
    if ((ch !== "*" && ch !== "_" && ch !== "~") || isEscapedAt(text, index)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < text.length && text[end] === ch) end += 1;
    const length = end - index;
    if (ch === "~" && length !== 2) {
      index = end;
      continue;
    }
    const before = boundary.prevChar(text, index);
    const after = boundary.nextChar(text, end);
    const beforeIsWhitespace = /\s/.test(before);
    const afterIsWhitespace = /\s/.test(after);
    const beforeIsCjk = CJK_EMPHASIS_CHAR.test(before);
    const afterIsCjk = CJK_EMPHASIS_CHAR.test(after);
    const beforeIsPunct = UNICODE_PUNCT_OR_SYMBOL.test(before) && !(ch !== "_" && beforeIsCjk);
    const afterIsPunct = UNICODE_PUNCT_OR_SYMBOL.test(after) && !(ch !== "_" && afterIsCjk);
    const leftFlanking =
      !afterIsWhitespace &&
      (!afterIsPunct || beforeIsWhitespace || beforeIsPunct || (ch !== "_" && beforeIsCjk));
    const rightFlanking =
      !beforeIsWhitespace &&
      (!beforeIsPunct || afterIsWhitespace || afterIsPunct || (ch !== "_" && afterIsCjk));
    const canOpen = ch === "_" ? leftFlanking && (!rightFlanking || beforeIsPunct) : leftFlanking;
    const canClose = ch === "_" ? rightFlanking && (!leftFlanking || afterIsPunct) : rightFlanking;
    if (canOpen || canClose) {
      const idx = delimiters.length;
      if (idx > 0) delimiters[idx - 1]!.next = idx;
      delimiters.push({
        char: ch,
        start: index,
        length,
        originalLength: length,
        canOpen,
        canClose,
        prev: idx - 1,
        next: -1,
        active: true,
      });
    }
    index = end;
  }
  if (delimiters.length < 2) return text;

  const unlink = (idx: number) => {
    const node = delimiters[idx]!;
    if (!node.active) return;
    node.active = false;
    if (node.prev >= 0) delimiters[node.prev]!.next = node.next;
    if (node.next >= 0) delimiters[node.next]!.prev = node.prev;
  };

  const openersBottom = new Map<string, number>();
  const removed: Array<readonly [number, number]> = [];
  let closerIdx = 0;
  while (closerIdx >= 0 && closerIdx < delimiters.length) {
    const closer = delimiters[closerIdx]!;
    if (!closer.active || !closer.canClose || closer.length === 0) {
      closerIdx = closer.next;
      continue;
    }
    const bottomKey =
      closer.char === "~"
        ? "~"
        : `${closer.char}:${closer.originalLength % 3}:${closer.canOpen ? 1 : 0}`;
    const bottom = openersBottom.get(bottomKey) ?? -1;
    let openerIdx = closer.prev;
    let matchedOpenerIdx = -1;
    while (openerIdx > bottom) {
      const opener = delimiters[openerIdx]!;
      if (opener.active && opener.canOpen && opener.char === closer.char && opener.length > 0) {
        const oddMatch =
          closer.char !== "~" &&
          (opener.canClose || closer.canOpen) &&
          closer.originalLength % 3 !== 0 &&
          (opener.originalLength + closer.originalLength) % 3 === 0;
        if (!oddMatch) {
          matchedOpenerIdx = openerIdx;
          break;
        }
      }
      openerIdx = opener.prev;
    }
    if (matchedOpenerIdx < 0) {
      openersBottom.set(bottomKey, closer.prev);
      const nextIdx = closer.next;
      if (!closer.canOpen) unlink(closerIdx);
      closerIdx = nextIdx;
      continue;
    }
    const opener = delimiters[matchedOpenerIdx]!;
    const use = closer.char === "~" ? 2 : opener.length >= 2 && closer.length >= 2 ? 2 : 1;
    removed.push(
      [opener.start + opener.length - use, opener.start + opener.length],
      [closer.start, closer.start + use],
    );
    opener.length -= use;
    closer.start += use;
    closer.length -= use;
    let between = opener.next;
    while (between >= 0 && between !== closerIdx) {
      const nextBetween = delimiters[between]!.next;
      unlink(between);
      between = nextBetween;
    }
    if (opener.length === 0) unlink(matchedOpenerIdx);
    if (closer.length === 0) {
      const nextIdx = closer.next;
      unlink(closerIdx);
      closerIdx = nextIdx;
    }
  }

  if (removed.length === 0) return text;
  removed.sort((a, b) => a[0] - b[0]);
  let out = "";
  let cursor = 0;
  for (const [start, end] of removed) {
    out += text.slice(cursor, start);
    if (delimiterReplacement.length > 0) out += delimiterReplacement;
    cursor = end;
  }
  return out + text.slice(cursor);
}

type MarkdownBlockContainer =
  | { readonly kind: "blockquote"; alertEligible: boolean }
  | { readonly kind: "list"; readonly indent: number }
  | { readonly kind: "footnote"; readonly indent: number };

function matchMarkdownBlockContainers(
  source: string,
  containers: readonly MarkdownBlockContainer[],
  maxContainers = containers.length,
): { position: number; matched: number } {
  let position = 0;
  let matched = 0;
  const limit = Math.min(containers.length, maxContainers);
  while (matched < limit) {
    const container = containers[matched]!;
    let spaces = 0;
    while (source[position + spaces] === " ") spaces += 1;
    const nextChar = source[position + spaces];
    if (container.kind === "blockquote") {
      if (spaces > 3 || nextChar !== ">") break;
      position += spaces + 1;
      if (source[position] === " ") position += 1;
    } else if (nextChar === undefined) {
      position = source.length;
    } else if (spaces >= container.indent) {
      position += container.indent;
    } else {
      break;
    }
    matched += 1;
  }
  return { position, matched };
}

function splitMarkdownTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !isEscapedAt(trimmed, trimmed.length - 1)) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed[index]!;
    if (ch === "\\" && trimmed[index + 1] === "\\") {
      current += "\\\\";
      index += 1;
      continue;
    }
    if (ch === "\\" && trimmed[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTableDelimiter(headerLine: string, delimiterLine: string): boolean {
  if (!delimiterLine.includes("|") && !headerLine.includes("|")) return false;
  if (!TABLE_DELIMITER_CELLS.test(delimiterLine)) return false;
  const headerTrimmed = headerLine.trim();
  if (!headerTrimmed || headerTrimmed === "|") return false;
  return (
    splitMarkdownTableCells(headerLine).length === splitMarkdownTableCells(delimiterLine).length
  );
}

function consumeLinkReferenceDefinition(
  expandedLines: readonly string[],
  startIndex: number,
  initialContent: string,
  containers: readonly MarkdownBlockContainer[],
): { readonly label: string; readonly endIndex: number } | null {
  if (!initialContent.startsWith("[")) return null;

  const readContinuationLine = (lineIndex: number): string | null => {
    if (lineIndex >= expandedLines.length) return null;
    const raw = expandedLines[lineIndex]!;
    const { position, matched } = matchMarkdownBlockContainers(raw, containers);
    if (matched !== containers.length) return null;
    const rest = raw.slice(position);
    if (!rest.trim()) return null;
    return rest;
  };

  let lineIndex = startIndex;
  let line = initialContent;
  let cursor = 1;
  let rawLabel = "";
  let foundClose = false;
  while (rawLabel.length <= 999) {
    if (cursor >= line.length) {
      const next = readContinuationLine(lineIndex + 1);
      if (next === null) return null;
      lineIndex += 1;
      line = next;
      cursor = 0;
      rawLabel += "\n";
      continue;
    }
    const ch = line[cursor]!;
    if (ch === "\\" && cursor + 1 < line.length) {
      rawLabel += line.slice(cursor, cursor + 2);
      cursor += 2;
      continue;
    }
    if (ch === "[") return null;
    if (ch === "]") {
      foundClose = true;
      cursor += 1;
      break;
    }
    rawLabel += ch;
    cursor += 1;
  }
  if (!foundClose || rawLabel.length > 999 || !/\S/.test(rawLabel) || line[cursor] !== ":") {
    return null;
  }
  cursor += 1;

  const skipInlineSpaces = () => {
    while (cursor < line.length && (line[cursor] === " " || line[cursor] === "\t")) cursor += 1;
  };

  skipInlineSpaces();
  if (cursor >= line.length) {
    const next = readContinuationLine(lineIndex + 1);
    if (next === null) return null;
    lineIndex += 1;
    line = next;
    cursor = 0;
    skipInlineSpaces();
  }

  if (cursor >= line.length) return null;
  if (line[cursor] === "<") {
    cursor += 1;
    let closedAngle = false;
    while (cursor < line.length) {
      const ch = line[cursor]!;
      if (ch === "\\" && cursor + 1 < line.length) {
        cursor += 2;
        continue;
      }
      if (ch === "<") return null;
      if (ch === ">") {
        cursor += 1;
        closedAngle = true;
        break;
      }
      cursor += 1;
    }
    if (!closedAngle) return null;
  } else {
    const destStart = cursor;
    let parens = 0;
    while (cursor < line.length) {
      const ch = line[cursor]!;
      const code = line.charCodeAt(cursor);
      if (code <= 0x20 || code === 0x7f) break;
      if (ch === "\\" && cursor + 1 < line.length) {
        cursor += 2;
        continue;
      }
      if (ch === "(") {
        parens += 1;
        if (parens > 32) return null;
      } else if (ch === ")") {
        if (parens === 0) return null;
        parens -= 1;
      }
      cursor += 1;
    }
    if (cursor === destStart || parens !== 0) return null;
  }

  const destEndLine = lineIndex;
  const parseTitle = (
    titleLineIndex: number,
    titleLine: string,
    titleCursor: number,
  ): number | null => {
    const opener = titleLine[titleCursor];
    const closer = opener === '"' ? '"' : opener === "'" ? "'" : opener === "(" ? ")" : null;
    if (closer === null) return null;
    let curLineIndex = titleLineIndex;
    let curLine = titleLine;
    let pos = titleCursor + 1;
    for (;;) {
      if (pos >= curLine.length) {
        const next = readContinuationLine(curLineIndex + 1);
        if (next === null) return null;
        curLineIndex += 1;
        curLine = next;
        pos = 0;
        continue;
      }
      const ch = curLine[pos]!;
      if (ch === "\\" && pos + 1 < curLine.length) {
        pos += 2;
        continue;
      }
      if (closer === ")" && ch === "(") return null;
      if (ch === closer) {
        pos += 1;
        break;
      }
      pos += 1;
    }
    while (pos < curLine.length && (curLine[pos] === " " || curLine[pos] === "\t")) pos += 1;
    return pos === curLine.length ? curLineIndex : null;
  };

  const spaceStart = cursor;
  skipInlineSpaces();
  if (cursor < line.length) {
    if (cursor === spaceStart) return null;
    const titleEnd = parseTitle(lineIndex, line, cursor);
    if (titleEnd === null) return null;
    return { label: rawLabel, endIndex: titleEnd };
  }

  const nextLine = readContinuationLine(destEndLine + 1);
  if (nextLine !== null) {
    let nextCursor = 0;
    while (
      nextCursor < nextLine.length &&
      (nextLine[nextCursor] === " " || nextLine[nextCursor] === "\t")
    ) {
      nextCursor += 1;
    }
    const titleEnd = parseTitle(destEndLine + 1, nextLine, nextCursor);
    if (titleEnd !== null) {
      return { label: rawLabel, endIndex: titleEnd };
    }
  }

  return { label: rawLabel, endIndex: destEndLine };
}

export function discussionPlainSummary(text: string): string {
  if (!text || isAttachmentOnlyBootstrapPrompt(text)) return "";
  const normalizedInput = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (!normalizedInput) return "";

  const prepared = renderDiscussionCodexDirectives(normalizedInput);

  let sentinelOpen = "\uE000";
  let sentinelClose = "\uE001";
  while (prepared.includes(sentinelOpen) || prepared.includes(sentinelClose)) {
    sentinelOpen += "\uE000";
    sentinelClose += "\uE001";
  }

  const blocks: Array<{ readonly kind: "code" | "inline" | "rawHtml"; readonly text: string }> = [];
  const referenceLabels = new Set<string>();
  const footnoteLabels = new Set<string>();
  const containers: MarkdownBlockContainer[] = [];
  let fence: {
    readonly char: "`" | "~";
    readonly length: number;
    readonly containerDepth: number;
  } | null = null;
  let htmlBlock: {
    readonly kind: "terminated" | "blank";
    readonly closePattern: RegExp | null;
    readonly containerDepth: number;
    readonly lines: string[];
  } | null = null;
  let paragraphLines: string[] = [];
  let table: { readonly depth: number; readonly columns: number } | null = null;

  const inFootnote = () => containers.some((container) => container.kind === "footnote");

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    if (!inFootnote()) {
      blocks.push({ kind: "inline", text: paragraphLines.join("\n") });
    }
    paragraphLines = [];
  };

  const flushHtmlBlock = () => {
    if (htmlBlock === null) return;
    if (!inFootnote() && htmlBlock.lines.length > 0) {
      blocks.push({ kind: "rawHtml", text: htmlBlock.lines.join("\n") });
    }
    htmlBlock = null;
  };

  const markBlockquoteNonBlank = () => {
    const innermost = containers[containers.length - 1];
    if (innermost?.kind === "blockquote") innermost.alertEligible = false;
  };

  const expandedLines = prepared.split(/\r\n?|\n/).map(expandMarkdownTabs);

  for (let lineIndex = 0; lineIndex < expandedLines.length; lineIndex += 1) {
    const source = expandedLines[lineIndex]!;

    if (htmlBlock !== null) {
      const { position, matched } = matchMarkdownBlockContainers(
        source,
        containers,
        htmlBlock.containerDepth,
      );
      if (matched === htmlBlock.containerDepth) {
        const remainder = source.slice(position);
        if (htmlBlock.kind === "blank" && !remainder.trim()) {
          flushHtmlBlock();
          continue;
        }
        htmlBlock.lines.push(remainder);
        if (htmlBlock.closePattern?.test(remainder)) {
          flushHtmlBlock();
        }
        continue;
      }
      flushHtmlBlock();
      containers.length = matched;
      flushParagraph();
      table = null;
    }

    if (fence !== null) {
      const { position, matched } = matchMarkdownBlockContainers(
        source,
        containers,
        fence.containerDepth,
      );
      if (matched === fence.containerDepth) {
        const remainder = source.slice(position);
        let indent = 0;
        while (remainder[indent] === " ") indent += 1;
        const trimmed = remainder.slice(indent);
        const closer = indent <= 3 ? FENCE_CLOSER_LINE.exec(trimmed)?.[1] : undefined;
        if (closer && closer[0] === fence.char && closer.length >= fence.length) {
          fence = null;
        } else if (!inFootnote() && remainder.trim().length > 0) {
          blocks.push({ kind: "code", text: remainder });
        }
        continue;
      }
      fence = null;
      containers.length = matched;
      flushParagraph();
      table = null;
    }

    const { position: initialPosition, matched } = matchMarkdownBlockContainers(source, containers);
    let position = initialPosition;
    let indent = 0;
    while (source[position + indent] === " ") indent += 1;
    let content = source.slice(position + indent);

    if (matched < containers.length) {
      const exitsList = containers[matched]?.kind === "list";
      const canContinueParagraph =
        paragraphLines.length > 0 &&
        content.length > 0 &&
        (indent >= 4 ||
          (!PARAGRAPH_INTERRUPTION_LINE.test(content) &&
            !(exitsList && LIST_ITEM_PREFIX.test(content))));
      if (canContinueParagraph) {
        if (!inFootnote()) paragraphLines.push(content);
        continue;
      }
      flushParagraph();
      containers.length = matched;
      table = null;
    }

    let openedListOnLine = false;
    let handled = false;
    for (;;) {
      if (content.length === 0) {
        flushParagraph();
        table = null;
        handled = true;
        break;
      }

      if (indent >= 4 && paragraphLines.length === 0) {
        markBlockquoteNonBlank();
        table = null;
        if (!inFootnote()) {
          blocks.push({ kind: "code", text: source.slice(position + 4) });
        }
        handled = true;
        break;
      }

      if (indent <= 3 && content.startsWith(">")) {
        flushParagraph();
        table = null;
        markBlockquoteNonBlank();
        containers.push({ kind: "blockquote", alertEligible: true });
        position += indent + 1;
        if (source[position] === " ") position += 1;
        indent = 0;
        while (source[position + indent] === " ") indent += 1;
        content = source.slice(position + indent);
        continue;
      }

      if (indent <= 3) {
        const fenceMatch = FENCE_OPENER_LINE.exec(content);
        if (fenceMatch) {
          const marker = fenceMatch[1]!;
          const info = fenceMatch[2] ?? "";
          if (!(marker[0] === "`" && info.includes("`"))) {
            flushParagraph();
            table = null;
            markBlockquoteNonBlank();
            fence = {
              char: marker[0] as "`" | "~",
              length: marker.length,
              containerDepth: containers.length,
            };
            handled = true;
            break;
          }
        }

        const startTerminatedHtmlBlock = (closePattern: RegExp) => {
          flushParagraph();
          table = null;
          markBlockquoteNonBlank();
          htmlBlock = {
            kind: "terminated",
            closePattern,
            containerDepth: containers.length,
            lines: [content],
          };
          if (closePattern.test(content)) {
            flushHtmlBlock();
          }
          handled = true;
        };

        if (HTML_TYPE1_BLOCK_OPEN.test(content)) {
          startTerminatedHtmlBlock(HTML_TYPE1_BLOCK_CLOSE);
          break;
        }
        if (content.startsWith("<!--")) {
          startTerminatedHtmlBlock(/-->/);
          break;
        }
        if (content.startsWith("<?")) {
          startTerminatedHtmlBlock(/\?>/);
          break;
        }
        if (content.startsWith("<![CDATA[")) {
          startTerminatedHtmlBlock(/\]\]>/);
          break;
        }
        if (content[0] === "<" && content[1] === "!" && isAsciiLetter(content[2])) {
          startTerminatedHtmlBlock(/>/);
          break;
        }

        if (HTML_TYPE6_BLOCK_OPEN.test(content)) {
          flushParagraph();
          table = null;
          markBlockquoteNonBlank();
          htmlBlock = {
            kind: "blank",
            closePattern: null,
            containerDepth: containers.length,
            lines: [content],
          };
          handled = true;
          break;
        }

        if (paragraphLines.length === 0 && content.startsWith("<")) {
          const type7Token = scanHtmlTagAt(content, 0, false);
          if (
            type7Token?.kind === "tag" &&
            !(!type7Token.closing && /^(?:pre|script|style|textarea)$/i.test(type7Token.tagName)) &&
            /^[ \t]*$/.test(content.slice(type7Token.end))
          ) {
            flushParagraph();
            table = null;
            markBlockquoteNonBlank();
            htmlBlock = {
              kind: "blank",
              closePattern: null,
              containerDepth: containers.length,
              lines: [content],
            };
            handled = true;
            break;
          }
        }

        const footnoteMatch = FOOTNOTE_DEFINITION_LINE.exec(content);
        if (footnoteMatch) {
          flushParagraph();
          table = null;
          markBlockquoteNonBlank();
          footnoteLabels.add(footnoteMatch[1]!.toLowerCase());
          containers.push({ kind: "footnote", indent: 4 });
          const rest = content.slice(footnoteMatch[0].length);
          if (rest.trim().length > 0) paragraphLines.push(rest);
          handled = true;
          break;
        }

        const listMatch = LIST_ITEM_PREFIX.exec(content);
        if (listMatch) {
          const orderedNumber = listMatch[2] !== undefined ? Number(listMatch[2]) : undefined;
          const emptyItem = listMatch[0].length === content.length;
          const canStartList =
            paragraphLines.length === 0 ||
            (!emptyItem && (orderedNumber === undefined || orderedNumber === 1));
          if (canStartList) {
            flushParagraph();
            table = null;
            markBlockquoteNonBlank();
            const padding = listMatch[3]!.length;
            const markerWidth =
              listMatch[0].length - padding + (emptyItem || padding > 4 ? 1 : padding);
            containers.push({ kind: "list", indent: indent + markerWidth });
            position += indent + markerWidth;
            indent = 0;
            while (source[position + indent] === " ") indent += 1;
            content = source.slice(position + indent);
            openedListOnLine = true;
            continue;
          }
        }
      }

      break;
    }
    if (handled) continue;

    if (inFootnote()) {
      paragraphLines.push(content);
      continue;
    }

    const innermost = containers[containers.length - 1];
    if (innermost?.kind === "blockquote" && innermost.alertEligible) {
      innermost.alertEligible = false;
      if (GITHUB_ALERT_LINE.test(content.trim())) {
        flushParagraph();
        table = null;
        continue;
      }
    }

    if (
      paragraphLines.length > 0 &&
      isMarkdownTableDelimiter(paragraphLines[paragraphLines.length - 1]!, content)
    ) {
      const headerLine = paragraphLines.pop()!;
      flushParagraph();
      const headerCells = splitMarkdownTableCells(headerLine);
      for (const cell of headerCells) {
        if (cell.length > 0) blocks.push({ kind: "inline", text: cell });
      }
      table = { depth: containers.length, columns: headerCells.length };
      continue;
    }

    if (indent <= 3 && paragraphLines.length > 0 && SETEXT_UNDERLINE_LINE.test(content)) {
      flushParagraph();
      table = null;
      continue;
    }

    if (indent <= 3 && THEMATIC_BREAK_LINE.test(content)) {
      flushParagraph();
      table = null;
      continue;
    }

    if (indent <= 3 && paragraphLines.length === 0) {
      const linkDef = consumeLinkReferenceDefinition(expandedLines, lineIndex, content, containers);
      if (linkDef !== null) {
        referenceLabels.add(normalizeReferenceLabel(linkDef.label));
        table = null;
        lineIndex = linkDef.endIndex;
        continue;
      }
    }

    if (indent <= 3) {
      const atxHeading = ATX_HEADING_PREFIX.exec(content);
      if (atxHeading) {
        flushParagraph();
        table = null;
        const headingBody = content
          .slice(atxHeading[0].length)
          .replace(/^(?:#+[ \t]*)$/, "")
          .replace(/[ \t]+#+[ \t]*$/, "");
        if (headingBody.trim().length > 0) {
          blocks.push({ kind: "inline", text: headingBody });
        }
        continue;
      }
    }

    if (table !== null && table.depth === containers.length) {
      for (const cell of splitMarkdownTableCells(content).slice(0, table.columns)) {
        if (cell.length > 0) blocks.push({ kind: "inline", text: cell });
      }
      continue;
    }

    table = null;
    const lineContent = openedListOnLine
      ? content.replace(TASK_LIST_PREFIX, (_, check: string, ws: string) =>
          check === " " ? `[ ]${ws}` : `[x]${ws}`,
        )
      : content;
    paragraphLines.push(lineContent);
  }
  flushHtmlBlock();
  flushParagraph();

  const restorePattern = new RegExp(
    `${escapeRegexLiteral(sentinelOpen)}(\\d+)${escapeRegexLiteral(sentinelClose)}`,
    "g",
  );
  const singleSlotPattern = new RegExp(
    `^${escapeRegexLiteral(sentinelOpen)}(\\d+)${escapeRegexLiteral(sentinelClose)}$`,
  );
  const htmlSentinelPattern = new RegExp(
    `${escapeRegexLiteral(sentinelOpen)}h(\\d+)${escapeRegexLiteral(sentinelClose)}`,
    "g",
  );
  const singleHtmlPattern = new RegExp(
    `^${escapeRegexLiteral(sentinelOpen)}h(\\d+)${escapeRegexLiteral(sentinelClose)}$`,
  );

  const renderRawHtml = (rawSource: string): string => {
    const items: HtmlStreamItem[] = [];
    let cursor = 0;
    while (cursor < rawSource.length) {
      const lt = rawSource.indexOf("<", cursor);
      if (lt < 0) {
        items.push({ kind: "text", value: decodeHtmlEntitiesOnly(rawSource.slice(cursor)) });
        break;
      }
      if (lt > cursor) {
        items.push({ kind: "text", value: decodeHtmlEntitiesOnly(rawSource.slice(cursor, lt)) });
      }
      const token = scanHtmlTagAt(rawSource, lt, true);
      if (token === null) {
        items.push({ kind: "text", value: "<" });
        cursor = lt + 1;
        continue;
      }
      if (token.kind === "tag" && GFM_TAGFILTER_NAME.test(token.tagName)) {
        items.push({ kind: "text", value: token.raw });
      } else {
        items.push({ kind: "token", token });
      }
      cursor = token.end;
    }
    return extractHtmlTreeText(items, { rootTag: "root", convertThreadLinks: true });
  };

  const renderInline = (inlineSource: string): string => {
    const slots: InlineSlot[] = [];
    let hasInlineImageSlot = false;
    const boundary = createSentinelBoundaryResolver(sentinelOpen, sentinelClose, slots);
    const storeSlot = (
      value: string,
      leftBoundary = "<",
      rightBoundary = ">",
      rawSource?: string,
      inlineImage?: boolean,
      directImage?: boolean,
    ) => {
      if (inlineImage) hasInlineImageSlot = true;
      const idx =
        slots.push({
          value,
          leftBoundary,
          rightBoundary,
          ...(rawSource !== undefined ? { rawSource } : {}),
          ...(inlineImage ? { inlineImage: true } : {}),
          ...(directImage ? { directImage: true } : {}),
        }) - 1;
      return `${sentinelOpen}${idx}${sentinelClose}`;
    };
    const restoreInlineSlots = (value: string) => {
      if (slots.length === 0) return value;
      let out = "";
      let cursor = 0;
      let afterLabeledImage = false;
      restorePattern.lastIndex = 0;
      for (
        let match = restorePattern.exec(value);
        match !== null;
        match = restorePattern.exec(value)
      ) {
        if (match.index > cursor) {
          out += value.slice(cursor, match.index);
          afterLabeledImage = false;
        }
        const slot = slots[Number(match[1])];
        if (slot === undefined) {
          out += match[0];
          afterLabeledImage = false;
        } else if (slot.inlineImage) {
          if (slot.value !== "") {
            out += afterLabeledImage ? ` ${slot.value}` : slot.value;
            afterLabeledImage = true;
          }
        } else {
          out += slot.value;
          afterLabeledImage = false;
        }
        cursor = match.index + match[0].length;
      }
      if (cursor < value.length) {
        out += value.slice(cursor);
      }
      return out;
    };
    const pushInlineHtmlItems = (items: HtmlStreamItem[], segment: string) => {
      if (segment.length === 0) return;
      if (slots.length === 0) {
        items.push({ kind: "text", value: segment });
        return;
      }
      let cursor = 0;
      restorePattern.lastIndex = 0;
      for (
        let match = restorePattern.exec(segment);
        match !== null;
        match = restorePattern.exec(segment)
      ) {
        if (match.index > cursor) {
          items.push({ kind: "text", value: segment.slice(cursor, match.index) });
        }
        const slot = slots[Number(match[1])];
        if (slot === undefined) {
          items.push({ kind: "text", value: match[0] });
        } else if (slot.inlineImage) {
          items.push({ kind: "image", alt: slot.value });
        } else if (slot.value.length > 0) {
          items.push({ kind: "text", value: slot.value });
        } else {
          items.push({ kind: "break" });
        }
        cursor = match.index + match[0].length;
      }
      if (cursor < segment.length) {
        items.push({ kind: "text", value: segment.slice(cursor) });
      }
    };
    const restoreRawSource = (value: string) =>
      slots.length === 0
        ? value
        : value.replace(restorePattern, (match, index: string) => {
            const slot = slots[Number(index)];
            return slot?.rawSource ?? slot?.value ?? match;
          });

    const stripInlineWithoutCodeSpans = (
      fragment: string,
      inImage = false,
      inLink = false,
    ): { readonly text: string; readonly singleDirectImage: boolean } => {
      const renderLinkLabel = (rawLabel: string, image: boolean) => {
        const child = stripInlineWithoutCodeSpans(rawLabel, inImage || image, inLink || !image);
        const isDirectImage = !inImage && image;
        const isInlineImage = isDirectImage || (!inImage && !image && child.singleDirectImage);
        if (!inImage && !image && parseThreadLinkHref(child.text) !== null) {
          return storeSlot("a thread", "[", ")", undefined, isInlineImage, false);
        }
        return storeSlot(
          child.text,
          image ? "!" : "[",
          ")",
          undefined,
          isInlineImage,
          isDirectImage,
        );
      };

      let plain = stripMarkdownLinks(fragment, referenceLabels, renderLinkLabel, restoreRawSource);

      const htmlTags: ScannedHtmlToken[] = [];
      if (plain.includes("<")) {
        let out = "";
        let cursor = 0;
        while (cursor < plain.length) {
          const lt = plain.indexOf("<", cursor);
          if (lt < 0) {
            out += plain.slice(cursor);
            break;
          }
          out += plain.slice(cursor, lt);
          if (isEscapedAt(plain, lt)) {
            out += "<";
            cursor = lt + 1;
            continue;
          }
          URI_AUTOLINK_AT.lastIndex = lt;
          const uriMatch = URI_AUTOLINK_AT.exec(plain);
          if (uriMatch) {
            const decoded = decodeHtmlEntitiesOnly(uriMatch[1]!);
            out += storeSlot(
              !inImage && parseThreadLinkHref(decoded) !== null ? "a thread" : decoded,
              "<",
              ">",
            );
            cursor = lt + uriMatch[0].length;
            continue;
          }
          EMAIL_AUTOLINK_AT.lastIndex = lt;
          const emailMatch = EMAIL_AUTOLINK_AT.exec(plain);
          if (emailMatch) {
            out += storeSlot(decodeHtmlEntitiesOnly(emailMatch[1]!), "<", ">");
            cursor = lt + emailMatch[0].length;
            continue;
          }
          if (!inImage) {
            const htmlToken = scanHtmlTagAt(plain, lt, false);
            if (htmlToken) {
              if (htmlToken.kind === "tag" && GFM_TAGFILTER_NAME.test(htmlToken.tagName)) {
                out += storeSlot(htmlToken.raw, "<", ">");
              } else {
                const idx = htmlTags.push(htmlToken) - 1;
                out += `${sentinelOpen}h${idx}${sentinelClose}`;
              }
              cursor = htmlToken.end;
              continue;
            }
          }
          out += "<";
          cursor = lt + 1;
        }
        plain = out;
      }

      const hasImage =
        hasInlineImageSlot ||
        htmlTags.some((token) => token.kind === "tag" && !token.closing && token.tagName === "img");
      if (footnoteLabels.size > 0 && plain.includes("[^")) {
        const footnoteBreak = hasImage ? storeSlot("", "", "") : "";
        plain = plain.replace(
          /\[\^((?:\\[\\[\]]|[^\s\\[\]]){1,999})\]/g,
          (match, label: string, offset: number, source: string) =>
            !isEscapedAt(source, offset) && footnoteLabels.has(label.toLowerCase())
              ? footnoteBreak
              : match,
        );
      }

      const trimmedBeforeEmphasis = plain.trim();
      let singleDirectImage = false;
      if (htmlTags.length === 0) {
        const slotMatch = singleSlotPattern.exec(trimmedBeforeEmphasis);
        singleDirectImage = slotMatch !== null && slots[Number(slotMatch[1])]?.directImage === true;
      } else {
        const htmlMatch = singleHtmlPattern.exec(trimmedBeforeEmphasis);
        const tag = htmlMatch ? htmlTags[Number(htmlMatch[1])] : undefined;
        singleDirectImage = tag?.kind === "tag" && !tag.closing && tag.tagName === "img";
      }

      if (!inLink && !inImage) {
        plain = replaceBareAutolinks(plain, storeSlot, boundary, true);
      }
      const emphasisBreak = hasImage ? storeSlot("", "", "") : "";
      plain = stripMarkdownEmphasis(plain, boundary, emphasisBreak);
      plain = decodeMarkdownEscapesAndEntities(plain);

      if (htmlTags.length === 0) {
        return { text: restoreInlineSlots(plain), singleDirectImage };
      }
      const items: HtmlStreamItem[] = [];
      let cursor = 0;
      htmlSentinelPattern.lastIndex = 0;
      for (
        let match = htmlSentinelPattern.exec(plain);
        match !== null;
        match = htmlSentinelPattern.exec(plain)
      ) {
        if (match.index > cursor) {
          pushInlineHtmlItems(items, plain.slice(cursor, match.index));
        }
        const token = htmlTags[Number(match[1])];
        if (token) items.push({ kind: "token", token });
        cursor = match.index + match[0].length;
      }
      if (cursor < plain.length) {
        pushInlineHtmlItems(items, plain.slice(cursor));
      }
      return {
        text: extractHtmlTreeText(items, { rootTag: "p", convertThreadLinks: !inImage }),
        singleDirectImage,
      };
    };

    const withHardBreaks = inlineSource.replace(
      /\\\r?\n/g,
      (match, offset: number, source: string) => (isEscapedAt(source, offset) ? match : " "),
    );
    const withCodeSlots = replaceInlineCodeSpans(withHardBreaks, (code, rawSource) =>
      storeSlot(code, "`", "`", rawSource),
    );
    return stripInlineWithoutCodeSpans(withCodeSlots).text;
  };

  const parts: string[] = [];
  for (const block of blocks) {
    const rendered =
      block.kind === "code"
        ? block.text
        : block.kind === "rawHtml"
          ? renderRawHtml(block.text)
          : renderInline(block.text);
    const compact = rendered.replace(/\s+/g, " ").trim();
    if (compact.length > 0) parts.push(compact);
  }
  return parts.join(" ");
}

const DISCUSSION_WORKTREE_WINDOWS_PREFIX =
  /(?<![A-Za-z0-9_])[A-Za-z]:[\\/](?:[^\s"'`]*?[\\/])?worktrees[\\/][^\\/\s"'`]+[\\/]discussion-[^\\/\s"'`]+[\\/]+(?=[^\s"'`)])/gi;
const DISCUSSION_WORKTREE_POSIX_OR_RELATIVE_PREFIX =
  /(?<=^|[\s"'`([,;=：])(?:[\\/]|[^\s"'`]*?[\\/])?worktrees[\\/][^\\/\s"'`]+[\\/]discussion-[^\\/\s"'`]+[\\/]+(?=[^\s"'`)])/gi;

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
        (!rest[name.length + 1] || /[\s,:，：]/.test(rest[name.length + 1]!)) &&
        !hasFollowingNumberedMemberSuffix(name, rest.slice(name.length + 1)),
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

// The server may have shortened an attachment-only first question into the stored room title.
const ATTACHMENT_ONLY_DISCUSSION_TITLE = shortenDiscussionPublicTitle(
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
);

function isAttachmentOnlyDiscussionTitle(title: string) {
  return title === ATTACHMENT_ONLY_DISCUSSION_TITLE || isAttachmentOnlyBootstrapPrompt(title);
}

export function discussionDisplayTitle(title: string): string {
  if (isAttachmentOnlyDiscussionTitle(title)) return "";
  const plain = replaceComposerContextReferences(
    stripLeadingConversationContextReferences(title),
    (entry) => entry.label,
  );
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

function discussionMessageMemberCount(
  message: Pick<DiscussionMessage, "members" | "models">,
  fallbackMemberCount?: number,
): number {
  return message.members?.length || message.models.length || fallbackMemberCount || 0;
}

function discussionMessageScopeKey(audience: readonly number[] | null): string {
  return audience === null ? "public" : audience.join(",");
}

export function discussionMessageAudience(
  message: DiscussionMessage,
  fallbackMemberCount?: number,
): readonly number[] | null {
  const memberCount = discussionMessageMemberCount(message, fallbackMemberCount);
  if (message.visibility === "group") {
    return discussionAudienceOf(message, memberCount);
  }
  if (discussionScope(message, memberCount) === "public") return null;
  return discussionAudienceOf(message, memberCount);
}

const decodeMessage = Schema.decodeUnknownOption(DiscussionMessage);
export function discussionTimeline(
  input: DiscussionInput,
  steps: ReadonlyArray<WorkflowStep>,
  history?: Pick<DiscussionHistoryMeta, "loadedTurns"> | null | undefined,
) {
  if (!input.chat) return [];
  const roster = resolveDiscussionRoster(input.participants, steps);
  const byName = new Map(steps.map((step) => [step.name, step]));
  const turn0Message: DiscussionMessage = {
    ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
    ...input.chat,
    question: input.question,
    models: input.participants,
  };
  const entries: Array<{ readonly turn: number; readonly message: DiscussionMessage }> = [];
  if (history !== undefined && history !== null) {
    const loadedTurns = [...new Set(history.loadedTurns)]
      .filter((turn) => Number.isSafeInteger(turn) && turn >= 0)
      .sort((left, right) => left - right);
    for (const turn of loadedTurns) {
      if (turn === 0) {
        entries.push({ turn: 0, message: turn0Message });
        continue;
      }
      const step = byName.get(discussionMessageStep(turn));
      if (step?.status !== "completed") continue;
      const decoded = decodeMessage(step.result);
      if (Option.isSome(decoded)) {
        entries.push({ turn, message: decoded.value });
      }
    }
  } else {
    entries.push({ turn: 0, message: turn0Message });
    for (let turn = 1; turn <= steps.length; turn++) {
      const step = byName.get(discussionMessageStep(turn));
      if (step?.status !== "completed") break;
      const next = decodeMessage(step.result);
      if (Option.isNone(next)) break;
      entries.push({ turn, message: next.value });
    }
  }
  return entries.map(({ turn, message }) => {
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

export function discussionNextTurn(
  detail: Pick<WorkflowRunDetail, "discussionHistory"> | null | undefined,
  timeline: Pick<DiscussionTimeline, "length">,
): number {
  return detail?.discussionHistory?.totalTurns ?? timeline.length;
}

export function discussionStepTimestamp(
  step: Pick<WorkflowStep, "startedAt" | "endedAt"> | null | undefined,
): string | null {
  return step?.endedAt?.trim() || step?.startedAt?.trim() || null;
}

export function discussionTurnTimestamp(
  turn: number,
  steps: ReadonlyArray<WorkflowStep> | ReadonlyMap<string, WorkflowStep>,
  runStartedAt?: string | null,
): string | null {
  const stepName = discussionMessageStep(turn);
  const step =
    "get" in steps ? steps.get(stepName) : steps.find((entry) => entry.name === stepName);
  const stepTimestamp = discussionStepTimestamp(step);
  if (stepTimestamp) return stepTimestamp;
  return turn === 0 ? runStartedAt?.trim() || null : null;
}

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

export interface DiscussionSummaryProvider {
  readonly instanceId: ProviderInstanceId;
  readonly models?: ReadonlyArray<{ readonly slug: string; readonly name: string }> | undefined;
  readonly snapshot?:
    | {
        readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
      }
    | undefined;
}

export interface DiscussionSummaryAttribution<
  TProvider extends DiscussionSummaryProvider = DiscussionSummaryProvider,
> {
  readonly label: string | null;
  readonly provider: TProvider | undefined;
  readonly isDedicated: boolean;
}

export function resolveDiscussionSummaryAttribution<TProvider extends DiscussionSummaryProvider>(
  summary: Pick<DiscussionRoundSummary, "member" | "instanceId" | "author" | "model">,
  members: DiscussionInput["participants"],
  providers: ReadonlyArray<TProvider>,
  options?: ReadonlyMap<
    ProviderInstanceId,
    ReadonlyArray<{ readonly slug: string; readonly name: string }>
  >,
): DiscussionSummaryAttribution<TProvider> {
  const participant = summary.member !== undefined ? members[summary.member] : undefined;
  const instanceId = participant?.instanceId ?? summary.instanceId;
  const provider = instanceId
    ? providers.find((item) => item.instanceId === instanceId)
    : undefined;
  const modelDisplayName = instanceId
    ? (options?.get(instanceId)?.find((option) => option.slug === summary.model)?.name ??
      provider?.models?.find((option) => option.slug === summary.model)?.name ??
      provider?.snapshot?.models.find((option) => option.slug === summary.model)?.name)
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
  readonly stageReviewStage?: string | null | undefined;
  readonly rowId: string;
  readonly replies: ReadonlyArray<DiscussionOutlineReply>;
  readonly summary: DiscussionOutlineSummary | null;
  readonly isRunning: boolean;
  readonly loaded?: boolean | undefined;
  readonly replyCount?: number | undefined;
  readonly timestamp?: string | null | undefined;
}

export function discussionOutlineTurns(
  allTimeline: DiscussionTimeline,
  steps: ReadonlyArray<WorkflowStep>,
  participants: DiscussionInput["participants"],
  history?: Pick<DiscussionHistoryMeta, "turnIndex" | "loadedTurns"> | null | undefined,
): DiscussionOutlineTurn[] {
  const stepByName = new Map(steps.map((step) => [step.name, step]));
  const loadedTurns = allTimeline.map(({ turn, message, replies }): DiscussionOutlineTurn => {
    const audience = discussionMessageAudience(message, participants.length);
    const scope = discussionMessageScopeKey(audience);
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
      ...(message.reviewTarget?.stageReviewId
        ? {
            stageReviewStage:
              message.reviewTarget.stage?.trim() || DEFAULT_DISCUSSION_STAGE_REVIEW_STAGE,
          }
        : {}),
      rowId: discussionMessageStep(turn),
      replies: outlineReplies,
      summary,
      isRunning,
    };
  });
  if (!history || history.turnIndex.length === 0) {
    return loadedTurns;
  }
  const loadedByTurn = new Map(loadedTurns.map((item) => [item.turn, item] as const));
  return history.turnIndex.map((entry): DiscussionOutlineTurn => {
    const loaded = loadedByTurn.get(entry.turn);
    const entryTimestamp = entry.endedAt ?? entry.startedAt;
    if (loaded !== undefined) {
      return {
        ...loaded,
        loaded: true,
        replyCount: Math.max(loaded.replies.length, entry.replyCount),
        timestamp: entryTimestamp,
      };
    }
    const audience = entry.scope === "public" ? null : (entry.audience ?? null);
    const summary: DiscussionOutlineSummary | null =
      entry.summaryStatus !== undefined
        ? { status: entry.summaryStatus, hasContent: entry.hasSummary }
        : entry.hasSummary
          ? { status: "completed", hasContent: true }
          : null;
    return {
      turn: entry.turn,
      scope: entry.scope,
      audience,
      visibility: entry.visibility,
      automatic: entry.automatic,
      title: discussionOutlineTurnTitle(entry.questionPreview, 36, participants),
      ...(entry.stageReviewId
        ? {
            stageReviewStage:
              entry.stageReviewStage?.trim() || DEFAULT_DISCUSSION_STAGE_REVIEW_STAGE,
          }
        : {}),
      rowId: discussionMessageStep(entry.turn),
      replies: [],
      summary,
      isRunning: entry.isRunning,
      loaded: false,
      replyCount: entry.replyCount,
      timestamp: entryTimestamp,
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
    (input.latestTurnInView - input.turn >= 2 ||
      input.hasCompletedSummary ||
      input.automatic ||
      input.replyCount >= 4)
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
  return discussionMessageScopeKey(discussionMessageAudience(message, memberCount));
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
  const turnMemberCount = discussionMessageMemberCount(turnItem.message, memberCount);
  const rawAudience =
    discussionMessageAudience(turnItem.message, memberCount) ??
    discussionAudienceOf(turnItem.message, turnMemberCount);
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
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): ReadonlySet<string> {
  if (!runActive) return new Set();
  const scopes = new Set(
    timeline.flatMap(({ message, replies }) =>
      replies.some(({ step }) => step?.status === "running")
        ? [discussionMessageScopeKey(discussionMessageAudience(message, members))]
        : [],
    ),
  );
  if (history?.turnIndex) {
    for (const entry of history.turnIndex) {
      if (entry.isRunning) scopes.add(entry.scope);
    }
  }
  return scopes;
}

export function discussionViewItems(
  timeline: DiscussionTimeline,
  audience: readonly number[] | null,
  members: number,
) {
  const scope = audience === null ? "public" : [...audience].sort((a, b) => a - b).join(",");
  return timeline.filter(
    ({ message }) =>
      discussionMessageScopeKey(discussionMessageAudience(message, members)) === scope,
  );
}

export function discussionPublicBackground(timeline: DiscussionTimeline) {
  return timeline.filter(({ message }) => message.visibility === "public");
}

export function discussionPublicTurnCount(
  timeline: DiscussionTimeline,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): number {
  if (history && history.turnIndex.length > 0) {
    let count = 0;
    for (const entry of history.turnIndex) {
      if (entry.visibility === "public") count += 1;
    }
    return count;
  }
  return discussionPublicBackground(timeline).length;
}

// Server conversation() only injects public-scope history into independent turns when includeHistory is set.
export function discussionIndependentPriorRoundCount(
  timeline: DiscussionTimeline,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): number {
  return discussionPublicTurnCount(timeline, history);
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
    if (message.visibility !== "independent" && discussionMessageAudience(message) === null) {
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

export interface DiscussionInheritedContextCounts {
  readonly total: number;
  readonly publicCount: number;
  readonly independentCount: number;
  readonly unloadedTotal: number;
  readonly unloadedPublicCount: number;
  readonly unloadedIndependentCount: number;
}

export function discussionInheritedContextCounts(
  timeline: DiscussionTimeline,
  audience: readonly number[] | null,
  history?: Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex"> | null | undefined,
): DiscussionInheritedContextCounts {
  const loadedItems = discussionBranchContext(timeline, audience);
  const loadedPublicCount = loadedItems.filter((item) => item.kind === "public").length;
  const loadedIndependentCount = loadedItems.length - loadedPublicCount;
  if (
    audience === null ||
    audience.length === 0 ||
    history === undefined ||
    history === null ||
    history.turnIndex.length === 0
  ) {
    return {
      total: loadedItems.length,
      publicCount: loadedPublicCount,
      independentCount: loadedIndependentCount,
      unloadedTotal: 0,
      unloadedPublicCount: 0,
      unloadedIndependentCount: 0,
    };
  }
  const loadedTurns = new Set<number>(history.loadedTurns);
  for (const item of timeline) {
    loadedTurns.add(item.turn);
  }
  const privateMember = audience.length === 1 ? audience[0]! : null;
  let unloadedPublicCount = 0;
  let unloadedIndependentCount = 0;
  for (const entry of history.turnIndex) {
    if (loadedTurns.has(entry.turn)) continue;
    if (entry.visibility !== "independent" && entry.scope === "public") {
      unloadedPublicCount += 1;
      continue;
    }
    if (
      privateMember !== null &&
      entry.visibility === "independent" &&
      entry.independentReplyMembers?.includes(privateMember)
    ) {
      unloadedIndependentCount += 1;
    }
  }
  const publicCount = loadedPublicCount + unloadedPublicCount;
  const independentCount = loadedIndependentCount + unloadedIndependentCount;
  return {
    total: publicCount + independentCount,
    publicCount,
    independentCount,
    unloadedTotal: unloadedPublicCount + unloadedIndependentCount,
    unloadedPublicCount,
    unloadedIndependentCount,
  };
}

export function discussionInheritedContextCount(
  timeline: DiscussionTimeline,
  history: Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex"> | null | undefined,
  audience: readonly number[] | null,
): number {
  return discussionInheritedContextCounts(timeline, audience, history).total;
}

export function discussionBranchSummaries(
  timeline: DiscussionTimeline,
  members: number,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
) {
  const branches = new Map<string, { audience: number[]; count: number }>();
  if (history && history.turnIndex.length > 0) {
    for (const entry of history.turnIndex) {
      if (entry.scope === "public") continue;
      const audience =
        entry.audience && entry.audience.length > 0
          ? [...entry.audience]
          : entry.scope
              .split(",")
              .map((part) => Number(part))
              .filter((index) => Number.isInteger(index) && index >= 0);
      if (audience.length === 0) continue;
      const branch = branches.get(entry.scope);
      if (branch) branch.count++;
      else branches.set(entry.scope, { audience, count: 1 });
    }
    return [...branches.values()];
  }
  for (const { message } of timeline) {
    const audience = discussionMessageAudience(message, members);
    if (audience === null) continue;
    const scope = audience.join(",");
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
    const audience = discussionMessageAudience(message, memberCount);
    const scope = discussionMessageScopeKey(audience);
    const isIndependent = message.visibility === "independent";
    const questionId = discussionMessageStep(turn);
    const questionText = sourceTextById.get(questionId) ?? discussionQuestionText(message);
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

function parseReplyStepPass(name: string): number {
  const match = /^reply-\d+-(\d+)-\d+$/.exec(name);
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function compareTurnPass(turnA: number, passA: number, turnB: number, passB: number): number {
  return turnA !== turnB ? turnA - turnB : passA - passB;
}

export function discussionMemberSummaries(
  timeline: DiscussionTimeline,
  participants: DiscussionInput["participants"],
  selections: ReadonlyArray<ModelSelection>,
  discussionEnvironmentId: EnvironmentId,
  runActive: boolean,
  options?: {
    readonly memberLatestThreads?: ReadonlyArray<DiscussionMemberLatestThread> | undefined;
    readonly scope?: string | null | undefined;
  },
): DiscussionMemberSummary[] {
  const latestModelRow = timeline.at(-1)?.message.models;
  const latestThreads = options?.memberLatestThreads;
  const filterScope = options?.scope ?? null;
  return participants.map((participant, index) => {
    let running = false;
    let bestStatus: {
      readonly turn: number;
      readonly pass: number;
      readonly status: WorkflowStep["status"];
      readonly fromCompletedPublicOnly: boolean;
    } | null = null;
    let bestThread: {
      readonly turn: number;
      readonly pass: number;
      readonly threadRef: NonNullable<DiscussionMemberSummary["threadRef"]>;
      readonly fromCompletedPublicOnly: boolean;
    } | null = null;

    for (const turnItem of timeline) {
      for (const reply of turnItem.replies) {
        if (reply.member !== index || !reply.step) continue;
        const pass = parseReplyStepPass(reply.name);
        if (runActive && reply.step.status === "running") running = true;
        if (
          bestStatus === null ||
          compareTurnPass(turnItem.turn, pass, bestStatus.turn, bestStatus.pass) >= 0
        ) {
          bestStatus = {
            turn: turnItem.turn,
            pass,
            status: reply.step.status,
            fromCompletedPublicOnly: false,
          };
        }
        if (reply.step.threadId) {
          if (
            bestThread === null ||
            compareTurnPass(turnItem.turn, pass, bestThread.turn, bestThread.pass) >= 0
          ) {
            bestThread = {
              turn: turnItem.turn,
              pass,
              threadRef: {
                environmentId: discussionStepEnvironmentId(
                  reply.step.environmentId,
                  discussionEnvironmentId,
                ),
                threadId: ThreadId.make(reply.step.threadId),
              },
              fromCompletedPublicOnly: false,
            };
          }
        }
      }
    }

    if (latestThreads && latestThreads.length > 0) {
      for (const candidate of latestThreads) {
        if (candidate.member !== index) continue;
        if (filterScope !== null && candidate.scope !== filterScope) continue;
        const candidatePass = candidate.pass ?? 0;
        const statusTurn = candidate.latestStatusTurn ?? candidate.turn;
        const statusPass = candidate.latestStatusPass ?? candidatePass;
        const statusValue = candidate.latestStatus ?? candidate.status;
        const isCompletedPublic = candidate.completedPublic === true;
        if (runActive && (candidate.status === "running" || statusValue === "running")) {
          running = true;
        }
        const statusCmp =
          bestStatus === null
            ? 1
            : compareTurnPass(statusTurn, statusPass, bestStatus.turn, bestStatus.pass);
        if (
          statusCmp > 0 ||
          (statusCmp === 0 && bestStatus?.fromCompletedPublicOnly === true && !isCompletedPublic)
        ) {
          bestStatus = {
            turn: statusTurn,
            pass: statusPass,
            status: statusValue,
            fromCompletedPublicOnly: isCompletedPublic,
          };
        }
        if (candidate.threadId !== null) {
          const threadCmp =
            bestThread === null
              ? 1
              : compareTurnPass(candidate.turn, candidatePass, bestThread.turn, bestThread.pass);
          if (
            threadCmp > 0 ||
            (threadCmp === 0 && bestThread?.fromCompletedPublicOnly === true && !isCompletedPublic)
          ) {
            bestThread = {
              turn: candidate.turn,
              pass: candidatePass,
              threadRef: {
                environmentId: discussionStepEnvironmentId(
                  candidate.environmentId,
                  discussionEnvironmentId,
                ),
                threadId: candidate.threadId,
              },
              fromCompletedPublicOnly: isCompletedPublic,
            };
          }
        }
      }
    }

    const latestStatus = bestStatus?.status ?? null;
    const threadRef = bestThread?.threadRef ?? null;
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
  readonly discussionHistory?:
    | Pick<DiscussionHistoryMeta, "memberLatestThreads">
    | null
    | undefined;
}): DiscussionActiveMemberSummary[] {
  const memberLatestThreads = input.discussionHistory?.memberLatestThreads;
  const overall = discussionMemberSummaries(
    input.allTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
    memberLatestThreads ? { memberLatestThreads } : undefined,
  );
  const scopedTimeline = discussionViewItems(
    input.allTimeline,
    input.audience,
    input.participants.length,
  );
  const activeScope =
    input.audience === null ? "public" : [...input.audience].sort((a, b) => a - b).join(",");
  const scoped = discussionMemberSummaries(
    scopedTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
    memberLatestThreads ? { memberLatestThreads, scope: activeScope } : undefined,
  );
  const isPublicView =
    input.audience === null || input.audience.length >= input.participants.length;
  return overall.map((member, index) => {
    const scopedThreadRef = scoped[index]?.threadRef ?? null;
    return {
      ...member,
      threadRef: isPublicView ? (scopedThreadRef ?? member.threadRef) : scopedThreadRef,
      hasScopedThread: scopedThreadRef !== null,
    };
  });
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
      ? [...members]
          .sort((a, b) => b.name.length - a.name.length)
          .find(({ name }) => {
            const text = answer.trimStart();
            return (
              text.startsWith("@" + name) &&
              (!text[name.length + 1] || /[\s,:，：]/.test(text[name.length + 1]!)) &&
              !hasFollowingNumberedMemberSuffix(name, text.slice(name.length + 1))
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

export function discussionQuestionText(
  { question, materials }: Pick<DiscussionMessage, "question" | "materials">,
  references: "labels" | "links" = "labels",
): string {
  if (!materials?.attachments.length) {
    return references === "links"
      ? question
      : replaceComposerContextReferences(question, (entry) => entry.label);
  }
  const text = stripAttachmentOnlyBootstrapPrompt(question);
  const entries = collectComposerContextReferences(text);
  if (!entries.length) return text;

  const { attachments, context } = materials;
  const attachedContextIds = new Set(
    context?.records.flatMap((record) =>
      (record.kind === "file" || record.kind === "image") &&
      "attachmentId" in record &&
      attachments.some((file) => file.id === record.attachmentId)
        ? [record.contextId]
        : [],
    ),
  );
  let result = "";
  let cursor = 0;
  for (const entry of entries) {
    result += text.slice(cursor, entry.start);
    cursor = entry.end;
    const attached =
      (entry.kind === "file" || entry.kind === "image") &&
      (attachedContextIds.has(entry.contextId) ||
        attachments.some((file) => file.name === entry.label));
    if (!attached) {
      result += references === "links" ? formatComposerContextReference(entry) : entry.label;
      continue;
    }
    if (text[cursor] === " " && (!result || result.endsWith(" "))) cursor++;
    if (cursor === text.length && result.endsWith(" ")) result = result.slice(0, -1);
  }
  return result + text.slice(cursor);
}

export function discussionSources(
  timeline: ReturnType<typeof discussionTimeline>,
  members: DiscussionInput["participants"],
) {
  return timeline.flatMap(({ turn, message, replies }): DiscussionSource[] => {
    const source = discussionSourceFromMessage(
      discussionMessageStep(turn),
      turn,
      message,
      members.length,
    );
    return [
      source,
      ...replies.flatMap(({ name, member, step }) =>
        step?.status === "completed" &&
        typeof step.result === "string" &&
        step.result.trim() &&
        step.result.trim() !== DISCUSSION_PASS
          ? [
              {
                id: name,
                turn,
                scope: source.scope,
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

function discussionSourceFromMessage(
  id: string,
  turn: number,
  message: DiscussionMessage,
  memberCount: number,
): DiscussionSource {
  return {
    id,
    turn,
    scope:
      message.visibility === "independent"
        ? `independent-${turn}`
        : discussionMessageScopeKey(discussionMessageAudience(message, memberCount)),
    author: null,
    text: discussionQuestionText(message),
    files: message.materials?.attachments ?? [],
    context:
      message.materials?.context?.records.filter(
        (record) => record.kind !== "image" && record.kind !== "file",
      ) ?? [],
  };
}

export function discussionResolveReferencedSource(
  id: string,
  byId: ReadonlyMap<string, DiscussionSource>,
  stepByName: ReadonlyMap<string, WorkflowStep>,
  members: DiscussionInput["participants"],
  discussionInput?: DiscussionInput | null | undefined,
): DiscussionSource | null {
  const direct = byId.get(id);
  if (direct !== undefined) return direct;
  if (id === discussionMessageStep(0) && discussionInput?.chat) {
    const turn0Message: DiscussionMessage = {
      ...(discussionInput.runtimeMode !== undefined
        ? { runtimeMode: discussionInput.runtimeMode }
        : {}),
      ...discussionInput.chat,
      question: discussionInput.question,
      models: discussionInput.participants,
    };
    return discussionSourceFromMessage(id, 0, turn0Message, members.length);
  }
  const step = stepByName.get(id);
  if (!step || step.status !== "completed") return null;
  const msgMatch = /^message-(\d+)$/.exec(id);
  if (msgMatch) {
    const decoded = decodeMessage(step.result);
    if (Option.isNone(decoded)) return null;
    return discussionSourceFromMessage(id, Number(msgMatch[1]), decoded.value, members.length);
  }
  const replyMatch = /^reply-(\d+)-\d+-(\d+)$/.exec(id);
  if (
    replyMatch &&
    typeof step.result === "string" &&
    step.result.trim() &&
    step.result.trim() !== DISCUSSION_PASS
  ) {
    const turn = Number(replyMatch[1]);
    const member = Number(replyMatch[2]);
    return {
      id,
      turn,
      scope: "public",
      author: members[member]?.name ?? "",
      text: step.result,
      files: [],
      context: [],
    };
  }
  return null;
}

export function discussionResolveReferencedQuote(
  id: string,
  quotes: ReadonlyMap<
    string,
    { readonly member: number; readonly step?: WorkflowStep | undefined }
  >,
  stepByName: ReadonlyMap<string, WorkflowStep>,
): { readonly member: number; readonly step?: WorkflowStep | undefined } | null {
  const direct = quotes.get(id);
  if (direct !== undefined) return direct;
  const replyMatch = /^reply-\d+-\d+-(\d+)$/.exec(id);
  if (!replyMatch) return null;
  const step = stepByName.get(id);
  if (!step) return null;
  return { member: Number(replyMatch[1]), step };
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
  resolve: M = mSource,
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
  resolve: M = mSource,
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
      replaceComposerContextReferences(
        stripLeadingConversationContextReferences(message.question),
        (entry) => entry.label,
      ),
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
  const scope = discussionMessageScopeKey(
    discussionMessageAudience(input.queued, input.memberCount),
  );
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
  readonly audience?: ReadonlyArray<number> | null | undefined;
  readonly discussionHistory?:
    | Pick<DiscussionHistoryMeta, "memberLatestThreads">
    | null
    | undefined;
}): DiscussionMemberSummary | null {
  const memberLatestThreads = input.discussionHistory?.memberLatestThreads;
  const overall = discussionMemberSummaries(
    input.allTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
    memberLatestThreads ? { memberLatestThreads } : undefined,
  )[input.memberIndex];
  if (!overall) return null;
  const scopedScope =
    input.audience !== undefined ? discussionMessageScopeKey(input.audience) : undefined;
  const scoped = discussionMemberSummaries(
    input.scopedTimeline,
    input.participants,
    input.selections,
    input.discussionEnvironmentId,
    input.runActive,
    memberLatestThreads && scopedScope !== undefined
      ? { memberLatestThreads, scope: scopedScope }
      : undefined,
  )[input.memberIndex];
  const threadRef = scoped?.threadRef ?? null;
  if (threadRef === null) return null;
  return {
    ...overall,
    threadRef,
    status:
      overall.status === "running" || scoped?.status === "running" ? "running" : overall.status,
  };
}

export type DiscussionCompactionProvider =
  | ServerProvider
  | {
      readonly instanceId: ProviderInstanceId;
      readonly driverKind: ProviderDriverKind;
      readonly continuationGroupKey?: string | undefined;
      readonly enabled: boolean;
      readonly status: ServerProviderState;
      readonly isAvailable: boolean;
      readonly models: ReadonlyArray<ServerProviderModel>;
      readonly snapshot: Pick<ServerProvider, "subProviders" | "slashCommands">;
    };

interface NormalizedCompactionProvider {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly continuationGroupKey: string | undefined;
  readonly enabled: boolean;
  readonly status: ServerProviderState;
  readonly isAvailable: boolean;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly subProviders: ServerProvider["subProviders"];
  readonly slashCommands: ServerProvider["slashCommands"];
}

function normalizeCompactionProvider(
  provider: DiscussionCompactionProvider,
): NormalizedCompactionProvider {
  if ("snapshot" in provider) {
    return {
      instanceId: provider.instanceId,
      driverKind: provider.driverKind,
      continuationGroupKey: provider.continuationGroupKey,
      enabled: provider.enabled,
      status: provider.status,
      isAvailable: provider.isAvailable,
      models: provider.models,
      subProviders: provider.snapshot.subProviders,
      slashCommands: provider.snapshot.slashCommands,
    };
  }
  return {
    instanceId: provider.instanceId,
    driverKind: provider.driver,
    continuationGroupKey: provider.continuation?.groupKey,
    enabled: provider.enabled,
    status: provider.status,
    isAvailable: provider.availability !== "unavailable",
    models: provider.models,
    subProviders: provider.subProviders,
    slashCommands: provider.slashCommands,
  };
}

function isCompactionProviderHealthy(entry: NormalizedCompactionProvider): boolean {
  if (!entry.enabled || !entry.isAvailable) return false;
  if (entry.status === "ready") return true;
  if (entry.status !== "warning") return false;
  const usable = new Set(
    entry.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return entry.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

function resolveSelectableCompactionProvider(
  entries: ReadonlyArray<NormalizedCompactionProvider>,
  instanceId: ProviderInstanceId,
): NormalizedCompactionProvider | undefined {
  const requested = entries.find((entry) => entry.instanceId === instanceId);
  if (requested && requested.enabled && requested.isAvailable) {
    return requested;
  }
  return (
    entries.find(isCompactionProviderHealthy) ??
    entries.find((entry) => entry.enabled && entry.isAvailable && entry.status !== "error")
  );
}

export function discussionCompactableMembers(input: {
  readonly members: ReadonlyArray<DiscussionActiveMemberSummary>;
  readonly providers: ReadonlyArray<DiscussionCompactionProvider>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
  readonly idleOnly?: boolean;
}): DiscussionActiveMemberSummary[] {
  const normalizedProviders = input.providers.map(normalizeCompactionProvider);
  const seenThreads = new Set<string>();
  return input.members.filter((member) => {
    if (!member.threadRef) return false;
    if (input.idleOnly && member.status === "running") return false;
    if (!input.operableEnvironments.has(member.threadRef.environmentId)) return false;
    const provider = normalizedProviders.find((item) => item.instanceId === member.instanceId);
    if (!provider) return false;
    const driverProviders = normalizedProviders.filter(
      (candidate) => candidate.driverKind === provider.driverKind,
    );
    const compatibleProviders = provider.continuationGroupKey
      ? driverProviders.filter(
          (candidate) => candidate.continuationGroupKey === provider.continuationGroupKey,
        )
      : driverProviders;
    const selectable = resolveSelectableCompactionProvider(compatibleProviders, member.instanceId);
    if (!selectable?.slashCommands.some((command) => command.name === "compact")) {
      return false;
    }
    const threadKey = `${member.threadRef.environmentId}:${member.threadRef.threadId}`;
    if (seenThreads.has(threadKey)) return false;
    seenThreads.add(threadKey);
    return true;
  });
}

function removeInlineContextReferencePrompt(prompt: string, contextId: string): string {
  const occurrences = collectComposerContextReferences(prompt).filter(
    (candidate) => candidate.contextId === contextId,
  );
  if (occurrences.length === 0) return prompt;
  let result = prompt;
  let cursor = prompt.length;
  for (const occurrence of occurrences.reverse()) {
    let { start, end } = occurrence;
    if (result[end] === " ") end += 1;
    else if (result[start - 1] === " ") start -= 1;
    result = `${result.slice(0, start)}${result.slice(end)}`;
    cursor = start;
  }
  return cursor >= result.length ? result.trimEnd() : result;
}

export function formatDiscussionReplyToQuestion(
  question: string,
  replyTo: Pick<ResponseContextRecord, "contextId" | "citation" | "label" | "subagents"> | null,
): string {
  if (!replyTo) return question;
  const cleanedQuestion = removeInlineContextReferencePrompt(question, replyTo.contextId);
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
  const plain = discussionPlainSummary(source.text);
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

export type SidebarDiscussionLifecycleStatus =
  | "running"
  | "paused"
  | "waiting"
  | "archived"
  | "ended";

export function isDiscussionStepInFlight(
  run: Pick<WorkflowRun, "status"> & {
    readonly detail?: string | null | undefined;
    readonly progress?: WorkflowRun["progress"];
  },
): boolean {
  if (run.status === "running") return true;
  if (run.status !== "waiting") return false;
  const detail = run.detail?.trim() ?? "";
  if (/^(?:agent|sleep|queue)\s+\S/i.test(detail)) {
    return true;
  }
  const activeStep = run.progress?.step;
  if (
    activeStep !== null &&
    activeStep !== undefined &&
    activeStep.status === "running" &&
    activeStep.kind !== "wait" &&
    activeStep.kind !== "ask"
  ) {
    return true;
  }
  return false;
}

export function discussionLifecycleStatus(
  run: Pick<WorkflowRun, "status" | "endedAt" | "tags"> & {
    readonly detail?: string | null | undefined;
    readonly progress?: WorkflowRun["progress"];
  },
): SidebarDiscussionLifecycleStatus {
  if (run.endedAt !== null) return "ended";
  if (isDiscussionArchived(run)) return "archived";
  if (run.status === "paused") return "paused";
  if (isDiscussionStepInFlight(run)) return "running";
  return "waiting";
}

export function partitionSidebarDiscussionGroups(
  discussions: ReadonlyArray<SidebarDiscussionItem>,
): {
  readonly pinned: SidebarDiscussionItem[];
  readonly active: SidebarDiscussionItem[];
  readonly archived: SidebarDiscussionItem[];
} {
  const pinned: SidebarDiscussionItem[] = [];
  const active: SidebarDiscussionItem[] = [];
  const archived: SidebarDiscussionItem[] = [];
  for (const discussion of discussions) {
    if (discussion.run.endedAt !== null || isDiscussionArchived(discussion.run)) {
      archived.push(discussion);
    } else if (isDiscussionPinned(discussion.run)) {
      pinned.push(discussion);
    } else {
      active.push(discussion);
    }
  }
  return { pinned, active, archived };
}

export function visibleArchivedSidebarDiscussions(input: {
  readonly archivedDiscussions: ReadonlyArray<SidebarDiscussionItem>;
  readonly activeDiscussionKey: string | null;
  readonly archivedShelfExpanded: boolean;
}): SidebarDiscussionItem[] {
  if (input.archivedShelfExpanded) return [...input.archivedDiscussions];
  if (input.activeDiscussionKey === null) return [];
  return input.archivedDiscussions.filter(
    (discussion) =>
      sidebarDiscussionKey(discussion.environmentId, discussion.run.runId) ===
      input.activeDiscussionKey,
  );
}

export type SidebarDiscussionMenuId =
  | "open-discussion"
  | "open-run"
  | "add-to-chat"
  | "copy-link"
  | "copy"
  | "copy-id"
  | "copy-path"
  | "pin"
  | "unpin"
  | "rename"
  | "archive"
  | "unarchive"
  | "reopen"
  | "delete";

export interface SidebarDiscussionMenuState {
  readonly status: SidebarDiscussionLifecycleStatus;
  readonly isPinned: boolean;
  readonly canUpdate: boolean;
  readonly confirmsDelete: boolean;
  readonly canReopen?: boolean | undefined;
  readonly canAddToChat?: boolean | undefined;
  readonly fromSearch?: boolean | undefined;
  readonly hasPath?: boolean | undefined;
}

function joinMenuGroups<T extends string>(
  groups: ReadonlyArray<ReadonlyArray<ContextMenuItem<T>>>,
): ReadonlyArray<ContextMenuItem<T>> {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      group.map((item, itemIndex) =>
        index > 0 && itemIndex === 0 ? { ...item, separatorBefore: true } : item,
      ),
    );
}

export function buildSidebarDiscussionMenuItems(
  state: SidebarDiscussionMenuState,
  resolve: M = mSource,
): ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> {
  const navigation: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    { id: "open-discussion", label: resolve(msg("Open discussion")) },
    { id: "open-run", label: resolve(msg("Open run")) },
  ];
  const copyChildren: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    ...(state.hasPath
      ? [{ id: "copy-path" as const, label: resolve(msg({ context: "copy the file path" })`Path`) }]
      : []),
    { id: "copy-id" as const, label: resolve(msg("Discussion ID")) },
  ];
  const copy: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    ...(state.canAddToChat
      ? [{ id: "add-to-chat" as const, label: resolve(msg("Add to chat")) }]
      : []),
    { id: "copy-link", label: resolve(msg("Copy link")) },
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of other things to copy" })`Copy other`),
      children: copyChildren,
    },
  ];
  if (!state.canUpdate) return joinMenuGroups([navigation, copy]);

  const isLegacyEnded = state.status === "ended";
  const isArchived = state.status === "archived";
  const edit: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    ...(!isLegacyEnded
      ? [
          state.isPinned && !isArchived
            ? {
                id: "unpin" as const,
                label: resolve(msg({ context: "verb, unpin the discussion" })`Unpin`),
              }
            : {
                id: "pin" as const,
                label: resolve(msg({ context: "verb, pin the discussion" })`Pin`),
              },
        ]
      : []),
    ...(!state.fromSearch ? [{ id: "rename" as const, label: resolve(msg("Rename…")) }] : []),
  ];

  const lifecycle: ReadonlyArray<ContextMenuItem<SidebarDiscussionMenuId>> = [
    ...(isLegacyEnded
      ? state.canReopen !== false
        ? [
            {
              id: "reopen" as const,
              label: resolve(msg({ context: "verb, reopens an ended discussion" })`Reopen`),
            },
          ]
        : []
      : isArchived
        ? [
            {
              id: "unarchive" as const,
              label: resolve(msg({ context: "verb, unarchives a discussion" })`Unarchive`),
            },
          ]
        : [
            {
              id: "archive" as const,
              label: resolve(msg({ context: "verb, archives a sidebar discussion" })`Archive`),
            },
          ]),
    {
      id: "delete",
      label: state.confirmsDelete
        ? resolve(msg({ context: "verb, delete the discussion" })`Delete…`)
        : resolve(msg({ context: "verb, delete the discussion" })`Delete`),
      destructive: true,
    },
  ];

  return joinMenuGroups([navigation, edit, copy, lifecycle]);
}

const EMPTY_FALLBACK_PROJECTS: ReadonlyArray<never> = [];

// Seeded dev databases or relocated T3 homes can leave a "No project" row whose workspaceRoot
// no longer matches the current server's scratchWorkspaceRoot, leaving `isScratch` unset.
export function isScratchDiscussionProject(
  project: Pick<
    EnvironmentProject,
    "workspaceRoot" | "isScratch" | "title" | "projectIcon" | "repositoryIdentity"
  >,
  scratchWorkspaceRoot: string | null | undefined,
): boolean {
  if (isScratchProject(project, scratchWorkspaceRoot)) return true;
  if (project.repositoryIdentity != null) return false;
  return (
    project.title === SCRATCH_PROJECT_TITLE ||
    (project.projectIcon?.kind === "lucide" && project.projectIcon.name === "message-square-dashed")
  );
}

export interface NewDiscussionProjectOption<
  TProject extends EnvironmentProject = EnvironmentProject,
> {
  readonly key: string;
  readonly projectRef: ScopedProjectRef;
  readonly project: TProject;
  readonly displayName: string;
  readonly iconFallbacks: ReadonlyArray<TProject>;
  readonly environmentLabel: string | null;
}

export type DiscussionProjectGroupLike<TProject extends EnvironmentProject = EnvironmentProject> =
  | { readonly memberProjects: ReadonlyArray<TProject> }
  | { readonly members: ReadonlyArray<{ readonly project: TProject }> };

export interface DiscussionServerConfigLike {
  readonly scratchWorkspaceRoot?: string | null | undefined;
  readonly settings: {
    readonly workflowsEnabled?: boolean | undefined;
  };
}

export function resolveNewDiscussionProjects<
  TProject extends EnvironmentProject = EnvironmentProject,
>(input: {
  readonly projects: ReadonlyArray<TProject>;
  readonly projectGroups?: ReadonlyArray<DiscussionProjectGroupLike<TProject>> | undefined;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, DiscussionServerConfigLike>;
  readonly scopedProjectKeys?: ReadonlySet<string> | null | undefined;
  readonly preferredProjectRef?: ScopedProjectRef | null | undefined;
  readonly projectDisplayNameByKey?: ReadonlyMap<string, string> | undefined;
  readonly projectIconFallbacksByKey?: ReadonlyMap<string, ReadonlyArray<TProject>> | undefined;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string> | undefined;
}): NewDiscussionProjectOption<TProject>[] {
  const orderedProjects: TProject[] = [];
  const seenKeys = new Set<string>();
  const appendProject = (project: TProject) => {
    const key = `${project.environmentId}:${project.id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    orderedProjects.push(project);
  };
  for (const group of input.projectGroups ?? []) {
    if ("memberProjects" in group) {
      for (const member of group.memberProjects) {
        appendProject(member);
      }
    } else {
      for (const member of group.members) {
        appendProject(member.project);
      }
    }
  }
  for (const project of input.projects) {
    appendProject(project);
  }

  const eligible: NewDiscussionProjectOption<TProject>[] = [];
  for (const project of orderedProjects) {
    const serverConfig = input.serverConfigs.get(project.environmentId);
    if (
      project.archivedAt != null ||
      isScratchDiscussionProject(project, serverConfig?.scratchWorkspaceRoot)
    ) {
      continue;
    }
    if (serverConfig?.settings.workflowsEnabled !== true) {
      continue;
    }
    const key = `${project.environmentId}:${project.id}`;
    if (
      input.scopedProjectKeys !== null &&
      input.scopedProjectKeys !== undefined &&
      !input.scopedProjectKeys.has(key)
    ) {
      continue;
    }
    eligible.push({
      key,
      projectRef: scopeProjectRef(project.environmentId, project.id),
      project,
      displayName: input.projectDisplayNameByKey?.get(key) ?? project.title,
      iconFallbacks: input.projectIconFallbacksByKey?.get(key) ?? EMPTY_FALLBACK_PROJECTS,
      environmentLabel: input.environmentLabelById?.get(project.environmentId) ?? null,
    });
  }

  if (input.preferredProjectRef !== null && input.preferredProjectRef !== undefined) {
    const preferredKey = `${input.preferredProjectRef.environmentId}:${input.preferredProjectRef.projectId}`;
    const preferredIndex = eligible.findIndex((option) => option.key === preferredKey);
    if (preferredIndex > 0) {
      const [preferred] = eligible.splice(preferredIndex, 1);
      if (preferred) eligible.unshift(preferred);
    }
  }

  return eligible;
}

export const DISCUSSION_MEMBER_ACCENTS = [
  "#0096af",
  "#8a70dd",
  "#009f6e",
  "#b87501",
  "#b261be",
  "#7079e4",
] as const;

export function discussionMemberColorSlot(memberIndex: number): number {
  if (!Number.isFinite(memberIndex)) return 0;
  const count = DISCUSSION_MEMBER_ACCENTS.length;
  return ((Math.trunc(memberIndex) % count) + count) % count;
}

export function discussionMemberAccent(memberIndex: number): string {
  return DISCUSSION_MEMBER_ACCENTS[discussionMemberColorSlot(memberIndex)]!;
}

export const DISCUSSION_MEMBER_MENTION_SCHEME = "t3-discussion-member:";

export function formatDiscussionMemberMentionHref(memberIndex: number): string {
  return `${DISCUSSION_MEMBER_MENTION_SCHEME}${memberIndex}`;
}

export function parseDiscussionMemberMentionHref(href: string): number | null {
  if (!href.startsWith(DISCUSSION_MEMBER_MENTION_SCHEME)) return null;
  const raw = href.slice(DISCUSSION_MEMBER_MENTION_SCHEME.length);
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export interface DiscussionMemberMentionMatch {
  readonly start: number;
  readonly end: number;
  readonly memberIndex: number;
  readonly raw: string;
}

interface DiscussionMentionCandidate {
  readonly name: string;
  readonly lower: string;
  readonly index: number;
}

const MENTION_PRECEDING_DISALLOWED = /[A-Za-z0-9._+-]/;
const MENTION_TRAILING_WORD_CHAR = /[A-Za-z0-9_-]/;
const MENTION_MARKDOWN_BLANK_LINE_AT = /(?:\r\n|\n|\r)[ \t]*(?:\r\n|\n|\r)/y;
const MENTION_MARKDOWN_ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const MENTION_MARKDOWN_BARE_URL_AT = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+/iy;
const MENTION_BLOCK_MATH_LINE_PREFIX =
  /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)*[ \t]*$/;
const EMPTY_REFERENCE_LABELS: ReadonlySet<string> = new Set();

function prepareDiscussionMentionCandidates(
  members: ReadonlyArray<{ readonly name: string }>,
): DiscussionMentionCandidate[] {
  const candidates: DiscussionMentionCandidate[] = [];
  for (let index = 0; index < members.length; index += 1) {
    const name = members[index]?.name.trim() ?? "";
    if (name.length === 0) continue;
    candidates.push({ name, lower: name.toLowerCase(), index });
  }
  candidates.sort(
    (left, right) => right.name.length - left.name.length || left.index - right.index,
  );
  return candidates;
}

function hasValidMentionTrailingBoundary(
  text: string,
  end: number,
  candidateName: string,
): boolean {
  const next = text[end];
  if (next !== undefined) {
    if (MENTION_TRAILING_WORD_CHAR.test(next)) return false;
    // Reject domain/member extensions (`@codex.com`) while still matching sentence-ending `@Codex.`.
    if (next === "." && end + 1 < text.length && MENTION_TRAILING_WORD_CHAR.test(text[end + 1]!)) {
      return false;
    }
  }
  return !hasFollowingNumberedMemberSuffix(candidateName, text.slice(end));
}

function findDiscussionMemberMentionsInRange(
  text: string,
  candidates: ReadonlyArray<DiscussionMentionCandidate>,
  rangeStart: number,
  rangeEnd: number,
): DiscussionMemberMentionMatch[] {
  const matches: DiscussionMemberMentionMatch[] = [];
  let cursor = rangeStart;
  while (cursor < rangeEnd) {
    const at = text.indexOf("@", cursor);
    if (at < 0 || at >= rangeEnd) break;
    if (at > 0 && MENTION_PRECEDING_DISALLOWED.test(text[at - 1]!)) {
      cursor = at + 1;
      continue;
    }
    let matched: DiscussionMemberMentionMatch | null = null;
    for (const candidate of candidates) {
      const end = at + 1 + candidate.name.length;
      if (end > rangeEnd) continue;
      if (text.slice(at + 1, end).toLowerCase() !== candidate.lower) continue;
      if (!hasValidMentionTrailingBoundary(text, end, candidate.name)) continue;
      matched = {
        start: at,
        end,
        memberIndex: candidate.index,
        raw: text.slice(at, end),
      };
      break;
    }
    if (matched !== null) {
      matches.push(matched);
      cursor = matched.end;
    } else {
      cursor = at + 1;
    }
  }
  return matches;
}

export function findDiscussionMemberMentions(
  text: string,
  members: ReadonlyArray<{ readonly name: string }>,
): Array<DiscussionMemberMentionMatch> {
  if (!text.includes("@") || members.length === 0) return [];
  const candidates = prepareDiscussionMentionCandidates(members);
  if (candidates.length === 0) return [];
  return findDiscussionMemberMentionsInRange(text, candidates, 0, text.length);
}

interface TextRange {
  readonly start: number;
  readonly end: number;
}

interface MarkdownLineSpan {
  readonly start: number;
  readonly end: number;
  readonly nextPos: number;
}

function normalizeMentionReferenceLabel(label: string): string {
  const unquoted =
    label.includes("\n") || label.includes("\r")
      ? label.replace(/(?:\r\n|\n|\r)(?:[ \t]*>[ \t]?)+/g, " ")
      : label;
  return normalizeReferenceLabel(unquoted);
}

function isBlockMathRange(
  markdown: string,
  range: {
    readonly start: number;
    readonly end: number;
    readonly source: string;
    readonly display: boolean;
  },
): boolean {
  if (!range.display) return false;
  if (range.source.startsWith("\\[") && !/[\r\n]/.test(range.source)) return false;
  let lineStart = range.start;
  while (lineStart > 0 && markdown[lineStart - 1] !== "\n" && markdown[lineStart - 1] !== "\r") {
    lineStart -= 1;
  }
  if (!MENTION_BLOCK_MATH_LINE_PREFIX.test(markdown.slice(lineStart, range.start))) {
    return false;
  }
  let lineEnd = range.end;
  while (lineEnd < markdown.length && markdown[lineEnd] !== "\n" && markdown[lineEnd] !== "\r") {
    if (markdown[lineEnd] !== " " && markdown[lineEnd] !== "\t") return false;
    lineEnd += 1;
  }
  return true;
}

function collectMentionMarkdownBlocks(
  markdown: string,
  blockMathRanges: ReadonlyArray<TextRange>,
): {
  readonly excludedRanges: TextRange[];
  readonly referenceLabels: ReadonlySet<string>;
} {
  const lineSpans: MarkdownLineSpan[] = [];
  const expandedLines: string[] = [];
  for (let pos = 0; pos < markdown.length;) {
    const start = pos;
    let end = pos;
    while (end < markdown.length && markdown[end] !== "\n" && markdown[end] !== "\r") {
      end += 1;
    }
    const nextPos =
      end < markdown.length
        ? markdown[end] === "\r" && markdown[end + 1] === "\n"
          ? end + 2
          : end + 1
        : end;
    lineSpans.push({ start, end, nextPos });
    expandedLines.push(expandMarkdownTabs(markdown.slice(start, end)));
    pos = nextPos;
  }

  const excludedRanges: TextRange[] = [];
  const referenceLabels = new Set<string>();
  const containers: MarkdownBlockContainer[] = [];
  let fence: {
    readonly start: number;
    readonly char: "`" | "~";
    readonly length: number;
    readonly containerDepth: number;
  } | null = null;
  let htmlComment: {
    readonly start: number;
    readonly containerDepth: number;
  } | null = null;
  let inParagraph = false;
  let blockMathIdx = 0;
  let lastAddedBlockMath: TextRange | null = null;

  for (let lineIndex = 0; lineIndex < lineSpans.length; lineIndex += 1) {
    const span = lineSpans[lineIndex]!;
    const source = expandedLines[lineIndex]!;

    if (htmlComment !== null) {
      const { position, matched } = matchMarkdownBlockContainers(
        source,
        containers,
        htmlComment.containerDepth,
      );
      if (matched === htmlComment.containerDepth) {
        if (source.slice(position).includes("-->")) {
          excludedRanges.push({ start: htmlComment.start, end: span.nextPos });
          htmlComment = null;
        }
        continue;
      }
      excludedRanges.push({ start: htmlComment.start, end: span.start });
      htmlComment = null;
      containers.length = matched;
      inParagraph = false;
    }

    if (fence !== null) {
      const { position, matched } = matchMarkdownBlockContainers(
        source,
        containers,
        fence.containerDepth,
      );
      if (matched === fence.containerDepth) {
        const remainder = source.slice(position);
        let indent = 0;
        while (remainder[indent] === " ") indent += 1;
        const trimmed = remainder.slice(indent);
        const closer = indent <= 3 ? FENCE_CLOSER_LINE.exec(trimmed)?.[1] : undefined;
        if (closer && closer[0] === fence.char && closer.length >= fence.length) {
          excludedRanges.push({ start: fence.start, end: span.nextPos });
          fence = null;
        }
        continue;
      }
      excludedRanges.push({ start: fence.start, end: span.start });
      fence = null;
      containers.length = matched;
      inParagraph = false;
    }

    while (
      blockMathIdx < blockMathRanges.length &&
      blockMathRanges[blockMathIdx]!.end <= span.start
    ) {
      blockMathIdx += 1;
    }
    const activeBlockMath = blockMathRanges[blockMathIdx];
    if (
      activeBlockMath !== undefined &&
      activeBlockMath.start <= span.end &&
      span.start < activeBlockMath.end
    ) {
      if (lastAddedBlockMath !== activeBlockMath) {
        excludedRanges.push(activeBlockMath);
        lastAddedBlockMath = activeBlockMath;
      }
      if (containers.length > 0) {
        containers.length = matchMarkdownBlockContainers(source, containers).matched;
      }
      inParagraph = false;
      continue;
    }

    const { position: initialPosition, matched } = matchMarkdownBlockContainers(source, containers);
    let position = initialPosition;
    let indent = 0;
    while (source[position + indent] === " ") indent += 1;
    let content = source.slice(position + indent);

    if (matched < containers.length) {
      const exitsList = containers[matched]?.kind === "list";
      const canContinueParagraph =
        inParagraph &&
        content.length > 0 &&
        (indent >= 4 ||
          (!PARAGRAPH_INTERRUPTION_LINE.test(content) &&
            !(exitsList && LIST_ITEM_PREFIX.test(content))));
      if (canContinueParagraph) {
        continue;
      }
      inParagraph = false;
      containers.length = matched;
    }

    let handled = false;
    for (;;) {
      if (content.length === 0) {
        inParagraph = false;
        handled = true;
        break;
      }

      if (indent >= 4 && !inParagraph) {
        handled = true;
        break;
      }

      if (indent <= 3 && content.startsWith(">")) {
        inParagraph = false;
        containers.push({ kind: "blockquote", alertEligible: false });
        position += indent + 1;
        if (source[position] === " ") position += 1;
        indent = 0;
        while (source[position + indent] === " ") indent += 1;
        content = source.slice(position + indent);
        continue;
      }

      if (indent <= 3) {
        const fenceMatch = FENCE_OPENER_LINE.exec(content);
        if (fenceMatch) {
          const marker = fenceMatch[1]!;
          const info = fenceMatch[2] ?? "";
          if (!(marker[0] === "`" && info.includes("`"))) {
            inParagraph = false;
            fence = {
              start: span.start,
              char: marker[0] as "`" | "~",
              length: marker.length,
              containerDepth: containers.length,
            };
            handled = true;
            break;
          }
        }

        if (content.startsWith("<!--")) {
          inParagraph = false;
          if (content.includes("-->")) {
            excludedRanges.push({ start: span.start, end: span.nextPos });
          } else {
            htmlComment = {
              start: span.start,
              containerDepth: containers.length,
            };
          }
          handled = true;
          break;
        }

        const footnoteMatch = FOOTNOTE_DEFINITION_LINE.exec(content);
        if (footnoteMatch) {
          inParagraph = false;
          containers.push({ kind: "footnote", indent: 4 });
          inParagraph = content.slice(footnoteMatch[0].length).trim().length > 0;
          handled = true;
          break;
        }

        const listMatch = LIST_ITEM_PREFIX.exec(content);
        if (listMatch) {
          const orderedNumber = listMatch[2] !== undefined ? Number(listMatch[2]) : undefined;
          const emptyItem = listMatch[0].length === content.length;
          const canStartList =
            !inParagraph || (!emptyItem && (orderedNumber === undefined || orderedNumber === 1));
          if (canStartList) {
            inParagraph = false;
            const padding = listMatch[3]!.length;
            const markerWidth =
              listMatch[0].length - padding + (emptyItem || padding > 4 ? 1 : padding);
            containers.push({ kind: "list", indent: indent + markerWidth });
            position += indent + markerWidth;
            indent = 0;
            while (source[position + indent] === " ") indent += 1;
            content = source.slice(position + indent);
            continue;
          }
        }
      }

      break;
    }
    if (handled) continue;

    if (indent <= 3 && inParagraph && SETEXT_UNDERLINE_LINE.test(content)) {
      inParagraph = false;
      continue;
    }

    if (indent <= 3 && THEMATIC_BREAK_LINE.test(content)) {
      inParagraph = false;
      continue;
    }

    if (indent <= 3 && !inParagraph) {
      const linkDef = consumeLinkReferenceDefinition(expandedLines, lineIndex, content, containers);
      if (linkDef !== null) {
        referenceLabels.add(normalizeReferenceLabel(linkDef.label));
        excludedRanges.push({
          start: span.start,
          end: lineSpans[linkDef.endIndex]!.nextPos,
        });
        lineIndex = linkDef.endIndex;
        continue;
      }
    }

    if (indent <= 3 && ATX_HEADING_PREFIX.test(content)) {
      inParagraph = false;
      continue;
    }

    inParagraph = true;
  }

  if (htmlComment !== null) {
    excludedRanges.push({ start: htmlComment.start, end: markdown.length });
  }
  if (fence !== null) {
    excludedRanges.push({ start: fence.start, end: markdown.length });
  }

  return { excludedRanges, referenceLabels };
}

function findInlineCodeSpanEnd(
  markdown: string,
  openEnd: number,
  tickCount: number,
  chunkEnd: number,
): number {
  let pos = openEnd;
  while (pos < chunkEnd) {
    const ch = markdown[pos]!;
    if (ch === "\n" || ch === "\r") {
      MENTION_MARKDOWN_BLANK_LINE_AT.lastIndex = pos;
      const blankMatch = MENTION_MARKDOWN_BLANK_LINE_AT.exec(markdown);
      if (blankMatch && blankMatch.index + blankMatch[0].length <= chunkEnd) {
        return -1;
      }
      pos += 1;
      continue;
    }
    if (ch === "`") {
      let runEnd = pos + 1;
      while (runEnd < chunkEnd && markdown[runEnd] === "`") runEnd += 1;
      if (runEnd - pos === tickCount) return runEnd;
      pos = runEnd;
      continue;
    }
    pos += 1;
  }
  return -1;
}

function collectInlineProtectedRanges(
  markdown: string,
  chunkStart: number,
  chunkEnd: number,
  scanLinkDestination: ReturnType<typeof markdownLinkDestinationScanner> | null,
  referenceLabels: ReadonlySet<string>,
  mathRanges: ReadonlyArray<TextRange>,
): TextRange[] {
  const protectedRanges: TextRange[] = [];
  const openers: Array<{
    readonly index: number;
    readonly labelStart: number;
    readonly image: boolean;
    readonly linkGeneration: number;
  }> = [];
  const scanLinks = scanLinkDestination !== null || referenceLabels.size > 0;
  let linkGeneration = 0;
  let mathIndex = 0;
  while (mathIndex < mathRanges.length && mathRanges[mathIndex]!.end <= chunkStart) {
    mathIndex += 1;
  }

  for (let index = chunkStart; index < chunkEnd;) {
    while (mathIndex < mathRanges.length && mathRanges[mathIndex]!.end <= index) {
      mathIndex += 1;
    }
    const nextMath = mathRanges[mathIndex];
    if (nextMath !== undefined && index >= nextMath.start) {
      const end = Math.min(nextMath.end, chunkEnd);
      protectedRanges.push({ start: index, end });
      index = end;
      continue;
    }

    const ch = markdown[index]!;

    if (ch === "\n" || ch === "\r") {
      MENTION_MARKDOWN_BLANK_LINE_AT.lastIndex = index;
      const blankMatch = MENTION_MARKDOWN_BLANK_LINE_AT.exec(markdown);
      if (blankMatch && blankMatch.index + blankMatch[0].length <= chunkEnd) {
        openers.length = 0;
        index = blankMatch.index + blankMatch[0].length;
        continue;
      }
      index += 1;
      continue;
    }

    if (
      ch === "\\" &&
      index + 1 < chunkEnd &&
      MENTION_MARKDOWN_ASCII_PUNCT.test(markdown[index + 1]!)
    ) {
      if (markdown[index + 1] === "@") {
        protectedRanges.push({ start: index, end: index + 2 });
      }
      index += 2;
      continue;
    }

    if (ch === "`") {
      let openEnd = index + 1;
      while (openEnd < chunkEnd && markdown[openEnd] === "`") openEnd += 1;
      const closeEnd = findInlineCodeSpanEnd(markdown, openEnd, openEnd - index, chunkEnd);
      if (closeEnd >= 0) {
        protectedRanges.push({ start: index, end: closeEnd });
        index = closeEnd;
      } else {
        index = openEnd;
      }
      continue;
    }

    if (ch === "<") {
      URI_AUTOLINK_AT.lastIndex = index;
      const uriMatch = URI_AUTOLINK_AT.exec(markdown);
      if (uriMatch && uriMatch.index + uriMatch[0].length <= chunkEnd) {
        const end = uriMatch.index + uriMatch[0].length;
        protectedRanges.push({ start: index, end });
        index = end;
        continue;
      }
      EMAIL_AUTOLINK_AT.lastIndex = index;
      const emailMatch = EMAIL_AUTOLINK_AT.exec(markdown);
      if (emailMatch && emailMatch.index + emailMatch[0].length <= chunkEnd) {
        const end = emailMatch.index + emailMatch[0].length;
        protectedRanges.push({ start: index, end });
        index = end;
        continue;
      }
      const htmlToken = scanHtmlTagAt(markdown, index, false);
      if (htmlToken && htmlToken.end <= chunkEnd) {
        protectedRanges.push({ start: index, end: htmlToken.end });
        index = htmlToken.end;
        continue;
      }
      index += 1;
      continue;
    }

    if (
      (ch === "h" || ch === "H") &&
      (index === chunkStart || !/[A-Za-z0-9]/.test(markdown[index - 1]!))
    ) {
      MENTION_MARKDOWN_BARE_URL_AT.lastIndex = index;
      const urlMatch = MENTION_MARKDOWN_BARE_URL_AT.exec(markdown);
      if (urlMatch && urlMatch.index + urlMatch[0].length <= chunkEnd) {
        const end = urlMatch.index + urlMatch[0].length;
        protectedRanges.push({ start: index, end });
        index = end;
        continue;
      }
    }

    if (scanLinks) {
      if (ch === "!" && index + 1 < chunkEnd && markdown[index + 1] === "[") {
        openers.push({ index, labelStart: index + 2, image: true, linkGeneration });
        index += 2;
        continue;
      }
      if (ch === "[") {
        openers.push({ index, labelStart: index + 1, image: false, linkGeneration });
        index += 1;
        continue;
      }
      if (ch === "]") {
        const opener = openers.pop();
        if (opener !== undefined && (opener.image || opener.linkGeneration === linkGeneration)) {
          let linkEnd: number | null = null;
          if (scanLinkDestination !== null && index + 1 < chunkEnd && markdown[index + 1] === "(") {
            const dest = scanLinkDestination(index + 1);
            if (dest !== null && dest.end <= chunkEnd) {
              linkEnd = dest.end;
            }
          }
          if (linkEnd === null && referenceLabels.size > 0) {
            if (index + 1 < chunkEnd && markdown[index + 1] === "[") {
              const refClose = scanReferenceLinkLabelEnd(markdown, index + 1, chunkEnd);
              if (refClose !== null) {
                const refRaw = markdown.slice(index + 2, refClose);
                const lookupRaw =
                  refRaw.length === 0
                    ? index - opener.labelStart <= 999
                      ? markdown.slice(opener.labelStart, index)
                      : null
                    : refRaw;
                if (
                  lookupRaw !== null &&
                  referenceLabels.has(normalizeMentionReferenceLabel(lookupRaw))
                ) {
                  linkEnd = refClose + 1;
                }
              }
            } else if (
              index - opener.labelStart <= 999 &&
              referenceLabels.has(
                normalizeMentionReferenceLabel(markdown.slice(opener.labelStart, index)),
              )
            ) {
              linkEnd = index + 1;
            }
          }
          if (linkEnd !== null) {
            if (!opener.image) linkGeneration += 1;
            while (
              protectedRanges.length > 0 &&
              protectedRanges[protectedRanges.length - 1]!.start >= opener.index
            ) {
              protectedRanges.pop();
            }
            protectedRanges.push({ start: opener.index, end: linkEnd });
            index = linkEnd;
            continue;
          }
        }
        index += 1;
        continue;
      }
    }

    index += 1;
  }

  return protectedRanges;
}

function escapeMentionMarkdownLabel(raw: string): string {
  return raw.replace(/[\\[\]]/g, "\\$&");
}

export function annotateDiscussionMemberMentionsMarkdown(
  markdown: string,
  members: ReadonlyArray<{ readonly name: string }>,
): string {
  if (!markdown.includes("@") || members.length === 0) return markdown;
  const candidates = prepareDiscussionMentionCandidates(members);
  if (candidates.length === 0) return markdown;

  const blockMathRanges: TextRange[] = [];
  const inlineMathRanges: TextRange[] = [];
  for (const range of markdownMathRanges(markdown)) {
    if (isBlockMathRange(markdown, range)) {
      blockMathRanges.push({ start: range.start, end: range.end });
    } else {
      inlineMathRanges.push({ start: range.start, end: range.end });
    }
  }

  const needsBlockScan =
    markdown.includes("```") ||
    markdown.includes("~~~") ||
    markdown.includes("]:") ||
    markdown.includes("<!--");
  const { excludedRanges, referenceLabels } = needsBlockScan
    ? collectMentionMarkdownBlocks(markdown, blockMathRanges)
    : { excludedRanges: blockMathRanges, referenceLabels: EMPTY_REFERENCE_LABELS };

  const scanLinkDestination = markdown.includes("](")
    ? markdownLinkDestinationScanner(markdown)
    : null;
  const hasInlineSyntax =
    markdown.includes("`") ||
    markdown.includes("<") ||
    scanLinkDestination !== null ||
    referenceLabels.size > 0 ||
    inlineMathRanges.length > 0 ||
    markdown.includes("\\") ||
    markdown.includes("://");

  const replacements: DiscussionMemberMentionMatch[] = [];
  let chunkStart = 0;

  const processUnfencedChunk = (start: number, end: number) => {
    if (start >= end) return;
    const firstAt = markdown.indexOf("@", start);
    if (firstAt < 0 || firstAt >= end) return;
    const protectedRanges = hasInlineSyntax
      ? collectInlineProtectedRanges(
          markdown,
          start,
          end,
          scanLinkDestination,
          referenceLabels,
          inlineMathRanges,
        )
      : [];
    let gapStart = start;
    for (const range of protectedRanges) {
      if (range.start > gapStart) {
        replacements.push(
          ...findDiscussionMemberMentionsInRange(markdown, candidates, gapStart, range.start),
        );
      }
      gapStart = range.end;
    }
    if (gapStart < end) {
      replacements.push(
        ...findDiscussionMemberMentionsInRange(markdown, candidates, gapStart, end),
      );
    }
  };

  for (const excluded of excludedRanges) {
    processUnfencedChunk(chunkStart, excluded.start);
    chunkStart = excluded.end;
  }
  processUnfencedChunk(chunkStart, markdown.length);

  if (replacements.length === 0) return markdown;

  let out = "";
  let cursor = 0;
  for (const match of replacements) {
    out += markdown.slice(cursor, match.start);
    out += `[${escapeMentionMarkdownLabel(match.raw)}](${formatDiscussionMemberMentionHref(match.memberIndex)})`;
    cursor = match.end;
  }
  return out + markdown.slice(cursor);
}

export function isDiscussionPublicTurn(
  message: DiscussionMessage,
  participantCount: number,
): boolean {
  const turnMemberCount = discussionMessageMemberCount(message, participantCount);
  return message.visibility === "public" && discussionScope(message, turnMemberCount) === "public";
}

export interface DiscussionMemberMemoryEligibility {
  readonly member: number;
  readonly eligible: boolean;
  readonly latestPublicTurn: number | null;
  readonly latestPublicPass: number | null;
  readonly latestPublicStepName: string | null;
  readonly threadId: ThreadId | null;
  readonly turnId: string | null;
}

/**
 * Resolves per-member public-trunk memory inheritance eligibility by scanning strict public turns'
 * completed `reply-<turn>-<pass>-<member>` steps (including `[[PASS]]` follow-up replies, and
 * excluding private, group, independent, running, and failed steps).
 */
export function resolveDiscussionMemberMemoryEligibility(
  input: DiscussionInput,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "threadId" | "turnId" | "result">>,
  options?: {
    readonly throughTurn?: number | null | undefined;
    readonly memberMemoryThreads?: ReadonlyArray<DiscussionMemberLatestThread> | null | undefined;
    readonly discussionHistory?:
      | Pick<DiscussionHistoryMeta, "memberLatestThreads" | "memberMemoryThreads">
      | null
      | undefined;
  },
): ReadonlyMap<number, DiscussionMemberMemoryEligibility> {
  const roster = resolveDiscussionRoster(input.participants, steps);
  const results = new Map<number, DiscussionMemberMemoryEligibility>();
  for (let member = 0; member < roster.participants.length; member += 1) {
    results.set(member, {
      member,
      eligible: false,
      latestPublicTurn: null,
      latestPublicPass: null,
      latestPublicStepName: null,
      threadId: null,
      turnId: null,
    });
  }
  if (input.mode !== "chat" || !input.chat) {
    return results;
  }

  const messagesByTurn = new Map<number, DiscussionMessage>();
  messagesByTurn.set(0, {
    ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
    ...input.chat,
    question: input.question,
    models: input.participants,
  });
  for (const step of steps) {
    if (step.status !== "completed") continue;
    const match = /^message-(\d+)$/.exec(step.name);
    if (!match) continue;
    const turn = Number(match[1]);
    if (!Number.isSafeInteger(turn) || turn === 0) continue;
    const decoded = decodeMessage(step.result);
    if (Option.isSome(decoded)) messagesByTurn.set(turn, decoded.value);
  }

  const publicTurns = new Set<number>();
  const throughTurn = options?.throughTurn;
  for (const [turn, message] of messagesByTurn) {
    if (throughTurn !== undefined && throughTurn !== null && turn > throughTurn) continue;
    if (isDiscussionPublicTurn(message, roster.participants.length)) {
      publicTurns.add(turn);
    }
  }

  for (const step of steps) {
    if (step.status !== "completed" || step.threadId === null || !step.threadId.trim()) continue;
    const match = /^reply-(\d+)-(\d+)-(\d+)$/.exec(step.name);
    if (!match) continue;
    const turn = Number(match[1]);
    const pass = Number(match[2]);
    const member = Number(match[3]);
    if (
      !Number.isSafeInteger(turn) ||
      !Number.isSafeInteger(pass) ||
      !Number.isSafeInteger(member) ||
      !publicTurns.has(turn)
    ) {
      continue;
    }
    const existing = results.get(member);
    if (
      existing !== undefined &&
      existing.eligible &&
      existing.latestPublicTurn !== null &&
      existing.latestPublicPass !== null &&
      (turn < existing.latestPublicTurn ||
        (turn === existing.latestPublicTurn && pass < existing.latestPublicPass))
    ) {
      continue;
    }
    results.set(member, {
      member,
      eligible: true,
      latestPublicTurn: turn,
      latestPublicPass: pass,
      latestPublicStepName: step.name,
      threadId: ThreadId.make(step.threadId),
      turnId: step.turnId?.trim() ? step.turnId : null,
    });
  }

  const applyMemoryEntries = (
    entries: ReadonlyArray<DiscussionMemberLatestThread> | null | undefined,
    requireCompletedPublicFlag: boolean,
  ) => {
    if (!entries || entries.length === 0) return;
    for (const entry of entries) {
      if (entry.threadId === null) continue;
      if (requireCompletedPublicFlag && entry.completedPublic !== true) continue;
      if (!requireCompletedPublicFlag && entry.completedPublic === false) continue;
      if (throughTurn !== undefined && throughTurn !== null && entry.turn > throughTurn) continue;
      const existing = results.get(entry.member);
      if (existing === undefined) continue;
      const entryPass = entry.pass ?? 0;
      if (
        existing.eligible &&
        existing.latestPublicTurn !== null &&
        compareTurnPass(
          entry.turn,
          entryPass,
          existing.latestPublicTurn,
          existing.latestPublicPass ?? 0,
        ) <= 0
      ) {
        continue;
      }
      results.set(entry.member, {
        member: entry.member,
        eligible: true,
        latestPublicTurn: entry.turn,
        latestPublicPass: entry.pass ?? null,
        latestPublicStepName:
          entry.pass !== undefined
            ? discussionReplyStep(entry.turn, entry.pass, entry.member)
            : null,
        threadId: entry.threadId,
        turnId: entry.turnId?.trim() ? entry.turnId : null,
      });
    }
  };

  applyMemoryEntries(options?.discussionHistory?.memberLatestThreads, true);
  applyMemoryEntries(options?.discussionHistory?.memberMemoryThreads, false);
  applyMemoryEntries(options?.memberMemoryThreads, false);

  return results;
}

export const MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS = 6_000;
const DISCUSSION_SUMMARY_TRUNCATION_SUFFIX = "\n...[truncated]";
const LEADING_SWARM_COMMAND = /^\s*\/swarm(?:\s+|$)/i;

export type DiscussionImplementationMode = "new" | "continue";

export function canUseDiscussionSwarmToggle(
  driverKind: ProviderDriverKind | string | null | undefined,
  mode: DiscussionImplementationMode,
): boolean {
  return driverKind === "antigravity" && mode === "new";
}

export function stripLeadingDiscussionSwarmCommand(text: string): string {
  let rest = text;
  while (LEADING_SWARM_COMMAND.test(rest)) {
    rest = rest.replace(LEADING_SWARM_COMMAND, "");
  }
  return rest;
}

function truncateDiscussionImplementationSummary(summary: string): string {
  if (summary.length <= MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS) return summary;
  let end =
    MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS - DISCUSSION_SUMMARY_TRUNCATION_SUFFIX.length;
  const prevCode = summary.charCodeAt(end - 1);
  if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) {
    end -= 1;
  }
  return `${summary.slice(0, end).trimEnd()}${DISCUSSION_SUMMARY_TRUNCATION_SUFFIX}`;
}

export interface BuildDiscussionImplementationPromptInput {
  readonly mode: DiscussionImplementationMode;
  readonly handoffReferences?:
    | ReadonlyArray<DiscussionContextRecord | ThreadContextRecord>
    | undefined;
  readonly brief: string;
  readonly summaryMarkdown?: string | null | undefined;
  readonly discussionRef: DiscussionLinkRef;
  readonly discussionTitle: string;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
  readonly useSwarm?: boolean | undefined;
}

export interface BuiltDiscussionImplementationPrompt {
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly records: ReadonlyArray<DiscussionContextRecord | ThreadContextRecord>;
  readonly usedSwarm: boolean;
}

export function buildDiscussionImplementationPrompt(
  input: BuildDiscussionImplementationPromptInput,
): BuiltDiscussionImplementationPrompt {
  const cleanedBrief = stripLeadingDiscussionSwarmCommand(input.brief).trim();
  const usedSwarm =
    canUseDiscussionSwarmToggle(input.driverKind, input.mode) && input.useSwarm === true;

  if (input.mode === "continue") {
    return {
      text: cleanedBrief,
      context: undefined,
      records: [],
      usedSwarm: false,
    };
  }

  const record = discussionContextRecord(input.discussionRef, input.discussionTitle);
  const records = discussionImplementationReferences(record, input.handoffReferences);
  const rawSummary = input.summaryMarkdown?.trim() ?? "";
  const truncatedSummary = rawSummary ? truncateDiscussionImplementationSummary(rawSummary) : "";
  const alreadyIncludesSummary =
    truncatedSummary.length > 0 &&
    (cleanedBrief.includes(truncatedSummary) || cleanedBrief.includes(rawSummary));

  const parts: string[] = [];
  if (cleanedBrief.length > 0) parts.push(cleanedBrief);
  if (truncatedSummary.length > 0 && !alreadyIncludesSummary) parts.push(truncatedSummary);

  const combined = parts.join("\n\n");
  const tokens = missingDiscussionReferenceTokens(combined, records);
  if (tokens) parts.push(tokens);

  const body = parts.join("\n\n");
  const text = usedSwarm ? (body ? `/swarm ${body}` : "/swarm") : body;
  return {
    text,
    context: { version: 1, records },
    records,
    usedSwarm,
  };
}

export interface BuildDiscussionReviewDefaultPromptInput {
  readonly implementerLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly dirty?: boolean | undefined;
}

export function buildDiscussionReviewDefaultPrompt(
  input: BuildDiscussionReviewDefaultPromptInput,
  resolve: M = mSource,
): string {
  const implementer = input.implementerLabel?.trim();
  const branch = input.branch?.trim();
  if (implementer && branch) {
    return input.dirty
      ? resolve(
          msg`Review ${{ implementer }}'s implementation on ${{ branch }} (including uncommitted changes). Check correctness, edge cases, regressions, and alignment with our discussion.`,
        )
      : resolve(
          msg`Review ${{ implementer }}'s implementation on ${{ branch }}. Check correctness, edge cases, regressions, and alignment with our discussion.`,
        );
  }
  if (implementer) {
    return input.dirty
      ? resolve(
          msg`Review ${{ implementer }}'s implementation (including uncommitted changes). Check correctness, edge cases, regressions, and alignment with our discussion.`,
        )
      : resolve(
          msg`Review ${{ implementer }}'s implementation. Check correctness, edge cases, regressions, and alignment with our discussion.`,
        );
  }
  if (branch) {
    return input.dirty
      ? resolve(
          msg`Review the implementation on ${{ branch }} (including uncommitted changes). Check correctness, edge cases, regressions, and alignment with our discussion.`,
        )
      : resolve(
          msg`Review the implementation on ${{ branch }}. Check correctness, edge cases, regressions, and alignment with our discussion.`,
        );
  }
  return input.dirty
    ? resolve(
        msg(
          "Review the implementation (including uncommitted changes). Check correctness, edge cases, regressions, and alignment with our discussion.",
        ),
      )
    : resolve(
        msg(
          "Review the implementation. Check correctness, edge cases, regressions, and alignment with our discussion.",
        ),
      );
}

export type DiscussionImplementationThreadStatus =
  | "implementing"
  | "needs_approval"
  | "failed"
  | "ready"
  | "unavailable";

export interface DiscussionImplementationThreadShell {
  readonly id: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly deletedAt: string | null;
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt: string | null;
  readonly runtime: ThreadStructureRuntime | null;
  readonly latestRun?:
    | (Pick<ThreadRunSummary, "status"> & { readonly runId?: RunId | undefined })
    | null
    | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
}

export interface DiscussionLinkableImplementation {
  readonly link: DiscussionImplementationLink;
  readonly thread: DiscussionImplementationThreadShell | null;
  readonly status: DiscussionImplementationThreadStatus;
  readonly isLive: boolean;
  readonly isRunning: boolean;
  readonly isSettled: boolean;
  readonly canContinue: boolean;
  readonly canReview: boolean;
}

export interface ResolveDiscussionLinkableImplementationsInput {
  readonly steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>;
  readonly threadsById: ReadonlyMap<ThreadId, DiscussionImplementationThreadShell>;
  readonly preferredMember?: number | null | undefined;
}

export interface ResolvedDiscussionLinkableImplementations {
  readonly implementations: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly continueCandidates: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly defaultContinueTarget: DiscussionLinkableImplementation | null;
  readonly byTurn: ReadonlyMap<number, ReadonlyArray<DiscussionLinkableImplementation>>;
}

function isImplementationThreadSettled(thread: DiscussionImplementationThreadShell): boolean {
  return (
    thread.settledOverride === "settled" ||
    (thread.settledOverride !== "active" && thread.settledAt !== null)
  );
}

function describeDiscussionImplementation(
  link: DiscussionImplementationLink,
  thread: DiscussionImplementationThreadShell | null,
  knownWorktreeThreadIds?: ReadonlySet<ThreadId>,
): DiscussionLinkableImplementation {
  const effectiveLink =
    link.workspace !== "worktree" && knownWorktreeThreadIds?.has(link.threadId) === true
      ? { ...link, workspace: "worktree" as const }
      : link;
  const isSettled = thread !== null && isImplementationThreadSettled(thread);
  const isDeleted = thread === null || thread.deletedAt !== null;
  const isArchived = thread !== null && thread.archivedAt !== null;
  const isLive = !isDeleted && !isArchived && !isSettled;
  const isRunning = !isDeleted && threadRuntimeIsActive(thread.runtime);
  const needsApproval =
    !isDeleted && (thread.hasPendingApprovals === true || thread.hasPendingUserInput === true);
  const isFailed =
    !isDeleted &&
    !isRunning &&
    (thread.runtime?.status === "failed" || thread.latestRun?.status === "failed");

  let status: DiscussionImplementationThreadStatus;
  if (isDeleted) {
    status = "unavailable";
  } else if (needsApproval) {
    status = "needs_approval";
  } else if (isRunning) {
    status = "implementing";
  } else if (isFailed) {
    status = "failed";
  } else {
    status = "ready";
  }

  const hasWorktreePath =
    thread !== null && thread.worktreePath !== null && thread.worktreePath.trim().length > 0;
  const isCleanedUpWorktree =
    !isDeleted &&
    !hasWorktreePath &&
    (effectiveLink.workspace === "worktree" ||
      (effectiveLink.workspace === undefined &&
        thread.branch !== null &&
        thread.branch.trim().length > 0));

  return {
    link: effectiveLink,
    thread,
    status,
    isLive,
    isRunning,
    isSettled,
    canContinue: isLive && !isCleanedUpWorktree,
    canReview: !isDeleted && !isCleanedUpWorktree,
  };
}

export function resolveDiscussionLinkableImplementations(
  input: ResolveDiscussionLinkableImplementationsInput,
): ResolvedDiscussionLinkableImplementations {
  const allLinks = resolveDiscussionImplementations(input.steps);
  const uniqueLinks = resolveDiscussionImplementationThreads(input.steps);
  const knownWorktreeThreadIds = new Set<ThreadId>();
  for (const link of allLinks) {
    if (link.workspace === "worktree") {
      knownWorktreeThreadIds.add(link.threadId);
    }
  }

  const implementations = uniqueLinks.map((link) =>
    describeDiscussionImplementation(
      link,
      input.threadsById.get(link.threadId) ?? null,
      knownWorktreeThreadIds,
    ),
  );
  const continueCandidates = implementations.filter((item) => item.canContinue);

  let defaultContinueTarget: DiscussionLinkableImplementation | null = null;
  for (let index = continueCandidates.length - 1; index >= 0; index -= 1) {
    const candidate = continueCandidates[index]!;
    if (
      input.preferredMember !== undefined &&
      input.preferredMember !== null &&
      candidate.link.member !== input.preferredMember
    ) {
      continue;
    }
    defaultContinueTarget = candidate;
    break;
  }

  const byTurn = new Map<number, DiscussionLinkableImplementation[]>();
  for (const link of allLinks) {
    const described = describeDiscussionImplementation(
      link,
      input.threadsById.get(link.threadId) ?? null,
      knownWorktreeThreadIds,
    );
    const list = byTurn.get(link.turn);
    if (list) list.push(described);
    else byTurn.set(link.turn, [described]);
  }

  return {
    implementations,
    continueCandidates,
    defaultContinueTarget,
    byTurn,
  };
}

interface DiscussionHandoffSettings {
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly summaryModel: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly responseMode: "normal" | "free" | "independent";
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly t3Tools?: boolean | undefined;
}

export interface DiscussionHandoffSeed extends DiscussionHandoffSettings {
  readonly draftId: string;
  readonly projectId: ProjectId;
  readonly discussion: DiscussionContextRecord;
  readonly thread: ThreadContextRecord | null;
  readonly worktreePath: string | null;
  readonly worktreeUnavailable: boolean;
  readonly running: boolean;
}

let nextDiscussionHandoffSeq = 0;

export function buildDiscussionHandoffSeed(
  input: Omit<DiscussionHandoffSettings, "responseMode"> & {
    readonly draftId?: string | undefined;
    readonly responseMode: DiscussionHandoffSettings["responseMode"] | "share";
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly runId: string;
    readonly title: string;
    readonly activeMembers: ReadonlyArray<number>;
    readonly implementations: ResolvedDiscussionLinkableImplementations;
  },
): DiscussionHandoffSeed {
  const target =
    input.implementations.defaultContinueTarget ??
    input.implementations.implementations.findLast((item) => item.thread?.deletedAt === null);
  const thread = target?.thread;
  const worktreePath =
    thread?.projectId === input.projectId ? thread.worktreePath?.trim() || null : null;
  return {
    draftId: input.draftId ?? `${input.runId}:${(nextDiscussionHandoffSeq += 1)}`,
    projectId: input.projectId,
    discussion: discussionContextRecord(input, input.title),
    thread: thread
      ? threadContextRecord(
          { environmentId: input.environmentId, threadId: thread.id },
          thread.title,
        )
      : null,
    worktreePath,
    worktreeUnavailable:
      worktreePath === null &&
      (target?.link.workspace === "worktree" ||
        (target?.link.workspace === undefined && Boolean(thread?.branch)) ||
        Boolean(thread?.worktreePath)),
    running: target?.isRunning ?? false,
    selections: input.activeMembers.map((index) => input.selections[index]!),
    summaryModel: input.summaryModel,
    runtimeMode: input.runtimeMode,
    responseMode: input.responseMode === "share" ? "normal" : input.responseMode,
    followUps: input.followUps,
    autoSummarize: input.autoSummarize,
    ...(input.t3Tools !== undefined ? { t3Tools: input.t3Tools } : {}),
  };
}

type HandoffStatus = Pick<VcsStatusResult, "headSha" | "refName" | "hasWorkingTreeChanges">;

export function resolveDiscussionHandoffBase(
  seed: DiscussionHandoffSeed,
  worktree: HandoffStatus | null | undefined,
  root: HandoffStatus | null | undefined,
) {
  const validSha = (sha: string | undefined): sha is string =>
    sha !== undefined && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha);
  const source = seed.worktreePath && validSha(worktree?.headSha) ? worktree : null;
  const status = source ?? root;
  const rawBranch = status?.refName?.trim() || null;
  const branch = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;
  return {
    baseRef: validSha(status?.headSha) ? status.headSha : null,
    branch,
    dirty: status?.hasWorkingTreeChanges === true,
    fallback: seed.worktreeUnavailable || (seed.worktreePath !== null && !source && !!root),
    handoff: {
      sourceRunId: seed.discussion.runId,
      ...(source && branch ? { sourceBranch: branch } : {}),
    },
  };
}

export function hasDiscussionHandoffText(prompt: string): boolean {
  return replaceComposerContextReferences(prompt, () => "").trim().length > 0;
}

export function discussionHandoffBranchWarning(
  discussion: Pick<DiscussionInput, "handoff" | "baseRef"> | null | undefined,
  selectedBranch: string | null | undefined,
  preview:
    | Pick<DiscussionImplementationStartPointResult, "source" | "branch" | "commitOid">
    | null
    | undefined,
): "unavailable" | "changed" | null {
  if (!selectedBranch || discussion?.handoff?.sourceBranch !== selectedBranch) return null;
  if (preview?.source === "unavailable") return "unavailable";
  return preview?.source === "selected_ref" &&
    preview.branch === selectedBranch &&
    preview.commitOid &&
    preview.commitOid.toLowerCase() !== discussion.baseRef.toLowerCase()
    ? "changed"
    : null;
}

export interface ResolveDiscussionReviewStagedStateInput {
  readonly thread: DiscussionImplementationThreadShell | null;
  readonly link?: DiscussionImplementationLink | null | undefined;
  readonly existingDraft: string;
  readonly discussionEnded: boolean;
  readonly dirty?: boolean | undefined;
  readonly implementerLabel?: string | null | undefined;
}

export interface DiscussionReviewStagedState {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly branch: string | null;
  readonly isRootWorkspace: boolean;
  readonly dirty: boolean;
  readonly isDirtyRootWorkspace: boolean;
  readonly isRunning: boolean;
  readonly requiresReopen: boolean;
  readonly nextDraft: string;
  readonly preservedExistingDraft: boolean;
  readonly reviewTarget: DiscussionReviewTarget;
}

export function resolveDiscussionReviewStagedState(
  input: ResolveDiscussionReviewStagedStateInput,
): DiscussionReviewStagedState | null {
  if (input.thread === null || input.thread.deletedAt !== null) return null;
  const isRootWorkspace = input.thread.worktreePath === null;
  const dirty = input.dirty === true;
  const preservedExistingDraft = input.existingDraft.trim().length > 0;
  const nextDraft = preservedExistingDraft
    ? input.existingDraft
    : buildDiscussionReviewDefaultPrompt({
        implementerLabel: input.implementerLabel ?? input.link?.label,
        branch: input.thread.branch,
        dirty,
      });

  return {
    threadId: input.thread.id,
    title: input.thread.title,
    branch: input.thread.branch,
    isRootWorkspace,
    dirty,
    isDirtyRootWorkspace: isRootWorkspace && dirty,
    isRunning: threadRuntimeIsActive(input.thread.runtime),
    requiresReopen: input.discussionEnded,
    nextDraft,
    preservedExistingDraft,
    reviewTarget: { threadId: input.thread.id },
  };
}

export interface DiscussionSourceFromMessages {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title: string;
  readonly record: DiscussionContextRecord;
}

function isDiscussionContextRecord(
  record: ComposerContextRecord,
): record is DiscussionContextRecord {
  return record.kind === "discussion" && "runId" in record && "environmentId" in record;
}

function shortenDiscussionPublicTitle(normalized: string, maxChars = 48): string {
  const body = normalized.replace(/^(?:@[\p{L}\p{N}_.-]+[\s,:，：]*)+/u, "").trim() || normalized;
  const chars = Array.from(body);
  if (chars.length <= maxChars) return body;
  const sentenceEnd = chars.findIndex((char) => /[。？！?!]/.test(char));
  if (sentenceEnd >= 11 && sentenceEnd + 1 <= maxChars) {
    return chars.slice(0, sentenceEnd + 1).join("");
  }
  let shortened = chars.slice(0, Math.max(0, maxChars - 1)).join("");
  const lastSpace = shortened.lastIndexOf(" ");
  if (lastSpace >= 12) shortened = shortened.slice(0, lastSpace);
  return `${shortened.trimEnd()}…`;
}

/**
 * Mirrors server `discussionRead.ts`: turn 0's question seeds `run.title`, so never expose it
 * in public/implementation contexts when chat mode started in a private or independent turn.
 */
export function resolveDiscussionPublicTitle(input: {
  readonly mode?: DiscussionInput["mode"] | null | undefined;
  readonly runTitle: string;
  readonly publicTurns: ReadonlyArray<{ readonly turn: number; readonly question: string }>;
  readonly fallbackTitle?: string | undefined;
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined;
}): string {
  const fallback = input.fallbackTitle?.trim() || "Multi-agent discussion";
  const runTitle = isAttachmentOnlyDiscussionTitle(input.runTitle)
    ? fallback
    : input.runTitle.trim() || fallback;
  if (input.discussionHistory && input.discussionHistory.turnIndex.length > 0) {
    const firstPublic = input.discussionHistory.turnIndex.find(
      (entry) => entry.visibility === "public" && entry.scope === "public",
    );
    const isTurn0Public = input.mode !== "chat" || firstPublic?.turn === 0;
    if (isTurn0Public) {
      return runTitle;
    }
    if (firstPublic !== undefined) {
      return (
        shortenDiscussionPublicTitle(discussionDisplayTitle(firstPublic.questionPreview)) ||
        fallback
      );
    }
    return fallback;
  }
  const firstPublicTurn = input.publicTurns[0];
  const isTurn0Public = input.mode !== "chat" || firstPublicTurn?.turn === 0;
  if (isTurn0Public) {
    return runTitle;
  }
  if (firstPublicTurn !== undefined) {
    return (
      shortenDiscussionPublicTitle(discussionDisplayTitle(firstPublicTurn.question)) || fallback
    );
  }
  return fallback;
}

export function selectDiscussionImplementationTargetTurn(
  timeline: DiscussionTimeline,
  steps: ReadonlyArray<WorkflowStep>,
  participantCount?: number,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): { readonly turn: number; readonly summary: DiscussionRoundSummary | null } | null {
  let latestTimelineTurn: number | null = null;
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index]!;
    if (
      !isDiscussionPublicTurn(
        item.message,
        participantCount ?? item.message.members?.length ?? item.message.models.length,
      )
    ) {
      continue;
    }
    latestTimelineTurn = item.turn;
    break;
  }
  let latestIndexTurn: number | null = null;
  if (history && history.turnIndex.length > 0) {
    for (let index = history.turnIndex.length - 1; index >= 0; index -= 1) {
      const entry = history.turnIndex[index]!;
      if (entry.visibility === "public" && entry.scope === "public") {
        latestIndexTurn = entry.turn;
        break;
      }
    }
  }
  const targetTurn =
    latestTimelineTurn !== null && latestIndexTurn !== null
      ? Math.max(latestTimelineTurn, latestIndexTurn)
      : (latestTimelineTurn ?? latestIndexTurn);
  if (targetTurn === null) return null;
  const summaryInfo = discussionTurnSummary(steps, targetTurn);
  return {
    turn: targetTurn,
    summary: summaryInfo.status === "completed" ? summaryInfo.summary : null,
  };
}

export function findDiscussionSourcesFromMessages(
  messages: ReadonlyArray<{
    readonly role: string;
    readonly context?:
      | { readonly records: ReadonlyArray<ComposerContextRecord> }
      | null
      | undefined;
  }>,
): ReadonlyArray<DiscussionSourceFromMessages> {
  const seen = new Set<string>();
  const results: DiscussionSourceFromMessages[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const records = message.context?.records;
    if (!records?.length) continue;
    for (const record of records) {
      if (!isDiscussionContextRecord(record)) continue;
      const key = `${record.environmentId}\0${record.runId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        environmentId: record.environmentId,
        runId: record.runId,
        title: record.title,
        record,
      });
    }
  }
  return results;
}

export function findDiscussionSourceFromMessages(
  messages: ReadonlyArray<{
    readonly role: string;
    readonly context?:
      | { readonly records: ReadonlyArray<ComposerContextRecord> }
      | null
      | undefined;
  }>,
): DiscussionSourceFromMessages | null {
  return findDiscussionSourcesFromMessages(messages)[0] ?? null;
}

export {
  DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS,
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS,
  DiscussionAiFollowUpConfigChange,
  DiscussionAutopilotImplementerConfig,
  DiscussionAutopilotPauseRule,
  DiscussionAutopilotPhase,
  DiscussionAutopilotRecord,
  DiscussionAutopilotStatus,
  DiscussionAutopilotTurn,
  DiscussionAutopilotTurnKind,
  DiscussionPlanVerdict,
  DiscussionPlanVerdictDecision,
  DiscussionStageReviewActionKind,
  MAX_DISCUSSION_STAGE_REVIEW_AUTO_REVISIONS,
  discussionAiFollowUpConfigStep,
  discussionAutopilotStep,
  discussionDeliveryStep,
  indexDiscussionStageReviews,
  indexDiscussionStageReviewsByTurn,
  isDiscussionAutopilotActive,
  isDiscussionAutopilotTerminal,
  isDiscussionStageReviewActive,
  isDiscussionValidReplyText,
  nextDiscussionAutopilotSeq,
  resolveActiveDiscussionStageReview,
  resolveDiscussionAiFollowUpConfig,
  resolveDiscussionAutopilot,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionStageReviewByTurn,
  resolveDiscussionStageReviewForThread,
  resolveDiscussionStageReviews,
  isDiscussionStageReviewSuperseded,
  resolveDiscussionMemberDelivery,
  resolveDiscussionTurnDeliveries,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionAutopilotBindingChangeField,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionAutopilotResumeUnrecoverableReason,
  type DiscussionDeliveryFailureReasonCode,
  type DiscussionDeliveryMemberMode,
  type DiscussionDeliveryMemberRecord,
  type DiscussionStageReport,
  type DiscussionStageReviewAutoStopReason,
  type DiscussionStageReviewFollowUps,
  type DiscussionStageReviewIndex,
  type DiscussionStageReviewMaxAutoRevisions,
  type DiscussionStageReviewReasonCode,
  type DiscussionStageReviewRequest,
  type DiscussionStageReviewResolution,
  type DiscussionStageReviewStatus,
  type DiscussionStageVerdict,
  type DiscussionStageVerdictDecision,
  type DiscussionTurnDelivery,
};

export interface StageReviewReplyProgress {
  readonly replied: number;
  readonly total: number;
  readonly summarized: boolean;
}

const decodeStageReviewDiscussionMessage = Schema.decodeUnknownOption(DiscussionMessage);

export function resolveStageReviewReplyProgress(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>,
  reviewTurn: number,
  fallbackMemberCount: number,
  expectedReviewId?: string | null,
): StageReviewReplyProgress {
  const messageStep = steps.find(
    (step) => step.name === discussionMessageStep(reviewTurn) && step.status === "completed",
  );
  const decodedMessage =
    messageStep?.result !== undefined && messageStep.result !== null
      ? Option.getOrNull(decodeStageReviewDiscussionMessage(messageStep.result))
      : null;
  if (
    expectedReviewId != null &&
    decodedMessage !== null &&
    decodedMessage.reviewTarget?.stageReviewId !== expectedReviewId
  ) {
    return {
      replied: 0,
      total: Math.max(0, fallbackMemberCount),
      summarized: false,
    };
  }
  const total = decodedMessage?.recipients.length ?? Math.max(0, fallbackMemberCount);
  const repliedMembers = new Set<number>();
  const replyPattern = new RegExp(`^reply-${reviewTurn}-\\d+-(\\d+)$`);
  for (const step of steps) {
    if (step.status !== "completed" || !isDiscussionValidReplyText(step.result)) continue;
    const match = replyPattern.exec(step.name);
    if (!match) continue;
    const member = Number(match[1]);
    if (Number.isInteger(member)) repliedMembers.add(member);
  }
  const summarized = steps.some(
    (step) => step.name === discussionSummaryStep(reviewTurn) && step.status === "completed",
  );
  return {
    replied: repliedMembers.size,
    total,
    summarized,
  };
}

export function resolveStageReviewActiveStepThreadRefs(
  steps: ReadonlyArray<
    Pick<WorkflowStep, "name" | "kind" | "status" | "result" | "threadId" | "environmentId">
  >,
  reviewTurn: number,
  fallbackEnvironmentId: EnvironmentId,
  expectedReviewId?: string | null,
): ReadonlyArray<ScopedThreadRef> {
  const messageStep = steps.find(
    (step) => step.name === discussionMessageStep(reviewTurn) && step.status === "completed",
  );
  const decodedMessage =
    messageStep?.result !== undefined && messageStep.result !== null
      ? Option.getOrNull(decodeStageReviewDiscussionMessage(messageStep.result))
      : null;
  if (
    expectedReviewId != null &&
    decodedMessage !== null &&
    decodedMessage.reviewTarget?.stageReviewId !== expectedReviewId
  ) {
    return [];
  }
  const replyPattern = new RegExp(`^reply-${reviewTurn}-\\d+-\\d+$`);
  const summaryStepName = discussionSummaryStep(reviewTurn);
  const seen = new Set<string>();
  const refs: Array<ScopedThreadRef> = [];
  for (const step of steps) {
    if (step.kind !== "agent" || step.status !== "running" || !step.threadId) continue;
    if (step.name !== summaryStepName && !replyPattern.test(step.name)) continue;
    const stepEnvId = discussionStepEnvironmentId(step.environmentId, fallbackEnvironmentId);
    const key = `${stepEnvId}\u0000${step.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(scopeThreadRef(stepEnvId, ThreadId.make(step.threadId)));
  }
  return refs;
}

export function formatDiscussionStageReviewReason(
  record: Pick<DiscussionStageReviewRecord, "status" | "reasonCode" | "reason">,
  resolve: M = mSource,
): string {
  switch (record.reasonCode) {
    case "cancelled_by_user":
      return resolve(msg("Stage review cancelled."));
    case "discussion_archived":
      return resolve(msg("Discussion was archived before stage review finished."));
    case "discussion_reopened":
      return resolve(msg("Discussion was reopened before stage review finished."));
    case "discussion_paused":
      return resolve(msg("Discussion is paused. Resume it and trigger review manually."));
    case "discussion_ended":
      return resolve(msg("Discussion ended before stage review finished."));
    case "discussion_busy":
      return resolve(
        msg("Discussion remained busy with queued messages. Trigger review manually when ready."),
      );
    case "no_active_members":
      return resolve(msg("No active discussion members were available to review this stage."));
    case "thread_unlinked":
      return resolve(msg("Implementation thread was unlinked from this discussion."));
    case "thread_deleted_or_archived":
      return resolve(msg("Implementation thread was deleted or archived."));
    case "implementation_stopped":
      return resolve(
        msg(
          "Implementation stopped before submitting a stage report. You can still review the changes manually.",
        ),
      );
    case "implementation_failed":
      return resolve(
        msg(
          "Implementation ended before submitting a stage report. You can still review the changes manually.",
        ),
      );
    case "missing_stage_report":
      return resolve(
        msg(
          "Implementation finished without submitting a structured stage report. You can still review the changes manually.",
        ),
      );
    case "workspace_unavailable":
      return resolve(
        msg("Implementation workspace could not be verified for auto-review. Review manually."),
      );
    case "multi_repo_unsupported":
      return resolve(
        msg("Automatic stage review requires a single Git repository workspace. Review manually."),
      );
    case "git_unavailable":
      return resolve(
        msg("Git checkpointing could not be verified for this workspace. Review manually."),
      );
    case "shared_root_dirty":
      return resolve(
        msg(
          "Could not confirm the current workspace is on a clean commit (uncommitted changes or unresolved HEAD). Commit cleanly or review manually so unrelated edits are not shared.",
        ),
      );
    case "newer_run_started":
      return resolve(
        msg(
          "A newer run started on the implementation thread before a clean snapshot could be frozen. Review manually.",
        ),
      );
    case "snapshot_freeze_failed":
      return resolve(
        msg("Could not freeze a code snapshot for the implementation worktree. Review manually."),
      );
    case "queued_replaced":
      return resolve(msg("Queued stage review was replaced by another message."));
    case "queued_cancelled":
      return resolve(msg("Queued stage review was cancelled before starting."));
    case "round_stopped":
      return resolve(msg("Stage review round was stopped."));
    case "no_valid_reply":
      return resolve(msg("No discussion member completed a valid review reply for this stage."));
    case "dispatch_failed":
      return resolve(msg("Could not send the stage review to the discussion."));
    default:
      return (
        record.reason ??
        (record.status === "failed"
          ? resolve(msg("Stage review failed."))
          : resolve(msg("Stage handoff ended.")))
      );
  }
}

export function formatDiscussionStageReviewAutoStopReason(
  reason: DiscussionStageReviewAutoStopReason,
  resolve: M = mSource,
): string {
  switch (reason) {
    case "verdict_unavailable":
      return resolve(
        msg(
          "Could not read a valid structured verdict from the round summary. Review the summary above and decide the next step manually.",
        ),
      );
    case "needs_human":
      return resolve(
        msg(
          "Reviewers flagged trade-offs or disagreements that need your decision before continuing.",
        ),
      );
    case "pause_rule_triggered":
      return resolve(
        msg(
          "Paused because your custom pause rule matched. Review the details and resume when ready.",
        ),
      );
    case "partial_passed":
      return resolve(
        msg(
          "Reviewers found no blockers, but the implementation reported partial progress. Check the remaining items before accepting.",
        ),
      );
    case "report_blocked":
      return resolve(
        msg("Implementation reported that it is blocked and needs your input before continuing."),
      );
    case "revision_limit_reached":
      return resolve(
        msg(
          "Reached the automatic revision limit with blocking issues still open. Review the blockers above to continue manually.",
        ),
      );
    case "single_self_review":
      return resolve(
        msg(
          "Only the implementing member completed a review reply. Confirm manually before sending another revision.",
        ),
      );
    case "incomplete_coverage":
      return resolve(
        msg(
          "Not all invited discussion members completed a review reply. Confirm manually before sending another revision.",
        ),
      );
    case "authorization_changed":
      return resolve(
        msg(
          "Session authorization or execution mode constraints changed, so automatic revisions stopped.",
        ),
      );
    case "implementation_changed":
      return resolve(
        msg(
          "The implementation thread changed or became busy before automatic revisions could be sent. Check the latest thread state manually.",
        ),
      );
    case "discussion_changed":
      return resolve(
        msg(
          "New activity arrived in this discussion before automatic revisions could be sent. Review the latest messages manually.",
        ),
      );
    case "revision_dispatch_failed":
      return resolve(
        msg(
          "Could not send automatic revisions back to the implementation thread. Review and send revisions manually.",
        ),
      );
  }
}

export function effectiveDiscussionReviewTurns(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): ReadonlySet<number> {
  const valid = new Set<number>();
  if (history?.turnIndex) {
    for (const entry of history.turnIndex) {
      if (entry.hasEffectiveReview === true) {
        valid.add(entry.turn);
      }
    }
  }
  for (const step of steps) {
    const match = /^reply-(\d+)-\d+-\d+$/.exec(step.name);
    if (match && step.status === "completed" && isDiscussionValidReplyText(step.result))
      valid.add(Number(match[1]));
  }
  for (const review of resolveDiscussionStageReviews(steps)) {
    if (
      review.reviewTurn !== undefined &&
      (review.status === "failed" || review.status === "cancelled" || review.status === "reviewing")
    ) {
      valid.delete(review.reviewTurn);
    }
  }
  return valid;
}

export function formatDiscussionScreenshotImport(
  target: DiscussionReviewTarget,
  resolve: M = mSource,
) {
  if (!target.screenshotImport) return null;
  const { submitted, imported } = target.screenshotImport;
  const count = submitted - imported - (target.skippedOutsideRootScreenshotCount ?? 0);
  const summary = resolve(msg`Screenshots submitted: ${{ submitted }} · Imported: ${{ imported }}`);
  return count > 0
    ? [
        summary,
        resolve(
          msg`Skipped ${{ count }} more due to read errors, invalid files, duplicates or size limits.`,
        ),
      ].join(" ")
    : summary;
}

export function stageReviewNeedsOverride(record: DiscussionStageReviewRecord) {
  return record.stale === true || record.verdict?.decision === "revise";
}

export function stageReviewAcceptance(record: DiscussionStageReviewRecord, resolve: M = mSource) {
  if (record.stale) return resolve(msg("Accepted despite an outdated snapshot."));
  if (record.verdict?.decision === "revise") {
    return resolve(
      msg`Accepted despite requested revisions. Unresolved blockers: ${{ count: record.verdict.blockers.length }}.`,
    );
  }
  if (record.verdict?.decision === "pass")
    return resolve(msg("Review passed and result accepted."));
  return resolve(msg("Stage result accepted."));
}

export function formatDiscussionStageReviewSkippedScreenshots(
  count: number,
  resolve: M = mSource,
): string {
  return count === 1
    ? resolve(
        msg(
          "Skipped 1 screenshot outside the implementation worktree. Save screenshots inside the implementation worktree to include them.",
        ),
      )
    : resolve(
        msg`Skipped ${{ count }} screenshots outside the implementation worktree. Save screenshots inside the implementation worktree to include them.`,
      );
}

export interface DiscussionStageReviewDisplay {
  readonly tone: "info" | "success" | "warning" | "default";
  readonly title: string;
  readonly description?: string | undefined;
  readonly verdictBlockers: ReadonlyArray<string>;
  readonly isAutoReviseChain: boolean;
  readonly isDispatchingAutoRevision: boolean;
  readonly stopActionLabel: string;
}

function truncateDiscussionSummaryText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= DISCUSSION_SUMMARY_TRUNCATION_SUFFIX.length) {
    let end = Math.max(0, maxChars);
    const prevCode = text.charCodeAt(end - 1);
    if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) end -= 1;
    return text.slice(0, end);
  }
  let end = maxChars - DISCUSSION_SUMMARY_TRUNCATION_SUFFIX.length;
  const prevCode = text.charCodeAt(end - 1);
  if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}${DISCUSSION_SUMMARY_TRUNCATION_SUFFIX}`;
}

function formatBoundedStageVerdictBlockersSection(
  heading: string,
  items: ReadonlyArray<string>,
  maxChars: number,
): string {
  const raw = `### ${heading}\n${items.map((item) => `- ${item}`).join("\n")}`;
  if (raw.length <= maxChars) return raw;
  const header = `### ${heading}\n`;
  const available = maxChars - header.length;
  if (available <= 0) return truncateDiscussionSummaryText(raw, maxChars);
  // Overhead per item: "- " (2 chars) plus "\n" between items.
  const overhead = items.length * 2 + Math.max(0, items.length - 1);
  const contentBudget = available - overhead;
  if (contentBudget < items.length) {
    return truncateDiscussionSummaryText(raw, maxChars);
  }
  // Fair-share water-filling keeps short blockers intact while giving every blocker visible space.
  const lengths = items.map((item) => item.length);
  const allocated = new Array<number>(items.length).fill(0);
  const remainingIndices = new Set(items.map((_, index) => index));
  let budgetLeft = contentBudget;
  while (remainingIndices.size > 0) {
    const share = Math.floor(budgetLeft / remainingIndices.size);
    let settledAny = false;
    for (const idx of remainingIndices) {
      if (lengths[idx]! <= share) {
        allocated[idx] = lengths[idx]!;
        budgetLeft -= lengths[idx]!;
        remainingIndices.delete(idx);
        settledAny = true;
      }
    }
    if (!settledAny) {
      const baseShare = Math.floor(budgetLeft / remainingIndices.size);
      let extra = budgetLeft - baseShare * remainingIndices.size;
      for (const idx of remainingIndices) {
        allocated[idx] = baseShare + (extra > 0 ? 1 : 0);
        if (extra > 0) extra -= 1;
      }
      break;
    }
  }
  const lines = items.map((item, index) => {
    const cap = allocated[index]!;
    if (item.length <= cap) return `- ${item}`;
    if (cap <= 1) return `- ${item.slice(0, Math.max(0, cap))}`;
    let end = cap - 1;
    const prevCode = item.charCodeAt(end - 1);
    if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) end -= 1;
    return `- ${item.slice(0, end).trimEnd()}…`;
  });
  return `${header}${lines.join("\n")}`;
}

export function appendMissingStageVerdictBlockers(
  summaryMarkdown: string | null,
  blockers: ReadonlyArray<string> | undefined,
  resolve: M = mSource,
  maxChars: number = MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
): string | null {
  const base = summaryMarkdown?.trim() ?? "";
  const survivingBase =
    base.length <= maxChars ? base : truncateDiscussionSummaryText(base, maxChars);
  if (!blockers || blockers.length === 0) {
    if (summaryMarkdown === null) return null;
    return base.length === 0 ? "" : survivingBase;
  }
  const cleanedBlockers: Array<string> = [];
  const seenBlockers = new Set<string>();
  for (const raw of blockers) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/\s+/g, " ").toLowerCase();
    if (seenBlockers.has(key)) continue;
    seenBlockers.add(key);
    cleanedBlockers.push(trimmed);
  }
  if (cleanedBlockers.length === 0) {
    if (summaryMarkdown === null) return null;
    return base.length === 0 ? "" : survivingBase;
  }

  const heading = resolve(msg("Remaining blockers"));
  const missingFrom = (prose: string): Array<string> => {
    const normalized = prose.replace(/\s+/g, " ").toLowerCase();
    if (!normalized) return [...cleanedBlockers];
    return cleanedBlockers.filter(
      (item) => !normalized.includes(item.replace(/\s+/g, " ").toLowerCase()),
    );
  };

  let missing = missingFrom(survivingBase);
  if (missing.length === 0) {
    return survivingBase;
  }

  for (let i = 0; i <= cleanedBlockers.length; i += 1) {
    const block = formatBoundedStageVerdictBlockersSection(heading, missing, maxChars);
    if (!base) return block;
    const availableForBase = maxChars - 2 - block.length;
    if (availableForBase <= DISCUSSION_SUMMARY_TRUNCATION_SUFFIX.length) {
      if (missing.length === cleanedBlockers.length) {
        return block;
      }
      missing = [...cleanedBlockers];
      continue;
    }
    const nextSurvivingBase =
      base.length <= availableForBase
        ? base
        : truncateDiscussionSummaryText(base, availableForBase);
    const nextMissing = missingFrom(nextSurvivingBase);
    if (
      nextMissing.length === missing.length &&
      nextMissing.every((item, index) => item === missing[index])
    ) {
      return `${nextSurvivingBase}\n\n${block}`;
    }
    missing = nextMissing;
  }

  const fallbackBlock = formatBoundedStageVerdictBlockersSection(
    heading,
    cleanedBlockers,
    maxChars,
  );
  if (!base) return fallbackBlock;
  const availableForBase = maxChars - 2 - fallbackBlock.length;
  if (availableForBase <= DISCUSSION_SUMMARY_TRUNCATION_SUFFIX.length) {
    return fallbackBlock;
  }
  return `${truncateDiscussionSummaryText(base, availableForBase)}\n\n${fallbackBlock}`;
}

// Sentinel written by the server when the user leaves the stage name empty.
export const DEFAULT_DISCUSSION_STAGE_REVIEW_STAGE = "Stage review";

export function isDefaultDiscussionStageReviewStage(stage: string | null | undefined): boolean {
  const trimmed = stage?.trim() ?? "";
  return trimmed.length === 0 || trimmed === DEFAULT_DISCUSSION_STAGE_REVIEW_STAGE;
}

const DEFAULT_NUMBERED_STAGE_RE = /^Stage (\d+)$/;

export function formatDiscussionStageReviewStage(
  stage: string | null | undefined,
  resolve: M = mSource,
): string {
  const trimmed = stage?.trim() ?? "";
  if (isDefaultDiscussionStageReviewStage(trimmed)) return resolve(msg("Stage review"));
  if (trimmed === "Final Audit") return resolve(msg("Final audit"));
  const numbered = DEFAULT_NUMBERED_STAGE_RE.exec(trimmed);
  if (numbered) {
    return resolve(msg`Stage ${{ stage: Number(numbered[1]) }}`);
  }
  return trimmed;
}

export function deriveDiscussionStageReviewDisplay(input: {
  readonly record: DiscussionStageReviewRecord;
  readonly progress?: StageReviewReplyProgress | null | undefined;
  readonly pendingApprovalCount?: number | undefined;
  readonly hasSummary?: boolean | undefined;
  readonly resolve?: M | undefined;
}): DiscussionStageReviewDisplay {
  const resolve = input.resolve ?? mSource;
  const { record, progress } = input;
  const stage = formatDiscussionStageReviewStage(record.stage, resolve);
  const maxAuto = record.maxAutoRevisions ?? 0;
  const autoCount = record.autoRevisionCount ?? 0;
  const isAutoReviseChain = maxAuto > 0;
  const verdictBlockers = record.verdict?.blockers ?? [];

  if (record.status === "armed") {
    if (isAutoReviseChain && autoCount > 0) {
      return {
        tone: "info",
        title: resolve(
          msg`Auto-revising · ${{ stage }} (${{ current: autoCount }}/${{ max: maxAuto }})`,
        ),
        description: resolve(
          msg(
            "Will freeze the updated snapshot and re-review automatically once this revision finishes.",
          ),
        ),
        verdictBlockers: [],
        isAutoReviseChain: true,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("Stop auto-review")),
      };
    }
    if (isAutoReviseChain) {
      return {
        tone: "info",
        title: resolve(
          msg`Waiting for implementation · ${{ stage }} (up to ${{ max: maxAuto }} auto-revisions)`,
        ),
        description: resolve(
          msg(
            "Will freeze the completed snapshot, review in this discussion, and send blockers back automatically.",
          ),
        ),
        verdictBlockers: [],
        isAutoReviseChain: true,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("Stop auto-review")),
      };
    }
    return {
      tone: "info",
      title: resolve(msg`Waiting for implementation · ${{ stage }}`),
      description: resolve(
        msg("Will automatically bring the frozen snapshot back to this discussion once finished."),
      ),
      verdictBlockers: [],
      isAutoReviseChain: false,
      isDispatchingAutoRevision: false,
      stopActionLabel: resolve(msg("Cancel")),
    };
  }

  if (record.status === "reviewing") {
    if (record.verdict?.decision === "revise" && isAutoReviseChain) {
      const blockerCount = verdictBlockers.length;
      return {
        tone: "info",
        title:
          blockerCount === 1
            ? resolve(msg`1 blocker found · sending back for revision`)
            : resolve(msg`${{ count: blockerCount }} blockers found · sending back for revision`),
        description: record.verdict.reason,
        verdictBlockers,
        isAutoReviseChain: true,
        isDispatchingAutoRevision: true,
        stopActionLabel: resolve(msg("Stop auto-review")),
      };
    }
    const pendingApprovalCount = Math.max(0, input.pendingApprovalCount ?? 0);
    if (pendingApprovalCount > 0) {
      return {
        tone: "warning",
        title: resolve(msg`Stage review waiting for approval · ${{ stage }}`),
        description:
          pendingApprovalCount === 1
            ? resolve(
                msg(
                  "1 discussion member is waiting for your approval. Open the discussion to respond.",
                ),
              )
            : resolve(
                msg`${{ count: pendingApprovalCount }} discussion members are waiting for your approval. Open the discussion to respond.`,
              ),
        verdictBlockers: [],
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: isAutoReviseChain
          ? resolve(msg("Stop auto-review"))
          : resolve(msg("Cancel")),
      };
    }
    const title =
      progress && progress.total > 0
        ? resolve(
            msg`Stage review in progress · ${{ stage }} (${{ replied: progress.replied }}/${{ total: progress.total }} replied)`,
          )
        : resolve(msg`Stage review in progress · ${{ stage }}`);
    const description =
      isAutoReviseChain && autoCount > 0
        ? resolve(msg`Re-reviewing auto-revision ${{ current: autoCount }}/${{ max: maxAuto }}.`)
        : isAutoReviseChain
          ? resolve(msg`Auto-revise enabled (up to ${{ max: maxAuto }}).`)
          : undefined;
    return {
      tone: "info",
      title,
      ...(description === undefined ? {} : { description }),
      verdictBlockers: [],
      isAutoReviseChain,
      isDispatchingAutoRevision: false,
      stopActionLabel: isAutoReviseChain
        ? resolve(msg("Stop auto-review"))
        : resolve(msg("Cancel")),
    };
  }

  if (record.status === "awaiting_confirmation") {
    if (record.stale) {
      return {
        tone: "warning",
        title: resolve(msg`Stage review complete · ${{ stage }}`),
        description: resolve(
          msg(
            "New turns ran on the implementation thread after this snapshot was frozen. Check the latest changes before sending revisions.",
          ),
        ),
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.verdict?.decision === "pass" && record.autoStopReason === undefined) {
      return {
        tone: "success",
        title: resolve(msg`Review passed · ready to accept ${{ stage }}`),
        description: record.verdict.reason,
        verdictBlockers: [],
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.autoStopReason === "partial_passed") {
      return {
        tone: "warning",
        title: resolve(msg`Review passed with partial report · ${{ stage }}`),
        description: formatDiscussionStageReviewAutoStopReason("partial_passed", resolve),
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.autoStopReason === "needs_human") {
      return {
        tone: "warning",
        title: resolve(msg`Decision needed · ${{ stage }}`),
        description:
          record.verdict?.reason ??
          formatDiscussionStageReviewAutoStopReason("needs_human", resolve),
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.autoStopReason === "revision_limit_reached") {
      const blockerCount = verdictBlockers.length;
      return {
        tone: "warning",
        title:
          blockerCount === 1
            ? resolve(
                msg`Auto-revision limit reached (${{ current: autoCount }}/${{ max: maxAuto }}) · 1 blocker remains`,
              )
            : blockerCount > 1
              ? resolve(
                  msg`Auto-revision limit reached (${{ current: autoCount }}/${{ max: maxAuto }}) · ${{ count: blockerCount }} blockers remain`,
                )
              : resolve(
                  msg`Auto-revision limit reached (${{ current: autoCount }}/${{ max: maxAuto }})`,
                ),
        description:
          record.verdict?.reason ??
          formatDiscussionStageReviewAutoStopReason("revision_limit_reached", resolve),
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.verdict?.decision === "revise" && record.autoStopReason === undefined) {
      return {
        tone: "warning",
        title: resolve(msg`Revisions requested · ${{ stage }}`),
        description: record.verdict.reason,
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    if (record.autoStopReason !== undefined) {
      return {
        tone: "warning",
        title: resolve(msg`Auto-revise stopped · ${{ stage }}`),
        description: formatDiscussionStageReviewAutoStopReason(record.autoStopReason, resolve),
        verdictBlockers,
        isAutoReviseChain,
        isDispatchingAutoRevision: false,
        stopActionLabel: resolve(msg("End handoff")),
      };
    }
    return {
      tone: "default",
      title: resolve(msg`Stage review complete · ${{ stage }}`),
      description:
        input.hasSummary === true
          ? resolve(
              msg(
                "Review the summary above, then edit and send revisions back to implementation or accept this stage.",
              ),
            )
          : resolve(
              msg(
                "Review the replies above, then edit and send revisions back to implementation or accept this stage.",
              ),
            ),
      verdictBlockers,
      isAutoReviseChain,
      isDispatchingAutoRevision: false,
      stopActionLabel: resolve(msg("End handoff")),
    };
  }

  return {
    tone: record.status === "failed" ? "warning" : "default",
    title:
      record.status === "failed"
        ? resolve(msg`Auto-review skipped · ${{ stage }}`)
        : isDefaultDiscussionStageReviewStage(record.stage)
          ? resolve(msg("Stage review"))
          : resolve(msg`Stage review · ${{ stage }}`),
    description: formatDiscussionStageReviewReason(record, resolve),
    verdictBlockers: [],
    isAutoReviseChain,
    isDispatchingAutoRevision: false,
    stopActionLabel: resolve(msg("End handoff")),
  };
}

export type { DiscussionStageReviewRecord };

const STAGE_REVIEW_REARM_WHILE_RUNNING_PROMPT =
  "Once the current continuation finishes, confirm the requested changes and checks are complete and submit your structured stage report via t3_submit_output.";
const STAGE_REVIEW_REARM_MISSING_REPORT_PROMPT =
  "Submit your structured stage report via t3_submit_output for the completed changes on this branch.";
const STAGE_REVIEW_REARM_CONTINUE_PROMPT =
  "Continue the interrupted implementation from where it stopped, finish the remaining work and checks, and submit your structured stage report via t3_submit_output.";
const STAGE_REVIEW_REARM_FALLBACK_PROMPT =
  "Confirm the implementation and checks are complete and submit your structured stage report via t3_submit_output.";

export function hasDiscussionReviewAfterFailedStageReview(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result" | "endedAt">>,
  threadId: ThreadId,
  failedReview: Pick<DiscussionStageReviewRecord, "reviewId" | "status" | "updatedAt">,
): boolean {
  if (failedReview.status !== "failed" && failedReview.status !== "cancelled") return false;
  return isDiscussionStageReviewSuperseded(steps, {
    ...failedReview,
    threadId,
  });
}

export type DiscussionStageReviewRearmMode =
  | "failed_idle"
  | "working_unarmed"
  | "completed_after_failure";

export interface DiscussionStageReviewRearmPlan {
  readonly mode: DiscussionStageReviewRearmMode;
  readonly resolveStageReviewId?: string;
  readonly record: DiscussionStageReviewRecord;
  readonly request: DiscussionStageReviewRequest;
  readonly promptText: string;
  readonly bannerTone: "warning" | "default";
  readonly bannerTitle: string;
  readonly bannerDescription: string;
  readonly actionLabel: string;
}

export function resolveDiscussionStageReviewRearmPlan(input: {
  readonly record: DiscussionStageReviewRecord | null | undefined;
  readonly steps?:
    | ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result" | "endedAt">>
    | undefined;
  readonly isWorking: boolean;
  readonly latestRunId?: RunId | null | undefined;
  readonly discussionEnded: boolean;
  readonly discussionPaused?: boolean | undefined;
  readonly discussionArchived?: boolean | undefined;
  readonly hasBlockingStageReview?: boolean | undefined;
  readonly supportsStageReview: boolean;
  readonly supportsAutoRevise: boolean;
  readonly resolve?: M | undefined;
}): DiscussionStageReviewRearmPlan | null {
  const { record } = input;
  if (
    !record ||
    record.status !== "failed" ||
    input.discussionEnded ||
    input.discussionPaused === true ||
    input.discussionArchived === true ||
    input.hasBlockingStageReview === true ||
    !input.supportsStageReview
  ) {
    return null;
  }
  if (
    input.steps !== undefined &&
    hasDiscussionReviewAfterFailedStageReview(input.steps, record.threadId, record)
  ) {
    return null;
  }

  const resolve = input.resolve ?? mSource;
  const stage = formatDiscussionStageReviewStage(record.stage, resolve);
  const followUps: DiscussionStageReviewFollowUps =
    Number.isSafeInteger(record.followUps) &&
    record.followUps >= 0 &&
    record.followUps <= MAX_DISCUSSION_FOLLOW_UPS
      ? record.followUps
      : DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS;
  const maxAutoRevisions: DiscussionStageReviewMaxAutoRevisions | undefined =
    record.maxAutoRevisions === undefined ||
    record.maxAutoRevisions <= 0 ||
    !input.supportsAutoRevise
      ? undefined
      : record.maxAutoRevisions === 1 ||
          record.maxAutoRevisions === 2 ||
          record.maxAutoRevisions === 3
        ? record.maxAutoRevisions
        : 3;
  const request: DiscussionStageReviewRequest = {
    ...(!isDefaultDiscussionStageReviewStage(record.stage) ? { stage: record.stage.trim() } : {}),
    ...(record.focus !== undefined ? { focus: record.focus } : {}),
    followUps,
    ...(record.autoSummarize === undefined ? {} : { autoSummarize: record.autoSummarize }),
    ...(maxAutoRevisions !== undefined ? { maxAutoRevisions } : {}),
  };

  if (input.isWorking) {
    return {
      mode: "working_unarmed",
      record,
      request,
      promptText: STAGE_REVIEW_REARM_WHILE_RUNNING_PROMPT,
      bannerTone: "warning",
      bannerTitle: resolve(msg`Auto-review not armed · ${{ stage }}`),
      bannerDescription: resolve(
        msg(
          "Previous auto-review stopped; this continuation will not auto-review unless re-armed.",
        ),
      ),
      actionLabel: resolve(msg("Re-arm auto-review")),
    };
  }

  const isOnFailedRun =
    input.latestRunId == null ||
    record.implementationRunId === undefined ||
    input.latestRunId === record.implementationRunId ||
    (record.settledRunId !== undefined && input.latestRunId === record.settledRunId);

  if (isOnFailedRun) {
    const isMissingReport = record.reasonCode === "missing_stage_report";
    const isInterruptedOrFailed =
      record.reasonCode === "implementation_failed" ||
      record.reasonCode === "implementation_stopped";
    return {
      mode: "failed_idle",
      record,
      request,
      ...(isMissingReport ? { resolveStageReviewId: record.reviewId } : {}),
      promptText: isMissingReport
        ? STAGE_REVIEW_REARM_MISSING_REPORT_PROMPT
        : isInterruptedOrFailed
          ? STAGE_REVIEW_REARM_CONTINUE_PROMPT
          : STAGE_REVIEW_REARM_FALLBACK_PROMPT,
      bannerTone: "warning",
      bannerTitle: resolve(msg`Auto-review skipped · ${{ stage }}`),
      bannerDescription: formatDiscussionStageReviewReason(record, resolve),
      actionLabel: isMissingReport
        ? resolve(msg("Submit report & auto-review"))
        : isInterruptedOrFailed
          ? resolve(msg("Continue & auto-review"))
          : resolve(msg("Re-arm auto-review")),
    };
  }

  return {
    mode: "completed_after_failure",
    record,
    request,
    ...(record.report === undefined ? { resolveStageReviewId: record.reviewId } : {}),
    promptText: STAGE_REVIEW_REARM_MISSING_REPORT_PROMPT,
    bannerTone: "default",
    bannerTitle: resolve(msg`Auto-review skipped · ${{ stage }}`),
    bannerDescription: formatDiscussionStageReviewReason(record, resolve),
    actionLabel: resolve(msg("Submit report & auto-review")),
  };
}

export interface DiscussionStageReviewRerunPlan {
  readonly record: DiscussionStageReviewRecord;
  readonly bannerTone: "warning";
  readonly bannerTitle: string;
  readonly bannerDescription: string;
  readonly actionLabel: string;
}

export function resolveDiscussionStageReviewRerunPlan(input: {
  readonly record: DiscussionStageReviewRecord | null | undefined;
  readonly steps?:
    | ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result" | "endedAt">>
    | undefined;
  readonly isWorking: boolean;
  readonly latestRunId?: RunId | null | undefined;
  readonly discussionEnded: boolean;
  readonly discussionPaused?: boolean | undefined;
  readonly discussionArchived?: boolean | undefined;
  readonly hasBlockingStageReview?: boolean | undefined;
  readonly supportsStageReviewRerun: boolean;
  readonly resolve?: M | undefined;
}): DiscussionStageReviewRerunPlan | null {
  const { record } = input;
  if (
    !record ||
    (record.status !== "failed" && record.status !== "cancelled") ||
    record.reasonCode === "thread_deleted_or_archived" ||
    record.reasonCode === "thread_unlinked" ||
    record.reasonCode === "newer_run_started" ||
    record.report === undefined ||
    (record.snapshotOid == null && record.snapshotRef == null) ||
    input.isWorking ||
    input.discussionEnded ||
    input.discussionPaused === true ||
    input.discussionArchived === true ||
    input.hasBlockingStageReview === true ||
    !input.supportsStageReviewRerun
  ) {
    return null;
  }
  const anchorRunId = record.settledRunId ?? record.implementationRunId;
  if (input.latestRunId != null && anchorRunId !== undefined && input.latestRunId !== anchorRunId) {
    return null;
  }
  if (
    input.steps !== undefined &&
    hasDiscussionReviewAfterFailedStageReview(input.steps, record.threadId, record)
  ) {
    return null;
  }
  const resolve = input.resolve ?? mSource;
  const stage = formatDiscussionStageReviewStage(record.stage, resolve);
  return {
    record,
    bannerTone: "warning",
    bannerTitle:
      record.status === "cancelled"
        ? resolve(msg`Auto-review interrupted · ${{ stage }}`)
        : resolve(msg`Auto-review skipped · ${{ stage }}`),
    bannerDescription: formatDiscussionStageReviewReason(record, resolve),
    actionLabel: resolve(msg("Re-review snapshot")),
  };
}

export function formatDiscussionDeliveryBadge(
  record: DiscussionDeliveryMemberRecord | null | undefined,
  resolve: M = mSource,
): string | null {
  if (!record || record.mode !== "budgeted_history_attachment") return null;
  return resolve(msg("On-demand history"));
}

export function formatDiscussionDeliveryTooltip(
  record: DiscussionDeliveryMemberRecord | null | undefined,
  resolve: M = mSource,
): string | null {
  if (!record || record.mode !== "budgeted_history_attachment") return null;
  return resolve(
    msg("Sent core context with visible catch-up history attached as discussion-history.md."),
  );
}

export type DiscussionAutopilotDisplayTone = "info" | "success" | "warning" | "default";

export interface DiscussionAutopilotDisplay {
  readonly tone: DiscussionAutopilotDisplayTone;
  readonly title: string;
  readonly description?: string | undefined;
  readonly badge: string;
  readonly canPause: boolean;
  readonly canResume: boolean;
  readonly resumeActionKind?: "none" | "resume" | "reauthorize" | undefined;
  readonly canStop: boolean;
  readonly canStart: boolean;
  readonly canEditRule: boolean;
}

export interface DeriveDiscussionAutopilotDisplayOptions {
  readonly hasPendingDiscussionRequest?: boolean | undefined;
  readonly resumePreflight?: DiscussionAutopilotResumePreflightResult | null | undefined;
}

export function formatDiscussionAutopilotBindingFieldLabel(
  field: DiscussionAutopilotBindingChangeField,
  resolve: M = mSource,
): string {
  switch (field) {
    case "instance":
      return resolve(msg({ context: "autopilot binding change field" })`Account`);
    case "model":
      return resolve(msg({ context: "autopilot binding change field" })`Model`);
    case "modelOptions":
      return resolve(msg({ context: "autopilot binding change field" })`Model options`);
    case "runtimeMode":
      return resolve(msg({ context: "autopilot binding change field" })`Permissions`);
    case "interactionMode":
      return resolve(msg({ context: "autopilot binding change field" })`Interaction mode`);
  }
}

export function formatDiscussionAutopilotInteractionModeLabel(
  mode: ProviderInteractionMode,
  resolve: M = mSource,
): string {
  switch (mode) {
    case "plan":
      return resolve(msg({ context: "provider interaction mode" })`Plan`);
    case "default":
      return resolve(msg({ context: "provider interaction mode" })`Default`);
  }
}

export function formatDiscussionAutopilotModelOptionsSummary(
  options: ModelSelection["options"],
  resolve: M = mSource,
): string {
  if (!options || options.length === 0) {
    return resolve(msg({ context: "autopilot model options empty state" })`Default`);
  }
  const parts: string[] = [];
  for (const option of options) {
    if (typeof option.value === "boolean") {
      parts.push(option.value ? option.id : resolve(msg`${{ option: option.id }} off`));
    } else {
      const trimmed = String(option.value).trim();
      if (trimmed) parts.push(`${option.id}: ${trimmed}`);
    }
  }
  return parts.length > 0
    ? parts.join(", ")
    : resolve(msg({ context: "autopilot model options empty state" })`Default`);
}

export function formatDiscussionAutopilotResumeUnrecoverableReason(
  reasonCode: DiscussionAutopilotResumeUnrecoverableReason,
  fallbackReason?: string | undefined,
  resolve: M = mSource,
): string {
  switch (reasonCode) {
    case "discussion_inactive":
      return resolve(
        msg("Autopilot cannot resume while this discussion is ended, paused, or archived."),
      );
    case "not_paused":
      return resolve(msg("Only a paused Autopilot can be resumed."));
    case "emergency_stopped":
      return resolve(
        msg("This Autopilot was emergency-stopped and cannot be resumed. Start a new run instead."),
      );
    case "auth_missing":
      return resolve(
        msg("Autopilot authorization is no longer available. Start a new run to continue."),
      );
    case "thread_unlinked":
      return resolve(
        msg(
          "The implementation thread was unlinked from this discussion. Start a new run instead.",
        ),
      );
    case "thread_missing":
      return resolve(
        msg("The implementation thread can no longer be found. Start a new run instead."),
      );
    case "thread_archived_or_deleted":
      return resolve(
        msg(
          "The implementation thread was archived or deleted. Restore it or start a new run instead.",
        ),
      );
    case "thread_settled":
      return resolve(
        msg(
          "The implementation thread was marked as settled. Reopen it or start a new run instead.",
        ),
      );
    case "thread_project_mismatch":
      return resolve(
        msg("The implementation thread belongs to a different project. Start a new run instead."),
      );
    case "thread_no_runs":
      return resolve(
        msg(
          "The implementation thread has no run history yet. Wait for its first run or start a new run.",
        ),
      );
    case "worktree_unverifiable":
      return resolve(
        msg(
          "The implementation worktree could not be verified in Git. Restore it or start a new run.",
        ),
      );
    case "workspace_changed":
      return resolve(
        msg(
          "The implementation thread switched between worktree and shared workspace. Restore the original workspace or start a new run.",
        ),
      );
    case "worktree_path_changed":
      return resolve(
        msg(
          "The implementation thread moved to a different worktree path. Restore the original worktree or start a new run.",
        ),
      );
    case "runtime_mode_ceiling":
      return resolve(msg("Administrator runtime mode limits do not permit this execution mode."));
    case "root_workspace_busy":
      return resolve(
        msg(
          "Another active Autopilot is currently using the shared project workspace. Wait for it to finish or start a new run in a worktree.",
        ),
      );
    default:
      return (
        fallbackReason?.trim() ||
        resolve(msg("Autopilot cannot be resumed. Start a new run instead."))
      );
  }
}

export function isDiscussionAutopilotOwningStageReviewBanner(
  autopilot: DiscussionAutopilotRecord | null | undefined,
  stageReview: Pick<DiscussionStageReviewRecord, "reviewId" | "autopilotId"> | null | undefined,
): boolean {
  if (
    !autopilot ||
    !stageReview ||
    (autopilot.status !== "running" &&
      autopilot.status !== "waiting_on_user" &&
      autopilot.status !== "paused")
  ) {
    return false;
  }
  return (
    stageReview.autopilotId === autopilot.autopilotId ||
    autopilot.activeReviewId === stageReview.reviewId
  );
}

export function resolveDiscussionAutopilotContinueTargets(input: {
  readonly supportsContinue: boolean;
  readonly isDraftMode?: boolean | undefined;
  readonly isEditingLiveRule?: boolean | undefined;
  readonly continueCandidates: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly defaultContinueTarget: DiscussionLinkableImplementation | null;
  readonly preferredThreadIds?: ReadonlyArray<ThreadId | undefined> | undefined;
}): {
  readonly continueCandidates: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly initialTargetMode: DiscussionImplementationMode;
  readonly initialContinueThreadId: ThreadId | null;
} {
  if (
    !input.supportsContinue ||
    input.isDraftMode === true ||
    input.continueCandidates.length === 0
  ) {
    return {
      continueCandidates: [],
      initialTargetMode: "new",
      initialContinueThreadId: null,
    };
  }
  const preferredId =
    input.preferredThreadIds?.find(
      (candidateId): candidateId is ThreadId =>
        candidateId !== undefined &&
        input.continueCandidates.some((item) => item.link.threadId === candidateId),
    ) ??
    input.defaultContinueTarget?.link.threadId ??
    input.continueCandidates.at(-1)?.link.threadId ??
    null;
  return {
    continueCandidates: input.continueCandidates,
    initialTargetMode:
      input.isEditingLiveRule === true || preferredId === null ? "new" : "continue",
    initialContinueThreadId: preferredId,
  };
}

export function reconcileDraftAutopilotOnMemberRemoved<
  T extends { readonly implementer: DiscussionAutopilotImplementerConfig },
>(config: T | null, removedIndices: ReadonlyArray<number>, remainingCount: number): T | null {
  if (config === null || remainingCount < 2) return null;
  const member = config.implementer.member;
  if (member === undefined) return config;
  if (removedIndices.includes(member)) return null;
  const shift = removedIndices.filter((index) => index < member).length;
  if (shift === 0) return config;
  return {
    ...config,
    implementer: {
      ...config.implementer,
      member: member - shift,
    },
  };
}

export function resolveDiscussionActiveMemberThreadIds(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "threadId">> | undefined,
): ReadonlyArray<ThreadId> {
  if (!steps || steps.length === 0) return [];
  const seen = new Set<ThreadId>();
  for (const step of steps) {
    if (
      step.status === "running" &&
      step.name.startsWith("reply-") &&
      typeof step.threadId === "string" &&
      step.threadId.length > 0
    ) {
      seen.add(ThreadId.make(step.threadId));
    }
  }
  return [...seen].sort();
}

const AUTOPILOT_IMPL_ENDED_STATUS_RE =
  /^Implementation ended with status "([^"]+)" before submitting a stage report\. You can still review the changes manually\.$/;

export function formatDiscussionAutopilotPauseReason(
  reason: string | undefined,
  resolve: M = mSource,
): string | undefined {
  const trimmed = reason?.trim();
  if (!trimmed) return undefined;
  const endedMatch = AUTOPILOT_IMPL_ENDED_STATUS_RE.exec(trimmed);
  if (endedMatch) {
    const rawStatus = endedMatch[1]!;
    if (rawStatus === "failed") {
      return resolve(
        msg(
          "Implementation failed before submitting a stage report. Resume to continue or review the changes manually.",
        ),
      );
    }
    if (rawStatus === "interrupted") {
      return resolve(
        msg(
          "Implementation was interrupted before submitting a stage report. Resume to continue or review the changes manually.",
        ),
      );
    }
    if (rawStatus === "cancelled") {
      return resolve(
        msg(
          "Implementation was cancelled before submitting a stage report. Resume to continue or review the changes manually.",
        ),
      );
    }
    return resolve(
      msg`Implementation ended (${{ status: rawStatus }}) before submitting a stage report. Resume to continue or review the changes manually.`,
    );
  }
  switch (trimmed) {
    case "Implementation stopped before submitting a stage report. You can still review the changes manually.":
      return resolve(
        msg(
          "Implementation stopped before submitting a stage report. Resume to continue or review the changes manually.",
        ),
      );
    case "Implementation finished without submitting a structured stage report. You can still review the changes manually.":
    case "Implementation finished without submitting a stage report. You can still review the changes manually.":
      return resolve(
        msg(
          "Implementation finished without submitting a stage report. Resume to continue or review the changes manually.",
        ),
      );
    case "Implementation stopped while collecting the stage report. You can still review the changes manually.":
      return resolve(
        msg(
          "Implementation stopped while collecting the stage report. Resume to continue or review the changes manually.",
        ),
      );
    case "Autopilot paused: implementation workspace or model changed.":
      return resolve(
        msg("Autopilot paused because the implementation workspace or model changed."),
      );
    case "Autopilot paused: initiating session or execution authorization changed.":
      return resolve(
        msg("Autopilot paused because the initiating session or execution authorization changed."),
      );
    case "Autopilot paused: discussion changed before dispatching follow-up.":
      return resolve(
        msg("Autopilot paused because the discussion changed before dispatching the next step."),
      );
    case "Autopilot paused: could not dispatch autonomous implementation follow-up.":
      return resolve(
        msg("Autopilot paused because the next autonomous implementation step could not be sent."),
      );
    case "Autopilot paused: discussion was archived, paused, or unlinked.":
      return resolve(
        msg("Autopilot paused because the discussion was archived, paused, or unlinked."),
      );
    case "Autopilot paused because the discussion is paused.":
      return resolve(msg("Autopilot paused because the discussion is paused."));
    case "Autopilot paused because the discussion was archived.":
      return resolve(msg("Autopilot paused because the discussion was archived."));
    case "Autopilot paused: implementation thread is no longer available.":
      return resolve(
        msg("Autopilot paused because the implementation thread is no longer available."),
      );
    case "Autopilot paused: final audit requires a frozen snapshot and independent review before delivery.":
      return resolve(
        msg(
          "Autopilot paused because final audit requires a frozen snapshot and independent review before delivery.",
        ),
      );
    case "Implementation thread was unlinked.":
      return resolve(msg("Autopilot paused because the implementation thread was unlinked."));
    case "Stage passed. Confirm before starting the next stage.":
      return resolve(msg("Stage passed. Confirm before starting the next stage."));
    case "Paused by user.":
      return resolve(msg("Paused by you."));
    case "Stopped by user.":
    case "Emergency stop requested.":
      return resolve(msg("Stopped by you."));
    default:
      return trimmed;
  }
}

export function deriveDiscussionAutopilotDisplay(
  record: DiscussionAutopilotRecord | null | undefined,
  resolve: M = mSource,
  options?: DeriveDiscussionAutopilotDisplayOptions | undefined,
): DiscussionAutopilotDisplay | null {
  if (!record) return null;

  if (record.status === "running") {
    if (record.phase === "discussing") {
      if (options?.hasPendingDiscussionRequest === true) {
        return {
          tone: "warning",
          title: resolve(msg("Autopilot · Waiting on you")),
          description: resolve(
            msg(
              "A discussion member is waiting for your reply or approval before Autopilot can continue.",
            ),
          ),
          badge: resolve(msg({ context: "discussion autopilot status badge" })`Waiting`),
          canPause: true,
          canResume: false,
          canStop: true,
          canStart: false,
          canEditRule: true,
        };
      }
      const badge =
        record.discussionRoundCount > 0
          ? resolve(msg`Round ${{ count: record.discussionRoundCount }}`)
          : resolve(msg({ context: "discussion autopilot status badge" })`Discussing`);
      return {
        tone: "info",
        title: resolve(msg("Autopilot · Discussing")),
        description: resolve(
          msg("Discussing and converging on a plan before launching implementation automatically."),
        ),
        badge,
        canPause: true,
        canResume: false,
        canStop: true,
        canStart: false,
        canEditRule: true,
      };
    }

    const badge =
      record.stageCount > 0 && record.revisionCount > 0
        ? resolve(
            msg`Stage ${{ stage: record.stageCount }} · Rev ${{ revision: record.revisionCount }}`,
          )
        : record.stageCount > 0
          ? resolve(msg`Stage ${{ stage: record.stageCount }}`)
          : resolve(msg({ context: "discussion autopilot status badge" })`Implementing`);
    return {
      tone: "info",
      title: resolve(msg("Autopilot · Implementing")),
      description: resolve(msg("Implementing, reviewing, and advancing stages autonomously.")),
      badge,
      canPause: true,
      canResume: false,
      canStop: true,
      canStart: false,
      canEditRule: true,
    };
  }

  const localizedReason = formatDiscussionAutopilotPauseReason(record.pauseReason, resolve);

  if (record.status === "waiting_on_user") {
    return {
      tone: "warning",
      title: resolve(msg("Autopilot · Waiting on you")),
      description:
        localizedReason ??
        resolve(msg("An approval or user response is needed before Autopilot can continue.")),
      badge: resolve(msg({ context: "discussion autopilot status badge" })`Waiting`),
      canPause: true,
      canResume: false,
      canStop: true,
      canStart: false,
      canEditRule: true,
    };
  }

  if (record.status === "paused") {
    const preflight =
      options?.resumePreflight &&
      (options.resumePreflight.autopilotId === undefined ||
        options.resumePreflight.autopilotId === record.autopilotId)
        ? options.resumePreflight
        : null;
    if (preflight?._tag === "unrecoverable") {
      return {
        tone: "warning",
        title: resolve(msg("Autopilot · Paused")),
        description: formatDiscussionAutopilotResumeUnrecoverableReason(
          preflight.reasonCode,
          preflight.reason,
          resolve,
        ),
        badge: resolve(msg({ context: "discussion autopilot status badge" })`Cannot resume`),
        canPause: false,
        canResume: false,
        resumeActionKind: "none",
        canStop: true,
        canStart: true,
        canEditRule: false,
      };
    }
    if (preflight?._tag === "reauthorize") {
      return {
        tone: "warning",
        title: resolve(msg("Autopilot · Paused")),
        description: resolve(
          msg(
            "Implementation thread settings changed. Confirm the updated settings below to continue this Autopilot run.",
          ),
        ),
        badge: resolve(msg({ context: "discussion autopilot status badge" })`Settings changed`),
        canPause: false,
        canResume: true,
        resumeActionKind: "reauthorize",
        canStop: true,
        canStart: false,
        canEditRule: true,
      };
    }
    const description =
      localizedReason ??
      (record.pauseTriggered === true
        ? resolve(
            msg(
              "Paused because your custom pause rule matched. Review the details and resume when ready.",
            ),
          )
        : resolve(msg("Autopilot is paused. Resume to continue or stop to end this run.")));
    return {
      tone: "warning",
      title: resolve(msg("Autopilot · Paused")),
      description,
      badge:
        record.pauseTriggered === true
          ? resolve(msg({ context: "discussion autopilot status badge" })`Rule matched`)
          : resolve(msg({ context: "discussion autopilot status badge" })`Paused`),
      canPause: false,
      canResume: true,
      resumeActionKind: "resume",
      canStop: true,
      canStart: false,
      canEditRule: true,
    };
  }

  if (record.status === "delivered") {
    return {
      tone: "success",
      title: resolve(msg("Autopilot · Delivered")),
      description:
        record.deliverySummary ??
        resolve(msg("Final independent audit passed and Autopilot completed delivery.")),
      badge: resolve(msg({ context: "discussion autopilot status badge" })`Delivered`),
      canPause: false,
      canResume: false,
      canStop: false,
      canStart: true,
      canEditRule: false,
    };
  }

  return {
    tone: "default",
    title: resolve(msg("Autopilot · Stopped")),
    description:
      localizedReason ?? resolve(msg("Autopilot was stopped. Start a new run when you are ready.")),
    badge: resolve(msg({ context: "discussion autopilot status badge" })`Stopped`),
    canPause: false,
    canResume: false,
    canStop: false,
    canStart: true,
    canEditRule: false,
  };
}

const LEGACY_NO_CHAR_BUDGET_RE =
  /^Attachments leave no character budget within the ([\d,]+)-character input limit and the message was not sent\.$/;
const LEGACY_BUDGET_INPUT_LIMIT_RE =
  /^Current turn and attachments exceed the ([\d,]+)-character input limit \(([\d,]+) \/ ([\d,]+) available chars\) and were not sent\.$/;
const LEGACY_BUDGET_CATCHUP_LIMIT_RE =
  /^Budgeted catch-up exceeded the ([\d,]+)-character input limit\.$/;
const LEGACY_EXPANSION_INPUT_LIMIT_RE =
  /^Input exceeds the ([\d,]+)-character limit \(([\d,]+) chars after expansion\) and was not sent\.$/;
const LEGACY_HISTORY_ATTACHMENT_LIMIT_RE =
  /^Frozen discussion history exceeds the ([\d,]+) MiB file attachment limit\.$/;
const LEGACY_MAX_ATTACHMENTS_RE =
  /^You can attach up to ([\d,]+) files per message or question response\.$/;
const LEGACY_MAX_IMAGE_BYTES_RE =
  /^Images can total up to ([\d,]+) MiB per message or question response\. Use smaller images or send fewer at once\.$/;

function parseFormattedNonNegativeInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw.replaceAll(",", ""));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function formatGroupedInt(value: number): string {
  return value.toLocaleString("en-US");
}

function formatMiBInt(bytes: number): number {
  return Math.max(1, Math.round(bytes / (1024 * 1024)));
}

function formatMiBDecimal(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export interface FormatDiscussionPreSendFailureInput {
  readonly memberDelivery?: DiscussionDeliveryMemberRecord | null | undefined;
  readonly detail?: string | null | undefined;
}

export function formatDiscussionPreSendFailureReason(
  input: FormatDiscussionPreSendFailureInput,
  resolve: M = mSource,
): string | null {
  const delivery = input.memberDelivery;
  if (delivery?.mode === "failed_pre_send") {
    if (delivery.reasonCode === "input_limit_exceeded") {
      const maxInput = delivery.maxInputChars ?? delivery.limitChars;
      const limit = delivery.limitChars;
      const actual = delivery.actualChars ?? delivery.originalChars;
      if (limit === 0 && maxInput !== undefined) {
        return resolve(
          msg`Attachments leave no character budget within the ${{ maxInput: formatGroupedInt(maxInput) }}-character input limit and the message was not sent.`,
        );
      }
      if (
        actual !== undefined &&
        limit !== undefined &&
        maxInput !== undefined &&
        limit !== maxInput
      ) {
        return resolve(
          msg`Current turn and attachments exceed the ${{ maxInput: formatGroupedInt(maxInput) }}-character input limit (${{ actual: formatGroupedInt(actual) }} / ${{ limit: formatGroupedInt(limit) }} available chars) and were not sent.`,
        );
      }
      if (actual !== undefined && maxInput !== undefined) {
        return resolve(
          msg`Input exceeds the ${{ limit: formatGroupedInt(maxInput) }}-character limit (${{ actual: formatGroupedInt(actual) }} chars) and was not sent.`,
        );
      }
      if (maxInput !== undefined) {
        return resolve(
          msg`Input exceeds the ${{ limit: formatGroupedInt(maxInput) }}-character limit and was not sent.`,
        );
      }
      return resolve(msg("Input exceeds the discussion limit."));
    }
    if (delivery.reasonCode === "context_limit_exceeded") {
      return resolve(msg("The selected context exceeds the discussion limit."));
    }
    if (delivery.reasonCode === "attachment_limit_exceeded") {
      if (delivery.maxAttachments !== undefined) {
        if (delivery.attachmentCount !== undefined) {
          return resolve(
            msg`Too many attachments (${{ count: formatGroupedInt(delivery.attachmentCount) }} / ${{ max: formatGroupedInt(delivery.maxAttachments) }} max) and the message was not sent.`,
          );
        }
        return resolve(
          msg`You can attach up to ${{ max: formatGroupedInt(delivery.maxAttachments) }} files per message or question response.`,
        );
      }
      if (delivery.maxTotalImageBytes !== undefined) {
        const limitMiB = formatMiBInt(delivery.maxTotalImageBytes);
        if (delivery.totalImageBytes !== undefined) {
          return resolve(
            msg`Images exceed the ${{ limitMiB: formatGroupedInt(limitMiB) }} MiB total limit (${{ actualMiB: formatMiBDecimal(delivery.totalImageBytes) }} MiB) and were not sent.`,
          );
        }
        return resolve(
          msg`Images can total up to ${{ limitMiB: formatGroupedInt(limitMiB) }} MiB per message or question response. Use smaller images or send fewer at once.`,
        );
      }
      if (delivery.maxHistoryFileBytes !== undefined) {
        const limitMiB = formatMiBInt(delivery.maxHistoryFileBytes);
        return resolve(
          msg`Frozen discussion history exceeds the ${{ limitMiB: formatGroupedInt(limitMiB) }} MiB file attachment limit.`,
        );
      }
    }
  }

  const rawDetail =
    input.detail?.trim() ||
    (delivery?.mode === "failed_pre_send" ? delivery.reason?.trim() : undefined) ||
    "";
  if (!rawDetail) {
    if (
      delivery?.mode === "failed_pre_send" &&
      delivery.reasonCode === "attachment_limit_exceeded"
    ) {
      return resolve(msg("Attachments exceed the discussion limit."));
    }
    return null;
  }

  const noBudgetMatch = LEGACY_NO_CHAR_BUDGET_RE.exec(rawDetail);
  if (noBudgetMatch) {
    const maxInput = parseFormattedNonNegativeInt(noBudgetMatch[1]);
    if (maxInput !== null) {
      return resolve(
        msg`Attachments leave no character budget within the ${{ maxInput: formatGroupedInt(maxInput) }}-character input limit and the message was not sent.`,
      );
    }
  }

  const budgetMatch = LEGACY_BUDGET_INPUT_LIMIT_RE.exec(rawDetail);
  if (budgetMatch) {
    const maxInput = parseFormattedNonNegativeInt(budgetMatch[1]);
    const actual = parseFormattedNonNegativeInt(budgetMatch[2]);
    const limit = parseFormattedNonNegativeInt(budgetMatch[3]);
    if (maxInput !== null && actual !== null && limit !== null) {
      return resolve(
        msg`Current turn and attachments exceed the ${{ maxInput: formatGroupedInt(maxInput) }}-character input limit (${{ actual: formatGroupedInt(actual) }} / ${{ limit: formatGroupedInt(limit) }} available chars) and were not sent.`,
      );
    }
  }

  const catchupLimitMatch = LEGACY_BUDGET_CATCHUP_LIMIT_RE.exec(rawDetail);
  if (catchupLimitMatch) {
    const maxInput = parseFormattedNonNegativeInt(catchupLimitMatch[1]);
    if (maxInput !== null) {
      return resolve(
        msg`Budgeted catch-up exceeded the ${{ maxInput: formatGroupedInt(maxInput) }}-character input limit.`,
      );
    }
  }

  const expansionMatch = LEGACY_EXPANSION_INPUT_LIMIT_RE.exec(rawDetail);
  if (expansionMatch) {
    const limit = parseFormattedNonNegativeInt(expansionMatch[1]);
    const actual = parseFormattedNonNegativeInt(expansionMatch[2]);
    if (limit !== null && actual !== null) {
      return resolve(
        msg`Input exceeds the ${{ limit: formatGroupedInt(limit) }}-character limit (${{ actual: formatGroupedInt(actual) }} chars) and was not sent.`,
      );
    }
  }

  const historyLimitMatch = LEGACY_HISTORY_ATTACHMENT_LIMIT_RE.exec(rawDetail);
  if (historyLimitMatch) {
    const limitMiB = parseFormattedNonNegativeInt(historyLimitMatch[1]);
    if (limitMiB !== null) {
      return resolve(
        msg`Frozen discussion history exceeds the ${{ limitMiB: formatGroupedInt(limitMiB) }} MiB file attachment limit.`,
      );
    }
  }

  const maxAttachmentsMatch = LEGACY_MAX_ATTACHMENTS_RE.exec(rawDetail);
  if (maxAttachmentsMatch) {
    const max = parseFormattedNonNegativeInt(maxAttachmentsMatch[1]);
    if (max !== null) {
      return resolve(
        msg`You can attach up to ${{ max: formatGroupedInt(max) }} files per message or question response.`,
      );
    }
  }

  const maxImageBytesMatch = LEGACY_MAX_IMAGE_BYTES_RE.exec(rawDetail);
  if (maxImageBytesMatch) {
    const limitMiB = parseFormattedNonNegativeInt(maxImageBytesMatch[1]);
    if (limitMiB !== null) {
      return resolve(
        msg`Images can total up to ${{ limitMiB: formatGroupedInt(limitMiB) }} MiB per message or question response. Use smaller images or send fewer at once.`,
      );
    }
  }

  if (rawDetail === "Input exceeds the discussion limit.") {
    return resolve(msg("Input exceeds the discussion limit."));
  }
  if (rawDetail === "The selected context exceeds the discussion limit.") {
    return resolve(msg("The selected context exceeds the discussion limit."));
  }
  if (rawDetail === "The question exceeds the input limit.") {
    return resolve(msg("The question exceeds the input limit."));
  }
  if (rawDetail === "The peer answers exceed the input limit. Nothing was forwarded.") {
    return resolve(msg("The peer answers exceed the input limit. Nothing was forwarded."));
  }

  return rawDetail;
}

export function resolveDiscussionMissingReplyReason(input: {
  readonly memberDelivery?: DiscussionDeliveryMemberRecord | null | undefined;
  readonly turnStopReason?: string | null | undefined;
  readonly runEnded: boolean;
  readonly runDetail?: string | null | undefined;
  readonly resolve?: M | undefined;
}): string | null {
  const resolve = input.resolve ?? mSource;
  if (input.memberDelivery?.mode === "failed_pre_send") {
    const formatted = formatDiscussionPreSendFailureReason(
      { memberDelivery: input.memberDelivery },
      resolve,
    );
    if (formatted !== null) return formatted;
  }
  if (input.turnStopReason?.trim()) {
    return formatDiscussionPreSendFailureReason({ detail: input.turnStopReason }, resolve);
  }
  if (input.runEnded && input.runDetail?.trim()) {
    return formatDiscussionPreSendFailureReason({ detail: input.runDetail }, resolve);
  }
  return null;
}

export { VCS_IMPLEMENTATION_STATUS_MAX_BATCH, VCS_MERGE_CONFLICT_MAX_PATHS };
export type {
  VcsAbortMergeInput,
  VcsAbortMergeResult,
  VcsImplementationCompareTarget,
  VcsImplementationCompareTargetSource,
  VcsImplementationMergeConfidence,
  VcsImplementationMergeState,
  VcsImplementationStatusItem,
  VcsImplementationStatusQueryItem,
  VcsImplementationStatusesInput,
  VcsImplementationStatusesResult,
  VcsMergeBranchFailureReason,
  VcsMergeBranchInput,
  VcsMergeBranchResult,
  VcsMergeBranchStrategy,
};

export type DiscussionImplementationMergeBlockReason =
  | "status_unavailable"
  | "branch_unavailable"
  | "target_unavailable"
  | "target_not_checked_out"
  | "same_branch"
  | "source_dirty"
  | "target_dirty"
  | "operation_in_progress";

export interface DiscussionImplementationMergeReadiness {
  readonly allowed: boolean;
  readonly blockReason: DiscussionImplementationMergeBlockReason | null;
  readonly sourceRef: string | null;
  readonly sourceOid: string | null;
  readonly targetCheckoutPath: string | null;
  readonly targetRef: string | null;
  readonly targetOid: string | null;
}

export type DiscussionWorktreeCleanupBlockReason =
  | "no_worktree"
  | "thread_active"
  | "merge_in_progress"
  | "source_dirty"
  | "detached_unreferenced_head"
  | "status_unknown";

export interface DiscussionWorktreeCleanupReadiness {
  readonly allowed: boolean;
  readonly blockReason: DiscussionWorktreeCleanupBlockReason | null;
}

export interface DiscussionAutopilotDeliveryCompareInfo {
  readonly oid: string | null;
  readonly refName: string | null;
  readonly source: "delivery_compare_base" | "initial_base_fallback" | "unknown";
  readonly differsFromStart: boolean;
}

/**
 * True only when the implementation status response verified an actual target Git checkout.
 * Repo probe failures return `targetCheckoutPath: null` and must never clear unresolved conflicts.
 */
export function isDiscussionImplementationStatusVerifiedCheckout(
  status: VcsImplementationStatusItem | null | undefined,
): boolean {
  return (
    status != null &&
    typeof status.targetCheckoutPath === "string" &&
    status.targetCheckoutPath.trim().length > 0
  );
}

/**
 * True only when Git ancestry confirms the source commit is already in the target branch history
 * and no uncommitted edits or active merge conflict remain. Unknown status is never treated as merged.
 */
export function isDiscussionImplementationVerifiedIncluded(
  status: VcsImplementationStatusItem | null | undefined,
): boolean {
  if (!status) return false;
  if (status.mergeState !== "included_in_target" || status.confidence !== "verified_ancestry") {
    return false;
  }
  if (status.mergeInProgress) return false;
  return status.worktreePresent ? status.dirty === false : status.dirty !== true;
}

/**
 * Evaluates whether a local branch merge confirmation can be submitted from the latest status snapshot.
 * Omit `desiredTargetRef` for normal merges into the currently checked-out project branch; Autopilot's
 * `deliveryCompareRef` is a comparison baseline, not a mandatory merge target.
 */
export function canConfirmDiscussionImplementationMerge(
  status: VcsImplementationStatusItem | null | undefined,
  options?: { readonly desiredTargetRef?: string | null | undefined },
): DiscussionImplementationMergeReadiness {
  if (!status) {
    return {
      allowed: false,
      blockReason: "status_unavailable",
      sourceRef: null,
      sourceOid: null,
      targetCheckoutPath: null,
      targetRef: null,
      targetOid: null,
    };
  }
  const sourceRef = status.branch;
  const sourceOid = status.sourceOid;
  const targetCheckoutPath = status.targetCheckoutPath;
  const targetRef = status.targetBranch;
  const targetOid = status.targetBranchOid;
  const base = {
    sourceRef,
    sourceOid,
    targetCheckoutPath,
    targetRef,
    targetOid,
  };
  if (status.mergeInProgress) {
    return { ...base, allowed: false, blockReason: "operation_in_progress" };
  }
  if (!sourceRef || !sourceOid) {
    return { ...base, allowed: false, blockReason: "branch_unavailable" };
  }
  if (!targetCheckoutPath || !targetRef || !targetOid) {
    return { ...base, allowed: false, blockReason: "target_unavailable" };
  }
  const desired = options?.desiredTargetRef?.trim();
  if (desired && desired !== targetRef) {
    return { ...base, allowed: false, blockReason: "target_not_checked_out" };
  }
  if (sourceRef === targetRef) {
    return { ...base, allowed: false, blockReason: "same_branch" };
  }
  if (status.worktreePresent && status.dirty === true) {
    return { ...base, allowed: false, blockReason: "source_dirty" };
  }
  if (status.worktreePresent && status.dirty === null) {
    return { ...base, allowed: false, blockReason: "status_unavailable" };
  }
  if (status.targetDirty === true) {
    return { ...base, allowed: false, blockReason: "target_dirty" };
  }
  if (status.targetDirty === null) {
    return { ...base, allowed: false, blockReason: "status_unavailable" };
  }
  return { ...base, allowed: true, blockReason: null };
}

/**
 * Evaluates whether separate worktree cleanup (without branch deletion) is safe to confirm.
 */
export function canConfirmDiscussionWorktreeCleanup(
  status: VcsImplementationStatusItem | null | undefined,
  options?: { readonly isThreadActive?: boolean | undefined },
): DiscussionWorktreeCleanupReadiness {
  if (!status || !status.worktreePresent) {
    return { allowed: false, blockReason: "no_worktree" };
  }
  if (options?.isThreadActive === true) {
    return { allowed: false, blockReason: "thread_active" };
  }
  if (status.mergeInProgress) {
    return { allowed: false, blockReason: "merge_in_progress" };
  }
  if (status.dirty === true) {
    return { allowed: false, blockReason: "source_dirty" };
  }
  if (status.headDetachedUnreferenced === true) {
    return { allowed: false, blockReason: "detached_unreferenced_head" };
  }
  if (status.dirty !== false) {
    return { allowed: false, blockReason: "status_unknown" };
  }
  return { allowed: true, blockReason: null };
}

/**
 * Splits implementation rows into active vs verified-included completed rows while keeping
 * running, dirty, ahead, or unknown rows visible in the active list.
 */
export function partitionDiscussionImplementationRows<T>(
  rows: ReadonlyArray<T>,
  getStatus: (row: T) => VcsImplementationStatusItem | null | undefined,
  options?: { readonly isActive?: (row: T) => boolean | undefined },
): { readonly active: T[]; readonly completed: T[] } {
  const active: T[] = [];
  const completed: T[] = [];
  for (const row of rows) {
    if (options?.isActive?.(row) === true) {
      active.push(row);
      continue;
    }
    if (isDiscussionImplementationVerifiedIncluded(getStatus(row))) {
      completed.push(row);
    } else {
      active.push(row);
    }
  }
  return { active, completed };
}

/**
 * Resolves the effective delivery comparison baseline for Autopilot, falling back cleanly to
 * `initialBaseRef` for legacy records created before start commit and delivery base were split.
 */
export function resolveAutopilotDeliveryCompareBase(
  record:
    | Pick<
        DiscussionAutopilotRecord,
        "initialBaseRef" | "deliveryCompareBase" | "deliveryCompareRef"
      >
    | null
    | undefined,
): DiscussionAutopilotDeliveryCompareInfo {
  const deliveryOid = record?.deliveryCompareBase?.trim() || null;
  const startOid = record?.initialBaseRef?.trim() || null;
  const refName = record?.deliveryCompareRef?.trim() || null;
  if (deliveryOid !== null) {
    return {
      oid: deliveryOid,
      refName,
      source: "delivery_compare_base",
      differsFromStart: startOid !== null && deliveryOid.toLowerCase() !== startOid.toLowerCase(),
    };
  }
  if (startOid !== null) {
    return {
      oid: startOid,
      refName,
      source: "initial_base_fallback",
      differsFromStart: false,
    };
  }
  return {
    oid: null,
    refName,
    source: "unknown",
    differsFromStart: false,
  };
}

export const DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS =
  VCS_IMPLEMENTATION_STATUS_MAX_BATCH * 5;

/**
 * Splits a deduplicated implementation status query list into bounded server-safe RPC chunks
 * of at most `VCS_IMPLEMENTATION_STATUS_MAX_BATCH` items (capped at 100 items total).
 */
export function chunkDiscussionImplementationStatusQueryItems(
  items: ReadonlyArray<VcsImplementationStatusQueryItem>,
  chunkSize: number = VCS_IMPLEMENTATION_STATUS_MAX_BATCH,
): VcsImplementationStatusQueryItem[][] {
  const safeChunkSize = Math.max(1, Math.min(VCS_IMPLEMENTATION_STATUS_MAX_BATCH, chunkSize));
  const capped = items.slice(0, DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS);
  const chunks: VcsImplementationStatusQueryItem[][] = [];
  for (let offset = 0; offset < capped.length; offset += safeChunkSize) {
    chunks.push(capped.slice(offset, offset + safeChunkSize));
  }
  return chunks;
}

/**
 * Builds a bounded, deduplicated batch request for visible implementation rows, prioritizing
 * active rows ahead of completed rows and supporting `maxItems` up to 100 for chunked RPCs.
 */
export function buildDiscussionImplementationStatusQueryItems(
  rows: ReadonlyArray<{
    readonly id: string;
    readonly projectCwd: string | null | undefined;
    readonly worktreePath?: string | null | undefined;
    readonly branch?: string | null | undefined;
    readonly compareTargetRef?: string | null | undefined;
    readonly priority?: "active" | "completed" | undefined;
  }>,
  options?: {
    readonly excludeIds?: ReadonlySet<string> | undefined;
    readonly maxItems?: number | undefined;
  },
): VcsImplementationStatusQueryItem[] {
  const limit =
    options?.maxItems === undefined
      ? VCS_IMPLEMENTATION_STATUS_MAX_BATCH
      : Math.max(
          1,
          Math.min(
            DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS,
            Math.floor(options.maxItems),
          ),
        );
  const orderedRows: Array<(typeof rows)[number]> = [];
  const deferredRows: Array<(typeof rows)[number]> = [];
  for (const row of rows) {
    if (row.priority === "completed") deferredRows.push(row);
    else orderedRows.push(row);
  }
  const combined = deferredRows.length === 0 ? orderedRows : [...orderedRows, ...deferredRows];
  const items: VcsImplementationStatusQueryItem[] = [];
  const seen = new Set<string>();
  const excluded = options?.excludeIds;
  for (const row of combined) {
    if (items.length >= limit) break;
    const id = row.id.trim();
    const projectCwd = row.projectCwd?.trim();
    if (!id || !projectCwd || seen.has(id) || excluded?.has(id) === true) continue;
    seen.add(id);
    const worktreePath = row.worktreePath?.trim() || null;
    const branch = row.branch?.trim() || null;
    const compareTargetRef = row.compareTargetRef?.trim() || null;
    items.push({
      id,
      projectCwd,
      ...(worktreePath !== null ? { worktreePath } : {}),
      ...(branch !== null ? { branch } : {}),
      ...(compareTargetRef !== null ? { compareTargetRef } : {}),
    });
  }
  return items;
}
