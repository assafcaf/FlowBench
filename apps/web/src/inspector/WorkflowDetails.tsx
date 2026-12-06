/** Nothing selected: the open workflow's name (the panel title) and description. The harness
 *  settings live on the Project page. */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { renameWorkflow, wfOf } from '../store/ops';
import { Field, Fold, TextArea, TextInput } from '../ui/controls';
import { editDoc, Row, Text, useLocked } from './common';

export function WorkflowDetails({ doc, wf }: { doc: WorkflowFile; wf: Slug }) {
  const locked = useLocked();
  const w = wfOf(doc, wf);
  if (!w) return null;
  return (
    <>
      {locked ? (
        w.description ? <Text>{w.description}</Text> : null
      ) : (
        <>
          <Field label="Name">
            <TextInput value={w.name} onChange={(v) => editDoc((d) => renameWorkflow(d, wf, v), `wf/${wf}/name`)} />
          </Field>
          <Field label="Description">
            <TextArea rows={2} value={w.description} onChange={(v) => editDoc((d) => (wfOf(d, wf)!.description = v), `wf/${wf}/desc`)} />
          </Field>
        </>
      )}
      <Fold title="More">
        <Row label="File name">
          <code>{w.id}</code>
        </Row>
      </Fold>
    </>
  );
}
