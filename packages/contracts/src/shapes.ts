/**
 * The shape of every contract, as data (ADR-0055). `check:standard contracts` keeps
 * `packages/contracts/shapes.json` equal to `contractShapes()` and compares it with main's: a
 * change that is not additive must bump the contract's major, an additive one its minor.
 *
 * Each file of this package is listed once, with the version it speaks. A file with no version of
 * its own (the envelope, the run plan…) is shared: its shapes are carried inside the versioned
 * contracts that use them, and are compared there.
 */
import { z } from 'zod';
import * as assistantApi from './assistant-api.js';
import * as compiler from './compiler.js';
import * as engine from './engine.js';
import * as engineApi from './engine-api.js';
import * as envelope from './envelope.js';
import * as fleetApi from './fleet-api.js';
import * as gatewayApi from './gateway-api.js';
import * as importApi from './import-api.js';
import * as imported from './imported.js';
import * as library from './library.js';
import * as live from './live.js';
import * as machine from './machine.js';
import * as nodeLink from './node-link.js';
import * as registry from './registry.js';
import * as runplan from './runplan.js';
import * as service from './service.js';
import * as worker from './worker.js';

/** One file of contracts: the version it speaks (none when it is shared) and what it exports. */
export interface ContractFile {
  file: string;
  version: string | null;
  exports: Readonly<Record<string, unknown>>;
}

/** Every file of this package that defines shapes. `check:standard contracts` refuses a file left out. */
export const CONTRACT_FILES: readonly ContractFile[] = [
  { file: 'assistant-api.ts', version: assistantApi.ASSISTANT_CONTRACT, exports: assistantApi },
  { file: 'compiler.ts', version: compiler.COMPILER_CONTRACT, exports: compiler },
  { file: 'engine.ts', version: engine.ENGINE_CONTRACT, exports: engine },
  { file: 'engine-api.ts', version: engineApi.ENGINE_API_CONTRACT, exports: engineApi },
  { file: 'envelope.ts', version: null, exports: envelope },
  { file: 'fleet-api.ts', version: fleetApi.FLEET_API_CONTRACT, exports: fleetApi },
  { file: 'gateway-api.ts', version: gatewayApi.GATEWAY_CONTRACT, exports: gatewayApi },
  // engine-api/1.1 (ES27): the engine's import route
  { file: 'import-api.ts', version: engineApi.ENGINE_API_CONTRACT, exports: importApi },
  { file: 'imported.ts', version: imported.IMPORT_CONTRACT, exports: imported },
  { file: 'library.ts', version: library.LIBRARY_CONTRACT, exports: library },
  // the Gateway's live stream (ADR-0050) is part of gateway-api
  { file: 'live.ts', version: gatewayApi.GATEWAY_CONTRACT, exports: live },
  // engine-api/1.8 (ADR-0046): the engine's readiness and setup routes
  { file: 'machine.ts', version: engineApi.ENGINE_API_CONTRACT, exports: machine },
  { file: 'node-link.ts', version: nodeLink.NODE_LINK_CONTRACT, exports: nodeLink },
  { file: 'registry.ts', version: registry.REGISTRY_CONTRACT, exports: registry },
  { file: 'runplan.ts', version: null, exports: runplan },
  { file: 'service.ts', version: null, exports: service },
  { file: 'worker.ts', version: worker.WORKER_CONTRACT, exports: worker },
];

/** The files of this package that define no shapes: the index, the tools that read shapes, plain rules. */
export const NOT_CONTRACT_FILES: readonly string[] = ['index.ts', 'readers.ts', 'repo-name.ts', 'shapes.ts', 'sse.ts', 'versions.gen.d.ts', 'versions.gen.ts'];

/** A JSON value: what a shape is written as. */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** One contract's shapes: each exported schema as JSON Schema (as it is sent, so a default makes a field optional). */
export interface ContractShape {
  version: string | null;
  schemas: Record<string, Json>;
}

/** Every contract's shapes, keyed by file, in a stable order. */
export function contractShapes(): Record<string, ContractShape> {
  const out: Record<string, ContractShape> = {};
  for (const c of CONTRACT_FILES) {
    const schemas: Record<string, Json> = {};
    for (const name of Object.keys(c.exports).sort()) {
      const v = c.exports[name];
      if (v instanceof z.ZodType) schemas[name] = asJson(z.toJSONSchema(v, { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' }));
    }
    out[c.file] = { version: c.version, schemas };
  }
  return out;
}

/** A JSON Schema as plain JSON, with keys sorted, so two runs write the same file. */
function asJson(v: unknown): Json {
  if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(asJson);
  if (typeof v === 'object') {
    const o: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) if (x !== undefined) o[k] = asJson(x);
    return o;
  }
  throw new Error(`A contract shape holds a ${typeof v}, which JSON cannot carry.`);
}
