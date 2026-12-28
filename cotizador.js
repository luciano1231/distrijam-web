/* ======================================================
   DISTRIJAM — cotizador.js
   Pedidos a cotizar dentro del panel de administración.

   - Los pedidos del catálogo web y lo que se les cotiza viven en el
     servidor: todas las computadoras ven lo mismo. Este navegador guarda
     una copia para abrir rápido y no perder lo hecho si se corta internet;
     lo que no se pudo mandar queda marcado y se manda solo al volver.
   - El código de WhatsApp (DJ1.…) sigue sirviendo para cargar un pedido a mano.
   - La lista de precios NO se publica: el cliente nunca la ve.
   ====================================================== */

const COT_SCOPE = (() => {
  const p = (window.location.pathname || '').split('/').filter(Boolean);
  return (p.length >= 2 && p[0] !== 'modelos') ? ('_' + p[0]) : '';
})();
const COT_PRECIOS_KEY = 'distrijam_precios' + COT_SCOPE;
const COT_PEDIDOS_KEY = 'distrijam_pedidos' + COT_SCOPE;

// Los datos salen de Configuración; esto queda para cuando todavía no se cargaron
const EMPRESA_DEFECTO = {
  nombre: 'DISTRIJAM S.A.',
  direccion: 'IBERA 1740',
  localidad: 'Corrientes',
  telefono: '3794 007195',
  email: 'autoperforantes@distrijam.com.ar',
  web: '',
  cuit: '30-71566968-0',
  dgr: '30-71566968-0',
  inicioActividades: '01/08/2017',
  condicionIva: 'IVA Responsable Inscripto'
};

// Campos fiscales del cliente que el pedido no trae y completa el admin.
// El ancho es en columnas de una grilla de 4.
const CAMPOS_CLIENTE = [
  { campo: 'nombre',    etiqueta: 'Razón social', ancho: 2 },
  { campo: 'codigo',    etiqueta: 'Código',       ancho: 1 },
  { campo: 'cuit',      etiqueta: 'CUIT',         ancho: 1 },
  { campo: 'condicion', etiqueta: 'Condición IVA', ancho: 1, opciones: true },
  { campo: 'direccion', etiqueta: 'Dirección',    ancho: 2 },
  { campo: 'localidad', etiqueta: 'Localidad',    ancho: 1 },
  { campo: 'provincia', etiqueta: 'Provincia',    ancho: 1 },
  { campo: 'vendedor',  etiqueta: 'Vendedor',     ancho: 1 }
];

const CONDICIONES_IVA = [
  'Responsable Inscripto',
  'Monotributo',
  'Exento',
  'Consumidor Final',
  'No Responsable'
];

let cotClientes = {};

const cotConfig = () => ((window.Erp && window.Erp.config && window.Erp.config()) || {});
function cotEmpresa() {
  const cfg = cotConfig();
  const e = { ...EMPRESA_DEFECTO };
  Object.entries({ nombre: 'empresa', direccion: 'direccion', localidad: 'localidad', telefono: 'telefono', email: 'email', cuit: 'cuit', dgr: 'dgr', inicioActividades: 'inicioActividades', condicionIva: 'condicionIva' })
    .forEach(([k, de]) => { if (cfg[de]) e[k] = cfg[de]; });
  return e;
}
const cotDiasValidez = () => Number(cotConfig().diasValidez) || 7;

let cotPrecios = {};
let cotCatalogo = {};   // variantId -> { nombre, medida, presentacion, descripcion }
let cotPedidoAbierto = null;
let cotFiltro = 'todos';
let cotFiltroCliente = null;   // clave de CUIT, o null
let cotBusquedaCliente = '';
let cotSucio = false;          // el pedido abierto tiene cambios sin guardar
let cotTope = 40;              // tarjetas a la vista

const ESTADOS = {
  pendiente: 'Pendiente',
  cotizado: 'Cotizado',
  enviado: 'Enviado'
};

const money = (n) => new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 2
}).format(Number(n) || 0);

const fechaHora = (ts) => new Date(ts).toLocaleString('es-AR', {
  day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: false
}).replace(',', '');

/* Cada cambio de estado queda anotado con fecha y hora en p.historial.
   Sólo se anota si el estado cambia de verdad: reimprimir un remito ya
   cotizado no agrega otra línea. Los pedidos viejos no tienen historial;
   se muestra lo que haya desde ahora. */
function cotRegistrarEstado(p, estado) {
  if (!p || !estado || p.estado === estado) return;
  p.estado = estado;
  if (!Array.isArray(p.historial)) p.historial = [];
  p.historial.push({ estado, ts: Date.now() });
}

