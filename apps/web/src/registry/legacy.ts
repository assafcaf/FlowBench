/**
 * The one-time move of what the old app kept in this browser's localStorage into the Registry
 * (docs/web-registry-cutover.md). `legacyPlan` is pure: it reads the old keys and says what each
 * project's `project.import` body is, and which keys go once it is confirmed. `importLegacy` sends
 * them, and removes keys only for what the Registry confirmed.
 */
import { ImportProject, REGISTRY_LIMITS } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { RegistryError, type ImportBody, type RegistryClient } from './client';

/** The old keys (store/persist.ts and store/projects.ts before the cut-over). */
export const LEGACY = {
  projects: 'flowbench.projects.v1',
  doc: 'flowbench.doc.v1',
  draft: 'flowbench.draft.v1',
  slot: (id: string) => `flowbench.project.${id}.v1`,
  history: (id: string) => `flowbench.history.${id}.v1`,
} as const;

export interface LegacyImport {
  project: string;
  body: ImportBody;
  /** The idempotency key: a hash of the body, so the same data a second time is answered, not repeated. */
  key: string;
  /** The keys only this project used: removed once the Registry confirmed it. */
  keys: string[];
}

export interface LegacyPlan {
  imports: LegacyImport[];
  /** Projects that cannot be imported as they are, and why (their keys stay). */
  skipped: Array<{ project: string; why: string }>;
  /** Nothing to import: no old data, or only the untouched sample a fresh browser made. `drop` keys go. */
  drop: string[];
}

interface OldVersion {
  n: number;
  at: number;
  note: string;
  doc: WorkflowFile;
}
interface OldRegistry {
  current: string;
  items: Array<{ id: string; name?: string; updatedAt?: number }>;
  fresh?: boolean;
}

const isDoc = (v: unknown): v is WorkflowFile => {
  const o = v as Partial<WorkflowFile> | null;
  return !!o && typeof o === 'object' && Array.isArray(o.workflows) && !!o.library && typeof o.root === 'string';
};

