<?php
/**
 * DISTRIJAM — Módulo ERP de la API (Stock, Ventas, Facturación,
 * Cuentas Corrientes, Etiquetas, Tareas, Finanzas, Usuarios y Portal Cliente).
 *
 * Incluido desde api.php. Nunca debe ejecutarse directamente.
 */

if (basename($_SERVER['SCRIPT_FILENAME'] ?? '') === basename(__FILE__)) {
    http_response_code(403);
    exit;
}

const DIAS_ENLACE_CUENTA = 90; // el enlace de estado de cuenta vence a los 90 días de compartido
const MAX_ARCHIVO_COMPROBANTE = 5242880; // 5 MB para PDF o imagen de factura

/* ─────────────── Utilidades ─────────────── */

function erpLeerJson($archivo, $defecto = []) {
    return datosLeer($archivo, $defecto);
}

function erpGuardarJson($archivo, $datos) {
    datosGuardar($archivo, $datos);
}

function erpCuerpoJson() {
    $cuerpo = json_decode((string) file_get_contents('php://input'), true);
    if (!is_array($cuerpo)) {
        salir(400, ['error' => 'Formato JSON inválido.']);
    }
    return $cuerpo;
}

function erpId($prefijo = 'id') {
    return $prefijo . '_' . date('YmdHis') . '_' . bin2hex(random_bytes(4));
}

// Fecha AAAA-MM-DD real, o la alternativa
function erpFecha($v, $alternativa = '') {
    $v = substr(trim((string) $v), 0, 10);
    return preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1]) ? $v : $alternativa;
}

function erpNum($v, $min = null, $max = null) {
    $n = is_numeric($v) ? (float) $v : 0.0;
    if ($min !== null && $n < $min) $n = (float) $min;
    if ($max !== null && $n > $max) $n = (float) $max;
    return round($n, 2);
}

/* ─────────────── Sesiones y Roles ─────────────── */

function erpUsuarioActual() {
    return [
        'usuario' => isset($_SESSION['distrijam_usuario']) ? (string) $_SESSION['distrijam_usuario'] : '',
        'nombre' => isset($_SESSION['distrijam_nombre']) ? (string) $_SESSION['distrijam_nombre'] : '',
        'rol' => isset($_SESSION['distrijam_rol']) ? (string) $_SESSION['distrijam_rol'] : '',
    ];
}

function erpRolActual() {
    $u = erpUsuarioActual();
    return $u['rol'];
}

function erpExigirRol($roles) {
    exigirSesion();
    $rol = erpRolActual();
    if (!in_array($rol, $roles, true)) {
        salir(403, ['error' => 'Tu rol (' . $rol . ') no tiene permisos para esta operación.']);
    }
}

/* ─────────────── Configuración ERP ─────────────── */

function erpConfigDefecto() {
    return [
        'empresa' => 'DISTRIJAM S.A.',
        'subtitulo' => 'DISTRIBUIDORA MAYORISTA',
        'direccion' => 'IBERA 1740',
        'localidad' => 'Corrientes',
        'provincia' => 'Corrientes',
        'telefono' => '3794 007195',
        'whatsapp' => '5493794007195',
        'email' => 'autoperforantes@distrijam.com.ar',
        'cuit' => '30-71566968-0',
        'dgr' => '30-71566968-0',
        'inicioActividades' => '01/08/2017',
        'condicionIva' => 'IVA Responsable Inscripto',
        'puntoVenta' => '0001',
        'ivaPct' => 21,
        'diasValidez' => 7,
        'banco' => '',
        'titularCuenta' => 'DISTRIJAM S.A.',
        'cbu' => '',
        'aliasCbu' => '',
        'mostrarDisponibilidadCatalogo' => false,
        // Política comercial de descuentos por pago y percepciones de IIBB
        'bonifPago30Pct' => 27.75,   // 15% + 15% por pago a 30 días
        'bonifPago60Pct' => 15,      // pago a 60 días
        'diasGraciaPago' => 5,       // tolerancia: si se pasan unos días del plazo igual se aplica el descuento
        'provinciasBonifFija' => 'Misiones', // separadas por coma: siempre llevan la bonificación en factura
        // Jurisdicción => alícuota % sobre el neto gravado. Las tres en las que Distrijam es agente.
        'percepcionesIibb' => ['Corrientes' => 0, 'Chaco' => 0, 'Misiones' => 3.31],
        // Jurisdicciones que se aplican solas a los clientes de esa provincia (separadas por coma).
        // El resto sólo se aplica a los clientes que la tengan elegida en su ficha.
        'percepcionesAuto' => 'Misiones',
        // Vendedores: [{ codigo, nombre, comisionPct, activo }]
        'vendedores' => [],
        'leyendaFactura' => "MUY IMPORTANTE: Esta factura estará sujeta a los siguientes descuentos\n"
            . "Pagos a 30 dias 15% + 15% (27,75%) de descuento\n"
            . "Pagos a 60 dias 15%\n"
            . "DESCUENTOS SUJETO A FECHA DE PAGO",
    ];
}

function erpLeerConfig() {
    $guardada = erpLeerJson('config_erp.json', []);
    return array_merge(erpConfigDefecto(), $guardada);
}

/* ─────────────── Política comercial: bonificación por pago y percepciones ─────────────── */

