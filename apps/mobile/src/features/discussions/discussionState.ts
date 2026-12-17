import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  discussionDisplayTitle,
  resolveNewDiscussionProjects,
  type NewDiscussionProjectOption,
} from "@t3tools/client-runtime/discussion";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  DISCUSSION_WORKFLOW,
  isDiscussionArchived,
  isDiscussionPinned,
  type DiscussionAction,
  type DiscussionInput,
  type EnvironmentId,
  type SidebarProjectGroupingMode,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import { CommonActions, StackActions, useNavigation } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useServerConfigs } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useWorkspaceEnvironments } from "../../state/workspace";
import type { DiscussionListMode, DiscussionModelPickerSession } from "./contracts";
import {
  canReopenDiscussion,
  clearPickerSessionForOwner,
  clearPickerSessionIfMatch,
  discussionDestructiveStateSnapshot,
  isDestructiveSnapshotUnchanged,
  isDiscussionRunActiveForArchive,
  normalizeBaseRefSha,
  resolveFilteredProjectKeys,
  type DiscussionDestructiveSnapshot,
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
  const result = await executeAtomQuery(
    appAtomRegistry,
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
    { refresh: true, reportFailure: false },
  );
  if (result._tag === "Failure") {
    return {
      ok: false,
      interrupted: isAtomCommandInterrupted(result),
      cause: result.cause,
    };
  }
  return { ok: true, detail: result.value };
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
    const initialTitle = discussionDisplayTitle(run.title) || run.title;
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
                serverEnvironment.workflowRun({ environmentId, input: { runId: run.runId } }),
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
