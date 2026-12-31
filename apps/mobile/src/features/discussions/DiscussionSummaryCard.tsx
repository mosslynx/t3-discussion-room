import {
  annotateDiscussionMemberMentionsMarkdown,
  discussionPlainSummary,
  discussionStepEnvironmentId,
  discussionSummaryMarkdown,
  resolveDiscussionSummaryAttribution,
  type DiscussionTurnSummaryState,
} from "@t3tools/client-runtime/discussion";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { DiscussionInput } from "@t3tools/contracts/workflow";
import type { MenuAction } from "@react-native-menu/menu";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  createDiscussionMentionLinkCustomization,
  handleDiscussionMarkdownLinkPress,
} from "./discussionMemberColors";
import { useDiscussionMarkdownLinkOpener } from "./DiscussionMarkdownLinkContext";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";

export interface DiscussionSummaryCardProps {
  readonly environmentId: EnvironmentId;
  readonly summaryState: DiscussionTurnSummaryState;
  readonly members: DiscussionInput["participants"];
  readonly audienceMembers: ReadonlyArray<number>;
  readonly defaultMemberIndex: number;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly summaryModel: ModelSelection | null;
  readonly timestampLabel?: string | null;
  readonly canSummarize: boolean;
  readonly busy?: boolean;
  readonly flush?: boolean;
  readonly collapsed?: boolean;
  readonly onToggleCollapse?: () => void;
  readonly onSummarize: (memberIndex?: number) => void;
  readonly implementLabel?: string;
  readonly implementTone?: "primary" | "secondary";
  readonly onImplement?: () => void;
}

