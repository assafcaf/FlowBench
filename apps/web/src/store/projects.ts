/**
 * Projects, their one shared draft and their versions, kept by the Registry (docs/registry-spec.md,
 * docs/web-registry-cutover.md). Each project is one workflow file (its Library, its workflows; it
 * compiles to one harness). Nothing here is kept in browser storage, but which project this browser
 * opened last (a convenience).
 *
 * How the editor maps onto the Registry:
 * - no draft open: the editor shows the newest version (or the shared draft when it differs only
 *   in layout); an open draft (Edit) is the Registry's draft, autosaved 300 ms after the last change
 *   with `draft.save` from the revision read. A `conflict` re-reads, never overwrites.
 * - Save version: `version.publish` with the note changeSummary gives.
 * - Discard draft: `draft.reset` to the version the draft started from (ADR-0065: its parent, on
 *   its branch; the newest until a person opens an earlier version).
 * - Open as draft (an earlier version, or a new branch from any): `draft.reset` to it first, so the
 *   version Save version makes names it as its parent.
 * Switching needs no open draft.
 *
 * A change made elsewhere (another tab, person or the Assistant) reaches an open tab on the live
 * stream's `registry` topic (`followRegistry`, FLOW-120): the list is read again, and so is the
 * open project when its revision moved past the one this tab holds. Unsaved edits are never
 * replaced: the tab says it changed elsewhere and offers Reload.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { editor, type Draft, type EditorState } from './editor';
import { changeSummary, exampleDoc, layoutOnly, type SavedVersion, type Verdict } from './persist';
import { adoptDerived, newWorkflow } from '@flowbench/core';
import { newLayout, slugify } from './ops';
import { REGISTRY_TOPIC, RegistryEvent, isSkipped, projectNameKey, readEvent, republishReason, type ProposalSummary, type ProtectedPart } from '@flowbench/contracts';
import type { Subscribe } from '@flowbench/gateway-client';
import { branchOf, setDraftStarter, versionOf, versions } from './versions';
import type { Route } from './route';
import { fromDoc, registryClient, RegistryError, type RegistryClient } from '../registry/client';
import { importLegacy, type ImportReport, type KeyStore } from '../registry/legacy';
import { KEYS, readText, writeText } from '../storage';
import { versionWord } from '../ui/stateWords';
import { resultsChanged, setResultsReader } from './results';

export interface ProjectMeta {
  id: string;
  name: string;
  updatedAt: number;
  /** When it was made (ms): tells apart two projects that share a name. */
  createdAt: number;
  /** The revision the list was read at (a delete names it). */
  revision: number;
}
interface ProjectsState {
  current: string;
  items: ProjectMeta[];
  /** Every project's newest version (catalog.list): its card, and what Run runs. */
  docs: Record<string, WorkflowFile>;
  /** ADR-0066: the parts of the open project an agent's save may not change. */
  protected: ProtectedPart[];
  /** ADR-0067: the open project's proposals beside its draft, the one saved last first. */
  proposals: ProposalSummary[];
  /** ADR-0067: the proposal the editor works in instead of the draft, or null. */
  editing: { proposal: string; basedOn: number; branch: string } | null;
}

export const projects = createStore<ProjectsState>()(() => ({ current: '', items: [], docs: {}, protected: [], proposals: [], editing: null }));
export const useProjects = <T,>(sel: (r: ProjectsState) => T): T => useStore(projects, sel);

/** Names two or more live projects share (compared as the Registry compares them, G17), each with
 *  its projects in list order. Projects made before names were unique keep theirs: nothing renames
 *  them, the list asks the person to. */
export function sharedNames(items: ReadonlyArray<Pick<ProjectMeta, 'id' | 'name'>>): Array<{ name: string; key: string; ids: string[] }> {
  const by = new Map<string, { name: string; key: string; ids: string[] }>();
  for (const p of items) {
    const k = projectNameKey(p.name);
    const seen = by.get(k);
    if (seen) seen.ids.push(p.id);
    else by.set(k, { name: p.name.trim(), key: k, ids: [p.id] });
  }
  return [...by.values()].filter((g) => g.ids.length > 1);
}

/** The ids of every project whose name another project shares. */
export const sharedIds = (items: ReadonlyArray<Pick<ProjectMeta, 'id' | 'name'>>): Set<string> => new Set(sharedNames(items).flatMap((g) => g.ids));

/* ───────── the Registry ───────── */

let client: RegistryClient = registryClient();
setResultsReader((project, version) => client.resultSummary(project, version));
/** Tests hand in a client over the real Registry. */
export function setRegistryClient(c: RegistryClient): void {
  client = c;
}

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The open project as the Registry last answered. `serverDoc` is the editor doc the Registry's draft holds. */
let open: { id: string; revision: number; name: string; basedOn: number; branch: string } | undefined;
let serverDoc: WorkflowFile | undefined;
let applying = false;
let chain: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let pending = false;
/**
 * ADR-0067: the proposal the editor works in, when it does: autosave goes to it, Save version
 * publishes it, and leaving it shows the project's draft again. `base` is the version it started
 * from (what the draft's changes are counted against).
 */
let working: { name: string; revision: number; basedOn: number; branch: string; base: WorkflowFile } | undefined;

/** One project, read: its versions newest first, what the editor shows, and the draft. */
export interface Loaded {
  id: string;
  name: string;
  revision: number;
  doc: WorkflowFile;
  draft: Draft | null;
  versions: SavedVersion[];
  /** ADR-0065: the version the Registry's draft started from, and its branch. */
  basedOn: number;
  branch: string;
  /** ADR-0066: the parts an agent's save may not change. */
  protected: ProtectedPart[];
}

/** One saved version's workflow, from the Registry (a run of another project draws from it). */
export async function readVersionDoc(project: string, version: number): Promise<WorkflowFile> {
  return fromDoc((await client.getVersion(project, version)).doc);
}

