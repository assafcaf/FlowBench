/**
 * The Assistant: a chat beside the canvas. The coding agent chosen in Assistant settings (Claude
 * Code, Codex, Gemini CLI, over ACP) works on the open project with the flowbench tools (through
 * the local server in packages/studio); each change lands on the canvas as it happens, and one
 * Undo takes back a whole turn. The lock is the header's Edit: before it, the assistant asks first.
 */
import { useEffect, useRef, useState } from 'react';
import { editor } from '../store/editor';
import { Markdown } from '../ui/Markdown';
import { claudeStatus } from './client';
import { attachmentLabel, MAX_FILES, readAttachment, type Attachment } from './attach';
import { chatStore, toolSummary, useChat, type ChatMessage } from './chat';
import { Icon } from '../ui/Icon';
import './claude.css';

const SUGGESTIONS = [
  'Explain this workflow in three sentences.',
  'Add a human approval gate before the end, with a retry loop on reject.',
  'Fix every error the checks report.',
];

/** The assistant asks before running a tool; the person picks one of its options. */
function PermissionAsk({ p }: { p: NonNullable<ChatMessage['permission']> }) {
  if (p.answer) {
    const o = p.options.find((x) => x.optionId === p.answer);
    return (
      <p className="x-note">
        {p.kind === 'edit-mode' ? (p.answer === 'open' ? 'Draft opened: the changes are in the draft.' : 'Kept view only: nothing was changed.') : <>Asked: {p.title} <Icon name="arrow" size={12} /> {o ? o.name : p.answer}</>}
      </p>
    );
  }
  const edit = p.kind === 'edit-mode';
  return (
    <div className={`x-ask${edit ? ' is-edit' : ''}`} role="group" aria-label="The assistant asks">
      {edit ? (
        <p>
          <strong>Open a draft so the assistant can change the project?</strong>
        </p>
      ) : (
        <p>
          The assistant wants to: <strong>{p.title}</strong>
        </p>
      )}
      <div className="x-ask-acts">
        {p.options.map((o) => (
          <button key={o.optionId} type="button" className={`fb-btn is-small${o.kind.startsWith('allow') ? ' is-primary' : ''}`} onClick={() => void chatStore().getState().answer(p.id, o.optionId)}>
            {o.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function Message({ m }: { m: ChatMessage }) {
  if (m.role === 'you')
    return (
      <div className="x-msg is-you">
        {m.files?.length ? <div className="x-files">{m.files.map((f) => <span key={f} className="x-chip"><Icon name="attach" size={12} /> {f}</span>)}</div> : null}
        {m.text}
      </div>
    );
  return (
    <div className="x-msg is-claude" aria-busy={m.running || undefined}>
      {m.text ? <Markdown text={m.text} /> : m.running ? <p className="x-wait">{m.tools.length ? 'Working…' : 'Thinking…'}</p> : null}
      {m.tools.length ? (
        <details className="x-tools">
          <summary>
            {/^\u270E /.test(toolSummary(m.tools)) ? <Icon name="edit" size={12} /> : null}
            {toolSummary(m.tools).replace(/^\u270E /, '')}
            {m.running ? ' …' : ''}
          </summary>
          <ul>
            {m.tools.map((t) => (
              <li key={t.id} className={t.ok ? '' : 'is-bad'}>
                <Icon name={t.ok ? 'check' : 'close'} size={12} /> {t.text}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {m.notices?.map((n, i) => (
        <p key={i} className="x-note">
          {n}
        </p>
      ))}
      {m.permission ? <PermissionAsk p={m.permission} /> : null}
      {m.error ? <p className="x-err">{m.error}</p> : null}
      {!m.running && (m.changed || m.costUsd !== undefined) ? (
        <p className="x-foot">
          {m.changed ? (
            <>
              Changed the draft ·{' '}
              <button type="button" className="fb-link" onClick={() => editor().getState().undo()}>
                Undo
              </button>
            </>
          ) : null}
          {m.costUsd !== undefined ? <span title="What this answer cost, as the coding agent reports it">{m.changed ? ' · ' : ''}${m.costUsd.toFixed(2)}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

export function ClaudePanel() {
  const available = useChat((s) => s.available);
  const agentName = useChat((s) => s.agentName);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[]) => {
    const notes: string[] = [];
    const next = [...files];
    for (const f of Array.from(list)) {
      if (next.length >= MAX_FILES) {
        notes.push(`At most ${MAX_FILES} files per message.`);
        break;
      }
      const r = await readAttachment(f);
      if (!r.ok) notes.push(r.error);
      else {
        const i = next.findIndex((a) => a.name === r.attachment.name);
        if (i >= 0) next[i] = r.attachment;
        else next.push(r.attachment);
        if (r.note) notes.push(`${f.name}: ${r.note}.`);
      }
    }
    setFiles(next);
    setFileNote(notes.length ? notes.join(' ') : null);
  };
  const messages = useChat((s) => s.messages);
  const running = useChat((s) => s.running);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const full = useChat((s) => s.full);
  const history = useChat((s) => s.history);
  const chatId = useChat((s) => s.chatId);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (available !== null) return;
    void claudeStatus().then((v) => {
      chatStore().getState().setAvailable(v.available, v.readDirs, v.agentName ? `${v.agentName}${v.model ? ` · ${v.model}` : ''}` : undefined);
      if (v.available) void chatStore().getState().restore().catch(() => undefined);
    });
  }, [available]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages]);
  useEffect(() => input.current?.focus(), []);

  const send = (t = text) => {
    if (!t.trim() || running) return;
    const sent = files;
    setText('');
    setFiles([]);
    setFileNote(null);
    void chatStore().getState().send(t, sent);
  };

  return (
    <aside
      className={`fb-claude${dragging ? ' is-drop' : ''}`}
      aria-label="Assistant"
      onDragOver={(e) => {
        if (!available || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      <header>
        <h2 title={agentName ? `The Assistant runs ${agentName}` : undefined}>
          <Icon name="assistant" /> Assistant{agentName ? <span className="x-who"> · {agentName.split(' · ')[0]}</span> : null}
        </h2>
        <a className="fb-btn is-quiet is-small" href="#/settings" title="Assistant settings: which coding agent and model it runs" aria-label="Assistant settings">
          <Icon name="settings" />
        </a>
        <div className="x-hist">
          <button
            type="button"
            className="fb-btn is-quiet is-small"
            disabled={!history.some((h) => h.id !== chatId) || running}
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
            title="History: reopen an earlier chat about this project"
            aria-label="History"
          >
            <Icon name="chats" />
          </button>
          {showHistory ? (
            <ul className="x-menu" role="menu">
              {history
                .filter((h) => h.id !== chatId)
                .map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowHistory(false);
                        void chatStore().getState().openChat(h.id);
                      }}
                    >
                      <span className="x-t">{h.title}</span>
                      <span className="x-when">{new Date(h.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    </button>
                  </li>
                ))}
            </ul>
          ) : null}
        </div>
        <button type="button" className="fb-btn is-quiet is-small" disabled={!messages.length || running} onClick={() => void chatStore().getState().reset()} title="New chat: start a new conversation (this one stays in History)" aria-label="New chat">
          <Icon name="add" />
        </button>
        <button
          type="button"
          className="fb-btn is-quiet is-small"
          aria-pressed={full}
          onClick={() => chatStore().getState().setFull(!full)}
          title={full ? 'Show the canvas again' : 'Assistant only: hide the canvas'}
          aria-label={full ? 'Show the canvas again' : 'Assistant only: hide the canvas'}
        >
          <Icon name={full ? 'exitFullscreen' : 'fullscreen'} />
        </button>
        <button type="button" className="fb-btn is-quiet is-small" onClick={() => chatStore().getState().setOpen(false)} aria-label="Close the Assistant" title="Close">
          <Icon name="close" />
        </button>
      </header>
      <div className="x-list" ref={list}>
        {available === false ? (
          <div className="x-empty">
            <p>Start the local server to use the Assistant:</p>
            <pre>npm run dev</pre>
          </div>
        ) : messages.length ? (
          messages.map((m) => <Message key={m.id} m={m} />)
        ) : (
          <div className="x-empty">
            <p>Ask about this project, or describe a change.</p>
            <ul className="x-suggests" aria-label="Try">
              {SUGGESTIONS.map((s) => (
                <li key={s}>
                  <button type="button" className="x-suggest" disabled={!available} onClick={() => send(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {files.length || fileNote ? (
        <div className="x-attached">
          {files.map((a) => (
            <span key={a.name} className="x-chip">
              <Icon name="attach" size={12} /> {attachmentLabel(a)}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setFiles(files.filter((x) => x !== a))}>
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
          {fileNote ? <p className="x-note">{fileNote}</p> : null}
        </div>
      ) : null}
      <form
        className="x-compose"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const l = e.target.files;
            if (l?.length) void addFiles(Array.from(l));
            e.target.value = '';
          }}
        />
        <div className="x-box">
          <textarea
            ref={input}
            value={text}
            rows={2}
            aria-label="Message"
            placeholder={available === false ? 'Start npm run dev to use the Assistant' : 'Ask, or describe a change'}
            disabled={available === false}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="x-bar">
            <button type="button" className="fb-btn is-quiet is-small" disabled={available === false || running} onClick={() => picker.current?.click()} title="Attach files" aria-label="Attach files">
              <Icon name="attach" />
            </button>
            {running ? (
              <button type="button" className="fb-btn is-small x-send" onClick={() => chatStore().getState().stop()} title="Stop" aria-label="Stop">
                <Icon name="stop" size={14} />
              </button>
            ) : (
              <button type="submit" className="fb-btn is-primary is-small x-send" disabled={!text.trim() || available === false} title="Send (Enter)" aria-label="Send">
                <Icon name="send" size={14} />
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}

/** The header button that opens and closes the Assistant: a quiet icon (a tool, not a place). */
export function ClaudeToggle() {
  const open = useChat((s) => s.open);
  const running = useChat((s) => s.running);
  return (
    <button
      type="button"
      className={`fb-btn is-quiet is-small fb-ctog${open ? ' is-on' : ''}`}
      aria-pressed={open}
      aria-busy={running || undefined}
      title="Assistant"
      onClick={() => chatStore().getState().setOpen(!open)}
    >
      <Icon name="assistant" />
      {/* the word shows when the header has room (shell.css); the tooltip names it otherwise */}
      <span className="x-l">Assistant</span>
    </button>
  );
}
