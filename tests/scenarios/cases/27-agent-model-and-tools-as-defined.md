---
id: S27
title: Each agent session uses the model and only the tools its definition gives it
area: engine (fidelity)
found: iterations 5-6 fidelity audits (passing)
severity: n/a (keep it passing)
old_engine: passing
workflow: workflows/doc-pass-v2.json (release-notes-writer has no Bash), workflows/ship-v2.json (Opus/Sonnet per agent), workflows/feature-lab-v8.json (Haiku)
repo: any
needs: a mock agent that tries a tool outside its list; a real-model smoke run to check model ids
---

## What happened (correctly)

- release-notes-writer tried Bash, which is not in its list. It was refused: "No such tool available: Bash".
- Every session's model family matched its agent definition (Haiku ×14, Opus/Sonnet ×11).

## What should happen

- Each turn's model resolves from the agent's `model` (or the target's alias map).
- Tools used ⊆ the agent's `tools`, plus the tools the compiler adds for the step's connections (Agent for dispatch, SendMessage for message, Bash for fb.sh) as recorded in the origin map.
- Refused tools are recorded as refused, not as used.
