/**
 * Details of one connection: its ends, what it carries (a type picker), its kind (a list with the
 * meaning of each, or why it is not allowed: kind is chosen after drawing), loop and dispatch
 * settings. A loop gets the same type check sentence as a hand-off, never silence.
 */
import { MAX_ATTEMPTS, MAX_FANOUT } from '@flowbench/core';
import type { Connection, Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo } from 'react';
import { deleteSelection } from '../canvas/actions';
import { connectionArtifact, wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Field, Fold, ReadOnly, Section, Segmented, Stepper, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { useDiagnostics } from '../validate/diagnostics';
import { editDoc, pickThen } from './common';
import { applyKind, applyRetype, canRetype, KIND_LINE, loopTypeNote, switchOptions } from './connect';
import { WireGlyph } from './WireGlyph';

function editConn(wf: Slug, id: Slug, fn: (c: Connection) => void, key?: string) {
  editDoc((d) => {
    const c = wfOf(d, wf)?.connections.find((x) => x.id === id);
    if (c) fn(c);
  }, key && `${wf}/${id}/${key}`);
}

export function ConnectionDetails({ doc, wf, conn }: { doc: WorkflowFile; wf: Slug; conn: Connection }) {
  const w = wfOf(doc, wf)!;
  const a = w.steps.find((s) => s.id === conn.from.step);
  const b = w.steps.find((s) => s.id === conn.to.step);
  const art = connectionArtifact(doc, w, conn);
  const srcOutputs = a?.outputs?.map((p) => p.name) ?? [];
  const kinds = useMemo(() => switchOptions(doc, wf, conn), [doc, wf, conn]);
  const loopNote = loopTypeNote(doc, wf, conn);
  const retype = canRetype(doc, wf, conn);
  const typeProbs = useDiagnostics().filter((d) => d.at.workflow === wf && d.at.connection === conn.id && d.rule === 'C13');
  return (
    <>
      <Section title="From → to">
        <div className="fb-ends">
          {a ? <StepChip step={a} workflow={wf} /> : <span className="x-none">missing block</span>}
          {conn.from.port ? <code>{conn.from.port}</code> : null}
          <span aria-hidden>→</span>
          <span className="sr">to</span>
          {b ? <StepChip step={b} workflow={wf} /> : <span className="x-none">missing block</span>}
          {conn.to.port ? <code>{conn.to.port}</code> : null}
        </div>
      </Section>

      <Section title="Carries">
        <div className="fb-chiprow">
          {conn.kind === 'after' ? <span className="x-none">Nothing: order only</span> : art ? <Chip kind="artifact" name={art} /> : <span className="x-none">No type yet</span>}
          {conn.kind !== 'after' && retype ? (
            <button
              type="button"
              className="fb-link"
              onClick={() => pickThen({ kind: 'artifact', title: 'What does this connection carry?', allowNew: true, onPick: (n) => editDoc((d) => applyRetype(d, wf, conn, n)) })}
            >
              {art ? 'Change type…' : 'Pick a type…'}
            </button>
          ) : null}
        </div>
        {conn.kind !== 'after' ? <p className="fb-note">{retype ? 'Changing it changes the type of both ports.' : 'Set by the ports it joins.'}</p> : null}
        {typeProbs.map((d, i) => (
          <p key={i} className={`x-prob ${d.level === 'error' ? 'is-err' : 'is-warn'}`}>
            {d.message}
          </p>
        ))}
        {loopNote ? (
          <p className="x-prob is-warn">
            {loopNote} A loop passes it back anyway, as feedback. Connect a port that takes it, or change the type.
          </p>
        ) : null}
      </Section>

      <Section title="What it does">
        <div className="fb-kinds" role="radiogroup" aria-label="Connection kind">
          {kinds.map((k) => (
            <label key={k.kind} className={`x-opt${k.ok ? '' : ' is-off'}${k.kind === conn.kind ? ' is-on' : ''}`}>
              <input
                type="radio"
                name={`kind-${conn.id}`}
                checked={k.kind === conn.kind}
                disabled={!k.ok}
                onChange={() => {
                  editDoc((d) => applyKind(d, wf, conn.id, k.kind));
                }}
              />
              <span className="x-main">
                <WireGlyph kind={k.kind} />
              </span>
              <span className="x-why">{k.ok ? KIND_LINE[k.kind] : k.reason}</span>
            </label>
          ))}
        </div>
      </Section>

      {conn.kind === 'loop' ? (
        <Section title="Tries">
          <Field label="Up to" hint={`1 to ${MAX_ATTEMPTS} tries. The run counts each one.`}>
            <Stepper ariaLabel="Most tries" min={1} max={MAX_ATTEMPTS} value={conn.maxAttempts} onChange={(v) => editConn(wf, conn.id, (c) => (v === undefined ? delete c.maxAttempts : (c.maxAttempts = v)))} />
          </Field>
          <Field label="When tries run out">
            <div className="fb-chiprow">
              {conn.onExhausted ? (
                (() => {
                  const t = w.steps.find((s) => s.id === conn.onExhausted);
                  return t ? <StepChip step={t} workflow={wf} /> : <span className="x-none">missing block</span>;
                })()
              ) : (
                <span className="x-none">Stop and ask you</span>
              )}
              <button
                type="button"
                className="fb-link"
                onClick={() => pickThen({ kind: 'step', title: 'Where to go when tries run out', steps: w.steps.map((s) => s.id).filter((id) => id !== conn.from.step), onPick: (id) => editConn(wf, conn.id, (c) => (c.onExhausted = id)) })}
              >
                {conn.onExhausted ? 'Change block…' : 'Pick a block…'}
              </button>
              {conn.onExhausted ? (
                <button type="button" className="fb-link" onClick={() => editConn(wf, conn.id, (c) => delete c.onExhausted)}>
                  Stop and ask instead
                </button>
              ) : null}
            </div>
          </Field>
        </Section>
      ) : null}

      {conn.kind === 'dispatch' ? (
        <Section title="Runs">
          <Field label="One per item in">
            <Segmented
              small
              label="Items"
              value={conn.forEach ?? ''}
              onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.forEach = v) : delete c.forEach))}
              options={[{ value: '', label: 'Just one' }, ...srcOutputs.map((p) => ({ value: p, label: p }))]}
            />
          </Field>
          <Field label="At once" hint={`1 = one at a time; up to ${MAX_FANOUT}.`}>
            <Stepper ariaLabel="Runs at once" min={1} max={MAX_FANOUT} value={conn.fanOut ?? 1} onChange={(v) => editConn(wf, conn.id, (c) => (!v || v === 1 ? delete c.fanOut : (c.fanOut = v)))} />
          </Field>
          <Field label="Continue when">
            <Segmented
              small
              label="Continue when"
              value={conn.join ?? 'all'}
              onChange={(v) => editConn(wf, conn.id, (c) => (v === 'all' ? delete c.join : (c.join = v)))}
              options={[
                { value: 'all', label: 'All are done' },
                { value: 'first', label: 'The first is done' },
              ]}
            />
          </Field>
        </Section>
      ) : null}

      {conn.kind !== 'after' && conn.kind !== 'loop' && a?.kind !== 'check' && a?.kind !== 'gate' ? (
        <Field label="Only when (in words)" hint="Optional; written into the run's instructions.">
          <TextInput value={conn.when ?? ''} placeholder="e.g. when the plan has UI work" onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.when = v) : delete c.when), 'when')} />
        </Field>
      ) : null}

      <Fold title="Advanced">
        <ReadOnly label="Connection id" hint="Used in the run's log.">
          <code>{conn.id}</code>
        </ReadOnly>
      </Fold>

      <div className="fb-actions">
        <Button
          kind="danger"
          small
          onClick={() =>
            editThen(() => {
              deleteSelection();
              requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector h2')?.focus());
            })
          }
        >
          Delete connection
        </Button>
      </div>
    </>
  );
}

