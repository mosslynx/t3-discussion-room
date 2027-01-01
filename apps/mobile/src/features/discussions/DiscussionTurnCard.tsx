import {
  annotateDiscussionMemberMentionsMarkdown,
  discussionPlainSummary,
  discussionQuestionText,
  discussionReplyTo,
  discussionResolveReferencedQuote,
  discussionResolveReferencedSource,
  discussionStepEnvironmentId,
  discussionStepTimestamp,
  discussionSummaryMarkdown,
  discussionTurnSummary,
  discussionTurnTimestamp,
  formatDiscussionDeliveryBadge,
  formatDiscussionPreSendFailureReason,
  formatDiscussionStageReviewSkippedScreenshots,
  formatDiscussionScreenshotImport,
  isDefaultDiscussionStageReviewStage,
  isDiscussionTurnRunning,
  resolveDiscussionMissingReplyReason,
  type DiscussionDeliveryMemberRecord,
  type DiscussionLinkableImplementation,
  type DiscussionSource,
} from "@t3tools/client-runtime/discussion";
import {
  resolveDiscussionAccountDisplay,
  serverProvidersToDiscussionAccountEntries,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type {
  DiscussionContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  DISCUSSION_PASS,
  resolveDiscussionReviewSnapshot,
  type DiscussionHistoryMeta,
  type DiscussionInput,
  type DiscussionMessage,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { imageMimeType } from "@t3tools/shared/image";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { useNavigation } from "@react-navigation/native";
import type { MenuAction } from "@react-native-menu/menu";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import {
  FilePreviewModal,
  type FilePreviewItem,
  type FilePreviewSource,
} from "../../components/ui/FilePreviewModal";
import { Menu } from "../../components/ui/Menu";
import { assetImageSource } from "../../lib/assetImageSource";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { inlineFilePreviewKind } from "../../lib/filePreview";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useAssetUrl } from "../../state/assets";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { ThreadInlineFilePreview } from "../threads/ThreadInlineFilePreview";
import { ThreadMediaVisibleContext } from "../threads/ThreadMarkdownVideo";
import {
  buildRoundMemberJumpItems,
  discussionReplyRowKey,
  discussionSummaryCandidateMembers,
  discussionSummaryRowKey,
  formatDiscussionImplementationLabel,
  isDiscussionImplementationReviewed,
  isVisibleDiscussionReply,
  modelDisplayLabel,
  providerForInstance,
  resolveTurnSummaryTarget,
  summarizeDiscussionReviewSync,
  type DiscussionIndependentTabSelection,
  type DiscussionMemberReply,
  type DiscussionRoundMemberStatus,
  type DiscussionTurn,
} from "./discussionHelpers";
import { DiscussionMemberActivity } from "./DiscussionMemberActivity";
import {
  createDiscussionMentionLinkCustomization,
  discussionMemberMentionPillClasses,
  discussionMemberMentionTextClass,
  findDiscussionMemberIndexByName,
  handleDiscussionMarkdownLinkPress,
} from "./discussionMemberColors";
import { useDiscussionMarkdownLinkOpener } from "./DiscussionMarkdownLinkContext";
import { DiscussionMemberRequests } from "./DiscussionMemberRequests";
import { DiscussionSummaryCard } from "./DiscussionSummaryCard";

const EMPTY_SOURCE_BY_ID: ReadonlyMap<string, DiscussionSource> = new Map();
const EMPTY_QUOTE_BY_ID: ReadonlyMap<
  string,
  { readonly member: number; readonly step?: WorkflowStep | undefined }
> = new Map();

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

function DiscussionImageThumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
  readonly onPreview: () => void;
}) {
  const resource = { _tag: "attachment", attachmentId: props.attachment.id } as const;
  const url = useAssetUrl(props.environmentId, resource);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.attachment.name}
      disabled={!url}
      onPress={() => {
        if (!url) return;
        void Haptics.selectionAsync();
        props.onPreview();
      }}
      className="gap-1 overflow-hidden rounded-xl border border-border-subtle bg-screen p-1 active:opacity-75"
    >
      {url ? (
        <View className="h-[88px] w-[140px] overflow-hidden rounded-lg bg-muted/40">
          <Image
            source={assetImageSource(props.environmentId, resource, url)}
            cachePolicy="memory-disk"
            style={{ width: "100%", height: "100%" }}
            contentFit="contain"
          />
        </View>
      ) : (
        <View className="h-[88px] w-[140px] items-center justify-center rounded-lg bg-muted">
          <SymbolView name="photo" size={18} tintColorClassName="accent-foreground-tertiary" />
        </View>
      )}
      <Text numberOfLines={1} className="max-w-[140px] px-1 text-3xs text-foreground-secondary">
        {props.attachment.name}
      </Text>
    </Pressable>
  );
}

function DiscussionImageGallery(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  const [previewSource, setPreviewSource] = useState<FilePreviewSource | null>(null);
  if (props.attachments.length === 0) return null;

  const buildPreviewItem = (attachment: ChatAttachment): FilePreviewItem => {
    const resource = { _tag: "attachment", attachmentId: attachment.id } as const;
    return {
      kind: "image",
      environmentId: props.environmentId,
      resource,
      name: attachment.name,
      mimeType: attachment.mimeType,
      actionsSource: {
        environmentId: props.environmentId,
        resource,
        name: attachment.name,
        mimeType: attachment.mimeType,
      },
    };
  };

  const gallery = props.attachments.map(buildPreviewItem);

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="flex-row items-start gap-2 pt-0.5"
      >
        {props.attachments.map((attachment, index) => (
          <DiscussionImageThumbnail
            key={attachment.id}
            environmentId={props.environmentId}
            attachment={attachment}
            onPreview={() => {
              const selected = gallery[index];
              if (!selected) return;
              setPreviewSource({ ...selected, gallery });
            }}
          />
        ))}
      </ScrollView>
      {previewSource ? (
        <FilePreviewModal source={previewSource} onRequestClose={() => setPreviewSource(null)} />
      ) : null}
    </>
  );
}

