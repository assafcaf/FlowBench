/**
 * ADR-0047 amendment 1: the Run dialog lists every credential the run's agents will hold, one line
 * per tool server, before the person starts it; a token that reaches all its owner can reach is marked.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CredentialList } from '../../src/runs/LaunchRows';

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
