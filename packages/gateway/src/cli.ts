/**
 * `flowbench-gateway token create|revoke <person>`: the composition root of the token command.
 * It reads only `FLOWBENCH_GATEWAY_DATA_DIR`, opens the Gateway's database there, and prints.
 * Exit codes: 0 done, 64 (EX_USAGE) a wrong command, 78 (EX_CONFIG) no data folder.
 */
import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { DATABASE_FILE } from './server.js';
import { GatewayStore } from './store.js';
import { tokenCommand } from './tokens.js';

const dir = process.env['FLOWBENCH_GATEWAY_DATA_DIR'];
if (dir === undefined || !isAbsolute(dir)) {
  process.stderr.write('Set FLOWBENCH_GATEWAY_DATA_DIR to the Gateway\'s data folder (an absolute path).\n');
  process.exit(78);
}
const store = new GatewayStore(join(dir, DATABASE_FILE));
const r = tokenCommand(process.argv.slice(2), store, () => randomBytes(32).toString('base64url'), Date.now());
store.close();
if (r.ok) process.stdout.write(`${r.value}\n`);
else process.stderr.write(`${r.error.message}\n`);
process.exit(r.ok ? 0 : 64);
