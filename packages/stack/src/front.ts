/**
 * The Gateway's process and its in-process modules (ADR-0004): the Compiler, the Registry and the
 * Library, each opened on its own data folder, so each keeps its own database (ADR-0008). Used by
 * `startApp` (everything on one machine) and by the Gateway's own process (`gateway-main.ts`,
 * the container image, ADR-0032). Wiring only: every rule it relies on is proven where it lives.
 */
import { randomUUID } from 'node:crypto';
import { definitionsOf, openCompiler, type Compiler } from '@flowbench/compiler';
import { WorkflowDocument, type RequestEnvelope } from '@flowbench/contracts';
import { adoptDerivedDocument, judgeEntity, rankCatalog } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { openLibrary, type Catalog, type OpenedLibrary } from '@flowbench/library';
import { draftUpgradeLine, buildRecordLine, nameRestoreLine, planJudgementLine, openRegistry, type Definitions, type OpenedRegistry } from '@flowbench/registry';

export type Env = Readonly<Record<string, string | undefined>>;

/** The compiler core's version, named by the Library's Judge and Ranker. */
const CORE_VERSION = '0.1.0';

/** The Registry's catalog as the Library reads it: `catalog.list` on the platform's own account. */
export function registryCatalog(handle: (r: RequestEnvelope) => Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }>, now: () => string): Catalog {
  return {
    async page(after, limit) {
      const r = await handle({ id: randomUUID(), type: 'catalog.list', v: 1, at: now(), by: { client: 'library' }, body: { ...(after !== undefined ? { after } : {}), limit } });
      if (!r.ok) throw new Error(`The Registry did not give its catalog: ${r.error.message}`);
      return r.value;
    },
  };
}

export interface Front {
  /** The Compiler (ADR-0004: in-process): the Registry's Definitions, and the Gateway's planner of a run's dress (ADR-0056). */
  compiler: Compiler;
  registry: OpenedRegistry;
  library: OpenedLibrary;
  /** Closes the Library's store, then the Registry's. */
  close(): void;
}

/**
 * Opens the Compiler (unless `definitions` is given), the Registry and the Library on `env`; throws
 * naming the variable when one cannot start, having closed what it opened.
 */
export function openFront(env: Env, o: { definitions?: Definitions; report: (what: string, error?: unknown) => void; now: () => string }): Front {
  const compiler = openCompiler({ nodeVersion: process.versions.node, env, kit: KIT, onError: o.report.bind(undefined, 'compiler'), version: '0.1.0' });
  if (!compiler.ok) throw new Error(compiler.error.message);
  const definitions = o.definitions ?? definitionsOf(compiler.value);
  const opened = openRegistry({ nodeVersion: process.versions.node, env, definitions, now: o.now, newId: randomUUID, onError: o.report.bind(undefined, 'registry'), version: '0.1.0', upgrade: adoptDerivedDoc });
  if (!opened.ok) throw new Error(opened.error.message);
  const registry = opened.value;
  // the Library beside the Registry (docs/library-spec.md §6): Find reads the Registry's catalog
  const lib = openLibrary({
    nodeVersion: process.versions.node,
    env,
    judge: { judge: `@flowbench/core ${CORE_VERSION}`, check: (k, d) => Promise.resolve(judgeEntity(k, d)) },
    catalog: registryCatalog((r) => registry.registry.handle(r), o.now),
    ranker: { ranker: `@flowbench/core ${CORE_VERSION}`, rank: (q, c, n) => Promise.resolve(rankCatalog(q, c, n)) },
    now: o.now,
    newId: randomUUID,
    onError: o.report.bind(undefined, 'library'),
    version: '0.1.0',
  });
  if (!lib.ok) {
    registry.store.close();
    throw new Error(lib.error.message);
  }
  const library = lib.value;
  return {
    compiler: compiler.value,
    registry,
    library,
    close() {
      library.store.close();
      registry.store.close();
    },
  };
}

/**
 * The Registry's one-time fix at start: names the old publish overwrote are given back (tech lead,
 * 2026-12-06). Each change is said on `note`; a failure is reported and the service still starts
 * (the fix is not recorded as done, so the next start tries again).
 */
export async function restoreNames(front: Front, note: (line: string) => void, report: (what: string, error?: unknown) => void): Promise<void> {
  try {
    for (const r of await front.registry.registry.restoreNames()) note(nameRestoreLine(r));
  } catch (e) {
    report('registry: giving back names an old publish overwrote', e);
  }
}

/**
 * ADR-0058's one-time upgrade at start: every version published before builds were kept gets its
 * build recorded with today's compiler, or is marked to publish again. Then, at every start (P7-2),
 * each version whose kept plan is in a format this FlowBench cannot read is judged: it compiles
 * today (publish it again) or it does not (fix it in a draft). A failure is reported and the service
 * still starts (what was not done is done at the next start).
 */
export async function recordBuilds(front: Front, note: (line: string) => void, report: (what: string, error?: unknown) => void): Promise<void> {
  try {
    for (const r of await front.registry.registry.recordBuilds()) note(buildRecordLine(r));
  } catch (e) {
    report('registry: recording the builds of versions published before builds were kept', e);
  }
  try {
    for (const j of await front.registry.registry.judgePlans()) note(planJudgementLine(j));
  } catch (e) {
    report('registry: judging versions whose run plan is in a format this FlowBench cannot read', e);
  }
}

/** The one-time upgrade of drafts to ADR-0052's format (QA P13-4): names and ports now derived. */
export const DERIVED_NAMES_FIX = 'adopt-derived-names';

/**
 * ADR-0052's migration as a Registry upgrade: the document without the block names and
 * Workflow-block ports the app now works out, and what was dropped, or undefined when nothing is
 * (or the document is not a workflow file the migration can read).
 */
export function adoptDerivedDoc(doc: WorkflowDocument): { doc: WorkflowDocument; what: string } | undefined {
  const r = adoptDerivedDocument(doc);
  if (r === undefined) return undefined;
  return { doc: WorkflowDocument.parse(r.file), what: `${String(r.names)} block name${r.names === 1 ? '' : 's'} and ${String(r.ports)} port list${r.ports === 1 ? '' : 's'} the app works out were dropped` };
}

/**
 * The Registry's one-time upgrade at start: drafts saved before ADR-0052 are brought to its format,
 * and a draft that differs from its version only in format is that version again (QA P13-4). Each
 * change is said on `note`; a failure is reported and the service still starts (the fix is not
 * recorded as done, so the next start tries again).
 */
export async function upgradeDrafts(front: Front, note: (line: string) => void, report: (what: string, error?: unknown) => void): Promise<void> {
  try {
    for (const u of await front.registry.registry.upgradeDrafts(DERIVED_NAMES_FIX)) note(draftUpgradeLine(DERIVED_NAMES_FIX, u));
  } catch (e) {
    report('registry: upgrading drafts to the current format', e);
  }
}
