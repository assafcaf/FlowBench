/**
 * Find a workflow by describing what you want to do (docs/search.md). One field, Spotlight-style,
 * on every page (the sidebar's Find row, ⌘K / Ctrl+K). Results come as you type, from the words
 * of every project's workflows (@flowbench/core search), each with the places its words were found.
 * "Ask <agent>" (⌘↵) hands the same workflows to the configured coding agent, which picks up to
 * three by meaning and says why in a sentence; it can only pick workflows that exist.
 * Patterns: macOS Spotlight / Raycast / Linear ⌘K (instant, keyboard first), Glean (answers say
 * where they come from), Algolia/Elastic hybrid (words first, meaning on top). Research:
 * /mnt/project-files/flowbench/search/research.md.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { buildIndex, RERANK_MAX, type Digest, type Reason, type SearchHit } from '@flowbench/core';
import { editor, useEditor } from '../store/editor';
import { projects, useProjects } from '../store/projects';
import { addWorkflow } from '../store/ops';
import { href, workflowHref } from '../store/route';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { BASE, claudeStatus } from '../claude/client';
import { catalogEntries } from './catalog';
import './find.css';

/* ───────── open / close, from anywhere ───────── */

export const finder = createStore<{ open: boolean; query: string }>()(() => ({ open: false, query: '' }));
export const openFinder = (query?: string) => finder.setState({ open: true, ...(query !== undefined ? { query } : {}) });
export const closeFinder = () => finder.setState({ open: false });

/** ⌘K / Ctrl+K opens the finder on every page (and closes it again). */
export function finderKeys(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return false;
  e.preventDefault();
  if (finder.getState().open) closeFinder();
  else openFinder();
  return true;
}

/* ───────── the agent's picks ───────── */

type Ask = { state: 'idle' } | { state: 'asking'; query: string } | { state: 'done'; query: string; picks: Array<{ key: string; why: string }>; none?: string } | { state: 'error'; query: string; error: string };

async function askAgent(query: string, candidates: Digest[], signal: AbortSignal): Promise<{ picks: Array<{ key: string; why: string }>; none?: string }> {
  const r = await fetch(`${BASE}/find`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, candidates }), signal });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; picks?: Array<{ key: string; why: string }>; none?: string };
  if (!r.ok || !j.ok) throw new Error(j.error ?? `The local app answered ${r.status}.`);
  return { picks: j.picks ?? [], ...(j.none ? { none: j.none } : {}) };
}

/** What the agent reads: the word matches first, then every other workflow, people-started first. */
export function candidatesFor(hits: SearchHit[], all: Digest[]): Digest[] {
  const seen = new Set(hits.map((h) => h.key));
  return [...hits.map((h) => h.digest), ...all.filter((d) => !seen.has(d.key))].slice(0, RERANK_MAX);
}

/** A name for a workflow made from a description: its first words, capitalised. */
export function nameFrom(query: string): string {
  const w = query.trim().replace(/[^\p{L}\p{N}\s-]/gu, '').split(/\s+/).filter(Boolean).slice(0, 5).join(' ');
  return w ? w[0]!.toUpperCase() + w.slice(1) : 'New workflow';
}

/* ───────── the dialog ───────── */

export function Finder() {
  const open = useStore(finder, (s) => s.open);
  return open ? <FinderDialog /> : null;
}

interface Row {
  key: string;
  digest: Digest;
  why?: string;
  reasons: Reason[];
}

