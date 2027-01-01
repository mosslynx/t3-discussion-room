import {
  buildDiscussionImplementationPrompt,
  buildDiscussionImplementationStatusQueryItems,
  canConfirmDiscussionWorktreeCleanup,
  canUseDiscussionSwarmToggle,
  clampDiscussionFollowUps,
  DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS,
  discussionDefaultSummaryMember,
  effectiveDiscussionReviewTurns,
  discussionDisplayTitle,
  discussionMentions,
  discussionMessageAudience,
  discussionProcessCollapseDefault,
  discussionReplyChainPreview,
  discussionRunProjectId,
  discussionStepEnvironmentId,
  discussionTimeline,
  discussionTurnItems,
  discussionTurnSummary,
  discussionViewItems,
  discussionWorkLabel,
  hasDiscussionReviewAfterFailedStageReview,
  isDiscussionImplementationStatusVerifiedCheckout,
  isDiscussionImplementationVerifiedIncluded,
  isDiscussionPublicTurn,
  isDiscussionTurnRunning,
  isTypingLeadingDiscussionMention,
  MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
  resolveDiscussionPublicTitle,
  resolveDiscussionStageReviewForThread,
  resolveStageReviewActiveStepThreadRefs,
  resolveStageReviewReplyProgress,
  setDiscussionProcessOverrides,
  stripLeadingDiscussionSwarmCommand,
  type DiscussionImplementationMergeBlockReason,
  type DiscussionImplementationMode,
  type DiscussionLinkableImplementation,
  type DiscussionMemberMemoryEligibility,
  type DiscussionSourceFromMessages,
  type DiscussionStageReviewRecord,
  type DiscussionTimeline,
  type DiscussionTurnSummaryState,
  type DiscussionWorktreeCleanupBlockReason,
  type ResolvedDiscussionLinkableImplementations,
  type StageReviewReplyProgress,
} from "@t3tools/client-runtime/discussion";
import {
  buildHomeProjectScopes,
  findHomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  discussionLinkContextReferences,
  threadLinkContextReferences,
} from "@t3tools/shared/composerContextReferences";
import type { DiscussionLinkRef } from "@t3tools/shared/discussionLinks";
import type {
  EnvironmentProject,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type {
  PendingUserInputDraftAnswer,
  PendingUserInputQuestion,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  seedUserInputDraftAnswers,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  buildThreadFeed,
  workEntryRowLabel,
  type ThreadFeedActivity,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  CommandId,
  MessageId,
  ThreadId,
  type RunId,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import type {
  ComposerContextRecord,
  DiscussionContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  VcsImplementationStatusItem,
  VcsImplementationStatusQueryItem,
  VcsMergeBranchFailureReason,
  VcsMergeBranchResult,
  VcsRef,
} from "@t3tools/contracts/git";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import { PROVIDER_DISPLAY_NAMES, type ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  ProviderRuntimeModeLimit,
  ServerConfig,
  ServerProvider,
} from "@t3tools/contracts/server";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import {
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  discussionAudienceOf,
  discussionSummaryStep,
  indexDiscussionStageReviews,
  isDiscussionArchived,
  resolveDiscussionImplementationThreads,
  resolveDiscussionReviewSnapshot,
  resolveDiscussionRoster,
  type DiscussionHistoryMeta,
  type DiscussionImplementationInheritanceMode,
  type DiscussionImplementationInheritedFrom,
  type DiscussionImplementationStartPointResult,
  type DiscussionInput,
  type DiscussionMaterials,
  type DiscussionMemberSyncStatus,
  type DiscussionMessage,
  type DiscussionReviewSnapshot,
  type DiscussionReviewTarget,
  type DiscussionStageReviewRequest,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStartDiscussionImplementationInput,
  type WorkflowStartDiscussionImplementationResult,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import { msg, type M } from "gt-react-native";

import { buildModelOptions, findSelectedModel, type ModelOption } from "../../lib/modelOptions";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { scopedProjectKey } from "../../lib/scopedEntities";
import {
  compatibleRuntimeModeForChoices,
  RUNTIME_MODE_CHOICES,
  runtimeModeChoicesForSupportedModes,
  withManagedRuntimeModeLimits,
  withProviderRuntimeModeLimits,
  type RuntimeModeChoice,
} from "../threads/thread-settings-options";
import type {
  DiscussionAudience,
  DiscussionModelPickerSession,
  DiscussionResponseMode,
} from "./contracts";

const BASE_REF_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export function isValidBaseRefSha(value: string | null | undefined): value is string {
  return typeof value === "string" && BASE_REF_SHA_PATTERN.test(value.trim());
}

export function normalizeBaseRefSha(value: string | null | undefined): string | null {
  if (!isValidBaseRefSha(value)) return null;
  return value.trim();
}

export function providerDisplayNamesMap(
  providers: ReadonlyArray<ServerProvider>,
): Map<string, string> {
  return new Map(
    providers.map((provider) => {
      const displayName = provider.displayName?.trim() ?? "";
      const fallback = PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
      const safeName = !displayName || displayName.includes("@") ? fallback : displayName;
      return [provider.instanceId, safeName] as const;
    }),
  );
}

export function providerForInstance(
  config: ServerConfig | null,
  instanceId: ProviderInstanceId,
): ServerProvider | undefined {
  return config?.providers.find((provider) => provider.instanceId === instanceId);
}

export function formatModelEffortSummary(options: ModelSelection["options"]): string | null {
  if (!options || options.length === 0) return null;
  const parts: string[] = [];
  for (const option of options) {
    if (typeof option.value === "boolean") {
      if (option.value) parts.push(option.id);
    } else {
      const trimmed = String(option.value).trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

const CUSTOM_PROVIDER_MODEL_PREFIX = /^custom_provider:[^/]+\//;

export function formatFallbackModelDisplayName(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return model;
  return trimmed.replace(CUSTOM_PROVIDER_MODEL_PREFIX, "");
}

export function modelDisplayLabel(
  config: ServerConfig | null,
  selection: Pick<ModelSelection, "instanceId" | "model" | "options">,
): string {
  const provider = providerForInstance(config, selection.instanceId);
  const catalogModel = findSelectedModel(provider, selection.model);
  const baseName = formatFallbackModelDisplayName(catalogModel?.name ?? selection.model);
  const effort = formatModelEffortSummary(selection.options);
  return effort ? `${baseName} · ${effort}` : baseName;
}

export const DISCUSSION_INITIAL_WINDOW_TURNS = 16;
export const DISCUSSION_WINDOW_STEP_TURNS = 16;

export interface DiscussionTurnWindow {
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface ResolvedDiscussionTurnWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly hiddenEarlierCount: number;
  readonly hiddenNewerCount: number;
  readonly isAtLatest: boolean;
}

export function resolveDiscussionTurnWindow(
  totalTurns: number,
  window: DiscussionTurnWindow | null,
  initialTurns = DISCUSSION_INITIAL_WINDOW_TURNS,
): ResolvedDiscussionTurnWindow {
  if (totalTurns <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      hiddenEarlierCount: 0,
      hiddenNewerCount: 0,
      isAtLatest: true,
    };
  }
  if (window === null) {
    const startIndex = Math.max(0, totalTurns - initialTurns);
    return {
      startIndex,
      endIndex: totalTurns,
      hiddenEarlierCount: startIndex,
      hiddenNewerCount: 0,
      isAtLatest: true,
    };
  }
  const endIndex = Math.max(1, Math.min(totalTurns, window.endIndex));
  const startIndex = Math.max(0, Math.min(endIndex - 1, window.startIndex));
  return {
    startIndex,
    endIndex,
    hiddenEarlierCount: startIndex,
    hiddenNewerCount: Math.max(0, totalTurns - endIndex),
    isAtLatest: endIndex >= totalTurns,
  };
}

export function expandDiscussionTurnWindowEarlier(
  totalTurns: number,
  current: DiscussionTurnWindow | null,
  step = DISCUSSION_WINDOW_STEP_TURNS,
): DiscussionTurnWindow {
  const resolved = resolveDiscussionTurnWindow(totalTurns, current);
  return {
    startIndex: Math.max(0, resolved.startIndex - step),
    endIndex: resolved.endIndex,
  };
}

export function expandDiscussionTurnWindowNewer(
  totalTurns: number,
  current: DiscussionTurnWindow | null,
  step = DISCUSSION_WINDOW_STEP_TURNS,
): DiscussionTurnWindow | null {
  if (current === null) return null;
  const resolved = resolveDiscussionTurnWindow(totalTurns, current);
  const nextEnd = Math.min(totalTurns, resolved.endIndex + step);
  if (nextEnd >= totalTurns) {
    return resolved.startIndex === Math.max(0, totalTurns - DISCUSSION_INITIAL_WINDOW_TURNS)
      ? null
      : { startIndex: resolved.startIndex, endIndex: totalTurns };
  }
  return { startIndex: resolved.startIndex, endIndex: nextEnd };
}

export function resolveDiscussionTurnWindowForJump(
  totalTurns: number,
  targetIndex: number,
  current: DiscussionTurnWindow | null,
  initialTurns = DISCUSSION_INITIAL_WINDOW_TURNS,
): DiscussionTurnWindow | null {
  if (totalTurns <= 0 || targetIndex < 0 || targetIndex >= totalTurns) return current;
  const resolved = resolveDiscussionTurnWindow(totalTurns, current, initialTurns);
  if (targetIndex >= resolved.startIndex && targetIndex < resolved.endIndex) {
    return current;
  }
  const latestStart = Math.max(0, totalTurns - initialTurns);
  if (targetIndex >= latestStart) {
    return null;
  }
  const startIndex = Math.max(0, targetIndex - 4);
  const endIndex = Math.min(totalTurns, startIndex + initialTurns);
  return { startIndex, endIndex };
}

export function resolveDiscussionMainRoomFocusWindow(input: {
  readonly timeline: DiscussionTimeline;
  readonly memberCount: number;
  readonly targetTurn: number;
  readonly currentWindow: DiscussionTurnWindow | null;
  readonly initialTurns?: number | undefined;
}): DiscussionTurnWindow | null {
  const mainTimeline = discussionViewItems(input.timeline, null, input.memberCount);
  const targetIndex = mainTimeline.findIndex((item) => item.turn === input.targetTurn);
  if (targetIndex < 0) return input.currentWindow;
  return resolveDiscussionTurnWindowForJump(
    mainTimeline.length,
    targetIndex,
    input.currentWindow,
    input.initialTurns,
  );
}

export type DiscussionPrimaryStatusKind =
  | "autopilot"
  | "stage-review"
  | "stage-review-failed"
  | null;

export function resolveDiscussionCompactStatusPriority(input: {
  readonly hasAutopilot: boolean;
  readonly autopilotStatus:
    | "running"
    | "waiting_on_user"
    | "paused"
    | "delivered"
    | "stopped"
    | null;
  readonly hasActiveStageReview: boolean;
  readonly activeStageReviewStatus:
    | "armed"
    | "reviewing"
    | "awaiting_confirmation"
    | "completed"
    | "failed"
    | "cancelled"
    | null;
  readonly hasFailedStageReview: boolean;
}): {
  readonly primary: DiscussionPrimaryStatusKind;
  readonly statusCount: number;
} {
  const statusCount =
    (input.hasAutopilot ? 1 : 0) +
    (input.hasActiveStageReview ? 1 : 0) +
    (!input.hasActiveStageReview && input.hasFailedStageReview ? 1 : 0);
  if (statusCount === 0) {
    return { primary: null, statusCount: 0 };
  }
  if (input.hasActiveStageReview && input.activeStageReviewStatus === "awaiting_confirmation") {
    return { primary: "stage-review", statusCount };
  }
  if (
    input.hasAutopilot &&
    (input.autopilotStatus === "waiting_on_user" ||
      input.autopilotStatus === "paused" ||
      input.autopilotStatus === "running")
  ) {
    return { primary: "autopilot", statusCount };
  }
  if (input.hasActiveStageReview) {
    return { primary: "stage-review", statusCount };
  }
  if (input.hasFailedStageReview) {
    return { primary: "stage-review-failed", statusCount };
  }
  if (input.hasAutopilot) {
    return { primary: "autopilot", statusCount };
  }
  return { primary: null, statusCount };
}

export function shouldSuppressDiscussionTopStripForCompactStatus(
  topStripKind: NonNullable<DiscussionTopStripState>["kind"] | null,
  hasCompactStatus: boolean,
): boolean {
  return hasCompactStatus && (topStripKind === "impl-ready" || topStripKind === "impl-running");
}

export function deriveInitialDraftSelections(
  config: ServerConfig | null,
  projectId: ProjectId | null,
): ReadonlyArray<ModelSelection> {
  if (!config) return [];
  const available = buildModelOptions(config, null, undefined, projectId).filter(
    (option) => !option.isUnavailable && !option.isHidden && !option.isRetired,
  );
  if (available.length === 0) return [];

  const chosen: ModelSelection[] = [];
  const usedProviders = new Set<string>();
  const usedKeys = new Set<string>();

  for (const option of available) {
    if (chosen.length >= 2) break;
    if (!option.isDefault || usedProviders.has(option.providerKey)) continue;
    usedProviders.add(option.providerKey);
    usedKeys.add(option.key);
    chosen.push(option.selection);
  }
  for (const option of available) {
    if (chosen.length >= 2) break;
    if (usedProviders.has(option.providerKey) || usedKeys.has(option.key)) continue;
    usedProviders.add(option.providerKey);
    usedKeys.add(option.key);
    chosen.push(option.selection);
  }
  for (const option of available) {
    if (chosen.length >= 2) break;
    if (usedKeys.has(option.key)) continue;
    usedKeys.add(option.key);
    chosen.push(option.selection);
  }
  return chosen;
}

/**
 * Strictly narrows picker models to the locked provider instance when editing an existing member,
 * while preserving the currently applied model even if hidden or retired from the catalog so the
 * picker never falls back to a cross-instance rebuild.
 */
export function filterDiscussionPickerModels(
  models: ReadonlyArray<ModelOption>,
  lockedProviderInstanceId: ProviderInstanceId | undefined,
  strictInstanceLock: boolean | undefined,
  selectedModel?: ModelSelection | null,
): ReadonlyArray<ModelOption> {
  const instanceFiltered =
    strictInstanceLock && lockedProviderInstanceId !== undefined
      ? models.filter((option) => option.selection.instanceId === lockedProviderInstanceId)
      : models;
  return instanceFiltered.filter(
    (option) =>
      !option.isHidden ||
      (selectedModel !== undefined &&
        selectedModel !== null &&
        option.selection.instanceId === selectedModel.instanceId &&
        option.selection.model === selectedModel.model),
  );
}

/**
 * Ensures a strictly-locked member's current model stays in the option list even when retired or
 * removed from the provider catalog, preventing ThreadSettingsSheet's cross-instance fallback.
 */
export function ensureLockedSelectedModelOption(input: {
  readonly models: ReadonlyArray<ModelOption>;
  readonly config: ServerConfig | null;
  readonly lockedProviderInstanceId: ProviderInstanceId | undefined;
  readonly strictInstanceLock: boolean | undefined;
  readonly selectedModel: ModelSelection | null;
}): ReadonlyArray<ModelOption> {
  if (
    !input.strictInstanceLock ||
    input.lockedProviderInstanceId === undefined ||
    input.selectedModel === null ||
    input.selectedModel.instanceId !== input.lockedProviderInstanceId
  ) {
    return input.models;
  }
  const hasSelected = input.models.some(
    (option) =>
      option.selection.instanceId === input.selectedModel!.instanceId &&
      option.selection.model === input.selectedModel!.model,
  );
  if (hasSelected) return input.models;
  const provider = providerForInstance(input.config, input.lockedProviderInstanceId);
  const providerDriver = provider?.driver ?? "custom";
  const providerLabel =
    provider?.displayName?.trim() ||
    (provider ? PROVIDER_DISPLAY_NAMES[provider.driver] : undefined) ||
    String(input.lockedProviderInstanceId);
  const fallback: ModelOption = {
    key: `${input.selectedModel.instanceId}:${input.selectedModel.model}`,
    slug: input.selectedModel.model,
    label: input.selectedModel.model,
    subtitle: "",
    providerKey: input.selectedModel.instanceId,
    providerLabel,
    providerDriver,
    ...(provider?.supportedRuntimeModes !== undefined
      ? { supportedRuntimeModes: provider.supportedRuntimeModes }
      : {}),
    ...(provider?.iconUrl ? { providerIconUrl: provider.iconUrl } : {}),
    isDefault: false,
    isLegacy: false,
    isUnavailable: true,
    isRetired: true,
    capabilities: null,
    selection: input.selectedModel,
  };
  return [...input.models, fallback];
}

export function audienceScopeKey(audience: DiscussionAudience): string {
  if (audience === null) return "public";
  return [...audience].sort((a, b) => a - b).join(",");
}

export function sameAudience(left: DiscussionAudience, right: DiscussionAudience): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort((a, b) => a - b);
  const sortedRight = [...right].sort((a, b) => a - b);
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

export type PrivateGroupValidationResult =
  | { readonly valid: true; readonly audience: ReadonlyArray<number> }
  | {
      readonly valid: false;
      readonly reason: "insufficient-roster" | "too-few-selected" | "matches-full-roster";
    };

/** Server requires `visibility: "group"` to have `2 <= audience.length < participants.length`. */
export function canCreatePrivateGroup(
  activeMemberCount: number,
  totalMemberCount: number,
): boolean {
  return totalMemberCount >= 3 && activeMemberCount >= 2;
}

export function validatePrivateGroupSelection(input: {
  readonly selected: ReadonlyArray<number>;
  readonly activeMembers: ReadonlyArray<number>;
  readonly totalMemberCount: number;
}): PrivateGroupValidationResult {
  if (!canCreatePrivateGroup(input.activeMembers.length, input.totalMemberCount)) {
    return { valid: false, reason: "insufficient-roster" };
  }
  const activeSet = new Set(input.activeMembers);
  const validSelected = [...new Set(input.selected)]
    .filter(
      (index) =>
        Number.isInteger(index) &&
        index >= 0 &&
        index < input.totalMemberCount &&
        activeSet.has(index),
    )
    .sort((a, b) => a - b);

  if (validSelected.length < 2) {
    return { valid: false, reason: "too-few-selected" };
  }
  if (validSelected.length >= input.totalMemberCount) {
    return { valid: false, reason: "matches-full-roster" };
  }
  return { valid: true, audience: validSelected };
}

export function formatAudienceLabel(
  audience: DiscussionAudience,
  members: ReadonlyArray<{ readonly name: string }>,
  mainRoomLabel: string,
): string {
  if (audience === null || audience.length === 0) return mainRoomLabel;
  const names = audience
    .map((index) => members[index]?.name)
    .filter((name): name is string => Boolean(name));
  return names.length > 0 ? names.join(", ") : mainRoomLabel;
}

export function insertMemberMention(prompt: string, memberName: string): string {
  const trimmedName = memberName.trim();
  if (!trimmedName) return prompt;
  const mention = `@${trimmedName}`;
  const trimmedStart = prompt.trimStart();
  if (startsWithMemberMention(trimmedStart, trimmedName)) {
    return prompt;
  }
  if (trimmedStart.length === 0) return `${mention} `;
  return `${mention} ${trimmedStart}`;
}

function startsWithMemberMention(trimmedStart: string, memberName: string): boolean {
  if (!trimmedStart.startsWith("@")) return false;
  if (trimmedStart.slice(1, memberName.length + 1).toLowerCase() !== memberName.toLowerCase()) {
    return false;
  }
  const after = trimmedStart.slice(memberName.length + 1);
  if (after.length > 0 && !/^[\s,:，：]/.test(after)) return false;
  return !hasNumberedSuffixAfterName(memberName, after);
}

function scanLeadingMentions(
  trimmedStart: string,
  members: ReadonlyArray<{ readonly name: string }>,
): {
  readonly prefix: string;
  readonly rest: string;
  readonly matchedNames: ReadonlyArray<string>;
} {
  const names = members
    .map(({ name }) => name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let offset = 0;
  const matchedNames: string[] = [];
  while (trimmedStart[offset] === "@") {
    const slice = trimmedStart.slice(offset);
    const found = names.find((name) => startsWithMemberMention(slice, name));
    if (!found) break;
    matchedNames.push(found.toLowerCase());
    offset += found.length + 1;
    while (offset < trimmedStart.length && /[\s,:，：]/.test(trimmedStart[offset]!)) {
      offset += 1;
    }
  }
  return {
    prefix: trimmedStart.slice(0, offset),
    rest: trimmedStart.slice(offset),
    matchedNames,
  };
}

function matchesRawMentionQuery(rawQuery: string, memberName: string): boolean {
  const normalizedName = memberName.trim().toLowerCase();
  if (!normalizedName) return false;
  const query = rawQuery.toLowerCase();
  if (query === "") return true;
  return /\s/.test(query) ? normalizedName.startsWith(query) : normalizedName.includes(query);
}

export function matchesLeadingMentionQuery(memberName: string, query: string): boolean {
  return matchesRawMentionQuery(query.trim(), memberName);
}

export function extractLeadingMentionQuery(
  prompt: string,
  members?: ReadonlyArray<{ readonly name: string }>,
  activeEligible?: ReadonlyArray<number>,
): string | null {
  if (members !== undefined) {
    const eligible = activeEligible ?? members.map((_, index) => index);
    if (eligible.length === 0) return null;
    if (!isTypingLeadingDiscussionMention(prompt, members, eligible)) return null;
    const { rest } = scanLeadingMentions(prompt.trimStart(), members);
    if (!rest.startsWith("@") || /[\r\n]/.test(rest)) return null;
    return rest.slice(1).trim();
  }
  const trimmedStart = prompt.trimStart();
  if (!trimmedStart.startsWith("@") || /[\r\n]/.test(trimmedStart)) return null;
  const afterAt = trimmedStart.slice(1);
  if (/[\s,:，：]/.test(afterAt)) return null;
  return afterAt.trim();
}

export function completeLeadingMemberMention(
  prompt: string,
  memberName: string,
  members?: ReadonlyArray<{ readonly name: string }>,
): string {
  const trimmedName = memberName.trim();
  if (!trimmedName) return prompt;
  const mention = `@${trimmedName}`;
  const trimmedStart = prompt.trimStart();
  if (trimmedStart.length === 0) return `${mention} `;

  if (members !== undefined && members.length > 0) {
    const { prefix, rest, matchedNames } = scanLeadingMentions(trimmedStart, members);
    const alreadyMentioned = matchedNames.includes(trimmedName.toLowerCase());
    if (
      rest.startsWith("@") &&
      !/[\r\n]/.test(rest) &&
      matchesRawMentionQuery(rest.slice(1), trimmedName)
    ) {
      if (alreadyMentioned) {
        return prefix.endsWith(" ") ? prefix : `${prefix} `;
      }
      const sep = prefix.length > 0 && !/\s$/.test(prefix) ? " " : "";
      return `${prefix}${sep}${mention} `;
    }
    if (alreadyMentioned || startsWithMemberMention(trimmedStart, trimmedName)) {
      return prompt;
    }
    return `${mention} ${trimmedStart}`;
  }

  if (startsWithMemberMention(trimmedStart, trimmedName)) {
    return prompt;
  }
  if (
    trimmedStart.startsWith("@") &&
    !/[\r\n]/.test(trimmedStart) &&
    matchesRawMentionQuery(trimmedStart.slice(1), trimmedName)
  ) {
    return `${mention} `;
  }
  return `${mention} ${trimmedStart}`;
}

export function canReopenDiscussion(
  discussion: DiscussionInput | null | undefined,
  run: Pick<WorkflowRun, "endedAt"> | null,
): boolean {
  return (
    run !== null &&
    run.endedAt !== null &&
    discussion?.mode === "chat" &&
    discussion.chat !== undefined
  );
}

/** Exact inverse of WorkflowRunRouteScreen's chat-room gate so redirects can never loop. */
export function shouldRedirectDiscussionToWorkflowRun(
  detail: Pick<WorkflowRunDetail, "discussion"> | null | undefined,
): boolean {
  if (detail === null || detail === undefined) return false;
  return detail.discussion?.mode !== "chat" || detail.discussion.chat === undefined;
}

export function resolveSourceThreadBaseRefCwd(input: {
  readonly project: Pick<EnvironmentProject, "id" | "workspaceRoot"> | null;
  readonly sourceThreadProjectId: string | undefined;
  readonly sourceThreadWorktreePath: string | null | undefined;
}): string | null {
  if (input.project === null) return null;
  const trimmedWorktree = input.sourceThreadWorktreePath?.trim();
  if (
    trimmedWorktree &&
    input.sourceThreadProjectId !== undefined &&
    input.sourceThreadProjectId === String(input.project.id)
  ) {
    return trimmedWorktree;
  }
  return input.project.workspaceRoot;
}

export interface DraftDiscussionMember {
  readonly draftId: string;
  readonly selection: ModelSelection;
}

export interface DraftMentionPin {
  readonly leadingPrefix: string;
  readonly targetIds: ReadonlyArray<string>;
}

function hasNumberedSuffixAfterName(name: string, after: string): boolean {
  if (/\(\d+\)$/.test(name)) return false;
  return /^\s+\(\d+\)(?:$|[\s,:，：])/.test(after);
}

/**
 * Extracts a normalized representation of leading `@member` mentions from `prompt` so edits to
 * the message body after leading mentions keep the same prefix, while edits to the mentions
 * themselves change the prefix.
 */
export function extractLeadingMentionPrefix(
  prompt: string,
  participants: ReadonlyArray<{ readonly name: string }>,
): string {
  const names = participants
    .map(({ name }) => name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let rest = prompt.trimStart();
  const matched: string[] = [];
  while (rest.startsWith("@")) {
    const found = names.find((name) => {
      if (rest.slice(1, name.length + 1).toLowerCase() !== name.toLowerCase()) return false;
      const after = rest.slice(name.length + 1);
      if (after.length > 0 && !/^[\s,:，：]/.test(after)) return false;
      return !hasNumberedSuffixAfterName(name, after);
    });
    if (!found) break;
    matched.push(`@${found.toLowerCase()}`);
    rest = rest.slice(found.length + 1).replace(/^[\s,:，：]+/, "");
  }
  return matched.join(" ");
}

export function resolveDraftMentionTargetIds(
  prompt: string,
  participants: DiscussionInput["participants"],
  draftMembers: ReadonlyArray<DraftDiscussionMember>,
): ReadonlyArray<string> | null {
  const mentioned = discussionMentions(prompt, participants);
  if (mentioned === null || mentioned.length === 0) return null;
  return mentioned.map((index) => draftMembers[index]?.draftId ?? "");
}

export function createDraftMentionPin(
  prompt: string,
  participants: DiscussionInput["participants"],
  draftMembers: ReadonlyArray<DraftDiscussionMember>,
): DraftMentionPin | null {
  const targetIds = resolveDraftMentionTargetIds(prompt, participants, draftMembers);
  if (targetIds === null || targetIds.length === 0) return null;
  const leadingPrefix = extractLeadingMentionPrefix(prompt, participants);
  if (!leadingPrefix) return null;
  return { leadingPrefix, targetIds };
}

/**
 * Re-binds draft mention targets only when the leading `@mention` prefix itself changes (or clears);
 * plain edits to the message body preserve the existing pin so stale targets stay flagged.
 */
export function updateDraftMentionPinOnPromptChange(input: {
  readonly previousPin: DraftMentionPin | null;
  readonly nextPrompt: string;
  readonly participants: DiscussionInput["participants"];
  readonly draftMembers: ReadonlyArray<DraftDiscussionMember>;
}): DraftMentionPin | null {
  const nextPrefix = extractLeadingMentionPrefix(input.nextPrompt, input.participants);
  if (
    input.previousPin !== null &&
    nextPrefix.length > 0 &&
    nextPrefix === input.previousPin.leadingPrefix
  ) {
    return input.previousPin;
  }
  return createDraftMentionPin(input.nextPrompt, input.participants, input.draftMembers);
}

/**
 * Detects when editing/removing draft members re-numbered a leading `@mention` (such as removing
 * `A (2)` so `A (3)` silently shifts into `A (2)`), blocking accidental mis-delivery.
 */
export function areDraftMentionTargetsStale(input: {
  readonly prompt: string;
  readonly participants: DiscussionInput["participants"];
  readonly draftMembers: ReadonlyArray<DraftDiscussionMember>;
  readonly pinned: DraftMentionPin | null;
}): boolean {
  if (input.pinned === null || input.pinned.targetIds.length === 0) return false;
  const current = resolveDraftMentionTargetIds(
    input.prompt,
    input.participants,
    input.draftMembers,
  );
  if (current === null || current.length !== input.pinned.targetIds.length) return true;
  return current.some((id, index) => id !== input.pinned!.targetIds[index]);
}

/**
 * Matches server `discussionSummary.ts:159` so historical private-group turns only offer
 * non-removed members from that turn's own roster/scope (never members added later).
 */
export function discussionSummaryCandidateMembers(
  message: DiscussionMessage,
  currentMembers: ReadonlyArray<unknown>,
  removedMembers: ReadonlySet<number>,
): ReadonlyArray<number> {
  const turnRosterSize =
    message.members?.length ??
    (message.models.length > 0 ? message.models.length : currentMembers.length);
  return discussionAudienceOf(message, turnRosterSize).filter(
    (index) => index >= 0 && index < currentMembers.length && !removedMembers.has(index),
  );
}

/**
 * Resolves the summarizer target for a turn without ever falling back to removed member `0` when
 * all historical candidate members have been removed and no dedicated `summaryModel` is configured.
 */
export function resolveTurnSummaryTarget(input: {
  readonly turnItem: DiscussionTimeline[number];
  readonly members: ReadonlyArray<unknown>;
  readonly removedMembers: ReadonlySet<number>;
  readonly summaryModel: ModelSelection | null;
}):
  | { readonly canSummarize: true; readonly memberIndex: number | undefined }
  | { readonly canSummarize: false; readonly memberIndex: undefined } {
  if (input.summaryModel !== null) {
    return { canSummarize: true, memberIndex: undefined };
  }
  const candidates = discussionSummaryCandidateMembers(
    input.turnItem.message,
    input.members,
    input.removedMembers,
  );
  if (candidates.length === 0) {
    return { canSummarize: false, memberIndex: undefined };
  }
  const turnRosterSize =
    input.turnItem.message.members?.length ??
    (input.turnItem.message.models.length > 0
      ? input.turnItem.message.models.length
      : input.members.length);
  const preferred = discussionDefaultSummaryMember(
    input.turnItem,
    turnRosterSize,
    input.removedMembers,
  );
  return {
    canSummarize: true,
    memberIndex: candidates.includes(preferred) ? preferred : candidates[0]!,
  };
}

const DISCUSSION_IDLE_MESSAGE_WAIT = /^message-\d+$/;

/**
 * Active agent replies run under `status: "running"` or `status: "waiting"` with an agent step
 * detail (e.g. `agent reply-1-0-1`), whereas an idle chat waits on `message-<turn>`.
 */
export function isDiscussionRunActiveForArchive(
  run: Pick<WorkflowRun, "status" | "endedAt" | "tags"> & {
    readonly detail?: string | null | undefined;
  },
): boolean {
  if (run.endedAt !== null || isDiscussionArchived(run)) return false;
  if (run.status === "running") return true;
  if (run.status === "waiting") {
    const detail = run.detail?.trim() ?? "";
    return detail.length > 0 && !DISCUSSION_IDLE_MESSAGE_WAIT.test(detail);
  }
  return false;
}

export function resolveFirstDiscussionRecipients(input: {
  readonly prompt: string;
  readonly participants: DiscussionInput["participants"];
  readonly responseMode: DiscussionResponseMode;
}):
  | { readonly ok: true; readonly recipients: ReadonlyArray<number> }
  | {
      readonly ok: false;
      readonly reason: "invalid-mention" | "independent-needs-two" | "no-members";
    } {
  if (input.participants.length < 2) {
    return { ok: false, reason: "no-members" };
  }
  const mentioned = discussionMentions(input.prompt, input.participants);
  if (mentioned === null) {
    return { ok: false, reason: "invalid-mention" };
  }
  const recipients = mentioned.length > 0 ? mentioned : input.participants.map((_, index) => index);
  if (input.responseMode === "independent" && recipients.length < 2) {
    return { ok: false, reason: "independent-needs-two" };
  }
  return { ok: true, recipients };
}

export interface DiscussionComposerDefaults {
  readonly audience: DiscussionAudience;
  readonly responseMode: DiscussionResponseMode;
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly includeHistory: boolean;
  readonly t3Tools: boolean;
}

export function deriveDiscussionComposerDefaults(
  latest: DiscussionMessage | undefined,
  fallbackMemberCount = 0,
): DiscussionComposerDefaults {
  if (!latest) {
    return {
      audience: null,
      responseMode: "free",
      followUps: 3,
      autoSummarize: false,
      includeHistory: false,
      t3Tools: false,
    };
  }
  return {
    audience: discussionMessageAudience(latest, fallbackMemberCount),
    responseMode:
      latest.visibility === "independent" ? "independent" : latest.automatic ? "free" : "normal",
    followUps: clampDiscussionFollowUps(latest.followUps ?? 3),
    autoSummarize: latest.autoSummarize === true || typeof latest.autoSummarize === "number",
    includeHistory: latest.includeHistory ?? false,
    t3Tools: latest.t3Tools === true,
  };
}

export interface DiscussionComposerRoomState extends DiscussionComposerDefaults {
  readonly runKey: string;
  readonly initializedFromDetail: boolean;
  readonly runtimeMode: RuntimeMode;
}

export function createInitialComposerRoomState(input: {
  readonly runKey: string;
  readonly hasDetail: boolean;
  readonly latest: DiscussionMessage | undefined;
  readonly memberCount: number;
  readonly inputRuntimeMode: RuntimeMode | undefined;
}): DiscussionComposerRoomState {
  const defaults = deriveDiscussionComposerDefaults(input.latest, input.memberCount);
  return {
    runKey: input.runKey,
    initializedFromDetail: input.hasDetail,
    ...defaults,
    runtimeMode: resolveDiscussionRuntimeMode(input.latest?.runtimeMode, input.inputRuntimeMode),
  };
}

/**
 * Hydrates composer defaults once per `[environmentId, runId]` when detail first loads so later
 * remote messages never hijack the user's active channel or composer settings.
 */
export function reconcileComposerRoomState(
  state: DiscussionComposerRoomState,
  input: {
    readonly runKey: string;
    readonly hasDetail: boolean;
    readonly latest: DiscussionMessage | undefined;
    readonly memberCount: number;
    readonly inputRuntimeMode: RuntimeMode | undefined;
  },
): DiscussionComposerRoomState {
  if (state.runKey !== input.runKey) {
    return createInitialComposerRoomState(input);
  }
  if (!state.initializedFromDetail && input.hasDetail) {
    return createInitialComposerRoomState(input);
  }
  return state;
}

export function resolveDiscussionRuntimeMode(
  latestMode: RuntimeMode | undefined,
  inputMode: RuntimeMode | undefined,
): RuntimeMode {
  return latestMode ?? inputMode ?? "approval-required";
}

export interface DiscussionRuntimeModeState {
  readonly choices: ReadonlyArray<RuntimeModeChoice>;
  readonly effectiveMode: RuntimeMode;
  readonly denialReason: string | null;
}

export interface DiscussionProviderLimitsState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly limits?: ReadonlyArray<ProviderRuntimeModeLimit> | undefined;
  readonly error?: string | null | undefined;
}

export function sharedRuntimeModeLimitsInstance(
  selections: ReadonlyArray<Pick<ModelSelection, "instanceId">>,
): ProviderInstanceId | undefined {
  const first = selections[0];
  if (!first) return undefined;
  return selections.every((selection) => selection.instanceId === first.instanceId)
    ? first.instanceId
    : undefined;
}

/**
 * Picks the members whose runtime-mode capabilities govern this send: actual resolved recipients
 * for single-pass sends, or all eligible active members when open-floor follow-ups can invite them.
 */
export function resolveRuntimeModeTargetSelections<TSelection>(input: {
  readonly responseMode: DiscussionResponseMode;
  readonly followUps: number;
  readonly recipients: ReadonlyArray<number>;
  readonly activeEligible: ReadonlyArray<number>;
  readonly selections: ReadonlyArray<TSelection>;
}): ReadonlyArray<TSelection> {
  const indices =
    input.responseMode === "free" && input.followUps > 0 ? input.activeEligible : input.recipients;
  const resolved = indices.flatMap((index) => {
    const selection = input.selections[index];
    return selection !== undefined ? [selection] : [];
  });
  if (resolved.length > 0) return resolved;
  const fallbackEligible = input.activeEligible.flatMap((index) => {
    const selection = input.selections[index];
    return selection !== undefined ? [selection] : [];
  });
  return fallbackEligible.length > 0 ? fallbackEligible : input.selections;
}

/** Whether a queued message carries rich Web-only payloads that mobile cannot restore on cancel. */
export function hasUnrestorableQueuedPayload(
  message: Pick<DiscussionMessage, "shares" | "shareOnly" | "materials" | "quotes">,
): boolean {
  return (
    message.shareOnly === true ||
    (message.shares?.length ?? 0) > 0 ||
    (message.materials?.attachments.length ?? 0) > 0 ||
    message.materials?.context !== undefined ||
    message.quotes.length > 0
  );
}

const EMPTY_QUEUE_FINGERPRINT = "__empty__";

function canonicalJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  const entries = Object.entries(value as Readonly<Record<string, unknown>>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  const sorted: Record<string, unknown> = {};
  for (const [key, entryValue] of entries) {
    sorted[key] = canonicalJsonValue(entryValue);
  }
  return sorted;
}

export function queuedDiscussionFingerprint(
  queued: { readonly turn: number; readonly message: DiscussionMessage } | null | undefined,
): string {
  if (!queued) return EMPTY_QUEUE_FINGERPRINT;
  return JSON.stringify(canonicalJsonValue({ turn: queued.turn, message: queued.message }));
}

export function isQueuedDiscussionUnchanged(
  capturedFingerprint: string,
  liveQueued: { readonly turn: number; readonly message: DiscussionMessage } | null | undefined,
): boolean {
  return capturedFingerprint === queuedDiscussionFingerprint(liveQueued);
}

export interface DiscussionDestructiveSnapshot {
  readonly status: WorkflowRun["status"];
  readonly detail: string | null;
  readonly updatedAt: string;
  readonly totalTurns: number;
  readonly isActive: boolean;
  readonly isArchived: boolean;
  readonly queueFingerprint: string;
}

function completedMessageTurnCount(
  steps: ReadonlyArray<{ readonly name: string; readonly status: string }> | undefined,
): number {
  if (!steps) return 0;
  let completed = 0;
  for (const step of steps) {
    if (/^message-\d+$/.test(step.name) && step.status === "completed") {
      completed += 1;
    }
  }
  return completed;
}

export function discussionDestructiveStateSnapshot(detail: {
  readonly run: Pick<WorkflowRun, "status" | "detail" | "updatedAt" | "endedAt" | "tags">;
  readonly steps?: ReadonlyArray<{ readonly name: string; readonly status: string }>;
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "totalTurns"> | null | undefined;
  readonly queuedDiscussion?: WorkflowRunDetail["queuedDiscussion"] | null;
}): DiscussionDestructiveSnapshot {
  return {
    status: detail.run.status,
    detail: detail.run.detail ?? null,
    updatedAt: detail.run.updatedAt,
    totalTurns: detail.discussionHistory?.totalTurns ?? completedMessageTurnCount(detail.steps),
    isActive: isDiscussionRunActiveForArchive(detail.run),
    isArchived: isDiscussionArchived(detail.run),
    queueFingerprint: queuedDiscussionFingerprint(detail.queuedDiscussion),
  };
}

export function isDestructiveSnapshotUnchanged(
  expected: DiscussionDestructiveSnapshot,
  live: {
    readonly run: Pick<WorkflowRun, "status" | "detail" | "updatedAt" | "endedAt" | "tags">;
    readonly steps?: ReadonlyArray<{ readonly name: string; readonly status: string }>;
    readonly discussionHistory?: Pick<DiscussionHistoryMeta, "totalTurns"> | null | undefined;
    readonly queuedDiscussion?: WorkflowRunDetail["queuedDiscussion"] | null;
  },
): boolean {
  const current = discussionDestructiveStateSnapshot(live);
  return (
    expected.status === current.status &&
    expected.detail === current.detail &&
    expected.updatedAt === current.updatedAt &&
    expected.totalTurns === current.totalTurns &&
    expected.isActive === current.isActive &&
    expected.isArchived === current.isArchived &&
    expected.queueFingerprint === current.queueFingerprint
  );
}

/**
 * Intersects runtime modes supported by all participating members and applies the
 * environment's managed policy ceiling and folder limits so unsupported or disallowed
 * modes cannot be sent.
 */
export function resolveDiscussionRuntimeModeState(input: {
  readonly requestedMode: RuntimeMode;
  readonly selections: ReadonlyArray<Pick<ModelSelection, "instanceId">>;
  readonly serverConfig: ServerConfig | null;
  readonly providerLimits?: ReadonlyArray<ProviderRuntimeModeLimit> | undefined;
  readonly providerLimitsState?: DiscussionProviderLimitsState | undefined;
  readonly resolve: M;
}): DiscussionRuntimeModeState {
  const providers = input.serverConfig?.providers ?? [];
  const restrictedModeSets: Array<ReadonlyArray<RuntimeMode>> = [];

  for (const selection of input.selections) {
    const provider = providers.find((item) => item.instanceId === selection.instanceId);
    if (provider?.supportedRuntimeModes && provider.supportedRuntimeModes.length > 0) {
      restrictedModeSets.push(provider.supportedRuntimeModes);
    }
  }

  let intersectedModes: ReadonlyArray<RuntimeMode> | undefined;
  if (restrictedModeSets.length > 0) {
    const allModes = RUNTIME_MODE_CHOICES.map((choice) => choice.mode);
    const common = allModes.filter((mode) =>
      restrictedModeSets.every((supported) => supported.includes(mode)),
    );
    if (common.length === 0) {
      return {
        choices: [],
        effectiveMode: "approval-required",
        denialReason: input.resolve(
          msg("Selected members do not share a compatible permission mode."),
        ),
      };
    }
    intersectedModes = common;
  }

  const effectiveLimits = input.providerLimitsState?.limits ?? input.providerLimits;
  const baseChoices = runtimeModeChoicesForSupportedModes(intersectedModes);
  const choices = withProviderRuntimeModeLimits(
    withManagedRuntimeModeLimits(baseChoices, [input.serverConfig?.managedPolicy], input.resolve),
    effectiveLimits,
    input.resolve,
  );
  const allowedChoices = choices.filter((choice) => choice.disabledReason === undefined);
  const allowedModes = allowedChoices.map((choice) => choice.mode);

  const clamped =
    allowedModes.length > 0
      ? (clampManagedRuntimeMode(
          input.serverConfig?.managedPolicy,
          compatibleRuntimeModeForChoices(input.requestedMode, allowedChoices),
          allowedModes,
        ) ?? allowedModes[0]!)
      : compatibleRuntimeModeForChoices(input.requestedMode, choices);

  const selectedChoice = choices.find((choice) => choice.mode === clamped);
  let denialReason = selectedChoice?.disabledReason ?? null;
  if (denialReason === null && input.providerLimitsState?.status === "loading") {
    denialReason = input.resolve(msg("Checking folder permission limits…"));
  } else if (denialReason === null && input.providerLimitsState?.status === "error") {
    denialReason =
      input.providerLimitsState.error?.trim() ||
      input.resolve(msg("Could not verify folder permission limits."));
  }

  return {
    choices,
    effectiveMode: clamped,
    denialReason,
  };
}

export const MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES = 5;

export type DiscussionConversationReference = ThreadContextRecord | DiscussionContextRecord;

export function discussionConversationReferenceKey(
  record: DiscussionConversationReference,
): string {
  return record.kind === "thread"
    ? `thread:${record.environmentId}/${record.threadId}`
    : `discussion:${record.environmentId}/${record.runId}`;
}

export function extractDiscussionConversationReferencesFromText(input: {
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly currentRunId?: string | null | undefined;
  readonly selectedReferences?: ReadonlyArray<DiscussionConversationReference> | undefined;
  readonly readThreadShell: (ref: ScopedThreadRef) => EnvironmentThreadShell | null;
  readonly readDiscussionTitle: (ref: DiscussionLinkRef) => string | undefined;
}): {
  readonly text: string;
  readonly materials?: DiscussionMaterials | undefined;
} {
  let acceptedCount = 0;
  const acceptedContextIdByKey = new Map<string, DiscussionConversationReference["contextId"]>();
  const selectedRecords: Array<DiscussionConversationReference> = [];
  for (const record of input.selectedReferences ?? []) {
    if (record.environmentId !== input.environmentId) continue;
    if (record.kind === "thread") {
      const shell = input.readThreadShell({
        environmentId: record.environmentId,
        threadId: record.threadId,
      });
      if (shell !== null && (shell.deletedAt !== null || shell.workflowRun?.discussion)) {
        continue;
      }
    } else if (input.currentRunId && record.runId === input.currentRunId) {
      continue;
    }
    const key = discussionConversationReferenceKey(record);
    if (acceptedContextIdByKey.has(key)) continue;
    if (acceptedCount >= MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES) break;
    acceptedContextIdByKey.set(key, record.contextId);
    acceptedCount += 1;
    selectedRecords.push(record);
  }
  const threads = threadLinkContextReferences(
    input.text,
    [],
    (ref) => input.readThreadShell(ref)?.title,
    (record) => {
      if (record.environmentId !== input.environmentId) return undefined;
      const shell = input.readThreadShell({
        environmentId: record.environmentId,
        threadId: record.threadId,
      });
      if (shell !== null && (shell.deletedAt !== null || shell.workflowRun?.discussion)) {
        return undefined;
      }
      const key = `thread:${record.environmentId}/${record.threadId}`;
      const existingContextId = acceptedContextIdByKey.get(key);
      if (existingContextId !== undefined) return existingContextId;
      if (acceptedCount >= MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES) return undefined;
      acceptedContextIdByKey.set(key, record.contextId);
      acceptedCount += 1;
      return record.contextId;
    },
  );
  const discussions = discussionLinkContextReferences(
    threads.text,
    [],
    (ref) => {
      const raw = input.readDiscussionTitle(ref);
      return raw ? discussionDisplayTitle(raw) || undefined : undefined;
    },
    (record) => {
      if (record.environmentId !== input.environmentId) return undefined;
      if (input.currentRunId && record.runId === input.currentRunId) return undefined;
      const key = `discussion:${record.environmentId}/${record.runId}`;
      const existingContextId = acceptedContextIdByKey.get(key);
      if (existingContextId !== undefined) return existingContextId;
      if (acceptedCount >= MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES) return undefined;
      acceptedContextIdByKey.set(key, record.contextId);
      acceptedCount += 1;
      return record.contextId;
    },
  );
  const records: Array<ComposerContextRecord> = [...selectedRecords];
  const existingRecordKeys = new Set(selectedRecords.map(discussionConversationReferenceKey));
  for (const record of [...threads.records, ...discussions.records]) {
    const key = discussionConversationReferenceKey(record);
    if (existingRecordKeys.has(key)) continue;
    existingRecordKeys.add(key);
    records.push(record);
  }
  return {
    text: discussions.text,
    ...(records.length > 0
      ? { materials: { attachments: [], context: { version: 1, records } } }
      : {}),
  };
}

export function buildDiscussionMessagePayload(input: {
  readonly question: string;
  readonly audience: DiscussionAudience;
  readonly recipients: ReadonlyArray<number>;
  readonly responseMode: DiscussionResponseMode;
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly includeHistory: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly t3Tools?: boolean | undefined;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly materials?: DiscussionMaterials | undefined;
  readonly reviewTarget?: DiscussionReviewTarget | undefined;
}): {
  readonly routing: Omit<DiscussionMessage, "question" | "models">;
  readonly message: DiscussionMessage;
} {
  const visibility: DiscussionMessage["visibility"] =
    input.responseMode === "independent"
      ? "independent"
      : input.audience === null
        ? "public"
        : input.audience.length === 1
          ? "single"
          : "group";
  const automatic =
    input.responseMode === "free" && (visibility === "public" || visibility === "group");
  const normalizedFollowUps = clampDiscussionFollowUps(input.followUps);

  const routing: Omit<DiscussionMessage, "question" | "models"> = {
    visibility,
    recipients: [...input.recipients],
    automatic,
    runtimeMode: input.runtimeMode,
    ...(input.t3Tools ? { t3Tools: true } : {}),
    quotes: [],
    ...(input.audience ? { audience: [...input.audience] } : {}),
    ...(automatic ? { followUps: normalizedFollowUps } : {}),
    ...(automatic && input.autoSummarize ? { autoSummarize: true as const } : {}),
    ...(visibility === "independent" && input.includeHistory ? { includeHistory: true } : {}),
    ...(input.materials ? { materials: input.materials } : {}),
  };
  const models = input.selections.map(({ model, options }) => ({
    model,
    ...(options && options.length > 0 ? { options } : {}),
  }));
  const message: DiscussionMessage = {
    ...routing,
    question: input.question,
    models,
    ...(input.audience === null && input.reviewTarget !== undefined
      ? { reviewTarget: input.reviewTarget }
      : {}),
  };
  return { routing, message };
}

export function seedDiscussionUserInputDraft(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  draft: Record<string, PendingUserInputDraftAnswer>,
): Record<string, PendingUserInputDraftAnswer> {
  const seeded: Record<string, PendingUserInputDraftAnswer> = {
    ...seedUserInputDraftAnswers(questions, draft),
  };
  for (const question of questions) {
    const initialOption = question.options.find(
      (option) => (option.value ?? option.label) === question.initialAnswer,
    );
    if (initialOption && !Object.hasOwn(draft, question.id)) {
      seeded[question.id] = {
        selectedOptionValues: [initialOption.value ?? initialOption.label],
      };
    }
  }
  return seeded;
}

/**
 * Expands a step's `turnId` across any server-restart continuation runs linked via
 * `restartContinuationOfRunId` so live replies, worklogs, and approvals stay attached after restart.
 */
export function expandRestartContinuationRunIds(
  seedTurnId: string | undefined,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId">> | undefined,
): ReadonlySet<string> {
  if (!seedTurnId) return new Set();
  const ids = new Set<string>([seedTurnId]);
  if (!runs || runs.length === 0) return ids;
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of runs) {
      const parent = run.restartContinuationOfRunId;
      if (!parent) continue;
      if (ids.has(parent) && !ids.has(run.id)) {
        ids.add(run.id);
        grew = true;
      } else if (ids.has(run.id) && !ids.has(parent)) {
        ids.add(parent);
        grew = true;
      }
    }
  }
  return ids;
}

export function discussionContinuationTurnItems<
  T extends {
    readonly item: {
      readonly threadId: string;
      readonly runId: string | null;
      readonly type: string;
    };
  },
>(rows: readonly T[], threadId: string, turnIds: ReadonlySet<string>): T[] {
  if (turnIds.size === 0) return [];
  if (turnIds.size === 1) {
    const [onlyTurnId] = turnIds;
    return discussionTurnItems(rows, threadId, onlyTurnId!);
  }
  return rows.filter(
    ({ item }) =>
      item.threadId === threadId &&
      item.runId !== null &&
      turnIds.has(item.runId) &&
      item.type !== "user_message",
  );
}

/**
 * Filters pending thread requests to a single discussion turn (including its server-restart
 * continuation chain) so reused member threads do not render duplicate cards on earlier turns.
 */
export function filterPendingRequestsForTurn(input: {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
  readonly turnItems: ReadonlyArray<ThreadStructureTurnItem> | undefined;
  readonly runs?:
    | ReadonlyArray<Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId">>
    | undefined;
  readonly runtimeRequests?:
    | ReadonlyArray<Pick<OrchestrationV2RuntimeRequest, "id" | "nodeId">>
    | undefined;
  readonly nodes?: ReadonlyArray<Pick<OrchestrationV2ExecutionNode, "id" | "runId">> | undefined;
  readonly turnId: string | undefined;
  readonly isLatestTurnForThread: boolean;
}): {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
} {
  const matchedTurnIds = expandRestartContinuationRunIds(input.turnId, input.runs);
  const runIdByRequestId = new Map<string, string | null>();
  if (input.runtimeRequests && input.nodes) {
    const nodeRunIdById = new Map<string, string | null>(
      input.nodes.map((node) => {
        const trimmed = typeof node.runId === "string" ? node.runId.trim() : "";
        return [node.id, trimmed.length > 0 ? trimmed : null] as const;
      }),
    );
    for (const request of input.runtimeRequests) {
      const nodeRunId = nodeRunIdById.get(request.nodeId) ?? null;
      if (nodeRunId !== null) {
        runIdByRequestId.set(request.id, nodeRunId);
      }
    }
  }
  for (const item of input.turnItems ?? []) {
    if (item.type === "approval_request" || item.type === "user_input_request") {
      const itemRunId = typeof item.runId === "string" ? item.runId.trim() : "";
      if (itemRunId.length > 0) {
        runIdByRequestId.set(item.requestId, itemRunId);
      } else if (!runIdByRequestId.has(item.requestId)) {
        runIdByRequestId.set(item.requestId, null);
      }
    }
  }

  const belongsToTurn = (requestId: string): boolean => {
    const requestRunId = runIdByRequestId.get(requestId) ?? null;
    if (requestRunId !== null && matchedTurnIds.size > 0) {
      return matchedTurnIds.has(requestRunId);
    }
    return input.isLatestTurnForThread;
  };

  return {
    approvals: input.approvals.filter((approval) => belongsToTurn(approval.requestId)),
    userInputs: input.userInputs.filter((prompt) => belongsToTurn(prompt.requestId)),
  };
}

/**
 * Maps `${stepEnvId}:${threadId}` to the single reply step name that owns fallback
 * (turnId-less) pending requests: prefers an actively running step, otherwise the latest turn's reply.
 */
export function latestReplyKeyByThread(
  scopedTimeline: DiscussionTimeline,
  discussionEnvironmentId: EnvironmentId,
): ReadonlyMap<string, string> {
  const ownerByThread = new Map<string, { readonly name: string; readonly running: boolean }>();
  for (const turnItem of scopedTimeline) {
    for (const reply of turnItem.replies) {
      const step = reply.step;
      const threadId = step?.threadId;
      if (!step || !threadId) continue;
      const stepEnvId = discussionStepEnvironmentId(step.environmentId, discussionEnvironmentId);
      const threadKey = `${stepEnvId}:${threadId}`;
      const isRunning = step.status === "running";
      const existing = ownerByThread.get(threadKey);
      if (!existing || isRunning || !existing.running) {
        ownerByThread.set(threadKey, { name: reply.name, running: isRunning });
      }
    }
  }
  return new Map([...ownerByThread.entries()].map(([key, value]) => [key, value.name]));
}

/** Resolves Home's environment + project scope filter into exact scoped project keys. */
export function resolveFilteredProjectKeys(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly resolve: M;
}): ReadonlySet<string> | null {
  if (input.selectedEnvironmentId === null && input.selectedProjectKey === null) {
    return null;
  }
  const scopes = buildHomeProjectScopes(
    {
      projects: input.projects,
      environmentId: input.selectedEnvironmentId,
      projectGroupingMode: input.projectGroupingMode,
    },
    input.resolve,
  );
  if (input.selectedProjectKey !== null) {
    const matchedScope = findHomeProjectScope(scopes, input.selectedProjectKey);
    if (matchedScope === null) return new Set<string>();
    return new Set(
      matchedScope.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)),
    );
  }
  const keys = new Set<string>();
  for (const project of input.projects) {
    if (project.environmentId === input.selectedEnvironmentId) {
      keys.add(scopedProjectKey(project.environmentId, project.id));
    }
  }
  return keys;
}

export function extractMemberActivities(input: {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly threadId: string;
  readonly turnId: string;
  readonly turnIds?: ReadonlySet<string> | undefined;
  readonly resolve: M;
}): ReadonlyArray<ThreadFeedActivity> {
  const scoped = input.turnIds
    ? discussionContinuationTurnItems(input.rows, input.threadId, input.turnIds)
    : discussionTurnItems(input.rows, input.threadId, input.turnId);
  if (scoped.length === 0) return [];
  const feed = buildThreadFeed(scoped, { resolve: input.resolve });
  const result: ThreadFeedActivity[] = [];
  for (const entry of feed) {
    if (entry.type !== "activity-group") continue;
    for (const activity of entry.activities) {
      const itemType = activity.projectedItem.item.type;
      if (
        activity.workEntry.tone === "thinking" ||
        activity.workEntry.tone === "tool" ||
        itemType === "error" ||
        activity.workEntry.questionAnswer !== undefined ||
        itemType === "proposed_plan"
      ) {
        result.push(activity);
      }
    }
  }
  return result;
}

export function formatMemberActivityLabel(
  activity: ThreadFeedActivity,
  expanded: boolean,
  cwd: string | undefined,
  resolve: M,
): string {
  const item = activity.projectedItem.item;
  if (item.type === "reasoning") {
    if (expanded || !activity.workEntry.detail?.trim()) {
      return workEntryRowLabel(activity.workEntry, true, resolve);
    }
    return workEntryRowLabel(activity.workEntry, false, resolve);
  }
  const rawLabel = workEntryRowLabel(activity.workEntry, expanded, resolve);
  return discussionWorkLabel(rawLabel, cwd) || activity.summary;
}

export function isTurnSummaryComplete(state: DiscussionTurnSummaryState): boolean {
  return state.status === "completed" && state.summary !== null;
}

export function clearPickerSessionIfMatch(
  current: DiscussionModelPickerSession | null,
  sessionId: string,
): DiscussionModelPickerSession | null {
  return current?.sessionId === sessionId ? null : current;
}

export function clearPickerSessionForOwner(
  current: DiscussionModelPickerSession | null,
  ownerKey: string,
): DiscussionModelPickerSession | null {
  return current?.ownerKey === ownerKey ? null : current;
}

export type DiscussionTurn = DiscussionTimeline[number];
export type DiscussionMemberReply = DiscussionTurn["replies"][number];
export type DiscussionIndependentTabSelection = number | "all";

export type DiscussionFeedRow =
  | {
      readonly kind: "turn-prompt";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly isLatestTurn: boolean;
      readonly activeIndependentMember: DiscussionIndependentTabSelection;
      readonly processCollapsed: boolean;
    }
  | {
      readonly kind: "process-collapsed";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly replyCount: number;
      readonly participatingMembers: ReadonlyArray<number>;
      readonly replyChain: ReadonlyArray<string>;
      readonly isLatestTurn: boolean;
    }
  | {
      readonly kind: "process-header";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly replyCount: number;
      readonly isTurnRunning: boolean;
      readonly isLatestTurn: boolean;
    }
  | {
      readonly kind: "reply";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly reply: DiscussionMemberReply;
      readonly replyIndex: number;
      readonly isLatestTurn: boolean;
      readonly isLastReplyInTurn: boolean;
    }
  | {
      readonly kind: "process-footer";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly isLatestTurn: boolean;
    }
  | {
      readonly kind: "turn-summary";
      readonly key: string;
      readonly turnIndex: number;
      readonly turn: DiscussionTurn;
      readonly isLatestTurn: boolean;
    };

export type DiscussionRoundMemberStatus =
  | "pending-approval"
  | "running"
  | "failed"
  | "completed"
  | "queued";

export interface DiscussionRoundMemberJumpItem {
  readonly member: number;
  readonly rowKey: string;
  readonly replyName: string;
  readonly status: DiscussionRoundMemberStatus;
  readonly hasPendingApproval: boolean;
  readonly isRunning: boolean;
  readonly replyCount: number;
}

export function discussionPromptRowKey(turn: number): string {
  return `turn-prompt:${turn}`;
}

export function discussionProcessCollapsedRowKey(turn: number): string {
  return `process-collapsed:${turn}`;
}

export function discussionProcessHeaderRowKey(turn: number): string {
  return `process-header:${turn}`;
}

export function discussionProcessFooterRowKey(turn: number): string {
  return `process-footer:${turn}`;
}

export function discussionReplyRowKey(turn: number, replyName: string): string {
  return `reply:${turn}:${replyName}`;
}

export function discussionSummaryRowKey(turn: number): string {
  return `turn-summary:${turn}`;
}

export function parseDiscussionReplyRowKeyTurn(rowKey: string): number | null {
  const match = /^reply:(\d+):/.exec(rowKey);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) ? parsed : null;
}

