/**
 * Plugins in the Library: outside systems (Jira, GitHub, Linear…) that agents reach through MCP
 * servers. A plugin is picked from a short catalogue, not typed: Claude's connector directory,
 * Cursor's MCP directory and n8n's node gallery all start from a gallery, with "custom" as the
 * way out. A plugin never holds a credential (n8n keeps credentials apart from workflows; Claude
 * Code expands `${NAME}` in `.mcp.json`): a remote server signs the person in with OAuth (`/mcp`
 * in Claude Code), or a value names an environment variable as `${NAME}`.
 */
import type { McpServerDef, PluginDef, Slug } from '@flowbench/schema';
import { pluginAuth, pluginEnv } from '@flowbench/core';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, uniqueName } from '../store/ops';
import { entityHref } from '../store/route';
import { Token } from '../ui/Chip';
import { Button, Segmented, TagInput, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';

/** One catalogue entry: what the plugin will be when picked. */
export interface CatalogPlugin {
  /** Library name it gets (made unique when taken). */
  name: Slug;
  title: string;
  blurb: string;
  plugin: PluginDef;
}

const ATLASSIAN_DOCS = 'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/';

/** The catalogue, official servers first. Endpoints checked 2026-11-30 against each vendor's docs. */
export const PLUGIN_CATALOG: CatalogPlugin[] = [
  {
    name: 'jira',
    title: 'Jira & Confluence',
    blurb: "Atlassian's own server: find, create, update and move issues; read and write pages.",
    plugin: {
      name: 'jira',
      description: 'Jira and Confluence through Atlassian: find, create, update and move issues; read and write pages',
      docs: ATLASSIAN_DOCS,
      provides: ['tracker'],
      servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }],
    },
  },
  {
    name: 'jira-token',
    title: 'Jira with an API token',
    blurb: 'For runs nobody signs in to, or Jira Data Center: the open-source mcp-atlassian server.',
    plugin: {
      name: 'jira-token',
      description: 'Jira through the mcp-atlassian server, signed in with an API token from the environment',
      docs: 'https://github.com/sooperset/mcp-atlassian',
      provides: ['tracker'],
      servers: [{ name: 'jira', transport: 'stdio', command: 'uvx', args: ['mcp-atlassian'], env: { JIRA_URL: '${JIRA_URL}', JIRA_USERNAME: '${JIRA_USERNAME}', JIRA_API_TOKEN: '${JIRA_API_TOKEN}' } }],
    },
  },
  {
    name: 'github',
    title: 'GitHub',
    blurb: "GitHub's server: issues, pull requests, reviews and Actions runs.",
    plugin: {
      name: 'github',
      description: 'GitHub: issues, pull requests, reviews and Actions runs',
      docs: 'https://github.com/github/github-mcp-server',
      provides: ['tracker'],
      servers: [{ name: 'github', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}' } }],
    },
  },
  {
    name: 'linear',
    title: 'Linear',
    blurb: "Linear's server: find, create and update issues and projects.",
    plugin: {
      name: 'linear',
      description: 'Linear: find, create and update issues and projects',
      docs: 'https://linear.app/docs/mcp',
      provides: ['tracker'],
      servers: [{ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' }],
    },
  },
  {
    name: 'sentry',
    title: 'Sentry',
    blurb: "Sentry's server: read errors, issues and traces to fix what broke.",
    plugin: {
      name: 'sentry',
      description: 'Sentry: read errors, issues and traces',
      docs: 'https://docs.sentry.io/product/sentry-mcp/',
      provides: ['errors'],
      servers: [{ name: 'sentry', transport: 'http', url: 'https://mcp.sentry.dev/mcp' }],
    },
  },
];

/** How a plugin signs in, in words for a card or a row. */
export function authWords(p: PluginDef): string {
  const a = pluginAuth(p);
  if (a === 'oauth') return 'Sign in with your account';
  if (a === 'env') return `Reads ${pluginEnv(p).length === 1 ? 'a variable' : `${pluginEnv(p).length} variables`} from the environment`;
  return 'Nothing to sign in';
}

/** What a Library card says about a plugin at a glance. */
export function pluginFacts(p: PluginDef): string[] {
  const where = p.servers.length ? (p.servers.every((s) => s.transport === 'stdio') ? 'local' : 'remote') : '';
  return [where, p.servers.length ? authWords(p).toLowerCase() : 'no server'].filter(Boolean);
}

/** Adds a catalogue plugin to the Library (in the draft) and opens it. */
export function addFromCatalog(c: CatalogPlugin): void {
  editThen(() => {
    const st = editor().getState();
    let name = '';
    st.edit((d) => {
      const taken = entitiesOf(d, 'plugin').map((e) => e.name);
      name = uniqueName(c.name, taken);
      // Server names are one namespace too (F2): a second copy gets its own.
      const servers = new Set(entitiesOf(d, 'plugin').flatMap((e) => (e as PluginDef).servers.map((s) => s.name)));
      const copy = structuredClone(c.plugin);
      copy.name = name;
      for (const s of copy.servers) s.name = uniqueName(s.name, [...servers]);
      (d.library.plugins ??= []).push(copy);
    });
    location.hash = entityHref('plugin', name);
  });
}

/**
 * P13-2: a plugin for a server only the engine defined (Settings › Runs), with that server's
 * definition as `libraryDefOf` made it; the server keeps the engine's name, so the engine's entry
 * replaces it by name when a step runs. Opens the plugin, to say what it provides.
 */
export function defineInLibrary(server: McpServerDef): void {
  editThen(() => {
    const st = editor().getState();
    let name = '';
    st.edit((d) => {
      name = uniqueName(server.name, entitiesOf(d, 'plugin').map((e) => e.name));
      (d.library.plugins ??= []).push({ name, description: `The engine's own tool server "${server.name}". The engine's definition (FLOWBENCH_ENGINE_SERVERS) replaces this one when a step runs.`, servers: [structuredClone(server)] });
    });
    location.hash = entityHref('plugin', name);
  });
}

/** Adds an empty remote plugin called `wanted`. */
function addCustom(wanted: string): void {
  editThen(() => {
    const st = editor().getState();
    let name = '';
    st.edit((d) => {
      const taken = entitiesOf(d, 'plugin').map((e) => e.name);
      const clean = wanted.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '') || 'plugin';
      name = uniqueName(clean.slice(0, 48), taken);
      (d.library.plugins ??= []).push({ name, description: '', servers: [{ name, transport: 'http', url: '' }] });
    });
    location.hash = entityHref('plugin', name);
  });
}

/** The catalogue as cards: pick one and it is in the Library, ready to give to an agent. */
export function PluginGallery({ onClose }: { onClose?: () => void }) {
  const doc = useEditor((s) => s.doc);
  const have = new Map((doc.library.plugins ?? []).map((p) => [p.servers[0]?.url ?? p.servers[0]?.command, p.name]));
  const [custom, setCustom] = useState('');
  return (
    <section className="fb-pgal" aria-label="Add a plugin">
      <div className="x-gh">
        <h2>Add a plugin</h2>
        <span className="x-sub">Agents that use it get its tools. Sign-ins and tokens stay on your machine, never in the workflow.</span>
        {onClose ? (
          <Button kind="quiet" small onClick={onClose} aria-label="Close">
            <Icon name="close" size={14} />
          </Button>
        ) : null}
      </div>
      <ul className="x-grid">
        {PLUGIN_CATALOG.map((c) => {
          const s = c.plugin.servers[0]!;
          const added = have.get(s.url ?? s.command);
          return (
            <li key={c.name}>
              {added ? (
                <a className="fb-lcard is-added" href={entityHref('plugin', added)}>
                  <CardInside c={c} foot={`Added as ${added}`} />
                </a>
              ) : (
                <button type="button" className="fb-lcard" onClick={() => addFromCatalog(c)}>
                  <CardInside c={c} foot={authWords(c.plugin)} />
                </button>
              )}
            </li>
          );
        })}
        <li>
          <form
            className="fb-lcard is-custom"
            onSubmit={(e) => {
              e.preventDefault();
              addCustom(custom || 'custom');
            }}
          >
            <span className="x-top">
              <TypeIcon kind={{ entity: 'plugin' }} size={16} />
              <span className="x-name">Another MCP server</span>
            </span>
            <span className="x-blurb">Any server with a URL or a command. Name it, then fill in how to reach it.</span>
            <span className="x-foot x-row">
              <input className="fb-input is-mono" value={custom} aria-label="Name of the plugin" onChange={(e) => setCustom(e.target.value)} />
              <Button type="submit" small>
                Add
              </Button>
            </span>
          </form>
        </li>
      </ul>
    </section>
  );
}

function CardInside({ c, foot }: { c: CatalogPlugin; foot: string }) {
  return (
    <>
      <span className="x-top">
        <TypeIcon kind={{ entity: 'plugin' }} size={16} />
        <span className="x-name">{c.title}</span>
      </span>
      <span className="x-blurb">{c.blurb}</span>
      <span className="x-foot">{foot}</span>
    </>
  );
}

/* ───────── the plugin page ───────── */

/** A header or variable value: a `${NAME}` reference reads "from NAME". */
function ValueView({ v }: { v: string }) {
  const parts = v.split(/(\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\})/).filter(Boolean);
  return (
    <span className="x-val">
      {parts.map((p, i) => {
        const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)/.exec(p);
        return m ? (
          <span key={i} className="x-envref" title={`Read from the environment variable ${m[1]} when Claude Code starts`}>
            <Icon name="key" size={14} />
            {m[1]}
          </span>
        ) : (
          <code key={i}>{p}</code>
        );
      })}
    </span>
  );
}

