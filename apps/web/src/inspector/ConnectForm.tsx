/**
 * Connect… without a drag (accessibility F1, canvas F1): pick the other block with the shared
 * Picker, then the ports and the kind here, each with its meaning or the reason it is refused.
 * Used by the Outline and by the inspector's port rows.
 */
import type { ConnectionKind, Slug, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState } from 'react';
import { editor } from '../store/editor';
import { wfOf } from '../store/ops';
import { editThen } from '../ui/editGate';
import { ENTITY, STEP } from '../ui/types';
import { applyConnect, KIND_LINE, KIND_WORD, kindOptions, otherBlocks, pairOptions, type Origin } from './connect';
import { WireGlyph } from './WireGlyph';

/** Starts a Connect flow: opens the draft if needed, then the Picker for the other block. */
export function useConnectFlow(wf: Slug) {
  const [state, setState] = useState<{ origin: Origin; other: Slug } | null>(null);
  const start = (origin: Origin) =>
    editThen(() => {
      const st = editor().getState();
      const w = wfOf(st.doc, wf);
      const me = w?.steps.find((s) => s.id === origin.step);
      const steps = otherBlocks(st.doc, wf, origin);
      if (!steps.length) return st.toast(origin.dir === 'out' ? 'There is no block to connect to yet. Add one first.' : 'There is no block to connect from yet. Add one first.');
      const what = origin.port ? `"${me?.name ?? origin.step}" · ${origin.port}` : `"${me?.name ?? origin.step}"`;
      st.pick({ kind: 'step', title: origin.dir === 'out' ? `Connect ${what} to…` : `Connect ${what} from…`, steps, onPick: (other) => setState({ origin, other }) });
    });
  return { state, start, close: () => setState(null) };
}

function StaticStep({ doc, wf, id }: { doc: WorkflowFile; wf: Slug; id: Slug }) {
  const s = wfOf(doc, wf)?.steps.find((x) => x.id === id);
  if (!s) return <span>{id}</span>;
  return (
    <span className="fb-chip is-static">
      <span className="x-g" style={{ color: STEP[s.kind].hue }} aria-hidden>
        {STEP[s.kind].glyph}
      </span>
      <span className="x-t">{s.name}</span>
    </span>
  );
}

