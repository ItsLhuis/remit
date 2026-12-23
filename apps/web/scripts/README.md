# Scripts

This directory holds Remit's `pnpm remit:*` commands, which run against a real instance. This file
also covers the host-side shell scripts that install and upgrade it, which live in `scripts/host/`
at the repository root. Read this before adding or changing either. Developer workflow scripts
(`dev`, `services:*`, `database:test:*`, `version:*`) are out of scope.

What a command does, its prompts and its flags are in the code. Run `pnpm remit:<operation> --help`
for the flags of an operation that takes any; the parser and help text live in
`apps/web/scripts/core/<area>/args.ts`. `remit:reset-password` is interactive and has neither flags
nor `--help`. The operator view of install, upgrade, backup and restore is in `docs/operations/`.

## Naming and layout

A `remit:*` command has the same name in every place that mentions it:

| Place                       | Form                                                             |
| --------------------------- | ---------------------------------------------------------------- |
| `apps/web/package.json` key | `remit:<operation>`, lowercase, kebab-case                       |
| Entry point                 | `apps/web/scripts/<operation>.ts`, a thin `main()` over the core |
| Core logic                  | `apps/web/scripts/core/<area>/`                                  |
| Bundle                      | `apps/web/scripts/dist/<operation>.js`, built by tsup            |
| Run                         | `node ./scripts/dist/<operation>.js` via `pnpm`, from `apps/web` |

`apps/web/scripts/core/cli/` holds the shared prompt, bootstrap and exit helpers. Core code does not
import `next/*`, `react` or any client-only module. Business logic that is not specific to the
command belongs in `apps/web/features/<feature>/services/`. A command exits `0` on success and `1`
on failure.

## Promotion criteria

An operation becomes a `remit:<operation>` script in `apps/web/package.json` only when all of these
hold:

1. The compiled command runs end to end against a real Postgres and a real object store.
2. Its pure helpers have unit tests and its end-to-end behaviour has an integration test against the
   Dockerized test database (`.agents/rules/testing.md`).
3. `apps/web/tsup.scripts.config.ts` has an entry named exactly `<operation>`.
4. The runtime stage of `Dockerfile` has a `COPY` line for `apps/web/scripts/dist/<operation>.js`.
5. The documents that describe the command are accurate in the same change.

`tests/docs/packaging.test.ts` checks that `apps/web/package.json`,
`apps/web/tsup.scripts.config.ts` and `Dockerfile` agree. The build entry `migrate` is bundled and
copied but is not a `remit:*` command: `docker-entrypoint.sh` runs it before the web server starts
(see below).

## Execution context

Every operational command runs in exactly one place.

| Context      | Invocation                                                                                                                                    | Reaches                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| In-container | `docker compose exec app pnpm remit:<op>` (`backup`, `restore` and `audit`: `docker compose exec -T -w /app/apps/web worker pnpm remit:<op>`) | Database, encryption key, data volume and object store of the app      |
| Host-side    | `bash scripts/host/<op>.sh`                                                                                                                   | Image pulls, compose restarts, host volumes, everything outside Docker |

The in-container commands are the `remit:*` scripts in `apps/web/package.json`, which the root
`package.json` forwards with `pnpm --filter @remit/web`. The host-side scripts are
`scripts/host/install.sh` and `scripts/host/upgrade.sh`; they are POSIX shell, run from the checkout
that owns the compose project, and are not copied into the image. A leading underscore marks a
helper they share (`_check-prereqs.sh`, `_wait-for-health.sh`, `_create-audit-signing-key.sh`), not
an operator entry point.

### The upgrade boundary

- The app container never mounts the Docker socket, so a vulnerability in the application cannot
  reach the Docker daemon.
- Anything that pulls images or restarts the compose project runs on the host.
- Upgrade is `scripts/host/upgrade.sh`, run by an operator on the host. It calls the in-container
  backup (`docker compose exec -T -w /app/apps/web worker pnpm remit:backup --yes`), pulls images
  and restarts the stack. Pending database migrations run when the app container starts
  (`docker-entrypoint.sh`).