/** A version's verdict as the Registry keeps it: a runnable one's entries come from its plan. */
async function verdictOf(id: string, version: number, runnable: boolean, problems: readonly { message: string }[]): Promise<Verdict> {
  if (!runnable) return { runnable: false, problems: [...problems] };
  const p = await client.getPlan(id, version);
  return { runnable: true, entries: p.plan.entries.map((e) => e.workflow) };
}

async function readVersions(id: string): Promise<SavedVersion[]> {
  const heads = await client.listVersions(id);
  return Promise.all(
    heads.map(async (h) => {
      const v = await client.getVersion(id, h.version);
      const verdict = await verdictOf(id, h.version, v.runnable, v.problems);
      return {
        id: `${id}@v${h.version}`,
        n: h.version,
        at: Date.parse(h.publishedAt),
        note: h.note,
        hash: h.hash,
        doc: fromDoc(v.doc),
        verdict,
        ...(h.rebuilt !== undefined ? { rebuilt: { compiler: h.rebuilt.compiler, at: Date.parse(h.rebuilt.at) } } : {}),
        ...(h.republish !== undefined ? { republish: republishReason(h.republish) } : {}),
        ...(h.parent !== undefined ? { parent: h.parent } : {}),
        ...(h.branch !== undefined ? { branch: h.branch } : {}),
      };
    }),
  );
}

export async function readProject(id: string): Promise<Loaded> {
  const [d, list, summary] = await Promise.all([client.getDraft(id), readVersions(id), client.getProject(id)]);
  const newest = list[0];
  if (!newest) throw new Error(`${id} has no version in the Registry.`);
  const doc = fromDoc(d.doc);
  // ADR-0065: the draft is judged against the version it started from, which may not be the newest
  const from = versionOf(list, d.basedOn) ?? newest;
  const base = { id, name: summary.name, revision: d.revision, versions: list, basedOn: from.n, branch: d.branch ?? branchOf(from), protected: d.protected ?? [] };
  if (d.hash === from.hash) return { ...base, doc: from.doc, draft: null };
  // A draft that only moved blocks is not a draft: it is shown, with no draft open.
  if (layoutOnly(from.doc, doc)) return { ...base, doc, draft: null };
  return { ...base, doc, draft: { base: from.doc, since: Date.parse(d.savedAt) } };
}

/** The project list and every project's newest version. Resolves with the list it read. */
export async function refreshProjects(): Promise<ProjectMeta[]> {
  const [list, cat] = await Promise.all([client.listProjects(), client.catalog()]);
  const items = list.map((p) => ({ id: p.project, name: p.name, updatedAt: Date.parse(p.updatedAt), createdAt: Date.parse(p.createdAt), revision: p.revision }));
  projects.setState({ items, docs: Object.fromEntries(cat.map((c) => [c.project, fromDoc(c.doc)])) });
  return items;
}

/**
 * Make a project named `name` as typed; the Registry makes its id (ADR-0052). This is where a
 * document enters the Registry from the app, so it is the one place a file saved in an older
 * format is upgraded (ADR-0052's derived names and ports), and v1's note says so (QA P13-4).
 * Opening a document in the editor never changes it.
 */
async function makeProject(name: string, doc: WorkflowFile): Promise<string> {
  const upgraded = structuredClone(doc);
  const r = adoptDerived(upgraded);
  const dropped = r.names + r.ports;
  const note = dropped ? `Starting point. Upgraded to the current format: ${String(r.names)} block name${r.names === 1 ? '' : 's'} and ${String(r.ports)} port list${r.ports === 1 ? '' : 's'} the app now works out were dropped.` : 'Starting point';
  return (await client.createProject(undefined, name.trim(), dropped ? upgraded : doc, note)).project;
}

/** The free name the Registry suggests when a name is in use (G17), if that is why it refused. */
export function suggestedName(e: unknown): string | undefined {
  if (!(e instanceof RegistryError) || e.code !== 'refused') return undefined;
  const s = e.error.details?.['suggestion'];
  return typeof s === 'string' ? s : undefined;
}

/** Why a name was refused (create or rename), said under the name field (it keeps what was typed), with the Registry's free name when it has one. */
export interface NameRefusal {
  message: string;
  suggestion?: string;
}

/** Renames the open project (ADR-0052: free text). A name another project uses is refused: the
 *  refusal comes back, with the Registry's suggestion, for the field to say under what was typed. */
export async function renameProject(name: string): Promise<NameRefusal | undefined> {
  const p = open;
  const st = editor().getState();
  if (!p) return { message: 'No project is open.' };
  try {
    await flushRegistry();
    const r = await client.renameProject(p.id, p.revision, name);
    p.revision = r.revision;
    p.name = r.name;
    await refreshProjects();
    st.toast(`Renamed the project to "${r.name}"`);
    return undefined;
  } catch (e) {
    const other = suggestedName(e);
    return { message: `Not renamed. ${said(e)}`, ...(other ? { suggestion: other } : {}) };
  }
}

/**
 * ADR-0066: the open project's protected parts become `parts` (the whole list), a person's own
 * change, not part of the draft. Answers the parts the draft does not hold, or why it was refused.
 */
export async function protectParts(parts: ProtectedPart[]): Promise<{ absent: ProtectedPart[] } | { refused: string }> {
  const p = open;
  if (!p) return { refused: 'No project is open.' };
  try {
    await flushRegistry();
    const r = await client.protectProject(p.id, p.revision, parts);
    p.revision = r.project.revision;
    projects.setState({ protected: r.project.protected ?? [] });
    return { absent: r.absent };
  } catch (e) {
    return { refused: `Not changed. ${said(e)}` };
  }
}

/** The open project's protected parts. */
export const useProtected = (): ProtectedPart[] => useProjects((r) => r.protected);

