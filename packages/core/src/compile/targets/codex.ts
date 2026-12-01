/**
 * Codex CLI (exec mode, docs/research/harness-targets.md §2): the launcher (`codex exec`),
 * `agents/openai.yaml` beside each command and orchestrator skill (no implicit invocation),
 * `.codex/rules/flowbench.rules` from the Bash permissions, and `.codex/hooks.json` for agent
 * hooks, scoped to the agent by FLOWBENCH_AGENT. Roles, skills and AGENTS.md are the shared
 * exec layer (shared.ts).
 */
import type { FileEntry } from '@flowbench/schema';
import { LineWriter } from '../../text/index.js';
import { entryOf, tag, writeJson } from '../files.js';
import type { Perms } from '../perms.js';
import { O, type Model } from '../model.js';
import { HARNESS_DENY } from '../fbsh.js';
import { scriptFile } from '../paths.js';
import { commandOf, rootTriggers } from '../entry.js';
import { CODEX_BUILTIN_SKILLS, CODEX_HOOK_EVENTS } from './caps.js';
import type { ResolvedTarget } from './config.js';
import { bashPrefix, emitLauncher, rowsOf, shq } from './exec.js';
import { AGENTS_SKILLS } from './shared.js';
import type { TargetAdapter } from './types.js';


/**
 * The run lines. Codex has no system-prompt flag, so the role goes first in the prompt on
 * stdin. The sandbox is workspace-write for every agent (a read-only one could not write its
 * run files or `fb.sh log`), with the run folder and the git dir writable too, so a worktree
 * agent can `fb.sh put` and commit. The session id is the `thread.started` event's thread_id.
 */
const RUN = [
  'gitdir="$(cd "$top" && cd "$(git rev-parse --git-common-dir)" && pwd)" || gitdir="$top/.git"',
  'native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf \'%s\\n\' "$1"; fi; }',
  'mkdir -p "$top/.work/runs"',
  'set -- --json -o "$out/last.md" -c \'approval_policy="never"\' -c \'sandbox_mode="workspace-write"\' \\',
  '  -c "sandbox_workspace_write.writable_roots=[\\"$(native "$top/.work/runs")\\",\\"$(native "$gitdir")\\"]"',
  '[ -z "$model" ] || set -- "$@" -m "$model"',
  '[ -z "$effort" ] || set -- "$@" -c "model_reasoning_effort=\\"$effort\\""',
  'if [ "${FLOWBENCH_RESUME:-0}" = 1 ] && [ -s "$out/session" ]; then',
  '  codex exec resume "$@" "$(head -n 1 "$out/session")" - <"$prompt" >>"$out/transcript.jsonl"',
  'else',
  '  { cat "$role"; printf \'\\n---\\n\\n\'; cat "$prompt"; } | codex exec "$@" - >"$out/transcript.jsonl"',
  'fi',
  'rc=$?',
  '[ -s "$out/session" ] || sed -n \'s/.*"type":"thread.started","thread_id":"\\([^"]*\\)".*/\\1/p\' "$out/transcript.jsonl" | head -n 1 >"$out/session"',
  'exit "$rc"',
];

/** `.codex/rules/flowbench.rules` (Starlark prefix_rule). Rules that are not a command prefix
 *  are left out: T4 reports them. The harness's own Edit/Write deny on `.flowbench/` is kept by
 *  fb.sh's lock check instead. */
export function codexRules(m: Model, p: Perms): FileEntry {
  const c = O.compiler('codex-rules');
  const w = new LineWriter();
  w.add(`# FlowBench harness "${m.file.harness.name}": command rules for Codex CLI (generated: do not edit; dress again).`, c);
  w.add('# Codex loads them only in a trusted project; when several match, forbidden > prompt > allow.', c);
  const decision = { allow: 'allow', ask: 'prompt', deny: 'forbidden' } as const;
  for (const k of ['allow', 'ask', 'deny'] as const)
    for (const x of p[k]) {
      if (HARNESS_DENY.includes(x.rule)) continue;
      const b = bashPrefix(x.rule);
      if (!b) continue;
      const pat = '[' + b.tokens.map((t) => JSON.stringify(t)).join(', ') + ']';
      const why = k === 'allow' ? '' : `, justification=${JSON.stringify(`FlowBench ${m.file.harness.name}: ${k === 'deny' ? 'not allowed' : 'ask first'} (${x.rule})`)}`;
      w.add(`prefix_rule(pattern=${pat}, decision="${decision[k]}"${why})`, x.o);
    }
  return entryOf('payload/codex/rules/flowbench.rules', w);
}

/** `.codex/hooks.json` (json-merge): each agent hook, run only while that agent's step runs. */
export function codexHooks(m: Model): FileEntry | undefined {
  const out: Record<string, unknown[]> = {};
  for (const a of m.usedAgents)
    for (const h of a.hooks ?? []) {
      const s = m.scripts.get(h.script);
      if (!s || !CODEX_HOOK_EVENTS.includes(h.event)) continue;
      const command =
        `[ "\${FLOWBENCH_AGENT:-}" = ${shq(m.agentName(a.name))} ] || exit 0; ` +
        `top="$(git rev-parse --show-toplevel)"; export FLOWBENCH_CWD="$PWD"; ${s.runtime} "$top/${scriptFile(s)}" >&2 || exit 2`;
      (out[h.event] ??= []).push(tag({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command }] }, O.ent('agent', a.name, 'hooks')));
    }
  if (!Object.keys(out).length) return undefined;
  return entryOf('payload/codex-hooks.json', writeJson(new LineWriter(), { hooks: out }, O.compiler('codex-hooks')));
}

/** `agents/openai.yaml` beside a skill: Codex starts it only when it is named (`$name`). */
const explicitOnly = (skill: string, o = O.compiler('codex-skill')) =>
  entryOf(`${AGENTS_SKILLS}/${skill}/agents/openai.yaml`, new LineWriter().add('policy:', o).add('  allow_implicit_invocation: false', o));

export const codex: TargetAdapter = {
  id: 'codex',
  orchestration: 'exec',
  emit(m, ctx) {
    const t: ResolvedTarget = ctx.target;
    const files: FileEntry[] = [];
    const rows = rowsOf(m, t, () => ({}));
    files.push(emitLauncher(m, t, { name: 'Codex CLI', bin: 'codex', install: 'npm install -g @openai/codex' }, rows, RUN));
    for (const tr of rootTriggers(m)) files.push(explicitOnly(commandOf(m, tr)));
    for (const info of m.wfs) files.push(explicitOnly(info.skill));
    for (const k of m.usedSkills) if (k.invocation === 'manual') files.push(explicitOnly(m.ns + k.name, O.ent('skill', k.name, 'invocation')));
    files.push(codexRules(m, ctx.perms));
    const hooks = codexHooks(m);
    if (hooks) files.push(hooks);
    return files;
  },
  check: () => [],
  readme: 'Codex CLI: `$<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/codex/launch.sh` (`codex exec`), with `.agents/skills/`, `.codex/rules/flowbench.rules` and `AGENTS.md`.',
  builtins: { agents: [], commands: CODEX_BUILTIN_SKILLS },
};
