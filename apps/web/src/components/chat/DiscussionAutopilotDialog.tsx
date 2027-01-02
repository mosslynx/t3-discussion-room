import {
  canUseDiscussionSwarmToggle,
  formatDiscussionAutopilotResumeUnrecoverableReason,
  resolveAutopilotDeliveryCompareBase,
  resolveDiscussionAutopilotContinueTargets,
  resolveDiscussionAutopilotWithSeq,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionMemberMemoryEligibility,
  type DiscussionImplementationMode,
  type DiscussionImplementationThreadShell,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveDiscussionAccountDisplay } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS,
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionAutopilotImplementerConfig,
  type DiscussionAutopilotRecord,
  type DiscussionAutopilotResumePreflightResult,
  type DiscussionHistoryMeta,
  type DiscussionInput,
  type DiscussionStageReviewFollowUps,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { discussionHandoffReferences } from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BotIcon,
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  InfoIcon,
  PlayIcon,
  UsersIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import {
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { getAntigravitySendBlockReason } from "../ChatView.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ComposerEffortColumn, ComposerModelTraitsFooter } from "./ComposerModelEffort";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import {
  preflightDiscussionAutopilotResume,
  resumeDiscussionAutopilot,
  startDiscussionAutopilot,
  stopDiscussionAutopilot,
  updateDiscussionAutopilotRule,
} from "./discussionLoopState";
import { formatDiscussionAutopilotBindingChanges } from "./DiscussionAutopilotStatusBar";
import { DiscussionStartBranchSelector } from "./DiscussionStartBranchSelector";
import {
  DiscussionStartPointPreview,
  useDiscussionStartPoint,
} from "./DiscussionStartPointPreview";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOption,
  resolveRuntimeModeOptions,
  runtimeModeDenial,
} from "./runtimeModeConfig";
import type { TraitsSelectionInput } from "./TraitsPicker";

export interface DiscussionAutopilotDraftConfig {
  readonly implementer: DiscussionAutopilotImplementerConfig;
  readonly pauseAfterStagePass: boolean;
  readonly pauseRule?: string | undefined;
}

export interface DiscussionAutopilotDialogProps {
  readonly environmentId: EnvironmentId;
  readonly projectId?: string | null | undefined;
  readonly gitCwd: string | null;
  readonly runId: string | null;
  readonly discussionInput: DiscussionInput | null;
  readonly draftHandoff?:
    | (Pick<DiscussionInput, "handoff" | "baseRef"> & { readonly hasReferences: boolean })
    | undefined;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly discussionHistory?:
    | Pick<DiscussionHistoryMeta, "memberLatestThreads">
    | null
    | undefined;
  readonly threadsById?: ReadonlyMap<ThreadId, DiscussionImplementationThreadShell> | undefined;
  readonly members: DiscussionInput["participants"];
  readonly activeMemberIndices: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly visibleProviders: ReadonlyArray<ProviderInstanceEntry>;
  readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly pickerOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly autopilotRecord: DiscussionAutopilotRecord | null;
  readonly autopilotSeq?: number | null | undefined;
  readonly resumePreflight?: DiscussionAutopilotResumePreflightResult | null | undefined;
  readonly forceStartNew?: boolean | undefined;
  readonly draftConfig?: DiscussionAutopilotDraftConfig | null | undefined;
  readonly initialRuntimeMode: RuntimeMode;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly onUpdated?: (() => void) | undefined;
  readonly onSaveDraft?: ((config: DiscussionAutopilotDraftConfig | null) => void) | undefined;
  readonly onClose: () => void;
}

function modelDisplayName(
  selection: ModelSelection,
  providers: ReadonlyArray<ProviderInstanceEntry>,
  options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
): string {
  const provider = providers.find((item) => item.instanceId === selection.instanceId);
  return (
    options.get(selection.instanceId)?.find((option) => option.slug === selection.model)?.name ??
    provider?.models.find((option) => option.slug === selection.model)?.name ??
    provider?.snapshot.models.find((option) => option.slug === selection.model)?.name ??
    selection.model
  );
}

const EMPTY_IMPLEMENTATION_THREADS = new Map<ThreadId, DiscussionImplementationThreadShell>();

