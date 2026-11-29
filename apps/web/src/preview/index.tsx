/**
 * Compile preview (docs/03 §3.4), Terraform-plan style: one summary line, then the file tree with
 * + ~ − per file, a read-only file view with a per-line origin gutter, and block ⇄ file marks both
 * ways (pick a block in the strip → its files get a dot and its lines a mark; a file's "Came from"
 * row leads back to the blocks and entities behind it).
 */
import type { Diagnostic, FileEntry, Origin, Slug, WorkflowFile } from '@flowbench/schema';
import { OWNER_TITLE, TARGET_NAME, degrades, targetIds, type TargetId } from '../targets/targets';
import { TargetToggles } from '../targets/TargetToggles';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MountProps } from '../shell/mounts';
import { editor, useEditor } from '../store/editor';
import { useVersions } from '../store/versions';
import { href } from '../store/route';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Segmented } from '../ui/controls';
import { STEP } from '../ui/types';
import { ProblemList } from '../validate/ProblemList';
import { download, zipName, zipTree } from '../export/zip';
import {
  POLICY_WORD,
  compileDoc,
  diffTrees,
  displayTree,
  filesOfStep,
  lineDiff,
  originIsStep,
  sourceKey as keyOf,
  shortHash,
  viewOrigin,
  type DiffLine,
  type OriginView,
  type TreeDir,
  type TreeFile,
} from './compile';
import './preview.css';

type Sel = { workflow: Slug; step: Slug } | null;

export function CompilePreview({ doc, diagnostics, hasErrors, workflow, selection }: MountProps) {
  if (hasErrors) return <Refusal items={diagnostics.filter((d) => d.level === 'error')} />;
  return <Preview doc={doc} workflow={workflow} selection={selection} />;
}

function Refusal({ items }: { items: MountProps['diagnostics'] }) {
  return (
    <div className="fb-cp is-refused" data-mount="compile">
      <div className="x-refuse">
        <div className="x-big" aria-hidden>
          ✗
        </div>
        <h2>Nothing compiles while there are errors</h2>
        <p className="fb-note">
          Fix {items.length === 1 ? 'this error' : `these ${items.length} errors`} and the preview appears here.
        </p>
        <ProblemList items={items} />
      </div>
    </div>
  );
}

