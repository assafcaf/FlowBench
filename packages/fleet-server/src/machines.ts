/**
 * The machine routes (FLOW-6, `fleet-api/1.2`, ADR-0059), both the Gateway's:
 *
 * - `GET /v1/machines`: every enrolled machine with its status, derived now from its last heartbeat
 *   (`livenessOf`: offline after 30 s of silence), its slots and the machine's free resources;
 * - `POST /v1/machines/settings`: lower a machine's slots (1 to what the node offers; never above
 *   it, US-7; before its first link any cap is kept and applies through the minimum) or set its
 *   grace (0 to 3600 s, 120 by default). The machine is named in the body, since Fleet's router
 *   matches exact paths.
 *
 * The engine is not a client of these yet (403); placement reads machines from FLOW-9 on.
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS):
 * `FleetMachineSettings`, which it reads strictly, is marked a command in `fleet-api.ts`.
 */
import { livenessOf } from '@flowbench/fleet';
import { FleetMachineSettings, check, fail, type FleetMachine, type FleetMachineList } from '@flowbench/contracts';
import { ANSWERED, error, readBody, send } from '@flowbench/service-node';
import type { ClosedRoute } from './http.js';
import type { FleetStore, MachineView } from './store.js';

/** A settings body is a machine id and two numbers. */
export const SETTINGS_BODY_BYTES = 4 * 1024;

export interface MachineDeps {
  store: FleetStore;
  /** The clock, in ms since the epoch. */
  now: () => number;
  /** How long a machine may be silent before it is offline. */
  offlineMs: number;
}

/** A machine as the Gateway sees it, at `now`. */
export function fleetMachineOf(v: MachineView, now: number, offlineMs: number): FleetMachine {
  const { link, settings } = v;
  const l = livenessOf({ lastSeenAt: link?.lastSeen, slotsOffered: link?.slotsOffered, slotsCap: settings.slotsCap, slotsUsed: link?.slotsUsed }, now, offlineMs);
  const optional = { lastSeen: l.lastSeen, offlineSince: l.offlineSince, slotsOffered: link?.slotsOffered, slotsCap: settings.slotsCap, cpuFree: link?.cpuFree, memoryFreeMb: link?.memoryFreeMb, diskFreeMb: link?.diskFreeMb };
  return {
    id: v.machine.id,
    name: v.machine.name,
    enrolledAt: v.machine.enrolledAt,
    status: l.status,
    slots: l.slots,
    busy: l.busy,
    graceSeconds: settings.graceSeconds,
    harnesses: link?.harnesses ?? [],
    ...Object.fromEntries(Object.entries(optional).filter(([, x]) => x !== undefined)),
  };
}

export function machineRoutes(d: MachineDeps): ClosedRoute[] {
  const list: ClosedRoute = {
    method: 'GET',
    path: '/v1/machines',
    clients: ['gateway'],
    handle(_req, res) {
      const now = d.now();
      const answer: FleetMachineList = { machines: d.store.machines().map((v) => fleetMachineOf(v, now, d.offlineMs)) };
      return Promise.resolve(send(res, 200, answer));
    },
  };

  const settings: ClosedRoute = {
    method: 'POST',
    path: '/v1/machines/settings',
    clients: ['gateway'],
    async handle(req, res) {
      const body = await readBody(req, res, SETTINGS_BODY_BYTES);
      if (body === ANSWERED) return body;
      const r = check(FleetMachineSettings, body.json);
      if (!r.ok) return error(res, r.error);
      const { machine, slots, graceSeconds } = r.value;
      const v = d.store.machineView(machine);
      if (v === undefined) return error(res, fail('not_found', `No machine ${machine} is enrolled with this Fleet.`).error);
      const offered = v.link?.slotsOffered;
      if (slots !== undefined && offered !== undefined && slots > offered) return error(res, fail('invalid', `${v.machine.name} offers ${String(offered)} slots; you can only lower that, to between 1 and ${String(offered)}.`).error);
      const set = d.store.setSettings(machine, { ...(slots !== undefined ? { slotsCap: slots } : {}), ...(graceSeconds !== undefined ? { graceSeconds } : {}) });
      return send(res, 200, fleetMachineOf({ ...v, settings: set }, d.now(), d.offlineMs));
    },
  };

  return [list, settings];
}
