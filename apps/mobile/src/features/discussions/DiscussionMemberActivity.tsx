import { useAtomValue } from "@effect/atom-react";
import {
  annotateDiscussionMemberMentionsMarkdown,
  discussionStreamText,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  isJsonToolText,
  toolArgumentLanguage,
  toolCallLines,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  toolGroupAction,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  formatItemCopyText,
  formatItemFullDetail,
  type ThreadFeedActivity,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  getQuestionAnswerHistory,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";
import { toolActivityFaviconUrl } from "@t3tools/shared/favicon";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text as RNText, View } from "react-native";

import { T3Wordmark } from "../../components/T3Wordmark";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { type HighlightedLines, withTokenStarts } from "../../lib/highlights";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import {
  SelectableMarkdownText,
  type MarkdownLinkCustomization,
  type NativeMarkdownTextStyle,
} from "../../native/SelectableMarkdownText";
import { useAssetUrl } from "../../state/assets";
import { useTurnItemDetail } from "../../state/queries";
import { environmentThreadDetails } from "../../state/threads";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { BrowserAppIcon } from "../threads/BrowserAppIcon";
import { useMcpServerIcon } from "../threads/McpServerIconsContext";
import { QuestionAnswerHistory } from "../threads/QuestionAnswerHistory";
import { ThreadMarkdownImage } from "../threads/ThreadMarkdownImage";
import { useMarkdownCodeHighlight } from "../threads/markdownCodeHighlightState";
import { ThreadCommandOutput, useCommandOutputStreaming } from "../threads/thread-command-output";
import { CommandCodeText } from "../threads/thread-work-log";
import {
  WorkLogBlock,
  WorkLogIconSlot,
  WorkLogLabel,
  WorkLogPressable,
  WorkLogRows,
} from "../threads/work-log-layout";
import {
  createDiscussionMentionLinkCustomization,
  handleDiscussionMarkdownLinkPress,
} from "./discussionMemberColors";
import { useDiscussionMarkdownLinkOpener } from "./DiscussionMarkdownLinkContext";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";
import {
  discussionContinuationTurnItems,
  expandRestartContinuationRunIds,
  extractMemberActivities,
  formatMemberActivityLabel,
} from "./discussionHelpers";

const COPY_BADGE_DURATION_MS = 1_400;
const EMPTY_MEMBERS: ReadonlyArray<{ readonly name: string }> = [];

type ActivityContentIcon =
  | AppSymbolName
  | "browser"
  | "computer"
  | "device"
  | "t3-code"
  | "pull-request";

function workRowSymbolName(icon: ThreadFeedActivity["icon"]): ActivityContentIcon {
  switch (icon) {
    case "agent":
      return "robot";
    case "alert":
      return { ios: "exclamationmark.triangle", android: "error" };
    case "browser":
      return { ios: "safari", android: "public" };
    case "check":
      return { ios: "checkmark", android: "check" };
    case "command":
      return { ios: "terminal", android: "terminal" };
    case "computer":
      return "computer";
    case "code":
      return "chevron.left.forwardslash.chevron.right";
    case "edit":
      return { ios: "square.and.pencil", android: "edit" };
    case "eye":
      return { ios: "eye", android: "visibility" };
    case "globe":
      return { ios: "globe", android: "public" };
    case "search":
      return "magnifyingglass";
    case "stop":
      return "stop.fill";
    case "hammer":
      return { ios: "hammer", android: "construction" };
    case "lock":
      return { ios: "lock", android: "lock" };
    case "message":
      return { ios: "bubble.left", android: "chat_bubble" };
    case "warning":
      return { ios: "xmark", android: "close" };
    case "wrench":
      return { ios: "wrench", android: "build" };
    case "zap":
      return { ios: "bolt", android: "bolt" };
  }
}

function ActivitySymbolIcon(props: {
  readonly icon: ActivityContentIcon;
  readonly colorClassName?: string;
}) {
  const colorClassName = props.colorClassName ?? "accent-icon-subtle";
  if (props.icon === "t3-code") {
    return <T3Wordmark height={10} colorClassName={colorClassName} />;
  }
  if (props.icon === "computer") {
    return <BrowserAppIcon size={14} colorClassName={colorClassName} />;
  }
  return (
    <SymbolView
      name={
        props.icon === "pull-request"
          ? PullRequestGlyph.pullRequest
          : props.icon === "browser"
            ? { ios: "globe", android: "public" }
            : props.icon === "device"
              ? { ios: "iphone", android: "smartphone" }
              : props.icon
      }
      size={14}
      weight="medium"
      tintColorClassName={colorClassName}
      type="monochrome"
    />
  );
}

