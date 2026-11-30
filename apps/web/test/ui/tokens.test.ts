/** Token contrast (expert review 2026-11-29: accessibility F7/F8, design-system F2/F7): every text
 *  token passes 4.5:1 on every surface it sits on, in light and dark; the card surface is a
 *  visible step from the page; block outlines reach 3:1 on the canvas. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../../src/ui/tokens.css'), 'utf8');

/** The hex tokens of one block (`:root {…}` or `:root[data-theme="dark"] {…}`), light as the base. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)) out[m[1]!] = m[2]!;
  return out;
}
const light = tokens(':root {');
const dark = { ...light, ...tokens(':root[data-theme="dark"] {') };

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe.each([
  ['light', light],
  ['dark', dark],
])('%s tokens', (_, t) => {
  const surfaces = ['bg', 'bg-sunken', 'bg-raised'];
  it.each(['fg', 'fg-2', 'fg-3'])('%s passes 4.5:1 on every surface', (fg) => {
    for (const s of surfaces) expect(ratio(t[fg]!, t[s]!), `${fg} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });
  it.each(['failed-fg', 'needs-fg', 'done-fg', 'running-fg'])('%s passes on its own tint and on the page', (fg) => {
    const tint = fg.replace('-fg', '-bg');
    expect(ratio(t[fg]!, t[tint]!)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t[fg]!, t['bg']!)).toBeGreaterThanOrEqual(4.5);
  });
  it('the card surface is a visible step from the page', () => {
    expect(ratio(t['bg-raised']!, t['bg']!)).toBeGreaterThanOrEqual(1.13);
  });
  it('a block outline reaches 3:1 on the canvas', () => {
    expect(ratio(t['block-edge']!, t['bg-sunken']!)).toBeGreaterThanOrEqual(3);
  });
  it('the inverse button text passes', () => {
    expect(ratio(t['fg-inverse']!, t['bg-inverse']!)).toBeGreaterThanOrEqual(4.5);
  });
});

it('the prefers-color-scheme dark set equals the [data-theme] dark set', () => {
  const a = css.slice(css.indexOf(':root:not([data-theme="light"])'));
  const media = tokens(':root:not([data-theme="light"]) {');
  expect(a.length).toBeGreaterThan(0);
  expect(media).toEqual(tokens(':root[data-theme="dark"] {'));
});