// "Misiones", "MISIONES ", "misiónes" -> "misiones"
function erpNormProvincia($p) {
    $p = mb_strtolower(trim((string) $p));
    return strtr($p, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
}

/**
 * Reglas que corresponden a un cliente al facturar:
 *  - Provincias con bonificación fija (Misiones): 27,75% en factura + percepción IIBB.
 *  - Clientes marcados "paga a 30 días": 27,75% en factura, sin percepción (salvo su provincia la tenga).
 *  - Resto: sin bonificación en factura; el descuento se da después con Nota de Crédito según fecha de pago.
 */
function erpReglasComerciales($cliente, $provinciaAlternativa, $cfg) {
    $cliente = is_array($cliente) ? $cliente : [];
    $prov = trim((string) ($cliente['provincia'] ?? ''));
    if ($prov === '') $prov = trim((string) $provinciaAlternativa);
    $provN = erpNormProvincia($prov);

    $bonifFija = false;
    foreach (explode(',', (string) ($cfg['provinciasBonifFija'] ?? '')) as $pb) {
        if ($provN !== '' && erpNormProvincia($pb) === $provN) $bonifFija = true;
    }

    // Percepción de IIBB. En la ficha del cliente: '' = automática según su provincia,
    // 'no' = no se le aplica (excluido), o el nombre de una jurisdicción para forzarla.
    $eleccion = trim((string) ($cliente['percepcion'] ?? ''));
    if ($eleccion === '' && !empty($cliente['exentoPercepcion'])) $eleccion = 'no';
    $percPct = 0.0;
    $percJur = '';
    if ($eleccion !== 'no') {
        $buscada = $provN;
        $soloAuto = true;
        if ($eleccion !== '' && $eleccion !== 'auto') {
            $buscada = erpNormProvincia($eleccion);
            $soloAuto = false;
        }
        $auto = array_map('erpNormProvincia', explode(',', (string) ($cfg['percepcionesAuto'] ?? '')));
        foreach ((array) ($cfg['percepcionesIibb'] ?? []) as $pp => $alic) {
            if ($buscada === '' || erpNormProvincia($pp) !== $buscada) continue;
            if ($soloAuto && !in_array($buscada, $auto, true)) continue;
            $percPct = (float) $alic;
            $percJur = (string) $pp;
        }
    }

    $bonifPct = 0.0;
    $motivo = 'Sin bonificación en factura (descuento por Nota de Crédito según fecha de pago)';
    if ($bonifFija) {
        $bonifPct = (float) $cfg['bonifPago30Pct'];
        $motivo = 'Provincia ' . $prov . ': bonificación por pago en factura';
    } elseif (!empty($cliente['bonifPago30'])) {
        $bonifPct = (float) $cfg['bonifPago30Pct'];
        $motivo = 'Cliente con pago a 30 días: bonificación en factura';
    }

    return [
        'provincia' => $prov,
        'descuentoPct' => $bonifPct,
        'percepcionPct' => $percPct,
        'percepcionJurisdiccion' => $percJur,
        'motivo' => $motivo,
    ];
}

// Tipo de comprobante fiscal: 'factura_a' -> ['clase' => 'factura', 'letra' => 'a']
function erpTipoFiscal($tipo) {
    if (preg_match('/^(factura|nota_credito|nota_debito)_([abc])$/', (string) $tipo, $m)) {
        return ['clase' => $m[1], 'letra' => $m[2]];
    }
    return null;
}

function erpNombreTipo($tipo) {
    $n = ['presupuesto_x' => 'Presupuesto', 'remito_r' => 'Remito', 'recibo_x' => 'Recibo'];
    if (isset($n[$tipo])) return $n[$tipo];
    $tf = erpTipoFiscal($tipo);
    return $tf ? ['factura' => 'Factura ', 'nota_credito' => 'Nota de Crédito ', 'nota_debito' => 'Nota de Débito '][$tf['clase']] . strtoupper($tf['letra']) : (string) $tipo;
}

/* ─────────────── Vendedores ─────────────── */

// Normaliza la lista de vendedores que manda el panel: códigos únicos y nombre obligatorio
function erpLimpiarVendedores($lista) {
    $limpios = [];
    $vistos = [];
    foreach ((array) $lista as $v) {
        if (!is_array($v)) continue;
        $codigo = (int) ($v['codigo'] ?? 0);
        $nombre = mb_substr(trim((string) ($v['nombre'] ?? '')), 0, 80);
        if ($codigo <= 0 || $codigo > 99999 || $nombre === '' || isset($vistos[$codigo])) continue;
        $vistos[$codigo] = true;
        $limpios[] = [
            'codigo' => $codigo,
            'nombre' => $nombre,
            'comisionPct' => erpNum($v['comisionPct'] ?? 0, 0, 100),
            'activo' => !array_key_exists('activo', $v) || (bool) $v['activo'],
        ];
    }
    usort($limpios, fn($a, $b) => $a['codigo'] <=> $b['codigo']);
    return $limpios;
}

/**
 * Vendedor de una operación: el que mande el formulario, o el asignado al cliente.
 * Fichas viejas tienen sólo el nombre escrito a mano: se busca por nombre.
 * Devuelve ['vendedorId' => int|0, 'vendedor' => nombre].
 */
function erpVendedorDe($cliente, $cfg, $idPedido = null, $nombrePedido = null) {
    $lista = (array) ($cfg['vendedores'] ?? []);
    $buscarId = function ($id) use ($lista) {
        foreach ($lista as $v) if ((int) ($v['codigo'] ?? 0) === (int) $id) return $v;
        return null;
    };
    $buscarNombre = function ($n) use ($lista) {
        $n = mb_strtolower(trim((string) $n));
        if ($n === '') return null;
        foreach ($lista as $v) if (mb_strtolower(trim((string) ($v['nombre'] ?? ''))) === $n) return $v;
        return null;
    };
    $cliente = is_array($cliente) ? $cliente : [];
    $v = null;
    if ($idPedido !== null && (int) $idPedido > 0) $v = $buscarId($idPedido);
    if (!$v && $nombrePedido !== null && trim((string) $nombrePedido) !== '') {
        $v = $buscarNombre($nombrePedido);
        if (!$v) return ['vendedorId' => 0, 'vendedor' => mb_substr(trim((string) $nombrePedido), 0, 80)];
    }
    if (!$v && (int) ($cliente['vendedorId'] ?? 0) > 0) $v = $buscarId($cliente['vendedorId']);
    if (!$v && !empty($cliente['vendedor'])) {
        $v = $buscarNombre($cliente['vendedor']);
        if (!$v) return ['vendedorId' => 0, 'vendedor' => mb_substr(trim((string) $cliente['vendedor']), 0, 80)];
    }
    return $v
        ? ['vendedorId' => (int) $v['codigo'], 'vendedor' => (string) $v['nombre']]
        : ['vendedorId' => 0, 'vendedor' => ''];
}

/* ─────────────── Cantidades (se vende fraccionado: 0,5 / 2,25) ─────────────── */

function erpCantidad($v) {
    $s = is_string($v) ? str_replace(',', '.', trim($v)) : $v;
    $n = is_numeric($s) ? round((float) $s, 3) : 0.0;
    return $n > 0 ? $n : 0.0;
}

/* ─────────────── Imputaciones de Cuenta Corriente ───────────────
   Un movimiento "haber" (recibo, NC, crédito a favor) se aplica contra uno o
   varios "debe" (venta, factura, ND, saldo inicial). Cada haber guarda en
   'imputaciones' qué le canceló a quién; lo que sobra queda a cuenta. */

function erpHaberDisponible($mov) {
    if (($mov['tipo'] ?? '') !== 'haber' || !empty($mov['anulado'])) return 0.0;
    $usado = 0.0;
    foreach ((array) ($mov['imputaciones'] ?? []) as $im) $usado += (float) ($im['monto'] ?? 0);
    return max(0.0, round((float) ($mov['monto'] ?? 0) - $usado, 2));
}

function erpEstadoDebe(&$m) {
    $pend = round((float) ($m['saldoPendiente'] ?? 0), 2);
    if ($pend <= 0.01) {
        $m['saldoPendiente'] = 0;
        $m['estadoPago'] = 'pagado';
    } else {
        $m['saldoPendiente'] = $pend;
        $m['estadoPago'] = $pend >= round((float) ($m['monto'] ?? 0), 2) - 0.01 ? 'pendiente' : 'parcial';
    }
}

// Aplica hasta $monto del haber $iH al debe $iD. Devuelve lo aplicado.
function erpImputar(&$ctacte, $iH, $iD, $monto) {
    $h = &$ctacte['movimientos'][$iH];
    $d = &$ctacte['movimientos'][$iD];
    $aplicado = round(min((float) $monto, erpHaberDisponible($h), (float) ($d['saldoPendiente'] ?? 0)), 2);
    if ($aplicado <= 0) return 0.0;
    $d['saldoPendiente'] = round((float) $d['saldoPendiente'] - $aplicado, 2);
    erpEstadoDebe($d);
    if (!isset($h['imputaciones']) || !is_array($h['imputaciones'])) $h['imputaciones'] = [];
    $h['imputaciones'][] = [
        'movimientoId' => $d['id'],
        'comprobanteLabel' => $d['comprobanteLabel'] ?? '',
        'monto' => $aplicado,
        'fecha' => date('c'),
    ];
    return $aplicado;
}

// Saca las imputaciones del haber $iH (todas, o sólo las de $soloDebeId) y devuelve la deuda
function erpDesimputar(&$ctacte, $iH, $soloDebeId = null) {
    $h = &$ctacte['movimientos'][$iH];
    $quedan = [];
    $tocados = [];
    foreach ((array) ($h['imputaciones'] ?? []) as $im) {
        $did = (string) ($im['movimientoId'] ?? '');
        if ($soloDebeId !== null && $did !== $soloDebeId) { $quedan[] = $im; continue; }
        foreach ($ctacte['movimientos'] as $j => $m) {
            if (($m['id'] ?? '') !== $did) continue;
            $d = &$ctacte['movimientos'][$j];
            if (empty($d['anulado'])) {
                $d['saldoPendiente'] = round(min((float) $d['monto'], (float) ($d['saldoPendiente'] ?? 0) + (float) ($im['monto'] ?? 0)), 2);
                erpEstadoDebe($d);
            }
            unset($d);
            $tocados[] = $did;
            break;
        }
    }
    $h['imputaciones'] = $quedan;
    return $tocados;
}

// Quita de todos los haberes las imputaciones hechas contra el debe $debeId
function erpLiberarDebe(&$ctacte, $debeId) {
    foreach ($ctacte['movimientos'] as $i => $m) {
        if (($m['tipo'] ?? '') !== 'haber') continue;
        foreach ((array) ($m['imputaciones'] ?? []) as $im) {
            if (($im['movimientoId'] ?? '') === $debeId) { erpDesimputar($ctacte, $i, $debeId); break; }
        }
    }
}

function erpIndiceMovimiento($ctacte, $id) {
    foreach (($ctacte['movimientos'] ?? []) as $i => $m) {
        if (($m['id'] ?? '') === $id) return $i;
    }
    return -1;
}

// Debe de cuenta corriente al que corresponde un comprobante: el suyo propio o el de su venta
function erpIndiceDebeDe($ctacte, $comp) {
    $ids = array_values(array_filter([(string) ($comp['id'] ?? ''), (string) ($comp['ventaId'] ?? '')]));
    foreach ($ids as $id) {
        foreach (($ctacte['movimientos'] ?? []) as $i => $m) {
            if (($m['comprobanteId'] ?? '') === $id && ($m['tipo'] ?? '') === 'debe' && empty($m['anulado'])) return $i;
        }
    }
    return -1;
}

// Las ventas muestran si están pagas: se recalcula desde su cargo en cuenta corriente
function erpSincronizarPagoVentas($ctacte) {
    $estado = [];
    foreach (($ctacte['movimientos'] ?? []) as $m) {
        if (($m['tipo'] ?? '') !== 'debe' || !empty($m['anulado']) || empty($m['comprobanteId'])) continue;
        $estado[$m['comprobanteId']] = $m['estadoPago'] ?? 'pendiente';
    }
    if (!$estado) return;
    $ventas = erpLeerJson('ventas.json', []);
    $cambio = false;
    foreach ($ventas as &$v) {
        $id = $v['id'] ?? '';
        if (isset($estado[$id]) && ($v['estadoLogistico'] ?? '') !== 'anulado' && ($v['estadoPago'] ?? '') !== $estado[$id]) {
            $v['estadoPago'] = $estado[$id];
            $cambio = true;
        }
    }
    unset($v);
    if ($cambio) erpGuardarJson('ventas.json', $ventas);
}

// Depósito prepara y despacha: no recibe precios ni totales
function erpSinImportes($op) {
    foreach (['subtotal', 'descuentoPct', 'descuentoMonto', 'neto', 'ivaPct', 'ivaMonto', 'percepcionPct', 'percepcionMonto', 'total'] as $k) unset($op[$k]);
    foreach ((array) ($op['items'] ?? []) as $i => $it) {
        if (is_array($it)) unset($op['items'][$i]['precio'], $op['items'][$i]['subtotal']);
    }
    return $op;
}

/* ─────────────── Numeradores correlativos ─────────────── */

function erpSiguienteNumero($clave, $largo = 8) {
    $nums = erpLeerJson('numeradores.json', []);
    $sig = ((int) ($nums[$clave] ?? 0)) + 1;
    $nums[$clave] = $sig;
    erpGuardarJson('numeradores.json', $nums);
    return str_pad((string) $sig, $largo, '0', STR_PAD_LEFT);
}

/* ─────────────── Disponibilidad pública segura ─────────────── */

function erpDisponibilidadPublica() {
    $cfg = datosLeer('config_erp.json', [], true);
    if (empty($cfg['mostrarDisponibilidadCatalogo'])) {
        return ['mostrarDisponibilidad' => false];
    }
    $stock = datosLeer('stock.json', [], true);
    $mapa = [];
    foreach ($stock as $vid => $row) {
        $actual = (float) ($row['actual'] ?? 0);
        $res = (float) ($row['reservado'] ?? 0);
        $mapa[$vid] = ($actual - $res) > 0 ? 'disponible' : 'consultar';
    }
    return [
        'mostrarDisponibilidad' => true,
        'disponibilidad' => (object) $mapa,
    ];
}

/* ─────────────── Stock: lógica compartida ─────────────── */

function erpAplicarMovimientoStock(&$stock, &$movs, $vid, $tipo, $cantidad, $referencia = '', $usuario = 'admin', $extra = []) {
    $vid = trim((string) $vid);
    if ($vid === '') return null;
    if (!isset($stock[$vid]) || !is_array($stock[$vid])) {
        $stock[$vid] = [
            'actual' => 0,
            'reservado' => 0,
            'minimo' => 0,
            'ubicacion' => '',
            'costo' => 0,
            'actualizado' => date('c'),
        ];
    }

    $anterior = (float) ($stock[$vid]['actual'] ?? 0);
    $cant = (float) $cantidad;
    $nuevo = $anterior;

    if ($tipo === 'ingreso' || $tipo === 'devolucion' || $tipo === 'anulacion_venta') {
        $nuevo = $anterior + abs($cant);
    } elseif ($tipo === 'egreso_venta' || $tipo === 'merma' || $tipo === 'egreso') {
        $nuevo = $anterior - abs($cant);
    } elseif ($tipo === 'ajuste_absoluto') {
        $nuevo = $cant;
    }

    if (array_key_exists('minimo', $extra)) {
        $stock[$vid]['minimo'] = max(0, (float) $extra['minimo']);
    }
    if (array_key_exists('ubicacion', $extra)) {
        $stock[$vid]['ubicacion'] = mb_substr(trim((string) $extra['ubicacion']), 0, 80);
    }
    if (array_key_exists('costo', $extra)) {
        $stock[$vid]['costo'] = max(0, round((float) $extra['costo'], 2));
    }

    $stock[$vid]['actual'] = round($nuevo, 3);
    $stock[$vid]['actualizado'] = date('c');

    if ($tipo !== 'config') {
        $mov = [
            'id' => erpId('mov'),
            'fecha' => date('c'),
            'variantId' => $vid,
            'tipo' => $tipo,
            'cantidad' => round($cant, 3),
            'stockAnterior' => round($anterior, 3),
            'stockResultante' => round($nuevo, 3),
            'referencia' => mb_substr(trim((string) $referencia), 0, 160),
            'usuario' => $usuario,
        ];
        array_unshift($movs, $mov);
        if (count($movs) > 5000) {
            $movs = array_slice($movs, 0, 5000);
        }
        return $mov;
    }
    return null;
}

/* ─────────────── Cuenta Corriente & Finanzas: lógica compartida ─────────────── */

function erpRegistrarMovimientoCtaCte(&$ctacte, $clave, $tipo, $monto, $comprobanteId, $comprobanteLabel, $concepto, $usuario, $extra = []) {
    if ($clave === '') return null;
    if (!isset($ctacte['movimientos']) || !is_array($ctacte['movimientos'])) {
        $ctacte['movimientos'] = [];
    }
    $m = round((float) $monto, 2);
    if ($m <= 0) return null;

    $mov = [
        'id' => erpId('cc'),
        'fecha' => $extra['fecha'] ?? date('c'),
        'clave' => $clave,
        'tipo' => $tipo, // 'debe' | 'haber'
        'monto' => $m,
        'saldoPendiente' => $tipo === 'debe' ? $m : 0.0,
        'estadoPago' => $tipo === 'debe' ? 'pendiente' : 'aplicado',
        'comprobanteId' => $comprobanteId,
        'comprobanteLabel' => $comprobanteLabel,
        'concepto' => mb_substr(trim((string) $concepto), 0, 200),
        'imputaciones' => $extra['imputaciones'] ?? [],
        'usuario' => $usuario,
    ];
    $ctacte['movimientos'][] = $mov;
    return $mov;
}

function erpSaldoCliente($ctacte, $clave) {
    $debe = 0.0;
    $haber = 0.0;
    foreach (($ctacte['movimientos'] ?? []) as $m) {
        if (($m['clave'] ?? '') !== $clave || !empty($m['anulado'])) continue;
        if (($m['tipo'] ?? '') === 'debe') $debe += (float) ($m['monto'] ?? 0);
        elseif (($m['tipo'] ?? '') === 'haber') $haber += (float) ($m['monto'] ?? 0);
    }
    return [
        'debe' => round($debe, 2),
        'haber' => round($haber, 2),
        'saldo' => round($debe - $haber, 2),
    ];
}

function erpRegistrarMovimientoFinanzas(&$fin, $tipo, $cuenta, $categoria, $concepto, $monto, $usuario, $extra = []) {
    if (!isset($fin['movimientos']) || !is_array($fin['movimientos'])) $fin['movimientos'] = [];
    if (!isset($fin['cheques']) || !is_array($fin['cheques'])) $fin['cheques'] = [];

    $m = round((float) $monto, 2);
    if ($m <= 0) return null;

    $mov = [
        'id' => erpId('fin'),
        'fecha' => $extra['fecha'] ?? date('c'),
        'tipo' => $tipo === 'egreso' ? 'egreso' : 'ingreso',
        'cuenta' => in_array($cuenta, ['efectivo', 'banco', 'mercadopago', 'cheques'], true) ? $cuenta : 'efectivo',
        'categoria' => mb_substr((string) $categoria, 0, 60),
        'concepto' => mb_substr(trim((string) $concepto), 0, 200),
        'monto' => $m,
        'clienteClave' => $extra['clienteClave'] ?? '',
        'comprobanteId' => $extra['comprobanteId'] ?? '',
        'chequeId' => $extra['chequeId'] ?? '',
        'usuario' => $usuario,
    ];
    array_unshift($fin['movimientos'], $mov);
    return $mov;
}

/* ─────────────── Portal Público: Estado de Cuenta por Token ─────────────── */

function erpServirEstadoCuentaPublico($token) {
    if (!preg_match('/^[a-f0-9]{32}$/', (string) $token)) {
        salir(404, ['error' => 'Enlace de estado de cuenta inválido o vencido.']);
    }

    $clientes = leerClientes();
    $cliente = null;
    $clave = '';
    foreach ($clientes as $k => $c) {
        if (isset($c['shareToken']) && hash_equals((string) $c['shareToken'], (string) $token)) {
            $cliente = $c;
            $clave = (string) $k;
            break;
        }
    }
    if ($cliente === null) {
        salir(404, ['error' => 'No encontramos una cuenta asociada a este enlace.']);
    }
    if (!empty($cliente['shareVence']) && $cliente['shareVence'] < date('Y-m-d')) {
        salir(410, ['error' => 'Este enlace venció. Pedile a Distrijam uno nuevo.']);
    }

    $cfg = erpLeerConfig();
    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $comprobantes = erpLeerJson('comprobantes.json', []);
    $ventas = erpLeerJson('ventas.json', []);

    $movs = [];
    $saldoAcum = 0.0;
    $debeTotal = 0.0;
    $haberTotal = 0.0;

    $movsCliente = array_values(array_filter($ctacte['movimientos'] ?? [], function ($m) use ($clave) {
        return ($m['clave'] ?? '') === $clave && empty($m['anulado']);
    }));
    usort($movsCliente, function ($a, $b) {
        return strcmp((string) ($a['fecha'] ?? ''), (string) ($b['fecha'] ?? ''));
    });

    foreach ($movsCliente as $m) {
        $monto = (float) ($m['monto'] ?? 0);
        if (($m['tipo'] ?? '') === 'debe') {
            $debeTotal += $monto;
            $saldoAcum += $monto;
        } else {
            $haberTotal += $monto;
            $saldoAcum -= $monto;
        }
        $movs[] = [
            'id' => $m['id'],
            'fecha' => $m['fecha'],
            'tipo' => $m['tipo'],
            'monto' => round($monto, 2),
            'saldoPendiente' => round((float) ($m['saldoPendiente'] ?? 0), 2),
            'estadoPago' => $m['estadoPago'] ?? '',
            'comprobanteId' => $m['comprobanteId'] ?? '',
            'comprobanteLabel' => $m['comprobanteLabel'] ?? '',
            'concepto' => $m['concepto'] ?? '',
            'saldoAcumulado' => round($saldoAcum, 2),
        ];
    }

    // Comprobantes del cliente (sin datos internos sensibles)
    $compCliente = [];
    foreach ($comprobantes as $comp) {
        if (($comp['clienteClave'] ?? '') !== $clave) continue;
        $cCopy = [
            'id' => $comp['id'],
            'tipo' => $comp['tipo'],
            'numero' => $comp['numero'],
            'fechaEmision' => $comp['fechaEmision'],
            'fechaVto' => $comp['fechaVto'] ?? '',
            'cae' => $comp['cae'] ?? '',
            'vtoCae' => $comp['vtoCae'] ?? '',
            'subtotal' => (float) ($comp['subtotal'] ?? 0),
            'descuentoPct' => (float) ($comp['descuentoPct'] ?? 0),
            'descuentoMonto' => (float) ($comp['descuentoMonto'] ?? 0),
            'neto' => (float) ($comp['neto'] ?? 0),
            'ivaMonto' => (float) ($comp['ivaMonto'] ?? 0),
            'percepcionMonto' => (float) ($comp['percepcionMonto'] ?? 0),
            'percepcionPct' => (float) ($comp['percepcionPct'] ?? 0),
            'percepcionJurisdiccion' => $comp['percepcionJurisdiccion'] ?? '',
            'ivaPct' => (float) ($comp['ivaPct'] ?? 21),
            'puntoVenta' => $comp['puntoVenta'] ?? '',
            'clienteNombre' => $comp['clienteNombre'] ?? '',
            'clienteCuit' => $comp['clienteCuit'] ?? '',
            'clienteCondicion' => $comp['clienteCondicion'] ?? '',
            'clienteDireccion' => $comp['clienteDireccion'] ?? '',
            'clienteLocalidad' => $comp['clienteLocalidad'] ?? '',
            'clienteProvincia' => $comp['clienteProvincia'] ?? '',
            'clienteTelefono' => $comp['clienteTelefono'] ?? '',
            'clienteCodigo' => $comp['clienteCodigo'] ?? '',
            'vendedor' => $comp['vendedor'] ?? '',
            'condicionVenta' => $comp['condicionVenta'] ?? '',
            'comprobanteAsociadoNumero' => $comp['comprobanteAsociadoNumero'] ?? '',
            'anulado' => !empty($comp['anulado']),
            'total' => (float) ($comp['total'] ?? 0),
            'items' => $comp['items'] ?? [],
            'mediosPago' => $comp['mediosPago'] ?? [],
            'imputaciones' => $comp['imputaciones'] ?? [],
            'ventaNumero' => $comp['ventaNumero'] ?? '',
            'observaciones' => $comp['observaciones'] ?? '',
            'archivoUrl' => !empty($comp['archivo']) ? ('api.php?a=comprobante_pdf&id=' . urlencode($comp['id']) . '&t=' . urlencode($token)) : '',
        ];
        $compCliente[] = $cCopy;
    }

    // También ventas del cliente (por si tienen remito/presupuesto o estado de pago)
    $ventasCliente = [];
    foreach ($ventas as $v) {
        if (($v['clienteClave'] ?? '') !== $clave || ($v['estadoLogistico'] ?? '') === 'anulado') continue;
        $ventasCliente[] = [
            'id' => $v['id'],
            'numero' => $v['numero'],
            'fecha' => $v['fecha'],
            'total' => (float) ($v['total'] ?? 0),
            'estadoPago' => $v['estadoPago'] ?? 'pendiente',
            'estadoLogistico' => $v['estadoLogistico'] ?? '',
            'transporte' => $v['transporte'] ?? '',
            'bultos' => (int) ($v['bultos'] ?? 1),
            'items' => $v['items'] ?? [],
        ];
    }

    salir(200, [
        'ok' => true,
        'empresa' => [
            'nombre' => $cfg['empresa'],
            'subtitulo' => $cfg['subtitulo'],
            'direccion' => $cfg['direccion'],
            'localidad' => $cfg['localidad'],
            'provincia' => $cfg['provincia'],
            'telefono' => $cfg['telefono'],
            'whatsapp' => $cfg['whatsapp'],
            'email' => $cfg['email'],
            'cuit' => $cfg['cuit'],
            'dgr' => $cfg['dgr'],
            'condicionIva' => $cfg['condicionIva'],
            'inicioActividades' => $cfg['inicioActividades'],
            'leyendaFactura' => $cfg['leyendaFactura'],
            'banco' => $cfg['banco'],
            'titularCuenta' => $cfg['titularCuenta'],
            'cbu' => $cfg['cbu'],
            'aliasCbu' => $cfg['aliasCbu'],
        ],
        'cliente' => [
            'clave' => $clave,
            'nombre' => $cliente['nombre'] ?? '',
            'cuit' => $cliente['cuit'] ?? '',
            'condicion' => $cliente['condicion'] ?? '',
            'direccion' => $cliente['direccion'] ?? '',
            'localidad' => $cliente['localidad'] ?? '',
            'provincia' => $cliente['provincia'] ?? '',
            'codigo' => $cliente['codigo'] ?? '',
        ],
        'resumen' => [
            'debeTotal' => round($debeTotal, 2),
            'haberTotal' => round($haberTotal, 2),
            'saldoActual' => round($debeTotal - $haberTotal, 2),
        ],
        'movimientos' => $movs,
        'comprobantes' => $compCliente,
        'ventas' => $ventasCliente,
    ]);
}

/* ─────────────── Router de acciones ERP ─────────────── */

function erpDespachar($accion, $metodo) {
$uActual = erpUsuarioActual();
$nombreUsuario = $uActual['usuario'];

/* ── Usuarios (solo admin) ── */
if ($accion === 'usuarios') {
    erpExigirRol(['admin']);

    if ($metodo === 'GET') {
        $lista = erpLeerJson('usuarios.json', []);
        $limpia = array_map(function ($u) {
            unset($u['hash']);
            return $u;
        }, $lista);
        salir(200, ['ok' => true, 'usuarios' => array_values($limpia)]);
    }

    if ($metodo === 'POST') {
        $cuerpo = erpCuerpoJson();
        $op = $cuerpo['op'] ?? 'guardar';
        $lista = erpLeerJson('usuarios.json', []);

        if ($op === 'borrar') {
            $id = (string) ($cuerpo['id'] ?? '');
            foreach ($lista as $u) {
                if (($u['id'] ?? '') !== $id) continue;
                if (($u['usuario'] ?? '') === $nombreUsuario) salir(409, ['error' => 'No podés borrar el usuario con el que estás trabajando.']);
                registrar('Borró el usuario ' . $u['usuario'] . ' (' . ($u['nombre'] ?? '') . ')');
            }
            $lista = array_values(array_filter($lista, fn($u) => ($u['id'] ?? '') !== $id));
            erpGuardarJson('usuarios.json', $lista);
            salir(200, ['ok' => true]);
        }

        $username = mb_strtolower(preg_replace('/[^a-zA-Z0-9._-]/', '', (string) ($cuerpo['usuario'] ?? '')));
        $nombre = mb_substr(trim((string) ($cuerpo['nombre'] ?? '')), 0, 80);
        $rol = (string) ($cuerpo['rol'] ?? 'ventas');
        if (!in_array($rol, ['admin', 'ventas', 'deposito'], true)) {
            salir(400, ['error' => 'Rol inválido.']);
        }
        if ($username === '' || $username === 'admin' || $nombre === '') {
            salir(400, ['error' => 'Completá usuario y nombre (el usuario "admin" está reservado).']);
        }

        $id = (string) ($cuerpo['id'] ?? '');
        $clave = (string) ($cuerpo['clave'] ?? '');
        $idx = -1;
        foreach ($lista as $i => $u) {
            if (($u['id'] ?? '') === $id && $id !== '') $idx = $i;
            elseif (mb_strtolower($u['usuario'] ?? '') === $username && $i !== $idx) {
                salir(409, ['error' => 'Ya existe un usuario con ese identificador.']);
            }
        }

        if ($idx < 0 && mb_strlen($clave) < 8) {
            salir(400, ['error' => 'La contraseña debe tener al menos 8 caracteres.']);
        }
        if ($clave !== '' && mb_strlen($clave) < 8) {
            salir(400, ['error' => 'La nueva contraseña debe tener al menos 8 caracteres.']);
        }

        $registro = [
            'id' => $idx >= 0 ? $lista[$idx]['id'] : erpId('usr'),
            'usuario' => $username,
            'nombre' => $nombre,
            'rol' => $rol,
            'activo' => !isset($cuerpo['activo']) || (bool) $cuerpo['activo'],
            'hash' => $clave !== '' ? password_hash($clave, PASSWORD_DEFAULT) : ($lista[$idx]['hash'] ?? ''),
            'creado' => $idx >= 0 ? ($lista[$idx]['creado'] ?? date('c')) : date('c'),
        ];
        if ($id !== '' && $idx < 0) salir(404, ['error' => 'El usuario ya no existe.']);
        if ($idx >= 0 && ($lista[$idx]['usuario'] ?? '') === $nombreUsuario && ($rol !== 'admin' || !$registro['activo'])) {
            salir(409, ['error' => 'No podés sacarte a vos mismo el acceso de administrador.']);
        }
        if ($idx >= 0) $lista[$idx] = $registro;
        else $lista[] = $registro;
        registrar(($idx >= 0 ? 'Editó' : 'Creó') . ' el usuario ' . $username . ' (' . $rol . ($registro['activo'] ? '' : ', inactivo') . ')'
            . ($idx >= 0 && $clave !== '' ? ' y le cambió la contraseña' : ''));

        erpGuardarJson('usuarios.json', $lista);
        unset($registro['hash']);
        salir(200, ['ok' => true, 'usuario' => $registro]);
    }
}

/* ── Configuración ERP ── */
if ($accion === 'config_erp') {
    if ($metodo === 'GET') {
        erpExigirRol(['admin', 'ventas', 'deposito']);
        $cfg = erpLeerConfig();
        if (erpRolActual() === 'deposito') {
            foreach ($cfg['vendedores'] as &$v) unset($v['comisionPct']);
            unset($v, $cfg['cbu'], $cfg['aliasCbu'], $cfg['banco']);
        }
        salir(200, ['ok' => true, 'config' => $cfg]);
    }
    if ($metodo === 'POST') {
        erpExigirRol(['admin']);
        $cuerpo = erpCuerpoJson();
        $actual = erpLeerConfig();
        $camposStr = ['empresa', 'subtitulo', 'direccion', 'localidad', 'provincia', 'telefono', 'whatsapp',
                      'email', 'cuit', 'dgr', 'inicioActividades', 'condicionIva', 'puntoVenta',
                      'banco', 'titularCuenta', 'cbu', 'aliasCbu'];
        foreach ($camposStr as $k) {
            if (array_key_exists($k, $cuerpo)) {
                $actual[$k] = mb_substr(trim((string) $cuerpo[$k]), 0, 140);
            }
        }
        if (array_key_exists('ivaPct', $cuerpo)) $actual['ivaPct'] = erpNum($cuerpo['ivaPct'], 0, 50);
        if (array_key_exists('diasValidez', $cuerpo)) $actual['diasValidez'] = max(1, (int) $cuerpo['diasValidez']);
        if (array_key_exists('mostrarDisponibilidadCatalogo', $cuerpo)) {
            $actual['mostrarDisponibilidadCatalogo'] = (bool) $cuerpo['mostrarDisponibilidadCatalogo'];
        }
        if (array_key_exists('bonifPago30Pct', $cuerpo)) $actual['bonifPago30Pct'] = erpNum($cuerpo['bonifPago30Pct'], 0, 100);
        if (array_key_exists('bonifPago60Pct', $cuerpo)) $actual['bonifPago60Pct'] = erpNum($cuerpo['bonifPago60Pct'], 0, 100);
        if (array_key_exists('diasGraciaPago', $cuerpo)) $actual['diasGraciaPago'] = max(0, min(30, (int) $cuerpo['diasGraciaPago']));
        if (array_key_exists('provinciasBonifFija', $cuerpo)) {
            $actual['provinciasBonifFija'] = mb_substr(trim((string) $cuerpo['provinciasBonifFija']), 0, 200);
        }
        if (array_key_exists('leyendaFactura', $cuerpo)) {
            $actual['leyendaFactura'] = mb_substr(trim((string) $cuerpo['leyendaFactura']), 0, 600);
        }
        if (array_key_exists('percepcionesIibb', $cuerpo) && is_array($cuerpo['percepcionesIibb'])) {
            $perc = [];
            foreach ($cuerpo['percepcionesIibb'] as $prov => $alic) {
                $prov = mb_substr(trim((string) $prov), 0, 60);
                if ($prov !== '') $perc[$prov] = erpNum($alic, 0, 20);
            }
            $actual['percepcionesIibb'] = $perc;
        }
        if (array_key_exists('percepcionesAuto', $cuerpo)) {
            $actual['percepcionesAuto'] = mb_substr(trim((string) $cuerpo['percepcionesAuto']), 0, 200);
        }
        if (array_key_exists('vendedores', $cuerpo) && is_array($cuerpo['vendedores'])) {
            $actual['vendedores'] = erpLimpiarVendedores($cuerpo['vendedores']);
        }
        erpGuardarJson('config_erp.json', $actual);
        registrar('Cambió la configuración: ' . implode(', ', array_slice(array_keys($cuerpo), 0, 12)));
        salir(200, ['ok' => true, 'config' => $actual]);
    }
}

/* ── Pedidos: guardar cambios y borrar ── */
if ($accion === 'pedido_guardar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $ref = preg_replace('/[^A-Za-z0-9_-]/', '', (string) ($cuerpo['ref'] ?? ''));
    if ($ref === '') salir(400, ['error' => 'Referencia de pedido inválida.']);

    $estados = erpLeerJson('pedidos_estado.json', []);
    $previo = is_array($estados[$ref] ?? null) ? $estados[$ref] : [];
    // Dos personas con el mismo pedido abierto: no se pisa en silencio lo que guardó la otra
    if (isset($cuerpo['base']) && !empty($previo['actualizado']) && $cuerpo['base'] !== $previo['actualizado']) {
        $quien = ($previo['por'] ?? '') ?: 'otra persona';
        salir(409, ['error' => 'Este pedido lo cambió ' . $quien . ' desde otra pantalla. Se cargó la versión nueva: revisala y volvé a guardar.', 'pedido' => $previo]);
    }
    $estados[$ref] = [
        'ref' => $ref,
        'fecha' => isset($cuerpo['fecha']) ? (int) $cuerpo['fecha'] : (int) round(microtime(true) * 1000),
        'cliente' => is_array($cuerpo['cliente'] ?? null) ? $cuerpo['cliente'] : [],
        'estado' => mb_substr((string) ($cuerpo['estado'] ?? 'pendiente'), 0, 30),
        'historial' => is_array($cuerpo['historial'] ?? null) ? $cuerpo['historial'] : [],
        'descuento' => erpNum($cuerpo['descuento'] ?? 0, 0, 100),
        'items' => is_array($cuerpo['items'] ?? null) ? $cuerpo['items'] : [],
        'ventaId' => (string) (($cuerpo['ventaId'] ?? '') ?: ($previo['ventaId'] ?? '')),
        'ventaNumero' => (string) (($cuerpo['ventaNumero'] ?? '') ?: ($previo['ventaNumero'] ?? '')),
        'descuentoManual' => !empty($cuerpo['descuentoManual']),
        'actualizado' => date('c') . '.' . bin2hex(random_bytes(2)),
        'por' => $nombreUsuario,
    ];
    erpGuardarJson('pedidos_estado.json', $estados);
    salir(200, ['ok' => true, 'pedido' => $estados[$ref]]);
}

if ($accion === 'pedido_borrar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $ref = preg_replace('/[^A-Za-z0-9_-]/', '', (string) ($cuerpo['ref'] ?? ''));
    if ($ref === '') salir(400, ['error' => 'Referencia inválida.']);

    $estados = erpLeerJson('pedidos_estado.json', []);
    $pedidoWeb = datosLeer('pedido_' . $ref . '.json', []);
    $borrados = erpLeerJson('pedidos_borrados.json', []);
    array_unshift($borrados, ['fecha' => date('c'), 'usuario' => $nombreUsuario, 'ref' => $ref, 'pedido' => $pedidoWeb, 'estado' => $estados[$ref] ?? null]);
    erpGuardarJson('pedidos_borrados.json', array_slice($borrados, 0, 300));
    unset($estados[$ref]);
    erpGuardarJson('pedidos_estado.json', $estados);
    registrar('Borró el pedido web ' . $ref . (!empty($pedidoWeb['c'][0]) ? ' de ' . $pedidoWeb['c'][0] : ''));
    $archivoPedido = carpeta() . '/pedido_' . $ref . '.json';
    if (is_file($archivoPedido)) {
        @unlink($archivoPedido);
    }
    salir(200, ['ok' => true]);
}

/* ── Clientes: token público y baja ── */
if ($accion === 'cliente_regenerar_token' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? ($cuerpo['cuit'] ?? ''));
    if ($clave === '') salir(400, ['error' => 'CUIT inválido.']);

    $clientes = leerClientes();
    if (!isset($clientes[$clave])) {
        salir(404, ['error' => 'Cliente no encontrado.']);
    }
    $clientes[$clave]['shareToken'] = bin2hex(random_bytes(16));
    $clientes[$clave]['shareVence'] = date('Y-m-d', time() + DIAS_ENLACE_CUENTA * 86400);
    guardarClientes($clientes);
    registrar('Anuló el enlace de cuenta de ' . ($clientes[$clave]['nombre'] ?? $clave) . ' y generó uno nuevo');
    salir(200, ['ok' => true, 'shareToken' => $clientes[$clave]['shareToken'], 'shareVence' => $clientes[$clave]['shareVence']]);
}

/* Al compartir el enlace de la cuenta se renueva su vencimiento */
if ($accion === 'cliente_enlace' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? '');
    $clientes = leerClientes();
    if (!isset($clientes[$clave])) salir(404, ['error' => 'Cliente no encontrado.']);
    if (!preg_match('/^[a-f0-9]{32}$/', (string) ($clientes[$clave]['shareToken'] ?? ''))) {
        $clientes[$clave]['shareToken'] = bin2hex(random_bytes(16));
    }
    $clientes[$clave]['shareVence'] = date('Y-m-d', time() + DIAS_ENLACE_CUENTA * 86400);
    guardarClientes($clientes);
    registrar('Compartió el enlace de cuenta de ' . ($clientes[$clave]['nombre'] ?? $clave));
    salir(200, ['ok' => true, 'shareToken' => $clientes[$clave]['shareToken'], 'shareVence' => $clientes[$clave]['shareVence']]);
}