export function isVisibleDiscussionReply(reply: DiscussionMemberReply): boolean {
  const step = reply.step;
  return !(
    step?.status === "completed" &&
    typeof step.result === "string" &&
    step.result.trim() === DISCUSSION_PASS
  );
}

function toMemberIndexSet(
  indices: ReadonlySet<number> | ReadonlyArray<number> | undefined,
): ReadonlySet<number> {
  if (indices === undefined) return new Set<number>();
  return indices instanceof Set ? indices : new Set(indices);
}

export function resolveIndependentTabSelection(input: {
  readonly turn: DiscussionTurn;
  readonly selectedTab?: DiscussionIndependentTabSelection | undefined;
  readonly pendingMemberIndices?: ReadonlySet<number> | ReadonlyArray<number> | undefined;
}): DiscussionIndependentTabSelection {
  const visibleReplies = input.turn.replies.filter(isVisibleDiscussionReply);
  if (input.turn.message.visibility !== "independent" || visibleReplies.length < 2) {
    return "all";
  }
  if (input.selectedTab === "all") return "all";
  if (
    typeof input.selectedTab === "number" &&
    visibleReplies.some((reply) => reply.member === input.selectedTab)
  ) {
    return input.selectedTab;
  }
  const pendingSet = toMemberIndexSet(input.pendingMemberIndices);
  const pendingReply = visibleReplies.find((reply) => pendingSet.has(reply.member));
  if (pendingReply !== undefined) return pendingReply.member;
  const runningReply = visibleReplies.find((reply) => reply.step?.status === "running");
  if (runningReply !== undefined) return runningReply.member;
  return visibleReplies[0]!.member;
}

