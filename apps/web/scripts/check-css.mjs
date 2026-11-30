#!/usr/bin/env node
/**
 * CSS gate (round 3, design-system F4): every CSS file in src/ uses the tokens in ui/tokens.css.
 * It fails on
 *   - a literal font size (`font-size: 13px`, `font: 600 14px/…`): use --fs-* or a --text-* role;
 *   - a literal font weight (`font-weight: 550`, `font: 650 …`): use --fw-* (400/500/600 only);
 *   - a hex colour outside tokens.css: add or reuse a colour token;
 *   - a deprecated spacing token (--sp-1h, --sp-5, --sp-10): use the 4/8/12/16/24/32 scale;
 *   - a literal height (`height`/`min-height` over 2px): use var(--h-sm | --h-md | --h-lg);
 *   - a literal radius (`border-radius` and its corners): use var(--r-*);
 *   - a literal padding (`padding` and its sides): use var(--sp-*).
 * (round 4, system F1: the control scale leaked through heights, radii and paddings.)
 * Existing violations are counted per file and rule in scripts/css-baseline.json: a file may go
 * down, never up, and a file not in the baseline must be clean. After cleaning a file, run
 *   node scripts/check-css.mjs --update
 * to lower its baseline (the update never raises a count unless --force is passed).
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(app, 'src');
const baselineFile = join(app, 'scripts', 'css-baseline.json');
const args = new Set(process.argv.slice(2));

const RULES = {
  'font-size': {
    why: 'literal font size: use var(--fs-*) or a var(--text-*) role',
    test: (prop, value) => (prop === 'font-size' && /(^|[\s(,])-?\d*\.?\d+(px|rem|em|pt)\b/.test(value)) || (prop === 'font' && /(^|\s)\d*\.?\d+(px|rem|em|pt)\b/.test(value.replace(/var\([^)]*\)/g, ''))),
  },
  'font-weight': {
    why: 'literal font weight: use var(--fw-regular | --fw-medium | --fw-strong)',
    test: (prop, value) => (prop === 'font-weight' && /^\d+$/.test(value.trim())) || (prop === 'font' && /(^|\s)[1-9]\d{2}(?=\s|$)/.test(value.replace(/var\([^)]*\)/g, ''))),
  },
  hex: {
    why: 'hex colour outside tokens.css: use a colour token',
    test: (_prop, value, file) => !file.endsWith('ui/tokens.css') && /#[0-9a-fA-F]{3,8}\b/.test(value),
  },
  'old-space': {
    why: 'deprecated spacing token: use --sp-1/2/3/4/6/8 (4/8/12/16/24/32)',
    test: (_prop, value) => /var\(--sp-(1h|5|10)\)/.test(value),
  },
  height: {
    why: 'literal height: use var(--h-sm | --h-md | --h-lg) (22 / 28 / 32)',
    test: (prop, value) => (prop === 'height' || prop === 'min-height') && pxOver(value, 2),
  },
  radius: {
    why: 'literal radius: use var(--r-sm | --r-md | --r-lg | --r-full)',
    test: (prop, value) => /^border(-(top|bottom)-(left|right))?-radius$/.test(prop) && pxOver(value, 0),
  },
  padding: {
    why: 'literal padding: use var(--sp-*)',
    test: (prop, value) => /^padding(-(top|right|bottom|left|inline|block)(-(start|end))?)?$/.test(prop) && pxOver(value, 0),
  },
};

/** True when the value has a literal px length above `max` outside var(…). */
function pxOver(value, max) {
  const bare = value.replace(/var\([^()]*\)/g, '');
  return [...bare.matchAll(/(^|[^\w.-])(\d*\.?\d+)px\b/g)].some((m) => Number(m[2]) > max);
}

function cssFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...cssFiles(p));
    else if (name.endsWith('.css')) out.push(p);
  }
  return out.sort();
}

/** Declarations as [prop, value, line]: comments dropped, custom-property definitions skipped. */
function declarations(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [];
  const re = /([a-zA-Z-]+)\s*:\s*([^;{}]+)(?=[;}])/g;
  for (const m of clean.matchAll(re)) {
    const prop = m[1].toLowerCase();
    if (prop.startsWith('--')) continue;
    // a selector such as `a:hover {` never ends in ; or }, so the lookahead keeps only declarations
    const line = clean.slice(0, m.index).split('\n').length;
    out.push([prop, m[2], line]);
  }
  return out;
}

const found = {};
const where = {};
for (const file of cssFiles(src)) {
  const rel = relative(app, file).replaceAll('\\', '/');
  for (const [prop, value, line] of declarations(readFileSync(file, 'utf8'))) {
    for (const [rule, r] of Object.entries(RULES)) {
      if (!r.test(prop, value, rel)) continue;
      found[rel] ??= {};
      found[rel][rule] = (found[rel][rule] ?? 0) + 1;
      (where[`${rel}|${rule}`] ??= []).push(`${rel}:${line}  ${prop}: ${value.trim()}`);
    }
  }
}

let baseline = {};
try {
  baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
} catch {
  /* no baseline yet */
}

if (args.has('--update')) {
  const next = {};
  for (const [file, rules] of Object.entries(found)) {
    for (const [rule, n] of Object.entries(rules)) {
      const was = baseline[file]?.[rule];
      const keep = args.has('--force') ? n : Math.min(n, was ?? 0);
      if (keep) (next[file] ??= {})[rule] = keep;
    }
  }
  writeFileSync(baselineFile, JSON.stringify(next, null, 2) + '\n');
  console.log(`css: baseline written (${Object.keys(next).length} files)`);
  process.exit(0);
}

const fails = [];
let lower = 0;
for (const [file, rules] of Object.entries(found)) {
  for (const [rule, n] of Object.entries(rules)) {
    const allowed = baseline[file]?.[rule] ?? 0;
    if (n > allowed) fails.push(`${file}: ${n - allowed} new ${RULES[rule].why} (allowed ${allowed}, found ${n})\n    ${where[`${file}|${rule}`].join('\n    ')}`);
    else if (n < allowed) lower++;
  }
}
for (const [file, rules] of Object.entries(baseline)) for (const rule of Object.keys(rules)) if (!found[file]?.[rule]) lower++;

if (fails.length) {
  console.error(`css: ${fails.length} problem${fails.length > 1 ? 's' : ''}\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
const total = Object.values(baseline).reduce((a, r) => a + Object.values(r).reduce((x, y) => x + y, 0), 0);
console.log(`css: no new problems (${total} known in the baseline${lower ? `; ${lower} counts went down, run with --update to lock them in` : ''})`);
