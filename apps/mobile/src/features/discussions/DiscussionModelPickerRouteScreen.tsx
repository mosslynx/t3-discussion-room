import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useMemo } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { EmptyState } from "../../components/ui/EmptyState";
import { buildModelOptions, groupByProvider, serverConfigForCwd } from "../../lib/modelOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import type { DiscussionModelPickerRouteParams } from "./contracts";
import { ensureLockedSelectedModelOption, filterDiscussionPickerModels } from "./discussionHelpers";
import {
  clearDiscussionModelPickerSessionIfMatch,
  discussionModelPickerSessionAtom,
  updateDiscussionModelPickerSession,
} from "./discussionState";

export function DiscussionModelPickerRouteScreen({
  route,
}: StaticScreenProps<DiscussionModelPickerRouteParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const session = useAtomValue(discussionModelPickerSessionAtom);
  const rawRouteSessionId = route.params?.sessionId;
  const routeSessionId =
    typeof rawRouteSessionId === "string" && rawRouteSessionId.trim().length > 0
      ? rawRouteSessionId.trim()
      : null;
  const activeSession =
    session !== null && routeSessionId !== null && session.sessionId === routeSessionId
      ? session
      : null;

  const rawConfig = useEnvironmentServerConfig(activeSession?.environmentId ?? null);
  const config = serverConfigForCwd(rawConfig, activeSession?.cwd ?? null);
  const selectedModel = activeSession?.selectedModel ?? null;
  const projectId = activeSession?.projectId ?? null;
  const lockedProviderInstanceId = activeSession?.lockedProviderInstanceId;
  const strictInstanceLock = activeSession?.strictInstanceLock;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears only this route's picker session from the module atom when unmounting
  useEffect(() => {
    if (routeSessionId === null) return;
    return () => {
      clearDiscussionModelPickerSessionIfMatch(routeSessionId);
    };
  }, [routeSessionId]);

  const models = useMemo(() => {
    // Include hidden models before strict instance filtering, and preserve retired/removed
    // strictly-locked models so ThreadSettingsPickerScreen never falls back to cross-instance rebuilds.
    const built = buildModelOptions(
      config,
      selectedModel,
      lockedProviderInstanceId,
      projectId,
      true,
    );
    const filtered = filterDiscussionPickerModels(
      built,
      lockedProviderInstanceId,
      strictInstanceLock,
      selectedModel,
    );
    return ensureLockedSelectedModelOption({
      models: filtered,
      config,
      lockedProviderInstanceId,
      strictInstanceLock,
      selectedModel,
    });
  }, [config, selectedModel, lockedProviderInstanceId, projectId, strictInstanceLock]);
  const providerGroups = useMemo(() => groupByProvider(models), [models]);

  if (!activeSession || routeSessionId === null) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar
          title={gt`Model`}
          onBack={() => {
            if (navigation.canGoBack()) navigation.goBack();
          }}
        />
        <EmptyState
          variant="plain"
          title={gt`No model picker open`}
          detail={gt`Return to the discussion room to choose a model.`}
        />
      </View>
    );
  }

  const onUpdateRuntimeMode = activeSession.onUpdateRuntimeMode
    ? (runtimeMode: typeof activeSession.runtimeMode) => {
        if (activeSession.sessionId !== routeSessionId) return;
        updateDiscussionModelPickerSession((current) =>
          current && current.sessionId === routeSessionId ? { ...current, runtimeMode } : current,
        );
        activeSession.onUpdateRuntimeMode?.(runtimeMode);
      }
    : undefined;

  return (
    <ThreadSettingsPickerScreen
      environmentId={activeSession.environmentId}
      projectId={projectId}
      cwd={activeSession.cwd}
      {...(lockedProviderInstanceId ? { lockedProviderInstanceId } : {})}
      providerGroups={providerGroups}
      selectedModel={selectedModel}
      prompt=""
      onPromptChange={() => {}}
      onSelectModel={(option) => {
        if (activeSession.sessionId !== routeSessionId) return;
        if (strictInstanceLock && lockedProviderInstanceId !== undefined) {
          if (option.selection.instanceId !== lockedProviderInstanceId) return;
        }
        updateDiscussionModelPickerSession((current) =>
          current && current.sessionId === routeSessionId
            ? { ...current, selectedModel: option.selection }
            : current,
        );
        activeSession.onSelectModel(option.selection);
      }}
      onUpdateOptionSelections={(options) => {
        if (activeSession.sessionId !== routeSessionId) return;
        updateDiscussionModelPickerSession((current) =>
          current && current.sessionId === routeSessionId && current.selectedModel
            ? {
                ...current,
                selectedModel: { ...current.selectedModel, options },
              }
            : current,
        );
        activeSession.onUpdateOptionSelections(options);
      }}
      runtimeMode={activeSession.runtimeMode}
      onUpdateRuntimeMode={onUpdateRuntimeMode}
      onClose={() => {
        clearDiscussionModelPickerSessionIfMatch(routeSessionId);
        if (navigation.canGoBack()) navigation.goBack();
      }}
    />
  );
}