export interface BuildDiscussionFeedRowsInput {
  readonly turns: DiscussionTimeline;
  readonly members?: ReadonlyArray<{ readonly name: string }> | undefined;
  readonly steps?: ReadonlyArray<WorkflowStep> | undefined;
  readonly stepByName?: ReadonlyMap<string, WorkflowStep> | undefined;
  readonly latestAllTurn?: number | undefined;
  readonly runEnded?: boolean | undefined;
  readonly runStatus?: WorkflowRun["status"] | undefined;
  readonly processOpenOverrides?:
    | ReadonlyMap<number, boolean>
    | Readonly<Record<number, boolean>>
    | undefined;
  readonly independentTabByTurn?:
    | ReadonlyMap<number, DiscussionIndependentTabSelection>
    | Readonly<Record<number, DiscussionIndependentTabSelection>>
    | undefined;
  readonly pendingMembersByTurn?:
    | ReadonlyMap<number, ReadonlySet<number> | ReadonlyArray<number>>
    | Readonly<Record<number, ReadonlySet<number> | ReadonlyArray<number>>>
    | undefined;
  readonly shouldIncludeSummary?:
    | ((turn: DiscussionTurn, isLatestTurn: boolean) => boolean)
    | undefined;
}

function isReadonlyTurnMap<T>(
  source: ReadonlyMap<number, T> | Readonly<Record<number, T>>,
): source is ReadonlyMap<number, T> {
  return source instanceof Map;
}

