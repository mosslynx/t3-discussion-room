import {
  canUseDiscussionSwarmToggle,
  formatDiscussionAutopilotBindingFieldLabel,
  formatDiscussionAutopilotInteractionModeLabel,
  formatDiscussionAutopilotModelOptionsSummary,
  formatDiscussionAutopilotResumeUnrecoverableReason,
  resolveAutopilotDeliveryCompareBase,
  type DiscussionImplementationMode,
  type DiscussionLinkableImplementation,
} from "@t3tools/client-runtime/discussion";
import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS,
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  type DiscussionAutopilotBindingChangeField,
  type DiscussionAutopilotRecord,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionImplementationStartPointResult,
  type DiscussionInput,
  type DiscussionStageReviewFollowUps,
} from "@t3tools/contracts/workflow";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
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
import type { RuntimeModeChoice } from "../threads/thread-settings-options";
import {
  formatDiscussionImplementationLabel,
  formatShortCommitOid,
  modelDisplayLabel,
  providerForInstance,
  resolveDiscussionWorktreeStartSubmitGate,
  type DiscussionStartBranchOption,
} from "./discussionHelpers";
import {
  DiscussionHandoffOptions,
  DiscussionStartBranchPicker,
  DiscussionStartPointBanner,
} from "./DiscussionStartPointBanner";

export interface DiscussionAutopilotDraft {
  readonly idempotencyKey: string;
  readonly replaceAutopilotId?: string | null | undefined;
  readonly targetMode: DiscussionImplementationMode;
  readonly continueThreadId: ThreadId | null;
  readonly selectedMemberIndex: number | null;
  readonly customModelSelection: ModelSelection | null;
  readonly workspace: "worktree" | "root";
  readonly startBranch: string | null;
  readonly includeHandoffReferences: boolean | null;
  readonly runtimeMode: RuntimeMode;
  readonly inheritMemberMemory: boolean;
  readonly followUps: DiscussionStageReviewFollowUps;
  readonly useSwarm: boolean;
  readonly pauseAfterStagePass: boolean;
  readonly pauseRule: string;
}

export interface DiscussionAutopilotSheetProps {
  readonly draft: DiscussionAutopilotDraft;
  readonly autopilotRecord: DiscussionAutopilotRecord | null;
  readonly resumePreflight?: DiscussionAutopilotResumePreflightResult | null | undefined;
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
  readonly forceStartNew?: boolean | undefined;
  readonly supportsContinue?: boolean | undefined;
  readonly existingThreadBranch?: string | null | undefined;
  readonly continueCandidates: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly selectedContinueDetails?:
    | {
        readonly modelSelection: ModelSelection;
        readonly runtimeMode: RuntimeMode;
        readonly workspace: "worktree" | "root";
        readonly branch: string | null;
      }
    | null
    | undefined;
  readonly members: DiscussionInput["participants"];
  readonly activeMembers: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly serverConfig: ServerConfig | null;
  readonly supportsMemberMemoryFork: boolean;
  readonly runtimeModeChoices: ReadonlyArray<RuntimeModeChoice>;
  readonly effectiveRuntimeMode: RuntimeMode;
  readonly runtimeModeDenialReason: string | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onChangeDraft: (
    updater: (current: DiscussionAutopilotDraft) => DiscussionAutopilotDraft,
  ) => void;
  readonly onOpenOtherModelPicker: () => void;
  readonly onSubmitStart: () => void;
  readonly onSubmitUpdateRule: (andResume: boolean) => void;
  readonly onClose: () => void;
}

