/**
 * Dress: install the harness on a repo (docs/03 §3.5; round-3 review: plain sections, one primary).
 * The zip (name and size; a click downloads it), then plain sections, safe by default and never
 * writing from the browser:
 *   Your repo: per-repo values (named in words), then pick the repo folder (read-only; the
 *     shortest path) or a sample, with the one promise beside that decision (round 4: the dry run
 *     writes nothing; your files are never overwritten); the terminal route (unzip, dry run,
 *     paste the plan) is folded under it until a plan exists from the folder;
 *   Preview: one Terraform-style line, what the harness may do in the repo (grants, hooks), then
 *     every file, conflicts first, yours beside the result (merges shown as merges);
 *   Apply: the commands in the order they must run, ending in doctor's PREFLIGHT OK (commands.ts);
 *     the unzip is printed once (here, or in the terminal route that made the plan); the PR text
 *     and "Remove the harness" (its dry run first) folded;
 *   Start it: one line per target, and the run's stops (from manifest.json) folded under a summary.
 * The harness identity (name, version, hash, targets) is Compile's; here only the zip names it.
 */
import type { DressPlan, DressStep, FileTree, TargetSnapshot, WorkflowFile } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { recordDress } from '../home/dressRecord';
import type { MountProps } from '../shell/mounts';
import { useEditor } from '../store/editor';
import { projectScope } from '../store/route';
import { Chip } from '../ui/Chip';
import { Button } from '../ui/controls';
import { AnyIcon, Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { ProblemList } from '../validate/ProblemList';
import { OWNER_TITLE, TARGET_NAME, targetIds, type TargetId } from '../targets/targets';
import { normalizeLock, ownerOf } from '@flowbench/core';
import { compileDoc, fileIcon, lineDiff } from '../preview/compile';
import { FallbackBanner, outputDoc, useHarnessIdentity, type HarnessIdentity } from '../preview/output';
import { ACTION, branchName, consequences, mergeLines, orderSteps, parsePlan, planFor, planLine, prText, sampleSnapshot, snapshotFromDir, writes, type DirLike } from './target';
import { SETUP, applySequence, commandFor, harnessDir, unzipCommand } from './commands';
import { runDirOf, runEntries, startCommand, type RunStop } from './run';
import { download, formatBytes, zipBase, zipName, zipTree } from './zip';
import './export.css';

export function DressExport({ doc, diagnostics, hasErrors }: MountProps) {
  const base = useEditor((s) => s.draft?.base);
  const out = outputDoc(doc, hasErrors, base);
  if (!out)
    return (
      <div className="fb-dx is-refused" data-mount="export">
        <div className="x-refuse">
          <h2>Fix the errors first</h2>
          <p className="fb-note">Nothing compiles while there are errors, so there is nothing to download or install yet.</p>
          <ProblemList items={diagnostics.filter((d) => d.level === 'error')} />
        </div>
      </div>
    );
  return <Page doc={out.doc} fallback={out.fallback} draftErrors={out.draftErrors} />;
}

function Page({ doc, fallback, draftErrors }: { doc: WorkflowFile; fallback: boolean; draftErrors: number }) {
  const targets = targetIds(doc);
  const tree = compileDoc(doc, undefined, targets).tree!;
  const id = useHarnessIdentity(doc, tree, fallback);
  return (
    <div className={`fb-dx${fallback ? ' is-fallback' : ''}`} data-mount="export" data-hash={tree.hash}>
      {fallback ? <FallbackBanner n={id.n} errors={draftErrors} /> : null}
      <Dress tree={tree} doc={doc} id={id} targets={targets} />
    </div>
  );
}

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      small
      kind="ghost"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? (
        <>
          <Icon name="check" size={14} /> Copied
        </>
      ) : (
        label
      )}
    </Button>
  );
}

