import {
  canUseDiscussionSwarmToggle,
  type DiscussionImplementationMode,
  type DiscussionLinkableImplementation,
  type DiscussionMemberMemoryEligibility,
} from "@t3tools/client-runtime/discussion";
import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS,
  type DiscussionImplementationStartPointResult,
  type DiscussionStageReviewFollowUps,
  type DiscussionStageReviewMaxAutoRevisions,
  type DiscussionInput,
} from "@t3tools/contracts/workflow";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import {
  applyDiscussionImplementMemberSelection,
  buildDiscussionImplementDefaultBrief,
  formatDiscussionImplementationLabel,
  modelDisplayLabel,
  providerForInstance,
  resolveDiscussionMemberMemoryToggleState,
  resolveDiscussionWorktreeStartSubmitGate,
  type DiscussionStartBranchOption,
} from "./discussionHelpers";
import {
  DiscussionHandoffOptions,
  DiscussionStartBranchPicker,
  DiscussionStartPointBanner,
} from "./DiscussionStartPointBanner";

export interface DiscussionImplementDraft {
  readonly draftId: string;
  readonly turn: number;
  readonly summaryMarkdown: string | null;
  readonly mode: DiscussionImplementationMode;
  readonly targetThreadId: ThreadId | null;
  readonly selectedMemberIndex: number | null;
  readonly customModelSelection: ModelSelection | null;
  readonly workspaceMode: "worktree" | "local";
  readonly startBranch: string | null;
  readonly includeHandoffReferences: boolean | null;
  readonly inheritMemberMemory: boolean;
  readonly useSwarm: boolean;
  readonly stageReviewEnabled: boolean;
  readonly stageName: string;
  readonly stageFocus: string;
  readonly stageFollowUps: DiscussionStageReviewFollowUps;
  readonly stageAutoSummarize?: boolean | undefined;
  readonly stageMaxAutoRevisions: DiscussionStageReviewMaxAutoRevisions;
  readonly resolveStageReviewId: string | null;
  readonly brief: string;
  readonly briefEditedByUser: boolean;
  readonly briefIncludesSummarySeed: boolean;
}

const STAGE_REVIEW_FOLLOW_UP_PRESETS = DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS;
const STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS = DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS;

export interface DiscussionImplementSheetProps {
  readonly draft: DiscussionImplementDraft;
  readonly members: DiscussionInput["participants"];
  readonly activeMembers: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly serverConfig: ServerConfig | null;
  readonly supportsMemberMemoryFork: boolean;
  readonly supportsStageReview?: boolean;
  readonly supportsStageAutoRevise?: boolean;
  readonly hasBlockingStageReview?: boolean;
  readonly memberMemoryEligibility: ReadonlyMap<number, DiscussionMemberMemoryEligibility>;
  readonly memberMemoryLoading?: boolean | undefined;
  readonly memberMemoryError?: string | null | undefined;
  readonly onRetryMemberMemory?: (() => void) | undefined;
  readonly continueCandidates: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly startBranchOptions?: ReadonlyArray<DiscussionStartBranchOption> | undefined;
  readonly defaultStartBranchLabel?: string | null | undefined;
  readonly isDetachedStartHead?: boolean | undefined;
  readonly startBranchLoading?: boolean | undefined;
  readonly startBranchSearchQuery?: string | undefined;
  readonly onChangeStartBranchSearchQuery?: ((query: string) => void) | undefined;
  readonly startBranchTotalCount?: number | undefined;
  readonly hasMoreStartBranches?: boolean | undefined;
  readonly loadingMoreStartBranches?: boolean | undefined;
  readonly searchingStartBranches?: boolean | undefined;
  readonly onLoadMoreStartBranches?: (() => void) | undefined;
  readonly startPointPreview?: DiscussionImplementationStartPointResult | null | undefined;
  readonly startPointPreviewLoading?: boolean | undefined;
  readonly startPointPreviewError?: string | null | undefined;
  readonly handoffBranchWarning: "unavailable" | "changed" | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly pendingLinkThreadId?: ThreadId | null;
  readonly isLinkRetryReady?: boolean;
  readonly onChangeDraft: (
    updater: (current: DiscussionImplementDraft) => DiscussionImplementDraft,
  ) => void;
  readonly onOpenOtherModelPicker: () => void;
  readonly onOpenPendingThread?: (threadId: ThreadId) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}

