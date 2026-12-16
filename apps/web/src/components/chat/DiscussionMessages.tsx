import {
  type DiscussionInput,
  type DiscussionMessage,
  discussionMessageStep,
  type EnvironmentId,
  type ProviderInstanceId,
  type WorkflowStep,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  Columns2Icon,
  ListIcon,
  LockKeyholeIcon,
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
import { useLayoutEffect, useRef, useImperativeHandle, useState, type RefObject } from "react";
import { observeResize } from "../../lib/observeResize";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  discussionBranchSummaries,
  discussionPlainSummary,
  discussionPublicBackground,
  discussionReplyTo,
  discussionRunningScopes,
  discussionStepEnvironmentId,
  independentTurnState,
  type discussionTimeline,
  type DiscussionSource,
} from "./discussion.logic";
import type { Audience } from "./DiscussionShare";
import { SourcePreview } from "./DiscussionShare";
import { DiscussionTurn } from "./DiscussionTurn";

export const discussionIcons = {
  single: LockKeyholeIcon,
  independent: Columns2Icon,
  public: MessagesSquareIcon,
  group: UsersIcon,
};

function DiscussionUserBubble({
  message,
  text,
  byId,
  quotes,
  members,
}: {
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
      className="rounded-2xl bg-message px-4 py-2.5 text-sm leading-relaxed wrap-anywhere text-message-foreground"
      dir="auto"
    >
      {message.shares?.map((id) => {
        const source = byId.get(id);
        return source ? (
          <details key={id} className="mb-2 border-l-2 pl-2">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              {source.author ?? gt`You`} · {source.text.slice(0, 60)}
            </summary>
            <SourcePreview source={source} />
          </details>
        ) : null;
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
        return reply && typeof reply.step?.result === "string" ? (
          <details key={id} className="mb-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {members[reply.member]?.name} · {reply.step.result.slice(0, 60)}
              {reply.step.result.length > 60 ? "…" : null}
            </summary>
            <div className="mt-1 whitespace-pre-wrap">{reply.step.result}</div>
          </details>
        ) : null;
      })}
      <div dir="auto" className="whitespace-pre-wrap">
        {text}
      </div>
    </div>
  );
}

