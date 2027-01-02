import { useAtomValue } from "@effect/atom-react";
import {
  buildDiscussionImplementationPrompt,
  canUseDiscussionSwarmToggle,
  discussionDisplayTitle,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionMemberMemoryEligibility,
  type DiscussionImplementationMode,
  type DiscussionImplementationThreadShell,
} from "@t3tools/client-runtime/discussion";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveDiscussionAccountDisplay } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS,
  DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS,
  resolveActiveDiscussionStageReview,
  resolveEffectiveDiscussionAiStageReviewDefaults,
  type DiscussionHistoryMeta,
  type DiscussionInput,
  type DiscussionStageReviewFollowUps,
  type DiscussionStageReviewMaxAutoRevisions,
  type DiscussionStageReviewRequest,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { discussionHandoffReferences } from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  Clock3Icon,
  FolderIcon,
  GitBranchIcon,
  InfoIcon,
  PlayIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { readThreadShell, useProject } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatOutgoingPrompt, getAntigravitySendBlockReason } from "../ChatView.logic";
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
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ComposerEffortColumn, ComposerModelTraitsFooter } from "./ComposerModelEffort";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import { formatDiscussionImplementationInitialBrief } from "./discussion.logic";
import {
  dispatchContinueDiscussionImplementation,
  dispatchNewDiscussionImplementation,
  dispatchStartDiscussionImplementation,
} from "./discussionLoopState";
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
  runtimeModeDenial,
} from "./runtimeModeConfig";
import type { TraitsSelectionInput } from "./TraitsPicker";

interface FrozenDiscussionImplementationRequest {
  readonly idempotencyKey: string;
  readonly runId: string;
  readonly discussionTitle: string;
  readonly turn: number;
  readonly titleSeed: string;
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly workspace: "worktree" | "root";
  readonly baseRef: string | null;
  readonly expectedStartOid?: string | null | undefined;
  readonly label: string | undefined;
  readonly member: number | undefined;
  readonly inheritMemberMemory: boolean;
  readonly useSwarm: boolean;
  readonly continueThreadId?: ThreadId | undefined;
  readonly stageReview?: DiscussionStageReviewRequest | undefined;
  readonly resolveStageReviewId?: string | undefined;
}

const STAGE_REVIEW_FOLLOW_UP_PRESETS = DISCUSSION_STAGE_REVIEW_FOLLOW_UP_PRESETS;
const STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS = DISCUSSION_STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS;

export interface DiscussionImplementDialogRequest {
  readonly turn: number;
  readonly preferredMember?: number | null | undefined;
  readonly summaryMarkdown?: string | null | undefined;
  readonly initialContinueThreadId?: ThreadId | null | undefined;
  readonly resolveStageReviewId?: string | null | undefined;
  readonly initialStageName?: string | null | undefined;
}

export interface DiscussionImplementDialogProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly gitCwd: string | null;
  readonly baseRef: string | null;
  readonly runId: string;
  readonly discussionInput: DiscussionInput;
  readonly discussionTitle: string;
  readonly request: DiscussionImplementDialogRequest;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly discussionHistory?:
    | Pick<
        DiscussionHistoryMeta,
        "hasMoreEarlier" | "memberLatestThreads" | "memberMemoryThreads" | "totalTurns"
      >
    | null
    | undefined;
  readonly threadsById: ReadonlyMap<ThreadId, DiscussionImplementationThreadShell>;
  readonly members: DiscussionInput["participants"];
  readonly activeMemberIndices: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly visibleProviders: ReadonlyArray<ProviderInstanceEntry>;
  readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly pickerOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly onLinked?: (() => void) | undefined;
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