/** `name`, or the first free "<name> <n>" when a project in the list has it (the Registry's own rule, G17). */
function freeName(name: string): string {
  const key = projectNameKey;
  const used = new Set(projects.getState().items.map((p) => key(p.name)));
  if (!used.has(key(name))) return name.trim();
  const base = name.trim().replace(/\s+\d+$/u, '');
  let n = 2;
  while (used.has(key(`${base} ${String(n)}`))) n++; // ends: each pass skips one used name
  return `${base} ${String(n)}`;
}

/** The open project's name, as the person typed it (never its id or its harness name). */
export const useProjectName = (): string => useProjects((r) => r.items.find((p) => p.id === r.current)?.name ?? '');

/**
 * First load: import this browser's old storage once, read the projects (an empty Registry gets
 * the example), and read the project to open (`preferred`, else the one opened last, else the
 * first). Throws when the Registry can't be reached.
 */
export async function bootRegistry(o: { storage?: KeyStore | undefined; preferred?: string | null } = {}): Promise<{ loaded: Loaded; report: ImportReport; head: number }> {
  // read before anything else: a change after it is followed (followRegistry), and one before it is in what is read below
  const head = await client.eventsHead();
  const report = await importLegacy(client, o.storage, exampleDoc());
  await refreshProjects();
  if (!projects.getState().items.length) {
    // The example as the starter project: the Registry makes it once, and every tab that asks gets that one (G18).
    const d = exampleDoc();
    await client.starterProject(d.harness.name, d, 'Starting point');
    await refreshProjects();
  }
  const items = projects.getState().items;
  const want = [o.preferred, readText(KEYS.openProject)].find((x) => x && items.some((p) => p.id === x)) ?? items[0]!.id;
  const loaded = await readProject(want);
  projects.setState({ current: want });
  return { loaded, report, head };
}

/** Points the app at a read project (no write follows from it). */
function take(l: Loaded): void {
  working = undefined;
  if (projects.getState().editing) projects.setState({ editing: null });
  open = { id: l.id, revision: l.revision, name: l.name, basedOn: l.basedOn, branch: l.branch };
  serverDoc = l.doc;
  versions.getState().set(l.versions);
  versions.getState().setFrom({ n: l.basedOn, branch: l.branch });
  projects.setState({ current: l.id, protected: l.protected, ...(projects.getState().current === l.id ? {} : { proposals: [] }) });
  writeText(KEYS.openProject, l.id);
  void refreshProposals().catch(() => {});
}

function apply(l: Loaded): void {
  clearTimeout(timer);
  pending = false;
  applying = true;
  try {
    take(l);
    const st = editor().getState();
    st.replace(l.doc, true);
    if (l.draft) editor().setState({ draft: l.draft });
  } finally {
    applying = false;
  }
}

function enqueue(job: () => Promise<void>, what: string, retry: () => void): Promise<void> {
  const run = chain.then(job).catch((e: unknown) => failed(e, what, retry));
  chain = run;
  return run;
}

async function failed(e: unknown, what: string, retry: () => void): Promise<void> {
  const st = editor().getState();
  if (e instanceof RegistryError && e.code === 'not_found' && open && working && !e.message.startsWith('There is no live project')) {
    st.toast(`${what}: proposal ${working.name} was published or closed elsewhere, so this change is not kept in it.`, { label: 'Back to the draft', run: () => void leaveProposal() });
    return;
  }
  if (e instanceof RegistryError && e.code === 'conflict' && open && working) {
    const name = working.name;
    try {
      await showProposal(name);
      st.toast(`${what}: proposal ${name} changed somewhere else (an agent, another tab or person). It now shows what the Registry holds; your last change was not saved.`);
    } catch (again) {
      st.toast(`${what}: proposal ${name} changed somewhere else and could not be read again. ${said(again)}`, { label: 'Back to the draft', run: () => void leaveProposal() });
    }
    return;
  }
  if (e instanceof RegistryError && e.code === 'conflict' && open) {
    try {
      apply(await readProject(open.id));
      st.toast(`${what}: this project changed somewhere else (another tab, person or the assistant). It now shows the newest from the Registry; your last change was not saved.`);
    } catch (again) {
      st.toast(`${what}: this project changed somewhere else and could not be read again. ${said(again)}`, { label: 'Try again', run: () => void reopen() });
    }
    return;
  }
  // a refusal is the Registry's answer to this request as it stands: trying it again gets the same one
  if (e instanceof RegistryError && e.code === 'refused') return st.toast(`${what}. ${said(e)}`);
  st.toast(`${what}. ${said(e)}`, { label: 'Try again', run: retry });
}

async function reopen(): Promise<void> {
  if (open) apply(await readProject(open.id));
}

const newest = (): SavedVersion | undefined => versions.getState().list[0];

/** ADR-0069: record a set of trials as one result on version `n` of the open project (the person's click). */
export async function recordResult(body: Omit<Parameters<typeof client.recordResult>[0], 'project'>, key: string): Promise<void> {
  const p = open;
  if (!p) throw new Error('No project is open, so there is no version to record a result on.');
  await client.recordResult({ project: p.id, ...body }, key);
}

/**
 * P7-2 (ADR-0058): version `n`, whose kept plan is in a format this FlowBench cannot read, published
 * again as the next version, its workflow unchanged, with today's build. Waits for the writes
 * already sent; the draft is not touched. Rejects with the Registry's reason (it does not compile,
 * it runs as it is, a conflict, …): the caller says it where the person asked.
 */
