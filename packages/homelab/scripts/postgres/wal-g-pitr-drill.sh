#!/usr/bin/env bash
set -euo pipefail
umask 077

# Run in a disposable container as its postgres user. Use one private Unix
# socket and a generation-specific local WAL-G repository.
if [[ "$(id -un)" != postgres ]]; then
  printf 'Run this drill as postgres in a disposable container.\n' >&2
  exit 1
fi

work_dir=$(mktemp -d /tmp/wal-g-pitr.XXXXXXXX)
export PATH="/usr/lib/postgresql/18/bin:$PATH"
export PGHOST="$work_dir/socket" PGUSER=postgres PGDATABASE=postgres
export PGPORT=5432
export PGDATA="$work_dir/source"
export WALG_FILE_PREFIX="$work_dir/repository"
export WALG_COMPRESSION_METHOD=zstd WALG_DELTA_MAX_STEPS=0
export WALG_LIBSODIUM_KEY_PATH="$work_dir/key" WALG_LIBSODIUM_KEY_TRANSFORM=hex
mkdir "$PGHOST" "$WALG_FILE_PREFIX"
# This throwaway key exists only inside the disposable container.
openssl rand -hex 32 >"$WALG_LIBSODIUM_KEY_PATH"

function query() {
  psql --no-psqlrc --tuples-only --no-align --quiet --set ON_ERROR_STOP=1 "$@"
}

function stop_postgres() {
  pg_ctl --pgdata="$PGDATA" --wait --timeout=15 --mode=fast stop
}

function fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

trap 'if pg_ctl status >/dev/null 2>&1; then stop_postgres >/dev/null; fi' EXIT

postgres --version
wal-g --version
initdb --pgdata="$PGDATA" --auth=peer --data-checksums --no-sync >/dev/null
cat >>"$PGDATA/postgresql.conf" <<EOF
listen_addresses = ''
unix_socket_directories = '$PGHOST'
archive_mode = on
archive_timeout = '5min'
archive_command = 'wal-g wal-push "%p"'
timezone = 'UTC'
EOF
pg_ctl --log="$work_dir/source.log" --wait --timeout=30 start

query --command='CREATE TABLE recovery_marker (id integer PRIMARY KEY);'
query --command='CREATE TABLE payload AS SELECT i, repeat(md5(i::text), 16) AS value FROM generate_series(1, 2000) AS i;'
expected=$(query --command='SELECT md5(string_agg(value, $$,$$ ORDER BY i)) FROM payload;')
wal-g backup-push "$PGDATA"
backup=$(wal-g backup-list | awk 'NR == 2 { backup = $1 } END { if (NR != 2) exit 1; print backup }')
[[ "$backup" =~ ^base_[A-Fa-f0-9]+$ ]] || fail "Expected a WAL-G full base backup."

# Archive a WAL segment that contains commits on both sides of the target.
query --command='INSERT INTO recovery_marker VALUES (1);'
target=$(query --command='SELECT clock_timestamp();')
query --command='INSERT INTO recovery_marker VALUES (2);'
segment=$(query --command='SELECT pg_walfile_name(pg_current_wal_insert_lsn());')
query --command='SELECT pg_switch_wal();' >/dev/null
for ((attempt = 0; attempt < 60; attempt++)); do
  archived=$(query --command='SELECT coalesce(last_archived_wal, $$$$) FROM pg_stat_archiver;')
  if [[ "$archived" == "$segment" ]]; then break; fi
  sleep 1
done
[[ "$archived" == "$segment" ]] || fail "Timed out waiting for the segment containing both recovery markers."
integrity_report=$(wal-g wal-verify integrity --backup-name "$backup")
printf '%s\n' "$integrity_report"
[[ "$integrity_report" == *"[wal-verify] integrity check status: OK"* ]] \
  || fail 'WAL-G detected a missing segment between the full backup and the recovery target.'
stop_postgres

# Both backup types must refuse unauthenticated reads. Every successful
# restore below uses the key from outside the recovered Postgres directory.
if env -u WALG_LIBSODIUM_KEY_PATH wal-g wal-fetch "$segment" "$work_dir/keyless-wal" >"$work_dir/keyless-wal.log" 2>&1; then
  fail 'Archived WAL was readable without the encryption key.'
fi
if env -u WALG_LIBSODIUM_KEY_PATH WALG_DOWNLOAD_CONCURRENCY=1 WALG_DOWNLOAD_FILE_RETRIES=0 \
  wal-g backup-fetch "$work_dir/keyless-base" "$backup" >"$work_dir/keyless-base.log" 2>&1; then
  fail 'Base backup was readable without the encryption key.'
fi

export PGDATA="$work_dir/restored"
wal-g backup-fetch "$PGDATA" "$backup"
cat >>"$PGDATA/postgresql.conf" <<EOF
archive_mode = off
restore_command = 'wal-g wal-fetch "%f" "%p"'
recovery_target_time = '$target'
recovery_target_action = 'promote'
recovery_target_timeline = 'current'
EOF
touch "$PGDATA/recovery.signal"
pg_ctl --log="$work_dir/restored.log" --wait --timeout=30 start
for ((attempt = 0; attempt < 30; attempt++)); do
  recovered=$(query --command='SELECT NOT pg_is_in_recovery();')
  if [[ "$recovered" == t ]]; then break; fi
  sleep 1
done
[[ "$recovered" == t ]] || fail "Restored instance did not reach the requested recovery time."
[[ "$(query --command='SELECT string_agg(id::text, $$,$$ ORDER BY id) FROM recovery_marker;')" == 1 ]] \
  || fail "Restored data did not match the target between the two commits."
[[ "$(query --command='SELECT md5(string_agg(value, $$,$$ ORDER BY i)) FROM payload;')" == "$expected" ]] \
  || fail "Restored base backup data differs from the source."
stop_postgres
pg_checksums --check --pgdata="$PGDATA"
printf 'WAL-G PITR passed. The first commit and base data were recovered, the second commit was excluded, and keyless reads failed.\n'
