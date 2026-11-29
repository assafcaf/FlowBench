/**
 * A block's connections, by port: one row per port (name, type when it differs, the blocks at the
 * other end), its problem as the row's state, and a ⋯ menu for Connect, Change type, Rename,
 * Remove while drafting. An unconnected port offers Connect right on the row.
 */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Connection, Port, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useEffect, useRef, useState } from 'react';
import { editor } from '../store/editor';
import { portify, uniqueName, wfOf } from '../store/ops';
import { CommitInput } from '../ui/controls';
import { Icon, TypeIcon } from '../ui/Icon';
import { useDiagnostics } from '../validate/diagnostics';
import { AddButton, editStep, pickThen, useLocked } from './common';
import type { Origin } from './connect';
import { ConnectForm, useConnectFlow } from './ConnectForm';
import { WireGlyph } from './WireGlyph';

type Flow = ReturnType<typeof useConnectFlow>;

const sameOrigin = (a: Origin | undefined, b: Origin) => !!a && a.step === b.step && a.port === b.port && a.dir === b.dir;
const connectKey = (o: Origin) => `${o.dir}:${o.port ?? '*'}`;

/** Focus back on the port's menu (or its Connect button) after a form or menu closes. */
function refocus(o: Origin) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.fb-inspector [data-connect="${connectKey(o)}"]`)?.focus());
}

/** One connection on a port: the block at the other end (and its port); opens the connection. */
function ConnRow({ doc, wf, c, dir, lead }: { doc: WorkflowFile; wf: Slug; c: Connection; dir: 'in' | 'out'; lead?: boolean }) {
  const w = wfOf(doc, wf);
  const otherId = dir === 'in' ? c.from.step : c.to.step;
  const other = w?.steps.find((s) => s.id === otherId);
  const otherPort = dir === 'in' ? c.from.port : c.to.port;
  return (
    <li>
      <button type="button" className="x-peer" onClick={() => editor().getState().select({ kind: 'connection', id: c.id })}>
        {lead ? <span className="x-lead">{dir === 'in' ? 'After' : 'Before'}</span> : <span className="sr">{dir === 'in' ? 'from' : 'to'}</span>}
        {other ? <TypeIcon kind={{ step: other.kind }} size={14} /> : null}
        <span className="x-n">{other?.name ?? otherId}</span>
        {otherPort ? <code>{otherPort}</code> : null}
        {c.kind !== 'handoff' && !lead ? <WireGlyph kind={c.kind} word={false} /> : null}
        {c.kind === 'loop' ? <span className="x-tries">{c.maxAttempts ?? 3} tries</span> : null}
      </button>
    </li>
  );
}

interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
}

/** A small ⋯ menu (APG menu button): arrows move, Escape closes and returns focus. */
function PortMenu({ label, items, connectKey: ck }: { label: string; items: MenuItem[]; connectKey: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  return (
    <span className="fb-pmenu">
      <button ref={btn} type="button" className="x-more" data-connect={ck} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" size={16} />
      </button>
      {open ? (
        <div
          ref={box}
          role="menu"
          aria-label={label}
          className="x-menu"
          onKeyDown={(e) => {
            const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
            const i = all.indexOf(document.activeElement as HTMLElement);
            if (e.key === 'Escape' || e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
            }
          }}
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={it.danger ? 'is-danger' : ''}
              onClick={() => {
                setOpen(false);
                it.run();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}

function PortRow({ doc, wf, step, p, dir, editable, flow }: { doc: WorkflowFile; wf: Slug; step: Step; p: EffectivePort; dir: 'in' | 'out'; editable: boolean; flow: Flow }) {
  const locked = useLocked();
  const [renaming, setRenaming] = useState(false);
  const key = dir === 'in' ? 'inputs' : 'outputs';
  const w = wfOf(doc, wf);
  const conns = (w?.connections ?? []).filter((c) => c.kind !== 'after' && (dir === 'in' ? c.to.step === step.id && c.to.port === p.name : c.from.step === step.id && c.from.port === p.name));
  const diags = useDiagnostics().filter((d) => d.at.workflow === wf && d.at.step === step.id && d.at.port === p.name);
  const origin: Origin = { step: step.id, port: p.name, dir };
  const connectWord = dir === 'in' ? 'Connect from…' : conns.length ? 'Connect to another…' : 'Connect to…';
  const open = flow.state && sameOrigin(flow.state.origin, origin);
  const items: MenuItem[] = [{ label: connectWord, run: () => flow.start(origin) }];
  if (editable) {
    items.push({
      label: p.artifact ? 'Change type…' : 'Pick a type…',
      run: () =>
        pickThen({
          kind: 'artifact',
          title: `What does ${p.name} carry?`,
          allowNew: true,
          onPick: (name) =>
            editStep(wf, step.id, (s) => {
              const port = s[key]?.find((x) => x.name === p.name);
              if (port) port.artifact = name;
            }),
        }),
    });
    items.push({ label: 'Rename', run: () => setRenaming(true) });
    if (dir === 'in')
      items.push({
        label: p.required ? 'Make optional' : 'Make required',
        run: () =>
          editStep(wf, step.id, (s) => {
            const port = s.inputs?.find((x) => x.name === p.name);
            if (!port) return;
            if (p.required) port.required = false;
            else delete port.required;
          }),
      });
    items.push({
      label: 'Remove',
      danger: true,
      run: () => {
        editStep(wf, step.id, (s, d) => {
          s[key] = (s[key] ?? []).filter((x) => x.name !== p.name);
          const ww = wfOf(d, wf);
          if (ww) ww.connections = ww.connections.filter((c) => !(dir === 'in' ? c.to.step === s.id && c.to.port === p.name : c.from.step === s.id && c.from.port === p.name));
        });
        editor().getState().toast(`Removed ${dir === 'in' ? 'input' : 'output'} "${p.name}"${conns.length ? ' and its connections' : ''}`, true);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector .fb-ports h3')?.focus());
      },
    });
  }
  const rename = (v: string) => {
    setRenaming(false);
    const n = portify(v);
    editStep(wf, step.id, (s, d) => {
      const list = s[key] ?? [];
      const port = list.find((x) => x.name === p.name);
      if (!port || n === p.name) return;
      const nn = uniqueName(n, list.map((x) => x.name), '_');
      port.name = nn;
      for (const c of wfOf(d, wf)?.connections ?? []) {
        if (dir === 'in' && c.to.step === s.id && c.to.port === p.name) c.to.port = nn;
        if (dir === 'out' && c.from.step === s.id && c.from.port === p.name) c.from.port = nn;
      }
    });
    refocus(origin);
  };
  const err = diags.find((d) => d.level === 'error') ?? diags[0];
  return (
    <li className={`fb-prt${err ? (err.level === 'error' ? ' is-err' : ' is-warn') : ''}`}>
      <div className="x-top">
        <span className="x-pn">
          {p.artifact ? <TypeIcon kind={{ entity: 'artifact' }} size={14} /> : null}
          {renaming ? (
            <CommitInput mono ariaLabel={`Name of ${dir === 'in' ? 'input' : 'output'} ${p.name}`} value={p.name} onCommit={rename} />
          ) : (
            <code>{p.name}</code>
          )}
          {p.artifact && p.artifact !== p.name ? <span className="x-type">{p.artifact}</span> : !p.artifact ? <span className="x-type">no type</span> : null}
          {dir === 'in' && !p.required ? <span className="x-type">optional</span> : null}
        </span>
        <ul className="x-peers" aria-label={`Connections ${dir === 'in' ? 'into' : 'from'} ${p.name}`}>
          {conns.map((c) => (
            <ConnRow key={c.id} doc={doc} wf={wf} c={c} dir={dir} />
          ))}
        </ul>
        {!locked ? <PortMenu label={`${p.name}: actions`} items={items} connectKey={connectKey(origin)} /> : null}
      </div>
      {err ? (
        <p className="x-state">
          <Icon name={err.level === 'error' ? 'error' : 'warn'} size={14} /> {err.message}
        </p>
      ) : !conns.length ? (
        <p className="x-state is-quiet">Not connected</p>
      ) : null}
      {!conns.length && !locked && !open ? (
        <button type="button" className="fb-btn is-quiet is-small x-connect" onClick={() => flow.start(origin)}>
          {connectWord}
        </button>
      ) : null}
      {open && flow.state ? (
        <ConnectForm
          doc={doc}
          wf={wf}
          origin={origin}
          other={flow.state.other}
          onDone={() => {
            flow.close();
            refocus(origin);
          }}
          onCancel={() => {
            flow.close();
            refocus(origin);
          }}
        />
      ) : null}
    </li>
  );
}

export function PortsEditor({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  const locked = useLocked();
  const w = wfOf(doc, wf);
  const eff = w ? workflowPorts(w, doc.library).get(step.id) : undefined;
  const flow = useConnectFlow(wf);
  const fixed = step.kind === 'check' || step.kind === 'workflow';
  const after = (w?.connections ?? []).filter((c) => c.kind === 'after' && (c.from.step === step.id || c.to.step === step.id));
  const add = (dir: 'in' | 'out') =>
    pickThen({
      kind: 'artifact',
      title: dir === 'in' ? 'What does this block take in?' : 'What does this block give out?',
      allowNew: true,
      onPick: (artifact) =>
        editStep(wf, step.id, (s) => {
          const key = dir === 'in' ? 'inputs' : 'outputs';
          const list: Port[] = (s[key] ??= []);
          list.push({ name: uniqueName(portify(artifact), list.map((x) => x.name), '_'), artifact });
        }),
    });
  const group = (dir: 'in' | 'out', title: string, ports: EffectivePort[], canAdd: boolean) =>
    ports.length || (canAdd && !locked) ? (
      <section className="fb-ports" aria-label={title}>
        <h3 className="fb-sech" tabIndex={-1}>
          {title}
        </h3>
        {ports.length ? (
          <ul>
            {ports.map((p) => (
              <PortRow key={p.name} doc={doc} wf={wf} step={step} p={p} dir={dir} editable={!fixed && !p.fixed} flow={flow} />
            ))}
          </ul>
        ) : null}
        {canAdd && !locked ? <AddButton onClick={() => add(dir)}>{dir === 'in' ? 'Add input…' : 'Add output…'}</AddButton> : null}
      </section>
    ) : null;
  return (
    <>
      {step.kind !== 'trigger' ? group('in', 'Inputs', eff?.inputs ?? [], !fixed) : null}
      {step.kind !== 'end' ? group('out', step.kind === 'gate' ? 'Decisions' : 'Outputs', eff?.outputs ?? [], !fixed && step.kind !== 'gate') : null}
      {after.length ? (
        <section className="fb-ports" aria-label="Order">
          <h3 className="fb-sech">Order</h3>
          <ul className="x-peers is-list">
            {after.map((c) => (
              <ConnRow key={c.id} doc={doc} wf={wf} c={c} dir={c.to.step === step.id ? 'in' : 'out'} lead />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
