/**
 * The Inbox (notification center), a sidebar row above the project's places: every run that
 * needs you, in every project, in one panel beside the sidebar (Notion's inbox flyout; Linear's
 * Inbox row at the top of the sidebar). Grouped project › run › request, newest first; each
 * request says what it is, who asks and how long it has waited, and opens that exact request on
 * its run's page (`…/runs/<rid>/item/<id>`). It lists only what needs you: no step news, no
 * finished runs (research.md B: a run's Done or Failed is a passive toast, never an inbox item).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useEditor } from '../store/editor';
import { projects, useProjects } from '../store/projects';
import { runsHref } from '../store/route';
import { Icon } from '../ui/Icon';
import { askPermission, notificationPermission, openHref } from './notify';
import { inboxGroups, type InboxGroup } from './inboxModel';
import { useNow } from './useNow';
import { needWord, openCount, useRuns } from './store';
import { duration } from './words';
import './inbox.css';

const has = (p: string) => projects.getState().items.some((x) => x.id === p);

function Group({ g, now, folded, onFold }: { g: InboxGroup; now: number; folded: boolean; onFold: () => void }) {
  const id = `fb-inbox-${g.project ?? 'none'}`;
  return (
    <section className="x-grp" aria-labelledby={`${id}-h`}>
      <h3 className="x-gh" id={`${id}-h`}>
        <button type="button" className="x-fold" aria-expanded={!folded} aria-controls={id} onClick={onFold}>
          <Icon name="caret" size={14} className={`x-caret${folded ? '' : ' is-open'}`} />
          <span className="x-pn">{g.name}</span>
          <span className="x-n" aria-label={needWord(g.count)}>
            {g.count}
          </span>
        </button>
      </h3>
      {folded ? null : (
        <ul className="x-runs" id={id}>
          {g.runs.map(({ run, requests, unread }) => (
            <li key={run.rid} className="x-run">
              <a className="x-rh" href={openHref(run, has)} title={run.folder}>
                <span className="x-wf">{run.workflow}</span>
                <span className="x-repo">{run.folderName}</span>
                {run.branch ? <span className="x-br">{run.branch}</span> : null}
              </a>
              <ul className="x-reqs">
                {requests.map(({ item, head, line }) => (
                  <li key={item.id}>
                    <a className="x-req" data-inbox-item href={openHref(run, has, item.id)}>
                      <span className="x-head">{head}</span>
                      <span className="x-wait" title={`Waiting since ${new Date(item.since).toLocaleString()}`}>
                        {duration(now - Date.parse(item.since))}
                      </span>
                      <span className="x-q">{line}</span>
                    </a>
                  </li>
                ))}
                {unread ? (
                  <li>
                    <a className="x-req is-more" data-inbox-item href={openHref(run, has)}>
                      <span className="x-head">{unread === 1 ? '1 more request' : `${unread} more requests`}</span>
                      <span className="x-q">Open the run to see {unread === 1 ? 'it' : 'them'}</span>
                    </a>
                  </li>
                ) : null}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Panel({ at, onClose }: { at: CSSProperties; onClose: () => void }) {
  const runs = useRuns((s) => s.runs);
  const items = useRuns((s) => s.items);
  const live = useRuns((s) => s.live);
  const offline = useRuns((s) => s.offline);
  const list = useProjects((r) => r.items);
  const now = useNow(30000);
  const groups = useMemo(() => inboxGroups(runs, items, (p) => list.find((x) => x.id === p)?.name), [runs, items, list]);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [perm, setPerm] = useState(notificationPermission);
  const box = useRef<HTMLDivElement>(null);
  const total = openCount(runs);

  useEffect(() => {
    (box.current?.querySelector<HTMLElement>('[data-inbox-item]') ?? box.current?.querySelector<HTMLElement>('.x-close'))?.focus();
  }, []);

  // ↑ and ↓ move between requests (Linear's j/k, kept to the arrows inside the panel).
  const keys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[data-inbox-item]') ?? [])];
    if (!all.length) return;
    e.preventDefault();
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[e.key === 'ArrowDown' ? Math.min(all.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1)]?.focus();
  };

  return (
    <div className="fb-inbox" role="dialog" aria-label="Inbox" ref={box} style={at} onKeyDown={keys}>
      <header className="x-top">
        <h2>Inbox</h2>
        <span className="x-sum">{live === 'lost' ? 'Reconnecting…' : total ? needWord(total) : null}</span>
        <button type="button" className="x-close" aria-label="Close the inbox" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="x-body">
        {groups.length ? (
          groups.map((g) => (
            <Group
              key={g.project ?? ''}
              g={g}
              now={now}
              folded={folded.has(g.project ?? '')}
              onFold={() =>
                setFolded((f) => {
                  const n = new Set(f);
                  const k = g.project ?? '';
                  if (!n.delete(k)) n.add(k);
                  return n;
                })
              }
            />
          ))
        ) : (
          <div className="x-empty">
            <Icon name="check" size={20} className="x-g" />
            <p className="x-t">{offline ? 'Runs are not reachable here.' : 'Nothing needs you.'}</p>
            <p className="x-s">{offline ? 'The runs service does not answer. Check that FlowBench is running, then reload this page.' : 'When a run asks for a decision, a reply or a permission, it shows here.'}</p>
            {offline ? null : (
              <a className="fb-link" href={runsHref()}>
                See this project’s runs
              </a>
            )}
          </div>
        )}
      </div>
      {perm === 'default' ? (
        <footer className="x-foot">
          <button type="button" className="fb-link" onClick={() => void askPermission().then(setPerm)}>
            Also tell me when this tab is in the background
          </button>
        </footer>
      ) : null}
    </div>
  );
}

/** The sidebar row and its panel. `tip` names the row on the icon rail. */
export function InboxRow({ rail, tip }: { rail: boolean; tip: (label: string) => Record<string, string> }) {
  const count = useRuns((s) => openCount(s.runs));
  const route = useEditor((s) => s.route);
  const [at, setAt] = useState<CSSProperties | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const open = at !== null;
  useEffect(() => setAt(null), [route]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Element;
      if (wrap.current?.contains(t) || t.closest?.('.fb-inbox')) return;
      setAt(null);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setAt(null);
      btn.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const toggle = () => {
    if (open) return setAt(null);
    const side = btn.current?.closest('nav')?.getBoundingClientRect();
    setAt({ left: side ? side.right : 0 });
  };
  const label = count ? `Inbox · ${needWord(count)}` : 'Inbox';
  return (
    <div className="fb-inboxrow" ref={wrap}>
      <button ref={btn} type="button" className={`x-item${open ? ' is-on' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={toggle} {...tip(label)} {...(rail ? {} : { 'aria-label': label })}>
        <Icon name="inbox" className="x-g" />
        <span className="x-t">Inbox</span>
        {count ? (
          <span className="x-badge" aria-hidden="true">
            {count}
          </span>
        ) : null}
      </button>
      {/* Drawn on the body: the sidebar's own rules (.fb-side .x-…, the rail's) never reach it. */}
      {at ? createPortal(<Panel at={at} onClose={() => (setAt(null), btn.current?.focus())} />, document.body) : null}
    </div>
  );
}

