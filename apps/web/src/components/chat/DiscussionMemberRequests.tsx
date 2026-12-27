import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  ThreadId,
  type EnvironmentId,
  type RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import {
  derivePendingThreadRequests,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
  seedUserInputDraftAnswers,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputQuestion,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { derivePendingApprovals, derivePendingUserInputs } from "../../session-logic";

function seedDiscussionUserInputDraft(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  draft: Record<string, PendingUserInputDraftAnswer>,
) {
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

export function DiscussionMemberRequests({
  environmentId,
  threadId,
  memberName,
  worktreePath,
  projection,
}: {
  environmentId: EnvironmentId;
  threadId: string;
  memberName: string;
  worktreePath: string | null;
  projection: Parameters<typeof derivePendingThreadRequests>[0];
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respondApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const inFlight = useRef(new Set<string>());
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, Record<string, PendingUserInputDraftAnswer>>>(
    {},
  );
  const pending = derivePendingThreadRequests(projection);
  const approvals = derivePendingApprovals(pending.approvals);
  const questions = derivePendingUserInputs(pending.userInputs);
  const worktreeName = worktreePath?.split(/[\\/]/).filter(Boolean).at(-1);
  const requestKey = (id: RuntimeRequestId) => JSON.stringify([environmentId, threadId, id]);
  const setBusy = (key: string, busy: boolean) => {
    if (busy) inFlight.current.add(key);
    else inFlight.current.delete(key);
    setBusyKeys(new Set(inFlight.current));
  };
  const showFailure = (key: string, result: { _tag: string }) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
    const failure = squashAtomCommandFailure(result as never);
    setErrors((previous) => ({
      ...previous,
      [key]: failure instanceof Error ? failure.message : gt`Request failed.`,
    }));
  };
  const updateDraft = (
    id: RuntimeRequestId,
    questionId: string,
    update: (draft: PendingUserInputDraftAnswer | undefined) => PendingUserInputDraftAnswer,
  ) => {
    const key = requestKey(id);
    const prompt = questions.find((item) => item.requestId === id);
    setDrafts((previous) => ({
      ...previous,
      [key]: {
        ...previous[key],
        [questionId]: update(
          prompt
            ? seedDiscussionUserInputDraft(prompt.questions, previous[key] ?? {})[questionId]
            : previous[key]?.[questionId],
        ),
      },
    }));
  };
  const submitQuestion = async (id: RuntimeRequestId) => {
    const key = requestKey(id);
    const prompt = questions.find((item) => item.requestId === id);
    if (
      !canRespond ||
      !prompt ||
      prompt.responseCapability === "not_resumable" ||
      inFlight.current.has(key)
    )
      return;
    const answers = buildPendingUserInputAnswers(
      prompt.questions,
      seedDiscussionUserInputDraft(prompt.questions, drafts[key] ?? {}),
    );
    if (!answers) return;
    setBusy(key, true);
    setErrors((previous) => ({ ...previous, [key]: "" }));
    const result = await respondUserInput({
      environmentId,
      input: { threadId: ThreadId.make(threadId), requestId: id, answers },
    });
    showFailure(key, result);
    setBusy(key, false);
  };
  const dismissQuestion = async (id: RuntimeRequestId) => {
    const key = requestKey(id);
    if (!canRespond || inFlight.current.has(key)) return;
    setBusy(key, true);
    setErrors((previous) => ({ ...previous, [key]: "" }));
    const result = await dismissUserInput({
      environmentId,
      input: { threadId: ThreadId.make(threadId), requestId: id },
    });
    showFailure(key, result);
    setBusy(key, false);
  };

  if (approvals.length === 0 && questions.length === 0) return null;
  return (
    <div className="space-y-2">
      {approvals.map((approval) => {
        const key = requestKey(approval.requestId);
        const responding = busyKeys.has(key);
        return (
          <section
            key={key}
            className="min-w-0 max-w-full overflow-hidden rounded-lg border border-border/50 bg-muted/35 p-2.5 text-xs"
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <p className="font-medium">
                <T>
                  Approval needed from <Var>{memberName}</Var>
                </T>
              </p>
              {worktreeName ? (
                <p className="truncate text-muted-foreground">
                  <T>Worktree</T>: {worktreeName}
                </p>
              ) : null}
            </div>
            {approval.pushHooks ? (
              <>
                <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
                <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
              </>
            ) : (
              <ApprovalText text={approval.detail || approval.requestKind} className="max-h-28" />
            )}
            {approval.appName ? (
              <p className="mt-2 text-muted-foreground">{approval.appName}</p>
            ) : null}
            {approval.reason ? (
              <p className="mt-2 text-muted-foreground">{approval.reason}</p>
            ) : null}
            {approval.fullAccessOverride ? (
              <p className="mt-2 text-muted-foreground">
                {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
              </p>
            ) : null}
            {approval.responseCapability !== "live" ? (
              <p className="mt-2 text-warning">
                <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <ComposerPendingApprovalActions
                environmentId={environmentId}
                requestId={approval.requestId}
                isResponding={responding}
                canRespond={approval.responseCapability === "live"}
                disabled={!canRespond}
                options={approval.options}
                onRespondToApproval={async (requestId, decision: ProviderApprovalDecision) => {
                  if (
                    !canRespond ||
                    approval.responseCapability !== "live" ||
                    inFlight.current.has(key)
                  )
                    return;
                  setBusy(key, true);
                  setErrors((previous) => ({ ...previous, [key]: "" }));
                  const result = await respondApproval({
                    environmentId,
                    input: { threadId: ThreadId.make(threadId), requestId, decision },
                  });
                  showFailure(key, result);
                  setBusy(key, false);
                  return result;
                }}
              />
            </div>
            {errors[key] ? (
              <p role="alert" className="mt-2 text-destructive">
                {errors[key]}
              </p>
            ) : null}
          </section>
        );
      })}
      {questions.map((prompt) => {
        const key = requestKey(prompt.requestId);
        const draft = drafts[key] ?? {};
        const seededDraft = seedDiscussionUserInputDraft(prompt.questions, draft);
        const answers = buildPendingUserInputAnswers(prompt.questions, seededDraft);
        const responding = busyKeys.has(key);
        return (
          <section
            key={key}
            aria-label={gt`Question from ${{ name: memberName }}`}
            className="min-w-0 max-w-full overflow-hidden space-y-3 rounded-lg border border-border/50 bg-muted/35 p-2.5 text-sm"
          >
            <div className="font-medium">
              <T>
                Question from <Var>{memberName}</Var>
              </T>
            </div>
            {worktreeName ? (
              <p className="text-xs text-muted-foreground">
                <T>Worktree</T>: {worktreeName}
              </p>
            ) : null}
            {prompt.questions.map((question) => (
              <fieldset key={question.id} className="space-y-2">
                <legend className="font-medium">{question.question}</legend>
                {question.options.map((option) => {
                  const value = option.value ?? option.label;
                  const answer = seededDraft[question.id] as
                    | PendingUserInputDraftAnswer
                    | undefined;
                  const checked = answer?.selectedOptionValues?.includes(value) ?? false;
                  return (
                    <label key={value} className="flex items-center gap-2">
                      <Checkbox
                        checked={checked}
                        disabled={
                          responding || !canRespond || prompt.responseCapability === "not_resumable"
                        }
                        onCheckedChange={() =>
                          updateDraft(prompt.requestId, question.id, (current) =>
                            togglePendingUserInputOptionSelection(question, current, value),
                          )
                        }
                      />
                      <span>
                        {option.label}
                        {option.description ? (
                          <span className="ml-1 text-xs text-muted-foreground">
                            {option.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
                {question.allowCustomAnswer !== false ? (
                  <Input
                    aria-label={question.question}
                    value={seededDraft[question.id]?.customAnswer ?? ""}
                    placeholder={gt`Your answer`}
                    disabled={
                      responding || !canRespond || prompt.responseCapability === "not_resumable"
                    }
                    onValueChange={(value) =>
                      updateDraft(prompt.requestId, question.id, (current) =>
                        setPendingUserInputCustomAnswer(question, current, value),
                      )
                    }
                  />
                ) : null}
              </fieldset>
            ))}
            {prompt.responseCapability === "not_resumable" ? (
              <p className="text-warning">
                <T>This question can no longer be answered.</T>
              </p>
            ) : null}
            {errors[key] ? (
              <p role="alert" className="text-destructive">
                {errors[key]}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={
                  !canRespond ||
                  prompt.responseCapability === "not_resumable" ||
                  responding ||
                  !answers
                }
                onClick={() => void submitQuestion(prompt.requestId)}
              >
                {responding ? <T>Submitting…</T> : <T>Submit</T>}
              </Button>
              {prompt.dismissible ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canRespond || responding}
                  onClick={() => void dismissQuestion(prompt.requestId)}
                >
                  <T>Dismiss</T>
                </Button>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}
