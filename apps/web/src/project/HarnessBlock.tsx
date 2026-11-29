/**
 * The project's harness identity, in one place (expert review 2026-11-29: DX F3/F5, product F3):
 * name, harness version, the project version and hash, the targets it compiles for (with each
 * exec target's model map) and its params. Fields are always editable: a change opens the draft
 * first (editThen); nothing here explains a lock.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { href } from '../store/route';
import { slugify } from '../store/ops';
import { Segmented, TextArea, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { compileDoc } from '../preview/compile';
import { HarnessId, useHarnessIdentity } from '../preview/output';
import { TARGET_NAME, aliasesInUse, setTargetModel, targetsOf } from '../targets/targets';
import { TargetToggles } from '../targets/TargetToggles';
import type { FileTree } from '@flowbench/schema';

const edit = (fn: (d: WorkflowFile) => void, key?: string) => editThen(() => editor().getState().edit(fn, key));

function Identity({ doc, tree }: { doc: WorkflowFile; tree: FileTree }) {
  const id = useHarnessIdentity(doc, tree);
  return <HarnessId id={id} />;
}

export function HarnessIdentityBlock({ doc }: { doc: WorkflowFile }) {
  let tree: FileTree | undefined;
  try {
    tree = compileDoc(doc).tree;
  } catch {
    tree = undefined;
  }
  const on = targetsOf(doc);
  const aliases = aliasesInUse(doc);
  const exec = on.filter((t) => t.id !== 'claude');
  return (
    <section className="x-sec x-harness" aria-labelledby="p-harness">
      <div className="x-shead">
        <h2 id="p-harness">Harness</h2>
        {tree ? <Identity doc={doc} tree={tree} /> : <span className="x-lead">Fix the errors to see its hash.</span>}
        <span className="x-go">
          <a className="fb-link" href={href({ screen: 'compile' })}>
            {ICON.compile} See the files
          </a>
          <a className="fb-link" href={href({ screen: 'export' })}>
            {ICON.dress} Dress: install on a repo
          </a>
        </span>
      </div>
      <dl className="x-grid">
        <dt>Name</dt>
        <dd>
          <TextInput mono ariaLabel="Harness name" value={doc.harness.name} onChange={(v) => edit((d) => (d.harness.name = slugify(v, 'harness')), 'h/name')} />
          <span className="x-h">Also the lock key in a dressed repo.</span>
        </dd>
        <dt>Version</dt>
        <dd>
          <TextInput mono ariaLabel="Harness version" value={doc.harness.version} onChange={(v) => edit((d) => (d.harness.version = v), 'h/version')} />
          <span className="x-h">Written into the harness, the zip name and a dressed repo&apos;s lock.</span>
        </dd>
        <dt>Name prefix</dt>
        <dd>
          <TextInput mono ariaLabel="Name prefix" placeholder="none" value={doc.harness.namespace ?? ''} onChange={(v) => edit((d) => (v ? (d.harness.namespace = v) : delete d.harness.namespace), 'h/ns')} />
          <span className="x-h">Put in front of every agent and skill name, e.g. &quot;fb-&quot;.</span>
        </dd>
        <dt>Description</dt>
        <dd className="x-wide">
          <TextArea rows={2} value={doc.harness.description} onChange={(v) => edit((d) => (d.harness.description = v), 'h/desc')} />
        </dd>
        <dt id="targets">Targets</dt>
        <dd className="x-wide">
          <TargetToggles doc={doc} />
          <span className="x-h">The coding agents it compiles for. Compile shows every target&apos;s files, enabled or not.</span>
          {exec.length && aliases.length ? (
            <table className="x-models" id="model-map">
              <caption>Model map: the model an agent names → the model each target runs</caption>
              <thead>
                <tr>
                  <th scope="col">Agents say</th>
                  {exec.map((t) => (
                    <th key={t.id} scope="col">
                      {TARGET_NAME[t.id]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {aliases.map((a) => (
                  <tr key={a}>
                    <th scope="row">
                      <code>{a}</code>
                    </th>
                    {exec.map((t) => (
                      <td key={t.id}>
                        <TextInput mono ariaLabel={`${TARGET_NAME[t.id]} model for ${a}`} value={t.models[a] ?? ''} placeholder={t.id === 'pi' ? `${a} (as a pattern)` : "the CLI's default"} onChange={(v) => edit((d) => setTargetModel(d, t.id, a, v), `t/${t.id}/${a}`)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </dd>
        <dt>Params</dt>
        <dd className="x-wide">
          {(doc.params ?? []).length ? (
            <ul className="x-params">
              {(doc.params ?? []).map((p, i) => (
                <li key={i}>
                  <code className="x-pn">{`{{${p.name}}}`}</code>
                  <Segmented
                    small
                    label={`Where ${p.name} is set`}
                    value={p.scope}
                    onChange={(v) => edit((d) => (d.params![i]!.scope = v))}
                    options={[
                      { value: 'compile', label: 'Baked in', title: 'Substituted when compiling' },
                      { value: 'target', label: 'Per repo', title: 'Set in each repo when you dress it' },
                    ]}
                  />
                  <TextInput mono ariaLabel={`Value of ${p.name}`} value={p.value ?? ''} placeholder={p.scope === 'target' ? 'default (optional)' : 'value'} onChange={(v) => edit((d) => (v ? (d.params![i]!.value = v) : delete d.params![i]!.value), `p/${i}`)} />
                  <span className="x-h">{p.description}</span>
                  <button type="button" className="fb-x" aria-label={`Remove ${p.name}`} onClick={() => edit((d) => (d.params = d.params!.filter((_, j) => j !== i)))}>
                    {ICON.close}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <span className="x-h">None. A param is a value used as {'{{name}}'} in prompts and scripts.</span>
          )}
          <button
            type="button"
            className="fb-btn is-small is-quiet x-addp"
            onClick={() =>
              edit((d) => {
                d.params ??= [];
                let n = 'param';
                for (let k = 2; d.params.some((p) => p.name === n); k++) n = `param-${k}`;
                d.params.push({ name: n, description: '', scope: 'target' });
              })
            }
          >
            {ICON.add} Param
          </button>
        </dd>
      </dl>
    </section>
  );
}
