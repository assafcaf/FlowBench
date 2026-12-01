/**
 * A step's needs at run time (core needs/index.ts): the plugin this repo picked
 * (`use_<need>` in `.flowbench/config.env`) becomes MCP servers of that step's own ACP session
 * (`session/new` `mcpServers`), named after the need (`tracker`, `tracker-2`…), so the agent's
 * tool list allows the pick and no other plugin. Nothing goes into the prompt; any ACP agent takes them (stdio
 * always, http/sse where it says it can).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InitializeResponse, McpServer } from '@agentclientprotocol/sdk';
import { CONFIG_PATH, envValue, needsOf, orList, stepTools, type StepTools } from '@flowbench/core';
import type { McpServerDef, WorkflowFile } from '@flowbench/schema';

/** How a repo reads its settings: the first of `dirs` that has a config.env (the run checkout, then the repo). */
export function repoSettings(dirs: string[]): (key: string) => string | undefined {
  for (const d of dirs) {
    const f = join(d, CONFIG_PATH);
    if (existsSync(f)) {
      const text = readFileSync(f, 'utf8');
      return (k) => envValue(text, k);
    }
  }
  return () => undefined;
}

/** The first need of the workflow a repo leaves open or picks wrong, as a sentence; undefined when every station can start. */
export function needsProblem(def: WorkflowFile, setting: (key: string) => string | undefined): string | undefined {
  for (const wf of def.workflows)
    for (const s of wf.steps) {
      if (!needsOf(s).length) continue;
      const t = stepTools(def, s, setting);
      const w = t.wrong[0];
      if (w) return `"${s.name}" needs a ${w.need}, and this repo picks "${w.value}", which no plugin of the workflow provides. Set use_${w.need.replace(/[^A-Za-z0-9_]/g, '_')} in .flowbench/config.env to ${orList(w.choices) || 'a plugin that provides it'}.`;
      const m = t.missing[0];
      if (m) return `"${s.name}" needs a ${m.capability}, and this repo has not picked one. Run it again from the app and pick it, or set use_${m.capability.replace(/[^A-Za-z0-9_]/g, '_')} in .flowbench/config.env.`;
    }
  return undefined;
}

const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** `${NAME}` / `${NAME:-default}` filled from `env`, as Claude Code fills `.mcp.json`; throws on an unset name with no default. */
export function expand(value: string, env: NodeJS.ProcessEnv, plugin: string): string {
  return value.replace(REF, (_m, name: string, d: string | undefined) => {
    const v = env[name];
    if (v !== undefined && v !== '') return v;
    if (d !== undefined) return d;
    throw new Error(`Plugin "${plugin}" reads ${name}, which is not set where FlowBench runs. Set it, then try the step again.`);
  });
}

/** The servers a station's session gets, in ACP's shape, for an agent that answered `init`. */
export function acpServers(tools: StepTools['servers'], init: InitializeResponse, agentName: string, env: NodeJS.ProcessEnv = process.env): McpServer[] {
  const caps = init.agentCapabilities?.mcpCapabilities ?? {};
  return tools.map(({ plugin, server, as }) => toAcp({ ...server, name: as }, plugin.name, caps, agentName, env));
}

function toAcp(s: McpServerDef, plugin: string, caps: { http?: boolean; sse?: boolean }, agentName: string, env: NodeJS.ProcessEnv): McpServer {
  const x = (v: string) => expand(v, env, plugin);
  const pairs = (r: Record<string, string> | undefined) => Object.entries(r ?? {}).map(([name, value]) => ({ name, value: x(value) }));
  if (s.transport === 'stdio') return { name: s.name, command: x(s.command ?? ''), args: (s.args ?? []).map(x), env: pairs(s.env) };
  if (!caps[s.transport])
    throw new Error(`${agentName} takes only local MCP servers, and plugin "${plugin}" is a remote one. Pick a plugin with a local server for this repo, or run the step with another agent.`);
  return { type: s.transport, name: s.name, url: x(s.url ?? ''), headers: pairs(s.headers) };
}
