# Audit chain operations

An operator keeps the audit chain's evidence continuous through the two events that would otherwise
break it: a change of the key that signs its checkpoints, and a move of the database to another
PostgreSQL cluster. `pnpm remit:audit rotate-key` replaces the signing key with one the old key
endorses, `rotate-key --lost` replaces a key that is gone with one nothing endorses, and
`pnpm remit:audit adopt` lets the sealer carry on after a move. Each runs in the worker container,
where the key is, and each is audited as the `host_cli` actor `remit:audit`. The chain itself is
`audit-sealing`; how verification judges keys and epochs is `audit-verification`.

## Status

draft

## Requirements

### Requirement: A rotated key is endorsed by the key it replaces

`rotate-key` SHALL write the new seed beside the key file, have the current key sign a forced
checkpoint of the chain's head whose signed body names the new key's id (`endorses`), store the new
public key and an `audit.signing_key.rotated` entry naming both key ids and that checkpoint in the
same transaction, anchor the checkpoint, and only then move the new seed over the key file, so the
old seed is gone and the file never holds a mix of the two. A run with nothing sealed or whose lock
a restore holds SHALL change nothing, remove the staged seed and exit `2`; a seed a stopped run left
beside the key file SHALL be replaced. A run that cannot read the current key SHALL fail, naming
`rotate-key --lost`. Verification SHALL trust the new key from the endorsing line on, with no
finding.

#### Scenario: An endorsed rotation

- WHEN the operator rotates the key, and the restarted worker signs the next checkpoint with it
- THEN the anchor log holds the old key's checkpoint naming the new key and the new key's after it,
  the entry names both keys and the checkpoint, and verification exits `0` with no finding

#### Scenario: Nothing sealed yet

- WHEN the operator rotates the key before any seal exists
- THEN the key file is unchanged, no staged seed is left and the command exits `2`

<!-- prettier-ignore -->
Enforced by: `apps/web/scripts/core/auditChain/__tests__/rotateKey.integration.test.ts` `apps/web/lib/auditChain/__tests__/signingKey.test.ts` `apps/web/features/auditChain/services/__tests__/checkpoint.test.ts` `apps/web/features/auditChain/services/__tests__/verifyAnchors.test.ts`

### Requirement: A lost key is replaced by an unendorsed one, announced by a key_reset line

`rotate-key --lost` SHALL replace the key only when the key file is missing or holds no seed, and
SHALL refuse, changing nothing, while it holds a key, which must be rotated, or cannot be read for
another reason, as it may still hold one. It SHALL store the new public key and an
`audit.signing_key.reset` entry naming the new key's id, append a `key_reset` line signed by the new
key naming that key, the chain and the time, move the new seed into the key file, and take a
checkpoint signed by the new key. Verification SHALL report the change as the warning
`anchor_key_reset`, never as tampering.

#### Scenario: A lost-key reset

- WHEN the key file is deleted and the operator runs `rotate-key --lost`
- THEN the log holds the `key_reset` line and the new key's checkpoint, the entry names the new key,
  and verification exits `0` with only the `anchor_key_reset` warning

#### Scenario: The key is not lost

- WHEN the key file still holds a key
- THEN `--lost` fails, naming `rotate-key`, and writes no entry

<!-- prettier-ignore -->
Enforced by: `apps/web/scripts/core/auditChain/__tests__/rotateKey.integration.test.ts` `apps/web/lib/auditChain/__tests__/signingKey.test.ts`

### Requirement: A database moved to another cluster is adopted as a new epoch

`adopt` SHALL first run a full verification, audited and checkpointed as any verify run, and SHALL
adopt nothing unless it verified, exiting `1` on tampering and `2` when it could not verify. It
SHALL exit `2`, adopting nothing, when the sealer's horizon is not below the current epoch's last
seal or a restore holds the sealer's lock. Otherwise it SHALL, in one transaction under the sealer's
lock, write an `audit.chain.adopted` entry naming the new epoch and its first seal, and seal into
the next epoch every committed row no seal holds, whatever its transaction id, under this cluster's
horizon; it SHALL then take and anchor a checkpoint and exit `0`. An entry the encoding refuses
SHALL roll the adoption back. The sealer SHALL seal on from the new epoch.

#### Scenario: Adopt after a cluster move

- WHEN the last seal's horizon is above the cluster's, rows of the old cluster and of the new one
  wait unsealed, and the sealer has stopped with `horizon_behind_seal`
