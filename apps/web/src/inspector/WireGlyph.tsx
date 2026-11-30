/** A small sample of each connection kind's line, beside its word (the same grammar as the canvas:
 *  hand-off solid, dispatch heavy with a fan, message dashed with a ring, after dotted, loop dashed). */
import type { ConnectionKind } from '@flowbench/schema';
import { KIND_WORD } from './connect';

export function WireGlyph({ kind, word = true }: { kind: ConnectionKind; word?: boolean }) {
  return (
    <span className="fb-kg">
      <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden>
        <line x1="2" y1="5" x2="18" y2="5" className={`w-${kind}`} />
        {kind === 'message' ? <circle cx="3" cy="5" r="2.4" className="m-ring" /> : null}
        {kind === 'handoff' || kind === 'loop' ? <path d="M15,1.5 L21,5 L15,8.5 z" className="m-fill" /> : kind === 'dispatch' ? <path d="M14,5 L21,1 M14,5 L21,5 M14,5 L21,9" className="m-line" /> : <path d="M16,1.5 L21,5 L16,8.5" className="m-line" />}
      </svg>
      {word ? <span className="x-w">{KIND_WORD[kind]}</span> : <span className="sr">{KIND_WORD[kind]}</span>}
    </span>
  );
}
