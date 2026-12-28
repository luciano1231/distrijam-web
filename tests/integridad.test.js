// Integridad: que ninguna operación deje los datos a medias, repetidos o en
// manos de quien no corresponde. Uso: node integridad.test.js URL carpeta-de-datos
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:8098/';
const DATOS = process.argv[3];

class Navegador {
  constructor() { this.cookies = {}; }
  async pedir(accion, { metodo = 'GET', cuerpo, query = '', cab = {} } = {}) {
    const headers = { ...cab };
    const c = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (c) headers.Cookie = c;
    if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + 'api.php?a=' + accion + query, { method: metodo, headers, body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined });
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
  post(accion, cuerpo, op) { return this.pedir(accion, { metodo: 'POST', cuerpo, cab: op ? { 'X-Op': op } : {} }); }
  async bien(accion, cuerpo) {
    const r = cuerpo === undefined ? await this.pedir(accion) : await this.post(accion, cuerpo);
    assert.strictEqual(r.status, 200, `${accion}: ${r.status} ${r.texto.slice(0, 200)}`);
    return r.json;
  }
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const archivo = (n) => path.join(DATOS, n);
const crudo = (n) => fs.readFileSync(archivo(n), 'utf8');

(async () => {
  const admin = new Navegador();
  const ventas = new Navegador();
  const depo = new Navegador();
  const CLI = '30111111118';
  let n = 0;
  const vender = (extra = {}, quien = ventas) => quien.bien('venta_crear', {
    clienteClave: CLI, clienteNombre: 'Cliente Prueba', clienteCuit: '30-11111111-8', condicionVenta: 'ctacte',
    ivaPct: 21, items: [{ variantId: 'ART1', nombre: 'Artículo', qty: 2, precio: 1000 }], notas: 'v' + (++n), ...extra,
  }).then((r) => r.venta);
  const saldo = async () => ((await admin.bien('ctacte')).saldos[CLI] || { saldo: 0 }).saldo;
  const stock = async () => (await admin.bien('stock')).stock.ART1.actual;
  const caja = async () => (await admin.bien('finanzas')).saldos;

  test('Preparación', async () => {
    await admin.bien('entrar', { clave: 'prueba123' });
    await admin.bien('usuarios', { usuario: 'vende', nombre: 'Vende', rol: 'ventas', clave: 'ventas123', activo: true });
    await admin.bien('usuarios', { usuario: 'depo', nombre: 'Depo', rol: 'deposito', clave: 'depo1234', activo: true });
    await ventas.bien('entrar', { usuario: 'vende', clave: 'ventas123' });
    await depo.bien('entrar', { usuario: 'depo', clave: 'depo1234' });
    await admin.bien('stock_movimiento', { variantId: 'ART1', tipo: 'ingreso', cantidad: 100 });
    await ventas.bien('clientes', { cuit: '30-11111111-8', nombre: 'Cliente Prueba', condicion: 'Responsable Inscripto', provincia: 'Corrientes' });
  });

  test('El mismo envío repetido no duplica la venta ni descuenta dos veces', async () => {
    const cuerpo = { clienteClave: CLI, clienteNombre: 'Cliente Prueba', condicionVenta: 'ctacte', ivaPct: 21, items: [{ variantId: 'ART1', nombre: 'A', qty: 5, precio: 100 }] };
    const antes = await stock();
    const rs = await Promise.all([1, 2, 3].map(() => ventas.post('venta_crear', cuerpo, 'operacion-repetida-1')));
    assert.deepStrictEqual(rs.map((r) => r.status), [200, 200, 200]);
    assert.strictEqual(new Set(rs.map((r) => r.json.venta.id)).size, 1);
    assert.strictEqual(await stock(), antes - 5);
    await admin.bien('venta_actualizar', { id: rs[0].json.venta.id, estadoLogistico: 'anulado', motivo: 'prueba' });
  });

  test('Ventas a la vez: números sin repetir, stock y saldo exactos', async () => {
    const s0 = await stock(), d0 = await saldo();
    const vs = await Promise.all(Array.from({ length: 8 }, () => vender()));
    assert.strictEqual(new Set(vs.map((v) => v.numero)).size, 8);
    assert.strictEqual(await stock(), s0 - 16);
    assert.ok(Math.abs((await saldo()) - d0 - 8 * 2420) < 0.01);
    for (const v of vs) await admin.bien('venta_actualizar', { id: v.id, estadoLogistico: 'anulado', motivo: 'prueba' });
    assert.strictEqual(await stock(), s0);
    assert.ok(Math.abs((await saldo()) - d0) < 0.01);
  });

  test('Anular una venta de contado devuelve la plata y no se puede reactivar', async () => {
    const c0 = (await caja()).efectivo || 0;
    const v = await vender({ condicionVenta: 'contado', cuentaCobro: 'efectivo' });
    assert.ok(Math.abs((await caja()).efectivo - c0 - 2420) < 0.01);
    assert.strictEqual((await ventas.post('venta_actualizar', { id: v.id, estadoLogistico: 'anulado' })).status, 403);
    await admin.bien('venta_actualizar', { id: v.id, estadoLogistico: 'anulado', motivo: 'Error de carga' });
    assert.ok(Math.abs(((await caja()).efectivo || 0) - c0) < 0.01);
    assert.strictEqual((await admin.post('venta_actualizar', { id: v.id, estadoLogistico: 'entregado' })).status, 409);
  });

  test('Anular una venta ya pagada en cuenta corriente deja el pago a favor', async () => {
    const d0 = await saldo();
    const v = await vender();
    await ventas.bien('ctacte_cobro', { clave: CLI, mediosPago: [{ medio: 'efectivo', monto: 2420 }] });
    assert.ok(Math.abs((await saldo()) - d0) < 0.01);
    await admin.bien('venta_actualizar', { id: v.id, estadoLogistico: 'anulado', motivo: 'prueba' });
    assert.ok(Math.abs((await saldo()) - (d0 - 2420)) < 0.01);
  });

  test('Venta facturada: ni se anula directo ni se factura dos veces; con nota de crédito sí', async () => {
    const s0 = await stock(), d0 = await saldo();
    const v = await vender();
    const f = (await ventas.bien('comprobante_crear', { tipo: 'factura_a', ventaId: v.id })).comprobante;
    assert.strictEqual((await ventas.post('comprobante_crear', { tipo: 'factura_a', ventaId: v.id })).status, 409);
    assert.strictEqual((await admin.post('venta_actualizar', { id: v.id, estadoLogistico: 'anulado' })).status, 409);
    await admin.bien('factura_anular_nc', { facturaId: f.id, motivo: 'prueba', devolverStock: true });
    assert.ok(Math.abs((await saldo()) - d0) < 0.01);
    await admin.bien('venta_actualizar', { id: v.id, estadoLogistico: 'anulado', motivo: 'prueba' });
    assert.strictEqual(await stock(), s0, 'el stock vuelve una sola vez');
    assert.ok(Math.abs((await saldo()) - d0) < 0.01, 'la deuda baja una sola vez');
  });

  test('Cheque rechazado: sale de la cartera y vuelve la deuda, una sola vez', async () => {
    const d0 = await saldo(), c0 = (await caja()).cheques || 0;
    await ventas.bien('ctacte_cobro', { clave: CLI, mediosPago: [{ medio: 'cheques', monto: 500, banco: 'Banco', numeroCheque: 'CH1', fechaCobroCheque: '2027-01-10' }] });
    const ch = (await admin.bien('finanzas')).cheques.find((c) => c.numero === 'CH1');
    await admin.bien('finanzas_cheque_estado', { id: ch.id, estado: 'rechazado', cargarDeuda: true });
    await admin.post('finanzas_cheque_estado', { id: ch.id, estado: 'rechazado', cargarDeuda: true });
    assert.ok(Math.abs(((await caja()).cheques || 0) - c0) < 0.01);
    assert.ok(Math.abs((await saldo()) - d0) < 0.01);
  });

  test('La plata de un recibo no se borra desde la caja', async () => {
    const m = (await admin.bien('finanzas')).movimientos.find((x) => x.comprobanteId);
    assert.ok(m);
    assert.ok((await admin.post('finanzas_borrar', { id: m.id })).status >= 400);
  });

  test('Depósito: sin precios, costos ni enlaces, y sin tocar el catálogo', async () => {
    const txt = (await depo.pedir('ventas')).texto + (await depo.pedir('clientes')).texto + (await depo.pedir('stock')).texto;
    for (const k of ['"total"', '"precio"', '"costo"', '"shareToken"', '"limiteCredito"']) assert.ok(!txt.includes(k), k);
    for (const [a, c] of [['catalogo_producto', { name: 'x' }], ['precios', { precios: { A: 1 } }], ['ctacte_cobro', { clave: CLI }], ['venta_crear', { items: [] }]]) {
      assert.strictEqual((await depo.post(a, c)).status, 403, a);
    }
    for (const a of ['finanzas', 'precios', 'registro', 'usuarios', 'ctacte']) assert.strictEqual((await depo.pedir(a)).status, 403, a);
  });

  test('Dos personas con el mismo pedido: la segunda recibe un aviso', async () => {
    const p = (await ventas.bien('pedido_guardar', { ref: 'PED1', items: [{ id: 'ART1', qty: 1 }] })).pedido;
    await admin.bien('pedido_guardar', { ref: 'PED1', base: p.actualizado, items: [{ id: 'ART1', qty: 2 }] });
    const r = await ventas.post('pedido_guardar', { ref: 'PED1', base: p.actualizado, items: [{ id: 'ART1', qty: 3 }] });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.json.pedido.items[0].qty, 2);
  });

  test('Lista de precios preparada sobre una versión vieja no pisa la nueva; los códigos numéricos se guardan', async () => {
    const a = await admin.bien('precios', { precios: { A1: 10, 12345: 7 } });
    await admin.bien('precios', { precios: { A1: 20, 12345: 7 }, base: a.actualizada });
    assert.strictEqual((await admin.post('precios', { precios: { A1: 99 }, base: a.actualizada })).status, 409);
    const p = await admin.bien('precios');
    assert.deepStrictEqual([p.precios.A1, p.precios['12345']], [20, 7]);
  });

  test('Usuario desactivado o con la contraseña cambiada queda afuera en el momento', async () => {
    const lista = (await admin.bien('usuarios')).usuarios;
    const u = lista.find((x) => x.usuario === 'vende');
    await admin.bien('usuarios', { id: u.id, usuario: 'vende', nombre: 'Vende', rol: 'ventas', activo: false });
    assert.strictEqual((await ventas.pedir('ventas')).status, 401);
    await admin.bien('usuarios', { id: u.id, usuario: 'vende', nombre: 'Vende', rol: 'ventas', activo: true });
    await ventas.bien('entrar', { usuario: 'vende', clave: 'ventas123' });
    await admin.bien('usuarios', { id: u.id, usuario: 'vende', nombre: 'Vende', rol: 'ventas', activo: true, clave: 'otraclave1' });
    assert.strictEqual((await ventas.pedir('ventas')).status, 401);
    await ventas.bien('entrar', { usuario: 'vende', clave: 'otraclave1' });
  });

  test('Un pedido que viene de otro sitio se rechaza', async () => {
    const r = await admin.pedir('stock_movimiento', { metodo: 'POST', cuerpo: { variantId: 'ART1', tipo: 'ingreso', cantidad: 1 }, cab: { Origin: 'https://otro-sitio.example' } });
    assert.strictEqual(r.status, 403);
  });

  test('Archivo dañado: la operación se frena y no se pisa nada', async () => {
    const bueno = crudo('ventas.json');
    const s0 = await stock();
    fs.writeFileSync(archivo('ventas.json'), bueno.slice(0, bueno.length / 2));
    const r = await ventas.post('venta_crear', { clienteClave: CLI, clienteNombre: 'x', condicionVenta: 'ctacte', items: [{ variantId: 'ART1', nombre: 'A', qty: 1, precio: 1 }] });
    assert.strictEqual(r.status, 500);
    assert.strictEqual(crudo('ventas.json'), bueno.slice(0, bueno.length / 2));
    fs.writeFileSync(archivo('ventas.json'), bueno);
    assert.strictEqual(await stock(), s0, 'no quedó el stock descontado de una venta que no existe');
  });

  test('Corte a la mitad: el próximo pedido termina de guardar la operación', async () => {
    const lista = JSON.parse(crudo('ventas.json'));
    lista[0].notas = 'terminada';
    fs.writeFileSync(archivo('ventas.json.nuevo'), JSON.stringify(lista));
    fs.writeFileSync(archivo('operacion.pendiente'), JSON.stringify(['ventas.json']));
    assert.strictEqual((await admin.bien('ventas')).ventas[0].notas, 'terminada');
    assert.ok(!fs.existsSync(archivo('operacion.pendiente')) && !fs.existsSync(archivo('ventas.json.nuevo')));
  });

  test('Quedan la copia del día y el registro de quién hizo cada cambio', async () => {
    const dias = fs.readdirSync(archivo('respaldos'));
    assert.strictEqual(dias.length, 1);
    const reg = (await admin.bien('registro')).cambios;
    assert.ok(reg.some((r) => /Anuló la venta/.test(r.d) && r.u === 'admin' && /Error de carga/.test(r.d)));
    assert.ok(reg.some((r) => r.u === 'vende'));
  });

  let bien = 0;
  for (const t of tests) {
    try { await t.fn(); console.log('OK   ', t.name); bien++; }
    catch (e) { console.error('FALLA', t.name, '\n ->', e.stack || e.message); }
  }
  console.log(`\nIntegridad: ${bien} de ${tests.length} pruebas OK`);
  process.exit(bien === tests.length ? 0 : 1);
})();
