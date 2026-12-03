/**
 * The compiler's side of the Library service's ports (docs/library-spec.md §4, §6): the Judge (is a
 * definition a whole, valid entity of its kind?) and the Ranker (which workflows of the catalog fit
 * a search?). The Library service depends only on contracts; its composition root passes these in.
 * Pure, like the rest of core.
 */
import { AgentDefSchema, ArtifactTypeSchema, PluginDefSchema, RuleDefSchema, ScriptDefSchema, SkillDefSchema, parseWorkflow, toDotted, type PluginDef, type WorkflowFile } from '@flowbench/schema';
import { searchWorkflows, type SearchEntry } from '../search/index.js';
import { Ctx } from '../validate/context.js';
import { checkPlugins } from '../validate/plugins.js';

/** The kinds the Library keeps, as library/1.0 names them. */
export type LibraryKind = 'agent' | 'skill' | 'plugin' | 'rule' | 'artifact' | 'script';

const SCHEMA = { agent: AgentDefSchema, skill: SkillDefSchema, plugin: PluginDefSchema, rule: RuleDefSchema, artifact: ArtifactTypeSchema, script: ScriptDefSchema } as const;

export interface JudgeProblem {
  message: string;
  where?: string;
}
export type JudgeAnswer = { ok: true } | { ok: false; problems: JudgeProblem[] };

/** A schema's issues, each with where it is when it is somewhere. */
const problemsOf = (issues: ReadonlyArray<{ message: string; path: readonly PropertyKey[] }>): JudgeProblem[] => issues.map((i) => ({ message: i.message, ...(i.path.length > 0 ? { where: toDotted(i.path) } : {}) }));

/**
 * Whether `definition` is a valid entity of `kind` on its own: its schema, and for a plugin the rules
 * a plugin keeps wherever it is (F22 it can be reached, F23 it holds no credential). References to
 * other entities (an agent's skills, a rule's check script) are not judged here: they are resolved in
 * each workflow that copies the entity, where its neighbours are known.
 */
export function judgeEntity(kind: LibraryKind, definition: unknown): JudgeAnswer {
  if (kind === 'plugin') {
    const plugin = PluginDefSchema.safeParse(definition);
    return plugin.success ? judgePlugin(plugin.data) : { ok: false, problems: problemsOf(plugin.error.issues) };
  }
  const parsed = SCHEMA[kind].safeParse(definition);
  return parsed.success ? { ok: true } : { ok: false, problems: problemsOf(parsed.error.issues) };
}

/** F22 and F23 on one plugin, run as the validator runs them in a workflow that holds only it. */
function judgePlugin(plugin: PluginDef): JudgeAnswer {
  const file: WorkflowFile = {
    format: 'flowbench.workflow/v1',
    harness: { name: 'library', version: '0.0.0', description: '' },
    library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [], plugins: [plugin] },
    workflows: [],
    root: 'main',
  };
  const ctx = new Ctx(file);
  checkPlugins(ctx);
  const errors = ctx.diags.filter((d) => d.level === 'error');
  if (errors.length === 0) return { ok: true };
  return { ok: false, problems: errors.map((d) => ({ message: d.message, ...whereOf(d.at.pointer) })) };
}

/** A diagnostic's pointer inside the one plugin, dotted (`servers.0.headers.Authorization`), when it has one. */
function whereOf(pointer: string | undefined): { where?: string } {
  const where = (pointer ?? '').replace(/^\/library\/plugins\/0\/?/, '').replace(/\//g, '.');
  return where === '' ? {} : { where };
}

/** One project's newest version, as the Library hands it to the Ranker. */
export interface RankCandidate {
  project: string;
  projectName: string;
  version: number;
  doc: unknown;
}

export interface RankedWorkflow {
  project: string;
  workflow: string;
  name: string;
  score: number;
  coverage: number;
  reasons: Array<{ label: string; snippet?: string; marks: string[] }>;
}

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/**
 * The workflows of `candidates` that fit `query`, best first, at most `limit`: the same words-first
 * ranking as the app's Find and MCP's `find_workflow` (docs/search.md). A candidate whose document
 * is not a workflow file is skipped. The Library proves every hit (a positive score, a project and a
 * workflow it handed over), so a hit that breaks that fails the search loudly instead of passing on.
 */
export function rankCatalog(query: string, candidates: readonly RankCandidate[], limit: number): RankedWorkflow[] {
  const entries: SearchEntry[] = [];
  for (const c of candidates) {
    const parsed = parseWorkflow(c.doc);
    if (!parsed.ok) continue;
    for (const w of parsed.value.workflows) {
      const key = `${c.project}\n${w.id}`;
      entries.push({ key, doc: parsed.value, workflow: w.id });
    }
  }
  const out: RankedWorkflow[] = [];
  for (const h of searchWorkflows(query, entries, { limit })) {
    out.push({
      // A key is `<project>\n<workflow>`; a project id holds no line break (library/1.0's ProjectId).
      project: h.key.slice(0, h.key.indexOf('\n')),
      workflow: h.entry.workflow,
      name: clip(h.digest.name, 200),
      score: h.score,
      coverage: Math.min(1, Math.max(0, h.coverage)),
      reasons: h.reasons.slice(0, 3).map((r) => ({ label: clip(r.label, 200), ...(r.snippet === undefined ? {} : { snippet: clip(r.snippet, 400) }), marks: r.marks.slice(0, 20).map((m) => clip(m, 100)) })),
    });
  }
  return out;
}
