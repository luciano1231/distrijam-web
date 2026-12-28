<?php
/**
 * DISTRIJAM — guardado de datos y sesiones (lo usan api.php y api_erp.php).
 *
 *  - Todo o nada: una venta toca stock, cuenta corriente, caja y comprobantes.
 *    Los cambios se juntan en memoria y se escriben al final; si algo falla o
 *    se corta a la mitad, no queda una parte guardada y otra no.
 *  - De a uno: mientras un pedido escribe, los demás esperan su turno.
 *  - Un archivo dañado frena la operación: antes se leía como vacío y el
 *    siguiente guardado borraba todo lo anterior.
 *  - Copia diaria automática y registro de quién hizo cada cambio.
 *
 * Todo vive fuera de public_html.
 */

if (basename($_SERVER['SCRIPT_FILENAME'] ?? '') === basename(__FILE__)) {
    http_response_code(403);
    exit;
}

const DIAS_RESPALDO = 30;
const SESION_HORAS = 12;          // sin usar el sistema, si no se eligió mantener la sesión
const SESION_DIAS_RECORDADA = 30; // «Mantener la sesión en este equipo»

$djTx = ['activa' => false, 'escribe' => false, 'cambios' => [], 'candado' => null, 'op' => '', 'accion' => '', 'detalle' => [], 'usuario' => null];

/* ─────────────── Lectura y escritura ─────────────── */

function datosAsegurarDir() {
    $dir = carpeta();
    if (!is_dir($dir) && !@mkdir($dir, 0750, true)) {
        salir(500, ['error' => 'No se pudo preparar el almacenamiento.']);
    }
    return $dir;
}

/** $tolerante: sólo para lo que lee el sitio público, que sigue andando aunque un archivo esté dañado */
function datosLeer($archivo, $defecto = [], $tolerante = false) {
    global $djTx;
    if (array_key_exists($archivo, $djTx['cambios'])) {
        return $djTx['cambios'][$archivo];
    }
    $ruta = carpeta() . '/' . $archivo;
    if (!is_file($ruta)) {
        return $defecto;
    }
    $datos = json_decode((string) @file_get_contents($ruta), true);
    if (!is_array($datos)) {
        error_log('Distrijam: archivo dañado ' . $archivo);
        if ($tolerante) return $defecto;
        salir(500, ['error' => 'El archivo de datos «' . $archivo . '» está dañado. No se guardó nada para no perder información: hay que recuperarlo de la copia diaria.']);
    }
    return $datos;
}

function datosGuardar($archivo, $datos) {
    global $djTx;
    if ($djTx['escribe']) {
        $djTx['cambios'][$archivo] = $datos;
        return;
    }
    datosAsegurarDir();
    if (!datosEscribir($archivo, $datos)) {
        salir(500, ['error' => 'No se pudo guardar ' . $archivo . '.']);
    }
}

