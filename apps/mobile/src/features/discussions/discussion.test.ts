import {
  appendMissingStageVerdictBlockers,
  deriveDiscussionAutopilotDisplay,
  deriveDiscussionStageReviewDisplay,
  discussionInheritedContextCounts,
  discussionMemberAccent,
  discussionMembers,
  formatDiscussionPreSendFailureReason,
  formatDiscussionStageReviewAutoStopReason,
  formatDiscussionStageReviewSkippedScreenshots,
  resolveDiscussionMissingReplyReason,
  stageReviewAcceptance,
  MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
  partitionDiscussionImplementationRows,
  resolveDiscussionAutopilotContinueTargets,
  resolveDiscussionLinkableImplementations,
  resolveDiscussionMemberMemoryEligibility,
  resolveDiscussionPublicTitle,
  resolveDiscussionStageReviewForThread,
  resolveDiscussionAutopilotWithSeq,
  resolveStageReviewActiveStepThreadRefs,
  type DiscussionImplementationThreadShell,
  type DiscussionStageReviewRecord,
  type DiscussionTimeline,
} from "@t3tools/client-runtime/discussion";
import { buildHomeProjectScopes } from "@t3tools/client-runtime/state/home-project-scopes";
import type {
  EnvironmentProject,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  VcsImplementationStatusItem,
  VcsMergeBranchFailureReason,
  VcsMergeBranchResult,
} from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  DISCUSSION_ARCHIVED_TAG,
  DISCUSSION_PASS,
  DISCUSSION_WORKFLOW,
  discussionAutopilotStep,
  discussionImplStep,
  discussionMessageStep,
  discussionReplyStep,
  discussionReviewStep,
  discussionSummaryStep,
  type DiscussionHistoryMeta,
  type DiscussionImplementationLink,
  type DiscussionImplementationStartPointResult,
  type DiscussionInput,
  type DiscussionMessage,
  type DiscussionReviewSnapshot,
  type WorkflowRunDetail,
  type WorkflowStartDiscussionImplementationInput,
  type WorkflowStartDiscussionImplementationResult,
  type WorkflowStep,
} from "@t3tools/contracts/workflow";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import { getMessages, mSource } from "gt-react-native";
import { initializeGT } from "gt-react-native/testing";
import { describe, expect, it, vi } from "vite-plus/test";
import zhCatalog from "../../i18n/translations/zh.json";

import type { ModelOption } from "../../lib/modelOptions";
import type { DiscussionModelPickerSession } from "./contracts";
import {
  applyDiscussionImplementCustomModelOptions,
  applyDiscussionImplementCustomModelSelection,
  applyDiscussionImplementMemberSelection,
  applyDiscussionMergeSheetRefreshError,
  applyDiscussionMergeSheetRefreshStart,
  applyDiscussionMergeSheetRefreshSuccess,
  areDraftMentionTargetsStale,
  audienceScopeKey,
  buildDiscussionFeedRows,
  buildDiscussionImplementDefaultBrief,
  buildDiscussionMessagePayload,
  extractDiscussionConversationReferencesFromText,
  buildDiscussionProcessToggleOverrides,
  buildRoundMemberJumpItems,
  canCreatePrivateGroup,
  canOfferDiscussionImplementationAbortMergeAction,
  canOfferDiscussionImplementationMergeAction,
  canOfferDiscussionImplementationWorktreeCleanupAction,
  canReopenDiscussion,
  canReviewDiscussionImplementation,
  clearPickerSessionForOwner,
  expandDiscussionTurnWindowEarlier,
  expandDiscussionTurnWindowNewer,
  formatFallbackModelDisplayName,
  modelDisplayLabel,
  resolveDiscussionCompactStatusPriority,
  resolveDiscussionMainRoomFocusWindow,
  resolveDiscussionTurnWindow,
  resolveDiscussionTurnWindowForJump,
  shouldSuppressDiscussionTopStripForCompactStatus,
  clearPickerSessionIfMatch,
  completeLeadingMemberMention,
  createDraftMentionPin,
  createEmptyDiscussionImplementationStatusCache,
  createInitialComposerRoomState,
  deriveDiscussionComposerDefaults,
  discussionContinuationTurnItems,
  discussionDestructiveStateSnapshot,
  discussionProcessCollapsedRowKey,
  discussionProcessFooterRowKey,
  discussionProcessHeaderRowKey,
  discussionPromptRowKey,
  discussionReplyRowKey,
  discussionSummaryCandidateMembers,
  discussionSummaryRowKey,
  ensureLockedSelectedModelOption,
  executeDiscussionImplementationDispatch,
  expandRestartContinuationRunIds,
  extractLeadingMentionQuery,
  extractMemberActivities,
  filterDiscussionPickerModels,
  filterPendingRequestsForTurn,
  findFeedRowIndexByKey,
  formatAudienceLabel,
  formatCompareTargetDisplayLabel,
  formatDiscussionImplementationLabel,
  formatDiscussionMergeBlockReason,
  formatDiscussionWorktreeCleanupBlockReason,
  formatMemberActivityLabel,
  formatModelEffortSummary,
  formatShortCommitOid,
  hasUnrestorableQueuedPayload,
  insertMemberMention,
  isDestructiveSnapshotUnchanged,
  isDiscussionImplementationReviewed,
  isDiscussionImplementationVerifiedIncludedInMergeTarget,
  isDiscussionMergeAbortConfirmationActive,
  isDiscussionRunActiveForArchive,
  isQueuedDiscussionUnchanged,
  isValidBaseRefSha,
  latestReplyKeyByThread,
  MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS,
  matchesLeadingMentionQuery,
  mergeDiscussionImplementationStatusCache,
  needsDiscussionTurnLoadForImplement,
  needsHistoricalDiscussionMemberMemory,
  nextCustomFollowUpsDraft,
  providerDisplayNamesMap,
  queuedDiscussionFingerprint,
  reconcileComposerRoomState,
  resolveAutopilotDeliveryCompareDistinction,
  resolveDiscussionImplementationGitChips,
  resolveDiscussionImplementationInheritanceMode,
  resolveDiscussionImplementationInheritedFrom,
  resolveDiscussionImplementationLaunchNotice,
  resolveDiscussionImplementationRuntimeMode,
  resolveDiscussionImplementSheetDefaults,
  resolveDiscussionImplementSubmitTransition,
  resolveDiscussionJumpPlan,
  resolveDiscussionMemberMemoryToggleState,
  resolveDiscussionMergeConflictDisplay,
  resolveDiscussionMergeSheetActiveConflict,
  resolveDiscussionPublicTurns,
  resolveDiscussionRuntimeMode,
  resolveDiscussionRuntimeModeState,
  resolveDiscussionStartBranchOptions,
  resolveDiscussionStartBranchPickerState,
  resolveDiscussionStartPointSubmission,
  resolveDiscussionTopStrip,
  resolveDiscussionTurnJumpRowKey,
  resolveDiscussionViewCollapsibleProcesses,
  resolveDiscussionWorktreeStartSubmitGate,
  resetDiscussionImplementationStatusCache,
  resolveFilteredProjectKeys,
  resolveFirstDiscussionRecipients,
  resolveIndependentTabSelection,
  resolveRuntimeModeTargetSelections,
  resolveSourceThreadBaseRefCwd,
  resolveTurnSummaryTarget,
  sameAudience,
  seedDiscussionUserInputDraft,
  selectDiscussionImplementationStatusQueryItems,
  selectDiscussionImplementationTargetTurn,
  selectDiscussionSourceCandidates,
  sharedRuntimeModeLimitsInstance,
  shouldApplyDiscussionImplementationStatusResult,
  shouldRedirectDiscussionToWorkflowRun,
  summarizeDiscussionReviewSync,
  updateDraftMentionPinOnPromptChange,
  validatePrivateGroupSelection,
  verifyDiscussionImplementationSource,
  type CachedDiscussionImplementationStatusEntry,
  type DiscussionImplementationDispatchDeps,
  type DiscussionTurn,
  type DraftDiscussionMember,
} from "./discussionHelpers";
import {
  resolveSavedDiscussionLineupFromStore,
  validateSavedDiscussionLineup,
} from "./discussionPrefs";
import {
  createDiscussionMentionLinkCustomization,
  discussionMemberMentionPillClasses,
  discussionMemberMentionTextClass,
  findDiscussionMemberIndexByName,
  handleDiscussionMarkdownLinkPress,
} from "./discussionMemberColors";
import {
  isActiveDiscussionRoute,
  redirectDiscussionQueryLink,
  validateDiscussionRouteParams,
} from "./discussionLinking";

describe("redirectDiscussionQueryLink", () => {
  it("leaves navigation state untouched when no discussion query param exists", () => {
    const state: PartialState<NavigationState> = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Thread", params: { environmentId: "env-1", threadId: "thread-1" } },
      ],
    };

    expect(redirectDiscussionQueryLink(state, "threads/env-1/thread-1")).toBe(state);
  });

  it("rewrites a thread URL with ?discussion=<runId> into Discussion under Home", () => {
    const state: PartialState<NavigationState> = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Thread", params: { environmentId: "env-1", threadId: "thread-42" } },
      ],
    };

    const next = redirectDiscussionQueryLink(
      state,
      "threads/env-1/thread-42?discussion=run-abc-123",
    );

    expect(next).toEqual({
      index: 1,
      routes: [
        { name: "Home" },
        {
          name: "Discussion",
          params: {
            environmentId: "env-1",
            runId: "run-abc-123",
          },
        },
      ],
    });
  });

  it("rewrites Web /$envId/$threadId?discussion=... links directly even without prior route match", () => {
    const next = redirectDiscussionQueryLink(undefined, "/env-web/thread-99?discussion=new");

    expect(next).toEqual({
      index: 1,
      routes: [
        { name: "Home" },
        {
          name: "Discussion",
          params: {
            environmentId: "env-web",
            mode: "new",
            sourceThreadId: "thread-99",
          },
        },
      ],
    });
  });

  it("rewrites ?discussion=new with thread context and optional project/baseRef", () => {
    const state: PartialState<NavigationState> = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Thread", params: { environmentId: "env-9", threadId: "thread-7" } },
      ],
    };
    const sha = "a".repeat(40);
    const next = redirectDiscussionQueryLink(
      state,
      `threads/env-9/thread-7?discussion=new&projectId=proj-2&baseRef=${sha}`,
    );

    expect(next).toEqual({
      index: 1,
      routes: [
        { name: "Home" },
        {
          name: "Discussion",
          params: {
            environmentId: "env-9",
            mode: "new",
            projectId: "proj-2",
            baseRef: sha,
            sourceThreadId: "thread-7",
          },
        },
      ],
    });
  });

  it("supports root query links with explicit environmentId", () => {
    const state: PartialState<NavigationState> = {
      index: 0,
      routes: [{ name: "Home" }],
    };

    const next = redirectDiscussionQueryLink(
      state,
      "/?discussion=run-999&environmentId=env-remote",
    );

    expect(next).toEqual({
      index: 1,
      routes: [
        { name: "Home" },
        {
          name: "Discussion",
          params: {
            environmentId: "env-remote",
            runId: "run-999",
          },
        },
      ],
    });
  });

  it("rejects links with conflicting environment identifiers across path, route, and query", () => {
    const state: PartialState<NavigationState> = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Thread", params: { environmentId: "env-a", threadId: "thread-1" } },
      ],
    };

    expect(
      redirectDiscussionQueryLink(state, "threads/env-a/thread-1?discussion=run-1&env=env-b"),
    ).toBe(state);
    expect(
      redirectDiscussionQueryLink(
        undefined,
        "/env-a/thread-1?discussion=run-1&environmentId=env-b",
      ),
    ).toBeUndefined();
    expect(
      redirectDiscussionQueryLink(
        { index: 0, routes: [{ name: "Home" }] },
        "/?discussion=run-1&environmentId=env-a&env=env-b",
      ),
    ).toEqual({ index: 0, routes: [{ name: "Home" }] });
  });

  it("ignores ?discussion=... when no environmentId can be resolved", () => {
    const state: PartialState<NavigationState> = {
      index: 0,
      routes: [{ name: "Home" }],
    };

    expect(redirectDiscussionQueryLink(state, "/?discussion=run-orphan")).toBe(state);
    expect(redirectDiscussionQueryLink(state, "/draft/draft-1?discussion=run-orphan")).toBe(state);
  });

  it("rejects duplicate query params and blank/whitespace values", () => {
    const state: PartialState<NavigationState> = {
      index: 0,
      routes: [{ name: "Home" }],
    };

    expect(
      redirectDiscussionQueryLink(state, "/?discussion=run-1&discussion=run-2&environmentId=env-1"),
    ).toBe(state);
    expect(
      redirectDiscussionQueryLink(
        state,
        "/?discussion=run-1&environmentId=env-1&environmentId=env-1",
      ),
    ).toBe(state);
    expect(redirectDiscussionQueryLink(state, "/?discussion=%20&environmentId=env-1")).toBe(state);
    expect(redirectDiscussionQueryLink(state, "/?discussion=run-1&environmentId=%20")).toBe(state);
    expect(
      redirectDiscussionQueryLink(
        state,
        "/?discussion=new&environmentId=env-1&projectId=p1&projectId=p2",
      ),
    ).toBe(state);
  });

  it("handles Object.prototype query keys safely and rejects malformed native discussions/ paths", () => {
    const state: PartialState<NavigationState> = {
      index: 0,
      routes: [{ name: "Home" }],
    };

    // Prototype property names like constructor/toString/__proto__ must never throw.
    const withConstructor = redirectDiscussionQueryLink(
      state,
      "/?constructor=1&__proto__=x&toString=y&discussion=run-safe&environmentId=env-1",
    );
    expect(withConstructor).toEqual({
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Discussion", params: { environmentId: "env-1", runId: "run-safe" } },
      ],
    });

    // Valid native discussions/:envId/:runId passes through untouched.
    const validNativeState: PartialState<NavigationState> = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Discussion", params: { environmentId: "env-a", runId: "run-a" } },
      ],
    };
    expect(redirectDiscussionQueryLink(validNativeState, "discussions/env-a/run-a")).toBe(
      validNativeState,
    );

    // Malformed native discussions/ URLs rewrite to an explicit invalid-link Discussion route.
    for (const badPath of [
      "discussions/%20/run-a",
      "discussions/env-a/%20",
      "discussions/env-a/run-a?env=env-b",
      "discussions/env-a/run-a?runId=x&runId=y",
      "discussions/env-a/run-a?runId=run-other",
    ]) {
      const result = redirectDiscussionQueryLink(validNativeState, badPath);
      const active = result?.routes[result.index ?? 0];
      expect(active?.name).toBe("Discussion");
      expect(validateDiscussionRouteParams(active?.params)).toEqual({
        ok: false,
        reason: "invalid-params",
      });
    }
  });
});

describe("validateDiscussionRouteParams", () => {
  it("sanitizes valid params and rejects arrays, whitespace, and malformed fields without throwing", () => {
    expect(validateDiscussionRouteParams(undefined)).toEqual({
      ok: false,
      reason: "missing-environment",
    });
    expect(validateDiscussionRouteParams({ environmentId: "   " })).toEqual({
      ok: false,
      reason: "invalid-params",
    });
    expect(validateDiscussionRouteParams({ environmentId: ["env-1", "env-2"] })).toEqual({
      ok: false,
      reason: "invalid-params",
    });
    expect(validateDiscussionRouteParams({ environmentId: "env-1", runId: ["r1", "r2"] })).toEqual({
      ok: false,
      reason: "invalid-params",
    });
    expect(validateDiscussionRouteParams({ environmentId: "env-1", mode: "other" })).toEqual({
      ok: false,
      reason: "invalid-params",
    });
    expect(validateDiscussionRouteParams({ environmentId: "env-1", sourceThreadId: "  " })).toEqual(
      {
        ok: false,
        reason: "invalid-params",
      },
    );

    expect(
      validateDiscussionRouteParams({
        environmentId: " env-1 ",
        mode: "new",
        projectId: " proj-1 ",
        sourceThreadId: " thread-9 ",
      }),
    ).toEqual({
      ok: true,
      environmentId: EnvironmentId.make("env-1"),
      mode: "new",
      runId: undefined,
      projectId: "proj-1",
      baseRef: undefined,
      sourceThreadId: ThreadId.make("thread-9"),
    });
  });
});

describe("isActiveDiscussionRoute", () => {
  it("matches only when the active route is the exact Discussion or WorkflowRun", () => {
    const discussionState = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Discussion", params: { environmentId: "env-1", runId: "run-1" } },
      ],
    };
    expect(isActiveDiscussionRoute(discussionState, "env-1", "run-1")).toBe(true);
    expect(isActiveDiscussionRoute(discussionState, "env-1", "run-2")).toBe(false);
    expect(isActiveDiscussionRoute(discussionState, "env-2", "run-1")).toBe(false);

    const workflowState = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "WorkflowRun", params: { environmentId: "env-1", runId: "run-1" } },
      ],
    };
    expect(isActiveDiscussionRoute(workflowState, "env-1", "run-1")).toBe(true);

    const switchedAway = {
      index: 1,
      routes: [
        { name: "Home" },
        { name: "Thread", params: { environmentId: "env-1", threadId: "t-1" } },
      ],
    };
    expect(isActiveDiscussionRoute(switchedAway, "env-1", "run-1")).toBe(false);
  });
});

