/**
 * One "needs you" item, answered in place (design §4.2): gate, halt, question or permission.
 * Open: who asks and what, the evidence, one button per answer with its consequence under it,
 * how long it has waited, and a comment field when an answer needs one. Answered: one line with
 * the outcome and no buttons (n8n "show outcome and remove buttons"). `cardView` is the pure part.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, type ButtonKind } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { answerItem, readRunFile, RunsError, type AnswerOption, type NeedsItem, type RunFile } from './api';
import { FileText, FolderList } from './FileViewer';
import { loadView, markAnswered } from './store';
import { clock, duration } from './words';

export const SAY_WHAT = 'Say what must change.';

/** The card's element id, so a link (the Inbox, a notification) can land on that request. */
export const needDomId = (item: string): string => `need-${item}`;

/** The past tense of an answer's first word: "Approve" → "Approved", "Send" → "Sent". */
export function pastOf(label: string): string {
  const clean = label.replace(/…$/, '').trim();
  const [first = '', ...rest] = clean.split(/\s+/);
  const irregular: Record<string, string> = { send: 'Sent', stop: 'Stopped', reject: 'Rejected', allow: 'Allowed', deny: 'Denied', retry: 'Retried' };
  const w = first.toLowerCase();
  const past = irregular[w] ?? (w.endsWith('e') ? `${first}d` : `${first}ed`);
  return [past.charAt(0).toUpperCase() + past.slice(1), ...rest].join(' ');
}

export interface CardView {
  open: boolean;
  /** "Approve design · asks tech-lead" */
  head: string;
  /** The answer buttons (none once answered). */
  buttons: Array<AnswerOption & { primary: boolean; danger: boolean }>;
  /** A comment field is drawn: some answer needs one. */
  comment: boolean;
  commentLabel: string;
  /** The one line an answered item collapses to. */
  outcome?: string;
}

const negative = (a: AnswerOption) => /^(reject|abandon|deny|cancel)/i.test(a.id) || /^reject/.test(a.kind ?? '');

/** `primary: false` when another card on the view already holds the one primary. */
export function cardView(item: NeedsItem, now: number = Date.now(), primary = true): CardView {
  const who = item.asks ? ` · asks ${item.asks}` : '';
  const head =
    item.kind === 'permission'
      ? `Permission${item.step ? ` · ${item.step}` : ''}${who}`
      : item.kind === 'question'
        ? `Question${who}`
        : item.kind === 'halt'
          ? `${item.step ?? item.key ?? 'A step'} halted`
          : `${item.step ?? item.key ?? 'Gate'}${who}`;
  const commentLabel = item.kind === 'question' ? 'Your reply' : item.kind === 'halt' ? 'Note for the retry (optional): what to do differently' : 'Comment';
  if (item.answered || item.expired) {
    const a = item.answered;
    let outcome: string;
    if (!a) outcome = 'Expired: the turn ended before an answer';
    else if (a.by === 'elsewhere') outcome = `Answered elsewhere · ${a.label || a.answer}`;
    else {
      const verb = item.kind === 'question' ? 'Replied' : item.kind === 'permission' ? `“${a.label}”` : pastOf(a.label || a.answer);
      outcome = [`${verb} by you`, clock(a.at, now), a.comment ? `‘${a.comment}’` : ''].filter(Boolean).join(' · ');
    }
    return { open: false, head, buttons: [], comment: false, commentLabel, outcome };
  }
  const firstPositive = item.answers.findIndex((a) => !negative(a));
  const buttons = item.answers.map((a, i) => ({ ...a, primary: primary && i === firstPositive, danger: a.id === 'abandon' }));
  // Abandon asks for its reason in its own confirm (it ends the run), not in the card.
  return { open: true, head, buttons, comment: item.kind === 'halt' || item.answers.some((a) => a.needsComment && a.id !== 'abandon'), commentLabel };
}

/** What pressing an answer does before it is sent: needs a comment that is missing → ask for it. */
export function checkAnswer(a: Pick<AnswerOption, 'needsComment'>, comment: string): string | undefined {
  return a.needsComment && !comment.trim() ? SAY_WHAT : undefined;
}

/** Evidence longer than this many lines is folded, with Show all. */
export const FOLD_LINES = 20;
export const isLong = (text: string): boolean => text.replace(/\n+$/, '').split('\n').length > FOLD_LINES;

/** Which file the card shows inline: the first evidence path when it is a file, else the first
 *  file of the folder it names (none for an empty folder). */
export const inlinePath = (first: string, read: RunFile): string | undefined => (read.dir ? read.files[0]?.path : first);

type Ev = { folder?: RunFile & { dir: true }; inline?: { path: string; text: string }; err?: string };

/** The evidence: each file a link to the viewer; a folder listed with its files; the first file
 *  shown inline (Markdown rendered), folded when long, so the answer is given with it in view. */
