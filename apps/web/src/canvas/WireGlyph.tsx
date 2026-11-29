import { WIRE } from '../ui/types';

/** A tiny sample of each wire style (kind switchers on the canvas and in the inspector). */
export function WireGlyph({ kind, bare }: { kind: 'handoff' | 'dispatch' | 'message' | 'after' | 'loop'; bare?: boolean }) {
  return (
    <span className="fb-wg">
      <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden>
        <line x1="2" y1="5" x2="18" y2="5" className={`w-${kind}`} />
        {kind === 'message' ? <circle cx="3" cy="5" r="2.4" className="m-ring" /> : null}
        {kind === 'handoff' || kind === 'loop' ? <path d="M15,1.5 L21,5 L15,8.5 z" className="m-fill" /> : kind === 'dispatch' ? <path d="M14,5 L21,1 M14,5 L21,5 M14,5 L21,9" className="m-line" /> : <path d="M16,1.5 L21,5 L16,8.5" className="m-line" fill="none" />}
      </svg>
      {bare ? <span className="sr">{WIRE[kind].word}</span> : WIRE[kind].word}
    </span>
  );
}
