/**
 * Compile preview (docs/03 §3.4), Terraform-plan style. One toolbar row: the harness (the only
 * place its identity is shown), which target's files to read, the file count with + ~ − since the
 * version it sits on, a block picker that marks the files and lines a block wrote, and Download.
 * Under it the file tree (a keyboard tree: one Tab stop, arrows move) and the file with a per-line
 * origin gutter that names the source only where it changes.
 */
import { nameOf as stepNameOf } from '../store/names';
import type { Diagnostic, FileEntry, FileTree, Slug, WorkflowFile } from '@flowbench/schema';
import { TARGET_IDS, TARGET_NAME, degrades, targetIds, type TargetId } from '../targets/targets';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { MountProps } from '../shell/mounts';
import { useEditor } from '../store/editor';
import { useVersions } from '../store/versions';
import { Button, Segmented } from '../ui/controls';
import { AnyIcon, Icon } from '../ui/Icon';
import { Popover } from '../ui/layer';
import { ProblemList } from '../validate/ProblemList';
import { download, zipName, zipTree } from '../export/zip';
import { FallbackBanner, HarnessId, outputDoc, takeFileLink, useHarnessIdentity } from './output';
import {
  POLICY_WORD,
  compileDoc,
  diffTrees,
  displayTree,
  fileIcon,
  filesOfStep,
  lineDiff,
  originIsStep,
  sourceKey as keyOf,
  viewOrigin,
  type DiffLine,
  type Mark,
  type OriginView,
  type TreeDiff,
  type TreeDir,
  type TreeFile,
} from './compile';
import './preview.css';

type Sel = { workflow: Slug; step: Slug } | null;
type View = 'all' | TargetId;

export function CompilePreview({ doc, diagnostics, hasErrors, workflow, selection }: MountProps) {
  const base = useEditor((s) => s.draft?.base);
  const out = outputDoc(doc, hasErrors, base);
  if (!out) return <Refusal items={diagnostics.filter((d) => d.level === 'error')} />;
  return <Preview doc={out.doc} fallback={out.fallback} draftErrors={out.draftErrors} workflow={workflow} selection={selection} />;
}

function Refusal({ items }: { items: MountProps['diagnostics'] }) {
  return (
    <div className="fb-cp is-refused" data-mount="compile">
      <div className="x-refuse">
        <h2>Nothing compiles while there are errors</h2>
        <ProblemList items={items} />
      </div>
    </div>
  );
}

const NO_DIFF: TreeDiff = { entries: [], summary: { added: 0, changed: 0, removed: 0, unchanged: 0 }, same: true };
const MARK_WORD: Record<Exclude<Mark, ''>, string> = { '+': 'added', '~': 'changed', '-': 'removed' };
const MARK_CLASS: Record<Mark, string> = { '+': 'is-add', '~': 'is-chg', '-': 'is-rem', '': '' };

/** The file in `files` that stands for `path` on another target: the same file when it is shown,
 *  else the one built from the same source (agent, skill, block), else the same name. */
function equivalent(path: string, from: TreeFile[], files: TreeFile[]): string | undefined {
  if (files.some((f) => f.path === path)) return path;
  const cur = from.find((f) => f.path === path);
  if (!cur) return undefined;
  const main = cur.entry?.sources.find((o) => o.kind !== 'compiler' && o.kind !== 'kit' && o.kind !== 'harness');
  const same = (f: TreeFile) => !!main && !!f.entry?.sources.some((o) => keyOf(o) === keyOf(main));
  return (files.find((f) => same(f) && f.name === cur.name) ?? files.find(same) ?? files.find((f) => f.name === cur.name))?.path;
}

