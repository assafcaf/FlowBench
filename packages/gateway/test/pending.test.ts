/** QA P16-1: while an update waits, the Gateway names it on /readyz, for the web app's banner. */
import { UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { world } from './support.js';

describe('an update waiting to be applied (QA P16-1)', () => {
  it('the Gateway stays ready, names the one line on /readyz, and stops naming it once applied', async () => {
    let pending: string | undefined = 'deployment 2, this code needs 3';
    const w = await world({ pending: () => pending });
    try {
      const ready = async (): Promise<unknown> => (await fetch(`${w.gw.url}/readyz`)).json();
      expect(await ready()).toMatchObject({ ready: true, pending: UPDATE_PENDING });
      pending = undefined;
      expect(await ready()).not.toHaveProperty('pending');
    } finally {
      await w.close();
    }
  });
});
