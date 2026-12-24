/**
 * The project's versions (round 3; Figma version history, Vercel deployments): `…/versions` lists
 * every saved version as a plain row (v2 · note · when, "latest" muted) with its change chips and
 * a per-row Compare; `…/versions/<n>` shows one version as a visual diff (blocks added, removed
 * and changed drawn on each workflow's picture, then the fields), with "Open as draft".
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import type { SavedVersion } from '../store/persist';
import { href, versionHref, workflowHref } from '../store/route';
import { branchOf, cannotOpenAsDraft, compareBase, openAsDraft, useDraftFrom, useVersions, versionOf, wontRun } from '../store/versions';
import { BranchName } from '@flowbench/contracts';
import { Chip } from '../ui/Chip';
import { Icon, TypeIcon } from '../ui/Icon';
import { PageHead } from '../ui/PageHead';
import { ENTITY, STEP } from '../ui/types';
import { ago, when } from '../home/bits';
import { MiniGraph } from '../home/MiniGraph';
import { blockSummary, diffDocs, type DocDiff, type Mark, type WorkflowDiff } from './diff';
import './versions.css';
import { asShown } from '../store/names';
import { InstallHarness } from './InstallHarness';
import { hasBuild, VersionResults } from './Results';
import { TrialSets } from './TrialSets';
import { Button } from '../ui/controls';
import { versionWord } from '../ui/stateWords';
import { proposeFrom, republishVersion, useProjects, useProposals } from '../store/projects';
import { ProposalList } from './Proposals';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MARK_WORD: Record<Mark, string> = { added: 'Added', removed: 'Removed', changed: 'Changed', same: 'Same' };

function OpenAsDraft({ n, small }: { n: number; small?: boolean }) {
  useEditor((s) => !!s.draft); // follows the lock
  useVersions();
  useDraftFrom();
  const why = cannotOpenAsDraft(n);
  return (
    <button type="button" className={`fb-btn${small ? ' is-small is-quiet' : ' is-small'}`} disabled={!!why} title={why ?? `Open v${n} as a draft on its branch; Save version makes the next version, from v${n}`} onClick={() => openAsDraft(n)}>
      <Icon name="edit" size={14} /> Open as draft
    </button>
  );
}

/** ADR-0065: start a new branch from version `n`: a name, then the draft opens there. */
function BranchFrom({ n, small }: { n: number; small?: boolean }) {
  useEditor((s) => !!s.draft);
  const list = useVersions();
  useDraftFrom();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const busy = editorHasDraft();
  const taken = list.some((v) => branchOf(v) === name);
  const shape = name === '' ? undefined : BranchName.safeParse(name).success ? undefined : 'Lower-case letters, digits, ".", "_" or "-", up to 40, starting with a letter or digit';
  const why = busy ? 'Save or discard the open draft first' : !versionOf(list, n) ? `v${n} is no longer kept` : undefined;
  if (!naming)
    return (
      <button type="button" className={`fb-btn${small ? ' is-small is-quiet' : ' is-small'}`} disabled={!!why} title={why ?? `Start a new branch from v${n}: its versions name v${n} as where they came from`} onClick={() => setNaming(true)}>
        <Icon name="branch" size={14} /> Branch from here
      </button>
    );
  const problem = shape ?? (taken ? `${name} is a branch already: Open as draft on its newest version continues it` : undefined);
  return (
    <form
      className="fb-vbranch"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name || problem || why) return;
        setNaming(false);
        openAsDraft(n, name);
      }}
    >
      <input className="fb-input" aria-label={`New branch from v${n}`} placeholder="Branch name" value={name} autoFocus onChange={(e) => setName(e.target.value.trim())} aria-invalid={!!problem} />
      <button type="submit" className="fb-btn is-small" disabled={!name || !!problem}>
        Start branch
      </button>
      <button type="button" className="fb-btn is-small is-quiet" onClick={() => setNaming(false)}>
        Cancel
      </button>
      {problem ? <span className="x-why">{problem}</span> : null}
    </form>
  );
}

const editorHasDraft = (): boolean => !!editor().getState().draft;

/**
 * ADR-0067: propose from version `n`: a named proposal beside the draft, opened in the editor. A
 * version that is not its branch's newest starts a new branch under the proposal's name.
 */
