import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  AuthOrchestrationOperateScope,
  resolveEnvironmentMachineKind,
  type DiscussionInput,
  type EditorId,
  type EnvironmentId,
  type ModelSelection,
  type ProjectScript,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  type WorkflowStep,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  LockKeyholeIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  Minimize2Icon,
  PlusIcon,
} from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useQuietThreadProjection, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "../ProjectScriptsControl";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { hasAvailableCompactionProvider } from "./compaction.logic";
import {
  ComposerEffortColumn,
  ComposerModelTraitsFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import {
  discussionActiveMemberSummaries,
  discussionBranchSummaries,
  discussionCompactableMembers,
  discussionOutlineTurns,
  discussionPendingDecisions,
  discussionPublicBackground,
  discussionRunningScopes,
  isDiscussionDecisionInDraft,
  type DiscussionActiveMemberSummary,
  type DiscussionJumpTarget,
  type DiscussionMemberSummary,
  type DiscussionPendingDecision,
  type DiscussionTimeline,
} from "./discussion.logic";
import type { Audience } from "./DiscussionShare";
import { DiscussionTimelineNav } from "./DiscussionTimelineNav";
import { OpenInPicker } from "./OpenInPicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import type { TraitsSelectionInput } from "./TraitsPicker";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./threadDetailsPanelStyles";

export interface DiscussionWorkspaceHostProps {
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly showOpenInPicker: boolean;
  readonly openInShortcutEnabled: boolean;
  readonly activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  readonly preferredScriptId: string | null;
  readonly onRunProjectScript: (script: ProjectScript) => void;
  readonly onAddProjectScript: ComponentProps<typeof ProjectScriptsControl>["onAddScript"];
  readonly onUpdateProjectScript: ComponentProps<typeof ProjectScriptsControl>["onUpdateScript"];
  readonly onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
}

export interface DiscussionRoomSidebarProps {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  readonly baseRef: string | null;
  readonly workspace: DiscussionWorkspaceHostProps | null;
  readonly members: DiscussionInput["participants"];
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly pickerOptions?:
    | ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>
    | undefined;
  readonly effortDisplay?: EffortDisplay | undefined;
  readonly timeline: DiscussionTimeline;
  readonly steps?: ReadonlyArray<WorkflowStep> | undefined;
  readonly activeTurn?: number | null | undefined;
  readonly onJumpToTarget?: ((target: DiscussionJumpTarget) => void) | undefined;
  readonly runActive: boolean;
  readonly canEditModels: boolean;
  readonly audience: Audience;
  readonly onViewAudience: (audience: Audience) => void;
  readonly onMemberModelChange?: ((index: number, model: string) => void) | undefined;
  readonly onMemberModelOptionsChange?:
    | ((index: number, options: ModelSelection["options"]) => void)
    | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly onChooseMembers?: (() => void) | undefined;
  readonly onCompactMember?: ((member: DiscussionMemberSummary) => void) | undefined;
  readonly onCompactAllMembers?:
    | ((members: ReadonlyArray<DiscussionActiveMemberSummary>) => void)
    | undefined;
  readonly compactingMemberIndices?: ReadonlySet<number> | undefined;
  readonly isDiscussionRunning?: boolean | undefined;
  readonly draftPrompt?: string | undefined;
  readonly onUseDecision?: ((decision: DiscussionPendingDecision) => void) | undefined;
  readonly onBackToAllThreads: () => void;
  readonly onEndDiscussion?: (() => void) | undefined;
  readonly endingDiscussion?: boolean | undefined;
  readonly onCloseMobile?: (() => void) | undefined;
  readonly loading?: boolean | undefined;
}

function hasActiveThreadRun(runs: ReadonlyArray<{ readonly status: string }> | undefined): boolean {
  return (
    runs?.some(
      (run) =>
        run.status === "preparing" ||
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running",
    ) ?? false
  );
}

const anyDiscussionMemberThreadRunningAtom = Atom.family((refsKey: string) => {
  const refs = refsKey
    ? refsKey
        .split("\n")
        .map((key) => parseThreadKey(key))
        .filter((ref): ref is ScopedThreadRef => ref !== null)
    : [];
  return Atom.make((get) =>
    refs.some((ref) =>
      hasActiveThreadRun(get(environmentThreadDetails.quietThreadAtom(ref))?.projection.runs),
    ),
  ).pipe(Atom.withLabel(`web-discussion-member-running:${refsKey}`));
});

function CompactAllMembersAction({
  members,
  providers,
  isDiscussionRunning,
  isCompactingAny,
  onCompactAllMembers,
}: {
  readonly members: ReadonlyArray<DiscussionActiveMemberSummary>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly isDiscussionRunning: boolean;
  readonly isCompactingAny: boolean;
  readonly onCompactAllMembers: (members: ReadonlyArray<DiscussionActiveMemberSummary>) => void;
}) {
  const gt = useGT();
  const memberEnvironments = members.flatMap((member) =>
    member.threadRef ? [{ environmentId: member.threadRef.environmentId }] : [],
  );
  const memberThreadRefsKey = members
    .flatMap((member) =>
      member.threadRef
        ? [threadKey(scopeThreadRef(member.threadRef.environmentId, member.threadRef.threadId))]
        : [],
    )
    .join("\n");
  const operableEnvironments = useEnvironmentsWithScope(
    memberEnvironments,
    AuthOrchestrationOperateScope,
  );
  const anyMemberThreadRunning = useAtomValue(
    anyDiscussionMemberThreadRunningAtom(memberThreadRefsKey),
  );
  const compactableMembers = discussionCompactableMembers({
    members,
    providers,
    operableEnvironments,
  });
  if (compactableMembers.length === 0) return null;
  const anyMemberRunning =
    isDiscussionRunning ||
    anyMemberThreadRunning ||
    members.some((member) => member.status === "running");
  const disabled = isCompactingAny || anyMemberRunning;

  return (
    <SharedTooltipTrigger
      render={
        <span className="inline-flex">
          <ThreadDetailsControl
            size="icon-xs"
            variant="ghost"
            part="icon"
            tone={isCompactingAny ? "primary" : "muted"}
            disabled={disabled}
            aria-busy={isCompactingAny || undefined}
            aria-label={gt`Compact all members`}
            onClick={() => onCompactAllMembers(compactableMembers)}
          >
            <Minimize2Icon className="size-3.5" aria-hidden />
          </ThreadDetailsControl>
        </span>
      }
      label={
        isCompactingAny
          ? gt`Compacting context…`
          : anyMemberRunning
            ? gt`Wait for running members to finish before compacting`
            : gt`Compact all members`
      }
      side="right"
    />
  );
}

function DiscussionMemberRow({
  environmentId,
  gitCwd,
  member,
  selection,
  provider,
  providers,
  pickerOptions,
  modelLabel,
  effortDisplay,
  canEditModels,
  pickerOpen,
  onPickerOpenChange,
  onMemberModelChange,
  onMemberModelOptionsChange,
  onOpenProviderSetup,
  isPrivateActive,
  isInActiveBranch,
  isCompacting,
  isCompactingAny,
  onPrivateChat,
  onCompactMember,
}: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  readonly member: DiscussionActiveMemberSummary;
  readonly selection: ModelSelection;
  readonly provider: ProviderInstanceEntry | undefined;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly pickerOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly modelLabel: string;
  readonly effortDisplay: EffortDisplay;
  readonly canEditModels: boolean;
  readonly pickerOpen: boolean;
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly onMemberModelChange?: ((model: string) => void) | undefined;
  readonly onMemberModelOptionsChange?: ((options: ModelSelection["options"]) => void) | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly isPrivateActive: boolean;
  readonly isInActiveBranch: boolean;
  readonly isCompacting: boolean;
  readonly isCompactingAny: boolean;
  readonly onPrivateChat: () => void;
  readonly onCompactMember?: ((member: DiscussionMemberSummary) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const rowRef = useRef<HTMLLIElement | null>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  if (pickerOpen && tooltipOpen) {
    setTooltipOpen(false);
  }
  const scopedRef = member.threadRef
    ? scopeThreadRef(member.threadRef.environmentId, member.threadRef.threadId)
    : null;
  const canOperateMember = useEnvironmentScope(
    member.threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const projection = useQuietThreadProjection(scopedRef)?.projection ?? null;
  const visibleTurnItems = useQuietThreadVisibleTurnItems(scopedRef);
  const supportsCompaction =
    provider !== undefined &&
    hasAvailableCompactionProvider({
      providers,
      driverKind: provider.driverKind,
      instanceId: member.instanceId,
      lockedInstanceId: member.instanceId,
    });
  const threadRunning = member.status === "running" || hasActiveThreadRun(projection?.runs);
  const activeProviderThreadId = projection?.thread.activeProviderThreadId ?? null;
  const activeProviderThread =
    projection?.providerThreads.find((thread) => thread.id === activeProviderThreadId) ?? null;
  const liveUsage = projection
    ? latestProviderTurnTokenUsage(
        keptProviderTurns(projection).filter(
          (turn) => turn.providerThreadId === activeProviderThreadId,
        ),
        projection,
        activeProviderThread,
      )
    : null;
  const contextWindow = projection
    ? deriveLatestContextWindowSnapshot(visibleTurnItems, liveUsage, activeProviderThread)
    : null;
  const usedPercent =
    contextWindow &&
    contextWindow.maxTokens != null &&
    contextWindow.maxTokens > 0 &&
    contextWindow.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : null;
  const usedTokensLabel = contextWindow
    ? formatContextWindowTokens(contextWindow.usedTokens, locale)
    : null;
  const maxTokensLabel =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? formatContextWindowTokens(contextWindow.maxTokens, locale)
      : null;
  const contextBadge = usedPercent !== null ? `${usedPercent}%` : usedTokensLabel;
  const branch = projection?.thread.branch ?? null;
  const displayBranch = branch && !/^discussion-[a-f0-9]+$/i.test(branch) ? branch : null;
  const worktreeName =
    projection?.thread.worktreePath?.split(/[\\/]/).filter(Boolean).at(-1) ?? null;
  const isForkedThread = projection?.thread.lineage?.relationshipToParent === "fork";
  const showBranchInheritance = isInActiveBranch && member.hasScopedThread && projection !== null;

  const memberTraits: TraitsSelectionInput | null = provider
    ? {
        provider: provider.driverKind,
        instanceId: provider.instanceId,
        models: provider.snapshot.models,
        model: selection.model,
        modelOptions: selection.options,
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (nextOptions) => onMemberModelOptionsChange?.(nextOptions),
      }
    : null;
  const effort = describeComposerEffort(memberTraits, effortDisplay, "xs", m);
  const canEditMember = canEditModels && provider !== undefined;

  const statusText =
    member.status === "running"
      ? gt({ context: "discussion member status" })`Replying`
      : member.status === "failed"
        ? gt({ context: "discussion member status" })`Failed`
        : member.status === "completed"
          ? gt({ context: "discussion member status" })`Done`
          : gt({ context: "discussion member status" })`Ready`;

  return (
    <li ref={rowRef} className="group flex min-w-0 items-center gap-0.5 rounded-lg">
      <ProviderModelPicker
        environmentId={environmentId}
        workspaceCwd={gitCwd}
        activeInstanceId={member.instanceId}
        model={selection.model}
        instanceEntries={provider ? [provider] : []}
        modelOptionsByInstance={pickerOptions}
        lockedProvider={null}
        hideProviderSidebar
        open={pickerOpen}
        onOpenChange={(nextOpen) => {
          if (nextOpen) setTooltipOpen(false);
          onPickerOpenChange(nextOpen);
        }}
        disabled={!canEditMember}
        onInstanceModelChange={(_, nextModel) => onMemberModelChange?.(nextModel)}
        {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
        popupSide="right"
        popupAlign="start"
        popupSideOffset={8}
        popupAnchor={rowRef}
        effortColumn={<ComposerEffortColumn traits={memberTraits} />}
        footer={<ComposerModelTraitsFooter traits={memberTraits} />}
        trigger={
          <Tooltip
            open={pickerOpen ? false : tooltipOpen}
            onOpenChange={(next) => setTooltipOpen(pickerOpen ? false : next)}
          >
            <TooltipTrigger
              delay={200}
              render={
                <PopoverTrigger
                  render={
                    <ThreadDetailsControl
                      part="row"
                      multiline
                      tone={pickerOpen ? "primary" : "default"}
                      disabled={!canEditMember}
                      aria-label={gt`Change model for ${{ name: member.name }}`}
                      className="min-w-0 flex-1"
                    />
                  }
                />
              }
            >
              <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
                {provider ? (
                  <ProviderInstanceIcon
                    {...provider}
                    className="size-4"
                    iconClassName="size-4 shrink-0"
                  />
                ) : (
                  <MessagesSquareIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                )}
                <span
                  className={cn(
                    "absolute -right-1 -bottom-1 size-2 rounded-full border-2 border-sidebar",
                    member.status === "running"
                      ? "bg-info"
                      : member.status === "failed"
                        ? "bg-destructive"
                        : member.status === "completed"
                          ? "bg-success"
                          : "bg-muted-foreground/45",
                  )}
                  aria-hidden="true"
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate font-medium leading-4 text-foreground/85">
                    {member.name}
                  </span>
                  {contextBadge ? (
                    <span className="ms-auto shrink-0 text-2xs font-normal tabular-nums text-muted-foreground">
                      {contextBadge}
                    </span>
                  ) : null}
                </span>
                <span className="flex w-full min-w-0 items-center gap-1 text-2xs font-normal leading-3.5 text-muted-foreground">
                  <span className="min-w-0 truncate">{modelLabel}</span>
                  {effort.suffix ? (
                    <span
                      data-member-effort=""
                      className="inline-flex shrink-0 items-center gap-1 text-2xs [&_[data-composer-secondary-trait]]:text-2xs"
                    >
                      <span aria-hidden>·</span>
                      {effort.suffix}
                    </span>
                  ) : null}
                  {showBranchInheritance ? (
                    <span className="inline-flex shrink-0 items-center gap-0.5">
                      <span aria-hidden>·</span>
                      {isForkedThread ? (
                        <GitBranchIcon className="size-2.5 shrink-0" aria-hidden />
                      ) : null}
                      <span>
                        {isForkedThread
                          ? gt({ context: "discussion branch inheritance badge" })`Fork`
                          : gt({ context: "discussion branch inheritance badge" })`Standalone`}
                      </span>
                    </span>
                  ) : null}
                  {displayBranch ? (
                    <span className="inline-flex min-w-0 shrink items-center gap-0.5 truncate">
                      <span aria-hidden>·</span>
                      <GitBranchIcon className="size-2.5 shrink-0" aria-hidden />
                      <span className="truncate">{displayBranch}</span>
                    </span>
                  ) : null}
                </span>
              </span>
            </TooltipTrigger>
            <TooltipPopup anchor={rowRef} side="right" sideOffset={8}>
              <div className="flex max-w-60 flex-col gap-0.5 text-xs">
                <span className="font-medium text-foreground">{member.name}</span>
                <span className="text-muted-foreground">
                  {[modelLabel, effort.detail, statusText].filter(Boolean).join(" · ")}
                </span>
                {contextWindow ? (
                  <span className="text-muted-foreground">
                    {usedPercent !== null && maxTokensLabel && usedTokensLabel
                      ? gt`Context: ${{ percent: usedPercent }}% (${{ used: usedTokensLabel }} / ${{ max: maxTokensLabel }})`
                      : usedTokensLabel
                        ? gt`Context: ${{ used: usedTokensLabel }} tokens`
                        : null}
                  </span>
                ) : null}
                {projection ? (
                  <span className="text-muted-foreground">
                    {isForkedThread
                      ? gt`Context inheritance: Native fork (reuses prior memory)`
                      : gt`Context inheritance: Standalone context`}
                  </span>
                ) : null}
                {branch ? (
                  <span className="text-muted-foreground">{gt`Branch: ${{ branch }}`}</span>
                ) : worktreeName ? (
                  <span className="text-muted-foreground">
                    {gt`Worktree: ${{ worktree: worktreeName }}`}
                  </span>
                ) : null}
                {canEditMember ? (
                  <span className="text-muted-foreground">
                    <T>Click to change model</T>
                  </span>
                ) : null}
              </div>
            </TooltipPopup>
          </Tooltip>
        }
      />

      <div className="flex shrink-0 items-center gap-0.5 pe-1">
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              tone={isPrivateActive ? "primary" : "muted"}
              aria-label={gt`Private chat with ${{ name: member.name }}`}
              aria-pressed={isPrivateActive}
              onClick={onPrivateChat}
            />
          }
          label={gt`Private chat with ${{ name: member.name }}`}
          side="right"
        >
          <LockKeyholeIcon className="size-3.5" aria-hidden />
        </SharedTooltipTrigger>

        {scopedRef && supportsCompaction && onCompactMember ? (
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone={isCompacting ? "primary" : "muted"}
                  disabled={!canOperateMember || threadRunning || isCompacting || isCompactingAny}
                  aria-busy={isCompacting || undefined}
                  aria-label={gt`Compact context for ${{ name: member.name }}`}
                  onClick={() => onCompactMember(member)}
                >
                  <Minimize2Icon className="size-3.5" aria-hidden />
                </ThreadDetailsControl>
              </span>
            }
            label={
              isCompacting || isCompactingAny
                ? gt`Compacting context…`
                : threadRunning
                  ? gt`Wait for ${{ name: member.name }} to finish before compacting`
                  : !canOperateMember
                    ? gt`This connection cannot change threads.`
                    : gt`Compact context for ${{ name: member.name }}`
            }
            side="right"
          />
        ) : null}

        {scopedRef ? (
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                tone="muted"
                aria-label={gt`Open thread for ${{ name: member.name }}`}
                render={
                  <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(scopedRef)} />
                }
              >
                <ArrowUpRightIcon className="size-3.5" aria-hidden />
              </ThreadDetailsControl>
            }
            label={gt`Open member thread`}
            side="right"
          />
        ) : null}
      </div>
    </li>
  );
}

