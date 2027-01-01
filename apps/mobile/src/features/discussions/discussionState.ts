import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  buildDiscussionReviewDefaultPrompt,
  discussionDisplayTitle,
  findDiscussionSourcesFromMessages,
  resolveDiscussionReviewStagedState,
  resolveNewDiscussionProjects,
  type DiscussionImplementationThreadShell,
  type NewDiscussionProjectOption,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import {
  DISCUSSION_WORKFLOW,
  isDiscussionArchived,
  isDiscussionPinned,
  resolveDiscussionImplementationThreads,
  type DiscussionAction,
  type DiscussionInput,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { CommonActions, StackActions, useNavigation } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { msg, useGT, useMessages, type M } from "gt-react-native";
import { useContext, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useServerConfigs } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, startOpeningEnvironmentThread } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useWorkspaceEnvironments } from "../../state/workspace";
import type {
  DiscussionAudience,
  DiscussionListMode,
  DiscussionModelPickerSession,
} from "./contracts";
import {
  canReopenDiscussion,
  clearPickerSessionForOwner,
  clearPickerSessionIfMatch,
  discussionDestructiveStateSnapshot,
  isDestructiveSnapshotUnchanged,
  isDiscussionRunActiveForArchive,
  normalizeBaseRefSha,
  resolveFilteredProjectKeys,
  selectDiscussionSourceCandidates,
  verifyDiscussionImplementationSource,
  type DiscussionDestructiveSnapshot,
  type VerifiedDiscussionImplementationSource,
} from "./discussionHelpers";
import { isActiveDiscussionRoute } from "./discussionLinking";

export const discussionListModeAtom = Atom.make<DiscussionListMode>("threads").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:discussion-list-mode"),
);

export const discussionModelPickerSessionAtom = Atom.make<DiscussionModelPickerSession | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("mobile:discussion-model-picker-session"));

export function startDiscussionModelPickerSession(session: DiscussionModelPickerSession): void {
  appAtomRegistry.set(discussionModelPickerSessionAtom, session);
}

export function updateDiscussionModelPickerSession(
  updater: (current: DiscussionModelPickerSession | null) => DiscussionModelPickerSession | null,
): void {
  const current = appAtomRegistry.get(discussionModelPickerSessionAtom);
  appAtomRegistry.set(discussionModelPickerSessionAtom, updater(current));
}

const pendingPickerTimersByOwner = new Map<string, ReturnType<typeof setTimeout>>();

export function cancelPendingDiscussionModelPicker(ownerKey: string): void {
  const timer = pendingPickerTimersByOwner.get(ownerKey);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingPickerTimersByOwner.delete(ownerKey);
  }
}

export function scheduleDiscussionModelPicker(
  ownerKey: string,
  open: () => void,
  delayMs = 120,
): void {
  cancelPendingDiscussionModelPicker(ownerKey);
  const timer = setTimeout(() => {
    pendingPickerTimersByOwner.delete(ownerKey);
    open();
  }, delayMs);
  pendingPickerTimersByOwner.set(ownerKey, timer);
}

export function clearDiscussionModelPickerSessionIfMatch(sessionId: string): void {
  const current = appAtomRegistry.get(discussionModelPickerSessionAtom);
  const next = clearPickerSessionIfMatch(current, sessionId);
  if (next !== current) {
    appAtomRegistry.set(discussionModelPickerSessionAtom, next);
  }
}

export function clearDiscussionModelPickerSessionsForOwner(ownerKey: string): void {
  cancelPendingDiscussionModelPicker(ownerKey);
  const current = appAtomRegistry.get(discussionModelPickerSessionAtom);
  const next = clearPickerSessionForOwner(current, ownerKey);
  if (next !== current) {
    appAtomRegistry.set(discussionModelPickerSessionAtom, next);
  }
}

export function openDiscussionModelPicker(
  navigation: { dispatch: (action: ReturnType<typeof StackActions.push>) => void },
  session: Omit<DiscussionModelPickerSession, "sessionId">,
): string {
  const sessionId = uuidv4();
  startDiscussionModelPickerSession({ ...session, sessionId });
  navigation.dispatch(StackActions.push("DiscussionModelPicker", { sessionId }));
  return sessionId;
}

export const discussionRunStoreKey = (environmentId: EnvironmentId, runId: string): string =>
  `${environmentId}\0${runId}`;

const discussionThreadStoreKey = (environmentId: EnvironmentId, threadId: ThreadId): string =>
  `${environmentId}\0${threadId}`;

const EMPTY_SCOPE_DRAFTS: Readonly<Record<string, string>> = Object.freeze({});

