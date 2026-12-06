import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEnv, planSetup, reposOf, type SetupFacts } from '../src/docker-setup.js';

const DIR = resolve('/work/FlowBench');
const facts = (env: string | undefined, o: Partial<SetupFacts> = {}): SetupFacts => ({ dir: DIR, env, shell: {}, exists: () => true, ...o });

describe('.env as compose reads it', () => {
  it('takes KEY=value lines, skipping comments and blanks, with export and one pair of quotes allowed; later lines win', () => {
    expect(parseEnv('# a comment\n\nA=1\r\nexport B="two words"\nC=\'{"x":1}\'\nD=\nnot a pair\n=no key\nA=3\nE="half\n')).toEqual({ A: '3', B: 'two words', C: '{"x":1}', D: '', E: '"half' });
  });
});

describe('what docker:up checks before the stack starts', () => {
  it('stops with what to do when there is no .env', () => {
    const plan = planSetup(facts(undefined));
    expect(plan).toEqual({ ok: false, error: expect.stringContaining('There is no .env here. Copy the example and fill it in first: cp .env.example .env') as string });
  });

  it('makes a repositories folder that is missing, as the person, so Docker does not make it as root', () => {
    expect(planSetup(facts('FLOWBENCH_REPOS_DIR=./repos\nCLAUDE_CODE_OAUTH_TOKEN=t', { exists: () => false }))).toEqual({
      ok: true,
      repos: join(DIR, 'repos'),
      makeRepos: true,
      notes: [`The repositories folder ${join(DIR, 'repos')} does not exist yet: it is made now, empty. Add repositories from the Run dialog, or put clones there.`],
      url: 'http://127.0.0.1:5180',
    });
  });

  it('reads the folder and the port as compose does: the shell wins over .env, compose.yaml\'s defaults fill the rest; absolute and Windows paths stay as written', () => {
    const plan = planSetup(facts('FLOWBENCH_REPOS_DIR=/srv/repos\nFLOWBENCH_WEB_PUBLISH=5190\nANTHROPIC_API_KEY=k', { shell: { FLOWBENCH_WEB_PUBLISH: '6000', FLOWBENCH_REPOS_DIR: '' } }));
    expect(plan).toMatchObject({ ok: true, repos: '/srv/repos', makeRepos: false, notes: [], url: 'http://127.0.0.1:6000' });
    expect(planSetup(facts('FLOWBENCH_REPOS_DIR=D:/programing/FlowBench/repos\nCLAUDE_CODE_OAUTH_TOKEN=t'))).toMatchObject({ repos: 'D:/programing/FlowBench/repos' });
    expect(planSetup(facts('CLAUDE_CODE_OAUTH_TOKEN=t'))).toMatchObject({ repos: join(DIR, 'repos'), url: 'http://127.0.0.1:5180' });
    expect(reposOf(DIR, 'FLOWBENCH_REPOS_DIR=../repos', {})).toBe(resolve(DIR, '..', 'repos'));
    expect(reposOf(DIR, 'FLOWBENCH_REPOS_DIR=C:\\work\\repos', {})).toBe('C:\\work\\repos');
  });

  it('says, without stopping, that no agent is signed in, unless the shell signs it in', () => {
    expect(planSetup(facts('FLOWBENCH_REPOS_DIR=./repos\n# CLAUDE_CODE_OAUTH_TOKEN=\n'))).toMatchObject({ ok: true, notes: [expect.stringContaining('No agent sign-in in .env (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY)') as string] });
    expect(planSetup(facts('FLOWBENCH_REPOS_DIR=./repos', { shell: { ANTHROPIC_API_KEY: 'k' } }))).toMatchObject({ notes: [] });
  });
});
