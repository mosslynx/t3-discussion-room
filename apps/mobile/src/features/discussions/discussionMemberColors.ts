import {
  discussionMemberAccent,
  discussionMemberColorSlot,
  parseDiscussionMemberMentionHref,
} from "@t3tools/client-runtime/discussion";

import type { MarkdownLinkCustomization } from "../../native/SelectableMarkdownText";

const DISCUSSION_MEMBER_MENTION_PILL_CLASSES = [
  "border-cyan-500/30 bg-cyan-500/12",
  "border-violet-500/30 bg-violet-500/12",
  "border-emerald-500/30 bg-emerald-500/12",
  "border-amber-500/30 bg-amber-500/12",
  "border-fuchsia-500/30 bg-fuchsia-500/12",
  "border-indigo-500/30 bg-indigo-500/12",
] as const;

// Adaptive tokens follow both light/dark and registered custom Uniwind themes without dark: prefixes.
const DISCUSSION_MEMBER_MENTION_TEXT_CLASSES = [
  "text-adaptive-sky-700-300",
  "text-adaptive-violet-700-300",
  "text-adaptive-emerald-700-300",
  "text-adaptive-amber-700-300",
  "text-adaptive-fuchsia-600-300",
  "text-adaptive-indigo-700-300",
] as const;

export function discussionMemberMentionPillClasses(memberIndex: number): string {
  return DISCUSSION_MEMBER_MENTION_PILL_CLASSES[discussionMemberColorSlot(memberIndex)]!;
}

export function discussionMemberMentionTextClass(memberIndex: number): string {
  return DISCUSSION_MEMBER_MENTION_TEXT_CLASSES[discussionMemberColorSlot(memberIndex)]!;
}

export function findDiscussionMemberIndexByName(
  members: ReadonlyArray<{ readonly name: string }>,
  name: string,
): number {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return -1;
  return members.findIndex((member) => member.name.trim().toLowerCase() === normalized);
}

export function createDiscussionMentionLinkCustomization(
  members: ReadonlyArray<{ readonly name: string }>,
): (href: string) => MarkdownLinkCustomization | undefined {
  return (href) => {
    const memberIndex = parseDiscussionMemberMentionHref(href);
    if (memberIndex === null) return undefined;
    const memberName = members[memberIndex]?.name.trim();
    if (!memberName) return undefined;
    return {
      label: `@${memberName}`,
      chip: {
        accent: discussionMemberAccent(memberIndex),
        tintsIcon: false,
      },
    };
  };
}

export function handleDiscussionMarkdownLinkPress(
  href: string,
  onExternalLinkPress: (href: string) => void,
  onMemberMentionPress?: (memberIndex: number) => void,
): void {
  const memberIndex = parseDiscussionMemberMentionHref(href);
  if (memberIndex !== null) {
    onMemberMentionPress?.(memberIndex);
    return;
  }
  onExternalLinkPress(href);
}
