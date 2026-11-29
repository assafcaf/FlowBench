/**
 * What a Library entity actually carries, shown and edited in place: bundled files (agents,
 * skills), a script's real body (and the file a wrapper only calls), an artifact's structure,
 * and the agent file Claude Code reads. Nothing here reads disk: files come in through the
 * browser's file picker.
 */
import { delegatedPath, KNOWN_TOOLS } from '@flowbench/core';
import type { AgentDef, ArtifactType, BundledFile, ScriptDef, Slug, WorkflowFile } from '@flowbench/schema';
import { useRef, useState, type ReactNode } from 'react';
import { compileDoc } from '../preview/compile';
import { useEditor } from '../store/editor';
import { href } from '../store/route';
import { Chip } from '../ui/Chip';
import { Button, CommitInput, Fold, TextArea } from '../ui/controls';
import { Markdown } from '../ui/Markdown';

/** Claude Code tools an agent gets when its tool list is left empty (old aliases left out). */
export const CLAUDE_TOOLS = KNOWN_TOOLS.filter((t) => !['Task', 'LS', 'NotebookRead', 'SlashCommand'].includes(t));

/** What a model alias means in Claude Code (the only runtime this version targets). */
export function modelWords(model: string | undefined): string {
  switch (model ?? 'inherit') {
    case 'inherit':
      return 'Same model as the Claude Code session that runs it';
    case 'opus':
      return 'Claude Opus, the newest Claude Code offers';
    case 'sonnet':
      return 'Claude Sonnet, the newest Claude Code offers';
    case 'haiku':
      return 'Claude Haiku, the newest Claude Code offers';
    default:
      return 'This exact Claude model';
  }
}

const MAX_IMPORT = 512 * 1024;

/** A file picked in the browser, read as text. */
export function readPicked(file: File): Promise<{ name: string; text: string; executable: boolean }> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_IMPORT) return reject(new Error(`${file.name} is ${Math.round(file.size / 1024)} KB; the limit is ${MAX_IMPORT / 1024} KB.`));
    const r = new FileReader();
    r.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    r.onload = () => {
      const text = String(r.result ?? '').replace(/\r\n?/g, '\n');
      if (text.includes('\u0000')) return reject(new Error(`${file.name} is not a text file.`));
      resolve({ name: file.name, text, executable: /\.(sh|bash|py|mjs|js)$/i.test(file.name) || text.startsWith('#!') });
    };
    r.readAsText(file);
  });
}