function lookupTurnRecord<T>(
  source: ReadonlyMap<number, T> | Readonly<Record<number, T>> | undefined,
  turn: number,
): T | undefined {
  if (source === undefined) return undefined;
  return isReadonlyTurnMap(source) ? source.get(turn) : source[turn];
}

interface DiscussionTurnProcessState {
  readonly visibleReplies: ReadonlyArray<DiscussionMemberReply>;
  readonly completedReplies: ReadonlyArray<DiscussionMemberReply>;
  readonly summaryState: DiscussionTurnSummaryState;
  readonly isTurnRunning: boolean;
  readonly hasCollapsibleProcess: boolean;
  readonly isProcessExpanded: boolean;
  readonly processCollapsed: boolean;
}

function resolveTurnProcessState(input: {
  readonly turn: DiscussionTurn;
  readonly latestTurnInView: number;
  readonly latestAllTurn: number;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly stepByName: ReadonlyMap<string, WorkflowStep>;
  readonly runEnded: boolean;
  readonly runStatus: WorkflowRun["status"];
  readonly processOpenOverrides:
    | ReadonlyMap<number, boolean>
    | Readonly<Record<number, boolean>>
    | undefined;
}): DiscussionTurnProcessState {
  const { turn } = input;
  const turnIndex = turn.turn;
  const visibleReplies = turn.replies.filter(isVisibleDiscussionReply);
  const completedReplies = visibleReplies.filter(
    ({ step }) =>
      step?.status === "completed" &&
      typeof step.result === "string" &&
      step.result.trim().length > 0 &&
      step.result.trim() !== DISCUSSION_PASS,
  );
  const summaryState = discussionTurnSummary(input.steps, turnIndex, input.stepByName);
  const isTurnRunning = isDiscussionTurnRunning({
    turn: turnIndex,
    message: turn.message,
    replies: turn.replies,
    stepNames: input.stepByName,
    summaryStatus: summaryState.status,
    latestAllTurn: input.latestAllTurn,
    runEnded: input.runEnded,
    runStatus: input.runStatus,
  });
  const hasCollapsibleProcess =
    turn.message.visibility !== "independent" &&
    turn.replies.length >= 2 &&
    visibleReplies.length > 0;
  const processCollapsedByDefault = discussionProcessCollapseDefault({
    turn: turnIndex,
    latestTurnInView: input.latestTurnInView,
    visibility: turn.message.visibility,
    automatic: turn.message.automatic,
    replyCount: turn.replies.length,
    hasCompletedSummary: isTurnSummaryComplete(summaryState),
    isRunning: isTurnRunning,
  });
  const processOpenOverride = lookupTurnRecord(input.processOpenOverrides, turnIndex);
  const isProcessExpanded =
    !hasCollapsibleProcess || isTurnRunning || (processOpenOverride ?? !processCollapsedByDefault);
  const processCollapsed = hasCollapsibleProcess && !isProcessExpanded;

  return {
    visibleReplies,
    completedReplies,
    summaryState,
    isTurnRunning,
    hasCollapsibleProcess,
    isProcessExpanded,
    processCollapsed,
  };
}

export interface DiscussionViewCollapsibleProcessesInput {
  readonly turns: DiscussionTimeline;
  readonly steps?: ReadonlyArray<WorkflowStep> | undefined;
  readonly stepByName?: ReadonlyMap<string, WorkflowStep> | undefined;
  readonly latestAllTurn?: number | undefined;
  readonly runEnded?: boolean | undefined;
  readonly runStatus?: WorkflowRun["status"] | undefined;
  readonly processOpenOverrides?:
    | ReadonlyMap<number, boolean>
    | Readonly<Record<number, boolean>>
    | undefined;
}

export interface DiscussionViewCollapsibleProcesses {
  readonly collapsibleTurnNumbers: ReadonlyArray<number>;
  readonly expandedTurnNumbers: ReadonlyArray<number>;
  readonly runningTurnNumbers: ReadonlySet<number>;
  readonly hasExpandedProcesses: boolean;
}

export function resolveDiscussionViewCollapsibleProcesses(
  input: DiscussionViewCollapsibleProcessesInput,
): DiscussionViewCollapsibleProcesses {
  const latestTurnInView = input.turns.at(-1)?.turn ?? -1;
  const latestAllTurn = input.latestAllTurn ?? latestTurnInView;
  const steps = input.steps ?? [];
  const stepByName = input.stepByName ?? new Map(steps.map((step) => [step.name, step]));
  const runEnded = input.runEnded ?? false;
  const runStatus = input.runStatus ?? "waiting";

  const collapsibleTurnNumbers: number[] = [];
  const expandedTurnNumbers: number[] = [];
  const runningTurnNumbers = new Set<number>();

  for (const turn of input.turns) {
    const state = resolveTurnProcessState({
      turn,
      latestTurnInView,
      latestAllTurn,
      steps,
      stepByName,
      runEnded,
      runStatus,
      processOpenOverrides: input.processOpenOverrides,
    });
    if (state.isTurnRunning) {
      runningTurnNumbers.add(turn.turn);
      continue;
    }
    if (!state.hasCollapsibleProcess) continue;
    collapsibleTurnNumbers.push(turn.turn);
    if (state.isProcessExpanded) {
      expandedTurnNumbers.push(turn.turn);
    }
  }

  return {
    collapsibleTurnNumbers,
    expandedTurnNumbers,
    runningTurnNumbers,
    hasExpandedProcesses: expandedTurnNumbers.length > 0,
  };
}

export function buildDiscussionProcessToggleOverrides(input: {
  readonly previousScopeKey: string;
  readonly previousOverrides: ReadonlyMap<number, boolean>;
  readonly targetScopeKey: string;
  readonly collapsibleTurnNumbers: ReadonlyArray<number>;
  readonly expanded: boolean;
}): {
  readonly scopeKey: string;
  readonly overrides: ReadonlyMap<number, boolean>;
} | null {
  if (input.collapsibleTurnNumbers.length === 0) return null;
  const base =
    input.previousScopeKey === input.targetScopeKey
      ? input.previousOverrides
      : new Map<number, boolean>();
  const next = setDiscussionProcessOverrides(base, input.collapsibleTurnNumbers, input.expanded);
  if (input.previousScopeKey === input.targetScopeKey && next === base) {
    return null;
  }
  return { scopeKey: input.targetScopeKey, overrides: next };
}

export function buildDiscussionFeedRows(
  input: BuildDiscussionFeedRowsInput,
): ReadonlyArray<DiscussionFeedRow> {
  const rows: DiscussionFeedRow[] = [];
  const lastIndex = input.turns.length - 1;
  const latestTurnInView = input.turns.at(-1)?.turn ?? -1;
  const latestAllTurn = input.latestAllTurn ?? latestTurnInView;
  const steps = input.steps ?? [];
  const stepByName = input.stepByName ?? new Map(steps.map((step) => [step.name, step]));
  const runEnded = input.runEnded ?? false;
  const runStatus = input.runStatus ?? "waiting";
  const members = input.members ?? [];

  for (let index = 0; index < input.turns.length; index += 1) {
    const turn = input.turns[index]!;
    const turnIndex = turn.turn;
    const isLatestTurn = index === lastIndex;
    const {
      visibleReplies,
      completedReplies,
      isTurnRunning,
      hasCollapsibleProcess,
      processCollapsed,
    } = resolveTurnProcessState({
      turn,
      latestTurnInView,
      latestAllTurn,
      steps,
      stepByName,
      runEnded,
      runStatus,
      processOpenOverrides: input.processOpenOverrides,
    });
    const processReplyCount =
      completedReplies.length > 0 ? completedReplies.length : visibleReplies.length;

    const pendingMemberIndices = lookupTurnRecord(input.pendingMembersByTurn, turnIndex);
    const selectedTab = lookupTurnRecord(input.independentTabByTurn, turnIndex);
    const activeIndependentMember = resolveIndependentTabSelection({
      turn,
      selectedTab,
      pendingMemberIndices,
    });

    rows.push({
      kind: "turn-prompt",
      key: discussionPromptRowKey(turnIndex),
      turnIndex,
      turn,
      isLatestTurn,
      activeIndependentMember,
      processCollapsed,
    });

    if (processCollapsed) {
      const participatingMembers = [
        ...new Set(
          (completedReplies.length > 0 ? completedReplies : visibleReplies).map(
            ({ member }) => member,
          ),
        ),
      ];
      const replyChain = discussionReplyChainPreview(visibleReplies, members);
      rows.push({
        kind: "process-collapsed",
        key: discussionProcessCollapsedRowKey(turnIndex),
        turnIndex,
        turn,
        replyCount: processReplyCount,
        participatingMembers,
        replyChain,
        isLatestTurn,
      });
    } else {
      if (hasCollapsibleProcess) {
        rows.push({
          kind: "process-header",
          key: discussionProcessHeaderRowKey(turnIndex),
          turnIndex,
          turn,
          replyCount: processReplyCount,
          isTurnRunning,
          isLatestTurn,
        });
      }

      const emittedReplies =
        turn.message.visibility === "independent" &&
        visibleReplies.length >= 2 &&
        activeIndependentMember !== "all"
          ? visibleReplies.filter((reply) => reply.member === activeIndependentMember)
          : visibleReplies;

      for (let replyIndex = 0; replyIndex < emittedReplies.length; replyIndex += 1) {
        const reply = emittedReplies[replyIndex]!;
        rows.push({
          kind: "reply",
          key: discussionReplyRowKey(turnIndex, reply.name),
          turnIndex,
          turn,
          reply,
          replyIndex,
          isLatestTurn,
          isLastReplyInTurn: replyIndex === emittedReplies.length - 1,
        });
      }

      if (hasCollapsibleProcess && !isTurnRunning) {
        rows.push({
          kind: "process-footer",
          key: discussionProcessFooterRowKey(turnIndex),
          turnIndex,
          turn,
          isLatestTurn,
        });
      }
    }

    const includeSummary =
      input.shouldIncludeSummary !== undefined
        ? input.shouldIncludeSummary(turn, isLatestTurn)
        : true;
    if (includeSummary) {
      rows.push({
        kind: "turn-summary",
        key: discussionSummaryRowKey(turnIndex),
        turnIndex,
        turn,
        isLatestTurn,
      });
    }
  }

  return rows;
}

export function buildRoundMemberJumpItems(
  turn: DiscussionTurn,
  pendingMemberIndices?: ReadonlySet<number> | ReadonlyArray<number>,
  pendingReplyNames?: ReadonlySet<string>,
): ReadonlyArray<DiscussionRoundMemberJumpItem> {
  const visibleReplies = turn.replies.filter(isVisibleDiscussionReply);
  if (visibleReplies.length === 0) return [];

  const pendingSet = toMemberIndexSet(pendingMemberIndices);
  const repliesByMember = new Map<number, DiscussionMemberReply[]>();
  for (const reply of visibleReplies) {
    const existing = repliesByMember.get(reply.member);
    if (existing) {
      existing.push(reply);
    } else {
      repliesByMember.set(reply.member, [reply]);
    }
  }

  const items: DiscussionRoundMemberJumpItem[] = [];
  for (const [member, memberReplies] of repliesByMember) {
    const exactPendingReply = pendingReplyNames
      ? memberReplies.find((reply) => pendingReplyNames.has(reply.name))
      : undefined;
    const runningReply = memberReplies.find((reply) => reply.step?.status === "running");
    const hasPendingApproval = exactPendingReply !== undefined || pendingSet.has(member);
    const isRunning = runningReply !== undefined;
    const hasFailed = memberReplies.some((reply) => reply.step?.status === "failed");
    const hasCompleted = memberReplies.some((reply) => reply.step?.status === "completed");

    let targetReply: DiscussionMemberReply;
    if (exactPendingReply !== undefined) {
      targetReply = exactPendingReply;
    } else if (hasPendingApproval) {
      targetReply =
        runningReply ??
        memberReplies.findLast((reply) => reply.step !== undefined) ??
        memberReplies[0]!;
    } else if (runningReply !== undefined) {
      targetReply = runningReply;
    } else {
      targetReply = memberReplies[0]!;
    }

    const status: DiscussionRoundMemberStatus = hasPendingApproval
      ? "pending-approval"
      : isRunning
        ? "running"
        : hasFailed
          ? "failed"
          : hasCompleted
            ? "completed"
            : "queued";

    items.push({
      member,
      rowKey: discussionReplyRowKey(turn.turn, targetReply.name),
      replyName: targetReply.name,
      status,
      hasPendingApproval,
      isRunning,
      replyCount: memberReplies.length,
    });
  }

  return items;
}

export function findFeedRowIndexByKey(
  rows: ReadonlyArray<Pick<DiscussionFeedRow, "key">>,
  rowKey: string,
): number {
  return rows.findIndex((row) => row.key === rowKey);
}

export interface DiscussionJumpPlan {
  readonly targetRowKey: string;
  readonly expandProcessTurn: number | null;
  readonly expandReplyKey: string | null;
  readonly immediateRowIndex: number;
}

export function resolveDiscussionJumpPlan(input: {
  readonly rows: ReadonlyArray<Pick<DiscussionFeedRow, "key">>;
  readonly rowKey: string;
  readonly collapsedReplyKeys?: ReadonlySet<string> | undefined;
}): DiscussionJumpPlan {
  const immediateRowIndex = findFeedRowIndexByKey(input.rows, input.rowKey);
  const replyTurn = parseDiscussionReplyRowKeyTurn(input.rowKey);
  const expandReplyKey =
    replyTurn !== null && input.collapsedReplyKeys?.has(input.rowKey) ? input.rowKey : null;
  const expandProcessTurn =
    immediateRowIndex < 0 &&
    replyTurn !== null &&
    findFeedRowIndexByKey(input.rows, discussionProcessCollapsedRowKey(replyTurn)) >= 0
      ? replyTurn
      : null;
  return {
    targetRowKey: input.rowKey,
    expandProcessTurn,
    expandReplyKey,
    immediateRowIndex,
  };
}

export function resolveDiscussionTurnJumpRowKey(input: {
  readonly rows: ReadonlyArray<Pick<DiscussionFeedRow, "key">>;
  readonly turn: number;
  readonly target?: "prompt" | "summary" | undefined;
}): string {
  if (input.target === "summary") {
    const summaryKey = discussionSummaryRowKey(input.turn);
    if (findFeedRowIndexByKey(input.rows, summaryKey) >= 0) {
      return summaryKey;
    }
  }
  return discussionPromptRowKey(input.turn);
}

/**
 * Resolves the implementation thread's runtimeMode from the project's default (never the
 * discussion's approval-required mode), clamped by managed policy and provider capabilities.
 */
