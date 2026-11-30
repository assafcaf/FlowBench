/**
 * A chat's scroll (Messages, Slack, Claude): the list scrolls in its own frame, opens at the newest
 * line and follows new ones only while the reader is at the bottom. Scrolled up, it stays put and
 * says there is more below (`behind`); `toEnd` goes there. `keep` holds the reader's place when
 * lines are put above (earlier lines read in): call it before they render.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** How close to the bottom still counts as at the bottom, in px. */
const SLACK = 40;

export function useFollow<T extends HTMLElement = HTMLDivElement>(change: unknown, view?: string) {
  const ref = useRef<T | null>(null);
  const atEnd = useRef(true);
  const [behind, setBehind] = useState(false);
  /** Where the reader was in each view (an agent's transcript), so switching back keeps the place. */
  const places = useRef(new Map<string, number | 'end'>());
  const held = useRef<number | undefined>(undefined);
  const lastView = useRef<string | undefined>(undefined);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const at = el.scrollHeight - el.scrollTop - el.clientHeight <= SLACK;
    atEnd.current = at;
    if (at) setBehind(false);
    if (view !== undefined) places.current.set(view, at ? 'end' : el.scrollTop);
  }, [view]);

  const toEnd = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atEnd.current = true;
    setBehind(false);
  }, []);

  const keep = useCallback(() => {
    const el = ref.current;
    if (el) held.current = el.scrollHeight - el.scrollTop;
  }, []);

  // A new view: back to where the reader was in it, else the newest line.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const p = view !== undefined ? places.current.get(view) : undefined;
    if (p === undefined || p === 'end') {
      el.scrollTop = el.scrollHeight;
      atEnd.current = true;
    } else {
      el.scrollTop = p;
      atEnd.current = false;
    }
    setBehind(false);
  }, [view]);

  // New lines (or a line that grew): follow at the bottom; else stay, and say there is more below.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastView.current !== view) {
      lastView.current = view; // the view effect placed it
      return;
    }
    if (held.current !== undefined) {
      el.scrollTop = el.scrollHeight - held.current;
      held.current = undefined;
      return;
    }
    if (atEnd.current) el.scrollTop = el.scrollHeight;
    else setBehind(true);
  }, [change, view]);

  return { ref, onScroll, behind, toEnd, keep };
}