function Preview({ doc, fallback, draftErrors, workflow, selection }: Pick<MountProps, 'doc' | 'workflow' | 'selection'> & { fallback: boolean; draftErrors: number }) {
  const ids = targetIds(doc);
  // Reading is never locked: every target's files can be shown. The download and the hash are the
  // enabled targets' tree; a target that is not enabled is compiled on the side, read-only.
  const [view, setView] = useState<View>('all');
  const extra = view !== 'all' && !ids.includes(view) ? view : undefined;
  const tree = compileDoc(doc, undefined, ids).tree!;
  const shownTree = extra ? compileDoc(doc, undefined, [...ids, extra]).tree! : tree;
  const id = useHarnessIdentity(doc, tree, fallback);
  // Marks compare with a version: while editing, the saved one the draft sits on; otherwise the
  // one before the latest (what the last Save version changed). None for a first version.
  const draftBase = useEditor((s) => s.draft?.base);
  const list = useVersions();
  const against = fallback ? (list[1] ? { n: list[1].n, doc: list[1].doc } : undefined) : draftBase ? { n: list[0]?.n, doc: draftBase } : list[1] ? { n: list[1].n, doc: list[1].doc } : undefined;
  const baseline = useMemo(() => (against ? compileDoc(against.doc, undefined, ids).tree : undefined), [against?.doc, ids.join(',')]);
  const before = extra ? undefined : baseline;
  const diff = useMemo(() => (before ? diffTrees(before, shownTree) : NO_DIFF), [before, shownTree]);
  const shown = useMemo(() => displayTree(shownTree, diff, before), [shownTree, diff, before]);
  const baseWord = against?.n ? `v${against.n}` : 'the saved version';

  const multi = ids.length > 1 || ids[0] !== 'claude' || !!extra;
  const sections = useMemo(() => {
    const repo = multi
      ? shown.groups.filter((g) => view === 'all' || g.owner === 'shared' || g.owner === view).map((g) => ({ key: g.owner, title: g.owner === 'shared' ? 'Shared' : TARGET_NAME[g.owner as TargetId] ?? g.owner, dir: g.dir, open: true }))
      : [{ key: 'repo', title: 'In your repo', dir: shown.repo, open: true }];
    return [...repo, { key: 'harness', title: 'Stays in the harness', dir: shown.harness, open: false }];
  }, [shown, view, multi]);
  const visible = useMemo(() => sections.flatMap((s) => filesIn(s.dir)), [sections]);

  const [sel, setSel] = useState<Sel>(selection?.kind === 'step' ? { workflow, step: selection.id } : null);
  const touched = useMemo(() => filesOfStep(shownTree, sel), [shownTree, sel]);
  const [open, setOpen] = useState<string>(() => {
    const link = takeFileLink();
    const linked = link && tree.files.find((f) => f.target === link || f.path === link);
    return linked ? linked.path : firstFile(tree.files, touched);
  });
  useEffect(() => {
    if (sel && touched.size) setOpen(firstFile(shownTree.files, touched));
  }, [sel]); // only when the block changes
  const prevFiles = useRef(shown.files);
  // A target switch keeps you on the same thing: the file that stands for it on that target.
  useEffect(() => {
    if (!visible.some((f) => f.path === open)) setOpen(equivalent(open, prevFiles.current, visible) ?? visible[0]?.path ?? open);
    prevFiles.current = shown.files;
  }, [visible]);
  const file = visible.find((f) => f.path === open) ?? shown.files.find((f) => f.path === open) ?? visible[0] ?? shown.files[0]!;
  const deg = useMemo(() => (multi ? degrades(doc, extra ? [...ids, extra] : ids) : {}), [doc, ids.join(','), extra, multi]);
  const zipFile = zipName(id.name, id.version, id.drafting ? id.hash : undefined);

  return (
    <div className={`fb-cp${fallback ? ' is-fallback' : ''}`} data-mount="compile" data-hash={tree.hash}>
      {fallback ? <FallbackBanner n={id.n} errors={draftErrors} /> : null}
      <div className="x-bar">
        <HarnessId id={id} />
        <TargetView ids={ids} view={view} setView={setView} />
        <Counts n={visible.length} diff={diff} baseWord={before ? baseWord : undefined} />
        <BlockPick doc={doc} sel={sel} setSel={setSel} />
        {multi ? <Degrades deg={deg} view={view} enabled={ids} /> : null}
        <Button small kind="ghost" className="x-dl" onClick={() => download(zipTree(tree), zipFile)} title={zipFile}>
          <Icon name="download" /> <span className="x-dlw">Download .zip</span>
        </Button>
      </div>
      <div className="x-main">
        <FileTree sections={sections} open={file.path} setOpen={setOpen} touched={touched} />
        <FileView key={file.path} doc={doc} file={file} before={before?.files.find((f) => f.path === file.path)?.content ?? file.before} sel={sel} baseWord={baseWord} />
      </div>
    </div>
  );
}

