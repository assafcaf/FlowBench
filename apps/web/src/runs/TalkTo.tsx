/**
 * "Talk to": who the Talk panel talks to, as the panel's own title (a menu button, APG). The popup
 * lists side talks first, then the run: the orchestrator and each agent it started, grouped under
 * its step as a quiet caption. Each row: type icon, the real name (an agent's task when its name is
 * generic), and its state as glyph + word; the current one carries a check.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, TypeIcon } from '../ui/Icon';
import { useMenuKeys } from '../ui/Menu';
import type { Talk } from './api';
import { laneLabel, type VoiceGroup } from './activity';
import { BLOCK_STATE, duration, runVoiceName } from './words';

export type Pick = { k: 'talk'; tid?: string } | { k: 'run'; lane: string };

function Row({ on, icon, name, detail, aside, onPick }: { on: boolean; icon: ReactNode; name: string; detail?: string; aside?: ReactNode; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} className={`x-opt${on ? ' is-on' : ''}`} onClick={onPick}>
      <span className="x-oi">{icon}</span>
      <span className="x-on">
        <span className="x-nm">{name}</span>
        {detail ? <span className="x-dt">{detail}</span> : null}
      </span>
      {aside ? <span className="x-oa">{aside}</span> : null}
      <span className="x-ck">{on ? <Icon name="check" size={14} /> : null}</span>
    </button>
  );
}

export function TalkTo({
  current,
  talks,
  groups,
  icon,
  title,
  sub,
  onPick,
  engine = false,
}: {
  current: Pick;
  talks: Talk[];
  groups: VoiceGroup[];
  icon: ReactNode;
  title: string;
  sub: string;
  onPick: (p: Pick) => void;
  /** The app walks the run: no orchestrator; each agent below is its own session. */
  engine?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = (focus = true) => {
    setOpen(false);
    if (focus) trigger.current?.focus();
  };
  const keys = useMenuKeys(() => close());
  useEffect(() => {
    if (!open) return;
    (pop.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? pop.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
    const out = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', out);
    return () => document.removeEventListener('pointerdown', out);
  }, [open]);
  const pick = (p: Pick) => {
    setOpen(false);
    onPick(p);
  };
  const isTalk = (id?: string) => current.k === 'talk' && current.tid === id;
  const isLane = (id: string) => current.k === 'run' && current.lane === id;
  return (
    <div className="fb-talkto" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="x-trig"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Talk to someone else"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="x-ti">{icon}</span>
        <span className="x-tt">
          <span className="x-h">{title}</span>
          <span className="x-sub">{sub}</span>
        </span>
        <Icon name="caret" size={14} className="x-car" />
      </button>
      {open ? (
        <div className="x-pop" role="menu" aria-label="Talk to" ref={pop} onKeyDown={keys}>
          <div className="x-cap" role="presentation">
            On the side · its own context
          </div>
          <Row on={isTalk(undefined)} icon={<Icon name="add" size={16} />} name="New side talk" onPick={() => pick({ k: 'talk' })} />
          {talks.map((t) => (
            <Row
              key={t.id}
              on={isTalk(t.id)}
              icon={<Icon name="chats" size={16} />}
              name={t.title}
              aside={t.working ? 'answering…' : `${duration(Date.now() - Date.parse(t.lastAt ?? t.startedAt))} ago`}
              onPick={() => pick({ k: 'talk', tid: t.id })}
            />
          ))}
          <div className="x-cap" role="presentation">
            The run
          </div>
          <Row
            on={isLane('')}
            icon={<TypeIcon kind={{ entity: 'workflow' }} size={16} />}
            name={runVoiceName(engine)}
            detail={engine ? 'The steps the app ran; write to an agent below' : 'Runs the workflow; finds the right agent for you'}
            onPick={() => pick({ k: 'run', lane: '' })}
          />
          {groups.map((g) => {
            const rows = g.voices.flatMap((v) => (v.lane ? [v.lane] : []));
            if (!rows.length) return null;
            return (
              <div key={g.key || 'earlier'} role="group" aria-label={g.name}>
                <div className="x-cap is-step" role="presentation">
                  {g.name}
                </div>
                {rows.map((l) => {
                  const st = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
                  const { name, detail } = laneLabel(l);
                  return (
                    <Row
                      key={l.id}
                      on={isLane(l.id)}
                      icon={<TypeIcon kind={{ entity: 'agent' }} size={16} />}
                      name={name}
                      detail={detail}
                      aside={
                        <span className={`x-st is-${st.tone}`}>
                          <Icon name={st.icon} size={14} />
                          {st.word}
                        </span>
                      }
                      onPick={() => pick({ k: 'run', lane: l.id })}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
