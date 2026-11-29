/**
 * The Claude panel: a chat beside the canvas. Claude works on the open workflow with the
 * flowbench tools (through the local server in packages/studio); each change lands on the
 * canvas as it happens, and one Undo takes back a whole turn.
 */
import { useEffect, useRef, useState } from 'react';
import { editor } from '../store/editor';
import { Markdown } from '../ui/Markdown';
import { claudeAvailable } from './client';
import { chatStore, useChat, type ChatMessage } from './chat';

const SUGGESTIONS = [
  'Explain this workflow in three sentences.',
  'Add a human approval gate before the end, with a retry loop on reject.',
  'Fix every error the checks report.',
];

function Message({ m }: { m: ChatMessage }) {
  if (m.role === 'you') return <div className="x-msg is-you">{m.text}</div>;
  return (
    <div className="x-msg is-claude" aria-busy={m.running || undefined}>
      {m.tools.length ? (
        <ul className="x-tools">
          {m.tools.map((t) => (
            <li key={t.id} className={t.ok ? '' : 'is-bad'}>
              <span aria-hidden>{t.ok ? '✓' : '✕'}</span> {t.text}
            </li>
          ))}
        </ul>
      ) : null}
      {m.text ? <Markdown text={m.text} /> : m.running ? <p className="x-wait">Thinking…</p> : null}
      {m.error ? <p className="x-err">{m.error}</p> : null}
      {m.changed && !m.running ? (
        <p className="x-foot">
          Changed the workflow ·{' '}
          <button type="button" className="fb-link" onClick={() => editor().getState().undo()}>
            Undo
          </button>
        </p>
      ) : null}
    </div>
  );
}

export function ClaudePanel() {
  const available = useChat((s) => s.available);
  const messages = useChat((s) => s.messages);
  const running = useChat((s) => s.running);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (available === null) void claudeAvailable().then((v) => chatStore().getState().setAvailable(v));
  }, [available]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages]);
  useEffect(() => input.current?.focus(), []);

  const send = (t = text) => {
    if (!t.trim() || running) return;
    setText('');
    void chatStore().getState().send(t);
  };

  return (
    <aside className="fb-claude" aria-label="Claude">
      <header>
        <h2>
          <span aria-hidden>✦</span> Claude
        </h2>
        <button type="button" className="fb-btn is-quiet is-small" disabled={!messages.length} onClick={() => chatStore().getState().reset()} title="Start a new conversation">
          New chat
        </button>
        <button type="button" className="fb-btn is-quiet is-small" onClick={() => chatStore().getState().setOpen(false)} aria-label="Close the Claude panel" title="Close">
          ✕
        </button>
      </header>
      <div className="x-list" ref={list}>
        {available === false ? (
          <div className="x-empty">
            <p>The Claude panel needs the local server. Start the editor with:</p>
            <pre>npm run dev</pre>
            <p>It uses your Claude Code sign-in on this machine.</p>
          </div>
        ) : messages.length ? (
          messages.map((m) => <Message key={m.id} m={m} />)
        ) : (
          <div className="x-empty">
            <p>Ask Claude to build or change this workflow. Its edits show on the canvas as it works, and one Undo takes back a whole answer.</p>
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="x-suggest" disabled={!available} onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      <form
        className="x-compose"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={input}
          value={text}
          rows={3}
          placeholder={available === false ? 'Start npm run dev to use Claude' : 'Describe a change… (Enter to send, Shift+Enter for a new line)'}
          disabled={available === false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {running ? (
          <button type="button" className="fb-btn is-small" onClick={() => chatStore().getState().stop()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="fb-btn is-primary is-small" disabled={!text.trim() || available === false}>
            Send
          </button>
        )}
      </form>
    </aside>
  );
}

/** The header button that opens and closes the panel. */
export function ClaudeToggle() {
  const open = useChat((s) => s.open);
  const running = useChat((s) => s.running);
  return (
    <button
      type="button"
      className={`fb-btn is-small${open ? ' is-on' : ''}`}
      aria-pressed={open}
      onClick={() => chatStore().getState().setOpen(!open)}
      title={open ? 'Close the Claude panel' : 'Ask Claude to build or change this workflow'}
    >
      <span aria-hidden>✦</span> Claude{running ? '…' : ''}
    </button>
  );
}
