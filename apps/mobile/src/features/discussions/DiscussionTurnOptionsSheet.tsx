import {
  DISCUSSION_FOLLOW_UP_PRESETS,
  clampDiscussionFollowUps,
  isDiscussionFollowUpPreset,
  parseDiscussionFollowUpsInput,
} from "@t3tools/client-runtime/discussion";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import { MAX_DISCUSSION_FOLLOW_UPS, MIN_DISCUSSION_FOLLOW_UPS } from "@t3tools/contracts/workflow";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import type { RuntimeModeChoice } from "../threads/thread-settings-options";
import type { DiscussionResponseMode } from "./contracts";
import { modelDisplayLabel, nextCustomFollowUpsDraft } from "./discussionHelpers";

export interface DiscussionTurnOptionsSheetProps {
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
  readonly t3Tools?: boolean | undefined;
  readonly onChangeT3Tools?: ((enabled: boolean) => void) | undefined;
  readonly aiFollowUpInherit?: boolean | undefined;
  readonly onChangeAiFollowUpInherit?:
    | ((enabled: boolean, committedFollowUps?: number) => void)
    | undefined;
  readonly showSummaryModelRow?: boolean;
  readonly summaryModel?: ModelSelection | null;
  readonly serverConfig?: ServerConfig | null;
  readonly canEditSummaryModel?: boolean;
  readonly onEditSummaryModel?: () => void;
  readonly onClearSummaryModel?: () => void;
  readonly busy?: boolean;
  readonly onClose: (committedFollowUps?: number) => void;
}

type TopLevelMode = "group" | "independent";

