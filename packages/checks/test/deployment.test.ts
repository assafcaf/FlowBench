import { describe, expect, it } from 'vitest';
import { checkDeployment, composeVersion, DEPLOYMENT_SHAPE, deploymentVersion, type DeploymentInput } from '../src/deployment.js';

const src = (n: number): string => `/** … */\nexport const DEPLOYMENT_VERSION = ${String(n)};\n`;
const compose = (n: number): string => `name: flowbench\nx-deployment: &deployment "${String(n)}"\nservices: {}\n`;
const input = (o: Partial<DeploymentInput> & { now?: number; main?: number; composeNow?: string; composeMain?: string }): DeploymentInput => ({
  source: src(o.now ?? 1),
  baseSource: o.main === undefined ? { absent: true } : { text: src(o.main) },
  compose: o.composeNow ?? compose(o.now ?? 1),
  files: [{ path: 'compose.yaml', now: o.composeNow ?? compose(o.now ?? 1), base: { text: o.composeMain ?? compose(o.main ?? 1) } }],
  ...o,
});

describe('the deployment shape is versioned (A9, ADR-0055 item 5)', () => {
  it('reads the version and which files are the shape', () => {
    expect(deploymentVersion(src(4))).toBe(4);
    expect(deploymentVersion('const x = 1;')).toBeUndefined();
    expect(composeVersion(compose(4))).toBe(4);
    expect(['compose.yaml', 'compose.dev.yaml', '.env.example', '.env.app.example', '.env', 'Dockerfile'].filter(DEPLOYMENT_SHAPE)).toEqual(['compose.yaml', 'compose.dev.yaml', '.env.example', '.env.app.example']);
  });

  it('a new version, an unchanged setup and a change with a bump are clean', () => {
    expect(checkDeployment(input({ now: 1 }))).toEqual([]);
    expect(checkDeployment(input({ now: 2, main: 2 }))).toEqual([]);
    expect(checkDeployment(input({ now: 3, main: 2, composeMain: `${compose(2)}# old\n` }))).toEqual([]);
  });

  it('a change without a bump, a version that goes back, compose out of step and an unreadable main are findings', () => {
    expect(checkDeployment(input({ now: 2, main: 2, composeMain: `${compose(2)}# old\n` }))).toEqual([
      { rule: 'A9', where: 'packages/service-node/src/deployment.ts', message: expect.stringContaining('compose.yaml changed since main, but DEPLOYMENT_VERSION is still 2. Bump it to 3') as string },
    ]);
    expect(checkDeployment(input({ now: 1, main: 2 }))[0]?.message).toContain('goes back from deployment 2');
    expect(checkDeployment(input({ now: 2, main: 2, composeNow: compose(1), files: [] }))).toEqual([{ rule: 'A9', where: 'compose.yaml', message: 'sets up deployment 1, but DEPLOYMENT_VERSION is 2. Make x-deployment "2".' }]);
    expect(checkDeployment(input({ baseSource: { unreadable: 'no main' } }))).toEqual([{ rule: 'A9', where: 'packages/service-node/src/deployment.ts', message: 'no main' }]);
    expect(checkDeployment(input({ source: 'nothing' }))[0]?.message).toContain('names no DEPLOYMENT_VERSION');
    // a new deployment-shape file counts as a change
    expect(checkDeployment(input({ now: 2, main: 2, files: [{ path: '.env.new.example', now: 'X=1', base: { absent: true } }] }))[0]?.message).toContain('.env.new.example changed since main');
  });
});
