# Find a workflow by describing a use case

Describe what you want to do ("fix a flaky test", "ship a small feature with approvals") and get
the workflows that fit, each with the reason it matched. The app searches the open project only;
the MCP tool searches every project unless you pass `project`.

Research behind the design: `/mnt/project-files/flowbench/search/research.md` (Zapier, n8n, Make,
GitHub Actions starter workflows, Raycast/Spotlight/Linear ⌘K, Glean, Algolia/Elastic hybrid).

## Where

- **App:** the sidebar's **Find** row, or ⌘K / Ctrl+K on any page. One field; results as you type.
  ↑↓ choose, ↵ opens the workflow, ⌘↵ asks the agent, Esc closes. When no
  workflow mentions the words: ask the agent, or **New workflow for this** (a new workflow in the
  open project, with your words as its description).
- **MCP:** `find_workflow` in the `flowbench` server (next to the run tools, [runs-mcp.md](runs-mcp.md)).
  Then `start_run` with `repo`, `project` and `workflow` runs that project's newest saved version.

## How it ranks

Two layers, words first and meaning on top (the hybrid pattern; no AI wait before results show).

1. **Words, instant** (`packages/core/src/search`). Each workflow is a digest: its name, command,
   description, its shape in words (approval gates, retries, parallel work, small or thorough),
   step names, the text inside steps (tasks, gate questions, done-when, what the End delivers), its
   agents, skills, scripts and inputs. Fields carry weights (name 3, command 2.5, description 2,
   shape 1.6, steps 1.4, agents 1.1, details 1, skills 0.8). Words are stemmed, expanded with a
   small table of software-team synonyms ("sign off" finds a Gate, "fix" finds "bug"), and the
   word being typed matches as a prefix. Score: BM25-style term weights × the share of the query's
   words found; startable workflows get a small lift; typing a name or command finds it first.
   Every hit names up to three places its words were found, with the matched words in bold.
2. **Meaning, on demand** (`POST /__flowbench/claude/find`, `packages/studio/src/find.ts`). "Ask
   Claude Code" (the agent in Assistant settings) sends the word matches first, then the other
   workflows (up to 30), as digests; the agent answers in JSON with up to three keys and one
   sentence each, or says nothing fits. It runs with no tools and no files, and any key that is
   not a candidate is dropped, so it can never invent a workflow.

The MCP tool has no agent inside: the calling AI is the meaning layer. It gets the word matches
with summaries and, when few words match, `others` (the remaining startable workflows) to judge.

## Where the workflows come from

Projects live in the Registry. The MCP tool reads every project at its newest saved version from
the Registry's `catalog.list` and ranks them with the Library's `find.workflows` (docs/library-spec.md
§6), both through the app's door to the Gateway; nothing is pushed from the browser. The app's own search reads
only the open project, as it is on screen (a draft included): another project's workflows never
show there.
