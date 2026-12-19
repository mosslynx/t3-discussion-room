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
  indexDiscussionStageReviews,
  resolveEnvironmentMachineKind,
  type DiscussionInput,
  type DiscussionStageReviewRecord,
  type EditorId,
  type EnvironmentId,
  type ModelSelection,
  type ProjectScript,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  type ThreadId,
  type WorkflowStep,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  LockKeyholeIcon,
  MergeIcon,
  MessagesSquareIcon,
  Minimize2Icon,
  MoreHorizontalIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  UserMinusIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { shortcutLabelForCommand } from "../../keybindings";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { useQuietThreadProjection, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "../ProjectScriptsControl";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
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
  discussionPublicBackground,
  discussionRunningScopes,
  resolveDiscussionImplementationInheritanceMode,
  type DiscussionActiveMemberSummary,
  type DiscussionJumpTarget,
  type DiscussionLinkableImplementation,
  type DiscussionMemberSummary,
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
  readonly removedMembers?: ReadonlyArray<number> | undefined;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly visibleProviders?: ReadonlyArray<ProviderInstanceEntry> | undefined;
  readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly pickerOptions?:
    | ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>
    | undefined;
  readonly effortDisplay?: EffortDisplay | undefined;
  readonly timeline: DiscussionTimeline;
  readonly steps?: ReadonlyArray<WorkflowStep> | undefined;
  readonly runStartedAt?: string | null | undefined;
  readonly activeTurn?: number | null | undefined;
  readonly onJumpToTarget?: ((target: DiscussionJumpTarget) => void) | undefined;
  readonly collapsibleProcessCount?: number | undefined;
  readonly expandedProcessCount?: number | undefined;
  readonly onToggleAllProcesses?: (() => void) | undefined;
  readonly runActive: boolean;
  readonly isStarted?: boolean | undefined;
  readonly canEditModels: boolean;
  readonly canManageMembers?: boolean | undefined;
  readonly memberManageDisabledReason?: string | null | undefined;
  readonly summaryModel?: ModelSelection | null | undefined;
  readonly canEditSummaryModel?: boolean | undefined;
  readonly summaryModelDisabledReason?: string | null | undefined;
  readonly updatingSummaryModel?: boolean | undefined;
  readonly audience: Audience;
  readonly onViewAudience: (audience: Audience) => void;
  readonly onSummaryModelChange?: ((next: ModelSelection | null) => void) | undefined;
  readonly onMemberModelChange?: ((index: number, model: string) => void) | undefined;
  readonly onMemberModelOptionsChange?:
    | ((index: number, options: ModelSelection["options"]) => void)
    | undefined;
  readonly onAddMember?: ((instanceId: ProviderInstanceId, model: string) => void) | undefined;
  readonly onRemoveMember?: ((index: number) => void) | undefined;
  readonly onRestoreMember?: ((index: number) => void) | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly onChooseMembers?: (() => void) | undefined;
  readonly onCompactMember?: ((member: DiscussionMemberSummary) => void) | undefined;
  readonly onCompactAllMembers?:
    | ((members: ReadonlyArray<DiscussionActiveMemberSummary>) => void)
    | undefined;
  readonly compactingMemberIndices?: ReadonlySet<number> | undefined;
  readonly isDiscussionRunning?: boolean | undefined;
  readonly onBackToAllThreads: () => void;
  readonly isArchived?: boolean | undefined;
  readonly isEnded?: boolean | undefined;
  readonly isPaused?: boolean | undefined;
  readonly mutatingLifecycle?: boolean | undefined;
  readonly onArchiveDiscussion?: (() => void) | undefined;
  readonly onUnarchiveDiscussion?: (() => void) | undefined;
  readonly onReopenDiscussion?: (() => void) | undefined;
  readonly onCloseMobile?: (() => void) | undefined;
  readonly loading?: boolean | undefined;
  readonly implementations?: ReadonlyArray<DiscussionLinkableImplementation> | undefined;
  readonly activeImplementationThreadId?: ThreadId | null | undefined;
  readonly onImplementWithMember?: ((memberIndex: number) => void) | undefined;
  readonly onOpenImplementationThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onOpenImplementationInAllThreads?: ((threadId: ThreadId) => void) | undefined;
  readonly onReviewImplementationThread?:
    | ((item: DiscussionLinkableImplementation) => void)
    | undefined;
  readonly onUnlinkImplementationThread?:
    | ((item: DiscussionLinkableImplementation) => Promise<void> | void)
    | undefined;
  readonly onDeleteImplementationThread?:
    | ((item: DiscussionLinkableImplementation) => Promise<void> | void)
    | undefined;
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

function AddMemberAction({
  environmentId,
  gitCwd,
  providers,
  pickerOptions,
  open,
  onOpenChange,
  disabled,
  disabledReason,
  popupSide,
  popupAlign,
  onAddMember,
  onOpenProviderSetup,
}: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly pickerOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly popupSide: ComponentProps<typeof PopoverPopup>["side"];
  readonly popupAlign: "start" | "end";
  readonly onAddMember: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const firstProvider = providers[0];
  if (disabled || !firstProvider) {
    return (
      <SharedTooltipTrigger
        render={
          <span className="inline-flex">
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              tone="muted"
              disabled
              aria-label={gt`Add member`}
            >
              <PlusIcon className="size-3.5" aria-hidden />
            </ThreadDetailsControl>
          </span>
        }
        label={disabledReason ?? gt`Add member`}
        side="right"
      />
    );
  }
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      workspaceCwd={gitCwd}
      activeInstanceId={firstProvider.instanceId}
      model=""
      instanceEntries={providers}
      modelOptionsByInstance={pickerOptions}
      lockedProvider={null}
      open={open}
      onOpenChange={onOpenChange}
      onInstanceModelChange={onAddMember}
      {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
      popupSide={popupSide}
      popupAlign={popupAlign}
      popupSideOffset={8}
      trigger={
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone={open ? "primary" : "muted"}
                  aria-label={gt`Add member`}
                />
              }
            />
          }
          label={gt`Add member`}
          side="right"
          disabled={open}
        >
          <PlusIcon className="size-3.5" aria-hidden />
        </SharedTooltipTrigger>
      }
    />
  );
}