function FinderDialog() {
  const query = useStore(finder, (s) => s.query);
  const doc = useEditor((s) => s.doc);
  const items = useProjects((r) => r.items);
  const current = useProjects((r) => r.current);
  const index = useMemo(() => buildIndex(catalogEntries()), [doc, items]);
  const [sel, setSel] = useState(0);
  const [ask, setAsk] = useState<Ask>({ state: 'idle' });
  const [agent, setAgent] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
    void claudeStatus().then((s) => setAgent(s.available ? (s.agentName ?? 'the assistant') : null));
    return () => stop.current?.abort();
  }, []);

  const q = query.trim();
  const hits = useMemo(() => (q ? index.search(query, { typing: true, limit: 8 }) : []), [index, query, q]);
  const all = useMemo(() => index.all(), [index]);
  const asked = ask.state !== 'idle' && ask.query === q;
  const picks = asked && ask.state === 'done' ? ask.picks : [];
  const byKey = useMemo(() => new Map([...all.map((d) => [d.key, d] as const)]), [all]);
  const rows: Row[] = useMemo(() => {
    const picked: Row[] = picks.flatMap((p) => {
      const d = byKey.get(p.key);
      return d ? [{ key: p.key, digest: d, why: p.why, reasons: [] }] : [];
    });
    const taken = new Set(picked.map((r) => r.key));
    const rest: Row[] = q ? hits.filter((h) => !taken.has(h.key)).map((h) => ({ key: h.key, digest: h.digest, reasons: h.reasons })) : all.filter((d) => d.startable).slice(0, 8).map((d) => ({ key: d.key, digest: d, reasons: [] }));
    return [...picked, ...rest];
  }, [picks, byKey, hits, all, q]);
  useEffect(() => setSel(0), [query, picks.length]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const go = (r: Row) => {
    const [pid] = r.key.split('/');
    closeFinder();
    const h = href({ screen: 'workflow', workflow: r.digest.workflow }, pid);
    if (location.hash === h) return;
    location.hash = h;
  };
  const runAsk = () => {
    if (!q || !agent || ask.state === 'asking') return;
    stop.current?.abort();
    const ctl = new AbortController();
    stop.current = ctl;
    setAsk({ state: 'asking', query: q });
    askAgent(q, candidatesFor(hits, all), ctl.signal).then(
      (r) => setAsk({ state: 'done', query: q, ...r }),
      (e: Error) => !ctl.signal.aborted && setAsk({ state: 'error', query: q, error: e.message }),
    );
  };
  const create = () => {
    const name = nameFrom(q);
    closeFinder();
    if (projects.getState().current !== current) return;
    let id: string | undefined;
    editThen(() =>
      editor().getState().edit((d) => {
        id = addWorkflow(d, name, true);
        const wf = d.workflows.find((w) => w.id === id);
        if (wf) wf.description = q;
      }),
    );
    if (id) location.hash = workflowHref(id);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      return closeFinder();
    }
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      setSel((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      setSel((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) runAsk();
      else if (rows[sel]) go(rows[sel]);
    }
  };

  const several = items.length > 1;
  const nothing = !!q && !rows.length && ask.state !== 'asking';
  return (
    <div className="fb-overlay fb-find-wrap" onMouseDown={(e) => e.target === e.currentTarget && closeFinder()}>
      <div className="fb-find" role="dialog" aria-modal="true" aria-label="Find a workflow" onKeyDown={onKey}>
        <label className="x-field">
          <Icon name="search" size={20} />
          <input
            ref={input}
            value={query}
            onChange={(e) => finder.setState({ query: e.target.value })}
            placeholder="Describe what you want to do"
            aria-label="Describe what you want to do"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="fb-find-list"
            aria-activedescendant={rows[sel] ? `fb-find-${sel}` : undefined}
            aria-autocomplete="list"
            spellCheck={false}
          />
          {agent && q ? (
            <button type="button" className="x-ask" onClick={runAsk} disabled={ask.state === 'asking'} title={`${agent} reads your workflows and picks the ones that fit (⌘↵)`}>
              <Icon name="assistant" size={14} />
              {ask.state === 'asking' && asked ? 'Asking…' : `Ask ${agent}`}
            </button>
          ) : null}
        </label>

        {asked && ask.state === 'asking' ? (
          <p className="x-note" role="status">
            <Icon name="running" size={14} className="x-spin" /> {agent} is reading {Math.min(all.length, RERANK_MAX)} workflows…
          </p>
        ) : asked && ask.state === 'error' ? (
          <p className="x-note is-err" role="status">
            <Icon name="error" size={14} /> {ask.error}
          </p>
        ) : asked && ask.state === 'done' && !ask.picks.length ? (
          <p className="x-note" role="status">
            <Icon name="assistant" size={14} /> {ask.none ?? `${agent} found no workflow that fits.`}
          </p>
        ) : null}

        {rows.length ? (
          <ul className="x-list" id="fb-find-list" role="listbox" ref={list} aria-label={q ? 'Workflows that match' : 'Workflows you can start'}>
            {!q ? <li className="x-gh" role="presentation">Workflows you can start</li> : null}
            {rows.map((r, i) => {
              const first = picks.length > 0 && i === 0;
              const firstRest = picks.length > 0 && i === picks.length;
              return (
                <Fragment key={r.key}>
                  {first ? (
                    <li className="x-gh" role="presentation">
                      {agent} picks
                    </li>
                  ) : null}
                  {firstRest ? (
                    <li className="x-gh" role="presentation">
                      Also matching your words
                    </li>
                  ) : null}
                  <li id={`fb-find-${i}`} data-i={i} role="option" aria-selected={i === sel} className={`x-row${i === sel ? ' is-on' : ''}`} onMouseMove={() => sel !== i && setSel(i)} onClick={() => go(r)}>
                    <TypeIcon kind={r.digest.startable ? { entity: 'workflow' } : { step: 'workflow' }} size={20} className="x-ic" />
                    <span className="x-main">
                      <span className="x-top">
                        <b>{hl(r.digest.name, r.reasons.find((x) => x.field === 'name')?.marks ?? [])}</b>
                        {r.digest.command ? <code>{r.digest.command}</code> : <span className="x-q">runs inside another workflow</span>}
                        {several && r.digest.project ? <span className="x-proj">{r.digest.project.name}</span> : null}
                      </span>
                      {r.why ? <span className="x-why">{r.why}</span> : <Why reasons={r.reasons} digest={r.digest} />}
                    </span>
                    {i === sel ? (
                      <span className="x-enter" aria-hidden>
                        Open ↵
                      </span>
                    ) : null}
                  </li>
                </Fragment>
              );
            })}
          </ul>
        ) : null}

        {nothing ? (
          <div className="x-empty">
            <p>No workflow mentions those words.{agent && !asked ? ` Ask ${agent} to look by meaning.` : ''}</p>
            <span className="x-acts">
              <button type="button" className="fb-btn is-small is-quiet" onClick={create}>
                <Icon name="add" size={14} /> New workflow for this
              </button>
            </span>
          </div>
        ) : null}
        {!all.length ? <p className="x-note">No workflows yet.</p> : null}

        <footer className="x-keys" aria-hidden>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> choose
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          {agent ? (
            <span>
              <kbd>⌘↵</kbd> ask {agent}
            </span>
          ) : null}
          <span>
            <kbd>esc</kbd> close
          </span>
        </footer>
      </div>
    </div>
  );
}

/** The matched words in bold, as they were written there. */
function hl(text: string, marks: string[]): ReactNode {
  if (!marks.length) return text;
  const re = new RegExp(`\\b(${marks.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'gi');
  const parts = text.split(re);
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p));
}

/** Why it matched: up to two places, each "where — the words around it". Without a query: its description. */
function Why({ reasons, digest }: { reasons: Reason[]; digest: Digest }) {
  const shown = reasons.filter((r) => r.field !== 'name').slice(0, 2);
  if (!shown.length) return digest.description ? <span className="x-sub">{digest.description}</span> : <span className="x-sub">{digest.steps.slice(0, 4).join(' · ')}</span>;
  return (
    <span className="x-sub">
      {shown.map((r, i) => (
        <span key={i} className="x-r">
          {r.snippet ? (
            <>
              {r.field === 'description' ? null : <span className="x-l">{r.label}</span>} {hl(r.snippet, r.marks)}
            </>
          ) : (
            hl(r.label, r.marks)
          )}
        </span>
      ))}
    </span>
  );
}

/** The sidebar's Find row. */
export function FindRow({ tip }: { tip: (label: string) => Record<string, string> }) {
  const open = useStore(finder, (s) => s.open);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button type="button" className={`x-item fb-findrow${open ? ' is-on' : ''}`} aria-haspopup="dialog" aria-expanded={open} aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} onClick={() => openFinder()} {...tip(`Find a workflow (${mac ? '⌘K' : 'Ctrl K'})`)}>
      <Icon name="search" className="x-g" />
      <span className="x-t">Find</span>
      <kbd className="x-kbd" aria-hidden>
        {mac ? '⌘K' : 'Ctrl K'}
      </kbd>
    </button>
  );
}
