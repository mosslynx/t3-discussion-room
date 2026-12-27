import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { fileBasename } from "@t3tools/shared/path";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { discussionDisplayTitle } from "./discussion.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import type { ThreadOpenLedger, ThreadSearchShell } from "./state/threadSearch.ts";

const COMPOSER_THREAD_RESULT_LIMIT = 5;
const COMPOSER_DISCUSSION_RESULT_LIMIT = 5;

export type ComposerProjectCandidate = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot" | "archivedAt" | "isScratch"
>;

export function matchComposerProjectItems(input: {
  projects: ReadonlyArray<ComposerProjectCandidate>;
  environmentId: EnvironmentId;
  query: string;
}) {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const exact: ComposerProjectCandidate[] = [];
  const partial: ComposerProjectCandidate[] = [];
  for (const project of input.projects) {
    if (project.environmentId !== input.environmentId || project.archivedAt || project.isScratch)
      continue;
    const title = foldSearchQuery(project.title);
    // Match the project's own folder; its parent folders are shared with every other project.
    const folder = foldSearchQuery(fileBasename(project.workspaceRoot));
    if (title === query || folder === query) exact.push(project);
    else if (title.includes(query) || folder.includes(query)) partial.push(project);
  }
  return exact
    .concat(partial)
    .slice(0, 5)
    .map((project) => ({
      id: `project:${project.environmentId}:${project.id}`,
      type: "path" as const,
      path: project.workspaceRoot,
      label: project.title,
      description: project.workspaceRoot,
    }));
}

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage"> &
  Partial<Pick<EnvironmentThreadShell, "delegatedFrom" | "handoff" | "workflowRun" | "deletedAt">>;

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
}

/**
 * Threads to reference from the composer, matched and ranked like the command
 * palette, without subagent threads or other threads' side chats. The agent reads threads
 * on its own server and on the machines it links to, so candidates stay within those, and a
 * linked machine's threads say which machine they are on.
 */
export function matchComposerThreadItems(
  input: {
    shells: ReadonlyArray<ComposerThreadCandidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeThreadId: ThreadId | null;
    excludeDiscussionMemberThreads?: boolean | undefined;
    allowEmptyQuery?: boolean | undefined;
    limit?: number | undefined;
    query: string;
    /** Recency is measured against this time. */
    now: number;
    /** This client's own opens, which rank like the palette's. */
    threadOpens: ThreadOpenLedger;
  },
  resolve: M = mSource,
): ComposerThreadItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0 && input.allowEmptyQuery !== true) return [];
  const limit = input.limit ?? COMPOSER_THREAD_RESULT_LIMIT;
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage.sideChat === true &&
    shell.environmentId === input.environmentId &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    shell.latestUserMessageAt !== null;
  const candidates = input.shells.filter(
    (shell) =>
      (shell.environmentId === input.environmentId ||
        input.linkedEnvironments.has(shell.environmentId)) &&
      !(shell.environmentId === input.environmentId && shell.id === input.excludeThreadId) &&
      shell.archivedAt === null &&
      (shell.deletedAt === undefined || shell.deletedAt === null) &&
      shell.handoff?.state !== "departed" &&
      shell.delegatedFrom == null &&
      !(input.excludeDiscussionMemberThreads === true && shell.workflowRun?.discussion === true) &&
      (isListedThreadLineage(shell.lineage) || isOwnSideChat(shell)),
  );
  const ordered =
    query.length === 0
      ? [...candidates].sort((left, right) => {
          const rightTs = Date.parse(right.updatedAt || right.createdAt) || 0;
          const leftTs = Date.parse(left.updatedAt || left.createdAt) || 0;
          return rightTs - leftTs;
        })
      : rankSearchItems(candidates, (shell, options) =>
          scoreThreadSearch(query, input.threadOpens.subject(shell, null), input.now, {
            ...options,
            picks: false,
          }),
        ).map(({ item }) => item);
  return ordered.slice(0, limit).map((shell) => {
    const machine =
      shell.environmentId === input.environmentId
        ? undefined
        : input.linkedEnvironments.get(shell.environmentId);
    return {
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread",
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: isOwnSideChat(shell)
        ? resolve(msg("Side chat"))
        : machine === undefined
          ? resolve(msg({ context: "noun, search result type" })`Thread`)
          : resolve(msg`Thread on ${{ machine }}`),
    };
  });
}

export interface ComposerDiscussionCandidate {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archived?: boolean | undefined;
}

export interface ComposerDiscussionItem {
  readonly id: string;
  readonly type: "discussion";
  readonly discussion: {
    readonly environmentId: EnvironmentId;
    readonly runId: string;
  };
  readonly label: string;
  readonly description: string;
}

