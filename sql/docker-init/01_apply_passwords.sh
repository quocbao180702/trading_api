#!/bin/sh
set -eu

if [ -n "${API_APP_RW_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --set=api_pass="$API_APP_RW_PASSWORD" <<'EOSQL'
ALTER ROLE api_app_rw WITH PASSWORD :'api_pass';
EOSQL
fi

if [ -n "${QUANT_RW_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --set=quant_pass="$QUANT_RW_PASSWORD" <<'EOSQL'
ALTER ROLE quant_rw WITH PASSWORD :'quant_pass';
EOSQL
fi
