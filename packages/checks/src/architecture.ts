/**
 * Architecture rules A2 and A3 (docs/engineering-standard.md), checked from what the tree holds:
 *
 * - A standard package declares exactly the dependencies its policy allows, and imports nothing else.
 * - Its shipped code imports only what `src` allows; its tests and configs also what `tooling` allows.
 * - A relative import never leaves the package, and shipped code never imports a test.
 * - Built-ins are named with the `node:` prefix, and only the allowed ones are used.
 * - No dependency cycle among workspace packages, except the recorded legacy ones, which may only shrink.
 *
 * Everything here is pure: the caller reads the files (see `tree.ts`) and passes them in.
 */
import { builtinModules } from 'node:module';
import { posix } from 'node:path';
import type { Finding } from './findings.js';
import type { Policy, StandardPackage } from './policy.js';

/** The parts of a package.json the checks read. */
export interface Manifest {
  name: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
}

/** A source file of a package: its path relative to the package directory, and what it imports. */
export interface SourceFile {
  path: string;
  imports: readonly string[];
}

export type Specifier = { kind: 'relative'; path: string } | { kind: 'builtin'; name: string; prefixed: boolean } | { kind: 'package'; name: string };

const BUILTINS = new Set(builtinModules);

/** What a module specifier names: a relative file, a Node built-in, or a package (its name without a subpath). */
export function classify(spec: string): Specifier {
  if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') return { kind: 'relative', path: spec };
  if (spec.startsWith('node:')) return { kind: 'builtin', name: spec, prefixed: true };
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? spec);
  if (BUILTINS.has(name) || BUILTINS.has(spec)) return { kind: 'builtin', name: `node:${spec}`, prefixed: false };
  return { kind: 'package', name };
}

/** Shipped code is what lives under `src/`. Everything else in the package is tests and tool configs. */
export function isShipped(path: string): boolean {
  return path.startsWith('src/');
}

/** Check one standard package against its policy. `dir` is its directory relative to the root. */
export function checkPackage(dir: string, policy: StandardPackage, manifest: Manifest, files: readonly SourceFile[], rootTooling: readonly string[]): Finding[] {
  const out: Finding[] = [];
  const at = (path: string): string => `${dir}/${path}`;

  if (manifest.name !== policy.name) out.push({ rule: 'A2', where: `${dir}/package.json`, message: `is named "${manifest.name}", but architecture.json calls it "${policy.name}".` });

  const declared = Object.keys(manifest.dependencies).sort();
  const allowed = [...policy.src.packages].sort();
  for (const d of declared) if (!allowed.includes(d)) out.push({ rule: 'A2', where: `${dir}/package.json`, message: `depends on ${d}, which architecture.json does not allow. Remove it, or change the policy in a reviewed change.` });
  for (const a of allowed) if (!declared.includes(a)) out.push({ rule: 'A2', where: `${dir}/package.json`, message: `does not declare ${a}, which its policy lists. Declare it, or remove it from architecture.json.` });
  for (const [field, deps] of [
    ['devDependencies', manifest.devDependencies],
    ['peerDependencies', manifest.peerDependencies],
    ['optionalDependencies', manifest.optionalDependencies],
  ] as const) {
    for (const d of Object.keys(deps)) out.push({ rule: 'A2', where: `${dir}/package.json`, message: `has ${d} in ${field}. A standard package declares only dependencies; test tools come from the root.` });
  }

  const used = new Set<string>();
  for (const f of files) {
    const shipped = isShipped(f.path);
    const pkgs = shipped ? policy.src.packages : [...policy.src.packages, ...policy.tooling.packages];
    const builtins = shipped ? policy.src.builtins : [...policy.src.builtins, ...policy.tooling.builtins];
    for (const spec of f.imports) {
      const s = classify(spec);
      switch (s.kind) {
        case 'relative': {
          const target = posix.normalize(posix.join(posix.dirname(f.path), s.path));
          if (target === '..' || target.startsWith('../')) out.push({ rule: 'A3', where: at(f.path), message: `imports "${spec}", which is outside its package. Use the other package's public entry, through a contract.` });
          else if (shipped && !isShipped(target)) out.push({ rule: 'A3', where: at(f.path), message: `imports "${spec}". Shipped code never imports tests or tool configs.` });
          break;
        }
        case 'builtin':
          if (!s.prefixed) out.push({ rule: 'A3', where: at(f.path), message: `imports "${spec}". Name a Node built-in with its prefix: "${s.name}".` });
          else if (!builtins.includes(s.name)) out.push({ rule: 'A3', where: at(f.path), message: `imports ${s.name}, which architecture.json does not allow ${shipped ? 'in shipped code' : 'here'}.` });
          break;
        case 'package':
          if (shipped) used.add(s.name);
          if (!pkgs.includes(s.name)) out.push({ rule: 'A3', where: at(f.path), message: `imports ${s.name}, which architecture.json does not allow ${shipped ? 'in shipped code' : 'here'}.` });
          else if (!shipped && policy.tooling.packages.includes(s.name) && !policy.src.packages.includes(s.name) && !rootTooling.includes(s.name)) out.push({ rule: 'A3', where: at(f.path), message: `imports ${s.name}, which no root devDependency provides. Add it to the root and to rootTooling.` });
          break;
      }
    }
  }
  for (const d of declared) if (allowed.includes(d) && !used.has(d)) out.push({ rule: 'A2', where: `${dir}/package.json`, message: `declares ${d}, but no shipped code imports it. Remove the dependency and its policy entry.` });
  return out;
}

