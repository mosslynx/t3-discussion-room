import {
  MAX_DISCUSSION_FOLLOW_UPS,
  MIN_DISCUSSION_FOLLOW_UPS,
  discussionAudienceOf,
  getProviderAttachmentLimitError,
  type DiscussionMessage,
} from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

export function discussionTitle(question: string, maxChars = 48): string {
  const plain = replaceComposerContextReferences(question, (entry) => entry.label);
  const firstLine = plain.split(/\r?\n/).find((line) => line.trim()) ?? "";
  const normalized = firstLine.replace(/\s+/g, " ").trim();
  const body = normalized.replace(/^(?:@[\p{L}\p{N}_.-]+[\s,:，：]*)+/u, "").trim() || normalized;
  const chars = Array.from(body);
  if (chars.length <= maxChars) return body;
  const sentenceEnd = chars.findIndex((char) => /[。？！?!]/.test(char));
  if (sentenceEnd >= 11 && sentenceEnd + 1 <= maxChars)
    return chars.slice(0, sentenceEnd + 1).join("");
  let shortened = chars.slice(0, Math.max(0, maxChars - 1)).join("");
  const lastSpace = shortened.lastIndexOf(" ");
  if (lastSpace >= 12) shortened = shortened.slice(0, lastSpace);
  return `${shortened.trimEnd()}…`;
}

export function discussionMessageProblem(
  message: DiscussionMessage,
  membersCount: number,
  canQuote: (name: string) => boolean,
  canShare: (name: string) => boolean = () => false,
  removedMembers: ReadonlyArray<number> = [],
) {
  const { recipients, visibility, automatic, models, quotes, shares = [] } = message;
  const removed = new Set(removedMembers);
  const activeMembers = Array.from({ length: membersCount }, (_, i) => i).filter(
    (index) => !removed.has(index),
  );
  if (
    removed.size !== removedMembers.length ||
    removedMembers.some(
      (index) => !Number.isInteger(index) || index < 0 || index >= membersCount,
    ) ||
    !activeMembers.length
  )
    return "Choose a valid set of active members.";
  const audience =
    message.audience === undefined && visibility !== "single"
      ? activeMembers
      : discussionAudienceOf(message, membersCount);
  const audienceSet = new Set(audience);
  const materials = message.materials;
  if (materials) {
    const problem = getProviderAttachmentLimitError(materials.attachments);
    if (problem) return problem;
    if (
      materials.context?.guest ||
      materials.context?.records.some(
        (record) =>
          record.kind === "thread" ||
          record.kind === "discussion" ||
          record.kind === "environment" ||
          record.kind === "response",
      )
    )
      return "Select and share the text instead of a link to another conversation.";
  }
  if (
    audienceSet.size !== audience.length ||
    audience.some((index) => index < 0 || index >= membersCount || removed.has(index)) ||
    recipients.some((index) => !audienceSet.has(index)) ||
    (visibility === "public" &&
      (audience.length !== activeMembers.length ||
        audience.some((index, i) => index !== activeMembers[i]))) ||
    (visibility === "single" && audience.length !== 1) ||
    (visibility === "group" && (audience.length < 2 || audience.length >= membersCount)) ||
    (automatic && audience.length < 2)
  )
    return "Choose a valid audience and speakers within it.";
  if (new Set(shares).size !== shares.length || shares.some((key) => !canShare(key)))
    return "Only existing messages from this discussion can be shared.";
  if (message.shareOnly && (!shares.length || visibility === "independent" || automatic))
    return "Choose messages to share without requesting a reply.";
  if (message.includeHistory && visibility !== "independent")
    return "Choose independent answers to include prior discussion.";
  if (message.followUps !== undefined) {
    if (!automatic) return "Enable follow-ups first.";
    if (
      !Number.isInteger(message.followUps) ||
      message.followUps < MIN_DISCUSSION_FOLLOW_UPS ||
      message.followUps > MAX_DISCUSSION_FOLLOW_UPS
    )
      return `Choose between ${MIN_DISCUSSION_FOLLOW_UPS} and ${MAX_DISCUSSION_FOLLOW_UPS} follow-ups.`;
  }
  if (message.autoSummarize !== undefined) {
    if (
      !automatic &&
      message.reviewTarget?.requiresVerdict !== true &&
      message.autopilotTurn === undefined
    )
      return "Enable follow-ups to automatically summarize a turn.";
    if (typeof message.autoSummarize === "number" && !audienceSet.has(message.autoSummarize))
      return "Choose a member of this turn's audience to summarize it.";
  }
  if (models.length !== membersCount || new Set(recipients).size !== recipients.length) {
    return "Choose members of this discussion once each.";
  }
  if (visibility === "single" && recipients.length !== 1)
    return "Choose one member for a private message.";
  if (visibility === "independent" && recipients.length < 2)
    return "Choose at least two independent respondents.";
  if (
    (visibility !== "public" && quotes.length) ||
    (automatic && visibility !== "public" && visibility !== "group")
  )
    return "Choose a shared conversation for follow-ups or public quotes.";
  if (new Set(quotes).size !== quotes.length || quotes.some((key) => !canQuote(key))) {
    return "Only completed independent replies from this discussion can be shared.";
  }
  return null;
}

export const discussionStopKey = (turn: number) => `discussion-stop-${turn}`;