if ($accion === 'cliente_borrar' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? ($cuerpo['cuit'] ?? ''));
    if ($clave === '') salir(400, ['error' => 'CUIT inválido.']);

    $clientes = leerClientes();
    if (!isset($clientes[$clave])) {
        salir(404, ['error' => 'Cliente no encontrado.']);
    }
    $saldo = erpSaldoCliente(erpLeerJson('ctacte.json', ['movimientos' => []]), $clave)['saldo'];
    if (abs($saldo) > 0.01) {
        salir(409, ['error' => 'No se puede borrar: tiene un saldo de ' . plata($saldo) . ' en cuenta corriente.']);
    }
    registrar('Borró el cliente ' . ($clientes[$clave]['nombre'] ?? '') . ' (' . $clave . ')');
    unset($clientes[$clave]);
    guardarClientes($clientes);
    salir(200, ['ok' => true]);
}

/* ── Stock e Inventario ── */
if ($accion === 'stock' && $metodo === 'GET') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $stock = erpLeerJson('stock.json', []);
    $movs = erpLeerJson('stock_movimientos.json', []);
    if (erpRolActual() !== 'admin') {
        foreach ($stock as &$fila) unset($fila['costo']);
        unset($fila);
    }
    salir(200, [
        'ok' => true,
        'stock' => (object) $stock,
        'movimientos' => array_slice($movs, 0, 300),
    ]);
}

if ($accion === 'stock_movimiento' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $cuerpo = erpCuerpoJson();
    $entrantes = isset($cuerpo['items']) && is_array($cuerpo['items']) ? $cuerpo['items'] : [$cuerpo];

    $stock = erpLeerJson('stock.json', []);
    $movs = erpLeerJson('stock_movimientos.json', []);
    $procesados = 0;

    foreach ($entrantes as $item) {
        if (!is_array($item)) continue;
        $vid = trim((string) ($item['variantId'] ?? ''));
        $tipo = (string) ($item['tipo'] ?? 'ingreso');
        if (!in_array($tipo, ['ingreso', 'egreso', 'ajuste_absoluto', 'merma', 'devolucion', 'config'], true)) {
            continue;
        }
        $extra = [];
        if (array_key_exists('minimo', $item)) $extra['minimo'] = $item['minimo'];
        if (array_key_exists('ubicacion', $item)) $extra['ubicacion'] = $item['ubicacion'];
        if (array_key_exists('costo', $item) && erpRolActual() === 'admin') {
            $extra['costo'] = $item['costo'];
        }
        erpAplicarMovimientoStock(
            $stock, $movs, $vid, $tipo,
            (float) ($item['cantidad'] ?? 0),
            (string) ($item['referencia'] ?? 'Ajuste manual'),
            $nombreUsuario,
            $extra
        );
        $procesados++;
        if ($procesados <= 3 && $tipo !== 'config') {
            registrar('Stock ' . $vid . ': ' . str_replace('_', ' ', $tipo) . ' ' . (float) ($item['cantidad'] ?? 0) . ' → quedan ' . ($stock[$vid]['actual'] ?? 0));
        }
    }
    if ($procesados > 3) registrar('y ' . ($procesados - 3) . ' artículos más');

    if ($procesados === 0) {
        salir(400, ['error' => 'No se indicaron ítems válidos de stock.']);
    }

    erpGuardarJson('stock.json', $stock);
    erpGuardarJson('stock_movimientos.json', $movs);

    salir(200, [
        'ok' => true,
        'procesados' => $procesados,
        'stock' => (object) $stock,
        'movimientos' => array_slice($movs, 0, 100),
    ]);
}

/* ── Ventas ── */
if ($accion === 'ventas' && $metodo === 'GET') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $ventas = erpLeerJson('ventas.json', []);
    if (erpRolActual() === 'deposito') {
        $ventas = array_map('erpSinImportes', $ventas);
    }
    salir(200, ['ok' => true, 'ventas' => array_values($ventas)]);
}

if ($accion === 'venta_crear' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $itemsRaw = isset($cuerpo['items']) && is_array($cuerpo['items']) ? $cuerpo['items'] : [];
    if (count($itemsRaw) === 0) {
        salir(400, ['error' => 'La venta debe tener al menos un producto.']);
    }

    $cfg = erpLeerConfig();
    $ivaPct = array_key_exists('ivaPct', $cuerpo) ? erpNum($cuerpo['ivaPct'], 0, 50) : (float) $cfg['ivaPct'];

    // Política comercial del cliente (Misiones, pago a 30 días, percepciones).
    // Lo que mande el formulario manda; si no lo manda, se aplica la regla.
    $clientesTodos = leerClientes();
    $cliRegistro = $clientesTodos[claveCuit($cuerpo['clienteClave'] ?? ($cuerpo['clienteCuit'] ?? ''))] ?? [];
    $reglas = erpReglasComerciales($cliRegistro, $cuerpo['provinciaEntrega'] ?? '', $cfg);

    $descPct = array_key_exists('descuentoPct', $cuerpo)
        ? erpNum($cuerpo['descuentoPct'], 0, 100)
        : $reglas['descuentoPct'];
    $percepcionPct = 0.0;
    $percepcionJur = '';
    $percepcionMonto = null;
    if (array_key_exists('percepcionPct', $cuerpo)) {
        $percepcionPct = erpNum($cuerpo['percepcionPct'], 0, 20);
        $percepcionJur = mb_substr(trim((string) ($cuerpo['percepcionJurisdiccion'] ?? $reglas['percepcionJurisdiccion'])), 0, 60);
    } elseif (array_key_exists('percepcionMonto', $cuerpo)) {
        $percepcionMonto = erpNum($cuerpo['percepcionMonto'], 0);
    } else {
        $percepcionPct = $reglas['percepcionPct'];
        $percepcionJur = $reglas['percepcionJurisdiccion'];
    }

    $items = [];
    $subtotal = 0.0;
    foreach ($itemsRaw as $it) {
        if (!is_array($it)) continue;
        $qty = erpCantidad($it['qty'] ?? 1);
        if ($qty <= 0) continue;
        $precio = max(0, round((float) ($it['precio'] ?? 0), 2));
        $linea = round($qty * $precio, 2);
        $subtotal += $linea;
        $items[] = [
            'variantId' => mb_substr((string) ($it['variantId'] ?? ''), 0, 60),
            'nombre' => mb_substr((string) ($it['nombre'] ?? ''), 0, 140),
            'medida' => mb_substr((string) ($it['medida'] ?? ''), 0, 80),
            'presentacion' => mb_substr((string) ($it['presentacion'] ?? ''), 0, 80),
            'descripcion' => mb_substr((string) ($it['descripcion'] ?? ''), 0, 160),
            'qty' => $qty,
            'precio' => $precio,
            'subtotal' => $linea,
        ];
    }

    if (count($items) === 0) {
        salir(400, ['error' => 'Las cantidades tienen que ser mayores a cero.']);
    }

    $subtotal = round($subtotal, 2);
    $descMonto = round($subtotal * ($descPct / 100), 2);
    $neto = round($subtotal - $descMonto, 2);
    $ivaMonto = round($neto * ($ivaPct / 100), 2);
    // La percepción de IIBB se calcula sobre el neto gravado (ya bonificado)
    if ($percepcionMonto === null) {
        $percepcionMonto = round($neto * ($percepcionPct / 100), 2);
    }
    $total = round($neto + $ivaMonto + $percepcionMonto, 2);

    $cliCuit = trim((string) ($cuerpo['clienteCuit'] ?? ''));
    $cliClave = claveCuit($cuerpo['clienteClave'] ?? $cliCuit);
    $cliNombre = mb_substr(trim((string) ($cuerpo['clienteNombre'] ?? 'Consumidor Final')), 0, 160);
    $condicionVenta = in_array($cuerpo['condicionVenta'] ?? 'ctacte', ['ctacte', 'contado'], true)
        ? $cuerpo['condicionVenta'] : 'ctacte';

    if ($condicionVenta === 'ctacte' && $cliClave === '') {
        salir(400, ['error' => 'Para vender en Cuenta Corriente hace falta el CUIT/CUIL del cliente.']);
    }

    $vend = erpVendedorDe($cliRegistro, $cfg, $cuerpo['vendedorId'] ?? null, $cuerpo['vendedor'] ?? null);
    if ($vend['vendedor'] === '') $vend['vendedor'] = mb_substr((string) $uActual['nombre'], 0, 80);

    // Un pedido web se convierte en venta una sola vez, aunque lo confirmen dos personas
    $pedidoRef = mb_substr((string) ($cuerpo['pedidoRef'] ?? ''), 0, 30);
    if ($pedidoRef !== '') {
        foreach (erpLeerJson('ventas.json', []) as $vx) {
            if (($vx['pedidoRef'] ?? '') === $pedidoRef && ($vx['estadoLogistico'] ?? '') !== 'anulado') {
                salir(409, ['error' => 'El pedido ' . $pedidoRef . ' ya está confirmado como ' . $vx['numero'] . '.']);
            }
        }
    }

    $numVenta = 'VTA-' . erpSiguienteNumero('venta', 8);
    $ventaId = erpId('vta');
    $bultos = max(1, (int) ($cuerpo['bultos'] ?? 1));

    $venta = [
        'id' => $ventaId,
        'numero' => $numVenta,
        'fecha' => date('c'),
        'pedidoRef' => $pedidoRef,
        'clienteClave' => $cliClave,
        'clienteNombre' => $cliNombre,
        'clienteCuit' => $cliCuit,
        'clienteTelefono' => mb_substr(trim((string) ($cuerpo['clienteTelefono'] ?? '')), 0, 60),
        'clienteCodigo' => mb_substr((string) ($cliRegistro['codigo'] ?? ''), 0, 20),
        'vendedorId' => $vend['vendedorId'],
        'vendedor' => $vend['vendedor'],
        'condicionVenta' => $condicionVenta,
        'estadoPago' => $condicionVenta === 'contado' ? 'pagado' : 'pendiente',
        'estadoLogistico' => 'pendiente_armado',
        'transporte' => mb_substr(trim((string) ($cuerpo['transporte'] ?? '')), 0, 120),
        'direccionEntrega' => mb_substr(trim((string) ($cuerpo['direccionEntrega'] ?? '')), 0, 200),
        'localidadEntrega' => mb_substr(trim((string) ($cuerpo['localidadEntrega'] ?? '')), 0, 100),
        'provinciaEntrega' => mb_substr(trim((string) ($cuerpo['provinciaEntrega'] ?? '')), 0, 80),
        'bultos' => $bultos,
        'pesoKg' => erpNum($cuerpo['pesoKg'] ?? 0, 0),
        'fragil' => !empty($cuerpo['fragil']),
        'notasDespacho' => mb_substr(trim((string) ($cuerpo['notasDespacho'] ?? '')), 0, 300),
        'detalleBultos' => is_array($cuerpo['detalleBultos'] ?? null) ? $cuerpo['detalleBultos'] : [],
        'items' => $items,
        'subtotal' => $subtotal,
        'descuentoPct' => $descPct,
        'descuentoMonto' => $descMonto,
        'neto' => $neto,
        'ivaPct' => $ivaPct,
        'ivaMonto' => $ivaMonto,
        'percepcionPct' => $percepcionPct,
        'percepcionJurisdiccion' => $percepcionJur,
        'percepcionMonto' => $percepcionMonto,
        'total' => $total,
        'comprobantesIds' => [],
        'stockDescontado' => empty($cuerpo['noDescontarStock']),
        'creadoPor' => $nombreUsuario,
    ];

    // 1. Descontar Stock
    if (empty($cuerpo['noDescontarStock'])) {
        $stock = erpLeerJson('stock.json', []);
        $movs = erpLeerJson('stock_movimientos.json', []);
        foreach ($items as $it) {
            if ($it['variantId'] !== '') {
                erpAplicarMovimientoStock($stock, $movs, $it['variantId'], 'egreso_venta', $it['qty'], $numVenta . ' · ' . $cliNombre, $nombreUsuario);
            }
        }
        erpGuardarJson('stock.json', $stock);
        erpGuardarJson('stock_movimientos.json', $movs);
    }

    // 2. Cuenta Corriente o Contado en Finanzas + Recibo
    if ($condicionVenta === 'ctacte' && $total > 0) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        erpRegistrarMovimientoCtaCte(
            $ctacte, $cliClave, 'debe', $total,
            $ventaId, $numVenta, 'Venta ' . $numVenta, $nombreUsuario
        );
        erpGuardarJson('ctacte.json', $ctacte);
    } elseif ($condicionVenta === 'contado' && $total > 0) {
        $cuenta = (string) ($cuerpo['cuentaCobro'] ?? 'efectivo');
        $numRec = 'REC-' . $cfg['puntoVenta'] . '-' . erpSiguienteNumero('recibo', 8);
        $recId = erpId('comp');

        $comps = erpLeerJson('comprobantes.json', []);
        array_unshift($comps, [
            'id' => $recId,
            'tipo' => 'recibo_x',
            'puntoVenta' => $cfg['puntoVenta'],
            'numero' => $numRec,
            'fechaEmision' => date('Y-m-d'),
            'creado' => date('c'),
            'clienteClave' => $cliClave,
            'clienteNombre' => $cliNombre,
            'clienteCuit' => $cliCuit,
            'ventaId' => $ventaId,
            'ventaNumero' => $numVenta,
            'total' => $total,
            'mediosPago' => [['medio' => $cuenta, 'monto' => $total, 'referencia' => 'Pago contado ' . $numVenta]],
            'imputaciones' => [['comprobanteLabel' => $numVenta, 'monto' => $total]],
            'observaciones' => 'Cobro contado al confirmar venta ' . $numVenta,
            'creadoPor' => $nombreUsuario,
        ]);
        erpGuardarJson('comprobantes.json', $comps);
        $venta['comprobantesIds'][] = $recId;

        $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
        erpRegistrarMovimientoFinanzas(
            $fin, 'ingreso', $cuenta, 'venta_cobro',
            'Cobro contado ' . $numRec . ' (' . $numVenta . ' · ' . $cliNombre . ')',
            $total, $nombreUsuario,
            ['clienteClave' => $cliClave, 'comprobanteId' => $recId]
        );
        erpGuardarJson('finanzas.json', $fin);
    }

    // 3. Guardar Venta
    $ventas = erpLeerJson('ventas.json', []);
    array_unshift($ventas, $venta);
    erpGuardarJson('ventas.json', $ventas);

    // 4. Vincular Pedido Web si proviene de cotizador
    if ($venta['pedidoRef'] !== '') {
        $estados = erpLeerJson('pedidos_estado.json', []);
        $ref = $venta['pedidoRef'];
        if (!isset($estados[$ref])) {
            $estados[$ref] = ['ref' => $ref, 'historial' => []];
        }
        $estados[$ref]['estado'] = 'enviado';
        $estados[$ref]['ventaId'] = $ventaId;
        $estados[$ref]['ventaNumero'] = $numVenta;
        $estados[$ref]['actualizado'] = date('c');
        erpGuardarJson('pedidos_estado.json', $estados);
    }

    // 5. Crear Tarea automática para Depósito
    if (!isset($cuerpo['crearTareaDeposito']) || !empty($cuerpo['crearTareaDeposito'])) {
        $tareas = erpLeerJson('tareas.json', []);
        array_unshift($tareas, [
            'id' => erpId('tsk'),
            'titulo' => 'Armar y etiquetar ' . $numVenta . ' · ' . $cliNombre,
            'descripcion' => 'Preparar ' . count($items) . (count($items) === 1 ? ' artículo' : ' artículos') . ' en ' . $bultos . ($bultos === 1 ? ' bulto' : ' bultos') . ($venta['transporte'] ? ' · Expreso: ' . $venta['transporte'] : ''),
            'categoria' => 'deposito',
            'prioridad' => 'alta',
            'estado' => 'pendiente',
            'asignadoRol' => 'deposito',
            'asignadoUsuario' => '',
            'fechaLimite' => date('Y-m-d'),
            'clienteClave' => $cliClave,
            'ventaId' => $ventaId,
            'ventaNumero' => $numVenta,
            'checklist' => [
                ['texto' => 'Controlar mercadería y cantidades', 'hecho' => false],
                ['texto' => 'Embalar e imprimir etiquetas de cajas', 'hecho' => false],
                ['texto' => 'Despachar / entregar con remito', 'hecho' => false],
            ],
            'creado' => date('c'),
            'actualizado' => date('c'),
            'creadoPor' => $nombreUsuario,
        ]);
        erpGuardarJson('tareas.json', $tareas);
    }

    registrar('Venta ' . $numVenta . ' · ' . $cliNombre . ' · ' . plata($total) . ($condicionVenta === 'contado' ? ' · contado' : ' · cuenta corriente'));
    salir(200, ['ok' => true, 'venta' => $venta]);
}