export function resolveDiscussionImplementationRuntimeMode(input: {
  readonly defaultRuntimeMode: RuntimeMode;
  readonly serverConfig: ServerConfig | null;
  readonly instanceId: ProviderInstanceId | undefined;
}): RuntimeMode {
  const provider =
    input.instanceId !== undefined
      ? providerForInstance(input.serverConfig, input.instanceId)
      : undefined;
  const supportedChoices = runtimeModeChoicesForSupportedModes(provider?.supportedRuntimeModes);
  const managedChoices = withManagedRuntimeModeLimits(supportedChoices, [
    input.serverConfig?.managedPolicy,
  ]);
  const allowedChoices = managedChoices.filter((choice) => choice.disabledReason === undefined);
  const allowedModes = allowedChoices.map((choice) => choice.mode);
  if (allowedModes.length > 0) {
    const clamped =
      clampManagedRuntimeMode(
        input.serverConfig?.managedPolicy,
        input.defaultRuntimeMode,
        allowedModes,
      ) ?? allowedModes[0]!;
    if (allowedModes.includes(clamped)) {
      return clamped;
    }
    return (
      allowedModes.findLast((candidate) => !isRuntimeModeAbove(candidate, clamped)) ??
      allowedModes[0]!
    );
  }
  return compatibleRuntimeModeForChoices(input.defaultRuntimeMode, supportedChoices);
}

export interface DiscussionImplementSheetDefaults {
  readonly mode: DiscussionImplementationMode;
  readonly targetThreadId: ThreadId | null;
  readonly selectedMemberIndex: number | null;
}

export function resolveDiscussionImplementSheetDefaults(input: {
  readonly resolved: ResolvedDiscussionLinkableImplementations;
  readonly activeMembers: ReadonlyArray<number>;
  readonly preferredMember?: number | null | undefined;
}): DiscussionImplementSheetDefaults {
  const preferredMember =
    input.preferredMember !== undefined &&
    input.preferredMember !== null &&
    input.activeMembers.includes(input.preferredMember)
      ? input.preferredMember
      : null;
  const defaultMember = preferredMember ?? input.activeMembers[0] ?? null;
  const eligibleCandidates = input.resolved.continueCandidates.filter((item) => item.canContinue);
  const defaultContinueTarget =
    input.resolved.defaultContinueTarget !== null &&
    input.resolved.defaultContinueTarget.canContinue
      ? input.resolved.defaultContinueTarget
      : null;

  if (defaultContinueTarget !== null) {
    return {
      mode: "continue",
      targetThreadId: defaultContinueTarget.link.threadId,
      selectedMemberIndex: defaultMember,
    };
  }
  return {
    mode: "new",
    targetThreadId: eligibleCandidates.at(-1)?.link.threadId ?? null,
    selectedMemberIndex: defaultMember,
  };
}

const BRIEF_SUMMARY_TRUNCATION_SUFFIX = "\n...[truncated]";

function truncateSummaryForEditableBrief(summary: string): string {
  const trimmed = summary.trim();
  if (trimmed.length <= MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS) return trimmed;
  let end = MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS - BRIEF_SUMMARY_TRUNCATION_SUFFIX.length;
  const prevCode = trimmed.charCodeAt(end - 1);
  if (end > 0 && prevCode >= 0xd800 && prevCode <= 0xdbff) {
    end -= 1;
  }
  return `${trimmed.slice(0, end).trimEnd()}${BRIEF_SUMMARY_TRUNCATION_SUFFIX}`;
}

export function buildDiscussionImplementDefaultBrief(input: {
  readonly mode: DiscussionImplementationMode;
  readonly summaryMarkdown?: string | null | undefined;
  readonly newInstruction: string;
  readonly continueInstruction: string;
  readonly includeSummaryInContinue?: boolean | undefined;
}): string {
  const summary = input.summaryMarkdown?.trim() ?? "";
  if (input.mode === "continue") {
    if (input.includeSummaryInContinue && summary) {
      return `${input.continueInstruction}\n\n${truncateSummaryForEditableBrief(summary)}`;
    }
    return input.continueInstruction;
  }
  if (!summary) return input.newInstruction;
  return `${input.newInstruction}\n\n${truncateSummaryForEditableBrief(summary)}`;
}

export function formatDiscussionImplementationLabel(
  impl: Pick<DiscussionLinkableImplementation, "link" | "thread">,
  members: ReadonlyArray<{ readonly name: string }>,
  fallbackLabel: string,
): string {
  const explicitLabel = impl.link.label?.trim();
  if (explicitLabel) return explicitLabel;
  if (impl.link.member !== undefined) {
    const memberName = members[impl.link.member]?.name?.trim();
    if (memberName) return memberName;
  }
  const threadTitle = impl.thread?.title?.trim();
  if (threadTitle) return threadTitle;
  return fallbackLabel;
}

export function isDiscussionImplementationReviewed(
  impl: Pick<DiscussionLinkableImplementation, "link">,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>,
  history?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined,
): boolean {
  const linkedTime = Date.parse(impl.link.linkedAt);
  const effective = effectiveDiscussionReviewTurns(steps, history);
  for (const step of steps) {
    const match = /^review-(\d+)$/.exec(step.name);
    if (!match || step.status !== "completed") continue;
    const reviewTurn = Number(match[1]);
    if (!Number.isSafeInteger(reviewTurn)) continue;
    const snapshot = resolveDiscussionReviewSnapshot([step], reviewTurn);
    if (
      snapshot === null ||
      snapshot.threadId !== impl.link.threadId ||
      snapshot.reviewed === false ||
      !effective.has(reviewTurn)
    )
      continue;
    const reviewedTime = Date.parse(snapshot.createdAt);
    if (
      reviewTurn > impl.link.turn ||
      (Number.isFinite(linkedTime) && Number.isFinite(reviewedTime) && reviewedTime >= linkedTime)
    ) {
      return true;
    }
  }
  return false;
}

export type DiscussionTopStripState<TBranch = { readonly audience: ReadonlyArray<number> }> =
  | {
      readonly kind: "impl-needs-approval";
      readonly implementation: DiscussionLinkableImplementation;
    }
  | {
      readonly kind: "private-back";
    }
  | {
      readonly kind: "impl-running";
      readonly implementation: DiscussionLinkableImplementation;
    }
  | {
      readonly kind: "impl-ready";
      readonly implementation: DiscussionLinkableImplementation;
    }
  | {
      readonly kind: "background-branch";
      readonly branch: TBranch;
    }
  | null;

/**
 * Single 32dp contextual strip priority for DiscussionRoomRouteScreen (never stacks two strips):
 * Needs approval > Private-channel back > Implementing / unreviewed Ready > Background branch.
 */
export function resolveDiscussionTopStrip<TBranch>(input: {
  readonly implementations: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>;
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined;
  readonly audience: DiscussionAudience;
  readonly runningBackgroundBranch: TBranch | null;
}): DiscussionTopStripState<TBranch> {
  const needsApproval = input.implementations.findLast((item) => item.status === "needs_approval");
  if (needsApproval) {
    return { kind: "impl-needs-approval", implementation: needsApproval };
  }
  if (input.audience !== null) {
    return { kind: "private-back" };
  }
  const runningImpl = input.implementations.findLast(
    (item) => item.isLive && item.status === "implementing",
  );
  if (runningImpl) {
    return { kind: "impl-running", implementation: runningImpl };
  }
  const readyUnreviewed = input.implementations.findLast(
    (item) =>
      item.isLive &&
      item.status === "ready" &&
      !isDiscussionImplementationReviewed(item, input.steps, input.discussionHistory),
  );
  if (readyUnreviewed) {
    return { kind: "impl-ready", implementation: readyUnreviewed };
  }
  if (input.runningBackgroundBranch !== null) {
    return { kind: "background-branch", branch: input.runningBackgroundBranch };
  }
  return null;
}

export interface DiscussionReviewSyncSummary {
  readonly kind: "synced" | "warning";
  readonly shortSha: string | null;
  readonly branch: string | null;
  readonly dirty: boolean;
  readonly syncedCount: number;
  readonly totalMembers: number;
  readonly unsyncedMembers: ReadonlyArray<{
    readonly name: string;
    readonly status: Exclude<DiscussionMemberSyncStatus, "synced">;
  }>;
  readonly allNonGit: boolean;
}

export function summarizeDiscussionReviewSync(
  snapshot: DiscussionReviewSnapshot,
  members: ReadonlyArray<{ readonly name: string }>,
): DiscussionReviewSyncSummary {
  const shortSha = snapshot.targetOid ? snapshot.targetOid.slice(0, 7) : null;
  const entries = Object.entries(snapshot.memberSync).sort(([left], [right]) => {
    const leftNum = /^\d+$/.test(left) ? Number(left) : Number.POSITIVE_INFINITY;
    const rightNum = /^\d+$/.test(right) ? Number(right) : Number.POSITIVE_INFINITY;
    if (leftNum !== rightNum) return leftNum - rightNum;
    return left.localeCompare(right);
  });

  let syncedCount = 0;
  const unsyncedMembers: Array<{
    readonly name: string;
    readonly status: Exclude<DiscussionMemberSyncStatus, "synced">;
  }> = [];

  for (const [key, status] of entries) {
    if (status === "synced") {
      syncedCount += 1;
      continue;
    }
    const index = /^\d+$/.test(key) ? Number(key) : -1;
    const name = (index >= 0 ? members[index]?.name?.trim() : undefined) || key;
    unsyncedMembers.push({ name, status });
  }

  const allNonGit =
    unsyncedMembers.length > 0 && unsyncedMembers.every((entry) => entry.status === "non_git");
  const kind =
    unsyncedMembers.length === 0 && shortSha !== null && (entries.length === 0 || syncedCount > 0)
      ? "synced"
      : "warning";

  return {
    kind,
    shortSha,
    branch: snapshot.branch,
    dirty: snapshot.dirty,
    syncedCount,
    totalMembers: entries.length,
    unsyncedMembers,
    allNonGit,
  };
}

export function resolveDiscussionPublicTurns(
  timeline: DiscussionTimeline,
  fallbackMemberCount: number,
): ReadonlyArray<DiscussionTurn> {
  return timeline.filter((turnItem) =>
    isDiscussionPublicTurn(turnItem.message, fallbackMemberCount),
  );
}

export type DiscussionMemberMemoryToggleReason =
  | "eligible"
  | "loading"
  | "error"
  | "ineligible-member"
  | "custom-model"
  | "no-member";

export interface DiscussionMemberMemoryToggleState {
  readonly selectedMemberIndex: number | null;
  readonly eligible: boolean;
  readonly effectiveInheritMemberMemory: boolean;
  readonly disabled: boolean;
  readonly blocksSubmit: boolean;
  readonly reason: DiscussionMemberMemoryToggleReason;
}

export function needsHistoricalDiscussionMemberMemory(input: {
  readonly discussionHistory?:
    | Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex" | "hasMoreEarlier">
    | null
    | undefined;
  readonly throughTurn: number;
}): boolean {
  const history = input.discussionHistory;
  if (!history) return false;
  if (history.turnIndex.length > 0) {
    const loadedSet = new Set(history.loadedTurns);
    return history.turnIndex.some(
      (entry) =>
        entry.turn <= input.throughTurn &&
        entry.visibility === "public" &&
        entry.scope === "public" &&
        !loadedSet.has(entry.turn),
    );
  }
  return history.hasMoreEarlier;
}

export function needsDiscussionTurnLoadForImplement(input: {
  readonly targetTurn: number;
  readonly summaryMarkdownOption?: string | null | undefined;
  readonly resolveStageReviewId?: string | null | undefined;
  readonly steps: ReadonlyArray<
    Pick<WorkflowStep, "name" | "status" | "result"> & {
      readonly startedAt?: string | undefined;
      readonly endedAt?: string | null | undefined;
    }
  >;
  readonly discussionHistory?:
    | Pick<DiscussionHistoryMeta, "loadedTurns" | "turnIndex">
    | null
    | undefined;
}): boolean {
  const history = input.discussionHistory;
  if (!history || history.turnIndex.length === 0) return false;
  const indexEntry = history.turnIndex.find((entry) => entry.turn === input.targetTurn);
  if (!indexEntry) return false;
  const summaryName = discussionSummaryStep(input.targetTurn);
  const summaryStep = input.steps.find((step) => step.name === summaryName);
  const hasSummaryOption =
    typeof input.summaryMarkdownOption === "string" &&
    input.summaryMarkdownOption.trim().length > 0;
  const expectedExists = indexEntry.summaryStatus !== undefined || indexEntry.hasSummary;
  if (!expectedExists) {
    if (summaryStep !== undefined || hasSummaryOption) {
      return true;
    }
  } else {
    if (summaryStep === undefined) {
      return true;
    }
    if (indexEntry.summaryStatus !== undefined && summaryStep.status !== indexEntry.summaryStatus) {
      return true;
    }
    if (indexEntry.hasSummary && summaryStep.status !== "completed") {
      return true;
    }
    if (indexEntry.summaryUpdatedAt !== undefined) {
      const cachedUpdatedAt = summaryStep.endedAt ?? summaryStep.startedAt ?? null;
      if (cachedUpdatedAt !== indexEntry.summaryUpdatedAt) {
        return true;
      }
    }
  }
  if (hasSummaryOption) {
    return false;
  }
  if (input.resolveStageReviewId && !history.loadedTurns.includes(input.targetTurn)) {
    return true;
  }
  return false;
}

export function resolveDiscussionMemberMemoryToggleState(input: {
  readonly selectedMemberIndex: number | null;
  readonly customModelSelection: ModelSelection | null;
  readonly inheritMemberMemory: boolean;
  readonly eligibility: ReadonlyMap<number, DiscussionMemberMemoryEligibility>;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
}): DiscussionMemberMemoryToggleState {
  if (input.customModelSelection !== null) {
    return {
      selectedMemberIndex: null,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      blocksSubmit: false,
      reason: "custom-model",
    };
  }
  if (input.selectedMemberIndex === null) {
    return {
      selectedMemberIndex: null,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      blocksSubmit: false,
      reason: "no-member",
    };
  }
  const eligible = input.eligibility.get(input.selectedMemberIndex)?.eligible === true;
  if (!eligible && input.loading === true) {
    return {
      selectedMemberIndex: input.selectedMemberIndex,
      eligible: false,
      effectiveInheritMemberMemory: input.inheritMemberMemory,
      disabled: false,
      blocksSubmit: input.inheritMemberMemory,
      reason: "loading",
    };
  }
  if (!eligible && typeof input.error === "string" && input.error.trim().length > 0) {
    return {
      selectedMemberIndex: input.selectedMemberIndex,
      eligible: false,
      effectiveInheritMemberMemory: input.inheritMemberMemory,
      disabled: false,
      blocksSubmit: input.inheritMemberMemory,
      reason: "error",
    };
  }
  if (!eligible) {
    return {
      selectedMemberIndex: input.selectedMemberIndex,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      blocksSubmit: false,
      reason: "ineligible-member",
    };
  }
  return {
    selectedMemberIndex: input.selectedMemberIndex,
    eligible: true,
    effectiveInheritMemberMemory: input.inheritMemberMemory,
    disabled: false,
    blocksSubmit: false,
    reason: "eligible",
  };
}

export interface DiscussionImplementDraftModelSlice {
  readonly selectedMemberIndex: number | null;
  readonly customModelSelection: ModelSelection | null;
  readonly inheritMemberMemory: boolean;
  readonly useSwarm: boolean;
}

export function applyDiscussionImplementMemberSelection<
  TDraft extends DiscussionImplementDraftModelSlice,
>(
  current: TDraft,
  memberIndex: number,
  nextDriver: ProviderDriverKind | string | null | undefined,
): TDraft {
  return {
    ...current,
    selectedMemberIndex: memberIndex,
    customModelSelection: null,
    useSwarm: canUseDiscussionSwarmToggle(nextDriver, "new") ? current.useSwarm : false,
  };
}

export function applyDiscussionImplementCustomModelSelection<
  TDraft extends DiscussionImplementDraftModelSlice,
>(
  current: TDraft,
  selection: ModelSelection,
  nextDriver: ProviderDriverKind | string | null | undefined,
): TDraft {
  return {
    ...current,
    selectedMemberIndex: null,
    customModelSelection: selection,
    useSwarm: canUseDiscussionSwarmToggle(nextDriver, "new") ? current.useSwarm : false,
  };
}

export function applyDiscussionImplementCustomModelOptions<
  TDraft extends DiscussionImplementDraftModelSlice,
>(
  current: TDraft,
  options: ReadonlyArray<ProviderOptionSelection>,
  selections: ReadonlyArray<ModelSelection>,
): TDraft {
  const base =
    current.customModelSelection ??
    (current.selectedMemberIndex !== null
      ? (selections[current.selectedMemberIndex] ?? null)
      : null);
  if (!base) return current;
  return {
    ...current,
    selectedMemberIndex: null,
    customModelSelection: { ...base, options },
  };
}

export interface DiscussionImplementationLaunchNotice {
  readonly message: string;
  readonly description?: string | undefined;
  readonly tone: "default" | "warning";
}

export function resolveDiscussionImplementationLaunchNotice(input: {
  readonly requestedInheritMemberMemory: boolean;
  readonly inheritanceMode: DiscussionImplementationInheritanceMode;
  readonly linkError?: string | undefined;
  readonly resolve: M;
}): DiscussionImplementationLaunchNotice | null {
  const trimmedLinkError = input.linkError?.trim() || undefined;
  const fellBackToFresh = input.requestedInheritMemberMemory && input.inheritanceMode === "fresh";
  if (trimmedLinkError !== undefined && fellBackToFresh) {
    return {
      tone: "warning",
      message: input.resolve(
        msg(
          "Started fresh thread without inherited memory, and could not link it to this discussion.",
        ),
      ),
      description: trimmedLinkError,
    };
  }
  if (trimmedLinkError !== undefined) {
    return {
      tone: "warning",
      message: input.resolve(msg("Implementation started, but could not link to this discussion.")),
      description: trimmedLinkError,
    };
  }
  if (fellBackToFresh) {
    return {
      tone: "warning",
      message: input.resolve(msg("Started fresh thread without inherited discussion memory.")),
      description: input.resolve(msg("Public rounds remain readable via t3_discussion_read.")),
    };
  }
  return null;
}

export function buildDiscussionImplementationTitleSeed(
  discussionTitle: string,
  brief: string,
  fallbackLabel: string,
): string {
  const fromDiscussion = discussionTitle.trim();
  if (fromDiscussion) return fromDiscussion;
  const fromBrief =
    stripLeadingDiscussionSwarmCommand(brief).trim().split(/\r?\n/, 1)[0]?.slice(0, 80).trim() ??
    "";
  return fromBrief || fallbackLabel;
}

export interface DispatchDiscussionImplementationNewInput {
  readonly mode: "new";
  readonly handoffReferences?: ReadonlyArray<DiscussionConversationReference>;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly turn: number;
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly discussionTitle: string;
  readonly brief: string;
  readonly summaryMarkdown?: string | null | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
  readonly workspaceMode: "worktree" | "local";
  readonly baseRef?: string | null | undefined;
  readonly expectedStartOid?: string | null | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly supportsMemberMemoryFork?: boolean | undefined;
  readonly inheritMemberMemory?: boolean | undefined;
  readonly useSwarm: boolean;
  readonly stageReview?: DiscussionStageReviewRequest | undefined;
  readonly resolveStageReviewId?: string | undefined;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly resolve: M;
}

