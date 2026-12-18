import type { ModelSelection, RuntimeMode, ServerConfig } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import type { RuntimeModeChoice } from "../threads/thread-settings-options";
import type { DiscussionResponseMode } from "./contracts";
import { modelDisplayLabel } from "./discussionHelpers";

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
  readonly showSummaryModelRow?: boolean;
  readonly summaryModel?: ModelSelection | null;
  readonly serverConfig?: ServerConfig | null;
  readonly canEditSummaryModel?: boolean;
  readonly onEditSummaryModel?: () => void;
  readonly onClearSummaryModel?: () => void;
  readonly busy?: boolean;
  readonly onClose: () => void;
}

const DEFAULT_FOLLOW_UP_CHOICES = [2, 3, 6] as const;

type TopLevelMode = "group" | "independent";

export function DiscussionTurnOptionsSheet(props: DiscussionTurnOptionsSheetProps) {
  const gt = useGT();
  const m = useMessages();

  const isIndependent = props.canUseMultiMemberModes && props.responseMode === "independent";
  const isOpenFloor = props.canUseMultiMemberModes && props.responseMode === "free";
  const topLevelMode: TopLevelMode = isIndependent ? "independent" : "group";
  const disabled = Boolean(props.busy);

  const followUpCounts =
    isOpenFloor &&
    props.followUps > 0 &&
    !DEFAULT_FOLLOW_UP_CHOICES.includes(
      props.followUps as (typeof DEFAULT_FOLLOW_UP_CHOICES)[number],
    )
      ? [...DEFAULT_FOLLOW_UP_CHOICES, props.followUps].sort((a, b) => a - b)
      : [...DEFAULT_FOLLOW_UP_CHOICES];

  return (
    <Sheet title={gt`Discussion options`} onClose={props.onClose} dismissDisabled={disabled}>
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
                    isLast={followUpCounts.length === 0}
                    title={gt`Off (1 reply each)`}
                    selected={!isOpenFloor}
                    disabled={disabled}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onChangeResponseMode("normal");
                    }}
                  />
                  {followUpCounts.map((count, index) => (
                    <SelectionRow
                      key={`follow-up:${count}`}
                      isLast={index === followUpCounts.length - 1}
                      title={gt`${{ count }} follow-ups`}
                      selected={isOpenFloor && props.followUps === count}
                      disabled={disabled}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onChangeFollowUps(count);
                        props.onChangeResponseMode("free");
                      }}
                    />
                  ))}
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