if ($accion === 'venta_actualizar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    if ($id === '') salir(400, ['error' => 'Falta el ID de la venta.']);

    $ventas = erpLeerJson('ventas.json', []);
    $idx = -1;
    foreach ($ventas as $i => $v) {
        if (($v['id'] ?? '') === $id) { $idx = $i; break; }
    }
    if ($idx < 0) {
        salir(404, ['error' => 'Venta no encontrada.']);
    }

    $venta = $ventas[$idx];
    $nuevoEstado = $cuerpo['estadoLogistico'] ?? $venta['estadoLogistico'];
    $permitidos = ['pendiente_armado', 'en_preparacion', 'empaquetado', 'despachado', 'entregado', 'anulado'];
    if (!in_array($nuevoEstado, $permitidos, true)) {
        salir(400, ['error' => 'Estado logístico inválido.']);
    }

    if (($venta['estadoLogistico'] ?? '') === 'anulado' && $nuevoEstado !== 'anulado') {
        salir(409, ['error' => 'La venta está anulada: no se puede reactivar. Cargala de nuevo.']);
    }
    $estadoPrevio = $venta['estadoLogistico'] ?? '';
    if ($nuevoEstado === 'anulado' && $estadoPrevio !== 'anulado') {
        if (erpRolActual() !== 'admin') {
            salir(403, ['error' => 'Solo el administrador puede anular una venta.']);
        }
        $motivo = mb_substr(trim((string) ($cuerpo['motivo'] ?? '')), 0, 200);
        $comps = erpLeerJson('comprobantes.json', []);
        $conNc = false;
        $stockDevuelto = empty($venta['stockDescontado'] ?? true);
        foreach ($comps as $c) {
            if (($c['ventaId'] ?? '') !== $id || !empty($c['anulado'])) continue;
            $tf = erpTipoFiscal($c['tipo'] ?? '');
            if (!empty($c['stockDevuelto'])) $stockDevuelto = true;
            if (!$tf || $tf['clase'] !== 'factura') continue;
            if (empty($c['anuladaPorNc'])) {
                salir(409, ['error' => 'La venta tiene la Factura ' . ($c['numero'] ?? '') . '. Primero hacé «Anular y crear NC» en esa factura (o anulala, si no tiene CAE) y después anulá la venta.']);
            }
            $conNc = true; // la Nota de Crédito ya canceló la deuda
        }

        if (!$stockDevuelto) {
            $stock = erpLeerJson('stock.json', []);
            $movs = erpLeerJson('stock_movimientos.json', []);
            foreach (($venta['items'] ?? []) as $it) {
                if (!empty($it['variantId'])) {
                    erpAplicarMovimientoStock($stock, $movs, $it['variantId'], 'anulacion_venta', $it['qty'], 'Anulación ' . $venta['numero'], $nombreUsuario);
                }
            }
            erpGuardarJson('stock.json', $stock);
            erpGuardarJson('stock_movimientos.json', $movs);
        }

        // Cuenta corriente: se quita el cargo y lo que el cliente ya había pagado queda a su favor
        if (!$conNc) {
            $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
            foreach (array_keys($ctacte['movimientos']) as $i) {
                $m = $ctacte['movimientos'][$i];
                if (($m['comprobanteId'] ?? '') !== $id || ($m['tipo'] ?? '') !== 'debe' || !empty($m['anulado'])) continue;
                erpLiberarDebe($ctacte, $m['id']);
                $ctacte['movimientos'][$i]['anulado'] = true;
                $ctacte['movimientos'][$i]['saldoPendiente'] = 0;
                $ctacte['movimientos'][$i]['estadoPago'] = 'anulado';
            }
            erpGuardarJson('ctacte.json', $ctacte);
        }

        // Recibo de contado: se anula y la plata sale de la caja. Remito: se anula.
        $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
        foreach ($comps as $i => $c) {
            if (($c['ventaId'] ?? '') !== $id || !empty($c['anulado']) || !in_array($c['tipo'] ?? '', ['recibo_x', 'remito_r'], true)) continue;
            $comps[$i]['anulado'] = true;
            $comps[$i]['fechaAnulacion'] = date('c');
            $comps[$i]['anuladoPor'] = $nombreUsuario;
            $comps[$i]['motivoAnulacion'] = 'Se anuló la venta ' . $venta['numero'];
            if ($c['tipo'] === 'remito_r') { $comps[$i]['estado'] = 'anulado'; continue; }
            foreach ((array) ($c['mediosPago'] ?? []) as $mp) {
                erpRegistrarMovimientoFinanzas(
                    $fin, 'egreso', (string) ($mp['medio'] ?? 'efectivo'), 'anulacion_cobro',
                    'Devolución por anular ' . $venta['numero'] . ' (' . ($c['numero'] ?? '') . ' · ' . ($venta['clienteNombre'] ?? '') . ')',
                    (float) ($mp['monto'] ?? 0), $nombreUsuario,
                    ['clienteClave' => $venta['clienteClave'] ?? '', 'comprobanteId' => $c['id']]
                );
            }
        }
        erpGuardarJson('comprobantes.json', $comps);
        erpGuardarJson('finanzas.json', $fin);

        // La tarea de armado ya no corre y el pedido web se puede volver a confirmar
        $tareas = erpLeerJson('tareas.json', []);
        foreach ($tareas as $i => $t) {
            if (($t['ventaId'] ?? '') === $id && ($t['estado'] ?? '') !== 'completada') {
                $tareas[$i]['estado'] = 'completada';
                $tareas[$i]['descripcion'] = 'Venta anulada: no preparar.';
                $tareas[$i]['actualizado'] = date('c');
            }
        }
        erpGuardarJson('tareas.json', $tareas);
        if (($venta['pedidoRef'] ?? '') !== '') {
            $estados = erpLeerJson('pedidos_estado.json', []);
            if (($estados[$venta['pedidoRef']]['ventaId'] ?? '') === $id) {
                $estados[$venta['pedidoRef']] = ['estado' => 'cotizado', 'ventaId' => '', 'ventaNumero' => '', 'actualizado' => date('c')] + $estados[$venta['pedidoRef']];
                erpGuardarJson('pedidos_estado.json', $estados);
            }
        }
        $venta['motivoAnulacion'] = $motivo;
        $venta['anuladoPor'] = $nombreUsuario;
        $venta['fechaAnulacion'] = date('c');
        $venta['estadoPago'] = 'anulado';
    }

    $venta['estadoLogistico'] = $nuevoEstado;
    if (array_key_exists('bultos', $cuerpo)) $venta['bultos'] = max(1, (int) $cuerpo['bultos']);
    if (array_key_exists('transporte', $cuerpo)) $venta['transporte'] = mb_substr(trim((string) $cuerpo['transporte']), 0, 120);
    if (array_key_exists('direccionEntrega', $cuerpo)) $venta['direccionEntrega'] = mb_substr(trim((string) $cuerpo['direccionEntrega']), 0, 200);
    if (array_key_exists('localidadEntrega', $cuerpo)) $venta['localidadEntrega'] = mb_substr(trim((string) $cuerpo['localidadEntrega']), 0, 100);
    if (array_key_exists('provinciaEntrega', $cuerpo)) $venta['provinciaEntrega'] = mb_substr(trim((string) $cuerpo['provinciaEntrega']), 0, 80);
    if (array_key_exists('pesoKg', $cuerpo)) $venta['pesoKg'] = erpNum($cuerpo['pesoKg'], 0);
    if (array_key_exists('fragil', $cuerpo)) $venta['fragil'] = (bool) $cuerpo['fragil'];
    if (array_key_exists('notasDespacho', $cuerpo)) $venta['notasDespacho'] = mb_substr(trim((string) $cuerpo['notasDespacho']), 0, 300);
    if (array_key_exists('detalleBultos', $cuerpo) && is_array($cuerpo['detalleBultos'])) $venta['detalleBultos'] = $cuerpo['detalleBultos'];
    $venta['actualizado'] = date('c');

    $ventas[$idx] = $venta;
    erpGuardarJson('ventas.json', $ventas);
    if ($nuevoEstado !== $estadoPrevio) {
        registrar(($nuevoEstado === 'anulado' ? 'Anuló la venta ' : 'Pasó a «' . str_replace('_', ' ', $nuevoEstado) . '» la venta ') . $venta['numero'] . ' · ' . ($venta['clienteNombre'] ?? '')
            . ($nuevoEstado === 'anulado' ? ' · ' . plata($venta['total'] ?? 0) . (!empty($venta['motivoAnulacion']) ? ' · ' . $venta['motivoAnulacion'] : '') : ''));
    }
    salir(200, ['ok' => true, 'venta' => erpRolActual() === 'deposito' ? erpSinImportes($venta) : $venta]);
}

/* ── Facturación y Comprobantes ── */
if ($accion === 'comprobantes' && $metodo === 'GET') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $comps = erpLeerJson('comprobantes.json', []);
    if (erpRolActual() === 'deposito') {
        $comps = array_map('erpSinImportes', array_values(array_filter($comps, fn($c) => ($c['tipo'] ?? '') === 'remito_r')));
    }
    salir(200, ['ok' => true, 'comprobantes' => array_values($comps)]);
}

if ($accion === 'comprobante_archivo' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $dir = carpeta() . '/comprobantes_archivos';
    if (!is_dir($dir) && !@mkdir($dir, 0750, true)) {
        salir(500, ['error' => 'No se pudo preparar la carpeta de comprobantes.']);
    }

    if (isset($_FILES['archivo'])) {
        $f = $_FILES['archivo'];
        if (!is_array($f) || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) {
            salir(400, ['error' => 'No se pudo recibir el archivo.']);
        }
        $bytes = @file_get_contents($f['tmp_name']);
    } else {
        $cuerpo = erpCuerpoJson();
        $data = (string) ($cuerpo['data'] ?? '');
        if (!preg_match('/^data:(application\/pdf|image\/[a-z+]+);base64,(.+)$/s', $data, $m)) {
            salir(400, ['error' => 'Formato de archivo inválido (solo PDF o imagen).']);
        }
        $bytes = base64_decode($m[2], true);
    }

    if ($bytes === false || $bytes === '') salir(400, ['error' => 'Archivo vacío o dañado.']);
    if (strlen($bytes) > MAX_ARCHIVO_COMPROBANTE) salir(413, ['error' => 'El archivo supera los 5 MB.']);

    $ext = '';
    if (strncmp($bytes, '%PDF-', 5) === 0) {
        $ext = 'pdf';
    } else {
        $info = @getimagesizefromstring($bytes);
        $map = [IMAGETYPE_JPEG => 'jpg', IMAGETYPE_PNG => 'png', IMAGETYPE_WEBP => 'webp'];
        if ($info !== false && isset($map[$info[2]])) {
            $ext = $map[$info[2]];
        }
    }
    if ($ext === '') salir(400, ['error' => 'Solo se admiten archivos PDF, JPG, PNG o WEBP.']);

    $nombre = bin2hex(random_bytes(12)) . '.' . $ext;
    if (@file_put_contents($dir . '/' . $nombre, $bytes) === false) {
        salir(500, ['error' => 'No se pudo guardar el archivo.']);
    }
    @chmod($dir . '/' . $nombre, 0640);
    salir(200, ['ok' => true, 'archivo' => $nombre]);
}

if ($accion === 'comprobante_pdf' && $metodo === 'GET') {
    $id = (string) ($_GET['id'] ?? '');
    $token = (string) ($_GET['t'] ?? '');
    $comps = erpLeerJson('comprobantes.json', []);
    $comp = null;
    foreach ($comps as $c) {
        if (($c['id'] ?? '') === $id) { $comp = $c; break; }
    }
    if ($comp === null || empty($comp['archivo'])) {
        salir(404, ['error' => 'Comprobante o archivo adjunto inexistente.']);
    }

    $autorizado = estaLogueado();
    if (!$autorizado && preg_match('/^[a-f0-9]{32}$/', $token)) {
        $clientes = leerClientes();
        $cli = $clientes[$comp['clienteClave'] ?? ''] ?? null;
        if ($cli && isset($cli['shareToken']) && hash_equals((string) $cli['shareToken'], $token)
            && (empty($cli['shareVence']) || $cli['shareVence'] >= date('Y-m-d'))) {
            $autorizado = true;
        }
    }
    if (!$autorizado) {
        salir(401, ['error' => 'No autorizado para descargar este comprobante.']);
    }

    $archivo = (string) $comp['archivo'];
    if (!preg_match('/^[a-f0-9]{24}\.(pdf|jpg|png|webp)$/', $archivo, $m)) {
        salir(404, ['error' => 'Archivo inválido.']);
    }
    $ruta = carpeta() . '/comprobantes_archivos/' . $archivo;
    if (!is_file($ruta)) salir(404, ['error' => 'Archivo no encontrado en el servidor.']);

    $mimes = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
    header('Content-Type: ' . $mimes[$m[1]]);
    header('Content-Disposition: inline; filename="' . preg_replace('/[^A-Za-z0-9._-]/', '_', $comp['numero'] ?: 'comprobante') . '.' . $m[1] . '"');
    header('Cache-Control: private, max-age=3600');
    readfile($ruta);
    exit;
}

