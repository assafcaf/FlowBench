/** Test doubles: an in-memory `Drafts` with the Registry's revision rule, and a small `ToolSet`. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail, ok, type ProtectedPart, type Result } from '@flowbench/contracts';
import { z } from 'zod';
import type { Doc, DocStore, Drafts, ToolAnswer, ToolSet, ToolSpec } from '../src/index.js';

export const DOC: Doc = { format: 'wf', name: 'first', steps: [] };

/** The Registry's draft semantics in memory: a save from an older revision is `conflict`. */
export class FakeDrafts implements Drafts {
  doc: Doc;
  revision = 1;
  reads = 0;
  readonly saves: { doc: Doc; expectedRevision: number; key: string }[] = [];
  /** When set, the next read or save answers this refusal instead. */
  refuseRead: Result<never> | undefined;
  refuseSave: Result<never> | undefined;
  /** Called between the read and the save, as someone else would. */
  meanwhile: (() => void) | undefined;
  /** ADR-0066: the parts a person protected, as `draft.get` answers them. */
  protected: ProtectedPart[] = [];

  constructor(doc: Doc = DOC) {
    this.doc = structuredClone(doc);
  }

  /** Someone else saves the draft. */
  bump(doc: Doc): void {
    this.doc = structuredClone(doc);
    this.revision += 1;
  }

  read(): Promise<Result<{ doc: Doc; revision: number; protected?: ProtectedPart[] }>> {
    this.reads += 1;
    if (this.refuseRead !== undefined) return Promise.resolve(this.refuseRead);
    const r = ok({ doc: structuredClone(this.doc), revision: this.revision, ...(this.protected.length === 0 ? {} : { protected: this.protected }) });
    this.meanwhile?.();
    return Promise.resolve(r);
  }

  save(_project: string, doc: Doc, expectedRevision: number, key: string): Promise<Result<{ revision: number }>> {
    this.saves.push({ doc, expectedRevision, key });
    if (this.refuseSave !== undefined) return Promise.resolve(this.refuseSave);
    if (expectedRevision !== this.revision) return Promise.resolve(fail('conflict', 'The project moved on.'));
    this.doc = structuredClone(doc);
    this.revision += 1;
    return Promise.resolve(ok({ revision: this.revision }));
  }
}

const file = z.string();
const spec = (name: string, readOnly: boolean, input: z.ZodRawShape = { file }): ToolSpec => ({ name, title: name, description: `The ${name} tool.`, input, readOnly });

const str = (a: Record<string, unknown>, k: string): string => {
  const v = a[k];
  return typeof v === 'string' ? v : '';
};

/** Tools shaped like `@flowbench/mcp`'s: each reads its file from the store, edits write it back. */
export const FAKE_TOOLS: ToolSet = {
  tools: [
    spec('describe', true),
    spec('rename', false, { file, name: z.string() }),
    spec('touch', false),
    spec('half', false),
    spec('help', true, {}),
    spec('diff', true, { file, against: z.string() }),
  ],
  call: (ctx: { cwd: string; store: DocStore }, name: string, args: Record<string, unknown>): ToolAnswer => {
    try {
      const path = `${ctx.cwd}/${str(args, 'file')}`;
      switch (name) {
        case 'describe':
          return { ok: true, doc: ctx.store.read(path).doc };
        case 'rename': {
          const { doc } = ctx.store.read(path);
          ctx.store.write(path, { ...doc, name: str(args, 'name') });
          return { ok: true, did: 'renamed' };
        }
        case 'touch':
          ctx.store.write(path, ctx.store.read(path).doc);
          return { ok: true, did: 'nothing' };
        case 'half':
          ctx.store.write(path, { ...ctx.store.read(path).doc, name: 'half' });
          return { ok: false, error: 'This edit was refused.' };
        case 'help':
          return { ok: true, help: 'Use describe.', exists: ctx.store.exists(path) };
        default:
          return { ok: false, error: `no ${name}` };
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
  parse: (doc: unknown) => {
    if (typeof doc === 'object' && doc !== null && 'format' in doc && doc.format === 'wf') return { ok: true, doc: { ...doc } };
    return { ok: false, problems: ['p1.', 'p2.', 'p3.', 'p4.', 'p5.', 'p6.', 'p7.'] };
  },
};

export function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'fb-tools-'));
}

/** A grant file readable by its owner only. */
export function grantFile(value: string): string {
  const path = join(tmp(), 'grant');
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  return path;
}