export function DiscussionImplementDialog(props: DiscussionImplementDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const environment = useEnvironment(props.environmentId);
  const settings = useEnvironmentSettings(props.environmentId);
  const managedPolicy = useManagedPolicy(props.environmentId);
  const projectRecord = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const canStartDiscussionImplementation = useAtomValue(
    serverEnvironment.startDiscussionImplementation.permissionAtom(props.environmentId),
  );
  const [frozenSubmitAttempt, setFrozenSubmitAttempt] = useState<{
    readonly payload: FrozenDiscussionImplementationRequest;
    readonly suppressFreshFallbackNotice: boolean;
  } | null>(null);

  const resolved = resolveDiscussionLinkableImplementations({
    steps: props.steps,
    threadsById: props.threadsById,
    preferredMember: props.request.preferredMember,
  });
  const isCleanedUpWorktreeCandidate = (
    item: (typeof resolved.continueCandidates)[number],
  ): boolean =>
    item.thread?.worktreePath === null &&
    (item.link.workspace === "worktree" ||
      (item.link.workspace === undefined && Boolean(item.thread.branch?.trim())));
  const continueCandidates = resolved.continueCandidates.filter(
    (item) => item.canContinue && !isCleanedUpWorktreeCandidate(item),
  );
  const defaultContinueTarget =
    resolved.defaultContinueTarget !== null &&
    resolved.defaultContinueTarget.canContinue &&
    !isCleanedUpWorktreeCandidate(resolved.defaultContinueTarget)
      ? resolved.defaultContinueTarget
      : null;

  const readyProviders = props.providers.filter(isProviderInstancePickerReady);
  const firstReadyProvider = readyProviders[0] ?? null;
  const fallbackModelForProvider = (provider: ProviderInstanceEntry): string =>
    props.options.get(provider.instanceId)?.find((item) => !item.isUnavailable)?.slug ??
    provider.models[0]?.slug ??
    "";

  const preferredMemberActive =
    props.request.preferredMember != null &&
    props.activeMemberIndices.includes(props.request.preferredMember) &&
    props.members[props.request.preferredMember] !== undefined
      ? props.request.preferredMember
      : null;

  const initialMemberIndex = (() => {
    if (preferredMemberActive !== null) return preferredMemberActive;
    const readyMember = props.activeMemberIndices.find((index) => {
      const selection = props.selections[index];
      const member = props.members[index];
      const instanceId = selection?.instanceId ?? member?.instanceId;
      return instanceId !== undefined && readyProviders.some((p) => p.instanceId === instanceId);
    });
    if (readyMember !== undefined) return readyMember;
    return props.activeMemberIndices[0] ?? null;
  })();

  const preferredContinueCandidate =
    props.request.initialContinueThreadId != null
      ? (continueCandidates.find(
          (item) => item.link.threadId === props.request.initialContinueThreadId,
        ) ?? null)
      : null;
  const requestedContinueMissing =
    props.request.initialContinueThreadId != null && preferredContinueCandidate === null;
  const resolvedDefaultContinueTarget =
    props.request.initialContinueThreadId != null
      ? preferredContinueCandidate
      : defaultContinueTarget;

  const initialMode: DiscussionImplementationMode =
    requestedContinueMissing || resolvedDefaultContinueTarget !== null ? "continue" : "new";
  const defaultNewInstruction = gt`Implement the agreed approach from the discussion.`;
  const defaultContinueInstruction = gt`Apply the latest revisions from the discussion.`;

  const initialBriefState = formatDiscussionImplementationInitialBrief({
    mode: initialMode,
    defaultNewInstruction,
    defaultContinueInstruction,
    summaryMarkdown: props.request.summaryMarkdown,
    includeSummaryInContinue: Boolean(props.request.resolveStageReviewId),
  });

  const [mode, setMode] = useState<DiscussionImplementationMode>(initialMode);
  const [selectedContinueThreadId, setSelectedContinueThreadId] = useState<ThreadId | null>(() =>
    requestedContinueMissing
      ? (props.request.initialContinueThreadId ?? null)
      : initialMode === "continue"
        ? (resolvedDefaultContinueTarget?.link.threadId ?? null)
        : (resolvedDefaultContinueTarget?.link.threadId ??
          continueCandidates.at(-1)?.link.threadId ??
          null),
  );
  const [selectedMemberIndex, setSelectedMemberIndex] = useState<number | null>(initialMemberIndex);
  const [customSelection, setCustomSelection] = useState<ModelSelection | null>(() => {
    if (initialMemberIndex !== null || !firstReadyProvider) return null;
    const slug = fallbackModelForProvider(firstReadyProvider);
    return slug ? { instanceId: firstReadyProvider.instanceId, model: slug } : null;
  });
  const [otherModelPickerOpen, setOtherModelPickerOpen] = useState(false);
  const [workspace, setWorkspace] = useState<"worktree" | "root">("worktree");
  const handoffReferences = discussionHandoffReferences(props.discussionInput);
  const [includeHandoffReferences, setIncludeHandoffReferences] = useState(true);
  const [useSwarm, setUseSwarm] = useState(false);
  const [inheritMemberMemoryOverride, setInheritMemberMemoryOverride] = useState<boolean | null>(
    null,
  );
  const [stageReviewEnabled, setStageReviewEnabled] = useState(false);
  const [stageName, setStageName] = useState(() => props.request.initialStageName?.trim() ?? "");
  const [stageFocus, setStageFocus] = useState("");
  const inheritedStageReviewDefaults = resolveEffectiveDiscussionAiStageReviewDefaults(
    props.steps,
    props.discussionInput.chat,
  );
  const [stageFollowUps, setStageFollowUps] = useState<DiscussionStageReviewFollowUps>(
    () =>
      (inheritedStageReviewDefaults.enabled ? inheritedStageReviewDefaults.followUps : undefined) ??
      DISCUSSION_STAGE_REVIEW_DEFAULT_FOLLOW_UPS,
  );
  const [stageAutoSummarize] = useState<boolean | undefined>(() =>
    inheritedStageReviewDefaults.enabled ? inheritedStageReviewDefaults.autoSummarize : undefined,
  );
  const stageFollowUpOptions: ReadonlyArray<DiscussionStageReviewFollowUps> = (
    STAGE_REVIEW_FOLLOW_UP_PRESETS as ReadonlyArray<number>
  ).includes(stageFollowUps)
    ? STAGE_REVIEW_FOLLOW_UP_PRESETS
    : [...STAGE_REVIEW_FOLLOW_UP_PRESETS, stageFollowUps];
  const [stageMaxAutoRevisions, setStageMaxAutoRevisions] =
    useState<DiscussionStageReviewMaxAutoRevisions>(0);
  const [brief, setBrief] = useState(initialBriefState.brief);
  const [briefTouched, setBriefTouched] = useState(false);
  const [summaryPrepopulated, setSummaryPrepopulated] = useState(initialBriefState.includesSummary);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingLinkRetry, setPendingLinkRetry] = useState<{
    readonly threadId: ThreadId;
    readonly payload: FrozenDiscussionImplementationRequest;
    readonly dirty: boolean;
  } | null>(null);

  const markPendingLinkRetryDirty = () => {
    setFrozenSubmitAttempt(null);
    setPendingLinkRetry((current) =>
      current !== null && !current.dirty ? { ...current, dirty: true } : current,
    );
  };

  const selectedContinueCandidate =
    selectedContinueThreadId !== null
      ? (continueCandidates.find((item) => item.link.threadId === selectedContinueThreadId) ?? null)
      : null;
  const isContinueTargetStale = mode === "continue" && selectedContinueCandidate === null;
  const showTargetSection = continueCandidates.length > 0 || mode === "continue";
  const showContinueSelect =
    mode === "continue" &&
    (continueCandidates.length > 1 || (isContinueTargetStale && continueCandidates.length > 0));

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
  const showSwarmToggle = canUseDiscussionSwarmToggle(activeDriverKind, mode);
  const effectiveUseSwarm = showSwarmToggle && useSwarm;
  const supportsDiscussionMemberFork =
    environment?.serverConfig?.environment.capabilities.discussionMemberFork === true;
  const supportsDiscussionStageReview =
    environment?.serverConfig?.environment.capabilities.discussionStageReview === true;
  const supportsDiscussionStageAutoRevise =
    environment?.serverConfig?.environment.capabilities.discussionStageAutoRevise === true;
  const activeStageReview = resolveActiveDiscussionStageReview(props.steps);
  const hasBlockingStageReview =
    activeStageReview !== null &&
    (activeStageReview.status === "armed" || activeStageReview.status === "reviewing");
  const effectiveStageReviewEnabled =
    supportsDiscussionStageReview && stageReviewEnabled && !hasBlockingStageReview;
  const targetUsesRootWorkspace =
    mode === "new"
      ? workspace === "root"
      : selectedContinueCandidate?.thread?.worktreePath === null;
  const startPoint = useDiscussionStartPoint({
    environmentId: props.environmentId,
    projectId: props.projectId,
    runId: props.runId,
    discussion: props.discussionInput,
    enabled: mode === "new" && workspace === "worktree",
  });
  const isReplayingFrozenSubmit =
    (frozenSubmitAttempt !== null && canStartDiscussionImplementation) ||
    (supportsDiscussionMemberFork && pendingLinkRetry !== null && !pendingLinkRetry.dirty);
  const startPointBlocksSubmit = !isReplayingFrozenSubmit && startPoint.blocksSubmit;
  const needsHistoricalMemberMemory =
    supportsDiscussionMemberFork &&
    props.discussionHistory !== undefined &&
    props.discussionHistory !== null &&
    props.discussionHistory.hasMoreEarlier &&
    props.request.turn < props.discussionHistory.totalTurns - 1;
  const memberMemoryQuery = useEnvironmentQuery(
    needsHistoricalMemberMemory
      ? serverEnvironment.discussionMemberMemory({
          environmentId: props.environmentId,
          runId: props.runId,
          throughTurn: props.request.turn,
        })
      : null,
  );
  const memberMemoryPending =
    needsHistoricalMemberMemory &&
    memberMemoryQuery.error === null &&
    (memberMemoryQuery.isPending || memberMemoryQuery.data === null);
  const memberMemoryErrored = needsHistoricalMemberMemory && memberMemoryQuery.error !== null;
  const resolvedMemberMemorySteps =
    needsHistoricalMemberMemory &&
    memberMemoryQuery.data !== null &&
    memberMemoryQuery.data.discussionHistory === undefined
      ? memberMemoryQuery.data.steps
      : props.steps;
  const resolvedMemberMemoryThreads =
    memberMemoryQuery.data?.discussionHistory?.memberMemoryThreads;
  const memberMemoryEligibility = supportsDiscussionMemberFork
    ? resolveDiscussionMemberMemoryEligibility(props.discussionInput, resolvedMemberMemorySteps, {
        throughTurn: props.request.turn,
        memberMemoryThreads: resolvedMemberMemoryThreads,
        discussionHistory: props.discussionHistory,
      })
    : null;
  const selectedMember =
    selectedMemberIndex !== null ? props.members[selectedMemberIndex] : undefined;
  const selectedMemberEligibility =
    selectedMemberIndex !== null
      ? (memberMemoryEligibility?.get(selectedMemberIndex) ?? null)
      : null;
  const selectedMemberMemoryState: "eligible" | "ineligible" | "loading" | "error" =
    !supportsDiscussionMemberFork || selectedMember === undefined
      ? "ineligible"
      : selectedMemberEligibility?.eligible === true
        ? "eligible"
        : memberMemoryPending
          ? "loading"
          : memberMemoryErrored
            ? "error"
            : "ineligible";
  const wantsInheritMemberMemory = inheritMemberMemoryOverride !== false;
  const memberMemoryBlocksSubmit =
    mode === "new" &&
    selectedMember !== undefined &&
    wantsInheritMemberMemory &&
    (selectedMemberMemoryState === "loading" || selectedMemberMemoryState === "error");
  const canToggleInheritMemberMemory =
    supportsDiscussionMemberFork &&
    selectedMember !== undefined &&
    (selectedMemberMemoryState === "eligible" || selectedMemberMemoryState === "error");
  const canInheritSelectedMemberMemory =
    supportsDiscussionMemberFork &&
    selectedMember !== undefined &&
    selectedMemberMemoryState === "eligible";
  const effectiveInheritMemberMemory = canInheritSelectedMemberMemory
    ? (inheritMemberMemoryOverride ?? true)
    : false;
  const inheritMemoryCheckboxChecked = canToggleInheritMemberMemory
    ? (inheritMemberMemoryOverride ?? true)
    : false;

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
            markPendingLinkRetryDirty();
            setCustomSelection({
              instanceId: customSelection.instanceId,
              model: customSelection.model,
              ...(nextOptions && nextOptions.length > 0 ? { options: nextOptions } : {}),
            });
          },
        }
      : null;

  const handleModeChange = (nextMode: DiscussionImplementationMode) => {
    if (nextMode === mode) return;
    if (nextMode === "continue" && continueCandidates.length === 0) return;
    setMode(nextMode);
    setError(null);
    if (nextMode === "continue") {
      setFrozenSubmitAttempt(null);
      setPendingLinkRetry(null);
      setUseSwarm(false);
      if (selectedContinueCandidate === null && !requestedContinueMissing) {
        setSelectedContinueThreadId(
          defaultContinueTarget?.link.threadId ?? continueCandidates.at(-1)?.link.threadId ?? null,
        );
      }
    } else {
      markPendingLinkRetryDirty();
    }
    if (!briefTouched) {
      const nextBriefState = formatDiscussionImplementationInitialBrief({
        mode: nextMode,
        defaultNewInstruction,
        defaultContinueInstruction,
        summaryMarkdown: props.request.summaryMarkdown,
        includeSummaryInContinue: Boolean(props.request.resolveStageReviewId),
      });
      setBrief(nextBriefState.brief);
      setSummaryPrepopulated(nextBriefState.includesSummary);
    }
  };

  const handleSelectMember = (memberIndex: number) => {
    if (selectedMemberIndex !== memberIndex) {
      setSelectedMemberIndex(memberIndex);
      markPendingLinkRetryDirty();
    }
    setError(null);
    const member = props.members[memberIndex];
    const provider = member
      ? props.providers.find((item) => item.instanceId === member.instanceId)
      : undefined;
    if (!canUseDiscussionSwarmToggle(provider?.driverKind, mode)) {
      setUseSwarm(false);
    }
  };

  const handleSelectCustomModel = (instanceId: ProviderInstanceId, model: string) => {
    setSelectedMemberIndex(null);
    markPendingLinkRetryDirty();
    setCustomSelection((previous) =>
      previous && previous.instanceId === instanceId && previous.model === model
        ? previous
        : { instanceId, model },
    );
    setError(null);
    const provider = props.providers.find((item) => item.instanceId === instanceId);
    if (!canUseDiscussionSwarmToggle(provider?.driverKind, mode)) {
      setUseSwarm(false);
    }
  };

  const projectDefaultRuntimeMode = resolveProjectSettings(settings, props.projectId).settings
    .defaultRuntimeMode;

  const handleSubmit = async () => {
    if (submitting) return;

    // Replay the exact frozen request + idempotency key if the previous submit ended uncertainly
    // (for example, lost response while the server already armed the stage review) and the user
    // has not edited any form input since then.
    if (frozenSubmitAttempt !== null && canStartDiscussionImplementation) {
      const frozenAttempt = frozenSubmitAttempt;
      setSubmitting(true);
      setError(null);
      const outcome = await dispatchStartDiscussionImplementation({
        environmentId: props.environmentId,
        projectId: props.projectId,
        projectTitle: projectRecord?.title ?? gt`Project`,
        ...frozenAttempt.payload,
        suppressFreshFallbackNotice: frozenAttempt.suppressFreshFallbackNotice,
        router,
        onLinked: props.onLinked,
      });
      setSubmitting(false);
      if (!outcome.ok) {
        if (outcome.threadId !== undefined && outcome.linkError !== undefined) {
          setPendingLinkRetry({
            threadId: outcome.threadId,
            payload: frozenAttempt.payload,
            dirty: false,
          });
        }
        if (!outcome.cancelled && outcome.error) setError(outcome.error);
        return;
      }
      setFrozenSubmitAttempt(null);
      setPendingLinkRetry(null);
      props.onClose();
      return;
    }

    const trimmedBrief = brief.trim();
    if (!trimmedBrief) {
      setError(gt`Enter implementation instructions before dispatching.`);
      return;
    }

    const stageReviewRequest: DiscussionStageReviewRequest | undefined = effectiveStageReviewEnabled
      ? {
          ...(stageName.trim() ? { stage: stageName.trim() } : {}),
          ...(stageFocus.trim() ? { focus: stageFocus.trim() } : {}),
          followUps: stageFollowUps,
          ...(stageAutoSummarize === undefined ? {} : { autoSummarize: stageAutoSummarize }),
          ...(supportsDiscussionStageAutoRevise && stageMaxAutoRevisions > 0
            ? { maxAutoRevisions: stageMaxAutoRevisions }
            : {}),
        }
      : undefined;
    const resolveStageReviewId = props.request.resolveStageReviewId?.trim() || undefined;

    if (mode === "continue") {
      if (!selectedContinueCandidate) {
        setError(gt`The selected implementation thread is no longer active.`);
        return;
      }
      const liveContinueShell = readThreadShell(
        scopeThreadRef(props.environmentId, selectedContinueCandidate.link.threadId),
      );
      const liveWorktreeDetached =
        (liveContinueShell
          ? liveContinueShell.worktreePath
          : selectedContinueCandidate.thread?.worktreePath) === null &&
        (selectedContinueCandidate.link.workspace === "worktree" ||
          (selectedContinueCandidate.link.workspace === undefined &&
            Boolean(
              (liveContinueShell
                ? liveContinueShell.branch
                : selectedContinueCandidate.thread?.branch
              )?.trim(),
            )));
      if (liveWorktreeDetached) {
        setError(gt`The selected implementation thread is no longer active.`);
        return;
      }
      const built = buildDiscussionImplementationPrompt({
        mode: "continue",
        brief: trimmedBrief,
        discussionRef: { environmentId: props.environmentId, runId: props.runId },
        discussionTitle: props.discussionTitle,
        driverKind: null,
        useSwarm: false,
      });
      if (!built.text.trim()) {
        setError(gt`Enter follow-up instructions before sending.`);
        return;
      }
      setSubmitting(true);
      setError(null);
      let outcome;
      if (
        supportsDiscussionStageReview &&
        (stageReviewRequest !== undefined || resolveStageReviewId !== undefined)
      ) {
        if (!canStartDiscussionImplementation) {
          setSubmitting(false);
          setError(gt`This connection cannot change threads or projects.`);
          return;
        }
        const liveShell = liveContinueShell;
        const fallbackModelSelection: ModelSelection | null =
          liveShell?.modelSelection ??
          activeSelection ??
          (props.members[0]
            ? {
                instanceId: props.members[0].instanceId,
                model: props.members[0].model,
              }
            : null);
        if (!fallbackModelSelection) {
          setSubmitting(false);
          setError(gt`Choose an available model to implement with.`);
          return;
        }
        const continueRuntimeMode = liveShell?.runtimeMode ?? projectDefaultRuntimeMode;
        const continueWorkspace: "worktree" | "root" =
          selectedContinueCandidate.thread?.worktreePath === null ? "root" : "worktree";
        const continueTitleSeed =
          selectedContinueCandidate.thread?.title.trim() ||
          selectedContinueCandidate.link.label?.trim() ||
          discussionDisplayTitle(props.discussionTitle) ||
          gt`Implementation`;
        const idempotencyKey = randomUUID();
        const frozenContinueRequest: FrozenDiscussionImplementationRequest = {
          idempotencyKey,
          runId: props.runId,
          discussionTitle: props.discussionTitle,
          turn: props.request.turn,
          titleSeed: continueTitleSeed,
          text: built.text,
          context: undefined,
          modelSelection: fallbackModelSelection,
          runtimeMode: continueRuntimeMode,
          workspace: continueWorkspace,
          baseRef: props.baseRef,
          label: selectedContinueCandidate.link.label,
          member: selectedContinueCandidate.link.member,
          inheritMemberMemory: false,
          useSwarm: false,
          continueThreadId: selectedContinueCandidate.link.threadId,
          ...(stageReviewRequest !== undefined ? { stageReview: stageReviewRequest } : {}),
          ...(resolveStageReviewId !== undefined ? { resolveStageReviewId } : {}),
        };
        let submittedContinueRequest: FrozenDiscussionImplementationRequest | null = null;
        submittedContinueRequest = frozenContinueRequest;
        setFrozenSubmitAttempt({
          payload: frozenContinueRequest,
          suppressFreshFallbackNotice: true,
        });
        outcome = await dispatchStartDiscussionImplementation({
          environmentId: props.environmentId,
          projectId: props.projectId,
          projectTitle: projectRecord?.title ?? gt`Project`,
          ...frozenContinueRequest,
          suppressFreshFallbackNotice: true,
          router,
          onLinked: props.onLinked,
        });
        setSubmitting(false);
        if (!outcome.ok) {
          if (
            outcome.threadId !== undefined &&
            outcome.linkError !== undefined &&
            submittedContinueRequest !== null
          ) {
            setPendingLinkRetry({
              threadId: outcome.threadId,
              payload: submittedContinueRequest,
              dirty: false,
            });
          }
          if (!outcome.cancelled && outcome.error) setError(outcome.error);
          return;
        }
        setFrozenSubmitAttempt(null);
        setPendingLinkRetry(null);
        props.onClose();
        return;
      } else {
        outcome = await dispatchContinueDiscussionImplementation({
          environmentId: props.environmentId,
          projectId: props.projectId,
          runId: props.runId,
          discussionTitle: props.discussionTitle,
          turn: props.request.turn,
          threadId: selectedContinueCandidate.link.threadId,
          isRunning: selectedContinueCandidate.isRunning,
          text: built.text,
          fallbackRuntimeMode: projectDefaultRuntimeMode,
          label: selectedContinueCandidate.link.label,
          member: selectedContinueCandidate.link.member,
          inheritedFrom: selectedContinueCandidate.link.inheritedFrom,
          router,
          onLinked: props.onLinked,
        });
      }
      setSubmitting(false);
      if (!outcome.ok) {
        if (!outcome.cancelled && outcome.error) setError(outcome.error);
        return;
      }
      setFrozenSubmitAttempt(null);
      setPendingLinkRetry(null);
      props.onClose();
      return;
    }

    if (supportsDiscussionMemberFork && pendingLinkRetry !== null && !pendingLinkRetry.dirty) {
      if (!canStartDiscussionImplementation) {
        setError(gt`This connection cannot change threads or projects.`);
        return;
      }
      const frozen = pendingLinkRetry.payload;
      setSubmitting(true);
      setError(null);
      const outcome = await dispatchStartDiscussionImplementation({
        environmentId: props.environmentId,
        projectId: props.projectId,
        projectTitle: projectRecord?.title ?? gt`Project`,
        ...frozen,
        suppressFreshFallbackNotice: true,
        router,
        onLinked: props.onLinked,
      });
      setSubmitting(false);
      if (!outcome.ok) {
        if (outcome.threadId !== undefined && outcome.linkError !== undefined) {
          setPendingLinkRetry({
            threadId: outcome.threadId,
            payload: frozen,
            dirty: false,
          });
        }
        if (!outcome.cancelled && outcome.error) setError(outcome.error);
        return;
      }
      setFrozenSubmitAttempt(null);
      setPendingLinkRetry(null);
      props.onClose();
      return;
    }

    if (memberMemoryBlocksSubmit) {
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
    const { modes: supportedModes, mode: providerCompatibleMode } = resolveCompatibleRuntimeMode(
      projectDefaultRuntimeMode,
      draftSupportedRuntimeModes(
        activeProvider.snapshot.supportedRuntimeModes,
        [activeSelection],
        props.providers.map((item) => item.snapshot),
      ),
    );
    const resolvedRuntimeMode =
      clampManagedRuntimeMode(managedPolicy, providerCompatibleMode, supportedModes) ??
      providerCompatibleMode;
    const denial = runtimeModeDenial(managedPolicy, resolvedRuntimeMode, m);
    if (denial) {
      setError(denial);
      return;
    }
    if (supportsDiscussionMemberFork && !canStartDiscussionImplementation) {
      setError(gt`This connection cannot change threads or projects.`);
      return;
    }
    const workspaceRoot = projectRecord?.workspaceRoot ?? props.gitCwd;
    if (workspace === "worktree" && !supportsDiscussionMemberFork && !workspaceRoot) {
      setError(gt`This project workspace is not available for creating a worktree.`);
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

    const built = buildDiscussionImplementationPrompt({
      mode: "new",
      brief: trimmedBrief,
      summaryMarkdown: summaryPrepopulated ? undefined : props.request.summaryMarkdown,
      discussionRef: { environmentId: props.environmentId, runId: props.runId },
      discussionTitle: props.discussionTitle,
      driverKind: activeProvider.driverKind,
      useSwarm: effectiveUseSwarm,
      handoffReferences: includeHandoffReferences ? handoffReferences : undefined,
    });
    const providerState = getComposerProviderState({
      provider: activeProvider.driverKind,
      model: activeSelection.model,
      models: activeProvider.models,
      modelOptions: activeSelection.options,
      promptInjectionState: getComposerPromptInjectionState(built.text),
    });
    const effectiveModelSelection = createModelSelection(
      activeSelection.instanceId,
      activeSelection.model,
      providerState.modelOptionsForDispatch,
    );
    const outgoingText = formatOutgoingPrompt({
      provider: activeProvider.driverKind,
      model: activeSelection.model,
      models: activeProvider.models,
      effort: providerState.promptEffort,
      text: built.text,
    });
    const linkLabel =
      selectedMember?.name ?? modelDisplayName(activeSelection, props.providers, props.options);
    const titleSeed =
      discussionDisplayTitle(props.discussionTitle) ||
      trimmedBrief.split(/\r?\n/, 1)[0]?.slice(0, 80) ||
      gt`Implementation`;

    setSubmitting(true);
    setError(null);
    let outcome;
    let submittedRequest: FrozenDiscussionImplementationRequest | null = null;
    const resolvedExpectedStartOid = startPoint.expectedStartOid;
    const effectiveBaseRef = workspace === "worktree" ? startPoint.branch : props.baseRef;
    const legacyBaseRef =
      workspace === "worktree" ? (resolvedExpectedStartOid ?? null) : props.baseRef;
    if (supportsDiscussionMemberFork) {
      const idempotencyKey = randomUUID();
      submittedRequest = {
        idempotencyKey,
        runId: props.runId,
        discussionTitle: props.discussionTitle,
        turn: props.request.turn,
        titleSeed,
        text: outgoingText,
        context: built.context,
        modelSelection: effectiveModelSelection,
        runtimeMode: resolvedRuntimeMode,
        workspace,
        baseRef: effectiveBaseRef,
        ...(resolvedExpectedStartOid !== undefined
          ? { expectedStartOid: resolvedExpectedStartOid }
          : {}),
        label: linkLabel,
        member: selectedMemberIndex !== null ? selectedMemberIndex : undefined,
        inheritMemberMemory: effectiveInheritMemberMemory,
        useSwarm: effectiveUseSwarm,
        ...(stageReviewRequest !== undefined ? { stageReview: stageReviewRequest } : {}),
        ...(resolveStageReviewId !== undefined ? { resolveStageReviewId } : {}),
      };
      setFrozenSubmitAttempt({
        payload: submittedRequest,
        suppressFreshFallbackNotice: false,
      });
      outcome = await dispatchStartDiscussionImplementation({
        environmentId: props.environmentId,
        projectId: props.projectId,
        projectTitle: projectRecord?.title ?? gt`Project`,
        ...submittedRequest,
        suppressFreshFallbackNotice: false,
        router,
        onLinked: props.onLinked,
      });
    } else {
      outcome = await dispatchNewDiscussionImplementation({
        environmentId: props.environmentId,
        projectId: props.projectId,
        projectTitle: projectRecord?.title ?? gt`Project`,
        projectWorkspaceRoot: workspaceRoot ?? "",
        baseRef: legacyBaseRef,
        ...(resolvedExpectedStartOid !== undefined
          ? { expectedStartOid: resolvedExpectedStartOid }
          : {}),
        runId: props.runId,
        discussionTitle: props.discussionTitle,
        turn: props.request.turn,
        titleSeed,
        text: outgoingText,
        context: built.context,
        modelSelection: effectiveModelSelection,
        runtimeMode: resolvedRuntimeMode,
        workspace,
        label: linkLabel,
        member: selectedMemberIndex !== null ? selectedMemberIndex : undefined,
        router,
        onLinked: props.onLinked,
      });
    }
    setSubmitting(false);
    if (!outcome.ok) {
      if (
        submittedRequest !== null &&
        outcome.threadId !== undefined &&
        outcome.linkError !== undefined
      ) {
        setPendingLinkRetry({
          threadId: outcome.threadId,
          payload: submittedRequest,
          dirty: false,
        });
      }
      if (!outcome.cancelled && outcome.error) setError(outcome.error);
      return;
    }
    setFrozenSubmitAttempt(null);
    setPendingLinkRetry(null);
    props.onClose();
  };

  const singleContinueCandidate =
    continueCandidates.length === 1 && !isContinueTargetStale ? continueCandidates[0]! : null;
  const singleContinueLabel = singleContinueCandidate
    ? singleContinueCandidate.thread?.title.trim() ||
      singleContinueCandidate.link.label ||
      gt`Implementation`
    : gt`Implementation`;
  const otherModelLabel =
    selectedMemberIndex === null && customSelection
      ? modelDisplayName(customSelection, props.providers, props.options)
      : gt`Other model…`;
  const isLinkRetryReady = mode === "new" && pendingLinkRetry !== null && !pendingLinkRetry.dirty;
  const confirmLabel =
    mode === "continue"
      ? selectedContinueCandidate?.isRunning
        ? gt`Queue revisions`
        : gt`Send revisions`
      : isLinkRetryReady
        ? gt`Retry`
        : gt`Start implementation`;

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
            {mode === "continue" ? (
              <T>Send revisions to implementation</T>
            ) : (
              <T>Implement from discussion</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {mode === "continue" ? (
              <T>
                Send follow-up revisions to a linked implementation thread or start a fresh one.
              </T>
            ) : (
              <T>Launch an implementation thread with context from this discussion.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {showTargetSection ? (
              <div className="grid gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Target</T>
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant={mode === "continue" ? "secondary" : "outline"}
                    disabled={
                      submitting || (mode !== "continue" && continueCandidates.length === 0)
                    }
                    aria-pressed={mode === "continue"}
                    onClick={() => handleModeChange("continue")}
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
                    variant={mode === "new" ? "secondary" : "outline"}
                    disabled={submitting}
                    aria-pressed={mode === "new"}
                    onClick={() => handleModeChange("new")}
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
                        markPendingLinkRetryDirty();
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
                          <SelectItem key={candidate.link.threadId} value={candidate.link.threadId}>
                            {display}
                          </SelectItem>
                        );
                      })}
                    </SelectPopup>
                  </Select>
                ) : null}
                {mode === "continue" && selectedContinueCandidate?.isRunning ? (
                  <p
                    role="status"
                    className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-muted/35 px-2.5 py-1.5 text-xs text-muted-foreground"
                  >
                    <Clock3Icon className="size-3.5 shrink-0 text-info" aria-hidden />
                    <span>
                      <T>
                        This thread is running now. Your message will queue behind the current turn.
                      </T>
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}

            {mode === "new" ? (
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
                          title={[member.name, account.tag ? account.fullLabel : null, modelName]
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
                        model={selectedMemberIndex === null ? (customSelection?.model ?? "") : ""}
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
                          markPendingLinkRetryDirty();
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
                          markPendingLinkRetryDirty();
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
                          markPendingLinkRetryDirty();
                        }}
                      />
                      <span className="inline-flex items-center gap-1 font-mono text-xs">
                        <UsersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                        /swarm
                      </span>
                    </label>
                  ) : null}
                </div>

                {handoffReferences.length > 0 ? (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <Checkbox
                      checked={includeHandoffReferences}
                      disabled={submitting}
                      onCheckedChange={(checked) => {
                        setIncludeHandoffReferences(checked === true);
                        markPendingLinkRetryDirty();
                      }}
                    />
                    <T>Include handoff references</T>
                  </label>
                ) : null}
                {workspace === "worktree" ? (
                  <div className="grid gap-2">
                    <DiscussionStartBranchSelector
                      environmentId={props.environmentId}
                      gitCwd={props.gitCwd}
                      value={startPoint.branch}
                      disabled={submitting}
                      onValueChange={(next) => {
                        startPoint.selectBranch(next);
                        markPendingLinkRetryDirty();
                        if (error) setError(null);
                      }}
                    />
                    <DiscussionStartPointPreview startPoint={startPoint} />
                  </div>
                ) : null}

                {supportsDiscussionMemberFork ? (
                  <div className="grid gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
                    <label
                      className={cn(
                        "flex items-center gap-2 text-xs font-medium text-foreground",
                        submitting || !canToggleInheritMemberMemory
                          ? "cursor-not-allowed text-muted-foreground"
                          : "cursor-pointer",
                      )}
                    >
                      <Checkbox
                        checked={inheritMemoryCheckboxChecked}
                        disabled={submitting || !canToggleInheritMemberMemory}
                        onCheckedChange={(checked) => {
                          setInheritMemberMemoryOverride(checked === true);
                          markPendingLinkRetryDirty();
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
                      ) : selectedMemberMemoryState === "loading" ? (
                        <T>Checking discussion memory…</T>
                      ) : selectedMemberMemoryState === "error" && wantsInheritMemberMemory ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5 text-destructive">
                          <span>
                            <T>Could not verify discussion memory for this round.</T>
                          </span>
                          <Button
                            size="xs"
                            variant="ghost-muted"
                            disabled={submitting}
                            onClick={() => memberMemoryQuery.refresh()}
                          >
                            <T>Retry</T>
                          </Button>
                        </span>
                      ) : selectedMemberMemoryState === "ineligible" ? (
                        <T>
                          <Var>{selectedMember.name}</Var> hasn't completed a public reply yet, so
                          this will start fresh.
                        </T>
                      ) : effectiveInheritMemberMemory ? (
                        <T>
                          Carries <Var>{selectedMember.name}</Var>'s public discussion context into
                          a writable thread (private chats excluded). Public rounds stay readable
                          via{" "}
                          <code className="font-mono">
                            <Var>{"t3_discussion_read"}</Var>
                          </code>
                          .
                        </T>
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

            {supportsDiscussionStageReview ? (
              <div
                data-discussion-stage-review-section="true"
                className="grid gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5"
              >
                <div className="grid gap-1">
                  <label
                    className={cn(
                      "flex items-center gap-2 text-xs font-medium text-foreground",
                      submitting || hasBlockingStageReview || isContinueTargetStale
                        ? "cursor-not-allowed text-muted-foreground"
                        : "cursor-pointer",
                    )}
                  >
                    <Checkbox
                      checked={effectiveStageReviewEnabled}
                      disabled={submitting || hasBlockingStageReview || isContinueTargetStale}
                      onCheckedChange={(checked) => {
                        setStageReviewEnabled(checked === true);
                        markPendingLinkRetryDirty();
                        if (error) setError(null);
                      }}
                    />
                    <span className="min-w-0 truncate">
                      <T>Auto-review in discussion when done</T>
                    </span>
                  </label>
                  <p className="ps-6 text-2xs leading-relaxed text-muted-foreground">
                    {hasBlockingStageReview ? (
                      <T>Another automatic stage review is already active in this discussion.</T>
                    ) : effectiveStageReviewEnabled &&
                      supportsDiscussionStageAutoRevise &&
                      stageMaxAutoRevisions > 0 ? (
                      <T>
                        Freezes the completed snapshot and sends the stage report back to this
                        discussion for review. Clear blockers auto-revise up to the limit below.
                      </T>
                    ) : (
                      <T>
                        Freezes the completed snapshot and sends the stage report back to this
                        discussion for review. You confirm before sending revisions.
                      </T>
                    )}
                  </p>
                </div>

                {effectiveStageReviewEnabled ? (
                  <div className="grid gap-2.5 border-t border-border/50 pt-2.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <div className="grid gap-1">
                        <label
                          htmlFor="discussion-stage-review-stage"
                          className="text-2xs font-medium text-muted-foreground"
                        >
                          <T>Stage name</T>
                        </label>
                        <Input
                          id="discussion-stage-review-stage"
                          size="compact"
                          dir="auto"
                          maxLength={80}
                          disabled={submitting}
                          value={stageName}
                          placeholder={gt`Phase 1`}
                          onChange={(event) => {
                            setStageName(event.target.value);
                            markPendingLinkRetryDirty();
                          }}
                        />
                      </div>
                      <div className="grid gap-1">
                        <label
                          htmlFor="discussion-stage-review-focus"
                          className="text-2xs font-medium text-muted-foreground"
                        >
                          <T>Review focus (optional)</T>
                        </label>
                        <Input
                          id="discussion-stage-review-focus"
                          size="compact"
                          dir="auto"
                          maxLength={400}
                          disabled={submitting}
                          value={stageFocus}
                          placeholder={gt`Visual layout, edge cases, regressions…`}
                          onChange={(event) => {
                            setStageFocus(event.target.value);
                            markPendingLinkRetryDirty();
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-2xs font-medium text-muted-foreground">
                        <T>Discussion follow-ups</T>
                      </span>
                      <div
                        role="group"
                        aria-label={gt`Discussion follow-ups`}
                        className="inline-flex items-center rounded-lg bg-muted/50 p-0.5 text-xs"
                      >
                        {stageFollowUpOptions.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            disabled={submitting}
                            aria-pressed={stageFollowUps === preset}
                            onClick={() => {
                              setStageFollowUps(preset);
                              markPendingLinkRetryDirty();
                            }}
                            className={cn(
                              "inline-flex h-6 cursor-pointer items-center rounded-md px-2.5 text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                              stageFollowUps === preset
                                ? "bg-background font-medium text-foreground shadow-xs"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {preset === 0 ? <T>Single pass</T> : gt`${{ count: preset }} rounds`}
                          </button>
                        ))}
                      </div>
                    </div>

                    {supportsDiscussionStageAutoRevise ? (
                      <div className="grid gap-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Max auto-revisions</T>
                          </span>
                          <div
                            role="group"
                            aria-label={gt`Max auto-revisions`}
                            className="inline-flex items-center rounded-lg bg-muted/50 p-0.5 text-xs"
                          >
                            {STAGE_REVIEW_MAX_AUTO_REVISIONS_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                disabled={submitting}
                                aria-pressed={stageMaxAutoRevisions === preset}
                                onClick={() => {
                                  setStageMaxAutoRevisions(preset);
                                  markPendingLinkRetryDirty();
                                }}
                                className={cn(
                                  "inline-flex h-6 cursor-pointer items-center rounded-md px-2.5 text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                                  stageMaxAutoRevisions === preset
                                    ? "bg-background font-medium text-foreground shadow-xs"
                                    : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {preset === 0 ? (
                                  <T>Off</T>
                                ) : preset === 1 ? (
                                  <T>1 time</T>
                                ) : (
                                  gt`${{ count: preset }} times`
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                        {stageMaxAutoRevisions > 0 ? (
                          <p className="text-2xs leading-relaxed text-muted-foreground">
                            <T>
                              Automatically sends clear blockers back to the implementation thread
                              with additional model calls and code edits. Stops on pass,
                              disagreement, or limit; you still confirm before accepting.
                            </T>
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {targetUsesRootWorkspace ? (
                      <p className="flex items-start gap-1.5 text-2xs leading-relaxed text-warning">
                        <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                        <span>
                          <T>
                            Current workspace requires a clean commit before auto-review.
                            Uncommitted local edits will fall back to manual review.
                          </T>
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="grid gap-1.5">
              <label
                htmlFor="discussion-implement-brief"
                className="text-xs font-medium text-muted-foreground"
              >
                <T>Brief</T>
              </label>
              <Textarea
                id="discussion-implement-brief"
                dir="auto"
                rows={6}
                disabled={submitting}
                value={brief}
                placeholder={
                  mode === "continue"
                    ? gt`Describe the revisions to send…`
                    : gt`Describe what to implement…`
                }
                onChange={(event) => {
                  setBrief(event.target.value);
                  setBriefTouched(true);
                  markPendingLinkRetryDirty();
                  if (error) setError(null);
                }}
              />
              <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <InfoIcon className="size-3 shrink-0" aria-hidden />
                <span>
                  {mode === "new" ? (
                    <T>
                      Public discussion is linked via{" "}
                      <code className="font-mono">
                        <Var>{"t3_discussion_read"}</Var>
                      </code>{" "}
                      (private chats excluded).
                    </T>
                  ) : (
                    <T>
                      Sends a delta follow-up to the existing thread (public discussion stays
                      readable via{" "}
                      <code className="font-mono">
                        <Var>{"t3_discussion_read"}</Var>
                      </code>
                      ).
                    </T>
                  )}
                </span>
              </p>
            </div>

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
          {pendingLinkRetry !== null ? (
            <Button
              variant="outline"
              disabled={submitting}
              onClick={() => {
                const targetThreadId = pendingLinkRetry.threadId;
                setFrozenSubmitAttempt(null);
                setPendingLinkRetry(null);
                void router.navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    scopeThreadRef(props.environmentId, targetThreadId),
                  ),
                  search: {},
                });
                props.onClose();
              }}
            >
              <T>Open thread</T>
            </Button>
          ) : null}
          <Button
            disabled={
              submitting ||
              !brief.trim() ||
              isContinueTargetStale ||
              startPointBlocksSubmit ||
              memberMemoryBlocksSubmit
            }
            onClick={() => void handleSubmit()}
          >
            {submitting ? gt`Dispatching…` : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
