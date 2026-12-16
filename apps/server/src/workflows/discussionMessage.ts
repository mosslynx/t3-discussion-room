import {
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
  members: number,
  canQuote: (name: string) => boolean,
  canShare: (name: string) => boolean = () => false,
) {
  const { recipients, visibility, automatic, models, quotes, shares = [] } = message;
  const audience = discussionAudienceOf(message, members);
  const materials = message.materials;
  if (materials) {
    const problem = getProviderAttachmentLimitError(materials.attachments);
    if (problem) return problem;
    if (
      materials.context?.guest ||
      materials.context?.records.some(
        (record) =>
          record.kind === "thread" || record.kind === "environment" || record.kind === "response",
      )
    )
      return "Select and share the text instead of a link to another conversation.";
  }
  if (
    new Set(audience).size !== audience.length ||
    audience.some((index) => index >= members) ||
    recipients.some((index) => !audience.includes(index)) ||
    (visibility === "public" && audience.length !== members) ||
    (visibility === "single" && audience.length !== 1) ||
    (visibility === "group" && (audience.length < 2 || audience.length >= members))
  )
    return "Choose a valid audience and speakers within it.";
  if (new Set(shares).size !== shares.length || shares.some((key) => !canShare(key)))
    return "Only existing messages from this discussion can be shared.";
  if (message.shareOnly && (!shares.length || visibility === "independent" || automatic))
    return "Choose messages to share without requesting a reply.";
  if (message.includeHistory && visibility !== "independent")
    return "Choose independent answers to include prior discussion.";
  if (message.followUps && !automatic) return "Enable follow-ups first.";
  if (message.autoSummarize !== undefined) {
    if (!automatic) return "Enable follow-ups to automatically summarize a turn.";
    if (message.autoSummarize >= members || !audience.includes(message.autoSummarize))
      return "Choose a member of this turn's audience to summarize it.";
  }
  if (
    models.length !== members ||
    recipients.some((index) => index >= members) ||
    new Set(recipients).size !== recipients.length
  ) {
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