function NewSideChatPopover({
  members,
  providers,
  onSelectAudience,
  onCloseMobile,
}: {
  readonly members: DiscussionInput["participants"];
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly onSelectAudience: (audience: Audience) => void;
  readonly onCloseMobile?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);

  const toggleIndex = (index: number, checked: boolean) => {
    setSelected((previous) =>
      checked
        ? [...new Set([...previous, index])].sort((a, b) => a - b)
        : previous.filter((value) => value !== index),
    );
  };

  const confirmLabel =
    selected.length === 0
      ? gt`Start side chat`
      : selected.length === 1
        ? gt`Start private chat`
        : selected.length === members.length
          ? gt`Open public discussion`
          : gt`Start group discussion`;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) setSelected([]);
        setOpen(nextOpen);
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`New side chat`}
              />
            }
          />
        }
        label={gt`New side chat`}
        side="right"
      >
        <PlusIcon className="size-3.5" aria-hidden />
      </SharedTooltipTrigger>
      <PopoverPopup side="right" align="start">
        <div className="grid min-w-52 gap-3">
          <div className="grid gap-0.5">
            <span className="text-xs font-medium text-foreground">
              <T>New side chat</T>
            </span>
            <span className="text-2xs text-muted-foreground">
              <T>Pick 1 member for a private chat, or 2+ for a group.</T>
            </span>
          </div>
          <div className="grid gap-2 text-sm">
            {members.map((member, index) => {
              const provider = providers.find((item) => item.instanceId === member.instanceId);
              return (
                <label key={member.name} className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={selected.includes(index)}
                    onCheckedChange={(checked) => toggleIndex(index, checked === true)}
                  />
                  {provider ? (
                    <ProviderInstanceIcon
                      {...provider}
                      className="size-3.5 shrink-0"
                      iconClassName="size-3.5"
                    />
                  ) : null}
                  <span className="min-w-0 truncate" dir="auto">
                    {member.name}
                  </span>
                </label>
              );
            })}
          </div>
          <Button
            size="sm"
            disabled={selected.length === 0}
            onClick={() => {
              onSelectAudience(selected.length === members.length ? null : selected);
              setOpen(false);
              onCloseMobile?.();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function DiscussionRoomSidebar(props: DiscussionRoomSidebarProps) {
  const gt = useGT();
  const [activeTab, setActiveTab] = useState<"channels" | "members">("channels");
  const [openMemberPickerIndex, setOpenMemberPickerIndex] = useState<number | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  if ((activeTab !== "members" || !props.canEditModels) && openMemberPickerIndex !== null) {
    setOpenMemberPickerIndex(null);
  }
  const activeMemberPickerIndex =
    activeTab === "members" && props.canEditModels ? openMemberPickerIndex : null;
  const pickerOptions = props.pickerOptions ?? props.options;
  const effortDisplay = props.effortDisplay ?? "label";
  const environment = useEnvironment(props.environmentId);
  const canEndDiscussion = useAtomValue(
    serverEnvironment.cancelWorkflowRun.permissionAtom(props.environmentId),
  );
  const t3File = useT3ProjectFileState(
    props.environmentId,
    props.workspace?.activeProjectScripts ? props.gitCwd : null,
  );
  const memberSummaries = discussionActiveMemberSummaries({
    allTimeline: props.timeline,
    audience: props.audience,
    participants: props.members,
    selections: props.selections,
    discussionEnvironmentId: props.environmentId,
    runActive: props.runActive,
  });
  const runningMemberCount = memberSummaries.filter((member) => member.status === "running").length;
  const isCompactingAny = (props.compactingMemberIndices?.size ?? 0) > 0;
  const hasAnyMemberThread = memberSummaries.some((member) => member.threadRef !== null);
  const branches = discussionBranchSummaries(props.timeline, props.members.length);
  const runningScopes = discussionRunningScopes(
    props.timeline,
    props.members.length,
    props.runActive,
  );
  const publicCount = discussionPublicBackground(props.timeline).length;
  const activeScope =
    props.audience === null ? "public" : [...props.audience].sort((a, b) => a - b).join(",");
  const activeAudienceIncluded =
    props.audience === null || branches.some((branch) => branch.audience.join(",") === activeScope);
  const visibleBranches =
    props.audience !== null && !activeAudienceIncluded
      ? [{ audience: [...props.audience].sort((a, b) => a - b), count: 0 }, ...branches]
      : branches;
  const outlineTurns = props.steps
    ? discussionOutlineTurns(props.timeline, props.steps, props.members)
    : [];
  const pendingDecisions = props.steps
    ? discussionPendingDecisions(props.timeline, props.steps, props.members)
    : [];
  const machineKind = resolveEnvironmentMachineKind(environment?.serverConfig ?? null);
  const shortSha = props.baseRef ? props.baseRef.slice(0, 8) : null;
  const hasWorkspaceContent = Boolean(
    environment ||
    props.workspace?.showOpenInPicker ||
    (shortSha && props.baseRef) ||
    props.workspace?.activeProjectScripts !== undefined,
  );
  const showEndButton = props.runActive && props.onEndDiscussion !== undefined && canEndDiscussion;

  return (
    <TooltipProvider>
      <div data-discussion-room-sidebar="" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border/60 px-2.5 py-2">
          <Button size="xs" variant="ghost-muted" onClick={props.onBackToAllThreads}>
            <ArrowLeftIcon aria-hidden />
            <span className="truncate">
              <T>All threads</T>
            </span>
          </Button>
          {showEndButton ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={props.endingDiscussion}
              onClick={props.onEndDiscussion}
            >
              <CheckIcon aria-hidden />
              <span className="truncate">
                <T>End discussion</T>
              </span>
            </Button>
          ) : null}
        </div>

        <div
          role="tablist"
          aria-label={gt`Discussion room navigation`}
          className="mx-2.5 mt-2 grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-muted/40 p-0.5"
        >
          <button
            id="discussion-room-tab-channels"
            type="button"
            role="tab"
            aria-selected={activeTab === "channels"}
            aria-controls="discussion-room-panel-channels"
            onClick={() => {
              setActiveTab("channels");
              setOpenMemberPickerIndex(null);
            }}
            className={cn(
              "flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              activeTab === "channels"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="truncate">
              <T>Channels & timeline</T>
            </span>
            {pendingDecisions.length > 0 ? (
              <span className="shrink-0 rounded bg-muted/80 px-1 py-px text-3xs font-medium tabular-nums text-foreground/80">
                {pendingDecisions.length}
              </span>
            ) : null}
            {runningScopes.size > 0 ? (
              <span className="size-1.5 shrink-0 rounded-full bg-info" aria-hidden="true" />
            ) : null}
          </button>
          <button
            id="discussion-room-tab-members"
            type="button"
            role="tab"
            aria-selected={activeTab === "members"}
            aria-controls="discussion-room-panel-members"
            onClick={() => setActiveTab("members")}
            className={cn(
              "flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              activeTab === "members"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="truncate">
              {props.members.length > 0
                ? gt`Members (${{ count: props.members.length }})`
                : gt({ context: "discussion room sidebar members tab" })`Members`}
            </span>
            {runningMemberCount > 0 ? (
              <span className="size-1.5 shrink-0 rounded-full bg-info" aria-hidden="true" />
            ) : null}
          </button>
        </div>

        {activeTab === "channels" ? (
          <div
            id="discussion-room-panel-channels"
            role="tabpanel"
            aria-labelledby="discussion-room-tab-channels"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-2.5"
          >
            {props.loading ? (
              <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
                <T>Loading discussion…</T>
              </p>
            ) : (
              <>
                <section aria-labelledby="discussion-room-channels-heading" className="space-y-1">
                  <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                    <h3
                      id="discussion-room-channels-heading"
                      className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                    >
                      <T>Channels</T>
                    </h3>
                    {props.members.length >= 2 ? (
                      <NewSideChatPopover
                        members={props.members}
                        providers={props.providers}
                        onSelectAudience={props.onViewAudience}
                        onCloseMobile={props.onCloseMobile}
                      />
                    ) : null}
                  </div>
                  <ul
                    aria-label={gt`Discussion channels`}
                    className="m-0 flex list-none flex-col gap-0.5 p-0"
                  >
                    <li className="flex items-center">
                      <ThreadDetailsControl
                        part="row"
                        tone={props.audience === null ? "primary" : "default"}
                        aria-current={props.audience === null ? "true" : undefined}
                        onClick={() => {
                          props.onViewAudience(null);
                          props.onCloseMobile?.();
                        }}
                      >
                        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
                          <MessagesSquareIcon
                            className={THREAD_DETAILS_PANEL_ICON_CLASS}
                            aria-hidden
                          />
                          {runningScopes.has("public") ? (
                            <span
                              className="absolute -right-1 -bottom-1 size-2 rounded-full border-2 border-sidebar bg-info"
                              aria-hidden="true"
                            />
                          ) : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">
                          <T>Main room</T>
                        </span>
                        {publicCount > 0 ? (
                          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                            {publicCount}
                          </span>
                        ) : null}
                      </ThreadDetailsControl>
                    </li>
                    {visibleBranches.map(({ audience: branchAudience, count }) => {
                      const branchScope = branchAudience.join(",");
                      const isActive = activeScope === branchScope;
                      const isRunning = runningScopes.has(branchScope);
                      const branchLabel =
                        branchAudience.length === 1
                          ? gt`Private chat with ${{ name: props.members[branchAudience[0]!]?.name ?? "" }}`
                          : gt`Group · ${{
                              names: branchAudience
                                .map((i) => props.members[i]?.name)
                                .filter(Boolean)
                                .join(", "),
                            }}`;
                      return (
                        <li key={branchScope} className="flex items-center">
                          <SharedTooltipTrigger
                            render={
                              <ThreadDetailsControl
                                part="row"
                                tone={isActive ? "primary" : "default"}
                                aria-current={isActive ? "true" : undefined}
                                onClick={() => {
                                  props.onViewAudience(branchAudience);
                                  props.onCloseMobile?.();
                                }}
                              />
                            }
                            label={branchLabel}
                            side="right"
                          >
                            <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
                              <LockKeyholeIcon
                                className={THREAD_DETAILS_PANEL_ICON_CLASS}
                                aria-hidden
                              />
                              {isRunning ? (
                                <span
                                  className="absolute -right-1 -bottom-1 size-2 rounded-full border-2 border-sidebar bg-info"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">
                              {branchLabel}
                            </span>
                            {count > 0 ? (
                              <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                                {count}
                              </span>
                            ) : null}
                          </SharedTooltipTrigger>
                        </li>
                      );
                    })}
                    {props.members.length >= 2 &&
                    props.audience === null &&
                    visibleBranches.length === 0 ? (
                      <li className="px-2.5 py-1 text-2xs text-muted-foreground/80">
                        <T>Click + to start a private or group chat</T>
                      </li>
                    ) : null}
                  </ul>
                </section>

                {outlineTurns.length > 0 && props.onJumpToTarget ? (
                  <section
                    aria-labelledby="discussion-room-timeline-heading"
                    data-discussion-timeline-panel=""
                    className="space-y-1"
                  >
                    <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                      <h3
                        id="discussion-room-timeline-heading"
                        className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                      >
                        <T context="discussion room sidebar timeline heading">Timeline</T>
                      </h3>
                      <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                        {gt`${plural(
                          { count: outlineTurns.length },
                          {
                            one: part`${{ count: outlineTurns.length }} round`,
                            other: part`${{ count: outlineTurns.length }} rounds`,
                          },
                        )}`}
                      </span>
                    </div>
                    <DiscussionTimelineNav
                      turns={outlineTurns}
                      members={props.members}
                      providers={props.providers}
                      activeScope={activeScope}
                      activeTurn={props.activeTurn ?? null}
                      onJump={(target) => {
                        props.onJumpToTarget?.(target);
                        props.onCloseMobile?.();
                      }}
                      compact
                    />
                  </section>
                ) : null}

                {pendingDecisions.length > 0 ? (
                  <section
                    aria-labelledby="discussion-room-decisions-heading"
                    data-discussion-decisions-panel=""
                    className="space-y-1.5"
                  >
                    <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                      <h3
                        id="discussion-room-decisions-heading"
                        className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                      >
                        <T>Needs your decision</T>
                      </h3>
                      <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                        {pendingDecisions.length}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1">
                      {pendingDecisions.map((decision) => {
                        const isInDraft =
                          decision.scope === activeScope &&
                          isDiscussionDecisionInDraft({
                            livePrompt: props.draftPrompt ?? "",
                            decisionText: decision.text,
                          });
                        const decisionScopeBadge =
                          decision.scope !== activeScope
                            ? decision.audience !== null
                              ? decision.audience
                                  .map((index) => props.members[index]?.name)
                                  .filter(Boolean)
                                  .join(", ")
                              : gt({ context: "discussion timeline public room badge" })`Public`
                            : null;
                        return (
                          <button
                            key={`${decision.turn}:${decision.scope}:${decision.text}`}
                            type="button"
                            disabled={!props.onUseDecision}
                            data-in-draft={isInDraft ? "true" : undefined}
                            onClick={() => {
                              props.onUseDecision?.(decision);
                              props.onCloseMobile?.();
                            }}
                            className={cn(
                              "group/decision flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs leading-snug transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-70",
                              isInDraft
                                ? "bg-accent/55 text-foreground"
                                : "bg-muted/35 text-foreground/90 hover:bg-muted/70 hover:text-foreground",
                            )}
                          >
                            {isInDraft ? (
                              <CheckIcon
                                className="mt-0.5 size-3.5 shrink-0 text-success"
                                aria-hidden
                              />
                            ) : (
                              <MessageSquarePlusIcon
                                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-colors group-hover/decision:text-foreground"
                                aria-hidden
                              />
                            )}
                            <span dir="auto" className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
                              {decision.text}
                            </span>
                            {decisionScopeBadge ? (
                              <span className="mt-0.5 max-w-16 shrink-0 truncate rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                                {decisionScopeBadge}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <div
            id="discussion-room-panel-members"
            role="tabpanel"
            aria-labelledby="discussion-room-tab-members"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-2.5"
          >
            <section
              aria-labelledby="discussion-room-members-heading"
              data-thread-relationships-panel=""
              className="space-y-1"
            >
              <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                <h3
                  id="discussion-room-members-heading"
                  className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                >
                  {runningMemberCount > 0
                    ? gt`Members · ${{ count: runningMemberCount }} replying`
                    : gt`Members`}
                </h3>
                {props.onCompactAllMembers && hasAnyMemberThread ? (
                  <CompactAllMembersAction
                    members={memberSummaries}
                    providers={props.providers}
                    isDiscussionRunning={props.isDiscussionRunning === true}
                    isCompactingAny={isCompactingAny}
                    onCompactAllMembers={props.onCompactAllMembers}
                  />
                ) : null}
              </div>
              {memberSummaries.length > 0 ? (
                <ul
                  aria-label={gt`Discussion members`}
                  className="m-0 flex list-none flex-col gap-0.5 p-0"
                >
                  {memberSummaries.map((member) => {
                    const provider = props.providers.find(
                      (item) => item.instanceId === member.instanceId,
                    );
                    const selection = props.selections[member.index] ?? {
                      instanceId: member.instanceId,
                      model: member.model,
                      ...(member.options ? { options: member.options } : {}),
                    };
                    const modelLabel =
                      (
                        pickerOptions.get(member.instanceId) ?? props.options.get(member.instanceId)
                      )?.find((option) => option.slug === selection.model)?.name ?? selection.model;
                    return (
                      <DiscussionMemberRow
                        key={`${member.index}:${member.name}`}
                        environmentId={props.environmentId}
                        gitCwd={props.gitCwd}
                        member={member}
                        selection={selection}
                        provider={provider}
                        providers={props.providers}
                        pickerOptions={pickerOptions}
                        modelLabel={modelLabel}
                        effortDisplay={effortDisplay}
                        canEditModels={props.canEditModels}
                        pickerOpen={activeMemberPickerIndex === member.index}
                        onPickerOpenChange={(nextOpen) => {
                          setOpenMemberPickerIndex((current) =>
                            nextOpen ? member.index : current === member.index ? null : current,
                          );
                        }}
                        onMemberModelChange={
                          props.onMemberModelChange
                            ? (nextModel) => props.onMemberModelChange?.(member.index, nextModel)
                            : undefined
                        }
                        onMemberModelOptionsChange={
                          props.onMemberModelOptionsChange
                            ? (nextOptions) =>
                                props.onMemberModelOptionsChange?.(member.index, nextOptions)
                            : undefined
                        }
                        onOpenProviderSetup={props.onOpenProviderSetup}
                        isPrivateActive={
                          props.audience !== null &&
                          props.audience.length === 1 &&
                          props.audience[0] === member.index
                        }
                        isInActiveBranch={
                          props.audience !== null && props.audience.includes(member.index)
                        }
                        isCompacting={props.compactingMemberIndices?.has(member.index) ?? false}
                        isCompactingAny={isCompactingAny}
                        onPrivateChat={() => {
                          props.onViewAudience([member.index]);
                          props.onCloseMobile?.();
                        }}
                        onCompactMember={props.onCompactMember}
                      />
                    );
                  })}
                </ul>
              ) : props.onChooseMembers ? (
                <ThreadDetailsControl part="row" onClick={props.onChooseMembers}>
                  <PlusIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                    <T>Choose at least two models</T>
                  </span>
                </ThreadDetailsControl>
              ) : null}
            </section>

            {hasWorkspaceContent ? (
              <section
                aria-labelledby="discussion-room-workspace-heading"
                className="space-y-1 border-t border-border/60 pt-3"
              >
                <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                  <h3
                    id="discussion-room-workspace-heading"
                    className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                  >
                    <T>Workspace</T>
                  </h3>
                </div>
                <div className="flex flex-col">
                  {environment ? (
                    <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
                      <EnvironmentMachineIcon
                        kind={machineKind}
                        className={THREAD_DETAILS_PANEL_ICON_CLASS}
                        aria-hidden
                      />
                      <span
                        className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}
                      >
                        {environment.label}
                      </span>
                    </div>
                  ) : null}

                  {props.workspace?.showOpenInPicker ? (
                    <OpenInPicker
                      keybindings={props.workspace.keybindings}
                      environmentId={props.environmentId}
                      availableEditors={props.workspace.availableEditors}
                      openInCwd={props.gitCwd}
                      enableShortcut={props.workspace.openInShortcutEnabled}
                      displayMode="panel"
                    />
                  ) : null}

                  {shortSha && props.baseRef ? (
                    <SharedTooltipTrigger
                      render={
                        <ThreadDetailsControl
                          part="row"
                          aria-label={gt`Copy base commit ${{ sha: shortSha }}`}
                          onClick={() => {
                            void navigator.clipboard.writeText(props.baseRef!).then(() => {
                              setCopiedSha(true);
                              setTimeout(() => setCopiedSha(false), 1200);
                            });
                          }}
                        />
                      }
                      label={
                        copiedSha
                          ? gt`Copied commit SHA`
                          : gt`Base commit ${{ sha: props.baseRef }} · Click to copy`
                      }
                      side="right"
                    >
                      {copiedSha ? (
                        <CheckIcon
                          className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-success")}
                          aria-hidden
                        />
                      ) : (
                        <GitCommitHorizontalIcon
                          className={THREAD_DETAILS_PANEL_ICON_CLASS}
                          aria-hidden
                        />
                      )}
                      <span
                        className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}
                      >
                        <T>Base commit</T>
                      </span>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                        {shortSha}
                      </span>
                    </SharedTooltipTrigger>
                  ) : null}

                  {props.workspace?.activeProjectScripts !== undefined ? (
                    <ProjectScriptsControl
                      environmentId={props.environmentId}
                      displayMode="panel"
                      scripts={props.workspace.activeProjectScripts}
                      fileScripts={t3File.scripts}
                      onActionsMenuOpen={t3File.refresh}
                      preferredScriptId={props.workspace.preferredScriptId}
                      onRunScript={props.workspace.onRunProjectScript}
                      onAddScript={props.workspace.onAddProjectScript}
                      onUpdateScript={props.workspace.onUpdateProjectScript}
                      onDeleteScript={props.workspace.onDeleteProjectScript}
                    />
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