if ($accion === 'comprobante_crear' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $tipo = (string) ($cuerpo['tipo'] ?? '');
    $tiposValidos = [
        'presupuesto_x', 'remito_r', 'recibo_x',
        'factura_a', 'factura_b', 'factura_c',
        'nota_credito_a', 'nota_credito_b', 'nota_credito_c',
        'nota_debito_a', 'nota_debito_b', 'nota_debito_c',
    ];
    if (!in_array($tipo, $tiposValidos, true)) {
        salir(400, ['error' => 'Tipo de comprobante inválido.']);
    }

    $cfg = erpLeerConfig();
    $pv = str_pad(preg_replace('/\D/', '', (string) ($cuerpo['puntoVenta'] ?? $cfg['puntoVenta'])), 4, '0', STR_PAD_LEFT);
    $numInput = trim((string) ($cuerpo['numero'] ?? ''));

    if ($numInput === '') {
        $prefMap = [
            'presupuesto_x' => 'PRE', 'remito_r' => 'REM', 'recibo_x' => 'REC',
        ];
        // Facturas y notas fiscales: formato ARCA "PPPP-NNNNNNNN" (ej. 0004-00000001);
        // el tipo y la letra ya los dice el comprobante.
        $numero = (isset($prefMap[$tipo]) ? $prefMap[$tipo] . '-' : '') . $pv . '-' . erpSiguienteNumero('comp_' . $tipo, 8);
    } else {
        $numero = mb_substr($numInput, 0, 40);
    }

    $ventaId = (string) ($cuerpo['ventaId'] ?? '');
    $ventaNumero = (string) ($cuerpo['ventaNumero'] ?? '');

    // Si viene de una venta, lo que no mande el formulario se toma de la venta
    $ventaOrigen = null;
    if ($ventaId !== '') {
        foreach (erpLeerJson('ventas.json', []) as $vx) {
            if (($vx['id'] ?? '') === $ventaId) { $ventaOrigen = $vx; break; }
        }
        if ($ventaOrigen !== null) {
            foreach (['subtotal', 'descuentoPct', 'descuentoMonto', 'neto', 'ivaPct', 'ivaMonto',
                      'percepcionPct', 'percepcionJurisdiccion', 'percepcionMonto', 'items',
                      'clienteNombre', 'clienteCuit', 'clienteClave', 'clienteTelefono', 'clienteCodigo',
                      'vendedorId', 'vendedor', 'condicionVenta'] as $k) {
                if (!array_key_exists($k, $cuerpo) && array_key_exists($k, $ventaOrigen)) {
                    $cuerpo[$k] = $ventaOrigen[$k];
                }
            }
            if ($ventaNumero === '') $ventaNumero = (string) ($ventaOrigen['numero'] ?? '');
            if (($ventaOrigen['estadoLogistico'] ?? '') === 'anulado') salir(409, ['error' => 'La venta ' . $ventaNumero . ' está anulada.']);
        }
    }
    if ($tipo === 'recibo_x') {
        salir(400, ['error' => 'Los recibos se emiten desde «Registrar cobranza», que además actualiza la caja y la cuenta corriente.']);
    }
    $fiscal = erpTipoFiscal($tipo);
    if ($fiscal) {
        foreach (erpLeerJson('comprobantes.json', []) as $cx) {
            if (!empty($cx['anulado']) || !erpTipoFiscal($cx['tipo'] ?? '')) continue;
            if (($cx['tipo'] ?? '') === $tipo && ($cx['numero'] ?? '') === $numero) {
                salir(409, ['error' => 'Ya hay un comprobante de ese tipo con el número ' . $numero . '.']);
            }
            if ($fiscal['clase'] === 'factura' && $ventaId !== '' && ($cx['ventaId'] ?? '') === $ventaId
                && strpos($cx['tipo'], 'factura_') === 0 && empty($cx['anuladaPorNc'])) {
                salir(409, ['error' => 'La venta ' . $ventaNumero . ' ya tiene la Factura ' . ($cx['numero'] ?? '') . '.']);
            }
        }
    }

    $cliCuit = trim((string) ($cuerpo['clienteCuit'] ?? ''));
    $cliClave = claveCuit($cuerpo['clienteClave'] ?? $cliCuit);
    $cliNombre = mb_substr(trim((string) ($cuerpo['clienteNombre'] ?? '')), 0, 160);
    $cliRegistro = $cliClave !== '' ? (leerClientes()[$cliClave] ?? []) : [];
    $archivo = (string) ($cuerpo['archivo'] ?? '');
    if ($archivo !== '' && !preg_match('/^[a-f0-9]{24}\.(pdf|jpg|png|webp)$/', $archivo)) {
        salir(400, ['error' => 'Referencia de archivo adjunto inválida.']);
    }

    $vend = erpVendedorDe($cliRegistro, $cfg, $cuerpo['vendedorId'] ?? null, $cuerpo['vendedor'] ?? null);

    // Comprobante asociado (la factura que corrige una NC o ND)
    $asocId = mb_substr((string) ($cuerpo['comprobanteAsociadoId'] ?? ''), 0, 40);
    $asocNumero = mb_substr((string) ($cuerpo['comprobanteAsociadoNumero'] ?? ''), 0, 40);
    $asociado = null;
    if ($asocId !== '') {
        foreach (erpLeerJson('comprobantes.json', []) as $cx) {
            if (($cx['id'] ?? '') === $asocId) { $asociado = $cx; break; }
        }
        if ($asociado === null) salir(400, ['error' => 'El comprobante asociado no existe.']);
        if ($asocNumero === '') $asocNumero = (string) ($asociado['numero'] ?? '');
    }

    $neto = erpNum($cuerpo['neto'] ?? 0, 0);
    $ivaPct = erpNum($cuerpo['ivaPct'] ?? $cfg['ivaPct'], 0, 50);
    $ivaMonto = array_key_exists('ivaMonto', $cuerpo) ? erpNum($cuerpo['ivaMonto'], 0) : round($neto * ($ivaPct / 100), 2);
    $percep = erpNum($cuerpo['percepcionMonto'] ?? 0, 0);
    $total = array_key_exists('total', $cuerpo) && (float) $cuerpo['total'] > 0
        ? erpNum($cuerpo['total'], 0)
        : round($neto + $ivaMonto + $percep, 2);
    if ($fiscal && $total <= 0) {
        salir(400, ['error' => 'El importe del comprobante tiene que ser mayor a cero.']);
    }
    if ($fiscal && abs($total - ($neto + $ivaMonto + $percep)) > 1) {
        salir(400, ['error' => 'El total (' . plata($total) . ') no coincide con neto + IVA + percepción (' . plata($neto + $ivaMonto + $percep) . ').']);
    }
    $devuelveStock = $fiscal && $fiscal['clase'] === 'nota_credito' && !empty($cuerpo['devolverStock']);

    $compId = erpId('comp');
    $comp = [
        'id' => $compId,
        'tipo' => $tipo,
        'puntoVenta' => $pv,
        'numero' => $numero,
        'fechaEmision' => erpFecha($cuerpo['fechaEmision'] ?? '', date('Y-m-d')),
        'fechaVto' => mb_substr((string) ($cuerpo['fechaVto'] ?? ''), 0, 20),
        'cae' => mb_substr(preg_replace('/[^0-9]/', '', (string) ($cuerpo['cae'] ?? '')), 0, 20),
        'vtoCae' => mb_substr((string) ($cuerpo['vtoCae'] ?? ''), 0, 20),
        'clienteClave' => $cliClave,
        'clienteNombre' => $cliNombre,
        'clienteCuit' => $cliCuit,
        'clienteCondicion' => mb_substr((string) ($cuerpo['clienteCondicion'] ?? ($cliRegistro['condicion'] ?? '')), 0, 60),
        'clienteDireccion' => mb_substr((string) ($cuerpo['clienteDireccion'] ?? ($cliRegistro['direccion'] ?? '')), 0, 200),
        'clienteLocalidad' => mb_substr((string) ($cuerpo['clienteLocalidad'] ?? ($cliRegistro['localidad'] ?? '')), 0, 100),
        'clienteProvincia' => mb_substr((string) ($cuerpo['clienteProvincia'] ?? ($cliRegistro['provincia'] ?? '')), 0, 80),
        'clienteTelefono' => mb_substr((string) ($cuerpo['clienteTelefono'] ?? ($cliRegistro['telefono'] ?? '')), 0, 60),
        'clienteCodigo' => mb_substr((string) ($cuerpo['clienteCodigo'] ?? ($cliRegistro['codigo'] ?? '')), 0, 20),
        'vendedorId' => $vend['vendedorId'],
        'vendedor' => $vend['vendedor'],
        'condicionVenta' => in_array($cuerpo['condicionVenta'] ?? '', ['ctacte', 'contado'], true) ? $cuerpo['condicionVenta'] : 'ctacte',
        'ventaId' => $ventaId,
        'ventaNumero' => $ventaNumero,
        'items' => is_array($cuerpo['items'] ?? null) ? array_values(array_filter($cuerpo['items'], 'is_array')) : [],
        'subtotal' => erpNum($cuerpo['subtotal'] ?? $neto, 0),
        'descuentoPct' => erpNum($cuerpo['descuentoPct'] ?? 0, 0, 100),
        'descuentoMonto' => erpNum($cuerpo['descuentoMonto'] ?? 0, 0),
        'neto' => $neto,
        'ivaPct' => $ivaPct,
        'ivaMonto' => $ivaMonto,
        'percepcionPct' => erpNum($cuerpo['percepcionPct'] ?? 0, 0, 20),
        'percepcionJurisdiccion' => mb_substr((string) ($cuerpo['percepcionJurisdiccion'] ?? ''), 0, 60),
        'percepcionMonto' => $percep,
        'total' => $total,
        'comprobanteAsociadoId' => $asocId,
        'comprobanteAsociadoNumero' => $asocNumero,
        'archivo' => $archivo,
        'stockDevuelto' => $devuelveStock,
        'observaciones' => mb_substr(trim((string) ($cuerpo['observaciones'] ?? '')), 0, 400),
        'creado' => date('c'),
        'creadoPor' => $nombreUsuario,
    ];
    if ($tipo === 'remito_r') {
        $comp['estado'] = 'emitido';
        foreach (['transporte' => 120, 'direccionEntrega' => 200] as $k => $lim) {
            $comp[$k] = mb_substr(trim((string) ($cuerpo[$k] ?? ($ventaOrigen[$k] ?? ''))), 0, $lim);
        }
        $comp['bultos'] = max(1, (int) ($cuerpo['bultos'] ?? ($ventaOrigen['bultos'] ?? 1)));
    }

    $comps = erpLeerJson('comprobantes.json', []);
    array_unshift($comps, $comp);
    erpGuardarJson('comprobantes.json', $comps);

    // Vincular con Venta si corresponde
    if ($ventaId !== '') {
        $ventas = erpLeerJson('ventas.json', []);
        foreach ($ventas as &$v) {
            if (($v['id'] ?? '') === $ventaId) {
                if (!isset($v['comprobantesIds']) || !is_array($v['comprobantesIds'])) $v['comprobantesIds'] = [];
                $v['comprobantesIds'][] = $compId;
                if ($tipo === 'remito_r') {
                    $v['remitoId'] = $compId;
                    $v['remitoNumero'] = $numero;
                }
                break;
            }
        }
        unset($v);
        erpGuardarJson('ventas.json', $ventas);
    }

    // Impacto en Cuenta Corriente para Facturas libres, Notas de Débito y Notas de Crédito
    $esFactura = strpos($tipo, 'factura_') === 0;
    $esNC = strpos($tipo, 'nota_credito_') === 0;
    $esND = strpos($tipo, 'nota_debito_') === 0;

    if ($cliClave !== '' && $total > 0) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);

        if ($esFactura) {
            $yaTieneCargo = false;
            if ($ventaId !== '') {
                foreach ($ctacte['movimientos'] as &$m) {
                    if (($m['comprobanteId'] ?? '') === $ventaId && ($m['tipo'] ?? '') === 'debe' && empty($m['anulado'])) {
                        // Actualizar etiqueta del cargo existente de la venta para mostrar la Factura oficial
                        $m['comprobanteLabel'] = $numero . ' (' . ($m['comprobanteLabel'] ?? '') . ')';
                        $yaTieneCargo = true;
                        break;
                    }
                }
                unset($m);
            }
            if (!$yaTieneCargo && !empty($cuerpo['imputarCtaCte'])) {
                erpRegistrarMovimientoCtaCte($ctacte, $cliClave, 'debe', $total, $compId, $numero, 'Factura ' . $numero, $nombreUsuario);
            }
        } elseif ($esND) {
            erpRegistrarMovimientoCtaCte($ctacte, $cliClave, 'debe', $total, $compId, $numero, 'Nota de Débito ' . $numero, $nombreUsuario);
        } elseif ($esNC) {
            erpRegistrarMovimientoCtaCte($ctacte, $cliClave, 'haber', $total, $compId, $numero, 'Nota de Crédito ' . $numero, $nombreUsuario);
            // Si corrige una factura, se aplica primero a la deuda de esa factura; lo que sobre queda a cuenta
            if ($asociado !== null) {
                $iD = erpIndiceDebeDe($ctacte, $asociado);
                if ($iD >= 0) erpImputar($ctacte, count($ctacte['movimientos']) - 1, $iD, $total);
            }
        }

        erpGuardarJson('ctacte.json', $ctacte);
        erpSincronizarPagoVentas($ctacte);
    }

    // Devolución de stock si es Nota de Crédito con devolución
    if ($devuelveStock && count($comp['items']) > 0) {
        $stock = erpLeerJson('stock.json', []);
        $movs = erpLeerJson('stock_movimientos.json', []);
        foreach ($comp['items'] as $it) {
            if (!empty($it['variantId'])) {
                erpAplicarMovimientoStock($stock, $movs, $it['variantId'], 'devolucion', (float) ($it['qty'] ?? 1), 'NC ' . $numero, $nombreUsuario);
            }
        }
        erpGuardarJson('stock.json', $stock);
        erpGuardarJson('stock_movimientos.json', $movs);
    }

    registrar('Emitió ' . erpNombreTipo($tipo) . ' ' . $numero . ' · ' . $cliNombre . ' · ' . plata($total));
    salir(200, ['ok' => true, 'comprobante' => $comp]);
}

/* ── Nota de Crédito por descuento de pago (30 días 27,75% / 60 días 15%) ──
   A los clientes que se les factura sin bonificación, el descuento se les
   reconoce después con una NC sobre la factura, según la fecha en que pagan. */
if ($accion === 'nc_descuento_pago' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $cfg = erpLeerConfig();
    $facturaId = (string) ($cuerpo['facturaId'] ?? '');

    $comps = erpLeerJson('comprobantes.json', []);
    $fac = null;
    foreach ($comps as $c) {
        if (($c['id'] ?? '') === $facturaId) { $fac = $c; break; }
    }
    $tf = $fac ? erpTipoFiscal($fac['tipo'] ?? '') : null;
    if (!$fac || !$tf || $tf['clase'] !== 'factura') {
        salir(404, ['error' => 'Factura inexistente.']);
    }
    if (!empty($fac['anulado']) || !empty($fac['anuladaPorNc'])) {
        salir(409, ['error' => 'La factura está anulada.']);
    }
    if ((float) ($fac['descuentoPct'] ?? 0) > 0) {
        salir(409, ['error' => 'Esta factura ya tiene la bonificación aplicada en la propia factura.']);
    }
    foreach ($comps as $c) {
        if (($c['comprobanteAsociadoId'] ?? '') === $facturaId && ($c['motivo'] ?? '') === 'descuento_pago' && empty($c['anulado'])) {
            salir(409, ['error' => 'Ya se emitió la Nota de Crédito por descuento de esta factura (' . ($c['numero'] ?? '') . ').']);
        }
    }

    $fechaPago = erpFecha($cuerpo['fechaPago'] ?? '', date('Y-m-d'));
    if ($fechaPago < substr((string) ($fac['fechaEmision'] ?? ''), 0, 10)) {
        salir(400, ['error' => 'La fecha de pago es anterior a la factura.']);
    }
    $fEmi = DateTime::createFromFormat('Y-m-d', substr((string) ($fac['fechaEmision'] ?? date('Y-m-d')), 0, 10)) ?: new DateTime();
    $fPag = DateTime::createFromFormat('Y-m-d', $fechaPago) ?: new DateTime();
    $dias = (int) $fEmi->diff($fPag)->format('%r%a');

    if (array_key_exists('pct', $cuerpo) && (float) $cuerpo['pct'] > 0) {
        $pct = erpNum($cuerpo['pct'], 0, 100);
    } elseif ($dias <= 30 + (int) $cfg['diasGraciaPago']) {
        $pct = (float) $cfg['bonifPago30Pct'];
    } elseif ($dias <= 60 + (int) $cfg['diasGraciaPago']) {
        $pct = (float) $cfg['bonifPago60Pct'];
    } else {
        salir(400, ['error' => 'Pagó a ' . $dias . ' días: fuera de plazo, no corresponde descuento.']);
    }

    $ivaPct = (float) ($fac['ivaPct'] ?? $cfg['ivaPct']);
    $netoNc = round((float) ($fac['neto'] ?? 0) * $pct / 100, 2);
    $ivaNc = round($netoNc * $ivaPct / 100, 2);
    $percPct = (float) ($fac['percepcionPct'] ?? 0);
    $percNc = round($netoNc * $percPct / 100, 2); // se revierte en proporción
    $totalNc = round($netoNc + $ivaNc + $percNc, 2);
    if ($totalNc <= 0) {
        salir(400, ['error' => 'El importe de la Nota de Crédito da cero.']);
    }

    $tipoNc = 'nota_credito_' . $tf['letra'];
    $pv = str_pad(preg_replace('/\D/', '', (string) ($fac['puntoVenta'] ?? $cfg['puntoVenta'])), 4, '0', STR_PAD_LEFT);
    $numInput = trim((string) ($cuerpo['numero'] ?? ''));
    $numero = $numInput !== '' ? mb_substr($numInput, 0, 40) : $pv . '-' . erpSiguienteNumero('comp_' . $tipoNc, 8);
    $pctTxt = rtrim(rtrim(number_format($pct, 2, ',', ''), '0'), ',');
    $concepto = 'Bonificación por pago a ' . max(0, $dias) . ' días (' . $pctTxt . '%) s/ Factura ' . ($fac['numero'] ?? '');

    $ncId = erpId('comp');
    $nc = [
        'id' => $ncId,
        'tipo' => $tipoNc,
        'motivo' => 'descuento_pago',
        'puntoVenta' => $pv,
        'numero' => $numero,
        'fechaEmision' => date('Y-m-d'),
        'fechaPago' => $fechaPago,
        'diasPago' => $dias,
        'cae' => mb_substr(preg_replace('/[^0-9]/', '', (string) ($cuerpo['cae'] ?? '')), 0, 20),
        'vtoCae' => mb_substr((string) ($cuerpo['vtoCae'] ?? ''), 0, 20),
        'comprobanteAsociadoId' => $facturaId,
        'comprobanteAsociadoNumero' => (string) ($fac['numero'] ?? ''),
        'items' => [[
            'variantId' => '',
            'nombre' => $concepto,
            'medida' => '', 'presentacion' => '',
            'qty' => 1, 'precio' => $netoNc, 'subtotal' => $netoNc,
        ]],
        'subtotal' => $netoNc,
        'descuentoPct' => 0,
        'descuentoMonto' => 0,
        'neto' => $netoNc,
        'ivaPct' => $ivaPct,
        'ivaMonto' => $ivaNc,
        'percepcionPct' => $percPct,
        'percepcionJurisdiccion' => (string) ($fac['percepcionJurisdiccion'] ?? ''),
        'percepcionMonto' => $percNc,
        'total' => $totalNc,
        'observaciones' => mb_substr(trim((string) ($cuerpo['observaciones'] ?? $concepto)), 0, 400),
        'creado' => date('c'),
        'creadoPor' => $nombreUsuario,
    ];
    foreach (['clienteClave', 'clienteNombre', 'clienteCuit', 'clienteCondicion', 'clienteDireccion',
              'clienteLocalidad', 'clienteProvincia', 'clienteTelefono', 'clienteCodigo',
              'vendedor', 'condicionVenta', 'ventaId', 'ventaNumero'] as $k) {
        $nc[$k] = $fac[$k] ?? '';
    }
    array_unshift($comps, $nc);
    erpGuardarJson('comprobantes.json', $comps);

    // Cuenta corriente: haber por el total de la NC, imputado a la deuda de esa factura
    $cliClave = (string) ($fac['clienteClave'] ?? '');
    if ($cliClave !== '') {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        $imputaciones = [];
        $restante = $totalNc;
        $origenes = array_values(array_filter([$facturaId, (string) ($fac['ventaId'] ?? '')]));
        foreach ($ctacte['movimientos'] as $i => $m) {
            if ($restante <= 0) break;
            if (($m['clave'] ?? '') !== $cliClave || ($m['tipo'] ?? '') !== 'debe' || !empty($m['anulado'])) continue;
            if (!in_array($m['comprobanteId'] ?? '', $origenes, true)) continue;
            $pend = (float) ($m['saldoPendiente'] ?? 0);
            if ($pend <= 0) continue;
            $aplicado = min($restante, $pend);
            $nuevo = round($pend - $aplicado, 2);
            $ctacte['movimientos'][$i]['saldoPendiente'] = $nuevo <= 0.01 ? 0 : $nuevo;
            $ctacte['movimientos'][$i]['estadoPago'] = $nuevo <= 0.01 ? 'pagado' : 'parcial';
            $imputaciones[] = ['movimientoId' => $m['id'], 'comprobanteLabel' => $m['comprobanteLabel'] ?? '', 'monto' => round($aplicado, 2)];
            $restante = round($restante - $aplicado, 2);
        }
        erpRegistrarMovimientoCtaCte($ctacte, $cliClave, 'haber', $totalNc, $ncId, $numero,
            'Nota de Crédito ' . $numero . ' · ' . $concepto, $nombreUsuario, ['imputaciones' => $imputaciones]);
        erpGuardarJson('ctacte.json', $ctacte);
    }

    registrar('Emitió ' . erpNombreTipo($tipoNc) . ' ' . $numero . ' por descuento de pago · ' . ($fac['clienteNombre'] ?? '') . ' · ' . plata($totalNc));
    salir(200, ['ok' => true, 'comprobante' => $nc, 'dias' => $dias, 'pct' => $pct]);
}

