# ADR-0058: A published version freezes its build; platform plumbing stays out of the pin

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decided by:** proposed by the "Run without writing to the person's repository" thread on the tech lead's direction (QA P16-2, 2026-12-07). The tech lead approved it on 2026-12-07 with one change, to the one-time upgrade (item 4, below). Accepted by the tech lead on assaf's delegation of 2026-12-06.
- **Builds on:**
  - ADR-0048: a run never writes the person's repository.
  - ADR-0056: the engine lays the dress effects; the Gateway asks the Compiler.
  - ADR-0055: readers accept newer minor versions.
  - ADR-0041 (agents get repository settings from the engine) and ADR-0042 (platform plumbing never touches the user's definitions): the plumbing/intent boundary.
  - compiler-spec §2: one pinned hash, QA P13-5.
- **Supersedes in part:** ADR-0056 item 2.2 (the dress is planned from a recompiled document, pinned to the published hash).
- **Status notes:** Done (2026-12-07). The build is frozen and kept by the Registry (#215, #217); the engine lays today's plumbing over the stored build and checks the meaning held (#219, #221); a version that cannot run as it is kept carries its reason (#224, P7-2); and the Run dialog's Check stops on that reason with the way on: "Open as draft" when it does not compile today, "Publish again as vN+1" when only its kept plan is unreadable (the Check stop PR). The two hashes over intent stay as Known debt.

## Context

**The symptom (QA P16-2).** After #196, every compiler or kit release refuses every published version at Check. For example, v2 compiled `141d425b` but was pinned `7df44588`. Each platform release forces the person to publish every version again.

**The cause.** A published version keeps three things in the Registry:
- its document;
- its run plan;
- the *hash* of its harness.

It does not keep the harness itself. So every Check, start and install recompiles the frozen document with today's compiler and compares the result with the pin (`Compiler.pinned`). The pin is a function of the document, the compiler and the kit (compiler-spec §2). Any change to the compiler or the kit therefore changes it, even a change to a version string the workflow never sees.

**What the harness holds.** Every file `compile()` emits for `examples/dogfood/mini.workflow.json` (kit 0.7.0):

| File (in the harness → in the repository) | Policy | Comes from | Kind |
|---|---|---|---|
| `payload/claude/agents/writer.md` → `.claude/agents/writer.md` | managed | the workflow's agents, rules, permissions | **intent** |
| `payload/settings.json` → `.claude/settings.json` | json-merge | the workflow's permissions, hooks and servers, **plus** platform grants (the `fb.sh` allow) | **intent + plumbing** |
| `payload/flowbench/workflow.json` → `.flowbench/workflow.json` | managed | the document itself | **intent** |
| `payload/flowbench/manifest.json` → `.flowbench/manifest.json` | managed | the workflow's params, steps and needs, **plus** `compilerVersion`, `kitVersion` | **intent + plumbing** |
| `payload/flowbench/VERSION` → `.flowbench/VERSION` | managed | the kit version | plumbing |
| `payload/flowbench/bin/fb.sh` → `.flowbench/bin/fb.sh` | managed | the kit | plumbing |
| `payload/gitignore.lines`, `payload/gitattributes.lines` | lines | the kit's line rules | plumbing |
| `harness.json`, `manifest.json` | harness-only | the harness's definition and steps, **plus** (manifest) `compilerVersion`, `kitVersion` | **intent** (manifest: **intent + plumbing**) |
| `harness.lock.json`, `origins.json`, `VERSION`, `README.md` | harness-only | metadata; the lock carries `compilerVersion` and `kitVersion` | plumbing (provenance) |
| `payload/codex-hooks.json` → `.codex/hooks.json` (Codex) | json-merge | the agents' hooks, **inside** the platform's launch wrapper | **intent + plumbing** |
| `payload/pi/extensions/flowbench-guard.ts` (Pi) | managed | the workflow's rules, hooks and tools, **inside** the platform's guard code | **intent + plumbing** |
| `install.sh`, `uninstall.sh`, `bin/dress.mjs`, `.gitattributes` | harness-only | the kit | plumbing |

Most of the tree, and so most of the hash, is plumbing. Plumbing is exactly what a platform release changes.

**The rule for classing a file: by author, not by file.** What the workflow declares (its agents, hooks, permission rules, tools) is intent. The mechanism that enforces it (guard code, launch wrappers, any rule or hook the platform adds for itself) is plumbing. A file that holds both is hashed through an *intent view* that keeps only the workflow's part: the manifest without `compilerVersion` and `kitVersion`, Claude's settings without the platform's own rules, Codex's hooks as agent + runtime + script without the wrapper, and the Pi guard's rules, hooks and tools without its code.

## Decision

### 1. A published version freezes its build, not only its document

- **At publish, the Registry stores the build.** That is the run plan plus the compiled *intent* files (item 2), content-addressed by the pin. The Registry already compiles at publish (Definitions port, `plan.compile`); it now also keeps what that compile made.
  - One build is stored per pin, as a blob table keyed by the hash. Two versions with the same intent share one blob.
  - The build has bounds (R5). The store has its own assumption row.
- **Runs dress from the stored build.** The Gateway reads the build with the version (`version.build`) and proves it: the hash over its files must equal the pin. The function is the one the compiler uses, `path\0mode\0sha256\n` in path order, moved into contracts so both call the same code.
  - The Gateway then asks the Compiler to plan the dress *of that build*: `dress.reads {build, locks}` and `dress.plan {build, repo, options}`.
  - The planner is already a pure function of a file tree and a repository snapshot (`planDress(tree, snapshot)`), so it needs no document and runs no compile.
- **Check verifies, it never recompiles.**
  - The build exists.
  - Its files hash to the pin.
  - This engine reads its plan format: the plan contract's major is the same, and a newer minor is tolerated (ADR-0055).
  - Today's compiler is not asked what it would make, and nothing is compared with it.

### 2. Platform plumbing is out of the pin

- **The pin is the hash of the intent files only.** That means `.claude/agents/*`, the workflow's own share of `.claude/settings.json`, `.flowbench/workflow.json`, and `.flowbench/manifest.json` without `compilerVersion` and `kitVersion`.
  - Provenance (the compiler and kit that built it) is kept with the build as metadata, outside the hash.
- **Plumbing is the engine's, at run time, from its own version.** This covers `fb.sh` and its settings grant, the guards, the target adapters' fixed files, `.gitignore` and `.gitattributes` lines, `VERSION`, and `run.env`. The engine lays these as a second set of ADR-0056 effects, next to the build's effects, in the same overlay, out of git's sight.
  - A plumbing change is an engine release. It never alters a pin, never touches a stored build, and never asks the person for anything.
  - This is the 2026-12-04 plumbing/intent split (ADR-0041, ADR-0042), now held in storage too.
- **Implementation order.** First, the compiler emits intent and plumbing as two trees (`build.intent`, `build.plumbing`), so the inventory above is enforced by a test, not a list. Then the engine takes plumbing from its own kit copy. Until that lands, the plumbing tree travels with the dress effects but stays out of the hash.

### 3. A real incompatibility is the only time the person acts

- A stored build whose plan this engine cannot read (another major of the plan contract) is refused with reason `plan-format`.
- A version stored before builds existed, which the upgrade could not rebuild (item 4), is refused with reason `build-missing`.
- In both cases the person's act is P7-2's **"Publish again as vN+1"**. PR B gives that refusal its reason-coded words and button, replacing today's "Set it up in Settings › Runs".
- As built (P7-2, #224 and the Check stop PR): the Registry's refusal of `version.plan` names the reason in its details, `{republish, problems}`. `plan-unreadable` (its plan cannot be read and its document compiles today) gets **"Publish again as vN+1"**; `does-not-compile` (an older Registry's `build-missing`) gets **"Open as draft"**, since publishing it again would fail the same way. The Run button opens the dialog for such a version, so the Check says why and offers the act.
- No other compiler or kit change refuses a published version.

### 4. Existing versions: a one-time Registry upgrade, recorded

Old pins hashed plumbing, so today's compiler reproduces almost none of them. A republish would compile the same document with today's compiler anyway and get the same result, with only version noise. So the upgrade does the same thing once, in the open:

- **Each version without a build** is built from its own frozen document with the current compiler. Its intent tree is stored and the version is re-pinned to the intent hash.
- **The re-pin is recorded and shown.** The version keeps `rebuilt: {compiler, at, previous}`, where `previous` is its old pin. The version page and each of its runs say "Build recorded on <compiler> at upgrade, <date>". It is an honest, recorded re-pin, never a silent one.
- **Only a document that no longer compiles** is marked `republish: {reason: 'build-missing', compiler, problems}`. The runs list and the version page say so, with P7-2's "Publish again as vN+1".
- **Safe to run again.** The upgrade is journaled like the store's other upgrades, with a `.bak` first. A version that already has a build is left as it is.

### 5. Install harness (ADR-0048 amendment 4) follows

- The installable harness is compiled at install time from the version's document with today's compiler. It is its own artifact, its hash domain-separated, never a pin.
- The version is proven by its stored build's pin (it exists and verifies), not by recompiling and comparing.
- The installable artifact names the compiler that made it in its lock. Its tool-server form is intent from the version plus today's `.mcp.json` shape.

## Consequences

- **Platform releases stop breaking published versions.** A compiler or kit release changes what new publishes build and what the engine lays as plumbing. It never changes a stored build or a pin.
- **"Frozen" means frozen, from the upgrade on.** A run of v3 next month dresses exactly the intent files v3 was published with, even if a compiler fix would emit them differently today. A person who wants the fix publishes v4: the ordinary act, now explicit.
- **A newer rule reaches a version only through the one-time upgrade.** Versions published before this ADR had no frozen build, so the upgrade compiled them with today's rules, and a version that was never sound was marked to publish again (on the first real store, 11 of 29: an empty Main, an agent without a task, a rule naming `fb.sh`; the tech lead judged each a real "does not compile"). From now on a frozen build is never re-judged.
- **The Registry grows by one blob per distinct build.** Builds are small (KBs), and shared intent is stored once.
- **Contract changes, each a change file:**
  - compiler: `dress.reads` and `dress.plan` take a `build`; a new `build.compile` answers intent and plumbing apart.
  - registry: `version.build`; `VersionPublished` carries the build hash.
  - gateway: refusal reasons `plan-format` and `build-missing`.
- **The engine gains a plumbing source of its own** (its kit copy). This tightens ADR-0056: the Gateway still asks the Compiler for the *dress plan*, but plumbing effects come from the engine.
- **Tests that must exist:**
  - A compiler or kit version bump leaves every stored build passing Check.
  - A tampered build (files that do not hash to the pin) is refused.
  - A plan of another major is refused with `plan-format`.
  - The upgrade records a build for every version that compiles, with its compiler and date, and marks only one that does not compile.
  - The inventory test: every emitted file is classed as intent or plumbing.

## Known debt

- **Two hashes over intent.** The pin is the intent hash of the build as stored. After a dress lays today's plumbing over it, the Compiler checks a second hash, `meaningHash`, so that laying never changes what the workflow says. That hash is the intent view with Claude's agent hooks compared by meaning (agent, event, matcher, runtime and script), however they are wired: frontmatter or `claude-hook.mjs` calls in settings. It is a second hash because folding it into the pin would re-pin every stored build with hooks, hours after the one-time upgrade. The next time the intent view has to change for any other reason, `meaningHash` is folded into the pin in that same recorded re-pin, and only one hash is kept after that (tech lead, 2026-12-07).

## Alternatives considered

- **Keep recompiling, pin only the intent subset.** Smaller change: no stored builds. But a compiler change that alters an agent's emitted text, a permission's spelling, or a settings merge still breaks every version. The person still pays for platform work. Rejected: it narrows the blast radius and keeps the cause.
- **Keep every compiler release and recompile each version with the compiler that published it.** This is reproducible, but the Gateway would have to load N compiler versions side by side, and a security fix in an old compiler could never reach old versions. Rejected: a stored build gives the same fidelity with one compiler.
- **Re-pin silently at upgrade to what today's compiler makes.** It breaks "a published version is frozen" without saying so. Rejected. Item 4 re-pins the same way, but records and shows it.
- **Mark every version whose old pin today's compiler does not reproduce for republish.** That would be nearly every version, because old pins hashed plumbing. The republish would make the same build, with more work for the person. Rejected in review.
- **Store the whole tree, plumbing included.** Simpler to build, but then a run of an old version would carry the old `fb.sh` and guards: plumbing pinned to the past, which is the opposite of the principle that the platform's behaviour depends only on the platform. Rejected.
