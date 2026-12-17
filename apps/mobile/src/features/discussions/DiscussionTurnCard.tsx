import { useAtomValue } from "@effect/atom-react";
import {
  discussionReplyTo,
  discussionStepEnvironmentId,
  discussionStreamText,
  discussionTurnSummary,
  isDiscussionTurnRunning,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DISCUSSION_PASS,
  ThreadId,
  type DiscussionInput,
  type EnvironmentId,
  type ModelSelection,
  type ServerConfig,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { environmentThreadDetails } from "../../state/threads";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  discussionContinuationTurnItems,
  discussionSummaryCandidateMembers,
  expandRestartContinuationRunIds,
  extractMemberWorkLogEntries,
  modelDisplayLabel,
  providerForInstance,
  resolveTurnSummaryTarget,
} from "./discussionHelpers";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";
import { DiscussionSummaryCard } from "./DiscussionSummaryCard";

function StreamingAssistantText(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly itemId: string;
}) {
  const markdownStyles = useMarkdownPreviewStyles();
  const ref = scopeThreadRef(props.environmentId, ThreadId.make(props.threadId));
  const rawText = useAtomValue(
    environmentThreadDetails.assistantMessageTextAtom(ref, props.itemId),
  );
  const text = discussionStreamText(rawText ?? "");
  if (!text) return null;
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={markdownStyles.nativeTextStyle}
      onLinkPress={(href) => void tryOpenWebLink(href)}
    />
  );
}