/* ── Cuenta Corriente y Recibos ── */
if ($accion === 'ctacte' && $metodo === 'GET') {
    erpExigirRol(['admin', 'ventas']);
    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $saldos = [];
    foreach (($ctacte['movimientos'] ?? []) as $m) {
        if (!empty($m['anulado'])) continue;
        $k = $m['clave'] ?? '';
        if ($k === '') continue;
        if (!isset($saldos[$k])) $saldos[$k] = ['debe' => 0.0, 'haber' => 0.0, 'saldo' => 0.0];
        $monto = (float) ($m['monto'] ?? 0);
        if (($m['tipo'] ?? '') === 'debe') $saldos[$k]['debe'] += $monto;
        else $saldos[$k]['haber'] += $monto;
        $saldos[$k]['saldo'] = round($saldos[$k]['debe'] - $saldos[$k]['haber'], 2);
        $saldos[$k]['debe'] = round($saldos[$k]['debe'], 2);
        $saldos[$k]['haber'] = round($saldos[$k]['haber'], 2);
    }
    salir(200, [
        'ok' => true,
        'movimientos' => array_values($ctacte['movimientos'] ?? []),
        'saldos' => (object) $saldos,
    ]);
}

if ($accion === 'ctacte_ajuste' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? '');
    $tipo = ($cuerpo['tipo'] ?? 'debe') === 'haber' ? 'haber' : 'debe';
    $monto = erpNum($cuerpo['monto'] ?? 0, 0);
    $concepto = trim((string) ($cuerpo['concepto'] ?? 'Saldo inicial / Ajuste'));
    if ($clave === '' || $monto <= 0) {
        salir(400, ['error' => 'Indicá un cliente y un importe válido mayor a cero.']);
    }

    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $mov = erpRegistrarMovimientoCtaCte($ctacte, $clave, $tipo, $monto, '', 'AJUSTE', $concepto, $nombreUsuario);
    erpGuardarJson('ctacte.json', $ctacte);
    registrar('Ajuste de cuenta (' . $tipo . ') · ' . (leerClientes()[$clave]['nombre'] ?? $clave) . ' · ' . plata($monto) . ' · ' . $concepto);
    salir(200, ['ok' => true, 'movimiento' => $mov, 'resumen' => erpSaldoCliente($ctacte, $clave)]);
}

if ($accion === 'ctacte_cobro' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? '');
    $mediosRaw = isset($cuerpo['mediosPago']) && is_array($cuerpo['mediosPago']) ? $cuerpo['mediosPago'] : [];
    if ($clave === '' || count($mediosRaw) === 0) {
        salir(400, ['error' => 'Indicá el cliente y al menos un medio de pago.']);
    }

    $medios = [];
    $totalCobro = 0.0;
    foreach ($mediosRaw as $mp) {
        if (!is_array($mp)) continue;
        $monto = erpNum($mp['monto'] ?? 0, 0);
        if ($monto <= 0) continue;
        $medio = (string) ($mp['medio'] ?? 'efectivo');
        if (!in_array($medio, ['efectivo', 'banco', 'mercadopago', 'cheques'], true)) $medio = 'efectivo';
        $medios[] = [
            'medio' => $medio,
            'monto' => $monto,
            'referencia' => mb_substr(trim((string) ($mp['referencia'] ?? '')), 0, 120),
            'banco' => mb_substr(trim((string) ($mp['banco'] ?? '')), 0, 80),
            'numeroCheque' => mb_substr(trim((string) ($mp['numeroCheque'] ?? '')), 0, 40),
            'fechaCobroCheque' => mb_substr(trim((string) ($mp['fechaCobroCheque'] ?? '')), 0, 20),
            'libradorCheque' => mb_substr(trim((string) ($mp['libradorCheque'] ?? '')), 0, 120),
        ];
        $totalCobro += $monto;
    }
    $totalCobro = round($totalCobro, 2);
    if ($totalCobro <= 0) {
        salir(400, ['error' => 'El importe total del cobro debe ser mayor a cero.']);
    }

    $cfg = erpLeerConfig();
    $clientes = leerClientes();
    $cli = $clientes[$clave] ?? ['nombre' => ($cuerpo['clienteNombre'] ?? ''), 'cuit' => $clave];
    $numRec = 'REC-' . $cfg['puntoVenta'] . '-' . erpSiguienteNumero('recibo', 8);
    $recId = erpId('comp');

    // Imputar contra movimientos deudores pendientes en ctacte
    $imputacionesIds = isset($cuerpo['imputaciones']) && is_array($cuerpo['imputaciones']) ? $cuerpo['imputaciones'] : [];
    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $restante = $totalCobro;
    $imputacionesResumen = [];
    $ventasPagadasIds = [];

    // Ordenar para imputar primero los IDs explícitos, luego FIFO por fecha.
    // Con 'soloSeleccionados' lo que sobra no va a otros comprobantes: queda a cuenta.
    $soloSel = !empty($cuerpo['soloSeleccionados']);
    $explicitos = [];
    $resto = [];
    foreach ($ctacte['movimientos'] as $i => $m) {
        if (($m['clave'] ?? '') !== $clave || ($m['tipo'] ?? '') !== 'debe' || !empty($m['anulado']) || (float) ($m['saldoPendiente'] ?? 0) <= 0) {
            continue;
        }
        if (in_array($m['id'], $imputacionesIds, true)) $explicitos[] = $i;
        elseif (!$soloSel) $resto[] = $i;
    }
    $porFecha = fn($a, $b) => strcmp((string) ($ctacte['movimientos'][$a]['fecha'] ?? ''), (string) ($ctacte['movimientos'][$b]['fecha'] ?? ''));
    usort($explicitos, $porFecha);
    usort($resto, $porFecha);
    $ordenIndices = array_merge($explicitos, $resto);

    foreach ($ordenIndices as $i) {
        if ($restante <= 0) break;
        $pend = (float) ($ctacte['movimientos'][$i]['saldoPendiente'] ?? 0);
        $aplicado = min($restante, $pend);
        $nuevoPend = round($pend - $aplicado, 2);
        $ctacte['movimientos'][$i]['saldoPendiente'] = $nuevoPend;
        $ctacte['movimientos'][$i]['estadoPago'] = $nuevoPend <= 0.01 ? 'pagado' : 'parcial';
        if ($nuevoPend <= 0.01) {
            $ctacte['movimientos'][$i]['saldoPendiente'] = 0;
            if (!empty($ctacte['movimientos'][$i]['comprobanteId'])) {
                $ventasPagadasIds[$ctacte['movimientos'][$i]['comprobanteId']] = 'pagado';
            }
        } elseif (!empty($ctacte['movimientos'][$i]['comprobanteId'])) {
            $ventasPagadasIds[$ctacte['movimientos'][$i]['comprobanteId']] = 'parcial';
        }
        $imputacionesResumen[] = [
            'movimientoId' => $ctacte['movimientos'][$i]['id'],
            'comprobanteLabel' => $ctacte['movimientos'][$i]['comprobanteLabel'] ?? '',
            'monto' => round($aplicado, 2),
        ];
        $restante = round($restante - $aplicado, 2);
    }

    $movHaber = erpRegistrarMovimientoCtaCte(
        $ctacte, $clave, 'haber', $totalCobro,
        $recId, $numRec,
        trim((string) ($cuerpo['observaciones'] ?? 'Cobro Recibo ' . $numRec)),
        $nombreUsuario,
        ['imputaciones' => $imputacionesResumen]
    );
    erpGuardarJson('ctacte.json', $ctacte);

    // Actualizar estadoPago en ventas vinculadas
    if (count($ventasPagadasIds) > 0) {
        $ventas = erpLeerJson('ventas.json', []);
        foreach ($ventas as &$v) {
            if (isset($ventasPagadasIds[$v['id'] ?? ''])) {
                $v['estadoPago'] = $ventasPagadasIds[$v['id']];
            }
        }
        unset($v);
        erpGuardarJson('ventas.json', $ventas);
    }

    // Guardar Recibo X en comprobantes
    $compRecibo = [
        'id' => $recId,
        'tipo' => 'recibo_x',
        'puntoVenta' => $cfg['puntoVenta'],
        'numero' => $numRec,
        'fechaEmision' => erpFecha($cuerpo['fecha'] ?? '', date('Y-m-d')),
        'creado' => date('c'),
        'clienteClave' => $clave,
        'clienteNombre' => $cli['nombre'] ?? '',
        'clienteCuit' => $cli['cuit'] ?? $clave,
        'clienteDireccion' => trim(($cli['direccion'] ?? '') . ' ' . ($cli['localidad'] ?? '')),
        'clienteCodigo' => (string) ($cli['codigo'] ?? ''),
        'vendedorId' => erpVendedorDe($cli, $cfg)['vendedorId'],
        'vendedor' => erpVendedorDe($cli, $cfg)['vendedor'],
        'total' => $totalCobro,
        'mediosPago' => $medios,
        'imputaciones' => $imputacionesResumen,
        'saldoPosterior' => erpSaldoCliente($ctacte, $clave)['saldo'],
        'observaciones' => mb_substr(trim((string) ($cuerpo['observaciones'] ?? '')), 0, 300),
        'creadoPor' => $nombreUsuario,
    ];
    $comps = erpLeerJson('comprobantes.json', []);
    array_unshift($comps, $compRecibo);
    erpGuardarJson('comprobantes.json', $comps);

    // Impactar en Finanzas y Cartera de Cheques
    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    foreach ($medios as $mp) {
        if ($mp['medio'] === 'cheques') {
            array_unshift($fin['cheques'], [
                'id' => erpId('chq'),
                'numero' => $mp['numeroCheque'] ?: ($mp['referencia'] ?: 'S/N'),
                'banco' => $mp['banco'] ?: 'Banco s/d',
                'librador' => $mp['libradorCheque'] ?: ($cli['nombre'] ?? ''),
                'clienteClave' => $clave,
                'monto' => $mp['monto'],
                'fechaRecepcion' => date('Y-m-d'),
                'fechaCobro' => $mp['fechaCobroCheque'] ?: date('Y-m-d'),
                'estado' => 'en_cartera',
                'reciboNumero' => $numRec,
                'notas' => $mp['referencia'],
            ]);
            erpRegistrarMovimientoFinanzas(
                $fin, 'ingreso', 'cheques', 'venta_cobro',
                'Cheque ' . ($mp['numeroCheque'] ?: '') . ' (' . $numRec . ' · ' . ($cli['nombre'] ?? $clave) . ')',
                $mp['monto'], $nombreUsuario,
                ['clienteClave' => $clave, 'comprobanteId' => $recId]
            );
        } else {
            erpRegistrarMovimientoFinanzas(
                $fin, 'ingreso', $mp['medio'], 'venta_cobro',
                'Cobro ' . $numRec . ' (' . ($cli['nombre'] ?? $clave) . ')' . ($mp['referencia'] ? ' · ' . $mp['referencia'] : ''),
                $mp['monto'], $nombreUsuario,
                ['clienteClave' => $clave, 'comprobanteId' => $recId]
            );
        }
    }
    erpGuardarJson('finanzas.json', $fin);

    registrar('Cobró ' . plata($totalCobro) . ' a ' . ($cli['nombre'] ?? $clave) . ' (' . $numRec . ')');
    salir(200, [
        'ok' => true,
        'recibo' => $compRecibo,
        'movimiento' => $movHaber,
        'resumen' => erpSaldoCliente($ctacte, $clave),
    ]);
}

/* ── Imputar saldos: aplicar créditos (NC, recibos a cuenta) contra la deuda ──
   Con haberId se aplica ese crédito; sin él, todos los créditos libres del
   cliente, del más viejo al más nuevo. Con 'debes' se elige a qué comprobantes
   (y opcionalmente cuánto); sin eso, a la deuda más vieja primero. */
if ($accion === 'ctacte_imputar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $clave = claveCuit($cuerpo['clave'] ?? '');
    $haberId = (string) ($cuerpo['haberId'] ?? '');
    $debesPedidos = is_array($cuerpo['debes'] ?? null) ? $cuerpo['debes'] : [];

    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $movs = $ctacte['movimientos'] ?? [];

    $haberes = [];
    if ($haberId !== '') {
        $iH = erpIndiceMovimiento($ctacte, $haberId);
        if ($iH < 0 || ($movs[$iH]['tipo'] ?? '') !== 'haber' || !empty($movs[$iH]['anulado'])) {
            salir(404, ['error' => 'Crédito inexistente o anulado.']);
        }
        $clave = (string) $movs[$iH]['clave'];
        $haberes[] = $iH;
    } else {
        if ($clave === '') {
            salir(400, ['error' => 'Indicá el cliente.']);
        }
        foreach ($movs as $i => $m) {
            if (($m['clave'] ?? '') === $clave && erpHaberDisponible($m) > 0) $haberes[] = $i;
        }
        usort($haberes, fn($a, $b) => strcmp((string) $movs[$a]['fecha'], (string) $movs[$b]['fecha']));
    }

    // Deudas a cancelar, en el orden pedido o de la más vieja a la más nueva
    $destino = [];
    if ($debesPedidos) {
        foreach ($debesPedidos as $dp) {
            $id = is_array($dp) ? (string) ($dp['id'] ?? '') : (string) $dp;
            $iD = erpIndiceMovimiento($ctacte, $id);
            if ($iD < 0 || ($movs[$iD]['clave'] ?? '') !== $clave || ($movs[$iD]['tipo'] ?? '') !== 'debe' || !empty($movs[$iD]['anulado'])) {
                salir(400, ['error' => 'Uno de los comprobantes a cancelar no es de este cliente o está anulado.']);
            }
            $destino[] = ['i' => $iD, 'tope' => is_array($dp) && isset($dp['monto']) ? erpNum($dp['monto'], 0) : null];
        }
    } else {
        $idx = [];
        foreach ($movs as $i => $m) {
            if (($m['clave'] ?? '') === $clave && ($m['tipo'] ?? '') === 'debe' && empty($m['anulado']) && (float) ($m['saldoPendiente'] ?? 0) > 0) $idx[] = $i;
        }
        usort($idx, fn($a, $b) => strcmp((string) $movs[$a]['fecha'], (string) $movs[$b]['fecha']));
        foreach ($idx as $i) $destino[] = ['i' => $i, 'tope' => null];
    }

    $total = 0.0;
    foreach ($destino as &$dst) {
        foreach ($haberes as $iH) {
            $pend = (float) ($ctacte['movimientos'][$dst['i']]['saldoPendiente'] ?? 0);
            if ($pend <= 0) break;
            $max = $dst['tope'] !== null ? $dst['tope'] : $pend;
            if ($max <= 0) break;
            $ap = erpImputar($ctacte, $iH, $dst['i'], $max);
            if ($dst['tope'] !== null) $dst['tope'] = round($dst['tope'] - $ap, 2);
            $total += $ap;
        }
    }
    unset($dst);

    if ($total <= 0) {
        salir(409, ['error' => 'No hay créditos libres o deudas pendientes para imputar.']);
    }
    erpGuardarJson('ctacte.json', $ctacte);
    erpSincronizarPagoVentas($ctacte);
    registrar('Imputó ' . plata($total) . ' de crédito de ' . (leerClientes()[$clave]['nombre'] ?? $clave));
    salir(200, ['ok' => true, 'imputado' => round($total, 2), 'resumen' => erpSaldoCliente($ctacte, $clave)]);
}

/* ── Desimputar: el crédito vuelve a quedar libre y la deuda pendiente ── */
if ($accion === 'ctacte_desimputar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $haberId = (string) ($cuerpo['haberId'] ?? '');
    $debeId = isset($cuerpo['debeId']) && $cuerpo['debeId'] !== '' ? (string) $cuerpo['debeId'] : null;

    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $iH = erpIndiceMovimiento($ctacte, $haberId);
    if ($iH < 0 || ($ctacte['movimientos'][$iH]['tipo'] ?? '') !== 'haber' || !empty($ctacte['movimientos'][$iH]['anulado'])) {
        salir(404, ['error' => 'Crédito inexistente o anulado.']);
    }
    $tocados = erpDesimputar($ctacte, $iH, $debeId);
    if (!$tocados) {
        salir(409, ['error' => 'Ese crédito no tiene imputaciones para deshacer.']);
    }
    erpGuardarJson('ctacte.json', $ctacte);
    erpSincronizarPagoVentas($ctacte);
    $clave = (string) $ctacte['movimientos'][$iH]['clave'];
    registrar('Deshizo la imputación de ' . ($ctacte['movimientos'][$iH]['comprobanteLabel'] ?? '') . ' · ' . (leerClientes()[$clave]['nombre'] ?? $clave));
    salir(200, ['ok' => true, 'resumen' => erpSaldoCliente($ctacte, $clave)]);
}

/* ── Anular una cobranza (Recibo X): devuelve la deuda, revierte caja y cheques ── */
if ($accion === 'ctacte_anular_cobro' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $reciboId = (string) ($cuerpo['reciboId'] ?? '');
    $motivo = mb_substr(trim((string) ($cuerpo['motivo'] ?? '')), 0, 200);

    $comps = erpLeerJson('comprobantes.json', []);
    $rec = null;
    foreach ($comps as $c) {
        if (($c['id'] ?? '') === $reciboId) { $rec = $c; break; }
    }
    if (!$rec || ($rec['tipo'] ?? '') !== 'recibo_x') salir(404, ['error' => 'Recibo inexistente.']);
    if (!empty($rec['anulado'])) salir(409, ['error' => 'El recibo ya está anulado.']);

    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $iH = -1;
    foreach (($ctacte['movimientos'] ?? []) as $i => $m) {
        if (($m['comprobanteId'] ?? '') === $reciboId && ($m['tipo'] ?? '') === 'haber' && empty($m['anulado'])) { $iH = $i; break; }
    }
    if ($iH < 0) {
        salir(409, ['error' => 'Este recibo es de un cobro de contado, no de cuenta corriente: para revertirlo anulá la venta.']);
    }

    // Los cheques del recibo tienen que seguir en cartera; si ya se depositaron o endosaron no se puede
    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    foreach (($fin['cheques'] ?? []) as $ch) {
        if (($ch['reciboNumero'] ?? '') === ($rec['numero'] ?? '') && ($ch['estado'] ?? '') !== 'en_cartera' && ($ch['estado'] ?? '') !== 'anulado') {
            salir(409, ['error' => 'El cheque N° ' . ($ch['numero'] ?? '') . ' de este recibo ya no está en cartera (' . ($ch['estado'] ?? '') . '). Revertí ese movimiento antes de anular.']);
        }
    }

    $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
    $iH = -1;
    foreach (($ctacte['movimientos'] ?? []) as $i => $m) {
        if (($m['comprobanteId'] ?? '') === $reciboId && ($m['tipo'] ?? '') === 'haber' && empty($m['anulado'])) { $iH = $i; break; }
    }
    if ($iH >= 0) {
        erpDesimputar($ctacte, $iH);
        $ctacte['movimientos'][$iH]['anulado'] = true;
        $ctacte['movimientos'][$iH]['estadoPago'] = 'anulado';
        $ctacte['movimientos'][$iH]['fechaAnulacion'] = date('c');
    }
    erpGuardarJson('ctacte.json', $ctacte);
    erpSincronizarPagoVentas($ctacte);

    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    foreach ($fin['cheques'] as &$ch) {
        if (($ch['reciboNumero'] ?? '') === ($rec['numero'] ?? '') && ($ch['estado'] ?? '') === 'en_cartera') $ch['estado'] = 'anulado';
    }
    unset($ch);
    foreach ((array) ($rec['mediosPago'] ?? []) as $mp) {
        erpRegistrarMovimientoFinanzas(
            $fin, 'egreso', (string) ($mp['medio'] ?? 'efectivo'), 'anulacion_cobro',
            'Anulación ' . ($rec['numero'] ?? '') . ' (' . ($rec['clienteNombre'] ?? '') . ')' . ($motivo !== '' ? ' · ' . $motivo : ''),
            (float) ($mp['monto'] ?? 0), $nombreUsuario,
            ['clienteClave' => $rec['clienteClave'] ?? '', 'comprobanteId' => $reciboId]
        );
    }
    erpGuardarJson('finanzas.json', $fin);

    $comps = erpLeerJson('comprobantes.json', []);
    foreach ($comps as &$c) {
        if (($c['id'] ?? '') === $reciboId) {
            $c['anulado'] = true;
            $c['fechaAnulacion'] = date('c');
            $c['anuladoPor'] = $nombreUsuario;
            $c['motivoAnulacion'] = $motivo;
        }
    }
    unset($c);
    erpGuardarJson('comprobantes.json', $comps);

    registrar('Anuló la cobranza ' . ($rec['numero'] ?? '') . ' · ' . ($rec['clienteNombre'] ?? '') . ' · ' . plata($rec['total'] ?? 0) . ($motivo !== '' ? ' · ' . $motivo : ''));
    salir(200, ['ok' => true, 'resumen' => erpSaldoCliente($ctacte, (string) ($rec['clienteClave'] ?? ''))]);
}

