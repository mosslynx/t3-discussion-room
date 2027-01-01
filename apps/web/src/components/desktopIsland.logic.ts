import {
  collectSidebarDiscussions,
  discussionDisplayTitle,
  discussionLifecycleStatus,
  discussionSortTimestampMs,
} from "@t3tools/client-runtime/discussion";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopIslandBanner,
  DesktopIslandItem,
  DesktopIslandItemStatus,
  DesktopIslandProjectGroup,
  DesktopIslandSnapshot,
  DesktopIslandTarget,
} from "@t3tools/contracts/ipc";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { DesktopIslandIdleMode, DesktopIslandMotionStyle } from "@t3tools/contracts/settings";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import type { NotificationCueKind } from "../appleNotificationAudio";
import { resolveWebLocaleSelection } from "../i18n/locales";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import { isSnoozedForNotification } from "./ThreadNotificationCoordinator.logic";

export type DesktopIslandLocale = "zh" | "en";

export const COMPLETED_RECENCY_WINDOW_MS = 15 * 60 * 1000;
export const FAILED_RECENCY_WINDOW_MS = 20 * 60 * 1000;
export const COMPLETION_BANNER_DURATION_MS = 4_500;
export const ATTENTION_BANNER_DURATION_MS = 5_500;
export const ERROR_BANNER_DURATION_MS = 5_500;
const MAX_PROGRESS_DETAIL_CHARS = 72;
const MAX_RECENT_TERMINAL_ITEMS_PER_PROJECT = 3;

const STAGE_CONFIRMATION_PAUSE_PATTERN =
  /\b(?:paused?|confirm(?:ation)?|awaiting\s+(?:user|confirmation|approval)|stage\s+confirmation)\b|等待.*确认|待确认|请确认|暂停等待|进入下一阶段前暂停/i;

const DISCUSSION_PROGRESS_PATTERNS = [
  /(?:^|[\s(（·\-:])(?:(?:round|stage|step|pass|turn|phase)\s*|第\s*)(\d+)\s*\/\s*(\d+)(?:\s*(?:轮|阶段|步))?(?=$|[\s)）·\-:,，。])/i,
  /(?:^|[\s(（·\-:])(\d+)\s*\/\s*(\d+)\s*(?:replied|replies|speakers|members|done|completed|steps|stages|rounds|位已回复|已回复|轮|阶段|步)(?=$|[\s)）·\-:,，。])/i,
  /(?:^|[\s(（·\-:])(?:round|stage|step|pass|turn|phase)\s+(\d+)\s+of\s+(\d+)(?=$|[\s)）·\-:,，。])/i,
] as const;

function clampRunningProgressRatio(ratio: number): number {
  return Math.min(0.96, Math.max(0.06, ratio));
}

interface DiscussionStepLiveSummary {
  readonly hasAttention: boolean;
  readonly hasRunning: boolean;
  readonly summaryRunning: boolean;
  readonly runningMemberNames: ReadonlyArray<string>;
  readonly completedInWaveCount: number;
  readonly activeWaveMemberCount: number;
  readonly earliestActiveStartedAtMs: number | null;
}

const DISCUSSION_STEP_TITLE_PREFIX = /^Discussion\s*·\s*/i;
const DISCUSSION_STEP_VISIBILITY_SUFFIX = /\s*·\s*(?:public|single|independent|group)$/i;

function extractDiscussionStepMemberName(rawTitle: string): {
  readonly memberName: string | null;
  readonly isSummary: boolean;
} {
  const trimmed = rawTitle.trim();
  if (!DISCUSSION_STEP_TITLE_PREFIX.test(trimmed)) {
    return { memberName: null, isSummary: false };
  }
  const body = trimmed
    .replace(DISCUSSION_STEP_TITLE_PREFIX, "")
    .replace(DISCUSSION_STEP_VISIBILITY_SUFFIX, "")
    .trim();
  if (!body) return { memberName: null, isSummary: false };
  if (/^summary$/i.test(body)) {
    return { memberName: null, isSummary: true };
  }
  return { memberName: body, isSummary: false };
}

function summarizeDiscussionStepThreads(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly stepThreads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly pendingSubagentRequests?: ReadonlyMap<ThreadId, PendingSubagentRequest> | undefined;
}): DiscussionStepLiveSummary {
  let hasAttention = false;
  let hasRunning = false;
  let summaryRunning = false;
  let earliestActiveStartedAtMs: number | null = null;
  const runningMembers = new Set<string>();
  const memberStates = new Map<
    string,
    {
      running: boolean;
      latestStartedAtMs: number | null;
      latestCompletedAtMs: number | null;
    }
  >();

  for (const rawThread of input.stepThreads) {
    if (rawThread.archivedAt !== null || rawThread.deletedAt !== null) continue;
    if (rawThread.workflowRun?.runId !== input.runId) continue;

    const subReq = input.pendingSubagentRequests?.get(rawThread.id) ?? null;
    const presented = presentThreadShell(input.environmentId, rawThread, subReq);
    const listStatus = resolveThreadListStatus(presented);
    const attention = isAttentionListStatus(listStatus);
    const running = isRunningListStatus(listStatus);
    const { memberName, isSummary } = extractDiscussionStepMemberName(rawThread.title);
    const started =
      rawThread.activityRunStartedAt?.epochMilliseconds ??
      rawThread.latestRunStartedAt?.epochMilliseconds ??
      rawThread.latestRunRequestedAt?.epochMilliseconds ??
      null;

    if (attention) hasAttention = true;
    if (running || attention) {
      hasRunning = true;
      if (
        started !== null &&
        Number.isFinite(started) &&
        (earliestActiveStartedAtMs === null || started < earliestActiveStartedAtMs)
      ) {
        earliestActiveStartedAtMs = started;
      }
      if (isSummary || /^summary-\d+$/i.test(rawThread.workflowRun?.step ?? "")) {
        summaryRunning = true;
      } else if (memberName) {
        runningMembers.add(memberName);
      }
    }

    if (memberName) {
      const completedMs = rawThread.latestRunCompletedAt?.epochMilliseconds ?? null;
      const existing = memberStates.get(memberName);
      memberStates.set(memberName, {
        running: (existing?.running ?? false) || running || attention,
        latestStartedAtMs:
          started !== null &&
          Number.isFinite(started) &&
          (existing?.latestStartedAtMs === null ||
            existing?.latestStartedAtMs === undefined ||
            started > existing.latestStartedAtMs)
            ? started
            : (existing?.latestStartedAtMs ?? null),
        latestCompletedAtMs:
          completedMs !== null &&
          Number.isFinite(completedMs) &&
          (existing?.latestCompletedAtMs === null ||
            existing?.latestCompletedAtMs === undefined ||
            completedMs > existing.latestCompletedAtMs)
            ? completedMs
            : (existing?.latestCompletedAtMs ?? null),
      });
    }
  }

  let completedInWaveCount = 0;
  let activeWaveMemberCount = runningMembers.size;
  let earliestWaveStartedAtMs = earliestActiveStartedAtMs;
  if (earliestActiveStartedAtMs !== null && runningMembers.size > 0) {
    let runningCount = 0;
    let doneCount = 0;
    for (const state of memberStates.values()) {
      if (state.running) {
        runningCount += 1;
      } else if (
        state.latestCompletedAtMs !== null &&
        state.latestCompletedAtMs >= earliestActiveStartedAtMs - 1_000 &&
        (state.latestStartedAtMs === null ||
          state.latestStartedAtMs >= earliestActiveStartedAtMs - 10_000)
      ) {
        doneCount += 1;
        if (
          state.latestStartedAtMs !== null &&
          (earliestWaveStartedAtMs === null || state.latestStartedAtMs < earliestWaveStartedAtMs)
        ) {
          earliestWaveStartedAtMs = state.latestStartedAtMs;
        }
      }
    }
    completedInWaveCount = doneCount;
    activeWaveMemberCount = runningCount + doneCount;
  }

  return {
    hasAttention,
    hasRunning,
    summaryRunning,
    runningMemberNames: [...runningMembers],
    completedInWaveCount,
    activeWaveMemberCount,
    earliestActiveStartedAtMs: earliestWaveStartedAtMs,
  };
}