- THEN adopt verifies, seals all of them and its own entry into epoch 1, checkpoints it, the next
  pass seals in epoch 1, and verification exits `0` with no finding

#### Scenario: A tampered chain

- WHEN a sealed entry was edited before the operator adopts
- THEN adopt exits `1` and no seal of a new epoch exists

#### Scenario: Nothing moved

- WHEN the horizon is at or above the last seal's
- THEN adopt exits `2` and records no epoch

Enforced by: `apps/web/scripts/core/auditChain/__tests__/adopt.integration.test.ts`

## How it works

`apps/web/scripts/audit.ts` parses the operation (`scripts/core/auditChain/args.ts`) and runs
`runAuditRotateKey` (`scripts/core/auditChain/runRotateKey.ts`) or `runAuditAdopt`
(`scripts/core/auditChain/runAdopt.ts`); `format.ts` prints the result. The key file steps are
`stageAuditSigningKey`, `installAuditSigningKey`, `discardStagedAuditSigningKey` and
`assertAuditSigningKeyLost` in `apps/web/lib/auditChain/signingKey.ts`: the new seed is written to
`<key file>.next`, synced, and renamed over the key file. `takeEndorsingAuditCheckpoint` and
`anchorAuditKeyReset` (`apps/web/features/auditChain/checkpointWrites.ts`, through `server.ts`)
write under the anchor log's lock, as every checkpoint does, and insert their entry with
`insertAuditRowWithPostgres` on that lock's connection. `signCheckpoint` signs `endorses` into the
body and `signKeyReset` signs the `key_reset` body (`services/checkpoint.ts`);
`evidence_checkpoints.endorses_key_id` stores it, so the stored checkpoint re-verifies.
`adoptAuditEpoch` (`apps/web/features/auditChain/systemWrites.ts`) takes the sealer's lock with the
snapshot as a sealing pass does, retrying while a pass holds it, and seals with the pass's own
batching, minus the horizon filter. The entries are `apps/web/lib/audit/events.ts`.

## Decisions

### D1: The endorsement is a field of the signed checkpoint body

The old key endorses its successor by signing a checkpoint whose body names the new key id, so the
endorsement is stored and anchored like every checkpoint and cannot be moved onto another body. A
body without the field serializes as before, so no other checkpoint changes. Rejected: a separate
`key_rotation` line kind, which would anchor the endorsement only in the log and leave the database
and a backup's checkpoint without it.

### D2: The key file is replaced only after the change is anchored, and the old seed is not kept

The new seed waits in `<key file>.next` until the endorsing checkpoint or the `key_reset` line is
committed and anchored, so a run that stops before leaves the old key in place and a clean re-run; a
failed move after anchoring keeps the staged seed and names both paths. Verification needs only
public keys, so the old seed is deleted by the rename rather than kept. Rejected: a `.previous`
copy, which only prolongs the old key's exposure; writing the key file first, which could leave a
key nothing endorses in place.

### D3: The worker is restarted after a rotation, not reloaded

The worker reads the key once, when it starts (`features/auditChain/jobs.ts`), and keeps signing
with it until restarted; endorsing a key adds it to what verification trusts and retires none, so
those checkpoints still verify. Rejected: re-reading the key file on every checkpoint, which adds a
file read to every sealer tick for an operation run by hand.

### D4: Adoption seals every committed row it sees

Rows carried over from the old cluster hold transaction ids the new cluster may not reach for a long
time, so the horizon rule alone would leave them unsealed. Every transaction below the horizon has
ended and the snapshot sees what it committed, so the epoch's seals leave nothing below the horizon
behind, which their caught-up flag claims. Only the adoption's own watermark candidate counts: the
last seal's transaction id belongs to the old cluster. Rejected: adopting when nothing moved, which
would only reset what verification bounds by the earlier epoch.

## Known limits

- Rotation retires no key: a leaked old key still signs checkpoints verification trusts
  (`services/verifyAnchors.ts`)
- A recorded key change can be one whose anchoring failed: the `audit.signing_key.rotated` or
  `audit.signing_key.reset` entry and the new public key commit before the anchor line is appended,
  so a failed append leaves them while the staged seed is discarded, and a re-run records another
  change. The failure names the discarded key's id (`runRotateKey.ts`); verification never trusts
  that key, as no anchor line endorses or introduces it
- Replacing the key needs write access to the key file's directory. Where the key file is a
  read-only mount, such as a Compose file secret, `rotate-key` fails before anchoring if it cannot
  stage the new seed, or after anchoring names the staged seed to move by hand (`runRotateKey.ts`)
