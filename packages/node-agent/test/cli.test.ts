/**
 * `flowbench-node enrol` end to end against a real Fleet (ADR-0065): it makes the key, enrols it,
 * pins Fleet by the fingerprint in the code, and the saved identity and pin then complete the
 * handshake. On any failure it saves no pin, and it never prints the code.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyFromPem, newKeyPem } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT } from '@flowbench/contracts';
import { LINK_START, linkStep, openStore, type RunningFleet } from '@flowbench/fleet-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DATA_ENV, USAGE, runCli, type CliDeps } from '../src/cli.js';
import { PIN_FILE, loadIdentity, readPin } from '../src/identity.js';
import { nodeStep, openLink } from '../src/link.js';
import { aFleet, codeFrom, tmp } from './support.js';

let fleet: RunningFleet & { dir: string };
beforeEach(async () => {
  fleet = await aFleet();
});
afterEach(async () => {
  await fleet.close();
});

interface Ran { code: number; out: string[]; err: string[]; asked: { url: string; init: RequestInit | undefined }[] }

async function cli(argv: string[], over: Partial<CliDeps> = {}): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const asked: Ran['asked'] = [];
  const code = await runCli(argv, {
    env: {},
    home: () => tmp(),
    fetch: (url, init) => {
      asked.push({ url: url instanceof Request ? url.url : url.toString(), init });
      return fetch(url, init);
    },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...over,
  });
  return { code, out, err, asked };
}

describe('flowbench-node enrol', () => {
  it('enrols: makes the key, pins Fleet, both files 0600, and the saved identity and pin complete the handshake', async () => {
    const dir = tmp();
    const code = await codeFrom(fleet);
    const r = await cli(['enrol', fleet.url, code, '--data-dir', dir]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const me = await loadIdentity(dir);
    expect(r.out[0]).toBe(`Enrolled as machine ${me.id}.`);
    const pin = await readPin(dir);
    expect(pin).toEqual({ url: fleet.url, fingerprint: fleet.fingerprint, fleetPublicKey: expect.any(String) as unknown, machine: me.id });
    if (process.platform !== 'win32') {
      // NTFS has no POSIX mode bits; FL10
      for (const f of ['node.key', PIN_FILE]) expect(statSync(join(dir, f)).mode & 0o777, f).toBe(0o600);
    }
    // the request named its contract
    const headers = new Headers(r.asked[0]?.init?.headers);
    expect(headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
    expect(r.asked[0]?.url).toBe(`${fleet.url}/v1/enrol`);

    // now the handshake, with what was saved and what Fleet stored
    if (pin === undefined) throw new Error('no pin');
    await fleet.close();
    const store = openStore(fleet.dir);
    const fleetKey = keyFromPem(readFileSync(join(fleet.dir, 'fleet.key'), 'utf8'));
    const deps = { key: fleetKey, machine: (id: string) => store.machine(id) };
    const opened = openLink(me, { slots: 1, harnesses: [] });
    const challenged = linkStep(LINK_START, opened.hello, deps);
    const answered = nodeStep(opened.state, challenged.send[0], me, pin);
    const welcomed = linkStep(challenged.state, answered.send[0], deps);
    const linked = nodeStep(answered.state, welcomed.send[0], me, pin);
    expect(linked.state).toEqual({ kind: 'linked', machine: me.id });
    store.close();
    fleet = await aFleet();
  });

  it('takes its data folder from FLOWBENCH_NODE_DATA, then ~/.flowbench-node', async () => {
    const fromEnv = tmp();
    expect((await cli(['enrol', fleet.url, await codeFrom(fleet)], { env: { [DATA_ENV]: fromEnv } })).code).toBe(0);
    expect(existsSync(join(fromEnv, PIN_FILE))).toBe(true);
    const home = tmp();
    expect((await cli(['enrol', `${fleet.url}/`, await codeFrom(fleet)], { home: () => home })).code).toBe(0);
    expect((await readPin(join(home, '.flowbench-node')))?.url).toBe(fleet.url);
  });

  it('saves nothing when the fingerprint in the code is not the Fleet that answers', async () => {
    const dir = tmp();
    const code = await codeFrom(fleet);
    const other = keyFromPem(newKeyPem()).id;
    // the code is valid, but names another Fleet's key: Fleet refuses it before spending it
    const r = await cli(['enrol', fleet.url, `${code.slice(0, code.lastIndexOf('.'))}.${other}`, '--data-dir', dir]);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/Fleet refused the enrolment \(403\): This enrolment code is for another Fleet/);
    expect(existsSync(join(dir, PIN_FILE))).toBe(false);
  });

  it("saves nothing when Fleet's answer is signed by a key that is not the pinned one", async () => {
    const dir = tmp();
    const code = await codeFrom(fleet);
    const impostor = keyFromPem(newKeyPem());
    const real = fleet.url;
    const lying: typeof fetch = async (url, init) => {
      const r = await fetch(url, init);
      const a = (await r.json()) as Record<string, string>;
      return new Response(JSON.stringify({ ...a, fleetPublicKey: impostor.publicKeyPem }), { status: 200 });
    };
    const r = await cli(['enrol', real, code, '--data-dir', dir], { fetch: lying });
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/does not match the fingerprint in the code/);
    expect(existsSync(join(dir, PIN_FILE))).toBe(false);
  });

  it("saves nothing when Fleet's signature is not over this enrolment's nonce, or the id is not this machine's", async () => {
    for (const [field, value, says] of [['fleetSignature', 'AAAA', /did not sign this enrolment/], ['machine', 'f'.repeat(64), /enrolled machine f+, but this machine is/]] as const) {
      const dir = tmp();
      const code = await codeFrom(fleet);
      const tamper: typeof fetch = async (url, init) => {
        const a = (await (await fetch(url, init)).json()) as Record<string, string>;
        return new Response(JSON.stringify({ ...a, [field]: value }), { status: 200 });
      };
      const r = await cli(['enrol', fleet.url, code, '--data-dir', dir], { fetch: tamper });
      expect(r.code, field).toBe(1);
      expect(r.err.join('\n')).toMatch(says);
      expect(existsSync(join(dir, PIN_FILE))).toBe(false);
    }
  });

  it("saves nothing when Fleet's answer is not one it understands, not JSON, or has a key that is not Ed25519", async () => {
    const answers: [string, RegExp][] = [
      [JSON.stringify({ machine: 'x' }), /answer is not one this node understands/],
      ['<html>', /answered 200 with something that is not JSON/],
      [JSON.stringify({ machine: 'a'.repeat(64), fleetPublicKey: 'not a key', fleetSignature: 'AAAA' }), /Fleet's key is not one FlowBench uses/],
    ];
    for (const [text, says] of answers) {
      const dir = tmp();
      const r = await cli(['enrol', fleet.url, `secret.${fleet.fingerprint}`, '--data-dir', dir], { fetch: () => Promise.resolve(new Response(text, { status: 200 })) });
      expect(r.code).toBe(1);
      expect(r.err.join('\n')).toMatch(says);
      expect(existsSync(join(dir, PIN_FILE))).toBe(false);
    }
  });

  it("says why Fleet refused, and what it could not reach", async () => {
    const used = await codeFrom(fleet);
    expect((await cli(['enrol', fleet.url, used, '--data-dir', tmp()])).code).toBe(0);
    const again = await cli(['enrol', fleet.url, used, '--data-dir', tmp()]);
    expect(again.code).toBe(1);
    expect(again.err).toEqual(['Fleet refused the enrolment (403): This enrolment code is not valid. Ask for a new one.']);
    const silent = await cli(['enrol', fleet.url, used, '--data-dir', tmp()], { fetch: () => Promise.resolve(new Response('{}', { status: 500 })) });
    expect(silent.err).toEqual(['Fleet refused the enrolment (500): no reason given']);
    const down = await cli(['enrol', 'http://127.0.0.1:1', used, '--data-dir', tmp()], { fetch: () => Promise.reject(new Error('ECONNREFUSED')) });
    expect(down.code).toBe(1);
    expect(down.err).toEqual(['Could not reach Fleet at http://127.0.0.1:1: ECONNREFUSED']);
  });

  it('refuses a malformed code or URL before any request, and before making a key', async () => {
    for (const [url, code, says] of [
      [fleet.url, 'no-fingerprint', /not in the form Fleet gives/],
      [fleet.url, `.${fleet.fingerprint}`, /not in the form Fleet gives/],
      [fleet.url, `secret.${fleet.fingerprint.toUpperCase()}`, /not in the form Fleet gives/],
      ['fleet.example', `secret.${fleet.fingerprint}`, /is not a URL/],
      ['ftp://fleet.example', `secret.${fleet.fingerprint}`, /must start with http:\/\/ or https:\/\//],
    ] as const) {
      const dir = join(tmp(), 'data');
      let asked = 0;
      const r = await cli(['enrol', url, code, '--data-dir', dir], { fetch: () => { asked += 1; return Promise.reject(new Error('never')); } });
      expect(r.code, code).toBe(1);
      expect(r.err.join('\n')).toMatch(says);
      expect(asked).toBe(0);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it('names a key file it cannot use, and enrols nothing', async () => {
    const dir = tmp();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'node.key'), 'broken');
    const r = await cli(['enrol', fleet.url, `secret.${fleet.fingerprint}`, '--data-dir', dir], { fetch: () => Promise.reject(new Error('never')) });
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/node\.key in .* is not a valid key/);
    writeFileSync(join(dir, 'file'), '');
    const r2 = await cli(['enrol', fleet.url, `secret.${fleet.fingerprint}`, '--data-dir', join(dir, 'file')], { fetch: () => Promise.reject(new Error('never')) });
    expect(r2.err.join('\n')).toMatch(/This machine's key cannot be made or read in/);
  });

  it('prints usage and exits 2 for missing arguments, an unknown command or option', async () => {
    for (const argv of [[], ['enrol'], ['enrol', fleet.url], ['enrol', 'a', 'b', 'c'], ['enrol', 'a', 'b', '--data-dir'], ['enrol', 'a', 'b', '--data-dir', ''], ['enrol', 'a', 'b', '--force']]) {
      const r = await cli(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err).toEqual([USAGE]);
      expect(r.asked).toEqual([]);
    }
  });

  it('never prints the code, whatever happens', async () => {
    const code = await codeFrom(fleet);
    const secret = code.slice(0, code.lastIndexOf('.'));
    const runs = [
      await cli(['enrol', fleet.url, code, '--data-dir', tmp()]),
      await cli(['enrol', fleet.url, code, '--data-dir', tmp()]),
      await cli(['enrol', fleet.url, code, '--data-dir', tmp()], { fetch: () => Promise.reject(new Error('down')) }),
    ];
    for (const r of runs) expect([...r.out, ...r.err].join('\n')).not.toContain(secret);
  });
});

describe('flowbench-node run', () => {
  it('exits 1 with "enrol first" when this machine has not enrolled, making nothing', async () => {
    const dir = tmp();
    const r = await cli(['run', '--data-dir', dir]);
    expect(r.code).toBe(1);
    expect(r.err).toEqual([`This machine has not enrolled with a Fleet (no ${PIN_FILE} in ${dir}): enrol first, with flowbench-node enrol <fleet-url> <code>.`]);
    expect(existsSync(join(dir, 'node.key'))).toBe(false);
    const fromEnv = tmp();
    expect((await cli(['run'], { env: { [DATA_ENV]: fromEnv } })).err[0]).toContain(fromEnv);
  });

  it('exits 1 naming a pin it cannot read, or a key that is not the enrolled one', async () => {
    const dir = tmp();
    writeFileSync(join(dir, PIN_FILE), 'not json');
    expect((await cli(['run', '--data-dir', dir])).err.join('\n')).toMatch(/fleet\.json in .* is not JSON/);
    const enrolled = tmp();
    expect((await cli(['enrol', fleet.url, await codeFrom(fleet), '--data-dir', enrolled])).code).toBe(0);
    rmSync(join(enrolled, 'node.key'));
    const r = await cli(['run', '--data-dir', enrolled]);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/not the one enrolled with Fleet/);
  });

  it('prints usage and exits 2 for a bad --slots or an unknown option', async () => {
    for (const argv of [['run', '--slots', '0'], ['run', '--slots', 'two'], ['run', '--slots', '1001'], ['run', '--slots', '1.5'], ['run', '--slots'], ['run', '--data-dir', ''], ['run', '--force', 'x'], ['run', 'extra']]) {
      const r = await cli(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err).toEqual([USAGE]);
    }
  });
});
