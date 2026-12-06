import { describe, expect, it } from 'vitest';
import { checkReasons, statusGuesses } from '../src/reasons.js';

describe('a refusal is explained from its reason, never its status (A10, ADR-0055)', () => {
  it('finds a status compared with an error number, either way round and in a switch', () => {
    const code = [
      "if (res.status === 401) throw new Error('Issue a new token.');",
      'if (503 !== r.statusCode) return;',
      'if (status == 409) say();',
      'switch (up.status) {',
      '  case 404:',
      '    break;',
      '  case 200:',
      '    break;',
      '}',
    ].join('\n');
    expect(statusGuesses('packages/x/src/a.ts', code).map((f) => [f.rule, f.where, f.message.split(':')[0]])).toEqual([
      ['A10', 'packages/x/src/a.ts:1', 'compares a status with 401'],
      ['A10', 'packages/x/src/a.ts:2', 'compares a status with 503'],
      ['A10', 'packages/x/src/a.ts:3', 'compares a status with 409'],
      ['A10', 'packages/x/src/a.ts:5', 'switches on a status at case 404'],
    ]);
  });

  it('leaves alone what is not a cause guessed from a status', () => {
    const code = [
      "// res.status === 401 in a comment is not code; nor is 'status === 401' in a string",
      "const s = 'status === 401';",
      "const code = res.status >= 500 ? 'unavailable' : 'invalid';",
      'if (res.status === 200) ok();',
      'if (res.ok && count === 401) more();',
      'switch (kind) { case 404: break; }',
      'send(res, 401, error);',
    ].join('\n');
    expect(checkReasons([{ path: 'apps/web/src/b.tsx', text: code }])).toEqual([]);
  });
});
