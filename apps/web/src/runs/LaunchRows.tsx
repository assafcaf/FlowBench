/** The launch's rows, in the Run dialog and in Continue on vN: one stage each, and what the run writes. */
import { Fragment, type ReactNode } from 'react';
import { Button, Fold } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { href } from '../store/route';
import type { LaunchPlan, LaunchStep } from './api';
import { ACTION_WORD, commitExtra, fileFold, STAGE_WORD, STATE_SHOW } from './dialogModel';

/** Server words with `code` in backticks: the backticks become code, never raw marks. */
export function Said({ text }: { text: string }): ReactNode {
  return text.split(/`([^`]+)`/).map((t, i) => (i % 2 ? <code key={i}>{t}</code> : <Fragment key={i}>{t}</Fragment>));
}

/** What a stage's files can be: committed on the branch, or set aside (git stash). */
export type SaveAction = 'commit' | 'stash';

/** `onSave`: the check's uncommitted files get one-press fixes (commit, set aside); `saving` is the one under way. */
export function StageRow({ s, onSave, saving, onReplace, replacing }: { s: LaunchStep; onSave?: (action: SaveAction, paths: string[]) => void; saving?: SaveAction; onReplace?: (paths: string[]) => void; replacing?: boolean }) {
  const show = STATE_SHOW[s.state];
  const files = onSave && s.dirty?.length ? s.dirty : undefined;
  const one = files?.length === 1;
  const swap = onReplace && s.state === 'failed' && s.replace?.length ? s.replace : undefined;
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
        {s.state === 'failed' && (s.fix || s.link) ? (
          <span className="x-fix">
            {s.fix ? <Said text={s.fix} /> : null}
            {s.link === 'dress' ? (
              <>
                {' '}
                <a className="fb-link" href={href({ screen: 'export' })}>
                  Open Dress
                </a>
              </>
            ) : null}
          </span>
        ) : null}
        {swap ? (
          <span className="x-sfix">
            <Button size="md" disabled={!!replacing} title={`Write the workflow's ${swap.join(', ')} over yours; yours stay in git history`} onClick={() => onReplace!(swap)}>
              {replacing ? 'Looking again…' : swap.length === 1 ? "Use the workflow's version" : "Use the workflow's versions"}
            </Button>
          </span>
        ) : null}
        {files ? (
          <span className="x-sfix">
            <Button size="md" kind={s.state === 'failed' ? undefined : 'quiet'} disabled={!!saving} title={`Commit ${files.join(', ')} on this branch`} onClick={() => onSave!('commit', files)}>
              {saving === 'commit' ? 'Committing…' : one ? 'Commit it' : 'Commit them'}
            </Button>
            {s.state === 'failed' ? (
              <Button size="md" disabled={!!saving} title="git stash: out of the way now, back with git stash pop" onClick={() => onSave!('stash', files)}>
                {saving === 'stash' ? 'Setting aside…' : one ? 'Set it aside' : 'Set them aside'}
              </Button>
            ) : null}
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

export function Confirm({ plan }: { plan: LaunchPlan }) {
  const writes = plan.files.length > 0;
  const rows = writes ? plan.files.map((f) => ({ path: f.path, word: ACTION_WORD[f.action] })) : (plan.commit?.paths ?? []).map((path) => ({ path, word: '' }));
  const { shown, more } = fileFold(rows);
  const branch = plan.commit?.branch ?? plan.branch;
  // The commit also holds the harness's own bookkeeping (the lock, its base copies): folded under it.
  const extra = writes ? commitExtra(plan) : [];
  const row = (f: { path: string; word: string }) => (
    <li key={f.path}>
      {f.word ? <span className="x-act">{f.word}</span> : null}
      <span className="x-p">{f.path}</span>
    </li>
  );
  return (
    <section className="x-confirm" aria-label="What it writes">
      <p>
        {writes ? 'Writes these files in ' : 'Commits these files in '}
        <strong>{plan.folderName}</strong>
        {writes && plan.commit ? ' and commits them' : ''}
        {branch ? (
          <>
            {' on '}
            <strong>{branch}</strong>
          </>
        ) : null}
        :
      </p>
      <ul className="x-files">{shown.map(row)}</ul>
      {more.length ? (
        <Fold title={`and ${more.length} more`}>
          <ul className="x-files">{more.map(row)}</ul>
        </Fold>
      ) : null}
      {plan.commit ? <code className="x-msg">{plan.commit.message}</code> : null}
      {extra.length ? (
        <Fold title={`Also commits ${extra.length} FlowBench file${extra.length === 1 ? '' : 's'}`}>
          <ul className="x-files">{extra.map((path) => row({ path, word: '' }))}</ul>
        </Fold>
      ) : null}
    </section>
  );
}
