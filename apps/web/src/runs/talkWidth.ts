/**
 * The Talk panel's width: dragged by its left edge (or arrow keys on the edge), remembered in this
 * browser, and a wide reading mode that gives it most of the window. The run page makes room
 * through `--talk-push` on the root (`--talk-w` is the panel's own width). `clampWidth`, `wideWidth` and `pushWidth` are the pure parts (tested).
 */
import { useEffect, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';

export const TALK_MIN = 320;
export const TALK_DEFAULT = 400;
const KEY = 'flowbench.talk.width';
const WIDE_KEY = 'flowbench.talk.wide';
/** What the run page keeps beside the panel so the run stays readable. */
const PAGE_MIN = 360;

/** A width the window can hold: at least TALK_MIN, leaving PAGE_MIN for the run (pure). */
export function clampWidth(w: number, viewport: number): number {
  const max = Math.max(TALK_MIN, viewport - PAGE_MIN);
  return Math.round(Math.min(Math.max(w, TALK_MIN), max));
}

/** How far the run page moves aside for the panel: its docked width, up to 45% of the window; a wider
 * panel (dragged far, or wide mode) lies over the run instead of crushing it into a sliver (pure). */
export function pushWidth(docked: number, viewport: number): number {
  return Math.round(Math.min(docked, Math.max(TALK_DEFAULT, viewport * 0.45)));
}

/** The wide reading width: most of the window, never wider than a comfortable reading measure (pure). */
export function wideWidth(viewport: number): number {
  return clampWidth(Math.min(viewport * 0.72, 1100), viewport);
}

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private window: the width is not remembered */
  }
};

export function useTalkWidth() {
  const [vw, setVw] = useState(() => window.innerWidth);
  const [width, setWidthRaw] = useState(() => Number(read(KEY)) || TALK_DEFAULT);
  const [wide, setWideRaw] = useState(() => read(WIDE_KEY) === '1');
  useEffect(() => {
    const on = () => setVw(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const shown = wide ? wideWidth(vw) : clampWidth(width, vw);
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--talk-w', `${shown}px`);
    root.setProperty('--talk-push', `${pushWidth(clampWidth(width, vw), vw)}px`);
    return () => {
      root.removeProperty('--talk-w');
      root.removeProperty('--talk-push');
    };
  }, [shown, width, vw]);
  const setWidth = (w: number) => {
    const c = clampWidth(w, vw);
    setWidthRaw(c);
    write(KEY, String(c));
    if (wide) setWide(false);
  };
  const setWide = (v: boolean) => {
    setWideRaw(v);
    write(WIDE_KEY, v ? '1' : '0');
  };
  /** Pointer down on the edge: follow the pointer until it is let go. */
  const startDrag = (e: RPointerEvent<HTMLElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('is-resizing');
    const move = (m: PointerEvent) => setWidth(window.innerWidth - m.clientX);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('is-resizing');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? 96 : 32;
    const to: Record<string, () => void> = {
      ArrowLeft: () => setWidth(shown + step),
      ArrowRight: () => setWidth(shown - step),
      Home: () => setWidth(TALK_MIN),
      End: () => setWide(true),
    };
    const run = to[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };
  return { width: shown, max: Math.max(TALK_MIN, vw - PAGE_MIN), wide, setWide, startDrag, onKey, reset: () => setWidth(TALK_DEFAULT) };
}