function DiscussionFileAttachment(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
}) {
  const { environmentId, attachment } = props;
  const navigation = useNavigation();
  const open = () =>
    navigation.navigate("ThreadAttachment", {
      environmentId,
      attachmentId: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: String(attachment.sizeBytes),
    });
  if (inlineFilePreviewKind(attachment) === "audio") {
    return (
      <ThreadMediaVisibleContext value={true}>
        <ThreadInlineFilePreview
          source={{
            kind: "document",
            environmentId,
            name: attachment.name,
            mimeType: attachment.mimeType,
            resource: {
              _tag: "attachment",
              attachmentId: attachment.id,
              fileName: attachment.name,
              mimeType: attachment.mimeType,
              disposition: "inline",
            },
          }}
          sizeBytes={attachment.sizeBytes}
          voiceDuration={voiceMessageDuration(attachment)}
          onOpen={open}
        />
      </ThreadMediaVisibleContext>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={attachment.name}
      onPress={open}
      className="flex-row items-center gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2.5 active:opacity-75"
    >
      <SymbolView name="doc" size={16} tintColorClassName="accent-icon-muted" />
      <Text className="shrink text-sm text-foreground" numberOfLines={2}>
        {attachment.name}
      </Text>
    </Pressable>
  );
}

function isDiscussionImage(attachment: ChatAttachment) {
  return attachment.type === "image" || imageMimeType(attachment) !== null;
}

export interface DiscussionTurnPromptRowProps {
  readonly environmentId: EnvironmentId;
  readonly turnItem: DiscussionTurn;
  readonly activeIndependentMember: DiscussionIndependentTabSelection;
  readonly processCollapsed?: boolean;
  readonly members: DiscussionInput["participants"];
  readonly discussionInput?: DiscussionInput | null | undefined;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly sourceById?: ReadonlyMap<string, DiscussionSource>;
  readonly quoteById?: ReadonlyMap<
    string,
    { readonly member: number; readonly step?: WorkflowStep | undefined }
  >;
  readonly runStartedAt?: string | null;
  readonly formatMessageTime?: (input: string) => string;
  readonly pendingMemberIndices?: ReadonlySet<number>;
  readonly pendingReplyNames?: ReadonlySet<string>;
  readonly onSelectIndependentTab: (
    turn: number,
    selection: DiscussionIndependentTabSelection,
  ) => void;
  readonly onJumpToRow: (rowKey: string) => void;
  readonly onOpenReferencedThread?: (ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => void;
  readonly onOpenReferencedDiscussion?: (ref: {
    readonly environmentId: EnvironmentId;
    readonly runId: string;
  }) => void;
}

export function DiscussionTurnPromptRow(props: DiscussionTurnPromptRowProps) {
  const gt = useGT();
  const m = useMessages();
  const markdownStyles = useMarkdownPreviewStyles();
  const { turnItem } = props;
  const { turn, message, replies } = turnItem;
  const visibleReplies = replies.filter(isVisibleDiscussionReply);
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
  const summaryState = discussionTurnSummary(props.steps, turn, stepByName);
  const rawTurnTimestamp = discussionTurnTimestamp(turn, stepByName, props.runStartedAt);
  const turnTimestampLabel =
    rawTurnTimestamp && props.formatMessageTime
      ? props.formatMessageTime(rawTurnTimestamp) || null
      : null;
  const reviewSnapshot = resolveDiscussionReviewSnapshot(props.steps, turn);
  const reviewSyncSummary = reviewSnapshot
    ? summarizeDiscussionReviewSync(reviewSnapshot, props.members)
    : null;
  const unsyncedMemberList = reviewSyncSummary
    ? reviewSyncSummary.unsyncedMembers.map((entry) => entry.name).join(", ")
    : "";
  const reviewSyncLabel = reviewSyncSummary
    ? reviewSyncSummary.kind === "synced" && reviewSyncSummary.shortSha
      ? reviewSyncSummary.dirty
        ? gt`Synced ${{ sha: reviewSyncSummary.shortSha }} (uncommitted)`
        : gt`Synced ${{ sha: reviewSyncSummary.shortSha }}`
      : reviewSyncSummary.totalMembers > 0 && reviewSyncSummary.syncedCount === 0
        ? unsyncedMemberList
          ? gt`Not synced: ${{ members: unsyncedMemberList }} using inline diff`
          : gt`Not synced: using inline diff`
        : reviewSyncSummary.shortSha && unsyncedMemberList
          ? gt`Synced ${{ sha: reviewSyncSummary.shortSha }} · Inline diff: ${{ members: unsyncedMemberList }}`
          : unsyncedMemberList
            ? gt`Not synced: ${{ members: unsyncedMemberList }} using inline diff`
            : gt`Inline diff only`
    : null;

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
  const mentionLinkCustomization = createDiscussionMentionLinkCustomization(props.members);
  const conversationRefs = (message.materials?.context?.records ?? []).filter(
    (record): record is ThreadContextRecord | DiscussionContextRecord =>
      !("payload" in record) && (record.kind === "thread" || record.kind === "discussion"),
  );
  const attachments = message.materials?.attachments ?? [];
  const displayQuestion = discussionQuestionText(message);
  const annotatedQuestion = annotateDiscussionMemberMentionsMarkdown(
    displayQuestion,
    props.members,
  );
  const openPromptMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: props.environmentId,
  });
  const handlePromptLinkPress = (href: string) => {
    handleDiscussionMarkdownLinkPress(href, openPromptMarkdownLink, (memberIndex) => {
      const target = jumpItems.find((item) => item.member === memberIndex);
      if (!target) return;
      void Haptics.selectionAsync();
      if (
        isIndependentComparison &&
        props.activeIndependentMember !== "all" &&
        props.activeIndependentMember !== target.member
      ) {
        props.onSelectIndependentTab(turn, target.member);
      } else {
        props.onJumpToRow(target.rowKey);
      }
    });
  };

  return (
    <View
      className={cn(
        "pt-3.5",
        props.processCollapsed ? "pb-1" : "border-b border-border-subtle pb-2.5",
      )}
    >
      {/* Automated stage review renders as a system handoff card rather than a user bubble */}
      {message.reviewTarget?.stageReviewId ? (
        <View className="mx-3 gap-2 rounded-2xl border border-border bg-grouped-card px-3.5 py-3">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="font-t3-semibold text-xs text-foreground">
              {message.reviewTarget.stage &&
              !isDefaultDiscussionStageReviewStage(message.reviewTarget.stage)
                ? gt`Stage review · ${{ stage: message.reviewTarget.stage.trim() }}`
                : gt`Stage review`}
            </Text>
            {message.reviewTarget.report ? (
              <View
                className={cn(
                  "rounded-full border px-2 py-0.5",
                  message.reviewTarget.report.status === "ready_for_review"
                    ? "border-border-subtle bg-screen"
                    : "border-warning-border bg-warning",
                )}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-3xs",
                    message.reviewTarget.report.status === "ready_for_review"
                      ? "text-foreground-secondary"
                      : "text-warning-foreground",
                  )}
                >
                  {message.reviewTarget.report.status === "blocked" ? (
                    <T>Blocked</T>
                  ) : message.reviewTarget.report.status === "partial" ? (
                    <T>Partial</T>
                  ) : (
                    <T>Ready for review</T>
                  )}
                </Text>
              </View>
            ) : null}
            {message.reviewTarget.frozenBranch || message.reviewTarget.frozenTargetOid ? (
              <Text className="font-mono text-3xs text-foreground-tertiary">
                {[
                  message.reviewTarget.frozenBranch,
                  message.reviewTarget.frozenTargetOid?.slice(0, 7),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            ) : null}
          </View>
          {message.reviewTarget.focus ? (
            <Text className="text-xs text-foreground-secondary">
              {gt`Review focus: ${{ focus: message.reviewTarget.focus }}`}
            </Text>
          ) : null}
          {message.reviewTarget.report ? (
            <View className="gap-1.5">
              {message.reviewTarget.report.completed.length > 0 ? (
                <View className="gap-0.5">
                  <Text className="font-t3-medium text-3xs text-foreground-tertiary">
                    <T>Completed</T>
                  </Text>
                  {(() => {
                    const seen = new Map<string, number>();
                    return message.reviewTarget.report.completed.map((line) => {
                      const count = (seen.get(line) ?? 0) + 1;
                      seen.set(line, count);
                      return (
                        <Text key={`c:${line}:${count}`} className="text-xs text-foreground">
                          {`• ${line}`}
                        </Text>
                      );
                    });
                  })()}
                </View>
              ) : null}
              {message.reviewTarget.report.verification.length > 0 ? (
                <View className="gap-0.5">
                  <Text className="font-t3-medium text-3xs text-foreground-tertiary">
                    <T>Verification</T>
                  </Text>
                  {(() => {
                    const seen = new Map<string, number>();
                    return message.reviewTarget.report.verification.map((line) => {
                      const count = (seen.get(line) ?? 0) + 1;
                      seen.set(line, count);
                      return (
                        <Text
                          key={`v:${line}:${count}`}
                          className="text-xs text-foreground-secondary"
                        >
                          {`• ${line}`}
                        </Text>
                      );
                    });
                  })()}
                </View>
              ) : null}
              {message.reviewTarget.report.deviations &&
              message.reviewTarget.report.deviations.length > 0 ? (
                <View className="gap-0.5">
                  <Text className="font-t3-medium text-3xs text-warning-foreground">
                    <T>Deviations</T>
                  </Text>
                  {(() => {
                    const seen = new Map<string, number>();
                    return message.reviewTarget.report.deviations.map((line) => {
                      const count = (seen.get(line) ?? 0) + 1;
                      seen.set(line, count);
                      return (
                        <Text
                          key={`d:${line}:${count}`}
                          className="text-xs text-foreground-secondary"
                        >
                          {`• ${line}`}
                        </Text>
                      );
                    });
                  })()}
                </View>
              ) : null}
              {message.reviewTarget.report.openQuestions &&
              message.reviewTarget.report.openQuestions.length > 0 ? (
                <View className="gap-0.5">
                  <Text className="font-t3-medium text-3xs text-foreground-tertiary">
                    <T>Open questions</T>
                  </Text>
                  {(() => {
                    const seen = new Map<string, number>();
                    return message.reviewTarget.report.openQuestions.map((line) => {
                      const count = (seen.get(line) ?? 0) + 1;
                      seen.set(line, count);
                      return (
                        <Text
                          key={`q:${line}:${count}`}
                          className="text-xs text-foreground-secondary"
                        >
                          {`• ${line}`}
                        </Text>
                      );
                    });
                  })()}
                </View>
              ) : null}
            </View>
          ) : (
            <SelectableMarkdownText
              markdown={annotatedQuestion}
              textStyle={markdownStyles.nativeTextStyle}
              linkCustomization={mentionLinkCustomization}
              onLinkPress={handlePromptLinkPress}
            />
          )}
          <DiscussionImageGallery
            environmentId={props.environmentId}
            attachments={attachments.filter(isDiscussionImage)}
          />
          {message.reviewTarget.screenshotImport ? (
            <Text className="text-2xs text-foreground-secondary">
              {formatDiscussionScreenshotImport(message.reviewTarget, m)}
            </Text>
          ) : null}
          {(message.reviewTarget.skippedOutsideRootScreenshotCount ?? 0) > 0 ? (
            <View className="flex-row items-start gap-1.5 rounded-xl border border-warning-border bg-warning px-2.5 py-1.5">
              <SymbolView
                name="exclamationmark.triangle"
                size={12}
                tintColorClassName="accent-warning-foreground"
              />
              <Text className="min-w-0 flex-1 text-2xs text-warning-foreground">
                {formatDiscussionStageReviewSkippedScreenshots(
                  message.reviewTarget.skippedOutsideRootScreenshotCount ?? 0,
                  m,
                )}
              </Text>
            </View>
          ) : null}
          <Text className="text-3xs text-foreground-tertiary">
            {message.reviewTarget.frozenTargetOid != null ? (
              <T>Untrusted implementation report · Frozen snapshot</T>
            ) : (
              <T>Untrusted implementation report</T>
            )}
          </Text>
        </View>
      ) : (
        <View className="mx-3 max-w-[90%] self-end gap-1.5 rounded-2xl bg-user-bubble px-3.5 py-2.5">
          {visibilityBadge ? (
            <Text className="font-t3-semibold text-3xs uppercase tracking-wide text-user-bubble-foreground-muted">
              {visibilityBadge}
            </Text>
          ) : null}
          {message.shares && message.shares.length > 0 ? (
            <View className="gap-1.5">
              {message.shares.map((id) => {
                const source = discussionResolveReferencedSource(
                  id,
                  props.sourceById ?? EMPTY_SOURCE_BY_ID,
                  stepByName,
                  props.members,
                  props.discussionInput,
                );
                if (!source) {
                  return (
                    <View
                      key={`share:${id}`}
                      className="border-l-2 border-border-subtle py-0.5 pl-2"
                    >
                      <Text className="text-xs text-user-bubble-foreground-muted">
                        {gt`Quoted from an earlier round`}
                      </Text>
                    </View>
                  );
                }
                const authorLabel =
                  source.author ?? gt({ context: "discussion author label for the user" })`You`;
                const preview = discussionPlainSummary(source.text);
                return (
                  <View key={`share:${id}`} className="border-l-2 border-border-subtle py-0.5 pl-2">
                    <Text numberOfLines={2} className="text-xs text-user-bubble-foreground-muted">
                      {[authorLabel, preview].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          {message.quotes.length > 0 ? (
            <View className="gap-1.5">
              {message.quotes.map((id) => {
                const quoted = discussionResolveReferencedQuote(
                  id,
                  props.quoteById ?? EMPTY_QUOTE_BY_ID,
                  stepByName,
                );
                const text =
                  typeof quoted?.step?.result === "string" ? quoted.step.result.trim() : "";
                if (!quoted || !text) {
                  return (
                    <View
                      key={`quote:${id}`}
                      className="border-l-2 border-border-subtle py-0.5 pl-2"
                    >
                      <Text className="text-xs text-user-bubble-foreground-muted">
                        {gt`Quoted from an earlier round`}
                      </Text>
                    </View>
                  );
                }
                const memberName =
                  props.members[quoted.member]?.name ?? gt`Member ${{ index: quoted.member + 1 }}`;
                const preview = discussionPlainSummary(text);
                return (
                  <View key={`quote:${id}`} className="border-l-2 border-border-subtle py-0.5 pl-2">
                    <Text numberOfLines={2} className="text-xs text-user-bubble-foreground-muted">
                      {[memberName, preview].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          {conversationRefs.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              {conversationRefs.map((ref) => (
                <Pressable
                  key={ref.contextId}
                  accessibilityRole="button"
                  accessibilityLabel={ref.title || ref.label}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    if (ref.kind === "thread") {
                      props.onOpenReferencedThread?.({
                        environmentId: ref.environmentId,
                        threadId: ref.threadId,
                      });
                    } else {
                      props.onOpenReferencedDiscussion?.({
                        environmentId: ref.environmentId,
                        runId: ref.runId,
                      });
                    }
                  }}
                  className="max-w-full flex-row items-center gap-1 rounded-full border border-border-subtle bg-screen/90 px-2.5 py-1 active:opacity-75"
                >
                  <SymbolView
                    name={
                      ref.kind === "discussion" ? "bubble.left.and.bubble.right" : "bubble.left"
                    }
                    size={11}
                    tintColorClassName="accent-foreground-secondary"
                  />
                  <Text
                    numberOfLines={1}
                    className="shrink font-t3-medium text-2xs text-foreground"
                  >
                    {ref.title || ref.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {attachments.length > 0 ? (
            <>
              <DiscussionImageGallery
                environmentId={props.environmentId}
                attachments={attachments.filter(isDiscussionImage)}
              />
              {attachments.map((attachment) =>
                isDiscussionImage(attachment) ? null : (
                  <DiscussionFileAttachment
                    key={attachment.id}
                    environmentId={props.environmentId}
                    attachment={attachment}
                  />
                ),
              )}
            </>
          ) : null}
          {annotatedQuestion.trim().length > 0 || attachments.length === 0 ? (
            <SelectableMarkdownText
              markdown={annotatedQuestion}
              userMessage
              textStyle={markdownStyles.nativeTextStyle}
              linkCustomization={mentionLinkCustomization}
              onLinkPress={handlePromptLinkPress}
            />
          ) : null}
        </View>
      )}

      {turnTimestampLabel ? (
        <Text className="self-end px-4 pt-1 text-3xs tabular-nums text-foreground-tertiary">
          {turnTimestampLabel}
        </Text>
      ) : null}

      {reviewSyncSummary && reviewSyncLabel ? (
        <View
          className={cn(
            "mx-3.5 mt-1.5 max-w-[92%] self-end flex-row items-center gap-1 rounded-full border px-2.5 py-0.5",
            reviewSyncSummary.kind === "warning"
              ? "border-warning-border bg-warning"
              : "border-border-subtle bg-grouped-card",
          )}
        >
          <SymbolView
            name={
              reviewSyncSummary.kind === "warning" ? "exclamationmark.triangle" : "checkmark.circle"
            }
            size={11}
            tintColorClassName={
              reviewSyncSummary.kind === "warning"
                ? "accent-warning-foreground"
                : "accent-adaptive-emerald-600-400"
            }
          />
          <Text
            numberOfLines={1}
            className={cn(
              "shrink font-t3-medium text-3xs",
              reviewSyncSummary.kind === "warning"
                ? "text-warning-foreground"
                : "text-foreground-secondary",
            )}
          >
            {reviewSyncLabel}
          </Text>
        </View>
      ) : null}

      {/* Unified single strip below user prompt: Independent tabs OR Group/Normal jump strip */}
      {!props.processCollapsed && showStrip && jumpItems.length > 0 ? (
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

export interface DiscussionProcessCollapsedRowProps {
  readonly turn: number;
  readonly replyCount: number;
  readonly participatingMembers: ReadonlyArray<number>;
  readonly replyChain: ReadonlyArray<string>;
  readonly members: DiscussionInput["participants"];
  readonly serverConfig: ServerConfig | null;
  readonly onExpand: (turn: number) => void;
}

export function DiscussionProcessCollapsedRow(props: DiscussionProcessCollapsedRowProps) {
  const gt = useGT();
  const toggleLabel = gt`${plural(
    { count: props.replyCount },
    {
      one: part`Show full discussion (${{ count: props.replyCount }} reply)`,
      other: part`Show full discussion (${{ count: props.replyCount }} replies)`,
    },
  )}`;
  const avatars = props.participatingMembers.slice(0, 4);
  const replyChainText = props.replyChain.length > 0 ? props.replyChain.join(" → ") : null;

  return (
    <View className="border-b border-border-subtle">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: false }}
        accessibilityLabel={toggleLabel}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onExpand(props.turn);
        }}
        className="mx-3.5 my-2 flex-row items-center gap-2.5 rounded-xl border border-border bg-grouped-card px-3 py-2.5 active:opacity-75"
      >
        {avatars.length > 0 ? (
          <View className="shrink-0 flex-row items-center">
            {avatars.map((memberIndex, index) => {
              const member = props.members[memberIndex];
              if (!member) return null;
              const provider = providerForInstance(props.serverConfig, member.instanceId);
              return (
                <View
                  key={`avatar:${props.turn}:${memberIndex}`}
                  className={cn(
                    "size-5 items-center justify-center rounded-full border border-screen bg-card",
                    index > 0 && "-ml-1.5",
                  )}
                >
                  {provider ? (
                    <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={12} />
                  ) : (
                    <SymbolView
                      name="bubble.left.and.bubble.right"
                      size={11}
                      tintColorClassName="accent-icon-muted"
                    />
                  )}
                </View>
              );
            })}
          </View>
        ) : null}

        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="font-t3-medium text-xs text-foreground">
            {toggleLabel}
          </Text>
          {replyChainText ? (
            <Text numberOfLines={1} className="text-2xs text-foreground-muted">
              {replyChainText}
            </Text>
          ) : null}
        </View>

        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </View>
  );
}

export interface DiscussionProcessHeaderRowProps {
  readonly turn: number;
  readonly visibility: DiscussionMessage["visibility"];
  readonly automatic: boolean;
  readonly replyCount: number;
  readonly isTurnRunning: boolean;
  readonly onCollapse: (turn: number) => void;
}

export function DiscussionProcessHeaderRow(props: DiscussionProcessHeaderRowProps) {
  const gt = useGT();
  const headerLabel = props.automatic
    ? gt`${plural(
        { count: props.replyCount },
        {
          one: part`Open floor · ${{ count: props.replyCount }} reply`,
          other: part`Open floor · ${{ count: props.replyCount }} replies`,
        },
      )}`
    : props.visibility === "group"
      ? gt`${plural(
          { count: props.replyCount },
          {
            one: part`Group discussion · ${{ count: props.replyCount }} reply`,
            other: part`Group discussion · ${{ count: props.replyCount }} replies`,
          },
        )}`
      : gt`${plural(
          { count: props.replyCount },
          {
            one: part`Public discussion · ${{ count: props.replyCount }} reply`,
            other: part`Public discussion · ${{ count: props.replyCount }} replies`,
          },
        )}`;

  return (
    <View className="flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/60 px-3.5 py-1.5">
      <Text numberOfLines={1} className="min-w-0 flex-1 text-2xs text-foreground-muted">
        {headerLabel}
      </Text>
      {!props.isTurnRunning ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: true }}
          accessibilityLabel={gt`Collapse discussion`}
          hitSlop={8}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onCollapse(props.turn);
          }}
          className="shrink-0 flex-row items-center gap-1 rounded-full px-2 py-1 active:opacity-65"
        >
          <SymbolView name="chevron.up" size={12} tintColorClassName="accent-icon-muted" />
          <Text className="font-t3-medium text-2xs text-foreground-secondary">
            {gt`Collapse discussion`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface DiscussionProcessFooterRowProps {
  readonly turn: number;
  readonly onCollapse: (turn: number) => void;
}

export function DiscussionProcessFooterRow(props: DiscussionProcessFooterRowProps) {
  const gt = useGT();
  return (
    <View className="flex-row items-center justify-end border-b border-border-subtle bg-subtle/40 px-3.5 py-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: true }}
        accessibilityLabel={gt`Collapse discussion`}
        hitSlop={8}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onCollapse(props.turn);
        }}
        className="flex-row items-center gap-1 rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1 active:opacity-70"
      >
        <SymbolView name="chevron.up" size={12} tintColorClassName="accent-icon-muted" />
        <Text className="font-t3-medium text-2xs text-foreground-secondary">
          {gt`Collapse discussion`}
        </Text>
      </Pressable>
    </View>
  );
}

const LONG_REPLY_COLLAPSE_THRESHOLD = 450;

export interface DiscussionReplyRowProps {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly runEnded: boolean;
  readonly turnFinished?: boolean | undefined;
  readonly runDetail?: string | null | undefined;
  readonly delivery?: DiscussionDeliveryMemberRecord | undefined;
  readonly turnStopReason?: string | null | undefined;
  readonly turnItem: DiscussionTurn;
  readonly reply: DiscussionMemberReply;
  readonly latestReplyKeyByThreadMap: ReadonlyMap<string, string>;
  readonly members: DiscussionInput["participants"];
  readonly serverConfig: ServerConfig | null;
  readonly formatMessageTime?: (input: string) => string;
  readonly collapsed: boolean;
  readonly activityOpen: boolean;
  readonly hasPendingApproval?: boolean;
  readonly canEditModels: boolean;
  readonly canPrivateChat: boolean;
  readonly onToggleCollapse: (rowKey: string, anchorToRow?: boolean) => void;
  readonly onToggleActivity: (rowKey: string) => void;
  readonly onMentionMember: (memberName: string) => void;
  readonly onPrivateChatMember: (memberIndex: number) => void;
  readonly onEditMemberModel: (memberIndex: number) => void;
  readonly onImplementWithMember?: (turn: number, memberIndex: number) => void;
  readonly onCopiedReply?: () => void;
}

export function DiscussionReplyRow(props: DiscussionReplyRowProps) {
  const gt = useGT();
  const m = useMessages();
  const markdownStyles = useMarkdownPreviewStyles();
  const { turnItem, reply } = props;
  const { turn, message, replies } = turnItem;
  const { name, member, step } = reply;
  const rowKey = discussionReplyRowKey(turn, name);

  const participant = props.members[member];
  const memberName = participant?.name ?? gt`Member ${{ index: member + 1 }}`;
  const pass = Number(/^reply-\d+-(\d+)-/.exec(name)?.[1] ?? 0);
  const replyTo = discussionReplyTo(reply, pass, replies, props.members);
  const replyToIndex = replyTo ? findDiscussionMemberIndexByName(props.members, replyTo) : -1;
  const mentionLinkCustomization = createDiscussionMentionLinkCustomization(props.members);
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
  const openReplyMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: stepEnvironmentId,
    threadId: step?.threadId,
  });
  const stepThreadKey = step?.threadId ? `${stepEnvironmentId}:${step.threadId}` : null;
  const isLatestTurnForThread =
    stepThreadKey !== null && props.latestReplyKeyByThreadMap.get(stepThreadKey) === name;

  const completedText =
    step?.status === "completed" && typeof step.result === "string" ? step.result.trim() : null;
  if (completedText === DISCUSSION_PASS) return null;

  const isRunning = step?.status === "running";
  const isFailed = step?.status === "failed";
  const deliveryBadge = formatDiscussionDeliveryBadge(props.delivery, m);
  const endedOrPreSendDetail =
    step === undefined
      ? resolveDiscussionMissingReplyReason({
          memberDelivery: props.delivery,
          turnStopReason: props.turnStopReason,
          runEnded: props.runEnded,
          runDetail: props.runDetail,
          resolve: m,
        })
      : null;
  const isPending =
    step === undefined && !props.runEnded && !props.turnFinished && endedOrPreSendDetail === null;
  const canCollapse = completedText !== null && completedText.length > 0;
  const canInspectActivity = !isRunning && Boolean(step?.threadId && step?.turnId);

  const headerMenuActions: MenuAction[] = [
    ...(canInspectActivity
      ? [
          {
            id: "toggle-activity",
            title: props.activityOpen ? gt`Hide activity` : gt`View activity`,
            image: "list.bullet.indent",
          },
        ]
      : []),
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
    ...(props.onImplementWithMember
      ? [
          {
            id: "implement-with-member",
            title: gt`Implement with ${{ name: memberName }}…`,
            image: "hammer",
          },
        ]
      : []),
    ...(canCollapse
      ? [
          {
            id: "toggle-collapse",
            title: props.collapsed ? gt`Expand reply` : gt`Collapse reply`,
            image: props.collapsed ? "chevron.down" : "chevron.up",
          },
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
      case "toggle-activity":
        props.onToggleActivity(rowKey);
        break;
      case "toggle-collapse":
        props.onToggleCollapse(rowKey);
        break;
      case "mention":
        props.onMentionMember(memberName);
        break;
      case "private-chat":
        props.onPrivateChatMember(member);
        break;
      case "implement-with-member":
        props.onImplementWithMember?.(turn, member);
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
  const annotatedCompletedText = completedText
    ? annotateDiscussionMemberMentionsMarkdown(completedText, props.members)
    : null;
  const onDemandActivity =
    canInspectActivity && props.activityOpen && step?.threadId && step?.turnId
      ? { threadId: step.threadId, turnId: step.turnId }
      : null;
  const rawReplyTimestamp = discussionStepTimestamp(step);
  const replyTimestampLabel =
    rawReplyTimestamp && props.formatMessageTime
      ? props.formatMessageTime(rawReplyTimestamp) || null
      : null;

  const replyAccount = participant
    ? resolveDiscussionAccountDisplay({
        instanceId: participant.instanceId,
        providers: serverProvidersToDiscussionAccountEntries(
          props.serverConfig?.providers ?? [],
          props.serverConfig?.settings.providerInstances,
        ),
        protocolName: memberName,
        peerInstanceIds: props.members.map((item) => item.instanceId),
      })
    : null;
  const replyMetaLabel = [replyAccount?.tag ?? null, modelLabel].filter(Boolean).join(" · ");

  return (
    <View className="gap-2 border-b border-border-subtle bg-screen px-3.5 py-3">
      {/* Fat-thumb safe header: left cluster opens native Menu, right edge has Activity toggle + collapse chevron */}
      <View className="flex-row items-center justify-between gap-1.5">
        <View className="min-w-0 flex-1">
          <Menu
            title={replyAccount?.tag ? `${memberName} (${replyAccount.fullLabel})` : memberName}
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
                <Text
                  numberOfLines={1}
                  className="max-w-[60%] shrink-0 font-t3-semibold text-sm text-foreground"
                >
                  {memberName}
                </Text>
                {replyMetaLabel ? (
                  <Text numberOfLines={1} className="min-w-0 shrink text-2xs text-foreground-muted">
                    {`· ${replyMetaLabel}`}
                  </Text>
                ) : null}
                {deliveryBadge ? (
                  <View className="shrink-0 rounded-full border border-border-subtle bg-subtle px-1.5 py-0.5">
                    <Text
                      numberOfLines={1}
                      className="font-t3-medium text-3xs text-foreground-muted"
                    >
                      {deliveryBadge}
                    </Text>
                  </View>
                ) : null}
                {replyTo ? (
                  replyToIndex >= 0 ? (
                    <View
                      className={cn(
                        "min-w-0 shrink rounded-full border px-1.5 py-0.5",
                        discussionMemberMentionPillClasses(replyToIndex),
                      )}
                    >
                      <Text
                        numberOfLines={1}
                        className={cn(
                          "font-t3-medium text-3xs",
                          discussionMemberMentionTextClass(replyToIndex),
                        )}
                      >
                        {gt`to @${{ name: replyTo }}`}
                      </Text>
                    </View>
                  ) : (
                    <Text
                      numberOfLines={1}
                      className="min-w-0 shrink text-2xs text-foreground-tertiary"
                    >
                      {gt`to @${{ name: replyTo }}`}
                    </Text>
                  )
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
              ) : isFailed || endedOrPreSendDetail !== null ? (
                <SymbolView
                  name="exclamationmark.circle"
                  size={15}
                  tintColorClassName="accent-danger-foreground"
                />
              ) : null}
            </View>
          </Menu>
        </View>

        {canInspectActivity || canCollapse ? (
          <View className="shrink-0 flex-row items-center gap-2">
            {canInspectActivity ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.activityOpen ? gt`Hide activity` : gt`View activity`}
                accessibilityState={{ expanded: props.activityOpen }}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 2 }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onToggleActivity(rowKey);
                }}
                className={cn(
                  "flex-row items-center gap-1 rounded-full px-2 py-1 active:opacity-70",
                  props.activityOpen ? "border border-border bg-subtle" : "bg-transparent",
                )}
              >
                <SymbolView
                  name="list.bullet.indent"
                  size={12}
                  tintColorClassName={props.activityOpen ? "accent-primary" : "accent-icon-muted"}
                />
                <Text
                  numberOfLines={1}
                  className={cn(
                    "font-t3-medium text-2xs",
                    props.activityOpen ? "text-primary-text" : "text-foreground-muted",
                  )}
                >
                  {gt`Activity`}
                </Text>
                {props.activityOpen ? (
                  <SymbolView name="chevron.down" size={10} tintColorClassName="accent-primary" />
                ) : null}
              </Pressable>
            ) : null}

            {canCollapse ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.collapsed ? gt`Expand reply` : gt`Collapse reply`}
                accessibilityState={{ expanded: !props.collapsed }}
                hitSlop={{ top: 10, bottom: 10, left: 2, right: 10 }}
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
        ) : null}
      </View>

      {isRunning && step.threadId && step.turnId ? (
        <DiscussionMemberActivity
          environmentId={stepEnvironmentId}
          runId={props.runId}
          threadId={step.threadId}
          turnId={step.turnId}
          isLatestTurnForThread={isLatestTurnForThread}
          memberName={memberName}
          members={props.members}
          running
          showRequests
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
              members={props.members}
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
        <View className="gap-2">
          {onDemandActivity ? (
            <DiscussionMemberActivity
              environmentId={stepEnvironmentId}
              runId={props.runId}
              threadId={onDemandActivity.threadId}
              turnId={onDemandActivity.turnId}
              isLatestTurnForThread={isLatestTurnForThread}
              memberName={memberName}
              members={props.members}
              running={false}
            />
          ) : null}
          <Text className="text-sm text-danger-foreground">
            {formatDiscussionPreSendFailureReason(
              { memberDelivery: props.delivery, detail: step.detail },
              m,
            ) ?? gt`This member failed to reply.`}
          </Text>
          {replyTimestampLabel ? (
            <Text className="text-3xs tabular-nums text-foreground-tertiary">
              {replyTimestampLabel}
            </Text>
          ) : null}
        </View>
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
              members={props.members}
            />
          ) : null}
          {onDemandActivity ? (
            <DiscussionMemberActivity
              environmentId={stepEnvironmentId}
              runId={props.runId}
              threadId={onDemandActivity.threadId}
              turnId={onDemandActivity.turnId}
              isLatestTurnForThread={isLatestTurnForThread}
              memberName={memberName}
              members={props.members}
              running={false}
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
              className="flex-row items-center gap-2 active:opacity-70"
            >
              <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
                {collapsedSnippet}
              </Text>
              {replyTimestampLabel ? (
                <Text className="shrink-0 text-3xs tabular-nums text-foreground-tertiary">
                  {replyTimestampLabel}
                </Text>
              ) : null}
            </Pressable>
          ) : (
            <>
              <SelectableMarkdownText
                markdown={annotatedCompletedText ?? completedText}
                textStyle={markdownStyles.nativeTextStyle}
                linkCustomization={mentionLinkCustomization}
                onLinkPress={(href) =>
                  handleDiscussionMarkdownLinkPress(href, openReplyMarkdownLink)
                }
              />
              {replyTimestampLabel || completedText.length >= LONG_REPLY_COLLAPSE_THRESHOLD ? (
                <View className="flex-row items-center justify-between gap-2 pt-0.5">
                  {replyTimestampLabel ? (
                    <Text className="text-3xs tabular-nums text-foreground-tertiary">
                      {replyTimestampLabel}
                    </Text>
                  ) : (
                    <View />
                  )}
                  {completedText.length >= LONG_REPLY_COLLAPSE_THRESHOLD ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: true }}
                      accessibilityLabel={gt`Collapse reply`}
                      hitSlop={8}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onToggleCollapse(rowKey, true);
                      }}
                      className="flex-row items-center gap-1 rounded-full px-2 py-1 active:opacity-65"
                    >
                      <SymbolView
                        name="chevron.up"
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                      <Text className="font-t3-medium text-2xs text-foreground-muted">
                        {gt({ context: "verb, collapses a long discussion reply" })`Collapse`}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </>
          )}
        </>
      ) : endedOrPreSendDetail !== null ? (
        <Text className="text-sm text-danger-foreground">{endedOrPreSendDetail}</Text>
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
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined;
  readonly members: DiscussionInput["participants"];
  readonly removedMembers: ReadonlySet<number>;
  readonly serverConfig: ServerConfig | null;
  readonly summaryModel: ModelSelection | null;
  readonly formatMessageTime?: (input: string) => string;
  readonly canSummarize: boolean;
  readonly summarizing: boolean;
  readonly onSummarize: (turn: number, memberIndex?: number) => void;
  readonly canImplement?: boolean;
  readonly hasLiveImplementation?: boolean;
  readonly stageReviewSettled?: boolean;
  readonly acceptance?: { readonly text: string; readonly warning: boolean } | undefined;
  readonly canStageReview?: boolean;
  readonly canReopenForReview?: boolean;
  readonly turnImplementations?: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly onImplement?: (turn: number, summaryMarkdown: string | null) => void;
  readonly onOpenImplementation?: (threadId: ThreadId) => void;
  readonly onReviewImplementation?: (impl: DiscussionLinkableImplementation) => void;
}

export function DiscussionTurnSummaryRow(props: DiscussionTurnSummaryRowProps) {
  const gt = useGT();
  const { turnItem } = props;
  const { turn, message, replies } = turnItem;
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
  const summaryState = discussionTurnSummary(props.steps, turn, stepByName);
  const rawSummaryTimestamp = discussionStepTimestamp(summaryState.step);
  const summaryTimestampLabel =
    rawSummaryTimestamp && props.formatMessageTime
      ? props.formatMessageTime(rawSummaryTimestamp) || null
      : null;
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
  const showManualImplement =
    summaryState.status === null &&
    !turnRunning &&
    props.canImplement === true &&
    props.onImplement !== undefined &&
    validCompletedRepliesCount > 0;
  const turnImplementations = props.turnImplementations ?? [];

  const summaryMarkdown =
    summaryState.status === "completed" && summaryState.summary !== null
      ? discussionSummaryMarkdown(summaryState.summary, {
          conclusions: gt`Key conclusions`,
          disagreements: gt`Open disagreements`,
          decisions: gt`Needs your decision`,
        })
      : null;
  const implementLabel = props.hasLiveImplementation ? gt`Send revisions…` : gt`Implement…`;
  const fallbackImplLabel = gt`Implementation`;

  const hasSummaryOrChips =
    summaryState.status !== null || showManualSummarize || showManualImplement;
  if (!hasSummaryOrChips && turnImplementations.length === 0 && !props.acceptance) return null;

  return (
    <View>
      {props.acceptance ? (
        <Text
          className={cn(
            "px-3.5 py-2 text-xs",
            props.acceptance.warning ? "text-warning-foreground" : "text-foreground-secondary",
          )}
        >
          {props.acceptance.text}
        </Text>
      ) : null}
      {summaryState.status !== null ? (
        <DiscussionSummaryCard
          flush
          environmentId={props.environmentId}
          summaryState={summaryState}
          members={props.members}
          audienceMembers={audienceMembers}
          defaultMemberIndex={summaryTarget.memberIndex ?? 0}
          providers={props.serverConfig?.providers ?? []}
          summaryModel={props.summaryModel}
          timestampLabel={summaryTimestampLabel}
          canSummarize={props.canSummarize && summaryTarget.canSummarize}
          busy={props.summarizing}
          implementLabel={implementLabel}
          implementTone={props.stageReviewSettled ? "secondary" : "primary"}
          onImplement={
            props.canImplement === true && props.onImplement !== undefined
              ? () => props.onImplement?.(turn, summaryMarkdown)
              : undefined
          }
          onSummarize={(memberIndex) => {
            if (props.summaryModel === null && memberIndex === undefined) return;
            props.onSummarize(turn, memberIndex);
          }}
        />
      ) : showManualSummarize || showManualImplement ? (
        <View className="flex-row flex-wrap items-center gap-2 border-b border-border-subtle px-3.5 py-2">
          {showManualSummarize ? (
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
          ) : null}
          {showManualImplement ? (
            <Chip
              size="small"
              icon="hammer"
              label={implementLabel}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onImplement?.(turn, null);
              }}
            />
          ) : null}
        </View>
      ) : null}

      {turnImplementations.map((impl) => {
        const implLabel = formatDiscussionImplementationLabel(
          impl,
          props.members,
          fallbackImplLabel,
        );
        const reviewed =
          impl.status === "ready" &&
          isDiscussionImplementationReviewed(impl, props.steps, props.discussionHistory);
        const isNeedsApproval = impl.status === "needs_approval";
        const isImplementing = impl.status === "implementing";
        const isFailed = impl.status === "failed";
        const isUnavailable = impl.status === "unavailable";
        const canOfferReview =
          impl.canReview &&
          impl.status !== "unavailable" &&
          !reviewed &&
          props.onReviewImplementation !== undefined &&
          (props.canStageReview === true || (props.runEnded && props.canReopenForReview === true));

        const statusText = isNeedsApproval
          ? gt`${{ label: implLabel }} · Needs approval`
          : isImplementing
            ? gt`${{ label: implLabel }} · Implementing…`
            : isFailed
              ? gt`${{ label: implLabel }} · Failed`
              : isUnavailable
                ? gt`${{ label: implLabel }} · Unavailable`
                : reviewed
                  ? gt`Reviewed · ${{ label: implLabel }}`
                  : gt`${{ label: implLabel }} · Ready`;

        return (
          <View
            key={`impl-milestone:${turn}:${impl.link.threadId}`}
            className={cn(
              "flex-row items-center justify-between gap-2 border-b border-border-subtle px-3.5 py-2",
              isNeedsApproval ? "bg-warning" : isFailed ? "bg-danger" : "bg-grouped-card/70",
            )}
          >
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              {isNeedsApproval ? (
                <SymbolView
                  name="exclamationmark.triangle"
                  size={13}
                  tintColorClassName="accent-warning-foreground"
                />
              ) : isImplementing ? (
                <View className="size-2 shrink-0 rounded-full bg-primary" />
              ) : isFailed ? (
                <SymbolView
                  name="exclamationmark.circle"
                  size={13}
                  tintColorClassName="accent-danger-foreground"
                />
              ) : reviewed ? (
                <SymbolView
                  name="checkmark.circle"
                  size={13}
                  tintColorClassName="accent-adaptive-emerald-600-400"
                />
              ) : isUnavailable ? (
                <View className="size-2 shrink-0 rounded-full bg-icon-subtle" />
              ) : (
                <View className="size-2 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
              )}
              <Text
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink font-t3-medium text-xs",
                  isNeedsApproval
                    ? "text-warning-foreground"
                    : isFailed
                      ? "text-danger-foreground"
                      : isUnavailable
                        ? "text-foreground-muted"
                        : "text-foreground",
                )}
              >
                {statusText}
              </Text>
            </View>

            {!isUnavailable ? (
              <View className="shrink-0 flex-row items-center gap-1.5">
                {canOfferReview ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={props.runEnded ? gt`Reopen and review` : gt`Review changes`}
                    hitSlop={6}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onReviewImplementation?.(impl);
                    }}
                    className="rounded-full bg-primary px-2.5 py-1 active:opacity-75"
                  >
                    <Text className="font-t3-semibold text-2xs text-primary-foreground">
                      {props.runEnded ? gt`Reopen & review` : gt`Review changes`}
                    </Text>
                  </Pressable>
                ) : null}
                {props.onOpenImplementation ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Open implementation thread`}
                    hitSlop={6}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onOpenImplementation?.(impl.link.threadId);
                    }}
                    className="rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
                  >
                    <Text className="font-t3-medium text-2xs text-foreground-secondary">
                      {gt({ context: "verb, opens the implementation thread" })`Open`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