/* Última vez que el pedido pasó a un estado dado, o null */
function cotCuandoEstado(p, estado) {
  const h = (p.historial || []).filter(x => x.estado === estado);
  return h.length ? h[h.length - 1].ts : null;
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/* ── Persistencia ─────────────────────────────────── */
function cotLeerPrecios() {
  try { return JSON.parse(localStorage.getItem(COT_PRECIOS_KEY) || '{}'); }
  catch (e) { return {}; }
}
function cotGuardarPrecios(obj) {
  try { localStorage.setItem(COT_PRECIOS_KEY, JSON.stringify(obj)); } catch (e) { /* sin lugar: quedan en memoria */ }
}
const cotCuantos = (n, uno, varios) => `${Number(n).toLocaleString('es-AR')} ${n === 1 ? uno : varios}`;
let cotMemoria = null; // por si el navegador no deja guardar
function cotLeerPedidos() {
  if (cotMemoria) return cotMemoria.slice();
  try {
    const l = JSON.parse(localStorage.getItem(COT_PEDIDOS_KEY) || '[]');
    return Array.isArray(l) ? l : [];
  } catch (e) { return []; }
}
function cotGuardarPedidos(lista) {
  try {
    localStorage.setItem(COT_PEDIDOS_KEY, JSON.stringify(lista));
    cotMemoria = null;
  } catch (e) { cotMemoria = lista.slice(); }
}

/* ── Catálogo: resuelve id de variante -> datos del producto ── */
async function cotCargarCatalogo() {
  try {
    // Con los ocultos: un pedido viejo puede traer un producto que ya no se muestra
    const productos = await distrijamCatalogo({ incluirOcultos: true });
    productos.forEach(p => {
      (p.variants || []).forEach(v => {
        cotCatalogo[v.id] = {
          nombre: p.name,
          medida: v.medida,
          presentacion: v.presentacion,
          descripcion: v.descripcion || `${p.name} ${v.medida}`
        };
      });
    });
  } catch (e) {
    console.warn('No se pudo cargar productos.json para el cotizador:', e);
  }
}

/* ── Código de pedido ─────────────────────────────── */
function cotDecodificar(codigo) {
  let limpio = String(codigo).trim();
  // Tolera que se pegue el mensaje entero de WhatsApp
  const m = limpio.match(/DJ1\.([A-Za-z0-9_-]+)/);
  if (m) limpio = m[1];
  else limpio = limpio.replace(/^DJ1\./, '');

  if (!limpio) throw new Error('El código está vacío.');

  const b64 = limpio.replace(/-/g, '+').replace(/_/g, '/');
  const relleno = b64 + '='.repeat((4 - (b64.length % 4)) % 4);

  let json;
  try {
    const bin = atob(relleno);
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    json = new TextDecoder().decode(bytes);
  } catch (e) {
    throw new Error('El código no es válido o está incompleto.');
  }

  const data = JSON.parse(json);
  if (!data || !Array.isArray(data.i)) throw new Error('El código no contiene un pedido.');
  return data;
}

/* Convierte el payload en el remito que maneja el panel */
function cotDesdePayload(data) {
  const [nombre, cuil, telefono, nota] = data.c || [];
  return {
    ref: data.r || ('R' + Date.now().toString(36).toUpperCase().slice(-7)),
    fecha: data.f || Date.now(),
    cliente: { nombre: nombre || '', cuil: cuil || '', telefono: telefono || '', nota: nota || '' },
    estado: 'pendiente',
    descuento: 0,
    items: data.i.map(([vid, qty]) => {
      const info = cotCatalogo[vid] || {};
      return {
        variantId: vid,
        nombre: info.nombre || vid,
        medida: info.medida || '',
        presentacion: info.presentacion || '',
        descripcionLarga: info.descripcion || '',
        qty: Number(qty) || 1,
        // Precio unitario editable. Arranca en la lista importada.
        precio: Number(cotPrecios[vid]) || 0,
        sinPrecio: !(Number(cotPrecios[vid]) > 0)
      };
    })
  };
}

/* ── Clientes ─────────────────────────────────────── */
const soloDigitos = (v) => String(v || '').replace(/[^0-9]/g, '');

async function cotCargarClientes() {
  try {
    const res = await fetch('api.php?a=clientes', { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.ok) cotClientes = data.clientes || {};
  } catch (e) {
    /* Se sigue con los datos que trae el pedido. */
  }
}

/* El CUIL es único: busca el cliente guardado con ese número, ya sea por
   la clave con que se guardó o por el CUIT corregido dentro de sus datos. */
function cotBuscarCliente(cuit) {
  const d = soloDigitos(cuit);
  if (!d) return null;
  if (cotClientes[d]) return cotClientes[d];
  return Object.values(cotClientes).find(c => soloDigitos(c.cuit) === d) || null;
}

/* Completa los datos fiscales con lo guardado para ese CUIT */
function cotDatosCliente(pedido) {
  const guardado = cotBuscarCliente(pedido.cliente.cuil) || {};
  return {
    nombre: guardado.nombre || pedido.cliente.nombre || '',
    codigo: guardado.codigo || '',
    cuit: guardado.cuit || pedido.cliente.cuil || '',
    condicion: guardado.condicion || '',
    direccion: guardado.direccion || '',
    localidad: guardado.localidad || '',
    provincia: guardado.provincia || '',
    vendedor: guardado.vendedor || ''
  };
}

function cotLeerFormCliente() {
  const datos = {};
  CAMPOS_CLIENTE.forEach(({ campo }) => {
    const inp = document.getElementById('cli-' + campo);
    datos[campo] = inp ? inp.value.trim() : '';
  });
  return datos;
}

async function cotGuardarCliente() {
  const datos = cotLeerFormCliente();

  // El CUIL es único y manda: el que figura en el formulario es la
  // identidad del cliente. Si el pedido llegó con otro (mal escrito),
  // se corrige en el pedido para que quede asociado al cliente correcto.
  datos.clave = soloDigitos(datos.cuit);
  if (datos.clave === '') {
    showToast('Hace falta el CUIT para guardar el cliente', 'error');
    return;
  }
  const p = cotPedidoAbierto;
  if (p && soloDigitos(p.cliente.cuil) !== datos.clave) {
    p.cliente.cuil = datos.cuit;
    if (datos.nombre) p.cliente.nombre = datos.nombre;
    cotGuardarAbierto();
  }

  try {
    const res = await fetch('api.php?a=clientes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || !r.ok) {
      showToast(r.error || 'No se pudo guardar el cliente', 'error');
      return;
    }
    cotClientes[datos.clave] = { ...(cotClientes[datos.clave] || {}), ...datos };
    showToast('Cliente guardado', 'success');
    if (window.Erp) window.Erp.recargar();
    cotRenderClientes();
  } catch (e) {
    showToast('No hay conexión con el servidor', 'error');
  }
}

/* Número correlativo de presupuesto, igual que el sistema anterior */
async function cotNumeroPresupuesto(ref) {
  try {
    const res = await fetch('api.php?a=numero', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref })
    });
    const r = await res.json().catch(() => ({}));
    return r && r.numero ? r.numero : null;
  } catch (e) {
    return null;
  }
}

/* ── Totales ──────────────────────────────────────── */
const cotIvaPct = () => Number(cotConfig().ivaPct ?? 21); // se aplica sobre el subtotal ya bonificado

/* Política comercial del cliente (bonificación y percepción IIBB), con la misma
   regla que el ERP y el servidor. Sin ERP cargado no se aplica nada. */
function cotReglasCliente(pedido) {
  const cli = cotBuscarCliente(pedido && pedido.cliente && pedido.cliente.cuil) || {};
  const prov = cli.provincia || (pedido && pedido.cliente && pedido.cliente.provincia) || '';
  const reg = (window.Erp && typeof window.Erp.reglasComerciales === 'function')
    ? window.Erp.reglasComerciales(cli, prov)
    : { descuentoPct: 0, percepcionPct: 0, percepcionJurisdiccion: '' };
  const bonif = Number(reg.descuentoPct) > 0 ? Number(reg.descuentoPct) : (Number(cli.descuentoHabitual) || 0);
  return { cli, bonif, percepcionPct: Number(reg.percepcionPct) || 0, percepcionJurisdiccion: reg.percepcionJurisdiccion || '' };
}

const cotR2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function cotTotales(pedido) {
  const subtotal = pedido.items.reduce((s, it) => s + (Number(it.precio) || 0) * (Number(it.qty) || 0), 0);
  const pct = Math.min(Math.max(Number(pedido.descuento) || 0, 0), 100);
  const descuento = subtotal * (pct / 100);
  const neto = subtotal - descuento;
  const iva = neto * cotIvaPct() / 100;
  const reg = cotReglasCliente(pedido);
  const percepcion = cotR2(neto * reg.percepcionPct / 100);
  return {
    subtotal, pct, descuento, neto, iva,
    percepcion, percepcionPct: reg.percepcionPct, percepcionJurisdiccion: reg.percepcionJurisdiccion,
    total: neto + iva + percepcion,
  };
}

// Cantidades fraccionadas (0,5 / 2,25): coma o punto, hasta 3 decimales
function cotLeerCant(v) {
  const n = Number(String(v == null ? '' : v).trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
}
const cotFmtCant = (n) => (Number(n) || 0).toLocaleString('es-AR', { maximumFractionDigits: 3 });

/* ── Lista de precios ─────────────────────────────── */
function cotRenderEstadoPrecios() {
  const el = document.getElementById('cot-price-status');
  if (!el) return;
  const n = Object.keys(cotPrecios).length;
  el.className = 'cot-price-status cot-price-status--' + (n ? 'on' : 'off');
  el.textContent = n ? `${n.toLocaleString('es-AR')} precios cargados` : 'Sin lista de precios';
}

/* Sube la lista al servidor: queda disponible en cualquier navegador desde
   el que se administre, sin volver a importarla. */
function cotImportarPrecios(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    let precios;
    try {
      const data = JSON.parse(reader.result);
      precios = data.precios || data;
      if (typeof precios !== 'object' || Array.isArray(precios)) throw new Error('formato');
    } catch (e) {
      showToast('El archivo no tiene el formato esperado (precios.json)', 'error', 5000);
      return;
    }

    try {
      const res = await fetch('api.php?a=precios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ precios })
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        showToast(data.error || 'No se pudo guardar la lista en el servidor', 'error', 5000);
        return;
      }

      await cotCargarPreciosDelServidor();
      cotRenderEstadoPrecios();
      cotRenderLista();
      showToast(`Lista guardada en el servidor: ${data.total} precios`, 'success', 5000);
    } catch (e) {
      showToast('No hay conexión con el servidor', 'error');
    }
  };
  reader.readAsText(file);
}

/* ── Listado de clientes ──────────────────────────── */
/* Un cliente existe si pidió alguna vez o si el admin le cargó los datos:
   se juntan las dos fuentes para que no falte ninguno. */
function cotClientesConPedidos() {
  const pedidos = cotLeerPedidos();
  const mapa = {};

  Object.entries(cotClientes).forEach(([clave, datos]) => {
    mapa[clave] = { clave, datos, pedidos: 0, ultimo: 0, telefono: '', cargado: true };
  });

  pedidos.forEach(p => {
    const clave = soloDigitos(p.cliente.cuil);
    if (!clave) return;
    if (!mapa[clave]) {
      mapa[clave] = {
        clave,
        datos: { nombre: p.cliente.nombre, cuit: p.cliente.cuil },
        pedidos: 0, ultimo: 0, telefono: '', cargado: false
      };
    }
    mapa[clave].pedidos++;
    // El teléfono no está en los datos fiscales: se usa el del último pedido
    if (p.fecha > mapa[clave].ultimo) {
      mapa[clave].ultimo = p.fecha;
      if (p.cliente.telefono) mapa[clave].telefono = p.cliente.telefono;
    }
  });

  return Object.values(mapa).sort((a, b) => {
    if (b.ultimo !== a.ultimo) return b.ultimo - a.ultimo;
    return (a.datos.nombre || '').localeCompare(b.datos.nombre || '');
  });
}