/** One command to copy: a short label, the line, Copy. */
function Cmd({ label, text, note }: { label?: string; text: string; note?: string }) {
  return (
    <div className="x-cmd">
      {label ? <span className="x-l">{label}</span> : null}
      <div className="x-line">
        <code>{text}</code>
        <Copy text={text} />
      </div>
      {note ? <span className="x-cnote">{note}</span> : null}
    </div>
  );
}

/** The harness as a file: its name and size; a click downloads it. */
function ZipLink({ tree, name }: { tree: FileTree; name: string }) {
  const zip = useMemo(() => zipTree(tree), [tree]);
  return (
    <button type="button" className="x-zip" onClick={() => download(zip, name)}>
      <Icon name="download" size={16} />
      <code>{name}</code>
      <span className="x-size">{formatBytes(zip.length)}</span>
    </button>
  );
}

/* ───────── dress: plain sections ───────── */

type Source = { kind: 'pasted' } | { kind: 'folder'; name: string; snap: TargetSnapshot } | { kind: 'sample'; snap: TargetSnapshot };

/** A parameter's name in words: `test_command` → "Test command" (the key stays in the commands). */
const paramWords = (key: string) => {
  const w = key.replace(/[_-]+/g, ' ').trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** Per-repo params (scope "target") and their defaults: they become `--set name=value`. */
function repoParams(doc: WorkflowFile) {
  return (doc.params ?? []).filter((p) => p.scope === 'target');
}

function Dress({ tree, doc, id, targets }: { tree: FileTree; doc: WorkflowFile; id: HarnessIdentity; targets: TargetId[] }) {
  const [plan, setPlan] = useState<DressPlan | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const params = repoParams(doc);
  const [values, setValues] = useState<Record<string, string>>({});
  const set = Object.fromEntries(params.map((p) => [p.name, values[p.name] ?? p.value ?? '']).filter(([, v]) => v !== ''));
  const draftHash = id.drafting ? id.hash : undefined;
  const zb = zipBase(id.name, id.version, draftHash);
  const zf = zipName(id.name, id.version, draftHash);
  const take = (p: DressPlan, s: Source) => {
    // a sample repo is not your repo: it is never recorded as the project's last dry run
    if (s.kind !== 'sample') recordDress(projectScope(), p, s.kind === 'folder' ? s.name : 'Pasted plan');
    setPlan(p);
    setSource(s);
  };
  // a changed workflow invalidates a plan made from the snapshot: re-plan on the new tree
  const live = useMemo(() => (plan && source && source.kind !== 'pasted' ? planFor(tree, source.snap, { set }) : plan), [plan, source, tree, JSON.stringify(set)]);
  const where = source?.kind === 'folder' ? source.name : source?.kind === 'sample' ? 'Sample repo' : source ? 'Pasted plan' : undefined;
  return (
    <>
      <ZipLink tree={tree} name={zf} />
      <section className="x-sec" aria-labelledby="dx-repo">
        <h2 id="dx-repo">Your repo</h2>
        <RepoStep tree={tree} zipFile={zf} zipBase={zb} params={params} values={values} setValues={setValues} set={set} onPlan={take} planned={where} terminal={!source || source.kind === 'pasted'} />
      </section>
      {live ? (
        <>
          <section className="x-sec" aria-labelledby="dx-preview">
            <h2 id="dx-preview">Preview</h2>
            <PreviewStep tree={tree} plan={live} source={source} />
          </section>
          <section className="x-sec" aria-labelledby="dx-apply">
            <h2 id="dx-apply">Apply</h2>
            {live.blockers.length || live.harness.hash !== tree.hash ? (
              <p className="fb-note">Resolve what the preview reports first.</p>
            ) : (
              <ApplyStep plan={live} zipFile={zf} zipBase={zb} set={set} unzipped={source?.kind === 'pasted'} />
            )}
          </section>
          <section className="x-sec" aria-labelledby="dx-start">
            <h2 id="dx-start">Start it</h2>
            <RunStep tree={tree} targets={targets} />
          </section>
        </>
      ) : null}
    </>
  );
}

function RepoStep(props: {
  tree: FileTree;
  zipFile: string;
  zipBase: string;
  params: NonNullable<WorkflowFile['params']>;
  values: Record<string, string>;
  setValues: (v: Record<string, string>) => void;
  set: Record<string, string>;
  onPlan: (p: DressPlan, s: Source) => void;
  planned?: string | undefined;
  /** Show the terminal route: before any plan, or when the plan came from it. */
  terminal: boolean;
}) {
  const { tree, params, values, setValues, set, onPlan, planned, terminal } = props;
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const dry = `${commandFor('dress', { harness: harnessDir(props.zipBase), set, json: true }).text} > ../plan.json`;
  const canPick = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  const pick = async () => {
    try {
      const h = (await (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirLike> }).showDirectoryPicker({ mode: 'read' })) as DirLike;
      const snap = await snapshotFromDir(h, tree);
      onPlan(planFor(tree, snap, { set }), { kind: 'folder', name: h.name, snap });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr(`Could not read that folder: ${(e as Error).message}`);
    }
  };
  const sample = () => onPlan(planFor(tree, sampleSnapshot(tree), { set }), { kind: 'sample', snap: sampleSnapshot(tree) });
  return (
    <div className="x-repo">
      {params.length ? (
        <div className="x-params">
          {params.map((p) => (
            <label key={p.name} className="x-param">
              <span className="x-pl">{paramWords(p.name)}</span>
              <input className="fb-input is-mono" value={values[p.name] ?? p.value ?? ''} placeholder={p.value ? `default: ${p.value}` : 'no default'} onChange={(e) => setValues({ ...values, [p.name]: e.target.value })} />
              {p.description ? <span className="x-cnote">{p.description}</span> : null}
            </label>
          ))}
        </div>
      ) : null}
      <div className="x-pick">
        {planned ? (
          <>
            <span className="x-where">{planned}</span>
            <Button small kind="ghost" disabled={!canPick} onClick={() => void pick()}>
              Choose another folder…
            </Button>
          </>
        ) : (
          <>
            <Button kind="primary" disabled={!canPick} onClick={() => void pick()} title={canPick ? undefined : 'Needs a Chromium browser (Chrome, Edge)'}>
              Choose your repo folder…
            </Button>
            <button type="button" className="fb-link x-sample" onClick={sample}>
              or try it on a sample repo
            </button>
          </>
        )}
        <p className="x-promise">Dry run first. Nothing is written until you apply, and your files are never overwritten.</p>
      </div>
      {terminal ? (
      <details className="x-term">
        <summary>Prefer the terminal?</summary>
        <ol className="x-cmds">
          <li>
            <Cmd label="Once: where your FlowBench checkout is" text={SETUP} note="Not on npm: never run npx flowbench." />
          </li>
          <li>
            <Cmd label="Unzip the harness beside your repo" text={unzipCommand(props.zipFile, props.zipBase)} />
          </li>
          <li>
            <Cmd label="In your repo, the dry run: it writes nothing" text={dry} />
          </li>
          <li>
            <div className="x-cmd">
              <span className="x-l">Paste ../plan.json</span>
              <textarea className="fb-area is-mono" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="Dry-run plan as JSON" />
              {text.trim() ? (
                <Button
                  small
                  onClick={() => {
                    const r = parsePlan(text);
                    if (!r.ok) return setErr(r.message);
                    setErr(null);
                    onPlan(r.plan, { kind: 'pasted' });
                  }}
                >
                  Read the plan
                </Button>
              ) : null}
            </div>
          </li>
        </ol>
      </details>
      ) : null}
      {err ? <div className="fb-callout is-err">{err}</div> : null}
    </div>
  );
}