export function DiscussionTurnOptionsSheet(props: DiscussionTurnOptionsSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const [customDraft, setCustomDraft] = useState<string | null>(null);

  const isIndependent = props.canUseMultiMemberModes && props.responseMode === "independent";
  const isOpenFloor = props.canUseMultiMemberModes && props.responseMode === "free";
  const topLevelMode: TopLevelMode = isIndependent ? "independent" : "group";
  const disabled = Boolean(props.busy);

  const canonicalFollowUps = clampDiscussionFollowUps(props.followUps);
  const customInputValue = customDraft ?? String(canonicalFollowUps);
  const effectiveFollowUps = parseDiscussionFollowUpsInput(customInputValue) ?? canonicalFollowUps;
  const isCustomSelected = isOpenFloor && !isDiscussionFollowUpPreset(canonicalFollowUps);
  const customRangeLabel = gt`${{ min: MIN_DISCUSSION_FOLLOW_UPS }} to ${{ max: MAX_DISCUSSION_FOLLOW_UPS }} rounds`;
  const customPlaceholder = gt`${{ min: MIN_DISCUSSION_FOLLOW_UPS }}-${{ max: MAX_DISCUSSION_FOLLOW_UPS }}`;

  const applyFollowUps = (count: number) => {
    props.onChangeFollowUps(clampDiscussionFollowUps(count));
    props.onChangeResponseMode("free");
  };

  const commitCustomDraft = (raw: string) => {
    const parsed = parseDiscussionFollowUpsInput(raw);
    setCustomDraft(null);
    if (parsed !== null) {
      applyFollowUps(parsed);
    }
  };

  const handleClose = () => {
    let committedFollowUps: number | undefined;
    if (customDraft !== null) {
      const parsed = parseDiscussionFollowUpsInput(customDraft);
      setCustomDraft(null);
      if (parsed !== null) {
        applyFollowUps(parsed);
        committedFollowUps = parsed;
      }
    }
    props.onClose(committedFollowUps);
  };

  const canDecrement = !disabled && effectiveFollowUps > MIN_DISCUSSION_FOLLOW_UPS;
  const canIncrement = !disabled && effectiveFollowUps < MAX_DISCUSSION_FOLLOW_UPS;

  return (
    <Sheet title={gt`Discussion options`} onClose={handleClose} dismissDisabled={disabled}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          gap: 16,
        }}
      >
        {props.canUseMultiMemberModes ? (
          <View className="gap-4">
            <SegmentedControl
              size="compact"
              role="button"
              selected={topLevelMode}
              onSelect={(next) => {
                if (disabled || next === topLevelMode) return;
                void Haptics.selectionAsync();
                setCustomDraft(null);
                props.onChangeResponseMode(next === "independent" ? "independent" : "free");
              }}
              options={[
                { value: "group", label: gt`Group discussion` },
                { value: "independent", label: gt`Independent answers` },
              ]}
            />

            {!isIndependent ? (
              <>
                <ListSection title={gt`Follow-up rounds`}>
                  <SelectionRow
                    isFirst
                    isLast={false}
                    title={gt`Off (1 reply each)`}
                    selected={!isOpenFloor}
                    disabled={disabled}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setCustomDraft(null);
                      props.onChangeResponseMode("normal");
                    }}
                  />
                  {DISCUSSION_FOLLOW_UP_PRESETS.map((count) => (
                    <SelectionRow
                      key={`follow-up:${count}`}
                      isLast={false}
                      title={gt`${{ count }} follow-ups`}
                      selected={isOpenFloor && canonicalFollowUps === count}
                      disabled={disabled}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setCustomDraft(null);
                        applyFollowUps(count);
                      }}
                    />
                  ))}
                  <View
                    className={cn(
                      "min-h-14 flex-row items-center justify-between gap-3 bg-grouped-card px-4 py-3",
                      Platform.OS === "android" && "border-t border-border-subtle",
                      disabled && "opacity-45",
                    )}
                  >
                    <View className="min-w-0 flex-1 gap-0.5">
                      <View className="flex-row items-center gap-1.5">
                        <Text
                          className="font-t3-medium text-base text-foreground"
                          numberOfLines={1}
                        >
                          {gt({ context: "discussion follow-up count option" })`Custom`}
                        </Text>
                        {isCustomSelected ? (
                          <SymbolView
                            name="checkmark"
                            size={15}
                            tintColorClassName={
                              Platform.OS === "android" ? "accent-focus" : "accent-icon"
                            }
                          />
                        ) : null}
                      </View>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {customRangeLabel}
                      </Text>
                    </View>
                    <View className="shrink-0 flex-row items-center gap-2">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Decrease follow-up rounds`}
                        disabled={!canDecrement}
                        hitSlop={6}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setCustomDraft(null);
                          applyFollowUps(effectiveFollowUps - 1);
                        }}
                        className={cn(
                          "size-9 items-center justify-center rounded-full border border-border bg-secondary active:opacity-70",
                          !canDecrement && "opacity-40",
                        )}
                      >
                        <SymbolView name="minus" size={15} tintColorClassName="accent-foreground" />
                      </Pressable>
                      <TextInput
                        value={customInputValue}
                        keyboardType="number-pad"
                        returnKeyType="done"
                        maxLength={4}
                        selectTextOnFocus
                        editable={!disabled}
                        placeholder={customPlaceholder}
                        accessibilityLabel={gt`Custom follow-up rounds`}
                        onChangeText={(raw) => {
                          const nextDraft = nextCustomFollowUpsDraft(raw);
                          if (nextDraft === null) return;
                          if (customDraft === null && nextDraft === String(canonicalFollowUps)) {
                            return;
                          }
                          setCustomDraft(nextDraft);
                          const parsed = parseDiscussionFollowUpsInput(nextDraft, { clamp: false });
                          if (parsed !== null) {
                            applyFollowUps(parsed);
                          }
                        }}
                        onBlur={() => {
                          if (customDraft !== null) {
                            commitCustomDraft(customDraft);
                          }
                        }}
                        onSubmitEditing={() => {
                          commitCustomDraft(customDraft ?? String(canonicalFollowUps));
                        }}
                        className="min-h-9 w-14 rounded-xl px-2 py-1.5 text-center font-mono text-sm tabular-nums"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Increase follow-up rounds`}
                        disabled={!canIncrement}
                        hitSlop={6}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setCustomDraft(null);
                          applyFollowUps(effectiveFollowUps + 1);
                        }}
                        className={cn(
                          "size-9 items-center justify-center rounded-full border border-border bg-secondary active:opacity-70",
                          !canIncrement && "opacity-40",
                        )}
                      >
                        <SymbolView name="plus" size={15} tintColorClassName="accent-foreground" />
                      </Pressable>
                    </View>
                  </View>
                </ListSection>

                <ListSection>
                  <ListToggleRow
                    icon="doc.text"
                    label={gt`Auto-summarize`}
                    description={
                      isOpenFloor
                        ? gt`Summarize each round automatically when replies finish.`
                        : gt`Available when follow-up rounds are enabled.`
                    }
                    value={isOpenFloor ? props.autoSummarize : false}
                    disabled={disabled || !isOpenFloor}
                    onValueChange={(enabled) => {
                      void Haptics.selectionAsync();
                      props.onChangeAutoSummarize(enabled);
                    }}
                  />
                  {props.onChangeAiFollowUpInherit ? (
                    <ListToggleRow
                      icon="robot"
                      label={gt`AI dispatches use this config`}
                      description={gt`Apply this follow-up and summary setting when AI dispatches stage reviews.`}
                      value={Boolean(props.aiFollowUpInherit)}
                      disabled={disabled}
                      onValueChange={(enabled) => {
                        void Haptics.selectionAsync();
                        let committedFollowUps: number | undefined;
                        if (customDraft !== null) {
                          const parsed = parseDiscussionFollowUpsInput(customDraft);
                          setCustomDraft(null);
                          if (parsed !== null) {
                            applyFollowUps(parsed);
                            committedFollowUps = parsed;
                          }
                        }
                        props.onChangeAiFollowUpInherit?.(enabled, committedFollowUps);
                      }}
                    />
                  ) : null}
                </ListSection>
              </>
            ) : props.priorRoundCount > 0 ? (
              <ListSection>
                <ListToggleRow
                  icon="clock"
                  label={gt`Include prior rounds (${{ count: props.priorRoundCount }})`}
                  description={gt`Share earlier main-room rounds with each member.`}
                  value={props.includeHistory}
                  disabled={disabled}
                  onValueChange={(enabled) => {
                    void Haptics.selectionAsync();
                    props.onChangeIncludeHistory(enabled);
                  }}
                />
              </ListSection>
            ) : (
              <Text textRole="footnote" className="px-2 text-foreground-muted">
                {gt`Each member replies independently without seeing other answers.`}
              </Text>
            )}
          </View>
        ) : null}

        {props.onChangeT3Tools ? (
          <ListSection>
            <ListToggleRow
              icon="wrench.and.screwdriver"
              label={gt`T3 tools`}
              description={gt`Allow members to use T3 thread and orchestration tools in this round.`}
              value={Boolean(props.t3Tools)}
              disabled={disabled}
              onValueChange={(enabled) => {
                void Haptics.selectionAsync();
                props.onChangeT3Tools?.(enabled);
              }}
            />
          </ListSection>
        ) : null}

        {props.runtimeModeChoices.length > 0 ? (
          <ListSection title={gt`Permission mode`}>
            {props.runtimeModeChoices.map((choice, index) => {
              const choiceDisabled = disabled || choice.disabledReason !== undefined;
              return (
                <SelectionRow
                  key={choice.mode}
                  isFirst={index === 0}
                  isLast={index === props.runtimeModeChoices.length - 1}
                  title={m(choice.label)}
                  subtitle={choice.disabledReason ?? m(choice.description)}
                  selected={props.runtimeMode === choice.mode}
                  disabled={choiceDisabled}
                  onPress={() => {
                    if (choiceDisabled) return;
                    void Haptics.selectionAsync();
                    props.onChangeRuntimeMode(choice.mode);
                  }}
                />
              );
            })}
          </ListSection>
        ) : null}

        {props.showSummaryModelRow ? (
          <ListSection
            title={gt`Round summary model`}
            footer={gt`Used when summarizing rounds automatically or on demand.`}
          >
            <ListActionRow
              icon="doc.text"
              label={
                props.summaryModel
                  ? modelDisplayLabel(props.serverConfig ?? null, props.summaryModel)
                  : gt`Automatic`
              }
              description={
                props.summaryModel
                  ? gt`Dedicated summary model`
                  : gt`Uses the latest active speaker in each round`
              }
              disabled={
                disabled || props.canEditSummaryModel === false || !props.onEditSummaryModel
              }
              onPress={() => {
                void Haptics.selectionAsync();
                props.onEditSummaryModel?.();
              }}
            />
            {props.summaryModel &&
            props.canEditSummaryModel !== false &&
            props.onClearSummaryModel ? (
              <ListActionRow
                icon="arrow.uturn.backward"
                label={gt`Reset to automatic`}
                disabled={disabled}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onClearSummaryModel?.();
                }}
              />
            ) : null}
          </ListSection>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
