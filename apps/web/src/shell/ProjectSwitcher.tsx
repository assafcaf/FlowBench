/** Sidebar: which project is open, and a menu to switch, see all, or start a new one. */
import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store/editor';
import { openProject, useProjects } from '../store/projects';
import { href } from '../store/route';

export function ProjectSwitcher({ rail }: { rail: boolean }) {
  const items = useProjects((r) => r.items);
  const current = useProjects((r) => r.current);
  const name = useEditor((s) => (s.draft ? s.draft.base : s.doc).harness.name);
  const [open, setOpen] = useState(false);
  const route = useEditor((s) => s.route);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="fb-pswitch" ref={box}>
      <button type="button" className="x-cur" aria-expanded={open} onClick={() => setOpen(!open)} title={`Project: ${name}. Switch project`} aria-label={`Project ${name}, switch project`}>
        <span className="x-g" aria-hidden>
          ▣
        </span>
        {rail ? null : (
          <>
            <span className="x-t">
              <span className="x-k">Project</span>
              <span className="x-n">{name}</span>
            </span>
            <span aria-hidden>▾</span>
          </>
        )}
      </button>
      {open ? (
        <ul className="x-menu" role="menu">
          {items.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                role="menuitem"
                aria-current={p.id === current || undefined}
                onClick={() => {
                  setOpen(false);
                  openProject(p.id);
                }}
              >
                <span aria-hidden>{p.id === current ? '✓' : ''}</span> {p.id === current ? name : p.name}
              </button>
            </li>
          ))}
          <li className="x-sep">
            <a role="menuitem" href={href({ screen: 'projects' })} onClick={() => setOpen(false)}>
              All projects · + New project
            </a>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