function ActivityToolImage(props: {
  readonly source: string;
  readonly fallback: ActivityContentIcon;
  readonly colorClassName?: string;
  readonly themeAppearance: "light" | "dark";
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View className="h-4 w-4 items-center justify-center overflow-hidden rounded-[3px] bg-screen">
      {!loaded || failed ? (
        <ActivitySymbolIcon icon={props.fallback} colorClassName={props.colorClassName} />
      ) : null}
      {!failed ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            props.themeAppearance === "light" ? { filter: [{ brightness: 0.7 }] } : undefined,
          ]}
        >
          <Image
            source={props.source}
            cachePolicy="memory-disk"
            contentFit="contain"
            style={[
              StyleSheet.absoluteFill,
              { opacity: loaded ? (props.themeAppearance === "dark" ? 0.7 : 1) : 0 },
            ]}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        </View>
      ) : null}
    </View>
  );
}

function NativeAppActivityIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly app: Extract<ToolActivityIcon, { readonly _tag: "native-app" }>["app"];
  readonly fallback: ActivityContentIcon;
  readonly colorClassName?: string;
  readonly themeAppearance: "light" | "dark";
}) {
  const source = useAssetUrl(props.environmentId, {
    _tag: "native-app-icon",
    app: props.app,
  });
  return source ? (
    <ActivityToolImage
      key={source}
      source={source}
      fallback={props.fallback}
      colorClassName={props.colorClassName}
      themeAppearance={props.themeAppearance}
    />
  ) : (
    <ActivitySymbolIcon icon={props.fallback} colorClassName={props.colorClassName} />
  );
}

function ActivityToolIconView(props: {
  readonly environmentId: EnvironmentId;
  readonly icon?: ToolActivityIcon;
  readonly fallback: ActivityContentIcon;
  readonly colorClassName?: string;
  readonly themeAppearance: "light" | "dark";
}) {
  if (!props.icon) {
    return <ActivitySymbolIcon icon={props.fallback} colorClassName={props.colorClassName} />;
  }
  if (props.icon._tag === "website") {
    const source = toolActivityFaviconUrl(props.icon, props.themeAppearance, 32);
    return source ? (
      <ActivityToolImage
        key={source}
        source={source}
        fallback={props.fallback}
        colorClassName={props.colorClassName}
        themeAppearance={props.themeAppearance}
      />
    ) : (
      <ActivitySymbolIcon icon={props.fallback} colorClassName={props.colorClassName} />
    );
  }
  if (props.icon._tag === "themed-logo") {
    const source =
      props.themeAppearance === "dark"
        ? (props.icon.logoUrlDark ?? props.icon.logoUrl)
        : props.icon.logoUrl;
    return (
      <ActivityToolImage
        key={source}
        source={source}
        fallback={props.fallback}
        colorClassName={props.colorClassName}
        themeAppearance={props.themeAppearance}
      />
    );
  }
  return (
    <NativeAppActivityIcon
      environmentId={props.environmentId}
      app={props.icon.app}
      fallback={props.fallback}
      colorClassName={props.colorClassName}
      themeAppearance={props.themeAppearance}
    />
  );
}

function HighlightedCodeText(props: {
  readonly code: string;
  readonly lines: HighlightedLines | null;
}) {
  const highlighted = (props.lines ? withTokenStarts(props.lines) : undefined)?.flatMap(
    (line, lineIndex) => {
      const separator = lineIndex > 0 ? "\n" : "";
      return [
        separator,
        ...line.map(({ token, start }) => (
          // Plain RN Text inherits the mono font; AppText would reset it to sans.
          <RNText key={start} style={token.color ? { color: token.color } : undefined}>
            {token.content}
          </RNText>
        )),
      ];
    },
  );
  return (
    <Text selectable className="font-mono text-2xs leading-normal text-foreground">
      {highlighted ?? props.code}
    </Text>
  );
}

