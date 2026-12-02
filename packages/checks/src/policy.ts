/**
 * The architecture policy (`architecture.json` at the repository root): which packages are under the
 * engineering standard, what each may depend on, and the known dependency cycles in older code
 * that are recorded so they can only shrink. The file is proven here before any check reads it.
 */
import { z } from 'zod';

const PackageName = z.string().regex(/^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/, 'a package name');
const Builtin = z.string().regex(/^node:[a-z_]+(\/[a-z_]+)?$/, 'a Node built-in with the node: prefix');

/** What one kind of file in a package may import. */
const Allowed = z.strictObject({
  packages: z.array(PackageName),
  builtins: z.array(Builtin),
});

/** One package under the standard. */
const StandardPackage = z.strictObject({
  /** The package's name, as in its package.json. */
  name: PackageName,
  /** One line: why the package exists and what it must never do. */
  role: z.string().min(1),
  /** What its shipped code (`src/`) may import. Its package.json `dependencies` are exactly these packages. */
  src: Allowed,
  /** What its tests and tool configs may import, besides what `src` may. */
  tooling: Allowed,
});

export const Policy = z.strictObject({
  $comment: z.string().optional(),
  /** Package directory (relative to the root) → its policy. */
  standard: z.record(z.string().regex(/^packages\/[a-z0-9-]+$/), StandardPackage),
  /** Tooling packages any standard package's tests may use: they come from the root devDependencies. */
  rootTooling: z.array(PackageName),
  /** Cycles among older workspace packages, each as its sorted member names. A new cycle fails; a listed one that is gone must be removed. */
  legacyCycles: z.array(z.array(PackageName).min(1)),
});
export type Policy = z.infer<typeof Policy>;
export type StandardPackage = z.infer<typeof StandardPackage>;
