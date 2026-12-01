#!/usr/bin/env bash
# Copia de seguridad de la base del POS (formato comprimido de pg_dump).
# Uso: scripts/respaldo.sh [carpeta]   (por defecto ./respaldos; guarda los últimos 14)
# Con la variable RESPALDO_CLAVE el archivo sale cifrado (.dump.enc).
# Lee MIGRATIONS_URL de .env: el dueño de las tablas ve todas las filas (RLS no lo filtra).
# Programarlo cada noche, por ejemplo en cron:  0 3 * * *  cd /ruta/pos-api && scripts/respaldo.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=${1:-respaldos}
URL=${MIGRATIONS_URL:-$(grep -E '^MIGRATIONS_URL=' .env | cut -d= -f2-)}
mkdir -p "$DIR"
FILE="$DIR/pos-$(date +%Y%m%d-%H%M%S).dump"
pg_dump --format=custom --no-owner --file "$FILE.tmp" "$URL"
# Con RESPALDO_CLAVE se cifra (AES-256): sirve para guardar la copia fuera del local (nube, USB).
if [ -n "${RESPALDO_CLAVE:-}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:RESPALDO_CLAVE -in "$FILE.tmp" -out "$FILE.enc"
  rm "$FILE.tmp"
  FILE="$FILE.enc"
else
  mv "$FILE.tmp" "$FILE"
fi
# Solo se conservan los últimos 14 respaldos.
ls -1t "$DIR"/pos-*.dump* | tail -n +15 | xargs -r rm --
echo "Respaldo listo: $FILE ($(du -h "$FILE" | cut -f1))"
