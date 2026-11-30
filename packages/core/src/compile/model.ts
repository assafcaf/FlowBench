/**
 * Normalised view of a valid WorkflowFile for the emitters (04-architecture §4 steps 2-7):
 * namespaced names, effective ports, artifact paths resolved across nested workflows, stages,
 * dispatch depth, loop reset sets, branch skips and fb.sh state keys. Pure.
 */
import type {
  AgentDef,
  AgentStep,
  ArtifactType,
  Connection,
  McpServerDef,
  Origin,
  Param,
  PluginDef,
  RuleDef,
  ScriptDef,
  SkillDef,
  Slug,
  Step,
  Workflow,
  WorkflowFile,
} from '@flowbench/schema';
import {
  CHECK_FAIL,
  CHECK_IN,
  CHECK_PASS,
  STARTING_KINDS,
  decisionsOf,
  fileGraph,
  reachable,
  reaching,
  stagesOf,
  workflowPorts,
  type FileGraph,
  type Stages,
  type StepPorts,
  type WorkflowGraph,
} from '../graph/index.js';
import { substituteParams } from '../text/index.js';

export const FB = 'bash .flowbench/bin/fb.sh';
export const FB_ALLOW = 'Bash(bash .flowbench/bin/fb.sh *)';

const firstBy = <T extends { name: string }>(xs: T[]) => {
  const m = new Map<string, T>();
  for (const x of xs) if (!m.has(x.name)) m.set(x.name, x);
  return m;
};

/* ──────────────── origins ──────────────── */

export const O = {
  compiler: (field?: string): Origin => ({ kind: 'compiler', id: '', ...(field ? { field } : {}) }),
  harness: (field?: string): Origin => ({ kind: 'harness', id: '', ...(field ? { field } : {}) }),
  kit: (path: string): Origin => ({ kind: 'kit', id: path }),
  wf: (wf: Slug, field?: string): Origin => ({ kind: 'workflow', id: wf, workflow: wf, ...(field ? { field } : {}) }),
  step: (wf: Slug, id: Slug, field?: string): Origin => ({ kind: 'step', id, workflow: wf, ...(field ? { field } : {}) }),
  conn: (wf: Slug, id: Slug, field?: string): Origin => ({ kind: 'connection', id, workflow: wf, ...(field ? { field } : {}) }),
  ent: (kind: 'agent' | 'skill' | 'rule' | 'artifact' | 'script' | 'plugin' | 'param', name: string, field?: string): Origin => ({
    kind,
    id: name,
    ...(field ? { field } : {}),
  }),
};

/* ──────────────── scripts ──────────────── */

const EXT = { bash: 'sh', python3: 'py', node: 'mjs' } as const;
const SHEBANG = { bash: '#!/usr/bin/env bash', python3: '#!/usr/bin/env python3', node: '#!/usr/bin/env node' } as const;

export const scriptFile = (s: ScriptDef) => `.flowbench/scripts/${s.name}.${EXT[s.runtime]}`;
export const shebang = (s: ScriptDef) => SHEBANG[s.runtime];
/** Agents in a worktree read their branch name with this (fb.sh integrate needs it). */
export const BRANCH_CMD = 'git branch --show-current';
export const BRANCH_ALLOW = `Bash(${BRANCH_CMD})`;
/** A worktree agent sent back after a conflict merges its earlier branch into its new one. */
export const MERGE_ALLOW = 'Bash(git merge *)';
/** fb.sh runs only the harness's own files (it checks them against the lock), and no agent may
 *  edit them: an edited script run through the allowlisted fb.sh would bypass every deny rule. */
export const HARNESS_DENY = ['Edit(.flowbench/**)', 'Write(.flowbench/**)'];
/** How often an item whose branch conflicts at integrate goes back to its owner. */
export const MERGE_TRIES = 2;

/* ──────────────── path rendering ──────────────── */

