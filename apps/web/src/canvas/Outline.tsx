/**
 * The Outline: the workflow as a keyboard editing surface (accessibility F1/F2, canvas F6), not a
 * read-only list. Every block is a row (kind glyph, name, agent, problems first); its ports and
 * their connections are sub-rows; order-only connections sit under the block. It follows the ARIA
 * tree pattern (one Tab stop, arrows move, Right/Left open and close), and the row in focus is the
 * selection on the canvas and in the inspector: one selection, never two.
 *
 * Actions on the focused row sit under the tree as real buttons, with keys: Enter inspect,
 * C connect, F2 rename, K change kind, Delete delete (with Undo).
 */
import { asShown, nameOf as stepNameOf } from '../store/names';
import { shownName, workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Connection, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { portify, removeConnection, removeStep, uniqueName, wfOf } from '../store/ops';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { pickThen } from '../inspector/common';
import { applyKind, KIND_LINE, KIND_WORD, switchOptions, type Origin } from '../inspector/connect';
import { roomForWire } from './actions';
import { ConnectForm, useConnectFlow } from '../inspector/ConnectForm';
import { focusRegion, useRegionKeys } from '../inspector/lock';
import { WireGlyph } from '../inspector/WireGlyph';
import '../inspector/inspector.css';

type Dir = 'in' | 'out';

interface Row {
  id: string;
  level: 1 | 2 | 3;
  type: 'step' | 'port' | 'conn';
  step: Step;
  parent?: string;
  dir?: Dir;
  port?: EffectivePort;
  /** Port rows: the block kind sets this port (not renamed or removed here). */
  fixed?: boolean;
  conn?: Connection;
  children: string[];
  err: number;
  warn: number;
}

const kindWord = (k: Step['kind']) => (k === 'workflow' ? 'Sub-workflow' : STEP[k].word);

/** Every row of the tree (all levels), blocks with problems first. */
function buildRows(doc: WorkflowFile, wfId: Slug, diags: ReturnType<typeof useDiagnostics>): { rows: Map<string, Row>; roots: string[] } {
  const wf = wfOf(doc, wfId);
  const rows = new Map<string, Row>();
  const roots: Array<{ id: string; i: number; e: number; w: number }> = [];
  if (!wf) return { rows, roots: [] };
  const ports = workflowPorts(wf, doc);
  wf.steps.forEach((s, i) => {
    const mine = diags.filter((d) => d.at.workflow === wfId && d.at.step === s.id);
    const sid = `s:${s.id}`;
    const step: Row = { id: sid, level: 1, type: 'step', step: s, children: [], err: mine.filter((d) => d.level === 'error').length, warn: mine.filter((d) => d.level === 'warning').length };
    rows.set(sid, step);
    roots.push({ id: sid, i, e: step.err, w: step.warn });
    const fixedKind = s.kind === 'check' || s.kind === 'workflow';
    const addPort = (p: EffectivePort, dir: Dir) => {
      const pid = `p:${s.id}:${dir}:${p.name}`;
      const pd = mine.filter((d) => d.at.port === p.name);
      const row: Row = { id: pid, level: 2, type: 'port', step: s, parent: sid, dir, port: p, fixed: fixedKind || p.fixed, children: [], err: pd.filter((d) => d.level === 'error').length, warn: pd.filter((d) => d.level === 'warning').length };
      rows.set(pid, row);
      step.children.push(pid);
      for (const c of wf.connections) {
        if (c.kind === 'after') continue;
        const on = dir === 'in' ? c.to.step === s.id && c.to.port === p.name : c.from.step === s.id && c.from.port === p.name;
        if (!on) continue;
        const cid = `c:${s.id}:${dir}:${p.name}:${c.id}`;
        const cd = diags.filter((d) => d.at.workflow === wfId && d.at.connection === c.id);
        rows.set(cid, { id: cid, level: 3, type: 'conn', step: s, parent: pid, dir, conn: c, children: [], err: cd.filter((d) => d.level === 'error').length, warn: cd.filter((d) => d.level === 'warning').length });
        row.children.push(cid);
      }
    };
    for (const p of ports.get(s.id)?.inputs ?? []) addPort(p, 'in');
    for (const p of ports.get(s.id)?.outputs ?? []) addPort(p, 'out');
    for (const c of wf.connections) {
      if (c.kind !== 'after' || (c.from.step !== s.id && c.to.step !== s.id)) continue;
      const dir: Dir = c.to.step === s.id ? 'in' : 'out';
      const cid = `c:${s.id}:${dir}:*:${c.id}`;
      rows.set(cid, { id: cid, level: 2, type: 'conn', step: s, parent: sid, dir, conn: c, children: [], err: 0, warn: 0 });
      step.children.push(cid);
    }
  });
  roots.sort((a, b) => b.e - a.e || b.w - a.w || a.i - b.i);
  return { rows, roots: roots.map((r) => r.id) };
}

/** A reference in a row: its type icon and its name, plain. */
function Ref({ kind, name }: { kind: 'agent' | 'artifact'; name: string }) {
  return (
    <span className="x-ref">
      <TypeIcon kind={{ entity: kind }} size={14} />
      <span className="x-t">{name}</span>
    </span>
  );
}

function Badge({ e, w }: { e: number; w: number }) {
  if (e) return <span className="x-b is-err"><Icon name="error" size={12} /> {e}</span>;
  if (w) return <span className="x-b is-warn"><Icon name="warn" size={12} /> {w}</span>;
  return null;
}

/** The disclosure mark of a row with children. */
const Caret = ({ open }: { open: boolean }) => <Icon name="caret" size={12} className={open ? 'is-open' : undefined} />;

export function Outline() {
  const doc = asShown(useEditor((s) => s.doc));
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const diags = useDiagnostics();
  const wf = wfOf(doc, wfId);
  const { rows, roots } = useMemo(() => buildRows(doc, wfId, diags), [doc, wfId, diags]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(sel?.kind === 'step' ? [`s:${sel.id}`] : []));
  const [closedPorts, setClosedPorts] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState<string | undefined>(undefined);
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const [kindFor, setKindFor] = useState<string | undefined>(undefined);
  const flow = useConnectFlow(wfId);
  const tree = useRef<HTMLUListElement>(null);
  const focusNext = useRef<string | undefined>(undefined);
  useRegionKeys();

  const isOpen = (r: Row) => (r.type === 'step' ? open.has(r.id) : r.type === 'port' ? r.children.length > 0 && !closedPorts.has(r.id) : false);
  const visible = useMemo(() => {
    const out: Row[] = [];
    const walk = (id: string) => {
      const r = rows.get(id);
      if (!r) return;
      out.push(r);
      if (isOpen(r)) r.children.forEach(walk);
    };
    roots.forEach(walk);
    return out;
  }, [rows, roots, open, closedPorts]);

  const current = (active && visible.find((r) => r.id === active)) || visible.find((r) => sel?.kind === 'step' && r.type === 'step' && r.step.id === sel.id) || visible[0];

  // The selection made elsewhere (canvas, inspector) moves the tree's row, without taking focus.
  useEffect(() => {
    if (!sel) return;
    const cur = active ? rows.get(active) : undefined;
    if (sel.kind === 'step') {
      if (cur && cur.step.id === sel.id && cur.type !== 'conn') return;
      setActive(`s:${sel.id}`);
      return;
    }
    if (cur?.conn?.id === sel.id) return;
    const c = wf?.connections.find((x) => x.id === sel.id);
    if (!c) return;
    const id = c.kind === 'after' ? `c:${c.from.step}:out:*:${c.id}` : `c:${c.from.step}:out:${c.from.port}:${c.id}`;
    setOpen((o) => (o.has(`s:${c.from.step}`) ? o : new Set([...o, `s:${c.from.step}`])));
    setActive(id);
  }, [sel]);

  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = undefined;
    tree.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  });

  const selectRow = (r: Row) => {
    const st = editor().getState();
    if (r.type === 'conn' && r.conn) st.select({ kind: 'connection', id: r.conn.id });
    else st.goToStep(wfId, r.step.id);
  };
  const moveTo = (r: Row | undefined, select = true) => {
    if (!r) return;
    setActive(r.id);
    focusNext.current = r.id;
    if (select) selectRow(r);
  };

  const nameOf = (id: Slug) => stepNameOf(doc, wfId, id);

  const del = (r: Row) =>
    editThen(() => {
      const st = editor().getState();
      const idx = visible.findIndex((x) => x.id === r.id);
      const inside = (x: Row): boolean => x.parent === r.id || (!!x.parent && inside(rows.get(x.parent)!));
      const after = visible.slice(idx + 1).find((x) => !inside(x)) ?? visible[idx - 1];
      if (r.type === 'step') {
        st.edit((d) => removeStep(d, wfId, r.step.id));
        st.toast(`Deleted ${kindWord(r.step.kind).toLowerCase()} "${shownName(r.step)}"`, true);
      } else if (r.type === 'conn' && r.conn) {
        const c = r.conn;
        st.edit((d) => {
          const w = wfOf(d, wfId);
          if (w) removeConnection(w, c.id);
        });
        st.toast(`Deleted the connection "${nameOf(c.from.step)}" → "${nameOf(c.to.step)}"`, true);
      } else if (r.type === 'port' && r.port && !r.fixed) {
        const key = r.dir === 'in' ? 'inputs' : 'outputs';
        const pname = r.port.name;
        st.edit((d) => {
          const w = wfOf(d, wfId);
          const s = w?.steps.find((x) => x.id === r.step.id) as { inputs?: Array<{ name: string }>; outputs?: Array<{ name: string }> } | undefined;
          if (!w || !s) return;
          s[key] = (s[key] ?? []).filter((x) => x.name !== pname);
          w.connections = w.connections.filter((c) => !(r.dir === 'in' ? c.to.step === r.step.id && c.to.port === pname : c.from.step === r.step.id && c.from.port === pname));
        });
        st.toast(`Removed ${r.dir === 'in' ? 'input' : 'output'} "${pname}" of "${shownName(r.step)}"`, true);
      } else return;
      st.select(null);
      if (after) moveTo(after, false);
      else tree.current?.focus();
    });

  const rename = (r: Row, v: string) =>
    editThen(() => {
      const st = editor().getState();
      if (r.type === 'step') {
        const name = v.trim();
        if (name && name !== shownName(r.step))
          st.edit((d) => {
            const s = wfOf(d, wfId)?.steps.find((x) => x.id === r.step.id);
            if (s) s.name = name;
          });
      } else if (r.type === 'port' && r.port && !r.fixed) {
        const old = r.port.name;
        const key = r.dir === 'in' ? 'inputs' : 'outputs';
        st.edit((d) => {
          const w = wfOf(d, wfId);
          const s = w?.steps.find((x) => x.id === r.step.id) as { inputs?: Array<{ name: string }>; outputs?: Array<{ name: string }> } | undefined;
          const port = s?.[key]?.find((x) => x.name === old);
          if (!w || !s || !port) return;
          const nn = uniqueName(portify(v), (s[key] ?? []).filter((x) => x !== port).map((x) => x.name), '_');
          if (nn === old) return;
          port.name = nn;
          for (const c of w.connections) {
            if (r.dir === 'in' && c.to.step === r.step.id && c.to.port === old) c.to.port = nn;
            if (r.dir === 'out' && c.from.step === r.step.id && c.from.port === old) c.from.port = nn;
          }
        });
      }
    });

  const originOf = (r: Row, dir?: Dir): Origin => (r.type === 'port' && r.port && r.dir ? { step: r.step.id, port: r.port.name, dir: r.dir } : { step: r.step.id, dir: dir ?? (r.step.kind === 'end' ? 'in' : 'out') });

  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    const r = current;
    if (!r) return;
    const i = visible.indexOf(r);
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case 'ArrowDown':
        stop();
        return moveTo(visible[i + 1]);
      case 'ArrowUp':
        stop();
        return moveTo(visible[i - 1]);
      case 'Home':
        stop();
        return moveTo(visible[0]);
      case 'End':
        stop();
        return moveTo(visible[visible.length - 1]);
      case 'ArrowRight':
        stop();
        if (r.children.length && !isOpen(r)) return r.type === 'step' ? setOpen(new Set([...open, r.id])) : setClosedPorts(new Set([...closedPorts].filter((x) => x !== r.id)));
        if (r.children.length) return moveTo(rows.get(r.children[0]!));
        return;
      case 'ArrowLeft':
        stop();
        if (isOpen(r)) {
          if (r.type === 'step') return setOpen(new Set([...open].filter((x) => x !== r.id)));
          return setClosedPorts(new Set([...closedPorts, r.id]));
        }
        if (r.parent) return moveTo(rows.get(r.parent));
        return;
      case 'Enter':
        stop();
        selectRow(r);
        return requestAnimationFrame(() => {
          const insp = document.querySelector<HTMLElement>('.fb-inspector');
          if (insp) focusRegion(insp);
        });
      case ' ':
        stop();
        return selectRow(r);
      case 'F2':
        stop();
        if (r.type === 'step' || (r.type === 'port' && !r.fixed)) setRenaming(r.id);
        return;
      case 'Delete':
      case 'Backspace':
        stop();
        return del(r);
      case 'Escape':
        return;
    }
    if (plain && (e.key === 'c' || e.key === 'C') && r.type !== 'conn') {
      stop();
      return flow.start(originOf(r));
    }
    if (plain && (e.key === 'k' || e.key === 'K') && r.type === 'conn') {
      stop();
      return setKindFor(r.id);
    }
  };

  if (!wf) return null;
  const at = current;

  const rowLabel = (r: Row): string => {
    if (r.type === 'step') {
      const ag = r.step.kind === 'agent' ? `, uses ${r.step.agent}` : '';
      return `${kindWord(r.step.kind)} ${shownName(r.step)}${ag}${r.err ? `, ${r.err} error${r.err > 1 ? 's' : ''}` : r.warn ? `, ${r.warn} warning${r.warn > 1 ? 's' : ''}` : ''}`;
    }
    if (r.type === 'port' && r.port) return `${r.dir === 'in' ? 'Input' : r.step.kind === 'gate' ? 'Decision' : 'Output'} ${r.port.name}${r.port.artifact ? `, ${r.port.artifact}` : ''}, ${r.children.length ? `${r.children.length} connection${r.children.length > 1 ? 's' : ''}` : 'not connected'}`;
    const c = r.conn!;
    const other = r.dir === 'in' ? c.from : c.to;
    return `${KIND_WORD[c.kind]} ${r.dir === 'in' ? 'from' : 'to'} ${nameOf(other.step)}${other.port ? ` · ${other.port}` : ''}`;
  };

  const renderRow = (r: Row) => {
    const on = at?.id === r.id;
    const selected = (r.type === 'conn' ? sel?.kind === 'connection' && sel.id === r.conn?.id : sel?.kind === 'step' && sel.id === r.step.id && r.type === 'step') || false;
    const kids = isOpen(r) ? r.children.map((c) => rows.get(c)).filter((x): x is Row => !!x) : [];
    let body;
    if (renaming === r.id) {
      body = (
        <input
          className="fb-input x-rename"
          aria-label={r.type === 'step' ? `New name for ${shownName(r.step)}` : `New name for ${r.port?.name}`}
          defaultValue={r.type === 'step' ? shownName(r.step) : r.port?.name}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              rename(r, e.currentTarget.value);
              setRenaming(undefined);
              focusNext.current = r.id;
            } else if (e.key === 'Escape') {
              setRenaming(undefined);
              focusNext.current = r.id;
            }
          }}
          onBlur={(e) => {
            if (renaming === r.id) {
              rename(r, e.currentTarget.value);
              setRenaming(undefined);
            }
          }}
        />
      );
    } else if (r.type === 'step') {
      const k = STEP[r.step.kind];
      body = (
        <>
          <span className="x-caret" aria-hidden>
            {r.children.length ? <Caret open={isOpen(r)} /> : null}
          </span>
          <TypeIcon kind={{ step: r.step.kind }} size={14} title={k.word} />
          <span className="x-t">{shownName(r.step)}</span>
          {r.step.kind === 'agent' && r.step.agent ? <Ref kind="agent" name={r.step.agent} /> : null}
          <Badge e={r.err} w={r.warn} />
        </>
      );
    } else if (r.type === 'port' && r.port) {
      body = (
        <>
          <span className="x-caret" aria-hidden>
            {r.children.length ? <Caret open={isOpen(r)} /> : null}
          </span>
          <span className="x-dir">{r.dir === 'in' ? 'in' : 'out'}</span>
          <code className="x-t">{r.port.name}</code>
          {r.port.artifact && r.port.artifact !== r.port.name ? <Ref kind="artifact" name={r.port.artifact} /> : null}
          {!r.children.length ? <span className="x-none">not connected</span> : null}
          <Badge e={r.err} w={r.warn} />
        </>
      );
    } else {
      const c = r.conn!;
      const other = r.dir === 'in' ? c.from : c.to;
      const os = wf.steps.find((s) => s.id === other.step);
      body = (
        <>
          <span className="x-arrow" aria-hidden>
            <Icon name="arrow" size={12} className={r.dir === 'in' ? 'is-back' : undefined} />
          </span>
          <span className="x-t">{os ? shownName(os) : other.step}</span>
          {other.port ? <code className="x-port">{other.port}</code> : null}
          <WireGlyph kind={c.kind} word={false} />
          {c.kind === 'loop' ? <span className="x-tries">≤{c.maxAttempts ?? 3}</span> : null}
          <Badge e={r.err} w={r.warn} />
        </>
      );
    }
    return (
      <li
        key={r.id}
        role="treeitem"
        data-row={r.id}
        aria-level={r.level}
        aria-label={renaming === r.id ? undefined : rowLabel(r)}
        aria-selected={selected}
        {...(r.children.length ? { 'aria-expanded': isOpen(r) } : {})}
        tabIndex={on ? 0 : -1}
        className={`x-row l${r.level}${on ? ' is-active' : ''}${selected ? ' is-on' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          if (renaming === r.id) return;
          if (r.children.length && (e.target as HTMLElement).closest('.x-caret')) {
            if (r.type === 'step') setOpen(new Set(isOpen(r) ? [...open].filter((x) => x !== r.id) : [...open, r.id]));
            else setClosedPorts(new Set(isOpen(r) ? [...closedPorts, r.id] : [...closedPorts].filter((x) => x !== r.id)));
          }
          moveTo(r);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (r.type === 'step') setOpen(new Set(isOpen(r) ? [...open].filter((x) => x !== r.id) : [...open, r.id]));
        }}
      >
        <div className="x-line">{body}</div>
        {kids.length ? <ul role="group">{kids.map(renderRow)}</ul> : null}
      </li>
    );
  };

  const kindRow = kindFor ? rows.get(kindFor) : undefined;

  return (
    <div className="fb-otree">
      <ul ref={tree} role="tree" aria-label={`Outline of ${wf.name}`} className="x-tree" onKeyDown={onKey} tabIndex={visible.length ? -1 : 0}>
        {roots.map((id) => rows.get(id)).filter((r): r is Row => !!r).map(renderRow)}
        {!roots.length ? <li className="x-empty">No blocks yet. Add one from Blocks.</li> : null}
      </ul>

      {at ? (
        <div className="fb-oacts" role="group" aria-label={`Actions for ${rowLabel(at)}`}>
          {flow.state ? (
            <ConnectForm
              doc={doc}
              wf={wfId}
              origin={flow.state.origin}
              other={flow.state.other}
              onDone={(id) => {
                flow.close();
                const c = wfOf(editor().getState().doc, wfId)?.connections.find((x) => x.id === id);
                if (c) {
                  const o = flow.state!.origin;
                  const stepRow = `s:${o.step}`;
                  setOpen((s) => new Set([...s, stepRow]));
                  const cid = c.kind === 'after' ? `c:${o.step}:${o.dir}:*:${c.id}` : `c:${o.step}:${o.dir}:${o.dir === 'out' ? c.from.port : c.to.port}:${c.id}`;
                  setActive(cid);
                  focusNext.current = cid;
                }
              }}
              onCancel={() => {
                flow.close();
                focusNext.current = at.id;
              }}
            />
          ) : kindRow?.conn ? (
            <KindChooser
              doc={doc}
              wf={wfId}
              conn={kindRow.conn}
              onDone={() => {
                setKindFor(undefined);
                focusNext.current = kindRow.id;
              }}
            />
          ) : (
            <>
              <div className="x-title">
                {at.type === 'step' ? shownName(at.step) : at.type === 'port' ? `${shownName(at.step)} · ${at.port?.name}` : `${nameOf(at.conn!.from.step)} → ${nameOf(at.conn!.to.step)}`}
              </div>
              <div className="x-btns">
                {at.type !== 'conn' && (at.type === 'step' ? at.step.kind !== 'end' : at.dir === 'out') ? (
                  <button type="button" className="fb-btn is-small" aria-keyshortcuts="C" onClick={() => flow.start(originOf(at, 'out'))}>
                    Connect to…
                  </button>
                ) : null}
                {at.type !== 'conn' && (at.type === 'step' ? at.step.kind !== 'trigger' : at.dir === 'in') ? (
                  <button type="button" className="fb-btn is-small" aria-keyshortcuts={at.type === 'port' || at.step.kind === 'end' ? 'C' : undefined} onClick={() => flow.start(originOf(at, 'in'))}>
                    Connect from…
                  </button>
                ) : null}
                {at.type === 'conn' ? (
                  <button type="button" className="fb-btn is-small" aria-keyshortcuts="K" onClick={() => setKindFor(at.id)}>
                    Change kind…
                  </button>
                ) : null}
                {at.type === 'port' && !at.fixed ? (
                  <button
                    type="button"
                    className="fb-btn is-small"
                    onClick={() =>
                      pickThen({
                        kind: 'artifact',
                        title: `What does ${at.port?.name} carry?`,
                        allowNew: true,
                        onPick: (name) =>
                          editor()
                            .getState()
                            .edit((d) => {
                              const s = wfOf(d, wfId)?.steps.find((x) => x.id === at.step.id) as { inputs?: Array<{ name: string; artifact?: string }>; outputs?: Array<{ name: string; artifact?: string }> } | undefined;
                              const p = s?.[at.dir === 'in' ? 'inputs' : 'outputs']?.find((x) => x.name === at.port?.name);
                              if (p) p.artifact = name;
                            }),
                      })
                    }
                  >
                    Change type…
                  </button>
                ) : null}
                {at.type === 'step' || (at.type === 'port' && !at.fixed) ? (
                  <button type="button" className="fb-btn is-small is-quiet" aria-keyshortcuts="F2" onClick={() => editThen(() => setRenaming(at.id))}>
                    Rename
                  </button>
                ) : null}
                {at.type !== 'port' || !at.fixed ? (
                  <button type="button" className="fb-btn is-small is-quiet x-del" aria-keyshortcuts="Delete" onClick={() => del(at)}>
                    {at.type === 'port' ? 'Remove port' : 'Delete'}
                  </button>
                ) : null}
              </div>
              <p className="x-keys">
                <kbd>↑↓</kbd> move · <kbd>Enter</kbd> inspect · {at.type === 'conn' ? <><kbd>K</kbd> kind</> : <><kbd>C</kbd> connect</>} · <kbd>F2</kbd> rename · <kbd>Del</kbd> delete
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Change a connection's kind from the Outline: each kind with its meaning or why it is refused. */
function KindChooser({ doc, wf, conn, onDone }: { doc: WorkflowFile; wf: Slug; conn: Connection; onDone: () => void }) {
  const opts = useMemo(() => switchOptions(doc, wf, conn), [doc, wf, conn]);
  const ref = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState(conn.kind);
  useEffect(() => ref.current?.querySelector<HTMLInputElement>('input:checked')?.focus(), []);
  return (
    <form
      ref={ref}
      className="fb-connect"
      aria-label="Change the connection's kind"
      onSubmit={(e) => {
        e.preventDefault();
        if (kind !== conn.kind)
          editThen(() => {
            editor()
              .getState()
              .edit((d) => {
                applyKind(d, wf, conn.id, kind);
                roomForWire(d, wf, conn.id);
              });
            editor().getState().toast(`Now ${KIND_WORD[kind].toLowerCase()}`, true);
          });
        onDone();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <fieldset>
        <legend>What does it do?</legend>
        {opts.map((k) => (
          <label key={k.kind} className={`x-opt${k.ok ? '' : ' is-off'}`}>
            <input type="radio" name="okind" data-free disabled={!k.ok} checked={kind === k.kind} onChange={() => setKind(k.kind)} />
            <span className="x-main">
              <WireGlyph kind={k.kind} />
            </span>
            <span className="x-why">{k.ok ? KIND_LINE[k.kind] : k.reason}</span>
          </label>
        ))}
      </fieldset>
      <div className="x-acts">
        <button type="submit" className="fb-btn is-small is-primary">
          Change
        </button>
        <button type="button" className="fb-btn is-small is-quiet" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