export const discussionDraftsByRunAtom = Atom.make<
  ReadonlyMap<string, Readonly<Record<string, string>>>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("mobile:discussion-drafts-by-run"));

const discussionDraftsForRunAtom = Atom.family((key: string) =>
  Atom.make((get) => get(discussionDraftsByRunAtom).get(key) ?? EMPTY_SCOPE_DRAFTS).pipe(
    Atom.withLabel(`mobile:discussion-drafts:${key}`),
  ),
);

export function readDiscussionDraftsForRun(
  environmentId: EnvironmentId,
  runId: string,
): Readonly<Record<string, string>> {
  return (
    appAtomRegistry
      .get(discussionDraftsByRunAtom)
      .get(discussionRunStoreKey(environmentId, runId)) ?? EMPTY_SCOPE_DRAFTS
  );
}

export function updateDiscussionDraftsForRun(
  environmentId: EnvironmentId,
  runId: string,
  updater: (previous: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
): void {
  const key = discussionRunStoreKey(environmentId, runId);
  const current = appAtomRegistry.get(discussionDraftsByRunAtom);
  const previous = current.get(key) ?? EMPTY_SCOPE_DRAFTS;
  const updated = updater(previous);
  if (updated === previous) return;
  const next = new Map(current);
  next.set(key, updated);
  appAtomRegistry.set(discussionDraftsByRunAtom, next);
}

export function setDiscussionDraftForScope(
  environmentId: EnvironmentId,
  runId: string,
  scope: string,
  value: string,
): void {
  updateDiscussionDraftsForRun(environmentId, runId, (previous) => {
    if ((previous[scope] ?? "") === value) return previous;
    return { ...previous, [scope]: value };
  });
}

export function useDiscussionDraftsForRun(
  environmentId: EnvironmentId,
  runId: string,
): Readonly<Record<string, string>> {
  return useAtomValue(discussionDraftsForRunAtom(discussionRunStoreKey(environmentId, runId)));
}

export interface StagedDiscussionReviewEntry {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly branch: string | null;
  readonly isDirtyRootWorkspace: boolean;
  readonly stagedAt: number;
}

export const stagedDiscussionReviewByRunAtom = Atom.make<
  ReadonlyMap<string, StagedDiscussionReviewEntry>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("mobile:discussion-staged-review"));

const stagedDiscussionReviewForRunAtom = Atom.family((key: string) =>
  Atom.make((get) => get(stagedDiscussionReviewByRunAtom).get(key) ?? null).pipe(
    Atom.withLabel(`mobile:discussion-staged-review:${key}`),
  ),
);

let nextStagedReviewToken = 1;

export function stageDiscussionReviewHandoff(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly implementerLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly isRootWorkspace?: boolean | undefined;
  readonly dirty?: boolean | undefined;
  readonly resolve: M;
}): boolean {
  const liveShell = appAtomRegistry.get(
    environmentThreadShells.threadShellAtom(scopeThreadRef(input.environmentId, input.threadId)),
  );
  const label =
    input.implementerLabel?.trim() ||
    liveShell?.title?.trim() ||
    input.resolve(msg("Implementation"));
  const shellForStaging: DiscussionImplementationThreadShell = liveShell ?? {
    id: input.threadId,
    title: label,
    branch: input.branch ?? null,
    worktreePath: input.isRootWorkspace ? null : "worktree",
    deletedAt: null,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    runtime: null,
  };
  const dirty = input.dirty === true;
  const existingPublicDraft =
    readDiscussionDraftsForRun(input.environmentId, input.runId)["public"] ?? "";
  const staged = resolveDiscussionReviewStagedState({
    thread: shellForStaging,
    existingDraft: existingPublicDraft,
    discussionEnded: false,
    dirty,
    implementerLabel: label,
  });
  if (staged === null) return false;

  if (!staged.preservedExistingDraft) {
    const localizedPrompt = buildDiscussionReviewDefaultPrompt(
      {
        implementerLabel: label,
        branch: staged.branch,
        dirty: staged.dirty,
      },
      input.resolve,
    );
    setDiscussionDraftForScope(input.environmentId, input.runId, "public", localizedPrompt);
  }

  const key = discussionRunStoreKey(input.environmentId, input.runId);
  const current = appAtomRegistry.get(stagedDiscussionReviewByRunAtom);
  const next = new Map(current);
  next.set(key, {
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: staged.threadId,
    label,
    branch: staged.branch,
    isDirtyRootWorkspace: staged.isDirtyRootWorkspace,
    stagedAt: nextStagedReviewToken++,
  });
  appAtomRegistry.set(stagedDiscussionReviewByRunAtom, next);
  return true;
}

