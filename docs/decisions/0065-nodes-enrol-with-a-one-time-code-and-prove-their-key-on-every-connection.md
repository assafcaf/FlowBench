# ADR-0065: Nodes enrol with a one-time code and prove their key on every connection

- **Status:** Proposed
- **Date:** 2026-12-09
- **Decided by:** proposed with FLOW-5 (US-1, US-2) for assaf, or the independent reviewer on his standing delegation (2026-12-02). It meets the core principles: no secret is stored that could be replayed, every caller is known by a key of its own, and each side reads what the other sends strictly.
- **Builds on:** ADR-0064 (Fleet is its own service, its door order), ADR-0055 (readers accept newer minor versions; every shape read strictly is a command), ADR-0020 (`node:http`, no framework).

## Context

A machine joins Fleet so runs can be placed on it. An admin must be able to let a machine in without copying a long-lived secret onto it, and every later connection must show that it is that machine and that the Fleet it reached is the one it enrolled with. Fleet's door (ADR-0064) answers only its two clients by their service tokens; a node that has not enrolled has no token, and must not be given one.

## Decision

1. **A one-time enrolment code.** The Gateway asks Fleet for a code (`POST /v1/enrol/code`, Gateway only). It is single use and lasts 15 minutes; Fleet keeps only `codeHashOf(secret)` (SHA-256), with the machine's name and the expiry. Redemption reads the row by that hash, judges it with `redeemCode`, and marks it used with `UPDATE … WHERE hash = ? AND used = 0` in one transaction, so two redeems at once let exactly one through. Wrong, used, expired and malformed codes all get the same 403 answer; the reason goes to Fleet's log, never the code.
2. **The fingerprint travels in the code.** The code the admin copies is `<secret>.<fingerprint>`, where the fingerprint is `machineIdOf` of Fleet's own public key (FL6). So `flowbench-node enrol <fleet-url> <code>` is all a node needs to pin Fleet, and a code for another Fleet is refused before it is spent.
3. **Identity is a key, and its id is the hash of its DER.** The node makes an Ed25519 keypair once (`node.key`, 0600), and Fleet one of its own (`fleet.key`, 0600). A machine's id is `sha256(DER SPKI)` of its public key, as hex; the DER, not the PEM text, so line endings cannot change an id. A key file that does not parse is a named fault and is never replaced: a new key is a new machine, or a Fleet every node refuses.
4. **The open route.** `POST /v1/enrol` takes no token: the code is the credential. It sits at step 3 of Fleet's door, after the probes and before the token: an exact method-and-path match among routes marked `open`, which still checks the contract header (a missing header or another major is `incompatible`), then its handler. Any other request without a token, known path or not, still gets 401 before any 404, so an anonymous caller cannot probe which routes exist (FL5).
5. **The exact texts each side signs**, built by one helper, `signedText`, on both sides:
   - at enrolment, Fleet signs `fleet:<nonce>`, the nonce the node sent;
   - in the handshake, Fleet signs `fleet:<nonce>:<challenge>`, with the nonce from the node's hello;
   - the node signs `node:<challenge>`.
   Base64url holds no `:`, so no text of one kind can be read as another, and a node's signature never passes as Fleet's. Nonces are required, fresh per enrolment and per connection, base64url of 22 to 64 characters.
6. **Every connection is a mutual challenge** (`node-link/2`): hello (key, slots, harnesses, nonce) → Fleet's challenge with its signature → the node checks it against the pinned key and replies with its signature → welcome or refused. There is no stored bearer token and no mTLS. The handshake is a state machine with no transport on each side (`fleet-server/src/nodelink.ts`, `node-agent/src/link.ts`); FLOW-6 binds it to the WebSocket. The required nonce is a change older readers refuse, so the contract goes from `node-link/1.0` (FLOW-4) to `node-link/2.0`. No node ever spoke 1.0. `fleet-api` only gains the enrol shapes, so it goes to `1.1`.
7. **Each side reads what the other sends strictly, so each shape is a command** (ADR-0055): `NodeHandshake`, `NodeChallengeReply`, `NodeHeartbeat`, the one union `FleetToNode`, `FleetEnrolCodeRequest`, `FleetEnrolRequest`, and `FleetEnrolAnswer` (the node reads it strictly before it pins anything). `FleetEnrolCode` is an answer the Gateway only shows.

## Consequences

- An enrolled node holds its key and the pinned Fleet (`fleet.json`: URL, Fleet's key, its fingerprint, the machine's id), and nothing that could be replayed.
- **The limit without TLS (FL9).** Over `ws://` the signatures prove that both keys are present at the start of the link. They do **not** stop an active relay that forwards the messages unchanged, and they do not keep the traffic secret. Only `wss://` does that (US-5, the US-6 warning, the US-26 TLS guard).
- Losing `node.key` makes the machine a new one; the old entry stays until it is removed (FLOW-13). Losing `fleet.key` makes every node refuse Fleet until it is restored.
- **What the direction check does not prove.** `check:standard`'s `checkRequestDirections` scans only the request doors in `REQUEST_DOORS` (`packages/*/src/http.ts`, the Gateway's live stream, the engine's worker channel). Fleet's `enrol.ts` and `nodelink.ts`, and the node's `link.ts` and `cli.ts`, are not scanned. The marks of the shapes they read are proven by the contract tests (`packages/contracts/test/node-link.test.ts`, `fleet-api.test.ts`), which check each schema's `meta()` and `shapes.json`. Widening `REQUEST_DOORS` is a follow-up change to the checks package.
- `NodeEnvelope` is not read in this slice; FLOW-6 reads it strictly and marks it a command then. (See ADR-0066: this moved to FLOW-7.)

## Alternatives considered

- **mTLS**: proves both ends and the channel, but every node needs a certificate issued and renewed, and Fleet a CA; the code-and-key flow needs neither, and `wss://` still protects the channel.
- **A bearer token stored on the node**: simplest, but a copied token is the machine for as long as it lives, and Fleet must store something that can be replayed.
- **A `--fingerprint` flag beside the code**: the same check, but two things to copy instead of one, and an admin can drop the one that protects them.
- **The id as a hash of the PEM text**: easier to read, but CRLF line endings or a re-encoded file would make the same key a new machine.