function resolveDiscussionStartedAtMs(
  run: Pick<WorkflowRun, "status" | "startedAt" | "updatedAt" | "progress">,
  updatedAtMs: number,
  stepSummary: DiscussionStepLiveSummary,
): number | null {
  if (stepSummary.earliestActiveStartedAtMs !== null) {
    return stepSummary.earliestActiveStartedAtMs;
  }
  const stepStartedAt = run.progress?.step?.startedAt;
  if (stepStartedAt) {
    const parsed = Date.parse(stepStartedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const runStartedAt = Date.parse(run.startedAt);
  if (run.status === "running" && Number.isFinite(runStartedAt)) {
    return runStartedAt;
  }
  if (Number.isFinite(updatedAtMs) && updatedAtMs > 0) return updatedAtMs;
  return Number.isFinite(runStartedAt) ? runStartedAt : null;
}

function resolveDiscussionProgressRatio(
  run: Pick<WorkflowRun, "detail" | "progress">,
  stepSummary: DiscussionStepLiveSummary,
): number | null {
  const rawDetail = run.detail?.trim() ?? "";
  const activeStepName =
    rawDetail.replace(/^(?:agent|sleep|queue)\s+/i, "") || (run.progress?.step?.name ?? "");

  if (stepSummary.summaryRunning || /^summary-\d+$/i.test(activeStepName)) {
    return 0.88;
  }

  if (
    stepSummary.activeWaveMemberCount >= 2 &&
    stepSummary.completedInWaveCount > 0 &&
    stepSummary.completedInWaveCount < stepSummary.activeWaveMemberCount
  ) {
    // Reserve one slot for round summary/convergence so e.g. 1/3 replied -> 25%, 2/3 -> 50%.
    return clampRunningProgressRatio(
      stepSummary.completedInWaveCount / (stepSummary.activeWaveMemberCount + 1),
    );
  }

  if (!rawDetail) return null;
  for (const pattern of DISCUSSION_PROGRESS_PATTERNS) {
    const match = pattern.exec(rawDetail);
    if (!match) continue;
    const current = Number.parseInt(match[1] ?? "", 10);
    const total = Number.parseInt(match[2] ?? "", 10);
    if (
      Number.isFinite(current) &&
      Number.isFinite(total) &&
      total > 0 &&
      total <= 100 &&
      current >= 0 &&
      current <= total
    ) {
      return clampRunningProgressRatio(current / total);
    }
  }
  return null;
}

function formatDiscussionHumanProgressDetail(input: {
  readonly run: Pick<WorkflowRun, "detail" | "progress">;
  readonly phase: DiscussionIslandPhase;
  readonly stepSummary: DiscussionStepLiveSummary;
  readonly locale: DesktopIslandLocale;
}): string | null {
  const { run, phase, stepSummary, locale } = input;
  const zh = locale === "zh";
  const copy = ISLAND_COPY[locale];
  const rawDetail = run.detail?.trim() ?? "";

  const formatRoundLabel = (roundNumber: number): string =>
    zh ? `第 ${roundNumber} 轮` : `${copy.detailDiscussionRoundWord} ${roundNumber}`;

  const idleMsgMatch = /^message-(\d+)$/i.exec(rawDetail);
  if (idleMsgMatch) {
    const completedRound = Number.parseInt(idleMsgMatch[1] ?? "", 10);
    if (phase !== "running" && Number.isFinite(completedRound) && completedRound > 0) {
      return zh
        ? `已完成第 ${completedRound} 轮讨论`
        : `${formatRoundLabel(completedRound)} · ${copy.statusCompleted}`;
    }
    if (phase === "running" && Number.isFinite(completedRound) && completedRound >= 0) {
      const roundLabel = formatRoundLabel(completedRound + 1);
      if (stepSummary.runningMemberNames.length > 0) {
        const names = stepSummary.runningMemberNames.slice(0, 3).join(zh ? "、" : ", ");
        return `${roundLabel} · ${names} ${copy.detailDiscussionRespondingSuffix}`;
      }
      return `${roundLabel} · ${copy.detailDiscussionInProgress}`;
    }
    return null;
  }

  const agentMatch = /^agent\s+(\S+)$/i.exec(rawDetail);
  const stepToken = agentMatch ? agentMatch[1]! : (run.progress?.step?.name ?? "");

  const summaryMatch = /^summary-(\d+)$/i.exec(stepToken);
  if (summaryMatch || (phase === "running" && stepSummary.summaryRunning)) {
    const turnIdx = summaryMatch ? Number.parseInt(summaryMatch[1] ?? "", 10) : NaN;
    const roundPrefix =
      Number.isFinite(turnIdx) && turnIdx >= 0 ? `${formatRoundLabel(turnIdx + 1)} · ` : "";
    return `${roundPrefix}${copy.detailDiscussionSummarizing}`;
  }

  const replyMatch = /^reply-(\d+)-(\d+)-(\d+)$/i.exec(stepToken);
  if (replyMatch) {
    const turnIdx = Number.parseInt(replyMatch[1] ?? "", 10);
    const passIdx = Number.parseInt(replyMatch[2] ?? "", 10);
    const roundPart =
      Number.isFinite(turnIdx) && turnIdx >= 0
        ? formatRoundLabel(turnIdx + 1)
        : copy.detailDiscussionCurrentRound;
    const passPart =
      Number.isFinite(passIdx) && passIdx > 0
        ? ` · ${copy.detailDiscussionFollowUpWord} #${passIdx}`
        : "";
    const wavePart =
      stepSummary.activeWaveMemberCount >= 2 && stepSummary.completedInWaveCount > 0
        ? ` · ${stepSummary.completedInWaveCount}/${stepSummary.activeWaveMemberCount} ${copy.detailDiscussionRepliedSuffix}`
        : "";
    if (stepSummary.runningMemberNames.length > 0) {
      const names = stepSummary.runningMemberNames.slice(0, 3).join(zh ? "、" : ", ");
      const more = stepSummary.runningMemberNames.length > 3 ? (zh ? " 等" : "…") : "";
      return `${roundPart}${passPart}${wavePart} · ${names}${more} ${copy.detailDiscussionRespondingSuffix}`;
    }
    return `${roundPart}${passPart}${wavePart} · ${copy.detailDiscussionMembersDiscussing}`;
  }

  if (/^(?:agent|sleep|queue)\s+/i.test(rawDetail)) {
    if (/verdict|autopilot|review/i.test(stepToken)) {
      return copy.detailDiscussionStageReview;
    }
    if (stepSummary.runningMemberNames.length > 0) {
      const names = stepSummary.runningMemberNames.slice(0, 3).join(zh ? "、" : ", ");
      return `${names} ${copy.detailDiscussionSpeakingSuffix}`;
    }
    return copy.detailDiscussionInProgress;
  }

  if (/^publish$/i.test(rawDetail)) {
    return copy.detailDiscussionPublishConfirm;
  }

  if (phase === "running" && stepSummary.runningMemberNames.length > 0) {
    const names = stepSummary.runningMemberNames.slice(0, 3).join(zh ? "、" : ", ");
    return `${names} ${copy.detailDiscussionSpeakingSuffix}`;
  }

  return cleanIslandSnippet(run.detail);
}

export type DiscussionIslandPhase =
  | "running"
  | "paused"
  | "waiting"
  | "completed"
  | "failed"
  | "archived"
  | "ignored";

export type ThreadIslandPhase = "running" | "attention" | "completed" | "failed" | "idle";

export interface ThreadIslandBaseline {
  readonly phase: ThreadIslandPhase;
  readonly attentionKey: string | null;
  readonly lastCompletedRunId: string | null;
  readonly lastFailedRunId: string | null;
}

export interface DiscussionIslandBaseline {
  readonly phase: DiscussionIslandPhase;
  readonly detail: string | null;
  readonly updatedAtMs: number;
}

export interface DesktopIslandTransitionEvent {
  readonly source: "thread" | "discussion";
  readonly cue: NotificationCueKind;
  readonly banner: DesktopIslandBanner;
  readonly updatedAtMs: number;
}

export function resolveDesktopIslandLocale(
  language: string,
  systemLocales?: ReadonlyArray<string>,
  browserLocales?: ReadonlyArray<string>,
): DesktopIslandLocale {
  const selection = resolveWebLocaleSelection(language, browserLocales ?? [], systemLocales ?? []);
  return selection.catalogLocale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function cleanIslandSnippet(
  raw: string | null | undefined,
  maxChars = MAX_PROGRESS_DETAIL_CHARS,
): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[#>*\-\s]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function isStageConfirmationPauseDetail(detail: string | null | undefined): boolean {
  if (!detail) return false;
  return STAGE_CONFIRMATION_PAUSE_PATTERN.test(detail);
}

export function classifyDiscussionPhase(
  run: Pick<WorkflowRun, "status" | "endedAt" | "tags" | "detail" | "progress">,
  stepSummary?: Pick<DiscussionStepLiveSummary, "hasAttention" | "hasRunning">,
): DiscussionIslandPhase {
  const lifecycle = discussionLifecycleStatus(run);
  if (lifecycle === "archived") return "archived";
  if (run.status === "cancelled" || run.status === "skipped") return "ignored";
  if (stepSummary?.hasAttention) return "paused";
  if (lifecycle === "paused") return "paused";
  if (lifecycle === "ended") {
    if (run.status === "stopped") return "failed";
    if (run.status === "completed") return "completed";
    return "ignored";
  }
  if (lifecycle === "running" || stepSummary?.hasRunning) return "running";
  if (
    isStageConfirmationPauseDetail(run.detail) ||
    run.detail?.trim() === "publish" ||
    run.progress?.step?.kind === "ask"
  ) {
    return "paused";
  }
  return "waiting";
}

function isAttentionListStatus(status: ThreadListStatus): boolean {
  return (
    status === "approval" ||
    status === "input" ||
    status === "action" ||
    status === "request" ||
    status === "limited"
  );
}

function isRunningListStatus(status: ThreadListStatus): boolean {
  return (
    status === "working" ||
    status === "preparing" ||
    status === "waiting" ||
    status === "connecting" ||
    status === "reconnecting"
  );
}

const ISLAND_COPY = {
  zh: {
    statusApproval: "待审批",
    statusInput: "待回答",
    statusRequest: "待处理",
    statusLimited: "受限",
    statusFailed: "失败",
    statusQueued: "排队中",
    statusStarting: "准备中",
    statusWaiting: "等待中",
    statusWorking: "实施中",
    statusCompleted: "已完成",
    bannerApprovalNeeded: "需要审批",
    bannerUsageLimit: "达到使用限额",
    bannerWaitingReply: "等待你确认",
    bannerThreadCompleted: "实施已完成",
    bannerThreadFailed: "任务执行失败",
    detailWaitingApproval: "等待你批准工具操作",
    detailUsageLimit: "达到使用限额，需切换或等待恢复",
    detailWaitingResponse: "等待你的回答或确认",
    untitledThread: "未命名线程",
    kindThread: "实施",
    kindDiscussion: "讨论室",
    untitledDiscussion: "多智能体讨论",
    bannerDiscussionConfirm: "讨论室等待你确认",
    bannerDiscussionCompleted: "讨论室本轮已完成",
    bannerDiscussionFailed: "讨论室执行异常",
    statusDiscussing: "讨论中",
    statusDiscussionConfirm: "待确认",
    detailDiscussionConfirm: "等待你的确认",
    detailDiscussionRoundWord: "轮",
    detailDiscussionCurrentRound: "当前轮",
    detailDiscussionFollowUpWord: "接话",
    detailDiscussionRepliedSuffix: "位已发言",
    detailDiscussionRespondingSuffix: "思考中",
    detailDiscussionSpeakingSuffix: "思考发言中",
    detailDiscussionMembersDiscussing: "成员讨论中",
    detailDiscussionInProgress: "讨论进行中",
    detailDiscussionSummarizing: "正在汇总本轮结论",
    detailDiscussionStageReview: "正在评估阶段审查结论",
    detailDiscussionPublishConfirm: "等待你确认发布选项",
    statusDiscussionFailed: "异常",
    statusDiscussionRoundDone: "本轮完成",
    headlineIdle: "T3 空闲",
  },
  en: {
    statusApproval: "Needs approval",
    statusInput: "Needs input",
    statusRequest: "Guest request",
    statusLimited: "Usage limited",
    statusFailed: "Failed",
    statusQueued: "Queued",
    statusStarting: "Starting",
    statusWaiting: "Waiting",
    statusWorking: "Working",
    statusCompleted: "Completed",
    bannerApprovalNeeded: "Approval needed",
    bannerUsageLimit: "Usage limit reached",
    bannerWaitingReply: "Waiting for your reply",
    bannerThreadCompleted: "Implementation completed",
    bannerThreadFailed: "Task failed",
    detailWaitingApproval: "Waiting for approval",
    detailUsageLimit: "Usage limit reached",
    detailWaitingResponse: "Waiting for your response",
    untitledThread: "Untitled thread",
    kindThread: "Thread",
    kindDiscussion: "Discussion",
    untitledDiscussion: "Discussion",
    bannerDiscussionConfirm: "Discussion needs confirmation",
    bannerDiscussionCompleted: "Discussion round completed",
    bannerDiscussionFailed: "Discussion failed",
    statusDiscussing: "Discussing",
    statusDiscussionConfirm: "Needs confirmation",
    detailDiscussionConfirm: "Waiting for confirmation",
    detailDiscussionRoundWord: "Round",
    detailDiscussionCurrentRound: "Current round",
    detailDiscussionFollowUpWord: "Follow-up",
    detailDiscussionRepliedSuffix: "replied",
    detailDiscussionRespondingSuffix: "responding",
    detailDiscussionSpeakingSuffix: "responding",
    detailDiscussionMembersDiscussing: "Members discussing",
    detailDiscussionInProgress: "Discussion in progress",
    detailDiscussionSummarizing: "Summarizing conclusion",
    detailDiscussionStageReview: "Evaluating stage review",
    detailDiscussionPublishConfirm: "Waiting for publish confirmation",
    statusDiscussionFailed: "Failed",
    statusDiscussionRoundDone: "Round finished",
    headlineIdle: "T3 Idle",
  },
} as const satisfies Record<DesktopIslandLocale, Record<string, string>>;

function threadStatusLabel(
  listStatus: ThreadListStatus,
  rawThread: OrchestrationV2ThreadShell,
  locale: DesktopIslandLocale,
): string {
  const copy = ISLAND_COPY[locale];
  if (listStatus === "approval") return copy.statusApproval;
  if (listStatus === "input" || listStatus === "action") return copy.statusInput;
  if (listStatus === "request") return copy.statusRequest;
  if (listStatus === "limited") return copy.statusLimited;
  if (listStatus === "failed") return copy.statusFailed;
  if (rawThread.status === "queued") return copy.statusQueued;
  if (listStatus === "preparing" || rawThread.status === "starting") return copy.statusStarting;
  if (listStatus === "waiting") return copy.statusWaiting;
  if (isRunningListStatus(listStatus)) return copy.statusWorking;
  return copy.statusCompleted;
}

function threadAttentionBannerTitle(
  listStatus: ThreadListStatus,
  locale: DesktopIslandLocale,
): string {
  const copy = ISLAND_COPY[locale];
  if (listStatus === "approval") return copy.bannerApprovalNeeded;
  if (listStatus === "limited") return copy.bannerUsageLimit;
  return copy.bannerWaitingReply;
}

function resolveThreadProgressDetail(
  rawThread: OrchestrationV2ThreadShell,
  listStatus: ThreadListStatus,
  locale: DesktopIslandLocale,
): string | null {
  const copy = ISLAND_COPY[locale];
  const tasks = rawThread.pendingBackgroundTasks ?? [];
  if (isAttentionListStatus(listStatus)) {
    const userActionTask = tasks.find((task) => task.needsUserAction === true);
    const taskSnippet = cleanIslandSnippet(userActionTask?.description ?? userActionTask?.command);
    if (taskSnippet) return taskSnippet;
    if (listStatus === "limited") {
      const limitErr = cleanIslandSnippet(rawThread.lastError);
      if (limitErr) return limitErr;
    }
    const messageSnippet = cleanIslandSnippet(rawThread.latestVisibleMessage?.text);
    if (messageSnippet) return messageSnippet;
    if (listStatus === "approval") return copy.detailWaitingApproval;
    if (listStatus === "limited") return copy.detailUsageLimit;
    return copy.detailWaitingResponse;
  }

  if (isRunningListStatus(listStatus)) {
    const activeTask =
      tasks.find((task) => task.kind === "command" && (task.description || task.command)) ??
      tasks.find((task) => task.description || task.command);
    const taskSnippet = cleanIslandSnippet(activeTask?.description ?? activeTask?.command);
    if (taskSnippet) return taskSnippet;
    const goalSnippet = cleanIslandSnippet(rawThread.goal?.lastCheck ?? rawThread.goal?.objective);
    if (goalSnippet) return goalSnippet;
    return cleanIslandSnippet(rawThread.latestVisibleMessage?.text);
  }

  if (listStatus === "failed") {
    return (
      cleanIslandSnippet(rawThread.lastError) ??
      cleanIslandSnippet(rawThread.latestVisibleMessage?.text)
    );
  }

  if (rawThread.latestVisibleMessage?.role === "assistant") {
    return cleanIslandSnippet(rawThread.latestVisibleMessage.text);
  }
  return cleanIslandSnippet(rawThread.latestVisibleMessage?.text);
}

function formatSubagentSummary(input: {
  readonly runningCount: number;
  readonly attentionCount: number;
  readonly crossProjectTitles: ReadonlyArray<string>;
  readonly locale: DesktopIslandLocale;
}): string | null {
  const { runningCount, attentionCount, crossProjectTitles, locale } = input;
  if (runningCount <= 0 && attentionCount <= 0) return null;

  const shownProjects = crossProjectTitles.slice(0, 3);
  const projectList =
    shownProjects.length > 0
      ? `${shownProjects.join(locale === "zh" ? "、" : ", ")}${crossProjectTitles.length > 3 ? "…" : ""}`
      : "";
  const projectSuffix = projectList ? ` · ${projectList}` : "";

  if (locale === "zh") {
    if (attentionCount > 0 && runningCount > 0) {
      return `${runningCount} 个子代理运行中 · ${attentionCount} 个待确认${projectSuffix}`;
    }
    if (attentionCount > 0) {
      return `${attentionCount} 个子代理待确认${projectSuffix}`;
    }
    return `${runningCount} 个子代理运行中${projectSuffix}`;
  }

  if (attentionCount > 0 && runningCount > 0) {
    return `${runningCount} subagent${runningCount === 1 ? "" : "s"} running · ${attentionCount} need input${projectSuffix}`;
  }
  if (attentionCount > 0) {
    return `${attentionCount} subagent${attentionCount === 1 ? " needs" : "s need"} input${projectSuffix}`;
  }
  return `${runningCount} subagent${runningCount === 1 ? "" : "s"} running${projectSuffix}`;
}

export interface EvaluateEnvironmentThreadsInput {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly allThreadsByEnvironment?: ReadonlyMap<
    EnvironmentId,
    ReadonlyArray<OrchestrationV2ThreadShell>
  >;
  readonly pendingSubagentRequests: ReadonlyMap<ThreadId, PendingSubagentRequest>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly projectTitlesByKey: ReadonlyMap<string, string>;
  readonly previousBaselines: ReadonlyMap<ThreadId, ThreadIslandBaseline>;
  readonly hydrated: boolean;
  readonly locale: DesktopIslandLocale;
  readonly nowMs: number;
  readonly nextBannerId: () => string;
}

export interface EvaluateEnvironmentThreadsResult {
  readonly items: ReadonlyArray<DesktopIslandItem>;
  readonly baselines: ReadonlyMap<ThreadId, ThreadIslandBaseline>;
  readonly transitions: ReadonlyArray<DesktopIslandTransitionEvent>;
  readonly nextRecencyExpiryMs: number | null;
}

function resolveProjectTitle(
  projectTitlesByKey: ReadonlyMap<string, string>,
  environmentId: EnvironmentId,
  projectId: string,
): string {
  return projectTitlesByKey.get(`${environmentId}:${projectId}`) ?? projectId;
}

export function evaluateEnvironmentThreadsForIsland(
  input: EvaluateEnvironmentThreadsInput,
): EvaluateEnvironmentThreadsResult {
  const {
    environmentId,
    threads,
    pendingSubagentRequests,
    delegatedUnderParent,
    projectTitlesByKey,
    previousBaselines,
    hydrated,
    locale,
    nowMs,
    nextBannerId,
  } = input;

  const topLevelRaw: OrchestrationV2ThreadShell[] = [];
  const topLevelIds = new Set<ThreadId>();

  for (const rawThread of threads) {
    if (rawThread.archivedAt !== null || rawThread.deletedAt !== null) continue;
    if (rawThread.lineage.workflowStep === true) continue;
    if (
      isShownUnderParent(
        { environmentId, threadId: rawThread.id },
        rawThread.lineage,
        delegatedUnderParent,
      )
    ) {
      continue;
    }
    topLevelRaw.push(rawThread);
    topLevelIds.add(rawThread.id);
  }

  // Roll up direct, nested, and cross-environment delegated child subagents under their top-level thread.
  const subagentsByParent = new Map<
    ThreadId,
    Array<{ readonly environmentId: EnvironmentId; readonly raw: OrchestrationV2ThreadShell }>
  >();
  const addChild = (
    parentId: ThreadId,
    childEnvironmentId: EnvironmentId,
    childRaw: OrchestrationV2ThreadShell,
  ) => {
    const list = subagentsByParent.get(parentId);
    if (list) list.push({ environmentId: childEnvironmentId, raw: childRaw });
    else subagentsByParent.set(parentId, [{ environmentId: childEnvironmentId, raw: childRaw }]);
  };

  for (const rawThread of threads) {
    if (rawThread.archivedAt !== null || rawThread.deletedAt !== null) continue;
    if (topLevelIds.has(rawThread.id)) continue;
    if (rawThread.lineage.relationshipToParent === "subagent") {
      const parentId =
        rawThread.lineage.parentThreadId !== null &&
        topLevelIds.has(rawThread.lineage.parentThreadId)
          ? rawThread.lineage.parentThreadId
          : topLevelIds.has(rawThread.lineage.rootThreadId)
            ? rawThread.lineage.rootThreadId
            : null;
      if (parentId !== null) {
        addChild(parentId, environmentId, rawThread);
      }
    }
  }

  if (input.allThreadsByEnvironment) {
    for (const [otherEnvId, otherThreads] of input.allThreadsByEnvironment) {
      for (const otherRaw of otherThreads) {
        if (otherRaw.archivedAt !== null || otherRaw.deletedAt !== null) continue;
        if (
          otherRaw.delegatedFrom?.environmentId === environmentId &&
          topLevelIds.has(otherRaw.delegatedFrom.threadId)
        ) {
          addChild(otherRaw.delegatedFrom.threadId, otherEnvId, otherRaw);
        }
      }
    }
  }

  const items: DesktopIslandItem[] = [];
  const baselines = new Map<ThreadId, ThreadIslandBaseline>();
  const transitions: DesktopIslandTransitionEvent[] = [];
  let nextRecencyExpiryMs: number | null = null;
  const trackExpiry = (expiryMs: number) => {
    if (expiryMs > nowMs && (nextRecencyExpiryMs === null || expiryMs < nextRecencyExpiryMs)) {
      nextRecencyExpiryMs = expiryMs;
    }
  };

  for (const rawThread of topLevelRaw) {
    const subagentRequest = pendingSubagentRequests.get(rawThread.id) ?? null;
    const thread: EnvironmentThreadShell = presentThreadShell(
      environmentId,
      rawThread,
      subagentRequest,
    );
    let listStatus = resolveThreadListStatus(thread);
    if (listStatus === "ready" && thread.latestRun?.status === "failed") {
      listStatus = "failed";
    }

    const children = subagentsByParent.get(rawThread.id) ?? [];
    let runningChildren = 0;
    let attentionChildren = 0;
    let completedChildren = 0;
    let failedChildren = 0;
    const crossProjectTitles: string[] = [];
    const seenCrossProjects = new Set<string>();
    const seenChildIds = new Set<string>();

    for (const child of children) {
      const childKey = `${child.environmentId}:${child.raw.id}`;
      if (seenChildIds.has(childKey)) continue;
      seenChildIds.add(childKey);
      const childShell = presentThreadShell(child.environmentId, child.raw, null);
      const childStatus = resolveThreadListStatus(childShell);
      const childAttention = isAttentionListStatus(childStatus);
      const childRunning = isRunningListStatus(childStatus);
      if (!childAttention && !childRunning) {
        if (childStatus === "failed" || childShell.latestRun?.status === "failed") {
          failedChildren += 1;
        } else if (
          child.raw.status === "completed" ||
          (childStatus === "ready" && childShell.latestRun?.status === "completed")
        ) {
          completedChildren += 1;
        }
        continue;
      }
      if (childAttention) attentionChildren += 1;
      else runningChildren += 1;
      if (child.raw.projectId !== rawThread.projectId || child.environmentId !== environmentId) {
        const title = resolveProjectTitle(
          projectTitlesByKey,
          child.environmentId,
          child.raw.projectId,
        );
        if (!seenCrossProjects.has(title)) {
          seenCrossProjects.add(title);
          crossProjectTitles.push(title);
        }
      }
    }

    const pendingSubagentTaskCount = (rawThread.pendingBackgroundTasks ?? []).filter(
      (task) => task.kind === "subagent",
    ).length;
    const effectiveRunningSubagents = Math.max(
      runningChildren,
      rawThread.runningSubagentCount ?? 0,
      pendingSubagentTaskCount,
    );
    const activeSubagents = effectiveRunningSubagents + attentionChildren;
    const totalSubagents = activeSubagents + completedChildren + failedChildren;
    const completedSubagents = completedChildren;
    const subagentSummary = formatSubagentSummary({
      runningCount: effectiveRunningSubagents,
      attentionCount: attentionChildren,
      crossProjectTitles,
      locale,
    });

    const needsAttention = isAttentionListStatus(listStatus);
    const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
    const attentionKey = !needsAttention
      ? null
      : requestId !== null
        ? `${listStatus}:${requestId}`
        : `${thread.latestRun?.runId ?? ""}:${listStatus}`;

    const isQuietOrStopped =
      rawThread.latestRunStopRequested === true || rawThread.latestRunQuiet === true;
    const completedSettled =
      listStatus === "ready" &&
      thread.latestRun?.status === "completed" &&
      !monitorHoldsWakeCompletion(rawThread) &&
      !isQuietOrStopped;
    const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
    const completedAtMs = Number.isFinite(parsedCompletedAt)
      ? parsedCompletedAt
      : rawThread.updatedAt.epochMilliseconds;
    const updatedAtMs = rawThread.updatedAt.epochMilliseconds;

    let phase: ThreadIslandPhase = "idle";
    if (needsAttention) phase = "attention";
    else if (isRunningListStatus(listStatus)) phase = "running";
    else if (listStatus === "failed") phase = "failed";
    else if (completedSettled) phase = "completed";

    const prior = previousBaselines.get(rawThread.id);
    const currentRunId = thread.latestRun?.runId ?? null;
    const nextBaseline: ThreadIslandBaseline = {
      phase,
      attentionKey,
      lastCompletedRunId:
        phase === "completed" ? currentRunId : (prior?.lastCompletedRunId ?? null),
      lastFailedRunId: phase === "failed" ? currentRunId : (prior?.lastFailedRunId ?? null),
    };
    baselines.set(rawThread.id, nextBaseline);

    const projectTitle = resolveProjectTitle(
      projectTitlesByKey,
      environmentId,
      rawThread.projectId,
    );
    const target: DesktopIslandTarget = {
      kind: "thread",
      environmentId,
      projectId: rawThread.projectId,
      threadId: rawThread.id,
    };
    const copy = ISLAND_COPY[locale];
    const displayTitle = thread.title.trim() || copy.untitledThread;

    const snoozed = isSnoozedForNotification(
      thread,
      phase === "completed" ? completedAtMs : null,
      nowMs,
    );

    if (hydrated && !snoozed && !isQuietOrStopped) {
      if (phase === "attention" && attentionKey !== null && prior?.attentionKey !== attentionKey) {
        const detailSnippet = resolveThreadProgressDetail(rawThread, listStatus, locale);
        transitions.push({
          source: "thread",
          cue: "attention",
          updatedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "attention",
            projectTitle,
            title: threadAttentionBannerTitle(listStatus, locale),
            detail:
              detailSnippet && detailSnippet !== displayTitle
                ? `${displayTitle} · ${detailSnippet}`
                : displayTitle,
            target,
            expiresAtMs: nowMs + ATTENTION_BANNER_DURATION_MS,
          },
        });
      } else if (
        prior !== undefined &&
        (prior.phase === "running" || prior.phase === "attention") &&
        phase === "completed" &&
        currentRunId !== null &&
        currentRunId !== prior.lastCompletedRunId
      ) {
        transitions.push({
          source: "thread",
          cue: "completion",
          updatedAtMs: completedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "completion",
            projectTitle,
            title: copy.bannerThreadCompleted,
            detail: displayTitle,
            target,
            expiresAtMs: nowMs + COMPLETION_BANNER_DURATION_MS,
          },
        });
      } else if (
        prior !== undefined &&
        prior.phase === "running" &&
        phase === "failed" &&
        currentRunId !== null &&
        currentRunId !== prior.lastFailedRunId
      ) {
        const errorSnippet = cleanIslandSnippet(rawThread.lastError);
        transitions.push({
          source: "thread",
          cue: "error",
          updatedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "error",
            projectTitle,
            title: copy.bannerThreadFailed,
            detail: errorSnippet ? `${displayTitle} · ${errorSnippet}` : displayTitle,
            target,
            expiresAtMs: nowMs + ERROR_BANNER_DURATION_MS,
          },
        });
      }
    }

    let itemStatus: DesktopIslandItemStatus | null = null;
    let itemUpdatedAtMs = updatedAtMs;
    if (phase === "attention") {
      itemStatus = "attention";
    } else if (phase === "running") {
      itemStatus = "running";
    } else if (phase === "failed" && nowMs - updatedAtMs <= FAILED_RECENCY_WINDOW_MS) {
      itemStatus = "failed";
      trackExpiry(updatedAtMs + FAILED_RECENCY_WINDOW_MS);
    } else if (phase === "completed" && nowMs - completedAtMs <= COMPLETED_RECENCY_WINDOW_MS) {
      itemStatus = "completed";
      itemUpdatedAtMs = completedAtMs;
      trackExpiry(completedAtMs + COMPLETED_RECENCY_WINDOW_MS);
    }

    if (itemStatus !== null) {
      const rawStartedAtMs =
        rawThread.activityRunStartedAt?.epochMilliseconds ??
        rawThread.latestRunStartedAt?.epochMilliseconds ??
        rawThread.latestRunRequestedAt?.epochMilliseconds ??
        updatedAtMs;
      const startedAtMs =
        itemStatus === "running" && Number.isFinite(rawStartedAtMs) ? rawStartedAtMs : null;
      const progressRatio =
        itemStatus === "completed"
          ? 1
          : itemStatus === "running" && totalSubagents > 0
            ? clampRunningProgressRatio(completedSubagents / totalSubagents)
            : null;
      items.push({
        id: `thread:${environmentId}:${rawThread.id}`,
        target,
        title: displayTitle,
        kindLabel: copy.kindThread,
        status: itemStatus,
        statusLabel: threadStatusLabel(listStatus, rawThread, locale),
        progressDetail: resolveThreadProgressDetail(rawThread, listStatus, locale),
        subagentSummary,
        progressRatio,
        startedAtMs,
        updatedAtMs: itemUpdatedAtMs,
        needsUser: itemStatus === "attention",
      });
    }
  }

  return {
    items,
    baselines,
    transitions,
    nextRecencyExpiryMs,
  };
}

