// Hero sketch técnico: bulón dibujado como plano a mano en Canvas 2D (sin librerías)
// Uso: import iniciar from './fx-tecnico.js'; iniciar(canvas, { zonaMovil })
// zonaMovil (opcional): función que devuelve { x, y, w, h } en coordenadas del hero.
// En pantallas chicas el boceto se dibuja chico dentro de esa zona (un hueco libre del texto).

export default function iniciar(canvas, { zonaMovil } = {}) {
  const hero = canvas.parentElement;
  const ctx = canvas.getContext('2d');
  const reducido = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0, H = 0, dpr = 1;

  const R = 0.3, LARGO = 2.6, PASO = 0.12;
  const CAB_R = R * 1.75, CAB_H = R * 1.25;
  const ARA_R = R * 2.3, ARA_H = R * 0.28;
  const TU_R = R * 1.8, TU_H = R * 1.7, TU_HUECO = R * 1.02;

  const TINTA = 'rgba(226,232,240,0.92)', TINTA2 = 'rgba(56,189,248,0.55)', RAYADO = 'rgba(148,163,184,0.35)';
  const FONDO = 'rgba(13,22,40,0.94)'; // relleno que tapa las líneas ocultas
  const L = norm([-0.45, 0.65, 0.62]);

  let yaw = 0, pitch = 0.4, escala = 1, cuadro = 0;
  function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
  function vista([x, y, z]) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const x1 = x * c + z * s, z1 = -x * s + z * c;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
  }
  function proyectar(p) { const v = vista(p), f = 9 / (9 - v[2]); return [v[0] * escala * f, -v[1] * escala * f]; }
  const frente = (n) => vista(n)[2] > 0.001;
  const luz = (n) => { const v = vista(n); return Math.max(0, v[0] * L[0] + v[1] * L[1] + v[2] * L[2]); };

  // Ruido determinístico: cambia con el "cuadro" (8 por segundo) => temblor de dibujo a mano
  function ruido(i) { const x = Math.sin(i * 12.9898 + cuadro * 78.233) * 43758.5453; return x - Math.floor(x) - 0.5; }

  // Trazo a mano: dos pasadas con puntos levemente corridos
  function trazo(pts, cerrado, { color = TINTA, ancho = 1.4, jit = 1.6, semilla = 0, pasadas = 2 } = {}) {
    for (let p = 0; p < pasadas; p++) {
      ctx.beginPath();
      const n = pts.length;
      for (let i = 0; i <= (cerrado ? n : n - 1); i++) {
        const [x, y] = pts[i % n], k = semilla + (i % n) * 7 + p * 101;
        const px = x + ruido(k) * jit * 2, py = y + ruido(k + 3) * jit * 2;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.strokeStyle = p ? TINTA2 : color;
      ctx.lineWidth = p ? ancho * 0.8 : ancho;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }
  function rellenar(pts, regla) {
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    ctx.fillStyle = FONDO; ctx.fill(regla);
  }
  // Rayado diagonal dentro de un polígono (para las caras en sombra)
  function rayar(pts, densidad) {
    ctx.save();
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.clip();
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const paso = 5 + (1 - densidad) * 7;
    ctx.strokeStyle = RAYADO; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = x0 - (y1 - y0); d < x1; d += paso) {
      const j = ruido(d) * 1.5;
      ctx.moveTo(d + j, y1); ctx.lineTo(d + (y1 - y0) + j, y0);
    }
    ctx.stroke();
    ctx.restore();
  }

  function circulo(radio, y, desde = 0, hasta = Math.PI * 2, n = 40) {
    const pts = [];
    for (let i = 0; i <= n; i++) { const a = desde + (i / n) * (hasta - desde); pts.push(proyectar([radio * Math.cos(a), y, radio * Math.sin(a)])); }
    return pts;
  }

  function hexPrisma(radio, y0, y1, giro, hueco, semilla) {
    const vert = (k, y) => proyectar([radio * Math.cos(giro + k * Math.PI / 3), y, radio * Math.sin(giro + k * Math.PI / 3)]);
    for (let k = 0; k < 6; k++) {
      const a = giro + (k + 0.5) * Math.PI / 3, n = [Math.cos(a), 0, Math.sin(a)];
      if (!frente(n)) continue;
      const cara = [vert(k, y0), vert(k + 1, y0), vert(k + 1, y1), vert(k, y1)];
      rellenar(cara);
      const l = luz(n);
      if (l < 0.55) rayar(cara, 1 - l / 0.55);
      trazo(cara, true, { semilla: semilla + k * 13 });
    }
    const tapa = [0, 1, 2, 3, 4, 5].map((k) => vert(k, y1));
    if (hueco) {
      const agujero = circulo(hueco, y1, 0, Math.PI * 2, 36).reverse();
      ctx.beginPath();
      [tapa, agujero].forEach((poly) => poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
      ctx.fillStyle = FONDO; ctx.fill('evenodd');
      trazo(tapa, true, { semilla: semilla + 90 });
      trazo(agujero, false, { semilla: semilla + 120, jit: 1 });
    } else { rellenar(tapa); trazo(tapa, true, { semilla: semilla + 90 }); }
  }

  // Cilindro: mitad frontal rellena + silueta + rayado del lado oscuro
  function cilindro(radio, y0, y1, semilla, conTapa) {
    if (y1 - y0 < 0.005) return;
    const a0 = yaw, a1 = yaw + Math.PI; // arco visible (normal hacia la cámara)
    const abajo = circulo(radio, y0, a0, a1, 24), arriba = circulo(radio, y1, a0, a1, 24);
    const cuerpo = abajo.concat(arriba.slice().reverse());
    rellenar(cuerpo);
    // rayado: franja del lado contrario a la luz
    const sombra = circulo(radio, y0, a0, a0 + Math.PI * 0.35, 8).concat(circulo(radio, y1, a0, a0 + Math.PI * 0.35, 8).reverse());
    rayar(sombra, 0.8);
    trazo([abajo[0], arriba[0]], false, { semilla });
    trazo([abajo[abajo.length - 1], arriba[arriba.length - 1]], false, { semilla: semilla + 5 });
    trazo(abajo, false, { semilla: semilla + 9, jit: 1 });
    if (conTapa) {
      const tapa = circulo(radio, y1, 0, Math.PI * 2, 36);
      rellenar(tapa); trazo(tapa, true, { semilla: semilla + 40, jit: 1 });
    } else trazo(arriba, false, { semilla: semilla + 20, jit: 1 });
  }

  function rosca(y0, y1, semilla) {
    if (y1 - y0 < 0.02) return;
    const n = Math.ceil(((y1 - y0) / PASO) * 30);
    let tramo = [];
    const cerrar = () => { if (tramo.length > 1) trazo(tramo, false, { color: 'rgba(125,211,252,0.85)', ancho: 1.2, jit: 0.7, semilla: semilla + tramo.length }); tramo = []; };
    for (let i = 0; i <= n; i++) {
      const y = y0 + (i / n) * (y1 - y0), a = (y / PASO) * Math.PI * 2;
      if (!frente([Math.cos(a), 0, Math.sin(a)])) { cerrar(); continue; }
      tramo.push(proyectar([R * 0.92 * Math.cos(a), y, R * 0.92 * Math.sin(a)]));
    }
    cerrar();
  }

  // Cota con flechas y texto (estilo plano)
  function cota(p1, p2, texto, sep) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1], l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l * sep, ny = dx / l * sep;
    const a = [p1[0] + nx, p1[1] + ny], b = [p2[0] + nx, p2[1] + ny];
    ctx.setLineDash([]);
    trazo([p1, a], false, { color: TINTA2, ancho: 0.8, jit: 0.4, pasadas: 1 });
    trazo([p2, b], false, { color: TINTA2, ancho: 0.8, jit: 0.4, pasadas: 1 });
    trazo([a, b], false, { color: 'rgba(125,211,252,0.9)', ancho: 1, jit: 0.5, pasadas: 1 });
    const flecha = (p, ux, uy) => { ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + ux * 8 - uy * 3.5, p[1] + uy * 8 + ux * 3.5); ctx.lineTo(p[0] + ux * 8 + uy * 3.5, p[1] + uy * 8 - ux * 3.5); ctx.closePath(); ctx.fillStyle = 'rgba(125,211,252,0.9)'; ctx.fill(); };
    flecha(a, dx / l, dy / l); flecha(b, -dx / l, -dy / l);
    ctx.save();
    ctx.translate((a[0] + b[0]) / 2 + nx * 0.5, (a[1] + b[1]) / 2 + ny * 0.5);
    let ang = Math.atan2(dy, dx); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.rotate(ang);
    ctx.fillStyle = 'rgba(186,230,253,0.95)'; ctx.font = '600 13px "Segoe Print", "Comic Sans MS", cursive';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texto, 0, 0);
    ctx.restore();
  }

  function dibujar(t) {
    cuadro = reducido ? 0 : Math.floor(t * 8);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Tuerca fija a media caña (sin animación de enroscado)
    const yN = ARA_H + (LARGO - TU_H * 0.55 - ARA_H) * 0.4;
    const giroN = 0.2;

    yaw = t * 0.35 + mx * 0.8;
    pitch = 0.42 + Math.sin(t * 0.45) * 0.22 - my * 0.3;
    const roll = Math.sin(t * 0.3) * 0.3 - 0.12;

    const desktop = W > 900;
    const zona = desktop ? null : zonaActual;
    let ox, oy, bob;
    if (zona) {
      // Celular: chico, centrado en el hueco libre que deja el texto
      escala = Math.min(zona.h / 3.1, zona.w / 1.7);
      bob = Math.sin(t * 0.8) * 2;
      ox = zona.x + zona.w / 2; oy = zona.y + zona.h / 2 + bob;
    } else {
      escala = Math.min(W * (desktop ? 0.36 : 0.8), H * 0.74) / 3.4;
      bob = Math.sin(t * 0.8) * 6;
      ox = desktop ? W * 0.75 : W * 0.5; oy = H * 0.52 + bob;
    }
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(roll);
    ctx.translate(0, LARGO * escala * 0.42);

    // Eje de construcción (raya-punto)
    ctx.setLineDash([14, 5, 2, 5]);
    ctx.beginPath(); const e0 = proyectar([0, -CAB_H - 0.45, 0]), e1 = proyectar([0, LARGO + 0.5, 0]);
    ctx.moveTo(...e0); ctx.lineTo(...e1); ctx.strokeStyle = 'rgba(56,189,248,0.5)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.setLineDash([]);

    hexPrisma(CAB_R, -CAB_H, 0, 0.3, 0, 10);
    cilindro(ARA_R, 0, ARA_H, 200, false);
    const anillo = circulo(ARA_R, ARA_H, 0, Math.PI * 2, 36), aguj = circulo(R * 1.05, ARA_H, 0, Math.PI * 2, 30).reverse();
    ctx.beginPath(); [anillo, aguj].forEach((poly) => poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
    ctx.fillStyle = FONDO; ctx.fill('evenodd');
    trazo(anillo, true, { semilla: 260, jit: 1 });

    cilindro(R * 0.9, ARA_H, yN, 300, false); rosca(ARA_H + 0.03, yN, 330);
    hexPrisma(TU_R, yN, yN + TU_H, giroN, TU_HUECO, 400);
    cilindro(R * 0.9, yN + TU_H, LARGO, 500, true); rosca(yN + TU_H, LARGO - 0.05, 530);

    // Cota fija a la izquierda del eje (no entra en el tamaño chico)
    if (!zona) {
      const a = proyectar([0, 0, 0]), b = proyectar([0, LARGO, 0]);
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, off = escala * 0.95;
      const px = dy / l * off, py = -dx / l * off;
      cota([a[0] + px, a[1] + py], [b[0] + px, b[1] + py], 'L = 60', 10);
    }
    ctx.restore();
    if (zona) return;

    // Etiqueta manuscrita con flecha hacia la tuerca
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(roll);
    ctx.translate(0, LARGO * escala * 0.42);
    const pt = proyectar([TU_R, yN + TU_H * 0.5, 0]);
    const lx = pt[0] + escala * 0.9, ly = pt[1] - escala * 0.5;
    trazo([[pt[0] + 6, pt[1]], [(pt[0] + lx) / 2, ly + 10], [lx - 6, ly]], false, { color: 'rgba(125,211,252,0.9)', ancho: 1.1, jit: 0.6, semilla: 700 });
    ctx.restore();
    const lab = rotar(lx, ly, roll);
    ctx.fillStyle = 'rgba(186,230,253,0.95)'; ctx.font = '600 15px "Segoe Print", "Comic Sans MS", cursive';
    ctx.fillText('Tuerca hex. M10', lab[0] + 6, lab[1] - 4);
    ctx.font = '500 12px "Segoe Print", "Comic Sans MS", cursive'; ctx.fillStyle = 'rgba(148,163,184,0.95)';
    ctx.fillText('acero zincado · 8.8', lab[0] + 6, lab[1] + 14);

    function rotar(x, y, r) {
      const dy0 = LARGO * escala * 0.42;
      const yy = y + dy0, cs = Math.cos(r), sn = Math.sin(r);
      return [ox + x * cs - yy * sn, oy + x * sn + yy * cs];
    }
  }

  let zonaActual = null, cuadros = 0;
  let mx = 0, my = 0, tx = 0, ty = 0;
  addEventListener('pointermove', (e) => { tx = e.clientX / innerWidth - 0.5; ty = e.clientY / innerHeight - 0.5; }, { passive: true });
  function ajustar() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = hero.clientWidth; H = hero.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
  }
  addEventListener('resize', ajustar); ajustar();

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(hero);
  const t0 = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    if (!visible) return;
    if (zonaMovil && cuadros++ % 30 === 0) zonaActual = zonaMovil();
    mx += (tx - mx) * 0.05; my += (ty - my) * 0.05;
    dibujar(reducido ? 2 : (now - t0) / 1000);
  }
  requestAnimationFrame(frame);
}