export function republishVersion(n: number): Promise<SavedVersion> {
  const job = chain.then(async () => {
    const p = open;
    if (!p) throw new Error('No project is open, so there is no version to publish again.');
    const v = await client.republish(p.id, p.revision, n);
    p.revision += 1;
    const doc = versions.getState().list.find((x) => x.n === n)?.doc ?? (await readVersionDoc(p.id, v.version));
    const verdict = await verdictOf(p.id, v.version, v.runnable, v.runnable ? [] : (await client.getVersion(p.id, v.version)).problems);
    const saved: SavedVersion = { id: `${p.id}@v${v.version}`, n: v.version, at: Date.parse(v.publishedAt), note: v.note, hash: v.hash, doc, verdict, ...lineOf(v) };
    versions.getState().set([saved, ...versions.getState().list]);
    // the Registry moves a draft that holds this very document onto the new version (ADR-0065)
    if (!editor().getState().draft && p.basedOn === n) moveTo(p, v.version, branchOf(saved));
    void refreshProjects().catch(() => {});
    return saved;
  });
  // the next write waits for this one, whatever its answer
  chain = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

/** Autosave: the Registry's draft becomes what the editor shows. */
async function save(): Promise<void> {
  pending = false;
  const p = open;
  const doc = editor().getState().doc;
  if (!p || doc === serverDoc) return;
  if (working) {
    const w = working;
    const s = await client.saveProposal(p.id, w.name, w.revision, doc);
    w.revision = s.revision;
    serverDoc = doc;
    return;
  }
  const s = await client.saveDraft(p.id, p.revision, doc);
  p.revision = s.revision;
  serverDoc = doc;
}

const saveNow = () => void enqueue(save, 'Your change was not saved', saveNow);

/** Save version: the draft (with its bumped harness version) is published as the next version. */
async function publish(doc: WorkflowFile, note: string): Promise<void> {
  const p = open;
  if (!p) return;
  if (working) return publishWorking(p, working, doc, note);
  if (doc !== serverDoc) {
    const s = await client.saveDraft(p.id, p.revision, doc);
    p.revision = s.revision;
    serverDoc = doc;
  }
  const v = await client.publish(p.id, p.revision, note.slice(0, 2000));
  p.revision += 1;
  moveTo(p, v.version, v.branch ?? p.branch);
  // The verdict is the Registry's (the compiler judged it at publish), never worked out here.
  const verdict = await verdictOf(p.id, v.version, v.runnable, v.runnable ? [] : (await client.getVersion(p.id, v.version)).problems);
  versions.getState().set([{ id: `${p.id}@v${v.version}`, n: v.version, at: Date.parse(v.publishedAt), note: v.note, hash: v.hash, doc, verdict, ...lineOf(v) }, ...versions.getState().list]);
  // The number is the Registry's (another tab may have saved meanwhile): said only now that it is known.
  // A version saves even when it would not compile (it is kept as not runnable): say so plainly.
  const why = verdict.runnable ? undefined : verdict.problems[0]?.message;
  editor().getState().toast(v.runnable ? `Saved ${versionWord(v.version)}` : `Saved ${versionWord(v.version)}. It won't run yet${why ? `: ${why}` : '. Its problems are on the Versions page.'}`);
  void refreshProjects().catch(() => {});
}

/** Discard draft: the Registry's draft goes back to the version it started from, on its branch (ADR-0065). */
async function discard(): Promise<void> {
  const p = open;
  const doc = editor().getState().doc;
  const v = versionOf(versions.getState().list, p?.basedOn ?? 0) ?? newest();
  if (!p || !v || doc === serverDoc) return;
  // The editor shows exactly that version: reset (naming the branch when the draft started a new
  // one there); else (a layout kept with it) save that.
  const s = doc === v.doc ? await client.resetDraft(p.id, p.revision, v.n, p.branch === branchOf(v) ? undefined : p.branch) : await client.saveDraft(p.id, p.revision, doc);
  p.revision = s.revision;
  serverDoc = doc;
}

/* ───────── proposals (ADR-0067) ───────── */

/** Each list read takes a number: only the newest read's answer is shown, whatever order they come back in. */
let proposalReads = 0;

/** The open project's proposals, read again: the one saved last first. */
export async function refreshProposals(): Promise<void> {
  const id = open?.id;
  if (id === undefined) return;
  const mine = ++proposalReads;
  const items = await client.listProposals(id);
  if (mine !== proposalReads || open?.id !== id) return;
  projects.setState({ proposals: [...items].sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.proposal.localeCompare(b.proposal)) });
}

/** The open project's proposals. */
export const useProposals = (): ProposalSummary[] => useProjects((r) => r.proposals);

/** One proposal of the open project, with its document. */
export async function readProposal(name: string): Promise<{ summary: ProposalSummary; doc: WorkflowFile }> {
  const p = open;
  if (!p) throw new Error('No project is open.');
  const { doc, protected: _protected, ...summary } = await client.getProposal(p.id, name);
  return { summary, doc: fromDoc(doc) };
}

/**
 * A person publishes proposal `name` (read at `revision`) as the next version, and the Registry
 * closes it. The draft is not touched: it stays on the version it started from. Rejects with the
 * Registry's reason (the proposal or the project moved, its branch moved on, it holds its parent…).
 */