export function DiscussionAutopilotSheet(props: DiscussionAutopilotSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const {
    draft,
    autopilotRecord,
    selectedContinueDetails,
    members,
    activeMembers,
    selections,
    serverConfig,
  } = props;
  const continueCandidates = props.continueCandidates.filter((item) => item.canContinue);
  const disabled = props.submitting;
  const isEditingLiveRule =
    props.forceStartNew !== true &&
    autopilotRecord !== null &&
    (autopilotRecord.status === "running" ||
      autopilotRecord.status === "waiting_on_user" ||
      autopilotRecord.status === "paused");

  const supportsContinue = props.supportsContinue === true;
  const effectiveTargetMode: DiscussionImplementationMode = supportsContinue
    ? draft.targetMode
    : "new";
  const showTargetSection =
    supportsContinue && (continueCandidates.length > 0 || effectiveTargetMode === "continue");
  const selectedContinueCandidate =
    effectiveTargetMode === "continue" && draft.continueThreadId !== null
      ? (continueCandidates.find((item) => item.link.threadId === draft.continueThreadId) ?? null)
      : null;
  const continueTargetStale =
    effectiveTargetMode === "continue" && selectedContinueCandidate === null;
  const fallbackImplLabel = gt`Implementation`;
  const continueTargetLabel = (() => {
    const sample = selectedContinueCandidate ?? continueCandidates.at(-1) ?? null;
    if (!sample) return fallbackImplLabel;
    return (
      sample.thread?.title?.trim() ||
      formatDiscussionImplementationLabel(sample, members, fallbackImplLabel)
    );
  })();
  const continueProvider = selectedContinueDetails
    ? providerForInstance(serverConfig, selectedContinueDetails.modelSelection.instanceId)
    : undefined;
  const continueRuntimeChoice = selectedContinueDetails
    ? props.runtimeModeChoices.find((choice) => choice.mode === selectedContinueDetails.runtimeMode)
    : undefined;

  const activeMemberSelection =
    draft.customModelSelection === null && draft.selectedMemberIndex !== null
      ? (selections[draft.selectedMemberIndex] ?? null)
      : null;
  const activeModelSelection = draft.customModelSelection ?? activeMemberSelection;
  const activeProvider = activeModelSelection
    ? providerForInstance(serverConfig, activeModelSelection.instanceId)
    : undefined;
  const activeDriverKind = activeProvider?.driver ?? null;
  const showSwarmToggle = canUseDiscussionSwarmToggle(activeDriverKind, "new");
  const effectiveUseSwarm = showSwarmToggle && draft.useSwarm;
  const selectedMember =
    draft.customModelSelection === null && draft.selectedMemberIndex !== null
      ? members[draft.selectedMemberIndex]
      : undefined;
  const canInheritMemberMemory = props.supportsMemberMemoryFork && selectedMember !== undefined;
  const effectiveInheritMemberMemory = canInheritMemberMemory && draft.inheritMemberMemory;

  const selectedModelSummary = activeModelSelection
    ? [
        activeProvider?.displayName?.trim() || activeProvider?.driver,
        modelDisplayLabel(serverConfig, activeModelSelection),
      ]
        .filter(Boolean)
        .join(" · ")
    : gt`Select a model`;

  const existingImplementerLabel = (() => {
    if (!autopilotRecord) return null;
    if (autopilotRecord.implementer.member !== undefined) {
      const member = members[autopilotRecord.implementer.member];
      if (member) return member.name;
    }
    if (autopilotRecord.implementer.modelSelection) {
      return modelDisplayLabel(serverConfig, autopilotRecord.implementer.modelSelection);
    }
    return null;
  })();

  const existingRuntimeChoice = autopilotRecord
    ? props.runtimeModeChoices.find(
        (choice) => choice.mode === autopilotRecord.implementer.runtimeMode,
      )
    : undefined;
  const accountProviders = serverProvidersToDiscussionAccountEntries(
    serverConfig?.providers ?? [],
    serverConfig?.settings.providerInstances,
  );
  const matchedResumePreflight =
    autopilotRecord !== null &&
    props.resumePreflight != null &&
    (props.resumePreflight.autopilotId === undefined ||
      props.resumePreflight.autopilotId === autopilotRecord.autopilotId)
      ? props.resumePreflight
      : null;
  const resumeUnrecoverableReason =
    matchedResumePreflight?._tag === "unrecoverable"
      ? formatDiscussionAutopilotResumeUnrecoverableReason(
          matchedResumePreflight.reasonCode,
          matchedResumePreflight.reason,
          m,
        )
      : null;
  const bindingChanges: ReadonlyArray<{
    readonly field: DiscussionAutopilotBindingChangeField;
    readonly label: string;
    readonly previous: string;
    readonly current: string;
  }> =
    matchedResumePreflight?._tag === "reauthorize"
      ? matchedResumePreflight.changedFields.map((field) => {
          const label = formatDiscussionAutopilotBindingFieldLabel(field, m);
          const { previousBinding, currentBinding } = matchedResumePreflight;
          const formatRuntimeMode = (mode: RuntimeMode) => {
            const choice = props.runtimeModeChoices.find((item) => item.mode === mode);
            return choice ? m(choice.label) : mode;
          };
          switch (field) {
            case "instance":
              return {
                field,
                label,
                previous: resolveDiscussionAccountDisplay({
                  instanceId: previousBinding.modelSelection.instanceId,
                  providers: accountProviders,
                }).fullLabel,
                current: resolveDiscussionAccountDisplay({
                  instanceId: currentBinding.modelSelection.instanceId,
                  providers: accountProviders,
                }).fullLabel,
              };
            case "model":
              return {
                field,
                label,
                previous: modelDisplayLabel(serverConfig, previousBinding.modelSelection),
                current: modelDisplayLabel(serverConfig, currentBinding.modelSelection),
              };
            case "modelOptions":
              return {
                field,
                label,
                previous: formatDiscussionAutopilotModelOptionsSummary(
                  previousBinding.modelSelection.options,
                  m,
                ),
                current: formatDiscussionAutopilotModelOptionsSummary(
                  currentBinding.modelSelection.options,
                  m,
                ),
              };
            case "runtimeMode":
              return {
                field,
                label,
                previous: formatRuntimeMode(previousBinding.runtimeMode),
                current: formatRuntimeMode(currentBinding.runtimeMode),
              };
            case "interactionMode":
              return {
                field,
                label,
                previous: formatDiscussionAutopilotInteractionModeLabel(
                  previousBinding.interactionMode,
                  m,
                ),
                current: formatDiscussionAutopilotInteractionModeLabel(
                  currentBinding.interactionMode,
                  m,
                ),
              };
          }
        })
      : [];

  const startPointGate = resolveDiscussionWorktreeStartSubmitGate({
    isWorktreeNew:
      !isEditingLiveRule && effectiveTargetMode === "new" && draft.workspace === "worktree",
    selectedStartBranch: draft.startBranch,
    preview: props.startPointPreview,
    previewLoading: props.startPointPreviewLoading === true,
    previewError: props.startPointPreviewError,
  });

  const canSubmitStart =
    !disabled &&
    !startPointGate.blocked &&
    props.runtimeModeDenialReason === null &&
    (effectiveTargetMode === "continue"
      ? selectedContinueCandidate !== null &&
        selectedContinueDetails !== null &&
        selectedContinueDetails !== undefined
      : activeModelSelection !== null);
  const existingDeliveryCompare = autopilotRecord
    ? resolveAutopilotDeliveryCompareBase(autopilotRecord)
    : null;
  const existingStartLabel =
    autopilotRecord?.startBranch?.trim() ||
    formatShortCommitOid(autopilotRecord?.initialBaseRef) ||
    null;
  const existingCompareLabel =
    existingDeliveryCompare?.refName || formatShortCommitOid(existingDeliveryCompare?.oid) || null;

  return (
    <Sheet
      title={isEditingLiveRule ? gt`Edit Autopilot rule` : gt`Discussion Autopilot`}
      onClose={props.onClose}
      dismissDisabled={disabled}
    >
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 20,
          gap: 14,
        }}
      >
        {props.error ? <ErrorBanner message={props.error} /> : null}

        {isEditingLiveRule && autopilotRecord ? (
          <View className="gap-1 rounded-2xl border border-border-subtle bg-grouped-card px-3 py-2.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <SymbolView name="bolt.circle" size={14} tintColorClassName="accent-primary" />
              {existingImplementerLabel ? (
                <Text className="font-t3-semibold text-xs text-foreground">
                  {existingImplementerLabel}
                </Text>
              ) : null}
              <Text className="text-2xs text-foreground-muted">
                {props.existingThreadBranch
                  ? props.existingThreadBranch
                  : autopilotRecord.implementer.workspace === "worktree"
                    ? gt`New worktree`
                    : gt`Current workspace`}
              </Text>
              {existingRuntimeChoice ? (
                <Text className="text-2xs text-foreground-muted">
                  {`· ${m(existingRuntimeChoice.label)}`}
                </Text>
              ) : null}
            </View>
            {existingDeliveryCompare?.differsFromStart && existingCompareLabel ? (
              <Text className="text-2xs text-foreground-muted">
                {existingStartLabel
                  ? gt`Start: ${{ start: existingStartLabel }} · Delivery compare: ${{ target: existingCompareLabel }}`
                  : gt`Delivery compare: ${{ target: existingCompareLabel }}`}
              </Text>
            ) : null}
          </View>
        ) : (
          <>
            {showTargetSection ? (
              <View className="gap-2">
                <SegmentedControl
                  size="compact"
                  role="button"
                  selected={effectiveTargetMode}
                  onSelect={(nextMode: DiscussionImplementationMode) => {
                    if (disabled || nextMode === effectiveTargetMode) return;
                    void Haptics.selectionAsync();
                    props.onChangeDraft((current) => {
                      const keepCurrent =
                        current.continueThreadId !== null &&
                        continueCandidates.some(
                          (item) => item.link.threadId === current.continueThreadId,
                        );
                      return {
                        ...current,
                        targetMode: nextMode,
                        continueThreadId:
                          nextMode === "continue"
                            ? keepCurrent
                              ? current.continueThreadId
                              : (continueCandidates.at(-1)?.link.threadId ?? null)
                            : current.continueThreadId,
                      };
                    });
                  }}
                  options={[
                    {
                      value: "continue",
                      label: gt`Continue in ${{ thread: continueTargetLabel }}`,
                    },
                    { value: "new", label: gt`New thread` },
                  ]}
                />

                {effectiveTargetMode === "continue" &&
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
                        selectedContinueCandidate?.link.threadId === candidate.link.threadId;
                      const pillLabel = [
                        candidate.link.label ??
                          candidate.thread?.title?.trim() ??
                          fallbackImplLabel,
                        candidate.thread?.branch,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <Pressable
                          key={`autopilot-target:${candidate.link.threadId}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={disabled}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            props.onChangeDraft((current) => ({
                              ...current,
                              continueThreadId: candidate.link.threadId,
                            }));
                          }}
                          className={cn(
                            "max-w-60 flex-row items-center gap-1.5 rounded-full border px-2.5 py-1.5 active:opacity-75",
                            selected
                              ? "border-primary bg-primary"
                              : "border-border-subtle bg-grouped-card",
                          )}
                        >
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

                {effectiveTargetMode === "continue" &&
                selectedContinueCandidate &&
                selectedContinueDetails ? (
                  <>
                    <View className="flex-row flex-wrap items-center gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card px-3 py-2.5">
                      {continueProvider ? (
                        <ProviderIcon
                          provider={continueProvider.driver}
                          iconUrl={continueProvider.iconUrl}
                          size={14}
                        />
                      ) : (
                        <SymbolView
                          name="bolt.circle"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      )}
                      <Text className="font-t3-semibold text-xs text-foreground">
                        {modelDisplayLabel(serverConfig, selectedContinueDetails.modelSelection)}
                      </Text>
                      <Text className="text-2xs text-foreground-muted">
                        {`· ${
                          selectedContinueDetails.branch ??
                          (selectedContinueDetails.workspace === "worktree"
                            ? gt`Worktree`
                            : gt`Current workspace`)
                        }`}
                      </Text>
                      {continueRuntimeChoice ? (
                        <Text className="text-2xs text-foreground-muted">
                          {`· ${m(continueRuntimeChoice.label)}`}
                        </Text>
                      ) : null}
                    </View>
                    {selectedContinueDetails.workspace === "root" ? (
                      <Text className="text-2xs leading-relaxed text-warning-foreground">
                        {gt`Current workspace requires clean commits between stages. Prefer a new worktree for uninterrupted Autopilot runs.`}
                      </Text>
                    ) : null}
                    {selectedContinueDetails.runtimeMode === "approval-required" ? (
                      <View className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2">
                        <SymbolView
                          name="exclamationmark.triangle"
                          size={13}
                          tintColorClassName="accent-warning-foreground"
                        />
                        <Text className="min-w-0 flex-1 text-2xs leading-relaxed text-warning-foreground">
                          {gt`In supervised mode, tool approvals will pause Autopilot and wait for you.`}
                        </Text>
                      </View>
                    ) : null}
                    {props.runtimeModeDenialReason ? (
                      <Text className="text-2xs text-danger-foreground">
                        {props.runtimeModeDenialReason}
                      </Text>
                    ) : null}
                  </>
                ) : null}
              </View>
            ) : null}

            {effectiveTargetMode === "new" ? (
              <>
                {/* Implementer */}
                <View className="gap-2">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-t3-semibold text-xs text-foreground-secondary">
                      {gt`Implementer`}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="min-w-0 shrink text-2xs text-foreground-muted"
                    >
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
                        draft.customModelSelection === null &&
                        draft.selectedMemberIndex === memberIndex;
                      const provider = providerForInstance(serverConfig, selection.instanceId);
                      return (
                        <Pressable
                          key={`autopilot-member:${memberIndex}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={disabled}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            const nextDriver = provider?.driver ?? null;
                            props.onChangeDraft((current) => ({
                              ...current,
                              selectedMemberIndex: memberIndex,
                              customModelSelection: null,
                              useSwarm: canUseDiscussionSwarmToggle(nextDriver, "new")
                                ? current.useSwarm
                                : false,
                            }));
                          }}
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
                                providers: accountProviders,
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

                {/* Workspace + /swarm */}
                <View className="gap-1.5">
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <View className="flex-row items-center gap-1.5">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: draft.workspace === "worktree" }}
                        disabled={disabled}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onChangeDraft((current) => ({ ...current, workspace: "worktree" }));
                        }}
                        className={cn(
                          "flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
                          draft.workspace === "worktree"
                            ? "border-primary bg-update"
                            : "border-border-subtle bg-grouped-card",
                        )}
                      >
                        <SymbolView
                          name="arrow.branch"
                          size={12}
                          tintColorClassName={
                            draft.workspace === "worktree" ? "accent-primary" : "accent-icon-muted"
                          }
                        />
                        <Text
                          className={cn(
                            "font-t3-medium text-xs",
                            draft.workspace === "worktree"
                              ? "text-update-foreground"
                              : "text-foreground-secondary",
                          )}
                        >
                          {gt`New worktree`}
                        </Text>
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: draft.workspace === "root" }}
                        disabled={disabled}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onChangeDraft((current) => ({ ...current, workspace: "root" }));
                        }}
                        className={cn(
                          "flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
                          draft.workspace === "root"
                            ? "border-primary bg-update"
                            : "border-border-subtle bg-grouped-card",
                        )}
                      >
                        <SymbolView
                          name="folder"
                          size={12}
                          tintColorClassName={
                            draft.workspace === "root" ? "accent-primary" : "accent-icon-muted"
                          }
                        />
                        <Text
                          className={cn(
                            "font-t3-medium text-xs",
                            draft.workspace === "root"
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
                          tintColorClassName={
                            effectiveUseSwarm ? "accent-primary" : "accent-icon-muted"
                          }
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
                  <DiscussionHandoffOptions
                    included={draft.includeHandoffReferences}
                    disabled={disabled}
                    branchWarning={props.handoffBranchWarning}
                    onChange={(includeHandoffReferences) =>
                      props.onChangeDraft((current) => ({ ...current, includeHandoffReferences }))
                    }
                  />
                  {draft.workspace === "worktree" ? (
                    <View className="gap-2 pt-1">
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
                          props.onChangeDraft((current) => ({
                            ...current,
                            startBranch: nextBranch,
                          }))
                        }
                      />
                      <DiscussionStartPointBanner
                        preview={props.startPointPreview}
                        loading={props.startPointPreviewLoading}
                        error={props.startPointPreviewError}
                        showDeliveryCompareNote
                      />
                    </View>
                  ) : null}
                  {draft.workspace === "root" ? (
                    <Text className="text-2xs leading-relaxed text-warning-foreground">
                      {gt`Current workspace requires clean commits between stages. Prefer a new worktree for uninterrupted Autopilot runs.`}
                    </Text>
                  ) : null}
                </View>

                {/* Permissions / Runtime mode */}
                <View className="gap-2">
                  <Text className="font-t3-semibold text-xs text-foreground-secondary">
                    {gt`Permissions`}
                  </Text>
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    {props.runtimeModeChoices.map((choice) => {
                      const selected = props.effectiveRuntimeMode === choice.mode;
                      const choiceDisabled = disabled || choice.disabledReason !== undefined;
                      return (
                        <Pressable
                          key={`autopilot-runtime:${choice.mode}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected, disabled: choiceDisabled }}
                          disabled={choiceDisabled}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            props.onChangeDraft((current) => ({
                              ...current,
                              runtimeMode: choice.mode,
                            }));
                          }}
                          className={cn(
                            "rounded-full border px-3 py-1.5 active:opacity-75",
                            selected
                              ? "border-primary bg-primary"
                              : "border-border-subtle bg-grouped-card",
                            choiceDisabled && "opacity-45",
                          )}
                        >
                          <Text
                            className={cn(
                              "font-t3-medium text-xs",
                              selected ? "text-primary-foreground" : "text-foreground-secondary",
                            )}
                          >
                            {m(choice.label)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {props.effectiveRuntimeMode === "approval-required" ? (
                    <View className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2">
                      <SymbolView
                        name="exclamationmark.triangle"
                        size={13}
                        tintColorClassName="accent-warning-foreground"
                      />
                      <Text className="min-w-0 flex-1 text-2xs leading-relaxed text-warning-foreground">
                        {gt`In supervised mode, tool approvals will pause Autopilot and wait for you.`}
                      </Text>
                    </View>
                  ) : null}
                  {props.runtimeModeDenialReason ? (
                    <Text className="text-2xs text-danger-foreground">
                      {props.runtimeModeDenialReason}
                    </Text>
                  ) : null}
                </View>

                {/* Inherit member memory */}
                {props.supportsMemberMemoryFork ? (
                  <View
                    className={cn(
                      "flex-row items-center gap-3 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2.5",
                      !canInheritMemberMemory && "opacity-70",
                    )}
                  >
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={2} className="font-t3-medium text-xs text-foreground">
                        {selectedMember
                          ? gt`Inherit ${{ member: selectedMember.name }}'s discussion memory`
                          : gt`Inherit member's discussion memory`}
                      </Text>
                      <Text className="text-2xs leading-4 text-foreground-muted">
                        {!selectedMember
                          ? gt`Only available when implementing with a discussion member.`
                          : effectiveInheritMemberMemory
                            ? gt`Carries ${{ member: selectedMember.name }}'s public discussion context into a writable thread (private chats excluded).`
                            : gt`Starts a fresh thread. Public rounds remain readable via t3_discussion_read.`}
                      </Text>
                    </View>
                    <ThemedSwitch
                      accessibilityLabel={
                        selectedMember
                          ? gt`Inherit ${{ member: selectedMember.name }}'s discussion memory`
                          : gt`Inherit member's discussion memory`
                      }
                      disabled={disabled || !canInheritMemberMemory}
                      value={effectiveInheritMemberMemory}
                      onValueChange={(nextValue) => {
                        void Haptics.selectionAsync();
                        props.onChangeDraft((current) => ({
                          ...current,
                          inheritMemberMemory: nextValue,
                        }));
                      }}
                    />
                  </View>
                ) : null}
              </>
            ) : null}

            {/* Discussion follow-ups */}
            <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2.5">
              <Text className="text-2xs text-foreground-muted">{gt`Discussion follow-ups`}</Text>
              <View className="flex-row flex-wrap items-center justify-end gap-1">
                {((DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS as ReadonlyArray<number>).includes(
                  draft.followUps,
                )
                  ? DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS
                  : [...DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS, draft.followUps]
                ).map((preset) => {
                  const selected = draft.followUps === preset;
                  return (
                    <Pressable
                      key={preset}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      disabled={disabled}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onChangeDraft((current) => ({ ...current, followUps: preset }));
                      }}
                      className={cn(
                        "rounded-full border px-2.5 py-1 active:opacity-75",
                        selected ? "border-primary bg-primary" : "border-border-subtle bg-input",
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
          </>
        )}

        <View className="flex-row items-center gap-3 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2.5">
          <Text className="flex-1 font-t3-medium text-xs text-foreground">
            {gt`Pause before starting the next stage`}
          </Text>
          <ThemedSwitch
            accessibilityLabel={gt`Pause before starting the next stage`}
            disabled={disabled}
            value={draft.pauseAfterStagePass}
            onValueChange={(pauseAfterStagePass) => {
              void Haptics.selectionAsync();
              props.onChangeDraft((current) => ({ ...current, pauseAfterStagePass }));
            }}
          />
        </View>

        {/* Natural-language pauseRule */}
        <View className="gap-1.5">
          <Text className="font-t3-semibold text-xs text-foreground-secondary">
            {gt`Pause and ask me when…`}
          </Text>
          <TextInput
            value={draft.pauseRule}
            onChangeText={(nextText) =>
              props.onChangeDraft((current) => ({ ...current, pauseRule: nextText }))
            }
            placeholder={
              draft.pauseAfterStagePass
                ? gt`Optional`
                : gt`Optional: leave blank to run autonomously to completion`
            }
            maxLength={DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS}
            editable={!disabled}
            multiline
            textAlignVertical="top"
            className="max-h-36 min-h-20 rounded-2xl border border-input-border bg-input px-3 py-2.5 text-sm text-foreground"
          />
          {!draft.pauseAfterStagePass ? (
            <Text className="px-0.5 text-2xs text-foreground-muted">
              {gt`Leave blank to run all the way through planning, implementation, review, and final audit.`}
            </Text>
          ) : null}
        </View>

        {isEditingLiveRule && autopilotRecord?.status === "paused" && bindingChanges.length > 0 ? (
          <View className="gap-1.5 rounded-2xl border border-warning-border bg-warning px-3 py-2.5">
            <Text className="font-t3-semibold text-xs text-warning-foreground">
              {gt`Implementation thread settings changed`}
            </Text>
            {bindingChanges.map((change) => (
              <Text key={change.field} className="text-2xs text-warning-foreground">
                {`${change.label}: ${change.previous} → ${change.current}`}
              </Text>
            ))}
          </View>
        ) : null}

        {isEditingLiveRule &&
        autopilotRecord?.status === "paused" &&
        resumeUnrecoverableReason !== null ? (
          <View className="rounded-2xl border border-warning-border bg-warning px-3 py-2.5">
            <Text className="text-2xs leading-relaxed text-warning-foreground">
              {resumeUnrecoverableReason}
            </Text>
          </View>
        ) : null}

        {/* Actions */}
        <View className="gap-2 pt-1">
          {isEditingLiveRule ? (
            autopilotRecord?.status === "paused" ? (
              <>
                {resumeUnrecoverableReason === null ? (
                  <Button
                    tone="primary"
                    fullWidth
                    label={
                      disabled
                        ? gt`Saving…`
                        : bindingChanges.length > 0
                          ? gt`Save, confirm & resume`
                          : gt`Save & resume`
                    }
                    loading={disabled}
                    disabled={disabled}
                    onPress={() => props.onSubmitUpdateRule(true)}
                  />
                ) : null}
                <Button
                  tone="secondary"
                  fullWidth
                  label={gt`Update rule`}
                  disabled={disabled}
                  onPress={() => props.onSubmitUpdateRule(false)}
                />
              </>
            ) : (
              <Button
                tone="primary"
                fullWidth
                label={disabled ? gt`Saving…` : gt`Update rule`}
                loading={disabled}
                disabled={disabled}
                onPress={() => props.onSubmitUpdateRule(false)}
              />
            )
          ) : (
            <Button
              tone="primary"
              fullWidth
              label={disabled ? gt`Starting…` : gt`Start Autopilot`}
              loading={disabled}
              disabled={!canSubmitStart}
              onPress={props.onSubmitStart}
            />
          )}
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
