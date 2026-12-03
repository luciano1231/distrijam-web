// Hero 3D cinemático: bulón con tuerca y arandela, cámara que recorre ángulos (Three.js)
// Uso: import iniciar from './fx-cine.js'; iniciar(document.querySelector('canvas'));
// El canvas debe estar dentro del contenedor (hero) que define su tamaño.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { geometrias, materiales, crearConjunto, tuercaSuelta, suave } from './piezas3d.js';

export default function iniciar(canvas) {
  const hero = canvas.parentElement;
  const reducido = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  // Luces: llave blanca + contraluz celeste de la paleta
  const llave = new THREE.DirectionalLight(0xffffff, 1.6); llave.position.set(3, 5, 4); scene.add(llave);
  const rim = new THREE.DirectionalLight(0x38bdf8, 2.2); rim.position.set(-4, 2, -3); scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.6));
  const relleno = new THREE.DirectionalLight(0x1d4ed8, 0.8); relleno.position.set(-2, -3, 3); scene.add(relleno);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);

  const geo = geometrias({ radio: 0.3, largo: 2.6 });
  const mat = materiales();
  const conj = crearConjunto(geo, mat);

  // Pivote centrado en el conjunto para girarlo sobre sí mismo
  const pivote = new THREE.Group();
  conj.grupo.position.y = -geo.largo / 2 + 0.1;
  pivote.add(conj.grupo);
  scene.add(pivote);

  // Tuercas satélite que orbitan y giran (profundidad)
  const satelites = [];
  for (let i = 0; i < 3; i++) {
    const t = tuercaSuelta(geo, mat);
    const s = 0.45 + i * 0.12;
    t.scale.setScalar(s);
    t.userData = { r: 1.25 + i * 0.2, v: 0.18 + i * 0.07, fase: i * 2.1, y: -0.8 + i * 0.8 };
    scene.add(t); satelites.push(t);
  }

  // Puntos de vista que la cámara va recorriendo
  const vistas = [
    { az: 0.6, el: 0.35, d: 9.6, roll: 0.0 },
    { az: 2.2, el: 0.85, d: 9.0, roll: 0.15 },   // desde arriba
    { az: 3.6, el: -0.25, d: 9.4, roll: -0.12 }, // desde abajo: cabeza hexagonal
    { az: 5.0, el: 0.15, d: 7.8, roll: 0.25 },   // primer plano lateral de la rosca
  ];
  const DUR_VISTA = 5.5;

  // Tuerca fija a media caña (sin animación de enroscado)
  conj.enroscar(0.6);

  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  addEventListener('pointermove', (e) => {
    mouse.x = e.clientX / innerWidth - 0.5;
    mouse.y = e.clientY / innerHeight - 0.5;
  }, { passive: true });

  function ajustar() {
    const w = hero.clientWidth, h = hero.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Desplaza el encuadre: la pieza queda a la derecha del texto en escritorio
    const corrimiento = w > 900 ? -w * 0.27 : 0;
    camera.setViewOffset(w, h, corrimiento, 0, w, h);
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', ajustar);
  ajustar();

  const lerp = (a, b, k) => a + (b - a) * k;
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(hero);

  const reloj = new THREE.Clock();
  function frame() {
    requestAnimationFrame(frame);
    if (!visible) return;
    const t = reducido ? 2 : reloj.getElapsedTime();

    // Cámara: interpola entre vistas con transición suave
    const n = t / DUR_VISTA, i = Math.floor(n) % vistas.length;
    const a = vistas[i], b = vistas[(i + 1) % vistas.length];
    const k = suave(Math.min(1, (n % 1) / 0.55)); // 55% transición, 45% quieta
    let az = lerp(a.az, b.az + (b.az < a.az ? Math.PI * 2 : 0), k);
    const el = lerp(a.el, b.el, k), d = lerp(a.d, b.d, k), roll = lerp(a.roll, b.roll, k);

    mouse.sx += (mouse.x - mouse.sx) * 0.05;
    mouse.sy += (mouse.y - mouse.sy) * 0.05;
    az += mouse.sx * 0.9;
    const elev = el - mouse.sy * 0.5;

    camera.position.set(Math.cos(az) * Math.cos(elev) * d, Math.sin(elev) * d, Math.sin(az) * Math.cos(elev) * d);
    camera.up.set(Math.sin(roll), Math.cos(roll), 0);
    camera.lookAt(0, 0, 0);

    // Leve balanceo del conjunto
    pivote.rotation.z = Math.sin(t * 0.5) * 0.12;
    pivote.position.y = Math.sin(t * 0.8) * 0.06;

    satelites.forEach((s) => {
      const u = s.userData, ang = t * u.v + u.fase;
      s.position.set(Math.cos(ang) * u.r, u.y + Math.sin(t * 0.6 + u.fase) * 0.25, Math.sin(ang) * u.r);
      s.rotation.set(t * 0.7 + u.fase, t * 1.1, t * 0.4);
    });

    renderer.render(scene, camera);
  }
  frame();
}