/** Internal path templates keep `{run}`, `{item}`, `{attempt}`; render for each reader. */
export const forOrchestrator = (p: string) => p.replace(/\{run\}/g, '$RUN').replace(/\{item\}/g, '<n>').replace(/\{attempt\}/g, '<attempt>').replace(/\{copy\}/g, '<copy>');
export const forAgent = (p: string) => p.replace(/\{run\}/g, '<run>').replace(/\{item\}/g, '<n>').replace(/\{attempt\}/g, '<attempt>').replace(/\{copy\}/g, '<copy>');

/** The folder of one copy's run files, under the run folder (docs/runs-copies.md). */
export const COPY_DIR = 'copies/{copy}/';

/** A run-folder path in a copy's own folder (`.work/runs/{run}/x.md` → `.work/runs/{run}/copies/{copy}/x.md`); other paths as they are. */
export const inCopyDir = (p: string): string => {
  const rel = relRun(p);
  return rel === undefined || rel.startsWith(COPY_DIR) ? p : p.slice(0, p.length - rel.length) + COPY_DIR + rel;
};

/** The merged file of a path in a copy's folder: the same path without the copy's folder. */
export const outOfCopyDir = (p: string): string => p.replace(`/${COPY_DIR}`, '/');

/** A copy's path that `fb.sh gather` merges: one file per copy (not one per item or per try, which stay in each copy's folder). */
export const gathered = (rel: string): boolean => rel.startsWith(COPY_DIR) && !/\{item\}|\{attempt\}/.test(rel);

/** What a dispatched workflow block outputs for a path its copies wrote: the merged file, or
 *  (per item or per try) the files in every copy's folder (`copies/<every copy>/…`). `inCopy`: the block
 *  itself runs in a copy, whose copies are `<copy>-<n>`. */
export function copiesOut(p: string, inCopy: boolean): string {
  const rel = relRun(p);
  if (rel === undefined || !rel.startsWith(COPY_DIR)) return p;
  if (gathered(rel)) return inCopy ? inCopyDir(outOfCopyDir(p)) : outOfCopyDir(p);
  return p.replace(`/${COPY_DIR}`, inCopy ? '/copies/{copy}-*/' : '/copies/*/');
}

/** A path under the run folder, relative to it (`fb.sh put|path|--stdout|--feedback-from`). */
export const relRun = (p: string): string | undefined => {
  const m = /^(?:\.\/)?\.work\/runs\/\{run\}\/(.+)$/.exec(p);
  return m ? m[1] : undefined;
};

/** fb.sh state key of a step or loop: `<workflow>.<id>` (slugs never hold a dot). */
export const keyOf = (wf: Slug, id: Slug) => `${wf}.${id}`;

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ──────────────── model ──────────────── */

export interface WfInfo {
  wf: Workflow;
  g: WorkflowGraph;
  st: Stages;
  ports: Map<Slug, StepPorts>;
  depth: Map<Slug, number>;
  skill: string;
  /** Started from outside (a command, schedule or event), not run as a block. */
  isRoot: boolean;
  /** A Workflow block runs it (it enters at its called Trigger). It may also be started. */
  isCalled: boolean;
}

export interface PathRef {
  path: string;
  /** Producer step id and workflow (for "written by"). */
  wf: Slug;
  step: Slug;
}

export class Model {
  readonly ns: string;
  readonly agents: Map<string, AgentDef>;
  readonly skills: Map<string, SkillDef>;
  readonly rules: Map<string, RuleDef>;
  readonly artifacts: Map<string, ArtifactType>;
  readonly scripts: Map<string, ScriptDef>;
  readonly plugins: Map<string, PluginDef>;
  readonly params: Param[];
  readonly compileValues: Record<string, string> = {};
  readonly targetParams: Map<string, Param> = new Map();
  readonly fg: FileGraph;
  readonly wfs: WfInfo[] = [];
  readonly byWf = new Map<Slug, WfInfo>();

