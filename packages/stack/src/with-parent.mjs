/**
 * Preloaded (`node --import`) into a child process the app starts and does not own the code of
 * (the web dev server): the child ends when the app's end of its stdin closes. A pipe closes
 * however the app ends, a SIGKILL or a power cut included, so a crashed app leaves no orphan that
 * holds its port, its cache folder and the old Gateway's address, and the next start works.
 */
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdin.resume();
