import {
  type DiscussionInput,
  type DiscussionRoundSummary,
  discussionSummaryStep,
  type ModelSelection,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type WorkflowStep,
} from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  MergeIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";
import { resolveComposerDraftKey, useComposerDraftStore } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  discussionPlainSummary,
  isDiscussionDecisionInDraft,
  resolveDiscussionSummaryAttribution,
} from "./discussion.logic";

const DEFAULT_VISIBLE_CONCLUSIONS = 4;
const DEFAULT_VISIBLE_DECISIONS = 4;

function withUniqueKeys<T>(
  items: ReadonlyArray<T>,
  baseKey: (item: T) => string,
): Array<{ readonly key: string; readonly item: T }> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = baseKey(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${count}`, item };
  });
}

function formatRoundSummaryCopyText(
  summary: DiscussionRoundSummary,
  labels: {
    readonly conclusions: string;
    readonly disagreements: string;
    readonly decisions: string;
  },
): string {
  const hasStructured =
    summary.conclusions.length > 0 ||
    summary.disagreements.length > 0 ||
    summary.decisions.length > 0;
  if (!hasStructured && summary.markdown?.trim()) {
    return summary.markdown.trim();
  }
  const sections: string[] = [summary.headline];
  if (summary.conclusions.length > 0) {
    sections.push(
      `## ${labels.conclusions}\n${summary.conclusions
        .map((point, index) => {
          const attributed = point.members?.length ? ` (${point.members.join(", ")})` : "";
          return `${index + 1}. ${point.text}${attributed}`;
        })
        .join("\n")}`,
    );
  }
  if (summary.disagreements.length > 0) {
    sections.push(
      `## ${labels.disagreements}\n${summary.disagreements
        .map((entry) =>
          [
            `- ${entry.topic}`,
            ...entry.positions.map((position) => `  - ${position.member}: ${position.stance}`),
          ].join("\n"),
        )
        .join("\n")}`,
    );
  }
  if (summary.decisions.length > 0) {
    sections.push(
      `## ${labels.decisions}\n${summary.decisions.map((decision) => `- ${decision}`).join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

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

function DiscussionRoundSummaryDecisionButton({
  decision,
  draftTarget,
  draftPrompt,
  onUseDecision,
}: {
  readonly decision: string;
  readonly draftTarget?: ScopedThreadRef | null | undefined;
  readonly draftPrompt: string;
  readonly onUseDecision?: ((decisionText: string) => void) | undefined;
}) {
  const isInDraft = useComposerDraftStore((state) => {
    const key = draftTarget ? resolveComposerDraftKey(state, draftTarget) : null;
    const livePrompt = draftTarget
      ? key
        ? (state.draftsByThreadKey[key]?.prompt ?? "")
        : ""
      : draftPrompt;
    return isDiscussionDecisionInDraft({
      livePrompt,
      decisionText: decision,
    });
  });

  return (
    <button
      type="button"
      disabled={!onUseDecision}
      data-in-draft={isInDraft ? "true" : undefined}
      onClick={() => onUseDecision?.(decision)}
      className={cn(
        "group/decision flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm leading-relaxed transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-70",
        isInDraft
          ? "bg-accent/55 text-foreground hover:bg-accent/70"
          : "bg-muted/35 text-foreground hover:bg-muted/70",
      )}
    >
      {isInDraft ? (
        <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />
      ) : (
        <MessageSquarePlusIcon
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-colors group-hover/decision:text-foreground"
          aria-hidden
        />
      )}
      <span data-thread-find-text="true" dir="auto" className="min-w-0 flex-1 wrap-anywhere">
        {decision}
      </span>
      {isInDraft ? (
        <span className="mt-0.5 shrink-0 rounded-md bg-background/80 px-1.5 py-0.5 text-2xs font-medium text-success">
          <T>In draft</T>
        </span>
      ) : (
        <ArrowUpRightIcon
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70 transition-colors group-hover/decision:text-foreground"
          aria-hidden
        />
      )}
    </button>
  );
}

