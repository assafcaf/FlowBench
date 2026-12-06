/**
 * Rule D7 (docs/engineering-standard.md, ADR-0053): an overlay opens in the browser's top layer,
 * and what stays in the page is ordered by the --z-* token scale.
 *
 * - A `z-index` in CSS is a `var(--z-…)` token, or no stacking (`auto`, `0`, a CSS-wide keyword).
 * - A `zIndex` in code is not a literal: a number or a string written there is a z-index too. A
 *   named constant (React Flow's own order, `FLOW_Z`) is the place that says why.
 * - An element that is a menu, a dialog or a tooltip (`role="menu" | "dialog" | "alertdialog" |
 *   "tooltip"`) is a `<Popover>`, a `<Modal>` or a `<dialog>` (the app's ui/layer.tsx), and no element
 *   sets `aria-modal` (a modal `<dialog>` is modal to assistive tech already).
 *
 * Pure: the caller passes each file's path and text. Code is read by the TypeScript parser, so a
 * role written across lines, or inside a comment or a string, is read as what it is.
 */
import ts from 'typescript';
import type { Finding } from './findings.js';

/** The tags that open in the top layer: the app's two primitives and the element under one of them. */
export const LAYER_TAGS: readonly string[] = ['Popover', 'Modal', 'dialog'];
/** The roles that make an element an overlay. */
export const OVERLAY_ROLES: readonly string[] = ['menu', 'dialog', 'alertdialog', 'tooltip'];

const Z_OK = /^(?:var\(--z-[a-z0-9-]+\)|auto|0|inherit|initial|unset|revert|revert-layer)$/;

export interface UiFile {
  /** Relative to the repository root. */
  path: string;
  text: string;
}

/** Every `z-index` declaration of a style sheet that is not a token: the value and its line. */
export function cssZ(text: string): { value: string; line: number }[] {
  // comments are blanked, keeping their line breaks, so line numbers stay true
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out: { value: string; line: number }[] = [];
  for (const m of clean.matchAll(/(?<![\w-])z-index\s*:\s*([^;{}]+)/g)) {
    const value = (m[1] ?? '').replace(/\s*!important\s*$/, '').trim();
    if (!Z_OK.test(value)) out.push({ value, line: clean.slice(0, m.index).split('\n').length });
  }
  return out;
}

const roleOf = (a: ts.JsxAttributes): string | undefined => {
  for (const p of a.properties) {
    if (!ts.isJsxAttribute(p) || p.name.getText() !== 'role') continue;
    const v = p.initializer;
    if (v && ts.isStringLiteral(v)) return v.text;
    if (v && ts.isJsxExpression(v) && v.expression && ts.isStringLiteralLike(v.expression)) return v.expression.text;
  }
  return undefined;
};

/** What a code file breaks: literal `zIndex` values, overlay roles outside the layer tags, `aria-modal`. */
export function codeFindings(path: string, text: string): Finding[] {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : path.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const out: Finding[] = [];
  const at = (n: ts.Node): string => `${path}:${String(src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1)}`;
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && n.name.getText(src) === 'zIndex') {
      const v = n.initializer;
      const literal = ts.isNumericLiteral(v) || ts.isStringLiteralLike(v) || (ts.isPrefixUnaryExpression(v) && ts.isNumericLiteral(v.operand));
      if (literal && !Z_OK.test(ts.isStringLiteralLike(v) ? v.text : v.getText(src))) out.push({ rule: 'D7', where: at(n), message: `sets zIndex to ${v.getText(src)}. Open an overlay with ui/layer.tsx; order what stays in the page with a --z-* token, or name the number in a constant that says why.` });
    }
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(src);
      const role = roleOf(n.attributes);
      if (role !== undefined && OVERLAY_ROLES.includes(role) && !LAYER_TAGS.includes(tag)) out.push({ rule: 'D7', where: at(n), message: `<${tag} role="${role}"> is an overlay outside the top layer. Make it a <Popover> or a <Modal> (ui/layer.tsx).` });
      for (const p of n.attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText(src) === 'aria-modal') out.push({ rule: 'D7', where: at(n), message: `<${tag}> sets aria-modal. A dialog is a <Modal> (ui/layer.tsx): a modal <dialog> says so itself.` });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

/** D7 over the UI's files: style sheets and code. */
export function checkOverlays(files: readonly UiFile[]): Finding[] {
  const out: Finding[] = [];
  for (const f of files) {
    if (f.path.endsWith('.css')) {
      for (const z of cssZ(f.text)) out.push({ rule: 'D7', where: `${f.path}:${String(z.line)}`, message: `sets z-index to ${z.value}. Open an overlay with ui/layer.tsx (it needs none); order what stays in the page with a --z-* token from ui/tokens.css.` });
    } else if (/\.[jt]sx?$/.test(f.path)) out.push(...codeFindings(f.path, f.text));
  }
  return out;
}
