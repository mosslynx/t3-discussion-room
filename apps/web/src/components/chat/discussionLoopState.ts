import { useAtomValue } from "@effect/atom-react";
import {
  buildDiscussionReviewDefaultPrompt,
  resolveDiscussionActiveMemberThreadIds,
  resolveDiscussionLinkableImplementations,
  type DiscussionHandoffSeed,
  type DiscussionImplementationThreadShell,
  type DiscussionJumpTarget,
  type DiscussionStageReviewRearmPlan,
  type ResolvedDiscussionLinkableImplementations,
} from "@t3tools/client-runtime/discussion";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  resolveDiscussionImplementationThreads,
  type DiscussionAutopilotBindingSnapshot,
  type DiscussionAutopilotImplementerConfig,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionImplementationInheritedFrom,
  type DiscussionStageReviewRequest,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import type { AnyRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { getMessages, msg, type M } from "gt-react";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { derivePendingApprovals, derivePendingUserInputs } from "../../session-logic";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import { openProjectDiscussion } from "../sidebar/discussionNavigation";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { resolveDiscussionImplementationInheritedFrom } from "./discussion.logic";

export interface StagedDiscussionReview {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly stagedAt: number;
  readonly dirty: boolean;
  readonly implementerLabel: string | null;
}

export interface DiscussionImplementMenuController {
  readonly handoff: (() => void) | undefined;
  readonly canImplement: boolean;
  readonly hasContinueTarget: boolean;
  readonly openImplement: () => void;
}

export interface DiscussionAutopilotMenuController {
  readonly canConfigure: boolean;
  readonly canEditRule: boolean;
  readonly canPause: boolean;
  readonly canResume: boolean;
  readonly canStop: boolean;
  readonly isActive: boolean;
  readonly openConfig: () => void;
  readonly pause: () => Promise<boolean>;
  readonly resume: () => Promise<boolean>;
  readonly stop: () => Promise<boolean>;
}

export interface RememberedDiscussionImplementationSource {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly runId: string;
  readonly title: string;
  readonly label: string | null;
}

const rememberedSourcesByThreadKey = new Map<string, RememberedDiscussionImplementationSource>();

function implThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}\0${threadId}`;
}

export function rememberDiscussionImplementationSource(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly title: string;
  readonly label?: string | null | undefined;
}): void {
  rememberedSourcesByThreadKey.set(implThreadKey(input.environmentId, input.threadId), {
    environmentId: input.environmentId,
    projectId: input.projectId,
    runId: input.runId,
    title: input.title,
    label: input.label?.trim() || null,
  });
}

export function readRememberedDiscussionImplementationSource(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): RememberedDiscussionImplementationSource | null {
  if (environmentId === null || threadId === null) return null;
  return rememberedSourcesByThreadKey.get(implThreadKey(environmentId, threadId)) ?? null;
}

export function forgetRememberedDiscussionImplementationSource(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId?: string,
): void {
  const key = implThreadKey(environmentId, threadId);
  const existing = rememberedSourcesByThreadKey.get(key);
  if (existing === undefined) return;
  if (runId !== undefined && existing.runId !== runId) return;
  rememberedSourcesByThreadKey.delete(key);
}

function discussionScopeKey(environmentId: EnvironmentId, runId: string): string {
  return `${environmentId}\0${runId}`;
}

function refreshDiscussionDetail(environmentId: EnvironmentId, runId: string): void {
  serverEnvironment.refreshDiscussionRun(appAtomRegistry, { environmentId, runId });
  appAtomRegistry.refresh(
    serverEnvironment.workflowRun({
      environmentId,
      input: { runId },
    }),
  );
}

export function discussionMainRoomDraftKey(runId: string): string {
  return `meeting-${runId}-public-chat`;
}

export function discussionMainRoomDraftTarget(environmentId: EnvironmentId, runId: string) {
  return scopeThreadRef(environmentId, ThreadId.make(discussionMainRoomDraftKey(runId)));
}

export function discussionHandoffDraftOwner(seed: DiscussionHandoffSeed) {
  return `handoff-${seed.draftId}`;
}

export function prepareDiscussionHandoffDraft(seed: DiscussionHandoffSeed) {
  const target = discussionMainRoomDraftTarget(
    seed.discussion.environmentId,
    discussionHandoffDraftOwner(seed),
  );
  const store = useComposerDraftStore.getState();
  const existing = store.getComposerDraft(target);
  if (
    existing &&
    (existing.prompt ||
      existing.images.length ||
      existing.files.length ||
      existing.persistedAttachments.length)
  )
    return;
  store.addDiscussionContexts(target, [seed.discussion], { insertAtCaret: false });
  if (seed.thread) store.addThreadContexts(target, [seed.thread], { insertAtCaret: false });
}

let nextStagedReviewToken = 0;
const stagedReviews = new Map<string, StagedDiscussionReview>();
const stagedReviewListeners = new Set<() => void>();

function notifyStagedReviewListeners() {
  for (const listener of stagedReviewListeners) listener();
}

function subscribeStagedReviews(listener: () => void): () => void {
  stagedReviewListeners.add(listener);
  return () => {
    stagedReviewListeners.delete(listener);
  };
}

export function readStagedDiscussionReview(
  environmentId: EnvironmentId | null,
  runId: string | null,
): StagedDiscussionReview | null {
  if (environmentId === null || runId === null) return null;
  return stagedReviews.get(discussionScopeKey(environmentId, runId)) ?? null;
}

export function stageDiscussionReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly dirty?: boolean | undefined;
  readonly implementerLabel?: string | null | undefined;
}): StagedDiscussionReview {
  clearStagedDiscussionAudience(input.environmentId, input.runId);
  const entry: StagedDiscussionReview = {
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: input.threadId,
    stagedAt: (nextStagedReviewToken += 1),
    dirty: input.dirty === true,
    implementerLabel: input.implementerLabel?.trim() || null,
  };
  stagedReviews.set(discussionScopeKey(input.environmentId, input.runId), entry);
  notifyStagedReviewListeners();
  return entry;
}

export interface StagedDiscussionAudience {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly audience: readonly number[] | null;
  readonly requestedAt: number;
  readonly jumpTarget?: DiscussionJumpTarget | undefined;
}

let nextStagedAudienceToken = 0;
const stagedAudiences = new Map<string, StagedDiscussionAudience>();
const stagedAudienceListeners = new Set<() => void>();

function notifyStagedAudienceListeners() {
  for (const listener of stagedAudienceListeners) listener();
}

function subscribeStagedAudiences(listener: () => void): () => void {
  stagedAudienceListeners.add(listener);
  return () => {
    stagedAudienceListeners.delete(listener);
  };
}

export function readStagedDiscussionAudience(
  environmentId: EnvironmentId | null,
  runId: string | null,
): StagedDiscussionAudience | null {
  if (environmentId === null || runId === null) return null;
  return stagedAudiences.get(discussionScopeKey(environmentId, runId)) ?? null;
}

export function stageDiscussionAudience(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly audience: readonly number[] | null;
  readonly jumpTarget?: DiscussionJumpTarget | undefined;
}): StagedDiscussionAudience {
  const normalizedAudience =
    input.audience === null ? null : [...new Set(input.audience)].sort((a, b) => a - b);
  const entry: StagedDiscussionAudience = {
    environmentId: input.environmentId,
    runId: input.runId,
    audience: normalizedAudience,
    requestedAt: (nextStagedAudienceToken += 1),
    ...(input.jumpTarget !== undefined ? { jumpTarget: input.jumpTarget } : {}),
  };
  stagedAudiences.set(discussionScopeKey(input.environmentId, input.runId), entry);
  notifyStagedAudienceListeners();
  return entry;
}

export function clearStagedDiscussionAudience(
  environmentId: EnvironmentId | null,
  runId: string | null,
  expectedRequestedAt?: number,
): void {
  if (environmentId === null || runId === null) return;
  const key = discussionScopeKey(environmentId, runId);
  if (
    expectedRequestedAt !== undefined &&
    stagedAudiences.get(key)?.requestedAt !== expectedRequestedAt
  ) {
    return;
  }
  if (stagedAudiences.delete(key)) {
    notifyStagedAudienceListeners();
  }
}

export function useStagedDiscussionAudience(
  environmentId: EnvironmentId | null,
  runId: string | null,
): StagedDiscussionAudience | null {
  return useSyncExternalStore(
    subscribeStagedAudiences,
    () => readStagedDiscussionAudience(environmentId, runId),
    () => readStagedDiscussionAudience(environmentId, runId),
  );
}

export function clearStagedDiscussionReview(
  environmentId: EnvironmentId | null,
  runId: string | null,
): void {
  if (environmentId === null || runId === null) return;
  if (stagedReviews.delete(discussionScopeKey(environmentId, runId))) {
    notifyStagedReviewListeners();
  }
}

export function useStagedDiscussionReview(
  environmentId: EnvironmentId | null,
  runId: string | null,
): StagedDiscussionReview | null {
  return useSyncExternalStore(
    subscribeStagedReviews,
    () => readStagedDiscussionReview(environmentId, runId),
    () => readStagedDiscussionReview(environmentId, runId),
  );
}

export function prefillDiscussionReviewDraftIfEmpty(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly implementerLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly dirty?: boolean | undefined;
  readonly resolve: M;
}): { readonly prefilled: boolean; readonly prompt: string } {
  const target = discussionMainRoomDraftTarget(input.environmentId, input.runId);
  const store = useComposerDraftStore.getState();
  const existing = store.getComposerDraft(target)?.prompt ?? "";
  if (existing.trim().length > 0) {
    return { prefilled: false, prompt: existing };
  }
  const prompt = buildDiscussionReviewDefaultPrompt(
    {
      implementerLabel: input.implementerLabel,
      branch: input.branch,
      dirty: input.dirty === true,
    },
    input.resolve,
  );
  store.setPrompt(target, prompt);
  return { prefilled: true, prompt };
}

export async function stageDiscussionReviewAndOpen(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly discussionEnded: boolean;
  readonly dirty?: boolean | undefined;
  readonly implementerLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly router?: AnyRouter | undefined;
  readonly handleNewThread?: NewThreadHandler | undefined;
  readonly onReopened?: (() => void) | undefined;
}): Promise<{ readonly ok: boolean; readonly prefilled: boolean; readonly prompt: string }> {
  const m = await getMessages();
  if (input.discussionEnded) {
    const reopenResult = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateDiscussion,
      {
        environmentId: input.environmentId,
        input: { runId: input.runId, turn: 0, action: { _tag: "reopen" } },
      },
      { reportFailure: false },
    );
    if (reopenResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(reopenResult)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not reopen discussion")),
            description:
              thrownErrorMessage(squashAtomCommandFailure(reopenResult), m) ??
              m(msg("An error occurred.")),
          }),
        );
      }
      return { ok: false, prefilled: false, prompt: "" };
    }
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onReopened?.();
  }

  const shell = readThreadShell(scopeThreadRef(input.environmentId, input.threadId));
  const resolvedBranch = input.branch !== undefined ? input.branch : (shell?.branch ?? null);
  let resolvedLabel = input.implementerLabel?.trim() || null;
  if (resolvedLabel === null) {
    const cachedDetail =
      Option.getOrUndefined(
        AsyncResult.value(
          appAtomRegistry.get(
            serverEnvironment.discussionRun({
              environmentId: input.environmentId,
              runId: input.runId,
            }),
          ),
        ),
      ) ??
      Option.getOrUndefined(
        AsyncResult.value(
          appAtomRegistry.get(
            serverEnvironment.workflowRun({
              environmentId: input.environmentId,
              input: { runId: input.runId },
            }),
          ),
        ),
      );
    if (cachedDetail) {
      resolvedLabel =
        resolveDiscussionImplementationThreads(cachedDetail.steps)
          .find((link) => link.threadId === input.threadId)
          ?.label?.trim() || null;
    }
  }
  if (resolvedLabel === null) {
    resolvedLabel =
      readRememberedDiscussionImplementationSource(input.environmentId, input.threadId)?.label ??
      null;
  }
  const { prefilled, prompt } = prefillDiscussionReviewDraftIfEmpty({
    environmentId: input.environmentId,
    runId: input.runId,
    implementerLabel: resolvedLabel,
    branch: resolvedBranch,
    dirty: input.dirty,
    resolve: m,
  });

  stageDiscussionReview({
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: input.threadId,
    dirty: input.dirty,
    implementerLabel: resolvedLabel,
  });

  if (input.router) {
    if (input.projectId && input.handleNewThread) {
      await openProjectDiscussion({
        router: input.router,
        handleNewThread: input.handleNewThread,
        projectRef: scopeProjectRef(input.environmentId, input.projectId),
        runId: input.runId,
      });
    } else {
      await input.router.navigate({
        to: "/discussions/$environmentId/$runId",
        params: { environmentId: input.environmentId, runId: input.runId },
      });
    }
  }

  return { ok: true, prefilled, prompt };
}

const implementControllers = new Map<string, DiscussionImplementMenuController>();
const implementControllerListeners = new Set<() => void>();

function notifyImplementControllerListeners() {
  for (const listener of implementControllerListeners) listener();
}

function subscribeImplementControllers(listener: () => void): () => void {
  implementControllerListeners.add(listener);
  return () => {
    implementControllerListeners.delete(listener);
  };
}

export function registerDiscussionImplementController(
  environmentId: EnvironmentId,
  runId: string,
  controller: DiscussionImplementMenuController,
): () => void {
  const key = discussionScopeKey(environmentId, runId);
  implementControllers.set(key, controller);
  notifyImplementControllerListeners();
  return () => {
    if (implementControllers.get(key) === controller) {
      implementControllers.delete(key);
      notifyImplementControllerListeners();
    }
  };
}

export function useDiscussionImplementController(
  environmentId: EnvironmentId,
  runId: string | null,
): DiscussionImplementMenuController | null {
  return useSyncExternalStore(
    subscribeImplementControllers,
    () =>
      runId ? (implementControllers.get(discussionScopeKey(environmentId, runId)) ?? null) : null,
    () =>
      runId ? (implementControllers.get(discussionScopeKey(environmentId, runId)) ?? null) : null,
  );
}

const autopilotControllers = new Map<string, DiscussionAutopilotMenuController>();
const autopilotControllerListeners = new Set<() => void>();

function notifyAutopilotControllerListeners() {
  for (const listener of autopilotControllerListeners) listener();
}

function subscribeAutopilotControllers(listener: () => void): () => void {
  autopilotControllerListeners.add(listener);
  return () => {
    autopilotControllerListeners.delete(listener);
  };
}

export function registerDiscussionAutopilotController(
  environmentId: EnvironmentId,
  runId: string,
  controller: DiscussionAutopilotMenuController,
): () => void {
  const key = discussionScopeKey(environmentId, runId);
  autopilotControllers.set(key, controller);
  notifyAutopilotControllerListeners();
  return () => {
    if (autopilotControllers.get(key) === controller) {
      autopilotControllers.delete(key);
      notifyAutopilotControllerListeners();
    }
  };
}

export function useDiscussionAutopilotController(
  environmentId: EnvironmentId | null,
  runId: string | null,
): DiscussionAutopilotMenuController | null {
  return useSyncExternalStore(
    subscribeAutopilotControllers,
    () =>
      environmentId && runId
        ? (autopilotControllers.get(discussionScopeKey(environmentId, runId)) ?? null)
        : null,
    () =>
      environmentId && runId
        ? (autopilotControllers.get(discussionScopeKey(environmentId, runId)) ?? null)
        : null,
  );
}

export function toDiscussionImplementationThreadShell(
  shell: EnvironmentThreadShell,
): DiscussionImplementationThreadShell {
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    deletedAt: shell.deletedAt,
    archivedAt: shell.archivedAt,
    settledOverride: shell.settledOverride,
    settledAt: shell.settledAt,
    runtime: shell.runtime,
    latestRun: shell.latestRun,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
  };
}

const EMPTY_IMPLEMENTATION_SHELLS: ReadonlyMap<ThreadId, DiscussionImplementationThreadShell> =
  new Map();
const EMPTY_IMPLEMENTATION_SHELLS_ATOM = Atom.make(EMPTY_IMPLEMENTATION_SHELLS).pipe(
  Atom.withLabel("web-discussion-impl-shells:empty"),
);

const implementationThreadShellsAtomFamily = Atom.family((key: string) => {
  const [rawEnvId, ...rawThreadIds] = key.split("\n");
  const environmentId = EnvironmentId.make(rawEnvId!);
  const threadIds = rawThreadIds.filter(Boolean).map((id) => ThreadId.make(id));
  let previousRaw = new Map<ThreadId, EnvironmentThreadShell | null>();
  let previousMap: ReadonlyMap<ThreadId, DiscussionImplementationThreadShell> =
    EMPTY_IMPLEMENTATION_SHELLS;

  return Atom.make((get) => {
    let changed = previousRaw.size !== threadIds.length;
    const nextRaw = new Map<ThreadId, EnvironmentThreadShell | null>();
    for (const threadId of threadIds) {
      const shell = get(
        environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, threadId)),
      );
      nextRaw.set(threadId, shell);
      if (!changed && previousRaw.get(threadId) !== shell) {
        changed = true;
      }
    }
    if (!changed) return previousMap;
    previousRaw = nextRaw;
    const nextMap = new Map<ThreadId, DiscussionImplementationThreadShell>();
    for (const [threadId, shell] of nextRaw) {
      if (shell !== null) {
        nextMap.set(threadId, toDiscussionImplementationThreadShell(shell));
      }
    }
    previousMap = nextMap;
    return nextMap;
  }).pipe(Atom.withLabel(`web-discussion-impl-shells:${key}`));
});

export function useDiscussionImplementationShells(
  environmentId: EnvironmentId,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">> | undefined,
  extraThreadId?: ThreadId | null | undefined,
): ReadonlyMap<ThreadId, DiscussionImplementationThreadShell> {
  const threadIdSet = new Set<ThreadId>();
  if (steps && steps.length > 0) {
    for (const link of resolveDiscussionImplementationThreads(steps)) {
      threadIdSet.add(link.threadId);
    }
  }
  if (extraThreadId) {
    threadIdSet.add(extraThreadId);
  }
  const sortedIds = [...threadIdSet].sort();
  const key = sortedIds.length > 0 ? `${environmentId}\n${sortedIds.join("\n")}` : null;
  return useAtomValue(
    key === null ? EMPTY_IMPLEMENTATION_SHELLS_ATOM : implementationThreadShellsAtomFamily(key),
  );
}

const FALSE_ATOM = Atom.make(false);

const discussionPendingMemberRequestAtomFamily = Atom.family((key: string) => {
  const [rawEnvId, ...rawThreadIds] = key.split("\n");
  const environmentId = EnvironmentId.make(rawEnvId!);
  const threadIds = rawThreadIds.filter(Boolean).map((id) => ThreadId.make(id));

  return Atom.make((get) => {
    for (const threadId of threadIds) {
      const structure = get(
        environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId)),
      );
      if (!structure?.projection) continue;
      const pending = derivePendingThreadRequests(structure.projection);
      if (
        derivePendingApprovals(pending.approvals).length > 0 ||
        derivePendingUserInputs(pending.userInputs).length > 0
      ) {
        return true;
      }
    }
    return false;
  }).pipe(Atom.withLabel(`web-discussion-pending-member-request:${key}`));
});

export function useHasPendingDiscussionMemberRequest(
  environmentId: EnvironmentId,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "threadId">> | undefined,
  enabled: boolean,
): boolean {
  const activeThreadIds = enabled ? resolveDiscussionActiveMemberThreadIds(steps) : [];
  const key =
    enabled && activeThreadIds.length > 0
      ? `${environmentId}\n${activeThreadIds.join("\n")}`
      : null;
  return useAtomValue(key === null ? FALSE_ATOM : discussionPendingMemberRequestAtomFamily(key));
}

export function useDiscussionLinkableImplementations(
  environmentId: EnvironmentId,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">> | undefined,
  preferredMember?: number | null | undefined,
): ResolvedDiscussionLinkableImplementations {
  const threadsById = useDiscussionImplementationShells(environmentId, steps);
  return resolveDiscussionLinkableImplementations({
    steps: steps ?? [],
    threadsById,
    ...(preferredMember !== undefined ? { preferredMember } : {}),
  });
}

const MAX_CANDIDATE_DISCUSSION_RUNS = 6;
const EMPTY_DISCUSSION_RUN_DETAILS: ReadonlyMap<
  string,
  AsyncResult.AsyncResult<WorkflowRunDetail, unknown>
> = new Map();
const EMPTY_DISCUSSION_RUN_DETAILS_ATOM = Atom.make(EMPTY_DISCUSSION_RUN_DETAILS).pipe(
  Atom.withLabel("web-discussion-run-details:empty"),
);

const discussionWorkflowRunDetailsAtomFamily = Atom.family((key: string) => {
  const [rawEnvId, ...rawRunIds] = key.split("\n");
  const environmentId = EnvironmentId.make(rawEnvId!);
  const runIds = rawRunIds.filter(Boolean);
  let previousMap: ReadonlyMap<
    string,
    AsyncResult.AsyncResult<WorkflowRunDetail, unknown>
  > = EMPTY_DISCUSSION_RUN_DETAILS;

  return Atom.make((get) => {
    let changed = previousMap.size !== runIds.length;
    const nextMap = new Map<string, AsyncResult.AsyncResult<WorkflowRunDetail, unknown>>();
    for (const runId of runIds) {
      const result = get(
        serverEnvironment.discussionRun({
          environmentId,
          runId,
        }),
      );
      nextMap.set(runId, result);
      if (!changed && previousMap.get(runId) !== result) {
        changed = true;
      }
    }
    if (!changed) return previousMap;
    previousMap = nextMap;
    return nextMap;
  }).pipe(Atom.withLabel(`web-discussion-run-details:${key}`));
});

export function useDiscussionWorkflowRunDetails(
  environmentId: EnvironmentId | null,
  runIds: ReadonlyArray<string>,
): ReadonlyMap<string, AsyncResult.AsyncResult<WorkflowRunDetail, unknown>> {
  const uniqueIds = [...new Set(runIds.filter(Boolean))]
    .slice(0, MAX_CANDIDATE_DISCUSSION_RUNS)
    .sort();
  const key =
    environmentId !== null && uniqueIds.length > 0
      ? `${environmentId}\n${uniqueIds.join("\n")}`
      : null;
  return useAtomValue(
    key === null ? EMPTY_DISCUSSION_RUN_DETAILS_ATOM : discussionWorkflowRunDetailsAtomFamily(key),
  );
}

const LINK_IMPLEMENTATION_MAX_ATTEMPTS = 2;
const LINK_IMPLEMENTATION_RETRY_DELAY_MS = 250;

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function linkImplementationNonUnmounting(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly turn: number;
  readonly threadId: ThreadId;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly inheritedFrom?: DiscussionImplementationInheritedFrom | undefined;
  readonly errorTitle: string;
  readonly onLinked?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  const trimmedLabel = input.label?.trim() || undefined;
  let lastFailureDescription: string | null = null;

  for (let attempt = 1; attempt <= LINK_IMPLEMENTATION_MAX_ATTEMPTS; attempt += 1) {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateDiscussion,
      {
        environmentId: input.environmentId,
        input: {
          runId: input.runId,
          turn: input.turn,
          action: {
            _tag: "linkImplementation",
            threadId: input.threadId,
            turn: input.turn,
            ...(trimmedLabel !== undefined ? { label: trimmedLabel } : {}),
            ...(input.member !== undefined ? { member: input.member } : {}),
            ...(input.inheritedFrom !== undefined ? { inheritedFrom: input.inheritedFrom } : {}),
          },
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") {
      refreshDiscussionDetail(input.environmentId, input.runId);
      input.onLinked?.();
      return true;
    }
    lastFailureDescription =
      thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred."));
    if (attempt < LINK_IMPLEMENTATION_MAX_ATTEMPTS) {
      await delayMs(LINK_IMPLEMENTATION_RETRY_DELAY_MS);
    }
  }

  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: input.errorTitle,
      description: lastFailureDescription ?? m(msg("An error occurred.")),
    }),
  );
  return false;
}

export async function unlinkDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly onUnlinked?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "unlinkImplementation",
          threadId: input.threadId,
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    forgetRememberedDiscussionImplementationSource(input.environmentId, input.threadId);
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUnlinked?.();
    return true;
  }
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Could not remove implementation from discussion")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
    }),
  );
  return false;
}

export async function cancelDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "cancelStageReview",
          reviewId: input.reviewId,
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not cancel stage review")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export async function rearmDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly threadShell?: EnvironmentThreadShell | null | undefined;
  readonly turn: number;
  readonly plan: DiscussionStageReviewRearmPlan;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  if (
    !appAtomRegistry.get(
      serverEnvironment.startDiscussionImplementation.permissionAtom(input.environmentId),
    )
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not re-arm automatic stage review")),
        description: m(msg("This connection cannot change threads or projects.")),
      }),
    );
    return false;
  }
  const shell =
    input.threadShell ??
    readThreadShell(scopeThreadRef(input.environmentId, input.threadId)) ??
    appAtomRegistry.get(
      environmentThreadShells.quietThreadShellAtom(
        scopeThreadRef(input.environmentId, input.threadId),
      ),
    );
  if (!shell || shell.archivedAt !== null) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not re-arm automatic stage review")),
        description: m(msg("Implementation thread is no longer available.")),
      }),
    );
    return false;
  }
  const managedPolicy = appAtomRegistry.get(
    serverEnvironment.configValueAtom(input.environmentId),
  )?.managedPolicy;
  const runtimeMode =
    clampManagedRuntimeMode(managedPolicy, shell.runtimeMode) ?? shell.runtimeMode;
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.startDiscussionImplementation,
    {
      environmentId: input.environmentId,
      input: {
        idempotencyKey: randomUUID(),
        runId: input.runId,
        turn: input.turn,
        titleSeed: shell.title.trim() || "Stage review",
        text: input.plan.promptText,
        modelSelection: shell.modelSelection,
        runtimeMode,
        workspace: shell.worktreePath === null ? "root" : "worktree",
        inheritMemberMemory: false,
        useSwarm: false,
        continueThreadId: input.threadId,
        stageReview: input.plan.request,
        ...(input.plan.resolveStageReviewId === undefined
          ? {}
          : { resolveStageReviewId: input.plan.resolveStageReviewId }),
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not re-arm automatic stage review")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export async function rerunDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  if (
    !appAtomRegistry.get(serverEnvironment.updateDiscussion.permissionAtom(input.environmentId))
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not re-run stage review")),
        description: m(msg("This connection cannot change threads or projects.")),
      }),
    );
    return false;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "rerunStageReview",
          reviewId: input.reviewId,
          idempotencyKey: randomUUID(),
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not re-run stage review")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export async function resolveDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly resolution: "accepted";
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "resolveStageReview",
          reviewId: input.reviewId,
          resolution: input.resolution,
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not update stage review")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export type DispatchDiscussionImplementationResult =
  | { readonly ok: true; readonly threadId: ThreadId }
  | {
      readonly ok: false;
      readonly cancelled?: true;
      readonly error?: string;
      readonly threadId?: ThreadId;
      readonly linkError?: string;
    };

export async function dispatchStartDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly baseRef: string | null;
  readonly expectedStartOid?: string | null | undefined;
  readonly runId: string;
  readonly discussionTitle: string;
  readonly idempotencyKey: string;
  readonly turn: number;
  readonly titleSeed: string;
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly workspace: "worktree" | "root";
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly inheritMemberMemory: boolean;
  readonly useSwarm: boolean;
  readonly continueThreadId?: ThreadId | undefined;
  readonly stageReview?: DiscussionStageReviewRequest | undefined;
  readonly resolveStageReviewId?: string | undefined;
  readonly suppressFreshFallbackNotice?: boolean | undefined;
  readonly router: AnyRouter;
  readonly onLinked?: (() => void) | undefined;
}): Promise<DispatchDiscussionImplementationResult> {
  const m = await getMessages();
  if (
    !appAtomRegistry.get(
      serverEnvironment.startDiscussionImplementation.permissionAtom(input.environmentId),
    )
  ) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  if (input.workspace === "worktree" && input.continueThreadId === undefined) {
    const approval = await ensureWorktreeLayoutApproved({
      environmentId: input.environmentId,
      projectId: input.projectId,
      projectTitle: input.projectTitle,
    });
    if (approval.status === "cancelled") {
      return { ok: false, cancelled: true };
    }
    if (approval.status === "blocked") {
      return { ok: false, error: approval.message };
    }
  }

  const trimmedBaseRef = input.baseRef?.trim() || undefined;
  const trimmedExpectedStartOid = input.expectedStartOid?.trim() || undefined;
  const trimmedLabel = input.label?.trim() || undefined;
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.startDiscussionImplementation,
    {
      environmentId: input.environmentId,
      input: {
        idempotencyKey: input.idempotencyKey,
        runId: input.runId,
        turn: input.turn,
        titleSeed: input.titleSeed,
        text: input.text,
        ...(input.context !== undefined ? { context: input.context } : {}),
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        workspace: input.workspace,
        ...(trimmedBaseRef !== undefined ? { baseRef: trimmedBaseRef } : {}),
        ...(trimmedExpectedStartOid !== undefined
          ? { expectedStartOid: trimmedExpectedStartOid }
          : {}),
        ...(trimmedLabel !== undefined ? { label: trimmedLabel } : {}),
        ...(input.member !== undefined ? { member: input.member } : {}),
        inheritMemberMemory: input.inheritMemberMemory,
        useSwarm: input.useSwarm,
        ...(input.continueThreadId !== undefined
          ? { continueThreadId: input.continueThreadId }
          : {}),
        ...(input.stageReview !== undefined ? { stageReview: input.stageReview } : {}),
        ...(input.resolveStageReviewId !== undefined
          ? { resolveStageReviewId: input.resolveStageReviewId }
          : {}),
      },
    },
    { reportFailure: false },
  );

  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        m(msg("Could not start implementation thread.")),
    };
  }

  const value = result.value;
  const trimmedLinkError = value.linkError?.trim() || undefined;
  refreshDiscussionDetail(input.environmentId, input.runId);

  if (
    input.continueThreadId === undefined &&
    input.inheritMemberMemory &&
    value.inheritanceMode === "fresh" &&
    input.suppressFreshFallbackNotice !== true
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Started fresh implementation thread")),
        description:
          value.fallbackReason ??
          m(
            msg(
              "Could not inherit member discussion memory. Public rounds remain readable via t3_discussion_read.",
            ),
          ),
      }),
    );
  }

  if (trimmedLinkError !== undefined) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Implementation started, but could not link to discussion")),
        description: trimmedLinkError,
      }),
    );
    return {
      ok: false,
      threadId: value.threadId,
      linkError: trimmedLinkError,
      error: trimmedLinkError,
    };
  }

  input.onLinked?.();
  rememberDiscussionImplementationSource({
    environmentId: input.environmentId,
    projectId: input.projectId,
    threadId: value.threadId,
    runId: input.runId,
    title: input.discussionTitle,
    label: trimmedLabel,
  });

  await input.router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(input.environmentId, value.threadId)),
    search: { discussionRoom: input.runId },
  });
  return { ok: true, threadId: value.threadId };
}

export async function dispatchNewDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly projectWorkspaceRoot: string;
  readonly baseRef: string | null;
  readonly expectedStartOid?: string | null | undefined;
  readonly runId: string;
  readonly discussionTitle: string;
  readonly turn: number;
  readonly titleSeed: string;
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly workspace: "worktree" | "root";
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly router: AnyRouter;
  readonly onLinked?: (() => void) | undefined;
}): Promise<DispatchDiscussionImplementationResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  if (input.workspace === "worktree") {
    const approval = await ensureWorktreeLayoutApproved({
      environmentId: input.environmentId,
      projectId: input.projectId,
      projectTitle: input.projectTitle,
    });
    if (approval.status === "cancelled") {
      return { ok: false, cancelled: true };
    }
    if (approval.status === "blocked") {
      return { ok: false, error: approval.message };
    }
  }

  const threadId = newThreadId();
  const messageId = newMessageId();
  const createdAt = new Date().toISOString();
  const worktreeBaseRef = input.expectedStartOid?.trim() || input.baseRef?.trim() || "HEAD";
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: input.environmentId,
      input: {
        threadId,
        message: {
          messageId,
          role: "user",
          attachments: [],
          text: input.text,
          ...(input.context ? { context: input.context } : {}),
        },
        modelSelection: input.modelSelection,
        titleSeed: input.titleSeed,
        runtimeMode: input.runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: input.projectId,
            title: input.titleSeed,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: input.workspace === "worktree" ? (input.baseRef ?? null) : null,
            worktreePath: null,
            createdAt,
          },
          ...(input.workspace === "worktree"
            ? {
                prepareWorktree: {
                  projectCwd: input.projectWorkspaceRoot,
                  baseBranch: worktreeBaseRef,
                  requireWorktree: true,
                },
                runSetupScript: true,
              }
            : {}),
        },
        createdAt,
      },
    },
    { reportFailure: false },
  );

  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        m(msg("Could not start implementation thread.")),
    };
  }

  const linked = await linkImplementationNonUnmounting({
    environmentId: input.environmentId,
    runId: input.runId,
    turn: input.turn,
    threadId,
    label: input.label,
    member: input.member,
    errorTitle: m(msg("Implementation started, but could not link to discussion")),
    onLinked: input.onLinked,
  });

  if (linked) {
    rememberDiscussionImplementationSource({
      environmentId: input.environmentId,
      projectId: input.projectId,
      threadId,
      runId: input.runId,
      title: input.discussionTitle,
      label: input.label,
    });
  }

  await input.router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(input.environmentId, threadId)),
    search: linked ? { discussionRoom: input.runId } : {},
  });
  return { ok: true, threadId };
}

export async function dispatchContinueDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly runId: string;
  readonly discussionTitle: string;
  readonly turn: number;
  readonly threadId: ThreadId;
  readonly isRunning: boolean;
  readonly text: string;
  readonly fallbackRuntimeMode: RuntimeMode;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly inheritedFrom?: DiscussionImplementationInheritedFrom | undefined;
  readonly router: AnyRouter;
  readonly onLinked?: (() => void) | undefined;
}): Promise<DispatchDiscussionImplementationResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  const liveShell = readThreadShell(scopeThreadRef(input.environmentId, input.threadId));
  const liveIsRunning = input.isRunning || threadRuntimeIsActive(liveShell?.runtime);
  const runtimeMode = liveShell?.runtimeMode ?? input.fallbackRuntimeMode;
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: input.environmentId,
      input: {
        threadId: input.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          attachments: [],
          text: input.text,
        },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: liveIsRunning ? "queue" : "auto",
        createdAt: new Date().toISOString(),
      },
    },
    { reportFailure: false },
  );

  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        m(msg("Could not send follow-up to implementation thread.")),
    };
  }

  const liveProjection =
    appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom(scopeThreadRef(input.environmentId, input.threadId)),
    )?.projection ?? null;
  const preservedInheritedFrom = resolveDiscussionImplementationInheritedFrom({
    inheritedFrom: input.inheritedFrom,
    threadId: input.threadId,
    contextTransfers: liveProjection?.contextTransfers,
  });

  const linked = await linkImplementationNonUnmounting({
    environmentId: input.environmentId,
    runId: input.runId,
    turn: input.turn,
    threadId: input.threadId,
    label: input.label,
    member: input.member,
    inheritedFrom: preservedInheritedFrom,
    errorTitle: m(msg("Follow-up sent, but could not update discussion link")),
    onLinked: input.onLinked,
  });

  if (linked) {
    rememberDiscussionImplementationSource({
      environmentId: input.environmentId,
      projectId: input.projectId,
      threadId: input.threadId,
      runId: input.runId,
      title: input.discussionTitle,
      label: input.label,
    });
  }

  await input.router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(input.environmentId, input.threadId)),
    search: { discussionRoom: input.runId },
  });
  return { ok: true, threadId: input.threadId };
}

export type DiscussionAutopilotCommandResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly cancelled?: boolean; readonly error: string | null };

export async function startDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly implementer: DiscussionAutopilotImplementerConfig;
  readonly pauseAfterStagePass: boolean;
  readonly pauseRule?: string | undefined;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<DiscussionAutopilotCommandResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  const trimmedRule = input.pauseRule?.trim();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "startAutopilot",
          idempotencyKey: input.idempotencyKey,
          implementer: input.implementer,
          pauseAfterStagePass: input.pauseAfterStagePass,
          ...(trimmedRule ? { pauseRule: trimmedRule } : {}),
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, cancelled: true, error: null };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
      m(msg("Could not start Autopilot.")),
  };
}

export async function pauseDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reason?: string | undefined;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not pause Autopilot")),
        description: m(msg("This connection cannot change threads or projects.")),
      }),
    );
    return false;
  }
  const trimmedReason = input.reason?.trim();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "pauseAutopilot",
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not pause Autopilot")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export type DiscussionAutopilotResumePreflightCommandResult =
  | {
      readonly ok: true;
      readonly preflight: DiscussionAutopilotResumePreflightResult;
    }
  | {
      readonly ok: false;
      readonly cancelled?: boolean | undefined;
      readonly error: string | null;
    };

export async function preflightDiscussionAutopilotResume(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}): Promise<DiscussionAutopilotResumePreflightCommandResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.preflightDiscussionAutopilotResume,
    {
      environmentId: input.environmentId,
      input: { runId: input.runId },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    return { ok: true, preflight: result.value };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, cancelled: true, error: null };
  }
  return {
    ok: false,
    error: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
  };
}

export async function resumeDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly idempotencyKey?: string | undefined;
  readonly pauseAfterStagePass?: boolean | undefined;
  readonly pauseRule?: string | null | undefined;
  readonly expectedAutopilotId?: string | undefined;
  readonly expectedPausedSeq?: number | undefined;
  readonly confirmedBinding?: DiscussionAutopilotBindingSnapshot | undefined;
  readonly onUpdated?: (() => void) | undefined;
  readonly reportToast?: boolean | undefined;
}): Promise<DiscussionAutopilotCommandResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    const error = m(msg("This connection cannot change threads or projects."));
    if (input.reportToast !== false) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not resume Autopilot")),
          description: error,
        }),
      );
    }
    return { ok: false, error };
  }
  const normalizedRule =
    input.pauseRule === undefined
      ? undefined
      : input.pauseRule === null || input.pauseRule.trim().length === 0
        ? null
        : input.pauseRule.trim();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "resumeAutopilot",
          idempotencyKey: input.idempotencyKey ?? randomUUID(),
          ...(input.pauseAfterStagePass === undefined
            ? {}
            : { pauseAfterStagePass: input.pauseAfterStagePass }),
          ...(normalizedRule !== undefined ? { pauseRule: normalizedRule } : {}),
          ...(input.expectedAutopilotId !== undefined
            ? { expectedAutopilotId: input.expectedAutopilotId }
            : {}),
          ...(input.expectedPausedSeq !== undefined
            ? { expectedPausedSeq: input.expectedPausedSeq }
            : {}),
          ...(input.confirmedBinding !== undefined
            ? { confirmedBinding: input.confirmedBinding }
            : {}),
        },
      },
    },
    { reportFailure: false },
  );
  appAtomRegistry.refresh(
    serverEnvironment.discussionAutopilotResumePreflight({
      environmentId: input.environmentId,
      input: { runId: input.runId },
    }),
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, cancelled: true, error: null };
  }
  const error =
    thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred."));
  if (input.reportToast !== false) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not resume Autopilot")),
        description: error,
      }),
    );
  }
  return { ok: false, error };
}

export async function stopDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reason?: string | undefined;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<boolean> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not stop Autopilot")),
        description: m(msg("This connection cannot change threads or projects.")),
      }),
    );
    return false;
  }
  const trimmedReason = input.reason?.trim();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "stopAutopilot",
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not stop Autopilot")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export async function updateDiscussionAutopilotRule(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly pauseAfterStagePass: boolean;
  readonly pauseRule: string | null;
  readonly onUpdated?: (() => void) | undefined;
}): Promise<DiscussionAutopilotCommandResult> {
  const m = await getMessages();
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: m(msg("This connection cannot change threads or projects.")),
    };
  }
  const trimmedRule = input.pauseRule?.trim();
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateDiscussion,
    {
      environmentId: input.environmentId,
      input: {
        runId: input.runId,
        turn: 0,
        action: {
          _tag: "updateAutopilotRule",
          pauseAfterStagePass: input.pauseAfterStagePass,
          pauseRule: trimmedRule ? trimmedRule : null,
        },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    refreshDiscussionDetail(input.environmentId, input.runId);
    input.onUpdated?.();
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, cancelled: true, error: null };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
      m(msg("Could not update pause rule.")),
  };
}
