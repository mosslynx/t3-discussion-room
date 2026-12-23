import {
  buildDiscussionImplementationPrompt,
  canUseDiscussionSwarmToggle,
  clampDiscussionFollowUps,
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
  type DiscussionImplementationMode,
  type DiscussionLinkableImplementation,
  type DiscussionMemberMemoryEligibility,
  type DiscussionSourceFromMessages,
  type DiscussionStageReviewRecord,
  type DiscussionTimeline,
  type DiscussionTurnSummaryState,
  type ResolvedDiscussionLinkableImplementations,
  type StageReviewReplyProgress,
} from "@t3tools/client-runtime/discussion";
import {
  buildHomeProjectScopes,
  findHomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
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
  clampManagedRuntimeMode,
  CommandId,
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  discussionAudienceOf,
  indexDiscussionStageReviews,
  isDiscussionArchived,
  isRuntimeModeAbove,
  MessageId,
  PROVIDER_DISPLAY_NAMES,
  resolveDiscussionImplementationThreads,
  resolveDiscussionReviewSnapshot,
  resolveDiscussionRoster,
  ThreadId,
  type DiscussionImplementationInheritanceMode,
  type DiscussionImplementationInheritedFrom,
  type DiscussionInput,
  type RunId,
  type DiscussionMemberSyncStatus,
  type DiscussionMessage,
  type DiscussionReviewSnapshot,
  type DiscussionReviewTarget,
  type DiscussionStageReviewRequest,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ProviderRuntimeModeLimit,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerConfig,
  type ServerProvider,
  type SidebarProjectGroupingMode,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStartDiscussionImplementationInput,
  type WorkflowStartDiscussionImplementationResult,
  type WorkflowStep,
} from "@t3tools/contracts";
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
    };
  }
  return {
    audience: discussionMessageAudience(latest, fallbackMemberCount),
    responseMode:
      latest.visibility === "independent" ? "independent" : latest.automatic ? "free" : "normal",
    followUps: clampDiscussionFollowUps(latest.followUps ?? 3),
    autoSummarize: latest.autoSummarize === true || typeof latest.autoSummarize === "number",
    includeHistory: latest.includeHistory ?? false,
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
  readonly stepCount: number;
  readonly turnCount: number;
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
  readonly queuedDiscussion?: WorkflowRunDetail["queuedDiscussion"] | null;
}): DiscussionDestructiveSnapshot {
  return {
    status: detail.run.status,
    detail: detail.run.detail ?? null,
    updatedAt: detail.run.updatedAt,
    stepCount: detail.steps?.length ?? 0,
    turnCount: completedMessageTurnCount(detail.steps),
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
    readonly queuedDiscussion?: WorkflowRunDetail["queuedDiscussion"] | null;
  },
): boolean {
  const current = discussionDestructiveStateSnapshot(live);
  return (
    expected.status === current.status &&
    expected.detail === current.detail &&
    expected.updatedAt === current.updatedAt &&
    expected.stepCount === current.stepCount &&
    expected.turnCount === current.turnCount &&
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

export function buildDiscussionMessagePayload(input: {
  readonly question: string;
  readonly audience: DiscussionAudience;
  readonly recipients: ReadonlyArray<number>;
  readonly responseMode: DiscussionResponseMode;
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly includeHistory: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly selections: ReadonlyArray<ModelSelection>;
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
    quotes: [],
    ...(input.audience ? { audience: [...input.audience] } : {}),
    ...(automatic ? { followUps: normalizedFollowUps } : {}),
    ...(automatic && input.autoSummarize ? { autoSummarize: true as const } : {}),
    ...(visibility === "independent" && input.includeHistory ? { includeHistory: true } : {}),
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

  if (input.resolved.defaultContinueTarget !== null) {
    return {
      mode: "continue",
      targetThreadId: input.resolved.defaultContinueTarget.link.threadId,
      selectedMemberIndex: defaultMember,
    };
  }
  return {
    mode: "new",
    targetThreadId: input.resolved.continueCandidates.at(-1)?.link.threadId ?? null,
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
): boolean {
  const linkedTime = Date.parse(impl.link.linkedAt);
  const effective = effectiveDiscussionReviewTurns(steps);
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
      !isDiscussionImplementationReviewed(item, input.steps),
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
  | "ineligible-member"
  | "custom-model"
  | "no-member";

export interface DiscussionMemberMemoryToggleState {
  readonly selectedMemberIndex: number | null;
  readonly eligible: boolean;
  readonly effectiveInheritMemberMemory: boolean;
  readonly disabled: boolean;
  readonly reason: DiscussionMemberMemoryToggleReason;
}

export function resolveDiscussionMemberMemoryToggleState(input: {
  readonly selectedMemberIndex: number | null;
  readonly customModelSelection: ModelSelection | null;
  readonly inheritMemberMemory: boolean;
  readonly eligibility: ReadonlyMap<number, DiscussionMemberMemoryEligibility>;
}): DiscussionMemberMemoryToggleState {
  if (input.customModelSelection !== null) {
    return {
      selectedMemberIndex: null,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      reason: "custom-model",
    };
  }
  if (input.selectedMemberIndex === null) {
    return {
      selectedMemberIndex: null,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      reason: "no-member",
    };
  }
  const eligible = input.eligibility.get(input.selectedMemberIndex)?.eligible === true;
  if (!eligible) {
    return {
      selectedMemberIndex: input.selectedMemberIndex,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      reason: "ineligible-member",
    };
  }
  return {
    selectedMemberIndex: input.selectedMemberIndex,
    eligible: true,
    effectiveInheritMemberMemory: input.inheritMemberMemory,
    disabled: false,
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
    const legacyBranch = input.workspaceMode === "worktree" ? input.baseRef?.trim() || null : null;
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
}): number | null {
  if (input.publicTurns.length === 0) return null;
  if (input.requestedTurn !== undefined && input.requestedTurn !== null) {
    return input.publicTurns.some((item) => item.turn === input.requestedTurn)
      ? input.requestedTurn
      : null;
  }
  return input.publicTurns.at(-1)?.turn ?? null;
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
      ? discussionTimeline(input.detail.discussion, input.detail.steps)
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
    const stageReviewTurn = publicTurns.at(-1)?.turn ?? matchedLink.turn;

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