  /* used entities, in library order */
  readonly usedAgents: AgentDef[];
  readonly usedSkills: SkillDef[];
  readonly usedRules: RuleDef[];
  readonly usedScripts: ScriptDef[];
  readonly usedArtifacts: ArtifactType[];
  /** Plugins the used agents list: their servers go to `.mcp.json`. */
  readonly usedPlugins: PluginDef[];
  /** A workflow block is dispatched somewhere: emit the runner agent. */
  readonly runner: boolean;
  /** Workflows that run as copies of a dispatched workflow block (and the ones they run in place). */
  readonly copyWfs = new Set<Slug>();

  constructor(
    readonly file: WorkflowFile,
    /** CompileOptions.jobRoot: where an orchestrator's job paths point ('' = relative). */
    readonly jobRoot = '',
  ) {
    const lib = file.library;
    this.ns = file.harness.namespace ?? '';
    this.agents = firstBy(lib.agents);
    this.skills = firstBy(lib.skills);
    this.rules = firstBy(lib.rules);
    this.artifacts = firstBy(lib.artifacts);
    this.scripts = firstBy(lib.scripts);
    this.plugins = firstBy(lib.plugins ?? []);
    this.params = file.params ?? [];
    for (const p of this.params) {
      if (p.scope === 'compile' && p.value !== undefined) this.compileValues[p.name] = p.value;
      if (p.scope === 'target') this.targetParams.set(p.name, p);
    }
    this.fg = fileGraph(file);
    for (const [id, wf] of this.fg.workflows) {
      const g = this.fg.graphs.get(id)!;
      const info: WfInfo = {
        wf,
        g,
        st: stagesOf(g),
        ports: workflowPorts(wf, lib),
        depth: this.fg.depth.get(id)!,
        skill: `${this.ns}${id}-run`,
        isRoot: g.steps.some((s) => s.kind === 'trigger' && s.on !== 'called'),
        isCalled: file.workflows.some((w) => w.steps.some((s) => s.kind === 'workflow' && s.workflow === id)),
      };
      this.wfs.push(info);
      this.byWf.set(id, info);
    }
    // the main workflow first, then the other started workflows, then sub-workflows; file order within
    const rank = (i: WfInfo) => (i.wf.id === file.root ? 0 : i.isRoot ? 1 : 2);
    this.wfs.sort((a, b) => rank(a) - rank(b));

    const agentNames = new Set<string>();
    const skillNames = new Set<string>();
    const ruleNames = new Set<string>();
    const scriptNames = new Set<string>();
    const artNames = new Set<string>();
    let runner = false;
    for (const { g, ports } of this.wfs) {
      for (const s of g.steps) {
        const p = ports.get(s.id);
        for (const port of [...(p?.inputs ?? []), ...(p?.outputs ?? [])]) if (port.artifact) artNames.add(port.artifact);
        for (const r of s.reads ?? []) artNames.add(r);
        if (s.kind === 'agent') {
          agentNames.add(s.agent);
          for (const k of s.skills ?? []) skillNames.add(k);
          for (const r of s.rules ?? []) ruleNames.add(r);
        }
        if (s.kind === 'script' || s.kind === 'check') scriptNames.add(s.script);
        if (s.kind === 'workflow' && g.pred.get(s.id)!.some((c) => c.kind === 'dispatch')) runner = true;
      }
    }
    this.runner = runner;
    // Workflows that run as copies, and those they run in place: each copy writes in its own folder.
    const mark = (id: Slug) => {
      if (this.copyWfs.has(id)) return;
      this.copyWfs.add(id);
      for (const x of this.wfs.find((w) => w.wf.id === id)?.g.steps ?? []) if (x.kind === 'workflow') mark(x.workflow);
    };
    for (const { g } of this.wfs) for (const s of g.steps) if (s.kind === 'workflow' && g.pred.get(s.id)!.some((c) => c.kind === 'dispatch')) mark(s.workflow);
    this.usedAgents = lib.agents.filter((a, i) => agentNames.has(a.name) && lib.agents.indexOf(this.agents.get(a.name)!) === i);
    for (const a of this.usedAgents) {
      for (const k of a.skills ?? []) skillNames.add(k);
      for (const h of a.hooks ?? []) scriptNames.add(h.script);
    }
    for (const r of lib.rules) if (this.appliesToUsed(r)) ruleNames.add(r.name);
    this.usedRules = [...this.rules.values()].filter((r) => ruleNames.has(r.name));
    for (const r of this.usedRules) if (r.check) scriptNames.add(r.check);
    this.usedArtifacts = [...this.artifacts.values()].filter((a) => artNames.has(a.name));
    for (const a of this.usedArtifacts) if (a.validator) scriptNames.add(a.validator);
    this.usedSkills = [...this.skills.values()].filter((s) => skillNames.has(s.name));
    this.usedScripts = [...this.scripts.values()].filter((s) => scriptNames.has(s.name));
    const pluginNames = new Set(this.usedAgents.flatMap((a) => a.plugins ?? []));
    this.usedPlugins = [...this.plugins.values()].filter((p) => pluginNames.has(p.name));
  }

