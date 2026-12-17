import {
  discussionQueuedSummary,
  discussionSendActionMode,
  formatDiscussionQueuedScope,
} from "@t3tools/client-runtime/discussion";
import type { DiscussionMessage, RuntimeMode } from "@t3tools/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import type { RuntimeModeChoice } from "../threads/thread-settings-options";
import type { DiscussionResponseMode } from "./contracts";
import { insertMemberMention } from "./discussionHelpers";

export interface DiscussionComposerProps {
  readonly prompt: string;
  readonly onChangePrompt: (value: string) => void;
  readonly placeholder: string;
  readonly responseMode: DiscussionResponseMode;
  readonly onChangeResponseMode: (mode: DiscussionResponseMode) => void;
  readonly canUseMultiMemberModes: boolean;
  readonly followUps: number;
  readonly onChangeFollowUps: (count: number) => void;
  readonly autoSummarize: boolean;
  readonly onChangeAutoSummarize: (enabled: boolean) => void;
  readonly includeHistory: boolean;
  readonly onChangeIncludeHistory: (enabled: boolean) => void;
  readonly priorRoundCount: number;
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModeChoices: ReadonlyArray<RuntimeModeChoice>;
  readonly onChangeRuntimeMode: (mode: RuntimeMode) => void;
  readonly mentionMembers: ReadonlyArray<{ readonly index: number; readonly name: string }>;
  readonly allMembers: ReadonlyArray<{ readonly name: string }>;
  readonly queuedMessage: DiscussionMessage | null;
  readonly canMutateQueue?: boolean;
  readonly queueDisabledReason?: string | null;
  readonly onSendQueuedNow?: () => void;
  readonly onCancelQueued?: () => void;
  readonly canStop: boolean;
  readonly onStop?: () => void;
  readonly busy: boolean;
  readonly disabledReason: string | null;
  readonly onSend: (options?: { readonly interrupt?: boolean }) => void;
  readonly bottomInset: number;
}

const FOLLOW_UP_CHOICES = [2, 3, 6] as const;