describe("discussionHelpers", () => {
  it("validates 40-char and 64-char hex commit SHAs for baseRef", () => {
    expect(isValidBaseRefSha("0123456789abcdef0123456789abcdef01234567")).toBe(true);
    expect(isValidBaseRefSha("A".repeat(64))).toBe(true);
    expect(isValidBaseRefSha("main")).toBe(false);
    expect(isValidBaseRefSha("abc123")).toBe(false);
    expect(isValidBaseRefSha(null)).toBe(false);
  });

  it("strips email-like provider display names to clean provider labels", () => {
    const providers = [
      {
        instanceId: ProviderInstanceId.make("claude-work"),
        driver: "claudeAgent",
        displayName: "alice@example.com",
      },
      {
        instanceId: ProviderInstanceId.make("codex-main"),
        driver: "codex",
        displayName: "Codex Pro",
      },
    ] as unknown as ReadonlyArray<ServerProvider>;

    const names = providerDisplayNamesMap(providers);
    expect(names.get("claude-work")).toBe("Claude");
    expect(names.get("codex-main")).toBe("Codex Pro");
  });

  it("validates private group channels against full roster length and never downgrades to public", () => {
    // 2-member room cannot create a private group.
    expect(canCreatePrivateGroup(2, 2)).toBe(false);
    expect(
      validatePrivateGroupSelection({
        selected: [0, 1],
        activeMembers: [0, 1],
        totalMemberCount: 2,
      }),
    ).toEqual({ valid: false, reason: "insufficient-roster" });

    // 3-member room after removing member 2: [0, 1] stays a valid private group (never null/public!).
    expect(canCreatePrivateGroup(2, 3)).toBe(true);
    expect(
      validatePrivateGroupSelection({
        selected: [1, 0, 1],
        activeMembers: [0, 1],
        totalMemberCount: 3,
      }),
    ).toEqual({ valid: true, audience: [0, 1] });

    // Selecting all 3 of 3 is rejected rather than silently becoming public.
    expect(
      validatePrivateGroupSelection({
        selected: [0, 1, 2],
        activeMembers: [0, 1, 2],
        totalMemberCount: 3,
      }),
    ).toEqual({ valid: false, reason: "matches-full-roster" });

    // Removed member indices are stripped and rejected if fewer than 2 active remain.
    expect(
      validatePrivateGroupSelection({
        selected: [0, 2],
        activeMembers: [0, 1],
        totalMemberCount: 3,
      }),
    ).toEqual({ valid: false, reason: "too-few-selected" });

    expect(sameAudience([2, 0], [0, 2])).toBe(true);
    expect(sameAudience(null, [0])).toBe(false);
    expect(audienceScopeKey([2, 0])).toBe("0,2");
    expect(audienceScopeKey(null)).toBe("public");
    expect(formatAudienceLabel([1, 0], [{ name: "Claude" }, { name: "Codex" }], "Main")).toBe(
      "Codex, Claude",
    );
    expect(formatAudienceLabel(null, [{ name: "Claude" }], "Main")).toBe("Main");
  });

  it("only allows reopening ended chat discussions with chat config", () => {
    const chatDiscussion = {
      mode: "chat",
      chat: { visibility: "public", recipients: [0, 1], automatic: true, quotes: [] },
    } as unknown as DiscussionInput;
    const hostDiscussion = { mode: "host" } as unknown as DiscussionInput;

    expect(canReopenDiscussion(chatDiscussion, { endedAt: "2026-01-01T00:00:00Z" })).toBe(true);
    expect(canReopenDiscussion(chatDiscussion, { endedAt: null })).toBe(false);
    expect(canReopenDiscussion(hostDiscussion, { endedAt: "2026-01-01T00:00:00Z" })).toBe(false);
    expect(
      canReopenDiscussion({ mode: "chat" } as unknown as DiscussionInput, {
        endedAt: "2026-01-01T00:00:00Z",
      }),
    ).toBe(false);

    expect(shouldRedirectDiscussionToWorkflowRun(undefined)).toBe(false);
    expect(shouldRedirectDiscussionToWorkflowRun(null)).toBe(false);
    expect(
      shouldRedirectDiscussionToWorkflowRun({
        discussion: chatDiscussion,
      } as unknown as WorkflowRunDetail),
    ).toBe(false);
    expect(
      shouldRedirectDiscussionToWorkflowRun({
        discussion: hostDiscussion,
      } as unknown as WorkflowRunDetail),
    ).toBe(true);
    expect(shouldRedirectDiscussionToWorkflowRun({} as unknown as WorkflowRunDetail)).toBe(true);
  });

  it("prefers source thread worktreePath over project root only when project matches", () => {
    const project = {
      id: ProjectId.make("proj-1"),
      workspaceRoot: "/repo/main",
    };
    expect(
      resolveSourceThreadBaseRefCwd({
        project,
        sourceThreadProjectId: "proj-1",
        sourceThreadWorktreePath: "/repo/worktree-feature",
      }),
    ).toBe("/repo/worktree-feature");
    expect(
      resolveSourceThreadBaseRefCwd({
        project,
        sourceThreadProjectId: "proj-other",
        sourceThreadWorktreePath: "/repo/worktree-other",
      }),
    ).toBe("/repo/main");
    expect(
      resolveSourceThreadBaseRefCwd({
        project,
        sourceThreadProjectId: "proj-1",
        sourceThreadWorktreePath: null,
      }),
    ).toBe("/repo/main");
  });

  it("resolves @mentions and enforces independent-answers minimum on the first message", () => {
    const participants = [
      { name: "Claude", instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-4-6" },
      { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    ] as unknown as DiscussionInput["participants"];

    expect(
      resolveFirstDiscussionRecipients({
        prompt: "Compare approaches",
        participants,
        responseMode: "free",
      }),
    ).toEqual({ ok: true, recipients: [0, 1] });

    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@Claude what do you think?",
        participants,
        responseMode: "free",
      }),
    ).toEqual({ ok: true, recipients: [0] });

    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@Unknown check this",
        participants,
        responseMode: "free",
      }),
    ).toEqual({ ok: false, reason: "invalid-mention" });

    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@Claude answer independently",
        participants,
        responseMode: "independent",
      }),
    ).toEqual({ ok: false, reason: "independent-needs-two" });

    // Removing "A (2)" from ["A", "A (2)", "B"] must reject @A (2) and @A (3) instead of routing to A.
    const remainingAfterRemoval = [
      { name: "A", instanceId: ProviderInstanceId.make("a-1"), model: "m1" },
      { name: "B", instanceId: ProviderInstanceId.make("b-1"), model: "m2" },
    ] as unknown as DiscussionInput["participants"];
    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@A (2) hello",
        participants: remainingAfterRemoval,
        responseMode: "free",
      }),
    ).toEqual({ ok: false, reason: "invalid-mention" });
    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@A (3) hello",
        participants: remainingAfterRemoval,
        responseMode: "free",
      }),
    ).toEqual({ ok: false, reason: "invalid-mention" });
    expect(
      resolveFirstDiscussionRecipients({
        prompt: "@A hello",
        participants: remainingAfterRemoval,
        responseMode: "free",
      }),
    ).toEqual({ ok: true, recipients: [0] });
  });

  it("flags stale draft @mentions on re-numbering and preserves staleness across body edits", () => {
    const names = new Map([
      ["i1", "A"],
      ["i2", "A"],
      ["i3", "A"],
    ]);
    const initialDraft: ReadonlyArray<DraftDiscussionMember> = [
      { draftId: "m1", selection: { instanceId: ProviderInstanceId.make("i1"), model: "m" } },
      { draftId: "m2", selection: { instanceId: ProviderInstanceId.make("i2"), model: "m" } },
      { draftId: "m3", selection: { instanceId: ProviderInstanceId.make("i3"), model: "m" } },
    ];
    const initialParticipants = discussionMembers(
      initialDraft.map((item) => item.selection),
      names,
    );
    expect(initialParticipants.map((p) => p.name)).toEqual(["A", "A (2)", "A (3)"]);

    const pinnedForSecond = createDraftMentionPin("@A (2) hi", initialParticipants, initialDraft);
    expect(pinnedForSecond).toEqual({ leadingPrefix: "@a (2)", targetIds: ["m2"] });

    // Removing middle member m2 re-numbers m3 into "A (2)"; mention MUST be flagged stale!
    const afterRemovingMiddle = [initialDraft[0]!, initialDraft[2]!];
    const renumberedParticipants = discussionMembers(
      afterRemovingMiddle.map((item) => item.selection),
      names,
    );
    expect(renumberedParticipants.map((p) => p.name)).toEqual(["A", "A (2)"]);
    expect(
      areDraftMentionTargetsStale({
        prompt: "@A (2) hi",
        participants: renumberedParticipants,
        draftMembers: afterRemovingMiddle,
        pinned: pinnedForSecond,
      }),
    ).toBe(true);

    // Body-only edit ("@A (2) hi!") MUST keep the original bound target ("m2") and stay stale!
    const pinAfterBodyEdit = updateDraftMentionPinOnPromptChange({
      previousPin: pinnedForSecond,
      nextPrompt: "@A (2) hi!",
      participants: renumberedParticipants,
      draftMembers: afterRemovingMiddle,
    });
    expect(pinAfterBodyEdit).toBe(pinnedForSecond);
    expect(
      areDraftMentionTargetsStale({
        prompt: "@A (2) hi!",
        participants: renumberedParticipants,
        draftMembers: afterRemovingMiddle,
        pinned: pinAfterBodyEdit,
      }),
    ).toBe(true);

    // Editing the leading mention itself ("@A hi!") re-binds cleanly and clears staleness.
    const pinAfterMentionEdit = updateDraftMentionPinOnPromptChange({
      previousPin: pinAfterBodyEdit,
      nextPrompt: "@A hi!",
      participants: renumberedParticipants,
      draftMembers: afterRemovingMiddle,
    });
    expect(pinAfterMentionEdit).toEqual({ leadingPrefix: "@a", targetIds: ["m1"] });
    expect(
      areDraftMentionTargetsStale({
        prompt: "@A hi!",
        participants: renumberedParticipants,
        draftMembers: afterRemovingMiddle,
        pinned: pinAfterMentionEdit,
      }),
    ).toBe(false);

    // Removing trailing m3 when targeting m1 ("@A hi") must NOT falsely flag stale.
    const pinnedForFirst = createDraftMentionPin("@A hi", initialParticipants, initialDraft);
    expect(pinnedForFirst).toEqual({ leadingPrefix: "@a", targetIds: ["m1"] });
    const afterRemovingLast = [initialDraft[0]!, initialDraft[1]!];
    expect(
      areDraftMentionTargetsStale({
        prompt: "@A hi",
        participants: discussionMembers(
          afterRemovingLast.map((item) => item.selection),
          names,
        ),
        draftMembers: afterRemovingLast,
        pinned: pinnedForFirst,
      }),
    ).toBe(false);
  });

  it("detects unrestorable queued payloads cleanly", () => {
    const plain = {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Hello",
      models: [],
    } as unknown as DiscussionMessage;
    expect(hasUnrestorableQueuedPayload(plain)).toBe(false);
    expect(hasUnrestorableQueuedPayload({ ...plain, shares: ["reply-0-0-0"] })).toBe(true);
    expect(hasUnrestorableQueuedPayload({ ...plain, shareOnly: true })).toBe(true);
    expect(hasUnrestorableQueuedPayload({ ...plain, quotes: ["quoted text"] })).toBe(true);
    expect(
      hasUnrestorableQueuedPayload({
        ...plain,
        materials: {
          attachments: [
            {
              type: "image",
              id: "img-1",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 12,
            },
          ],
        },
      }),
    ).toBe(true);

    const queuedA = { turn: 2, message: plain };
    const queuedB = { turn: 2, message: { ...plain, question: "Edited on desktop" } };
    const queuedDiffRuntime = {
      turn: 2,
      message: { ...plain, runtimeMode: "full-access" as const },
    };
    const queuedDiffFollowUps = { turn: 2, message: { ...plain, followUps: 6 } };
    const queuedDiffModels = {
      turn: 2,
      message: { ...plain, models: [{ model: "claude-opus-4-6" }] },
    };
    const captured = queuedDiscussionFingerprint(queuedA);
    expect(queuedDiscussionFingerprint(null)).toBe("__empty__");
    expect(isQueuedDiscussionUnchanged(captured, queuedA)).toBe(true);
    expect(isQueuedDiscussionUnchanged(captured, queuedB)).toBe(false);
    expect(isQueuedDiscussionUnchanged(captured, queuedDiffRuntime)).toBe(false);
    expect(isQueuedDiscussionUnchanged(captured, queuedDiffFollowUps)).toBe(false);
    expect(isQueuedDiscussionUnchanged(captured, queuedDiffModels)).toBe(false);
    expect(isQueuedDiscussionUnchanged(captured, null)).toBe(false);
    expect(isQueuedDiscussionUnchanged("__empty__", queuedA)).toBe(false);
    expect(isQueuedDiscussionUnchanged("__empty__", null)).toBe(true);

    // Idle chat discussions wait on `message-<turn>` and must not trigger active archive warnings.
    expect(
      isDiscussionRunActiveForArchive({
        status: "waiting",
        detail: "message-1",
        endedAt: null,
        tags: [],
      }),
    ).toBe(false);
    expect(
      isDiscussionRunActiveForArchive({ status: "waiting", detail: null, endedAt: null, tags: [] }),
    ).toBe(false);
    // Server represents active agent replies with status: "waiting" + agent step detail as well as "running".
    expect(
      isDiscussionRunActiveForArchive({
        status: "waiting",
        detail: "agent reply-1-0-1",
        endedAt: null,
        tags: [],
      }),
    ).toBe(true);
    expect(isDiscussionRunActiveForArchive({ status: "running", endedAt: null, tags: [] })).toBe(
      true,
    );
    expect(isDiscussionRunActiveForArchive({ status: "paused", endedAt: null, tags: [] })).toBe(
      false,
    );
    expect(
      isDiscussionRunActiveForArchive({
        status: "waiting",
        detail: "agent reply-1-0-1",
        endedAt: null,
        tags: [DISCUSSION_ARCHIVED_TAG],
      }),
    ).toBe(false);
    expect(
      isDiscussionRunActiveForArchive({
        status: "completed",
        endedAt: "2026-01-01T00:00:00Z",
        tags: [],
      }),
    ).toBe(false);

    const snapWaitingIdle = discussionDestructiveStateSnapshot({
      run: {
        status: "waiting",
        detail: "message-1",
        updatedAt: "2026-01-01T00:00:00Z",
        endedAt: null,
        tags: [],
      } as unknown as WorkflowRunDetail["run"],
      steps: [{ name: "message-0", status: "completed" }],
      queuedDiscussion: null,
    });
    // Queue added remotely -> mismatch.
    expect(
      isDestructiveSnapshotUnchanged(snapWaitingIdle, {
        run: {
          status: "waiting",
          detail: "message-1",
          updatedAt: "2026-01-01T00:00:00Z",
          endedAt: null,
          tags: [],
        } as unknown as WorkflowRunDetail["run"],
        steps: [{ name: "message-0", status: "completed" }],
        queuedDiscussion: queuedA,
      }),
    ).toBe(false);
    // Remote device sends a new turn: waiting/message-1 -> waiting/agent reply-1-0-1 with empty queue -> MUST mismatch!
    expect(
      isDestructiveSnapshotUnchanged(snapWaitingIdle, {
        run: {
          status: "waiting",
          detail: "agent reply-1-0-1",
          updatedAt: "2026-01-01T00:00:05Z",
          endedAt: null,
          tags: [],
        } as unknown as WorkflowRunDetail["run"],
        steps: [
          { name: "message-0", status: "completed" },
          { name: "message-1", status: "completed" },
          { name: "reply-1-0-1", status: "running" },
        ],
        queuedDiscussion: null,
      }),
    ).toBe(false);
  });

  it("limits historical turn summary candidates and never falls back to removed member 0", () => {
    // Historical 3-member group turn [0, 1] before member 3 was added later.
    const groupTurn = {
      visibility: "group",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Private group",
      models: [{ model: "a" }, { model: "b" }, { model: "c" }],
    } as unknown as DiscussionMessage;
    expect(discussionSummaryCandidateMembers(groupTurn, [0, 1, 2, 3], new Set())).toEqual([0, 1]);
    expect(discussionSummaryCandidateMembers(groupTurn, [0, 1, 2, 3], new Set([1]))).toEqual([0]);
    expect(discussionSummaryCandidateMembers(groupTurn, [0, 1, 2, 3], new Set([0, 1]))).toEqual([]);

    const groupTurnItem = {
      turn: 0,
      message: groupTurn,
      replies: [
        { name: "reply-0-0-0", member: 0, step: { status: "completed", result: "Answer 0" } },
      ],
    } as unknown as DiscussionTimeline[number];

    // When all historical candidate members [0, 1] are removed and no summaryModel is set:
    // MUST return canSummarize: false and NEVER fall back to memberIndex: 0!
    expect(
      resolveTurnSummaryTarget({
        turnItem: groupTurnItem,
        members: [0, 1, 2, 3],
        removedMembers: new Set([0, 1]),
        summaryModel: null,
      }),
    ).toEqual({ canSummarize: false, memberIndex: undefined });

    // With a dedicated summaryModel configured, summarizing stays enabled without passing member: 0.
    expect(
      resolveTurnSummaryTarget({
        turnItem: groupTurnItem,
        members: [0, 1, 2, 3],
        removedMembers: new Set([0, 1]),
        summaryModel: { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-4-6" },
      }),
    ).toEqual({ canSummarize: true, memberIndex: undefined });

    // Historical 2-member public turn before member 2 was added later.
    const publicTurn = {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Early public turn",
      models: [{ model: "a" }, { model: "b" }],
    } as unknown as DiscussionMessage;
    expect(discussionSummaryCandidateMembers(publicTurn, [0, 1, 2], new Set())).toEqual([0, 1]);
  });

  it("initializes composer room state once from detail and preserves user channel across remote updates", () => {
    const msgMain = {
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 3,
      autoSummarize: false,
      runtimeMode: "approval-required",
      quotes: [],
      question: "First",
      models: [{ model: "a" }, { model: "b" }],
    } as unknown as DiscussionMessage;
    const msgRemotePrivate = {
      visibility: "single",
      recipients: [1],
      audience: [1],
      automatic: false,
      followUps: 6,
      autoSummarize: true,
      runtimeMode: "full-access",
      quotes: [],
      question: "Remote side chat",
      models: [{ model: "a" }, { model: "b" }],
    } as unknown as DiscussionMessage;

    const cold = createInitialComposerRoomState({
      runKey: "env-1:run-1",
      hasDetail: false,
      latest: undefined,
      memberCount: 0,
      inputRuntimeMode: undefined,
    });
    expect(cold.initializedFromDetail).toBe(false);

    // First detail arrival hydrates once.
    const hydrated = reconcileComposerRoomState(cold, {
      runKey: "env-1:run-1",
      hasDetail: true,
      latest: msgMain,
      memberCount: 2,
      inputRuntimeMode: "approval-required",
    });
    expect(hydrated.initializedFromDetail).toBe(true);
    expect(hydrated.audience).toBeNull();
    expect(hydrated.responseMode).toBe("free");

    // Subsequent remote message in another channel must NOT hijack the user's active state.
    const afterRemote = reconcileComposerRoomState(hydrated, {
      runKey: "env-1:run-1",
      hasDetail: true,
      latest: msgRemotePrivate,
      memberCount: 2,
      inputRuntimeMode: "approval-required",
    });
    expect(afterRemote).toBe(hydrated);
    expect(afterRemote.audience).toBeNull();
    expect(afterRemote.responseMode).toBe("free");

    // Switching to another discussion resets cleanly.
    const switched = reconcileComposerRoomState(afterRemote, {
      runKey: "env-1:run-2",
      hasDetail: true,
      latest: msgRemotePrivate,
      memberCount: 2,
      inputRuntimeMode: "full-access",
    });
    expect(switched.runKey).toBe("env-1:run-2");
    expect(switched.audience).toEqual([1]);
    expect(switched.runtimeMode).toBe("full-access");
  });

  it("preserves historical private group audience and public/independent main-room semantics", () => {
    // 3-member room with member 2 removed, group [0, 1] with omitted audience, later member 3 added (4 total).
    const historicalGroup = {
      visibility: "group",
      recipients: [0, 1],
      removedMembers: [2],
      automatic: true,
      quotes: [],
      question: "Group sync",
      models: [{ model: "a" }, { model: "b" }, { model: "c" }],
    } as unknown as DiscussionMessage;
    expect(deriveDiscussionComposerDefaults(historicalGroup, 4).audience).toEqual([0, 1]);
    // Same when member 2 is restored (3 total) and audience was omitted: stays group [0, 1].
    expect(deriveDiscussionComposerDefaults(historicalGroup, 3).audience).toEqual([0, 1]);

    // 2-member room with explicit public + audience:[0,1] stays null (Main room).
    const explicitPublic = {
      visibility: "public",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: true,
      quotes: [],
      question: "Public",
      models: [{ model: "a" }, { model: "b" }],
    } as unknown as DiscussionMessage;
    expect(deriveDiscussionComposerDefaults(explicitPublic, 2).audience).toBeNull();

    // Explicit all-member independent message stays Main room (null).
    const allMemberIndependent = {
      visibility: "independent",
      audience: [0, 1],
      recipients: [0, 1],
      automatic: false,
      quotes: [],
      question: "Compare",
      models: [{ model: "a" }, { model: "b" }],
    } as unknown as DiscussionMessage;
    expect(deriveDiscussionComposerDefaults(allMemberIndependent, 2).audience).toBeNull();
  });

  it("derives composer defaults from latest turn after cold start", () => {
    expect(deriveDiscussionComposerDefaults(undefined)).toEqual({
      audience: null,
      responseMode: "free",
      followUps: 3,
      autoSummarize: false,
      includeHistory: false,
      t3Tools: false,
    });

    const latestIndependent = {
      visibility: "independent",
      recipients: [0, 1],
      automatic: false,
      includeHistory: true,
      quotes: [],
      question: "Compare",
      models: [],
    } as unknown as DiscussionMessage;
    expect(deriveDiscussionComposerDefaults(latestIndependent)).toEqual({
      audience: null,
      responseMode: "independent",
      followUps: 3,
      autoSummarize: false,
      includeHistory: true,
      t3Tools: false,
    });

    const latestPrivate = {
      visibility: "single",
      recipients: [1],
      audience: [1],
      automatic: false,
      followUps: 6,
      autoSummarize: true,
      t3Tools: true,
      quotes: [],
      question: "Side question",
      models: [],
    } as unknown as DiscussionMessage;
    expect(deriveDiscussionComposerDefaults(latestPrivate)).toEqual({
      audience: [1],
      responseMode: "normal",
      followUps: 6,
      autoSummarize: true,
      includeHistory: false,
      t3Tools: true,
    });
  });

  it("filters pending requests per turn on reused member threads", () => {
    const approvals = [
      { requestId: "req-turn-1" },
      { requestId: "req-turn-2" },
      { requestId: "req-unmapped" },
    ] as unknown as ReadonlyArray<ThreadPendingApproval>;
    const userInputs = [
      { requestId: "ask-turn-2" },
    ] as unknown as ReadonlyArray<ThreadPendingUserInput>;
    const turnItems = [
      { type: "approval_request", requestId: "req-turn-1", runId: "turn-1" },
      { type: "approval_request", requestId: "req-turn-2", runId: "turn-2" },
      { type: "user_input_request", requestId: "ask-turn-2", runId: "turn-2" },
    ] as unknown as ReadonlyArray<ThreadStructureTurnItem>;

    const historical = filterPendingRequestsForTurn({
      approvals,
      userInputs,
      turnItems,
      turnId: "turn-1",
      isLatestTurnForThread: false,
    });
    expect(historical.approvals.map((a) => a.requestId)).toEqual(["req-turn-1"]);
    expect(historical.userInputs).toEqual([]);

    const latest = filterPendingRequestsForTurn({
      approvals,
      userInputs,
      turnItems,
      turnId: "turn-2",
      isLatestTurnForThread: true,
    });
    expect(latest.approvals.map((a) => a.requestId)).toEqual(["req-turn-2", "req-unmapped"]);
    expect(latest.userInputs.map((u) => u.requestId)).toEqual(["ask-turn-2"]);

    const envId = EnvironmentId.make("env-1");
    const timeline = [
      {
        turn: 0,
        replies: [
          {
            name: "reply-0-0-0",
            member: 0,
            step: { threadId: "t-shared", status: "completed" },
          },
        ],
      },
      {
        turn: 1,
        replies: [
          {
            name: "reply-1-0-0",
            member: 0,
            step: { threadId: "t-shared", status: "running" },
          },
        ],
      },
    ] as unknown as DiscussionTimeline;
    expect(latestReplyKeyByThread(timeline, envId).get("env-1:t-shared")).toBe("reply-1-0-0");
  });

  it("expands restartContinuationOfRunId chains for live items and pending requests", () => {
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const run3 = RunId.make("run-3");
    const runOther = RunId.make("run-other");
    const runs = [
      { id: run1 },
      { id: run2, restartContinuationOfRunId: run1 },
      { id: run3, restartContinuationOfRunId: run2 },
      { id: runOther },
    ] as ReadonlyArray<Pick<OrchestrationV2Run, "id" | "restartContinuationOfRunId">>;

    const expanded = expandRestartContinuationRunIds("run-1", runs);
    expect([...expanded].sort()).toEqual(["run-1", "run-2", "run-3"]);

    const rows = [
      { item: { threadId: "t1", runId: "run-1", type: "assistant_message" } },
      { item: { threadId: "t1", runId: "run-3", type: "assistant_message" } },
      { item: { threadId: "t1", runId: "run-other", type: "assistant_message" } },
      { item: { threadId: "t1", runId: "run-2", type: "user_message" } },
    ];
    expect(discussionContinuationTurnItems(rows, "t1", expanded).map((r) => r.item.runId)).toEqual([
      "run-1",
      "run-3",
    ]);

    const approvals = [
      { requestId: RuntimeRequestId.make("req-continued") },
      { requestId: RuntimeRequestId.make("req-other") },
    ] as unknown as ReadonlyArray<ThreadPendingApproval>;
    const nodes = [
      { id: NodeId.make("node-3"), runId: run3 },
      { id: NodeId.make("node-other"), runId: runOther },
    ] as ReadonlyArray<Pick<OrchestrationV2ExecutionNode, "id" | "runId">>;
    const runtimeRequests = [
      { id: RuntimeRequestId.make("req-continued"), nodeId: NodeId.make("node-3") },
      { id: RuntimeRequestId.make("req-other"), nodeId: NodeId.make("node-other") },
    ] as ReadonlyArray<Pick<OrchestrationV2RuntimeRequest, "id" | "nodeId">>;

    const filtered = filterPendingRequestsForTurn({
      approvals,
      userInputs: [],
      turnItems: [
        // Whitespace/null turnItem runId must NEVER clobber a known node.runId.
        {
          type: "approval_request",
          requestId: RuntimeRequestId.make("req-continued"),
          runId: "   " as unknown as RunId,
        } as unknown as ThreadStructureTurnItem,
      ],
      runs,
      runtimeRequests,
      nodes,
      turnId: "run-1",
      isLatestTurnForThread: false,
    });
    expect(filtered.approvals.map((item) => item.requestId)).toEqual(["req-continued"]);
  });

  it("strictly filters picker models and synthesizes retired locked model fallback", () => {
    const claudeA = ProviderInstanceId.make("claude-a");
    const claudeB = ProviderInstanceId.make("claude-b");
    const models = [
      { key: "claude-a:opus", selection: { instanceId: claudeA, model: "opus" }, isHidden: false },
      {
        key: "claude-a:legacy",
        selection: { instanceId: claudeA, model: "legacy" },
        isHidden: true,
      },
      {
        key: "claude-a:other-hidden",
        selection: { instanceId: claudeA, model: "other-hidden" },
        isHidden: true,
      },
      { key: "claude-b:opus", selection: { instanceId: claudeB, model: "opus" }, isHidden: false },
    ] as unknown as ReadonlyArray<ModelOption>;

    expect(
      filterDiscussionPickerModels(models, claudeA, true, {
        instanceId: claudeA,
        model: "legacy",
      }).map((item) => item.key),
    ).toEqual(["claude-a:opus", "claude-a:legacy"]);
    expect(filterDiscussionPickerModels(models, claudeA, false).map((item) => item.key)).toEqual([
      "claude-a:opus",
      "claude-b:opus",
    ]);

    // Retired/removed model on strictly-locked instance synthesizes a fallback entry.
    const withRetiredFallback = ensureLockedSelectedModelOption({
      models: filterDiscussionPickerModels(models, claudeA, true, {
        instanceId: claudeA,
        model: "retired-v1",
      }),
      config: null,
      lockedProviderInstanceId: claudeA,
      strictInstanceLock: true,
      selectedModel: { instanceId: claudeA, model: "retired-v1" },
    });
    expect(withRetiredFallback.map((item) => item.key)).toEqual([
      "claude-a:opus",
      "claude-a:retired-v1",
    ]);
    expect(withRetiredFallback[1]?.isRetired).toBe(true);
    expect(withRetiredFallback[1]?.selection.instanceId).toBe(claudeA);
  });

  it("resolves Home project scope filters via exact projectRefs and preserves empty filters", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const alphaRepo = {
      canonicalKey: "github.com/org/alpha",
      locator: "github.com/org/alpha",
      displayName: "org/alpha",
      provider: "github",
      owner: "org",
      name: "alpha",
    };
    const projects = [
      {
        environmentId: envA,
        id: ProjectId.make("proj-1"),
        title: "Alpha",
        workspaceRoot: "/repo/alpha",
        repositoryIdentity: alphaRepo,
      },
      {
        environmentId: envB,
        id: ProjectId.make("proj-1b"),
        title: "Alpha",
        workspaceRoot: "/repo/alpha",
        repositoryIdentity: alphaRepo,
      },
      {
        environmentId: envB,
        id: ProjectId.make("proj-2"),
        title: "Beta",
        workspaceRoot: "/repo/beta",
        repositoryIdentity: {
          canonicalKey: "github.com/org/beta",
          locator: "github.com/org/beta",
          displayName: "org/beta",
          provider: "github",
          owner: "org",
          name: "beta",
        },
      },
    ] as unknown as ReadonlyArray<EnvironmentProject>;

    expect(
      resolveFilteredProjectKeys({
        projects,
        selectedEnvironmentId: null,
        selectedProjectKey: null,
        projectGroupingMode: "repository",
        resolve: mSource,
      }),
    ).toBeNull();

    const scopes = buildHomeProjectScopes(
      { projects, environmentId: null, projectGroupingMode: "repository" },
      mSource,
    );
    const alphaScope = scopes.find((scope) =>
      scope.projectRefs.some((ref) => ref.projectId === ProjectId.make("proj-1")),
    );
    expect(alphaScope).toBeDefined();

    // Selecting the repository scope across all environments includes both checkouts.
    const matchedRepo = resolveFilteredProjectKeys({
      projects,
      selectedEnvironmentId: null,
      selectedProjectKey: alphaScope!.key,
      projectGroupingMode: "repository",
      resolve: mSource,
    });
    expect([...(matchedRepo ?? [])].sort()).toEqual(["env-a:proj-1", "env-b:proj-1b"]);

    // Narrowing to envA keeps only env-a's checkout.
    const matchedEnvRepo = resolveFilteredProjectKeys({
      projects,
      selectedEnvironmentId: envA,
      selectedProjectKey: alphaScope!.key,
      projectGroupingMode: "repository",
      resolve: mSource,
    });
    expect([...(matchedEnvRepo ?? [])]).toEqual(["env-a:proj-1"]);

    // Missing scope returns empty Set (never null), so callers never fall back to all environments.
    const missing = resolveFilteredProjectKeys({
      projects,
      selectedEnvironmentId: envA,
      selectedProjectKey: "repo:github.com/org/nonexistent",
      projectGroupingMode: "repository",
      resolve: mSource,
    });
    expect(missing).not.toBeNull();
    expect(missing?.size).toBe(0);
  });

  it("intersects member runtime modes and enforces managed policy ceiling", () => {
    const instA = ProviderInstanceId.make("prov-a");
    const instB = ProviderInstanceId.make("prov-b");
    const serverConfig = {
      providers: [
        {
          instanceId: instA,
          supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
        },
        {
          instanceId: instB,
          supportedRuntimeModes: ["approval-required", "auto-accept-edits"],
        },
      ],
      managedPolicy: {
        organization: "Acme",
        limits: {
          maxRuntimeMode: "approval-required",
        },
      },
    } as unknown as ServerConfig;

    const state = resolveDiscussionRuntimeModeState({
      requestedMode: "full-access",
      selections: [{ instanceId: instA }, { instanceId: instB }],
      serverConfig,
      resolve: mSource,
    });

    expect(state.choices.map((c) => c.mode)).toEqual(["approval-required", "auto-accept-edits"]);
    expect(state.choices[0]?.disabledReason).toBeUndefined();
    expect(state.choices[1]?.disabledReason).toBeDefined();
    expect(state.effectiveMode).toBe("approval-required");
    expect(state.denialReason).toBeNull();

    expect(sharedRuntimeModeLimitsInstance([{ instanceId: instA }, { instanceId: instA }])).toBe(
      instA,
    );
    expect(
      sharedRuntimeModeLimitsInstance([{ instanceId: instA }, { instanceId: instB }]),
    ).toBeUndefined();

    // Disjoint member runtime modes must block send instead of silently falling back.
    const disjointConfig = {
      providers: [
        { instanceId: instA, supportedRuntimeModes: ["full-access"] },
        { instanceId: instB, supportedRuntimeModes: ["approval-required"] },
      ],
    } as unknown as ServerConfig;
    const disjoint = resolveDiscussionRuntimeModeState({
      requestedMode: "approval-required",
      selections: [{ instanceId: instA }, { instanceId: instB }],
      serverConfig: disjointConfig,
      resolve: mSource,
    });
    expect(disjoint.choices).toEqual([]);
    expect(disjoint.denialReason).not.toBeNull();

    // Single-instance directory limits loading or error must block send cleanly.
    const loadingLimits = resolveDiscussionRuntimeModeState({
      requestedMode: "approval-required",
      selections: [{ instanceId: instA }],
      serverConfig,
      providerLimitsState: { status: "loading" },
      resolve: mSource,
    });
    expect(loadingLimits.denialReason).not.toBeNull();

    const erroredLimits = resolveDiscussionRuntimeModeState({
      requestedMode: "approval-required",
      selections: [{ instanceId: instA }],
      serverConfig,
      providerLimitsState: { status: "error", error: "RPC offline" },
      resolve: mSource,
    });
    expect(erroredLimits.denialReason).toBe("RPC offline");

    // Actual recipients govern normal/single-pass sends; open-floor follow-ups include all eligible.
    const targetSelections = [{ instanceId: instA }, { instanceId: instB }];
    expect(
      resolveRuntimeModeTargetSelections({
        responseMode: "normal",
        followUps: 0,
        recipients: [0],
        activeEligible: [0, 1],
        selections: targetSelections,
      }),
    ).toEqual([{ instanceId: instA }]);
    expect(
      resolveRuntimeModeTargetSelections({
        responseMode: "free",
        followUps: 3,
        recipients: [0],
        activeEligible: [0, 1],
        selections: targetSelections,
      }),
    ).toEqual(targetSelections);
  });

  it("clears model picker sessions only when sessionId or ownerKey matches", () => {
    const session = {
      sessionId: "sess-1",
      ownerKey: "run:env-1:run-1",
    } as unknown as DiscussionModelPickerSession;

    expect(clearPickerSessionIfMatch(session, "sess-other")).toBe(session);
    expect(clearPickerSessionIfMatch(session, "sess-1")).toBeNull();
    expect(clearPickerSessionForOwner(session, "run:env-1:run-other")).toBe(session);
    expect(clearPickerSessionForOwner(session, "run:env-1:run-1")).toBeNull();
  });

  it("inserts leading @member mentions without duplicating", () => {
    expect(insertMemberMention("", "Claude")).toBe("@Claude ");
    expect(insertMemberMention("check this", "Claude")).toBe("@Claude check this");
    expect(insertMemberMention("@Claude check this", "Claude")).toBe("@Claude check this");
  });

  it("formats effort summary and builds schema-accurate discussion message payloads", () => {
    const selections: ReadonlyArray<ModelSelection> = [
      {
        instanceId: ProviderInstanceId.make("claude"),
        model: "claude-opus-4-6",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
    ];

    expect(formatModelEffortSummary(selections[0]!.options)).toBe("high");
    expect(formatModelEffortSummary(undefined)).toBeNull();
    expect(resolveDiscussionRuntimeMode(undefined, undefined)).toBe("approval-required");

    const openFloor = buildDiscussionMessagePayload({
      question: "Compare architectures",
      audience: null,
      recipients: [0, 1],
      responseMode: "free",
      followUps: 3,
      autoSummarize: true,
      includeHistory: false,
      runtimeMode: "approval-required",
      selections,
    });
    expect(openFloor.message).toEqual({
      visibility: "public",
      recipients: [0, 1],
      automatic: true,
      followUps: 3,
      autoSummarize: true,
      runtimeMode: "approval-required",
      quotes: [],
      question: "Compare architectures",
      models: [
        { model: "claude-opus-4-6", options: [{ id: "reasoningEffort", value: "high" }] },
        { model: "gpt-5.4" },
      ],
    });

    const independent = buildDiscussionMessagePayload({
      question: "Answer independently",
      audience: null,
      recipients: [0, 1],
      responseMode: "independent",
      followUps: 3,
      autoSummarize: true,
      includeHistory: true,
      runtimeMode: "full-access",
      selections,
    });
    expect(independent.routing).toEqual({
      visibility: "independent",
      recipients: [0, 1],
      automatic: false,
      includeHistory: true,
      runtimeMode: "full-access",
      quotes: [],
    });

    expect(
      buildDiscussionMessagePayload({
        question: "Dispatch next step to implementer",
        audience: null,
        recipients: [0],
        responseMode: "normal",
        followUps: 3,
        autoSummarize: false,
        includeHistory: false,
        runtimeMode: "full-access",
        t3Tools: true,
        selections,
      }).routing.t3Tools,
    ).toBe(true);

    // Preserves custom follow-up counts up to 50 and clamps out-of-range values to [1, 50].
    expect(
      buildDiscussionMessagePayload({
        question: "Deep debate",
        audience: null,
        recipients: [0, 1],
        responseMode: "free",
        followUps: 20,
        autoSummarize: false,
        includeHistory: false,
        runtimeMode: "approval-required",
        selections,
      }).routing.followUps,
    ).toBe(20);
    expect(
      buildDiscussionMessagePayload({
        question: "Max debate",
        audience: null,
        recipients: [0, 1],
        responseMode: "free",
        followUps: 99,
        autoSummarize: false,
        includeHistory: false,
        runtimeMode: "approval-required",
        selections,
      }).routing.followUps,
    ).toBe(50);
    expect(
      buildDiscussionMessagePayload({
        question: "Min debate",
        audience: null,
        recipients: [0, 1],
        responseMode: "free",
        followUps: 0,
        autoSummarize: false,
        includeHistory: false,
        runtimeMode: "approval-required",
        selections,
      }).routing.followUps,
    ).toBe(1);
    expect(
      deriveDiscussionComposerDefaults({
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        followUps: 25,
        quotes: [],
        question: "Continue deep debate",
        models: [],
      } as unknown as DiscussionMessage).followUps,
    ).toBe(25);
  });

  it("seeds user input drafts from initialAnswer options", () => {
    const seeded = seedDiscussionUserInputDraft(
      [
        {
          id: "q1",
          options: [
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ],
          initialAnswer: "yes",
        },
      ],
      {},
    );
    expect(seeded.q1?.selectedOptionValues).toEqual(["yes"]);
  });

  it("completes and extracts leading @mentions cleanly without mid-sentence triggers or prefix collisions", () => {
    const members = [
      { name: "Codex" },
      { name: "Claude" },
      { name: "MiniMax Code" },
      { name: "MiniMax Code (2)" },
    ];
    const multiWordOnlyMembers = [{ name: "Codex" }, { name: "MiniMax Code (2)" }];

    // Leading @ query extraction triggers only on leading mentions, never mid-sentence or multiline.
    expect(extractLeadingMentionQuery("@", members)).toBe("");
    expect(extractLeadingMentionQuery("@co", members)).toBe("co");
    expect(extractLeadingMentionQuery("  @Co", members)).toBe("Co");
    expect(extractLeadingMentionQuery("@Claude @co", members)).toBe("co");
    expect(extractLeadingMentionQuery("@MiniMax Code", multiWordOnlyMembers)).toBe("MiniMax Code");
    expect(extractLeadingMentionQuery("foo @co", members)).toBeNull();
    expect(extractLeadingMentionQuery("@Claude foo @co", members)).toBeNull();
    expect(extractLeadingMentionQuery("@Codex check this", members)).toBeNull();
    expect(extractLeadingMentionQuery("@co\nnext line", members)).toBeNull();
    expect(extractLeadingMentionQuery("@nomatch", members)).toBeNull();

    // 1-arg form without members still handles simple leading @tokens and rejects mid-sentence @.
    expect(extractLeadingMentionQuery("@")).toBe("");
    expect(extractLeadingMentionQuery("@co")).toBe("co");
    expect(extractLeadingMentionQuery("foo @co")).toBeNull();
    expect(extractLeadingMentionQuery("@Codex check this")).toBeNull();

    expect(matchesLeadingMentionQuery("MiniMax Code (2)", "MiniMax Code")).toBe(true);
    expect(matchesLeadingMentionQuery("Codex", "co")).toBe(true);
    expect(matchesLeadingMentionQuery("Claude", "co")).toBe(false);

    // Replaces incomplete leading @query cleanly (fixing "@co" -> "@Codex @co").
    expect(completeLeadingMemberMention("@", "Codex")).toBe("@Codex ");
    expect(completeLeadingMemberMention("@co", "Codex")).toBe("@Codex ");
    expect(completeLeadingMemberMention("  @Co", "Codex")).toBe("@Codex ");
    expect(completeLeadingMemberMention("@Claude @co", "Codex", members)).toBe("@Claude @Codex ");
    expect(completeLeadingMemberMention("@Codex @co", "Codex", members)).toBe("@Codex ");

    // Mid-sentence @ and non-matching leading mentions prepend safely without overwriting.
    expect(completeLeadingMemberMention("foo @co", "Codex")).toBe("@Codex foo @co");
    expect(completeLeadingMemberMention("@Claude check this", "Codex")).toBe(
      "@Codex @Claude check this",
    );
    expect(completeLeadingMemberMention("@Codex check this", "Codex")).toBe("@Codex check this");
    expect(completeLeadingMemberMention("", "Codex")).toBe("@Codex ");

    // Multi-word member names with numbered suffixes avoid prefix collisions.
    expect(completeLeadingMemberMention("@MiniMax Code", "MiniMax Code (2)")).toBe(
      "@MiniMax Code (2) ",
    );
    expect(
      completeLeadingMemberMention("@MiniMax Code", "MiniMax Code (2)", multiWordOnlyMembers),
    ).toBe("@MiniMax Code (2) ");
    expect(
      completeLeadingMemberMention("@MiniMax Code (2) check this", "MiniMax Code", members),
    ).toBe("@MiniMax Code @MiniMax Code (2) check this");
    expect(completeLeadingMemberMention("@MiniMax Code (2) check this", "MiniMax Code")).toBe(
      "@MiniMax Code @MiniMax Code (2) check this",
    );
    expect(
      completeLeadingMemberMention("@MiniMax Code (2) check this", "MiniMax Code (2)", members),
    ).toBe("@MiniMax Code (2) check this");
  });

  it("flattens discussion turns into LegendList rows and resolves Independent mode tabs by priority", () => {
    const groupTurn = {
      turn: 0,
      message: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "Discuss architecture",
        models: [],
      },
      replies: [
        {
          name: "reply-0-0-0",
          member: 0,
          step: { status: "completed", result: "Answer from A" },
        },
        {
          name: "reply-0-0-1",
          member: 1,
          step: { status: "completed", result: DISCUSSION_PASS },
        },
        {
          name: "reply-0-1-1",
          member: 1,
          step: { status: "completed", result: "Follow-up from B" },
        },
      ],
    } as unknown as DiscussionTurn;

    const independentTurn = {
      turn: 2,
      message: {
        visibility: "independent",
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Compare independently",
        models: [],
      },
      replies: [
        {
          name: "reply-2-0-0",
          member: 0,
          step: { status: "completed", result: "Answer 0" },
        },
        {
          name: "reply-2-0-1",
          member: 1,
          step: { status: "running" },
        },
        {
          name: "reply-2-0-2",
          member: 2,
          step: { status: "completed", result: "Answer 2" },
        },
      ],
    } as unknown as DiscussionTurn;

    // Priority: pending-approval -> running -> first reply's member.
    expect(
      resolveIndependentTabSelection({
        turn: independentTurn,
        pendingMemberIndices: new Set([2]),
      }),
    ).toBe(2);
    expect(resolveIndependentTabSelection({ turn: independentTurn })).toBe(1);
    const allCompletedIndependent = {
      ...independentTurn,
      replies: independentTurn.replies.map((reply) => ({
        ...reply,
        step: { status: "completed", result: `Done ${reply.member}` },
      })),
    } as unknown as DiscussionTurn;
    expect(resolveIndependentTabSelection({ turn: allCompletedIndependent })).toBe(0);
    expect(
      resolveIndependentTabSelection({
        turn: independentTurn,
        selectedTab: "all",
        pendingMemberIndices: new Set([2]),
      }),
    ).toBe("all");

    // Flattening collapses older automatic public turns by default and expands them via overrides.
    const defaultRows = buildDiscussionFeedRows({
      turns: [groupTurn, independentTurn],
      pendingMembersByTurn: { 2: new Set([2]) },
    });
    expect(defaultRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessCollapsedRowKey(0),
      discussionSummaryRowKey(0),
      discussionPromptRowKey(2),
      discussionReplyRowKey(2, "reply-2-0-2"),
      discussionSummaryRowKey(2),
    ]);
    expect(defaultRows[0]?.kind === "turn-prompt" && defaultRows[0].processCollapsed).toBe(true);
    expect(defaultRows[3]?.kind === "turn-prompt" && defaultRows[3].activeIndependentMember).toBe(
      2,
    );
    expect(defaultRows[4]?.kind === "reply" && defaultRows[4].isLatestTurn).toBe(true);
    expect(findFeedRowIndexByKey(defaultRows, discussionReplyRowKey(2, "reply-2-0-2"))).toBe(4);
    expect(findFeedRowIndexByKey(defaultRows, "reply:99:missing")).toBe(-1);

    // Expanding turn 0 emits process-header -> filtered replies (skipping DISCUSSION_PASS) -> process-footer.
    const expandedRows = buildDiscussionFeedRows({
      turns: [groupTurn, independentTurn],
      processOpenOverrides: new Map([[0, true]]),
      pendingMembersByTurn: { 2: new Set([2]) },
    });
    expect(expandedRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessHeaderRowKey(0),
      discussionReplyRowKey(0, "reply-0-0-0"),
      discussionReplyRowKey(0, "reply-0-1-1"),
      discussionProcessFooterRowKey(0),
      discussionSummaryRowKey(0),
      discussionPromptRowKey(2),
      discussionReplyRowKey(2, "reply-2-0-2"),
      discussionSummaryRowKey(2),
    ]);
    expect(expandedRows[0]?.kind === "turn-prompt" && expandedRows[0].activeIndependentMember).toBe(
      "all",
    );
    expect(expandedRows[0]?.kind === "turn-prompt" && expandedRows[0].processCollapsed).toBe(false);
    expect(expandedRows[3]?.kind === "reply" && expandedRows[3].isLastReplyInTurn).toBe(true);

    // Toggling Independent round to "all" stacks all 3 replies under turn-prompt without process rows.
    const stackedRows = buildDiscussionFeedRows({
      turns: [independentTurn],
      independentTabByTurn: { 2: "all" },
      shouldIncludeSummary: () => false,
    });
    expect(stackedRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(2),
      discussionReplyRowKey(2, "reply-2-0-0"),
      discussionReplyRowKey(2, "reply-2-0-1"),
      discussionReplyRowKey(2, "reply-2-0-2"),
    ]);
  });

  it("handles whole-round process collapse/expand filtering and auto-expands collapsed rounds on jump", () => {
    const members = [{ name: "Codex" }, { name: "Antigravity" }, { name: "MiniMax Code" }];
    const olderTurn = {
      turn: 0,
      message: {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        quotes: [],
        question: "@Antigravity compare caching options",
        models: [],
      },
      replies: [
        { name: "reply-0-0-0", member: 0, step: { status: "completed", result: "Option A" } },
        { name: "reply-0-0-1", member: 1, step: { status: "completed", result: "Option B" } },
        { name: "reply-0-0-2", member: 2, step: { status: "completed", result: "Option C" } },
      ],
    } as unknown as DiscussionTurn;

    const latestCompletedTurn = {
      turn: 1,
      message: {
        visibility: "group",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Narrow down rollout",
        models: [],
      },
      replies: [
        { name: "reply-1-0-0", member: 0, step: { status: "completed", result: "Step 1" } },
        { name: "reply-1-0-1", member: 1, step: { status: "completed", result: "Step 2" } },
      ],
    } as unknown as DiscussionTurn;

    // Older open-floor turn collapses by default; latest completed turn stays expanded with header & footer.
    const initialRows = buildDiscussionFeedRows({
      turns: [olderTurn, latestCompletedTurn],
      members,
      shouldIncludeSummary: () => false,
    });
    expect(initialRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessCollapsedRowKey(0),
      discussionPromptRowKey(1),
      discussionProcessHeaderRowKey(1),
      discussionReplyRowKey(1, "reply-1-0-0"),
      discussionReplyRowKey(1, "reply-1-0-1"),
      discussionProcessFooterRowKey(1),
    ]);
    const collapsedRow = initialRows[1];
    expect(collapsedRow?.kind).toBe("process-collapsed");
    if (collapsedRow?.kind === "process-collapsed") {
      expect(collapsedRow.replyCount).toBe(3);
      expect(collapsedRow.participatingMembers).toEqual([0, 1, 2]);
      expect(collapsedRow.replyChain).toEqual(["Codex", "Antigravity", "MiniMax Code"]);
    }

    // Jumping to a reply inside a collapsed turn requests auto-expansion of that turn (and reply if collapsed).
    const collapsedTargetKey = discussionReplyRowKey(0, "reply-0-0-1");
    expect(
      resolveDiscussionJumpPlan({
        rows: initialRows,
        rowKey: collapsedTargetKey,
        collapsedReplyKeys: new Set([collapsedTargetKey]),
      }),
    ).toEqual({
      targetRowKey: collapsedTargetKey,
      expandProcessTurn: 0,
      expandReplyKey: collapsedTargetKey,
      immediateRowIndex: -1,
    });

    // Jumping to a visible reply in an expanded turn resolves its immediate row index without expanding a process.
    const visibleTargetKey = discussionReplyRowKey(1, "reply-1-0-1");
    expect(
      resolveDiscussionJumpPlan({
        rows: initialRows,
        rowKey: visibleTargetKey,
      }),
    ).toEqual({
      targetRowKey: visibleTargetKey,
      expandProcessTurn: null,
      expandReplyKey: null,
      immediateRowIndex: 5,
    });

    // Manual override can collapse the latest completed turn and expand the older turn.
    const toggledRows = buildDiscussionFeedRows({
      turns: [olderTurn, latestCompletedTurn],
      members,
      processOpenOverrides: new Map([
        [0, true],
        [1, false],
      ]),
      shouldIncludeSummary: () => false,
    });
    expect(toggledRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessHeaderRowKey(0),
      discussionReplyRowKey(0, "reply-0-0-0"),
      discussionReplyRowKey(0, "reply-0-0-1"),
      discussionReplyRowKey(0, "reply-0-0-2"),
      discussionProcessFooterRowKey(0),
      discussionPromptRowKey(1),
      discussionProcessCollapsedRowKey(1),
    ]);

    // Running turns always stay expanded (ignoring a false override) and omit process-footer.
    const runningTurn = {
      ...latestCompletedTurn,
      replies: [
        latestCompletedTurn.replies[0]!,
        { name: "reply-1-0-1", member: 1, step: { status: "running" } },
      ],
    } as unknown as DiscussionTurn;
    const runningRows = buildDiscussionFeedRows({
      turns: [runningTurn],
      members,
      runStatus: "running",
      processOpenOverrides: new Map([[1, false]]),
      shouldIncludeSummary: () => false,
    });
    expect(runningRows.map((row) => row.key)).toEqual([
      discussionPromptRowKey(1),
      discussionProcessHeaderRowKey(1),
      discussionReplyRowKey(1, "reply-1-0-0"),
      discussionReplyRowKey(1, "reply-1-0-1"),
    ]);
    expect(runningRows[1]?.kind === "process-header" && runningRows[1].isTurnRunning).toBe(true);

    // Older non-automatic 4-reply round with 1 DISCUSSION_PASS collapses by default (matching Desktop Web)
    // and filters out the pass reply for count, preview, and expanded rows.
    const fourReplyWithPassTurn = {
      turn: 0,
      message: {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: false,
        quotes: [],
        question: "Review migration plan",
        models: [],
      },
      replies: [
        { name: "reply-0-0-0", member: 0, step: { status: "completed", result: "Plan A" } },
        { name: "reply-0-0-1", member: 1, step: { status: "completed", result: DISCUSSION_PASS } },
        { name: "reply-0-0-2", member: 2, step: { status: "completed", result: "Plan C" } },
        { name: "reply-0-1-0", member: 0, step: { status: "completed", result: "Follow-up A" } },
      ],
    } as unknown as DiscussionTurn;

    const passRoundCollapsed = buildDiscussionFeedRows({
      turns: [fourReplyWithPassTurn, latestCompletedTurn],
      members,
      shouldIncludeSummary: () => false,
    });
    expect(passRoundCollapsed.map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessCollapsedRowKey(0),
      discussionPromptRowKey(1),
      discussionProcessHeaderRowKey(1),
      discussionReplyRowKey(1, "reply-1-0-0"),
      discussionReplyRowKey(1, "reply-1-0-1"),
      discussionProcessFooterRowKey(1),
    ]);
    const passCollapsedRow = passRoundCollapsed[1];
    expect(passCollapsedRow?.kind).toBe("process-collapsed");
    if (passCollapsedRow?.kind === "process-collapsed") {
      expect(passCollapsedRow.replyCount).toBe(3);
      expect(passCollapsedRow.participatingMembers).toEqual([0, 2]);
      expect(passCollapsedRow.replyChain).toEqual(["Codex", "MiniMax Code", "Codex"]);
    }

    const passRoundExpanded = buildDiscussionFeedRows({
      turns: [fourReplyWithPassTurn, latestCompletedTurn],
      members,
      processOpenOverrides: new Map([[0, true]]),
      shouldIncludeSummary: () => false,
    });
    expect(passRoundExpanded.slice(0, 6).map((row) => row.key)).toEqual([
      discussionPromptRowKey(0),
      discussionProcessHeaderRowKey(0),
      discussionReplyRowKey(0, "reply-0-0-0"),
      discussionReplyRowKey(0, "reply-0-0-2"),
      discussionReplyRowKey(0, "reply-0-1-0"),
      discussionProcessFooterRowKey(0),
    ]);
  });

  it("deduplicates 3-AI x 3-pass replies into 3 unique round jump chips with pending -> running -> first priority", () => {
    const turn = {
      turn: 4,
      message: {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        followUps: 6,
        quotes: [],
        question: "Deep debate",
        models: [],
      },
      replies: [
        // Pass 0
        { name: "reply-4-0-0", member: 0, step: { status: "completed", result: "A0" } },
        { name: "reply-4-0-1", member: 1, step: { status: "completed", result: "B0" } },
        { name: "reply-4-0-2", member: 2, step: { status: "completed", result: "C0" } },
        // Pass 1
        { name: "reply-4-1-0", member: 0, step: { status: "completed", result: "A1" } },
        { name: "reply-4-1-1", member: 1, step: { status: "running" } },
        { name: "reply-4-1-2", member: 2, step: { status: "completed", result: "C1" } },
        // Pass 2
        { name: "reply-4-2-0", member: 0, step: { status: "completed", result: "A2" } },
        { name: "reply-4-2-1", member: 1, step: { status: "completed", result: "B2" } },
        { name: "reply-4-2-2", member: 2, step: { status: "running" } },
      ],
    } as unknown as DiscussionTurn;

    const items = buildRoundMemberJumpItems(turn, new Set([2]));
    expect(items).toEqual([
      {
        member: 0,
        rowKey: discussionReplyRowKey(4, "reply-4-0-0"),
        replyName: "reply-4-0-0",
        status: "completed",
        hasPendingApproval: false,
        isRunning: false,
        replyCount: 3,
      },
      {
        member: 1,
        rowKey: discussionReplyRowKey(4, "reply-4-1-1"),
        replyName: "reply-4-1-1",
        status: "running",
        hasPendingApproval: false,
        isRunning: true,
        replyCount: 3,
      },
      {
        member: 2,
        rowKey: discussionReplyRowKey(4, "reply-4-2-2"),
        replyName: "reply-4-2-2",
        status: "pending-approval",
        hasPendingApproval: true,
        isRunning: true,
        replyCount: 3,
      },
    ]);

    // Exact pendingReplyNames override targets the exact pass holding the approval.
    const targeted = buildRoundMemberJumpItems(turn, new Set([0]), new Set(["reply-4-2-0"]));
    expect(targeted[0]?.rowKey).toBe(discussionReplyRowKey(4, "reply-4-2-0"));
    expect(targeted[0]?.status).toBe("pending-approval");
  });

  it("validates saved discussion lineups against available options and falls back from project to environment scope", () => {
    const envId = EnvironmentId.make("env-1");
    const projA = ProjectId.make("proj-a");
    const projB = ProjectId.make("proj-b");
    const codexId = ProviderInstanceId.make("codex");
    const claudeId = ProviderInstanceId.make("claude");
    const retiredId = ProviderInstanceId.make("old");

    const availableOptions = [
      {
        key: "codex:gpt-5.4",
        slug: "gpt-5.4",
        providerDriver: "codex",
        capabilities: null,
        selection: { instanceId: codexId, model: "gpt-5.4" },
      },
      {
        key: "claude:claude-opus-4-6",
        slug: "claude-opus-4-6",
        providerDriver: "claudeAgent",
        capabilities: null,
        selection: { instanceId: claudeId, model: "claude-opus-4-6" },
      },
      {
        key: "old:retired-1",
        slug: "retired-1",
        providerDriver: "custom",
        isRetired: true,
        capabilities: null,
        selection: { instanceId: retiredId, model: "retired-1" },
      },
    ] as unknown as ReadonlyArray<ModelOption>;

    // Drops retired models and returns null if fewer than 2 valid models remain.
    expect(
      validateSavedDiscussionLineup(
        {
          selections: [
            { instanceId: codexId, model: "gpt-5.4" },
            { instanceId: retiredId, model: "retired-1" },
          ],
          summaryModel: null,
        },
        availableOptions,
      ),
    ).toBeNull();

    // Keeps valid >=2 lineup and clears an unavailable summaryModel back to null.
    const validated = validateSavedDiscussionLineup(
      {
        selections: [
          {
            instanceId: codexId,
            model: "gpt-5.4",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
          { instanceId: claudeId, model: "claude-opus-4-6" },
          { instanceId: retiredId, model: "retired-1" },
        ],
        summaryModel: { instanceId: retiredId, model: "retired-1" },
      },
      availableOptions,
    );
    expect(validated).toEqual({
      selections: [
        {
          instanceId: codexId,
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
        { instanceId: claudeId, model: "claude-opus-4-6" },
      ],
      summaryModel: null,
    });

    // Resolves project scope first and falls back to environment scope on a different project.
    const store = {
      [`${envId}:${projA}`]: {
        selections: [
          { instanceId: claudeId, model: "claude-opus-4-6" },
          { instanceId: claudeId, model: "claude-opus-4-6" },
        ],
        summaryModel: { instanceId: codexId, model: "gpt-5.4" },
      },
      [envId]: {
        selections: [
          { instanceId: codexId, model: "gpt-5.4" },
          { instanceId: claudeId, model: "claude-opus-4-6" },
        ],
        summaryModel: null,
      },
    };
    expect(
      resolveSavedDiscussionLineupFromStore({
        byScope: store,
        environmentId: envId,
        projectId: projA,
        availableOptions,
      }),
    ).toEqual(store[`${envId}:${projA}`]);
    expect(
      resolveSavedDiscussionLineupFromStore({
        byScope: store,
        environmentId: envId,
        projectId: projB,
        availableOptions,
      }),
    ).toEqual(store[envId]);
  });
});

