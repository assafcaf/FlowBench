#!/usr/bin/env python3
"""Writes the execution-fidelity stress workflows (fidelity-*.json) next to this file.

Run it after changing a shape here: python3 tests/ui/workflows/gen-fidelity.py
Each workflow is a realistic process (a release review, a ticket split into tasks, an incident
triage with parallel investigators) built to exercise one family of engine guarantees.
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def port(name, art=None, **kw):
    return {"name": name, "artifact": art or name, **kw}


def agent(name, desc, system, tools, model="haiku", **kw):
    return {"name": name, "description": desc, "system": system, "model": model, "tools": tools, **kw}


def art(name, desc, path, **kw):
    return {"name": name, "description": desc, "format": "markdown", "path": path, **kw}


def script(name, desc, body):
    return {"name": name, "description": desc, "runtime": "bash", "body": body}


def conn(cid, kind, a, b, **kw):
    c = {"id": cid, "kind": kind}
    if a is not None:
        c["from"] = {"step": a[0], "port": a[1]} if isinstance(a, tuple) else {"step": a}
    if b is not None:
        c["to"] = {"step": b[0], "port": b[1]} if isinstance(b, tuple) else {"step": b}
    c.update(kw)
    return c


def doc(name, desc, library, workflows):
    return {
        "format": "flowbench.workflow/v1",
        "harness": {"name": name, "version": "0.1.0", "description": desc},
        "params": [],
        "library": {"agents": [], "skills": [], "rules": [], "artifacts": [], "scripts": [], **library},
        "workflows": workflows,
        "root": "main",
    }


def write(name, d):
    with open(os.path.join(HERE, f"{name}.json"), "w", encoding="utf8") as f:
        f.write(json.dumps(d, indent=2) + "\n")


REPORT = art("report", "Why a check failed", ".work/runs/{run}/reports/{step}-{attempt}.md")

# ─── 1. Release review: order, a parallel stage, an after edge, a check loop with its report,
#        a plain script, and a gate with three decisions, one of them a loop that jumps to the drop End when out of tries.
HAS_OK = script(
    "has-ok",
    "Passes when the change ends with a line OK",
    'set -euo pipefail\nin="${1:?usage: has-ok <change> <report>}"\nout="${2:?usage: has-ok <change> <report>}"\n'
    # the task asks the note to end with a line OK: only that line passes, never "NOT OK" or "TOKEN"
    'if [ "$(tail -n 1 "$in" | tr -d \'\\r\')" = "OK" ]; then exit 0; fi\nmkdir -p "$(dirname "$out")"\n'
    'echo "missing-ok-marker: $(basename "$in") does not end with a line OK" >"$out"\nexit 1\n',
)
BUILD = script(
    "package",
    "Packages the change into a build note",
    'set -euo pipefail\nin="${1:?usage: package <change> <build>}"\nout="${2:?usage: package <change> <build>}"\n'
    'mkdir -p "$(dirname "$out")"\n{ echo "# Build"; echo "lines: $(wc -l <"$in" | tr -d " ")"; } >"$out"\n',
)
release = doc(
    "release-review",
    "Plan a release, change code and docs side by side, test, package, then decide to ship, rework or drop.",
    {
        "agents": [
            agent("planner", "Plans a release", "You plan a small release as a short list.", ["Read", "Write"]),
            agent("coder", "Changes the code", "You make the smallest code change that does the plan.", ["Read", "Write", "Edit", "Bash"], model="sonnet"),
            agent("scribe", "Writes docs", "You write short user-facing notes.", ["Read", "Write"]),
            agent("announcer", "Writes the announcement", "You write a one-paragraph release announcement.", ["Read", "Write"]),
        ],
        "artifacts": [
            art("request", "What the person asked for", ".work/runs/{run}/request.md"),
            art("plan", "The release plan", ".work/runs/{run}/plan.md"),
            art("change", "What changed in the code", ".work/runs/{run}/change.md"),
            art("docs", "What changed for users", ".work/runs/{run}/docs.md"),
            art("build", "The packaged build note", ".work/runs/{run}/build.md"),
            art("news", "The release announcement", ".work/runs/{run}/news.md"),
            REPORT,
        ],
        "scripts": [HAS_OK, BUILD],
    },
    [
        {
            "id": "main",
            "name": "Release review",
            "description": "",
            "steps": [
                {"id": "start", "name": "Start", "kind": "trigger", "on": "manual", "command": "release-review", "outputs": [port("request")]},
                {"id": "plan", "name": "Plan the release", "kind": "agent", "agent": "planner", "task": "RELEASE-PLAN: plan the release the request asks for.", "inputs": [port("request")], "outputs": [port("plan")]},
                {"id": "code", "name": "Change the code", "kind": "agent", "agent": "coder", "task": "RELEASE-CODE: change the code as the plan says, and end the change note with a line OK when done.", "inputs": [port("plan")], "outputs": [port("change")]},
                {"id": "docs", "name": "Write the docs", "kind": "agent", "agent": "scribe", "task": "RELEASE-DOCS: write the user notes for the plan.", "inputs": [port("plan")], "outputs": [port("docs")]},
                {"id": "tests", "name": "Change says OK?", "kind": "check", "script": "has-ok", "args": ["{{in.in}}", "{{out.fail}}"]},
                {"id": "pack", "name": "Package", "kind": "script", "script": "package", "args": ["{{in.change}}", "{{out.build}}"], "inputs": [port("change")], "outputs": [port("build")]},
                {"id": "news", "name": "Announce", "kind": "agent", "agent": "announcer", "task": "RELEASE-NEWS: announce the release from the docs.", "inputs": [port("docs")], "outputs": [port("news")]},
                {"id": "review", "name": "Ship it?", "kind": "gate", "question": "Ship this release?", "decisions": ["ship", "rework", "drop"], "inputs": [port("build"), port("news")]},
                {"id": "done", "name": "Shipped", "kind": "end", "result": "success", "inputs": [port("build")]},
                {"id": "dropped", "name": "Dropped", "kind": "end", "result": "cancelled", "inputs": [port("build")]},
            ],
            "connections": [
                conn("r1", "handoff", ("start", "request"), ("plan", "request")),
                conn("r2", "handoff", ("plan", "plan"), ("code", "plan")),
                conn("r3", "handoff", ("plan", "plan"), ("docs", "plan")),
                conn("r4", "handoff", ("code", "change"), ("tests", "in")),
                conn("r5", "loop", ("tests", "fail"), ("code", "plan"), maxAttempts=1),
                conn("r6", "handoff", ("tests", "pass"), ("pack", "change")),
                conn("r7", "handoff", ("docs", "docs"), ("news", "docs")),
                conn("r8", "after", "pack", "news"),
                conn("r9", "handoff", ("pack", "build"), ("review", "build")),
                conn("r10", "handoff", ("news", "news"), ("review", "news")),
                conn("r11", "handoff", ("review", "ship"), ("done", "build")),
                conn("r12", "handoff", ("review", "drop"), ("dropped", "build")),
                conn("r13", "loop", ("review", "rework"), ("plan", "request"), maxAttempts=1, onExhausted="dropped"),
            ],
        }
    ],
)
write("fidelity-release", release)

# ─── 2. Ticket split: one agent step run per item (fan-out 3, seven items), worktrees, an item
#        that halts and is retried, and a script that reads every item's result.
COUNT = script(
    "tally",
    "Counts the task results",
    'set -euo pipefail\nout="${1:?usage: tally <out>}"\nmkdir -p "$(dirname "$out")"\n'
    'n=$(ls "$(dirname "$out")"/result-*.md 2>/dev/null | wc -l | tr -d " ")\necho "results: $n" >"$out"\n',
)
split = doc(
    "ticket-split",
    "Split a ticket into tasks, do each task in its own worktree three at a time, then tally.",
    {
        "agents": [
            agent("splitter", "Splits a ticket", "You split a ticket into small tasks, one per line.", ["Read", "Write"]),
            agent("worker", "Does one task", "You do one small task.", ["Read", "Write", "Edit"], workspace="worktree"),
        ],
        "artifacts": [
            art("request", "The ticket", ".work/runs/{run}/request.md"),
            art("tasks", "One task per line: `- <task>`", ".work/runs/{run}/tasks.md", items="^- "),
            art("result", "What one task did", ".work/runs/{run}/result-{item}.md"),
            art("tally", "How many tasks finished", ".work/runs/{run}/tally.md"),
        ],
        "scripts": [COUNT],
    },
    [
        {
            "id": "main",
            "name": "Ticket split",
            "description": "",
            "steps": [
                {"id": "start", "name": "Start", "kind": "trigger", "on": "manual", "command": "ticket-split", "outputs": [port("request")]},
                {"id": "split", "name": "Split the ticket", "kind": "agent", "agent": "splitter", "task": "SPLIT-TICKET: split the ticket into tasks.", "inputs": [port("request")], "outputs": [port("tasks")]},
                {"id": "do", "name": "Do one task", "kind": "agent", "agent": "worker", "task": "DO-TASK: do your one task.", "inputs": [port("tasks")], "outputs": [port("result")]},
                {"id": "tally", "name": "Tally", "kind": "script", "script": "tally", "args": ["{{out.tally}}"], "inputs": [port("result")], "outputs": [port("tally")]},
                {"id": "done", "name": "Done", "kind": "end", "result": "success", "inputs": [port("tally")]},
            ],
            "connections": [
                conn("t1", "handoff", ("start", "request"), ("split", "request")),
                conn("t2", "dispatch", ("split", "tasks"), ("do", "tasks"), forEach="tasks", fanOut=3, join="all"),
                conn("t3", "handoff", ("do", "result"), ("tally", "result")),
                conn("t4", "handoff", ("tally", "tally"), ("done", "tally")),
            ],
        }
    ],
)
write("fidelity-split", split)

# ─── 3. Incident triage: parallel investigators that may each ask the person at the same time,
#        a nested workflow run as copies per suspect with its own check loop that can run out of
#        tries, and a final gate.
FIXED = script(
    "fixed",
    "Passes when the fix note has a line FIXED",
    'set -euo pipefail\nin="${1:?usage: fixed <fix> <report>}"\nout="${2:?usage: fixed <fix> <report>}"\n'
    # the task asks for a line FIXED: only that whole line passes, never "NOT FIXED"
    'if grep -qx "FIXED" "$in"; then exit 0; fi\nmkdir -p "$(dirname "$out")"\n'
    'echo "not-fixed: $(basename "$in") has no line FIXED" >"$out"\nexit 1\n',
)
triage = doc(
    "incident-triage",
    "Two investigators look at an incident at once (each may ask the person), then each suspect is fixed in its own copy.",
    {
        "agents": [
            agent("logs", "Reads the logs", "You read logs and name what you see.", ["Read", "Write"]),
            agent("metrics", "Reads the metrics", "You read metrics and name what you see.", ["Read", "Write"]),
            agent("lead", "Leads the incident", "You list the suspects to fix, one per line.", ["Read", "Write"]),
            agent("fixer", "Fixes one suspect", "You fix one suspect. When it is fixed, your fix note has a line that says only FIXED.", ["Read", "Write", "Edit"]),
        ],
        "artifacts": [
            art("request", "The incident", ".work/runs/{run}/request.md"),
            art("logview", "What the logs show", ".work/runs/{run}/logview.md"),
            art("metricview", "What the metrics show", ".work/runs/{run}/metricview.md"),
            art("suspects", "One suspect per line: `- <suspect>`", ".work/runs/{run}/suspects.md", items="^- "),
            art("fix", "The fix of one suspect", ".work/runs/{run}/fix.md"),
            REPORT,
        ],
        "scripts": [FIXED],
    },
    [
        {
            "id": "main",
            "name": "Incident triage",
            "description": "",
            "steps": [
                {"id": "start", "name": "Start", "kind": "trigger", "on": "manual", "command": "incident-triage", "outputs": [port("request")]},
                {"id": "logs", "name": "Read the logs", "kind": "agent", "agent": "logs", "task": "TRIAGE-LOGS: say what the logs show about the incident.", "inputs": [port("request")], "outputs": [port("logview")], "canAskHuman": True},
                {"id": "metrics", "name": "Read the metrics", "kind": "agent", "agent": "metrics", "task": "TRIAGE-METRICS: say what the metrics show about the incident.", "inputs": [port("request")], "outputs": [port("metricview")], "canAskHuman": True},
                {"id": "lead", "name": "List suspects", "kind": "agent", "agent": "lead", "task": "TRIAGE-LEAD: list the suspects from both views.", "inputs": [port("logview"), port("metricview")], "outputs": [port("suspects")]},
                {"id": "fixes", "name": "Fix each suspect", "kind": "workflow", "workflow": "fix-one", "inputs": [port("suspects")], "outputs": [port("fix")]},
                {"id": "close", "name": "Close the incident?", "kind": "gate", "question": "Close the incident?", "inputs": [port("fix")]},
                {"id": "done", "name": "Closed", "kind": "end", "result": "success", "inputs": [port("fix")]},
            ],
            "connections": [
                conn("i1", "handoff", ("start", "request"), ("logs", "request")),
                conn("i2", "handoff", ("start", "request"), ("metrics", "request")),
                conn("i3", "handoff", ("logs", "logview"), ("lead", "logview")),
                conn("i4", "handoff", ("metrics", "metricview"), ("lead", "metricview")),
                conn("i5", "dispatch", ("lead", "suspects"), ("fixes", "suspects"), forEach="suspects", fanOut=2, join="all"),
                conn("i6", "handoff", ("fixes", "fix"), ("close", "fix")),
                conn("i7", "handoff", ("close", "approve"), ("done", "fix")),
                conn("i8", "loop", ("close", "reject"), ("lead", "logview"), maxAttempts=1),
            ],
        },
        {
            "id": "fix-one",
            "name": "Fix one suspect",
            "description": "",
            "steps": [
                {"id": "in", "name": "Suspect", "kind": "trigger", "on": "called", "outputs": [port("suspects")]},
                {"id": "fix", "name": "Fix it", "kind": "agent", "agent": "fixer", "task": "TRIAGE-FIX: fix your suspect: {line}. Once it is fixed, write a line FIXED in the fix note.", "inputs": [port("suspects")], "outputs": [port("fix")]},
                {"id": "verify", "name": "Fixed?", "kind": "check", "script": "fixed", "args": ["{{in.in}}", "{{out.fail}}"]},
                {"id": "ok", "name": "Fixed", "kind": "end", "result": "success", "inputs": [port("fix")]},
            ],
            "connections": [
                conn("f1", "handoff", ("in", "suspects"), ("fix", "suspects")),
                conn("f2", "handoff", ("fix", "fix"), ("verify", "in")),
                conn("f3", "handoff", ("verify", "pass"), ("ok", "fix")),
                conn("f4", "loop", ("verify", "fail"), ("fix", "suspects"), maxAttempts=2),
            ],
        },
    ],
)
write("fidelity-triage", triage)
