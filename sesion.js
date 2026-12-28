/* ======================================================
   DISTRIJAM — sesion.js (panel y actualizador de precios)

   - Abrir otra pestaña no pide la clave: la sesión es una sola y las
     pestañas se avisan cuando alguien entra o sale.
   - Si la sesión termina con una venta a medio cargar, se pide la clave
     encima de la pantalla y lo que se estaba guardando sigue solo.
   - Doble clic o mala conexión no repiten la operación: cada envío lleva un
     número y el servidor contesta lo mismo si ya lo hizo.
   ====================================================== */
'use strict';

(function (g) {
  const partes = (g.location.pathname || '').split('/').filter(Boolean);
  const SCOPE = (partes.length >= 2 && partes[0] !== 'modelos') ? '_' + partes[0] : '';
  const fetchReal = g.fetch.bind(g);
  const canal = typeof g.BroadcastChannel === 'function' ? new g.BroadcastChannel('distrijam-sesion' + SCOPE) : null;
  const LIBRES = new Set(['entrar', 'salir', 'estado', 'catalogo', 'populares', 'img', 'estado_cuenta_publico']);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let usuario = null;          // { usuario, nombre, rol } de esta pestaña
  let esperandoIngreso = null; // { promesa, listo }
  const enCurso = new Map();   // envíos sin respuesta todavía
  const inciertos = new Map(); // envíos que se cortaron: se repiten con el mismo número

  /* ─────────────── Pedidos al servidor ─────────────── */
  const espera = (ms) => new Promise((r) => setTimeout(r, ms));
  const nuevoId = () => {
    const b = new Uint8Array(16);
    g.crypto.getRandomValues(b);
    return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  };

  async function conReintento(pedir, veces) {
    for (let i = 0; ; i++) {
      try {
        const r = await pedir();
        if (![502, 503, 504, 520, 522, 524].includes(r.status) || i >= veces) { conexion(true); return r; }
      } catch (e) {
        if (i >= veces) { conexion(false); throw e; }
      }
      await espera(1200 * (i + 1));
    }
  }

  async function conSesion(pedir) {
    let r = await pedir();
    while (r.status === 401) {
      await pedirIngreso();
      r = await pedir();
    }
    return r;
  }

  g.fetch = function (url, op = {}) {
    const m = /(?:^|\/)api\.php\?a=([a-z_]+)/.exec(String((url && url.url) || url));
    if (!m || LIBRES.has(m[1])) return fetchReal(url, op);
    const escribe = String(op.method || 'GET').toUpperCase() === 'POST';
    if (!escribe) return conSesion(() => conReintento(() => fetchReal(url, op), 1));
    if (typeof op.body !== 'string') return conSesion(() => fetchReal(url, op));

    const clave = m[1] + '|' + op.body;
    if (enCurso.has(clave)) return enCurso.get(clave).then((r) => r.clone());
    const id = inciertos.get(clave) || nuevoId();
    const envio = conSesion(() => conReintento(() => fetchReal(url, { ...op, headers: { ...(op.headers || {}), 'X-Op': id } }), 2))
      .then((r) => { inciertos.delete(clave); return r; }, (e) => { inciertos.set(clave, id); throw e; })
      .finally(() => enCurso.delete(clave));
    enCurso.set(clave, envio);
    return envio.then((r) => r.clone());
  };

  /* ─────────────── Aviso de conexión ─────────────── */
  let conectado = true;
  function conexion(ok) {
    if (ok === conectado) return;
    conectado = ok;
    let b = document.getElementById('dj-sin-conexion');
    if (!b) {
      b = document.createElement('div');
      b.id = 'dj-sin-conexion';
      b.setAttribute('role', 'status');
      b.textContent = 'Sin conexión: lo que ves puede estar desactualizado. Se reintenta solo.';
      document.body.appendChild(b);
    }
    b.hidden = ok;
    document.dispatchEvent(new CustomEvent('distrijam:conexion', { detail: ok }));
  }

  /* ─────────────── Ventanas propias ─────────────── */
  const ESTILO = `
    .dj-velo{position:fixed;inset:0;z-index:20000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.5)}
    .dj-caja{width:100%;max-width:430px;max-height:calc(100vh - 32px);overflow:auto;padding:24px;border-radius:12px;background:#fff;color:#0f172a;box-shadow:0 14px 34px rgba(15,23,42,.24);font-size:.94rem;line-height:1.5;text-align:left}
    .dj-caja h2{margin:0 0 8px;font-size:1.12rem;font-weight:700;color:#0f172a}
    .dj-caja p{margin:0 0 14px;color:#334155;white-space:pre-line}
    .dj-caja label{display:block;margin:0 0 5px;font-size:.84rem;font-weight:600;color:#334155}
    .dj-caja input[type=text],.dj-caja input[type=password]{width:100%;height:44px;margin:0 0 14px;padding:0 12px;border:1px solid #94a3b8;border-radius:8px;background:#fff;color:#0f172a;font:inherit;font-size:1rem;box-sizing:border-box}
    .dj-caja input:focus{outline:3px solid rgba(185,43,30,.25);border-color:#b92b1e}
    .dj-caja .dj-check{display:flex;align-items:flex-start;gap:9px;margin:0 0 14px;font-size:.88rem;font-weight:500;color:#0f172a;cursor:pointer}
    .dj-caja .dj-check input{width:18px;height:18px;margin:2px 0 0;flex:none;accent-color:#b92b1e}
    .dj-error{margin:0 0 14px;padding:9px 12px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:.88rem}
    .dj-pie{display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap}
    .dj-pie button{min-height:42px;padding:0 18px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:inherit;font-weight:600;cursor:pointer}
    .dj-pie button[data-si]{background:#b92b1e;border-color:#b92b1e;color:#fff}
    .dj-pie button:focus-visible{outline:3px solid rgba(185,43,30,.35);outline-offset:2px}
    .dj-pie button:disabled{opacity:.6}
    #dj-sin-conexion{position:fixed;left:50%;bottom:16px;z-index:19000;transform:translateX(-50%);max-width:calc(100vw - 24px);padding:10px 16px;border-radius:8px;background:#7c2d12;color:#fff;font-size:.88rem;font-weight:600;box-shadow:0 8px 24px rgba(15,23,42,.25)}
    #dj-sin-conexion[hidden]{display:none}
    @media(max-width:480px){.dj-pie button{flex:1 1 auto}}`;

  function ventana(html, alCerrar) {
    if (!document.getElementById('dj-estilo')) {
      const st = document.createElement('style');
      st.id = 'dj-estilo';
      st.textContent = ESTILO;
      document.head.appendChild(st);
    }
    const antes = document.activeElement;
    const velo = document.createElement('div');
    velo.className = 'dj-velo';
    velo.innerHTML = `<form class="dj-caja" role="dialog" aria-modal="true" aria-labelledby="dj-tit" novalidate>${html}</form>`;
    document.body.appendChild(velo);
    const caja = velo.firstElementChild;
    // El foco no se escapa a la pantalla de atrás
    velo.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (alCerrar) alCerrar(); return; }
      e.stopPropagation();
      if (e.key !== 'Tab') return;
      const f = [...caja.querySelectorAll('input,button,select')].filter((x) => !x.disabled);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    });
    (caja.querySelector('input:not([type=checkbox])') || caja.querySelector('[data-si]')).focus();
    return {
      caja,
      cerrar() { velo.remove(); if (antes && antes.isConnected && antes.focus) antes.focus(); },
    };
  }

  /** Pregunta de sí o no. Con `campo` devuelve { texto, marca } y con `marca` suma una casilla. No → null. */
  function preguntar({ titulo, texto = '', si = 'Aceptar', no = 'Cancelar', campo = '', valor = '', obligatorio = false, marca = '', marcada = false }) {
    return new Promise((resolver) => {
      const fin = (r) => { v.cerrar(); resolver(r); };
      const v = ventana(`
        <h2 id="dj-tit">${esc(titulo)}</h2>
        ${texto ? `<p>${esc(texto)}</p>` : ''}
        ${campo ? `<label for="dj-campo">${esc(campo)}</label><input type="text" id="dj-campo" maxlength="200" value="${esc(valor)}" />` : ''}
        ${marca ? `<label class="dj-check"><input type="checkbox" id="dj-marca"${marcada ? ' checked' : ''} /> <span>${esc(marca)}</span></label>` : ''}
        <div class="dj-pie">${no ? `<button type="button" data-no>${esc(no)}</button>` : ''}<button type="submit" data-si>${esc(si)}</button></div>`, () => fin(null));
      const no_ = v.caja.querySelector('[data-no]');
      if (no_) no_.addEventListener('click', () => fin(null));
      v.caja.addEventListener('submit', (e) => {
        e.preventDefault();
        const c = v.caja.querySelector('#dj-campo');
        if (c && obligatorio && !c.value.trim()) { c.focus(); return; }
        fin({ texto: c ? c.value.trim() : '', marca: !!(v.caja.querySelector('#dj-marca') || {}).checked });
      });
    });
  }

  /* ─────────────── Ingreso ─────────────── */
  async function entrar(clave, nombreUsuario, recordar) {
    let r;
    try {
      r = await fetchReal('api.php?a=entrar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: nombreUsuario || '', clave, recordar: !!recordar }),
      });
    } catch (e) {
      return { ok: false, error: 'No hay conexión con el servidor.' };
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok !== true) return { ok: false, error: d.error || 'No se pudo entrar.' };
    usuario = { usuario: d.usuario, nombre: d.nombre, rol: d.rol };
    if (canal) canal.postMessage({ tipo: 'entro', usuario: d.usuario });
    return { ok: true, ...usuario };
  }

  function pedirIngreso() {
    if (esperandoIngreso) return esperandoIngreso.promesa;
    const quien = usuario || { usuario: '', nombre: '' };
    let listo;
    const promesa = new Promise((r) => { listo = r; });
    const v = ventana(`
      <h2 id="dj-tit">Volvé a ingresar</h2>
      <p>Tu sesión terminó. Lo que estabas haciendo sigue acá: poné tu contraseña y continúa solo.</p>
      <div class="dj-error" role="alert" hidden></div>
      <label for="dj-usu">Usuario</label>
      <input type="text" id="dj-usu" autocomplete="username" value="${esc(quien.usuario || 'admin')}" />
      <label for="dj-cla">Contraseña</label>
      <input type="password" id="dj-cla" autocomplete="current-password" />
      <label class="dj-check"><input type="checkbox" id="dj-rec" /> <span>Mantener la sesión en este equipo</span></label>
      <div class="dj-pie"><button type="button" data-no>Salir</button><button type="submit" data-si>Ingresar</button></div>`);
    v.caja.querySelector('#dj-cla').focus();
    v.caja.querySelector('[data-no]').addEventListener('click', () => g.location.reload());
    const terminar = () => { v.cerrar(); esperandoIngreso = null; listo(); };
    v.caja.addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = v.caja.querySelector('[data-si]');
      const err = v.caja.querySelector('.dj-error');
      b.disabled = true;
      const r = await entrar(v.caja.querySelector('#dj-cla').value, v.caja.querySelector('#dj-usu').value.trim(), v.caja.querySelector('#dj-rec').checked);
      b.disabled = false;
      if (!r.ok) {
        err.textContent = r.error;
        err.hidden = false;
        v.caja.querySelector('#dj-cla').value = '';
        v.caja.querySelector('#dj-cla').focus();
        return;
      }
      // Entró otra persona: la pantalla tiene que ser la suya
      if (quien.usuario && r.usuario !== quien.usuario) { g.location.reload(); return; }
      terminar();
    });
    esperandoIngreso = { promesa, terminar, quien: quien.usuario };
    return promesa;
  }

  async function estado() {
    const r = await fetchReal('api.php?a=estado', { cache: 'no-store' });
    const d = await r.json();
    if (d.logueado) usuario = { usuario: d.usuario, nombre: d.nombre, rol: d.rol };
    return d;
  }

  async function salir() {
    try { await fetchReal('api.php?a=salir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) {}
    // En un equipo compartido no quedan clientes ni precios guardados
    try {
      Object.keys(g.localStorage).filter((k) => /^distrijam_(precios|pedidos)(_|$)/.test(k) && !k.includes('inbox')).forEach((k) => g.localStorage.removeItem(k));
    } catch (e) {}
    if (canal) canal.postMessage({ tipo: 'salio' });
    g.location.reload();
  }

  if (canal) {
    canal.onmessage = ({ data }) => {
      if (!data) return;
      if (data.tipo === 'salio') { if (usuario) g.location.reload(); return; }
      if (data.tipo !== 'entro') return;
      const antes = esperandoIngreso ? esperandoIngreso.quien : (usuario && usuario.usuario);
      if (antes && antes !== data.usuario) g.location.reload();
      else if (esperandoIngreso) esperandoIngreso.terminar();
      else if (!usuario) g.location.reload(); // estaba en la pantalla de ingreso
    };
  }

  /* ─────────────── Íconos de línea ─────────────── */
  const TRAZOS = {
    editar: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    ver: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    ocultar: '<path d="M9.9 4.2A10.4 10.4 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.2 3.2"/><path d="M6.6 6.6A16.5 16.5 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/><path d="M14.1 14.1a3 3 0 0 1-4.2-4.2"/>',
    limpiar: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    borrar: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>',
    cerrar: '<path d="M18 6 6 18M6 6l12 12"/>',
    ok: '<path d="m5 12 5 5L20 7"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    caja: '<path d="M21 8v8a2 2 0 0 1-1 1.7l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.7l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    pedido: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/>',
  };
  const icono = (nombre, tam = 18) => `<svg class="dj-ico" width="${tam}" height="${tam}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TRAZOS[nombre] || ''}</svg>`;

  g.DJ = { entrar, estado, salir, preguntar, icono, SCOPE, usuario: () => usuario };
})(window);
