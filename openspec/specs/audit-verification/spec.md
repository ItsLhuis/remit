# Audit verification

An operator runs `pnpm remit:audit verify` to prove that the audit log is complete and unaltered: it
recomputes every sealed entry, seal and chain link, checks every signed checkpoint and the keys that
signed them, and compares the database with the anchor log kept outside it, and with any further
anchor the operator names. It reports edits, deletions, truncation and a database rolled back
outside `remit:restore` as tampering, and a stalled sealer as a warning. The chain it checks is the
one `audit-sealing` builds.

## Status

verified

## Requirements

### Requirement: Verification exits by what it found

The system SHALL exit `0` when nothing contradicts the chain, `1` when anything does, and `2` when
nothing does but some evidence could not be checked or the command line could not be read; a warning
SHALL never change the exit code. It SHALL print a summary, or with `--json` one object whose
findings each carry the same fields, null when they do not apply.

#### Scenario: A chain nobody touched

- WHEN the operator verifies a chain whose entries, seals and checkpoints all recompute
- THEN the command exits `0` with no finding

#### Scenario: Tampering found

- WHEN a sealed entry was edited
- THEN the command exits `1`

<!-- prettier-ignore -->
Enforced by: `apps/web/scripts/core/auditChain/__tests__/auditVerify.integration.test.ts` `apps/web/features/auditChain/services/__tests__/verify.test.ts` `apps/web/scripts/core/auditChain/__tests__/args.test.ts`

### Requirement: Every sealed entry and seal is recomputed

The system SHALL recompute each sealed entry's hash under the encoding version it was sealed with
and report by its `seq` an entry that differs or no longer encodes as edited, and one that is gone
as deleted. It SHALL report a seal whose records no longer match its count, range or digest, a
missing seal number, records whose seal is gone, an epoch that goes back, and a chain hash that does
not follow from the seal before it. An entry sealed under an encoding version the build does not
know SHALL leave the run unable to verify.

#### Scenario: An edited entry

- WHEN a superuser rewrites a sealed entry's metadata around the insert-only guard
- THEN the run reports `row_edited` with that entry's `seq` and its seal

#### Scenario: A deleted entry

- WHEN a superuser deletes a sealed entry
- THEN the run reports `row_deleted` with its `seq`

#### Scenario: A deleted seal

- WHEN a superuser deletes a seal between two others
- THEN the run reports the seal number missing and the records it left behind

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/verify.integration.test.ts` `apps/web/features/auditChain/services/__tests__/verify.test.ts`

### Requirement: Late and slipped-in entries are found

The system SHALL report as tampering an entry sealed after a seal that must have held it: one whose
transaction ended below the horizon of a sealing pass that caught up, or below the previous seal's
horizon at or below its last `seq`. It SHALL search the whole of `audit_logs` for entries no seal
holds and report as tampering every one at or below the sealer's watermark.

#### Scenario: An entry inserted with an old transaction id

- WHEN a superuser inserts an entry carrying the transaction id of one already sealed, and the
  sealer seals it
- THEN the run reports `row_late` with its `seq`

#### Scenario: A pass stopped on an entry it could not encode

- WHEN a pass seals up to an entry the encoding refuses, the entry is fixed, and a later pass seals
  it and the entries after it
- THEN the run reports no `row_late`, though their transactions ended below the first pass's horizon

#### Scenario: An entry slipped in below the watermark

- WHEN a superuser inserts an entry with a `seq` below the watermark that no entry took
- THEN the run reports `row_unsealed_below_watermark` with its `seq`, though no pass will seal it

Enforced by: `apps/web/features/auditChain/__tests__/verify.integration.test.ts`

### Requirement: A stalled sealer is a warning

The system SHALL warn, naming the oldest and counting every unsealed entry, when an entry has waited
five minutes or more to be sealed, and SHALL warn by `seq` of each unsealed entry the current
encoding refuses, without failing the run.

#### Scenario: Entries wait behind a stopped sealer

- WHEN an entry written ten minutes ago is unsealed, beside one whose metadata spells a number
  non-canonically
- THEN the run is verified with a `sealer_stalled` and a `row_unencodable` warning

Enforced by: `apps/web/features/auditChain/__tests__/verify.integration.test.ts`

### Requirement: Checkpoints and anchors are compared with the chain

The system SHALL verify each stored checkpoint under the stored key it names and each anchored one
under the key its line carries, bound to the key id its body names, and SHALL report a checkpoint
whose seal is gone, rewritten, counted differently or of another chain, and a missing checkpoint
number. An anchored checkpoint the database never held whose seal it lacks SHALL be reported as a
database rolled back outside `remit:restore`. An anchored checkpoint the database does not reproduce
SHALL instead be a warning only when a trusted `fork` line after it names it as superseded: its seal
number is above the fork's restored checkpoint (with none, at or above the fork's first seal) and at
most the fork's superseded checkpoint. Anchor lines SHALL be read before the database snapshot is
taken.

#### Scenario: A tail truncated after an anchored checkpoint

- WHEN a superuser deletes the seals, records and entries an anchored checkpoint covers
- THEN the run reports `checkpoint_seal_absent` against the anchor line

#### Scenario: An older database with no fork line

- WHEN the database is put back to its state before the last anchored checkpoint by other means
- THEN the run reports `database_rolled_back` against that checkpoint's line and nothing else

#### Scenario: A restore explained by a fork line

- WHEN a trusted `fork` line follows the checkpoints the database no longer holds and names them
- THEN the run warns `anchor_forked` with how many it explains

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/verify.integration.test.ts` `apps/web/features/auditChain/services/__tests__/verifyAnchors.test.ts` `apps/web/scripts/core/restore/__tests__/auditAnchor.integration.test.ts`