export function DiscussionMessages({
  environmentId,
  data,
  jumpToEnd,
  timeline,
  viewTimeline,
  allTimeline,
  audience,
  onViewAudience,
  onMemberModel,
  sources,
  onShare,
  selectedQuotes,
  labels,
  providers,
  options,
  onQuote,
  onReply,
  disabled,
}: {
  environmentId: EnvironmentId;
  data: WorkflowRunDetail;
  jumpToEnd: RefObject<(() => void) | null>;
  timeline: ReturnType<typeof discussionTimeline>;
  viewTimeline: ReturnType<typeof discussionTimeline>;
  allTimeline: ReturnType<typeof discussionTimeline>;
  audience: Audience;
  onViewAudience: (audience: Audience) => void;
  onMemberModel: (index: number) => void;
  sources: readonly DiscussionSource[];
  onShare: (source: DiscussionSource) => void;
  selectedQuotes: ReadonlyArray<string>;
  labels: Record<keyof typeof discussionIcons, string>;
  providers: ReadonlyArray<ProviderInstanceEntry>;
  options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  onQuote: (ids: string[]) => void;
  onReply: (index: number) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const view = useRef<HTMLDivElement>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const [expandedReplies, setExpandedReplies] = useState<ReadonlySet<string>>(() => new Set());
  const [compareTurns, setCompareTurns] = useState<ReadonlySet<number>>(() => new Set());
  const follow = useRef(true);
  const lastTop = useRef(0);
  useImperativeHandle(
    jumpToEnd,
    () => () => {
      follow.current = true;
      if (view.current) view.current.scrollTop = view.current.scrollHeight;
    },
    [],
  );
  const members = data.discussion!.participants;
  const canReply = data.run.endedAt === null && !disabled;
  const background = discussionPublicBackground(allTimeline);
  const branches = discussionBranchSummaries(allTimeline, members.length);
  const runningScopes = discussionRunningScopes(
    allTimeline,
    members.length,
    data.run.endedAt === null,
  );
  const activeScope = audience === null ? "public" : audience.join(",");
  const otherScopeRunning = [...runningScopes].some((scope) => scope !== activeScope);
  const byId = new Map(sources.map((source) => [source.id, source]));
  const quotes = new Map(
    allTimeline.flatMap(({ replies }) => replies.map((reply) => [reply.name, reply] as const)),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the scroll port at the newest reply unless the reader scrolled up
  useLayoutEffect(() => {
    const element = view.current;
    if (!element?.firstElementChild) return;
    return observeResize([element, element.firstElementChild], () => {
      if (follow.current) element.scrollTop = element.scrollHeight;
    });
  }, []);
  return (
    <>
      <div className="@container/discussion-bar shrink-0 border-b border-border/60">
        <div className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto px-3 py-1.5 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {audience === null ? (
            <div className="flex w-max min-w-full shrink-0 items-center gap-1.5">
              <span className="shrink-0 text-xs text-muted-foreground">
                <T>Meeting</T>
              </span>
              {members.map((member, index) => {
                const provider = providers.find((item) => item.instanceId === member.instanceId);
                const model = allTimeline.at(-1)?.message.models[index]?.model ?? member.model;
                const label =
                  options.get(member.instanceId)?.find((item) => item.slug === model)?.name ??
                  model;
                return (
                  <div
                    key={member.name}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border/60 bg-muted/25 pl-1.5 pr-1 text-xs transition-colors hover:bg-muted/50"
                  >
                    {provider ? (
                      <ProviderInstanceIcon
                        {...provider}
                        className="size-3.5"
                        iconClassName="size-3.5"
                      />
                    ) : null}
                    <button
                      type="button"
                      className="shrink-0 font-medium hover:underline"
                      onClick={() => onViewAudience([index])}
                    >
                      {member.name}
                    </button>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={!canReply}
                      onClick={() => onMemberModel(index)}
                      title={label}
                      aria-label={gt`Change model for ${{ name: member.name }}`}
                    >
                      <span className="hidden max-w-24 truncate @3xl:inline">{label}</span>
                      <ChevronDownIcon className="size-3 shrink-0" />
                    </Button>
                  </div>
                );
              })}
              {branches.map(({ audience: branch, count }) => (
                <Button
                  key={branch.join(",")}
                  size="xs"
                  variant="ghost-muted"
                  className="shrink-0"
                  onClick={() => onViewAudience(branch)}
                >
                  <LockKeyholeIcon /> {branch.map((i) => members[i]?.name).join(", ")} ({count})
                  {runningScopes.has(branch.join(",")) ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Replying</T>
                    </span>
                  ) : null}
                </Button>
              ))}
            </div>
          ) : (
            <div className="flex w-max min-w-full shrink-0 items-center gap-1.5 text-sm">
              <Button
                className="shrink-0"
                size="xs"
                variant="ghost-muted"
                onClick={() => onViewAudience(null)}
              >
                ← {gt`Back to discussion`}
                {otherScopeRunning ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Replying</T>
                  </span>
                ) : null}
              </Button>
              <LockKeyholeIcon className="size-4" />
              <span className="max-w-56 shrink truncate">
                {audience.length === 1
                  ? gt`Private chat with ${{ name: members[audience[0]!]?.name }}`
                  : gt`Group · ${{ names: audience.map((i) => members[i]?.name).join(", ") }}`}
              </span>
              {audience.map((index) => {
                const member = members[index]!;
                const provider = providers.find((item) => item.instanceId === member.instanceId);
                const model = allTimeline.at(-1)?.message.models[index]?.model ?? member.model;
                const label =
                  options.get(member.instanceId)?.find((item) => item.slug === model)?.name ??
                  model;
                return (
                  <span
                    key={member.name}
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                  >
                    {provider ? (
                      <ProviderInstanceIcon
                        {...provider}
                        className="size-3.5"
                        iconClassName="size-3.5"
                      />
                    ) : null}
                    {audience.length > 1 ? (
                      <button
                        type="button"
                        className="hover:underline"
                        onClick={() => onViewAudience([index])}
                      >
                        {member.name}
                      </button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={!canReply}
                      onClick={() => onMemberModel(index)}
                      title={label}
                      aria-label={gt`Change model for ${{ name: member.name }}`}
                    >
                      <span className="hidden max-w-28 truncate @xl:inline">{label}</span>
                      <ChevronDownIcon className="size-3 shrink-0" />
                    </Button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {/* oxlint-disable-next-line t3code/require-centered-scroll-gutter -- discussion scroll width follows the requested edge-aligned panel layout */}
      <div
        className="@container/discussion-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
        ref={view}
        onScroll={(event) => {
          const el = event.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) follow.current = true;
          else if (el.scrollTop < lastTop.current) follow.current = false;
          lastTop.current = el.scrollTop;
        }}
      >
        <div className="flex min-h-full w-full min-w-0 flex-col gap-6 px-3 py-4 sm:px-6">
          {audience !== null && background.length > 0 ? (
            <details className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-sm">
              <summary className="cursor-pointer text-xs text-muted-foreground">{gt`Public meeting context (${background.length} messages)`}</summary>
              <div className="mt-2 grid max-h-64 gap-3 overflow-y-auto border-l pl-3 text-xs text-muted-foreground">
                {background.map(({ turn, message, replies }) => (
                  <div key={turn} className="border-b pb-2 last:border-b-0 last:pb-0">
                    <div className="font-medium">{gt`You`}</div>
                    <div className="whitespace-pre-wrap">
                      {byId.get(discussionMessageStep(turn))?.text ?? message.question}
                    </div>
                    {replies.map(({ member, step, name }) =>
                      typeof step?.result === "string" && step.result.trim() ? (
                        <div key={name} className="mt-1">
                          <span className="font-medium">{members[member]?.name}</span>
                          <div className="whitespace-pre-wrap">{step.result}</div>
                        </div>
                      ) : null,
                    )}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
          {audience !== null && viewTimeline.length === 0 ? (
            <p className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
              <T>
                This view inherits the public meeting context. Messages here stay private unless you
                share them.
              </T>
            </p>
          ) : null}
          {timeline.map(({ turn, message, replies }) => {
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
            const question = byId.get(discussionMessageStep(turn));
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
            return (
              <div
                key={turn}
                className={
                  message.visibility === "independent"
                    ? "w-full min-w-0 space-y-4"
                    : "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) space-y-6"
                }
              >
                {message.visibility === "independent" ? (
                  <div className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)">
                    <div className="ml-auto w-fit max-w-[85%] space-y-1.5">
                      <div className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
                        {canReply && question ? (
                          <Button size="xs" variant="ghost-muted" onClick={() => onShare(question)}>
                            <ShareIcon />
                            <T>Share</T>
                          </Button>
                        ) : null}
                      </div>
                      <DiscussionUserBubble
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
                        ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) @3xl/discussion-scroll:max-w-6xl rounded-xl border border-border/70 bg-card/70 p-3.5"
                        : "mx-auto w-full min-w-0 max-w-(--chat-content-max-width) rounded-xl border border-border/70 bg-card/70 p-3.5"
                      : "contents"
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
                          <ChevronDownIcon className={isOpen ? "size-4 rotate-180" : "size-4"} />
                        </span>
                      </button>
                      {isOpen && replies.length >= 2 ? (
                        <Button
                          size="xs"
                          variant={isCompare ? "secondary" : "ghost-muted"}
                          className="hidden shrink-0 @3xl/discussion-scroll:inline-flex"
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
                    <div className={message.visibility === "independent" ? "mt-2.5" : "contents"}>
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
                              ? " · " + (message.followUps ? gt`Open floor` : gt`Auto follow-up`)
                              : null}
                          </div>
                          <DiscussionUserBubble
                            message={message}
                            text={question?.text ?? message.question}
                            byId={byId}
                            quotes={quotes}
                            members={members}
                          />
                        </div>
                      ) : null}
                      <div
                        className={
                          isCompare
                            ? replies.length === 2
                              ? "grid grid-cols-1 gap-3 @3xl/discussion-scroll:grid-cols-2"
                              : "grid grid-cols-1 gap-3 @3xl/discussion-scroll:grid-cols-2 @5xl/discussion-scroll:grid-cols-3"
                            : message.visibility === "independent"
                              ? "divide-y divide-border/60"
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
                          const showActions =
                            message.visibility !== "independent" ||
                            isCompare ||
                            expandedReplies.has(name);
                          const iconButton = provider ? (
                            <button
                              type="button"
                              className="shrink-0"
                              disabled={!canReply}
                              aria-label={gt`Private chat with ${{ name: author.name }}`}
                              onClick={() => onReply(member)}
                            >
                              <ProviderInstanceIcon
                                {...provider}
                                className={isCompare ? "size-4" : "mt-1 size-4"}
                                iconClassName="size-4"
                              />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="shrink-0"
                              disabled={!canReply}
                              aria-label={gt`Private chat with ${{ name: author.name }}`}
                              onClick={() => onReply(member)}
                            >
                              <MessagesSquareIcon
                                className={isCompare ? "size-4" : "mt-1 size-4"}
                              />
                            </button>
                          );
                          const headerContent = (
                            <>
                              <button
                                type="button"
                                className="font-medium hover:underline"
                                disabled={!canReply}
                                onClick={() => onReply(member)}
                              >
                                {author.name}
                              </button>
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
                                  <Button
                                    size="xs"
                                    variant="ghost-muted"
                                    onClick={() => onReply(member)}
                                  >
                                    <ReplyIcon />
                                    {labels.single}
                                  </Button>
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
                              className="group/reply flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-background/80 p-3"
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                                {iconButton}
                                {headerContent}
                              </div>
                              <div className="min-w-0 flex-1 max-h-[26rem] overflow-y-auto space-y-2">
                                {turnView}
                                {typeof step?.result === "string" && hasReply ? (
                                  <ChatMarkdown
                                    text={step.result}
                                    cwd={undefined}
                                    className="text-sm leading-relaxed"
                                  />
                                ) : live ? null : (
                                  statusFallback
                                )}
                              </div>
                            </article>
                          ) : (
                            <article
                              key={name}
                              className={
                                message.visibility === "independent"
                                  ? "group/reply grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-1 py-2.5 first:pt-1 last:pb-1"
                                  : "group/reply grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-1"
                              }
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
                                        <span className="min-w-0 flex-1 truncate">
                                          {discussionPlainSummary(step.result)}
                                        </span>
                                        <ChevronRightIcon className="size-4 shrink-0" />
                                      </button>
                                    ) : null}
                                    {expandedReplies.has(name) ? (
                                      <ChatMarkdown
                                        text={step.result}
                                        cwd={undefined}
                                        className="pt-1 text-sm leading-relaxed"
                                      />
                                    ) : null}
                                  </>
                                ) : typeof step?.result === "string" && hasReply ? (
                                  <ChatMarkdown
                                    text={step.result}
                                    cwd={undefined}
                                    className="text-sm leading-relaxed"
                                  />
                                ) : live ? null : (
                                  statusFallback
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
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
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