export interface EvaluateEnvironmentDiscussionsInput {
  readonly environmentId: EnvironmentId;
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly threads?: ReadonlyArray<OrchestrationV2ThreadShell> | undefined;
  readonly pendingSubagentRequests?: ReadonlyMap<ThreadId, PendingSubagentRequest> | undefined;
  readonly projectTitlesByKey: ReadonlyMap<string, string>;
  readonly previousBaselines: ReadonlyMap<string, DiscussionIslandBaseline>;
  readonly hydrated: boolean;
  readonly locale: DesktopIslandLocale;
  readonly nowMs: number;
  readonly nextBannerId: () => string;
}

export interface EvaluateEnvironmentDiscussionsResult {
  readonly items: ReadonlyArray<DesktopIslandItem>;
  readonly baselines: ReadonlyMap<string, DiscussionIslandBaseline>;
  readonly transitions: ReadonlyArray<DesktopIslandTransitionEvent>;
  readonly nextRecencyExpiryMs: number | null;
}

export function evaluateEnvironmentDiscussionsForIsland(
  input: EvaluateEnvironmentDiscussionsInput,
): EvaluateEnvironmentDiscussionsResult {
  const {
    environmentId,
    runs,
    projectTitlesByKey,
    previousBaselines,
    hydrated,
    locale,
    nowMs,
    nextBannerId,
  } = input;

  const discussions = collectSidebarDiscussions({
    runsByEnvironment: [[environmentId, runs]],
  });

  const items: DesktopIslandItem[] = [];
  const baselines = new Map<string, DiscussionIslandBaseline>();
  const transitions: DesktopIslandTransitionEvent[] = [];
  let nextRecencyExpiryMs: number | null = null;
  const trackExpiry = (expiryMs: number) => {
    if (expiryMs > nowMs && (nextRecencyExpiryMs === null || expiryMs < nextRecencyExpiryMs)) {
      nextRecencyExpiryMs = expiryMs;
    }
  };

  const copy = ISLAND_COPY[locale];

  const stepThreads = (input.threads ?? []).filter(
    (rawThread) =>
      rawThread.lineage.workflowStep === true || rawThread.workflowRun?.discussion === true,
  );

  for (const discussion of discussions) {
    const { run, projectId } = discussion;
    const stepSummary = summarizeDiscussionStepThreads({
      environmentId,
      runId: run.runId,
      stepThreads,
      pendingSubagentRequests: input.pendingSubagentRequests,
    });
    const phase = classifyDiscussionPhase(run, stepSummary);
    if (phase === "archived" || phase === "ignored") continue;

    const updatedAtMs = discussionSortTimestampMs(run);
    const title = discussionDisplayTitle(run.title) || copy.untitledDiscussion;
    const detailSnippet = formatDiscussionHumanProgressDetail({
      run,
      phase,
      stepSummary,
      locale,
    });
    const projectTitle = resolveProjectTitle(projectTitlesByKey, environmentId, projectId);
    const target: DesktopIslandTarget = {
      kind: "discussion",
      environmentId,
      projectId,
      runId: run.runId,
    };

    const prior = previousBaselines.get(run.runId);
    baselines.set(run.runId, {
      phase,
      detail: run.detail,
      updatedAtMs,
    });

    if (hydrated) {
      const enteredStageConfirmation =
        phase === "paused" &&
        (prior?.phase !== "paused" ||
          (prior.detail !== run.detail && isStageConfirmationPauseDetail(run.detail)));

      if (enteredStageConfirmation) {
        transitions.push({
          source: "discussion",
          cue: "attention",
          updatedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "attention",
            projectTitle,
            title: copy.bannerDiscussionConfirm,
            detail: detailSnippet ? `${title} · ${detailSnippet}` : title,
            target,
            expiresAtMs: nowMs + ATTENTION_BANNER_DURATION_MS,
          },
        });
      } else if (prior?.phase === "running" && (phase === "waiting" || phase === "completed")) {
        transitions.push({
          source: "discussion",
          cue: "completion",
          updatedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "completion",
            projectTitle,
            title: copy.bannerDiscussionCompleted,
            detail: detailSnippet ? `${title} · ${detailSnippet}` : title,
            target,
            expiresAtMs: nowMs + COMPLETION_BANNER_DURATION_MS,
          },
        });
      } else if (prior?.phase === "running" && phase === "failed") {
        transitions.push({
          source: "discussion",
          cue: "error",
          updatedAtMs,
          banner: {
            id: nextBannerId(),
            tone: "error",
            projectTitle,
            title: copy.bannerDiscussionFailed,
            detail: detailSnippet ? `${title} · ${detailSnippet}` : title,
            target,
            expiresAtMs: nowMs + ERROR_BANNER_DURATION_MS,
          },
        });
      }
    }

    let itemStatus: DesktopIslandItemStatus | null = null;
    let statusLabel = "";
    let progressDetail = detailSnippet;

    if (phase === "running") {
      itemStatus = "running";
      statusLabel = copy.statusDiscussing;
    } else if (phase === "paused") {
      itemStatus = "attention";
      statusLabel = copy.statusDiscussionConfirm;
      progressDetail ??= copy.detailDiscussionConfirm;
    } else if (phase === "failed" && nowMs - updatedAtMs <= FAILED_RECENCY_WINDOW_MS) {
      itemStatus = "failed";
      statusLabel = copy.statusDiscussionFailed;
      trackExpiry(updatedAtMs + FAILED_RECENCY_WINDOW_MS);
    } else if (
      (phase === "waiting" || phase === "completed") &&
      nowMs - updatedAtMs <= COMPLETED_RECENCY_WINDOW_MS
    ) {
      itemStatus = "completed";
      statusLabel = copy.statusDiscussionRoundDone;
      trackExpiry(updatedAtMs + COMPLETED_RECENCY_WINDOW_MS);
    }

    if (itemStatus !== null) {
      const startedAtMs =
        itemStatus === "running"
          ? resolveDiscussionStartedAtMs(run, updatedAtMs, stepSummary)
          : null;
      const progressRatio =
        itemStatus === "completed"
          ? 1
          : itemStatus === "running"
            ? resolveDiscussionProgressRatio(run, stepSummary)
            : null;
      items.push({
        id: `discussion:${environmentId}:${run.runId}`,
        target,
        title,
        kindLabel: copy.kindDiscussion,
        status: itemStatus,
        statusLabel,
        progressDetail,
        subagentSummary: null,
        progressRatio,
        startedAtMs,
        updatedAtMs,
        needsUser: itemStatus === "attention",
      });
    }
  }

  return {
    items,
    baselines,
    transitions,
    nextRecencyExpiryMs,
  };
}