/**
 * Strongly connected components of size above one, or a package that depends on itself: the
 * dependency cycles. Iterative Tarjan, so a deep graph can't overflow the stack.
 */
export function findCycles(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const num = (m: Map<string, number>, k: string): number => m.get(k) ?? Number.POSITIVE_INFINITY;

  for (const root of [...graph.keys()].sort()) {
    if (index.has(root)) continue;
    const work: { node: string; edge: number }[] = [{ node: root, edge: 0 }];
    index.set(root, next);
    low.set(root, next);
    next += 1;
    stack.push(root);
    onStack.add(root);
    for (let frame = work.at(-1); frame !== undefined; frame = work.at(-1)) {
      const edges = graph.get(frame.node) ?? [];
      const to = edges[frame.edge];
      if (to !== undefined) {
        frame.edge += 1;
        if (!graph.has(to)) continue;
        if (!index.has(to)) {
          index.set(to, next);
          low.set(to, next);
          next += 1;
          stack.push(to);
          onStack.add(to);
          work.push({ node: to, edge: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.node, Math.min(num(low, frame.node), num(index, to)));
        }
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent !== undefined) low.set(parent.node, Math.min(num(low, parent.node), num(low, frame.node)));
      if (num(low, frame.node) === num(index, frame.node)) {
        const comp: string[] = [];
        for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
          onStack.delete(top);
          comp.push(top);
          if (top === frame.node) break;
        }
        const selfLoop = comp.length === 1 && edges.includes(frame.node);
        if (comp.length > 1 || selfLoop) cycles.push(comp.sort());
      }
    }
  }
  return cycles.sort((a, b) => a.join().localeCompare(b.join()));
}

/** A1/A2: cycles among workspace packages. A cycle through a standard package always fails; a legacy one must be recorded, and a recorded one that is gone must be removed. */
export function checkCycles(graph: ReadonlyMap<string, readonly string[]>, policy: Policy): Finding[] {
  const out: Finding[] = [];
  const standard = new Set(Object.values(policy.standard).map((p) => p.name));
  const known = new Set(policy.legacyCycles.map((c) => [...c].sort().join(' ')));
  const found = new Set<string>();
  for (const cycle of findCycles(graph)) {
    const key = cycle.join(' ');
    found.add(key);
    if (cycle.some((n) => standard.has(n))) out.push({ rule: 'A2', where: 'package.json', message: `The packages ${cycle.join(', ')} depend on each other in a cycle, and a standard package is in it. Break the cycle.` });
    else if (!known.has(key)) out.push({ rule: 'A2', where: 'package.json', message: `The packages ${cycle.join(', ')} depend on each other in a new cycle. Break it; a cycle is never added to legacyCycles.` });
  }
  for (const key of known) if (!found.has(key)) out.push({ rule: 'A2', where: 'architecture.json', message: `The legacy cycle ${key.split(' ').join(', ')} is gone. Remove it from legacyCycles so it can't come back.` });
  return out;
}

/** The workspace graph: each package's name → the workspace packages it depends on, in any field. */
export function workspaceGraph(manifests: readonly Manifest[]): Map<string, string[]> {
  const names = new Set(manifests.map((m) => m.name));
  const graph = new Map<string, string[]>();
  for (const m of manifests) {
    const deps = [m.dependencies, m.devDependencies, m.peerDependencies, m.optionalDependencies].flatMap((d) => Object.keys(d));
    graph.set(m.name, [...new Set(deps.filter((d) => names.has(d)))].sort());
  }
  return graph;
}
