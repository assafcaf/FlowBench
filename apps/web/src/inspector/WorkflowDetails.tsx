/** Nothing selected: the inspector shows the open workflow. The harness settings are the
 *  project's (ProjectSettings, on the Project page). */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { href } from '../store/route';
import { slugify, wfOf } from '../store/ops';
import { Field, ReadOnly, Section, Segmented, TextArea, TextInput } from '../ui/controls';
import { STEP, PALETTE } from '../ui/types';
import { AddButton } from './common';
import { TARGET_BLURB, TARGET_IDS, TARGET_NAME, aliasesInUse, setTargetModel, targetsOf, toggleTarget } from '../targets/targets';

const edit = (fn: (d: WorkflowFile) => void, key?: string) => editor().getState().edit(fn, key);

/** Which coding agents the harness compiles for, and each exec target's model map. */
function TargetsSection({ doc }: { doc: WorkflowFile }) {
  const on = targetsOf(doc);
  const ids = on.map((t) => t.id);
  const aliases = aliasesInUse(doc);
  return (
    <Section title="Targets">
      <p className="x-h fb-targets-h">The coding agents this harness compiles for. Dressing a repo writes each one&apos;s files; Compile shows what each gets.</p>
      <div className="fb-targets" role="group" aria-label="Targets">
        {TARGET_IDS.map((id) => {
          const checked = ids.includes(id);
          const last = checked && ids.length === 1;
          return (
            <label key={id} className={`fb-tchip${checked ? ' is-on' : ''}`} title={last ? 'At least one target stays on' : TARGET_BLURB[id]}>
              <input type="checkbox" checked={checked} disabled={last} onChange={(e) => edit((d) => toggleTarget(d, id, e.target.checked))} />
              {TARGET_NAME[id]}
            </label>
          );
        })}
      </div>
      {on.map((t) => (
        <div key={t.id} className="fb-target">
          <div className="x-top">
            <b>{TARGET_NAME[t.id]}</b>
            <span className="x-orch" title={t.orchestration === 'native' ? 'The orchestrator dispatches agent steps itself' : 'Agent steps run as separate CLI runs through fb.sh dispatch'}>
              {t.orchestration === 'native' ? 'native subagents' : 'exec (fb.sh dispatch)'}
            </span>
          </div>
          {t.id !== 'claude' && aliases.length ? (
            <table className="fb-modelmap">
              <caption>Model map: the agents&apos; model → the {TARGET_NAME[t.id]} model</caption>
              <tbody>
                {aliases.map((a) => (
                  <tr key={a}>
                    <th scope="row">
                      <code>{a}</code>
                    </th>
                    <td>
                      <TextInput mono value={t.models[a] ?? ''} placeholder={t.id === 'pi' ? `${a} (matched as a pattern)` : "the CLI's default"} onChange={(v) => edit((d) => setTargetModel(d, t.id, a, v), `t/${t.id}/${a}`)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ))}
    </Section>
  );
}

/** The project's own settings (one harness per project): name, version, prefix, the targets it
 *  compiles for, and params. Shown on the Project page. */
export function ProjectSettings({ doc }: { doc: WorkflowFile }) {
  return (
    <>
        <Section title="Harness">
          <Field label="Name" hint="Also the lock key in a dressed repo.">
            <TextInput mono value={doc.harness.name} onChange={(v) => edit((d) => (d.harness.name = slugify(v, 'harness')), 'h/name')} />
          </Field>
          <Field label="Version">
            <TextInput mono value={doc.harness.version} onChange={(v) => edit((d) => (d.harness.version = v), 'h/version')} />
          </Field>
          <Field label="Description">
            <TextArea rows={2} value={doc.harness.description} onChange={(v) => edit((d) => (d.harness.description = v), 'h/desc')} />
          </Field>
          <Field label="Name prefix" hint='Put in front of every agent and skill, e.g. "fb-". Empty keeps names as written.'>
            <TextInput mono value={doc.harness.namespace ?? ''} onChange={(v) => edit((d) => (v ? (d.harness.namespace = v) : delete d.harness.namespace), 'h/ns')} />
          </Field>
        </Section>
      <TargetsSection doc={doc} />
        <Section title="Params">
          <ul className="fb-params">
            {(doc.params ?? []).map((p, i) => (
              <li key={i}>
                <div className="x-top">
                  <code>{`{{${p.name}}}`}</code>
                  <Segmented
                    small
                    label={`Scope of ${p.name}`}
                    value={p.scope}
                    onChange={(v) => edit((d) => (d.params![i]!.scope = v))}
                    options={[
                      { value: 'compile', label: 'Baked in', title: 'Substituted when compiling' },
                      { value: 'target', label: 'Per repo', title: 'Set in each dressed repo' },
                    ]}
                  />
                  <button type="button" className="fb-x" aria-label={`Remove ${p.name}`} onClick={() => edit((d) => (d.params = d.params!.filter((_, j) => j !== i)))}>
                    ×
                  </button>
                </div>
                <TextInput mono value={p.value ?? ''} placeholder={p.scope === 'target' ? 'default (optional)' : 'value'} onChange={(v) => edit((d) => (v ? (d.params![i]!.value = v) : delete d.params![i]!.value), `p/${i}`)} />
                <span className="x-h">{p.description}</span>
              </li>
            ))}
          </ul>
          <AddButton
            onClick={() =>
              edit((d) => {
                d.params ??= [];
                let n = 'param';
                for (let k = 2; d.params.some((p) => p.name === n); k++) n = `param-${k}`;
                d.params.push({ name: n, description: '', scope: 'target' });
              })
            }
          >
            Param
          </AddButton>
        </Section>
    </>
  );
}

export function WorkflowDetails({ doc, wf }: { doc: WorkflowFile; wf: Slug }) {
  const w = wfOf(doc, wf);
  if (!w) return null;
  const started = w.steps.some((s) => s.kind === 'trigger' && s.on !== 'called');
  const counts = PALETTE.map((k) => [k, w.steps.filter((s) => s.kind === k).length] as const).filter(([, n]) => n);
  return (
    <>
      <Field label="Workflow name">
        <TextInput value={w.name} onChange={(v) => edit((d) => (wfOf(d, wf)!.name = v), `wf/${wf}/name`)} />
      </Field>
      <Field label="Description">
        <TextArea rows={2} value={w.description} onChange={(v) => edit((d) => (wfOf(d, wf)!.description = v), `wf/${wf}/desc`)} />
      </Field>
      <ReadOnly label="Id" hint={started ? 'People start it: each of its Triggers is a slash command.' : 'A sub-workflow: it runs as a block inside another workflow.'}>
        <code>{w.id}</code>
      </ReadOnly>
      <div className="fb-counts">
        {counts.map(([k, n]) => (
          <span key={k} className="x-c" title={STEP[k].plural}>
            <span className="x-g" style={{ color: STEP[k].hue }} aria-hidden>
              {STEP[k].glyph}
            </span>
            {n} {n === 1 ? STEP[k].word : STEP[k].plural}
          </span>
        ))}
      </div>
      <p className="fb-note">
        Harness, targets and params are the project&apos;s: <a href={href({ screen: 'project' })}>Project settings</a>.
      </p>
      <p className="fb-note">Select a block or a wire to edit it. Double-click a Workflow block to open it.</p>
    </>
  );
}