function scoreDiscussionSearch(query: string, title: string, updatedAt: string, now: number) {
  const foldedTitle = foldSearchQuery(title);
  if (!foldedTitle.includes(query)) return null;
  const startsWith = foldedTitle.startsWith(query);
  const wordStart =
    !startsWith &&
    (foldedTitle.includes(` ${query}`) ||
      foldedTitle.includes(`/${query}`) ||
      foldedTitle.includes(`-${query}`) ||
      foldedTitle.includes(`_${query}`));
  const updatedMs = Date.parse(updatedAt);
  const ageDays = Number.isNaN(updatedMs) ? 365 : Math.max(0, (now - updatedMs) / 86_400_000);
  const recencyBonus = Math.max(0, 100 - Math.min(ageDays, 100));
  return (startsWith ? 3_000 : wordStart ? 2_000 : 1_000) + recencyBonus;
}

/**
 * Discussions to reference from the composer (normal threads and discussion rooms).
 * Excludes archived discussions and the currently open discussion (`excludeRunId`).
 */
export function matchComposerDiscussionItems(
  input: {
    discussions: ReadonlyArray<ComposerDiscussionCandidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. Pass empty map for discussion rooms. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeRunId?: string | null | undefined;
    allowEmptyQuery?: boolean | undefined;
    limit?: number | undefined;
    query: string;
    now: number;
  },
  resolve: M = mSource,
): ComposerDiscussionItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0 && input.allowEmptyQuery !== true) return [];
  const limit = input.limit ?? COMPOSER_DISCUSSION_RESULT_LIMIT;
  const candidates = input.discussions.filter(
    (discussion) =>
      discussion.archived !== true &&
      (discussion.environmentId === input.environmentId ||
        input.linkedEnvironments.has(discussion.environmentId)) &&
      !(
        discussion.environmentId === input.environmentId &&
        input.excludeRunId != null &&
        discussion.runId === input.excludeRunId
      ),
  );
  const fallbackLabel = resolve(msg({ context: "noun, search result type" })`Discussion`);
  const ordered =
    query.length === 0
      ? [...candidates]
          .sort((left, right) => {
            const rightTs = Date.parse(right.updatedAt) || 0;
            const leftTs = Date.parse(left.updatedAt) || 0;
            return rightTs - leftTs;
          })
          .map((discussion) => ({
            discussion,
            label: discussionDisplayTitle(discussion.title) || fallbackLabel,
          }))
      : candidates
          .flatMap((discussion) => {
            const label = discussionDisplayTitle(discussion.title) || fallbackLabel;
            const score = scoreDiscussionSearch(query, label, discussion.updatedAt, input.now);
            return score === null ? [] : [{ discussion, label, score }];
          })
          .sort(
            (left, right) =>
              right.score - left.score ||
              (Date.parse(right.discussion.updatedAt) || 0) -
                (Date.parse(left.discussion.updatedAt) || 0),
          );
  return ordered.slice(0, limit).map(({ discussion, label }) => {
    const machine =
      discussion.environmentId === input.environmentId
        ? undefined
        : input.linkedEnvironments.get(discussion.environmentId);
    return {
      id: `discussion:${discussion.environmentId}:${discussion.runId}`,
      type: "discussion",
      discussion: { environmentId: discussion.environmentId, runId: discussion.runId },
      label,
      description:
        machine === undefined ? fallbackLabel : resolve(msg`Discussion on ${{ machine }}`),
    };
  });
}

export interface ComposerEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export interface ComposerEnvironmentItem {
  readonly id: string;
  readonly type: "environment";
  readonly environmentId: EnvironmentId;
  readonly machine: EnvironmentMachineKind;
  readonly label: string;
  readonly description: string;
}

/**
 * The machines the `@` picker offers, so the agent can link or work there: the client's paired
 * machines and those the composer's environment links to. The composer's own environment is
 * left out. Like threads, they need a query: bare `@` stays a file picker.
 */
export function matchComposerEnvironmentItems(
  input: {
    environments: ReadonlyArray<ComposerEnvironmentCandidate>;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    environmentId: EnvironmentId;
    query: string;
  },
  resolve: M = mSource,
): ComposerEnvironmentItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const paired = new Set(input.environments.map((environment) => environment.environmentId));
  const linkedOnly = Array.from(input.linkedEnvironments, ([environmentId, label]) => ({
    environmentId,
    label,
    machine: "server" as const,
  })).filter((environment) => !paired.has(environment.environmentId));
  return [...input.environments, ...linkedOnly]
    .filter(
      (environment) =>
        environment.environmentId !== input.environmentId &&
        foldSearchQuery(environment.label).includes(query),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg({ context: "noun, search result type" })`Machine`),
    }));
}