export function clearStagedDiscussionReview(environmentId: EnvironmentId, runId: string): void {
  const key = discussionRunStoreKey(environmentId, runId);
  const current = appAtomRegistry.get(stagedDiscussionReviewByRunAtom);
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  appAtomRegistry.set(stagedDiscussionReviewByRunAtom, next);
}

export function useStagedDiscussionReview(
  environmentId: EnvironmentId,
  runId: string,
): StagedDiscussionReviewEntry | null {
  return useAtomValue(
    stagedDiscussionReviewForRunAtom(discussionRunStoreKey(environmentId, runId)),
  );
}

export interface RequestedDiscussionFocus {
  readonly audience: DiscussionAudience;
  readonly turn?: number | undefined;
  readonly token: number;
}

let nextDiscussionFocusToken = 1;

const requestedDiscussionFocusByRunAtom = Atom.make<ReadonlyMap<string, RequestedDiscussionFocus>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:discussion-focus-by-run"));

const requestedDiscussionFocusForRunAtom = Atom.family((key: string) =>
  Atom.make((get) => get(requestedDiscussionFocusByRunAtom).get(key) ?? null).pipe(
    Atom.withLabel(`mobile:discussion-focus:${key}`),
  ),
);

export function requestDiscussionFocus(
  environmentId: EnvironmentId,
  runId: string,
  audience: DiscussionAudience,
  turn?: number,
): void {
  const key = discussionRunStoreKey(environmentId, runId);
  const current = appAtomRegistry.get(requestedDiscussionFocusByRunAtom);
  const next = new Map(current);
  next.set(key, {
    audience,
    ...(turn === undefined ? {} : { turn }),
    token: nextDiscussionFocusToken++,
  });
  appAtomRegistry.set(requestedDiscussionFocusByRunAtom, next);
}

export function clearRequestedDiscussionFocus(environmentId: EnvironmentId, runId: string): void {
  const key = discussionRunStoreKey(environmentId, runId);
  const current = appAtomRegistry.get(requestedDiscussionFocusByRunAtom);
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  appAtomRegistry.set(requestedDiscussionFocusByRunAtom, next);
}

export function useRequestedDiscussionFocus(
  environmentId: EnvironmentId,
  runId: string,
): RequestedDiscussionFocus | null {
  return useAtomValue(
    requestedDiscussionFocusForRunAtom(discussionRunStoreKey(environmentId, runId)),
  );
}

export interface RememberedDiscussionImplementationSource {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly linking: boolean;
  readonly rememberedAt: number;
}

export const rememberedDiscussionSourceByThreadAtom = Atom.make<
  ReadonlyMap<string, RememberedDiscussionImplementationSource>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("mobile:discussion-remembered-impl-source"));

const rememberedDiscussionSourceForThreadAtom = Atom.family((key: string) =>
  Atom.make((get) => get(rememberedDiscussionSourceByThreadAtom).get(key) ?? null).pipe(
    Atom.withLabel(`mobile:discussion-remembered-impl-source:${key}`),
  ),
);

const EMPTY_REMEMBERED_SOURCE_ATOM = Atom.make<RememberedDiscussionImplementationSource | null>(
  null,
).pipe(Atom.withLabel("mobile:discussion-remembered-impl-source:empty"));

export function rememberDiscussionImplementationSource(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  source: Omit<RememberedDiscussionImplementationSource, "rememberedAt">,
): void {
  const key = discussionThreadStoreKey(environmentId, threadId);
  const current = appAtomRegistry.get(rememberedDiscussionSourceByThreadAtom);
  const next = new Map(current);
  next.set(key, { ...source, rememberedAt: Date.now() });
  appAtomRegistry.set(rememberedDiscussionSourceByThreadAtom, next);
}

export function markRememberedDiscussionImplementationLinked(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: string,
): void {
  const key = discussionThreadStoreKey(environmentId, threadId);
  const current = appAtomRegistry.get(rememberedDiscussionSourceByThreadAtom);
  const existing = current.get(key);
  if (!existing || existing.runId !== runId || !existing.linking) return;
  const next = new Map(current);
  next.set(key, { ...existing, linking: false });
  appAtomRegistry.set(rememberedDiscussionSourceByThreadAtom, next);
}

export function clearRememberedDiscussionImplementationSource(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId?: string,
): void {
  const key = discussionThreadStoreKey(environmentId, threadId);
  const current = appAtomRegistry.get(rememberedDiscussionSourceByThreadAtom);
  const existing = current.get(key);
  if (!existing) return;
  if (runId !== undefined && existing.runId !== runId) return;
  const next = new Map(current);
  next.delete(key);
  appAtomRegistry.set(rememberedDiscussionSourceByThreadAtom, next);
}