export function publishProposal(name: string, revision: number, note: string): Promise<SavedVersion> {
  const job = chain.then(async () => {
    const p = open;
    if (!p) throw new Error('No project is open, so there is no proposal to publish.');
    if (working?.name === name) throw new Error(`You are editing proposal ${name}: Save version publishes it.`);
    const v = await client.publishProposal(p.id, name, revision, p.revision, note.slice(0, 2000));
    p.revision += 1;
    const kept = await client.getVersion(p.id, v.version);
    const doc = fromDoc(kept.doc);
    const verdict = await verdictOf(p.id, v.version, v.runnable, kept.problems);
    const saved: SavedVersion = { id: `${p.id}@v${v.version}`, n: v.version, at: Date.parse(v.publishedAt), note: v.note, hash: v.hash, doc, verdict, ...lineOf(v) };
    versions.getState().set([saved, ...versions.getState().list]);
    proposalReads++; // a list read already out is older than this publish
    projects.setState({ proposals: projects.getState().proposals.filter((x) => x.proposal !== name) });
    void refreshProjects().catch(() => {});
    return saved;
  });
  chain = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

/**
 * A person closes proposal `name` (read at `revision`) without publishing it. Not on the write
 * chain: it names the proposal's revision, never the project's, which it leaves where it is.
 */
export async function closeProposal(name: string, revision: number): Promise<void> {
  const p = open;
  if (!p) throw new Error('No project is open.');
  if (working?.name === name) throw new Error(`You are editing proposal ${name}: go back to the draft first.`);
  await client.closeProposal(p.id, name, revision);
  proposalReads++;
  projects.setState({ proposals: projects.getState().proposals.filter((x) => x.proposal !== name) });
}

/* ───────── the editor on a proposal (ADR-0067) ───────── */

/** The editor shows proposal `name` as an open draft over the version it started from. */
async function showProposal(name: string): Promise<void> {
  const p = open;
  if (!p) throw new Error('No project is open.');
  const { doc: raw, ...pr } = await client.getProposal(p.id, name);
  if (open !== p) return;
  const doc = fromDoc(raw);
  const base = versionOf(versions.getState().list, pr.basedOn)?.doc ?? (await readVersionDoc(p.id, pr.basedOn));
  if (open !== p) return;
  clearTimeout(timer);
  pending = false;
  working = { name, revision: pr.revision, basedOn: pr.basedOn, branch: pr.branch, base };
  serverDoc = doc;
  applying = true;
  try {
    const st = editor().getState();
    st.replace(doc, true);
    editor().setState({ draft: { base, since: Date.parse(pr.savedAt) } });
  } finally {
    applying = false;
  }
  projects.setState({ editing: { proposal: name, basedOn: pr.basedOn, branch: pr.branch } });
}

/**
 * Work in proposal `name` in the editor: its changes autosave to it, Save version publishes it,
 * and "Back to the draft" leaves it as saved. Refused while the project's draft is open, so a
 * draft is never replaced. Resolves true when the editor shows it.
 */
export function editProposal(name: string): Promise<boolean> {
  let shown = false;
  const job = async (): Promise<void> => {
    if (working?.name === name) {
      shown = true;
      return;
    }
    if (editor().getState().draft && !working) {
      editor().getState().toast(`Proposal ${name} was not opened: the project's draft is open. Save or discard it first.`);
      return;
    }
    if (working && pending) {
      clearTimeout(timer);
      await save();
    }
    await showProposal(name);
    shown = working?.name === name;
  };
  const again = (): void => void editProposal(name);
  return enqueue(job, `Proposal ${name} could not be opened`, again).then(() => shown);
}

/**
 * Propose from version `n`: a new proposal `name` holding it, opened in the editor. A version
 * that is not its branch's newest starts a new branch of the same name (the Registry refuses a
 * proposal behind its branch's head, ADR-0067 §3).
 */
export async function proposeFrom(n: number, name: string): Promise<boolean> {
  const p = open;
  if (!p) throw new Error('No project is open.');
  const list = versions.getState().list;
  const v = versionOf(list, n);
  if (!v) throw new Error(`v${String(n)} is no longer kept.`);
  const head = list.filter((x) => branchOf(x) === branchOf(v))[0]?.n;
  await flushRegistry();
  await client.openProposal(p.id, name, n, head === n ? undefined : name);
  void refreshProposals().catch(() => {});
  return editProposal(name);
}

/** Leave the proposal as it was last saved (it stays open for later) and show the project's draft again. */
export function leaveProposal(keep?: WorkflowFile): Promise<void> {
  const job = async (): Promise<void> => {
    const p = open;
    const w = working;
    if (!p || !w) return;
    const doc = keep ?? editor().getState().doc;
    clearTimeout(timer);
    pending = false;
    let lost = false;
    try {
      if (doc !== serverDoc) {
        try {
          const s = await client.saveProposal(p.id, w.name, w.revision, doc);
          w.revision = s.revision;
          serverDoc = doc;
        } catch (e) {
          // published or closed meanwhile: there is nothing left to keep the change in
          if (!(e instanceof RegistryError && e.code === 'not_found')) throw e;
          lost = true;
        }
      }
      apply(await readProject(p.id));
    } catch (e) {
      // not left: the editor shows the proposal again, as it was before the close (also over a draft Edit opened meanwhile)
      if (working === w) {
        applying = true;
        try {
          const st = editor().getState();
          if (st.draft || !st.restoreDraft()) {
            st.replace(doc, true);
            editor().setState({ draft: { base: w.base, since: Date.now() } });
          }
        } finally {
          applying = false;
        }
        // what was not saved is saved again, to the proposal
        if (editor().getState().doc !== serverDoc) {
          pending = true;
          timer = setTimeout(saveNow, 300);
        }
      }
      throw e;
    }
    editor().getState().toast(lost ? `Back to the project's draft. Proposal ${w.name} was published or closed elsewhere, so your last change was not kept.` : `Back to the project's draft. Proposal ${w.name} is kept: publish or close it on the Versions page.`);
  };
  // Try again leaves with what the editor shows then (the proposal, perhaps changed since)
  return enqueue(job, 'The draft could not be shown again', () => void leaveProposal());
}

/** Save version in a proposal: it is published as the next version, and the editor goes back to the project's draft. */
async function publishWorking(p: NonNullable<typeof open>, w: NonNullable<typeof working>, doc: WorkflowFile, note: string): Promise<void> {
  if (doc !== serverDoc) {
    const s = await client.saveProposal(p.id, w.name, w.revision, doc);
    w.revision = s.revision;
    serverDoc = doc;
  }
  let v: Awaited<ReturnType<RegistryClient['publishProposal']>>;
  try {
    v = await client.publishProposal(p.id, w.name, w.revision, p.revision, note.slice(0, 2000));
  } catch (e) {
    // refused (its branch moved on, it holds its parent, the project moved, …): the editor goes on in the proposal as the Registry holds it
    await showProposal(w.name).catch(() => {});
    if (e instanceof RegistryError && (e.code === 'refused' || e.code === 'conflict')) {
      editor().getState().toast(`Proposal ${w.name} was not published. ${said(e)} Your changes are kept in it.`);
      return;
    }
    throw e;
  }
  p.revision += 1;
  apply(await readProject(p.id));
  const kept = versionOf(versions.getState().list, v.version);
  const why = kept && !kept.verdict.runnable ? kept.verdict.problems[0]?.message : undefined;
  editor().getState().toast(`Saved ${versionWord(v.version)} from proposal ${w.name}${v.runnable ? '' : `. It won't run yet${why ? `: ${why}` : ''}`}. Back to the project's draft.`);
  void refreshProjects().catch(() => {});
}

/** The proposal the editor shows was saved or closed elsewhere. */
function heardProposal(w: NonNullable<typeof working>, closed: boolean, revision: number): void {
  // after the writes this tab already sent, so its own save is known by then
  const job = async (): Promise<void> => {
    if (working !== w || (!closed && revision <= w.revision)) return;
    const st = editor().getState();
    const still = (run: () => void) => () => {
      if (working === w) run();
    };
    if (closed) {
      st.toast(`Proposal ${w.name} was published or closed elsewhere: a change made here now is not kept.`, { label: 'Back to the draft', run: still(() => void leaveProposal()) });
      return;
    }
    st.toast(`Proposal ${w.name} was changed elsewhere (an agent, another tab or person).`, { label: 'Show it', run: still(() => void enqueue(() => showProposal(w.name), 'The proposal could not be read again', () => {})) });
  };
  void enqueue(job, 'A change made elsewhere could not be shown', () => {});
}

/** Where a version came from, as the Registry answered it. */
const lineOf = (v: { parent?: number; branch?: string }): Pick<SavedVersion, 'parent' | 'branch'> => ({ ...(v.parent !== undefined ? { parent: v.parent } : {}), ...(v.branch !== undefined ? { branch: v.branch } : {}) });

/** The draft now stands on version `n` of `branch`. */
function moveTo(p: NonNullable<typeof open>, n: number, branch: string): void {
  p.basedOn = n;
  p.branch = branch;
  versions.getState().setFrom({ n, branch });
}

/**
 * Open as draft (ADR-0065): the Registry's draft starts from version `n` (on `branch`, or n's own),
 * the editor shows `n` with no draft open, then `then` opens the draft; its first change is saved in
 * the same job, so a Save version that follows names `n` as its parent.
 */
setDraftStarter((n, branch, then) => {
  const job = async (): Promise<void> => {
    const p = open;
    const v = versionOf(versions.getState().list, n);
    if (!p || !v) return;
    // the person opened a draft meanwhile (Edit): theirs is never replaced
    if (editor().getState().draft) return editor().getState().toast(`v${String(n)} was not opened: a draft is open. Save or discard it first.`);
    const s = await client.resetDraft(p.id, p.revision, n, branch);
    p.revision = s.revision;
    if (editor().getState().draft) {
      // Edit came while the reset was out: show what the Registry holds now, as a change from elsewhere would
      apply(await readProject(p.id));
      return editor().getState().toast(`The draft now starts from v${String(n)}. A draft was opened meanwhile, so it was not shown: open v${String(n)} again if you need it.`);
    }
    moveTo(p, n, s.branch ?? branch ?? branchOf(v));
    serverDoc = v.doc;
    applying = true;
    try {
      editor().getState().replace(v.doc, true);
    } finally {
      applying = false;
    }
    then();
    if (pending) {
      clearTimeout(timer);
      await save();
    }
  };
  const again = (): void => void enqueue(job, `v${String(n)} could not be opened as a draft`, again);
  again();
});

/**
 * Keeps the Registry in step with the editor from here on: `loaded` is what boot read. Returns the
 * unsubscribe.
 */
export function syncRegistry(store: StoreApi<EditorState>, loaded: Loaded, delay = 300): () => void {
  take(loaded);
  return store.subscribe((st, prev) => {
    if (applying || !open || (st.doc === prev.doc && st.draft === prev.draft && st.saves === prev.saves)) return;
    const was = prev.draft;
    if (was && !st.draft) {
      clearTimeout(timer);
      pending = false;
      // ADR-0067: closing the draft of a proposal leaves it as it stood before the close
      if (working && st.saves === prev.saves) return void leaveProposal(prev.doc);
    }
    // ADR-0067: a proposal is written only from its open draft (never a version shown on the way out)
    if (working && !st.draft && !(was && st.saves !== prev.saves)) return;
    if (was && !st.draft) {
      if (st.saves !== prev.saves) {
        const doc = st.doc;
        const note = changeSummary(was.base, doc);
        const again = () => void enqueue(() => publish(doc, note), 'Save version did not reach the Registry', again);
        return again();
      }
      if (st.doc === was.base) {
        const again = () => void enqueue(discard, 'Discard draft did not reach the Registry', again);
        return again();
      }
    }
    if (st.doc === serverDoc) return;
    clearTimeout(timer);
    pending = true;
    timer = setTimeout(saveNow, delay);
  });
}

/**
 * The Assistant's tools changed the Registry's draft (they act as the person, through the
 * Gateway): read it and show it on the canvas. Every change of one `turn` folds into one undo
 * step (`applyAgent`), and the doc shown is what the Registry holds, so autosave does not write
 * it back. Waits for writes already sent; a change of the person's still waiting is sent first (a
 * conflict re-reads, as always). Resolves true when the canvas changed.
 */
export async function showAssistantDraft(turn: string): Promise<boolean> {
  if (pending) {
    clearTimeout(timer);
    saveNow();
  }
  let shown = false;
  const job = async (): Promise<void> => {
    const p = open;
    if (!p || !editor().getState().draft) return;
    // ADR-0067: the Assistant writes the project's draft, not the proposal the editor shows
    if (working) return editor().getState().toast(`The assistant changed the project's draft. You are in proposal ${working.name}: go back to the draft to see it.`, { label: 'Back to the draft', run: () => void leaveProposal() });
    const d = await client.getDraft(p.id);
    const st = editor().getState();
    // Already shown as a change from elsewhere (the Registry's event came first): it is shown.
    if (d.revision === p.revision && shownElsewhere.has(d.revision) && st.doc === serverDoc) {
      shown = true;
      return;
    }
    // The draft closed meanwhile: nothing to show it in (a later save conflicts and re-reads).
    if (d.revision === p.revision || !st.draft || open !== p) return;
    const doc = fromDoc(d.doc);
    p.revision = d.revision;
    serverDoc = doc;
    applying = true;
    try {
      st.applyAgent(doc, turn);
    } finally {
      applying = false;
    }
    shown = editor().getState().doc === doc;
  };
  const again = (): void => void showAssistantDraft(turn);
  await enqueue(job, "The assistant's change could not be shown", again);
  return shown;
}

/** Revisions of the open project this tab showed as they came from elsewhere, while its draft was open. */
const shownElsewhere = new Set<number>();
/** The project list is being read again: one more read follows when another change came meanwhile. */
let listing: Promise<unknown> | undefined;
let listAgain = false;

/** The list again, once for any number of changes heard while one read is out. */
function relist(): void {
  if (listing) {
    listAgain = true;
    return;
  }
  listing = refreshProjects()
    .catch(() => undefined)
    .finally(() => {
      listing = undefined;
      if (listAgain) {
        listAgain = false;
        relist();
      }
    });
}

/**
 * Is project `id` in the Registry's list? A link can name a project made elsewhere a moment ago,
 * before this tab heard of it (its `registry` event may come late, or never while the stream is
 * down), so an id the list in memory lacks is not refused from it (FLOW-121): a list read already
 * out is waited for, and when the id is still missing the list is read once more, from now. At
 * most one read of its own per call, no loop (WEB25). Rejects when that read fails: the caller
 * says the list could not be read, never that the project is not there.
 */
export async function listed(id: string): Promise<boolean> {
  const has = (items: readonly ProjectMeta[]): boolean => items.some((p) => p.id === id);
  if (has(projects.getState().items)) return true;
  if (listing) {
    await listing;
    if (has(projects.getState().items)) return true;
  }
  return has(await refreshProjects());
}

/** Does this tab hold a change the Registry has not got yet? */
const unsaved = (): boolean => pending || editor().getState().doc !== serverDoc;

/**
 * Project `id` is at `revision` in the Registry. The list is read again when it is behind; the open
 * project is read again after the writes this tab already sent (its own saves are not news), and
 * shown, unless the person has unsaved edits: those are kept, and the tab offers Reload (the
 * revision they were made from is stale, so the Registry refuses them anyway, G12).
 */
function heard(id: string, revision: number): void {
  const listed = projects.getState().items.find((p) => p.id === id);
  if (listed === undefined || listed.revision < revision) relist();
  if (open?.id !== id) return;
  const job = async (): Promise<void> => {
    const p = open;
    if (p?.id !== id || revision <= p.revision) return;
    const st = editor().getState();
    if (unsaved() && !working) {
      st.toast('This project changed elsewhere (another tab, person or the assistant). Your unsaved change is still here.', { label: 'Reload', run: () => void reopen() });
      return;
    }
    if (working) {
      // the editor shows a proposal: the project's change is taken in, and shown once the person goes back to the draft
      const l = await readProject(id);
      if (open !== p || !working || l.revision <= p.revision) return;
      p.revision = l.revision;
      p.name = l.name;
      versions.getState().set(l.versions);
      projects.setState({ protected: l.protected });
      return;
    }
    const l = await readProject(id);
    if (open !== p || l.revision <= p.revision || unsaved()) return;
    // the open draft stays a draft: what changed is one undo step, as the Assistant's are
    if (st.draft && l.draft) {
      p.revision = l.revision;
      p.name = l.name;
      serverDoc = l.doc;
      versions.getState().set(l.versions);
      moveTo(p, l.basedOn, l.branch);
      projects.setState({ protected: l.protected });
      shownElsewhere.add(l.revision);
      applying = true;
      try {
        st.applyAgent(l.doc, `elsewhere:${String(l.revision)}`);
      } finally {
        applying = false;
      }
      return;
    }
    apply(l);
  };
  void enqueue(job, 'A change made elsewhere could not be shown', () => void reopen());
}

/**
 * Follows the Registry's changes on the live stream from `after` (its head when this tab read
 * the Registry), for as long as the tab lives. Returns the call that stops it.
 */
export function followRegistry(subscribe: Subscribe, after: number): () => void {
  return subscribe(REGISTRY_TOPIC, after, (f) => {
    if (f.kind !== 'event') return;
    // ADR-0055: a kind of event a newer Registry added still says something changed
    const e = readEvent(RegistryEvent, f.event);
    if (!e.ok) return;
    if (isSkipped(e.value)) {
      relist();
      if (open) heard(open.id, open.revision + 1);
      return;
    }
    // ADR-0067: a proposal's own change leaves the project and its draft as they were
    if (e.value.type === 'ProposalOpened' || e.value.type === 'ProposalSaved' || e.value.type === 'ProposalClosed') {
      if (open?.id === e.value.body.project) void refreshProposals().catch(() => {});
      const w = working;
      if (w && open?.id === e.value.body.project && e.value.body.proposal === w.name && e.value.type !== 'ProposalOpened') heardProposal(w, e.value.type === 'ProposalClosed', e.value.body.proposalRevision);
      return;
    }
    if (e.value.type === 'VersionPublished' && e.value.body.proposal !== undefined && open?.id === e.value.body.project) {
      void refreshProposals().catch(() => {});
      const w = working;
      if (w && e.value.body.proposal === w.name) heardProposal(w, true, 0);
    }
    // ADR-0064: a result is not a change to the design; only that project's results are read again
    if (e.value.type === 'ResultRecorded' || e.value.type === 'ResultWithdrawn') {
      resultsChanged(e.value.body.project);
      return;
    }
    heard(e.value.body.project, e.value.body.revision);
  });
}

/** Sends a change still waiting for its 300 ms and waits for every write sent. */
export async function flushRegistry(): Promise<void> {
  if (pending) {
    clearTimeout(timer);
    saveNow();
  }
  await chain;
}

/* ───────── projects ───────── */

/** The saved file of a project (the open one: what the editor saved, not a draft; another: its newest version). */
export function projectDoc(id: string): WorkflowFile | undefined {
  const r = projects.getState();
  if (id === r.current) {
    const st = editor().getState();
    return st.draft ? st.draft.base : st.doc;
  }
  return r.docs[id];
}

/** An empty project: a harness, an empty Library, one workflow people start (core's new-workflow
 *  shape: Trigger → End, handing on the request). */
export function blankProject(name: string): WorkflowFile {
  const slug = slugify(name, 'project');
  const doc: WorkflowFile = {
    format: 'flowbench.workflow/v1',
    harness: { name: slug, version: '0.1.0', description: '' },
    library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [] },
    workflows: [],
    root: 'main',
  };
  doc.workflows.push({ ...newWorkflow(doc, { id: 'main', name: 'Main', started: true, command: slug }), layout: newLayout() });
  return doc;
}

