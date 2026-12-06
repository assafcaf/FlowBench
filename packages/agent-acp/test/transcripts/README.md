# Recorded ACP transcripts

What a real agent sent the engine in one turn (ADR-0051 item 3). `transcripts.test.ts` folds each
`<harness>-<date>.json` and checks it against the `.folded.json` beside it.

## Record one

On a machine where the agent is installed and signed in:

```sh
cd packages/agent-acp
FLOWBENCH_RECORD=claude FLOWBENCH_RECORD_AGENT='{"command":"claude-agent-acp"}' npx vitest run test/record.test.ts
FLOWBENCH_RECORD=codex  FLOWBENCH_RECORD_AGENT='{"command":"codex-acp","target":"codex"}' npx vitest run test/record.test.ts
FLOWBENCH_RECORD=pi     FLOWBENCH_RECORD_AGENT='{"command":"pi-acp","target":"pi"}' npx vitest run test/record.test.ts
```

Then pin the fold, read both files, and take the harness out of `PENDING` in `transcripts.test.ts`:

```sh
FLOWBENCH_PIN=1 npx vitest run test/transcripts.test.ts
```

A transcript keeps the agent's own messages only: its `session/update` notifications and its answer
to the prompt. It holds the temporary folder's path and the agent's words; nothing else of the machine.
