/**
 * Rule A10 (docs/engineering-standard.md, ADR-0055): a client explains a refusal from the reason
 * the server gives in its body (`ServiceError.reason`, `code`, `message`), never by guessing the
 * cause from the HTTP status. A 401 can be a refused token, an ended session, or a service under
 * another setup (finding P7-1: the web door told the person to issue a new token while the stack
 * refused for its deployment).
 *
 * What it finds: a status compared with a 4xx or 5xx number (`res.status === 401`,
 * `status !== 503`) and a `case 409:` in a switch on a status. A range test on a body that carries
 * no refusal (`>= 500` to name a broken answer `unavailable`) is not a cause and is left alone.
 *
 * Pure: the caller passes each file's path and text. Code is read by the TypeScript parser, so a
 * number in a comment or a string is not read as one.
 */
import ts from 'typescript';
import type { Finding } from './findings.js';

export interface CodeFile {
  /** Relative to the repository root. */
  path: string;
  text: string;
}

const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);

/** An HTTP error status written as a number. */
const errorStatus = (n: ts.Node): number | undefined => {
  if (!ts.isNumericLiteral(n)) return undefined;
  const v = Number(n.text);
  return v >= 400 && v <= 599 ? v : undefined;
};

/** `status`, `res.status`, `r.statusCode`: what reads as a response's status. */
const isStatus = (n: ts.Node): boolean => {
  const name = ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : undefined;
  return name === 'status' || name === 'statusCode';
};

const MESSAGE = 'explains a failure from its HTTP status. Read the cause from the answer\'s body instead: its `reason` (REASONS in @flowbench/contracts), its `code`, or show its `message`.';

/** Where one file guesses a cause from a status. */
export function statusGuesses(path: string, text: string): Finding[] {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : path.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const out: Finding[] = [];
  const at = (n: ts.Node): string => `${path}:${String(src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1)}`;
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && EQUALITY.has(n.operatorToken.kind)) {
      const status = (isStatus(n.left) ? errorStatus(n.right) : undefined) ?? (isStatus(n.right) ? errorStatus(n.left) : undefined);
      if (status !== undefined) out.push({ rule: 'A10', where: at(n), message: `compares a status with ${String(status)}: it ${MESSAGE}` });
    }
    if (ts.isSwitchStatement(n) && isStatus(n.expression)) {
      for (const c of n.caseBlock.clauses) {
        const status = ts.isCaseClause(c) ? errorStatus(c.expression) : undefined;
        if (status !== undefined) out.push({ rule: 'A10', where: at(c), message: `switches on a status at case ${String(status)}: it ${MESSAGE}` });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

export function checkReasons(files: readonly CodeFile[]): Finding[] {
  return files.flatMap((f) => statusGuesses(f.path, f.text));
}
