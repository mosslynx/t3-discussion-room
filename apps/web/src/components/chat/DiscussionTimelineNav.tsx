import { isDefaultDiscussionStageReviewStage } from "@t3tools/client-runtime/discussion";
import {
  discussionSummaryStep,
  type DiscussionInput,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  LockKeyholeIcon,
  MergeIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  discussionTurnTimestamp,
  type DiscussionJumpTarget,
  type DiscussionOutlineTurn,
} from "./discussion.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export interface DiscussionTimelineNavProps {
  readonly turns: ReadonlyArray<DiscussionOutlineTurn>;
  readonly members: DiscussionInput["participants"];
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly steps?: ReadonlyArray<WorkflowStep> | undefined;
  readonly runStartedAt?: string | null | undefined;
  readonly activeScope: string;
  readonly activeTurn: number | null;
  readonly onJump: (target: DiscussionJumpTarget) => void;
  readonly compact?: boolean;
}

export function DiscussionTimelineNav({
  turns,
  members,
  providers,
  steps,
  runStartedAt,
  activeScope,
  activeTurn,
  onJump,
  compact = false,
}: DiscussionTimelineNavProps) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [expandedTurnOverrides, setExpandedTurnOverrides] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const stepByName = steps ? new Map(steps.map((step) => [step.name, step])) : null;

  let defaultActiveTurn: number | null = null;
  if (
    activeTurn !== null &&
    turns.some((item) => item.turn === activeTurn && item.scope === activeScope)
  ) {
    defaultActiveTurn = activeTurn;
  } else {
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      if (turns[index]!.scope === activeScope) {
        defaultActiveTurn = turns[index]!.turn;
        break;
      }
    }
  }

  return (
    <nav
      aria-label={gt`Discussion timeline`}
      className={cn("flex min-w-0 flex-col", compact ? "gap-0.5" : "gap-1")}
    >
      <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
        {turns.map((item) => {
          const isActive =
            defaultActiveTurn !== null &&
            item.turn === defaultActiveTurn &&
            item.scope === activeScope;
          const hasCompletedSummary =
            item.summary?.status === "completed" && item.summary.hasContent;
          const hasSummaryNode = hasCompletedSummary || item.summary?.status === "running";
          const hasMemberChildren = item.replies.length > 0;
          const isExpanded = hasMemberChildren && (expandedTurnOverrides.get(item.turn) ?? false);
          const ModeIcon =
            item.visibility === "independent"
              ? Columns2Icon
              : item.scope !== "public"
                ? LockKeyholeIcon
                : MessagesSquareIcon;
          const scopeBadge =
            item.scope !== activeScope
              ? item.audience !== null
                ? item.audience
                    .map((index) => members[index]?.name)
                    .filter(Boolean)
                    .join(", ")
                : gt({ context: "discussion timeline public room badge" })`Public`
              : null;
          const turnTimestamp =
            (stepByName !== null || runStartedAt
              ? discussionTurnTimestamp(item.turn, stepByName ?? [], runStartedAt)
              : null) ??
            item.timestamp ??
            null;
          const replyCount = item.replyCount ?? item.replies.length;
          const formattedTimestamp = turnTimestamp
            ? formatDayAwareTimestamp(turnTimestamp, timestampFormat, undefined, undefined, m)
            : "";
          const tooltipTimestamp = turnTimestamp
            ? formatChatTimestampTooltip(turnTimestamp, timestampFormat, m)
            : "";

          return (
            <li key={item.turn} className="min-w-0">
              <div
                className={cn(
                  "flex min-w-0 items-start gap-0.5 rounded-lg transition-colors",
                  isActive
                    ? "bg-accent/60 text-foreground"
                    : "text-foreground/80 hover:bg-muted/50",
                )}
              >
                {hasMemberChildren ? (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={
                      isExpanded
                        ? gt`Collapse round ${{ number: item.turn + 1 }}`
                        : gt`Expand round ${{ number: item.turn + 1 }}`
                    }
                    onClick={() =>
                      setExpandedTurnOverrides((previous) =>
                        new Map(previous).set(item.turn, !isExpanded),
                      )
                    }
                    className={cn(
                      "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      compact ? "mt-0.5" : "mt-1",
                    )}
                  >
                    {isExpanded ? (
                      <ChevronDownIcon className="size-3" aria-hidden />
                    ) : (
                      <ChevronRightIcon className="size-3" aria-hidden />
                    )}
                  </button>
                ) : (
                  <span
                    className={cn("size-5 shrink-0", compact ? "mt-0.5" : "mt-1")}
                    aria-hidden
                  />
                )}
                <button
                  type="button"
                  aria-current={isActive ? "location" : undefined}
                  onClick={() =>
                    onJump({
                      audience: item.audience,
                      turn: item.turn,
                      rowId: item.rowId,
                      kind: "turn",
                    })
                  }
                  className={cn(
                    "flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 rounded-md pe-1.5 text-left text-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    compact ? "py-1" : "py-1.5",
                  )}
                >
                  <span className="flex h-4 shrink-0 items-center gap-1.5">
                    <span className="shrink-0 text-2xs font-medium tabular-nums text-muted-foreground">
                      {item.turn + 1}
                    </span>
                    <ModeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate font-medium leading-4" dir="auto">
                        {item.stageReviewStage
                          ? isDefaultDiscussionStageReviewStage(item.stageReviewStage)
                            ? gt`Stage review`
                            : gt`Stage review · ${{ stage: item.stageReviewStage }}`
                          : item.title}
                      </span>
                      {!formattedTimestamp && scopeBadge ? (
                        <span className="max-w-18 shrink-0 truncate rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                          {scopeBadge}
                        </span>
                      ) : !formattedTimestamp &&
                        item.automatic &&
                        item.visibility !== "independent" ? (
                        <span className="shrink-0 rounded bg-muted/60 px-1 py-px text-3xs font-normal text-muted-foreground">
                          {gt({ context: "discussion timeline open floor short badge" })`Open`}
                        </span>
                      ) : null}
                      {item.isRunning ? (
                        <span
                          data-timeline-running-dot=""
                          className="size-1.5 shrink-0 rounded-full bg-info"
                          aria-hidden="true"
                        />
                      ) : null}
                      {replyCount > 0 ? (
                        <span className="shrink-0 text-2xs font-normal tabular-nums text-muted-foreground">
                          {replyCount}
                        </span>
                      ) : null}
                    </span>
                    {turnTimestamp && formattedTimestamp ? (
                      <span className="flex w-full min-w-0 items-center gap-1.5 text-2xs leading-3.5 text-muted-foreground">
                        <SharedTooltipTrigger
                          render={
                            <time
                              dateTime={turnTimestamp}
                              className="min-w-0 truncate tabular-nums"
                            />
                          }
                          label={tooltipTimestamp}
                          side="right"
                          disabled={!tooltipTimestamp}
                        >
                          {formattedTimestamp}
                        </SharedTooltipTrigger>
                        {scopeBadge ? (
                          <span className="max-w-20 shrink-0 truncate rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                            {scopeBadge}
                          </span>
                        ) : item.automatic && item.visibility !== "independent" ? (
                          <span className="shrink-0 rounded bg-muted/60 px-1 py-px text-3xs font-normal text-muted-foreground">
                            {gt({ context: "discussion timeline open floor short badge" })`Open`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                </button>
              </div>
              {hasSummaryNode || isExpanded ? (
                <div className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-border/60 pl-2">
                  {hasSummaryNode && item.summary ? (
                    <button
                      type="button"
                      onClick={() =>
                        onJump({
                          audience: item.audience,
                          turn: item.turn,
                          rowId: discussionSummaryStep(item.turn),
                          kind: "summary",
                        })
                      }
                      className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-foreground/85 transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <MergeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {item.summary.status === "running" ? (
                          gt`Summarizing…`
                        ) : (
                          <T>Round summary</T>
                        )}
                      </span>
                      {item.summary.status === "running" ? (
                        <span
                          data-timeline-running-dot=""
                          className="size-1.5 shrink-0 rounded-full bg-info"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  ) : null}
                  {isExpanded
                    ? item.replies.map((reply) => {
                        const member = members[reply.member];
                        const provider = member
                          ? providers.find((entry) => entry.instanceId === member.instanceId)
                          : undefined;
                        return (
                          <button
                            key={reply.name}
                            type="button"
                            onClick={() =>
                              onJump({
                                audience: item.audience,
                                turn: item.turn,
                                rowId: reply.name,
                                kind: "reply",
                                replyName: reply.name,
                              })
                            }
                            className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                              {provider ? (
                                <ProviderInstanceIcon
                                  {...provider}
                                  className="size-3.5"
                                  iconClassName="size-3.5 shrink-0"
                                />
                              ) : (
                                <MessagesSquareIcon
                                  className="size-3.5 text-muted-foreground"
                                  aria-hidden
                                />
                              )}
                            </span>
                            {reply.pass > 0 ? (
                              <span className="shrink-0 text-2xs text-muted-foreground/75">
                                <span aria-hidden="true">↳</span>
                                {reply.replyTo ? (
                                  <span className="sr-only">
                                    {gt`Replying to ${{ name: reply.replyTo }}`}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                            <span className="shrink-0 font-medium text-foreground/85">
                              {reply.memberName}
                            </span>
                            <span
                              className="min-w-0 flex-1 truncate text-2xs text-muted-foreground"
                              dir="auto"
                            >
                              {reply.preview || (reply.status === "running" ? gt`Replying…` : "")}
                            </span>
                            {reply.status === "running" ? (
                              <span
                                data-timeline-running-dot=""
                                className="size-1.5 shrink-0 rounded-full bg-info"
                                aria-hidden="true"
                              />
                            ) : null}
                          </button>
                        );
                      })
                    : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