function PreviewStep({ tree, plan, source }: { tree: FileTree; plan: DressPlan; source: Source | null }) {
  const rows = useMemo(() => {
    const o = orderSteps(plan.steps);
    const rank = (p: string) => {
      const w = ownerOf(p);
      return w === 'shared' ? 0 : ['claude', 'codex', 'pi'].indexOf(w) + 1 || 9;
    };
    return o.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.path) - rank(b.r.path) || a.i - b.i).map((x) => x.r);
  }, [plan]);
  const multiOwner = new Set(rows.map((r) => ownerOf(r.path))).size > 1;
  const [open, setOpen] = useState<string | null>(() => rows.find((r) => r.action === 'conflict')?.path ?? rows.find(writes)?.path ?? null);
  const stale = plan.harness.hash !== tree.hash;
  const conflicts = plan.summary.conflict ?? 0;
  const sel = rows.find((r) => r.path === open);
  const snap = source && source.kind !== 'pasted' ? source.snap : undefined;
  const cons = useMemo(() => consequences(plan, snap?.files), [plan, snap]);
  return (
    <div className="x-plan">
      <p className="x-psum">
        {planLine(plan)}
        {plan.previous ? <span className="x-prev"> · dressed with {plan.previous.version}{snap?.lock ? ` for ${normalizeLock(snap.lock).targets.map((t) => OWNER_TITLE(t)).join(', ')}` : ''}</span> : null}
      </p>
      {stale ? (
        <div className="fb-callout">
          This plan was made for another harness than this one. Run the dry run again with this harness, so what you apply is what you previewed.
        </div>
      ) : null}
      {plan.blockers.map((b) => (
        <div key={b} className="fb-callout is-err">
          <Icon name="error" size={14} /> {b}
        </div>
      ))}
      {cons.length ? (
        <div className="x-cons" aria-label="What this harness can do in your repo">
          <span className="x-ch">What this harness can do in your repo</span>
          {cons.map((c) => (
            <div key={c.key} className={`x-crow is-${c.key}`}>
              <span className="x-ck">
                {c.key === 'blocks' ? <Icon name="blocked" size={14} /> : c.key === 'grants' ? <Icon name="check" size={14} /> : c.key === 'asks' ? <Icon name="help" size={14} /> : c.key === 'hooks' || c.key === 'exec' ? <TypeIcon kind={{ entity: 'script' }} size={14} plain /> : null}
                {c.title}
              </span>
              <span className="x-citems">
                {c.items.map((it, i) => (
                  <button key={i} type="button" className="fb-token x-cit" title={`In ${it.path}: open it`} onClick={() => setOpen(it.path)}>
                    {it.text}
                  </button>
                ))}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="x-pbody">
        <ul className="x-rows" aria-label="Files">
          {rows.map((r, i) => (
            <li key={r.path}>
              {multiOwner && (i === 0 || ownerOf(rows[i - 1]!.path) !== ownerOf(r.path)) ? <div className="x-owner">{OWNER_TITLE(ownerOf(r.path))}</div> : null}
              <button type="button" className={`x-row${open === r.path ? ' is-on' : ''}`} onClick={() => setOpen(r.path)} title={r.reason}>
                <b className={`x-op is-${ACTION[r.action].tone}`} aria-hidden>
                  {ACTION[r.action].mark}
                </b>
                <AnyIcon of={fileIcon(r.path)} size={14} className="x-fi" />
                <code className="x-p">{r.path}</code>
                <span className={`x-act is-${ACTION[r.action].tone}`}>{ACTION[r.action].word}</span>
                {r.action !== 'create' && r.action !== 'skip' ? <span className="x-why">{r.reason}</span> : null}
              </button>
            </li>
          ))}
        </ul>
        <SideBySide step={sel} yours={sel ? snap?.files[sel.path] : undefined} ours={sel ? (sel.content ?? tree.files.find((f) => f.target === sel.path)?.content) : undefined} known={!!snap} />
      </div>
      {conflicts ? <p className="fb-note x-pnote">{`${conflicts} conflict${conflicts > 1 ? 's' : ''}: nothing is written for ${conflicts > 1 ? 'those paths' : 'that path'}; the new version lands beside it as .flowbench-new.`}</p> : null}
    </div>
  );
}

type Row = { t: string; op: string } | null;

function SideBySide({ step, yours, ours, known }: { step?: DressStep; yours?: string; ours?: string; known: boolean }) {
  if (!step) return <div className="x-sbs is-empty">Pick a file to see yours beside the new one.</div>;
  let left: Row[] | null = null;
  let right: Row[] | null = null;
  let note: string | null = null;
  // a merge never removes: show your file as kept and the result with our additions marked
  const merged = yours !== undefined && ours !== undefined && step.policy === 'json-merge' ? mergeLines(yours, ours) : undefined;
  if (merged) {
    left = yours!.replace(/\n$/, '').split('\n').map((t) => ({ t, op: ' ' }));
    right = merged.map((l) => ({ t: l.text, op: l.ours ? '+' : ' ' }));
    const n = merged.filter((l) => l.ours).length;
    note = `${n} line${n === 1 ? '' : 's'} added; everything of yours is kept`;
  } else if (yours !== undefined && ours !== undefined) {
    const d = lineDiff(yours, ours);
    left = [];
    right = [];
    let i = 0;
    while (i < d.length) {
      const l = d[i]!;
      if (l.op === ' ') {
        left.push({ t: l.text, op: ' ' });
        right.push({ t: l.text, op: ' ' });
        i++;
        continue;
      }
      const rem: string[] = [];
      const add: string[] = [];
      while (i < d.length && d[i]!.op !== ' ') (d[i]!.op === '-' ? rem : add).push(d[i++]!.text);
      for (let k = 0; k < Math.max(rem.length, add.length); k++) {
        left.push(k < rem.length ? { t: rem[k]!, op: '-' } : null);
        right.push(k < add.length ? { t: add[k]!, op: '+' } : null);
      }
    }
  }
  const col = (title: string, rows: Row[] | null, text: string | undefined, none: string) => (
    <div className="x-col">
      <div className="x-ch">{title}</div>
      <pre>
        {rows
          ? rows.map((r, i) => (
              <div key={i} className={r ? (r.op === '-' ? 'is-rem' : r.op === '+' ? 'is-add' : '') : 'is-pad'}>
                {r ? r.t || ' ' : ' '}
              </div>
            ))
          : text !== undefined
            ? text
            : <span className="x-none">{none}</span>}
      </pre>
    </div>
  );
  return (
    <div className="x-sbs">
      <div className="x-sh">
        <code>{step.path}</code>
        {note ? <span className="x-snote">{note}</span> : null}
        <span className={`x-act is-${ACTION[step.action].tone}`}>
          <b aria-hidden>{ACTION[step.action].mark}</b>
          {ACTION[step.action].word}
        </span>
      </div>
      <div className="x-cols">
        {col(merged ? 'Yours · kept' : 'Yours', left, yours, known ? 'Not in the repo yet' : 'Pick the folder to compare')}
        {col(step.action === 'keep' || step.action === 'skip' ? 'Ours (not written)' : 'After the dress', right, ours, 'Nothing is written')}
      </div>
    </div>
  );
}

function ApplyStep({ plan, zipFile, zipBase: zb, set, unzipped }: { plan: DressPlan; zipFile: string; zipBase: string; set: Record<string, string>; unzipped: boolean }) {
  const branch = branchName(plan);
  const seq = applySequence({ zipFile, zipBase: zb, branch, harness: plan.harness, set, unzipped });
  const pr = prText(plan, 'flowbench undress . --apply');
  return (
    <div className="x-apply">
      <ol className="x-cmds">
        {seq.map((l) => (
          <li key={l.key}>
            <Cmd label={l.label} text={l.text} />
          </li>
        ))}
      </ol>
      <details className="x-fold">
        <summary>PR description</summary>
        <pre className="x-pre">{pr}</pre>
        <Copy text={pr} label="Copy description" />
      </details>
      <details className="x-fold">
        <summary>Remove the harness</summary>
        <ol className="x-cmds">
          <li>
            <Cmd label="Dry run: lists what it would remove" text={commandFor('undress').text} />
          </li>
          <li>
            <Cmd label="Then remove it" text={commandFor('undress', { apply: true }).text} />
          </li>
        </ol>
      </details>
    </div>
  );
}

/* ───────── start it ───────── */

/** "2 gates ask you · 2 loops · up to 3 at once": the human stops first. */
function runSummary(stops: RunStop[]): string {
  const all: RunStop[] = [];
  const walk = (xs: RunStop[]) => xs.forEach((s) => (all.push(s), s.inner && walk(s.inner)));
  walk(stops);
  const gates = all.filter((s) => s.kind === 'gate').length;
  const loops = all.filter((s) => s.loop).length;
  const fan = Math.max(0, ...all.map((s) => s.fanOut ?? 0));
  const parts = [`${gates} gate${gates === 1 ? '' : 's'} ask${gates === 1 ? 's' : ''} you`];
  if (loops) parts.push(`${loops} loop${loops === 1 ? '' : 's'}`);
  if (fan > 1) parts.push(`up to ${fan} at once`);
  return parts.join(' · ');
}

function RunStep({ tree, targets }: { tree: FileTree; targets: TargetId[] }) {
  const entries = useMemo(() => runEntries(tree), [tree]);
  if (!entries.length) return <p className="fb-note">No workflow people can start: add a Trigger with a command.</p>;
  return (
    <div className="x-run">
      <ul className="x-start">
        {targets.flatMap((t) =>
          entries.map((e) => {
            const s = startCommand(t, e);
            return (
              <li key={`${t}-${e.command}`}>
                <span className="x-t">{TARGET_NAME[t]}</span>
                <code>{s.cli}</code>
                <span className="x-then">then</span>
                <code>{s.type}</code>
                <Copy text={s.type.replace(' <request>', ' ')} />
              </li>
            );
          }),
        )}
      </ul>
      {entries.map((e) => (
        <details key={e.command} className="x-fold">
          <summary>
            {entries.length > 1 ? <code>{e.command}</code> : null} {runSummary(e.stops)}
          </summary>
          <RunStrip stops={e.stops.filter((s) => s.kind !== 'trigger' && s.kind !== 'end')} />
        </details>
      ))}
      <p className="fb-note">
        Each run writes to <code>{runDirOf(tree)}</code>.
      </p>
    </div>
  );
}

function StopCard({ s }: { s: RunStop }) {
  const meta = STEP[s.kind];
  return (
    <span className={`x-stop is-${s.kind}`}>
      <span className="x-sk">
        <TypeIcon kind={{ step: s.kind }} size={14} className="x-g" />
        {meta.word}
      </span>
      <span className="x-sn">{s.name}</span>
      {s.agent ? <Chip kind="agent" name={s.agent} /> : null}
      {s.kind === 'gate' ? <span className="x-you">you decide{s.asks ? `: ${s.asks}` : ''}</span> : null}
      {s.fanOut ? <span className="x-fan" title="One per item, this many at once">{s.fanOut} at once</span> : null}
      {s.loop ? (
        <span className="x-loop" title={`On a fail it goes back to ${s.loop.to}`}>
          <Icon name="loop" size={12} /> up to {s.loop.max} tries, back to {s.loop.to}
        </span>
      ) : null}
    </span>
  );
}

function RunStrip({ stops }: { stops: RunStop[] }) {
  return (
    <ol className="x-strip">
      {stops.map((s) => (
        <li key={s.id}>
          <StopCard s={s} />
          {s.inner?.length ? (
            <ol className="x-inner" aria-label={`Inside ${s.name}`}>
              {s.inner.filter((x) => x.kind !== 'trigger' && x.kind !== 'end').map((x) => (
                <li key={x.id}>
                  <StopCard s={x} />
                </li>
              ))}
            </ol>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
