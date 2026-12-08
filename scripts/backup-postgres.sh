#!/usr/bin/env bash
# Nightly Postgres backup (cron: see scripts/bootstrap-vps.sh).
# Dumps every non-template database on the shared cluster - the platform DB
# and each site's DB - plus cluster globals (roles), one gzip file each:
#   postgres-<db>-<stamp>.sql.gz, postgres-globals-<stamp>.sql.gz
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/srv/hosting/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-someting-postgres-1}"
POSTGRES_DB="${POSTGRES_DB:-someting}"
POSTGRES_USER="${POSTGRES_USER:-someting}"

mkdir -p "${BACKUP_DIR}"
umask 077

STAMP="$(date +%Y%m%d%H%M%S)"
FAILED=0

dump_to() {
  # Write to a temp file and rename, so a failed dump never leaves a truncated
  # file that looks like a valid backup.
  local target="$1"; shift
  if "$@" | gzip > "${target}.partial"; then
    mv "${target}.partial" "${target}"
    echo "Wrote ${target}"
  else
    rm -f "${target}.partial"
    echo "FAILED ${target}" >&2
    FAILED=1
  fi
}

mapfile -t DATABASES < <(
  docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Atc \
    "select datname from pg_database where not datistemplate and datname <> 'postgres' order by datname"
)

if [[ ${#DATABASES[@]} -eq 0 ]]; then
  echo "No databases listed; falling back to ${POSTGRES_DB}" >&2
  DATABASES=("${POSTGRES_DB}")
fi

for db in "${DATABASES[@]}"; do
  [[ "${db}" =~ ^[A-Za-z0-9_]+$ ]] || { echo "Skipping unexpected database name: ${db}" >&2; continue; }
  dump_to "${BACKUP_DIR}/postgres-${db}-${STAMP}.sql.gz" \
    docker exec "${POSTGRES_CONTAINER}" pg_dump -U "${POSTGRES_USER}" "${db}"
done

dump_to "${BACKUP_DIR}/postgres-globals-${STAMP}.sql.gz" \
  docker exec "${POSTGRES_CONTAINER}" pg_dumpall -U "${POSTGRES_USER}" --globals-only

find "${BACKUP_DIR}" -name "postgres-*.sql.gz" -type f -mtime +"${RETENTION_DAYS}" -delete
find "${BACKUP_DIR}" -name "postgres-*.sql.gz.partial" -type f -mmin +120 -delete

exit "${FAILED}"