function ProposeFrom({ n, small }: { n: number; small?: boolean }) {
  useEditor((s) => !!s.draft);
  const list = useVersions();
  const open = useProposals();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [said, setSaid] = useState<string>();
  const v = versionOf(list, n);
  const head = v ? list.filter((x) => branchOf(x) === branchOf(v))[0]?.n === n : false;
  const inProposal = useProjects((r) => r.editing);
  const why = editorHasDraft() && !inProposal ? "Save or discard the project's draft first" : !v ? `v${n} is no longer kept` : undefined;
  if (!naming)
    return (
      <button type="button" className={`fb-btn${small ? ' is-small is-quiet' : ' is-small'}`} disabled={!!why} title={why ?? `Propose a change from v${n}, beside the draft: it is published on its own, by a person`} onClick={() => setNaming(true)}>
        <Icon name="add" size={14} /> Propose from here
      </button>
    );
  const shape = name === '' ? undefined : BranchName.safeParse(name).success ? undefined : 'Lower-case letters, digits, ".", "_" or "-", up to 40, starting with a letter or digit';
  const taken = open.some((p) => p.proposal === name) ? `${name} is an open proposal already` : !head && list.some((x) => branchOf(x) === name) ? `${name} is a branch already: propose from its newest version` : undefined;
  const problem = shape ?? taken;
  return (
    <form
      className="fb-vbranch"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name || problem || why) return;
        setSaid(undefined);
        proposeFrom(n, name).then(
          (shown) => {
            if (shown) location.hash = href({ screen: 'workflow' });
          },
          (err: unknown) => setSaid(err instanceof Error ? err.message : String(err)),
        );
      }}
    >
      <input className="fb-input" aria-label={`New proposal from v${n}`} placeholder="Proposal name" value={name} autoFocus onChange={(e) => setName(e.target.value.trim())} aria-invalid={!!problem} />
      <button type="submit" className="fb-btn is-small" disabled={!name || !!problem}>
        Propose
      </button>
      <button type="button" className="fb-btn is-small is-quiet" onClick={() => setNaming(false)}>
        Cancel
      </button>
      {problem || said ? <span className="x-why">{problem ?? said}</span> : !head && name ? <span className="x-why">v{n} is not the newest on {branchOf(v!)}, so it starts the branch {name}</span> : null}
    </form>
  );
}

/** Where a version came from (ADR-0065): its branch when the project has more than one, and its parent when that is not the version before it. */
function Lineage({ v, branches }: { v: SavedVersion; branches: number }) {
  const off = v.parent !== undefined && v.parent !== v.n - 1;
  if (branches < 2 && !off) return null;
  return (
    <span className="x-line" data-label>
      {branches > 1 ? <span className="x-branch">{branchOf(v)}</span> : null}
      {off ? <span className="x-from">from v{v.parent}</span> : null}
    </span>
  );
}

/** Pick two versions and compare them (pick, never type). */
function ComparePicker({ list, a, b }: { list: SavedVersion[]; a?: number; b?: number }) {
  const [x, setX] = useState<number>(b ?? list[0]?.n ?? 1);
  const [y, setY] = useState<number>(a ?? list[1]?.n ?? list[0]?.n ?? 1);
  const opt = (v: SavedVersion) => (
    <option key={v.id} value={v.n}>
      v{v.n}
      {v === list[0] ? ' · latest' : ''}
    </option>
  );
  return (
    <form
      className="fb-vcmp"
      onSubmit={(e) => {
        e.preventDefault();
        location.hash = versionHref(x, y);
      }}
    >
      <span className="x-l">Compare</span>
      <select className="fb-input" aria-label="Version" value={x} onChange={(e) => setX(Number(e.target.value))}>
        {list.map(opt)}
      </select>
      <span className="x-l">with</span>
      <select className="fb-input" aria-label="Compared with" value={y} onChange={(e) => setY(Number(e.target.value))}>
        {list.map(opt)}
      </select>
      <button type="submit" className="fb-btn is-small" disabled={x === y}>
        Compare
      </button>
    </form>
  );
}