/** A button that opens the file picker and hands over the picked files' text. */
export function ImportButton({ children, multiple, accept, onFiles, small = true }: { children: ReactNode; multiple?: boolean; accept?: string; onFiles: (files: Array<{ name: string; text: string; executable: boolean }>) => void; small?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const toast = useEditor((s) => s.toast);
  return (
    <>
      <Button small={small} onClick={() => ref.current?.click()}>
        {children}
      </Button>
      <input
        ref={ref}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        aria-hidden
        tabIndex={-1}
        onChange={async (e) => {
          const list = [...(e.target.files ?? [])];
          e.target.value = '';
          try {
            onFiles(await Promise.all(list.map(readPicked)));
          } catch (err) {
            toast((err as Error).message);
          }
        }}
      />
    </>
  );
}

/** The runtime a file's name or shebang says it needs. */
export function runtimeOf(name: string, text: string): ScriptDef['runtime'] | undefined {
  const bang = /^#!.*\b(bash|sh|python3?|node)\b/.exec(text)?.[1];
  if (bang) return bang.startsWith('python') ? 'python3' : bang === 'node' ? 'node' : 'bash';
  if (/\.py$/i.test(name)) return 'python3';
  if (/\.(m?js|cjs)$/i.test(name)) return 'node';
  if (/\.(sh|bash)$/i.test(name)) return 'bash';
  return undefined;
}

/* ───────── scripts ───────── */

/** Callout for a script that only calls a file the harness does not carry. */
export function DelegatedCallout({ s, onImport }: { s: ScriptDef; onImport?: (f: { name: string; text: string }) => void }) {
  const path = delegatedPath(s.body);
  if (!path) return null;
  return (
    <div className="fb-callout fb-delegated" role="note">
      <span>
        <strong>The real script is not here.</strong> This body only runs <code>{path}</code>, a file in some repository that the harness does not carry. In a repository without it, the
        step fails.
        {onImport ? null : ' Press ✎ Edit at the top to bring the file in.'}
      </span>
      {onImport ? (
        <ImportButton accept=".sh,.bash,.py,.js,.mjs,.cjs,text/*" onFiles={([f]) => f && onImport(f)}>
          Import {path.split('/').pop()}
        </ImportButton>
      ) : null}
    </div>
  );
}

/** Where a script lands in a dressed repository. */
export const scriptTarget = (s: ScriptDef) => `.flowbench/scripts/${s.name}.${{ bash: 'sh', python3: 'py', node: 'mjs' }[s.runtime]}`;

/** A referenced script shown inline (an artifact's validator, a rule's check). */
export function ScriptPeek({ name, label }: { name: Slug; label: ReactNode }) {
  const s = useEditor((st) => st.doc.library.scripts.find((x) => x.name === name));
  if (!s) return <Chip kind="script" name={name} />;
  const path = delegatedPath(s.body);
  return (
    <Fold title={label} meta={<Chip kind="script" name={name} />}>
      {path ? <p className="fb-note">Only runs {path}, which the harness does not carry. Open the script to bring that file in.</p> : null}
      <pre className="fb-pre">{s.body || '(empty)'}</pre>
    </Fold>
  );
}

/* ───────── bundled files ───────── */

/** Bundled files, each one opened to its content. `target` says where a file lands. */
export function FilesView({ files, target }: { files: BundledFile[] | undefined; target: (f: BundledFile) => string }) {
  if (!files?.length) return null;
  return (
    <section className="fb-card">
      <h3>Files it carries</h3>
      {files.map((f) => (
        <Fold key={f.path} title={<code>{f.path}</code>} meta={`${f.executable ? 'executable · ' : ''}${f.content.split('\n').length} lines`}>
          <p className="fb-note">
            Lands at <code>{target(f)}</code>
          </p>
          {/\.md$/i.test(f.path) ? <Markdown text={f.content} /> : <pre className="fb-pre">{f.content}</pre>}
        </Fold>
      ))}
    </section>
  );
}

const FILE_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9_.@-]+(\/[A-Za-z0-9_.@-]+)*$/;

