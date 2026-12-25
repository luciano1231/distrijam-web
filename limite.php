<?php
/**
 * DISTRIJAM — límite de intentos por visitante (lo usan api.php y pedidos.php).
 *
 * Guarda marcas de tiempo por IP en datos_distrijam/limites.json, fuera de
 * public_html. Si el archivo no se puede leer o escribir no frena a nadie:
 * es preferible perder el límite a dejar afuera al administrador.
 */

function ipVisitante() {
    // El dominio pasa por Cloudflare: REMOTE_ADDR sería la de Cloudflare
    $ip = isset($_SERVER['HTTP_CF_CONNECTING_IP']) ? $_SERVER['HTTP_CF_CONNECTING_IP'] : ($_SERVER['REMOTE_ADDR'] ?? 'local');
    return substr(hash('sha256', (string) $ip), 0, 20);
}

/** $cambio recibe las marcas vigentes de esta IP y devuelve las nuevas (o null para no tocar nada) */
function limiteAbrir($dir, $tipo, $segundos, $cambio) {
    if (!is_dir($dir)) {
        return 0;
    }
    $f = @fopen($dir . '/limites.json', 'c+');
    if (!$f) {
        return 0;
    }
    flock($f, LOCK_EX);
    $todo = json_decode((string) stream_get_contents($f), true);
    $todo = is_array($todo) ? $todo : [];
    $ahora = time();
    // Limpieza: nada dura más de un día
    foreach ($todo as $k => $marcas) {
        $todo[$k] = array_values(array_filter((array) $marcas, function ($t) use ($ahora) { return $t > $ahora - 86400; }));
        if (!$todo[$k]) {
            unset($todo[$k]);
        }
    }
    $clave = $tipo . ':' . ipVisitante();
    $mias = array_values(array_filter($todo[$clave] ?? [], function ($t) use ($ahora, $segundos) { return $t > $ahora - $segundos; }));
    $nuevas = $cambio($mias, $ahora);
    if ($nuevas !== null) {
        if ($nuevas) {
            $todo[$clave] = $nuevas;
        } else {
            unset($todo[$clave]);
        }
        rewind($f);
        ftruncate($f, 0);
        fwrite($f, json_encode($todo));
    }
    flock($f, LOCK_UN);
    fclose($f);
    return count($mias);
}

function intentosRecientes($dir, $tipo, $segundos) {
    return limiteAbrir($dir, $tipo, $segundos, function () { return null; });
}
function anotarIntento($dir, $tipo, $segundos) {
    limiteAbrir($dir, $tipo, $segundos, function ($m, $t) { $m[] = $t; return $m; });
}
function borrarIntentos($dir, $tipo) {
    limiteAbrir($dir, $tipo, 86400, function () { return []; });
}