export interface DispatchDiscussionImplementationContinueInput {
  readonly mode: "continue";
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly turn: number;
  readonly projectId: ProjectId;
  readonly discussionTitle: string;
  readonly brief: string;
  readonly targetThread: EnvironmentThreadShell;
  readonly targetIsRunning: boolean;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly supportsStageReview?: boolean | undefined;
  readonly stageReview?: DiscussionStageReviewRequest | undefined;
  readonly resolveStageReviewId?: string | undefined;
  readonly label?: string | undefined;
  readonly member?: number | undefined;
  readonly inheritedFrom?: DiscussionImplementationInheritedFrom | undefined;
  readonly resolve: M;
}

export type DispatchDiscussionImplementationInput =
  | DispatchDiscussionImplementationNewInput
  | DispatchDiscussionImplementationContinueInput;

export type DispatchDiscussionImplementationResult =
  | {
      readonly ok: true;
      readonly threadId: ThreadId;
      readonly mode: DiscussionImplementationMode;
      readonly inheritanceMode?: DiscussionImplementationInheritanceMode | undefined;
      readonly fallbackReason?: string | undefined;
      readonly linkError?: string | undefined;
      readonly notice?: DiscussionImplementationLaunchNotice | undefined;
    }
  | {
      readonly ok: false;
      readonly interrupted: boolean;
      readonly error: string | null;
    };

export type DiscussionImplementationCommandOutcome<T = void> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string | null };

export interface DiscussionImplementationDispatchDeps {
  readonly hasOperatePermission: (environmentId: EnvironmentId) => boolean;
  readonly supportsMemberMemoryFork: (environmentId: EnvironmentId) => boolean;
  readonly supportsStageReview?: ((environmentId: EnvironmentId) => boolean) | undefined;
  readonly createIdempotencyKey: () => string;
  readonly createNewTurnMetadata: () => {
    readonly commandId: string;
    readonly messageId: string;
    readonly threadId: string;
    readonly createdAt: string;
  };
  readonly createContinueMetadata: () => {
    readonly commandId: string;
    readonly messageId: string;
    readonly createdAt: string;
  };
  readonly startDiscussionImplementation: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: WorkflowStartDiscussionImplementationInput;
  }) => Promise<
    DiscussionImplementationCommandOutcome<WorkflowStartDiscussionImplementationResult>
  >;
  readonly startLegacyNewTurn: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: ReturnType<typeof buildProjectThreadStartTurnInput> & {
      readonly resendUntilAnswered: true;
    };
  }) => Promise<DiscussionImplementationCommandOutcome>;
  readonly startContinueTurn: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly commandId: CommandId;
      readonly creationSource: "mobile";
      readonly threadId: ThreadId;
      readonly message: {
        readonly messageId: MessageId;
        readonly role: "user";
        readonly text: string;
        readonly attachments: [];
      };
      readonly modelSelection: ModelSelection;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: "default";
      readonly dispatchMode: "queue" | "auto";
      readonly createdAt: string;
      readonly resendUntilAnswered: true;
    };
  }) => Promise<DiscussionImplementationCommandOutcome>;
  readonly armLiveActivity: (environmentId: EnvironmentId, threadTitle: string) => void;
  readonly rememberSource: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    source: {
      readonly environmentId: EnvironmentId;
      readonly runId: string;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly linking: boolean;
    },
  ) => void;
  readonly markSourceLinked: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId: string,
  ) => void;
  readonly refreshWorkflowRun: (environmentId: EnvironmentId, runId: string) => Promise<void>;
  readonly linkLegacyImplementationInBackground: (input: {
    readonly environmentId: EnvironmentId;
    readonly runId: string;
    readonly threadId: ThreadId;
    readonly turn: number;
    readonly label?: string | undefined;
    readonly member?: number | undefined;
    readonly inheritedFrom?: DiscussionImplementationInheritedFrom | undefined;
    readonly resolve: M;
  }) => void;
}

export async function executeDiscussionImplementationDispatch(
  input: DispatchDiscussionImplementationInput,
  deps: DiscussionImplementationDispatchDeps,
): Promise<DispatchDiscussionImplementationResult> {
  if (!deps.hasOperatePermission(input.environmentId)) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("You do not have permission to start an implementation thread.")),
    };
  }

  const built = buildDiscussionImplementationPrompt({
    mode: input.mode,
    handoffReferences: input.mode === "new" ? input.handoffReferences : undefined,
    brief: input.brief,
    summaryMarkdown: input.mode === "new" ? input.summaryMarkdown : undefined,
    discussionRef: { environmentId: input.environmentId, runId: input.runId },
    discussionTitle: input.discussionTitle,
    driverKind: input.driverKind,
    useSwarm: input.mode === "new" ? input.useSwarm : false,
  });
  if (built.text.trim().length === 0) {
    return {
      ok: false,
      interrupted: false,
      error: input.resolve(msg("Enter implementation instructions before starting.")),
    };
  }

  if (input.mode === "new") {
    const supportsMemberMemoryFork =
      input.supportsMemberMemoryFork ?? deps.supportsMemberMemoryFork(input.environmentId);
    if (supportsMemberMemoryFork) {
      const idempotencyKey = input.idempotencyKey?.trim() || deps.createIdempotencyKey();
      const titleSeed = buildDiscussionImplementationTitleSeed(
        input.discussionTitle,
        input.brief,
        input.resolve(msg("Implementation")),
      );
      const trimmedBaseRef = input.baseRef?.trim() || undefined;
      const trimmedExpectedStartOid = input.expectedStartOid?.trim() || undefined;
      const trimmedLabel = input.label?.trim() || undefined;
      const requestedInheritMemberMemory =
        input.member !== undefined && input.inheritMemberMemory === true;
      const rpcInput: WorkflowStartDiscussionImplementationInput = {
        idempotencyKey,
        runId: input.runId,
        turn: input.turn,
        titleSeed,
        text: built.text,
        ...(built.context ? { context: built.context } : {}),
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        workspace: input.workspaceMode === "worktree" ? "worktree" : "root",
        ...(trimmedBaseRef !== undefined ? { baseRef: trimmedBaseRef } : {}),
        ...(trimmedExpectedStartOid !== undefined
          ? { expectedStartOid: trimmedExpectedStartOid }
          : {}),
        ...(trimmedLabel !== undefined ? { label: trimmedLabel } : {}),
        ...(input.member !== undefined ? { member: input.member } : {}),
        inheritMemberMemory: requestedInheritMemberMemory,
        useSwarm: built.usedSwarm,
        ...(input.stageReview !== undefined ? { stageReview: input.stageReview } : {}),
        ...(input.resolveStageReviewId !== undefined
          ? { resolveStageReviewId: input.resolveStageReviewId }
          : {}),
      };
      const launched = await deps.startDiscussionImplementation({
        environmentId: input.environmentId,
        input: rpcInput,
      });
      if (!launched.ok) {
        if (launched.interrupted) {
          return { ok: false, interrupted: true, error: null };
        }
        return {
          ok: false,
          interrupted: false,
          error: launched.error ?? input.resolve(msg("Could not start implementation thread.")),
        };
      }
      const { threadId, inheritanceMode, fallbackReason, linkError } = launched.value;
      const trimmedLinkError = linkError?.trim() || undefined;
      deps.armLiveActivity(input.environmentId, titleSeed);
      if (trimmedLinkError === undefined) {
        deps.rememberSource(input.environmentId, threadId, {
          environmentId: input.environmentId,
          runId: input.runId,
          projectId: input.projectId,
          title: input.discussionTitle,
          linking: true,
        });
        void deps.refreshWorkflowRun(input.environmentId, input.runId).finally(() => {
          deps.markSourceLinked(input.environmentId, threadId, input.runId);
        });
      } else {
        void deps.refreshWorkflowRun(input.environmentId, input.runId);
      }
      const notice = resolveDiscussionImplementationLaunchNotice({
        requestedInheritMemberMemory,
        inheritanceMode,
        linkError: trimmedLinkError,
        resolve: input.resolve,
      });
      return {
        ok: true,
        threadId,
        mode: "new",
        inheritanceMode,
        ...(fallbackReason !== undefined ? { fallbackReason } : {}),
        ...(trimmedLinkError !== undefined ? { linkError: trimmedLinkError } : {}),
        ...(notice !== null ? { notice } : {}),
      };
    }

    const metadata = deps.createNewTurnMetadata();
    const cleanedTitle =
      input.discussionTitle.trim() || stripLeadingDiscussionSwarmCommand(input.brief).trim();
    // Legacy non-fork servers lack `expectedStartOid` verification, so pin the confirmed preview
    // commit OID as `baseBranch` to prevent mutable-branch drift between preview and launch.
    const legacyBranch =
      input.workspaceMode === "worktree"
        ? input.expectedStartOid?.trim() || input.baseRef?.trim() || null
        : null;
    const startInput = buildProjectThreadStartTurnInput(
      {
        ...metadata,
        projectId: input.projectId,
        projectCwd: input.projectCwd,
        text: built.text,
        titleText: cleanedTitle,
        ...(built.context ? { context: built.context } : {}),
        uploadedAttachments: [],
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: "default",
        workspaceMode: input.workspaceMode,
        branch: legacyBranch,
        worktreePath: null,
        startFromOrigin: false,
      },
      input.resolve,
    );
    const launched = await deps.startLegacyNewTurn({
      environmentId: input.environmentId,
      input: { ...startInput, resendUntilAnswered: true },
    });
    if (!launched.ok) {
      if (launched.interrupted) {
        return { ok: false, interrupted: true, error: null };
      }
      return {
        ok: false,
        interrupted: false,
        error: launched.error ?? input.resolve(msg("Could not start implementation thread.")),
      };
    }
    const targetThreadId = ThreadId.make(metadata.threadId);
    deps.armLiveActivity(input.environmentId, cleanedTitle);
    deps.rememberSource(input.environmentId, targetThreadId, {
      environmentId: input.environmentId,
      runId: input.runId,
      projectId: input.projectId,
      title: input.discussionTitle,
      linking: true,
    });
    deps.linkLegacyImplementationInBackground({
      environmentId: input.environmentId,
      runId: input.runId,
      threadId: targetThreadId,
      turn: input.turn,
      label: input.label,
      member: input.member,
      resolve: input.resolve,
    });
    return {
      ok: true,
      threadId: targetThreadId,
      mode: "new",
    };
  }

  const supportsStageReview =
    input.supportsStageReview ?? deps.supportsStageReview?.(input.environmentId) ?? false;
  if (
    supportsStageReview &&
    (input.stageReview !== undefined || input.resolveStageReviewId !== undefined)
  ) {
    const idempotencyKey = input.idempotencyKey?.trim() || deps.createIdempotencyKey();
    const titleSeed =
      input.targetThread.title.trim() ||
      input.label?.trim() ||
      input.discussionTitle.trim() ||
      input.resolve(msg("Implementation"));
    const trimmedLabel = input.label?.trim() || undefined;
    const rpcInput: WorkflowStartDiscussionImplementationInput = {
      idempotencyKey,
      runId: input.runId,
      turn: input.turn,
      titleSeed,
      text: built.text,
      modelSelection: input.targetThread.modelSelection,
      runtimeMode: input.targetThread.runtimeMode,
      workspace: input.targetThread.worktreePath === null ? "root" : "worktree",
      ...(trimmedLabel !== undefined ? { label: trimmedLabel } : {}),
      ...(input.member !== undefined ? { member: input.member } : {}),
      inheritMemberMemory: false,
      useSwarm: false,
      continueThreadId: input.targetThread.id,
      ...(input.stageReview !== undefined ? { stageReview: input.stageReview } : {}),
      ...(input.resolveStageReviewId !== undefined
        ? { resolveStageReviewId: input.resolveStageReviewId }
        : {}),
    };
    const launched = await deps.startDiscussionImplementation({
      environmentId: input.environmentId,
      input: rpcInput,
    });
    if (!launched.ok) {
      if (launched.interrupted) {
        return { ok: false, interrupted: true, error: null };
      }
      return {
        ok: false,
        interrupted: false,
        error:
          launched.error ??
          input.resolve(msg("Could not send revisions to the implementation thread.")),
      };
    }
    const targetThreadId = launched.value.threadId;
    const trimmedLinkError = launched.value.linkError?.trim() || undefined;
    deps.armLiveActivity(input.environmentId, titleSeed);
    if (trimmedLinkError === undefined) {
      deps.rememberSource(input.environmentId, targetThreadId, {
        environmentId: input.environmentId,
        runId: input.runId,
        projectId: input.projectId,
        title: input.discussionTitle,
        linking: true,
      });
      void deps.refreshWorkflowRun(input.environmentId, input.runId).finally(() => {
        deps.markSourceLinked(input.environmentId, targetThreadId, input.runId);
      });
    } else {
      deps.rememberSource(input.environmentId, targetThreadId, {
        environmentId: input.environmentId,
        runId: input.runId,
        projectId: input.projectId,
        title: input.discussionTitle,
        linking: false,
      });
    }
    const notice: DiscussionImplementationLaunchNotice | null =
      trimmedLinkError !== undefined
        ? {
            tone: "warning",
            message: input.resolve(
              msg("Revisions were sent, but linking or auto-review did not complete."),
            ),
            description: trimmedLinkError,
          }
        : null;
    return {
      ok: true,
      threadId: targetThreadId,
      mode: "continue",
      ...(trimmedLinkError !== undefined ? { linkError: trimmedLinkError } : {}),
      ...(notice !== null ? { notice } : {}),
    };
  }

  const metadata = deps.createContinueMetadata();
  const sent = await deps.startContinueTurn({
    environmentId: input.environmentId,
    input: {
      commandId: CommandId.make(metadata.commandId),
      creationSource: "mobile",
      threadId: input.targetThread.id,
      message: {
        messageId: MessageId.make(metadata.messageId),
        role: "user",
        text: built.text,
        attachments: [],
      },
      modelSelection: input.targetThread.modelSelection,
      runtimeMode: input.targetThread.runtimeMode,
      interactionMode: "default",
      dispatchMode: input.targetIsRunning ? "queue" : "auto",
      createdAt: metadata.createdAt,
      resendUntilAnswered: true,
    },
  });
  if (!sent.ok) {
    if (sent.interrupted) {
      return { ok: false, interrupted: true, error: null };
    }
    return {
      ok: false,
      interrupted: false,
      error:
        sent.error ?? input.resolve(msg("Could not send revisions to the implementation thread.")),
    };
  }
  const targetThreadId = input.targetThread.id;
  deps.armLiveActivity(input.environmentId, input.targetThread.title);
  deps.rememberSource(input.environmentId, targetThreadId, {
    environmentId: input.environmentId,
    runId: input.runId,
    projectId: input.projectId,
    title: input.discussionTitle,
    linking: true,
  });
  deps.linkLegacyImplementationInBackground({
    environmentId: input.environmentId,
    runId: input.runId,
    threadId: targetThreadId,
    turn: input.turn,
    label: input.label,
    member: input.member,
    ...(input.inheritedFrom !== undefined ? { inheritedFrom: input.inheritedFrom } : {}),
    resolve: input.resolve,
  });
  return {
    ok: true,
    threadId: targetThreadId,
    mode: "continue",
  };
}

export interface DiscussionForkTransferSnapshot {
  readonly type: string;
  readonly targetThreadId: ThreadId;
  readonly status: string;
  readonly resolution: { readonly strategy: string } | null;
}

/**
 * Resolves the effective implementation inheritance badge mode, preferring a live resolved fork
 * context transfer over the initially recorded link mode when an async fallback switched to
 * portable context.
 */
export function resolveDiscussionImplementationInheritanceMode(input: {
  readonly inheritedFrom: DiscussionImplementationInheritedFrom | undefined;
  readonly threadId: ThreadId;
  readonly contextTransfers?: ReadonlyArray<DiscussionForkTransferSnapshot> | null | undefined;
}): DiscussionImplementationInheritedFrom["mode"] | null {
  const recordedMode = input.inheritedFrom?.mode ?? null;
  if (recordedMode === null) return null;
  const forkTransfer = input.contextTransfers?.find(
    (transfer) => transfer.type === "fork" && transfer.targetThreadId === input.threadId,
  );
  if (forkTransfer !== undefined) {
    if (
      forkTransfer.resolution?.strategy === "portable_context" ||
      forkTransfer.status === "resolved_portable"
    ) {
      return "portable_context";
    }
    if (
      forkTransfer.resolution?.strategy === "native_fork" ||
      forkTransfer.status === "resolved_native"
    ) {
      return "native_fork";
    }
  }
  return recordedMode;
}

export function resolveDiscussionImplementationInheritedFrom(input: {
  readonly inheritedFrom: DiscussionImplementationInheritedFrom | undefined;
  readonly threadId: ThreadId;
  readonly contextTransfers?: ReadonlyArray<DiscussionForkTransferSnapshot> | null | undefined;
}): DiscussionImplementationInheritedFrom | undefined {
  if (input.inheritedFrom === undefined) return undefined;
  const mode = resolveDiscussionImplementationInheritanceMode(input);
  if (mode === null) return input.inheritedFrom;
  return mode === input.inheritedFrom.mode
    ? input.inheritedFrom
    : { member: input.inheritedFrom.member, mode };
}

export type DiscussionImplementFrozenNewPayload = Omit<
  DispatchDiscussionImplementationNewInput,
  "mode" | "resolve" | "idempotencyKey"
> & {
  readonly idempotencyKey: string;
};

export interface DiscussionImplementPendingLinkRetry {
  readonly threadId: ThreadId;
  readonly payload: DiscussionImplementFrozenNewPayload;
  readonly dirty: boolean;
}

export interface DiscussionImplementSubmitTransition {
  readonly keepAttemptKey: boolean;
  readonly closeSheet: boolean;
  readonly navigateToThreadId: ThreadId | null;
  readonly pendingLinkRetry: DiscussionImplementPendingLinkRetry | null;
  readonly error: string | null;
  readonly notice: DiscussionImplementationLaunchNotice | null;
}

export function resolveDiscussionImplementSubmitTransition(input: {
  readonly result: DispatchDiscussionImplementationResult;
  readonly submittedPayload: DiscussionImplementFrozenNewPayload;
  readonly previousPendingLinkRetry?: DiscussionImplementPendingLinkRetry | null | undefined;
}): DiscussionImplementSubmitTransition {
  const { result, submittedPayload, previousPendingLinkRetry = null } = input;
  if (!result.ok) {
    return {
      keepAttemptKey: true,
      closeSheet: false,
      navigateToThreadId: null,
      pendingLinkRetry:
        previousPendingLinkRetry !== null && !previousPendingLinkRetry.dirty
          ? previousPendingLinkRetry
          : null,
      error: !result.interrupted && result.error ? result.error : null,
      notice: null,
    };
  }
  if (result.linkError !== undefined) {
    const errorMessage = result.notice
      ? result.notice.description && result.notice.description !== result.notice.message
        ? `${result.notice.message}\n${result.notice.description}`
        : result.notice.message
      : result.linkError;
    return {
      keepAttemptKey: true,
      closeSheet: false,
      navigateToThreadId: null,
      pendingLinkRetry: {
        threadId: result.threadId,
        payload: submittedPayload,
        dirty: false,
      },
      error: errorMessage,
      notice: null,
    };
  }
  return {
    keepAttemptKey: false,
    closeSheet: true,
    navigateToThreadId: result.threadId,
    pendingLinkRetry: null,
    error: null,
    notice: result.notice ?? null,
  };
}

/**
 * Accepts only empty input (allowing temporary clear while typing) or pure non-negative ASCII
 * integer digits (ignoring decimals, signs, letters, or whitespace-only pastes).
 */
export function nextCustomFollowUpsDraft(raw: string): string | null {
  if (raw === "") return "";
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) ? trimmed : null;
}