/* ── Anular un comprobante cargado por error ──
   Presupuestos y remitos se anulan siempre. Facturas y notas sólo si no tienen
   CAE: una vez autorizadas por ARCA se corrigen con "Anular y crear NC". */
if ($accion === 'comprobante_anular' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    $motivo = mb_substr(trim((string) ($cuerpo['motivo'] ?? '')), 0, 200);

    $comps = erpLeerJson('comprobantes.json', []);
    $idx = -1;
    foreach ($comps as $i => $c) {
        if (($c['id'] ?? '') === $id) { $idx = $i; break; }
    }
    $error = null;
    if ($idx < 0) $error = [404, 'Comprobante inexistente.'];
    elseif (!empty($comps[$idx]['anulado'])) $error = [409, 'El comprobante ya está anulado.'];
    elseif (($comps[$idx]['tipo'] ?? '') === 'recibo_x') $error = [409, 'Los recibos se anulan con "Anular cobranza", que además revierte la caja.'];
    elseif (erpTipoFiscal($comps[$idx]['tipo'] ?? '') && !empty($comps[$idx]['cae'])) $error = [409, 'Tiene CAE de ARCA: no se puede anular. Usá "Anular y crear NC".'];
    elseif (strpos((string) ($comps[$idx]['tipo'] ?? ''), 'factura_') === 0) {
        foreach ($comps as $c) {
            if (($c['comprobanteAsociadoId'] ?? '') === $id && empty($c['anulado'])) {
                $error = [409, 'La factura tiene asociada la ' . erpNombreTipo($c['tipo'] ?? '') . ' ' . ($c['numero'] ?? '') . '. Anulá esa primero.'];
                break;
            }
        }
    }
    if ($error) {
        salir($error[0], ['error' => $error[1]]);
    }
    $comp = $comps[$idx];
    foreach ($comps as $i => $c) {
        if (($c['anuladaPorNc'] ?? '') === $id) unset($comps[$i]['anuladaPorNc'], $comps[$i]['anuladaPorNcNumero']);
    }
    // La mercadería que esa Nota de Crédito había devuelto vuelve a salir del stock
    if (!empty($comp['stockDevuelto'])) {
        $stock = erpLeerJson('stock.json', []);
        $movsStk = erpLeerJson('stock_movimientos.json', []);
        foreach ((array) ($comp['items'] ?? []) as $it) {
            if (!empty($it['variantId']) && $it['variantId'] !== 'BONIF') {
                erpAplicarMovimientoStock($stock, $movsStk, $it['variantId'], 'egreso', erpCantidad($it['qty'] ?? 0), 'Anulación NC ' . ($comp['numero'] ?? ''), $nombreUsuario);
            }
        }
        erpGuardarJson('stock.json', $stock);
        erpGuardarJson('stock_movimientos.json', $movsStk);
    }
    $comps[$idx]['anulado'] = true;
    $comps[$idx]['fechaAnulacion'] = date('c');
    $comps[$idx]['anuladoPor'] = $nombreUsuario;
    $comps[$idx]['motivoAnulacion'] = $motivo;
    if (($comp['tipo'] ?? '') === 'remito_r') $comps[$idx]['estado'] = 'anulado';
    erpGuardarJson('comprobantes.json', $comps);

    $tf = erpTipoFiscal($comp['tipo'] ?? '');
    if ($tf) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        foreach ($ctacte['movimientos'] as $i => $m) {
            if (!empty($m['anulado'])) continue;
            if (($m['comprobanteId'] ?? '') === $id) {
                // Movimiento propio del comprobante: se deshacen sus imputaciones y se anula
                if (($m['tipo'] ?? '') === 'haber') erpDesimputar($ctacte, $i);
                else erpLiberarDebe($ctacte, $m['id']);
                $ctacte['movimientos'][$i]['anulado'] = true;
                $ctacte['movimientos'][$i]['saldoPendiente'] = 0;
                $ctacte['movimientos'][$i]['estadoPago'] = 'anulado';
            } elseif ($tf['clase'] === 'factura' && ($comp['ventaId'] ?? '') !== '' && ($m['comprobanteId'] ?? '') === $comp['ventaId']) {
                // La deuda es de la venta (que sigue vigente): sólo se le saca el número de factura
                $pref = ($comp['numero'] ?? '') . ' (';
                $lab = (string) ($m['comprobanteLabel'] ?? '');
                if (strpos($lab, $pref) === 0 && substr($lab, -1) === ')') {
                    $ctacte['movimientos'][$i]['comprobanteLabel'] = substr($lab, strlen($pref), -1);
                }
            }
        }
        erpGuardarJson('ctacte.json', $ctacte);
        erpSincronizarPagoVentas($ctacte);
    }

    if (($comp['ventaId'] ?? '') !== '') {
        $ventas = erpLeerJson('ventas.json', []);
        foreach ($ventas as &$v) {
            if (($v['id'] ?? '') !== $comp['ventaId']) continue;
            $v['comprobantesIds'] = array_values(array_filter((array) ($v['comprobantesIds'] ?? []), fn($x) => $x !== $id));
            if (($v['remitoId'] ?? '') === $id) { unset($v['remitoId'], $v['remitoNumero']); }
        }
        unset($v);
        erpGuardarJson('ventas.json', $ventas);
    }
    registrar('Anuló ' . erpNombreTipo($comp['tipo'] ?? '') . ' ' . ($comp['numero'] ?? '') . ' · ' . ($comp['clienteNombre'] ?? '') . ' · ' . plata($comp['total'] ?? 0) . ($motivo !== '' ? ' · ' . $motivo : ''));
    salir(200, ['ok' => true]);
}

/* ── Anular y crear NC: Nota de Crédito por el total de la factura ── */
if ($accion === 'factura_anular_nc' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas']);
    $cuerpo = erpCuerpoJson();
    $facturaId = (string) ($cuerpo['facturaId'] ?? '');
    $cfg = erpLeerConfig();

    $comps = erpLeerJson('comprobantes.json', []);
    $fac = null;
    $iFac = -1;
    foreach ($comps as $i => $c) {
        if (($c['id'] ?? '') === $facturaId) { $fac = $c; $iFac = $i; break; }
    }
    $tf = $fac ? erpTipoFiscal($fac['tipo'] ?? '') : null;
    $error = null;
    if (!$fac || !$tf || $tf['clase'] !== 'factura') $error = [404, 'Factura inexistente.'];
    elseif (!empty($fac['anulado'])) $error = [409, 'La factura está anulada.'];
    else {
        foreach ($comps as $c) {
            if (($c['comprobanteAsociadoId'] ?? '') === $facturaId && empty($c['anulado']) && strpos((string) ($c['tipo'] ?? ''), 'nota_credito_') === 0) {
                $error = [409, 'La factura ya tiene la Nota de Crédito ' . ($c['numero'] ?? '') . '. Emití una NC manual por la diferencia o anulá aquella primero.'];
                break;
            }
        }
    }
    if ($error) {
        salir($error[0], ['error' => $error[1]]);
    }

    $tipoNc = 'nota_credito_' . $tf['letra'];
    $pv = str_pad(preg_replace('/\D/', '', (string) ($fac['puntoVenta'] ?? $cfg['puntoVenta'])), 4, '0', STR_PAD_LEFT);
    $numInput = trim((string) ($cuerpo['numero'] ?? ''));
    $numero = $numInput !== '' ? mb_substr($numInput, 0, 40) : $pv . '-' . erpSiguienteNumero('comp_' . $tipoNc, 8);
    $ncId = erpId('comp');
    $nc = [
        'id' => $ncId,
        'tipo' => $tipoNc,
        'motivo' => 'anulacion',
        'stockDevuelto' => !empty($cuerpo['devolverStock']),
        'puntoVenta' => $pv,
        'numero' => $numero,
        'fechaEmision' => date('Y-m-d'),
        'cae' => mb_substr(preg_replace('/[^0-9]/', '', (string) ($cuerpo['cae'] ?? '')), 0, 20),
        'vtoCae' => mb_substr((string) ($cuerpo['vtoCae'] ?? ''), 0, 20),
        'comprobanteAsociadoId' => $facturaId,
        'comprobanteAsociadoNumero' => (string) ($fac['numero'] ?? ''),
        'observaciones' => mb_substr(trim((string) ($cuerpo['observaciones'] ?? ('Anula Factura ' . ($fac['numero'] ?? '')))), 0, 400),
        'creado' => date('c'),
        'creadoPor' => $nombreUsuario,
    ];
    foreach (['items', 'subtotal', 'descuentoPct', 'descuentoMonto', 'neto', 'ivaPct', 'ivaMonto',
              'percepcionPct', 'percepcionJurisdiccion', 'percepcionMonto', 'total',
              'clienteClave', 'clienteNombre', 'clienteCuit', 'clienteCondicion', 'clienteDireccion',
              'clienteLocalidad', 'clienteProvincia', 'clienteTelefono', 'clienteCodigo',
              'vendedorId', 'vendedor', 'condicionVenta', 'ventaId', 'ventaNumero'] as $k) {
        if (array_key_exists($k, $fac)) $nc[$k] = $fac[$k];
    }
    $comps[$iFac]['anuladaPorNc'] = $ncId;
    $comps[$iFac]['anuladaPorNcNumero'] = $numero;
    array_unshift($comps, $nc);
    erpGuardarJson('comprobantes.json', $comps);

    $cliClave = (string) ($fac['clienteClave'] ?? '');
    $total = (float) ($fac['total'] ?? 0);
    if ($cliClave !== '' && $total > 0) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        erpRegistrarMovimientoCtaCte($ctacte, $cliClave, 'haber', $total, $ncId, $numero,
            'Nota de Crédito ' . $numero . ' · Anula Factura ' . ($fac['numero'] ?? ''), $nombreUsuario);
        $iD = erpIndiceDebeDe($ctacte, $fac);
        if ($iD >= 0) erpImputar($ctacte, count($ctacte['movimientos']) - 1, $iD, $total);
        erpGuardarJson('ctacte.json', $ctacte);
        erpSincronizarPagoVentas($ctacte);
    }

    if (!empty($cuerpo['devolverStock'])) {
        $stock = erpLeerJson('stock.json', []);
        $movsStk = erpLeerJson('stock_movimientos.json', []);
        foreach ((array) ($fac['items'] ?? []) as $it) {
            if (!empty($it['variantId']) && $it['variantId'] !== 'BONIF') {
                erpAplicarMovimientoStock($stock, $movsStk, $it['variantId'], 'devolucion', erpCantidad($it['qty'] ?? 0), 'NC ' . $numero, $nombreUsuario);
            }
        }
        erpGuardarJson('stock.json', $stock);
        erpGuardarJson('stock_movimientos.json', $movsStk);
    }

    registrar('Anuló la Factura ' . ($fac['numero'] ?? '') . ' con ' . erpNombreTipo($tipoNc) . ' ' . $numero . ' · ' . ($fac['clienteNombre'] ?? '') . ' · ' . plata($total));
    salir(200, ['ok' => true, 'comprobante' => $nc]);
}

/* ── Remitos internos: uno por venta, numerado ── */
if ($accion === 'remito_emitir' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $cuerpo = erpCuerpoJson();
    $ventaId = (string) ($cuerpo['ventaId'] ?? '');
    $cfg = erpLeerConfig();

    $ventas = erpLeerJson('ventas.json', []);
    $iV = -1;
    foreach ($ventas as $i => $v) {
        if (($v['id'] ?? '') === $ventaId) { $iV = $i; break; }
    }
    if ($iV < 0 || ($ventas[$iV]['estadoLogistico'] ?? '') === 'anulado') {
        salir(404, ['error' => 'Venta inexistente o anulada.']);
    }
    $venta = $ventas[$iV];

    $comps = erpLeerJson('comprobantes.json', []);
    if (!empty($venta['remitoId'])) {
        foreach ($comps as $c) {
            if (($c['id'] ?? '') === $venta['remitoId'] && empty($c['anulado'])) {
                salir(200, ['ok' => true, 'comprobante' => erpRolActual() === 'deposito' ? erpSinImportes($c) : $c, 'existente' => true]);
            }
        }
    }

    $cli = leerClientes()[$venta['clienteClave'] ?? ''] ?? [];
    $pv = str_pad(preg_replace('/\D/', '', (string) $cfg['puntoVenta']), 4, '0', STR_PAD_LEFT);
    $numero = 'REM-' . $pv . '-' . erpSiguienteNumero('comp_remito_r', 8);
    $remId = erpId('comp');
    $remito = [
        'id' => $remId,
        'tipo' => 'remito_r',
        'estado' => 'emitido',
        'puntoVenta' => $pv,
        'numero' => $numero,
        'fechaEmision' => date('Y-m-d'),
        'clienteClave' => $venta['clienteClave'] ?? '',
        'clienteNombre' => $venta['clienteNombre'] ?? '',
        'clienteCuit' => $venta['clienteCuit'] ?? '',
        'clienteCodigo' => (string) ($cli['codigo'] ?? ($venta['clienteCodigo'] ?? '')),
        'clienteCondicion' => (string) ($cli['condicion'] ?? ''),
        'clienteDireccion' => implode(' · ', array_filter([
            $venta['direccionEntrega'] ?? ($cli['direccion'] ?? ''),
            $venta['localidadEntrega'] ?? ($cli['localidad'] ?? ''),
            $venta['provinciaEntrega'] ?? ($cli['provincia'] ?? ''),
        ])),
        'clienteTelefono' => $venta['clienteTelefono'] ?? ($cli['telefono'] ?? ''),
        'vendedorId' => $venta['vendedorId'] ?? 0,
        'vendedor' => $venta['vendedor'] ?? '',
        'ventaId' => $ventaId,
        'ventaNumero' => $venta['numero'] ?? '',
        'transporte' => $venta['transporte'] ?? '',
        'bultos' => (int) ($venta['bultos'] ?? 1),
        'items' => $venta['items'] ?? [],
        'total' => 0,
        'observaciones' => $venta['notasDespacho'] ?? '',
        'creado' => date('c'),
        'creadoPor' => $nombreUsuario,
    ];
    array_unshift($comps, $remito);
    erpGuardarJson('comprobantes.json', $comps);

    $ventas[$iV]['remitoId'] = $remId;
    $ventas[$iV]['remitoNumero'] = $numero;
    $ventas[$iV]['comprobantesIds'] = array_merge((array) ($ventas[$iV]['comprobantesIds'] ?? []), [$remId]);
    erpGuardarJson('ventas.json', $ventas);
    registrar('Emitió el remito ' . $numero . ' · ' . ($venta['clienteNombre'] ?? ''));
    salir(200, ['ok' => true, 'comprobante' => erpRolActual() === 'deposito' ? erpSinImportes($remito) : $remito]);
}

if ($accion === 'remito_estado' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    $estado = (string) ($cuerpo['estado'] ?? '');
    if (!in_array($estado, ['emitido', 'entregado'], true)) salir(400, ['error' => 'Estado de remito inválido.']);

    $comps = erpLeerJson('comprobantes.json', []);
    $rem = null;
    foreach ($comps as &$c) {
        if (($c['id'] ?? '') === $id && ($c['tipo'] ?? '') === 'remito_r') {
            if (!empty($c['anulado'])) break;
            $c['estado'] = $estado;
            $c['fechaEntrega'] = $estado === 'entregado' ? date('c') : '';
            $rem = $c;
            break;
        }
    }
    unset($c);
    if (!$rem) {
        salir(404, ['error' => 'Remito inexistente o anulado.']);
    }
    erpGuardarJson('comprobantes.json', $comps);

    if ($estado === 'entregado' && ($rem['ventaId'] ?? '') !== '') {
        $ventas = erpLeerJson('ventas.json', []);
        foreach ($ventas as &$v) {
            if (($v['id'] ?? '') === $rem['ventaId'] && ($v['estadoLogistico'] ?? '') !== 'anulado') {
                $v['estadoLogistico'] = 'entregado';
                $v['actualizado'] = date('c');
            }
        }
        unset($v);
        erpGuardarJson('ventas.json', $ventas);
    }
    registrar('Remito ' . ($rem['numero'] ?? '') . ' ' . $estado . ' · ' . ($rem['clienteNombre'] ?? ''));
    salir(200, ['ok' => true, 'comprobante' => erpRolActual() === 'deposito' ? erpSinImportes($rem) : $rem]);
}

/* ── Ficha de artículos: rubro, subrubro, marca y proveedor por código ──
   Se cargan solos desde la planilla del sistema al actualizar precios, y se
   pueden corregir a mano desde Stock. */
if ($accion === 'articulos') {
    if ($metodo === 'GET') {
        erpExigirRol(['admin', 'ventas', 'deposito']);
        salir(200, ['ok' => true, 'articulos' => (object) erpLeerJson('articulos.json', [])]);
    }
    if ($metodo === 'POST') {
        erpExigirRol(['admin']);
        $raw = file_get_contents('php://input', false, null, 0, MAX_PRECIOS + 1);
        if ($raw === false || strlen($raw) > MAX_PRECIOS) salir(413, ['error' => 'Demasiados datos.']);
        $cuerpo = json_decode($raw, true);
        if (!is_array($cuerpo)) salir(400, ['error' => 'Formato JSON inválido.']);
        $entrantes = isset($cuerpo['articulos']) && is_array($cuerpo['articulos'])
            ? $cuerpo['articulos']
            : [(string) ($cuerpo['codigo'] ?? '') => $cuerpo];

        $actual = !empty($cuerpo['reemplazar']) ? [] : erpLeerJson('articulos.json', []);
        $n = 0;
        foreach ($entrantes as $codigo => $a) {
            $codigo = mb_substr(trim((string) $codigo), 0, 60);
            if ($codigo === '' || !is_array($a)) continue;
            $previo = isset($actual[$codigo]) && is_array($actual[$codigo]) ? $actual[$codigo] : [];
            foreach (['rubro' => 60, 'subrubro' => 60, 'marca' => 60, 'proveedor' => 60, 'descripcion' => 160] as $campo => $lim) {
                if (array_key_exists($campo, $a)) $previo[$campo] = mb_substr(trim((string) $a[$campo]), 0, $lim);
            }
            $previo = array_filter($previo, fn($x) => $x !== '' && $x !== null);
            if ($previo) $actual[$codigo] = $previo; else unset($actual[$codigo]);
            $n++;
        }
        erpGuardarJson('articulos.json', $actual);
        salir(200, ['ok' => true, 'guardados' => $n, 'total' => count($actual)]);
    }
}

