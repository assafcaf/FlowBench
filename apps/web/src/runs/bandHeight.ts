/**
 * The run graph's height: dragged by the band's bottom edge (or arrow keys on the edge), remembered
 * in this browser like the Talk panel's width (talkWidth.ts), and back to the usual height on a
 * double click. Until you drag, the band keeps its usual height from workspace.css (`--band-h`).
 * `clampHeight` is the pure part (tested).
 */
import { KEYS, readText, writeText } from '../storage';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';

export const BAND_MIN = 160;
/** What the window keeps beside the graph: the run's header and a first look at the steps below. */
const PAGE_MIN = 240;
const KEY = KEYS.bandHeight;

/** The most the graph can take in a window `viewport` px tall (pure). */
export function maxHeight(viewport: number): number {
  return Math.max(BAND_MIN, Math.round(viewport - PAGE_MIN));
}

/** A height the window can hold: at least BAND_MIN, leaving PAGE_MIN for the rest of the run (pure). */
export function clampHeight(h: number, viewport: number): number {
  return Math.round(Math.min(Math.max(h, BAND_MIN), maxHeight(viewport)));
}

/** The stored height, or undefined for the usual one (pure). */
export function parseHeight(raw: string | null): number | undefined {
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function useBandHeight() {
  const [vh, setVh] = useState(() => window.innerHeight);
  const [height, setRaw] = useState<number | undefined>(() => parseHeight(readText(KEY)));
  /** Counts finished drags and key steps, so the graph can fit itself to its new height. */
  const [settled, setSettled] = useState(0);
  useEffect(() => {
    const on = () => setVh(window.innerHeight);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const shown = height === undefined ? undefined : clampHeight(height, vh);
  /** The graph's box, measured: what the edge reports and where a drag or key step starts. */
  const graphRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(BAND_MIN);
  useEffect(() => {
    const el = graphRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setMeasured(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const set = (h: number | undefined) => {
    const c = h === undefined ? undefined : clampHeight(h, vh);
    setRaw(c);
    writeText(KEY, c === undefined ? null : String(c));
  };
  /** Pointer down on the edge: follow the pointer until it is let go. */
  const startDrag = (e: RPointerEvent<HTMLElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const top = graphRef.current?.getBoundingClientRect().top ?? 0;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('is-resizing-v');
    const move = (m: PointerEvent) => set(m.clientY - top);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('is-resizing-v');
      setSettled((n) => n + 1);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? 96 : 32;
    const now = shown ?? measured;
    const to: Record<string, () => void> = {
      ArrowDown: () => set(now + step),
      ArrowUp: () => set(now - step),
      Home: () => set(BAND_MIN),
      End: () => set(maxHeight(vh)),
    };
    const run = to[e.key];
    if (!run) return;
    e.preventDefault();
    run();
    setSettled((n) => n + 1);
  };
  const reset = () => {
    set(undefined);
    setSettled((n) => n + 1);
  };
  return { graphRef, height: shown, now: shown ?? measured, min: BAND_MIN, max: maxHeight(vh), settled, startDrag, onKey, reset };
}
