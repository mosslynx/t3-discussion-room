import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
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
import type { VerifiedDiscussionImplementationSource } from "./discussionHelpers";
import { reopenAndStageDiscussionReview } from "./discussionImplementationActions";
import { openSourceDiscussionRoute } from "./discussionState";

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

  const canOperate = useEnvironmentScope(props.source.environmentId, AuthOrchestrationOperateScope);
  const discussionEnded = props.source.discussionEnded;
  const canStageOrReopen = !discussionEnded || props.source.canReopen;
  const displayTitle = props.source.title.trim() || gt`Discussion`;
  const isRunning = props.isBusy || threadRuntimeIsActive(props.thread.runtime);

  const handleOpenDiscussion = () => {
    void Haptics.selectionAsync();
    openSourceDiscussionRoute(navigation, props.source.environmentId, props.source.runId);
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

  return (
    <View
      style={barOverlap > 0 ? { marginTop: barOverlap } : undefined}
      className="h-8 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-subtle/40 px-3.5"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open source discussion: ${{ title: displayTitle }}`}
        hitSlop={6}
        onPress={handleOpenDiscussion}
        className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-70"
      >
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={13}
          tintColorClassName="accent-primary"
        />
        <Text numberOfLines={1} className="min-w-0 shrink font-t3-medium text-xs text-foreground">
          {displayTitle}
        </Text>
      </Pressable>

      {canOperate && canStageOrReopen ? (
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
