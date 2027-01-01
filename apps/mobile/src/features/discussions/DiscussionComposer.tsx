import {
  discussionMentions,
  discussionQueuedSummary,
  discussionSendActionMode,
  formatDiscussionQueuedScope,
  hasDiscussionHandoffText,
  type resolveDiscussionHandoffBase,
} from "@t3tools/client-runtime/discussion";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextId } from "@t3tools/contracts/composerContext";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { DiscussionInput, DiscussionMessage } from "@t3tools/contracts/workflow";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState, type RefObject } from "react";
import { Pressable, ScrollView, type TextInputInstance, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { RuntimeModeChoice } from "../threads/thread-settings-options";
import type { DiscussionResponseMode } from "./contracts";
import {
  completeLeadingMemberMention,
  extractLeadingMentionQuery,
  formatShortCommitOid,
  matchesLeadingMentionQuery,
  type DiscussionConversationReference,
} from "./discussionHelpers";
import {
  discussionMemberMentionPillClasses,
  discussionMemberMentionTextClass,
} from "./discussionMemberColors";

export interface DiscussionComposerMentionMember {
  readonly index: number;
  readonly name: string;
  readonly accountTag?: string | null | undefined;
  readonly provider?: {
    readonly driver: ProviderDriverKind;
    readonly iconUrl?: string | undefined;
  };
}

export interface DiscussionComposerPendingApprovalTarget {
  readonly memberName: string;
  readonly rowKey: string;
  readonly turn: number;
  readonly memberIndex: number;
}

export interface DiscussionComposerRunningProgress {
  readonly activeCount: number;
  readonly totalCount: number;
  readonly summarizing?: boolean;
}

export interface DiscussionComposerStagedReview {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly branch: string | null;
  readonly isDirtyRootWorkspace: boolean;
}

export interface DiscussionComposerProps {
  readonly prompt: string;
  readonly onChangePrompt: (value: string) => void;
  readonly placeholder: string;
  readonly inputRef?: RefObject<TextInputInstance | null>;
  readonly responseMode: DiscussionResponseMode;
  readonly canUseMultiMemberModes: boolean;
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly includeHistory: boolean;
  readonly priorRoundCount: number;
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModeChoices: ReadonlyArray<RuntimeModeChoice>;
  readonly t3Tools?: boolean | undefined;
  readonly onOpenOptions: () => void;
  readonly mentionMembers: ReadonlyArray<DiscussionComposerMentionMember>;
  readonly allMembers: DiscussionInput["participants"];
  readonly queuedMessage: DiscussionMessage | null;
  readonly canMutateQueue?: boolean;
  readonly queueDisabledReason?: string | null;
  readonly onSendQueuedNow?: () => void;
  readonly onCancelQueued?: () => void;
  readonly canStop: boolean;
  readonly onStop?: () => void;
  readonly canResume?: boolean;
  readonly onResume?: () => void;
  readonly pendingApprovalTarget?: DiscussionComposerPendingApprovalTarget | null;
  readonly onPressPendingApproval?: (target: DiscussionComposerPendingApprovalTarget) => void;
  readonly runningProgress?: DiscussionComposerRunningProgress | null;
  readonly stagedReview?: DiscussionComposerStagedReview | null;
  readonly onClearStagedReview?: () => void;
  readonly selectedReferences?: ReadonlyArray<DiscussionConversationReference> | undefined;
  readonly handoffBase?:
    | (ReturnType<typeof resolveDiscussionHandoffBase> & { readonly running: boolean })
    | null;
  readonly onRemoveReference?: ((contextId: ComposerContextId) => void) | undefined;
  readonly onOpenReferencePicker?: (() => void) | undefined;
  readonly busy: boolean;
  readonly disabledReason: string | null;
  readonly onSend: (options?: { readonly interrupt?: boolean }) => void;
  readonly bottomInset: number;
}

export function DiscussionComposer({ inputRef, ...props }: DiscussionComposerProps) {
  const gt = useGT();
  const m = useMessages();
  const [mentionTrayManualOpen, setMentionTrayManualOpen] = useState(false);
  const [dismissedMentionPrompt, setDismissedMentionPrompt] = useState<string | null>(null);

  const handoff = props.handoffBase;
  const hasPrompt = handoff
    ? hasDiscussionHandoffText(props.prompt)
    : props.prompt.trim().length > 0;
  const hasQueued = props.queuedMessage !== null;
  const sendActionMode = discussionSendActionMode({
    canStop: props.canStop,
    hasQueued,
    interruptRequested: false,
  });

  const isIndependent = props.canUseMultiMemberModes && props.responseMode === "independent";
  const isOpenFloor = props.canUseMultiMemberModes && props.responseMode === "free";

  const activeRuntimeChoice =
    props.runtimeModeChoices.find((choice) => choice.mode === props.runtimeMode) ??
    props.runtimeModeChoices[0];
  const runtimeModeLabel = activeRuntimeChoice ? m(activeRuntimeChoice.label) : null;

  const modeSummaryLabel = props.canUseMultiMemberModes
    ? isIndependent
      ? runtimeModeLabel
        ? props.includeHistory && props.priorRoundCount > 0
          ? gt`Independent · History · ${{ mode: runtimeModeLabel }}`
          : gt`Independent · ${{ mode: runtimeModeLabel }}`
        : props.includeHistory && props.priorRoundCount > 0
          ? gt`Independent · History`
          : gt`Independent`
      : isOpenFloor
        ? runtimeModeLabel
          ? props.autoSummarize
            ? gt`Open · ${{ count: props.followUps }}r · Auto · ${{ mode: runtimeModeLabel }}`
            : gt`Open · ${{ count: props.followUps }}r · ${{ mode: runtimeModeLabel }}`
          : props.autoSummarize
            ? gt`Open · ${{ count: props.followUps }}r · Auto`
            : gt`Open · ${{ count: props.followUps }}r`
        : runtimeModeLabel
          ? gt`1 reply · ${{ mode: runtimeModeLabel }}`
          : gt`1 reply each`
    : runtimeModeLabel
      ? gt`Private · ${{ mode: runtimeModeLabel }}`
      : gt`Options`;

  const queueButtonsDisabled = props.busy || props.canMutateQueue === false;
  const canTapSend =
    hasPrompt &&
    !props.busy &&
    props.disabledReason === null &&
    sendActionMode !== "blocked-by-queue";
  const canTapInterrupt =
    hasPrompt && !props.busy && props.disabledReason === null && props.canStop && !hasQueued;

  const activeEligibleIndices = props.mentionMembers.map((member) => member.index);
  const leadingMentionQuery =
    props.mentionMembers.length > 1
      ? extractLeadingMentionQuery(props.prompt, props.allMembers, activeEligibleIndices)
      : null;
  const autoOpenMentionTray =
    leadingMentionQuery !== null && dismissedMentionPrompt !== props.prompt;
  const mentionTrayOpen =
    props.mentionMembers.length > 1 && (mentionTrayManualOpen || autoOpenMentionTray);
  const filteredMentionMembers =
    leadingMentionQuery !== null
      ? props.mentionMembers.filter(
          (member) =>
            matchesLeadingMentionQuery(member.name, leadingMentionQuery) ||
            (member.accountTag != null &&
              member.accountTag.toLowerCase().includes(leadingMentionQuery.toLowerCase())),
        )
      : props.mentionMembers;
  const activeMentionIndices = discussionMentions(props.prompt, props.allMembers) ?? [];
  const mentionMemberByIndex = new Map(
    props.mentionMembers.map((member) => [member.index, member]),
  );
  const activeMentionTargets = activeMentionIndices.flatMap((index) => {
    const member = mentionMemberByIndex.get(index);
    return member ? [member] : [];
  });
  const mentionButtonActive = mentionTrayOpen || activeMentionTargets.length > 0;

  const handleToggleMentionTray = () => {
    void Haptics.selectionAsync();
    if (mentionTrayOpen) {
      setMentionTrayManualOpen(false);
      if (leadingMentionQuery !== null) {
        setDismissedMentionPrompt(props.prompt);
      }
      return;
    }
    setDismissedMentionPrompt(null);
    setMentionTrayManualOpen(true);
    inputRef?.current?.focus();
  };

  const handlePickMentionMember = (memberName: string) => {
    void Haptics.selectionAsync();
    props.onChangePrompt(completeLeadingMemberMention(props.prompt, memberName, props.allMembers));
    setMentionTrayManualOpen(false);
    setDismissedMentionPrompt(null);
    inputRef?.current?.focus();
  };

  const showInterruptUtility = props.canStop && hasPrompt && !hasQueued;
  const showResumeUtility = !showInterruptUtility && Boolean(props.canResume && props.onResume);
  const showPendingApprovalUtility =
    !showInterruptUtility && !showResumeUtility && props.pendingApprovalTarget != null;
  const showRunningUtility =
    !showInterruptUtility &&
    !showResumeUtility &&
    !showPendingApprovalUtility &&
    (props.canStop || props.runningProgress != null);

  return (
    <View
      className="gap-1.5 border-t border-border-subtle bg-composer-panel px-3 pt-2"
      style={{ paddingBottom: Math.max(props.bottomInset, 10) }}
    >
      {/* Compact 1-line queued message strip */}
      {props.queuedMessage ? (
        <View className="gap-1 rounded-2xl border border-border bg-card px-3 py-2">
          <View className="flex-row items-center gap-2">
            <SymbolView name="clock" size={13} tintColorClassName="accent-primary" />
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground">
              {gt`${{ scope: formatDiscussionQueuedScope(props.queuedMessage, props.allMembers, m) }}: ${{ summary: discussionQueuedSummary(props.queuedMessage, m) }}`}
            </Text>
            {props.onSendQueuedNow ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Send now`}
                disabled={queueButtonsDisabled}
                hitSlop={6}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  props.onSendQueuedNow?.();
                }}
                className={cn(
                  "shrink-0 rounded-full bg-primary px-2.5 py-1 active:opacity-75",
                  queueButtonsDisabled && "opacity-45",
                )}
              >
                <Text className="font-t3-semibold text-2xs text-primary-foreground">
                  {gt`Send now`}
                </Text>
              </Pressable>
            ) : null}
            {props.onCancelQueued ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Cancel queued message`}
                disabled={queueButtonsDisabled}
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onCancelQueued?.();
                }}
                className={cn(
                  "shrink-0 rounded-full bg-secondary px-2.5 py-1 active:opacity-75",
                  queueButtonsDisabled && "opacity-45",
                )}
              >
                <Text className="font-t3-medium text-2xs text-secondary-foreground">
                  {gt`Cancel`}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {props.canMutateQueue === false && props.queueDisabledReason ? (
            <Text className="text-2xs text-warning-foreground">{props.queueDisabledReason}</Text>
          ) : null}
        </View>
      ) : null}

      {/* Removable staged implementation review chip (Main room only) */}
      {props.stagedReview ? (
        <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-primary/30 bg-update px-3 py-1.5">
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <SymbolView name="file.diff" size={13} tintColorClassName="accent-primary" />
            <Text
              numberOfLines={1}
              className="min-w-0 shrink font-t3-medium text-xs text-update-foreground"
            >
              {props.stagedReview.isDirtyRootWorkspace
                ? gt`Review: ${{ label: props.stagedReview.label }} · Current workspace (uncommitted)`
                : props.stagedReview.branch
                  ? gt`Review: ${{ label: props.stagedReview.label }} · ${{ branch: props.stagedReview.branch }}`
                  : gt`Review: ${{ label: props.stagedReview.label }}`}
            </Text>
          </View>
          {props.onClearStagedReview ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Clear staged review`}
              disabled={props.busy}
              hitSlop={8}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClearStagedReview?.();
              }}
              className="size-6 shrink-0 items-center justify-center rounded-full active:opacity-65"
            >
              <SymbolView name="xmark" size={12} tintColorClassName="accent-primary" />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Disabled hint */}
      {props.disabledReason ? (
        <Text className="px-1 text-xs text-warning-foreground">{props.disabledReason}</Text>
      ) : null}

      {/* Single non-scrolling utility row */}
      <View className="flex-row items-center justify-between gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Discussion options: ${{ summary: modeSummaryLabel }}`}
          disabled={props.busy}
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onOpenOptions();
          }}
          className={cn(
            "min-w-0 shrink flex-row items-center gap-1.5 rounded-full bg-grouped-card px-2.5 py-1.5 active:opacity-70",
            props.busy && "opacity-50",
          )}
        >
          <SymbolView name="slider.horizontal.3" size={13} tintColorClassName="accent-icon-muted" />
          <Text
            numberOfLines={1}
            className="min-w-0 shrink font-t3-medium text-xs text-foreground-secondary"
          >
            {modeSummaryLabel}
          </Text>
          {props.t3Tools ? (
            <SymbolView
              name="wrench.and.screwdriver"
              size={12}
              tintColorClassName="accent-primary"
            />
          ) : null}
          <SymbolView name="chevron.down" size={11} tintColorClassName="accent-icon-muted" />
        </Pressable>

        {showInterruptUtility ? (
          <View className="shrink-0 flex-row items-center gap-1.5">
            <Text className="text-2xs text-foreground-muted">{gt`Queues`}</Text>
            <Text className="text-2xs text-foreground-tertiary">·</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Interrupt and send now`}
              disabled={!canTapInterrupt}
              hitSlop={6}
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setMentionTrayManualOpen(false);
                props.onSend({ interrupt: true });
              }}
              className={cn(
                "rounded-full bg-primary px-2.5 py-1 active:opacity-75",
                !canTapInterrupt && "opacity-45",
              )}
            >
              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                {gt`Send now`}
              </Text>
            </Pressable>
          </View>
        ) : showResumeUtility ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Resume`}
            disabled={props.busy}
            hitSlop={6}
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              props.onResume?.();
            }}
            className={cn(
              "shrink-0 flex-row items-center gap-1 rounded-full bg-primary px-2.5 py-1 active:opacity-75",
              props.busy && "opacity-45",
            )}
          >
            <SymbolView name="play.fill" size={10} tintColorClassName="accent-primary-foreground" />
            <Text className="font-t3-semibold text-2xs text-primary-foreground">{gt`Resume`}</Text>
          </Pressable>
        ) : showPendingApprovalUtility && props.pendingApprovalTarget ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`${{ name: props.pendingApprovalTarget.memberName }} needs approval`}
            hitSlop={6}
            onPress={() => {
              void Haptics.selectionAsync();
              if (props.pendingApprovalTarget) {
                props.onPressPendingApproval?.(props.pendingApprovalTarget);
              }
            }}
            className="max-w-[52%] shrink-0 flex-row items-center gap-1 rounded-full border border-warning-border bg-warning px-2.5 py-1 active:opacity-75"
          >
            <SymbolView
              name="exclamationmark.triangle"
              size={12}
              tintColorClassName="accent-warning-foreground"
            />
            <Text
              numberOfLines={1}
              className="shrink font-t3-semibold text-2xs text-warning-foreground"
            >
              {gt`${{ name: props.pendingApprovalTarget.memberName }} needs approval`}
            </Text>
          </Pressable>
        ) : showRunningUtility ? (
          <View className="shrink-0 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1">
            <View className="size-1.5 rounded-full bg-primary" />
            <Text className="font-t3-medium text-2xs text-primary-text">
              {props.runningProgress &&
              props.runningProgress.activeCount > 0 &&
              props.runningProgress.totalCount > 0
                ? gt`${{ active: props.runningProgress.activeCount }}/${{ total: props.runningProgress.totalCount }} replying`
                : props.runningProgress?.summarizing
                  ? gt`Summarizing…`
                  : gt`Replying…`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* In-flow @mention tray inside KeyboardStickyView so Android touches never clip */}
      {mentionTrayOpen && filteredMentionMembers.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerClassName="flex-row items-center gap-1.5 py-0.5"
        >
          {filteredMentionMembers.map((member) => (
            <Pressable
              key={`mention:${member.index}`}
              accessibilityRole="button"
              accessibilityLabel={gt`Mention ${{ name: member.name }}`}
              onPress={() => handlePickMentionMember(member.name)}
              className={cn(
                "flex-row items-center gap-1.5 rounded-full border px-2.5 py-1.5 active:opacity-70",
                discussionMemberMentionPillClasses(member.index),
              )}
            >
              {member.provider ? (
                <ProviderIcon
                  provider={member.provider.driver}
                  iconUrl={member.provider.iconUrl}
                  size={14}
                />
              ) : null}
              <Text
                className={cn(
                  "font-t3-medium text-xs",
                  discussionMemberMentionTextClass(member.index),
                )}
              >
                {member.accountTag ? `@${member.name} · ${member.accountTag}` : `@${member.name}`}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {/* Slim active leading-mention strip so color-coded targets stay visible while keeping TextInput 100% native */}
      {!mentionTrayOpen && activeMentionTargets.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerClassName="flex-row items-center gap-1.5"
        >
          {activeMentionTargets.map((member) => (
            <View
              key={`active-mention:${member.index}`}
              className={cn(
                "flex-row items-center gap-1 rounded-full border px-2 py-0.5",
                discussionMemberMentionPillClasses(member.index),
              )}
            >
              {member.provider ? (
                <ProviderIcon
                  provider={member.provider.driver}
                  iconUrl={member.provider.iconUrl}
                  size={12}
                />
              ) : null}
              <Text
                numberOfLines={1}
                className={cn(
                  "font-t3-medium text-2xs",
                  discussionMemberMentionTextClass(member.index),
                )}
              >
                {`@${member.name}`}
              </Text>
            </View>
          ))}
        </ScrollView>
      ) : null}

      {handoff?.baseRef ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-2 px-1"
        >
          {handoff.fallback || handoff.dirty || handoff.running ? (
            <SymbolView
              name="exclamationmark.triangle"
              size={12}
              tintColorClassName="accent-warning-foreground"
            />
          ) : null}
          <Text className="text-2xs text-foreground-secondary">
            {gt`Code base ${{ branch: handoff.branch ?? "HEAD" }} · ${{ commit: formatShortCommitOid(handoff.baseRef) }}`}
          </Text>
          {handoff.fallback ? (
            <Text className="text-2xs text-warning-foreground">{gt`Worktree unavailable. Using project HEAD.`}</Text>
          ) : null}
          {handoff.dirty ? (
            <Text className="text-2xs text-warning-foreground">{gt`Uncommitted changes excluded`}</Text>
          ) : null}
          {handoff.running ? (
            <Text className="text-2xs text-warning-foreground">{gt`Implementation still running`}</Text>
          ) : null}
        </ScrollView>
      ) : null}

      {/* Selected thread/discussion reference chips */}
      {(props.selectedReferences?.length ?? 0) > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerClassName="flex-row items-center gap-1.5"
        >
          {(props.selectedReferences ?? []).map((record) => {
            const label = record.title.trim() || record.label;
            return (
              <View
                key={record.contextId}
                className="max-w-52 flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-grouped-card py-1 pl-2.5 pr-1.5"
              >
                <SymbolView
                  name={
                    record.kind === "discussion" ? "bubble.left.and.bubble.right" : "text.bubble"
                  }
                  size={12}
                  tintColorClassName="accent-primary"
                />
                <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground">
                  {label}
                </Text>
                {props.onRemoveReference ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Remove ${{ label }}`}
                    hitSlop={6}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onRemoveReference?.(record.contextId);
                    }}
                    className="rounded-full p-0.5 active:opacity-60"
                  >
                    <SymbolView name="xmark" size={11} tintColorClassName="accent-icon-subtle" />
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      ) : null}

      {/* Clean 1-row input capsule */}
      <View className="flex-row items-end gap-1.5 rounded-3xl border border-composer-border bg-composer-surface px-2.5 py-1.5">
        {props.onOpenReferencePicker ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Reference threads or discussions`}
            disabled={props.busy}
            hitSlop={6}
            onPress={() => {
              void Haptics.selectionAsync();
              props.onOpenReferencePicker?.();
            }}
            className={cn(
              "mb-0.5 size-9 items-center justify-center rounded-full active:opacity-70",
              (props.selectedReferences?.length ?? 0) > 0 ? "bg-update" : "bg-transparent",
              props.busy && "opacity-45",
            )}
          >
            <SymbolView
              name="link"
              size={16}
              tintColorClassName={
                (props.selectedReferences?.length ?? 0) > 0
                  ? "accent-primary"
                  : "accent-icon-subtle"
              }
            />
          </Pressable>
        ) : null}

        {props.mentionMembers.length > 1 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Mention a member`}
            accessibilityState={{ expanded: mentionTrayOpen }}
            disabled={props.busy}
            hitSlop={6}
            onPress={handleToggleMentionTray}
            className={cn(
              "mb-0.5 size-9 items-center justify-center rounded-full active:opacity-70",
              mentionButtonActive ? "bg-update" : "bg-transparent",
              props.busy && "opacity-45",
            )}
          >
            <Text
              className={cn(
                "font-t3-semibold text-base",
                mentionButtonActive ? "text-primary-text" : "text-foreground-muted",
              )}
            >
              @
            </Text>
          </Pressable>
        ) : null}

        <TextInput
          ref={inputRef}
          autoFocus={!!handoff}
          value={props.prompt}
          onChangeText={(nextValue) => {
            if (mentionTrayManualOpen && nextValue !== props.prompt) {
              setMentionTrayManualOpen(false);
            }
            if (dismissedMentionPrompt !== null && nextValue !== dismissedMentionPrompt) {
              setDismissedMentionPrompt(null);
            }
            props.onChangePrompt(nextValue);
          }}
          placeholder={props.placeholder}
          editable={!props.busy}
          multiline
          textAlignVertical="top"
          className="max-h-32 min-h-10 flex-1 border-0 bg-transparent px-1 py-2 text-base text-foreground"
        />

        <View className="flex-row items-center gap-1.5 pb-0.5">
          {props.canStop && props.onStop ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt({ context: "verb, stops the discussion round" })`Stop`}
              disabled={props.busy}
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                props.onStop?.();
              }}
              className={cn(
                "size-9 items-center justify-center rounded-full bg-danger active:opacity-75",
                props.busy && "opacity-50",
              )}
            >
              <SymbolView
                name="stop.fill"
                size={14}
                tintColorClassName="accent-danger-foreground"
              />
            </Pressable>
          ) : null}

          {!props.canStop || hasPrompt ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                sendActionMode === "queue"
                  ? gt`Queue message`
                  : sendActionMode === "interrupt"
                    ? gt`Interrupt and send`
                    : gt`Send message`
              }
              disabled={!canTapSend}
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setMentionTrayManualOpen(false);
                props.onSend();
              }}
              className={cn(
                "size-9 items-center justify-center rounded-full active:opacity-75",
                canTapSend ? "bg-primary" : "bg-subtle-strong",
              )}
            >
              {props.busy ? (
                <AppActivityIndicator colorClassName="accent-foreground-muted" />
              ) : (
                <SymbolView
                  name={sendActionMode === "queue" ? "clock" : "arrow.up"}
                  size={17}
                  tintColorClassName={
                    canTapSend ? "accent-primary-foreground" : "accent-icon-subtle"
                  }
                />
              )}
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