export function VersionsPage() {
  const list = useVersions();
  const from = useDraftFrom();
  const branches = useMemo(() => new Set(list.map(branchOf)).size, [list]);
  const rows = useMemo(
    () =>
      list.map((v) => {
        // ADR-0065: each version against the one it came from
        const prev = compareBase(list, v)?.v;
        return { v, prev, diff: prev ? diffDocs(prev.doc, v.doc) : undefined };
      }),
    [list],
  );
  return (
    <div className="fb-page fb-vers">
      <ProposalList />
      <ol className="fb-vlist">
        {rows.map(({ v, prev, diff }, i) => (
          <li key={v.id}>
            <a className="x-main" href={versionHref(v.n)}>
              <span className="x-top">
                <span className="x-vn">v{v.n}</span>
                <span className="x-note">{v.note}</span>
                <span className="x-when" title={when(v.at)}>
                  {ago(v.at)}
                </span>
                {i === 0 && rows.length > 1 ? <span className="x-when">latest</span> : null}
                <Lineage v={v} branches={branches} />
                <VerdictNote v={v} />
                <BuildNote v={v} />
              </span>
              {diff ? <ChangeStrip diff={diff} /> : null}
            </a>
            <span className="x-acts">
              {prev ? (
                <a className="fb-btn is-small is-quiet" href={versionHref(v.n, prev.n)}>
                  Compare with v{prev.n}
                </a>
              ) : null}
              {v.n !== (from?.n ?? list[0]?.n) ? <OpenAsDraft n={v.n} small /> : null}
              <BranchFrom n={v.n} small />
              <ProposeFrom n={v.n} small />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One row's change at a glance: a tile per changed workflow (and Library, settings) with its marks. */
function ChangeStrip({ diff }: { diff: DocDiff }) {
  const ws = diff.workflows.filter((w) => w.mark !== 'same');
  if (!ws.length && !diff.library.length && !diff.settings.filter((s) => s.field !== 'Harness version').length) return null;
  const n = (w: WorkflowDiff, m: Mark) => w.blocks.filter((b) => b.mark === m).length;
  return (
    <span className="x-strip">
      {ws.map((w) => (
        <span key={w.id} className="x-sc">
          <TypeIcon kind={{ entity: 'workflow' }} size={14} />
          {w.name}
          {w.mark === 'added' || w.mark === 'removed' ? (
            <span className={`fb-mark is-${w.mark}`}>{MARK_WORD[w.mark].toLowerCase()}</span>
          ) : (
            <>
              {n(w, 'added') ? <span className="fb-mark is-added">+{n(w, 'added')}</span> : null}
              {n(w, 'removed') ? <span className="fb-mark is-removed">−{n(w, 'removed')}</span> : null}
              {n(w, 'changed') ? <span className="fb-mark is-changed">~{n(w, 'changed')}</span> : null}
            </>
          )}
        </span>
      ))}
      {diff.library.length ? (
        <span className="x-sc">
          <Icon name="library" size={14} /> Library <span className="fb-mark is-changed">~{diff.library.length}</span>
        </span>
      ) : null}
      {diff.settings.some((s) => s.field !== 'Harness version') ? (
        <span className="x-sc">
          <Icon name="settings" size={14} /> Settings
        </span>
      ) : null}
    </span>
  );
}

/**
 * ADR-0058: a version whose build the one-time upgrade recorded says so, and one that must be
 * published again to run says that. `full`: the sentence on the version's own page.
 */
export function BuildNote({ v, full = false }: { v: SavedVersion; full?: boolean }) {
  // a build the sweep recorded; one it could not build says so in VerdictNote, the one rule for versions that cannot run
  if (v.rebuilt === undefined || !v.verdict.runnable) return null;
  const said = `Build recorded on ${v.rebuilt.compiler} at upgrade, ${when(v.rebuilt.at)}`;
  return full ? (
    <p className="fb-buildnote" role="note">
      {said}. It was published before builds were kept; runs of it dress this build.
    </p>
  ) : (
    <span className="fb-buildnote" title={said}>
      Build recorded at upgrade
    </span>
  );
}

/**
 * A version that cannot run says why, in the Registry's words (QA P13-1 follow-up). One rule for
 * every such version, whether it never compiled or the Registry found it cannot run as it is kept
 * (ADR-0058, `republish`): on its page, a note with every problem the Registry keeps; on its row, a
 * "Won't run" mark with the reason as its tooltip. The way on follows the reason (P7-2): a version
 * whose kept plan this FlowBench cannot read, and that compiles today, is published again as the
 * next version; any other is fixed in a draft.
 */
export function VerdictNote({ v, full = false }: { v: SavedVersion; full?: boolean }) {
  const next = (useVersions()[0]?.n ?? v.n) + 1;
  const [again, setAgain] = useState<{ busy: boolean; said?: string }>({ busy: false });
  const why = wontRun(v.n, v.verdict);
  if (why === undefined || v.verdict.runnable) return null;
  if (!full)
    return (
      <span className="fb-buildnote is-republish" data-verdict="not-runnable" title={why}>
        <Icon name="error" size={14} /> Won't run
      </span>
    );
  const rest = v.verdict.problems.slice(1);
  return (
    <div className="fb-buildnote is-republish" role="note" data-verdict="not-runnable">
      <p>
        <Icon name="error" size={14} /> {why}
      </p>
      {v.republish === 'does-not-compile' ? <p>It cannot run as it is kept, and today's compiler cannot build it.</p> : null}
      {rest.length ? (
        <ul>
          {rest.map((p, i) => (
            <li key={i}>{p.message}</li>
          ))}
        </ul>
      ) : null}
      {v.republish === 'plan-unreadable' ? (
        <div className="x-again" data-republish>
          <p>Its workflow compiles today: publishing it again keeps the workflow as it is and builds it with today's compiler.</p>
          <Button
            size="md"
            disabled={again.busy}
            onClick={() => {
              setAgain({ busy: true });
              republishVersion(v.n).then(
                (n) => setAgain({ busy: false, said: `Saved ${versionWord(n.n)}.` }),
                (e: unknown) => setAgain({ busy: false, said: e instanceof Error ? e.message : `${versionWord(v.n)} was not published again.` }),
              );
            }}
          >
            {again.busy ? 'Publishing…' : `Publish again as ${versionWord(next)}`}
          </Button>
          {again.said !== undefined ? <p role="status">{again.said}</p> : null}
        </div>
      ) : (
        <p>Fix it in a draft and save a new version: the same document fails the same way.</p>
      )}
    </div>
  );
}

/* ───────── one version ───────── */

export function VersionPage({ n, vs }: { n: number; vs?: number | undefined }) {
  const list = useVersions();
  const [installing, setInstalling] = useState(false);
  const v = versionOf(list, n);
  const from = useDraftFrom();
  // ADR-0065: by default, the version it came from; one whose parent was not recorded, the version before it
  const auto = v && vs === undefined ? compareBase(list, v) : undefined;
  const base = vs !== undefined ? versionOf(list, vs) : auto?.v;
  const diff = useMemo(() => (v && base ? diffDocs(base.doc, v.doc) : undefined), [v, base]);
  if (!v)
    return (
      <div className="fb-page fb-vers">
        <p>
          v{n} is not kept. <a href={href({ screen: 'versions' })}>See the versions</a>
        </p>
      </div>
    );
  const latest = list[0]?.n === v.n;
  return (
    <div className="fb-page fb-vers fb-ver">
      <PageHead
        line={
          <>
            {v.note} · {when(v.at)}
            {latest && list.length > 1 ? ' · latest' : ''}
            {new Set(list.map(branchOf)).size > 1 ? ` · on ${branchOf(v)}` : ''}
            {base ? (
              <>
                {' '}
                · compared with <a href={versionHref(base.n)}>v{base.n}</a>
                {auto ? (auto.parent ? ', where it came from' : ', the version before, not its parent') : ''}
              </>
            ) : null}
          </>
        }
        actions={
          <>
            {list.length > 1 ? <ComparePicker list={list} b={v.n} {...(base ? { a: base.n } : {})} /> : null}
            {v.n !== (from?.n ?? list[0]?.n) ? <OpenAsDraft n={v.n} /> : null}
            <BranchFrom n={v.n} />
            <ProposeFrom n={v.n} />
            <button type="button" className="fb-btn is-small is-quiet" aria-expanded={installing} title="Put this version's harness on its own branch of a repository, for Claude Code used directly" onClick={() => setInstalling((x) => !x)}>
              <Icon name="branch" size={14} /> Install harness
            </button>
          </>
        }
      />
      <VerdictNote v={v} full />
      <BuildNote v={v} full />
      {installing ? <InstallHarness n={v.n} onClose={() => setInstalling(false)} /> : null}
      <VersionResults n={v.n} runs={hasBuild(v)} was={base?.n} wasRuns={base ? hasBuild(base) : false} />
      <TrialSets n={v.n} workflow={v.doc.workflows.find((w) => w.id === v.doc.root)?.name ?? v.doc.harness.name} />
      {diff ? <DiffView diff={diff} doc={v.doc} /> : <Snapshot doc={v.doc} />}
    </div>
  );
}

function Legend() {
  return (
    <span className="fb-vleg" data-label>
      {(['added', 'changed', 'removed'] as const).map((m) => (
        <span key={m} className={`fb-mark is-${m}`}>
          {MARK_WORD[m]}
        </span>
      ))}
    </span>
  );
}

export function DiffView({ diff, doc }: { diff: DocDiff; doc: WorkflowFile }) {
  const changed = diff.workflows.filter((w) => w.mark !== 'same');
  const same = diff.workflows.filter((w) => w.mark === 'same');
  const settings = diff.settings;
  if (!diff.count && !settings.length) return <p className="x-lead">Nothing changed but the layout.</p>;
  return (
    <div className="x-diff">
      {changed.length ? (
        <section aria-labelledby="h-dwf">
          <div className="x-sh">
            <h3 id="h-dwf">Workflows</h3>
            <Legend />
          </div>
          {changed.map((w) => (
            <WorkflowChange key={w.id} w={w} exists={doc.workflows.some((x) => x.id === w.id)} />
          ))}
          {same.length ? <p className="x-lead">Unchanged: {same.map((w) => w.name).join(', ')}</p> : null}
        </section>
      ) : null}
      {diff.library.length ? (
        <section aria-labelledby="h-dlib">
          <div className="x-sh">
            <h3 id="h-dlib">Library</h3>
          </div>
          <ul className="fb-dlist">
            {diff.library.map((e) => (
              <li key={`${e.kind}:${e.name}`}>
                <span className={`fb-mark is-${e.mark}`}>{MARK_WORD[e.mark]}</span>
                {e.mark === 'removed' ? (
                  <span className="x-gone">
                    <TypeIcon kind={{ entity: e.kind }} size={14} /> {e.name}
                  </span>
                ) : (
                  <Chip kind={e.kind} name={e.name} />
                )}
                <span className="x-kind">{ENTITY[e.kind].word}</span>
                <Fields fields={e.fields} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {settings.length ? (
        <section aria-labelledby="h-dset">
          <div className="x-sh">
            <h3 id="h-dset">Settings</h3>
          </div>
          <Fields fields={settings} />
        </section>
      ) : null}
    </div>
  );
}

function Fields({ fields }: { fields: Array<{ field: string; from: string; to: string }> }) {
  if (!fields.length) return null;
  return (
    <dl className="fb-fields">
      {fields.map((f) => (
        <div key={f.field}>
          <dt>{f.field}</dt>
          <dd>
            <del>{f.from}</del>
            <Icon name="arrow" size={14} />
            <ins>{f.to}</ins>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WorkflowChange({ w, exists }: { w: WorkflowDiff; exists: boolean }) {
  const marks = useMemo(() => ({ steps: new Map<Slug, Mark>(w.blocks.map((b) => [b.id, b.mark])), wires: w.wires }), [w]);
  const touched = w.blocks.filter((b) => b.mark !== 'same');
  const title = (
    <>
      <TypeIcon kind={{ entity: 'workflow' }} size={14} />
      <span className="x-name">{w.name}</span>
    </>
  );
  return (
    <article className={`fb-wchange is-${w.mark}`}>
      <header>
        {exists ? <a href={workflowHref(w.id)}>{title}</a> : <span>{title}</span>}
        {w.mark === 'added' || w.mark === 'removed' ? <span className={`fb-mark is-${w.mark}`}>{MARK_WORD[w.mark]}</span> : <span className="x-sum">{blockSummary(w)}</span>}
        {w.renamed ? (
          <span className="x-sum">
            was <del>{w.renamed.from}</del>
          </span>
        ) : null}
      </header>
      <div className="x-pic">
        <MiniGraph workflow={w.merged} width={760} height={150} labels marks={w.mark === 'changed' ? marks : undefined} label={`${w.name}: ${blockSummary(w) || MARK_WORD[w.mark]}`} />
      </div>
      {w.mark === 'changed' && touched.length ? (
        <ul className="fb-dlist">
          {touched.map((b) => (
            <li key={b.id}>
              <span className={`fb-mark is-${b.mark}`}>{MARK_WORD[b.mark]}</span>
              <span className={`x-block${b.mark === 'removed' ? ' x-gone' : ''}`}>
                <TypeIcon kind={{ step: b.kind }} size={14} /> {b.name}
              </span>
              <span className="x-kind">{STEP[b.kind].word}</span>
              <Fields fields={b.fields} />
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

/** The first version: what it held, as pictures. */
function Snapshot({ doc: raw }: { doc: WorkflowFile }) {
  const doc = asShown(raw);
  return (
    <div className="x-diff">
      <section>
        <div className="x-sh">
          <h3>What it held</h3>
        </div>
        {doc.workflows.map((w) => (
          <article key={w.id} className="fb-wchange">
            <header>
              <TypeIcon kind={{ entity: 'workflow' }} size={14} />
              <span className="x-name">{w.name}</span>
              <span className="x-sum">{plural(w.steps.length, 'block')}</span>
            </header>
            <div className="x-pic">
              <MiniGraph workflow={w} width={760} height={120} labels />
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
