/**
 * A turn's tool servers (src/servers.ts): exactly the profile's, in its order, each with its
 * `{param:…}` placeholders filled for this turn, or the turn fails naming the server and the param.
 */
import type { ServerDefs } from '@flowbench/agent-acp';
import { describe, expect, it } from 'vitest';
import { bindServers } from '../src/servers.js';

const DEFS: ServerDefs = {
  fb: {
    type: 'stdio',
    command: 'flowbench-mcp',
    args: ['--project', '{param:ref}', '--as', '{param:person}', '{param:conversation}'],
    env: { GRANT_FILE: '{param:grantFile}', FIXED: 'yes', BOTH: '{param:person}@{param:ref}' },
  },
  web: { type: 'http', url: 'https://tools.example/{param:ref}/mcp', headers: { 'x-person': '{param:person}', 'x-grant': '{param:grantFile}' } },
  plain: { type: 'stdio', command: 'plain-mcp', args: [], env: {} },
};

const ALL = { ref: 'p1', person: 'assaf', conversation: 'c1', grantFile: '/data/grants/t1' };

describe('bindServers', () => {
  it('fills every param in a local server\'s arguments and environment, and an HTTP server\'s URL and headers', () => {
    expect(bindServers(DEFS, ['fb', 'web'], ALL)).toEqual([
      { type: 'stdio', name: 'fb', command: 'flowbench-mcp', args: ['--project', 'p1', '--as', 'assaf', 'c1'], env: { GRANT_FILE: '/data/grants/t1', FIXED: 'yes', BOTH: 'assaf@p1' } },
      { type: 'http', name: 'web', url: 'https://tools.example/p1/mcp', headers: { 'x-person': 'assaf', 'x-grant': '/data/grants/t1' } },
    ]);
  });

  it('keeps the profile\'s order and binds only what it names', () => {
    expect(bindServers(DEFS, ['plain', 'web'], ALL).map((s) => s.name)).toEqual(['plain', 'web']);
    expect(bindServers(DEFS, ['web', 'plain', 'fb'], ALL).map((s) => s.name)).toEqual(['web', 'plain', 'fb']);
    expect(bindServers(DEFS, [], ALL)).toEqual([]);
  });

  it('needs no value for a param no server uses', () => {
    expect(bindServers(DEFS, ['plain'], {})).toEqual([{ type: 'stdio', name: 'plain', command: 'plain-mcp', args: [], env: {} }]);
  });

  it('fails naming the server and the param when a value is missing', () => {
    expect(() => bindServers(DEFS, ['plain', 'fb'], { person: 'assaf', conversation: 'c1', grantFile: '/g' })).toThrow('The tool server "fb" needs {param:ref}, and this conversation has no ref.');
    expect(() => bindServers(DEFS, ['fb', 'web'], { ref: 'p1', person: 'assaf', conversation: 'c1' })).toThrow('The tool server "fb" needs {param:grantFile}, and this conversation has no grantFile.');
    expect(() => bindServers(DEFS, ['web'], { ref: 'p1', grantFile: '/g' })).toThrow('The tool server "web" needs {param:person}');
  });

  it('fails naming a server the configuration does not have', () => {
    expect(() => bindServers(DEFS, ['nope'], ALL)).toThrow('The profile binds the tool server "nope", and this Assistant has none by that name.');
  });
});
