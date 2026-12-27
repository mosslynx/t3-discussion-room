import { discussionDisplayTitle } from "@t3tools/client-runtime/discussion";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DISCUSSION_WORKFLOW,
  isDiscussionArchived,
  type WorkflowRun,
} from "@t3tools/contracts/workflow";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const TERMINAL_RETENTION_MS = 3 * 60 * 1000;
const RUNNING_LIFETIME_MS = 2 * 60 * 60 * 1000;
const MAX_ACTIVITY_ROWS = 5;
const DISCUSSION_IDLE_MESSAGE_WAIT = /^message-\d+$/;

export type LocalActivityPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed";

type TrackedItemKind = "thread" | "discussion";

interface ObservedItem {
  readonly key: string;
  readonly kind: TrackedItemKind;
  readonly environmentId: EnvironmentId;
  readonly group: string;
  readonly path: string;
  readonly title: string;
  readonly subtitle: string;
  readonly eventToken: string;
  readonly phase: LocalActivityPhase | "idle" | "cancelled";
  readonly phaseFromThreadSignal?: boolean;
  readonly sortTimestampMs: number;
}

interface RetainedTerminalItem {
  readonly key: string;
  readonly kind: TrackedItemKind;
  readonly environmentId: EnvironmentId;
  readonly group: string;
  readonly path: string;
  readonly title: string;
  readonly subtitle: string;
  readonly phase: "completed" | "failed";
  readonly finishedAtMs: number;
  readonly expiresAtMs: number;
}

interface CandidateRow {
  readonly key: string;
  readonly path: string;
  readonly title: string;
  readonly subtitle: string;
  readonly phase: LocalActivityPhase;
  readonly sortTimestampMs: number;
  readonly expiresAtMs: number | null;
}

interface PendingAlert {
  readonly id: string;
  readonly group: string;
  readonly path: string;
  readonly title: string;
  readonly body: string;
  readonly phase: "waiting_for_approval" | "waiting_for_input" | "completed" | "failed";
}

export type LocalNotificationPermissionStatus =
  | "checking"
  | "enabled"
  | "disabled"
  | "unsupported"
  | "error";

export type LocalNotificationCoordinatorAction = "wait" | "clear" | "reconcile";

export function resolveLocalNotificationCoordinatorAction(input: {
  readonly preferencesReady: boolean;
  readonly permissionStatus: LocalNotificationPermissionStatus;
  readonly alertsEnabled: boolean;
  readonly ongoingEnabled: boolean;
}): LocalNotificationCoordinatorAction {
  if (
    !input.preferencesReady ||
    input.permissionStatus === "checking" ||
    input.permissionStatus === "error"
  ) {
    return "wait";
  }
  if (
    input.permissionStatus === "disabled" ||
    input.permissionStatus === "unsupported" ||
    (!input.alertsEnabled && !input.ongoingEnabled)
  ) {
    return "clear";
  }
  return "reconcile";
}

interface TrackedItemPhase {
  readonly kind: TrackedItemKind;
  readonly environmentId: EnvironmentId;
  readonly phase: LocalActivityPhase | "idle" | "cancelled";
  readonly phaseFromThreadSignal?: boolean;
}

export interface LocalAgentActivityDelivery {
  readonly updateActivity: boolean;
  readonly data: Readonly<Record<string, string>>;
}

export interface LocalAgentActivityTrackerState {
  readonly sessionId: string;
  readonly hydratedThreadEnvironments: ReadonlySet<EnvironmentId>;
  readonly hydratedDiscussionEnvironments: ReadonlySet<EnvironmentId>;
  readonly itemPhases: ReadonlyMap<string, TrackedItemPhase>;
  readonly retainedTerminals: ReadonlyMap<string, RetainedTerminalItem>;
  readonly alertSeq: number;
  readonly lastActivitySignature: string | null;
}

