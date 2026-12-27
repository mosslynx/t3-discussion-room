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
import { useNavigationState } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useSuppressAndroidHomeFab } from "../home/FabScrollContext";
import { FLOATING_TABS } from "../layout/workspace/floating-workspace-tabs";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { WorkspaceSidebarColumn } from "../layout/workspace/WorkspaceSidebarColumn";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import type { DiscussionSidebarPaneProps } from "./contracts";
import { validateDiscussionRouteParams } from "./discussionLinking";
import { DiscussionRow } from "./DiscussionRow";
import {
  useAllWorkflowSnapshots,
  useDiscussionActions,
  useStartNewDiscussion,
} from "./discussionState";

type SidebarDiscussionRow =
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

function selectedDiscussionKeyFromState(state: {
  readonly index: number;
  readonly routes: ReadonlyArray<{ readonly name: string; readonly params?: object }>;
}): string | null {
  const route = state.routes
    .slice(0, state.index + 1)
    .findLast((entry) => entry.name === "Discussion");
  if (!route) return null;
  const validated = validateDiscussionRouteParams(route.params);
  if (!validated.ok || !validated.runId) return null;
  return sidebarDiscussionKey(validated.environmentId, validated.runId);
}

export function DiscussionSidebarPane(props: DiscussionSidebarPaneProps) {
  return (
    <WorkspaceSidebarColumn width={props.width}>
      <DiscussionSidebarPaneContent {...props} />
    </WorkspaceSidebarColumn>
  );
}

function DiscussionSidebarPaneContent(props: DiscussionSidebarPaneProps) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabControls();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const { fabSize } = useAndroidControlSizing();
  const selectDetail = useSelectWorkspaceDetail();
  const selectedKey = useNavigationState(selectedDiscussionKeyFromState);
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const operableEnvironments = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const { runsByEnvironment, isLoading, errorMessage } = useAllWorkflowSnapshots();
  const actions = useDiscussionActions();
  const { canStartNewDiscussion, startNewDiscussion } = useStartNewDiscussion();
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  useSuppressAndroidHomeFab(props.visible);

  const floatingTabsClearance = floatingTabsEnabled
    ? Math.max(
        workspace?.bottomClearance ?? 0,
        insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize,
      )
    : (workspace?.bottomClearance ?? 0);
  const listPaddingBottom = Math.max(Math.max(insets.bottom, 20) + 16, floatingTabsClearance);

  const projectByKey = new Map(
    projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
  );
  const environmentLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.environmentLabel]),
  );
  const showEnvironmentLabel = environments.filter((env) => env.isEnabled).length > 1;

  const allDiscussions = collectSidebarDiscussions({ runsByEnvironment });
  const projectTitleOf = (item: SidebarDiscussionItem) =>
    projectByKey.get(scopedProjectKey(item.environmentId, item.projectId))?.title ?? null;
  const environmentLabelOf = (item: SidebarDiscussionItem) =>
    showEnvironmentLabel ? (environmentLabelById.get(item.environmentId) ?? null) : null;

  const trimmedQuery = props.searchQuery.trim();
  const searching = trimmedQuery.length > 0;

  const rows: SidebarDiscussionRow[] = [];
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

  const showErrorEmptyState =
    rows.length === 0 && !searching && !isLoading && errorMessage !== null;

  return (
    <View className="flex-1 bg-drawer">
      <WorkspaceListHeader
        accessibilityLabel={gt`T3 Code, Discussions`}
        onOpenEnvironments={props.onOpenEnvironmentSettings}
        onOpenSettings={props.onOpenSettings}
        sidebar={{
          width: props.width,
          visible: props.visible,
          onRequestVisibility: props.onRequestVisibility,
        }}
        search={{
          value: props.searchQuery,
          onChangeText: props.onSearchQueryChange,
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search discussions`,
        }}
        filter={{ customized: false, items: [] }}
      />
      {props.topSlot}
      {canStartNewDiscussion ? (
        <View className="px-3 pb-2 pt-1">
          <Button
            tone="primary"
            size="compact"
            icon="plus"
            label={gt`New discussion`}
            fullWidth
            onPress={startNewDiscussion}
          />
        </View>
      ) : null}
      {errorMessage !== null && !showErrorEmptyState ? (
        <View className="px-3 pb-1">
          <ErrorBanner message={errorMessage} />
        </View>
      ) : null}
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={{
          selectedKey,
          archivedExpanded,
          busyRunKey: actions.busyRunKey,
          operableCount: operableEnvironments.size,
        }}
        estimatedItemSize={76}
        recycleItems
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingBottom: listPaddingBottom,
        }}
        ListEmptyComponent={
          <View className="px-4 pt-8">
            {searching ? (
              <EmptyState
                variant="plain"
                title={gt`No matching discussions`}
                detail={gt`Try a different search term.`}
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
                detail={gt`One moment.`}
              />
            ) : (
              <EmptyState
                variant="plain"
                title={gt`No discussions yet`}
                detail={gt`Start a multi-agent room to compare models side by side.`}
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
          const itemKey = sidebarDiscussionKey(item.environmentId, item.run.runId);
          return (
            <DiscussionRow
              item={item}
              projectTitle={projectTitleOf(item)}
              environmentLabel={environmentLabelOf(item)}
              selected={itemKey === selectedKey}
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
    </View>
  );
}
