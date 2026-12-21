import type { DiscussionStageReviewRearmPlan } from "@t3tools/client-runtime/discussion";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  type DiscussionAutopilotImplementerConfig,
  type DiscussionImplementationInheritedFrom,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, type M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { makeQueuedMessageMetadata, makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import {
  canReopenDiscussion,
  executeDiscussionImplementationDispatch,
  type DispatchDiscussionImplementationContinueInput,
  type DispatchDiscussionImplementationInput,
  type DispatchDiscussionImplementationNewInput,
  type DispatchDiscussionImplementationResult,
} from "./discussionHelpers";
import {
  clearRememberedDiscussionImplementationSource,
  fetchFreshDiscussionDetail,
  markRememberedDiscussionImplementationLinked,
  rememberDiscussionImplementationSource,
  stageDiscussionReviewHandoff,
} from "./discussionState";

export type {
  DispatchDiscussionImplementationContinueInput,
  DispatchDiscussionImplementationInput,
  DispatchDiscussionImplementationNewInput,
  DispatchDiscussionImplementationResult,
};

const LINK_RETRY_DELAY_MS = 500;

async function linkDiscussionImplementationWithRetry(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly turn: number;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly inheritedFrom?: DiscussionImplementationInheritedFrom | undefined;
  readonly resolve: M;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string }
> {
  const trimmedLabel = input.label?.trim();
  const payload = {
    environmentId: input.environmentId,
    input: {
      runId: input.runId,
      turn: 0,
      action: {
        _tag: "linkImplementation" as const,
        threadId: input.threadId,
        turn: input.turn,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        ...(input.member !== undefined ? { member: input.member } : {}),
        ...(input.inheritedFrom !== undefined ? { inheritedFrom: input.inheritedFrom } : {}),
      },
    },
  };

  let lastError: string | null = null;
  let lastInterrupted = false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateDiscussion,
      payload,
      { label: "discussion link implementation", reportFailure: false },
    );
    if (result._tag === "Success") {
      appAtomRegistry.refresh(
        serverEnvironment.workflowRun({
          environmentId: input.environmentId,
          input: { runId: input.runId },
        }),
      );
      markRememberedDiscussionImplementationLinked(
        input.environmentId,
        input.threadId,
        input.runId,
      );
      return { ok: true };
    }
    lastInterrupted = isAtomCommandInterrupted(result);
    if (!lastInterrupted) {
      lastError = thrownErrorMessage(squashAtomCommandFailure(result), input.resolve);
    }
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, LINK_RETRY_DELAY_MS));
    }
  }

  return {
    ok: false,
    interrupted: lastInterrupted,
    error:
      lastError ??
      input.resolve(
        msg("The implementation thread started, but it could not be linked to this discussion."),
      ),
  };
}

/**
 * Dispatches an implementation thread launch or continuation and records `linkImplementation`
 * from module scope so navigating away from the discussion room never cancels linking.
 */
