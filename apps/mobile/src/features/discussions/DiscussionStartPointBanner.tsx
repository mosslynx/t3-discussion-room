import type { DiscussionImplementationStartPointResult } from "@t3tools/contracts/workflow";
import * as Haptics from "expo-haptics";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import {
  formatShortCommitOid,
  resolveAutopilotDeliveryCompareDistinction,
  resolveDiscussionStartBranchPickerState,
  type DiscussionStartBranchOption,
} from "./discussionHelpers";

const MAX_QUICK_BRANCH_PILLS = 6;

export function DiscussionHandoffOptions(props: {
  readonly included: boolean | null;
  readonly onChange: (included: boolean) => void;
  readonly disabled: boolean;
  readonly branchWarning: "unavailable" | "changed" | null;
}) {
  const gt = useGT();
  const label = gt`Include handoff references`;
  return (
    <>
      {props.included !== null ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">{label}</Text>
          <ThemedSwitch
            accessibilityLabel={label}
            disabled={props.disabled}
            value={props.included}
            onValueChange={props.onChange}
          />
        </View>
      ) : null}
      {props.branchWarning ? (
        <Text className="text-2xs text-warning-foreground">
          {props.branchWarning === "unavailable"
            ? gt`Handoff branch unavailable. Using the default start point.`
            : gt`The branch has changed since handoff.`}
        </Text>
      ) : null}
    </>
  );
}

