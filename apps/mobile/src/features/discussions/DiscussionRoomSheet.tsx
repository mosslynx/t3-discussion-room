import {
  discussionBranchSummaries,
  discussionMemberSummaries,
  discussionRunningScopes,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import type {
  DiscussionInput,
  EnvironmentId,
  ModelSelection,
  ServerConfig,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { Sheet } from "../../components/ui/Sheet";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import type { DiscussionAudience } from "./contracts";
import {
  audienceScopeKey,
  canCreatePrivateGroup,
  formatAudienceLabel,
  modelDisplayLabel,
  providerForInstance,
  sameAudience,
  validatePrivateGroupSelection,
} from "./discussionHelpers";

export type DiscussionRoomSheetTab = "channels" | "members";

export interface DiscussionRoomSheetProps {
  readonly environmentId: EnvironmentId;
  readonly initialTab?: DiscussionRoomSheetTab;
  readonly timeline: DiscussionTimeline;
  readonly members: DiscussionInput["participants"];
  readonly activeMembers: ReadonlyArray<number>;
  readonly removedMembers: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly serverConfig: ServerConfig | null;
  readonly audience: DiscussionAudience;
  readonly runActive: boolean;
  readonly summaryModel: ModelSelection | null;
  readonly canEditModels: boolean;
  readonly canManageMembers: boolean;
  readonly memberManageDisabledReason: string | null;
  readonly canEditSummaryModel: boolean;
  readonly mutating: boolean;
  readonly onSelectAudience: (audience: DiscussionAudience) => void;
  readonly onEditMemberModel: (memberIndex: number) => void;
  readonly onAddMember: () => void;
  readonly onRemoveMember: (memberIndex: number) => void;
  readonly onRestoreMember: (memberIndex: number) => void;
  readonly onEditSummaryModel: () => void;
  readonly onClearSummaryModel: () => void;
  readonly onClose: () => void;
}

export function DiscussionRoomSheet(props: DiscussionRoomSheetProps) {
  const gt = useGT();
  const bottomInset = useSheetContentBottomInset();
  const [tab, setTab] = useState<DiscussionRoomSheetTab>(props.initialTab ?? "channels");
  const [trackedInitialTab, setTrackedInitialTab] = useState(props.initialTab);
  if (props.initialTab !== trackedInitialTab) {
    setTrackedInitialTab(props.initialTab);
    if (props.initialTab !== undefined) {
      setTab(props.initialTab);
    }
  }
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupDraft, setGroupDraft] = useState<ReadonlyArray<number>>([]);

  const runningScopes = discussionRunningScopes(
    props.timeline,
    props.members.length,
    props.runActive,
  );
  const branches = discussionBranchSummaries(props.timeline, props.members.length);
  const memberSummaries = discussionMemberSummaries(
    props.timeline,
    props.members,
    props.selections,
    props.environmentId,
    props.runActive,
  );
  const removedSet = new Set(props.removedMembers);
  const groupBranches = branches.filter((branch) => branch.audience.length > 1);

  const privateCountByMember = new Map<number, number>();
  for (const branch of branches) {
    if (branch.audience.length === 1) {
      privateCountByMember.set(branch.audience[0]!, branch.count);
    }
  }

  const canCreateGroup = canCreatePrivateGroup(props.activeMembers.length, props.members.length);
  const groupValidation = validatePrivateGroupSelection({
    selected: groupDraft,
    activeMembers: props.activeMembers,
    totalMemberCount: props.members.length,
  });

  const toggleGroupDraftMember = (index: number) => {
    void Haptics.selectionAsync();
    setGroupDraft((previous) =>
      previous.includes(index) ? previous.filter((item) => item !== index) : [...previous, index],
    );
  };

  const openCreatedGroup = () => {
    const validated = validatePrivateGroupSelection({
      selected: groupDraft,
      activeMembers: props.activeMembers,
      totalMemberCount: props.members.length,
    });
    if (!validated.valid) return;
    setCreatingGroup(false);
    setGroupDraft([]);
    props.onSelectAudience(validated.audience);
    props.onClose();
  };

  const statusTextFor = (status: (typeof memberSummaries)[number]["status"]) => {
    switch (status) {
      case "running":
        return gt`Running`;
      case "failed":
        return gt`Failed`;
      case "completed":
        return gt`Replied`;
      case "idle":
        return gt`Idle`;
    }
  };

  return (
    <Sheet title={gt`Room`} onClose={props.onClose} dismissDisabled={props.mutating}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: bottomInset + 20,
          gap: 16,
        }}
      >
        <SegmentedControl
          size="compact"
          role="tab"
          selected={tab}
          onSelect={(next) => {
            void Haptics.selectionAsync();
            setTab(next);
          }}
          options={[
            { value: "channels", label: gt`Channels` },
            { value: "members", label: gt`Members (${{ count: props.activeMembers.length }})` },
          ]}
        />

        {tab === "channels" ? (
          <View className="gap-4">
            <ListSection title={gt`Main room`}>
              <SelectionRow
                isFirst
                isLast
                icon="bubble.left.and.bubble.right"
                title={gt`Main room`}
                subtitle={
                  runningScopes.has("public")
                    ? gt`Active now`
                    : gt`${{ count: props.activeMembers.length }} active members`
                }
                selected={props.audience === null}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onSelectAudience(null);
                  props.onClose();
                }}
              />
            </ListSection>

            <ListSection title={gt`Private chats`}>
              {props.members.map((member, index) => {
                const isRemoved = removedSet.has(index);
                const privateCount = privateCountByMember.get(index) ?? 0;
                if (isRemoved && privateCount === 0) return null;
                const memberAudience = [index];
                const scopeKey = audienceScopeKey(memberAudience);
                const isRunning = runningScopes.has(scopeKey);
                const provider = providerForInstance(props.serverConfig, member.instanceId);
                const subtitleParts = [
                  isRemoved ? gt`Removed` : null,
                  isRunning ? gt`Replying…` : null,
                  privateCount > 0 ? gt`${{ count: privateCount }} turns` : null,
                ].filter((part): part is string => Boolean(part));

                return (
                  <SelectionRow
                    key={`private:${member.instanceId}:${member.name}`}
                    leading={
                      provider ? (
                        <ProviderIcon
                          provider={provider.driver}
                          iconUrl={provider.iconUrl}
                          size={20}
                        />
                      ) : (
                        <SymbolView name="robot" size={20} tintColorClassName="accent-icon-muted" />
                      )
                    }
                    title={member.name}
                    subtitle={subtitleParts.length > 0 ? subtitleParts.join(" · ") : undefined}
                    selected={sameAudience(props.audience, memberAudience)}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectAudience(memberAudience);
                      props.onClose();
                    }}
                  />
                );
              })}
            </ListSection>

            <ListSection title={gt`Group channels`}>
              {groupBranches.map((branch, idx) => {
                const scopeKey = audienceScopeKey(branch.audience);
                const label = formatAudienceLabel(branch.audience, props.members, gt`Main room`);
                const isRunning = runningScopes.has(scopeKey);
                return (
                  <SelectionRow
                    key={scopeKey}
                    isFirst={idx === 0}
                    icon="person.2"
                    title={label}
                    subtitle={isRunning ? gt`Replying…` : gt`${{ count: branch.count }} turns`}
                    selected={sameAudience(props.audience, branch.audience)}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectAudience(branch.audience);
                      props.onClose();
                    }}
                  />
                );
              })}

              {canCreateGroup ? (
                creatingGroup ? (
                  <View className="gap-2 bg-grouped-card px-4 py-3">
                    <Text className="font-t3-medium text-xs text-foreground-muted">
                      <T>Select 2 or more active members (fewer than the full room):</T>
                    </Text>
                    <View className="gap-1.5">
                      {props.activeMembers.map((memberIndex) => {
                        const member = props.members[memberIndex];
                        if (!member) return null;
                        const checked = groupDraft.includes(memberIndex);
                        return (
                          <Pressable
                            key={`group-pick:${memberIndex}`}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked }}
                            onPress={() => toggleGroupDraftMember(memberIndex)}
                            className={cn(
                              "flex-row items-center gap-2.5 rounded-xl border px-3 py-2 active:opacity-75",
                              checked ? "border-primary bg-update" : "border-border-subtle bg-card",
                            )}
                          >
                            <SymbolView
                              name={checked ? "checkmark.circle.fill" : "circle"}
                              size={18}
                              tintColorClassName={checked ? "accent-primary" : "accent-icon-muted"}
                            />
                            <Text className="font-t3-medium text-sm text-foreground">
                              {member.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    {!groupValidation.valid && groupValidation.reason === "matches-full-roster" ? (
                      <Text className="text-xs text-warning-foreground">
                        <T>Select fewer than all members, or use the Main room instead.</T>
                      </Text>
                    ) : !groupValidation.valid && groupDraft.length > 0 ? (
                      <Text className="text-xs text-foreground-muted">
                        <T>Select at least 2 active members.</T>
                      </Text>
                    ) : null}
                    <View className="flex-row items-center gap-2 pt-1">
                      <Button
                        tone="primary"
                        size="compact"
                        label={gt`Open channel`}
                        disabled={!groupValidation.valid}
                        onPress={openCreatedGroup}
                      />
                      <Button
                        tone="secondary"
                        size="compact"
                        label={gt`Cancel`}
                        onPress={() => {
                          setCreatingGroup(false);
                          setGroupDraft([]);
                        }}
                      />
                    </View>
                  </View>
                ) : (
                  <ListActionRow
                    icon="plus"
                    label={gt`New group channel`}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setGroupDraft([]);
                      setCreatingGroup(true);
                    }}
                  />
                )
              ) : (
                <View className="bg-grouped-card px-4 py-3">
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      Private group channels need at least 3 members in the room so they stay
                      separate from the Main room.
                    </T>
                  </Text>
                </View>
              )}
            </ListSection>
          </View>
        ) : (
          <View className="gap-4">
            <ListSection
              title={gt`Active members`}
              footer={props.memberManageDisabledReason ?? undefined}
            >
              {props.activeMembers.map((memberIndex) => {
                const summary = memberSummaries[memberIndex];
                if (!summary) return null;
                const provider = providerForInstance(props.serverConfig, summary.instanceId);
                const modelLabel = modelDisplayLabel(props.serverConfig, {
                  instanceId: summary.instanceId,
                  model: summary.model,
                  options: summary.options,
                });
                const canRemove =
                  props.canManageMembers && props.activeMembers.length > 1 && !props.mutating;

                return (
                  <View
                    key={`active-member:${memberIndex}`}
                    className="flex-row items-center gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
                  >
                    <Pressable
                      accessibilityRole="button"
                      disabled={!props.canEditModels}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onEditMemberModel(memberIndex);
                      }}
                      className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
                    >
                      <View className="size-7 items-center justify-center rounded-full bg-card">
                        {provider ? (
                          <ProviderIcon
                            provider={provider.driver}
                            iconUrl={provider.iconUrl}
                            size={18}
                          />
                        ) : (
                          <SymbolView
                            name="robot"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                          />
                        )}
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-center gap-1.5">
                          <Text
                            numberOfLines={1}
                            className="shrink font-t3-medium text-base text-foreground"
                          >
                            {summary.name}
                          </Text>
                          <Text
                            className={cn(
                              "text-3xs font-t3-medium",
                              summary.status === "running"
                                ? "text-primary-text"
                                : summary.status === "failed"
                                  ? "text-danger-foreground"
                                  : "text-foreground-muted",
                            )}
                          >
                            {statusTextFor(summary.status)}
                          </Text>
                        </View>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {modelLabel}
                        </Text>
                      </View>
                      {props.canEditModels ? (
                        <SymbolView
                          name="chevron.right"
                          size={14}
                          tintColorClassName="accent-chevron"
                        />
                      ) : null}
                    </Pressable>

                    {canRemove ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Remove ${{ name: summary.name }}`}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onRemoveMember(memberIndex);
                        }}
                        hitSlop={8}
                        className="size-8 items-center justify-center rounded-full active:opacity-60"
                      >
                        <SymbolView
                          name="xmark.circle"
                          size={18}
                          tintColorClassName="accent-icon-muted"
                        />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}

              {props.canManageMembers ? (
                <ListActionRow
                  icon="person.badge.plus"
                  label={gt`Add member`}
                  disabled={props.mutating}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onAddMember();
                  }}
                />
              ) : null}
            </ListSection>

            {props.removedMembers.length > 0 ? (
              <ListSection title={gt`Removed`}>
                {props.removedMembers.map((memberIndex) => {
                  const member = props.members[memberIndex];
                  if (!member) return null;
                  const provider = providerForInstance(props.serverConfig, member.instanceId);
                  return (
                    <View
                      key={`removed-member:${memberIndex}`}
                      className="flex-row items-center justify-between gap-3 border-b border-border-subtle bg-grouped-card px-4 py-3"
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-3">
                        {provider ? (
                          <ProviderIcon
                            provider={provider.driver}
                            iconUrl={provider.iconUrl}
                            size={18}
                          />
                        ) : (
                          <SymbolView
                            name="robot"
                            size={18}
                            tintColorClassName="accent-icon-subtle"
                          />
                        )}
                        <View className="min-w-0 flex-1">
                          <Text
                            numberOfLines={1}
                            className="font-t3-medium text-sm text-foreground-muted"
                          >
                            {member.name}
                          </Text>
                          <Text numberOfLines={1} className="text-xs text-foreground-tertiary">
                            {modelDisplayLabel(props.serverConfig, member)}
                          </Text>
                        </View>
                      </View>
                      <Button
                        tone="secondary"
                        size="compact"
                        label={gt`Restore`}
                        disabled={!props.canManageMembers || props.mutating}
                        onPress={() => props.onRestoreMember(memberIndex)}
                      />
                    </View>
                  );
                })}
              </ListSection>
            ) : null}

            <ListSection
              title={gt`Summary model`}
              footer={gt`Used when summarizing rounds automatically or on demand.`}
            >
              <ListActionRow
                icon="doc.text"
                label={
                  props.summaryModel
                    ? modelDisplayLabel(props.serverConfig, props.summaryModel)
                    : gt`Automatic`
                }
                description={
                  props.summaryModel
                    ? gt`Dedicated summary model`
                    : gt`Uses the latest active speaker in each round`
                }
                disabled={!props.canEditSummaryModel || props.mutating}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onEditSummaryModel();
                }}
              />
              {props.summaryModel && props.canEditSummaryModel ? (
                <ListActionRow
                  icon="arrow.uturn.backward"
                  label={gt`Reset to automatic`}
                  disabled={props.mutating}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    props.onClearSummaryModel();
                  }}
                />
              ) : null}
            </ListSection>
          </View>
        )}
      </ScrollView>
    </Sheet>
  );
}
