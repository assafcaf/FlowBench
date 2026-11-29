/** Nothing selected: the inspector shows the open workflow. The harness settings are the
 *  project's (ProjectSettings, on the Project page). */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { href } from '../store/route';
import { slugify, wfOf } from '../store/ops';
import { Field, Fold, ReadOnly, Section, Segmented, TextArea, TextInput } from '../ui/controls';
import { STEP, PALETTE } from '../ui/types';
import { AddButton, editDoc } from './common';
import { TARGET_NAME, aliasesInUse, setTargetModel, targetsOf } from '../targets/targets';
import { TargetToggles } from '../targets/TargetToggles';

const edit = (fn: (d: WorkflowFile) => void, key?: string) => editDoc(fn, key);

/** Which coding agents the harness compiles for, and each exec target's model map. */
function TargetsSection({ doc }: { doc: WorkflowFile }) {
  const on = targetsOf(doc);
  const aliases = aliasesInUse(doc);
  return (
    <Section title="Targets">
      <p className="x-h fb-targets-h">The coding agents this harness compiles for. Dress (install on a repo) writes each one&apos;s files; Compile shows what each gets.</p>
      <TargetToggles doc={doc} />
      {on.map((t) => (
        <div key={t.id} className="fb-target">
          <div className="x-top">
            <b>{TARGET_NAME[t.id]}</b>
            <span className="x-orch">{t.orchestration === 'native' ? 'Runs Agent steps itself' : 'One command-line run per Agent step'}</span>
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
          <Field label="Name" hint="Identifies this harness in a repo.">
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
        <Section title="Parameters">
          <ul className="fb-params">
            {(doc.params ?? []).map((p, i) => (
              <li key={i}>
                <div className="x-top">
                  <code>{p.name}</code>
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
            Add parameter
          </AddButton>
        </Section>
    </>
  );
}

export function WorkflowDetails({ doc, wf }: { doc: WorkflowFile; wf: Slug }) {
  const w = wfOf(doc, wf);
  if (!w) return null;
  const trig = w.steps.find((s) => s.kind === 'trigger' && s.on !== 'called');
  const started = !!trig;
  const cmd = trig?.kind === 'trigger' ? (trig.command ?? trig.id) : undefined;
  const counts = PALETTE.map((k) => [k, w.steps.filter((s) => s.kind === k).length] as const).filter(([, n]) => n);
  return (
    <>
      <Field label="Workflow name">
        <TextInput value={w.name} onChange={(v) => edit((d) => (wfOf(d, wf)!.name = v), `wf/${wf}/name`)} />
      </Field>
      <Field label="Description">
        <TextArea rows={2} value={w.description} onChange={(v) => edit((d) => (wfOf(d, wf)!.description = v), `wf/${wf}/desc`)} />
      </Field>
      <p className="fb-note">{started ? (cmd ? `A workflow: people start it with /${cmd}.` : 'A workflow: people start it.') : 'A sub-workflow: it runs as a block inside another workflow.'}</p>
      <div className="fb-counts">
        {counts.map(([k, n]) => (
          <span key={k} className="x-c">
            <span className="x-g" style={{ color: STEP[k].hue }} aria-hidden>
              {STEP[k].glyph}
            </span>
            {n} {k === 'workflow' ? (n === 1 ? 'Sub-workflow' : 'Sub-workflows') : n === 1 ? STEP[k].word : STEP[k].plural}
          </span>
        ))}
      </div>
      <p className="fb-note">
        Harness, targets and params are the project&apos;s: <a href={href({ screen: 'project' })}>Project settings</a>.
      </p>
      <p className="fb-note">Select a block or a connection to see it here. F6 moves between the blocks list, the canvas and this panel.</p>
      <Fold title="Advanced">
        <ReadOnly label="File name" hint="Set when the workflow was made; its files use it.">
          <code>{w.id}</code>
        </ReadOnly>
      </Fold>
    </>
  );
}
