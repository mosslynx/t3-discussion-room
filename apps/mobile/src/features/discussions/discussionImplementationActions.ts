import {
  buildDiscussionImplementationPrompt,
  stripLeadingDiscussionSwarmCommand,
  type DiscussionImplementationMode,
} from "@t3tools/client-runtime/discussion";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  ThreadId,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type RuntimeMode,
} from "@t3tools/contracts";
import { msg, type M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { makeQueuedMessageMetadata, makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { canReopenDiscussion } from "./discussionHelpers";
import {
  clearRememberedDiscussionImplementationSource,
  fetchFreshDiscussionDetail,
  markRememberedDiscussionImplementationLinked,
  rememberDiscussionImplementationSource,
  stageDiscussionReviewHandoff,
} from "./discussionState";

export interface DispatchDiscussionImplementationNewInput {
  readonly mode: "new";
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly turn: number;
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly discussionTitle: string;
  readonly brief: string;
  readonly summaryMarkdown?: string | null | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
  readonly workspaceMode: "worktree" | "local";
  readonly useSwarm: boolean;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly resolve: M;
}

export interface DispatchDiscussionImplementationContinueInput {
  readonly mode: "continue";
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly turn: number;
  readonly projectId: ProjectId;
  readonly discussionTitle: string;
  readonly brief: string;
  readonly targetThread: EnvironmentThreadShell;
  readonly targetIsRunning: boolean;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly resolve: M;
}

export type DispatchDiscussionImplementationInput =
  | DispatchDiscussionImplementationNewInput
  | DispatchDiscussionImplementationContinueInput;

export type DispatchDiscussionImplementationResult =
  | {
      readonly ok: true;
      readonly threadId: ThreadId;
      readonly mode: DiscussionImplementationMode;
    }
  | {
      readonly ok: false;
      readonly interrupted: boolean;
      readonly error: string | null;
    };

const LINK_RETRY_DELAY_MS = 500;

async function linkDiscussionImplementationWithRetry(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: ThreadId;
  readonly turn: number;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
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
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to start an implementation thread.")),
    };
  }

  const built = buildDiscussionImplementationPrompt({
    mode: input.mode,
    brief: input.brief,
    summaryMarkdown: input.mode === "new" ? input.summaryMarkdown : undefined,
    discussionRef: { environmentId: input.environmentId, runId: input.runId },
    discussionTitle: input.discussionTitle,
    driverKind: input.driverKind,
    useSwarm: input.mode === "new" ? input.useSwarm : false,
  });
  if (built.text.trim().length === 0) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("Enter implementation instructions before starting.")),
    };
  }

  let targetThreadId: ThreadId;
  let threadTitleForActivity: string;

  if (input.mode === "new") {
    const metadata = makeTurnCommandMetadata();
    const cleanedTitle =
      input.discussionTitle.trim() || stripLeadingDiscussionSwarmCommand(input.brief).trim();
    const startInput = buildProjectThreadStartTurnInput(
      {
        ...metadata,
        projectId: input.projectId,
        projectCwd: input.projectCwd,
        text: built.text,
        titleText: cleanedTitle,
        ...(built.context ? { context: built.context } : {}),
        uploadedAttachments: [],
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: "default",
        workspaceMode: input.workspaceMode,
        branch: null,
        worktreePath: null,
        startFromOrigin: false,
      },
      input.resolve,
    );
    const launched = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId: input.environmentId,
        input: { ...startInput, resendUntilAnswered: true },
      },
      { label: "discussion implement launch", reportFailure: false },
    );
    if (launched._tag === "Failure") {
      if (isAtomCommandInterrupted(launched)) {
        return { ok: false, interrupted: true, error: null };
      }
      return {
        ok: false,
        interrupted: false,
        error:
          thrownErrorMessage(squashAtomCommandFailure(launched), input.resolve) ??
          input.resolve(msg("Could not start implementation thread.")),
      };
    }
    targetThreadId = ThreadId.make(metadata.threadId);
    threadTitleForActivity = cleanedTitle;
  } else {
    const metadata = makeQueuedMessageMetadata();
    const sent = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId: input.environmentId,
        input: {
          commandId: CommandId.make(metadata.commandId),
          creationSource: "mobile",
          threadId: input.targetThread.id,
          message: {
            messageId: MessageId.make(metadata.messageId),
            role: "user",
            text: built.text,
            attachments: [],
          },
          modelSelection: input.targetThread.modelSelection,
          runtimeMode: input.targetThread.runtimeMode,
          interactionMode: "default",
          dispatchMode: input.targetIsRunning ? "queue" : "auto",
          createdAt: metadata.createdAt,
          resendUntilAnswered: true,
        },
      },
      { label: "discussion implement continue", reportFailure: false },
    );
    if (sent._tag === "Failure") {
      if (isAtomCommandInterrupted(sent)) {
        return { ok: false, interrupted: true, error: null };
      }
      return {
        ok: false,
        interrupted: false,
        error:
          thrownErrorMessage(squashAtomCommandFailure(sent), input.resolve) ??
          input.resolve(msg("Could not send revisions to the implementation thread.")),
      };
    }
    targetThreadId = input.targetThread.id;
    threadTitleForActivity = input.targetThread.title;
  }

  armAgentAwarenessLiveActivityForLocalWork({
    environmentId: input.environmentId,
    threadTitle: threadTitleForActivity,
    projectTitle:
      appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId)?.environment
        .label ?? "T3 Code",
  });

  rememberDiscussionImplementationSource(input.environmentId, targetThreadId, {
    environmentId: input.environmentId,
    runId: input.runId,
    projectId: input.projectId,
    title: input.discussionTitle,
    linking: true,
  });

  // Run at module scope so navigating away never cancels linking; surface any terminal failure.
  void linkDiscussionImplementationWithRetry({
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: targetThreadId,
    turn: input.turn,
    label: input.label,
    member: input.member,
    resolve: input.resolve,
  }).then((linkResult) => {
    if (linkResult.ok) return;
    clearRememberedDiscussionImplementationSource(input.environmentId, targetThreadId, input.runId);
    Dialog.alert(input.resolve(msg("Could not link implementation")), linkResult.error);
  });

  return {
    ok: true,
    threadId: targetThreadId,
    mode: input.mode,
  };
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