interface DiscussionSourceCandidateQueryResult {
  readonly runId: string;
  readonly detail: WorkflowRunDetail | null;
  readonly pending: boolean;
}

const EMPTY_SOURCE_CANDIDATE_RESULTS: ReadonlyArray<DiscussionSourceCandidateQueryResult> = [];
const EMPTY_SOURCE_CANDIDATES_ATOM = Atom.make(EMPTY_SOURCE_CANDIDATE_RESULTS).pipe(
  Atom.withLabel("mobile-discussion:empty-source-candidates"),
);

const discussionSourceCandidatesAtom = Atom.family((key: string) => {
  const [environmentId, runIds] = JSON.parse(key) as [EnvironmentId, ReadonlyArray<string>];
  return Atom.make((get): ReadonlyArray<DiscussionSourceCandidateQueryResult> =>
    runIds.map((runId) => {
      const result = get(serverEnvironment.discussionRun({ environmentId, runId }));
      return {
        runId,
        detail: AsyncResult.getOrElse(result, () => null),
        pending: result.waiting,
      };
    }),
  ).pipe(Atom.withLabel(`mobile-discussion:source-candidates:${key}`));
});

/**
 * Authoritatively verifies whether a thread is linked as a discussion implementation target:
 * does ZERO queries on non-discussion threads; verifies same environment, matching project,
 * and a real `impl-*` step in `workflowRun` detail (eliminating pasted-link false positives).
 */
export function useVerifiedDiscussionImplementationSource(
  thread:
    | (Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId"> & {
        readonly latestRun?: EnvironmentThreadShell["latestRun"];
      })
    | null,
  messages:
    | ReadonlyArray<{
        readonly role: string;
        readonly context?:
          | { readonly records: ReadonlyArray<ComposerContextRecord> }
          | null
          | undefined;
      }>
    | null
    | undefined,
): VerifiedDiscussionImplementationSource | null {
  const gt = useGT();
  const rememberedSource = useAtomValue(
    thread !== null
      ? rememberedDiscussionSourceForThreadAtom(
          discussionThreadStoreKey(thread.environmentId, thread.id),
        )
      : EMPTY_REMEMBERED_SOURCE_ATOM,
  );
  const messageSources =
    thread !== null && messages && messages.length > 0
      ? findDiscussionSourcesFromMessages(messages)
      : [];
  const candidates =
    thread !== null
      ? selectDiscussionSourceCandidates({
          threadEnvironmentId: thread.environmentId,
          rememberedSource,
          messageSources,
        })
      : [];

  const candidateResults = useAtomValue(
    thread !== null && candidates.length > 0
      ? discussionSourceCandidatesAtom(
          JSON.stringify([thread.environmentId, candidates.map((candidate) => candidate.runId)]),
        )
      : EMPTY_SOURCE_CANDIDATES_ATOM,
  );

  if (thread === null || candidates.length === 0) return null;

  const fallbackTitle = gt`Discussion`;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const queryResult = candidateResults[index];
    const verified = verifyDiscussionImplementationSource({
      candidate,
      threadId: thread.id,
      threadEnvironmentId: thread.environmentId,
      threadProjectId: thread.projectId,
      threadLatestRunId: thread.latestRun?.runId ?? null,
      detail: queryResult?.detail ?? null,
      detailPending: queryResult?.pending ?? true,
      fallbackTitle,
    });
    if (verified !== null) {
      return verified;
    }
  }
  return null;
}

const EMPTY_IMPL_THREADS_MAP: ReadonlyMap<ThreadId, EnvironmentThreadShell> = new Map();
const EMPTY_IMPL_THREADS_ATOM = Atom.make(EMPTY_IMPL_THREADS_MAP).pipe(
  Atom.withLabel("mobile-discussion:empty-impl-threads"),
);

const discussionImplementationThreadsAtom = Atom.family((key: string) => {
  const [environmentId, threadIds] = JSON.parse(key) as [EnvironmentId, ReadonlyArray<ThreadId>];
  return Atom.make((get): ReadonlyMap<ThreadId, EnvironmentThreadShell> => {
    const map = new Map<ThreadId, EnvironmentThreadShell>();
    for (const threadId of threadIds) {
      const shell = get(
        environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
      );
      if (shell !== null) {
        map.set(threadId, shell);
      }
    }
    return map;
  }).pipe(Atom.withLabel(`mobile-discussion:impl-threads:${key}`));
});

/**
 * Subscribes only to the live shells of threads explicitly linked to this discussion so
 * unrelated workspace thread streams never re-render the discussion room.
 */
