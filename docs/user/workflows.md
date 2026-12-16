# Workflows

Workflows (Labs) are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, issue/PR triggers, and human approvals into multi-stage runs that survive server restarts. Each completed step is checkpointed so restarts resume where they left off.

Use a **scheduled task** for a single prompt on a timer or webhook; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

## Enable workflows

Turn on **Settings → Labs → Workflows** on the server that will run them (or set `"workflowsEnabled": true` in `~/.t3/userdata/settings.json` on headless servers). Existing runs pause while disabled and resume when re-enabled.

## Discuss a question with multiple agents

Enable **Settings → Labs → Workflows**, open a chat in a Git project with at least one commit and choose **Discuss** in the chat header. Use the model picker to choose at least two models in the same T3 environment. Hold Shift to select more models. Membership is fixed after the first send. To change a member’s model or reasoning effort later, open **@** and select the model beside their name.

A plain text draft can carry over from the chat. Its history and attachments stay in the original chat. You can attach files in the discussion, use **@** to find project files or participants, and use **$** for skills. Check that the intended speakers support the skill. Commands that control an individual session belong in that member’s thread.

### Who can read and who replies

Start with **Everyone** for a public discussion. Choose one member for a private chat or several for a group. Each private chat or group opens its own view and picks up the public discussion so far in a collapsible context above its messages. It also keeps its own earlier exchanges. Returning to Everyone keeps private and group messages out of the public conversation. Changes apply to your next message.

In **Discussion**, everyone in the chosen audience replies by default. Type `@C` and press Enter or Tab on Codex to ask only Codex to answer. With Everyone selected, the other members can still read the exchange when they next speak. T3 sends them the public messages they missed, including the original authors’ words.

- **Independent answers** gives two or more speakers the same question in fresh sessions. Select **Include prior discussion** to give them the same earlier conversation. Replies stay separate in a collapsible card below the question until you choose to share them. The card collapses after you share a reply publicly or start a later turn.
- **Open floor** lets members respond to each other after the initial answers. Set a limit of 2, 3 or 6 follow-up attempts. A participant can pass, which still uses quota. Mentioned members reply first, then others may follow up.

During active turns, tool approvals and questions from agents appear in place in the discussion. Completed replies have an **Activity** toggle when you want to inspect their work.

### Share selected messages

Choose **Share** on a question or reply. Pick a single message, include its question, select several messages or share the whole exchange in that audience. Review the authors, text and attached materials, choose the recipients, then choose **Add to draft**. Check the audience and send. You can add a question or choose **Share only** to let recipients read the selection next time they speak in that audience. Earlier quotes and later messages stay out of the selection. After sending, the composer stays with the chosen recipients.

Use **Stop** to interrupt replies or **Stop and send** to ask a new question immediately. Sent messages can’t be recalled. Select **Discuss** again to leave while work continues. Use the discussion title menu to start a new discussion, revisit a recent one or open the run to inspect member threads. Earlier two-round discussions are still available there.

Each real model call uses your provider quota. Participants default to Supervised mode in separate worktrees at the displayed commit, and you can switch permissions in the composer footer. Attach uncommitted changes to share them. Audience settings control what T3 sends to agents. Anyone with access to the run may still see its messages. Provider tools and memory can operate outside the discussion. Sessions grow over time and compression depends on the provider. If the required input exceeds the limit, the discussion stops without truncating the text.

## Create a workflow

Place `.ts` files in `~/.t3/workflows/` (or the path in `T3CODE_WORKFLOWS`). The server watches the folder and hot-reloads valid edits.

- **With an agent (recommended)**: Copy the [`t3-workflows` skill](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md) into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Directly**: Edit files in `~/.t3/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette; saving/deleting in the app requires terminal access).

Example (`~/.t3/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = T3;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

- `T3`, `Effect`, `Schema`, and `Option` are globals—no imports needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## CLI commands

```sh
t3 workflow start <name> --input '<json>' --key <key>
t3 workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
t3 workflow show <run>
t3 workflow resume <run>
t3 workflow cancel <run> [--reason '<why>']
t3 workflow questions [--kind <kind>]
t3 workflow signal '{"choice":"yes"}' --run <run> --wait <name>
t3 workflow signal '<json>' --workflow <name> --channel <channel>
t3 workflow withdraw --run <run> --wait <name> [--reason '<why>']
t3 workflow hooks
t3 workflow store list
t3 workflow store set <key> '<json>'
```

- `--key` deduplicates starts across retries and version bumps.
- `signal` answers an open question or wakes a channel wait (signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store` reads/writes shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and `t3 workflow questions --kind <kind>`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt` and `answeredBy`.
- **Subjects**: Call `subject(issueOrPrOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue/PR views, and `t3 workflow list --subject <url>`. An issue or pull request view, and `--subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock). Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while offline).
- **Webhooks**: Run `t3 workflow hooks` to get each hook's secret path (prepend your server URL). Deduplicates retries by delivery header (e.g. `X-GitHub-Delivery`), rejects bodies >1 MiB, and rate-limits to 60 runs/min (`429`). Blocked if managed policy disables webhooks.
- **Issues & PRs**: Triggers automatically on new issues or PRs via **Settings → Source control & issues** (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent threads, and failures

Open **Open workflows** from the command palette (web/desktop). **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or pull request with L, read its steps and agent threads, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular thread (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and [linked environments](./remote-access.md#link-another-environment).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (configurable via **Settings → Labs → Skipped runs kept** or `"workflowSkippedRunsKept"` in `settings.json`).
- **Always-on requirement**: Runs only advance while the server that started them is online.
