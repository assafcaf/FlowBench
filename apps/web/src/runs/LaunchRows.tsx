/** The launch's rows, in the Run dialog and in Continue on vN: one stage each, with the one action its fix names. */
import { Fragment, type ReactNode } from 'react';
import { Button, Fold, Stepper } from '../ui/controls';
import { Icon } from '../ui/Icon';
import type { LaunchAct, LaunchStep } from './api';
import { ACT_LABEL, STAGE_WORD, STATE_SHOW } from './dialogModel';
import { TRIALS, credentialWords, pushWords, type RunCredential, type RunPush } from '@flowbench/contracts';

/** Server words with `code` in backticks: the backticks become code, never raw marks. */
export function Said({ text }: { text: string }): ReactNode {
  return text.split(/`([^`]+)`/).map((t, i) => (i % 2 ? <code key={i}>{t}</code> : <Fragment key={i}>{t}</Fragment>));
}

/**
 * A stage. A failed stage's fix says what to do and carries the button that does it (QA P5-4);
 * `onAct` does it, `busy` while it runs. Without `onAct` (a stage replayed after the dialog moved
 * on) the words stay and the button is not drawn.
 */
export function StageRow({ s, onAct, busy, labels }: { s: LaunchStep; onAct?: (act: LaunchAct) => void; busy?: boolean; labels?: Partial<Record<LaunchAct, string>> }) {
  const show = STATE_SHOW[s.state];
  const fix = s.state === 'failed' ? s.fix : undefined;
  return (
    <li className={`x-stage is-${s.state}`} aria-label={`${STAGE_WORD[s.stage]}: ${show.word}. ${s.text}`}>
      <Icon name={show.icon} size={16} className={`x-g${s.state === 'running' ? ' is-pulse' : ''}`} />
      <span className="x-n">{STAGE_WORD[s.stage]}</span>
      <span className="x-txt">
        <span className="x-line">
          <Said text={s.text} />
        </span>
        {s.note ? (
          <span className="x-fix">
            <Said text={s.note} />
          </span>
        ) : null}
        {fix ? (
          <span className="x-fix" data-act={fix.act}>
            <Said text={fix.text} />
          </span>
        ) : null}
        {fix && onAct ? (
          <span className="x-sfix">
            <Button size="md" disabled={!!busy} data-act={fix.act} onClick={() => onAct(fix.act)}>
              {busy ? 'Working…' : (labels?.[fix.act] ?? ACT_LABEL[fix.act])}
            </Button>
          </span>
        ) : null}
        {s.output ? (
          <Fold title="Details">
            <pre className="x-pre">{s.output}</pre>
          </Fold>
        ) : null}
      </span>
      {/* the glyph says todo and done; the word is there when the state is news */}
      {s.state === 'running' || s.state === 'skip' || s.state === 'failed' ? <span className="x-w">{show.word}</span> : null}
    </li>
  );
}

/** A note under the dialog: an error, and when it asks for an action, that action's button (QA P5-4). */
export function DialogNote({ note, onAct, busy }: { note: { text: string; act?: LaunchAct }; onAct?: (act: LaunchAct) => void; busy?: boolean }) {
  return (
    <p className="x-err" role="alert">
      <Icon name="error" size={14} /> <Said text={note.text} />
      {note.act && onAct ? (
        <>
          {' '}
          <Button size="md" disabled={!!busy} data-act={note.act} onClick={() => onAct(note.act!)}>
            {ACT_LABEL[note.act]}
          </Button>
        </>
      ) : null}
    </p>
  );
}

/**
 * ADR-0047 amendment 1: every credential the run's agents will hold, one line per tool server, as
 * the engine read them; a token whose shape reaches all its owner can reach is marked. Starting the
 * run consents to them, and the line under the list says so.
 */
export function CredentialList({ credentials }: { credentials: ReadonlyArray<RunCredential> }) {
  if (credentials.length === 0) return null;
  return (
    <section className="x-creds" aria-label="What the run's agents act as" data-credentials>
      <div className="x-l">What its agents act as</div>
      <ul>
        {credentials.map((c) => {
          const wide = c.secrets.some((s) => s.reach !== undefined);
          return (
            <li key={c.server} data-credential={c.server} className={wide ? 'is-wide' : undefined}>
              <Icon name={wide ? 'warn' : 'key'} size={14} className="x-g" />
              <span>{credentialWords(c)}</span>
            </li>
          );
        })}
      </ul>
      <p className="x-quiet x-cap">Starting the run lets its agents use these. A fine-grained token limited to the repositories runs need keeps them to that (Settings › Runs).</p>
    </section>
  );
}

/** ADR-0069: run the version several times from one start, as a set of trials compared on its version page. */
export function TrialsRow({ times, onChange, disabled }: { times: number; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <section className="x-creds x-trials" aria-label="How many times to run">
      <label className="x-row">
        <span className="x-l">Times to run</span>
        <Stepper ariaLabel="Times to run" min={1} max={TRIALS.max} value={times} disabled={!!disabled} onChange={(v) => onChange(v ?? 1)} />
      </label>
      {times > 1 ? <p className="x-quiet x-cap">{times} runs start together, each on its own branch, as one set of trials. The version&apos;s page shows how many ended done and what they spent, and you can record the set as a result.</p> : null}
    </section>
  );
}

/**
 * ADR-0048 amendment 5: where the run can push, beside what its agents act as. A repository with an
 * origin git asks a credential for offers the machine's secrets to grant; none is picked until the
 * person picks one, and with none a push fails in git's own words. A wide token is said (M9): the
 * engine does not limit what a token reaches.
 */
export function PushRow({ push, secret, onPick, disabled }: { push: RunPush | undefined; secret: string | undefined; onPick: (secret: string | undefined) => void; disabled?: boolean }) {
  const reach = secret !== undefined ? push?.secrets.find((s) => s.name === secret)?.reach : undefined;
  const can = push?.host !== undefined && secret !== undefined;
  return (
    <section className="x-creds x-push" aria-label="Where the run can push" data-push={can ? 'granted' : push === undefined ? 'no-origin' : push.host === undefined ? 'no-credential-asked' : 'none'}>
      <div className="x-l">Where it can push</div>
      <ul>
        <li className={reach !== undefined ? 'is-wide' : undefined}>
          <Icon name={reach !== undefined ? 'warn' : can ? 'key' : 'blocked'} size={14} className="x-g" />
          <span>{pushWords(push, secret)}</span>
        </li>
      </ul>
      {push?.host !== undefined ? (
        <label className="x-row">
          <span className="x-l">Push as</span>
          <select className="fb-input" value={secret ?? ''} disabled={!!disabled} onChange={(e) => onPick(e.target.value === '' ? undefined : e.target.value)} data-push-pick>
            <option value="">No credential</option>
            {push.secrets.map((s) => (
              <option key={s.name} value={s.name}>
                the token in {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {reach !== undefined ? <p className="x-quiet x-cap">{secret} reaches {reach}, and the run&apos;s agents can act on all of it. A fine-grained token limited to the repositories runs need keeps them to that (Settings › Runs).</p> : null}
      {push?.host !== undefined && push.secrets.length === 0 ? <p className="x-quiet x-cap">This machine holds no secret to grant. Set a token in Settings › Runs, then look again.</p> : null}
    </section>
  );
}
