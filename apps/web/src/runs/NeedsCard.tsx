/**
 * One "needs you" item, answered in place (design §4.2): gate, halt, question or permission.
 * Open: who asks and what, the evidence, one button per answer with its consequence under it,
 * how long it has waited, and a comment field when an answer needs one. Answered: one line with
 * the outcome and no buttons (n8n "show outcome and remove buttons"). The pure part is needsModel.ts.
 */
import { sendsOnEnter } from './keys';
import { useEffect, useRef, useState } from 'react';
import { Button, type ButtonKind } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { ServerError } from '../server/http';
import { useServerAction } from '../server/useServerAction';
import { answerItem, readRunFile, type AnswerOption, type NeedsItem, type RunFile, type StepRow } from './api';
import { cardView, checkAnswer, needDomId, type CardView } from './needsModel';
import { FolderList } from './FileViewer';
import { loadView, markAnswered } from './store';
import { duration } from './words';


type Ev = { folder?: RunFile & { dir: true }; err?: string };

/** The evidence, kept compact so the answer stays in view: each file is a button that opens it in
 *  the file viewer (Markdown rendered there); a folder is listed with its files, each opening the same
 *  way. The card never inlines a file's content. */
function Evidence({ rid, show, onFile }: { rid: string; show: NeedsItem['show']; onFile: (path: string) => void }) {
  const first = show[0]?.path;
  const [ev, setEv] = useState<Ev>({});
  useEffect(() => {
    if (!first) return;
    let live = true;
    readRunFile(rid, first).then(
      (read) => live && setEv(read.dir ? { folder: read } : {}),
      (e: Error) => live && setEv({ err: e.message }),
    );
    return () => {
      live = false;
    };
  }, [rid, first]);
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
            <li key={f.path}>
              <Button className="x-open" title={`Open ${f.path}`} onClick={() => onFile(f.path)}>
                <Icon name="file" size={14} /> {f.name}
              </Button>
            </li>
          ),
        )}
      </ul>
      {ev.err ? <p className="x-quiet">{ev.err}</p> : null}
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
  after,
}: {
  item: NeedsItem;
  /** The status its step has now (a retried halt that then passed reads so). */ after?: StepRow['status'];
  onFile: (path: string) => void;
  /** Abandon… opens the confirm that asks why. */ onAbandon: (item: NeedsItem) => void;
  now: number;
  /** False on every open card but the first: one primary per view. */ primary?: boolean;
  /** Talk about this: a side conversation that knows this item (absent: no link, e.g. the inbox). */ onTalk?: (item: NeedsItem) => void;
}) {
  const v = cardView(item, now, primary, after);
  const [comment, setComment] = useState('');
  const { busy, err, setErr, run } = useServerAction();
  const field = useRef<HTMLTextAreaElement>(null);

  if (!v.open)
    return (
      <p className="fb-needs is-done" role="status" id={needDomId(item.id)} tabIndex={-1}>
        <Icon name={item.expired ? 'idle' : 'check'} size={14} className="x-g" />
        <span className="x-h">{v.head}</span>
        <span className="x-o" title={v.full}>
          {v.outcome}
        </span>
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
    setErr(undefined);
    const c = comment.trim();
    await run(
      async () => {
        await answerItem(item.rid, { item: item.id, answer: a.id, ...(c ? { comment: c } : {}) });
        markAnswered(item.id, { answer: a.id, label: a.label, ...(c ? { comment: c } : {}) });
      },
      'The answer did not reach the server.',
      (e) => e instanceof ServerError && e.status === 400 && field.current?.focus(),
    );
    void loadView(item.rid);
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
            onKeyDown={(e) => {
              // A reply is a message: Enter sends it (Shift+Enter, a new line).
              if (item.kind !== 'question' || !sendsOnEnter(e) || busy) return;
              e.preventDefault();
              const send = v.buttons.find((b) => b.id === 'reply') ?? v.buttons[0];
              if (send) void press(send);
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
