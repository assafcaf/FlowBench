/**
 * The Assistant: a chat beside the canvas, on the Assistant service (chat.ts). Its agent works on
 * the open project with the flowbench tools, which change the project's draft; each change lands on
 * the canvas as it happens, and one Undo takes back a whole turn. The lock is the header's Edit:
 * before it, the assistant asks first.
 */
import { useEffect, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { errorsOf, useDiagnostics } from '../validate/diagnostics';
import type { IconName } from '../ui/icons';
import { useProjects } from '../store/projects';
import { Markdown } from '../ui/Markdown';
import { assistantStatus } from './client';
import { attachmentLabel, MAX_FILES, pastedName, readAttachment, type Attachment } from './attach';
import { chatStore, toolSummary, useChat, type Ask, type ChatMessage } from './chat';
import { tokenCount } from './fold';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/layer';
import { PermissionButtons } from '../ui/PermissionPrompt';
import './claude.css';

/**
 * The empty chat (ChatGPT, Copilot Chat, Cursor: one mark, one line, a few starters you can send
 * as they are). Starters follow the open workflow: "Fix" shows only when its checks found errors.
 */
function Starters({ disabled, send }: { disabled: boolean; send: (t: string) => void }) {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const errs = errorsOf(useDiagnostics()).length;
  const name = doc.workflows.find((w) => w.id === wfId)?.name ?? 'this workflow';
  const starters: Array<{ icon: IconName; label: string; prompt: string }> = [
    { icon: 'help', label: `Explain ${name}`, prompt: `Explain the ${name} workflow in three sentences.` },
    { icon: 'add', label: 'Add an approval before the end', prompt: 'Add a human approval gate before the end, with a retry loop on reject.' },
    ...(errs ? [{ icon: 'error' as const, label: `Fix ${errs === 1 ? 'the error' : `the ${errs} errors`}`, prompt: 'Fix every error the checks report.' }] : []),
  ];
  return (
    <div className="x-empty is-start">
      <span className="x-mark" aria-hidden>
        <Icon name="assistant" size={20} />
      </span>
      <p className="x-lead">Ask about this workflow, or describe a change.</p>
      <ul className="x-suggests" aria-label="Try">
        {starters.map((x) => (
          <li key={x.label}>
            <button type="button" className="x-suggest" disabled={disabled} title={x.prompt} onClick={() => send(x.prompt)}>
              <Icon name={x.icon} size={14} />
              {x.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The last part of a folder, for a button ("Always allow .work"). */
const leaf = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/** A read outside the open folders: the path, then Allow this time · Always allow <folder> · Deny. */
function ReadAsk({ p }: { p: Ask }) {
  const path = p.detail ?? p.title.replace(/^read /, '');
  if (p.answer) {
    const said = p.answer === 'always' ? `allowed, and ${p.folder ? leaf(p.folder) : 'its folder'} from now on` : p.answer === 'once' ? 'allowed' : p.answer === '(not answered)' ? 'not answered' : 'not allowed';
    return (
      <p className="x-note x-readdone" title={path}>
        Read <code>{leaf(path)}</code> · {said}
      </p>
    );
  }
  return (
    <div className="x-ask is-read" role="group" aria-label="The assistant asks to read a file">
      <p>
        <strong>Let the assistant read this?</strong>
      </p>
      <code className="x-path" title={path}>
        {`\u200e${path}\u200e`}
      </code>
      <div className="x-ask-acts">
        {p.options.map((o) => (
          <button
            key={o.optionId}
            type="button"
            className={`fb-btn is-small${o.optionId === 'once' ? ' is-primary' : ''}`}
            title={o.optionId === 'always' && p.folder ? `Read anything in ${p.folder} without asking (Assistant settings can undo this)` : undefined}
            onClick={() => void chatStore().getState().answer(p.id, o.optionId)}
          >
            {o.optionId === 'always' && p.folder ? `Always allow ${leaf(p.folder)}` : o.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The assistant asks before running a tool; the person picks one of its options. */
function PermissionAsk({ p }: { p: Ask }) {
  if (p.kind === 'read') return <ReadAsk p={p} />;
  if (p.answer) {
    const o = p.options.find((x) => x.optionId === p.answer);
    return (
      <p className="x-note">
        {p.kind === 'edit-mode' ? (p.answer === 'open' ? 'Draft opened: the changes are in the draft.' : 'Kept view only: nothing was changed.') : <>Asked: {p.title} <Icon name="arrow" size={12} /> {o ? o.name : p.answer === '(not answered)' ? 'not answered' : 'cancelled'}</>}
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
        <PermissionButtons options={p.options} className="is-small" onAnswer={(id) => void chatStore().getState().answer(p.id, id)} />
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
                <Icon name={t.running ? 'running' : t.ok ? 'check' : 'close'} size={12} /> {t.text}
                {t.running ? '…' : ''}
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
      {m.asks?.map((a) => <PermissionAsk key={a.id} p={a} />)}
      {m.error ? <p className="x-err">{m.error}</p> : null}
      {!m.running && (m.changed || m.tokens) ? (
        <p className="x-foot">
          {m.changed ? (
            <>
              Changed the draft ·{' '}
              <button type="button" className="fb-link" onClick={() => editor().getState().undo()}>
                Undo
              </button>
            </>
          ) : null}
          {m.tokens ? (
            <span title={`What this answer used, as the agent reports it: ${String(m.tokens.input)} tokens in, ${String(m.tokens.output)} out${m.model ? ` (${m.model})` : ''}`}>
              {m.changed ? ' · ' : ''}
              {tokenCount(m.tokens.input + m.tokens.output)} tokens
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

export function ClaudePanel() {
  const available = useChat((s) => s.available);
  const project = useProjects((r) => r.current);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const pasted = useRef(0);

  const addFiles = async (list: FileList | File[]) => {
    const notes: string[] = [];
    const read: Attachment[] = [];
    for (const f of Array.from(list).slice(0, MAX_FILES)) {
      const r = await readAttachment(f);
      if (!r.ok) notes.push(r.error);
      else {
        read.push(r.attachment);
        if (r.note) notes.push(`${f.name}: ${r.note}.`);
      }
    }
    // Merged into the latest list: a paste and a drop can be read at the same time.
    setFiles((cur) => {
      const next = [...cur];
      for (const a of read) {
        const i = next.findIndex((x) => x.name === a.name);
        if (i >= 0) next[i] = a;
        else if (next.length < MAX_FILES) next.push(a);
        else if (!notes.some((n) => n.startsWith('At most'))) notes.push(`At most ${MAX_FILES} files per message.`);
      }
      return next;
    });
    setFileNote(notes.length ? notes.join(' ') : null);
  };
  const messages = useChat((s) => s.messages);
  /** The agent that answered last, by its own name. */
  const agent = [...messages].reverse().find((m) => m.agent !== undefined)?.agent;
  const running = useChat((s) => s.running);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const full = useChat((s) => s.full);
  const history = useChat((s) => s.history);
  const chatId = useChat((s) => s.chatId);
  const [showHistory, setShowHistory] = useState(false);
  const histBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (available !== null) return;
    void assistantStatus().then((v) => chatStore().getState().setAvailable(v.available, v.readDirs));
  }, [available]);
  // The chat is about the open project: its newest chat, again when another project opens.
  useEffect(() => {
    if (available) void chatStore().getState().restore().catch(() => undefined);
  }, [available, project]);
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
        <h2 title={agent ? `The Assistant runs ${agent}` : undefined}>
          <Icon name="assistant" /> Assistant{agent ? <span className="x-who"> · {agent}</span> : null}
        </h2>
        <a className="fb-btn is-quiet is-small" href="#/settings" title="Assistant settings: which coding agent and model it runs" aria-label="Assistant settings">
          <Icon name="settings" />
        </a>
        <div className="x-hist">
          <button
            ref={histBtn}
            type="button"
            className="fb-btn is-quiet is-small"
            aria-haspopup="menu"
            disabled={!history.some((h) => h.id !== chatId) || running}
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
            title="History: reopen an earlier chat about this project"
            aria-label="History"
          >
            <Icon name="chats" />
          </button>
          {showHistory ? (
            <Popover as="ul" anchor={histBtn} place={{ align: 'end' }} onDismiss={() => setShowHistory(false)} className="x-menu" role="menu">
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
            </Popover>
          ) : null}
        </div>
        <button type="button" className="fb-btn is-quiet is-small" disabled={!messages.length || running} onClick={() => chatStore().getState().reset()} title="New chat: start a new conversation (this one stays in History)" aria-label="New chat">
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
            <p>The Assistant service does not answer. Check that FlowBench is running, then reload this page.</p>
          </div>
        ) : messages.length ? (
          messages.map((m) => <Message key={m.id} m={m} />)
        ) : (
          <Starters disabled={!available} send={(t) => send(t)} />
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
            placeholder={available === false ? 'The Assistant service does not answer' : 'Ask, describe a change, or paste a file path'}
            disabled={available === false}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              // A pasted screenshot or copied file is an attachment; pasted text stays text.
              const l = Array.from(e.clipboardData.files);
              if (!l.length || !available || running) return;
              e.preventDefault();
              void addFiles(l.map((f) => new File([f], pastedName(f, ++pasted.current), { type: f.type })));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="x-bar">
            <button type="button" className="fb-btn is-quiet is-small" disabled={available === false || running} onClick={() => picker.current?.click()} title="Attach files or images (or drop them here, or paste)" aria-label="Attach files">
              <Icon name="attach" />
            </button>
            {running ? (
              <button type="button" className="fb-btn is-small x-send" onClick={() => void chatStore().getState().stop()} title="Stop" aria-label="Stop">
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
      className={`fb-btn is-quiet is-md fb-ctog${open ? ' is-on' : ''}`}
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
