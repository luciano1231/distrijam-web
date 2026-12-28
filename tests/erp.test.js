// Pruebas integrales del ERP Distrijam contra servidor PHP real:
// Multi-rol, Stock, Disponibilidad pública, Ventas, Etiquetas, Facturación,
// Cuenta Corriente, Recibos, Finanzas, Tareas y Portal Público de Cliente.
const assert = require('assert');

const BASE = process.argv[2] || 'http://127.0.0.1:8098/';
const CLAVE_ADMIN = 'prueba123';

class Navegador {
  constructor() { this.cookies = {}; }
  async pedir(accion, { metodo = 'GET', cuerpo, query = '' } = {}) {
    const headers = {};
    const c = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (c) headers.Cookie = c;
    if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + 'api.php?a=' + encodeURIComponent(accion) + query, {
      method: metodo,
      headers,
      body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
    });
    for (const sc of res.headers.getSetCookie()) {
      const [par] = sc.split(';');
      const i = par.indexOf('=');
      this.cookies[par.slice(0, i)] = par.slice(i + 1);
    }
    const texto = await res.text();
    let json = null;
    try { json = JSON.parse(texto); } catch (e) {}
    return { status: res.status, json, texto };
  }
  post(accion, cuerpo) { return this.pedir(accion, { metodo: 'POST', cuerpo }); }
  entrar(clave = CLAVE_ADMIN, usuario = '') {
    return this.post('entrar', usuario ? { usuario, clave } : { clave });
  }
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

