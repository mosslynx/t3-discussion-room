import { useAtomValue } from "@effect/atom-react";
import { annotateDiscussionMemberMentionsMarkdown } from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  ThreadId,
  type EnvironmentId,
  type RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { filterPendingRequestsForTurn, seedDiscussionUserInputDraft } from "./discussionHelpers";
import {
  createDiscussionMentionLinkCustomization,
  handleDiscussionMarkdownLinkPress,
} from "./discussionMemberColors";
import { useDiscussionMarkdownLinkOpener } from "./DiscussionMarkdownLinkContext";

const EMPTY_MEMBERS: ReadonlyArray<{ readonly name: string }> = [];

// Module-level lock shared across cards so duplicate mounts of a reused member thread
// cannot concurrently submit the same approval or user-input request.
let inFlightRequestKeys: ReadonlySet<string> = new Set();
const inFlightListeners = new Set<() => void>();

function notifyInFlightListeners() {
  for (const listener of inFlightListeners) {
    listener();
  }
}

function acquireRequestInFlightLock(key: string): boolean {
  if (inFlightRequestKeys.has(key)) return false;
  const next = new Set(inFlightRequestKeys);
  next.add(key);
  inFlightRequestKeys = next;
  notifyInFlightListeners();
  return true;
}

function releaseRequestInFlightLock(key: string): void {
  if (!inFlightRequestKeys.has(key)) return;
  const next = new Set(inFlightRequestKeys);
  next.delete(key);
  inFlightRequestKeys = next;
  notifyInFlightListeners();
}

function subscribeInFlightLocks(listener: () => void) {
  inFlightListeners.add(listener);
  return () => {
    inFlightListeners.delete(listener);
  };
}

function getInFlightLocksSnapshot(): ReadonlySet<string> {
  return inFlightRequestKeys;
}

async function runWithInFlightLock<T>(
  key: string,
  task: () => Promise<T>,
): Promise<{ readonly skipped: true } | { readonly skipped: false; readonly value: T }> {
  if (!acquireRequestInFlightLock(key)) {
    return { skipped: true };
  }
  try {
    return { skipped: false, value: await task() };
  } finally {
    releaseRequestInFlightLock(key);
  }
}

export interface DiscussionMemberRequestsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly turnId?: string | undefined;
  readonly isLatestTurnForThread: boolean;
  readonly memberName: string;
  readonly members?: ReadonlyArray<{ readonly name: string }>;
  readonly showSubscriptionError?: boolean;
}

