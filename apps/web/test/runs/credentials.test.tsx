/**
 * ADR-0047 amendment 1: the Run dialog lists every credential the run's agents will hold, one line
 * per tool server, before the person starts it; a token that reaches all its owner can reach is marked.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CredentialList, PushRow } from '../../src/runs/LaunchRows';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>');

describe("what the run's agents act as (ADR-0047 amendment 1)", () => {
  it('draws one line per server in its words, marks a wide token, and says starting consents', () => {
    const html = decode(
      renderToStaticMarkup(
        <CredentialList
          credentials={[
            { server: 'github', usedBy: "the run's tracker", secrets: [{ name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }], limitedTo: 'acme/shop' },
            { server: 'jira', usedBy: 'a plugin of the run\'s agents', secrets: [{ name: 'JIRA_TOKEN' }] },
          ]}
        />,
      ),
    );
    expect(html).toContain("github (the run's tracker): acts as the token in GITHUB_TOKEN, on every repository its owner can reach; it is told to keep to acme/shop");
    expect(html).toContain("jira (a plugin of the run's agents): acts as the token in JIRA_TOKEN, on whatever that token can reach");
    expect([...html.matchAll(/data-credential="([a-z]+)"( class="is-wide")?/g)].map((m) => [m[1], m[2] !== undefined])).toEqual([
      ['github', true],
      ['jira', false],
    ]);
    expect(html).toContain('Starting the run lets its agents use these.');
  });

  it('draws nothing when the run holds none', () => {
    expect(renderToStaticMarkup(<CredentialList credentials={[]} />)).toBe('');
  });
});

describe('where the run can push (ADR-0048 amendment 5)', () => {
  const push = { origin: 'https://github.com/acme/shop.git', host: 'https://github.com', secrets: [{ name: 'GH_PUSH' }, { name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }] };
  const draw = (p: Parameters<typeof PushRow>[0]['push'], secret?: string) => decode(renderToStaticMarkup(<PushRow push={p} secret={secret} onPick={() => undefined} />));

  it('says it can push as the token granted, next to the credentials, and offers the machine\'s secrets with none picked', () => {
    const none = draw(push);
    expect(none).toContain("Can't push to https://github.com/acme/shop.git: no credential is granted, so a push there fails in git's own words");
    expect(none).toContain('data-push="none"');
    expect(none).toMatch(/<option value="" selected="">No credential<\/option>/);
    expect(none).toContain('the token in GH_PUSH');
    const granted = draw(push, 'GH_PUSH');
    expect(granted).toContain('Can push to https://github.com/acme/shop.git as the token in GH_PUSH');
    expect(granted).not.toContain('is-wide');
  });

  it('marks a wide token and says what it reaches (M9): the engine does not limit it', () => {
    const wide = draw(push, 'GITHUB_TOKEN');
    expect(wide).toContain('Can push to https://github.com/acme/shop.git as the token in GITHUB_TOKEN, a token that reaches every repository its owner can reach');
    expect(wide).toContain('class="is-wide"');
    expect(wide).toContain("GITHUB_TOKEN reaches every repository its owner can reach, and the run's agents can act on all of it.");
  });

  it('with no origin there is nowhere to push; an origin git asks no credential for offers none', () => {
    const none = draw(undefined);
    expect(none).toContain("Can't push: the repository has no origin, so a push has nowhere to go");
    expect(none).not.toContain('<select');
    const ssh = draw({ origin: 'git@github.com:acme/shop.git', secrets: [] });
    expect(ssh).toContain('This origin uses SSH; FlowBench pushes only over https with a granted token. Change the origin to https to grant one');
    expect(draw({ origin: '/srv/git/shop.git', secrets: [] })).toContain('Can push to /srv/git/shop.git, a folder on this machine: git asks no credential for it');
    expect(ssh).not.toContain('<select');
  });

  it('a machine with no secret to grant says where to set one', () => {
    expect(draw({ ...push, secrets: [] })).toContain('This machine holds no secret to grant. Set a token in Settings › Runs, then look again.');
  });
});
