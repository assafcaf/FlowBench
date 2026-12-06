/**
 * The project's settings (round 4): name, version, name prefix, description, the targets it
 * compiles for (with each exec target's model map) and its parameters. Locked like every other
 * page: plain values until Edit (the canvas inspector's rule), controls in the same rows while the
 * draft is open. Nothing here opens a draft. The version is derived (Save version moves it), so
 * it is never a control. Hints only while editing, where a user can't see the fact.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { useEffect, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { renameProject, useProjectName, type RenameRefusal } from '../store/projects';
import { slugify } from '../store/ops';
import { Button, Segmented, TextInput } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { TARGET_NAME, aliasesInUse, setTargetModel, targetsOf } from '../targets/targets';
import { TargetToggles } from '../targets/TargetToggles';

const edit = (fn: (d: WorkflowFile) => void, key?: string) => editor().getState().edit(fn, key);
const SCOPE = { compile: 'Baked in', target: 'Per repo' } as const;

export function HarnessIdentityBlock({ doc }: { doc: WorkflowFile }) {
  const open = useEditor((st) => !!st.draft);
  return (
    <>
      <ProjectName />
      {open ? <SettingsForm doc={doc} /> : <SettingsView doc={doc} />}
    </>
  );
}

/** The project's name, as people see it in lists (ADR-0052): free text, its own change (not part
 *  of the draft). A name another project uses is refused with a free one to use instead. */
function ProjectName() {
  const name = useProjectName();
  const [v, setV] = useState(name);
  // A refused name stays in the field, with why under it (QA phase 6); typing again clears the why.
  const [refused, setRefused] = useState<RenameRefusal | undefined>(undefined);
  useEffect(() => setV(name), [name]);
  const changed = v.trim() !== '' && v.trim() !== name;
  const rename = (to: string) =>
    void renameProject(to).then((r) => {
      setRefused(r);
      if (!r) setV(to);
    });
  return (
    <form
      className="x-sec x-projname"
      aria-label="Project name"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) rename(v.trim());
      }}
    >
      <label>
        <span className="x-l">Project name</span>
        <input
          className="fb-input"
          value={v}
          aria-label="Project name"
          aria-invalid={refused ? true : undefined}
          aria-describedby={refused ? 'fb-projname-why' : undefined}
          onChange={(e) => {
            setV(e.target.value);
            setRefused(undefined);
          }}
        />
      </label>
      <Button small type="submit" disabled={!changed}>
        Rename
      </Button>
      {refused ? (
        <p id="fb-projname-why" className="x-why" role="alert">
          {refused.message}
          {refused.suggestion ? (
            <>
              {' '}
              <button type="button" className="fb-link" onClick={() => rename(refused.suggestion ?? '')}>
                Use “{refused.suggestion}”
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </form>
  );
}

/** Locked: the same rows as plain text; empty values are left out. */
function SettingsView({ doc }: { doc: WorkflowFile }) {
  const on = targetsOf(doc);
  const aliases = aliasesInUse(doc);
  const exec = on.filter((t) => t.id !== 'claude');
  const params = doc.params ?? [];
  return (
    <section className="x-sec x-harness is-locked" aria-label="Settings">
      <dl className="x-grid">
        <dt>Harness name</dt>
        <dd>
          <code>{doc.harness.name}</code>
        </dd>
        <dt>Version</dt>
        <dd>
          <code>{doc.harness.version}</code>
        </dd>
        {doc.harness.namespace ? (
          <>
            <dt>Name prefix</dt>
            <dd>
              <code>{doc.harness.namespace}</code>
            </dd>
          </>
        ) : null}
        {doc.harness.description ? (
          <>
            <dt>Description</dt>
            <dd className="x-text">{doc.harness.description}</dd>
          </>
        ) : null}
        <dt id="targets">Targets</dt>
        <dd className="x-wide">
          <span>{on.map((t) => TARGET_NAME[t.id]).join(' · ')}</span>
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
                      <td key={t.id}>{t.models[a] ? <code>{t.models[a]}</code> : <span className="x-h">the CLI's default</span>}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </dd>
        {params.length ? (
          <>
            <dt>Parameters</dt>
            <dd className="x-wide">
              <ul className="x-params is-read">
                {params.map((p, i) => (
                  <li key={i}>
                    <code className="x-pn">{p.name}</code>
                    <span>{SCOPE[p.scope]}</span>
                    <span>
                      {p.value ? <code>{p.value}</code> : <span className="x-h">no default</span>}
                      {p.scope === 'target' && p.optional ? <span className="x-h"> · may be empty</span> : null}
                    </span>
                    <span className="x-h">{p.description}</span>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

/** While the draft is open: the same rows, each value its control. */
function SettingsForm({ doc }: { doc: WorkflowFile }) {
  const on = targetsOf(doc);
  const aliases = aliasesInUse(doc);
  const exec = on.filter((t) => t.id !== 'claude');
  return (
    <section className="x-sec x-harness" aria-label="Settings">
      <dl className="x-grid">
        <dt>Harness name</dt>
        <dd>
          <TextInput mono ariaLabel="Harness name" value={doc.harness.name} onChange={(v) => edit((d) => (d.harness.name = slugify(v, 'harness')), 'h/name')} />
        </dd>
        <dt>Version</dt>
        <dd>
          <code>{doc.harness.version}</code>
          <span className="x-h">Goes up by one on each Save version</span>
        </dd>
        <dt>Name prefix</dt>
        <dd>
          <TextInput mono ariaLabel="Name prefix" value={doc.harness.namespace ?? ''} onChange={(v) => edit((d) => (v ? (d.harness.namespace = v) : delete d.harness.namespace), 'h/ns')} />
          <span className="x-h">Goes in front of every agent and skill name, like fb-. Empty: none.</span>
        </dd>
        <dt>Description</dt>
        <dd className="x-wide">
          <textarea className="fb-input fb-area" rows={2} aria-label="Description" value={doc.harness.description} onChange={(e) => edit((d) => (d.harness.description = e.target.value), 'h/desc')} />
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
                        <TextInput mono ariaLabel={`${TARGET_NAME[t.id]} model for ${a}`} value={t.models[a] ?? ''} onChange={(v) => edit((d) => setTargetModel(d, t.id, a, v), `t/${t.id}/${a}`)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {exec.length && aliases.length ? <span className="x-h">An empty cell: the CLI's default model (Pi reads the name as a pattern).</span> : null}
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
                  <TextInput mono ariaLabel={`Value of ${p.name}`} value={p.value ?? ''} hint={p.scope === 'target' ? 'The default. Optional.' : 'The value.'} onChange={(v) => edit((d) => (v ? (d.params![i]!.value = v) : delete d.params![i]!.value), `p/${i}`)} />
                  {p.scope === 'target' ? (
                    <label className="x-opt" title="A repo may leave it empty: Run does not ask for it and the harness check passes without it">
                      <input type="checkbox" checked={!!p.optional} onChange={(e) => edit((d) => (e.target.checked ? (d.params![i]!.optional = true) : delete d.params![i]!.optional))} /> May be empty
                    </label>
                  ) : (
                    <span />
                  )}
                  <span className="x-h">{p.description}</span>
                  <button type="button" className="fb-x" aria-label={`Remove ${p.name}`} onClick={() => edit((d) => (d.params = d.params!.filter((_, j) => j !== i)))}>
                    <Icon name="close" size={14} />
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
            <Icon name="add" size={14} /> Add parameter
          </button>
        </dd>
      </dl>
    </section>
  );
}
