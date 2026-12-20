import { useAtomValue } from "@effect/atom-react";
import {
  deriveDiscussionStageReviewDisplay,
  isDiscussionStageReviewActive,
} from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import type { VerifiedDiscussionImplementationSource } from "./discussionHelpers";
import {
  cancelDiscussionStageReview,
  reopenAndStageDiscussionReview,
} from "./discussionImplementationActions";
import { openSourceDiscussionRoute } from "./discussionState";

const EMPTY_ZERO_ATOM = Atom.make(0).pipe(Atom.withLabel("mobile-discussion-strip:empty-zero"));

const stageReviewPendingApprovalCountAtom = Atom.family((serializedRefs: string) =>
  Atom.make((get) => {
    if (!serializedRefs) return 0;
    let count = 0;
    for (const entry of serializedRefs.split("\n")) {
      const separator = entry.indexOf("\u0000");
      if (separator <= 0) continue;
      const ref = scopeThreadRef(
        EnvironmentId.make(entry.slice(0, separator)),
        ThreadId.make(entry.slice(separator + 1)),
      );
      const pending = get(environmentThreadDetails.pendingRequestsAtom(ref));
      if (pending && (pending.approvals.length > 0 || pending.userInputs.length > 0)) {
        count += 1;
      }
    }
    return count;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`mobile-discussion-strip:stage-review-pending:${serializedRefs}`),
  ),
);

export interface DiscussionSourceThreadStripProps {
  readonly source: VerifiedDiscussionImplementationSource;
  readonly thread: EnvironmentThreadShell;
  readonly dirty: boolean;
  readonly isBusy: boolean;
}

