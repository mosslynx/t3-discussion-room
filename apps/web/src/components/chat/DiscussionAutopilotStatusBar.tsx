import { useAtomValue } from "@effect/atom-react";
import {
  deriveDiscussionAutopilotDisplay,
  formatDiscussionAutopilotBindingFieldLabel,
  formatDiscussionAutopilotInteractionModeLabel,
  formatDiscussionAutopilotModelOptionsSummary,
  resolveAutopilotDeliveryCompareBase,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveDiscussionAccountDisplay } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  DiscussionAutopilotBindingChangeField,
  DiscussionAutopilotRecord,
  DiscussionAutopilotResumePreflightResult,
} from "@t3tools/contracts/workflow";
import * as Atom from "effect/reactivity/Atom";
import { type M, part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BotIcon,
  CheckCircle2Icon,
  MergeIcon,
  OctagonXIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useQuietThreadShell } from "../../state/entities";
import { vcsEnvironment } from "../../state/vcs";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ComposerBanner, type ComposerBannerVariant } from "./ComposerBanner";
import { DiscussionImplementationMergeDialog } from "./DiscussionImplementationMergeDialog";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";

const FALSE_PERMISSION_ATOM = Atom.make(false);

export interface DiscussionAutopilotBindingChangeRow {
  readonly field: DiscussionAutopilotBindingChangeField;
  readonly label: string;
  readonly previous: string;
  readonly current: string;
}

export function formatDiscussionAutopilotBindingChanges(input: {
  readonly preflight: DiscussionAutopilotResumePreflightResult | null | undefined;
  readonly providers?: ReadonlyArray<ProviderInstanceEntry> | undefined;
  readonly options?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>> | undefined;
  readonly resolve: M;
}): ReadonlyArray<DiscussionAutopilotBindingChangeRow> {
  if (!input.preflight || input.preflight._tag !== "reauthorize") return [];
  const providers = input.providers ?? [];
  const { previousBinding, currentBinding, changedFields } = input.preflight;
  const formatModelName = (instanceId: ProviderInstanceId, model: string) =>
    input.options?.get(instanceId)?.find((item) => item.slug === model)?.name ?? model;
  return changedFields.map((field) => {
    const label = formatDiscussionAutopilotBindingFieldLabel(field, input.resolve);
    switch (field) {
      case "instance":
        return {
          field,
          label,
          previous: resolveDiscussionAccountDisplay({
            instanceId: previousBinding.modelSelection.instanceId,
            providers,
          }).fullLabel,
          current: resolveDiscussionAccountDisplay({
            instanceId: currentBinding.modelSelection.instanceId,
            providers,
          }).fullLabel,
        };
      case "model":
        return {
          field,
          label,
          previous: formatModelName(
            previousBinding.modelSelection.instanceId,
            previousBinding.modelSelection.model,
          ),
          current: formatModelName(
            currentBinding.modelSelection.instanceId,
            currentBinding.modelSelection.model,
          ),
        };
      case "modelOptions":
        return {
          field,
          label,
          previous: formatDiscussionAutopilotModelOptionsSummary(
            previousBinding.modelSelection.options,
            input.resolve,
          ),
          current: formatDiscussionAutopilotModelOptionsSummary(
            currentBinding.modelSelection.options,
            input.resolve,
          ),
        };
      case "runtimeMode":
        return {
          field,
          label,
          previous: resolveRuntimeModeOption(previousBinding.runtimeMode, input.resolve).label,
          current: resolveRuntimeModeOption(currentBinding.runtimeMode, input.resolve).label,
        };
      case "interactionMode":
        return {
          field,
          label,
          previous: formatDiscussionAutopilotInteractionModeLabel(
            previousBinding.interactionMode,
            input.resolve,
          ),
          current: formatDiscussionAutopilotInteractionModeLabel(
            currentBinding.interactionMode,
            input.resolve,
          ),
        };
    }
  });
}

