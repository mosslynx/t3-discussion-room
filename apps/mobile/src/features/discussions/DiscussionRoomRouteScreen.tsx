import { useAtomValue } from "@effect/atom-react";
import {
  discussionBranchSummaries,
  discussionDisplayTitle,
  discussionIndependentPriorRoundCount,
  discussionInput,
  discussionMembers,
  discussionMentions,
  discussionQueuedCancelDraftRestore,
  discussionRunningScopes,
  discussionSendActionMode,
  discussionTimeline,
  discussionTurnSummary,
  discussionViewItems,
  isDiscussionTurnRunning,
  nextDiscussionMemberName,
  resolveNewDiscussionProjects,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  discussionMessageStep,
  discussionScope,
  isDiscussionArchived,
  isDiscussionPinned,
  resolveDiscussionRoster,
  resolveDiscussionSummaryModel,
  type EnvironmentId,
  type ModelSelection,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ThreadId,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import {
  StackActions,
  useFocusEffect,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useHardwareBack } from "../../lib/backHandler";
import { serverConfigForCwd } from "../../lib/modelOptions";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShell,
  useServerConfigs,
} from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreads } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useWorkspaceState } from "../../state/workspace";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import type {
  DiscussionAudience,
  DiscussionResponseMode,
  DiscussionRoomViewProps,
  DiscussionRouteParams,
} from "./contracts";
import { DiscussionComposer } from "./DiscussionComposer";
import {
  areDraftMentionTargetsStale,
  audienceScopeKey,
  buildDiscussionMessagePayload,
  canReopenDiscussion,
  createDraftMentionPin,
  createInitialComposerRoomState,
  deriveInitialDraftSelections,
  discussionDestructiveStateSnapshot,
  formatAudienceLabel,
  hasUnrestorableQueuedPayload,
  isDestructiveSnapshotUnchanged,
  isDiscussionRunActiveForArchive,
  latestReplyKeyByThread,
  modelDisplayLabel,
  normalizeBaseRefSha,
  providerDisplayNamesMap,
  providerForInstance,
  reconcileComposerRoomState,
  resolveDiscussionRuntimeModeState,
  resolveFirstDiscussionRecipients,
  resolveRuntimeModeTargetSelections,
  resolveSourceThreadBaseRefCwd,
  resolveTurnSummaryTarget,
  sameAudience,
  sharedRuntimeModeLimitsInstance,
  shouldRedirectDiscussionToWorkflowRun,
  updateDraftMentionPinOnPromptChange,
  type DiscussionComposerRoomState,
  type DiscussionDestructiveSnapshot,
  type DiscussionProviderLimitsState,
  type DraftDiscussionMember,
  type DraftMentionPin,
} from "./discussionHelpers";
import { validateDiscussionRouteParams } from "./discussionLinking";
import { DiscussionRoomSheet } from "./DiscussionRoomSheet";
import {
  cancelPendingDiscussionModelPicker,
  clearDiscussionModelPickerSessionsForOwner,
  fetchFreshDiscussionDetail,
  openDiscussionModelPicker,
  scheduleDiscussionModelPicker,
  useDiscussionActions,
} from "./discussionState";
import { DiscussionTurnCard } from "./DiscussionTurnCard";

const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-discussion:empty-thread-structure"),
);
const EMPTY_THREAD_ERROR_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile-discussion:empty-thread-error"),
);

