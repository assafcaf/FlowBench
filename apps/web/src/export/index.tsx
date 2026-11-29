/**
 * Download or dress a repo (docs/03 §3.5). Download = the compiled tree as a .zip (the exact files
 * `flowbench compile` writes, exec bits kept) with its hash. Dress = a three-step stepper, safe by
 * default: (1) Target: copy the dry-run command, paste its --json, or pick the repo folder
 * read-only; (2) Plan: planDress's result, conflicts first, each row opens yours beside ours;
 * (3) Apply: the command that writes, a branch name and a PR description. The browser never
 * writes into a repo.
 */
import type { DressPlan, DressStep, FileTree, TargetSnapshot } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import type { MountProps } from '../shell/mounts';
import { href } from '../store/route';
import { Button } from '../ui/controls';
import { ProblemList } from '../validate/ProblemList';
import { OWNER_TITLE, TARGET_NAME, targetIds } from '../targets/targets';
import { normalizeLock, ownerOf } from '@flowbench/core';
import { compileDoc, lineDiff, shortHash } from '../preview/compile';
import { ACTION, branchName, orderSteps, parsePlan, planFor, planSummary, prText, sampleSnapshot, snapshotFromDir, writes, type DirLike } from './target';
import { download, formatBytes, zipName, zipTree } from './zip';
import './export.css';

export function DressExport({ doc, diagnostics, hasErrors }: MountProps) {
  if (hasErrors)
    return (
      <div className="fb-dx is-refused" data-mount="export">
        <div className="x-refuse">
          <h2>Fix the errors first</h2>
          <p className="fb-note">Nothing compiles while there are errors, so there is nothing to download or dress yet.</p>
          <ProblemList items={diagnostics.filter((d) => d.level === 'error')} />
        </div>
      </div>
    );
  const targets = targetIds(doc);
  const tree = compileDoc(doc, undefined, targets).tree!;
  return (
    <div className="fb-dx" data-mount="export" data-hash={tree.hash}>
      <p className="fb-note x-targets">
        For {targets.map((t) => TARGET_NAME[t]).join(', ')}. Change the targets in the root workflow's settings.
      </p>
      <DownloadBand tree={tree} name={doc.harness.name} version={doc.harness.version} />
      <Dress tree={tree} name={doc.harness.name} version={doc.harness.version} />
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
      {done ? '✓ Copied' : label}
    </Button>
  );
}

/* ───────── download ───────── */

function DownloadBand({ tree, name, version }: { tree: FileTree; name: string; version: string }) {
  const zip = useMemo(() => zipTree(tree), [tree]);
  const exec = tree.files.filter((f) => f.executable).length;
  const payload = tree.files.filter((f) => f.target).length;
  return (
    <section className="x-dl" aria-label="Download">
      <div className="x-pkg" aria-hidden>
        <span>⧉</span>
      </div>
      <div className="x-what">
        <div className="x-title">
          <b>{zipName(name, version)}</b>
          <span className="x-size">{formatBytes(zip.length)}</span>
        </div>
        <div className="x-facts">
          <span>
            <b>{tree.files.length}</b> files
          </span>
          <span>
            <b>{payload}</b> land in the repo
          </span>
          <span title="Kept as mode 755 in the zip">
            <b>{exec}</b> executable
          </span>
          <span className="x-inc">
            with <code>harness.json</code> + <code>harness.lock.json</code>
          </span>
        </div>
      </div>
      <div className="x-hashbox" title={`Tree hash ${tree.hash}: the zip, the CLI's compile and a dressed repo's lock carry this exact hash`}>
        <span className="x-l">tree hash</span>
        <code>{tree.hash.slice(0, 16)}…</code>
        <Copy text={tree.hash} />
      </div>
      <div className="x-acts">
        <a className="fb-link" href={href({ screen: 'compile' })}>
          See the files
        </a>
        <Button kind="primary" onClick={() => download(zip, zipName(name, version))} title="The exact files of the preview, at harness paths">
          ↧ Download .zip
        </Button>
      </div>
    </section>
  );
}

/* ───────── dress stepper ───────── */

type Source = { kind: 'pasted' } | { kind: 'folder'; name: string; snap: TargetSnapshot } | { kind: 'sample'; snap: TargetSnapshot };

