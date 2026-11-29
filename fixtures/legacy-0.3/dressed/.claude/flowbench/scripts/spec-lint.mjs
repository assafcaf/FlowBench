#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: spec-lint <spec path>');
  process.exit(2);
}
const text = readFileSync(file, 'utf8');
const problems = [];
const goal = /^## Goal\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
if (!goal || !goal[1].trim()) problems.push('the Goal section is missing or empty');
if (!/^## Behaviours$/m.test(text)) problems.push('the Behaviours section is missing');
if (!/^- B\d+: \S/m.test(text)) problems.push('there is no behaviour line (- B1: ...)');
const left = text.match(/<(behaviour|input|output)>/g);
if (left) problems.push('template placeholders are left: ' + [...new Set(left)].join(', '));
if (problems.length) {
  console.log('spec is not filled in: ' + problems.join('; '));
  process.exit(1);
}