export function useDiscussionImplementationThreads(
  environmentId: EnvironmentId,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>,
): ReadonlyMap<ThreadId, EnvironmentThreadShell> {
  const uniqueIds = resolveDiscussionImplementationThreads(steps)
    .map((link) => link.threadId)
    .sort((left, right) => left.localeCompare(right));
  const key = uniqueIds.length > 0 ? JSON.stringify([environmentId, uniqueIds]) : null;
  return useAtomValue(
    key !== null ? discussionImplementationThreadsAtom(key) : EMPTY_IMPL_THREADS_ATOM,
  );
}

interface StackLikeNavigation {
  readonly dispatch: (
    action: ReturnType<typeof StackActions.push> | ReturnType<typeof StackActions.pop>,
  ) => void;
  readonly getState?: () =>
    | {
        readonly index: number;
        readonly routes: ReadonlyArray<{
          readonly name: string;
          readonly params?: object | undefined;
        }>;
      }
    | undefined;
}

export function openImplementationThreadRoute(
  navigation: StackLikeNavigation,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): void {
  startOpeningEnvironmentThread(environmentId, threadId);
  const state = navigation.getState?.();
  const previous = state && state.index > 0 ? state.routes[state.index - 1] : undefined;
  const prevParams = previous?.params as Readonly<Record<string, unknown>> | undefined;
  if (
    previous?.name === "Thread" &&
    prevParams?.environmentId === String(environmentId) &&
    prevParams?.threadId === String(threadId)
  ) {
    navigation.dispatch(StackActions.pop());
    return;
  }
  navigation.dispatch(
    StackActions.push("Thread", {
      environmentId: String(environmentId),
      threadId: String(threadId),
    }),
  );
}

export function openSourceDiscussionRoute(
  navigation: StackLikeNavigation,
  environmentId: EnvironmentId,
  runId: string,
  options?: {
    readonly focusPublic?: boolean;
    readonly reviewTurn?: number;
  },
): void {
  if (options?.focusPublic) {
    requestDiscussionFocus(environmentId, runId, null, options.reviewTurn);
  }
  const state = navigation.getState?.();
  const previous = state && state.index > 0 ? state.routes[state.index - 1] : undefined;
  const prevParams = previous?.params as Readonly<Record<string, unknown>> | undefined;
  if (
    previous?.name === "Discussion" &&
    prevParams?.environmentId === String(environmentId) &&
    prevParams?.runId === runId
  ) {
    navigation.dispatch(StackActions.pop());
    return;
  }
  navigation.dispatch(
    StackActions.push("Discussion", {
      environmentId: String(environmentId),
      runId,
    }),
  );
}

export interface WorkflowSubscriptionError {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly message: string;
}

export function useAllWorkflowSnapshots(options?: {
  readonly selectedEnvironmentId?: EnvironmentId | null;
}) {
  const m = useMessages();
  const environments = useWorkspaceEnvironments();
  const selectedEnvironmentId = options?.selectedEnvironmentId ?? null;
  const environmentLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.environmentLabel]),
  );
  const envIds = environments
    .filter((env) => env.isEnabled)
    .map((env) => env.environmentId)
    .sort((left, right) => left.localeCompare(right));
  const envIdsKey = JSON.stringify(envIds);
  const liveEntries = useAtomValue(serverEnvironment.workflowsLiveAcross(envIdsKey));

  const runsByEnvironment: Array<readonly [EnvironmentId, ReadonlyArray<WorkflowRun>]> = [];
  const snapshotsByEnvironmentId = new Map<EnvironmentId, WorkflowRunsSnapshot>();
  const allErrors: WorkflowSubscriptionError[] = [];
  let hasAnyDiscussionRun = false;
  let scopedEnvCount = 0;
  let scopedUnsettledCount = 0;
  let scopedSnapshotCount = 0;

  for (const entry of liveEntries) {
    const inScope = selectedEnvironmentId === null || entry.environmentId === selectedEnvironmentId;
    if (inScope) scopedEnvCount += 1;
    // Preserve last successful snapshot even if a transient subscription failure occurred.
    const snapshot = Option.getOrNull(AsyncResult.value(entry.result));
    const error =
      entry.result._tag === "Failure" ? formatEnvironmentQueryError(entry.result.cause, m) : null;
    if (error !== null) {
      allErrors.push({
        environmentId: entry.environmentId,
        environmentLabel:
          environmentLabelById.get(entry.environmentId) ?? String(entry.environmentId),
        message: error,
      });
    }
    if (inScope && snapshot === null && error === null) {
      scopedUnsettledCount += 1;
    }
    if (snapshot !== null) {
      if (inScope) scopedSnapshotCount += 1;
      snapshotsByEnvironmentId.set(entry.environmentId, snapshot);
      runsByEnvironment.push([entry.environmentId, snapshot.runs]);
      if (
        !hasAnyDiscussionRun &&
        snapshot.runs.some(
          (run) => run.workflow === DISCUSSION_WORKFLOW && run.status !== "skipped",
        )
      ) {
        hasAnyDiscussionRun = true;
      }
    }
  }

  const errors =
    selectedEnvironmentId !== null
      ? allErrors.filter((item) => item.environmentId === selectedEnvironmentId)
      : allErrors;
  const includeEnvPrefix = envIds.length > 1 && selectedEnvironmentId === null;
  const errorMessage =
    errors.length > 0
      ? errors
          .map((item) =>
            includeEnvPrefix ? `${item.environmentLabel}: ${item.message}` : item.message,
          )
          .join(" · ")
      : null;

  return {
    envIds,
    runsByEnvironment,
    snapshotsByEnvironmentId,
    hasAnyDiscussionRun,
    // Never let one still-loading environment mask another environment's subscription error.
    isLoading:
      scopedEnvCount > 0 &&
      scopedUnsettledCount > 0 &&
      scopedSnapshotCount === 0 &&
      errors.length === 0,
    errors,
    errorMessage,
  };
}

