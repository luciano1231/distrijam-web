#!/usr/bin/env bash
# Suma scripts/htaccess-seguridad.txt al .htaccess de producción (lo corre deploy.yml).
# Conserva lo que haya puesto el hosting. Si después del cambio la web no
# contesta igual que antes, restaura el archivo anterior y avisa con error.
set -u
SITIO="${SITIO:-https://distrijam.com.ar/}"
host=$(printf '%s' "$FTP_SERVER" | sed -E 's#^ftps?://##; s#/+$##')
TMP=$(mktemp -d)
AQUI=$(cd "$(dirname "$0")" && pwd)

# Ferozo corta conexiones cada tanto: se reintenta. 78 = el archivo no existe.
ftp() {
  local i rc=1
  for i in 1 2 3 4 5; do
    curl -sS --ssl-reqd --insecure --connect-timeout 30 --max-time 90 \
      --user "$FTP_USERNAME:$FTP_PASSWORD" "$@" && return 0
    rc=$?
    [ "$rc" = 78 ] && return 78
    sleep "${ESPERA:-15}"
  done
  return "$rc"
}
estado() { # código final siguiendo redirecciones; "bucle" si redirige sin fin
  curl -s -L --max-redirs 5 --max-time 30 -o /dev/null -w '%{http_code}' "$1?v=$RANDOM" || printf ' error%s' "$?"
}

ftp -o "$TMP/actual" "ftp://$host/public_html/.htaccess"
rc=$?
if [ "$rc" = 78 ]; then rm -f "$TMP/actual"; echo 'No había .htaccess: se crea.'
elif [ "$rc" != 0 ]; then echo "::warning::No se pudo leer el .htaccess (error $rc): queda como estaba."; exit 0
fi

python3 "$AQUI/unir_htaccess.py" "$TMP/actual" "$AQUI/htaccess-seguridad.txt" "$TMP/nuevo" || { echo '::warning::El .htaccess queda como estaba.'; exit 0; }
if cmp -s "$TMP/actual" "$TMP/nuevo"; then echo 'Las reglas ya estaban al día.'; exit 0; fi

antes="$(estado "$SITIO") $(estado "${SITIO}catalogo.html") $(estado "${SITIO}api.php")"
ftp -T "$TMP/nuevo" "ftp://$host/public_html/.htaccess" || { echo '::warning::No se pudo subir el .htaccess: queda como estaba.'; exit 0; }
for i in 1 2 3; do
  sleep "${ESPERA:-5}"
  despues="$(estado "$SITIO") $(estado "${SITIO}catalogo.html") $(estado "${SITIO}api.php")"
  [ "$antes" = "$despues" ] && { echo "Reglas publicadas; la web responde igual ($despues)."; exit 0; }
done

echo "::error::La web pasó de ($antes) a ($despues). Se restaura el .htaccess anterior."
if [ -f "$TMP/actual" ]; then ftp -T "$TMP/actual" "ftp://$host/public_html/.htaccess"
else ftp -Q '-DELE public_html/.htaccess' "ftp://$host/" -o /dev/null; fi
exit 1
