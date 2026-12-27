import {
  collectSidebarDiscussions,
  partitionSidebarDiscussionGroups,
  searchSidebarDiscussions,
  sidebarDiscussionKey,
  type SidebarDiscussionItem,
} from "@t3tools/client-runtime/discussion";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { LegendList } from "@legendapp/list/react-native";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useSuppressAndroidHomeFab } from "../home/FabScrollContext";
import { useHomeListOptions } from "../home/home-list-options";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import type { DiscussionListPaneProps } from "./contracts";
import { resolveFilteredProjectKeys } from "./discussionHelpers";
import { DiscussionRow } from "./DiscussionRow";
import {
  useAllWorkflowSnapshots,
  useDiscussionActions,
  useStartNewDiscussion,
} from "./discussionState";

type DiscussionListRow =
  | {
      readonly kind: "section";
      readonly key: string;
      readonly title: string;
      readonly count: number;
    }
  | {
      readonly kind: "archived-toggle";
      readonly key: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "discussion";
      readonly key: string;
      readonly item: SidebarDiscussionItem;
      readonly fromSearch: boolean;
    };

export function DiscussionListPane(props: DiscussionListPaneProps) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const workspaceTabs = useWorkspaceTabControls();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((env) => env.environmentId)),
    [environments],
  );
  const { options: homeListOptions } = useHomeListOptions(availableEnvironmentIds);
  const operableEnvironments = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const { runsByEnvironment, isLoading, errorMessage } = useAllWorkflowSnapshots({
    selectedEnvironmentId: props.selectedEnvironmentId,
  });
  const actions = useDiscussionActions();
  const { canStartNewDiscussion, startNewDiscussion } = useStartNewDiscussion({
    selectedEnvironmentId: props.selectedEnvironmentId,
    selectedProjectKey: props.selectedProjectKey,
    projectGroupingMode: homeListOptions.projectGroupingMode,
  });
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  // Suppress the outer Android New Thread FAB while the Discussions pane owns the bottom slot.
  useSuppressAndroidHomeFab(props.visible);

  const projectByKey = new Map(
    projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
  );
  const environmentLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.environmentLabel]),
  );
  const showEnvironmentLabel = environments.filter((env) => env.isEnabled).length > 1;

  const scopedProjectKeys = resolveFilteredProjectKeys({
    projects,
    selectedEnvironmentId: props.selectedEnvironmentId,
    selectedProjectKey: props.selectedProjectKey,
    projectGroupingMode: homeListOptions.projectGroupingMode,
    resolve: m,
  });

  const allDiscussions = collectSidebarDiscussions({
    runsByEnvironment,
    scopedProjectKeys,
  });

  const projectTitleOf = (item: SidebarDiscussionItem) =>
    projectByKey.get(scopedProjectKey(item.environmentId, item.projectId))?.title ?? null;
  const environmentLabelOf = (item: SidebarDiscussionItem) =>
    showEnvironmentLabel ? (environmentLabelById.get(item.environmentId) ?? null) : null;

  const trimmedQuery = props.searchQuery.trim();
  const searching = trimmedQuery.length > 0;

  const rows: DiscussionListRow[] = [];
  if (searching) {
    const hits = searchSidebarDiscussions(allDiscussions, trimmedQuery, {
      projectTitleOf,
      environmentLabelOf,
    });
    for (const hit of hits) {
      rows.push({
        kind: "discussion",
        key: sidebarDiscussionKey(hit.discussion.environmentId, hit.discussion.run.runId),
        item: hit.discussion,
        fromSearch: true,
      });
    }
  } else {
    const groups = partitionSidebarDiscussionGroups(allDiscussions);
    if (groups.pinned.length > 0) {
      rows.push({
        kind: "section",
        key: "section:pinned",
        title: gt`Pinned`,
        count: groups.pinned.length,
      });
      for (const item of groups.pinned) {
        rows.push({
          kind: "discussion",
          key: sidebarDiscussionKey(item.environmentId, item.run.runId),
          item,
          fromSearch: false,
        });
      }
    }
    if (groups.active.length > 0) {
      if (groups.pinned.length > 0) {
        rows.push({
          kind: "section",
          key: "section:active",
          title: gt`Discussions`,
          count: groups.active.length,
        });
      }
      for (const item of groups.active) {
        rows.push({
          kind: "discussion",
          key: sidebarDiscussionKey(item.environmentId, item.run.runId),
          item,
          fromSearch: false,
        });
      }
    }
    if (groups.archived.length > 0) {
      rows.push({
        kind: "archived-toggle",
        key: "section:archived",
        count: groups.archived.length,
        expanded: archivedExpanded,
      });
      if (archivedExpanded) {
        for (const item of groups.archived) {
          rows.push({
            kind: "discussion",
            key: sidebarDiscussionKey(item.environmentId, item.run.runId),
            item,
            fromSearch: false,
          });
        }
      }
    }
  }

  const openDiscussion = (item: SidebarDiscussionItem) => {
    void Haptics.selectionAsync();
    selectDetail({
      name: "Discussion",
      params: {
        environmentId: String(item.environmentId),
        runId: item.run.runId,
      },
    });
  };

  const bottomClearance = Math.max(insets.bottom, workspaceTabs?.bottomClearance ?? 0, 16);
  // In docked-bar mode `bottomClearance` already includes FAB height for list scrolling;
  // place our FAB at the standard 16dp margin above the bar, and above floating tabs when enabled.
  const fabBottom = floatingTabsEnabled ? bottomClearance + 12 : Math.max(insets.bottom, 0) + 16;
  const showErrorEmptyState =
    rows.length === 0 && !searching && !isLoading && errorMessage !== null;

  return (
    <ScreenContent surface="screen">
      <View className="flex-1 bg-screen">
        {errorMessage !== null && !showErrorEmptyState ? (
          <View className="px-4 pt-2">
            <ErrorBanner message={errorMessage} />
          </View>
        ) : null}

        <LegendList
          renderScrollComponent={NativeScrollView}
          data={rows}
          keyExtractor={(row) => row.key}
          extraData={{
            archivedExpanded,
            busyRunKey: actions.busyRunKey,
            operableCount: operableEnvironments.size,
            visible: props.visible,
          }}
          estimatedItemSize={76}
          recycleItems
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingTop: 8,
            paddingBottom: Math.max(bottomClearance + 16, fabBottom + 76),
          }}
          ListEmptyComponent={
            <View className="px-4 pt-12">
              {searching ? (
                <EmptyState
                  variant="plain"
                  title={gt`No matching discussions`}
                  detail={gt`Try a different search term or clear your filter.`}
                />
              ) : showErrorEmptyState ? (
                <EmptyState
                  variant="plain"
                  title={gt`Could not load discussions`}
                  detail={errorMessage}
                />
              ) : isLoading ? (
                <EmptyState
                  variant="plain"
                  title={gt`Loading discussions…`}
                  detail={gt`Fetching active rooms from your connected environments.`}
                />
              ) : (
                <EmptyState
                  variant="plain"
                  title={gt`No discussions yet`}
                  detail={gt`Bring two or more models into one room to compare ideas, debate trade-offs, and summarize conclusions.`}
                  actionLabel={canStartNewDiscussion ? gt`New discussion` : undefined}
                  onAction={canStartNewDiscussion ? startNewDiscussion : undefined}
                />
              )}
            </View>
          }
          renderItem={({ item: row }) => {
            if (row.kind === "section") {
              return (
                <View className="flex-row items-center justify-between px-4 pb-1 pt-3">
                  <Text className="font-t3-semibold text-xs uppercase tracking-wide text-foreground-muted">
                    {row.title}
                  </Text>
                  <Text className="text-xs text-foreground-tertiary">{row.count}</Text>
                </View>
              );
            }
            if (row.kind === "archived-toggle") {
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: row.expanded }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setArchivedExpanded((open) => !open);
                  }}
                  className="mx-3 mt-3 flex-row items-center justify-between rounded-xl px-2 py-2 active:opacity-70"
                >
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name={row.expanded ? "chevron.down" : "chevron.right"}
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                    <Text className="font-t3-semibold text-xs uppercase tracking-wide text-foreground-muted">
                      {gt`Archived`}
                    </Text>
                  </View>
                  <Text className="text-xs text-foreground-tertiary">{row.count}</Text>
                </Pressable>
              );
            }

            const { item } = row;
            const runKey = `${item.environmentId}:${item.run.runId}`;
            return (
              <DiscussionRow
                item={item}
                projectTitle={projectTitleOf(item)}
                environmentLabel={environmentLabelOf(item)}
                canOperate={operableEnvironments.has(item.environmentId)}
                busy={actions.busyRunKey === runKey}
                fromSearch={row.fromSearch}
                onPress={() => openDiscussion(item)}
                onTogglePin={() => void actions.togglePin(item.environmentId, item.run)}
                onRename={() => actions.renameDiscussion(item.environmentId, item.run)}
                onArchive={() => void actions.archiveDiscussion(item.environmentId, item.run)}
                onUnarchive={() => void actions.unarchiveDiscussion(item.environmentId, item.run)}
                onReopen={() => void actions.reopenDiscussion(item.environmentId, item.run)}
                onDelete={() => actions.deleteDiscussion(item.environmentId, item.run)}
              />
            );
          }}
        />

        {canStartNewDiscussion ? (
          <View pointerEvents="box-none" className="absolute right-4" style={{ bottom: fabBottom }}>
            <FloatingActionButton
              icon="plus"
              label={gt`New discussion`}
              variant="extended"
              tone="primary"
              onPress={startNewDiscussion}
            />
          </View>
        ) : null}
      </View>
    </ScreenContent>
  );
}