function Dress({ tree, name, version }: { tree: FileTree; name: string; version: string }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [plan, setPlan] = useState<DressPlan | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const dir = `./${name}-${version}`;
  const take = (p: DressPlan, s: Source) => {
    setPlan(p);
    setSource(s);
    setStep(2);
  };
  // a changed workflow invalidates a plan made from the snapshot: re-plan on the new tree
  const live = useMemo(() => (plan && source && source.kind !== 'pasted' ? planFor(tree, source.snap) : plan), [plan, source, tree]);
  const steps: Array<[1 | 2 | 3, string]> = [
    [1, 'Target'],
    [2, 'Plan'],
    [3, 'Apply'],
  ];
  return (
    <section className="x-dress" aria-label="Dress a repo">
      <header className="x-dh">
        <h2>Dress a repo</h2>
        <ol className="x-stepper">
          {steps.map(([n, label]) => (
            <li key={n} className={n === step ? 'is-on' : n < step ? 'is-done' : ''}>
              <button type="button" disabled={n > 1 && !live} onClick={() => setStep(n)} aria-current={n === step ? 'step' : undefined}>
                <span className="x-n">{n < step ? '✓' : n}</span>
                {label}
              </button>
            </li>
          ))}
        </ol>
        <span className="x-safe" title="Nothing is written by the browser. The CLI writes only after a dry run, never overwrites a file the repo owns, and writes the lock last.">
          <span aria-hidden>⛨</span> dry run first · your files stay yours
        </span>
      </header>
      {step === 1 || !live ? <Target tree={tree} dir={dir} onPlan={take} /> : null}
      {step === 2 && live ? <Plan tree={tree} plan={live} source={source} onApply={() => setStep(3)} /> : null}
      {step === 3 && live ? <Apply plan={live} dir={dir} /> : null}
    </section>
  );
}

function Target({ tree, dir, onPlan }: { tree: FileTree; dir: string; onPlan: (p: DressPlan, s: Source) => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const cmd = `npx flowbench dress . --harness ${dir} --dry-run --json > plan.json`;
  const canPick = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  const pick = async () => {
    try {
      const h = (await (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirLike> }).showDirectoryPicker({ mode: 'read' })) as DirLike;
      const snap = await snapshotFromDir(h, tree);
      onPlan(planFor(tree, snap), { kind: 'folder', name: h.name, snap });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr(`Could not read that folder: ${(e as Error).message}`);
    }
  };
  return (
    <div className="x-target">
      <div className="x-cmd">
        <span className="x-l">In the repo, after unzipping the harness next to it</span>
        <div className="x-line">
          <code>{cmd}</code>
          <Copy text={cmd} />
        </div>
      </div>
      <div className="x-ways">
        <div className="x-way">
          <h3>
            <span aria-hidden>⎘</span> Paste the plan
          </h3>
          <textarea className="fb-area is-mono" rows={6} value={text} placeholder="{ &quot;harness&quot;: …, &quot;steps&quot;: [ … ] }" onChange={(e) => setText(e.target.value)} aria-label="Dry-run plan as JSON" />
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
          <h3>
            <span aria-hidden>▢</span> Pick the repo folder
          </h3>
          <p className="fb-note">Read-only. The plan is worked out here, in the browser; nothing is written.</p>
          <Button small disabled={!canPick} onClick={() => void pick()} title={canPick ? 'Choose the repo to dress (read-only)' : 'Needs a Chromium browser (Chrome, Edge)'}>
            Choose a folder…
          </Button>
          <button type="button" className="fb-link x-sample" onClick={() => onPlan(planFor(tree, sampleSnapshot(tree)), { kind: 'sample', snap: sampleSnapshot(tree) })}>
            or try it on a sample repo
          </button>
        </div>
      </div>
      {err ? <div className="fb-callout is-err">{err}</div> : null}
    </div>
  );
}