function Preview({ doc, workflow, selection }: Pick<MountProps, 'doc' | 'workflow' | 'selection'>) {
  const result = compileDoc(doc);
  const tree = result.tree!;
  // Compared with a version: while editing, the saved one the draft sits on (what this draft
  // changes); otherwise the one before the latest (what the last Update changed).
  const draftBase = useEditor((s) => s.draft?.base);
  const list = useVersions();
  const against = draftBase ? { n: list[0]?.n, doc: draftBase } : list[1] ? { n: list[1].n, doc: list[1].doc } : undefined;
  const [compare, setCompare] = useState<'last' | 'none'>('last');
  const baseline = useMemo(() => (against ? compileDoc(against.doc).tree : undefined), [against?.doc]);
  const before = compare === 'last' ? baseline : undefined;
  const diff = useMemo(() => diffTrees(before, tree), [before, tree]);
  const shown = useMemo(() => displayTree(tree, diff, before), [tree, diff, before]);

  const [sel, setSel] = useState<Sel>(selection?.kind === 'step' ? { workflow, step: selection.id } : null);
  const touched = useMemo(() => filesOfStep(tree, sel), [tree, sel]);
  const [open, setOpen] = useState<string>(() => firstFile(tree.files, touched));
  useEffect(() => {
    if (sel && touched.size) setOpen(firstFile(tree.files, touched));
  }, [sel]); // only when the block changes
  const file = shown.files.find((f) => f.path === open) ?? shown.files[0]!;
  const ids = targetIds(doc);
  const multi = ids.length > 1 || ids[0] !== 'claude';
  const [view, setView] = useState<'all' | TargetId>('all');
  const seen = view !== 'all' && !ids.includes(view) ? 'all' : view;
  const deg = useMemo(() => degrades(doc, ids), [doc, ids.join(',')]);
  const groups = shown.groups.filter((g) => seen === 'all' || g.owner === 'shared' || g.owner === seen);

  return (
    <div className="fb-cp" data-mount="compile" data-hash={tree.hash}>
      <Summary doc={doc} hash={tree.hash} diff={diff} baseHash={before?.hash} baseWord={against?.n ? `v${against.n}` : 'the saved version'} drafting={!!draftBase} compare={compare} setCompare={setCompare} hasBaseline={!!baseline} onZip={() => download(zipTree(tree), zipName(doc.harness.name, doc.harness.version))} />
      <BlockStrip doc={doc} sel={sel} setSel={setSel} touched={touched.size} />
      {multi ? <Degrades deg={deg} view={seen} /> : null}
      <div className="x-main">
        <aside className="x-tree" aria-label="Files">
          <div className="x-tpick">
            <span className="x-l">Targets</span>
            <TargetToggles doc={doc} compact />
          </div>
          {multi ? (
            <div className="x-tswitch">
              <Segmented<'all' | TargetId>
                small
                label="Show files for"
                value={seen}
                onChange={setView}
                options={[{ value: 'all', label: 'All', title: 'Every target, shared files once' }, ...ids.map((id) => ({ value: id, label: TARGET_NAME[id], title: `Shared files and ${TARGET_NAME[id]}'s own` }))]}
              />
            </div>
          ) : null}
          {multi ? (
            groups.map((g) => (
              <TreeSection key={g.owner} title={OWNER_TITLE(g.owner)} hint={g.owner === 'shared' ? 'Used by every target: written once' : `Only ${OWNER_TITLE(g.owner)} reads these`} dir={g.dir} open={open} setOpen={setOpen} touched={touched} defaultOpen />
            ))
          ) : (
            <TreeSection title="In your repo" hint="Where each file lands when you dress a repo" dir={shown.repo} open={open} setOpen={setOpen} touched={touched} defaultOpen />
          )}
          <TreeSection title="Stays in the harness" hint="Installer, source and lock: not copied into the repo" dir={shown.harness} open={open} setOpen={setOpen} touched={touched} />
        </aside>
        <FileView key={file.path} doc={doc} file={file} before={before?.files.find((f) => f.path === file.path)?.content ?? file.before} sel={sel} />
      </div>
    </div>
  );
}

function firstFile(files: FileEntry[], touched: Set<string>): string {
  const t = files.find((f) => touched.has(f.path) && f.target?.includes('/jobs/')) ?? files.find((f) => touched.has(f.path) && !!f.target);
  return (t ?? files.find((f) => f.target?.startsWith('.claude/agents/')) ?? files[0]!).path;
}

/* ───────── summary line ───────── */

