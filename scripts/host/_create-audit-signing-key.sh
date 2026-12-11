#!/usr/bin/env bash
set -euo pipefail

# Git Bash and MSYS2 rewrite any argument that looks like a POSIX path into a Windows one before
# calling a native program, which would turn the container path in the `chown` below into a host
# path. Every path this script hands Docker after `:` is a container path, so the rewrite is off.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

dry_run=0
pull_policy=missing
key_temp_file=""

show_help() {
  cat <<'USAGE'
Usage: bash scripts/host/_create-audit-signing-key.sh [--pull missing|never] [--dry-run] [--help]

Creates the audit signing key docker-compose.yml hands the worker as the remit_audit_signing_key
secret, when the file does not exist yet. An existing key is never replaced: checkpoints it signed
are verified against it.

The file is REMIT_AUDIT_SIGNING_KEY_PATH, from the environment or else from .env, as Compose reads
it, and ./secrets/audit-signing.key otherwise; a relative path is under the current directory. It
holds a 32-byte seed, base64, and is made readable only by the image's `nextjs` user.

Options:
  --pull POLICY   Compose pull policy for the container that sets the owner (default: missing).
  --dry-run       Print what would be done without doing it.
  --help          Print this help text.
USAGE
}

usage_error() {
  echo "[audit-key] $1" >&2
  echo "" >&2
  show_help >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pull)
      if [ "$#" -lt 2 ]; then usage_error "--pull needs missing or never."; fi

      case "$2" in
        missing | never) pull_policy=$2 ;;
        *) usage_error "--pull needs missing or never." ;;
      esac

      shift
      ;;
    --dry-run)
      dry_run=1
      ;;
    --help)
      show_help
      exit 0
      ;;
    *)
      echo "[audit-key] unknown option: $1" >&2
      echo "" >&2
      show_help >&2
      exit 2
      ;;
  esac
  shift
done

say() {
  echo "[audit-key] $*"
}

fail() {
  echo "[audit-key] $1" >&2
  shift

  for line in "$@"; do
    echo "[audit-key]   $line" >&2
  done

  exit 1
}

cleanup() {
  if [ -n "$key_temp_file" ] && [ -e "$key_temp_file" ]; then
    rm -f "$key_temp_file"
  fi
}

trap cleanup EXIT

# The precedence Compose gives the variable it interpolates into the secret's `file`: the shell's
# value first, then the last assignment in .env, then the default in docker-compose.yml.
configured_key_path() {
  local from_env_file=""

  if [ -n "${REMIT_AUDIT_SIGNING_KEY_PATH:-}" ]; then
    printf '%s' "$REMIT_AUDIT_SIGNING_KEY_PATH"
    return 0
  fi

  if [ -f .env ]; then
    from_env_file=$(sed -n 's/^REMIT_AUDIT_SIGNING_KEY_PATH=//p' .env | tail -n 1)
    from_env_file=${from_env_file%\"}
    from_env_file=${from_env_file#\"}
    from_env_file=${from_env_file%\'}
    from_env_file=${from_env_file#\'}
  fi

  printf '%s' "${from_env_file:-./secrets/audit-signing.key}"
}

# The format `apps/web/lib/auditChain/signingKey.ts` reads: 32 bytes in base64, 43 characters and
# one `=`, the last character carrying no stray bits. openssl first, /dev/urandom second; both read
# the kernel CSPRNG, and the shape check turns a broken tool into a failure rather than a short key.
random_seed() {
  local value

  if command -v openssl >/dev/null 2>&1; then
    value=$(openssl rand -base64 32)
  else
    value=$(head -c 32 /dev/urandom | base64 | tr -d '\n')
  fi

  if ! printf '%s' "$value" | grep -Eq '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$'; then
    fail "Could not generate the audit signing key." "Check that openssl or /dev/urandom works on this host."
  fi

  printf '%s' "$value"
}

key_path=$(configured_key_path)

case "$key_path" in
  /*) ;;
  *) key_path="$PWD/${key_path#./}" ;;
esac

if [ -e "$key_path" ]; then
  say "keeping the existing audit signing key at $key_path."
  exit 0
fi

chown_command=(docker compose run --rm --no-deps --pull "$pull_policy" --user root --entrypoint chown
  --volume "$key_path:/run/remit-audit-signing-key" app nextjs:nodejs /run/remit-audit-signing-key)

if [ "$dry_run" = "1" ]; then
  say "dry run: generate the audit signing key at $key_path (openssl rand -base64 32, mode 0600)"
  say "dry run: ${chown_command[*]}"
  exit 0
fi

key_directory=$(dirname -- "$key_path")

if [ ! -d "$key_directory" ]; then
  mkdir -p -- "$key_directory"
  chmod 700 "$key_directory"
fi

seed=$(random_seed)

umask 077
key_temp_file=$(mktemp "$key_directory/.audit-signing.key.XXXXXX")
printf '%s\n' "$seed" >"$key_temp_file"

# `ln` refuses an existing target, so a key that appeared meanwhile is kept rather than replaced,
# which `mv` would do silently.
if ! ln -- "$key_temp_file" "$key_path" 2>/dev/null; then
  fail "$key_path appeared while the key was being created; it was left untouched."
fi

rm -f "$key_temp_file"
key_temp_file=""

# The worker reads the secret as the image's unprivileged user, and a file secret keeps its host
# owner and mode. Running chown inside the app's own image names that user without this script
# knowing its uid, and needs no sudo on the host. A key the worker cannot read is removed again, so
# the next run creates it afresh instead of keeping a file no container can use.
set +e
"${chown_command[@]}"
chown_status=$?
set -e

if [ "$chown_status" -ne 0 ]; then
  rm -f "$key_path"
  fail "Could not give the audit signing key to the image's nextjs user (exit code $chown_status)." \
    "The key was removed again; fix the cause and run this again."
fi

say "created the audit signing key at $key_path, readable only by the worker's user."
