# Remit Host-Side Upgrade Runbook

Remit upgrades are host-side only. The app container does not pull images, restart Docker Compose,
or receive access to the Docker socket.

## Prerequisites

- Host shell access to the checkout that contains `docker-compose.yml`.
- Docker 24 or newer; `scripts/host/_check-prereqs.sh` checks the CLI version.
- Docker Compose v2 plugin form available as `docker compose`.
- The Remit compose stack is already running. If it is stopped, start it first with
  `docker compose up -d`, confirm it is healthy, then upgrade.
- The configured backup destination is reachable. For the default local destination, the
  `${REMIT_DATA_DIR:-./data}` volume must be writable and have enough space for a `.remitbak`
  archive, which carries the database and every stored file.
- The current image tag is known. The production compose file runs `ghcr.io/itslhuis/remit/app` and
  `ghcr.io/itslhuis/remit/worker` at `REMIT_IMAGE_TAG`, which defaults to `latest`.
- When `.env` sets `COMPOSE_PROFILES=with-proxy`, as the installer does for automatic HTTPS, every
  step below includes the Caddy container with no extra option.

## Before You Upgrade

Update the checkout to the release you are moving to (`git pull`, or `git checkout <tag>`) before
running the script. `docker-compose.yml`, `deploy/` and `scripts/host/` come from the checkout, not
from the images, and a release can change them.

Read [`CHANGELOG.md`](../../CHANGELOG.md) from the version you run to the version you are moving to.
`/settings/system` shows the running version under Instance details. Each release's **Upgrade
notes** name the database migrations it applies when the container starts and any action it needs.
Those migrations run during the restart step below, so anything a note asks you to do beforehand has
to be done before you run the script.

Remit does not check for new releases itself. Comparing the running version against the changelog is
how you learn that one exists.

## Quick Start

From any directory inside the Remit checkout:

```bash
bash scripts/host/upgrade.sh
```

Preview the commands without changing the instance:

```bash
bash scripts/host/upgrade.sh --dry-run
```

## What The Script Does

The script discovers the repository root, checks host prerequisites, and then runs the upgrade
sequence from the compose project directory:

1. Snapshot: `docker compose exec -T -w /app/apps/web worker pnpm remit:backup --yes`
2. Pull: `docker compose pull`
3. Audit signing key: `./scripts/host/_create-audit-signing-key.sh`
4. Restart: `docker compose up -d`
5. Health: `./scripts/host/_wait-for-health.sh`

The worker signs the audit log's checkpoints with a key Compose mounts into it alone, as the
`remit_audit_signing_key` secret, from `REMIT_AUDIT_SIGNING_KEY_PATH` (default
`./secrets/audit-signing.key`, outside the data directory). The installer creates that file, and the
worker refuses to start without a readable one, so step 3 repairs it before `docker compose up -d`
recreates the worker. A missing key is created: a base64 32-byte seed, mode `0600`, handed to the
image's `nextjs` user by a one-off `chown` in the app image. An existing key is never replaced; step
3 only gives it that owner and mode again. The step reads the path from `docker compose config`, so
it is the file Compose mounts, and stops without writing anything when that path is inside the data
directory or is a directory. `--dry-run` prints the step.

