/**
 * One name field for making and renaming a project (QA P8-3), so the two cannot drift: a name the
 * Registry refuses stays as typed, its reason shows under the field (role=alert, aria-invalid) with
 * the free name it suggests, and the button stays off until the name changes.
 */
import { useEffect, useState } from 'react';
import type { NameRefusal } from '../store/projects';
import { Button } from './controls';

export interface NameFieldProps {
  /** Names the form and its input for assistive tech. */
  ariaLabel: string;
  /** A visible label before the input (rename); none for a field that carries a placeholder. */
  label?: string;
  placeholder?: string;
  /** The name now ('' for a new one): the button is off while the field still holds it. */
  initial: string;
  /** The button's words. */
  action: string;
  primary?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** The id of the line that says why a name was refused (the input points at it). */
  whyId: string;
  /** Empty the field once the name is taken (a create); a rename keeps the new name. */
  clearOnDone?: boolean;
  /** Does it; answers why when the name was refused. */
  onSubmit: (name: string) => Promise<NameRefusal | undefined>;
}

export function NameField(p: NameFieldProps) {
  const [v, setV] = useState(p.initial);
  // The refusal, and the name it was for: the button stays off until the field holds another one.
  const [refused, setRefused] = useState<{ why: NameRefusal; name: string } | undefined>(undefined);
  useEffect(() => setV(p.initial), [p.initial]);
  const t = v.trim();
  const ready = t !== '' && t !== p.initial.trim() && t !== refused?.name;
  const go = (name: string) =>
    void p.onSubmit(name).then((why) => {
      if (why) {
        setV(name);
        setRefused({ why, name });
        return;
      }
      setRefused(undefined);
      setV(p.clearOnDone ? '' : name);
    });
  const input = (
    <input
      className="fb-input"
      value={v}
      autoFocus={p.autoFocus}
      placeholder={p.placeholder}
      aria-label={p.ariaLabel}
      aria-invalid={refused ? true : undefined}
      aria-describedby={refused ? p.whyId : undefined}
      onChange={(e) => {
        setV(e.target.value);
        if (refused && e.target.value.trim() !== refused.name) setRefused(undefined);
      }}
    />
  );
  return (
    <form
      className={`fb-namefield${p.className ? ` ${p.className}` : ''}`}
      aria-label={p.ariaLabel}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) go(t);
      }}
    >
      {p.label === undefined ? (
        input
      ) : (
        <label>
          <span className="x-l">{p.label}</span>
          {input}
        </label>
      )}
      <Button small type="submit" disabled={!ready} {...(p.primary ? { kind: 'primary' as const } : {})}>
        {p.action}
      </Button>
      {refused ? (
        <p id={p.whyId} className="x-why" role="alert">
          {refused.why.message}
          {refused.why.suggestion === undefined ? null : (
            <>
              {' '}
              <button type="button" className="fb-link" onClick={() => go(refused.why.suggestion ?? t)}>
                Use “{refused.why.suggestion}”
              </button>
            </>
          )}
        </p>
      ) : null}
    </form>
  );
}