/**
 * Leaving a project keeps its open draft (authoring #25): the draft is the Registry's, so it is
 * saved before anything else opens, and it is there again when the project is opened next. Only
 * a draft that could not be saved holds the switch, so no change is ever left behind unsaved.
 */
async function keepDraft(): Promise<boolean> {
  await flushRegistry();
  const st = editor().getState();
  if (!st.draft || st.doc === serverDoc) return true;
  st.toast('The open draft could not be saved, so this project stays open. Try again in a moment.');
  return false;
}

/** Open another project at `route` (its home). Resolves true once it is open. */
export async function openProject(id: string, route: Route = { screen: 'home' }): Promise<boolean> {
  const r = projects.getState();
  if (id === r.current || !(await keepDraft())) return false;
  try {
    apply(await readProject(id));
  } catch (e) {
    editor().getState().toast(`That project could not be read. ${said(e)}`);
    return false;
  }
  editor().getState().navigate(route);
  return true;
}


/** Make a project with the name the person typed and open it; answers why when it was not made (the name field says it). */
export async function createTyped(name: string): Promise<NameRefusal | undefined> {
  let why: NameRefusal | undefined;
  const id = await createProject(name, blankProject(name), { onRefused: (w) => (why = w) });
  // Made but not opened (that is said on its own): nothing to say under the field.
  return id === undefined ? why : undefined;
}

