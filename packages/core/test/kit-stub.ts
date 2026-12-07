/** A stand-in runtime kit for core tests (the real one is @flowbench/kit, task T06). Compile
 *  copies kit files as they are, so the golden never depends on the real kit's bytes. */
import type { KitFiles } from '@flowbench/schema';

export const KIT_STUB: KitFiles = {
  version: '0.0.0-stub',
  files: {
    '.gitattributes': { content: '*.sh text eol=lf\n*.md text eol=lf\n*.json text eol=lf\n', executable: false },
    'install.sh': { content: '#!/usr/bin/env bash\nnode "$(dirname "$0")/bin/dress.mjs" dress "${1:-.}" "$@"\n', executable: true },
    'uninstall.sh': { content: '#!/usr/bin/env bash\nnode "$(dirname "$0")/bin/dress.mjs" undress "${1:-.}" "$@"\n', executable: true },
    'bin/dress.mjs': { content: '// stub dresser\n', executable: false },
    'payload/flowbench/bin/fb.sh': { content: '#!/usr/bin/env bash\necho "fb.sh stub: $*"\n', executable: true },
  },
};

export const COMPILER_VERSION = '0.1.0';

/**
 * `src` as it compiles for `targets`: where Codex runs the agents (it alone), they keep no hooks,
 * which Codex does not run in an engine run (T10, QA P15-5).
 */
export function forTargets(src: unknown, targets: readonly string[] | undefined): unknown {
  if (targets?.[0] !== 'codex') return src;
  const f = structuredClone(src) as { library: { agents: Array<{ hooks?: unknown }> } };
  for (const a of f.library.agents) delete a.hooks;
  return f;
}