export function selectDiscussionImplementationTargetTurn(input: {
  readonly publicTurns: ReadonlyArray<Pick<DiscussionTurn, "turn">>;
  readonly requestedTurn?: number | null | undefined;
  readonly discussionHistory?: Pick<DiscussionHistoryMeta, "turnIndex"> | null | undefined;
}): number | null {
  const indexPublicTurns =
    input.discussionHistory?.turnIndex.filter(
      (entry) => entry.visibility === "public" && entry.scope === "public",
    ) ?? [];
  if (input.publicTurns.length === 0 && indexPublicTurns.length === 0) return null;
  if (input.requestedTurn !== undefined && input.requestedTurn !== null) {
    return input.publicTurns.some((item) => item.turn === input.requestedTurn) ||
      indexPublicTurns.some((entry) => entry.turn === input.requestedTurn)
      ? input.requestedTurn
      : null;
  }
  const latestLoaded = input.publicTurns.at(-1)?.turn ?? null;
  const latestIndexed = indexPublicTurns.at(-1)?.turn ?? null;
  if (latestLoaded !== null && latestIndexed !== null) {
    return Math.max(latestLoaded, latestIndexed);
  }
  return latestLoaded ?? latestIndexed;
}

export interface DiscussionSourceCandidate {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title: string;
  readonly projectId?: ProjectId | undefined;
  readonly isRemembered: boolean;
  readonly linking?: boolean | undefined;
}

export interface VerifiedDiscussionImplementationSource {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly title: string;
  readonly discussionEnded: boolean;
  readonly discussionPaused?: boolean | undefined;
  readonly discussionArchived?: boolean | undefined;
  readonly canReopen: boolean;
  readonly implementerLabel: string | null;
  readonly verifiedFromDetail: boolean;
  readonly stageReview?: DiscussionStageReviewRecord | null | undefined;
  readonly stageReviewProgress?: StageReviewReplyProgress | null | undefined;
  readonly stageReviewActiveThreadRefs?: ReadonlyArray<ScopedThreadRef> | undefined;
  readonly hasBlockingStageReview?: boolean | undefined;
  readonly stageReviewTurn?: number | undefined;
  readonly stageReviewSupersededByManualReview?: boolean | undefined;
}

export function selectDiscussionSourceCandidates(input: {
  readonly threadEnvironmentId: EnvironmentId;
  readonly rememberedSource: {
    readonly environmentId: EnvironmentId;
    readonly runId: string;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly linking?: boolean | undefined;
  } | null;
  readonly messageSources: ReadonlyArray<DiscussionSourceFromMessages>;
}): ReadonlyArray<DiscussionSourceCandidate> {
  const candidates: DiscussionSourceCandidate[] = [];
  const seenRunIds = new Set<string>();
  if (
    input.rememberedSource !== null &&
    input.rememberedSource.environmentId === input.threadEnvironmentId
  ) {
    seenRunIds.add(input.rememberedSource.runId);
    candidates.push({
      environmentId: input.rememberedSource.environmentId,
      runId: input.rememberedSource.runId,
      title: input.rememberedSource.title,
      projectId: input.rememberedSource.projectId,
      isRemembered: true,
      linking: input.rememberedSource.linking,
    });
  }
  for (const source of input.messageSources) {
    if (source.environmentId !== input.threadEnvironmentId) continue;
    if (seenRunIds.has(source.runId)) continue;
    seenRunIds.add(source.runId);
    candidates.push({
      environmentId: source.environmentId,
      runId: source.runId,
      title: source.title,
      isRemembered: false,
    });
  }
  return candidates;
}

/**
 * Verifies a thread's discussion back-link against authoritative `workflowRun` detail:
 * requires same environment, matching project (no fallback), and a real `impl-*` link
 * (only allowing an in-flight remembered source while linking or refreshing detail).
 */
export function verifyDiscussionImplementationSource(input: {
  readonly candidate: DiscussionSourceCandidate | null;
  readonly threadId: ThreadId;
  readonly threadEnvironmentId: EnvironmentId;
  readonly threadProjectId: ProjectId;
  readonly threadLatestRunId?: RunId | null | undefined;
  readonly detail: WorkflowRunDetail | null;
  readonly detailPending: boolean;
  readonly fallbackTitle: string;
}): VerifiedDiscussionImplementationSource | null {
  const { candidate } = input;
  if (candidate === null || candidate.environmentId !== input.threadEnvironmentId) {
    return null;
  }

  if (input.detail !== null) {
    if (input.detail.run.workflow !== DISCUSSION_WORKFLOW) {
      return null;
    }
    const discussionProject =
      input.detail.discussion?.project ?? discussionRunProjectId(input.detail.run);
    if (discussionProject === null || String(discussionProject) !== String(input.threadProjectId)) {
      return null;
    }
    const matchedLink = resolveDiscussionImplementationThreads(input.detail.steps).find(
      (link) => link.threadId === input.threadId,
    );
    if (!matchedLink) {
      if (candidate.isRemembered && (candidate.linking === true || input.detailPending)) {
        return {
          environmentId: candidate.environmentId,
          runId: candidate.runId,
          title: candidate.title.trim() || input.fallbackTitle,
          discussionEnded: input.detail.run.endedAt !== null,
          canReopen: canReopenDiscussion(input.detail.discussion, input.detail.run),
          implementerLabel: null,
          verifiedFromDetail: false,
        };
      }
      return null;
    }

    const roster = input.detail.discussion
      ? resolveDiscussionRoster(input.detail.discussion.participants, input.detail.steps)
      : null;
    const timeline = input.detail.discussion
      ? discussionTimeline(
          input.detail.discussion,
          input.detail.steps,
          input.detail.discussionHistory,
        )
      : [];
    const publicTurns = resolveDiscussionPublicTurns(timeline, roster?.participants.length ?? 0);
    const publicTitle = resolveDiscussionPublicTitle({
      mode: input.detail.discussion?.mode ?? "chat",
      runTitle: discussionDisplayTitle(input.detail.run.title) || input.detail.run.title,
      publicTurns: publicTurns.map((item) => ({
        turn: item.turn,
        question: item.message.question,
      })),
      fallbackTitle: input.fallbackTitle,
      discussionHistory: input.detail.discussionHistory,
    });
    const implementerLabel =
      matchedLink.label?.trim() ||
      (matchedLink.member !== undefined
        ? roster?.participants[matchedLink.member]?.name?.trim()
        : undefined) ||
      null;

    const stageReviewIndex = indexDiscussionStageReviews(input.detail.steps);
    const hasBlockingStageReview =
      stageReviewIndex.active?.status === "armed" ||
      stageReviewIndex.active?.status === "reviewing";
    const stageReview = resolveDiscussionStageReviewForThread(
      input.detail.steps,
      input.threadId,
      input.threadLatestRunId,
    );
    const stageReviewSupersededByManualReview =
      stageReview !== null &&
      (stageReview.status === "failed" || stageReview.status === "cancelled")
        ? hasDiscussionReviewAfterFailedStageReview(input.detail.steps, input.threadId, stageReview)
        : false;
    const stageReviewProgress =
      stageReview?.status === "reviewing" && stageReview.reviewTurn !== undefined
        ? resolveStageReviewReplyProgress(
            input.detail.steps,
            stageReview.reviewTurn,
            roster?.activeMembers.length ?? 0,
            stageReview.reviewId,
          )
        : null;
    const stageReviewActiveThreadRefs =
      stageReview?.status === "reviewing" && stageReview.reviewTurn !== undefined
        ? resolveStageReviewActiveStepThreadRefs(
            input.detail.steps,
            stageReview.reviewTurn,
            candidate.environmentId,
            stageReview.reviewId,
          )
        : [];
    const stageReviewTurn =
      selectDiscussionImplementationTargetTurn({
        publicTurns,
        discussionHistory: input.detail.discussionHistory,
      }) ?? matchedLink.turn;

    return {
      environmentId: candidate.environmentId,
      runId: candidate.runId,
      title: publicTitle,
      discussionEnded: input.detail.run.endedAt !== null,
      discussionPaused: input.detail.run.status === "paused",
      discussionArchived: isDiscussionArchived(input.detail.run),
      canReopen: canReopenDiscussion(input.detail.discussion, input.detail.run),
      implementerLabel,
      verifiedFromDetail: true,
      hasBlockingStageReview,
      stageReviewTurn,
      stageReviewSupersededByManualReview,
      ...(stageReview !== null ? { stageReview } : {}),
      ...(stageReviewProgress !== null ? { stageReviewProgress } : {}),
      ...(stageReviewActiveThreadRefs.length > 0 ? { stageReviewActiveThreadRefs } : {}),
    };
  }

  if (
    input.detailPending &&
    candidate.isRemembered &&
    candidate.projectId !== undefined &&
    String(candidate.projectId) === String(input.threadProjectId)
  ) {
    return {
      environmentId: candidate.environmentId,
      runId: candidate.runId,
      title: candidate.title.trim() || input.fallbackTitle,
      discussionEnded: false,
      canReopen: false,
      implementerLabel: null,
      verifiedFromDetail: false,
    };
  }

  return null;
}

export function formatShortCommitOid(oid: string | null | undefined): string | null {
  const trimmed = oid?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 7);
}

export function formatCompareTargetDisplayLabel(refName: string | null | undefined): string | null {
  const trimmed = refName?.trim();
  if (!trimmed) return null;
  return isValidBaseRefSha(trimmed) ? formatShortCommitOid(trimmed) : trimmed;
}

export function isDiscussionImplementationVerifiedIncludedInMergeTarget(
  status: VcsImplementationStatusItem | null | undefined,
  mergeTargetRef: string | null | undefined,
): boolean {
  if (!isDiscussionImplementationVerifiedIncluded(status)) return false;
  const compareTargetRef = status?.compareTarget?.refName?.trim() || null;
  const resolvedMergeTargetRef = mergeTargetRef?.trim() || null;
  return (
    compareTargetRef === null ||
    resolvedMergeTargetRef === null ||
    compareTargetRef === resolvedMergeTargetRef
  );
}

export interface DiscussionImplementationGitChip {
  readonly key: "autopilot" | "conflict" | "dirty" | "included" | "ahead";
  readonly label: string;
  readonly tone: "default" | "success" | "warning" | "info" | "danger";
}

export function resolveDiscussionImplementationGitChips(input: {
  readonly status: VcsImplementationStatusItem | null | undefined;
  readonly isAutopilot: boolean;
  readonly resolve: M;
}): ReadonlyArray<DiscussionImplementationGitChip> {
  const chips: DiscussionImplementationGitChip[] = [];
  if (input.isAutopilot) {
    chips.push({
      key: "autopilot",
      label: input.resolve(
        msg({
          context: "compact badge for autopilot-managed implementation thread",
        })`Autopilot`,
      ),
      tone: "info",
    });
  }
  const { status } = input;
  if (!status) return chips;

  if (status.mergeInProgress) {
    chips.push({
      key: "conflict",
      label: input.resolve(msg("Merge conflict")),
      tone: "danger",
    });
  }
  if (status.dirty === true) {
    chips.push({
      key: "dirty",
      label: input.resolve(msg("Uncommitted")),
      tone: "warning",
    });
  }
  if (status.mergeState === "included_in_target" && status.confidence === "verified_ancestry") {
    const targetName = formatCompareTargetDisplayLabel(status.compareTarget?.refName);
    chips.push({
      key: "included",
      label: targetName
        ? input.resolve(msg`In ${{ target: targetName }}`)
        : input.resolve(
            msg({
              context: "git branch inclusion status when verified by ancestry",
            })`Merged`,
          ),
      tone: "success",
    });
  } else if (
    status.mergeState === "not_in_target_history" &&
    status.confidence === "ancestry_only" &&
    status.aheadCount !== null &&
    status.aheadCount > 0
  ) {
    chips.push({
      key: "ahead",
      label: input.resolve(msg`+${{ count: status.aheadCount }} ahead`),
      tone: "default",
    });
  }
  return chips;
}

export function canOfferDiscussionImplementationMergeAction(input: {
  readonly impl: Pick<DiscussionLinkableImplementation, "status" | "thread">;
  readonly status?: VcsImplementationStatusItem | null | undefined;
  readonly canMergeBranch: boolean;
  readonly hasProjectCwd: boolean;
}): boolean {
  if (!input.canMergeBranch || !input.hasProjectCwd) return false;
  if (
    input.impl.status === "unavailable" ||
    input.impl.status === "implementing" ||
    input.impl.status === "needs_approval"
  ) {
    return false;
  }
  if (input.status) {
    if (input.status.mergeInProgress) return false;
    if (
      isDiscussionImplementationVerifiedIncludedInMergeTarget(
        input.status,
        input.status.targetBranch,
      )
    ) {
      return false;
    }
    if (!input.status.branch) return false;
    if (input.status.targetBranch !== null && input.status.branch === input.status.targetBranch) {
      return false;
    }
    return true;
  }
  return Boolean(input.impl.thread?.worktreePath?.trim() && input.impl.thread?.branch?.trim());
}

export function canOfferDiscussionImplementationAbortMergeAction(input: {
  readonly status: VcsImplementationStatusItem | null | undefined;
  readonly canAbortMerge: boolean;
}): boolean {
  return Boolean(
    input.canAbortMerge &&
    input.status?.mergeInProgress &&
    input.status.activeMergeOperationId &&
    input.status.targetCheckoutPath,
  );
}

export function canReviewDiscussionImplementation(
  impl: Pick<DiscussionLinkableImplementation, "canReview" | "status" | "link" | "thread">,
): boolean {
  if (!impl.canReview || impl.status === "unavailable") return false;
  const hasWorktreePath = Boolean(impl.thread?.worktreePath?.trim());
  if (!hasWorktreePath) {
    if (impl.link.workspace === "worktree") return false;
    if (impl.link.workspace === undefined && Boolean(impl.thread?.branch?.trim())) {
      return false;
    }
  }
  return true;
}

export function canOfferDiscussionImplementationWorktreeCleanupAction(input: {
  readonly impl: Pick<DiscussionLinkableImplementation, "status" | "thread">;
  readonly status: VcsImplementationStatusItem | null | undefined;
  readonly canRemoveWorktree: boolean;
  readonly isAutopilotActive?: boolean | undefined;
}): boolean {
  if (!input.canRemoveWorktree || !input.impl.thread?.worktreePath?.trim()) {
    return false;
  }
  return canConfirmDiscussionWorktreeCleanup(input.status, {
    isThreadActive:
      input.impl.status === "implementing" ||
      input.impl.status === "needs_approval" ||
      input.isAutopilotActive === true,
  }).allowed;
}

export interface DiscussionMergeConflictDisplay {
  readonly headerLabel: string;
  readonly paths: ReadonlyArray<string>;
  readonly overflowNote: string | null;
  readonly diagnosticError: string | null;
}

export function resolveDiscussionMergeConflictDisplay(input: {
  readonly conflictedPaths: ReadonlyArray<string>;
  readonly totalConflictedCount: number | null;
  readonly conflictedPathsTruncated?: boolean | undefined;
  readonly conflictedPathsError?: string | null | undefined;
  readonly resolve: M;
}): DiscussionMergeConflictDisplay {
  const paths = input.conflictedPaths;
  const count = input.totalConflictedCount;
  const truncated = input.conflictedPathsTruncated === true;
  const diagnosticError = input.conflictedPathsError?.trim() || null;

  if (count === null) {
    if (paths.length > 0) {
      return {
        headerLabel: input.resolve(
          msg`Conflicted files (showing first ${{ count: paths.length }})`,
        ),
        paths,
        overflowNote: input.resolve(
          msg(
            "Additional conflicted files could not be listed. Check git status in the target checkout.",
          ),
        ),
        diagnosticError,
      };
    }
    return {
      headerLabel: input.resolve(msg("Conflicted files")),
      paths,
      overflowNote: input.resolve(
        msg("Could not list all conflicted paths. Check git status in the target checkout."),
      ),
      diagnosticError,
    };
  }

  const hiddenCount = Math.max(0, count - paths.length);
  return {
    headerLabel:
      count > 0
        ? input.resolve(msg`Conflicted files (${{ count }})`)
        : input.resolve(msg("Conflicted files")),
    paths,
    overflowNote:
      hiddenCount > 0
        ? input.resolve(msg`+${{ count: hiddenCount }} more conflicted files`)
        : truncated
          ? input.resolve(msg("More conflicted files exist in the target checkout."))
          : null,
    diagnosticError,
  };
}

export function formatDiscussionMergeBlockReason(input: {
  readonly reason: DiscussionImplementationMergeBlockReason | VcsMergeBranchFailureReason;
  readonly detail?: string | null | undefined;
  readonly resolve: M;
}): string {
  switch (input.reason) {
    case "source_dirty":
      return input.resolve(
        msg("Uncommitted changes in the source worktree. Commit or stash them before merging."),
      );
    case "target_dirty":
      return input.resolve(
        msg("Uncommitted changes in the target checkout. Commit or stash them before merging."),
      );
    case "source_oid_drift":
      return input.resolve(
        msg(
          "The source branch changed since you opened this confirmation. Refresh status and confirm again.",
        ),
      );
    case "target_oid_drift":
      return input.resolve(
        msg(
          "The target branch changed since you opened this confirmation. Refresh status and confirm again.",
        ),
      );
    case "target_not_checked_out":
      return input.resolve(
        msg(
          "The target branch is not checked out in the target workspace. Switch it manually before merging.",
        ),
      );
    case "target_checked_out_elsewhere":
      return input.resolve(
        msg(
          "The target branch is checked out in another worktree. Switch or merge from that checkout manually.",
        ),
      );
    case "same_branch":
      return input.resolve(msg("Source and target are the same branch."));
    case "operation_in_progress":
      return input.resolve(
        msg(
          "A Git operation is already in progress in the target checkout. Finish or abort it first.",
        ),
      );
    case "checkout_busy":
      return input.resolve(
        msg("Another Git operation is running in this repository. Try again once it finishes."),
      );
    case "merge_not_in_progress":
      return input.resolve(msg("No merge is currently in progress in the target checkout."));
    case "operation_mismatch":
      return input.resolve(
        msg(
          "The active merge in the target checkout does not match this operation and cannot be aborted here.",
        ),
      );
    case "branch_unavailable":
    case "source_ref_not_found":
      return input.resolve(msg("The source branch could not be found in this repository."));
    case "target_unavailable":
    case "target_ref_not_found":
      return input.resolve(msg("The target branch could not be found in this repository."));
    case "repo_mismatch":
    case "untrusted_workspace":
    case "not_a_repository":
      return input.resolve(msg("Source and target must belong to the same local Git repository."));
    case "status_unavailable":
      return input.resolve(
        msg("Could not verify Git status for this merge. Refresh and try again."),
      );
    case "abort_failed":
      return input.detail?.trim() || input.resolve(msg("Could not abort the in-progress merge."));
    case "merge_failed":
      return input.detail?.trim() || input.resolve(msg("Could not merge this branch locally."));
  }
}

export function formatDiscussionWorktreeCleanupBlockReason(
  reason: DiscussionWorktreeCleanupBlockReason,
  resolve: M,
): string {
  switch (reason) {
    case "no_worktree":
      return resolve(msg("This thread does not have a worktree to remove."));
    case "thread_active":
      return resolve(
        msg("Wait for the implementation thread to finish before removing its worktree."),
      );
    case "merge_in_progress":
      return resolve(msg("Resolve or abort the in-progress merge before removing the worktree."));
    case "source_dirty":
      return resolve(
        msg("This worktree has uncommitted changes. Commit, stash, or discard them first."),
      );
    case "detached_unreferenced_head":
      return resolve(
        msg(
          "This worktree is on a detached HEAD commit not contained in any local branch. Create a branch before removing the worktree.",
        ),
      );
    case "status_unknown":
      return resolve(
        msg("Could not verify whether this worktree is clean. Refresh and try again."),
      );
  }
}

