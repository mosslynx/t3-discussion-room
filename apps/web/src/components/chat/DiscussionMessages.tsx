import {
  DISCUSSION_PASS,
  discussionAudienceOf,
  type ChatAttachment,
  type DiscussionInput,
  type DiscussionMessage,
  type DiscussionReviewSnapshot,
  type DiscussionStageReviewRecord,
  discussionMessageStep,
  discussionScope,
  discussionSummaryStep,
  indexDiscussionStageReviews,
  isDiscussionValidReplyText,
  resolveDiscussionReviewSnapshot,
  resolveDiscussionRoster,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  ThreadId,
  type WorkflowStep,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import {
  appendMissingStageVerdictBlockers,
  deriveDiscussionStageReviewDisplay,
  formatDiscussionDeliveryBadge,
  formatDiscussionDeliveryTooltip,
  formatDiscussionPreSendFailureReason,
  formatDiscussionStageReviewReason,
  formatDiscussionStageReviewSkippedScreenshots,
  formatDiscussionScreenshotImport,
  isDefaultDiscussionStageReviewStage,
  resolveDiscussionMemberDelivery,
  resolveDiscussionMissingReplyReason,
  resolveDiscussionTurnDeliveries,
  stageReviewAcceptance,
  stageReviewNeedsOverride,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  BotIcon,
  CheckCircle2Icon,
  Columns2Icon,
  GitBranchIcon,
  ImageIcon,
  ListIcon,
  LockKeyholeIcon,
  MergeIcon,
  MessagesSquareIcon,
  PanelLeftIcon,
  PlayIcon,
  QuoteIcon,
  ReplyIcon,
  ShareIcon,
  UsersIcon,
  ChevronDownIcon,
  CopyIcon,
  CheckIcon,
  ChevronRightIcon,
  PaperclipIcon,
} from "lucide-react";
import {
  use,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useAssetUrlState } from "../../assets/assetUrls";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadShell } from "../../state/entities";
import ChatMarkdown from "../ChatMarkdown";
import { AttachmentImage } from "../media/AttachmentImage";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";
import { ChatCanvasTimelineContext } from "./ChatCanvasContext";
import { MarkdownFindContext } from "./markdownFindContext";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ScrollToEndButton } from "./TimelineOverlays";
import {
  describeDiscussionReviewSnapshot,
  discussionBranchContext,
  discussionDefaultSummaryMember,
  discussionFindRevealTargets,
  discussionPlainSummary,
  discussionProcessCollapseDefault,
  discussionReplyChainPreview,
  discussionReplyTo,
  discussionRunningScopes,
  discussionStepEnvironmentId,
  discussionStepTimestamp,
  discussionSummaryMarkdown,
  discussionTurnSummary,
  discussionTurnTimestamp,
  discussionVisibleTurnFromRects,
  independentTurnState,
  isDiscussionPublicTurn,
  isDiscussionTurnRunning,
  shouldShowDiscussionScrollToBottom,
  type DiscussionDraftQuote,
  type DiscussionFindMatch,
  type DiscussionJumpTarget,
  type DiscussionLinkableImplementation,
  type DiscussionTimeline,
  type DiscussionSource,
} from "./discussion.logic";
import { DiscussionSelectionToolbar } from "./DiscussionSelectionToolbar";
import {
  DiscussionMemberMentionText,
  DiscussionMentionMembersContext,
  discussionMemberMentionTextClass,
  findDiscussionMemberIndexByName,
} from "./DiscussionMemberMention";
import {
  DiscussionRoundSummaryCard,
  DiscussionSummaryMemberList,
} from "./DiscussionRoundSummaryCard";
import type { Audience } from "./DiscussionShare";
import { SourcePreview } from "./DiscussionShare";
import { DiscussionTurn } from "./DiscussionTurn";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { expandedImageKey, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { useThreadFindHighlights } from "./threadFindHighlights";

export const discussionIcons = {
  single: LockKeyholeIcon,
  independent: Columns2Icon,
  public: MessagesSquareIcon,
  group: UsersIcon,
};

const BRANCH_CONTEXT_RECENT_LIMIT = 3;
const REPLY_TO_MARKER = "\uE000";

function formatDiscussionTimestamp(
  timestamp: string | null | undefined,
  timestampFormat: TimestampFormat,
  messages: ReturnType<typeof useMessages>,
): { readonly dateTime: string; readonly label: string; readonly tooltip: string } | null {
  if (!timestamp) return null;
  const label = formatDayAwareTimestamp(timestamp, timestampFormat, undefined, undefined, messages);
  if (!label) return null;
  return {
    dateTime: timestamp,
    label,
    tooltip: formatChatTimestampTooltip(timestamp, timestampFormat, messages),
  };
}

function renderColoredReplyTo(
  translatedLabel: string,
  replyTo: string | null | undefined,
  replyToIndex: number,
): ReactNode {
  if (!replyTo || replyToIndex < 0) return translatedLabel;
  const markerIndex = translatedLabel.indexOf(REPLY_TO_MARKER);
  if (markerIndex < 0) return translatedLabel;
  return (
    <>
      {translatedLabel.slice(0, markerIndex)}
      <span className={cn("font-medium", discussionMemberMentionTextClass(replyToIndex))}>
        {replyTo}
      </span>
      {translatedLabel.slice(markerIndex + REPLY_TO_MARKER.length)}
    </>
  );
}

function DiscussionUserBubble({
  rowId,
  findActive,
  message,
  text,
  byId,
  quotes,
  members,
}: {
  rowId: string;
  findActive: boolean;
  message: DiscussionMessage;
  text: string;
  byId: ReadonlyMap<string, DiscussionSource>;
  quotes: ReadonlyMap<string, { member: number; step?: WorkflowStep | undefined }>;
  members: DiscussionInput["participants"];
}) {
  const gt = useGT();
  const context =
    message.materials?.context?.records.filter(
      (record) => record.kind !== "image" && record.kind !== "file",
    ) ?? [];
  return (
    <div
      data-timeline-row-id={rowId}
      data-find-active={findActive ? "true" : undefined}
      className={cn(
        "rounded-2xl bg-message px-4 py-2.5 text-sm leading-relaxed wrap-anywhere text-message-foreground transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
        findActive && "ring-2 ring-primary/40 ring-offset-2 ring-offset-background",
      )}
      dir="auto"
    >
      {message.autopilotTurn ? (
        <div className="mb-1.5 flex items-center gap-1.5">
          <Badge size="sm" variant="info">
            <BotIcon aria-hidden />
            {message.autopilotTurn.kind === "final_audit" ? (
              <T>Autopilot · Final audit</T>
            ) : message.autopilotTurn.kind === "stage_review" ? (
              <T>Autopilot · Stage review</T>
            ) : (
              <T>Autopilot · Planning</T>
            )}
          </Badge>
        </div>
      ) : null}
      {message.shares?.map((id) => {
        const source = byId.get(id);
        if (!source) return null;
        const summary = discussionPlainSummary(source.text);
        return (
          <details key={id} className="mb-2 border-l-2 pl-2">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              {source.author ?? gt`You`} · {summary.slice(0, 60)}
              {summary.length > 60 ? "…" : null}
            </summary>
            <SourcePreview source={source} />
          </details>
        );
      })}
      {message.materials?.attachments.length ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {message.materials.attachments.map((file) => (
            <span
              key={file.id}
              className="inline-flex items-center gap-1 rounded-md border bg-background/60 px-2 py-0.5 text-xs text-muted-foreground"
            >
              <PaperclipIcon className="size-3 shrink-0" />
              <span className="wrap-anywhere">{file.name}</span>
            </span>
          ))}
        </div>
      ) : null}
      {context.map((record) => (
        <details key={record.contextId} className="mb-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">{record.label}</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {"text" in record && record.kind === "terminal"
              ? record.text
              : "diff" in record
                ? record.text + "\n" + record.diff
                : "path" in record
                  ? record.path
                  : "name" in record
                    ? record.name
                    : JSON.stringify(record, null, 2)}
          </pre>
        </details>
      ))}
      {message.quotes.map((id) => {
        const reply = quotes.get(id);
        if (!reply || typeof reply.step?.result !== "string") return null;
        const summary = discussionPlainSummary(reply.step.result);
        return (
          <details key={id} className="mb-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {members[reply.member]?.name} · {summary.slice(0, 60)}
              {summary.length > 60 ? "…" : null}
            </summary>
            <div className="mt-1 whitespace-pre-wrap">{reply.step.result}</div>
          </details>
        );
      })}
      <div
        dir="auto"
        data-thread-find-text="true"
        data-discussion-quote-source={rowId}
        data-discussion-quote-author=""
        className="whitespace-pre-wrap"
      >
        <DiscussionMemberMentionText text={text} members={members} />
      </div>
    </div>
  );
}

function DiscussionReviewSnapshotBadge({
  snapshot,
  members,
}: {
  readonly snapshot: DiscussionReviewSnapshot;
  readonly members: DiscussionInput["participants"];
}) {
  const gt = useGT();
  const info = describeDiscussionReviewSnapshot(snapshot, members);
  const targetLabel = info.branch
    ? info.dirty
      ? gt`Reviewed ${{ branch: info.branch }} (uncommitted)`
      : gt`Reviewed ${{ branch: info.branch }}`
    : info.shortSha
      ? info.dirty
        ? gt`Reviewed ${{ sha: info.shortSha }} (uncommitted)`
        : gt`Reviewed ${{ sha: info.shortSha }}`
      : gt`Reviewed changes`;

  const warningParts: string[] = [];
  if (info.dirtyMembers.length > 0) {
    warningParts.push(
      gt`${{ members: info.dirtyMembers.join(", ") }} kept local edits (inline diff)`,
    );
  }
  if (info.failedMembers.length > 0) {
    warningParts.push(gt`${{ members: info.failedMembers.join(", ") }} sync failed (inline diff)`);
  }
  if (info.nonGitMembers.length > 0) {
    warningParts.push(gt`${{ members: info.nonGitMembers.join(", ") }} non-Git (inline diff)`);
  }

  const syncNote = info.allUnsynced
    ? info.affectedMembers.length > 0
      ? gt`Not synced: ${{ members: info.affectedMembers.join(", ") }} (inline diff)`
      : gt`Not synced (inline diff)`
    : info.hasWarnings
      ? warningParts.join(", ")
      : info.shortSha && info.syncedCount > 0
        ? gt`Synced to ${{ sha: info.shortSha }}`
        : null;

  const badgeText = syncNote ? `${targetLabel} · ${syncNote}` : targetLabel;
  const detailedNote = warningParts.length > 0 ? warningParts.join(", ") : syncNote;
  const tooltipBase = detailedNote ? `${targetLabel} · ${detailedNote}` : targetLabel;
  const tooltipText =
    snapshot.targetOid && info.shortSha && snapshot.targetOid !== info.shortSha
      ? `${tooltipBase} (${snapshot.targetOid.slice(0, 12)})`
      : tooltipBase;
  const showWarningStyle = info.allUnsynced || info.hasWarnings;

  return (
    <SharedTooltipTrigger
      render={
        <Badge
          size="sm"
          variant={showWarningStyle ? "warning" : "secondary"}
          data-discussion-review-badge="true"
          className="max-w-full"
        />
      }
      label={tooltipText}
    >
      {showWarningStyle ? <AlertTriangleIcon aria-hidden /> : <GitBranchIcon aria-hidden />}
      <span className="truncate">{badgeText}</span>
    </SharedTooltipTrigger>
  );
}

function toKeyedStageReportLines(
  section: string,
  items: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return items.map((text) => {
    const next = (counts.get(text) ?? 0) + 1;
    counts.set(text, next);
    return { key: `${section}:${text}:${next}`, text };
  });
}

