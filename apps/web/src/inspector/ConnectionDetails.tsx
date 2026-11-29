/**
 * Details of one connection: its ends, what it carries, one problem box, the kind (names only;
 * the chosen one says what it does), and the loop or dispatch settings. Delete is in the header.
 * View only shows values as text, and the kind only in the header.
 */
import { MAX_ATTEMPTS, MAX_FANOUT } from '@flowbench/core';
import type { Connection, Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo } from 'react';
import { editor } from '../store/editor';
import { connectionArtifact, wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Field, Fold, Segmented, Stepper, TextInput } from '../ui/controls';
import { useDiagnostics } from '../validate/diagnostics';
import { editDoc, pickThen, Row, useLocked } from './common';
import { applyKind, applyRetype, canRetype, KIND_LINE, loopTypeNote, switchOptions } from './connect';
import { WireGlyph } from './WireGlyph';

function editConn(wf: Slug, id: Slug, fn: (c: Connection) => void, key?: string) {
  editDoc((d) => {
    const c = wfOf(d, wf)?.connections.find((x) => x.id === id);
    if (c) fn(c);
  }, key && `${wf}/${id}/${key}`);
}

export function ConnectionDetails({ doc, wf, conn }: { doc: WorkflowFile; wf: Slug; conn: Connection }) {
  const locked = useLocked();
  const w = wfOf(doc, wf)!;
  const a = w.steps.find((s) => s.id === conn.from.step);
  const b = w.steps.find((s) => s.id === conn.to.step);
  const art = connectionArtifact(doc, w, conn);
  const srcOutputs = a?.outputs?.map((p) => p.name) ?? [];
  const kinds = useMemo(() => switchOptions(doc, wf, conn), [doc, wf, conn]);
  const loopNote = loopTypeNote(doc, wf, conn);
  const retype = !locked && canRetype(doc, wf, conn);
  const typeProbs = useDiagnostics().filter((d) => d.at.workflow === wf && d.at.connection === conn.id && d.rule === 'C13');
  const problem = typeProbs[0] ? { err: typeProbs[0].level === 'error', text: typeProbs[0].message } : loopNote ? { err: false, text: `${loopNote} Connect a port that takes it, or change the type.` } : undefined;
  const target = conn.onExhausted ? w.steps.find((s) => s.id === conn.onExhausted) : undefined;
  const canWhen = conn.kind !== 'after' && conn.kind !== 'loop' && a?.kind !== 'check' && a?.kind !== 'gate';
  const when = locked ? (
    <Row label="Only when">{conn.when}</Row>
  ) : (
    <Field label="Only when (in words)">
      <TextInput value={conn.when ?? ''} placeholder="e.g. when the plan has UI work" onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.when = v) : delete c.when), 'when')} />
    </Field>
  );
  return (
    <>
      <Row label="From">
        {a ? <StepChip step={a} workflow={wf} /> : <span className="x-none">missing block</span>}
        {conn.from.port ? <code>{conn.from.port}</code> : null}
      </Row>
      <Row label="To">
        {b ? <StepChip step={b} workflow={wf} /> : <span className="x-none">missing block</span>}
        {conn.to.port ? <code>{conn.to.port}</code> : null}
      </Row>
      <Row label="Carries">
        {conn.kind === 'after' ? <span className="x-none">Nothing, order only</span> : art ? <Chip kind="artifact" name={art} /> : <span className="x-none">No type yet</span>}
        {conn.kind !== 'after' && retype ? (
          <Button
            small
            kind="quiet"
            onClick={() =>
              pickThen({
                kind: 'artifact',
                title: 'What does this connection carry?',
                allowNew: true,
                onPick: (n) => {
                  editDoc((d) => applyRetype(d, wf, conn, n));
                  editor().getState().toast(`Both ports now carry ${n}.`, true);
                },
              })
            }
          >
            {art ? 'Change type…' : 'Pick a type…'}
          </Button>
        ) : null}
      </Row>
      {problem ? <p className={`x-prob ${problem.err ? 'is-err' : 'is-warn'}`}>{problem.text}</p> : null}

      {!locked ? (
        <div className="fb-kinds" role="radiogroup" aria-label="What it does">
          <span className="x-l">What it does</span>
          {kinds.map((k) => (
            <label key={k.kind} className={`x-opt${k.ok ? '' : ' is-off'}${k.kind === conn.kind ? ' is-on' : ''}`}>
              <input type="radio" name={`kind-${conn.id}`} checked={k.kind === conn.kind} disabled={!k.ok} onChange={() => editDoc((d) => applyKind(d, wf, conn.id, k.kind))} />
              <span className="x-main">
                <WireGlyph kind={k.kind} />
              </span>
              {k.kind === conn.kind ? <span className="x-why">{KIND_LINE[k.kind]}</span> : null}
            </label>
          ))}
        </div>
      ) : null}

      {conn.kind === 'loop' ? (
        locked ? (
          <>
            <Row label="Tries">Up to {conn.maxAttempts ?? 3}</Row>
            <Row label="Then">{target ? <StepChip step={target} workflow={wf} /> : 'Stop and ask you'}</Row>
          </>
        ) : (
          <>
            <Row label="Tries">
              <Stepper ariaLabel="Most tries" min={1} max={MAX_ATTEMPTS} value={conn.maxAttempts} placeholder="3" onChange={(v) => editConn(wf, conn.id, (c) => (v === undefined ? delete c.maxAttempts : (c.maxAttempts = v)))} />
            </Row>
            <Row label="Then">
              {target ? <StepChip step={target} workflow={wf} /> : <span>Stop and ask you</span>}
              <Button
                small
                kind="quiet"
                onClick={() => pickThen({ kind: 'step', title: 'Where to go when tries run out', steps: w.steps.map((s) => s.id).filter((id) => id !== conn.from.step), onPick: (id) => editConn(wf, conn.id, (c) => (c.onExhausted = id)) })}
              >
                {target ? 'Change…' : 'Go to a block…'}
              </Button>
              {conn.onExhausted ? (
                <Button small kind="quiet" onClick={() => editConn(wf, conn.id, (c) => delete c.onExhausted)}>
                  Stop and ask instead
                </Button>
              ) : null}
            </Row>
          </>
        )
      ) : null}

      {conn.kind === 'dispatch' ? (
        locked ? (
          <>
            <Row label="Runs">{conn.forEach ? `One per item in ${conn.forEach}` : 'Just one'}</Row>
            {conn.fanOut && conn.fanOut > 1 ? <Row label="At once">{conn.fanOut}</Row> : null}
            <Row label="Continue when">{conn.join === 'first' ? 'The first is done' : 'All are done'}</Row>
          </>
        ) : (
          <>
            <Field label="One run per item in">
              <Segmented small label="Items" value={conn.forEach ?? ''} onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.forEach = v) : delete c.forEach))} options={[{ value: '', label: 'Just one' }, ...srcOutputs.map((p) => ({ value: p, label: p }))]} />
            </Field>
            <Field label="At once">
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
          </>
        )
      ) : null}

      {canWhen && conn.when ? when : null}

      <Fold title="More">
        {canWhen && !conn.when && !locked ? when : null}
        <Row label="Id">
          <code>{conn.id}</code>
        </Row>
      </Fold>
    </>
  );
}