/* El CUIT se escribe de muchas formas (con guiones, sin, a medias), así que
   se compara sólo por dígitos. El nombre, sin distinguir mayúsculas. */
function cotCoincideCliente(c, texto) {
  if (!texto) return true;
  const q = texto.trim().toLowerCase();
  const digitos = q.replace(/[^0-9]/g, '');

  if (digitos && (c.clave.includes(digitos) ||
      soloDigitos(c.datos.cuit).includes(digitos))) {
    return true;
  }
  const campos = [c.datos.nombre, c.datos.codigo, c.datos.localidad, c.datos.vendedor];
  return campos.some(v => (v || '').toLowerCase().includes(q));
}

/* Botoncito al chat del cliente en la tabla, sin mensaje armado */
function cotBotonWhatsApp(telefono) {
  const num = cotNumeroWhatsApp(telefono);
  if (!num) {
    return `<span class="cot-cli-wa cot-cli-wa-off" title="${telefono
      ? 'No se pudo armar un celular con ' + escapeHtml(telefono)
      : 'Sin teléfono'}">—</span>`;
  }
  return `<a class="cot-cli-wa" href="https://wa.me/${num}" target="_blank" rel="noopener"
            title="WhatsApp ${escapeHtml(telefono)}" aria-label="Abrir WhatsApp con ${escapeHtml(telefono)}">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M17.47 14.38c-.3-.15-1.75-.86-2.02-.96-.27-.1-.47-.15-.67.15-.2.3-.77.96-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.25-.46-2.38-1.47-.88-.79-1.47-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.6-.92-2.2-.24-.58-.49-.5-.67-.5h-.57c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.7.63.71.22 1.36.19 1.87.12.57-.09 1.75-.72 2-1.41.25-.69.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35M12.05 21.5h-.01a9.4 9.4 0 0 1-4.8-1.32l-.34-.2-3.56.94.95-3.48-.22-.36a9.4 9.4 0 0 1-1.44-5.01c0-5.2 4.24-9.44 9.45-9.44a9.4 9.4 0 0 1 9.44 9.45c0 5.21-4.24 9.44-9.45 9.44m8.04-17.48A11.3 11.3 0 0 0 12.05.7C5.78.7.68 5.8.68 12.07c0 2 .52 3.96 1.52 5.69L.58 23.7l6.08-1.6a11.3 11.3 0 0 0 5.39 1.37h.01c6.27 0 11.37-5.1 11.37-11.37 0-3.04-1.18-5.9-3.33-8.05"/></svg>
    </a>`;
}

