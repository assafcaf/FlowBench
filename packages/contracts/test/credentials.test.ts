import { describe, expect, it } from 'vitest';
import { REPOSITORY_SLOT, TOKEN_SHAPES, credentialWords, credentialsOf, factsOfServer, machineGaps, tokenReach, usesRepository, type MachineDemand, type MachineReadiness, type PlanServer } from '../src/index.js';

/** ADR-0047 amendment 1: what a run's agents act as, the run's repository, and how far a token reaches. */
const at = '2026-12-07T10:00:00.000Z';
const github: PlanServer = { transport: 'stdio', command: 'github-mcp-server', args: ['stdio', '--repository', `\${${REPOSITORY_SLOT}}`], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}' } };
const jira: PlanServer = { transport: 'http', url: 'https://jira.example/mcp', headers: { authorization: 'Bearer ${JIRA_TOKEN}' } };
const demand: MachineDemand = {
  harnesses: ['claude'],
  servers: [
    { server: 'github', usedBy: "the run's tracker", transport: 'stdio', harnesses: ['claude'], secrets: ['GITHUB_TOKEN'], program: 'github-mcp-server' },
    { server: 'jira', usedBy: 'plugin "jira" of agent "coder"', transport: 'http', harnesses: ['claude'], secrets: ['JIRA_TOKEN'] },
    { server: 'docs', usedBy: 'plugin "docs" of agent "coder"', transport: 'http', harnesses: ['claude'], secrets: [] },
  ],
};
const ready = (secrets: MachineReadiness['secrets']): MachineReadiness => ({ harnesses: [], secrets, programs: [], servers: [], checkedAt: at });
// shaped like a classic token, never a real one
const CLASSIC = `ghp_${'a'.repeat(36)}`;

describe('the run repository slot (ADR-0047 amendment 1)', () => {
  it('is filled by the engine, so it is never a secret the machine is asked for', () => {
    expect(factsOfServer('github', github).secrets).toEqual(['GITHUB_TOKEN']);
    expect(usesRepository(github)).toBe(true);
    expect(usesRepository(jira)).toBe(false);
  });
});

describe('the credentials a run holds (ADR-0047 amendment 1 item 1)', () => {
  it('lists each server that acts as a token, with what the token reaches and the repository it keeps to', () => {
    const creds = credentialsOf(demand, ready([{ name: 'GITHUB_TOKEN', present: true, from: 'setup', reach: 'every repository its owner can reach' }, { name: 'JIRA_TOKEN', present: true, from: 'environment' }]), new Map<string, PlanServer>([['github', github], ['jira', jira]]), 'acme/shop');
    expect(creds).toEqual([
      { server: 'github', usedBy: "the run's tracker", secrets: [{ name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }], limitedTo: 'acme/shop' },
      { server: 'jira', usedBy: 'plugin "jira" of agent "coder"', secrets: [{ name: 'JIRA_TOKEN' }] },
    ]);
    expect(creds.map(credentialWords)).toEqual([
      "github (the run's tracker): acts as the token in GITHUB_TOKEN, on every repository its owner can reach; it is told to keep to acme/shop",
      'jira (plugin "jira" of agent "coder"): acts as the token in JIRA_TOKEN, on whatever that token can reach',
    ]);
  });

  it('names no repository it was not given', () => {
    const [first] = credentialsOf(demand, ready([]), new Map<string, PlanServer>([['github', github]]));
    expect(first).toEqual({ server: 'github', usedBy: "the run's tracker", secrets: [{ name: 'GITHUB_TOKEN' }] });
    expect(credentialWords({ server: 's', usedBy: 'u', secrets: [{ name: 'A' }, { name: 'B' }] })).toBe('s (u): acts as the tokens in A and B, on whatever those tokens can reach');
  });
});

describe('how far a token reaches, from its shape (ADR-0047 amendment 1 item 3)', () => {
  it('reads reach from the one table, and says nothing for a shape that does not tell', () => {
    expect(tokenReach(CLASSIC)).toBe('every repository its owner can reach');
    expect(tokenReach(`github_pat_${'b'.repeat(40)}`)).toBeUndefined();
    expect(tokenReach('plain-value')).toBeUndefined();
    // every row is data: a pattern and what it is
    for (const row of TOKEN_SHAPES) expect(row.what.length).toBeGreaterThan(0);
  });

  it('warns once per token that reaches all its owner can reach, never refuses', () => {
    const gaps = machineGaps({ ...demand, harnesses: [] }, ready([{ name: 'GITHUB_TOKEN', present: true, from: 'setup', reach: 'every repository its owner can reach' }, { name: 'JIRA_TOKEN', present: true, from: 'setup' }]));
    expect(gaps).toEqual([
      {
        level: 'warning',
        kind: 'secret-reach',
        server: 'github',
        secret: 'GITHUB_TOKEN',
        message: 'GITHUB_TOKEN, which the tool server "github" (the run\'s tracker) acts as, is a token that reaches every repository its owner can reach, and the run\'s agents can act on all of it. Set a fine-grained token limited to the repositories runs need in Settings › Runs.',
      },
    ]);
  });
});