function DiscussionNewView(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: string;
  readonly initialBaseRef?: string;
  readonly sourceThreadId?: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const composerBottomInset = useComposerBottomInset();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const rawConfig = useEnvironmentServerConfig(props.environmentId);
  const { environments, state: workspaceState } = useWorkspaceState();
  const canStart = useAtomValue(
    serverEnvironment.startDiscussion.permissionAtom(props.environmentId),
  );
  const startDiscussion = useAtomCommand(serverEnvironment.startDiscussion, {
    label: "discussion start",
    reportFailure: false,
  });

  const ownerKey = `new:${props.environmentId}:${props.projectId ?? props.sourceThreadId ?? ""}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear orphaned model picker sessions when leaving the new-discussion setup screen.
  useEffect(() => {
    return () => {
      clearDiscussionModelPickerSessionsForOwner(ownerKey);
    };
  }, [ownerKey]);

  const live = useEnvironmentQuery(
    serverEnvironment.workflowsLive({ environmentId: props.environmentId, input: {} }),
  );
  const discussionAvailable = live.data?.workflows.some(
    (item) => item.name === DISCUSSION_WORKFLOW && item.version === 1,
  );

  const explicitBaseRef = normalizeBaseRefSha(props.initialBaseRef);
  const sourceThreadRef = props.sourceThreadId
    ? scopeThreadRef(props.environmentId, props.sourceThreadId)
    : null;
  const sourceThreadShell = useQuietThreadShell(sourceThreadRef);
  const needsSourceThreadDetail =
    sourceThreadRef !== null &&
    sourceThreadShell === null &&
    (explicitBaseRef === null || !props.projectId);
  const sourceThreadDetail = useAtomValue(
    needsSourceThreadDetail
      ? environmentThreadDetails.quietThreadAtom(sourceThreadRef)
      : EMPTY_THREAD_STRUCTURE_ATOM,
  );
  const sourceThreadDetailError = useAtomValue(
    needsSourceThreadDetail
      ? environmentThreadDetails.errorAtom(sourceThreadRef)
      : EMPTY_THREAD_ERROR_ATOM,
  );
  const sourceThreadMeta = useEnvironmentQuery(
    !props.projectId &&
      sourceThreadRef !== null &&
      sourceThreadShell === null &&
      sourceThreadDetail === null
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: props.environmentId,
          input: { threadIds: [sourceThreadRef.threadId] },
        })
      : null,
  );
  const sourceProjectId =
    sourceThreadShell?.projectId !== undefined
      ? String(sourceThreadShell.projectId)
      : sourceThreadDetail?.projection.thread.projectId !== undefined
        ? String(sourceThreadDetail.projection.thread.projectId)
        : sourceThreadRef && sourceThreadMeta.data?.[sourceThreadRef.threadId]?.projectId
          ? String(sourceThreadMeta.data[sourceThreadRef.threadId]!.projectId)
          : undefined;
  const sourceThreadWorktreePath =
    sourceThreadShell?.worktreePath ?? sourceThreadDetail?.projection.thread.worktreePath ?? null;
  const requestedProjectId = props.projectId ?? sourceProjectId;
  const hasExplicitTarget = Boolean(props.projectId || props.sourceThreadId);

  const targetEnv = environments.find((env) => env.environmentId === props.environmentId);
  const isResolvingProject =
    workspaceState.isLoadingConnections ||
    workspaceState.hasPendingShellSnapshot ||
    workspaceState.hasSyncingConnectedEnvironment ||
    targetEnv?.connectionState === "connecting" ||
    targetEnv?.connectionState === "reconnecting" ||
    sourceThreadMeta.isPending ||
    (needsSourceThreadDetail &&
      !props.projectId &&
      sourceThreadDetail === null &&
      sourceThreadDetailError === null);

  const explicitProject = requestedProjectId
    ? projects.find(
        (candidate) =>
          candidate.environmentId === props.environmentId &&
          String(candidate.id) === requestedProjectId,
      )
    : undefined;
  const fallbackProject = !hasExplicitTarget
    ? resolveNewDiscussionProjects({
        projects: projects.filter((item) => item.environmentId === props.environmentId),
        serverConfigs,
      })[0]?.project
    : undefined;
  const project = hasExplicitTarget ? (explicitProject ?? null) : (fallbackProject ?? null);
  const explicitProjectMissing = hasExplicitTarget && project === null && !isResolvingProject;

  const isResolvingSourceWorktree =
    needsSourceThreadDetail &&
    sourceThreadDetail === null &&
    sourceThreadDetailError === null &&
    (sourceProjectId === undefined || (project !== null && sourceProjectId === String(project.id)));
  const sourceWorktreeFailed =
    needsSourceThreadDetail &&
    explicitBaseRef === null &&
    sourceThreadDetail === null &&
    sourceThreadDetailError !== null;
  const baseRefCwd = resolveSourceThreadBaseRefCwd({
    project,
    sourceThreadProjectId: sourceProjectId,
    sourceThreadWorktreePath,
  });
  const vcsStatus = useEnvironmentQuery(
    explicitBaseRef === null && baseRefCwd && !isResolvingSourceWorktree && !sourceWorktreeFailed
      ? vcsEnvironment.status({
          environmentId: props.environmentId,
          input: {
            cwd: baseRefCwd,
            includeRemote: false,
            omitWorkingTreeFiles: true,
          },
        })
      : null,
  );
  const effectiveBaseRef = sourceWorktreeFailed
    ? null
    : (explicitBaseRef ?? normalizeBaseRefSha(vcsStatus.data?.headSha ?? null));

  const effectiveCwd = baseRefCwd ?? project?.workspaceRoot ?? null;
  const serverConfig = serverConfigForCwd(rawConfig, effectiveCwd);
  const names = providerDisplayNamesMap(serverConfig?.providers ?? []);
  const defaultSelections = deriveInitialDraftSelections(serverConfig, project?.id ?? null);
  const defaultDraftMembers: ReadonlyArray<DraftDiscussionMember> = defaultSelections.map(
    (selection, index) => ({
      draftId: `default:${index}:${selection.instanceId}:${selection.model}`,
      selection,
    }),
  );

  const [customDraftMembers, setCustomDraftMembers] =
    useState<ReadonlyArray<DraftDiscussionMember> | null>(null);
  const draftMembers = customDraftMembers ?? defaultDraftMembers;
  const selections = draftMembers.map((entry) => entry.selection);
  const previewMembers = discussionMembers(selections, names);

  const [draftSummaryModel, setDraftSummaryModel] = useState<ModelSelection | null>(null);
  const [prompt, setPrompt] = useState("");
  const [pinnedMention, setPinnedMention] = useState<DraftMentionPin | null>(null);
  const [responseMode, setResponseMode] = useState<DiscussionResponseMode>("free");
  const [followUps, setFollowUps] = useState(3);
  const [autoSummarize, setAutoSummarize] = useState(false);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("approval-required");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef<{ readonly payload: string; readonly id: string } | null>(null);

  const handlePromptChange = (nextPrompt: string) => {
    setPrompt(nextPrompt);
    setPinnedMention((previousPin) =>
      updateDraftMentionPinOnPromptChange({
        previousPin,
        nextPrompt,
        participants: previewMembers,
        draftMembers,
      }),
    );
  };

  const confirmUpdatedMentions = () => {
    void Haptics.selectionAsync();
    setPinnedMention(createDraftMentionPin(prompt, previewMembers, draftMembers));
  };

  const mentionsStale = areDraftMentionTargetsStale({
    prompt,
    participants: previewMembers,
    draftMembers,
    pinned: pinnedMention,
  });

  const firstRecipientsResult = resolveFirstDiscussionRecipients({
    prompt,
    participants: previewMembers,
    responseMode,
  });

  const allDraftIndices = selections.map((_, index) => index);
  const runtimeModeTargets = resolveRuntimeModeTargetSelections({
    responseMode,
    followUps,
    recipients: firstRecipientsResult.ok ? firstRecipientsResult.recipients : allDraftIndices,
    activeEligible: allDraftIndices,
    selections,
  });
  const limitsInstanceId = sharedRuntimeModeLimitsInstance(runtimeModeTargets);
  const runtimeModeLimits = useEnvironmentQuery(
    limitsInstanceId && effectiveCwd
      ? serverEnvironment.providerRuntimeModeLimits({
          environmentId: props.environmentId,
          input: { instanceId: limitsInstanceId, cwd: effectiveCwd },
        })
      : null,
  );
  const providerLimitsState: DiscussionProviderLimitsState =
    !limitsInstanceId || !effectiveCwd
      ? { status: "idle" }
      : runtimeModeLimits.isPending
        ? { status: "loading" }
        : runtimeModeLimits.error
          ? { status: "error", error: runtimeModeLimits.error }
          : { status: "ready", limits: runtimeModeLimits.data?.limits };
  const runtimeModeState = resolveDiscussionRuntimeModeState({
    requestedMode: runtimeMode,
    selections: runtimeModeTargets,
    serverConfig,
    providerLimitsState,
    resolve: m,
  });
  const effectiveRuntimeMode = runtimeModeState.effectiveMode;

  const openAddModelPicker = () => {
    openDiscussionModelPicker(navigation, {
      ownerKey,
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      cwd: effectiveCwd,
      selectedModel: null,
      runtimeMode: effectiveRuntimeMode,
      onSelectModel: (selection) => {
        setCustomDraftMembers((current) => [
          ...(current ?? defaultDraftMembers),
          { draftId: uuidv4(), selection },
        ]);
      },
      onUpdateOptionSelections: () => {},
      onUpdateRuntimeMode: setRuntimeMode,
    });
  };

  const openEditModelPicker = (index: number) => {
    const current = selections[index];
    if (!current) return;
    openDiscussionModelPicker(navigation, {
      ownerKey,
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      cwd: effectiveCwd,
      selectedModel: current,
      runtimeMode: effectiveRuntimeMode,
      onSelectModel: (selection) => {
        setCustomDraftMembers((prev) => {
          const base = prev ?? defaultDraftMembers;
          return base.map((item, i) => (i === index ? { ...item, selection } : item));
        });
      },
      onUpdateOptionSelections: (options) => {
        setCustomDraftMembers((prev) => {
          const base = prev ?? defaultDraftMembers;
          return base.map((item, i) =>
            i === index ? { ...item, selection: { ...item.selection, options } } : item,
          );
        });
      },
      onUpdateRuntimeMode: setRuntimeMode,
    });
  };

  const openSummaryModelPicker = () => {
    openDiscussionModelPicker(navigation, {
      ownerKey,
      environmentId: props.environmentId,
      projectId: project?.id ?? null,
      cwd: effectiveCwd,
      selectedModel: draftSummaryModel,
      runtimeMode: effectiveRuntimeMode,
      onSelectModel: (selection) => setDraftSummaryModel(selection),
      onUpdateOptionSelections: (options) =>
        setDraftSummaryModel((current) => (current ? { ...current, options } : current)),
    });
  };

  const removeDraftMember = (index: number) => {
    void Haptics.selectionAsync();
    setCustomDraftMembers((prev) => {
      const base = prev ?? defaultDraftMembers;
      return base.filter((_, i) => i !== index);
    });
  };

  const retrySourceThreadLoad = () => {
    if (sourceThreadRef) {
      appAtomRegistry.refresh(
        environmentThreads.stateAtom(sourceThreadRef.environmentId, sourceThreadRef.threadId),
      );
    }
    sourceThreadMeta.refresh();
  };

  const disabledReason = !canStart
    ? gt`You do not have permission to start a discussion.`
    : discussionAvailable === false
      ? gt`This server does not support discussions.`
      : project === null
        ? isResolvingProject
          ? gt`Loading project…`
          : hasExplicitTarget
            ? gt`The requested project could not be found in this environment.`
            : gt`Choose a project with Workflows enabled.`
        : sourceWorktreeFailed
          ? gt`Could not load the source thread to determine its Git branch. Retry before starting.`
          : effectiveBaseRef === null
            ? isResolvingSourceWorktree || vcsStatus.isPending
              ? gt`Reading Git base commit…`
              : gt`Open a Git project with at least one commit.`
            : runtimeModeState.denialReason !== null
              ? runtimeModeState.denialReason
              : selections.length < 2
                ? gt`Add at least two models to start.`
                : mentionsStale
                  ? gt`Mentioned members changed after editing the roster. Review @mentions before sending.`
                  : !firstRecipientsResult.ok
                    ? firstRecipientsResult.reason === "invalid-mention"
                      ? gt`Check the name after @.`
                      : firstRecipientsResult.reason === "independent-needs-two"
                        ? gt`Independent answers need at least two members.`
                        : gt`Add at least two models to start.`
                    : null;

  const handleStart = async () => {
    const trimmed = prompt.trim();
    if (
      !trimmed ||
      busy ||
      !project ||
      sourceWorktreeFailed ||
      !effectiveBaseRef ||
      selections.length < 2 ||
      !canStart ||
      mentionsStale ||
      runtimeModeState.denialReason !== null ||
      !firstRecipientsResult.ok
    ) {
      return;
    }
    const { routing } = buildDiscussionMessagePayload({
      question: trimmed,
      audience: null,
      recipients: firstRecipientsResult.recipients,
      responseMode,
      followUps,
      autoSummarize,
      includeHistory: false,
      runtimeMode: effectiveRuntimeMode,
      selections,
    });
    const initial = discussionInput(
      String(project.id),
      effectiveBaseRef,
      trimmed,
      "chat",
      selections,
      names,
      effectiveRuntimeMode,
      draftSummaryModel,
    );
    if (!initial) {
      setError(gt`Choose at least two available models before starting.`);
      return;
    }

    const payloadKey = JSON.stringify([initial, routing]);
    const idempotencyKey =
      attemptRef.current?.payload === payloadKey ? attemptRef.current.id : uuidv4();
    attemptRef.current = { payload: payloadKey, id: idempotencyKey };

    setBusy(true);
    setError(null);
    const result = await startDiscussion({
      environmentId: props.environmentId,
      input: {
        idempotencyKey,
        discussion: { ...initial, chat: routing },
      },
    });
    setBusy(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    attemptRef.current = null;
    navigation.dispatch(
      StackActions.replace("Discussion", {
        environmentId: String(props.environmentId),
        runId: result.value.runId,
      }),
    );
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`New discussion`}
        subtitle={project?.title ?? undefined}
        onBackToList={goBack}
      />

      <ScreenContent surface="screen">
        <View className="flex-1">
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-4 px-4 pb-6 pt-3"
          >
            {error ? <ErrorBanner message={error} /> : null}
            {live.error ? <ErrorBanner message={live.error} /> : null}
            {sourceThreadMeta.error ? <ErrorBanner message={sourceThreadMeta.error} /> : null}
            {sourceWorktreeFailed ? (
              <View className="gap-2 rounded-2xl border border-danger-border bg-danger p-3.5">
                <Text className="text-xs text-danger-foreground">
                  {sourceThreadDetailError ||
                    gt`Could not load the source thread to verify its Git branch.`}
                </Text>
                <View className="self-start">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Retry`}
                    onPress={retrySourceThreadLoad}
                  />
                </View>
              </View>
            ) : sourceThreadDetailError ? (
              <ErrorBanner message={sourceThreadDetailError} />
            ) : null}
            {explicitProjectMissing && !sourceThreadMeta.error && !sourceThreadDetailError ? (
              <ErrorBanner
                message={gt`The requested project could not be found in this environment.`}
              />
            ) : null}
            {mentionsStale ? (
              <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
                  <T>
                    Mentioned members changed after editing the roster. Review @mentions before
                    sending.
                  </T>
                </Text>
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Keep @mentions`}
                  onPress={confirmUpdatedMentions}
                />
              </View>
            ) : null}

            {/* Project & base commit summary */}
            <ListSection title={gt`Workspace`}>
              <View className="gap-1 bg-grouped-card px-4 py-3">
                <Text className="font-t3-medium text-base text-foreground">
                  {project?.title ??
                    (isResolvingProject
                      ? gt`Loading project…`
                      : hasExplicitTarget
                        ? gt`Project not found`
                        : gt`No project selected`)}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {effectiveBaseRef
                    ? gt`Base commit ${{ sha: effectiveBaseRef.slice(0, 8) }}`
                    : sourceWorktreeFailed
                      ? gt`Source thread branch could not be verified.`
                      : isResolvingProject || isResolvingSourceWorktree
                        ? gt`Connecting to environment…`
                        : vcsStatus.isPending
                          ? gt`Resolving base commit…`
                          : gt`Requires a Git repository with at least one commit.`}
                </Text>
              </View>
            </ListSection>

            {/* Participants */}
            <ListSection
              title={gt`Members (${{ count: selections.length }})`}
              footer={gt`Tap any member to switch its model or reasoning effort.`}
            >
              {draftMembers.map((draftMember, index) => {
                const { selection } = draftMember;
                const memberName = previewMembers[index]?.name ?? selection.model;
                const provider = providerForInstance(serverConfig, selection.instanceId);
                return (
                  <View
                    key={draftMember.draftId}
                    className="flex-row items-center gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openEditModelPicker(index)}
                      className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
                    >
                      <View className="size-7 items-center justify-center rounded-full bg-card">
                        {provider ? (
                          <ProviderIcon
                            provider={provider.driver}
                            iconUrl={provider.iconUrl}
                            size={18}
                          />
                        ) : (
                          <SymbolView
                            name="robot"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                          />
                        )}
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          numberOfLines={1}
                          className="font-t3-medium text-base text-foreground"
                        >
                          {memberName}
                        </Text>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {modelDisplayLabel(serverConfig, selection)}
                        </Text>
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={14}
                        tintColorClassName="accent-chevron"
                      />
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Remove ${{ name: memberName }}`}
                      onPress={() => removeDraftMember(index)}
                      hitSlop={8}
                      className="size-8 items-center justify-center rounded-full active:opacity-60"
                    >
                      <SymbolView
                        name="xmark.circle"
                        size={18}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  </View>
                );
              })}

              <ListActionRow
                icon="person.badge.plus"
                label={gt`Add model`}
                onPress={openAddModelPicker}
              />
            </ListSection>

            {/* Optional summary model */}
            <ListSection title={gt`Round summary model`}>
              <ListActionRow
                icon="doc.text"
                label={
                  draftSummaryModel
                    ? modelDisplayLabel(serverConfig, draftSummaryModel)
                    : gt`Automatic`
                }
                description={
                  draftSummaryModel
                    ? gt`Dedicated summary model`
                    : gt`Uses the latest active speaker in each round`
                }
                onPress={openSummaryModelPicker}
              />
              {draftSummaryModel ? (
                <ListActionRow
                  icon="arrow.uturn.backward"
                  label={gt`Reset to automatic`}
                  onPress={() => setDraftSummaryModel(null)}
                />
              ) : null}
            </ListSection>
          </ScreenScrollView>

          <KeyboardStickyView offset={{ closed: 0, opened: Math.max(0, composerBottomInset - 8) }}>
            <DiscussionComposer
              prompt={prompt}
              onChangePrompt={handlePromptChange}
              placeholder={gt`Ask the room a question…`}
              responseMode={responseMode}
              onChangeResponseMode={setResponseMode}
              canUseMultiMemberModes
              followUps={followUps}
              onChangeFollowUps={setFollowUps}
              autoSummarize={autoSummarize}
              onChangeAutoSummarize={setAutoSummarize}
              includeHistory={false}
              onChangeIncludeHistory={() => {}}
              priorRoundCount={0}
              runtimeMode={effectiveRuntimeMode}
              runtimeModeChoices={runtimeModeState.choices}
              onChangeRuntimeMode={setRuntimeMode}
              mentionMembers={previewMembers.map((member, index) => ({
                index,
                name: member.name,
              }))}
              allMembers={previewMembers}
              queuedMessage={null}
              canStop={false}
              busy={busy}
              disabledReason={disabledReason}
              onSend={() => void handleStart()}
              bottomInset={composerBottomInset}
            />
          </KeyboardStickyView>
        </View>
      </ScreenContent>
    </View>
  );
}

