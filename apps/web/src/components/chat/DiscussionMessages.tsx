import {
  DISCUSSION_PASS,
  discussionAudienceOf,
  type DiscussionInput,
  type DiscussionMessage,
  discussionMessageStep,
  discussionSummaryStep,
  type EnvironmentId,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type WorkflowStep,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import {
  Columns2Icon,
  GitBranchIcon,
  ListIcon,
  ListTreeIcon,
  LockKeyholeIcon,
  MergeIcon,
  MessagesSquareIcon,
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
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ChatCanvasTimelineContext, useChatCanvas } from "./ChatCanvasContext";
import { MarkdownFindContext } from "./markdownFindContext";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ScrollToEndButton } from "./TimelineOverlays";
import {
  discussionBranchContext,
  discussionBranchSummaries,
  discussionDefaultSummaryMember,
  discussionFindRevealTargets,
  discussionOutlineTurns,
  discussionPlainSummary,
  discussionProcessCollapseDefault,
  discussionReplyChainPreview,
  discussionReplyTo,
  discussionRunningScopes,
  discussionStepEnvironmentId,
  discussionTurnSummary,
  discussionVisibleTurnFromRects,
  independentTurnState,
  resolveDiscussionCompareLayout,
  shouldShowDiscussionScrollToBottom,
  type DiscussionFindMatch,
  type DiscussionJumpTarget,
  type DiscussionTimeline,
  type DiscussionSource,
} from "./discussion.logic";
import {
  DiscussionRoundSummaryCard,
  DiscussionSummaryMemberList,
} from "./DiscussionRoundSummaryCard";
import type { Audience } from "./DiscussionShare";
import { SourcePreview } from "./DiscussionShare";
import { DiscussionTimelineNav } from "./DiscussionTimelineNav";
import { DiscussionTurn } from "./DiscussionTurn";
import { useThreadFindHighlights } from "./threadFindHighlights";

export const discussionIcons = {
  single: LockKeyholeIcon,
  independent: Columns2Icon,
  public: MessagesSquareIcon,
  group: UsersIcon,
};

const BRANCH_CONTEXT_RECENT_LIMIT = 3;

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
      <div dir="auto" data-thread-find-text="true" className="whitespace-pre-wrap">
        {text}
      </div>
    </div>
  );
}

