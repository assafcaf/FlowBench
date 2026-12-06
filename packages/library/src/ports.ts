/**
 * The ports the Library reaches outside itself through. The Library depends on no other package
 * than contracts (architecture.json): whoever starts it passes each one in, as the Registry's
 * composition root passes in its compiler.
 *
 * - **Judge**: whether a definition is a whole, valid entity of its kind (the schema of an agent, a
 *   skill, a plugin …, and the rules every definition keeps, such as F23: a plugin holds no secret).
 * - **Catalog**: the Registry's `catalog.list`, a page at a time (registry/1.x), for Find.
 * - **Ranker**: ranks the workflows of the catalog for a search's words.
 *
 * What each answers is outside input (R4): its shape is proven here. A port that breaks its contract
 * is a fault (`PortFault`), said plainly; nothing is kept and nothing is passed on.
 */
import { CatalogEntry, DefinitionProblem, FindReason, LIBRARY_LIMITS, ProjectId, check, readAnswer, type Definition, type EntityKind, type WorkflowDocument } from '@flowbench/contracts';
import { z } from 'zod';

export interface Judge {
  /** The judge's name and version, kept with every version it passes (`@flowbench/core 0.1.0`). */
  readonly judge: string;
  /** `{ok: true}` when `definition` is a valid entity of `kind`; else `{ok: false, problems}` (at least one). */
  check(kind: EntityKind, definition: Definition): Promise<unknown>;
}

export interface Catalog {
  /** One page of the Registry's catalog: answers what `catalog.list {after, limit}` answers in registry/1.x. */
  page(after: string | undefined, limit: number): Promise<unknown>;
}

/** One project's newest version, as the Ranker sees it. */
export interface Candidate {
  project: string;
  projectName: string;
  version: number;
  doc: WorkflowDocument;
}

export interface Ranker {
  /** The ranker's name and version. */
  readonly ranker: string;
  /**
   * The workflows of `candidates` that fit `query`, best first, at most `limit`: each names its
   * project and workflow id, its display name, a positive score, the share of the words it holds,
   * and up to three reasons.
   */
  rank(query: string, candidates: readonly Candidate[], limit: number): Promise<unknown>;
}

/** A port broke its contract: which one, and what it gave. */
export class PortFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortFault';
  }
}

const Verdict = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true) }), z.strictObject({ ok: z.literal(false), problems: z.tuple([DefinitionProblem], DefinitionProblem) })]);
export type Verdict = { ok: true } | { ok: false; problems: [z.infer<typeof DefinitionProblem>, ...Array<z.infer<typeof DefinitionProblem>>] };

/** Ask the Judge and prove its answer. More problems than a refusal names (L6) end with one that says how many were left out. */
export async function judged(judge: Judge, kind: EntityKind, definition: Definition): Promise<Verdict> {
  // the judge runs in this process, on the same code: its answer is held to the contract exactly
  const answer = check(Verdict, await judge.check(kind, definition));
  if (!answer.ok) throw new PortFault(`The judge ${judge.judge} answered in a shape the Library does not read: ${answer.error.message}`);
  const a = answer.value;
  if (a.ok) return a;
  const max = LIBRARY_LIMITS.problems;
  if (a.problems.length <= max) return a;
  const [first, ...rest] = a.problems;
  return { ok: false, problems: [first, ...rest.slice(0, max - 2), { message: `And ${String(a.problems.length - (max - 1))} more problems.` }] };
}

/** L15: the most catalog pages one search walks (to find one project among many), 1,000,000 projects. */
export const CATALOG_PAGES = 10_000;

const CatalogPage = z.object({ items: z.array(CatalogEntry).max(LIBRARY_LIMITS.page), next: ProjectId.optional() });

/**
 * Read the catalog a page at a time, at most `LIBRARY_LIMITS.catalogProjects` projects (L15), or only
 * `project`. `complete` is false when there were more than one search reads.
 */
export async function readCatalog(catalog: Catalog, project: string | undefined): Promise<{ candidates: Candidate[]; complete: boolean }> {
  const candidates: Candidate[] = [];
  let after: string | undefined;
  // Bounded (R5): every page moves past at least one project, and the loop stops at CATALOG_PAGES pages.
  for (let pages = 0; pages < CATALOG_PAGES; pages++) {
    const raw = await catalog.page(after, LIBRARY_LIMITS.page);
    // ADR-0055: a field a newer Registry added is dropped, never a reason to refuse its answer
    const page = readAnswer(CatalogPage, raw);
    if (!page.ok) throw new PortFault(`The Registry's catalog answered in a shape the Library does not read: ${page.error.message}`);
    for (const e of page.value.items) {
      if (after !== undefined && e.project <= after) throw new PortFault(`The Registry's catalog gave ${e.project} after ${after}; its pages must rise in id order.`);
      after = e.project;
      const c = { project: e.project, projectName: e.name, version: e.version, doc: e.doc };
      if (project !== undefined) {
        // Pages rise in id order, so the one project is here, or it is not live.
        if (e.project === project) return { candidates: [c], complete: true };
        if (e.project > project) return { candidates: [], complete: true };
        continue;
      }
      if (candidates.length === LIBRARY_LIMITS.catalogProjects) return { candidates, complete: false };
      candidates.push(c);
    }
    if (page.value.next === undefined) return { candidates, complete: true };
    if (page.value.items.length === 0) throw new PortFault(`The Registry's catalog gave an empty page with a next page after it.`);
  }
  throw new PortFault(`The Registry's catalog gave more than ${String(CATALOG_PAGES)} pages without ending.`);
}

const Ranked = z.array(
  z.strictObject({
    project: ProjectId,
    workflow: z.string().min(1).max(200),
    name: z.string().max(200),
    score: z.number().positive(),
    coverage: z.number().min(0).max(1),
    reasons: z.array(FindReason).max(3),
  }),
);
export type RankedHit = z.infer<typeof Ranked>[number];

/** Ask the Ranker and prove its answer: at most `limit` hits, each naming a candidate's project and one of its workflows, never one twice. */
export async function ranked(ranker: Ranker, query: string, candidates: readonly Candidate[], limit: number): Promise<RankedHit[]> {
  // the ranker runs in this process, on the same code: its answer is held to the contract exactly
  const answer = check(Ranked, await ranker.rank(query, candidates, limit));
  if (!answer.ok) throw new PortFault(`The ranker ${ranker.ranker} answered in a shape the Library does not read: ${answer.error.message}`);
  if (answer.value.length > limit) throw new PortFault(`The ranker ${ranker.ranker} gave ${String(answer.value.length)} hits where at most ${String(limit)} were asked for.`);
  const byProject = new Map(candidates.map((c) => [c.project, c]));
  const seen = new Set<string>();
  for (const h of answer.value) {
    const c = byProject.get(h.project);
    // A ranker can never invent a workflow: every hit names one that was handed to it.
    if (c === undefined) throw new PortFault(`The ranker ${ranker.ranker} named project ${h.project}, which was not searched.`);
    if (!c.doc.workflows.some((w) => typeof w === 'object' && w !== null && 'id' in w && w.id === h.workflow)) throw new PortFault(`The ranker ${ranker.ranker} named workflow ${h.workflow}, which ${h.project} v${String(c.version)} does not hold.`);
    const key = `${h.project}/${h.workflow}`;
    if (seen.has(key)) throw new PortFault(`The ranker ${ranker.ranker} named ${key} twice.`);
    seen.add(key);
  }
  return answer.value;
}