/** Which target's files to read: every target, enabled or not (a view filter, never a setting). */
function TargetView({ ids, view, setView }: { ids: TargetId[]; view: View; setView: (v: View) => void }) {
  const options: Array<{ value: View; label: ReactNode; title?: string }> = [{ value: 'all', label: ids.length > 1 ? 'All enabled' : TARGET_NAME[ids[0]!] }];
  for (const t of TARGET_IDS.filter((t) => ids.length > 1 || t !== ids[0])) {
    const on = ids.includes(t);
    options.push({
      value: t,
      label: (
        <>
          {TARGET_NAME[t]}
          {on ? null : <span className="x-ne">not enabled</span>}
        </>
      ),
      ...(on ? {} : { title: 'Not in the download. Turn it on in Project settings.' }),
    });
  }
  return (
    <div className="x-tswitch">
      <Segmented small label="Show files for" value={view} onChange={setView} options={options} />
    </div>
  );
}

/** "37 files · since v1 +3 ~2 −0": plain counts, marks only when there is a version to compare. */
function Counts({ n, diff, baseWord }: { n: number; diff: TreeDiff; baseWord?: string }) {
  const s = diff.summary;
  return (
    <span className="x-count">
      {n} files
      {baseWord ? (
        <span className="x-since" aria-label={`since ${baseWord}: ${s.added} added, ${s.changed} changed, ${s.removed} removed`}>
          {' '}
          · since {baseWord}{' '}
          <span className="is-add">+{s.added}</span> <span className="is-chg">~{s.changed}</span> <span className="is-rem">-{s.removed}</span>
        </span>
      ) : null}
    </span>
  );
}

function firstFile(files: FileEntry[], touched: Set<string>): string {
  const t = files.find((f) => touched.has(f.path) && !!f.target);
  return (t ?? files.find((f) => f.target?.startsWith('.claude/agents/')) ?? files[0]!).path;
}

/* ───────── block picker (block → files) ───────── */