const ITEM_STATUS_RANK: Readonly<Record<DesktopIslandItemStatus, number>> = {
  attention: 0,
  running: 1,
  failed: 2,
  completed: 3,
  idle: 4,
};

const TRANSITION_PRIORITY: Readonly<Record<NotificationCueKind, number>> = {
  attention: 3,
  error: 2,
  completion: 1,
};

export function pickHighestPriorityTransition(
  transitions: ReadonlyArray<DesktopIslandTransitionEvent>,
): DesktopIslandTransitionEvent | null {
  let chosen: DesktopIslandTransitionEvent | null = null;
  for (const candidate of transitions) {
    if (
      chosen === null ||
      TRANSITION_PRIORITY[candidate.cue] > TRANSITION_PRIORITY[chosen.cue] ||
      (TRANSITION_PRIORITY[candidate.cue] === TRANSITION_PRIORITY[chosen.cue] &&
        candidate.updatedAtMs > chosen.updatedAtMs)
    ) {
      chosen = candidate;
    }
  }
  return chosen;
}

export function buildDesktopIslandSnapshot(input: {
  readonly enabled: boolean;
  readonly idleMode: DesktopIslandIdleMode;
  readonly motionStyle: DesktopIslandMotionStyle;
  readonly soundMuted: boolean;
  readonly locale: DesktopIslandLocale;
  readonly items: ReadonlyArray<DesktopIslandItem>;
  readonly projectTitlesByKey: ReadonlyMap<string, string>;
  readonly banner: DesktopIslandBanner | null;
  readonly nowMs: number;
}): DesktopIslandSnapshot {
  const { enabled, idleMode, motionStyle, soundMuted, locale, items, projectTitlesByKey, nowMs } =
    input;
  const activeBanner =
    input.banner !== null && input.banner.expiresAtMs > nowMs ? input.banner : null;

  const grouped = new Map<string, DesktopIslandItem[]>();
  for (const item of items) {
    const projectKey = `${item.target.environmentId}:${item.target.projectId}`;
    const list = grouped.get(projectKey);
    if (list) list.push(item);
    else grouped.set(projectKey, [item]);
  }

  const groupsWithMeta: Array<{
    readonly group: DesktopIslandProjectGroup;
    readonly latestUpdatedAtMs: number;
  }> = [];

  for (const [projectKey, rawItems] of grouped) {
    const sortedItems = [...rawItems].sort(
      (left, right) =>
        ITEM_STATUS_RANK[left.status] - ITEM_STATUS_RANK[right.status] ||
        right.updatedAtMs - left.updatedAtMs ||
        left.id.localeCompare(right.id),
    );
    const keptItems: DesktopIslandItem[] = [];
    let terminalKept = 0;
    for (const item of sortedItems) {
      if (item.status === "attention" || item.status === "running") {
        keptItems.push(item);
      } else if (terminalKept < MAX_RECENT_TERMINAL_ITEMS_PER_PROJECT) {
        keptItems.push(item);
        terminalKept += 1;
      }
    }
    if (keptItems.length === 0) continue;

    let runningCount = 0;
    let attentionCount = 0;
    let latestUpdatedAtMs = 0;
    for (const item of keptItems) {
      if (item.status === "running") runningCount += 1;
      if (item.status === "attention" || item.needsUser) attentionCount += 1;
      if (item.updatedAtMs > latestUpdatedAtMs) latestUpdatedAtMs = item.updatedAtMs;
    }

    const sampleTarget = keptItems[0]!.target;
    const projectTitle = resolveProjectTitle(
      projectTitlesByKey,
      sampleTarget.environmentId,
      sampleTarget.projectId,
    );

    groupsWithMeta.push({
      latestUpdatedAtMs,
      group: {
        projectKey,
        projectTitle,
        runningCount,
        attentionCount,
        items: keptItems,
      },
    });
  }

  groupsWithMeta.sort((left, right) => {
    const leftHasAttention = left.group.attentionCount > 0 ? 1 : 0;
    const rightHasAttention = right.group.attentionCount > 0 ? 1 : 0;
    if (leftHasAttention !== rightHasAttention) return rightHasAttention - leftHasAttention;
    if (left.group.attentionCount !== right.group.attentionCount) {
      return right.group.attentionCount - left.group.attentionCount;
    }
    const leftHasRunning = left.group.runningCount > 0 ? 1 : 0;
    const rightHasRunning = right.group.runningCount > 0 ? 1 : 0;
    if (leftHasRunning !== rightHasRunning) return rightHasRunning - leftHasRunning;
    if (left.group.runningCount !== right.group.runningCount) {
      return right.group.runningCount - left.group.runningCount;
    }
    if (left.latestUpdatedAtMs !== right.latestUpdatedAtMs) {
      return right.latestUpdatedAtMs - left.latestUpdatedAtMs;
    }
    return left.group.projectTitle.localeCompare(right.group.projectTitle);
  });

  const groups = groupsWithMeta.map((entry) => entry.group);
  let runningProjectCount = 0;
  let runningTaskCount = 0;
  let attentionCount = 0;
  for (const group of groups) {
    if (group.runningCount > 0) runningProjectCount += 1;
    runningTaskCount += group.runningCount;
    attentionCount += group.attentionCount;
  }

  let headline: string;
  let subheadline: string | null = null;

  if (attentionCount > 0) {
    const attentionGroup = groups.find((group) => group.attentionCount > 0)!;
    const firstAttention = attentionGroup.items.find(
      (item) => item.needsUser || item.status === "attention",
    )!;
    headline = `${attentionGroup.projectTitle} · ${firstAttention.statusLabel}`;
    subheadline =
      attentionCount === 1
        ? firstAttention.title
        : locale === "zh"
          ? `共 ${attentionCount} 项待处理`
          : `${attentionCount} items need you`;
  } else if (runningTaskCount > 0) {
    const runningGroups = groups.filter((group) => group.runningCount > 0);
    if (runningProjectCount === 1) {
      const singleGroup = runningGroups[0]!;
      const firstRunning = singleGroup.items.find((item) => item.status === "running")!;
      headline = `${singleGroup.projectTitle} · ${firstRunning.statusLabel}`;
      subheadline =
        runningTaskCount === 1
          ? firstRunning.title
          : locale === "zh"
            ? `${runningTaskCount} 项进行中`
            : `${runningTaskCount} tasks running`;
    } else {
      headline =
        locale === "zh"
          ? `${runningProjectCount} 个项目进行中`
          : `${runningProjectCount} projects active`;
      subheadline = runningGroups
        .slice(0, 4)
        .map((group) => group.projectTitle)
        .join(" · ");
    }
  } else {
    headline = ISLAND_COPY[locale].headlineIdle;
    subheadline = null;
  }

  return {
    enabled,
    idleMode,
    motionStyle,
    soundMuted,
    locale,
    runningProjectCount,
    runningTaskCount,
    attentionCount,
    headline,
    subheadline,
    groups,
    banner: activeBanner,
  };
}