  /** The MCP servers an agent gets from its plugins, in the order it lists them. */
  serversOf(a: AgentDef): Array<{ plugin: PluginDef; server: McpServerDef }> {
    const out: Array<{ plugin: PluginDef; server: McpServerDef }> = [];
    for (const n of a.plugins ?? []) {
      const plugin = this.plugins.get(n);
      if (!plugin) continue;
      for (const server of plugin.servers) if (!out.some((x) => x.server.name === server.name)) out.push({ plugin, server });
    }
    return out;
  }

  private appliesToUsed(r: RuleDef): boolean {
    if (r.appliesTo === '*') return this.usedAgents.length > 0;
    return r.appliesTo.some((a) => this.usedAgents.some((u) => u.name === a));
  }

  /** Library rules baked into an agent (appliesTo), in library order. */
  rulesForAgent(agent: string | undefined): RuleDef[] {
    if (agent === undefined) return [];
    return [...this.rules.values()].filter((r) => r.appliesTo === '*' || r.appliesTo.includes(agent));
  }

  /** Rules in force for one agent step: the agent's plus the step's own. */
  rulesForStep(s: AgentStep): RuleDef[] {
    const out = this.rulesForAgent(s.agent);
    for (const r of s.rules ?? []) {
      const def = this.rules.get(r);
      if (def && !out.includes(def)) out.push(def);
    }
    return out;
  }

  /**
   * The workflows that use each target param, by id: a workflow uses one when its steps, the
   * agents they run (system, skills, rules), the scripts it names (steps, checks, rule checks) or
   * a workflow it calls name it as `{{name}}` or read it with `fb.sh config <name>`. A param no
   * workflow uses gets `[]`. Preflight and the Run dialog check only the running workflow's.
   */
  paramWorkflows(): Map<string, Slug[]> {
    const names = [...this.targetParams.keys()];
    const direct = new Map<Slug, Set<string>>();
    const calls = new Map<Slug, Slug[]>();
    const uses = (text: string, name: string) => new RegExp(`\\{\\{\\s*${escapeRe(name)}\\s*\\}\\}|\\bconfig(?:_or)?\\s+["']?${escapeRe(name)}\\b`).test(text);
    for (const info of this.wfs) {
      const wf = info.wf;
      const parts: string[] = [JSON.stringify({ name: wf.name, description: wf.description, steps: wf.steps })];
      for (const st of wf.steps) {
        if (st.kind !== 'agent') continue;
        const a = this.agents.get(st.agent);
        if (a) parts.push(JSON.stringify(a));
        for (const k of new Set([...(a?.skills ?? []), ...(st.skills ?? [])])) {
          const sk = this.skills.get(k);
          if (sk) parts.push(JSON.stringify(sk));
        }
        for (const r of this.rulesForStep(st)) parts.push(JSON.stringify(r));
      }
      // the scripts this workflow names anywhere (steps, checks, rule checks)
      const named = parts.join('\n');
      for (const sc of this.scripts.values()) if (named.includes(`"${sc.name}"`)) parts.push(sc.body);
      const text = parts.join('\n');
      direct.set(wf.id, new Set(names.filter((n) => uses(text, n))));
      calls.set(wf.id, wf.steps.flatMap((x) => (x.kind === 'workflow' ? [x.workflow] : [])));
    }
    // a workflow uses what the workflows it calls use
    const all = (id: Slug, seen = new Set<Slug>()): Set<string> => {
      if (seen.has(id)) return new Set();
      seen.add(id);
      const out = new Set(direct.get(id) ?? []);
      for (const c of calls.get(id) ?? []) for (const n of all(c, seen)) out.add(n);
      return out;
    };
    const by = new Map<string, Slug[]>(names.map((n) => [n, []]));
    for (const info of this.wfs) for (const n of all(info.wf.id)) by.get(n)!.push(info.wf.id);
    return by;
  }

