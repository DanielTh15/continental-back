#!/usr/bin/env bash
# Prueba que un respaldo SÍ se puede restaurar: lo carga en una base temporal, compara cuántas filas
# tiene cada tabla con la base original y borra la temporal. Un respaldo que no se prueba no sirve.
# Uso: scripts/probar-respaldo.sh respaldos/pos-AAAAMMDD-HHMMSS.dump[.enc]
# El rol de MIGRATIONS_URL necesita permiso CREATEDB (crea y borra la base temporal).
set -euo pipefail
cd "$(dirname "$0")/.."
DUMP=${1:?Indica el archivo del respaldo}
URL=${MIGRATIONS_URL:-$(grep -E '^MIGRATIONS_URL=' .env | cut -d= -f2-)}
TMP="pos_prueba_respaldo_$$"
# Un respaldo cifrado se descifra a un archivo temporal con la misma RESPALDO_CLAVE.
if [[ "$DUMP" == *.enc ]]; then
  PLAIN=$(mktemp)
  openssl enc -d -aes-256-cbc -pbkdf2 -pass env:RESPALDO_CLAVE -in "$DUMP" -out "$PLAIN"
  DUMP=$PLAIN
fi
BASE_URL=${URL%/*}
psql -q "$BASE_URL/postgres" -c "create database $TMP" >/dev/null
trap 'psql -q "$BASE_URL/postgres" -c "drop database if exists $TMP" >/dev/null; [ -n "${PLAIN:-}" ] && rm -f "$PLAIN"' EXIT
pg_restore --no-owner --exit-on-error --dbname "$BASE_URL/$TMP" "$DUMP"
COUNT="select table_name, (xpath('/row/c/text()', query_to_xml('select count(*) as c from pos.'||quote_ident(table_name), false, true, '')))[1]::text::int from information_schema.tables where table_schema='pos' and table_type='BASE TABLE' order by 1"
diff <(psql -At "$URL" -c "$COUNT") <(psql -At "$BASE_URL/$TMP" -c "$COUNT") \
  && echo "Respaldo verificado: $(psql -At "$BASE_URL/$TMP" -c "select count(*) from information_schema.tables where table_schema='pos'") tablas con las mismas filas." \
  || { echo "El respaldo NO coincide con la base (ver diferencias arriba)."; exit 1; }