function sameIslandTarget(left: DesktopIslandTarget, right: DesktopIslandTarget): boolean {
  if (left.kind !== right.kind) return false;
  if (left.environmentId !== right.environmentId || left.projectId !== right.projectId) {
    return false;
  }
  return left.kind === "thread"
    ? left.threadId ===
        (right as Extract<DesktopIslandTarget, { readonly kind: "thread" }>).threadId
    : left.runId === (right as Extract<DesktopIslandTarget, { readonly kind: "discussion" }>).runId;
}

function sameIslandBanner(
  left: DesktopIslandBanner | null,
  right: DesktopIslandBanner | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.id === right.id &&
    left.tone === right.tone &&
    left.projectTitle === right.projectTitle &&
    left.title === right.title &&
    left.detail === right.detail &&
    left.expiresAtMs === right.expiresAtMs &&
    sameIslandTarget(left.target, right.target)
  );
}

function sameIslandItem(left: DesktopIslandItem, right: DesktopIslandItem): boolean {
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.kindLabel === right.kindLabel &&
    left.status === right.status &&
    left.statusLabel === right.statusLabel &&
    left.progressDetail === right.progressDetail &&
    left.subagentSummary === right.subagentSummary &&
    left.progressRatio === right.progressRatio &&
    left.startedAtMs === right.startedAtMs &&
    left.updatedAtMs === right.updatedAtMs &&
    left.needsUser === right.needsUser &&
    sameIslandTarget(left.target, right.target)
  );
}