function cotRenderClientes() {
  const cont = document.getElementById('cot-clientes');
  if (!cont) return;

  const todos = cotClientesConPedidos();
  const lista = todos.filter(c => cotCoincideCliente(c, cotBusquedaCliente));
  const visibles = lista.slice(0, cotBusquedaCliente ? 60 : 25);

  const contador = document.getElementById('cot-buscar-n');
  if (contador) {
    contador.textContent = cotBusquedaCliente
      ? `${lista.length} de ${todos.length}`
      : (todos.length ? cotCuantos(todos.length, 'cliente', 'clientes') : '');
  }

  if (cotBusquedaCliente && lista.length === 0) {
    cont.innerHTML = `<div class="cot-empty">
      <p>Ningún cliente coincide con <strong>${escapeHtml(cotBusquedaCliente)}</strong>.</p>
    </div>`;
    return;
  }

  if (todos.length === 0) {
    cont.innerHTML = `<div class="cot-empty">
      <p><strong>Todavía no hay clientes.</strong></p>
      <p>Aparecen solos cuando llega un pedido, y podés completar sus datos
         fiscales abriendo el pedido.</p>
    </div>`;
    return;
  }

  cont.innerHTML = `
    <table class="cot-tabla-cli">
      <thead>
        <tr>
          <th>Cliente</th>
          <th>CUIT</th>
          <th>WhatsApp</th>
          <th>Localidad</th>
          <th>Vendedor</th>
          <th class="cot-td-num">Pedidos</th>
          <th><span class="sr-only">Acciones</span></th>
        </tr>
      </thead>
      <tbody>
        ${visibles.map(c => `
          <tr${cotFiltroCliente === c.clave ? ' class="cot-cli-activo"' : ''}>
            <td>
              <div class="cot-cli-nom">${escapeHtml(c.datos.nombre || 'Sin nombre')}</div>
              ${c.datos.codigo ? `<div class="cot-cli-cod">Cód. ${escapeHtml(c.datos.codigo)}</div>` : ''}
              ${!c.cargado ? '<div class="cot-cli-falta">Datos sin completar</div>' : ''}
            </td>
            <td class="cot-cli-cuit">${escapeHtml(c.datos.cuit || '—')}</td>
            <td>${cotBotonWhatsApp(c.telefono || c.datos.telefono)}</td>
            <td>${escapeHtml(c.datos.localidad || '—')}</td>
            <td>${escapeHtml(c.datos.vendedor || '—')}</td>
            <td class="cot-td-num"><strong>${c.pedidos}</strong></td>
            <td class="cot-td-num">
              <button type="button" class="cot-ver-remitos" data-clave="${escapeHtml(c.clave)}">
                ${cotFiltroCliente === c.clave ? 'Quitar filtro' : 'Ver pedidos'}
              </button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>${lista.length > visibles.length ? `<p class="erp-nota">Se muestran ${visibles.length} de ${lista.length}. Usá el buscador para encontrar el resto.</p>` : ''}`;

  cont.querySelectorAll('.cot-ver-remitos').forEach(b => {
    b.addEventListener('click', () => {
      cotFiltroCliente = (cotFiltroCliente === b.dataset.clave) ? null : b.dataset.clave;
      cotFiltro = 'todos';
      cotRenderClientes();
      cotRenderLista();
      // La lista de pedidos está en Ventas
      if (cotFiltroCliente && window.Erp) window.Erp.cambiarVista('ventas', 'cotizador');
    });
  });
}

/* ── Listado de pedidos ───────────────────────────── */
function cotRenderFiltros(pedidos) {
  const cont = document.getElementById('cot-filtros');
  if (!cont) return;

  const aviso = document.getElementById('cot-filtro-cliente');
  if (aviso) {
    if (cotFiltroCliente) {
      const c = cotClientes[cotFiltroCliente] || {};
      const nombre = c.nombre || (pedidos[0] && pedidos[0].cliente.nombre) || cotFiltroCliente;
      aviso.innerHTML = `Mostrando sólo los pedidos de <strong>${escapeHtml(nombre)}</strong>
        <button type="button" id="cot-quitar-filtro">Ver todos</button>`;
      aviso.style.display = 'flex';
      const quitar = document.getElementById('cot-quitar-filtro');
      if (quitar) {
        quitar.addEventListener('click', () => {
          cotFiltroCliente = null;
          cotRenderClientes();
          cotRenderLista();
        });
      }
    } else {
      aviso.style.display = 'none';
      aviso.innerHTML = '';
    }
  }

  const cuenta = { todos: pedidos.length, pendiente: 0, cotizado: 0, enviado: 0 };
  pedidos.forEach(p => { cuenta[p.estado] = (cuenta[p.estado] || 0) + 1; });

  const opciones = [['todos', 'Todos'], ...Object.entries(ESTADOS)];
  cont.innerHTML = opciones.map(([clave, etiqueta]) => `
    <button type="button" class="cot-filtro ${cotFiltro === clave ? 'active' : ''}" data-filtro="${clave}">
      ${etiqueta} <span class="cot-filtro-n">${cuenta[clave] || 0}</span>
    </button>`).join('');

  cont.querySelectorAll('.cot-filtro').forEach(b => {
    b.addEventListener('click', () => {
      cotFiltro = b.dataset.filtro;
      cotRenderLista();
    });
  });
}

async function cotCambiarEstado(ref, estado) {
  const lista = cotLeerPedidos();
  const p = lista.find(x => x.ref === ref);
  if (!p) return;
  cotRegistrarEstado(p, estado);
  p.pendiente = true;
  cotGuardarPedidos(lista);
  // El pedido abierto es otra copia: si no se le pasa el historial, al
  // guardarlo después pisaría el cambio recién anotado.
  if (cotPedidoAbierto && cotPedidoAbierto.ref === ref) {
    cotPedidoAbierto.estado = p.estado;
    cotPedidoAbierto.historial = p.historial;
    cotRenderHistorial();
  }
  cotRenderLista();
  if (await cotEnviar(ref)) showToast(`${ref}: ${ESTADOS[estado].toLowerCase()}`, 'success');
}

function cotRenderLista() {
  const cont = document.getElementById('cot-list');
  if (!cont) return;

  let todos = cotLeerPedidos().sort((a, b) => b.fecha - a.fecha);

  // Si se eligió un cliente, el resto de la sección habla sólo de él
  if (cotFiltroCliente) {
    todos = todos.filter(p => soloDigitos(p.cliente.cuil) === cotFiltroCliente);
  }

  cotRenderFiltros(todos);
  const pedidos = cotFiltro === 'todos' ? todos : todos.filter(p => p.estado === cotFiltro);

  if (todos.length === 0) {
    cont.innerHTML = `
      <div class="cot-empty">
        <div class="cot-empty-icon">${DJ.icono('pedido', 38)}</div>
        <p><strong>Todavía no hay pedidos cargados.</strong></p>
        <p>Cuando un cliente envía su pedido por WhatsApp, el mensaje incluye un
           código que empieza con <code>DJ1.</code> Pegalo arriba para abrirlo.</p>
      </div>`;
    return;
  }

  if (pedidos.length === 0) {
    cont.innerHTML = `<div class="cot-empty"><p>No hay pedidos con ese estado.</p></div>`;
    return;
  }

  cont.innerHTML = pedidos.slice(0, cotTope).map(p => {
    const t = cotTotales(p);
    const unidades = cotFmtCant(p.items.reduce((s, it) => s + (Number(it.qty) || 0), 0));
    return `
      <article class="cot-card" data-ref="${escapeHtml(p.ref)}">
        <div class="cot-card-main">
          <div class="cot-card-ref">
            <span class="cot-ref">${escapeHtml(p.ref)}</span>
            <span class="cot-estado cot-estado--${escapeHtml(p.estado)}">${ESTADOS[p.estado] || 'Pendiente'}</span>
            ${p.ventaNumero ? `<span class="cot-estado cot-estado--venta">${escapeHtml(p.ventaNumero)}</span>` : ''}
            ${p.pendiente ? '<span class="cot-estado cot-estado--sinenviar" title="Se manda solo cuando vuelva la conexión">Sin enviar</span>' : ''}
          </div>
          <div class="cot-card-cliente">
            <strong>${escapeHtml(p.cliente.nombre || 'Sin nombre')}</strong>
            <span>CUIL ${escapeHtml(p.cliente.cuil || '—')}</span>
          </div>
          <div class="cot-card-meta">
            Pedido ${fechaHora(p.fecha)} · ${cotCuantos(p.items.length, 'artículo', 'artículos')} · ${cotFmtCant(unidades)} unidades
            ${cotCuandoEstado(p, p.estado) ? `<br>${ESTADOS[p.estado]} ${fechaHora(cotCuandoEstado(p, p.estado))}` : ''}
          </div>
        </div>
        <div class="cot-card-side">
          <div class="cot-card-total">${Object.keys(cotPrecios).length ? money(t.total) : '—'}</div>
          <div class="cot-card-actions">
            <label class="sr-only" for="est-${escapeHtml(p.ref)}">Estado del pedido</label>
            <select class="cot-estado-sel" id="est-${escapeHtml(p.ref)}" data-ref="${escapeHtml(p.ref)}">
              ${Object.entries(ESTADOS).map(([c, e]) =>
                `<option value="${c}"${p.estado === c ? ' selected' : ''}>${e}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-primary cot-open" data-ref="${escapeHtml(p.ref)}">Abrir pedido</button>
            <button type="button" class="cot-del" data-ref="${escapeHtml(p.ref)}" title="Eliminar pedido" aria-label="Eliminar el pedido ${escapeHtml(p.ref)}">${DJ.icono('borrar', 16)}</button>
          </div>
        </div>
      </article>`;
  }).join('') + (pedidos.length > cotTope ? `<div class="erp-mas"><span>Se muestran ${cotTope} de ${pedidos.length} pedidos</span><button type="button" class="erp-btn" id="cot-mas">Ver 40 más</button></div>` : '');
  const mas = document.getElementById('cot-mas');
  if (mas) mas.addEventListener('click', () => { cotTope += 40; cotRenderLista(); });

  cont.querySelectorAll('.cot-open').forEach(b => {
    b.addEventListener('click', () => cotAbrir(b.dataset.ref));
  });
  cont.querySelectorAll('.cot-del').forEach(b => {
    b.addEventListener('click', () => cotEliminar(b.dataset.ref));
  });
  cont.querySelectorAll('.cot-estado-sel').forEach(sel => {
    sel.addEventListener('change', () => cotCambiarEstado(sel.dataset.ref, sel.value));
  });
}

async function cotEliminar(ref) {
  const p = cotLeerPedidos().find(x => x.ref === ref);
  if (!p) return;
  if (!await DJ.preguntar({
    titulo: `Eliminar el pedido ${ref}`,
    texto: `De ${p.cliente.nombre || 'sin nombre'}. Se saca de todas las computadoras.${p.ventaNumero ? ` La venta ${p.ventaNumero} no se toca.` : ''}`,
    si: 'Eliminar',
  })) return;
  try {
    const res = await fetch('api.php?a=pedido_borrar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref })
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || !r.ok) throw new Error(r.error || 'No se pudo eliminar el pedido.');
  } catch (e) {
    if (cotHayServidor) {
      showToast(escapeHtml(e instanceof TypeError ? 'Sin conexión: no se eliminó.' : e.message), 'error');
      return;
    }
  }
  cotGuardarPedidos(cotLeerPedidos().filter(x => x.ref !== ref));
  cotRenderLista();
  cotRenderClientes();
  showToast(`Pedido ${ref} eliminado`, 'info');
}

/* ── Detalle del remito ───────────────────────────── */
function cotAbrir(ref) {
  const pedido = cotLeerPedidos().find(p => p.ref === ref);
  if (!pedido) return;
  cotPedidoAbierto = pedido;
  cotSucio = false;
  cotRenderDetalle();
  const m = document.getElementById('cot-modal');
  m.classList.add('open');
  document.body.classList.add('erp-con-ventana');
  const cerrar = m.querySelector('.cot-modal-close');
  if (cerrar) cerrar.focus();
}

async function cotCerrar(forzar) {
  if (!cotPedidoAbierto) return;
  if (forzar !== true && cotSucio && !await DJ.preguntar({
    titulo: 'Hay cambios sin guardar', texto: 'Si cerrás ahora, se pierde lo que cambiaste en este pedido.', si: 'Cerrar sin guardar', no: 'Seguir editando',
  })) return;
  document.getElementById('cot-modal').classList.remove('open');
  document.body.classList.remove('erp-con-ventana');
  cotPedidoAbierto = null;
  cotSucio = false;
}

