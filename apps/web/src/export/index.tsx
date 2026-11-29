/**
 * Dress: install the harness on a repo (docs/03 §3.5; expert review 2026-11-29, devtools-dx).
 * Top: the harness (one identity: name, version, vN, hash) and its .zip. Then a four-step stepper,
 * safe by default and never writing from the browser:
 *   1 Repo: unzip beside the repo, per-repo values, the dry run (copy) → paste its plan, or pick
 *     the repo folder read-only, or a sample repo;
 *   2 Preview: one Terraform-style line, what the harness may do in the repo (grants, hooks),
 *     then every file, conflicts first, yours beside the result (merges shown as merges);
 *   3 Apply: branch, the command that writes (--apply), the PR text, undo;
 *   4 Run it: preflight, the start command per target, and the run's stops from manifest.json.
 * Every CLI line comes from commands.ts (tested against the CLI's own parser).
 */
import type { DressPlan, DressStep, FileTree, TargetSnapshot, WorkflowFile } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { recordDress } from '../home/dressRecord';
import type { MountProps } from '../shell/mounts';
import { useEditor } from '../store/editor';
import { href, projectScope } from '../store/route';
import { Chip } from '../ui/Chip';
import { Button } from '../ui/controls';
import { AnyIcon, Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { ProblemList } from '../validate/ProblemList';
import { OWNER_TITLE, TARGET_NAME, targetIds, type TargetId } from '../targets/targets';
import { normalizeLock, ownerOf } from '@flowbench/core';
import { compileDoc, fileIcon, lineDiff, shortHash } from '../preview/compile';
import { FallbackBanner, HarnessId, outputDoc, useHarnessIdentity, type HarnessIdentity } from '../preview/output';
import { ACTION, branchName, consequences, mergeLines, orderSteps, parsePlan, planFor, planLine, prText, sampleSnapshot, snapshotFromDir, writes, type DirLike } from './target';
import { CLI, PREFLIGHT, SETUP, commandFor, harnessDir, unzipCommand } from './commands';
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
  const base = zipBase(id.name, id.version, id.drafting ? id.hash : undefined);
  return (
    <div className={`fb-dx${fallback ? ' is-fallback' : ''}`} data-mount="export" data-hash={tree.hash}>
      {fallback ? <FallbackBanner n={id.n} errors={draftErrors} /> : null}
      <DownloadBand tree={tree} id={id} targets={targets} />
      <Dress tree={tree} doc={doc} id={id} zipBase={base} targets={targets} />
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

/* ───────── the harness and its download ───────── */

function DownloadBand({ tree, id, targets }: { tree: FileTree; id: HarnessIdentity; targets: TargetId[] }) {
  const zip = useMemo(() => zipTree(tree), [tree]);
  const exec = tree.files.filter((f) => f.executable).length;
  const payload = tree.files.filter((f) => f.target).length;
  const name = zipName(id.name, id.version, id.drafting ? id.hash : undefined);
  return (
    <section className="x-dl" aria-label="The harness">
      <span className="x-pkg" aria-hidden>
        <Icon name="package" size={20} />
      </span>
      <div className="x-what">
        <div className="x-title">
          <span className="x-k">Harness</span>
          <HarnessId id={id} />
          <span className="x-tfor">for {targets.map((t) => TARGET_NAME[t]).join(', ')}</span>
        </div>
        <div className="x-facts">
          <span>
            <b>{tree.files.length}</b> files
          </span>
          <span>
            <b>{payload}</b> land in your repo
          </span>
          <span>
            <b>{tree.files.length - payload}</b> stay in the harness
          </span>
          <span title="Kept as mode 755 in the zip">
            <b>{exec}</b> executable
          </span>
          <a className="fb-link" href={href({ screen: 'compile' })}>
            See the files
          </a>
        </div>
      </div>
      <div className="x-acts">
        <Button kind="primary" onClick={() => download(zip, name)} title={id.drafting ? 'The unsaved draft: its name says draft and carries its hash' : 'The exact files of the preview, at harness paths'}>
          <Icon name="download" /> Download .zip
        </Button>
        <span className="x-size">
          <code>{name}</code> · {formatBytes(zip.length)}
          {id.drafting ? ' · unsaved draft' : ''}
        </span>
      </div>
    </section>
  );
}

/* ───────── dress stepper ───────── */

type Source = { kind: 'pasted' } | { kind: 'folder'; name: string; snap: TargetSnapshot } | { kind: 'sample'; snap: TargetSnapshot };
type StepN = 1 | 2 | 3 | 4;

/** Per-repo params (scope "target") and their defaults: they become `--set name=value`. */
function repoParams(doc: WorkflowFile) {
  return (doc.params ?? []).filter((p) => p.scope === 'target');
}

function Dress({ tree, doc, id, zipBase: zb, targets }: { tree: FileTree; doc: WorkflowFile; id: HarnessIdentity; zipBase: string; targets: TargetId[] }) {
  const [step, setStep] = useState<StepN>(1);
  const [plan, setPlan] = useState<DressPlan | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const params = repoParams(doc);
  const [values, setValues] = useState<Record<string, string>>({});
  const set = Object.fromEntries(params.map((p) => [p.name, values[p.name] ?? p.value ?? '']).filter(([, v]) => v !== ''));
  const harness = harnessDir(zb);
  const take = (p: DressPlan, s: Source) => {
    recordDress(projectScope(), p, s.kind === 'folder' ? s.name : s.kind === 'sample' ? 'Sample repo' : 'Pasted plan');
    setPlan(p);
    setSource(s);
    setStep(2);
  };
  // a changed workflow invalidates a plan made from the snapshot: re-plan on the new tree
  const live = useMemo(() => (plan && source && source.kind !== 'pasted' ? planFor(tree, source.snap, { set }) : plan), [plan, source, tree, JSON.stringify(set)]);
  const steps: Array<[StepN, string]> = [
    [1, 'Repo'],
    [2, 'Preview'],
    [3, 'Apply'],
    [4, 'Run it'],
  ];
  return (
    <section className="x-dress" aria-label="Dress: install on a repo">
      <header className="x-dh">
        <h2>
          Dress <span className="x-gloss">install on a repo</span>
        </h2>
        <ol className="x-stepper">
          {steps.map(([n, label]) => (
            <li key={n} className={n === step ? 'is-on' : n < step ? 'is-done' : ''}>
              <button type="button" disabled={(n === 2 || n === 3) && !live} onClick={() => setStep(n)} aria-current={n === step ? 'step' : undefined}>
                <span className="x-n">{n < step ? <Icon name="check" size={12} /> : n}</span>
                {label}
              </button>
            </li>
          ))}
        </ol>
        <span className="x-safe" title="Nothing is written by the browser. The CLI writes only with --apply, never overwrites a file the repo owns, and writes the lock last.">
          <Icon name="safe" size={14} /> dry run first · your files stay yours
        </span>
      </header>
      {step === 1 || (!live && step !== 4) ? (
        <RepoStep tree={tree} id={id} zipBase={zb} harness={harness} params={params} values={values} setValues={setValues} set={set} onPlan={take} />
      ) : null}
      {step === 2 && live ? <PreviewStep tree={tree} plan={live} source={source} onApply={() => setStep(3)} /> : null}
      {step === 3 && live ? <ApplyStep plan={live} harness={harness} set={set} onRun={() => setStep(4)} /> : null}
      {step === 4 ? <RunStep tree={tree} targets={targets} /> : null}
    </section>
  );
}

function RepoStep(props: {
  tree: FileTree;
  id: HarnessIdentity;
  zipBase: string;
  harness: string;
  params: NonNullable<WorkflowFile['params']>;
  values: Record<string, string>;
  setValues: (v: Record<string, string>) => void;
  set: Record<string, string>;
  onPlan: (p: DressPlan, s: Source) => void;
}) {
  const { tree, harness, params, values, setValues, set, onPlan } = props;
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const dry = `${commandFor('dress', { harness, set, json: true }).text} > ../plan.json`;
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
  return (
    <div className="x-target">
      <details className="x-setup">
        <summary>
          Commands run in your repo, with the FlowBench CLI from a FlowBench checkout (<code>{CLI}</code>). Set where it is once <Icon name="caret" size={12} className="x-caret" />
        </summary>
        <Cmd text={SETUP} note="It is not on npm: never run npx flowbench, that name is someone else's package." />
      </details>
      <ol className="x-cmds">
        <li>
          <Cmd label="Unzip the harness beside your repo (not inside it)" text={unzipCommand(zipName(props.id.name, props.id.version, props.id.drafting ? props.id.hash : undefined), props.zipBase)} />
        </li>
        {params.length ? (
          <li>
            <div className="x-cmd">
              <span className="x-l">Values for this repo</span>
              <div className="x-params">
                {params.map((p) => (
                  <label key={p.name} className="x-param">
                    <code>{p.name}</code>
                    <input className="fb-input is-mono" value={values[p.name] ?? p.value ?? ''} placeholder={p.value ? `default: ${p.value}` : 'no default'} onChange={(e) => setValues({ ...values, [p.name]: e.target.value })} aria-label={`Value of ${p.name} in this repo`} />
                    <span className="x-cnote">{p.description || 'Per repo'} · written once to .flowbench/config.env</span>
                  </label>
                ))}
              </div>
            </div>
          </li>
        ) : null}
        <li>
          <Cmd label="In your repo: the dry run. It writes nothing and saves the plan beside the repo" text={dry} />
        </li>
      </ol>
      <div className="x-ways">
        <div className="x-way">
          <h3>Paste the plan</h3>
          <textarea className="fb-area is-mono" rows={5} value={text} placeholder="The content of ../plan.json" onChange={(e) => setText(e.target.value)} aria-label="Dry-run plan as JSON" />
          <Button
            small
            disabled={!text.trim()}
            onClick={() => {
              const r = parsePlan(text);
              if (!r.ok) return setErr(r.message);
              setErr(null);
              onPlan(r.plan, { kind: 'pasted' });
            }}
          >
            Read the plan
          </Button>
        </div>
        <div className="x-or" aria-hidden>
          or
        </div>
        <div className="x-way">
          <h3>Pick the repo folder</h3>
          <p className="fb-note">Read-only. The plan is worked out here, in the browser; nothing is written.</p>
          <Button small disabled={!canPick} onClick={() => void pick()} title={canPick ? 'Choose the repo to dress (read-only)' : 'Needs a Chromium browser (Chrome, Edge)'}>
            Choose a folder…
          </Button>
          <button type="button" className="fb-link x-sample" onClick={() => onPlan(planFor(tree, sampleSnapshot(tree), { set }), { kind: 'sample', snap: sampleSnapshot(tree) })}>
            or try it on a sample repo
          </button>
        </div>
      </div>
      {err ? <div className="fb-callout is-err">{err}</div> : null}
    </div>
  );
}

function PreviewStep({ tree, plan, source, onApply }: { tree: FileTree; plan: DressPlan; source: Source | null; onApply: () => void }) {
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
  const where = source?.kind === 'folder' ? source.name : source?.kind === 'sample' ? 'Sample repo' : 'Pasted plan';
  const cons = useMemo(() => consequences(plan, snap?.files), [plan, snap]);
  const inRepo = tree.files.filter((f) => f.target).length;
  return (
    <div className="x-plan">
      <div className="x-psum">
        <span className="x-where">
          {where}
          {plan.previous ? <span className="x-prev"> · dressed with {plan.previous.version}{snap?.lock ? ` for ${normalizeLock(snap.lock).targets.map((t) => OWNER_TITLE(t)).join(', ')}` : ''}</span> : null}
        </span>
        <span className="x-line1">
          <b>Plan:</b> {planLine(plan)}
        </span>
        <span className="x-for" title={`Compile lists ${tree.files.length} files: ${inRepo} land in your repo (one row each here) and ${tree.files.length - inRepo} stay in the harness.`}>
          {plan.steps.length} files in your repo · for <code>#{shortHash(plan.harness.hash)}</code>
        </span>
      </div>
      {stale ? (
        <div className="fb-callout">
          This plan was made for the harness #{shortHash(plan.harness.hash)}; the preview is #{shortHash(tree.hash)}. Run the dry run again with this harness, so what you apply is what you previewed.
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
      <div className="x-pfoot">
        <span className="x-legend" data-label>
          <span className="x-act is-done"><b>+</b>create</span>
          <span className="x-act is-running"><b>~</b>update</span>
          <span className="x-act is-failed"><b>!</b>conflict</span>
          <span className="x-act is-quiet"><b>=</b>same</span>
        </span>
        <span className="fb-note">{conflicts ? `${conflicts} conflict${conflicts > 1 ? 's' : ''}: nothing is written for ${conflicts > 1 ? 'those paths' : 'that path'}; the new version lands beside it as .flowbench-new.` : plan.blockers.length ? 'Resolve the blockers first.' : 'Looks safe: your files stay yours.'}</span>
        <Button kind="primary" disabled={plan.blockers.length > 0 || stale} onClick={onApply}>
          Next: apply <Icon name="arrow" size={14} />
        </Button>
      </div>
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

function ApplyStep({ plan, harness, set, onRun }: { plan: DressPlan; harness: string; set: Record<string, string>; onRun: () => void }) {
  const cmd = commandFor('dress', { harness, set, apply: true }).text;
  const undo = commandFor('undress', { apply: true }).text;
  const branch = branchName(plan);
  const pr = prText(plan, undo);
  const n = plan.steps.filter(writes).length;
  return (
    <div className="x-apply">
      <ol className="x-cmds">
        <li>
          <Cmd label="On a new branch" text={`git switch -c ${branch}`} />
        </li>
        <li>
          <Cmd label={`Write the ${n} file${n === 1 ? '' : 's'}, then the lock`} text={cmd} note="--apply is what makes it write; without it the same command is the dry run." />
        </li>
        <li>
          <div className="x-cmd x-pr">
            <span className="x-l">Open a PR with this description</span>
            <details>
              <summary>Show the description</summary>
              <pre>{pr}</pre>
            </details>
            <div className="x-prb">
              <Copy text={pr} label="Copy description" />
              <Button small kind="ghost" onClick={() => download(pr, `${branch.replace(/\//g, '-')}-pr.md`, 'text/markdown')}>
                <Icon name="download" size={14} /> .md
              </Button>
            </div>
          </div>
        </li>
      </ol>
      <Cmd label="Undo any time (re-dressing a newer version merges with your edits using the lock)" text={undo} />
      <div className="x-afoot">
        <Button kind="primary" onClick={onRun}>
          Next: run it <Icon name="arrow" size={14} />
        </Button>
      </div>
    </div>
  );
}

/* ───────── run it ───────── */

function RunStep({ tree, targets }: { tree: FileTree; targets: TargetId[] }) {
  const entries = useMemo(() => runEntries(tree), [tree]);
  const runDir = runDirOf(tree);
  return (
    <div className="x-run">
      <section className="x-rsec">
        <h3>Check it</h3>
        <Cmd text={PREFLIGHT} note="In the dressed repo. Prints PREFLIGHT OK when every file is in place; then commit." />
        <Cmd text={commandFor('doctor').text} note="Also checks that each target's CLI is installed." />
      </section>
      <section className="x-rsec">
        <h3>Start it</h3>
        {entries.length ? (
          <table className="x-start">
            <tbody>
              {targets.flatMap((t) =>
                entries.map((e) => {
                  const s = startCommand(t, e);
                  return (
                    <tr key={`${t}-${e.command}`}>
                      <th scope="row">{TARGET_NAME[t]}</th>
                      <td>
                        <code>{s.cli}</code>
                      </td>
                      <td className="x-then">then type</td>
                      <td>
                        <code>{s.type}</code>
                      </td>
                      <td>
                        <Copy text={s.type.replace(' <request>', ' ')} />
                      </td>
                      <td className="x-wf">{entries.length > 1 ? e.workflow : null}</td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        ) : (
          <p className="fb-note">No workflow people can start: add a Trigger with a command.</p>
        )}
      </section>
      {entries.map((e) => (
        <section key={e.command} className="x-rsec">
          <h3>
            How a run of <code>{e.command}</code> goes
            <span className="x-src">from .flowbench/manifest.json</span>
          </h3>
          <RunStrip stops={e.stops} />
        </section>
      ))}
      <section className="x-rsec x-where">
        <h3>Where to watch it</h3>
        <p>
          Each run writes its artifacts, reports and log to <code>{runDir}</code> in the repo.
        </p>
      </section>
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
