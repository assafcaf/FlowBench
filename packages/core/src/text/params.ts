import { must } from '../fault.js';
/** `{{name}}` references in text. Port references (`{{in.x}}`, `{{out.x}}`) are not params. */
const PARAM_REF = /\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;
const PORT_REF = /\{\{\s*(in|out)\.([A-Za-z0-9_-]+)\s*\}\}/g;

/** Distinct param names used in `text`, in first-use order. */
export function paramRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PARAM_REF)) if (!out.includes(must(m[1], 'm[1]'))) out.push(must(m[1], 'm[1]'));
  return out;
}

/** Port references in script/check args: `{{in.<port>}}` and `{{out.<port>}}`. */
export function portRefs(text: string): Array<{ dir: 'in' | 'out'; port: string }> {
  return [...text.matchAll(PORT_REF)].map((m) => ({ dir: m[1] as 'in' | 'out', port: must(m[2], 'm[2]') }));
}

/** Replace `{{name}}` for every name in `values`; unknown names are left as written. */
export function substituteParams(text: string, values: Record<string, string>): string {
  return text.replace(PARAM_REF, (whole, name: string) => (Object.hasOwn(values, name) ? must(values[name], 'values[name]') : whole));
}
