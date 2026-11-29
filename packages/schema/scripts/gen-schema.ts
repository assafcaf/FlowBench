// Writes packages/schema/workflow.schema.json from the zod schema. Run: npm run schema -w @flowbench/schema
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workflowJsonSchema } from '../src/zod.js';

const out = fileURLToPath(new URL('../workflow.schema.json', import.meta.url));
writeFileSync(out, JSON.stringify(workflowJsonSchema(), null, 2) + '\n');
console.log(`wrote ${out}`);