export function DiscussionSourceThreadStrip(props: DiscussionSourceThreadStripProps) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const barOverlap = useBarOverlap();
  const [staging, setStaging] = useState(false);
  const [cancellingStageReview, setCancellingStageReview] = useState(false);

  const canOperate = useEnvironmentScope(props.source.environmentId, AuthOrchestrationOperateScope);
  const discussionEnded = props.source.discussionEnded;
  const canStageOrReopen = !discussionEnded || props.source.canReopen;
  const displayTitle = props.source.title.trim() || gt`Discussion`;
  const isRunning = props.isBusy || threadRuntimeIsActive(props.thread.runtime);
  const activeStageReview =
    props.source.stageReview && isDiscussionStageReviewActive(props.source.stageReview)
      ? props.source.stageReview
      : null;
  const serializedStageReviewActiveRefs =
    activeStageReview?.status === "reviewing" &&
    props.source.stageReviewActiveThreadRefs &&
    props.source.stageReviewActiveThreadRefs.length > 0
      ? props.source.stageReviewActiveThreadRefs
          .map((ref) => `${String(ref.environmentId)}\u0000${String(ref.threadId)}`)
          .join("\n")
      : "";
  const stageReviewPendingApprovalCount = useAtomValue(
    serializedStageReviewActiveRefs
      ? stageReviewPendingApprovalCountAtom(serializedStageReviewActiveRefs)
      : EMPTY_ZERO_ATOM,
  );
  const latestRunId = props.thread.latestRun?.runId ?? null;
  const failedStageReview =
    !activeStageReview &&
    !isRunning &&
    props.source.stageReview?.status === "failed" &&
    (props.source.stageReview.implementationRunId === undefined ||
      latestRunId === null ||
      latestRunId === props.source.stageReview.implementationRunId ||
      latestRunId === props.source.stageReview.settledRunId)
      ? props.source.stageReview
      : null;
  const activeStageReviewDisplay = activeStageReview
    ? deriveDiscussionStageReviewDisplay({
        record: activeStageReview,
        progress: props.source.stageReviewProgress,
        pendingApprovalCount: stageReviewPendingApprovalCount,
        resolve: m,
      })
    : null;
  const failedStageReviewDisplay = failedStageReview
    ? deriveDiscussionStageReviewDisplay({
        record: failedStageReview,
        resolve: m,
      })
    : null;

  const handleOpenDiscussion = () => {
    void Haptics.selectionAsync();
    openSourceDiscussionRoute(navigation, props.source.environmentId, props.source.runId);
  };

  const handleOpenStageReview = () => {
    void Haptics.selectionAsync();
    openSourceDiscussionRoute(navigation, props.source.environmentId, props.source.runId, {
      focusPublic: true,
      ...(activeStageReview?.reviewTurn !== undefined
        ? { reviewTurn: activeStageReview.reviewTurn }
        : {}),
    });
  };

  const handleCancelStageReview = async () => {
    if (!activeStageReview || cancellingStageReview) return;
    void Haptics.selectionAsync();
    setCancellingStageReview(true);
    const result = await cancelDiscussionStageReview({
      environmentId: props.source.environmentId,
      runId: props.source.runId,
      reviewId: activeStageReview.reviewId,
      resolve: m,
    });
    setCancellingStageReview(false);
    if (!result.ok) {
      Dialog.alert(gt`Could not cancel stage review`, result.error);
    }
  };

  const handleReviewPress = async () => {
    if (staging) return;
    void Haptics.selectionAsync();
    setStaging(true);
    const result = await reopenAndStageDiscussionReview({
      environmentId: props.source.environmentId,
      runId: props.source.runId,
      threadId: props.thread.id,
      discussionEnded,
      verifyEndedBeforeStage: !props.source.verifiedFromDetail,
      implementerLabel:
        props.source.implementerLabel ?? props.thread.runtime?.providerName ?? props.thread.title,
      branch: props.thread.branch,
      isRootWorkspace: props.thread.worktreePath === null,
      dirty: props.dirty,
      resolve: m,
    });
    setStaging(false);
    if (!result.ok) {
      if (!result.interrupted && result.error) {
        Dialog.alert(gt`Could not open review`, result.error);
      }
      return;
    }
    openSourceDiscussionRoute(navigation, props.source.environmentId, props.source.runId);
  };

  const stripDisplay = activeStageReviewDisplay ?? failedStageReviewDisplay;
  const stripSummaryText =
    activeStageReviewDisplay?.title ??
    failedStageReviewDisplay?.description ??
    failedStageReviewDisplay?.title ??
    displayTitle;

  return (
    <View
      style={barOverlap > 0 ? { marginTop: barOverlap } : undefined}
      className={`min-h-8 flex-row items-center justify-between gap-2 border-b px-3.5 py-1 ${
        stripDisplay?.tone === "warning"
          ? "border-warning-border bg-warning/60"
          : "border-border-subtle bg-subtle/40"
      }`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open source discussion: ${{ title: displayTitle }}`}
        hitSlop={6}
        onPress={activeStageReview ? handleOpenStageReview : handleOpenDiscussion}
        className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-70"
      >
        <SymbolView
          name={
            stripDisplay?.tone === "warning"
              ? "exclamationmark.triangle"
              : "bubble.left.and.bubble.right"
          }
          size={13}
          tintColorClassName={
            stripDisplay?.tone === "warning" ? "accent-warning-foreground" : "accent-primary"
          }
        />
        <Text
          numberOfLines={failedStageReviewDisplay ? 2 : 1}
          className={`min-w-0 shrink font-t3-medium text-xs ${
            stripDisplay?.tone === "warning" ? "text-warning-foreground" : "text-foreground"
          }`}
        >
          {stripSummaryText}
        </Text>
      </Pressable>

      {activeStageReview && activeStageReviewDisplay ? (
        <View className="flex-row items-center gap-1.5">
          {activeStageReview.status === "awaiting_confirmation" ||
          activeStageReviewDisplay.tone === "warning" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`View review`}
              hitSlop={6}
              onPress={handleOpenStageReview}
              className="h-6 shrink-0 flex-row items-center justify-center rounded-full bg-primary px-2.5 py-0 active:opacity-75"
            >
              <Text className="font-t3-semibold text-2xs leading-none text-primary-foreground">
                {gt`View review`}
              </Text>
            </Pressable>
          ) : canOperate ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={activeStageReviewDisplay.stopActionLabel}
              disabled={cancellingStageReview}
              hitSlop={6}
              onPress={() => void handleCancelStageReview()}
              className="h-6 shrink-0 flex-row items-center justify-center rounded-full border border-border bg-card px-2.5 py-0 active:opacity-75"
            >
              <Text className="font-t3-medium text-2xs leading-none text-foreground-secondary">
                {activeStageReviewDisplay.stopActionLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : canOperate && canStageOrReopen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={discussionEnded ? gt`Reopen and review` : gt`Review in discussion`}
          disabled={staging}
          hitSlop={6}
          onPress={() => void handleReviewPress()}
          className={
            isRunning
              ? "h-6 shrink-0 flex-row items-center justify-center gap-1 rounded-full border border-border bg-card px-2.5 py-0 active:opacity-75"
              : "h-6 shrink-0 flex-row items-center justify-center gap-1 rounded-full bg-primary px-2.5 py-0 active:opacity-75"
          }
        >
          {staging ? (
            <AppActivityIndicator
              colorClassName={isRunning ? "accent-foreground" : "accent-primary-foreground"}
            />
          ) : (
            <>
              <Text
                className={
                  isRunning
                    ? "font-t3-semibold text-2xs leading-none text-foreground"
                    : "font-t3-semibold text-2xs leading-none text-primary-foreground"
                }
              >
                {discussionEnded
                  ? gt`Reopen & review`
                  : gt({ context: "verb, stage implementation for discussion review" })`Review`}
              </Text>
              {!discussionEnded ? (
                <SymbolView
                  name="arrow.right"
                  size={11}
                  tintColorClassName={isRunning ? "accent-foreground" : "accent-primary-foreground"}
                />
              ) : null}
            </>
          )}
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open source discussion`}
          hitSlop={6}
          onPress={handleOpenDiscussion}
          className="h-6 shrink-0 items-center justify-center px-1 py-0 active:opacity-70"
        >
          <Text className="font-t3-medium text-xs leading-none text-foreground-muted">
            {gt({ context: "verb, opens the source discussion" })`Open`}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