export function useDiscussionsEnabled(): boolean {
  const serverConfigs = useServerConfigs();
  const { hasAnyDiscussionRun } = useAllWorkflowSnapshots();
  if (hasAnyDiscussionRun) return true;
  for (const config of serverConfigs.values()) {
    if (config.settings.workflowsEnabled === true) {
      return true;
    }
  }
  return false;
}

export function useDiscussionListMode(): {
  readonly enabled: boolean;
  readonly mode: DiscussionListMode;
} {
  const enabled = useDiscussionsEnabled();
  const rawMode = useAtomValue(discussionListModeAtom);
  return {
    enabled,
    mode: enabled ? rawMode : "threads",
  };
}

export function useSetDiscussionListMode(): (mode: DiscussionListMode) => void {
  const registry = useContext(RegistryContext);
  return (mode: DiscussionListMode) => {
    registry.set(discussionListModeAtom, mode);
  };
}

export async function fetchFreshDiscussionDetail(
  environmentId: EnvironmentId,
  runId: string,
): Promise<
  | { readonly ok: true; readonly detail: WorkflowRunDetail }
  | { readonly ok: false; readonly interrupted: boolean; readonly cause: unknown }
> {
  const detailAtom = serverEnvironment.discussionRun({ environmentId, runId });
  const unmount = appAtomRegistry.mount(detailAtom);
  try {
    const current = appAtomRegistry.get(detailAtom);
    if (current._tag !== "Initial" && !current.waiting) {
      serverEnvironment.refreshDiscussionRun(appAtomRegistry, { environmentId, runId });
    }
    const result = await executeAtomQuery(appAtomRegistry, detailAtom, {
      reportFailure: false,
    });
    if (result._tag === "Failure") {
      return {
        ok: false,
        interrupted: isAtomCommandInterrupted(result),
        cause: result.cause,
      };
    }
    return { ok: true, detail: result.value };
  } finally {
    unmount();
  }
}

function dismissDeletedDiscussionIfActive(environmentId: EnvironmentId, runId: string): void {
  if (!rootNavigationRef.isReady()) return;
  const rootState = rootNavigationRef.getRootState();
  if (!rootState || !isActiveDiscussionRoute(rootState, String(environmentId), runId)) {
    return;
  }
  if (rootState.index > 0) {
    rootNavigationRef.dispatch(CommonActions.goBack());
  } else {
    rootNavigationRef.dispatch(StackActions.replace("Home"));
  }
}