export async function dispatchDiscussionImplementation(
  input: DispatchDiscussionImplementationInput,
): Promise<DispatchDiscussionImplementationResult> {
  return executeDiscussionImplementationDispatch(input, {
    hasOperatePermission: (environmentId) =>
      readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    supportsMemberMemoryFork: (environmentId) =>
      appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
        .discussionMemberFork === true,
    supportsStageReview: (environmentId) =>
      appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
        .discussionStageReview === true,
    createIdempotencyKey: uuidv4,
    createNewTurnMetadata: makeTurnCommandMetadata,
    createContinueMetadata: makeQueuedMessageMetadata,
    startDiscussionImplementation: async (payload) => {
      const launched = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.startDiscussionImplementation,
        payload,
        { label: "discussion implement launch", reportFailure: false },
      );
      if (launched._tag === "Failure") {
        if (isAtomCommandInterrupted(launched)) {
          return { ok: false, interrupted: true, error: null };
        }
        return {
          ok: false,
          interrupted: false,
          error: thrownErrorMessage(squashAtomCommandFailure(launched), input.resolve),
        };
      }
      return { ok: true, value: launched.value };
    },
    startLegacyNewTurn: async (payload) => {
      const launched = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, payload, {
        label: "discussion implement launch",
        reportFailure: false,
      });
      if (launched._tag === "Failure") {
        if (isAtomCommandInterrupted(launched)) {
          return { ok: false, interrupted: true, error: null };
        }
        return {
          ok: false,
          interrupted: false,
          error: thrownErrorMessage(squashAtomCommandFailure(launched), input.resolve),
        };
      }
      return { ok: true, value: undefined };
    },
    startContinueTurn: async (payload) => {
      const sent = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, payload, {
        label: "discussion implement continue",
        reportFailure: false,
      });
      if (sent._tag === "Failure") {
        if (isAtomCommandInterrupted(sent)) {
          return { ok: false, interrupted: true, error: null };
        }
        return {
          ok: false,
          interrupted: false,
          error: thrownErrorMessage(squashAtomCommandFailure(sent), input.resolve),
        };
      }
      return { ok: true, value: undefined };
    },
    armLiveActivity: (environmentId, threadTitle) => {
      armAgentAwarenessLiveActivityForLocalWork({
        environmentId,
        threadTitle,
        projectTitle:
          appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.label ??
          "T3 Code",
      });
    },
    rememberSource: rememberDiscussionImplementationSource,
    markSourceLinked: markRememberedDiscussionImplementationLinked,
    refreshWorkflowRun: async (environmentId, runId) => {
      await fetchFreshDiscussionDetail(environmentId, runId);
    },
    linkLegacyImplementationInBackground: (linkInput) => {
      // Run at module scope so navigating away never cancels linking; surface any terminal failure.
      void linkDiscussionImplementationWithRetry(linkInput).then((linkResult) => {
        if (linkResult.ok) return;
        clearRememberedDiscussionImplementationSource(
          linkInput.environmentId,
          linkInput.threadId,
          linkInput.runId,
        );
        Dialog.alert(linkInput.resolve(msg("Could not link implementation")), linkResult.error);
      });
    },
  });
}

export async function reopenAndStageDiscussionReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly discussionEnded: boolean;
  readonly verifyEndedBeforeStage?: boolean | undefined;
  readonly implementerLabel?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly isRootWorkspace?: boolean | undefined;
  readonly dirty?: boolean | undefined;
  readonly resolve: M;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string | null }
> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
    };
  }

  let needsReopen = input.discussionEnded;
  if (!needsReopen && input.verifyEndedBeforeStage === true) {
    const fresh = await fetchFreshDiscussionDetail(input.environmentId, input.runId);
    if (fresh.ok && fresh.detail.run.endedAt !== null) {
      if (!canReopenDiscussion(fresh.detail.discussion, fresh.detail.run)) {
        return {
          ok: false,
          interrupted: false,
          error: input.resolve(msg("This legacy discussion has ended and cannot be reopened.")),
        };
      }
      needsReopen = true;
    }
  }

  if (needsReopen) {
    const reopened = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateDiscussion,
      {
        environmentId: input.environmentId,
        input: {
          runId: input.runId,
          turn: 0,
          action: { _tag: "reopen" },
        },
      },
      { label: "discussion reopen for review", reportFailure: false },
    );
    if (reopened._tag === "Failure") {
      if (isAtomCommandInterrupted(reopened)) {
        return { ok: false, interrupted: true, error: null };
      }
      return {
        ok: false,
        interrupted: false,
        error:
          thrownErrorMessage(squashAtomCommandFailure(reopened), input.resolve) ??
          input.resolve(msg("Could not reopen discussion.")),
      };
    }
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
  }

  stageDiscussionReviewHandoff({
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: input.threadId,
    implementerLabel: input.implementerLabel,
    branch: input.branch,
    isRootWorkspace: input.isRootWorkspace,
    dirty: input.dirty,
    resolve: input.resolve,
  });

  return { ok: true };
}

export async function unlinkDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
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
    { label: "discussion unlink implementation", reportFailure: false },
  );
  if (result._tag === "Success") {
    clearRememberedDiscussionImplementationSource(input.environmentId, input.threadId);
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not remove implementation from discussion.")),
  };
}

export async function deleteAndUnlinkDiscussionImplementation(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const deleted = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.delete,
    {
      environmentId: input.environmentId,
      input: { threadId: input.threadId },
    },
    { label: "discussion delete implementation thread", reportFailure: false },
  );
  if (deleted._tag === "Failure") {
    return {
      ok: false,
      error:
        thrownErrorMessage(squashAtomCommandFailure(deleted), input.resolve) ??
        input.resolve(msg("Could not delete implementation thread.")),
    };
  }
  return unlinkDiscussionImplementation(input);
}