- There is no `remit:upgrade` script, and none may be added unless this model changes.

### Processes that are not commands

`apps/web/scripts/migrate.ts` is bundled by tsup like the commands but is never run by an operator.
It applies pending Drizzle migrations; `docker-entrypoint.sh` runs it before the web server starts
in the `app` image.

The background job consumer is its own package, `apps/worker`, with its own tsup bundle. It is the
`ENTRYPOINT` of the `worker` stage of `Dockerfile`, which `docker-compose.yml` builds for the
`worker` service; that service sets no `entrypoint:` of its own and never reaches
`docker-entrypoint.sh`. The process stays up until `SIGTERM` or `SIGINT`, so it does not follow the
exit-on-success rule above.

## Scheduled backups and the locks

The worker's scheduled backup (`apps/web/features/backups/jobs.ts`) runs the same pipeline as
`remit:backup`. Two PostgreSQL session advisory locks decide who may write archives:

- The backup lock (`apps/web/lib/backups/backupLock.ts`) is taken by the scheduled backup,
  `remit:backup`, `remit:restore` and a non-dry-run `remit:rotate-encryption-key`, for the whole
  run. The try-lock never waits: the scheduled backup skips that occurrence with a warning, the
  commands print the holder and exit `1`.
- The rotation lock (`apps/web/scripts/core/keyRotation/lock.ts`) is separate. The scheduled backup
  checks it first and skips while a rotation is running.

The operator view, including what a skip looks like, is in `docs/operations/BACKUP.md`.

## Key rotation

`pnpm remit:rotate-encryption-key` replaces `REMIT_ENCRYPTION_KEY`. The entry point is
`apps/web/scripts/rotate-encryption-key.ts`; the flow is
`apps/web/scripts/core/keyRotation/runRotation.ts`.

- Keys never come through argv. An interactive run prompts for the old and new key with masked
  input. An unattended run needs `REMIT_ALLOW_UNATTENDED_KEY_ROTATION=1` with both `REMIT_OLD_KEY`
  and `REMIT_NEW_KEY` (`readKeys.ts`).
- The old key is verified against the data before anything is written. A dry run stops after that
  and writes nothing.
- Without `--backup-file`, a pre-rotation `.remitbak` is written first with the old key. A supplied
  file is verified instead.
- The rotation rewrites the registered encrypted columns table by table, then re-encrypts the local
  and configured remote `.remitbak` archives. Each table is an audit step, so an interrupted run
  continues with `--resume`, and a new run is refused while an earlier trail is incomplete.
- It holds the backup lock for the whole run, so no backup is written or pruned while archives are
  re-encrypted, and the rotation lock around the table rewrite. It lets go of the rotation lock only
  while the pre-rotation backup runs, because that backup runs under the lock the rotation already
  holds.
- It does not rewrite `.env` or deployment configuration. The operator sets the new
  `REMIT_ENCRYPTION_KEY` and recreates the stack afterwards. It does not touch Better Auth-owned
  password hashes, TOTP secrets, backup codes or sessions.

## Audit signing key

`pnpm remit:generate-audit-signing-key --output <file>` writes a new Ed25519 key that signs the
audit log's checkpoints and prints its key id, never the key. The entry point is
`apps/web/scripts/generate-audit-signing-key.ts`; the file is written by `createAuditSigningKeyFile`
in `apps/web/lib/auditChain/signingKey.ts`.

- It needs no database and no environment. A relative `--output` is under the workspace root.
- It never overwrites a key file: a replaced key would sign checkpoints no earlier key endorsed.
  `pnpm remit:audit rotate-key` replaces one ("Audit chain operations"). `--if-missing` keeps an
  existing file and prints its key id, which is how `pnpm dev:setup` creates the development key at
  `secrets/audit-signing.key`.
- The worker reads the file `REMIT_AUDIT_SIGNING_KEY_FILE` names when it starts, and refuses to
  start without it. The web server never reads it, and `apps/web/lib/config/envSchema.ts` never
  declares it.

## Audit verification