export interface DiscussionAutopilotStatusBarProps {
  readonly environmentId?: EnvironmentId | undefined;
  readonly gitCwd?: string | null | undefined;
  readonly record: DiscussionAutopilotRecord;
  readonly hasPendingDiscussionRequest?: boolean | undefined;
  readonly resumePreflight?: DiscussionAutopilotResumePreflightResult | null | undefined;
  readonly providers?: ReadonlyArray<ProviderInstanceEntry> | undefined;
  readonly options?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>> | undefined;
  readonly canMutate: boolean;
  readonly canStopActive: boolean;
  readonly mutating: boolean;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onMergeThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onEditRule?: (() => void) | undefined;
  readonly onPause?: (() => void) | undefined;
  readonly onResume?: (() => void) | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly onStart?: (() => void) | undefined;
}

export function DiscussionAutopilotStatusBar({
  environmentId,
  gitCwd,
  record,
  hasPendingDiscussionRequest,
  resumePreflight,
  providers,
  options,
  canMutate,
  canStopActive,
  mutating,
  onOpenThread,
  onMergeThread,
  onEditRule,
  onPause,
  onResume,
  onStop,
  onStart,
}: DiscussionAutopilotStatusBarProps) {
  const gt = useGT();
  const m = useMessages();
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const canMergeBranch = useAtomValue(
    environmentId !== undefined
      ? vcsEnvironment.mergeBranch.permissionAtom(environmentId)
      : FALSE_PERMISSION_ATOM,
  );
  const deliveredThreadRef =
    record.status === "delivered" &&
    environmentId !== undefined &&
    record.activeThreadId !== undefined
      ? scopeThreadRef(environmentId, record.activeThreadId)
      : null;
  const deliveredThreadShell = useQuietThreadShell(deliveredThreadRef);
  const display = deriveDiscussionAutopilotDisplay(record, m, {
    hasPendingDiscussionRequest,
    resumePreflight,
  });
  if (!display) return null;
  const bindingChanges =
    record.status === "paused" && display.resumeActionKind === "reauthorize"
      ? formatDiscussionAutopilotBindingChanges({
          preflight: resumePreflight,
          providers,
          options,
          resolve: m,
        })
      : [];

  const bannerVariant: ComposerBannerVariant = display.tone;
  const badgeVariant =
    display.tone === "warning"
      ? "warning"
      : display.tone === "success"
        ? "success"
        : display.tone === "info"
          ? "info"
          : "secondary";

  const statusIcon =
    record.status === "delivered" ? (
      <CheckCircle2Icon className="text-success" aria-hidden />
    ) : record.status === "stopped" ? (
      <SquareIcon className="text-muted-foreground" aria-hidden />
    ) : display.tone === "warning" ? (
      <AlertTriangleIcon className="text-warning" aria-hidden />
    ) : (
      <BotIcon className="text-info" aria-hidden />
    );

  const counterSegments: string[] = [];
  if (record.discussionRoundCount > 0) {
    counterSegments.push(
      gt`${plural(
        { count: record.discussionRoundCount },
        {
          one: part`${{ count: record.discussionRoundCount }} round`,
          other: part`${{ count: record.discussionRoundCount }} rounds`,
        },
      )}`,
    );
  }
  if (record.stageCount > 0) {
    counterSegments.push(
      gt`${plural(
        { count: record.stageCount },
        {
          one: part`${{ count: record.stageCount }} stage`,
          other: part`${{ count: record.stageCount }} stages`,
        },
      )}`,
    );
  }
  if (record.revisionCount > 0) {
    counterSegments.push(
      gt`${plural(
        { count: record.revisionCount },
        {
          one: part`${{ count: record.revisionCount }} revision`,
          other: part`${{ count: record.revisionCount }} revisions`,
        },
      )}`,
    );
  }
  const countersLabel = counterSegments.length > 0 ? counterSegments.join(" · ") : null;

  const isWaitingOnUser =
    record.status === "waiting_on_user" ||
    (record.status === "running" &&
      record.phase === "discussing" &&
      hasPendingDiscussionRequest === true);
  const isRunningOrWaiting = record.status === "running" || isWaitingOnUser;
  const deliveredBranch = deliveredThreadShell?.branch?.trim() || null;
  const deliveredWorktreePath = deliveredThreadShell?.worktreePath?.trim() || null;
  const canOpenBuiltInMerge =
    record.status === "delivered" &&
    environmentId !== undefined &&
    gitCwd != null &&
    record.activeThreadId !== undefined &&
    canMergeBranch &&
    deliveredWorktreePath !== null &&
    deliveredBranch !== null;
  const showMerge =
    record.status === "delivered" &&
    record.activeThreadId !== undefined &&
    ((onMergeThread !== undefined && (environmentId !== undefined ? canMergeBranch : canMutate)) ||
      canOpenBuiltInMerge);
  const deliveryCompare = resolveAutopilotDeliveryCompareBase(record);
  const showOpenThread = record.activeThreadId !== undefined && onOpenThread !== undefined;
  const showEditRule = canMutate && display.canEditRule && onEditRule !== undefined;
  const showPause = canMutate && display.canPause && onPause !== undefined;
  const showResume = canMutate && display.canResume && onResume !== undefined;
  const showStop = canStopActive && display.canStop && onStop !== undefined;
  const showStart = canMutate && display.canStart && onStart !== undefined;
  const hasActions =
    showMerge || showOpenThread || showEditRule || showPause || showResume || showStop || showStart;

  const pauseRule = [
    record.pauseAfterStagePass ? gt`Pause before starting the next stage` : null,
    record.pauseRule,
  ]
    .filter(Boolean)
    .join(" · ");
  const hasBodyContent = Boolean(
    display.description ||
    bindingChanges.length > 0 ||
    record.pauseEvidence ||
    pauseRule ||
    display.canEditRule,
  );

  return (
    <div
      className="mb-2"
      data-discussion-autopilot-status={isWaitingOnUser ? "waiting_on_user" : record.status}
      data-discussion-autopilot-phase={record.phase}
    >
      <ComposerBanner.Root
        detached
        density="comfortable"
        variant={bannerVariant}
        role={display.tone === "warning" ? "alert" : "status"}
      >
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start">
            {statusIcon}
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="font-medium text-foreground">{display.title}</span>
            <Badge size="sm" variant={badgeVariant}>
              {display.badge}
            </Badge>
            {countersLabel ? (
              <span className="text-2xs text-muted-foreground tabular-nums">{countersLabel}</span>
            ) : null}
          </ComposerBanner.Content>
          {hasActions ? (
            <ComposerBanner.Actions>
              {showMerge ? (
                <Button
                  size="xs"
                  variant="default"
                  disabled={mutating}
                  onClick={() => {
                    if (onMergeThread) {
                      onMergeThread(record.activeThreadId!);
                    } else {
                      setMergeDialogOpen(true);
                    }
                  }}
                >
                  <MergeIcon aria-hidden />
                  <T>Merge…</T>
                </Button>
              ) : null}
              {showOpenThread ? (
                <Button
                  size="xs"
                  variant={isWaitingOnUser ? "default" : "ghost"}
                  onClick={() => onOpenThread(record.activeThreadId!)}
                >
                  <T>Open thread</T>
                  <ArrowRightIcon aria-hidden />
                </Button>
              ) : null}
              {showEditRule ? (
                <Button size="xs" variant="ghost-muted" disabled={mutating} onClick={onEditRule}>
                  <PencilIcon aria-hidden />
                  <T>Edit rule</T>
                </Button>
              ) : null}
              {showPause ? (
                <Button size="xs" variant="outline" disabled={mutating} onClick={onPause}>
                  <PauseIcon aria-hidden />
                  <T context="verb, pauses discussion autopilot">Pause</T>
                </Button>
              ) : null}
              {showResume ? (
                <Button size="xs" variant="default" disabled={mutating} onClick={onResume}>
                  <PlayIcon aria-hidden />
                  {display.resumeActionKind === "reauthorize" ? (
                    <T>Confirm &amp; resume</T>
                  ) : (
                    <T context="verb, resumes discussion autopilot">Resume</T>
                  )}
                </Button>
              ) : null}
              {showStop ? (
                <Button
                  size="xs"
                  variant={isRunningOrWaiting ? "destructive" : "destructive-outline"}
                  disabled={mutating}
                  onClick={onStop}
                >
                  <OctagonXIcon aria-hidden />
                  {isRunningOrWaiting ? (
                    <T>Emergency stop</T>
                  ) : (
                    <T context="verb, stops discussion autopilot">Stop</T>
                  )}
                </Button>
              ) : null}
              {showStart ? (
                <Button size="xs" variant="outline" disabled={mutating} onClick={onStart}>
                  <BotIcon aria-hidden />
                  <T>Autopilot…</T>
                </Button>
              ) : null}
            </ComposerBanner.Actions>
          ) : null}
        </ComposerBanner.Row>

        {hasBodyContent ? (
          <ComposerBanner.Body className="space-y-1.5 pe-2 pt-1 pb-1 text-2xs leading-relaxed">
            {display.description ? (
              <p
                data-discussion-autopilot-description="true"
                dir="auto"
                className={
                  record.status === "delivered" && record.deliverySummary
                    ? "max-h-36 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-foreground/90"
                    : isWaitingOnUser
                      ? "wrap-anywhere text-foreground"
                      : "wrap-anywhere text-muted-foreground"
                }
              >
                {display.description}
              </p>
            ) : null}
            {bindingChanges.length > 0 ? (
              <ul
                data-discussion-autopilot-binding-changes="true"
                className="m-0 flex list-none flex-col gap-1 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-foreground"
              >
                {bindingChanges.map((change) => (
                  <li
                    key={change.field}
                    className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-2xs"
                  >
                    <span className="font-medium text-warning-foreground">{change.label}:</span>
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
            ) : null}
            {record.pauseEvidence ? (
              <p
                data-discussion-autopilot-evidence="true"
                dir="auto"
                className="rounded-md border border-warning/35 bg-warning/10 px-2 py-1 whitespace-pre-wrap wrap-anywhere text-foreground"
              >
                <span className="font-medium text-warning-foreground">
                  <T>Matched evidence:</T>
                </span>{" "}
                {record.pauseEvidence}
              </p>
            ) : null}
            {pauseRule ? (
              <p
                data-discussion-autopilot-rule="true"
                dir="auto"
                className="wrap-anywhere text-muted-foreground"
              >
                <span className="font-medium text-foreground/85">
                  <T>Pause rule:</T>
                </span>{" "}
                {pauseRule}
              </p>
            ) : display.canEditRule ? (
              <p className="text-muted-foreground/80">
                <T>Pause rule: None (runs autonomously to completion)</T>
              </p>
            ) : null}
          </ComposerBanner.Body>
        ) : null}
      </ComposerBanner.Root>
      {mergeDialogOpen &&
      canOpenBuiltInMerge &&
      environmentId !== undefined &&
      gitCwd != null &&
      record.activeThreadId !== undefined &&
      deliveredBranch !== null ? (
        <DiscussionImplementationMergeDialog
          environmentId={environmentId}
          target={{
            threadId: record.activeThreadId,
            label: deliveredThreadShell?.title.trim() || gt`Implementation`,
            projectCwd: gitCwd,
            worktreePath: deliveredWorktreePath,
            branch: deliveredBranch,
            compareTargetRef: deliveryCompare.refName ?? deliveryCompare.oid,
          }}
          onClose={() => setMergeDialogOpen(false)}
        />
      ) : null}
    </div>
  );
}
