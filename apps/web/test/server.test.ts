import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostAllowed, staticFile } from '../server/static';

describe('the image\'s web server (server/main.ts)', () => {
  it('answers loopback names and the ones it was told, never another site\'s', () => {
    for (const h of ['localhost:5180', '127.0.0.1:5180', '[::1]:5180', 'localhost', 'web:5173']) expect(hostAllowed(h, ['web'])).toBe(true);
    for (const h of [undefined, 'evil.example:5180', 'web.evil.example', '127.0.0.1.evil.example']) expect(hostAllowed(h, ['web'])).toBe(false);
  });

  it('serves files in the built app only, the page for /', () => {
    const dist = mkdtempSync(join(tmpdir(), 'fb-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html>');
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', 'a.js'), '');
    expect(staticFile(dist, '/')).toBe(join(dist, 'index.html'));
    expect(staticFile(dist, '/?x=1#/p/a')).toBe(join(dist, 'index.html'));
    expect(staticFile(dist, '/assets/a.js')).toBe(join(dist, 'assets', 'a.js'));
    for (const bad of ['/../etc/passwd', '/%2e%2e/x', '/assets', '/nope.js', '/%E0%A4%A']) expect(staticFile(dist, bad)).toBeUndefined();
  });
});
