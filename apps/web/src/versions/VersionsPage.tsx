/**
 * The project's versions (round 2; Retool Releases, Figma version history, Vercel deployments):
 * `…/versions` lists every saved version as a timeline with its note, harness version and size of
 * change, and compares any two; `…/versions/<n>` shows one version as a visual diff (blocks added,
 * removed and changed drawn on each workflow's picture, then the fields), with "Open as draft".
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { useEditor } from '../store/editor';
import type { SavedVersion } from '../store/persist';
import { href, versionHref, workflowHref } from '../store/route';
import { cannotOpenAsDraft, openAsDraft, useVersions, versionBefore, versionOf } from '../store/versions';
import { Chip } from '../ui/Chip';
import { Icon, TypeIcon } from '../ui/Icon';
import { ENTITY, STEP } from '../ui/types';
import { ago, when } from '../home/bits';
import { MiniGraph } from '../home/MiniGraph';
import { blockSummary, diffDocs, type DocDiff, type Mark, type WorkflowDiff } from './diff';
import './versions.css';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MARK_WORD: Record<Mark, string> = { added: 'Added', removed: 'Removed', changed: 'Changed', same: 'Same' };

function OpenAsDraft({ n, small }: { n: number; small?: boolean }) {
  useEditor((s) => !!s.draft); // follows the lock
  useVersions();
  const why = cannotOpenAsDraft(n);
  return (
    <button type="button" className={`fb-btn${small ? ' is-small is-quiet' : ' is-small'}`} disabled={!!why} title={why ?? `Open v${n} as a draft on top of the latest version; Save version makes it the next one`} onClick={() => openAsDraft(n)}>
      <Icon name="edit" size={13} /> Open as draft
    </button>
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
  const rows = useMemo(
    () =>
      list.map((v) => {
        const prev = versionBefore(list, v.n);
        return { v, prev, diff: prev ? diffDocs(prev.doc, v.doc) : undefined };
      }),
    [list],
  );
  return (
    <div className="fb-page fb-vers">
      <header className="x-head">
        <p className="x-lead">Every Save version keeps the whole project: workflows, Library and settings.</p>
        {list.length > 1 ? <ComparePicker list={list} /> : null}
      </header>
      <ol className="fb-vlist">
        {rows.map(({ v, prev, diff }, i) => (
          <li key={v.id} className={i === 0 ? 'is-latest' : undefined}>
            <span className="x-rail" aria-hidden>
              <span className="x-dot" />
            </span>
            <a className="x-main" href={versionHref(v.n)}>
              <span className="x-top">
                <span className="x-vn">v{v.n}</span>
                {i === 0 ? <span className="x-tag">Latest</span> : null}
                <span className="x-note">{v.note}</span>
              </span>
              <span className="x-meta">
                <span title={when(v.at)}>{ago(v.at)}</span>
                <span>
                  harness <span className="x-mono">{v.doc.harness.version}</span>
                </span>
                {diff ? <span>{plural(diff.count, 'change')}</span> : null}
              </span>
              {diff ? <ChangeStrip diff={diff} /> : null}
            </a>
            <span className="x-acts">
              {prev ? (
                <a className="fb-btn is-small is-quiet" href={versionHref(v.n, prev.n)}>
                  Compare with v{prev.n}
                </a>
              ) : null}
              {i > 0 ? <OpenAsDraft n={v.n} small /> : null}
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
          <TypeIcon kind={{ entity: 'workflow' }} size={12} />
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
          <Icon name="library" size={12} /> Library <span className="fb-mark is-changed">~{diff.library.length}</span>
        </span>
      ) : null}
      {diff.settings.some((s) => s.field !== 'Harness version') ? (
        <span className="x-sc">
          <Icon name="settings" size={12} /> Settings
        </span>
      ) : null}
    </span>
  );
}

/* ───────── one version ───────── */

export function VersionPage({ n, vs }: { n: number; vs?: number | undefined }) {
  const list = useVersions();
  const v = versionOf(list, n);
  const base = vs !== undefined ? versionOf(list, vs) : v ? versionBefore(list, v.n) : undefined;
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
      <header className="x-head">
        <div className="x-vid">
          <span className="x-vbig">v{v.n}</span>
          <div>
            <h2>
              {v.note}
              {latest ? <span className="x-tag">Latest</span> : null}
            </h2>
            <p className="x-lead">
              Saved {when(v.at)} · harness <span className="x-mono">{v.doc.harness.version}</span>
              {base ? (
                <>
                  {' '}
                  · compared with <a href={versionHref(base.n)}>v{base.n}</a>
                  {diff ? ` · ${plural(diff.count, 'change')}` : ''}
                </>
              ) : (
                ' · the starting point'
              )}
            </p>
          </div>
        </div>
        <div className="x-hacts">
          {!latest ? <OpenAsDraft n={v.n} /> : null}
          {list.length > 1 ? <ComparePicker list={list} b={v.n} {...(base ? { a: base.n } : {})} /> : null}
        </div>
      </header>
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

function DiffView({ diff, doc }: { diff: DocDiff; doc: WorkflowFile }) {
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
                    <TypeIcon kind={{ entity: e.kind }} size={12} /> {e.name}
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
            <Icon name="arrow" size={11} />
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
                <TypeIcon kind={{ step: b.kind }} size={12} /> {b.name}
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
function Snapshot({ doc }: { doc: WorkflowFile }) {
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