function Summary(props: {
  doc: WorkflowFile;
  hash: string;
  diff: ReturnType<typeof diffTrees>;
  baseHash?: string;
  baseWord: string;
  drafting: boolean;
  compare: 'last' | 'none';
  setCompare: (v: 'last' | 'none') => void;
  hasBaseline: boolean;
  onZip: () => void;
}) {
  const { doc, hash, diff, baseHash } = props;
  const [copied, setCopied] = useState(false);
  const s = diff.summary;
  return (
    <div className="x-bar">
      <div className="x-id">
        <span className="x-name">{doc.harness.name}</span>
        <span className="x-ver">v{doc.harness.version}</span>
        <span className="x-from">{props.drafting ? 'compiled from the draft' : 'compiled from the saved version'}</span>
        <button
          type="button"
          className="fb-token x-hash"
          title={`Tree hash ${hash}. Click to copy. The zip and a dressed repo carry this exact hash.`}
          onClick={() => {
            void navigator.clipboard?.writeText(hash).then(() => setCopied(true));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <span aria-hidden>#</span>
          {shortHash(hash)}
          {copied ? <span className="x-ok">copied</span> : null}
        </button>
      </div>
      <div className="x-sum" aria-label="Changes">
        <Count mark="+" n={s.added} word="new" />
        <Count mark="~" n={s.changed} word="changed" />
        <Count mark="-" n={s.removed} word="removed" />
        <span className="x-vs" title={baseHash ? `Compared with what ${props.baseWord} compiles to (${shortHash(baseHash)})` : 'Nothing to compare with: every file is new'}>
          {baseHash ? <>vs {props.baseWord}</> : props.compare === 'last' ? 'first version: nothing to compare with' : null}
        </span>
        {props.hasBaseline ? (
          <Segmented
            small
            label="Compare with"
            value={props.compare}
            onChange={props.setCompare}
            options={[
              { value: 'last', label: props.baseWord, title: props.drafting ? `What this draft changes from ${props.baseWord}` : `What the last Update changed from ${props.baseWord}` },
              { value: 'none', label: 'Empty', title: 'Markers against nothing: every file is new' },
            ]}
          />
        ) : null}
      </div>
      <div className="x-acts">
        <Button small kind="ghost" onClick={props.onZip} title="The harness as a .zip: these exact files, this hash">
          ↧ Download .zip
        </Button>
      </div>
    </div>
  );
}

const MARK_CLASS = { '+': 'is-add', '~': 'is-chg', '-': 'is-rem', '': '' } as const;
function Count({ mark, n, word }: { mark: '+' | '~' | '-'; n: number; word: string }) {
  return (
    <span className={`x-count ${MARK_CLASS[mark]}${n ? '' : ' is-zero'}`}>
      <b aria-hidden>{mark === '-' ? '−' : mark}</b>
      {n} {word}
    </span>
  );
}

/* ───────── block strip (block → files) ───────── */

function BlockStrip({ doc, sel, setSel, touched }: { doc: WorkflowFile; sel: Sel; setSel: (s: Sel) => void; touched: number }) {
  const wfs = [doc.workflows.find((w) => w.id === doc.root)!, ...doc.workflows.filter((w) => w.id !== doc.root)].filter(Boolean);
  const selStep = sel && doc.workflows.find((w) => w.id === sel.workflow)?.steps.find((s) => s.id === sel.step);
  return (
    <details className="x-blocks" open={!!sel}>
      <summary>
        <span className="x-caret" aria-hidden>
          ▸
        </span>
        <span className="x-l">Blocks</span>
        {selStep ? (
          <span className="x-selnote">
            <span className="x-dot" aria-hidden>
              ●
            </span>
            {selStep.name} wrote {touched} file{touched === 1 ? '' : 's'}
            <button type="button" className="fb-btn is-quiet is-small" onClick={(e) => (e.preventDefault(), setSel(null))}>
              Clear
            </button>
          </span>
        ) : (
          <span className="x-hint">Pick a block to mark the files and lines it wrote</span>
        )}
      </summary>
      <div className="x-rows">
        {wfs.map((w) => (
          <div key={w.id} className="x-row">
            <span className="x-wf" title={`Workflow ${w.name}`}>
              <span aria-hidden>{w.id === doc.root ? '▶' : '⧉'}</span>
              {w.name}
            </span>
            <div className="x-steps">
              {w.steps.map((s, i) => {
                const on = sel?.workflow === w.id && sel.step === s.id;
                return (
                  <span key={s.id} className="x-st">
                    {i ? (
                      <span className="x-arrow" aria-hidden>
                        ›
                      </span>
                    ) : null}
                    <button type="button" className={`fb-chip t-step${on ? ' is-on' : ''}`} aria-pressed={on} title={`${STEP[s.kind].word} "${s.name}": mark its files`} onClick={() => setSel(on ? null : { workflow: w.id, step: s.id })}>
                      <span className="x-g" style={{ color: STEP[s.kind].hue }} aria-hidden>
                        {STEP[s.kind].glyph}
                      </span>
                      <span className="x-t">{s.name}</span>
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

/* ───────── what each target cannot carry ───────── */

/** "Degrades on <target>": each target's T-rule findings, with links to the blocks. */
function Degrades({ deg, view }: { deg: Record<string, Diagnostic[]>; view: 'all' | TargetId }) {
  const ids = (Object.keys(deg) as TargetId[]).filter((id) => view === 'all' || id === view);
  const total = ids.reduce((n, id) => n + deg[id]!.length, 0);
  return (
    <details className="x-degrades" open={total > 0 && total <= 12}>
      <summary>
        <span className="x-l">Degrades</span>
        {ids.map((id) => (
          <span key={id} className={`x-dn${deg[id]!.length ? ' has' : ''}`}>
            {TARGET_NAME[id]} {deg[id]!.length ? deg[id]!.length : '✓'}
          </span>
        ))}
        <span className="x-hint">What a target cannot carry as written (T rules). It still compiles.</span>
      </summary>
      {ids.map((id) => (
        <div key={id} className="x-dt">
          <h4>Degrades on {TARGET_NAME[id]}</h4>
          <ProblemList items={deg[id]!} empty={`Nothing: ${TARGET_NAME[id]} carries this workflow as written.`} />
        </div>
      ))}
    </details>
  );
}

/* ───────── tree ───────── */

function TreeSection(props: { title: string; hint: string; dir: TreeDir; open: string; setOpen: (p: string) => void; touched: Set<string>; defaultOpen?: boolean }) {
  const n = countFiles(props.dir);
  return (
    <details className="x-sec" open={props.defaultOpen}>
      <summary title={props.hint}>
        <span className="x-caret" aria-hidden>
          ▸
        </span>
        <span className="x-l">{props.title}</span>
        <span className="x-n">{n}</span>
      </summary>
      <ul className="x-list" role="tree">
        <DirRows dir={props.dir} depth={0} open={props.open} setOpen={props.setOpen} touched={props.touched} />
      </ul>
    </details>
  );
}
const countFiles = (d: TreeDir): number => d.files.length + d.dirs.reduce((a, x) => a + countFiles(x), 0);
const hasTouched = (d: TreeDir, t: Set<string>): boolean => d.files.some((f) => t.has(f.path)) || d.dirs.some((x) => hasTouched(x, t));

function DirRows({ dir, depth, open, setOpen, touched }: { dir: TreeDir; depth: number; open: string; setOpen: (p: string) => void; touched: Set<string> }) {
  return (
    <>
      {dir.dirs.map((d) => (
        <Folder key={d.key} d={d} depth={depth} open={open} setOpen={setOpen} touched={touched} />
      ))}
      {dir.files.map((f) => (
        <FileRow key={f.path} f={f} depth={depth} on={f.path === open} touched={touched.has(f.path)} onOpen={() => setOpen(f.path)} />
      ))}
    </>
  );
}

function Folder({ d, depth, open, setOpen, touched }: { d: TreeDir; depth: number; open: string; setOpen: (p: string) => void; touched: Set<string> }) {
  const [exp, setExp] = useState(true);
  const dot = !exp && hasTouched(d, touched);
  return (
    <li role="treeitem" aria-expanded={exp}>
      <button type="button" className="x-item is-dir" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => setExp(!exp)}>
        <span className="x-caret" aria-hidden>
          {exp ? '▾' : '▸'}
        </span>
        <span className="x-t">{d.name}/</span>
        {dot ? (
          <span className="x-dot" aria-hidden>
            ●
          </span>
        ) : null}
      </button>
      {exp ? (
        <ul role="group">
          <DirRows dir={d} depth={depth + 1} open={open} setOpen={setOpen} touched={touched} />
        </ul>
      ) : null}
    </li>
  );
}

function FileRow({ f, depth, on, touched, onOpen }: { f: TreeFile; depth: number; on: boolean; touched: boolean; onOpen: () => void }) {
  return (
    <li role="treeitem" aria-selected={on}>
      <button type="button" className={`x-item${on ? ' is-on' : ''}${f.mark === '-' ? ' is-gone' : ''}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={onOpen} title={f.entry ? `${f.shown}${f.entry.target ? `  ←  ${f.path}` : ''}` : `${f.shown} (removed)`} data-path={f.path}>
        <span className={`x-mark ${MARK_CLASS[f.mark]}`} aria-label={f.mark ? { '+': 'new', '~': 'changed', '-': 'removed' }[f.mark] : undefined}>
          {f.mark === '-' ? '−' : f.mark}
        </span>
        <span className="x-t">{f.name}</span>
        {f.entry?.executable ? (
          <span className="x-x" title="Executable (755)">
            x
          </span>
        ) : null}
        {touched ? (
          <span className="x-dot" title="Written by the selected block">
            ●
          </span>
        ) : null}
      </button>
    </li>
  );
}

/* ───────── file view ───────── */

function FileView({ doc, file, before, sel }: { doc: WorkflowFile; file: TreeFile; before?: string; sel: Sel }) {
  const e = file.entry;
  const canDiff = before !== undefined && e !== undefined && before !== e.content;
  const [mode, setMode] = useState<'raw' | 'diff'>(file.mark === '~' && canDiff ? 'diff' : 'raw');
  const [hover, setHover] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const lit = pin ?? hover;

  const views = useMemo(() => {
    const m = new Map<string, OriginView>();
    for (const r of e?.lines ?? []) if (!m.has(keyOf(r.origin))) m.set(keyOf(r.origin), viewOrigin(r.origin, doc));
    return m;
  }, [e, doc]);
  const originAt = useMemo(() => {
    const arr: (OriginView | undefined)[] = [];
    for (const r of e?.lines ?? []) for (let i = r.from; i <= r.to; i++) arr[i] = views.get(keyOf(r.origin));
    return arr;
  }, [e, views]);

  const lines: DiffLine[] = useMemo(() => {
    if (!e) return (before ?? '').replace(/\n$/, '').split('\n').map((t, i) => ({ op: '-', text: t, a: i + 1 }));
    if (mode === 'diff' && canDiff) return lineDiff(before!, e.content);
    return e.content.replace(/\n$/, '').split('\n').map((t, i) => ({ op: ' ', text: t, b: i + 1 }));
  }, [e, mode, canDiff, before]);

  const hits = lit ? lines.filter((l) => l.b !== undefined && originAt[l.b]?.key === lit).length : 0;
  const policy = e ? POLICY_WORD[e.policy] : undefined;

  return (
    <section className="x-file" aria-label={`File ${file.shown}`}>
      <header className="x-fh">
        <div className="x-path">
          <span className={`x-mark ${MARK_CLASS[file.mark]}`}>{file.mark === '-' ? '−' : file.mark}</span>
          <code>{file.shown}</code>
          {policy ? (
            <span className="x-tag" title={policy.hint}>
              {policy.word}
            </span>
          ) : null}
          {e?.executable ? (
            <span className="x-tag" title="Executable: the zip and the dress keep mode 755">
              755
            </span>
          ) : null}
        </div>
        <div className="x-tools">
          {lit && hits ? (
            <span className="x-lit">
              <span aria-hidden>▍</span>
              {hits} line{hits === 1 ? '' : 's'} from {views.get(lit)?.label}
            </span>
          ) : null}
          <Segmented
            small
            label="View"
            value={canDiff ? mode : 'raw'}
            onChange={setMode}
            options={[
              { value: 'raw', label: 'Raw' },
              { value: 'diff', label: 'Diff', disabled: !canDiff, title: canDiff ? 'Lines added and removed against the version compared with (top right)' : before === undefined ? 'Nothing to compare: this file is new in this version' : 'No difference: this file is the same in both versions' },
            ]}
          />
        </div>
      </header>
      <div className="x-code" role="table" aria-label="File content with the origin of each line" onMouseLeave={() => setHover(null)}>
        {lines.map((l, i) => {
          const o = l.b !== undefined ? originAt[l.b] : undefined;
          const prev = i > 0 ? lines[i - 1]! : undefined;
          const start = !!o && (!prev || prev.b === undefined || originAt[prev.b]?.key !== o.key);
          const mine = o ? originIsStep(o.origin, sel) : false;
          const cls = ['x-ln', l.op === '+' ? 'is-add' : l.op === '-' ? 'is-rem' : '', o && lit === o.key ? 'is-lit' : '', mine ? 'is-mine' : ''].filter(Boolean).join(' ');
          return (
            <div key={i} className={cls} role="row" onMouseEnter={() => o && setHover(o.key)}>
              <span className="x-o" role="cell" style={o ? { ['--oh' as string]: o.hue } : undefined}>
                {o && start ? (
                  <button type="button" className={`x-oc${o.origin.kind === 'compiler' || o.origin.kind === 'kit' ? ' is-quiet' : ''}`} title={`${o.title}${pin === o.key ? ' · click to unpin' : ' · click to keep highlighted'}`} onClick={() => setPin(pin === o.key ? null : o.key)}>
                    <span className="x-g" aria-hidden>
                      {o.glyph}
                    </span>
                    <span className="x-t">{o.label}</span>
                  </button>
                ) : null}
              </span>
              <span className="x-no" role="cell">
                {l.op === '-' ? l.a : l.b}
              </span>
              <span className="x-op" role="cell" aria-hidden>
                {l.op === ' ' ? '' : l.op === '-' ? '−' : '+'}
              </span>
              <span className="x-tx" role="cell">
                {l.text || ' '}
              </span>
            </div>
          );
        })}
      </div>
      {e ? <CameFrom doc={doc} sources={e.sources} setPin={setPin} pin={pin} /> : <div className="x-came is-gone">Removed: this file is no longer in the harness.</div>}
    </section>
  );
}

/** The blocks and entities behind a file (field-level origins folded per source). */
function CameFrom({ doc, sources, pin, setPin }: { doc: WorkflowFile; sources: Origin[]; pin: string | null; setPin: (k: string | null) => void }) {
  const seen = new Set<string>();
  const uniq = sources.filter((o) => {
    const k = keyOf(o);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const rank: Record<string, number> = { step: 0, workflow: 1, agent: 2, skill: 3, rule: 4, artifact: 5, script: 6, connection: 7, param: 8, harness: 9, kit: 10, compiler: 11 };
  uniq.sort((a, b) => rank[a.kind]! - rank[b.kind]!);
  const MAX = 8;
  const chips: ReactNode[] = uniq.slice(0, MAX).map((o) => {
    const k = keyOf(o);
    const wf = o.workflow ? doc.workflows.find((w) => w.id === o.workflow) : undefined;
    const hover = { onMouseEnter: () => setPin(k), onMouseLeave: () => pin === k && setPin(null) };
    if (o.kind === 'step') {
      const s = wf?.steps.find((x) => x.id === o.id);
      if (s && wf)
        return (
          <span key={k} {...hover}>
            <StepChip step={s} workflow={wf.id} />
          </span>
        );
    }
    if (o.kind === 'workflow' && wf)
      return (
        <span key={k} {...hover}>
          <Chip kind="workflow" name={wf.name} id={wf.id} />
        </span>
      );
    if (o.kind === 'agent' || o.kind === 'skill' || o.kind === 'rule' || o.kind === 'artifact' || o.kind === 'script')
      return (
        <span key={k} {...hover}>
          <Chip kind={o.kind} name={o.id} />
        </span>
      );
    const v = viewOrigin(o, doc);
    if (o.kind === 'connection' && wf)
      return (
        <button key={k} type="button" className="fb-chip" title={v.title} {...hover} onClick={() => {
          const c = wf.connections.find((x) => x.id === o.id);
          if (c) editor().getState().goToStep(wf.id, c.from.step);
        }}>
          <span className="x-g" aria-hidden style={{ color: v.hue }}>
            {v.glyph}
          </span>
          <span className="x-t">{v.label}</span>
        </button>
      );
    return (
      <span key={k} className="fb-token is-sans" title={v.title} {...hover}>
        <span aria-hidden style={{ color: v.hue }}>
          {v.glyph}
        </span>
        {v.label}
      </span>
    );
  });
  return (
    <footer className="x-came">
      <span className="x-l">Came from</span>
      <div className="fb-chiprow">
        {chips}
        {uniq.length > MAX ? <span className="x-more">+{uniq.length - MAX}</span> : null}
      </div>
      <a className="fb-link x-dress" href={href({ screen: 'export' })}>
        Dress a repo →
      </a>
    </footer>
  );
}
