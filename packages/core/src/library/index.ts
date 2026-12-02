/**
 * The compiler's side of the Library service's ports (docs/library-spec.md §6): the Judge (is a
 * definition a whole, valid entity of its kind?) and the Ranker (which workflows of the catalog fit
 * a search?). The Library service depends only on contracts; its composition root passes these in.
 * Pure, like the rest of core.
 */
import {
  AgentDefSchema,
  ArtifactTypeSchema,
  PluginDefSchema,
  RuleDefSchema,
  ScriptDefSchema,
  SkillDefSchema,
  toDotted,
  type PluginDef,
  type WorkflowFile,
} from '@flowbench/schema';
import { searchWorkflows, type SearchEntry } from '../search/index.js';
import { checkPlugins } from '../validate/plugins.js';
import { Ctx } from '../validate/context.js';

/** The kinds the Library keeps, as library/1.0 names them. */
export type LibraryKind = 'agent' | 'skill' | 'plugin' | 'rule' | 'artifact' | 'script';

const SCHEMA = { agent: AgentDefSchema, skill: SkillDefSchema, plugin: PluginDefSchema, rule: RuleDefSchema, artifact: ArtifactTypeSchema, script: ScriptDefSchema } as const;

export type JudgeAnswer = { ok: true } | { ok: false; problems: Array<{ message: string; where?: string }> };

/**
 * Whether `definition` is a valid entity of `kind` on its own: its schema, and for a plugin the rules
 * a plugin keeps wherever it is (F22 it can be reached, F23 it holds no credential). References to
 * other entities (an agent's skills, a rule's check script) are not judged here: they are resolved in
 * each workflow that copies the entity, where its neighbours are known.
 */
export function judgeEntity(kind: LibraryKind, definition: unknown): JudgeAnswer {
  const parsed = SCHEMA[kind].safeParse(definition);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => ({ message: i.message, ...(i.path.length ? { where: toDotted(i.path as Array<string | number>) } : {}) })) };
  if (kind !== 'plugin') return { ok: true };
  const file: WorkflowFile = {
    format: 'flowbench.workflow/v1',
    harness: { name: 'library', version: '0.0.0', description: '' },
    library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [], plugins: [parsed.data as PluginDef] },
    workflows: [],
    root: 'main',
  };
  const ctx = new Ctx(file);
  checkPlugins(ctx);
  const errors = ctx.diags.filter((d) => d.level === 'error');
  if (!errors.length) return { ok: true };
  return { ok: false, problems: errors.map((d) => ({ message: d.message, ...whereOf(d.at.pointer) })) };
}

/** A diagnostic's pointer inside the one plugin, dotted (`servers.0.headers.Authorization`), when it has one. */
function whereOf(pointer: string | undefined): { where?: string } {
  const where = (pointer ?? '').replace(/^\/library\/plugins\/0\/?/, '').replace(/\//g, '.');
  return where ? { where } : {};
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

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/**
 * The workflows of `candidates` that fit `query`, best first, at most `limit`: the same words-first
 * ranking as the app's Find and the MCP `find_workflow` (docs/search.md). A candidate whose document
 * is not a workflow file is skipped; scores are kept positive.
 */
export function rankCatalog(query: string, candidates: readonly RankCandidate[], limit: number): RankedWorkflow[] {
  const entries: SearchEntry[] = [];
  for (const c of candidates) {
    const doc = c.doc as WorkflowFile;
    if (!doc || !Array.isArray(doc.workflows)) continue;
    for (const w of doc.workflows) if (w && typeof w.id === 'string') entries.push({ key: `${c.project}\n${w.id}`, doc, workflow: w.id, project: { id: c.project, name: c.projectName } });
  }
  return searchWorkflows(query, entries, { limit })
    .filter((h) => h.score > 0)
    .map((h) => ({
      project: h.entry.project?.id ?? '',
      workflow: h.entry.workflow,
      name: clip(h.digest.name, 200),
      score: h.score,
      coverage: Math.min(1, Math.max(0, h.coverage)),
      reasons: h.reasons.slice(0, 3).map((r) => ({ label: clip(r.label, 200) || 'Workflow', ...(r.snippet ? { snippet: clip(r.snippet, 400) } : {}), marks: r.marks.filter((m) => m.length > 0).slice(0, 20).map((m) => clip(m, 100)) })),
    }));
}