export function DiscussionMessages({
  environmentId,
  detailsThreadRef,
  data,
  jumpToEnd,
  timeline,
  viewTimeline,
  allTimeline,
  audience,
  onViewAudience,
  sources,
  onShare,
  selectedQuotes,
  labels,
  providers,
  options,
  onQuote,
  onReply,
  onSummarize,
  onContinueOpenFloor,
  onUseDecision,
  canContinue,
  summarizingTurns,
  disabled,
  findOpen,
  findQuery,
  activeFindMatch,
  findNavigationId,
  findBar,
  activeTurn,
  onActiveTurnChange,
  jumpRequest,
  onJumpToTarget,
  showScrollToBottom,
  onShowScrollToBottomChange,
}: {
  environmentId: EnvironmentId;
  detailsThreadRef: ScopedThreadRef | null;
  data: WorkflowRunDetail;
  jumpToEnd: RefObject<(() => void) | null>;
  timeline: DiscussionTimeline;
  viewTimeline: DiscussionTimeline;
  allTimeline: DiscussionTimeline;
  audience: Audience;
  onViewAudience: (audience: Audience) => void;
  sources: readonly DiscussionSource[];
  onShare: (source: DiscussionSource) => void;
  selectedQuotes: ReadonlyArray<string>;
  labels: Record<keyof typeof discussionIcons, string>;
  providers: ReadonlyArray<ProviderInstanceEntry>;
  options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  onQuote: (ids: string[]) => void;
  onReply: (index: number, sourceId?: string) => void;
  onSummarize?: ((turn: number, memberIndex: number) => void) | undefined;
  onContinueOpenFloor?: ((turnItem: DiscussionTimeline[number]) => void) | undefined;
  onUseDecision?: ((decisionText: string) => void) | undefined;
  canContinue?: boolean | undefined;
  summarizingTurns?: ReadonlySet<number> | undefined;
  disabled: boolean;
  findOpen: boolean;
  findQuery: string;
  activeFindMatch: DiscussionFindMatch | null;
  findNavigationId: number;
  findBar?: ReactNode;
  activeTurn?: number | null | undefined;
  onActiveTurnChange?: ((turn: number | null) => void) | undefined;
  jumpRequest?: { readonly id: number; readonly target: DiscussionJumpTarget } | null | undefined;
  onJumpToTarget?: ((target: DiscussionJumpTarget) => void) | undefined;
  showScrollToBottom: boolean;
  onShowScrollToBottomChange: (show: boolean) => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const canvas = useChatCanvas();
  const canvasTimeline = use(ChatCanvasTimelineContext);
  const registerTimeline = canvasTimeline?.registerTimeline;
  const detailsCardInlineOpen = useRightPanelStore((state) =>
    detailsThreadRef === null
      ? false
      : selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, detailsThreadRef, "inline"),
  );
  const inlineDetailsVisible = canvas?.detailsCardPlacement !== null && detailsCardInlineOpen;
  const view = useRef<HTMLDivElement>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const [expandedReplies, setExpandedReplies] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedReplies, setCollapsedReplies] = useState<ReadonlySet<string>>(() => new Set());
  const [processOpenOverrides, setProcessOpenOverrides] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const [summaryPickerTurn, setSummaryPickerTurn] = useState<number | null>(null);
  const [timelinePopoverOpen, setTimelinePopoverOpen] = useState(false);
  const [compareTurns, setCompareTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [openContextScopes, setOpenContextScopes] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedAllContextScopes, setExpandedAllContextScopes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [lastRevealedKey, setLastRevealedKey] = useState<string | null>(null);
  const [lastHandledJumpId, setLastHandledJumpId] = useState<number | null>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const lastScrolledFindKey = useRef<string | null>(null);
  const lastScrolledJumpId = useRef<number | null>(null);
  const highlightedElementRef = useRef<HTMLElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const activeScope = audience === null ? "public" : [...audience].sort((a, b) => a - b).join(",");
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
      if (jumpTurnItem.replies.length >= 2) {
        const turnToOpen = target.turn;
        setProcessOpenOverrides((previous) =>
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
  const revealTargets = findActive ? discussionFindRevealTargets(activeFindMatch) : null;
  const revealKey =
    revealTargets &&
    (revealTargets.expandCardTurn !== null ||
      revealTargets.expandProcessTurn !== null ||
      revealTargets.expandReplyName !== null)
      ? `${findNavigationId}:${activeFindMatch?.id ?? ""}`
      : null;
  if (revealTargets !== null && revealKey !== null && revealKey !== lastRevealedKey) {
    setLastRevealedKey(revealKey);
    if (revealTargets.expandCardTurn !== null) {
      const turnToOpen = revealTargets.expandCardTurn;
      setCardOpen((previous) =>
        previous.get(turnToOpen) === true ? previous : new Map(previous).set(turnToOpen, true),
      );
    }
    if (revealTargets.expandProcessTurn !== null) {
      const turnToOpen = revealTargets.expandProcessTurn;
      setProcessOpenOverrides((previous) =>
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
  const scrollToEnd = (animated = false) => {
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
  const members = data.discussion!.participants;
  const canReply = data.run.endedAt === null && !disabled;
  const latestTurnInView = viewTimeline.at(-1)?.turn ?? -1;
  const latestAllTurn = allTimeline.at(-1)?.turn ?? -1;
  const stepNames = new Set(data.steps.map((step) => step.name));
  const branches = discussionBranchSummaries(allTimeline, members.length);
  const runningScopes = discussionRunningScopes(
    allTimeline,
    members.length,
    data.run.endedAt === null,
  );
  const outlineTurns = discussionOutlineTurns(allTimeline, data.steps, members);
  let effectiveActiveTurn: number | null = null;
  if (
    activeTurn !== null &&
    activeTurn !== undefined &&
    outlineTurns.some((item) => item.turn === activeTurn && item.scope === activeScope)
  ) {
    effectiveActiveTurn = activeTurn;
  } else {
    for (let index = outlineTurns.length - 1; index >= 0; index -= 1) {
      if (outlineTurns[index]!.scope === activeScope) {
        effectiveActiveTurn = outlineTurns[index]!.turn;
        break;
      }
    }
  }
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
  const compareLayout =
    canvas && canvas.container.width > 0
      ? resolveDiscussionCompareLayout({
          containerWidth: canvas.container.width,
          lanePadding: canvas.lane.padding,
          chatLeft: canvas.layout.chat.left,
          chatWidth: canvas.layout.chat.width,
          chatInsetStart: canvas.layout.chat.insetStart,
          inlineDetailsCardX: inlineDetailsVisible
            ? (canvas.detailsCardPlacement?.x ?? null)
            : null,
        })
      : null;

  const activeFindKey =
    findActive && activeFindMatch ? `${findNavigationId}:${activeFindMatch.id}` : null;

  useThreadFindHighlights({
    container: scrollContainer,
    query: trimmedFindQuery,
    activeRowId: findActive ? (activeFindMatch?.id ?? null) : null,
    activeOccurrence: 0,
    navigationId: findNavigationId,
    onActiveRange: (range) => {
      if (!activeFindKey || lastScrolledFindKey.current === activeFindKey) return;
      const target = range?.startContainer.parentElement;
      if (target && view.current?.contains(target)) {
        follow.current = false;
        lastScrolledFindKey.current = activeFindKey;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    },
  });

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
    follow.current = false;
    lastScrolledFindKey.current = activeFindKey;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeFindKey, activeFindMatch]);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears any pending jump highlight timer on unmount
  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) {
        ownerWindow.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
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

  const openDetailsPanel = () => {
    if (!detailsThreadRef) return;
    useRightPanelStore
      .getState()
      .setThreadPanelOpen(
        detailsThreadRef,
        canvas?.detailsCardPlacement ? "inline" : "popover",
        true,
      );
  };

  const timelineTriggerLabel =
    effectiveActiveTurn !== null
      ? gt`Round ${{ current: effectiveActiveTurn + 1 }} / ${{ total: outlineTurns.length }}`
      : gt`${plural(
          { count: outlineTurns.length },
          {
            one: part`Timeline · ${{ count: outlineTurns.length }} round`,
            other: part`Timeline · ${{ count: outlineTurns.length }} rounds`,
          },
        )}`;
  const timelinePopoverTrigger =
    !inlineDetailsVisible && outlineTurns.length > 0 && onJumpToTarget ? (
      <Popover open={timelinePopoverOpen} onOpenChange={setTimelinePopoverOpen}>
        <PopoverTrigger render={<Button size="xs" variant="ghost-muted" className="shrink-0" />}>
          <ListTreeIcon aria-hidden />
          <span className="tabular-nums">{timelineTriggerLabel}</span>
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="end" width="md" padding="compact">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-medium text-foreground">
                <T>Discussion timeline</T>
              </span>
              <span className="text-2xs tabular-nums text-muted-foreground">
                {gt`${plural(
                  { count: outlineTurns.length },
                  {
                    one: part`${{ count: outlineTurns.length }} round`,
                    other: part`${{ count: outlineTurns.length }} rounds`,
                  },
                )}`}
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto">
              <DiscussionTimelineNav
                turns={outlineTurns}
                members={members}
                providers={providers}
                activeScope={activeScope}
                activeTurn={activeTurn ?? null}
                onJump={(target) => {
                  setTimelinePopoverOpen(false);
                  onJumpToTarget(target);
                }}
              />
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    ) : null;

  return (
    <>
      <div data-chat-canvas-top-bar className="shrink-0">
        {audience === null ? (
          inlineDetailsVisible ? null : (
            <div className="border-b border-border/60">
              <div className="chat-composer-lane flex h-8 w-full min-w-0 items-center">
                <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-md py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={openDetailsPanel}
                  >
                    <span className="flex shrink-0 items-center -space-x-1">
                      {members.slice(0, 4).map((member) => {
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
                    <span className="truncate font-medium text-foreground/85">
                      {gt`${plural(
                        { count: members.length },
                        {
                          one: part`${{ count: members.length }} member`,
                          other: part`${{ count: members.length }} members`,
                        },
                      )}`}
                    </span>
                  </button>
                  {branches.length > 0 ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {branches.map(({ audience: branch, count }) => (
                        <Button
                          key={branch.join(",")}
                          size="xs"
                          variant="ghost-muted"
                          onClick={() => onViewAudience(branch)}
                        >
                          <LockKeyholeIcon aria-hidden />
                          <span className="max-w-28 truncate">
                            {branch.map((i) => members[i]?.name).join(", ")}
                          </span>
                          <span className="tabular-nums">({count})</span>
                          {runningScopes.has(branch.join(",")) ? (
                            <span className="size-1.5 rounded-full bg-info" aria-hidden />
                          ) : null}
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1" />
                  )}
                  {timelinePopoverTrigger}
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    className="shrink-0"
                    onClick={openDetailsPanel}
                  >
                    <T>Details</T>
                  </Button>
                </div>
              </div>
            </div>
          )
        ) : (
          <div className="border-b border-border/60">
            <div className="chat-composer-lane flex h-9 w-full min-w-0 items-center">
              <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-1.5 text-xs">
                <Button size="xs" variant="ghost-muted" onClick={() => onViewAudience(null)}>
                  ← {gt`Back to discussion`}
                  {otherScopeRunning ? (
                    <span className="size-1.5 rounded-full bg-info" aria-hidden />
                  ) : null}
                </Button>
                <span className="text-muted-foreground/60" aria-hidden>
                  ·
                </span>
                <LockKeyholeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">
                  {audience.length === 1
                    ? gt`Private chat with ${{ name: members[audience[0]!]?.name ?? "" }}`
                    : gt`Group · ${{ names: audience.map((i) => members[i]?.name).join(", ") }}`}
                </span>
                {!inlineDetailsVisible ? (
                  <>
                    {timelinePopoverTrigger}
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      className="shrink-0"
                      onClick={openDetailsPanel}
                    >
                      <T>Details</T>
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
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
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) follow.current = true;
            else if (el.scrollTop < lastTop.current) follow.current = false;
            lastTop.current = el.scrollTop;
            syncScrollToBottom(
              shouldShowDiscussionScrollToBottom({
                scrollHeight: el.scrollHeight,
                scrollTop: el.scrollTop,
                clientHeight: el.clientHeight,
                following: follow.current,
              }),
            );
            if (onActiveTurnChange) {
              const containerTop = el.getBoundingClientRect().top;
              const turnNodes = el.querySelectorAll<HTMLElement>("[data-discussion-turn]");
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
            }
          }}
        >
          <MarkdownFindContext value={findActive}>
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
                                <div className="flex items-center justify-end gap-1 text-2xs text-muted-foreground/80">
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
                                </div>
                                <div
                                  dir="auto"
                                  className="rounded-2xl bg-message/70 px-4 py-2.5 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-message-foreground/90"
                                >
                                  {byId.get(discussionMessageStep(turn))?.text ?? message.question}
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
                                return (
                                  <article key={name} className="flex items-start gap-2.5 text-sm">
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
                                        <span className="text-xs wrap-anywhere text-muted-foreground">
                                          {modelName}
                                        </span>
                                      </div>
                                      <ChatMarkdown
                                        text={step.result}
                                        cwd={undefined}
                                        className="text-sm leading-relaxed text-foreground/85"
                                      />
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
                const isQuestionFindActive = findActive && activeFindMatch?.id === questionRowId;
                const scope = message.audience;
                const sharedCount = replies.filter(({ name }) =>
                  allTimeline.some(
                    ({ turn: nextTurn, message: next }) =>
                      nextTurn > turn &&
                      next.visibility === "public" &&
                      (next.quotes.includes(name) || next.shares?.includes(name)),
                  ),
                ).length;
                const state = independentTurnState(
                  replies,
                  sharedCount,
                  viewTimeline.some((item) => item.turn > turn),
                );
                const collapse = message.visibility === "independent" && state.collapsed;
                const isOpen = cardOpen.get(turn) ?? !collapse;
                const isCompare =
                  message.visibility === "independent" &&
                  isOpen &&
                  replies.length >= 2 &&
                  compareTurns.has(turn);
                const canCompare = compareLayout === null || compareLayout.maxWidth >= 672;
                const summaryInfo = discussionTurnSummary(data.steps, turn);
                const hasCompletedSummary =
                  summaryInfo.status === "completed" && summaryInfo.summary !== null;
                const hasNextMessageStep = stepNames.has(discussionMessageStep(turn + 1));
                const hasRunningReply = replies.some(({ step }) => step?.status === "running");
                const hasPendingReply =
                  data.run.endedAt === null &&
                  !message.shareOnly &&
                  replies.some(({ step }) => step === undefined);
                const isAwaitingFollowUp =
                  data.run.endedAt === null &&
                  turn === latestAllTurn &&
                  data.run.status === "running" &&
                  !hasNextMessageStep &&
                  summaryInfo.status !== "running";
                const isTurnRunning = hasRunningReply || hasPendingReply || isAwaitingFollowUp;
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
                const turnAudienceMembers = discussionAudienceOf(message, members.length);
                const defaultSummaryMember = discussionDefaultSummaryMember(
                  turnItem,
                  members.length,
                );
                const isSummaryBusy = summarizingTurns?.has(turn) ?? false;
                const canSummarizeTurn =
                  canReply &&
                  data.run.status !== "paused" &&
                  !isTurnRunning &&
                  completedReplies.length > 0 &&
                  onSummarize !== undefined;
                const isEligibleForWrapUp =
                  (message.visibility === "public" || message.visibility === "group") &&
                  !isTurnRunning &&
                  replies.length >= 2 &&
                  completedReplies.length > 0 &&
                  canReply &&
                  data.run.status !== "paused";
                const showSummarizeAction =
                  isEligibleForWrapUp && !summaryInfo.step && onSummarize !== undefined;
                const showContinueAction =
                  isEligibleForWrapUp &&
                  turn === latestTurnInView &&
                  message.automatic &&
                  Boolean(canContinue) &&
                  onContinueOpenFloor !== undefined &&
                  summaryInfo.status !== "running";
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
                      const author = members[member]!;
                      const provider = providers.find(
                        (item) => item.instanceId === author.instanceId,
                      );
                      const model = message.models[member]?.model;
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
                        target !== null && step?.status === "running" && data.run.endedAt === null;
                      const source = byId.get(name);
                      const pass = Number(name.match(/reply-\d+-(\d+)-/)?.[1] ?? 0);
                      const replyTo = discussionReplyTo(
                        { member, name, step },
                        pass,
                        replies,
                        members,
                      );
                      const showActions =
                        message.visibility !== "independent" ||
                        isCompare ||
                        expandedReplies.has(name);
                      const isAlreadyPrivateWithMember =
                        audience !== null && audience.length === 1 && audience[0] === member;
                      const isReplyFindActive = findActive && activeFindMatch?.id === name;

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
                              {pass > 0 ? (
                                <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground/80">
                                  <ReplyIcon className="size-3 shrink-0" aria-hidden />
                                  <span>{replyTo ?? gt`You`}</span>
                                </span>
                              ) : null}
                              <span
                                data-thread-find-text="true"
                                className="min-w-0 flex-1 truncate"
                              >
                                {discussionPlainSummary(step.result)}
                              </span>
                              <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
                            </button>
                          </article>
                        );
                      }

                      const memberIcon = provider ? (
                        <ProviderInstanceIcon
                          {...provider}
                          className={isCompare ? "size-4" : "mt-1 size-4"}
                          iconClassName="size-4"
                        />
                      ) : (
                        <MessagesSquareIcon className={isCompare ? "size-4" : "mt-1 size-4"} />
                      );
                      const iconButton = isAlreadyPrivateWithMember ? (
                        <span className="shrink-0">{memberIcon}</span>
                      ) : (
                        <button
                          type="button"
                          className="shrink-0"
                          disabled={!canReply}
                          aria-label={gt`Private chat with ${{ name: author.name }}`}
                          onClick={() => onReply(member)}
                        >
                          {memberIcon}
                        </button>
                      );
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
                          <span className="text-xs wrap-anywhere text-muted-foreground">
                            {modelName}
                          </span>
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
                              {gt`Replying to ${replyTo ?? gt`You`}`}
                            </span>
                          ) : null}
                          {canReply && hasReply && showActions ? (
                            <div className="flex flex-wrap items-center pointer-fine:opacity-0 pointer-fine:group-focus-within/reply:opacity-100 pointer-fine:group-hover/reply:opacity-100">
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
                                  if (typeof step?.result === "string")
                                    void navigator.clipboard.writeText(step.result).then(() => {
                                      setCopied(name);
                                      setTimeout(() => setCopied(null), 1200);
                                    });
                                }}
                              >
                                {copied === name ? <CheckIcon /> : <CopyIcon />}
                                {copied === name ? gt`Copied` : gt`Copy`}
                              </Button>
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
                          ) : null}
                          {!isCompare &&
                          message.visibility === "independent" &&
                          expandedReplies.has(name) ? (
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              className="ml-auto shrink-0"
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
                          ) : null}
                          {canCollapseReply ? (
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              className="ml-auto shrink-0"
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
                      const statusFallback = (
                        <p className="text-sm text-muted-foreground">
                          {step?.status === "failed"
                            ? step.detail?.includes("interrupted") ||
                              step.detail === "Discussion turn stopped."
                              ? gt`Stopped`
                              : (step.detail ?? gt`Failed`)
                            : step?.status === "completed" || data.run.endedAt !== null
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
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                            {iconButton}
                            {headerContent}
                          </div>
                          <div className="min-w-0 flex-1 max-h-[26rem] overflow-y-auto space-y-2">
                            {turnView}
                            {typeof step?.result === "string" && hasReply ? (
                              <div data-thread-find-text="true">
                                <ChatMarkdown
                                  text={step.result}
                                  cwd={undefined}
                                  className="text-sm leading-relaxed"
                                />
                              </div>
                            ) : live ? null : (
                              statusFallback
                            )}
                          </div>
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
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
                            {headerContent}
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
                                  <div data-thread-find-text="true">
                                    <ChatMarkdown
                                      text={step.result}
                                      cwd={undefined}
                                      className="pt-1 text-sm leading-relaxed"
                                    />
                                  </div>
                                ) : null}
                              </>
                            ) : typeof step?.result === "string" && hasReply ? (
                              <div data-thread-find-text="true">
                                <ChatMarkdown
                                  text={step.result}
                                  cwd={undefined}
                                  className="text-sm leading-relaxed"
                                />
                              </div>
                            ) : live ? null : (
                              statusFallback
                            )}
                          </div>
                        </article>
                      );
                    })}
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
                      <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)">
                        <div className="ml-auto w-fit max-w-[85%] space-y-1.5">
                          <div className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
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
                    ) : null}
                    <div
                      className={
                        message.visibility === "independent"
                          ? isCompare
                            ? compareLayout
                              ? "@container/compare-card w-full min-w-0 rounded-xl border border-border/70 bg-card/70 p-3.5"
                              : "@container/compare-card mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-xl border border-border/70 bg-card/70 p-3.5"
                            : "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-xl border border-border/70 bg-card/70 p-3.5"
                          : "contents"
                      }
                      style={
                        isCompare && compareLayout
                          ? {
                              marginInlineStart: compareLayout.marginInlineStart,
                              maxWidth: compareLayout.maxWidth,
                            }
                          : undefined
                      }
                    >
                      {message.visibility === "independent" ? (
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
                              <span className="text-xs text-muted-foreground">
                                {state.finished
                                  ? sharedCount
                                    ? gt`${sharedCount} replies shared publicly`
                                    : gt`${state.completed} replies`
                                  : gt`Completed ${state.completed} / ${state.total}`}
                              </span>
                              {!isOpen
                                ? replies.slice(0, 4).map(({ member: memberIndex }) => {
                                    const member = members[memberIndex]!;
                                    const provider = providers.find(
                                      (item) => item.instanceId === member.instanceId,
                                    );
                                    return provider ? (
                                      <ProviderInstanceIcon
                                        key={member.name}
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
                          {isOpen && replies.length >= 2 && canCompare ? (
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
                      ) : null}
                      {message.visibility !== "independent" || isOpen ? (
                        <div
                          className={message.visibility === "independent" ? "mt-2.5" : "contents"}
                        >
                          {message.visibility !== "independent" ? (
                            <div className="ml-auto w-fit max-w-[85%] space-y-1.5">
                              <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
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
                                  (scope?.length ?? members.length) ? null : (
                                  " · " +
                                  message.recipients.map((i) => "@" + members[i]?.name).join(", ")
                                )}
                                {message.automatic
                                  ? " · " +
                                    (message.followUps ? gt`Open floor` : gt`Auto follow-up`)
                                  : null}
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
                          ) : null}
                          {hasCollapsibleProcess && !isProcessExpanded ? (
                            <button
                              type="button"
                              aria-expanded={false}
                              onClick={() =>
                                setProcessOpenOverrides((previous) =>
                                  new Map(previous).set(turn, true),
                                )
                              }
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
                                <span className="min-w-0 flex-1 truncate text-muted-foreground/80">
                                  {replyChain.join(" → ")}
                                </span>
                              ) : (
                                <span className="min-w-0 flex-1" />
                              )}
                              <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
                            </button>
                          ) : hasCollapsibleProcess ? (
                            <div className="space-y-3">
                              <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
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
                                    onClick={() =>
                                      setProcessOpenOverrides((previous) =>
                                        new Map(previous).set(turn, false),
                                      )
                                    }
                                  >
                                    <ChevronDownIcon />
                                    <T>Collapse discussion</T>
                                  </Button>
                                ) : null}
                              </div>
                              {renderedReplies}
                            </div>
                          ) : (
                            renderedReplies
                          )}
                          {message.visibility === "independent" && canReply && quoteIds.length ? (
                            <div
                              className={
                                isCompare
                                  ? "mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5"
                                  : "mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 pl-7"
                              }
                            >
                              <Button size="xs" variant="outline" onClick={() => onQuote(quoteIds)}>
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
                    {summaryInfo.step && summaryInfo.status ? (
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
                          members={members}
                          audienceMembers={turnAudienceMembers}
                          defaultMemberIndex={defaultSummaryMember}
                          providers={providers}
                          canSummarize={canSummarizeTurn}
                          busy={isSummaryBusy}
                          findActive={isSummaryFindActive}
                          onSummarize={
                            onSummarize
                              ? (memberIndex) => onSummarize(turn, memberIndex)
                              : undefined
                          }
                          onUseDecision={canReply && onUseDecision ? onUseDecision : undefined}
                        />
                      </div>
                    ) : null}
                    {showSummarizeAction || showContinueAction ? (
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
                                disabled={isSummaryBusy}
                                onClick={() => onSummarize(turn, defaultSummaryMember)}
                              >
                                <MergeIcon />
                                <T>Summarize this round</T>
                              </Button>
                              {turnAudienceMembers.length > 1 ? (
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
                                          aria-label={gt`Choose member to summarize`}
                                        />
                                      }
                                    >
                                      <ChevronDownIcon />
                                    </PopoverTrigger>
                                    <PopoverPopup side="bottom" align="end" padding="compact">
                                      <DiscussionSummaryMemberList
                                        audienceMembers={turnAudienceMembers}
                                        members={members}
                                        providers={providers}
                                        activeMember={defaultSummaryMember}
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
                    ) : null}
                  </div>
                );
              })}
            </div>
          </MarkdownFindContext>
        </div>
        {showScrollToBottom && !findOpen ? (
          <ScrollToEndButton
            bottom={8}
            summary={scrollToEndSummary}
            onScrollToEnd={() => scrollToEnd(true)}
          />
        ) : null}
      </div>
    </>
  );
}