function datosEscribir($archivo, $datos) {
    $ruta = carpeta() . '/' . $archivo;
    $tmp = $ruta . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $json = json_encode($datos, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($json === false || @file_put_contents($tmp, $json) !== strlen($json) || !datosMover($tmp, $ruta)) {
        @unlink($tmp);
        return false;
    }
    @chmod($ruta, 0640);
    return true;
}

// En Windows el reemplazo puede fallar un instante si otro proceso está leyendo
function datosMover($de, $a) {
    for ($i = 0; $i < 20; $i++) {
        if (@rename($de, $a)) return true;
        usleep(25000);
    }
    return false;
}

/* ─────────────── Operación completa: o se guarda todo o nada ─────────────── */

/** Toma el turno. Con $escribe los cambios quedan en memoria hasta txCerrar(). */
function txIniciar($escribe, $accion = '', $usuario = null) {
    global $djTx;
    $dir = datosAsegurarDir();
    $f = @fopen($dir . '/general.lock', 'c');
    if (!$f || !flock($f, $escribe ? LOCK_EX : LOCK_SH)) {
        salir(500, ['error' => 'El sistema está ocupado. Probá de nuevo.']);
    }
    // Quedó una operación a medio escribir (corte de luz, reinicio): se termina
    if (is_file($dir . '/operacion.pendiente')) {
        if (!$escribe) { flock($f, LOCK_UN); flock($f, LOCK_EX); }
        txTerminarPendiente($dir);
    }
    $djTx['activa'] = true;
    $djTx['escribe'] = $escribe;
    $djTx['candado'] = $f;
    $djTx['accion'] = $accion;
    $djTx['usuario'] = $usuario;
    if (!$escribe) return;

    // Mismo envío repetido (doble clic, reintento por mala conexión): se contesta lo mismo sin repetirlo
    $op = (string) ($_SERVER['HTTP_X_OP'] ?? '');
    if (preg_match('/^[A-Za-z0-9-]{12,64}$/', $op)) {
        $hechas = datosLeer('operaciones.json', []);
        if (isset($hechas[$op])) {
            $djTx['escribe'] = false;
            salir(200, $hechas[$op]['r'] + ['repetida' => true]);
        }
        $djTx['op'] = $op;
    }
}

/** La llama salir(): con un resultado correcto escribe todo; con un error descarta. Devuelve false si no se pudo. */
function txCerrar($codigo, $respuesta) {
    global $djTx;
    if (!$djTx['activa']) return true;
    $djTx['activa'] = false;
    $ok = true;
    if ($djTx['escribe'] && $codigo < 400 && $djTx['cambios']) {
        if ($djTx['op'] !== '') {
            $hechas = datosLeer('operaciones.json', []);
            unset($respuesta['stock'], $respuesta['movimientos'], $respuesta['clientes']);
            $hechas[$djTx['op']] = ['t' => time(), 'r' => $respuesta];
            $desde = time() - 172800;
            $hechas = array_filter($hechas, function ($h) use ($desde) { return ($h['t'] ?? 0) > $desde; });
            $djTx['cambios']['operaciones.json'] = array_slice($hechas, -300, null, true);
        }
        $ok = txEscribir();
        if ($ok) txAnotar();
    }
    $djTx['cambios'] = [];
    $djTx['escribe'] = false;
    if ($djTx['candado']) {
        flock($djTx['candado'], LOCK_UN);
        fclose($djTx['candado']);
        $djTx['candado'] = null;
    }
    return $ok;
}

function txEscribir() {
    global $djTx;
    $dir = carpeta();
    respaldoDiario($dir);
    $listos = [];
    foreach ($djTx['cambios'] as $archivo => $datos) {
        $json = json_encode($datos, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $nuevo = $archivo . '.nuevo';
        if ($json === false || @file_put_contents($dir . '/' . $nuevo, $json) !== strlen($json)) {
            foreach ($listos as $a) @unlink($dir . '/' . $a . '.nuevo');
            @unlink($dir . '/' . $nuevo);
            return false;
        }
        @chmod($dir . '/' . $nuevo, 0640);
        $listos[] = $archivo;
    }
    // Desde que existe esta lista la operación vale: si se corta, el próximo pedido la termina
    $tmp = $dir . '/operacion.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, json_encode($listos)) === false || !datosMover($tmp, $dir . '/operacion.pendiente')) {
        foreach ($listos as $a) @unlink($dir . '/' . $a . '.nuevo');
        @unlink($tmp);
        return false;
    }
    return txTerminarPendiente($dir);
}

function txTerminarPendiente($dir) {
    $lista = json_decode((string) @file_get_contents($dir . '/operacion.pendiente'), true);
    foreach (is_array($lista) ? $lista : [] as $archivo) {
        $nuevo = $dir . '/' . basename((string) $archivo) . '.nuevo';
        if (is_file($nuevo) && !datosMover($nuevo, $dir . '/' . basename((string) $archivo))) {
            return false;
        }
    }
    @unlink($dir . '/operacion.pendiente');
    return true;
}

/* ─────────────── Registro de cambios ─────────────── */

/** Detalle legible de lo que se está haciendo («Venta VTA-00000012 · Ferretería X · $ 15.000,00») */
function registrar($detalle) {
    global $djTx;
    $djTx['detalle'][] = mb_substr(trim((string) $detalle), 0, 300);
}

function plata($n) {
    return '$ ' . number_format((float) $n, 2, ',', '.');
}

function txAnotar() {
    global $djTx;
    if (!$djTx['detalle']) return;
    $u = is_array($djTx['usuario']) ? $djTx['usuario'] : ['usuario' => '', 'nombre' => 'Sitio web'];
    $linea = json_encode([
        'f' => date('c'),
        'u' => $u['usuario'] ?? '',
        'n' => $u['nombre'] ?? '',
        'a' => $djTx['accion'],
        'd' => implode(' · ', $djTx['detalle']),
    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    @file_put_contents(carpeta() . '/registro_' . date('Y') . '.jsonl', $linea . "\n", FILE_APPEND | LOCK_EX);
}

/** Últimos cambios primero, con búsqueda por texto, usuario y fechas */
function registroLeer($texto, $usuario, $desde, $hasta, $max) {
    $salida = [];
    $texto = mb_strtolower($texto);
    foreach ([(int) date('Y'), (int) date('Y') - 1] as $anio) {
        $ruta = carpeta() . '/registro_' . $anio . '.jsonl';
        if (!is_file($ruta)) continue;
        foreach (array_reverse(file($ruta, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: []) as $l) {
            $r = json_decode($l, true);
            if (!is_array($r)) continue;
            $dia = substr((string) ($r['f'] ?? ''), 0, 10);
            if (($desde !== '' && $dia < $desde) || ($hasta !== '' && $dia > $hasta)) continue;
            if ($usuario !== '' && ($r['u'] ?? '') !== $usuario) continue;
            if ($texto !== '' && mb_strpos(mb_strtolower(($r['d'] ?? '') . ' ' . ($r['n'] ?? '')), $texto) === false) continue;
            $salida[] = $r;
            if (count($salida) >= $max) return $salida;
        }
    }
    return $salida;
}

/* ─────────────── Copia diaria ─────────────── */

// Antes del primer cambio de cada día se guarda cómo estaba todo
function respaldoDiario($dir) {
    $hoy = $dir . '/respaldos/' . date('Y-m-d');
    if (is_dir($hoy) || !@mkdir($hoy, 0750, true)) return;
    $pedidos = [];
    foreach (glob($dir . '/*.json') ?: [] as $ruta) {
        $n = basename($ruta);
        if (in_array($n, ['limites.json', 'populares_cache.json', 'operaciones.json'], true)) continue;
        if (strpos($n, 'pedido_') === 0) {
            $pedidos[] = json_decode((string) @file_get_contents($ruta), true);
        } else {
            @copy($ruta, $hoy . '/' . $n);
        }
    }
    @file_put_contents($hoy . '/pedidos_web.json', json_encode($pedidos, JSON_UNESCAPED_UNICODE));
    $dias = glob($dir . '/respaldos/20*', GLOB_ONLYDIR) ?: [];
    sort($dias);
    foreach (array_slice($dias, 0, max(0, count($dias) - DIAS_RESPALDO)) as $viejo) {
        foreach (glob($viejo . '/*') ?: [] as $a) @unlink($a);
        @rmdir($viejo);
    }
    // Sesiones vencidas
    foreach (glob($dir . '/sesiones/sess_*') ?: [] as $s) {
        if (@filemtime($s) < time() - (SESION_DIAS_RECORDADA + 1) * 86400) @unlink($s);
    }
}

/* ─────────────── Sesiones ─────────────── */

/** Sesiones en carpeta propia: en la del hosting, PHP las borraba a los 24 minutos sin uso */
function sesionAbrir($nombre) {
    $dir = carpeta() . '/sesiones';
    if (is_dir($dir) || @mkdir($dir, 0700, true)) {
        session_save_path($dir);
    }
    ini_set('session.gc_maxlifetime', (string) (SESION_DIAS_RECORDADA * 86400));
    ini_set('session.use_strict_mode', '1');
    if ($nombre !== '') session_name($nombre);
    session_set_cookie_params(sesionCookie(0));
    session_start();
    $limite = !empty($_SESSION['recordar']) ? SESION_DIAS_RECORDADA * 86400 : SESION_HORAS * 3600;
    if (isset($_SESSION['visto']) && $_SESSION['visto'] < time() - $limite) {
        $_SESSION = [];
    }
    // El aviso automático de novedades no cuenta como uso: sin nadie en la PC la sesión vence igual
    $enUso = ($_GET['a'] ?? '') !== 'novedades' || !empty($_GET['uso']);
    if ($enUso && isset($_SESSION['distrijam_admin']) && ($_SESSION['visto'] ?? 0) < time() - 300) {
        $_SESSION['visto'] = time();
    }
}

function sesionCookie($vence) {
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    return ['path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => $https]
        + ($vence ? ['expires' => $vence] : ['lifetime' => 0]);
}

function sesionIniciar($quien, $huella, $recordar) {
    session_regenerate_id(true);
    $_SESSION = [
        'distrijam_admin' => true,
        'distrijam_usuario' => $quien['usuario'],
        'distrijam_nombre' => $quien['nombre'],
        'distrijam_rol' => $quien['rol'],
        'huella' => $huella,
        'recordar' => (bool) $recordar,
        'visto' => time(),
    ];
    if ($recordar) {
        header_remove('Set-Cookie');
        setcookie(session_name(), session_id(), sesionCookie(time() + SESION_DIAS_RECORDADA * 86400));
    }
}

function sesionCerrar() {
    $_SESSION = [];
    session_destroy();
    header_remove('Set-Cookie');
    setcookie(session_name(), '', sesionCookie(time() - 3600));
}

// Cambia si se cambia la contraseña: las sesiones abiertas con la anterior dejan de valer
function huellaClave($hash) {
    return substr(hash('sha256', (string) $hash), 0, 20);
}

/** Un usuario dado de baja, o con el rol o la contraseña cambiados, no sigue con los permisos viejos */
function sesionRevisar() {
    if (($_SESSION['distrijam_admin'] ?? null) !== true) return;
    $usuario = (string) ($_SESSION['distrijam_usuario'] ?? '');
    $huella = (string) ($_SESSION['huella'] ?? '');
    if ($usuario === 'admin') {
        if (hash_equals(huellaClave(hashGuardado()), $huella)) return;
    } else {
        foreach (datosLeer('usuarios.json', []) as $u) {
            if (mb_strtolower((string) ($u['usuario'] ?? '')) !== mb_strtolower($usuario)) continue;
            if (empty($u['activo']) || !hash_equals(huellaClave($u['hash'] ?? ''), $huella)) break;
            $_SESSION['distrijam_nombre'] = (string) ($u['nombre'] ?? $usuario);
            $_SESSION['distrijam_rol'] = (string) ($u['rol'] ?? 'ventas');
            return;
        }
    }
    $_SESSION = [];
}

/** Un formulario de otra página no puede mandar pedidos en nombre de quien tiene la sesión abierta */
function exigirMismoSitio() {
    $origen = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origen === '') return;
    $de = parse_url($origen);
    $aca = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
    $host = strtolower((string) ($de['host'] ?? '')) . (isset($de['port']) ? ':' . $de['port'] : '');
    if ($host !== $aca) {
        salir(403, ['error' => 'Pedido rechazado: viene de otro sitio.']);
    }
}