export function DiscussionImplementSheet(props: DiscussionImplementSheetProps) {
  const gt = useGT();
  const { draft, members, activeMembers, selections, serverConfig } = props;
  const continueCandidates = props.continueCandidates.filter((item) => item.canContinue);
  const disabled = props.submitting;
  const effectiveMode: DiscussionImplementationMode = draft.mode;
  const showTargetSection = continueCandidates.length > 0 || effectiveMode === "continue";

  const selectedContinueTarget =
    effectiveMode === "continue" && draft.targetThreadId !== null
      ? (continueCandidates.find((item) => item.link.threadId === draft.targetThreadId) ?? null)
      : null;
  const continueTargetStale = effectiveMode === "continue" && selectedContinueTarget === null;
  const targetUsesRootWorkspace =
    effectiveMode === "new"
      ? draft.workspaceMode === "local"
      : selectedContinueTarget?.thread?.worktreePath === null;

  const activeMemberSelection =
    draft.customModelSelection === null && draft.selectedMemberIndex !== null
      ? (selections[draft.selectedMemberIndex] ?? null)
      : null;
  const activeModelSelection = draft.customModelSelection ?? activeMemberSelection;
  const activeProvider = activeModelSelection
    ? providerForInstance(serverConfig, activeModelSelection.instanceId)
    : undefined;
  const activeDriverKind = activeProvider?.driver ?? null;

  const memoryToggle = resolveDiscussionMemberMemoryToggleState({
    selectedMemberIndex: draft.selectedMemberIndex,
    customModelSelection: draft.customModelSelection,
    inheritMemberMemory: draft.inheritMemberMemory,
    eligibility: props.memberMemoryEligibility,
    loading: props.memberMemoryLoading,
    error: props.memberMemoryError,
  });
  const selectedMemberName =
    memoryToggle.selectedMemberIndex !== null
      ? (members[memoryToggle.selectedMemberIndex]?.name ??
        gt`Member ${{ index: memoryToggle.selectedMemberIndex + 1 }}`)
      : null;
  const memoryToggleTitle =
    selectedMemberName !== null
      ? gt`Inherit ${{ member: selectedMemberName }}'s discussion memory`
      : gt`Inherit member's discussion memory`;
  const memoryToggleSubtitle =
    memoryToggle.reason === "custom-model" || memoryToggle.reason === "no-member"
      ? gt`Only available when implementing with a discussion member.`
      : memoryToggle.reason === "loading"
        ? gt`Checking discussion memory…`
        : memoryToggle.reason === "error"
          ? memoryToggle.effectiveInheritMemberMemory
            ? gt`Could not verify discussion memory. Retry or turn this off to start fresh.`
            : gt`Starts a fresh thread. Public rounds remain readable via t3_discussion_read.`
          : memoryToggle.reason === "ineligible-member" && selectedMemberName !== null
            ? gt`${{ member: selectedMemberName }} hasn't completed a public reply yet. It will start fresh.`
            : memoryToggle.effectiveInheritMemberMemory && selectedMemberName !== null
              ? gt`Carries ${{ member: selectedMemberName }}'s public discussion context into a writable thread (private chats excluded).`
              : gt`Starts a fresh thread. Public rounds remain readable via t3_discussion_read.`;

  const showSwarmToggle = canUseDiscussionSwarmToggle(activeDriverKind, effectiveMode);
  const effectiveUseSwarm = showSwarmToggle && draft.useSwarm;

  const fallbackImplLabel = gt`Implementation`;
  const primaryContinueTarget = continueTargetStale
    ? null
    : (selectedContinueTarget ?? continueCandidates.at(-1) ?? null);
  const continueTargetLabel = primaryContinueTarget
    ? primaryContinueTarget.thread?.title?.trim() ||
      formatDiscussionImplementationLabel(primaryContinueTarget, members, fallbackImplLabel)
    : gt`Thread`;

  const newDefaultInstruction = gt`Implement the agreed plan from this discussion.`;
  const continueDefaultInstruction = gt`Apply the latest feedback from this discussion.`;

  const handleSelectMode = (nextMode: DiscussionImplementationMode) => {
    if (disabled || nextMode === effectiveMode) return;
    void Haptics.selectionAsync();
    props.onChangeDraft((current) => {
      const nextDriver = nextMode === "new" ? (activeDriverKind ?? null) : null;
      const nextUseSwarm = canUseDiscussionSwarmToggle(nextDriver, nextMode)
        ? current.useSwarm
        : false;
      const includeSummaryInContinue = Boolean(current.resolveStageReviewId);
      const nextBrief = current.briefEditedByUser
        ? current.brief
        : buildDiscussionImplementDefaultBrief({
            mode: nextMode,
            summaryMarkdown: current.summaryMarkdown,
            newInstruction: newDefaultInstruction,
            continueInstruction: continueDefaultInstruction,
            includeSummaryInContinue,
          });
      const nextBriefIncludesSummarySeed =
        (nextMode === "new" || includeSummaryInContinue) &&
        !current.briefEditedByUser &&
        Boolean(current.summaryMarkdown?.trim());
      const currentTargetIsLive =
        current.targetThreadId !== null &&
        continueCandidates.some((candidate) => candidate.link.threadId === current.targetThreadId);
      return {
        ...current,
        mode: nextMode,
        targetThreadId:
          nextMode === "continue"
            ? currentTargetIsLive
              ? current.targetThreadId
              : (continueCandidates.at(-1)?.link.threadId ?? null)
            : current.targetThreadId,
        useSwarm: nextUseSwarm,
        brief: nextBrief,
        briefIncludesSummarySeed: current.briefEditedByUser
          ? current.briefIncludesSummarySeed
          : nextBriefIncludesSummarySeed,
      };
    });
  };

  const handleSelectMember = (memberIndex: number) => {
    if (disabled) return;
    void Haptics.selectionAsync();
    const memberSelection = selections[memberIndex];
    const nextDriver = memberSelection
      ? (providerForInstance(serverConfig, memberSelection.instanceId)?.driver ?? null)
      : null;
    props.onChangeDraft((current) =>
      applyDiscussionImplementMemberSelection(current, memberIndex, nextDriver),
    );
  };

  const handleSelectWorkspaceMode = (workspaceMode: "worktree" | "local") => {
    if (disabled || draft.workspaceMode === workspaceMode) return;
    void Haptics.selectionAsync();
    props.onChangeDraft((current) => ({ ...current, workspaceMode }));
  };

  const startPointGate = resolveDiscussionWorktreeStartSubmitGate({
    isWorktreeNew: effectiveMode === "new" && draft.workspaceMode === "worktree",
    selectedStartBranch: draft.startBranch,
    preview: props.startPointPreview,
    previewLoading: props.startPointPreviewLoading === true,
    previewError: props.startPointPreviewError,
  });

  const memoryBlocksSubmit =
    effectiveMode === "new" && props.supportsMemberMemoryFork && memoryToggle.blocksSubmit;

  const canSubmit =
    !disabled &&
    !startPointGate.blocked &&
    !memoryBlocksSubmit &&
    draft.brief.trim().length > 0 &&
    (effectiveMode === "continue"
      ? selectedContinueTarget !== null
      : activeModelSelection !== null);

  const submitLabel =
    props.isLinkRetryReady === true
      ? gt`Retry`
      : effectiveMode === "continue"
        ? selectedContinueTarget?.isRunning
          ? gt`Queue revisions`
          : gt`Send revisions`
        : effectiveUseSwarm
          ? gt`Implement with /swarm`
          : gt`Start implementation`;

  const selectedModelSummary = activeModelSelection
    ? [
        activeProvider?.displayName?.trim() || activeProvider?.driver,
        modelDisplayLabel(serverConfig, activeModelSelection),
      ]
        .filter(Boolean)
        .join(" · ")
    : gt`Select a model`;

  return (
    <Sheet
      title={effectiveMode === "continue" ? gt`Send revisions` : gt`Implement`}
      onClose={props.onClose}
      dismissDisabled={disabled}
    >
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          gap: 14,
        }}
      >
        {props.error ? <ErrorBanner message={props.error} /> : null}

        {/* 1. Target (shown ONLY when continueCandidates.length > 0 or user is in continue mode) */}
        {showTargetSection ? (
          <View className="gap-2">
            <SegmentedControl
              size="compact"
              role="button"
              selected={effectiveMode}
              onSelect={handleSelectMode}
              options={[
                {
                  value: "continue",
                  label: gt`Continue in ${{ thread: continueTargetLabel }}`,
                },
                { value: "new", label: gt`New thread` },
              ]}
            />

            {effectiveMode === "continue" &&
            (continueCandidates.length > 1 ||
              (continueTargetStale && continueCandidates.length > 0)) ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerClassName="flex-row items-center gap-1.5"
              >
                {continueCandidates.map((candidate) => {
                  const selected =
                    selectedContinueTarget?.link.threadId === candidate.link.threadId;
                  const pillLabel =
                    candidate.thread?.title?.trim() ||
                    formatDiscussionImplementationLabel(candidate, members, fallbackImplLabel);
                  return (
                    <Pressable
                      key={`impl-target:${candidate.link.threadId}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      disabled={disabled}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onChangeDraft((current) => ({
                          ...current,
                          targetThreadId: candidate.link.threadId,
                        }));
                      }}
                      className={cn(
                        "max-w-52 flex-row items-center gap-1.5 rounded-full border px-2.5 py-1.5 active:opacity-75",
                        selected
                          ? "border-primary bg-primary"
                          : "border-border-subtle bg-grouped-card",
                      )}
                    >
                      <View
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          selected
                            ? "bg-primary-foreground"
                            : candidate.status === "needs_approval"
                              ? "bg-warning-foreground"
                              : candidate.isRunning
                                ? "bg-primary"
                                : "bg-adaptive-emerald-600-400",
                        )}
                      />
                      <Text
                        numberOfLines={1}
                        className={cn(
                          "shrink font-t3-medium text-xs",
                          selected ? "text-primary-foreground" : "text-foreground-secondary",
                        )}
                      >
                        {pillLabel}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            {continueTargetStale ? (
              <View className="flex-row items-center gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2">
                <SymbolView
                  name="exclamationmark.triangle"
                  size={13}
                  tintColorClassName="accent-warning-foreground"
                />
                <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
                  {gt`Selected thread is no longer active. Pick another target or switch to New thread.`}
                </Text>
              </View>
            ) : null}

            {effectiveMode === "continue" && selectedContinueTarget ? (
              <View className="gap-1 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2">
                <View className="flex-row items-center gap-1.5">
                  <SymbolView
                    name={selectedContinueTarget.thread?.branch ? "arrow.branch" : "folder"}
                    size={12}
                    tintColorClassName="accent-icon-muted"
                  />
                  <Text
                    numberOfLines={1}
                    className="min-w-0 flex-1 font-t3-medium text-xs text-foreground"
                  >
                    {selectedContinueTarget.thread?.branch ?? gt`Current workspace`}
                  </Text>
                </View>
                {selectedContinueTarget.isRunning ? (
                  <View className="flex-row items-center gap-1.5">
                    <SymbolView
                      name="clock"
                      size={12}
                      tintColorClassName="accent-warning-foreground"
                    />
                    <Text className="min-w-0 flex-1 text-2xs text-warning-foreground">
                      {gt`Thread is running. Revisions will queue behind the active turn.`}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* 2. Implementer (when mode === "new") */}
        {effectiveMode === "new" ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="font-t3-semibold text-xs text-foreground-secondary">
                {gt`Implementer`}
              </Text>
              <Text numberOfLines={1} className="min-w-0 shrink text-2xs text-foreground-muted">
                {selectedModelSummary}
              </Text>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerClassName="flex-row items-center gap-1.5"
            >
              {activeMembers.map((memberIndex) => {
                const member = members[memberIndex];
                const selection = selections[memberIndex];
                if (!member || !selection) return null;
                const selected =
                  draft.customModelSelection === null && draft.selectedMemberIndex === memberIndex;
                const provider = providerForInstance(serverConfig, selection.instanceId);
                return (
                  <Pressable
                    key={`impl-member:${memberIndex}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    disabled={disabled}
                    onPress={() => handleSelectMember(memberIndex)}
                    className={cn(
                      "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-75",
                      selected
                        ? "border-primary bg-primary"
                        : "border-border-subtle bg-grouped-card",
                    )}
                  >
                    {provider ? (
                      <ProviderIcon
                        provider={provider.driver}
                        iconUrl={provider.iconUrl}
                        size={14}
                      />
                    ) : (
                      <SymbolView
                        name="robot"
                        size={14}
                        tintColorClassName={
                          selected ? "accent-primary-foreground" : "accent-icon-muted"
                        }
                      />
                    )}
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "font-t3-medium text-xs",
                        selected ? "text-primary-foreground" : "text-foreground",
                      )}
                    >
                      {(() => {
                        const account = resolveDiscussionAccountDisplay({
                          instanceId: member.instanceId,
                          providers: serverProvidersToDiscussionAccountEntries(
                            serverConfig?.providers ?? [],
                            serverConfig?.settings.providerInstances,
                          ),
                          protocolName: member.name,
                          peerInstanceIds: members.map((item) => item.instanceId),
                        });
                        return account.tag ? `${member.name} · ${account.tag}` : member.name;
                      })()}
                    </Text>
                  </Pressable>
                );
              })}

              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: draft.customModelSelection !== null }}
                disabled={disabled}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onOpenOtherModelPicker();
                }}
                className={cn(
                  "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-75",
                  draft.customModelSelection !== null
                    ? "border-primary bg-primary"
                    : "border-border bg-card",
                )}
              >
                <SymbolView
                  name="slider.horizontal.3"
                  size={13}
                  tintColorClassName={
                    draft.customModelSelection !== null
                      ? "accent-primary-foreground"
                      : "accent-icon-muted"
                  }
                />
                <Text
                  numberOfLines={1}
                  className={cn(
                    "font-t3-medium text-xs",
                    draft.customModelSelection !== null
                      ? "text-primary-foreground"
                      : "text-foreground-secondary",
                  )}
                >
                  {gt`Other model…`}
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        ) : null}

        {/* 2b. Discussion member memory inheritance (only when mode === "new" and server supports discussionMemberFork) */}
        {effectiveMode === "new" && props.supportsMemberMemoryFork ? (
          <View
            className={cn(
              "gap-2 rounded-xl border bg-grouped-card px-3 py-2.5",
              memoryToggle.reason === "error" && memoryToggle.effectiveInheritMemberMemory
                ? "border-warning-border"
                : "border-border-subtle",
              memoryToggle.disabled && "opacity-70",
            )}
          >
            <View className="flex-row items-center gap-3">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text numberOfLines={2} className="font-t3-medium text-xs text-foreground">
                  {memoryToggleTitle}
                </Text>
                <Text
                  className={cn(
                    "text-2xs leading-4",
                    memoryToggle.reason === "error" && memoryToggle.effectiveInheritMemberMemory
                      ? "text-warning-foreground"
                      : "text-foreground-muted",
                  )}
                >
                  {memoryToggleSubtitle}
                </Text>
              </View>
              <ThemedSwitch
                accessibilityLabel={memoryToggleTitle}
                accessibilityHint={memoryToggleSubtitle}
                disabled={disabled || memoryToggle.disabled}
                value={memoryToggle.effectiveInheritMemberMemory}
                onValueChange={(nextValue) => {
                  void Haptics.selectionAsync();
                  props.onChangeDraft((current) => ({
                    ...current,
                    inheritMemberMemory: nextValue,
                  }));
                }}
              />
            </View>
            {memoryToggle.reason === "error" && props.onRetryMemberMemory ? (
              <View className="flex-row items-center justify-end">
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Retry`}
                  disabled={disabled}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onRetryMemberMemory?.();
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {/* 3. Workspace + /swarm (1 compact row when mode === "new") */}
        {effectiveMode === "new" ? (
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <View className="flex-row items-center gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: draft.workspaceMode === "worktree" }}
                disabled={disabled}
                onPress={() => handleSelectWorkspaceMode("worktree")}
                className={cn(
                  "flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
                  draft.workspaceMode === "worktree"
                    ? "border-primary bg-update"
                    : "border-border-subtle bg-grouped-card",
                )}
              >
                <SymbolView
                  name="arrow.branch"
                  size={12}
                  tintColorClassName={
                    draft.workspaceMode === "worktree" ? "accent-primary" : "accent-icon-muted"
                  }
                />
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    draft.workspaceMode === "worktree"
                      ? "text-update-foreground"
                      : "text-foreground-secondary",
                  )}
                >
                  {gt`New worktree`}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: draft.workspaceMode === "local" }}
                disabled={disabled}
                onPress={() => handleSelectWorkspaceMode("local")}
                className={cn(
                  "flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
                  draft.workspaceMode === "local"
                    ? "border-primary bg-update"
                    : "border-border-subtle bg-grouped-card",
                )}
              >
                <SymbolView
                  name="folder"
                  size={12}
                  tintColorClassName={
                    draft.workspaceMode === "local" ? "accent-primary" : "accent-icon-muted"
                  }
                />
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    draft.workspaceMode === "local"
                      ? "text-update-foreground"
                      : "text-foreground-secondary",
                  )}
                >
                  {gt`Current workspace`}
                </Text>
              </Pressable>
            </View>

            {showSwarmToggle ? (
              <View className="flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-grouped-card py-0.5 pl-2.5 pr-1">
                <SymbolView
                  name="bolt.circle"
                  size={13}
                  tintColorClassName={effectiveUseSwarm ? "accent-primary" : "accent-icon-muted"}
                />
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    effectiveUseSwarm ? "text-primary-text" : "text-foreground-secondary",
                  )}
                >
                  {"/swarm"}
                </Text>
                <ThemedSwitch
                  accessibilityLabel={gt`Run with /swarm`}
                  disabled={disabled}
                  value={effectiveUseSwarm}
                  onValueChange={(nextValue) => {
                    void Haptics.selectionAsync();
                    props.onChangeDraft((current) => ({ ...current, useSwarm: nextValue }));
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {draft.mode === "new" ? (
          <DiscussionHandoffOptions
            included={draft.includeHandoffReferences}
            disabled={disabled}
            branchWarning={props.handoffBranchWarning}
            onChange={(includeHandoffReferences) =>
              props.onChangeDraft((current) => ({ ...current, includeHandoffReferences }))
            }
          />
        ) : null}
        {draft.mode === "new" && draft.workspaceMode === "worktree" ? (
          <View className="gap-2">
            <DiscussionStartBranchPicker
              branches={props.startBranchOptions ?? []}
              selectedBranch={draft.startBranch}
              defaultBranchLabel={props.defaultStartBranchLabel ?? null}
              isDetachedHead={props.isDetachedStartHead}
              loading={props.startBranchLoading}
              disabled={disabled}
              searchQuery={props.startBranchSearchQuery}
              onChangeSearchQuery={props.onChangeStartBranchSearchQuery}
              totalBranchCount={props.startBranchTotalCount}
              hasMoreBranches={props.hasMoreStartBranches}
              loadingMoreBranches={props.loadingMoreStartBranches}
              searchingBranches={props.searchingStartBranches}
              onLoadMoreBranches={props.onLoadMoreStartBranches}
              onSelectBranch={(nextBranch) =>
                props.onChangeDraft((current) => ({ ...current, startBranch: nextBranch }))
              }
            />
            <DiscussionStartPointBanner
              preview={props.startPointPreview}
              loading={props.startPointPreviewLoading}
              error={props.startPointPreviewError}
            />
          </View>
        ) : null}

        {/* 4. Auto-review on completion (opt-in) */}
        {props.supportsStageReview === true ? (
          <View className="gap-2.5 rounded-2xl border border-border-subtle bg-grouped-card px-3 py-2.5">
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-semibold text-xs text-foreground">
                  {gt`Auto-review in discussion when done`}
                </Text>
                <Text className="text-2xs text-foreground-muted">
                  {props.hasBlockingStageReview === true
                    ? gt`Another automatic stage review is already active in this discussion.`
                    : draft.stageReviewEnabled &&
                        props.supportsStageAutoRevise === true &&
                        draft.stageMaxAutoRevisions > 0
                      ? gt`Freezes the completed snapshot and brings the stage report back for review. Clear blockers auto-revise up to the limit below.`
                      : gt`Freezes the completed snapshot and brings the stage report back for review.`}
                </Text>
              </View>
              <ThemedSwitch
                accessibilityLabel={gt`Auto-review in discussion when done`}
                disabled={disabled || props.hasBlockingStageReview === true || continueTargetStale}
                value={draft.stageReviewEnabled && props.hasBlockingStageReview !== true}
                onValueChange={(nextValue) => {
                  void Haptics.selectionAsync();
                  props.onChangeDraft((current) => ({
                    ...current,
                    stageReviewEnabled: nextValue,
                  }));
                }}
              />
            </View>
            {draft.stageReviewEnabled && props.hasBlockingStageReview !== true ? (
              <View className="gap-2 border-t border-border-subtle pt-2.5">
                <TextInput
                  value={draft.stageName}
                  onChangeText={(nextText) =>
                    props.onChangeDraft((current) => ({ ...current, stageName: nextText }))
                  }
                  placeholder={gt`Stage name (e.g. Phase 1)`}
                  editable={!disabled}
                  className="rounded-xl border border-input-border bg-input px-3 py-2 text-xs text-foreground"
                />
                <TextInput
                  value={draft.stageFocus}
                  onChangeText={(nextText) =>
                    props.onChangeDraft((current) => ({ ...current, stageFocus: nextText }))
                  }
                  placeholder={gt`Review focus (optional)`}
                  editable={!disabled}
                  className="rounded-xl border border-input-border bg-input px-3 py-2 text-xs text-foreground"
                />
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-2xs text-foreground-muted">{gt`Discussion follow-ups`}</Text>
                  <View className="flex-row flex-wrap items-center justify-end gap-1">
                    {((STAGE_REVIEW_FOLLOW_UP_PRESETS as ReadonlyArray<number>).includes(
                      draft.stageFollowUps,
                    )
                      ? STAGE_REVIEW_FOLLOW_UP_PRESETS
                      : [...STAGE_REVIEW_FOLLOW_UP_PRESETS, draft.stageFollowUps]
                    ).map((preset) => {
                      const selected = draft.stageFollowUps === preset;
                      return (
                        <Pressable
                          key={preset}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={disabled}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            props.onChangeDraft((current) => ({
                              ...current,
                              stageFollowUps: preset,
                            }));
                          }}
                          className={cn(
                            "rounded-full border px-2.5 py-1 active:opacity-75",
                            selected
                              ? "border-primary bg-primary"
                              : "border-border-subtle bg-input",
                          )}
                        >
                          <Text
                            className={cn(
                              "font-t3-medium text-2xs",
                              selected ? "text-primary-foreground" : "text-foreground-secondary",
                            )}
                          >
                            {preset === 0 ? gt`Single pass` : gt`${{ count: preset }} rounds`}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {props.supportsStageAutoRevise === true ? (
                  <View className="gap-1.5">
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="text-2xs text-foreground-muted">
                        {gt`Max auto-revisions`}
                      </Text>
                      <View className="flex-row items-center gap-1">
                        {STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS.map((preset) => {
                          const selected = draft.stageMaxAutoRevisions === preset;
                          return (
                            <Pressable
                              key={preset}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                              disabled={disabled}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                props.onChangeDraft((current) => ({
                                  ...current,
                                  stageMaxAutoRevisions: preset,
                                }));
                              }}
                              className={cn(
                                "rounded-full border px-2.5 py-1 active:opacity-75",
                                selected
                                  ? "border-primary bg-primary"
                                  : "border-border-subtle bg-input",
                              )}
                            >
                              <Text
                                className={cn(
                                  "font-t3-medium text-2xs",
                                  selected
                                    ? "text-primary-foreground"
                                    : "text-foreground-secondary",
                                )}
                              >
                                {preset === 0
                                  ? gt`Off`
                                  : preset === 1
                                    ? gt`1 time`
                                    : gt`${{ count: preset }} times`}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                    {draft.stageMaxAutoRevisions > 0 ? (
                      <Text className="text-2xs leading-relaxed text-foreground-muted">
                        {gt`Automatically sends clear blockers back with additional model calls and code edits. Stops on pass, disagreement, or limit; you still confirm before accepting.`}
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                {targetUsesRootWorkspace ? (
                  <Text className="text-2xs leading-relaxed text-warning-foreground">
                    {gt`Current workspace requires a clean commit before auto-review. Uncommitted local edits will fall back to manual review.`}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* 5. Editable Brief */}
        <View className="gap-1.5">
          <Text className="font-t3-semibold text-xs text-foreground-secondary">
            {effectiveMode === "continue" ? gt`Revision instructions` : gt`Brief`}
          </Text>
          <TextInput
            value={draft.brief}
            onChangeText={(nextText) =>
              props.onChangeDraft((current) => ({
                ...current,
                brief: nextText,
                briefEditedByUser: true,
              }))
            }
            placeholder={
              effectiveMode === "continue"
                ? gt`Describe the changes or fixes to apply…`
                : gt`Describe what to implement…`
            }
            editable={!disabled}
            multiline
            textAlignVertical="top"
            className="max-h-48 min-h-28 rounded-2xl border border-input-border bg-input px-3 py-2.5 text-sm text-foreground"
          />
          <Text numberOfLines={2} className="px-0.5 text-2xs text-foreground-muted">
            {effectiveMode === "new"
              ? gt`Public discussion is linked via t3_discussion_read (private chats excluded).`
              : gt`Sends only these follow-up instructions to the linked thread.`}
          </Text>
        </View>

        <Button
          tone="primary"
          fullWidth
          icon="hammer"
          label={submitLabel}
          loading={props.submitting}
          disabled={!canSubmit}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            props.onSubmit();
          }}
        />
        {props.pendingLinkThreadId && props.onOpenPendingThread ? (
          <Button
            tone="secondary"
            fullWidth
            label={gt`Open thread`}
            disabled={disabled}
            onPress={() => {
              void Haptics.selectionAsync();
              if (props.pendingLinkThreadId) {
                props.onOpenPendingThread?.(props.pendingLinkThreadId);
              }
            }}
          />
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
