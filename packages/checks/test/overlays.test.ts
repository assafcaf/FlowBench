import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CheckFault } from '../src/findings.js';
import { checkOverlays, codeFindings, cssZ } from '../src/overlays.js';
import { overlays } from '../src/run.js';
import { uiFiles } from '../src/tree.js';

const where = (path: string, text: string): string[] => checkOverlays([{ path, text }]).map((f) => `${f.rule} ${f.where}`);

describe('D7: stacking in style sheets', () => {
  it('passes the --z-* tokens and no stacking; refuses a number, a calc and a token of another scale', () => {
    const css = ['a { z-index: var(--z-bar); }', 'b { z-index: auto; } c { z-index: 0 }', '/* z-index: 9 in a comment */', 'd { z-index: 7; }', 'e { z-index: calc(var(--z-bar) + 1); }', 'f { z-index: var(--layer-top) !important; }', 'g { z-index: var(--z-pane) !important; }'].join('\n');
    expect(cssZ(css)).toEqual([
      { value: '7', line: 4 },
      { value: 'calc(var(--z-bar) + 1)', line: 5 },
      { value: 'var(--layer-top)', line: 6 },
    ]);
  });

  it('does not read a custom property that only ends in z-index as one', () => {
    expect(cssZ('a { --menu-z-index: 9; }')).toEqual([]);
  });

  it('reports a sheet with its line', () => {
    expect(where('apps/web/src/a.css', '\n\n.x { z-index: 50 }')).toEqual(['D7 apps/web/src/a.css:3']);
  });
});

describe('D7: overlays and stacking in code', () => {
  const msgs = (text: string, path = 'a.tsx'): string[] => codeFindings(path, text).map((f) => f.message);

  it('passes a menu, a dialog and a tooltip opened with the layer primitives', () => {
    const tsx = `const a = <Popover anchor={b} role="menu" />;
      const c = <Modal onClose={d} role="dialog">x</Modal>;
      const e = <Popover role={'tooltip'}>t</Popover>;
      const f = <dialog role="alertdialog" />;
      const g = <div role="listbox" />;
      const h = { zIndex: FLOW_Z.peek, other: 3 };
      const i = { zIndex: 'var(--z-bar)' };`;
    expect(msgs(tsx)).toEqual([]);
  });

  it('refuses an overlay role on any other element, even written across lines', () => {
    const tsx = `const a = (
      <div
        className="x"
        role="menu"
      >
        <span role={"dialog"} />
      </div>
    );`;
    expect(msgs(tsx)).toEqual(['<div role="menu"> is an overlay outside the top layer. Make it a <Popover> or a <Modal> (ui/layer.tsx).', '<span role="dialog"> is an overlay outside the top layer. Make it a <Popover> or a <Modal> (ui/layer.tsx).']);
  });

  it('refuses aria-modal, a literal zIndex (number, negative, string), and names the line', () => {
    const tsx = `const a = <Modal aria-modal="true" onClose={c} />;\nconst b = { zIndex: 1000 };\nconst c = { zIndex: -1 };\nconst d = { zIndex: '5' };`;
    expect(codeFindings('a.tsx', tsx).map((f) => f.where)).toEqual(['a.tsx:1', 'a.tsx:2', 'a.tsx:3', 'a.tsx:4']);
  });

  it('reads role text in comments and strings as text, and reads .ts and .jsx files', () => {
    expect(msgs(`// <div role="menu">\nconst s = '<div role="menu">';\nconst z = { zIndex: 4 };`, 'a.ts')).toHaveLength(1);
    expect(msgs('const a = <div role="tooltip" />;', 'a.jsx')).toHaveLength(1);
  });

  it('leaves other files alone', () => {
    expect(checkOverlays([{ path: 'a.md', text: 'z-index: 9; role="menu"' }])).toEqual([]);
  });
});

describe('D7 over a tree', () => {
  it('walks the UI folder: style sheets and code, skipping node_modules', () => {
    const root = mkdtempSync(join(tmpdir(), 'fb-d7-'));
    const src = join(root, 'apps', 'web', 'src');
    mkdirSync(join(src, 'ui'), { recursive: true });
    mkdirSync(join(src, 'node_modules'), { recursive: true });
    writeFileSync(join(src, 'ui', 'a.css'), '.a { z-index: 3 }');
    writeFileSync(join(src, 'b.tsx'), 'export const B = () => <div role="dialog" />;');
    writeFileSync(join(src, 'node_modules', 'c.css'), '.c { z-index: 3 }');
    writeFileSync(join(src, 'notes.md'), 'z-index: 3');
    expect(overlays(root).map((f) => f.where)).toEqual(['apps/web/src/b.tsx:1', 'apps/web/src/ui/a.css:1']);
  });

  it('gives no files for a folder not in the tree', () => {
    expect(uiFiles(mkdtempSync(join(tmpdir(), 'fb-d7-')), 'apps/web/src')).toEqual([]);
  });

  it('refuses a walk past its bounds (R5)', () => {
    const root = mkdtempSync(join(tmpdir(), 'fb-d7-'));
    mkdirSync(join(root, 'ui', 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'ui', 'x.css'), '');
    writeFileSync(join(root, 'ui', 'y.css'), '');
    expect(() => uiFiles(root, 'ui', { depth: 1, files: 10 })).toThrow(CheckFault);
    expect(() => uiFiles(root, 'ui', { depth: 8, files: 1 })).toThrow(CheckFault);
  });
});
