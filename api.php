<?php
/**
 * DISTRIJAM — API del panel de administración
 *
 * Todo lo que hay acá exige estar logueado contra el servidor. Eso permite:
 *  - Que el administrador entre con su contraseña y listo: no hay claves que
 *    pegar ni listas que importar en cada navegador.
 *  - Que la lista de precios viva en el servidor pero FUERA de public_html,
 *    de modo que sólo la reciba quien está logueado. Los clientes nunca la ven.
 *
 * La contraseña se guarda hasheada, nunca en el repositorio (que es público).
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

require __DIR__ . '/limite.php';
require __DIR__ . '/datos.php';

date_default_timezone_set('America/Argentina/Buenos_Aires');

const CARPETA_DATOS = '/datos_distrijam';
const MAX_CLAVES_MAL = 10;      // contraseñas equivocadas por visitante...
const VENTANA_CLAVES = 900;     // ...cada 15 minutos
const MAX_PRECIOS = 3145728; // 3 MB
const MAX_IMAGEN = 2097152;  // 2 MB por foto

function subcarpetaPublicHtml() {
    if (basename(dirname(__DIR__)) === 'public_html') {
        $sub = preg_replace('/[^a-zA-Z0-9_-]/', '', basename(__DIR__));
        return $sub !== '' ? $sub : 'sub';
    }
    return '';
}

function inicializarEntornoPrueba($origen, $destino) {
    if (!is_dir($destino)) {
        @mkdir($destino, 0750, true);
    }
    $marca = $destino . '/.inicializado';
    if (is_file($marca)) {
        return;
    }
    if (is_dir($origen)) {
        foreach (['clave_admin.txt', 'precios.json', 'precios.anterior.json', 'catalogo.json', 'clientes.json', 'descartados.json'] as $f) {
            if (is_file($origen . '/' . $f) && !is_file($destino . '/' . $f)) {
                @copy($origen . '/' . $f, $destino . '/' . $f);
                @chmod($destino . '/' . $f, $f === 'clave_admin.txt' ? 0600 : 0640);
            }
        }
        $imgOrig = $origen . '/imagenes_catalogo';
        $imgDest = $destino . '/imagenes_catalogo';
        if (is_dir($imgOrig)) {
            if (!is_dir($imgDest)) {
                @mkdir($imgDest, 0750, true);
            }
            foreach (glob($imgOrig . '/*') ?: [] as $ruta) {
                if (is_file($ruta)) {
                    $dest = $imgDest . '/' . basename($ruta);
                    if (!is_file($dest)) {
                        @copy($ruta, $dest);
                        @chmod($dest, 0640);
                    }
                }
            }
        }
    }
    @file_put_contents($marca, date('c'));
}

function carpeta() {
    static $resuelta = null;
    if ($resuelta !== null) {
        return $resuelta;
    }
    $sub = subcarpetaPublicHtml();
    if ($sub !== '') {
        $raiz = dirname(__DIR__, 2);
        $resuelta = $raiz . CARPETA_DATOS . '_' . $sub;
        inicializarEntornoPrueba($raiz . CARPETA_DATOS, $resuelta);
        return $resuelta;
    }
    $resuelta = dirname(__DIR__) . CARPETA_DATOS;
    return $resuelta;
}

function salir($codigo, $datos) {
    if (!txCerrar($codigo, $datos)) {
        $codigo = 500;
        $datos = ['error' => 'No se pudo guardar. No se hizo ningún cambio: probá de nuevo.'];
    }
    http_response_code($codigo);
    echo json_encode($datos, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

$accion = isset($_GET['a']) ? (string) $_GET['a'] : '';
$metodo = $_SERVER['REQUEST_METHOD'];

require_once __DIR__ . '/api_erp.php';

/* ─────────────── Catálogo: lectura pública ─────────────── */
/* Lo que se carga desde el panel (productos propios, cambios sobre los del
   proveedor y categorías nuevas) vive fuera de public_html, igual que los
   precios, pero es público: lo pide cada página del catálogo. No hace falta
   sesión para leerlo, sí para escribirlo (más abajo). */

function carpetaImagenes() {
    return carpeta() . '/imagenes_catalogo';
}

function leerCatalogo($tolerante = false) {
    $datos = datosLeer('catalogo.json', [], $tolerante);
    foreach (['productos', 'cambios', 'categorias'] as $clave) {
        if (!isset($datos[$clave]) || !is_array($datos[$clave])) {
            $datos[$clave] = [];
        }
    }
    return $datos;
}

function catalogoParaEnviar($cat) {
    return [
        'productos' => array_values($cat['productos']),
        'cambios' => (object) $cat['cambios'],
        'categorias' => array_values($cat['categorias']),
    ];
}

if ($accion === 'catalogo' && $metodo === 'GET') {
    $resp = ['ok' => true] + catalogoParaEnviar(leerCatalogo(true));
    $disp = erpDisponibilidadPublica();
    if (!empty($disp['mostrarDisponibilidad'])) {
        $resp['mostrarDisponibilidad'] = true;
        $resp['disponibilidad'] = $disp['disponibilidad'];
    }
    salir(200, $resp);
}

/* ─────────────── Lo más pedido: lectura pública ─────────────── */
/* Ranking de variantes según en cuántos pedidos aparecen (últimos 90 días).
   Sólo devuelve ids de variante en orden: nada de clientes, cantidades ni
   cuántos pedidos hay. Con pocos pedidos devuelve la lista vacía, porque el
   ranking no diría nada y dejaría adivinar pedidos puntuales. Se recalcula
   cada 15 minutos. */