function DiscussionImplementationRow({
  environmentId,
  item,
  stageReview,
  isActiveImplementation,
  isEnded,
  canUpdateDiscussion,
  removing,
  onOpenImplementationThread,
  onOpenImplementationInAllThreads,
  onReviewImplementationThread,
  onRequestRemoveImplementation,
  onCloseMobile,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: DiscussionLinkableImplementation;
  readonly stageReview: DiscussionStageReviewRecord | null;
  readonly isActiveImplementation: boolean;
  readonly isEnded: boolean | undefined;
  readonly canUpdateDiscussion: boolean;
  readonly removing: boolean;
  readonly onOpenImplementationThread: ((threadId: ThreadId) => void) | undefined;
  readonly onOpenImplementationInAllThreads: ((threadId: ThreadId) => void) | undefined;
  readonly onReviewImplementationThread:
    | ((item: DiscussionLinkableImplementation) => void)
    | undefined;
  readonly onRequestRemoveImplementation:
    | ((item: DiscussionLinkableImplementation) => void)
    | undefined;
  readonly onCloseMobile: (() => void) | undefined;
}) {
  const gt = useGT();
  const shouldObserveForkTransfer =
    item.status !== "unavailable" && item.link.inheritedFrom?.mode === "native_fork";
  const projection =
    useQuietThreadProjection(
      shouldObserveForkTransfer ? scopeThreadRef(environmentId, item.link.threadId) : null,
    )?.projection ?? null;
  const resolvedInheritanceMode = resolveDiscussionImplementationInheritanceMode({
    inheritedFrom: item.link.inheritedFrom,
    threadId: item.link.threadId,
    contextTransfers: projection?.contextTransfers,
  });
  const label = item.link.label?.trim() || item.thread?.title.trim() || gt`Implementation`;
  const branch = item.thread?.branch?.trim() || null;
  const statusText =
    item.status === "needs_approval"
      ? gt`Needs approval`
      : item.status === "implementing"
        ? gt`Implementing…`
        : item.status === "failed"
          ? gt`Failed`
          : item.status === "unavailable"
            ? gt`Unavailable`
            : gt`Ready`;
  const subtitle = [
    statusText,
    branch ?? (item.thread && item.thread.worktreePath === null ? gt`Current workspace` : null),
  ]
    .filter(Boolean)
    .join(" · ");
  const inheritanceBadge =
    resolvedInheritanceMode === "native_fork"
      ? gt({ context: "discussion implementation inheritance badge" })`Fork`
      : resolvedInheritanceMode === "portable_context"
        ? gt({
            context: "discussion implementation inheritance badge",
          })`Summary`
        : null;
  const stageReviewBadge =
    stageReview?.status === "armed"
      ? {
          label: gt({ context: "sidebar badge for armed stage review" })`Auto-review`,
          tone: "bg-info/12 text-info",
        }
      : stageReview?.status === "reviewing"
        ? {
            label: gt({ context: "sidebar badge for running stage review" })`Reviewing…`,
            tone: "bg-info/15 text-info",
          }
        : stageReview?.status === "awaiting_confirmation"
          ? {
              label: gt({ context: "sidebar badge for completed stage review" })`Review ready`,
              tone: "bg-success/15 text-success",
            }
          : null;
  const canOpen = item.status !== "unavailable" && onOpenImplementationThread !== undefined;
  const hasAutoReviewInFlight =
    stageReview?.status === "armed" || stageReview?.status === "reviewing";
  const canReview =
    item.canReview &&
    !hasAutoReviewInFlight &&
    item.status !== "unavailable" &&
    onReviewImplementationThread !== undefined &&
    (isEnded !== true || canUpdateDiscussion);
  const canRemove = canUpdateDiscussion && onRequestRemoveImplementation !== undefined;

  return (
    <li className="group/impl-row flex min-w-0 items-center gap-0.5 rounded-lg">
      {canOpen ? (
        <ThreadDetailsControl
          part="row"
          multiline
          tone={isActiveImplementation ? "primary" : "default"}
          aria-current={isActiveImplementation ? "true" : undefined}
          className="min-w-0 flex-1"
          onClick={() => {
            onOpenImplementationThread?.(item.link.threadId);
            onCloseMobile?.();
          }}
        >
          <span
            className={cn(
              "mt-1 size-2 shrink-0 rounded-full",
              item.status === "needs_approval"
                ? "bg-warning"
                : item.status === "implementing"
                  ? "bg-info"
                  : item.status === "failed"
                    ? "bg-destructive"
                    : "bg-success",
            )}
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            <span className="flex w-full min-w-0 items-center gap-1.5">
              <span
                className="min-w-0 truncate font-medium leading-4 text-foreground/85"
                dir="auto"
              >
                {label}
              </span>
              {stageReviewBadge ? (
                <span
                  className={cn(
                    "shrink-0 rounded px-1 py-px text-3xs font-medium leading-3.5",
                    stageReviewBadge.tone,
                  )}
                >
                  {stageReviewBadge.label}
                </span>
              ) : null}
            </span>
            <span className="flex w-full min-w-0 items-center gap-1 text-2xs font-normal leading-3.5 text-muted-foreground">
              <span className="min-w-0 truncate">{subtitle}</span>
              {inheritanceBadge ? (
                <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                  {inheritanceBadge}
                </span>
              ) : null}
            </span>
          </span>
        </ThreadDetailsControl>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-xs">
          <span
            className="size-2 shrink-0 rounded-full bg-muted-foreground/45"
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            <span
              className="w-full min-w-0 truncate font-medium leading-4 text-muted-foreground"
              dir="auto"
            >
              {label}
            </span>
            <span className="flex w-full min-w-0 items-center gap-1 text-2xs font-normal leading-3.5 text-muted-foreground/80">
              <span className="min-w-0 truncate">{subtitle}</span>
              {inheritanceBadge ? (
                <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                  {inheritanceBadge}
                </span>
              ) : null}
            </span>
          </span>
        </div>
      )}
      {canReview || canOpen || canRemove ? (
        <div className="flex shrink-0 items-center gap-0.5 pe-1">
          {canReview ? (
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={removing}
              onClick={() => {
                onReviewImplementationThread?.(item);
                onCloseMobile?.();
              }}
            >
              {isEnded === true ? (
                <T>Reopen & review</T>
              ) : (
                <T context="verb, stages implementation review in discussion">Review</T>
              )}
            </Button>
          ) : null}
          {canOpen ? (
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="muted"
                  disabled={removing}
                  aria-label={gt`Open ${{ label }} in all threads`}
                  onClick={() => {
                    (onOpenImplementationInAllThreads ?? onOpenImplementationThread)?.(
                      item.link.threadId,
                    );
                    onCloseMobile?.();
                  }}
                />
              }
              label={gt`Open in all threads`}
              side="right"
            >
              <ArrowUpRightIcon className="size-3.5" aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          {canRemove ? (
            <span
              className={
                item.status === "unavailable"
                  ? "inline-flex"
                  : "inline-flex pointer-fine:hidden pointer-fine:group-focus-within/impl-row:inline-flex pointer-fine:group-hover/impl-row:inline-flex"
              }
            >
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    tone="muted"
                    disabled={removing}
                    aria-label={gt`Remove ${{ label }}`}
                    onClick={() => onRequestRemoveImplementation?.(item)}
                  />
                }
                label={
                  item.status === "unavailable" ? gt`Remove from list` : gt`Remove implementation`
                }
                side="right"
              >
                <Trash2Icon className="size-3.5" aria-hidden />
              </SharedTooltipTrigger>
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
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
  isStarted,
  canEditModels,
  canManageMembers,
  memberManageDisabledReason,
  activeMemberCount,
  pickerOpen,
  onPickerOpenChange,
  onMemberModelChange,
  onMemberModelOptionsChange,
  onOpenProviderSetup,
  isPrivateActive,
  isInActiveBranch,
  isCompacting,
  isCompactingAny,
  popupSide,
  menuAlign,
  onPrivateChat,
  onCompactMember,
  onImplementWithMember,
  onRemoveMember,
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
  readonly isStarted: boolean;
  readonly canEditModels: boolean;
  readonly canManageMembers: boolean;
  readonly memberManageDisabledReason: string | null;
  readonly activeMemberCount: number;
  readonly pickerOpen: boolean;
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly onMemberModelChange?: ((model: string) => void) | undefined;
  readonly onMemberModelOptionsChange?: ((options: ModelSelection["options"]) => void) | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  readonly isPrivateActive: boolean;
  readonly isInActiveBranch: boolean;
  readonly isCompacting: boolean;
  readonly isCompactingAny: boolean;
  readonly popupSide: ComponentProps<typeof PopoverPopup>["side"];
  readonly menuAlign: "start" | "end";
  readonly onPrivateChat: () => void;
  readonly onCompactMember?: ((member: DiscussionMemberSummary) => void) | undefined;
  readonly onImplementWithMember?: (() => void) | undefined;
  readonly onRemoveMember?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const rowRef = useRef<HTMLLIElement | null>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  if ((pickerOpen || menuOpen) && tooltipOpen) {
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
  const hasNativeForkProviderThread =
    projection?.providerThreads.some((thread) => thread.forkedFrom !== null) ?? false;
  const isForkedThread =
    projection?.thread.lineage?.relationshipToParent === "fork" && hasNativeForkProviderThread;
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
  const hasCompactAction = Boolean(scopedRef && supportsCompaction && onCompactMember);
  const hasMoreMenu =
    hasCompactAction ||
    scopedRef !== null ||
    onImplementWithMember !== undefined ||
    onRemoveMember !== undefined;
  const removeDisabled = !canManageMembers || activeMemberCount < 2;
  const removeDisabledReason =
    activeMemberCount < 2
      ? gt`Keep at least 1 active member`
      : !canManageMembers
        ? (memberManageDisabledReason ??
          gt`Wait for the current round to finish before changing members`)
        : null;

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
        popupSide={popupSide}
        popupAlign="start"
        popupSideOffset={8}
        popupAnchor={rowRef}
        effortColumn={<ComposerEffortColumn traits={memberTraits} />}
        footer={<ComposerModelTraitsFooter traits={memberTraits} />}
        trigger={
          <Tooltip
            open={pickerOpen || menuOpen ? false : tooltipOpen}
            onOpenChange={(next) => setTooltipOpen(pickerOpen || menuOpen ? false : next)}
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
                          : gt({ context: "discussion branch inheritance badge" })`Transcript`}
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
                {showBranchInheritance ? (
                  <span className="text-muted-foreground">
                    {isForkedThread
                      ? gt`Context inheritance: Native fork (reuses prior memory)`
                      : gt`Context inheritance: Transcript context`}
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
        {!isStarted ? (
          onRemoveMember ? (
            <SharedTooltipTrigger
              render={
                <span className="inline-flex">
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    tone="muted"
                    disabled={!canManageMembers}
                    aria-label={gt`Remove ${{ name: member.name }}`}
                    onClick={onRemoveMember}
                  >
                    <XIcon className="size-3.5" aria-hidden />
                  </ThreadDetailsControl>
                </span>
              }
              label={
                !canManageMembers && memberManageDisabledReason
                  ? memberManageDisabledReason
                  : gt`Remove ${{ name: member.name }}`
              }
              side="right"
            />
          ) : null
        ) : (
          <>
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

            {hasMoreMenu ? (
              <Menu
                open={menuOpen}
                onOpenChange={(nextOpen) => {
                  if (nextOpen) setTooltipOpen(false);
                  setMenuOpen(nextOpen);
                }}
              >
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <ThreadDetailsControl
                          size="icon-xs"
                          variant="ghost"
                          part="icon"
                          tone={menuOpen ? "primary" : "muted"}
                          aria-label={gt`More actions for ${{ name: member.name }}`}
                        />
                      }
                    />
                  }
                  label={gt`More actions`}
                  side="right"
                  disabled={menuOpen}
                >
                  <MoreHorizontalIcon className="size-3.5" aria-hidden />
                </SharedTooltipTrigger>
                <MenuPopup side={popupSide} align={menuAlign}>
                  {onImplementWithMember ? (
                    <MenuItem onClick={onImplementWithMember}>
                      <PlayIcon aria-hidden />
                      <MenuItemLabel>{gt`Implement with ${{ name: member.name }}…`}</MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {hasCompactAction && onCompactMember ? (
                    <MenuItem
                      disabled={
                        !canOperateMember || threadRunning || isCompacting || isCompactingAny
                      }
                      onClick={() => onCompactMember(member)}
                    >
                      <Minimize2Icon aria-hidden />
                      <MenuItemLabel>
                        {isCompacting || isCompactingAny
                          ? gt`Compacting context…`
                          : threadRunning
                            ? gt`Compact context (replying…)`
                            : !canOperateMember
                              ? gt`Compact context (read-only)`
                              : gt`Compact context`}
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {scopedRef ? (
                    <MenuItem
                      render={
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams(scopedRef)}
                        />
                      }
                    >
                      <ArrowUpRightIcon aria-hidden />
                      <MenuItemLabel>
                        <T>Open member thread</T>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {onRemoveMember ? (
                    <>
                      {hasCompactAction || scopedRef || onImplementWithMember ? (
                        <MenuSeparator />
                      ) : null}
                      <MenuItem
                        variant="destructive"
                        disabled={removeDisabled}
                        onClick={onRemoveMember}
                      >
                        <UserMinusIcon aria-hidden />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <MenuItemLabel>
                            <T>Remove from discussion</T>
                          </MenuItemLabel>
                          {removeDisabledReason ? (
                            <span className="truncate text-2xs font-normal text-muted-foreground">
                              {removeDisabledReason}
                            </span>
                          ) : null}
                        </div>
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

function DiscussionSummaryModelRow({
  environmentId,
  gitCwd,
  summaryModel,
  providers,
  pickerProviders,
  options,
  pickerOptions,
  effortDisplay,
  canEdit,
  disabledReason,
  updating,
  pickerOpen,
  popupSide,
  onPickerOpenChange,
  onSummaryModelChange,
  onOpenProviderSetup,
}: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  readonly summaryModel: ModelSelection | null;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly pickerProviders: ReadonlyArray<ProviderInstanceEntry>;
  readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly pickerOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly effortDisplay: EffortDisplay;
  readonly canEdit: boolean;
  readonly disabledReason: string | null;
  readonly updating: boolean;
  readonly pickerOpen: boolean;
  readonly popupSide: ComponentProps<typeof PopoverPopup>["side"];
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly onSummaryModelChange?: ((next: ModelSelection | null) => void) | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const keepOpenAfterPickRef = useRef(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  if (pickerOpen && tooltipOpen) {
    setTooltipOpen(false);
  }
  const summaryProvider = summaryModel
    ? providers.find((item) => item.instanceId === summaryModel.instanceId)
    : undefined;
  const knownSummaryOptions = summaryModel
    ? (pickerOptions.get(summaryModel.instanceId) ?? options.get(summaryModel.instanceId) ?? [])
    : [];
  const summaryModelOption = summaryModel
    ? knownSummaryOptions.find((option) => option.slug === summaryModel.model)
    : undefined;
  const summaryServerModel = summaryModel
    ? (summaryProvider?.models.find((option) => option.slug === summaryModel.model) ??
      summaryProvider?.snapshot.models.find((option) => option.slug === summaryModel.model))
    : undefined;
  const summaryModelLabel = summaryModel
    ? (summaryModelOption?.name ?? summaryServerModel?.name ?? summaryModel.model)
    : null;
  const summaryProviderReady =
    summaryProvider !== undefined && isProviderInstancePickerReady(summaryProvider);
  const summaryModelUnavailable =
    summaryModel !== null &&
    (!summaryProviderReady ||
      summaryModelOption?.isUnavailable === true ||
      (knownSummaryOptions.length > 0 && !summaryModelOption && !summaryServerModel));
  const summaryTraits: TraitsSelectionInput | null =
    summaryModel && summaryProvider && summaryProviderReady
      ? {
          provider: summaryProvider.driverKind,
          instanceId: summaryProvider.instanceId,
          models: summaryProvider.snapshot.models,
          model: summaryModel.model,
          modelOptions: summaryModel.options,
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (nextOptions) => {
            if (!canEdit || updating) return;
            onSummaryModelChange?.({
              instanceId: summaryModel.instanceId,
              model: summaryModel.model,
              ...(nextOptions && nextOptions.length > 0 ? { options: nextOptions } : {}),
            });
          },
        }
      : null;
  const effort = describeComposerEffort(summaryTraits, effortDisplay, "xs", m);
  const firstSummaryProvider = pickerProviders[0];
  const resolvedPickerProvider =
    summaryProvider &&
    summaryProviderReady &&
    pickerProviders.some((item) => item.instanceId === summaryProvider.instanceId)
      ? summaryProvider
      : (pickerProviders.find(isProviderInstancePickerReady) ?? firstSummaryProvider);
  const hasMatchedPickerProvider =
    summaryModel !== null &&
    summaryProviderReady &&
    resolvedPickerProvider?.instanceId === summaryModel.instanceId;
  const showEffortColumn =
    summaryModel !== null && summaryTraits !== null && hasMatchedPickerProvider;
  const canOpenPicker =
    canEdit && onSummaryModelChange !== undefined && resolvedPickerProvider !== undefined;

  const rowContent = (
    <>
      <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
        {summaryModel && summaryProvider ? (
          <ProviderInstanceIcon
            {...summaryProvider}
            className="size-4"
            iconClassName="size-4 shrink-0"
          />
        ) : (
          <MergeIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium leading-4 text-foreground/85">
            {summaryModel
              ? (summaryProvider?.displayName ?? gt`Summary model`)
              : gt`Auto (last speaker)`}
          </span>
          {summaryModelUnavailable ? (
            <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </span>
          ) : null}
        </span>
        <span className="flex w-full min-w-0 items-center gap-1 text-2xs font-normal leading-3.5 text-muted-foreground">
          {summaryModel ? (
            <>
              <span className="min-w-0 truncate">{summaryModelLabel}</span>
              {effort.suffix ? (
                <span
                  data-summary-model-effort=""
                  className="inline-flex shrink-0 items-center gap-1 text-2xs [&_[data-composer-secondary-trait]]:text-2xs"
                >
                  <span aria-hidden>·</span>
                  {effort.suffix}
                </span>
              ) : null}
            </>
          ) : (
            <span className="min-w-0 truncate">
              <T>Uses the last active member</T>
            </span>
          )}
        </span>
      </span>
    </>
  );

  const tooltipBody = (
    <div className="flex max-w-60 flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">
        {summaryModel
          ? (summaryProvider?.displayName ?? gt`Summary model`)
          : gt`Auto (last speaker)`}
      </span>
      <span className="text-muted-foreground">
        {summaryModel
          ? [
              summaryModelUnavailable && summaryModelLabel
                ? gt`${{ model: summaryModelLabel }} (Unavailable)`
                : summaryModelLabel,
              effort.detail,
            ]
              .filter(Boolean)
              .join(" · ")
          : gt`Uses the last active member`}
      </span>
      {updating ? (
        <span className="text-muted-foreground">
          <T>Updating summary model…</T>
        </span>
      ) : !canEdit && disabledReason ? (
        <span className="text-muted-foreground">{disabledReason}</span>
      ) : canOpenPicker ? (
        <span className="text-muted-foreground">
          <T>Click to change model</T>
        </span>
      ) : disabledReason ? (
        <span className="text-muted-foreground">{disabledReason}</span>
      ) : null}
    </div>
  );

  return (
    <div ref={rowRef} className="group/summary-row flex min-w-0 items-center gap-0.5 rounded-lg">
      {resolvedPickerProvider ? (
        <ProviderModelPicker
          environmentId={environmentId}
          workspaceCwd={gitCwd}
          activeInstanceId={resolvedPickerProvider.instanceId}
          model={hasMatchedPickerProvider ? summaryModel.model : ""}
          {...(!hasMatchedPickerProvider ? { selectedModels: [] } : {})}
          instanceEntries={pickerProviders}
          modelOptionsByInstance={pickerOptions}
          lockedProvider={null}
          open={pickerOpen}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && keepOpenAfterPickRef.current) {
              keepOpenAfterPickRef.current = false;
              return;
            }
            keepOpenAfterPickRef.current = false;
            if (nextOpen) setTooltipOpen(false);
            onPickerOpenChange(nextOpen);
          }}
          disabled={!canOpenPicker || updating}
          onInstanceModelChange={(instanceId, nextModel) => {
            if (!canEdit || updating) return;
            if (
              summaryModel &&
              summaryModel.instanceId === instanceId &&
              summaryModel.model === nextModel
            ) {
              return;
            }
            // Undocked mode closes on pick inside ProviderModelPicker; keep open so effort levels appear immediately.
            if (!showEffortColumn) {
              keepOpenAfterPickRef.current = true;
            }
            onSummaryModelChange?.({ instanceId, model: nextModel });
          }}
          {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
          popupSide={popupSide}
          popupAlign="start"
          popupSideOffset={8}
          popupAnchor={rowRef}
          {...(showEffortColumn
            ? {
                effortColumn: (
                  <fieldset
                    disabled={updating}
                    aria-busy={updating || undefined}
                    className={cn(
                      "m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0",
                      updating && "pointer-events-none opacity-60",
                    )}
                  >
                    <ComposerEffortColumn traits={summaryTraits} />
                  </fieldset>
                ),
                footer: (
                  <>
                    <fieldset
                      disabled={updating}
                      aria-busy={updating || undefined}
                      className={cn(
                        "m-0 min-w-0 border-0 p-0",
                        updating && "pointer-events-none opacity-60",
                      )}
                    >
                      <ComposerModelTraitsFooter traits={summaryTraits} />
                    </fieldset>
                    <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={!canEdit || updating}
                        onClick={() => {
                          onPickerOpenChange(false);
                          onSummaryModelChange?.(null);
                        }}
                      >
                        <MergeIcon aria-hidden />
                        <T>Use Auto (last speaker)</T>
                      </Button>
                      <span className="truncate text-2xs text-muted-foreground">
                        <T>Uses the last active member</T>
                      </span>
                    </div>
                  </>
                ),
              }
            : {})}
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
                        disabled={!canOpenPicker || updating}
                        aria-label={gt`Change summary model`}
                        className="min-w-0 flex-1"
                      />
                    }
                  />
                }
              >
                {rowContent}
              </TooltipTrigger>
              <TooltipPopup anchor={rowRef} side="right" sideOffset={8}>
                {tooltipBody}
              </TooltipPopup>
            </Tooltip>
          }
        />
      ) : (
        <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
          <TooltipTrigger
            delay={200}
            render={
              <ThreadDetailsControl
                part="row"
                multiline
                tone="default"
                disabled
                aria-label={gt`Change summary model`}
                className="min-w-0 flex-1"
              />
            }
          >
            {rowContent}
          </TooltipTrigger>
          <TooltipPopup anchor={rowRef} side="right" sideOffset={8}>
            {tooltipBody}
          </TooltipPopup>
        </Tooltip>
      )}
      {summaryModel !== null && onSummaryModelChange ? (
        <div className="flex shrink-0 items-center gap-0.5 pe-1 transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within/summary-row:opacity-100 pointer-fine:group-hover/summary-row:opacity-100">
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="muted"
                  disabled={!canEdit || updating}
                  aria-label={gt`Reset summary model to Auto`}
                  onClick={() => onSummaryModelChange(null)}
                >
                  <RotateCcwIcon className="size-3.5" aria-hidden />
                </ThreadDetailsControl>
              </span>
            }
            label={
              updating
                ? gt`Updating summary model…`
                : !canEdit && disabledReason
                  ? disabledReason
                  : gt`Reset summary model to Auto`
            }
            side="right"
          />
        </div>
      ) : null}
    </div>
  );
}

function NewSideChatPopover({
  members,
  activeMemberIndices,
  providers,
  disabled,
  disabledReason,
  popupSide,
  popupAlign,
  onSelectAudience,
  onCloseMobile,
}: {
  readonly members: DiscussionInput["participants"];
  readonly activeMemberIndices: ReadonlyArray<number>;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly popupSide: ComponentProps<typeof PopoverPopup>["side"];
  readonly popupAlign: "start" | "end";
  readonly onSelectAudience: (audience: Audience) => void;
  readonly onCloseMobile?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  if (disabled && open) {
    setOpen(false);
  }
  if (disabled) {
    return (
      <SharedTooltipTrigger
        render={
          <span className="inline-flex">
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              tone="muted"
              disabled
              aria-label={gt`New side chat`}
            >
              <PlusIcon className="size-3.5" aria-hidden />
            </ThreadDetailsControl>
          </span>
        }
        label={disabledReason ?? gt`New side chat`}
        side="right"
      />
    );
  }
  const effectiveSelected = selected.filter((index) => activeMemberIndices.includes(index));

  const toggleIndex = (index: number, checked: boolean) => {
    setSelected((previous) =>
      checked
        ? [...new Set([...previous, index])].sort((a, b) => a - b)
        : previous.filter((value) => value !== index),
    );
  };

  const confirmLabel =
    effectiveSelected.length === 0
      ? gt`Start side chat`
      : effectiveSelected.length === 1
        ? gt`Start private chat`
        : effectiveSelected.length === activeMemberIndices.length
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
      <PopoverPopup
        side={popupSide}
        align={popupAlign}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
      >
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
            {activeMemberIndices.map((index) => {
              const member = members[index];
              if (!member) return null;
              const provider = providers.find((item) => item.instanceId === member.instanceId);
              return (
                <label
                  key={`${index}:${member.name}`}
                  className="flex cursor-pointer items-center gap-2"
                >
                  <Checkbox
                    checked={effectiveSelected.includes(index)}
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
            disabled={effectiveSelected.length === 0}
            onClick={() => {
              onSelectAudience(
                effectiveSelected.length === activeMemberIndices.length ? null : effectiveSelected,
              );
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
  const isMobileDrawer = useMediaQuery("max-md");
  const popupSide: ComponentProps<typeof PopoverPopup>["side"] = isMobileDrawer
    ? "bottom"
    : "right";
  const iconPopupAlign: "start" | "end" = isMobileDrawer ? "end" : "start";
  const isStarted = props.isStarted ?? (props.timeline.length > 0 || props.runActive);
  const defaultTab: "channels" | "members" = !isStarted && !props.loading ? "members" : "channels";
  const [activeTab, setActiveTab] = useState<"channels" | "members">(defaultTab);
  const [prevIsStarted, setPrevIsStarted] = useState(isStarted);
  const [openMemberPickerIndex, setOpenMemberPickerIndex] = useState<number | null>(null);
  const [addMemberPickerOpen, setAddMemberPickerOpen] = useState(false);
  const [summaryPickerOpen, setSummaryPickerOpen] = useState(false);
  const [removedExpanded, setRemovedExpanded] = useState(true);
  const [copiedSha, setCopiedSha] = useState(false);
  if (isStarted !== prevIsStarted) {
    setPrevIsStarted(isStarted);
    setActiveTab(isStarted || props.loading ? "channels" : "members");
  }
  const canManageMembers = props.canManageMembers ?? true;
  const readyAddMemberProviders = (props.visibleProviders ?? props.providers).filter(
    isProviderInstancePickerReady,
  );
  const addMemberDisabled = !canManageMembers || readyAddMemberProviders.length === 0;
  const addMemberDisabledReason = !canManageMembers
    ? (props.memberManageDisabledReason ?? null)
    : readyAddMemberProviders.length === 0
      ? gt`No provider available`
      : null;
  const showSummaryModelSection =
    !props.loading &&
    (props.onSummaryModelChange !== undefined || props.summaryModel !== undefined);
  const summaryModel = props.summaryModel ?? null;
  const canEditSummaryModel = props.canEditSummaryModel ?? props.onSummaryModelChange !== undefined;
  const updatingSummaryModel = props.updatingSummaryModel === true;
  const summaryProvider = summaryModel
    ? props.providers.find((item) => item.instanceId === summaryModel.instanceId)
    : undefined;
  const summaryPickerProviders =
    summaryProvider &&
    !readyAddMemberProviders.some((item) => item.instanceId === summaryProvider.instanceId)
      ? [summaryProvider, ...readyAddMemberProviders]
      : readyAddMemberProviders;
  const summaryModelDisabled =
    !canEditSummaryModel ||
    props.onSummaryModelChange === undefined ||
    summaryPickerProviders.length === 0;
  const summaryModelDisabledReason = !canEditSummaryModel
    ? (props.summaryModelDisabledReason ?? null)
    : summaryPickerProviders.length === 0
      ? gt`No provider available`
      : updatingSummaryModel
        ? gt`Updating summary model…`
        : null;
  if ((activeTab !== "members" || !props.canEditModels) && openMemberPickerIndex !== null) {
    setOpenMemberPickerIndex(null);
  }
  if ((activeTab !== "members" || addMemberDisabled) && addMemberPickerOpen) {
    setAddMemberPickerOpen(false);
  }
  if ((activeTab !== "members" || summaryModelDisabled) && summaryPickerOpen) {
    setSummaryPickerOpen(false);
  }
  const activeMemberPickerIndex =
    activeTab === "members" && props.canEditModels ? openMemberPickerIndex : null;
  const effectiveAddMemberOpen =
    activeTab === "members" && !addMemberDisabled && addMemberPickerOpen;
  const effectiveSummaryPickerOpen =
    activeTab === "members" && !summaryModelDisabled && summaryPickerOpen;
  const pickerOptions = props.pickerOptions ?? props.options;
  const effortDisplay = props.effortDisplay ?? "label";
  const environment = useEnvironment(props.environmentId);
  const canStartDiscussion = useAtomValue(
    serverEnvironment.startDiscussion.permissionAtom(props.environmentId),
  );
  const canUpdateDiscussion = useAtomValue(
    serverEnvironment.updateDiscussion.permissionAtom(props.environmentId),
  );
  const [pendingRemoveItem, setPendingRemoveItem] =
    useState<DiscussionLinkableImplementation | null>(null);
  const [removingThreadId, setRemovingThreadId] = useState<ThreadId | null>(null);
  const activePendingRemoveItem =
    pendingRemoveItem !== null &&
    props.implementations?.some(
      (item) => item.link.threadId === pendingRemoveItem.link.threadId,
    ) === true
      ? pendingRemoveItem
      : null;

  const runRemoveImplementation = async (
    item: DiscussionLinkableImplementation,
    mode: "unlink" | "delete",
  ) => {
    const action =
      mode === "delete" ? props.onDeleteImplementationThread : props.onUnlinkImplementationThread;
    if (!action) return;
    setRemovingThreadId(item.link.threadId);
    try {
      await action(item);
      setPendingRemoveItem(null);
    } finally {
      setRemovingThreadId((current) => (current === item.link.threadId ? null : current));
    }
  };

  const handleRequestRemoveImplementation = (item: DiscussionLinkableImplementation) => {
    if (removingThreadId !== null) return;
    if (item.status === "unavailable") {
      void runRemoveImplementation(item, "unlink");
      return;
    }
    setPendingRemoveItem(item);
  };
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
  const removedMemberSet = new Set(props.removedMembers ?? []);
  const activeMemberSummaries = memberSummaries.filter(
    (member) => !removedMemberSet.has(member.index),
  );
  const removedMemberSummaries = memberSummaries.filter((member) =>
    removedMemberSet.has(member.index),
  );
  const activeMemberIndices = activeMemberSummaries.map((member) => member.index);
  const runningMemberCount = activeMemberSummaries.filter(
    (member) => member.status === "running",
  ).length;
  const isCompactingAny = (props.compactingMemberIndices?.size ?? 0) > 0;
  const hasAnyMemberThread = activeMemberSummaries.some((member) => member.threadRef !== null);
  const branches = discussionBranchSummaries(props.timeline, props.members.length);
  const runningScopes = discussionRunningScopes(
    props.timeline,
    props.members.length,
    props.runActive,
  );
  const publicCount = discussionPublicBackground(props.timeline).length;
  const isViewingImplementation = props.activeImplementationThreadId != null;
  const activeScope =
    props.audience === null ? "public" : [...props.audience].sort((a, b) => a - b).join(",");
  const activeAudienceIncluded =
    props.audience === null || branches.some((branch) => branch.audience.join(",") === activeScope);
  const visibleBranches =
    !isViewingImplementation && props.audience !== null && !activeAudienceIncluded
      ? [{ audience: [...props.audience].sort((a, b) => a - b), count: 0 }, ...branches]
      : branches;
  const outlineTurns =
    activeTab === "channels" && props.steps
      ? discussionOutlineTurns(props.timeline, props.steps, props.members)
      : [];
  const showToggleAllProcesses =
    (props.collapsibleProcessCount ?? 0) > 0 && props.onToggleAllProcesses !== undefined;
  const hasExpandedProcesses = (props.expandedProcessCount ?? 0) > 0;
  const machineKind = resolveEnvironmentMachineKind(environment?.serverConfig ?? null);
  const shortSha = props.baseRef ? props.baseRef.slice(0, 8) : null;
  const hasWorkspaceContent = Boolean(
    environment ||
    props.workspace?.showOpenInPicker ||
    (shortSha && props.baseRef) ||
    props.workspace?.activeProjectScripts !== undefined,
  );
  const showReopenButton =
    canUpdateDiscussion && props.isEnded === true && props.onReopenDiscussion !== undefined;
  const showUnarchiveButton =
    canUpdateDiscussion &&
    !showReopenButton &&
    props.isArchived === true &&
    props.onUnarchiveDiscussion !== undefined;
  const showArchiveButton =
    canUpdateDiscussion &&
    !showReopenButton &&
    !showUnarchiveButton &&
    props.runActive &&
    props.onArchiveDiscussion !== undefined;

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
          {showReopenButton ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={props.mutatingLifecycle}
              aria-label={gt`Reopen discussion`}
              onClick={props.onReopenDiscussion}
            >
              <RotateCcwIcon aria-hidden />
              <span className="truncate">
                <T context="verb, reopens an ended discussion">Reopen</T>
              </span>
            </Button>
          ) : showUnarchiveButton ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={props.mutatingLifecycle}
              aria-label={gt`Unarchive discussion`}
              onClick={props.onUnarchiveDiscussion}
            >
              <ArchiveRestoreIcon aria-hidden />
              <span className="truncate">
                <T context="verb, unarchives a discussion">Unarchive</T>
              </span>
            </Button>
          ) : showArchiveButton ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={props.mutatingLifecycle}
              aria-label={gt`Archive discussion`}
              onClick={props.onArchiveDiscussion}
            >
              <ArchiveIcon aria-hidden />
              <span className="truncate">
                <T context="verb, archives a sidebar discussion">Archive</T>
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
              setAddMemberPickerOpen(false);
              setSummaryPickerOpen(false);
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
              {activeMemberSummaries.length > 0
                ? gt`Members (${{ count: activeMemberSummaries.length }})`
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
                    {activeMemberIndices.length >= 2 ? (
                      <NewSideChatPopover
                        members={props.members}
                        activeMemberIndices={activeMemberIndices}
                        providers={props.providers}
                        disabled={
                          props.isEnded === true ||
                          props.isPaused === true ||
                          (props.isStarted ? !canUpdateDiscussion : !canStartDiscussion)
                        }
                        disabledReason={
                          props.isEnded === true
                            ? gt`This discussion has ended`
                            : props.isPaused === true
                              ? gt`This discussion is paused`
                              : props.isStarted
                                ? !canUpdateDiscussion
                                  ? gt`You don’t have permission to update this discussion.`
                                  : null
                                : !canStartDiscussion
                                  ? gt`You don’t have permission to start a discussion.`
                                  : null
                        }
                        popupSide={popupSide}
                        popupAlign={iconPopupAlign}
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
                        tone={
                          !isViewingImplementation && props.audience === null
                            ? "primary"
                            : "default"
                        }
                        aria-current={
                          !isViewingImplementation && props.audience === null ? "true" : undefined
                        }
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
                      const isActive = !isViewingImplementation && activeScope === branchScope;
                      const isRunning = runningScopes.has(branchScope);
                      const hasRemovedMember = branchAudience.some((index) =>
                        removedMemberSet.has(index),
                      );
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
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate font-medium",
                                hasRemovedMember ? "text-muted-foreground" : "text-foreground/85",
                              )}
                            >
                              {branchLabel}
                            </span>
                            {hasRemovedMember ? (
                              <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                                <T context="removed discussion member badge">Removed</T>
                              </span>
                            ) : null}
                            {count > 0 ? (
                              <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                                {count}
                              </span>
                            ) : null}
                          </SharedTooltipTrigger>
                        </li>
                      );
                    })}
                    {activeMemberIndices.length >= 2 &&
                    props.audience === null &&
                    visibleBranches.length === 0 &&
                    props.isEnded !== true ? (
                      <li className="px-2.5 py-1 text-2xs text-muted-foreground">
                        <T>Click + to start a private or group chat</T>
                      </li>
                    ) : null}
                  </ul>
                </section>

                {props.implementations && props.implementations.length > 0 ? (
                  <section
                    aria-labelledby="discussion-room-implementation-heading"
                    data-discussion-implementation-section=""
                    className="space-y-1"
                  >
                    <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                      <h3
                        id="discussion-room-implementation-heading"
                        className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                      >
                        <T>Implementation</T>
                      </h3>
                      {props.implementations.length > 1 ? (
                        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                          {props.implementations.length}
                        </span>
                      ) : null}
                    </div>
                    <ul
                      aria-label={gt`Linked implementation threads`}
                      className="m-0 flex list-none flex-col gap-0.5 p-0"
                    >
                      {(() => {
                        const stageReviewIndex = props.steps
                          ? indexDiscussionStageReviews(props.steps)
                          : null;
                        return props.implementations
                          .toReversed()
                          .map((item) => (
                            <DiscussionImplementationRow
                              key={item.link.threadId}
                              environmentId={props.environmentId}
                              item={item}
                              stageReview={
                                stageReviewIndex?.latestByThread.get(item.link.threadId) ?? null
                              }
                              isActiveImplementation={
                                props.activeImplementationThreadId === item.link.threadId
                              }
                              isEnded={props.isEnded}
                              canUpdateDiscussion={canUpdateDiscussion}
                              removing={removingThreadId === item.link.threadId}
                              onOpenImplementationThread={props.onOpenImplementationThread}
                              onOpenImplementationInAllThreads={
                                props.onOpenImplementationInAllThreads
                              }
                              onReviewImplementationThread={props.onReviewImplementationThread}
                              onRequestRemoveImplementation={
                                props.onUnlinkImplementationThread ||
                                props.onDeleteImplementationThread
                                  ? handleRequestRemoveImplementation
                                  : undefined
                              }
                              onCloseMobile={props.onCloseMobile}
                            />
                          ));
                      })()}
                    </ul>
                  </section>
                ) : null}

                {outlineTurns.length > 0 && props.onJumpToTarget ? (
                  <section
                    aria-labelledby="discussion-room-timeline-heading"
                    data-discussion-timeline-panel=""
                    className="space-y-1"
                  >
                    <div className="flex min-h-6 items-center justify-between gap-1.5 px-1.5">
                      <h3
                        id="discussion-room-timeline-heading"
                        className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                      >
                        <T context="discussion room sidebar timeline heading">Timeline</T>
                      </h3>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                          {gt`${plural(
                            { count: outlineTurns.length },
                            {
                              one: part`${{ count: outlineTurns.length }} round`,
                              other: part`${{ count: outlineTurns.length }} rounds`,
                            },
                          )}`}
                        </span>
                        {showToggleAllProcesses ? (
                          <SharedTooltipTrigger
                            render={
                              <Button
                                size="micro"
                                variant="ghost-muted"
                                onClick={props.onToggleAllProcesses}
                              />
                            }
                            label={
                              hasExpandedProcesses
                                ? gt`Collapse all discussions`
                                : gt`Expand all discussions`
                            }
                            side={popupSide}
                          >
                            {hasExpandedProcesses ? (
                              <ChevronsDownUpIcon aria-hidden />
                            ) : (
                              <ChevronsUpDownIcon aria-hidden />
                            )}
                            {hasExpandedProcesses ? (
                              <T context="verb, collapses all discussion rounds">Collapse all</T>
                            ) : (
                              <T context="verb, expands all discussion rounds">Expand all</T>
                            )}
                          </SharedTooltipTrigger>
                        ) : null}
                      </div>
                    </div>
                    <DiscussionTimelineNav
                      turns={outlineTurns}
                      members={props.members}
                      providers={props.providers}
                      steps={props.steps}
                      runStartedAt={props.runStartedAt}
                      activeScope={isViewingImplementation ? "" : activeScope}
                      activeTurn={isViewingImplementation ? null : (props.activeTurn ?? null)}
                      onJump={(target) => {
                        props.onJumpToTarget?.(target);
                        props.onCloseMobile?.();
                      }}
                      compact
                    />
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
                <div className="flex shrink-0 items-center gap-0.5">
                  {props.onAddMember ? (
                    <AddMemberAction
                      environmentId={props.environmentId}
                      gitCwd={props.gitCwd}
                      providers={readyAddMemberProviders}
                      pickerOptions={pickerOptions}
                      open={effectiveAddMemberOpen}
                      onOpenChange={(nextOpen) => {
                        if (nextOpen) {
                          setOpenMemberPickerIndex(null);
                          setSummaryPickerOpen(false);
                        }
                        setAddMemberPickerOpen(nextOpen);
                      }}
                      disabled={addMemberDisabled}
                      disabledReason={addMemberDisabledReason}
                      popupSide={popupSide}
                      popupAlign={iconPopupAlign}
                      onAddMember={(instanceId, model) => {
                        setAddMemberPickerOpen(false);
                        props.onAddMember?.(instanceId, model);
                      }}
                      onOpenProviderSetup={props.onOpenProviderSetup}
                    />
                  ) : null}
                  {props.onCompactAllMembers && hasAnyMemberThread ? (
                    <CompactAllMembersAction
                      members={activeMemberSummaries}
                      providers={props.providers}
                      isDiscussionRunning={props.isDiscussionRunning === true}
                      isCompactingAny={isCompactingAny}
                      onCompactAllMembers={props.onCompactAllMembers}
                    />
                  ) : null}
                </div>
              </div>
              {activeMemberSummaries.length > 0 ? (
                <ul
                  aria-label={gt`Discussion members`}
                  className="m-0 flex list-none flex-col gap-0.5 p-0"
                >
                  {activeMemberSummaries.map((member) => {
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
                        isStarted={isStarted}
                        canEditModels={props.canEditModels}
                        canManageMembers={canManageMembers}
                        memberManageDisabledReason={props.memberManageDisabledReason ?? null}
                        activeMemberCount={activeMemberSummaries.length}
                        pickerOpen={activeMemberPickerIndex === member.index}
                        onPickerOpenChange={(nextOpen) => {
                          if (nextOpen) {
                            setAddMemberPickerOpen(false);
                            setSummaryPickerOpen(false);
                          }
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
                          !isViewingImplementation &&
                          props.audience !== null &&
                          props.audience.length === 1 &&
                          props.audience[0] === member.index
                        }
                        isInActiveBranch={
                          !isViewingImplementation &&
                          props.audience !== null &&
                          props.audience.includes(member.index)
                        }
                        isCompacting={props.compactingMemberIndices?.has(member.index) ?? false}
                        isCompactingAny={isCompactingAny}
                        popupSide={popupSide}
                        menuAlign={iconPopupAlign}
                        onPrivateChat={() => {
                          props.onViewAudience([member.index]);
                          props.onCloseMobile?.();
                        }}
                        onCompactMember={props.onCompactMember}
                        onImplementWithMember={
                          props.onImplementWithMember
                            ? () => {
                                props.onImplementWithMember?.(member.index);
                                props.onCloseMobile?.();
                              }
                            : undefined
                        }
                        onRemoveMember={
                          props.onRemoveMember
                            ? () => props.onRemoveMember?.(member.index)
                            : undefined
                        }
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

            {removedMemberSummaries.length > 0 ? (
              <section aria-label={gt`Removed members`} className="space-y-1">
                <CollapsibleSectionHeader
                  variant="panel"
                  tone="muted"
                  expanded={removedExpanded}
                  onClick={() => setRemovedExpanded((expanded) => !expanded)}
                  accessory={
                    <span className="font-normal tabular-nums">
                      {removedMemberSummaries.length}
                    </span>
                  }
                >
                  <T context="discussion removed members section">Removed</T>
                </CollapsibleSectionHeader>
                {removedExpanded ? (
                  <ul
                    aria-label={gt`Removed members`}
                    className="m-0 flex list-none flex-col gap-0.5 p-0"
                  >
                    {removedMemberSummaries.map((member) => {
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
                          pickerOptions.get(member.instanceId) ??
                          props.options.get(member.instanceId)
                        )?.find((option) => option.slug === selection.model)?.name ??
                        selection.model;
                      const hasPrivateBranch = branches.some(
                        (branch) =>
                          branch.audience.length === 1 && branch.audience[0] === member.index,
                      );
                      const isPrivateActive =
                        !isViewingImplementation &&
                        props.audience !== null &&
                        props.audience.length === 1 &&
                        props.audience[0] === member.index;
                      const memberInfo = (
                        <>
                          <span className="relative inline-flex size-4 shrink-0 items-center justify-center opacity-55">
                            {provider ? (
                              <ProviderInstanceIcon
                                {...provider}
                                className="size-4"
                                iconClassName="size-4 shrink-0"
                              />
                            ) : (
                              <MessagesSquareIcon
                                className={THREAD_DETAILS_PANEL_ICON_CLASS}
                                aria-hidden
                              />
                            )}
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                            <span className="w-full min-w-0 truncate font-medium leading-4 text-muted-foreground">
                              {member.name}
                            </span>
                            <span className="w-full min-w-0 truncate text-2xs font-normal leading-3.5 text-muted-foreground/80">
                              {modelLabel}
                            </span>
                          </span>
                        </>
                      );
                      return (
                        <li
                          key={`${member.index}:${member.name}`}
                          className="flex min-w-0 items-center gap-0.5 rounded-lg"
                        >
                          {hasPrivateBranch ? (
                            <ThreadDetailsControl
                              part="row"
                              multiline
                              tone={isPrivateActive ? "primary" : "muted"}
                              className="min-w-0 flex-1"
                              onClick={() => {
                                props.onViewAudience([member.index]);
                                props.onCloseMobile?.();
                              }}
                            >
                              {memberInfo}
                            </ThreadDetailsControl>
                          ) : (
                            <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-xs">
                              {memberInfo}
                            </div>
                          )}
                          <div className="flex shrink-0 items-center gap-0.5 pe-1">
                            {hasPrivateBranch ? (
                              <SharedTooltipTrigger
                                render={
                                  <ThreadDetailsControl
                                    size="icon-xs"
                                    variant="ghost"
                                    part="icon"
                                    tone={isPrivateActive ? "primary" : "muted"}
                                    aria-label={gt`Private chat history with ${{ name: member.name }}`}
                                    aria-pressed={isPrivateActive}
                                    onClick={() => {
                                      props.onViewAudience([member.index]);
                                      props.onCloseMobile?.();
                                    }}
                                  />
                                }
                                label={gt`Private chat history with ${{ name: member.name }}`}
                                side="right"
                              >
                                <LockKeyholeIcon className="size-3.5" aria-hidden />
                              </SharedTooltipTrigger>
                            ) : null}
                            {props.onRestoreMember ? (
                              <SharedTooltipTrigger
                                render={
                                  <span className="inline-flex">
                                    <Button
                                      size="xs"
                                      variant="ghost-muted"
                                      disabled={!canManageMembers}
                                      aria-label={gt`Restore ${{ name: member.name }}`}
                                      onClick={() => props.onRestoreMember?.(member.index)}
                                    >
                                      <RotateCcwIcon aria-hidden />
                                      <T context="restore removed discussion member">Restore</T>
                                    </Button>
                                  </span>
                                }
                                label={
                                  !canManageMembers && props.memberManageDisabledReason
                                    ? props.memberManageDisabledReason
                                    : gt`Restore ${{ name: member.name }} to discussion`
                                }
                                side="right"
                              />
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            ) : null}

            {showSummaryModelSection ? (
              <section
                aria-labelledby="discussion-room-summary-model-heading"
                className="space-y-1 border-t border-border/60 pt-3"
              >
                <div className="flex min-h-6 items-center justify-between gap-2 px-1.5">
                  <h3
                    id="discussion-room-summary-model-heading"
                    className="min-w-0 truncate text-2xs font-medium text-muted-foreground select-none"
                  >
                    <T>Summary model</T>
                  </h3>
                </div>
                <DiscussionSummaryModelRow
                  environmentId={props.environmentId}
                  gitCwd={props.gitCwd}
                  summaryModel={summaryModel}
                  providers={props.providers}
                  pickerProviders={summaryPickerProviders}
                  options={props.options}
                  pickerOptions={pickerOptions}
                  effortDisplay={effortDisplay}
                  canEdit={canEditSummaryModel}
                  disabledReason={summaryModelDisabledReason}
                  updating={updatingSummaryModel}
                  pickerOpen={effectiveSummaryPickerOpen}
                  popupSide={popupSide}
                  onPickerOpenChange={(nextOpen) => {
                    if (nextOpen) {
                      setOpenMemberPickerIndex(null);
                      setAddMemberPickerOpen(false);
                    }
                    setSummaryPickerOpen(nextOpen);
                  }}
                  onSummaryModelChange={props.onSummaryModelChange}
                  onOpenProviderSetup={props.onOpenProviderSetup}
                />
              </section>
            ) : null}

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
                      openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
                        props.workspace.keybindings,
                        "editor.openFavorite",
                      )}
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
                            if (!props.baseRef || !navigator.clipboard?.writeText) return;
                            void navigator.clipboard
                              .writeText(props.baseRef)
                              .then(() => {
                                setCopiedSha(true);
                                setTimeout(() => setCopiedSha(false), 1200);
                              })
                              .catch(() => {});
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

      {activePendingRemoveItem !== null ? (
        <RemoveImplementationDialog
          environmentId={props.environmentId}
          item={activePendingRemoveItem}
          removing={removingThreadId !== null}
          canUnlink={props.onUnlinkImplementationThread !== undefined}
          canDelete={props.onDeleteImplementationThread !== undefined}
          onClose={() => {
            if (removingThreadId === null) setPendingRemoveItem(null);
          }}
          onUnlink={() => void runRemoveImplementation(activePendingRemoveItem, "unlink")}
          onDelete={() => void runRemoveImplementation(activePendingRemoveItem, "delete")}
        />
      ) : null}
    </TooltipProvider>
  );
}

function RemoveImplementationDialog({
  environmentId,
  item,
  removing,
  canUnlink,
  canDelete,
  onClose,
  onUnlink,
  onDelete,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: DiscussionLinkableImplementation;
  readonly removing: boolean;
  readonly canUnlink: boolean;
  readonly canDelete: boolean;
  readonly onClose: () => void;
  readonly onUnlink: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const hasOperateScope = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canDeleteThread = canDelete && hasOperateScope;
  const label = item.link.label?.trim() || item.thread?.title.trim() || gt`Implementation`;

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !removing) {
          onClose();
        }
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Remove implementation</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {canDeleteThread
              ? gt`Delete the implementation thread for ${{ label }} or only remove it from this discussion?`
              : gt`Remove ${{ label }} from this discussion's implementation list?`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={removing} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {canUnlink ? (
            <Button variant="outline" disabled={removing} onClick={onUnlink}>
              <T>Remove from list</T>
            </Button>
          ) : null}
          {canDeleteThread ? (
            <Button variant="destructive" disabled={removing} onClick={onDelete}>
              <T>Delete thread</T>
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