function Evidence({ rid, show, onFile }: { rid: string; show: NeedsItem['show']; onFile: (path: string) => void }) {
  const first = show[0]?.path;
  const [ev, setEv] = useState<Ev>({});
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!first) return;
    let live = true;
    (async () => {
      try {
        const read = await readRunFile(rid, first);
        const at = inlinePath(first, read);
        const folder = read.dir ? read : undefined;
        const text = !at ? undefined : read.dir ? await readRunFile(rid, at) : read;
        if (live) setEv({ ...(folder ? { folder } : {}), ...(at && text && !text.dir ? { inline: { path: at, text: text.text } } : {}) });
      } catch (e) {
        if (live) setEv({ err: (e as Error).message });
      }
    })();
    return () => {
      live = false;
    };
  }, [rid, first]);
  const long = !!ev.inline && isLong(ev.inline.text);
  const link = (path: string, name: string) => (
    <button type="button" className="fb-link" onClick={() => onFile(path)} title={path}>
      <Icon name="file" size={14} /> {name}
    </button>
  );
  return (
    <div className="x-evidence">
      <ul className="x-files" aria-label="Look at">
        {show.map((f, i) =>
          i === 0 && ev.folder ? (
            <li key={f.path} className="x-dir">
              <span className="x-dn" title={f.path}>
                <Icon name="folder" size={14} /> {f.name}
              </span>
              <FolderList files={ev.folder.files} onOpen={onFile} label={`Files in ${f.name}`} />
            </li>
          ) : (
            <li key={f.path}>{link(f.path, f.name)}</li>
          ),
        )}
      </ul>
      {ev.inline ? (
        <figure className="x-inline" aria-label={ev.inline.path.split('/').pop()}>
          <div className={`x-ev${long && !all ? ' is-folded' : ''}`}>
            <FileText path={ev.inline.path} text={ev.inline.text} />
          </div>
          {long ? (
            <Button kind="quiet" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show less' : 'Show all'}
            </Button>
          ) : null}
        </figure>
      ) : ev.err ? <p className="x-quiet">{ev.err}</p> : null}
    </div>
  );
}

export function NeedsCard({
  item,
  onFile,
  onAbandon,
  now,
  primary = true,
  onTalk,
}: {
  item: NeedsItem;
  onFile: (path: string) => void;
  /** Abandon… opens the confirm that asks why. */ onAbandon: (item: NeedsItem) => void;
  now: number;
  /** False on every open card but the first: one primary per view. */ primary?: boolean;
  /** Talk about this: a side conversation that knows this item (absent: no link, e.g. the inbox). */ onTalk?: (item: NeedsItem) => void;
}) {
  const v = cardView(item, now, primary);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  if (!v.open)
    return (
      <p className="fb-needs is-done" role="status" id={needDomId(item.id)} tabIndex={-1}>
        <Icon name={item.expired ? 'idle' : 'check'} size={14} className="x-g" />
        <span className="x-h">{v.head}</span>
        <span className="x-o">{v.outcome}</span>
      </p>
    );

  const press = async (a: AnswerOption) => {
    if (a.id === 'abandon') return onAbandon(item);
    const miss = checkAnswer(a, comment);
    if (miss) {
      setErr(item.kind === 'question' ? 'Write your reply first.' : miss);
      field.current?.focus();
      return;
    }
    setBusy(true);
    setErr(undefined);
    try {
      const c = comment.trim();
      await answerItem(item.rid, { item: item.id, answer: a.id, ...(c ? { comment: c } : {}) });
      markAnswered(item.id, { answer: a.id, label: a.label, ...(c ? { comment: c } : {}) });
    } catch (e) {
      setErr(e instanceof RunsError ? e.message : 'The answer did not reach the server.');
      if (e instanceof RunsError && e.status === 400) field.current?.focus();
    } finally {
      setBusy(false);
      void loadView(item.rid);
    }
  };

  const kindOf = (b: CardView['buttons'][number]): ButtonKind | undefined => (b.primary ? 'primary' : b.danger ? 'danger' : undefined);
  const consequence = (b: AnswerOption) => b.consequence?.replace(/^\w/, (c) => c.toLowerCase());

  return (
    <section className={`fb-needs is-${item.kind}`} aria-label={v.head} id={needDomId(item.id)} tabIndex={-1}>
      <header className="x-head">
        {/* The run's header already says "Needs you"; the card keeps the glyph. */}
        <span className="x-tag" title="Needs you">
          <Icon name="message" size={14} />
        </span>
        <span className="x-h">{v.head}</span>
        <span className="x-wait">Waiting {duration(now - Date.parse(item.since))}</span>
      </header>
      {item.kind === 'question' ? (
        <div className="x-q is-md">
          <Markdown text={item.question} />
        </div>
      ) : (
        <p className="x-q">{item.question}</p>
      )}
      {item.tool ? (
        <div className="x-tool">
          <span className="x-tt">{item.tool.title}</span>
          {item.tool.detail ? <pre className="x-detail">{item.tool.detail}</pre> : null}
        </div>
      ) : null}
      {item.show.length ? <Evidence rid={item.rid} show={item.show} onFile={onFile} /> : null}
      {v.comment ? (
        <label className="x-comment">
          <span className="x-l">{v.commentLabel}</span>
          <textarea
            ref={field}
            className="fb-input fb-area"
            rows={item.kind === 'question' ? 3 : 2}
            value={comment}
            aria-invalid={!!err && !comment.trim()}
            onChange={(e) => {
              setComment(e.target.value);
              if (err) setErr(undefined);
            }}
          />
        </label>
      ) : null}
      {err ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {err}
        </p>
      ) : null}
      <div className="x-answers">
        {v.buttons.map((b) => (
          <div key={b.id} className="x-ans">
            <Button kind={kindOf(b)} disabled={busy} onClick={() => void press(b)}>
              {b.label}
            </Button>
            {b.consequence ? (
              <span className="x-c">
                <Icon name="arrow" size={14} /> {consequence(b)}
              </span>
            ) : null}
          </div>
        ))}
        {onTalk && item.kind !== 'permission' ? (
          <Button kind="quiet" className="x-talk" title="Ask about it, or have it fixed, in a side conversation that knows the run" onClick={() => onTalk(item)}>
            <Icon name="chats" size={14} /> Talk about this
          </Button>
        ) : null}
      </div>
    </section>
  );
}