  /** Compile params substituted (target params stay `{{name}}` for `prose`). */
  sub(text: string): string {
    return substituteParams(text, this.compileValues);
  }

  /** Text for prose: compile params baked in, target params shown as `name` plus the names
   *  used, so the caller can add a line saying where to read them. */
  prose(text: string): { text: string; params: Param[] } {
    const used: Param[] = [];
    const out = this.sub(text).replace(/\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g, (whole, name: string) => {
      const p = this.targetParams.get(name);
      if (!p) return whole;
      if (!used.includes(p)) used.push(p);
      return '`' + name + '`';
    });
    return { text: out, params: used };
  }

  agentName(name: string): string {
    return this.ns + name;
  }

  info(wf: Slug): WfInfo {
    return this.byWf.get(wf)!;
  }

  step(wf: Slug, id: Slug): Step {
    return this.info(wf).g.byId.get(id)!;
  }

  /* ──────────────── dispatch ──────────────── */

  dispatchIn(wf: Slug, id: Slug): Connection | undefined {
    return this.info(wf).g.pred.get(id)!.find((c) => c.kind === 'dispatch');
  }

  /** The step runs once per item of a list. */
  itemized(wf: Slug, id: Slug): boolean {
    return this.info(wf).g.pred.get(id)!.some((c) => c.kind === 'dispatch' && c.forEach !== undefined);
  }

  /** Who starts this step: the orchestrator, or the agent of an agent step that dispatches it. */
  dispatcher(wf: Slug, id: Slug): AgentStep | undefined {
    const d = this.dispatchIn(wf, id);
    if (!d) return undefined;
    const src = this.step(wf, d.from.step);
    return src.kind === 'agent' ? src : undefined;
  }

  /** Agent instance name used for Agent-tool dispatch and SendMessage. */
  instanceName(wf: Slug, id: Slug): string {
    return this.itemized(wf, id) ? `${id}-<n>` : id;
  }

  /* ──────────────── paths ──────────────── */

  artifactPath(art: Slug | undefined, wf: Slug, step: Slug): string {
    const itemized = this.itemized(wf, step);
    const def = art ? this.artifacts.get(art) : undefined;
    const tpl = def?.path ?? (def ? `.work/runs/{run}/${def.name}.${def.format === 'json' ? 'json' : 'md'}` : `.work/runs/{run}/${step}-out.md`);
    const p = tpl.replace(/\{step\}/g, step).replace(/\{item\}/g, itemized ? '{item}' : '1');
    return this.copyWfs.has(wf) ? inCopyDir(p) : p;
  }