function BlockPick({ doc, sel, setSel }: { doc: WorkflowFile; sel: Sel; setSel: (s: Sel) => void }) {
  const wfs = [doc.workflows.find((w) => w.id === doc.root)!, ...doc.workflows.filter((w) => w.id !== doc.root)].filter(Boolean);
  return (
    <select
      className="fb-input x-bpick"
      aria-label="Mark the files a block wrote"
      value={sel ? `${sel.workflow}/${sel.step}` : ''}
      onChange={(e) => {
        const [w, s] = e.target.value.split('/');
        setSel(w && s ? { workflow: w, step: s } : null);
      }}
    >
      <option value="">Every block</option>
      {wfs.map((w) => (
        <optgroup key={w.id} label={w.name}>
          {w.steps.map((s) => (
            <option key={s.id} value={`${w.id}/${s.id}`}>
              {stepNameOf(doc, w.id, s.id)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/* ───────── what each target cannot carry ───────── */

/** "Codex 7": each target's T-rule findings, in a popover under the toolbar. */
function Degrades({ deg, view, enabled }: { deg: Record<string, Diagnostic[]>; view: View; enabled: TargetId[] }) {
  const ids = (Object.keys(deg) as TargetId[]).filter((id) => (view === 'all' ? enabled.includes(id) : id === view));
  const total = ids.reduce((n, id) => n + deg[id]!.length, 0);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  if (!total) return null;
  return (
    <span className="x-degrades">
      <button ref={btn} type="button" className="x-dsum" aria-expanded={open} onClick={() => setOpen(!open)}>
        Degrades{' '}
        {ids
          .filter((id) => deg[id]!.length)
          .map((id) => (
            <span key={id} className="x-dn">
              {TARGET_NAME[id]} {deg[id]!.length}
            </span>
          ))}
      </button>
      {open ? (
      <Popover anchor={btn} place={{ gap: 8 }} onDismiss={() => setOpen(false)} className="x-dpanel" role="dialog" aria-label="What each target cannot carry">
        {ids.map((id) =>
          deg[id]!.length ? (
            <div key={id}>
              <h4>{TARGET_NAME[id]} cannot carry these as written. It still compiles.</h4>
              <ProblemList items={deg[id]!} />
            </div>
          ) : null,
        )}
      </Popover>
      ) : null}
    </span>
  );
}

/* ───────── tree: one Tab stop, arrows move (APG tree view) ───────── */

type Section = { key: string; title: string; dir: TreeDir; open: boolean };
type Row = { key: string; level: number; parent?: string; kind: 'sec' | 'dir' | 'file'; label: string; count?: number; file?: TreeFile; dot?: boolean; expanded?: boolean };

const filesIn = (d: TreeDir): TreeFile[] => [...d.dirs.flatMap(filesIn), ...d.files];
const hasTouched = (d: TreeDir, t: Set<string>): boolean => d.files.some((f) => t.has(f.path)) || d.dirs.some((x) => hasTouched(x, t));

function FileTree({ sections, open, setOpen, touched }: { sections: Section[]; open: string; setOpen: (p: string) => void; touched: Set<string> }) {
  // what the user folded or unfolded (sections default open, except "Stays in the harness")
  const [fold, setFold] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, dflt: boolean) => fold[key] ?? dflt;
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (d: TreeDir, level: number, parent: string) => {
      for (const x of d.dirs) {
        const key = `d:${parent}/${x.name}`;
        const exp = isOpen(key, true);
        out.push({ key, level, parent, kind: 'dir', label: x.name, expanded: exp, dot: !exp && hasTouched(x, touched) });
        if (exp) walk(x, level + 1, key);
      }
      for (const f of d.files) out.push({ key: `f:${f.path}`, level, parent, kind: 'file', label: f.name, file: f, dot: touched.has(f.path) });
    };
    for (const s of sections) {
      const key = `s:${s.key}`;
      const exp = isOpen(key, s.open);
      out.push({ key, level: 1, kind: 'sec', label: s.title, count: filesIn(s.dir).length, expanded: exp, dot: !exp && hasTouched(s.dir, touched) });
      if (exp) walk(s.dir, 2, key);
    }
    return out;
  }, [sections, fold, touched]);
  const [focus, setFocus] = useState<string | null>(null);
  const cur = rows.find((r) => r.key === focus) ?? rows.find((r) => r.file?.path === open) ?? rows[0];
  const ref = useRef<HTMLUListElement>(null);
  const moveTo = (r: Row | undefined) => {
    if (!r) return;
    setFocus(r.key);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(r.key)}"]`)?.focus());
  };
  const act = (r: Row) => (r.file ? setOpen(r.file.path) : setFold({ ...fold, [r.key]: !r.expanded }));
  const onKey = (e: KeyboardEvent) => {
    if (!cur) return;
    const i = rows.indexOf(cur);
    const k = e.key;
    if (k === 'ArrowDown') moveTo(rows[i + 1]);
    else if (k === 'ArrowUp') moveTo(rows[i - 1]);
    else if (k === 'Home') moveTo(rows[0]);
    else if (k === 'End') moveTo(rows[rows.length - 1]);
    else if (k === 'ArrowRight' && cur.kind !== 'file') {
      if (cur.expanded) moveTo(rows[i + 1]);
      else setFold({ ...fold, [cur.key]: true });
    } else if (k === 'ArrowLeft') {
      if (cur.kind !== 'file' && cur.expanded) setFold({ ...fold, [cur.key]: false });
      else moveTo(rows.find((r) => r.key === cur.parent));
    }
    else if (k === 'Enter' || k === ' ') act(cur);
    else return;
    e.preventDefault();
  };
  return (
    <ul className="x-tree" role="tree" aria-label="Files" ref={ref} onKeyDown={onKey}>
      {rows.map((r) => {
        const f = r.file;
        const on = !!f && f.path === open;
        return (
          <li
            key={r.key}
            data-key={r.key}
            role="treeitem"
            aria-level={r.level}
            aria-expanded={r.kind === 'file' ? undefined : r.expanded}
            aria-selected={r.kind === 'file' ? on : undefined}
            tabIndex={r === cur ? 0 : -1}
            className={`x-item is-${r.kind}${on ? ' is-on' : ''}${f?.mark === '-' ? ' is-gone' : ''}`}
            style={{ paddingLeft: `calc(var(--sp-3) + ${Math.max(0, r.level - 2)} * var(--sp-3))` }}
            data-path={f?.path}
            onClick={() => (setFocus(r.key), act(r))}
            onMouseEnter={(e) => {
              // a tooltip only where the name is cut off
              const t = e.currentTarget.querySelector<HTMLElement>('.x-t');
              if (t) e.currentTarget.title = t.scrollWidth > t.clientWidth ? (f?.shown ?? r.label) : '';
            }}
          >
            {r.kind === 'sec' ? (
              <>
                <Icon name="caret" size={12} className="x-caret" />
                <span className="x-t x-l">{r.label}</span>
                <span className="x-n">{r.count}</span>
              </>
            ) : r.kind === 'dir' ? (
              <>
                <Icon name={r.expanded ? 'folderOpen' : 'folder'} className="x-fi" />
                <span className="x-t">{r.label}</span>
              </>
            ) : (
              <>
                <span className={`x-mark ${MARK_CLASS[f!.mark]}`} aria-label={f!.mark ? MARK_WORD[f!.mark] : undefined}>
                  {f!.mark}
                </span>
                <AnyIcon of={fileIcon(f!.path)} className="x-fi" />
                <span className="x-t">{r.label}</span>
              </>
            )}
            {r.dot ? <span className="x-dot" aria-label="written by the picked block" /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/* ───────── file view ───────── */

const MERGES = new Set<FileEntry['policy']>(['json-merge', 'md-block', 'lines']);
/** Quiet origins: what the compiler and kit write is the default, so the gutter does not name it. */
const quiet = (o: OriginView) => o.origin.kind === 'compiler' || o.origin.kind === 'kit';

function FileView({ doc, file, before, sel, baseWord }: { doc: WorkflowFile; file: TreeFile; before?: string; sel: Sel; baseWord: string }) {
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

  let named: string | undefined;
  const hits = lit ? lines.filter((l) => l.b !== undefined && originAt[l.b]?.key === lit).length : 0;
  // only the exceptions are tagged: a file that merges into yours, one written once, an executable
  const policy = e && e.policy !== 'managed' ? (MERGES.has(e.policy) ? { word: 'merges into yours', hint: POLICY_WORD[e.policy].hint } : POLICY_WORD[e.policy]) : undefined;

  return (
    <section className="x-file" aria-label={`File ${file.shown}`}>
      <header className="x-fh">
        <div className="x-path">
          {file.mark ? (
            <span className={`x-mark ${MARK_CLASS[file.mark]}`} aria-label={`${MARK_WORD[file.mark]} since ${baseWord}`}>
              {file.mark}
            </span>
          ) : null}
          <code>{file.shown}</code>
          {policy ? (
            <span className="x-tag" title={policy.hint}>
              {policy.word}
            </span>
          ) : null}
          {e?.executable ? <span className="x-tag">755</span> : null}
          {!e ? <span className="x-tag">removed</span> : null}
        </div>
        <div className="x-tools">
          {lit && hits ? (
            <span className="x-lit">
              {hits} line{hits === 1 ? '' : 's'} from {views.get(lit)?.label}
            </span>
          ) : null}
          {canDiff ? (
            <Segmented
              small
              label="View"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'raw', label: 'Raw' },
                { value: 'diff', label: `Diff with ${baseWord}` },
              ]}
            />
          ) : null}
        </div>
      </header>
      {/* a Tab stop, so the keyboard can scroll the file (axe scrollable-region-focusable) */}
      <div className="x-code" role="region" aria-label="File content" tabIndex={0}>
      <div role="table" aria-label="Lines with the origin of each" onMouseLeave={() => setHover(null)}>
        {lines.map((l, i) => {
          const o = l.b !== undefined ? originAt[l.b] : undefined;
          // name a source where it changes: compiler lines in between do not count as a change
          const start = !!o && !quiet(o) && o.key !== named;
          if (start) named = o.key;
          const mine = o ? originIsStep(o.origin, sel) : false;
          const cls = ['x-ln', l.op === '+' ? 'is-add' : l.op === '-' ? 'is-rem' : '', o && lit === o.key ? 'is-lit' : '', mine ? 'is-mine' : ''].filter(Boolean).join(' ');
          return (
            <div key={i} className={cls} role="row" onMouseEnter={() => o && !quiet(o) && setHover(o.key)}>
              <span className="x-o" role="cell" style={o && !quiet(o) ? { ['--oh' as string]: o.hue } : undefined}>
                {o && start ? (
                  // plain text, not a Tab stop: the block picker is the keyboard way to mark lines
                  <span className={`x-oc${pin === o.key ? ' is-pinned' : ''}`} onClick={() => setPin(pin === o.key ? null : o.key)}>
                    <AnyIcon of={o.icon} size={12} plain className="x-g" />
                    <span className="x-t">{o.label}</span>
                  </span>
                ) : null}
              </span>
              <span className="x-no" role="cell">
                {l.op === '-' ? l.a : l.b}
              </span>
              <span className="x-op" role="cell" aria-hidden>
                {l.op === ' ' ? '' : l.op}
              </span>
              <span className="x-tx" role="cell">
                {l.text || ' '}
              </span>
            </div>
          );
        })}
      </div>
      </div>
    </section>
  );
}
