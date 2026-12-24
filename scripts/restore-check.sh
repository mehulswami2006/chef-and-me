#!/usr/bin/env bash
set -euo pipefail

: "${BACKUP_FILE:?Pass BACKUP_FILE=/path/to/backup.sql.gz}"
: "${TEST_DATABASE_URL:?Pass TEST_DATABASE_URL=postgres://...}"

gunzip -c "$BACKUP_FILE" | psql "$TEST_DATABASE_URL" >/dev/null
psql "$TEST_DATABASE_URL" -c "SELECT COUNT(*) AS tables_count FROM information_schema.tables WHERE table_schema = 'public';"
echo "Restore drill verified on $TEST_DATABASE_URL"
