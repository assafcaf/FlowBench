/** Who works inside a block and what each one is doing (docs/runs-activity.md). */
import { Icon, TypeIcon } from '../../ui/Icon';
import type { Lane, Tally } from '../api';
import { BLOCK_STATE } from '../words';
import { foldProofs, laneCounts, laneSays, laneTime, proofName, tallyWords } from '../activity';
import { showVoice } from '../Transcript';
import { useRunGraph } from './context';

/** A tally as words, with a thin bar only when the total is known (no guessed percentages). */
function TallyLine({ t }: { t: Tally }) {
  const seg = (n: number | undefined, cls: string) => (t.total && n ? <span className={cls} style={{ flexGrow: n }} /> : null);
  const left = t.total ? t.total - t.done : 0;
  return (
    <div className="x-tally">
      {t.total ? (
        <span className="x-bar" aria-hidden>
          {seg(t.failed, 'is-failed')}
          {seg(t.passed ?? (t.failed === undefined ? t.done : undefined), 'is-done')}
          {seg(t.skipped, 'is-skip')}
          {left > 0 ? <span className="is-left" style={{ flexGrow: left }} /> : null}
        </span>
      ) : null}
      <span className="x-tw">{tallyWords(t)}</span>
    </div>
  );
}

/**
 * Who works inside the block and what each one is doing (docs/runs-activity.md): one row per
 * agent or script, its state as glyph + word, what it was asked, what it does now (or what it
 * reported), its time. A running row that has been silent for a while says "quiet".
 */
export function Activity({ lanes: all }: { lanes: Lane[] }) {
  const { now } = useRunGraph();
  // Rule proofs are marks on the agent that ran them, not rows of their own (unless one fails).
  const lanes = foldProofs(all);
  const counts = lanes.length > 1 ? laneCounts(lanes) : '';
  // A fan-out runs one agent many times: name it once, above, not on every row.
  const one = lanes.length > 1 && lanes.every((l) => l.who === lanes[0]!.who && l.kind === lanes[0]!.kind) ? lanes[0]! : undefined;
  const whoIcon = (l: Lane) => <TypeIcon kind={l.kind === 'agent' ? { entity: 'agent' } : { step: 'script' }} size={14} />;
  return (
    <section className={`fb-ract${one ? ' is-one' : ''}`} aria-label="Activity">
      <h4 className="x-cap">
        Activity
        {one ? ' · ' : null}
        {one ? (
          <span className="x-who">
            {whoIcon(one)}
            {one.who} on {lanes.length} tasks
          </span>
        ) : null}
        {counts ? <span className="x-counts"> · {counts}</span> : null}
      </h4>
      <ol>
        {lanes.map((l) => {
          const w = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
          const t = laneTime(l, now);
          const says = laneSays(l);
          return (
            <li key={l.id} className={`x-lane is-${l.state}`}>
              <span className={`x-g is-${w.tone}`} title={w.word} aria-hidden>
                <Icon name={w.icon} size={14} />
              </span>
              {one ? null : (
                <span className="x-who">
                  {whoIcon(l)}
                  {l.who}
                </span>
              )}
              {l.id.startsWith('a-') || l.id.startsWith('e-') ? (
                <button type="button" className="fb-link x-what" onClick={() => showVoice(l.id)} title="Show its transcript">
                  {l.title ?? l.who}
                </button>
              ) : (
                <span className="x-what">{l.title ?? ''}</span>
              )}
              <span className="x-time">
                <span className="sr">{w.word} · </span>
                {l.tools ? `${l.tools} tools · ` : ''}
                <span className={t.quiet ? 'is-quiet' : undefined} title={t.quiet ? 'No sign of life lately' : undefined}>
                  {t.text}
                </span>
              </span>
              {says ? (
                <span className={`x-now${l.state === 'running' && l.now ? ' is-live' : ''}`} title={says}>
                  {says}
                </span>
              ) : null}
              {l.proofs?.length ? (
                <span className="x-proofs" aria-label="Rules it proved">
                  {l.proofs.map((p) => {
                    const pw = BLOCK_STATE[p.state === 'waiting' ? 'needs-you' : p.state];
                    return (
                      <span key={p.id} className={`x-proof is-${pw.tone}`} title={`${p.who}: ${pw.word}`}>
                        <Icon name={pw.icon} size={14} />
                        <span className="sr">{pw.word}: </span>
                        {proofName(p)}
                      </span>
                    );
                  })}
                </span>
              ) : null}
              {l.tally ? <TallyLine t={l.tally} /> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
