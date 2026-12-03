// Hero sketch flotante: piezas dibujadas a mano que suben y giran por el fondo (Three.js)
// Uso: import iniciar from './fx-sketch.js'; iniciar(document.querySelector('canvas'));
// El canvas debe estar dentro del contenedor (hero) que define su tamaño.
import * as THREE from 'three';
import { geometrias } from './piezas3d.js';
import { crearSketch } from './sketch3d.js';

export default function iniciar(canvas) {
  const hero = canvas.parentElement;
  const reducido = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0f172a, 8, 24); // los trazos lejanos se apagan

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 60);
  camera.position.set(0, 0, 10);

  const geo = geometrias({ radio: 0.3, largo: 2.4 });
  const sk = crearSketch(geo);

  const piezas = [];
  const N = innerWidth < 700 ? 12 : 22;
  const rand = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < N; i++) {
    const tipo = i % 3; // 0 conjunto, 1 tuerca, 2 arandela
    let obj, conj = null;
    if (tipo === 0) { conj = sk.conjunto(); obj = new THREE.Group(); conj.grupo.position.y = -geo.largo / 2; obj.add(conj.grupo); }
    else obj = tipo === 1 ? sk.tuerca() : sk.arandela();
    obj.position.set(rand(-9, 9), rand(-6, 6), rand(-12, 2));
    obj.scale.setScalar(tipo === 0 ? rand(0.7, 1.1) : rand(0.9, 1.6));
    obj.userData = {
      conj,
      vy: rand(0.12, 0.35),
      giro: new THREE.Vector3(rand(-0.4, 0.4), rand(-0.5, 0.5), rand(-0.3, 0.3)),
      fase: rand(0, 10),
    };
    obj.rotation.set(rand(0, 6), rand(0, 6), rand(0, 6));
    if (conj) conj.enroscar(rand(0.3, 0.9)); // tuerca fija, cada una a distinta altura
    scene.add(obj); piezas.push(obj);
  }

  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  addEventListener('pointermove', (e) => { mouse.x = e.clientX / innerWidth - 0.5; mouse.y = e.clientY / innerHeight - 0.5; }, { passive: true });
  let scrollV = 0, ultimoScroll = scrollY;
  addEventListener('scroll', () => { scrollV += (scrollY - ultimoScroll) * 0.01; ultimoScroll = scrollY; }, { passive: true });

  function ajustar() {
    const w = hero.clientWidth, h = hero.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  addEventListener('resize', ajustar); ajustar();

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(hero);

  const reloj = new THREE.Clock();
  function frame() {
    requestAnimationFrame(frame);
    if (!visible) return;
    const dt = reducido ? 0 : Math.min(reloj.getDelta(), 0.05);
    const t = reloj.elapsedTime;
    scrollV *= 0.92;

    piezas.forEach((p) => {
      const u = p.userData;
      p.position.y += (u.vy + scrollV) * dt;
      if (p.position.y > 7.5) { p.position.y = -7.5; p.position.x = rand(-9, 9); }
      if (p.position.y < -7.5) p.position.y = 7.5;
      p.rotation.x += u.giro.x * dt; p.rotation.y += u.giro.y * dt; p.rotation.z += u.giro.z * dt;
    });

    mouse.sx += (mouse.x - mouse.sx) * 0.04; mouse.sy += (mouse.y - mouse.sy) * 0.04;
    camera.position.x = mouse.sx * 2.2; camera.position.y = -mouse.sy * 1.4;
    camera.lookAt(0, 0, -4);

    piezas.forEach((p) => p.userData.conj && p.userData.conj.siluetas.userData.actualizar(camera));
    if (!reducido) sk.temblar(t);
    renderer.render(scene, camera);
  }
  frame();
}