function LiveMemberTurnBody(props: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly isLatestTurnForThread: boolean;
  readonly memberName: string;
  readonly running: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [activityExpanded, setActivityExpanded] = useState(false);
  const ref = scopeThreadRef(props.environmentId, ThreadId.make(props.threadId));
  const quietThread = useAtomValue(environmentThreadDetails.quietThreadAtom(ref));
  const rows = useAtomValue(environmentThreadDetails.quietVisibleTurnItemsAtom(ref));
  const error = useAtomValue(environmentThreadDetails.errorAtom(ref));

  const projection = quietThread?.projection;
  const cwd = projection?.thread.worktreePath ?? undefined;

  if (
    !projection ||
    projection.thread.id !== props.threadId ||
    !projection.thread.workflowRun?.discussion ||
    projection.thread.workflowRun.runId !== props.runId
  ) {
    return (
      <View className="gap-1.5 py-1">
        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {error}
          </Text>
        ) : (
          <View className="flex-row items-center gap-2">
            <AppActivityIndicator colorClassName="accent-foreground-muted" />
            <Text className="text-sm text-foreground-muted">
              {props.running ? gt`Waiting for reply…` : gt`Loading…`}
            </Text>
          </View>
        )}
      </View>
    );
  }

  const matchedTurnIds = expandRestartContinuationRunIds(props.turnId, projection.runs);
  const scopedItems = discussionContinuationTurnItems(rows, props.threadId, matchedTurnIds);
  const assistantMessages = scopedItems.flatMap(({ item }) =>
    item.type === "assistant_message" ? [item] : [],
  );
  const workEntries = extractMemberWorkLogEntries({
    rows,
    threadId: props.threadId,
    turnId: props.turnId,
    turnIds: matchedTurnIds,
    cwd,
    resolve: m,
  });
  const latestWork =
    workEntries.findLast((entry) => entry.inProgress) ?? workEntries.at(-1) ?? null;

  return (
    <View className="gap-2">
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}

      <DiscussionMemberRequests
        environmentId={props.environmentId}
        threadId={props.threadId}
        turnId={props.turnId}
        isLatestTurnForThread={props.isLatestTurnForThread}
        memberName={props.memberName}
      />

      {latestWork ? (
        <View className="gap-1 rounded-xl bg-subtle px-3 py-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: activityExpanded }}
            onPress={() => setActivityExpanded((open) => !open)}
            className="flex-row items-center gap-2 active:opacity-70"
          >
            {latestWork.inProgress ? (
              <AppActivityIndicator colorClassName="accent-primary" />
            ) : (
              <SymbolView
                name={latestWork.failed ? "exclamationmark.circle" : "wrench.and.screwdriver"}
                size={13}
                tintColorClassName={
                  latestWork.failed ? "accent-danger-foreground" : "accent-icon-muted"
                }
              />
            )}
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-secondary">
              {latestWork.label}
            </Text>
            {workEntries.length > 1 ? (
              <SymbolView
                name={activityExpanded ? "chevron.down" : "chevron.right"}
                size={12}
                tintColorClassName="accent-icon-muted"
              />
            ) : null}
          </Pressable>
          {activityExpanded && workEntries.length > 1 ? (
            <View className="gap-1 border-t border-border-subtle pt-1.5">
              {workEntries.map((entry) => (
                <Text
                  key={entry.id}
                  numberOfLines={2}
                  className={cn(
                    "text-2xs",
                    entry.failed ? "text-danger-foreground" : "text-foreground-muted",
                  )}
                >
                  {entry.label}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {props.running && assistantMessages.length === 0 && workEntries.length === 0 ? (
        <View className="flex-row items-center gap-2 py-0.5">
          <AppActivityIndicator colorClassName="accent-foreground-muted" />
          <Text className="text-sm text-foreground-muted">
            {scopedItems.some(({ item }) => item.type === "reasoning")
              ? gt`Thinking…`
              : gt`Working…`}
          </Text>
        </View>
      ) : null}

      {props.running
        ? assistantMessages.map((item) => (
            <StreamingAssistantText
              key={item.id}
              environmentId={props.environmentId}
              threadId={props.threadId}
              itemId={item.id}
            />
          ))
        : null}
    </View>
  );
}

export interface DiscussionTurnCardProps {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly runStatus: WorkflowRun["status"];
  readonly runEnded: boolean;
  readonly latestAllTurn: number;
  readonly latestReplyKeyByThreadMap: ReadonlyMap<string, string>;
  readonly turnItem: DiscussionTimeline[number];
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly members: DiscussionInput["participants"];
  readonly removedMembers: ReadonlySet<number>;
  readonly serverConfig: ServerConfig | null;
  readonly summaryModel: ModelSelection | null;
  readonly canSummarize: boolean;
  readonly summarizing: boolean;
  readonly onSummarize: (turn: number, memberIndex?: number) => void;
}

export function DiscussionTurnCard(props: DiscussionTurnCardProps) {
  const gt = useGT();
  const markdownStyles = useMarkdownPreviewStyles();
  const { turnItem } = props;
  const { turn, message, replies } = turnItem;
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
  const summaryState = discussionTurnSummary(props.steps, turn, stepByName);
  const turnRunning = isDiscussionTurnRunning({
    turn,
    message,
    replies,
    stepNames: stepByName,
    summaryStatus: summaryState.status,
    latestAllTurn: props.latestAllTurn,
    runEnded: props.runEnded,
    runStatus: props.runStatus,
  });

  const visibilityBadge =
    message.visibility === "independent"
      ? gt`Independent answers`
      : message.visibility === "single"
        ? gt`Private chat`
        : message.visibility === "group"
          ? gt`Group channel`
          : message.automatic
            ? gt`Open floor`
            : null;

  const audienceMembers = discussionSummaryCandidateMembers(
    message,
    props.members,
    props.removedMembers,
  );
  const summaryTarget = resolveTurnSummaryTarget({
    turnItem,
    members: props.members,
    removedMembers: props.removedMembers,
    summaryModel: props.summaryModel,
  });

  const validCompletedRepliesCount = replies.filter(
    ({ step }) =>
      step?.status === "completed" &&
      typeof step.result === "string" &&
      step.result.trim().length > 0 &&
      step.result.trim() !== DISCUSSION_PASS,
  ).length;
  const showManualSummarize =
    summaryState.status === null &&
    !turnRunning &&
    props.canSummarize &&
    validCompletedRepliesCount > 0 &&
    summaryTarget.canSummarize;

  return (
    <View className="gap-3 px-4 py-3">
      {/* User message */}
      <View className="self-end max-w-[92%] gap-1.5 rounded-2xl bg-user-bubble px-3.5 py-2.5">
        {visibilityBadge ? (
          <Text className="font-t3-semibold text-3xs uppercase tracking-wide text-user-bubble-foreground-muted">
            {visibilityBadge}
          </Text>
        ) : null}
        <SelectableMarkdownText
          markdown={message.question}
          userMessage
          textStyle={markdownStyles.nativeTextStyle}
          onLinkPress={(href) => void tryOpenWebLink(href)}
        />
      </View>

      {/* Member replies */}
      <View className="gap-2.5">
        {replies.map((reply) => {
          const { name, member, step } = reply;
          const participant = props.members[member];
          const memberName = participant?.name ?? gt`Member ${{ index: member + 1 }}`;
          const pass = Number(/^reply-\d+-(\d+)-/.exec(name)?.[1] ?? 0);
          const replyTo = discussionReplyTo(reply, pass, replies, props.members);
          const provider = participant
            ? providerForInstance(props.serverConfig, participant.instanceId)
            : undefined;
          const modelRow = message.models[member];
          const modelLabel =
            participant && modelRow
              ? modelDisplayLabel(props.serverConfig, {
                  instanceId: participant.instanceId,
                  model: modelRow.model,
                  options: modelRow.options,
                })
              : participant
                ? modelDisplayLabel(props.serverConfig, participant)
                : null;
          const stepEnvironmentId = step
            ? discussionStepEnvironmentId(step.environmentId, props.environmentId)
            : props.environmentId;
          const stepThreadKey = step?.threadId ? `${stepEnvironmentId}:${step.threadId}` : null;
          const isLatestTurnForThread =
            stepThreadKey !== null && props.latestReplyKeyByThreadMap.get(stepThreadKey) === name;

          const completedText =
            step?.status === "completed" && typeof step.result === "string"
              ? step.result.trim()
              : null;
          if (completedText === DISCUSSION_PASS) return null;

          const isRunning = step?.status === "running";
          const isFailed = step?.status === "failed";
          const isPending = step === undefined && !props.runEnded;

          return (
            <View
              key={name}
              className="gap-2 rounded-2xl border border-border-subtle bg-card px-3.5 py-3"
            >
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
                  {provider ? (
                    <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={16} />
                  ) : (
                    <SymbolView name="robot" size={16} tintColorClassName="accent-icon-muted" />
                  )}
                  <Text
                    numberOfLines={1}
                    className="shrink font-t3-semibold text-sm text-foreground"
                  >
                    {memberName}
                  </Text>
                  {replyTo ? (
                    <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                      {gt`to @${{ name: replyTo }}`}
                    </Text>
                  ) : null}
                </View>

                <View className="flex-row items-center gap-1.5">
                  {modelLabel ? (
                    <Text numberOfLines={1} className="max-w-36 text-3xs text-foreground-muted">
                      {modelLabel}
                    </Text>
                  ) : null}
                  {isRunning ? (
                    <AppActivityIndicator colorClassName="accent-primary" />
                  ) : isFailed ? (
                    <SymbolView
                      name="exclamationmark.circle"
                      size={15}
                      tintColorClassName="accent-danger-foreground"
                    />
                  ) : null}
                </View>
              </View>

              {isRunning && step.threadId && step.turnId ? (
                <LiveMemberTurnBody
                  environmentId={stepEnvironmentId}
                  runId={props.runId}
                  threadId={step.threadId}
                  turnId={step.turnId}
                  isLatestTurnForThread={isLatestTurnForThread}
                  memberName={memberName}
                  running
                />
              ) : isRunning ? (
                <View className="gap-1.5 py-0.5">
                  {step.threadId ? (
                    <DiscussionMemberRequests
                      environmentId={stepEnvironmentId}
                      threadId={step.threadId}
                      turnId={step.turnId}
                      isLatestTurnForThread={isLatestTurnForThread}
                      memberName={memberName}
                      showSubscriptionError
                    />
                  ) : null}
                  <View className="flex-row items-center gap-2">
                    <AppActivityIndicator colorClassName="accent-foreground-muted" />
                    <Text className="text-sm text-foreground-muted">
                      <T>Waiting for reply…</T>
                    </Text>
                  </View>
                </View>
              ) : isFailed ? (
                <Text className="text-sm text-danger-foreground">
                  {step.detail?.trim() || gt`This member failed to reply.`}
                </Text>
              ) : isPending ? (
                <Text className="text-sm text-foreground-muted">
                  <T>Queued to reply…</T>
                </Text>
              ) : completedText ? (
                <>
                  {step?.threadId ? (
                    <DiscussionMemberRequests
                      environmentId={stepEnvironmentId}
                      threadId={step.threadId}
                      turnId={step.turnId}
                      isLatestTurnForThread={isLatestTurnForThread}
                      memberName={memberName}
                    />
                  ) : null}
                  <SelectableMarkdownText
                    markdown={completedText}
                    textStyle={markdownStyles.nativeTextStyle}
                    onLinkPress={(href) => void tryOpenWebLink(href)}
                  />
                </>
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Round summary */}
      {summaryState.status !== null ? (
        <DiscussionSummaryCard
          environmentId={props.environmentId}
          summaryState={summaryState}
          members={props.members}
          audienceMembers={audienceMembers}
          defaultMemberIndex={summaryTarget.memberIndex ?? 0}
          providers={props.serverConfig?.providers ?? []}
          summaryModel={props.summaryModel}
          canSummarize={props.canSummarize && summaryTarget.canSummarize}
          busy={props.summarizing}
          onSummarize={(memberIndex) => {
            if (props.summaryModel === null && memberIndex === undefined) return;
            props.onSummarize(turn, memberIndex);
          }}
        />
      ) : showManualSummarize ? (
        <View className="self-start">
          <Chip
            size="small"
            icon="doc.text"
            label={props.summarizing ? gt`Summarizing…` : gt`Summarize round`}
            disabled={props.summarizing}
            onPress={() => {
              if (!summaryTarget.canSummarize) return;
              props.onSummarize(turn, summaryTarget.memberIndex);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