export function useDiscussionActions() {
  const gt = useGT();
  const m = useMessages();
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    label: "discussion update",
    reportFailure: false,
  });
  const [busyRunKey, setBusyRunKey] = useState<string | null>(null);

  const runAction = async (
    environmentId: EnvironmentId,
    runId: string,
    action: DiscussionAction["action"],
    errorTitle: string,
  ): Promise<boolean> => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      Dialog.alert(errorTitle, gt`You do not have permission to update this discussion.`);
      return false;
    }
    const key = `${environmentId}:${runId}`;
    if (busyRunKey === key) return false;
    setBusyRunKey(key);
    const result = await updateDiscussion({
      environmentId,
      input: { runId, turn: 0, action },
    });
    setBusyRunKey((current) => (current === key ? null : current));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        Dialog.alert(errorTitle, thrownErrorMessage(failure, m) ?? errorTitle);
      }
      return false;
    }
    return true;
  };

  const togglePin = async (environmentId: EnvironmentId, run: WorkflowRun): Promise<boolean> => {
    void Haptics.selectionAsync();
    const pinned = isDiscussionPinned(run);
    return runAction(
      environmentId,
      run.runId,
      { _tag: pinned ? "unpin" : "pin" },
      gt`Could not update pin state`,
    );
  };

  const renameDiscussion = (environmentId: EnvironmentId, run: WorkflowRun): void => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      Dialog.alert(
        gt`Could not rename discussion`,
        gt`You do not have permission to update this discussion.`,
      );
      return;
    }
    const initialTitle = discussionDisplayTitle(run.title) || gt`Untitled discussion`;
    void Dialog.prompt({
      title: gt`Rename discussion`,
      initialValue: initialTitle,
      placeholder: gt`Discussion title`,
      confirmText: gt`Save`,
      onConfirm: (nextTitle) => {
        const trimmed = nextTitle.trim();
        if (!trimmed) {
          Dialog.alert(gt`Discussion title cannot be empty`);
          return;
        }
        if (trimmed === initialTitle.trim()) return;
        void runAction(
          environmentId,
          run.runId,
          { _tag: "rename", title: trimmed },
          gt`Could not rename discussion`,
        );
      },
    });
  };

  const archiveDiscussion = async (
    environmentId: EnvironmentId,
    run: WorkflowRun,
    options?: {
      readonly expectedSnapshot?: DiscussionDestructiveSnapshot;
      readonly skipConfirm?: boolean;
    },
  ): Promise<boolean> => {
    void Haptics.selectionAsync();
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      Dialog.alert(
        gt`Could not archive discussion`,
        gt`You do not have permission to update this discussion.`,
      );
      return false;
    }

    const verifyAndArchive = async (expected: DiscussionDestructiveSnapshot): Promise<boolean> => {
      const fresh = await fetchFreshDiscussionDetail(environmentId, run.runId);
      if (!fresh.ok) {
        if (!fresh.interrupted) {
          Dialog.alert(
            gt`Could not verify discussion state`,
            gt`Refresh failed before archiving. Please try again.`,
          );
        }
        return false;
      }
      if (
        !isDestructiveSnapshotUnchanged(expected, fresh.detail) ||
        fresh.detail.run.endedAt !== null ||
        isDiscussionArchived(fresh.detail.run)
      ) {
        Dialog.alert(
          gt`Discussion updated`,
          gt`Discussion state changed on another device and has been refreshed. Review it before archiving.`,
        );
        return false;
      }
      return runAction(
        environmentId,
        run.runId,
        { _tag: "archive" },
        gt`Could not archive discussion`,
      );
    };

    if (options?.expectedSnapshot && options.skipConfirm) {
      return verifyAndArchive(options.expectedSnapshot);
    }

    // Fetch fresh detail before prompting so list/sidebar see queued messages and active replies.
    const preCheck = await fetchFreshDiscussionDetail(environmentId, run.runId);
    if (!preCheck.ok) {
      if (!preCheck.interrupted) {
        Dialog.alert(
          gt`Could not verify discussion state`,
          gt`Refresh failed before archiving. Please try again.`,
        );
      }
      return false;
    }
    const expected = discussionDestructiveStateSnapshot(preCheck.detail);
    const hasQueued = preCheck.detail.queuedDiscussion !== null;
    const isActive = isDiscussionRunActiveForArchive(preCheck.detail.run);
    if (hasQueued || isActive) {
      return new Promise<boolean>((resolve) => {
        void Dialog.confirm({
          title: hasQueued
            ? gt`Archive and discard queued message?`
            : gt`Archive active discussion?`,
          message: hasQueued
            ? gt`Archiving will stop any in-flight replies and remove your queued message.`
            : gt`Archiving will stop any in-flight replies and discard any queued message.`,
          confirmText: gt({ context: "verb, archives a sidebar discussion" })`Archive`,
          destructive: true,
          onConfirm: () => {
            void verifyAndArchive(expected).then(resolve);
          },
          onCancel: () => resolve(false),
        });
      });
    }
    return verifyAndArchive(expected);
  };

  const unarchiveDiscussion = async (
    environmentId: EnvironmentId,
    run: WorkflowRun,
  ): Promise<boolean> => {
    void Haptics.selectionAsync();
    return runAction(
      environmentId,
      run.runId,
      { _tag: "unarchive" },
      gt`Could not unarchive discussion`,
    );
  };

  const reopenDiscussion = async (
    environmentId: EnvironmentId,
    run: WorkflowRun,
    discussion?: DiscussionInput | null,
  ): Promise<boolean> => {
    void Haptics.selectionAsync();
    const knownDiscussion =
      discussion !== undefined
        ? discussion
        : Option.getOrNull(
            AsyncResult.value(
              appAtomRegistry.get(
                serverEnvironment.discussionRun({ environmentId, runId: run.runId }),
              ),
            ),
          )?.discussion;
    if (knownDiscussion !== undefined && !canReopenDiscussion(knownDiscussion, run)) {
      Dialog.alert(gt`Could not reopen discussion`, gt`Only chat discussions can be reopened.`);
      return false;
    }
    return runAction(environmentId, run.runId, { _tag: "reopen" }, gt`Could not reopen discussion`);
  };

  const deleteDiscussion = (
    environmentId: EnvironmentId,
    run: WorkflowRun,
    onDeleted?: () => void,
  ): void => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      Dialog.alert(
        gt`Could not delete discussion`,
        gt`You do not have permission to update this discussion.`,
      );
      return;
    }
    const displayTitle = discussionDisplayTitle(run.title) || gt`Multi-agent discussion`;
    void Dialog.confirm({
      title: gt`Delete discussion?`,
      message: gt`Delete "${{ title: displayTitle }}"? This permanently removes the discussion and its transcript.`,
      confirmText: gt({ context: "verb, delete the discussion" })`Delete`,
      destructive: true,
      onConfirm: () => {
        void runAction(
          environmentId,
          run.runId,
          { _tag: "delete" },
          gt`Could not delete discussion`,
        ).then((deleted) => {
          if (!deleted) return;
          dismissDeletedDiscussionIfActive(environmentId, run.runId);
          onDeleted?.();
        });
      },
    });
  };

  return {
    busyRunKey,
    togglePin,
    renameDiscussion,
    archiveDiscussion,
    unarchiveDiscussion,
    reopenDiscussion,
    deleteDiscussion,
  };
}

