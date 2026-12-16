import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { derivePendingApprovals, derivePendingUserInputs } from "../../session-logic";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";
import { useClientSettings } from "../../hooks/useSettings";
import { deriveTimelineEntriesFromVisibleTurnItems, type WorkLogEntry } from "../../session-logic";
import {
  useAssistantMessageText,
  useQuietThreadProjection,
  useQuietThreadVisibleTurnItems,
  useThreadError,
} from "../../state/entities";
import ChatMarkdown from "../ChatMarkdown";
import { discussionStreamText, discussionTurnItems, discussionWorkLabel } from "./discussion.logic";
import { liveWorkEntryLabel, workEntryDisplayLabel } from "./MessagesTimeline.logic";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { workEntryIconName } from "./TimelineWorkEntryRow.logic";
import { WorkLogBlock, WorkLogButton, WorkLogList, WorkLogRow } from "./WorkLog";

function MemberText({
  threadRef,
  itemId,
  streaming,
  cwd,
}: {
  threadRef: ScopedThreadRef;
  itemId: string;
  streaming: boolean;
  cwd: string | undefined;
}) {
  const text = discussionStreamText(useAssistantMessageText(threadRef, itemId) ?? "");
  return text ? (
    <ChatMarkdown
      text={text}
      cwd={cwd}
      threadRef={threadRef}
      isStreaming={streaming}
      streamingId={itemId}
      className="text-sm leading-relaxed"
    />
  ) : null;
}

function MemberActivity({
  entries,
  running,
  cwd,
}: {
  entries: readonly WorkLogEntry[];
  running: boolean;
  cwd: string | undefined;
}) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const last =
    entries.findLast((entry) => entry.toolLifecycleStatus === "inProgress") ?? entries.at(-1);
  if (!last)
    return running ? null : (
      <p className="text-xs text-muted-foreground">
        <T>No activity yet.</T>
      </p>
    );
  const icon = (entry: WorkLogEntry) => (
    <ToolActivityIconView
      icon={undefined}
      muted
      className="size-4"
      fallbackName={workEntryIconName(entry, m)}
    />
  );
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <WorkLogBlock>
      {running ? (
        <WorkLogButton
          icon={icon(last)}
          label={discussionWorkLabel(
            liveWorkEntryLabel(last, cwd, last.toolLifecycleStatus === "inProgress", m),
            cwd,
          )}
          trailing={<Chevron className="size-3.5 text-muted-foreground" />}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        />
      ) : null}
      {!running || expanded ? (
        <div className="max-h-40 overflow-y-auto">
          <WorkLogList>
            {entries.map((entry) => (
              <WorkLogRow
                key={entry.id}
                icon={icon(entry)}
                label={discussionWorkLabel(workEntryDisplayLabel(entry, cwd, m), cwd)}
                wrapLabel
              />
            ))}
          </WorkLogList>
        </div>
      ) : null}
    </WorkLogBlock>
  );
}

export function DiscussionTurn({
  environmentId,
  runId,
  threadId,
  turnId,
  running,
  memberName,
}: {
  environmentId: EnvironmentId;
  runId: string;
  threadId: string;
  turnId: string;
  running: boolean;
  memberName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const projection = useQuietThreadProjection(ref)?.projection;
  const rows = useQuietThreadVisibleTurnItems(ref);
  const error = useThreadError(ref);
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  if (
    !projection ||
    projection.thread.id !== threadId ||
    !projection.thread.workflowRun?.discussion ||
    projection.thread.workflowRun.runId !== runId
  ) {
    return (
      <p className="text-sm text-muted-foreground">
        {running ? gt`Waiting for reply…` : gt`Loading…`}
      </p>
    );
  }
  const cwd = projection.thread.worktreePath ?? undefined;
  const pending = derivePendingThreadRequests(projection);
  const pendingApprovals = derivePendingApprovals(pending.approvals);
  const pendingUserInputs = derivePendingUserInputs(pending.userInputs);
  const requests =
    running || pendingApprovals.length > 0 || pendingUserInputs.length > 0 ? (
      <DiscussionMemberRequests
        environmentId={environmentId}
        threadId={threadId}
        memberName={memberName}
        worktreePath={projection.thread.worktreePath}
        projection={projection}
      />
    ) : null;
  const items = discussionTurnItems(rows, threadId, turnId);
  const messages = items.flatMap(({ item }) => (item.type === "assistant_message" ? [item] : []));
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: items.filter(isCompleteTurnItemRow),
    optimisticMessages: [],
    resolve: m,
  }).flatMap((entry) =>
    entry.kind === "work" &&
    (entry.entry.tone === "tool" || entry.entry.itemType === "error") &&
    (!running ||
      visibility === "showAll" ||
      (visibility === "hideSuccessful" && entry.entry.toolLifecycleStatus !== "completed"))
      ? [entry.entry]
      : [],
  );
  return (
    <div className="min-w-0 space-y-1">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {requests}
      <MemberActivity entries={entries} running={running} cwd={cwd} />
      {running && messages.length === 0 && entries.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {items.some(({ item }) => item.type === "reasoning") ? gt`Thinking` : gt`Working`}
        </p>
      ) : null}
      {running
        ? messages.map((item) => (
            <MemberText
              key={item.id}
              threadRef={ref}
              itemId={item.id}
              streaming={item.streaming}
              cwd={cwd}
            />
          ))
        : null}
    </div>
  );
}