export function ConnectForm({ doc, wf, origin, other, onDone, onCancel }: { doc: WorkflowFile; wf: Slug; origin: Origin; other: Slug; onDone: (id: Slug) => void; onCancel: () => void }) {
  const pairs = useMemo(() => pairOptions(doc, wf, origin, other), [doc, wf, origin, other]);
  const [pairKey, setPairKey] = useState<string | undefined>(() => pairs.find((p) => p.ok)?.key);
  const pair = pairs.find((p) => p.key === pairKey);
  const kinds = useMemo(() => kindOptions(doc, wf, origin, other, pair), [doc, wf, origin, other, pair]);
  const [kind, setKind] = useState<Exclude<ConnectionKind, 'loop'> | undefined>(undefined);
  const chosen = kinds.find((k) => k.kind === kind && k.ok) ?? kinds.find((k) => k.ok);
  const ref = useRef<HTMLFormElement>(null);
  const [showAll, setShowAll] = useState(false);

  // Focus after the key that picked the block is done (its Enter must not submit this form).
  const ready = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      ready.current = true;
      const first = ref.current?.querySelector<HTMLInputElement>('input:checked:not(:disabled)') ?? ref.current?.querySelector<HTMLInputElement>('input:not(:disabled), button');
      first?.focus();
    }, 60);
    return () => clearTimeout(t);
  }, []);

  const w = wfOf(doc, wf);
  const nameOf = (id: Slug) => w?.steps.find((s) => s.id === id)?.name ?? id;
  const srcId = origin.dir === 'out' ? origin.step : other;
  const dstId = origin.dir === 'out' ? other : origin.step;
  const okPairs = pairs.filter((p) => p.ok);
  const badPairs = pairs.filter((p) => !p.ok);
  const shownBad = showAll ? badPairs : badPairs.slice(0, okPairs.length ? 1 : 3);

  const submit = () => {
    if (!chosen || !ready.current) return;
    const k = chosen.kind as Exclude<ConnectionKind, 'loop'>;
    editThen(() => {
      const st = editor().getState();
      let res: ReturnType<typeof applyConnect> = { reason: 'Nothing changed.' };
      st.edit((d) => {
        res = applyConnect(d, wf, origin, other, k === 'after' ? undefined : pair, k);
      });
      if ('reason' in res) return st.toast(res.reason);
      const r = res as { id: Slug; conn: { kind: ConnectionKind; maxAttempts?: number } };
      st.toast(`Connected "${nameOf(srcId)}" → "${nameOf(dstId)}"${r.conn.kind === 'loop' ? ` as a loop (up to ${r.conn.maxAttempts ?? 3} tries)` : r.conn.kind !== 'handoff' ? ` · ${KIND_WORD[r.conn.kind]}` : ''}`, true);
      onDone(r.id);
    });
  };

  return (
    <form
      ref={ref}
      className="fb-connect"
      aria-label={`Connect ${nameOf(srcId)} to ${nameOf(dstId)}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="x-head">
        <StaticStep doc={doc} wf={wf} id={srcId} />
        <span aria-hidden>→</span>
        <StaticStep doc={doc} wf={wf} id={dstId} />
      </div>

      <fieldset>
        <legend>Which ports</legend>
        {!pairs.length ? <p className="x-why">Neither block has a port for this. Pick After below to only set the order.</p> : null}
        {okPairs.map((p) => (
          <label key={p.key} className="x-opt">
            <input type="radio" name="pair" checked={pairKey === p.key} onChange={() => setPairKey(p.key)} />
            <span className="x-main">
              <code>{p.from.port}</code>
              <span aria-hidden>→</span>
              {p.newPort?.side === 'to' ? <span className="x-new">new input</span> : null}
              <code>{p.to.port}</code>
              {p.newPort?.side === 'from' ? <span className="x-new">new output</span> : null}
              {p.artifact ? (
                <span className="x-art">
                  <span className="x-g" style={{ color: ENTITY.artifact.hue }} aria-hidden>
                    {ENTITY.artifact.glyph}
                  </span>
                  {p.artifact}
                </span>
              ) : null}
            </span>
          </label>
        ))}
        {shownBad.map((p) => (
          <label key={p.key} className="x-opt is-off">
            <input type="radio" name="pair" disabled />
            <span className="x-main">
              <code>{p.from.port}</code>
              <span aria-hidden>→</span>
              <code>{p.to.port}</code>
            </span>
            <span className="x-why">{p.reason}</span>
          </label>
        ))}
        {badPairs.length > shownBad.length ? (
          <button type="button" className="fb-link x-more" onClick={() => setShowAll(true)}>
            Show {badPairs.length - shownBad.length} more that cannot connect
          </button>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>What does it do?</legend>
        {kinds.map((k) => (
          <label key={k.kind} className={`x-opt${k.ok ? '' : ' is-off'}`}>
            <input type="radio" name="kind" disabled={!k.ok} checked={chosen?.kind === k.kind} onChange={() => setKind(k.kind as Exclude<ConnectionKind, 'loop'>)} />
            <span className="x-main">
              <WireGlyph kind={k.kind} />
            </span>
            <span className="x-why">{k.ok ? (k.becomes === 'loop' ? 'This goes back to an earlier block, so it becomes a loop (up to 3 tries).' : KIND_LINE[k.kind]) : pair?.ok ? k.reason : 'Needs a pair of ports (above).'}</span>
          </label>
        ))}
      </fieldset>

      <div className="x-acts">
        <button type="submit" className="fb-btn is-small is-primary" disabled={!chosen}>
          Connect
        </button>
        <button type="button" className="fb-btn is-small is-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