  /** Where an output port's instance lives (pass-through ports follow their source). */
  outPaths(wf: Slug, id: Slug, port: string, seen = new Set<string>()): PathRef[] {
    const k = `o:${wf}:${id}:${port}`;
    if (seen.has(k)) return [];
    seen.add(k);
    const s = this.step(wf, id);
    const info = this.info(wf);
    const own = (): PathRef[] => {
      const art = info.ports.get(id)?.outputs.find((p) => p.name === port)?.artifact;
      return [{ path: this.artifactPath(art, wf, id), wf, step: id }];
    };
    if (s.kind === 'trigger' && s.on === 'called') {
      for (const parent of this.wfs) {
        for (const b of parent.g.steps) {
          if (b.kind === 'workflow' && b.workflow === wf) {
            const got = this.inPaths(parent.wf.id, b.id, port, seen);
            if (got.length) return got;
          }
        }
      }
      return own();
    }
    if (s.kind === 'check' && port === CHECK_PASS) return this.inPaths(wf, id, CHECK_IN, seen);
    if (s.kind === 'gate' && decisionsOf(s).includes(port)) {
      const first = info.ports.get(id)?.inputs[0];
      return first ? this.inPaths(wf, id, first.name, seen) : [];
    }
    if (s.kind === 'workflow') {
      const inner = this.byWf.get(s.workflow);
      if (inner) {
        for (const e of inner.g.steps) {
          if (e.kind === 'end' && (e.inputs ?? []).some((p) => p.name === port)) {
            const got = this.inPaths(inner.wf.id, e.id, port, seen);
            // Copies each write their own; the block's output is the merged file (fb.sh gather).
            if (got.length) return this.dispatchIn(wf, id) ? got.map((r) => ({ ...r, path: copiesOut(r.path, this.copyWfs.has(wf)) })) : got;
          }
        }
      }
      return own();
    }
    if (s.kind === 'script' && s.writes?.[port] && s.writes[port] !== 'stdout') {
      const w = this.sub(s.writes[port]!);
      return [{ path: this.copyWfs.has(wf) ? inCopyDir(w) : w, wf, step: id }];
    }
    return own();
  }

  /** Every path that can arrive at an input port (handoff, dispatch, message). */
  inPaths(wf: Slug, id: Slug, port: string, seen = new Set<string>()): PathRef[] {
    const out: PathRef[] = [];
    for (const c of this.info(wf).wf.connections) {
      if (c.to.step !== id || c.to.port !== port || !c.from.port) continue;
      if (c.kind !== 'handoff' && c.kind !== 'dispatch' && c.kind !== 'message') continue;
      if (!this.info(wf).g.byId.has(c.from.step)) continue;
      for (const r of this.outPaths(wf, c.from.step, c.from.port, seen)) if (!out.some((x) => x.path === r.path)) out.push(r);
    }
    return out;
  }

  /** Path of an artifact read for context: the first producer of that type in the workflow. */
  readPath(wf: Slug, art: Slug): string {
    const info = this.info(wf);
    for (const s of info.g.steps) {
      const port = info.ports.get(s.id)?.outputs.find((p) => p.artifact === art && !p.fixed);
      if (port) {
        const got = this.outPaths(wf, s.id, port.name);
        if (got.length) return got[0]!.path;
      }
    }
    const def = this.artifacts.get(art);
    return (def?.path ?? `.work/runs/{run}/${art}.${def?.format === 'json' ? 'json' : 'md'}`).replace(/\{step\}/g, '<step>').replace(/\{item\}/g, '1');
  }

  /** `{{in.p}}` / `{{out.p}}` in script and check args → paths; compile params baked in. */
  args(wf: Slug, s: Step & { args?: string[] }): string[] {
    return (s.args ?? []).map((a) =>
      this.sub(a).replace(/\{\{\s*(in|out)\.([A-Za-z0-9_-]+)\s*\}\}/g, (_w, dir: string, port: string) => {
        const refs = dir === 'in' ? this.inPaths(wf, s.id, port) : this.outPaths(wf, s.id, port);
        return refs.map((r) => r.path).join(' ');
      }),
    );
  }

  /* ──────────────── loops and branches ──────────────── */