export function DiscussionComposer(props: DiscussionComposerProps) {
  const gt = useGT();
  const m = useMessages();

  const hasPrompt = props.prompt.trim().length > 0;
  const hasQueued = props.queuedMessage !== null;
  const sendActionMode = discussionSendActionMode({
    canStop: props.canStop,
    hasQueued,
    interruptRequested: false,
  });

  const isIndependent = props.canUseMultiMemberModes && props.responseMode === "independent";
  const isOpenFloor = props.canUseMultiMemberModes && props.responseMode === "free";

  const followUpLabel = isOpenFloor
    ? gt`Follow-ups: ${{ count: props.followUps }}`
    : gt`Follow-ups: Off`;

  const followUpMenuActions: MenuAction[] = [
    {
      id: "off",
      title: gt`Off (1 reply each)`,
      state: !isOpenFloor ? "on" : "off",
    },
    ...FOLLOW_UP_CHOICES.map((count) => ({
      id: String(count),
      title: gt`${{ count }} follow-ups`,
      state: isOpenFloor && props.followUps === count ? ("on" as const) : ("off" as const),
    })),
  ];

  const activeRuntimeChoice =
    props.runtimeModeChoices.find((choice) => choice.mode === props.runtimeMode) ??
    props.runtimeModeChoices[0];
  const runtimeModeLabel = activeRuntimeChoice ? m(activeRuntimeChoice.label) : gt`Supervised`;

  const runtimeModeMenuActions: MenuAction[] = props.runtimeModeChoices.map((choice) => ({
    id: choice.mode,
    title: m(choice.label),
    ...(choice.disabledReason ? { subtitle: choice.disabledReason } : {}),
    state: props.runtimeMode === choice.mode ? "on" : "off",
    ...(choice.disabledReason ? { attributes: { disabled: true } } : {}),
  }));

  const queueButtonsDisabled = props.busy || props.canMutateQueue === false;
  const canTapSend =
    hasPrompt &&
    !props.busy &&
    props.disabledReason === null &&
    sendActionMode !== "blocked-by-queue";

  return (
    <View
      className="gap-2 border-t border-border-subtle bg-composer-panel px-3 pt-2"
      style={{ paddingBottom: Math.max(props.bottomInset, 10) }}
    >
      {/* Queued message banner */}
      {props.queuedMessage ? (
        <View className="gap-2 rounded-2xl border border-border bg-card px-3 py-2.5">
          <View className="flex-row items-center gap-2">
            <SymbolView name="clock" size={14} tintColorClassName="accent-primary" />
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 font-t3-medium text-xs text-foreground"
            >
              {formatDiscussionQueuedScope(props.queuedMessage, props.allMembers, m)}
            </Text>
          </View>
          <Text numberOfLines={2} className="text-xs text-foreground-muted">
            {discussionQueuedSummary(props.queuedMessage, m)}
          </Text>
          <View className="flex-row items-center gap-2">
            {props.onSendQueuedNow ? (
              <Button
                tone="primary"
                size="compact"
                label={gt`Send now`}
                disabled={queueButtonsDisabled}
                onPress={props.onSendQueuedNow}
              />
            ) : null}
            {props.onCancelQueued ? (
              <Button
                tone="secondary"
                size="compact"
                label={gt`Cancel`}
                disabled={queueButtonsDisabled}
                onPress={props.onCancelQueued}
              />
            ) : null}
          </View>
          {props.canMutateQueue === false && props.queueDisabledReason ? (
            <Text className="text-xs text-warning-foreground">{props.queueDisabledReason}</Text>
          ) : null}
        </View>
      ) : null}

      {/* Disabled hint */}
      {props.disabledReason ? (
        <Text className="px-1 text-xs text-warning-foreground">{props.disabledReason}</Text>
      ) : null}

      {/* Mode, follow-ups, runtimeMode & @member controls */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="flex-row items-center gap-1.5"
      >
        {props.canUseMultiMemberModes ? (
          <>
            <Chip
              size="small"
              selected={!isIndependent}
              label={gt`Group discussion`}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onChangeResponseMode("free");
              }}
            />
            <Chip
              size="small"
              selected={isIndependent}
              label={gt`Independent answers`}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onChangeResponseMode("independent");
              }}
            />
            {!isIndependent ? (
              <Menu
                title={gt`Follow-up rounds`}
                actions={followUpMenuActions}
                accessibilityLabel={followUpLabel}
                onPressAction={({ nativeEvent }) => {
                  void Haptics.selectionAsync();
                  if (nativeEvent.event === "off") {
                    props.onChangeResponseMode("normal");
                  } else {
                    const count = Number(nativeEvent.event);
                    if (Number.isInteger(count) && count > 0) {
                      props.onChangeFollowUps(count);
                      props.onChangeResponseMode("free");
                    }
                  }
                }}
              >
                <Chip
                  size="small"
                  selected={isOpenFloor}
                  label={followUpLabel}
                  trailingIcon="chevron.down"
                />
              </Menu>
            ) : null}
            {isOpenFloor ? (
              <Chip
                size="small"
                selected={props.autoSummarize}
                icon="doc.text"
                label={gt`Auto-summarize`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onChangeAutoSummarize(!props.autoSummarize);
                }}
              />
            ) : null}
            {isIndependent && props.priorRoundCount > 0 ? (
              <Chip
                size="small"
                selected={props.includeHistory}
                label={gt`History (${{ count: props.priorRoundCount }})`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onChangeIncludeHistory(!props.includeHistory);
                }}
              />
            ) : null}
          </>
        ) : null}

        {props.runtimeModeChoices.length > 0 ? (
          <Menu
            title={gt`Permission mode`}
            actions={runtimeModeMenuActions}
            accessibilityLabel={runtimeModeLabel}
            onPressAction={({ nativeEvent }) => {
              const picked = props.runtimeModeChoices.find(
                (choice) => choice.mode === nativeEvent.event,
              );
              if (!picked || picked.disabledReason !== undefined) return;
              void Haptics.selectionAsync();
              props.onChangeRuntimeMode(picked.mode);
            }}
          >
            <Chip
              size="small"
              icon="exclamationmark.shield"
              label={runtimeModeLabel}
              trailingIcon="chevron.down"
            />
          </Menu>
        ) : null}

        {props.mentionMembers.length > 1
          ? props.mentionMembers.map((member) => (
              <Chip
                key={`mention:${member.index}`}
                size="small"
                label={`@${member.name}`}
                accessibilityLabel={gt`Mention ${{ name: member.name }}`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onChangePrompt(insertMemberMention(props.prompt, member.name));
                }}
              />
            ))
          : null}
      </ScrollView>

      {/* Input bar + send/stop/queue buttons */}
      <View className="flex-row items-end gap-2 rounded-3xl border border-composer-border bg-composer-surface px-3 py-1.5">
        <TextInput
          value={props.prompt}
          onChangeText={props.onChangePrompt}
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
