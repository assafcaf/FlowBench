# Recorded ACP transcripts

What a real agent sent the engine in one turn (ADR-0051 item 3). `transcripts.test.ts` folds each
`<harness>-<date>.json` and checks it against the `.folded.json` beside it.

## Record one

With the agent installed and signed in, in the engine's container (or anywhere `FLOWBENCH_ENGINE_AGENT` and `FLOWBENCH_ENGINE_AGENTS` are
set as the engine's), so the agent starts exactly as a run starts it, with its env, meta,
`modelAt` and options:

```sh
cd packages/agent-acp
FLOWBENCH_RECORD=claude FLOWBENCH_RECORD_OUT=/data/engine/transcripts npx vitest run test/record.test.ts
FLOWBENCH_RECORD=codex  FLOWBENCH_RECORD_OUT=/data/engine/transcripts npx vitest run test/record.test.ts
FLOWBENCH_RECORD=pi     FLOWBENCH_RECORD_OUT=/data/engine/transcripts npx vitest run test/record.test.ts
```

`FLOWBENCH_RECORD_OUT` is a folder that outlives the container (`/data/engine` is the engine's volume); without it the
file goes to `test/transcripts/`. `FLOWBENCH_RECORD_AGENT` names another agent command instead of
the engine's. Copy the file into `test/transcripts/` in a checkout.

Then pin the fold, read both files, and take the harness out of `PENDING` in `transcripts.test.ts`:

```sh
FLOWBENCH_PIN=1 npx vitest run test/transcripts.test.ts
```

A transcript keeps the agent's own messages only: its `session/update` notifications and its answer
to the prompt. It holds the temporary folder's path and the agent's words; nothing else of the machine.

Each harness in `PENDING` (`transcripts.test.ts`) has its own dated TODO: past that date it fails
the suite. Claude Code was recorded on 2026-12-06 (claude-agent-acp 0.113.0); Codex and Pi are due
2027-03-31 (moved from 2026-12-20: recording them is parked until a key for them is on the PC, FLOW-84).
