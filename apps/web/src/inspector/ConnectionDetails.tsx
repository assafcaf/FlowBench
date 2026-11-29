/** Details of one connection: kind, ends, what it carries (derived), loop and dispatch settings. */
import { MAX_ATTEMPTS, MAX_FANOUT } from '@flowbench/core';
import type { Connection, Slug, WorkflowFile } from '@flowbench/schema';
import { WireGlyph } from '../canvas/Canvas';
import { editor } from '../store/editor';
import { connectionArtifact, setConnectionKind, wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Field, ReadOnly, Section, Segmented, Stepper, TextInput } from '../ui/controls';
import { WIRE } from '../ui/types';
import { deleteSelection } from '../canvas/actions';

function editConn(wf: Slug, id: Slug, fn: (c: Connection) => void, key?: string) {
  editor()
    .getState()
    .edit((d) => {
      const c = wfOf(d, wf)?.connections.find((x) => x.id === id);
      if (c) fn(c);
    }, key && `${wf}/${id}/${key}`);
}

export function ConnectionDetails({ doc, wf, conn }: { doc: WorkflowFile; wf: Slug; conn: Connection }) {
  const w = wfOf(doc, wf)!;
  const a = w.steps.find((s) => s.id === conn.from.step);
  const b = w.steps.find((s) => s.id === conn.to.step);
  const art = connectionArtifact(doc, w, conn);
  const src = a;
  const srcOutputs = src?.outputs?.map((p) => p.name) ?? [];
  return (
    <>
      <Section title="Kind">
        <Segmented
          label="Connection kind"
          value={conn.kind}
          onChange={(k) => editConn(wf, conn.id, (c) => setConnectionKind(c, k))}
          options={(['handoff', 'dispatch', 'message', 'after', 'loop'] as const).map((k) => ({ value: k, label: <WireGlyph kind={k} />, title: WIRE[k].hint }))}
        />
        <p className="fb-note">{WIRE[conn.kind].hint}.</p>
      </Section>
      <ReadOnly label="From → to">
        <span className="fb-ends">
          {a ? <StepChip step={a} workflow={wf} /> : conn.from.step}
          {conn.from.port ? <code>{conn.from.port}</code> : null}
          <span aria-hidden>→</span>
          {b ? <StepChip step={b} workflow={wf} /> : conn.to.step}
          {conn.to.port ? <code>{conn.to.port}</code> : null}
        </span>
      </ReadOnly>
      <ReadOnly label="Carries" hint="Set by the ports it joins.">
        {conn.kind === 'after' ? <span className="x-none">Nothing: order only</span> : art ? <Chip kind="artifact" name={art} /> : <span className="x-none">untyped</span>}
      </ReadOnly>

      {conn.kind === 'loop' ? (
        <Section title="Retry">
          <Field label="Max tries" hint={`1 to ${MAX_ATTEMPTS}. The run counts each try.`}>
            <Stepper ariaLabel="Max tries" min={1} max={MAX_ATTEMPTS} value={conn.maxAttempts} onChange={(v) => editConn(wf, conn.id, (c) => (v === undefined ? delete c.maxAttempts : (c.maxAttempts = v)))} />
          </Field>
          <Field label="When tries run out">
            <div className="fb-chiprow">
              {conn.onExhausted ? (
                (() => {
                  const t = w.steps.find((s) => s.id === conn.onExhausted);
                  return t ? <StepChip step={t} workflow={wf} /> : <span className="x-none">missing "{conn.onExhausted}"</span>;
                })()
              ) : (
                <span className="x-none">Stop and ask you</span>
              )}
              <button
                type="button"
                className="fb-link"
                onClick={() =>
                  editor()
                    .getState()
                    .pick({ kind: 'step', title: 'Where to go when tries run out', steps: w.steps.map((s) => s.id).filter((id) => id !== conn.from.step), onPick: (id) => editConn(wf, conn.id, (c) => (c.onExhausted = id)) })
                }
              >
                {conn.onExhausted ? 'Change' : 'Pick a block'}
              </button>
              {conn.onExhausted ? (
                <button type="button" className="fb-link" onClick={() => editConn(wf, conn.id, (c) => delete c.onExhausted)}>
                  Reset
                </button>
              ) : null}
            </div>
          </Field>
        </Section>
      ) : null}

      {conn.kind === 'dispatch' ? (
        <Section title="Instances">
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
            <Stepper ariaLabel="Instances at once" min={1} max={MAX_FANOUT} value={conn.fanOut ?? 1} onChange={(v) => editConn(wf, conn.id, (c) => (!v || v === 1 ? delete c.fanOut : (c.fanOut = v)))} />
          </Field>
          <Field label="Continue when">
            <Segmented
              small
              label="Join"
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
        <Field label="Condition (in words)" hint="Optional; written into the run's instructions.">
          <TextInput value={conn.when ?? ''} placeholder="e.g. when the plan has UI work" onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.when = v) : delete c.when), 'when')} />
        </Field>
      ) : null}
      <ReadOnly label="Id">
        <code>{conn.id}</code>
      </ReadOnly>
      <div className="fb-actions">
        <Button kind="danger" small onClick={deleteSelection}>
          Delete connection
        </Button>
      </div>
    </>
  );
}