### Requirement: A key is trusted only where the database and the anchor log agree

The system SHALL trust, in each anchor, the key of its first line, a later key once a checkpoint
line signed by a trusted key endorses it, with no finding, and a key a signed `key_reset` line
introduces, which is a warning; a key that appears with none of these SHALL be reported as an
unendorsed change, and its endorsements SHALL count for nothing. An anchored key the database's
`audit_signing_keys` does not hold, and a stored checkpoint under a key the instance's anchor log
does not trust, SHALL be tampering. A `fork` line SHALL count only under a trusted key.

#### Scenario: An endorsed rotation

- WHEN the old key's checkpoint endorses the new key and the new key signs the next one
- THEN the run reports nothing about the keys

#### Scenario: The key changes with no endorsement and no key_reset line

- WHEN an anchor line is signed by a key no earlier line endorsed
- THEN the run reports `anchor_key_unendorsed` once for that key, and the lines it signed prove
  nothing

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/services/__tests__/verifyAnchors.test.ts` `apps/web/scripts/core/auditChain/__tests__/rotateKey.integration.test.ts`

### Requirement: The anchor itself is checked

The system SHALL report a line whose hash link breaks as tampering and still use the lines before
it, and SHALL leave the run unable to verify when an anchor ends in an incomplete line, when the
database holds checkpoints and an anchor holds no line, and when `--anchor` names an archive that
carries no checkpoint (taken before anything was sealed). An archive that carries one SHALL anchor
it as a source of one line, whose key is that source's trust root. An `--anchor` that cannot be read
SHALL stop the run before the chain is read, with an `anchor_unreadable` finding that names its path
and exit `2`.

#### Scenario: An archive with no checkpoint

- WHEN the operator passes a `.remitbak` archive that carries no checkpoint with `--anchor`
- THEN its whole payload is authenticated and the run reports `anchor_unanchored`

#### Scenario: An anchor file that does not exist

- WHEN the operator passes a path with nothing at it
- THEN the run reports `anchor_unreadable` with that path, exits `2` and is audited once

<!-- prettier-ignore -->
Enforced by: `apps/web/scripts/core/auditChain/__tests__/auditVerify.integration.test.ts` `apps/web/features/auditChain/services/__tests__/verifyAnchors.test.ts`

### Requirement: Since verifies only after a trusted checkpoint

With `--since`, the system SHALL recompute only the seals after the newest anchored checkpoint the
database still holds and reproduces, starting from that checkpoint's chain hash, and SHALL still
check every checkpoint, anchor and unsealed entry. With no such checkpoint it SHALL check every
seal.

#### Scenario: Two seals, one anchored

- WHEN the first seal is anchored and a second follows
- THEN `--since` checks only the second seal and its entries

Enforced by: `apps/web/features/auditChain/__tests__/verify.integration.test.ts`

### Requirement: A verified run is checkpointed and every run is audited

After a verified run the system SHALL take a signed checkpoint of the chain's head, waiting for a
sealing pass to finish, and anchor it; it SHALL take none after a run that found tampering or could
not verify. A run with no readable signing key SHALL verify all the same and warn that it took no
checkpoint. Every run SHALL write one `audit.verify.completed` entry as the `host_cli` actor
`remit:audit`, with its outcome, what it checked, the codes it found and the checkpoint it took. A
run an error stops SHALL still fail with that error, and SHALL write the entry with the outcome
`failed` as far as the database still takes it.

#### Scenario: A verified run

- WHEN a run verifies
- THEN it takes and anchors checkpoint `0` and the entry names it

#### Scenario: A tampered chain

- WHEN a run finds tampering
- THEN no checkpoint is stored and the entry records `tampering` and the codes found

#### Scenario: A run stopped by an error

- WHEN reading the instance's anchor log fails
- THEN the run fails with that error and the entry records `failed`

<!-- prettier-ignore -->
Enforced by: `apps/web/scripts/core/auditChain/__tests__/auditVerify.integration.test.ts`

## How it works

`apps/web/scripts/audit.ts` parses the command line (`scripts/core/auditChain/args.ts`), then loads
the database and runs `runAuditVerify` (`scripts/core/auditChain/runVerify.ts`). `loadAnchorSources`
(`scripts/core/auditChain/anchorSources.ts`) reads the anchor log (`readAnchorLogText` in
`apps/web/lib/auditChain/anchorLog.ts`) and each `--anchor`, telling an archive by its magic bytes
and authenticating it with the restore readers. `verifyAuditChain`
(`apps/web/features/auditChain/queries.ts`, through `server.ts`) reads the anchors first, then reads
seals, records, entries, keys and checkpoints in one REPEATABLE READ, read-only transaction, which
holds no transaction id and never holds back the sealer's horizon. Entries are read through
`AUDIT_ROW_COLUMNS` (`auditRowColumns.ts`), the select the sealer uses. The pure checks are
`services/verify.ts` (seal links, records, completeness, unsealed entries, outcome) and
`services/verifyAnchors.ts` (checkpoints, anchors, key trust). A verified run takes a checkpoint
with `takeForcedAuditCheckpoint` (`checkpointWrites.ts`) under the key `loadAuditSigningKey` reads,
and writes its entry through `writeOperationalAudit`. `runAuditVerify` turns an `AnchorSourceError`
into the `anchor_unreadable` finding; on any other error it writes the `failed` entry, dropping a
failure to write it, and rethrows. `format.ts` prints the summary; the finding codes are
`FINDING_SEVERITY` in `services/verify.ts`.

## Decisions

### D1: Completeness is bounded by what a pass provably sealed

A sealing pass writes several seals under one horizon, and a pass that stops on its time budget or
on an entry it cannot encode leaves entries below its horizon for the next, so "no entry below a
seal's horizon appears in a later seal" does not hold of a correct sealer. A later seal may not hold
an entry below the previous seal's horizon at or below its last `seq`, which that seal's batch
covered, nor any entry below the horizon of a pass that caught up, which the sealer records on that
pass's last seal (`audit-sealing`). Rejected: the bare horizon rule, which reports every batched
pass; inferring a caught-up pass from a last seal holding fewer than `SEAL_BATCH_SIZE` entries,
which reads a pass stopped on an unencodable entry as caught up and reinterprets every earlier seal
when the batch size changes.

### D2: A checkpoint is taken only after a verified run

A checkpoint signs the head as it stands, so one taken over a truncated or rewritten head would
anchor what verification just found. Rejected: a checkpoint after every run.

### D3: A missing key is a warning

Verifying needs no secret, so a run without the key, such as one checking a copy away from the
worker, still verifies and exits by what it found, and warns that it took no checkpoint. Rejected:
exit `2`, which would make a correct chain fail wherever the key is deliberately absent.

### D4: A fork names the range it supersedes

A `fork` line names the archive's checkpoint, the newest checkpoint the log held, the new epoch and
its first seal, and the pre-restore snapshot (`signFork`, `explainsCheckpoint` in
`services/checkpoint.ts`). It explains only the checkpoints between the first two, so a checkpoint
the restore kept and the database later lost is still tampering. Rejected: explaining every earlier
checkpoint, which hid later truncation; listing each superseded one, which grows with the archive's
age.

### D5: Trust starts from the anchor log, not from the line being checked

The anchor log is outside the database, so its first key is the root of trust: a checkpoint or
`fork` line counts only under a key the log already trusts, and that key must also be in
`audit_signing_keys`, and a new key is trusted once such a checkpoint endorses it. A `key_reset`
line is the one exception: it is trusted on its own signature, as a key reset after a lost key has
no older key to endorse it, which leaves GAP-137. Rejected: trusting the key any checkpoint or
`fork` line carries, which would let anyone who can write a line sign it.

## Known limits

- GAP-137: a `key_reset` line is trusted on its own signature, as `rotate-key --lost` needs, and a
  `fork` line under any trusted key explains every anchored checkpoint before it, whatever that
  checkpoint names (`services/verifyAnchors.ts`). Someone who can write the database around its
  guards and append to the anchor log, without the signing key, can therefore do what `--lost` does:
  sign a `key_reset` with a key of their own, add that key to `audit_signing_keys`, rewrite entries,
  seals and checkpoints under it and append a `fork` line naming the range they rewrote, and the run
  exits `0` with warnings only. Only an `--anchor` copy kept off the host, which lacks the appended
  lines, reports it
- GAP-138: a fork explains checkpoints only in its own source: an `--anchor` archive taken after the
  restored one and before the restore is reported as a rollback (`services/verifyAnchors.ts`)
- GAP-139: stalled-sealer warnings use a fixed five-minute threshold (`STALLED_AFTER_MICROS` in
  `services/verify.ts`)
- GAP-192: the reason an `--anchor` could not be read is dropped, and the finding's text does not
  name an archive written by a newer app version (`apps/web/scripts/core/auditChain/runVerify.ts`)