export async function cancelDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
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
    { label: "discussion cancel stage review", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not cancel stage review.")),
  };
}

export async function rearmDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly thread: EnvironmentThreadShell;
  readonly turn: number;
  readonly plan: DiscussionStageReviewRearmPlan;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  if (input.thread.archivedAt !== null) {
    return {
      ok: false,
      error: input.resolve(msg("Implementation thread is no longer available.")),
    };
  }
  const managedPolicy = appAtomRegistry
    .get(environmentServerConfigsAtom)
    .get(input.environmentId)?.managedPolicy;
  const runtimeMode =
    clampManagedRuntimeMode(managedPolicy, input.thread.runtimeMode) ?? input.thread.runtimeMode;
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.startDiscussionImplementation,
    {
      environmentId: input.environmentId,
      input: {
        idempotencyKey: uuidv4(),
        runId: input.runId,
        turn: input.turn,
        titleSeed: input.thread.title.trim() || "Stage review",
        text: input.plan.promptText,
        modelSelection: input.thread.modelSelection,
        runtimeMode,
        workspace: input.thread.worktreePath === null ? "root" : "worktree",
        inheritMemberMemory: false,
        useSwarm: false,
        continueThreadId: input.thread.id,
        stageReview: input.plan.request,
      },
    },
    { label: "discussion rearm stage review", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not re-arm automatic stage review")),
  };
}

export async function rerunDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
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
          idempotencyKey: uuidv4(),
        },
      },
    },
    { label: "discussion rerun stage review", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not re-run stage review")),
  };
}

export async function resolveDiscussionStageReview(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reviewId: string;
  readonly resolution: "accepted";
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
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
    { label: "discussion resolve stage review", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not update stage review.")),
  };
}

export async function startDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly implementer: DiscussionAutopilotImplementerConfig;
  readonly pauseRule?: string | undefined;
  readonly resolve: M;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string | null }
> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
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
          ...(trimmedRule ? { pauseRule: trimmedRule } : {}),
        },
      },
    },
    { label: "discussion start autopilot", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, interrupted: true, error: null };
  }
  return {
    ok: false,
    interrupted: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not start Autopilot.")),
  };
}

export async function pauseDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reason?: string | undefined;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
    };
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
    { label: "discussion pause autopilot", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not pause Autopilot.")),
  };
}

export async function resumeDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly idempotencyKey?: string | undefined;
  readonly pauseRule?: string | null | undefined;
  readonly expectedAutopilotId?: string | undefined;
  readonly expectedPausedSeq?: number | undefined;
  readonly resolve: M;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string | null }
> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
    };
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
          idempotencyKey: input.idempotencyKey ?? uuidv4(),
          ...(normalizedRule !== undefined ? { pauseRule: normalizedRule } : {}),
          ...(input.expectedAutopilotId !== undefined
            ? { expectedAutopilotId: input.expectedAutopilotId }
            : {}),
          ...(input.expectedPausedSeq !== undefined
            ? { expectedPausedSeq: input.expectedPausedSeq }
            : {}),
        },
      },
    },
    { label: "discussion resume autopilot", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, interrupted: true, error: null };
  }
  return {
    ok: false,
    interrupted: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not resume Autopilot.")),
  };
}

export async function stopDiscussionAutopilot(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly reason?: string | undefined;
  readonly resolve: M;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
    };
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
    { label: "discussion stop autopilot", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  return {
    ok: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not stop Autopilot.")),
  };
}

export async function updateDiscussionAutopilotRule(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly pauseRule: string | null;
  readonly resolve: M;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string | null }
> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to update this discussion.")),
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
          pauseRule: trimmedRule ? trimmedRule : null,
        },
      },
    },
    { label: "discussion update autopilot rule", reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      serverEnvironment.workflowRun({
        environmentId: input.environmentId,
        input: { runId: input.runId },
      }),
    );
    return { ok: true };
  }
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, interrupted: true, error: null };
  }
  return {
    ok: false,
    interrupted: false,
    error:
      thrownErrorMessage(squashAtomCommandFailure(result), input.resolve) ??
      input.resolve(msg("Could not update pause rule.")),
  };
}