describe("extractMemberActivities and formatMemberActivityLabel", () => {
  const threadId = ThreadId.make("thread-member-1");
  const otherThreadId = ThreadId.make("thread-member-2");
  const run1 = RunId.make("run-1");
  const run2 = RunId.make("run-2");
  const unrelatedRun = RunId.make("run-other");
  const at = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");

  function projectedRow(
    item: OrchestrationV2TurnItem,
    position: number,
  ): OrchestrationV2ProjectedTurnItem {
    return {
      position,
      visibility: "local",
      sourceThreadId: item.threadId,
      sourceItemId: item.id,
      item,
    };
  }

  function baseItem(id: string, itemRunId: RunId, ordinal: number, itemThreadId = threadId) {
    return {
      id: TurnItemId.make(id),
      threadId: itemThreadId,
      runId: itemRunId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
  }

  it("preserves chronological reasoning, tool calls, and errors across restart continuations while excluding messages", () => {
    const rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [
      projectedRow(
        {
          ...baseItem("user-1", run1, 1),
          type: "user_message",
          messageId: MessageId.make("msg-u1"),
          createdBy: "user",
          creationSource: "mobile",
          inputIntent: "turn_start",
          text: "Inspect parser",
          attachments: [],
        },
        0,
      ),
      projectedRow(
        {
          ...baseItem("reason-1", run1, 2),
          type: "reasoning",
          text: "Checking the discussion parser first.\nLooking for edge cases.",
          streaming: false,
        },
        1,
      ),
      projectedRow(
        {
          ...baseItem("cmd-1", run1, 3),
          type: "command_execution",
          input: "git status /repo/worktrees/discussion-1/src/index.ts",
          output: "",
          outputOmitted: true,
        },
        2,
      ),
      projectedRow(
        {
          ...baseItem("reason-omitted", run2, 4),
          type: "reasoning",
          text: "",
          textOmitted: true,
          streaming: false,
        },
        3,
      ),
      projectedRow(
        {
          ...baseItem("err-1", run2, 5),
          type: "error",
          status: "failed",
          failure: {
            class: "provider_error",
            code: "boom",
            message: "Tool runner timed out",
            retryable: true,
          },
        },
        4,
      ),
      projectedRow(
        {
          ...baseItem("assistant-1", run2, 6),
          type: "assistant_message",
          messageId: MessageId.make("msg-a1"),
          text: "Final reply text",
          streaming: false,
        },
        5,
      ),
      projectedRow(
        {
          ...baseItem("other-turn-reason", unrelatedRun, 7),
          type: "reasoning",
          text: "Should be filtered out",
          streaming: false,
        },
        6,
      ),
      projectedRow(
        {
          ...baseItem("other-thread-reason", run1, 8, otherThreadId),
          type: "reasoning",
          text: "Different thread",
          streaming: false,
        },
        7,
      ),
    ];

    const turnIds = expandRestartContinuationRunIds(run1, [
      { id: run1 },
      { id: run2, restartContinuationOfRunId: run1 },
    ]);
    const activities = extractMemberActivities({
      rows,
      threadId,
      turnId: run1,
      turnIds,
      resolve: mSource,
    });

    expect(activities.map((activity) => activity.projectedItem.item.id)).toEqual([
      TurnItemId.make("reason-1"),
      TurnItemId.make("cmd-1"),
      TurnItemId.make("reason-omitted"),
      TurnItemId.make("err-1"),
    ]);

    const [inlineReasoning, commandActivity, omittedReasoning] = activities;
    expect(inlineReasoning?.canExpand).toBe(true);
    expect(inlineReasoning?.fetchesDetail).toBe(false);
    expect(formatMemberActivityLabel(inlineReasoning!, false, undefined, mSource)).toBe(
      "Checking the discussion parser first. Looking for edge cases.",
    );
    expect(formatMemberActivityLabel(inlineReasoning!, true, undefined, mSource)).toBe("Thought");

    expect(commandActivity?.canExpand).toBe(true);
    expect(commandActivity?.fetchesDetail).toBe(true);
    expect(
      formatMemberActivityLabel(commandActivity!, false, "/repo/worktrees/discussion-1", mSource),
    ).toBe("git status src/index.ts");

    expect(omittedReasoning?.canExpand).toBe(true);
    expect(omittedReasoning?.fetchesDetail).toBe(true);
    expect(formatMemberActivityLabel(omittedReasoning!, false, undefined, mSource)).toBe("Thought");
  });

  it("labels an in-progress reasoning item without text yet as Thinking", () => {
    const runningReasoning = projectedRow(
      {
        ...baseItem("reason-live", run1, 1),
        type: "reasoning",
        status: "running",
        completedAt: null,
        text: "",
        streaming: true,
      },
      0,
    );
    const activities = extractMemberActivities({
      rows: [runningReasoning],
      threadId,
      turnId: run1,
      resolve: mSource,
    });
    expect(activities).toHaveLength(1);
    expect(activities[0]?.lifecycleStatus).toBe("inProgress");
    expect(formatMemberActivityLabel(activities[0]!, false, undefined, mSource)).toBe("Thinking");
    expect(formatMemberActivityLabel(activities[0]!, true, undefined, mSource)).toBe("Thinking");
  });
});

describe("discussionMemberColors", () => {
  it("maps 6 deterministic Uniwind pill and adaptive text slots with wrap-around", () => {
    const pillSlots = [0, 1, 2, 3, 4, 5].map(discussionMemberMentionPillClasses);
    const textSlots = [0, 1, 2, 3, 4, 5].map(discussionMemberMentionTextClass);

    expect(new Set(pillSlots).size).toBe(6);
    expect(new Set(textSlots).size).toBe(6);
    for (const classes of [...pillSlots, ...textSlots]) {
      expect(classes).not.toMatch(/\b(?:dark|light):/);
    }

    expect(discussionMemberMentionPillClasses(6)).toBe(pillSlots[0]);
    expect(discussionMemberMentionPillClasses(7)).toBe(pillSlots[1]);
    expect(discussionMemberMentionTextClass(6)).toBe(textSlots[0]);
    expect(discussionMemberMentionTextClass(11)).toBe(textSlots[5]);
    expect(discussionMemberMentionPillClasses(-1)).toBe(pillSlots[5]);
    expect(discussionMemberMentionTextClass(Number.NaN)).toBe(textSlots[0]);
  });

  it("finds member indices case-insensitively with trimming", () => {
    const members = [{ name: "Codex" }, { name: " MiniMax Code " }, { name: "Claude (2)" }];

    expect(findDiscussionMemberIndexByName(members, "codex")).toBe(0);
    expect(findDiscussionMemberIndexByName(members, "  MINIMAX CODE  ")).toBe(1);
    expect(findDiscussionMemberIndexByName(members, "Claude (2)")).toBe(2);
    expect(findDiscussionMemberIndexByName(members, "   ")).toBe(-1);
    expect(findDiscussionMemberIndexByName(members, "Unknown")).toBe(-1);
  });

  it("builds chip linkCustomization for t3-discussion-member hrefs and ignores other URLs", () => {
    const members = [
      { name: "Codex" },
      { name: "MiniMax Code" },
      { name: "Claude" },
      { name: "Gemini" },
      { name: "Cursor" },
      { name: "Grok" },
      { name: "Codex (2)" },
      { name: "   " },
    ];
    const customize = createDiscussionMentionLinkCustomization(members);

    expect(customize("t3-discussion-member:0")).toEqual({
      label: "@Codex",
      chip: { accent: discussionMemberAccent(0), tintsIcon: false },
    });
    expect(customize("t3-discussion-member:1")).toEqual({
      label: "@MiniMax Code",
      chip: { accent: discussionMemberAccent(1), tintsIcon: false },
    });
    expect(customize("t3-discussion-member:6")).toEqual({
      label: "@Codex (2)",
      chip: { accent: discussionMemberAccent(0), tintsIcon: false },
    });

    expect(customize("t3-discussion-member:7")).toBeUndefined();
    expect(customize("t3-discussion-member:99")).toBeUndefined();
    expect(customize("t3-discussion-member:-1")).toBeUndefined();
    expect(customize("https://example.com")).toBeUndefined();
    expect(customize("t3-citation:abc")).toBeUndefined();
  });

  it("intercepts member mention taps without forwarding to external link opener", () => {
    const opened: string[] = [];
    const tappedMembers: number[] = [];

    handleDiscussionMarkdownLinkPress(
      "t3-discussion-member:2",
      (url) => opened.push(url),
      (index) => tappedMembers.push(index),
    );
    handleDiscussionMarkdownLinkPress("t3-discussion-member:99", (url) => opened.push(url));
    handleDiscussionMarkdownLinkPress(
      "https://t3.codes",
      (url) => opened.push(url),
      (index) => tappedMembers.push(index),
    );

    expect(tappedMembers).toEqual([2]);
    expect(opened).toEqual(["https://t3.codes"]);
  });
});

describe("rounds timeline collapsible processes and jump resolution", () => {
  it("resolves collapsible turns, running turns, and default vs overridden expansion states", () => {
    const olderAutomaticTurn = {
      turn: 0,
      message: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "First round",
        models: [],
      },
      replies: [
        { name: "reply-0-0-0", member: 0, step: { status: "completed", result: "Reply A" } },
        { name: "reply-0-0-1", member: 1, step: { status: "completed", result: "Reply B" } },
      ],
    } as unknown as DiscussionTurn;

    const independentTurn = {
      turn: 1,
      message: {
        visibility: "independent",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Independent compare",
        models: [],
      },
      replies: [
        { name: "reply-1-0-0", member: 0, step: { status: "completed", result: "Ind A" } },
        { name: "reply-1-0-1", member: 1, step: { status: "completed", result: "Ind B" } },
      ],
    } as unknown as DiscussionTurn;

    const allPassTurn = {
      turn: 2,
      message: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "All passed",
        models: [],
      },
      replies: [
        { name: "reply-2-0-0", member: 0, step: { status: "completed", result: DISCUSSION_PASS } },
        { name: "reply-2-0-1", member: 1, step: { status: "completed", result: DISCUSSION_PASS } },
      ],
    } as unknown as DiscussionTurn;

    const latestCompletedTurn = {
      turn: 3,
      message: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "Latest finished round",
        models: [],
      },
      replies: [
        { name: "reply-3-0-0", member: 0, step: { status: "completed", result: "Done A" } },
        { name: "reply-3-0-1", member: 1, step: { status: "completed", result: "Done B" } },
      ],
    } as unknown as DiscussionTurn;

    const runningTurn = {
      turn: 4,
      message: {
        visibility: "public",
        recipients: [0, 1],
        automatic: true,
        quotes: [],
        question: "Streaming round",
        models: [],
      },
      replies: [
        { name: "reply-4-0-0", member: 0, step: { status: "running", result: "Thinking..." } },
        { name: "reply-4-0-1", member: 1, step: undefined },
      ],
    } as unknown as DiscussionTurn;

    const initial = resolveDiscussionViewCollapsibleProcesses({
      turns: [olderAutomaticTurn, independentTurn, allPassTurn, latestCompletedTurn, runningTurn],
      latestAllTurn: 4,
      runEnded: false,
      runStatus: "running",
    });

    expect(initial.collapsibleTurnNumbers).toEqual([0, 3]);
    expect(initial.expandedTurnNumbers).toEqual([]);
    expect(initial.hasExpandedProcesses).toBe(false);
    expect([...initial.runningTurnNumbers]).toEqual([4]);

    const whenLatestFinished = resolveDiscussionViewCollapsibleProcesses({
      turns: [olderAutomaticTurn, independentTurn, allPassTurn, latestCompletedTurn],
      latestAllTurn: 3,
      runEnded: false,
      runStatus: "waiting",
    });
    expect(whenLatestFinished.collapsibleTurnNumbers).toEqual([0, 3]);
    expect(whenLatestFinished.expandedTurnNumbers).toEqual([3]);
    expect(whenLatestFinished.hasExpandedProcesses).toBe(true);

    const collapsedOverrides = buildDiscussionProcessToggleOverrides({
      previousScopeKey: "",
      previousOverrides: new Map(),
      targetScopeKey: "env-1:run-1:public",
      collapsibleTurnNumbers: whenLatestFinished.collapsibleTurnNumbers,
      expanded: false,
    });
    expect(collapsedOverrides).toEqual({
      scopeKey: "env-1:run-1:public",
      overrides: new Map([
        [0, false],
        [3, false],
      ]),
    });

    const afterCollapseAll = resolveDiscussionViewCollapsibleProcesses({
      turns: [olderAutomaticTurn, independentTurn, allPassTurn, latestCompletedTurn],
      latestAllTurn: 3,
      runEnded: false,
      runStatus: "waiting",
      processOpenOverrides: collapsedOverrides!.overrides,
    });
    expect(afterCollapseAll.expandedTurnNumbers).toEqual([]);
    expect(afterCollapseAll.hasExpandedProcesses).toBe(false);

    // Repeating Collapse all in the same scope is a no-op.
    expect(
      buildDiscussionProcessToggleOverrides({
        previousScopeKey: collapsedOverrides!.scopeKey,
        previousOverrides: collapsedOverrides!.overrides,
        targetScopeKey: "env-1:run-1:public",
        collapsibleTurnNumbers: whenLatestFinished.collapsibleTurnNumbers,
        expanded: false,
      }),
    ).toBeNull();

    // Expanding all flips every collapsible turn open.
    const expandedOverrides = buildDiscussionProcessToggleOverrides({
      previousScopeKey: collapsedOverrides!.scopeKey,
      previousOverrides: collapsedOverrides!.overrides,
      targetScopeKey: "env-1:run-1:public",
      collapsibleTurnNumbers: whenLatestFinished.collapsibleTurnNumbers,
      expanded: true,
    });
    expect(expandedOverrides).toEqual({
      scopeKey: "env-1:run-1:public",
      overrides: new Map([
        [0, true],
        [3, true],
      ]),
    });

    // Switching scopes drops stale overrides from the previous channel.
    const switchedScope = buildDiscussionProcessToggleOverrides({
      previousScopeKey: "env-1:run-1:public",
      previousOverrides: new Map([
        [0, false],
        [3, false],
      ]),
      targetScopeKey: "env-1:run-1:0,1",
      collapsibleTurnNumbers: [5],
      expanded: false,
    });
    expect(switchedScope).toEqual({
      scopeKey: "env-1:run-1:0,1",
      overrides: new Map([[5, false]]),
    });

    // Empty collapsible turns never emit an override map.
    expect(
      buildDiscussionProcessToggleOverrides({
        previousScopeKey: "env-1:run-1:public",
        previousOverrides: new Map(),
        targetScopeKey: "env-1:run-1:public",
        collapsibleTurnNumbers: [],
        expanded: false,
      }),
    ).toBeNull();
  });

  it("resolves turn jump targets to summary when present and falls back to prompt otherwise", () => {
    const rows = [
      { key: discussionPromptRowKey(0) },
      { key: discussionSummaryRowKey(0) },
      { key: discussionPromptRowKey(1) },
    ];

    expect(resolveDiscussionTurnJumpRowKey({ rows, turn: 0 })).toBe(discussionPromptRowKey(0));
    expect(resolveDiscussionTurnJumpRowKey({ rows, turn: 0, target: "prompt" })).toBe(
      discussionPromptRowKey(0),
    );
    expect(resolveDiscussionTurnJumpRowKey({ rows, turn: 0, target: "summary" })).toBe(
      discussionSummaryRowKey(0),
    );
    expect(resolveDiscussionTurnJumpRowKey({ rows, turn: 1, target: "summary" })).toBe(
      discussionPromptRowKey(1),
    );
  });

  it("attaches reviewTarget only for Main room messages and strips it in private channels", () => {
    const targetThread = ThreadId.make("impl-thread-1");
    const selection: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    };

    const publicPayload = buildDiscussionMessagePayload({
      question: "Review these changes",
      audience: null,
      recipients: [0, 1],
      responseMode: "free",
      followUps: 2,
      autoSummarize: false,
      includeHistory: false,
      runtimeMode: "approval-required",
      selections: [selection, selection],
      reviewTarget: { threadId: targetThread },
    });
    expect(publicPayload.message.reviewTarget).toEqual({ threadId: targetThread });

    const privatePayload = buildDiscussionMessagePayload({
      question: "Side note",
      audience: [0],
      recipients: [0],
      responseMode: "normal",
      followUps: 2,
      autoSummarize: false,
      includeHistory: false,
      runtimeMode: "approval-required",
      selections: [selection, selection],
      reviewTarget: { threadId: targetThread },
    });
    expect(privatePayload.message.reviewTarget).toBeUndefined();
  });

  it("inherits project default runtimeMode clamped by managedPolicy and provider capabilities", () => {
    const agyId = ProviderInstanceId.make("agy");
    const restrictedId = ProviderInstanceId.make("restricted");
    const serverConfig = {
      providers: [
        {
          instanceId: agyId,
          driver: "antigravity",
          supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
        },
        {
          instanceId: restrictedId,
          driver: "codex",
          supportedRuntimeModes: ["approval-required", "auto-accept-edits"],
        },
      ],
      managedPolicy: {
        organization: "Acme",
        limits: {
          maxRuntimeMode: "auto",
        },
      },
    } as unknown as ServerConfig;

    expect(
      resolveDiscussionImplementationRuntimeMode({
        defaultRuntimeMode: "full-access",
        serverConfig,
        instanceId: agyId,
      }),
    ).toBe("auto");

    expect(
      resolveDiscussionImplementationRuntimeMode({
        defaultRuntimeMode: "full-access",
        serverConfig,
        instanceId: restrictedId,
      }),
    ).toBe("auto-accept-edits");

    expect(
      resolveDiscussionImplementationRuntimeMode({
        defaultRuntimeMode: "full-access",
        serverConfig: { ...serverConfig, managedPolicy: undefined } as unknown as ServerConfig,
        instanceId: agyId,
      }),
    ).toBe("full-access");
  });

  it("enforces single 32dp top-strip priority, sheet defaults, and review sync summaries", () => {
    const tReady = ThreadId.make("impl-ready");
    const tRunning = ThreadId.make("impl-running");
    const tApproval = ThreadId.make("impl-approval");
    const members = [{ name: "Codex" }, { name: "Antigravity" }, { name: "Claude" }];

    const makeShell = (
      id: ThreadId,
      overrides: Partial<DiscussionImplementationThreadShell> = {},
    ): DiscussionImplementationThreadShell => ({
      id,
      title: `Thread ${id}`,
      branch: `feat/${id}`,
      worktreePath: `/wt/${id}`,
      deletedAt: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      runtime: {
        status: "idle",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("agy"),
        providerName: "Antigravity",
        lastError: null,
      },
      latestRun: { status: "completed" },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...overrides,
    });

    const makeStep = (name: string, result: unknown): WorkflowStep => ({
      name,
      kind: "step",
      status: "completed",
      attempts: 1,
      detail: null,
      threadId: null,
      environmentId: null,
      result: result as WorkflowStep["result"],
      said: null,
      startedAt: "2026-06-01T10:00:00.000Z",
      endedAt: "2026-06-01T10:00:01.000Z",
    });

    const readyLink: DiscussionImplementationLink = {
      threadId: tReady,
      turn: 0,
      label: "Antigravity",
      member: 1,
      linkedAt: "2026-06-01T10:00:00.000Z",
    };
    const runningLink: DiscussionImplementationLink = {
      threadId: tRunning,
      turn: 1,
      label: "Codex",
      member: 0,
      linkedAt: "2026-06-01T10:01:00.000Z",
    };
    const approvalLink: DiscussionImplementationLink = {
      threadId: tApproval,
      turn: 1,
      label: "Claude",
      member: 2,
      linkedAt: "2026-06-01T10:02:00.000Z",
    };

    const threadsById = new Map<ThreadId, DiscussionImplementationThreadShell>([
      [tReady, makeShell(tReady)],
      [
        tRunning,
        makeShell(tRunning, {
          runtime: {
            status: "running",
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
          },
        }),
      ],
      [tApproval, makeShell(tApproval, { hasPendingApprovals: true })],
    ]);

    const allSteps = [
      makeStep(discussionImplStep(0), readyLink),
      makeStep(discussionImplStep(1), runningLink),
      makeStep(discussionImplStep(2), approvalLink),
    ];
    const resolvedAll = resolveDiscussionLinkableImplementations({ steps: allSteps, threadsById });

    // Priority 1: Needs approval beats Private-channel back and Ready/Implementing.
    expect(
      resolveDiscussionTopStrip({
        implementations: resolvedAll.implementations,
        steps: allSteps,
        audience: [0],
        runningBackgroundBranch: { audience: [1] },
      }),
    ).toEqual({ kind: "impl-needs-approval", implementation: resolvedAll.implementations[2] });

    // Priority 2: Private-channel back beats Implementing / Ready when no approval is pending.
    const noApprovalSteps = allSteps.slice(0, 2);
    const resolvedNoApproval = resolveDiscussionLinkableImplementations({
      steps: noApprovalSteps,
      threadsById,
    });
    expect(
      resolveDiscussionTopStrip({
        implementations: resolvedNoApproval.implementations,
        steps: noApprovalSteps,
        audience: [0],
        runningBackgroundBranch: null,
      }),
    ).toEqual({ kind: "private-back" });

    // Priority 3: Main room shows Implementing before Ready.
    expect(
      resolveDiscussionTopStrip({
        implementations: resolvedNoApproval.implementations,
        steps: noApprovalSteps,
        audience: null,
        runningBackgroundBranch: { audience: [1] },
      }),
    ).toEqual({ kind: "impl-running", implementation: resolvedNoApproval.implementations[1] });

    // Ready unreviewed shows in Main room, then returns to 0dp once reviewed.
    const readyOnlySteps = [makeStep(discussionImplStep(0), readyLink)];
    const resolvedReadyOnly = resolveDiscussionLinkableImplementations({
      steps: readyOnlySteps,
      threadsById,
    });
    expect(
      resolveDiscussionTopStrip({
        implementations: resolvedReadyOnly.implementations,
        steps: readyOnlySteps,
        audience: null,
        runningBackgroundBranch: null,
      }),
    ).toEqual({ kind: "impl-ready", implementation: resolvedReadyOnly.implementations[0] });

    const reviewSnapshot: DiscussionReviewSnapshot = {
      threadId: tReady,
      targetOid: "abcdef1234567890abcdef1234567890abcdef12",
      compareBase: "1234567890abcdef1234567890abcdef12345678",
      snapshotRef: null,
      branch: "feat/impl-ready",
      dirty: true,
      memberSync: { "0": "synced", "1": "skipped_dirty", "2": "failed" },
      createdAt: "2026-06-01T10:05:00.000Z",
    };
    const stepsWithReview = [
      ...readyOnlySteps,
      makeStep(discussionReviewStep(1), reviewSnapshot),
      makeStep("reply-1-0-0", "Reviewed"),
    ];
    expect(
      isDiscussionImplementationReviewed(resolvedReadyOnly.implementations[0]!, stepsWithReview),
    ).toBe(true);
    expect(
      resolveDiscussionTopStrip({
        implementations: resolvedReadyOnly.implementations,
        steps: stepsWithReview,
        audience: null,
        runningBackgroundBranch: null,
      }),
    ).toBeNull();

    // Sheet defaults: Guard #3 falls back to "new" when preferredMember has no matching live target.
    const preferredMemberMismatch = resolveDiscussionLinkableImplementations({
      steps: readyOnlySteps,
      threadsById,
      preferredMember: 0,
    });
    expect(
      resolveDiscussionImplementSheetDefaults({
        resolved: preferredMemberMismatch,
        activeMembers: [0, 1, 2],
        preferredMember: 0,
      }),
    ).toEqual({
      mode: "new",
      targetThreadId: tReady,
      selectedMemberIndex: 0,
    });

    // Review sync summary maps numeric memberSync keys back to member names.
    const syncSummary = summarizeDiscussionReviewSync(reviewSnapshot, members);
    expect(syncSummary.kind).toBe("warning");
    expect(syncSummary.shortSha).toBe("abcdef1");
    expect(syncSummary.dirty).toBe(true);
    expect(syncSummary.unsyncedMembers).toEqual([
      { name: "Antigravity", status: "skipped_dirty" },
      { name: "Claude", status: "failed" },
    ]);

    // Label formatting & editable brief truncation <= 6 KB on new, delta-only on continue.
    expect(
      formatDiscussionImplementationLabel(resolvedReadyOnly.implementations[0]!, members, "Impl"),
    ).toBe("Antigravity");
    const longBrief = buildDiscussionImplementDefaultBrief({
      mode: "new",
      summaryMarkdown: "a".repeat(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS + 300),
      newInstruction: "Implement plan.",
      continueInstruction: "Apply feedback.",
    });
    expect(longBrief).toContain("...[truncated]");
    expect(
      buildDiscussionImplementDefaultBrief({
        mode: "continue",
        summaryMarkdown: "Long summary that must not appear on continue",
        newInstruction: "Implement plan.",
        continueInstruction: "Apply feedback.",
      }),
    ).toBe("Apply feedback.");
  });

  it("gates public turns, redacts private titles, verifies authoritative impl sources, and reports zero-synced reviews", () => {
    const envId = EnvironmentId.make("env-1");
    const otherEnvId = EnvironmentId.make("env-2");
    const projectId = ProjectId.make("proj-1");
    const otherProjectId = ProjectId.make("proj-2");
    const threadId = ThreadId.make("thread-impl-1");
    const members = [{ name: "Codex" }, { name: "Claude" }];

    const makeTurn = (
      turn: number,
      visibility: DiscussionMessage["visibility"],
      recipients: ReadonlyArray<number>,
      question: string,
    ): DiscussionTurn =>
      ({
        turn,
        message: {
          visibility,
          recipients,
          automatic: false,
          quotes: [],
          question,
          models: [],
        },
        replies: [],
      }) as unknown as DiscussionTurn;

    const privateOnlyTimeline = [
      makeTurn(0, "single", [0], "Secret private turn 0"),
      makeTurn(1, "independent", [0, 1], "Unshared independent turn"),
      makeTurn(2, "group", [0, 1], "Full-roster group turn"),
    ];
    const noPublicTurns = resolveDiscussionPublicTurns(privateOnlyTimeline, members.length);
    expect(noPublicTurns).toEqual([]);
    expect(selectDiscussionImplementationTargetTurn({ publicTurns: noPublicTurns })).toBeNull();
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private turn 0",
        publicTurns: [],
        fallbackTitle: "Multi-agent discussion",
      }),
    ).toBe("Multi-agent discussion");

    const mixedTimeline = [
      ...privateOnlyTimeline,
      makeTurn(3, "public", [0, 1], "Public architecture decision"),
    ];
    const publicTurns = resolveDiscussionPublicTurns(mixedTimeline, members.length);
    expect(publicTurns.map((item) => item.turn)).toEqual([3]);
    expect(selectDiscussionImplementationTargetTurn({ publicTurns })).toBe(3);
    expect(selectDiscussionImplementationTargetTurn({ publicTurns, requestedTurn: 0 })).toBeNull();
    expect(selectDiscussionImplementationTargetTurn({ publicTurns, requestedTurn: 3 })).toBe(3);
    expect(
      resolveDiscussionPublicTitle({
        mode: "chat",
        runTitle: "Secret private turn 0",
        publicTurns: publicTurns.map((item) => ({
          turn: item.turn,
          question: item.message.question,
        })),
        fallbackTitle: "Multi-agent discussion",
      }),
    ).toBe("Public architecture decision");

    // Authoritative implementation source candidate selection and verification.
    const candidates = selectDiscussionSourceCandidates({
      threadEnvironmentId: envId,
      rememberedSource: {
        environmentId: envId,
        runId: "run-remembered",
        projectId,
        title: "Remembered title",
        linking: true,
      },
      messageSources: [
        {
          environmentId: otherEnvId,
          runId: "run-cross-env",
          title: "Cross env",
          record: {} as never,
        },
        {
          environmentId: envId,
          runId: "run-pasted",
          title: "Pasted discussion",
          record: {} as never,
        },
        {
          environmentId: envId,
          runId: "run-remembered",
          title: "Duplicate remembered",
          record: {} as never,
        },
      ],
    });
    expect(candidates.map((candidate) => candidate.runId)).toEqual([
      "run-remembered",
      "run-pasted",
    ]);

    const makeDetail = (overrides?: {
      readonly project?: string;
      readonly endedAt?: string | null;
      readonly steps?: ReadonlyArray<WorkflowStep>;
    }): WorkflowRunDetail =>
      ({
        run: {
          runId: "run-real",
          workflow: DISCUSSION_WORKFLOW,
          title: "Secret private turn 0",
          status: overrides?.endedAt ? "completed" : "waiting",
          detail: null,
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: overrides?.endedAt ?? null,
          tags: [],
          retired: false,
        },
        discussion: {
          mode: "chat",
          project: overrides?.project ?? String(projectId),
          question: "Secret private turn 0",
          chat: {
            visibility: "single",
            recipients: [0],
            automatic: false,
            quotes: [],
          },
          participants: [
            { name: "Codex", instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            { name: "Claude", instanceId: ProviderInstanceId.make("claude"), model: "claude" },
          ],
        },
        steps: overrides?.steps ?? [],
      }) as unknown as WorkflowRunDetail;

    const pastedCandidate = candidates[1]!;
    // Pasted link with no impl-* step must be rejected (zero false positives).
    expect(
      verifyDiscussionImplementationSource({
        candidate: pastedCandidate,
        threadId,
        threadEnvironmentId: envId,
        threadProjectId: projectId,
        detail: makeDetail({ steps: [] }),
        detailPending: false,
        fallbackTitle: "Discussion",
      }),
    ).toBeNull();

    const implLinkStep: WorkflowStep = {
      name: discussionImplStep(0),
      kind: "step",
      status: "completed",
      attempts: 1,
      detail: null,
      threadId: null,
      environmentId: null,
      result: {
        threadId,
        turn: 1,
        label: "Codex",
        member: 0,
        linkedAt: "2026-06-01T10:01:00.000Z",
      } as unknown as WorkflowStep["result"],
      said: null,
      startedAt: "2026-06-01T10:01:00.000Z",
      endedAt: "2026-06-01T10:01:01.000Z",
    };

    // Project mismatch must be rejected even when an impl-* step exists.
    expect(
      verifyDiscussionImplementationSource({
        candidate: pastedCandidate,
        threadId,
        threadEnvironmentId: envId,
        threadProjectId: otherProjectId,
        detail: makeDetail({ project: String(projectId), steps: [implLinkStep] }),
        detailPending: false,
        fallbackTitle: "Discussion",
      }),
    ).toBeNull();

    // Verified ended discussion redacts private turn 0 title and reports ended + canReopen accurately.
    const publicTurnStep: WorkflowStep = {
      name: discussionMessageStep(1),
      kind: "step",
      status: "completed",
      attempts: 1,
      detail: null,
      threadId: null,
      environmentId: null,
      result: {
        visibility: "public",
        recipients: [0, 1],
        automatic: false,
        quotes: [],
        question: "Ship verified back-link",
        models: [{ model: "gpt-5.4" }, { model: "claude" }],
      } as unknown as WorkflowStep["result"],
      said: null,
      startedAt: "2026-06-01T10:00:10.000Z",
      endedAt: "2026-06-01T10:00:11.000Z",
    };
    expect(
      verifyDiscussionImplementationSource({
        candidate: pastedCandidate,
        threadId,
        threadEnvironmentId: envId,
        threadProjectId: projectId,
        detail: makeDetail({
          endedAt: "2026-06-01T10:10:00.000Z",
          steps: [publicTurnStep, implLinkStep],
        }),
        detailPending: false,
        fallbackTitle: "Discussion",
      }),
    ).toEqual({
      environmentId: envId,
      runId: "run-pasted",
      title: "Ship verified back-link",
      discussionEnded: true,
      discussionPaused: false,
      discussionArchived: false,
      canReopen: true,
      implementerLabel: "Codex",
      verifiedFromDetail: true,
      hasBlockingStageReview: false,
      stageReviewTurn: 1,
      stageReviewSupersededByManualReview: false,
    });

    // In-flight remembered source stays visible while linking/refreshing, and disappears if settled unlinked.
    const rememberedCandidate = candidates[0]!;
    expect(
      verifyDiscussionImplementationSource({
        candidate: rememberedCandidate,
        threadId,
        threadEnvironmentId: envId,
        threadProjectId: projectId,
        detail: makeDetail({ steps: [] }),
        detailPending: false,
        fallbackTitle: "Discussion",
      }),
    ).toEqual({
      environmentId: envId,
      runId: "run-remembered",
      title: "Remembered title",
      discussionEnded: false,
      canReopen: false,
      implementerLabel: null,
      verifiedFromDetail: false,
    });
    expect(
      verifyDiscussionImplementationSource({
        candidate: { ...rememberedCandidate, linking: false },
        threadId,
        threadEnvironmentId: envId,
        threadProjectId: projectId,
        detail: makeDetail({ steps: [] }),
        detailPending: false,
        fallbackTitle: "Discussion",
      }),
    ).toBeNull();

    // Zero-synced review snapshot reports syncedCount === 0 so UI never claims "Synced <sha>".
    const allFailedSnapshot: DiscussionReviewSnapshot = {
      threadId,
      targetOid: "abcdef1234567890abcdef1234567890abcdef12",
      compareBase: "1234567890abcdef1234567890abcdef12345678",
      snapshotRef: null,
      branch: "feat/impl-1",
      dirty: false,
      memberSync: { "0": "failed", "1": "skipped_dirty" },
      createdAt: "2026-06-01T10:05:00.000Z",
    };
    const zeroSynced = summarizeDiscussionReviewSync(allFailedSnapshot, members);
    expect(zeroSynced.kind).toBe("warning");
    expect(zeroSynced.syncedCount).toBe(0);
    expect(zeroSynced.totalMembers).toBe(2);
    expect(zeroSynced.unsyncedMembers).toEqual([
      { name: "Codex", status: "failed" },
      { name: "Claude", status: "skipped_dirty" },
    ]);
  });
});