function cotRenderDetalle() {
  const p = cotPedidoAbierto;
  if (!p) return;
  // Bonificación habitual del cliente: se propone sola mientras no se haya tocado a mano
  if (!p.descuentoManual && !(Number(p.descuento) > 0)) {
    const reg = cotReglasCliente(p);
    if (reg.bonif > 0) p.descuento = reg.bonif;
  }
  const t = cotTotales(p);

  document.getElementById('cot-modal-ref').textContent = p.ref;
  document.getElementById('cot-iva-lbl').textContent = `IVA ${String(cotIvaPct()).replace('.', ',')}%`;
  const sinPrecio = p.items.filter(it => !(Number(it.precio) > 0)).length;
  document.getElementById('cot-foot-hint').textContent = [
    sinPrecio ? `${cotCuantos(sinPrecio, 'artículo sin precio: completalo', 'artículos sin precio: completalos')} antes de mandar el presupuesto.` : 'Precios de la lista vigente, sin IVA.',
    p.por ? `Última modificación: ${p.por}.` : '',
  ].filter(Boolean).join(' ');
  const btnVta = document.getElementById('cot-confirmar-venta');
  if (btnVta) {
    btnVta.disabled = !!p.ventaId;
    btnVta.textContent = p.ventaId ? `Ya es la ${p.ventaNumero || 'venta'}` : 'Confirmar venta';
  }

  // Datos fiscales editables: se guardan por CUIT y se reusan la próxima vez
  const datos = cotDatosCliente(p);
  const cajaCliente = document.getElementById('cot-modal-cliente');
  // Clase propia: el contenedor traía una grilla de 4 columnas que descolocaba
  // estos bloques.
  cajaCliente.className = 'cot-cli-bloque';
  cajaCliente.innerHTML = `
    <div class="cot-cli-cab">
      <span class="cot-cli-tit">Datos del cliente</span>
      <span class="cot-cli-ref">${escapeHtml(p.cliente.telefono || 'sin teléfono')} · pedido ${fechaHora(p.fecha)}</span>
      <button type="button" class="cot-cli-save" id="cot-cli-guardar">Guardar cliente</button>
    </div>
    <div class="cot-cli-campos">
      ${CAMPOS_CLIENTE.map(c => `
        <label class="cot-cli-campo cot-cli-ancho-${c.ancho}">
          <span>${c.etiqueta}</span>
          ${c.opciones
            ? `<select id="cli-${c.campo}">
                 <option value=""${datos[c.campo] ? '' : ' selected'}>— Elegir —</option>
                 ${CONDICIONES_IVA.map(o => `
                   <option value="${escapeHtml(o)}"${datos[c.campo] === o ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}
               </select>`
            : `<input type="text" id="cli-${c.campo}" value="${escapeHtml(datos[c.campo])}" autocomplete="off" />`}
        </label>`).join('')}
    </div>
    ${p.cliente.nota ? `<div class="cot-cli-pie"><strong>Nota del cliente:</strong> ${escapeHtml(p.cliente.nota)}</div>` : ''}`;

  const btnCli = document.getElementById('cot-cli-guardar');
  if (btnCli) btnCli.addEventListener('click', cotGuardarCliente);
  cajaCliente.querySelectorAll('input,select').forEach(x => x.addEventListener('input', () => { cotSucio = true; }));

  // Al escribir un CUIL que ya tiene un cliente guardado, se traen sus datos
  const inpCuit = document.getElementById('cli-cuit');
  if (inpCuit) inpCuit.addEventListener('change', () => {
    const encontrado = cotBuscarCliente(inpCuit.value);
    if (!encontrado) return;
    CAMPOS_CLIENTE.forEach(({ campo }) => {
      const inp = document.getElementById('cli-' + campo);
      if (inp && campo !== 'cuit' && encontrado[campo]) inp.value = encontrado[campo];
    });
    showToast(`Cliente encontrado: ${encontrado.nombre || inpCuit.value}. Tocá «Guardar cliente» para asignarlo al pedido.`, 'success', 5000);
  });

  // Botón al chat de WhatsApp del cliente. Siempre se muestra; si el
  // teléfono no se puede armar queda desactivado y lo explica al pasar.
  const btnWa = document.getElementById('cot-wa-btn');
  const numWa = cotNumeroWhatsApp(p.cliente.telefono);
  if (btnWa) {
    btnWa.classList.toggle('cot-wa-off', !numWa);
    btnWa.setAttribute('aria-disabled', numWa ? 'false' : 'true');
    if (numWa) {
      const saludo = `Hola${p.cliente.nombre ? ' ' + p.cliente.nombre : ''}, te escribimos de Distrijam por tu pedido ${p.ref}.`;
      btnWa.href = `https://wa.me/${numWa}?text=${encodeURIComponent(saludo)}`;
      btnWa.title = 'Abrir el chat con ' + (p.cliente.telefono || 'el cliente');
    } else {
      btnWa.removeAttribute('href');
      btnWa.title = p.cliente.telefono
        ? `No se pudo armar un celular con "${p.cliente.telefono}"`
        : 'El cliente no dejó teléfono';
    }
  }

  document.getElementById('cot-modal-items').innerHTML = p.items.map((it, i) => {
    const stk = (window.Erp && typeof window.Erp.getStock === 'function') ? window.Erp.getStock(it.variantId) : null;
    const stkHtml = stk !== null
      ? `<span class="erp-badge ${stk >= it.qty ? 'erp-badge--ok' : (stk > 0 ? 'erp-badge--warn' : 'erp-badge--danger')}" style="margin-left:6px;">Stock: ${cotFmtCant(stk)}</span>`
      : '';
    return `
    <tr${it.sinPrecio && !it.precio ? ' class="cot-row-warn"' : ''}>
      <td class="cot-td-cod">${escapeHtml(it.variantId)}</td>
      <td>
        <div class="cot-item-name">${escapeHtml(it.nombre)}</div>
        <div class="cot-item-meta">${escapeHtml(it.medida)}${it.presentacion ? ' · ' + escapeHtml(it.presentacion) : ''}${stkHtml}</div>
      </td>
      <td class="cot-td-num">
        <input type="text" inputmode="decimal" value="${escapeHtml(String(it.qty).replace('.', ','))}" data-i="${i}" class="cot-input cot-qty" aria-label="Cantidad de ${escapeHtml(it.nombre)}" />
      </td>
      <td class="cot-td-num">
        <input type="number" min="0" step="0.01" value="${it.precio || ''}" placeholder="0,00" data-i="${i}" class="cot-input cot-precio" aria-label="Precio unitario de ${escapeHtml(it.nombre)}" />
      </td>
      <td class="cot-td-num cot-linea" data-line="${i}">${money(it.precio * it.qty)}</td>
    </tr>`;
  }).join('');

  cotRenderHistorial();
  document.getElementById('cot-desc-input').value = p.descuento || 0;
  cotRenderTotales(t);

  document.querySelectorAll('.cot-qty').forEach(inp => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.i);
      const cant = cotLeerCant(inp.value);
      inp.classList.toggle('erp-input--error', !cant);
      if (!cant) return;
      cotPedidoAbierto.items[i].qty = cant;
      cotActualizar();
    });
  });
  document.querySelectorAll('.cot-precio').forEach(inp => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.i);
      cotPedidoAbierto.items[i].precio = Math.max(0, Number(inp.value) || 0);
      cotActualizar();
    });
  });
}

/* Pasa el teléfono que escribió el cliente al formato de wa.me para un
   celular argentino: 549 + característica + número, sin el 0 ni el 15.
   "3794 15 007195", "03794-007195" y "+54 9 3794 007195" dan 5493794007195. */
function cotNumeroWhatsApp(telefono) {
  let d = String(telefono || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('54')) {
    d = d.slice(2);
    if (d.startsWith('9')) d = d.slice(1);
  }
  if (d.startsWith('0')) d = d.slice(1);
  // El 15 va después de la característica, que tiene 2, 3 o 4 dígitos
  if (d.length === 12) {
    for (const i of [2, 3, 4]) {
      if (d.slice(i, i + 2) === '15') { d = d.slice(0, i) + d.slice(i + 2); break; }
    }
  }
  return d.length === 10 ? '549' + d : '';
}