if ($accion === 'populares' && $metodo === 'GET') {
    $cache = carpeta() . '/populares_cache.json';
    if (is_file($cache) && filemtime($cache) > time() - 900) {
        $guardado = json_decode((string) file_get_contents($cache), true);
        if (is_array($guardado)) {
            salir(200, ['ok' => true, 'variantes' => $guardado]);
        }
    }

    $desde = (time() - 90 * 86400) * 1000;
    $veces = [];
    $total = 0;
    $archivos = glob(carpeta() . '/pedido_*.json');
    foreach ($archivos === false ? [] : $archivos as $ruta) {
        $pedido = json_decode((string) @file_get_contents($ruta), true);
        if (!is_array($pedido) || empty($pedido['i']) || !is_array($pedido['i'])) {
            continue;
        }
        if (isset($pedido['f']) && (int) $pedido['f'] < $desde) {
            continue;
        }
        $total++;
        $enEste = [];
        foreach ($pedido['i'] as $item) {
            if (!is_array($item) || !isset($item[0])) {
                continue;
            }
            $vid = (string) $item[0];
            if (isset($enEste[$vid])) {
                continue;
            }
            $enEste[$vid] = true;
            $veces[$vid] = ($veces[$vid] ?? 0) + 1;
        }
    }

    arsort($veces);
    $lista = [];
    if ($total >= 5) {
        foreach ($veces as $vid => $n) {
            if ($n < 2 || count($lista) >= 30) {
                break;
            }
            $lista[] = $vid;
        }
    }
    if (is_dir(carpeta())) {
        @file_put_contents($cache, json_encode($lista, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
    }
    salir(200, ['ok' => true, 'variantes' => $lista]);
}

/* Portal público de estado de cuenta con token único */
if ($accion === 'estado_cuenta_publico' && $metodo === 'GET') {
    erpServirEstadoCuentaPublico($_GET['t'] ?? '');
}

/* Fotos subidas desde el panel */
if ($accion === 'img' && $metodo === 'GET') {
    $nombre = isset($_GET['f']) ? (string) $_GET['f'] : '';
    $tipos = ['jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif'];
    if (!preg_match('/^[a-f0-9]{16}\.(jpg|png|webp|gif)$/', $nombre, $m)
        || !is_file(carpetaImagenes() . '/' . $nombre)) {
        salir(404, ['error' => 'Imagen inexistente.']);
    }
    // El nombre es aleatorio y nunca se reutiliza: se puede cachear para siempre
    header('Content-Type: ' . $tipos[$m[1]]);
    header('Cache-Control: public, max-age=31536000, immutable');
    readfile(carpetaImagenes() . '/' . $nombre);
    exit;
}

$subSesion = subcarpetaPublicHtml();
sesionAbrir($subSesion !== '' ? 'DJSESS_' . strtoupper($subSesion) : 'DJSESS');
if ($metodo === 'POST') {
    exigirMismoSitio();
}

function hashGuardado() {
    $archivo = carpeta() . '/clave_admin.txt';
    if (!is_file($archivo)) {
        return null;
    }
    $hash = trim((string) file_get_contents($archivo));
    return $hash === '' ? null : $hash;
}

function estaLogueado() {
    return isset($_SESSION['distrijam_admin']) && $_SESSION['distrijam_admin'] === true;
}

function exigirSesion() {
    if (!estaLogueado()) {
        salir(401, ['error' => 'Tu sesión terminó: volvé a ingresar.']);
    }
}

sesionRevisar();

/* ─────────────── Estado de la sesión ─────────────── */
if ($accion === 'estado') {
    $u = estaLogueado() ? erpUsuarioActual() : ['usuario' => null, 'nombre' => null, 'rol' => null];
    salir(200, [
        'ok' => true,
        'logueado' => estaLogueado(),
        'instalado' => hashGuardado() !== null,
        'usuario' => $u['usuario'],
        'nombre' => $u['nombre'],
        'rol' => $u['rol'],
    ]);
}

/* ─────────────── Entrar ─────────────── */
if ($accion === 'entrar' && $metodo === 'POST') {
    $hash = hashGuardado();
    if ($hash === null) {
        salir(503, ['error' => 'El panel todavía no está configurado en el servidor.']);
    }

    if (intentosRecientes(carpeta(), 'clave', VENTANA_CLAVES) >= MAX_CLAVES_MAL) {
        salir(429, ['error' => 'Demasiados intentos. Probá de nuevo en 15 minutos.']);
    }

    $cuerpo = json_decode(file_get_contents('php://input'), true);
    $usuarioIn = is_array($cuerpo) && isset($cuerpo['usuario']) ? mb_strtolower(trim((string) $cuerpo['usuario'])) : '';
    $clave = is_array($cuerpo) && isset($cuerpo['clave']) ? (string) $cuerpo['clave'] : '';

    $autenticado = null;
    if ($usuarioIn === '' || $usuarioIn === 'admin') {
        if (password_verify($clave, $hash)) {
            $autenticado = ['usuario' => 'admin', 'nombre' => 'Administrador', 'rol' => 'admin'];
            $huella = huellaClave($hash);
        }
    } else {
        $usuarios = erpLeerJson('usuarios.json', []);
        foreach ($usuarios as $u) {
            if (mb_strtolower((string) ($u['usuario'] ?? '')) === $usuarioIn
                && !empty($u['activo'])
                && password_verify($clave, (string) ($u['hash'] ?? ''))) {
                $autenticado = [
                    'usuario' => (string) $u['usuario'],
                    'nombre' => (string) ($u['nombre'] ?? $u['usuario']),
                    'rol' => (string) ($u['rol'] ?? 'ventas'),
                ];
                $huella = huellaClave($u['hash']);
                break;
            }
        }
    }

    if ($autenticado === null) {
        anotarIntento(carpeta(), 'clave', VENTANA_CLAVES);
        usleep(600000); // Encarece probar contraseñas
        salir(403, ['error' => 'Usuario o contraseña incorrecta.']);
    }

    borrarIntentos(carpeta(), 'clave');
    sesionIniciar($autenticado, $huella, !empty($cuerpo['recordar']));
    salir(200, ['ok' => true] + $autenticado);
}

/* ─────────────── Salir ─────────────── */
if ($accion === 'salir' && $metodo === 'POST') {
    sesionCerrar();
    salir(200, ['ok' => true]);
}

/* ─────────────── Cambiar la propia contraseña ─────────────── */
if ($accion === 'mi_clave' && $metodo === 'POST') {
    exigirSesion();
    $yo = erpUsuarioActual();
    $cuerpo = json_decode((string) file_get_contents('php://input'), true);
    $actual = (string) ($cuerpo['actual'] ?? '');
    $nueva = (string) ($cuerpo['nueva'] ?? '');
    if (mb_strlen($nueva) < 8) {
        salir(400, ['error' => 'La contraseña nueva tiene que tener al menos 8 caracteres.']);
    }
    if (intentosRecientes(carpeta(), 'clave', VENTANA_CLAVES) >= MAX_CLAVES_MAL) {
        salir(429, ['error' => 'Demasiados intentos. Probá de nuevo en 15 minutos.']);
    }
    txIniciar(true, $accion, $yo);
    $usuarios = datosLeer('usuarios.json', []);
    $hash = $yo['usuario'] === 'admin' ? (string) hashGuardado() : '';
    $iYo = -1;
    foreach ($usuarios as $i => $u) {
        if ($yo['usuario'] !== 'admin' && ($u['usuario'] ?? '') === $yo['usuario']) {
            $iYo = $i;
            $hash = (string) ($u['hash'] ?? '');
        }
    }
    if ($hash === '' || !password_verify($actual, $hash)) {
        anotarIntento(carpeta(), 'clave', VENTANA_CLAVES);
        salir(403, ['error' => 'La contraseña actual no es correcta.']);
    }
    $nuevoHash = password_hash($nueva, PASSWORD_DEFAULT);
    if ($iYo >= 0) {
        $usuarios[$iYo]['hash'] = $nuevoHash;
        datosGuardar('usuarios.json', $usuarios);
    } else {
        $tmp = carpeta() . '/clave_admin.' . bin2hex(random_bytes(4)) . '.tmp';
        if (@file_put_contents($tmp, $nuevoHash) !== strlen($nuevoHash) || !datosMover($tmp, carpeta() . '/clave_admin.txt')) {
            salir(500, ['error' => 'No se pudo guardar la contraseña nueva.']);
        }
        @chmod(carpeta() . '/clave_admin.txt', 0600);
    }
    registrar('Cambió su contraseña');
    if ($iYo < 0) txAnotar();
    $_SESSION['huella'] = huellaClave($nuevoHash); // las demás sesiones de este usuario se cierran
    salir(200, ['ok' => true]);
}

/* ─────────────── De acá en más: un pedido que escribe a la vez, y todo o nada ─────────────── */
$quien = estaLogueado() ? erpUsuarioActual() : null;
session_write_close(); // las lecturas en paralelo del panel no esperan una a la otra
if ($quien === null) {
    exigirSesion();
}
txIniciar($metodo === 'POST', $accion, $quien);

/* ─────────────── Pedidos ─────────────── */
if ($accion === 'pedidos' && $metodo === 'GET') {
    erpExigirRol(['admin', 'ventas']);

    $archivos = glob(carpeta() . '/pedido_*.json');
    if ($archivos === false) {
        $archivos = [];
    }

    $pedidos = [];
    foreach ($archivos as $ruta) {
        $contenido = @file_get_contents($ruta);
        if ($contenido === false) {
            continue;
        }
        $pedido = json_decode($contenido, true);
        if (is_array($pedido) && isset($pedido['r'])) {
            $pedidos[] = $pedido;
        }
    }

    usort($pedidos, function ($a, $b) {
        return $b['f'] - $a['f'];
    });

    $estados = erpLeerJson('pedidos_estado.json', []);
    $borrados = array_values(array_unique(array_map(fn($b) => (string) ($b['ref'] ?? ''), erpLeerJson('pedidos_borrados.json', []))));
    salir(200, ['ok' => true, 'total' => count($pedidos), 'pedidos' => $pedidos, 'estados' => (object) $estados, 'borrados' => $borrados]);
}

/* ─────────────── Lista de precios ─────────────── */
if ($accion === 'precios') {
    if ($metodo === 'GET') {
        erpExigirRol(['admin', 'ventas']);
    } else {
        erpExigirRol(['admin']);
    }
    if ($metodo === 'GET') {
        $datos = datosLeer('precios.json', []);
        if (!$datos) {
            salir(200, ['ok' => true, 'precios' => [], 'vacia' => true]);
        }
        $precios = isset($datos['precios']) ? $datos['precios'] : [];

        // Datos de la lista anterior, por si hay que deshacer la última actualización
        $anterior = null;
        $ant = datosLeer('precios.anterior.json', []);
        if (isset($ant['precios']) && is_array($ant['precios'])) {
            $anterior = [
                'actualizada' => isset($ant['actualizada']) ? $ant['actualizada'] : null,
                'archivo' => isset($ant['archivo']) ? $ant['archivo'] : null,
                'total' => count($ant['precios']),
            ];
        }

        salir(200, [
            'ok' => true,
            'anterior' => $anterior,
            'precios' => $precios,
            'actualizada' => is_array($datos) && isset($datos['actualizada']) ? $datos['actualizada'] : null,
            'archivo' => is_array($datos) && isset($datos['archivo']) ? $datos['archivo'] : null,
        ]);
    }

    if ($metodo === 'POST') {
        $cuerpo = file_get_contents('php://input', false, null, 0, MAX_PRECIOS + 1);
        if ($cuerpo === false || strlen($cuerpo) > MAX_PRECIOS) {
            salir(413, ['error' => 'La lista es demasiado grande.']);
        }

        $datos = json_decode($cuerpo, true);
        $precios = is_array($datos) && isset($datos['precios']) ? $datos['precios'] : $datos;
        if (!is_array($precios) || count($precios) === 0) {
            salir(400, ['error' => 'La lista no tiene el formato esperado.']);
        }

        // Se preparó mirando otra lista: alguien la cambió mientras tanto y se perderían esos precios
        $vigente = datosLeer('precios.json', []);
        if (is_array($datos) && !empty($datos['base']) && !empty($vigente['actualizada']) && $datos['base'] !== $vigente['actualizada']) {
            salir(409, ['error' => 'La lista cambió mientras la revisabas: otra persona actualizó precios.', 'actualizada' => $vigente['actualizada']]);
        }

        $limpios = [];
        foreach ($precios as $codigo => $valor) {
            $codigo = (string) $codigo; // un código de sólo números PHP lo lee como número
            $numero = is_numeric($valor) ? (float) $valor : 0;
            if ($numero > 0 && $codigo !== '' && mb_strlen($codigo) <= 60) {
                $limpios[$codigo] = round($numero, 2);
            }
        }
        if (count($limpios) === 0) {
            salir(400, ['error' => 'La lista no tiene precios válidos.']);
        }

        // Nombre de la planilla de la que salió la lista, para mostrarlo junto a la fecha
        $origen = is_array($datos) && isset($datos['archivo']) && is_string($datos['archivo'])
            ? mb_substr(preg_replace('/[^\p{L}\p{N} ._()\-]/u', '', $datos['archivo']), 0, 120)
            : null;

        // Antes de pisar la lista vigente se guarda una copia: permite deshacer la actualización
        if ($vigente) {
            datosGuardar('precios.anterior.json', $vigente);
        }
        $ahora = (new DateTime())->format('Y-m-d\TH:i:s.uP'); // con fracción: dos guardados seguidos no se confunden
        datosGuardar('precios.json', ['actualizada' => $ahora, 'archivo' => $origen, 'precios' => $limpios]);
        registrar('Actualizó la lista de precios: ' . count($limpios) . ' artículos' . ($origen ? ' (' . $origen . ')' : ''));
        salir(200, ['ok' => true, 'total' => count($limpios), 'actualizada' => $ahora]);
    }
}

/* ─────────────── Deshacer la última actualización de precios ─────────────── */
/* Intercambia la lista vigente con la anterior: si se vuelve a pedir, se
   vuelve a la de antes (sirve como "rehacer"). */
if ($accion === 'precios_restaurar' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $vigente = datosLeer('precios.json', []);
    $anterior = datosLeer('precios.anterior.json', []);
    if (!$anterior) {
        salir(404, ['error' => 'No hay una lista anterior para volver.']);
    }
    datosGuardar('precios.json', $anterior);
    datosGuardar('precios.anterior.json', $vigente);
    registrar('Volvió a la lista de precios anterior');
    salir(200, ['ok' => true]);
}

/* ─────────────── Códigos descartados ─────────────── */
/* Códigos de la planilla que se decidió no publicar. Se recuerdan entre
   actualizaciones para no volver a preguntar por ellos. Viven fuera de
   public_html, igual que los precios. */
if ($accion === 'descartados') {
    erpExigirRol(['admin']);

    if ($metodo === 'GET') {
        $datos = datosLeer('descartados.json', []);
        $lista = isset($datos['descartados']) && is_array($datos['descartados']) ? $datos['descartados'] : [];
        salir(200, ['ok' => true, 'descartados' => count($lista) ? $lista : new stdClass()]);
    }

    if ($metodo === 'POST') {
        $cuerpo = file_get_contents('php://input', false, null, 0, MAX_PRECIOS + 1);
        if ($cuerpo === false || strlen($cuerpo) > MAX_PRECIOS) {
            salir(413, ['error' => 'La lista es demasiado grande.']);
        }
        $datos = json_decode($cuerpo, true);
        if (!is_array($datos) || !isset($datos['descartados']) || !is_array($datos['descartados'])) {
            salir(400, ['error' => 'La lista no tiene el formato esperado.']);
        }
        if (count($datos['descartados']) > 5000) {
            salir(400, ['error' => 'Demasiados códigos descartados.']);
        }

        $limpios = [];
        foreach ($datos['descartados'] as $codigo => $item) {
            $codigo = (string) $codigo;
            if ($codigo === '' || mb_strlen($codigo) > 60 || !is_array($item)) {
                continue;
            }
            $limpios[$codigo] = [
                'descripcion' => mb_substr(isset($item['descripcion']) ? (string) $item['descripcion'] : '', 0, 200),
                'precio' => isset($item['precio']) && is_numeric($item['precio']) ? round((float) $item['precio'], 2) : 0,
                'fecha' => isset($item['fecha']) ? mb_substr((string) $item['fecha'], 0, 40) : date('c'),
            ];
        }

        datosGuardar('descartados.json', ['actualizada' => date('c'), 'descartados' => $limpios]);
        salir(200, ['ok' => true, 'total' => count($limpios)]);
    }
}

/* ─────────────── Clientes ─────────────── */
/* Los datos fiscales del cliente (dirección, condición de IVA, vendedor)
   no vienen en el pedido: los completa el administrador una vez y quedan
   guardados para los próximos presupuestos de ese mismo CUIT. */

function claveCuit($cuit) {
    return preg_replace('/[^0-9]/', '', (string) $cuit);
}

function leerClientes() {
    return datosLeer('clientes.json', []);
}

function guardarClientes($clientes) {
    datosGuardar('clientes.json', $clientes);
}

// Depósito sólo necesita a quién y adónde se envía: nada de límites, descuentos ni enlaces de cuenta
function clientesParaRol($clientes, $rol) {
    if ($rol !== 'deposito') return $clientes;
    $visibles = array_flip(['nombre', 'codigo', 'cuit', 'condicion', 'direccion', 'localidad', 'provincia',
                            'telefono', 'cp', 'direccionEntrega', 'transporte']);
    return array_map(function ($c) use ($visibles) { return array_intersect_key((array) $c, $visibles); }, $clientes);
}

if ($accion === 'clientes') {
    if ($metodo === 'GET') {
        erpExigirRol(['admin', 'ventas', 'deposito']);
    } else {
        erpExigirRol(['admin', 'ventas']);
    }

    if ($metodo === 'GET') {
        salir(200, ['ok' => true, 'clientes' => clientesParaRol(leerClientes(), erpRolActual())]);
    }

    if ($metodo === 'POST') {
        $cuerpo = json_decode(file_get_contents('php://input'), true);
        if (!is_array($cuerpo)) {
            salir(400, ['error' => 'Formato inválido.']);
        }

        // Admite uno solo o una tanda (para importar desde otro sistema)
        $entrantes = isset($cuerpo['clientes']) && is_array($cuerpo['clientes'])
            ? $cuerpo['clientes']
            : [$cuerpo];

        $clientes = leerClientes();
        $campos = ['nombre', 'codigo', 'cuit', 'condicion', 'direccion',
                   'localidad', 'provincia', 'telefono', 'vendedor',
                   'email', 'cp', 'direccionEntrega', 'transporte', 'notas'];
        $guardados = 0;

        foreach ($entrantes as $entrante) {
            if (!is_array($entrante)) {
                continue;
            }
            // Se indexa por el CUIT, que es único. El panel manda como clave
            // el CUIT del formulario; si el pedido llegó con uno mal escrito,
            // el panel corrige el pedido antes de guardar.
            $clave = claveCuit(isset($entrante['clave']) && $entrante['clave'] !== ''
                ? $entrante['clave']
                : (isset($entrante['cuit']) ? $entrante['cuit'] : ''));
            if ($clave === '') {
                continue;
            }
            $anterior = isset($clientes[$clave]) && is_array($clientes[$clave]) ? $clientes[$clave] : [];
            $limpio = $anterior;
            foreach ($campos as $campo) {
                if (array_key_exists($campo, $entrante)) {
                    $valor = (string) $entrante[$campo];
                    $limpio[$campo] = mb_substr(trim($valor), 0, $campo === 'notas' ? 500 : 160);
                } elseif (!isset($limpio[$campo])) {
                    $limpio[$campo] = '';
                }
            }
            if (array_key_exists('descuentoHabitual', $entrante)) {
                $limpio['descuentoHabitual'] = erpNum($entrante['descuentoHabitual'], 0, 100);
            } elseif (!isset($limpio['descuentoHabitual'])) {
                $limpio['descuentoHabitual'] = 0;
            }
            // Política comercial: "paga a 30 días seguro" (bonificación 27,75% en factura)
            // y exclusión de percepción de IIBB (con certificado de exclusión)
            foreach (['bonifPago30', 'exentoPercepcion'] as $flag) {
                if (array_key_exists($flag, $entrante)) {
                    $limpio[$flag] = !empty($entrante[$flag]);
                } elseif (!isset($limpio[$flag])) {
                    $limpio[$flag] = false;
                }
            }
            // Percepción IIBB: '' = automática según provincia, 'no' = no aplicar, o la jurisdicción forzada
            if (array_key_exists('percepcion', $entrante)) {
                $limpio['percepcion'] = mb_substr(trim((string) $entrante['percepcion']), 0, 60);
                if ($limpio['percepcion'] === 'no') $limpio['exentoPercepcion'] = true;
                elseif (!array_key_exists('exentoPercepcion', $entrante)) $limpio['exentoPercepcion'] = false;
            } elseif (!isset($limpio['percepcion'])) {
                $limpio['percepcion'] = '';
            }
            if (array_key_exists('vendedorId', $entrante)) {
                $limpio['vendedorId'] = max(0, (int) $entrante['vendedorId']);
            } elseif (!isset($limpio['vendedorId'])) {
                $limpio['vendedorId'] = 0;
            }
            if (array_key_exists('limiteCredito', $entrante)) {
                $limpio['limiteCredito'] = erpNum($entrante['limiteCredito'], 0);
            } elseif (!isset($limpio['limiteCredito'])) {
                $limpio['limiteCredito'] = 0;
            }
            if (array_key_exists('plazoDias', $entrante)) {
                $limpio['plazoDias'] = max(0, (int) $entrante['plazoDias']);
            } elseif (!isset($limpio['plazoDias'])) {
                $limpio['plazoDias'] = 30;
            }
            if (empty($limpio['shareToken']) || !preg_match('/^[a-f0-9]{32}$/', (string) $limpio['shareToken'])) {
                $limpio['shareToken'] = bin2hex(random_bytes(16));
            }
            if (empty($limpio['creado'])) {
                $limpio['creado'] = date('c');
            }
            $limpio['modificado'] = date('c');
            $clientes[$clave] = $limpio;
            $guardados++;
        }

        if ($guardados === 0) {
            salir(400, ['error' => 'Hace falta al menos un CUIT válido.']);
        }
        guardarClientes($clientes);
        registrar($guardados === 1 ? 'Guardó el cliente ' . ($limpio['nombre'] ?: $clave) : 'Importó ' . $guardados . ' clientes');
        salir(200, ['ok' => true, 'guardados' => $guardados, 'total' => count($clientes), 'clientes' => $clientes]);
    }
}

/* ─────────────── Número de presupuesto ─────────────── */
/* Correlativo propio, como el del sistema viejo. Se pide una sola vez por
   remito: si ya tiene número, se devuelve el mismo. */
if ($accion === 'numero' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);

    $cuerpo = json_decode(file_get_contents('php://input'), true);
    $ref = isset($cuerpo['ref']) ? (string) $cuerpo['ref'] : '';
    if (!preg_match('/^[A-Z0-9]{4,16}$/', $ref)) {
        salir(400, ['error' => 'Referencia inválida.']);
    }

    $datos = datosLeer('numeros.json', []) + ['ultimo' => 0, 'asignados' => []];

    if (isset($datos['asignados'][$ref])) {
        salir(200, ['ok' => true, 'numero' => $datos['asignados'][$ref], 'nuevo' => false]);
    }

    $datos['ultimo'] = (int) $datos['ultimo'] + 1;
    $numero = str_pad((string) $datos['ultimo'], 8, '0', STR_PAD_LEFT);
    $datos['asignados'][$ref] = $numero;

    datosGuardar('numeros.json', $datos);
    salir(200, ['ok' => true, 'numero' => $numero, 'nuevo' => true]);
}

/* ─────────────── Catálogo: ABM (con sesión) ─────────────── */

const CATEGORIAS_BASE = [
    'arandelas' => 'Arandelas',
    'autoperforantes' => 'Autoperforantes',
    'bulones' => 'Bulones',
    'clavos' => 'Clavos',
    'ganchos' => 'Ganchos',
    'pitones' => 'Pitones',
    'remaches' => 'Remaches',
    'tarugos' => 'Tarugos',
    'tirafondos' => 'Tirafondos',
    'tuercas' => 'Tuercas',
    'varillas' => 'Varillas Roscadas',
];

function slug($texto) {
    $t = mb_strtolower((string) $texto, 'UTF-8');
    $t = strtr($t, [
        'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
        'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u', 'â' => 'a', 'ê' => 'e',
        'î' => 'i', 'ô' => 'o', 'û' => 'u', 'ç' => 'c',
    ]);
    return trim(preg_replace('/[^a-z0-9]+/', '-', $t), '-');
}

// Texto de un campo: sin caracteres de control y con largo máximo
function campo($datos, $clave, $max) {
    $valor = isset($datos[$clave]) && is_scalar($datos[$clave]) ? (string) $datos[$clave] : '';
    $valor = preg_replace('/[\x00-\x09\x0B-\x1F\x7F]/u', '', $valor);
    return mb_substr(trim((string) $valor), 0, $max);
}

// Las escrituras del catálogo sólo aceptan JSON: un formulario de otro sitio
// no puede mandar ese tipo de contenido sin permiso del navegador.
function cuerpoCatalogo() {
    erpExigirRol(['admin', 'ventas']);
    $tipo = isset($_SERVER['CONTENT_TYPE']) ? $_SERVER['CONTENT_TYPE'] : '';
    if (stripos($tipo, 'application/json') === false) {
        salir(415, ['error' => 'Formato inválido.']);
    }
    $cuerpo = json_decode((string) file_get_contents('php://input'), true);
    if (!is_array($cuerpo)) {
        salir(400, ['error' => 'Formato inválido.']);
    }
    return $cuerpo;
}

function guardarCatalogo($cat, $detalle) {
    registrar('Catálogo: ' . $detalle);
    datosGuardar('catalogo.json', catalogoParaEnviar($cat));
    limpiarImagenes($cat);
}

function productosBase() {
    $datos = json_decode((string) @file_get_contents(__DIR__ . '/productos.json'), true);
    return is_array($datos) ? $datos : [];
}

function buscarBase($id) {
    foreach (productosBase() as $p) {
        if (isset($p['id']) && $p['id'] === $id) {
            return $p;
        }
    }
    return null;
}

function categoriaExiste($cat, $id) {
    if (isset(CATEGORIAS_BASE[$id])) {
        return true;
    }
    foreach ($cat['categorias'] as $c) {
        if ($c['id'] === $id) {
            return true;
        }
    }
    return false;
}

function indiceProducto($cat, $id) {
    foreach ($cat['productos'] as $i => $p) {
        if ($p['id'] === $id) {
            return $i;
        }
    }
    return -1;
}

// Sólo se aceptan fotos subidas por el panel o archivos del propio sitio
function validarImagenes($lista) {
    if (!is_array($lista)) {
        return [];
    }
    if (count($lista) > 4) {
        salir(400, ['error' => 'Hasta 4 imágenes por producto.']);
    }
    $limpias = [];
    foreach ($lista as $url) {
        $url = is_string($url) ? trim($url) : '';
        if (preg_match('/^api\.php\?a=img&f=([a-f0-9]{16}\.(jpg|png|webp|gif))$/', $url, $m)
            && is_file(carpetaImagenes() . '/' . $m[1])) {
            $limpias[] = $url;
        } elseif (preg_match('~^imagenes/[^?#<>"\']+$~', $url) && strpos($url, '..') === false) {
            $limpias[] = $url;
        } else {
            salir(400, ['error' => 'Una de las imágenes no es válida.']);
        }
    }
    return $limpias;
}

// Las fotos que ya no usa nadie se borran. Se respeta la última hora para no
// llevarse una recién subida de un formulario que todavía no se guardó.
function limpiarImagenes($cat) {
    $usadas = [];
    $anotar = function ($url) use (&$usadas) {
        if (is_string($url) && preg_match('/f=([a-f0-9]{16}\.\w+)$/', $url, $m)) {
            $usadas[$m[1]] = true;
        }
    };
    foreach ($cat['productos'] as $p) {
        foreach ((array) ($p['images'] ?? []) as $u) { $anotar($u); }
    }
    foreach ($cat['cambios'] as $c) {
        foreach ((array) ($c['images'] ?? []) as $u) { $anotar($u); }
    }
    foreach ($cat['categorias'] as $c) {
        $anotar($c['image'] ?? '');
    }
    foreach (glob(carpetaImagenes() . '/*') ?: [] as $ruta) {
        if (!isset($usadas[basename($ruta)]) && filemtime($ruta) < time() - 3600) {
            @unlink($ruta);
        }
    }
}

/* Subir una foto. Se manda de a una para no chocar con el límite de tamaño
   de los pedidos del hosting. */
if ($accion === 'catalogo_imagen' && $metodo === 'POST') {
    // Subida normal de archivo (multipart): es la que dejan pasar los filtros del hosting
    if (isset($_FILES['imagen'])) {
        erpExigirRol(['admin', 'ventas']);
        $f = $_FILES['imagen'];
        if (!is_array($f) || !isset($f['error']) || is_array($f['error'])) {
            salir(400, ['error' => 'La imagen no tiene un formato válido.']);
        }
        if ($f['error'] === UPLOAD_ERR_INI_SIZE || $f['error'] === UPLOAD_ERR_FORM_SIZE) {
            salir(413, ['error' => 'La imagen supera los 2 MB.']);
        }
        if ($f['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) {
            salir(400, ['error' => 'La imagen no tiene un formato válido.']);
        }
        $bytes = file_get_contents($f['tmp_name']);
    } else {
        $cuerpo = cuerpoCatalogo();
        $data = isset($cuerpo['data']) && is_string($cuerpo['data']) ? $cuerpo['data'] : '';
        if (!preg_match('/^data:image\/[a-z+]+;base64,(.+)$/s', $data, $m)) {
            salir(400, ['error' => 'La imagen no tiene un formato válido.']);
        }
        $bytes = base64_decode($m[1], true);
    }
    if ($bytes === false || $bytes === '') {
        salir(400, ['error' => 'La imagen no tiene un formato válido.']);
    }
    if (strlen($bytes) > MAX_IMAGEN) {
        salir(413, ['error' => 'La imagen supera los 2 MB.']);
    }
    $info = @getimagesizefromstring($bytes);
    $extensiones = [IMAGETYPE_JPEG => 'jpg', IMAGETYPE_PNG => 'png', IMAGETYPE_WEBP => 'webp', IMAGETYPE_GIF => 'gif'];
    if ($info === false || !isset($extensiones[$info[2]])) {
        salir(400, ['error' => 'El archivo no es una imagen JPG, PNG, WEBP o GIF.']);
    }
    $dir = carpetaImagenes();
    if (!is_dir($dir) && !@mkdir($dir, 0750, true)) {
        salir(500, ['error' => 'No se pudo preparar el almacenamiento.']);
    }
    $nombre = bin2hex(random_bytes(8)) . '.' . $extensiones[$info[2]];
    if (@file_put_contents($dir . '/' . $nombre, $bytes) === false) {
        salir(500, ['error' => 'No se pudo guardar la imagen.']);
    }
    salir(200, ['ok' => true, 'url' => 'api.php?a=img&f=' . $nombre]);
}

/* Alta o modificación de un producto propio */
if ($accion === 'catalogo_producto' && $metodo === 'POST') {
    $cuerpo = cuerpoCatalogo();
    $cat = leerCatalogo();
    $base = productosBase();

    $nombre = campo($cuerpo, 'name', 120);
    if ($nombre === '' || slug($nombre) === '') {
        salir(400, ['error' => 'Ingresá el nombre del producto.']);
    }
    $categoria = campo($cuerpo, 'category', 60);
    if (!categoriaExiste($cat, $categoria)) {
        salir(400, ['error' => 'Seleccioná una categoría válida.']);
    }
    $imagenes = validarImagenes($cuerpo['images'] ?? []);
    if (count($imagenes) === 0) {
        salir(400, ['error' => 'Seleccioná al menos una imagen.']);
    }
    $entrantes = isset($cuerpo['variants']) && is_array($cuerpo['variants']) ? array_values($cuerpo['variants']) : [];
    if (count($entrantes) === 0) {
        salir(400, ['error' => 'Cargá al menos una medida.']);
    }
    if (count($entrantes) > 100) {
        salir(400, ['error' => 'Hasta 100 medidas por producto.']);
    }

    // Edición: se mantiene el id para no romper enlaces ni pedidos guardados
    $id = campo($cuerpo, 'id', 140);
    $indice = -1;
    if ($id !== '') {
        $indice = indiceProducto($cat, $id);
        if ($indice < 0) {
            salir(404, ['error' => 'El producto ya no existe.']);
        }
    } else {
        $ocupados = [];
        foreach ($base as $p) { $ocupados[$p['id']] = true; }
        foreach ($cat['productos'] as $p) { $ocupados[$p['id']] = true; }
        $id = slug($nombre);
        for ($n = 2; isset($ocupados[$id]); $n++) {
            $id = slug($nombre) . '-' . $n;
        }
    }

    // Los códigos de medida identifican el precio: no pueden repetirse
    $codigosUsados = [];
    foreach ($base as $p) {
        foreach ($p['variants'] ?? [] as $v) { $codigosUsados[$v['id']] = $p['name']; }
    }
    foreach ($cat['productos'] as $p) {
        if ($p['id'] === $id) { continue; }
        foreach ($p['variants'] ?? [] as $v) { $codigosUsados[$v['id']] = $p['name']; }
    }

    $variantes = [];
    $propios = [];
    foreach ($entrantes as $i => $v) {
        $v = is_array($v) ? $v : [];
        $medida = campo($v, 'medida', 80);
        $presentacion = campo($v, 'presentacion', 80);
        $codigo = campo($v, 'codigo', 40);
        if ($medida === '' || $presentacion === '') {
            salir(400, ['error' => 'Completá la medida y la presentación de la fila ' . ($i + 1) . '.']);
        }
        if ($codigo !== '' && !preg_match('#^[A-Za-z0-9./_ -]+$#', $codigo)) {
            salir(400, ['error' => "El código \"$codigo\" tiene caracteres no permitidos."]);
        }
        if ($codigo === '') {
            for ($n = $i + 1; ; $n++) {
                $codigo = $id . '-' . $n;
                if (!isset($codigosUsados[$codigo]) && !isset($propios[$codigo])) { break; }
            }
        }
        if (isset($propios[$codigo])) {
            salir(409, ['error' => "El código \"$codigo\" está repetido en este producto."]);
        }
        if (isset($codigosUsados[$codigo])) {
            salir(409, ['error' => "El código \"$codigo\" ya lo usa \"{$codigosUsados[$codigo]}\"."]);
        }
        $propios[$codigo] = true;
        $variantes[] = [
            'id' => $codigo,
            'medida' => $medida,
            'presentacion' => $presentacion,
            'descripcion' => "$nombre $medida $presentacion",
        ];
    }

    $descripcion = campo($cuerpo, 'description', 1500);
    $producto = [
        'id' => $id,
        'name' => $nombre,
        'category' => $categoria,
        'brand' => '',
        'description' => $descripcion !== '' ? $descripcion : "$nombre. Consultá disponibilidad y medidas.",
        'features' => campo($cuerpo, 'features', 1500),
        'applications' => campo($cuerpo, 'applications', 1500),
        'image' => $imagenes[0],
        'images' => $imagenes,
        'variants' => $variantes,
        'creado' => $indice >= 0 ? ($cat['productos'][$indice]['creado'] ?? date('c')) : date('c'),
        'modificado' => date('c'),
    ];

    if ($indice >= 0) {
        $cat['productos'][$indice] = $producto;
    } else {
        $cat['productos'][] = $producto;
    }
    guardarCatalogo($cat, ($indice >= 0 ? 'editó' : 'agregó') . ' «' . $nombre . '»');
    salir(200, ['ok' => true, 'producto' => $producto, 'nuevo' => $indice < 0]);
}

/* Baja de un producto propio */
if ($accion === 'catalogo_producto_borrar' && $metodo === 'POST') {
    $cuerpo = cuerpoCatalogo();
    $cat = leerCatalogo();
    $indice = indiceProducto($cat, campo($cuerpo, 'id', 140));
    if ($indice < 0) {
        salir(404, ['error' => 'El producto ya no existe.']);
    }
    $nombre = $cat['productos'][$indice]['name'] ?? '';
    array_splice($cat['productos'], $indice, 1);
    guardarCatalogo($cat, 'borró «' . $nombre . '»');
    salir(200, ['ok' => true]);
}

/* Cambios sobre un producto del proveedor: ocultarlo o corregir nombre,
   categoría, descripción y fotos. Las medidas siguen viniendo de la planilla.
   Sólo se guarda lo que difiere del original. */
if ($accion === 'catalogo_base' && $metodo === 'POST') {
    $cuerpo = cuerpoCatalogo();
    $cat = leerCatalogo();
    $id = campo($cuerpo, 'id', 140);
    $original = buscarBase($id);
    if ($original === null) {
        salir(404, ['error' => 'No es un producto del proveedor.']);
    }
    $cambio = isset($cat['cambios'][$id]) ? $cat['cambios'][$id] : [];

    if (array_key_exists('oculto', $cuerpo)) {
        $cambio['oculto'] = $cuerpo['oculto'] === true;
    }
    if (array_key_exists('name', $cuerpo)) {
        $nombre = campo($cuerpo, 'name', 120);
        if ($nombre === '') {
            salir(400, ['error' => 'Ingresá el nombre del producto.']);
        }
        $cambio['name'] = $nombre;
    }
    if (array_key_exists('category', $cuerpo)) {
        $categoria = campo($cuerpo, 'category', 60);
        if (!categoriaExiste($cat, $categoria)) {
            salir(400, ['error' => 'Seleccioná una categoría válida.']);
        }
        $cambio['category'] = $categoria;
    }
    if (array_key_exists('description', $cuerpo)) {
        $cambio['description'] = campo($cuerpo, 'description', 1500);
    }
    if (array_key_exists('images', $cuerpo)) {
        $cambio['images'] = validarImagenes($cuerpo['images']);
    }

    // Lo que coincide con el original (o quedó vacío) no es un cambio
    $originalImagenes = !empty($original['images']) ? $original['images'] : [$original['image'] ?? ''];
    foreach (['name', 'category', 'description'] as $c) {
        if (isset($cambio[$c]) && ($cambio[$c] === '' || $cambio[$c] === ($original[$c] ?? ''))) {
            unset($cambio[$c]);
        }
    }
    if (isset($cambio['images']) && (count($cambio['images']) === 0 || $cambio['images'] === $originalImagenes)) {
        unset($cambio['images']);
    }
    if (empty($cambio['oculto'])) {
        unset($cambio['oculto']);
    }

    if (count($cambio) === 0) {
        unset($cat['cambios'][$id]);
    } else {
        $cat['cambios'][$id] = $cambio;
    }
    guardarCatalogo($cat, (array_key_exists('oculto', $cuerpo) ? (!empty($cambio['oculto']) ? 'ocultó' : 'mostró') : 'editó') . ' «' . ($cambio['name'] ?? ($original['name'] ?? $id)) . '»');
    salir(200, ['ok' => true, 'cambio' => (object) $cambio]);
}

/* Alta de categoría */
if ($accion === 'catalogo_categoria' && $metodo === 'POST') {
    $cuerpo = cuerpoCatalogo();
    $cat = leerCatalogo();
    $nombre = campo($cuerpo, 'label', 40);
    $id = slug($nombre);
    if ($id === '') {
        salir(400, ['error' => 'El nombre de la categoría tiene que tener letras o números.']);
    }
    foreach (CATEGORIAS_BASE as $idBase => $etiqueta) {
        if ($id === $idBase || $id === slug($etiqueta)) {
            salir(409, ['error' => "Ya existe la categoría \"$etiqueta\"."]);
        }
    }
    foreach ($cat['categorias'] as $c) {
        if ($c['id'] === $id) {
            salir(409, ['error' => "Ya existe la categoría \"{$c['label']}\"."]);
        }
    }
    $imagenes = validarImagenes(isset($cuerpo['image']) ? [$cuerpo['image']] : []);
    if (count($imagenes) === 0) {
        salir(400, ['error' => 'Elegí una imagen para la categoría.']);
    }
    $categoria = ['id' => $id, 'label' => $nombre, 'image' => $imagenes[0]];
    $cat['categorias'][] = $categoria;
    guardarCatalogo($cat, 'creó la categoría «' . $nombre . '»');
    salir(200, ['ok' => true, 'categoria' => $categoria]);
}

/* Baja de categoría: no se permite si algún producto la usa */
if ($accion === 'catalogo_categoria_borrar' && $metodo === 'POST') {
    $cuerpo = cuerpoCatalogo();
    $cat = leerCatalogo();
    $id = campo($cuerpo, 'id', 60);
    $indice = -1;
    foreach ($cat['categorias'] as $i => $c) {
        if ($c['id'] === $id) { $indice = $i; }
    }
    if ($indice < 0) {
        salir(404, ['error' => 'La categoría ya no existe.']);
    }
    $enUso = [];
    foreach ($cat['productos'] as $p) {
        if ($p['category'] === $id) { $enUso[] = $p['name']; }
    }
    foreach ($cat['cambios'] as $idBase => $c) {
        if (($c['category'] ?? '') === $id) {
            $b = buscarBase($idBase);
            $enUso[] = $b ? $b['name'] : $idBase;
        }
    }
    if (count($enUso) > 0) {
        salir(409, [
            'error' => 'La categoría tiene ' . count($enUso) . ' producto(s): ' . implode(', ', array_slice($enUso, 0, 3))
                . (count($enUso) > 3 ? '…' : '') . '. Cambiales la categoría antes de borrarla.',
        ]);
    }
    $nombre = $cat['categorias'][$indice]['label'] ?? $id;
    array_splice($cat['categorias'], $indice, 1);
    guardarCatalogo($cat, 'borró la categoría «' . $nombre . '»');
    salir(200, ['ok' => true]);
}

erpDespachar($accion, $metodo);