export function DiscussionMemberRequests(props: DiscussionMemberRequestsProps) {
  const gt = useGT();
  const m = useMessages();
  const markdownStyles = useMarkdownPreviewStyles();
  const openMarkdownLink = useDiscussionMarkdownLinkOpener({
    environmentId: props.environmentId,
    threadId: props.threadId,
  });
  const members = props.members ?? EMPTY_MEMBERS;
  const mentionLinkCustomization = createDiscussionMentionLinkCustomization(members);
  const threadRef = scopeThreadRef(props.environmentId, ThreadId.make(props.threadId));
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const quietThread = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef));
  const rawThreadError = useAtomValue(environmentThreadDetails.errorAtom(threadRef));
  const threadError = rawThreadError === null ? null : threadErrorText(rawThreadError, m);
  const canRespond = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const respondApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });

  const busyKeys = useSyncExternalStore(
    subscribeInFlightLocks,
    getInFlightLocksSnapshot,
    getInFlightLocksSnapshot,
  );
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [drafts, setDrafts] = useState<
    Readonly<Record<string, Record<string, PendingUserInputDraftAnswer>>>
  >({});

  const scoped = filterPendingRequestsForTurn({
    approvals: pending?.approvals ?? [],
    userInputs: pending?.userInputs ?? [],
    turnItems: quietThread?.projection.turnItems,
    runs: quietThread?.projection.runs,
    runtimeRequests: quietThread?.projection.runtimeRequests,
    nodes: quietThread?.projection.nodes,
    turnId: props.turnId,
    isLatestTurnForThread: props.isLatestTurnForThread,
  });
  const approvals = scoped.approvals;
  const questions = scoped.userInputs;
  const subscriptionError = props.showSubscriptionError ? threadError : null;

  if (approvals.length === 0 && questions.length === 0 && !subscriptionError) return null;

  const requestKey = (id: RuntimeRequestId) => `${props.environmentId}:${props.threadId}:${id}`;

  const handleApprovalRespond = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => {
    const key = requestKey(requestId);
    if (!canRespond) return;
    setErrors((previous) => ({ ...previous, [key]: "" }));
    const outcome = await runWithInFlightLock(key, () =>
      respondApproval({
        environmentId: props.environmentId,
        input: { threadId: ThreadId.make(props.threadId), requestId, decision },
      }),
    );
    if (outcome.skipped) return;
    const result = outcome.value;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrors((previous) => ({
        ...previous,
        [key]: failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
      }));
    }
    return result;
  };

  const updateQuestionDraft = (
    requestId: RuntimeRequestId,
    questionId: string,
    updater: (current: PendingUserInputDraftAnswer | undefined) => PendingUserInputDraftAnswer,
  ) => {
    const key = requestKey(requestId);
    const prompt = questions.find((item) => item.requestId === requestId);
    setDrafts((previous) => {
      const existing = previous[key] ?? {};
      const seeded = prompt ? seedDiscussionUserInputDraft(prompt.questions, existing) : existing;
      return {
        ...previous,
        [key]: {
          ...existing,
          [questionId]: updater(seeded[questionId]),
        },
      };
    });
  };

  const submitUserInput = async (requestId: RuntimeRequestId) => {
    const key = requestKey(requestId);
    const prompt = questions.find((item) => item.requestId === requestId);
    if (!canRespond || !prompt || prompt.responseCapability === "not_resumable") {
      return;
    }
    const seeded = seedDiscussionUserInputDraft(prompt.questions, drafts[key] ?? {});
    const answers = buildPendingUserInputAnswers(prompt.questions, seeded);
    if (!answers) return;
    setErrors((previous) => ({ ...previous, [key]: "" }));
    const outcome = await runWithInFlightLock(key, () =>
      respondUserInput({
        environmentId: props.environmentId,
        input: { threadId: ThreadId.make(props.threadId), requestId, answers },
      }),
    );
    if (outcome.skipped) return;
    const result = outcome.value;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrors((previous) => ({
        ...previous,
        [key]: failure instanceof Error ? failure.message : gt`Failed to submit answer.`,
      }));
    }
  };

  const handleDismissUserInput = async (requestId: RuntimeRequestId) => {
    const key = requestKey(requestId);
    if (!canRespond) return;
    setErrors((previous) => ({ ...previous, [key]: "" }));
    const outcome = await runWithInFlightLock(key, () =>
      dismissUserInput({
        environmentId: props.environmentId,
        input: { threadId: ThreadId.make(props.threadId), requestId },
      }),
    );
    if (outcome.skipped) return;
    const result = outcome.value;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrors((previous) => ({
        ...previous,
        [key]: failure instanceof Error ? failure.message : gt`Failed to dismiss question.`,
      }));
    }
  };

  return (
    <View className="gap-2.5 pt-1">
      {subscriptionError ? (
        <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
          {subscriptionError}
        </Text>
      ) : null}

      {approvals.map((approval) => {
        const key = requestKey(approval.requestId);
        const responding = busyKeys.has(key);
        const error = errors[key];
        return (
          <View key={key} className="gap-1.5">
            <Text className="font-t3-semibold text-xs text-warning-foreground">
              <T>
                Approval needed from <Var>{props.memberName}</Var>
              </T>
            </Text>
            <PendingApprovalCard
              environmentId={props.environmentId}
              canOperateThread={canRespond}
              approval={approval}
              respondingApprovalId={responding ? approval.requestId : null}
              onRespond={handleApprovalRespond}
            />
            {error ? (
              <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
                {error}
              </Text>
            ) : null}
          </View>
        );
      })}

      {questions.map((prompt) => {
        const key = requestKey(prompt.requestId);
        const responding = busyKeys.has(key);
        const canAnswer = canRespond && prompt.responseCapability !== "not_resumable";
        const seededDraft = seedDiscussionUserInputDraft(prompt.questions, drafts[key] ?? {});
        const answers = buildPendingUserInputAnswers(prompt.questions, seededDraft);
        const error = errors[key];

        return (
          <View key={key} className="gap-3 rounded-[20px] border border-border bg-card-alt p-4">
            <View className="gap-0.5">
              <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
                <T>Input requested</T>
              </Text>
              <Text className="font-t3-bold text-base text-foreground">
                <T>
                  Question from <Var>{props.memberName}</Var>
                </T>
              </Text>
            </View>

            {prompt.questions.map((question) => {
              const currentDraft = seededDraft[question.id];
              return (
                <View key={question.id} className="gap-2">
                  {question.header ? (
                    <Text className="font-t3-semibold text-xs text-foreground-muted">
                      {question.header}
                    </Text>
                  ) : null}
                  <SelectableMarkdownText
                    markdown={annotateDiscussionMemberMentionsMarkdown(question.question, members)}
                    textStyle={markdownStyles.nativeTextStyle}
                    linkCustomization={mentionLinkCustomization}
                    onLinkPress={(href) =>
                      handleDiscussionMarkdownLinkPress(href, openMarkdownLink)
                    }
                  />
                  {question.options.length > 0 ? (
                    <View className="gap-1.5">
                      {question.options.map((option) => {
                        const optionValue = option.value ?? option.label;
                        const selected = isPendingUserInputOptionSelected(
                          question,
                          currentDraft,
                          optionValue,
                        );
                        return (
                          <Pressable
                            key={optionValue}
                            accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                            accessibilityState={{
                              checked: selected,
                              disabled: !canAnswer || responding,
                            }}
                            disabled={!canAnswer || responding}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              updateQuestionDraft(prompt.requestId, question.id, (prev) =>
                                togglePendingUserInputOptionSelection(question, prev, optionValue),
                              );
                            }}
                            className={cn(
                              "flex-row items-start gap-2.5 rounded-xl border px-3 py-2.5 active:opacity-75",
                              selected
                                ? "border-primary bg-update"
                                : "border-border-subtle bg-grouped-card",
                            )}
                          >
                            <View className="pt-0.5">
                              <SymbolView
                                name={selected ? "checkmark.circle.fill" : "circle"}
                                size={18}
                                tintColorClassName={
                                  selected ? "accent-primary" : "accent-icon-muted"
                                }
                              />
                            </View>
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Text className="font-t3-medium text-sm text-foreground">
                                {option.label}
                              </Text>
                              {option.description ? (
                                <Text className="text-xs text-foreground-muted">
                                  {option.description}
                                </Text>
                              ) : null}
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}

                  {question.allowCustomAnswer !== false ? (
                    <TextInput
                      value={currentDraft?.customAnswer ?? ""}
                      editable={canAnswer && !responding}
                      placeholder={gt`Your answer`}
                      accessibilityLabel={question.question}
                      onChangeText={(value) =>
                        updateQuestionDraft(prompt.requestId, question.id, (prev) =>
                          setPendingUserInputCustomAnswer(question, prev, value),
                        )
                      }
                    />
                  ) : null}
                </View>
              );
            })}

            {prompt.responseCapability === "not_resumable" ? (
              <Text className="text-xs text-warning-foreground">
                <T>This question can no longer be answered.</T>
              </Text>
            ) : null}

            {error ? (
              <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
                {error}
              </Text>
            ) : null}

            <View className="flex-row flex-wrap gap-2">
              <Button
                tone="primary"
                size="compact"
                label={responding ? gt`Submitting…` : gt`Submit`}
                loading={responding}
                disabled={!canAnswer || responding || answers === null}
                onPress={() => void submitUserInput(prompt.requestId)}
              />
              {prompt.dismissible ? (
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Dismiss`}
                  disabled={!canRespond || responding}
                  onPress={() => void handleDismissUserInput(prompt.requestId)}
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
