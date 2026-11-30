# Running workflows and "needs you": research for FlowBench

Date: 2026-11-30. Sources are cited inline. Vendor docs were fetched on that date. Where a doc was silent, this report says so rather than guessing.

## A) Run tracking patterns that work

- **One run = one durable record with attempts.** GitHub Actions keeps a run page per run. "Re-run jobs" has two choices, "Re-run all jobs" and "Re-run failed jobs". Earlier attempts stay reachable from a "Latest" dropdown, and a re-run reuses the original commit and ref. ([GitHub: re-run](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs))
- **History has a summary view and a raw view.** Temporal's run page shows the header metadata first: start, close, duration, input and result. The History tab has four views: Timeline, All, Compact (activities, signals and timers grouped) and JSON. A separate block shows Pending Activities, meaning what is in flight right now. ([Temporal Web UI](https://docs.temporal.io/web-ui))
- **A grid across runs, with logs one click from a cell.** In Airflow's Grid view, rows are tasks and columns are runs. Clicking a cell opens that task instance with Logs as the default tab. ([Airflow UI](https://airflow.apache.org/docs/apache-airflow/stable/ui.html))
- **Few run states, and filters on them.** n8n has four execution statuses: Failed, Running, Success and Waiting. It filters by workflow, status and start time. Its retry offers "Retry with currently saved workflow" or "Retry with original workflow", keeps finished node results and re-runs only the failed node. ([n8n executions](https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions))
- **Agent sessions show reasoning and tool calls.** Copilot coding agent's session log shows the agent's reasoning, its tools and its tests, plus token use and session length. "Stop session" ends the run and keeps the commits it already pushed. ([GitHub Copilot sessions](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/track-copilot-sessions))
- **Status visible where you already are.** Cursor posts a plan, then a live line such as "Cursor is reading code...". It marks the thread ⏳, ✅ or ❌ and sends one notification at the end with the PR. ([Cursor Slack](https://cursor.com/docs/integrations/slack.md)) Devin shows a chip with working, blocked or done. ([Devin Slack](https://docs.devin.ai/integrations/slack.md))
- **The protocol FlowBench will speak already has the states.** ACP tool calls are `pending` (which includes waiting for approval), `in_progress`, `completed` or `failed`. ([ACP tool calls](https://agentclientprotocol.com/protocol/tool-calls))

## B) Human-in-the-loop and notification patterns

- **The run waits as a state, not as an open chat.**
  - In Argo, a `suspend` step schedules nothing new until you resume it, or until its optional `duration` runs out. ([Argo suspending](https://argo-workflows.readthedocs.io/en/latest/walk-through/suspending/))
  - Inngest's `waitForEvent` costs no compute while it waits. It matches the reply to the run by an id (`match: data.approvalId`), and a timeout returns null. Its docs require a handled path for approved, rejected *and* timed out (auto-reject, auto-approve, escalate or re-notify). ([Inngest HITL](https://www.inngest.com/docs/ai-patterns/human-in-the-loop))
  - LangGraph's `interrupt(payload)` saves a checkpoint and can wait indefinitely. `Command(resume=value)` continues on the same thread, and parallel interrupts are resumed by id. Caveat: on resume the node re-runs from its start, so side effects before the interrupt must be idempotent. ([LangGraph interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts))
- **Questions are typed forms.** Prefect's paused run shows a Resume button that opens a form generated from the input type. A Markdown `description` sits above the fields, and `with_initial_data` pre-fills them. Its "suspend" also tears down the infrastructure while it waits. ([Prefect interactive](https://www.prefect.io/docs/v3/advanced/interactive.md)) In Argo, an enum becomes a dropdown and a string becomes a text field. ([Argo inputs](https://argo-workflows.readthedocs.io/en/release-3.5/intermediate-inputs/))
- **Approvals name the decision, allow a comment and say who decides.**
  - GitHub Actions: the button is "Review deployments". The comment is optional, and the choices are "Approve and deploy" or "Reject", where Reject fails the run. One of up to six reviewers is enough, and "prevent self-review" is an option. A bypass requires "I understand the consequences, start deploying". ([GitHub review deployments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments), [environments](https://docs.github.com/en/enterprise-server@3.18/actions/reference/workflows-and-actions/deployments-and-environments))
  - n8n's Slack approval, by default, "Show Outcome and Remove Buttons" after a decision: the message then states the decision and who made it. ([n8n Slack approvals](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.slack/approvals.md))
- **Permission prompts have four answers.** ACP `session/request_permission` sends the tool call plus options of kind `allow_once`, `allow_always`, `reject_once` or `reject_always`. The name of an "always" option must state its scope. The reply is `selected` or `cancelled`, and an unknown reply is never approval. ([ACP](https://agentclientprotocol.com/protocol/tool-calls))
- **An inbox for the human, not a feed.** LangChain frames it as "an inbox for humans to assist agents", with three kinds of help: notify, ask a question, and review or correct. ([LangChain ambient agents](https://www.langchain.com/blog/ux-for-agents-part-2-ambient)) Linear splits its inbox into Priority and Other, with snooze (H), j/k to move and a configurable badge. It skips the email if you already read the item in the app. ([Linear inbox](https://linear.app/docs/inbox.md), [Linear notifications](https://linear.app/docs/notifications.md))
- **Urgency must be honest.**
  - Apple defines four interruption levels: passive, active, time-sensitive and critical. Time-sensitive is "only for notifications that are relevant in the moment", and misused urgency costs trust. ([Apple HIG](https://developer.apple.com/design/human-interface-guidelines/managing-notifications.md))
  - On the web, ask for permission only from a user gesture and never re-ask after a denial. Use a `tag` so a new notification replaces the old one. Call `close()` when the page becomes visible, and don't close on a timer. ([MDN](https://developer.mozilla.org/docs/Web/API/Notifications_API/Using_the_Notifications_API))
  - Use `requireInteraction` "with consideration", and `silent` for anything not urgent. ([web.dev](https://web.dev/articles/push-notifications-notification-behaviour.md.txt))
- **Stopping comes in grades.** Temporal "Cancel" lets the workflow clean up. "Terminate" skips cleanup and needs a reason. "Reset" restarts from a chosen event. Prefer cancel, and terminate only if the cancel doesn't take effect. ([Temporal cancel/terminate](https://docs.temporal.io/encyclopedia/workflow/cancellation-and-termination))

## C) Anti-patterns to avoid

1. **Approval without context.** A bare "Approve?" with no diff, artifact or consequence. GitHub and Prefect put the decision inside the run page, next to the evidence.
2. **A gate that lives only in a chat turn.** FlowBench gates do this today. Reloading the page or closing the session loses the question; the waiting state should persist on disk like Argo, Inngest and LangGraph do.
3. **No timeout path.** Inngest says to handle timed-out explicitly; a run waiting forever with no reminder is hidden state.
4. **Notification fatigue.** Notifying for every step done, every state, or duplicates. Apple and MDN both say to replace (`tag`), close stale items, and save urgency for decisions.
5. **Buttons that still work after a decision.** n8n's default removes them and states the outcome.
6. **Polling UX.** A spinner with no last-event time. Prefer a stream with a "last update 12 s ago" fallback, and the Pending Activities idea from Temporal.
7. **Irreversible cancel presented as harmless.** Terminate must be distinct from cancel and must carry a reason.
8. **Approving your own run by default**, or "always allow" with an unstated scope (ACP requires the name to say what "always" covers).
9. **A retry that silently uses a newer definition.** n8n makes this an explicit choice.

## D) Recommended minimal design for FlowBench

**Run states (6, glyph + word):** Queued · Running · Needs you · Done · Failed · Stopped. A step adds Skipped, Rejected and Blocked to `fb.sh`'s existing vocabulary. A loop step shows "try 2 of 3". "Needs you" is the only state that notifies.

**Run page, top to bottom:**
1. A header: workflow and pinned version, ticket, started, elapsed, the state, and one primary action that matches the state (Stop / Resume / Retry).
2. If waiting, the "needs you" card, pinned on top.
3. The graph with live step states, a pulse only on the running step.
4. A step list, each row with duration and try count, opening the step's log (from `log.md` and the subagent transcript), artifacts and tool calls.
5. A timeline (Temporal-style compact view) and a raw-events fold.

The page rebuilds from `.work/runs/<id>/` on reload, with a stream and a "last event n s ago" line.

**A "needs you" item contains:** run and step, who asks (the agent), the question in one line, the evidence (artifact or diff link, check output), the consequence of each choice ("Reject → back to Coder, try 2 of 3"), time waiting, and the timeout policy if one is set. It is answered in place, in the run page or the Inbox, where all three kinds land:
- **Gate:** Approve / Reject, with an optional comment (required on Reject). The comment goes to the next agent's job prompt and into `fb.sh gate`.
- **Question:** a typed form (text or choice), from the agent's schema.
- **Permission (ACP):** Allow once / Always allow *‹scope spelled out›* / Deny. The tool call's command or path is shown verbatim.

After an answer, the card collapses to "Approved by you · 10:42 · comment", with no live buttons. A gate's answer is written to disk first; the orchestrator resumes from the file, not from the chat.

**Escalation (one item, one notification, `tag` = item id):**
1. Always: an Inbox badge counting open items only.
2. If the app is visible but on another page: one toast with "Open". Nothing else if you are already on that run.
3. If the tab is hidden: an OS notification "Run R-12 needs you: approve the plan", where a click focuses that item. Ask for the permission once, from a button. Close the notification when the item is answered or the page becomes visible.
4. After the timeout (if any): one reminder, then the policy (reject or hold).

Do NOT notify: step started or done, retries inside a loop, the run going Running, or warnings. Run Done or Failed gives a passive badge or toast only, OS-level only if you opted in.

**Stop and resume:**
- **Stop** (default): asks the agent to stop via ACP cancel and lets the current step end. The run becomes Stopped, and work and artifacts are kept, so it can be resumed.
- **Abandon** (in the ⋯ menu): ends the run for good. It asks for a reason and kills the session. It is the only irreversible action, and it is confirmed.
- **Resume:** starts a new session that reads the run folder and continues from the first step not done. A pending gate is re-shown, not re-asked from scratch.

**Retries:**
- Inside the run, a loop edge's `max_attempts` is automatic, and the counter is visible.
- After a failure: "Retry step" (same inputs, same pinned version) or "Retry from start". Both are new attempts on the same run, with old attempts kept.
- A retry on a newer workflow version is never silent: it is offered as "Start a new run on vN".
