/* ======================================================
   DISTRIJAM — erp.js
   Sistema Integral ERP:
   Resumen, Ventas, Etiquetas de Cajas, Facturación,
   Clientes y Cuentas Corrientes, Stock, Tareas, Finanzas
   y Configuración Multi-Rol.
   ====================================================== */

'use strict';

(function (global) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const money = (n) => new Intl.NumberFormat('es-AR', {
    style: 'currency', currency: 'ARS', minimumFractionDigits: 2
  }).format(Number(n) || 0);

  const fmtFecha = (iso) => {
    if (!iso) return '—';
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const [y, m, d] = iso.split('-');
      return `${d}/${m}/${y}`;
    }
    const dt = new Date(iso);
    return Number.isNaN(dt.getTime()) ? String(iso) : dt.toLocaleDateString('es-AR');
  };

  const fmtFechaHora = (iso) => {
    if (!iso) return '—';
    const dt = new Date(iso);
    return Number.isNaN(dt.getTime())
      ? String(iso)
      : dt.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const soloDigitos = (v) => String(v || '').replace(/[^0-9]/g, '');
  // Hora de esta computadora: en UTC, después de las 21 ya era «mañana»
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hoyISO = () => isoLocal(new Date());

  /* ─────────────── Política comercial (misma regla que api_erp.php) ───────────────
     - Provincias con bonificación fija (Misiones): 27,75% en factura + percepción IIBB 3,31%.
     - Clientes "paga a 30 días seguro": 27,75% en factura.
     - Resto: factura sin bonificación; el descuento va por Nota de Crédito según fecha de pago. */
  const normProv = (p) => String(p || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  function reglasComerciales(cli, provinciaAlternativa = '') {
    const cfg = state.config || {};
    const c = cli || {};
    const prov = String(c.provincia || provinciaAlternativa || '').trim();
    const provN = normProv(prov);
    const bonif30 = Number(cfg.bonifPago30Pct ?? 27.75);
    const bonifFija = provN !== '' && String(cfg.provinciasBonifFija ?? 'Misiones').split(',').some((p) => normProv(p) === provN);

    // Percepción IIBB. Ficha del cliente: '' = automática según su provincia (solo en las
    // jurisdicciones marcadas como automáticas), 'no' = no aplicar, o una jurisdicción forzada.
    let eleccion = String(c.percepcion || '').trim();
    if (eleccion === '' && c.exentoPercepcion) eleccion = 'no';
    let percepcionPct = 0;
    let percepcionJurisdiccion = '';
    if (eleccion !== 'no') {
      const forzada = eleccion !== '' && eleccion !== 'auto';
      const buscada = forzada ? normProv(eleccion) : provN;
      const auto = String(cfg.percepcionesAuto ?? 'Misiones').split(',').map(normProv);
      Object.entries(cfg.percepcionesIibb || { Misiones: 3.31 }).forEach(([p, alic]) => {
        if (buscada === '' || normProv(p) !== buscada) return;
        if (!forzada && !auto.includes(buscada)) return;
        percepcionPct = Number(alic) || 0;
        percepcionJurisdiccion = p;
      });
    }

    let descuentoPct = 0;
    let motivo = 'Factura sin bonificación · descuento por Nota de Crédito según fecha de pago';
    if (bonifFija) {
      descuentoPct = bonif30;
      motivo = `${prov}: bonificación ${bonif30}% en factura`;
    } else if (c.bonifPago30) {
      descuentoPct = bonif30;
      motivo = `Paga a 30 días: bonificación ${bonif30}% en factura`;
    }
    if (percepcionPct > 0) motivo += ` + percepción IIBB ${percepcionJurisdiccion} ${percepcionPct}%`;
    return { provincia: prov, descuentoPct, percepcionPct, percepcionJurisdiccion, motivo };
  }

  // % de descuento que corresponde según los días entre la factura y el pago
  function pctDescuentoPorDias(dias) {
    const cfg = state.config || {};
    const gracia = Number(cfg.diasGraciaPago ?? 5);
    if (dias <= 30 + gracia) return Number(cfg.bonifPago30Pct ?? 27.75);
    if (dias <= 60 + gracia) return Number(cfg.bonifPago60Pct ?? 15);
    return 0;
  }

  const diasEntre = (desdeISO, hastaISO) => {
    const a = new Date(String(desdeISO || '').slice(0, 10) + 'T00:00:00');
    const b = new Date(String(hastaISO || '').slice(0, 10) + 'T00:00:00');
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
    return Math.round((b - a) / 86400000);
  };

  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  /* ─────────────── Buscador (mismo uso que en el sistema anterior) ───────────────
     - "bulon m8": todas las palabras, en cualquier orden y lugar.
     - Con %, como en Infolab: "%M8" contiene M8; "bulon%m8" empieza con bulon y
       más adelante tiene m8; "bul" a secas también encuentra "bulón". */
  const normTxt = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  function coincideBusqueda(campos, consulta) {
    const q = normTxt(consulta).trim();
    if (!q) return true;
    const textos = (Array.isArray(campos) ? campos : [campos]).map(normTxt);
    if (q.includes('%')) {
      const patron = q.split('%').map((p) => p.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')).join('.*');
      const re = new RegExp((q.startsWith('%') ? '' : '^') + patron);
      return textos.some((t) => re.test(t));
    }
    const junto = textos.join(' ');
    return q.split(/\s+/).every((palabra) => junto.includes(palabra));
  }

  // 0,5 / 2,25: se vende fraccionado. Acepta coma o punto.
  const leerCant = (v) => {
    const n = Number(String(v == null ? '' : v).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
  };
  const fmtCant = (n) => (Number(n) || 0).toLocaleString('es-AR', { maximumFractionDigits: 3 });

  /* ─────────────── Vendedores ─────────────── */
  const listaVendedores = () => (Array.isArray(state.config.vendedores) ? state.config.vendedores : []);
  const vendedorPorId = (id) => listaVendedores().find((v) => Number(v.codigo) === Number(id)) || null;

  // Vendedor asignado a un cliente: por código, o por el nombre escrito en fichas viejas
  function vendedorDeCliente(cli) {
    const c = cli || {};
    const porId = Number(c.vendedorId) > 0 ? vendedorPorId(c.vendedorId) : null;
    if (porId) return porId;
    const nom = normTxt(c.vendedor).trim();
    if (!nom) return null;
    return listaVendedores().find((v) => normTxt(v.nombre).trim() === nom) || { codigo: 0, nombre: c.vendedor, comisionPct: 0 };
  }

  // Vendedor de una operación ya hecha (venta o comprobante), con el del cliente como respaldo
  function vendedorDeOperacion(op) {
    if (Number(op && op.vendedorId) > 0) {
      const v = vendedorPorId(op.vendedorId);
      if (v) return v;
    }
    if (op && op.vendedor) {
      const v = listaVendedores().find((x) => normTxt(x.nombre).trim() === normTxt(op.vendedor).trim());
      if (v) return v;
    }
    return vendedorDeCliente(state.clientes[op && op.clienteClave]) || (op && op.vendedor ? { codigo: 0, nombre: op.vendedor, comisionPct: 0 } : null);
  }

  const claveVendedor = (v) => (v ? (Number(v.codigo) > 0 ? 'v' + v.codigo : 'n' + normTxt(v.nombre)) : 'sin');
  const etiquetaVendedor = (v) => (v ? (Number(v.codigo) > 0 ? `${v.codigo} · ${v.nombre}` : v.nombre) : 'Sin vendedor');

  const opcionesVendedor = (seleccionado, vacio = '— Sin vendedor —') => `<option value="">${esc(vacio)}</option>` +
    listaVendedores().filter((v) => v.activo !== false || Number(v.codigo) === Number(seleccionado))
      .map((v) => `<option value="${v.codigo}"${Number(v.codigo) === Number(seleccionado) ? ' selected' : ''}>${esc(v.codigo)} · ${esc(v.nombre)}</option>`).join('');

  /* ─────────────── Ficha de artículo: rubro, subrubro, marca, proveedor ───────────────
     Lo cargado desde la planilla del sistema manda; si falta, se completa con
     la categoría y la marca del catálogo web. */
  function atributosArticulo(vid) {
    const a = state.articulos[vid] || {};
    const v = state.variantesMap[vid] || {};
    const catLabel = (typeof DISTRIJAM_CATEGORIAS === 'object' && DISTRIJAM_CATEGORIAS[v.category]) || v.category || '';
    return {
      rubro: String(a.rubro || catLabel || '').trim(),
      subrubro: String(a.subrubro || '').trim(),
      marca: String(a.marca || v.marca || '').trim(),
      proveedor: String(a.proveedor || '').trim(),
      descripcion: String(a.descripcion || v.descripcion || '').trim(),
    };
  }

  const camposArticulo = (v) => {
    const a = atributosArticulo(v.variantId);
    return [v.variantId, v.nombre, v.medida, v.presentacion, a.descripcion, a.marca, a.rubro, a.subrubro];
  };

  // Primero el código exacto, después los que empiezan con lo escrito, después el resto
  function buscarArticulos(q, limite = 30) {
    const nq = normTxt(q).trim();
    const hits = state.variantes.filter((v) => coincideBusqueda(camposArticulo(v), q));
    const peso = (v) => {
      const c = normTxt(v.variantId);
      if (c === nq) return 0;
      if (c.startsWith(nq)) return 1;
      return 2;
    };
    return hits.sort((a, b) => peso(a) - peso(b) || String(a.variantId).localeCompare(String(b.variantId), 'es'))
      .slice(0, limite);
  }

  const PROVINCIAS_AR = ['Buenos Aires', 'CABA', 'Catamarca', 'Chaco', 'Chubut', 'Córdoba', 'Corrientes', 'Entre Ríos',
    'Formosa', 'Jujuy', 'La Pampa', 'La Rioja', 'Mendoza', 'Misiones', 'Neuquén', 'Río Negro', 'Salta', 'San Juan',
    'San Luis', 'Santa Cruz', 'Santa Fe', 'Santiago del Estero', 'Tierra del Fuego', 'Tucumán'];

  /* ─────────────── Cuenta corriente: imputaciones ─────────────── */
  const movsCtaCte = () => state.ctacte.movimientos || [];

  // Búsquedas por id ya armadas: con miles de comprobantes, recorrer todo por cada fila trababa la pantalla
  let indice = null;
  function indices() {
    const m = movsCtaCte();
    const c = state.comprobantes;
    const v = state.ventas;
    if (indice && indice.m === m && indice.c === c && indice.v === v && indice.n === m.length + c.length + v.length) return indice;
    indice = { m, c, v, n: m.length + c.length + v.length, debe: new Map(), haber: new Map(), comp: new Map(), venta: new Map(), facturaDeVenta: new Map(), ncDescuento: new Map() };
    m.forEach((x) => {
      if (x.anulado || !x.comprobanteId) return;
      const donde = x.tipo === 'debe' ? indice.debe : indice.haber;
      if (!donde.has(x.comprobanteId)) donde.set(x.comprobanteId, x);
    });
    c.forEach((x) => {
      indice.comp.set(x.id, x);
      if (x.anulado) return;
      if (x.ventaId && String(x.tipo || '').startsWith('factura_') && !indice.facturaDeVenta.has(x.ventaId)) indice.facturaDeVenta.set(x.ventaId, x);
      if (x.motivo === 'descuento_pago' && x.comprobanteAsociadoId) indice.ncDescuento.set(x.comprobanteAsociadoId, x);
    });
    v.forEach((x) => indice.venta.set(x.id, x));
    return indice;
  }

  // Lo que le queda libre a un crédito (recibo a cuenta, NC) para imputar
  function haberDisponible(m) {
    if (!m || m.tipo !== 'haber' || m.anulado) return 0;
    const usado = (m.imputaciones || []).reduce((s, im) => s + (Number(im.monto) || 0), 0);
    return Math.max(0, r2((Number(m.monto) || 0) - usado));
  }

  // Cargo en cuenta corriente de un comprobante: el suyo o el de la venta que factura
  function debeDeComprobante(c) {
    if (!c) return null;
    const { debe } = indices();
    return debe.get(c.id) || (c.ventaId && debe.get(c.ventaId)) || null;
  }

  // Tipo legible del comprobante que originó un movimiento
  function tipoDeMovimiento(m) {
    const comp = indices().comp.get(m.comprobanteId);
    if (comp) return TIPOS_COMPROBANTE[comp.tipo] || comp.tipo;
    if (indices().venta.has(m.comprobanteId)) return 'Venta';
    if (m.comprobanteLabel === 'AJUSTE') return m.tipo === 'debe' ? 'Saldo / Ajuste' : 'Crédito / Ajuste';
    return m.tipo === 'debe' ? 'Cargo' : 'Crédito';
  }

  function vencimientoDe(m) {
    if (m.tipo !== 'debe') return '';
    const cli = state.clientes[m.clave] || {};
    const dias = Number(cli.plazoDias ?? 30);
    const d = new Date(String(m.fecha || '').slice(0, 10) + 'T12:00:00');
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + dias);
    return isoLocal(d);
  }

  // Estado para la tabla de facturas: anulada, pagada, parcial, pendiente
  function estadoComprobante(c) {
    if (c.anulado) return { label: 'Anulado', cls: 'danger', pendiente: 0 };
    if (c.anuladaPorNc) return { label: `Anulada c/ NC ${c.anuladaPorNcNumero || ''}`.trim(), cls: 'danger', pendiente: 0 };
    const tipo = String(c.tipo || '');
    if (tipo === 'remito_r') return { label: c.estado === 'entregado' ? 'Entregado' : 'Emitido', cls: c.estado === 'entregado' ? 'ok' : 'info', pendiente: 0 };
    if (tipo === 'presupuesto_x') return { label: 'Presupuesto', cls: 'neutral', pendiente: 0 };
    if (tipo === 'recibo_x' || tipo.startsWith('nota_credito_')) {
      const mov = indices().haber.get(c.id);
      const libre = mov ? haberDisponible(mov) : 0;
      return libre > 0.01
        ? { label: `A cuenta ${money(libre)}`, cls: 'info', pendiente: 0, libre }
        : { label: 'Aplicado', cls: 'ok', pendiente: 0 };
    }
    const d = debeDeComprobante(c);
    if (!d) return { label: c.condicionVenta === 'contado' ? 'Contado' : '—', cls: 'neutral', pendiente: 0 };
    const pend = Number(d.saldoPendiente) || 0;
    if (pend <= 0.01) return { label: 'Pagada', cls: 'ok', pendiente: 0 };
    return { label: pend < (Number(d.monto) || 0) - 0.01 ? 'Pago parcial' : 'Pendiente', cls: pend < (Number(d.monto) || 0) - 0.01 ? 'info' : 'warn', pendiente: pend };
  }

  const enRango = (fecha, desde, hasta) => {
    const f = String(fecha || '').slice(0, 10);
    return (!desde || f >= desde) && (!hasta || f <= hasta);
  };

  const LOCAL_SCOPE = (() => {
    const p = (window.location.pathname || '').split('/').filter(Boolean);
    return (p.length >= 2 && p[0] !== 'modelos') ? ('_' + p[0]) : '';
  })();
  const LOCAL_KEY = 'distrijam_erp_local_v1' + LOCAL_SCOPE;

  const VIEW_TITLES = {
    resumen: 'Resumen Operativo',
    ventas: 'Ventas y Cotizador',
    etiquetas: 'Etiquetas para Cajas',
    facturacion: 'Facturación y Comprobantes',
    clientes: 'Clientes y Estado de Cuentas',
    stock: 'Stock e Inventario',
    productos: 'Productos y Catálogo',
    tareas: 'Tareas Operativas',
    finanzas: 'Finanzas, Caja y Cheques',
    reportes: 'Listados y Reportes',
    config: 'Configuración y Usuarios',
  };

  const ROL_VIEWS = {
    admin: Object.keys(VIEW_TITLES),
    ventas: ['resumen', 'ventas', 'etiquetas', 'facturacion', 'clientes', 'stock', 'productos', 'tareas', 'reportes'],
    deposito: ['resumen', 'etiquetas', 'stock', 'tareas', 'ventas'],
  };

  const ESTADOS_LOGISTICOS = {
    pendiente_armado: { label: 'Pendiente armado', cls: 'warn' },
    en_preparacion: { label: 'En preparación', cls: 'info' },
    empaquetado: { label: 'Empaquetado', cls: 'info' },
    despachado: { label: 'Despachado', cls: 'ok' },
    entregado: { label: 'Entregado', cls: 'ok' },
    anulado: { label: 'Anulado', cls: 'danger' },
  };

  const TIPOS_COMPROBANTE = {
    presupuesto_x: 'Presupuesto X',
    remito_r: 'Remito interno',
    recibo_x: 'Recibo X',
    factura_a: 'Factura A',
    factura_b: 'Factura B',
    factura_c: 'Factura C',
    nota_credito_a: 'Nota de Crédito A',
    nota_credito_b: 'Nota de Crédito B',
    nota_credito_c: 'Nota de Crédito C',
    nota_debito_a: 'Nota de Débito A',
    nota_debito_b: 'Nota de Débito B',
    nota_debito_c: 'Nota de Débito C',
  };

  const state = {
    iniciado: false,
    cargado: false,      // ya se leyó todo al menos una vez
    falloInicial: '',
    pantallaVieja: false, // hay datos nuevos sin dibujar
    rev: {},             // versión de cada archivo que ya se tiene
    topes: {},           // cuántas filas se muestran en cada lista
    modoLocal: false,
    user: { usuario: 'admin', nombre: 'Administrador', rol: 'admin' },
    activeView: 'resumen',
    config: {
      empresa: 'DISTRIJAM S.A.',
      subtitulo: 'DISTRIBUIDORA MAYORISTA',
      direccion: 'IBERA 1740',
      localidad: 'Corrientes',
      provincia: 'Corrientes',
      telefono: '3794 007195',
      whatsapp: '5493794007195',
      email: 'autoperforantes@distrijam.com.ar',
      cuit: '30-71566968-0',
      dgr: '30-71566968-0',
      inicioActividades: '01/08/2017',
      condicionIva: 'IVA Responsable Inscripto',
      puntoVenta: '0001',
      ivaPct: 21,
      diasValidez: 7,
      banco: '',
      titularCuenta: 'DISTRIJAM S.A.',
      cbu: '',
      aliasCbu: '',
      mostrarDisponibilidadCatalogo: false,
      bonifPago30Pct: 27.75,
      bonifPago60Pct: 15,
      diasGraciaPago: 5,
      provinciasBonifFija: 'Misiones',
      percepcionesIibb: { Corrientes: 0, Chaco: 0, Misiones: 3.31 },
      percepcionesAuto: 'Misiones',
      vendedores: [],
      leyendaFactura: 'MUY IMPORTANTE: Esta factura estará sujeta a los siguientes descuentos\nPagos a 30 dias 15% + 15% (27,75%) de descuento\nPagos a 60 dias 15%\nDESCUENTOS SUJETO A FECHA DE PAGO',
    },
    productos: [],
    variantes: [],       // [{ variantId, productId, nombre, medida, presentacion, category }]
    variantesMap: {},    // variantId -> obj
    precios: {},         // variantId -> number
    stock: {},           // variantId -> { actual, reservado, minimo, ubicacion, costo }
    stockMovs: [],
    clientes: {},
    ventas: [],
    comprobantes: [],
    ctacte: { movimientos: [], saldos: {} },
    tareas: [],
    finanzas: { saldos: { efectivo: 0, banco: 0, mercadopago: 0, cheques: 0 }, movimientos: [], cheques: [] },
    usuarios: [],
    articulos: {},       // código -> { rubro, subrubro, marca, proveedor, descripcion }

    // UI filters
    vtaTab: 'cotizador',
    cfgTab: 'empresa',
    cfgSucia: false,
    ventaSearch: '',
    ventaEstadoFiltro: 'todos',
    factTipoFiltro: 'todos',
    factSearch: '',
    factMes: '',
    factTab: 'comprobantes',
    factDesde: '',
    factHasta: '',
    factVendedor: '',
    factEstado: 'todos',
    remSearch: '',
    remEstado: 'todos',
    remDesde: '',
    remHasta: '',
    cliSearch: '',
    cliSoloDeudores: false,
    cliSeleccionado: null,
    cliVendedor: '',
    cliProvincia: '',
    cliOrden: 'nombre',
    cliBuscarPor: 'todo',
    ccDesde: '',
    ccHasta: '',
    stkRubro: '',
    stkMarca: '',
    repTab: 'ventas_mes',
    repAnio: String(new Date().getFullYear()),
    repMes: hoyISO().slice(0, 7),
    repVendedor: '',
    repProvincia: '',
    repLocalidad: '',
    repSoloSaldo: false,
    repDesde: hoyISO().slice(0, 8) + '01',
    repHasta: hoyISO(),
    stkSearch: '',
    stkCat: 'all',
    stkFiltro: 'todos',
    stkTab: 'inventario',
    tskModo: 'kanban',
    tskCat: 'todos',
    finTab: 'movimientos',
    finCuenta: 'todos',
    etqFormato: 'termica',
    etqVentaId: '',
    etqDraft: {
      clienteNombre: '',
      direccion: '',
      localidad: 'Corrientes',
      provincia: 'Corrientes',
      telefono: '',
      cuit: '',
      transporte: '',
      ventaNumero: '',
      remitoNumero: '',
      bultos: 1,
      pesoKg: 0,
      fragil: false,
      notas: '',
      detalleBultos: [],
      fecha: hoyISO(),
    },
  };

  /* ─────────────── Persistencia Local Fallback & API ─────────────── */
  function leerLocal() {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function guardarLocal() {
    if (!state.modoLocal) return;
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify({
        config: state.config,
        stock: state.stock,
        stockMovs: state.stockMovs,
        clientes: state.clientes,
        ventas: state.ventas,
        comprobantes: state.comprobantes,
        ctacte: state.ctacte,
        tareas: state.tareas,
        finanzas: state.finanzas,
        usuarios: state.usuarios,
        articulos: state.articulos,
      }));
    } catch (e) {}
  }

  async function apiGet(accion, resto = '') {
    if (state.modoLocal) return null;
    const res = await fetch('api.php?a=' + encodeURIComponent(accion) + resto, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (res.status === 403 || res.status === 401) throw Object.assign(new Error(data.error || 'No autorizado'), { status: res.status });
      throw new Error(data.error || 'Error de servidor');
    }
    return data;
  }

  async function apiPost(accion, body) {
    if (state.modoLocal) {
      return { ok: true, local: true };
    }
    const res = await fetch('api.php?a=' + encodeURIComponent(accion), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo completar la operación.');
    return data;
  }

  const ico = (nombre, tam = 16) => (global.DJ ? global.DJ.icono(nombre, tam) : '');
  // Listas de sugerencias: Enter elige la primera, flechas las recorren y al salir se cierran
  function teclasSugerencias(input, lista) {
    const cerrar = () => { lista.style.display = 'none'; };
    input.addEventListener('keydown', (ev) => {
      const op = lista.style.display !== 'none' ? lista.querySelectorAll('.erp-ac-opt') : [];
      if (ev.key === 'Enter') { ev.preventDefault(); if (op.length) op[0].click(); }
      else if (ev.key === 'ArrowDown' && op.length) { ev.preventDefault(); op[0].focus(); }
      else if (ev.key === 'Escape' && op.length) { ev.stopPropagation(); cerrar(); }
    });
    lista.addEventListener('keydown', (ev) => {
      const act = document.activeElement;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); (act.nextElementSibling || act).focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); (act.previousElementSibling || input).focus(); }
      else if (ev.key === 'Escape') { ev.stopPropagation(); cerrar(); input.focus(); }
    });
    input.parentElement.addEventListener('focusout', (ev) => { if (!input.parentElement.contains(ev.relatedTarget)) setTimeout(cerrar, 150); });
  }

  function notify(msg, type = 'info') {
    if (typeof global.showToast === 'function') global.showToast(esc(msg), type);
  }

  /* ─────────────── Carga de Datos ───────────────
     El servidor avisa qué cambió («novedades») y se pide sólo eso: al guardar,
     cada 30 segundos y al volver a la pestaña. Lo que no se pudo leer queda
     dicho en pantalla: un cero por un error de lectura parece un dato. */
  const RECURSOS = {
    config_erp: { nombre: 'configuración', leer: (d) => { state.config = { ...state.config, ...(d.config || {}) }; } },
    stock: { nombre: 'stock', leer: (d) => { state.stock = d.stock || {}; state.stockMovs = d.movimientos || []; } },
    clientes: { nombre: 'clientes', leer: (d) => { state.clientes = d.clientes || {}; } },
    ventas: { nombre: 'ventas', leer: (d) => { state.ventas = d.ventas || []; } },
    comprobantes: { nombre: 'comprobantes', leer: (d) => { state.comprobantes = d.comprobantes || []; } },
    tareas: { nombre: 'tareas', leer: (d) => { state.tareas = d.tareas || []; } },
    articulos: { nombre: 'fichas de artículos', leer: (d) => { state.articulos = d.articulos || {}; } },
    precios: { nombre: 'precios', roles: ['admin', 'ventas'], leer: (d) => { state.precios = d.precios || {}; } },
    ctacte: { nombre: 'cuentas corrientes', roles: ['admin', 'ventas'], leer: (d) => { state.ctacte = { movimientos: d.movimientos || [], saldos: d.saldos || {} }; } },
    finanzas: { nombre: 'caja y cheques', roles: ['admin'], leer: (d) => {
      state.finanzas = { saldos: d.saldos || { efectivo: 0, banco: 0, mercadopago: 0, cheques: 0 }, movimientos: d.movimientos || [], cheques: d.cheques || [] };
    } },
    usuarios: { nombre: 'usuarios', roles: ['admin'], leer: (d) => { state.usuarios = d.usuarios || []; } },
  };

  async function cargarCatalogo(recargar) {
    if (recargar) await distrijamCatalogoCrudo(true);
    state.productos = await distrijamCatalogo({ incluirOcultos: true });
  }

  // Variantes del catálogo web, más los artículos de la planilla que no están en él: también se venden
  function armarVariantes() {
    state.variantes = [];
    state.variantesMap = {};
    const sumar = (obj) => { state.variantes.push(obj); state.variantesMap[obj.variantId] = obj; };
    state.productos.forEach((p) => (p.variants || []).forEach((v) => sumar({
      variantId: v.id, productId: p.id, nombre: p.name, medida: v.medida || '', presentacion: v.presentacion || '',
      descripcion: v.descripcion || '', category: p.category || '', marca: p.brand || '',
    })));
    Object.entries(state.articulos || {}).forEach(([cod, a]) => {
      if (state.variantesMap[cod] || !a || !a.descripcion) return;
      sumar({
        variantId: cod, productId: '', nombre: a.descripcion, medida: '', presentacion: '',
        descripcion: a.descripcion, category: '', marca: a.marca || '', soloSistema: true,
      });
    });
  }

  async function cargarModoLocal() {
    const loc = leerLocal();
    try { await cargarCatalogo(false); } catch (e) {}
    ['stock', 'stockMovs', 'clientes', 'ventas', 'comprobantes', 'ctacte', 'tareas', 'finanzas', 'usuarios', 'articulos']
      .forEach((k) => { if (loc[k]) state[k] = loc[k]; });
    if (loc.config) state.config = { ...state.config, ...loc.config };
    if (typeof global.cotLeerPrecios === 'function') state.precios = global.cotLeerPrecios();
    armarVariantes();
    state.cargado = true;
    renderAll();
  }

  // De a una por vez: dos cargas cruzadas podían dejar la versión más vieja
  let cargaEnCurso = Promise.resolve();
  function cargarTodoErp(op = {}) {
    const p = cargaEnCurso.then(() => (state.modoLocal ? cargarModoLocal() : cargarCambios(op)));
    cargaEnCurso = p.catch(() => {});
    return p;
  }

  let huboUso = true; // hubo teclado o mouse desde la última consulta

  async function cargarCambios({ silencioso = false } = {}) {
    let nov;
    try {
      nov = await apiGet('novedades', huboUso ? '&uso=1' : '');
      huboUso = false;
    } catch (err) {
      if (!state.cargado) { state.falloInicial = err.message; renderVistaActiva(); }
      else if (!silencioso) mostrarAviso('El cambio se guardó, pero no se pudo actualizar la pantalla. Se reintenta solo.');
      return;
    }
    const rol = state.user.rol || 'admin';
    // Le cambiaron el rol, o entró otra persona en esta computadora: se abre de nuevo con lo suyo
    if (nov.rol !== rol || (nov.usuario && state.user.usuario && nov.usuario !== state.user.usuario)) {
      global.location.reload();
      return;
    }

    const cambio = (k) => nov.rev[k] === undefined || nov.rev[k] !== state.rev[k];
    const pedir = Object.keys(RECURSOS).filter((k) => (!RECURSOS[k].roles || RECURSOS[k].roles.includes(rol)) && cambio(k));
    const fallos = [];
    const listos = [];
    const tareas = pedir.map((k) => apiGet(k)
      .then((d) => { RECURSOS[k].leer(d); state.rev[k] = nov.rev[k]; listos.push(k); })
      .catch(() => fallos.push(RECURSOS[k].nombre)));
    if (cambio('catalogo')) {
      tareas.push(cargarCatalogo(state.rev.catalogo !== undefined)
        .then(() => { state.rev.catalogo = nov.rev.catalogo; listos.push('catalogo'); })
        .catch(() => fallos.push('catálogo')));
    }
    await Promise.all(tareas);

    if (listos.includes('catalogo') || listos.includes('articulos')) armarVariantes();
    if (typeof global.cotRecibir === 'function' && rol !== 'deposito') {
      global.cotRecibir({
        clientes: listos.includes('clientes') ? state.clientes : null,
        precios: listos.includes('precios') ? state.precios : null,
      });
    }
    if (rol !== 'deposito' && cambio('pedidos')) {
      if (state.rev.pedidos !== undefined && typeof global.cotRefrescar === 'function') await global.cotRefrescar();
      state.rev.pedidos = nov.rev.pedidos;
      listos.push('pedidos');
    }

    mostrarAviso(fallos.length ? `No se pudo leer: ${fallos.join(', ')}. Lo que falta aparece en cero o vacío, pero no se perdió.` : '');
    const primera = !state.cargado;
    state.cargado = true;
    state.falloInicial = '';
    if (primera || !silencioso) renderAll();
    else if (listos.length || state.pantallaVieja) refrescarPantalla();
  }

  function mostrarAviso(texto) {
    const el = document.getElementById('erp-aviso');
    if (!el) return;
    el.hidden = !texto;
    el.innerHTML = texto ? `<span>${esc(texto)}</span><button type="button" class="erp-btn erp-btn--sm">Reintentar</button>` : '';
    el.querySelector('button')?.addEventListener('click', () => cargarTodoErp());
  }

  // Cambió algo desde otra computadora: se actualiza sin pisar lo que se está escribiendo
  function refrescarPantalla() {
    actualizarContadoresSidebar();
    const act = document.activeElement;
    const enVista = act && act.closest && act.closest('.erp-view.active');
    const escribiendo = enVista && /^(INPUT|SELECT|TEXTAREA)$/.test(act.tagName) && act.type !== 'search';
    if (hayVentana() || escribiendo || ['config', 'etiquetas', 'productos'].includes(state.activeView)) {
      state.pantallaVieja = true;
      return;
    }
    renderVistaActiva();
  }

  function vigilarNovedades() {
    ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { huboUso = true; }, { passive: true, capture: true }));
    let ultima = Date.now();
    const mirar = () => {
      if (state.modoLocal || !state.cargado || document.visibilityState !== 'visible') return;
      ultima = Date.now();
      cargarTodoErp({ silencioso: true });
    };
    setInterval(mirar, 30000);
    document.addEventListener('visibilitychange', () => { if (Date.now() - ultima > 5000) mirar(); });
    global.addEventListener('online', mirar);
  }

  /* ─────────────── Navegación & Shell ─────────────── */
  const NOMBRE_ROL = { admin: 'Administrador', ventas: 'Ventas', deposito: 'Depósito' };

  // La pantalla queda en la dirección: el botón «atrás» y F5 funcionan, y dos pestañas pueden estar en lugares distintos
  const SUBRUTA = { ventas: 'vtaTab', facturacion: 'factTab', clientes: 'cliSeleccionado', stock: 'stkTab', reportes: 'repTab', finanzas: 'finTab', config: 'cfgTab' };
  const SUBVALORES = {
    ventas: ['cotizador', 'confirmadas'], facturacion: ['comprobantes', 'remitos'], stock: ['inventario', 'movs'],
    reportes: ['ventas_mes', 'clientes', 'libro_iva', 'deudores', 'comisiones'], finanzas: ['movimientos', 'cheques'],
    config: ['empresa', 'usuarios', 'vendedores', 'registro'],
  };

  function anotarRuta() {
    if (!state.cargado) return;
    const sub = SUBRUTA[state.activeView] ? state[SUBRUTA[state.activeView]] : '';
    const h = '#' + [state.activeView, sub].filter(Boolean).map(encodeURIComponent).join('/');
    if (h === global.location.hash) return;
    global.history[global.location.hash ? 'pushState' : 'replaceState'](null, '', h);
  }

  function leerRuta() {
    const [view, sub] = global.location.hash.slice(1).split('/').map((x) => { try { return decodeURIComponent(x); } catch (e) { return ''; } });
    if (!VIEW_TITLES[view]) return;
    state.activeView = view;
    if (view === 'clientes') state.cliSeleccionado = sub || null;
    else if (SUBVALORES[view] && SUBVALORES[view].includes(sub)) state[SUBRUTA[view]] = sub;
  }

  const permitidasDelRol = () => ROL_VIEWS[state.user.rol || 'admin'] || ROL_VIEWS.deposito;

  function aplicarPermisosPorRol() {
    const rol = state.user.rol || 'admin';
    const permitidas = permitidasDelRol();
    document.querySelectorAll('#erp-nav .erp-nav-item').forEach((btn) => {
      btn.style.display = permitidas.includes(btn.dataset.view) ? '' : 'none';
    });
    document.querySelectorAll('[data-solo-admin]').forEach((el) => { el.style.display = rol === 'admin' ? '' : 'none'; });

    const btnNueva = document.getElementById('erp-btn-nueva-venta');
    if (btnNueva) btnNueva.style.display = (rol === 'deposito') ? 'none' : '';
    if (rol === 'deposito') {
      state.vtaTab = 'confirmadas';
      const tabs = document.getElementById('erp-ventas-tabs');
      if (tabs) tabs.style.display = 'none';
      const nav = document.querySelector('#erp-nav [data-view="ventas"] span');
      if (nav) nav.textContent = 'Ventas';
    }

    const nomEl = document.getElementById('erp-user-nombre');
    const rolEl = document.getElementById('erp-user-rol');
    if (nomEl) nomEl.textContent = state.user.nombre || state.user.usuario || 'Administrador';
    if (rolEl) rolEl.textContent = NOMBRE_ROL[rol] || rol;
  }

  function menuMovil(abrir) {
    document.getElementById('erp-sidebar')?.classList.toggle('open', abrir);
    document.getElementById('erp-velo')?.classList.toggle('open', abrir);
    document.getElementById('erp-menu-toggle')?.setAttribute('aria-expanded', String(abrir));
  }

  function cambiarVista(view, sub) {
    if (!permitidasDelRol().includes(view)) view = permitidasDelRol()[0];
    if (sub && SUBRUTA[view]) state[SUBRUTA[view]] = sub;
    const otra = view !== state.activeView;
    state.activeView = view;
    menuMovil(false);
    renderVistaActiva();
    if (otra) global.scrollTo(0, 0);
  }

  // Desde el menú: si quedó la configuración a medio cambiar, se pregunta
  async function irA(view, sub) {
    if (!await soltarConfig()) return;
    if (view === 'clientes' && !sub) state.cliSeleccionado = null;
    cambiarVista(view, sub);
  }

  async function soltarConfig() {
    if (state.cfgSucia && !await DJ.preguntar({
      titulo: 'Hay cambios sin guardar', texto: 'Lo que cambiaste en Configuración todavía no se guardó.', si: 'Salir sin guardar', no: 'Seguir editando',
    })) return false;
    state.cfgSucia = false;
    return true;
  }

  function actualizarContadoresSidebar() {
    const pedidosPend = (typeof global.cotLeerPedidos === 'function' ? global.cotLeerPedidos() : [])
      .filter((p) => p.estado === 'pendiente').length;
    const porEtiquetar = state.ventas.filter((v) => ['pendiente_armado', 'en_preparacion'].includes(v.estadoLogistico)).length;
    const stockBajo = state.variantes.filter((v) => {
      const s = state.stock[v.variantId];
      return s && s.minimo > 0 && s.actual <= s.minimo;
    }).length;
    const tareasAbiertas = state.tareas.filter((t) => t.estado !== 'completada').length;

    const setBadge = (id, n) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = n;
      el.style.display = n > 0 ? '' : 'none';
    };
    setBadge('nav-badge-ventas', state.user.rol === 'deposito' ? 0 : pedidosPend);
    setBadge('nav-badge-etiquetas', porEtiquetar);
    setBadge('nav-badge-stock', stockBajo);
    setBadge('nav-badge-tareas', tareasAbiertas);
  }

  function renderAll() {
    actualizarContadoresSidebar();
    renderVistaActiva();
  }

  const DIBUJAR = {
    resumen: () => renderResumen(),
    ventas: () => renderVentas(),
    etiquetas: () => renderEtiquetas(),
    facturacion: () => renderFacturacion(),
    clientes: () => renderClientes(),
    stock: () => renderStock(),
    tareas: () => renderTareas(),
    finanzas: () => renderFinanzas(),
    reportes: () => renderReportes(),
    config: () => renderConfig(),
  };

  function renderVistaActiva() {
    const view = state.activeView;
    document.querySelectorAll('#erp-nav .erp-nav-item').forEach((b) => {
      const activa = b.dataset.view === view;
      b.classList.toggle('active', activa);
      if (activa) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('.erp-view').forEach((sec) => sec.classList.toggle('active', sec.dataset.view === view));
    const titulo = view === 'ventas' && state.user.rol === 'deposito' ? 'Ventas' : (VIEW_TITLES[view] || 'Sistema');
    const titleEl = document.getElementById('erp-view-title');
    if (titleEl) titleEl.textContent = titulo;
    document.title = `${titulo} · Distrijam`;

    if (!state.cargado) {
      const root = document.getElementById(`erp-${view}-root`);
      if (!root) return;
      root.innerHTML = state.falloInicial
        ? `<div class="erp-empty"><strong>No se pudo abrir el sistema</strong>${esc(state.falloInicial)}<br><button type="button" class="erp-btn erp-btn--pri" id="erp-reintentar" style="margin-top:14px;">Reintentar</button></div>`
        : '<div class="erp-cargando" role="status">Cargando los datos…</div>';
      document.getElementById('erp-reintentar')?.addEventListener('click', () => { state.falloInicial = ''; renderVistaActiva(); cargarTodoErp(); });
      return;
    }
    state.pantallaVieja = false;
    if (DIBUJAR[view]) conFoco(DIBUJAR[view]);
    anotarRuta();
  }

  /* Redibujar no saca el cursor de donde estaba ni mueve las tablas corridas */
  function conFoco(dibujar) {
    const firma = (e) => {
      const id = e.id.startsWith('campo-') ? '' : e.id;
      return id || Object.keys(e.dataset).length ? `${e.tagName}|${id}|${e.className.replace(/\b(active|erp-btn--ocupado|erp-input--error)\b/g, '').trim()}|${JSON.stringify(e.dataset)}` : '';
    };
    const act = document.activeElement;
    const buscada = act && act.closest && act.closest('.erp-view.active') ? firma(act) : '';
    let pos = null;
    try { pos = act.selectionStart; } catch (e) {}
    const tablas = () => [...document.querySelectorAll('.erp-view.active .erp-table-wrap')];
    const corridas = tablas().map((e) => e.scrollLeft);
    dibujar();
    const vista = document.querySelector('.erp-view.active');
    if (vista) { nombrarCampos(vista); marcarPestanas(vista); }
    tablas().forEach((e, i) => { if (corridas[i]) e.scrollLeft = corridas[i]; });
    if (!buscada || act.isConnected) return;
    const nuevo = [...document.querySelectorAll('.erp-view.active input, .erp-view.active select, .erp-view.active button, .erp-view.active textarea')].find((e) => firma(e) === buscada);
    if (!nuevo) return;
    nuevo.focus({ preventScroll: true });
    if (pos != null) { try { nuevo.setSelectionRange(pos, pos); } catch (e) {} }
  }

  // Buscadores: esperan a que se termine de escribir antes de redibujar la lista
  function alBuscar(id, guardar) {
    const el = document.getElementById(id);
    if (!el) return;
    let t;
    el.addEventListener('input', () => {
      guardar(el.value);
      clearTimeout(t);
      t = setTimeout(renderVistaActiva, 160);
    });
  }

  /* Listas largas: de a 100, con el total siempre a la vista */
  const TANDA = 100;
  const tope = (k) => state.topes[k] || TANDA;
  const pieLista = (k, total) => (total > tope(k)
    ? `<div class="erp-mas"><span>Se muestran ${tope(k)} de ${total.toLocaleString('es-AR')}</span><button type="button" class="erp-btn" data-mas="${k}">Ver ${Math.min(TANDA, total - tope(k))} más</button></div>`
    : '');

  /* Los botones que guardan no se pueden tocar dos veces, y si algo falla se dice */
  function alTocar(btn, fn) {
    if (!btn) return;
    btn.addEventListener('click', async (e) => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('erp-btn--ocupado');
      try {
        await fn(e);
      } catch (err) {
        notify(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.classList.remove('erp-btn--ocupado');
      }
    });
  }

  // Lo mismo para listas desplegables y casillas: si no se guardó, vuelven a como estaban
  function alCambiar(el, fn) {
    if (!el) return;
    el.addEventListener('change', async (e) => {
      el.disabled = true;
      try {
        await fn(e);
      } catch (err) {
        notify(err.message, 'error');
        renderVistaActiva();
      } finally {
        el.disabled = false;
      }
    });
  }

  /* Cada campo con su nombre: los que tienen el texto al lado se enlazan solos */
  let nCampo = 0;
  function nombrarCampos(raiz) {
    raiz.querySelectorAll('.erp-field > label:not([for])').forEach((l) => {
      if (l.querySelector('input,select,textarea')) return;
      const campo = l.parentElement.querySelector('input,select,textarea');
      if (!campo) return;
      if (!campo.id) campo.id = 'campo-' + (++nCampo);
      l.htmlFor = campo.id;
    });
  }

  const marcarPestanas = (raiz) => raiz.querySelectorAll('.erp-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.classList.contains('active')));
  });

  /* ─────────────── Ventanas ─────────────── */
  const ventana = { sucia: false, foco: null };
  const hayVentana = () => document.body.classList.contains('erp-con-ventana');

  function abrirModal({ title, bodyHtml, footHtml, wide = false, onMount }) {
    const overlay = document.getElementById('erp-modal-overlay');
    const box = document.getElementById('erp-modal-box');
    const t = document.getElementById('erp-modal-title');
    const b = document.getElementById('erp-modal-body');
    const f = document.getElementById('erp-modal-foot');
    if (!overlay || !box || !t || !b || !f) return;

    box.classList.toggle('erp-modal--wide', Boolean(wide));
    t.textContent = title || '';
    b.innerHTML = bodyHtml || '';
    f.innerHTML = footHtml || '<button type="button" class="erp-btn" id="erp-m-cerrar">Cerrar</button>';
    if (!overlay.classList.contains('open')) ventana.foco = document.activeElement;
    overlay.classList.add('open');
    overlay.scrollTop = 0;
    document.body.classList.add('erp-con-ventana');

    f.querySelector('#erp-m-cerrar')?.addEventListener('click', pedirCerrarModal);
    nombrarCampos(b);
    if (typeof onMount === 'function') onMount(b, f);
    ventana.sucia = false;
    // En el celular no se abre el teclado solo
    const primero = global.matchMedia('(hover: hover)').matches
      && [...b.querySelectorAll('input,select,textarea')].find((x) => !x.readOnly && !x.disabled && !['checkbox', 'date', 'file', 'hidden'].includes(x.type) && x.offsetParent);
    (primero || document.getElementById('erp-modal-close')).focus({ preventScroll: true });
  }

  function cerrarModal() {
    const overlay = document.getElementById('erp-modal-overlay');
    if (!overlay || !overlay.classList.contains('open')) return;
    overlay.classList.remove('open');
    document.body.classList.remove('erp-con-ventana');
    ventana.sucia = false;
    if (ventana.foco && ventana.foco.isConnected) ventana.foco.focus({ preventScroll: true });
    if (state.pantallaVieja) refrescarPantalla();
  }

  // Cancelar, la cruz, Escape o tocar afuera: con datos cargados se pregunta antes
  async function pedirCerrarModal() {
    if (ventana.sucia && !await DJ.preguntar({
      titulo: 'Hay datos sin guardar', texto: 'Si cerrás ahora, se pierde lo que cargaste.', si: 'Cerrar sin guardar', no: 'Seguir cargando',
    })) return false;
    cerrarModal();
    return true;
  }

  function initVentanas() {
    const overlay = document.getElementById('erp-modal-overlay');
    const caja = document.getElementById('erp-modal-box');
    if (!overlay || !caja) return;
    const marcar = (e) => { if (!e.target.closest('[data-no-marca]')) ventana.sucia = true; };
    caja.addEventListener('input', marcar);
    caja.addEventListener('change', marcar);
    caja.addEventListener('click', (e) => { if (e.target.closest('.erp-ac-opt, .nv-del')) ventana.sucia = true; });
    document.getElementById('erp-modal-close')?.addEventListener('click', pedirCerrarModal);
    let tocoAfuera = false; // arrastrar una selección hasta afuera no cierra
    overlay.addEventListener('pointerdown', (e) => { tocoAfuera = e.target === overlay; });
    overlay.addEventListener('click', (e) => { if (e.target === overlay && tocoAfuera) pedirCerrarModal(); });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (overlay.classList.contains('open')) pedirCerrarModal();
        else menuMovil(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const abierta = document.querySelector('.erp-modal-overlay.open .erp-modal, .cot-modal-overlay.open .cot-modal');
      if (!abierta) return;
      const f = [...abierta.querySelectorAll('a[href],button,input,select,textarea,summary')].filter((x) => !x.disabled && x.offsetParent);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i < 0 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    });

    global.addEventListener('beforeunload', (e) => {
      if ((overlay.classList.contains('open') && ventana.sucia) || state.cfgSucia) { e.preventDefault(); e.returnValue = ''; }
    });
    // «Atrás» con una ventana abierta la cierra, no cambia de pantalla
    global.addEventListener('popstate', () => {
      if (overlay.classList.contains('open')) {
        anotarRuta();
        pedirCerrarModal();
        return;
      }
      if (document.querySelector('.cot-modal-overlay.open')) {
        anotarRuta();
        global.cotCerrar();
        return;
      }
      leerRuta();
      cambiarVista(state.activeView);
    });
  }

  const cuantos = (n, uno, varios) => `${n.toLocaleString('es-AR')} ${n === 1 ? uno : varios}`;

  /* ─────────────── VISTA 1: RESUMEN ─────────────── */
  function renderResumen() {
    const root = document.getElementById('erp-resumen-root');
    if (!root) return;

    const mesActual = hoyISO().slice(0, 7);
    const ventasMes = state.ventas.filter((v) => v.estadoLogistico !== 'anulado' && String(v.fecha || '').startsWith(mesActual));
    const totalVentasMes = ventasMes.reduce((s, v) => s + (Number(v.total) || 0), 0);
    const totalPorCobrar = Object.values(state.ctacte.saldos || {}).reduce((s, x) => s + Math.max(0, Number(x.saldo) || 0), 0);
    const deudoresCount = Object.values(state.ctacte.saldos || {}).filter((x) => (Number(x.saldo) || 0) > 1).length;
    const porArmar = state.ventas.filter((v) => ['pendiente_armado', 'en_preparacion'].includes(v.estadoLogistico));
    const stockCritico = state.variantes.filter((v) => {
      const s = state.stock[v.variantId];
      return s && s.minimo > 0 && s.actual <= s.minimo;
    });
    const tareasPend = state.tareas.filter((t) => t.estado !== 'completada');
    const esDeposito = state.user.rol === 'deposito';
    const pedidosWeb = esDeposito ? [] : (typeof global.cotLeerPedidos === 'function' ? global.cotLeerPedidos() : [])
      .filter((p) => p.estado !== 'enviado').sort((a, b) => (b.fecha || 0) - (a.fecha || 0)).slice(0, 5);

    const esAdmin = state.user.rol === 'admin';
    const saldoCajaTotal = esAdmin
      ? Object.values(state.finanzas.saldos || {}).reduce((s, n) => s + (Number(n) || 0), 0)
      : 0;

    root.innerHTML = `
      <div class="erp-kpi-grid">
        <div class="erp-kpi erp-kpi--accent">
          <div class="erp-kpi-lbl">Ventas del mes</div>
          <div class="erp-kpi-val">${esDeposito ? ventasMes.length : money(totalVentasMes)}</div>
          <div class="erp-kpi-meta">${esDeposito ? 'Confirmadas este mes' : cuantos(ventasMes.length, 'venta confirmada', 'ventas confirmadas')}</div>
        </div>
        <div class="erp-kpi">
          <div class="erp-kpi-lbl">${state.user.rol === 'deposito' ? 'Pedidos por preparar' : 'Por cobrar en cuenta corriente'}</div>
          <div class="erp-kpi-val">${state.user.rol === 'deposito' ? porArmar.length : money(totalPorCobrar)}</div>
          <div class="erp-kpi-meta">${state.user.rol === 'deposito' ? 'Pendientes de armado/empaque' : cuantos(deudoresCount, 'cliente con saldo', 'clientes con saldo')}</div>
        </div>
        <div class="erp-kpi ${stockCritico.length ? 'erp-kpi--warn' : 'erp-kpi--ok'}">
          <div class="erp-kpi-lbl">Artículos con stock bajo</div>
          <div class="erp-kpi-val">${stockCritico.length}</div>
          <div class="erp-kpi-meta">de ${state.variantes.length.toLocaleString('es-AR')} artículos</div>
        </div>
        <div class="erp-kpi">
          <div class="erp-kpi-lbl">${esAdmin ? 'Caja y bancos' : 'Tareas Abiertas'}</div>
          <div class="erp-kpi-val">${esAdmin ? money(saldoCajaTotal) : tareasPend.length}</div>
          <div class="erp-kpi-meta">${esAdmin ? cuantos(tareasPend.length, 'tarea abierta', 'tareas abiertas') : 'Pendientes o en curso'}</div>
        </div>
      </div>

      <div class="erp-grid-2 erp-grid-2--ancho">
        <div class="erp-panel">
          <div class="erp-panel-head">
            <div>
              <h2>Despacho y Pedidos en Curso</h2>
              <p class="erp-panel-sub">Ventas listas para preparar, etiquetar o entregar.</p>
            </div>
            <button type="button" class="erp-btn erp-btn--sm" data-goto="etiquetas">Ir a Etiquetas</button>
          </div>
          ${porArmar.length === 0
            ? `<div class="erp-empty"><strong>Sin pendientes de despacho</strong>No hay ventas esperando armado en depósito.</div>`
            : `<div class="erp-table-wrap"><table class="erp-table">
                <thead><tr><th>Venta</th><th>Cliente</th><th>Estado</th><th></th></tr></thead>
                <tbody>
                  ${porArmar.slice(0, 6).map((v) => {
                    const st = ESTADOS_LOGISTICOS[v.estadoLogistico] || ESTADOS_LOGISTICOS.pendiente_armado;
                    return `<tr>
                      <td class="erp-mono"><strong>${esc(v.numero)}</strong></td>
                      <td>${esc(v.clienteNombre)}<br><small style="color:var(--erp-ink-muted);">${cuantos(v.bultos || 1, 'bulto', 'bultos')} · ${esc(v.transporte || 'Retira / Propio')}</small></td>
                      <td><span class="erp-badge erp-badge--${st.cls}">${st.label}</span></td>
                      <td class="num"><button type="button" class="erp-btn erp-btn--sm erp-go-etq" data-id="${esc(v.id)}">Etiquetas</button></td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table></div>`}
        </div>

        ${esDeposito ? '' : `<div class="erp-panel">
          <div class="erp-panel-head">
            <div>
              <h2>Pedidos web sin responder</h2>
              <p class="erp-panel-sub">Solicitudes recibidas desde el catálogo online.</p>
            </div>
            <button type="button" class="erp-btn erp-btn--sm" data-goto="ventas" data-sub="cotizador">Ver todos</button>
          </div>
          ${pedidosWeb.length === 0
            ? `<div class="erp-empty"><strong>Sin cotizaciones pendientes</strong>Todos los pedidos web fueron procesados.</div>`
            : `<div class="erp-table-wrap"><table class="erp-table">
                <thead><tr><th>Ref.</th><th>Cliente</th><th>Ítems</th><th></th></tr></thead>
                <tbody>
                  ${pedidosWeb.map((p) => `<tr>
                    <td class="erp-mono">${esc(p.ref)}</td>
                    <td>${esc(p.cliente?.nombre || 'Sin nombre')}<br><small style="color:var(--erp-ink-muted);">${fmtFechaHora(p.fecha)}</small></td>
                    <td class="num">${(p.items || []).length}</td>
                    <td class="num"><button type="button" class="erp-btn erp-btn--sm erp-open-cot" data-ref="${esc(p.ref)}">Cotizar</button></td>
                  </tr>`).join('')}
                </tbody>
              </table></div>`}
        </div>`}
      </div>

      <div class="erp-grid-2">
        <div class="erp-panel">
          <div class="erp-panel-head">
            <div>
              <h2>Reposición de Stock</h2>
              <p class="erp-panel-sub">Artículos por debajo o en el límite del stock mínimo.</p>
            </div>
            <button type="button" class="erp-btn erp-btn--sm" data-goto="stock">Ver Inventario</button>
          </div>
          ${stockCritico.length === 0
            ? `<div class="erp-empty"><strong>Stock saludable</strong>Ningún artículo con mínimo cargado está por debajo.</div>`
            : `<div class="erp-table-wrap"><table class="erp-table">
                <thead><tr><th>Código</th><th>Artículo</th><th class="num">Actual</th><th class="num">Mínimo</th></tr></thead>
                <tbody>
                  ${stockCritico.slice(0, 6).map((v) => {
                    const s = state.stock[v.variantId];
                    return `<tr>
                      <td class="erp-mono">${esc(v.variantId)}</td>
                      <td>${esc(v.nombre)} <small style="color:var(--erp-ink-muted);">${esc(v.medida)}</small></td>
                      <td class="num"><span class="erp-badge erp-badge--danger">${fmtCant(s.actual)}</span></td>
                      <td class="num">${fmtCant(s.minimo)}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table></div>`}
        </div>

        <div class="erp-panel">
          <div class="erp-panel-head">
            <div>
              <h2>Tareas Activas</h2>
              <p class="erp-panel-sub">Pendientes para hoy y seguimiento por sector.</p>
            </div>
            <button type="button" class="erp-btn erp-btn--sm" data-goto="tareas">Ir a Tareas</button>
          </div>
          ${tareasPend.length === 0
            ? `<div class="erp-empty"><strong>Todo al día</strong>No hay tareas pendientes en el tablero.</div>`
            : `<div class="erp-table-wrap"><table class="erp-table">
                <thead><tr><th>Tarea</th><th>Sector</th><th>Prioridad</th></tr></thead>
                <tbody>
                  ${tareasPend.slice(0, 6).map((t) => `<tr>
                    <td><strong>${esc(t.titulo)}</strong></td>
                    <td>${esc(SECTORES[t.asignadoRol || t.categoria] || t.categoria || 'General')}</td>
                    <td><span class="erp-badge erp-badge--${t.prioridad === 'alta' ? 'danger' : (t.prioridad === 'media' ? 'warn' : 'info')}">${esc(PRIORIDADES[t.prioridad] || t.prioridad)}</span></td>
                  </tr>`).join('')}
                </tbody>
              </table></div>`}
        </div>
      </div>`;

    root.querySelectorAll('[data-goto]').forEach((b) => {
      b.addEventListener('click', () => cambiarVista(b.dataset.goto, b.dataset.sub));
    });
    root.querySelectorAll('.erp-go-etq').forEach((b) => {
      b.addEventListener('click', () => abrirEtiquetasDeVenta(b.dataset.id));
    });
    root.querySelectorAll('.erp-open-cot').forEach((b) => {
      b.addEventListener('click', () => {
        cambiarVista('ventas', 'cotizador');
        if (typeof global.cotAbrir === 'function') global.cotAbrir(b.dataset.ref);
      });
    });
  }

  /* ─────────────── VISTA 2: VENTAS Y COTIZADOR ─────────────── */
  function setVentasSubtab(tab) {
    state.vtaTab = tab;
    renderVistaActiva();
  }

  function renderVentas() {
    const root = document.getElementById('erp-ventas-root');
    if (!root) return;
    document.querySelectorAll('#erp-ventas-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.vtab === state.vtaTab));
    document.getElementById('erp-vtab-cotizador').style.display = state.vtaTab === 'cotizador' ? '' : 'none';
    document.getElementById('erp-vtab-confirmadas').style.display = state.vtaTab === 'confirmadas' ? '' : 'none';
    if (state.vtaTab !== 'confirmadas') return;

    const lista = state.ventas.filter((v) => (state.ventaEstadoFiltro === 'todos' || v.estadoLogistico === state.ventaEstadoFiltro)
      && coincideBusqueda([v.numero, v.clienteNombre, v.clienteCuit, v.clienteCodigo, v.transporte, v.pedidoRef], state.ventaSearch));

    const esAdmin = state.user.rol === 'admin';
    const esDeposito = state.user.rol === 'deposito';

    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Ventas Confirmadas</h2>
            <p class="erp-panel-sub">Historial operativo con descuento de stock, logística, facturación y cobros.</p>
          </div>
          ${esDeposito ? '' : '<button type="button" class="erp-btn erp-btn--pri" id="erp-vta-new-btn">+ Nueva Venta Directa</button>'}
        </div>

        <div class="erp-toolbar">
          <input type="search" class="erp-input" id="erp-vta-search" value="${esc(state.ventaSearch)}" placeholder="N° de venta, cliente, CUIT o transporte" aria-label="Buscar ventas" />
          <select class="erp-select" id="erp-vta-estado" aria-label="Estado de la entrega">
            <option value="todos"${state.ventaEstadoFiltro === 'todos' ? ' selected' : ''}>Todos los estados</option>
            ${Object.entries(ESTADOS_LOGISTICOS).map(([k, v]) => `<option value="${k}"${state.ventaEstadoFiltro === k ? ' selected' : ''}>${v.label}</option>`).join('')}
          </select>
        </div>

        ${lista.length === 0
          ? `<div class="erp-empty"><strong>No hay ventas registradas con ese filtro</strong>Confirmá una cotización web o creá una nueva venta directa.</div>`
          : `<div class="erp-table-wrap"><table class="erp-table">
              <thead>
                <tr>
                  <th>N° Venta</th>
                  <th>Fecha</th>
                  <th>Cliente</th>
                  <th>Condición</th>
                  <th>Pago</th>
                  <th>Logística</th>
                  <th class="num">Bultos</th>
                  ${esDeposito ? '' : '<th class="num">Total</th>'}
                  <th class="num">Acciones</th>
                </tr>
              </thead>
              <tbody>
                ${lista.slice(0, tope('ventas')).map((v) => {
                  const pagoCls = v.estadoPago === 'pagado' ? 'ok' : (v.estadoPago === 'parcial' ? 'info' : (v.estadoPago === 'anulado' ? 'danger' : 'warn'));
                  return `<tr>
                    <td class="erp-mono"><button type="button" class="erp-link erp-vta-ver" data-id="${esc(v.id)}" title="Ver el detalle de la venta">${esc(v.numero)}</button>${v.pedidoRef ? `<div class="erp-sub">Ped. ${esc(v.pedidoRef)}</div>` : ''}</td>
                    <td>${fmtFecha(v.fecha)}</td>
                    <td class="erp-cli"><strong>${esc(v.clienteNombre)}</strong><div class="erp-sub erp-nb">${esc(v.clienteCuit || '')}</div></td>
                    <td>${v.condicionVenta === 'contado' ? 'Contado' : 'Cuenta corriente'}</td>
                    <td><span class="erp-badge erp-badge--${pagoCls}">${esc(ESTADOS_PAGO[v.estadoPago] || 'Pendiente')}</span></td>
                    <td>
                      <select class="erp-select erp-select--sm erp-vta-log-sel" data-id="${esc(v.id)}" aria-label="Entrega de ${esc(v.numero)}" ${v.estadoLogistico === 'anulado' ? 'disabled' : ''}>
                        ${Object.entries(ESTADOS_LOGISTICOS).map(([k, info]) => {
                          if (k === 'anulado' && !esAdmin && v.estadoLogistico !== 'anulado') return '';
                          return `<option value="${k}"${v.estadoLogistico === k ? ' selected' : ''}>${info.label}</option>`;
                        }).join('')}
                      </select>
                    </td>
                    <td class="num">${v.bultos || 1}</td>
                    ${esDeposito ? '' : `<td class="num"><strong>${money(v.total)}</strong></td>`}
                    <td class="num erp-acciones">${v.estadoLogistico === 'anulado' ? '<span class="erp-sub">Anulada</span>' : `
                      <button type="button" class="erp-btn erp-btn--sm erp-vta-etq" data-id="${esc(v.id)}" title="Imprimir etiquetas de cajas">Etiquetas</button>
                      <button type="button" class="erp-btn erp-btn--sm erp-vta-rem" data-id="${esc(v.id)}" title="Emitir o imprimir el remito interno">Remito</button>
                      ${esDeposito ? '' : (indices().facturaDeVenta.has(v.id) ? `<span class="erp-sub">Fact. ${esc(indices().facturaDeVenta.get(v.id).numero)}</span>` : `<button type="button" class="erp-btn erp-btn--sm erp-vta-fac" data-id="${esc(v.id)}" title="Emitir o registrar factura">Facturar</button>`)}`}
                    </td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table></div>${pieLista('ventas', lista.length)}`}
      </div>`;

    const btnNew = document.getElementById('erp-vta-new-btn');
    if (btnNew) btnNew.addEventListener('click', () => abrirModalVenta());
    alBuscar('erp-vta-search', (v) => { state.ventaSearch = v; });
    const eSel = document.getElementById('erp-vta-estado');
    if (eSel) eSel.addEventListener('change', () => { state.ventaEstadoFiltro = eSel.value; renderVistaActiva(); });

    root.querySelectorAll('.erp-vta-log-sel').forEach((sel) => alCambiar(sel, async () => {
      const v = state.ventas.find((x) => x.id === sel.dataset.id);
      if (!v) return;
      let motivo = '';
      if (sel.value === 'anulado') {
        const r = await preguntarAnularVenta(v);
        if (!r) { sel.value = v.estadoLogistico; return; }
        motivo = r.texto;
      }
      if (state.modoLocal) {
        v.estadoLogistico = sel.value;
        guardarLocal();
        renderAll();
      } else {
        await apiPost('venta_actualizar', { id: v.id, estadoLogistico: sel.value, motivo });
        await cargarTodoErp();
      }
      notify(motivo ? `Venta ${v.numero} anulada` : `${v.numero}: ${ESTADOS_LOGISTICOS[sel.value].label.toLowerCase()}`, 'success');
    }));
    root.querySelectorAll('.erp-vta-ver').forEach((b) => b.addEventListener('click', () => abrirDetalleVenta(b.dataset.id)));

    root.querySelectorAll('.erp-vta-etq').forEach((b) => {
      b.addEventListener('click', () => abrirEtiquetasDeVenta(b.dataset.id));
    });
    root.querySelectorAll('.erp-vta-rem').forEach((b) => {
      b.addEventListener('click', () => emitirOImprimirRemitoDeVenta(b.dataset.id));
    });
    root.querySelectorAll('.erp-vta-fac').forEach((b) => {
      b.addEventListener('click', () => {
        const v = state.ventas.find((x) => x.id === b.dataset.id);
        if (v) abrirModalComprobante({ venta: v, tipoInicial: 'factura_a' });
      });
    });
  }

  const ESTADOS_PAGO = { pagado: 'Pagado', parcial: 'Pago parcial', pendiente: 'Pendiente', anulado: 'Anulado' };

  const preguntarAnularVenta = (v) => DJ.preguntar({
    titulo: `Anular la venta ${v.numero}`,
    texto: `${v.clienteNombre} · ${money(v.total)}. La mercadería vuelve al stock y se quita ${v.condicionVenta === 'contado' ? 'el cobro de la caja' : 'el cargo de la cuenta corriente'}. No se puede deshacer.`,
    si: 'Anular venta', campo: 'Motivo', obligatorio: true,
  });

  // Todo lo de una venta en un solo lugar: artículos, importes, papeles y quién la hizo
  function abrirDetalleVenta(id) {
    const v = state.ventas.find((x) => x.id === id);
    if (!v) return;
    const conImportes = state.user.rol !== 'deposito';
    const st = ESTADOS_LOGISTICOS[v.estadoLogistico] || ESTADOS_LOGISTICOS.pendiente_armado;
    const papeles = state.comprobantes.filter((c) => c.ventaId === v.id);
    const dato = (t, d) => (d ? `<div><dt>${t}</dt><dd>${d}</dd></div>` : '');
    abrirModal({
      title: `Venta ${v.numero}`,
      wide: true,
      bodyHtml: `
        <dl class="erp-datos">
          ${dato('Cliente', `${esc(v.clienteNombre)}<div class="erp-sub">${esc(v.clienteCuit || '')}</div>`)}
          ${dato('Fecha', `${fmtFechaHora(v.fecha)}${v.creadoPor ? `<div class="erp-sub">Cargada por ${esc(v.creadoPor)}</div>` : ''}`)}
          ${dato('Entrega', `<span class="erp-badge erp-badge--${st.cls}">${st.label}</span>`)}
          ${dato('Pago', `${v.condicionVenta === 'contado' ? 'Contado' : 'Cuenta corriente'} · ${esc(ESTADOS_PAGO[v.estadoPago] || 'Pendiente')}`)}
          ${dato('Vendedor', esc(v.vendedor || ''))}
          ${dato('Envío', esc([v.transporte, v.direccionEntrega, v.localidadEntrega, v.provinciaEntrega].filter(Boolean).join(' · ')))}
          ${dato('Pedido web', esc(v.pedidoRef || ''))}
          ${dato('Bultos', String(v.bultos || 1))}
        </dl>
        ${v.motivoAnulacion ? `<div class="erp-cli-strip erp-cli-strip--deuda"><span>Anulada por ${esc(v.anuladoPor || '')} el ${fmtFechaHora(v.fechaAnulacion)}: <strong>${esc(v.motivoAnulacion)}</strong></span></div>` : ''}
        <div class="erp-table-wrap"><table class="erp-table">
          <thead><tr><th>Código</th><th>Artículo</th><th class="num">Cant.</th>${conImportes ? '<th class="num">Precio</th><th class="num">Subtotal</th>' : ''}</tr></thead>
          <tbody>${(v.items || []).map((it) => `<tr>
            <td class="erp-mono">${esc(it.variantId)}</td>
            <td>${esc(it.nombre)}<div class="erp-sub">${esc([it.medida, it.presentacion].filter(Boolean).join(' · '))}</div></td>
            <td class="num">${fmtCant(it.qty)}</td>
            ${conImportes ? `<td class="num">${money(it.precio)}</td><td class="num"><strong>${money(it.qty * it.precio)}</strong></td>` : ''}
          </tr>`).join('')}</tbody>
        </table></div>
        ${conImportes ? `<div class="erp-totales">
          <span>Subtotal ${money(v.subtotal)}</span>
          ${Number(v.descuentoMonto) > 0 ? `<span>Bonificación ${String(v.descuentoPct).replace('.', ',')}%: ${money(-v.descuentoMonto)}</span>` : ''}
          <span>IVA ${money(v.ivaMonto)}</span>
          ${Number(v.percepcionMonto) > 0 ? `<span>Percepción IIBB ${money(v.percepcionMonto)}</span>` : ''}
          <strong>Total ${money(v.total)}</strong>
        </div>` : ''}
        ${papeles.length ? `<h3 class="erp-subtit">Comprobantes de esta venta</h3><ul class="erp-papeles">${papeles.map((c) => `<li><span>${esc(TIPOS_COMPROBANTE[c.tipo] || c.tipo)} <span class="erp-mono">${esc(c.numero)}</span> · ${fmtFecha(c.fechaEmision)}${c.anulado ? ' · Anulado' : ''}</span>${conImportes || c.tipo === 'remito_r' ? `<button type="button" class="erp-btn erp-btn--sm" data-imprimir="${esc(c.id)}">Imprimir</button>` : ''}</li>`).join('')}</ul>` : ''}`,
      onMount: (body) => body.querySelectorAll('[data-imprimir]').forEach((b) => b.addEventListener('click', () => {
        const c = indices().comp.get(b.dataset.imprimir);
        if (c && global.ErpPrint) global.ErpPrint.imprimirComprobante(c, state.config, c.tipo === 'remito_r' ? { valorizado: false } : undefined);
      })),
    });
  }

  // Remito interno: se numera una sola vez por venta y después se reimprime el mismo
  async function emitirOImprimirRemitoDeVenta(ventaId) {
    const v = state.ventas.find((x) => x.id === ventaId);
    if (!v || !global.ErpPrint) return;
    const cli = state.clientes[v.clienteClave] || {};
    let comp = null;
    if (!state.modoLocal) {
      try {
        const r = await apiPost('remito_emitir', { ventaId });
        comp = r.comprobante;
        if (!r.existente) {
          notify(`Remito ${comp.numero} emitido`, 'success');
          await cargarTodoErp();
        }
      } catch (err) {
        notify(err.message, 'error');
        return;
      }
    } else {
      comp = {
        tipo: 'remito_r',
        numero: `REM-${state.config.puntoVenta || '0001'}-${(v.numero || '').replace(/\D/g, '')}`,
        fechaEmision: String(v.fecha || '').slice(0, 10),
        ventaNumero: v.numero,
        clienteNombre: v.clienteNombre,
        clienteCuit: v.clienteCuit,
        clienteCondicion: cli.condicion || '',
        clienteDireccion: [v.direccionEntrega || cli.direccion, v.localidadEntrega || cli.localidad, v.provinciaEntrega || cli.provincia].filter(Boolean).join(' · '),
        clienteTelefono: v.clienteTelefono || cli.telefono || '',
        vendedor: v.vendedor || '',
        transporte: v.transporte || '',
        bultos: v.bultos || 1,
        items: v.items || [],
        observaciones: v.notasDespacho || '',
      };
    }
    ErpPrint.imprimirComprobante(comp, state.config, { valorizado: false });
  }

  function abrirModalVenta(pedido = null, cliDatos = null) {
    const draft = {
      pedidoRef: pedido ? pedido.ref : '',
      clienteClave: cliDatos ? soloDigitos(cliDatos.cuit) : '',
      clienteNombre: (cliDatos && cliDatos.nombre) || (pedido && pedido.cliente?.nombre) || '',
      clienteCuit: (cliDatos && cliDatos.cuit) || (pedido && pedido.cliente?.cuil) || '',
      clienteTelefono: (pedido && pedido.cliente?.telefono) || '',
      transporte: '',
      direccionEntrega: (cliDatos && cliDatos.direccion) || '',
      localidadEntrega: (cliDatos && cliDatos.localidad) || '',
      provinciaEntrega: (cliDatos && cliDatos.provincia) || '',
      descuentoPct: pedido ? (Number(pedido.descuento) || 0) : 0,
      ivaPct: Number(state.config.ivaPct ?? 21),
      percepcionPct: 0,
      percepcionJurisdiccion: '',
      reglaMotivo: '',
      condicionVenta: 'ctacte',
      cuentaCobro: 'efectivo',
      vendedorId: '',
      bultos: 1,
      crearTareaDeposito: true,
      items: pedido ? (pedido.items || []).map((it) => ({
        variantId: it.variantId,
        nombre: it.nombre,
        medida: it.medida,
        presentacion: it.presentacion,
        descripcion: it.descripcion || (state.variantesMap[it.variantId] || {}).descripcion || '',
        qty: leerCant(it.qty) || 1,
        precio: Number(it.precio) || 0,
      })) : [],
    };

    if (draft.clienteClave && state.clientes[draft.clienteClave]) {
      const c = state.clientes[draft.clienteClave];
      draft.transporte = c.transporte || '';
      draft.direccionEntrega = c.direccionEntrega || c.direccion || draft.direccionEntrega;
      draft.localidadEntrega = c.localidad || draft.localidadEntrega;
      draft.provinciaEntrega = c.provincia || draft.provinciaEntrega;
      if (!pedido && Number(c.descuentoHabitual) > 0) draft.descuentoPct = Number(c.descuentoHabitual);
      const vend = vendedorDeCliente(c);
      if (vend && Number(vend.codigo) > 0) draft.vendedorId = vend.codigo;
    }
    {
      const reg = reglasComerciales(state.clientes[draft.clienteClave], draft.provinciaEntrega);
      if (reg.descuentoPct > 0) draft.descuentoPct = reg.descuentoPct;
      draft.percepcionPct = reg.percepcionPct;
      draft.percepcionJurisdiccion = reg.percepcionJurisdiccion;
      draft.reglaMotivo = reg.motivo;
    }

    const calcTotales = () => {
      const sub = draft.items.reduce((s, it) => s + (Number(it.precio) || 0) * (Number(it.qty) || 0), 0);
      const desc = sub * ((Number(draft.descuentoPct) || 0) / 100);
      const neto = sub - desc;
      const iva = neto * ((Number(draft.ivaPct) || 0) / 100);
      const perc = r2(r2(neto) * ((Number(draft.percepcionPct) || 0) / 100));
      const total = neto + iva + perc;
      return { sub, desc, neto, iva, perc, total };
    };

    abrirModal({
      title: pedido ? `Confirmar Venta · Pedido ${pedido.ref}` : 'Nueva Venta',
      wide: true,
      bodyHtml: `
        <div class="erp-field-row">
          <div class="erp-field erp-ac-wrap">
            <label for="nv-cli-search">Buscar cliente</label>
            <input type="text" class="erp-input" id="nv-cli-search" placeholder="Nombre, código o CUIT" autocomplete="off" data-no-marca />
            <div class="erp-ac-list" id="nv-cli-ac" style="display:none;"></div>
          </div>
          <div class="erp-field">
            <label for="nv-condicion">Condición de Venta</label>
            <select class="erp-select" id="nv-condicion">
              <option value="ctacte">Cuenta Corriente (genera saldo pendiente)</option>
              <option value="contado">Contado (cobra y emite Recibo X ahora)</option>
            </select>
          </div>
        </div>

        <div id="nv-cli-info" class="erp-cli-strip" style="display:none;"></div>
        <div id="nv-alerta-credito" style="display:none; margin-bottom:12px; padding:10px 12px; border-radius:8px; background:var(--erp-warn-soft); color:var(--erp-warn); font-size:0.82rem; font-weight:600;"></div>

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="nv-cli-nombre">Razón Social / Cliente *</label>
            <input type="text" class="erp-input" id="nv-cli-nombre" value="${esc(draft.clienteNombre)}" required />
          </div>
          <div class="erp-field">
            <label for="nv-cli-cuit">CUIT / CUIL *</label>
            <input type="text" class="erp-input" id="nv-cli-cuit" value="${esc(draft.clienteCuit)}" placeholder="XX-XXXXXXXX-X" />
          </div>
          <div class="erp-field">
            <label for="nv-cli-tel">Teléfono</label>
            <input type="text" class="erp-input" id="nv-cli-tel" value="${esc(draft.clienteTelefono)}" />
          </div>
        </div>

        <div class="erp-field-row">
          <div class="erp-field">
            <label for="nv-vend">Vendedor</label>
            <select class="erp-select" id="nv-vend">${opcionesVendedor(draft.vendedorId)}</select>
          </div>
          <div class="erp-field"></div>
        </div>

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="nv-transporte">Transporte / Expreso</label>
            <input type="text" class="erp-input" id="nv-transporte" value="${esc(draft.transporte)}" placeholder="Ej: Vía Cargo, Cruz del Sur..." />
          </div>
          <div class="erp-field">
            <label for="nv-dir">Dirección de Entrega</label>
            <input type="text" class="erp-input" id="nv-dir" value="${esc(draft.direccionEntrega)}" />
          </div>
          <div class="erp-field">
            <label for="nv-loc">Localidad / Provincia</label>
            <input type="text" class="erp-input" id="nv-loc" value="${esc([draft.localidadEntrega, draft.provinciaEntrega].filter(Boolean).join(', '))}" />
          </div>
        </div>

        <div class="erp-field erp-ac-wrap">
          <label for="nv-prod-search">Agregar artículo</label>
          <input type="text" class="erp-input" id="nv-prod-search" placeholder="Código, descripción o medida (Enter agrega el primero)" autocomplete="off" data-no-marca />
          <div class="erp-ac-list" id="nv-prod-ac" style="display:none;"></div>
        </div>

        <div class="erp-table-wrap" style="margin-bottom:14px;">
          <table class="erp-table">
            <thead>
              <tr><th>Código</th><th>Artículo</th><th class="num">Stock</th><th class="num">Cant.</th><th class="num">Precio Unit.</th><th class="num">Subtotal</th><th></th></tr>
            </thead>
            <tbody id="nv-items-body"></tbody>
          </table>
        </div>

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="nv-desc">Bonificación (%)</label>
            <input type="number" step="0.5" min="0" max="100" class="erp-input" id="nv-desc" value="${draft.descuentoPct}" />
          </div>
          <div class="erp-field">
            <label for="nv-iva">IVA (%)</label>
            <input type="number" step="0.5" min="0" max="50" class="erp-input" id="nv-iva" value="${draft.ivaPct}" />
          </div>
          <div class="erp-field">
            <label for="nv-bultos">Bultos / Cajas estimadas</label>
            <input type="number" min="1" class="erp-input" id="nv-bultos" value="${draft.bultos}" />
          </div>
        </div>
        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="nv-perc">Percepción IIBB (%)</label>
            <input type="number" step="0.01" min="0" max="20" class="erp-input" id="nv-perc" value="${draft.percepcionPct}" />
          </div>
          <div class="erp-field">
            <label for="nv-perc-jur">Jurisdicción percepción</label>
            <input type="text" class="erp-input" id="nv-perc-jur" value="${esc(draft.percepcionJurisdiccion)}" placeholder="Ej: Misiones" />
          </div>
          <div class="erp-field">
            <label>Política aplicada</label>
            <div id="nv-regla" style="font-size:0.78rem; color:var(--erp-ink-muted); padding-top:6px;">${esc(draft.reglaMotivo)}</div>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; padding:12px 14px; background:var(--erp-surface-2); border:1px solid var(--erp-border); border-radius:8px;">
          <div style="display:flex; flex-direction:column; gap:6px;">
            <label style="display:flex; align-items:center; gap:7px; font-size:0.82rem; font-weight:600;">
              <input type="checkbox" id="nv-crear-tarea" checked /> Crear tarea automática de armado para Depósito
            </label>
            <div id="nv-cuenta-wrap" style="display:none;">
              <label for="nv-cuenta" class="erp-inline-lbl">Se cobra en</label>
              <select class="erp-select" id="nv-cuenta" style="height:30px;">
                <option value="efectivo">Efectivo / Caja</option>
                <option value="banco">Banco / Transferencia</option>
                <option value="mercadopago">Mercado Pago</option>
              </select>
            </div>
          </div>
          <div id="nv-totales-box" class="erp-num" style="text-align:right; font-size:0.86rem;"></div>
        </div>`,
      footHtml: `
        <button type="button" class="erp-btn" id="nv-cancel">Cancelar</button>
        <button type="button" class="erp-btn erp-btn--pri" id="nv-confirm">Confirmar Venta</button>`,
      onMount: (body, foot) => {
        const renderItems = () => {
          const tb = body.querySelector('#nv-items-body');
          if (!draft.items.length) {
            tb.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--erp-ink-muted); padding:18px;">Buscá arriba para agregar productos a la venta.</td></tr>';
          } else {
            tb.innerHTML = draft.items.map((it, i) => {
              const stk = getStock(it.variantId);
              return `<tr>
                <td class="erp-mono">${esc(it.variantId)}</td>
                <td><strong>${esc(it.nombre)}</strong><div style="font-size:0.74rem;color:var(--erp-ink-muted);">${esc([it.medida, it.presentacion].filter(Boolean).join(' · '))}</div></td>
                <td class="num"><span class="erp-badge erp-badge--${stk >= it.qty ? 'ok' : (stk > 0 ? 'warn' : 'danger')}">${fmtCant(stk)}</span></td>
                <td class="num"><input type="text" inputmode="decimal" class="erp-input nv-qty" data-i="${i}" value="${esc(fmtCant(it.qty))}" title="Se puede vender fraccionado: 0,5" aria-label="Cantidad de ${esc(it.nombre)}" /></td>
                <td class="num"><input type="number" min="0" step="0.01" class="erp-input nv-prc${it.precio > 0 ? '' : ' erp-input--error'}" data-i="${i}" value="${it.precio}" aria-label="Precio de ${esc(it.nombre)}" /></td>
                <td class="num"><strong>${money(it.qty * it.precio)}</strong></td>
                <td class="num"><button type="button" class="erp-btn erp-btn--sm erp-btn--ico nv-del" data-i="${i}" aria-label="Quitar ${esc(it.nombre)}" title="Quitar">${ico('borrar')}</button></td>
              </tr>`;
            }).join('');
          }

          tb.querySelectorAll('.nv-qty').forEach((inp) => {
            inp.addEventListener('input', () => {
              draft.items[Number(inp.dataset.i)].qty = leerCant(inp.value);
              inp.classList.toggle('erp-input--error', !(draft.items[Number(inp.dataset.i)].qty > 0));
              renderTotales();
              const tr = inp.closest('tr');
              if (tr) tr.children[5].innerHTML = `<strong>${money(draft.items[Number(inp.dataset.i)].qty * draft.items[Number(inp.dataset.i)].precio)}</strong>`;
            });
          });
          tb.querySelectorAll('.nv-prc').forEach((inp) => {
            inp.addEventListener('input', () => {
              draft.items[Number(inp.dataset.i)].precio = Math.max(0, Number(inp.value) || 0);
              inp.classList.toggle('erp-input--error', !(Number(inp.value) > 0));
              renderTotales();
              const tr = inp.closest('tr');
              if (tr) tr.children[5].innerHTML = `<strong>${money(draft.items[Number(inp.dataset.i)].qty * draft.items[Number(inp.dataset.i)].precio)}</strong>`;
            });
          });
          tb.querySelectorAll('.nv-del').forEach((b) => {
            b.addEventListener('click', () => {
              draft.items.splice(Number(b.dataset.i), 1);
              renderItems();
              renderTotales();
            });
          });
        };

        const renderInfoCliente = () => {
          const box = body.querySelector('#nv-cli-info');
          const cuit = soloDigitos(body.querySelector('#nv-cli-cuit').value);
          const cli = state.clientes[cuit];
          if (!cli) { box.style.display = 'none'; return; }
          const saldo = Number(state.ctacte.saldos?.[cuit]?.saldo || 0);
          const vend = vendedorPorId(body.querySelector('#nv-vend').value) || vendedorDeCliente(cli);
          const reg = reglasComerciales(cli, draft.provinciaEntrega);
          box.className = 'erp-cli-strip' + (saldo > 0.01 ? ' erp-cli-strip--deuda' : '');
          box.innerHTML = [
            cli.codigo ? `<span>Cód. <strong>${esc(cli.codigo)}</strong></span>` : '',
            `<span>${esc(cli.condicion || 'Sin condición IVA')}</span>`,
            `<span>Vendedor: <strong>${esc(vend ? vend.nombre : '—')}</strong></span>`,
            `<span>Bonif.: <strong>${reg.descuentoPct > 0 ? reg.descuentoPct : (Number(cli.descuentoHabitual) || 0)}%</strong></span>`,
            reg.percepcionPct > 0 ? `<span>Percep. ${esc(reg.percepcionJurisdiccion)} <strong>${reg.percepcionPct}%</strong></span>` : '',
            `<span>Saldo: <strong>${money(saldo)}</strong></span>`,
          ].filter(Boolean).join('');
          box.style.display = 'flex';
        };

        const checkCredito = () => {
          renderInfoCliente();
          const al = body.querySelector('#nv-alerta-credito');
          const cuit = soloDigitos(body.querySelector('#nv-cli-cuit').value);
          const cli = state.clientes[cuit];
          const cond = body.querySelector('#nv-condicion').value;
          if (!al || cond !== 'ctacte' || !cli || !(Number(cli.limiteCredito) > 0)) {
            if (al) al.style.display = 'none';
            return;
          }
          const saldoActual = Number(state.ctacte.saldos?.[cuit]?.saldo || 0);
          const { total } = calcTotales();
          if (saldoActual + total > Number(cli.limiteCredito)) {
            al.textContent = `Atención: Saldo actual (${money(saldoActual)}) + esta venta (${money(total)}) supera el límite de crédito (${money(cli.limiteCredito)}).`;
            al.style.display = 'block';
          } else {
            al.style.display = 'none';
          }
        };

        const renderTotales = () => {
          const t = calcTotales();
          body.querySelector('#nv-totales-box').innerHTML = `
            <div>Subtotal: ${money(t.sub)} ${t.desc > 0 ? `· Bonif ${draft.descuentoPct}%: −${money(t.desc)}` : ''} · IVA: ${money(t.iva)}${t.perc > 0 ? ` · Percep. IIBB: ${money(t.perc)}` : ''}</div>
            <div style="font-size:1.15rem; font-weight:800; color:var(--erp-ink); margin-top:2px;">TOTAL: ${money(t.total)}</div>`;
          checkCredito();
        };

        renderItems();
        renderTotales();

        body.querySelector('#nv-condicion').addEventListener('change', (e) => {
          body.querySelector('#nv-cuenta-wrap').style.display = e.target.value === 'contado' ? 'block' : 'none';
          checkCredito();
        });
        body.querySelector('#nv-desc').addEventListener('input', (e) => { draft.descuentoPct = Number(e.target.value) || 0; renderTotales(); });
        body.querySelector('#nv-iva').addEventListener('input', (e) => { draft.ivaPct = Number(e.target.value) || 0; renderTotales(); });
        body.querySelector('#nv-perc').addEventListener('input', (e) => { draft.percepcionPct = Number(e.target.value) || 0; renderTotales(); });
        body.querySelector('#nv-perc-jur').addEventListener('input', (e) => { draft.percepcionJurisdiccion = e.target.value.trim(); });
        body.querySelector('#nv-vend').addEventListener('change', (e) => { draft.vendedorId = e.target.value; renderInfoCliente(); });
        body.querySelector('#nv-cli-cuit').addEventListener('change', checkCredito);
        const aplicarReglas = (cli, provAlt) => {
          const reg = reglasComerciales(cli, provAlt);
          draft.descuentoPct = reg.descuentoPct > 0 ? reg.descuentoPct : (Number(cli && cli.descuentoHabitual) || 0);
          draft.percepcionPct = reg.percepcionPct;
          draft.percepcionJurisdiccion = reg.percepcionJurisdiccion;
          body.querySelector('#nv-desc').value = draft.descuentoPct;
          body.querySelector('#nv-perc').value = draft.percepcionPct;
          body.querySelector('#nv-perc-jur').value = draft.percepcionJurisdiccion;
          body.querySelector('#nv-regla').textContent = reg.motivo;
          renderTotales();
        };
        body.querySelector('#nv-loc').addEventListener('change', (e) => {
          const cli = state.clientes[soloDigitos(body.querySelector('#nv-cli-cuit').value)];
          if (!cli || !cli.provincia) aplicarReglas(cli, (e.target.value.split(',')[1] || '').trim());
        });

        // Autocomplete cliente
        const cliInput = body.querySelector('#nv-cli-search');
        const cliAc = body.querySelector('#nv-cli-ac');
        cliInput.addEventListener('input', () => {
          const q = cliInput.value.trim();
          if (q.length < 2) { cliAc.style.display = 'none'; return; }
          const hits = Object.entries(state.clientes).filter(([k, c]) =>
            coincideBusqueda([c.nombre, c.codigo, c.cuit, k, c.localidad], q)
          ).sort((a, b) => String(a[1].nombre || '').localeCompare(String(b[1].nombre || ''), 'es')).slice(0, 10);
          if (!hits.length) { cliAc.innerHTML = '<p class="erp-ac-nada">Ningún cliente coincide. Completá sus datos abajo: se guarda con la venta.</p>'; cliAc.style.display = 'block'; return; }
          cliAc.innerHTML = hits.map(([k, c]) => `
            <button type="button" class="erp-ac-opt" data-k="${esc(k)}">
              <span>${c.codigo ? `<small>${esc(c.codigo)}</small> ` : ''}<strong>${esc(c.nombre)}</strong> <small>${esc(c.cuit || k)}</small></span>
              <small>${esc([c.localidad, c.provincia].filter(Boolean).join(', '))}</small>
            </button>`).join('');
          cliAc.style.display = 'block';
          cliAc.querySelectorAll('.erp-ac-opt').forEach((opt) => {
            opt.addEventListener('click', () => {
              const c = state.clientes[opt.dataset.k];
              if (!c) return;
              body.querySelector('#nv-cli-nombre').value = c.nombre || '';
              body.querySelector('#nv-cli-cuit').value = c.cuit || opt.dataset.k;
              body.querySelector('#nv-cli-tel').value = c.telefono || '';
              body.querySelector('#nv-transporte').value = c.transporte || '';
              body.querySelector('#nv-dir').value = c.direccionEntrega || c.direccion || '';
              body.querySelector('#nv-loc').value = [c.localidad, c.provincia].filter(Boolean).join(', ');
              draft.provinciaEntrega = c.provincia || '';
              const vend = vendedorDeCliente(c);
              body.querySelector('#nv-vend').innerHTML = opcionesVendedor(vend && vend.codigo);
              draft.vendedorId = vend && Number(vend.codigo) > 0 ? vend.codigo : '';
              aplicarReglas(c, c.provincia);
              cliAc.style.display = 'none';
              cliInput.value = '';
              checkCredito();
              prodInput.focus();
            });
          });
        });

        teclasSugerencias(cliInput, cliAc);

        // Autocomplete producto
        const prodInput = body.querySelector('#nv-prod-search');
        const prodAc = body.querySelector('#nv-prod-ac');
        prodInput.addEventListener('input', () => {
          const q = prodInput.value.trim();
          if (q.length < 2) { prodAc.style.display = 'none'; return; }
          const hits = buscarArticulos(q, 30);
          if (!hits.length) { prodAc.innerHTML = '<p class="erp-ac-nada">Ningún artículo coincide.</p>'; prodAc.style.display = 'block'; return; }
          prodAc.innerHTML = hits.map((v) => {
            const p = Number(state.precios[v.variantId]) || 0;
            return `<button type="button" class="erp-ac-opt" data-vid="${esc(v.variantId)}">
              <span><small class="erp-mono">${esc(v.variantId)}</small> <strong>${esc(v.descripcion || v.nombre)}</strong>${v.descripcion ? '' : ` <small>${esc(v.medida)}</small>`}</span>
              <span class="erp-num">Stock ${fmtCant(getStock(v.variantId))} · <strong>${p ? money(p) : 's/p'}</strong></span>
            </button>`;
          }).join('');
          prodAc.style.display = 'block';
          prodAc.querySelectorAll('.erp-ac-opt').forEach((opt) => {
            opt.addEventListener('click', () => {
              const v = state.variantesMap[opt.dataset.vid];
              if (!v) return;
              const ya = draft.items.find((x) => x.variantId === v.variantId);
              if (ya) ya.qty += 1;
              else draft.items.push({
                variantId: v.variantId,
                nombre: v.nombre,
                medida: v.medida,
                presentacion: v.presentacion,
                descripcion: v.descripcion || '',
                qty: 1,
                precio: Number(state.precios[v.variantId]) || 0,
              });
              prodAc.style.display = 'none';
              prodInput.value = '';
              renderItems();
              renderTotales();
              prodInput.focus();
            });
          });
        });

        teclasSugerencias(prodInput, prodAc);

        foot.querySelector('#nv-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#nv-confirm'), async () => {
          const cliNombre = body.querySelector('#nv-cli-nombre').value.trim();
          const cliCuit = body.querySelector('#nv-cli-cuit').value.trim();
          const cond = body.querySelector('#nv-condicion').value;
          if (!cliNombre) { notify('Ingresá el nombre del cliente.', 'error'); return; }
          if (cond === 'ctacte' && !soloDigitos(cliCuit)) { notify('Para Cuenta Corriente hace falta el CUIT/CUIL.', 'error'); return; }
          if (!draft.items.length) { notify('Agregá al menos un producto.', 'error'); return; }
          if (draft.items.some((it) => !(leerCant(it.qty) > 0))) { notify('Hay cantidades vacías o en cero. Para fraccionar usá 0,5.', 'error'); return; }

          // Lo que conviene mirar dos veces antes de confirmar
          const avisos = [];
          const sinPrecio = draft.items.filter((it) => !(Number(it.precio) > 0));
          if (sinPrecio.length) avisos.push(`Sin precio: ${sinPrecio.map((it) => it.variantId).slice(0, 5).join(', ')}.`);
          const sinStock = draft.items.filter((it) => getStock(it.variantId) < it.qty);
          if (sinStock.length) avisos.push(`No alcanza el stock de ${sinStock.map((it) => `${it.variantId} (hay ${fmtCant(getStock(it.variantId))})`).slice(0, 5).join(', ')}${sinStock.length > 5 ? ` y ${sinStock.length - 5} más` : ''}: va a quedar en negativo.`);
          const alCred = body.querySelector('#nv-alerta-credito');
          if (cond === 'ctacte' && alCred.style.display !== 'none') avisos.push(alCred.textContent);
          if (avisos.length && !await DJ.preguntar({ titulo: '¿Confirmar igual?', texto: avisos.join('\n'), si: 'Confirmar venta', no: 'Revisar' })) return;

          const locParts = body.querySelector('#nv-loc').value.split(',').map((s) => s.trim());
          const payload = {
            pedidoRef: draft.pedidoRef,
            clienteClave: soloDigitos(cliCuit),
            clienteNombre: cliNombre,
            clienteCuit: cliCuit,
            clienteTelefono: body.querySelector('#nv-cli-tel').value.trim(),
            transporte: body.querySelector('#nv-transporte').value.trim(),
            direccionEntrega: body.querySelector('#nv-dir').value.trim(),
            localidadEntrega: locParts[0] || '',
            provinciaEntrega: locParts[1] || '',
            condicionVenta: cond,
            cuentaCobro: body.querySelector('#nv-cuenta').value,
            descuentoPct: draft.descuentoPct,
            ivaPct: draft.ivaPct,
            percepcionPct: draft.percepcionPct,
            percepcionJurisdiccion: draft.percepcionJurisdiccion,
            vendedorId: Number(body.querySelector('#nv-vend').value) || undefined,
            vendedor: (vendedorPorId(body.querySelector('#nv-vend').value) || {}).nombre
              || (state.clientes[soloDigitos(cliCuit)] || {}).vendedor || undefined,
            bultos: Math.max(1, parseInt(body.querySelector('#nv-bultos').value, 10) || 1),
            crearTareaDeposito: body.querySelector('#nv-crear-tarea').checked,
            items: draft.items,
          };

          const btn = foot.querySelector('#nv-confirm');
          btn.textContent = 'Confirmando…';
          try {
            let ventaCreada;
            if (state.modoLocal) {
              const t = calcTotales();
              ventaCreada = {
                ...payload,
                id: 'vta_' + Date.now(),
                numero: 'VTA-' + String(state.ventas.length + 1).padStart(8, '0'),
                fecha: new Date().toISOString(),
                estadoPago: cond === 'contado' ? 'pagado' : 'pendiente',
                estadoLogistico: 'pendiente_armado',
                subtotal: r2(t.sub), descuentoMonto: r2(t.desc), neto: r2(t.neto), ivaMonto: r2(t.iva), percepcionMonto: t.perc, total: r2(t.total),
              };
              state.ventas.unshift(ventaCreada);
              payload.items.forEach((it) => {
                if (!state.stock[it.variantId]) state.stock[it.variantId] = { actual: 0, reservado: 0, minimo: 0, ubicacion: '', costo: 0 };
                state.stock[it.variantId].actual = Math.max(0, state.stock[it.variantId].actual - it.qty);
              });
              guardarLocal();
            } else {
              const res = await apiPost('venta_crear', payload);
              ventaCreada = res.venta;
              await cargarTodoErp();
            }

            // El servidor ya marcó el pedido como enviado y lo vinculó con la venta
            if (pedido && pedido.ref && state.modoLocal && typeof global.cotCambiarEstado === 'function') global.cotCambiarEstado(pedido.ref, 'enviado');
            cerrarModal();
            notify(`Venta ${ventaCreada.numero} confirmada`, 'success');
            cambiarVista('ventas', 'confirmadas');
          } catch (err) {
            notify(err.message, 'error');
            btn.textContent = 'Confirmar Venta';
          }
        });
      },
    });
  }

  /* ─────────────── VISTA 3: ETIQUETAS DE CAJAS ─────────────── */
  function cargarVentaEnEtiquetas(ventaId) {
    const v = state.ventas.find((x) => x.id === ventaId);
    if (!v) return;
    const cli = state.clientes[v.clienteClave] || {};
    state.etqVentaId = v.id;
    state.etqDraft = {
      clienteNombre: v.clienteNombre || cli.nombre || '',
      direccion: v.direccionEntrega || cli.direccionEntrega || cli.direccion || '',
      localidad: v.localidadEntrega || cli.localidad || 'Corrientes',
      provincia: v.provinciaEntrega || cli.provincia || 'Corrientes',
      telefono: v.clienteTelefono || cli.telefono || '',
      cuit: v.clienteCuit || cli.cuit || '',
      transporte: v.transporte || cli.transporte || '',
      ventaNumero: v.numero || '',
      remitoNumero: `REM-${state.config.puntoVenta || '0001'}-${(v.numero || '').replace(/\D/g, '')}`,
      bultos: Math.max(1, parseInt(v.bultos, 10) || 1),
      pesoKg: Number(v.pesoKg) || 0,
      fragil: Boolean(v.fragil),
      notas: v.notasDespacho || '',
      detalleBultos: Array.isArray(v.detalleBultos) ? [...v.detalleBultos] : [],
      fecha: String(v.fecha || '').slice(0, 10) || hoyISO(),
    };
  }

  function abrirEtiquetasDeVenta(ventaId) {
    cargarVentaEnEtiquetas(ventaId);
    cambiarVista('etiquetas');
  }

  function renderEtiquetas() {
    const root = document.getElementById('erp-etiquetas-root');
    if (!root) return;

    const d = state.etqDraft;
    // Las que faltan entregar y la elegida: con miles de ventas la lista era inmanejable
    const ventasCola = state.ventas.filter((v) => !['anulado', 'entregado'].includes(v.estadoLogistico) || v.id === state.etqVentaId).slice(0, 300);
    const cfgPrint = {
      ...d,
      empresaNombre: state.config.empresa,
      empresaDir: `${state.config.direccion}, ${state.config.localidad}`,
      empresaTel: state.config.telefono,
    };

    const previewHtml = global.ErpPrint ? global.ErpPrint.renderEtiquetasHtml(cfgPrint, state.etqFormato) : '';

    let detalleInputs = '';
    for (let i = 0; i < Math.min(12, Math.max(1, d.bultos)); i++) {
      detalleInputs += `
        <div class="erp-field" style="margin-bottom:8px;">
          <label for="etq-det-${i}">Contenido de la caja ${i + 1}</label>
          <input type="text" id="etq-det-${i}" class="erp-input etq-det-inp" data-idx="${i}" value="${esc(d.detalleBultos[i] || '')}" placeholder="Ej: 10 cajas T1 mecha + 5 cajas tarugos N°8" />
        </div>`;
    }

    root.innerHTML = `
      <div class="erp-grid-split">
        <div class="erp-panel">
          <div class="erp-panel-head">
            <div>
              <h2>Configurar Etiquetas de Despacho</h2>
              <p class="erp-panel-sub">Elegí una venta confirmada o cargá los datos de envío manualmente.</p>
            </div>
          </div>

          <div class="erp-field">
            <label for="etq-venta-sel">Cargar desde Venta Confirmada</label>
            <select class="erp-select" id="etq-venta-sel">
              <option value="">— Carga manual libre —</option>
              ${ventasCola.map((v) => `<option value="${esc(v.id)}"${state.etqVentaId === v.id ? ' selected' : ''}>${esc(v.numero)} · ${esc(v.clienteNombre)} (${cuantos(v.bultos || 1, 'bulto', 'bultos')} · ${ESTADOS_LOGISTICOS[v.estadoLogistico]?.label || ''})</option>`).join('')}
            </select>
          </div>

          <div class="erp-field">
            <label for="etq-cli">Destinatario / Razón Social *</label>
            <input type="text" class="erp-input" id="etq-cli" value="${esc(d.clienteNombre)}" />
          </div>

          <div class="erp-field">
            <label for="etq-dir">Dirección de entrega</label>
            <input type="text" class="erp-input" id="etq-dir" value="${esc(d.direccion)}" />
          </div>

          <div class="erp-field-row">
            <div class="erp-field">
              <label for="etq-loc">Localidad</label>
              <input type="text" class="erp-input" id="etq-loc" value="${esc(d.localidad)}" />
            </div>
            <div class="erp-field">
              <label for="etq-prov">Provincia</label>
              <input type="text" class="erp-input" id="etq-prov" value="${esc(d.provincia)}" />
            </div>
          </div>

          <div class="erp-field-row">
            <div class="erp-field">
              <label for="etq-tel">Teléfono</label>
              <input type="text" class="erp-input" id="etq-tel" value="${esc(d.telefono)}" />
            </div>
            <div class="erp-field">
              <label for="etq-cuit">CUIT / CUIL</label>
              <input type="text" class="erp-input" id="etq-cuit" value="${esc(d.cuit)}" />
            </div>
          </div>

          <div class="erp-field-row">
            <div class="erp-field">
              <label for="etq-transp">Transporte / Expreso</label>
              <input type="text" class="erp-input" id="etq-transp" value="${esc(d.transporte)}" placeholder="Ej: Vía Cargo / Expreso Demonte" />
            </div>
            <div class="erp-field">
              <label for="etq-vta-num">N° Venta / Remito</label>
              <input type="text" class="erp-input" id="etq-vta-num" value="${esc(d.ventaNumero)}" />
            </div>
          </div>

          <div class="erp-field-row">
            <div class="erp-field">
              <label for="etq-bultos">Cantidad de cajas (bultos)</label>
              <div style="display:flex; gap:6px; align-items:center;">
                <button type="button" class="erp-btn" id="etq-bulto-menos" aria-label="Una caja menos">−</button>
                <input type="number" min="1" max="99" class="erp-input erp-num" id="etq-bultos" value="${d.bultos}" style="width:74px; text-align:center;" />
                <button type="button" class="erp-btn" id="etq-bulto-mas" aria-label="Una caja más">+</button>
              </div>
            </div>
            <div class="erp-field">
              <label for="etq-peso">Peso Total aprox. (kg)</label>
              <input type="number" min="0" step="0.5" class="erp-input" id="etq-peso" value="${d.pesoKg}" />
            </div>
          </div>

          <div class="erp-field">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
              <input type="checkbox" id="etq-fragil" ${d.fragil ? 'checked' : ''} /> Marcar como FRÁGIL / Manipular con cuidado
            </label>
          </div>

          <div class="erp-field">
            <label for="etq-notas">Indicaciones de entrega</label>
            <input type="text" class="erp-input" id="etq-notas" value="${esc(d.notas)}" placeholder="Ej: Entregar en depósito posterior de 8 a 16 hs" />
          </div>

          <details style="margin-bottom:14px;">
            <summary style="cursor:pointer; font-size:0.82rem; font-weight:600; color:var(--erp-ink-dim);">Detallar contenido de cada caja (opcional)</summary>
            <div style="margin-top:10px;">${detalleInputs}</div>
          </details>

          <div class="erp-field">
            <label for="etq-formato">Formato de Impresión</label>
            <select class="erp-select" id="etq-formato">
              <option value="termica"${state.etqFormato === 'termica' ? ' selected' : ''}>Térmica autoadhesiva (100 × 150 mm · 1 por etiqueta)</option>
              <option value="a4-4"${state.etqFormato === 'a4-4' ? ' selected' : ''}>Hoja A4 común · 4 etiquetas por hoja</option>
              <option value="a4-2"${state.etqFormato === 'a4-2' ? ' selected' : ''}>Hoja A4 común · 2 etiquetas por hoja</option>
              <option value="a4-1"${state.etqFormato === 'a4-1' ? ' selected' : ''}>Hoja A4 común · 1 etiqueta grande</option>
            </select>
          </div>

          <div style="display:flex; flex-direction:column; gap:8px; margin-top:14px;">
            <button type="button" class="erp-btn erp-btn--pri" id="etq-imprimir" style="width:100%;">Imprimir Etiquetas (${d.bultos} bulto${d.bultos > 1 ? 's' : ''})</button>
            ${state.etqVentaId ? '<button type="button" class="erp-btn" id="etq-guardar-empaquetado" style="width:100%;">Guardar bultos y marcar venta como Empaquetada</button>' : ''}
          </div>
        </div>

        <div>
          <div class="erp-panel" style="padding:16px 18px;">
            <div class="erp-panel-head" style="margin-bottom:12px;">
              <div>
                <h3>Vista Previa en Vivo (${state.etqFormato === 'termica' ? 'Rollo Térmico 100×150 mm' : 'Hoja A4'})</h3>
                <p class="erp-panel-sub">Incluye código de barras Code 128B y QR únicos por cada caja.</p>
              </div>
            </div>
            <div class="etq-preview-stage" id="etq-preview-stage">${previewHtml}</div>
          </div>
        </div>
      </div>`;

    const refreshPreviewOnly = () => {
      const stage = document.getElementById('etq-preview-stage');
      if (stage && global.ErpPrint) {
        stage.innerHTML = global.ErpPrint.renderEtiquetasHtml({
          ...state.etqDraft,
          empresaNombre: state.config.empresa,
          empresaDir: `${state.config.direccion}, ${state.config.localidad}`,
          empresaTel: state.config.telefono,
        }, state.etqFormato);
      }
      const btn = document.getElementById('etq-imprimir');
      if (btn) btn.textContent = `Imprimir Etiquetas (${state.etqDraft.bultos} bulto${state.etqDraft.bultos > 1 ? 's' : ''})`;
    };

    const bindInput = (id, key, transform = (v) => v) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        state.etqDraft[key] = transform(el.value);
        refreshPreviewOnly();
      });
    };

    bindInput('etq-cli', 'clienteNombre');
    bindInput('etq-dir', 'direccion');
    bindInput('etq-loc', 'localidad');
    bindInput('etq-prov', 'provincia');
    bindInput('etq-tel', 'telefono');
    bindInput('etq-cuit', 'cuit');
    bindInput('etq-transp', 'transporte');
    bindInput('etq-vta-num', 'ventaNumero');
    bindInput('etq-peso', 'pesoKg', (v) => Number(v) || 0);
    bindInput('etq-notas', 'notas');

    document.getElementById('etq-fragil')?.addEventListener('change', (e) => {
      state.etqDraft.fragil = e.target.checked;
      refreshPreviewOnly();
    });
    document.getElementById('etq-bultos')?.addEventListener('input', (e) => {
      state.etqDraft.bultos = Math.max(1, Math.min(99, parseInt(e.target.value, 10) || 1));
      refreshPreviewOnly();
    });
    document.getElementById('etq-bulto-menos')?.addEventListener('click', () => {
      state.etqDraft.bultos = Math.max(1, state.etqDraft.bultos - 1);
      renderVistaActiva();
    });
    document.getElementById('etq-bulto-mas')?.addEventListener('click', () => {
      state.etqDraft.bultos = Math.min(99, state.etqDraft.bultos + 1);
      renderVistaActiva();
    });
    document.getElementById('etq-formato')?.addEventListener('change', (e) => {
      state.etqFormato = e.target.value;
      renderVistaActiva();
    });
    document.getElementById('etq-venta-sel')?.addEventListener('change', (e) => {
      if (e.target.value) cargarVentaEnEtiquetas(e.target.value);
      else state.etqVentaId = '';
      renderVistaActiva();
    });
    root.querySelectorAll('.etq-det-inp').forEach((inp) => {
      inp.addEventListener('input', () => {
        state.etqDraft.detalleBultos[Number(inp.dataset.idx)] = inp.value;
        refreshPreviewOnly();
      });
    });

    document.getElementById('etq-imprimir')?.addEventListener('click', () => {
      if (!global.ErpPrint) return;
      global.ErpPrint.imprimirEtiquetas({
        ...state.etqDraft,
        empresaNombre: state.config.empresa,
        empresaDir: `${state.config.direccion}, ${state.config.localidad}`,
        empresaTel: state.config.telefono,
      }, state.etqFormato);
    });

    alTocar(document.getElementById('etq-guardar-empaquetado'), async () => {
      if (!state.etqVentaId) return;
      try {
        if (state.modoLocal) {
          const v = state.ventas.find((x) => x.id === state.etqVentaId);
          if (v) {
            v.estadoLogistico = 'empaquetado';
            v.bultos = state.etqDraft.bultos;
            v.transporte = state.etqDraft.transporte;
            v.pesoKg = state.etqDraft.pesoKg;
            v.fragil = state.etqDraft.fragil;
            v.notasDespacho = state.etqDraft.notas;
            v.detalleBultos = state.etqDraft.detalleBultos;
          }
          guardarLocal();
        } else {
          await apiPost('venta_actualizar', {
            id: state.etqVentaId,
            estadoLogistico: 'empaquetado',
            bultos: state.etqDraft.bultos,
            transporte: state.etqDraft.transporte,
            direccionEntrega: state.etqDraft.direccion,
            localidadEntrega: state.etqDraft.localidad,
            provinciaEntrega: state.etqDraft.provincia,
            pesoKg: state.etqDraft.pesoKg,
            fragil: state.etqDraft.fragil,
            notasDespacho: state.etqDraft.notas,
            detalleBultos: state.etqDraft.detalleBultos,
          });
          await cargarTodoErp();
        }
        notify('Bultos guardados y venta marcada como Empaquetada', 'success');
        if (state.modoLocal) renderAll();
      } catch (err) {
        notify(err.message, 'error');
      }
    });
  }

  /* ─────────────── VISTA 4: FACTURACIÓN Y COMPROBANTES ─────────────── */
  function renderFacturacion() {
    const root = document.getElementById('erp-facturacion-root');
    if (!root) return;
    const tabs = `
      <div class="erp-seg">
        <button type="button" class="${state.factTab === 'comprobantes' ? 'active' : ''}" data-ftab="comprobantes">Facturas y comprobantes</button>
        <button type="button" class="${state.factTab === 'remitos' ? 'active' : ''}" data-ftab="remitos">Remitos</button>
      </div>`;
    if (state.factTab === 'remitos') renderRemitos(root, tabs);
    else renderTablaComprobantes(root, tabs);
    root.querySelectorAll('[data-ftab]').forEach((b) => {
      b.addEventListener('click', () => { state.factTab = b.dataset.ftab; renderVistaActiva(); });
    });
  }

  const signoFiscal = (c) => (String(c.tipo || '').startsWith('nota_credito_') ? -1 : 1);
  const esFiscalTipo = (t) => /^(factura|nota_credito|nota_debito)_[abc]$/.test(String(t || ''));

  function filtrarComprobantes() {
    return state.comprobantes.filter((c) => {
      const t = String(c.tipo || '');
      if (state.factTipoFiltro === 'facturas' && !t.startsWith('factura_')) return false;
      if (state.factTipoFiltro === 'notas' && !t.startsWith('nota_')) return false;
      if (state.factTipoFiltro === 'remitos' && t !== 'remito_r') return false;
      if (state.factTipoFiltro === 'recibos' && t !== 'recibo_x') return false;
      if (state.factTipoFiltro === 'presupuestos' && t !== 'presupuesto_x') return false;
      if (!enRango(c.fechaEmision, state.factDesde, state.factHasta)) return false;
      if (state.factVendedor && claveVendedor(vendedorDeOperacion(c)) !== state.factVendedor) return false;
      if (state.factEstado !== 'todos') {
        const est = estadoComprobante(c);
        const anul = c.anulado || c.anuladaPorNc;
        if (state.factEstado === 'pendientes' && !(est.pendiente > 0.01)) return false;
        if (state.factEstado === 'pagadas' && (anul || est.pendiente > 0.01 || !t.startsWith('factura_'))) return false;
        if (state.factEstado === 'anulados' && !anul) return false;
        if (state.factEstado === 'vigentes' && anul) return false;
      }
      const cli = state.clientes[c.clienteClave] || {};
      return coincideBusqueda([c.numero, c.clienteNombre, c.clienteCuit, c.clienteCodigo || cli.codigo, c.cae, c.ventaNumero], state.factSearch);
    });
  }

  function renderTablaComprobantes(root, tabs) {
    const lista = filtrarComprobantes();
    const vigentes = lista.filter((c) => !c.anulado && esFiscalTipo(c.tipo));
    const facNeto = vigentes.reduce((s, c) => s + signoFiscal(c) * (Number(c.neto) || 0), 0);
    const facIva = vigentes.reduce((s, c) => s + signoFiscal(c) * (Number(c.ivaMonto) || 0), 0);
    const facTotal = vigentes.reduce((s, c) => s + signoFiscal(c) * (Number(c.total) || 0), 0);
    const pendiente = lista.reduce((s, c) => s + (estadoComprobante(c).pendiente || 0), 0);
    const esAdmin = state.user.rol === 'admin';
    const vendedoresOpts = vendedoresEnUso();

    root.innerHTML = `
      ${tabs}
      <div class="erp-kpi-grid">
        <div class="erp-kpi"><div class="erp-kpi-lbl">Neto facturado</div><div class="erp-kpi-val">${money(facNeto)}</div><div class="erp-kpi-meta">Notas de crédito restadas</div></div>
        <div class="erp-kpi"><div class="erp-kpi-lbl">IVA Débito Fiscal</div><div class="erp-kpi-val">${money(facIva)}</div></div>
        <div class="erp-kpi erp-kpi--accent"><div class="erp-kpi-lbl">Total facturas y notas</div><div class="erp-kpi-val">${money(facTotal)}</div></div>
        <div class="erp-kpi ${pendiente > 0.01 ? 'erp-kpi--warn' : 'erp-kpi--ok'}"><div class="erp-kpi-lbl">Saldo pendiente</div><div class="erp-kpi-val">${money(pendiente)}</div></div>
      </div>

      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Tabla de Facturas</h2>
            <p class="erp-panel-sub">Facturas, notas de crédito y débito, recibos, remitos y presupuestos, con su saldo y estado.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="erp-btn" id="erp-fac-csv">Exportar (CSV)</button>
            <button type="button" class="erp-btn erp-btn--pri" id="erp-fac-new">+ Registrar / Emitir Comprobante</button>
          </div>
        </div>

        <div class="erp-toolbar">
          <input type="search" class="erp-input" id="erp-fac-search" value="${esc(state.factSearch)}" placeholder="N°, cliente, código, CUIT o CAE" aria-label="Buscar comprobantes" />
          <select class="erp-select" id="erp-fac-tipo" aria-label="Tipo de comprobante">
            <option value="todos"${state.factTipoFiltro === 'todos' ? ' selected' : ''}>Todos los tipos</option>
            <option value="facturas"${state.factTipoFiltro === 'facturas' ? ' selected' : ''}>Facturas</option>
            <option value="notas"${state.factTipoFiltro === 'notas' ? ' selected' : ''}>Notas de crédito / débito</option>
            <option value="recibos"${state.factTipoFiltro === 'recibos' ? ' selected' : ''}>Recibos</option>
            <option value="remitos"${state.factTipoFiltro === 'remitos' ? ' selected' : ''}>Remitos</option>
            <option value="presupuestos"${state.factTipoFiltro === 'presupuestos' ? ' selected' : ''}>Presupuestos</option>
          </select>
          <select class="erp-select" id="erp-fac-estado" aria-label="Estado">
            ${[['todos', 'Todos los estados'], ['pendientes', 'Con saldo pendiente'], ['pagadas', 'Facturas pagadas'], ['vigentes', 'Vigentes (sin anular)'], ['anulados', 'Anulados']]
              .map(([k, l]) => `<option value="${k}"${state.factEstado === k ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
          <select class="erp-select" id="erp-fac-vend" aria-label="Vendedor">
            <option value="">Todos los vendedores</option>
            ${vendedoresOpts.map(([k, l]) => `<option value="${esc(k)}"${state.factVendedor === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}
          </select>
          <label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="erp-fac-desde" value="${esc(state.factDesde)}" /></label>
          <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="erp-fac-hasta" value="${esc(state.factHasta)}" /></label>
        </div>

        ${lista.length === 0
          ? `<div class="erp-empty"><strong>Sin comprobantes con ese filtro</strong>Probá con otro rango de fechas o tipo.</div>`
          : `<div class="erp-table-wrap"><table class="erp-table">
              <thead>
                <tr><th>Fecha</th><th>Tipo</th><th>Número</th><th>Cliente</th><th class="num">Total</th><th class="num">Saldo</th><th>Estado</th><th class="num">Acciones</th></tr>
              </thead>
              <tbody>
                ${lista.slice(0, tope('facturas')).map((c) => {
                  const est = estadoComprobante(c);
                  const cli = state.clientes[c.clienteClave] || {};
                  const vend = vendedorDeOperacion(c);
                  const anul = c.anulado || c.anuladaPorNc;
                  const t = String(c.tipo || '');
                  const acciones = [
                    `<button type="button" class="erp-btn erp-btn--sm erp-comp-print" data-id="${esc(c.id)}">Imprimir</button>`,
                    t.startsWith('factura_') && !anul ? `<button type="button" class="erp-btn erp-btn--sm erp-comp-ncanul" data-id="${esc(c.id)}" title="Emite una Nota de Crédito por el total y la imputa a esta factura">Anular y crear NC</button>` : '',
                    puedeNcDescuento(c) ? `<button type="button" class="erp-btn erp-btn--sm erp-comp-ncdto" data-id="${esc(c.id)}" title="Nota de Crédito por descuento de pago (30 días ${state.config.bonifPago30Pct ?? 27.75}% / 60 días ${state.config.bonifPago60Pct ?? 15}%)">NC desc. pago</button>` : '',
                    esAdmin && t === 'recibo_x' && !c.anulado ? `<button type="button" class="erp-btn erp-btn--sm erp-btn--danger erp-comp-anulcob" data-id="${esc(c.id)}">Anular cobranza</button>` : '',
                    esAdmin && t !== 'recibo_x' && !anul && !(esFiscalTipo(t) && c.cae) ? `<button type="button" class="erp-btn erp-btn--sm erp-btn--danger erp-comp-anular" data-id="${esc(c.id)}" title="Anular un comprobante cargado por error">Anular</button>` : '',
                    (c.items || []).length && !t.startsWith('recibo') && !c.motivo ? `<button type="button" class="erp-btn erp-btn--sm erp-comp-copiar" data-id="${esc(c.id)}" title="Nueva venta con el mismo cliente y artículos">Copiar</button>` : '',
                    c.archivo ? `<a class="erp-btn erp-btn--sm" href="api.php?a=comprobante_pdf&id=${encodeURIComponent(c.id)}" target="_blank" rel="noopener">Adjunto</a>` : '',
                  ].filter(Boolean).join(' ');
                  return `<tr class="${anul ? 'erp-row-anulada' : (est.pendiente > 0.01 ? 'erp-row-pend' : '')}">
                    <td>${fmtFecha(c.fechaEmision)}</td>
                    <td><span class="erp-badge erp-badge--neutral">${esc(TIPOS_COMPROBANTE[c.tipo] || c.tipo)}</span></td>
                    <td class="erp-mono"><strong>${esc(c.numero)}</strong>${c.comprobanteAsociadoNumero ? `<div class="erp-sub">s/ ${esc(c.comprobanteAsociadoNumero)}</div>` : (c.ventaNumero ? `<div class="erp-sub">${esc(c.ventaNumero)}</div>` : '')}</td>
                    <td class="erp-cli">${esc(c.clienteNombre || '—')}<div class="erp-sub">${esc([(c.clienteCodigo || cli.codigo) && 'Cód. ' + (c.clienteCodigo || cli.codigo), vend && vend.nombre].filter(Boolean).join(' · '))}</div></td>
                    <td class="num"><strong>${t === 'remito_r' ? '—' : money(c.total)}</strong></td>
                    <td class="num">${est.pendiente > 0.01 ? `<strong>${money(est.pendiente)}</strong>` : '—'}</td>
                    <td><span class="erp-badge erp-badge--${est.cls}">${esc(est.label)}</span></td>
                    <td class="num erp-acciones">${acciones}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table></div>
            ${pieLista('facturas', lista.length)}`}
      </div>`;

    const re = () => renderVistaActiva();
    alBuscar('erp-fac-search', (v) => { state.factSearch = v; });
    document.getElementById('erp-fac-tipo')?.addEventListener('change', (e) => { state.factTipoFiltro = e.target.value; re(); });
    document.getElementById('erp-fac-estado')?.addEventListener('change', (e) => { state.factEstado = e.target.value; re(); });
    document.getElementById('erp-fac-vend')?.addEventListener('change', (e) => { state.factVendedor = e.target.value; re(); });
    document.getElementById('erp-fac-desde')?.addEventListener('change', (e) => { state.factDesde = e.target.value; re(); });
    document.getElementById('erp-fac-hasta')?.addEventListener('change', (e) => { state.factHasta = e.target.value; re(); });
    document.getElementById('erp-fac-new')?.addEventListener('click', () => abrirModalComprobante());
    document.getElementById('erp-fac-csv')?.addEventListener('click', () => {
      const filas = [['Fecha', 'Tipo', 'Numero', 'Cod. Cliente', 'Cliente', 'CUIT', 'Vendedor', 'CAE', 'Neto', 'IVA', 'Percepciones', 'Total', 'Saldo', 'Estado']];
      lista.forEach((c) => {
        const est = estadoComprobante(c);
        const vend = vendedorDeOperacion(c);
        filas.push([c.fechaEmision || '', TIPOS_COMPROBANTE[c.tipo] || c.tipo, c.numero || '', c.clienteCodigo || '', c.clienteNombre || '',
          c.clienteCuit || '', vend ? vend.nombre : '', c.cae || '', csvNum(c.neto), csvNum(c.ivaMonto), csvNum(c.percepcionMonto),
          csvNum(c.total), csvNum(est.pendiente), est.label]);
      });
      descargarCsv(`facturas-distrijam-${hoyISO()}.csv`, filas);
    });
    const porId = (id) => state.comprobantes.find((x) => x.id === id);
    root.querySelectorAll('.erp-comp-print').forEach((b) => {
      b.addEventListener('click', () => { const c = porId(b.dataset.id); if (c && global.ErpPrint) global.ErpPrint.imprimirComprobante(c, state.config); });
    });
    root.querySelectorAll('.erp-comp-ncdto').forEach((b) => b.addEventListener('click', () => abrirModalNcDescuento(b.dataset.id)));
    root.querySelectorAll('.erp-comp-ncanul').forEach((b) => b.addEventListener('click', () => abrirModalAnularConNc(b.dataset.id)));
    root.querySelectorAll('.erp-comp-anular').forEach((b) => b.addEventListener('click', () => anularComprobante(b.dataset.id)));
    root.querySelectorAll('.erp-comp-anulcob').forEach((b) => b.addEventListener('click', () => anularCobranza(b.dataset.id)));
    root.querySelectorAll('.erp-comp-copiar').forEach((b) => b.addEventListener('click', () => copiarComoVenta(porId(b.dataset.id))));
  }

  // Vendedores que aparecen en clientes y operaciones, para los filtros
  function vendedoresEnUso() {
    const mapa = new Map();
    listaVendedores().forEach((v) => mapa.set(claveVendedor(v), etiquetaVendedor(v)));
    Object.values(state.clientes).forEach((c) => {
      const v = vendedorDeCliente(c);
      if (v) mapa.set(claveVendedor(v), etiquetaVendedor(v));
    });
    return [...mapa.entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'));
  }

  const csvNum = (n) => (Number(n) || 0).toFixed(2).replace('.', ',');

  // "Copiar pedido": una venta nueva con el mismo cliente y artículos, a precio de hoy
  function copiarComoVenta(c) {
    if (!c) return;
    const cli = state.clientes[c.clienteClave] || { cuit: c.clienteCuit, nombre: c.clienteNombre };
    const items = (c.items || []).filter((it) => it && it.variantId !== 'BONIF').map((it) => ({
      ...it,
      precio: Number(state.precios[it.variantId]) || Number(it.precio) || 0,
    }));
    abrirModalVenta({ ref: '', items, descuento: undefined, cliente: { nombre: c.clienteNombre, cuil: c.clienteCuit } }, { ...cli, cuit: cli.cuit || c.clienteCuit });
  }

  async function anularComprobante(id) {
    const c = state.comprobantes.find((x) => x.id === id);
    if (!c) return;
    const r = await DJ.preguntar({
      titulo: `Anular ${TIPOS_COMPROBANTE[c.tipo] || c.tipo} ${c.numero}`,
      texto: 'Se quita de la cuenta corriente y se deshacen sus imputaciones.',
      si: 'Anular', campo: 'Motivo', valor: 'Cargado por error', obligatorio: true,
    });
    if (!r) return;
    const motivo = r.texto;
    try {
      await apiPost('comprobante_anular', { id, motivo });
      await cargarTodoErp();
      notify(`${c.numero} anulado`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function anularCobranza(reciboId) {
    const c = state.comprobantes.find((x) => x.id === reciboId);
    if (!c) return;
    const r = await DJ.preguntar({
      titulo: `Anular la cobranza ${c.numero}`,
      texto: `${c.clienteNombre || ''} · ${money(c.total)}. La deuda vuelve a quedar pendiente y se descuenta de la caja (y los cheques, de la cartera).`,
      si: 'Anular cobranza', campo: 'Motivo', obligatorio: true,
    });
    if (!r) return;
    const motivo = r.texto;
    try {
      await apiPost('ctacte_anular_cobro', { reciboId, motivo });
      await cargarTodoErp();
      notify(`Cobranza ${c.numero} anulada`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function abrirModalAnularConNc(facturaId) {
    const fac = state.comprobantes.find((x) => x.id === facturaId);
    if (!fac) return;
    const letra = String(fac.tipo).slice(-1).toUpperCase();
    const est = estadoComprobante(fac);
    abrirModal({
      title: `Anular y crear NC · Factura ${letra} ${fac.numero}`,
      bodyHtml: `
        <p class="erp-panel-sub" style="margin-bottom:12px;">
          ${esc(fac.clienteNombre || '')} · ${fmtFecha(fac.fechaEmision)} · Total <strong>${money(fac.total)}</strong>
          ${est.pendiente > 0.01 ? ` · Pendiente de cobro ${money(est.pendiente)}` : ' · Ya está cobrada: la NC queda como crédito a cuenta del cliente'}
        </p>
        <p style="font-size:0.84rem; margin-bottom:12px;">Se emite una <strong>Nota de Crédito ${letra}</strong> por el total, con los mismos artículos, y se imputa a la deuda de esta factura.</p>
        <div class="erp-field-row-3">
          <div class="erp-field"><label for="nca-num">Número NC (vacío = correlativo)</label><input type="text" class="erp-input" id="nca-num" placeholder="Ej: 0004-00000350" /></div>
          <div class="erp-field"><label for="nca-cae">CAE</label><input type="text" class="erp-input" id="nca-cae" placeholder="14 dígitos (opcional)" /></div>
          <div class="erp-field"><label for="nca-vto">Vencimiento CAE</label><input type="date" class="erp-input" id="nca-vto" /></div>
        </div>
        <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem;">
          <input type="checkbox" id="nca-stock" ${(fac.items || []).some((it) => it.variantId) ? 'checked' : 'disabled'} /> Devolver la mercadería al stock
        </label>`,
      footHtml: `<button type="button" class="erp-btn" id="nca-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="nca-ok">Emitir NC e imprimir</button>`,
      onMount: (body, foot) => {
        foot.querySelector('#nca-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#nca-ok'), async () => {
          const btn = foot.querySelector('#nca-ok');
          btn.disabled = true;
          try {
            const r = await apiPost('factura_anular_nc', {
              facturaId,
              numero: body.querySelector('#nca-num').value.trim(),
              cae: body.querySelector('#nca-cae').value.trim(),
              vtoCae: body.querySelector('#nca-vto').value,
              devolverStock: body.querySelector('#nca-stock').checked,
            });
            await cargarTodoErp();
            cerrarModal();
            notify(`Nota de Crédito ${r.comprobante.numero} emitida`, 'success');
            if (global.ErpPrint) global.ErpPrint.imprimirComprobante(r.comprobante, state.config);
          } catch (err) {
            btn.disabled = false;
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  /* ─────────────── Tabla de remitos (siempre internos) ─────────────── */
  function filasRemitos() {
    return state.ventas.filter((v) => v.estadoLogistico !== 'anulado').map((v) => {
      const r = v.remitoId ? indices().comp.get(v.remitoId) : null;
      const rem = r && !r.anulado ? r : null;
      const fac = indices().facturaDeVenta.get(v.id) || null;
      const estado = !rem ? 'sin_emitir' : (rem.estado === 'entregado' || v.estadoLogistico === 'entregado' ? 'entregado' : 'emitido');
      return { v, rem, fac, estado };
    });
  }

  function renderRemitos(root, tabs) {
    const ESTADOS_REM = {
      sin_emitir: { label: 'Sin emitir', cls: 'warn' },
      emitido: { label: 'Emitido', cls: 'info' },
      entregado: { label: 'Entregado', cls: 'ok' },
    };
    const esAdmin = state.user.rol === 'admin';
    const puedeFacturar = state.user.rol !== 'deposito';
    const lista = filasRemitos().filter(({ v, rem, estado }) => {
      if (state.remEstado !== 'todos' && estado !== state.remEstado) return false;
      if (!enRango(rem ? rem.fechaEmision : v.fecha, state.remDesde, state.remHasta)) return false;
      const cli = state.clientes[v.clienteClave] || {};
      return coincideBusqueda([rem && rem.numero, v.numero, v.clienteNombre, v.clienteCuit, cli.codigo, v.transporte], state.remSearch);
    });

    root.innerHTML = `
      ${tabs}
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Remitos internos</h2>
            <p class="erp-panel-sub">Un remito por venta, numerado. Se imprime sin precios para acompañar la mercadería.</p>
          </div>
        </div>
        <div class="erp-toolbar">
          <input type="search" class="erp-input" id="rem-q" value="${esc(state.remSearch)}" placeholder="N° de remito, venta, cliente o transporte" aria-label="Buscar remitos" />
          <select class="erp-select" id="rem-est" aria-label="Estado del remito">
            <option value="todos"${state.remEstado === 'todos' ? ' selected' : ''}>Todos</option>
            ${Object.entries(ESTADOS_REM).map(([k, e]) => `<option value="${k}"${state.remEstado === k ? ' selected' : ''}>${e.label}</option>`).join('')}
          </select>
          <label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="rem-desde" value="${esc(state.remDesde)}" /></label>
          <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="rem-hasta" value="${esc(state.remHasta)}" /></label>
        </div>
        ${lista.length === 0
          ? `<div class="erp-empty"><strong>Sin remitos con ese filtro</strong>Cada venta confirmada puede emitir su remito interno.</div>`
          : `<div class="erp-table-wrap"><table class="erp-table">
              <thead><tr><th>Remito</th><th>Fecha</th><th>Estado</th><th>Cliente</th><th>Venta</th><th>Factura</th><th>Transporte</th><th class="num">Bultos</th><th class="num">Acciones</th></tr></thead>
              <tbody>
                ${lista.slice(0, tope('remitos')).map(({ v, rem, fac, estado }) => {
                  const cli = state.clientes[v.clienteClave] || {};
                  const st = ESTADOS_REM[estado];
                  return `<tr>
                    <td class="erp-mono"><strong>${rem ? esc(rem.numero) : '—'}</strong></td>
                    <td>${fmtFecha(rem ? rem.fechaEmision : v.fecha)}</td>
                    <td><span class="erp-badge erp-badge--${st.cls}">${st.label}</span></td>
                    <td>${cli.codigo ? `<span class="erp-mono erp-sub">${esc(cli.codigo)}</span> ` : ''}${esc(v.clienteNombre)}</td>
                    <td class="erp-mono">${esc(v.numero)}</td>
                    <td class="erp-mono">${fac ? esc(fac.numero) : '<span class="erp-sub">Sin facturar</span>'}</td>
                    <td>${esc(v.transporte || '—')}</td>
                    <td class="num">${v.bultos || 1}</td>
                    <td class="num erp-acciones">
                      <button type="button" class="erp-btn erp-btn--sm rem-print" data-id="${esc(v.id)}">${rem ? 'Imprimir' : 'Emitir e imprimir'}</button>
                      ${rem && estado !== 'entregado' ? `<button type="button" class="erp-btn erp-btn--sm rem-entregado" data-id="${esc(rem.id)}">Entregado</button>` : ''}
                      ${!fac && puedeFacturar ? `<button type="button" class="erp-btn erp-btn--sm rem-facturar" data-id="${esc(v.id)}">Facturar</button>` : ''}
                      <button type="button" class="erp-btn erp-btn--sm rem-rotulo" data-id="${esc(v.id)}" title="Etiquetas de envío de los bultos">Rótulo</button>
                      ${rem && esAdmin ? `<button type="button" class="erp-btn erp-btn--sm erp-btn--danger rem-anular" data-id="${esc(rem.id)}">Anular</button>` : ''}
                    </td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table></div>${pieLista('remitos', lista.length)}`}
      </div>`;

    const re = () => renderVistaActiva();
    alBuscar('rem-q', (v) => { state.remSearch = v; });
    document.getElementById('rem-est')?.addEventListener('change', (e) => { state.remEstado = e.target.value; re(); });
    document.getElementById('rem-desde')?.addEventListener('change', (e) => { state.remDesde = e.target.value; re(); });
    document.getElementById('rem-hasta')?.addEventListener('change', (e) => { state.remHasta = e.target.value; re(); });
    root.querySelectorAll('.rem-print').forEach((b) => b.addEventListener('click', () => emitirOImprimirRemitoDeVenta(b.dataset.id)));
    root.querySelectorAll('.rem-rotulo').forEach((b) => b.addEventListener('click', () => abrirEtiquetasDeVenta(b.dataset.id)));
    root.querySelectorAll('.rem-facturar').forEach((b) => b.addEventListener('click', () => {
      const v = state.ventas.find((x) => x.id === b.dataset.id);
      if (v) abrirModalComprobante({ venta: v, tipoInicial: 'factura_a' });
    }));
    root.querySelectorAll('.rem-entregado').forEach((b) => alTocar(b, async () => {
      try {
        await apiPost('remito_estado', { id: b.dataset.id, estado: 'entregado' });
        await cargarTodoErp();
        notify('Remito marcado como entregado', 'success');
      } catch (err) { notify(err.message, 'error'); }
    }));
    root.querySelectorAll('.rem-anular').forEach((b) => b.addEventListener('click', () => anularComprobante(b.dataset.id)));
  }

  /* ─────────────── Nota de Crédito por descuento de pago ─────────────── */
  function ncDescuentoDe(facturaId) {
    return indices().ncDescuento.get(facturaId);
  }

  // Sólo facturas emitidas sin bonificación y que todavía no tienen su NC
  function puedeNcDescuento(c) {
    return String(c.tipo || '').startsWith('factura_')
      && !(Number(c.descuentoPct) > 0)
      && !ncDescuentoDe(c.id);
  }

  function calcularNcDescuento(fac, pct) {
    const neto = r2((Number(fac.neto) || 0) * pct / 100);
    const ivaPct = Number(fac.ivaPct ?? state.config.ivaPct ?? 21);
    const iva = r2(neto * ivaPct / 100);
    const perc = r2(neto * (Number(fac.percepcionPct) || 0) / 100);
    return { neto, ivaPct, iva, perc, total: r2(neto + iva + perc) };
  }

  function abrirModalNcDescuento(facturaId) {
    const fac = state.comprobantes.find((x) => x.id === facturaId);
    if (!fac) return;
    const letra = String(fac.tipo).slice(-1).toUpperCase();

    abrirModal({
      title: `Nota de Crédito ${letra} por descuento de pago · Factura ${fac.numero}`,
      bodyHtml: `
        <p class="erp-panel-sub" style="margin-bottom:12px;">
          ${esc(fac.clienteNombre || '')} · Factura del ${fmtFecha(fac.fechaEmision)} · Neto ${money(fac.neto)} · Total ${money(fac.total)}<br>
          Pago a 30 días: <strong>${state.config.bonifPago30Pct ?? 27.75}%</strong> · Pago a 60 días: <strong>${state.config.bonifPago60Pct ?? 15}%</strong> · Tolerancia: <strong>${state.config.diasGraciaPago ?? 5} días</strong> · Después: sin descuento.
        </p>
        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="ncd-fecha">Fecha en que pagó</label>
            <input type="date" class="erp-input" id="ncd-fecha" value="${hoyISO()}" />
          </div>
          <div class="erp-field">
            <label>Días desde la factura</label>
            <div id="ncd-dias" style="font-weight:700; padding-top:8px;"></div>
          </div>
          <div class="erp-field">
            <label for="ncd-pct">Descuento (%)</label>
            <input type="number" step="0.01" min="0" max="100" class="erp-input" id="ncd-pct" />
          </div>
        </div>
        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="ncd-num">Número NC (vacío = correlativo)</label>
            <input type="text" class="erp-input" id="ncd-num" placeholder="Ej: 0004-00000123" />
          </div>
          <div class="erp-field">
            <label for="ncd-cae">CAE</label>
            <input type="text" class="erp-input" id="ncd-cae" placeholder="14 dígitos (opcional)" />
          </div>
          <div class="erp-field">
            <label for="ncd-vto">Vencimiento CAE</label>
            <input type="date" class="erp-input" id="ncd-vto" />
          </div>
        </div>
        <div id="ncd-prev" class="erp-num" style="padding:12px 14px; background:var(--erp-surface-2); border:1px solid var(--erp-border); border-radius:8px; font-size:0.86rem;"></div>`,
      footHtml: `
        <button type="button" class="erp-btn" id="ncd-cancel">Cancelar</button>
        <button type="button" class="erp-btn erp-btn--pri" id="ncd-ok">Emitir NC e imprimir</button>`,
      onMount: (body, foot) => {
        const inpFecha = body.querySelector('#ncd-fecha');
        const inpPct = body.querySelector('#ncd-pct');
        let pctManual = false;

        const render = () => {
          const dias = diasEntre(fac.fechaEmision, inpFecha.value);
          if (!pctManual) inpPct.value = pctDescuentoPorDias(dias);
          const pct = Number(inpPct.value) || 0;
          const t = calcularNcDescuento(fac, pct);
          const gr = Number(state.config.diasGraciaPago ?? 5);
          const enGracia = (dias > 30 && dias <= 30 + gr) || (dias > 60 && dias <= 60 + gr);
          body.querySelector('#ncd-dias').textContent = `${dias} días${enGracia ? ' (dentro de la tolerancia)' : ''}`;
          body.querySelector('#ncd-prev').innerHTML = pct > 0
            ? `<div>Bonificación ${pct}% s/ neto ${money(fac.neto)} = ${money(t.neto)} · IVA ${t.ivaPct}%: ${money(t.iva)}${t.perc > 0 ? ` · Percep.: ${money(t.perc)}` : ''}</div>
               <div style="font-size:1.1rem; font-weight:800; margin-top:2px;">Total NC: ${money(t.total)}</div>
               <div style="color:var(--erp-ink-muted); margin-top:2px;">El cliente paga ${money(r2(fac.total - t.total))} y se acredita ${money(t.total)} en su Cuenta Corriente.</div>`
            : '<strong>Fuera de plazo: no corresponde descuento.</strong>';
          foot.querySelector('#ncd-ok').disabled = !(pct > 0);
        };
        inpFecha.addEventListener('change', () => { pctManual = false; render(); });
        inpPct.addEventListener('input', () => { pctManual = true; render(); });
        render();

        foot.querySelector('#ncd-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#ncd-ok'), async () => {
          const btn = foot.querySelector('#ncd-ok');
          const pct = Number(inpPct.value) || 0;
          if (!(pct > 0)) return;
          btn.disabled = true;
          try {
            let nc;
            if (state.modoLocal) {
              const t = calcularNcDescuento(fac, pct);
              const dias = diasEntre(fac.fechaEmision, inpFecha.value);
              const concepto = `Bonificación por pago a ${Math.max(0, dias)} días (${String(pct).replace('.', ',')}%) s/ Factura ${fac.numero}`;
              nc = {
                ...fac,
                id: 'cmp_' + Date.now(),
                tipo: 'nota_credito_' + letra.toLowerCase(),
                motivo: 'descuento_pago',
                numero: body.querySelector('#ncd-num').value.trim() || `${fac.puntoVenta || state.config.puntoVenta || '0001'}-${String(state.comprobantes.length + 1).padStart(8, '0')}`,
                fechaEmision: hoyISO(),
                cae: soloDigitos(body.querySelector('#ncd-cae').value),
                vtoCae: body.querySelector('#ncd-vto').value,
                comprobanteAsociadoId: fac.id,
                comprobanteAsociadoNumero: fac.numero,
                items: [{ variantId: '', nombre: concepto, qty: 1, precio: t.neto, subtotal: t.neto }],
                subtotal: t.neto, descuentoPct: 0, descuentoMonto: 0, neto: t.neto,
                ivaPct: t.ivaPct, ivaMonto: t.iva, percepcionMonto: t.perc, total: t.total,
                observaciones: concepto,
              };
              state.comprobantes.unshift(nc);
              guardarLocal();
            } else {
              const r = await apiPost('nc_descuento_pago', {
                facturaId: fac.id,
                fechaPago: inpFecha.value,
                pct,
                numero: body.querySelector('#ncd-num').value.trim(),
                cae: body.querySelector('#ncd-cae').value.trim(),
                vtoCae: body.querySelector('#ncd-vto').value,
              });
              nc = r.comprobante;
              await cargarTodoErp();
            }
            cerrarModal();
            notify(`Nota de Crédito ${nc.numero} emitida por ${money(nc.total)}`, 'success');
            renderAll();
            if (global.ErpPrint) global.ErpPrint.imprimirComprobante(nc, state.config);
          } catch (err) {
            btn.disabled = false;
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  function exportarLibroIvaCsv(lista) {
    const filas = [['Fecha', 'Tipo', 'Punto Venta', 'Numero', 'Cliente', 'CUIT', 'CAE', 'Neto', 'IVA', 'Percepciones', 'Total']];
    lista.forEach((c) => {
      filas.push([
        c.fechaEmision || '',
        TIPOS_COMPROBANTE[c.tipo] || c.tipo,
        c.puntoVenta || '',
        c.numero || '',
        c.clienteNombre || '',
        c.clienteCuit || '',
        c.cae || '',
        Number(c.neto || 0).toFixed(2),
        Number(c.ivaMonto || 0).toFixed(2),
        Number(c.percepcionMonto || 0).toFixed(2),
        Number(c.total || 0).toFixed(2),
      ]);
    });
    descargarCsv(`libro-iva-distrijam-${hoyISO()}.csv`, filas);
  }

  function abrirModalComprobante(opts = {}) {
    const v = opts.venta || null;
    const cli = v ? (state.clientes[v.clienteClave] || {}) : {};
    let archivoSubido = '';

    abrirModal({
      title: v ? `Emitir / Registrar Comprobante · ${v.numero}` : 'Registrar o Emitir Comprobante',
      wide: true,
      bodyHtml: `
        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="cmp-tipo">Tipo de Comprobante</label>
            <select class="erp-select" id="cmp-tipo">
              <option value="factura_a"${opts.tipoInicial === 'factura_a' ? ' selected' : ''}>Factura A</option>
              <option value="factura_b">Factura B</option>
              <option value="factura_c">Factura C</option>
              <option value="nota_credito_a">Nota de Crédito A</option>
              <option value="nota_credito_b">Nota de Crédito B</option>
              <option value="nota_debito_a">Nota de Débito A</option>
              <option value="nota_debito_b">Nota de Débito B</option>
              <option value="remito_r">Remito interno</option>
              <option value="presupuesto_x">Presupuesto X</option>
            </select>
          </div>
          <div class="erp-field">
            <label for="cmp-numero">Número (vacío = correlativo auto.)</label>
            <input type="text" class="erp-input" id="cmp-numero" placeholder="Ej: 0001-00004521 o vacío" />
          </div>
          <div class="erp-field">
            <label for="cmp-fecha">Fecha de Emisión</label>
            <input type="date" class="erp-input" id="cmp-fecha" value="${hoyISO()}" />
          </div>
        </div>

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="cmp-cli-nom">Cliente / Razón Social *</label>
            <input type="text" class="erp-input" id="cmp-cli-nom" value="${esc(v ? v.clienteNombre : '')}" />
          </div>
          <div class="erp-field">
            <label for="cmp-cli-cuit">CUIT / CUIL</label>
            <input type="text" class="erp-input" id="cmp-cli-cuit" value="${esc(v ? v.clienteCuit : '')}" />
          </div>
          <div class="erp-field">
            <label for="cmp-venta-sel">Vincular con Venta</label>
            <select class="erp-select" id="cmp-venta-sel">
              <option value="">— Sin venta vinculada —</option>
              ${state.ventas.filter((x, i) => x.estadoLogistico !== 'anulado' && (i < 300 || (v && v.id === x.id))).map((x) => `<option value="${esc(x.id)}"${v && v.id === x.id ? ' selected' : ''}>${esc(x.numero)} · ${esc(x.clienteNombre)} (${money(x.total)})</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="erp-field" id="cmp-asoc-wrap" hidden>
          <label for="cmp-asoc">Factura asociada (la nota se imputa a su saldo)</label>
          <select class="erp-select" id="cmp-asoc"></select>
        </div>

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="cmp-cae">CAE (ARCA/AFIP, si es fiscal)</label>
            <input type="text" class="erp-input" id="cmp-cae" placeholder="14 dígitos (opcional)" />
          </div>
          <div class="erp-field">
            <label for="cmp-vto-cae">Vencimiento CAE</label>
            <input type="date" class="erp-input" id="cmp-vto-cae" />
          </div>
          <div class="erp-field">
            <label for="cmp-perc">Percepción IIBB ($)</label>
            <input type="number" step="0.01" min="0" class="erp-input" id="cmp-perc" value="${v ? (Number(v.percepcionMonto) || 0) : 0}" />
            <small id="cmp-perc-info" style="color:var(--erp-ink-muted);">${v && Number(v.percepcionPct) > 0 ? esc(`${v.percepcionJurisdiccion || ''} ${v.percepcionPct}% s/ neto`) : ''}</small>
          </div>
        </div>
        ${v && Number(v.descuentoPct) > 0 ? `<p style="font-size:0.8rem; margin:-4px 0 10px;">Bonificación en factura: <strong>${v.descuentoPct}%</strong> (${money(v.descuentoMonto)}) sobre subtotal ${money(v.subtotal)}.</p>` : ''}

        <div class="erp-field-row-3">
          <div class="erp-field">
            <label for="cmp-neto">Neto Gravado ($)</label>
            <input type="number" step="0.01" class="erp-input" id="cmp-neto" value="${v ? v.neto : 0}" />
          </div>
          <div class="erp-field">
            <label for="cmp-iva">IVA ($)</label>
            <input type="number" step="0.01" class="erp-input" id="cmp-iva" value="${v ? v.ivaMonto : 0}" />
          </div>
          <div class="erp-field">
            <label for="cmp-total">Total ($)</label>
            <input type="number" step="0.01" class="erp-input" id="cmp-total" value="${v ? v.total : 0}" />
          </div>
        </div>

        <div class="erp-field">
          <label for="cmp-file">Adjuntar PDF o imagen oficial (opcional, máx. 5 MB)</label>
          <input type="file" class="erp-input" id="cmp-file" accept="application/pdf,image/jpeg,image/png,image/webp" style="padding-top:6px;" />
          <small id="cmp-file-st" style="color:var(--erp-ink-muted);"></small>
        </div>

        <div style="display:flex; gap:16px; flex-wrap:wrap; margin-bottom:12px;">
          <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem;">
            <input type="checkbox" id="cmp-imputar-cc" ${v ? '' : 'checked'} /> Impactar en Cuenta Corriente (si es libre)
          </label>
          <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem;">
            <input type="checkbox" id="cmp-dev-stock" /> Devolver stock (solo Notas de Crédito)
          </label>
        </div>

        <div class="erp-field">
          <label for="cmp-obs">Observaciones</label>
          <textarea class="erp-textarea" id="cmp-obs"></textarea>
        </div>`,
      footHtml: `
        <button type="button" class="erp-btn" id="cmp-cancel">Cancelar</button>
        <button type="button" class="erp-btn erp-btn--pri" id="cmp-save">Guardar Comprobante</button>`,
      onMount: (body, foot) => {
        const recalc = () => {
          const neto = Number(body.querySelector('#cmp-neto').value) || 0;
          const iva = Number(body.querySelector('#cmp-iva').value) || 0;
          const perc = Number(body.querySelector('#cmp-perc').value) || 0;
          body.querySelector('#cmp-total').value = (neto + iva + perc).toFixed(2);
        };
        body.querySelector('#cmp-perc').addEventListener('input', recalc);
        body.querySelector('#cmp-neto').addEventListener('input', () => {
          const neto = Number(body.querySelector('#cmp-neto').value) || 0;
          body.querySelector('#cmp-iva').value = (neto * ((Number(state.config.ivaPct) || 21) / 100)).toFixed(2);
          recalc();
        });
        body.querySelector('#cmp-iva').addEventListener('input', recalc);

        // NC / ND: elegir la factura del cliente a la que se asocia
        const actualizarAsociada = () => {
          const tipo = body.querySelector('#cmp-tipo').value;
          const wrap = body.querySelector('#cmp-asoc-wrap');
          const esNota = tipo.startsWith('nota_');
          wrap.hidden = !esNota;
          if (!esNota) return;
          const clave = soloDigitos(body.querySelector('#cmp-cli-cuit').value);
          const letra = tipo.slice(-1);
          const sel = body.querySelector('#cmp-asoc');
          const previo = sel.value;
          const facturas = state.comprobantes.filter((c) => !c.anulado && c.tipo === `factura_${letra}`
            && (!clave || c.clienteClave === clave));
          sel.innerHTML = `<option value="">— Sin asociar (queda a cuenta) —</option>` + facturas.slice(0, 200).map((c) => {
            const est = estadoComprobante(c);
            return `<option value="${esc(c.id)}">${esc(c.numero)} · ${fmtFecha(c.fechaEmision)} · ${esc(c.clienteNombre || '')} · ${money(c.total)}${est.pendiente > 0.01 ? ` (debe ${money(est.pendiente)})` : ''}</option>`;
          }).join('');
          if (facturas.some((c) => c.id === previo)) sel.value = previo;
        };
        body.querySelector('#cmp-tipo').addEventListener('change', actualizarAsociada);
        body.querySelector('#cmp-cli-cuit').addEventListener('change', actualizarAsociada);
        body.querySelector('#cmp-asoc').addEventListener('change', (e) => {
          const fac = state.comprobantes.find((c) => c.id === e.target.value);
          if (!fac) return;
          if (!body.querySelector('#cmp-cli-nom').value.trim()) body.querySelector('#cmp-cli-nom').value = fac.clienteNombre || '';
          if (!body.querySelector('#cmp-cli-cuit').value.trim()) body.querySelector('#cmp-cli-cuit').value = fac.clienteCuit || '';
        });
        actualizarAsociada();

        body.querySelector('#cmp-venta-sel').addEventListener('change', (e) => {
          const selV = state.ventas.find((x) => x.id === e.target.value);
          if (!selV) return;
          body.querySelector('#cmp-cli-nom').value = selV.clienteNombre || '';
          body.querySelector('#cmp-cli-cuit').value = selV.clienteCuit || '';
          body.querySelector('#cmp-neto').value = selV.neto || 0;
          body.querySelector('#cmp-iva').value = selV.ivaMonto || 0;
          body.querySelector('#cmp-perc').value = selV.percepcionMonto || 0;
          body.querySelector('#cmp-total').value = selV.total || 0;
        });

        body.querySelector('#cmp-file').addEventListener('change', async (e) => {
          const f = e.target.files[0];
          const st = body.querySelector('#cmp-file-st');
          if (!f || state.modoLocal) return;
          st.textContent = 'Subiendo archivo…';
          const guardar = foot.querySelector('#cmp-save');
          guardar.disabled = true; // si se guardaba antes, el comprobante quedaba sin el adjunto
          try {
            const fd = new FormData();
            fd.append('archivo', f);
            const r = await fetch('api.php?a=comprobante_archivo', { method: 'POST', body: fd });
            const d = await r.json();
            if (!r.ok || !d.ok) throw new Error(d.error || 'Error');
            archivoSubido = d.archivo;
            st.textContent = `Archivo adjunto listo (${f.name})`;
          } catch (err) {
            st.textContent = `No se adjuntó: ${err.message}`;
          } finally {
            guardar.disabled = false;
          }
        });

        foot.querySelector('#cmp-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#cmp-save'), async () => {
          const selV = state.ventas.find((x) => x.id === body.querySelector('#cmp-venta-sel').value);
          const cliSel = state.clientes[soloDigitos(body.querySelector('#cmp-cli-cuit').value)] || cli;
          const desdeVenta = selV ? {
            subtotal: selV.subtotal,
            descuentoPct: selV.descuentoPct || 0,
            descuentoMonto: selV.descuentoMonto || 0,
            percepcionPct: selV.percepcionPct || 0,
            percepcionJurisdiccion: selV.percepcionJurisdiccion || '',
            vendedor: selV.vendedor || cliSel.vendedor || '',
            condicionVenta: selV.condicionVenta || 'ctacte',
            clienteTelefono: selV.clienteTelefono || cliSel.telefono || '',
          } : {};
          const payload = {
            ...desdeVenta,
            tipo: body.querySelector('#cmp-tipo').value,
            numero: body.querySelector('#cmp-numero').value.trim(),
            fechaEmision: body.querySelector('#cmp-fecha').value,
            clienteNombre: body.querySelector('#cmp-cli-nom').value.trim(),
            clienteCuit: body.querySelector('#cmp-cli-cuit').value.trim(),
            clienteClave: soloDigitos(body.querySelector('#cmp-cli-cuit').value),
            clienteCondicion: cliSel.condicion || '',
            clienteDireccion: cliSel.direccion || '',
            clienteLocalidad: cliSel.localidad || '',
            clienteProvincia: cliSel.provincia || '',
            clienteCodigo: cliSel.codigo || '',
            ventaId: selV ? selV.id : '',
            ventaNumero: selV ? selV.numero : '',
            items: selV ? selV.items : [],
            comprobanteAsociadoId: body.querySelector('#cmp-asoc-wrap').hidden ? '' : body.querySelector('#cmp-asoc').value,
            cae: body.querySelector('#cmp-cae').value.trim(),
            vtoCae: body.querySelector('#cmp-vto-cae').value,
            neto: Number(body.querySelector('#cmp-neto').value) || 0,
            ivaPct: Number(state.config.ivaPct || 21),
            ivaMonto: Number(body.querySelector('#cmp-iva').value) || 0,
            percepcionMonto: Number(body.querySelector('#cmp-perc').value) || 0,
            total: Number(body.querySelector('#cmp-total').value) || 0,
            archivo: archivoSubido,
            imputarCtaCte: body.querySelector('#cmp-imputar-cc').checked,
            devolverStock: body.querySelector('#cmp-dev-stock').checked,
            observaciones: body.querySelector('#cmp-obs').value.trim(),
          };

          if (!payload.clienteNombre) { notify('Falta el nombre del cliente.', 'error'); return; }
          if (!['remito_r', 'presupuesto_x'].includes(payload.tipo) && !(payload.total > 0)) { notify('El total tiene que ser mayor a cero.', 'error'); return; }
          try {
            let creado;
            if (state.modoLocal) {
              creado = { ...payload, id: 'cmp_' + Date.now(), numero: payload.numero || ('CMP-' + (state.comprobantes.length + 1)) };
              state.comprobantes.unshift(creado);
              guardarLocal();
            } else {
              const r = await apiPost('comprobante_crear', payload);
              creado = r.comprobante;
              await cargarTodoErp();
            }
            cerrarModal();
            notify(`Comprobante ${creado.numero} guardado`, 'success');
            renderAll();
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  /* ─────────────── VISTA 5: CLIENTES Y ESTADO DE CUENTAS ─────────────── */
  function renderClientes() {
    const root = document.getElementById('erp-clientes-root');
    if (!root) return;

    if (state.cliSeleccionado && state.clientes[state.cliSeleccionado]) {
      renderLegajoCliente(root, state.cliSeleccionado);
      return;
    }

    // Búsqueda por pestaña, como en el sistema anterior: nombre, código, CUIT o vendedor
    const camposBusqueda = (c, vend) => {
      switch (state.cliBuscarPor) {
        case 'nombre': return [c.nombre];
        case 'codigo': return [c.codigo];
        case 'cuit': return [c.cuit, c.clave];
        case 'vendedor': return [vend ? etiquetaVendedor(vend) : ''];
        default: return [c.codigo, c.nombre, c.cuit, c.clave, c.localidad, c.provincia, c.transporte, vend ? vend.nombre : ''];
      }
    };
    const todos = Object.entries(state.clientes).map(([clave, c]) => {
      const s = state.ctacte.saldos?.[clave] || { debe: 0, haber: 0, saldo: 0 };
      return { clave, ...c, saldo: Number(s.saldo) || 0, vend: vendedorDeCliente(c) };
    });
    const lista = todos.filter((c) => {
      if (state.cliSoloDeudores && c.saldo <= 0.01) return false;
      if (state.cliVendedor && claveVendedor(c.vend) !== state.cliVendedor) return false;
      if (state.cliProvincia && normProv(c.provincia) !== normProv(state.cliProvincia)) return false;
      return coincideBusqueda(camposBusqueda(c, c.vend), state.cliSearch);
    }).sort((a, b) => {
      if (state.cliOrden === 'saldo') return b.saldo - a.saldo || String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
      if (state.cliOrden === 'codigo') return (Number(a.codigo) || 1e12) - (Number(b.codigo) || 1e12) || String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es');
      return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
    });

    const totalDeuda = lista.reduce((s, c) => s + Math.max(0, c.saldo), 0);
    const provincias = [...new Set(todos.map((c) => String(c.provincia || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    const BUSCAR_POR = [['todo', 'Todo'], ['nombre', 'Nombre'], ['codigo', 'Código'], ['cuit', 'Doc. / CUIT'], ['vendedor', 'Vendedor']];
    const placeholder = {
      todo: 'Nombre, código, CUIT, localidad o vendedor',
      nombre: 'Razón social',
      codigo: 'Código de cliente',
      cuit: 'CUIT o DNI',
      vendedor: 'Código o nombre del vendedor',
    }[state.cliBuscarPor] || '';

    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Clientes y Cuentas Corrientes</h2>
            <p class="erp-panel-sub">Fichas, vendedor asignado, saldos en tiempo real y cobranzas con imputación.</p>
          </div>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <span class="erp-badge erp-badge--warn">Por cobrar: ${money(totalDeuda)}</span>
            <button type="button" class="erp-btn" id="erp-cli-csv">Exportar (CSV)</button>
            <button type="button" class="erp-btn erp-btn--pri" id="erp-cli-new">+ Nuevo Cliente</button>
          </div>
        </div>

        <div class="erp-seg" aria-label="Buscar por" style="margin-bottom:10px;">
          ${BUSCAR_POR.map(([k, l]) => `<button type="button" class="${state.cliBuscarPor === k ? 'active' : ''}" data-buscar="${k}">${l}</button>`).join('')}
        </div>
        <div class="erp-toolbar">
          <input type="search" class="erp-input" id="erp-cli-q" value="${esc(state.cliSearch)}" placeholder="${esc(placeholder)}" aria-label="Buscar clientes" />
          <select class="erp-select" id="erp-cli-vend" aria-label="Vendedor">
            <option value="">Todos los vendedores</option>
            ${vendedoresEnUso().map(([k, l]) => `<option value="${esc(k)}"${state.cliVendedor === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}
            <option value="sin"${state.cliVendedor === 'sin' ? ' selected' : ''}>Sin vendedor</option>
          </select>
          <select class="erp-select" id="erp-cli-prov" aria-label="Provincia">
            <option value="">Todas las provincias</option>
            ${provincias.map((p) => `<option value="${esc(p)}"${state.cliProvincia === p ? ' selected' : ''}>${esc(p)}</option>`).join('')}
          </select>
          <select class="erp-select" id="erp-cli-orden" aria-label="Orden">
            <option value="nombre"${state.cliOrden === 'nombre' ? ' selected' : ''}>Orden: razón social</option>
            <option value="codigo"${state.cliOrden === 'codigo' ? ' selected' : ''}>Orden: código</option>
            <option value="saldo"${state.cliOrden === 'saldo' ? ' selected' : ''}>Orden: mayor saldo</option>
          </select>
          <label class="erp-inline-lbl" style="cursor:pointer;">
            <input type="checkbox" id="erp-cli-deudores" ${state.cliSoloDeudores ? 'checked' : ''} /> Solo con saldo
          </label>
        </div>

        ${lista.length === 0
          ? `<div class="erp-empty"><strong>No hay clientes que coincidan</strong>Probá con otra pestaña de búsqueda o creá uno nuevo.</div>`
          : `<div class="erp-table-wrap"><table class="erp-table">
              <thead>
                <tr><th>Razón Social</th><th>CUIT</th><th>Vendedor</th><th>Teléfono</th><th>Localidad</th><th class="num">Saldo</th><th class="num">Acciones</th></tr>
              </thead>
              <tbody>
                ${lista.slice(0, tope('clientes')).map((c) => `<tr>
                  <td class="erp-cli"><button type="button" class="erp-link erp-cli-ver" data-clave="${esc(c.clave)}">${esc(c.nombre || 'Sin nombre')}</button><div class="erp-sub">${esc([c.codigo && 'Cód. ' + c.codigo, Number(c.descuentoHabitual) > 0 && `Bonif. ${c.descuentoHabitual}%`].filter(Boolean).join(' · '))}</div></td>
                  <td><span class="erp-mono erp-nb">${esc(c.cuit || c.clave)}</span><div class="erp-sub">${esc(c.condicion || '')}</div></td>
                  <td>${esc(c.vend ? c.vend.nombre : '—')}</td>
                  <td>${esc(c.telefono || '—')}</td>
                  <td>${esc(c.localidad || '—')}<div class="erp-sub">${esc(c.provincia || '')}</div></td>
                  <td class="num"><span class="erp-badge erp-badge--${c.saldo > 0.01 ? 'warn' : (c.saldo < -0.01 ? 'info' : 'ok')}">${money(c.saldo)}</span></td>
                  <td class="num erp-acciones">
                    <button type="button" class="erp-btn erp-btn--sm erp-cli-ver" data-clave="${esc(c.clave)}">Cta. Cte.</button>
                    <button type="button" class="erp-btn erp-btn--sm erp-cli-cobrar" data-clave="${esc(c.clave)}">Cobrar</button>
                    <button type="button" class="erp-btn erp-btn--sm erp-cli-edit" data-clave="${esc(c.clave)}">Ficha</button>
                  </td>
                </tr>`).join('')}
              </tbody>
            </table></div>
            ${pieLista('clientes', lista.length) || `<p class="erp-nota">${cuantos(lista.length, 'cliente', 'clientes')}.</p>`}`}
      </div>`;

    alBuscar('erp-cli-q', (v) => { state.cliSearch = v; });
    root.querySelectorAll('[data-buscar]').forEach((b) => b.addEventListener('click', () => {
      state.cliBuscarPor = b.dataset.buscar;
      renderVistaActiva();
      document.getElementById('erp-cli-q')?.focus();
    }));
    document.getElementById('erp-cli-vend')?.addEventListener('change', (e) => { state.cliVendedor = e.target.value; renderVistaActiva(); });
    document.getElementById('erp-cli-prov')?.addEventListener('change', (e) => { state.cliProvincia = e.target.value; renderVistaActiva(); });
    document.getElementById('erp-cli-orden')?.addEventListener('change', (e) => { state.cliOrden = e.target.value; renderVistaActiva(); });
    document.getElementById('erp-cli-deudores')?.addEventListener('change', (e) => { state.cliSoloDeudores = e.target.checked; renderVistaActiva(); });
    document.getElementById('erp-cli-new')?.addEventListener('click', () => abrirModalCliente());
    document.getElementById('erp-cli-csv')?.addEventListener('click', () => {
      const filas = [['Codigo', 'Razon social', 'CUIT', 'Condicion IVA', 'Vendedor', 'Telefono', 'Email', 'Direccion', 'Localidad', 'CP', 'Provincia', 'Transporte', 'Bonificacion %', 'Saldo']];
      lista.forEach((c) => filas.push([c.codigo || '', c.nombre || '', c.cuit || c.clave, c.condicion || '', c.vend ? etiquetaVendedor(c.vend) : '',
        c.telefono || '', c.email || '', c.direccion || '', c.localidad || '', c.cp || '', c.provincia || '', c.transporte || '',
        csvNum(c.descuentoHabitual), csvNum(c.saldo)]));
      descargarCsv(`clientes-distrijam-${hoyISO()}.csv`, filas);
    });

    root.querySelectorAll('.erp-cli-ver').forEach((b) => {
      b.addEventListener('click', () => { state.cliSeleccionado = b.dataset.clave; state.ccDesde = ''; state.ccHasta = ''; renderVistaActiva(); });
    });
    root.querySelectorAll('.erp-cli-cobrar').forEach((b) => b.addEventListener('click', () => abrirModalCobro(b.dataset.clave)));
    root.querySelectorAll('.erp-cli-edit').forEach((b) => b.addEventListener('click', () => abrirModalCliente(b.dataset.clave)));
  }

  /* ─────────────── Legajo: cuenta corriente con imputaciones ─────────────── */
  function renderLegajoCliente(root, clave) {
    const cli = state.clientes[clave];
    if (!cli) { state.cliSeleccionado = null; renderClientes(); return; }

    const movs = movsCtaCte()
      .filter((m) => m.clave === clave && !m.anulado)
      .sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')) || String(a.creado || '').localeCompare(String(b.creado || '')));

    // Saldo anterior al "desde": así el saldo acumulado del período es el real
    let saldoAcum = 0;
    let saldoAnterior = 0;
    let debeTotal = 0;
    let haberTotal = 0;
    const filas = [];
    movs.forEach((m) => {
      const monto = Number(m.monto) || 0;
      saldoAcum += m.tipo === 'debe' ? monto : -monto;
      const f = String(m.fecha || '').slice(0, 10);
      if (state.ccDesde && f < state.ccDesde) { saldoAnterior = saldoAcum; return; }
      if (state.ccHasta && f > state.ccHasta) return;
      if (m.tipo === 'debe') debeTotal += monto; else haberTotal += monto;
      filas.push({ ...m, saldoAcum });
    });
    const saldoActual = saldoAcum;
    const pendienteTotal = movs.filter((m) => m.tipo === 'debe').reduce((s, m) => s + (Number(m.saldoPendiente) || 0), 0);
    const creditoLibre = movs.reduce((s, m) => s + haberDisponible(m), 0);
    const hayImputable = creditoLibre > 0.01 && pendienteTotal > 0.01;

    const vend = vendedorDeCliente(cli);
    const reg = reglasComerciales(cli);
    const esAdmin = state.user.rol === 'admin';
    const puedeOperar = state.user.rol !== 'deposito';

    const reciboDe = (m) => { const c = indices().comp.get(m.comprobanteId); return c && c.tipo === 'recibo_x' ? c : undefined; };
    const detalleImputaciones = (m) => {
      if (m.tipo === 'haber') {
        return (m.imputaciones || []).map((im) => `${esc(im.comprobanteLabel || '')} ${money(im.monto)}`).join(' · ');
      }
      // Cargos: qué créditos lo cancelaron
      return movs.filter((h) => h.tipo === 'haber').flatMap((h) => (h.imputaciones || [])
        .filter((im) => im.movimientoId === m.id)
        .map((im) => `${esc(h.comprobanteLabel || '')} ${money(im.monto)}`)).join(' · ');
    };

    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div style="display:flex; align-items:center; gap:12px;">
            <button type="button" class="erp-btn erp-btn--sm" id="cli-volver">Volver a clientes</button>
            <div>
              <h2>${cli.codigo ? `<span class="erp-mono" style="color:var(--erp-ink-muted);">${esc(cli.codigo)}</span> ` : ''}${esc(cli.nombre)}</h2>
              <p class="erp-panel-sub">CUIT ${esc(cli.cuit || clave)} · ${esc(cli.condicion || 'Sin condición IVA')} · ${esc([cli.direccion, cli.localidad, cli.provincia].filter(Boolean).join(', '))}</p>
            </div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="erp-btn" id="cli-editar-leg">Ficha del cliente</button>
            ${puedeOperar ? `<button type="button" class="erp-btn erp-btn--pri" id="cli-cobrar-btn">+ Registrar Cobranza (Recibo X)</button>` : ''}
          </div>
        </div>

        <div class="erp-cli-strip">
          <span>Vendedor: <strong>${esc(vend ? etiquetaVendedor(vend) : 'Sin asignar')}</strong></span>
          <span>Bonificación: <strong>${reg.descuentoPct > 0 ? reg.descuentoPct : (Number(cli.descuentoHabitual) || 0)}%</strong></span>
          <span>Percepción: <strong>${reg.percepcionPct > 0 ? `${esc(reg.percepcionJurisdiccion)} ${reg.percepcionPct}%` : 'No aplica'}</strong></span>
          <span>Condición de venta: <strong>Cuenta corriente</strong></span>
          ${cli.transporte ? `<span>Transporte: <strong>${esc(cli.transporte)}</strong></span>` : ''}
        </div>

        <div class="erp-kpi-grid">
          <div class="erp-kpi"><div class="erp-kpi-lbl">Debe (período)</div><div class="erp-kpi-val">${money(debeTotal)}</div></div>
          <div class="erp-kpi erp-kpi--ok"><div class="erp-kpi-lbl">Haber (período)</div><div class="erp-kpi-val">${money(haberTotal)}</div></div>
          <div class="erp-kpi ${saldoActual > 0.01 ? 'erp-kpi--warn' : 'erp-kpi--ok'}"><div class="erp-kpi-lbl">Saldo actual</div><div class="erp-kpi-val">${money(saldoActual)}</div></div>
          <div class="erp-kpi ${creditoLibre > 0.01 ? 'erp-kpi--accent' : ''}"><div class="erp-kpi-lbl">Crédito sin imputar</div><div class="erp-kpi-val">${money(creditoLibre)}</div><div class="erp-kpi-meta">Recibos a cuenta y NC libres</div></div>
        </div>

        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px;">
          ${hayImputable && puedeOperar ? `<button type="button" class="erp-btn erp-btn--pri" id="cli-imp-auto" title="Aplica los créditos libres a los comprobantes más viejos">Imputar saldos automáticamente</button>` : ''}
          <button type="button" class="erp-btn" id="cli-print-cc">Imprimir resumen (A4)</button>
          ${puedeOperar ? `<button type="button" class="erp-btn" id="cli-enlace">Compartir estado de cuenta</button>` : ''}
          ${esAdmin ? `<button type="button" class="erp-btn" id="cli-ajuste-cc">Saldo inicial / Ajuste</button>` : ''}
        </div>

        <div class="erp-toolbar">
          <label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="cc-desde" value="${esc(state.ccDesde)}" /></label>
          <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="cc-hasta" value="${esc(state.ccHasta)}" /></label>
          ${state.ccDesde || state.ccHasta ? `<button type="button" class="erp-btn erp-btn--sm" id="cc-todo">Ver todo</button>` : ''}
        </div>

        ${filas.length === 0 && !state.ccDesde
          ? `<div class="erp-empty"><strong>Sin movimientos en Cuenta Corriente</strong>Al confirmar ventas o registrar cobranzas aparecerán aquí.</div>`
          : `<div class="erp-table-wrap"><table class="erp-table">
              <thead><tr><th>Fecha</th><th>Tipo</th><th>Comprobante</th><th>Concepto / Imputación</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th><th class="num">Pendiente</th><th>Estado</th><th class="num">Acciones</th></tr></thead>
              <tbody>
                ${[...filas].reverse().slice(0, tope('legajo')).map((m) => {
                  const esDebe = m.tipo === 'debe';
                  const libre = esDebe ? 0 : haberDisponible(m);
                  const pend = esDebe ? (Number(m.saldoPendiente) || 0) : 0;
                  const det = detalleImputaciones(m);
                  const rec = esDebe ? null : reciboDe(m);
                  const est = esDebe
                    ? (pend <= 0.01 ? ['ok', 'Cancelado'] : (pend < (Number(m.monto) || 0) - 0.01 ? ['info', 'Parcial'] : ['warn', 'Pendiente']))
                    : (libre > 0.01 ? ['info', (m.imputaciones || []).length ? 'Parcial' : 'A cuenta'] : ['ok', 'Aplicado']);
                  const acciones = [
                    !esDebe && libre > 0.01 && pendienteTotal > 0.01 && puedeOperar ? `<button type="button" class="erp-btn erp-btn--sm cc-imputar" data-id="${esc(m.id)}">Imputar</button>` : '',
                    !esDebe && (m.imputaciones || []).length && puedeOperar ? `<button type="button" class="erp-btn erp-btn--sm cc-desimp" data-id="${esc(m.id)}" title="Libera lo imputado: el crédito queda a cuenta">Desimputar</button>` : '',
                    rec && esAdmin ? `<button type="button" class="erp-btn erp-btn--sm erp-btn--danger cc-anulcob" data-id="${esc(rec.id)}">Anular cobranza</button>` : '',
                  ].filter(Boolean).join(' ');
                  return `<tr>
                    <td>${fmtFecha(m.fecha)}</td>
                    <td class="erp-sub">${esc(tipoDeMovimiento(m))}</td>
                    <td class="erp-mono"><strong>${esc(m.comprobanteLabel || '—')}</strong></td>
                    <td>${esc(m.concepto || '')}${det ? `<div class="erp-sub">${esDebe ? 'Cancelado con' : 'Aplicado a'}: ${det}</div>` : ''}</td>
                    <td class="num">${esDebe ? money(m.monto) : '—'}</td>
                    <td class="num">${!esDebe ? money(m.monto) : '—'}</td>
                    <td class="num"><strong>${money(m.saldoAcum)}</strong></td>
                    <td class="num">${esDebe ? (pend > 0.01 ? money(pend) : '—') : (libre > 0.01 ? `<span title="Sin imputar">${money(-libre)}</span>` : '—')}</td>
                    <td><span class="erp-badge erp-badge--${est[0]}">${est[1]}</span></td>
                    <td class="num erp-acciones">${acciones}</td>
                  </tr>`;
                }).join('')}
                ${state.ccDesde ? `<tr class="erp-row-saldo"><td>${fmtFecha(state.ccDesde)}</td><td colspan="5"><strong>Saldo anterior</strong></td><td class="num"><strong>${money(saldoAnterior)}</strong></td><td colspan="3"></td></tr>` : ''}
              </tbody>
            </table></div>${pieLista('legajo', filas.length)}`}
      </div>`;

    document.getElementById('cli-volver')?.addEventListener('click', () => { state.cliSeleccionado = null; renderVistaActiva(); });
    document.getElementById('cli-editar-leg')?.addEventListener('click', () => abrirModalCliente(clave));
    document.getElementById('cli-cobrar-btn')?.addEventListener('click', () => abrirModalCobro(clave));
    document.getElementById('cc-desde')?.addEventListener('change', (e) => { state.ccDesde = e.target.value; renderVistaActiva(); });
    document.getElementById('cc-hasta')?.addEventListener('change', (e) => { state.ccHasta = e.target.value; renderVistaActiva(); });
    document.getElementById('cc-todo')?.addEventListener('click', () => { state.ccDesde = ''; state.ccHasta = ''; renderVistaActiva(); });
    alTocar(document.getElementById('cli-imp-auto'), async () => {
      try {
        const r = await apiPost('ctacte_imputar', { clave });
        await cargarTodoErp();
        notify(`Imputado ${money(r.imputado || 0)}`, 'success');
      } catch (err) { notify(err.message, 'error'); }
    });
    document.getElementById('cli-print-cc')?.addEventListener('click', () => {
      if (!global.ErpPrint) return;
      global.ErpPrint.imprimirEstadoCuenta({
        empresa: state.config,
        cliente: cli,
        resumen: { debeTotal, haberTotal, saldoActual: filas.length ? filas[filas.length - 1].saldoAcum : saldoAnterior },
        movimientos: filas,
      });
    });
    document.getElementById('cli-enlace')?.addEventListener('click', () => abrirCompartirCuenta(clave, saldoActual));
    document.getElementById('cli-ajuste-cc')?.addEventListener('click', () => abrirModalAjusteCtaCte(clave));
    root.querySelectorAll('.cc-imputar').forEach((b) => b.addEventListener('click', () => abrirModalImputar(clave, b.dataset.id)));
    root.querySelectorAll('.cc-desimp').forEach((b) => alTocar(b, async () => {
      const m = movs.find((x) => x.id === b.dataset.id);
      if (!m || !await DJ.preguntar({ titulo: `Desimputar ${m.comprobanteLabel}`, texto: 'Lo aplicado vuelve a quedar a cuenta y los comprobantes, pendientes.', si: 'Desimputar' })) return;
      try {
        await apiPost('ctacte_desimputar', { haberId: m.id });
        await cargarTodoErp();
        notify('Imputación deshecha', 'success');
      } catch (err) { notify(err.message, 'error'); }
    }));
    root.querySelectorAll('.cc-anulcob').forEach((b) => b.addEventListener('click', () => anularCobranza(b.dataset.id)));
  }

  // Enlace para que el cliente vea su cuenta: vence a los 90 días y se puede cambiar si se filtró
  function abrirCompartirCuenta(clave, saldo) {
    const cli = state.clientes[clave] || {};
    abrirModal({
      title: `Estado de cuenta de ${cli.nombre || clave}`,
      bodyHtml: '<div id="ce-cont"><div class="erp-cargando" role="status">Preparando el enlace…</div></div>',
      footHtml: '<button type="button" class="erp-btn" id="ce-cambiar" style="margin-right:auto;" disabled>Anular y crear otro</button><button type="button" class="erp-btn" id="ce-cerrar">Cerrar</button>',
      onMount: (body, foot) => {
        const mostrar = (r) => {
          state.clientes[clave] = { ...state.clientes[clave], shareToken: r.shareToken, shareVence: r.shareVence };
          const url = new URL(`estado-cuenta.html?t=${encodeURIComponent(r.shareToken)}`, global.location.href).href;
          const tel = typeof global.cotNumeroWhatsApp === 'function' ? global.cotNumeroWhatsApp(cli.telefono) : '';
          const msg = `Hola ${cli.nombre || ''}, te compartimos tu resumen de cuenta corriente en ${state.config.empresa || 'Distrijam'}.\nSaldo actual: ${money(saldo)}\nPodés ver tus comprobantes y movimientos acá:\n${url}`;
          body.querySelector('#ce-cont').innerHTML = `
            <p class="erp-panel-sub">El cliente ve su saldo y sus comprobantes sin usuario ni contraseña. Cualquiera que tenga el enlace puede verlo.</p>
            <div class="erp-field"><label for="ce-url">Enlace</label><input type="text" class="erp-input erp-mono" id="ce-url" readonly value="${esc(url)}" /></div>
            <p class="erp-nota">Funciona hasta el ${fmtFecha(r.shareVence)}. Cada vez que lo compartís se renueva.</p>
            <div class="erp-fila-botones">
              <button type="button" class="erp-btn erp-btn--pri" id="ce-copiar">Copiar enlace</button>
              <a class="erp-btn erp-btn--wa" href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Abrir WhatsApp</a>
              <a class="erp-btn" href="${esc(url)}" target="_blank" rel="noopener">Ver como el cliente</a>
            </div>
            ${tel ? '' : '<p class="erp-nota">Este cliente no tiene teléfono cargado: WhatsApp te va a pedir elegir el contacto.</p>'}`;
          foot.querySelector('#ce-cambiar').disabled = false;
          body.querySelector('#ce-copiar').addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(url);
              notify('Enlace copiado', 'success');
            } catch (e) {
              body.querySelector('#ce-url').select();
              notify('No se pudo copiar solo: quedó seleccionado, copialo con Ctrl+C.', 'info');
            }
          });
        };
        foot.querySelector('#ce-cerrar').addEventListener('click', cerrarModal);
        alTocar(foot.querySelector('#ce-cambiar'), async () => {
          if (!await DJ.preguntar({ titulo: 'Anular el enlace actual', texto: 'El que ya mandaste deja de funcionar y se crea uno nuevo.', si: 'Anular y crear otro' })) return;
          mostrar(await apiPost('cliente_regenerar_token', { clave }));
          notify('El enlace anterior ya no funciona', 'success');
        });
        apiPost('cliente_enlace', { clave }).then(mostrar).catch((err) => { body.querySelector('#ce-cont').innerHTML = `<div class="erp-empty">${esc(err.message)}</div>`; });
      },
    });
  }

  // Imputar un crédito (recibo a cuenta o NC) a los comprobantes que el usuario elija
  function abrirModalImputar(clave, haberId) {
    const haber = movsCtaCte().find((m) => m.id === haberId);
    if (!haber) return;
    const disponible = haberDisponible(haber);
    const pendientes = movsCtaCte()
      .filter((m) => m.clave === clave && m.tipo === 'debe' && !m.anulado && Number(m.saldoPendiente) > 0.01)
      .sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')));
    // Sugerencia: del más viejo al más nuevo hasta agotar el crédito
    let resto = disponible;
    const sugerido = {};
    pendientes.forEach((p) => {
      const m = Math.min(resto, Number(p.saldoPendiente) || 0);
      if (m > 0.009) { sugerido[p.id] = r2(m); resto = r2(resto - m); }
    });
    const fmtImporte = (n) => (n ? String(r2(n)).replace('.', ',') : '');

    abrirModal({
      title: `Imputar ${haber.comprobanteLabel}`,
      wide: true,
      bodyHtml: `
        <p class="erp-panel-sub" style="margin-bottom:12px;">Disponible para imputar: <strong>${money(disponible)}</strong> · ${fmtFecha(haber.fecha)} · ${esc(haber.concepto || '')}</p>
        <div class="erp-table-wrap"><table class="erp-table">
          <thead><tr><th></th><th>Comprobante</th><th>Fecha</th><th class="num">Total</th><th class="num">Pendiente</th><th class="num">A imputar</th></tr></thead>
          <tbody>
            ${pendientes.map((p) => `<tr>
              <td><input type="checkbox" class="imp-chk" data-id="${esc(p.id)}" aria-label="Imputar a ${esc(p.comprobanteLabel)}" ${sugerido[p.id] ? 'checked' : ''} /></td>
              <td class="erp-mono">${esc(p.comprobanteLabel)}</td>
              <td>${fmtFecha(p.fecha)}</td>
              <td class="num">${money(p.monto)}</td>
              <td class="num"><strong>${money(p.saldoPendiente)}</strong></td>
              <td class="num"><input type="text" inputmode="decimal" class="erp-input imp-monto" data-id="${esc(p.id)}" data-max="${Number(p.saldoPendiente) || 0}" value="${fmtImporte(sugerido[p.id])}" aria-label="Importe para ${esc(p.comprobanteLabel)}" style="width:120px; text-align:right;" /></td>
            </tr>`).join('')}
          </tbody>
        </table></div>`,
      footHtml: `<strong id="imp-tot" class="erp-num" style="margin-right:auto;"></strong><button type="button" class="erp-btn" id="imp-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="imp-ok">Imputar</button>`,
      onMount: (body, foot) => {
        const leerMonto = (inp) => Math.max(0, Number(String(inp.value).trim().replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0);
        const inputDe = (id) => [...body.querySelectorAll('.imp-monto')].find((x) => x.dataset.id === id);
        const seleccion = () => [...body.querySelectorAll('.imp-chk:checked')].map((chk) => {
          const inp = inputDe(chk.dataset.id);
          return { id: chk.dataset.id, monto: r2(Math.min(leerMonto(inp), Number(inp.dataset.max) || 0)) };
        }).filter((x) => x.monto > 0);
        const upd = () => {
          const tot = r2(seleccion().reduce((s, x) => s + x.monto, 0));
          const el = foot.querySelector('#imp-tot');
          el.textContent = `A imputar: ${money(tot)} de ${money(disponible)}`;
          el.style.color = tot > disponible + 0.009 ? 'var(--erp-danger)' : '';
          foot.querySelector('#imp-ok').disabled = tot <= 0 || tot > disponible + 0.009;
        };
        body.querySelectorAll('.imp-chk').forEach((chk) => chk.addEventListener('change', () => {
          const inp = inputDe(chk.dataset.id);
          if (!chk.checked) { inp.value = ''; upd(); return; }
          if (!leerMonto(inp)) {
            const usado = seleccion().reduce((s, x) => s + x.monto, 0);
            inp.value = fmtImporte(Math.min(Number(inp.dataset.max) || 0, Math.max(0, disponible - usado)));
          }
          upd();
        }));
        body.querySelectorAll('.imp-monto').forEach((inp) => inp.addEventListener('input', () => {
          const chk = [...body.querySelectorAll('.imp-chk')].find((x) => x.dataset.id === inp.dataset.id);
          chk.checked = leerMonto(inp) > 0;
          upd();
        }));
        upd();
        foot.querySelector('#imp-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#imp-ok'), async () => {
          const debes = seleccion();
          if (!debes.length) return;
          try {
            const r = await apiPost('ctacte_imputar', { haberId, debes });
            await cargarTodoErp();
            cerrarModal();
            notify(`Imputado ${money(r.imputado || debes.reduce((s, x) => s + x.monto, 0))}`, 'success');
          } catch (err) { notify(err.message, 'error'); }
        });
      },
    });
  }

  /* ─────────────── Ficha del cliente (Datos generales / de venta / otros tributos) ─────────────── */
  function proximoCodigoCliente() {
    const max = Object.values(state.clientes).reduce((m, c) => Math.max(m, parseInt(c.codigo, 10) || 0), 0);
    return String(max + 1);
  }

  function abrirModalCliente(clave = '') {
    const c = clave ? (state.clientes[clave] || {}) : {};
    const vendActual = vendedorDeCliente(c);
    const hayVendedores = listaVendedores().length > 0;
    const jurisdicciones = Object.keys(state.config.percepcionesIibb || {});
    let eleccionPerc = String(c.percepcion || '').trim();
    if (!eleccionPerc && c.exentoPercepcion) eleccionPerc = 'no';
    const codigoInicial = c.codigo || (clave ? '' : proximoCodigoCliente());

    abrirModal({
      title: clave ? `Ficha del cliente · ${c.nombre || clave}` : 'Nuevo Cliente',
      wide: true,
      bodyHtml: `
        <div class="erp-seg" style="margin-bottom:14px;">
          <button type="button" class="active" data-mtab="gen">Datos generales</button>
          <button type="button" data-mtab="venta">Datos de venta</button>
          <button type="button" data-mtab="trib">Otros tributos</button>
        </div>

        <div data-mpanel="gen">
          <div class="erp-field-row-3">
            <div class="erp-field"><label for="mcli-cod">Código</label><input type="text" class="erp-input erp-mono" id="mcli-cod" value="${esc(codigoInicial)}" maxlength="20" /></div>
            <div class="erp-field"><label for="mcli-nom">Razón Social *</label><input type="text" class="erp-input" id="mcli-nom" value="${esc(c.nombre || '')}" /></div>
            <div class="erp-field"><label for="mcli-cuit">CUIT / CUIL / DNI *</label><input type="text" class="erp-input" id="mcli-cuit" value="${esc(c.cuit || clave)}" ${clave ? 'readonly' : ''} /></div>
          </div>
          <div class="erp-field-row-3">
            <div class="erp-field"><label for="mcli-iva">Condición IVA</label>
              <select class="erp-select" id="mcli-iva">
                ${['Responsable Inscripto', 'Monotributo', 'Exento', 'Consumidor Final', 'No Responsable'].map((o) => `<option value="${o}"${c.condicion === o ? ' selected' : ''}>${o}</option>`).join('')}
              </select>
            </div>
            <div class="erp-field"><label for="mcli-tel">Teléfono / WhatsApp</label><input type="text" class="erp-input" id="mcli-tel" value="${esc(c.telefono || '')}" /></div>
            <div class="erp-field"><label for="mcli-email">Email</label><input type="email" class="erp-input" id="mcli-email" value="${esc(c.email || '')}" /></div>
          </div>
          <div class="erp-field-row-3">
            <div class="erp-field"><label for="mcli-dir">Domicilio</label><input type="text" class="erp-input" id="mcli-dir" value="${esc(c.direccion || '')}" /></div>
            <div class="erp-field"><label for="mcli-loc">Localidad</label><input type="text" class="erp-input" id="mcli-loc" value="${esc(c.localidad || '')}" /></div>
            <div class="erp-field-row" style="margin:0;">
              <div class="erp-field"><label for="mcli-cp">C.P.</label><input type="text" class="erp-input" id="mcli-cp" value="${esc(c.cp || '')}" maxlength="10" /></div>
              <div class="erp-field"><label for="mcli-prov">Provincia</label><input type="text" class="erp-input" id="mcli-prov" list="mcli-prov-list" value="${esc(c.provincia || '')}" /></div>
            </div>
          </div>
          <datalist id="mcli-prov-list">${PROVINCIAS_AR.map((p) => `<option value="${esc(p)}"></option>`).join('')}</datalist>
          <div class="erp-field"><label for="mcli-notas">Notas internas</label><textarea class="erp-textarea" id="mcli-notas">${esc(c.notas || '')}</textarea></div>
        </div>

        <div data-mpanel="venta" hidden>
          <div class="erp-field-row-3">
            <div class="erp-field"><label for="${hayVendedores ? 'mcli-vend' : 'mcli-vend-txt'}">Vendedor</label>
              ${hayVendedores
                ? `<select class="erp-select" id="mcli-vend">${opcionesVendedor(vendActual && vendActual.codigo)}</select>`
                : `<input type="text" class="erp-input" id="mcli-vend-txt" value="${esc(c.vendedor || '')}" /><small style="color:var(--erp-ink-muted);">Cargá los vendedores con su comisión en Configuración.</small>`}
            </div>
            <div class="erp-field"><label for="mcli-dto">Bonificación habitual (%)</label><input type="text" inputmode="decimal" class="erp-input" id="mcli-dto" value="${esc(String(c.descuentoHabitual || 0).replace('.', ','))}" /><small style="color:var(--erp-ink-muted);">Se aplica y discrimina en cada venta.</small></div>
            <div class="erp-field"><label>Condición de venta</label><input type="text" class="erp-input" value="Cuenta corriente" readonly /></div>
          </div>
          <div class="erp-field-row">
            <div class="erp-field"><label for="mcli-dirent">Dirección de entrega (si difiere)</label><input type="text" class="erp-input" id="mcli-dirent" value="${esc(c.direccionEntrega || '')}" /></div>
            <div class="erp-field"><label for="mcli-transp">Transporte / Expreso habitual</label><input type="text" class="erp-input" id="mcli-transp" value="${esc(c.transporte || '')}" /></div>
          </div>
          <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem;">
            <input type="checkbox" id="mcli-pago30" ${c.bonifPago30 ? 'checked' : ''} /> Paga a 30 días seguro (bonificación ${state.config.bonifPago30Pct ?? 27.75}% en la factura)
          </label>
        </div>

        <div data-mpanel="trib" hidden>
          <div class="erp-field-row">
            <div class="erp-field"><label for="mcli-perc">Aplicar percepción DGR (IIBB)</label>
              <select class="erp-select" id="mcli-perc">
                <option value=""${eleccionPerc === '' ? ' selected' : ''}>Automática según la provincia del cliente</option>
                <option value="no"${eleccionPerc === 'no' ? ' selected' : ''}>No aplicar (excluido / con certificado)</option>
                ${jurisdicciones.map((j) => `<option value="${esc(j)}"${eleccionPerc !== '' && eleccionPerc !== 'no' && normProv(eleccionPerc) === normProv(j) ? ' selected' : ''}>Aplicar siempre: ${esc(j)} ${state.config.percepcionesIibb[j]}%</option>`).join('')}
              </select>
            </div>
            <div class="erp-field"><label for="mcli-perc-concepto">Concepto que se aplica</label><input type="text" class="erp-input" id="mcli-perc-concepto" readonly /></div>
          </div>
        </div>

        <div id="mcli-regla" class="erp-cli-strip" style="margin-top:12px;"></div>`,
      footHtml: `<button type="button" class="erp-btn" id="mcli-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="mcli-save">Guardar Cliente</button>`,
      onMount: (body, foot) => {
        body.querySelectorAll('[data-mtab]').forEach((b) => b.addEventListener('click', () => {
          body.querySelectorAll('[data-mtab]').forEach((x) => x.classList.toggle('active', x === b));
          body.querySelectorAll('[data-mpanel]').forEach((p) => { p.hidden = p.dataset.mpanel !== b.dataset.mtab; });
        }));
        const leerDto = () => Math.min(100, Math.max(0, Number(String(body.querySelector('#mcli-dto').value).replace(',', '.')) || 0));
        const verRegla = () => {
          const reg = reglasComerciales({
            provincia: body.querySelector('#mcli-prov').value,
            bonifPago30: body.querySelector('#mcli-pago30').checked,
            percepcion: body.querySelector('#mcli-perc').value,
          });
          const bonif = reg.descuentoPct > 0 ? reg.descuentoPct : leerDto();
          body.querySelector('#mcli-perc-concepto').value = reg.percepcionPct > 0
            ? `Percepción IIBB ${reg.percepcionJurisdiccion} ${reg.percepcionPct}% s/ neto`
            : 'Sin percepción';
          body.querySelector('#mcli-regla').innerHTML = `<span>Al facturar: bonificación <strong>${bonif}%</strong></span><span>Percepción: <strong>${reg.percepcionPct > 0 ? `${esc(reg.percepcionJurisdiccion)} ${reg.percepcionPct}%` : 'no aplica'}</strong></span>`;
        };
        ['#mcli-prov', '#mcli-pago30', '#mcli-perc', '#mcli-dto'].forEach((sel) => {
          body.querySelector(sel).addEventListener('input', verRegla);
          body.querySelector(sel).addEventListener('change', verRegla);
        });
        verRegla();
        foot.querySelector('#mcli-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#mcli-save'), async () => {
          const cuit = body.querySelector('#mcli-cuit').value.trim();
          const k = clave || soloDigitos(cuit);
          const nombre = body.querySelector('#mcli-nom').value.trim();
          if (!k || !nombre) { notify('Completá Razón Social y un CUIT/DNI válido.', 'error'); return; }
          const codigo = body.querySelector('#mcli-cod').value.trim();
          const repetido = codigo && Object.entries(state.clientes).find(([kk, x]) => kk !== k && String(x.codigo || '').trim() === codigo);
          if (repetido) { notify(`El código ${codigo} ya es de ${repetido[1].nombre}.`, 'error'); return; }
          const selVend = body.querySelector('#mcli-vend');
          const vendSel = selVend ? vendedorPorId(selVend.value) : null;
          const percepcion = body.querySelector('#mcli-perc').value;
          const payload = {
            clave: k, cuit, nombre, codigo,
            condicion: body.querySelector('#mcli-iva').value,
            telefono: body.querySelector('#mcli-tel').value.trim(),
            email: body.querySelector('#mcli-email').value.trim(),
            vendedorId: vendSel ? vendSel.codigo : 0,
            vendedor: selVend ? (vendSel ? vendSel.nombre : '') : body.querySelector('#mcli-vend-txt').value.trim(),
            direccion: body.querySelector('#mcli-dir').value.trim(),
            localidad: body.querySelector('#mcli-loc').value.trim(),
            cp: body.querySelector('#mcli-cp').value.trim(),
            provincia: body.querySelector('#mcli-prov').value.trim(),
            direccionEntrega: body.querySelector('#mcli-dirent').value.trim(),
            transporte: body.querySelector('#mcli-transp').value.trim(),
            descuentoHabitual: leerDto(),
            bonifPago30: body.querySelector('#mcli-pago30').checked,
            percepcion,
            exentoPercepcion: percepcion === 'no',
            notas: body.querySelector('#mcli-notas').value.trim(),
          };
          try {
            if (state.modoLocal) {
              state.clientes[k] = { ...state.clientes[k], ...payload, shareToken: state.clientes[k]?.shareToken || ('local' + Date.now()) };
              guardarLocal();
            } else {
              await apiPost('clientes', payload);
              await cargarTodoErp();
            }
            cerrarModal();
            notify('Cliente guardado', 'success');
            renderAll();
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  function abrirModalAjusteCtaCte(clave) {
    abrirModal({
      title: 'Cargar Saldo Inicial / Ajuste de Cuenta',
      bodyHtml: `
        <div class="erp-field-row">
          <div class="erp-field"><label>Tipo de Movimiento</label>
            <select class="erp-select" id="aj-tipo">
              <option value="debe">Cargo / Saldo Deudor (Debe)</option>
              <option value="haber">Crédito a favor (Haber)</option>
            </select>
          </div>
          <div class="erp-field"><label>Importe ($)</label><input type="number" step="0.01" min="0.01" class="erp-input" id="aj-monto" /></div>
        </div>
        <div class="erp-field"><label>Concepto</label><input type="text" class="erp-input" id="aj-concepto" value="Saldo inicial histórico" /></div>`,
      footHtml: `<button type="button" class="erp-btn" id="aj-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="aj-ok">Guardar Ajuste</button>`,
      onMount: (body, foot) => {
        foot.querySelector('#aj-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#aj-ok'), async () => {
          const monto = Number(body.querySelector('#aj-monto').value) || 0;
          if (monto <= 0) { notify('Ingresá un importe mayor a cero.', 'error'); return; }
          try {
            await apiPost('ctacte_ajuste', {
              clave,
              tipo: body.querySelector('#aj-tipo').value,
              monto,
              concepto: body.querySelector('#aj-concepto').value.trim(),
            });
            await cargarTodoErp();
            cerrarModal();
            notify('Ajuste registrado', 'success');
            renderAll();
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  function abrirModalCobro(clave) {
    const cli = state.clientes[clave] || {};
    const pendientes = (state.ctacte.movimientos || [])
      .filter((m) => m.clave === clave && m.tipo === 'debe' && !m.anulado && Number(m.saldoPendiente) > 0)
      .sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')));
    const creditoLibre = movsCtaCte().filter((m) => m.clave === clave).reduce((s, m) => s + haberDisponible(m), 0);
    const medios = [{ medio: 'efectivo', monto: '', referencia: '', banco: '', numeroCheque: '', fechaCobroCheque: '' }];

    abrirModal({
      title: `Registrar Cobranza (Recibo X) · ${cli.codigo ? cli.codigo + ' · ' : ''}${cli.nombre || clave}`,
      wide: true,
      bodyHtml: `
        <div id="cob-pend-wrap" style="margin-bottom:14px;">
          ${pendientes.length ? `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
              <span style="font-size:0.78rem; font-weight:700; color:var(--erp-ink-dim);">Comprobantes con saldo pendiente (marcá los que cancela este recibo):</span>
              <span style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="erp-btn erp-btn--sm" id="cob-marcar">Marcar o desmarcar todos</button>
                <button type="button" class="erp-btn erp-btn--sm" id="cob-completar" title="Pone en el primer medio de pago el total de lo marcado">Completar importe con lo marcado</button>
              </span>
            </div>
            ${creditoLibre > 0.01 ? `<div class="erp-cli-strip" style="margin-bottom:8px;"><span>El cliente tiene <strong>${money(creditoLibre)}</strong> de crédito sin imputar: podés aplicarlo desde su cuenta corriente con «Imputar».</span></div>` : ''}
            <div class="erp-table-wrap"><table class="erp-table">
              <thead><tr><th></th><th>Comprobante</th><th>Fecha</th><th class="num">Total</th><th class="num">Pendiente</th></tr></thead>
              <tbody>
                ${pendientes.map((p) => `<tr>
                  <td><input type="checkbox" class="cob-imp-chk" value="${esc(p.id)}" aria-label="Cancelar ${esc(p.comprobanteLabel)}" data-pend="${Number(p.saldoPendiente) || 0}" checked /></td>
                  <td class="erp-mono">${esc(p.comprobanteLabel)}</td>
                  <td>${fmtFecha(p.fecha)}</td>
                  <td class="num">${money(p.monto)}</td>
                  <td class="num"><strong>${money(p.saldoPendiente)}</strong></td>
                </tr>`).join('')}
              </tbody>
            </table></div>
            <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem; margin-top:8px;">
              <input type="checkbox" id="cob-solo-sel" /> Imputar solo a los marcados (lo que sobre queda a cuenta)
            </label>
            <small style="color:var(--erp-ink-muted);">Sin tildar: primero se cancelan los marcados y, si sobra, los más viejos.</small>` : '<div style="font-size:0.82rem; color:var(--erp-ink-muted);">Sin cargos pendientes: el cobro quedará como pago a cuenta.</div>'}
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="font-size:0.84rem;">Medios de Pago</strong>
          <button type="button" class="erp-btn erp-btn--sm" id="cob-add-mp">+ Agregar Medio</button>
        </div>
        <div id="cob-mps"></div>

        <div class="erp-field" style="margin-top:10px;">
          <label>Observaciones del Recibo</label>
          <input type="text" class="erp-input" id="cob-obs" placeholder="Opcional" />
        </div>`,
      footHtml: `<strong id="cob-tot-lbl" class="erp-num" style="margin-right:auto;">Total Recibo: $ 0,00</strong><button type="button" class="erp-btn" id="cob-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="cob-save">Emitir Recibo X</button>`,
      onMount: (body, foot) => {
        const renderMedios = () => {
          const cont = body.querySelector('#cob-mps');
          setTimeout(() => nombrarCampos(cont));
          cont.innerHTML = medios.map((m, i) => `
            <div style="padding:10px; border:1px solid var(--erp-border); border-radius:8px; margin-bottom:8px; background:var(--erp-surface-2);">
              <div class="erp-field-row-3">
                <div class="erp-field" style="margin:0;">
                  <label>Medio</label>
                  <select class="erp-select cob-mp-tipo" data-i="${i}">
                    <option value="efectivo"${m.medio === 'efectivo' ? ' selected' : ''}>Efectivo</option>
                    <option value="banco"${m.medio === 'banco' ? ' selected' : ''}>Transferencia / Banco</option>
                    <option value="mercadopago"${m.medio === 'mercadopago' ? ' selected' : ''}>Mercado Pago</option>
                    <option value="cheques"${m.medio === 'cheques' ? ' selected' : ''}>Cheque</option>
                  </select>
                </div>
                <div class="erp-field" style="margin:0;">
                  <label>Importe ($)</label>
                  <input type="number" step="0.01" min="0" class="erp-input cob-mp-monto" data-i="${i}" value="${m.monto}" placeholder="0,00" />
                </div>
                <div class="erp-field" style="margin:0;">
                  <label>Referencia / Comprobante</label>
                  <input type="text" class="erp-input cob-mp-ref" data-i="${i}" value="${esc(m.referencia)}" placeholder="Opcional" />
                </div>
              </div>
              ${m.medio === 'cheques' ? `
                <div class="erp-field-row-3" style="margin-top:8px;">
                  <div class="erp-field" style="margin:0;"><label>Banco</label><input type="text" class="erp-input cob-mp-bco" data-i="${i}" value="${esc(m.banco)}" /></div>
                  <div class="erp-field" style="margin:0;"><label>N° Cheque</label><input type="text" class="erp-input cob-mp-nch" data-i="${i}" value="${esc(m.numeroCheque)}" /></div>
                  <div class="erp-field" style="margin:0;"><label>Fecha de Cobro</label><input type="date" class="erp-input cob-mp-fch" data-i="${i}" value="${esc(m.fechaCobroCheque || hoyISO())}" /></div>
                </div>` : ''}
            </div>`).join('');

          const updTotal = () => {
            const sum = medios.reduce((s, x) => s + (Number(x.monto) || 0), 0);
            foot.querySelector('#cob-tot-lbl').textContent = `Total Recibo: ${money(sum)}`;
          };
          updTotal();

          cont.querySelectorAll('.cob-mp-tipo').forEach((s) => s.addEventListener('change', () => { medios[Number(s.dataset.i)].medio = s.value; renderMedios(); }));
          cont.querySelectorAll('.cob-mp-monto').forEach((inp) => inp.addEventListener('input', () => { medios[Number(inp.dataset.i)].monto = inp.value; updTotal(); }));
          cont.querySelectorAll('.cob-mp-ref').forEach((inp) => inp.addEventListener('input', () => { medios[Number(inp.dataset.i)].referencia = inp.value; }));
          cont.querySelectorAll('.cob-mp-bco').forEach((inp) => inp.addEventListener('input', () => { medios[Number(inp.dataset.i)].banco = inp.value; }));
          cont.querySelectorAll('.cob-mp-nch').forEach((inp) => inp.addEventListener('input', () => { medios[Number(inp.dataset.i)].numeroCheque = inp.value; }));
          cont.querySelectorAll('.cob-mp-fch').forEach((inp) => inp.addEventListener('input', () => { medios[Number(inp.dataset.i)].fechaCobroCheque = inp.value; }));
        };

        renderMedios();
        body.querySelector('#cob-marcar')?.addEventListener('click', () => {
          const chks = [...body.querySelectorAll('.cob-imp-chk')];
          const todos = chks.every((c) => c.checked);
          chks.forEach((c) => { c.checked = !todos; });
        });
        body.querySelector('#cob-completar')?.addEventListener('click', () => {
          const tot = r2([...body.querySelectorAll('.cob-imp-chk:checked')].reduce((s, c) => s + (Number(c.dataset.pend) || 0), 0));
          if (tot <= 0) { notify('Marcá al menos un comprobante.', 'info'); return; }
          const otros = medios.slice(1).reduce((s, x) => s + (Number(x.monto) || 0), 0);
          medios[0].monto = String(Math.max(0, r2(tot - otros)));
          renderMedios();
        });
        body.querySelector('#cob-add-mp').addEventListener('click', () => {
          medios.push({ medio: 'banco', monto: '', referencia: '', banco: '', numeroCheque: '', fechaCobroCheque: '' });
          renderMedios();
        });
        foot.querySelector('#cob-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#cob-save'), async () => {
          const validos = medios.filter((m) => Number(m.monto) > 0);
          if (!validos.length) { notify('Ingresá al menos un importe mayor a cero.', 'error'); return; }
          const imps = [...body.querySelectorAll('.cob-imp-chk:checked')].map((c) => c.value);
          try {
            const res = await apiPost('ctacte_cobro', {
              clave,
              clienteNombre: cli.nombre || '',
              mediosPago: validos,
              imputaciones: imps,
              soloSeleccionados: !!body.querySelector('#cob-solo-sel')?.checked,
              observaciones: body.querySelector('#cob-obs').value.trim(),
            });
            await cargarTodoErp();
            cerrarModal();
            notify(`Recibo ${res.recibo?.numero || ''} emitido`, 'success');
            renderAll();
            if (res.recibo && global.ErpPrint && await DJ.preguntar({ titulo: `Recibo ${res.recibo.numero} emitido`, texto: `${cli.nombre || ''} · ${money(res.recibo.total)}`, si: 'Imprimir', no: 'Ahora no' })) {
              global.ErpPrint.imprimirComprobante(res.recibo, state.config);
            }
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  /* ─────────────── VISTA 6: STOCK E INVENTARIO ─────────────── */
  function getStock(vid) {
    const s = state.stock[vid];
    return s ? (Number(s.actual) || 0) : 0;
  }

  // Valores distintos de un atributo de artículo (rubro, marca...), ordenados
  function valoresAtributo(campo, filtro = null) {
    const set = new Set();
    state.variantes.forEach((v) => {
      const a = atributosArticulo(v.variantId);
      if (filtro && !filtro(a, v)) return;
      if (a[campo]) set.add(a[campo]);
    });
    return [...set].sort((x, y) => x.localeCompare(y, 'es'));
  }

  const TIPOS_MOV_STOCK = { ingreso: 'Ingreso', ajuste_absoluto: 'Conteo', merma: 'Merma', egreso_venta: 'Venta', anulacion_venta: 'Venta anulada', devolucion: 'Devolución' };

  function renderStock() {
    const root = document.getElementById('erp-stock-root');
    if (!root) return;

    const esAdmin = state.user.rol === 'admin';
    const puedeEditar = esAdmin || state.user.rol === 'deposito';
    const verPrecios = state.user.rol !== 'deposito';

    const rows = state.variantes.filter((v) => {
      const a = atributosArticulo(v.variantId);
      if (state.stkRubro && a.rubro !== state.stkRubro) return false;
      if (state.stkMarca && a.marca !== state.stkMarca) return false;
      const s = state.stock[v.variantId] || { actual: 0, minimo: 0 };
      if (state.stkFiltro === 'bajo' && !(s.minimo > 0 && s.actual <= s.minimo)) return false;
      if (state.stkFiltro === 'sin' && s.actual > 0) return false;
      if (state.stkFiltro === 'con' && s.actual <= 0) return false;
      if (state.stkFiltro === 'sinprecio' && Number(state.precios[v.variantId]) > 0) return false;
      return coincideBusqueda(camposArticulo(v), state.stkSearch);
    });
    // Con búsqueda: primero el código exacto y los que empiezan con lo escrito
    if (state.stkSearch.trim()) {
      const nq = normTxt(state.stkSearch).trim();
      const peso = (v) => { const c = normTxt(v.variantId); return c === nq ? 0 : (c.startsWith(nq) ? 1 : 2); };
      rows.sort((a, b) => peso(a) - peso(b));
    }

    const totalConStock = state.variantes.filter((v) => getStock(v.variantId) > 0).length;
    const bajoMin = state.variantes.filter((v) => {
      const s = state.stock[v.variantId];
      return s && s.minimo > 0 && s.actual <= s.minimo;
    }).length;
    const valorizado = state.variantes.reduce((sum, v) => {
      const s = state.stock[v.variantId];
      if (!s || s.actual <= 0) return sum;
      const ref = Number(s.costo) > 0 ? Number(s.costo) : (Number(state.precios[v.variantId]) || 0);
      return sum + s.actual * ref;
    }, 0);
    const movsVistos = state.stkTab === 'movs' ? (state.stockMovs || []).filter((m) => coincideBusqueda([m.variantId, (state.variantesMap[m.variantId] || {}).nombre, m.referencia, m.usuario], state.stkMovSearch || '')) : [];
    const rubros = valoresAtributo('rubro');
    const marcas = valoresAtributo('marca', state.stkRubro ? (a) => a.rubro === state.stkRubro : null);

    root.innerHTML = `
      <div class="erp-kpi-grid">
        <div class="erp-kpi"><div class="erp-kpi-lbl">Artículos</div><div class="erp-kpi-val">${state.variantes.length.toLocaleString('es-AR')}</div></div>
        <div class="erp-kpi erp-kpi--ok"><div class="erp-kpi-lbl">Con stock</div><div class="erp-kpi-val">${totalConStock}</div></div>
        <div class="erp-kpi ${bajoMin ? 'erp-kpi--warn' : ''}"><div class="erp-kpi-lbl">Bajo el mínimo</div><div class="erp-kpi-val">${bajoMin}</div></div>
        ${verPrecios ? `<div class="erp-kpi"><div class="erp-kpi-lbl">Valor estimado del stock</div><div class="erp-kpi-val">${money(valorizado)}</div><div class="erp-kpi-meta">A costo, o a precio de lista si no hay costo</div></div>` : ''}
      </div>

      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Artículos, Stock y Precios</h2>
            <p class="erp-panel-sub">Ficha de cada artículo (rubro, subrubro, marca, proveedor), stock con fracciones, mínimos y ubicación.</p>
          </div>
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            ${esAdmin ? `<button type="button" class="erp-btn erp-btn--pri" id="stk-ajuste-precios">Actualizar precios por %</button>` : ''}
            ${esAdmin ? `
              <label class="erp-inline-lbl erp-btn">
                <input type="checkbox" id="stk-pub-toggle" ${state.config.mostrarDisponibilidadCatalogo ? 'checked' : ''} />
                Mostrar disponibilidad en la web
              </label>` : ''}
            <button type="button" class="erp-btn" id="stk-csv">Exportar CSV</button>
          </div>
        </div>

        <div class="erp-seg">
          <button type="button" class="${state.stkTab === 'inventario' ? 'active' : ''}" data-stktab="inventario">Artículos y stock</button>
          <button type="button" class="${state.stkTab === 'movs' ? 'active' : ''}" data-stktab="movs">Historial de Movimientos</button>
        </div>

        ${state.stkTab === 'inventario' ? `
          <div class="erp-toolbar">
            <input type="search" class="erp-input" id="stk-q" value="${esc(state.stkSearch)}" placeholder="Código o descripción, por ejemplo: bulon m8" aria-label="Buscar artículos" />
            <select class="erp-select" id="stk-rubro" aria-label="Rubro">
              <option value="">Todos los rubros</option>
              ${rubros.map((r) => `<option value="${esc(r)}"${state.stkRubro === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
            <select class="erp-select" id="stk-marca" aria-label="Marca">
              <option value="">Todas las marcas</option>
              ${marcas.map((m) => `<option value="${esc(m)}"${state.stkMarca === m ? ' selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
            <select class="erp-select" id="stk-filt" aria-label="Estado">
              <option value="todos"${state.stkFiltro === 'todos' ? ' selected' : ''}>Todos</option>
              <option value="con"${state.stkFiltro === 'con' ? ' selected' : ''}>Con stock</option>
              <option value="bajo"${state.stkFiltro === 'bajo' ? ' selected' : ''}>Bajo mínimo</option>
              <option value="sin"${state.stkFiltro === 'sin' ? ' selected' : ''}>Sin stock (0)</option>
              ${verPrecios ? `<option value="sinprecio"${state.stkFiltro === 'sinprecio' ? ' selected' : ''}>Sin precio</option>` : ''}
            </select>
          </div>

          <div class="erp-table-wrap"><table class="erp-table">
            <thead>
              <tr>
                <th>Código</th>
                <th>Artículo</th>
                <th>Rubro / Subrubro</th>
                <th>Marca</th>
                <th>Ubicación</th>
                <th class="num">Actual</th>
                <th class="num">Mínimo</th>
                ${verPrecios ? '<th class="num">Precio Lista</th>' : ''}
                <th class="num">Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${rows.slice(0, tope('stock')).map((v) => {
                const s = state.stock[v.variantId] || { actual: 0, minimo: 0, ubicacion: '' };
                const a = atributosArticulo(v.variantId);
                const badgeCls = s.minimo > 0 && s.actual <= s.minimo ? 'danger' : (s.actual > 0 ? 'ok' : 'neutral');
                const detalle = [v.medida, v.presentacion].filter(Boolean).join(' · ') || (v.soloSistema ? 'Solo en sistema (no en catálogo web)' : '');
                return `<tr>
                  <td class="erp-mono">${esc(v.variantId)}</td>
                  <td><strong>${esc(v.nombre)}</strong>${detalle ? `<div class="erp-sub">${esc(detalle)}</div>` : ''}</td>
                  <td>${esc(a.rubro || '—')}${a.subrubro ? `<div class="erp-sub">${esc(a.subrubro)}</div>` : ''}</td>
                  <td>${esc(a.marca || '—')}</td>
                  <td>${esc(s.ubicacion || '—')}</td>
                  <td class="num"><span class="erp-badge erp-badge--${badgeCls}">${fmtCant(s.actual)}</span></td>
                  <td class="num">${fmtCant(s.minimo || 0)}</td>
                  ${verPrecios ? `<td class="num">${state.precios[v.variantId] ? money(state.precios[v.variantId]) : '—'}</td>` : ''}
                  <td class="num" style="white-space:nowrap;">
                    ${puedeEditar ? `<button type="button" class="erp-btn erp-btn--sm stk-mov-btn" data-vid="${esc(v.variantId)}">${esAdmin ? 'Ficha / Stock' : 'Mover stock'}</button>` : 'Solo lectura'}
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
          </table></div>
          ${pieLista('stock', rows.length) || `<p class="erp-nota">${cuantos(rows.length, 'artículo', 'artículos')}.</p>`}
        ` : `
          <div class="erp-toolbar"><input type="search" class="erp-input" id="stk-mq" value="${esc(state.stkMovSearch || '')}" placeholder="Código, referencia o usuario" aria-label="Buscar movimientos" /></div>
          <div class="erp-table-wrap"><table class="erp-table">
            <thead><tr><th>Fecha</th><th>Artículo</th><th>Tipo</th><th class="num">Cantidad</th><th class="num">Stock Final</th><th>Referencia</th><th>Usuario</th></tr></thead>
            <tbody>
              ${movsVistos.slice(0, tope('movs')).map((m) => `<tr>
                <td>${fmtFechaHora(m.fecha)}</td>
                <td><span class="erp-mono">${esc(m.variantId)}</span><div class="erp-sub">${esc((state.variantesMap[m.variantId] || {}).nombre || '')}</div></td>
                <td>${esc(TIPOS_MOV_STOCK[m.tipo] || m.tipo)}</td>
                <td class="num">${fmtCant(m.cantidad)}</td>
                <td class="num"><strong>${fmtCant(m.stockResultante)}</strong></td>
                <td>${esc(m.referencia || '')}</td>
                <td>${esc(m.usuario || '')}</td>
              </tr>`).join('') || '<tr><td colspan="7" style="text-align:center; padding:24px;">Sin movimientos con esa búsqueda.</td></tr>'}
            </tbody>
          </table></div>${pieLista('movs', movsVistos.length)}`}
      </div>`;

    root.querySelectorAll('[data-stktab]').forEach((b) => {
      b.addEventListener('click', () => { state.stkTab = b.dataset.stktab; renderVistaActiva(); });
    });
    alBuscar('stk-mq', (v) => { state.stkMovSearch = v; });
    alBuscar('stk-q', (v) => { state.stkSearch = v; });
    document.getElementById('stk-rubro')?.addEventListener('change', (e) => { state.stkRubro = e.target.value; state.stkMarca = ''; renderVistaActiva(); });
    document.getElementById('stk-marca')?.addEventListener('change', (e) => { state.stkMarca = e.target.value; renderVistaActiva(); });
    document.getElementById('stk-filt')?.addEventListener('change', (e) => { state.stkFiltro = e.target.value; renderVistaActiva(); });
    document.getElementById('stk-ajuste-precios')?.addEventListener('click', () => abrirModalAjustePrecios());

    alCambiar(document.getElementById('stk-pub-toggle'), async (ev) => {
      const ver = ev.target.checked;
      if (!state.modoLocal) await apiPost('config_erp', { mostrarDisponibilidadCatalogo: ver });
      state.config.mostrarDisponibilidadCatalogo = ver;
      guardarLocal();
      notify(ver ? 'Disponibilidad visible en el catálogo web' : 'Disponibilidad oculta del catálogo web', 'success');
    });

    document.getElementById('stk-csv')?.addEventListener('click', () => {
      const csv = [['Codigo', 'Articulo', 'Medida', 'Presentacion', 'Rubro', 'Subrubro', 'Marca', 'Proveedor', 'Ubicacion', 'Stock Actual', 'Minimo'].concat(verPrecios ? ['Precio Lista'] : [])];
      rows.forEach((v) => {
        const s = state.stock[v.variantId] || {};
        const a = atributosArticulo(v.variantId);
        csv.push([v.variantId, v.nombre, v.medida, v.presentacion, a.rubro, a.subrubro, a.marca, a.proveedor, s.ubicacion || '',
          String(s.actual || 0).replace('.', ','), String(s.minimo || 0).replace('.', ',')].concat(verPrecios ? [csvNum(state.precios[v.variantId])] : []));
      });
      descargarCsv(`articulos-distrijam-${hoyISO()}.csv`, csv);
    });

    root.querySelectorAll('.stk-mov-btn').forEach((b) => {
      b.addEventListener('click', () => abrirModalStock(b.dataset.vid));
    });
  }

  function abrirModalStock(vid) {
    const v = state.variantesMap[vid] || { nombre: vid, medida: '' };
    const s = state.stock[vid] || { actual: 0, minimo: 0, ubicacion: '', costo: 0 };
    const esAdmin = state.user.rol === 'admin';
    const a = atributosArticulo(vid);
    const propio = state.articulos[vid] || {};
    const lista = (campo) => `<datalist id="mart-${campo}-list">${valoresAtributo(campo).slice(0, 300).map((x) => `<option value="${esc(x)}"></option>`).join('')}</datalist>`;

    abrirModal({
      title: `${vid} · ${v.nombre}`,
      wide: esAdmin,
      bodyHtml: `
        ${esAdmin ? `
          <div class="erp-seg" style="margin-bottom:14px;">
            <button type="button" class="active" data-atab="stock">Stock</button>
            <button type="button" data-atab="ficha">Ficha del artículo</button>
          </div>` : ''}
        <div data-apanel="stock">
          <div style="margin-bottom:14px; font-size:0.86rem; color:var(--erp-ink-dim);">
            ${v.medida ? `Medida: <strong>${esc(v.medida)}</strong> · ` : ''}Stock actual: <strong class="erp-num">${fmtCant(s.actual)}</strong>
          </div>
          <div class="erp-field-row">
            <div class="erp-field"><label for="mstk-tipo">Tipo de operación</label>
              <select class="erp-select" id="mstk-tipo">
                <option value="ingreso">Ingreso de mercadería (+)</option>
                <option value="ajuste_absoluto">Fijar conteo físico exacto (=)</option>
                <option value="merma">Egreso / Merma (−)</option>
                <option value="config">Solo actualizar Mínimo / Ubicación</option>
              </select>
            </div>
            <div class="erp-field"><label for="mstk-cant">Cantidad (admite fracciones: 0,5)</label><input type="text" inputmode="decimal" class="erp-input" id="mstk-cant" value="" placeholder="0" /></div>
          </div>
          <div class="erp-field-row-3">
            <div class="erp-field"><label for="mstk-min">Stock Mínimo</label><input type="text" inputmode="decimal" class="erp-input" id="mstk-min" value="${esc(String(s.minimo || 0).replace('.', ','))}" /></div>
            <div class="erp-field"><label for="mstk-ubi">Ubicación (Estantería)</label><input type="text" class="erp-input" id="mstk-ubi" value="${esc(s.ubicacion || '')}" placeholder="Ej: Pasillo B - Est 4" /></div>
            ${esAdmin ? `<div class="erp-field"><label for="mstk-costo">Costo Reposición ($)</label><input type="number" step="0.01" min="0" class="erp-input" id="mstk-costo" value="${s.costo || 0}" /></div>` : ''}
          </div>
          <div class="erp-field"><label for="mstk-ref">Referencia / Motivo</label><input type="text" class="erp-input" id="mstk-ref" placeholder="Ej: Remito proveedor #4412" /></div>
        </div>
        ${esAdmin ? `
          <div data-apanel="ficha" hidden>
            <div class="erp-field"><label for="mart-desc">Descripción (como figura en el sistema)</label><input type="text" class="erp-input" id="mart-desc" value="${esc(propio.descripcion || '')}" placeholder="${esc(a.descripcion || v.nombre || '')}" /></div>
            <div class="erp-field-row">
              <div class="erp-field"><label for="mart-rubro">Rubro</label><input type="text" class="erp-input" id="mart-rubro" list="mart-rubro-list" value="${esc(propio.rubro || '')}" placeholder="${esc(a.rubro || '')}" /></div>
              <div class="erp-field"><label for="mart-subrubro">Subrubro</label><input type="text" class="erp-input" id="mart-subrubro" list="mart-subrubro-list" value="${esc(propio.subrubro || '')}" /></div>
            </div>
            <div class="erp-field-row">
              <div class="erp-field"><label for="mart-marca">Marca</label><input type="text" class="erp-input" id="mart-marca" list="mart-marca-list" value="${esc(propio.marca || '')}" placeholder="${esc(a.marca || '')}" /></div>
              <div class="erp-field"><label for="mart-prov">Proveedor</label><input type="text" class="erp-input" id="mart-prov" list="mart-proveedor-list" value="${esc(propio.proveedor || '')}" /></div>
            </div>
            ${lista('rubro')}${lista('subrubro')}${lista('marca')}${lista('proveedor')}
            <p class="erp-nota">Vacío = se usa lo del catálogo web (en gris). Al importar la planilla de precios del sistema estos datos se completan solos.</p>
          </div>` : ''}`,
      footHtml: `<button type="button" class="erp-btn" id="mstk-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="mstk-save">Guardar</button>`,
      onMount: (body, foot) => {
        let tab = 'stock';
        body.querySelectorAll('[data-atab]').forEach((b) => b.addEventListener('click', () => {
          tab = b.dataset.atab;
          body.querySelectorAll('[data-atab]').forEach((x) => x.classList.toggle('active', x === b));
          body.querySelectorAll('[data-apanel]').forEach((p) => { p.hidden = p.dataset.apanel !== tab; });
        }));
        const leerNum = (sel) => {
          const raw = String(body.querySelector(sel).value).trim();
          if (raw === '' || raw === '0') return 0;
          return leerCant(raw);
        };
        foot.querySelector('#mstk-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#mstk-save'), async () => {
          if (tab === 'ficha') {
            const cargoStock = !['', '0'].includes(body.querySelector('#mstk-cant').value.trim());
            if (cargoStock && !await DJ.preguntar({ titulo: 'Hay un movimiento de stock sin guardar', texto: 'Vas a guardar sólo la ficha. La cantidad que cargaste en «Stock» se pierde.', si: 'Guardar sólo la ficha', no: 'Volver' })) return;
            const ficha = {
              descripcion: body.querySelector('#mart-desc').value.trim(),
              rubro: body.querySelector('#mart-rubro').value.trim(),
              subrubro: body.querySelector('#mart-subrubro').value.trim(),
              marca: body.querySelector('#mart-marca').value.trim(),
              proveedor: body.querySelector('#mart-prov').value.trim(),
            };
            try {
              if (state.modoLocal) {
                state.articulos[vid] = ficha;
                guardarLocal();
              } else {
                await apiPost('articulos', { codigo: vid, ...ficha });
                await cargarTodoErp();
              }
              cerrarModal();
              notify('Ficha del artículo guardada', 'success');
              renderAll();
            } catch (err) { notify(err.message, 'error'); }
            return;
          }
          const tipo = body.querySelector('#mstk-tipo').value;
          const cantRaw = String(body.querySelector('#mstk-cant').value).trim();
          const cantidad = cantRaw === '' || cantRaw === '0' ? 0 : leerCant(cantRaw);
          if (tipo === 'merma' && cantidad > getStock(vid) && !await DJ.preguntar({ titulo: 'El stock queda en negativo', texto: `Hay ${fmtCant(getStock(vid))} y se descuentan ${fmtCant(cantidad)}.`, si: 'Descontar igual' })) return;
          if (tipo !== 'config' && tipo !== 'ajuste_absoluto' && !(cantidad > 0)) {
            body.querySelector('#mstk-cant').classList.add('erp-input--error');
            notify('Ingresá una cantidad mayor a cero (podés usar 0,5).', 'error');
            return;
          }
          const payload = {
            variantId: vid,
            tipo,
            cantidad,
            minimo: leerNum('#mstk-min'),
            ubicacion: body.querySelector('#mstk-ubi').value.trim(),
            referencia: body.querySelector('#mstk-ref').value.trim() || 'Movimiento manual',
          };
          if (esAdmin) payload.costo = Number(body.querySelector('#mstk-costo').value) || 0;
          try {
            if (state.modoLocal) {
              const cur = state.stock[vid] || { actual: 0, minimo: 0, ubicacion: '', costo: 0 };
              if (payload.tipo === 'ingreso') cur.actual += payload.cantidad;
              else if (payload.tipo === 'ajuste_absoluto') cur.actual = payload.cantidad;
              else if (payload.tipo === 'merma') cur.actual -= payload.cantidad;
              cur.actual = Math.round(cur.actual * 1000) / 1000;
              cur.minimo = payload.minimo;
              cur.ubicacion = payload.ubicacion;
              if (esAdmin) cur.costo = payload.costo;
              state.stock[vid] = cur;
              guardarLocal();
            } else {
              await apiPost('stock_movimiento', payload);
              await cargarTodoErp();
            }
            cerrarModal();
            notify('Stock actualizado', 'success');
            renderAll();
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  /* ─────────────── Actualización de precios por % ───────────────
     Igual que en el sistema anterior: Total, por Rubro (y Subrubro), Parcial
     (desde / hasta código), por Proveedor o por Marca. El filtro se arma acá y
     el servidor recibe los códigos; antes de grabar guarda la lista anterior
     para poder deshacer. */
  const cmpCodigo = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });

  function codigosParaAjuste(f) {
    const desde = String(f.desde || '').trim();
    const hasta = String(f.hasta || '').trim();
    return state.variantes.filter((v) => {
      const a = atributosArticulo(v.variantId);
      switch (f.criterio) {
        case 'rubro':
          if (a.rubro !== f.rubro) return false;
          return !f.subrubro || a.subrubro === f.subrubro;
        case 'parcial': {
          const c = v.variantId;
          if (desde && cmpCodigo(c, desde) < 0) return false;
          if (hasta && cmpCodigo(c, hasta) > 0 && !normTxt(c).startsWith(normTxt(hasta))) return false;
          return Boolean(desde || hasta);
        }
        case 'proveedor': return a.proveedor === f.proveedor;
        case 'marca': return a.marca === f.marca;
        default: return true;
      }
    }).map((v) => v.variantId);
  }

  function describirCriterio(f) {
    switch (f.criterio) {
      case 'rubro': return `Rubro ${f.rubro}${f.subrubro ? ' / ' + f.subrubro : ''}`;
      case 'parcial': return `Parcial: códigos ${f.desde || '(inicio)'} a ${f.hasta || '(fin)'}`;
      case 'proveedor': return `Proveedor ${f.proveedor}`;
      case 'marca': return `Marca ${f.marca}`;
      default: return 'Total (todos los artículos)';
    }
  }

  const precioAjustado = (antes, pct, redondeo) => {
    const nuevo = antes * (1 + pct / 100);
    return r2(redondeo > 0 ? Math.max(redondeo, Math.round(nuevo / redondeo) * redondeo) : nuevo);
  };

  function abrirModalAjustePrecios() {
    if (state.modoLocal) { notify('La actualización de precios necesita el servidor.', 'error'); return; }
    const f = { criterio: 'total', rubro: '', subrubro: '', desde: '', hasta: '', proveedor: '', marca: '' };
    const rubros = valoresAtributo('rubro');
    const proveedores = valoresAtributo('proveedor');
    const marcas = valoresAtributo('marca');
    const CRITERIOS = [['total', 'Total'], ['rubro', 'Por rubro'], ['parcial', 'Parcial (códigos)'], ['proveedor', 'Por proveedor'], ['marca', 'Por marca']];
    const opts = (vals, sel, vacio) => `<option value="">${esc(vacio)}</option>` + vals.map((x) => `<option value="${esc(x)}"${x === sel ? ' selected' : ''}>${esc(x)}</option>`).join('');

    abrirModal({
      title: 'Actualizar precios por porcentaje',
      wide: true,
      bodyHtml: `
        <div class="erp-seg" style="margin-bottom:14px;">
          ${CRITERIOS.map(([k, l]) => `<button type="button" class="${k === 'total' ? 'active' : ''}" data-crit="${k}">${l}</button>`).join('')}
        </div>
        <div id="ap-filtros"></div>
        <div class="erp-field-row-3">
          <div class="erp-field"><label for="ap-pct">Porcentaje (+ aumenta, − baja)</label><input type="text" inputmode="decimal" class="erp-input" id="ap-pct" placeholder="Ej: 8,5 o -3" /></div>
          <div class="erp-field"><label for="ap-red">Redondeo del precio nuevo</label>
            <select class="erp-select" id="ap-red">
              <option value="0">Sin redondeo (centavos)</option>
              <option value="1">A $ 1</option>
              <option value="10">A $ 10</option>
              <option value="100">A $ 100</option>
            </select>
          </div>
          <div class="erp-field"><label>Artículos alcanzados</label><div id="ap-cuenta" class="erp-input" style="display:flex; align-items:center; font-weight:700;"></div></div>
        </div>
        <div id="ap-preview"></div>
        <div id="ap-hist" style="margin-top:14px;"></div>`,
      footHtml: `<button type="button" class="erp-btn erp-btn--danger" id="ap-undo" style="margin-right:auto;" title="Vuelve a la lista de precios anterior al último cambio (ajuste o importación)">Deshacer último cambio</button><button type="button" class="erp-btn" id="ap-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="ap-ok" disabled>Procesar</button>`,
      onMount: (body, foot) => {
        const leerPct = () => {
          const raw = String(body.querySelector('#ap-pct').value).trim().replace('%', '').replace(',', '.');
          const n = Number(raw);
          return raw !== '' && Number.isFinite(n) ? n : NaN;
        };
        const renderFiltros = () => {
          const cont = body.querySelector('#ap-filtros');
          if (f.criterio === 'rubro') {
            const subs = valoresAtributo('subrubro', (a) => a.rubro === f.rubro);
            cont.innerHTML = `<div class="erp-field-row">
              <div class="erp-field"><label for="ap-rubro">Rubro</label><select class="erp-select" id="ap-rubro">${opts(rubros, f.rubro, '— Elegí un rubro —')}</select></div>
              <div class="erp-field"><label for="ap-sub">Subrubro</label><select class="erp-select" id="ap-sub" ${f.rubro && subs.length ? '' : 'disabled'}>${opts(subs, f.subrubro, 'Todos los subrubros')}</select></div>
            </div>`;
          } else if (f.criterio === 'parcial') {
            cont.innerHTML = `<div class="erp-field-row">
              <div class="erp-field"><label for="ap-desde">Desde código</label><input type="text" class="erp-input erp-mono" id="ap-desde" value="${esc(f.desde)}" /></div>
              <div class="erp-field"><label for="ap-hasta">Hasta código</label><input type="text" class="erp-input erp-mono" id="ap-hasta" value="${esc(f.hasta)}" /></div>
            </div>`;
          } else if (f.criterio === 'proveedor') {
            cont.innerHTML = proveedores.length
              ? `<div class="erp-field"><label for="ap-prov">Proveedor</label><select class="erp-select" id="ap-prov">${opts(proveedores, f.proveedor, '— Elegí un proveedor —')}</select></div>`
              : `<div class="erp-cli-strip erp-cli-strip--deuda" style="margin-bottom:12px;"><span>Todavía no hay proveedores cargados en las fichas. Se completan al importar la planilla del sistema (columna «Cod. Proveedor») o desde la ficha de cada artículo.</span></div>`;
          } else if (f.criterio === 'marca') {
            cont.innerHTML = `<div class="erp-field"><label for="ap-marca">Marca</label><select class="erp-select" id="ap-marca">${opts(marcas, f.marca, '— Elegí una marca —')}</select></div>`;
          } else {
            cont.innerHTML = `<p class="erp-nota" style="margin-bottom:12px;">Se actualizan <strong>todos</strong> los artículos con precio cargado.</p>`;
          }
          cont.querySelector('#ap-rubro')?.addEventListener('change', (e) => { f.rubro = e.target.value; f.subrubro = ''; renderFiltros(); preview(); });
          cont.querySelector('#ap-sub')?.addEventListener('change', (e) => { f.subrubro = e.target.value; preview(); });
          cont.querySelector('#ap-desde')?.addEventListener('input', (e) => { f.desde = e.target.value; preview(); });
          cont.querySelector('#ap-hasta')?.addEventListener('input', (e) => { f.hasta = e.target.value; preview(); });
          cont.querySelector('#ap-prov')?.addEventListener('change', (e) => { f.proveedor = e.target.value; preview(); });
          cont.querySelector('#ap-marca')?.addEventListener('change', (e) => { f.marca = e.target.value; preview(); });
        };
        let codigos = [];
        const preview = () => {
          const pct = leerPct();
          const red = Number(body.querySelector('#ap-red').value) || 0;
          const faltaFiltro = (f.criterio === 'rubro' && !f.rubro) || (f.criterio === 'proveedor' && !f.proveedor)
            || (f.criterio === 'marca' && !f.marca) || (f.criterio === 'parcial' && !f.desde.trim() && !f.hasta.trim());
          codigos = faltaFiltro ? [] : codigosParaAjuste(f);
          const conPrecio = codigos.filter((c) => Number(state.precios[c]) > 0).sort(cmpCodigo);
          body.querySelector('#ap-cuenta').textContent = faltaFiltro
            ? '—'
            : `${conPrecio.length} con precio${codigos.length > conPrecio.length ? ` (+${codigos.length - conPrecio.length} sin precio)` : ''}`;
          const pctOk = Number.isFinite(pct) && pct !== 0 && pct >= -90 && pct <= 1000;
          body.querySelector('#ap-pct').classList.toggle('erp-input--error', body.querySelector('#ap-pct').value.trim() !== '' && !pctOk);
          foot.querySelector('#ap-ok').disabled = !(pctOk && conPrecio.length);
          const prev = body.querySelector('#ap-preview');
          if (!conPrecio.length) { prev.innerHTML = ''; return; }
          prev.innerHTML = `<div class="erp-table-wrap" style="max-height:260px;"><table class="erp-table">
            <thead><tr><th>Código</th><th>Artículo</th><th class="num">Precio actual</th><th class="num">Precio nuevo</th></tr></thead>
            <tbody>${conPrecio.slice(0, 30).map((c) => {
              const v = state.variantesMap[c] || {};
              const antes = Number(state.precios[c]) || 0;
              return `<tr><td class="erp-mono">${esc(c)}</td><td>${esc(v.nombre || '')} <span class="erp-sub">${esc(v.medida || '')}</span></td>
                <td class="num">${money(antes)}</td><td class="num"><strong>${pctOk ? money(precioAjustado(antes, pct, red)) : '—'}</strong></td></tr>`;
            }).join('')}</tbody></table></div>
            ${conPrecio.length > 30 ? `<p class="erp-nota">Vista previa de 30 de ${conPrecio.length} artículos.</p>` : ''}`;
        };
        body.querySelectorAll('[data-crit]').forEach((b) => b.addEventListener('click', () => {
          f.criterio = b.dataset.crit;
          body.querySelectorAll('[data-crit]').forEach((x) => x.classList.toggle('active', x === b));
          renderFiltros();
          preview();
        }));
        body.querySelector('#ap-pct').addEventListener('input', preview);
        body.querySelector('#ap-red').addEventListener('change', preview);
        renderFiltros();
        preview();

        // Historial de ajustes y lista anterior disponible para deshacer
        Promise.all([apiGet('precios_ajustes').catch(() => ({})), apiGet('precios').catch(() => ({}))]).then(([h, p]) => {
          const hist = (h && h.ajustes) || [];
          const ant = p && p.anterior;
          foot.querySelector('#ap-undo').disabled = !ant;
          const cont = body.querySelector('#ap-hist');
          if (!cont) return;
          cont.innerHTML = `
            ${p && p.archivo ? `<p class="erp-nota">Lista vigente: <strong>${esc(p.archivo)}</strong>${p.actualizada ? ` · ${fmtFechaHora(p.actualizada)}` : ''}</p>` : ''}
            ${hist.length ? `<details><summary style="cursor:pointer; font-size:0.82rem; font-weight:700;">Últimos ajustes (${hist.length})</summary>
              <div class="erp-table-wrap" style="margin-top:8px;"><table class="erp-table">
                <thead><tr><th>Fecha</th><th>Criterio</th><th class="num">%</th><th class="num">Artículos</th><th>Usuario</th></tr></thead>
                <tbody>${hist.slice(0, 15).map((x) => `<tr><td>${fmtFechaHora(x.fecha)}</td><td>${esc(x.criterio)}</td>
                  <td class="num">${x.pct > 0 ? '+' : ''}${String(x.pct).replace('.', ',')}%</td><td class="num">${x.actualizados}</td><td>${esc(x.usuario || '')}</td></tr>`).join('')}</tbody>
              </table></div></details>` : ''}`;
        });

        foot.querySelector('#ap-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#ap-undo'), async () => {
          if (!await DJ.preguntar({ titulo: 'Volver a la lista anterior', texto: 'Se deshace el último ajuste o la última importación de precios.', si: 'Deshacer' })) return;
          try {
            await apiPost('precios_restaurar', {});
            await cargarTodoErp();
            cerrarModal();
            notify('Se restauró la lista de precios anterior', 'success');
            renderAll();
          } catch (err) { notify(err.message, 'error'); }
        });
        alTocar(foot.querySelector('#ap-ok'), async () => {
          const pct = leerPct();
          const red = Number(body.querySelector('#ap-red').value) || 0;
          const criterio = describirCriterio(f);
          const conPrecio = codigos.filter((c) => Number(state.precios[c]) > 0);
          if (!await DJ.preguntar({ titulo: `${pct > 0 ? 'Aumentar' : 'Bajar'} ${String(Math.abs(pct)).replace('.', ',')}%`, texto: `${cuantos(conPrecio.length, 'artículo', 'artículos')} · ${criterio}. La lista actual queda guardada para poder deshacerlo.`, si: 'Actualizar precios' })) return;
          try {
            const r = await apiPost('precios_ajuste', { codigos: conPrecio, pct, redondeo: red, criterio });
            await cargarTodoErp();
            cerrarModal();
            notify(`Precios actualizados: ${r.actualizados} artículos`, 'success');
            renderAll();
          } catch (err) {
            notify(err.message, 'error');
          }
        });
      },
    });
  }

  /* ─────────────── VISTA 8: TAREAS ─────────────── */
  const SECTORES = { deposito: 'Depósito', ventas: 'Ventas', cobranzas: 'Cobranzas', stock: 'Compras y stock', general: 'General', admin: 'Administración' };
  const PRIORIDADES = { alta: 'Alta', media: 'Media', baja: 'Baja' };
  function renderTareas() {
    const root = document.getElementById('erp-tareas-root');
    if (!root) return;

    const filtradas = state.tareas.filter((t) => state.tskCat === 'todos' || t.categoria === state.tskCat);
    const cols = [
      ['pendiente', 'Pendiente'],
      ['en_curso', 'En Curso'],
      ['revision', 'En Revisión'],
      ['completada', 'Completada'],
    ];

    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Tareas Operativas</h2>
            <p class="erp-panel-sub">Seguimiento de armado en depósito, cobranzas, reposición y compras.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <div class="erp-seg" style="margin:0;">
              <button type="button" class="${state.tskModo === 'kanban' ? 'active' : ''}" data-tmodo="kanban">Tablero</button>
              <button type="button" class="${state.tskModo === 'lista' ? 'active' : ''}" data-tmodo="lista">Lista</button>
            </div>
            <button type="button" class="erp-btn erp-btn--pri" id="tsk-new">+ Nueva Tarea</button>
          </div>
        </div>

        <div class="erp-toolbar">
          <select class="erp-select" id="tsk-cat-filt" aria-label="Sector">
            <option value="todos">Todos los sectores</option>
            <option value="deposito"${state.tskCat === 'deposito' ? ' selected' : ''}>Depósito / Armado</option>
            <option value="ventas"${state.tskCat === 'ventas' ? ' selected' : ''}>Ventas</option>
            <option value="cobranzas"${state.tskCat === 'cobranzas' ? ' selected' : ''}>Cobranzas</option>
            <option value="stock"${state.tskCat === 'stock' ? ' selected' : ''}>Compras / Stock</option>
            <option value="general"${state.tskCat === 'general' ? ' selected' : ''}>General</option>
          </select>
        </div>

        ${state.tskModo === 'kanban' ? `
          <div class="erp-kanban">
            ${cols.map(([cId, cLbl]) => {
              const todas = filtradas.filter((t) => t.estado === cId);
              const items = cId === 'completada' ? todas.slice(0, 15) : todas;
              return `<div class="erp-kanban-col">
                <div class="erp-kanban-head"><span>${cLbl}</span><span class="erp-badge erp-badge--neutral">${todas.length}</span></div>
                ${todas.length > items.length ? '<p class="erp-nota">Se ven las últimas 15. El resto está en Lista.</p>' : ''}
                ${items.map((t) => `
                  <div class="erp-task-card">
                    <div style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
                      <span class="erp-badge erp-badge--${t.prioridad === 'alta' ? 'danger' : (t.prioridad === 'media' ? 'warn' : 'info')}">${esc(PRIORIDADES[t.prioridad] || t.prioridad)}</span>
                      <span class="erp-sub">${esc(SECTORES[t.asignadoRol || t.categoria] || t.categoria || '')}${t.fechaLimite ? ` · <span class="${t.estado !== 'completada' && t.fechaLimite < hoyISO() ? 'erp-vencida' : ''}">${fmtFecha(t.fechaLimite)}</span>` : ''}</span>
                    </div>
                    <button type="button" class="erp-link erp-task-title tsk-edit" data-id="${esc(t.id)}">${esc(t.titulo)}</button>
                    ${t.descripcion ? `<div class="erp-task-desc">${esc(t.descripcion)}</div>` : ''}
                    ${(t.checklist || []).map((ch, idx) => `
                      <label class="erp-check">
                        <input type="checkbox" class="tsk-chk" data-id="${esc(t.id)}" data-idx="${idx}" ${ch.hecho ? 'checked' : ''} />
                        <span style="${ch.hecho ? 'text-decoration:line-through; color:var(--erp-ink-muted);' : ''}">${esc(ch.texto)}</span>
                      </label>`).join('')}
                    <div class="erp-task-foot">
                      <select class="erp-select erp-select--sm tsk-est-sel" data-id="${esc(t.id)}" aria-label="Estado de ${esc(t.titulo)}" style="flex:1;">
                        ${cols.map(([k, l]) => `<option value="${k}"${t.estado === k ? ' selected' : ''}>${l}</option>`).join('')}
                      </select>
                      ${t.ventaId ? `<button type="button" class="erp-btn erp-btn--sm tsk-etq" data-vid="${esc(t.ventaId)}">Etiquetas</button>` : ''}
                      <button type="button" class="erp-btn erp-btn--sm erp-btn--ico tsk-del" data-id="${esc(t.id)}" title="Eliminar" aria-label="Eliminar ${esc(t.titulo)}">${ico('borrar')}</button>
                    </div>
                  </div>`).join('')}
              </div>`;
            }).join('')}
          </div>
        ` : `
          <div class="erp-table-wrap"><table class="erp-table">
            <thead><tr><th>Tarea</th><th>Sector</th><th>Prioridad</th><th>Fecha límite</th><th>Estado</th><th></th></tr></thead>
            <tbody>
              ${filtradas.slice(0, tope('tareas')).map((t) => `<tr>
                <td><button type="button" class="erp-link tsk-edit" data-id="${esc(t.id)}">${esc(t.titulo)}</button><div class="erp-sub">${esc(t.descripcion || '')}</div></td>
                <td>${esc(SECTORES[t.categoria] || t.categoria || 'General')}</td>
                <td><span class="erp-badge erp-badge--${t.prioridad === 'alta' ? 'danger' : (t.prioridad === 'media' ? 'warn' : 'info')}">${esc(PRIORIDADES[t.prioridad] || t.prioridad)}</span></td>
                <td class="${t.estado !== 'completada' && t.fechaLimite && t.fechaLimite < hoyISO() ? 'erp-vencida' : ''}">${fmtFecha(t.fechaLimite)}</td>
                <td>
                  <select class="erp-select erp-select--sm tsk-est-sel" data-id="${esc(t.id)}" aria-label="Estado de ${esc(t.titulo)}">
                    ${cols.map(([k, l]) => `<option value="${k}"${t.estado === k ? ' selected' : ''}>${l}</option>`).join('')}
                  </select>
                </td>
                <td class="num"><button type="button" class="erp-btn erp-btn--sm erp-btn--ico tsk-del" data-id="${esc(t.id)}" title="Eliminar" aria-label="Eliminar ${esc(t.titulo)}">${ico('borrar')}</button></td>
              </tr>`).join('') || '<tr><td colspan="6" class="erp-vacia">No hay tareas en este sector.</td></tr>'}
            </tbody>
          </table></div>${pieLista('tareas', filtradas.length)}`}
      </div>`;

    root.querySelectorAll('[data-tmodo]').forEach((b) => b.addEventListener('click', () => { state.tskModo = b.dataset.tmodo; renderVistaActiva(); }));
    document.getElementById('tsk-cat-filt')?.addEventListener('change', (e) => { state.tskCat = e.target.value; renderVistaActiva(); });
    document.getElementById('tsk-new')?.addEventListener('click', () => abrirModalTarea());

    // Se manda una copia: si no se guarda, la pantalla vuelve a lo que hay en el servidor
    const guardarTarea = async (id, cambiar) => {
      const t = state.tareas.find((x) => x.id === id);
      if (!t) return;
      const copia = JSON.parse(JSON.stringify(t));
      cambiar(copia);
      if (state.modoLocal) { Object.assign(t, copia); guardarLocal(); renderAll(); return; }
      await apiPost('tareas', copia);
      await cargarTodoErp();
    };
    root.querySelectorAll('.tsk-est-sel').forEach((sel) => alCambiar(sel, () => guardarTarea(sel.dataset.id, (t) => { t.estado = sel.value; })));
    root.querySelectorAll('.tsk-chk').forEach((chk) => alCambiar(chk, () => guardarTarea(chk.dataset.id, (t) => { t.checklist[Number(chk.dataset.idx)].hecho = chk.checked; })));
    root.querySelectorAll('.tsk-edit').forEach((b) => b.addEventListener('click', () => abrirModalTarea(b.dataset.id)));

    root.querySelectorAll('.tsk-etq').forEach((b) => b.addEventListener('click', () => abrirEtiquetasDeVenta(b.dataset.vid)));
    root.querySelectorAll('.tsk-del').forEach((b) => {
      alTocar(b, async () => {
        const t = state.tareas.find((x) => x.id === b.dataset.id);
        if (!t || !await DJ.preguntar({ titulo: 'Eliminar la tarea', texto: t.titulo, si: 'Eliminar' })) return;
        if (state.modoLocal) {
          state.tareas = state.tareas.filter((t) => t.id !== b.dataset.id);
          guardarLocal();
        } else {
          await apiPost('tarea_borrar', { id: b.dataset.id });
          await cargarTodoErp();
        }
        renderAll();
      });
    });
  }

  function abrirModalTarea(id = '') {
    const t = state.tareas.find((x) => x.id === id) || { titulo: '', descripcion: '', categoria: state.user.rol === 'deposito' ? 'deposito' : 'ventas', prioridad: 'media', fechaLimite: hoyISO(), checklist: [] };
    const opciones = (o, sel) => Object.entries(o).map(([k, l]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${l}</option>`).join('');
    const { admin, ...sectores } = SECTORES;
    abrirModal({
      title: id ? 'Editar tarea' : 'Nueva tarea',
      bodyHtml: `
        <div class="erp-field"><label for="mtsk-tit">Título</label><input type="text" class="erp-input" id="mtsk-tit" maxlength="140" value="${esc(t.titulo)}" placeholder="Ej: Llamar a Ferretería Norte por el pago" /></div>
        <div class="erp-field"><label for="mtsk-desc">Descripción</label><textarea class="erp-textarea" id="mtsk-desc" maxlength="600">${esc(t.descripcion || '')}</textarea></div>
        <div class="erp-field-row-3">
          <div class="erp-field"><label for="mtsk-cat">Sector</label><select class="erp-select" id="mtsk-cat">${opciones(sectores, t.categoria)}</select></div>
          <div class="erp-field"><label for="mtsk-prio">Prioridad</label><select class="erp-select" id="mtsk-prio">${opciones(PRIORIDADES, t.prioridad)}</select></div>
          <div class="erp-field"><label for="mtsk-fecha">Fecha límite</label><input type="date" class="erp-input" id="mtsk-fecha" value="${esc(t.fechaLimite || '')}" /></div>
        </div>
        <div class="erp-field"><label for="mtsk-lista">Pasos para tildar (uno por renglón)</label><textarea class="erp-textarea" id="mtsk-lista">${esc((t.checklist || []).map((x) => x.texto).join('\n'))}</textarea></div>`,
      footHtml: `<button type="button" class="erp-btn" id="mtsk-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="mtsk-save">${id ? 'Guardar' : 'Crear tarea'}</button>`,
      onMount: (body, foot) => {
        foot.querySelector('#mtsk-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#mtsk-save'), async () => {
          const titulo = body.querySelector('#mtsk-tit').value.trim();
          if (!titulo) throw new Error('Ponele un título a la tarea.');
          const hechos = new Set((t.checklist || []).filter((x) => x.hecho).map((x) => x.texto));
          const payload = {
            ...(id ? t : { estado: 'pendiente' }),
            titulo,
            descripcion: body.querySelector('#mtsk-desc').value.trim(),
            categoria: body.querySelector('#mtsk-cat').value,
            prioridad: body.querySelector('#mtsk-prio').value,
            fechaLimite: body.querySelector('#mtsk-fecha').value,
            checklist: body.querySelector('#mtsk-lista').value.split('\n').map((x) => x.trim()).filter(Boolean).map((texto) => ({ texto, hecho: hechos.has(texto) })),
          };
          if (state.modoLocal) {
            if (id) Object.assign(t, payload); else state.tareas.unshift({ ...payload, id: 'tsk_' + Date.now() });
            guardarLocal();
            renderAll();
          } else {
            await apiPost('tareas', payload);
            await cargarTodoErp();
          }
          cerrarModal();
          notify(id ? 'Tarea guardada' : 'Tarea creada', 'success');
        });
      },
    });
  }

  /* ─────────────── LISTADOS Y REPORTES ───────────────
     Ventas mensuales, Clientes, Libro IVA Ventas, Deudores por vendedor y
     Comisiones. Cada reporte arma un modelo (columnas + grupos + totales) que se
     usa igual para la pantalla, el CSV y la impresión. */
  const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const REPORTES = [
    ['ventas_mes', 'Ventas mensuales'],
    ['clientes', 'Listado de clientes'],
    ['libro_iva', 'Libro IVA Ventas'],
    ['deudores', 'Deudores por vendedor'],
    ['comisiones', 'Comisiones'],
  ];

  const esNotaCredito = (c) => String(c.tipo || '').startsWith('nota_credito_');
  const comprobantesFiscales = () => state.comprobantes.filter((c) => esFiscalTipo(c.tipo) && !c.anulado);
  const ventasVigentes = () => state.ventas.filter((v) => v.estadoLogistico !== 'anulado');
  const filtraVendedor = (op) => !state.repVendedor || claveVendedor(vendedorDeOperacion(op)) === state.repVendedor;
  const fechaDe = (x) => String(x.fechaEmision || x.fecha || '').slice(0, 10);

  function formatearCelda(v, col) {
    if (v == null || v === '') return '';
    switch (col.fmt) {
      case 'money': return money(v);
      case 'int': return String(Math.round(Number(v) || 0));
      case 'pct': return `${String(r2(v)).replace('.', ',')}%`;
      case 'date': return fmtFecha(v);
      default: return String(v);
    }
  }
  const csvCelda = (v, col) => {
    if (v == null) return '';
    if (col.fmt === 'money' || col.fmt === 'pct') return csvNum(v);
    if (col.fmt === 'date') return String(v).slice(0, 10);
    return String(v);
  };

  function reporteVentasMensuales() {
    const anio = state.repAnio;
    const meses = MESES.map((m, i) => ({ mes: `${m}`, n: 0, netoVentas: 0, facturado: 0, nc: 0, iva: 0, perc: 0, total: 0, idx: i }));
    ventasVigentes().filter(filtraVendedor).forEach((v) => {
      const f = fechaDe(v);
      if (f.slice(0, 4) !== anio) return;
      const m = meses[Number(f.slice(5, 7)) - 1];
      if (!m) return;
      m.n += 1;
      m.netoVentas += Number(v.neto) || 0;
    });
    comprobantesFiscales().filter(filtraVendedor).forEach((c) => {
      const f = fechaDe(c);
      if (f.slice(0, 4) !== anio) return;
      const m = meses[Number(f.slice(5, 7)) - 1];
      if (!m) return;
      const sg = esNotaCredito(c) ? -1 : 1;
      if (sg < 0) m.nc += Number(c.neto) || 0; else m.facturado += Number(c.neto) || 0;
      m.iva += sg * (Number(c.ivaMonto) || 0);
      m.perc += sg * (Number(c.percepcionMonto) || 0);
      m.total += sg * (Number(c.total) || 0);
    });
    const columnas = [
      { label: 'Mes' }, { label: 'Ventas', num: true, fmt: 'int' }, { label: 'Neto vendido', num: true, fmt: 'money' },
      { label: 'Facturado (neto)', num: true, fmt: 'money' }, { label: 'Notas de crédito', num: true, fmt: 'money' },
      { label: 'Neto facturado − NC', num: true, fmt: 'money' }, { label: 'IVA débito', num: true, fmt: 'money' },
      { label: 'Percepciones', num: true, fmt: 'money' }, { label: 'Total facturado', num: true, fmt: 'money' },
    ];
    const fila = (m) => [m.mes, m.n, r2(m.netoVentas), r2(m.facturado), m.nc ? -r2(m.nc) : 0, r2(m.facturado - m.nc), r2(m.iva), r2(m.perc), r2(m.total)];
    const tot = meses.reduce((t, m) => {
      ['n', 'netoVentas', 'facturado', 'nc', 'iva', 'perc', 'total'].forEach((k) => { t[k] += m[k]; });
      return t;
    }, { mes: 'Total del año', n: 0, netoVentas: 0, facturado: 0, nc: 0, iva: 0, perc: 0, total: 0 });
    const vend = state.repVendedor ? (vendedoresEnUso().find(([k]) => k === state.repVendedor) || [])[1] : '';
    return {
      titulo: `Ventas mensuales ${anio}`,
      subtitulo: `${vend ? `Vendedor: ${vend} · ` : ''}Neto vendido = ventas confirmadas; facturado según comprobantes fiscales (NC restadas, anulados excluidos).`,
      columnas,
      grupos: [{ filas: meses.map(fila) }],
      totales: fila(tot),
      grafico: meses.map((m) => ({ label: m.mes.slice(0, 3), valor: m.netoVentas })),
    };
  }

  function reporteClientes() {
    const loc = normTxt(state.repLocalidad).trim();
    const lista = Object.entries(state.clientes).map(([clave, c]) => ({
      clave, ...c, vend: vendedorDeCliente(c), saldo: Number(state.ctacte.saldos?.[clave]?.saldo) || 0,
    })).filter((c) => {
      if (state.repVendedor && claveVendedor(c.vend) !== state.repVendedor) return false;
      if (state.repProvincia && normProv(c.provincia) !== normProv(state.repProvincia)) return false;
      if (loc && !normTxt(c.localidad).includes(loc)) return false;
      if (state.repSoloSaldo && c.saldo <= 0.01) return false;
      return true;
    });
    const columnas = [
      { label: 'Cód.' }, { label: 'Razón social' }, { label: 'CUIT' }, { label: 'Domicilio' }, { label: 'Localidad' },
      { label: 'Provincia' }, { label: 'Teléfono' }, { label: 'Cond. IVA' }, { label: 'Saldo', num: true, fmt: 'money' },
    ];
    const grupos = new Map();
    lista.forEach((c) => {
      const k = etiquetaVendedor(c.vend);
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(c);
    });
    const orden = [...grupos.keys()].sort((a, b) => (a === 'Sin vendedor') - (b === 'Sin vendedor') || a.localeCompare(b, 'es'));
    const fila = (c) => [c.codigo || '', c.nombre || '', c.cuit || c.clave, [c.direccion, c.cp ? `(${c.cp})` : ''].filter(Boolean).join(' '),
      c.localidad || '', c.provincia || '', c.telefono || '', c.condicion || '', r2(c.saldo)];
    const filtros = [state.repProvincia && `Provincia: ${state.repProvincia}`, state.repLocalidad && `Localidad: ${state.repLocalidad}`, state.repSoloSaldo && 'Solo con saldo'].filter(Boolean);
    return {
      titulo: 'Listado de clientes',
      subtitulo: `${lista.length} clientes${filtros.length ? ' · ' + filtros.join(' · ') : ''} · agrupados por vendedor`,
      columnas,
      grupos: orden.map((k) => {
        const cs = grupos.get(k).sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'));
        return {
          titulo: `${k} (${cs.length})`,
          filas: cs.map(fila),
          totales: ['', `Subtotal ${k}`, '', '', '', '', '', '', r2(cs.reduce((s, c) => s + c.saldo, 0))],
        };
      }),
      totales: ['', 'Total', '', '', '', '', '', '', r2(lista.reduce((s, c) => s + c.saldo, 0))],
      apaisado: true,
    };
  }

  function reporteLibroIva() {
    const mes = state.repMes;
    const comps = comprobantesFiscales().filter((c) => fechaDe(c).slice(0, 7) === mes)
      .sort((a, b) => fechaDe(a).localeCompare(fechaDe(b)) || String(a.numero || '').localeCompare(String(b.numero || '')));
    const columnas = [
      { label: 'Fecha', fmt: 'date' }, { label: 'Comprobante' }, { label: 'Número' }, { label: 'Cliente' }, { label: 'CUIT' },
      { label: 'Cond. IVA' }, { label: 'Neto gravado', num: true, fmt: 'money' }, { label: 'IVA', num: true, fmt: 'money' },
      { label: 'Percep. IIBB', num: true, fmt: 'money' }, { label: 'Total', num: true, fmt: 'money' },
    ];
    const t = { neto: 0, iva: 0, perc: 0, total: 0 };
    const porTipo = {};
    const filas = comps.map((c) => {
      const sg = esNotaCredito(c) ? -1 : 1;
      const neto = sg * (Number(c.neto) || 0);
      const iva = sg * (Number(c.ivaMonto) || 0);
      const perc = sg * (Number(c.percepcionMonto) || 0);
      const total = sg * (Number(c.total) || 0);
      t.neto += neto; t.iva += iva; t.perc += perc; t.total += total;
      const tipo = TIPOS_COMPROBANTE[c.tipo] || c.tipo;
      porTipo[tipo] = porTipo[tipo] || { n: 0, neto: 0, iva: 0, perc: 0, total: 0 };
      Object.assign(porTipo[tipo], { n: porTipo[tipo].n + 1, neto: porTipo[tipo].neto + neto, iva: porTipo[tipo].iva + iva, perc: porTipo[tipo].perc + perc, total: porTipo[tipo].total + total });
      const cli = state.clientes[c.clienteClave] || {};
      return [fechaDe(c), tipo, c.numero || '', c.clienteNombre || '', c.clienteCuit || '', c.clienteCondicion || cli.condicion || '',
        r2(neto), r2(iva), r2(perc), r2(total)];
    });
    const [aa, mm] = mes.split('-');
    const resumen = Object.entries(porTipo).map(([tipo, x]) => ['', `${tipo} (${x.n})`, '', '', '', '', r2(x.neto), r2(x.iva), r2(x.perc), r2(x.total)]);
    return {
      titulo: `Libro IVA Ventas · ${MESES[Number(mm) - 1] || ''} ${aa || ''}`,
      subtitulo: `${comps.length} comprobantes · Notas de crédito en negativo · Anulados excluidos`,
      columnas,
      grupos: [{ filas }, ...(resumen.length > 1 ? [{ titulo: 'Resumen por tipo de comprobante', filas: resumen }] : [])],
      totales: ['', 'Total del período', '', '', '', '', r2(t.neto), r2(t.iva), r2(t.perc), r2(t.total)],
      apaisado: true,
    };
  }

  function reporteDeudores() {
    const hoy = hoyISO();
    const detalle = state.repDetalle;
    const pend = movsCtaCte().filter((m) => m.tipo === 'debe' && !m.anulado && Number(m.saldoPendiente) > 0.01);
    // Por vendedor → cliente, con antigüedad de la deuda
    const vendedores = new Map();
    pend.forEach((m) => {
      const cli = state.clientes[m.clave] || { nombre: m.clienteNombre || m.clave };
      const vend = vendedorDeCliente(cli);
      if (state.repVendedor && claveVendedor(vend) !== state.repVendedor) return;
      if (state.repProvincia && normProv(cli.provincia) !== normProv(state.repProvincia)) return;
      const kv = etiquetaVendedor(vend);
      if (!vendedores.has(kv)) vendedores.set(kv, new Map());
      const clientes = vendedores.get(kv);
      if (!clientes.has(m.clave)) clientes.set(m.clave, { cli, movs: [] });
      clientes.get(m.clave).movs.push(m);
    });
    // Créditos sin imputar: se restan del saldo del cliente
    const libreDe = (clave) => movsCtaCte().filter((m) => m.clave === clave).reduce((s, m) => s + haberDisponible(m), 0);
    const tramo = (dias) => (dias <= 30 ? 0 : (dias <= 60 ? 1 : (dias <= 90 ? 2 : 3)));
    const columnas = detalle
      ? [{ label: 'Cliente / Comprobante' }, { label: 'Fecha', fmt: 'date' }, { label: 'Días', num: true, fmt: 'int' },
        { label: 'Importe', num: true, fmt: 'money' }, { label: 'Pendiente', num: true, fmt: 'money' }, { label: 'A cuenta', num: true, fmt: 'money' }, { label: 'Saldo', num: true, fmt: 'money' }]
      : [{ label: 'Cód.' }, { label: 'Cliente' }, { label: 'Localidad' }, { label: 'Comp.', num: true, fmt: 'int' }, { label: '0–30 días', num: true, fmt: 'money' },
        { label: '31–60', num: true, fmt: 'money' }, { label: '61–90', num: true, fmt: 'money' }, { label: '+90', num: true, fmt: 'money' },
        { label: 'A cuenta', num: true, fmt: 'money' }, { label: 'Saldo', num: true, fmt: 'money' }];
    const totalGral = { pend: 0, libre: 0, tramos: [0, 0, 0, 0], n: 0 };
    const orden = [...vendedores.keys()].sort((a, b) => (a === 'Sin vendedor') - (b === 'Sin vendedor') || a.localeCompare(b, 'es'));
    const grupos = orden.map((kv) => {
      const clientes = [...vendedores.get(kv).entries()].sort((a, b) => String(a[1].cli.nombre || '').localeCompare(String(b[1].cli.nombre || ''), 'es'));
      const tv = { pend: 0, libre: 0, tramos: [0, 0, 0, 0], n: 0 };
      const filas = [];
      clientes.forEach(([clave, { cli, movs }]) => {
        movs.sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')));
        const tramos = [0, 0, 0, 0];
        let total = 0;
        movs.forEach((m) => {
          const p = Number(m.saldoPendiente) || 0;
          tramos[tramo(diasEntre(m.fecha, hoy))] += p;
          total += p;
        });
        const libre = libreDe(clave);
        tv.pend += total; tv.libre += libre; tv.n += movs.length;
        tramos.forEach((x, i) => { tv.tramos[i] += x; });
        if (detalle) {
          filas.push([`${cli.codigo ? cli.codigo + ' · ' : ''}${cli.nombre || clave}`, '', '', null, null, libre ? -r2(libre) : null, r2(total - libre)]);
          movs.forEach((m) => filas.push([`   ${m.comprobanteLabel || ''}`, String(m.fecha || '').slice(0, 10), diasEntre(m.fecha, hoy), r2(m.monto), r2(m.saldoPendiente), null, null]));
        } else {
          filas.push([cli.codigo || '', cli.nombre || clave, cli.localidad || '', movs.length, ...tramos.map(r2), libre ? -r2(libre) : 0, r2(total - libre)]);
        }
      });
      totalGral.pend += tv.pend; totalGral.libre += tv.libre; totalGral.n += tv.n;
      tv.tramos.forEach((x, i) => { totalGral.tramos[i] += x; });
      const totales = detalle
        ? [`Subtotal ${kv}`, '', '', null, r2(tv.pend), tv.libre ? -r2(tv.libre) : null, r2(tv.pend - tv.libre)]
        : ['', `Subtotal ${kv}`, '', tv.n, ...tv.tramos.map(r2), tv.libre ? -r2(tv.libre) : 0, r2(tv.pend - tv.libre)];
      return { titulo: `${kv} · ${clientes.length} cliente${clientes.length === 1 ? '' : 's'}`, filas, totales };
    });
    return {
      titulo: 'Comprobantes con saldo por vendedor (deudores)',
      subtitulo: `Al ${fmtFecha(hoy)} · antigüedad desde la fecha del comprobante${state.repProvincia ? ` · ${state.repProvincia}` : ''}`,
      columnas,
      grupos,
      totales: detalle
        ? ['Total general', '', '', null, r2(totalGral.pend), totalGral.libre ? -r2(totalGral.libre) : null, r2(totalGral.pend - totalGral.libre)]
        : ['', 'Total general', '', totalGral.n, ...totalGral.tramos.map(r2), totalGral.libre ? -r2(totalGral.libre) : 0, r2(totalGral.pend - totalGral.libre)],
      apaisado: !detalle,
    };
  }

  function reporteComisiones() {
    const enPeriodo = (x) => enRango(fechaDe(x), state.repDesde, state.repHasta);
    const porVend = new Map();
    const entrada = (v) => {
      const k = claveVendedor(v);
      if (!porVend.has(k)) porVend.set(k, { vend: v, ventas: 0, neto: 0, nc: 0, ncN: 0 });
      return porVend.get(k);
    };
    ventasVigentes().filter(enPeriodo).forEach((v) => {
      const vend = vendedorDeOperacion(v);
      if (state.repVendedor && claveVendedor(vend) !== state.repVendedor) return;
      const e = entrada(vend);
      e.ventas += 1;
      e.neto += Number(v.neto) || 0;
    });
    comprobantesFiscales().filter((c) => esNotaCredito(c) && enPeriodo(c)).forEach((c) => {
      const vend = vendedorDeOperacion(c);
      if (state.repVendedor && claveVendedor(vend) !== state.repVendedor) return;
      const e = entrada(vend);
      e.nc += Number(c.neto) || 0;
      e.ncN += 1;
    });
    const columnas = [
      { label: 'Vendedor' }, { label: 'Ventas', num: true, fmt: 'int' }, { label: 'Neto vendido', num: true, fmt: 'money' },
      { label: 'NC', num: true, fmt: 'int' }, { label: 'Neto NC', num: true, fmt: 'money' }, { label: 'Base comisión', num: true, fmt: 'money' },
      { label: 'Comisión %', num: true, fmt: 'pct' }, { label: 'Comisión', num: true, fmt: 'money' },
    ];
    const t = { ventas: 0, neto: 0, nc: 0, ncN: 0, com: 0 };
    const filas = [...porVend.values()].sort((a, b) => etiquetaVendedor(a.vend).localeCompare(etiquetaVendedor(b.vend), 'es')).map((e) => {
      const base = e.neto - e.nc;
      const pct = Number(e.vend && e.vend.comisionPct) || 0;
      const com = r2(base * pct / 100);
      t.ventas += e.ventas; t.neto += e.neto; t.nc += e.nc; t.ncN += e.ncN; t.com += com;
      return [etiquetaVendedor(e.vend), e.ventas, r2(e.neto), e.ncN, e.nc ? -r2(e.nc) : 0, r2(base), pct, com];
    });
    return {
      titulo: 'Liquidación de comisiones',
      subtitulo: `Del ${fmtFecha(state.repDesde)} al ${fmtFecha(state.repHasta)} · base: neto de ventas (sin IVA ni percepciones) menos notas de crédito`,
      columnas,
      grupos: [{ filas }],
      totales: ['Total', t.ventas, r2(t.neto), t.ncN, t.nc ? -r2(t.nc) : 0, r2(t.neto - t.nc), null, r2(t.com)],
    };
  }

  function construirReporte() {
    switch (state.repTab) {
      case 'clientes': return reporteClientes();
      case 'libro_iva': return reporteLibroIva();
      case 'deudores': return reporteDeudores();
      case 'comisiones': return reporteComisiones();
      default: return reporteVentasMensuales();
    }
  }

  function tablaReporteHtml(rep) {
    const cols = rep.columnas;
    const celdas = (f, tag = 'td') => f.map((v, i) => `<${tag} class="${cols[i] && cols[i].num ? 'num' : ''}">${esc(formatearCelda(v, cols[i] || {}))}</${tag}>`).join('');
    const filas = rep.grupos.map((g) => `
      ${g.titulo ? `<tr class="erp-row-grupo"><td colspan="${cols.length}">${esc(g.titulo)}</td></tr>` : ''}
      ${g.filas.map((f) => `<tr>${celdas(f)}</tr>`).join('')}
      ${g.totales ? `<tr class="erp-row-subtotal">${celdas(g.totales)}</tr>` : ''}`).join('');
    const vacio = rep.grupos.every((g) => !g.filas.length);
    return vacio
      ? `<div class="erp-empty"><strong>Sin datos para este reporte</strong>Probá con otro período o filtro.</div>`
      : `<div class="erp-table-wrap"><table class="erp-table erp-table--reporte">
          <thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
          <tbody>${filas}</tbody>
          ${rep.totales ? `<tfoot><tr class="erp-row-total">${celdas(rep.totales)}</tr></tfoot>` : ''}
        </table></div>`;
  }

  function graficoBarrasHtml(datos) {
    const max = Math.max(...datos.map((d) => d.valor), 0);
    if (max <= 0) return '';
    const corto = (n) => (n >= 1e6 ? `$ ${(n / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M` : `$ ${Math.round(n / 1000).toLocaleString('es-AR')} mil`);
    return `<figure class="erp-graf"><figcaption>Neto vendido por mes</figcaption>
      <div class="erp-barras">
        ${datos.map((d) => `<div class="erp-barra" title="${esc(d.label)}: ${esc(money(d.valor))}">
          <div class="erp-barra-val">${d.valor === max ? corto(d.valor) : ''}</div>
          <div class="erp-barra-col" style="height:${d.valor > 0 ? Math.max(2, Math.round((d.valor / max) * 100)) : 0}%"></div>
          <div class="erp-barra-lbl">${esc(d.label)}</div>
        </div>`).join('')}
      </div></figure>`;
  }

  function renderReportes() {
    const root = document.getElementById('erp-reportes-root');
    if (!root) return;
    if (state.repTab === 'comisiones' && state.user.rol !== 'admin') state.repTab = 'ventas_mes';
    const tab = state.repTab;
    const anios = [...new Set([String(new Date().getFullYear()), ...state.ventas.map(fechaDe), ...state.comprobantes.map(fechaDe)]
      .map((f) => String(f).slice(0, 4)).filter((a) => /^\d{4}$/.test(a)))].sort().reverse();
    const provincias = [...new Set(Object.values(state.clientes).map((c) => String(c.provincia || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    const selVend = `<select class="erp-select" id="rep-vend" aria-label="Vendedor">
        <option value="">Todos los vendedores</option>
        ${vendedoresEnUso().map(([k, l]) => `<option value="${esc(k)}"${state.repVendedor === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}
        <option value="sin"${state.repVendedor === 'sin' ? ' selected' : ''}>Sin vendedor</option>
      </select>`;
    const selProv = `<select class="erp-select" id="rep-prov" aria-label="Provincia">
        <option value="">Todas las provincias</option>
        ${provincias.map((p) => `<option value="${esc(p)}"${state.repProvincia === p ? ' selected' : ''}>${esc(p)}</option>`).join('')}
      </select>`;
    const filtros = {
      ventas_mes: `<select class="erp-select" id="rep-anio" aria-label="Año">${anios.map((a) => `<option value="${a}"${state.repAnio === a ? ' selected' : ''}>${a}</option>`).join('')}</select>${selVend}`,
      clientes: `${selVend}${selProv}<input type="search" class="erp-input" id="rep-loc" value="${esc(state.repLocalidad)}" placeholder="Localidad" aria-label="Localidad" style="flex:0 1 180px;" />
        <label class="erp-inline-lbl"><input type="checkbox" id="rep-saldo" ${state.repSoloSaldo ? 'checked' : ''} /> Solo con saldo</label>`,
      libro_iva: `<label class="erp-inline-lbl">Período <input type="month" class="erp-input" id="rep-mes" value="${esc(state.repMes)}" /></label>`,
      deudores: `${selVend}${selProv}<label class="erp-inline-lbl"><input type="checkbox" id="rep-det" ${state.repDetalle ? 'checked' : ''} /> Detalle por comprobante</label>`,
      comisiones: `<label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="rep-desde" value="${esc(state.repDesde)}" /></label>
        <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="rep-hasta" value="${esc(state.repHasta)}" /></label>${selVend}`,
    }[tab] || '';

    const rep = construirReporte();
    const sinVendedores = (tab === 'comisiones' || tab === 'deudores') && !listaVendedores().length;

    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Listados y Reportes</h2>
            <p class="erp-panel-sub">${esc(rep.subtitulo || '')}</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="erp-btn" id="rep-csv">Exportar (CSV)</button>
            <button type="button" class="erp-btn erp-btn--pri" id="rep-print">Imprimir</button>
          </div>
        </div>
        <div class="erp-seg" style="margin-bottom:12px;">
          ${REPORTES.filter(([k]) => k !== 'comisiones' || state.user.rol === 'admin')
            .map(([k, l]) => `<button type="button" class="${tab === k ? 'active' : ''}" data-rep="${k}">${l}</button>`).join('')}
        </div>
        <div class="erp-toolbar">${filtros}</div>
        ${sinVendedores ? `<div class="erp-cli-strip erp-cli-strip--deuda" style="margin-bottom:12px;"><span>No hay vendedores cargados: ${state.user.rol === 'admin' ? 'dalos de alta en Configuración, Vendedores, y asignalos en la ficha de cada cliente.' : 'los carga el administrador en Configuración.'}</span></div>` : ''}
        ${rep.grafico ? graficoBarrasHtml(rep.grafico) : ''}
        ${tablaReporteHtml(rep)}
      </div>`;

    const re = () => renderVistaActiva();
    root.querySelectorAll('[data-rep]').forEach((b) => b.addEventListener('click', () => { state.repTab = b.dataset.rep; re(); }));
    document.getElementById('rep-anio')?.addEventListener('change', (e) => { state.repAnio = e.target.value; re(); });
    document.getElementById('rep-vend')?.addEventListener('change', (e) => { state.repVendedor = e.target.value; re(); });
    document.getElementById('rep-prov')?.addEventListener('change', (e) => { state.repProvincia = e.target.value; re(); });
    alBuscar('rep-loc', (v) => { state.repLocalidad = v; });
    document.getElementById('rep-saldo')?.addEventListener('change', (e) => { state.repSoloSaldo = e.target.checked; re(); });
    document.getElementById('rep-det')?.addEventListener('change', (e) => { state.repDetalle = e.target.checked; re(); });
    document.getElementById('rep-mes')?.addEventListener('change', (e) => { if (e.target.value) { state.repMes = e.target.value; re(); } });
    document.getElementById('rep-desde')?.addEventListener('change', (e) => { state.repDesde = e.target.value; re(); });
    document.getElementById('rep-hasta')?.addEventListener('change', (e) => { state.repHasta = e.target.value; re(); });
    document.getElementById('rep-csv')?.addEventListener('click', () => {
      const cols = rep.columnas;
      const filas = [cols.map((c) => c.label)];
      rep.grupos.forEach((g) => {
        if (g.titulo) filas.push([g.titulo]);
        g.filas.forEach((f) => filas.push(f.map((v, i) => csvCelda(v, cols[i] || {}))));
        if (g.totales) filas.push(g.totales.map((v, i) => csvCelda(v, cols[i] || {})));
      });
      if (rep.totales) filas.push(rep.totales.map((v, i) => csvCelda(v, cols[i] || {})));
      const nombre = normTxt(rep.titulo).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      descargarCsv(`${nombre}-${hoyISO()}.csv`, filas);
    });
    document.getElementById('rep-print')?.addEventListener('click', () => {
      if (!global.ErpPrint || !global.ErpPrint.imprimirListado) return;
      const cols = rep.columnas;
      const fmt = (f) => f.map((v, i) => formatearCelda(v, cols[i] || {}));
      global.ErpPrint.imprimirListado({
        titulo: rep.titulo,
        subtitulo: rep.subtitulo,
        empresa: state.config,
        columnas: cols,
        grupos: rep.grupos.map((g) => ({ titulo: g.titulo, filas: g.filas.map(fmt), totales: g.totales ? fmt(g.totales) : null })),
        totales: rep.totales ? fmt(rep.totales) : null,
        apaisado: rep.apaisado,
      });
    });
  }

  /* ─────────────── VISTA 9: FINANZAS Y CAJA ─────────────── */
  const CUENTAS = { efectivo: 'Efectivo', banco: 'Banco', mercadopago: 'Mercado Pago', cheques: 'Cheques' };
  const ESTADOS_CHEQUE = { en_cartera: 'En cartera', depositado: 'Depositado', acreditado: 'Acreditado', entregado_proveedor: 'Entregado a proveedor', rechazado: 'Rechazado' };
  const CATEGORIAS_MANUALES = {
    proveedor: 'Pago a proveedor', flete_logistica: 'Flete o expreso', impuestos: 'Impuestos', sueldos: 'Sueldos', servicios: 'Servicios o alquiler',
    retiro: 'Retiro', ajuste: 'Aporte o ajuste', otro: 'Otro',
  };
  const CATEGORIAS_CAJA = {
    ...CATEGORIAS_MANUALES, cobro_cliente: 'Cobro a cliente', cobranza: 'Cobro a cliente', venta_contado: 'Venta de contado', venta_cobro: 'Cobro de venta', anulacion_cobro: 'Cobro anulado',
    cheque_acreditado: 'Cheque acreditado', cheque_rechazado: 'Cheque rechazado', cheque_entregado_proveedor: 'Cheque entregado', cheque_en_cartera: 'Cheque a cartera', cheque_depositado: 'Cheque depositado',
  };
  function renderFinanzas() {
    const root = document.getElementById('erp-finanzas-root');
    if (!root) return;

    const s = state.finanzas.saldos || {};
    const movs = (state.finanzas.movimientos || []).filter((m) => (state.finCuenta === 'todos' || m.cuenta === state.finCuenta)
      && enRango(m.fecha, state.finDesde, state.finHasta) && coincideBusqueda([m.concepto, m.categoria], state.finSearch || ''));
    const suma = (tipo) => movs.filter((m) => m.tipo === tipo).reduce((t, m) => t + (Number(m.monto) || 0), 0);
    const cheques = state.finanzas.cheques || [];
    const chqLista = cheques.filter((c) => (state.chqEstado || 'todos') === 'todos' || c.estado === state.chqEstado)
      .sort((a, b) => (a.estado !== 'en_cartera') - (b.estado !== 'en_cartera') || String(a.fechaCobro || '').localeCompare(String(b.fechaCobro || '')));
    const enCartera = cheques.filter((c) => c.estado === 'en_cartera').length;

    root.innerHTML = `
      <div class="erp-kpi-grid">
        <div class="erp-kpi"><div class="erp-kpi-lbl">Efectivo / Caja</div><div class="erp-kpi-val">${money(s.efectivo)}</div></div>
        <div class="erp-kpi"><div class="erp-kpi-lbl">Banco / Transferencias</div><div class="erp-kpi-val">${money(s.banco)}</div></div>
        <div class="erp-kpi"><div class="erp-kpi-lbl">Mercado Pago</div><div class="erp-kpi-val">${money(s.mercadopago)}</div></div>
        <div class="erp-kpi erp-kpi--accent"><div class="erp-kpi-lbl">Cheques en Cartera</div><div class="erp-kpi-val">${money(s.cheques)}</div></div>
      </div>

      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Finanzas, Caja y Cartera de Cheques</h2>
            <p class="erp-panel-sub">Ingresos por cobros, pagos a proveedores, gastos fijos y acreditación de valores.</p>
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="erp-btn" id="fin-csv">Exportar CSV</button>
            <button type="button" class="erp-btn erp-btn--pri" id="fin-new">+ Nuevo Movimiento</button>
          </div>
        </div>

        <div class="erp-seg">
          <button type="button" class="${state.finTab === 'movimientos' ? 'active' : ''}" data-ftab="movimientos">Movimientos de Caja y Bancos</button>
          <button type="button" class="${state.finTab === 'cheques' ? 'active' : ''}" data-ftab="cheques">Cheques (${enCartera} en cartera)</button>
        </div>

        ${state.finTab === 'movimientos' ? `
          <div class="erp-toolbar">
            <input type="search" class="erp-input" id="fin-q" value="${esc(state.finSearch || '')}" placeholder="Concepto o categoría" aria-label="Buscar movimientos" />
            <select class="erp-select" id="fin-cta-filt" aria-label="Cuenta">
              <option value="todos">Todas las cuentas</option>
              <option value="efectivo"${state.finCuenta === 'efectivo' ? ' selected' : ''}>Efectivo</option>
              <option value="banco"${state.finCuenta === 'banco' ? ' selected' : ''}>Banco</option>
              <option value="mercadopago"${state.finCuenta === 'mercadopago' ? ' selected' : ''}>Mercado Pago</option>
              <option value="cheques"${state.finCuenta === 'cheques' ? ' selected' : ''}>Cheques</option>
            </select>
            <label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="fin-desde" value="${esc(state.finDesde || '')}" /></label>
            <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="fin-hasta" value="${esc(state.finHasta || '')}" /></label>
          </div>
          <div class="erp-totales erp-totales--izq"><span>Ingresos <strong>${money(suma('ingreso'))}</strong></span><span>Egresos <strong>${money(suma('egreso'))}</strong></span><span>Diferencia <strong>${money(suma('ingreso') - suma('egreso'))}</strong></span></div>
          <div class="erp-table-wrap"><table class="erp-table">
            <thead><tr><th>Fecha</th><th>Cuenta</th><th>Categoría</th><th>Concepto</th><th class="num">Ingreso</th><th class="num">Egreso</th><th></th></tr></thead>
            <tbody>
              ${movs.slice(0, tope('caja')).map((m) => `<tr>
                <td>${fmtFecha(m.fecha)}</td>
                <td>${esc(CUENTAS[m.cuenta] || m.cuenta)}</td>
                <td>${esc(CATEGORIAS_CAJA[m.categoria] || String(m.categoria || '—').replace(/_/g, ' '))}</td>
                <td>${esc(m.concepto)}</td>
                <td class="num" style="color:var(--erp-ok); font-weight:600;">${m.tipo === 'ingreso' ? money(m.monto) : '—'}</td>
                <td class="num" style="color:var(--erp-danger); font-weight:600;">${m.tipo === 'egreso' ? money(m.monto) : '—'}</td>
                <td class="num">${m.comprobanteId || m.chequeId || String(m.categoria || '').startsWith('cheque_') ? '' : `<button type="button" class="erp-btn erp-btn--sm erp-btn--ico fin-del" data-id="${esc(m.id)}" title="Eliminar" aria-label="Eliminar ${esc(m.concepto)}">${ico('borrar')}</button>`}</td>
              </tr>`).join('') || '<tr><td colspan="7" style="text-align:center; padding:24px;">No hay movimientos con ese filtro.</td></tr>'}
            </tbody>
          </table></div>${pieLista('caja', movs.length)}
          <p class="erp-nota">Los movimientos de cobros y cheques no se borran sueltos: se anula el recibo o se cambia el estado del cheque.</p>
        ` : `
          <div class="erp-toolbar"><select class="erp-select" id="chq-filt" aria-label="Estado del cheque">
            <option value="todos">Todos los cheques</option>
            ${Object.entries(ESTADOS_CHEQUE).map(([k, l]) => `<option value="${k}"${state.chqEstado === k ? ' selected' : ''}>${l}</option>`).join('')}
          </select></div>
          <div class="erp-table-wrap"><table class="erp-table">
            <thead><tr><th>N° Cheque</th><th>Banco / Librador</th><th>Vto. Cobro</th><th class="num">Importe</th><th>Estado</th></tr></thead>
            <tbody>
              ${chqLista.slice(0, tope('cheques')).map((ch) => `<tr>
                <td class="erp-mono"><strong>${esc(ch.numero)}</strong></td>
                <td>${esc(ch.banco)}<div class="erp-sub">${esc([ch.librador, ch.destino && `Entregado a ${ch.destino}`].filter(Boolean).join(' · '))}</div></td>
                <td class="${ch.estado === 'en_cartera' && ch.fechaCobro && ch.fechaCobro <= hoyISO() ? 'erp-vencida' : ''}">${fmtFecha(ch.fechaCobro)}${ch.estado === 'en_cartera' && ch.fechaCobro && ch.fechaCobro <= hoyISO() ? '<div class="erp-sub">Ya se puede depositar</div>' : ''}</td>
                <td class="num"><strong>${money(ch.monto)}</strong></td>
                <td>
                  ${ch.estado === 'anulado' ? '<span class="erp-badge erp-badge--danger">Anulado</span>' : `<select class="erp-select erp-select--sm chq-est-sel" data-id="${esc(ch.id)}" aria-label="Estado del cheque ${esc(ch.numero)}">
                    ${Object.entries(ESTADOS_CHEQUE).map(([k, l]) => `<option value="${k}"${ch.estado === k ? ' selected' : ''}>${l}</option>`).join('')}
                  </select>`}
                </td>
              </tr>`).join('') || '<tr><td colspan="5" style="text-align:center; padding:24px;">No hay cheques en ese estado.</td></tr>'}
            </tbody>
          </table></div>${pieLista('cheques', chqLista.length)}`}
      </div>`;

    root.querySelectorAll('[data-ftab]').forEach((b) => b.addEventListener('click', () => { state.finTab = b.dataset.ftab; renderVistaActiva(); }));
    document.getElementById('fin-cta-filt')?.addEventListener('change', (e) => { state.finCuenta = e.target.value; renderVistaActiva(); });
    document.getElementById('fin-desde')?.addEventListener('change', (e) => { state.finDesde = e.target.value; renderVistaActiva(); });
    document.getElementById('fin-hasta')?.addEventListener('change', (e) => { state.finHasta = e.target.value; renderVistaActiva(); });
    document.getElementById('chq-filt')?.addEventListener('change', (e) => { state.chqEstado = e.target.value; renderVistaActiva(); });
    alBuscar('fin-q', (v) => { state.finSearch = v; });
    document.getElementById('fin-new')?.addEventListener('click', () => abrirModalMovimientoFin());
    document.getElementById('fin-csv')?.addEventListener('click', () => {
      const csv = [['Fecha', 'Tipo', 'Cuenta', 'Categoria', 'Concepto', 'Monto']];
      movs.forEach((m) => csv.push([fmtFecha(m.fecha), m.tipo, m.cuenta, m.categoria, m.concepto, csvNum(m.monto)]));
      descargarCsv(`finanzas-distrijam-${hoyISO()}.csv`, csv);
    });

    root.querySelectorAll('.fin-del').forEach((b) => {
      alTocar(b, async () => {
        const m = movs.find((x) => x.id === b.dataset.id);
        if (!m || !await DJ.preguntar({ titulo: 'Eliminar el movimiento', texto: `${m.concepto} · ${money(m.monto)}. El saldo de la cuenta se corrige solo.`, si: 'Eliminar' })) return;
        await apiPost('finanzas_borrar', { id: m.id });
        await cargarTodoErp();
        notify('Movimiento eliminado', 'success');
      });
    });

    root.querySelectorAll('.chq-est-sel').forEach((sel) => alCambiar(sel, async () => {
      const ch = cheques.find((x) => x.id === sel.dataset.id);
      if (!ch) return;
      const datos = { id: ch.id, estado: sel.value };
      const volver = () => { sel.value = ch.estado; };
      if (sel.value === 'rechazado') {
        const r = await DJ.preguntar({
          titulo: `Cheque ${ch.numero} rechazado`, texto: `${ch.librador || ch.banco} · ${money(ch.monto)}. Sale de la cartera.`,
          si: 'Marcar rechazado', marca: ch.clienteClave ? 'Volver a cargarle la deuda al cliente' : '', marcada: true,
        });
        if (!r) return volver();
        datos.cargarDeuda = Boolean(r.marca);
      } else if (sel.value === 'entregado_proveedor') {
        const r = await DJ.preguntar({ titulo: `Entregar el cheque ${ch.numero}`, texto: `${money(ch.monto)}. Sale de la cartera.`, si: 'Entregar', campo: '¿A quién se lo entregás?', obligatorio: true });
        if (!r) return volver();
        datos.destino = r.texto;
      }
      await apiPost('finanzas_cheque_estado', datos);
      await cargarTodoErp();
      notify(`Cheque ${ch.numero}: ${ESTADOS_CHEQUE[datos.estado].toLowerCase()}`, 'success');
    }));
  }

  function abrirModalMovimientoFin() {
    abrirModal({
      title: 'Registrar Movimiento de Caja / Banco',
      bodyHtml: `
        <div class="erp-field-row-3">
          <div class="erp-field"><label>Tipo</label>
            <select class="erp-select" id="mfin-tipo"><option value="egreso">Egreso / Gasto</option><option value="ingreso">Ingreso</option></select>
          </div>
          <div class="erp-field"><label>Cuenta</label>
            <select class="erp-select" id="mfin-cta">
              <option value="efectivo">Efectivo</option>
              <option value="banco">Banco</option>
              <option value="mercadopago">Mercado Pago</option>
            </select>
          </div>
          <div class="erp-field"><label>Categoría</label>
            <select class="erp-select" id="mfin-cat">${Object.entries(CATEGORIAS_MANUALES).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
          </div>
        </div>
        <div class="erp-field-row-3">
          <div class="erp-field"><label>Importe ($)</label><input type="number" step="0.01" min="0.01" class="erp-input" id="mfin-monto" /></div>
          <div class="erp-field"><label>Fecha</label><input type="date" class="erp-input" id="mfin-fecha" value="${hoyISO()}" max="${hoyISO()}" /></div>
          <div class="erp-field"><label>Concepto</label><input type="text" class="erp-input" id="mfin-conc" placeholder="Ej: Pago flete Vía Cargo" /></div>
        </div>`,
      footHtml: `<button type="button" class="erp-btn" id="mfin-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="mfin-save">Registrar</button>`,
      onMount: (body, foot) => {
        foot.querySelector('#mfin-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#mfin-save'), async () => {
          const monto = Number(body.querySelector('#mfin-monto').value) || 0;
          const concepto = body.querySelector('#mfin-conc').value.trim();
          if (monto <= 0 || !concepto) { notify('Ingresá concepto e importe válido.', 'error'); return; }
          await apiPost('finanzas_movimiento', {
            tipo: body.querySelector('#mfin-tipo').value,
            cuenta: body.querySelector('#mfin-cta').value,
            categoria: body.querySelector('#mfin-cat').value,
            fecha: body.querySelector('#mfin-fecha').value,
            monto,
            concepto,
          });
          await cargarTodoErp();
          cerrarModal();
          notify('Movimiento registrado', 'success');
        });
      },
    });
  }

  /* ─────────────── VISTA 10: CONFIGURACIÓN Y USUARIOS ─────────────── */
  const CFG_TABS = [['empresa', 'Empresa y facturación'], ['usuarios', 'Usuarios'], ['vendedores', 'Vendedores'], ['registro', 'Registro de cambios']];

  function renderConfig() {
    const root = document.getElementById('erp-config-root');
    if (!root) return;
    root.innerHTML = `
      <div class="erp-seg" aria-label="Secciones de configuración">
        ${CFG_TABS.map(([k, l]) => `<button type="button" class="${state.cfgTab === k ? 'active' : ''}" data-cfg="${k}">${l}</button>`).join('')}
      </div>
      <div id="cfg-cont"></div>`;
    root.querySelectorAll('[data-cfg]').forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.cfg === state.cfgTab || !await soltarConfig()) return;
      state.cfgTab = b.dataset.cfg;
      renderVistaActiva();
    }));
    const cont = document.getElementById('cfg-cont');
    ({ usuarios: cfgUsuarios, vendedores: cfgVendedores, registro: cfgRegistro }[state.cfgTab] || cfgEmpresa)(cont);
  }

  function cfgEmpresa(root) {
    const c = state.config;
    // Jurisdicciones de percepción: las tres con las que trabaja Distrijam y las que se hayan agregado
    const jurisdicciones = [...new Set(['Corrientes', 'Chaco', 'Misiones', ...Object.keys(c.percepcionesIibb || {})])];
    const autos = String(c.percepcionesAuto ?? 'Misiones').split(',').map(normProv);
    const campo = (k, etiqueta, extra = '') => `<div class="erp-field"><label for="cfg-${k}">${etiqueta}</label><input class="erp-input" id="cfg-${k}" data-k="${k}" value="${esc(c[k] ?? '')}" ${extra} /></div>`;
    root.innerHTML = `
      <form id="cfg-form" class="erp-panel">
        <h2 class="erp-subtit">Datos de la empresa</h2>
        <p class="erp-panel-sub">Salen en presupuestos, remitos, recibos, etiquetas y en la cuenta que ve el cliente.</p>
        <div class="erp-field-row-3">
          ${campo('empresa', 'Razón social', 'required')}
          ${campo('cuit', 'CUIT')}
          ${campo('condicionIva', 'Condición frente al IVA')}
        </div>
        <div class="erp-field-row-3">
          ${campo('direccion', 'Dirección')}
          ${campo('localidad', 'Localidad')}
          ${campo('provincia', 'Provincia', 'list="cfg-provincias"')}
        </div>
        <div class="erp-field-row-3">
          ${campo('telefono', 'Teléfono', 'type="tel"')}
          ${campo('email', 'Email', 'type="email"')}
          ${campo('inicioActividades', 'Inicio de actividades', 'placeholder="dd/mm/aaaa"')}
        </div>
        <div class="erp-field-row-3">
          ${campo('puntoVenta', 'Punto de venta', 'inputmode="numeric"')}
          ${campo('ivaPct', 'IVA por defecto (%)', 'type="number" step="0.5" min="0" max="50"')}
          ${campo('diasValidez', 'Validez de presupuestos (días)', 'type="number" min="1" max="365"')}
        </div>
        <datalist id="cfg-provincias">${PROVINCIAS_AR.map((p) => `<option value="${esc(p)}"></option>`).join('')}</datalist>

        <h2 class="erp-subtit">Datos para transferencias</h2>
        <div class="erp-field-row">
          ${campo('banco', 'Banco')}
          ${campo('titularCuenta', 'Titular')}
        </div>
        <div class="erp-field-row">
          ${campo('cbu', 'CBU', 'inputmode="numeric" maxlength="22"')}
          ${campo('aliasCbu', 'Alias')}
        </div>

        <h2 class="erp-subtit">Descuentos por pago y percepciones</h2>
        <div class="erp-field-row-3">
          ${campo('bonifPago30Pct', 'Pago a 30 días (%)', 'type="number" step="0.01" min="0" max="100"')}
          ${campo('bonifPago60Pct', 'Pago a 60 días (%)', 'type="number" step="0.01" min="0" max="100"')}
          ${campo('diasGraciaPago', 'Tolerancia (días)', 'type="number" min="0" max="30"')}
        </div>
        ${campo('provinciasBonifFija', 'Provincias con la bonificación siempre en la factura', 'placeholder="Misiones"')}
        <div class="erp-table-wrap"><table class="erp-table" id="cfg-perc-tabla">
          <thead><tr><th>Percepción de IIBB</th><th class="num">Alícuota %</th><th>Aplicar sola</th></tr></thead>
          <tbody>
            ${jurisdicciones.map((j) => `<tr>
              <td><strong>${esc(j)}</strong></td>
              <td class="num"><input type="text" inputmode="decimal" class="erp-input cfg-perc-alic" data-jur="${esc(j)}" aria-label="Alícuota de ${esc(j)}" value="${esc(String((c.percepcionesIibb || {})[j] ?? 0).replace('.', ','))}" /></td>
              <td><label class="erp-inline-lbl"><input type="checkbox" class="cfg-perc-auto" data-jur="${esc(j)}" ${autos.includes(normProv(j)) ? 'checked' : ''} /> A clientes de ${esc(j)}</label></td>
            </tr>`).join('')}
          </tbody>
        </table></div>
        <p class="erp-nota">En la ficha de cada cliente se puede excluir o forzar una jurisdicción.</p>
        <div class="erp-field"><label for="cfg-leyendaFactura">Leyenda al pie de las facturas</label>
          <textarea class="erp-textarea" id="cfg-leyendaFactura" data-k="leyendaFactura" rows="4" maxlength="600">${esc(c.leyendaFactura || '')}</textarea></div>
        <div class="erp-fila-botones erp-fila-botones--entre">
          <a class="erp-btn" href="api.php?a=backup_erp" target="_blank" rel="noopener">Descargar copia de seguridad</a>
          <button type="submit" class="erp-btn erp-btn--pri" id="cfg-guardar">Guardar configuración</button>
        </div>
        <p class="erp-nota">Además, el sistema guarda solo una copia por día de los últimos 30 días.</p>
      </form>`;

    const form = document.getElementById('cfg-form');
    form.addEventListener('input', () => { state.cfgSucia = true; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('cfg-guardar');
      if (btn.disabled) return;
      btn.disabled = true;
      const datos = Object.fromEntries([...form.querySelectorAll('[data-k]')].map((x) => [x.dataset.k, x.type === 'number' ? Number(x.value) || 0 : x.value.trim()]));
      datos.percepcionesIibb = Object.fromEntries([...form.querySelectorAll('.cfg-perc-alic')]
        .map((inp) => [inp.dataset.jur, Math.max(0, Number(String(inp.value).replace(',', '.')) || 0)]));
      datos.percepcionesAuto = [...form.querySelectorAll('.cfg-perc-auto:checked')].map((chk) => chk.dataset.jur).join(',');
      try {
        await apiPost('config_erp', datos);
        state.cfgSucia = false;
        await cargarTodoErp();
        notify('Configuración guardada', 'success');
      } catch (err) { notify(err.message, 'error'); }
      btn.disabled = false;
    });
  }

  function cfgUsuarios(root) {
    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Usuarios</h2>
            <p class="erp-panel-sub">Una persona, un usuario: así el registro de cambios dice quién hizo cada cosa.</p>
          </div>
          <button type="button" class="erp-btn erp-btn--pri" id="usr-new">Nuevo usuario</button>
        </div>
        <div class="erp-table-wrap"><table class="erp-table">
          <thead><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Estado</th><th><span class="sr-only">Acciones</span></th></tr></thead>
          <tbody>
            <tr><td class="erp-mono"><strong>admin</strong></td><td>Administrador principal</td><td>${NOMBRE_ROL.admin}</td><td><span class="erp-badge erp-badge--ok">Activo</span></td><td class="erp-sub num">Siempre activo</td></tr>
            ${state.usuarios.map((u) => `<tr>
              <td class="erp-mono"><strong>${esc(u.usuario)}</strong></td>
              <td>${esc(u.nombre)}</td>
              <td>${esc(NOMBRE_ROL[u.rol] || u.rol)}</td>
              <td><span class="erp-badge erp-badge--${u.activo ? 'ok' : 'neutral'}">${u.activo ? 'Activo' : 'Sin acceso'}</span></td>
              <td class="num erp-acciones">
                <button type="button" class="erp-btn erp-btn--sm usr-edit" data-id="${esc(u.id)}">Editar</button>
                <button type="button" class="erp-btn erp-btn--sm erp-btn--ico usr-del" data-id="${esc(u.id)}" aria-label="Eliminar a ${esc(u.nombre)}" title="Eliminar">${ico('borrar')}</button>
              </td>
            </tr>`).join('')}
          </tbody>
        </table></div>
        <dl class="erp-datos erp-datos--roles">
          <div><dt>Administrador</dt><dd>Todo, incluidas la caja, los precios y esta pantalla.</dd></div>
          <div><dt>Ventas</dt><dd>Cotizar, vender, facturar, cobrar y ver clientes y stock.</dd></div>
          <div><dt>Depósito</dt><dd>Armar pedidos, etiquetas, remitos, stock y tareas. No ve precios.</dd></div>
        </dl>
      </div>`;
    document.getElementById('usr-new').addEventListener('click', () => abrirModalUsuario());
    root.querySelectorAll('.usr-edit').forEach((b) => b.addEventListener('click', () => abrirModalUsuario(b.dataset.id)));
    root.querySelectorAll('.usr-del').forEach((b) => alTocar(b, async () => {
      const u = state.usuarios.find((x) => x.id === b.dataset.id);
      if (!u || !await DJ.preguntar({ titulo: `Eliminar a ${u.nombre}`, texto: 'No puede entrar más. Lo que hizo queda en el registro. Si es por un tiempo, conviene editarlo y sacarle el acceso.', si: 'Eliminar' })) return;
      await apiPost('usuarios', { op: 'borrar', id: u.id });
      await cargarTodoErp();
      notify('Usuario eliminado', 'success');
    }));
  }

  function abrirModalUsuario(id = '') {
    const u = state.usuarios.find((x) => x.id === id) || { usuario: '', nombre: '', rol: 'ventas', activo: true };
    abrirModal({
      title: id ? `Editar a ${u.nombre}` : 'Nuevo usuario',
      bodyHtml: `
        <div class="erp-field-row">
          <div class="erp-field"><label for="musr-n">Nombre y apellido</label><input class="erp-input" id="musr-n" value="${esc(u.nombre)}" autocomplete="off" /></div>
          <div class="erp-field"><label for="musr-u">Usuario para entrar</label><input class="erp-input" id="musr-u" value="${esc(u.usuario)}" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="sin espacios" /></div>
        </div>
        <div class="erp-field"><label for="musr-r">Rol</label>
          <select class="erp-select" id="musr-r">
            ${[['ventas', 'Ventas: cotiza, vende, factura y cobra'], ['deposito', 'Depósito: arma pedidos y stock, sin precios'], ['admin', 'Administrador: todo']].map(([k, l]) => `<option value="${k}"${u.rol === k ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="erp-field"><label for="musr-p">${id ? 'Contraseña nueva (vacía = sigue la misma)' : 'Contraseña'}</label>
          <input type="password" class="erp-input" id="musr-p" autocomplete="new-password" /><small class="erp-ayuda">Al menos 8 caracteres. Después la puede cambiar desde «Mi cuenta».</small></div>
        ${id ? `<label class="erp-inline-lbl"><input type="checkbox" id="musr-a" ${u.activo ? 'checked' : ''} /> Puede entrar al sistema</label>` : ''}`,
      footHtml: `<button type="button" class="erp-btn" id="musr-cancel">Cancelar</button><button type="button" class="erp-btn erp-btn--pri" id="musr-save">${id ? 'Guardar' : 'Crear usuario'}</button>`,
      onMount: (body, foot) => {
        foot.querySelector('#musr-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#musr-save'), async () => {
          const clave = body.querySelector('#musr-p').value;
          if ((!id || clave) && clave.length < 8) throw new Error('La contraseña necesita al menos 8 caracteres.');
          await apiPost('usuarios', {
            id,
            usuario: body.querySelector('#musr-u').value.trim(),
            nombre: body.querySelector('#musr-n').value.trim(),
            rol: body.querySelector('#musr-r').value,
            clave,
            activo: id ? body.querySelector('#musr-a').checked : true,
          });
          await cargarTodoErp();
          cerrarModal();
          notify(id ? 'Usuario actualizado' : 'Usuario creado', 'success');
        });
      },
    });
  }

  // Código, nombre, comisión % y activo
  function cfgVendedores(root) {
    const edit = listaVendedores().map((v) => ({ ...v }));
    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head">
          <div>
            <h2>Vendedores y comisiones</h2>
            <p class="erp-panel-sub">Cada cliente tiene su vendedor. La comisión se liquida en Reportes, Comisiones.</p>
          </div>
          <div class="erp-fila-botones">
            <button type="button" class="erp-btn" id="cfg-vend-add">Agregar vendedor</button>
            <button type="button" class="erp-btn erp-btn--pri" id="cfg-vend-save">Guardar</button>
          </div>
        </div>
        <div class="erp-table-wrap"><table class="erp-table">
          <thead><tr><th>Código</th><th>Nombre</th><th class="num">Comisión %</th><th>Estado</th><th class="num">Clientes</th><th><span class="sr-only">Quitar</span></th></tr></thead>
          <tbody id="cfg-vend-body"></tbody>
        </table></div>
      </div>`;
    const uso = (cod) => Object.values(state.clientes).filter((cl) => Number(cl.vendedorId) === Number(cod)).length;
    const dibujar = () => {
      const tb = document.getElementById('cfg-vend-body');
      if (!tb) return;
      tb.innerHTML = edit.length ? edit.map((v, i) => `<tr>
          <td><input type="number" min="1" max="99999" class="erp-input erp-mono cfg-v" data-i="${i}" data-k="codigo" aria-label="Código" value="${esc(v.codigo || '')}" style="width:90px;" /></td>
          <td><input type="text" class="erp-input cfg-v" data-i="${i}" data-k="nombre" aria-label="Nombre" value="${esc(v.nombre || '')}" maxlength="80" /></td>
          <td class="num"><input type="text" inputmode="decimal" class="erp-input cfg-v" data-i="${i}" data-k="comisionPct" aria-label="Comisión %" value="${esc(String(v.comisionPct ?? 0).replace('.', ','))}" style="width:90px; text-align:right;" /></td>
          <td><label class="erp-inline-lbl"><input type="checkbox" class="cfg-v" data-i="${i}" data-k="activo" ${v.activo !== false ? 'checked' : ''} /> Activo</label></td>
          <td class="num">${uso(v.codigo)}</td>
          <td class="num"><button type="button" class="erp-btn erp-btn--sm erp-btn--ico cfg-v-del" data-i="${i}" aria-label="Quitar a ${esc(v.nombre || 'este vendedor')}">${ico('borrar')}</button></td>
        </tr>`).join('') : '<tr><td colspan="6" class="erp-vacia">Todavía no hay vendedores cargados.</td></tr>';
      tb.querySelectorAll('.cfg-v').forEach((inp) => inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', () => {
        const v = edit[Number(inp.dataset.i)];
        const k = inp.dataset.k;
        state.cfgSucia = true;
        if (k === 'activo') v.activo = inp.checked;
        else if (k === 'codigo') v.codigo = parseInt(inp.value, 10) || '';
        else if (k === 'comisionPct') v.comisionPct = Math.min(100, Math.max(0, Number(String(inp.value).replace(',', '.')) || 0));
        else v[k] = inp.value;
      }));
      tb.querySelectorAll('.cfg-v-del').forEach((b) => b.addEventListener('click', async () => {
        const v = edit[Number(b.dataset.i)];
        const n = uso(v.codigo);
        if (n && !await DJ.preguntar({ titulo: `Quitar a ${v.nombre}`, texto: `Tiene ${cuantos(n, 'cliente asignado', 'clientes asignados')}, que quedan sin vendedor. Si dejó de trabajar, conviene desmarcar «Activo».`, si: 'Quitar igual' })) return;
        state.cfgSucia = true;
        edit.splice(edit.indexOf(v), 1);
        dibujar();
      }));
    };
    dibujar();
    document.getElementById('cfg-vend-add').addEventListener('click', () => {
      edit.push({ codigo: edit.reduce((m, v) => Math.max(m, Number(v.codigo) || 0), 0) + 1, nombre: '', comisionPct: 0, activo: true });
      state.cfgSucia = true;
      dibujar();
      const nombres = document.querySelectorAll('#cfg-vend-body .cfg-v[data-k="nombre"]');
      nombres[nombres.length - 1].focus();
    });
    alTocar(document.getElementById('cfg-vend-save'), async () => {
      if (edit.some((v) => !(Number(v.codigo) > 0) || !String(v.nombre || '').trim())) throw new Error('Cada vendedor necesita código (1 a 99999) y nombre.');
      if (new Set(edit.map((v) => Number(v.codigo))).size !== edit.length) throw new Error('Hay códigos de vendedor repetidos.');
      await apiPost('config_erp', { vendedores: edit.map((v) => ({ ...v, nombre: String(v.nombre).trim() })) });
      state.cfgSucia = false;
      await cargarTodoErp();
      notify('Vendedores guardados', 'success');
    });
  }

  // Quién hizo qué y cuándo
  const regFiltro = { q: '', usuario: '', desde: '', hasta: '' };
  function cfgRegistro(root) {
    root.innerHTML = `
      <div class="erp-panel">
        <div class="erp-panel-head"><div>
          <h2>Registro de cambios</h2>
          <p class="erp-panel-sub">Ventas, cobros, anulaciones, precios, stock, fichas y usuarios: quién lo hizo y cuándo.</p>
        </div></div>
        <div class="erp-toolbar">
          <input type="search" class="erp-input" id="reg-q" value="${esc(regFiltro.q)}" placeholder="Cliente, número de venta, factura, artículo" aria-label="Buscar en el registro" />
          <select class="erp-select" id="reg-u" aria-label="Usuario">
            <option value="">Todos los usuarios</option>
            ${[{ usuario: 'admin', nombre: 'Administrador' }, ...state.usuarios].map((u) => `<option value="${esc(u.usuario)}"${regFiltro.usuario === u.usuario ? ' selected' : ''}>${esc(u.nombre)}</option>`).join('')}
          </select>
          <label class="erp-inline-lbl">Desde <input type="date" class="erp-input" id="reg-d" value="${esc(regFiltro.desde)}" /></label>
          <label class="erp-inline-lbl">Hasta <input type="date" class="erp-input" id="reg-h" value="${esc(regFiltro.hasta)}" /></label>
        </div>
        <div id="reg-lista" aria-live="polite"></div>
      </div>`;
    const lista = root.querySelector('#reg-lista');
    let pedido = 0;
    let max = 100;
    const traer = async () => {
      const n = ++pedido;
      if (!lista.innerHTML) lista.innerHTML = '<div class="erp-cargando" role="status">Buscando…</div>';
      try {
        const d = await apiGet('registro', '&' + new URLSearchParams({ ...regFiltro, max: max + 1 }));
        if (n !== pedido || !lista.isConnected) return;
        const filas = d.cambios.slice(0, max);
        lista.innerHTML = filas.length ? `<div class="erp-table-wrap"><table class="erp-table">
          <thead><tr><th>Cuándo</th><th>Quién</th><th>Qué hizo</th></tr></thead>
          <tbody>${filas.map((x) => `<tr><td style="white-space:nowrap;">${fmtFechaHora(x.f)}</td><td>${esc(x.n || x.u || '')}</td><td>${esc(x.d)}</td></tr>`).join('')}</tbody>
        </table></div>${d.cambios.length > max ? '<div class="erp-mas"><button type="button" class="erp-btn" id="reg-mas">Ver 100 más</button></div>' : ''}`
          : '<div class="erp-empty"><strong>Nada con ese filtro</strong>El registro empieza a llenarse desde que se activó.</div>';
        lista.querySelector('#reg-mas')?.addEventListener('click', () => { max += 100; traer(); });
      } catch (err) {
        if (n === pedido) lista.innerHTML = `<div class="erp-empty"><strong>No se pudo leer el registro</strong>${esc(err.message)}</div>`;
      }
    };
    let t;
    root.querySelector('#reg-q').addEventListener('input', (e) => { regFiltro.q = e.target.value; clearTimeout(t); t = setTimeout(traer, 300); });
    [['#reg-u', 'usuario'], ['#reg-d', 'desde'], ['#reg-h', 'hasta']].forEach(([sel, k]) => root.querySelector(sel).addEventListener('change', (e) => { regFiltro[k] = e.target.value; traer(); }));
    traer();
  }

  /* ─────────────── Utilidades ─────────────── */
  function descargarCsv(nombre, filas) {
    const csvText = '\uFEFF' + filas.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ─────────────── Omnibar Global (Ctrl+K) ─────────────── */
  function initOmnibar() {
    const inp = document.getElementById('erp-global-search');
    const resBox = document.getElementById('erp-omni-results');
    if (!inp || !resBox) return;

    const cerrar = () => { resBox.style.display = 'none'; };

    const mostrar = () => {
      const q = inp.value.trim();
      if (q.replace(/%/g, '').length < 2) { cerrar(); return; }
      const rect = inp.getBoundingClientRect();
      resBox.style.top = (rect.bottom + 6) + 'px';
      resBox.style.left = Math.max(12, Math.min(rect.left, global.innerWidth - 432)) + 'px';

      const digitos = q.replace(/\D/g, '');
      const ve = (v) => permitidasDelRol().includes(v);
      const conImportes = state.user.rol !== 'deposito';
      const hitsCli = !ve('clientes') ? [] : Object.entries(state.clientes).filter(([k, c]) =>
        (digitos.length >= 4 && k.includes(digitos)) || coincideBusqueda([c.codigo, c.nombre, c.localidad], q)
      ).slice(0, 4);
      const hitsVta = state.ventas.filter((v) => coincideBusqueda([v.numero, v.clienteNombre], q)).slice(0, 4);
      const hitsCmp = !ve('facturacion') ? [] : state.comprobantes.filter((c) => c.tipo !== 'remito_r' && coincideBusqueda([c.numero], q)).slice(0, 3);
      const hitsSku = buscarArticulos(q, 4);

      if (!hitsCli.length && !hitsVta.length && !hitsCmp.length && !hitsSku.length) {
        resBox.innerHTML = '<p class="erp-ac-nada">Sin resultados para «' + esc(q) + '»</p>';
      } else {
        resBox.innerHTML = [
          hitsCli.length ? `<div class="erp-omni-group">Clientes</div>` + hitsCli.map(([k, c]) => `<button type="button" class="erp-omni-item" data-type="cli" data-id="${esc(k)}"><span>${esc(c.nombre)}</span><small>${esc(c.cuit || k)}</small></button>`).join('') : '',
          hitsVta.length ? `<div class="erp-omni-group">Ventas</div>` + hitsVta.map((v) => `<button type="button" class="erp-omni-item" data-type="vta" data-id="${esc(v.id)}"><span>${esc(v.numero)} · ${esc(v.clienteNombre)}</span><small>${conImportes ? money(v.total) : ''}</small></button>`).join('') : '',
          hitsCmp.length ? `<div class="erp-omni-group">Comprobantes</div>` + hitsCmp.map((c) => `<button type="button" class="erp-omni-item" data-type="cmp" data-id="${esc(c.numero)}"><span>${esc(TIPOS_COMPROBANTE[c.tipo] || c.tipo)} ${esc(c.numero)} · ${esc(c.clienteNombre || '')}</span><small>${money(c.total)}</small></button>`).join('') : '',
          hitsSku.length ? `<div class="erp-omni-group">Artículos</div>` + hitsSku.map((s) => `<button type="button" class="erp-omni-item" data-type="sku" data-id="${esc(s.variantId)}"><span>${esc(s.variantId)} · ${esc(s.nombre)}${s.medida ? ' · ' + esc(s.medida) : ''}</span><small>Stock ${fmtCant(getStock(s.variantId))}</small></button>`).join('') : '',
        ].join('');
      }
      resBox.style.display = 'block';

      resBox.querySelectorAll('.erp-omni-item').forEach((b) => {
        b.addEventListener('click', async () => {
          cerrar();
          inp.value = '';
          if (!await soltarConfig()) return;
          if (b.dataset.type === 'cli') { state.cliSeleccionado = b.dataset.id; cambiarVista('clientes'); }
          else if (b.dataset.type === 'vta') { cambiarVista('ventas', 'confirmadas'); abrirDetalleVenta(b.dataset.id); }
          else if (b.dataset.type === 'cmp') { state.factTab = 'comprobantes'; state.factSearch = b.dataset.id; cambiarVista('facturacion'); }
          else if (b.dataset.type === 'sku') { state.stkSearch = b.dataset.id; state.stkTab = 'inventario'; cambiarVista('stock'); }
        });
      });
    };

    let espera;
    inp.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(mostrar, 120); });
    // Flechas y Enter: se puede buscar y abrir sin soltar el teclado
    const items = () => [...resBox.querySelectorAll('.erp-omni-item')];
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); cerrar(); inp.blur(); }
      else if (e.key === 'Enter') { clearTimeout(espera); mostrar(); if (items()[0]) items()[0].click(); }
      else if (e.key === 'ArrowDown' && items()[0]) { e.preventDefault(); items()[0].focus(); }
    });
    resBox.addEventListener('keydown', (e) => {
      const l = items();
      const i = l.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (l[i + 1] || l[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (l[i - 1] || inp).focus(); }
      else if (e.key === 'Escape') { e.stopPropagation(); cerrar(); inp.focus(); }
    });
    document.addEventListener('click', (e) => {
      if (!inp.contains(e.target) && !resBox.contains(e.target)) cerrar();
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inp.focus();
      }
    });
  }

  /* ─────────────── Mi cuenta ─────────────── */
  function abrirMiCuenta() {
    const u = state.user;
    abrirModal({
      title: 'Mi cuenta',
      bodyHtml: `
        <dl class="erp-datos">
          <div><dt>Nombre</dt><dd>${esc(u.nombre)}</dd></div>
          <div><dt>Usuario</dt><dd class="erp-mono">${esc(u.usuario)}</dd></div>
          <div><dt>Rol</dt><dd>${esc(NOMBRE_ROL[u.rol] || u.rol)}</dd></div>
        </dl>
        <h3 class="erp-subtit">Cambiar mi contraseña</h3>
        <div class="erp-field"><label for="mic-actual">Contraseña actual</label><input type="password" class="erp-input" id="mic-actual" autocomplete="current-password" /></div>
        <div class="erp-field-row">
          <div class="erp-field"><label for="mic-nueva">Contraseña nueva</label><input type="password" class="erp-input" id="mic-nueva" autocomplete="new-password" minlength="8" /><small class="erp-ayuda">Al menos 8 caracteres.</small></div>
          <div class="erp-field"><label for="mic-otra">Repetila</label><input type="password" class="erp-input" id="mic-otra" autocomplete="new-password" minlength="8" /></div>
        </div>
        <p class="erp-nota">Se cierran las demás sesiones abiertas con tu usuario. En esta computadora seguís adentro.</p>`,
      footHtml: '<button type="button" class="erp-btn" id="mic-cancel">Cerrar</button><button type="button" class="erp-btn erp-btn--pri" id="mic-ok">Cambiar contraseña</button>',
      onMount: (body, foot) => {
        foot.querySelector('#mic-cancel').addEventListener('click', pedirCerrarModal);
        alTocar(foot.querySelector('#mic-ok'), async () => {
          const actual = body.querySelector('#mic-actual').value;
          const nueva = body.querySelector('#mic-nueva').value;
          if (!actual) throw new Error('Escribí tu contraseña actual.');
          if (nueva.length < 8) throw new Error('La contraseña nueva necesita al menos 8 caracteres.');
          if (nueva !== body.querySelector('#mic-otra').value) throw new Error('Las dos contraseñas nuevas no son iguales.');
          await apiPost('mi_clave', { actual, nueva });
          cerrarModal();
          notify('Contraseña cambiada', 'success');
        });
      },
    });
  }

  /* ─────────────── Arranque ─────────────── */
  function initErp(detail = {}) {
    if (state.iniciado || !document.getElementById('erp-nav')) return;
    state.iniciado = true;
    state.modoLocal = Boolean(detail.modoLocal);
    // Sin rol informado se entra con el más chico, nunca como administrador
    state.user = {
      usuario: detail.usuario || (state.modoLocal ? 'admin' : ''),
      nombre: detail.nombre || detail.usuario || 'Administrador',
      rol: detail.rol || (state.modoLocal ? 'admin' : 'deposito'),
    };

    leerRuta();
    aplicarPermisosPorRol();
    if (!permitidasDelRol().includes(state.activeView)) state.activeView = 'resumen';

    document.querySelectorAll('#erp-nav .erp-nav-item').forEach((btn) => btn.addEventListener('click', () => irA(btn.dataset.view)));
    document.querySelectorAll('#erp-ventas-tabs button').forEach((btn) => btn.addEventListener('click', () => setVentasSubtab(btn.dataset.vtab)));
    document.getElementById('erp-menu-toggle')?.addEventListener('click', () => menuMovil(true));
    document.getElementById('erp-menu-cerrar')?.addEventListener('click', () => menuMovil(false));
    document.getElementById('erp-velo')?.addEventListener('click', () => menuMovil(false));
    document.getElementById('erp-user-pill')?.addEventListener('click', abrirMiCuenta);
    document.getElementById('erp-btn-nueva-venta')?.addEventListener('click', () => abrirModalVenta());
    document.addEventListener('click', (e) => {
      const mas = e.target.closest && e.target.closest('[data-mas]');
      if (!mas) return;
      state.topes[mas.dataset.mas] = tope(mas.dataset.mas) + TANDA;
      renderVistaActiva();
    });

    initVentanas();
    initOmnibar();
    vigilarNovedades();
    renderVistaActiva();
    cargarTodoErp();
  }

  document.addEventListener('distrijam:sesion-lista', (e) => initErp(e.detail || {}));

  global.Erp = {
    getStock,
    config: () => state.config,
    reglasComerciales: (cli, provincia) => reglasComerciales(cli, provincia),
    coincideBusqueda,
    leerCant,
    confirmarPedidoComoVenta: (pedido, cliDatos) => abrirModalVenta(pedido, cliDatos),
    recargar: () => cargarTodoErp(),
    cambiarVista,
  };
})(window);
