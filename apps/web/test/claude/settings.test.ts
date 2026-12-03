/** Assistant settings on the Assistant service (assistant-api/1.3): the model picker's rows, and the calls through the port. */
import { describe, expect, it } from 'vitest';
import { checkAgent, modelRows, readSettings, saveSettings } from '../../src/claude/settings';
import { FakeAssistant } from './fake';

const MODELS = { current: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast', description: 'Quicker' }] };

describe('modelRows', () => {
  it('names the agent\'s default, then every model it offers', () => {
    expect(modelRows(MODELS, null)).toEqual([
      { value: '', label: 'Its default (Default)' },
      { value: 'default', label: 'Default' },
      { value: 'fast', label: 'Fast · Quicker' },
    ]);
  });

  it('keeps a saved model the agent no longer offers, saying so', () => {
    expect(modelRows(MODELS, 'retired').at(-1)).toEqual({ value: 'retired', label: 'retired (not offered now)' });
    expect(modelRows(MODELS, 'fast')).toHaveLength(3);
  });

  it('offers only the default before the check has answered, or when the agent offers no choice', () => {
    expect(modelRows(null, null)).toEqual([{ value: '', label: 'Its default model' }]);
    expect(modelRows(null, 'fast')).toEqual([{ value: '', label: 'Its default model' }, { value: 'fast', label: 'fast (not offered now)' }]);
  });
});

describe('the settings calls', () => {
  it('check the agent, read and save the person\'s model, each save with a new key', async () => {
    const f = new FakeAssistant();
    expect(await checkAgent(f.port)).toEqual(f.check);
    expect(await readSettings(f.port)).toEqual({ model: null });
    expect(await saveSettings({ model: 'fast' }, f.port)).toEqual({ model: 'fast' });
    await saveSettings({ model: null }, f.port);
    const keys = f.calls.filter((c) => c.call === 'saveSettings').map((c) => c.args[0]);
    expect(new Set(keys).size).toBe(2);
    expect(await readSettings(f.port)).toEqual({ model: null });
  });

  it('turn a refusal into the service\'s own words', async () => {
    const f = new FakeAssistant();
    f.refuse.set('agent', 'The Assistant at http://assistant:7432 does not answer.');
    await expect(checkAgent(f.port)).rejects.toThrow('does not answer');
  });
});
