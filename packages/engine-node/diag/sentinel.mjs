// TEMPORARY diagnostic: hold the script in this process's job (libuv: kill on job close).
import { spawn } from 'node:child_process';
const [cmd, ...args] = process.argv.slice(2);
const c = spawn(cmd, args, { stdio: 'inherit', windowsHide: true });
c.on('exit', (code) => process.exit(code ?? 1));
c.on('error', (e) => { console.error(e.message); process.exit(127); });
