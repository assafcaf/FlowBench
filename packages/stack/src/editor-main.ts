/**
 * `editor-main <file> [folder...]`: writes the editor profile's instructions (editor.ts: how to work
 * beside the person, then the authoring skill) to `<file>`, naming the folders the editor reads
 * without asking. The Assistant's container runs it before the Assistant starts (compose.yaml), as
 * `startApp` does in its own process. Exit codes: 0 written, 78 (`EX_CONFIG`) no absolute file, 70
 * (`EX_SOFTWARE`) it cannot be written.
 */
import { writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropFirst } from '@flowbench/service-node';
import { editorInstructions } from './editor.js';

/** This repository: packages/stack/src → its root. */
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const [file, ...folders] = process.argv.slice(2);
if (!dropFirst('editor instructions job')) {
  // could not become the user it was named (FLOWBENCH_RUN_AS): said, exit 78
} else if (file === undefined || !isAbsolute(file)) {
  process.stderr.write('Name the file for the editor\'s instructions (an absolute path), then the folders it reads without asking.\n');
  process.exitCode = 78;
} else {
  editorInstructions(ROOT, folders)
    .then((text) => writeFile(file, text))
    .then(
      () => {
        process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'editor instructions written', file })}\n`);
      },
      (e: unknown) => {
        process.stderr.write(`The editor's instructions cannot be written to ${file}: ${e instanceof Error ? e.message : String(e)}\n`);
        process.exitCode = 70;
      },
    );
}
