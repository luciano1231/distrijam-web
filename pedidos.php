<?php
/**
 * DISTRIJAM — receptor de pedidos
 *
 * POST /pedidos.php   El catálogo deposita un pedido. Abierto, como cualquier
 *                     formulario de contacto.
 *
 * Leerlos es otra cosa: eso lo hace api.php y exige sesión del panel.
 *
 * Los pedidos llevan nombre, teléfono y CUIL, así que se guardan FUERA de
 * public_html: nadie puede pedirlos por URL, sólo este script los lee.
 * Nunca se guardan precios: los pone el panel desde su propia lista.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

require __DIR__ . '/limite.php';

date_default_timezone_set('America/Argentina/Buenos_Aires');

const CARPETA_DATOS = '/datos_distrijam';
const MAX_PEDIDOS_HORA = 30;   // pedidos nuevos por visitante
const MAX_CUERPO = 65536;      // 64 KB por pedido
const MAX_ITEMS = 300;
const MAX_TEXTO = 400;

function carpeta() {
    if (basename(dirname(__DIR__)) === 'public_html') {
        $sub = preg_replace('/[^a-zA-Z0-9_-]/', '', basename(__DIR__));
        return dirname(__DIR__, 2) . CARPETA_DATOS . '_' . ($sub !== '' ? $sub : 'sub');
    }
    return dirname(__DIR__) . CARPETA_DATOS;
}

function salir($codigo, $datos) {
    http_response_code($codigo);
    echo json_encode($datos, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/** Recorta y limpia un texto que viene del cliente */
function limpiar($valor) {
    if (!is_string($valor)) {
        return '';
    }
    $valor = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $valor);
    return mb_substr(trim($valor), 0, MAX_TEXTO);
}

/** La referencia se usa como nombre de archivo: sólo letras y números */
function refValida($ref) {
    return is_string($ref) && preg_match('/^[A-Z0-9]{4,16}$/', $ref) === 1;
}

/* ─────────────── Recibir un pedido ─────────────── */
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $cuerpo = file_get_contents('php://input', false, null, 0, MAX_CUERPO + 1);
    if ($cuerpo === false || strlen($cuerpo) > MAX_CUERPO) {
        salir(413, ['error' => 'El pedido es demasiado grande.']);
    }

    $datos = json_decode($cuerpo, true);
    if (!is_array($datos)) {
        salir(400, ['error' => 'Formato inválido.']);
    }

    $ref = isset($datos['r']) ? $datos['r'] : '';
    if (!refValida($ref)) {
        salir(400, ['error' => 'Referencia inválida.']);
    }

    $items = isset($datos['i']) && is_array($datos['i']) ? $datos['i'] : [];
    if (count($items) === 0 || count($items) > MAX_ITEMS) {
        salir(400, ['error' => 'El pedido no tiene ítems válidos.']);
    }

    $limpios = [];
    foreach ($items as $item) {
        if (!is_array($item) || count($item) < 2) {
            continue;
        }
        $vid = limpiar((string) $item[0]);
        $cant = (int) $item[1];
        if ($vid !== '' && $cant > 0 && $cant < 100000) {
            $limpios[] = [$vid, $cant];
        }
    }
    if (count($limpios) === 0) {
        salir(400, ['error' => 'El pedido no tiene ítems válidos.']);
    }

    $cliente = isset($datos['c']) && is_array($datos['c']) ? $datos['c'] : [];
    $registro = [
        'v' => 1,
        'r' => $ref,
        'f' => isset($datos['f']) ? (int) $datos['f'] : (int) round(microtime(true) * 1000),
        'c' => [
            limpiar(isset($cliente[0]) ? $cliente[0] : ''),
            limpiar(isset($cliente[1]) ? $cliente[1] : ''),
            limpiar(isset($cliente[2]) ? $cliente[2] : ''),
            limpiar(isset($cliente[3]) ? $cliente[3] : ''),
        ],
        'i' => $limpios,
        'recibido' => date('c'),
    ];

    $dir = carpeta();
    if (!is_dir($dir) && !@mkdir($dir, 0750, true)) {
        salir(500, ['error' => 'No se pudo preparar el almacenamiento.']);
    }

    $archivo = $dir . '/pedido_' . $ref . '.json';
    if (is_file($archivo)) {
        salir(200, ['ok' => true, 'ref' => $ref, 'duplicado' => true]);
    }

    if (intentosRecientes($dir, 'pedido', 3600) >= MAX_PEDIDOS_HORA) {
        salir(429, ['error' => 'Demasiados pedidos seguidos. Probá en un rato o escribinos por WhatsApp.']);
    }
    anotarIntento($dir, 'pedido', 3600);

    $escrito = @file_put_contents(
        $archivo,
        json_encode($registro, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        LOCK_EX
    );
    if ($escrito === false) {
        salir(500, ['error' => 'No se pudo guardar el pedido.']);
    }

    salir(201, ['ok' => true, 'ref' => $ref]);
}

/* La lectura de pedidos vive en api.php y exige sesión del panel. */

salir(405, ['error' => 'Método no permitido.']);
