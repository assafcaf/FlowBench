/**
 * How the Compiler starts (rule A5): it proves the Node it runs on, reads its configuration from the
 * environment under its own prefix (it has no settings, so any `FLOWBENCH_COMPILER_*` variable is a
 * misspelling and is refused), and proves the kit its composition root passes in. It refuses to start
 * when any of these fails, naming what to fix.
 *
 * Nothing here reads `process`: the composition root passes in `process.versions.node`,
 * `process.env` and the kit (`@flowbench/kit`'s `KIT`), so this is tested on its own.
 */
import { checkRuntime, fail, issuesText, ok, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';
import { Compiler } from './compiler.js';

export const COMPILER_ENV_PREFIX = 'FLOWBENCH_COMPILER_';

/** The Compiler's settings: none. It keeps nothing and calls nothing. */
export const CompilerConfig = z.strictObject({});

/**
 * The runtime kit every harness carries: its version and its files, path → text and whether it is
 * executable. A path is relative to the harness's root.
 */
export const KitFiles = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/, 'a kit version is major.minor.patch'),
  files: z.record(
    z.string().refine((p) => p.length > 0 && !p.startsWith('/') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'), 'a kit path is relative, with no empty, "." or ".." part'),
    z.strictObject({ content: z.string(), executable: z.boolean() }),
  ),
});

export interface StartInput {
  nodeVersion: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The kit, as `@flowbench/kit` exports it; proven here. */
  kit: unknown;
  onError: (error: Error) => void;
  version: string;
}

/** Start the Compiler, or say why it cannot. */
export function openCompiler(i: StartInput): Result<Compiler> {
  const node = checkRuntime(i.nodeVersion);
  if (!node.ok) return node;
  const config = readConfig(CompilerConfig, i.env, COMPILER_ENV_PREFIX);
  if (!config.ok) return config;
  const kit = KitFiles.safeParse(i.kit);
  if (!kit.success) return fail('invalid', `The kit the Compiler was given is not a kit: ${issuesText(kit.error.issues)}. Build it again (npm run build -w @flowbench/kit).`);
  return ok(new Compiler({ kit: kit.data, onError: i.onError, version: i.version }));
}