export function DiscussionStartBranchPicker(props: {
  readonly branches: ReadonlyArray<DiscussionStartBranchOption>;
  readonly selectedBranch: string | null;
  readonly defaultBranchLabel: string | null;
  readonly isDetachedHead?: boolean | undefined;
  readonly loading?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly searchQuery?: string | undefined;
  readonly onChangeSearchQuery?: ((query: string) => void) | undefined;
  readonly totalBranchCount?: number | undefined;
  readonly hasMoreBranches?: boolean | undefined;
  readonly loadingMoreBranches?: boolean | undefined;
  readonly searchingBranches?: boolean | undefined;
  readonly onLoadMoreBranches?: (() => void) | undefined;
  readonly onSelectBranch: (branch: string | null) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const searchQuery = props.searchQuery !== undefined ? props.searchQuery : localSearchQuery;
  const setSearchQuery = (next: string) => {
    if (props.onChangeSearchQuery !== undefined) {
      props.onChangeSearchQuery(next);
    } else {
      setLocalSearchQuery(next);
    }
  };
  const disabled = props.disabled === true;
  const currentAttachedBranch =
    props.isDetachedHead === true ? null : props.defaultBranchLabel?.trim() || null;

  const otherBranches =
    currentAttachedBranch !== null
      ? props.branches.filter((branch) => branch.name !== currentAttachedBranch)
      : props.branches;
  const quickBranches: DiscussionStartBranchOption[] = [];
  if (props.selectedBranch && props.selectedBranch !== currentAttachedBranch) {
    const selectedOption = otherBranches.find((branch) => branch.name === props.selectedBranch);
    if (selectedOption) {
      quickBranches.push(selectedOption);
    }
  }
  for (const branch of otherBranches) {
    if (quickBranches.length >= MAX_QUICK_BRANCH_PILLS) break;
    if (quickBranches.some((existing) => existing.name === branch.name)) continue;
    quickBranches.push(branch);
  }
  const pickerState = resolveDiscussionStartBranchPickerState({
    totalCount: props.totalBranchCount,
    loadedCount: props.branches.length,
    hasMore: props.hasMoreBranches === true,
    quickPillCount: quickBranches.length,
    otherBranchCount: otherBranches.length,
  });
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredBranches =
    normalizedQuery.length === 0 || props.onChangeSearchQuery !== undefined
      ? props.branches
      : props.branches.filter((branch) => branch.name.toLowerCase().includes(normalizedQuery));

  const currentSummary =
    props.selectedBranch !== null
      ? props.selectedBranch
      : props.isDetachedHead === true
        ? gt`Current checkout (detached HEAD)`
        : currentAttachedBranch !== null
          ? gt`${{ branch: currentAttachedBranch }} (current)`
          : gt`Current workspace HEAD`;

  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="font-t3-semibold text-xs text-foreground-secondary">
          {gt`Start branch`}
        </Text>
        <Text numberOfLines={1} className="min-w-0 shrink font-mono text-2xs text-foreground-muted">
          {currentSummary}
        </Text>
      </View>

      {props.loading === true && props.branches.length === 0 ? (
        <Text className="text-2xs text-foreground-tertiary">
          <T>Loading local branches…</T>
        </Text>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="flex-row items-center gap-1.5"
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: props.selectedBranch === null }}
            disabled={disabled}
            onPress={() => {
              void Haptics.selectionAsync();
              props.onSelectBranch(null);
            }}
            className={cn(
              "max-w-52 flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
              props.selectedBranch === null
                ? "border-primary bg-primary"
                : "border-border-subtle bg-grouped-card",
            )}
          >
            <SymbolView
              name="arrow.branch"
              size={11}
              tintColorClassName={
                props.selectedBranch === null ? "accent-primary-foreground" : "accent-icon-muted"
              }
            />
            <Text
              numberOfLines={1}
              className={cn(
                "shrink font-t3-medium text-xs",
                props.selectedBranch === null
                  ? "text-primary-foreground"
                  : "text-foreground-secondary",
              )}
            >
              {props.isDetachedHead === true
                ? gt`Current (detached HEAD)`
                : currentAttachedBranch !== null
                  ? gt`Current (${{ branch: currentAttachedBranch }})`
                  : gt`Current HEAD`}
            </Text>
          </Pressable>

          {quickBranches.map((branch) => {
            const selected = props.selectedBranch === branch.name;
            return (
              <Pressable
                key={`start-branch:${branch.name}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                disabled={disabled}
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onSelectBranch(branch.name);
                }}
                className={cn(
                  "max-w-52 flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 active:opacity-75",
                  selected ? "border-primary bg-primary" : "border-border-subtle bg-grouped-card",
                )}
              >
                <Text
                  numberOfLines={1}
                  className={cn(
                    "shrink font-mono font-t3-medium text-xs",
                    selected ? "text-primary-foreground" : "text-foreground-secondary",
                  )}
                >
                  {branch.name}
                </Text>
              </Pressable>
            );
          })}

          {pickerState.showAllBranchesButton ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              disabled={disabled}
              onPress={() => {
                void Haptics.selectionAsync();
                setExpanded((current) => !current);
              }}
              className="flex-row items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1.5 active:opacity-75"
            >
              <SymbolView name="magnifyingglass" size={11} tintColorClassName="accent-icon-muted" />
              <Text className="font-t3-medium text-xs text-foreground-secondary">
                {expanded
                  ? gt`Hide branches`
                  : gt`All branches (${{ count: pickerState.badgeCount }})`}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      )}

      {expanded ? (
        <View className="gap-1.5 rounded-xl border border-border-subtle bg-grouped-card p-2.5">
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={gt`Filter local branches…`}
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
            className="rounded-lg border border-input-border bg-input px-2.5 py-1.5 text-xs text-foreground"
          />
          {props.searchingBranches === true && filteredBranches.length === 0 ? (
            <Text className="px-1 py-1 text-2xs text-foreground-muted">
              <T>Searching local branches…</T>
            </Text>
          ) : filteredBranches.length === 0 ? (
            <Text className="px-1 py-1 text-2xs text-foreground-muted">
              <T>No matching local branches.</T>
            </Text>
          ) : (
            <View className="max-h-44">
              <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
                {currentAttachedBranch === null && normalizedQuery.length === 0 ? (
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: props.selectedBranch === null }}
                    disabled={disabled}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onSelectBranch(null);
                      setExpanded(false);
                      setSearchQuery("");
                    }}
                    className="flex-row items-center justify-between gap-2 border-b border-border-subtle px-2 py-2 active:opacity-75"
                  >
                    <Text
                      numberOfLines={1}
                      className="min-w-0 shrink font-mono text-xs text-foreground"
                    >
                      {props.isDetachedHead === true
                        ? gt`Current checkout (detached HEAD)`
                        : gt`Current workspace HEAD`}
                    </Text>
                    {props.selectedBranch === null ? (
                      <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
                    ) : null}
                  </Pressable>
                ) : null}
                {filteredBranches.map((branch, idx) => {
                  const isCurrentAttached =
                    currentAttachedBranch !== null && branch.name === currentAttachedBranch;
                  const selected = isCurrentAttached
                    ? props.selectedBranch === null || props.selectedBranch === branch.name
                    : props.selectedBranch === branch.name;
                  return (
                    <Pressable
                      key={`all-branch:${branch.name}`}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      disabled={disabled}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        props.onSelectBranch(isCurrentAttached ? null : branch.name);
                        setExpanded(false);
                        setSearchQuery("");
                      }}
                      className={cn(
                        "flex-row items-center justify-between gap-2 px-2 py-2 active:opacity-75",
                        idx > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <Text
                          numberOfLines={1}
                          className="min-w-0 shrink font-mono text-xs text-foreground"
                        >
                          {branch.name}
                        </Text>
                        {branch.isCurrent ? (
                          <Text className="text-3xs text-foreground-muted">{gt`current`}</Text>
                        ) : branch.isDefault ? (
                          <Text className="text-3xs text-foreground-muted">{gt`default`}</Text>
                        ) : null}
                      </View>
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      ) : null}
                    </Pressable>
                  );
                })}
                {pickerState.canLoadMore && props.onLoadMoreBranches !== undefined ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={disabled || props.loadingMoreBranches === true}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      props.onLoadMoreBranches?.();
                    }}
                    className={cn(
                      "flex-row items-center justify-center gap-1.5 border-t border-border-subtle px-2 py-2 active:opacity-75",
                      props.loadingMoreBranches === true && "opacity-50",
                    )}
                  >
                    <SymbolView
                      name="arrow.down.circle"
                      size={13}
                      tintColorClassName="accent-primary"
                    />
                    <Text className="font-t3-medium text-xs text-primary-text">
                      {props.loadingMoreBranches === true
                        ? gt`Loading more branches…`
                        : gt`Load more branches`}
                    </Text>
                  </Pressable>
                ) : null}
              </ScrollView>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

export function DiscussionStartPointBanner(props: {
  readonly preview: DiscussionImplementationStartPointResult | null | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly showDeliveryCompareNote?: boolean | undefined;
}) {
  if (props.loading === true) {
    return (
      <Text className="text-2xs text-foreground-tertiary">
        <T>Checking Git start point…</T>
      </Text>
    );
  }

  if (props.error || !props.preview) {
    if (!props.error) return null;
    return (
      <View className="flex-row items-start gap-1.5 rounded-xl border border-warning-border bg-warning px-3 py-2">
        <SymbolView
          name="exclamationmark.triangle"
          size={12}
          tintColorClassName="accent-warning-foreground"
        />
        <Text className="flex-1 text-2xs leading-relaxed text-warning-foreground">
          {props.error}
        </Text>
      </View>
    );
  }

  const startPoint = props.preview;
  const shortSha = formatShortCommitOid(startPoint.commitOid);

  if (startPoint.source === "unavailable") {
    return (
      <View className="flex-row items-start gap-1.5 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2">
        <SymbolView
          name="exclamationmark.triangle"
          size={12}
          tintColorClassName="accent-warning-foreground"
        />
        <Text className="flex-1 text-2xs leading-relaxed text-foreground-secondary">
          <T>Could not verify the Git start point for this workspace.</T>
        </Text>
      </View>
    );
  }

  const deliveryCompare =
    props.showDeliveryCompareNote === true
      ? resolveAutopilotDeliveryCompareDistinction(startPoint)
      : null;

  return (
    <View className="gap-1 rounded-xl border border-border-subtle bg-grouped-card px-3 py-2">
      <View className="flex-row items-center gap-1.5">
        <SymbolView name="arrow.branch" size={12} tintColorClassName="accent-icon-muted" />
        <Text className="flex-1 text-2xs text-foreground-secondary">
          {startPoint.source === "selected_ref" ? (
            startPoint.branch ? (
              <>
                <T>
                  New worktree starts from selected branch{" "}
                  <Text className="font-mono font-t3-medium text-2xs text-foreground">
                    <Var>{startPoint.branch}</Var>
                  </Text>
                </T>
                {shortSha ? ` (${shortSha})` : ""}
              </>
            ) : (
              <T>
                New worktree starts from selected commit{" "}
                <Text className="font-mono font-t3-medium text-2xs text-foreground">
                  <Var>{shortSha ?? "HEAD"}</Var>
                </Text>
              </T>
            )
          ) : startPoint.source === "workspace_head" ? (
            startPoint.branch ? (
              <>
                <T>
                  New worktree starts from{" "}
                  <Text className="font-mono font-t3-medium text-2xs text-foreground">
                    <Var>{startPoint.branch}</Var>
                  </Text>
                </T>
                {shortSha ? ` (${shortSha})` : ""}
              </>
            ) : (
              <T>
                New worktree starts from{" "}
                <Text className="font-mono font-t3-medium text-2xs text-foreground">
                  <Var>{shortSha ?? "HEAD"}</Var>
                </Text>{" "}
                (detached HEAD)
              </T>
            )
          ) : (
            <T>
              New worktree starts from discussion baseline{" "}
              <Text className="font-mono font-t3-medium text-2xs text-foreground">
                <Var>{shortSha ?? "HEAD"}</Var>
              </Text>
            </T>
          )}
        </Text>
      </View>
      {startPoint.dirty === true ? (
        <Text className="text-2xs leading-relaxed text-foreground-tertiary">
          {startPoint.source === "selected_ref" ? (
            <T>
              Uncommitted changes stay in your current workspace. The new worktree branches from the
              selected branch commit.
            </T>
          ) : (
            <T>
              Uncommitted changes stay in your current workspace; the new worktree branches from the
              latest commit.
            </T>
          )}
        </Text>
      ) : startPoint.dirty === null ? (
        <Text className="text-2xs leading-relaxed text-foreground-tertiary">
          <T>
            Could not check for uncommitted changes; any uncommitted changes stay in your current
            workspace.
          </T>
        </Text>
      ) : startPoint.source === "selected_ref" ? (
        <Text className="text-2xs leading-relaxed text-foreground-tertiary">
          <T>Uncommitted changes always stay in your current workspace.</T>
        </Text>
      ) : null}
      {deliveryCompare?.show ? (
        <View className="flex-row items-start gap-1.5 pt-0.5">
          <SymbolView name="arrow.left.arrow.right" size={11} tintColorClassName="accent-primary" />
          <Text className="flex-1 text-2xs leading-relaxed text-foreground-secondary">
            {deliveryCompare.compareRef && deliveryCompare.startLabel ? (
              <>
                <T>
                  Delivery audit compares against{" "}
                  <Text className="font-mono font-t3-medium text-2xs text-foreground">
                    <Var>{deliveryCompare.compareRef}</Var>
                  </Text>{" "}
                  instead of{" "}
                  <Text className="font-mono font-t3-medium text-2xs text-foreground">
                    <Var>{deliveryCompare.startLabel}</Var>
                  </Text>
                  .
                </T>
                {deliveryCompare.compareShortOid ? ` (${deliveryCompare.compareShortOid})` : ""}
              </>
            ) : deliveryCompare.compareRef ? (
              <>
                <T>
                  Delivery audit compares against{" "}
                  <Text className="font-mono font-t3-medium text-2xs text-foreground">
                    <Var>{deliveryCompare.compareRef}</Var>
                  </Text>
                  .
                </T>
                {deliveryCompare.compareShortOid ? ` (${deliveryCompare.compareShortOid})` : ""}
              </>
            ) : (
              <T>
                Delivery audit compares against{" "}
                <Text className="font-mono font-t3-medium text-2xs text-foreground">
                  <Var>{deliveryCompare.compareShortOid ?? "HEAD"}</Var>
                </Text>
                .
              </T>
            )}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