/* Línea de tiempo del remito: cuándo llegó y cada cambio de estado */
function cotRenderHistorial() {
  const cont = document.getElementById('cot-modal-historial');
  const p = cotPedidoAbierto;
  if (!cont || !p) return;

  const pasos = [{ etiqueta: 'Pedido recibido', ts: p.fecha }]
    .concat((p.historial || []).map(h => ({ etiqueta: ESTADOS[h.estado] || h.estado, ts: h.ts, estado: h.estado })));

  cont.innerHTML = `
    <span class="cot-hist-tit">Historial</span>
    <ol class="cot-hist">
      ${pasos.map(x => `
        <li class="cot-hist-paso${x.estado ? ' cot-hist--' + escapeHtml(x.estado) : ''}">
          <strong>${escapeHtml(x.etiqueta)}</strong>
          <time datetime="${new Date(x.ts).toISOString()}">${fechaHora(x.ts)}</time>
        </li>`).join('')}
    </ol>
    ${(p.historial || []).length ? '' : '<span class="cot-hist-nota">Los cambios de estado se anotan a partir de ahora.</span>'}`;
}

function cotRenderTotales(t) {
  document.getElementById('cot-subtotal').textContent = money(t.subtotal);
  document.getElementById('cot-descuento').textContent = t.descuento > 0 ? '− ' + money(t.descuento) : money(0);
  document.getElementById('cot-iva').textContent = money(t.iva);
  const filaPerc = document.getElementById('cot-percep-row');
  if (filaPerc) {
    filaPerc.hidden = !(t.percepcion > 0);
    document.getElementById('cot-percep-lbl').textContent = `Percep. IIBB ${t.percepcionJurisdiccion} ${String(t.percepcionPct).replace('.', ',')}%`;
    document.getElementById('cot-percep').textContent = money(t.percepcion);
  }
  document.getElementById('cot-total').textContent = money(t.total);
}

/* Recalcula en vivo sin volver a dibujar toda la tabla */
function cotActualizar() {
  const p = cotPedidoAbierto;
  if (!p) return;
  cotSucio = true;
  p.items.forEach((it, i) => {
    const celda = document.querySelector(`.cot-linea[data-line="${i}"]`);
    if (celda) celda.textContent = money(it.precio * it.qty);
  });
  cotRenderTotales(cotTotales(p));
}

/* Manda un pedido al servidor. Van de a uno y con la versión que se estaba
   mirando: si otra persona lo cambió, no se pisa y se trae lo suyo. */
let cotCola = Promise.resolve();
let cotHayServidor = false;