function ToolCodeText(props: {
  readonly code: string;
  readonly language: "typescript" | "html" | "json";
  readonly theme: "light" | "dark";
}) {
  const lines = useMarkdownCodeHighlight({
    code: props.code,
    language: props.language,
    theme: props.theme,
    enabled: true,
  });
  return <HighlightedCodeText code={props.code} lines={lines} />;
}

function StreamingAssistantText(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly itemId: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly members: ReadonlyArray<{ readonly name: string }>;
  readonly linkCustomization: (href: string) => MarkdownLinkCustomization | undefined;
}) {
  const ref = scopeThreadRef(props.environmentId, ThreadId.make(props.threadId));
  const openMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: props.environmentId,
    threadId: props.threadId,
  });
  const rawText = useAtomValue(
    environmentThreadDetails.assistantMessageTextAtom(ref, props.itemId),
  );
  const text = discussionStreamText(rawText ?? "");
  if (!text) return null;
  return (
    <SelectableMarkdownText
      markdown={annotateDiscussionMemberMentionsMarkdown(text, props.members)}
      textStyle={props.textStyle}
      linkCustomization={props.linkCustomization}
      onLinkPress={(href) => handleDiscussionMarkdownLinkPress(href, openMarkdownLink)}
    />
  );
}

function MemberActivityRow(props: {
  readonly row: ThreadFeedActivity;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string | undefined;
  readonly expanded: boolean;
  readonly copied: boolean;
  readonly themeAppearance: "light" | "dark";
  readonly reasoningTextStyle: NativeMarkdownTextStyle;
  readonly members: ReadonlyArray<{ readonly name: string }>;
  readonly linkCustomization: (href: string) => MarkdownLinkCustomization | undefined;
  readonly onToggle: (rowId: string) => void;
  readonly onCopy: (rowId: string, text: string) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const { row, expanded } = props;
  const openMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: props.environmentId,
    threadId: props.threadId,
    cwd: props.cwd,
  });
  const gt = useGT();
  const messages = useMessages();
  const serverIcon = useMcpServerIcon(row.workEntry.toolSource?.key);
  const streamsOutput =
    useCommandOutputStreaming(props.environmentId) &&
    row.projectedItem.item.type === "command_execution";
  const fetchedDetail = useTurnItemDetail(
    expanded && row.fetchesDetail && !streamsOutput
      ? { environmentId: props.environmentId, row: row.projectedItem }
      : null,
  );

  const failureItem = row.projectedItem.item;
  if (failureItem.type === "error" && failureItem.status === "failed") {
    const warning = failureItem.failure.class === "usage_limit";
    const resetAt = failureItem.failure.resetAt;
    const resetTime = resetAt
      ? `${new Date(resetAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })} (${new Intl.DateTimeFormat().resolvedOptions().timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt`Usage limit reached. Retry after ${{ resetTime }}.`
        : gt`Usage limit reached.`
      : row.summary;
    const verificationUrl = failureItem.failure.verificationUrl;
    return (
      <View>
        <WorkLogPressable
          accessibilityLabel={
            warning
              ? label
              : gt`${{ summary: row.summary }}: ${{ message: failureItem.failure.message }}`
          }
          accessibilityHint={gt`Long press to copy.`}
          onLongPress={() => props.onCopy(row.id, row.getCopyText())}
        >
          <View className="flex-1 py-1">
            <View className="flex-row items-center gap-1.5">
              <WorkLogIconSlot>
                <ActivitySymbolIcon
                  icon="exclamationmark.circle"
                  colorClassName={
                    warning ? "accent-warning-foreground" : "accent-danger-foreground"
                  }
                />
              </WorkLogIconSlot>
              <Text
                className={
                  warning
                    ? "min-w-0 flex-1 font-t3-medium text-xs text-warning-foreground"
                    : "min-w-0 flex-1 font-t3-medium text-xs text-adaptive-rose-600-400"
                }
              >
                {label}
              </Text>
              {props.copied ? (
                <Text className="pr-1 font-t3-medium text-3xs text-adaptive-emerald-600-400">
                  <T>Copied</T>
                </Text>
              ) : null}
            </View>
            {!warning ? (
              <Text selectable className="ml-7 text-xs text-foreground">
                {failureItem.failure.message}
              </Text>
            ) : null}
          </View>
        </WorkLogPressable>
        {verificationUrl !== undefined ? (
          <View className="ml-7 mt-1 pb-1">
            <Button
              label={gt`Verify Google account`}
              size="compact"
              tone="secondary"
              onPress={() => void tryOpenExternalUrl(verificationUrl, "provider-auth")}
            />
          </View>
        ) : null}
      </View>
    );
  }

  const reasoning = row.projectedItem.item.type === "reasoning" ? row.projectedItem.item : null;
  const proposedPlan =
    row.projectedItem.item.type === "proposed_plan" ? row.projectedItem.item : null;
  const fetchedItem = fetchedDetail.data?.item ?? null;
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const reasoningText = reasoning
    ? fetchedReasoning !== null
      ? fetchedReasoning.text
      : reasoning.text
    : null;
  const reasoningStatus =
    !expanded || reasoning === null || !row.fetchesDetail || fetchedReasoning !== null
      ? null
      : fetchedDetail.error
        ? gt`Couldn't load output: ${{ error: fetchedDetail.error }}`
        : fetchedDetail.data
          ? gt`Output is no longer available.`
          : gt`Loading output…`;

  const isRead = toolGroupAction(row.workEntry) === "read";
  const shownItem = fetchedItem ?? row.projectedItem.item;
  const call =
    expanded && !isRead && shownItem.type === "command_execution"
      ? toolCallLines({ command: shownItem.input })
      : expanded && !isRead && shownItem.type === "dynamic_tool"
        ? toolCallLines({ args: shownItem.input })
        : expanded && shownItem.type === "file_search"
          ? toolCallLines({ args: { pattern: shownItem.pattern } })
          : expanded && shownItem.type === "web_search"
            ? toolCallLines({ args: { query: shownItem.patterns?.join(", ") } })
            : null;
  const failedExitCode =
    call && shownItem.type === "command_execution" && shownItem.exitCode
      ? shownItem.exitCode
      : null;
  const fullDetail =
    expanded && !reasoning && !proposedPlan && !call && !row.workEntry.questionAnswer
      ? fetchedItem && !isRead
        ? formatItemFullDetail(row.projectedItem, fetchedItem)
        : row.getFullDetail()
      : null;
  const outputImages = expanded ? turnItemOutputImages(shownItem) : [];
  const viewedImagePath = workEntryViewedImagePath(row.workEntry);
  const viewedImage =
    expanded && viewedImagePath
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: props.threadId,
          workspaceRoot: props.cwd ?? null,
        })
      : null;
  const inlineOutput =
    !expanded || streamsOutput || reasoning !== null || proposedPlan !== null
      ? null
      : turnItemOutputText(shownItem);
  const fetchedOutput =
    !expanded || streamsOutput || reasoning !== null || proposedPlan !== null
      ? null
      : fetchedItem !== null
        ? (inlineOutput ??
          (fullDetail || outputImages.length > 0 || viewedImagePath ? null : gt`No output.`))
        : fetchedDetail.error
          ? gt`Couldn't load output: ${{ error: fetchedDetail.error }}`
          : row.fetchesDetail
            ? fetchedDetail.data
              ? gt`Output is no longer available.`
              : gt`Loading output…`
            : inlineOutput;

  const toolPresentation = resolveWorkEntryToolPresentation(row.workEntry, undefined, messages);
  const answer = row.workEntry.questionAnswer;
  const history = answer
    ? getQuestionAnswerHistory(answer, userInputRequestQuestions(row.projectedItem.item), messages)
    : null;
  const answerPreview = history?.preview;
  const previewText = formatMemberActivityLabel(row, false, props.cwd, messages);
  const displayText = formatMemberActivityLabel(row, expanded, props.cwd, messages);
  const accessiblePreview = [previewText, answerPreview].filter(Boolean).join(": ");

  const isUsageLimit =
    row.projectedItem.item.type === "error" &&
    row.projectedItem.item.failure.class === "usage_limit" &&
    row.projectedItem.item.status !== "completed";
  const iconIsDestructive = !isUsageLimit && (row.icon === "alert" || row.icon === "warning");
  const failed = row.status === "failure";
  const inProgress = row.lifecycleStatus === "inProgress";
  const toolIcon = row.workEntry.toolIcon ?? row.workEntry.toolSource?.icon ?? serverIcon;
  const icon: ActivityContentIcon = reasoning
    ? "brain"
    : (toolPresentation?.icon ?? workRowSymbolName(row.icon));
  const iconColorClassName = isUsageLimit
    ? "accent-warning-foreground"
    : iconIsDestructive
      ? "accent-adaptive-rose-600-400"
      : failed
        ? "accent-danger-foreground/40"
        : "accent-icon-subtle";

  const canExpand =
    row.canExpand ||
    (row.projectedItem.item.type === "dynamic_tool" &&
      turnItemOutputText(row.projectedItem.item) !== null);
  const hasExpandedBody =
    expanded &&
    Boolean(
      reasoning ||
      proposedPlan ||
      fullDetail ||
      call ||
      fetchedOutput ||
      streamsOutput ||
      viewedImage ||
      outputImages.length > 0 ||
      history,
    );

  const handleCopy = () => {
    const text =
      reasoningText !== null && reasoningText.trim().length > 0
        ? reasoningText
        : fetchedItem !== null
          ? formatItemCopyText(row.projectedItem, fetchedItem, messages, { isRead })
          : row.getCopyText();
    if (text.trim().length > 0) {
      props.onCopy(row.id, text);
    }
  };

  return (
    <View>
      <WorkLogPressable
        accessibilityRole={canExpand ? "button" : undefined}
        accessibilityLabel={
          failed ? gt`${{ preview: accessiblePreview }}, tool call failed` : accessiblePreview
        }
        accessibilityHint={
          canExpand
            ? expanded
              ? gt`Double tap to hide full details. Long press to copy.`
              : gt`Double tap to show full details. Long press to copy.`
            : gt`Long press to copy.`
        }
        accessibilityState={canExpand ? { expanded } : undefined}
        onPress={() => {
          if (!canExpand) return;
          void Haptics.selectionAsync();
          props.onToggle(row.id);
        }}
        onLongPress={handleCopy}
      >
        <WorkLogIconSlot>
          {inProgress ? (
            <AppActivityIndicator colorClassName="accent-primary" />
          ) : (
            <ActivityToolIconView
              environmentId={props.environmentId}
              icon={toolIcon}
              fallback={icon}
              colorClassName={iconColorClassName}
              themeAppearance={props.themeAppearance}
            />
          )}
        </WorkLogIconSlot>

        {answerPreview ? (
          <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
            <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
              {displayText}
            </Text>
            <Text
              numberOfLines={1}
              className={cn(
                "max-w-[50%] text-xs",
                expanded ? "text-foreground-muted" : "text-foreground",
              )}
            >
              {answerPreview}
            </Text>
          </View>
        ) : (
          <WorkLogLabel tone={isUsageLimit ? "warning" : iconIsDestructive ? "danger" : "default"}>
            {displayText}
          </WorkLogLabel>
        )}

        <View className="shrink-0 flex-row items-center gap-1">
          {props.copied ? (
            <Text className="pr-0.5 font-t3-medium text-3xs text-adaptive-emerald-600-400">
              <T>Copied</T>
            </Text>
          ) : null}
          {failed && toolIcon !== undefined ? (
            <View
              className="h-4 w-4 items-center justify-center"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <SymbolView
                name="xmark"
                size={11}
                tintColorClassName="accent-danger-foreground/40"
                type="monochrome"
              />
            </View>
          ) : null}
          {canExpand ? (
            <View className="h-4 w-4 items-center justify-center">
              <SymbolView
                name={expanded ? "chevron.down" : "chevron.right"}
                size={11}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </View>
          ) : null}
        </View>
      </WorkLogPressable>

      {hasExpandedBody ? (
        <View
          className={
            reasoning || proposedPlan
              ? "ml-6 border-l border-border-subtle py-1 pl-2.5"
              : "ml-6 border-l border-border-subtle pb-1.5 pl-2.5 pt-0.5"
          }
        >
          {history ? (
            <QuestionAnswerHistory environmentId={props.environmentId} entries={history.entries} />
          ) : null}

          {viewedImage ? (
            <View className="pb-1.5">
              <ThreadMarkdownImage
                environmentId={props.environmentId}
                resource={viewedImage.resource}
                alt={viewedImage.alt}
                srcFragment={viewedImage.srcFragment}
                onPressPreview={props.onPressPreview}
              />
            </View>
          ) : null}

          {outputImages.length > 0 ? (
            <FilePreviewGallery
              value={outputImages.map((resource) => ({
                kind: "image",
                environmentId: props.environmentId,
                resource,
              }))}
            >
              {outputImages.map((resource) => (
                <View key={resource.index} className="pb-1.5">
                  <ThreadMarkdownImage
                    environmentId={props.environmentId}
                    resource={resource}
                    alt={null}
                    onPressPreview={props.onPressPreview}
                  />
                </View>
              ))}
            </FilePreviewGallery>
          ) : null}

          {reasoningText !== null ||
          proposedPlan !== null ||
          call ||
          fullDetail ||
          fetchedOutput ? (
            <ScrollView
              nestedScrollEnabled
              directionalLockEnabled
              showsVerticalScrollIndicator
              className="max-h-64"
              contentContainerClassName="pr-2"
            >
              {reasoningText !== null ? (
                <>
                  {reasoningText ? (
                    <SelectableMarkdownText
                      markdown={annotateDiscussionMemberMentionsMarkdown(
                        reasoningText,
                        props.members,
                      )}
                      textStyle={props.reasoningTextStyle}
                      linkCustomization={props.linkCustomization}
                      onLinkPress={(href) =>
                        handleDiscussionMarkdownLinkPress(href, openMarkdownLink)
                      }
                    />
                  ) : null}
                  {reasoningStatus ? (
                    <Text className="mt-1 font-mono text-2xs leading-normal text-foreground-muted">
                      {reasoningStatus}
                    </Text>
                  ) : null}
                </>
              ) : proposedPlan !== null ? (
                <SelectableMarkdownText
                  markdown={annotateDiscussionMemberMentionsMarkdown(
                    proposedPlan.markdown,
                    props.members,
                  )}
                  textStyle={props.reasoningTextStyle}
                  linkCustomization={props.linkCustomization}
                  onLinkPress={(href) => handleDiscussionMarkdownLinkPress(href, openMarkdownLink)}
                />
              ) : call ? (
                [
                  call.command ? (
                    <CommandCodeText
                      key="command"
                      command={call.command}
                      theme={props.themeAppearance}
                    />
                  ) : null,
                  ...(call.args ?? []).map((argument) => {
                    const { key, text, inlineJson } = argument;
                    const language = toolArgumentLanguage(
                      argument,
                      shownItem.type === "dynamic_tool" ? shownItem : undefined,
                    );
                    const value = language ? (
                      <ToolCodeText code={text} language={language} theme={props.themeAppearance} />
                    ) : (
                      text
                    );
                    return language && !inlineJson ? (
                      <View key={key}>
                        <Text className="font-mono text-2xs leading-normal text-foreground-muted">
                          {key}
                        </Text>
                        {value}
                      </View>
                    ) : (
                      <Text
                        key={key}
                        selectable
                        className="font-mono text-2xs leading-normal text-foreground"
                      >
                        {key} {value}
                      </Text>
                    );
                  }),
                  call.argsText,
                ]
                  .filter((line) => Boolean(line))
                  .map(
                    (line, index) =>
                      /* oxlint-disable react/no-array-index-key -- Log lines are stateless positions within this output. */ typeof line ===
                      "string" ? (
                        <Text
                          key={`${index}:${line}`}
                          selectable
                          className="font-mono text-2xs leading-normal text-foreground"
                        >
                          {isJsonToolText(line) ? (
                            <ToolCodeText
                              code={line}
                              language="json"
                              theme={props.themeAppearance}
                            />
                          ) : (
                            line
                          )}
                        </Text>
                      ) : (
                        line
                      ) /* oxlint-enable react/no-array-index-key */,
                  )
              ) : fullDetail ? (
                <Text
                  selectable
                  className="font-mono text-2xs leading-normal text-foreground-muted"
                >
                  {isJsonToolText(fullDetail) ? (
                    <ToolCodeText code={fullDetail} language="json" theme={props.themeAppearance} />
                  ) : (
                    fullDetail
                  )}
                </Text>
              ) : null}

              {fetchedOutput ? (
                <Text
                  selectable
                  className={cn(
                    "font-mono text-2xs leading-normal text-foreground-muted",
                    (!call || call.command || call.args || call.argsText) && "mt-1.5",
                  )}
                >
                  {isJsonToolText(fetchedOutput) ? (
                    <ToolCodeText
                      code={fetchedOutput}
                      language="json"
                      theme={props.themeAppearance}
                    />
                  ) : (
                    fetchedOutput
                  )}
                </Text>
              ) : null}

              {!streamsOutput && failedExitCode !== null ? (
                <Text className="mt-1.5 font-mono text-2xs leading-normal text-danger-foreground">
                  {`exit ${failedExitCode}`}
                </Text>
              ) : null}
            </ScrollView>
          ) : null}

          {streamsOutput ? (
            <>
              <ThreadCommandOutput
                environmentId={props.environmentId}
                threadId={row.projectedItem.sourceThreadId}
                itemId={row.projectedItem.sourceItemId}
                themeAppearance={props.themeAppearance}
              />
              {failedExitCode !== null ? (
                <Text className="mt-1.5 font-mono text-2xs leading-normal text-danger-foreground">
                  {`exit ${failedExitCode}`}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export interface DiscussionMemberActivityProps {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly isLatestTurnForThread: boolean;
  readonly memberName: string;
  readonly members?: ReadonlyArray<{ readonly name: string }>;
  readonly running: boolean;
  readonly showRequests?: boolean;
}

export function DiscussionMemberActivity(props: DiscussionMemberActivityProps) {
  const gt = useGT();
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  const markdownStyles = useMarkdownPreviewStyles();
  const [liveListExpanded, setLiveListExpanded] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Readonly<Record<string, boolean>>>({});
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);
  const [previewSource, setPreviewSource] = useState<FilePreviewSource | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-clear the transient row copy badge after a short delay.
  useEffect(() => {
    if (copiedRowId === null) return;
    const timer = setTimeout(() => {
      setCopiedRowId((current) => (current === copiedRowId ? null : current));
    }, COPY_BADGE_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copiedRowId]);

  const threadId = ThreadId.make(props.threadId);
  const ref = scopeThreadRef(props.environmentId, threadId);
  const quietThread = useAtomValue(environmentThreadDetails.quietThreadAtom(ref));
  const rows = useAtomValue(environmentThreadDetails.timelineVisibleTurnItemsAtom(ref));
  const rawError = useAtomValue(environmentThreadDetails.errorAtom(ref));
  const error = rawError === null ? null : threadErrorText(rawError, m);

  const projection = quietThread?.projection;
  const cwd = projection?.thread.worktreePath ?? undefined;
  const baseTextStyle = markdownStyles.nativeTextStyle;
  const reasoningFontSize = Math.max(12, Math.round((baseTextStyle.fontSize - 1.5) * 10) / 10);
  const reasoningTextStyle: NativeMarkdownTextStyle = {
    ...baseTextStyle,
    color: baseTextStyle.mutedColor,
    fontSize: reasoningFontSize,
    lineHeight: Math.max(17, Math.round(reasoningFontSize * 1.45)),
  };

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
  const activities = extractMemberActivities({
    rows,
    threadId: props.threadId,
    turnId: props.turnId,
    turnIds: matchedTurnIds,
    resolve: m,
  });
  const latestActivity =
    activities.findLast((activity) => activity.lifecycleStatus === "inProgress") ??
    activities.at(-1) ??
    null;

  const handleToggleRow = (rowId: string) => {
    setExpandedRows((previous) => ({
      ...previous,
      [rowId]: !previous[rowId],
    }));
  };

  const handleCopyRow = (rowId: string, text: string) => {
    copyTextWithHaptic(text, { target: "discussion-activity" });
    setCopiedRowId(rowId);
  };

  const members = props.members ?? EMPTY_MEMBERS;
  const mentionLinkCustomization = createDiscussionMentionLinkCustomization(members);

  const renderActivityRow = (activity: ThreadFeedActivity) => (
    <MemberActivityRow
      key={activity.id}
      row={activity}
      environmentId={props.environmentId}
      threadId={threadId}
      cwd={cwd}
      expanded={expandedRows[activity.id] ?? false}
      copied={copiedRowId === activity.id}
      themeAppearance={themeAppearance}
      reasoningTextStyle={reasoningTextStyle}
      members={members}
      linkCustomization={mentionLinkCustomization}
      onToggle={handleToggleRow}
      onCopy={handleCopyRow}
      onPressPreview={setPreviewSource}
    />
  );

  const latestIcon: ActivityContentIcon | null = latestActivity
    ? latestActivity.projectedItem.item.type === "reasoning"
      ? "brain"
      : (resolveWorkEntryToolPresentation(latestActivity.workEntry, undefined, m)?.icon ??
        workRowSymbolName(latestActivity.icon))
    : null;

  return (
    <View className="gap-2">
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}

      {props.showRequests ? (
        <DiscussionMemberRequests
          environmentId={props.environmentId}
          threadId={props.threadId}
          turnId={props.turnId}
          isLatestTurnForThread={props.isLatestTurnForThread}
          memberName={props.memberName}
          members={members}
        />
      ) : null}

      {props.running ? (
        activities.length === 1 ? (
          <View className="rounded-xl border border-border-subtle bg-subtle/50 px-2 py-1">
            <WorkLogBlock continues>{renderActivityRow(activities[0]!)}</WorkLogBlock>
          </View>
        ) : activities.length > 1 && latestActivity !== null && latestIcon !== null ? (
          <View className="rounded-xl border border-border-subtle bg-subtle/50 px-2 py-1">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: liveListExpanded }}
              accessibilityLabel={formatMemberActivityLabel(latestActivity, false, cwd, m)}
              hitSlop={4}
              onPress={() => {
                void Haptics.selectionAsync();
                setLiveListExpanded((open) => !open);
              }}
              className="flex-row items-center gap-1.5 rounded-md px-0.5 py-1 active:bg-subtle"
            >
              <WorkLogIconSlot>
                {latestActivity.lifecycleStatus === "inProgress" ? (
                  <AppActivityIndicator colorClassName="accent-primary" />
                ) : (
                  <ActivityToolIconView
                    environmentId={props.environmentId}
                    icon={
                      latestActivity.workEntry.toolIcon ?? latestActivity.workEntry.toolSource?.icon
                    }
                    fallback={latestIcon}
                    colorClassName={
                      latestActivity.status === "failure"
                        ? "accent-danger-foreground"
                        : "accent-icon-subtle"
                    }
                    themeAppearance={themeAppearance}
                  />
                )}
              </WorkLogIconSlot>
              <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-secondary">
                {formatMemberActivityLabel(latestActivity, false, cwd, m)}
              </Text>
              <Text className="shrink-0 font-t3-medium text-3xs text-foreground-muted">
                {activities.length}
              </Text>
              <SymbolView
                name={liveListExpanded ? "chevron.down" : "chevron.right"}
                size={11}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </Pressable>
            {liveListExpanded ? (
              <View className="mt-1 border-t border-border-subtle pt-1">
                <WorkLogBlock continues>
                  <WorkLogRows>{activities.map(renderActivityRow)}</WorkLogRows>
                </WorkLogBlock>
              </View>
            ) : null}
          </View>
        ) : null
      ) : activities.length > 0 ? (
        <View className="rounded-xl border border-border-subtle bg-subtle/50 px-2 py-1">
          <WorkLogBlock continues>
            <WorkLogRows>{activities.map(renderActivityRow)}</WorkLogRows>
          </WorkLogBlock>
        </View>
      ) : (
        <View className="rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2">
          <Text className="text-xs text-foreground-muted">{gt`No activity yet.`}</Text>
        </View>
      )}

      {props.running && assistantMessages.length === 0 && activities.length === 0 ? (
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
              textStyle={baseTextStyle}
              members={members}
              linkCustomization={mentionLinkCustomization}
            />
          ))
        : null}

      {previewSource !== null ? (
        <FilePreviewModal source={previewSource} onRequestClose={() => setPreviewSource(null)} />
      ) : null}
    </View>
  );
}
