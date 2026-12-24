/**
 * Details of one connection: its ends, what it carries, one problem box, the kind (one menu while
 * drafting; the header says it), and the loop or dispatch settings. Delete is in the header's ⋯.
 * View only shows values as text, and the kind only in the header.
 */
import { nameOf as stepNameOf } from '../store/names';
import { MAX_ATTEMPTS, MAX_ATTEMPTS_BUDGET, MAX_FANOUT, TOKEN_LIMIT } from '@flowbench/core';
import type { Connection, Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo } from 'react';
import { editor } from '../store/editor';
import { connectionArtifact, wfOf } from '../store/ops';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Field, Fold, Segmented, Stepper, TextInput } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Menu } from '../ui/Menu';
import { useDiagnostics } from '../validate/diagnostics';
import { editDoc, pickThen, Row, useLocked } from './common';
import { applyKind, applyRetype, canRetype, KIND_LINE, KIND_WORD, loopTypeNote, switchOptions } from './connect';
import { roomForWire } from '../canvas/actions';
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
  // A Gate's decision and a check's pass are not authored ports: they carry their input on, so the
  // wire's own way out is the list to run over.
  const srcOutputs = a?.kind === 'gate' || a?.kind === 'check' ? (conn.from.port ? [conn.from.port] : []) : (a?.outputs?.map((p) => p.name) ?? []);
  const kinds = useMemo(() => switchOptions(doc, wf, conn), [doc, wf, conn]);
  const loopNote = loopTypeNote(doc, wf, conn);
  const retype = !locked && canRetype(doc, wf, conn);
  const typeProbs = useDiagnostics().filter((d) => d.at.workflow === wf && d.at.connection === conn.id && d.rule === 'C13');
  const problem = typeProbs[0] ? { err: typeProbs[0].level === 'error', text: typeProbs[0].message } : loopNote ? { err: false, text: `${loopNote} Connect a port that takes it, or change the type.` } : undefined;
  const target = conn.onExhausted ? w.steps.find((s) => s.id === conn.onExhausted) : undefined;
  const pickThenTarget = () => pickThen({ kind: 'step', title: 'Where to go when tries run out', steps: w.steps.map((s) => s.id).filter((id) => id !== conn.from.step), onPick: (id) => editConn(wf, conn.id, (c) => (c.onExhausted = id)) });
  const canWhen = conn.kind !== 'after' && conn.kind !== 'loop' && a?.kind !== 'check' && a?.kind !== 'gate';
  const retypeIt = () =>
    pickThen({
      kind: 'artifact',
      title: 'What does this connection carry?',
      allowNew: true,
      onPick: (n) => {
        editDoc((d) => applyRetype(d, wf, conn, n));
        editor().getState().toast(`Both ports now carry ${n}.`, true);
      },
    });
  const when = locked ? (
    <Row label="Only when">{conn.when}</Row>
  ) : (
    <Field label="Only when (in words)">
      <TextInput value={conn.when ?? ''} hint="In words, e.g. when the plan has UI work. Empty: always." onChange={(v) => editConn(wf, conn.id, (c) => (v ? (c.when = v) : delete c.when), 'when')} />
    </Field>
  );
  return (
    <>
      <Row label="From">{a ? <StepChip step={a} workflow={wf} port={conn.from.port} /> : <span className="x-none">missing block</span>}</Row>
      <Row label="To">{b ? <StepChip step={b} workflow={wf} port={conn.to.port} /> : <span className="x-none">missing block</span>}</Row>
      <Row label="Carries">
        {conn.kind === 'after' ? (
          <span className="x-none">Nothing, order only</span>
        ) : art && retype ? (
          <Chip kind="artifact" name={art} picks aria-label={`Carries ${art}. Change the type`} onClick={retypeIt} />
        ) : art ? (
          <Chip kind="artifact" name={art} />
        ) : retype ? (
          <Button kind="quiet" size="md" onClick={retypeIt}>
            Pick a type…
          </Button>
        ) : (
          <span className="x-none">No type yet</span>
        )}
      </Row>
      {problem ? <p className={`x-prob ${problem.err ? 'is-err' : 'is-warn'}`}>{problem.text}</p> : null}

      {!locked && kinds.some((k) => k.kind !== conn.kind) ? (
        <Row label="Kind">
          <Menu
            label="Change the kind"
            kind="quiet"
            align="start"
            items={kinds.filter((k) => k.kind !== conn.kind).map((k) => ({ label: KIND_WORD[k.kind], disabled: !k.ok, title: k.ok ? KIND_LINE[k.kind] : k.reason, run: () => editDoc((d) => { applyKind(d, wf, conn.id, k.kind); roomForWire(d, wf, conn.id); }) }))}
          >
            <WireGlyph kind={conn.kind} />
            <Icon name="menu" size={14} />
          </Menu>
        </Row>
      ) : null}

      {conn.kind === 'loop' ? (
        locked ? (
          <>
            <Row label="Tries">Up to {conn.maxAttempts ?? 3}</Row>
            {conn.maxTokens ? <Row label="Token budget">{conn.maxTokens.toLocaleString('en-US')}</Row> : null}
            <Row label="Then">{target ? <StepChip step={target} workflow={wf} /> : 'Stop and ask you'}</Row>
          </>
        ) : (
          <>
            <Row label="Tries">
              <Stepper ariaLabel="Most tries" min={1} max={conn.maxTokens !== undefined ? MAX_ATTEMPTS_BUDGET : MAX_ATTEMPTS} value={conn.maxAttempts} hint={conn.maxTokens !== undefined ? `Up to ${MAX_ATTEMPTS_BUDGET} with a token budget.` : 'Empty: 3 tries.'} onChange={(v) => editConn(wf, conn.id, (c) => (v === undefined ? delete c.maxAttempts : (c.maxAttempts = v)))} />
            </Row>
            <Row label="Token budget">
              <Stepper ariaLabel="Token budget" min={TOKEN_LIMIT.min} max={TOKEN_LIMIT.max} value={conn.maxTokens} hint="What the steps it goes back over may spend in all; once spent, it goes back no more. Empty: no budget." onChange={(v) => editConn(wf, conn.id, (c) => (v === undefined ? delete c.maxTokens : (c.maxTokens = v)))} />
            </Row>
            <Row label="Then">
              {target ? (
                <StepChip step={target} workflow={wf} picks aria-label={`Then ${stepNameOf(doc, wf, target.id)}. Change where to go`} onClick={pickThenTarget} />
              ) : (
                <span>Stop and ask you</span>
              )}
              {!target ? (
                <Button kind="quiet" size="md" onClick={pickThenTarget}>
                  Go to a block…
                </Button>
              ) : (
                <Button kind="quiet" size="md" onClick={() => editConn(wf, conn.id, (c) => delete c.onExhausted)}>
                  Stop and ask instead
                </Button>
              )}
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