function cotEnviar(ref) {
  const envio = cotCola.then(async () => {
    const p = cotLeerPedidos().find(x => x.ref === ref);
    if (!p || !p.pendiente) return true;
    const cuerpo = { ...p, base: p.actualizado || '' };
    delete cuerpo.pendiente;
    const enviado = JSON.stringify(cuerpo);
    let res;
    try {
      res = await fetch('api.php?a=pedido_guardar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: enviado });
    } catch (e) {
      if (cotHayServidor) showToast('Sin conexión: el cambio quedó en esta computadora y se manda solo cuando vuelva.', 'error');
      return false;
    }
    const r = await res.json().catch(() => ({}));
    const lista = cotLeerPedidos();
    const actual = lista.find(x => x.ref === ref);
    if (!actual) return true;
    if (res.status >= 500 || (!res.ok && !r.error)) {
      showToast(escapeHtml(r.error || 'El servidor no respondió: el cambio queda en esta computadora y se reintenta.'), 'error');
      return false;
    }
    if (r.pedido) {
      // Si se siguió editando mientras viajaba, queda pendiente con la versión nueva
      const igual = JSON.stringify({ ...actual, base: actual.actualizado || '', pendiente: undefined }) === JSON.stringify({ ...JSON.parse(enviado), pendiente: undefined });
      if (igual || !res.ok) { cotAplicarEstado(actual, r.pedido); delete actual.pendiente; } else actual.actualizado = r.pedido.actualizado;
    } else delete actual.pendiente;
    cotGuardarPedidos(lista);
    if (cotPedidoAbierto && cotPedidoAbierto.ref === ref) {
      cotPedidoAbierto.actualizado = actual.actualizado;
      if (!res.ok) { cotPedidoAbierto = JSON.parse(JSON.stringify(actual)); cotSucio = false; cotRenderDetalle(); }
    }
    cotRenderLista();
    if (!res.ok) { showToast(escapeHtml(r.error), 'error'); return false; }
    return true;
  });
  cotCola = envio.catch(() => false);
  return envio;
}

function cotGuardarAbierto(estado) {
  const p = cotPedidoAbierto;
  if (!p) return Promise.resolve(false);
  if (estado) cotRegistrarEstado(p, estado);
  p.pendiente = true;
  cotSucio = false;
  const lista = cotLeerPedidos();
  const idx = lista.findIndex(x => x.ref === p.ref);
  if (idx >= 0) lista[idx] = p; else lista.push(p);
  cotGuardarPedidos(lista);
  cotRenderLista();
  return cotEnviar(p.ref);
}

/* ── Hoja de cotización para imprimir ─────────────── */
/* La descripción del proveedor suele traer ya la presentación ("X 100 UNID."),
   así que sólo se agrega cuando falta, para no repetirla. */
function descripcionDeLinea(it) {
  const base = it.descripcionLarga || (it.nombre + (it.medida ? ' ' + it.medida : ''));
  const pres = (it.presentacion || '').trim();
  if (!pres) return base;
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  return norm(base).includes(norm(pres)) ? base : base + ' · ' + pres;
}

async function cotImprimir() {
  const p = cotPedidoAbierto;
  if (!p) return;
  const t = cotTotales(p);

  // Toma lo que el admin haya escrito recién, sin obligarlo a guardar antes
  const cli = {};
  CAMPOS_CLIENTE.forEach(({ campo }) => {
    const inp = document.getElementById('cli-' + campo);
    cli[campo] = inp ? inp.value.trim() : '';
  });

  const numero = (await cotNumeroPresupuesto(p.ref)) || p.ref;
  const emitida = new Date();
  const vence = new Date(emitida.getTime() + cotDiasValidez() * 24 * 60 * 60 * 1000);

  const EMPRESA = cotEmpresa();
  const filas = p.items.map(it => `
    <tr>
      <td class="pq-cod">${escapeHtml(it.variantId)}</td>
      <td>${escapeHtml(descripcionDeLinea(it))}</td>
      <td class="pq-num">${cotFmtCant(it.qty)}</td>
      <td class="pq-uni">Unidad</td>
      <td class="pq-num">${money(it.precio)}</td>
      <td class="pq-num pq-iva">${cotIvaPct().toLocaleString('es-AR', { minimumFractionDigits: 2 })}%</td>
      <td class="pq-num">0,00</td>
      <td class="pq-num">${money(it.precio * it.qty)}</td>
    </tr>`).join('');

  const lineaCliente2 = [cli.direccion, cli.localidad, cli.provincia]
    .filter(Boolean).join(' · ');

  document.getElementById('cot-print').innerHTML = `
    <div class="pq-hoja">
      <header class="pq-cab">
        <div class="pq-marca">
          <img src="Logo/LogoDistrijamCompleto.png" alt="${escapeHtml(EMPRESA.nombre)}" class="pq-logo" />
          <div class="pq-marca-sub">DISTRIBUIDORA MAYORISTA</div>
        </div>

        <div class="pq-novalido">
          <div class="pq-equis">X</div>
          <div>Documento no válido<br>como Factura</div>
        </div>

        <div class="pq-titulo">
          <div class="pq-titulo-h">PRESUPUESTO</div>
          <table class="pq-titulo-t">
            <tr><td>Nro.:</td><td><strong>${escapeHtml(numero)}</strong></td></tr>
            <tr><td>Fecha:</td><td>${emitida.toLocaleDateString('es-AR')}</td></tr>
          </table>
        </div>
      </header>

      <section class="pq-empresa">
        <div>
          <div class="pq-emp-nombre">${escapeHtml(EMPRESA.nombre)}</div>
          <div>${escapeHtml(EMPRESA.direccion)}</div>
          <div>${escapeHtml(EMPRESA.localidad)}</div>
          <div>Tel. ${escapeHtml(EMPRESA.telefono)}</div>
          <div>email: ${escapeHtml(EMPRESA.email)}</div>
        </div>
        <div class="pq-emp-fiscal">
          <div>CUIT Nro.: ${escapeHtml(EMPRESA.cuit)}</div>
          <div>DGR Nro.: ${escapeHtml(EMPRESA.dgr)}</div>
          <div>Inicio Actividades: ${escapeHtml(EMPRESA.inicioActividades)}</div>
          <div class="pq-emp-iva">${escapeHtml(EMPRESA.condicionIva)}</div>
        </div>
      </section>

      <section class="pq-cliente">
        <div class="pq-cli-izq">
          <div class="pq-cli-nombre">${escapeHtml(cli.nombre || p.cliente.nombre || '—')}
            ${cli.codigo ? '<span class="pq-cli-cod">(Cod. ' + escapeHtml(cli.codigo) + ')</span>' : ''}</div>
          ${lineaCliente2 ? '<div>' + escapeHtml(lineaCliente2) + '</div>' : ''}
          <div>${escapeHtml(cli.condicion || '')} ${escapeHtml(cli.cuit || p.cliente.cuil || '')}</div>
        </div>
        <div class="pq-cli-der">
          ${cli.vendedor ? '<div>Vendedor: ' + escapeHtml(cli.vendedor) + '</div>' : ''}
          ${p.cliente.telefono ? '<div>Tel.: ' + escapeHtml(p.cliente.telefono) + '</div>' : ''}
        </div>
      </section>

      <table class="pq-tabla">
        <thead>
          <tr>
            <th class="pq-cod">Cod. Artículo</th>
            <th>Descripción</th>
            <th class="pq-num">Cantidad</th>
            <th class="pq-uni"></th>
            <th class="pq-num">Precio Unit.</th>
            <th class="pq-num">IVA</th>
            <th class="pq-num">% Bonif.</th>
            <th class="pq-num">Importe</th>
          </tr>
        </thead>
        <tbody>${filas}</tbody>
      </table>

      <div class="pq-pie">
        <div class="pq-pie-izq">
          ${p.cliente.nota ? '<div class="pq-nota"><strong>Nota del cliente:</strong> ' + escapeHtml(p.cliente.nota) + '</div>' : ''}
          <div class="pq-validez">Presupuesto válido por ${cotDiasValidez()} días, hasta el ${vence.toLocaleDateString('es-AR')}.</div>
        </div>

        <table class="pq-totales">
          <tr><td>Subtotal:</td><td class="pq-num">${money(t.subtotal)}</td></tr>
          <tr><td>Bonif.: ${t.pct > 0 ? t.pct.toLocaleString('es-AR') + '%' : ''}</td>
              <td class="pq-num">${money(t.descuento)}</td></tr>
          <tr><td>Recargo:</td><td class="pq-num">0,00</td></tr>
          <tr class="pq-sep"><td>Subtotal:</td><td class="pq-num">${money(t.neto)}</td></tr>
          <tr><td>IVA ${String(cotIvaPct()).replace('.', ',')}%:</td><td class="pq-num">${money(t.iva)}</td></tr>
          <tr><td>Percep.${t.percepcion > 0 ? ' ' + escapeHtml(t.percepcionJurisdiccion) + ' ' + String(t.percepcionPct).replace('.', ',') + '%' : ''}:</td><td class="pq-num">${money(t.percepcion)}</td></tr>
          <tr class="pq-total"><td>TOTAL:</td><td class="pq-num">${money(t.total)}</td></tr>
        </table>
      </div>
    </div>`;

  cotGuardarAbierto('cotizado');
  document.body.classList.add('cot-printing');

  // El navegador usa el título de la página como nombre del PDF.
  const tituloOriginal = document.title;
  document.title = ['Presupuesto', cli.nombre || p.cliente.nombre, cli.cuit || p.cliente.cuil,
    emitida.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-')]
    .filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();

  const limpiar = () => {
    document.title = tituloOriginal;
    document.body.classList.remove('cot-printing');
    window.removeEventListener('afterprint', limpiar);
  };
  window.addEventListener('afterprint', limpiar);
  window.print();
  setTimeout(limpiar, 1500);
}

/* ── Alta de pedido desde el código ───────────────── */
function cotAgregarDesdeCodigo(codigo) {
  let data;
  try {
    data = cotDecodificar(codigo);
  } catch (e) {
    showToast(escapeHtml(e.message), 'error', 5000);
    return false;
  }

  if (!/^[A-Za-z0-9_-]{3,40}$/.test(String(data.r || ''))) data.r = '';
  const lista = cotLeerPedidos();
  if (lista.some(p => p.ref === data.r)) {
    showToast(`El pedido ${escapeHtml(data.r)} ya estaba cargado`, 'info');
    cotAbrir(data.r);
    return true;
  }

  const pedido = cotDesdePayload(data);
  pedido.pendiente = true;
  lista.push(pedido);
  cotGuardarPedidos(lista);
  cotRenderLista();
  cotEnviar(pedido.ref);

  const faltantes = pedido.items.filter(i => i.sinPrecio).length;
  if (faltantes && Object.keys(cotPrecios).length) {
    showToast(`Pedido ${pedido.ref} cargado. ${cotCuantos(faltantes, 'artículo no tiene', 'artículos no tienen')} precio en la lista.`, 'info', 5000);
  } else {
    showToast(`Pedido ${pedido.ref} cargado`, 'success');
  }
  cotAbrir(pedido.ref);
  return true;
}

/* ── Inicio ───────────────────────────────────────── */
/* ── Servidor ─────────────────────────────────────── */
function cotRenderEstadoServidor(texto, estado) {
  const el = document.getElementById('cot-server-status');
  if (!el) return;
  el.className = 'cot-price-status cot-price-status--' + estado;
  el.innerHTML = texto;
}

function cotAplicarEstado(p, e) {
  if (e.estado) p.estado = e.estado;
  if (Array.isArray(e.historial)) p.historial = e.historial;
  if (e.descuento !== undefined) p.descuento = Number(e.descuento) || 0;
  p.descuentoManual = !!e.descuentoManual;
  if (Array.isArray(e.items) && e.items.length) p.items = e.items;
  if (e.cliente && Object.keys(e.cliente).length) p.cliente = { ...p.cliente, ...e.cliente };
  p.ventaId = e.ventaId || '';
  p.ventaNumero = e.ventaNumero || '';
  p.actualizado = e.actualizado || '';
  p.por = e.por || '';
  return p;
}

/* Arma la lista con lo que dice el servidor. Lo de este navegador sólo manda
   cuando todavía no se pudo enviar. */
function cotMezclar(data) {
  const locales = new Map(cotLeerPedidos().map(p => [p.ref, p]));
  const estados = (data.estados && typeof data.estados === 'object') ? data.estados : {};
  const borrados = new Set(data.borrados || []);
  const web = new Map((data.pedidos || []).filter(x => x && Array.isArray(x.i)).map(x => [String(x.r), x]));
  const lista = [];
  let nuevos = 0;
  new Set([...web.keys(), ...Object.keys(estados)]).forEach(ref => {
    const local = locales.get(ref);
    locales.delete(ref);
    if (local && local.pendiente) { lista.push(local); return; }
    const e = estados[ref];
    let p;
    if (web.has(ref)) p = cotDesdePayload(web.get(ref));
    else if (e && Array.isArray(e.items) && e.items.length) p = { ref, fecha: e.fecha || Date.now(), cliente: { nombre: '', cuil: '', telefono: '', nota: '' }, estado: 'pendiente', descuento: 0, items: [] };
    else if (local) p = local;
    else return;
    if (e) cotAplicarEstado(p, e);
    lista.push(p);
    if (!local) nuevos++;
  });
  // Lo que el servidor no conoce: o lo borraron en otra computadora, o nunca se llegó a mandar
  locales.forEach((p, ref) => {
    if (borrados.has(ref)) return;
    p.pendiente = true;
    lista.push(p);
  });
  cotGuardarPedidos(lista);
  return nuevos;
}

async function cotTraerDelServidor(avisar) {
  try {
    await cotCola; // que no traiga una versión anterior a lo que se está mandando
    const res = await fetch('api.php?a=pedidos', { cache: 'no-store' });
    const data = await res.json().catch(() => null);

    if (!res.ok || !data || !data.ok) {
      const motivo = data && data.error ? data.error : 'No se pudieron leer los pedidos.';
      cotRenderEstadoServidor(escapeHtml(motivo), 'off');
      if (avisar) showToast(escapeHtml(motivo), 'error', 5000);
      return -1;
    }
    cotHayServidor = true;
    const nuevos = cotMezclar(data);
    cotLeerPedidos().filter(p => p.pendiente).forEach(p => cotEnviar(p.ref));
    cotRenderEstadoServidor('Al día ' + new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }), 'on');
    return nuevos;
  } catch (e) {
    cotRenderEstadoServidor('Sin conexión', 'off');
    if (avisar) showToast('No se pudo conectar con el servidor', 'error');
    return -1;
  }
}