export function DiscussionRoomView(props: DiscussionRoomViewProps) {
  const { environmentId, runId } = props;
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const navigation = useNavigation();
  const composerBottomInset = useComposerBottomInset();
  const listRef = useRef<LegendListRef>(null);

  const projects = useProjects();
  const rawConfig = useEnvironmentServerConfig(environmentId);
  const canUpdate = useAtomValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId));
  const updateDiscussion = useAtomCommand(serverEnvironment.updateDiscussion, {
    label: "discussion update",
    reportFailure: false,
  });
  const resumeWorkflow = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "discussion resume",
    reportFailure: false,
  });
  const lifecycleActions = useDiscussionActions();

  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const data = detail.data;
  const run = data?.run ?? null;
  const input = data?.discussion ?? null;
  const redirectToWorkflowRun = shouldRedirectDiscussionToWorkflowRun(data);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Redirect non-chat workflow runs to WorkflowRun so legacy host-mode discussions reach their publish prompt.
  useEffect(() => {
    if (!redirectToWorkflowRun) return;
    navigation.dispatch(
      StackActions.replace("WorkflowRun", {
        environmentId: String(environmentId),
        runId,
      }),
    );
  }, [environmentId, navigation, redirectToWorkflowRun, runId]);

  const project = input
    ? (projects.find(
        (candidate) =>
          candidate.environmentId === environmentId && String(candidate.id) === input.project,
      ) ?? null)
    : null;
  const serverConfig = serverConfigForCwd(rawConfig, project?.workspaceRoot ?? null);
  const names = providerDisplayNamesMap(serverConfig?.providers ?? []);

  const roster = input && data ? resolveDiscussionRoster(input.participants, data.steps) : null;
  const members = roster?.participants ?? [];
  const activeMembers = roster?.activeMembers ?? [];
  const removedMembers = roster?.removedMembers ?? [];
  const removedMemberSet = new Set(removedMembers);

  const timeline = input && data ? discussionTimeline(input, data.steps) : [];
  const latest = timeline.at(-1)?.message;
  const turn = timeline.length;
  const latestAllTurn = timeline.at(-1)?.turn ?? -1;
  const ended = run !== null && run.endedAt !== null;
  const allowReopen = canReopenDiscussion(input, run);
  const archived = run !== null && !ended && isDiscussionArchived(run);
  const pinned = run !== null && !ended && !archived && isDiscussionPinned(run);
  const ready =
    run !== null && run.status === "waiting" && run.detail === discussionMessageStep(turn);
  const queuedDiscussion = data?.queuedDiscussion ?? null;

  const runKey = `${environmentId}:${runId}`;
  const ownerKey = `run:${runKey}`;
  const hasChatDetail = Boolean(data && input && !redirectToWorkflowRun);

  const [rawComposerState, setRawComposerState] = useState<DiscussionComposerRoomState>(() =>
    createInitialComposerRoomState({
      runKey,
      hasDetail: hasChatDetail,
      latest,
      memberCount: members.length,
      inputRuntimeMode: input?.runtimeMode,
    }),
  );
  const composerState = reconcileComposerRoomState(rawComposerState, {
    runKey,
    hasDetail: hasChatDetail,
    latest,
    memberCount: members.length,
    inputRuntimeMode: input?.runtimeMode,
  });
  if (composerState !== rawComposerState) {
    setRawComposerState(composerState);
  }

  const audience = composerState.audience;
  const responseMode = composerState.responseMode;
  const followUps = composerState.followUps;
  const autoSummarize = composerState.autoSummarize;
  const includeHistory = composerState.includeHistory;
  const requestedRuntimeMode = composerState.runtimeMode;

  const setAudience = (next: DiscussionAudience) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, audience: next }));
  const setResponseMode = (next: DiscussionResponseMode) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, responseMode: next }));
  const setFollowUps = (next: number) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, followUps: next }));
  const setAutoSummarize = (next: boolean) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, autoSummarize: next }));
  const setIncludeHistory = (next: boolean) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, includeHistory: next }));
  const setRuntimeMode = (next: RuntimeMode) =>
    setRawComposerState((prev) => ({ ...prev, initializedFromDetail: true, runtimeMode: next }));

  const [draftsByScope, setDraftsByScope] = useState<Readonly<Record<string, string>>>({});
  const [memberSelectionOverrides, setMemberSelectionOverrides] = useState<
    ReadonlyMap<number, ModelSelection>
  >(() => new Map());
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mutatingMembers, setMutatingMembers] = useState(false);
  const [summarizingTurns, setSummarizingTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef<{ readonly payload: string; readonly id: string } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending picker transitions and clear orphaned model picker sessions on unmount.
  useEffect(() => {
    return () => {
      clearDiscussionModelPickerSessionsForOwner(ownerKey);
    };
  }, [ownerKey]);

  useFocusEffect(
    useCallback(() => {
      return () => {
        cancelPendingDiscussionModelPicker(ownerKey);
      };
    }, [ownerKey]),
  );

  useHardwareBack(sheetOpen, () => {
    cancelPendingDiscussionModelPicker(ownerKey);
    setSheetOpen(false);
    return true;
  });

  const selections: ReadonlyArray<ModelSelection> = roster
    ? roster.participants.map((participant, index) => {
        const override = memberSelectionOverrides.get(index);
        if (override) {
          return {
            instanceId: participant.instanceId,
            model: override.model,
            ...(override.options ? { options: override.options } : {}),
          };
        }
        const latestModel = latest?.models[index];
        if (latestModel) {
          return {
            instanceId: participant.instanceId,
            model: latestModel.model,
            ...(latestModel.options ? { options: latestModel.options } : {}),
          };
        }
        return {
          instanceId: participant.instanceId,
          model: participant.model,
          ...(participant.options ? { options: participant.options } : {}),
        };
      })
    : [];

  const summaryModel =
    input && data
      ? resolveDiscussionSummaryModel(input.summaryModel, data.steps).summaryModel
      : null;

  const scope = audienceScopeKey(audience);
  const currentPrompt = draftsByScope[scope] ?? "";
  const setPromptForScope = (targetScope: string, value: string) => {
    setDraftsByScope((previous) => ({ ...previous, [targetScope]: value }));
  };

  const eligible = audience ?? activeMembers;
  const removedInAudience = audience ? audience.filter((index) => removedMemberSet.has(index)) : [];
  const activeEligible = eligible.filter((index) => !removedMemberSet.has(index));
  const canUseMultiMemberModes = eligible.length >= 2;
  const effectiveResponseMode: DiscussionResponseMode =
    !canUseMultiMemberModes && (responseMode === "independent" || responseMode === "free")
      ? "normal"
      : responseMode;

  const scopedTimeline = discussionViewItems(timeline, audience, members.length);
  // Compute fallback request ownership across the FULL timeline so reused independent threads
  // never render turnId-less requests in two channels at once.
  const latestReplyKeyMap = latestReplyKeyByThread(timeline, environmentId);
  const priorRoundCount = discussionIndependentPriorRoundCount(timeline);
  const runningScopes = discussionRunningScopes(timeline, members.length, !ended);
  const branches = discussionBranchSummaries(timeline, members.length);

  const mentioned = discussionMentions(currentPrompt, members);
  const recipients = mentioned && mentioned.length > 0 ? mentioned : activeEligible;

  const runtimeModeTargets = resolveRuntimeModeTargetSelections({
    responseMode: effectiveResponseMode,
    followUps,
    recipients,
    activeEligible,
    selections,
  });
  const limitsInstanceId = sharedRuntimeModeLimitsInstance(runtimeModeTargets);
  const runtimeModeLimits = useEnvironmentQuery(
    limitsInstanceId && project?.workspaceRoot
      ? serverEnvironment.providerRuntimeModeLimits({
          environmentId,
          input: { instanceId: limitsInstanceId, cwd: project.workspaceRoot },
        })
      : null,
  );
  const providerLimitsState: DiscussionProviderLimitsState =
    !limitsInstanceId || !project?.workspaceRoot
      ? { status: "idle" }
      : runtimeModeLimits.isPending
        ? { status: "loading" }
        : runtimeModeLimits.error
          ? { status: "error", error: runtimeModeLimits.error }
          : { status: "ready", limits: runtimeModeLimits.data?.limits };
  const runtimeModeState = resolveDiscussionRuntimeModeState({
    requestedMode: requestedRuntimeMode,
    selections: runtimeModeTargets,
    serverConfig,
    providerLimitsState,
    resolve: m,
  });
  const effectiveRuntimeMode = runtimeModeState.effectiveMode;

  const canStop = run !== null && !ended && !ready && !busy && canUpdate && turn > 0;
  const canMutateQueue = Boolean(run && !ended && run.status !== "paused" && canUpdate && !busy);
  const queueDisabledReason = !canUpdate
    ? gt`You do not have permission to update this discussion.`
    : ended
      ? gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume this discussion before editing the queue.`
        : null;
  const canManageMembers =
    ready && !ended && !busy && queuedDiscussion === null && canUpdate && !mutatingMembers;
  const memberManageDisabledReason = canManageMembers
    ? null
    : ended
      ? gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume the discussion to edit members.`
        : !canUpdate
          ? gt`You do not have permission to update this discussion.`
          : mutatingMembers
            ? gt`Updating members…`
            : gt`Wait for the current round to finish before changing members.`;
  const canEditSummaryModel = !ended && run?.status !== "paused" && canUpdate;

  const composerDisabledReason = !canUpdate
    ? gt`You do not have permission to update this discussion.`
    : ended
      ? allowReopen
        ? gt`Reopen this discussion to continue messaging.`
        : gt`This discussion has ended.`
      : run?.status === "paused"
        ? gt`Resume this discussion before sending a message.`
        : removedInAudience.length > 0
          ? gt`Restore the removed member above to message this channel.`
          : runtimeModeState.denialReason !== null
            ? runtimeModeState.denialReason
            : mentioned === null
              ? gt`Check the name after @.`
              : recipients.some((index) => !activeEligible.includes(index))
                ? gt`Mentioned member is not in this channel.`
                : effectiveResponseMode === "independent" && recipients.length < 2
                  ? gt`Independent answers need at least two members.`
                  : recipients.length === 0
                    ? gt`No active members available in this channel.`
                    : null;

  const stepByName = new Map((data?.steps ?? []).map((step) => [step.name, step]));
  const latestScopedTurnItem = scopedTimeline.at(-1) ?? null;
  const latestScopedSummary = latestScopedTurnItem
    ? discussionTurnSummary(data?.steps ?? [], latestScopedTurnItem.turn, stepByName)
    : null;
  const latestScopedRunning =
    latestScopedTurnItem !== null && run !== null
      ? isDiscussionTurnRunning({
          turn: latestScopedTurnItem.turn,
          message: latestScopedTurnItem.message,
          replies: latestScopedTurnItem.replies,
          stepNames: stepByName,
          summaryStatus: latestScopedSummary?.status ?? null,
          latestAllTurn,
          runEnded: ended,
          runStatus: run.status,
        })
      : false;
  const latestScopedHasReplies =
    latestScopedTurnItem?.replies.some(
      ({ step }) =>
        step?.status === "completed" &&
        typeof step.result === "string" &&
        step.result.trim().length > 0 &&
        step.result.trim() !== DISCUSSION_PASS,
    ) ?? false;
  const latestSummaryTarget = latestScopedTurnItem
    ? resolveTurnSummaryTarget({
        turnItem: latestScopedTurnItem,
        members,
        removedMembers: removedMemberSet,
        summaryModel,
      })
    : ({ canSummarize: false, memberIndex: undefined } as const);
  const canSummarizeLatest =
    run !== null &&
    !ended &&
    run.status !== "paused" &&
    canUpdate &&
    latestScopedTurnItem !== null &&
    !latestScopedRunning &&
    latestScopedHasReplies &&
    latestSummaryTarget.canSummarize &&
    !summarizingTurns.has(latestScopedTurnItem.turn);

  const handleSummarize = async (targetTurn: number, memberIndex?: number) => {
    if (
      !run ||
      ended ||
      run.status === "paused" ||
      !canUpdate ||
      (summaryModel === null && memberIndex === undefined) ||
      summarizingTurns.has(targetTurn)
    ) {
      return;
    }
    setSummarizingTurns((previous) => new Set(previous).add(targetTurn));
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: targetTurn,
        action: {
          _tag: "summarize",
          ...(memberIndex !== undefined ? { member: memberIndex } : {}),
        },
      },
    });
    setSummarizingTurns((previous) => {
      const next = new Set(previous);
      next.delete(targetTurn);
      return next;
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    detail.refresh();
  };

  const handleSend = async (options?: { readonly interrupt?: boolean }) => {
    const trimmed = currentPrompt.trim();
    if (
      !run ||
      !trimmed ||
      busy ||
      composerDisabledReason !== null ||
      !(ready || canStop) ||
      selections.length === 0
    ) {
      return;
    }
    const mode = discussionSendActionMode({
      canStop,
      hasQueued: queuedDiscussion !== null,
      interruptRequested: options?.interrupt === true,
    });
    if (mode === "blocked-by-queue") {
      setError(gt`A message is already queued. Send or cancel it first.`);
      return;
    }
    const interrupt = mode === "interrupt";
    if (runtimeModeState.denialReason !== null) {
      setError(runtimeModeState.denialReason);
      return;
    }
    const { message } = buildDiscussionMessagePayload({
      question: trimmed,
      audience,
      recipients,
      responseMode: effectiveResponseMode,
      followUps,
      autoSummarize,
      includeHistory: includeHistory && priorRoundCount > 0,
      runtimeMode: effectiveRuntimeMode,
      selections,
    });
    const payloadKey = JSON.stringify([turn, interrupt, message]);
    const id = attemptRef.current?.payload === payloadKey ? attemptRef.current.id : uuidv4();
    attemptRef.current = { payload: payloadKey, id };

    setBusy(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "send",
          id,
          message,
          ...(interrupt ? { interrupt: true } : {}),
        },
      },
    });
    setBusy(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    attemptRef.current = null;
    setPromptForScope(scope, "");
    listRef.current?.scrollToEnd({ animated: true });
    detail.refresh();
  };

  const verifyFreshDestructiveSnapshot = async (
    expectedSnapshot: DiscussionDestructiveSnapshot,
    checkEligible: (fresh: WorkflowRunDetail) => boolean,
  ): Promise<WorkflowRunDetail | null> => {
    if (!run) return null;
    const fresh = await fetchFreshDiscussionDetail(environmentId, run.runId);
    if (!fresh.ok) {
      if (!fresh.interrupted) {
        setError(gt`Could not verify current discussion state. Please try again.`);
      }
      return null;
    }
    if (
      !isDestructiveSnapshotUnchanged(expectedSnapshot, fresh.detail) ||
      !checkEligible(fresh.detail)
    ) {
      setError(
        gt`Discussion state changed on another device and has been refreshed. Review it before trying again.`,
      );
      detail.refresh();
      return null;
    }
    return fresh.detail;
  };

  const executeStop = async (expectedSnapshot: DiscussionDestructiveSnapshot) => {
    if (!canStop || !run) return;
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(expectedSnapshot, (fresh) => {
      if (fresh.run.endedAt !== null || fresh.run.status === "paused") return false;
      const freshTimeline = fresh.discussion
        ? discussionTimeline(fresh.discussion, fresh.steps)
        : [];
      const freshTurn = freshTimeline.length;
      const freshReady =
        fresh.run.status === "waiting" && fresh.run.detail === discussionMessageStep(freshTurn);
      return !freshReady && freshTurn > 0;
    });
    if (!verifiedDetail) {
      setBusy(false);
      return;
    }
    const result = await updateDiscussion({
      environmentId,
      input: { runId: run.runId, turn: turn - 1, action: { _tag: "stop" } },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
    }
    detail.refresh();
  };

  const handleStop = () => {
    if (!canStop || !run || !data) return;
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    if (queuedDiscussion !== null) {
      void Dialog.confirm({
        title: gt`Stop round and discard queued message?`,
        message: gt`Stopping the active round will also remove your queued message.`,
        confirmText: gt({ context: "verb, stops the discussion round" })`Stop`,
        destructive: true,
        onConfirm: () => void executeStop(expectedSnapshot),
      });
      return;
    }
    void executeStop(expectedSnapshot);
  };

  const handleSendQueuedNow = async () => {
    if (!run || !data || !queuedDiscussion || !canMutateQueue) return;
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(
      expectedSnapshot,
      (fresh) =>
        fresh.queuedDiscussion !== undefined &&
        fresh.run.endedAt === null &&
        fresh.run.status !== "paused",
    );
    const verifiedQueue = verifiedDetail?.queuedDiscussion;
    if (!verifiedDetail || !verifiedQueue) {
      setBusy(false);
      return;
    }
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: verifiedQueue.turn,
        action: {
          _tag: "send",
          id: uuidv4(),
          message: verifiedQueue.message,
          interrupt: true,
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    attemptRef.current = null;
    detail.refresh();
  };

  const executeCancelQueued = async (expectedSnapshot: DiscussionDestructiveSnapshot) => {
    if (!run || !queuedDiscussion || !canMutateQueue) return;
    setBusy(true);
    setError(null);
    const verifiedDetail = await verifyFreshDestructiveSnapshot(
      expectedSnapshot,
      (fresh) =>
        fresh.queuedDiscussion !== undefined &&
        fresh.run.endedAt === null &&
        fresh.run.status !== "paused",
    );
    const verifiedQueue = verifiedDetail?.queuedDiscussion;
    if (!verifiedDetail || !verifiedQueue) {
      setBusy(false);
      return;
    }
    const queuedMessage = verifiedQueue.message;
    const queuedTurn = verifiedQueue.turn;
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn: queuedTurn,
        action: { _tag: "dequeue" },
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, m));
      }
      return;
    }
    setDraftsByScope((previous) => {
      const queuedScope = discussionScope(queuedMessage, members.length);
      const restored = discussionQueuedCancelDraftRestore({
        queued: queuedMessage,
        memberCount: members.length,
        targetPrompt: previous[queuedScope] ?? "",
      });
      if (restored.prompt === null) return previous;
      return { ...previous, [restored.scope]: restored.prompt };
    });
    detail.refresh();
  };

  const handleCancelQueued = () => {
    if (!run || !data || !queuedDiscussion || !canMutateQueue) return;
    const expectedSnapshot = discussionDestructiveStateSnapshot(data);
    const queuedMessage = queuedDiscussion.message;
    const queuedScope = discussionScope(queuedMessage, members.length);
    const existingDraft = draftsByScope[queuedScope] ?? "";
    const restored = discussionQueuedCancelDraftRestore({
      queued: queuedMessage,
      memberCount: members.length,
      targetPrompt: existingDraft,
    });
    const losesRichPayload =
      hasUnrestorableQueuedPayload(queuedMessage) ||
      restored.shares.length > 0 ||
      restored.shareOnly;
    const existingDraftBlocksRestore =
      restored.prompt === null &&
      !queuedMessage.shareOnly &&
      queuedMessage.question.trim().length > 0 &&
      existingDraft.trim().length > 0;
    if (losesRichPayload) {
      void Dialog.confirm({
        title: gt`Cancel queued message?`,
        message: gt`This queued message includes shared items, quotes, or attachments that mobile cannot restore into the composer.`,
        confirmText: gt`Discard queued message`,
        destructive: true,
        onConfirm: () => void executeCancelQueued(expectedSnapshot),
      });
      return;
    }
    if (existingDraftBlocksRestore) {
      void Dialog.confirm({
        title: gt`Cancel queued message?`,
        message: gt`You already have a draft in that channel, so the queued message text will not overwrite your draft and will be discarded.`,
        confirmText: gt`Discard queued message`,
        destructive: true,
        onConfirm: () => void executeCancelQueued(expectedSnapshot),
      });
      return;
    }
    void executeCancelQueued(expectedSnapshot);
  };

  const handleResumeRun = async () => {
    if (!run || busy || !canUpdate) return;
    setBusy(true);
    setError(null);
    const result = await resumeWorkflow({
      environmentId,
      input: { runId: run.runId },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    detail.refresh();
  };

  const handleAddMemberSelection = async (selection: ModelSelection) => {
    if (!run || !canManageMembers) return;
    const name = nextDiscussionMemberName(members, selection.instanceId, names);
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "addMember",
          participant: {
            name,
            instanceId: selection.instanceId,
            model: selection.model,
            ...(selection.options?.length ? { options: selection.options } : {}),
          },
        },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    detail.refresh();
  };

  const handleRemoveMember = async (memberIndex: number) => {
    if (!run || !canManageMembers || activeMembers.length < 2) return;
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: { _tag: "removeMember", member: memberIndex },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    detail.refresh();
  };

  const handleRestoreMembers = async (indices: ReadonlyArray<number>) => {
    if (!run || !canManageMembers || indices.length === 0) return;
    setMutatingMembers(true);
    setError(null);
    for (const index of indices) {
      const result = await updateDiscussion({
        environmentId,
        input: {
          runId: run.runId,
          turn,
          action: { _tag: "restoreMember", member: index },
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          setError(formatEnvironmentQueryError(result.cause, m));
        }
        break;
      }
    }
    setMutatingMembers(false);
    detail.refresh();
  };

  const handleSetSummaryModel = async (nextModel: ModelSelection | null) => {
    if (!run || !canEditSummaryModel) return;
    setMutatingMembers(true);
    setError(null);
    const result = await updateDiscussion({
      environmentId,
      input: {
        runId: run.runId,
        turn,
        action: {
          _tag: "setSummaryModel",
          summaryModel: nextModel
            ? {
                instanceId: nextModel.instanceId,
                model: nextModel.model,
                ...(nextModel.options?.length ? { options: nextModel.options } : {}),
              }
            : null,
        },
      },
    });
    setMutatingMembers(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    detail.refresh();
  };

  const openPickerAfterClosingSheet = (open: () => void) => {
    setSheetOpen(false);
    scheduleDiscussionModelPicker(ownerKey, open);
  };

  const openEditMemberModelPicker = (memberIndex: number) => {
    const member = members[memberIndex];
    const currentSelection = selections[memberIndex];
    if (!member || !currentSelection) return;
    openPickerAfterClosingSheet(() => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        lockedProviderInstanceId: member.instanceId,
        strictInstanceLock: true,
        selectedModel: currentSelection,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          if (selection.instanceId !== member.instanceId) return;
          setMemberSelectionOverrides((previous) => {
            const next = new Map(previous);
            next.set(memberIndex, {
              instanceId: member.instanceId,
              model: selection.model,
              ...(selection.options?.length ? { options: selection.options } : {}),
            });
            return next;
          });
        },
        onUpdateOptionSelections: (options: ReadonlyArray<ProviderOptionSelection>) => {
          setMemberSelectionOverrides((previous) => {
            const next = new Map(previous);
            const existing = previous.get(memberIndex) ?? currentSelection;
            next.set(memberIndex, {
              instanceId: member.instanceId,
              model: existing.model,
              ...(options.length > 0 ? { options } : {}),
            });
            return next;
          });
        },
        onUpdateRuntimeMode: setRuntimeMode,
      });
    });
  };

  const openAddMemberPicker = () => {
    openPickerAfterClosingSheet(() => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: null,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          void handleAddMemberSelection(selection);
        },
        onUpdateOptionSelections: () => {},
      });
    });
  };

  const openSummaryModelPicker = () => {
    openPickerAfterClosingSheet(() => {
      openDiscussionModelPicker(navigation, {
        ownerKey,
        environmentId,
        projectId: project?.id ?? null,
        cwd: project?.workspaceRoot ?? null,
        selectedModel: summaryModel,
        runtimeMode: effectiveRuntimeMode,
        onSelectModel: (selection) => {
          void handleSetSummaryModel(selection);
        },
        onUpdateOptionSelections: (options) => {
          if (!summaryModel) return;
          void handleSetSummaryModel({ ...summaryModel, options });
        },
      });
    });
  };

  const title = run ? discussionDisplayTitle(run.title) || gt`Discussion` : gt`Discussion`;
  const scopeLabel = formatAudienceLabel(audience, members, gt`Main room`);

  const appBarActions: AppBarAction[] = [];
  if (input && input.mode === "chat") {
    appBarActions.push({
      accessibilityLabel: gt`Channels and members`,
      icon: "person.2",
      onPress: () => {
        void Haptics.selectionAsync();
        cancelPendingDiscussionModelPicker(ownerKey);
        setSheetOpen(true);
      },
    });
    appBarActions.push({
      accessibilityLabel: gt`Summarize latest round`,
      icon: "doc.text",
      disabled: !canSummarizeLatest,
      loading: latestScopedTurnItem !== null && summarizingTurns.has(latestScopedTurnItem.turn),
      onPress: () => {
        if (!latestScopedTurnItem || !latestSummaryTarget.canSummarize) return;
        void handleSummarize(latestScopedTurnItem.turn, latestSummaryTarget.memberIndex);
      },
    });
  }

  const roomMenuItems: AppBarMenuItem[] = [];
  if (run && canUpdate) {
    roomMenuItems.push({
      id: "rename",
      title: gt`Rename…`,
      icon: "pencil",
      onPress: () => lifecycleActions.renameDiscussion(environmentId, run),
    });
    if (!ended) {
      roomMenuItems.push({
        id: pinned ? "unpin" : "pin",
        title: pinned
          ? gt({ context: "verb, unpin the discussion" })`Unpin`
          : gt({ context: "verb, pin the discussion" })`Pin`,
        icon: pinned ? "pin.slash" : "pin",
        onPress: () => {
          void lifecycleActions.togglePin(environmentId, run).then((ok) => {
            if (ok) detail.refresh();
          });
        },
      });
    }
    if (ended) {
      if (allowReopen) {
        roomMenuItems.push({
          id: "reopen",
          title: gt({ context: "verb, reopens an ended discussion" })`Reopen`,
          icon: "arrow.uturn.backward",
          onPress: () => {
            void lifecycleActions.reopenDiscussion(environmentId, run, input).then((ok) => {
              if (ok) detail.refresh();
            });
          },
        });
      }
    } else if (archived) {
      roomMenuItems.push({
        id: "unarchive",
        title: gt({ context: "verb, unarchives a discussion" })`Unarchive`,
        icon: "arrow.uturn.backward",
        onPress: () => {
          void lifecycleActions.unarchiveDiscussion(environmentId, run).then((ok) => {
            if (ok) detail.refresh();
          });
        },
      });
    } else {
      roomMenuItems.push({
        id: "archive",
        title: gt({ context: "verb, archives a sidebar discussion" })`Archive`,
        icon: "archivebox",
        onPress: () => {
          if (!data) return;
          const expectedSnapshot = discussionDestructiveStateSnapshot(data);
          const doArchive = () => {
            void lifecycleActions
              .archiveDiscussion(environmentId, run, {
                expectedSnapshot,
                skipConfirm: true,
              })
              .then((ok) => {
                if (ok) detail.refresh();
              });
          };
          if (queuedDiscussion !== null || isDiscussionRunActiveForArchive(run)) {
            void Dialog.confirm({
              title:
                queuedDiscussion !== null
                  ? gt`Archive and discard queued message?`
                  : gt`Archive active discussion?`,
              message:
                queuedDiscussion !== null
                  ? gt`Archiving this discussion will stop any in-flight replies and remove your queued message.`
                  : gt`Archiving this discussion will stop any in-flight replies and discard any queued message.`,
              confirmText: gt({ context: "verb, archives a sidebar discussion" })`Archive`,
              destructive: true,
              onConfirm: doArchive,
            });
            return;
          }
          doArchive();
        },
      });
    }
    roomMenuItems.push({
      id: "delete",
      title: gt({ context: "verb, delete the discussion" })`Delete…`,
      icon: "trash",
      destructive: true,
      onPress: () => lifecycleActions.deleteDiscussion(environmentId, run),
    });
  }
  const appBarMenus: AppBarMenu[] =
    roomMenuItems.length > 0
      ? [{ title: gt`Discussion options`, icon: "ellipsis", items: roomMenuItems }]
      : [];

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={title}
        subtitle={input?.mode === "chat" ? scopeLabel : undefined}
        onBackToList={goBack}
        actions={appBarActions}
        menus={appBarMenus}
      />

      <ScreenContent surface="screen">
        {!data ? (
          <View className="flex-1 justify-center px-4">
            <EmptyState
              variant="plain"
              title={
                detail.error || live.error ? gt`Could not load discussion` : gt`Loading discussion…`
              }
              detail={detail.error ?? live.error ?? gt`One moment.`}
              actionLabel={detail.error || live.error ? gt`Retry` : undefined}
              onAction={
                detail.error || live.error
                  ? () => {
                      detail.refresh();
                      live.refresh();
                    }
                  : undefined
              }
            />
          </View>
        ) : redirectToWorkflowRun ? (
          <View className="flex-1 justify-center px-4">
            <EmptyState
              variant="plain"
              title={gt`Opening workflow run…`}
              detail={gt`This run uses the standard workflow view.`}
            />
          </View>
        ) : (
          <View className="flex-1">
            {/* Scope switcher pills */}
            <View className="border-b border-border-subtle bg-screen px-3 py-2">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="flex-row items-center gap-1.5"
              >
                <Chip
                  size="small"
                  selected={audience === null}
                  icon={
                    runningScopes.has("public") ? "circle.fill" : "bubble.left.and.bubble.right"
                  }
                  label={gt`Main room`}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setAudience(null);
                  }}
                />
                {branches.map((branch) => {
                  const branchKey = audienceScopeKey(branch.audience);
                  const branchLabel = formatAudienceLabel(branch.audience, members, gt`Main room`);
                  const branchRunning = runningScopes.has(branchKey);
                  return (
                    <Chip
                      key={branchKey}
                      size="small"
                      selected={sameAudience(audience, branch.audience)}
                      icon={
                        branchRunning
                          ? "circle.fill"
                          : branch.audience.length === 1
                            ? "person.fill"
                            : "person.2"
                      }
                      label={branchLabel}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setAudience(branch.audience);
                      }}
                    />
                  );
                })}
                {audience !== null &&
                !branches.some((branch) => sameAudience(branch.audience, audience)) ? (
                  <Chip
                    size="small"
                    selected
                    icon={audience.length === 1 ? "person.fill" : "person.2"}
                    label={scopeLabel}
                  />
                ) : null}
                <Chip
                  size="small"
                  icon="plus"
                  label={gt`Channels`}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    cancelPendingDiscussionModelPicker(ownerKey);
                    setSheetOpen(true);
                  }}
                />
              </ScrollView>
            </View>

            {/* Status banners */}
            {live.error || detail.error ? (
              <View className="px-4 pt-2">
                <ErrorBanner
                  message={
                    live.error ??
                    detail.error ??
                    gt`Live updates interrupted. Showing last synced state.`
                  }
                />
              </View>
            ) : null}

            {error ? (
              <View className="px-4 pt-2">
                <ErrorBanner message={error} />
              </View>
            ) : null}

            {archived ? (
              <View className="mx-4 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5">
                <Text className="min-w-0 flex-1 text-xs text-foreground-secondary">
                  <T>This discussion is archived. Sending a message unarchives it automatically.</T>
                </Text>
                {canUpdate ? (
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Unarchive`}
                    onPress={() => {
                      if (!run) return;
                      void lifecycleActions.unarchiveDiscussion(environmentId, run).then((ok) => {
                        if (ok) detail.refresh();
                      });
                    }}
                  />
                ) : null}
              </View>
            ) : null}

            {ended ? (
              <View className="mx-4 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5">
                <Text className="min-w-0 flex-1 text-xs text-foreground-secondary">
                  {allowReopen ? (
                    <T>This discussion has ended.</T>
                  ) : (
                    <T>This legacy discussion has ended and cannot be reopened.</T>
                  )}
                </Text>
                {canUpdate && allowReopen ? (
                  <Button
                    tone="primary"
                    size="compact"
                    label={gt`Reopen`}
                    onPress={() => {
                      if (!run) return;
                      void lifecycleActions
                        .reopenDiscussion(environmentId, run, input)
                        .then((ok) => {
                          if (ok) detail.refresh();
                        });
                    }}
                  />
                ) : null}
              </View>
            ) : null}

            {run && run.status === "paused" && !ended ? (
              <View className="mx-4 mt-2 gap-2 rounded-2xl border border-danger-border bg-danger p-3.5">
                <Text className="font-t3-semibold text-sm text-danger-foreground">
                  {run.detail?.trim() || gt`This discussion paused after a step failed.`}
                </Text>
                {canUpdate && !run.retired ? (
                  <Button
                    tone="primary"
                    size="compact"
                    label={gt`Resume`}
                    disabled={busy}
                    onPress={() => void handleResumeRun()}
                  />
                ) : null}
              </View>
            ) : null}

            {removedInAudience.length > 0 ? (
              <View className="mx-4 mt-2 flex-row items-center justify-between gap-3 rounded-2xl border border-warning-border bg-warning px-3.5 py-2.5">
                <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
                  <T>This channel includes a removed member and is read-only until restored.</T>
                </Text>
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Restore`}
                  disabled={!canManageMembers || mutatingMembers}
                  onPress={() => void handleRestoreMembers(removedInAudience)}
                />
              </View>
            ) : null}

            {/* Scrollable transcript */}
            <LegendList
              ref={listRef}
              renderScrollComponent={NativeScrollView}
              data={scopedTimeline}
              keyExtractor={(item) => `turn:${item.turn}`}
              extraData={{
                stepsLength: data.steps.length,
                latestAllTurn,
                summarizingSize: summarizingTurns.size,
                summaryModel,
                canUpdate,
                runStatus: run?.status,
              }}
              estimatedItemSize={260}
              className="flex-1"
              contentInsetAdjustmentBehavior="automatic"
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: 16, paddingTop: 4 }}
              ListEmptyComponent={
                <View className="px-4 pt-12">
                  <EmptyState
                    variant="plain"
                    title={gt`No messages in ${{ channel: scopeLabel }}`}
                    detail={
                      audience === null
                        ? gt`Send a message below to kick off the next round.`
                        : gt`Start a private side conversation with ${{ channel: scopeLabel }}. They keep context from the main room.`
                    }
                  />
                </View>
              }
              renderItem={({ item: turnItem }) => (
                <DiscussionTurnCard
                  environmentId={environmentId}
                  runId={runId}
                  runStatus={run?.status ?? "waiting"}
                  runEnded={ended}
                  latestAllTurn={latestAllTurn}
                  latestReplyKeyByThreadMap={latestReplyKeyMap}
                  turnItem={turnItem}
                  steps={data.steps}
                  members={members}
                  removedMembers={removedMemberSet}
                  serverConfig={serverConfig}
                  summaryModel={summaryModel}
                  canSummarize={Boolean(run && !ended && run.status !== "paused" && canUpdate)}
                  summarizing={summarizingTurns.has(turnItem.turn)}
                  onSummarize={(targetTurn, memberIndex) =>
                    void handleSummarize(targetTurn, memberIndex)
                  }
                />
              )}
            />

            {/* Composer pinned above keyboard */}
            <KeyboardStickyView
              offset={{ closed: 0, opened: Math.max(0, composerBottomInset - 8) }}
            >
              <DiscussionComposer
                prompt={currentPrompt}
                onChangePrompt={(text) => setPromptForScope(scope, text)}
                placeholder={
                  audience === null
                    ? gt`Message the room…`
                    : gt`Message ${{ channel: scopeLabel }}…`
                }
                responseMode={effectiveResponseMode}
                onChangeResponseMode={setResponseMode}
                canUseMultiMemberModes={canUseMultiMemberModes}
                followUps={followUps}
                onChangeFollowUps={setFollowUps}
                autoSummarize={autoSummarize}
                onChangeAutoSummarize={setAutoSummarize}
                includeHistory={includeHistory}
                onChangeIncludeHistory={setIncludeHistory}
                priorRoundCount={priorRoundCount}
                runtimeMode={effectiveRuntimeMode}
                runtimeModeChoices={runtimeModeState.choices}
                onChangeRuntimeMode={setRuntimeMode}
                mentionMembers={activeEligible.flatMap((index) => {
                  const member = members[index];
                  return member ? [{ index, name: member.name }] : [];
                })}
                allMembers={members}
                queuedMessage={queuedDiscussion?.message ?? null}
                canMutateQueue={canMutateQueue}
                queueDisabledReason={queueDisabledReason}
                onSendQueuedNow={() => void handleSendQueuedNow()}
                onCancelQueued={handleCancelQueued}
                canStop={canStop}
                onStop={handleStop}
                busy={busy}
                disabledReason={composerDisabledReason}
                onSend={(opts) => void handleSend(opts)}
                bottomInset={composerBottomInset}
              />
            </KeyboardStickyView>

            {/* Channels & Members native Sheet */}
            {sheetOpen ? (
              <DiscussionRoomSheet
                environmentId={environmentId}
                timeline={timeline}
                members={members}
                activeMembers={activeMembers}
                removedMembers={removedMembers}
                selections={selections}
                serverConfig={serverConfig}
                audience={audience}
                runActive={!ended}
                summaryModel={summaryModel}
                canEditModels={!ended && canUpdate}
                canManageMembers={canManageMembers}
                memberManageDisabledReason={memberManageDisabledReason}
                canEditSummaryModel={canEditSummaryModel}
                mutating={mutatingMembers}
                onSelectAudience={setAudience}
                onEditMemberModel={openEditMemberModelPicker}
                onAddMember={openAddMemberPicker}
                onRemoveMember={(memberIndex) => {
                  const memberName = members[memberIndex]?.name ?? "";
                  void Dialog.confirm({
                    title: gt`Remove member?`,
                    message: gt`Remove ${{ name: memberName }} from future rounds? You can restore them later.`,
                    confirmText: gt`Remove`,
                    destructive: true,
                    onConfirm: () => void handleRemoveMember(memberIndex),
                  });
                }}
                onRestoreMember={(memberIndex) => void handleRestoreMembers([memberIndex])}
                onEditSummaryModel={openSummaryModelPicker}
                onClearSummaryModel={() => void handleSetSummaryModel(null)}
                onClose={() => setSheetOpen(false)}
              />
            ) : null}
          </View>
        )}
      </ScreenContent>
    </View>
  );
}

export function DiscussionRoomRouteScreen({ route }: StaticScreenProps<DiscussionRouteParams>) {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const validated = validateDiscussionRouteParams(route.params);

  if (!validated.ok) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt`Discussion`} onBackToList={goBack} />
        <EmptyState
          variant="plain"
          title={
            validated.reason === "missing-environment"
              ? gt`Discussion unavailable`
              : gt`Invalid discussion link`
          }
          detail={
            validated.reason === "missing-environment"
              ? gt`Missing environment information for this discussion link.`
              : gt`This discussion link contains invalid or duplicate parameters.`
          }
        />
      </View>
    );
  }

  if (validated.runId && validated.mode !== "new") {
    return (
      <DiscussionRoomView
        key={`${validated.environmentId}:${validated.runId}`}
        environmentId={validated.environmentId}
        runId={validated.runId}
      />
    );
  }

  return (
    <DiscussionNewView
      key={`${validated.environmentId}:new:${validated.projectId ?? ""}:${validated.sourceThreadId ?? ""}`}
      environmentId={validated.environmentId}
      projectId={validated.projectId}
      initialBaseRef={validated.baseRef}
      sourceThreadId={validated.sourceThreadId}
    />
  );
}
