// TEMPORARY diagnostic (never merged): how a stop races a starting bash script on Windows.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXACT_ARGS_SH } from '../src/script.js';

const BASH = process.env['FLOWBENCH_BASH'] ?? 'bash';
const STRAT = process.env['STRAT'] ?? 'taskkill';
console.log('strategy', STRAT);
const dir = mkdtempSync(join(tmpdir(), 'diag-'));
const script = join(dir, 'slow.sh');
writeFileSync(script, 'sleep 30\n');

function ps(): string {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'sleep|bash|sh.exe' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | Format-Table -AutoSize | Out-String -Width 300"], { encoding: 'utf8' });
  } catch (e) {
    return String(e);
  }
}

async function once(i: number, delay: number, mode: string): Promise<void> {
  const t0 = Date.now();
  const env: Record<string, string> = { ...(process.env as Record<string, string>), FLOWBENCH_ARGC: '0', MSYS: 'noglob' };
  const argv = STRAT === 'input' ? [BASH, [join(import.meta.dirname, 'exact-args-stop.sh'), script]] as const : STRAT === 'sentinel' ? [process.execPath, [join(import.meta.dirname, 'sentinel.mjs'), BASH, EXACT_ARGS_SH, script]] as const : [BASH, [EXACT_ARGS_SH, script]] as const;
  const p = spawn(argv[0], [...argv[1]], { cwd: dir, windowsHide: true, stdio: [STRAT === 'input' ? 'pipe' : 'ignore', 'pipe', 'pipe'], env });
  let tSpawn = -1, tExit = -1, tClose = -1, tKillEnd = -1, killCode: number | null = null, killOut = '';
  p.on('spawn', () => (tSpawn = Date.now() - t0));
  p.stdout.on('data', () => {});
  p.stderr.on('data', () => {});
  const kill = () => {
    if (STRAT === 'input') { p.stdin?.end(); killOut += '[input closed]'; return; }
    if (STRAT === 'sentinel') { p.kill(); killOut += '[sentinel killed]'; return; }
    if (mode !== 'sync' && STRAT === 'msys') {
      const listing = execFileSync(BASH, ['-c', 'ps -l'], { encoding: 'utf8' });
      const rows = listing.split('\n').slice(1).map((l) => l.trim().split(/\s+/));
      const me = rows.find((r) => r[3] === String(p.pid) || r[0] === String(p.pid));
      killOut += `[root row: ${me ? me.join(' ') : 'none'}] `;
      if (i < 3) console.log(listing);
      if (me && me[2] === me[0]) {
        try { execFileSync(BASH, ['-c', `kill -KILL -- -${me[2]}`]); killOut += '[group killed] '; } catch (e) { killOut += `[group kill failed ${String(e)}] `; }
      }
    }
    const k = spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
    k.stdout.on('data', (d: Buffer) => (killOut += d.toString()));
    k.stderr.on('data', (d: Buffer) => (killOut += d.toString()));
    k.on('close', (c) => { tKillEnd = Date.now() - t0; killCode = c; });
  };
  if (mode === 'sync') kill();
  else setTimeout(kill, delay);
  p.on('exit', () => (tExit = Date.now() - t0));
  const closed = new Promise<void>((r) => p.on('close', () => { tClose = Date.now() - t0; r(); }));
  const r = await Promise.race([closed.then(() => 'closed'), new Promise((r) => setTimeout(() => r('HUNG'), 8000))]);
  if (r === 'closed') { await new Promise((r) => setTimeout(r, 300)); const left = ps(); if (/sleep\.exe/.test(left)) console.log('LEFTOVER sleep after close:\n' + left); }
  console.log(`#${i} mode=${mode} delay=${delay} spawn=${tSpawn} exit=${tExit} close=${tClose} killEnd=${tKillEnd} killCode=${killCode} ${r} | ${killOut.replace(/\s+/g, ' ').trim()}`);
  if (r === 'HUNG') {
    console.log(ps());
    p.stdout.destroy(); p.stderr.destroy();
    try { execFileSync('taskkill', ['/F', '/IM', 'sleep.exe']); } catch { /* none */ }
  }
}

{
  const q = join(dir, 'quick.sh'); writeFileSync(q, 'echo hi; echo err >&2; exit 3\n');
  const c = spawn(BASH, [join(import.meta.dirname, 'exact-args-stop.sh'), q], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: { ...(process.env as Record<string, string>) } });
  let o = ''; c.stdout.on('data', (d: Buffer) => (o += d)); c.stderr.on('data', (d: Buffer) => (o += d));
  const t = Date.now();
  await new Promise<void>((r) => c.on('close', (code) => { console.log(`QUICK code=${code} out=${JSON.stringify(o)} ms=${Date.now() - t}`); r(); }));
}
for (let i = 0; i < 45; i++) {
  const mode = i % 3 === 0 ? 'sync' : 'delay';
  await once(i, mode === 'sync' ? 0 : (i * 37) % 900, mode);
}
console.log('final processes:\n' + ps());
