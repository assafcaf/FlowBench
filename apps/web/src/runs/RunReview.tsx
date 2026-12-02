/**
 * Review (docs/runs-review.md): a look back at a run, for the person to reflect on. Three parts,
 * the evidence first (GitHub's job summary, Temporal's event history):
 *
 * - Ran as defined: what the platform checked against the definition the run is pinned to. A check
 *   that did not hold is the platform's fault, never the workflow's.
 * - Worth a look: what stood out, each with where to see it. Observations, never a verdict: the
 *   workflow is the person's, the platform runs it as written.
 * - Steps: each of the run's own steps as it ran.
 *
 * "Talk it through" opens an Ask in the run with what the review found: an agent of its own reads
 * the run's log and files and explains. Nothing goes into the run's own agents.
 */
import { useEffect, useState } from 'react';
import { Button, EmptyState } from '../ui';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { errorText } from '../server/http';
import { getReview, type ReviewNote, type ReviewRef, type RunReview as Review, type RunView } from './api';
import { clock, count, duration, STEP_STATUS } from './words';
import './review.css';

const NOTE_ICON: Record<ReviewNote['kind'], IconName> = {
  loop: 'loop',
  conflict: 'branch',
  repeat: 'chats',
  'tool-errors': 'error',
  tokens: 'runs',
  model: 'settings',
  waits: 'idle',
  halt: 'blocked',
  ended: 'stop',
};

/** Where a review line points, to open it in the run: an agent, else one of the run's own steps. */
export interface ReviewPlace {
  lane?: string;
  step?: string;
}

const placeOf = (r: ReviewRef, root: string): ReviewPlace | undefined => {
  const step = r.top?.startsWith(`${root}.`) ? r.top.slice(root.length + 1) : undefined;
  return r.lane || step ? { ...(r.lane ? { lane: r.lane } : {}), ...(step ? { step } : {}) } : undefined;
};

/** What "Talk it through" asks the side agent: the review's findings, and that it changes nothing. */
export function talkText(v: Review): string {
  const out = [
    'Look back at this run with me. Explain in plain words what happened and why, and point at the evidence (log.md lines, files, what the agents said).',
    'The workflow is mine and the platform ran it as written. Where something in the workflow led to what happened, say what, and what I might consider changing. Change nothing yourself: no edits, no commands that write, no actions on the run.',
  ];
  const off = v.checks.filter((c) => !c.ok);
  if (off.length) out.push('', 'Where the run did not follow its definition (a platform problem):', ...off.flatMap((c) => (c.issues ?? []).map((i) => `- ${i.text}`)));
  if (v.notes.length) out.push('', 'What the review found worth a look:', ...v.notes.map((n) => `- ${n.title}${n.refs[0] ? ` (${n.refs[0].text})` : ''}`));
  return out.join('\n');
}

