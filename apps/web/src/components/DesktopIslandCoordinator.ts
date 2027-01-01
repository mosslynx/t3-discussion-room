import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import { type EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopIslandAction,
  DesktopIslandBanner,
  DesktopIslandItem,
  DesktopIslandSnapshot,
  DesktopIslandTarget,
} from "@t3tools/contracts/ipc";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react";

import { playConfiguredNotificationCue } from "../appleNotificationAudio";
import { createNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  getClientSettings,
  persistClientSettingsPatch,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { resolveThreadOpenRoute } from "../lib/sideChatPane";
import { readThreadShell } from "../state/entities";
import { environmentSummaries } from "../state/presentation";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { hasDesktopNotifications, unlockNotificationAudio } from "../threadNotifications";
import { isThreadPoppedOut, revealThreadPopout } from "../threadPopoutStore";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { discussionSearchParamValue } from "./chat/discussion.logic";
import {
  buildDesktopIslandSnapshot,
  type DesktopIslandTransitionEvent,
  type DiscussionIslandBaseline,
  evaluateEnvironmentDiscussionsForIsland,
  evaluateEnvironmentThreadsForIsland,
  pickHighestPriorityTransition,
  resolveDesktopIslandLocale,
  sameDesktopIslandSnapshot,
  type ThreadIslandBaseline,
} from "./desktopIsland.logic";
import { openProjectDiscussion } from "./sidebar/discussionNavigation";

const PUBLISH_COALESCE_MS = 80;

interface WatchedIslandEnvironment {
  threads: ReadonlyArray<OrchestrationV2ThreadShell> | null;
  threadsHydrated: boolean;
  threadBaselines: ReadonlyMap<ThreadId, ThreadIslandBaseline>;
  discussionRuns: ReadonlyArray<WorkflowRun> | null;
  discussionsHydrated: boolean;
  discussionBaselines: ReadonlyMap<string, DiscussionIslandBaseline>;
  unsubscribeShell: () => void;
  unsubscribeRequests: () => void;
  unsubscribeWorkflows: (() => void) | null;
}

function sameIslandTargetKey(target: DesktopIslandTarget): string {
  return target.kind === "thread"
    ? `thread:${target.environmentId}:${target.threadId}`
    : `discussion:${target.environmentId}:${target.runId}`;
}

export function startDesktopIslandCoordinator(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const islandBridge = window.desktopBridge?.island;
  if (!islandBridge) return () => {};

  const watched = new Map<EnvironmentId, WatchedIslandEnvironment>();
  let projectTitlesByKey = new Map<string, string>();
  let activeBanner: DesktopIslandBanner | null = null;
  let lastPublishedSnapshot: DesktopIslandSnapshot | null = null;
  let bannerSequence = 0;
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  let bannerExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let recencyExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let currentItems: ReadonlyArray<DesktopIslandItem> = [];
  let disposed = false;

  const nextBannerId = () => `island-banner-${(bannerSequence += 1)}`;
  const handleNewThread = createNewThreadHandler(router);

  const resolveLocale = () =>
    resolveDesktopIslandLocale(
      getClientSettings().language,
      window.desktopBridge?.getPreferredSystemLanguages(),
      navigator.languages,
    );

  const clearBannerTimer = () => {
    if (bannerExpiryTimer !== null) {
      clearTimeout(bannerExpiryTimer);
      bannerExpiryTimer = null;
    }
  };

  const clearRecencyTimer = () => {
    if (recencyExpiryTimer !== null) {
      clearTimeout(recencyExpiryTimer);
      recencyExpiryTimer = null;
    }
  };

  const clearBanner = () => {
    clearBannerTimer();
    activeBanner = null;
  };

  const scheduleBannerExpiry = (banner: DesktopIslandBanner | null) => {
    clearBannerTimer();
    if (banner === null || disposed) return;
    const delayMs = Math.max(0, banner.expiresAtMs - Date.now()) + 16;
    bannerExpiryTimer = setTimeout(() => {
      bannerExpiryTimer = null;
      if (activeBanner?.id === banner.id) {
        activeBanner = null;
        schedulePublish(true);
      }
    }, delayMs);
  };

  const scheduleRecencyExpiry = (expiryMs: number | null) => {
    clearRecencyTimer();
    if (expiryMs === null || disposed) return;
    const delayMs = Math.max(50, expiryMs - Date.now()) + 50;
    recencyExpiryTimer = setTimeout(() => {
      recencyExpiryTimer = null;
      evaluateAll({ detectTransitions: false, immediatePublish: false });
    }, delayMs);
  };

  const openIslandTarget = (target: DesktopIslandTarget) => {
    if (target.kind === "thread") {
      const threadRef = scopeThreadRef(target.environmentId, ThreadId.make(target.threadId));
      if (revealThreadPopout(threadRef)) return;
      const shell =
        watched
          .get(target.environmentId)
          ?.threads?.find((thread) => thread.id === threadRef.threadId) ??
        readThreadShell(threadRef);
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: resolveThreadOpenRoute(threadRef, shell, false),
      });
      return;
    }

    window.focus();
    void window.desktopBridge?.revealWindow().catch(() => undefined);
    const discussionParam = discussionSearchParamValue(target.runId);
    const currentRoute = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (currentRoute?.kind === "server") {
      const currentShell = readThreadShell(currentRoute.threadRef);
      if (
        currentShell !== null &&
        !isThreadPoppedOut(currentRoute.threadRef) &&
        currentShell.environmentId === target.environmentId &&
        currentShell.projectId === target.projectId
      ) {
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(currentRoute.threadRef),
          search: { discussion: discussionParam },
        });
        return;
      }
    }

    const envShell = registry.get(environmentShell.stateValueAtom(target.environmentId));
    const candidates = Option.isSome(envShell.snapshot) ? envShell.snapshot.value.threads : [];
    let bestThread: OrchestrationV2ThreadShell | null = null;
    for (const candidate of candidates) {
      if (candidate.archivedAt !== null || candidate.deletedAt !== null) continue;
      if (candidate.projectId !== target.projectId) continue;
      if (!isListedThreadLineage(candidate.lineage)) continue;
      if (isThreadPoppedOut(scopeThreadRef(target.environmentId, candidate.id))) continue;
      if (
        bestThread === null ||
        candidate.updatedAt.epochMilliseconds > bestThread.updatedAt.epochMilliseconds
      ) {
        bestThread = candidate;
      }
    }

    if (bestThread !== null) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(target.environmentId, bestThread.id)),
        search: { discussion: discussionParam },
      });
      return;
    }

    void openProjectDiscussion({
      router,
      handleNewThread,
      projectRef: scopeProjectRef(target.environmentId, ProjectId.make(target.projectId)),
      runId: target.runId,
    });
  };

  const showDiscussionOsNotification = (banner: DesktopIslandBanner) => {
    const settings = getClientSettings();
    if (
      !hasDesktopNotifications(settings.notificationMode) ||
      (document.visibilityState === "visible" && document.hasFocus()) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    ) {
      return;
    }
    try {
      const notification = new Notification(banner.title, {
        body: `${banner.projectTitle} · ${banner.detail}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        openIslandTarget(banner.target);
      });
    } catch {
      // Ignore platforms where Notification rejects presentation.
    }
  };

  const flushPublish = () => {
    if (publishTimer !== null) {
      clearTimeout(publishTimer);
      publishTimer = null;
    }
    if (disposed) return;

    const nowMs = Date.now();
    if (activeBanner !== null && activeBanner.expiresAtMs <= nowMs) {
      clearBanner();
    }

    const settings = getClientSettings();
    const snapshot = buildDesktopIslandSnapshot({
      enabled: settings.desktopIslandEnabled,
      idleMode: settings.desktopIslandIdleMode,
      motionStyle: settings.desktopIslandMotionStyle,
      soundMuted: settings.desktopIslandSoundMuted,
      locale: resolveLocale(),
      items: currentItems,
      projectTitlesByKey,
      banner: activeBanner,
      nowMs,
    });

    if (sameDesktopIslandSnapshot(lastPublishedSnapshot, snapshot)) return;
    lastPublishedSnapshot = snapshot;
    void islandBridge.publishSnapshot(snapshot).catch(() => undefined);
  };

  const schedulePublish = (immediate = false) => {
    if (disposed) return;
    if (immediate) {
      flushPublish();
      return;
    }
    if (publishTimer !== null) return;
    publishTimer = setTimeout(flushPublish, PUBLISH_COALESCE_MS);
  };

  const refreshProjectTitles = () => {
    const next = new Map<string, string>();
    for (const project of registry.get(environmentProjects.projectsAtom)) {
      const label = scratchProjectDefaultLabel(project, mSource) ?? project.title;
      next.set(`${project.environmentId}:${project.id}`, label);
    }
    projectTitlesByKey = next;
  };

  const evaluateAll = (options?: {
    readonly detectTransitions?: boolean;
    readonly immediatePublish?: boolean;
  }) => {
    if (disposed) return;
    const nowMs = Date.now();
    const locale = resolveLocale();
    const settings = getClientSettings();
    const detectTransitions = options?.detectTransitions !== false;
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);

    const allThreadsByEnvironment = new Map<
      EnvironmentId,
      ReadonlyArray<OrchestrationV2ThreadShell>
    >();
    for (const [environmentId, entry] of watched) {
      if (entry.threads !== null) {
        allThreadsByEnvironment.set(environmentId, entry.threads);
      }
    }

    const nextItems: DesktopIslandItem[] = [];
    const transitions: DesktopIslandTransitionEvent[] = [];
    let earliestRecencyExpiryMs: number | null = null;
    const trackExpiry = (expiryMs: number | null) => {
      if (
        expiryMs !== null &&
        (earliestRecencyExpiryMs === null || expiryMs < earliestRecencyExpiryMs)
      ) {
        earliestRecencyExpiryMs = expiryMs;
      }
    };

    for (const [environmentId, entry] of watched) {
      const pendingSubagentRequests =
        entry.threads !== null || entry.discussionRuns !== null
          ? registry.get(environmentThreadShells.pendingSubagentRequestsAtom(environmentId))
          : new Map();

      if (entry.threads !== null) {
        const threadResult = evaluateEnvironmentThreadsForIsland({
          environmentId,
          threads: entry.threads,
          allThreadsByEnvironment,
          pendingSubagentRequests,
          delegatedUnderParent,
          projectTitlesByKey,
          previousBaselines: entry.threadBaselines,
          hydrated: detectTransitions && entry.threadsHydrated,
          locale,
          nowMs,
          nextBannerId,
        });
        entry.threadBaselines = threadResult.baselines;
        if (!entry.threadsHydrated) {
          entry.threadsHydrated = true;
        }
        nextItems.push(...threadResult.items);
        transitions.push(...threadResult.transitions);
        trackExpiry(threadResult.nextRecencyExpiryMs);
      }

      if (entry.discussionRuns !== null) {
        const discussionResult = evaluateEnvironmentDiscussionsForIsland({
          environmentId,
          runs: entry.discussionRuns,
          ...(entry.threads === null ? {} : { threads: entry.threads }),
          pendingSubagentRequests,
          projectTitlesByKey,
          previousBaselines: entry.discussionBaselines,
          hydrated: detectTransitions && entry.discussionsHydrated,
          locale,
          nowMs,
          nextBannerId,
        });
        entry.discussionBaselines = discussionResult.baselines;
        if (!entry.discussionsHydrated) {
          entry.discussionsHydrated = true;
        }
        nextItems.push(...discussionResult.items);
        transitions.push(...discussionResult.transitions);
        trackExpiry(discussionResult.nextRecencyExpiryMs);
      }
    }

    currentItems = nextItems;
    scheduleRecencyExpiry(earliestRecencyExpiryMs);

    // Clear an active attention banner once its target is no longer waiting on the user.
    if (activeBanner !== null && activeBanner.tone === "attention") {
      const targetKey = sameIslandTargetKey(activeBanner.target);
      const stillNeedsAttention = nextItems.some(
        (item) => sameIslandTargetKey(item.target) === targetKey && item.needsUser,
      );
      if (!stillNeedsAttention) {
        clearBanner();
      }
    }

    if (transitions.length > 0) {
      const eligibleBanners: DesktopIslandTransitionEvent[] = [];
      for (const transition of transitions) {
        if (transition.source === "discussion") {
          if (transition.cue === "completion") {
            if (!settings.desktopIslandSoundMuted && settings.desktopIslandNotifyCompletions) {
              void playConfiguredNotificationCue("completion");
            }
            if (settings.desktopIslandNotifyCompletions) {
              eligibleBanners.push(transition);
            }
            showDiscussionOsNotification(transition.banner);
          } else {
            if (!settings.desktopIslandSoundMuted) {
              void playConfiguredNotificationCue(transition.cue);
            }
            eligibleBanners.push(transition);
            showDiscussionOsNotification(transition.banner);
          }
          continue;
        }

        if (transition.cue === "completion") {
          if (
            settings.desktopIslandEnabled &&
            settings.desktopIslandNotifyCompletions &&
            !settings.desktopIslandSoundMuted
          ) {
            void playConfiguredNotificationCue("completion");
          }
          if (settings.desktopIslandNotifyCompletions) {
            eligibleBanners.push(transition);
          }
        } else {
          if (settings.desktopIslandEnabled && !settings.desktopIslandSoundMuted) {
            void playConfiguredNotificationCue(transition.cue);
          }
          eligibleBanners.push(transition);
        }
      }

      const topBannerEvent = pickHighestPriorityTransition(eligibleBanners);
      if (topBannerEvent !== null && settings.desktopIslandEnabled) {
        activeBanner = topBannerEvent.banner;
        scheduleBannerExpiry(activeBanner);
      }
    }

    schedulePublish(options?.immediatePublish === true);
  };

  const syncWorkflowSubscription = (
    environmentId: EnvironmentId,
    entry: WatchedIslandEnvironment,
  ) => {
    const configs = registry.get(environmentServerConfigsAtom);
    const workflowsEnabled = configs.get(environmentId)?.settings.workflowsEnabled === true;
    if (workflowsEnabled) {
      if (entry.unsubscribeWorkflows !== null) return;
      entry.unsubscribeWorkflows = registry.subscribe(
        serverEnvironment.workflowsLive({ environmentId, input: {} }),
        (result) => {
          const snapshot = AsyncResult.getOrElse(result, () => null);
          if (snapshot === null) return;
          if (entry.discussionRuns === snapshot.runs) return;
          entry.discussionRuns = snapshot.runs;
          evaluateAll();
        },
        { immediate: true },
      );
      return;
    }
    if (entry.unsubscribeWorkflows !== null) {
      entry.unsubscribeWorkflows();
      entry.unsubscribeWorkflows = null;
      entry.discussionRuns = null;
      entry.discussionsHydrated = false;
      entry.discussionBaselines = new Map();
      evaluateAll({ detectTransitions: false });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedIslandEnvironment => {
    const entry: WatchedIslandEnvironment = {
      threads: null,
      threadsHydrated: false,
      threadBaselines: new Map(),
      discussionRuns: null,
      discussionsHydrated: false,
      discussionBaselines: new Map(),
      unsubscribeShell: () => {},
      unsubscribeRequests: () => {},
      unsubscribeWorkflows: null,
    };

    entry.unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        if (shell.status === "live" && Option.isSome(shell.snapshot)) {
          const nextThreads = shell.snapshot.value.threads;
          if (entry.threads === nextThreads) return;
          entry.threads = nextThreads;
          evaluateAll();
        }
      },
      { immediate: true },
    );

    entry.unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      () => {
        if (entry.threads !== null) evaluateAll();
      },
    );

    syncWorkflowSubscription(environmentId, entry);
    return entry;
  };

  const syncEnvironments = () => {
    const environmentIds = registry.get(environmentSummaries.environmentIdsAtom);
    const activeIds = new Set(environmentIds);
    let removed = false;
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribeShell();
      entry.unsubscribeRequests();
      entry.unsubscribeWorkflows?.();
      watched.delete(environmentId);
      removed = true;
    }
    for (const environmentId of environmentIds) {
      const existing = watched.get(environmentId);
      if (existing) {
        syncWorkflowSubscription(environmentId, existing);
      } else {
        watched.set(environmentId, watchEnvironment(environmentId));
      }
    }
    if (removed) {
      evaluateAll({ detectTransitions: false });
    }
  };

  const handleAction = (action: DesktopIslandAction) => {
    switch (action.type) {
      case "open-target":
        openIslandTarget(action.target);
        return;
      case "open-main-window":
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        return;
      case "toggle-mute": {
        const nextMuted = !getClientSettings().desktopIslandSoundMuted;
        void persistClientSettingsPatch({ desktopIslandSoundMuted: nextMuted });
        if (!nextMuted) {
          void playConfiguredNotificationCue("completion", { force: true });
        }
        schedulePublish(true);
        return;
      }
      case "set-idle-mode":
        void persistClientSettingsPatch({ desktopIslandIdleMode: action.idleMode });
        schedulePublish(true);
        return;
      case "set-motion-style":
        void persistClientSettingsPatch({ desktopIslandMotionStyle: action.motionStyle });
        schedulePublish(true);
        return;
      case "hide-island":
        void persistClientSettingsPatch({ desktopIslandEnabled: false });
        schedulePublish(true);
        return;
      case "show-island":
        void persistClientSettingsPatch({ desktopIslandEnabled: true });
        schedulePublish(true);
        return;
      case "dismiss-banner":
        if (activeBanner !== null && activeBanner.id === action.bannerId) {
          clearBanner();
          schedulePublish(true);
        }
        return;
    }
  };

  if (!getClientSettings().desktopIslandSoundMuted) {
    unlockNotificationAudio();
  }

  refreshProjectTitles();
  syncEnvironments();

  const unsubscribeAction = islandBridge.onAction(handleAction);
  const unsubscribeProjects = registry.subscribe(environmentProjects.projectsAtom, () => {
    refreshProjectTitles();
    evaluateAll({ detectTransitions: false });
  });
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncEnvironments,
  );
  const unsubscribeServerConfigs = registry.subscribe(environmentServerConfigsAtom, () => {
    for (const [environmentId, entry] of watched) {
      syncWorkflowSubscription(environmentId, entry);
    }
  });
  const unsubscribeDelegated = registry.subscribe(
    environmentThreadShells.delegatedUnderParentAtom,
    () => evaluateAll({ detectTransitions: false }),
  );
  const unsubscribeSettings = subscribeClientSettings(() => {
    if (!getClientSettings().desktopIslandSoundMuted) {
      unlockNotificationAudio();
    }
    evaluateAll({ detectTransitions: false, immediatePublish: true });
  });
  const onLanguageChange = () => evaluateAll({ detectTransitions: false, immediatePublish: true });
  window.addEventListener("languagechange", onLanguageChange);

  // Publish initial state immediately so the desktop host knows enabled/idleMode/locale right away.
  evaluateAll({ detectTransitions: false, immediatePublish: true });

  return () => {
    disposed = true;
    if (publishTimer !== null) {
      clearTimeout(publishTimer);
      publishTimer = null;
    }
    clearBannerTimer();
    clearRecencyTimer();
    unsubscribeAction();
    unsubscribeProjects();
    unsubscribeEnvironmentIds();
    unsubscribeServerConfigs();
    unsubscribeDelegated();
    unsubscribeSettings();
    window.removeEventListener("languagechange", onLanguageChange);
    for (const entry of watched.values()) {
      entry.unsubscribeShell();
      entry.unsubscribeRequests();
      entry.unsubscribeWorkflows?.();
    }
    watched.clear();
  };
}
