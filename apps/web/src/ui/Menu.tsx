/**
 * The one menu (round 4, system F5; APG menu button, Radix DropdownMenu): a trigger button and a
 * popup of actions. Opening moves focus to the first item; ↑/↓ move (wrapping), Home/End jump,
 * a letter jumps to the next item starting with it, Escape or Tab close and return focus to the
 * trigger; a click outside closes. Items that would destroy something carry `danger` and come last.
 *
 * Other folders adopt it next: `<Menu label items />` for a ⋯ menu, or `useMenuKeys` for a popup
 * that keeps its own markup.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, type ButtonKind, type ButtonSize } from './controls';
import { Icon } from './Icon';
import type { IconName } from './icons';

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shown to assistive tech as the item's key (e.g. "Delete"). */
  keys?: string;
  /** What it does, or why it is off (a disabled item says why). */
  title?: string;
}

/** Keyboard for any `role="menu"` popup: arrows, Home/End, type-ahead, Escape/Tab close. */
export function useMenuKeys(close: () => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (j: number) => {
      e.preventDefault();
      items[(j + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const k = e.key.toLowerCase();
      const order = [...items.slice(i + 1), ...items.slice(0, i + 1)];
      const hit = order.find((el) => (el.textContent ?? '').trim().toLowerCase().startsWith(k));
      if (hit) {
        e.preventDefault();
        hit.focus();
      }
    }
  };
}

export function Menu({
  label,
  items,
  icon = 'more',
  children,
  kind = 'quiet',
  size = 'md',
  align = 'end',
  className,
  triggerProps,
}: {
  /** The trigger's accessible name and the menu's label. */
  label: string;
  items: MenuItem[];
  /** The trigger's icon (default ⋯); with `children` the trigger is a text button instead. */
  icon?: IconName;
  children?: ReactNode;
  kind?: ButtonKind;
  size?: ButtonSize;
  /** Which edge of the trigger the popup lines up with. */
  align?: 'start' | 'end';
  className?: string;
  /** Extra attributes for the trigger (a data hook for focus return, a shortcut). */
  triggerProps?: Partial<Record<`data-${string}` | 'aria-keyshortcuts', string>>;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const keys = useMenuKeys(close);
  return (
    <span className={['fb-menu', className ?? ''].filter(Boolean).join(' ')}>
      <Button
        ref={btn}
        kind={kind}
        size={size}
        icon={!children}
        aria-label={children ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        {...triggerProps}
      >
        {children ?? <Icon name={icon} size={16} />}
      </Button>
      {open ? (
        <div ref={box} id={id} role="menu" aria-label={label} className={`x-menu is-${align}`} onKeyDown={keys}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={it.disabled}
              aria-keyshortcuts={it.keys}
              title={it.title}
              className={it.danger ? 'is-danger' : undefined}
              onClick={() => {
                setOpen(false);
                it.run();
                // the action may move focus on purpose (a rename field); otherwise it returns to the trigger
                requestAnimationFrame(() => {
                  const a = document.activeElement;
                  if (!a || a === document.body || !a.isConnected) btn.current?.focus();
                });
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
