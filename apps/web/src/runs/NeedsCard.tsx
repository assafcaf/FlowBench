/**
 * One "needs you" item, answered in place (design §4.2): gate, halt, question or permission.
 * Open: who asks and what, the evidence, one button per answer with its consequence inside it,
 * and how long it has waited. A question whose question file (ADR-0016) offers a list of answers in
 * its own words (present.ts reads it, the agent is never asked for a shape) shows them as numbered
 * buttons, with "Something else…" for your own words. A note is folded behind "Add a note" until an answer needs one. Answered: one line with
 * the outcome and no buttons (n8n "show outcome and remove buttons"). The pure part is needsModel.ts.
 */
import { sendsOnEnter } from './keys';
import { useEffect, useRef, useState } from 'react';
import { Button, type ButtonKind } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { RunsError } from '@flowbench/runs-client';
import { useServerAction } from '../server/useServerAction';
import { answerItem, readRunFile, type AnswerOption, type NeedsItem, type RunFile, type StepRow } from './api';
import { cardView, checkAnswer, needDomId, splitAsk, type CardView } from './needsModel';
import { choicesOf, cleanText, type Choice } from './present';
import { FolderList } from './FileViewer';
import { loadView, markAnswered } from './store';
import { duration } from './words';
import { usePending } from '../shell/pending';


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

/** An open question's file as the agent wrote it (its first evidence, the file the engine asked on); undefined until read, or when it can't be. */
function useQuestionFile(item: NeedsItem, open: boolean): string | undefined {
  const path = open && item.kind === 'question' ? item.show[0]?.path : undefined;
  const [text, setText] = useState<{ path: string; text: string }>();
  useEffect(() => {
    if (!path) return;
    let live = true;
    readRunFile(item.rid, path).then(
      (read) => live && !read.dir && setText({ path, text: read.text }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [item.rid, path]);
  return path && text?.path === path ? text.text : undefined;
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
  // QA P16-3: while an update waits, a button that starts work says so instead of failing on click
  const waiting = usePending();
  const v = cardView(item, now, primary, after);
  const [comment, setComment] = useState('');
  const { busy, err, setErr, run } = useServerAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const qfile = useQuestionFile(item, v.open);
  // The answers it offers come from its question file (ADR-0016), never from its reply: a reply can
  // hold other lists (topics, next steps), and a chip from one of those would send an unrelated answer.
  const offer = qfile !== undefined ? choicesOf(qfile) : undefined;
  const asked = splitAsk(item.question);
  // The note (or your own reply) is folded until you ask for it, or an answer needs it.
  const [writing, setWriting] = useState(false);
  const [focusNote, setFocusNote] = useState(false);
  useEffect(() => {
    if (focusNote && field.current) {
      field.current.focus();
      setFocusNote(false);
    }
  }, [focusNote, writing]);
  const openNote = () => {
    setWriting(true);
    setFocusNote(true);
  };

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
      openNote();
      return;
    }
    await send(a, comment.trim());
  };

  /** Picking one of the answers the question offered sends its words as your reply. */
  const pick = (c: Choice) => {
    const reply = v.buttons.find((b) => b.id === 'reply') ?? v.buttons[0];
    if (reply) void send(reply, c.reply);
  };

  const send = async (a: AnswerOption, c: string) => {
    setErr(undefined);
    await run(
      async () => {
        await answerItem(item.rid, { item: item.id, answer: a.id, ...(c ? { comment: c } : {}) });
        markAnswered(item.id, { answer: a.id, label: a.label, ...(c ? { comment: c } : {}) });
      },
      'The answer did not reach the server.',
      // the engine refused the answer as it stands (a comment it needs): the note opens; the cause is the refusal's code, never a status
      (e) => e instanceof RunsError && e.code === 'invalid' && openNote(),
    );
    void loadView(item.rid);
  };

  const kindOf = (b: CardView['buttons'][number]): ButtonKind | undefined => (b.primary ? 'primary' : b.danger ? 'danger' : undefined);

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
          <Markdown text={offer ? offer.lead : cleanText(item.question)} />
        </div>
      ) : item.kind === 'permission' ? (
        // a permission's title is a tool's plain words
        <p className="x-q">{item.question}</p>
      ) : (
        // a halt's why (and a gate's question): its first line is the heading, the rest (the report a
        // halt quotes from the agent) is Markdown, drawn as the conversation draws it
        <>
          <p className="x-q">{asked.head}</p>
          {asked.rest ? (
            <div className="x-q is-md">
              <Markdown text={asked.rest} />
            </div>
          ) : null}
        </>
      )}
      {item.tool ? (
        <div className="x-tool">
          <span className="x-tt">{item.tool.title}</span>
          {item.tool.detail ? <pre className="x-detail">{item.tool.detail}</pre> : null}
        </div>
      ) : null}
      {item.stderr ? (
        // the agent process's own last words on stderr, as it wrote them: the run adds no reading (ADR-0051)
        <div className="x-tool x-stderr">
          <span className="x-tt">What the agent said on its way out</span>
          <pre className="x-detail">{item.stderr}</pre>
        </div>
      ) : null}
      {item.show.length ? <Evidence rid={item.rid} show={item.show} onFile={onFile} /> : null}
      {offer ? (
        <ol className="x-choices" aria-label="Answers it offers">
          {offer.choices.map((c, i) => (
            <li key={c.reply}>
              <button type="button" className="x-choice" disabled={busy} onClick={() => pick(c)} title={`Reply “${c.reply}”`}>
                <span className="x-n" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="x-cl">
                  {c.label}
                  {c.suggested ? <span className="x-sug">Suggested</span> : null}
                </span>
                {c.detail ? <span className="x-cd">{c.detail}</span> : null}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      {v.comment && (writing || comment || (item.kind === 'question' && !offer)) ? (
        <label className="x-comment">
          <span className="x-l">{v.commentLabel}</span>
          <textarea
            ref={field}
            className="fb-input fb-area"
            rows={item.kind === 'question' ? 3 : 2}
            placeholder={offer ? 'Your own answer' : undefined}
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
        {offer && !writing ? (
          <Button disabled={busy} onClick={openNote}>
            Something else…
          </Button>
        ) : (
          v.buttons.map((b) => (
            <Button key={b.id} kind={kindOf(b)} className="x-ans" disabled={busy || (waiting !== undefined && b.id !== 'abandon')} {...(waiting !== undefined && b.id !== 'abandon' ? { title: waiting } : {})} onClick={() => void press(b)}>
              <span className="x-bl">{b.label}</span>
              {b.consequence ? <span className="x-c">{b.consequence}</span> : null}
            </Button>
          ))
        )}
        {v.comment && item.kind !== 'question' && !writing && !comment ? (
          <Button kind="quiet" className="x-note" onClick={openNote}>
            <Icon name="add" size={14} /> Add a note
          </Button>
        ) : null}
        {onTalk && item.kind !== 'permission' ? (
          <Button kind="quiet" className="x-talk" title="Ask about it, or have it fixed, in a side conversation that knows the run" onClick={() => onTalk(item)}>
            <Icon name="chats" size={14} /> Talk about this
          </Button>
        ) : null}
      </div>
    </section>
  );
}