/* El ERP avisa que cambiaron los pedidos en el servidor */
async function cotRefrescar() {
  if (!cotIniciado) return;
  const n = await cotTraerDelServidor(false);
  cotRenderLista();
  cotRenderClientes();
  if (n > 0) showToast(`${cotCuantos(n, 'pedido nuevo', 'pedidos nuevos')} del catálogo`, 'success', 6000);
}

/* El ERP ya tiene los clientes y los precios: no se piden dos veces */
function cotRecibir({ clientes, precios }) {
  if (clientes) cotClientes = clientes;
  if (precios) { cotPrecios = cotSoloConPrecio(precios); cotGuardarPrecios(cotPrecios); cotRenderEstadoPrecios(); }
  if (cotIniciado) { cotRenderLista(); cotRenderClientes(); }
}

function cotSoloConPrecio(precios) {
  const limpio = {};
  Object.entries(precios || {}).forEach(([k, v]) => {
    const n = Number(v);
    if (n > 0) limpio[k] = n;
  });
  return limpio;
}

/* Los precios viven en el servidor, fuera de public_html, y sólo se
   entregan a quien tiene sesión abierta. Así el administrador los ve sin
   importar nada y los clientes no pueden pedirlos. */
async function cotCargarPreciosDelServidor() {
  try {
    const res = await fetch('api.php?a=precios', { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) return false;

    cotPrecios = cotSoloConPrecio(data.precios);
    cotGuardarPrecios(cotPrecios);
    return true;
  } catch (e) {
    return false;
  }
}

/* Levanta los pedidos que el carrito dejó en la bandeja de este navegador */
function cotRecogerBandeja() {
  let bandeja;
  try {
    bandeja = JSON.parse(localStorage.getItem('distrijam_pedidos_inbox' + COT_SCOPE) || '[]');
  } catch (e) {
    return 0;
  }
  if (!Array.isArray(bandeja) || bandeja.length === 0) return 0;

  const pedidos = cotLeerPedidos();
  const conocidos = new Set(pedidos.map(p => p.ref));
  let nuevos = 0;

  bandeja.forEach(payload => {
    if (!payload || !Array.isArray(payload.i)) return;
    if (conocidos.has(payload.r)) return;
    pedidos.push(cotDesdePayload(payload));
    conocidos.add(payload.r);
    nuevos++;
  });

  if (nuevos) cotGuardarPedidos(pedidos);
  localStorage.removeItem('distrijam_pedidos_inbox' + COT_SCOPE);
  return nuevos;
}

let cotIniciado = false;

async function initCotizador() {
  if (cotIniciado) return;
  if (!document.getElementById('cot-section')) return;
  if ((DJ.usuario() || {}).rol === 'deposito') return; // no ve precios ni pedidos a cotizar
  cotIniciado = true;

  try {
    cotPrecios = cotLeerPrecios();
    await cotCargarCatalogo();
    await cotCargarPreciosDelServidor();
    await cotCargarClientes();
  } catch (e) {
    console.error('Cotizador: fallo al cargar catálogo o precios', e);
  }

  let nuevos = 0;
  const yaHabia = cotLeerPedidos().length > 0; // en una computadora nueva no son «nuevos», son todos
  try {
    nuevos = cotRecogerBandeja();
    nuevos += Math.max(0, await cotTraerDelServidor(false));
  } catch (e) {
    console.error('Cotizador: fallo al traer pedidos', e);
    cotRenderEstadoServidor('No se pudieron leer los pedidos', 'off');
  }

  cotRenderEstadoPrecios();
  cotRenderLista();
  cotRenderClientes();

  if (nuevos > 0 && yaHabia) {
    showToast(cotCuantos(nuevos, 'pedido nuevo', 'pedidos nuevos'), 'success', 5000);
  }

  const buscador = document.getElementById('cot-buscar-cliente');
  if (buscador) {
    buscador.addEventListener('input', () => {
      cotBusquedaCliente = buscador.value;
      cotRenderClientes();
    });
  }

  const actualizar = document.getElementById('cot-actualizar');
  if (actualizar) {
    actualizar.addEventListener('click', async () => {
      const n = await cotTraerDelServidor(true);
      cotRenderLista();
      cotRenderClientes();
      if (n >= 0) showToast(n > 0 ? cotCuantos(n, 'pedido nuevo', 'pedidos nuevos') : 'No hay pedidos nuevos', n > 0 ? 'success' : 'info');
    });
  }

  const form = document.getElementById('cot-paste-form');
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('cot-code-input');
      if (cotAgregarDesdeCodigo(input.value)) input.value = '';
    });
  }

  const fileInput = document.getElementById('cot-price-file');
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      if (fileInput.files[0]) cotImportarPrecios(fileInput.files[0]);
      fileInput.value = '';
    });
  }

  const desc = document.getElementById('cot-desc-input');
  if (desc) {
    desc.addEventListener('input', () => {
      if (!cotPedidoAbierto) return;
      cotPedidoAbierto.descuento = Math.min(Math.max(Number(String(desc.value).replace(',', '.')) || 0, 0), 100);
      cotPedidoAbierto.descuentoManual = true;
      cotSucio = true;
      cotRenderTotales(cotTotales(cotPedidoAbierto));
    });
  }

  document.querySelectorAll('[data-cot-close]').forEach(b => {
    b.addEventListener('click', () => cotCerrar());
  });
  document.getElementById('cot-modal').addEventListener('click', (e) => {
    if (e.target.id === 'cot-modal') cotCerrar();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cotCerrar();
  });

  const guardar = document.getElementById('cot-save');
  if (guardar) {
    guardar.addEventListener('click', async () => {
      guardar.disabled = true;
      const ok = await cotGuardarAbierto();
      guardar.disabled = false;
      if (ok) showToast('Cambios guardados', 'success');
    });
  }

  const enviado = document.getElementById('cot-enviado');
  if (enviado) {
    enviado.addEventListener('click', () => {
      if (!cotPedidoAbierto) return;
      cotGuardarAbierto('enviado').then(ok => { if (ok) showToast('Marcado como enviado', 'success'); });
      cotCerrar(true);
    });
  }

  const imprimir = document.getElementById('cot-print-btn');
  if (imprimir) imprimir.addEventListener('click', cotImprimir);

  const btnVenta = document.getElementById('cot-confirmar-venta');
  if (btnVenta) {
    btnVenta.addEventListener('click', () => {
      if (!cotPedidoAbierto) return;
      const pedidoSnapshot = JSON.parse(JSON.stringify(cotPedidoAbierto));
      // Lo escrito en la ficha vale aunque no se haya tocado «Guardar cliente»
      const cliDatos = cotDatosCliente(cotPedidoAbierto);
      Object.entries(cotLeerFormCliente()).forEach(([k, v]) => { if (v) cliDatos[k] = v; });
      if (cotSucio) cotGuardarAbierto();
      cotCerrar(true);
      if (window.Erp && typeof window.Erp.confirmarPedidoComoVenta === 'function') {
        window.Erp.confirmarPedidoComoVenta(pedidoSnapshot, cliDatos);
      }
    });
  }
}

// El panel avisa cuando hay sesión: recién ahí el servidor entrega
// pedidos y precios. Igual se intenta al cargar, por si el aviso no llega
// (sesión ya abierta, o un error que corta el arranque del panel): sin esa
// segunda vía el cotizador quedaba esperando para siempre.
document.addEventListener('distrijam:sesion-lista', initCotizador);

document.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    const panel = document.getElementById('admin-dashboard');
    const visible = panel && getComputedStyle(panel).display !== 'none';
    if (visible) initCotizador();
  }, 600);
});
