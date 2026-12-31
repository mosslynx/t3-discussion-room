import { useAtomValue } from "@effect/atom-react";
import { discussionStepEnvironmentId } from "@t3tools/client-runtime/discussion";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { workflowRunState } from "@t3tools/client-runtime/workflows";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkflowRunDetail, WorkflowStep } from "@t3tools/contracts/workflow";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { readThreadShell } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { discussionRounds } from "./discussion.logic";

export function DiscussionRounds({
  environmentId,
  gitCwd,
  hostThreadRef,
  data,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd?: string | null | undefined;
  readonly hostThreadRef?: ScopedThreadRef | null | undefined;
  readonly data: WorkflowRunDetail;
  readonly onBack: () => void;
}) {
  const markdownPropsForStep = (step: WorkflowStep) => {
    const stepEnvId = discussionStepEnvironmentId(step.environmentId, environmentId);
    const stepThreadRef = step.threadId
      ? scopeThreadRef(stepEnvId, ThreadId.make(step.threadId))
      : undefined;
    const fallbackThreadRef =
      hostThreadRef && hostThreadRef.environmentId === stepEnvId ? hostThreadRef : undefined;
    const stepCwd =
      (stepThreadRef ? readThreadShell(stepThreadRef)?.worktreePath : null) ?? gitCwd ?? undefined;
    return {
      environmentId: stepEnvId,
      threadRef: stepThreadRef ?? fallbackThreadRef,
      cwd: stepCwd,
    };
  };
  const gt = useGT();
  const m = useMessages();
  const runId = data.run.runId;
  const target = { environmentId, input: { runId } };
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, { reportFailure: false });
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, { reportFailure: false });
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const [choice, setChoice] = useState("Everyone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = data?.run;
  const input = data?.discussion;
  const publish = data?.questions?.find((item) => item.name === "publish");
  const rounds = input ? discussionRounds(input, data.steps) : null;
  const active = run?.endedAt === null;
  const decide = async (value: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result =
      value === null
        ? await cancel(target)
        : await answer({ environmentId, input: { runId, name: "publish", choice: value } });
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
  };
  return (
    <>
      <div className="flex-1 overflow-y-auto space-y-4 py-4">
        {input && rounds ? (
          <>
            <p
              className="rounded-xl bg-muted px-4 py-3 text-sm whitespace-pre-wrap wrap-anywhere"
              dir="auto"
            >
              {input.question}
            </p>
            {(["first", "second"] as const).map((round) =>
              rounds[round].length > 0 ? (
                <section key={round} className="space-y-3">
                  <h3 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                    {round === "first"
                      ? gt`Round 1 · Independent answers`
                      : gt`Round 2 · Peer review`}
                    <span className="tabular-nums">
                      {rounds[round].filter(({ step }) => step?.status === "completed").length}/
                      {rounds[round].length}
                    </span>
                  </h3>
                  {rounds[round].map(({ participant, step }) => (
                    <article key={participant.name} className="space-y-2 rounded-xl border p-3">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <strong className="wrap-anywhere">{participant.name}</strong>
                        <span className="min-w-0 flex-1 wrap-anywhere text-xs text-muted-foreground">
                          {participant.model}
                        </span>
                        {step?.status === "completed" ? (
                          <CheckIcon className="size-4 text-muted-foreground" />
                        ) : null}
                      </div>
                      {typeof step?.result === "string" && step.result.trim() ? (
                        <ChatMarkdown
                          text={step.result}
                          {...markdownPropsForStep(step)}
                          className="text-sm"
                        />
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          {step?.status === "failed"
                            ? (step.detail ?? gt`Failed`)
                            : active
                              ? gt`Waiting for reply…`
                              : gt`No reply`}
                        </p>
                      )}
                    </article>
                  ))}
                </section>
              ) : null,
            )}
            {run.detail &&
            (run.status === "stopped" || run.status === "paused" || run.status === "cancelled") ? (
              <p role="alert" className="text-sm wrap-anywhere text-destructive">
                {run.detail}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 py-3">
        {error ? (
          <p role="alert" className="w-full text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {run ? (
          <span role="status" className="mr-auto self-center text-xs text-muted-foreground">
            {workflowRunState({ run, children: [], questions: data?.questions ?? [] }, m).word}
          </span>
        ) : null}
        {publish && active && canAnswer && input ? (
          <>
            <Button variant="outline" disabled={busy} onClick={() => decide("Finish")}>
              <T>Finish without sharing</T>
            </Button>
            <Select
              value={choice}
              onValueChange={(value) => setChoice(value ?? "Everyone")}
              disabled={busy}
            >
              <SelectTrigger aria-label={gt`Who should respond?`} className="w-auto max-w-48">
                <SelectValue>
                  {choice === "Everyone" ? gt`Everyone` : choice.slice("Only ".length)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="Everyone">
                  <T>Everyone</T>
                </SelectItem>
                {input.participants.map(({ name }) => (
                  <SelectItem key={name} value={`Only ${name}`}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button disabled={busy} onClick={() => decide(choice)}>
              <T>Start round two</T>
            </Button>
          </>
        ) : active && canCancel ? (
          <Button variant="destructive-outline" disabled={busy} onClick={() => decide(null)}>
            <T>Stop discussion</T>
          </Button>
        ) : run && !active ? (
          <Button onClick={onBack}>
            <T>New discussion</T>
          </Button>
        ) : null}
      </div>
    </>
  );
}
