import type { LaunchPlan } from '@flowbench/schema';

type Setting = NonNullable<LaunchPlan['settings']>[number];

/** The value a setting is sent with: what the person typed or picked, else a need's hint. */
export const settingValue = (x: Setting, typed: Record<string, string>): string => (typed[x.name] ?? x.hint ?? '').trim();

/** One repo setting of the Run dialog: a typed value, or for a step's need the plugin this repo uses. */
export function SettingField({ x, value, onChange }: { x: Setting; value: Record<string, string>; onChange: (v: string) => void }) {
  if (x.need) {
    const word = x.need.replace(/[-_]/g, ' ');
    return (
      <label className="x-set">
        <span className="x-k">{word.charAt(0).toUpperCase() + word.slice(1)}</span>
        <span className="x-quiet x-cap">A step needs a {word}. Pick the one this repo uses; it is remembered for this project and repository.</span>
        <select className="fb-input" value={value[x.name] ?? x.hint ?? ''} onChange={(e) => onChange(e.target.value)}>
          <option value="" disabled>
            Pick one
          </option>
          {(x.choices ?? []).map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
              {c.description ? ` · ${c.description}` : ''}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <label className="x-set">
      <span className="x-k">{x.name}</span>
      {x.description ? <span className="x-quiet x-cap">{x.description}</span> : null}
      <input className="fb-input" spellCheck={false} value={value[x.name] ?? ''} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
