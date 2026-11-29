/**
 * The project's settings form (round 3): name, version, name prefix, description, the targets it
 * compiles for (with each exec target's model map) and its parameters. A form, not a step in the
 * loop: no harness strip, no links to Compile or Dress (the sidebar has both). Hints only where a
 * user can't see the fact (prefix, version). Fields are always editable: a change opens the draft
 * first (editThen).
 */
import type { WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { slugify } from '../store/ops';
import { Segmented, TextArea, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { TARGET_NAME, aliasesInUse, setTargetModel, targetsOf } from '../targets/targets';
import { TargetToggles } from '../targets/TargetToggles';

const edit = (fn: (d: WorkflowFile) => void, key?: string) => editThen(() => editor().getState().edit(fn, key));

export function HarnessIdentityBlock({ doc }: { doc: WorkflowFile }) {
  const on = targetsOf(doc);
  const aliases = aliasesInUse(doc);
  const exec = on.filter((t) => t.id !== 'claude');
  return (
    <section className="x-sec x-harness" aria-label="Settings">
      <dl className="x-grid">
        <dt>Name</dt>
        <dd>
          <TextInput mono ariaLabel="Harness name" value={doc.harness.name} onChange={(v) => edit((d) => (d.harness.name = slugify(v, 'harness')), 'h/name')} />
        </dd>
        <dt>Version</dt>
        <dd>
          <TextInput mono ariaLabel="Harness version" value={doc.harness.version} onChange={(v) => edit((d) => (d.harness.version = v), 'h/version')} />
          <span className="x-h">Goes up by one on each Save version</span>
        </dd>
        <dt>Name prefix</dt>
        <dd>
          <TextInput mono ariaLabel="Name prefix" placeholder="none" value={doc.harness.namespace ?? ''} onChange={(v) => edit((d) => (v ? (d.harness.namespace = v) : delete d.harness.namespace), 'h/ns')} />
          <span className="x-h">Goes in front of every agent and skill name, like fb-</span>
        </dd>
        <dt>Description</dt>
        <dd className="x-wide">
          <TextArea rows={2} value={doc.harness.description} onChange={(v) => edit((d) => (d.harness.description = v), 'h/desc')} />
        </dd>
        <dt id="targets">Targets</dt>
        <dd className="x-wide">
          <TargetToggles doc={doc} />
          {exec.length && aliases.length ? (
            <table className="x-models" id="model-map">
              <caption>Model map</caption>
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
        <dt>Parameters</dt>
        <dd className="x-wide">
          {(doc.params ?? []).length ? (
            <ul className="x-params">
              {(doc.params ?? []).map((p, i) => (
                <li key={i}>
                  <code className="x-pn">{p.name}</code>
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
          ) : null}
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
            {ICON.add} Add parameter
          </button>
        </dd>
      </dl>
    </section>
  );
}