export function DiscussionAutopilotDialog(props: DiscussionAutopilotDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const environment = useEnvironment(props.environmentId);
  const managedPolicy = useManagedPolicy(props.environmentId);
  const existing = props.autopilotRecord;
  const isDraftMode = props.runId === null;
  const seed = isDraftMode ? props.draftConfig : existing;
  const seedImplementer = seed?.implementer;
  const resolvedAutopilotSeq =
    props.autopilotSeq ?? resolveDiscussionAutopilotWithSeq(props.steps)?.seq ?? null;
  const isEditingLiveRule =
    !isDraftMode &&
    props.forceStartNew !== true &&
    existing !== null &&
    (existing.status === "running" ||
      existing.status === "waiting_on_user" ||
      existing.status === "paused");
  const mustStopExistingBeforeStart =
    !isDraftMode &&
    !isEditingLiveRule &&
    existing !== null &&
    (existing.status === "running" ||
      existing.status === "waiting_on_user" ||
      existing.status === "paused");
  const [replaceAutopilotId] = useState<string | null>(() =>
    mustStopExistingBeforeStart && existing ? existing.autopilotId : null,
  );
  const stoppedReplaceAutopilotIdRef = useRef<string | null>(null);

  const supportsDiscussionAutopilotContinue =
    environment?.serverConfig?.environment.capabilities.discussionAutopilotContinue === true;
  const resolvedImplementations = resolveDiscussionLinkableImplementations({
    steps: props.steps,
    threadsById:
      isDraftMode || !supportsDiscussionAutopilotContinue
        ? EMPTY_IMPLEMENTATION_THREADS
        : (props.threadsById ?? EMPTY_IMPLEMENTATION_THREADS),
  });
  const isCleanedUpWorktreeCandidate = (
    item: (typeof resolvedImplementations.continueCandidates)[number],
  ): boolean =>
    item.thread?.worktreePath === null &&
    (item.link.workspace === "worktree" ||
      (item.link.workspace === undefined && Boolean(item.thread.branch?.trim())));
  const eligibleContinueCandidates = resolvedImplementations.continueCandidates.filter(
    (item) => item.canContinue && !isCleanedUpWorktreeCandidate(item),
  );
  const eligibleDefaultContinueTarget =
    resolvedImplementations.defaultContinueTarget !== null &&
    resolvedImplementations.defaultContinueTarget.canContinue &&
    !isCleanedUpWorktreeCandidate(resolvedImplementations.defaultContinueTarget)
      ? resolvedImplementations.defaultContinueTarget
      : null;
  const continueTargetResolution = resolveDiscussionAutopilotContinueTargets({
    supportsContinue: supportsDiscussionAutopilotContinue,
    isDraftMode,
    isEditingLiveRule,
    continueCandidates: eligibleContinueCandidates,
    defaultContinueTarget: eligibleDefaultContinueTarget,
    preferredThreadIds: [seedImplementer?.continueThreadId, existing?.activeThreadId],
  });
  const { continueCandidates, initialTargetMode, initialContinueThreadId } =
    continueTargetResolution;
  const defaultContinueTarget = eligibleDefaultContinueTarget;
  const [targetMode, setTargetMode] = useState<DiscussionImplementationMode>(initialTargetMode);
  const [selectedContinueThreadId, setSelectedContinueThreadId] = useState<ThreadId | null>(
    initialContinueThreadId,
  );
  const effectiveTargetMode: DiscussionImplementationMode = supportsDiscussionAutopilotContinue
    ? targetMode
    : "new";

  const readyProviders = props.providers.filter(isProviderInstancePickerReady);
  const firstReadyProvider = readyProviders[0] ?? null;
  const fallbackModelForProvider = (provider: ProviderInstanceEntry): string =>
    props.options.get(provider.instanceId)?.find((item) => !item.isUnavailable)?.slug ??
    provider.models[0]?.slug ??
    "";

  const initialMemberIndex = (() => {
    const previousMember = seedImplementer?.member;
    if (
      previousMember !== undefined &&
      props.activeMemberIndices.includes(previousMember) &&
      props.members[previousMember] !== undefined
    ) {
      return previousMember;
    }
    if (seedImplementer?.modelSelection && seedImplementer.member === undefined) {
      return null;
    }
    const readyMember = props.activeMemberIndices.find((index) => {
      const selection = props.selections[index];
      const member = props.members[index];
      const instanceId = selection?.instanceId ?? member?.instanceId;
      return instanceId !== undefined && readyProviders.some((p) => p.instanceId === instanceId);
    });
    if (readyMember !== undefined) return readyMember;
    return props.activeMemberIndices[0] ?? null;
  })();

  const [selectedMemberIndex, setSelectedMemberIndex] = useState<number | null>(initialMemberIndex);
  const [customSelection, setCustomSelection] = useState<ModelSelection | null>(() => {
    if (initialMemberIndex !== null) return null;
    if (seedImplementer?.modelSelection) return seedImplementer.modelSelection;
    if (!firstReadyProvider) return null;
    const slug = fallbackModelForProvider(firstReadyProvider);
    return slug ? { instanceId: firstReadyProvider.instanceId, model: slug } : null;
  });
  const [otherModelPickerOpen, setOtherModelPickerOpen] = useState(false);
  const [workspace, setWorkspace] = useState<"worktree" | "root">(
    seedImplementer?.workspace ?? "worktree",
  );
  const hasHandoffReferences =
    props.draftHandoff?.hasReferences ??
    discussionHandoffReferences(props.discussionInput).length > 0;
  const [includeHandoffReferences, setIncludeHandoffReferences] = useState(
    seedImplementer?.includeHandoffReferences ?? true,
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    seedImplementer?.runtimeMode ?? props.initialRuntimeMode,
  );
  const [inheritMemberMemoryOverride, setInheritMemberMemoryOverride] = useState<boolean | null>(
    seedImplementer ? seedImplementer.inheritMemberMemory : null,
  );
  const inheritedStageReviewDefaults = resolveEffectiveDiscussionAiStageReviewDefaults(
    props.steps,
    props.discussionInput?.chat,
  );
  const [followUps, setFollowUps] = useState<DiscussionStageReviewFollowUps>(
    () =>
      seedImplementer?.followUps ??
      (inheritedStageReviewDefaults.enabled ? inheritedStageReviewDefaults.followUps : undefined) ??
      DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  );
  const followUpOptions: ReadonlyArray<DiscussionStageReviewFollowUps> = (
    DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS as ReadonlyArray<number>
  ).includes(followUps)
    ? DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS
    : [...DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS, followUps];
  const [useSwarm, setUseSwarm] = useState(seedImplementer?.useSwarm === true);
  const [pauseAfterStagePass, setPauseAfterStagePass] = useState(
    seed?.pauseAfterStagePass ?? false,
  );
  const [pauseRule, setPauseRule] = useState(seed?.pauseRule ?? "");
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invalidateIdempotencyKey = () => {
    if (pendingIdempotencyKey !== null) setPendingIdempotencyKey(null);
  };

  const selectedContinueCandidate =
    effectiveTargetMode === "continue" && selectedContinueThreadId !== null
      ? (continueCandidates.find((item) => item.link.threadId === selectedContinueThreadId) ?? null)
      : null;
  const isContinueTargetStale =
    effectiveTargetMode === "continue" && selectedContinueCandidate === null;
  const showTargetSection =
    supportsDiscussionAutopilotContinue &&
    !isDraftMode &&
    (continueCandidates.length > 0 || effectiveTargetMode === "continue");
  const showContinueSelect =
    effectiveTargetMode === "continue" &&
    (continueCandidates.length > 1 || (isContinueTargetStale && continueCandidates.length > 0));
  const selectedContinueShell =
    selectedContinueCandidate !== null
      ? readThreadShell(
          scopeThreadRef(props.environmentId, selectedContinueCandidate.link.threadId),
        )
      : undefined;
  const continueWorkspace: "worktree" | "root" =
    (selectedContinueShell?.worktreePath ??
      selectedContinueCandidate?.thread?.worktreePath ??
      null) === null
      ? "root"
      : "worktree";
  const continueModelSelection = selectedContinueShell?.modelSelection ?? null;
  const continueProvider = continueModelSelection
    ? (props.providers.find((item) => item.instanceId === continueModelSelection.instanceId) ??
      null)
    : null;
  const continueRuntimeMode = selectedContinueShell?.runtimeMode ?? props.initialRuntimeMode;
  const continueRuntimeDenial =
    effectiveTargetMode === "continue" && selectedContinueShell !== undefined
      ? runtimeModeDenial(managedPolicy, continueRuntimeMode, m)
      : undefined;
  const singleContinueCandidate =
    continueCandidates.length === 1 && !isContinueTargetStale ? continueCandidates[0]! : null;
  const singleContinueLabel = singleContinueCandidate
    ? singleContinueCandidate.thread?.title.trim() ||
      singleContinueCandidate.link.label ||
      gt`Implementation`
    : gt`Implementation`;

  const memberSelection =
    selectedMemberIndex !== null
      ? (props.selections[selectedMemberIndex] ??
        (props.members[selectedMemberIndex]
          ? {
              instanceId: props.members[selectedMemberIndex]!.instanceId,
              model: props.members[selectedMemberIndex]!.model,
              ...(props.members[selectedMemberIndex]!.options
                ? { options: props.members[selectedMemberIndex]!.options }
                : {}),
            }
          : null))
      : null;
  const activeSelection = selectedMemberIndex !== null ? memberSelection : customSelection;
  const activeProvider = activeSelection
    ? (props.providers.find((item) => item.instanceId === activeSelection.instanceId) ?? null)
    : null;
  const activeDriverKind = activeProvider?.driverKind ?? null;
  const showSwarmToggle = canUseDiscussionSwarmToggle(activeDriverKind, "new");
  const effectiveUseSwarm = showSwarmToggle && useSwarm;
  const supportsDiscussionMemberFork =
    environment?.serverConfig?.environment.capabilities.discussionMemberFork === true;
  const startPointProjectId = props.projectId ?? props.discussionInput?.project ?? null;
  const startPoint = useDiscussionStartPoint({
    environmentId: props.environmentId,
    projectId: startPointProjectId,
    runId: props.runId,
    discussion: props.discussionInput ?? props.draftHandoff ?? null,
    initialBaseRef: seedImplementer ? (seedImplementer.baseRef ?? null) : undefined,
    enabled:
      !isEditingLiveRule &&
      effectiveTargetMode === "new" &&
      workspace === "worktree" &&
      startPointProjectId !== null,
  });
  const startPointBlocksSubmit = startPoint.blocksSubmit;

  const memberMemoryEligibility =
    supportsDiscussionMemberFork && props.discussionInput
      ? resolveDiscussionMemberMemoryEligibility(props.discussionInput, props.steps, {
          discussionHistory: props.discussionHistory,
        })
      : null;
  const selectedMember =
    selectedMemberIndex !== null ? props.members[selectedMemberIndex] : undefined;
  const selectedMemberEligibility =
    selectedMemberIndex !== null
      ? (memberMemoryEligibility?.get(selectedMemberIndex) ?? null)
      : null;
  const canInheritSelectedMemberMemory =
    supportsDiscussionMemberFork && selectedMember !== undefined;
  const effectiveInheritMemberMemory = canInheritSelectedMemberMemory
    ? (inheritMemberMemoryOverride ?? true)
    : false;

  const runtimeModeLimits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(props.environmentId, activeProvider?.instanceId, props.gitCwd),
  );
  const { modes: supportedRuntimeModes, mode: providerCompatibleMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      draftSupportedRuntimeModes(
        activeProvider?.snapshot.supportedRuntimeModes,
        activeSelection ? [activeSelection] : null,
        props.providers.map((item) => item.snapshot),
      ),
    );
  const resolvedRuntimeMode =
    clampManagedRuntimeMode(managedPolicy, providerCompatibleMode, supportedRuntimeModes) ??
    providerCompatibleMode;
  const runtimeModeOptions = resolveRuntimeModeOptions(
    supportedRuntimeModes,
    managedPolicy,
    m,
    runtimeModeLimits,
  );
  const activeRuntimeDenial = runtimeModeDenial(managedPolicy, resolvedRuntimeMode, m);

  const pickerAnchorProvider =
    (selectedMemberIndex === null && activeProvider ? activeProvider : null) ??
    firstReadyProvider ??
    props.visibleProviders[0] ??
    null;
  const customTraits: TraitsSelectionInput | null =
    selectedMemberIndex === null && customSelection && activeProvider
      ? {
          provider: activeProvider.driverKind,
          instanceId: activeProvider.instanceId,
          models: activeProvider.snapshot.models,
          model: customSelection.model,
          modelOptions: customSelection.options,
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (nextOptions) => {
            invalidateIdempotencyKey();
            setCustomSelection({
              instanceId: customSelection.instanceId,
              model: customSelection.model,
              ...(nextOptions && nextOptions.length > 0 ? { options: nextOptions } : {}),
            });
          },
        }
      : null;

  const handleSelectMember = (memberIndex: number) => {
    if (selectedMemberIndex !== memberIndex) {
      setSelectedMemberIndex(memberIndex);
      invalidateIdempotencyKey();
    }
    setError(null);
    const member = props.members[memberIndex];
    const provider = member
      ? props.providers.find((item) => item.instanceId === member.instanceId)
      : undefined;
    if (!canUseDiscussionSwarmToggle(provider?.driverKind, "new")) {
      setUseSwarm(false);
    }
  };

  const handleSelectCustomModel = (instanceId: ProviderInstanceId, model: string) => {
    setSelectedMemberIndex(null);
    invalidateIdempotencyKey();
    setCustomSelection((previous) =>
      previous && previous.instanceId === instanceId && previous.model === model
        ? previous
        : { instanceId, model },
    );
    setError(null);
    const provider = props.providers.find((item) => item.instanceId === instanceId);
    if (!canUseDiscussionSwarmToggle(provider?.driverKind, "new")) {
      setUseSwarm(false);
    }
  };

  const [livePreflightOverride, setLivePreflightOverride] = useState<{
    readonly forProp: DiscussionAutopilotResumePreflightResult | null | undefined;
    readonly result: DiscussionAutopilotResumePreflightResult;
  } | null>(null);
  const effectiveResumePreflight =
    livePreflightOverride !== null && livePreflightOverride.forProp === props.resumePreflight
      ? livePreflightOverride.result
      : (props.resumePreflight ?? null);
  const matchedResumePreflight =
    existing !== null &&
    effectiveResumePreflight !== null &&
    (effectiveResumePreflight.autopilotId === undefined ||
      effectiveResumePreflight.autopilotId === existing.autopilotId)
      ? effectiveResumePreflight
      : null;
  const dialogBindingChanges = formatDiscussionAutopilotBindingChanges({
    preflight: matchedResumePreflight,
    providers: props.providers,
    options: props.options,
    resolve: m,
  });
  const dialogResumeUnrecoverableReason =
    matchedResumePreflight?._tag === "unrecoverable"
      ? formatDiscussionAutopilotResumeUnrecoverableReason(
          matchedResumePreflight.reasonCode,
          matchedResumePreflight.reason,
          m,
        )
      : null;

  const handleUpdateRule = async (andResume: boolean) => {
    if (submitting || props.runId === null) return;
    setSubmitting(true);
    setError(null);
    const trimmed = pauseRule.trim();
    if (!andResume) {
      const outcome = await updateDiscussionAutopilotRule({
        environmentId: props.environmentId,
        runId: props.runId,
        pauseAfterStagePass,
        pauseRule: trimmed ? trimmed : null,
        onUpdated: props.onUpdated,
      });
      setSubmitting(false);
      if (!outcome.ok) {
        if (!outcome.cancelled && outcome.error) setError(outcome.error);
        return;
      }
      setPendingIdempotencyKey(null);
      props.onClose();
      return;
    }

    let confirmedBinding =
      matchedResumePreflight?._tag === "reauthorize"
        ? matchedResumePreflight.currentBinding
        : undefined;
    let targetPausedSeq =
      matchedResumePreflight?._tag === "reauthorize" || matchedResumePreflight?._tag === "ready"
        ? matchedResumePreflight.pausedSeq
        : (resolvedAutopilotSeq ?? undefined);
    if (confirmedBinding === undefined) {
      const check = await preflightDiscussionAutopilotResume({
        environmentId: props.environmentId,
        runId: props.runId,
      });
      if (check.ok) {
        setLivePreflightOverride({ forProp: props.resumePreflight, result: check.preflight });
        appAtomRegistry.refresh(
          serverEnvironment.discussionAutopilotResumePreflight({
            environmentId: props.environmentId,
            input: { runId: props.runId },
          }),
        );
        if (check.preflight._tag === "unrecoverable") {
          setSubmitting(false);
          setError(
            formatDiscussionAutopilotResumeUnrecoverableReason(
              check.preflight.reasonCode,
              check.preflight.reason,
              m,
            ),
          );
          return;
        }
        if (check.preflight._tag === "reauthorize") {
          setSubmitting(false);
          return;
        }
        targetPausedSeq = check.preflight.pausedSeq;
        confirmedBinding = check.preflight.binding;
      }
    }

    const resumeIdempotencyKey = pendingIdempotencyKey ?? randomUUID();
    if (pendingIdempotencyKey === null) {
      setPendingIdempotencyKey(resumeIdempotencyKey);
    }
    const outcome = await resumeDiscussionAutopilot({
      environmentId: props.environmentId,
      runId: props.runId,
      idempotencyKey: resumeIdempotencyKey,
      pauseAfterStagePass,
      pauseRule: trimmed ? trimmed : null,
      expectedAutopilotId: existing?.autopilotId,
      expectedPausedSeq: targetPausedSeq,
      ...(confirmedBinding === undefined ? {} : { confirmedBinding }),
      onUpdated: props.onUpdated,
      reportToast: false,
    });
    setSubmitting(false);
    if (!outcome.ok) {
      const refreshed = await preflightDiscussionAutopilotResume({
        environmentId: props.environmentId,
        runId: props.runId,
      });
      if (refreshed.ok) {
        setLivePreflightOverride({ forProp: props.resumePreflight, result: refreshed.preflight });
        appAtomRegistry.refresh(
          serverEnvironment.discussionAutopilotResumePreflight({
            environmentId: props.environmentId,
            input: { runId: props.runId },
          }),
        );
        invalidateIdempotencyKey();
      }
      if (!outcome.cancelled && outcome.error) setError(outcome.error);
      return;
    }
    setPendingIdempotencyKey(null);
    props.onClose();
  };

  const handleStart = async () => {
    if (submitting) return;
    const stopReplacedAutopilotIfNeeded = async (): Promise<boolean> => {
      if (
        replaceAutopilotId === null ||
        stoppedReplaceAutopilotIdRef.current === replaceAutopilotId ||
        existing?.autopilotId !== replaceAutopilotId ||
        (existing.status !== "running" &&
          existing.status !== "waiting_on_user" &&
          existing.status !== "paused")
      ) {
        return true;
      }
      const stopped = await stopDiscussionAutopilot({
        environmentId: props.environmentId,
        runId: props.runId!,
        reason: "Replaced with a new Autopilot run.",
      });
      if (stopped) {
        stoppedReplaceAutopilotIdRef.current = replaceAutopilotId;
      }
      return stopped;
    };
    if (supportsDiscussionAutopilotContinue && !isDraftMode && effectiveTargetMode === "continue") {
      if (!selectedContinueCandidate || !selectedContinueShell) {
        setError(gt`Choose an active thread`);
        return;
      }
      if (!continueProvider || !isProviderInstancePickerReady(continueProvider)) {
        setError(gt`Choose an available model to implement with.`);
        return;
      }
      const antigravityBlock = getAntigravitySendBlockReason(
        continueProvider.snapshot,
        selectedContinueShell.modelSelection.model,
        m,
      );
      if (antigravityBlock) {
        setError(antigravityBlock);
        return;
      }
      if (continueRuntimeDenial) {
        setError(continueRuntimeDenial);
        return;
      }
      const implementer: DiscussionAutopilotImplementerConfig = {
        continueThreadId: selectedContinueCandidate.link.threadId,
        ...(selectedContinueCandidate.link.member !== undefined
          ? { member: selectedContinueCandidate.link.member }
          : {}),
        modelSelection: selectedContinueShell.modelSelection,
        workspace: continueWorkspace,
        runtimeMode: continueRuntimeMode,
        inheritMemberMemory: false,
        followUps,
      };
      const idempotencyKey = pendingIdempotencyKey ?? randomUUID();
      setPendingIdempotencyKey(idempotencyKey);
      setSubmitting(true);
      setError(null);
      if (!(await stopReplacedAutopilotIfNeeded())) {
        setSubmitting(false);
        return;
      }
      const outcome = await startDiscussionAutopilot({
        environmentId: props.environmentId,
        runId: props.runId!,
        idempotencyKey,
        implementer,
        pauseAfterStagePass,
        pauseRule,
        onUpdated: props.onUpdated,
      });
      setSubmitting(false);
      if (!outcome.ok) {
        if (!outcome.cancelled && outcome.error) setError(outcome.error);
        return;
      }
      setPendingIdempotencyKey(null);
      props.onClose();
      return;
    }
    if (!activeSelection || !activeProvider || !isProviderInstancePickerReady(activeProvider)) {
      setError(gt`Choose an available model to implement with.`);
      return;
    }
    const antigravityBlock = getAntigravitySendBlockReason(
      activeProvider.snapshot,
      activeSelection.model,
      m,
    );
    if (antigravityBlock) {
      setError(antigravityBlock);
      return;
    }
    if (activeRuntimeDenial) {
      setError(activeRuntimeDenial);
      return;
    }
    if (startPointBlocksSubmit) {
      setError(
        startPoint.pending
          ? gt`Checking the Git start point. Wait a moment and try again.`
          : gt`Could not verify the Git start point. Refresh the preview or switch to Current workspace.`,
      );
      return;
    }
    const providerState = getComposerProviderState({
      provider: activeProvider.driverKind,
      model: activeSelection.model,
      models: activeProvider.models,
      modelOptions: activeSelection.options,
      promptInjectionState: getComposerPromptInjectionState(""),
    });
    const effectiveModelSelection = createModelSelection(
      activeSelection.instanceId,
      activeSelection.model,
      providerState.modelOptionsForDispatch,
    );
    const resolvedExpectedStartOid = startPoint.expectedStartOid;
    const implementer: DiscussionAutopilotImplementerConfig = {
      ...(selectedMemberIndex !== null ? { member: selectedMemberIndex } : {}),
      modelSelection: effectiveModelSelection,
      workspace,
      runtimeMode: resolvedRuntimeMode,
      inheritMemberMemory: effectiveInheritMemberMemory,
      followUps,
      ...(effectiveUseSwarm ? { useSwarm: true } : {}),
      ...(hasHandoffReferences ? { includeHandoffReferences } : {}),
      ...(workspace === "worktree" && startPoint.branch !== null
        ? { baseRef: startPoint.branch }
        : {}),
      ...(workspace === "worktree" && resolvedExpectedStartOid !== undefined
        ? { expectedStartOid: resolvedExpectedStartOid }
        : {}),
    };
    if (isDraftMode) {
      const trimmedPauseRule = pauseRule.trim();
      props.onSaveDraft?.({
        implementer,
        pauseAfterStagePass,
        ...(trimmedPauseRule ? { pauseRule: trimmedPauseRule } : {}),
      });
      props.onClose();
      return;
    }
    const idempotencyKey = pendingIdempotencyKey ?? randomUUID();
    setPendingIdempotencyKey(idempotencyKey);
    setSubmitting(true);
    setError(null);
    if (!(await stopReplacedAutopilotIfNeeded())) {
      setSubmitting(false);
      return;
    }
    const outcome = await startDiscussionAutopilot({
      environmentId: props.environmentId,
      runId: props.runId!,
      idempotencyKey,
      implementer,
      pauseAfterStagePass,
      pauseRule,
      onUpdated: props.onUpdated,
    });
    setSubmitting(false);
    if (!outcome.ok) {
      if (!outcome.cancelled && outcome.error) setError(outcome.error);
      return;
    }
    setPendingIdempotencyKey(null);
    props.onClose();
  };

  const otherModelLabel =
    selectedMemberIndex === null && customSelection
      ? modelDisplayName(customSelection, props.providers, props.options)
      : gt`Other model…`;

  const existingImplementerLabel = (() => {
    if (!existing) return null;
    if (existing.implementer.member !== undefined) {
      const member = props.members[existing.implementer.member];
      if (member) return member.name;
    }
    if (existing.implementer.modelSelection) {
      return modelDisplayName(existing.implementer.modelSelection, props.providers, props.options);
    }
    return null;
  })();

  const existingImplementerAccount = (() => {
    if (!existing) return null;
    const member =
      existing.implementer.member !== undefined
        ? props.members[existing.implementer.member]
        : undefined;
    const instanceId = existing.implementer.modelSelection?.instanceId ?? member?.instanceId;
    if (!instanceId) return null;
    return resolveDiscussionAccountDisplay({
      instanceId,
      providers: props.providers,
      protocolName: member?.name,
      peerInstanceIds: props.members.map((item) => item.instanceId),
    });
  })();

  const existingThreadBranch = existing?.activeThreadId
    ? (props.threadsById?.get(existing.activeThreadId)?.branch ??
      readThreadShell(scopeThreadRef(props.environmentId, existing.activeThreadId))?.branch ??
      null)
    : null;
  const existingDeliveryCompare = resolveAutopilotDeliveryCompareBase(existing);
  const canStartNew =
    activeSelection !== null && activeRuntimeDenial === undefined && !startPointBlocksSubmit;
  const canStartContinue =
    selectedContinueCandidate !== null &&
    selectedContinueShell !== undefined &&
    continueRuntimeDenial === undefined;
  const canSubmitStart =
    !submitting && (effectiveTargetMode === "continue" ? canStartContinue : canStartNew);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) props.onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEditingLiveRule ? (
              <T>Edit Autopilot pause rule</T>
            ) : (
              <T>Start Discussion Autopilot</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {isEditingLiveRule ? (
              <T>Update when Autopilot should pause and ask for your confirmation.</T>
            ) : (
              <T>
                Let this discussion converge on a plan, implement, review, revise, and deliver
                autonomously.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {isEditingLiveRule && existing ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <BotIcon className="size-3.5 shrink-0 text-info" aria-hidden />
                {existingImplementerLabel ? (
                  <Badge size="sm" variant="secondary">
                    {existingImplementerLabel}
                  </Badge>
                ) : null}
                {existingImplementerAccount?.tag ? (
                  <Badge size="sm" variant="outline">
                    {existingImplementerAccount.tag}
                  </Badge>
                ) : null}
                <Badge size="sm" variant="secondary">
                  {existingThreadBranch ? (
                    existingThreadBranch
                  ) : existing.implementer.workspace === "worktree" ? (
                    <T>New worktree</T>
                  ) : (
                    <T>Current workspace</T>
                  )}
                </Badge>
                <Badge size="sm" variant="secondary">
                  {resolveRuntimeModeOption(existing.implementer.runtimeMode, m).label}
                </Badge>
                {existingDeliveryCompare.differsFromStart &&
                (existingDeliveryCompare.refName || existingDeliveryCompare.oid) ? (
                  <Badge size="sm" variant="outline">
                    {gt`Compare: ${{
                      target:
                        existingDeliveryCompare.refName ?? existingDeliveryCompare.oid!.slice(0, 7),
                    }}`}
                  </Badge>
                ) : null}
              </div>
            ) : (
              <>
                {showTargetSection ? (
                  <div className="grid gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      <T>Target</T>
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={effectiveTargetMode === "continue" ? "secondary" : "outline"}
                        disabled={
                          submitting ||
                          (effectiveTargetMode !== "continue" && continueCandidates.length === 0)
                        }
                        aria-pressed={effectiveTargetMode === "continue"}
                        onClick={() => {
                          if (effectiveTargetMode !== "continue") {
                            setTargetMode("continue");
                            if (
                              selectedContinueThreadId === null ||
                              !continueCandidates.some(
                                (item) => item.link.threadId === selectedContinueThreadId,
                              )
                            ) {
                              setSelectedContinueThreadId(
                                defaultContinueTarget?.link.threadId ??
                                  continueCandidates.at(-1)?.link.threadId ??
                                  null,
                              );
                            }
                            invalidateIdempotencyKey();
                          }
                          setError(null);
                        }}
                      >
                        <GitBranchIcon aria-hidden />
                        <span className="max-w-56 truncate" dir="auto">
                          {singleContinueCandidate
                            ? gt`Continue in ${{ thread: singleContinueLabel }}`
                            : gt`Continue in thread`}
                        </span>
                      </Button>
                      <Button
                        size="xs"
                        variant={effectiveTargetMode === "new" ? "secondary" : "outline"}
                        disabled={submitting}
                        aria-pressed={effectiveTargetMode === "new"}
                        onClick={() => {
                          if (effectiveTargetMode !== "new") {
                            setTargetMode("new");
                            invalidateIdempotencyKey();
                          }
                          setError(null);
                        }}
                      >
                        <PlayIcon aria-hidden />
                        <T>New thread</T>
                      </Button>
                    </div>
                    {isContinueTargetStale ? (
                      <p
                        role="alert"
                        className="flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
                      >
                        <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
                        <span>
                          {continueCandidates.length > 0 ? (
                            <T>
                              The selected implementation thread is no longer active. Choose another
                              active thread or switch to New thread.
                            </T>
                          ) : (
                            <T>
                              The selected implementation thread is no longer active. Switch to New
                              thread to dispatch.
                            </T>
                          )}
                        </span>
                      </p>
                    ) : null}
                    {showContinueSelect ? (
                      <Select
                        value={selectedContinueCandidate?.link.threadId ?? ""}
                        onValueChange={(value) => {
                          if (value) {
                            setSelectedContinueThreadId(value as ThreadId);
                            invalidateIdempotencyKey();
                            setError(null);
                          }
                        }}
                        disabled={submitting}
                      >
                        <SelectTrigger aria-label={gt`Implementation thread`}>
                          <SelectValue>
                            {selectedContinueCandidate
                              ? [
                                  selectedContinueCandidate.link.label ??
                                    selectedContinueCandidate.thread?.title ??
                                    gt`Implementation`,
                                  selectedContinueCandidate.thread?.branch,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                              : gt`Choose an active thread`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {continueCandidates.map((candidate) => {
                            const display = [
                              candidate.link.label ?? candidate.thread?.title ?? gt`Implementation`,
                              candidate.thread?.branch,
                            ]
                              .filter(Boolean)
                              .join(" · ");
                            return (
                              <SelectItem
                                key={candidate.link.threadId}
                                value={candidate.link.threadId}
                              >
                                {display}
                              </SelectItem>
                            );
                          })}
                        </SelectPopup>
                      </Select>
                    ) : null}
                    {effectiveTargetMode === "continue" &&
                    selectedContinueCandidate &&
                    selectedContinueShell ? (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                          {(() => {
                            const continueAccount = resolveDiscussionAccountDisplay({
                              instanceId: selectedContinueShell.modelSelection.instanceId,
                              providers: props.providers,
                            });
                            return (
                              <>
                                {continueProvider ? (
                                  <ProviderInstanceIcon
                                    {...continueProvider}
                                    size="compact"
                                    showBadge={continueAccount.showIconBadge}
                                    badgeText={continueAccount.iconBadgeText}
                                    className="shrink-0"
                                    iconClassName="size-3.5"
                                  />
                                ) : (
                                  <BotIcon className="size-3.5 shrink-0 text-info" aria-hidden />
                                )}
                                {continueAccount.tag ? (
                                  <Badge
                                    size="sm"
                                    variant="secondary"
                                    title={continueAccount.fullLabel}
                                  >
                                    {continueAccount.tag}
                                  </Badge>
                                ) : null}
                              </>
                            );
                          })()}
                          <Badge size="sm" variant="secondary">
                            {modelDisplayName(
                              selectedContinueShell.modelSelection,
                              props.providers,
                              props.options,
                            )}
                          </Badge>
                          <Badge size="sm" variant="secondary">
                            {selectedContinueCandidate.thread?.branch ? (
                              selectedContinueCandidate.thread.branch
                            ) : continueWorkspace === "worktree" ? (
                              <T>Worktree</T>
                            ) : (
                              <T>Current workspace</T>
                            )}
                          </Badge>
                          <Badge size="sm" variant="secondary">
                            {resolveRuntimeModeOption(continueRuntimeMode, m).label}
                          </Badge>
                        </div>
                        {continueWorkspace === "root" ? (
                          <p className="flex items-start gap-1.5 text-2xs leading-relaxed text-warning">
                            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                            <span>
                              <T>
                                Current workspace requires clean commits between stages. Prefer a
                                new worktree for uninterrupted Autopilot runs.
                              </T>
                            </span>
                          </p>
                        ) : null}
                        {continueRuntimeMode === "approval-required" ? (
                          <p
                            data-discussion-autopilot-approval-note="true"
                            className="flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-2xs leading-relaxed text-warning"
                          >
                            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                            <span>
                              <T>
                                In supervised mode, tool approvals will pause Autopilot and wait for
                                you.
                              </T>
                            </span>
                          </p>
                        ) : null}
                        {continueRuntimeDenial ? (
                          <p role="alert" className="text-xs text-destructive">
                            {continueRuntimeDenial}
                          </p>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ) : null}

                {effectiveTargetMode === "new" ? (
                  <>
                    <div className="grid gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>Implementer</T>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {props.activeMemberIndices.map((memberIndex) => {
                          const member = props.members[memberIndex];
                          if (!member) return null;
                          const provider = props.providers.find(
                            (item) => item.instanceId === member.instanceId,
                          );
                          const selection = props.selections[memberIndex];
                          const modelName = selection
                            ? modelDisplayName(selection, props.providers, props.options)
                            : member.model;
                          const account = resolveDiscussionAccountDisplay({
                            instanceId: member.instanceId,
                            providers: props.providers,
                            protocolName: member.name,
                            peerInstanceIds: props.members.map((item) => item.instanceId),
                          });
                          const isSelected = selectedMemberIndex === memberIndex;
                          const memberReady =
                            provider !== undefined && isProviderInstancePickerReady(provider);
                          return (
                            <Button
                              key={`${memberIndex}:${member.name}`}
                              size="xs"
                              variant={isSelected ? "secondary" : "outline"}
                              disabled={submitting || !memberReady}
                              aria-pressed={isSelected}
                              title={[
                                member.name,
                                account.tag ? account.fullLabel : null,
                                modelName,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                              onClick={() => handleSelectMember(memberIndex)}
                            >
                              {provider ? (
                                <ProviderInstanceIcon
                                  {...provider}
                                  size="compact"
                                  showBadge={account.showIconBadge}
                                  badgeText={account.iconBadgeText}
                                  className="shrink-0"
                                  iconClassName="size-3.5"
                                />
                              ) : null}
                              <span className="max-w-36 truncate" dir="auto">
                                {member.name}
                              </span>
                              {account.tag ? (
                                <span className="max-w-24 truncate text-3xs font-normal text-muted-foreground">
                                  {account.tag}
                                </span>
                              ) : null}
                            </Button>
                          );
                        })}
                        {pickerAnchorProvider ? (
                          <ProviderModelPicker
                            environmentId={props.environmentId}
                            workspaceCwd={props.gitCwd}
                            activeInstanceId={pickerAnchorProvider.instanceId}
                            model={
                              selectedMemberIndex === null ? (customSelection?.model ?? "") : ""
                            }
                            {...(selectedMemberIndex !== null ? { selectedModels: [] } : {})}
                            instanceEntries={props.visibleProviders}
                            modelOptionsByInstance={props.pickerOptions}
                            lockedProvider={null}
                            open={otherModelPickerOpen}
                            onOpenChange={setOtherModelPickerOpen}
                            disabled={submitting}
                            onInstanceModelChange={(instanceId, model) => {
                              handleSelectCustomModel(instanceId, model);
                            }}
                            {...(props.onOpenProviderSetup
                              ? { onOpenProviderSetup: props.onOpenProviderSetup }
                              : {})}
                            popupSide="bottom"
                            popupAlign="start"
                            {...(customTraits
                              ? {
                                  effortColumn: <ComposerEffortColumn traits={customTraits} />,
                                  footer: <ComposerModelTraitsFooter traits={customTraits} />,
                                }
                              : {})}
                            trigger={
                              <PopoverTrigger
                                render={
                                  <Button
                                    size="xs"
                                    variant={selectedMemberIndex === null ? "secondary" : "outline"}
                                    disabled={submitting}
                                    aria-pressed={selectedMemberIndex === null}
                                  />
                                }
                              >
                                {selectedMemberIndex === null && activeProvider ? (
                                  <ProviderInstanceIcon
                                    {...activeProvider}
                                    className="size-3.5 shrink-0"
                                    iconClassName="size-3.5"
                                  />
                                ) : null}
                                <span className="max-w-40 truncate" dir="auto">
                                  {otherModelLabel}
                                </span>
                                <ChevronDownIcon aria-hidden />
                              </PopoverTrigger>
                            }
                          />
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        role="group"
                        aria-label={gt`Workspace`}
                        className="inline-flex items-center rounded-lg bg-muted/40 p-0.5 text-xs"
                      >
                        <button
                          type="button"
                          disabled={submitting}
                          aria-pressed={workspace === "worktree"}
                          onClick={() => {
                            if (workspace !== "worktree") {
                              setWorkspace("worktree");
                              invalidateIdempotencyKey();
                            }
                          }}
                          className={cn(
                            "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2.5 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                            workspace === "worktree"
                              ? "bg-background font-medium text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <GitBranchIcon className="size-3.5 shrink-0" aria-hidden />
                          <T>New worktree</T>
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          aria-pressed={workspace === "root"}
                          onClick={() => {
                            if (workspace !== "root") {
                              setWorkspace("root");
                              invalidateIdempotencyKey();
                            }
                          }}
                          className={cn(
                            "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2.5 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                            workspace === "root"
                              ? "bg-background font-medium text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <FolderIcon className="size-3.5 shrink-0" aria-hidden />
                          <T>Current workspace</T>
                        </button>
                      </div>

                      {showSwarmToggle ? (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                          <Checkbox
                            checked={effectiveUseSwarm}
                            disabled={submitting}
                            onCheckedChange={(checked) => {
                              setUseSwarm(checked === true);
                              invalidateIdempotencyKey();
                            }}
                          />
                          <span className="inline-flex items-center gap-1 font-mono text-xs">
                            <UsersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                            /swarm
                          </span>
                        </label>
                      ) : null}
                    </div>

                    {hasHandoffReferences ? (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <Checkbox
                          checked={includeHandoffReferences}
                          disabled={submitting}
                          onCheckedChange={(checked) => {
                            setIncludeHandoffReferences(checked === true);
                            invalidateIdempotencyKey();
                          }}
                        />
                        <T>Include handoff references</T>
                      </label>
                    ) : null}
                    {workspace === "worktree" && startPointProjectId !== null ? (
                      <div className="grid gap-2">
                        <DiscussionStartBranchSelector
                          environmentId={props.environmentId}
                          gitCwd={props.gitCwd}
                          value={startPoint.branch}
                          disabled={submitting}
                          onValueChange={(next) => {
                            startPoint.selectBranch(next);
                            invalidateIdempotencyKey();
                            if (error) setError(null);
                          }}
                        />
                        <DiscussionStartPointPreview
                          startPoint={startPoint}
                          showDeliveryCompareTarget
                        />
                      </div>
                    ) : null}

                    {workspace === "root" ? (
                      <p className="flex items-start gap-1.5 text-2xs leading-relaxed text-warning">
                        <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                        <span>
                          <T>
                            Current workspace requires clean commits between stages. Prefer a new
                            worktree for uninterrupted Autopilot runs.
                          </T>
                        </span>
                      </p>
                    ) : null}

                    <div className="grid gap-1.5">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>Permissions</T>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {runtimeModeOptions.map((option) => {
                          const OptionIcon = option.icon;
                          const selected = resolvedRuntimeMode === option.mode;
                          return (
                            <Button
                              key={option.mode}
                              size="xs"
                              variant={selected ? "secondary" : "outline"}
                              disabled={submitting || option.disabledReason !== undefined}
                              aria-pressed={selected}
                              title={option.disabledReason ?? option.description}
                              onClick={() => {
                                if (runtimeMode !== option.mode) {
                                  setRuntimeMode(option.mode);
                                  invalidateIdempotencyKey();
                                }
                                setError(null);
                              }}
                            >
                              <OptionIcon aria-hidden />
                              <span>{option.label}</span>
                            </Button>
                          );
                        })}
                      </div>
                      {resolvedRuntimeMode === "approval-required" ? (
                        <p
                          data-discussion-autopilot-approval-note="true"
                          className="flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-2xs leading-relaxed text-warning"
                        >
                          <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                          <span>
                            <T>
                              In supervised mode, tool approvals will pause Autopilot and wait for
                              you.
                            </T>
                          </span>
                        </p>
                      ) : null}
                    </div>

                    {supportsDiscussionMemberFork ? (
                      <div className="grid gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
                        <label
                          className={cn(
                            "flex items-center gap-2 text-xs font-medium text-foreground",
                            submitting || !canInheritSelectedMemberMemory
                              ? "cursor-not-allowed text-muted-foreground"
                              : "cursor-pointer",
                          )}
                        >
                          <Checkbox
                            checked={effectiveInheritMemberMemory}
                            disabled={submitting || !canInheritSelectedMemberMemory}
                            onCheckedChange={(checked) => {
                              setInheritMemberMemoryOverride(checked === true);
                              invalidateIdempotencyKey();
                            }}
                          />
                          <span className="min-w-0 truncate" dir="auto">
                            {selectedMember
                              ? gt`Inherit ${{ member: selectedMember.name }}'s discussion memory`
                              : gt`Inherit member's discussion memory`}
                          </span>
                        </label>
                        <p className="ps-6 text-2xs leading-relaxed text-muted-foreground">
                          {selectedMember === undefined ? (
                            <T>Only available when implementing with a discussion member.</T>
                          ) : effectiveInheritMemberMemory ? (
                            selectedMemberEligibility?.eligible === false ? (
                              <T>
                                Carries <Var>{selectedMember.name}</Var>'s public discussion context
                                once they reply (private chats excluded).
                              </T>
                            ) : (
                              <T>
                                Carries <Var>{selectedMember.name}</Var>'s public discussion context
                                into a writable thread (private chats excluded).
                              </T>
                            )
                          ) : (
                            <T>
                              Starts a fresh thread. Public rounds remain readable via{" "}
                              <code className="font-mono">
                                <Var>{"t3_discussion_read"}</Var>
                              </code>
                              .
                            </T>
                          )}
                        </p>
                      </div>
                    ) : null}
                  </>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Discussion follow-ups</T>
                  </span>
                  <div
                    role="group"
                    aria-label={gt`Discussion follow-ups`}
                    className="inline-flex items-center rounded-lg bg-muted/50 p-0.5 text-xs"
                  >
                    {followUpOptions.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={submitting}
                        aria-pressed={followUps === preset}
                        onClick={() => {
                          setFollowUps(preset);
                          invalidateIdempotencyKey();
                        }}
                        className={cn(
                          "inline-flex h-6 cursor-pointer items-center rounded-md px-2.5 text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                          followUps === preset
                            ? "bg-background font-medium text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {preset === 0 ? <T>Single pass</T> : gt`${{ count: preset }} rounds`}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={pauseAfterStagePass}
                disabled={submitting}
                onCheckedChange={(checked) => {
                  setPauseAfterStagePass(checked === true);
                  invalidateIdempotencyKey();
                }}
              />
              {gt`Pause before starting the next stage`}
            </label>
            <div className="grid gap-1.5">
              <label
                htmlFor="discussion-autopilot-pause-rule"
                className="text-xs font-medium text-muted-foreground"
              >
                <T>Pause and ask me when…</T>
              </label>
              <Textarea
                id="discussion-autopilot-pause-rule"
                dir="auto"
                rows={3}
                maxLength={DISCUSSION_AUTOPILOT_MAX_PAUSE_RULE_CHARS}
                disabled={submitting}
                value={pauseRule}
                placeholder={
                  pauseAfterStagePass
                    ? undefined
                    : gt`Optional: leave blank to run autonomously to completion`
                }
                onChange={(event) => {
                  setPauseRule(event.target.value);
                  invalidateIdempotencyKey();
                  if (error) setError(null);
                }}
              />
              {!pauseAfterStagePass ? (
                <p className="flex items-start gap-1.5 text-2xs text-muted-foreground">
                  <InfoIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                  <span>
                    <T>
                      Leave blank to run all the way through planning, implementation, review, and
                      final audit.
                    </T>
                  </span>
                </p>
              ) : null}
            </div>

            {isEditingLiveRule &&
            existing?.status === "paused" &&
            dialogBindingChanges.length > 0 ? (
              <div className="grid gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
                <span className="font-medium text-warning-foreground">
                  <T>Implementation thread settings changed:</T>
                </span>
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {dialogBindingChanges.map((change) => (
                    <li
                      key={change.field}
                      className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-2xs"
                    >
                      <span className="font-medium text-foreground/90">{change.label}:</span>
                      <span className="text-muted-foreground line-through" dir="auto">
                        {change.previous}
                      </span>
                      <span aria-hidden className="text-muted-foreground">
                        →
                      </span>
                      <span className="font-medium text-foreground" dir="auto">
                        {change.current}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {isEditingLiveRule &&
            existing?.status === "paused" &&
            dialogResumeUnrecoverableReason !== null ? (
              <p
                role="alert"
                className="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground"
              >
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{dialogResumeUnrecoverableReason}</span>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={submitting} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          {isEditingLiveRule ? (
            existing?.status === "paused" ? (
              <>
                <Button
                  variant="outline"
                  disabled={submitting}
                  onClick={() => void handleUpdateRule(false)}
                >
                  <T>Update rule</T>
                </Button>
                {dialogResumeUnrecoverableReason === null ? (
                  <Button disabled={submitting} onClick={() => void handleUpdateRule(true)}>
                    {submitting
                      ? gt`Saving…`
                      : dialogBindingChanges.length > 0
                        ? gt`Save, confirm & resume`
                        : gt`Save & resume`}
                  </Button>
                ) : null}
              </>
            ) : (
              <Button disabled={submitting} onClick={() => void handleUpdateRule(false)}>
                {submitting ? gt`Saving…` : gt`Update rule`}
              </Button>
            )
          ) : isDraftMode ? (
            <>
              {props.draftConfig ? (
                <Button
                  variant="outline"
                  disabled={submitting}
                  onClick={() => {
                    props.onSaveDraft?.(null);
                    props.onClose();
                  }}
                >
                  <T>Turn off</T>
                </Button>
              ) : null}
              <Button disabled={!canSubmitStart} onClick={() => void handleStart()}>
                {props.draftConfig ? <T>Save Autopilot</T> : <T>Arm Autopilot</T>}
              </Button>
            </>
          ) : (
            <Button disabled={!canSubmitStart} onClick={() => void handleStart()}>
              {submitting ? gt`Starting…` : gt`Start Autopilot`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
