import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type DiscussionInput,
  type DiscussionRoundSummary,
  discussionSummaryStep,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  CheckIcon,
  CopyIcon,
  MergeIcon,
  MessagesSquareIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ComponentProps, useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { discussionSummaryMarkdown, resolveDiscussionSummaryAttribution } from "./discussion.logic";

export function DiscussionSummaryMemberList({
  audienceMembers,
  members,
  providers,
  options,
  summaryModel,
  activeMember,
  isConfiguredActive = false,
  onSelect,
}: {
  readonly audienceMembers: readonly number[];
  readonly members: DiscussionInput["participants"];
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly options?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>> | undefined;
  readonly summaryModel?: ModelSelection | null | undefined;
  readonly activeMember?: number | undefined;
  readonly isConfiguredActive?: boolean | undefined;
  readonly onSelect: (memberIndex: number | undefined) => void;
}) {
  const summaryProvider = summaryModel
    ? providers.find((item) => item.instanceId === summaryModel.instanceId)
    : undefined;
  const summaryModelLabel = summaryModel
    ? (options?.get(summaryModel.instanceId)?.find((option) => option.slug === summaryModel.model)
        ?.name ??
      summaryProvider?.models.find((option) => option.slug === summaryModel.model)?.name ??
      summaryProvider?.snapshot.models.find((option) => option.slug === summaryModel.model)?.name ??
      summaryModel.model)
    : null;

  return (
    <div className="grid min-w-44 gap-1">
      <span className="px-2 py-1 text-xs text-muted-foreground">
        <T>Summarize with</T>
      </span>
      {summaryModel ? (
        <>
          <Button
            size="sm"
            variant={isConfiguredActive ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => onSelect(undefined)}
          >
            {summaryProvider ? (
              <ProviderInstanceIcon
                {...summaryProvider}
                className="size-3.5 shrink-0"
                iconClassName="size-3.5"
              />
            ) : (
              <MergeIcon className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate text-left" dir="auto">
              {summaryModelLabel}
            </span>
            <span className="shrink-0 text-2xs font-normal text-muted-foreground">
              <T context="marks the default option">Default</T>
            </span>
          </Button>
          {audienceMembers.length > 0 ? (
            <div className="my-0.5 h-px bg-border/60" role="separator" />
          ) : null}
        </>
      ) : null}
      {audienceMembers.map((memberIndex) => {
        const member = members[memberIndex];
        if (!member) return null;
        const provider = providers.find((item) => item.instanceId === member.instanceId);
        return (
          <Button
            key={`${memberIndex}-${member.name}`}
            size="sm"
            variant={!isConfiguredActive && activeMember === memberIndex ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => onSelect(memberIndex)}
          >
            {provider ? (
              <ProviderInstanceIcon
                {...provider}
                className="size-3.5 shrink-0"
                iconClassName="size-3.5"
              />
            ) : (
              <MessagesSquareIcon className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="truncate" dir="auto">
              {member.name}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

export function DiscussionRoundSummaryCard({
  turn,
  step,
  status,
  summary,
  timestamp,
  markdownProps,
  members,
  audienceMembers,
  defaultMemberIndex,
  providers,
  options,
  summaryModel,
  canSummarize,
  busy = false,
  findActive = false,
  onSummarize,
  canImplement = false,
  hasContinueTarget = false,
  implementButtonVariant = "default",
  onImplement,
}: {
  readonly turn: number;
  readonly step: WorkflowStep;
  readonly status: WorkflowStep["status"];
  readonly summary: DiscussionRoundSummary | null;
  readonly timestamp?: string | null | undefined;
  readonly markdownProps?:
    | Pick<
        ComponentProps<typeof ChatMarkdown>,
        "environmentId" | "threadRef" | "cwd" | "onImageExpand"
      >
    | undefined;
  readonly members: DiscussionInput["participants"];
  readonly audienceMembers: readonly number[];
  readonly defaultMemberIndex: number;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly options?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>> | undefined;
  readonly summaryModel?: ModelSelection | null | undefined;
  readonly canSummarize: boolean;
  readonly busy?: boolean;
  readonly findActive?: boolean;
  readonly onSummarize?: ((memberIndex?: number) => void) | undefined;
  readonly canImplement?: boolean | undefined;
  readonly hasContinueTarget?: boolean | undefined;
  readonly implementButtonVariant?: "default" | "outline" | undefined;
  readonly onImplement?: ((summaryMarkdown: string) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [copied, setCopied] = useState(false);
  const [resummarizeOpen, setResummarizeOpen] = useState(false);
  const rowId = discussionSummaryStep(turn);
  const formattedTimestamp = timestamp
    ? formatDayAwareTimestamp(timestamp, timestampFormat, undefined, undefined, m)
    : "";
  const tooltipTimestamp = timestamp
    ? formatChatTimestampTooltip(timestamp, timestampFormat, m)
    : "";

  if (status === "running") {
    return (
      <section
        data-timeline-row-id={rowId}
        role="status"
        className="rounded-xl border border-border/60 bg-card/70 p-4 text-sm transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background sm:p-5"
      >
        <div className="flex items-start gap-2.5">
          <MergeIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium text-foreground">
              <T>Summarizing this round…</T>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Synthesizing this round's replies…</T>
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (status === "failed" || !summary) {
    const detail = step.detail?.trim();
    return (
      <section
        data-timeline-row-id={rowId}
        role="alert"
        className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="font-medium text-foreground">
                  <T>Round summary failed</T>
                </span>
                {timestamp && formattedTimestamp ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <span aria-hidden="true">·</span>
                    <SharedTooltipTrigger
                      render={<time dateTime={timestamp} className="tabular-nums" />}
                      label={tooltipTimestamp}
                      disabled={!tooltipTimestamp}
                    >
                      {formattedTimestamp}
                    </SharedTooltipTrigger>
                  </span>
                ) : null}
              </div>
              {detail ? (
                <p className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">{detail}</p>
              ) : null}
            </div>
          </div>
          {canSummarize && onSummarize ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || (!summaryModel && audienceMembers.length === 0)}
              onClick={() => onSummarize(summaryModel ? undefined : defaultMemberIndex)}
            >
              <RefreshCwIcon />
              <T>Retry summary</T>
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  const attribution = resolveDiscussionSummaryAttribution(summary, members, providers, options);
  const hasSummarizeTarget = summaryModel != null || audienceMembers.length > 0;
  const isConfiguredSummaryActive =
    summary.member === undefined &&
    summaryModel != null &&
    (summary.instanceId === undefined || summary.instanceId === summaryModel.instanceId) &&
    summary.model === summaryModel.model;
  const markdown = discussionSummaryMarkdown(summary, {
    conclusions: gt`Key conclusions`,
    disagreements: gt`Open disagreements`,
    decisions: gt`Needs your decision`,
  });

  const copySummary = () => {
    if (!markdown || !navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(markdown)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };

  return (
    <section
      data-timeline-row-id={rowId}
      data-find-active={findActive ? "true" : undefined}
      className={cn(
        "rounded-xl border border-border/60 bg-card/70 p-4 text-sm transition-shadow duration-300 data-[jump-highlight=true]:ring-2 data-[jump-highlight=true]:ring-primary/45 data-[jump-highlight=true]:ring-offset-2 data-[jump-highlight=true]:ring-offset-background sm:p-5",
        findActive && "ring-2 ring-primary/40 ring-offset-2 ring-offset-background",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <MergeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="font-medium text-foreground">
            <T>Round summary</T>
          </span>
          {attribution.label ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <span aria-hidden="true">·</span>
              {attribution.provider ? (
                <ProviderInstanceIcon
                  {...attribution.provider}
                  className="size-3.5 shrink-0"
                  iconClassName="size-3.5"
                />
              ) : null}
              <span className="truncate" dir="auto">
                {attribution.label}
              </span>
            </span>
          ) : null}
          {timestamp && formattedTimestamp ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden="true">·</span>
              <SharedTooltipTrigger
                render={<time dateTime={timestamp} className="tabular-nums" />}
                label={tooltipTimestamp}
                disabled={!tooltipTimestamp}
              >
                {formattedTimestamp}
              </SharedTooltipTrigger>
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="xs" variant="ghost-muted" onClick={copySummary} disabled={!markdown}>
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? gt`Copied` : gt`Copy`}
          </Button>
          {canSummarize && onSummarize ? (
            hasSummarizeTarget ? (
              <Popover open={resummarizeOpen} onOpenChange={setResummarizeOpen}>
                <PopoverTrigger render={<Button size="xs" variant="ghost-muted" disabled={busy} />}>
                  <RefreshCwIcon />
                  <T>Re-summarize</T>
                </PopoverTrigger>
                <PopoverPopup
                  side="bottom"
                  align="end"
                  collisionAvoidance={{ side: "shift", align: "shift" }}
                  padding="compact"
                >
                  <DiscussionSummaryMemberList
                    audienceMembers={audienceMembers}
                    members={members}
                    providers={providers}
                    options={options}
                    summaryModel={summaryModel}
                    activeMember={summary.member}
                    isConfiguredActive={isConfiguredSummaryActive}
                    onSelect={(memberIndex) => {
                      setResummarizeOpen(false);
                      onSummarize(memberIndex);
                    }}
                  />
                </PopoverPopup>
              </Popover>
            ) : (
              <Button size="xs" variant="ghost-muted" disabled>
                <RefreshCwIcon />
                <T>Re-summarize</T>
              </Button>
            )
          ) : null}
        </div>
      </div>

      {markdown ? (
        <div
          data-thread-find-text="true"
          data-discussion-quote-source={rowId}
          data-discussion-quote-author={gt`Round summary`}
          className="mt-3 min-w-0"
        >
          <ChatMarkdown
            text={markdown}
            cwd={undefined}
            {...markdownProps}
            className="text-sm leading-relaxed"
          />
        </div>
      ) : null}
      {canImplement && onImplement ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-border/50 pt-3">
          <Button size="xs" variant={implementButtonVariant} onClick={() => onImplement(markdown)}>
            <PlayIcon aria-hidden />
            {hasContinueTarget ? <T>Send revisions…</T> : <T>Implement…</T>}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
