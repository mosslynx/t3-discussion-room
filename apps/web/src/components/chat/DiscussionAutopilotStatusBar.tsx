import { deriveDiscussionAutopilotDisplay } from "@t3tools/client-runtime/discussion";
import type { DiscussionAutopilotRecord, ThreadId } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BotIcon,
  CheckCircle2Icon,
  OctagonXIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ComposerBanner, type ComposerBannerVariant } from "./ComposerBanner";

export interface DiscussionAutopilotStatusBarProps {
  readonly record: DiscussionAutopilotRecord;
  readonly hasPendingDiscussionRequest?: boolean | undefined;
  readonly canMutate: boolean;
  readonly canStopActive: boolean;
  readonly mutating: boolean;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onEditRule?: (() => void) | undefined;
  readonly onPause?: (() => void) | undefined;
  readonly onResume?: (() => void) | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly onStart?: (() => void) | undefined;
}

export function DiscussionAutopilotStatusBar({
  record,
  hasPendingDiscussionRequest,
  canMutate,
  canStopActive,
  mutating,
  onOpenThread,
  onEditRule,
  onPause,
  onResume,
  onStop,
  onStart,
}: DiscussionAutopilotStatusBarProps) {
  const gt = useGT();
  const m = useMessages();
  const display = deriveDiscussionAutopilotDisplay(record, m, { hasPendingDiscussionRequest });
  if (!display) return null;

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
  const showOpenThread = record.activeThreadId !== undefined && onOpenThread !== undefined;
  const showEditRule = canMutate && display.canEditRule && onEditRule !== undefined;
  const showPause = canMutate && display.canPause && onPause !== undefined;
  const showResume = canMutate && display.canResume && onResume !== undefined;
  const showStop = canStopActive && display.canStop && onStop !== undefined;
  const showStart = canMutate && display.canStart && onStart !== undefined;
  const hasActions =
    showOpenThread || showEditRule || showPause || showResume || showStop || showStart;

  const hasBodyContent = Boolean(
    display.description || record.pauseEvidence || record.pauseRule || display.canEditRule,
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
                  <T context="verb, resumes discussion autopilot">Resume</T>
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
            {record.pauseRule ? (
              <p
                data-discussion-autopilot-rule="true"
                dir="auto"
                className="wrap-anywhere text-muted-foreground"
              >
                <span className="font-medium text-foreground/85">
                  <T>Pause rule:</T>
                </span>{" "}
                {record.pauseRule}
              </p>
            ) : display.canEditRule ? (
              <p className="text-muted-foreground/80">
                <T>Pause rule: None (runs autonomously to completion)</T>
              </p>
            ) : null}
          </ComposerBanner.Body>
        ) : null}
      </ComposerBanner.Root>
    </div>
  );
}
