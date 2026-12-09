/**
 * Enrolment (FLOW-5, ADR-0065): the Gateway asks for a one-time code, and a node redeems it with
 * its public key on the one open route.
 *
 * - `POST /v1/enrol/code` (the Gateway): a code `<secret>.<fingerprint>`, single use, for
 *   `CODE_TTL_MINUTES` (15).
 *   Only `codeHashOf(secret)` is kept; the fingerprint is Fleet's key's, for the node to pin (FL6).
 * - `POST /v1/enrol` (open: the code is the credential, FL5): the node's Ed25519 public key and a
 *   fresh nonce. The machine's id is the hash of its key; Fleet answers with its own public key and
 *   its signature over `fleet:<nonce>`.
 *
 * Every refusal of a code (wrong, used, expired, not in the form Fleet gives) is the same 403
 * answer, so an outsider cannot tell them apart; the reason goes to the log, never the code.
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): the shapes it
 * reads strictly are marked commands where they are defined, and the contract tests prove it.
 */
import { KeyFault, codeHashOf, issueCode, machineIdOf, redeemCode, signedText, type SigningKey } from '@flowbench/fleet';
import { FleetEnrolCodeRequest, FleetEnrolRequest, check, fail, type FleetEnrolAnswer, type FleetEnrolCode } from '@flowbench/contracts';
import { ANSWERED, error, readBody, send, type Answered } from '@flowbench/service-node';
import type { ClosedRoute, OpenRoute } from './http.js';
import type { FleetStore } from './store.js';

/** FL8: an enrolment body is a code, a PEM key and a nonce; 8 KiB holds them many times over. */
export const ENROL_BODY_BYTES = 8 * 1024;

/** What every refused code answers, whatever the reason. */
export const CODE_REFUSED = 'This enrolment code is not valid. Ask for a new one.';

export interface EnrolDeps {
  store: FleetStore;
  /** Fleet's own key (`fleet.key`). */
  key: SigningKey;
  /** The clock, in ms since the epoch. */
  now: () => number;
  /** Where Fleet listens, for the command line the code answer names. */
  url: () => string;
  report: (what: string, error: unknown) => void;
}

/** `<secret>.<fingerprint>` split at its last dot, or undefined when it is not in that form. */
export function splitCode(code: string): { secret: string; fingerprint: string } | undefined {
  const at = code.lastIndexOf('.');
  if (at <= 0) return undefined;
  const secret = code.slice(0, at);
  const fingerprint = code.slice(at + 1);
  if (!/^[A-Za-z0-9_-]+$/u.test(secret) || !/^[0-9a-f]{64}$/u.test(fingerprint)) return undefined;
  return { secret, fingerprint };
}

export function enrolRoutes(d: EnrolDeps): [ClosedRoute, OpenRoute] {
  const codeRoute: ClosedRoute = {
    method: 'POST',
    path: '/v1/enrol/code',
    clients: ['gateway'],
    async handle(req, res) {
      const body = await readBody(req, res, ENROL_BODY_BYTES);
      if (body === ANSWERED) return body;
      const r = check(FleetEnrolCodeRequest, body.json);
      if (!r.ok) return error(res, r.error);
      const { code, record } = issueCode(d.now());
      d.store.addCode({ hash: record.hash, name: r.value.name, expiresAt: record.expiresAt, used: false });
      const full = `${code}.${d.key.id}`;
      const answer: FleetEnrolCode = { code: full, fingerprint: d.key.id, expiresAt: new Date(record.expiresAt).toISOString(), command: `flowbench-node enrol ${d.url()} ${full}` };
      return send(res, 200, answer);
    },
  };

  const enrolRoute: OpenRoute = {
    method: 'POST',
    path: '/v1/enrol',
    clients: 'open',
    async handle(req, res) {
      const body = await readBody(req, res, ENROL_BODY_BYTES);
      if (body === ANSWERED) return body;
      const r = check(FleetEnrolRequest, body.json);
      if (!r.ok) return error(res, r.error);
      const refuse = (why: string): Answered => {
        d.report('POST /v1/enrol refused', why);
        return send(res, 403, fail('refused', CODE_REFUSED).error);
      };
      const parts = splitCode(r.value.code);
      if (parts === undefined) return refuse('the code is not <secret>.<fingerprint>');
      // checked before redemption, so a code for another Fleet is never spent here
      if (parts.fingerprint !== d.key.id) return send(res, 403, fail('refused', 'This enrolment code is for another Fleet: its fingerprint is not this Fleet\'s key. Check the Fleet URL, or ask this Fleet for a code.').error);
      let id: string;
      try {
        id = machineIdOf(r.value.publicKey);
      } catch (e) {
        if (!(e instanceof KeyFault)) throw e;
        return error(res, fail('invalid', `The public key cannot be enrolled: ${e.message}`).error);
      }
      const { secret } = parts;
      const now = d.now();
      const outcome = d.store.transaction((): string => {
        const hash = codeHashOf(secret);
        const row = d.store.code(hash);
        if (row === undefined) return 'wrong';
        const redeemed = redeemCode(row, secret, now);
        if (!redeemed.ok) return redeemed.reason;
        if (!d.store.useCode(hash)) return 'used';
        d.store.enrol({ id, name: row.name, publicKey: r.value.publicKey, enrolledAt: new Date(now).toISOString() });
        return 'ok';
      });
      if (outcome !== 'ok') return refuse(`the code is ${outcome}`);
      const answer: FleetEnrolAnswer = { machine: id, fleetPublicKey: d.key.publicKeyPem, fleetSignature: d.key.sign(signedText({ role: 'fleet', nonce: r.value.nonce })) };
      return send(res, 200, answer);
    },
  };

  return [codeRoute, enrolRoute];
}
