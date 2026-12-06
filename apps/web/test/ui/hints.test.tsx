/** Fields say what empty means under them, never as grey text inside (authoring #22). */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Stepper, TagInput, TextInput } from '../../src/ui/controls';

const noop = () => undefined;

describe('field hints', () => {
  it('a hint is a line under the field, tied to it, and the field carries no placeholder', () => {
    for (const html of [
      renderToStaticMarkup(<TextInput value="" onChange={noop} ariaLabel="Items" hint="Empty: every list line is an item." />),
      renderToStaticMarkup(<Stepper value={undefined} min={1} max={9} onChange={noop} ariaLabel="Max turns" hint="Empty: no limit." />),
    ]) {
      const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
      expect(id).toBeDefined();
      expect(html).toContain(`<span id="${String(id)}" class="fb-hint">`);
      expect(html).not.toContain('placeholder');
    }
    // a list field keeps only its "Add…" prompt inside; what empty means is the hint
    expect(renderToStaticMarkup(<TagInput values={[]} onChange={noop} hint="Empty: every tool." />)).toMatch(/placeholder="Add…".*class="fb-hint">Empty: every tool\.</s);
  });

  it('no screen gives a field a placeholder that reads as a value (a default, an example, none)', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        // one separator on every OS, so the allow list below matches on Windows too
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.tsx')) files.push(p.split(sep).join('/'));
      }
    };
    walk(join(__dirname, '../../src'));
    // Message boxes may show an example message ("e.g. …"): what is typed there is a message, not a setting.
    const composers = ['runs/TalkPanel.tsx', 'runs/Workspace.tsx', 'claude/ClaudePanel.tsx'];
    const found = files.filter((f) => !composers.some((c) => f.endsWith(c))).flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/placeholder=("[^"]*"|\{[^}]*\})/g)].map((m) => `${f.split('/src/')[1] ?? f}: ${m[1] ?? ''}`).filter((t) => /e\.g\.|default|none|https?:|\bnpx\b|[A-Z_]{4,}|^[^:]+: "[a-z_-]+"$/.test(t)),
    );
    expect(found).toEqual([]);
  });
});