export function useStartNewDiscussion(options?: {
  readonly selectedEnvironmentId?: EnvironmentId | null;
  readonly selectedProjectKey?: string | null;
  readonly projectGroupingMode?: SidebarProjectGroupingMode;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const environments = useWorkspaceEnvironments();

  const environmentLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.environmentLabel]),
  );

  const scopedProjectKeys = resolveFilteredProjectKeys({
    projects,
    selectedEnvironmentId: options?.selectedEnvironmentId ?? null,
    selectedProjectKey: options?.selectedProjectKey ?? null,
    projectGroupingMode: options?.projectGroupingMode ?? "repository",
    resolve: m,
  });

  // Preserve empty filtered results instead of silently falling back to other environments.
  const candidates = resolveNewDiscussionProjects({
    projects,
    serverConfigs,
    environmentLabelById,
    scopedProjectKeys,
  });

  const launchOption = (option: NewDiscussionProjectOption) => {
    const cachedStatus = appAtomRegistry.get(
      vcsEnvironment.status({
        environmentId: option.project.environmentId,
        input: {
          cwd: option.project.workspaceRoot,
          includeRemote: false,
          omitWorkingTreeFiles: true,
        },
      }),
    );
    const headSha = normalizeBaseRefSha(
      AsyncResult.getOrElse(cachedStatus, () => null)?.headSha ?? null,
    );
    navigation.dispatch(
      StackActions.push("Discussion", {
        environmentId: String(option.project.environmentId),
        mode: "new",
        projectId: String(option.project.id),
        ...(headSha ? { baseRef: headSha } : {}),
      }),
    );
  };

  const startNewDiscussion = () => {
    void Haptics.selectionAsync();
    if (candidates.length === 0) {
      Dialog.alert(
        gt`No project available`,
        scopedProjectKeys !== null
          ? gt`No eligible Git project with Workflows enabled matches the current filter.`
          : gt`Enable Workflows in Labs and open a Git project to start a multi-agent discussion.`,
      );
      return;
    }
    if (candidates.length === 1) {
      launchOption(candidates[0]!);
      return;
    }
    const multiEnv = new Set(candidates.map((item) => item.project.environmentId)).size > 1;
    void Dialog.choose(
      gt`New discussion project`,
      candidates.map((option) => ({
        text:
          multiEnv && option.environmentLabel
            ? `${option.displayName} (${option.environmentLabel})`
            : option.displayName,
        onPress: () => launchOption(option),
      })),
    );
  };

  return {
    canStartNewDiscussion: candidates.length > 0,
    startNewDiscussion,
  };
}
