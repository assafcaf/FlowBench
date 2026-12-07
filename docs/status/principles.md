# Principles

The product owner set these. Every change keeps them. Changing one is the owner's call, never a thread's.

## The platform

1. **Platform behaviour depends only on the platform.** A workflow or repository never changes how the platform behaves. The platform supports any workflow, and it is generic, robust and self-contained, with no external dependency.
2. **We own the infrastructure; the person owns the workflow.** The engine runs exactly what the workflow defines. It never compensates for the design or judges it. A merge conflict between parallel copies that edit one file is the workflow's issue.
3. **Never touch the user's agent calls.** Execution injects no tokens of its own into agent LLM calls to get UI structure. Rendering comes from parsing output or from the harness's own features, and it stays harness-agnostic, not Claude-only.
4. **Plumbing never collides with intent.** The platform's plumbing never silently overrides what the person declared (rules, permissions). Better: the platform does the plumbing itself. Otherwise, the compiler says plainly what it overrides or skips. The compiler proves an agent can follow every rule it gets, and it fails compilation rather than finding out mid-run.
5. **Generic, never tuned to an example.** Features work for any workflow. Example workflows and example runs are for learning only.
6. **A run never writes the person's repository.** It works in the engine's own clone. It pushes only to the repository's own origin, and only with a credential the person granted in the Run dialog.
7. **Ask through a file.** An agent asks a question only by writing a declared question file. A version that can't compile still publishes, marked not runnable. A crash mid-turn halts and asks.

## The build

8. **Services with defined contracts.** Each service owns its database, with no reliance on browser storage. Everything must be deployable to a server.
9. **The engineering standard applies to everything:** code, design, architecture and stack ([../engineering-standard.md](../engineering-standard.md)). Every decision is an ADR, and every assumption is written down.
10. **Fix causes, not symptoms.** Design robustly from first principles instead of chasing bugs one by one.

## The experience

11. **Minimal, Apple-like design.** Less is more, and every element needs a reason to exist. Screens are visual, not text-heavy.
12. **Grounded in research.** Each design or product decision is justified by how leading products solve the same problem, including their anti-patterns.
13. **Test like a person.** Stress tests build, save and run realistic, complex workflows through the UI, and show live tokens per agent.
