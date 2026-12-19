import { useAtomValue } from "@effect/atom-react";
import {
  discussionBranchSummaries,
  discussionMemberSummaries,
  discussionOutlineTurns,
  discussionPlainSummary,
  discussionRunningScopes,
  discussionTurnTimestamp,
  type DiscussionLinkableImplementation,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  DiscussionInput,
  EnvironmentId,
  ModelSelection,
  ServerConfig,
  ThreadId,
  WorkflowStep,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT } from "gt-react-native";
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
import { environmentThreadDetails } from "../../state/threads";
import type { DiscussionAudience } from "./contracts";
import {
  audienceScopeKey,
  canCreatePrivateGroup,
  formatAudienceLabel,
  formatDiscussionImplementationLabel,
  isDiscussionImplementationReviewed,
  modelDisplayLabel,
  providerForInstance,
  resolveDiscussionImplementationInheritanceMode,
  sameAudience,
  validatePrivateGroupSelection,
} from "./discussionHelpers";

const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-discussion-room-sheet:empty-thread-structure"),
);

function DiscussionRoomSheetImplementationRow(props: {
  readonly environmentId: EnvironmentId;
  readonly impl: DiscussionLinkableImplementation;
  readonly isLast: boolean;
  readonly members: DiscussionInput["participants"];
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly fallbackImplLabel: string;
  readonly runActive: boolean;
  readonly canStageReview: boolean | undefined;
  readonly canReopenForReview: boolean | undefined;
  readonly onOpenImplementation: ((threadId: ThreadId) => void) | undefined;
  readonly onReviewImplementation: ((impl: DiscussionLinkableImplementation) => void) | undefined;
  readonly onRemoveImplementation: ((impl: DiscussionLinkableImplementation) => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { impl, isLast } = props;
  const shouldObserveForkTransfer =
    impl.status !== "unavailable" && impl.link.inheritedFrom?.mode === "native_fork";
  const quietThread = useAtomValue(
    shouldObserveForkTransfer
      ? environmentThreadDetails.quietThreadAtom(
          scopeThreadRef(props.environmentId, impl.link.threadId),
        )
      : EMPTY_THREAD_STRUCTURE_ATOM,
  );
  const resolvedInheritanceMode = resolveDiscussionImplementationInheritanceMode({
    inheritedFrom: impl.link.inheritedFrom,
    threadId: impl.link.threadId,
    contextTransfers: quietThread?.projection.contextTransfers,
  });
  const implLabel = formatDiscussionImplementationLabel(
    impl,
    props.members,
    props.fallbackImplLabel,
  );
  const rowTitle = impl.thread?.title?.trim() || implLabel;
  const reviewed = impl.status === "ready" && isDiscussionImplementationReviewed(impl, props.steps);
  const statusLabel =
    impl.status === "needs_approval"
      ? gt`Needs approval`
      : impl.status === "implementing"
        ? gt`Implementing…`
        : impl.status === "failed"
          ? gt`Failed`
          : impl.status === "unavailable"
            ? gt`Unavailable`
            : reviewed
              ? gt`Reviewed`
              : gt`Ready`;
  const branchLabel = impl.thread?.branch?.trim() || null;
  const subtitleParts = [
    statusLabel,
    branchLabel,
    rowTitle !== implLabel ? implLabel : null,
  ].filter((entry): entry is string => Boolean(entry));
  const inheritedBadgeLabel =
    resolvedInheritanceMode === "native_fork"
      ? gt({
          context:
            "compact badge for implementation thread forked natively from a discussion member",
        })`Fork`
      : resolvedInheritanceMode === "portable_context"
        ? gt({
            context:
              "compact badge for implementation thread carrying summarized public discussion context",
          })`Summary`
        : null;
  const canOfferReview =
    impl.canReview &&
    impl.status !== "unavailable" &&
    props.onReviewImplementation !== undefined &&
    (props.canStageReview === true || (!props.runActive && props.canReopenForReview === true));

  return (
    <View
      className={cn(
        "flex-row items-center gap-2.5 bg-grouped-card px-3.5 py-2.5",
        !isLast && "border-b border-border-subtle",
      )}
    >
      <View
        className={cn(
          "size-2.5 shrink-0 rounded-full",
          impl.status === "needs_approval"
            ? "bg-warning-foreground"
            : impl.status === "implementing"
              ? "bg-primary"
              : impl.status === "failed"
                ? "bg-danger-foreground"
                : impl.status === "unavailable"
                  ? "bg-icon-subtle"
                  : "bg-adaptive-emerald-600-400",
        )}
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          numberOfLines={1}
          className={cn(
            "font-t3-medium text-sm",
            impl.status === "unavailable" ? "text-foreground-muted" : "text-foreground",
          )}
        >
          {rowTitle}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <Text
            numberOfLines={1}
            className={cn(
              "min-w-0 shrink text-xs",
              impl.status === "needs_approval"
                ? "text-warning-foreground"
                : impl.status === "failed"
                  ? "text-danger-foreground"
                  : "text-foreground-muted",
            )}
          >
            {subtitleParts.join(" · ")}
          </Text>
          {inheritedBadgeLabel ? (
            <View className="shrink-0 rounded-full border border-border-subtle bg-card px-1.5 py-0.5">
              <Text className="font-t3-medium text-3xs leading-none text-foreground-secondary">
                {inheritedBadgeLabel}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      {impl.status !== "unavailable" || props.onRemoveImplementation ? (
        <View className="shrink-0 flex-row items-center gap-1.5">
          {impl.status !== "unavailable" && canOfferReview ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={!props.runActive ? gt`Reopen and review` : gt`Review`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onReviewImplementation?.(impl);
              }}
              className="rounded-full bg-primary px-2.5 py-1 active:opacity-75"
            >
              <Text className="font-t3-semibold text-2xs text-primary-foreground">
                {!props.runActive
                  ? gt`Reopen & review`
                  : gt({
                      context: "verb, stage implementation for discussion review",
                    })`Review`}
              </Text>
            </Pressable>
          ) : null}
          {impl.status !== "unavailable" && props.onOpenImplementation ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Open implementation thread`}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onClose();
                props.onOpenImplementation?.(impl.link.threadId);
              }}
              className="rounded-full border border-border bg-card px-2.5 py-1 active:opacity-75"
            >
              <Text className="font-t3-medium text-2xs text-foreground-secondary">
                {gt({ context: "verb, opens the implementation thread" })`Open`}
              </Text>
            </Pressable>
          ) : null}
          {props.onRemoveImplementation ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Remove ${{ label: rowTitle }}`}
              hitSlop={8}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onRemoveImplementation?.(impl);
              }}
              className="size-7 items-center justify-center rounded-full active:opacity-60"
            >
              <SymbolView name="trash" size={15} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export type DiscussionRoomSheetTab = "channels" | "rounds" | "members";

export interface DiscussionRoomSheetProps {
  readonly environmentId: EnvironmentId;
  readonly initialTab?: DiscussionRoomSheetTab;
  readonly timeline: DiscussionTimeline;
  readonly scopedTimeline: DiscussionTimeline;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly runStartedAt?: string | null;
  readonly formatMessageTime?: (input: string) => string;
  readonly members: DiscussionInput["participants"];
  readonly activeMembers: ReadonlyArray<number>;
  readonly removedMembers: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly serverConfig: ServerConfig | null;
  readonly audience: DiscussionAudience;
  readonly runActive: boolean;
  readonly summaryModel: ModelSelection | null;
  readonly collapsibleTurnNumbers: ReadonlyArray<number>;
  readonly runningTurnNumbers: ReadonlySet<number>;
  readonly hasExpandedProcesses: boolean;
  readonly canEditModels: boolean;
  readonly canManageMembers: boolean;
  readonly memberManageDisabledReason: string | null;
  readonly canEditSummaryModel: boolean;
  readonly mutating: boolean;
  readonly onSelectAudience: (audience: DiscussionAudience) => void;
  readonly onCollapseAllProcesses: () => void;
  readonly onExpandAllProcesses: () => void;
  readonly onJumpToTurn: (turn: number, target?: "prompt" | "summary") => void;
  readonly onEditMemberModel: (memberIndex: number) => void;
  readonly onAddMember: () => void;
  readonly onRemoveMember: (memberIndex: number) => void;
  readonly onRestoreMember: (memberIndex: number) => void;
  readonly onEditSummaryModel: () => void;
  readonly onClearSummaryModel: () => void;
  readonly implementations?: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly canStageReview?: boolean;
  readonly canReopenForReview?: boolean;
  readonly onOpenImplementation?: (threadId: ThreadId) => void;
  readonly onReviewImplementation?: (impl: DiscussionLinkableImplementation) => void;
  readonly onRemoveImplementation?: (impl: DiscussionLinkableImplementation) => void;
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
  const outlineTurns = discussionOutlineTurns(props.scopedTimeline, props.steps, props.members);
  const stepByName = new Map(props.steps.map((step) => [step.name, step]));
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

  const roundsTabLabel =
    outlineTurns.length > 0
      ? gt({
          context: "discussion room sheet tab for rounds timeline with count",
        })`Rounds (${{ count: outlineTurns.length }})`
      : gt({ context: "discussion room sheet tab for rounds timeline" })`Rounds`;
  const roundsCountLabel = gt`${plural(
    { count: outlineTurns.length },
    {
      one: part`${{ count: outlineTurns.length }} round`,
      other: part`${{ count: outlineTurns.length }} rounds`,
    },
  )}`;

  const fallbackImplLabel = gt`Implementation`;
  const implementations = props.implementations ?? [];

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
            { value: "rounds", label: roundsTabLabel },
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

            {implementations.length > 0 ? (
              <ListSection title={gt`Implementation`}>
                {implementations.map((impl, idx) => (
                  <DiscussionRoomSheetImplementationRow
                    key={`channel-impl:${impl.link.threadId}`}
                    environmentId={props.environmentId}
                    impl={impl}
                    isLast={idx === implementations.length - 1}
                    members={props.members}
                    steps={props.steps}
                    fallbackImplLabel={fallbackImplLabel}
                    runActive={props.runActive}
                    canStageReview={props.canStageReview}
                    canReopenForReview={props.canReopenForReview}
                    onOpenImplementation={props.onOpenImplementation}
                    onReviewImplementation={props.onReviewImplementation}
                    onRemoveImplementation={props.onRemoveImplementation}
                    onClose={props.onClose}
                  />
                ))}
              </ListSection>
            ) : null}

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
        ) : tab === "rounds" ? (
          <View className="gap-4">
            {outlineTurns.length === 0 ? (
              <ListSection>
                <View className="items-center gap-1.5 bg-grouped-card px-4 py-8">
                  <SymbolView
                    name="list.bullet.indent"
                    size={22}
                    tintColorClassName="accent-icon-subtle"
                  />
                  <Text className="font-t3-medium text-sm text-foreground-muted">
                    <T>No rounds yet.</T>
                  </Text>
                </View>
              </ListSection>
            ) : (
              <ListSection
                title={roundsCountLabel}
                trailing={
                  props.collapsibleTurnNumbers.length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        props.hasExpandedProcesses
                          ? gt`Collapse all discussions`
                          : gt`Expand all discussions`
                      }
                      hitSlop={6}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        if (props.hasExpandedProcesses) {
                          props.onCollapseAllProcesses();
                        } else {
                          props.onExpandAllProcesses();
                        }
                      }}
                      className="flex-row items-center gap-1 rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1 active:opacity-70"
                    >
                      <SymbolView
                        name={
                          props.hasExpandedProcesses
                            ? "arrow.down.right.and.arrow.up.left"
                            : "arrow.up.left.and.arrow.down.right"
                        }
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                      <Text className="font-t3-medium text-2xs text-foreground-secondary">
                        {props.hasExpandedProcesses
                          ? gt({ context: "verb, collapses all discussion rounds" })`Collapse all`
                          : gt({ context: "verb, expands all discussion rounds" })`Expand all`}
                      </Text>
                    </Pressable>
                  ) : undefined
                }
              >
                {outlineTurns.map((outlineTurn, index) => {
                  const scopedTurn = props.scopedTimeline[index];
                  const isLast = index === outlineTurns.length - 1;
                  const isRunning =
                    outlineTurn.isRunning || props.runningTurnNumbers.has(outlineTurn.turn);
                  const hasFailed =
                    !isRunning &&
                    (outlineTurn.summary?.status === "failed" ||
                      (scopedTurn?.replies.some(({ step }) => step?.status === "failed") ?? false));
                  const hasCompletedSummary =
                    outlineTurn.summary?.status === "completed" && outlineTurn.summary.hasContent;
                  const isSummarizing = outlineTurn.summary?.status === "running";
                  const promptSummary =
                    discussionPlainSummary(outlineTurn.title) ||
                    outlineTurn.title ||
                    discussionPlainSummary(scopedTurn?.message.question ?? "") ||
                    gt`Round ${{ number: index + 1 }}`;

                  const modeLabel =
                    outlineTurn.visibility === "independent"
                      ? gt`Independent`
                      : outlineTurn.visibility === "single"
                        ? gt({
                            context: "discussion round mode badge for 1:1 private chat",
                          })`Private`
                        : outlineTurn.visibility === "group"
                          ? gt({
                              context: "discussion round mode badge for private group channel",
                            })`Group`
                          : outlineTurn.automatic
                            ? gt`Open floor`
                            : null;
                  const replyCount = outlineTurn.replies.length;
                  const replyCountLabel =
                    replyCount > 0
                      ? gt`${plural(
                          { count: replyCount },
                          {
                            one: part`${{ count: replyCount }} reply`,
                            other: part`${{ count: replyCount }} replies`,
                          },
                        )}`
                      : null;
                  const statusLabel = isSummarizing
                    ? gt`Summarizing…`
                    : isRunning
                      ? gt`Replying…`
                      : hasFailed
                        ? gt`Failed`
                        : null;
                  const rawTurnTimestamp = discussionTurnTimestamp(
                    outlineTurn.turn,
                    stepByName,
                    props.runStartedAt,
                  );
                  const timeLabel =
                    rawTurnTimestamp && props.formatMessageTime
                      ? props.formatMessageTime(rawTurnTimestamp) || null
                      : null;
                  const subtitleParts = [modeLabel, replyCountLabel, statusLabel, timeLabel].filter(
                    (entry): entry is string => Boolean(entry),
                  );

                  return (
                    <View
                      key={`round:${outlineTurn.turn}`}
                      className={cn(
                        "flex-row items-center gap-2.5 bg-grouped-card px-3.5 py-2.5",
                        !isLast && "border-b border-border-subtle",
                      )}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Jump to round ${{ number: index + 1 }}: ${{ summary: promptSummary }}`}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onJumpToTurn(outlineTurn.turn, "prompt");
                          props.onClose();
                        }}
                        className="min-w-0 flex-1 flex-row items-center gap-2.5 py-0.5 active:opacity-70"
                      >
                        <View className="relative size-6 shrink-0 items-center justify-center rounded-full bg-card">
                          <Text className="font-t3-semibold text-xs tabular-nums text-foreground-secondary">
                            {index + 1}
                          </Text>
                          {isRunning ? (
                            <View className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-grouped-card bg-primary" />
                          ) : hasFailed ? (
                            <View className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-grouped-card bg-danger-foreground" />
                          ) : null}
                        </View>

                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            numberOfLines={1}
                            className="font-t3-medium text-sm text-foreground"
                          >
                            {promptSummary}
                          </Text>
                          {subtitleParts.length > 0 ? (
                            <Text
                              numberOfLines={1}
                              className={cn(
                                "text-xs tabular-nums",
                                isRunning
                                  ? "text-primary-text"
                                  : hasFailed
                                    ? "text-danger-foreground"
                                    : "text-foreground-muted",
                              )}
                            >
                              {subtitleParts.join(" · ")}
                            </Text>
                          ) : null}
                        </View>

                        {!hasCompletedSummary ? (
                          <SymbolView
                            name="chevron.right"
                            size={14}
                            tintColorClassName="accent-chevron"
                          />
                        ) : null}
                      </Pressable>

                      {hasCompletedSummary ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Jump to round ${{ number: index + 1 }} summary`}
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              props.onJumpToTurn(outlineTurn.turn, "summary");
                              props.onClose();
                            }}
                            className="shrink-0 flex-row items-center gap-1 rounded-full border border-border-subtle bg-card px-2 py-1 active:opacity-70"
                          >
                            <SymbolView
                              name="doc.text"
                              size={11}
                              tintColorClassName="accent-primary"
                            />
                            <Text className="font-t3-medium text-2xs text-foreground-secondary">
                              {gt({ context: "jump chip to round summary" })`Summary`}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessible={false}
                            importantForAccessibility="no-hide-descendants"
                            hitSlop={6}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              props.onJumpToTurn(outlineTurn.turn, "prompt");
                              props.onClose();
                            }}
                            className="shrink-0 py-1 active:opacity-60"
                          >
                            <SymbolView
                              name="chevron.right"
                              size={14}
                              tintColorClassName="accent-chevron"
                            />
                          </Pressable>
                        </>
                      ) : null}
                    </View>
                  );
                })}
              </ListSection>
            )}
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
