/** The harness as a .zip: exactly the compiled FileTree at its harness paths (the files
 *  `flowbench compile --out <dir>` writes), Unix modes kept (755 for executables, 644 else) and a
 *  fixed timestamp so the same tree always gives the same bytes. */
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { FileTree } from '@flowbench/schema';

/** 1980-01-01, the zip epoch: no clock in the bytes. */
const MTIME = new Date(1980, 0, 1, 0, 0, 0);
const S_IFREG = 0o100000;

export const modeOf = (executable: boolean) => S_IFREG | (executable ? 0o755 : 0o644);

export function zipTree(tree: FileTree): Uint8Array {
  const z: Zippable = {};
  for (const f of tree.files) z[f.path] = [strToU8(f.content), { os: 3, attrs: modeOf(f.executable) << 16, mtime: MTIME, level: 6 }];
  return zipSync(z);
}

export const zipName = (name: string, version: string) => `${name}-${version}.zip`;

/** Offer bytes to the user as a download (the browser never writes into a repo). */
export function download(bytes: Uint8Array | string, name: string, type = 'application/zip') {
  const blob = new Blob([typeof bytes === 'string' ? bytes : (bytes as Uint8Array<ArrayBuffer>)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
