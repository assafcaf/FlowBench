/**
 * `npm run import -w @flowbench/run-import -- <app folder> [--out <dir>] [--gateway <url> --token-file <file>]`
 * (docs/cutover-spec.md §6, CONV7): finds the old runs, compiles each one's definition, converts
 * it, and either writes each imported log to `<dir>/<runId>.import.ndjson` (to read or keep) or
 * sends it to the Gateway's import route as the person the access token names.
 *
 * The Gateway takes the parts at `POST /v1/runs/import` (GW12). A Gateway without the route answers
 * `not_found`: this says so, sends nothing more, and leaves every old file where it is. A run
 * imported before is said and skipped, so the command can run again after a partial import.
 */
import type { ImportPart, ImportAnswer, Result } from '@flowbench/contracts';
import { oldRunToEvents } from './convert.js';
import type { Found } from './disk.js';
import { importParts } from './parts.js';
import { planOf, type Compile } from './plan.js';

export interface ImportDeps {
  find: (appRoot: string, repos: Readonly<Record<string, string>>) => Promise<Found>;
  compile: Compile;
  /** Writes one file (the `--out` folder is made first). */
  write: (path: string, text: string) => Promise<void>;
  mkdir: (dir: string) => Promise<void>;
  /** Signs in with the token file and answers a sender of parts. */
  gateway: (url: string, tokenFile: string) => Promise<Result<(part: ImportPart) => Promise<Result<ImportAnswer>>>>;
  say: (line: string) => void;
}

export interface ImportArgs {
  appRoot: string;
  out?: string;
  gateway?: string;
  tokenFile?: string;
}

export const USAGE = 'Usage: flowbench-import <app folder> [--out <dir>] [--gateway <url> --token-file <file>]';

/** The arguments, or why they are not usable. */
export function readArgs(argv: readonly string[]): ImportArgs | string {
  const rest = [...argv];
  let appRoot: string | undefined;
  const o: Partial<ImportArgs> = {};
  while (rest.length) {
    const a = rest.shift() as string;
    if (a === '--out' || a === '--gateway' || a === '--token-file') {
      const v = rest.shift();
      if (v === undefined || v.startsWith('--')) return `${a} needs a value. ${USAGE}`;
      if (a === '--out') o.out = v;
      else if (a === '--gateway') o.gateway = v.replace(/\/+$/, '');
      else o.tokenFile = v;
    } else if (a.startsWith('--')) return `Unknown option ${a}. ${USAGE}`;
    else if (appRoot === undefined) appRoot = a;
    else return `One app folder only. ${USAGE}`;
  }
  if (appRoot === undefined) return USAGE;
  if (o.out === undefined && o.gateway === undefined) return `Name --out <dir> to write the imported logs, or --gateway to send them. ${USAGE}`;
  if (o.gateway !== undefined && o.tokenFile === undefined) return `--gateway needs --token-file (the person's access token). ${USAGE}`;
  return { appRoot, ...o };
}

/** The command. Answers the exit code: 0 every run converted (and sent), 1 any refused, 2 bad arguments or no Gateway. */
export async function importOldRuns(argv: readonly string[], repos: Readonly<Record<string, string>>, d: ImportDeps): Promise<number> {
  const args = readArgs(argv);
  if (typeof args === 'string') {
    d.say(args);
    return 2;
  }
  const found = await d.find(args.appRoot, repos);
  for (const p of found.problems) d.say(`Not read: ${p}`);
  let send: ((part: ImportPart) => Promise<Result<ImportAnswer>>) | undefined;
  if (args.gateway !== undefined) {
    const g = await d.gateway(args.gateway, args.tokenFile as string);
    if (!g.ok) {
      d.say(`The Gateway did not sign in: ${g.error.message}`);
      return 2;
    }
    send = g.value;
  }
  if (args.out !== undefined) await d.mkdir(args.out);
  let refused = found.problems.length;
  for (const run of found.runs) {
    const events = oldRunToEvents(run, planOf(run.dir?.definition, d.compile));
    if (!events.ok) {
      refused++;
      d.say(`Refused ${run.rid}: ${events.error.message}`);
      continue;
    }
    const head = events.value[0];
    const runId = head?.type === 'RunImported' ? head.runId : run.rid;
    const lost = head?.type === 'RunImported' ? head.lost.length : 0;
    if (args.out !== undefined) await d.write(`${args.out}/${runId}.import.ndjson`, events.value.map((e) => JSON.stringify(e)).join('\n') + '\n');
    if (send !== undefined) {
      const parts = importParts(runId, events.value);
      if (!parts.ok) {
        refused++;
        d.say(`Refused ${run.rid}: ${parts.error.message}`);
        continue;
      }
      let sent = true;
      let before = false;
      for (const part of parts.value) {
        const r = await send(part);
        if (r.ok) continue;
        if (r.error.code === 'not_found') {
          d.say('This Gateway does not take imported runs (POST /v1/runs/import, gateway/1.1). Nothing more is sent; the old files are unchanged.');
          return 2;
        }
        // its id is a run already: imported by an earlier pass, so nothing is sent again
        if (r.error.code === 'conflict' && part.from === 1) {
          before = true;
          break;
        }
        refused++;
        sent = false;
        d.say(`Refused ${run.rid}: ${r.error.message}`);
        break;
      }
      if (!sent) continue;
      if (before) {
        d.say(`Already imported: ${run.rid} as ${runId}.`);
        continue;
      }
    }
    d.say(`Imported ${run.rid} as ${runId} (${String(lost)} things not carried, listed in the run).`);
  }
  d.say(`${String(found.runs.length - (refused - found.problems.length))} of ${String(found.runs.length)} old runs converted.`);
  return refused ? 1 : 0;
}