  /** fb.sh keys a loop clears when it sends the run back: the steps from its target up to
   *  its source, and every nested workflow run by a block among them (bare workflow id). */
  loopResets(wf: Slug, c: Connection): string[] {
    const { g } = this.info(wf);
    const fwd = reachable(g, [c.to.step], STARTING_KINDS);
    const back = reaching(g, [c.from.step], STARTING_KINDS);
    const keys: string[] = [];
    const nested = (id: Slug, seen: Set<Slug>) => {
      if (seen.has(id)) return;
      seen.add(id);
      keys.push(id);
      for (const s of this.byWf.get(id)?.g.steps ?? []) if (s.kind === 'workflow') nested(s.workflow, seen);
    };
    const seen = new Set<Slug>();
    for (const s of g.steps) {
      if (!fwd.has(s.id) || !back.has(s.id)) continue;
      keys.push(keyOf(wf, s.id));
      if (s.kind === 'workflow') nested(s.workflow, seen);
    }
    return keys;
  }

  /** Steps reached only through other branches of a check or gate when `port` is taken. */
  skipsFor(wf: Slug, id: Slug, port: string, ports: string[]): Slug[] {
    const { g } = this.info(wf);
    const reach = (p: string) => {
      const targets = g.succ.get(id)!.filter((c) => c.from.port === p).map((c) => c.to.step);
      return targets.length ? reachable(g, targets, STARTING_KINDS) : new Set<Slug>();
    };
    const mine = reach(port);
    const others = new Set<Slug>();
    for (const q of ports) if (q !== port) for (const s of reach(q)) others.add(s);
    return g.steps.filter((s) => others.has(s.id) && !mine.has(s.id)).map((s) => s.id);
  }

  /** The loop that starts at a port, if any. */
  loopAt(wf: Slug, id: Slug, port: string): Connection | undefined {
    return this.info(wf).g.loops.find((c) => c.from.step === id && c.from.port === port);
  }

  /* ──────────────── messages and peers ──────────────── */

  /** How a message connection works at run time, decided by the stages of its ends:
   *  `live` = both run in one stage (best effort: SendMessage while both still run),
   *  `forward` = the receiver starts later and reads the note from the run channel,
   *  `late` = the receiver ran earlier (F17); the note only waits in the channel. */
  messageMode(wf: Slug, c: Connection): 'live' | 'forward' | 'late' {
    const st = this.info(wf).st.stageOf;
    const a = st.get(c.from.step) ?? 0;
    const b = st.get(c.to.step) ?? 0;
    return a === b ? 'live' : b > a ? 'forward' : 'late';
  }

  /** Partners an agent step talks to by SendMessage in its own stage (live messages, peers). */
  liveWith(wf: Slug, id: Slug): Slug[] {
    const st = this.info(wf).st.stageOf;
    const out: Slug[] = [];
    const add = (x: Slug) => {
      if (x !== id && !out.includes(x)) out.push(x);
    };
    for (const c of this.info(wf).g.messages) {
      if (this.messageMode(wf, c) !== 'live') continue;
      if (c.from.step === id) add(c.to.step);
      if (c.to.step === id) add(c.from.step);
    }
    for (const p of this.peersOf(wf, id)) if (st.get(p) === st.get(id)) add(p);
    return out;
  }

  /** The agent of an agent step works in its own git worktree. */
  inWorktree(s: Step): boolean {
    return s.kind === 'agent' && this.agents.get(s.agent)?.workspace === 'worktree';
  }

  /** The step starts work that runs in a worktree: its own agent, or a step its agent dispatches. */
  startsWorktree(wf: Slug, s: Step): boolean {
    if (this.inWorktree(s)) return true;
    const g = this.info(wf).g;
    return g.succ.get(s.id)!.some((c) => c.kind === 'dispatch' && this.inWorktree(g.byId.get(c.to.step)!));
  }

  /** The item line pattern of the list a dispatch runs over (artifact `items`), if declared. */
  itemsOf(wf: Slug, disp: Connection): string | undefined {
    const art = this.info(wf).ports.get(disp.from.step)?.outputs.find((p) => p.name === disp.forEach)?.artifact;
    return art ? this.artifacts.get(art)?.items : undefined;
  }

