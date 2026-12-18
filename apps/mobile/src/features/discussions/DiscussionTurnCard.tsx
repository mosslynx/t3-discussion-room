import { useAtomValue } from "@effect/atom-react";
import {
  discussionPlainSummary,
  discussionReplyTo,
  discussionStepEnvironmentId,
  discussionStreamText,
  discussionTurnSummary,
  isDiscussionTurnRunning,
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
import type { MenuAction } from "@react-native-menu/menu";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { environmentThreadDetails } from "../../state/threads";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  buildRoundMemberJumpItems,
  discussionContinuationTurnItems,
  discussionReplyRowKey,
  discussionSummaryCandidateMembers,
  discussionSummaryRowKey,
  expandRestartContinuationRunIds,
  extractMemberWorkLogEntries,
  isVisibleDiscussionReply,
  modelDisplayLabel,
  providerForInstance,
  resolveTurnSummaryTarget,
  type DiscussionIndependentTabSelection,
  type DiscussionMemberReply,
  type DiscussionRoundMemberStatus,
  type DiscussionTurn,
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

function RoundMemberStatusGlyph(props: {
  readonly status: DiscussionRoundMemberStatus;
  readonly selected?: boolean;
}) {
  if (props.status === "pending-approval") {
    return (
      <SymbolView
        name="exclamationmark.triangle"
        size={11}
        tintColorClassName={
          props.selected ? "accent-primary-foreground" : "accent-warning-foreground"
        }
      />
    );
  }
  if (props.status === "running") {
    return (
      <View
        className={cn(
          "size-1.5 rounded-full",
          props.selected ? "bg-primary-foreground" : "bg-primary",
        )}
      />
    );
  }
  if (props.status === "failed") {
    return (
      <SymbolView
        name="exclamationmark.circle"
        size={11}
        tintColorClassName={
          props.selected ? "accent-primary-foreground" : "accent-danger-foreground"
        }
      />
    );
  }
  if (props.status === "completed") {
    return (
      <SymbolView
        name="checkmark"
        size={11}
        tintColorClassName={props.selected ? "accent-primary-foreground" : "accent-icon-muted"}
      />
    );
  }
  return (
    <SymbolView
      name="clock"
      size={11}
      tintColorClassName={props.selected ? "accent-primary-foreground" : "accent-icon-subtle"}
    />
  );
}

export interface DiscussionTurnPromptRowProps {
  readonly turnItem: DiscussionTurn;
  readonly activeIndependentMember: DiscussionIndependentTabSelection;
  readonly members: DiscussionInput["participants"];
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly pendingMemberIndices?: ReadonlySet<number>;
  readonly pendingReplyNames?: ReadonlySet<string>;
  readonly onSelectIndependentTab: (
    turn: number,
    selection: DiscussionIndependentTabSelection,
  ) => void;
  readonly onJumpToRow: (rowKey: string) => void;
}

export function DiscussionTurnPromptRow(props: DiscussionTurnPromptRowProps) {
  const gt = useGT();
  const markdownStyles = useMarkdownPreviewStyles();
  const { turnItem } = props;
  const { turn, message, replies } = turnItem;
  const visibleReplies = replies.filter(isVisibleDiscussionReply);
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
  const summaryState = discussionTurnSummary(props.steps, turn, stepByName);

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

  const isIndependentComparison =
    message.visibility === "independent" && visibleReplies.length >= 2;
  const jumpItems =
    visibleReplies.length >= 2
      ? buildRoundMemberJumpItems(turnItem, props.pendingMemberIndices, props.pendingReplyNames)
      : [];
  const showStrip =
    visibleReplies.length >= 2 && (jumpItems.length >= 2 || summaryState.status !== null);

  return (
    <View className="border-b border-border-subtle pb-2.5 pt-3.5">
      {/* User prompt stays a right-aligned bubble */}
      <View className="mx-3 max-w-[90%] self-end gap-1.5 rounded-2xl bg-user-bubble px-3.5 py-2.5">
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

      {/* Unified single strip below user prompt: Independent tabs OR Group/Normal jump strip */}
      {showStrip && jumpItems.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="flex-row items-center gap-1.5 px-3.5 pt-2.5"
        >
          {isIndependentComparison ? (
            <>
              {jumpItems.map((item) => {
                const memberName =
                  props.members[item.member]?.name ?? gt`Member ${{ index: item.member + 1 }}`;
                const selected = props.activeIndependentMember === item.member;
                const pendingAlert = item.hasPendingApproval && !selected;
                return (
                  <Pressable
                    key={`ind-tab:${turn}:${item.member}`}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    accessibilityLabel={memberName}
                    hitSlop={4}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectIndependentTab(turn, item.member);
                    }}
                    className={cn(
                      "flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-75",
                      selected
                        ? "border-primary bg-primary"
                        : pendingAlert
                          ? "border-warning-border bg-warning"
                          : "border-border-subtle bg-grouped-card",
                    )}
                  >
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "font-t3-medium text-xs",
                        selected
                          ? "text-primary-foreground"
                          : pendingAlert
                            ? "text-warning-foreground"
                            : "text-foreground-secondary",
                      )}
                    >
                      {memberName}
                    </Text>
                    <RoundMemberStatusGlyph status={item.status} selected={selected} />
                  </Pressable>
                );
              })}

              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: props.activeIndependentMember === "all" }}
                accessibilityLabel={gt`Show all independent answers`}
                hitSlop={4}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onSelectIndependentTab(turn, "all");
                }}
                className={cn(
                  "flex-row items-center rounded-full border px-2.5 py-1 active:opacity-75",
                  props.activeIndependentMember === "all"
                    ? "border-primary bg-primary"
                    : "border-border-subtle bg-grouped-card",
                )}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    props.activeIndependentMember === "all"
                      ? "text-primary-foreground"
                      : "text-foreground-secondary",
                  )}
                >
                  {gt({ context: "tab showing all independent answers" })`All`}
                </Text>
              </Pressable>
            </>
          ) : (
            jumpItems.map((item) => {
              const memberName =
                props.members[item.member]?.name ?? gt`Member ${{ index: item.member + 1 }}`;
              const pendingAlert = item.hasPendingApproval;
              return (
                <Pressable
                  key={`jump:${turn}:${item.member}`}
                  accessibilityRole="button"
                  accessibilityLabel={gt`Jump to ${{ name: memberName }}`}
                  hitSlop={4}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onJumpToRow(item.rowKey);
                  }}
                  className={cn(
                    "flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-75",
                    pendingAlert
                      ? "border-warning-border bg-warning"
                      : "border-border-subtle bg-grouped-card",
                  )}
                >
                  <RoundMemberStatusGlyph status={item.status} />
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "font-t3-medium text-xs",
                      pendingAlert ? "text-warning-foreground" : "text-foreground-secondary",
                    )}
                  >
                    {memberName}
                  </Text>
                </Pressable>
              );
            })
          )}

          {summaryState.status !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Jump to round summary`}
              hitSlop={4}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onJumpToRow(discussionSummaryRowKey(turn));
              }}
              className="flex-row items-center gap-1 rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1 active:opacity-75"
            >
              <SymbolView name="doc.text" size={11} tintColorClassName="accent-primary" />
              <Text className="font-t3-medium text-xs text-foreground-secondary">
                {gt({ context: "jump chip to round summary" })`Summary`}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  );
}

export interface DiscussionReplyRowProps {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly runEnded: boolean;
  readonly turnItem: DiscussionTurn;
  readonly reply: DiscussionMemberReply;
  readonly latestReplyKeyByThreadMap: ReadonlyMap<string, string>;
  readonly members: DiscussionInput["participants"];
  readonly serverConfig: ServerConfig | null;
  readonly collapsed: boolean;
  readonly hasPendingApproval?: boolean;
  readonly canEditModels: boolean;
  readonly canPrivateChat: boolean;
  readonly onToggleCollapse: (rowKey: string) => void;
  readonly onMentionMember: (memberName: string) => void;
  readonly onPrivateChatMember: (memberIndex: number) => void;
  readonly onEditMemberModel: (memberIndex: number) => void;
  readonly onCopiedReply?: () => void;
}

export function DiscussionReplyRow(props: DiscussionReplyRowProps) {
  const gt = useGT();
  const markdownStyles = useMarkdownPreviewStyles();
  const { turnItem, reply } = props;
  const { turn, message, replies } = turnItem;
  const { name, member, step } = reply;
  const rowKey = discussionReplyRowKey(turn, name);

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
    step?.status === "completed" && typeof step.result === "string" ? step.result.trim() : null;
  if (completedText === DISCUSSION_PASS) return null;

  const isRunning = step?.status === "running";
  const isFailed = step?.status === "failed";
  const isPending = step === undefined && !props.runEnded;
  const canCollapse = completedText !== null && completedText.length > 0;

  const headerMenuActions: MenuAction[] = [
    {
      id: "mention",
      title: gt`Mention @${{ name: memberName }}`,
      image: "bubble.left",
    },
    ...(props.canPrivateChat
      ? [
          {
            id: "private-chat",
            title: gt`Private chat with ${{ name: memberName }}`,
            image: "person.fill",
          },
        ]
      : []),
    ...(canCollapse
      ? [
          {
            id: "copy-reply",
            title: gt`Copy reply`,
            image: "doc.on.doc",
          },
        ]
      : []),
    ...(props.canEditModels
      ? [
          {
            id: "switch-model",
            title: gt`Switch model…`,
            image: "slider.horizontal.3",
          },
        ]
      : []),
  ];

  const handleHeaderMenuAction = (actionId: string) => {
    switch (actionId) {
      case "mention":
        props.onMentionMember(memberName);
        break;
      case "private-chat":
        props.onPrivateChatMember(member);
        break;
      case "copy-reply":
        if (completedText) {
          copyTextWithHaptic(completedText, { target: "discussion-reply" });
          props.onCopiedReply?.();
        }
        break;
      case "switch-model":
        props.onEditMemberModel(member);
        break;
      default:
        break;
    }
  };

  const collapsedSnippet =
    canCollapse && props.collapsed ? discussionPlainSummary(completedText) || completedText : null;

  return (
    <View className="gap-2 border-b border-border-subtle bg-screen px-3.5 py-3">
      {/* Fat-thumb safe header: left cluster opens native Menu, right edge has separate collapse button */}
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1">
          <Menu
            title={memberName}
            actions={headerMenuActions}
            accessibilityLabel={gt`Actions for ${{ name: memberName }}`}
            onPressAction={({ nativeEvent }) => handleHeaderMenuAction(nativeEvent.event)}
          >
            <View className="flex-row items-center gap-2 py-0.5">
              {provider ? (
                <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={16} />
              ) : (
                <SymbolView name="robot" size={16} tintColorClassName="accent-icon-muted" />
              )}
              <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                <Text numberOfLines={1} className="shrink font-t3-semibold text-sm text-foreground">
                  {memberName}
                </Text>
                {modelLabel ? (
                  <Text numberOfLines={1} className="min-w-0 shrink text-2xs text-foreground-muted">
                    {`· ${modelLabel}`}
                  </Text>
                ) : null}
                {replyTo ? (
                  <Text numberOfLines={1} className="shrink text-2xs text-foreground-tertiary">
                    {gt`to @${{ name: replyTo }}`}
                  </Text>
                ) : null}
              </View>
              {props.hasPendingApproval ? (
                <SymbolView
                  name="exclamationmark.triangle"
                  size={14}
                  tintColorClassName="accent-warning-foreground"
                />
              ) : isRunning ? (
                <AppActivityIndicator colorClassName="accent-primary" />
              ) : isFailed ? (
                <SymbolView
                  name="exclamationmark.circle"
                  size={15}
                  tintColorClassName="accent-danger-foreground"
                />
              ) : null}
            </View>
          </Menu>
        </View>

        {canCollapse ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.collapsed ? gt`Expand reply` : gt`Collapse reply`}
            accessibilityState={{ expanded: !props.collapsed }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => {
              void Haptics.selectionAsync();
              props.onToggleCollapse(rowKey);
            }}
            className="size-8 shrink-0 items-center justify-center rounded-full active:opacity-60"
          >
            <SymbolView
              name={props.collapsed ? "chevron.right" : "chevron.down"}
              size={14}
              tintColorClassName="accent-icon-muted"
            />
          </Pressable>
        ) : null}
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
          {props.collapsed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Expand reply`}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onToggleCollapse(rowKey);
              }}
              className="active:opacity-70"
            >
              <Text numberOfLines={1} className="text-sm text-foreground-muted">
                {collapsedSnippet}
              </Text>
            </Pressable>
          ) : (
            <SelectableMarkdownText
              markdown={completedText}
              textStyle={markdownStyles.nativeTextStyle}
              onLinkPress={(href) => void tryOpenWebLink(href)}
            />
          )}
        </>
      ) : null}
    </View>
  );
}

export interface DiscussionTurnSummaryRowProps {
  readonly environmentId: EnvironmentId;
  readonly runStatus: WorkflowRun["status"];
  readonly runEnded: boolean;
  readonly latestAllTurn: number;
  readonly turnItem: DiscussionTurn;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly members: DiscussionInput["participants"];
  readonly removedMembers: ReadonlySet<number>;
  readonly serverConfig: ServerConfig | null;
  readonly summaryModel: ModelSelection | null;
  readonly canSummarize: boolean;
  readonly summarizing: boolean;
  readonly onSummarize: (turn: number, memberIndex?: number) => void;
}

export function DiscussionTurnSummaryRow(props: DiscussionTurnSummaryRowProps) {
  const gt = useGT();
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

  if (summaryState.status !== null) {
    return (
      <DiscussionSummaryCard
        flush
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
    );
  }

  if (!showManualSummarize) return null;

  return (
    <View className="border-b border-border-subtle px-3.5 py-2">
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
    </View>
  );
}