export interface LocalAgentActivityInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly discussions: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly run: WorkflowRun;
  }>;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  /** True once the environment catalog has finished loading (including zero enabled envs). */
  readonly catalogReady?: boolean;
  /** Environments currently enabled; retained items for removed environments are pruned. */
  readonly enabledEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Environments whose live thread snapshot is currently ready (including empty). */
  readonly readyThreadEnvironmentIds?: ReadonlyArray<EnvironmentId>;
  /** Environments whose workflow/discussion snapshot is currently ready (including empty). */
  readonly readyDiscussionEnvironmentIds?: ReadonlyArray<EnvironmentId>;
  readonly alertsEnabled: boolean;
  readonly notificationsOnlyWhenNeeded: boolean;
  readonly ongoingEnabled: boolean;
  readonly nowMs: number;
  readonly resolveMessage?: MessageResolver;
}

export interface LocalAgentActivityResult {
  readonly state: LocalAgentActivityTrackerState;
  readonly deliveries: ReadonlyArray<LocalAgentActivityDelivery>;
  readonly shouldDeliver: boolean;
  readonly nextExpiryMs: number | null;
}

let nextSessionCounter = 0;

function generateSessionId(): string {
  nextSessionCounter += 1;
  return `${Date.now().toString(36)}-${nextSessionCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createLocalAgentActivityTrackerState(
  sessionId = generateSessionId(),
): LocalAgentActivityTrackerState {
  return {
    sessionId,
    hydratedThreadEnvironments: new Set(),
    hydratedDiscussionEnvironments: new Set(),
    itemPhases: new Map(),
    retainedTerminals: new Map(),
    alertSeq: 0,
    lastActivitySignature: null,
  };
}

function isActivePhase(phase: LocalActivityPhase | "idle" | "cancelled" | undefined): boolean {
  return (
    phase === "starting" ||
    phase === "running" ||
    phase === "waiting_for_approval" ||
    phase === "waiting_for_input"
  );
}

function phasePriority(phase: LocalActivityPhase): number {
  switch (phase) {
    case "waiting_for_approval":
      return 0;
    case "waiting_for_input":
      return 1;
    case "running":
      return 2;
    case "starting":
      return 3;
    case "failed":
      return 4;
    case "completed":
      return 5;
  }
}

/** Matches native `ActivityPhase.status` in `AgentActivityPresentation.kt`. */
function nativeRowStatus(phase: LocalActivityPhase): string {
  switch (phase) {
    case "starting":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Connecting";
    case "running":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Working";
    case "waiting_for_approval":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Approval";
    case "waiting_for_input":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Input";
    case "completed":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Done";
    case "failed":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol key matched by native AgentActivityPresentation.kt
      return "Failed";
  }
}

function alertPriority(phase: PendingAlert["phase"]): number {
  switch (phase) {
    case "waiting_for_approval":
      return 0;
    case "waiting_for_input":
      return 1;
    case "failed":
      return 2;
    case "completed":
      return 3;
  }
}

function sanitizeRowField(value: string, maxLength: number): string {
  return value
    .replace(/[\t\r\n]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function parseTimestampMs(iso: string | null | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function classifyThreadPhase(
  shell: EnvironmentThreadShell,
): LocalActivityPhase | "idle" | "cancelled" {
  if (shell.hasPendingApprovals) return "waiting_for_approval";
  if (shell.hasPendingUserInput) return "waiting_for_input";
  const runtimeStatus = shell.runtime?.status;
  if (runtimeStatus === "preparing" || runtimeStatus === "queued" || runtimeStatus === "starting") {
    return "starting";
  }
  if (runtimeStatus === "running" || runtimeStatus === "waiting" || shell.remoteWorking === true) {
    return "running";
  }
  if (runtimeStatus === "failed" || shell.latestRun?.status === "failed") {
    return "failed";
  }
  if (
    runtimeStatus === "interrupted" ||
    runtimeStatus === "cancelled" ||
    shell.latestRun?.status === "interrupted" ||
    shell.latestRun?.status === "cancelled"
  ) {
    return "cancelled";
  }
  return "idle";
}

function isDiscussionRunRunning(run: Pick<WorkflowRun, "status" | "detail">): boolean {
  if (run.status === "running") return true;
  if (run.status === "waiting") {
    const detail = run.detail?.trim() ?? "";
    return detail.length > 0 && !DISCUSSION_IDLE_MESSAGE_WAIT.test(detail);
  }
  return false;
}

function classifyDiscussionPhase(input: {
  readonly run: WorkflowRun;
  readonly hasMemberApproval: boolean;
  readonly hasMemberInput: boolean;
  readonly hasMemberRunning: boolean;
  readonly hasMemberStarting: boolean;
}): LocalActivityPhase | "idle" | "cancelled" {
  if (input.hasMemberApproval) return "waiting_for_approval";
  if (input.hasMemberInput || input.run.status === "paused") return "waiting_for_input";
  if (input.run.status === "stopped" || input.run.status === "cancelled") return "cancelled";
  if (isDiscussionRunRunning(input.run) || input.hasMemberRunning) return "running";
  if (input.hasMemberStarting) return "starting";
  return "idle";
}

function formatAlertBody(
  phase: PendingAlert["phase"],
  subtitle: string,
  resolveMessage: MessageResolver,
): string {
  const label =
    phase === "waiting_for_approval"
      ? resolveMessage(msg("Approval needed"))
      : phase === "waiting_for_input"
        ? resolveMessage(msg("Needs input"))
        : phase === "failed"
          ? resolveMessage(msg("Failed"))
          : resolveMessage(msg("Done"));
  return subtitle ? `${label} · ${subtitle}` : label;
}

function buildAlertId(input: {
  readonly sessionId: string;
  readonly seq: number;
  readonly key: string;
  readonly phase: PendingAlert["phase"];
  readonly eventToken: string;
}): string {
  const stable = input.eventToken.trim();
  return stable.length > 0
    ? `local:${input.sessionId}:${input.seq}:${input.key}:${input.phase}:${stable}`
    : `local:${input.sessionId}:${input.seq}:${input.key}:${input.phase}`;
}

export function reconcileLocalAgentActivity(
  previous: LocalAgentActivityTrackerState,
  input: LocalAgentActivityInput,
): LocalAgentActivityResult {
  const resolveMessage = input.resolveMessage ?? mSource;
  const projectTitleByKey = new Map<string, string>();
  for (const project of input.projects) {
    projectTitleByKey.set(`${project.environmentId}\0${project.id}`, project.title);
  }

  const discussionApprovalKeys = new Set<string>();
  const discussionInputKeys = new Set<string>();
  const discussionRunningKeys = new Set<string>();
  const discussionStartingKeys = new Set<string>();
  const removedKeys = new Set<string>();
  const observedItems: ObservedItem[] = [];
  const isEnvEnabled = (envId: EnvironmentId) =>
    input.enabledEnvironmentIds === undefined || input.enabledEnvironmentIds.has(envId);

  const nextHydratedThreadEnvs = new Set<EnvironmentId>();
  for (const envId of previous.hydratedThreadEnvironments) {
    if (isEnvEnabled(envId)) nextHydratedThreadEnvs.add(envId);
  }
  const nextHydratedDiscussionEnvs = new Set<EnvironmentId>();
  for (const envId of previous.hydratedDiscussionEnvironments) {
    if (isEnvEnabled(envId)) nextHydratedDiscussionEnvs.add(envId);
  }

  const explicitThreadReadiness = input.readyThreadEnvironmentIds !== undefined;
  const explicitDiscussionReadiness = input.readyDiscussionEnvironmentIds !== undefined;

  const currentReadyThreadEnvs = new Set<EnvironmentId>();
  if (explicitThreadReadiness) {
    for (const envId of input.readyThreadEnvironmentIds ?? []) {
      if (isEnvEnabled(envId)) {
        currentReadyThreadEnvs.add(envId);
        nextHydratedThreadEnvs.add(envId);
      }
    }
  } else {
    for (const shell of input.threads) {
      if (isEnvEnabled(shell.environmentId)) {
        currentReadyThreadEnvs.add(shell.environmentId);
        nextHydratedThreadEnvs.add(shell.environmentId);
      }
    }
  }

  const currentReadyDiscussionEnvs = new Set<EnvironmentId>();
  if (explicitDiscussionReadiness) {
    for (const envId of input.readyDiscussionEnvironmentIds ?? []) {
      if (isEnvEnabled(envId)) {
        currentReadyDiscussionEnvs.add(envId);
        nextHydratedDiscussionEnvs.add(envId);
      }
    }
  } else {
    for (const entry of input.discussions) {
      if (isEnvEnabled(entry.environmentId)) {
        currentReadyDiscussionEnvs.add(entry.environmentId);
        nextHydratedDiscussionEnvs.add(entry.environmentId);
      }
    }
  }

  for (const shell of input.threads) {
    if (!isEnvEnabled(shell.environmentId)) continue;
    if (explicitThreadReadiness && !currentReadyThreadEnvs.has(shell.environmentId)) {
      // Ignore cached or unready thread rows until the environment's live shell sync is ready.
      continue;
    }
    const threadItemKey = `thread:${shell.environmentId}\0${shell.id}`;
    if (shell.deletedAt !== null || shell.archivedAt !== null) {
      removedKeys.add(threadItemKey);
      continue;
    }
    if (shell.workflowRun?.discussion === true) {
      const runKey = `${shell.environmentId}\0${shell.workflowRun.runId}`;
      const memberPhase = classifyThreadPhase(shell);
      if (memberPhase === "waiting_for_approval") discussionApprovalKeys.add(runKey);
      else if (memberPhase === "waiting_for_input") discussionInputKeys.add(runKey);
      else if (memberPhase === "running") discussionRunningKeys.add(runKey);
      else if (memberPhase === "starting") discussionStartingKeys.add(runKey);
      continue;
    }

    const projectName =
      projectTitleByKey.get(`${shell.environmentId}\0${shell.projectId}`) ??
      input.environmentLabels.get(shell.environmentId) ??
      "";
    const envSegment = encodeURIComponent(String(shell.environmentId));
    const threadSegment = encodeURIComponent(String(shell.id));
    const eventToken = String(
      shell.runtime?.activeRunId ?? shell.latestRun?.runId ?? shell.runtime?.updatedAt ?? "",
    );
    observedItems.push({
      key: threadItemKey,
      kind: "thread",
      environmentId: shell.environmentId,
      group: `thread:${shell.environmentId}/${shell.id}`,
      path: `/threads/${envSegment}/${threadSegment}`,
      title: sanitizeRowField(shell.title || resolveMessage(msg("Thread")), 120),
      subtitle: sanitizeRowField(projectName, 120),
      eventToken,
      phase: classifyThreadPhase(shell),
      sortTimestampMs: parseTimestampMs(shell.runtime?.updatedAt ?? shell.updatedAt, input.nowMs),
    });
  }

  const discussionFallbackLabel = resolveMessage(msg("Discussion"));
  for (const entry of input.discussions) {
    if (!isEnvEnabled(entry.environmentId)) continue;
    if (explicitDiscussionReadiness && !currentReadyDiscussionEnvs.has(entry.environmentId)) {
      continue;
    }
    const runKey = `${entry.environmentId}\0${entry.run.runId}`;
    const discussionItemKey = `discussion:${runKey}`;
    if (
      entry.run.workflow !== DISCUSSION_WORKFLOW ||
      isDiscussionArchived(entry.run) ||
      entry.run.status === "skipped"
    ) {
      removedKeys.add(discussionItemKey);
      continue;
    }
    const envLabel = input.environmentLabels.get(entry.environmentId) ?? "";
    const subtitle = envLabel
      ? `${discussionFallbackLabel} · ${envLabel}`
      : discussionFallbackLabel;
    const envSegment = encodeURIComponent(String(entry.environmentId));
    const runSegment = encodeURIComponent(entry.run.runId);
    const prevTracked = previous.itemPhases.get(discussionItemKey);
    const threadSignalsUnavailable =
      explicitThreadReadiness && !currentReadyThreadEnvs.has(entry.environmentId);
    const hasMemberApproval = discussionApprovalKeys.has(runKey);
    const hasMemberInput = discussionInputKeys.has(runKey);
    const hasMemberRunning = discussionRunningKeys.has(runKey);
    const hasMemberStarting = discussionStartingKeys.has(runKey);
    let phase = classifyDiscussionPhase({
      run: entry.run,
      hasMemberApproval,
      hasMemberInput,
      hasMemberRunning,
      hasMemberStarting,
    });
    let phaseFromThreadSignal = hasMemberApproval || hasMemberInput;
    if (
      threadSignalsUnavailable &&
      isDiscussionRunRunning(entry.run) &&
      prevTracked?.phaseFromThreadSignal === true &&
      (prevTracked.phase === "waiting_for_approval" || prevTracked.phase === "waiting_for_input")
    ) {
      phase = prevTracked.phase;
      phaseFromThreadSignal = true;
    }
    observedItems.push({
      key: discussionItemKey,
      kind: "discussion",
      environmentId: entry.environmentId,
      group: `discussion:${entry.environmentId}/${entry.run.runId}`,
      path: `/discussions/${envSegment}/${runSegment}`,
      title: sanitizeRowField(
        discussionDisplayTitle(entry.run.title) || discussionFallbackLabel,
        120,
      ),
      subtitle: sanitizeRowField(subtitle, 120),
      eventToken: entry.run.updatedAt,
      phase,
      phaseFromThreadSignal,
      sortTimestampMs: parseTimestampMs(entry.run.updatedAt, input.nowMs),
    });
  }

  const presentKeys = new Set(observedItems.map((item) => item.key));
  const nextItemPhases = new Map<string, TrackedItemPhase>();
  for (const [key, prevTracked] of previous.itemPhases) {
    if (removedKeys.has(key) || !isEnvEnabled(prevTracked.environmentId)) continue;
    const currentKindReady =
      prevTracked.kind === "thread"
        ? currentReadyThreadEnvs.has(prevTracked.environmentId)
        : currentReadyDiscussionEnvs.has(prevTracked.environmentId);
    // While an enabled environment is temporarily resubscribing, preserve its last known
    // phases so reconnecting does not re-fire duplicate approval/input alerts.
    if (!currentKindReady) {
      nextItemPhases.set(key, prevTracked);
    }
  }
  const nextRetainedTerminals = new Map<string, RetainedTerminalItem>();
  for (const [key, retained] of previous.retainedTerminals) {
    if (removedKeys.has(key)) continue;
    if (
      input.enabledEnvironmentIds !== undefined &&
      !input.enabledEnvironmentIds.has(retained.environmentId)
    ) {
      continue;
    }
    const currentKindReady =
      retained.kind === "thread"
        ? currentReadyThreadEnvs.has(retained.environmentId)
        : currentReadyDiscussionEnvs.has(retained.environmentId);
    if (currentKindReady && !presentKeys.has(key)) {
      continue;
    }
    if (retained.expiresAtMs > input.nowMs) {
      nextRetainedTerminals.set(key, retained);
    }
  }

  let alertSeq = previous.alertSeq;
  const candidateAlerts: PendingAlert[] = [];
  const activeRows: CandidateRow[] = [];

  for (const item of observedItems) {
    nextItemPhases.set(item.key, {
      kind: item.kind,
      environmentId: item.environmentId,
      phase: item.phase,
      ...(item.phaseFromThreadSignal ? { phaseFromThreadSignal: true } : {}),
    });
    const prevPhase = previous.itemPhases.get(item.key)?.phase;
    const kindHydrated =
      item.kind === "thread"
        ? previous.hydratedThreadEnvironments.has(item.environmentId)
        : previous.hydratedDiscussionEnvironments.has(item.environmentId);

    if (isActivePhase(item.phase)) {
      nextRetainedTerminals.delete(item.key);
      activeRows.push({
        key: item.key,
        path: item.path,
        title: item.title,
        subtitle: item.subtitle,
        phase: item.phase as LocalActivityPhase,
        sortTimestampMs: item.sortTimestampMs,
        expiresAtMs: null,
      });

      const alertHydrated = item.phaseFromThreadSignal
        ? kindHydrated && previous.hydratedThreadEnvironments.has(item.environmentId)
        : kindHydrated;
      if (
        alertHydrated &&
        (item.phase === "waiting_for_approval" || item.phase === "waiting_for_input") &&
        prevPhase !== item.phase
      ) {
        alertSeq += 1;
        candidateAlerts.push({
          id: buildAlertId({
            sessionId: previous.sessionId,
            seq: alertSeq,
            key: item.key,
            phase: item.phase,
            eventToken: item.eventToken,
          }),
          group: item.group,
          path: item.path,
          title: item.title,
          body: formatAlertBody(item.phase, item.subtitle, resolveMessage),
          phase: item.phase,
        });
      }
      continue;
    }

    if (item.phase === "cancelled") {
      nextRetainedTerminals.delete(item.key);
      continue;
    }

    if (kindHydrated && isActivePhase(prevPhase)) {
      const terminalPhase: "completed" | "failed" =
        item.phase === "failed" ? "failed" : "completed";
      nextRetainedTerminals.set(item.key, {
        key: item.key,
        kind: item.kind,
        environmentId: item.environmentId,
        group: item.group,
        path: item.path,
        title: item.title,
        subtitle: item.subtitle,
        phase: terminalPhase,
        finishedAtMs: input.nowMs,
        expiresAtMs: input.nowMs + TERMINAL_RETENTION_MS,
      });

      if (terminalPhase === "failed" || !input.notificationsOnlyWhenNeeded) {
        alertSeq += 1;
        candidateAlerts.push({
          id: buildAlertId({
            sessionId: previous.sessionId,
            seq: alertSeq,
            key: item.key,
            phase: terminalPhase,
            eventToken: item.eventToken,
          }),
          group: item.group,
          path: item.path,
          title: item.title,
          body: formatAlertBody(terminalPhase, item.subtitle, resolveMessage),
          phase: terminalPhase,
        });
      }
    }
  }

  const allRows: CandidateRow[] = [
    ...activeRows,
    ...[...nextRetainedTerminals.values()].map((retained): CandidateRow => ({
      key: retained.key,
      path: retained.path,
      title: retained.title,
      subtitle: retained.subtitle,
      phase: retained.phase,
      sortTimestampMs: retained.finishedAtMs,
      expiresAtMs: retained.expiresAtMs,
    })),
  ];

  allRows.sort((left, right) => {
    const priorityDiff = phasePriority(left.phase) - phasePriority(right.phase);
    if (priorityDiff !== 0) return priorityDiff;
    if (right.sortTimestampMs !== left.sortTimestampMs) {
      return right.sortTimestampMs - left.sortTimestampMs;
    }
    return left.key.localeCompare(right.key);
  });

  const visibleRows = allRows.slice(0, MAX_ACTIVITY_ROWS);
  const activeCount = activeRows.length;
  const attentionCount = activeRows.filter(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  ).length;
  const hasActive = activeCount > 0;
  const topRow = visibleRows[0] ?? null;

  candidateAlerts.sort((left, right) => alertPriority(left.phase) - alertPriority(right.phase));
  const alertsToSend = input.alertsEnabled ? candidateAlerts : [];

  let nextExpiryMs: number | null = null;
  for (const retained of nextRetainedTerminals.values()) {
    if (nextExpiryMs === null || retained.expiresAtMs < nextExpiryMs) {
      nextExpiryMs = retained.expiresAtMs;
    }
  }

  const activityPayload: Record<string, string> = {
    t3_kind: "agent_activity",
    active: hasActive ? "true" : "false",
  };

  if (topRow !== null) {
    activityPayload.activity_phase = topRow.phase;
    activityPayload.activity_path = topRow.path;
    activityPayload.activity_active_count = String(activeCount);
    activityPayload.activity_attention_count = String(attentionCount);
    for (let index = 0; index < visibleRows.length; index += 1) {
      const row = visibleRows[index]!;
      activityPayload[`activity_line_${index}`] =
        `${nativeRowStatus(row.phase)}\t${row.title}\t${row.subtitle}`;
    }
    if (!hasActive) {
      let latestExpiry = 0;
      for (const row of visibleRows) {
        if (row.expiresAtMs !== null && row.expiresAtMs > latestExpiry) {
          latestExpiry = row.expiresAtMs;
        }
      }
      if (latestExpiry > 0) {
        activityPayload.activity_expires_at = String(latestExpiry);
      }
    }
  }

  const activitySignature = [
    input.ongoingEnabled ? "1" : "0",
    activityPayload.active,
    activityPayload.activity_phase ?? "",
    activityPayload.activity_path ?? "",
    activityPayload.activity_active_count ?? "",
    activityPayload.activity_attention_count ?? "",
    activityPayload.activity_expires_at ?? "",
    activityPayload.activity_line_0 ?? "",
    activityPayload.activity_line_1 ?? "",
    activityPayload.activity_line_2 ?? "",
    activityPayload.activity_line_3 ?? "",
    activityPayload.activity_line_4 ?? "",
  ].join("\u001f");

  const initialSnapshotComplete =
    input.catalogReady === true &&
    (input.enabledEnvironmentIds !== undefined
      ? [...input.enabledEnvironmentIds].every(
          (envId) =>
            (!explicitThreadReadiness || currentReadyThreadEnvs.has(envId)) &&
            (!explicitDiscussionReadiness || currentReadyDiscussionEnvs.has(envId)),
        )
      : (!explicitThreadReadiness || currentReadyThreadEnvs.size > 0) &&
        (!explicitDiscussionReadiness || currentReadyDiscussionEnvs.size > 0));

  const anyHydratedEnvReconnecting =
    (explicitThreadReadiness &&
      [...previous.hydratedThreadEnvironments].some(
        (envId) => isEnvEnabled(envId) && !currentReadyThreadEnvs.has(envId),
      )) ||
    (explicitDiscussionReadiness &&
      [...previous.hydratedDiscussionEnvironments].some(
        (envId) => isEnvEnabled(envId) && !currentReadyDiscussionEnvs.has(envId),
      ));

  const activityChanged =
    activitySignature !== previous.lastActivitySignature &&
    !(topRow === null && anyHydratedEnvReconnecting) &&
    (previous.lastActivitySignature !== null || topRow !== null || initialSnapshotComplete);

  const deliveries: Array<LocalAgentActivityDelivery> = [];
  if (activityChanged) {
    const primaryAlert = alertsToSend[0] ?? null;
    const primaryPayload: Record<string, string> = {
      ...activityPayload,
      updated_at: String(input.nowMs),
    };
    if (hasActive && topRow !== null) {
      primaryPayload.activity_expires_at = String(input.nowMs + RUNNING_LIFETIME_MS);
    }
    if (primaryAlert !== null) {
      primaryPayload.alert_id = primaryAlert.id;
      primaryPayload.alert_group = primaryAlert.group;
      primaryPayload.alert_path = primaryAlert.path;
      primaryPayload.alert_title = primaryAlert.title;
      primaryPayload.alert_body = primaryAlert.body;
    }
    deliveries.push({ updateActivity: true, data: primaryPayload });

    for (let index = 1; index < alertsToSend.length; index += 1) {
      const extraAlert = alertsToSend[index]!;
      deliveries.push({
        updateActivity: false,
        data: {
          t3_kind: "agent_activity",
          updated_at: String(input.nowMs),
          alert_id: extraAlert.id,
          alert_group: extraAlert.group,
          alert_path: extraAlert.path,
          alert_title: extraAlert.title,
          alert_body: extraAlert.body,
        },
      });
    }
  } else {
    for (const alert of alertsToSend) {
      deliveries.push({
        updateActivity: false,
        data: {
          t3_kind: "agent_activity",
          updated_at: String(input.nowMs),
          alert_id: alert.id,
          alert_group: alert.group,
          alert_path: alert.path,
          alert_title: alert.title,
          alert_body: alert.body,
        },
      });
    }
  }

  return {
    state: {
      sessionId: previous.sessionId,
      hydratedThreadEnvironments: nextHydratedThreadEnvs,
      hydratedDiscussionEnvironments: nextHydratedDiscussionEnvs,
      itemPhases: nextItemPhases,
      retainedTerminals: nextRetainedTerminals,
      alertSeq,
      lastActivitySignature: activityChanged ? activitySignature : previous.lastActivitySignature,
    },
    deliveries,
    shouldDeliver: deliveries.length > 0,
    nextExpiryMs: nextRetainedTerminals.size > 0 ? nextExpiryMs : null,
  };
}