/* ── Actualización de precios por porcentaje (Total / Rubro / Parcial / Proveedor / Marca) ──
   El panel elige los códigos con el criterio; acá se aplica el % y se guarda la
   lista anterior para poder deshacer, igual que al importar la planilla. */
if ($accion === 'precios_ajuste' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $pct = is_numeric($cuerpo['pct'] ?? null) ? (float) $cuerpo['pct'] : 0.0;
    if ($pct === 0.0 || $pct < -90 || $pct > 1000) salir(400, ['error' => 'El porcentaje tiene que estar entre -90% y +1000% y no ser cero.']);
    $codigos = is_array($cuerpo['codigos'] ?? null) ? array_values(array_unique(array_map('strval', $cuerpo['codigos']))) : [];
    if (!$codigos) salir(400, ['error' => 'No hay artículos para actualizar con ese criterio.']);
    $redondeo = in_array((int) ($cuerpo['redondeo'] ?? 0), [0, 1, 10, 100], true) ? (int) ($cuerpo['redondeo'] ?? 0) : 0;
    $criterio = mb_substr(trim((string) ($cuerpo['criterio'] ?? 'Total')), 0, 120);

    $datos = erpLeerJson('precios.json', []);
    $precios = is_array($datos) && is_array($datos['precios'] ?? null) ? $datos['precios'] : [];
    $actualizados = 0;
    $muestra = [];
    foreach ($codigos as $cod) {
        if (!isset($precios[$cod]) || (float) $precios[$cod] <= 0) continue;
        $antes = (float) $precios[$cod];
        $nuevo = $antes * (1 + $pct / 100);
        $nuevo = $redondeo > 0 ? max($redondeo, round($nuevo / $redondeo) * $redondeo) : round($nuevo, 2);
        $precios[$cod] = round($nuevo, 2);
        $actualizados++;
        if (count($muestra) < 5) $muestra[] = ['codigo' => $cod, 'antes' => $antes, 'despues' => $precios[$cod]];
    }
    if ($actualizados === 0) {
        salir(400, ['error' => 'Ninguno de los artículos elegidos tiene precio cargado.']);
    }
    erpGuardarJson('precios.anterior.json', $datos);
    $signo = $pct > 0 ? '+' : '';
    erpGuardarJson('precios.json', [
        'actualizada' => date('c'),
        'archivo' => mb_substr('Ajuste ' . $signo . rtrim(rtrim(number_format($pct, 3, ',', ''), '0'), ',') . '% · ' . $criterio, 0, 120),
        'precios' => $precios,
    ]);
    $hist = erpLeerJson('precios_ajustes.json', []);
    array_unshift($hist, [
        'fecha' => date('c'), 'usuario' => $nombreUsuario, 'pct' => $pct,
        'criterio' => $criterio, 'redondeo' => $redondeo, 'actualizados' => $actualizados,
    ]);
    erpGuardarJson('precios_ajustes.json', array_slice($hist, 0, 200));
    registrar('Cambió precios ' . $signo . $pct . '% · ' . $criterio . ' · ' . $actualizados . ' artículos');
    salir(200, ['ok' => true, 'actualizados' => $actualizados, 'sinPrecio' => count($codigos) - $actualizados, 'muestra' => $muestra]);
}

if ($accion === 'precios_ajustes' && $metodo === 'GET') {
    erpExigirRol(['admin']);
    salir(200, ['ok' => true, 'ajustes' => erpLeerJson('precios_ajustes.json', [])]);
}

/* ── Tareas Operativas ── */
if ($accion === 'tareas') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    if ($metodo === 'GET') {
        salir(200, ['ok' => true, 'tareas' => array_values(erpLeerJson('tareas.json', []))]);
    }
    if ($metodo === 'POST') {
        $cuerpo = erpCuerpoJson();
        $titulo = mb_substr(trim((string) ($cuerpo['titulo'] ?? '')), 0, 140);
        if ($titulo === '') salir(400, ['error' => 'Ingresá un título para la tarea.']);

        $tareas = erpLeerJson('tareas.json', []);
        $id = (string) ($cuerpo['id'] ?? '');
        $idx = -1;
        if ($id !== '') {
            foreach ($tareas as $i => $t) {
                if (($t['id'] ?? '') === $id) { $idx = $i; break; }
            }
        }
        $anterior = $idx >= 0 ? $tareas[$idx] : [];
        $estado = (string) ($cuerpo['estado'] ?? ($anterior['estado'] ?? 'pendiente'));
        if (!in_array($estado, ['pendiente', 'en_curso', 'revision', 'completada'], true)) $estado = 'pendiente';
        $prioridad = (string) ($cuerpo['prioridad'] ?? ($anterior['prioridad'] ?? 'media'));
        if (!in_array($prioridad, ['alta', 'media', 'baja'], true)) $prioridad = 'media';

        $checklist = [];
        if (isset($cuerpo['checklist']) && is_array($cuerpo['checklist'])) {
            foreach ($cuerpo['checklist'] as $ch) {
                if (is_array($ch) && trim((string) ($ch['texto'] ?? '')) !== '') {
                    $checklist[] = [
                        'texto' => mb_substr(trim((string) $ch['texto']), 0, 160),
                        'hecho' => !empty($ch['hecho']),
                    ];
                }
            }
        } else {
            $checklist = $anterior['checklist'] ?? [];
        }

        $tarea = [
            'id' => $idx >= 0 ? $anterior['id'] : erpId('tsk'),
            'titulo' => $titulo,
            'descripcion' => mb_substr(trim((string) ($cuerpo['descripcion'] ?? ($anterior['descripcion'] ?? ''))), 0, 600),
            'categoria' => mb_substr((string) ($cuerpo['categoria'] ?? ($anterior['categoria'] ?? 'general')), 0, 40),
            'prioridad' => $prioridad,
            'estado' => $estado,
            'asignadoRol' => mb_substr((string) ($cuerpo['asignadoRol'] ?? ($anterior['asignadoRol'] ?? '')), 0, 30),
            'asignadoUsuario' => mb_substr((string) ($cuerpo['asignadoUsuario'] ?? ($anterior['asignadoUsuario'] ?? '')), 0, 60),
            'fechaLimite' => mb_substr((string) ($cuerpo['fechaLimite'] ?? ($anterior['fechaLimite'] ?? '')), 0, 20),
            'clienteClave' => mb_substr((string) ($cuerpo['clienteClave'] ?? ($anterior['clienteClave'] ?? '')), 0, 30),
            'ventaId' => mb_substr((string) ($cuerpo['ventaId'] ?? ($anterior['ventaId'] ?? '')), 0, 60),
            'ventaNumero' => mb_substr((string) ($cuerpo['ventaNumero'] ?? ($anterior['ventaNumero'] ?? '')), 0, 40),
            'checklist' => $checklist,
            'creado' => $anterior['creado'] ?? date('c'),
            'actualizado' => date('c'),
            'creadoPor' => $anterior['creadoPor'] ?? $nombreUsuario,
        ];

        if ($idx >= 0) $tareas[$idx] = $tarea;
        else array_unshift($tareas, $tarea);

        erpGuardarJson('tareas.json', $tareas);
        salir(200, ['ok' => true, 'tarea' => $tarea]);
    }
}

if ($accion === 'tarea_borrar' && $metodo === 'POST') {
    erpExigirRol(['admin', 'ventas', 'deposito']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    $tareas = erpLeerJson('tareas.json', []);
    foreach ($tareas as $t) {
        if (($t['id'] ?? '') === $id) registrar('Borró la tarea «' . ($t['titulo'] ?? '') . '»');
    }
    $tareas = array_values(array_filter($tareas, fn($t) => ($t['id'] ?? '') !== $id));
    erpGuardarJson('tareas.json', $tareas);
    salir(200, ['ok' => true]);
}

/* ── Finanzas y Cartera de Cheques (solo admin) ── */
if ($accion === 'finanzas' && $metodo === 'GET') {
    erpExigirRol(['admin']);
    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    $saldos = ['efectivo' => 0.0, 'banco' => 0.0, 'mercadopago' => 0.0, 'cheques' => 0.0];
    foreach (($fin['movimientos'] ?? []) as $m) {
        $cta = $m['cuenta'] ?? 'efectivo';
        if (!isset($saldos[$cta])) $saldos[$cta] = 0.0;
        $monto = (float) ($m['monto'] ?? 0);
        if (($m['tipo'] ?? 'ingreso') === 'ingreso') $saldos[$cta] += $monto;
        else $saldos[$cta] -= $monto;
    }
    foreach ($saldos as $k => $v) $saldos[$k] = round($v, 2);

    salir(200, [
        'ok' => true,
        'saldos' => $saldos,
        'movimientos' => array_values($fin['movimientos'] ?? []),
        'cheques' => array_values($fin['cheques'] ?? []),
    ]);
}

if ($accion === 'finanzas_movimiento' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $monto = erpNum($cuerpo['monto'] ?? 0, 0);
    $concepto = trim((string) ($cuerpo['concepto'] ?? ''));
    if ($monto <= 0 || $concepto === '') {
        salir(400, ['error' => 'Indicá concepto e importe mayor a cero.']);
    }

    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    $mov = erpRegistrarMovimientoFinanzas(
        $fin,
        (string) ($cuerpo['tipo'] ?? 'egreso'),
        (string) ($cuerpo['cuenta'] ?? 'efectivo'),
        (string) ($cuerpo['categoria'] ?? 'otro'),
        $concepto,
        $monto,
        $nombreUsuario,
        ['fecha' => ($f = erpFecha($cuerpo['fecha'] ?? '')) !== '' && $f < date('Y-m-d') ? $f . 'T12:00:00-03:00' : date('c')]
    );
    erpGuardarJson('finanzas.json', $fin);
    registrar(($mov['tipo'] === 'egreso' ? 'Egreso' : 'Ingreso') . ' de ' . plata($monto) . ' en ' . $mov['cuenta'] . ' · ' . $concepto);
    salir(200, ['ok' => true, 'movimiento' => $mov]);
}

if ($accion === 'finanzas_cheque_estado' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    $estado = (string) ($cuerpo['estado'] ?? '');
    if (!in_array($estado, ['en_cartera', 'depositado', 'acreditado', 'entregado_proveedor', 'rechazado'], true)) {
        salir(400, ['error' => 'Estado de cheque inválido.']);
    }

    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    $idx = -1;
    foreach ($fin['cheques'] as $i => $ch) {
        if (($ch['id'] ?? '') === $id) { $idx = $i; break; }
    }
    if ($idx < 0) {
        salir(404, ['error' => 'Cheque no encontrado.']);
    }
    $cheque = $fin['cheques'][$idx];
    $anterior = $cheque['estado'] ?? 'en_cartera';
    $monto = (float) ($cheque['monto'] ?? 0);
    $num = $cheque['numero'] ?? '';
    if ($anterior === 'anulado') salir(409, ['error' => 'El cheque es de una cobranza anulada.']);
    if ($anterior === $estado) salir(200, ['ok' => true, 'cheque' => $cheque]);
    if (array_key_exists('destino', $cuerpo)) {
        $cheque['destino'] = mb_substr(trim((string) $cuerpo['destino']), 0, 120);
    }

    // Dónde está la plata según el estado; al cambiar, sale de una cuenta y entra en la otra
    $donde = ['en_cartera' => 'cheques', 'depositado' => 'cheques', 'acreditado' => 'banco'];
    $sale = $donde[$anterior] ?? '';
    $entra = $donde[$estado] ?? '';
    $concepto = [
        'en_cartera' => 'Vuelve a cartera el cheque N° ', 'depositado' => 'Depósito del cheque N° ', 'acreditado' => 'Acreditación del cheque N° ',
        'entregado_proveedor' => 'Entrega a ' . (($cheque['destino'] ?? '') ?: 'proveedor') . ' del cheque N° ', 'rechazado' => 'Rechazo del cheque N° ',
    ][$estado] . $num;
    if ($sale !== $entra && $monto > 0) {
        $extra = ['clienteClave' => $cheque['clienteClave'] ?? '', 'chequeId' => $id];
        if ($sale !== '') erpRegistrarMovimientoFinanzas($fin, 'egreso', $sale, 'cheque_' . $estado, $concepto, $monto, $nombreUsuario, $extra);
        if ($entra !== '') erpRegistrarMovimientoFinanzas($fin, 'ingreso', $entra, 'cheque_' . $estado, $concepto, $monto, $nombreUsuario, $extra);
    }

    // Rechazado: el cliente vuelve a deber ese importe. Si se corrige el estado, se quita.
    $clave = (string) ($cheque['clienteClave'] ?? '');
    if ($estado === 'rechazado' && $clave !== '' && !empty($cuerpo['cargarDeuda'])) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        $deuda = erpRegistrarMovimientoCtaCte($ctacte, $clave, 'debe', $monto, '', 'CHEQUE ' . $num, 'Cheque rechazado N° ' . $num . ' (' . ($cheque['reciboNumero'] ?? '') . ')', $nombreUsuario);
        $cheque['deudaId'] = $deuda['id'] ?? '';
        erpGuardarJson('ctacte.json', $ctacte);
    } elseif ($anterior === 'rechazado' && !empty($cheque['deudaId'])) {
        $ctacte = erpLeerJson('ctacte.json', ['movimientos' => []]);
        $iD = erpIndiceMovimiento($ctacte, $cheque['deudaId']);
        if ($iD >= 0) {
            if ((float) $ctacte['movimientos'][$iD]['saldoPendiente'] < $monto - 0.01) {
                salir(409, ['error' => 'El cliente ya pagó parte de la deuda de este cheque rechazado. Anulá esa cobranza antes de cambiar el estado.']);
            }
            $ctacte['movimientos'][$iD]['anulado'] = true;
            $ctacte['movimientos'][$iD]['saldoPendiente'] = 0;
            $ctacte['movimientos'][$iD]['estadoPago'] = 'anulado';
            erpGuardarJson('ctacte.json', $ctacte);
        }
        unset($cheque['deudaId']);
    }

    $cheque['estado'] = $estado;
    $fin['cheques'][$idx] = $cheque;
    erpGuardarJson('finanzas.json', $fin);
    registrar($concepto . ' · ' . plata($monto) . (!empty($cheque['deudaId']) ? ' · se cargó la deuda al cliente' : ''));
    salir(200, ['ok' => true, 'cheque' => $cheque]);
}

if ($accion === 'finanzas_borrar' && $metodo === 'POST') {
    erpExigirRol(['admin']);
    $cuerpo = erpCuerpoJson();
    $id = (string) ($cuerpo['id'] ?? '');
    $fin = erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]);
    foreach ($fin['movimientos'] as $m) {
        if (($m['id'] ?? '') !== $id) continue;
        if (!empty($m['comprobanteId']) || !empty($m['chequeId']) || strpos((string) ($m['categoria'] ?? ''), 'cheque_') === 0) {
            salir(409, ['error' => 'Este movimiento viene de un recibo o de un cheque: para sacarlo anulá la cobranza o cambiá el estado del cheque.']);
        }
        registrar('Borró el movimiento de caja: ' . $m['tipo'] . ' de ' . plata($m['monto']) . ' en ' . $m['cuenta'] . ' · ' . $m['concepto'] . ' (' . substr($m['fecha'], 0, 10) . ')');
    }
    $fin['movimientos'] = array_values(array_filter($fin['movimientos'], fn($m) => ($m['id'] ?? '') !== $id));
    erpGuardarJson('finanzas.json', $fin);
    salir(200, ['ok' => true]);
}

/* ── Registro de cambios (solo admin) ── */
if ($accion === 'registro' && $metodo === 'GET') {
    erpExigirRol(['admin']);
    salir(200, ['ok' => true, 'cambios' => registroLeer(
        mb_substr(trim((string) ($_GET['q'] ?? '')), 0, 80),
        mb_substr((string) ($_GET['usuario'] ?? ''), 0, 60),
        erpFecha($_GET['desde'] ?? ''), erpFecha($_GET['hasta'] ?? ''),
        max(1, min(1000, (int) ($_GET['max'] ?? 200)))
    )]);
}

/* ── Qué cambió: el panel lo consulta seguido y recarga sólo eso ── */
if ($accion === 'novedades' && $metodo === 'GET') {
    exigirSesion();
    $rev = [];
    foreach ([
        'config_erp' => 'config_erp.json', 'stock' => 'stock.json', 'clientes' => 'clientes.json', 'ventas' => 'ventas.json',
        'comprobantes' => 'comprobantes.json', 'ctacte' => 'ctacte.json', 'tareas' => 'tareas.json', 'finanzas' => 'finanzas.json',
        'usuarios' => 'usuarios.json', 'articulos' => 'articulos.json', 'precios' => 'precios.json', 'catalogo' => 'catalogo.json',
    ] as $k => $archivo) {
        $st = @stat(carpeta() . '/' . $archivo);
        $rev[$k] = $st ? $st['mtime'] . '-' . $st['size'] . '-' . $st['ino'] : '0';
    }
    $st = @stat(carpeta() . '/pedidos_estado.json');
    $rev['pedidos'] = substr(md5(implode('|', glob(carpeta() . '/pedido_*.json') ?: []) . ($st ? $st['mtime'] . $st['size'] . $st['ino'] : '')), 0, 12);
    salir(200, ['ok' => true, 'rev' => $rev, 'usuario' => $nombreUsuario, 'rol' => erpRolActual()]);
}

/* ── Backup consolidado (solo admin) ── */
if ($accion === 'backup_erp' && $metodo === 'GET') {
    erpExigirRol(['admin']);
    header('Content-Disposition: attachment; filename="copia-distrijam-' . date('Y-m-d-Hi') . '.json"');
    $pedidosWeb = [];
    foreach (glob(carpeta() . '/pedido_*.json') ?: [] as $ruta) {
        $pedidosWeb[] = json_decode((string) @file_get_contents($ruta), true);
    }
    salir(200, [
        'ok' => true,
        'generado' => date('c'),
        'precios' => erpLeerJson('precios.json', []),
        'catalogo' => leerCatalogo(),
        'pedidos_web' => $pedidosWeb,
        'numeradores' => erpLeerJson('numeradores.json', []),
        'numeros' => erpLeerJson('numeros.json', []),
        'usuarios' => array_map(function ($u) { unset($u['hash']); return $u; }, erpLeerJson('usuarios.json', [])),
        'config' => erpLeerConfig(),
        'clientes' => leerClientes(),
        'stock' => erpLeerJson('stock.json', []),
        'stock_movimientos' => erpLeerJson('stock_movimientos.json', []),
        'ventas' => erpLeerJson('ventas.json', []),
        'comprobantes' => erpLeerJson('comprobantes.json', []),
        'ctacte' => erpLeerJson('ctacte.json', ['movimientos' => []]),
        'tareas' => erpLeerJson('tareas.json', []),
        'finanzas' => erpLeerJson('finanzas.json', ['movimientos' => [], 'cheques' => []]),
        'pedidos_estado' => erpLeerJson('pedidos_estado.json', []),
        'articulos' => erpLeerJson('articulos.json', []),
        'precios_ajustes' => erpLeerJson('precios_ajustes.json', []),
    ]);
}

salir(404, ['error' => 'Acción desconocida.']);
}
