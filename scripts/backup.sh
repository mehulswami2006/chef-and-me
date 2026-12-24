#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/chef_and_me_${STAMP}.sql.gz"

pg_dump "$DATABASE_URL" --no-owner --no-privileges | gzip > "$OUT_FILE"
echo "Created backup: $OUT_FILE"

if [ -n "${BACKUP_GPG_PASSPHRASE:-}" ] && command -v gpg >/dev/null 2>&1; then
  gpg --batch --yes --symmetric --cipher-algo AES256 \
    --passphrase "$BACKUP_GPG_PASSPHRASE" "$OUT_FILE"
  rm -f "$OUT_FILE"
  echo "Encrypted backup: ${OUT_FILE}.gpg"
fi