/** How many names one free-name create tries before it gives up and says so (every loop bounded). */
export const FREE_NAME_TRIES = 10;

/**
 * Create a project and open it. Resolves with its id (undefined when it was not made). A name in
 * use (G17) is said, with the Registry's free one offered; with `freeName` (a name nobody typed:
 * the example, a file's name) that free one is taken at once. The open draft is kept (`keepDraft`).
 */
export async function createProject(name: string, doc: WorkflowFile = blankProject(name), o: { freeName?: boolean; tried?: number; onRefused?: (why: NameRefusal) => void } = {}): Promise<string | undefined> {
  if (!(await keepDraft())) {
    o.onRefused?.({ message: 'The project was not made: the open draft could not be saved. Try again in a moment.' });
    return undefined;
  }
  let id: string;
  try {
    id = await makeProject(o.freeName ? freeName(name) : name, doc);
    await refreshProjects();
  } catch (e) {
    const other = suggestedName(e);
    // Another tab took the name meanwhile: take the Registry's suggestion, still as a free name, so a
    // third tab taking that one too is answered the same way, up to FREE_NAME_TRIES names.
    const tried = (o.tried ?? 0) + 1;
    if (other && o.freeName && tried < FREE_NAME_TRIES) return createProject(other, doc, { ...o, tried });
    if (other && o.freeName) {
      editor().getState().toast(`The project was not made: ${String(FREE_NAME_TRIES)} free names in a row were taken by others meanwhile. Try again.`);
      return undefined;
    }
    // A typed name that was refused: said where it was typed (the name field), with the free one (QA P8-3).
    if (o.onRefused) {
      o.onRefused({ message: `The project was not made. ${said(e)}`, ...(other ? { suggestion: other } : {}) });
      return undefined;
    }
    // A name in use: say so, and offer the free one the Registry suggests (G17).
    if (other) editor().getState().toast(`The project was not made. ${said(e)}`, { label: `Use "${other}"`, run: () => void createProject(other, doc) });
    else editor().getState().toast(`The project was not made. ${said(e)}`);
    return undefined;
  }
  return (await openProject(id)) ? id : undefined;
}

/** Delete a project that is not open (the Registry retires it). */
export async function deleteProject(id: string): Promise<void> {
  const r = projects.getState();
  const st = editor().getState();
  if (id === r.current) return st.toast('Open another project before deleting this one.');
  const name = projectDoc(id)?.harness.name ?? r.items.find((p) => p.id === id)?.name ?? 'the project';
  try {
    const p = await client.getProject(id);
    await client.deleteProject(id, p.revision);
    await refreshProjects();
  } catch (e) {
    return st.toast(`${name} was not deleted. ${said(e)}`);
  }
  st.toast(`Deleted ${name} and its versions.`);
}

/** What a project holds, for its card. */
export function projectStats(doc: WorkflowFile | undefined): { workflows: number; library: number; description: string } {
  if (!doc) return { workflows: 0, library: 0, description: '' };
  const L = doc.library;
  return { workflows: doc.workflows.length, library: L.agents.length + L.skills.length + L.rules.length + L.artifacts.length + L.scripts.length, description: doc.harness.description };
}

export type { Slug };
