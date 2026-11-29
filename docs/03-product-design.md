# 03 · Product design

What the flowbench-compiler UI is, screen by screen, and the patterns it borrows. It builds on the
POC design language (`/mnt/project-files/flowbench/poc/06-design-language.md`: neutral chrome,
13px base, hairlines, mono only for identifiers) and the team principles: pick entities, don't
type; visual not text-heavy; derived values read-only; every entity reference is a linked chip
with a type colour + glyph; validation is one list shown next to the thing; clean, not crowded.

**The product in one line:** draw a workflow from Library entities, see every problem in one list,
read the exact files it compiles to (and which block each line came from), then download the
harness or dress a repo with it.

Research date: 2026-11-29.

## 1 · Sources

| Product | What we looked at | Link |
|---|---|---|
| OpenAI Agent Builder | Typed edges between nodes, preview run, publish = versioned snapshot, "Code" export. **Being shut down 2026-11-30**: a pattern source, not a competitor | [guide](https://developers.openai.com/api/docs/guides/agent-builder), [AgentKit](https://openai.com/index/introducing-agentkit/) |
| CC Workflow Studio | React Flow canvas that exports to `.claude/agents/` and `.claude/commands/`; JSON saved beside the code; CLI and MCP server share one file | [README](https://cdn.jsdelivr.net/gh/breaking-brake/cc-wf-studio@main/README.md) |
| n8n | Focus panel: selecting a node shows its parameters on the right, beside the canvas; the full modal stays. Users asked for it to hide when nothing is selected | [canvas test](https://community.n8n.io/t/help-us-test-some-canvas-improvements/201703), [NDV update](https://blog.n8n.io/reduce-context-switching-with-node-details-view-product-update) |
| Kestra | Code, no-code and topology panels side by side, always in sync; Form / Source tabs per task; `/` inserts a block; Errors behind a top-right button | [editor](https://kestra.io/docs/ui/flows) |
| Windmill | Groups with a coloured border; subflows expand inline or collapse; notes on the canvas also show in run views | [flow editor](https://windmill.dev/docs/flows/flow_editor) |
| Retool Workflows | Left panel tabs (Blocks, **Outline** = all blocks as a list, Triggers, Releases); autolayout; Graph / Tree views; Publish release | [IDE](https://docs.retool.com/workflows/concepts/ide) |
| Dify | Variables are picked from a dropdown, or with `/` inside long text, never typed | [key concepts](https://docs.dify.ai/en/use-dify/getting-started/key-concepts) |
| Flowise Agentflow V2 | Human Input node (proceed / reject); Loop node with Max Loop Count (default 5) | [Agentflow V2](https://docs.flowiseai.com/using-flowise/agentflowv2) |
| Zapier Canvas | Diagram first, then turn the plan into drafted automations; diagrams link to real objects | [announcement](https://zapier.com/blog/announcing-zapier-canvas/) |
| Make | Route labels drawn horizontally on the wire, numbered route order, visible fallback route | [route enhancements](https://community.make.com/t/feature-spotlight-visual-filter-route-enhancements/102782) |
| Dagster | Large DAGs: collapsible groups, node filtering, arrow-key moves between parent / child / sibling, Dagre layout | [scaling DAG viz](https://dagster.io/blog/scaling-dag-visualization) |
| Airflow | Graph view for structure, Grid view (task × run) for state; failed / retried shown by colour **and** tooltip | [UI overview](https://airflow.apache.org/docs/apache-airflow/3.0.6/ui.html) |
| LangGraph Studio | Graph mode (nodes, intermediate state) vs a simpler Chat mode for the same graph | [Studio](https://docs.langchain.com/langsmith/studio.md) |
| React Flow | `isValidConnection`: refuse a bad wire while it is being drawn; prevent-cycles example | [validation](https://reactflow.dev/examples/interaction/validation), [cycles](https://reactflow.dev/examples/interaction/prevent-cycles) |
| Terraform plan | `+` create, `~` update, `-` destroy, `-/+` replace, one summary line ("4 to add, 0 to change…"), "forces replacement" names the cause; a saved plan applies exactly what it lists | [plan tutorial](https://developer.hashicorp.com/terraform/tutorials/cli/plan) |
| GitHub Actions | A graph per run; each job has a status icon; clicking a job opens its log | [visualization graph](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-the-visualization-graph) |
| Vercel | Deployment Source tab: inputs and build output as one browsable file tree | [changelog](https://vercel.com/changelog/inspect-your-deployment-source-and-build-output-files) |
| Nx generators | One line per file: `CREATE path`, `UPDATE path`; `--dry-run` changes nothing | [creating files](https://nx.dev/docs/extending-nx/creating-files.md) |
| Backstage | Entity page with a Relations card; every related entity is a link labelled with the relation; graph filtered by kind | [entity relationships](https://backstage.io/docs/getting-started/viewing-entity-relationships) |
| Figma components | Main component vs instance; swap an instance from a searchable menu (file + libraries); overrides kept on swap | [swap instances](https://help.figma.com/hc/en-us/articles/360039150413) |
| PAD (target output) | `.claude/{agents,skills,workflow}`, `pad.lock`, `--dry-run`, three-way merge on update, "files that are yours are never overwritten" | `assafcaf/pad` README |
| Critique | "Flow editors are broken": logic hidden inside nodes, deep nested menus, overloaded nodes, edge cases wired by hand | [dev.to](https://dev.to/steampixel/im-done-flow-editors-are-broken-and-you-all-know-it-n1e) |

## 2 · Principles

Each one names the product that shows it works (or the one that shows what goes wrong without it).

1. **Pick, never type, an entity.** Agents, skills, rules, artifact types, machines are chosen from
   a searchable picker that lists Library and workflow scope. *Dify* (variable picker, `/`
   insert), *Figma* (instance swap menu). Anti-pattern: typing an agent id into a text field.
2. **Every reference is a linked chip: type glyph + hue + name.** Clicking opens the entity's page.
   *Backstage* (relations as labelled links). Text stays `--fg`; the hue is on the glyph only.
3. **Definition vs use.** A Library agent is the main component; an Agent step is an instance that
   may add to it but never edits it in place. The step shows what it adds as an overlay.
   *Figma* (main / instance, overrides), *Backstage* (entity page, uses secondary).
4. **Inspector beside the canvas, not over it.** Select a block → right panel; nothing selected →
   panel shows the workflow. *n8n* focus panel (and its users' ask to hide it when empty).
5. **Show logic on the graph.** Branch conditions, loop limits, gate outcomes and the artifact a
   wire carries are drawn on the wire, not buried in a node. *Make* (labels on routes, fallback
   visible); critique of hidden node logic (dev.to).
6. **Refuse bad wires while drawing.** A port only accepts a compatible artifact type; a loop
   without a pass/fail block or Gate cannot close. *React Flow* `isValidConnection`.
7. **One list of problems, shown next to the thing.** Validate is a single list; each row is
   pinned to its block (a badge on the block, a row in the inspector). Same list gates Compile.
   Counter-example: *Kestra*'s Errors behind a top-right button.
8. **Typed contracts between steps.** Ports carry artifact types; the inspector shows what comes
   in and what must go out. *OpenAI Agent Builder* typed edges.
9. **Derived values are read-only and say where they come from.** The composed prompt, resolved
   permissions and file contents are shown, never edited; each line links to its source block.
   *Terraform* plan (cause per change: "forces replacement").
10. **Preview = plan: one summary line, then a per-file list.** `+ 12 new · ~ 2 changed · 0 removed`,
    then the tree. *Terraform*, *Nx* (`CREATE` / `UPDATE`), *Vercel* (output as a file tree).
11. **What you preview is what lands.** Download and Dress apply the exact preview (same hash);
    a changed workflow invalidates it. *Terraform* saved plans.
12. **Dress is safe by default.** Dry run first, never overwrite a file the repo owns, three-way
    merge on re-dress, write a lock. *PAD* installer and `/pad-update`.
13. **Two views of one source.** Canvas and a read-only YAML/JSON view stay in sync; the JSON is
    the file the CLI reads. *Kestra* (code / no-code / topology), *CC Workflow Studio* (one JSON
    for UI, CLI and MCP).
14. **Stay legible as it grows.** Auto-layout, nested workflows collapse to one block, an Outline
    list of all blocks, keyboard moves between neighbours. *Dagster*, *Retool* Outline, *Windmill*.
15. **Clean by default.** A block shows kind, name, agent chip and at most 3 reference chips + "+n";
    the rest is in the inspector. Anti-pattern: overloaded nodes (critique), Make "spaghetti".

## 3 · MVP screens

Shell: left sidebar (Library, Workflows, Compile, Dress), page header with the workflow name, its
status pill (`✓ ready` / `✗ 3 errors`) and one primary button. Everything 1440 px first, readable
at 768 px; phone is out of scope (§6).

### 3.1 Library
- **List:** tabs Agents · Skills · Rules · Artifact types. Each row: type tile (glyph + hue), name,
  one-line description, "used in n blocks" (link). Search at the top, `+ New` as the one primary.
- **Entity page:** head (tile, name, description, owner), then the definition as written: for an
  agent, the rendered `role.md`, model, tools / allow / deny as chips, skills and rules as linked
  chips. Right rail: **Used in** (each block a link into its workflow). Edit opens the same page in
  form mode; fields that pick show a picker, never a free id.
- **Picker** (shared component): modal or popover, search, groups by scope (Library / this
  workflow), shows the chip it will insert. Used by every reference field in the app.

### 3.2 Workflow canvas + inspector
- **Left:** palette (Trigger, Agent step, Script, Script · pass/fail, Gate, Workflow, End) and an
  Outline tab (all blocks as a list, problems first).
- **Centre:** canvas, left-to-right auto-layout, Tidy up, fit, minimap past ~20 blocks. Blocks are
  compact cards; a red corner badge with a count when the block has problems. Wires drawn by kind
  (§4.3), artifact chip mid-wire, loop wires labelled "↺ ≤3 tries". Nested workflow = one block;
  double-click enters it, a breadcrumb leads back.
- **Right (inspector, 340 px):** for an Agent step, top to bottom: agent chip (picker), uses
  (skills, rules: chips + add), inputs / outputs (ports with their artifact type), task and "done
  when · judged by" (pick a pass/fail block or Gate), then a fold with the composed prompt
  (read-only, each section tagged with where it came from). Tabs: Details | Problems (n).
- Header: status pill, Undo / Redo, **Compile** as the primary.

### 3.3 Validate panel
- A bottom drawer on the canvas (also the Problems tab of the inspector, filtered to the block).
- One list, errors first: glyph + "Error"/"Warning", the block as a chip, what is wrong, how to
  fix it, and a **Fix** button when the fix is a pick (e.g. "Pick an agent" opens the picker).
- Clicking a row selects and centres the block. The list is the same one the CLI prints
  (`flowbench validate`), and Compile is disabled while it holds an error.

### 3.4 Compile preview
```
┌ PAD · compiled from draft · hash 3f9a… ─────────── + 14 new  ~ 2 changed  0 removed ┐
│ ▾ .claude/                  │ .claude/agents/owner.md                  [Raw] [Diff] │
│   ▾ agents/                 │ ┃ owner      1  ---                                   │
│     + owner.md        ●     │ ┃ owner      2  name: owner                           │
│     + evaluator.md          │ ┃ Library    5  You own one ticket end to end…        │
│   ▾ skills/                 │ ┃ Build ▸    9  ## Your task in "Build"               │
│   + settings.json           │ ┃ Org rules 14  Never push to main.                   │
│   ▾ workflow/  …            │                                                       │
│ + CLAUDE.md (snippet)       │ Came from: [Agent step Build] [agent owner] [rules Org]│
└─────────────────────────────┴───────────────────────────────────────────────────────┘
```
- **Left:** file tree with Terraform-style markers (`+` new, `~` changed vs the last compile or the
  dressed repo, `-` removed); a dot marks files touched by the selected block.
- **Right:** file viewer, mono, read-only. A gutter strip per line names its origin (block, Library
  entity, rule set) as a chip; hover highlights all lines from that origin. Diff mode shows `+`/`-`
  lines against the previous version.
- **Block ⇄ file link both ways:** selecting a block (mini graph in a fold above the tree) marks
  its files and lines; a file's "Came from" row lists the blocks and entities behind it.
- One summary line at the top; actions **Download .zip** and **Dress a repo** (primary).

### 3.5 Dress / export
- **Download:** zip of the preview plus `harness.json` (the source) and `harness.lock.json` (a dressed repo records `.claude/flowbench.lock.json`)
  (version + hash). Shows the hash it will contain.
- **Dress a repo:** a three-step stepper. (1) Target: shows the CLI command to copy
  (`npx flowbench dress . --harness <url> --dry-run`) and, later, a connected-repo pick.
  (2) Plan: the dry-run result as a list (`CREATE`, `UPDATE · merged`, `KEEP · yours`,
  `CONFLICT`), conflicts first, each opens a side-by-side diff. (3) Apply: writes files, the lock,
  and offers a branch + PR description listing what changed. Re-dressing an already-dressed repo
  uses the lock for a three-way merge.

## 4 · Visual language

### 4.1 Tokens (from 06, unchanged)
| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` / `--bg-sunken` / `--bg-raised` | `#F7F7F8` / `#F2F2F4` / `#FFFFFF` | `#0B0B0C` / `#09090A` / `#111113` | page / canvas, sidebar / cards, nodes, inputs (no shadows) |
| `--fg` / `--fg-2` / `--fg-3` | `#18181B` / `#52525B` / `#71717A` | `#EDEDEF` / `#A1A1AA` / `#8B8B94` | text / secondary / tertiary |
| `--line` / `--line-strong` | `#E4E4E7` / `#D1D1D6` | `#26262B` / `#34343A` | 1px hairlines |
| `--done-*` `--needs-*` `--failed-*` `--running-*` | green / orange / red / blue (`-fg`, `-bg`, `-solid`) | 06 §8.1 dark set | **state only**, always with glyph + word |
| `--focus` | `#2563EB` | `#60A5FA` | focus ring and a valid wire being drawn |
- 13px Inter-class sans, 12px floor on the canvas, mono only for paths, hashes, ids, file content.
- Spacing 4px grid; rows 32px; controls 32–36px; radius 6 (chips 4, cards 8).

### 4.2 Type hues (glyph only, never chip text)
| Type | Token | Hue | Glyph |
|---|---|---|---|
| Agent | `--t-agent` | fuchsia | ◉ |
| Skill | `--t-skill` | violet | ✦ |
| Rules | `--t-rules` | slate | § |
| Artifact type | `--t-artifact` | ochre | ▤ |
| Workflow / nested | `--t-workflow` | neutral | ⧉ |
| Script, Gate, Trigger, End | `--t-script` … | neutral, kind glyph | `›_` `◆` `▶` `■` |
Type hues stay clear of the four state hues; contrast of chip text ≥ 4.5:1 in both themes.

### 4.3 Connection kinds
| Kind | Line | End | Label |
|---|---|---|---|
| handoff | solid 1.5px | filled arrow | artifact chip |
| dispatch | solid 3px | fan into a stacked receiver (`||| ×n` parallel, `≡` serial) | brief chip |
| message | dashed 4-3 | open circle at start, open arrow, envelope mark | artifact chip |
| after | dotted 1-3 | open arrow | none (order only) |
| loop (retry) | dashed, routed over the row | arrow back | "↺ ≤n tries" |
A wire being drawn is `--focus` when the target port accepts it and `--failed-solid` with a reason tooltip
when it does not; a selected wire is 1px heavier with its endpoints highlighted.

## 5 · Out of scope for the MVP
- Running workflows: no runs, sessions, inbox, run graph, timelines or schedulers (that is the POC
  mock's Operate side; here we only compile).
- Live repo integration beyond the CLI: no GitHub app, no PR creation from the web app.
- Multi-user editing, comments, permissions/roles, org governance screens.
- Personal / project override layers and the full cascade view (one Library + one workflow only).
- Versions beyond "last compile vs now": no publish history, A/B, evaluations.
- AI "describe and generate the workflow" (Zapier Canvas / CC Workflow Studio style) and AI fixes.
- Executors other than Claude Code (no Codex, Cursor, Gemini targets).
- Phone layouts; templates gallery beyond one PAD example; marketplace of shared Library items.
- Editing compiled files in the preview (derived output is read-only; edit the source block).