Step 3 is reached with the key missing only when the worker still runs with the key it mounted, or
when the backup is skipped by the double opt-in below: the backup in step 1 runs in the worker and
refuses without a readable key. In every other case the upgrade stops at step 1. Whether or not the
worker runs, do not leave a missing key to step 3: follow
[When The Audit Signing Key Is Missing](#when-the-audit-signing-key-is-missing) first, then upgrade.

`docker compose up` itself never creates the key. With no file at the secret's path, a Linux Docker
Engine stops `docker compose up` with
`invalid mount config for type "bind": bind source path does not exist: <path>`, exits non-zero and
creates nothing there. Docker Desktop instead creates an empty directory at the path and mounts it,
and the worker refuses to start: its log names `REMIT_AUDIT_SIGNING_KEY_FILE` and `EISDIR`.

Step 3 also creates the audit directory, `REMIT_AUDIT_DIR` (default `./audit`, beside the data
directory), when it is missing, and hands it and its `anchors.jsonl` to the image's user: the worker
appends the anchor log there and `app` mounts it read-only, and Docker would otherwise create it
owned by root, where the worker cannot write. It stops without writing anything when the directory
or the log is a symbolic link, the directory is not a directory or the log not a regular file, the
directory is inside the data directory or the key's directory or holds the data directory, or the
key is inside it.

The backup is mandatory. The only escape hatch is a double opt-in:

```bash
REMIT_ALLOW_UPGRADE_WITHOUT_BACKUP=1 bash scripts/host/upgrade.sh --skip-backup
```

Use that only when you already have a verified external snapshot. The host script has no other
prompts. The app container's `docker-entrypoint.sh` applies pending database migrations before it
starts the server, during `docker compose up -d`; the upgrade script does not run migrations itself.

## When The Audit Signing Key Is Missing

What to do depends on whether the instance ever had a key. If you are not sure, treat it as lost.

**The worker has run before, so the key is lost.** If you have a copy of the key file, first remove
the directory Docker Desktop may have left at its path, then put the copy there and run the commands
below, which keep it. Otherwise follow [Resetting A Lost Key](#resetting-a-lost-key). Do not run the
key script or the upgrade with no key in place: they would create a key that nothing endorses,
`remit:audit verify` would report tampering once the worker signs with it, and `rotate-key --lost`
would then refuse, because the file holds a key.

**The instance never had a key**, as on a host put together by hand whose worker never started.
Create it and start the stack. On Docker Desktop, first remove the directory it left at the key's
path (`rmdir secrets/audit-signing.key` at the default path):

```bash
bash scripts/host/_create-audit-signing-key.sh
docker compose up -d --force-recreate worker
docker compose up -d
```

The worker is recreated because a container Docker Desktop made with the directory cannot start with
the file in its place.

## Rollback

If the upgrade backup writes a new local `.remitbak`, the script prints that snapshot path. Use that
path as `<snapshot-file>` below.

```bash
docker compose stop app
export REMIT_IMAGE_TAG=<previous-tag>
docker compose pull app
docker compose up -d
docker compose exec -T -w /app/apps/web worker pnpm remit:restore "<snapshot-file>"
./scripts/host/_wait-for-health.sh
```

If you do not use `REMIT_IMAGE_TAG`, pin the app image reference in your compose file to the
previous known-good tag before `docker compose pull app`.

When the configured backup destination is remote, the backup step can complete without producing a
new local `.remitbak`; the script reports that no new local snapshot was detected. In that case,
restore from the configured remote URI, such as `remit://s3/remit-backups/...`, or from another
verified backup. If the backup was skipped, restore from your last verified backup instead of a
pre-upgrade snapshot.

## Rotating The Audit Signing Key

The secret is a read-only file in the worker, so `remit:audit rotate-key` cannot replace it there
and stops before it anchors anything. Run it once in a one-off worker container that mounts the
key's host directory writable and points the variable at it, as root because that directory belongs
to the host account. Running as root, it creates `<REMIT_AUDIT_DIR>/anchors.jsonl` owned by root
when the log does not exist yet. The key script then gives the new key and the anchor log back to
the image's user, and the restart loads the new key into the worker, which signs with the old one
until then:

```bash
docker compose run --rm --no-deps --user root -w /app/apps/web --entrypoint pnpm \
  --volume "$PWD/secrets:/run/remit-secrets" \
  --env REMIT_AUDIT_SIGNING_KEY_FILE=/run/remit-secrets/audit-signing.key \
  worker remit:audit rotate-key
bash scripts/host/_create-audit-signing-key.sh
docker compose restart worker
```

Use the directory and file name of `REMIT_AUDIT_SIGNING_KEY_PATH` when it is set.

### Resetting A Lost Key

When the key is lost, no old key can endorse the new one. `rotate-key --lost` records the change
instead, and `remit:audit verify` reports it as a warning. At the default path:

1. On Docker Desktop, remove the directory it may have left at the key's path:

   ```bash
   rmdir secrets/audit-signing.key
   ```

2. If nothing is at the path now, create an empty file, because Compose cannot mount a missing one.
   Leave a damaged key file as it is; the reset replaces it, and refuses one that still holds a key:

   ```bash
   mkdir -p -m 700 secrets
   : > secrets/audit-signing.key
   ```

3. Start the database, which the reset writes to, and reset the key:

   ```bash
   docker compose up -d --wait database
   docker compose run --rm --no-deps --user root -w /app/apps/web --entrypoint pnpm \
     --volume "$PWD/secrets:/run/remit-secrets" \
     --env REMIT_AUDIT_SIGNING_KEY_FILE=/run/remit-secrets/audit-signing.key \
     worker remit:audit rotate-key --lost
   ```

   Go on only when it prints `Signing key reset`.

4. Give the key to the worker's user, and start the worker with it:

   ```bash
   bash scripts/host/_create-audit-signing-key.sh
   docker compose up -d --force-recreate worker
   docker compose up -d
   ```

   `docker compose restart worker` does nothing when the worker has no container, and a plain
   `docker compose up -d` leaves a running worker on the key it started with. The last command
   starts whatever else is stopped.

## Troubleshooting

### Image Registry Unreachable

`docker compose pull` exits non-zero and the script stops before restarting the stack. Keep the
current stack running, fix registry credentials or network access, then rerun the upgrade.

### Backup Failure

The script stops before pulling images. Check the backup output for the failing destination. For
local backups, confirm the data directory is writable and has enough disk space. For S3-compatible
destinations, confirm the saved bucket, endpoint, region, and credentials in Remit settings.

### Migration Failure

The entrypoint runs migrations before the app starts. If migration fails, the new app container
exits or never becomes healthy. Review the app logs printed by the health wait, pin the previous
image tag, start the previous image, and restore the printed pre-upgrade snapshot if the database
was changed.

### Health Timeout

`_wait-for-health.sh` polls Docker Compose health for ten minutes by default; set
`REMIT_HEALTH_TIMEOUT_SECONDS` to give it longer. It waits through an `unhealthy` report, which
Docker gives about 80 seconds into any start while migrations are still running, and fails at once
only when the app container stops or restarts. On a failure or a timeout it prints
`docker compose logs --tail 50 app`. Use those logs to decide whether to wait, fix configuration, or
roll back; after a timeout the app may still be starting, and running the upgrade again is safe.

## Safety Boundaries

- No `remit:upgrade` package script exists.
- No Docker socket is mounted into the app container.
- Host scripts under `scripts/host/` are not copied into the runtime image.
- The pre-upgrade backup is mandatory unless both `--skip-backup` and
  `REMIT_ALLOW_UPGRADE_WITHOUT_BACKUP=1` are present.

## Execution

`scripts/host/__tests__/upgrade.test.ts` runs `upgrade.sh` with a stubbed `docker` and checks the
sequence (backup, pull, signing key, restart, health), that an existing key is kept, the refusals,
and the failure stops. Nothing executes an upgrade against a real stack, a migration during one, or
the rollback procedure above.
