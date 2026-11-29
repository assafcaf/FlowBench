/**
 * Inputs and outputs of a block: each port with its artifact type (picked, never typed), what is
 * wired to it, its problems next to it, and Connect… (accessibility F1: connect without a drag).
 */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Connection, Port, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { editor, useEditor } from '../store/editor';
import { portify, removeConnection, uniqueName, wfOf } from '../store/ops';
import { Chip } from '../ui/Chip';
import { CommitInput } from '../ui/controls';
import { ICON } from '../ui/icons';
import { STEP } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { AddButton, editDoc, editStep, pickThen } from './common';
import type { Origin } from './connect';
import { ConnectForm, useConnectFlow } from './ConnectForm';
import { WireGlyph } from './WireGlyph';

type Flow = ReturnType<typeof useConnectFlow>;

const sameOrigin = (a: Origin | undefined, b: Origin) => !!a && a.step === b.step && a.port === b.port && a.dir === b.dir;
const connectKey = (o: Origin) => `${o.dir}:${o.port ?? '*'}`;

/** Refocuses a port's Connect button after the form closes (the form unmounts with focus in it). */
function refocus(o: Origin) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.fb-inspector [data-connect="${connectKey(o)}"]`)?.focus());
}

/** One connection on a port, as a row: the block at the other end, its port and kind. */
function ConnRow({ doc, wf, c, dir }: { doc: WorkflowFile; wf: Slug; c: Connection; dir: 'in' | 'out' }) {
  const w = wfOf(doc, wf);
  const otherId = dir === 'in' ? c.from.step : c.to.step;
  const other = w?.steps.find((s) => s.id === otherId);
  const otherPort = dir === 'in' ? c.from.port : c.to.port;
  const name = other?.name ?? otherId;
  return (
    <li className="x-conn">
      <button type="button" className="x-go" onClick={() => editor().getState().select({ kind: 'connection', id: c.id })} title="Show this connection">
        <span className="x-dir" aria-hidden>
          {dir === 'in' ? '←' : '→'}
        </span>
        <span className="sr">{dir === 'in' ? 'from' : 'to'}</span>
        {other ? (
          <span className="x-g" style={{ color: STEP[other.kind].hue }} aria-hidden>
            {STEP[other.kind].glyph}
          </span>
        ) : null}
        <span className="x-n">{name}</span>
        {otherPort ? <code>{otherPort}</code> : null}
        <WireGlyph kind={c.kind} word={c.kind !== 'handoff'} />
        {c.kind === 'loop' ? <span className="x-tries">≤{c.maxAttempts ?? 3}</span> : null}
      </button>
      <button
        type="button"
        className="fb-x"
        aria-label={`Remove the connection ${dir === 'in' ? 'from' : 'to'} ${name}`}
        title="Remove this connection"
        onClick={() => {
          editDoc((d) => {
            const ww = wfOf(d, wf);
            if (ww) removeConnection(ww, c.id);
          });
          editor().getState().toast(`Removed the connection ${dir === 'in' ? 'from' : 'to'} "${name}"`, true);
        }}
      >
        {ICON.close}
      </button>
    </li>
  );
}

function ConnectSlot({ doc, wf, origin, flow, label }: { doc: WorkflowFile; wf: Slug; origin: Origin; flow: Flow; label: string }) {
  const open = flow.state && sameOrigin(flow.state.origin, origin);
  return (
    <>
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
      <button type="button" className="fb-link x-connect" data-connect={connectKey(origin)} onClick={() => flow.start(origin)}>
        {label}
      </button>
    </>
  );
}

function PortRow({ doc, wf, step, p, dir, editable, flow }: { doc: WorkflowFile; wf: Slug; step: Step; p: EffectivePort; dir: 'in' | 'out'; editable: boolean; flow: Flow }) {
  const key = dir === 'in' ? 'inputs' : 'outputs';
  const w = wfOf(doc, wf);
  const conns = (w?.connections ?? []).filter((c) => c.kind !== 'after' && (dir === 'in' ? c.to.step === step.id && c.to.port === p.name : c.from.step === step.id && c.from.port === p.name));
  const diags = useDiagnostics().filter((d) => d.at.workflow === wf && d.at.step === step.id && d.at.port === p.name);
  const origin: Origin = { step: step.id, port: p.name, dir };
  const pickType = () =>
    pickThen({
      kind: 'artifact',
      title: `What does ${p.name} carry?`,
      allowNew: true,
      onPick: (name) =>
        editStep(wf, step.id, (s) => {
          const port = s[key]?.find((x) => x.name === p.name);
          if (port) port.artifact = name;
        }),
    });
  return (
    <li className="fb-port">
      <div className="x-top">
        {editable ? (
          <CommitInput
            mono
            ariaLabel={`Name of ${dir === 'in' ? 'input' : 'output'} ${p.name}`}
            value={p.name}
            onCommit={(v) => {
              const n = portify(v);
              editStep(wf, step.id, (s, d) => {
                const list = s[key] ?? [];
                const port = list.find((x) => x.name === p.name);
                if (!port || n === p.name) return;
                const nn = uniqueName(n, list.map((x) => x.name), '_');
                port.name = nn;
                // follow the rename on the wires
                for (const c of wfOf(d, wf)?.connections ?? []) {
                  if (dir === 'in' && c.to.step === s.id && c.to.port === p.name) c.to.port = nn;
                  if (dir === 'out' && c.from.step === s.id && c.from.port === p.name) c.from.port = nn;
                }
              });
            }}
          />
        ) : (
          <span className="x-fixed">{p.name}</span>
        )}
        {p.artifact ? <Chip kind="artifact" name={p.artifact} /> : <span className="x-untyped">no type</span>}
        {editable ? (
          <button
            type="button"
            className="fb-x"
            aria-label={`Remove ${dir === 'in' ? 'input' : 'output'} ${p.name}`}
            title={`Remove ${p.name}`}
            onClick={() =>
              editStep(wf, step.id, (s, d) => {
                s[key] = (s[key] ?? []).filter((x) => x.name !== p.name);
                const ww = wfOf(d, wf);
                if (ww) ww.connections = ww.connections.filter((c) => !(dir === 'in' ? c.to.step === s.id && c.to.port === p.name : c.from.step === s.id && c.from.port === p.name));
              })
            }
          >
            {ICON.close}
          </button>
        ) : null}
      </div>
      {editable ? (
        <div className="x-sub">
          <button type="button" className="fb-link" onClick={pickType}>
            {p.artifact ? 'Change type…' : 'Pick a type…'}
          </button>
          {dir === 'in' ? (
            <label className="fb-check">
              <input
                type="checkbox"
                checked={p.required}
                onChange={(e) =>
                  editStep(wf, step.id, (s) => {
                    const port = s.inputs?.find((x) => x.name === p.name);
                    if (!port) return;
                    if (e.target.checked) delete port.required;
                    else port.required = false;
                  })
                }
              />
              Required
            </label>
          ) : null}
        </div>
      ) : null}
      {diags.map((d, i) => (
        <p key={i} className={`x-prob ${d.level === 'error' ? 'is-err' : 'is-warn'}`}>
          <span aria-hidden>{d.level === 'error' ? ICON.error : ICON.warn}</span> {d.message}
        </p>
      ))}
      <ul className="x-conns" aria-label={`Connections ${dir === 'in' ? 'into' : 'from'} ${p.name}`}>
        {conns.map((c) => (
          <ConnRow key={c.id} doc={doc} wf={wf} c={c} dir={dir} />
        ))}
        {!conns.length ? <li className="x-none">Not connected</li> : null}
      </ul>
      <ConnectSlot doc={doc} wf={wf} origin={origin} flow={flow} label={dir === 'in' ? 'Connect from…' : conns.length ? 'Connect to another…' : 'Connect to…'} />
    </li>
  );
}

export function PortsEditor({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  const w = wfOf(doc, wf);
  const eff = w ? workflowPorts(w, doc.library).get(step.id) : undefined;
  const flow = useConnectFlow(wf);
  const fixed = step.kind === 'check' || step.kind === 'workflow';
  const showIn = step.kind !== 'trigger';
  const showOut = step.kind !== 'end';
  useEditor((s) => s.draft); // re-render on lock change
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
  return (
    <div className="fb-ports">
      {showIn ? (
        <div>
          <h4>Inputs</h4>
          <ul>
            {(eff?.inputs ?? []).map((p) => (
              <PortRow key={p.name} doc={doc} wf={wf} step={step} p={p} dir="in" editable={!fixed && !p.fixed} flow={flow} />
            ))}
          </ul>
          {!fixed ? <AddButton onClick={() => add('in')}>Add input…</AddButton> : null}
        </div>
      ) : null}
      {showOut ? (
        <div>
          <h4>{step.kind === 'gate' ? 'Decisions' : 'Outputs'}</h4>
          <ul>
            {(eff?.outputs ?? []).map((p) => (
              <PortRow key={p.name} doc={doc} wf={wf} step={step} p={p} dir="out" editable={!fixed && !p.fixed} flow={flow} />
            ))}
          </ul>
          {!fixed && step.kind !== 'gate' ? <AddButton onClick={() => add('out')}>Add output…</AddButton> : null}
        </div>
      ) : null}
      <div className="fb-order">
        <h4>Whole block</h4>
        {after.length ? (
          <ul className="x-conns">
            {after.map((c) => (
              <ConnRow key={c.id} doc={doc} wf={wf} c={c} dir={c.to.step === step.id ? 'in' : 'out'} />
            ))}
          </ul>
        ) : null}
        <div className="x-row">
          {showOut ? <ConnectSlot doc={doc} wf={wf} origin={{ step: step.id, dir: 'out' }} flow={flow} label="Connect to…" /> : null}
          {showIn ? <ConnectSlot doc={doc} wf={wf} origin={{ step: step.id, dir: 'in' }} flow={flow} label="Connect from…" /> : null}
        </div>
        <p className="fb-note">Pick any port on the other block, or set the order only (After).</p>
      </div>
      {step.kind === 'check' ? <p className="fb-note">Set by the block: in → pass (same type), fail (report). The exit code picks the way.</p> : null}
      {step.kind === 'workflow' ? <p className="fb-note">Set by the sub-workflow: its Trigger&apos;s outputs and its End&apos;s inputs.</p> : null}
    </div>
  );
}