`pnpm remit:audit verify [--since] [--anchor <archive|file>]... [--json]` checks the audit chain
(`openspec/specs/audit-verification/spec.md`). The entry point is `apps/web/scripts/audit.ts`; the
run is `apps/web/scripts/core/auditChain/runVerify.ts`.

- Unlike the other commands, `remit:audit` does not exit `1` for any failure: `0` verified, `1`
  tampering found, `2` could not verify, including a command line it cannot read and an `--anchor`
  it cannot open.
- It reads `<REMIT_AUDIT_DIR>/anchors.jsonl` and each `--anchor`. An archive needs the
  `REMIT_ENCRYPTION_KEY` that wrote it and is read in full before it counts.
- A verified run takes a checkpoint, which needs the key `REMIT_AUDIT_SIGNING_KEY_FILE` names. With
  no readable key it still verifies and warns that it took no checkpoint.
- `--json` prints `AuditVerifyReport` (`runVerify.ts`): `outcome`, `exitCode`, `findings` (each with
  `code`, `severity`, `seq`, `sealNo`, `checkpointNo`, `anchor`, `line` and `count`, null when they
  do not apply; integers that can pass a safe integer are decimal strings), `since`, `checked`,
  `head` and `checkpoint`. The codes and their severities are `FINDING_SEVERITY` in
  `apps/web/features/auditChain/services/verify.ts`.
- Every run writes one `audit.verify.completed` entry as `host_cli` `remit:audit`; a run an error
  stops writes it with the outcome `failed` when the database still takes the write.

## Audit chain operations

`pnpm remit:audit rotate-key [--lost]` and `pnpm remit:audit adopt`
(`openspec/specs/audit-chain-operations/spec.md`) sign with the key `REMIT_AUDIT_SIGNING_KEY_FILE`
names, so they run where the worker runs. The runs are
`apps/web/scripts/core/auditChain/runRotateKey.ts` and `runAdopt.ts`; each writes its entry as
`host_cli` `remit:audit`.

- `rotate-key` has the current key sign a checkpoint that endorses a new key, then replaces the key
  file with the new key. The old seed is not kept. The new seed waits in `<key file>.next` until the
  checkpoint is anchored, so a run that stops before leaves the old key in place, and a re-run
  replaces the leftover. A move that fails after anchoring names the staged file to move by hand.
  With nothing sealed yet it changes nothing.
- `rotate-key --lost` is for a key file that is gone or holds no seed; it refuses one that still
  holds a key, or that it cannot read. The new key signs a `key_reset` line, which verify reports as
  a warning, then a checkpoint. It changes nothing while a restore holds the sealer's lock.
- Restart the worker after either: it reads the key only when it starts, and signs with the old key
  until then. Verification trusts both.
- `adopt` is for a database moved to another PostgreSQL cluster, after which the sealer stops with
  `horizon_behind_seal`. It runs a full `verify` first and adopts nothing unless it verified; then
  it starts a new epoch on this cluster that seals every row waiting, and takes a checkpoint. It
  refuses when the database has not moved.
- Exit codes: `rotate-key` `0` replaced, `2` not; `adopt` `0` adopted, `1` verify found tampering,
  `2` nothing adopted otherwise. An invalid command line and a run an error stops exit `2`.

## Backups and the audit chain

An archive of `remit:backup` or the scheduled backup carries a checkpoint of the audit chain, taken
before `pg_dump` and signed with the key `REMIT_AUDIT_SIGNING_KEY_FILE` names; both refuse where no
key is readable. `remit:restore` needs the key too, to sign its `fork` line. The pre-restore
snapshot and the pre-rotation backup record the newest stored checkpoint and need no key
(`apps/web/scripts/core/archive/README.md`, "The audit checkpoint").

## Seeded demo data

`pnpm remit:seed-demo` produces the same records for the same seed, except for public document
tokens. Those are bearer credentials on a real port, so `apps/web/scripts/core/seedDemo/plan.ts`
mints them from the CSPRNG on every run. A document that describes the seed as repeatable must name
that exception (`tests/docs/demoSeeding.test.ts`).
