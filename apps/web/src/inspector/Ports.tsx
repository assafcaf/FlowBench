/** Inputs and outputs of a block, each with its artifact type (picked, never typed). */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Port, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { portify, uniqueName, wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { CommitInput } from '../ui/controls';
import { AddButton, editStep } from './common';

/** Where each port of a step is wired (from the canvas): the block on the other end. */
function wiredTo(doc: WorkflowFile, wf: Slug, step: Slug, port: string, dir: 'in' | 'out'): Array<{ id: Slug; name: string; kind: Step['kind'] }> {
  const w = wfOf(doc, wf);
  if (!w) return [];
  return w.connections
    .filter((c) => (dir === 'in' ? c.to.step === step && c.to.port === port : c.from.step === step && c.from.port === port))
    .map((c) => w.steps.find((s) => s.id === (dir === 'in' ? c.from.step : c.to.step)))
    .filter((s): s is Step => !!s)
    .map((s) => ({ id: s.id, name: s.name, kind: s.kind }));
}

function PortRow({ doc, wf, step, p, dir, editable }: { doc: WorkflowFile; wf: Slug; step: Step; p: EffectivePort; dir: 'in' | 'out'; editable: boolean }) {
  const key = dir === 'in' ? 'inputs' : 'outputs';
  const others = wiredTo(doc, wf, step.id, p.name, dir);
  const pickType = () =>
    editor()
      .getState()
      .pick({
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
        {p.artifact ? (
          editable ? (
            <>
              <Chip kind="artifact" name={p.artifact} />
              <button type="button" className="fb-link" onClick={pickType} title={`Change what ${p.name} carries`}>
                Change
              </button>
            </>
          ) : (
            <Chip kind="artifact" name={p.artifact} />
          )
        ) : editable ? (
          <button type="button" className="fb-btn is-small is-ghost" onClick={pickType}>
            Pick a type
          </button>
        ) : (
          <span className="x-untyped">untyped</span>
        )}
        {editable ? (
          <button
            type="button"
            className="fb-x"
            aria-label={`Remove ${p.name}`}
            title={`Remove ${p.name}`}
            onClick={() =>
              editStep(wf, step.id, (s, d) => {
                s[key] = (s[key] ?? []).filter((x) => x.name !== p.name);
                const w = wfOf(d, wf);
                if (w) w.connections = w.connections.filter((c) => !(dir === 'in' ? c.to.step === s.id && c.to.port === p.name : c.from.step === s.id && c.from.port === p.name));
              })
            }
          >
            ×
          </button>
        ) : null}
      </div>
      <div className="x-sub">
        {dir === 'in' && editable ? (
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
        <span className="x-wired">
          {others.length ? (
            <>
              {dir === 'in' ? 'from' : 'to'} {others.map((o) => <StepChip key={o.id} step={o} workflow={wf} />)}
            </>
          ) : (
            <span className="x-none">not connected</span>
          )}
        </span>
      </div>
    </li>
  );
}

export function PortsEditor({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  const w = wfOf(doc, wf);
  const eff = w ? workflowPorts(w, doc.library).get(step.id) : undefined;
  const fixed = step.kind === 'check' || step.kind === 'workflow';
  const showIn = step.kind !== 'trigger';
  const showOut = step.kind !== 'end';
  const add = (dir: 'in' | 'out') =>
    editor()
      .getState()
      .pick({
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
              <PortRow key={p.name} doc={doc} wf={wf} step={step} p={p} dir="in" editable={!fixed && !p.fixed} />
            ))}
          </ul>
          {!fixed ? <AddButton onClick={() => add('in')}>Add input</AddButton> : null}
        </div>
      ) : null}
      {showOut ? (
        <div>
          <h4>{step.kind === 'gate' ? 'Decisions' : 'Outputs'}</h4>
          <ul>
            {(eff?.outputs ?? []).map((p) => (
              <PortRow key={p.name} doc={doc} wf={wf} step={step} p={p} dir="out" editable={!fixed && !p.fixed} />
            ))}
          </ul>
          {!fixed && step.kind !== 'gate' ? <AddButton onClick={() => add('out')}>Add output</AddButton> : null}
        </div>
      ) : null}
      {step.kind === 'check' ? <p className="fb-note">Set by the block: in → pass (same type), fail (report). The exit code picks the way.</p> : null}
      {step.kind === 'workflow' ? <p className="fb-note">Taken from the nested workflow: its Trigger's outputs and its End's inputs.</p> : null}
    </div>
  );
}