/** Key → value rows (headers, environment). Values meant as secrets are written as `${NAME}`. */
function Pairs({ value, onChange, edit, keyWord, label }: { value: Record<string, string> | undefined; onChange: (v: Record<string, string> | undefined) => void; edit: boolean; keyWord: string; label: string }) {
  const rows = Object.entries(value ?? {});
  const set = (next: Array<[string, string]>) => onChange(next.length ? Object.fromEntries(next) : undefined);
  if (!edit) {
    if (!rows.length) return <span className="x-none">none</span>;
    return (
      <span className="fb-pairs">
        {rows.map(([k, v]) => (
          <span key={k} className="x-pair">
            <code>{k}</code>
            <ValueView v={v} />
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="fb-pairs is-edit">
      {rows.map(([k, v], i) => (
        <span key={i} className="x-pair">
          <TextInput mono value={k} ariaLabel={`${label} ${i + 1} name`} onChange={(x) => set(rows.map((r, j) => (j === i ? [x, r[1]] : r)))} />
          <TextInput mono value={v} ariaLabel={`${label} ${k || i + 1} value`} {...(i === 0 ? { hint: "An environment variable as ${NAME}, never the secret itself." } : {})} onChange={(x) => set(rows.map((r, j) => (j === i ? [r[0], x] : r)))} />
          <Button kind="quiet" small aria-label={`Remove ${k || 'row'}`} onClick={() => set(rows.filter((_, j) => j !== i))}>
            <Icon name="close" size={14} />
          </Button>
        </span>
      ))}
      <Button kind="quiet" small onClick={() => set([...rows, ['', '']])}>
        <Icon name="add" size={14} /> Add {keyWord}
      </Button>
    </span>
  );
}

const TRANSPORT = [
  { value: 'http', label: 'Remote' },
  { value: 'stdio', label: 'Local' },
] as const;

/** One server of a plugin: where it is, and what it is given. */
function ServerDefs({ s, edit, on, many }: { s: McpServerDef; edit: boolean; on: (fn: (x: McpServerDef) => void, key?: string) => void; many: boolean }) {
  const remote = s.transport !== 'stdio';
  const setTransport = (t: McpServerDef['transport']) =>
    on((x) => {
      x.transport = t;
      if (t === 'stdio') {
        delete x.url;
        delete x.headers;
        x.command ??= 'npx';
      } else {
        delete x.command;
        delete x.args;
        delete x.env;
        x.url ??= '';
      }
    });
  const opt = <K extends keyof McpServerDef>(k: K, v: McpServerDef[K] | undefined) => on((x) => (v === undefined || (Array.isArray(v) && !v.length) ? delete x[k] : (x[k] = v)), String(k));
  return (
    <>
      {many || edit ? (
        <div>
          <dt>Server name</dt>
          <dd>{edit ? <TextInput mono value={s.name} ariaLabel="Server name" onChange={(v) => on((x) => (x.name = v.toLowerCase().replace(/[^a-z0-9-]/g, '')), 'name')} /> : <code>{s.name}</code>}</dd>
        </div>
      ) : null}
      <div>
        <dt>Runs</dt>
        <dd>{edit ? <Segmented small label="Where the server runs" value={remote ? 'http' : 'stdio'} onChange={(v) => setTransport(v)} options={[...TRANSPORT]} /> : remote ? 'Remote, over HTTP' : 'Locally, as a process Claude Code starts'}</dd>
      </div>
      {remote ? (
        <>
          <div>
            <dt>Address</dt>
            <dd>{edit ? <TextInput mono value={s.url ?? ''} ariaLabel="Server address" hint="e.g. https://mcp.example.com/mcp" onChange={(v) => on((x) => (x.url = v), 'url')} /> : <code>{s.url || 'none'}</code>}</dd>
          </div>
          {edit || s.headers ? (
            <div>
              <dt>Headers</dt>
              <dd>
                <Pairs edit={edit} label="Header" keyWord="header" value={s.headers} onChange={(v) => opt('headers', v)} />
              </dd>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div>
            <dt>Command</dt>
            <dd>
              {edit ? (
                <span className="x-line">
                  <TextInput mono value={s.command ?? ''} ariaLabel="Command" hint="The program to start, e.g. npx." onChange={(v) => on((x) => (x.command = v), 'command')} />
                  <TagInput mono values={s.args ?? []} onChange={(v) => opt('args', v)} />
                </span>
              ) : (
                <code>{[s.command, ...(s.args ?? [])].join(' ')}</code>
              )}
            </dd>
          </div>
          {edit || s.env ? (
            <div>
              <dt>Environment</dt>
              <dd>
                <Pairs edit={edit} label="Variable" keyWord="variable" value={s.env} onChange={(v) => opt('env', v)} />
              </dd>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

/** How the plugin signs in, the one thing a person must do before an agent can use it. */
function SignIn({ p }: { p: PluginDef }) {
  const a = pluginAuth(p);
  const env = pluginEnv(p);
  if (a === 'oauth')
    return (
      <span className="x-line">
        <span>With your account. Once per machine: run</span>
        <code>/mcp</code>
        <span>in Claude Code in the repository and sign in.</span>
      </span>
    );
  if (a === 'env')
    return (
      <span className="x-line">
        {env.map((e) => (
          <span key={e} className="x-envref">
            <Icon name="key" size={14} />
            {e}
          </span>
        ))}
        <span className="x-sub">Set where Claude Code starts. The workflow only names them.</span>
      </span>
    );
  return <span className="x-none">Nothing to sign in</span>;
}

export function PluginBody({ p, edit, ed }: { p: PluginDef; edit: boolean; ed: (fn: (e: PluginDef) => void, key?: string) => void }) {
  const many = p.servers.length > 1;
  const tools = p.servers.map((s) => `mcp__${s.name}__*`);
  return (
    <>
      {p.servers.map((s, i) => (
        <dl key={i} className="fb-defs" aria-label={many ? `Server ${s.name}` : 'How it connects'}>
          <ServerDefs s={s} edit={edit} many={many} on={(fn, key) => ed((e) => e.servers[i] && fn(e.servers[i]!), key && `servers/${i}/${key}`)} />
          {edit && many ? (
            <div>
              <dt />
              <dd>
                <Button kind="quiet" small onClick={() => ed((e) => e.servers.splice(i, 1))}>
                  Remove this server
                </Button>
              </dd>
            </div>
          ) : null}
        </dl>
      ))}
      <dl className="fb-defs" aria-label="Using it">
        {edit || p.provides?.length ? (
          <div>
            <dt>Fills the need</dt>
            <dd>
              {edit ? (
                <TagInput
                  mono
                  values={p.provides ?? []}
                  hint="e.g. tracker"
                  suggestions={['tracker', 'errors', 'docs', 'chat']}
                  clean={(w) => w.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')}
                  onChange={(v) => ed((e) => (v.length ? (e.provides = v) : delete e.provides), 'provides')}
                />
              ) : (
                p.provides!.map((w) => <Token key={w}>{w}</Token>)
              )}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Sign-in</dt>
          <dd>
            <SignIn p={p} />
          </dd>
        </div>
        <div>
          <dt>Agents call</dt>
          <dd>
            {tools.map((t) => (
              <Token key={t}>{t}</Token>
            ))}
          </dd>
        </div>
        {edit || p.docs ? (
          <div>
            <dt>Setup guide</dt>
            <dd>
              {edit ? (
                <TextInput mono value={p.docs ?? ''} ariaLabel="Setup guide address" hint="A web address, https://…" onChange={(v) => ed((e) => (v ? (e.docs = v) : delete e.docs), 'docs')} />
              ) : (
                <a href={p.docs} target="_blank" rel="noreferrer" className="x-ext">
                  {p.docs!.replace(/^https?:\/\//, '').split('/')[0]}
                  <Icon name="external" size={14} />
                </a>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}