/** Edit bundled files: add, import, rename, edit, mark executable, remove. */
export function FilesEditor({ files, onChange, target }: { files: BundledFile[]; onChange: (files: BundledFile[]) => void; target: (f: BundledFile) => string }) {
  const [open, setOpen] = useState<string | null>(null);
  const toast = useEditor((s) => s.toast);
  const unique = (p: string, except?: number) => {
    let n = p;
    for (let i = 2; files.some((f, j) => j !== except && f.path === n); i++) n = p.replace(/(\.[^./]+)?$/, `-${i}$1`);
    return n;
  };
  const set = (i: number, patch: Partial<BundledFile>) => onChange(files.map((f, j) => (j === i ? clean({ ...f, ...patch }) : f)));
  return (
    <div className="fb-files">
      {files.map((f, i) => (
        <details key={i} className="fb-fold" open={open === f.path} onToggle={(e) => (e.currentTarget.open ? setOpen(f.path) : open === f.path && setOpen(null))}>
          <summary>
            <span className="x-caret" aria-hidden>
              ▸
            </span>
            <code className="x-t">{f.path}</code>
            <span className="x-m">{f.content.split('\n').length} lines</span>
          </summary>
          <div className="x-body">
            <div className="fb-filerow">
              <CommitInput
                mono
                ariaLabel="File path"
                value={f.path}
                onCommit={(v) => {
                  const p = v.trim().replace(/^\.\//, '');
                  if (p === f.path) return;
                  if (!FILE_PATH.test(p)) return toast(`"${v}" is not a relative file path. Use letters, digits, dots and dashes, folders split by /.`);
                  setOpen(unique(p, i));
                  set(i, { path: unique(p, i) });
                }}
              />
              <label className="fb-check">
                <input type="checkbox" checked={!!f.executable} onChange={(e) => set(i, { executable: e.target.checked })} /> Executable
              </label>
              <ImportButton onFiles={([x]) => x && set(i, { content: x.text, executable: f.executable || x.executable })}>Replace from file</ImportButton>
              <button type="button" className="fb-x" aria-label={`Remove ${f.path}`} onClick={() => onChange(files.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
            <p className="fb-note">
              Lands at <code>{target(f)}</code>
            </p>
            <TextArea mono rows={10} value={f.content} onChange={(v) => set(i, { content: v })} />
          </div>
        </details>
      ))}
      <div className="fb-chiprow">
        <Button
          small
          onClick={() => {
            const path = unique('notes.md');
            onChange([...files, { path, content: '' }]);
            setOpen(path);
          }}
        >
          + New file
        </Button>
        <ImportButton multiple onFiles={(xs) => onChange(xs.reduce<BundledFile[]>((acc, x) => [...acc, clean({ path: uniqueIn(acc, safeName(x.name)), content: x.text, executable: x.executable })], files))}>
          Import files…
        </ImportButton>
      </div>
    </div>
  );
}

const clean = (f: BundledFile): BundledFile => (f.executable ? f : { path: f.path, content: f.content });
const safeName = (n: string) => n.replace(/[^A-Za-z0-9_.@-]+/g, '-').replace(/^\.+/, '') || 'file';
function uniqueIn(files: BundledFile[], p: string): string {
  let n = p;
  for (let i = 2; files.some((f) => f.path === n); i++) n = p.replace(/(\.[^./]+)?$/, `-${i}$1`);
  return n;
}

/* ───────── artifacts ───────── */

/** A starting skeleton per format, for an artifact type with no template yet. */
export function skeletonOf(a: ArtifactType): string {
  switch (a.format) {
    case 'json':
      return '{\n  "summary": "",\n  "items": []\n}\n';
    case 'diff':
      return '# What changed and why\n\n```diff\n```\n';
    case 'link':
      return '- Link: \n- What it points at: \n';
    case 'code':
    case 'file':
      return `# ${a.name}\n\nWhat the file holds and how it is laid out.\n`;
    default:
      return `# ${a.name}\n\n## Summary\n\n## Details\n`;
  }
}

/** An artifact type's structure: the template producers follow, how a list splits into items,
 *  and the script that validates an instance. */
export function ArtifactStructure({ a }: { a: ArtifactType }) {
  return (
    <section className="fb-card">
      <h3>Structure</h3>
      {a.template ? (
        a.format === 'markdown' ? (
          <div className="fb-tpl">
            <Markdown text={a.template} />
          </div>
        ) : (
          <pre className="fb-pre">{a.template}</pre>
        )
      ) : (
        <p className="x-none">No template: producers write whatever their step asks. Edit the artifact to give it one, so every producer writes the same shape.</p>
      )}
      {a.template ? (
        <p className="fb-note">
          Producers follow it; it ships as <code>.flowbench/artifacts/{a.name}.md</code>.
        </p>
      ) : null}
      {a.items ? (
        <p className="fb-note">
          A list: each line matching <code>{a.items}</code> is one item when a step runs once per item.
        </p>
      ) : null}
      {a.validator ? <ScriptPeek name={a.validator} label="Validated by" /> : null}
    </section>
  );
}

/* ───────── the agent file Claude Code reads ───────── */

/** The compiled agent file, or why it can't be shown yet. */
export function CompiledAgentFile({ a }: { a: AgentDef }) {
  const doc = useEditor((s) => s.doc);
  return <CompiledFile doc={doc} path={`payload/claude/agents/${doc.harness.namespace ?? ''}${a.name}.md`} title="The agent file Claude Code reads" />;
}

export function CompiledFile({ doc, path, title }: { doc: WorkflowFile; path: string; title: string }) {
  const r = compileDoc(doc);
  const f = r.tree?.files.find((x) => x.path === path);
  const errors = r.diagnostics.filter((d) => d.level === 'error').length;
  return (
    <section className="fb-card">
      <Fold title={title} meta={f?.target ? <code>{f.target}</code> : undefined}>
        {f ? (
          <pre className="fb-pre">{f.content}</pre>
        ) : errors ? (
          <p className="x-none">
            The harness has {errors} error{errors > 1 ? 's' : ''}, so it does not compile yet. <a href={href({ screen: 'compile' })}>See them in Compile</a>.
          </p>
        ) : (
          <p className="x-none">No workflow uses it, so the harness does not include it.</p>
        )}
      </Fold>
    </section>
  );
}
