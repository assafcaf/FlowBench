/**
 * Review (docs/run-view-spec.md §Review): a look back at a run, for the person to reflect on. Three
 * parts, the evidence first (GitHub's job summary, Temporal's event history):
 *
 * - Ran as defined: what the platform checked against the plan the run is pinned to. A check that
 *   did not hold is the platform's problem, never the workflow's.
 * - Worth a look: what stood out, each with where to see it. Observations, never a verdict and
 *   never a proposed change: the workflow is the person's, the platform runs it as written.
 * - Steps: each of the run's own steps as it ran.
 *
 * "Talk it through" opens a conversation of the Assistant's `run-review` profile about the run (its
 * own agent, told to read only), with the review and a record of the run attached. Nothing reaches
 * the run's own agents.
 */
import { useEffect, useRef, useState } from 'react';
import type { ReviewNoteKind, ReviewRef, ReviewStepState, RunReview as Review } from '@flowbench/run-view';
import { Button, EmptyState } from '../ui';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { RunsError } from '@flowbench/runs-client';
import { errorText } from '../server/http';
import { getReview, type RunView, type Talk, type TalkLine, type TranscriptLine } from './api';
import { reviewMessage } from './review';
import { followTalk, getTalk, listReviewTalks, openReviewTalk, sayInTalk, stopTalk } from './talks';
import { TalkAsks, TalkLines } from './TalkPanel';
import { sendsOnEnter } from './keys';
import { clock, count, duration } from './words';
import './review.css';

const NOTE_ICON: Record<ReviewNoteKind, IconName> = {
  loop: 'loop',
  conflict: 'branch',
  repeat: 'chats',
  'tool-errors': 'error',
  tokens: 'runs',
  waits: 'idle',
  dropped: 'message',
  uncommitted: 'diff',
  halt: 'blocked',
  ended: 'stop',
};

const STEP_STATE: Record<ReviewStepState, { icon: IconName; word: string; tone: string }> = {
  done: { icon: 'check', word: 'Done', tone: 'done' },
  skipped: { icon: 'idle', word: 'Skipped', tone: 'neutral' },
  cancelled: { icon: 'idle', word: 'Cancelled', tone: 'neutral' },
  halted: { icon: 'blocked', word: 'Halted', tone: 'needs' },
  unfinished: { icon: 'stop', word: 'Did not finish', tone: 'neutral' },
  'not-reached': { icon: 'idle', word: 'Not reached', tone: 'neutral' },
};

/** "once", "twice", "3 times". */
/** A refusal in its own words (the Gateway's, the run view's), else `fallback`. */
const why = (e: unknown, fallback: string): string => (e instanceof RunsError ? e.message : errorText(e, fallback));

