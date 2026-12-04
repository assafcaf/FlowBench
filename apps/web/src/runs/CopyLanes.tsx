/**
 * The copies of a block on one clock (docs/runs-copies.md §Parallel at a glance): a lane per copy,
 * so copies that work at the same time read as bars side by side, the way Buildkite's waterfall,
 * Temporal's timeline and Airflow's Gantt show parallel jobs. Each lane is the copy's steps, its
 * wait for a place hatched; rounds (a loop ran the block again) are groups on the same clock; the
 * merges back into the run's branch, which happen one at a time, are a phase of their own. A lane
 * of the latest round is a way in: it opens that copy below.
 */
import { useMemo } from 'react';
import type { CopySet, RunView } from './api';
import { itemsDone, timelineOf, type Span, type Timeline } from './copies';
import { Icon } from '../ui/Icon';
import { BLOCK_STATE, between, clock } from './words';

export interface CopyLanesProps {
  set: CopySet;
  run: Pick<RunView, 'items' | 'state'>;
  now: number;
  /** The copy the page follows (of the latest round). */
  current?: string | undefined;
  onOpen: (copy: string) => void;
}

const iso = (t: number) => new Date(t).toISOString();

export function CopyLanes({ set, run, now, current, onOpen }: CopyLanesProps) {
  const t = useMemo(() => timelineOf(set, run, now), [set, run, now]);
  const items = itemsDone(set).total;
  const at = (x: number) => `${(((x - t.from) / (t.to - t.from)) * 100).toFixed(3)}%`;
  const wide = (s: { from: number; to: number }) => `max(3px, ${(((s.to - s.from) / (t.to - t.from)) * 100).toFixed(3)}%)`;
  // "now" while a copy still works: the clock runs to this moment
  const live = t.rounds.some((r) => r.tracks.some((k) => k.live && (k.state === 'running' || k.state === 'needs-you')));
  return (
    <section className="fb-clanes" aria-label="The copies on one clock" data-copy-lanes={set.key}>
      <header className="x-head">
        <span className="x-what">
          <b>{t.rounds.length > 1 ? `${items} items · ${t.rounds.length} rounds` : `${items} copies`}</b>
          {t.peak > 1 ? <span className="x-peak"> · {t.peak} at once</span> : null}
        </span>
        <span className="x-clock" aria-label="From, to">
          {clock(iso(t.from), now)} – {live ? 'now' : clock(iso(t.to), now)} · {between(iso(t.from), t.to, now)}
        </span>
      </header>
      <div className="x-body">
        {t.rounds.map((r) => (
          <div key={r.n} className="x-round" role="list" aria-label={r.word || 'Copies'}>
            {r.word ? (
              <div className="x-rw" data-label="">
                {r.word}
                {r.peak > 1 ? <span className="x-q"> · {r.peak} at once</span> : null}
              </div>
            ) : null}
            {r.tracks.map((k) => {
              const w = BLOCK_STATE[k.state];
              const on = k.live && k.c.id === current;
              const name = `${k.c.label}${k.c.title ? ` ${k.c.title}` : ''}`;
              const body = (
                <>
                  <span className={`x-g is-${w.tone}`} title={w.word}>
                    <Icon name={w.icon} size={14} />
                    <span className="sr">{w.word}: </span>
                  </span>
                  <span className="x-n" title={name}>
                    <b>{k.c.label}</b>
                    {k.c.title ? <span className="x-t"> {k.c.title}</span> : null}
                  </span>
                  <span className="x-track">
                    {k.spans.map((s, i) => (
                      <i key={i} className={`x-s is-${s.tone}`} style={{ left: at(s.from), width: wide(s) }} title={spanTitle(k.c.label, s, now)} />
                    ))}
                  </span>
                </>
              );
              return k.live ? (
                <button key={`${r.n}:${k.c.id}`} type="button" role="listitem" className={`x-lane is-${k.state}${on ? ' is-on' : ''}`} aria-current={on ? 'true' : undefined} data-copy={k.c.id} onClick={() => onOpen(k.c.id)} title={`Follow ${name}`}>
                  {body}
                </button>
              ) : (
                <div key={`${r.n}:${k.c.id}`} role="listitem" className={`x-lane is-past is-${k.state}`} data-copy={k.c.id}>
                  {body}
                </div>
              );
            })}
          </div>
        ))}
        {t.merges.length ? <Merges t={t} at={at} wide={wide} now={now} /> : null}
      </div>
    </section>
  );
}

/** The merges back into the run's branch: one lane, because they happen one at a time. */
function Merges({ t, at, wide, now }: { t: Timeline; at: (x: number) => string; wide: (s: Span) => string; now: number }) {
  return (
    <div className="x-round x-merges" role="list" aria-label="Merged into the run, one at a time">
      <div className="x-lane is-merge" role="listitem">
        <span className="x-g" aria-hidden>
          <Icon name="branch" size={14} />
        </span>
        <span className="x-n" title="Each copy's work is merged into the run's branch, one at a time">
          <b>Merged</b> one at a time
        </span>
        <span className="x-track">
          {t.merges.map((m, i) => (
            <i key={i} className={`x-s is-${m.tone}`} style={{ left: at(m.from), width: wide(m) }} title={spanTitle(m.label, m, now)} />
          ))}
        </span>
      </div>
    </div>
  );
}

const spanTitle = (label: string, s: Span, now: number): string => `${label} · ${s.name} · ${s.word} · ${between(new Date(s.from).toISOString(), s.to, now)}`;