  messagesFrom(wf: Slug, id: Slug): Connection[] {
    return this.info(wf).g.messages.filter((c) => c.from.step === id);
  }
  messagesTo(wf: Slug, id: Slug): Connection[] {
    return this.info(wf).g.messages.filter((c) => c.to.step === id);
  }
  /** Peers of an agent step, mirrored (a lists b ⇒ b talks to a too). */
  peersOf(wf: Slug, id: Slug): Slug[] {
    const { g } = this.info(wf);
    const out: Slug[] = [];
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      if (s.id === id) {
        for (const p of s.peers ?? []) if (!out.includes(p)) out.push(p);
      } else if ((s.peers ?? []).includes(id) && !out.includes(s.id)) out.push(s.id);
    }
    return out.filter((p) => g.byId.has(p));
  }

  /** Every agent step in the file, with its workflow. */
  *agentSteps(): Generator<{ info: WfInfo; s: AgentStep }> {
    for (const info of this.wfs) for (const s of info.g.steps) if (s.kind === 'agent') yield { info, s };
  }

  /** The emitted tools of a library agent and why each addition was made. */
  toolsOf(a: AgentDef): { tools?: string[]; added: Array<{ tool: string; why: string; origin: Origin }> } {
    const added: Array<{ tool: string; why: string; origin: Origin }> = [];
    if (!a.tools) return { added };
    const tools = [...a.tools];
    const add = (tool: string, why: string, origin: Origin) => {
      if (tools.includes(tool) || added.some((x) => x.tool === tool)) return;
      added.push({ tool, why, origin });
    };
    add('Bash', 'you run `fb.sh` for logs and checks', O.compiler('tools'));
    for (const { info, s } of this.agentSteps()) {
      if (s.agent !== a.name) continue;
      const wf = info.wf.id;
      const g = info.g;
      for (const c of g.succ.get(s.id)!)
        if (c.kind === 'dispatch')
          add('Agent', `"${s.name}" dispatches "${g.byId.get(c.to.step)!.name}"`, O.conn(wf, c.id, 'kind'));
      for (const c of this.messagesFrom(wf, s.id))
        if (this.messageMode(wf, c) === 'live') add('SendMessage', `"${s.name}" messages "${g.byId.get(c.to.step)!.name}" while both run`, O.conn(wf, c.id, 'kind'));
      for (const c of this.messagesTo(wf, s.id))
        if (this.messageMode(wf, c) === 'live') add('SendMessage', `"${g.byId.get(c.from.step)!.name}" messages "${s.name}" and you answer`, O.conn(wf, c.id, 'kind'));
      if (this.peersOf(wf, s.id).some((p) => this.info(wf).st.stageOf.get(p) === this.info(wf).st.stageOf.get(s.id)))
        add('SendMessage', `"${s.name}" has peers`, O.step(wf, s.id, 'peers'));
      if ((s.skills ?? []).length) add('Skill', `"${s.name}" uses extra skills`, O.step(wf, s.id, 'skills'));
    }
    for (const { plugin, server } of this.serversOf(a)) add(`mcp__${server.name}__*`, `plugin "${plugin.name}" gives you its tools`, O.ent('plugin', plugin.name, 'servers'));
    return { tools: [...tools, ...added.map((x) => x.tool)], added };
  }

  disallowedOf(a: AgentDef): string[] | undefined {
    const out = [...(a.disallowedTools ?? [])];
    if (a.workspace === 'readonly') for (const t of ['Edit', 'Write', 'NotebookEdit']) if (!out.includes(t)) out.push(t);
    return out.length ? out : undefined;
  }
}

export const decap = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
export const endDot = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : s.trim() + '.');
export const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
export const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

/** The line prose gets for a target param it uses: where to read it, and whether it may be empty. */
export const paramLine = (p: { name: string; description: string; optional?: boolean }): string =>
  `\`${p.name}\` differs per repository (${decap(oneLine(p.description))}): print it with \`${FB} config ${p.name}\`.${p.optional ? ' It may be empty in a repository: then there is nothing to do for it.' : ''}`;
export { CHECK_FAIL, CHECK_IN, CHECK_PASS };