export function DiscussionRoundSummaryCard({
  turn,
  step,
  status,
  summary,
  members,
  audienceMembers,
  defaultMemberIndex,
  providers,
  options,
  summaryModel,
  canSummarize,
  busy = false,
  findActive = false,
  draftTarget,
  draftPrompt = "",
  onSummarize,
  onUseDecision,
}: {
  readonly turn: number;
  readonly step: WorkflowStep;
  readonly status: WorkflowStep["status"];
  readonly summary: DiscussionRoundSummary | null;
  readonly members: DiscussionInput["participants"];
  readonly audienceMembers: readonly number[];
  readonly defaultMemberIndex: number;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly options?: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>> | undefined;
  readonly summaryModel?: ModelSelection | null | undefined;
  readonly canSummarize: boolean;
  readonly busy?: boolean;
  readonly findActive?: boolean;
  readonly draftTarget?: ScopedThreadRef | null | undefined;
  readonly draftPrompt?: string | undefined;
  readonly onSummarize?: ((memberIndex?: number) => void) | undefined;
  readonly onUseDecision?: ((decisionText: string) => void) | undefined;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const [resummarizeOpen, setResummarizeOpen] = useState(false);
  const [conclusionsExpanded, setConclusionsExpanded] = useState(false);
  const [decisionsExpanded, setDecisionsExpanded] = useState(false);
  const rowId = discussionSummaryStep(turn);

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
              <T>Merging consensus, disagreements, and open decisions…</T>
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
              <div className="font-medium text-foreground">
                <T>Round summary failed</T>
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
  const hasStructured =
    summary.conclusions.length > 0 ||
    summary.disagreements.length > 0 ||
    summary.decisions.length > 0;
  const markdownFallback = !hasStructured && summary.markdown?.trim() ? summary.markdown : null;
  const normalizedHeadline = summary.headline.replace(/…$/, "").trim();
  const showHeadline =
    hasStructured ||
    !markdownFallback ||
    (summary.headline !== "…" &&
      normalizedHeadline.length > 0 &&
      !discussionPlainSummary(markdownFallback).startsWith(normalizedHeadline));

  const showAllConclusions =
    findActive || conclusionsExpanded || summary.conclusions.length <= DEFAULT_VISIBLE_CONCLUSIONS;
  const visibleConclusions = showAllConclusions
    ? summary.conclusions
    : summary.conclusions.slice(0, DEFAULT_VISIBLE_CONCLUSIONS);
  const hiddenConclusionsCount = summary.conclusions.length - visibleConclusions.length;

  const showAllDecisions =
    findActive || decisionsExpanded || summary.decisions.length <= DEFAULT_VISIBLE_DECISIONS;
  const visibleDecisions = showAllDecisions
    ? summary.decisions
    : summary.decisions.slice(0, DEFAULT_VISIBLE_DECISIONS);
  const hiddenDecisionsCount = summary.decisions.length - visibleDecisions.length;

  const copySummary = () => {
    const text = formatRoundSummaryCopyText(summary, {
      conclusions: gt`Key conclusions`,
      disagreements: gt`Open disagreements`,
      decisions: gt`Needs your decision`,
    });
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };

  const hasBody =
    showHeadline ||
    summary.conclusions.length > 0 ||
    summary.disagreements.length > 0 ||
    summary.decisions.length > 0 ||
    markdownFallback !== null;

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
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <MergeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="font-medium text-foreground">
            <T>Round summary</T>
          </span>
          {attribution.label ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              {attribution.provider ? (
                <ProviderInstanceIcon
                  {...attribution.provider}
                  className="size-3.5 shrink-0"
                  iconClassName="size-3.5"
                />
              ) : null}
              <span className="truncate">{gt`Summarized by ${{ name: attribution.label }}`}</span>
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="xs" variant="ghost-muted" onClick={copySummary}>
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

      {hasBody ? (
        <div
          className="mt-4 space-y-4"
          data-discussion-quote-source={discussionSummaryStep(turn)}
          data-discussion-quote-author={attribution.label ?? ""}
        >
          {showHeadline ? (
            <p
              data-thread-find-text="true"
              dir="auto"
              className="text-base font-medium leading-relaxed wrap-anywhere text-foreground"
            >
              {summary.headline}
            </p>
          ) : null}

          {summary.conclusions.length > 0 ? (
            <div className="space-y-2.5">
              <h4 className="text-xs font-medium text-muted-foreground">
                <T>Key conclusions</T>
              </h4>
              <ol className="space-y-3">
                {withUniqueKeys(visibleConclusions, (point) => point.text).map(
                  ({ key, item: point }, index) => (
                    <li key={key} className="flex items-start gap-2.5">
                      <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted/70 text-2xs font-medium tabular-nums text-foreground/80">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div data-thread-find-text="true" dir="auto">
                          <ChatMarkdown
                            text={point.text}
                            cwd={undefined}
                            className="text-sm leading-relaxed [&>p]:my-0"
                          />
                        </div>
                        {point.members && point.members.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {withUniqueKeys(point.members, (memberName) => memberName).map(
                              ({ key: memberKey, item: memberName }) => (
                                <span
                                  key={memberKey}
                                  data-thread-find-text="true"
                                  className="rounded-md bg-muted/45 px-1.5 py-0.5 text-2xs text-muted-foreground/85"
                                >
                                  {memberName}
                                </span>
                              ),
                            )}
                          </div>
                        ) : null}
                      </div>
                    </li>
                  ),
                )}
              </ol>
              {!findActive && summary.conclusions.length > DEFAULT_VISIBLE_CONCLUSIONS ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={conclusionsExpanded}
                  onClick={() => setConclusionsExpanded((expanded) => !expanded)}
                >
                  <ChevronDownIcon
                    className={cn("transition-transform", conclusionsExpanded && "rotate-180")}
                    aria-hidden
                  />
                  {conclusionsExpanded
                    ? gt({ context: "collapse expanded round summary list" })`Collapse`
                    : gt`${plural(
                        { count: hiddenConclusionsCount },
                        {
                          one: part`Show ${{ count: hiddenConclusionsCount }} more conclusion`,
                          other: part`Show ${{ count: hiddenConclusionsCount }} more conclusions`,
                        },
                      )}`}
                </Button>
              ) : null}
            </div>
          ) : null}

          {summary.disagreements.length > 0 ? (
            <div className="space-y-2.5">
              <h4 className="text-xs font-medium text-muted-foreground">
                <T>Open disagreements</T>
              </h4>
              <div className="space-y-2">
                {withUniqueKeys(summary.disagreements, (entry) => entry.topic).map(
                  ({ key, item: entry }) => (
                    <div key={key} className="space-y-1.5 rounded-lg bg-muted/30 px-3.5 py-2.5">
                      <div
                        data-thread-find-text="true"
                        dir="auto"
                        className="text-xs font-medium wrap-anywhere text-foreground"
                      >
                        {entry.topic}
                      </div>
                      <div className="space-y-1">
                        {withUniqueKeys(
                          entry.positions,
                          (position) => `${position.member}:${position.stance}`,
                        ).map(({ key: positionKey, item: position }) => (
                          <div
                            key={positionKey}
                            className="flex items-baseline gap-2 text-xs leading-relaxed"
                          >
                            <span
                              data-thread-find-text="true"
                              className="shrink-0 rounded-md bg-muted/55 px-1.5 py-0.5 text-2xs font-medium text-foreground/80"
                            >
                              {position.member}
                            </span>
                            <span
                              data-thread-find-text="true"
                              dir="auto"
                              className="min-w-0 flex-1 wrap-anywhere text-muted-foreground"
                            >
                              {position.stance}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ),
                )}
              </div>
            </div>
          ) : null}

          {summary.decisions.length > 0 ? (
            <div className="space-y-2.5">
              <h4 className="text-xs font-medium text-muted-foreground">
                <T>Needs your decision</T>
              </h4>
              <div className="space-y-1.5">
                {withUniqueKeys(visibleDecisions, (decision) => decision).map(
                  ({ key, item: decision }) => (
                    <DiscussionRoundSummaryDecisionButton
                      key={key}
                      decision={decision}
                      draftTarget={draftTarget}
                      draftPrompt={draftPrompt}
                      onUseDecision={onUseDecision}
                    />
                  ),
                )}
              </div>
              {!findActive && summary.decisions.length > DEFAULT_VISIBLE_DECISIONS ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={decisionsExpanded}
                  onClick={() => setDecisionsExpanded((expanded) => !expanded)}
                >
                  <ChevronDownIcon
                    className={cn("transition-transform", decisionsExpanded && "rotate-180")}
                    aria-hidden
                  />
                  {decisionsExpanded
                    ? gt({ context: "collapse expanded round summary list" })`Collapse`
                    : gt`${plural(
                        { count: hiddenDecisionsCount },
                        {
                          one: part`Show ${{ count: hiddenDecisionsCount }} more decision`,
                          other: part`Show ${{ count: hiddenDecisionsCount }} more decisions`,
                        },
                      )}`}
                </Button>
              ) : null}
            </div>
          ) : null}

          {markdownFallback ? (
            <div data-thread-find-text="true">
              <ChatMarkdown
                text={markdownFallback}
                cwd={undefined}
                className="text-sm leading-relaxed"
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