function DiscussionStageScreenshotTile({
  environmentId,
  attachment,
  onExpand,
}: {
  readonly environmentId: EnvironmentId;
  readonly attachment: Extract<ChatAttachment, { readonly type: "image" }>;
  readonly onExpand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const resource = {
    _tag: "attachment" as const,
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
  };
  const assetUrl = useAssetUrlState(environmentId, resource);
  const resolvedUrl = assetUrl._tag === "Success" ? assetUrl.url : null;

  return (
    <button
      type="button"
      disabled={resolvedUrl === null}
      onClick={() => {
        if (resolvedUrl === null) return;
        onExpand({
          images: [
            {
              src: resolvedUrl,
              name: attachment.name,
              mimeType: attachment.mimeType,
              actionsSource: {
                kind: "image",
                name: attachment.name,
                src: resolvedUrl,
                asset: { environmentId, resource },
              },
            },
          ],
          index: 0,
        });
      }}
      className="group/shot flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border border-border/60 bg-background/70 text-left transition-colors hover:border-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
      aria-label={gt`Inspect screenshot ${{ name: attachment.name }}`}
    >
      <div className="relative aspect-video w-full overflow-hidden bg-muted/40">
        {resolvedUrl ? (
          <AttachmentImage
            src={resolvedUrl}
            alt={attachment.name}
            name={attachment.name}
            mimeType={attachment.mimeType}
            className="size-full object-contain p-1 transition-transform duration-200 group-hover/shot:scale-[1.02]"
          />
        ) : (
          <div className="flex size-full items-center justify-center text-muted-foreground">
            <ImageIcon className="size-4" aria-hidden />
          </div>
        )}
      </div>
      <span className="truncate px-2 py-1 text-2xs text-muted-foreground" dir="auto">
        {attachment.name}
      </span>
    </button>
  );
}

function DiscussionStageHandoffCard({
  rowId,
  findActive,
  environmentId,
  message,
  turnReviewSnapshot,
  members,
  timestamp,
  onOpenImplementationThread,
  onExpandImage,
}: {
  readonly rowId: string;
  readonly findActive: boolean;
  readonly environmentId: EnvironmentId;
  readonly message: DiscussionMessage;
  readonly turnReviewSnapshot: DiscussionReviewSnapshot | null;
  readonly members: DiscussionInput["participants"];
  readonly timestamp: {
    readonly dateTime: string;
    readonly label: string;
    readonly tooltip: string;
  } | null;
  readonly onOpenImplementationThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const reviewTarget = message.reviewTarget;
  if (!reviewTarget?.stageReviewId) return null;
  const report = reviewTarget.report;
  const customStageLabel = isDefaultDiscussionStageReviewStage(reviewTarget.stage)
    ? null
    : (reviewTarget.stage?.trim() ?? null);
  const branchLabel = reviewTarget.frozenBranch ?? turnReviewSnapshot?.branch ?? null;
  const shortSha =
    (reviewTarget.frozenTargetOid ?? turnReviewSnapshot?.targetOid)?.slice(0, 7) ?? null;
  const refLabel = [branchLabel, shortSha].filter(Boolean).join(" · ") || null;
  const imageAttachments = (message.materials?.attachments ?? []).filter(
    (attachment): attachment is Extract<ChatAttachment, { readonly type: "image" }> =>
      attachment.type === "image",
  );
  const skippedOutsideRootScreenshots = reviewTarget.skippedOutsideRootScreenshotCount ?? 0;
  const reportStatusBadge =
    report?.status === "ready_for_review"
      ? { label: gt`Ready for review`, variant: "success" as const }
      : report?.status === "partial"
        ? { label: gt`Partial progress`, variant: "warning" as const }
        : report?.status === "blocked"
          ? { label: gt`Blocked`, variant: "error" as const }
          : null;

  return (
    <section
      data-timeline-row-id={rowId}
      data-discussion-stage-handoff={reviewTarget.stageReviewId}
      data-find-active={findActive ? "true" : undefined}
      className={cn(
        "overflow-hidden rounded-xl border border-border/75 bg-card/80 shadow-xs transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
        findActive && "ring-2 ring-primary/40 ring-offset-2 ring-offset-background",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-3.5 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <GitBranchIcon className="size-3.5 shrink-0 text-info" aria-hidden />
          <span className="font-medium text-foreground">
            {reviewTarget.isFinalAudit === true ? <T>Final audit</T> : <T>Stage review</T>}
          </span>
          {reviewTarget.autopilotId ? (
            <Badge size="sm" variant="info">
              <BotIcon aria-hidden />
              <T>Autopilot</T>
            </Badge>
          ) : null}
          {customStageLabel ? (
            <Badge size="sm" variant="secondary" className="max-w-44">
              <span className="truncate">{customStageLabel}</span>
            </Badge>
          ) : null}
          {reportStatusBadge ? (
            <Badge size="sm" variant={reportStatusBadge.variant}>
              {reportStatusBadge.label}
            </Badge>
          ) : null}
          {refLabel ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{refLabel}</span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          {turnReviewSnapshot ? (
            <DiscussionReviewSnapshotBadge snapshot={turnReviewSnapshot} members={members} />
          ) : null}
          {onOpenImplementationThread ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => onOpenImplementationThread(reviewTarget.threadId)}
            >
              <T>Open thread</T>
              <ArrowRightIcon aria-hidden />
            </Button>
          ) : null}
          {timestamp ? (
            <SharedTooltipTrigger
              render={
                <time
                  dateTime={timestamp.dateTime}
                  className="shrink-0 text-xs text-muted-foreground tabular-nums"
                />
              }
              label={timestamp.tooltip}
              disabled={!timestamp.tooltip}
            >
              {timestamp.label}
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </div>

      <div className="space-y-3 px-3.5 py-3 text-sm" data-thread-find-text="true" dir="auto">
        {report ? (
          <>
            {reviewTarget.focus ? (
              <p className="rounded-lg border border-border/50 bg-muted/25 px-2.5 py-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground/85">
                  <T>Review focus:</T>
                </span>{" "}
                {reviewTarget.focus}
              </p>
            ) : null}
            <div className="grid gap-2.5 sm:grid-cols-2">
              {report.completed.length > 0 ? (
                <div className="space-y-1">
                  <h4 className="text-2xs font-medium text-muted-foreground">
                    <T>Completed</T>
                  </h4>
                  <ul className="space-y-1 text-xs leading-relaxed text-foreground/90">
                    {toKeyedStageReportLines("completed", report.completed).map((entry) => (
                      <li key={entry.key} className="flex items-start gap-1.5">
                        <CheckIcon className="mt-0.5 size-3 shrink-0 text-success" aria-hidden />
                        <span className="min-w-0 wrap-anywhere">{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {report.verification.length > 0 ? (
                <div className="space-y-1">
                  <h4 className="text-2xs font-medium text-muted-foreground">
                    <T>Verification</T>
                  </h4>
                  <ul className="space-y-1 text-xs leading-relaxed text-foreground/90">
                    {toKeyedStageReportLines("verification", report.verification).map((entry) => (
                      <li key={entry.key} className="flex items-start gap-1.5">
                        <CheckCircle2Icon
                          className="mt-0.5 size-3 shrink-0 text-info"
                          aria-hidden
                        />
                        <span className="min-w-0 wrap-anywhere">{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {report.deviations && report.deviations.length > 0 ? (
                <div className="space-y-1">
                  <h4 className="text-2xs font-medium text-warning">
                    <T>Deviations</T>
                  </h4>
                  <ul className="space-y-1 text-xs leading-relaxed text-foreground/90">
                    {toKeyedStageReportLines("deviations", report.deviations).map((entry) => (
                      <li key={entry.key} className="flex items-start gap-1.5">
                        <AlertTriangleIcon
                          className="mt-0.5 size-3 shrink-0 text-warning"
                          aria-hidden
                        />
                        <span className="min-w-0 wrap-anywhere">{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {report.openQuestions && report.openQuestions.length > 0 ? (
                <div className="space-y-1">
                  <h4 className="text-2xs font-medium text-info">
                    <T>Open questions</T>
                  </h4>
                  <ul className="space-y-1 text-xs leading-relaxed text-foreground/90">
                    {toKeyedStageReportLines("openQuestions", report.openQuestions).map((entry) => (
                      <li key={entry.key} className="flex items-start gap-1.5">
                        <AlertCircleIcon className="mt-0.5 size-3 shrink-0 text-info" aria-hidden />
                        <span className="min-w-0 wrap-anywhere">{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <p className="whitespace-pre-wrap leading-relaxed text-foreground">{message.question}</p>
        )}

        {imageAttachments.length > 0 ? (
          <div className="space-y-1.5">
            <h4 className="text-2xs font-medium text-muted-foreground">
              <T>Visual verification</T>
            </h4>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {imageAttachments.map((attachment) => (
                <DiscussionStageScreenshotTile
                  key={attachment.id}
                  environmentId={environmentId}
                  attachment={attachment}
                  onExpand={onExpandImage}
                />
              ))}
            </div>
          </div>
        ) : null}

        {reviewTarget.screenshotImport ? (
          <p className="text-2xs text-muted-foreground">
            {formatDiscussionScreenshotImport(reviewTarget, m)}
          </p>
        ) : null}
        {skippedOutsideRootScreenshots > 0 ? (
          <p
            data-discussion-stage-skipped-screenshots={skippedOutsideRootScreenshots}
            className="flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-2xs leading-relaxed text-warning"
          >
            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>
              {formatDiscussionStageReviewSkippedScreenshots(skippedOutsideRootScreenshots, m)}
            </span>
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/40 bg-muted/15 px-3.5 py-1.5 text-2xs text-muted-foreground">
        <span>
          {reviewTarget.frozenTargetOid != null ? (
            <T>Untrusted implementation report · Frozen snapshot</T>
          ) : (
            <T>Untrusted implementation report</T>
          )}
        </span>
      </div>
    </section>
  );
}

function DiscussionStageReviewConfirmationBar({
  stageReview,
  revisionDraftMarkdown,
  hasSummary,
  busy,
  onEditRevisions,
  onAccept,
  onCancel,
}: {
  readonly stageReview: DiscussionStageReviewRecord;
  readonly revisionDraftMarkdown: string | null;
  readonly hasSummary: boolean;
  readonly busy: boolean;
  readonly onEditRevisions?:
    | ((review: DiscussionStageReviewRecord, summaryMarkdown?: string | null) => void)
    | undefined;
  readonly onAccept?: ((review: DiscussionStageReviewRecord) => void) | undefined;
  readonly onCancel?: ((review: DiscussionStageReviewRecord) => void) | undefined;
}) {
  const m = useMessages();
  if (stageReview.status === "awaiting_confirmation") {
    const display = deriveDiscussionStageReviewDisplay({
      record: stageReview,
      hasSummary,
      resolve: m,
    });
    const isWarning = display.tone === "warning";
    const isPassed = display.tone === "success";
    const editRevisionsButton = onEditRevisions ? (
      <Button
        size="xs"
        variant={isPassed ? "outline" : "default"}
        disabled={busy}
        onClick={() =>
          onEditRevisions(
            stageReview,
            appendMissingStageVerdictBlockers(
              revisionDraftMarkdown,
              stageReview.verdict?.blockers,
              m,
            ),
          )
        }
      >
        <PlayIcon aria-hidden />
        <T>Edit & send revisions…</T>
      </Button>
    ) : null;
    const acceptButton = onAccept ? (
      <Button
        size="xs"
        variant={isPassed ? "default" : "outline"}
        disabled={busy}
        onClick={() => onAccept(stageReview)}
      >
        {stageReviewNeedsOverride(stageReview) ? (
          <T>Accept anyway</T>
        ) : (
          <>
            <CheckIcon aria-hidden />
            <T>Accept current result</T>
          </>
        )}
      </Button>
    ) : null;
    return (
      <div
        data-discussion-stage-review-confirmation={stageReview.reviewId}
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 shadow-xs",
          isWarning ? "border-warning/45 bg-warning/8" : "border-border/75 bg-card/90",
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {isWarning ? (
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          ) : (
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          )}
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium text-foreground">{display.title}</p>
            {display.description ? (
              <p className="text-2xs leading-relaxed text-muted-foreground">
                {display.description}
              </p>
            ) : null}
            {display.verdictBlockers.length > 0 ? (
              <ul
                data-discussion-stage-review-blockers={display.verdictBlockers.length}
                className="space-y-0.5 pt-0.5 text-2xs leading-relaxed text-foreground/90"
              >
                {toKeyedStageReportLines("verdictBlockers", display.verdictBlockers).map(
                  (entry) => (
                    <li key={entry.key} className="flex items-start gap-1.5">
                      <span
                        className="mt-1.5 size-1 shrink-0 rounded-full bg-warning"
                        aria-hidden
                      />
                      <span className="min-w-0 wrap-anywhere">{entry.text}</span>
                    </li>
                  ),
                )}
              </ul>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isPassed ? (
            <>
              {acceptButton}
              {editRevisionsButton}
            </>
          ) : (
            <>
              {editRevisionsButton}
              {acceptButton}
            </>
          )}
          {onCancel ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => onCancel(stageReview)}
            >
              {display.stopActionLabel}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  if (stageReview.status === "completed") {
    const autoContinued =
      stageReview.resolution === "continued" &&
      stageReview.continuedByIdempotencyKey?.startsWith("auto-revise:") === true;
    return (
      <div
        data-discussion-stage-review-settled={stageReview.reviewId}
        className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground"
      >
        {stageReviewNeedsOverride(stageReview) ? (
          <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
        ) : (
          <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
        )}
        <span>
          {autoContinued ? (
            <T>Automatically sent blockers back for revision.</T>
          ) : stageReview.resolution === "continued" ? (
            <T>Revisions sent back to implementation.</T>
          ) : (
            stageReviewAcceptance(stageReview, m)
          )}
        </span>
      </div>
    );
  }
  if (stageReview.status === "cancelled" || stageReview.status === "failed") {
    return (
      <div
        data-discussion-stage-review-settled={stageReview.reviewId}
        className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground"
      >
        {stageReview.status === "failed" ? (
          <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
        ) : (
          <AlertCircleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="min-w-0 truncate">
          {formatDiscussionStageReviewReason(stageReview, m)}
        </span>
      </div>
    );
  }
  return null;
}

function DiscussionImplementationMilestoneStrip({
  turn,
  items,
  latestReviewedTurnByThreadId,
  isEnded,
  canUpdate,
  onOpenThread,
  onReviewThread,
}: {
  readonly turn: number;
  readonly items: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly latestReviewedTurnByThreadId?: ReadonlyMap<ThreadId, number> | undefined;
  readonly isEnded: boolean;
  readonly canUpdate: boolean;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onReviewThread?: ((item: DiscussionLinkableImplementation) => void) | undefined;
}) {
  const gt = useGT();
  if (items.length === 0) return null;
  return (
    <div data-discussion-impl-milestones={turn} className="space-y-1.5">
      {items.map((item) => {
        const label = item.link.label?.trim() || item.thread?.title.trim() || gt`Implementation`;
        const branch = item.thread?.branch?.trim() || null;
        const wasReviewedAfterTurn =
          (latestReviewedTurnByThreadId?.get(item.link.threadId) ?? -1) > turn;
        const canReviewNow =
          item.canReview && onReviewThread !== undefined && (!isEnded || canUpdate);
        const canOpenNow = item.status !== "unavailable" && onOpenThread !== undefined;

        const statusDot =
          item.status === "needs_approval" ? (
            <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
          ) : item.status === "implementing" ? (
            <span className="size-2 shrink-0 rounded-full bg-info" aria-hidden />
          ) : item.status === "failed" ? (
            <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />
          ) : item.status === "unavailable" ? (
            <span className="size-2 shrink-0 rounded-full bg-muted-foreground/45" aria-hidden />
          ) : (
            <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
          );

        const summaryText =
          item.status === "needs_approval"
            ? gt`${{ label }} · Needs approval`
            : item.status === "implementing"
              ? gt`${{ label }} · Implementing…`
              : item.status === "failed"
                ? gt`${{ label }} · Failed`
                : item.status === "unavailable"
                  ? gt`${{ label }} · Thread unavailable`
                  : wasReviewedAfterTurn
                    ? branch
                      ? gt`Reviewed · ${{ label }} · ${{ branch }}`
                      : gt`Reviewed · ${{ label }}`
                    : branch
                      ? gt`${{ label }} · Ready on ${{ branch }}`
                      : gt`${{ label }} · Ready`;

        return (
          <div
            key={`${turn}:${item.link.threadId}`}
            data-discussion-impl-status={item.status}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-muted/25 px-3 py-1.5 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {statusDot}
              <span
                className={cn(
                  "min-w-0 truncate",
                  item.status === "unavailable" ? "text-muted-foreground" : "text-foreground/90",
                )}
                dir="auto"
              >
                {summaryText}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {item.status === "needs_approval" ? (
                <>
                  {!wasReviewedAfterTurn && canReviewNow ? (
                    <Button size="xs" variant="outline" onClick={() => onReviewThread(item)}>
                      {isEnded ? <T>Reopen & review</T> : <T>Review changes</T>}
                    </Button>
                  ) : null}
                  {canOpenNow ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onOpenThread(item.link.threadId)}
                    >
                      <T>Respond</T>
                      <ArrowRightIcon aria-hidden />
                    </Button>
                  ) : null}
                </>
              ) : item.status === "implementing" ? (
                <>
                  {!wasReviewedAfterTurn && canReviewNow ? (
                    <Button size="xs" variant="outline" onClick={() => onReviewThread(item)}>
                      {isEnded ? <T>Reopen & review</T> : <T>Review changes</T>}
                    </Button>
                  ) : null}
                  {canOpenNow ? (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => onOpenThread(item.link.threadId)}
                    >
                      <T context="verb, opens the implementation thread">Open</T>
                      <ArrowRightIcon aria-hidden />
                    </Button>
                  ) : null}
                </>
              ) : item.status === "ready" || item.status === "failed" ? (
                <>
                  {!wasReviewedAfterTurn && canReviewNow ? (
                    <Button
                      size="xs"
                      variant={item.status === "ready" ? "default" : "outline"}
                      onClick={() => onReviewThread(item)}
                    >
                      {isEnded ? <T>Reopen & review</T> : <T>Review changes</T>}
                    </Button>
                  ) : null}
                  {canOpenNow ? (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => onOpenThread(item.link.threadId)}
                    >
                      <T context="verb, opens the implementation thread">Open</T>
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function DiscussionMessages({
  environmentId,
  workspaceRoot,
  data,
  jumpToEnd,
  timeline,
  viewTimeline,
  allTimeline,
  audience,
  removedMembers,
  onViewAudience,
  sources,
  onShare,
  selectedQuotes,
  labels,
  providers,
  options,
  onQuote,
  onReply,
  onReplyQuote,
  onCiteSelection,
  onCiteSelectionInPrivate,
  summaryModel,
  onSummarize,
  onContinueOpenFloor,
  canContinue,
  summarizingTurns,
  canUpdate,
  disabled,
  findOpen,
  findQuery,
  activeFindMatch,
  findNavigationId,
  findBar,
  activeTurn,
  onActiveTurnChange,
  jumpRequest,
  showScrollToBottom,
  onShowScrollToBottomChange,
  processOpenOverrides: controlledProcessOpenOverrides,
  onProcessOpenOverridesChange,
  anchorProcessCollapse,
  canImplement = false,
  hasContinueTarget = false,
  implementationsByTurn,
  latestReviewedTurnByThreadId,
  onImplementTurn,
  onOpenImplementationThread,
  onReviewImplementationThread,
  mutatingStageReviewId,
  onEditStageRevisions,
  onAcceptStageReview,
  onCancelStageReview,
}: {
  environmentId: EnvironmentId;
  workspaceRoot?: string | null | undefined;
  data: WorkflowRunDetail;
  jumpToEnd: RefObject<(() => void) | null>;
  timeline: DiscussionTimeline;
  viewTimeline: DiscussionTimeline;
  allTimeline: DiscussionTimeline;
  audience: Audience;
  removedMembers?: ReadonlyArray<number> | undefined;
  onViewAudience: (audience: Audience) => void;
  sources: readonly DiscussionSource[];
  onShare: (source: DiscussionSource) => void;
  selectedQuotes: ReadonlyArray<string>;
  labels: Record<keyof typeof discussionIcons, string>;
  providers: ReadonlyArray<ProviderInstanceEntry>;
  options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  onQuote: (ids: string[]) => void;
  onReply: (index: number, sourceId?: string) => void;
  onReplyQuote?: ((sourceId: string) => void) | undefined;
  onCiteSelection?: ((quotes: readonly DiscussionDraftQuote[]) => void) | undefined;
  onCiteSelectionInPrivate?:
    | ((member: number, quotes: readonly DiscussionDraftQuote[]) => void)
    | undefined;
  summaryModel?: ModelSelection | null | undefined;
  onSummarize?: ((turn: number, memberIndex?: number) => void) | undefined;
  onContinueOpenFloor?: ((turnItem: DiscussionTimeline[number]) => void) | undefined;
  canContinue?: boolean | undefined;
  summarizingTurns?: ReadonlySet<number> | undefined;
  canUpdate?: boolean | undefined;
  disabled: boolean;
  findOpen: boolean;
  findQuery: string;
  activeFindMatch: DiscussionFindMatch | null;
  findNavigationId: number;
  findBar?: ReactNode;
  activeTurn?: number | null | undefined;
  onActiveTurnChange?: ((turn: number | null) => void) | undefined;
  jumpRequest?: { readonly id: number; readonly target: DiscussionJumpTarget } | null | undefined;
  showScrollToBottom: boolean;
  onShowScrollToBottomChange: (show: boolean) => void;
  processOpenOverrides?: ReadonlyMap<number, boolean> | undefined;
  onProcessOpenOverridesChange?:
    | ((updater: (previous: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>) => void)
    | undefined;
  anchorProcessCollapse?: RefObject<((turns: readonly number[] | null) => void) | null> | undefined;
  canImplement?: boolean | undefined;
  hasContinueTarget?: boolean | undefined;
  implementationsByTurn?:
    | ReadonlyMap<number, ReadonlyArray<DiscussionLinkableImplementation>>
    | undefined;
  latestReviewedTurnByThreadId?: ReadonlyMap<ThreadId, number> | undefined;
  onImplementTurn?: ((turn: number, summaryMarkdown?: string | null) => void) | undefined;
  onOpenImplementationThread?: ((threadId: ThreadId) => void) | undefined;
  onReviewImplementationThread?: ((item: DiscussionLinkableImplementation) => void) | undefined;
  mutatingStageReviewId?: string | null | undefined;
  onEditStageRevisions?:
    | ((review: DiscussionStageReviewRecord, summaryMarkdown?: string | null) => void)
    | undefined;
  onAcceptStageReview?: ((review: DiscussionStageReviewRecord) => void) | undefined;
  onCancelStageReview?: ((review: DiscussionStageReviewRecord) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const ownerWindow = useOwnerWindow();
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar();
  const sidebarVisible = isMobile ? openMobile : open;
  const canvasTimeline = use(ChatCanvasTimelineContext);
  const registerTimeline = canvasTimeline?.registerTimeline;
  const view = useRef<HTMLDivElement>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const [expandedReplies, setExpandedReplies] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedReplies, setCollapsedReplies] = useState<ReadonlySet<string>>(() => new Set());
  const [internalProcessOpenOverrides, setInternalProcessOpenOverrides] = useState<
    ReadonlyMap<number, boolean>
  >(() => new Map());
  const processOpenOverrides = controlledProcessOpenOverrides ?? internalProcessOpenOverrides;
  const [summaryPickerTurn, setSummaryPickerTurn] = useState<number | null>(null);
  const [compareTurns, setCompareTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [openContextScopes, setOpenContextScopes] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedAllContextScopes, setExpandedAllContextScopes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [lastRevealedKey, setLastRevealedKey] = useState<string | null>(null);
  const [lastHandledJumpId, setLastHandledJumpId] = useState<number | null>(null);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const markdownPropsForStep = (step: WorkflowStep) => {
    const stepEnvId = discussionStepEnvironmentId(step.environmentId, environmentId);
    const threadRef = step.threadId
      ? scopeThreadRef(stepEnvId, ThreadId.make(step.threadId))
      : undefined;
    const stepCwd =
      (threadRef ? readThreadShell(threadRef)?.worktreePath : null) ?? workspaceRoot ?? undefined;
    return {
      environmentId: stepEnvId,
      threadRef,
      cwd: stepCwd,
      onImageExpand: setExpandedImage,
    };
  };
  const follow = useRef(true);
  const lastTop = useRef(0);
  const lastScrolledFindKey = useRef<string | null>(null);
  const lastScrolledJumpId = useRef<number | null>(null);
  const highlightedElementRef = useRef<HTMLElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const scrollSpyFrameRef = useRef<number | null>(null);
  const collapseAnchorFrameRef = useRef<number | null>(null);

  const activeScope = audience === null ? "public" : [...audience].sort((a, b) => a - b).join(",");
  const stageReviewsByTurn = indexDiscussionStageReviews(data.steps).byTurn;
  const jumpTargetScope = jumpRequest
    ? jumpRequest.target.audience === null
      ? "public"
      : [...jumpRequest.target.audience].sort((a, b) => a - b).join(",")
    : null;
  const matchingJumpRequest = jumpRequest && jumpTargetScope === activeScope ? jumpRequest : null;
  const jumpTurnItem = matchingJumpRequest
    ? viewTimeline.find((item) => item.turn === matchingJumpRequest.target.turn)
    : undefined;
  if (
    matchingJumpRequest !== null &&
    jumpTurnItem !== undefined &&
    matchingJumpRequest.id !== lastHandledJumpId
  ) {
    setLastHandledJumpId(matchingJumpRequest.id);
    const { target } = matchingJumpRequest;
    if (jumpTurnItem.message.visibility === "independent") {
      const turnToOpen = target.turn;
      setCardOpen((previous) =>
        previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
      );
      if (target.replyName) {
        const replyToOpen = target.replyName;
        setExpandedReplies((previous) => {
          if (previous.has(replyToOpen)) return previous;
          const next = new Set(previous);
          next.add(replyToOpen);
          return next;
        });
      }
    } else if (target.kind === "reply" || target.kind === "turn") {
      if (jumpTurnItem.replies.length >= 2 && !onProcessOpenOverridesChange) {
        const turnToOpen = target.turn;
        setInternalProcessOpenOverrides((previous) =>
          previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
        );
      }
      if (target.replyName) {
        const replyToOpen = target.replyName;
        setCollapsedReplies((previous) => {
          if (!previous.has(replyToOpen)) return previous;
          const next = new Set(previous);
          next.delete(replyToOpen);
          return next;
        });
      }
    }
  }

  const trimmedFindQuery = findOpen ? findQuery.trim() : "";
  const findActive = trimmedFindQuery.length > 0;
  const activeFindOccurrence = activeFindMatch?.occurrence ?? 0;
  const revealTargets = findActive ? discussionFindRevealTargets(activeFindMatch) : null;
  const revealKey =
    revealTargets &&
    (revealTargets.expandCardTurn !== null ||
      revealTargets.expandProcessTurn !== null ||
      revealTargets.expandReplyName !== null)
      ? `${findNavigationId}:${activeFindMatch?.id ?? ""}:${activeFindOccurrence}`
      : null;
  if (revealTargets !== null && revealKey !== null && revealKey !== lastRevealedKey) {
    setLastRevealedKey(revealKey);
    if (revealTargets.expandCardTurn !== null) {
      const turnToOpen = revealTargets.expandCardTurn;
      setCardOpen((previous) =>
        previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
      );
    }
    if (revealTargets.expandProcessTurn !== null && !onProcessOpenOverridesChange) {
      const turnToOpen = revealTargets.expandProcessTurn;
      setInternalProcessOpenOverrides((previous) =>
        previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
      );
    }
    if (revealTargets.expandReplyName !== null) {
      const replyToOpen = revealTargets.expandReplyName;
      if (revealTargets.expandCardTurn !== null) {
        setExpandedReplies((previous) => {
          if (previous.has(replyToOpen)) return previous;
          const next = new Set(previous);
          next.add(replyToOpen);
          return next;
        });
      } else {
        setCollapsedReplies((previous) => {
          if (!previous.has(replyToOpen)) return previous;
          const next = new Set(previous);
          next.delete(replyToOpen);
          return next;
        });
      }
    }
  }

  const syncScrollToBottom = useStableCallback(onShowScrollToBottomChange);
  const syncActiveTurn = useStableCallback((nextTurn: number | null) => {
    if (nextTurn !== (activeTurn ?? null)) {
      onActiveTurnChange?.(nextTurn);
    }
  });
  const cancelCollapseAnchor = () => {
    if (collapseAnchorFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(collapseAnchorFrameRef.current);
      collapseAnchorFrameRef.current = null;
    }
  };
  const scrollToEnd = (animated = false) => {
    cancelCollapseAnchor();
    follow.current = true;
    syncScrollToBottom(false);
    const el = view.current;
    if (!el) return;
    if (animated && !ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  };

  useImperativeHandle(jumpToEnd, () => () => scrollToEnd(false));
  const roster = resolveDiscussionRoster(data.discussion!.participants, data.steps);
  const members = roster.participants;
  const removedMemberSet = new Set(removedMembers ?? roster.removedMembers);
  const audienceHasRemovedMember =
    audience !== null && audience.some((index) => removedMemberSet.has(index));
  const activeMemberCount = members.length - removedMemberSet.size;
  const canReply =
    data.run.endedAt === null && data.run.status !== "paused" && !disabled && canUpdate !== false;
  const latestTurnInView = viewTimeline.at(-1)?.turn ?? -1;
  const latestAllTurn = allTimeline.at(-1)?.turn ?? -1;
  const stepByName = new Map(data.steps.map((step) => [step.name, step]));
  const deliveriesByTurn = resolveDiscussionTurnDeliveries(data.steps);
  const runningScopes = discussionRunningScopes(
    allTimeline,
    members.length,
    data.run.endedAt === null,
  );
  const showCollapsedSidebarNav = !sidebarVisible && !isMobile;
  const otherScopeRunning = [...runningScopes].some((scope) => scope !== activeScope);
  const scrollToEndSummary =
    [
      runningScopes.has(activeScope) ? gt`Replying…` : null,
      data.queuedDiscussion ? gt`1 queued` : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;
  const byId = new Map(sources.map((source) => [source.id, source]));
  const quotes = new Map(
    allTimeline.flatMap(({ replies }) => replies.map((reply) => [reply.name, reply] as const)),
  );

  const activeFindKey =
    findActive && activeFindMatch
      ? `${findNavigationId}:${activeFindMatch.id}:${activeFindOccurrence}`
      : null;

  useThreadFindHighlights({
    container: scrollContainer,
    query: trimmedFindQuery,
    activeRowId: findActive ? (activeFindMatch?.id ?? null) : null,
    activeOccurrence: activeFindOccurrence,
    navigationId: findNavigationId,
    onActiveRange: (range) => {
      if (!activeFindKey || lastScrolledFindKey.current === activeFindKey) return;
      const target = range?.startContainer.parentElement;
      if (target && view.current?.contains(target)) {
        cancelCollapseAnchor();
        follow.current = false;
        lastScrolledFindKey.current = activeFindKey;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops auto-follow synchronously before resize observers fire when an expanded find match grows the timeline
  useLayoutEffect(() => {
    if (activeFindKey) {
      follow.current = false;
    }
  }, [activeFindKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active discussion find match into view when range highlighting is unavailable or deferred
  useEffect(() => {
    if (!activeFindKey || !activeFindMatch) {
      lastScrolledFindKey.current = null;
      return;
    }
    if (lastScrolledFindKey.current === activeFindKey) return;
    const container = view.current;
    if (!container) return;
    const row = container.querySelector<HTMLElement>(
      `[data-timeline-row-id="${CSS.escape(activeFindMatch.id)}"]`,
    );
    if (!row) return;
    if (collapseAnchorFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(collapseAnchorFrameRef.current);
      collapseAnchorFrameRef.current = null;
    }
    follow.current = false;
    lastScrolledFindKey.current = activeFindKey;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeFindKey, activeFindMatch, ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the jumped discussion node into view before resize auto-follow and marks it briefly for focus
  useLayoutEffect(() => {
    if (!matchingJumpRequest || !jumpTurnItem) return;
    if (lastScrolledJumpId.current === matchingJumpRequest.id) return;
    const container = view.current;
    if (!container) return;
    const { target } = matchingJumpRequest;
    const row =
      container.querySelector<HTMLElement>(
        `[data-timeline-row-id="${CSS.escape(target.rowId)}"]`,
      ) ?? container.querySelector<HTMLElement>(`[data-discussion-turn="${target.turn}"]`);
    if (!row) return;
    if (collapseAnchorFrameRef.current !== null) {
      ownerWindow.cancelAnimationFrame(collapseAnchorFrameRef.current);
      collapseAnchorFrameRef.current = null;
    }
    follow.current = false;
    lastScrolledJumpId.current = matchingJumpRequest.id;
    const prefersReducedMotion =
      typeof ownerWindow.matchMedia === "function" &&
      ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "center",
    });
    if (highlightTimerRef.current !== null) {
      ownerWindow.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    if (highlightedElementRef.current && highlightedElementRef.current !== row) {
      delete highlightedElementRef.current.dataset.jumpHighlight;
    }
    row.dataset.jumpHighlight = "true";
    highlightedElementRef.current = row;
    highlightTimerRef.current = ownerWindow.setTimeout(() => {
      if (highlightedElementRef.current === row) {
        delete row.dataset.jumpHighlight;
        highlightedElementRef.current = null;
      }
      highlightTimerRef.current = null;
    }, 1400);
  }, [matchingJumpRequest, jumpTurnItem, ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears any pending jump highlight timer and scroll-spy frame on unmount
  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) {
        ownerWindow.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (scrollSpyFrameRef.current !== null) {
        ownerWindow.cancelAnimationFrame(scrollSpyFrameRef.current);
        scrollSpyFrameRef.current = null;
      }
      if (collapseAnchorFrameRef.current !== null) {
        ownerWindow.cancelAnimationFrame(collapseAnchorFrameRef.current);
        collapseAnchorFrameRef.current = null;
      }
      if (highlightedElementRef.current) {
        delete highlightedElementRef.current.dataset.jumpHighlight;
        highlightedElementRef.current = null;
      }
    },
    [ownerWindow],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the scroll port at the newest reply unless the reader scrolled up
  useLayoutEffect(() => {
    const element = view.current;
    if (!element?.firstElementChild) return;
    return observeResize([element, element.firstElementChild], () => {
      if (follow.current) {
        element.scrollTop = element.scrollHeight;
        syncScrollToBottom(false);
      } else {
        syncScrollToBottom(
          shouldShowDiscussionScrollToBottom({
            scrollHeight: element.scrollHeight,
            scrollTop: element.scrollTop,
            clientHeight: element.clientHeight,
            following: false,
          }),
        );
      }
    });
  }, [syncScrollToBottom]);

  const branchContext = discussionBranchContext(allTimeline, audience);
  const contextScopeKey = `${data.run.runId}:${activeScope}`;
  const isBranchContextOpen = branchContext.length > 0 && openContextScopes.has(contextScopeKey);
  const isAllBranchContextExpanded = expandedAllContextScopes.has(contextScopeKey);
  const hiddenBranchContextCount =
    !isAllBranchContextExpanded && branchContext.length > BRANCH_CONTEXT_RECENT_LIMIT
      ? branchContext.length - BRANCH_CONTEXT_RECENT_LIMIT
      : 0;
  const visibleBranchContext =
    hiddenBranchContextCount > 0
      ? branchContext.slice(-BRANCH_CONTEXT_RECENT_LIMIT)
      : branchContext;
  const publicContextCount = branchContext.filter((item) => item.kind === "public").length;
  const independentContextCount = branchContext.length - publicContextCount;
  const privateMemberName =
    audience !== null && audience.length === 1 ? (members[audience[0]!]?.name ?? "") : "";
  const branchContextSummary =
    publicContextCount > 0 && independentContextCount > 0
      ? gt`${plural(
          { total: branchContext.length },
          {
            one: part`Inherited context (${{ total: branchContext.length }} round · ${{ publicCount: publicContextCount }} public, ${{ independentCount: independentContextCount }} independent)`,
            other: part`Inherited context (${{ total: branchContext.length }} rounds · ${{ publicCount: publicContextCount }} public, ${{ independentCount: independentContextCount }} independent)`,
          },
        )}`
      : independentContextCount > 0
        ? gt`${plural(
            { count: independentContextCount },
            {
              one: part`Inherited context (${{ count: independentContextCount }} independent round from ${{ name: privateMemberName }})`,
              other: part`Inherited context (${{ count: independentContextCount }} independent rounds from ${{ name: privateMemberName }})`,
            },
          )}`
        : gt`${plural(
            { count: publicContextCount },
            {
              one: part`Inherited context (${{ count: publicContextCount }} public round)`,
              other: part`Inherited context (${{ count: publicContextCount }} public rounds)`,
            },
          )}`;

  const toggleBranchContext = () => {
    if (!isBranchContextOpen) follow.current = false;
    setOpenContextScopes((previous) => {
      const next = new Set(previous);
      if (next.has(contextScopeKey)) next.delete(contextScopeKey);
      else next.add(contextScopeKey);
      return next;
    });
  };

  const showAllBranchContext = () => {
    follow.current = false;
    setExpandedAllContextScopes((previous) => {
      if (previous.has(contextScopeKey)) return previous;
      const next = new Set(previous);
      next.add(contextScopeKey);
      return next;
    });
  };

  const updateProcessOpenOverrides = (
    updater: (previous: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>,
  ) => {
    if (onProcessOpenOverridesChange) {
      onProcessOpenOverridesChange(updater);
    } else {
      setInternalProcessOpenOverrides(updater);
    }
  };

  const scheduleCollapseAnchor = (
    anchor:
      | { readonly turn: number; readonly expectToggle: true }
      | { readonly turn: number; readonly expectToggle: false; readonly offsetBefore: number }
      | null,
  ) => {
    cancelCollapseAnchor();
    if (anchor === null) return;
    follow.current = false;
    collapseAnchorFrameRef.current = ownerWindow.requestAnimationFrame(() => {
      collapseAnchorFrameRef.current = null;
      const container = view.current;
      if (!container) return;
      const selector = anchor.expectToggle
        ? `[data-discussion-process-toggle="${anchor.turn}"]`
        : `[data-discussion-turn="${anchor.turn}"]`;
      const target = container.querySelector<HTMLElement>(selector);
      if (!target) return;
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (anchor.expectToggle) {
        if (targetRect.top < containerRect.top || targetRect.bottom > containerRect.bottom) {
          follow.current = false;
          const nextScrollTop = Math.max(
            0,
            container.scrollTop + targetRect.top - containerRect.top - 12,
          );
          container.scrollTop = nextScrollTop;
          lastTop.current = nextScrollTop;
        }
      } else {
        const delta = targetRect.top - containerRect.top - anchor.offsetBefore;
        if (Math.abs(delta) > 1) {
          follow.current = false;
          const nextScrollTop = Math.max(0, container.scrollTop + delta);
          container.scrollTop = nextScrollTop;
          lastTop.current = nextScrollTop;
        }
      }
      syncScrollToBottom(
        shouldShowDiscussionScrollToBottom({
          scrollHeight: container.scrollHeight,
          scrollTop: container.scrollTop,
          clientHeight: container.clientHeight,
          following: follow.current,
        }),
      );
    });
  };

  const anchorBatchProcessCollapse = (collapsedTurns: readonly number[] | null) => {
    if (!collapsedTurns || collapsedTurns.length === 0) {
      scheduleCollapseAnchor(null);
      return;
    }
    const container = view.current;
    if (!container) {
      scheduleCollapseAnchor(null);
      return;
    }
    const containerTop = container.getBoundingClientRect().top;
    const turnNodes = container.querySelectorAll<HTMLElement>("[data-discussion-turn]");
    const entries: Array<{
      readonly turn: number;
      readonly top: number;
      readonly bottom: number;
    }> = [];
    for (const node of turnNodes) {
      const turnNumber = Number(node.dataset.discussionTurn);
      if (!Number.isInteger(turnNumber)) continue;
      const rect = node.getBoundingClientRect();
      entries.push({ turn: turnNumber, top: rect.top, bottom: rect.bottom });
    }
    const visibleTurn = discussionVisibleTurnFromRects(containerTop, entries);
    if (visibleTurn === null) {
      scheduleCollapseAnchor(null);
      return;
    }
    if (collapsedTurns.includes(visibleTurn)) {
      scheduleCollapseAnchor({ turn: visibleTurn, expectToggle: true });
      return;
    }
    const visibleEntry = entries.find((entry) => entry.turn === visibleTurn);
    if (!visibleEntry) {
      scheduleCollapseAnchor(null);
      return;
    }
    scheduleCollapseAnchor({
      turn: visibleTurn,
      expectToggle: false,
      offsetBefore: visibleEntry.top - containerTop,
    });
  };

  useImperativeHandle(anchorProcessCollapse, () => anchorBatchProcessCollapse);

  const handleCollapseProcess = (turn: number) => {
    scheduleCollapseAnchor({ turn, expectToggle: true });
    updateProcessOpenOverrides((previous) =>
      previous.get(turn) === false ? previous : new Map(previous).set(turn, false),
    );
  };

  const totalRounds = allTimeline.length;
  let roundProgressLabel: string | null = null;
  if (audience === null && showCollapsedSidebarNav && totalRounds > 0) {
    let effectiveActiveTurn: number | null = null;
    if (
      activeTurn !== null &&
      activeTurn !== undefined &&
      allTimeline.some(
        (item) =>
          item.turn === activeTurn && discussionScope(item.message, members.length) === activeScope,
      )
    ) {
      effectiveActiveTurn = activeTurn;
    } else {
      for (let index = allTimeline.length - 1; index >= 0; index -= 1) {
        if (discussionScope(allTimeline[index]!.message, members.length) === activeScope) {
          effectiveActiveTurn = allTimeline[index]!.turn;
          break;
        }
      }
    }
    roundProgressLabel =
      effectiveActiveTurn !== null
        ? gt`Round ${{ current: effectiveActiveTurn + 1 }} / ${{ total: totalRounds }}`
        : gt`${plural(
            { count: totalRounds },
            {
              one: part`${{ count: totalRounds }} round`,
              other: part`${{ count: totalRounds }} rounds`,
            },
          )}`;
  }

  return (
    <>
      {audience === null ? (
        !showCollapsedSidebarNav ? null : (
          <div data-chat-canvas-top-bar className="shrink-0 border-b border-border/60">
            <div className="chat-composer-lane flex h-9 w-full min-w-0 items-center">
              <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-2 text-xs">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="shrink-0"
                  onClick={toggleSidebar}
                >
                  <PanelLeftIcon aria-hidden />
                  <T>Discussion nav</T>
                  {runningScopes.size > 0 ? (
                    <span className="size-1.5 rounded-full bg-info" aria-hidden />
                  ) : null}
                </Button>
                <span className="min-w-0 truncate text-muted-foreground">
                  {gt`${plural(
                    { count: activeMemberCount },
                    {
                      one: part`${{ count: activeMemberCount }} member`,
                      other: part`${{ count: activeMemberCount }} members`,
                    },
                  )}`}
                  {roundProgressLabel ? ` · ${roundProgressLabel}` : null}
                </span>
              </div>
            </div>
          </div>
        )
      ) : (
        <div data-chat-canvas-top-bar className="shrink-0 border-b border-border/60">
          <div className="chat-composer-lane flex h-9 w-full min-w-0 items-center">
            <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-1.5 text-xs">
              <Button
                size="xs"
                variant="ghost-muted"
                className="shrink-0"
                onClick={() => onViewAudience(null)}
              >
                ← {gt`Back to discussion`}
                {otherScopeRunning ? (
                  <span className="size-1.5 rounded-full bg-info" aria-hidden />
                ) : null}
              </Button>
              <span className="text-muted-foreground/60" aria-hidden>
                ·
              </span>
              <LockKeyholeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span
                  className={cn(
                    "min-w-0 truncate font-medium",
                    audienceHasRemovedMember ? "text-muted-foreground" : "text-foreground/85",
                  )}
                >
                  {audience.length === 1
                    ? gt`Private chat with ${{ name: members[audience[0]!]?.name ?? "" }}`
                    : gt`Group · ${{ names: audience.map((i) => members[i]?.name).join(", ") }}`}
                </span>
                {audienceHasRemovedMember ? (
                  <span className="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 text-3xs font-normal text-muted-foreground">
                    <T context="removed discussion member badge">Removed</T>
                  </span>
                ) : null}
              </div>
              {showCollapsedSidebarNav ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="shrink-0"
                  onClick={toggleSidebar}
                >
                  <PanelLeftIcon aria-hidden />
                  <T>Discussion nav</T>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      )}
      <div className="@container/discussion-pane relative flex min-h-0 flex-1 flex-col">
        {findBar}
        {/* oxlint-disable-next-line t3code/require-centered-scroll-gutter -- discussion scroll gutter aligns with ChatCanvas lane variables via messages-timeline-scroll */}
        <div
          className="@container/discussion-scroll messages-timeline-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
          data-thread-find-highlights={findActive ? "" : undefined}
          ref={(node) => {
            view.current = node;
            setScrollContainer(node);
            registerTimeline?.(node);
          }}
          onScroll={(event) => {
            const el = event.currentTarget;
            if (
              collapseAnchorFrameRef.current === null &&
              el.scrollHeight - el.scrollTop - el.clientHeight < 48
            ) {
              follow.current = true;
            } else if (el.scrollTop < lastTop.current) {
              follow.current = false;
            }
            lastTop.current = el.scrollTop;
            syncScrollToBottom(
              shouldShowDiscussionScrollToBottom({
                scrollHeight: el.scrollHeight,
                scrollTop: el.scrollTop,
                clientHeight: el.clientHeight,
                following: follow.current,
              }),
            );
            if (onActiveTurnChange && scrollSpyFrameRef.current === null) {
              scrollSpyFrameRef.current = ownerWindow.requestAnimationFrame(() => {
                scrollSpyFrameRef.current = null;
                const container = view.current;
                if (!container) return;
                const containerTop = container.getBoundingClientRect().top;
                const turnNodes = container.querySelectorAll<HTMLElement>("[data-discussion-turn]");
                const entries: Array<{
                  readonly turn: number;
                  readonly top: number;
                  readonly bottom: number;
                }> = [];
                for (const node of turnNodes) {
                  const turnNumber = Number(node.dataset.discussionTurn);
                  if (!Number.isInteger(turnNumber)) continue;
                  const rect = node.getBoundingClientRect();
                  entries.push({ turn: turnNumber, top: rect.top, bottom: rect.bottom });
                }
                syncActiveTurn(discussionVisibleTurnFromRects(containerTop, entries));
              });
            }
          }}
        >
          <MarkdownFindContext value={findActive}>
            <DiscussionMentionMembersContext value={members}>
              <div className="flex min-h-full w-full min-w-0 flex-col gap-6 py-4">
                {audience !== null && branchContext.length > 0 ? (
                  <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-col gap-5">
                    <div className="flex w-full min-w-0 items-center gap-3">
                      <div className="h-px flex-1 bg-border/60" aria-hidden />
                      <button
                        type="button"
                        aria-expanded={isBranchContextOpen}
                        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-muted/30 px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={toggleBranchContext}
                      >
                        <GitBranchIcon className="size-3.5 shrink-0" aria-hidden />
                        <span className="truncate">{branchContextSummary}</span>
                        {isBranchContextOpen ? (
                          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
                        ) : (
                          <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
                        )}
                      </button>
                      <div className="h-px flex-1 bg-border/60" aria-hidden />
                    </div>
                    {isBranchContextOpen ? (
                      <>
                        {hiddenBranchContextCount > 0 ? (
                          <div className="flex justify-center">
                            <Button size="xs" variant="ghost-muted" onClick={showAllBranchContext}>
                              {gt`Show earlier (${{ count: hiddenBranchContextCount }})`}
                            </Button>
                          </div>
                        ) : null}
                        <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) flex-col gap-5 opacity-80">
                          {visibleBranchContext.map(({ kind, turn, message, replies }) => {
                            const contextTurnTs = formatDiscussionTimestamp(
                              discussionTurnTimestamp(turn, stepByName, data.run.startedAt),
                              timestampFormat,
                              m,
                            );
                            const completedReplies = replies.filter(
                              (reply) =>
                                reply.step?.status === "completed" &&
                                typeof reply.step.result === "string" &&
                                reply.step.result.trim().length > 0 &&
                                reply.step.result.trim() !== DISCUSSION_PASS,
                            );
                            return (
                              <div key={turn} className="flex min-w-0 flex-col gap-4">
                                <div className="ml-auto w-fit max-w-[85%] space-y-1">
                                  <div className="flex flex-wrap items-center justify-end gap-1 text-2xs text-muted-foreground/80">
                                    {kind === "independent" ? (
                                      <Columns2Icon className="size-3 shrink-0" aria-hidden />
                                    ) : (
                                      <MessagesSquareIcon className="size-3 shrink-0" aria-hidden />
                                    )}
                                    <span>
                                      {kind === "independent"
                                        ? gt`Independent answer · ${{ name: privateMemberName }} only`
                                        : gt`Public discussion`}
                                    </span>
                                    {contextTurnTs ? (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <SharedTooltipTrigger
                                          render={
                                            <time
                                              dateTime={contextTurnTs.dateTime}
                                              className="tabular-nums"
                                            />
                                          }
                                          label={contextTurnTs.tooltip}
                                          disabled={!contextTurnTs.tooltip}
                                        >
                                          {contextTurnTs.label}
                                        </SharedTooltipTrigger>
                                      </>
                                    ) : null}
                                  </div>
                                  <div
                                    dir="auto"
                                    data-discussion-quote-source={discussionMessageStep(turn)}
                                    data-discussion-quote-author=""
                                    className="rounded-2xl bg-message/70 px-4 py-2.5 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-message-foreground/90"
                                  >
                                    <DiscussionMemberMentionText
                                      text={
                                        byId.get(discussionMessageStep(turn))?.text ??
                                        message.question
                                      }
                                      members={members}
                                    />
                                  </div>
                                </div>
                                {completedReplies.map(({ member, step, name }) => {
                                  const author = members[member];
                                  if (!author || typeof step?.result !== "string") return null;
                                  const provider = providers.find(
                                    (item) => item.instanceId === author.instanceId,
                                  );
                                  const model = message.models[member]?.model ?? author.model;
                                  const modelName =
                                    options
                                      .get(author.instanceId)
                                      ?.find((option) => option.slug === model)?.name ?? model;
                                  const contextReplyTs = formatDiscussionTimestamp(
                                    discussionStepTimestamp(step),
                                    timestampFormat,
                                    m,
                                  );
                                  return (
                                    <article
                                      key={name}
                                      className="flex items-start gap-2.5 text-sm"
                                    >
                                      {provider ? (
                                        <ProviderInstanceIcon
                                          {...provider}
                                          className="mt-0.5 size-4 shrink-0"
                                          iconClassName="size-4"
                                        />
                                      ) : (
                                        <MessagesSquareIcon
                                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                          aria-hidden
                                        />
                                      )}
                                      <div className="min-w-0 flex-1 space-y-1">
                                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                          <span className="font-medium text-foreground/90">
                                            {author.name}
                                          </span>
                                          {removedMemberSet.has(member) ? (
                                            <span className="rounded bg-muted/70 px-1.5 py-0.5 text-3xs font-normal text-muted-foreground">
                                              <T context="removed discussion member badge">
                                                Removed
                                              </T>
                                            </span>
                                          ) : null}
                                          <span className="text-xs wrap-anywhere text-muted-foreground">
                                            {modelName}
                                          </span>
                                          {contextReplyTs ? (
                                            <SharedTooltipTrigger
                                              render={
                                                <time
                                                  dateTime={contextReplyTs.dateTime}
                                                  className="shrink-0 text-xs text-muted-foreground tabular-nums"
                                                />
                                              }
                                              label={contextReplyTs.tooltip}
                                              disabled={!contextReplyTs.tooltip}
                                            >
                                              {contextReplyTs.label}
                                            </SharedTooltipTrigger>
                                          ) : null}
                                        </div>
                                        <div
                                          data-discussion-quote-source={name}
                                          data-discussion-quote-author={author.name}
                                          data-discussion-quote-member={String(member)}
                                        >
                                          <ChatMarkdown
                                            text={step.result}
                                            {...markdownPropsForStep(step)}
                                            className="text-sm leading-relaxed text-foreground/85"
                                          />
                                        </div>
                                      </div>
                                    </article>
                                  );
                                })}
                              </div>
                            );
                          })}
                        </div>
                        <div className="flex w-full min-w-0 items-center gap-3">
                          <div className="h-px flex-1 bg-border/60" aria-hidden />
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground/80">
                            <LockKeyholeIcon className="size-3 shrink-0" aria-hidden />
                            <span className="truncate">
                              <T>Inherited context above · messages below stay private</T>
                            </span>
                          </span>
                          <div className="h-px flex-1 bg-border/60" aria-hidden />
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}
                {audience !== null && viewTimeline.length === 0 && !isBranchContextOpen ? (
                  <div className="mx-auto flex w-full max-w-md flex-col items-center gap-1.5 py-8 text-center text-xs text-muted-foreground">
                    <LockKeyholeIcon className="size-4 text-muted-foreground/60" aria-hidden />
                    <p className="leading-relaxed">
                      {branchContext.length > 0 ? (
                        <T>
                          This view inherits the context shown above. Messages here stay private to
                          you and the selected members and will not flow back into the public
                          discussion.
                        </T>
                      ) : (
                        <T>
                          No prior context inherited yet. Messages here stay private to you and the
                          selected members and will not flow back into the public discussion.
                        </T>
                      )}
                    </p>
                  </div>
                ) : null}
                {timeline.map((turnItem) => {
                  const { turn, message, replies } = turnItem;
                  const Icon = discussionIcons[message.visibility];
                  const quoteIds =
                    message.visibility === "independent"
                      ? replies
                          .filter(
                            ({ step }) =>
                              step?.status === "completed" &&
                              typeof step.result === "string" &&
                              step.result.trim(),
                          )
                          .map((reply) => reply.name)
                      : [];
                  const questionRowId = discussionMessageStep(turn);
                  const question = byId.get(questionRowId);
                  const turnTs = formatDiscussionTimestamp(
                    discussionTurnTimestamp(turn, stepByName, data.run.startedAt),
                    timestampFormat,
                    m,
                  );
                  const isQuestionFindActive = findActive && activeFindMatch?.id === questionRowId;
                  const scope = message.audience;
                  const sharedCount =
                    message.visibility === "independent"
                      ? replies.filter(({ name }) =>
                          allTimeline.some(
                            ({ turn: nextTurn, message: next }) =>
                              nextTurn > turn &&
                              next.visibility === "public" &&
                              (next.quotes.includes(name) || next.shares?.includes(name)),
                          ),
                        ).length
                      : 0;
                  const state =
                    message.visibility === "independent"
                      ? independentTurnState(
                          replies,
                          sharedCount,
                          viewTimeline.some((item) => item.turn > turn),
                        )
                      : null;
                  const collapse = state !== null && state.collapsed;
                  const isOpen = cardOpen.get(turn) ?? !collapse;
                  const isCompare =
                    message.visibility === "independent" &&
                    isOpen &&
                    replies.length >= 2 &&
                    compareTurns.has(turn);
                  const summaryInfo = discussionTurnSummary(data.steps, turn, stepByName);
                  const hasCompletedSummary =
                    summaryInfo.status === "completed" && summaryInfo.summary !== null;
                  const isTurnRunning = isDiscussionTurnRunning({
                    turn,
                    message,
                    replies,
                    stepNames: stepByName,
                    summaryStatus: summaryInfo.status,
                    latestAllTurn,
                    runEnded: data.run.endedAt !== null,
                    runStatus: data.run.status,
                  });
                  const completedReplies = replies.filter(
                    ({ step }) =>
                      step?.status === "completed" &&
                      typeof step.result === "string" &&
                      step.result.trim().length > 0 &&
                      step.result.trim() !== DISCUSSION_PASS,
                  );
                  const hasCollapsibleProcess =
                    message.visibility !== "independent" && replies.length >= 2;
                  const processCollapsedByDefault = discussionProcessCollapseDefault({
                    turn,
                    latestTurnInView,
                    visibility: message.visibility,
                    automatic: message.automatic,
                    replyCount: replies.length,
                    hasCompletedSummary,
                    isRunning: isTurnRunning,
                  });
                  const isProcessExpanded =
                    !hasCollapsibleProcess ||
                    isTurnRunning ||
                    (processOpenOverrides.get(turn) ?? !processCollapsedByDefault);
                  const processReplyCount =
                    completedReplies.length > 0 ? completedReplies.length : replies.length;
                  const replyChain = hasCollapsibleProcess
                    ? discussionReplyChainPreview(replies, members)
                    : [];
                  const participatingMembers = hasCollapsibleProcess
                    ? [
                        ...new Set(
                          (completedReplies.length > 0 ? completedReplies : replies).map(
                            ({ member }) => member,
                          ),
                        ),
                      ]
                    : [];
                  const turnMemberCount =
                    message.members?.length ?? (message.models.length || members.length);
                  const turnFullAudience = discussionAudienceOf(message, turnMemberCount);
                  const turnAudienceMembers = turnFullAudience.filter(
                    (index) => !removedMemberSet.has(index),
                  );
                  const defaultSummaryMember = discussionDefaultSummaryMember(
                    turnItem,
                    members.length,
                    removedMemberSet,
                  );
                  const summaryOptionCount = (summaryModel ? 1 : 0) + turnAudienceMembers.length;
                  const isSummaryBusy = summarizingTurns?.has(turn) ?? false;
                  const canSummarizeTurn =
                    canReply &&
                    !isTurnRunning &&
                    completedReplies.length >= 2 &&
                    onSummarize !== undefined;
                  const isEligibleForWrapUp =
                    (message.visibility === "public" || message.visibility === "group") &&
                    !isTurnRunning &&
                    replies.length >= 2 &&
                    completedReplies.length > 0 &&
                    canReply;
                  const showSummarizeAction =
                    isEligibleForWrapUp &&
                    completedReplies.length >= 2 &&
                    !summaryInfo.step &&
                    onSummarize !== undefined;
                  const showContinueAction =
                    isEligibleForWrapUp &&
                    turn === latestTurnInView &&
                    message.automatic &&
                    Boolean(canContinue) &&
                    onContinueOpenFloor !== undefined &&
                    summaryInfo.status !== "running";
                  const isPublicTurn = isDiscussionPublicTurn(message, members.length);
                  const turnReviewSnapshot = resolveDiscussionReviewSnapshot(data.steps, turn);
                  const messageStageReviewId = message.reviewTarget?.stageReviewId ?? null;
                  const turnStageReview =
                    audience === null && messageStageReviewId !== null
                      ? (stageReviewsByTurn
                          .get(turn)
                          ?.findLast((candidate) => candidate.reviewId === messageStageReviewId) ??
                        null)
                      : null;
                  const hasAwaitingStageConfirmation =
                    turnStageReview !== null && turnStageReview.status === "awaiting_confirmation";
                  const showImplementFallbackAction =
                    audience === null &&
                    isPublicTurn &&
                    canImplement &&
                    !hasAwaitingStageConfirmation &&
                    onImplementTurn !== undefined &&
                    !isTurnRunning &&
                    completedReplies.length > 0 &&
                    !hasCompletedSummary &&
                    summaryInfo.status !== "running";
                  const turnSummaryMarkdown = summaryInfo.summary
                    ? discussionSummaryMarkdown(summaryInfo.summary)
                    : null;
                  const fallbackStageRevisionNotes =
                    turnStageReview !== null && !turnSummaryMarkdown
                      ? (() => {
                          const notes = completedReplies
                            .filter(
                              (entry) =>
                                entry.step !== undefined &&
                                isDiscussionValidReplyText(entry.step.result),
                            )
                            .map((entry) => {
                              const text = (entry.step!.result as string).trim();
                              return `**${entry.name}**\n${text}`;
                            });
                          return notes.length > 0 ? notes.join("\n\n") : null;
                        })()
                      : null;
                  const stageReviewConfirmationRow =
                    turnStageReview !== null ? (
                      <div
                        className={
                          message.visibility === "independent"
                            ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
                            : undefined
                        }
                      >
                        <DiscussionStageReviewConfirmationBar
                          stageReview={turnStageReview}
                          revisionDraftMarkdown={turnSummaryMarkdown ?? fallbackStageRevisionNotes}
                          hasSummary={Boolean(turnSummaryMarkdown)}
                          busy={mutatingStageReviewId === turnStageReview.reviewId}
                          onEditRevisions={onEditStageRevisions}
                          onAccept={onAcceptStageReview}
                          onCancel={onCancelStageReview}
                        />
                      </div>
                    ) : null;
                  const turnImplementations =
                    audience === null ? (implementationsByTurn?.get(turn) ?? []) : [];
                  const summaryRowId = discussionSummaryStep(turn);
                  const isSummaryFindActive = findActive && activeFindMatch?.id === summaryRowId;
                  const shouldRenderReplies =
                    message.visibility === "independent" ? isOpen : isProcessExpanded;

                  const renderedReplies = shouldRenderReplies ? (
                    <div
                      className={
                        isCompare
                          ? replies.length === 2
                            ? "grid grid-cols-1 gap-3 @2xl/compare-card:grid-cols-2"
                            : "grid grid-cols-1 gap-3 @2xl/compare-card:grid-cols-2 @5xl/compare-card:grid-cols-3"
                          : message.visibility === "independent"
                            ? "divide-y divide-border/60"
                            : hasCollapsibleProcess
                              ? "space-y-6"
                              : "contents"
                      }
                    >
                      {replies.map(({ member, name, step }) => {
                        const author = members[member];
                        if (!author) return null;
                        const isRemovedMember = removedMemberSet.has(member);
                        const provider = providers.find(
                          (item) => item.instanceId === author.instanceId,
                        );
                        const model = message.models[member]?.model ?? author.model;
                        const modelName =
                          options.get(author.instanceId)?.find((option) => option.slug === model)
                            ?.name ?? model;
                        const hasReply = typeof step?.result === "string" && step.result.trim();
                        const canCollapseReply =
                          message.visibility !== "independent" &&
                          step?.status === "completed" &&
                          typeof step.result === "string" &&
                          Boolean(hasReply);
                        const isReplyCollapsed = canCollapseReply && collapsedReplies.has(name);
                        const target =
                          step?.threadId && step.turnId
                            ? {
                                threadId: step.threadId,
                                turnId: step.turnId,
                                environmentId: discussionStepEnvironmentId(
                                  step.environmentId,
                                  environmentId,
                                ),
                              }
                            : null;
                        const live =
                          target !== null &&
                          step?.status === "running" &&
                          data.run.endedAt === null;
                        const source = byId.get(name);
                        const pass = Number(name.match(/reply-\d+-(\d+)-/)?.[1] ?? 0);
                        const replyTo = discussionReplyTo(
                          { member, name, step },
                          pass,
                          replies,
                          members,
                        );
                        const replyToIndex = findDiscussionMemberIndexByName(members, replyTo);
                        const showActions =
                          message.visibility !== "independent" ||
                          isCompare ||
                          expandedReplies.has(name);
                        const isAlreadyPrivateWithMember =
                          audience !== null && audience.length === 1 && audience[0] === member;
                        const isReplyFindActive = findActive && activeFindMatch?.id === name;
                        const replyTs = formatDiscussionTimestamp(
                          discussionStepTimestamp(step),
                          timestampFormat,
                          m,
                        );

                        if (isReplyCollapsed && typeof step?.result === "string") {
                          return (
                            <article
                              key={name}
                              data-timeline-row-id={name}
                              data-find-active={isReplyFindActive ? "true" : undefined}
                              className={cn(
                                "min-w-0 transition-shadow duration-300 data-[jump-highlight=true]:rounded-xl data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
                                isReplyFindActive &&
                                  "-mx-2 rounded-xl px-2 py-1 ring-2 ring-primary/40",
                              )}
                            >
                              <button
                                type="button"
                                aria-expanded={false}
                                onClick={() =>
                                  setCollapsedReplies((previous) => {
                                    const next = new Set(previous);
                                    next.delete(name);
                                    return next;
                                  })
                                }
                                className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <span className="shrink-0">
                                  {provider ? (
                                    <ProviderInstanceIcon
                                      {...provider}
                                      className="size-4"
                                      iconClassName="size-4"
                                    />
                                  ) : (
                                    <MessagesSquareIcon className="size-4" aria-hidden />
                                  )}
                                </span>
                                <span className="shrink-0 font-medium text-foreground/85">
                                  {author.name}
                                </span>
                                {isRemovedMember ? (
                                  <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                                    <T context="removed discussion member badge">Removed</T>
                                  </span>
                                ) : null}
                                {pass > 0 ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground/80">
                                    <ReplyIcon className="size-3 shrink-0" aria-hidden />
                                    <span
                                      className={
                                        replyToIndex >= 0
                                          ? cn(
                                              "font-medium",
                                              discussionMemberMentionTextClass(replyToIndex),
                                            )
                                          : undefined
                                      }
                                    >
                                      {replyTo ?? gt`You`}
                                    </span>
                                  </span>
                                ) : null}
                                <span
                                  data-thread-find-text="true"
                                  className="min-w-0 flex-1 truncate"
                                >
                                  {discussionPlainSummary(step.result)}
                                </span>
                                {replyTs ? (
                                  <SharedTooltipTrigger
                                    render={
                                      <time
                                        dateTime={replyTs.dateTime}
                                        className="shrink-0 text-xs text-muted-foreground tabular-nums"
                                      />
                                    }
                                    label={replyTs.tooltip}
                                    disabled={!replyTs.tooltip}
                                  >
                                    {replyTs.label}
                                  </SharedTooltipTrigger>
                                ) : null}
                                <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
                              </button>
                            </article>
                          );
                        }

                        const memberIcon = provider ? (
                          <ProviderInstanceIcon
                            {...provider}
                            className={isCompare ? "mt-0.5 size-4" : "mt-1 size-4"}
                            iconClassName="size-4"
                          />
                        ) : (
                          <MessagesSquareIcon
                            className={isCompare ? "mt-0.5 size-4" : "mt-1 size-4"}
                          />
                        );
                        const iconButton = isAlreadyPrivateWithMember ? (
                          <span className="shrink-0 self-start">{memberIcon}</span>
                        ) : (
                          <button
                            type="button"
                            className="shrink-0 self-start"
                            disabled={!canReply}
                            aria-label={gt`Private chat with ${{ name: author.name }}`}
                            onClick={() => onReply(member)}
                          >
                            {memberIcon}
                          </button>
                        );
                        const collapseButton =
                          !isCompare &&
                          message.visibility === "independent" &&
                          expandedReplies.has(name) ? (
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              className="shrink-0"
                              aria-expanded={true}
                              aria-label={gt`Collapse reply`}
                              onClick={() =>
                                setExpandedReplies((previous) => {
                                  const next = new Set(previous);
                                  next.delete(name);
                                  return next;
                                })
                              }
                            >
                              <ChevronDownIcon />
                            </Button>
                          ) : canCollapseReply ? (
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              className="shrink-0"
                              aria-expanded={true}
                              aria-label={gt`Collapse reply`}
                              onClick={() =>
                                setCollapsedReplies((previous) => {
                                  const next = new Set(previous);
                                  next.add(name);
                                  return next;
                                })
                              }
                            >
                              <ChevronDownIcon />
                            </Button>
                          ) : null;
                        const replyActions =
                          canReply && hasReply && showActions ? (
                            <div
                              className={cn(
                                "flex flex-wrap items-center gap-0.5 transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within/reply:opacity-100 pointer-fine:group-hover/reply:opacity-100",
                                isCompare ? "pt-0.5" : "mt-1",
                              )}
                            >
                              {source ? (
                                <Button
                                  size="xs"
                                  variant="ghost-muted"
                                  onClick={() => onShare(source)}
                                >
                                  <ShareIcon />
                                  <T>Share</T>
                                </Button>
                              ) : null}
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                onClick={() => {
                                  if (
                                    typeof step?.result !== "string" ||
                                    !navigator.clipboard?.writeText
                                  ) {
                                    return;
                                  }
                                  void navigator.clipboard
                                    .writeText(step.result)
                                    .then(() => {
                                      setCopied(name);
                                      setTimeout(() => setCopied(null), 1200);
                                    })
                                    .catch(() => {});
                                }}
                              >
                                {copied === name ? <CheckIcon /> : <CopyIcon />}
                                {copied === name ? gt`Copied` : gt`Copy`}
                              </Button>
                              {source && onReplyQuote && !quoteIds.includes(name) ? (
                                <Button
                                  size="xs"
                                  variant="ghost-muted"
                                  onClick={() => onReplyQuote(source.id)}
                                >
                                  <QuoteIcon />
                                  <T context="verb, quotes a discussion reply in the composer">
                                    Quote
                                  </T>
                                </Button>
                              ) : null}
                              {!isAlreadyPrivateWithMember ? (
                                <Button
                                  size="xs"
                                  variant="ghost-muted"
                                  onClick={() => onReply(member, source?.id)}
                                >
                                  <ReplyIcon />
                                  {labels.single}
                                </Button>
                              ) : null}
                              {quoteIds.includes(name) && !selectedQuotes.includes(name) ? (
                                <Button
                                  variant="ghost-muted"
                                  size="xs"
                                  onClick={() => onQuote([name])}
                                >
                                  <QuoteIcon />
                                  <T>Quote publicly</T>
                                </Button>
                              ) : null}
                            </div>
                          ) : null;
                        const headerContent = (
                          <>
                            {isAlreadyPrivateWithMember ? (
                              <span className="font-medium">{author.name}</span>
                            ) : (
                              <button
                                type="button"
                                className="font-medium hover:underline"
                                disabled={!canReply}
                                onClick={() => onReply(member)}
                              >
                                {author.name}
                              </button>
                            )}
                            {isRemovedMember ? (
                              <span className="rounded bg-muted/70 px-1.5 py-0.5 text-3xs font-normal text-muted-foreground">
                                <T context="removed discussion member badge">Removed</T>
                              </span>
                            ) : null}
                            {(() => {
                              const delivery = resolveDiscussionMemberDelivery(
                                deliveriesByTurn.get(turn),
                                pass,
                                member,
                              );
                              const badge = formatDiscussionDeliveryBadge(delivery, m);
                              if (!badge) return null;
                              const tooltip = formatDiscussionDeliveryTooltip(delivery, m);
                              return (
                                <SharedTooltipTrigger
                                  render={
                                    <span className="rounded bg-muted/70 px-1.5 py-0.5 text-3xs font-normal text-muted-foreground" />
                                  }
                                  label={tooltip ?? ""}
                                  disabled={!tooltip}
                                >
                                  {badge}
                                </SharedTooltipTrigger>
                              );
                            })()}
                            <span className="text-xs wrap-anywhere text-muted-foreground">
                              {modelName}
                            </span>
                            {replyTs ? (
                              <SharedTooltipTrigger
                                render={
                                  <time
                                    dateTime={replyTs.dateTime}
                                    className="shrink-0 text-xs text-muted-foreground tabular-nums"
                                  />
                                }
                                label={replyTs.tooltip}
                                disabled={!replyTs.tooltip}
                              >
                                {replyTs.label}
                              </SharedTooltipTrigger>
                            ) : null}
                            {message.visibility === "independent" ? (
                              <span className="text-xs text-muted-foreground">
                                {step?.status === "running"
                                  ? gt`Replying…`
                                  : step?.status === "failed"
                                    ? step.detail?.includes("interrupted")
                                      ? gt`Stopped`
                                      : gt`Failed`
                                    : hasReply
                                      ? gt`Completed`
                                      : gt`Waiting for reply…`}
                              </span>
                            ) : null}
                            {target && step?.status !== "running" && showActions ? (
                              <Button
                                size="xs"
                                variant="ghost-muted"
                                aria-expanded={activity === name}
                                onClick={() => setActivity(activity === name ? null : name)}
                              >
                                {gt`Activity`}
                              </Button>
                            ) : null}
                            {pass > 0 ? (
                              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                                <ReplyIcon className="size-3" />
                                <span>
                                  {renderColoredReplyTo(
                                    gt`Replying to ${replyToIndex >= 0 ? REPLY_TO_MARKER : (replyTo ?? gt`You`)}`,
                                    replyTo,
                                    replyToIndex,
                                  )}
                                </span>
                              </span>
                            ) : null}
                          </>
                        );
                        const turnView =
                          target && (live || activity === name) ? (
                            <DiscussionTurn
                              key={target.turnId}
                              environmentId={target.environmentId}
                              runId={data.run.runId}
                              threadId={target.threadId}
                              turnId={target.turnId}
                              running={live}
                              memberName={author.name}
                            />
                          ) : null;
                        const turnDelivery = deliveriesByTurn.get(turn);
                        const memberDelivery = resolveDiscussionMemberDelivery(
                          turnDelivery,
                          pass,
                          member,
                        );
                        const turnFinished =
                          data.run.endedAt !== null ||
                          turn < latestAllTurn ||
                          (data.run.status === "waiting" &&
                            data.run.detail === discussionMessageStep(turn + 1));
                        const stoppedStep =
                          step?.status === "failed" &&
                          (step.detail?.includes("interrupted") ||
                            step.detail === "Discussion turn stopped.");
                        const failureDetail =
                          step?.status === "failed"
                            ? stoppedStep
                              ? null
                              : (formatDiscussionPreSendFailureReason(
                                  { memberDelivery, detail: step.detail },
                                  m,
                                ) ?? gt`Failed`)
                            : !step
                              ? resolveDiscussionMissingReplyReason({
                                  memberDelivery,
                                  turnStopReason: turnDelivery?.stopReason,
                                  runEnded: data.run.endedAt !== null,
                                  runDetail: data.run.detail,
                                  resolve: m,
                                })
                              : null;
                        const statusFallback = (
                          <p
                            className={cn(
                              "text-sm",
                              failureDetail ? "text-destructive" : "text-muted-foreground",
                            )}
                          >
                            {stoppedStep
                              ? gt`Stopped`
                              : failureDetail !== null
                                ? failureDetail
                                : step?.status === "completed" || turnFinished
                                  ? gt`No reply`
                                  : step?.status === "running"
                                    ? gt`Replying…`
                                    : gt`Waiting for reply…`}
                          </p>
                        );
                        return isCompare ? (
                          <article
                            key={name}
                            data-timeline-row-id={name}
                            data-find-active={isReplyFindActive ? "true" : undefined}
                            className={cn(
                              "group/reply flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-background/80 p-3 transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
                              isReplyFindActive && "ring-2 ring-primary/40",
                            )}
                          >
                            <div className="flex min-w-0 items-start gap-2 text-sm">
                              {iconButton}
                              <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                {headerContent}
                              </div>
                              {collapseButton}
                            </div>
                            <div className="min-w-0 flex-1 max-h-[26rem] overflow-y-auto space-y-2">
                              {turnView}
                              {typeof step?.result === "string" && hasReply ? (
                                <div
                                  data-thread-find-text="true"
                                  data-discussion-quote-source={name}
                                  data-discussion-quote-author={author.name}
                                  data-discussion-quote-member={String(member)}
                                >
                                  <ChatMarkdown
                                    text={step.result}
                                    {...markdownPropsForStep(step)}
                                    className="text-sm leading-relaxed"
                                  />
                                </div>
                              ) : live ? null : (
                                statusFallback
                              )}
                            </div>
                            {replyActions}
                          </article>
                        ) : (
                          <article
                            key={name}
                            data-timeline-row-id={name}
                            data-find-active={isReplyFindActive ? "true" : undefined}
                            className={cn(
                              message.visibility === "independent"
                                ? "group/reply grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-1 py-2.5 first:pt-1 last:pb-1"
                                : "group/reply grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-1",
                              "transition-shadow duration-300 data-[jump-highlight=true]:rounded-xl data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
                              isReplyFindActive &&
                                "-mx-2 rounded-xl px-2 py-1.5 ring-2 ring-primary/40",
                            )}
                          >
                            {iconButton}
                            <div className="flex min-w-0 items-start gap-x-2 text-sm">
                              <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                {headerContent}
                              </div>
                              {collapseButton}
                            </div>
                            <div className="col-start-2 min-w-0">
                              {turnView}
                              {message.visibility === "independent" &&
                              typeof step?.result === "string" &&
                              hasReply ? (
                                <>
                                  {!expandedReplies.has(name) ? (
                                    <button
                                      type="button"
                                      className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                                      aria-expanded={expandedReplies.has(name)}
                                      onClick={() =>
                                        setExpandedReplies((previous) => {
                                          const next = new Set(previous);
                                          if (next.has(name)) next.delete(name);
                                          else next.add(name);
                                          return next;
                                        })
                                      }
                                    >
                                      <span
                                        data-thread-find-text="true"
                                        className="min-w-0 flex-1 truncate"
                                      >
                                        {discussionPlainSummary(step.result)}
                                      </span>
                                      <ChevronRightIcon className="size-4 shrink-0" />
                                    </button>
                                  ) : null}
                                  {expandedReplies.has(name) ? (
                                    <div
                                      data-thread-find-text="true"
                                      data-discussion-quote-source={name}
                                      data-discussion-quote-author={author.name}
                                      data-discussion-quote-member={String(member)}
                                    >
                                      <ChatMarkdown
                                        text={step.result}
                                        {...markdownPropsForStep(step)}
                                        className="pt-1 text-sm leading-relaxed"
                                      />
                                    </div>
                                  ) : null}
                                </>
                              ) : typeof step?.result === "string" && hasReply ? (
                                <div
                                  data-thread-find-text="true"
                                  data-discussion-quote-source={name}
                                  data-discussion-quote-author={author.name}
                                  data-discussion-quote-member={String(member)}
                                >
                                  <ChatMarkdown
                                    text={step.result}
                                    {...markdownPropsForStep(step)}
                                    className="text-sm leading-relaxed"
                                  />
                                </div>
                              ) : live ? null : (
                                statusFallback
                              )}
                              {replyActions}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : null;

                  const summaryCard =
                    summaryInfo.step && summaryInfo.status ? (
                      <div
                        className={
                          message.visibility === "independent"
                            ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
                            : undefined
                        }
                      >
                        <DiscussionRoundSummaryCard
                          turn={turn}
                          step={summaryInfo.step}
                          status={summaryInfo.status}
                          summary={summaryInfo.summary}
                          timestamp={discussionStepTimestamp(summaryInfo.step)}
                          members={members}
                          audienceMembers={turnAudienceMembers}
                          defaultMemberIndex={defaultSummaryMember}
                          providers={providers}
                          options={options}
                          summaryModel={summaryModel}
                          canSummarize={canSummarizeTurn}
                          busy={isSummaryBusy}
                          findActive={isSummaryFindActive}
                          onSummarize={
                            onSummarize
                              ? (memberIndex) => onSummarize(turn, memberIndex)
                              : undefined
                          }
                          canImplement={
                            audience === null &&
                            isPublicTurn &&
                            canImplement &&
                            !hasAwaitingStageConfirmation &&
                            onImplementTurn !== undefined
                          }
                          hasContinueTarget={hasContinueTarget}
                          implementButtonVariant={
                            turnStageReview !== null && turnStageReview.status !== "failed"
                              ? "outline"
                              : "default"
                          }
                          onImplement={
                            audience === null &&
                            isPublicTurn &&
                            canImplement &&
                            !hasAwaitingStageConfirmation &&
                            onImplementTurn
                              ? (summaryMarkdown) => onImplementTurn(turn, summaryMarkdown)
                              : undefined
                          }
                        />
                      </div>
                    ) : null;

                  const wrapUpRow =
                    showSummarizeAction || showContinueAction || showImplementFallbackAction ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-muted-foreground">
                        {showSummarizeAction && message.automatic ? (
                          <span className="min-w-0 truncate">
                            {gt`${plural(
                              { count: processReplyCount },
                              {
                                one: part`Open floor ended · ${{ count: processReplyCount }} reply`,
                                other: part`Open floor ended · ${{ count: processReplyCount }} replies`,
                              },
                            )}`}
                          </span>
                        ) : null}
                        <div
                          className={cn(
                            "flex flex-wrap items-center gap-2",
                            showSummarizeAction && message.automatic && "ml-auto",
                          )}
                        >
                          {showSummarizeAction && onSummarize ? (
                            <Group>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={isSummaryBusy || summaryOptionCount === 0}
                                onClick={() =>
                                  onSummarize(turn, summaryModel ? undefined : defaultSummaryMember)
                                }
                              >
                                <MergeIcon />
                                <T>Summarize this round</T>
                              </Button>
                              {summaryOptionCount > 1 ? (
                                <>
                                  <GroupSeparator />
                                  <Popover
                                    open={summaryPickerTurn === turn}
                                    onOpenChange={(open) =>
                                      setSummaryPickerTurn(open ? turn : null)
                                    }
                                  >
                                    <PopoverTrigger
                                      render={
                                        <Button
                                          size="icon-xs"
                                          variant="outline"
                                          disabled={isSummaryBusy}
                                          aria-label={gt`Choose model to summarize`}
                                        />
                                      }
                                    >
                                      <ChevronDownIcon />
                                    </PopoverTrigger>
                                    <PopoverPopup
                                      side="bottom"
                                      align="end"
                                      collisionAvoidance={{ side: "shift", align: "shift" }}
                                      padding="compact"
                                    >
                                      <DiscussionSummaryMemberList
                                        audienceMembers={turnAudienceMembers}
                                        members={members}
                                        providers={providers}
                                        options={options}
                                        summaryModel={summaryModel}
                                        activeMember={
                                          summaryModel ? undefined : defaultSummaryMember
                                        }
                                        isConfiguredActive={summaryModel != null}
                                        onSelect={(memberIndex) => {
                                          setSummaryPickerTurn(null);
                                          onSummarize(turn, memberIndex);
                                        }}
                                      />
                                    </PopoverPopup>
                                  </Popover>
                                </>
                              ) : null}
                            </Group>
                          ) : null}
                          {showImplementFallbackAction && onImplementTurn ? (
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => onImplementTurn(turn, null)}
                            >
                              <PlayIcon aria-hidden />
                              {hasContinueTarget ? <T>Send revisions…</T> : <T>Implement…</T>}
                            </Button>
                          ) : null}
                          {showContinueAction && onContinueOpenFloor ? (
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              onClick={() => onContinueOpenFloor(turnItem)}
                            >
                              <MessagesSquareIcon />
                              <T>Continue discussion</T>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : null;

                  const implementationMilestoneRow =
                    turnImplementations.length > 0 ? (
                      <div
                        className={
                          message.visibility === "independent"
                            ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
                            : undefined
                        }
                      >
                        <DiscussionImplementationMilestoneStrip
                          turn={turn}
                          items={turnImplementations}
                          latestReviewedTurnByThreadId={latestReviewedTurnByThreadId}
                          isEnded={data.run.endedAt !== null}
                          canUpdate={canUpdate !== false}
                          onOpenThread={onOpenImplementationThread}
                          onReviewThread={onReviewImplementationThread}
                        />
                      </div>
                    ) : null;

                  return (
                    <div
                      key={turn}
                      data-discussion-turn={turn}
                      className={cn(
                        message.visibility === "independent"
                          ? "w-full min-w-0 space-y-4"
                          : "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) space-y-6",
                        "transition-shadow duration-300 data-[jump-highlight=true]:rounded-xl data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background",
                      )}
                    >
                      {message.visibility === "independent" ? (
                        <>
                          <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)">
                            <div className="ml-auto w-fit max-w-[85%] space-y-1.5">
                              <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
                                {turnReviewSnapshot ? (
                                  <DiscussionReviewSnapshotBadge
                                    snapshot={turnReviewSnapshot}
                                    members={members}
                                  />
                                ) : null}
                                {canReply && question ? (
                                  <Button
                                    size="xs"
                                    variant="ghost-muted"
                                    onClick={() => onShare(question)}
                                  >
                                    <ShareIcon />
                                    <T>Share</T>
                                  </Button>
                                ) : null}
                                {turnTs ? (
                                  <SharedTooltipTrigger
                                    render={
                                      <time
                                        dateTime={turnTs.dateTime}
                                        className="shrink-0 text-xs text-muted-foreground tabular-nums"
                                      />
                                    }
                                    label={turnTs.tooltip}
                                    disabled={!turnTs.tooltip}
                                  >
                                    {turnTs.label}
                                  </SharedTooltipTrigger>
                                ) : null}
                              </div>
                              <DiscussionUserBubble
                                rowId={questionRowId}
                                findActive={isQuestionFindActive}
                                message={message}
                                text={question?.text ?? message.question}
                                byId={byId}
                                quotes={quotes}
                                members={members}
                              />
                            </div>
                          </div>
                          <div
                            className={
                              isCompare
                                ? "@container/compare-card mx-auto w-full min-w-0 max-w-6xl rounded-xl border border-border/70 bg-card/70 p-3.5"
                                : "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-xl border border-border/70 bg-card/70 p-3.5"
                            }
                          >
                            <div className="flex w-full min-w-0 items-center gap-2">
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium"
                                aria-expanded={isOpen}
                                onClick={() =>
                                  setCardOpen((previous) => new Map(previous).set(turn, !isOpen))
                                }
                              >
                                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <Columns2Icon className="size-4 shrink-0" />
                                  <T>Independent answers</T>
                                  <span className="text-xs font-normal text-muted-foreground">
                                    {message.includeHistory
                                      ? gt`Includes prior discussion`
                                      : gt`Question only`}
                                  </span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {state ? (
                                    <span className="text-xs text-muted-foreground">
                                      {state.finished
                                        ? sharedCount
                                          ? gt`${sharedCount} replies shared publicly`
                                          : gt`${state.completed} replies`
                                        : gt`Completed ${state.completed} / ${state.total}`}
                                    </span>
                                  ) : null}
                                  {!isOpen
                                    ? replies.slice(0, 4).map(({ member: memberIndex }) => {
                                        const member = members[memberIndex];
                                        if (!member) return null;
                                        const provider = providers.find(
                                          (item) => item.instanceId === member.instanceId,
                                        );
                                        return provider ? (
                                          <ProviderInstanceIcon
                                            key={`${memberIndex}:${member.name}`}
                                            {...provider}
                                            className="size-4"
                                            iconClassName="size-4"
                                          />
                                        ) : null;
                                      })
                                    : null}
                                  {!isOpen && replies.length > 4 ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                      +{replies.length - 4}
                                    </span>
                                  ) : null}
                                  <ChevronDownIcon
                                    className={isOpen ? "size-4 rotate-180" : "size-4"}
                                  />
                                </span>
                              </button>
                              {isOpen && replies.length >= 2 ? (
                                <Button
                                  size="xs"
                                  variant={isCompare ? "secondary" : "ghost-muted"}
                                  className="hidden shrink-0 @2xl/discussion-scroll:inline-flex"
                                  onClick={() => {
                                    const nextCompare = !compareTurns.has(turn);
                                    setCompareTurns((previous) => {
                                      const next = new Set(previous);
                                      if (nextCompare) next.add(turn);
                                      else next.delete(turn);
                                      return next;
                                    });
                                    if (nextCompare) {
                                      setExpandedReplies((previous) => {
                                        const next = new Set(previous);
                                        for (const reply of replies) {
                                          if (
                                            typeof reply.step?.result === "string" &&
                                            reply.step.result.trim()
                                          ) {
                                            next.add(reply.name);
                                          }
                                        }
                                        return next;
                                      });
                                    }
                                  }}
                                >
                                  {isCompare ? (
                                    <>
                                      <ListIcon />
                                      <T>List</T>
                                    </>
                                  ) : (
                                    <>
                                      <Columns2Icon />
                                      <T>Compare</T>
                                    </>
                                  )}
                                </Button>
                              ) : null}
                            </div>
                            {isOpen ? (
                              <div className="mt-2.5">
                                {renderedReplies}
                                {canReply && quoteIds.length ? (
                                  <div
                                    className={
                                      isCompare
                                        ? "mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5"
                                        : "mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 pl-7"
                                    }
                                  >
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => onQuote(quoteIds)}
                                    >
                                      <QuoteIcon />
                                      <T>Share all publicly</T>
                                    </Button>
                                    {question ? (
                                      <Button
                                        size="xs"
                                        variant="ghost-muted"
                                        onClick={() => onShare(question)}
                                      >
                                        <ShareIcon />
                                        <T>Choose to share</T>
                                      </Button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          {summaryCard}
                          {wrapUpRow}
                          {implementationMilestoneRow}
                        </>
                      ) : (
                        <>
                          {message.reviewTarget?.stageReviewId ? (
                            <DiscussionStageHandoffCard
                              rowId={questionRowId}
                              findActive={isQuestionFindActive}
                              environmentId={environmentId}
                              message={message}
                              turnReviewSnapshot={turnReviewSnapshot}
                              members={members}
                              timestamp={turnTs}
                              onOpenImplementationThread={onOpenImplementationThread}
                              onExpandImage={setExpandedImage}
                            />
                          ) : (
                            <div className="ml-auto w-fit max-w-[85%] space-y-1.5">
                              <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
                                {turnReviewSnapshot ? (
                                  <DiscussionReviewSnapshotBadge
                                    snapshot={turnReviewSnapshot}
                                    members={members}
                                  />
                                ) : null}
                                {canReply && question ? (
                                  <Button
                                    size="xs"
                                    variant="ghost-muted"
                                    onClick={() => onShare(question)}
                                  >
                                    <ShareIcon />
                                    <T>Share</T>
                                  </Button>
                                ) : null}
                                {audience === null ? (
                                  <>
                                    <Icon className="size-3.5" />
                                    {labels[message.visibility]}
                                  </>
                                ) : null}
                                {audience === null && scope ? (
                                  <span className="flex items-center gap-1">
                                    <LockKeyholeIcon className="size-3" />
                                    {scope.map((i) => members[i]?.name).join(", ")}
                                  </span>
                                ) : null}
                                {message.shareOnly ? (
                                  <T>Share only</T>
                                ) : message.recipients.length ===
                                  (scope?.length ?? turnFullAudience.length) ? null : (
                                  <span className="inline-flex flex-wrap items-center gap-1">
                                    <span aria-hidden="true">·</span>
                                    {message.recipients
                                      .filter((i) => Boolean(members[i]?.name))
                                      .map((i, idx) => (
                                        <span
                                          key={`${i}:${members[i]!.name}`}
                                          className="inline-flex items-center"
                                        >
                                          {idx > 0 ? (
                                            <span className="mr-1 text-muted-foreground">,</span>
                                          ) : null}
                                          <span
                                            className={cn(
                                              "font-medium",
                                              discussionMemberMentionTextClass(i),
                                            )}
                                          >
                                            @{members[i]!.name}
                                          </span>
                                        </span>
                                      ))}
                                  </span>
                                )}
                                {message.automatic
                                  ? " · " +
                                    (message.followUps ? gt`Open floor` : gt`Auto follow-up`)
                                  : null}
                                {turnTs ? (
                                  <>
                                    {audience === null ||
                                    message.shareOnly ||
                                    message.recipients.length !==
                                      (scope?.length ?? turnFullAudience.length) ||
                                    message.automatic ? (
                                      <span aria-hidden="true">·</span>
                                    ) : null}
                                    <SharedTooltipTrigger
                                      render={
                                        <time
                                          dateTime={turnTs.dateTime}
                                          className="shrink-0 text-xs text-muted-foreground tabular-nums"
                                        />
                                      }
                                      label={turnTs.tooltip}
                                      disabled={!turnTs.tooltip}
                                    >
                                      {turnTs.label}
                                    </SharedTooltipTrigger>
                                  </>
                                ) : null}
                              </div>
                              <DiscussionUserBubble
                                rowId={questionRowId}
                                findActive={isQuestionFindActive}
                                message={message}
                                text={question?.text ?? message.question}
                                byId={byId}
                                quotes={quotes}
                                members={members}
                              />
                            </div>
                          )}
                          {hasCollapsibleProcess && !isProcessExpanded ? (
                            <>
                              <button
                                type="button"
                                data-discussion-process-toggle={turn}
                                aria-expanded={false}
                                onClick={() => {
                                  cancelCollapseAnchor();
                                  updateProcessOpenOverrides((previous) =>
                                    previous.get(turn) === true
                                      ? previous
                                      : new Map(previous).set(turn, true),
                                  );
                                }}
                                className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-border/60 bg-muted/25 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <span className="flex shrink-0 items-center -space-x-1">
                                  {participatingMembers.slice(0, 4).map((memberIndex) => {
                                    const member = members[memberIndex];
                                    if (!member) return null;
                                    const provider = providers.find(
                                      (item) => item.instanceId === member.instanceId,
                                    );
                                    return (
                                      <span
                                        key={member.name}
                                        className="inline-flex size-4.5 items-center justify-center rounded-full border border-background bg-muted"
                                      >
                                        {provider ? (
                                          <ProviderInstanceIcon
                                            {...provider}
                                            className="size-3"
                                            iconClassName="size-3"
                                          />
                                        ) : (
                                          <MessagesSquareIcon className="size-2.5" aria-hidden />
                                        )}
                                      </span>
                                    );
                                  })}
                                </span>
                                <span className="shrink-0 font-medium text-foreground/85">
                                  {gt`${plural(
                                    { count: processReplyCount },
                                    {
                                      one: part`Show full discussion (${{ count: processReplyCount }} reply)`,
                                      other: part`Show full discussion (${{ count: processReplyCount }} replies)`,
                                    },
                                  )}`}
                                </span>
                                {replyChain.length > 0 ? (
                                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                    {replyChain.join(" → ")}
                                  </span>
                                ) : (
                                  <span className="min-w-0 flex-1" />
                                )}
                                <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
                              </button>
                              {summaryCard}
                              {wrapUpRow}
                              {stageReviewConfirmationRow}
                              {implementationMilestoneRow}
                            </>
                          ) : hasCollapsibleProcess ? (
                            <div className="space-y-3">
                              <div
                                data-discussion-process-header={turn}
                                className={cn(
                                  "sticky top-0 z-10 -mx-2 flex min-w-0 items-center justify-between gap-2 border-b border-border/40 bg-background/92 px-2 py-1.5 text-xs text-muted-foreground backdrop-blur-xs",
                                  findOpen &&
                                    "@2xl/discussion-pane:justify-start @2xl/discussion-pane:gap-3 @2xl/discussion-pane:pr-74",
                                )}
                              >
                                <span className="min-w-0 truncate">
                                  {message.automatic
                                    ? gt`${plural(
                                        { count: processReplyCount },
                                        {
                                          one: part`Open floor · ${{ count: processReplyCount }} reply`,
                                          other: part`Open floor · ${{ count: processReplyCount }} replies`,
                                        },
                                      )}`
                                    : message.visibility === "group"
                                      ? gt`${plural(
                                          { count: processReplyCount },
                                          {
                                            one: part`Group discussion · ${{ count: processReplyCount }} reply`,
                                            other: part`Group discussion · ${{ count: processReplyCount }} replies`,
                                          },
                                        )}`
                                      : gt`${plural(
                                          { count: processReplyCount },
                                          {
                                            one: part`Public discussion · ${{ count: processReplyCount }} reply`,
                                            other: part`Public discussion · ${{ count: processReplyCount }} replies`,
                                          },
                                        )}`}
                                </span>
                                {!isTurnRunning ? (
                                  <Button
                                    size="xs"
                                    variant="ghost-muted"
                                    aria-expanded={true}
                                    onClick={() => handleCollapseProcess(turn)}
                                  >
                                    <ChevronDownIcon />
                                    <T>Collapse discussion</T>
                                  </Button>
                                ) : null}
                              </div>
                              {renderedReplies}
                              {summaryCard}
                              {wrapUpRow}
                              {stageReviewConfirmationRow}
                              {implementationMilestoneRow}
                            </div>
                          ) : (
                            <>
                              {renderedReplies}
                              {summaryCard}
                              {wrapUpRow}
                              {stageReviewConfirmationRow}
                              {implementationMilestoneRow}
                            </>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </DiscussionMentionMembersContext>
          </MarkdownFindContext>
        </div>
        {canReply && (onCiteSelection || onCiteSelectionInPrivate) ? (
          <DiscussionSelectionToolbar
            viewport={scrollContainer}
            privateLabel={labels.single}
            currentPrivateMember={audience !== null && audience.length === 1 ? audience[0]! : null}
            removedMembers={removedMemberSet}
            onCite={onCiteSelection}
            onCiteInPrivate={onCiteSelectionInPrivate}
          />
        ) : null}
        {showScrollToBottom && !findOpen ? (
          <ScrollToEndButton
            bottom={8}
            summary={scrollToEndSummary}
            onScrollToEnd={() => scrollToEnd(true)}
          />
        ) : null}
        {expandedImage ? (
          <ExpandedImageDialog
            key={expandedImageKey(expandedImage)}
            preview={expandedImage}
            onClose={() => setExpandedImage(null)}
          />
        ) : null}
      </div>
    </>
  );
}