export function sameDesktopIslandSnapshot(
  left: DesktopIslandSnapshot | null,
  right: DesktopIslandSnapshot,
): boolean {
  if (left === right) return true;
  if (left === null) return false;
  if (
    left.enabled !== right.enabled ||
    left.idleMode !== right.idleMode ||
    left.motionStyle !== right.motionStyle ||
    left.soundMuted !== right.soundMuted ||
    left.locale !== right.locale ||
    left.runningProjectCount !== right.runningProjectCount ||
    left.runningTaskCount !== right.runningTaskCount ||
    left.attentionCount !== right.attentionCount ||
    left.headline !== right.headline ||
    left.subheadline !== right.subheadline ||
    left.groups.length !== right.groups.length ||
    !sameIslandBanner(left.banner, right.banner)
  ) {
    return false;
  }
  for (let groupIndex = 0; groupIndex < left.groups.length; groupIndex += 1) {
    const a = left.groups[groupIndex]!;
    const b = right.groups[groupIndex]!;
    if (
      a.projectKey !== b.projectKey ||
      a.projectTitle !== b.projectTitle ||
      a.runningCount !== b.runningCount ||
      a.attentionCount !== b.attentionCount ||
      a.items.length !== b.items.length
    ) {
      return false;
    }
    for (let itemIndex = 0; itemIndex < a.items.length; itemIndex += 1) {
      if (!sameIslandItem(a.items[itemIndex]!, b.items[itemIndex]!)) return false;
    }
  }
  return true;
}