describe("discussion member memory inheritance UI & dispatch", () => {
  const codexSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  };
  const claudeSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("claude"),
    model: "claude-opus-4-6",
  };
  const agySelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("agy"),
    model: "gemini-2.5-pro",
  };

  it("resolves eligibility throughTurn, enforces customModelSelection guard, and preserves inheritMemberMemory across picker round-trips", () => {
    const discussion: DiscussionInput = {
      project: "proj-1",
      baseRef: "a".repeat(40),
      question: "Design the storage layer",
      mode: "chat",
      chat: {
        visibility: "public",
        recipients: [0, 1, 2],
        automatic: true,
        quotes: [],
      },
      participants: [
        { name: "Codex", instanceId: codexSelection.instanceId, model: codexSelection.model },
        { name: "Claude", instanceId: claudeSelection.instanceId, model: claudeSelection.model },
        { name: "Antigravity", instanceId: agySelection.instanceId, model: agySelection.model },
      ],
    };

    const steps: WorkflowStep[] = [
      {
        name: discussionReplyStep(0, 0, 0),
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: "member-thread-0",
        turnId: "run-0",
        environmentId: null,
        result: "Agreed on SQLite.",
        said: null,
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:10.000Z",
      },
      // Member 1 failed on public turn 0 -> ineligible through turn 0.
      {
        name: discussionReplyStep(0, 0, 1),
        kind: "agent",
        status: "failed",
        attempts: 1,
        detail: "timeout",
        threadId: "member-thread-1",
        turnId: "run-1",
        environmentId: null,
        result: null,
        said: null,
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:10.000Z",
      },
      // Private side chat turn 1 completed by member 1 -> must NOT make member 1 eligible!
      {
        name: discussionMessageStep(1),
        kind: "step",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: null,
        environmentId: null,
        result: {
          visibility: "single",
          audience: [1],
          recipients: [1],
          automatic: false,
          quotes: [],
          question: "Private note",
          models: [{ model: "gpt-5.4" }, { model: "claude-opus-4-6" }, { model: "gemini-2.5-pro" }],
        } as unknown as WorkflowStep["result"],
        said: null,
        startedAt: "2026-06-01T10:01:00.000Z",
        endedAt: "2026-06-01T10:01:01.000Z",
      },
      {
        name: discussionReplyStep(1, 0, 1),
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: "member-thread-1-priv",
        turnId: "run-priv",
        environmentId: null,
        result: "Private reply",
        said: null,
        startedAt: "2026-06-01T10:01:02.000Z",
        endedAt: "2026-06-01T10:01:05.000Z",
      },
      // Member 2 completed a public reply on turn 2 -> ineligible through turn 0, eligible through turn 2.
      {
        name: discussionMessageStep(2),
        kind: "step",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: null,
        environmentId: null,
        result: {
          visibility: "public",
          recipients: [2],
          automatic: false,
          quotes: [],
          question: "Public turn 2",
          models: [{ model: "gpt-5.4" }, { model: "claude-opus-4-6" }, { model: "gemini-2.5-pro" }],
        } as unknown as WorkflowStep["result"],
        said: null,
        startedAt: "2026-06-01T10:02:00.000Z",
        endedAt: "2026-06-01T10:02:01.000Z",
      },
      {
        name: discussionReplyStep(2, 0, 2),
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: "member-thread-2",
        turnId: "run-2",
        environmentId: null,
        result: DISCUSSION_PASS,
        said: null,
        startedAt: "2026-06-01T10:02:02.000Z",
        endedAt: "2026-06-01T10:02:04.000Z",
      },
    ];

    const eligibilityTurn0 = resolveDiscussionMemberMemoryEligibility(discussion, steps, {
      throughTurn: 0,
    });
    expect(eligibilityTurn0.get(0)?.eligible).toBe(true);
    expect(eligibilityTurn0.get(1)?.eligible).toBe(false);
    expect(eligibilityTurn0.get(2)?.eligible).toBe(false);

    const eligibilityTurn2 = resolveDiscussionMemberMemoryEligibility(discussion, steps, {
      throughTurn: 2,
    });
    expect(eligibilityTurn2.get(0)?.eligible).toBe(true);
    expect(eligibilityTurn2.get(1)?.eligible).toBe(false);
    expect(eligibilityTurn2.get(2)?.eligible).toBe(true);

    // Default ON when eligible member selected.
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: true,
        eligibility: eligibilityTurn0,
      }),
    ).toEqual({
      selectedMemberIndex: 0,
      eligible: true,
      effectiveInheritMemberMemory: true,
      disabled: false,
      blocksSubmit: false,
      reason: "eligible",
    });

    // Reverse state: user can toggle OFF for a clean fresh thread.
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: false,
        eligibility: eligibilityTurn0,
      }),
    ).toEqual({
      selectedMemberIndex: 0,
      eligible: true,
      effectiveInheritMemberMemory: false,
      disabled: false,
      blocksSubmit: false,
      reason: "eligible",
    });

    // Ineligible member forces switch OFF and disabled.
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 1,
        customModelSelection: null,
        inheritMemberMemory: true,
        eligibility: eligibilityTurn0,
      }),
    ).toEqual({
      selectedMemberIndex: 1,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      blocksSubmit: false,
      reason: "ineligible-member",
    });

    // Guard against stale selectedMemberIndex when customModelSelection !== null.
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: agySelection,
        inheritMemberMemory: true,
        eligibility: eligibilityTurn0,
      }),
    ).toEqual({
      selectedMemberIndex: null,
      eligible: false,
      effectiveInheritMemberMemory: false,
      disabled: true,
      blocksSubmit: false,
      reason: "custom-model",
    });

    // Draft transitions clear selectedMemberIndex on Other model… and preserve inheritMemberMemory.
    const initialDraft = {
      selectedMemberIndex: 0 as number | null,
      customModelSelection: null as ModelSelection | null,
      inheritMemberMemory: false,
      useSwarm: false,
    };
    const afterCustomPick = applyDiscussionImplementCustomModelSelection(
      initialDraft,
      agySelection,
      "antigravity",
    );
    expect(afterCustomPick.selectedMemberIndex).toBeNull();
    expect(afterCustomPick.customModelSelection).toEqual(agySelection);
    expect(afterCustomPick.inheritMemberMemory).toBe(false);

    const afterOptionsEdit = applyDiscussionImplementCustomModelOptions(
      { ...initialDraft, selectedMemberIndex: 0, customModelSelection: null },
      [{ id: "effort", value: "high" }],
      [codexSelection, claudeSelection, agySelection],
    );
    expect(afterOptionsEdit.selectedMemberIndex).toBeNull();
    expect(afterOptionsEdit.customModelSelection).toEqual({
      ...codexSelection,
      options: [{ id: "effort", value: "high" }],
    });
    expect(afterOptionsEdit.inheritMemberMemory).toBe(false);

    const afterReturningToMember = applyDiscussionImplementMemberSelection(
      { ...afterCustomPick, useSwarm: true },
      0,
      "codex",
    );
    expect(afterReturningToMember.selectedMemberIndex).toBe(0);
    expect(afterReturningToMember.customModelSelection).toBeNull();
    expect(afterReturningToMember.inheritMemberMemory).toBe(false);
    expect(afterReturningToMember.useSwarm).toBe(false);
  });

  it("dispatches startDiscussionImplementation when supported, falls back to legacy on older servers, and leaves continue untouched", async () => {
    const envId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("proj-1");
    const baseRef = "b".repeat(40);
    const implThreadId = ThreadId.make("thread:discussion-impl:abc");

    const createMockDeps = (options: {
      readonly supportsFork: boolean;
      readonly startImplResult?: WorkflowStartDiscussionImplementationResult;
      readonly hasPermission?: boolean;
    }) => {
      const startDiscussionImplementation = vi.fn(
        async (_payload: {
          readonly environmentId: EnvironmentId;
          readonly input: WorkflowStartDiscussionImplementationInput;
        }) => ({
          ok: true as const,
          value:
            options.startImplResult ??
            ({
              threadId: implThreadId,
              inheritanceMode: "native_fork",
            } satisfies WorkflowStartDiscussionImplementationResult),
        }),
      );
      const startLegacyNewTurn = vi.fn(
        async (
          _payload: Parameters<DiscussionImplementationDispatchDeps["startLegacyNewTurn"]>[0],
        ) => ({
          ok: true as const,
          value: undefined,
        }),
      );
      const startContinueTurn = vi.fn(
        async (
          _payload: Parameters<DiscussionImplementationDispatchDeps["startContinueTurn"]>[0],
        ) => ({
          ok: true as const,
          value: undefined,
        }),
      );
      const armLiveActivity = vi.fn();
      const rememberSource = vi.fn();
      const markSourceLinked = vi.fn();
      const refreshWorkflowRun = vi.fn(async () => {});
      const linkLegacyImplementationInBackground = vi.fn();

      const deps: DiscussionImplementationDispatchDeps = {
        hasOperatePermission: () => options.hasPermission ?? true,
        supportsMemberMemoryFork: () => options.supportsFork,
        createIdempotencyKey: () => "generated-key",
        createNewTurnMetadata: () => ({
          commandId: "cmd-new",
          messageId: "msg-new",
          threadId: "legacy-thread-1",
          createdAt: "2026-06-01T10:00:00.000Z",
        }),
        createContinueMetadata: () => ({
          commandId: "cmd-cont",
          messageId: "msg-cont",
          createdAt: "2026-06-01T10:05:00.000Z",
        }),
        startDiscussionImplementation,
        startLegacyNewTurn,
        startContinueTurn,
        armLiveActivity,
        rememberSource,
        markSourceLinked,
        refreshWorkflowRun,
        linkLegacyImplementationInBackground,
      };
      return {
        deps,
        startDiscussionImplementation,
        startLegacyNewTurn,
        startContinueTurn,
        armLiveActivity,
        rememberSource,
        markSourceLinked,
        refreshWorkflowRun,
        linkLegacyImplementationInBackground,
      };
    };

    // 1. Supported server -> uses startDiscussionImplementation with full payload & silent native_fork.
    const forkMock = createMockDeps({ supportsFork: true });
    const forkResult = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: envId,
        runId: "run-1",
        turn: 2,
        projectId,
        projectCwd: "/repo/app",
        discussionTitle: "Ship memory inheritance",
        brief: "Implement the plan.",
        modelSelection: agySelection,
        runtimeMode: "auto-accept-edits",
        driverKind: "antigravity",
        workspaceMode: "worktree",
        baseRef,
        idempotencyKey: "stable-key-1",
        inheritMemberMemory: true,
        useSwarm: true,
        label: "Antigravity",
        member: 2,
        resolve: mSource,
      },
      forkMock.deps,
    );
    expect(forkResult).toEqual({
      ok: true,
      threadId: implThreadId,
      mode: "new",
      inheritanceMode: "native_fork",
    });
    expect(forkMock.startDiscussionImplementation).toHaveBeenCalledTimes(1);
    const sentRpc = forkMock.startDiscussionImplementation.mock.calls[0]![0];
    expect(sentRpc.environmentId).toBe(envId);
    expect(sentRpc.input).toMatchObject({
      idempotencyKey: "stable-key-1",
      runId: "run-1",
      turn: 2,
      titleSeed: "Ship memory inheritance",
      modelSelection: agySelection,
      runtimeMode: "auto-accept-edits",
      workspace: "worktree",
      baseRef,
      label: "Antigravity",
      member: 2,
      inheritMemberMemory: true,
      useSwarm: true,
    });
    expect(sentRpc.input.text.startsWith("/swarm ")).toBe(true);
    expect(sentRpc.input.context?.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "discussion",
          environmentId: envId,
          runId: "run-1",
        }),
      ]),
    );
    expect(forkMock.startLegacyNewTurn).not.toHaveBeenCalled();
    expect(forkMock.linkLegacyImplementationInBackground).not.toHaveBeenCalled();
    expect(forkMock.rememberSource).toHaveBeenCalledWith(
      envId,
      implThreadId,
      expect.objectContaining({ runId: "run-1", linking: true }),
    );
    expect(forkMock.refreshWorkflowRun).toHaveBeenCalledWith(envId, "run-1");

    // 2. Expected portable_context stays clean & silent; fresh fallback & linkError surface calm warning notices.
    expect(
      resolveDiscussionImplementationLaunchNotice({
        requestedInheritMemberMemory: true,
        inheritanceMode: "portable_context",
        resolve: mSource,
      }),
    ).toBeNull();
    expect(
      resolveDiscussionImplementationLaunchNotice({
        requestedInheritMemberMemory: false,
        inheritanceMode: "fresh",
        resolve: mSource,
      }),
    ).toBeNull();

    const freshFallbackMock = createMockDeps({
      supportsFork: true,
      startImplResult: {
        threadId: implThreadId,
        inheritanceMode: "fresh",
        fallbackReason: "Member has no completed public reply yet.",
      },
    });
    const freshFallbackResult = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: envId,
        runId: "run-1",
        turn: 0,
        projectId,
        projectCwd: "/repo/app",
        discussionTitle: "Ship memory inheritance",
        brief: "Implement the plan.",
        modelSelection: codexSelection,
        runtimeMode: "auto",
        driverKind: "codex",
        workspaceMode: "local",
        inheritMemberMemory: true,
        useSwarm: false,
        label: "Codex",
        member: 0,
        resolve: mSource,
      },
      freshFallbackMock.deps,
    );
    expect(freshFallbackResult.ok).toBe(true);
    if (freshFallbackResult.ok) {
      expect(freshFallbackResult.inheritanceMode).toBe("fresh");
      expect(freshFallbackResult.notice).toEqual({
        tone: "warning",
        message: "Started fresh thread without inherited discussion memory.",
        description: "Public rounds remain readable via t3_discussion_read.",
      });
    }
    expect(freshFallbackMock.startDiscussionImplementation.mock.calls[0]![0].input.workspace).toBe(
      "root",
    );

    const linkErrorMock = createMockDeps({
      supportsFork: true,
      startImplResult: {
        threadId: implThreadId,
        inheritanceMode: "native_fork",
        linkError: "Discussion already ended.",
      },
    });
    const linkErrorResult = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: envId,
        runId: "run-1",
        turn: 0,
        projectId,
        projectCwd: "/repo/app",
        discussionTitle: "Ship memory inheritance",
        brief: "Implement the plan.",
        modelSelection: codexSelection,
        runtimeMode: "auto",
        driverKind: "codex",
        workspaceMode: "worktree",
        baseRef,
        inheritMemberMemory: true,
        useSwarm: false,
        label: "Codex",
        member: 0,
        resolve: mSource,
      },
      linkErrorMock.deps,
    );
    expect(linkErrorResult.ok).toBe(true);
    if (linkErrorResult.ok) {
      expect(linkErrorResult.notice).toEqual({
        tone: "warning",
        message: "Implementation started, but could not link to this discussion.",
        description: "Discussion already ended.",
      });
    }
    expect(linkErrorMock.rememberSource).not.toHaveBeenCalled();

    // P2 #2: linkError freezes the full submitted payload (including idempotencyKey & discussionTitle)
    // so Retry replays the exact request even if another device renames the discussion title.
    const submittedPayload = {
      environmentId: envId,
      runId: "run-1",
      turn: 0,
      projectId,
      projectCwd: "/repo/app",
      discussionTitle: "Ship memory inheritance",
      brief: "Implement the plan.",
      modelSelection: codexSelection,
      runtimeMode: "auto" as const,
      driverKind: "codex" as const,
      workspaceMode: "worktree" as const,
      baseRef,
      idempotencyKey: "mobile-idem-1",
      supportsMemberMemoryFork: true,
      inheritMemberMemory: true,
      useSwarm: false,
      label: "Codex",
      member: 0,
    };
    const linkErrorTransition = resolveDiscussionImplementSubmitTransition({
      result: linkErrorResult,
      submittedPayload,
    });
    expect(linkErrorTransition).toEqual({
      keepAttemptKey: true,
      closeSheet: false,
      navigateToThreadId: null,
      pendingLinkRetry: {
        threadId: implThreadId,
        payload: submittedPayload,
        dirty: false,
      },
      error:
        "Implementation started, but could not link to this discussion.\nDiscussion already ended.",
      notice: null,
    });
    // A transient failure while retrying preserves the frozen retry payload cleanly.
    const transientRetryTransition = resolveDiscussionImplementSubmitTransition({
      result: { ok: false, interrupted: false, error: "Temporary network timeout" },
      submittedPayload,
      previousPendingLinkRetry: linkErrorTransition.pendingLinkRetry,
    });
    expect(transientRetryTransition.pendingLinkRetry).toEqual(linkErrorTransition.pendingLinkRetry);
    expect(transientRetryTransition.error).toBe("Temporary network timeout");

    const cleanLaunchTransition = resolveDiscussionImplementSubmitTransition({
      result: forkResult,
      submittedPayload,
      previousPendingLinkRetry: linkErrorTransition.pendingLinkRetry,
    });
    expect(cleanLaunchTransition).toEqual({
      keepAttemptKey: false,
      closeSheet: true,
      navigateToThreadId: implThreadId,
      pendingLinkRetry: null,
      error: null,
      notice: null,
    });

    // 3. Older server lacking discussionMemberFork falls back cleanly to legacy startTurn + linkImplementation
    //    and preserves explicit baseRef on worktree launch (P2 #4).
    const legacyMock = createMockDeps({ supportsFork: false });
    const legacyResult = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: envId,
        runId: "run-1",
        turn: 0,
        projectId,
        projectCwd: "/repo/app",
        discussionTitle: "Legacy server test",
        brief: "Implement the plan.",
        modelSelection: codexSelection,
        runtimeMode: "auto",
        driverKind: "codex",
        workspaceMode: "worktree",
        baseRef,
        inheritMemberMemory: true,
        useSwarm: false,
        label: "Codex",
        member: 0,
        resolve: mSource,
      },
      legacyMock.deps,
    );
    expect(legacyResult).toEqual({
      ok: true,
      threadId: ThreadId.make("legacy-thread-1"),
      mode: "new",
    });
    expect(legacyMock.startDiscussionImplementation).not.toHaveBeenCalled();
    expect(legacyMock.startLegacyNewTurn).toHaveBeenCalledTimes(1);
    expect(legacyMock.startLegacyNewTurn.mock.calls[0]![0].input.bootstrap).toMatchObject({
      createThread: { branch: baseRef },
      prepareWorktree: { baseBranch: baseRef },
    });
    expect(legacyMock.linkLegacyImplementationInBackground).toHaveBeenCalledTimes(1);

    // Legacy local workspace omits prepareWorktree and keeps branch: null even if baseRef was provided.
    const legacyLocalMock = createMockDeps({ supportsFork: false });
    await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: envId,
        runId: "run-1",
        turn: 0,
        projectId,
        projectCwd: "/repo/app",
        discussionTitle: "Legacy local test",
        brief: "Implement locally.",
        modelSelection: codexSelection,
        runtimeMode: "auto",
        driverKind: "codex",
        workspaceMode: "local",
        baseRef,
        useSwarm: false,
        resolve: mSource,
      },
      legacyLocalMock.deps,
    );
    expect(legacyLocalMock.startLegacyNewTurn.mock.calls[0]![0].input.bootstrap).toMatchObject({
      createThread: { branch: null },
    });
    expect(
      legacyLocalMock.startLegacyNewTurn.mock.calls[0]![0].input.bootstrap.prepareWorktree,
    ).toBeUndefined();

    // 4. Continue mode stays untouched even when discussionMemberFork === true and preserves inheritedFrom (P2 #3).
    const continueMock = createMockDeps({ supportsFork: true });
    const existingThread = {
      id: ThreadId.make("existing-impl-thread"),
      title: "Existing impl",
      modelSelection: codexSelection,
      runtimeMode: "auto" as const,
    } as unknown as EnvironmentThreadShell;
    const continueResult = await executeDiscussionImplementationDispatch(
      {
        mode: "continue",
        environmentId: envId,
        runId: "run-1",
        turn: 3,
        projectId,
        discussionTitle: "Continue test",
        brief: "Apply review feedback.",
        targetThread: existingThread,
        targetIsRunning: true,
        driverKind: "codex",
        label: "Codex",
        member: 0,
        inheritedFrom: { member: 0, mode: "native_fork" },
        resolve: mSource,
      },
      continueMock.deps,
    );
    expect(continueResult).toEqual({
      ok: true,
      threadId: existingThread.id,
      mode: "continue",
    });
    expect(continueMock.startDiscussionImplementation).not.toHaveBeenCalled();
    expect(continueMock.startContinueTurn).toHaveBeenCalledTimes(1);
    expect(continueMock.startContinueTurn.mock.calls[0]![0].input.dispatchMode).toBe("queue");
    expect(continueMock.linkLegacyImplementationInBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: existingThread.id,
        member: 0,
        inheritedFrom: { member: 0, mode: "native_fork" },
      }),
    );

    // P2 #3: live fork transfer async fallback to portable_context overrides stale native_fork badge.
    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: existingThread.id,
        contextTransfers: [
          {
            type: "fork",
            targetThreadId: existingThread.id,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
        ],
      }),
    ).toBe("portable_context");
    expect(
      resolveDiscussionImplementationInheritedFrom({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: existingThread.id,
        contextTransfers: [
          {
            type: "fork",
            targetThreadId: existingThread.id,
            status: "consumed",
            resolution: { strategy: "portable_context" },
          },
        ],
      }),
    ).toEqual({ member: 0, mode: "portable_context" });
    // Later provider_handoff or merge_back transfers must NOT downgrade an initial native_fork badge.
    expect(
      resolveDiscussionImplementationInheritanceMode({
        inheritedFrom: { member: 0, mode: "native_fork" },
        threadId: existingThread.id,
        contextTransfers: [
          {
            type: "provider_handoff",
            targetThreadId: existingThread.id,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
          {
            type: "merge_back",
            targetThreadId: existingThread.id,
            status: "resolved_portable",
            resolution: { strategy: "portable_context" },
          },
          {
            type: "fork",
            targetThreadId: existingThread.id,
            status: "consumed",
            resolution: { strategy: "native_fork" },
          },
        ],
      }),
    ).toBe("native_fork");

    // P2 #6: strict integer draft guard rejects decimals, signs, letters, and whitespace-only pastes.
    expect(nextCustomFollowUpsDraft("")).toBe("");
    expect(nextCustomFollowUpsDraft("12")).toBe("12");
    expect(nextCustomFollowUpsDraft(" 9 ")).toBe("9");
    expect(nextCustomFollowUpsDraft("1.5")).toBeNull();
    expect(nextCustomFollowUpsDraft("-10")).toBeNull();
    expect(nextCustomFollowUpsDraft("+10")).toBeNull();
    expect(nextCustomFollowUpsDraft("abc")).toBeNull();
    expect(nextCustomFollowUpsDraft("   ")).toBeNull();
  });

  it("derives shared V2 stage review display states and skipped-screenshot notices", () => {
    const baseRecord: DiscussionStageReviewRecord = {
      reviewId: "stage-review:r0",
      rootReviewId: "stage-review:r0",
      threadId: ThreadId.make("t-impl"),
      stage: "Phase 1",
      followUps: 2,
      maxAutoRevisions: 2,
      autoRevisionCount: 0,
      status: "armed",
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    };

    const initialArmed = deriveDiscussionStageReviewDisplay({ record: baseRecord });
    expect(initialArmed.title).toContain("up to 2 auto-revisions");
    expect(initialArmed.stopActionLabel).toBe("Stop auto-review");

    const reviewingProgress = deriveDiscussionStageReviewDisplay({
      record: { ...baseRecord, status: "reviewing" },
      progress: { replied: 1, total: 2, summarized: false },
    });
    expect(reviewingProgress.tone).toBe("info");
    expect(reviewingProgress.title).toBe("Stage review in progress · Phase 1 (1/2 replied)");

    const waitingSingleApproval = deriveDiscussionStageReviewDisplay({
      record: { ...baseRecord, status: "reviewing" },
      progress: { replied: 1, total: 2, summarized: false },
      pendingApprovalCount: 1,
    });
    expect(waitingSingleApproval.tone).toBe("warning");
    expect(waitingSingleApproval.title).toBe("Stage review waiting for approval · Phase 1");
    expect(waitingSingleApproval.description).toContain("1 discussion member");

    const waitingMultiApproval = deriveDiscussionStageReviewDisplay({
      record: { ...baseRecord, status: "reviewing" },
      pendingApprovalCount: 2,
    });
    expect(waitingMultiApproval.tone).toBe("warning");
    expect(waitingMultiApproval.description).toContain("2 discussion members");

    const activeRefs = resolveStageReviewActiveStepThreadRefs(
      [
        {
          name: discussionMessageStep(3),
          kind: "wait",
          status: "completed",
          result: {
            visibility: "public",
            question: "Review Phase 1",
            recipients: [0, 1],
            automatic: false,
            quotes: [],
            models: [],
            reviewTarget: {
              threadId: ThreadId.make("t-impl"),
              stageReviewId: "stage-review:r0",
            },
          },
          threadId: null,
          environmentId: null,
        },
        {
          name: discussionReplyStep(3, 0, 0),
          kind: "agent",
          status: "completed",
          result: "Looks good",
          threadId: ThreadId.make("t-m0"),
          environmentId: null,
        },
        {
          name: discussionReplyStep(3, 0, 1),
          kind: "agent",
          status: "running",
          result: null,
          threadId: ThreadId.make("t-m1"),
          environmentId: null,
        },
        {
          name: discussionReplyStep(2, 0, 0),
          kind: "agent",
          status: "running",
          result: null,
          threadId: ThreadId.make("t-other-turn"),
          environmentId: null,
        },
      ],
      3,
      EnvironmentId.make("env-1"),
      "stage-review:r0",
    );
    expect(activeRefs).toEqual([
      { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-m1") },
    ]);
    expect(
      resolveStageReviewActiveStepThreadRefs(
        [
          {
            name: discussionMessageStep(3),
            kind: "wait",
            status: "completed",
            result: {
              visibility: "public",
              question: "Review Phase 1",
              recipients: [0, 1],
              automatic: false,
              quotes: [],
              models: [],
              reviewTarget: {
                threadId: ThreadId.make("t-impl"),
                stageReviewId: "stage-review:other",
              },
            },
            threadId: null,
            environmentId: null,
          },
          {
            name: discussionReplyStep(3, 0, 1),
            kind: "agent",
            status: "running",
            result: null,
            threadId: ThreadId.make("t-m1"),
            environmentId: null,
          },
        ],
        3,
        EnvironmentId.make("env-1"),
        "stage-review:r0",
      ),
    ).toEqual([]);

    const dispatching = deriveDiscussionStageReviewDisplay({
      record: {
        ...baseRecord,
        status: "reviewing",
        verdict: {
          decision: "revise",
          reason: "Fix layout and empty state.",
          blockers: ["Fix layout", "Guard empty state"],
        },
      },
    });
    expect(dispatching.isDispatchingAutoRevision).toBe(true);
    expect(dispatching.title).toContain("2 blockers found");

    const childRevising = deriveDiscussionStageReviewDisplay({
      record: {
        ...baseRecord,
        reviewId: "stage-review:r1",
        parentReviewId: "stage-review:r0",
        autoRevisionCount: 1,
        status: "armed",
      },
    });
    expect(childRevising.title).toContain("1/2");

    const passed = deriveDiscussionStageReviewDisplay({
      record: {
        ...baseRecord,
        status: "awaiting_confirmation",
        verdict: { decision: "pass", reason: "All blockers fixed.", blockers: [] },
      },
    });
    expect(passed.tone).toBe("success");
    expect(passed.title).toContain("Review passed");

    const limitReached = deriveDiscussionStageReviewDisplay({
      record: {
        ...baseRecord,
        autoRevisionCount: 2,
        status: "awaiting_confirmation",
        autoStopReason: "revision_limit_reached",
        verdict: { decision: "revise", reason: "One blocker left.", blockers: ["Fix crash"] },
      },
    });
    expect(limitReached.tone).toBe("warning");
    expect(limitReached.title).toContain("2/2");
    expect(limitReached.title).toContain("1 blocker remains");
    expect(limitReached.verdictBlockers).toEqual(["Fix crash"]);
    const accepted = { ...baseRecord, status: "completed", resolution: "accepted" } as const;
    expect(
      stageReviewAcceptance({
        ...accepted,
        verdict: { decision: "revise", reason: "Fix", blockers: ["Fix crash"] },
      }),
    ).toContain("Unresolved blockers: 1");
    expect(stageReviewAcceptance({ ...accepted, stale: true })).toContain("outdated snapshot");
    expect(
      stageReviewAcceptance({
        ...accepted,
        verdict: { decision: "pass", reason: "Done", blockers: [] },
      }),
    ).toContain("Review passed");

    expect(
      appendMissingStageVerdictBlockers("Summary notes.", ["Fix crash", "Guard empty state"]),
    ).toBe("Summary notes.\n\n### Remaining blockers\n- Fix crash\n- Guard empty state");
    expect(
      appendMissingStageVerdictBlockers("Summary already mentions Fix crash.", [
        "Fix crash",
        "Guard empty state",
      ]),
    ).toBe("Summary already mentions Fix crash.\n\n### Remaining blockers\n- Guard empty state");
    expect(
      appendMissingStageVerdictBlockers("Summary already mentions Fix crash.", ["Fix crash"]),
    ).toBe("Summary already mentions Fix crash.");

    // P2-13: long summaries MUST retain every blocker after mobile brief truncation, including
    // blockers that originally appeared near the tail of the prose before truncation.
    const longSummary = "A".repeat(6_500);
    const withLongBlockers = appendMissingStageVerdictBlockers(longSummary, [
      "Fix null deref in parser.ts",
      "Guard empty fallback",
    ]);
    expect(withLongBlockers).not.toBeNull();
    expect(withLongBlockers!.length).toBeLessThanOrEqual(
      MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
    );
    const mobileBrief = buildDiscussionImplementDefaultBrief({
      mode: "continue",
      summaryMarkdown: withLongBlockers,
      newInstruction: "Implement.",
      continueInstruction: "Revise.",
      includeSummaryInContinue: true,
    });
    expect(mobileBrief).toContain("Fix null deref in parser.ts");
    expect(mobileBrief).toContain("Guard empty fallback");

    const tailOnlySummary = `${"A".repeat(6_500)} Fix crash`;
    const tailOnlyResult = appendMissingStageVerdictBlockers(tailOnlySummary, ["Fix crash"]);
    expect(tailOnlyResult!.length).toBeLessThanOrEqual(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS);
    const tailOnlyMobileBrief = buildDiscussionImplementDefaultBrief({
      mode: "continue",
      summaryMarkdown: tailOnlyResult,
      newInstruction: "Implement.",
      continueInstruction: "Revise.",
      includeSummaryInContinue: true,
    });
    expect(tailOnlyMobileBrief).toContain("Fix crash");

    const boundarySummary = `${"A".repeat(5_980)} Fix crash`;
    const boundaryResult = appendMissingStageVerdictBlockers(boundarySummary, [
      "Fix crash",
      "Add missing regression guard",
    ]);
    expect(boundaryResult!.length).toBeLessThanOrEqual(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS);
    const boundaryMobileBrief = buildDiscussionImplementDefaultBrief({
      mode: "continue",
      summaryMarkdown: boundaryResult,
      newInstruction: "Implement.",
      continueInstruction: "Revise.",
      includeSummaryInContinue: true,
    });
    expect(boundaryMobileBrief).toContain("Fix crash");
    expect(boundaryMobileBrief).toContain("Add missing regression guard");

    // R4 P2-2: 20 valid 400-char blockers MUST all remain represented within 6,000 chars.
    const twentyBlockers = Array.from(
      { length: 20 },
      (_, idx) => `M${String(idx + 1).padStart(2, "0")}: ${"y".repeat(390)}`,
    );
    const twentyMobileResult = appendMissingStageVerdictBlockers("Summary.", twentyBlockers);
    expect(twentyMobileResult).not.toBeNull();
    expect(twentyMobileResult!.length).toBeLessThanOrEqual(
      MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS,
    );
    const twentyMobileBrief = buildDiscussionImplementDefaultBrief({
      mode: "continue",
      summaryMarkdown: twentyMobileResult,
      newInstruction: "Implement.",
      continueInstruction: "Revise.",
      includeSummaryInContinue: true,
    });
    for (let idx = 1; idx <= 20; idx += 1) {
      expect(twentyMobileBrief).toContain(`M${String(idx).padStart(2, "0")}:`);
    }
    expect(
      appendMissingStageVerdictBlockers(`   ${"Z".repeat(6_000)}   `, ["   "])!.length,
    ).toBeLessThanOrEqual(MAX_DISCUSSION_IMPLEMENTATION_SUMMARY_CHARS);

    // P2-12: a newer failed review for latestRunId MUST NOT be masked by an older awaiting_confirmation.
    const olderAwaiting: DiscussionStageReviewRecord = {
      ...baseRecord,
      reviewId: "stage-review:old-await",
      implementationRunId: RunId.make("run-old"),
      status: "awaiting_confirmation",
    };
    const newerFailed: DiscussionStageReviewRecord = {
      ...baseRecord,
      reviewId: "stage-review:new-failed",
      implementationRunId: RunId.make("run-latest"),
      status: "failed",
      reasonCode: "shared_root_dirty",
    };
    const resolvedForLatest = resolveDiscussionStageReviewForThread(
      [
        { name: "stage-review-0", status: "completed", result: olderAwaiting },
        { name: "stage-review-1", status: "completed", result: newerFailed },
      ],
      baseRecord.threadId,
      RunId.make("run-latest"),
    );
    expect(resolvedForLatest?.reviewId).toBe("stage-review:new-failed");

    expect(formatDiscussionStageReviewAutoStopReason("authorization_changed")).toContain(
      "authorization",
    );
    expect(formatDiscussionStageReviewSkippedScreenshots(1)).toContain("1 screenshot");
    expect(formatDiscussionStageReviewSkippedScreenshots(3)).toContain("3 screenshots");
  });

  it("localizes pre-send input-limit failures in Chinese and English and keeps unknown raw details", async () => {
    const structuredDelivery = {
      mode: "failed_pre_send" as const,
      reasonCode: "input_limit_exceeded" as const,
      maxInputChars: 120_000,
      actualChars: 145_000,
      limitChars: 100_000,
      reason:
        "Current turn and attachments exceed the 120,000-character input limit (145,000 / 100,000 available chars) and were not sent.",
    };

    try {
      initializeGT({
        defaultLocale: "en",
        locale: "zh",
        translations: { zh: zhCatalog },
      });
      const zhResolver = await getMessages();

      expect(
        resolveDiscussionMissingReplyReason({
          memberDelivery: structuredDelivery,
          runEnded: false,
          resolve: zhResolver,
        }),
      ).toBe(
        "当前消息及附件超出了 120,000 字符输入上限（145,000 / 可用 100,000 字符），因此未发送。",
      );

      expect(
        formatDiscussionPreSendFailureReason(
          {
            detail:
              "Input exceeds the 120,000-character limit (140,000 chars after expansion) and was not sent.",
          },
          zhResolver,
        ),
      ).toBe("输入内容超出了 120,000 字符上限（共 140,000 字符），因此未发送。");

      expect(
        formatDiscussionPreSendFailureReason({ detail: "Upstream rate limit 429" }, zhResolver),
      ).toBe("Upstream rate limit 429");

      expect(
        resolveDiscussionMissingReplyReason({
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "attachment_limit_exceeded",
            attachmentCount: 12,
            maxAttachments: 8,
          },
          runEnded: false,
          resolve: zhResolver,
        }),
      ).toBe("附件数量过多（12 / 最多 8 个），因此未发送。");

      expect(
        resolveDiscussionMissingReplyReason({
          memberDelivery: {
            mode: "failed_pre_send",
            reasonCode: "attachment_limit_exceeded",
            totalImageBytes: 30 * 1024 * 1024,
            maxTotalImageBytes: 20 * 1024 * 1024,
          },
          runEnded: false,
          resolve: zhResolver,
        }),
      ).toBe("图片总大小超出了 20 MiB 上限（当前 30.0 MiB），因此未发送。");

      expect(
        formatDiscussionPreSendFailureReason(
          { detail: "Budgeted catch-up exceeded the 120,000-character input limit." },
          zhResolver,
        ),
      ).toBe("按预算汇总的历史追赶内容超出了 120,000 字符输入上限。");

      const waitingDisplayZh = deriveDiscussionAutopilotDisplay(
        {
          autopilotId: "autopilot:wait-1",
          status: "waiting_on_user",
          phase: "implementing",
          implementer: {
            member: 0,
            workspace: "worktree",
            runtimeMode: "approval-required",
            inheritMemberMemory: true,
            followUps: 2,
          },
          activeThreadId: ThreadId.make("impl-wait-1"),
          stageCount: 1,
          revisionCount: 0,
          discussionRoundCount: 1,
          createdAt: "2026-06-01T10:00:00.000Z",
          updatedAt: "2026-06-01T10:05:00.000Z",
        },
        zhResolver,
      );
      expect(waitingDisplayZh?.tone).toBe("warning");
      expect(waitingDisplayZh?.title).toBe("自动驾驶 · 等待你处理");
      expect(waitingDisplayZh?.description).toBe("需要你的审批或回复后，自动驾驶才能继续。");
      expect(waitingDisplayZh?.badge).toBe("等待中");
      expect(waitingDisplayZh?.canPause).toBe(true);
      expect(waitingDisplayZh?.canStop).toBe(true);
      expect(waitingDisplayZh?.canResume).toBe(false);

      const waitingCustomDisplayZh = deriveDiscussionAutopilotDisplay(
        {
          autopilotId: "autopilot:wait-1",
          status: "waiting_on_user",
          phase: "implementing",
          implementer: {
            member: 0,
            workspace: "worktree",
            runtimeMode: "approval-required",
            inheritMemberMemory: true,
            followUps: 2,
          },
          pauseReason: "Custom approval prompt from thread",
          stageCount: 1,
          revisionCount: 0,
          discussionRoundCount: 1,
          createdAt: "2026-06-01T10:00:00.000Z",
          updatedAt: "2026-06-01T10:05:00.000Z",
        },
        zhResolver,
      );
      expect(waitingCustomDisplayZh?.description).toBe("Custom approval prompt from thread");

      const resolvedWithSeq = resolveDiscussionAutopilotWithSeq([
        {
          name: discussionAutopilotStep(4),
          status: "completed",
          result: {
            autopilotId: "autopilot:paused-seq",
            status: "paused",
            phase: "implementing",
            implementer: {
              member: 0,
              workspace: "worktree",
              runtimeMode: "full-access",
              inheritMemberMemory: true,
              followUps: 2,
            },
            stageCount: 1,
            revisionCount: 0,
            discussionRoundCount: 1,
            createdAt: "2026-06-01T10:00:00.000Z",
            updatedAt: "2026-06-01T10:05:00.000Z",
          },
        },
      ]);
      expect(resolvedWithSeq?.seq).toBe(4);
      expect(resolvedWithSeq?.record.autopilotId).toBe("autopilot:paused-seq");
    } finally {
      initializeGT({ defaultLocale: "en" });
    }

    expect(
      resolveDiscussionMissingReplyReason({
        memberDelivery: structuredDelivery,
        runEnded: false,
        resolve: mSource,
      }),
    ).toBe(
      "Current turn and attachments exceed the 120,000-character input limit (145,000 / 100,000 available chars) and were not sent.",
    );
  });

  it("v14 mobile helpers: turn windowing, compact status priority, and custom model labels", () => {
    // 1. Custom proxy model fallback strips custom_provider:<alias>/ while preserving plain slugs.
    expect(formatFallbackModelDisplayName("custom_provider:wb/minimax-m4")).toBe("minimax-m4");
    expect(formatFallbackModelDisplayName("custom_provider:wb/deepseek-v4.1-flash")).toBe(
      "deepseek-v4.1-flash",
    );
    expect(formatFallbackModelDisplayName("gpt-6.3-astra")).toBe("gpt-6.3-astra");
    expect(
      modelDisplayLabel(null, {
        instanceId: ProviderInstanceId.make("minimax"),
        model: "custom_provider:wb/minimax-m4",
        options: [{ id: "effort", value: "max" }],
      }),
    ).toBe("minimax-m4 · max");

    // 2. Windowing for an 88-turn discussion defaults to latest 16 turns and supports earlier/jump/latest.
    expect(resolveDiscussionTurnWindow(88, null)).toEqual({
      startIndex: 72,
      endIndex: 88,
      hiddenEarlierCount: 72,
      hiddenNewerCount: 0,
      isAtLatest: true,
    });
    const expandedEarlier = expandDiscussionTurnWindowEarlier(88, null);
    expect(resolveDiscussionTurnWindow(88, expandedEarlier)).toEqual({
      startIndex: 56,
      endIndex: 88,
      hiddenEarlierCount: 56,
      hiddenNewerCount: 0,
      isAtLatest: true,
    });
    // Jump to Turn 1 (index 0) focuses a 16-turn window starting at 0 with 72 hidden newer turns.
    const turn1Win = resolveDiscussionTurnWindowForJump(88, 0, null);
    expect(resolveDiscussionTurnWindow(88, turn1Win)).toEqual({
      startIndex: 0,
      endIndex: 16,
      hiddenEarlierCount: 0,
      hiddenNewerCount: 72,
      isAtLatest: false,
    });
    // Jump to Turn 44 (index 43) centers window around index 43 with both earlier and newer gaps.
    const turn44Win = resolveDiscussionTurnWindowForJump(88, 43, null);
    expect(resolveDiscussionTurnWindow(88, turn44Win)).toEqual({
      startIndex: 39,
      endIndex: 55,
      hiddenEarlierCount: 39,
      hiddenNewerCount: 33,
      isAtLatest: false,
    });
    // Expanding newer from [39, 55) advances endIndex by 16.
    const expandedNewer = expandDiscussionTurnWindowNewer(88, turn44Win);
    expect(resolveDiscussionTurnWindow(88, expandedNewer)).toEqual({
      startIndex: 39,
      endIndex: 71,
      hiddenEarlierCount: 39,
      hiddenNewerCount: 17,
      isAtLatest: false,
    });
    // Jumping to Turn 80 (index 79) snaps cleanly back to latest window (null).
    expect(resolveDiscussionTurnWindowForJump(88, 79, turn1Win)).toBeNull();
    // Jumping to an already-visible turn keeps the existing window reference.
    expect(resolveDiscussionTurnWindowForJump(88, 44, turn44Win)).toBe(turn44Win);

    // 3. Compact status bar priority & top-strip suppression.
    expect(
      resolveDiscussionCompactStatusPriority({
        hasAutopilot: true,
        autopilotStatus: "paused",
        hasActiveStageReview: true,
        activeStageReviewStatus: "awaiting_confirmation",
        hasFailedStageReview: false,
      }),
    ).toEqual({ primary: "stage-review", statusCount: 2 });
    expect(
      resolveDiscussionCompactStatusPriority({
        hasAutopilot: true,
        autopilotStatus: "running",
        hasActiveStageReview: true,
        activeStageReviewStatus: "armed",
        hasFailedStageReview: false,
      }),
    ).toEqual({ primary: "autopilot", statusCount: 2 });
    expect(
      resolveDiscussionCompactStatusPriority({
        hasAutopilot: true,
        autopilotStatus: "delivered",
        hasActiveStageReview: false,
        activeStageReviewStatus: null,
        hasFailedStageReview: true,
      }),
    ).toEqual({ primary: "stage-review-failed", statusCount: 2 });
    expect(shouldSuppressDiscussionTopStripForCompactStatus("impl-ready", true)).toBe(true);
    expect(shouldSuppressDiscussionTopStripForCompactStatus("impl-running", true)).toBe(true);
    expect(shouldSuppressDiscussionTopStripForCompactStatus("impl-needs-approval", true)).toBe(
      false,
    );
    expect(shouldSuppressDiscussionTopStripForCompactStatus("private-back", true)).toBe(false);
    expect(shouldSuppressDiscussionTopStripForCompactStatus("impl-ready", false)).toBe(false);

    // 4. Main-room requestedPublicFocus windowing must use the full Main scope timeline
    // (including all-member independent turns), not the shorter strictly-public turn list.
    const mixedTimeline: DiscussionTimeline = Array.from({ length: 30 }, (_, turn) => ({
      turn,
      message: {
        question: `Turn ${turn}`,
        recipients: [0, 1],
        visibility: turn % 2 === 0 ? ("independent" as const) : ("public" as const),
        automatic: false,
        quotes: [],
        models: [{ model: "gpt-6.3-astra" }, { model: "gemini-4-neon" }],
      },
      replies: [],
    }));
    const focusedWindow = resolveDiscussionMainRoomFocusWindow({
      timeline: mixedTimeline,
      memberCount: 2,
      targetTurn: 11,
      currentWindow: null,
    });
    const resolvedFocus = resolveDiscussionTurnWindow(mixedTimeline.length, focusedWindow);
    const slicedTurns = mixedTimeline
      .slice(resolvedFocus.startIndex, resolvedFocus.endIndex)
      .map((item) => item.turn);
    expect(slicedTurns).toContain(11);
    expect(resolvedFocus).toEqual({
      startIndex: 7,
      endIndex: 23,
      hiddenEarlierCount: 7,
      hiddenNewerCount: 7,
      isAtLatest: false,
    });
  });

  it("extracts local thread and discussion references while blocking member threads, remote machines, and self-references", () => {
    const localEnv = EnvironmentId.make("env-local");
    const remoteEnv = EnvironmentId.make("env-remote");
    const regularThread = ThreadId.make("thread-regular");
    const implThread = ThreadId.make("thread:discussion-impl:abc");
    const memberThread = ThreadId.make("workflow:member-1");
    const shells = new Map<string, EnvironmentThreadShell>([
      [
        `${localEnv}:${regularThread}`,
        {
          id: regularThread,
          environmentId: localEnv,
          title: "Regular fix",
          deletedAt: null,
        } as unknown as EnvironmentThreadShell,
      ],
      [
        `${localEnv}:${implThread}`,
        {
          id: implThread,
          environmentId: localEnv,
          title: "Impl worktree",
          deletedAt: null,
        } as unknown as EnvironmentThreadShell,
      ],
      [
        `${localEnv}:${memberThread}`,
        {
          id: memberThread,
          environmentId: localEnv,
          title: "Discussion · Codex · public",
          deletedAt: null,
          workflowRun: {
            environmentId: localEnv,
            runId: "disc-current",
            workflow: "t3.discussion",
            step: "reply-0-0-0",
            discussion: true,
          },
        } as unknown as EnvironmentThreadShell,
      ],
    ]);

    const extracted = extractDiscussionConversationReferencesFromText({
      text: [
        `See [Regular](t3-thread://v2/${localEnv}/${regularThread})`,
        `impl https://app.t3.codes/threads/${localEnv}/${encodeURIComponent(implThread)}`,
        `member [Member](t3-thread://v2/${localEnv}/${memberThread})`,
        `remote [Remote](t3-thread://v2/${remoteEnv}/${regularThread})`,
        `other t3code://discussions/${localEnv}/disc-other`,
        `self t3code://discussions/${localEnv}/disc-current`,
      ].join(" "),
      environmentId: localEnv,
      currentRunId: "disc-current",
      readThreadShell: (ref) => shells.get(`${ref.environmentId}:${ref.threadId}`) ?? null,
      readDiscussionTitle: (ref) => (ref.runId === "disc-other" ? "Prior API design" : undefined),
    });

    const records = extracted.materials?.context?.records ?? [];
    expect(records.map((r) => `${r.kind}:${r.label}`)).toEqual([
      "thread:Regular fix",
      "thread:Impl worktree",
      "discussion:Prior API design",
    ]);
    // Blocked links remain plain text rather than being imported into context records.
    expect(extracted.text).toContain(`[Member](t3-thread://v2/${localEnv}/${memberThread})`);
    expect(extracted.text).toContain(`[Remote](t3-thread://v2/${remoteEnv}/${regularThread})`);
    expect(extracted.text).toContain(`t3code://discussions/${localEnv}/disc-current`);
  });

  it("merges touch-picked selectedReferences with pasted links, deduplicates, and caps at 5", () => {
    const localEnv = EnvironmentId.make("env-local");
    const makeThread = (id: string) => ThreadId.make(id);
    const shells = new Map<string, EnvironmentThreadShell>(
      ["t1", "t2", "t3", "t4", "t5", "t6"].map((id) => [
        `${localEnv}:${id}`,
        {
          id: makeThread(id),
          environmentId: localEnv,
          title: `Thread ${id}`,
          deletedAt: null,
        } as unknown as EnvironmentThreadShell,
      ]),
    );

    const extracted = extractDiscussionConversationReferencesFromText({
      text: [
        `Already picked [t1](t3-thread://v2/${localEnv}/t1)`,
        `New pasted https://app.t3.codes/threads/${localEnv}/t4`,
        `Fifth https://app.t3.codes/threads/${localEnv}/t5`,
        `Sixth overflow https://app.t3.codes/threads/${localEnv}/t6`,
      ].join(" "),
      environmentId: localEnv,
      currentRunId: "disc-current",
      selectedReferences: [
        {
          version: 1,
          kind: "thread",
          contextId: "selected-ctx-t1" as never,
          environmentId: localEnv,
          threadId: makeThread("t1"),
          title: "Thread t1",
          label: "Thread t1",
        },
        {
          version: 1,
          kind: "discussion",
          contextId: "selected-ctx-disc2" as never,
          environmentId: localEnv,
          runId: "disc-2",
          title: "Prior architecture",
          label: "Prior architecture",
        },
        {
          version: 1,
          kind: "thread",
          contextId: "selected-ctx-t3" as never,
          environmentId: localEnv,
          threadId: makeThread("t3"),
          title: "Thread t3",
          label: "Thread t3",
        },
      ],
      readThreadShell: (ref) => shells.get(`${ref.environmentId}:${ref.threadId}`) ?? null,
      readDiscussionTitle: (ref) => (ref.runId === "disc-2" ? "Prior architecture" : undefined),
    });

    const records = extracted.materials?.context?.records ?? [];
    expect(records.map((r) => `${r.kind}:${r.label}`)).toEqual([
      "thread:Thread t1",
      "discussion:Prior architecture",
      "thread:Thread t3",
      "thread:Thread t4",
      "thread:Thread t5",
    ]);
    // Pasted duplicate reuses the selected reference's contextId so inline tokens never dangle.
    expect(extracted.text).toContain("t3-context://v1/thread/selected-ctx-t1");
    expect(extracted.text).toContain(`https://app.t3.codes/threads/${localEnv}/t6`);
  });

  it("renders implementation Git status chips accurately and never misreports unknown as merged", () => {
    initializeGT({ defaultLocale: "en" });
    const baseStatus: VcsImplementationStatusItem = {
      id: "thread-impl-1",
      worktreePresent: true,
      branch: "feature/p1-2",
      sourceOid: "abcdef1234567890abcdef1234567890abcdef12",
      dirty: false,
      compareTarget: {
        refName: "main",
        oid: "1111111111111111111111111111111111111111",
        source: "default_branch",
      },
      mergeState: "not_in_target_history",
      confidence: "ancestry_only",
      aheadCount: 3,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo/main",
      targetBranch: "main",
      targetBranchOid: "1111111111111111111111111111111111111111",
      targetDirty: false,
    };

    const aheadChips = resolveDiscussionImplementationGitChips({
      status: { ...baseStatus, dirty: true },
      isAutopilot: true,
      resolve: mSource,
    });
    expect(aheadChips.map((chip) => `${chip.key}:${chip.label}`)).toEqual([
      "autopilot:Autopilot",
      "dirty:Uncommitted",
      "ahead:+3 ahead",
    ]);

    // Included chip appears ONLY on verified_ancestry.
    const verifiedChips = resolveDiscussionImplementationGitChips({
      status: {
        ...baseStatus,
        mergeState: "included_in_target",
        confidence: "verified_ancestry",
        aheadCount: 0,
      },
      isAutopilot: false,
      resolve: mSource,
    });
    expect(verifiedChips.map((chip) => `${chip.key}:${chip.label}`)).toEqual(["included:In main"]);

    // Fallback to "Merged" only when compareTarget is absent AND confidence is verified_ancestry.
    const verifiedWithoutTargetRef = resolveDiscussionImplementationGitChips({
      status: {
        ...baseStatus,
        compareTarget: null,
        mergeState: "included_in_target",
        confidence: "verified_ancestry",
        aheadCount: 0,
      },
      isAutopilot: false,
      resolve: mSource,
    });
    expect(verifiedWithoutTargetRef.map((chip) => `${chip.key}:${chip.label}`)).toEqual([
      "included:Merged",
    ]);

    // Unknown status or non-verified confidence must NEVER display Merged or In <target>.
    const unknownChips = resolveDiscussionImplementationGitChips({
      status: {
        ...baseStatus,
        mergeState: "unknown",
        confidence: "unknown",
        aheadCount: null,
      },
      isAutopilot: false,
      resolve: mSource,
    });
    expect(unknownChips).toEqual([]);

    const unverifiedIncludedChips = resolveDiscussionImplementationGitChips({
      status: {
        ...baseStatus,
        mergeState: "included_in_target",
        confidence: "unknown",
        aheadCount: 0,
      },
      isAutopilot: false,
      resolve: mSource,
    });
    expect(unverifiedIncludedChips).toEqual([]);

    // Active conflict shows Merge conflict chip.
    const conflictChips = resolveDiscussionImplementationGitChips({
      status: {
        ...baseStatus,
        mergeInProgress: true,
        activeMergeOperationId: "op-123",
      },
      isAutopilot: false,
      resolve: mSource,
    });
    expect(conflictChips.some((chip) => chip.key === "conflict" && chip.tone === "danger")).toBe(
      true,
    );

    expect(formatShortCommitOid("  abcdef1234567890  ")).toBe("abcdef1");
    expect(formatShortCommitOid("   ")).toBeNull();
    expect(formatCompareTargetDisplayLabel("abcdef1234567890abcdef1234567890abcdef12")).toBe(
      "abcdef1",
    );
    expect(formatCompareTargetDisplayLabel("main")).toBe("main");
  });

  it("gates merge, abort merge, and separate worktree cleanup by permissions and safety state", () => {
    initializeGT({ defaultLocale: "en" });
    const readyImpl = {
      status: "ready" as const,
      thread: {
        id: ThreadId.make("t-impl"),
        title: "Implement feature",
        branch: "feature/p1-2",
        worktreePath: "/repo/wt-feature",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
    };
    const cleanAheadStatus: VcsImplementationStatusItem = {
      id: "t-impl",
      worktreePresent: true,
      branch: "feature/p1-2",
      sourceOid: "a".repeat(40),
      dirty: false,
      compareTarget: {
        refName: "main",
        oid: "b".repeat(40),
        source: "default_branch",
      },
      mergeState: "not_in_target_history",
      confidence: "ancestry_only",
      aheadCount: 2,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo/main",
      targetBranch: "main",
      targetBranchOid: "b".repeat(40),
      targetDirty: false,
    };

    // Permission denied blocks all three source-control write actions.
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: readyImpl,
        status: cleanAheadStatus,
        canMergeBranch: false,
        hasProjectCwd: true,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationAbortMergeAction({
        status: { ...cleanAheadStatus, mergeInProgress: true, activeMergeOperationId: "op-1" },
        canAbortMerge: false,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: cleanAheadStatus,
        canRemoveWorktree: false,
      }),
    ).toBe(false);

    // Ready non-included worktree branch permits opening merge confirmation and clean worktree cleanup.
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: readyImpl,
        status: cleanAheadStatus,
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(true);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: cleanAheadStatus,
        canRemoveWorktree: true,
      }),
    ).toBe(true);

    // Verified-included branch hides Merge (already merged) while keeping separate clean worktree cleanup available.
    const verifiedIncludedStatus: VcsImplementationStatusItem = {
      ...cleanAheadStatus,
      mergeState: "included_in_target",
      confidence: "verified_ancestry",
      aheadCount: 0,
    };
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: readyImpl,
        status: verifiedIncludedStatus,
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(false);
    // When ancestry was verified against default branch "main" but project checkout is on "develop",
    // merging into "develop" must remain available rather than treating it as already merged into develop.
    const verifiedInMainWhileOnDevelop: VcsImplementationStatusItem = {
      ...verifiedIncludedStatus,
      targetBranch: "develop",
    };
    expect(
      isDiscussionImplementationVerifiedIncludedInMergeTarget(
        verifiedInMainWhileOnDevelop,
        "develop",
      ),
    ).toBe(false);
    expect(
      isDiscussionImplementationVerifiedIncludedInMergeTarget(verifiedInMainWhileOnDevelop, "main"),
    ).toBe(true);
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: readyImpl,
        status: verifiedInMainWhileOnDevelop,
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(true);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: verifiedIncludedStatus,
        canRemoveWorktree: true,
      }),
    ).toBe(true);

    // Same branch, active thread, dirty worktree, and active conflict enforce strict gating.
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: readyImpl,
        status: { ...cleanAheadStatus, branch: "main", targetBranch: "main" },
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: { ...readyImpl, status: "implementing" },
        status: cleanAheadStatus,
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: { ...cleanAheadStatus, dirty: true },
        canRemoveWorktree: true,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: { ...cleanAheadStatus, dirty: null },
        canRemoveWorktree: true,
      }),
    ).toBe(false);
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: { ...readyImpl, status: "implementing" },
        status: cleanAheadStatus,
        canRemoveWorktree: true,
      }),
    ).toBe(false);
    // P1-2: Active Autopilot thread cannot clean up its worktree until Autopilot stops.
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: cleanAheadStatus,
        canRemoveWorktree: true,
        isAutopilotActive: true,
      }),
    ).toBe(false);

    // P1-F: Detached unreferenced HEAD worktree cannot be cleaned up (commits would become unreachable).
    expect(
      canOfferDiscussionImplementationWorktreeCleanupAction({
        impl: readyImpl,
        status: {
          ...cleanAheadStatus,
          branch: null,
          headDetachedUnreferenced: true,
        },
        canRemoveWorktree: true,
      }),
    ).toBe(false);

    // P1-G: Cleaned-up worktree thread hides Review (never reviews main as feature) while keeping Merge available.
    const cleanedUpWorktreeImpl = {
      link: {
        threadId: ThreadId.make("t-cleaned"),
        turn: 1,
        workspace: "worktree" as const,
        linkedAt: "2026-01-01T00:00:00Z",
      },
      status: "ready" as const,
      canReview: true,
      thread: {
        ...readyImpl.thread,
        id: ThreadId.make("t-cleaned"),
        worktreePath: null,
        branch: "feature/p1-2",
      },
    };
    expect(canReviewDiscussionImplementation(cleanedUpWorktreeImpl)).toBe(false);
    // Legacy link without explicit workspace field but with preserved branch and null worktreePath also blocks Review.
    expect(
      canReviewDiscussionImplementation({
        ...cleanedUpWorktreeImpl,
        link: {
          threadId: ThreadId.make("t-cleaned-legacy"),
          turn: 1,
          linkedAt: "2026-01-01T00:00:00Z",
        },
      }),
    ).toBe(false);
    // Genuine root-workspace implementation remains reviewable.
    expect(
      canReviewDiscussionImplementation({
        ...cleanedUpWorktreeImpl,
        link: {
          threadId: ThreadId.make("t-root"),
          turn: 1,
          workspace: "root" as const,
          linkedAt: "2026-01-01T00:00:00Z",
        },
      }),
    ).toBe(true);
    // Cleaned-up worktree branch remains mergeable when local branch status is available.
    expect(
      canOfferDiscussionImplementationMergeAction({
        impl: cleanedUpWorktreeImpl,
        status: { ...cleanAheadStatus, worktreePresent: false },
        canMergeBranch: true,
        hasProjectCwd: true,
      }),
    ).toBe(true);

    // P2-8: Conflict display handles exact count, capped count, null count, truncation, and errors honestly.
    expect(
      resolveDiscussionMergeConflictDisplay({
        conflictedPaths: ["a.ts", "b.ts"],
        totalConflictedCount: 55,
        conflictedPathsTruncated: true,
        resolve: mSource,
      }),
    ).toEqual({
      headerLabel: "Conflicted files (55)",
      paths: ["a.ts", "b.ts"],
      overflowNote: "+53 more conflicted files",
      diagnosticError: null,
    });
    expect(
      resolveDiscussionMergeConflictDisplay({
        conflictedPaths: ["a.ts", "b.ts"],
        totalConflictedCount: null,
        conflictedPathsTruncated: true,
        resolve: mSource,
      }),
    ).toEqual({
      headerLabel: "Conflicted files (showing first 2)",
      paths: ["a.ts", "b.ts"],
      overflowNote:
        "Additional conflicted files could not be listed. Check git status in the target checkout.",
      diagnosticError: null,
    });
    const diffErrorDisplay = resolveDiscussionMergeConflictDisplay({
      conflictedPaths: [],
      totalConflictedCount: null,
      conflictedPathsTruncated: true,
      conflictedPathsError: "git diff exited 128",
      resolve: mSource,
    });
    expect(diffErrorDisplay.headerLabel).toBe("Conflicted files");
    expect(diffErrorDisplay.headerLabel).not.toContain("0");
    expect(diffErrorDisplay.overflowNote).toBe(
      "Could not list all conflicted paths. Check git status in the target checkout.",
    );
    expect(diffErrorDisplay.diagnosticError).toBe("git diff exited 128");

    // Abort merge requires mergeInProgress + activeMergeOperationId + targetCheckoutPath + permission.
    expect(
      canOfferDiscussionImplementationAbortMergeAction({
        status: { ...cleanAheadStatus, mergeInProgress: true, activeMergeOperationId: "op-42" },
        canAbortMerge: true,
      }),
    ).toBe(true);
    expect(
      canOfferDiscussionImplementationAbortMergeAction({
        status: { ...cleanAheadStatus, mergeInProgress: true, activeMergeOperationId: null },
        canAbortMerge: true,
      }),
    ).toBe(false);

    // Block reason copy contains no em dashes.
    const reasons: ReadonlyArray<VcsMergeBranchFailureReason> = [
      "source_dirty",
      "target_dirty",
      "source_oid_drift",
      "target_oid_drift",
      "target_not_checked_out",
      "target_checked_out_elsewhere",
      "same_branch",
      "operation_in_progress",
      "checkout_busy",
      "merge_not_in_progress",
      "operation_mismatch",
      "source_ref_not_found",
      "target_ref_not_found",
      "repo_mismatch",
      "merge_failed",
      "abort_failed",
    ];
    for (const reason of reasons) {
      const copy = formatDiscussionMergeBlockReason({ reason, resolve: mSource });
      expect(copy.length).toBeGreaterThan(0);
      expect(copy).not.toContain("—");
    }
    for (const cleanupReason of [
      "no_worktree",
      "thread_active",
      "merge_in_progress",
      "source_dirty",
      "detached_unreferenced_head",
      "status_unknown",
    ] as const) {
      const copy = formatDiscussionWorktreeCleanupBlockReason(cleanupReason, mSource);
      expect(copy.length).toBeGreaterThan(0);
      expect(copy).not.toContain("—");
    }
  });

  it("resolves start-branch options, submission payload, and Autopilot delivery compare distinction", async () => {
    initializeGT({ defaultLocale: "en" });

    // Local branches are filtered, deduplicated, and sorted Hermes-safely (current -> default -> alpha).
    const resolved = resolveDiscussionStartBranchOptions({
      refs: [
        { name: "origin/main", current: false, isDefault: false, isRemote: true },
        { name: "zeta", current: false, isDefault: false, isRemote: false },
        { name: "main", current: false, isDefault: true, isRemote: false },
        { name: "feature/current", current: true, isDefault: false, isRemote: false },
        { name: "alpha", current: false, isDefault: false, isRemote: false },
      ],
      selectedStartBranch: "feature/custom",
    });
    expect(resolved.currentBranch).toBe("feature/current");
    expect(resolved.options.map((item) => item.name)).toEqual([
      "feature/current",
      "main",
      "alpha",
      "feature/custom",
      "zeta",
    ]);

    // Explicit branch selection passes baseRef and only passes expectedStartOid when preview matches selected ref.
    const selectedPreview: DiscussionImplementationStartPointResult = {
      source: "selected_ref",
      branch: "feature/alpha",
      commitOid: "1234567890abcdef1234567890abcdef12345678",
      dirty: true,
      isDetached: false,
      defaultBranch: "main",
      deliveryCompareRef: "main",
      deliveryCompareOid: "abcdef1234567890abcdef1234567890abcdef12",
    };
    expect(
      resolveDiscussionStartPointSubmission({
        workspaceMode: "worktree",
        selectedStartBranch: "feature/alpha",
        startPointPreview: selectedPreview,
      }),
    ).toEqual({
      baseRef: "feature/alpha",
      expectedStartOid: "1234567890abcdef1234567890abcdef12345678",
    });

    // Stale preview from another branch must NOT attach the wrong expectedStartOid.
    expect(
      resolveDiscussionStartPointSubmission({
        workspaceMode: "worktree",
        selectedStartBranch: "feature/beta",
        startPointPreview: selectedPreview,
      }),
    ).toEqual({
      baseRef: "feature/beta",
      expectedStartOid: undefined,
    });

    // Detached HEAD workspace preview must pin baseRef to preview.commitOid rather than falling back to stale discussion baseRef.
    expect(
      resolveDiscussionStartPointSubmission({
        workspaceMode: "worktree",
        selectedStartBranch: null,
        startPointPreview: {
          source: "workspace_head",
          branch: null,
          commitOid: "a".repeat(40),
          dirty: false,
          isDetached: true,
        },
        fallbackHeadSha: null,
      }),
    ).toEqual({
      baseRef: "a".repeat(40),
      expectedStartOid: "a".repeat(40),
    });

    // P2-5: Detached HEAD must keep currentBranch === null and never mislabel defaultBranch ("main") as current,
    // keeping "main" as an independent selectable branch.
    const detachedOptions = resolveDiscussionStartBranchOptions({
      refs: [
        { name: "main", current: false, isDefault: true, isRemote: false },
        { name: "feature/x", current: false, isDefault: false, isRemote: false },
      ],
      currentWorkspaceBranch: null,
      isDetached: true,
      defaultBranch: "main",
      selectedStartBranch: null,
    });
    expect(detachedOptions.currentBranch).toBeNull();
    expect(detachedOptions.options).toEqual([
      { name: "main", isCurrent: false, isDefault: true },
      { name: "feature/x", isCurrent: false, isDefault: false },
    ]);
    // Even without explicit isDetached flag, when no ref is current, defaultBranch must not become currentBranch.
    const unknownCurrentOptions = resolveDiscussionStartBranchOptions({
      refs: [{ name: "main", current: false, isDefault: true, isRemote: false }],
      currentWorkspaceBranch: null,
      defaultBranch: "main",
    });
    expect(unknownCurrentOptions.currentBranch).toBeNull();

    // P2-6: Start-point submit gate blocks while preview is pending, errored, unavailable, missing commitOid, or stale.
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: true,
        selectedStartBranch: null,
        preview: null,
        previewLoading: true,
      }),
    ).toEqual({ blocked: true, reason: "loading" });
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: true,
        selectedStartBranch: "feature/alpha",
        preview: {
          source: "unavailable",
          branch: null,
          commitOid: null,
          dirty: null,
          isDetached: false,
        },
        previewLoading: false,
      }),
    ).toEqual({ blocked: true, reason: "unavailable" });
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: true,
        selectedStartBranch: "feature/beta",
        preview: selectedPreview,
        previewLoading: false,
      }),
    ).toEqual({ blocked: true, reason: "stale_preview" });
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: true,
        selectedStartBranch: null,
        preview: selectedPreview,
        previewLoading: false,
      }),
    ).toEqual({ blocked: true, reason: "stale_preview" });
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: true,
        selectedStartBranch: "feature/alpha",
        preview: selectedPreview,
        previewLoading: false,
      }),
    ).toEqual({ blocked: false, reason: null });
    expect(
      resolveDiscussionWorktreeStartSubmitGate({
        isWorktreeNew: false,
        selectedStartBranch: "feature/alpha",
        preview: null,
        previewLoading: true,
      }),
    ).toEqual({ blocked: false, reason: null });

    // P2-6: Unavailable preview with no workspace HEAD never fabricates a baseRef or expectedStartOid.
    expect(
      resolveDiscussionStartPointSubmission({
        workspaceMode: "worktree",
        selectedStartBranch: null,
        startPointPreview: {
          source: "unavailable",
          branch: null,
          commitOid: null,
          dirty: null,
          isDetached: false,
        },
        fallbackHeadSha: null,
      }),
    ).toEqual({
      baseRef: undefined,
      expectedStartOid: undefined,
    });

    // Root/local workspace drops baseRef and expectedStartOid.
    expect(
      resolveDiscussionStartPointSubmission({
        workspaceMode: "local",
        selectedStartBranch: "feature/alpha",
        startPointPreview: selectedPreview,
      }),
    ).toEqual({
      baseRef: undefined,
      expectedStartOid: undefined,
    });

    // Autopilot surfaces deliveryCompareBase distinction when start branch differs from delivery target.
    expect(resolveAutopilotDeliveryCompareDistinction(selectedPreview)).toEqual({
      show: true,
      startLabel: "feature/alpha",
      compareRef: "main",
      compareShortOid: "abcdef1",
    });
    expect(
      resolveAutopilotDeliveryCompareDistinction({
        source: "workspace_head",
        branch: "main",
        commitOid: "abcdef1234567890abcdef1234567890abcdef12",
        dirty: false,
        isDetached: false,
        defaultBranch: "main",
        deliveryCompareRef: "main",
        deliveryCompareOid: "abcdef1234567890abcdef1234567890abcdef12",
      }),
    ).toEqual({
      show: false,
      startLabel: null,
      compareRef: null,
      compareShortOid: null,
    });

    // Dispatch forwards both baseRef and expectedStartOid to startDiscussionImplementation.
    const capturedInputs: WorkflowStartDiscussionImplementationInput[] = [];
    const deps: DiscussionImplementationDispatchDeps = {
      hasOperatePermission: () => true,
      supportsMemberMemoryFork: () => true,
      createIdempotencyKey: () => "idem-start-branch",
      createNewTurnMetadata: () => ({
        commandId: "cmd-1",
        messageId: "msg-1",
        threadId: "t-new",
        createdAt: "2026-01-01T00:00:00Z",
      }),
      createContinueMetadata: () => ({
        commandId: "cmd-2",
        messageId: "msg-2",
        createdAt: "2026-01-01T00:00:00Z",
      }),
      startDiscussionImplementation: async (payload) => {
        capturedInputs.push(payload.input);
        return {
          ok: true,
          value: {
            threadId: ThreadId.make("t-new"),
            inheritanceMode: "fresh",
          } as WorkflowStartDiscussionImplementationResult,
        };
      },
      startLegacyNewTurn: async () => ({ ok: true, value: undefined }),
      startContinueTurn: async () => ({ ok: true, value: undefined }),
      armLiveActivity: () => {},
      rememberSource: () => {},
      markSourceLinked: () => {},
      refreshWorkflowRun: async () => {},
      linkLegacyImplementationInBackground: () => {},
    };
    const launched = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: EnvironmentId.make("env-1"),
        runId: "run-1",
        turn: 1,
        projectId: ProjectId.make("proj-1"),
        projectCwd: "/repo/main",
        discussionTitle: "Ship feature",
        brief: "Implement P1-2",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
        driverKind: "codex",
        workspaceMode: "worktree",
        baseRef: "feature/alpha",
        expectedStartOid: "1234567890abcdef1234567890abcdef12345678",
        useSwarm: false,
        resolve: mSource,
      },
      deps,
    );
    expect(launched.ok).toBe(true);
    expect(capturedInputs[0]?.baseRef).toBe("feature/alpha");
    expect(capturedInputs[0]?.expectedStartOid).toBe("1234567890abcdef1234567890abcdef12345678");
  });

  it("excludes collapsed completed rows from status batches so >20 completed rows never starve active rows (P2-2) and preserves Autopilot OID fallback (P2-4)", () => {
    const makeImpl = (idx: number) =>
      ({
        link: {
          threadId: ThreadId.make(`impl-${idx}`),
          turn: idx,
          linkedAt: "2026-01-01T00:00:00Z",
        },
        status: "ready" as const,
        isLive: true,
        isRunning: false,
        isSettled: false,
        canContinue: true,
        canReview: true,
        thread: {
          id: ThreadId.make(`impl-${idx}`),
          title: `Impl ${idx}`,
          branch: `feature/impl-${idx}`,
          worktreePath: `/repo/wt-${idx}`,
          deletedAt: null,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          runtime: null,
        },
      }) as const;

    const implementations = Array.from({ length: 24 }, (_, i) => makeImpl(i + 1));
    const cachedByThreadId = new Map<string, CachedDiscussionImplementationStatusEntry>();
    for (let i = 1; i <= 20; i += 1) {
      cachedByThreadId.set(`impl-${i}`, {
        branch: `feature/impl-${i}`,
        worktreePath: `/repo/wt-${i}`,
        compareTargetRef: null,
        status: {
          id: `impl-${i}`,
          worktreePresent: true,
          branch: `feature/impl-${i}`,
          sourceOid: "a".repeat(40),
          dirty: false,
          compareTarget: { refName: "main", oid: "b".repeat(40), source: "default_branch" },
          mergeState: "included_in_target",
          confidence: "verified_ancestry",
          aheadCount: 0,
          behindCount: 0,
          mergeInProgress: false,
          activeMergeOperationId: null,
          targetCheckoutPath: "/repo/main",
          targetBranch: "main",
          targetBranchOid: "b".repeat(40),
          targetDirty: false,
        },
      });
    }

    const legacyAutopilotOid = "d".repeat(40);
    // When Integrated subsection is collapsed, the 20 completed rows are excluded and rows 21-24 are queried immediately.
    const collapsedBatch = selectDiscussionImplementationStatusQueryItems({
      implementations,
      cachedByThreadId,
      showCompleted: false,
      projectCwd: "/repo/main",
      autopilotThreadIds: new Set(["impl-24"]),
      autopilotCompareRef: legacyAutopilotOid,
    });
    expect(collapsedBatch.map((item) => item.id)).toEqual([
      "impl-21",
      "impl-22",
      "impl-23",
      "impl-24",
    ]);
    expect(collapsedBatch.find((item) => item.id === "impl-24")?.compareTargetRef).toBe(
      legacyAutopilotOid,
    );

    // When Integrated subsection is expanded, active rows (21-24) are prioritized ahead of completed rows
    // and chunking supports >20 rows up to DISCUSSION_IMPLEMENTATION_STATUS_MAX_CHUNKED_ITEMS (100).
    const expandedBatch = selectDiscussionImplementationStatusQueryItems({
      implementations,
      cachedByThreadId,
      showCompleted: true,
      projectCwd: "/repo/main",
      autopilotThreadIds: new Set(["impl-24"]),
      autopilotCompareRef: legacyAutopilotOid,
    });
    expect(expandedBatch).toHaveLength(24);
    expect(expandedBatch.slice(0, 4).map((item) => item.id)).toEqual([
      "impl-21",
      "impl-22",
      "impl-23",
      "impl-24",
    ]);

    // P2-A: >20 active rows (25 active, none completed) are ALL included via chunked query support (row #21-#25 never starve).
    const active25 = Array.from({ length: 25 }, (_, i) => makeImpl(i + 1));
    const activeBatch = selectDiscussionImplementationStatusQueryItems({
      implementations: active25,
      cachedByThreadId: new Map(),
      showCompleted: false,
      projectCwd: "/repo/main",
      autopilotThreadIds: new Set(),
      autopilotCompareRef: null,
    });
    expect(activeBatch).toHaveLength(25);
    expect(activeBatch[20]?.id).toBe("impl-21");
    expect(activeBatch[24]?.id).toBe("impl-25");

    // P2-F: Start branch picker exposes "All branches (totalCount)" and load-more pagination beyond 100 local branches.
    expect(
      resolveDiscussionStartBranchPickerState({
        totalCount: 125,
        loadedCount: 100,
        hasMore: true,
        quickPillCount: 6,
        otherBranchCount: 99,
      }),
    ).toEqual({
      showAllBranchesButton: true,
      badgeCount: 125,
      canLoadMore: true,
    });
    expect(
      resolveDiscussionStartBranchPickerState({
        totalCount: 4,
        loadedCount: 4,
        hasMore: false,
        quickPillCount: 3,
        otherBranchCount: 3,
      }),
    ).toEqual({
      showAllBranchesButton: false,
      badgeCount: 4,
      canLoadMore: false,
    });
  });

  it("clears collapsed Integrated cache on channels-tab return so new CLI commits re-query and promote back to Active (P2-D)", () => {
    const impl = {
      link: {
        threadId: ThreadId.make("impl-integrated"),
        turn: 1,
        linkedAt: "2026-01-01T00:00:00Z",
        workspace: "worktree" as const,
      },
      status: "ready" as const,
      isLive: true,
      isRunning: false,
      isSettled: false,
      canContinue: true,
      canReview: true,
      thread: {
        id: ThreadId.make("impl-integrated"),
        title: "Feature A",
        branch: "feature/a",
        worktreePath: "/repo/wt-a",
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        runtime: null,
      },
    };
    const mergedStatus: VcsImplementationStatusItem = {
      id: "impl-integrated",
      worktreePresent: true,
      branch: "feature/a",
      sourceOid: "a".repeat(40),
      dirty: false,
      compareTarget: { refName: "main", oid: "b".repeat(40), source: "default_branch" },
      mergeState: "included_in_target",
      confidence: "verified_ancestry",
      aheadCount: 0,
      behindCount: 0,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo/main",
      targetBranch: "main",
      targetBranchOid: "b".repeat(40),
      targetDirty: false,
    };

    const firstSuccess = { _tag: "Success", seq: 1 };
    const cachedAfterMerge = mergeDiscussionImplementationStatusCache({
      current: createEmptyDiscussionImplementationStatusCache(),
      successResult: firstSuccess,
      items: [mergedStatus],
      implementations: [impl],
      autopilotThreadIds: new Set(),
      autopilotCompareRef: null,
    });

    // While collapsed on channels tab, the verified Integrated row is excluded from subsequent batches.
    expect(
      selectDiscussionImplementationStatusQueryItems({
        implementations: [impl],
        cachedByThreadId: cachedAfterMerge.map,
        showCompleted: false,
        projectCwd: "/repo/main",
        autopilotThreadIds: new Set(),
        autopilotCompareRef: null,
      }),
    ).toEqual([]);
    expect(
      partitionDiscussionImplementationRows(
        [impl],
        (row) => cachedAfterMerge.map.get(row.link.threadId)?.status,
      ).completed.map((row) => row.link.threadId),
    ).toEqual([ThreadId.make("impl-integrated")]);

    // Switching back to channels tab resets the cache map while remembering already-consumed
    // success references so stale pre-invalidation `previousSuccess` results cannot re-collapse
    // the row while refetch is pending (R4-P2-4).
    const resetCache = resetDiscussionImplementationStatusCache(cachedAfterMerge, null);
    expect(shouldApplyDiscussionImplementationStatusResult(resetCache, null)).toBe(false);
    expect(shouldApplyDiscussionImplementationStatusResult(resetCache, firstSuccess)).toBe(false);
    const reQueried = selectDiscussionImplementationStatusQueryItems({
      implementations: [impl],
      cachedByThreadId: resetCache.map,
      showCompleted: false,
      projectCwd: "/repo/main",
      autopilotThreadIds: new Set(),
      autopilotCompareRef: null,
    });
    expect(reQueried.map((item) => item.id)).toEqual(["impl-integrated"]);

    // Fresh settled status with new CLI commits applies and promotes the row back into Active.
    const freshSuccess = { _tag: "Success", seq: 2 };
    expect(shouldApplyDiscussionImplementationStatusResult(resetCache, freshSuccess)).toBe(true);
    const freshWithNewCommits: VcsImplementationStatusItem = {
      ...mergedStatus,
      sourceOid: "c".repeat(40),
      mergeState: "not_in_target_history",
      aheadCount: 2,
    };
    const updatedCache = mergeDiscussionImplementationStatusCache({
      current: resetCache,
      successResult: freshSuccess,
      items: [freshWithNewCommits],
      implementations: [impl],
      autopilotThreadIds: new Set(),
      autopilotCompareRef: null,
    });
    const reparti = partitionDiscussionImplementationRows(
      [impl],
      (row) => updatedCache.map.get(row.link.threadId)?.status,
    );
    expect(reparti.active.map((row) => row.link.threadId)).toEqual([
      ThreadId.make("impl-integrated"),
    ]);
    expect(reparti.completed).toEqual([]);

    // R5-P2-5: 1,000 refreshes keep retained successResult references strictly bounded (<= 4)
    // while still rejecting both recent and older timestamped stale `previousSuccess` payloads.
    let stressCache = createEmptyDiscussionImplementationStatusCache();
    const earliestTimestampedSuccess = { _tag: "Success", timestamp: 1_000, seq: 0 };
    let latestTimestampedSuccess = earliestTimestampedSuccess;
    for (let i = 0; i < 1_000; i += 1) {
      const nextResult =
        i === 0 ? earliestTimestampedSuccess : { _tag: "Success", timestamp: 1_000 + i, seq: i };
      expect(shouldApplyDiscussionImplementationStatusResult(stressCache, nextResult)).toBe(true);
      stressCache = mergeDiscussionImplementationStatusCache({
        current: stressCache,
        successResult: nextResult,
        items: [mergedStatus],
        implementations: [impl],
        autopilotThreadIds: new Set(),
        autopilotCompareRef: null,
      });
      latestTimestampedSuccess = nextResult;
      stressCache = resetDiscussionImplementationStatusCache(stressCache, nextResult);
      expect(stressCache.recentSuccessResults.length).toBeLessThanOrEqual(
        MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS,
      );
    }
    expect(stressCache.recentSuccessResults.length).toBe(
      MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS,
    );
    expect(
      shouldApplyDiscussionImplementationStatusResult(stressCache, latestTimestampedSuccess),
    ).toBe(false);
    expect(
      shouldApplyDiscussionImplementationStatusResult(stressCache, earliestTimestampedSuccess),
    ).toBe(false);
    // Same-millisecond brand-new settled result is still accepted after reset.
    expect(
      shouldApplyDiscussionImplementationStatusResult(stressCache, {
        _tag: "Success",
        timestamp: latestTimestampedSuccess.timestamp,
        seq: 1_001,
      }),
    ).toBe(true);

    // Opaque success results without timestamps also stay strictly bounded at <= 4 across 1,000 resets.
    let opaqueCache = createEmptyDiscussionImplementationStatusCache();
    let lastOpaque = { _tag: "Success", seq: 0 };
    for (let i = 0; i < 1_000; i += 1) {
      const nextOpaque = { _tag: "Success", seq: i };
      opaqueCache = mergeDiscussionImplementationStatusCache({
        current: opaqueCache,
        successResult: nextOpaque,
        items: [mergedStatus],
        implementations: [impl],
        autopilotThreadIds: new Set(),
        autopilotCompareRef: null,
      });
      opaqueCache = resetDiscussionImplementationStatusCache(opaqueCache, null);
      lastOpaque = nextOpaque;
    }
    expect(opaqueCache.recentSuccessResults.length).toBe(
      MAX_TRACKED_IMPLEMENTATION_STATUS_SUCCESS_RESULTS,
    );
    expect(shouldApplyDiscussionImplementationStatusResult(opaqueCache, lastOpaque)).toBe(false);
  });

  it("preserves conflict view on refresh error, retains conflictedPaths on same conflict, exits on resolution, and cancels abort confirmation across operationId changes (P2-G + NEW-P1-1)", () => {
    const conflictA: VcsMergeBranchResult = {
      _tag: "conflict",
      operationId: "op-A",
      targetCheckoutPath: "/repo/main",
      sourceRef: "feature/a",
      targetRef: "main",
      sourceOid: "1".repeat(40),
      targetOid: "2".repeat(40),
      conflictedPaths: ["src/app.ts", "src/index.ts"],
      totalConflictedCount: 2,
      conflictedPathsTruncated: false,
    };
    const baseStatus: VcsImplementationStatusItem = {
      id: "impl-1",
      worktreePresent: true,
      branch: "feature/a",
      sourceOid: "1".repeat(40),
      dirty: false,
      compareTarget: { refName: "main", oid: "2".repeat(40), source: "default_branch" },
      mergeState: "not_in_target_history",
      confidence: "verified_ancestry",
      aheadCount: 1,
      behindCount: 1,
      mergeInProgress: false,
      activeMergeOperationId: null,
      targetCheckoutPath: "/repo/main",
      targetBranch: "main",
      targetBranchOid: "2".repeat(40),
      targetDirty: false,
    };

    const initialConflictState = {
      operationId: "op-A",
      status: baseStatus,
      refreshing: false,
      error: null as string | null,
      result: conflictA as VcsMergeBranchResult | null,
      confirmingAbort: {
        targetCheckoutPath: "/repo/main",
        operationId: "op-A",
      },
    };

    // 1. Refresh start must NOT prematurely clear conflict `result`.
    const refreshingState = applyDiscussionMergeSheetRefreshStart(initialConflictState);
    expect(refreshingState.refreshing).toBe(true);
    expect(refreshingState.result).toEqual(conflictA);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: refreshingState.result,
        status: refreshingState.status,
      }).isConflictView,
    ).toBe(true);

    // 2. Refresh error preserves conflict view, conflictedPaths, and keeps Merge disabled.
    const erroredState = applyDiscussionMergeSheetRefreshError(refreshingState, "Network timeout");
    expect(erroredState.refreshing).toBe(false);
    expect(erroredState.error).toBe("Network timeout");
    expect(erroredState.result).toEqual(conflictA);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: erroredState.result,
        status: erroredState.status,
      }),
    ).toMatchObject({
      isConflictView: true,
      operationId: "op-A",
      conflictResult: { conflictedPaths: ["src/app.ts", "src/index.ts"] },
    });

    // 3. Same-conflict refresh preserves `conflictedPaths` and keeps matching abort confirmation.
    const sameConflictNext = applyDiscussionMergeSheetRefreshSuccess(refreshingState, {
      nextStatus: {
        ...baseStatus,
        mergeInProgress: true,
        activeMergeOperationId: "op-A",
      },
      fallbackOperationId: "op-fallback",
    });
    expect(sameConflictNext.result).toEqual(conflictA);
    expect(sameConflictNext.confirmingAbort).toEqual({
      targetCheckoutPath: "/repo/main",
      operationId: "op-A",
    });
    expect(
      isDiscussionMergeAbortConfirmationActive({
        confirmingAbort: sameConflictNext.confirmingAbort,
        targetCheckoutPath: "/repo/main",
        operationId: "op-A",
      }),
    ).toBe(true);

    // 4. Refresh switching from conflict A -> conflict B clears A's conflictedPaths AND cancels abort confirmation for A.
    const conflictBNext = applyDiscussionMergeSheetRefreshSuccess(sameConflictNext, {
      nextStatus: {
        ...baseStatus,
        mergeInProgress: true,
        activeMergeOperationId: "op-B",
      },
      fallbackOperationId: "op-fallback",
    });
    expect(conflictBNext.result).toBeNull();
    expect(conflictBNext.confirmingAbort).toBeNull();
    expect(
      isDiscussionMergeAbortConfirmationActive({
        confirmingAbort: conflictBNext.confirmingAbort,
        targetCheckoutPath: "/repo/main",
        operationId: "op-B",
      }),
    ).toBe(false);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: conflictBNext.result,
        status: conflictBNext.status,
      }),
    ).toMatchObject({
      isConflictView: true,
      conflictResult: null,
      operationId: "op-B",
    });

    // 5. Refresh returning same operationId with a different targetCheckoutPath (/repo/main -> /repo/other)
    // clears old conflict outcome & conflictedPaths, cancels confirmingAbort, and targets /repo/other (R4-P2-3).
    const switchedCheckoutNext = applyDiscussionMergeSheetRefreshSuccess(sameConflictNext, {
      nextStatus: {
        ...baseStatus,
        mergeInProgress: true,
        activeMergeOperationId: "op-A",
        targetCheckoutPath: "/repo/other",
      },
      fallbackOperationId: "op-fallback",
    });
    expect(switchedCheckoutNext.result).toBeNull();
    expect(switchedCheckoutNext.confirmingAbort).toBeNull();
    expect(
      isDiscussionMergeAbortConfirmationActive({
        confirmingAbort: switchedCheckoutNext.confirmingAbort,
        targetCheckoutPath: "/repo/other",
        operationId: "op-A",
      }),
    ).toBe(false);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: switchedCheckoutNext.result,
        status: switchedCheckoutNext.status,
      }),
    ).toMatchObject({
      isConflictView: true,
      conflictResult: null,
      targetCheckoutPath: "/repo/other",
      operationId: "op-A",
    });

    // 6. Refresh returning an unverified repo probe failure (confidence: "unknown", targetCheckoutPath: null,
    // mergeInProgress: false) preserves conflict view & conflictedPaths, cancels confirmingAbort, and surfaces error (R4-P2-6).
    const unverifiedProbeError =
      "Could not verify Git status for this merge. Refresh and try again.";
    const unverifiedStatus: VcsImplementationStatusItem = {
      ...baseStatus,
      confidence: "unknown",
      mergeState: "unknown",
      targetCheckoutPath: null,
      mergeInProgress: false,
      activeMergeOperationId: null,
    };
    const unverifiedProbeNext = applyDiscussionMergeSheetRefreshSuccess(sameConflictNext, {
      nextStatus: unverifiedStatus,
      fallbackOperationId: "op-fallback",
      unverifiedStatusError: unverifiedProbeError,
    });
    expect(unverifiedProbeNext.refreshing).toBe(false);
    expect(unverifiedProbeNext.result).toEqual(conflictA);
    expect(unverifiedProbeNext.confirmingAbort).toBeNull();
    expect(unverifiedProbeNext.error).toBe(unverifiedProbeError);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: unverifiedProbeNext.result,
        status: unverifiedProbeNext.status,
      }),
    ).toMatchObject({
      isConflictView: true,
      operationId: "op-A",
      conflictResult: { conflictedPaths: ["src/app.ts", "src/index.ts"] },
    });

    // Also preserves ambient status-only conflict view (result === null, status.mergeInProgress === true) on unverified probe.
    const statusOnlyConflictState = {
      operationId: "op-A",
      status: {
        ...baseStatus,
        mergeInProgress: true,
        activeMergeOperationId: "op-A",
      },
      refreshing: true,
      error: null as string | null,
      result: null as VcsMergeBranchResult | null,
      confirmingAbort: {
        targetCheckoutPath: "/repo/main",
        operationId: "op-A",
      },
    };
    const statusOnlyUnverified = applyDiscussionMergeSheetRefreshSuccess(statusOnlyConflictState, {
      nextStatus: unverifiedStatus,
      fallbackOperationId: "op-fallback",
      unverifiedStatusError: unverifiedProbeError,
    });
    expect(statusOnlyUnverified.confirmingAbort).toBeNull();
    expect(statusOnlyUnverified.error).toBe(unverifiedProbeError);
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: statusOnlyUnverified.result,
        status: statusOnlyUnverified.status,
      }),
    ).toMatchObject({
      isConflictView: true,
      targetCheckoutPath: "/repo/main",
      operationId: "op-A",
    });

    // 7. Refresh after external resolution/abort (`mergeInProgress: false` on verified checkout) exits conflict mode cleanly.
    const resolvedNext = applyDiscussionMergeSheetRefreshSuccess(sameConflictNext, {
      nextStatus: {
        ...baseStatus,
        mergeInProgress: false,
        activeMergeOperationId: null,
      },
      fallbackOperationId: "op-fresh",
    });
    expect(resolvedNext.result).toBeNull();
    expect(resolvedNext.confirmingAbort).toBeNull();
    expect(resolvedNext.operationId).toBe("op-fresh");
    expect(
      resolveDiscussionMergeSheetActiveConflict({
        result: resolvedNext.result,
        status: resolvedNext.status,
      }).isConflictView,
    ).toBe(false);
  });

  it("excludes cleaned-up worktree threads from Continue defaults in Implement and Autopilot (NEW-P1-2)", () => {
    const cleanedWorktreeId = ThreadId.make("impl-cleaned-wt");
    const legacyCleanedId = ThreadId.make("impl-legacy-cleaned");
    const makeStep = (
      index: number,
      link: DiscussionImplementationLink,
    ): Pick<WorkflowStep, "name" | "status" | "result"> => ({
      name: discussionImplStep(index),
      status: "completed",
      result: JSON.stringify(link),
    });

    const threadsById = new Map<ThreadId, DiscussionImplementationThreadShell>([
      [
        cleanedWorktreeId,
        {
          id: cleanedWorktreeId,
          title: "Cleaned worktree thread",
          branch: "feature/cleaned",
          worktreePath: null,
          deletedAt: null,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          runtime: null,
        },
      ],
      [
        legacyCleanedId,
        {
          id: legacyCleanedId,
          title: "Legacy cleaned worktree thread",
          branch: "feature/legacy",
          worktreePath: null,
          deletedAt: null,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          runtime: null,
        },
      ],
    ]);

    const resolved = resolveDiscussionLinkableImplementations({
      steps: [
        makeStep(1, {
          threadId: cleanedWorktreeId,
          turn: 1,
          linkedAt: "2026-01-01T00:00:00Z",
          workspace: "worktree",
        }),
        makeStep(2, {
          threadId: legacyCleanedId,
          turn: 2,
          linkedAt: "2026-01-01T00:01:00Z",
        }),
      ],
      threadsById,
    });

    expect(resolved.implementations.every((item) => item.canContinue === false)).toBe(true);
    expect(resolved.implementations.every((item) => item.canReview === false)).toBe(true);
    expect(resolved.continueCandidates).toEqual([]);
    expect(resolved.defaultContinueTarget).toBeNull();

    const implementDefaults = resolveDiscussionImplementSheetDefaults({
      resolved,
      activeMembers: [0],
    });
    expect(implementDefaults).toEqual({
      mode: "new",
      targetThreadId: null,
      selectedMemberIndex: 0,
    });

    const autopilotDefaults = resolveDiscussionAutopilotContinueTargets({
      supportsContinue: true,
      isEditingLiveRule: false,
      continueCandidates: resolved.continueCandidates,
      defaultContinueTarget: resolved.defaultContinueTarget,
      preferredThreadIds: [cleanedWorktreeId],
    });
    expect(autopilotDefaults).toEqual({
      continueCandidates: [],
      initialTargetMode: "new",
      initialContinueThreadId: null,
    });
  });

  it("pins verified preview commitOid on legacy non-discussionMemberFork worktree dispatch (NEW-P2-1)", async () => {
    const legacyInputs: Array<{
      readonly bootstrap?: {
        readonly createThread?: { readonly branch?: string | null };
        readonly prepareWorktree?: { readonly baseBranch?: string };
      };
    }> = [];
    const deps: DiscussionImplementationDispatchDeps = {
      hasOperatePermission: () => true,
      supportsMemberMemoryFork: () => false,
      createIdempotencyKey: () => "idem-legacy",
      createNewTurnMetadata: () => ({
        commandId: "cmd-legacy-1",
        messageId: "msg-legacy-1",
        threadId: "t-legacy-1",
        createdAt: "2026-01-01T00:00:00Z",
      }),
      createContinueMetadata: () => ({
        commandId: "cmd-legacy-2",
        messageId: "msg-legacy-2",
        createdAt: "2026-01-01T00:00:00Z",
      }),
      startDiscussionImplementation: async () => {
        throw new Error("should not call fork endpoint on legacy server");
      },
      startLegacyNewTurn: async (payload) => {
        legacyInputs.push(payload.input as (typeof legacyInputs)[number]);
        return { ok: true, value: undefined };
      },
      startContinueTurn: async () => ({ ok: true, value: undefined }),
      armLiveActivity: () => {},
      rememberSource: () => {},
      markSourceLinked: () => {},
      refreshWorkflowRun: async () => {},
      linkLegacyImplementationInBackground: () => {},
    };

    const previewCommitA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const launched = await executeDiscussionImplementationDispatch(
      {
        mode: "new",
        environmentId: EnvironmentId.make("env-1"),
        runId: "run-1",
        turn: 1,
        projectId: ProjectId.make("proj-1"),
        projectCwd: "/repo/main",
        discussionTitle: "Ship feature",
        brief: "Implement on legacy server",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        runtimeMode: "full-access",
        driverKind: "codex",
        workspaceMode: "worktree",
        baseRef: "release",
        expectedStartOid: previewCommitA,
        useSwarm: false,
        resolve: mSource,
      },
      deps,
    );

    expect(launched.ok).toBe(true);
    expect(legacyInputs).toHaveLength(1);
    expect(legacyInputs[0]?.bootstrap?.prepareWorktree?.baseBranch).toBe(previewCommitA);
    expect(legacyInputs[0]?.bootstrap?.createThread?.branch).toBe(previewCommitA);
  });

  it("keeps discussionDestructiveStateSnapshot stable across loaded-window changes while catching real totalTurns changes", () => {
    const run = {
      status: "running",
      detail: "agent reply-24-0-0",
      updatedAt: "2026-06-01T10:25:00.000Z",
      endedAt: null,
      tags: [],
    } as unknown as WorkflowRunDetail["run"];
    const tailOnlySnap = discussionDestructiveStateSnapshot({
      run,
      steps: [
        { name: "message-23", status: "completed" },
        { name: "message-24", status: "completed" },
        { name: "reply-24-0-0", status: "running" },
      ],
      discussionHistory: { totalTurns: 25 },
      queuedDiscussion: null,
    });

    // Loading earlier rounds adds many steps and message-* entries without changing totalTurns or run state.
    expect(
      isDestructiveSnapshotUnchanged(tailOnlySnap, {
        run,
        steps: [
          { name: "message-10", status: "completed" },
          { name: "reply-10-0-0", status: "completed" },
          { name: "message-11", status: "completed" },
          { name: "reply-11-0-0", status: "completed" },
          { name: "message-23", status: "completed" },
          { name: "message-24", status: "completed" },
          { name: "reply-24-0-0", status: "running" },
        ],
        discussionHistory: { totalTurns: 25 },
        queuedDiscussion: null,
      }),
    ).toBe(true);

    // Collapsing back to a narrower tail still matches the expanded snapshot.
    const expandedSnap = discussionDestructiveStateSnapshot({
      run,
      steps: [
        { name: "message-1", status: "completed" },
        { name: "message-2", status: "completed" },
        { name: "message-24", status: "completed" },
      ],
      discussionHistory: { totalTurns: 25 },
      queuedDiscussion: null,
    });
    expect(
      isDestructiveSnapshotUnchanged(expandedSnap, {
        run,
        steps: [{ name: "message-24", status: "completed" }],
        discussionHistory: { totalTurns: 25 },
        queuedDiscussion: null,
      }),
    ).toBe(true);

    // A genuine remote turn advancing totalTurns MUST fail the guard.
    expect(
      isDestructiveSnapshotUnchanged(tailOnlySnap, {
        run,
        steps: [{ name: "message-25", status: "completed" }],
        discussionHistory: { totalTurns: 26 },
        queuedDiscussion: null,
      }),
    ).toBe(false);
  });

  it("uses discussionHistory.turnIndex for implementation target turn, reviewed check, and source verification", () => {
    const turnIndex: DiscussionHistoryMeta["turnIndex"] = [
      {
        turn: 0,
        visibility: "single",
        audience: [0],
        scope: "0",
        automatic: false,
        questionPreview: "Private kickoff",
        startedAt: "2026-06-01T10:00:00.000Z",
        endedAt: "2026-06-01T10:00:10.000Z",
        replyCount: 1,
        hasSummary: false,
        isRunning: false,
      },
      {
        turn: 1,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Design bounded discussion pagination",
        startedAt: "2026-06-01T10:01:00.000Z",
        endedAt: "2026-06-01T10:01:20.000Z",
        replyCount: 2,
        hasSummary: true,
        summaryStatus: "completed",
        isRunning: false,
      },
      {
        turn: 2,
        visibility: "public",
        scope: "public",
        automatic: false,
        questionPreview: "Review implementation diff",
        startedAt: "2026-06-01T10:02:00.000Z",
        endedAt: "2026-06-01T10:02:20.000Z",
        replyCount: 2,
        hasSummary: false,
        isRunning: false,
        hasEffectiveReview: true,
      },
      {
        turn: 15,
        visibility: "single",
        audience: [0],
        scope: "0",
        automatic: false,
        questionPreview: "Follow-up private note",
        startedAt: "2026-06-01T10:15:00.000Z",
        endedAt: "2026-06-01T10:15:10.000Z",
        replyCount: 1,
        hasSummary: false,
        isRunning: false,
      },
    ];
    const discussionHistory: DiscussionHistoryMeta = {
      totalTurns: 16,
      loadedTurns: [15],
      oldestLoadedTurn: 15,
      hasMoreEarlier: true,
      turnIndex,
      memberLatestThreads: [],
    };

    // Even when all loaded turns are private (publicTurns = []), turnIndex resolves the latest public turn.
    expect(
      selectDiscussionImplementationTargetTurn({
        publicTurns: [],
        discussionHistory,
      }),
    ).toBe(2);
    expect(
      selectDiscussionImplementationTargetTurn({
        publicTurns: [],
        requestedTurn: 1,
        discussionHistory,
      }),
    ).toBe(1);
    expect(
      selectDiscussionImplementationTargetTurn({
        publicTurns: [],
        requestedTurn: 15,
        discussionHistory,
      }),
    ).toBeNull();

    const implThreadId = ThreadId.make("thread:discussion-impl:bounded-1");
    const implLink: DiscussionImplementationLink = {
      threadId: implThreadId,
      turn: 1,
      linkedAt: "2026-06-01T10:01:30.000Z",
      member: 0,
      label: "Codex",
    };
    const reviewStep: WorkflowStep = {
      name: discussionReviewStep(2),
      kind: "step",
      status: "completed",
      attempts: 1,
      environmentId: null,
      threadId: null,
      said: null,
      detail: null,
      startedAt: "2026-06-01T10:02:00.000Z",
      endedAt: "2026-06-01T10:02:01.000Z",
      result: {
        threadId: implThreadId,
        reviewed: true,
        createdAt: "2026-06-01T10:02:00.000Z",
        targetOid: "1234567890abcdef",
        compareBase: null,
        snapshotRef: null,
        branch: "feat/bounded",
        dirty: false,
        memberSync: {},
      } satisfies DiscussionReviewSnapshot,
    };

    // Without reply-2-* steps loaded, discussionHistory.turnIndex[2].hasEffectiveReview marks it reviewed.
    expect(isDiscussionImplementationReviewed({ link: implLink }, [reviewStep])).toBe(false);
    expect(
      isDiscussionImplementationReviewed({ link: implLink }, [reviewStep], discussionHistory),
    ).toBe(true);

    // verifyDiscussionImplementationSource resolves the public title and stageReviewTurn from turnIndex.
    const envId = EnvironmentId.make("env-bounded");
    const projId = ProjectId.make("proj-bounded");
    const verified = verifyDiscussionImplementationSource({
      candidate: {
        environmentId: envId,
        runId: "run-bounded",
        title: "Private kickoff",
        projectId: projId,
        isRemembered: false,
      },
      threadId: implThreadId,
      threadEnvironmentId: envId,
      threadProjectId: projId,
      detail: {
        run: {
          runId: "run-bounded",
          workflow: DISCUSSION_WORKFLOW,
          version: 1,
          title: "Private kickoff",
          status: "waiting",
          detail: discussionMessageStep(16),
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          tags: [],
          startedAt: "2026-06-01T10:00:00.000Z",
          updatedAt: "2026-06-01T10:15:10.000Z",
          endedAt: null,
        },
        discussion: {
          mode: "chat",
          project: String(projId),
          question: "Private kickoff",
          participants: [
            {
              name: "Codex",
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
          ],
          chat: {
            visibility: "single",
            audience: [0],
            recipients: [0],
            automatic: false,
            quotes: [],
          },
        },
        steps: [
          {
            name: discussionImplStep(1),
            kind: "activity",
            status: "completed",
            attempts: 1,
            environmentId: null,
            threadId: null,
            said: null,
            detail: null,
            startedAt: "2026-06-01T10:01:30.000Z",
            endedAt: "2026-06-01T10:01:30.000Z",
            result: implLink,
          },
          reviewStep,
        ],
        references: [],
        discussionHistory,
      } as unknown as WorkflowRunDetail,
      detailPending: false,
      fallbackTitle: "Multi-agent discussion",
    });

    expect(verified).not.toBeNull();
    expect(verified?.title).toBe("Design bounded discussion pagination");
    expect(verified?.stageReviewTurn).toBe(2);
  });

  it("gates historical member memory lookup, out-of-window implement summary loading, and independent inherited context counts (P2-4, P2-5, P2-7)", () => {
    const history: DiscussionHistoryMeta = {
      totalTurns: 21,
      loadedTurns: [12, 18, 20],
      oldestLoadedTurn: 12,
      hasMoreEarlier: true,
      turnIndex: [
        {
          turn: 0,
          visibility: "single",
          audience: [0],
          scope: "0",
          automatic: false,
          questionPreview: "Private kickoff",
          startedAt: "2026-06-01T10:00:00.000Z",
          endedAt: "2026-06-01T10:00:10.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
        },
        {
          turn: 2,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Early architecture round",
          startedAt: "2026-06-01T10:02:00.000Z",
          endedAt: "2026-06-01T10:02:20.000Z",
          replyCount: 2,
          hasSummary: true,
          summaryStatus: "completed",
          isRunning: false,
        },
        {
          turn: 4,
          visibility: "independent",
          scope: "public",
          automatic: false,
          questionPreview: "Independent brainstorm",
          startedAt: "2026-06-01T10:04:00.000Z",
          endedAt: "2026-06-01T10:04:20.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
          independentReplyMembers: [0],
        },
        {
          turn: 12,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Midpoint plan",
          startedAt: "2026-06-01T10:12:00.000Z",
          endedAt: "2026-06-01T10:12:20.000Z",
          replyCount: 2,
          hasSummary: false,
          isRunning: false,
        },
        {
          turn: 18,
          visibility: "public",
          scope: "public",
          automatic: false,
          questionPreview: "Latest public round",
          startedAt: "2026-06-01T10:18:00.000Z",
          endedAt: "2026-06-01T10:18:20.000Z",
          replyCount: 2,
          hasSummary: true,
          summaryStatus: "completed",
          isRunning: false,
        },
      ],
      memberLatestThreads: [],
    };

    // P2-4: unloaded public Turn 2 <= throughTurn 12 requires historical memory fetch; throughTurn 0 (only private) does not.
    expect(
      needsHistoricalDiscussionMemberMemory({ discussionHistory: history, throughTurn: 12 }),
    ).toBe(true);
    expect(
      needsHistoricalDiscussionMemberMemory({ discussionHistory: history, throughTurn: 0 }),
    ).toBe(false);
    // Loading state preserves user's inheritMemberMemory preference and blocks submit until checked.
    const loadingToggle = resolveDiscussionMemberMemoryToggleState({
      selectedMemberIndex: 0,
      customModelSelection: null,
      inheritMemberMemory: true,
      eligibility: new Map(),
      loading: true,
    });
    expect(loadingToggle).toMatchObject({
      reason: "loading",
      disabled: false,
      blocksSubmit: true,
      effectiveInheritMemberMemory: true,
    });

    // Query failed with newer public reply after cutoff (Turn 18 > throughTurn 12):
    // must surface "error" + block submit instead of falling back to ineligible-member/false.
    const cutoffDiscussion: DiscussionInput = {
      mode: "chat",
      project: "proj-p24",
      baseRef: "main",
      question: "Private kickoff",
      participants: [
        {
          name: "Codex",
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
      ],
      chat: {
        visibility: "single",
        audience: [0],
        recipients: [0],
        automatic: false,
        quotes: [],
      },
    };
    const cutoffHistoryWithNewerReply: DiscussionHistoryMeta = {
      ...history,
      memberLatestThreads: [
        {
          member: 0,
          scope: "public",
          threadId: ThreadId.make("t-18-0"),
          environmentId: null,
          turn: 18,
          pass: 0,
          status: "completed",
          completedPublic: true,
        },
      ],
    };
    const eligibilityBeforeRetry = resolveDiscussionMemberMemoryEligibility(cutoffDiscussion, [], {
      throughTurn: 12,
      discussionHistory: cutoffHistoryWithNewerReply,
    });
    expect(eligibilityBeforeRetry.get(0)?.eligible).toBe(false);
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: true,
        eligibility: eligibilityBeforeRetry,
        error: "Network timeout",
      }),
    ).toMatchObject({
      reason: "error",
      disabled: false,
      blocksSubmit: true,
      effectiveInheritMemberMemory: true,
    });

    // User explicit opt-out and custom model remain unblocked even while the memory query errored.
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: false,
        eligibility: eligibilityBeforeRetry,
        error: "Network timeout",
      }),
    ).toMatchObject({
      reason: "error",
      disabled: false,
      blocksSubmit: false,
      effectiveInheritMemberMemory: false,
    });
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: null,
        customModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
        inheritMemberMemory: true,
        eligibility: eligibilityBeforeRetry,
        error: "Network timeout",
      }),
    ).toMatchObject({
      reason: "custom-model",
      disabled: true,
      blocksSubmit: false,
      effectiveInheritMemberMemory: false,
    });

    // Retry succeeds with historical Turn 2 memory thread -> eligible & unblocked.
    const eligibilityAfterRetry = resolveDiscussionMemberMemoryEligibility(cutoffDiscussion, [], {
      throughTurn: 12,
      discussionHistory: cutoffHistoryWithNewerReply,
      memberMemoryThreads: [
        {
          member: 0,
          scope: "public",
          threadId: ThreadId.make("t-2-0"),
          environmentId: null,
          turn: 2,
          pass: 0,
          status: "completed",
          completedPublic: true,
        },
      ],
    });
    expect(eligibilityAfterRetry.get(0)).toMatchObject({
      eligible: true,
      latestPublicTurn: 2,
      threadId: ThreadId.make("t-2-0"),
    });
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: true,
        eligibility: eligibilityAfterRetry,
      }),
    ).toMatchObject({
      reason: "eligible",
      disabled: false,
      blocksSubmit: false,
      effectiveInheritMemberMemory: true,
    });

    // Explicit empty memberMemoryThreads: [] resolves cleanly to ineligible-member without blocking fresh submit.
    const eligibilityEmpty = resolveDiscussionMemberMemoryEligibility(cutoffDiscussion, [], {
      throughTurn: 12,
      discussionHistory: cutoffHistoryWithNewerReply,
      memberMemoryThreads: [],
    });
    expect(
      resolveDiscussionMemberMemoryToggleState({
        selectedMemberIndex: 0,
        customModelSelection: null,
        inheritMemberMemory: true,
        eligibility: eligibilityEmpty,
      }),
    ).toMatchObject({
      reason: "ineligible-member",
      disabled: true,
      blocksSubmit: false,
      effectiveInheritMemberMemory: false,
    });

    // P2-5: both undefined (menu / member-reply entry) and explicit null (turn-card chip entry)
    // must trigger a turn load when turnIndex hasSummary: true and summary-<turn> is missing.
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: undefined,
        steps: [],
        discussionHistory: history,
      }),
    ).toBe(true);
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: null,
        steps: [],
        discussionHistory: history,
      }),
    ).toBe(true);
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: "Preloaded summary",
        steps: [{ name: discussionSummaryStep(2), status: "completed", result: null }],
        discussionHistory: history,
      }),
    ).toBe(false);
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: null,
        steps: [{ name: discussionSummaryStep(2), status: "completed", result: null }],
        discussionHistory: history,
      }),
    ).toBe(false);
    // Stale cached v1 summary when turnIndex moved to v2 (or failed / deleted) MUST trigger reload
    // even when caller passed non-empty v1 summaryMarkdownOption!
    const historyWithV2Summary: DiscussionHistoryMeta = {
      ...history,
      turnIndex: history.turnIndex.map((entry) =>
        entry.turn === 2
          ? {
              ...entry,
              summaryUpdatedAt: "2026-06-01T10:10:00.000Z",
            }
          : entry,
      ),
    };
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: "Cached v1 summary",
        steps: [
          {
            name: discussionSummaryStep(2),
            status: "completed",
            result: null,
            startedAt: "2026-06-01T10:02:15.000Z",
            endedAt: "2026-06-01T10:02:20.000Z",
          },
        ],
        discussionHistory: historyWithV2Summary,
      }),
    ).toBe(true);
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 2,
        summaryMarkdownOption: "Fresh v2 summary",
        steps: [
          {
            name: discussionSummaryStep(2),
            status: "completed",
            result: null,
            startedAt: "2026-06-01T10:09:55.000Z",
            endedAt: "2026-06-01T10:10:00.000Z",
          },
        ],
        discussionHistory: historyWithV2Summary,
      }),
    ).toBe(false);
    // Deleted summary in turnIndex while cached step still exists -> must reconcile.
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 12,
        summaryMarkdownOption: "Deleted cached summary",
        steps: [{ name: discussionSummaryStep(12), status: "completed", result: null }],
        discussionHistory: history,
      }),
    ).toBe(true);
    // Truly no summary (Turn 12 hasSummary: false): neither null nor undefined triggers a fetch.
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 12,
        summaryMarkdownOption: undefined,
        steps: [],
        discussionHistory: history,
      }),
    ).toBe(false);
    expect(
      needsDiscussionTurnLoadForImplement({
        targetTurn: 12,
        summaryMarkdownOption: null,
        steps: [],
        discussionHistory: history,
      }),
    ).toBe(false);

    // P2-7: independent-only historical context counts for member 0, excludes member 1 and group channels.
    const independentOnlyHistory: DiscussionHistoryMeta = {
      totalTurns: 5,
      loadedTurns: [4],
      oldestLoadedTurn: 4,
      hasMoreEarlier: true,
      turnIndex: [
        {
          turn: 1,
          visibility: "independent",
          scope: "public",
          automatic: false,
          questionPreview: "Independent only",
          startedAt: "2026-06-01T10:01:00.000Z",
          endedAt: "2026-06-01T10:01:20.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
          independentReplyMembers: [0],
        },
        {
          turn: 4,
          visibility: "single",
          audience: [0],
          scope: "0",
          automatic: false,
          questionPreview: "Private follow-up",
          startedAt: "2026-06-01T10:04:00.000Z",
          endedAt: "2026-06-01T10:04:20.000Z",
          replyCount: 1,
          hasSummary: false,
          isRunning: false,
        },
      ],
      memberLatestThreads: [],
    };
    expect(discussionInheritedContextCounts([], [0], independentOnlyHistory)).toEqual({
      total: 1,
      publicCount: 0,
      independentCount: 1,
      unloadedTotal: 1,
      unloadedPublicCount: 0,
      unloadedIndependentCount: 1,
    });
    expect(discussionInheritedContextCounts([], [1], independentOnlyHistory).total).toBe(0);
    expect(discussionInheritedContextCounts([], [0, 1], independentOnlyHistory).total).toBe(0);
  });
});
