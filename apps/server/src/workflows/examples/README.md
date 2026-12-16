# Two-round discussion

This CLI example uses the two-round modes of the [built-in discussion](../discussion.ts). Each participant gets the same question in a new thread. Once everyone has answered, the host chooses who receives the other participants’ signed answers in their original threads. In `automatic` mode, everyone responds. The [example file](./discussion.ts) keeps the earlier CLI name `discussion` available for existing scripts.

The web and desktop chat header opens [continuous discussion](../../../../../docs/user/workflows.md#discuss-a-question-with-multiple-agents) in `chat` mode. Choose who can read each message separately from who should reply. The chat supports private and group exchanges, independent answers and sharing selected messages. The two-round example below still works with `host` and `automatic`.

## Try it without a provider

From `apps/server`, run the example through the workflow loader and engine with a temporary database and three simulated participants.

```sh
vp test run --maxWorkers=1 src/workflows/WorkflowRuntime.test.ts -t discussion
```

This needs no provider credentials or running T3 server. The tests cover the host’s choices, out-of-order replies, timeouts, failed turns and input limits. They also check isolation, quotes, public message delivery and interruption in continuous discussions.

## Run with providers

Real runs use your provider subscriptions and create threads and Git worktrees. Use a disposable T3 environment and a registered test project. Enable [Workflows](../../../../../docs/user/workflows.md#discuss-a-question-with-multiple-agents) in that environment. The chat header's **Discuss** action and the CLI can now use `t3.discussion` without installing a workflow file. The server reserves this name for the built-in workflow.

Replace the project, base revision, provider instance IDs and model names below with values available on that server. Use the project ID to see the run in the chat's recent discussions. Use a fixed Git revision for identical starting files. Supply the JSON as the input to `t3 workflow start t3.discussion --input '<json>' --key <unique-key>` against the test server.

```json
{
  "project": "<project-id>",
  "baseRef": "<git-revision>",
  "question": "Which assumptions in this design deserve a test first?",
  "mode": "host",
  "participants": [
    { "name": "Codex", "instanceId": "<codex-instance>", "model": "<codex-model>" },
    { "name": "AGY", "instanceId": "<agy-instance>", "model": "<agy-model>" },
    { "name": "MiniMax Code", "instanceId": "<acp-instance>", "model": "<minimax-model>" }
  ]
}
```

- In `host` mode, review the first-round steps before answering `publish`. Choose **Everyone**, **Only** followed by a participant's name, or **Finish** to end without sharing.
- In `automatic` mode, everyone responds in round two. Cancel a running discussion with `t3 workflow cancel <run>`.
- Use `t3 workflow show <run>` to inspect the steps and result. A completed discussion returns the original question and two lists of answers with author and thread ID. Finishing early leaves the second list empty.

The workflow waits for a complete first round. If a reply is missing, a participant fails after the workflow's retry, or a peer prompt would be too long, it stops before sending any peer prompts. It never truncates a reply to fit. Each agent step has a ten-minute timeout. Delivery to multiple threads is not atomic once round two begins.

Discussion threads have T3 MCP tools disabled for their lifetime, including when reopened. Each participant is asked to discuss only and runs in supervised mode. Separate worktrees and these restrictions do not sandbox the provider's own tools, external MCP servers, local files or shared memory. Use providers and project settings suitable for the material being discussed.
