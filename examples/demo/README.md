# Demo: dress a sample project

`npm run demo` makes a throwaway Node project in `./.demo/sample-app` (its own `CLAUDE.md` and
`.claude/settings.json`, one commit), compiles `fixtures/pad-like/workflow.json` into
`./.demo/harness`, dresses the project with it, shows `git status`, commits the harness, runs
`fb.sh preflight` and prints how to start the workflow in Claude Code. `./.demo` is wiped at the start of every run and
is git-ignored; pass another folder with `node examples/demo/demo.mjs <dir>`.

Needs Node 20+, git (2.23 or later) and bash. The CLI is built on the first run if `packages/cli/dist` is missing.

What to look at in the transcript below:

- **Step 3**: the dry run (the default) lists every file; nothing is written until `--apply`.
- **Step 4**: the user's own `allow` rules are still there, first; the harness entries are added after
  (the deny rules keep agents from editing the harness files fb.sh runs).
  `flowbench undress .demo/sample-app --apply` puts the file back byte for byte.
- **Step 5**: the harness is committed first (worktree agents see only committed files, and a run
  starts only from a clean tree); then `PREFLIGHT OK`: scripts, permissions, config, the lock and
  the commit all check out. The `WARN` is expected: each run makes its own branch.
- **Step 6**: the entry skill is `ship`, so the workflow starts with `/ship <request>` in Claude Code.

## Transcript

Captured on 2026-11-29 with `npm run demo` (`flowbench` = `node packages/cli/dist/cli.js`,
the same as `npm run flowbench --`).

```text


── 1. A sample project: .demo/sample-app ─────────────────────────────
$ git log --oneline
824ee2a sample app
$ cat .claude/settings.json
{
  "permissions": {
    "allow": ["Bash(npm test)", "Bash(ls:*)"]
  }
}

── 2. Compile the PAD-like workflow into a harness ───────────────────
$ flowbench compile fixtures/pad-like/workflow.json --out .demo/harness
Compiled fixtures/pad-like/workflow.json into .demo/harness: 37 files.
Next: flowbench dress .demo/harness <repo>

── 3. Dress the sample project (a dry run first, then --apply) ───────
$ flowbench dress .demo/harness .demo/sample-app
Dress .demo/sample-app with ship 0.1.0: +25 new · ~2 changed · -0 removed · 0 kept · 0 unchanged
CREATE .claude/agents/owner.md
CREATE .claude/agents/planner.md
CREATE .claude/agents/spec-writer.md
CREATE .claude/agents/test-designer.md
CREATE .claude/flowbench/VERSION
CREATE .claude/flowbench/artifacts/spec.md
CREATE .claude/flowbench/bin/fb.sh
CREATE .claude/flowbench/claude-md-snippet.md
CREATE .claude/flowbench/config.env
CREATE .claude/flowbench/jobs/build/implement.md
CREATE .claude/flowbench/jobs/build/write-tests.md
CREATE .claude/flowbench/jobs/ship/plan.md
CREATE .claude/flowbench/jobs/ship/spec.md
CREATE .claude/flowbench/manifest.json
CREATE .claude/flowbench/rules/no-main-push.md
CREATE .claude/flowbench/rules/tests-first.md
CREATE .claude/flowbench/scripts/diff-stat.sh
CREATE .claude/flowbench/scripts/no-main-branch.sh
CREATE .claude/flowbench/scripts/run-tests.sh
CREATE .claude/flowbench/scripts/spec-lint.mjs
UPDATE .claude/settings.json
CREATE .claude/skills/build-run/SKILL.md
CREATE .claude/skills/ship-run/SKILL.md
CREATE .claude/skills/ship/SKILL.md
CREATE .claude/skills/write-plan/SKILL.md
CREATE .gitignore
UPDATE CLAUDE.md
Dry run: nothing was written. Run again with --apply to dress .demo/sample-app.
$ flowbench dress .demo/harness .demo/sample-app --apply
  … 28 lines as above …
Dressed .demo/sample-app with ship 0.1.0. Next: check it with `bash .claude/flowbench/bin/fb.sh preflight`, then commit.

── 4. What the dress changed ─────────────────────────────────────────
$ git status --short
 M .claude/settings.json
 M CLAUDE.md
?? .claude/agents/
?? .claude/flowbench.lock.json
?? .claude/flowbench/
?? .claude/skills/
?? .gitignore
$ git diff -- .claude/settings.json
diff --git a/.claude/settings.json b/.claude/settings.json
index 7afc87b..1b8b32d 100644
--- a/.claude/settings.json
+++ b/.claude/settings.json
@@ -1,5 +1,25 @@
 {
   "permissions": {
-    "allow": ["Bash(npm test)", "Bash(ls:*)"]
+    "allow": [
+      "Bash(npm test)",
+      "Bash(ls:*)",
+      "Bash(bash .claude/flowbench/bin/fb.sh *)",
+      "Bash(git branch --show-current)",
+      "Bash(git merge *)",
+      "Bash(git status)",
+      "Bash(git diff *)",
+      "Bash(git add *)",
+      "Bash(git commit *)"
+    ],
+    "deny": [
+      "Edit(.claude/flowbench/**)",
+      "Write(.claude/flowbench/**)",
+      "Edit(.claude/flowbench.lock.json)",
+      "Write(.claude/flowbench.lock.json)",
+      "Bash(git push *)"
+    ]
+  },
+  "worktree": {
+    "baseRef": "head"
   }
 }

── 5. Commit the harness, then check it ──────────────────────────────
$ git add -A
$ git commit -q -m "Dress with the ship harness"
$ bash .claude/flowbench/bin/fb.sh preflight
ok    manifest .claude/flowbench/manifest.json
ok    script .claude/flowbench/scripts/run-tests.sh
ok    script .claude/flowbench/scripts/diff-stat.sh
ok    script .claude/flowbench/scripts/spec-lint.mjs
ok    script .claude/flowbench/scripts/no-main-branch.sh
ok    permission allow Bash(bash .claude/flowbench/bin/fb.sh *)
ok    permission allow Bash(git branch --show-current)
ok    permission allow Bash(git merge *)
ok    permission allow Bash(git status)
ok    permission allow Bash(git diff *)
ok    permission allow Bash(git add *)
ok    permission allow Bash(git commit *)
ok    permission deny Edit(.claude/flowbench/**)
ok    permission deny Write(.claude/flowbench/**)
ok    permission deny Edit(.claude/flowbench.lock.json)
ok    permission deny Write(.claude/flowbench.lock.json)
ok    permission deny Bash(git push *)
ok    config test_command
ok    lock: 23 managed files checked
ok    harness committed
WARN  branch: you are on the default branch main. Each run works on its own branch flowbench/<run>, made by fb.sh run-start.
ok    gitignore .work/
PREFLIGHT OK

── 6. Start the workflow in Claude Code ──────────────────────────────
Entry skill "ship" (workflow "ship"). In the project:

  cd .demo/sample-app
  claude
  > /ship Add a 10% discount for orders over 100

Take it off again with: flowbench undress .demo/sample-app --apply
```