function Plan({ tree, plan, source, onApply }: { tree: FileTree; plan: DressPlan; source: Source | null; onApply: () => void }) {
  const rows = useMemo(() => {
    const o = orderSteps(plan.steps);
    const rank = (p: string) => { const w = ownerOf(p); return w === 'shared' ? 0 : ['claude', 'codex', 'pi'].indexOf(w) + 1 || 9; };
    return o.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.path) - rank(b.r.path) || a.i - b.i).map((x) => x.r);
  }, [plan]);
  const multiOwner = new Set(rows.map((r) => ownerOf(r.path))).size > 1;
  const [open, setOpen] = useState<string | null>(() => rows.find((r) => r.action === 'conflict')?.path ?? rows.find(writes)?.path ?? null);
  const stale = plan.harness.hash !== tree.hash;
  const conflicts = plan.summary.conflict ?? 0;
  const sel = rows.find((r) => r.path === open);
  const snap = source && source.kind !== 'pasted' ? source.snap : undefined;
  const where = source?.kind === 'folder' ? source.name : source?.kind === 'sample' ? 'sample repo' : 'pasted plan';
  return (
    <div className="x-plan">
      <div className="x-psum">
        <span className="x-where">
          {where}
          {plan.previous ? <span className="x-prev"> · dressed with {plan.previous.version}{snap?.lock ? ` for ${normalizeLock(snap.lock).targets.map((t) => OWNER_TITLE(t)).join(', ')}` : ''}</span> : null}
        </span>
        {planSummary(plan).map(({ action, n }) => (
          <span key={action} className={`x-act is-${ACTION[action].tone}`}>
            <b aria-hidden>{ACTION[action].glyph}</b>
            {n} {ACTION[action].word.toLowerCase()}
          </span>
        ))}
        <span className="x-for">
          for <code>#{shortHash(plan.harness.hash)}</code>
        </span>
      </div>
      {stale ? (
        <div className="fb-callout">
          This plan was made for the harness #{shortHash(plan.harness.hash)}; the preview is #{shortHash(tree.hash)}. Run the dry run again with this harness, so what you apply is what you previewed.
        </div>
      ) : null}
      {plan.blockers.map((b) => (
        <div key={b} className="fb-callout is-err">
          ✗ {b}
        </div>
      ))}
      <div className="x-pbody">
        <ul className="x-rows" aria-label="Plan">
          {rows.map((r, i) => (
            <li key={r.path}>
              {multiOwner && (i === 0 || ownerOf(rows[i - 1]!.path) !== ownerOf(r.path)) ? <div className="x-owner">{OWNER_TITLE(ownerOf(r.path))}</div> : null}
              <button type="button" className={`x-row${open === r.path ? ' is-on' : ''}`} onClick={() => setOpen(r.path)} title={r.reason}>
                <span className={`x-act is-${ACTION[r.action].tone}`}>
                  <b aria-hidden>{ACTION[r.action].glyph}</b>
                  {ACTION[r.action].word}
                </span>
                <code className="x-p">{r.path}</code>
                {r.action !== 'create' && r.action !== 'skip' ? <span className="x-why">{r.reason}</span> : null}
              </button>
            </li>
          ))}
        </ul>
        <SideBySide step={sel} yours={sel ? snap?.files[sel.path] : undefined} ours={sel ? (sel.content ?? tree.files.find((f) => f.target === sel.path)?.content) : undefined} known={!!snap} />
      </div>
      <div className="x-pfoot">
        <span className="fb-note">{conflicts ? `${conflicts} conflict${conflicts > 1 ? 's' : ''}: nothing is written for ${conflicts > 1 ? 'those paths' : 'that path'}; the new version lands beside it as .flowbench-new.` : plan.blockers.length ? 'Resolve the blockers first.' : 'Looks safe: your files stay yours.'}</span>
        <Button kind="primary" disabled={plan.blockers.length > 0 || stale} onClick={onApply}>
          Next: apply →
        </Button>
      </div>
    </div>
  );
}

function SideBySide({ step, yours, ours, known }: { step?: DressStep; yours?: string; ours?: string; known: boolean }) {
  if (!step) return <div className="x-sbs is-empty">Pick a file to see yours beside the new one.</div>;
  const d = yours !== undefined && ours !== undefined ? lineDiff(yours, ours) : null;
  const left: Array<{ t: string; op: string } | null> = [];
  const right: Array<{ t: string; op: string } | null> = [];
  if (d) {
    // pair runs of − and + side by side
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
  const col = (title: string, rows: Array<{ t: string; op: string } | null> | null, text: string | undefined, none: string) => (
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
        <span className={`x-act is-${ACTION[step.action].tone}`}>
          <b aria-hidden>{ACTION[step.action].glyph}</b>
          {ACTION[step.action].word}
        </span>
      </div>
      <div className="x-cols">
        {col('Yours', d ? left : null, yours, known ? 'Not in the repo yet' : 'Pick the folder to compare')}
        {col(step.action === 'keep' || step.action === 'skip' ? 'Ours (not written)' : 'After the dress', d ? right : null, ours, 'Nothing is written')}
      </div>
    </div>
  );
}

function Apply({ plan, dir }: { plan: DressPlan; dir: string }) {
  const cmd = `npx flowbench dress . --harness ${dir}`;
  const branch = branchName(plan);
  const pr = prText(plan);
  const n = plan.steps.filter(writes).length;
  return (
    <div className="x-apply">
      <div className="x-cmd">
        <span className="x-l">1 · On a new branch</span>
        <div className="x-line">
          <code>git switch -c {branch}</code>
          <Copy text={`git switch -c ${branch}`} />
        </div>
      </div>
      <div className="x-cmd">
        <span className="x-l">
          2 · Write the {n} file{n === 1 ? '' : 's'} and the lock (last)
        </span>
        <div className="x-line">
          <code>{cmd}</code>
          <Copy text={cmd} />
        </div>
      </div>
      <div className="x-cmd x-pr">
        <span className="x-l">3 · Open a PR with this description</span>
        <pre>{pr}</pre>
        <div className="x-prb">
          <Copy text={pr} label="Copy description" />
          <Button small kind="ghost" onClick={() => download(pr, `${branch.replace(/\//g, '-')}-pr.md`, 'text/markdown')}>
            ↧ .md
          </Button>
        </div>
      </div>
      <p className="fb-note">Undo any time with <code>npx flowbench undress .</code> · re-dressing with a newer version merges with your edits using the lock.</p>
    </div>
  );
}
