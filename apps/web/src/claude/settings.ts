/**
 * Assistant settings on the Assistant service (assistant-api/1.3), through the door: the agent the
 * service is configured to run, checked on demand, and the person's own model, which the service
 * keeps and gives each of their turns. Nothing is kept in the browser. `modelRows` is the pure part.
 */
import type { AgentCheck, AssistantSettings, ModelChoice } from '@flowbench/contracts';
import type { AssistantClient } from '@flowbench/gateway-client';
import { assistant, value } from '../runs/talks';

/** What the page calls on the service (the app's client through the door; tests hand in a fake). */
export type SettingsPort = Pick<AssistantClient, 'agent' | 'settings' | 'saveSettings'>;

export const checkAgent = (port: SettingsPort = assistant()): Promise<AgentCheck> => value(port.agent());
export const readSettings = (port: SettingsPort = assistant()): Promise<AssistantSettings> => value(port.settings());
export const saveSettings = (s: AssistantSettings, port: SettingsPort = assistant()): Promise<AssistantSettings> => value(port.saveSettings(crypto.randomUUID(), s));

/** One row of the model picker: `value` '' is the agent's own default. */
export interface ModelRow {
  value: string;
  label: string;
}

/**
 * The model picker's rows: the agent's default (named when the check knows it), every model the
 * agent offers, and the person's saved choice when the agent no longer offers it, so the page never
 * shows a choice it does not have.
 */
export function modelRows(models: { current: string; options: readonly ModelChoice[] } | null, chosen: string | null): ModelRow[] {
  const byValue = new Map((models?.options ?? []).map((m) => [m.value, m]));
  const current = models === null ? undefined : byValue.get(models.current);
  const rows: ModelRow[] = [{ value: '', label: current !== undefined ? `Its default (${current.name})` : 'Its default model' }];
  for (const m of models?.options ?? []) rows.push({ value: m.value, label: m.description !== undefined ? `${m.name} · ${m.description}` : m.name });
  if (chosen !== null && !byValue.has(chosen)) rows.push({ value: chosen, label: `${chosen} (not offered now)` });
  return rows;
}