(async () => {
  const admin = new Navegador();
  const ventas = new Navegador();
  const deposito = new Navegador();
  const anon = new Navegador();

  const productosBase = await (await fetch(BASE + 'productos.json')).json();
  const sku0 = productosBase[0].variants[0].id;
  const sku1 = productosBase[0].variants[1]?.id || sku0;

  test('Login admin legado y creación de usuarios Ventas y Depósito', async () => {
    const r = await admin.entrar();
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.rol, 'admin');

    const u1 = await admin.post('usuarios', { usuario: 'vendedor1', nombre: 'Carlos Ventas', rol: 'ventas', clave: 'ventas123', activo: true });
    assert.strictEqual(u1.status, 200);

    const u2 = await admin.post('usuarios', { usuario: 'depo1', nombre: 'Lucas Depo', rol: 'deposito', clave: 'depo1234', activo: true });
    assert.strictEqual(u2.status, 200);

    const lv = await ventas.entrar('ventas123', 'vendedor1');
    assert.strictEqual(lv.status, 200);
    assert.strictEqual(lv.json.rol, 'ventas');

    const ld = await deposito.entrar('depo1234', 'depo1');
    assert.strictEqual(ld.status, 200);
    assert.strictEqual(ld.json.rol, 'deposito');
  });

  test('Control estricto de permisos por rol (401/403)', async () => {
    assert.strictEqual((await anon.pedir('stock')).status, 401);
    assert.strictEqual((await anon.pedir('ventas')).status, 401);
    assert.strictEqual((await deposito.pedir('finanzas')).status, 403);
    assert.strictEqual((await deposito.pedir('usuarios')).status, 403);
    assert.strictEqual((await deposito.pedir('precios')).status, 403);
    assert.strictEqual((await ventas.pedir('finanzas')).status, 403);
    assert.strictEqual((await ventas.post('usuarios', { usuario: 'x', nombre: 'x', rol: 'admin', clave: '123456' })).status, 403);
  });

  test('Stock e interruptor de disponibilidad pública sin filtrar cantidades ni precios', async () => {
    const m = await deposito.post('stock_movimiento', {
      variantId: sku0, tipo: 'ingreso', cantidad: 50, minimo: 10, ubicacion: 'A-12', referencia: 'Compra inicial',
    });
    assert.strictEqual(m.status, 200);
    assert.strictEqual(m.json.stock[sku0].actual, 50);

    // Por defecto oculto
    let cat = await anon.pedir('catalogo');
    assert.strictEqual(cat.json.mostrarDisponibilidad, undefined);

    // Admin habilita disponibilidad pública
    const cfg = await admin.post('config_erp', {
      mostrarDisponibilidadCatalogo: true,
      banco: 'Banco Nación',
      cbu: '0110000000000000000001',
      aliasCbu: 'DISTRIJAM.SA',
    });
    assert.strictEqual(cfg.status, 200);

    cat = await anon.pedir('catalogo');
    assert.strictEqual(cat.json.mostrarDisponibilidad, true);
    assert.strictEqual(cat.json.disponibilidad[sku0], 'disponible');
    assert.strictEqual(cat.texto.includes('"costo"'), false);
    assert.strictEqual(cat.texto.includes('50'), false);
  });

  let shareToken = '';
  let ventaId = '';
  let ventaNum = '';

  test('Cliente, Venta en Cta. Cte., descuento automático de Stock, Tarea en Depósito y Etiquetas', async () => {
    const cli = await ventas.post('clientes', {
      cuit: '30-11223344-5',
      nombre: 'Ferretería Industrial Norte SRL',
      condicion: 'Responsable Inscripto',
      direccion: 'Av. Libertad 450',
      localidad: 'Resistencia',
      provincia: 'Chaco',
      transporte: 'Vía Cargo',
      descuentoHabitual: 10,
      limiteCredito: 500000,
    });
    assert.strictEqual(cli.status, 200);
    shareToken = cli.json.clientes['30112233445'].shareToken;
    assert.ok(/^[a-f0-9]{32}$/.test(shareToken));

    const vta = await ventas.post('venta_crear', {
      clienteClave: '30112233445',
      clienteNombre: 'Ferretería Industrial Norte SRL',
      clienteCuit: '30-11223344-5',
      transporte: 'Vía Cargo',
      condicionVenta: 'ctacte',
      descuentoPct: 10,
      ivaPct: 21,
      bultos: 3,
      crearTareaDeposito: true,
      items: [{ variantId: sku0, nombre: 'Producto Test', medida: 'M8', presentacion: 'Caja x 100', qty: 5, precio: 1000 }],
    });
    assert.strictEqual(vta.status, 200);
    ventaId = vta.json.venta.id;
    ventaNum = vta.json.venta.numero;
    assert.strictEqual(vta.json.venta.total, 5445); // 5000 - 10% = 4500 + 21% = 5445

    // Stock descontado 50 -> 45
    const stk = await deposito.pedir('stock');
    assert.strictEqual(stk.json.stock[sku0].actual, 45);

    // Tarea automática creada para depósito
    const tsk = await deposito.pedir('tareas');
    assert.ok(tsk.json.tareas.some((t) => t.ventaId === ventaId && t.asignadoRol === 'deposito'));

    // Depósito actualiza bultos y marca empaquetado
    const upd = await deposito.post('venta_actualizar', { id: ventaId, estadoLogistico: 'empaquetado', bultos: 4, fragil: true });
    assert.strictEqual(upd.status, 200);
    assert.strictEqual(upd.json.venta.bultos, 4);
    assert.strictEqual(upd.json.venta.estadoLogistico, 'empaquetado');
  });

  test('Facturación, Cobro parcial/total en Cta. Cte. con Recibo X e impacto en Finanzas y Cheques', async () => {
    const fac = await ventas.post('comprobante_crear', {
      tipo: 'factura_a',
      numero: '0001-00000123',
      cae: '74451234567890',
      vtoCae: '2026-12-01',
      ventaId,
      ventaNumero: ventaNum,
      clienteClave: '30112233445',
      clienteNombre: 'Ferretería Industrial Norte SRL',
      clienteCuit: '30-11223344-5',
      neto: 4500,
      ivaPct: 21,
      ivaMonto: 945,
      total: 5445,
    });
    assert.strictEqual(fac.status, 200);

    // Cobro mixto: $2000 efectivo + $3445 cheque
    const cob = await ventas.post('ctacte_cobro', {
      clave: '30112233445',
      mediosPago: [
        { medio: 'efectivo', monto: 2000, referencia: 'Caja mostrador' },
        { medio: 'cheques', monto: 3445, banco: 'Galicia', numeroCheque: '998877', fechaCobroCheque: '2026-12-15' },
      ],
    });
    assert.strictEqual(cob.status, 200);
    assert.strictEqual(cob.json.resumen.saldo, 0);

    // Finanzas refleja $2000 efectivo y $3445 en cheques
    const fin = await admin.pedir('finanzas');
    assert.strictEqual(fin.status, 200);
    assert.strictEqual(fin.json.saldos.efectivo, 2000);
    assert.strictEqual(fin.json.saldos.cheques, 3445);
    assert.strictEqual(fin.json.cheques.length, 1);

    // Acreditar cheque pasa saldo de cheques a banco
    const chId = fin.json.cheques[0].id;
    const ach = await admin.post('finanzas_cheque_estado', { id: chId, estado: 'acreditado' });
    assert.strictEqual(ach.status, 200);
    const fin2 = await admin.pedir('finanzas');
    assert.strictEqual(fin2.json.saldos.cheques, 0);
    assert.strictEqual(fin2.json.saldos.banco, 3445);
  });

  test('Portal público de Estado de Cuenta valida token seguro y protege privacidad', async () => {
    const bad = await anon.pedir('estado_cuenta_publico', { query: '&t=00000000000000000000000000000000' });
    assert.strictEqual(bad.status, 404);

    const ok = await anon.pedir('estado_cuenta_publico', { query: '&t=' + shareToken });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.cliente.nombre, 'Ferretería Industrial Norte SRL');
    assert.strictEqual(ok.json.resumen.saldoActual, 0);
    assert.strictEqual(ok.json.empresa.aliasCbu, 'DISTRIJAM.SA');
    assert.ok(ok.json.comprobantes.some((c) => c.numero === '0001-00000123'));
  });

  // ── Política comercial: dos facturas de control con importes conocidos ──
  const cerca = (a, b, tol = 0.011) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);
  const hoy = new Date().toISOString().slice(0, 10);
  const masDias = (iso, d) => { const x = new Date(iso + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

  // FC A 0004-00000001 · CLIENTE MISIONES S.H. (Misiones)
  const itemsMisiones = [
    ['09073/16', 10, 3241.42], ['0302TORC31/2', 25, 4862.26], ['11T1AE6X3/8Z', 1, 24966.00],
    ['11T1ME8X1/2Z', 3, 26014.11], ['11T1ME8X9/16N', 3, 28496.23], ['1210X15/8E', 2, 19144.88],
    ['026X80ZG', 1, 187498.80], ['11T1ME8X1/2N', 4, 26014.11], ['026X140ZG', 1, 112386.05],
  ].map(([cod, qty, precio]) => ({ variantId: '', nombre: cod, qty, precio }));

  // FC A 0004-00000002 · CLIENTE CHACO S.R.L. (Chaco, sin bonificación)
  const itemsChaco = [
    [2, 24189.93], [2, 24189.93], [2, 24955.93], [1, 24955.93], [3, 19340.12], [1, 19340.12],
    [2, 19693.44], [2, 19693.44], [3, 16822.11], [2, 16822.11], [3, 12731.59], [1, 12731.59],
    [1, 16311.46], [2, 16311.46], [2, 14411.33], [2, 14411.33], [2, 11448.31], [1, 11448.31],
    [2, 14392.80], [2, 14392.80], [2, 23872.60], [2, 23872.60], [2, 17150.39], [2, 17150.39],
    [2, 12742.38], [4, 26014.11], [2, 23754.36], [2, 28496.23],
  ].map(([qty, precio], i) => ({ variantId: '', nombre: 'Item ' + i, qty, precio }));

  let facMisiones = null;
  let facChaco = null;

  test('Misiones: bonificación 27,75% y percepción IIBB 3,31% automáticas (igual a FC 0004-00000001)', async () => {
    const cli = await ventas.post('clientes', {
      cuit: '33-70000001-9', nombre: 'CLIENTE MISIONES S.H.', condicion: 'Responsable Inscripto',
      direccion: 'CALLE 1 N 100', localidad: 'POSADAS', provincia: 'Misiones', codigo: '901',
    });
    assert.strictEqual(cli.status, 200);

    const vta = await ventas.post('venta_crear', {
      clienteClave: '33700000019', clienteNombre: 'CLIENTE MISIONES S.H.', clienteCuit: '33-70000001-9',
      condicionVenta: 'ctacte', noDescontarStock: true, items: itemsMisiones,
    });
    assert.strictEqual(vta.status, 200);
    const v = vta.json.venta;
    cerca(v.subtotal, 784698.77);
    assert.strictEqual(v.descuentoPct, 27.75);
    cerca(v.descuentoMonto, 217753.91);
    cerca(v.neto, 566944.86);
    cerca(v.ivaMonto, 119058.42);
    assert.strictEqual(v.percepcionPct, 3.31);
    assert.strictEqual(v.percepcionJurisdiccion, 'Misiones');
    cerca(v.percepcionMonto, 18765.87);
    cerca(v.total, 704769.15);

    const fac = await ventas.post('comprobante_crear', { tipo: 'factura_a', ventaId: v.id });
    assert.strictEqual(fac.status, 200);
    facMisiones = fac.json.comprobante;
    assert.match(facMisiones.numero, /^\d{4}-\d{8}$/);
    cerca(facMisiones.total, 704769.15);
    cerca(facMisiones.percepcionMonto, 18765.87);
    assert.strictEqual(facMisiones.clienteProvincia, 'Misiones');
    assert.strictEqual(facMisiones.items.length, 9);

    // Ya tiene la bonificación en factura: no corresponde NC por descuento
    const nc = await ventas.post('nc_descuento_pago', { facturaId: facMisiones.id });
    assert.strictEqual(nc.status, 409);
  });

  test('Resto del país: factura sin bonificación y NC por descuento según fecha de pago (igual a FC 0004-00000002)', async () => {
    await ventas.post('clientes', {
      cuit: '30-70000002-3', nombre: 'CLIENTE CHACO S.R.L.', condicion: 'Responsable Inscripto',
      direccion: 'CALLE 2 N 200', localidad: 'RESISTENCIA', provincia: 'Chaco', codigo: '100',
    });
    const vta = await ventas.post('venta_crear', {
      clienteClave: '30700000023', clienteNombre: 'CLIENTE CHACO S.R.L.', clienteCuit: '30-70000002-3',
      condicionVenta: 'ctacte', noDescontarStock: true, items: itemsChaco,
    });
    assert.strictEqual(vta.status, 200);
    const v = vta.json.venta;
    cerca(v.subtotal, 1059428.83);
    assert.strictEqual(v.descuentoPct, 0);
    assert.strictEqual(v.percepcionMonto, 0);
    cerca(v.ivaMonto, 222480.05);
    cerca(v.total, 1281908.88);

    const fac = await ventas.post('comprobante_crear', { tipo: 'factura_a', ventaId: v.id, fechaEmision: hoy });
    assert.strictEqual(fac.status, 200);
    facChaco = fac.json.comprobante;

    // Pagó a los 75 días: fuera de plazo
    const tarde = await ventas.post('nc_descuento_pago', { facturaId: facChaco.id, fechaPago: masDias(hoy, 75) });
    assert.strictEqual(tarde.status, 400);

    // Pagó a los 34 días: se pasó 4 días pero entra en la tolerancia -> 27,75%
    const nc = await ventas.post('nc_descuento_pago', { facturaId: facChaco.id, fechaPago: masDias(hoy, 34) });
    assert.strictEqual(nc.status, 200);
    const n = nc.json.comprobante;
    assert.strictEqual(n.tipo, 'nota_credito_a');
    assert.strictEqual(nc.json.pct, 27.75);
    assert.strictEqual(n.comprobanteAsociadoNumero, facChaco.numero);
    cerca(n.neto, 293991.50);
    cerca(n.total, n.neto + n.ivaMonto);
    cerca(n.total, 1281908.88 * 0.2775, 0.02);

    // La NC baja la deuda de esa factura en la cuenta corriente
    const cc = await admin.pedir('ctacte');
    const saldo = cc.json.saldos['30700000023'].saldo;
    cerca(saldo, 1281908.88 - n.total);

    // No se puede emitir dos veces
    const otra = await ventas.post('nc_descuento_pago', { facturaId: facChaco.id, fechaPago: masDias(hoy, 20) });
    assert.strictEqual(otra.status, 409);
  });

  test('Pago a 60 días: 15%; cliente "paga a 30 días" lleva 27,75% en factura sin percepción', async () => {
    const vta = await ventas.post('venta_crear', {
      clienteClave: '30700000023', clienteNombre: 'CLIENTE CHACO S.R.L.', clienteCuit: '30-70000002-3',
      condicionVenta: 'ctacte', noDescontarStock: true, items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    const fac = await ventas.post('comprobante_crear', { tipo: 'factura_a', ventaId: vta.json.venta.id, fechaEmision: hoy });
    // Día 66: ya se pasó también de la tolerancia de 5 días
    const fuera = await ventas.post('nc_descuento_pago', { facturaId: fac.json.comprobante.id, fechaPago: masDias(hoy, 66) });
    assert.strictEqual(fuera.status, 400);
    // Día 64: 60 días + tolerancia -> 15%
    const nc = await ventas.post('nc_descuento_pago', { facturaId: fac.json.comprobante.id, fechaPago: masDias(hoy, 64) });
    assert.strictEqual(nc.status, 200);
    assert.strictEqual(nc.json.pct, 15);
    cerca(nc.json.comprobante.neto, 150);
    cerca(nc.json.comprobante.total, 181.5);

    const cli = await ventas.post('clientes', { clave: '30700000023', bonifPago30: true });
    assert.strictEqual(cli.status, 200);
    assert.strictEqual(cli.json.clientes['30700000023'].bonifPago30, true);
    const v2 = await ventas.post('venta_crear', {
      clienteClave: '30700000023', clienteNombre: 'CLIENTE CHACO S.R.L.', clienteCuit: '30-70000002-3',
      condicionVenta: 'ctacte', noDescontarStock: true, items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    assert.strictEqual(v2.json.venta.descuentoPct, 27.75);
    assert.strictEqual(v2.json.venta.percepcionMonto, 0);
    cerca(v2.json.venta.total, 874.23);

    // Lo que manda el formulario tiene prioridad sobre la regla
    const v3 = await ventas.post('venta_crear', {
      clienteClave: '30700000023', clienteNombre: 'CLIENTE CHACO S.R.L.', clienteCuit: '30-70000002-3',
      condicionVenta: 'ctacte', noDescontarStock: true, descuentoPct: 0, percepcionPct: 0,
      items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    assert.strictEqual(v3.json.venta.descuentoPct, 0);
    cerca(v3.json.venta.total, 1210);
  });

  // ── Detalles del sistema anterior (Infolab Gestión) que usa Distrijam ──
  const vender = (quien, clave, nombre, cuit, items, extra = {}) => quien.post('venta_crear', {
    clienteClave: clave, clienteNombre: nombre, clienteCuit: cuit, condicionVenta: 'ctacte',
    noDescontarStock: true, descuentoPct: 0, percepcionPct: 0, ivaPct: 21, items, ...extra,
  });
  const ctacteDe = async (clave) => {
    const cc = await admin.pedir('ctacte');
    return { saldo: cc.json.saldos[clave]?.saldo ?? 0, movs: cc.json.movimientos.filter((m) => m.clave === clave) };
  };

  test('Vendedores con comisión, percepción elegida por cliente (Corrientes/Chaco/Misiones) y venta fraccionada', async () => {
    const cfg = await admin.post('config_erp', {
      vendedores: [
        { codigo: 5, nombre: 'Claudio Pereyra', comisionPct: 3 },
        { codigo: 2, nombre: 'Ana Gómez', comisionPct: 2.5 },
        { codigo: 5, nombre: 'Repetido', comisionPct: 9 },
        { codigo: 0, nombre: 'Sin código' },
      ],
      percepcionesIibb: { Corrientes: 2.5, Chaco: 1.5, Misiones: 3.31 },
      percepcionesAuto: 'Misiones',
    });
    assert.strictEqual(cfg.status, 200);
    assert.deepStrictEqual(cfg.json.config.vendedores.map((v) => v.codigo), [2, 5]);
    assert.strictEqual((await ventas.post('config_erp', { vendedores: [] })).status, 403);

    // Corrientes no es automática: sin elegirla en la ficha, no se percibe
    await ventas.post('clientes', { cuit: '30-55555555-1', nombre: 'CORRENTINA SA', provincia: 'Corrientes', vendedorId: 5, codigo: '730' });
    const v1 = await ventas.post('venta_crear', {
      clienteClave: '30555555551', clienteNombre: 'CORRENTINA SA', clienteCuit: '30-55555555-1', condicionVenta: 'ctacte',
      noDescontarStock: true, items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    assert.strictEqual(v1.json.venta.percepcionMonto, 0);
    assert.strictEqual(v1.json.venta.vendedorId, 5);
    assert.strictEqual(v1.json.venta.vendedor, 'Claudio Pereyra');
    assert.strictEqual(v1.json.venta.clienteCodigo, '730');

    // Elegida en la ficha ("Aplicar Percepción DGR"): 2,5% sobre el neto
    const c2 = await ventas.post('clientes', { clave: '30555555551', percepcion: 'Corrientes' });
    assert.strictEqual(c2.json.clientes['30555555551'].percepcion, 'Corrientes');
    const v2 = await ventas.post('venta_crear', {
      clienteClave: '30555555551', clienteNombre: 'CORRENTINA SA', clienteCuit: '30-55555555-1', condicionVenta: 'ctacte',
      noDescontarStock: true, items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    assert.strictEqual(v2.json.venta.percepcionPct, 2.5);
    assert.strictEqual(v2.json.venta.percepcionJurisdiccion, 'Corrientes');
    cerca(v2.json.venta.total, 1235);

    // Misiones excluido con certificado: sin percepción, pero mantiene la bonificación de la provincia
    await ventas.post('clientes', { cuit: '30-66666666-2', nombre: 'MISIONERA SRL', provincia: 'Misiones', percepcion: 'no' });
    const v3 = await ventas.post('venta_crear', {
      clienteClave: '30666666662', clienteNombre: 'MISIONERA SRL', clienteCuit: '30-66666666-2', condicionVenta: 'ctacte',
      noDescontarStock: true, items: [{ variantId: '', nombre: 'X', qty: 1, precio: 1000 }],
    });
    assert.strictEqual(v3.json.venta.percepcionMonto, 0);
    assert.strictEqual(v3.json.venta.descuentoPct, 27.75);

    // Venta fraccionada: media unidad, y el stock baja 0,5
    const antes = (await deposito.pedir('stock')).json.stock[sku1]?.actual ?? 0;
    const vf = await ventas.post('venta_crear', {
      clienteClave: '30555555551', clienteNombre: 'CORRENTINA SA', clienteCuit: '30-55555555-1', condicionVenta: 'ctacte',
      percepcionPct: 0, items: [{ variantId: sku1, nombre: 'Fracc', qty: '0,5', precio: 1000 }, { variantId: '', nombre: 'Cero', qty: 0, precio: 50 }],
    });
    assert.strictEqual(vf.status, 200);
    assert.strictEqual(vf.json.venta.items.length, 1);
    assert.strictEqual(vf.json.venta.items[0].qty, 0.5);
    assert.strictEqual(vf.json.venta.subtotal, 500);
    const despues = (await deposito.pedir('stock')).json.stock[sku1].actual;
    cerca(despues, antes - 0.5, 0.0001);

    const vacia = await ventas.post('venta_crear', {
      clienteClave: '30555555551', clienteNombre: 'CORRENTINA SA', clienteCuit: '30-55555555-1',
      items: [{ variantId: '', nombre: 'Cero', qty: 0, precio: 50 }],
    });
    assert.strictEqual(vacia.status, 400);
  });

  test('Cobranzas: cobro sólo a lo marcado, imputar saldo, desimputar y anular cobranza', async () => {
    const clave = '30777777773';
    await ventas.post('clientes', { cuit: '30-77777777-3', nombre: 'COBRANZAS SA', provincia: 'Chaco' });
    const a = (await vender(ventas, clave, 'COBRANZAS SA', '30-77777777-3', [{ variantId: '', nombre: 'A', qty: 1, precio: 1000 }])).json.venta;
    const b = (await vender(ventas, clave, 'COBRANZAS SA', '30-77777777-3', [{ variantId: '', nombre: 'B', qty: 1, precio: 1000 }])).json.venta;
    let cc = await ctacteDe(clave);
    const debeA = cc.movs.find((m) => m.comprobanteId === a.id);
    const debeB = cc.movs.find((m) => m.comprobanteId === b.id);
    cerca(cc.saldo, 2420);

    // Paga $2000 marcando sólo la venta A: el sobrante queda a cuenta, B sigue entera
    const cob = await ventas.post('ctacte_cobro', {
      clave, mediosPago: [{ medio: 'efectivo', monto: 2000 }], imputaciones: [debeA.id], soloSeleccionados: true,
    });
    assert.strictEqual(cob.status, 200);
    cc = await ctacteDe(clave);
    assert.strictEqual(cc.movs.find((m) => m.id === debeA.id).estadoPago, 'pagado');
    cerca(cc.movs.find((m) => m.id === debeB.id).saldoPendiente, 1210);
    const haber = cc.movs.find((m) => m.comprobanteId === cob.json.recibo.id);
    cerca(cc.saldo, 420);

    // Imputar saldo: los $790 a cuenta van a la venta B
    const imp = await ventas.post('ctacte_imputar', { clave });
    assert.strictEqual(imp.status, 200);
    cerca(imp.json.imputado, 790);
    cc = await ctacteDe(clave);
    cerca(cc.movs.find((m) => m.id === debeB.id).saldoPendiente, 420);
    assert.strictEqual(cc.movs.find((m) => m.id === debeB.id).estadoPago, 'parcial');
    assert.strictEqual((await ventas.post('ctacte_imputar', { clave })).status, 409);
    const vtas = (await ventas.pedir('ventas')).json.ventas;
    assert.strictEqual(vtas.find((v) => v.id === b.id).estadoPago, 'parcial');

    // Desimputar sólo lo aplicado a B
    const des = await ventas.post('ctacte_desimputar', { haberId: haber.id, debeId: debeB.id });
    assert.strictEqual(des.status, 200);
    cc = await ctacteDe(clave);
    cerca(cc.movs.find((m) => m.id === debeB.id).saldoPendiente, 1210);
    assert.strictEqual(cc.movs.find((m) => m.id === debeA.id).estadoPago, 'pagado');

    // Anular la cobranza: sólo admin; vuelve toda la deuda y la caja se revierte
    assert.strictEqual((await ventas.post('ctacte_anular_cobro', { reciboId: cob.json.recibo.id })).status, 403);
    const finAntes = (await admin.pedir('finanzas')).json.saldos.efectivo;
    const an = await admin.post('ctacte_anular_cobro', { reciboId: cob.json.recibo.id, motivo: 'Cheque mal cargado' });
    assert.strictEqual(an.status, 200);
    cerca(an.json.resumen.saldo, 2420);
    cc = await ctacteDe(clave);
    cerca(cc.movs.find((m) => m.id === debeA.id).saldoPendiente, 1210);
    const haberAnulado = cc.movs.find((m) => m.comprobanteId === cob.json.recibo.id);
    assert.strictEqual(haberAnulado.anulado, true);
    assert.deepStrictEqual(haberAnulado.imputaciones, []);
    const finDesp = (await admin.pedir('finanzas')).json.saldos.efectivo;
    cerca(finDesp, finAntes - 2000);
    const rec = (await admin.pedir('comprobantes')).json.comprobantes.find((c) => c.id === cob.json.recibo.id);
    assert.strictEqual(rec.anulado, true);
    assert.strictEqual((await admin.post('ctacte_anular_cobro', { reciboId: cob.json.recibo.id })).status, 409);
    const vtas2 = (await ventas.pedir('ventas')).json.ventas;
    assert.strictEqual(vtas2.find((v) => v.id === a.id).estadoPago, 'pendiente');
  });

  test('Tabla de facturas: Anular y crear NC, anular sin CAE, NC asociada se imputa sola', async () => {
    const clave = '30888888884';
    await ventas.post('clientes', { cuit: '30-88888888-4', nombre: 'FACTURAS SA', provincia: 'Chaco' });
    const stockAntes = (await deposito.pedir('stock')).json.stock[sku0].actual;
    const v = (await vender(ventas, clave, 'FACTURAS SA', '30-88888888-4', [{ variantId: sku0, nombre: 'Item', qty: 2, precio: 500 }])).json.venta;
    const fac = (await ventas.post('comprobante_crear', { tipo: 'factura_a', ventaId: v.id, cae: '71234567890123' })).json.comprobante;

    // Con CAE no se puede anular: hay que hacer la NC
    const anCae = await admin.post('comprobante_anular', { id: fac.id });
    assert.strictEqual(anCae.status, 409);

    const nc = await ventas.post('factura_anular_nc', { facturaId: fac.id, devolverStock: true });
    assert.strictEqual(nc.status, 200);
    assert.strictEqual(nc.json.comprobante.tipo, 'nota_credito_a');
    assert.strictEqual(nc.json.comprobante.motivo, 'anulacion');
    cerca(nc.json.comprobante.total, fac.total);
    assert.strictEqual(nc.json.comprobante.items.length, 1);
    let cc = await ctacteDe(clave);
    cerca(cc.saldo, 0);
    assert.strictEqual(cc.movs.find((m) => m.comprobanteId === v.id).estadoPago, 'pagado');
    assert.strictEqual((await deposito.pedir('stock')).json.stock[sku0].actual, stockAntes + 2);
    const facAct = (await admin.pedir('comprobantes')).json.comprobantes.find((c) => c.id === fac.id);
    assert.strictEqual(facAct.anuladaPorNc, nc.json.comprobante.id);
    assert.strictEqual((await ventas.post('factura_anular_nc', { facturaId: fac.id })).status, 409);

    // Factura suelta cargada por error (sin CAE): se anula y su cargo desaparece
    const f2 = (await ventas.post('comprobante_crear', {
      tipo: 'factura_a', clienteClave: clave, clienteNombre: 'FACTURAS SA', clienteCuit: '30-88888888-4',
      neto: 1000, ivaPct: 21, imputarCtaCte: true,
    })).json.comprobante;
    cc = await ctacteDe(clave);
    cerca(cc.saldo, 1210);
    assert.strictEqual((await ventas.post('comprobante_anular', { id: f2.id })).status, 403);
    const an = await admin.post('comprobante_anular', { id: f2.id, motivo: 'Duplicada' });
    assert.strictEqual(an.status, 200);
    cc = await ctacteDe(clave);
    cerca(cc.saldo, 0);
    assert.strictEqual((await admin.post('comprobante_anular', { id: f2.id })).status, 409);

    // NC manual asociada a una factura: se imputa sola contra esa deuda
    const f3 = (await ventas.post('comprobante_crear', {
      tipo: 'factura_a', clienteClave: clave, clienteNombre: 'FACTURAS SA', clienteCuit: '30-88888888-4',
      neto: 2000, ivaPct: 21, imputarCtaCte: true,
    })).json.comprobante;
    const nc3 = await ventas.post('comprobante_crear', {
      tipo: 'nota_credito_a', clienteClave: clave, clienteNombre: 'FACTURAS SA', clienteCuit: '30-88888888-4',
      neto: 500, ivaPct: 21, comprobanteAsociadoId: f3.id,
    });
    assert.strictEqual(nc3.json.comprobante.comprobanteAsociadoNumero, f3.numero);
    cc = await ctacteDe(clave);
    const debeF3 = cc.movs.find((m) => m.comprobanteId === f3.id);
    cerca(debeF3.saldoPendiente, 2420 - 605);
    assert.strictEqual(debeF3.estadoPago, 'parcial');
    const bad = await ventas.post('comprobante_crear', { tipo: 'nota_credito_a', clienteClave: clave, neto: 1, comprobanteAsociadoId: 'nada' });
    assert.strictEqual(bad.status, 400);
  });

  test('Remitos internos numerados: emitir una vez, entregar, anular y volver a emitir', async () => {
    const clave = '30999999995';
    await ventas.post('clientes', { cuit: '30-99999999-5', nombre: 'REMITOS SA', provincia: 'Corrientes', localidad: 'Goya' });
    const v = (await vender(ventas, clave, 'REMITOS SA', '30-99999999-5', [{ variantId: '', nombre: 'R', qty: 3, precio: 10 }], { transporte: 'Expreso Goya', bultos: 2 })).json.venta;

    const r1 = await deposito.post('remito_emitir', { ventaId: v.id });
    assert.strictEqual(r1.status, 200);
    const rem = r1.json.comprobante;
    assert.match(rem.numero, /^REM-\d{4}-\d{8}$/);
    assert.strictEqual(rem.estado, 'emitido');
    assert.strictEqual(rem.transporte, 'Expreso Goya');
    assert.strictEqual(rem.bultos, 2);
    const r2 = await ventas.post('remito_emitir', { ventaId: v.id });
    assert.strictEqual(r2.json.existente, true);
    assert.strictEqual(r2.json.comprobante.id, rem.id);

    const ent = await deposito.post('remito_estado', { id: rem.id, estado: 'entregado' });
    assert.strictEqual(ent.status, 200);
    let vv = (await ventas.pedir('ventas')).json.ventas.find((x) => x.id === v.id);
    assert.strictEqual(vv.estadoLogistico, 'entregado');
    assert.strictEqual(vv.remitoNumero, rem.numero);

    assert.strictEqual((await admin.post('comprobante_anular', { id: rem.id })).status, 200);
    vv = (await ventas.pedir('ventas')).json.ventas.find((x) => x.id === v.id);
    assert.ok(!vv.remitoId);
    const r3 = await ventas.post('remito_emitir', { ventaId: v.id });
    assert.notStrictEqual(r3.json.comprobante.numero, rem.numero);
    assert.strictEqual((await deposito.post('remito_estado', { id: rem.id, estado: 'entregado' })).status, 404);
  });

  test('Ficha de artículos (rubro/marca/proveedor) y actualización de precios por %, con deshacer', async () => {
    assert.strictEqual((await deposito.pedir('articulos')).status, 200);
    assert.strictEqual((await deposito.post('articulos', { codigo: 'A1', rubro: 'X' })).status, 403);
    const art = await admin.post('articulos', {
      articulos: {
        A1: { rubro: 'ARANDELA', subrubro: 'BISELADA', marca: 'TEL', proveedor: '15' },
        B2: { rubro: 'BULON', subrubro: 'G5', marca: 'TEL', proveedor: '3' },
        C3: { rubro: 'REMACHE', marca: 'RAP', proveedor: '3' },
      },
    });
    assert.strictEqual(art.status, 200);
    const edit = await admin.post('articulos', { codigo: 'C3', subrubro: 'CABEZA ALOMADA', marca: '' });
    assert.strictEqual(edit.status, 200);
    const lista = (await ventas.pedir('articulos')).json.articulos;
    assert.strictEqual(lista.C3.subrubro, 'CABEZA ALOMADA');
    assert.ok(!('marca' in lista.C3));

    assert.strictEqual((await admin.post('precios', { precios: { A1: 100, B2: 200, C3: 50 }, archivo: 'Lista prueba' })).status, 200);
    assert.strictEqual((await ventas.post('precios_ajuste', { codigos: ['A1'], pct: 10 })).status, 403);
    assert.strictEqual((await admin.post('precios_ajuste', { codigos: ['A1'], pct: 0 })).status, 400);

    const aj = await admin.post('precios_ajuste', { codigos: ['A1', 'B2', 'ZZ'], pct: 10, criterio: 'Marca TEL' });
    assert.strictEqual(aj.status, 200);
    assert.strictEqual(aj.json.actualizados, 2);
    assert.strictEqual(aj.json.sinPrecio, 1);
    let p = (await admin.pedir('precios')).json;
    assert.strictEqual(p.precios.A1, 110);
    assert.strictEqual(p.precios.B2, 220);
    assert.strictEqual(p.precios.C3, 50);
    assert.match(p.archivo, /Ajuste \+10% · Marca TEL/);
    assert.ok(p.anterior);

    // Deshacer vuelve a la lista de antes del ajuste
    assert.strictEqual((await admin.post('precios_restaurar', {})).status, 200);
    p = (await admin.pedir('precios')).json;
    assert.strictEqual(p.precios.A1, 100);

    // Redondeo a la decena y bajas de precio
    await admin.post('precios_ajuste', { codigos: ['A1'], pct: 23.7, redondeo: 10 });
    await admin.post('precios_ajuste', { codigos: ['C3'], pct: -20 });
    p = (await admin.pedir('precios')).json;
    assert.strictEqual(p.precios.A1, 120);
    assert.strictEqual(p.precios.C3, 40);
    const hist = (await admin.pedir('precios_ajustes')).json.ajustes;
    assert.strictEqual(hist.length, 3);
    assert.strictEqual(hist[0].pct, -20);
  });

  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('OK   ', t.name);
      passed++;
    } catch (e) {
      console.error('FALLA', t.name, '\n ->', e.stack || e.message);
    }
  }
  console.log(`\nERP: ${passed} de ${tests.length} pruebas OK`);
  process.exit(passed === tests.length ? 0 : 1);
})();
