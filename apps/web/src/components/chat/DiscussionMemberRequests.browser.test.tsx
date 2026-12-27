import {
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { render } from "../../../test/render";

// Keep this component browser test focused on RPC response behavior without booting a server.
/* oxlint-disable t3code/no-mock-soup-in-tests -- isolate atom commands for direct browser interaction coverage */

const state = vi.hoisted(() => ({
  canRespond: true,
  commands: { approval: vi.fn(), userInput: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => state.canRespond,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "approval"
      ? state.commands.approval
      : command === "userInput"
        ? state.commands.userInput
        : state.commands.dismiss,
}));
vi.mock("../../state/threads", async (original) => ({
  ...(await original<typeof import("../../state/threads")>()),
  threadEnvironment: {
    respondToApproval: "approval",
    respondToUserInput: "userInput",
    dismissUserInput: "dismiss",
  },
}));

import { DiscussionMemberRequests } from "./DiscussionMemberRequests";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");

function projectionWithRequest(
  kind: "approval" | "user_input",
  responseType: "live" | "gone" = "live",
) {
  const base = makeThreadProjectionFixture();
  const id = RuntimeRequestId.make(kind);
  return {
    ...base,
    runtimeRequests: [
      {
        id,
        nodeId: NodeId.make(kind),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: kind === "approval" ? "command" : "user_input",
        status: "pending" as const,
        responseCapability: { type: responseType === "gone" ? "not_resumable" : "live" },
        createdAt: base.updatedAt,
        resolvedAt: null,
      },
    ],
    turnItems:
      kind === "approval"
        ? [
            {
              id: TurnItemId.make(kind),
              threadId,
              runId: null,
              nodeId: NodeId.make(kind),
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed" as const,
              title: null,
              startedAt: base.updatedAt,
              completedAt: base.updatedAt,
              updatedAt: base.updatedAt,
              type: "approval_request" as const,
              requestKind: "command" as const,
              requestId: id,
              prompt: "Run the deploy command",
            },
          ]
        : [
            {
              id: TurnItemId.make(kind),
              threadId,
              runId: null,
              nodeId: NodeId.make(kind),
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed" as const,
              title: null,
              startedAt: base.updatedAt,
              completedAt: base.updatedAt,
              updatedAt: base.updatedAt,
              type: "user_input_request" as const,
              requestId: id,
              responseMode: "message" as const,
              questions: [
                {
                  id: "plan",
                  header: "Plan",
                  question: "Which plan should I use?",
                  options: [
                    { label: "Safe", value: "safe" },
                    { label: "Fast", value: "fast" },
                  ],
                  initialAnswer: "safe",
                  multiSelect: true,
                },
              ],
            },
          ],
  } as unknown as OrchestrationV2ThreadProjection;
}

function setup() {
  state.canRespond = true;
  state.commands.approval
    .mockReset()
    .mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("Offline"))));
  state.commands.userInput.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.commands.dismiss.mockReset().mockResolvedValue(AsyncResult.success(undefined));
}

function view(projection: OrchestrationV2ThreadProjection) {
  return (
    <DiscussionMemberRequests
      environmentId={environmentId}
      threadId={threadId}
      memberName={projection.runtimeRequests[0]?.kind === "user_input" ? "Antigravity" : "Codex"}
      worktreePath="C:/work/my-feature"
      projection={projection}
    />
  );
}

it("attributes approval, retries failures, and disables unavailable decisions", async () => {
  setup();
  await using screen = await render(view(projectionWithRequest("approval")));
  await expect.element(screen.getByText("Approval needed from Codex")).toBeVisible();
  await expect.element(screen.getByText(/Worktree: my-feature/)).toBeVisible();
  await expect.element(screen.getByText("Run the deploy command")).toBeVisible();
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Offline");
  expect(state.commands.approval).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, requestId: RuntimeRequestId.make("approval"), decision: "accept" },
  });
  state.commands.approval.mockResolvedValue(AsyncResult.success(undefined));
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  state.canRespond = false;
  await screen.rerender(view(projectionWithRequest("approval")));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
});

it("shows the seeded answer, edits and submits it, and dismisses user input", async () => {
  setup();
  await using screen = await render(view(projectionWithRequest("user_input")));
  await expect.element(screen.getByText("Question from Antigravity")).toBeVisible();
  const safe = screen.getByRole("checkbox", { name: /Safe/ });
  await expect.element(safe).toBeChecked();
  await userEvent.click(screen.getByText("Fast"));
  await userEvent.type(screen.getByRole("textbox", { name: "Which plan should I use?" }), "custom");
  await screen.getByRole("button", { name: "Submit" }).click();
  expect(state.commands.userInput).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId,
      requestId: RuntimeRequestId.make("user_input"),
      answers: { plan: "custom" },
    },
  });
  await screen.getByRole("button", { name: "Dismiss" }).click();
  expect(state.commands.dismiss).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, requestId: RuntimeRequestId.make("user_input") },
  });
});

it("can uncheck and recheck an initially selected option before submitting", async () => {
  setup();
  await using screen = await render(view(projectionWithRequest("user_input")));
  const safe = screen.getByRole("checkbox", { name: /Safe/ });
  await expect.element(safe).toBeChecked();
  await userEvent.click(safe);
  await expect.element(safe).not.toBeChecked();
  await userEvent.click(screen.getByText("Safe"));
  await expect.element(screen.getByRole("checkbox", { name: /Safe/ })).toBeChecked();
  await screen.getByRole("button", { name: "Submit" }).click();
  expect(state.commands.userInput).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId,
      requestId: RuntimeRequestId.make("user_input"),
      answers: { plan: ["safe"] },
    },
  });
});

it("disables approval controls when the provider can no longer respond", async () => {
  setup();
  await using screen = await render(view(projectionWithRequest("approval", "gone")));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
});