function json(read: (k: string) => string | null, k: string): unknown {
  try {
    const raw = read(k);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

const iso = (ms: unknown) => new Date(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 8.64e15 ? ms : 0).toISOString();

/** A short, stable hash of text (two FNV-1a passes, 64 bits as hex). */
export function textHash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** The old project list; a browser from before projects held one file, which was project p1. */
function oldRegistry(read: (k: string) => string | null): OldRegistry | undefined {
  const r = json(read, LEGACY.projects) as OldRegistry | undefined;
  if (r && Array.isArray(r.items) && typeof r.current === 'string') return { ...r, items: r.items.filter((p) => p && typeof p.id === 'string') };
  const doc = json(read, LEGACY.doc);
  if (isDoc(doc)) return { current: 'p1', items: [{ id: 'p1', name: doc.harness?.name, updatedAt: 0 }] };
  return undefined;
}

function oldVersions(read: (k: string) => string | null, id: string): OldVersion[] {
  const v = json(read, LEGACY.history(id));
  if (!Array.isArray(v)) return [];
  const byN = new Map<number, OldVersion>();
  for (const x of v as OldVersion[]) if (x && Number.isInteger(x.n) && x.n >= 1 && isDoc(x.doc) && !byN.has(x.n)) byN.set(x.n, x);
  return [...byN.values()].sort((a, b) => a.n - b.n).slice(-REGISTRY_LIMITS.importVersions);
}

/**
 * What this browser's old storage holds, as `project.import` bodies: each project's versions in
 * order with their numbers, times and notes, and its draft (the open draft of the project that was
 * open, else the project's saved file). The untouched sample a fresh browser made is not imported.
 */
export function legacyPlan(read: (k: string) => string | null, sample: WorkflowFile): LegacyPlan {
  const reg = oldRegistry(read);
  const shared = [LEGACY.projects, LEGACY.doc, LEGACY.draft];
  if (!reg) return { imports: [], skipped: [], drop: shared.filter((k) => read(k) !== null) };
  const imports: LegacyImport[] = [];
  const skipped: LegacyPlan['skipped'] = [];
  const draftKey = json(read, LEGACY.draft) as { doc?: unknown } | undefined;
  const current = reg.items.some((p) => p.id === reg.current) ? reg.current : undefined;
  const savedOf = (id: string): WorkflowFile | undefined => {
    const own = id === current ? json(read, LEGACY.doc) : undefined;
    const doc = isDoc(own) ? own : json(read, LEGACY.slot(id));
    return isDoc(doc) ? doc : undefined;
  };
  // The sample, never changed: nothing anyone made here.
  const only = reg.items[0];
  if (only && reg.items.length === 1 && !(draftKey && isDoc(draftKey.doc))) {
    const vs = oldVersions(read, only.id);
    const saved = savedOf(only.id);
    if (vs.length <= 1 && (reg.fresh || JSON.stringify(saved ?? vs[0]?.doc) === JSON.stringify(sample)))
      return { imports: [], skipped: [], drop: [...shared, LEGACY.slot(only.id), LEGACY.history(only.id)].filter((k) => read(k) !== null) };
  }
  for (const p of reg.items) {
    const saved = savedOf(p.id);
    const old = oldVersions(read, p.id);
    const versions = old.length ? old.map((v) => ({ version: v.n, at: iso(v.at), note: String(v.note ?? '').slice(0, REGISTRY_LIMITS.noteChars), doc: v.doc })) : saved ? [{ version: 1, at: iso(p.updatedAt), note: 'Starting point', doc: saved }] : [];
    if (!versions.length) {
      skipped.push({ project: p.id, why: 'nothing of it is saved in this browser' });
      continue;
    }
    const newest = versions[versions.length - 1]!.doc;
    const draft = p.id === current && draftKey && isDoc(draftKey.doc) ? draftKey.doc : (saved ?? newest);
    const name = (p.name || newest.harness?.name || p.id).trim().slice(0, REGISTRY_LIMITS.nameChars) || p.id;
    const body = { project: p.id, name, versions, draft } as unknown as ImportBody;
    const proven = ImportProject.safeParse(body);
    if (!proven.success) {
      skipped.push({ project: p.id, why: proven.error.issues.map((i) => `${i.path.join('.') || 'it'}: ${i.message}`).slice(0, 2).join('; ') });
      continue;
    }
    imports.push({ project: p.id, body, key: `import-${p.id}-${textHash(JSON.stringify(body))}`, keys: [LEGACY.slot(p.id), LEGACY.history(p.id), ...(p.id === current ? [LEGACY.doc, LEGACY.draft] : [])] });
  }
  return { imports, skipped, drop: [] };
}

/**
 * What to do with the old keys once `done` projects were confirmed: remove theirs, and keep the
 * project list only for what is left (so a later try imports exactly those).
 */
export function afterImport(read: (k: string) => string | null, plan: LegacyPlan, done: string[]): { remove: string[]; set?: [string, string] } {
  const ok = new Set(done);
  const remove = plan.imports.filter((i) => ok.has(i.project)).flatMap((i) => i.keys);
  const reg = json(read, LEGACY.projects) as OldRegistry | undefined;
  const left = (reg && Array.isArray(reg.items) ? reg.items : []).filter((p) => !ok.has(p.id));
  if (!left.length) remove.push(LEGACY.projects, LEGACY.doc, LEGACY.draft);
  const present = [...new Set(remove)].filter((k) => read(k) !== null);
  if (left.length && reg) return { remove: present, set: [LEGACY.projects, JSON.stringify({ current: reg.current, items: left })] };
  return { remove: present };
}

export interface ImportReport {
  imported: string[];
  /** Projects the Registry refused (an id already taken, …) or that could not be read: they stay in this browser. */
  failed: Array<{ project: string; why: string }>;
}

export interface KeyStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/**
 * Imports what this browser holds, once. A project whose id is taken is reported, not overwritten.
 * Throws when the Registry can't be reached (nothing is removed then).
 */
export async function importLegacy(client: RegistryClient, storage: KeyStore | undefined, sample: WorkflowFile): Promise<ImportReport> {
  if (!storage) return { imported: [], failed: [] };
  const read = (k: string) => {
    try {
      return storage.getItem(k);
    } catch {
      return null;
    }
  };
  const plan = legacyPlan(read, sample);
  const report: ImportReport = { imported: [], failed: plan.skipped.map((s) => ({ project: s.project, why: s.why })) };
  let down: RegistryError | undefined;
  await Promise.all(
    plan.imports.map(async (i) => {
      try {
        await client.importProject(i.body, i.key);
        report.imported.push(i.project);
      } catch (e) {
        if (e instanceof RegistryError && (e.unreachable || e.code === 'unavailable')) down = e;
        else report.failed.push({ project: i.project, why: e instanceof Error ? e.message : String(e) });
      }
    }),
  );
  try {
    for (const k of plan.drop) storage.removeItem(k);
    const after = afterImport(read, plan, report.imported);
    for (const k of after.remove) storage.removeItem(k);
    if (after.set) storage.setItem(...after.set);
  } catch {
    /* storage blocked: the same data is answered, not repeated, next time */
  }
  if (down) throw down;
  return report;
}