export function DiscussionSummaryCard(props: DiscussionSummaryCardProps) {
  const gt = useGT();
  const markdownStyles = useMarkdownPreviewStyles();
  const [copied, setCopied] = useState(false);
  const [localCollapsed, setLocalCollapsed] = useState(false);

  const { summaryState } = props;
  const summaryStep = summaryState.step;
  const summaryThreadId = summaryStep?.threadId ?? null;
  const summaryStepEnvId = summaryStep
    ? discussionStepEnvironmentId(summaryStep.environmentId, props.environmentId)
    : props.environmentId;
  const openMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: summaryStepEnvId,
    threadId: summaryThreadId,
  });
  if (summaryState.status === null) return null;

  if (summaryState.status === "running") {
    return (
      <View
        className={
          props.flush
            ? "gap-2.5 border-b border-border-subtle border-l-2 border-l-primary bg-card/60 px-3.5 py-3"
            : "gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5"
        }
      >
        <View className="flex-row items-center gap-3">
          <AppActivityIndicator colorClassName="accent-primary" />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-semibold text-sm text-foreground">
              <T>Summarizing this round…</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>Synthesizing conclusions and open points from the replies.</T>
            </Text>
          </View>
        </View>
        {summaryThreadId ? (
          <DiscussionMemberRequests
            environmentId={summaryStepEnvId}
            threadId={summaryThreadId}
            turnId={summaryStep?.turnId}
            isLatestTurnForThread
            memberName={gt`Round summary`}
            members={props.members}
            showSubscriptionError
          />
        ) : null}
      </View>
    );
  }

  if (summaryState.status === "failed" || summaryState.summary === null) {
    const detail = summaryState.step?.detail?.trim();
    const canRetry =
      props.canSummarize &&
      !props.busy &&
      (props.summaryModel !== null || props.audienceMembers.length > 0);
    return (
      <View
        className={
          props.flush
            ? "gap-2.5 border-b border-border-subtle border-l-2 border-l-danger-border bg-danger px-3.5 py-3"
            : "gap-2.5 rounded-2xl border border-danger-border bg-danger p-3.5"
        }
      >
        <View className="flex-row items-start gap-2.5">
          <SymbolView
            name="exclamationmark.circle"
            size={18}
            tintColorClassName="accent-danger-foreground"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-semibold text-sm text-danger-foreground">
              <T>Round summary failed</T>
            </Text>
            {detail ? (
              <Text numberOfLines={3} className="text-xs text-danger-foreground">
                {detail}
              </Text>
            ) : null}
            {props.timestampLabel ? (
              <Text className="text-3xs tabular-nums text-foreground-tertiary">
                {props.timestampLabel}
              </Text>
            ) : null}
          </View>
        </View>
        {canRetry ? (
          <Button
            tone="secondary"
            size="compact"
            icon="arrow.clockwise"
            label={gt`Retry summary`}
            onPress={() =>
              props.onSummarize(props.summaryModel ? undefined : props.defaultMemberIndex)
            }
          />
        ) : null}
      </View>
    );
  }

  const { summary } = summaryState;
  const attribution = resolveDiscussionSummaryAttribution(summary, props.members, props.providers);
  const markdown = discussionSummaryMarkdown(summary, {
    conclusions: gt`Key conclusions`,
    disagreements: gt`Open disagreements`,
    decisions: gt`Needs your decision`,
  });
  const mentionLinkCustomization = createDiscussionMentionLinkCustomization(props.members);
  const annotatedMarkdown = markdown
    ? annotateDiscussionMemberMentionsMarkdown(markdown, props.members)
    : "";

  const summaryMenuActions: MenuAction[] = [
    ...(props.summaryModel
      ? [
          {
            id: "default",
            title: gt`Default summary model`,
            image: "doc.text",
          },
        ]
      : []),
    ...props.audienceMembers.flatMap((memberIndex) => {
      const member = props.members[memberIndex];
      if (!member) return [];
      return [
        {
          id: `member:${memberIndex}`,
          title: member.name,
          image: "person.fill",
        },
      ];
    }),
  ];

  const isCollapsed = props.collapsed ?? localCollapsed;
  const collapsedSnippet =
    markdown && isCollapsed ? discussionPlainSummary(markdown) || markdown : null;

  const handleToggleCollapse = () => {
    void Haptics.selectionAsync();
    if (props.onToggleCollapse) {
      props.onToggleCollapse();
    } else {
      setLocalCollapsed((previous) => !previous);
    }
  };

  const handleCopy = () => {
    if (!markdown) return;
    copyTextWithHaptic(markdown, { target: "discussion-summary" });
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <View
      className={
        props.flush
          ? "gap-2.5 border-b border-border-subtle border-l-2 border-l-primary bg-card/60 px-3.5 py-3"
          : "gap-2.5 rounded-2xl border border-border bg-card-alt p-3.5"
      }
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView name="doc.text" size={16} tintColorClassName="accent-primary" />
          <Text className="font-t3-semibold text-sm text-foreground">
            <T>Round summary</T>
          </Text>
          {attribution.label ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              {attribution.provider ? (
                <ProviderIcon
                  provider={attribution.provider.driver}
                  iconUrl={attribution.provider.iconUrl}
                  size={12}
                />
              ) : null}
              <Text numberOfLines={1} className="max-w-36 text-3xs text-foreground-muted">
                {attribution.label}
              </Text>
            </View>
          ) : null}
        </View>

        <View className="shrink-0 flex-row items-center gap-2">
          {markdown ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copied ? gt`Copied summary` : gt`Copy summary`}
              onPress={handleCopy}
              hitSlop={{ top: 8, bottom: 8, left: 3, right: 3 }}
              className="size-8 items-center justify-center rounded-full active:opacity-60"
            >
              <SymbolView
                name={copied ? "checkmark" : "doc.on.doc"}
                size={15}
                tintColorClassName={copied ? "accent-primary" : "accent-icon-muted"}
              />
            </Pressable>
          ) : null}
          {props.canSummarize && summaryMenuActions.length > 0 ? (
            <Menu
              title={gt`Summarize with`}
              actions={summaryMenuActions}
              accessibilityLabel={gt`Regenerate summary`}
              onPressAction={({ nativeEvent }) => {
                if (props.busy) return;
                if (nativeEvent.event === "default") {
                  props.onSummarize(undefined);
                } else if (nativeEvent.event.startsWith("member:")) {
                  const index = Number(nativeEvent.event.slice("member:".length));
                  if (Number.isInteger(index)) props.onSummarize(index);
                }
              }}
            >
              <View className="size-8 items-center justify-center rounded-full">
                <SymbolView
                  name="arrow.clockwise"
                  size={15}
                  tintColorClassName="accent-icon-muted"
                />
              </View>
            </Menu>
          ) : null}
          {markdown ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isCollapsed ? gt`Expand summary` : gt`Collapse summary`}
              accessibilityState={{ expanded: !isCollapsed }}
              hitSlop={{ top: 8, bottom: 8, left: 3, right: 8 }}
              onPress={handleToggleCollapse}
              className="size-8 shrink-0 items-center justify-center rounded-full active:opacity-60"
            >
              <SymbolView
                name={isCollapsed ? "chevron.right" : "chevron.down"}
                size={14}
                tintColorClassName="accent-icon-muted"
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      {annotatedMarkdown ? (
        isCollapsed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Expand summary`}
            onPress={handleToggleCollapse}
            className="flex-row items-center gap-2 active:opacity-70"
          >
            <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
              {collapsedSnippet}
            </Text>
            {props.timestampLabel ? (
              <Text className="shrink-0 text-3xs tabular-nums text-foreground-tertiary">
                {props.timestampLabel}
              </Text>
            ) : null}
          </Pressable>
        ) : (
          <>
            <SelectableMarkdownText
              markdown={annotatedMarkdown}
              textStyle={markdownStyles.nativeTextStyle}
              linkCustomization={mentionLinkCustomization}
              onLinkPress={(href) => handleDiscussionMarkdownLinkPress(href, openMarkdownLink)}
            />
            {props.timestampLabel || props.onImplement ? (
              <View className="flex-row items-center justify-between gap-2 pt-1">
                {props.timestampLabel ? (
                  <Text className="text-3xs tabular-nums text-foreground-tertiary">
                    {props.timestampLabel}
                  </Text>
                ) : (
                  <View />
                )}
                {props.onImplement ? (
                  <Button
                    tone={props.implementTone ?? "primary"}
                    size="compact"
                    icon="hammer"
                    label={props.implementLabel ?? gt`Implement…`}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onImplement?.();
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </>
        )
      ) : props.timestampLabel || props.onImplement ? (
        <View className="flex-row items-center justify-between gap-2 pt-1">
          {props.timestampLabel ? (
            <Text className="text-3xs tabular-nums text-foreground-tertiary">
              {props.timestampLabel}
            </Text>
          ) : (
            <View />
          )}
          {props.onImplement ? (
            <Button
              tone={props.implementTone ?? "primary"}
              size="compact"
              icon="hammer"
              label={props.implementLabel ?? gt`Implement…`}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onImplement?.();
              }}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
