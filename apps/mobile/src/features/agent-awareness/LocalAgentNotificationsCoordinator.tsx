import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { useProjects, useThreadShells } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentShell } from "../../state/shell";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useAllWorkflowSnapshots } from "../discussions/discussionState";
import {
  clearLocalAndroidAgentNotifications,
  deliverLocalAndroidAgentActivity,
  supportsLocalAndroidAgentNotifications,
} from "./androidNotifications";
import {
  createLocalAgentActivityTrackerState,
  reconcileLocalAgentActivity,
  resolveLocalNotificationCoordinatorAction,
  type LocalAgentActivityTrackerState,
} from "./localAgentActivity";
import { notificationStatusAtom } from "./notificationPermissions";

/**
 * Mirrors live threads and discussion rooms into Android's native Promoted Ongoing
 * notification and high-priority alert channels when T3 Connect cloud push is absent.
 */
export function LocalAgentNotificationsCoordinator() {
  if (
    hasCloudPublicConfig() ||
    Platform.OS !== "android" ||
    !supportsLocalAndroidAgentNotifications()
  ) {
    return null;
  }
  return <ActiveLocalAgentNotificationsCoordinator />;
}

const liveThreadEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return [];
  const ready: Array<EnvironmentId> = [];
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    if (get(environmentShell.stateValueAtom(environmentId)).status === "live") {
      ready.push(environmentId);
    }
  }
  return ready;
}).pipe(Atom.withLabel("mobile:local-notifications-live-thread-envs"));

function ActiveLocalAgentNotificationsCoordinator() {
  const resolveMessage = useMessages();
  const threads = useThreadShells();
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const workflows = useAllWorkflowSnapshots();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const liveThreadEnvironmentIds = useAtomValue(liveThreadEnvironmentIdsAtom);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const notificationStatus = useAtomValue(notificationStatusAtom);
  const [expiryTimestamp, setExpiryTimestamp] = useState<number | null>(null);
  const trackerRef = useRef<LocalAgentActivityTrackerState>(createLocalAgentActivityTrackerState());
  const disabledCleanedRef = useRef(false);

  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : null;
  const alertsEnabled =
    notificationStatus === "enabled" && preferences?.localNotificationsEnabled !== false;
  const notificationsOnlyWhenNeeded = preferences?.notificationsOnlyWhenNeeded === true;
  const ongoingEnabled =
    notificationStatus === "enabled" && preferences?.liveActivitiesEnabled !== false;
  const coordinatorAction = resolveLocalNotificationCoordinatorAction({
    preferencesReady,
    permissionStatus: notificationStatus,
    alertsEnabled,
    ongoingEnabled,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes deduplicated local thread and discussion activity snapshots to Android's native NotificationManager
  useEffect(() => {
    if (coordinatorAction === "wait") {
      return;
    }
    if (coordinatorAction === "clear") {
      if (!disabledCleanedRef.current) {
        clearLocalAndroidAgentNotifications();
        disabledCleanedRef.current = true;
      }
      trackerRef.current = createLocalAgentActivityTrackerState();
      return;
    }

    disabledCleanedRef.current = false;
    const enabledEnvironmentIds = new Set(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => environment.environmentId),
    );
    const environmentLabels = new Map(
      environments.map((environment) => [environment.environmentId, environment.environmentLabel]),
    );
    const discussions = workflows.runsByEnvironment.flatMap(([environmentId, runs]) =>
      runs.map((run) => ({ environmentId, run })),
    );
    const readyDiscussionEnvironmentIds = [...workflows.snapshotsByEnvironmentId.keys()];
    const nowMs = expiryTimestamp !== null ? Math.max(Date.now(), expiryTimestamp) : Date.now();
    const result = reconcileLocalAgentActivity(trackerRef.current, {
      threads,
      projects,
      discussions,
      environmentLabels,
      catalogReady: catalog.isReady,
      enabledEnvironmentIds,
      readyThreadEnvironmentIds: liveThreadEnvironmentIds,
      readyDiscussionEnvironmentIds,
      alertsEnabled,
      notificationsOnlyWhenNeeded,
      ongoingEnabled,
      nowMs,
      resolveMessage,
    });
    trackerRef.current = result.state;

    if (result.shouldDeliver) {
      for (const delivery of result.deliveries) {
        deliverLocalAndroidAgentActivity({
          alertsEnabled,
          ongoingEnabled,
          updateActivity: delivery.updateActivity,
          data: delivery.data,
        });
      }
    }

    if (result.nextExpiryMs !== null) {
      const targetExpiry = result.nextExpiryMs;
      const delayMs = Math.max(250, targetExpiry - nowMs + 50);
      const timer = setTimeout(() => {
        setExpiryTimestamp(targetExpiry + 1);
      }, delayMs);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [
    alertsEnabled,
    catalog.isReady,
    coordinatorAction,
    environments,
    expiryTimestamp,
    liveThreadEnvironmentIds,
    notificationsOnlyWhenNeeded,
    ongoingEnabled,
    projects,
    resolveMessage,
    threads,
    workflows.runsByEnvironment,
    workflows.snapshotsByEnvironmentId,
  ]);

  return null;
}