export function RunReview({ run, onShow, onTalk }: { run: RunView; onShow: (p: ReviewPlace) => void; onTalk: (text: string) => Promise<void> }) {
  const [review, setReview] = useState<Review | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [talking, setTalking] = useState(false);
  // worked out again when the run's state changes (a run reviewed while it still had a step to go)
  useEffect(() => {
    let live = true;
    setErr(undefined);
    getReview(run.rid).then(
      (r) => live && setReview(r),
      (e: unknown) => live && setErr(errorText(e, 'The review could not be worked out.')),
    );
    return () => {
      live = false;
    };
  }, [run.rid, run.state, run.endedAt]);

  if (err) return <EmptyState icon="error">{err}</EmptyState>;
  if (!review) return <p className="x-quiet">Looking back over the run…</p>;

  const root = run.workflowId;
  const show = (r: ReviewRef) => {
    const p = placeOf(r, root);
    return p ? (
      <button type="button" className="fb-link x-show" onClick={() => onShow(p)}>
        Show
      </button>
    ) : null;
  };
  const off = review.checks.filter((c) => !c.ok);
  const ran = review.steps.filter((s) => s.runs > 0);
  const talk = async () => {
    setTalking(true);
    try {
      await onTalk(talkText(review));
    } finally {
      setTalking(false);
    }
  };

  return (
    <div className="fb-review">
      <p className="x-sum">
        {review.ms !== undefined ? <span>Took {duration(review.ms)}</span> : null}
        {review.waitedMs ? <span>Waited on a person {duration(review.waitedMs)}</span> : null}
        {review.tokens ? <span title="In (with cache writes) and out, as the agents' harness reported them">{count(review.tokens)} tokens</span> : null}
        <span>
          {ran.length} of {review.steps.length} steps ran
        </span>
      </p>

      <section aria-labelledby="fb-rv-def">
        <h2 id="fb-rv-def">Ran as defined</h2>
        {!review.recorded ? (
          <p className="x-quiet">This run’s log has no step lines, so it cannot be held to its definition.</p>
        ) : (
          <div className={`fb-rvcard${off.length ? ' is-off' : ''}`}>
            <p className="x-verdict">
              <Icon name={off.length ? 'warn' : 'check'} size={16} />
              {off.length
                ? `${off.length} of ${review.checks.length} checks did not hold. That is a platform problem, not your workflow’s.`
                : `The platform ran it as written · ${review.checks.length} checks held`}
            </p>
            <details open={off.length > 0}>
              <summary>{off.length ? 'All checks' : 'What was checked'}</summary>
              <ul className="fb-rvchecks">
                {review.checks.map((c) => (
                  <li key={c.id} className={c.ok ? 'is-ok' : 'is-off'}>
                    <span className="x-c">
                      <Icon name={c.ok ? 'check' : 'warn'} size={14} />
                      {c.text}
                      <span className="x-n">{c.checked ? ` · ${c.checked} looked at` : ' · nothing of this kind ran'}</span>
                    </span>
                    {c.issues?.length ? (
                      <ul className="fb-rvrefs">
                        {c.issues.map((r, k) => (
                          <li key={k}>
                            <span>{r.text}</span>
                            {show(r)}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
      </section>

      <section aria-labelledby="fb-rv-look">
        <h2 id="fb-rv-look">Worth a look</h2>
        {review.notes.length ? (
          <ul className="fb-rvnotes">
            {review.notes.map((n) => (
              <li key={n.id} className="fb-rvcard">
                <p className="x-t">
                  <Icon name={NOTE_ICON[n.kind]} size={16} />
                  {n.title}
                </p>
                {n.refs.length ? (
                  <ul className="fb-rvrefs">
                    {n.refs.map((r, k) => (
                      <li key={k}>
                        <span className={r.path ? 'x-path' : undefined}>{r.text}</span>
                        {r.at ? <span className="x-at">{clock(r.at)}</span> : null}
                        {show(r)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="x-quiet">Nothing stood out: no loops went round twice, no halts, no repeated questions or failing tools.</p>
        )}
      </section>

      <section aria-labelledby="fb-rv-steps">
        <h2 id="fb-rv-steps">Steps</h2>
        <table className="fb-rvsteps">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Ran</th>
              <th scope="col">Working</th>
              <th scope="col">Waited</th>
              <th scope="col">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {review.steps.map((s) => {
              const w = STEP_STATUS[s.status ?? 'none'];
              return (
                <tr key={s.key} className={s.runs ? undefined : 'is-not'}>
                  <th scope="row">
                    <span className={`x-st is-${w.tone}`} title={w.word}>
                      <Icon name={w.icon} size={14} />
                    </span>
                    {s.name}
                    {s.halts ? <span className="x-h"> · {s.halts === 1 ? 'halted once' : `halted ${s.halts} times`}</span> : null}
                  </th>
                  <td>{s.runs ? (s.runs === 1 ? 'once' : `${s.runs} times`) : '—'}</td>
                  <td>{s.ms ? duration(s.ms) : '—'}</td>
                  <td>{s.waitedMs ? duration(s.waitedMs) : '—'}</td>
                  <td>{s.tokens ? count(s.tokens) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="fb-rvtalk" aria-label="Talk it through">
        <p>
          <strong>Talk it through.</strong> An agent of its own reads this run’s log and files and explains what happened. It changes nothing, and nothing reaches the run’s agents.
        </p>
        <Button disabled={talking} onClick={() => void talk()}>
          <Icon name="chats" size={14} /> Talk it through
        </Button>
      </section>
    </div>
  );
}