export interface CachedDiscussionImplementationStatusEntry {
  readonly status: VcsImplementationStatusItem;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly compareTargetRef: string | null;
}

export const MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS = 4;

function extractImplementationStatusSuccessTimestamp(successResult: unknown): number | null {
  if (typeof successResult !== "object" || successResult === null) return null;
  const candidate = (successResult as { readonly timestamp?: unknown }).timestamp;
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : null;
}

function appendBoundedImplementationStatusSuccessResult(
  existing: ReadonlyArray<unknown>,
  nextResult: unknown,
): ReadonlyArray<unknown> {
  if (nextResult === null || nextResult === undefined) return existing;
  const deduped = existing.includes(nextResult)
    ? [...existing.filter((entry) => entry !== nextResult), nextResult]
    : [...existing, nextResult];
  return deduped.length > MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS
    ? deduped.slice(deduped.length - MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS)
    : deduped;
}

function advanceMinAcceptedTimestamp(
  currentMin: number | null,
  successResult: unknown,
): number | null {
  const nextTimestamp = extractImplementationStatusSuccessTimestamp(successResult);
  if (nextTimestamp === null) return currentMin;
  return currentMin === null ? nextTimestamp : Math.max(currentMin, nextTimestamp);
}

export interface DiscussionImplementationStatusCacheState {
  readonly recentSuccessResults: ReadonlyArray<unknown>;
  readonly minAcceptedTimestamp: number | null;
  readonly map: ReadonlyMap<string, CachedDiscussionImplementationStatusEntry>;
}

export function createEmptyDiscussionImplementationStatusCache(
  ignoredSuccessResult: unknown = null,
): DiscussionImplementationStatusCacheState {
  return {
    recentSuccessResults: appendBoundedImplementationStatusSuccessResult([], ignoredSuccessResult),
    minAcceptedTimestamp: advanceMinAcceptedTimestamp(null, ignoredSuccessResult),
    map: new Map(),
  };
}

export function resetDiscussionImplementationStatusCache(
  current: DiscussionImplementationStatusCacheState,
  currentSuccessResult: unknown = null,
): DiscussionImplementationStatusCacheState {
  return {
    recentSuccessResults: appendBoundedImplementationStatusSuccessResult(
      current.recentSuccessResults,
      currentSuccessResult,
    ),
    minAcceptedTimestamp: advanceMinAcceptedTimestamp(
      current.minAcceptedTimestamp,
      currentSuccessResult,
    ),
    map: new Map(),
  };
}

export function shouldApplyDiscussionImplementationStatusResult(
  cache: DiscussionImplementationStatusCacheState,
  successResult: unknown,
): boolean {
  if (successResult === null || successResult === undefined) return false;
  if (cache.recentSuccessResults.includes(successResult)) return false;
  const candidateTimestamp = extractImplementationStatusSuccessTimestamp(successResult);
  if (
    candidateTimestamp !== null &&
    cache.minAcceptedTimestamp !== null &&
    candidateTimestamp < cache.minAcceptedTimestamp
  ) {
    return false;
  }
  return true;
}

export function mergeDiscussionImplementationStatusCache(input: {
  readonly current: DiscussionImplementationStatusCacheState;
  readonly successResult: unknown;
  readonly items: ReadonlyArray<VcsImplementationStatusItem>;
  readonly implementations: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly autopilotThreadIds: ReadonlySet<string>;
  readonly autopilotCompareRef: string | null;
}): DiscussionImplementationStatusCacheState {
  const implById = new Map<string, DiscussionLinkableImplementation>(
    input.implementations.map((impl) => [impl.link.threadId, impl]),
  );
  const nextMap = new Map<string, CachedDiscussionImplementationStatusEntry>();
  for (const [threadId, entry] of input.current.map) {
    if (implById.has(threadId)) {
      nextMap.set(threadId, entry);
    }
  }
  for (const item of input.items) {
    const impl = implById.get(item.id);
    if (!impl) continue;
    nextMap.set(item.id, {
      status: item,
      branch: impl.thread?.branch?.trim() || null,
      worktreePath: impl.thread?.worktreePath?.trim() || null,
      compareTargetRef: input.autopilotThreadIds.has(impl.link.threadId)
        ? input.autopilotCompareRef
        : null,
    });
  }
  return {
    recentSuccessResults: appendBoundedImplementationStatusSuccessResult(
      input.current.recentSuccessResults,
      input.successResult,
    ),
    minAcceptedTimestamp: advanceMinAcceptedTimestamp(
      input.current.minAcceptedTimestamp,
      input.successResult,
    ),
    map: nextMap,
  };
}

export interface DiscussionMergeAbortConfirmation {
  readonly targetCheckoutPath: string;
  readonly operationId: string;
}

export interface DiscussionMergeSheetConflictTransitionState {
  readonly operationId: string;
  readonly status: VcsImplementationStatusItem | null;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly result: VcsMergeBranchResult | null;
  readonly confirmingAbort: DiscussionMergeAbortConfirmation | null;
}

export function resolveDiscussionMergeSheetActiveConflict(input: {
  readonly result: VcsMergeBranchResult | null;
  readonly status: VcsImplementationStatusItem | null;
}): {
  readonly isConflictView: boolean;
  readonly conflictResult: Extract<VcsMergeBranchResult, { readonly _tag: "conflict" }> | null;
  readonly targetCheckoutPath: string | null;
  readonly operationId: string | null;
} {
  const conflictResult = input.result?._tag === "conflict" ? input.result : null;
  const isConflictView =
    conflictResult !== null || (input.result === null && input.status?.mergeInProgress === true);
  return {
    isConflictView,
    conflictResult,
    targetCheckoutPath:
      conflictResult?.targetCheckoutPath ?? input.status?.targetCheckoutPath ?? null,
    operationId: conflictResult?.operationId ?? input.status?.activeMergeOperationId ?? null,
  };
}

export function isDiscussionMergeAbortConfirmationActive(input: {
  readonly confirmingAbort: DiscussionMergeAbortConfirmation | null;
  readonly targetCheckoutPath: string | null;
  readonly operationId: string | null;
}): boolean {
  return (
    input.confirmingAbort !== null &&
    input.targetCheckoutPath !== null &&
    input.operationId !== null &&
    input.confirmingAbort.targetCheckoutPath === input.targetCheckoutPath &&
    input.confirmingAbort.operationId === input.operationId
  );
}

export function applyDiscussionMergeSheetRefreshStart<
  T extends DiscussionMergeSheetConflictTransitionState,
>(state: T): T {
  // Keep `result` intact until refresh settles so errors or same-conflict refreshes preserve the
  // conflict view, conflicted paths, and disabled Merge action.
  return {
    ...state,
    refreshing: true,
    error: null,
  };
}

export function applyDiscussionMergeSheetRefreshError<
  T extends DiscussionMergeSheetConflictTransitionState,
>(state: T, error: string | null): T {
  return {
    ...state,
    refreshing: false,
    error: error ?? state.error,
  };
}

export function applyDiscussionMergeSheetRefreshSuccess<
  T extends DiscussionMergeSheetConflictTransitionState,
>(
  state: T,
  input: {
    readonly nextStatus: VcsImplementationStatusItem | null;
    readonly fallbackOperationId: string;
    readonly unverifiedStatusError?: string | null | undefined;
  },
): T {
  const { nextStatus } = input;
  const activeBefore = resolveDiscussionMergeSheetActiveConflict({
    result: state.result,
    status: state.status,
  });
  if (!isDiscussionImplementationStatusVerifiedCheckout(nextStatus)) {
    if (activeBefore.isConflictView) {
      return {
        ...state,
        refreshing: false,
        confirmingAbort: null,
        error: input.unverifiedStatusError ?? state.error,
      };
    }
    return {
      ...state,
      status: nextStatus,
      operationId: nextStatus?.activeMergeOperationId ?? input.fallbackOperationId,
      refreshing: false,
      error: null,
      confirmingAbort: null,
    };
  }

  const verifiedStatus = nextStatus!;
  const sameConflict =
    state.result?._tag === "conflict" &&
    verifiedStatus.mergeInProgress === true &&
    verifiedStatus.activeMergeOperationId === state.result.operationId &&
    verifiedStatus.targetCheckoutPath === state.result.targetCheckoutPath;
  const nextResult =
    state.result?._tag === "conflict" ? (sameConflict ? state.result : null) : state.result;
  const nextConflict = resolveDiscussionMergeSheetActiveConflict({
    result: nextResult,
    status: verifiedStatus,
  });
  const keepConfirmingAbort =
    nextConflict.isConflictView &&
    isDiscussionMergeAbortConfirmationActive({
      confirmingAbort: state.confirmingAbort,
      targetCheckoutPath: nextConflict.targetCheckoutPath,
      operationId: nextConflict.operationId,
    });
  return {
    ...state,
    status: verifiedStatus,
    operationId: verifiedStatus.activeMergeOperationId ?? input.fallbackOperationId,
    refreshing: false,
    error: null,
    result: nextResult,
    confirmingAbort: keepConfirmingAbort ? state.confirmingAbort : null,
  };
}

export function resolveCachedImplementationStatus(
  impl: Pick<DiscussionLinkableImplementation, "link" | "thread">,
  cachedByThreadId: ReadonlyMap<string, CachedDiscussionImplementationStatusEntry>,
  compareTargetRef?: string | null | undefined,
): VcsImplementationStatusItem | null {
  const entry = cachedByThreadId.get(impl.link.threadId);
  if (!entry) return null;
  const currentBranch = impl.thread?.branch?.trim() || null;
  const currentWorktreePath = impl.thread?.worktreePath?.trim() || null;
  const currentCompareTargetRef = compareTargetRef?.trim() || null;
  if (
    entry.branch !== currentBranch ||
    entry.worktreePath !== currentWorktreePath ||
    entry.compareTargetRef !== currentCompareTargetRef
  ) {
    return null;
  }
  return entry.status;
}

export function selectDiscussionImplementationStatusQueryItems(input: {
  readonly implementations: ReadonlyArray<DiscussionLinkableImplementation>;
  readonly cachedByThreadId: ReadonlyMap<string, CachedDiscussionImplementationStatusEntry>;
  readonly showCompleted: boolean;
  readonly projectCwd: string | null;
  readonly autopilotThreadIds: ReadonlySet<string>;
  readonly autopilotCompareRef: string | null;
}): ReadonlyArray<VcsImplementationStatusQueryItem> {
  const projectCwd = input.projectCwd?.trim() || null;
  if (projectCwd === null || input.implementations.length === 0) return [];

  const rows: Array<{
    readonly id: string;
    readonly projectCwd: string;
    readonly worktreePath: string | null;
    readonly branch: string | null;
    readonly compareTargetRef: string | null;
    readonly priority: "active" | "completed";
  }> = [];
  const collapsedCompletedIds = new Set<string>();

  for (const impl of input.implementations) {
    if (impl.status === "unavailable") continue;
    const worktreePath = impl.thread?.worktreePath?.trim() || null;
    const branch = impl.thread?.branch?.trim() || null;
    if (worktreePath === null && branch === null) continue;

    const compareTargetRef = input.autopilotThreadIds.has(impl.link.threadId)
      ? input.autopilotCompareRef
      : null;
    const isRunningOrPending = impl.status === "implementing" || impl.status === "needs_approval";
    const cachedStatus = resolveCachedImplementationStatus(
      impl,
      input.cachedByThreadId,
      compareTargetRef,
    );
    const isCompleted =
      !isRunningOrPending && isDiscussionImplementationVerifiedIncluded(cachedStatus);
    if (isCompleted && !input.showCompleted) {
      collapsedCompletedIds.add(impl.link.threadId);
    }
    rows.push({
      id: impl.link.threadId,
      projectCwd,
      worktreePath,
      branch,
      compareTargetRef,
      priority: isCompleted ? "completed" : "active",
    });
  }

  // Exclude known collapsed Integrated rows so they never consume batch quota;
  // chunk up to DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS so active row #21+ never starves.
  return buildDiscussionImplementationStatusQueryItems(rows, {
    excludeIds: collapsedCompletedIds,
    maxItems: DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS,
  });
}

export interface DiscussionStartBranchOption {
  readonly name: string;
  readonly isCurrent: boolean;
  readonly isDefault: boolean;
}

export function resolveDiscussionStartBranchOptions(input: {
  readonly refs: ReadonlyArray<Pick<VcsRef, "name" | "current" | "isDefault" | "isRemote">>;
  readonly currentWorkspaceBranch?: string | null | undefined;
  readonly isDetached?: boolean | undefined;
  readonly defaultBranch?: string | null | undefined;
  readonly selectedStartBranch?: string | null | undefined;
}): {
  readonly options: ReadonlyArray<DiscussionStartBranchOption>;
  readonly currentBranch: string | null;
} {
  const byName = new Map<string, DiscussionStartBranchOption>();
  const isDetached = input.isDetached === true;
  const trimmedCurrent = isDetached ? null : input.currentWorkspaceBranch?.trim() || null;
  const trimmedDefault = input.defaultBranch?.trim() || null;
  const trimmedSelected = input.selectedStartBranch?.trim() || null;

  for (const ref of input.refs) {
    if (ref.isRemote) continue;
    const name = ref.name.trim();
    if (!name) continue;
    const existing = byName.get(name);
    byName.set(name, {
      name,
      isCurrent: isDetached
        ? false
        : Boolean(existing?.isCurrent || ref.current || name === trimmedCurrent),
      isDefault: Boolean(existing?.isDefault || ref.isDefault || name === trimmedDefault),
    });
  }

  if (trimmedCurrent !== null && !byName.has(trimmedCurrent)) {
    byName.set(trimmedCurrent, {
      name: trimmedCurrent,
      isCurrent: true,
      isDefault: trimmedCurrent === trimmedDefault,
    });
  }
  if (trimmedSelected !== null && !byName.has(trimmedSelected)) {
    byName.set(trimmedSelected, {
      name: trimmedSelected,
      isCurrent: !isDetached && trimmedSelected === trimmedCurrent,
      isDefault: trimmedSelected === trimmedDefault,
    });
  }

  const options = [...byName.values()].sort((left, right) => {
    if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
    if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
    return left.name.localeCompare(right.name);
  });

  // Never fall back to defaultBranch when HEAD is detached or current branch is unknown.
  const currentBranch = isDetached
    ? null
    : (trimmedCurrent ?? options.find((option) => option.isCurrent)?.name ?? null);

  return { options, currentBranch };
}

export interface DiscussionStartBranchPickerState {
  readonly showAllBranchesButton: boolean;
  readonly badgeCount: number;
  readonly canLoadMore: boolean;
}

export function resolveDiscussionStartBranchPickerState(input: {
  readonly totalCount?: number | null | undefined;
  readonly loadedCount: number;
  readonly hasMore: boolean;
  readonly quickPillCount: number;
  readonly otherBranchCount: number;
}): DiscussionStartBranchPickerState {
  const badgeCount = Math.max(input.loadedCount, input.totalCount ?? 0);
  const showAllBranchesButton =
    input.hasMore ||
    input.otherBranchCount > input.quickPillCount ||
    badgeCount > input.loadedCount;
  return {
    showAllBranchesButton,
    badgeCount,
    canLoadMore: input.hasMore,
  };
}

export interface DiscussionWorktreeStartSubmitGate {
  readonly blocked: boolean;
  readonly reason: "loading" | "unavailable" | "stale_preview" | null;
}

export function resolveDiscussionWorktreeStartSubmitGate(input: {
  readonly isWorktreeNew: boolean;
  readonly selectedStartBranch: string | null;
  readonly preview: DiscussionImplementationStartPointResult | null | undefined;
  readonly previewLoading: boolean;
  readonly previewError?: string | null | undefined;
}): DiscussionWorktreeStartSubmitGate {
  if (!input.isWorktreeNew) {
    return { blocked: false, reason: null };
  }
  if (input.previewLoading) {
    return { blocked: true, reason: "loading" };
  }
  if (input.previewError || !input.preview || input.preview.source === "unavailable") {
    return { blocked: true, reason: "unavailable" };
  }
  const commitOid = input.preview.commitOid?.trim() || null;
  if (commitOid === null) {
    return { blocked: true, reason: "unavailable" };
  }
  const trimmedSelected = input.selectedStartBranch?.trim() || null;
  if (trimmedSelected !== null) {
    if (
      input.preview.source !== "selected_ref" ||
      input.preview.branch?.trim() !== trimmedSelected
    ) {
      return { blocked: true, reason: "stale_preview" };
    }
  } else if (input.preview.source === "selected_ref") {
    return { blocked: true, reason: "stale_preview" };
  }
  return { blocked: false, reason: null };
}

export function resolveDiscussionStartPointSubmission(input: {
  readonly workspaceMode: "worktree" | "local" | "root";
  readonly selectedStartBranch: string | null;
  readonly startPointPreview: DiscussionImplementationStartPointResult | null | undefined;
  readonly fallbackHeadSha?: string | null | undefined;
}): {
  readonly baseRef: string | undefined;
  readonly expectedStartOid: string | undefined;
} {
  if (input.workspaceMode !== "worktree") {
    return {
      baseRef: undefined,
      expectedStartOid: undefined,
    };
  }
  const trimmedSelected = input.selectedStartBranch?.trim() || null;
  const preview = input.startPointPreview ?? null;
  const previewOid = preview?.commitOid?.trim() || null;

  if (trimmedSelected !== null) {
    const previewMatchesSelected =
      preview !== null &&
      preview.source === "selected_ref" &&
      preview.branch?.trim() === trimmedSelected;
    return {
      baseRef: trimmedSelected,
      expectedStartOid: previewMatchesSelected && previewOid !== null ? previewOid : undefined,
    };
  }

  if (preview !== null && preview.source === "workspace_head") {
    const previewBranch = preview.branch?.trim() || null;
    return {
      baseRef: previewBranch ?? previewOid ?? undefined,
      expectedStartOid: previewOid ?? undefined,
    };
  }

  if (preview !== null && preview.source === "discussion_base") {
    return {
      baseRef: previewOid ?? undefined,
      expectedStartOid: previewOid ?? undefined,
    };
  }

  // Never fall back to a stale discussion.baseRef when preview and workspace HEAD are unavailable.
  const headSha = normalizeBaseRefSha(input.fallbackHeadSha ?? null);
  return {
    baseRef: headSha ?? undefined,
    expectedStartOid: headSha ?? undefined,
  };
}

export interface AutopilotDeliveryCompareDistinction {
  readonly show: boolean;
  readonly startLabel: string | null;
  readonly compareRef: string | null;
  readonly compareShortOid: string | null;
}

export function resolveAutopilotDeliveryCompareDistinction(
  preview: DiscussionImplementationStartPointResult | null | undefined,
): AutopilotDeliveryCompareDistinction {
  if (!preview || preview.source === "unavailable") {
    return { show: false, startLabel: null, compareRef: null, compareShortOid: null };
  }
  const startBranch = preview.branch?.trim() || null;
  const startOid = preview.commitOid?.trim() || null;
  const compareRef = preview.deliveryCompareRef?.trim() || preview.defaultBranch?.trim() || null;
  const compareOid = preview.deliveryCompareOid?.trim() || null;

  const branchDiffers = compareRef !== null && startBranch !== null && compareRef !== startBranch;
  const oidDiffers =
    compareOid !== null && startOid !== null && compareOid.toLowerCase() !== startOid.toLowerCase();

  if (!branchDiffers && !oidDiffers) {
    return { show: false, startLabel: null, compareRef: null, compareShortOid: null };
  }
  return {
    show: true,
    startLabel: startBranch ?? formatShortCommitOid(startOid),
    compareRef,
    compareShortOid: formatShortCommitOid(compareOid),
  };
}