const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${String(n)} times`);

export function RunReview({ run, lines, onShow }: { run: RunView; lines: TranscriptLine[]; onShow: (step: string) => void }) {
  const [review, setReview] = useState<Review | undefined>();
  const [err, setErr] = useState<string | undefined>();
  // worked out again when the run moves on (a run reviewed while it is stopped, then resumed)
  useEffect(() => {
    let live = true;
    setErr(undefined);
    getReview(run.rid).then(
      (r) => {
        if (live) setReview(r);
      },
      (e: unknown) => {
        if (live) setErr(why(e, 'The review could not be worked out.'));
      },
    );
    return () => {
      live = false;
    };
  }, [run.rid, run.state, run.lastEventAt]);

  if (err) return <EmptyState icon="error">{err}</EmptyState>;
  if (!review) return <p className="x-quiet">Looking back over the run…</p>;

  const names = new Map(review.steps.map((s) => [s.id, s.name]));
  const show = (r: ReviewRef) =>
    r.step !== undefined ? (
      <button type="button" className="fb-link x-show" title={`Open ${names.get(r.step) ?? 'this step'} in the run`} onClick={() => onShow(r.step ?? '')}>
        Show
      </button>
    ) : null;
  const off = review.checks.filter((c) => !c.ok);
  const ran = review.steps.filter((s) => s.runs > 0);

  return (
    <div className="fb-review" data-review>
      <p className="x-sum">
        <span>Took {duration(review.ms)}</span>
        {review.waitedMs ? <span>Waited on a person {duration(review.waitedMs)}</span> : null}
        {review.tokens !== undefined ? <span title="In (with cache writes) and out, as the agents' harness reported them">{count(review.tokens)} tokens</span> : null}
        <span>
          {ran.length} of {review.steps.length} steps ran
        </span>
      </p>

      <section aria-labelledby="fb-rv-def">
        <h2 id="fb-rv-def">Ran as defined</h2>
        <div className={`fb-rvcard${off.length ? ' is-off' : ''}`} data-checks={off.length ? 'off' : 'held'}>
          <p className="x-verdict">
            <Icon name={off.length ? 'warn' : 'check'} size={16} />
            {off.length
              ? `${String(off.length)} of ${String(review.checks.length)} checks did not hold. That is a platform problem, not your workflow’s.`
              : `The platform ran it as written · ${String(review.checks.length)} checks held`}
          </p>
          <details open={off.length > 0}>
            <summary>{off.length ? 'All checks' : 'What was checked'}</summary>
            <ul className="fb-rvchecks">
              {review.checks.map((c) => (
                <li key={c.id} className={c.ok ? 'is-ok' : 'is-off'}>
                  <span className="x-c">
                    <Icon name={c.ok ? 'check' : 'warn'} size={14} />
                    {c.text}
                    <span className="x-n">{c.checked ? ` · ${String(c.checked)} looked at` : ' · nothing of this kind ran'}</span>
                  </span>
                  {c.issues.length ? (
                    <ul className="fb-rvrefs">
                      {c.issues.map((r, k) => (
                        <li key={k}>
                          <span>{r.text}</span>
                          {show(r)}
                        </li>
                      ))}
                      {c.more ? <li className="x-quiet">and {c.more} more</li> : null}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </div>
      </section>

      <section aria-labelledby="fb-rv-look">
        <h2 id="fb-rv-look">Worth a look</h2>
        {review.notes.length ? (
          <ul className="fb-rvnotes">
            {review.notes.map((n) => (
              <li key={n.id} className="fb-rvcard" data-note={n.kind}>
                <p className="x-t">
                  <Icon name={NOTE_ICON[n.kind]} size={16} />
                  {n.title}
                </p>
                {n.refs.length ? (
                  <ul className="fb-rvrefs">
                    {n.refs.map((r, k) => (
                      <li key={k}>
                        <span>{r.text}</span>
                        {r.at !== undefined ? <span className="x-at">{clock(r.at)}</span> : null}
                        {show(r)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="x-quiet">Nothing stood out: no loop went round twice, nothing halted, no question came back, no tool kept failing.</p>
        )}
      </section>

      <section aria-labelledby="fb-rv-steps">
        <h2 id="fb-rv-steps">Steps</h2>
        <table className="fb-rvsteps">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Ran</th>
              <th scope="col">Took</th>
              <th scope="col">Waited on a person</th>
              <th scope="col">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {review.steps.map((s) => {
              const w = STEP_STATE[s.state];
              return (
                <tr key={s.id} className={s.runs ? undefined : 'is-not'} data-step={s.id}>
                  <th scope="row">
                    <span className={`x-st is-${w.tone}`} title={w.word}>
                      <Icon name={w.icon} size={14} />
                    </span>
                    {s.name}
                    {s.halts ? <span className="x-h"> · halted {times(s.halts)}</span> : null}
                    {s.models.length ? <span className="x-h" title="The model its agents ran on, as their harness named it"> · {s.models.join(', ')}</span> : null}
                  </th>
                  <td>{s.runs ? times(s.runs) : '—'}</td>
                  <td>{s.ms ? duration(s.ms) : '—'}</td>
                  <td>{s.waitedMs ? duration(s.waitedMs) : '—'}</td>
                  <td>{s.tokens !== undefined ? count(s.tokens) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <TalkItThrough run={run} review={review} lines={lines} />
    </div>
  );
}

/** The review talk: none yet (a button), or the newest one, followed live, with a box to go on. */
function TalkItThrough({ run, review, lines }: { run: RunView; review: Review; lines: TranscriptLine[] }) {
  const rid = run.rid;
  const [talk, setTalk] = useState<{ talk: Talk; lines: TalkLine[] } | undefined>();
  const [tid, setTid] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  // the run's newest review talk, if there is one
  useEffect(() => {
    let live = true;
    listReviewTalks(rid).then(
      (ts) => {
        if (live && ts[0]) setTid((t) => t ?? ts[0]?.id);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [rid]);

  // read it, then follow its events until the page leaves it
  useEffect(() => {
    if (tid === undefined) return;
    const stop = new AbortController();
    void (async () => {
      try {
        const got = await getTalk(rid, tid);
        if (stop.signal.aborted) return;
        setTalk({ talk: got.talk, lines: got.lines });
        await followTalk(rid, got.conversation, got.events, stop.signal, (t, l) => {
          setTalk({ talk: t, lines: l });
        });
      } catch (e) {
        if (!stop.signal.aborted) setErr(errorText(e, 'The talk could not be read.'));
      }
    })();
    return () => {
      stop.abort();
    };
  }, [rid, tid]);

  const start = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      setTid(await openReviewTalk(rid, reviewMessage(review, run, lines)));
    } catch (e) {
      setErr(errorText(e, 'The talk did not start.'));
    } finally {
      setBusy(false);
    }
  };
  const say = async () => {
    const t = text.trim();
    if (!t || tid === undefined) return;
    setBusy(true);
    setErr(undefined);
    try {
      await sayInTalk(tid, t);
      setText('');
    } catch (e) {
      setErr(errorText(e, 'Not sent.'));
    } finally {
      setBusy(false);
    }
  };

  if (tid === undefined)
    return (
      <section className="fb-rvtalk" aria-label="Talk it through">
        <p>
          <strong>Talk it through.</strong> An agent of its own reads this review and a record of the run and explains what happened. It changes nothing, and nothing reaches the run’s agents.
        </p>
        <Button disabled={busy} onClick={() => void start()}>
          <Icon name="chats" size={14} /> Talk it through
        </Button>
        {err ? <p className="x-note" role="alert">{err}</p> : null}
      </section>
    );

  const t = talk?.talk;
  return (
    <section className="fb-rvconv" aria-label="Talk it through" data-review-talk>
      <p className="x-head">
        <Icon name="chats" size={14} /> Talking it through
        {t ? <span className="x-t"> · {clock(t.startedAt)}</span> : null}
      </p>
      {t && talk?.lines.length ? (
        <>
          <TalkLines lines={talk.lines} rid={rid} talk={t} run={run} />
          {t.permission ? <TalkAsks rid={rid} talk={t} /> : null}
        </>
      ) : null}
      {!t || t.working ? <p className="x-working">{talk?.lines.length ? 'Thinking…' : 'Reading the run…'}</p> : null}
      {t?.note ? <p className="x-note" role="alert">{t.note}</p> : null}
      {err ? <p className="x-note" role="alert">{err}</p> : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void say();
        }}
      >
        <textarea
          ref={box}
          aria-label="Ask about the run"
          placeholder="Ask about what happened…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (sendsOnEnter(e)) {
              e.preventDefault();
              void say();
            }
          }}
        />
        {t?.working ? (
          <Button onClick={() => void stopTalk(tid)}>
            <Icon name="stop" size={14} /> Stop
          </Button>
        ) : (
          <Button kind="primary" type="submit" disabled={busy || !text.trim()}>
            <Icon name="send" size={14} /> Send
          </Button>
        )}
      </form>
      <p className="x-note">It reads only. What to change in the workflow, if anything, is yours.</p>
    </section>
  );
}
