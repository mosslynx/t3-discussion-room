import { createContext, type ReactNode } from "react";
import { discussionMemberColorSlot, findDiscussionMemberMentions } from "./discussion.logic";

export interface DiscussionMentionMember {
  readonly name: string;
}

const EMPTY_DISCUSSION_MENTION_MEMBERS: ReadonlyArray<DiscussionMentionMember> = Object.freeze([]);

export const DiscussionMentionMembersContext = createContext<
  ReadonlyArray<DiscussionMentionMember>
>(EMPTY_DISCUSSION_MENTION_MEMBERS);

interface DiscussionMemberMentionPalette {
  readonly badge: string;
  readonly text: string;
  readonly dot: string;
}

// Aligned with DISCUSSION_MEMBER_ACCENTS order (cyan, violet, emerald, amber, fuchsia, indigo).
const DISCUSSION_MEMBER_MENTION_PALETTE: ReadonlyArray<DiscussionMemberMentionPalette> = [
  {
    badge:
      "bg-cyan-500/12 text-cyan-800 ring-1 ring-inset ring-cyan-500/25 dark:bg-cyan-400/15 dark:text-cyan-300 dark:ring-cyan-400/30",
    text: "text-cyan-800 dark:text-cyan-300",
    dot: "bg-cyan-600 dark:bg-cyan-400",
  },
  {
    badge:
      "bg-violet-500/12 text-violet-700 ring-1 ring-inset ring-violet-500/25 dark:bg-violet-400/15 dark:text-violet-300 dark:ring-violet-400/30",
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-600 dark:bg-violet-400",
  },
  {
    badge:
      "bg-emerald-500/12 text-emerald-800 ring-1 ring-inset ring-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/30",
    text: "text-emerald-800 dark:text-emerald-300",
    dot: "bg-emerald-600 dark:bg-emerald-400",
  },
  {
    badge:
      "bg-amber-500/12 text-amber-800 ring-1 ring-inset ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/30",
    text: "text-amber-800 dark:text-amber-300",
    dot: "bg-amber-600 dark:bg-amber-400",
  },
  {
    badge:
      "bg-fuchsia-500/12 text-fuchsia-700 ring-1 ring-inset ring-fuchsia-500/25 dark:bg-fuchsia-400/15 dark:text-fuchsia-300 dark:ring-fuchsia-400/30",
    text: "text-fuchsia-700 dark:text-fuchsia-300",
    dot: "bg-fuchsia-600 dark:bg-fuchsia-400",
  },
  {
    badge:
      "bg-indigo-500/12 text-indigo-700 ring-1 ring-inset ring-indigo-500/25 dark:bg-indigo-400/15 dark:text-indigo-300 dark:ring-indigo-400/30",
    text: "text-indigo-700 dark:text-indigo-300",
    dot: "bg-indigo-600 dark:bg-indigo-400",
  },
];

const BADGE_BASE_CLASS = "inline rounded-md px-1 py-0.5 font-medium box-decoration-clone";

export function discussionMemberMentionBadgeClass(memberIndex: number): string {
  const slot = discussionMemberColorSlot(memberIndex);
  return `${BADGE_BASE_CLASS} ${DISCUSSION_MEMBER_MENTION_PALETTE[slot]!.badge}`;
}

export function discussionMemberMentionTextClass(memberIndex: number): string {
  const slot = discussionMemberColorSlot(memberIndex);
  return DISCUSSION_MEMBER_MENTION_PALETTE[slot]!.text;
}

export function discussionMemberDotClass(memberIndex: number): string {
  const slot = discussionMemberColorSlot(memberIndex);
  return DISCUSSION_MEMBER_MENTION_PALETTE[slot]!.dot;
}

export function findDiscussionMemberIndexByName(
  members: ReadonlyArray<DiscussionMentionMember>,
  name: string | null | undefined,
): number {
  const target = name?.trim().toLowerCase();
  if (!target) return -1;
  return members.findIndex((member) => member.name.trim().toLowerCase() === target);
}

export function DiscussionMemberMentionText({
  text,
  members,
}: {
  readonly text: string;
  readonly members: ReadonlyArray<DiscussionMentionMember>;
}) {
  const matches = findDiscussionMemberMentions(text, members);
  if (matches.length === 0) {
    return <>{text}</>;
  }
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) {
      nodes.push(text.slice(cursor, match.start));
    }
    nodes.push(
      <span
        key={`${match.start}:${match.memberIndex}`}
        data-discussion-member-mention={match.memberIndex}
        className={discussionMemberMentionBadgeClass(match.memberIndex)}
      >
        {match.raw}
      </span>,
    );
    cursor = match.end;
  }
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return <>{nodes}</>;
}
