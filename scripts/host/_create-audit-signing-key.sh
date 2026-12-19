#!/usr/bin/env bash
set -euo pipefail

# Git Bash and MSYS2 rewrite any argument that looks like a POSIX path into a Windows one before
# calling a native program, which would turn the container path in the owner command below into a
# host path. Every path this script hands Docker after `:` is a container path, so the rewrite is
# off.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

dry_run=0
pull_policy=missing
key_temp_file=""

# Root inside the app's own image names the `nextjs` user without this script knowing its uid, and
# needs no sudo on the host. The mode is set there too: an existing key may already belong to that
# user, and the host account running this script could not change it then.
key_owner_script='chown nextjs:nodejs /run/remit-audit-signing-key && chmod 600 /run/remit-audit-signing-key'

# `app` mounts `<data>/audit` read-only over its data mount, so Docker creates that directory owned
# by root when it is missing, and the worker could not append the anchor log to it. The same
# container hands it to the image's user; it is a host path only when the data directory is one.
audit_directory_script='chown nextjs:nodejs /run/remit-audit-directory && '
audit_directory_volume=()

show_help() {
  cat <<'USAGE'
Usage: bash scripts/host/_create-audit-signing-key.sh [--pull missing|never] [--dry-run] [--help]

Creates the audit signing key docker-compose.yml hands the worker as the remit_audit_signing_key
secret, when the file does not exist yet, and makes an existing one readable only by the image's
`nextjs` user again. An existing key's content is never replaced: checkpoints it signed are verified
against it.

The file is the one `docker compose config` names for the secret, from REMIT_AUDIT_SIGNING_KEY_PATH
(default ./secrets/audit-signing.key) as Compose resolves it from the environment and .env. It holds
a 32-byte seed, base64. A key path inside the data directory the app service mounts is refused, and
so is a path that exists but is not a regular file.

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

# Prints the secret's file and the app's /app/data source from `docker compose config --format
# json`, one per line. Compose has already applied the shell environment, .env (comments, quotes,
# `export`, CRLF, `${VAR}`) and the defaults, so these are the paths it mounts. No JSON tool is
# assumed on the host: Compose prints the document indented by two spaces per level, as
# `project_name` in install.sh also relies on, and each wanted value is a string on its own line.
# Only the `\\`, `\"` and `\/` escapes are decoded; a path that needs any other prints nothing, so
# the caller refuses it rather than use a wrong path.
compose_paths() {
  awk '
    function decode(text,    out, i, character) {
      out = ""

      for (i = 1; i <= length(text); i++) {
        character = substr(text, i, 1)

        if (character == "\\") {
          i++
          character = substr(text, i, 1)

          if (character != "\\" && character != "\"" && character != "/") unreadable = 1
        }

        out = out character
      }

      return out
    }

    function string_value(line) {
      sub(/^ *"[a-z]+": "/, "", line)
      sub(/",?$/, "", line)

      return decode(line)
    }

    /^  [}\]]/ { section = "" }
    /^  "secrets": \{$/ { section = "secrets" }
    /^  "services": \{$/ { section = "services" }
    /^    [}\]]/ { in_key = 0; in_app = 0 }
    section == "secrets" && /^    "remit_audit_signing_key": \{$/ { in_key = 1 }
    section == "services" && /^    "app": \{$/ { in_app = 1 }
    in_key && /^      "file": "/ { key_file = string_value($0) }
    in_app && /^          "source": "/ { source = string_value($0) }
    in_app && /^          "target": "\/app\/data",?$/ { data_source = source }

    END {
      if (unreadable) exit 0

      print key_file
      print data_source
    }
  '
}

# Compose on Windows answers with drive paths; Git Bash reads them through `cygpath`.
to_host_path() {
  case "$1" in
    [A-Za-z]:[\\/]*)
      if command -v cygpath >/dev/null 2>&1; then
        cygpath -u "$1"
        return 0
      fi
      ;;
  esac

  printf '%s' "$1"
}

# The path with every symbolic link resolved, for a path whose last parts may not exist yet: the
# nearest existing directory is resolved and the rest appended as written, which Compose has already
# made absolute and free of `.` and `..`.
real_path() {
  local path=$1
  local missing=""

  if [ -L "$path" ]; then
    path=$(readlink -f -- "$path")
  fi

  while [ ! -d "$path" ]; do
    missing="/$(basename -- "$path")$missing"
    path=$(dirname -- "$path")
  done

  printf '%s%s' "$(CDPATH='' cd -P -- "$path" && pwd -P)" "$missing"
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

key_owner_command() {
  local script=$key_owner_script

  if [ "${#audit_directory_volume[@]}" -gt 0 ]; then
    script="$audit_directory_script$script"
  fi

  docker compose run --rm --no-deps --pull "$pull_policy" --user root --entrypoint sh \
    "${audit_directory_volume[@]}" --volume "$1:/run/remit-audit-signing-key" app -c "$script"
}

if [ "$dry_run" = "1" ]; then
  say "dry run: docker compose config --format json, for the key path and REMIT_DATA_DIR as Compose resolves them"
  say "dry run: generate the audit signing key at that path unless a file is there (openssl rand -base64 32, mode 0600)"
  say "dry run: docker compose run --rm --no-deps --pull $pull_policy --user root --entrypoint sh --volume <data directory>/audit:/run/remit-audit-directory --volume <key path>:/run/remit-audit-signing-key app -c '$audit_directory_script$key_owner_script'"
  exit 0
fi

# The JSON holds every interpolated secret in .env, so it stays in this pipe and is never printed.
if ! compose_output=$(docker compose config --format json 2>/dev/null | compose_paths); then
  compose_output=""
fi

key_path=$(to_host_path "$(printf '%s\n' "$compose_output" | sed -n 1p)")
data_path=$(to_host_path "$(printf '%s\n' "$compose_output" | sed -n 2p)")

case "$key_path" in
  /*) ;;
  *)
    fail "Could not read the path of the remit_audit_signing_key secret from docker compose config." \
      "Run docker compose config --quiet to see why, and set REMIT_AUDIT_SIGNING_KEY_PATH to a plain path."
    ;;
esac

# `app` mounts the data directory, and the web server must never hold the key. A data directory
# that is a named volume rather than a host path holds no host file, so there is nothing to compare.
case "$data_path" in
  /*)
    key_real_path=$(real_path "$key_path")
    data_real_path=$(real_path "$data_path")

    case "$key_real_path" in
      "$data_real_path" | "$data_real_path"/*)
        fail "The audit signing key path $key_path is inside the data directory $data_path." \
          "The app service mounts that directory, and only the worker may hold the key." \
          "Set REMIT_AUDIT_SIGNING_KEY_PATH outside REMIT_DATA_DIR and run this again."
        ;;
    esac

    audit_directory_volume=(--volume "$data_path/audit:/run/remit-audit-directory")
    ;;
esac

if [ -e "$key_path" ] && [ ! -f "$key_path" ]; then
  fail "$key_path exists but is not a regular file, so it cannot be the audit signing key." \
    "It is most likely the directory Docker Compose creates when docker compose up runs before the key exists." \
    "Remove it (rmdir \"$key_path\") and run this again."
fi

# A key made by hand, with `pnpm remit:generate-audit-signing-key --output`, or by a run that was
# interrupted before its owner command keeps the owner of whoever made it, which the worker may not
# be able to read. Its content is never touched.
if [ -f "$key_path" ]; then
  set +e
  key_owner_command "$key_path"
  owner_status=$?
  set -e

  if [ "$owner_status" -ne 0 ]; then
    fail "Could not give the existing audit signing key at $key_path to the image's nextjs user (exit code $owner_status)." \
      "The key was left as it was; fix the cause and run this again."
  fi

  say "kept the existing audit signing key at $key_path, readable only by the worker's user."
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
# owner and mode. A new key the worker cannot read is removed again, so the next run creates it
# afresh instead of keeping a file no container can use.
set +e
key_owner_command "$key_path"
owner_status=$?
set -e

if [ "$owner_status" -ne 0 ]; then
  rm -f "$key_path"
  fail "Could not give the audit signing key to the image's nextjs user (exit code $owner_status)." \
    "The key was removed again; fix the cause and run this again."
fi

say "created the audit signing key at $key_path, readable only by the worker's user."
