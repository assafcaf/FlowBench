/**
 * The tool servers of one turn: exactly the ones its conversation's profile names, each as
 * configured, with `{param:<name>}` in its arguments, environment, URL and headers filled for this
 * turn only: `ref` (what the conversation is about), `person`, `conversation`, `grantFile` (the
 * file holding the person-scoped grant the Gateway passed for this turn) and `modeFile` (the file
 * holding the turn's mode, `ask` or `edit`, which changes when the person opens edit mode). A placeholder with no value
 * fails the turn, naming it: a server never starts with half its configuration.
 */
import type { ServerDefs } from '@flowbench/agent-acp';
import type { BoundServer } from './turns.js';

const PARAM = /\{param:([A-Za-z0-9_.-]+)\}/g;

/** What a turn fills in its tool servers' configuration. */
export const PARAMS = ['ref', 'person', 'conversation', 'grantFile', 'modeFile'] as const;
export type ParamName = (typeof PARAMS)[number];

export function bindServers(defs: ServerDefs, names: readonly string[], values: { [K in ParamName]?: string }): BoundServer[] {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(values)) map.set(k, v);
  const fill = (s: string): string =>
    s.replace(PARAM, (_m, p: string) => {
      const v = map.get(p);
      if (v === undefined) throw new Error(`The tool server "${current}" needs {param:${p}}, and this conversation has no ${p}.`);
      return v;
    });
  let current = '';
  const fillAll = (r: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, fill(v)]));
  return names.map((name): BoundServer => {
    current = name;
    const d = defs[name];
    // the configuration was proven at start: a profile names only servers that exist (AS-C1)
    if (d === undefined) throw new Error(`The profile binds the tool server "${name}", and this Assistant has none by that name.`);
    if (d.type === 'http') return { type: 'http', name, url: fill(d.url), headers: fillAll(d.headers) };
    return { type: 'stdio', name, command: d.command, args: d.args.map(fill), env: fillAll(d.env) };
  });
}
