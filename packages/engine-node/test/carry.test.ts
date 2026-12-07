/** ADR-0059 amendment 1: carried run files are proven against the old run's log, then laid into the new run's folder. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { carriedProblems, layCarried } from '../src/index.js';
import { tmp } from './support.js';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

function folders() {
  const from = tmp('fb-carry-from-');
  const to = tmp('fb-carry-to-');
  mkdirSync(join(from, 'sub'), { recursive: true });
  writeFileSync(join(from, 'start-out.md'), 'Build it.\n');
  writeFileSync(join(from, 'sub', 'plan.md'), 'The plan.\n');
  writeFileSync(join(from, 'lint.txt'), 'ok\n');
  return { from, to };
}

describe('carried run files', () => {
  it('lays every carried file into the new folder, each as the old run recorded it', () => {
    const { from, to } = folders();
    const files = [
      { rel: 'start-out.md', by: 'Start', text: 'Build it.\n' },
      { rel: 'sub/plan.md', by: 'Grill', hash: sha('The plan.\n') },
      // the old log recorded nothing of it: it must be there, and is carried as it is
      { rel: 'lint.txt', by: 'Lint' },
    ];
    expect(carriedProblems(from, 'old', files)).toEqual([]);
    layCarried(from, to, 'old', files);
    expect(readFileSync(join(to, 'start-out.md'), 'utf8')).toBe('Build it.\n');
    expect(readFileSync(join(to, 'sub', 'plan.md'), 'utf8')).toBe('The plan.\n');
    expect(readFileSync(join(to, 'lint.txt'), 'utf8')).toBe('ok\n');
  });

  it('names a file that is gone or changed, and copies nothing', () => {
    const { from, to } = folders();
    const files = [
      { rel: 'start-out.md', by: 'Start', text: 'Build it.\n' },
      { rel: 'gone.md', by: 'Grill', hash: sha('x') },
      { rel: 'sub/plan.md', by: 'Plan agreed?', hash: sha('Another plan.\n') },
    ];
    const problems = carriedProblems(from, 'old', files);
    expect(problems).toEqual([
      "gone.md, which Grill wrote in run old, is not in that run's folder any more, so Grill cannot carry over. Untick its carry to run it again, or restart the run from scratch.",
      'sub/plan.md, which Plan agreed? wrote in run old, has changed since it wrote it, so Plan agreed? cannot carry over. Untick its carry to run it again, or restart the run from scratch.',
    ]);
    expect(() => {
      layCarried(from, to, 'old', files);
    }).toThrow(problems.join(' '));
    expect(existsSync(join(to, 'start-out.md'))).toBe(false);
  });

  it('never reads or writes outside the run folders, whatever a log says', () => {
    const { from, to } = folders();
    for (const rel of ['../x.md', '', '/etc/passwd']) {
      expect(() => carriedProblems(from, 'old', [{ rel, by: 'Start' }])).toThrow(/is not a path inside the run's folder/);
      expect(() => {
        layCarried(from, to, 'old', [{ rel, by: 'Start' }]);
      }).toThrow(/is not a path inside the run's folder/);
    }
  });
});
