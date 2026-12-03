// Piezas en estilo "sketch" (trazo a mano / plano técnico) para Three.js.
// Cada pieza = relleno oscuro (tapa las líneas ocultas) + aristas en tinta + un segundo trazo celeste
// que "tiembla" (boil) como en la animación dibujada a mano.
import * as THREE from 'three';

export const TINTA = 0xe2e8f0;
export const ACENTO = 0x38bdf8;

export function crearSketch(geo, { relleno = 0x0f1a30 } = {}) {
  const matRelleno = new THREE.MeshBasicMaterial({
    color: relleno, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const matTinta = new THREE.LineBasicMaterial({ color: TINTA, transparent: true, opacity: 0.95 });
  const matAcento = new THREE.LineBasicMaterial({ color: ACENTO, transparent: true, opacity: 0.5 });
  const matRosca = new THREE.LineBasicMaterial({ color: ACENTO, transparent: true, opacity: 0.9 });

  const cacheAristas = new Map();
  const aristas = (g) => {
    if (!cacheAristas.has(g)) cacheAristas.set(g, new THREE.EdgesGeometry(g, 25));
    return cacheAristas.get(g);
  };

  const trazosTemblorosos = []; // segundos trazos que se mueven un poquito cada ~120 ms

  function pieza(g) {
    const grupo = new THREE.Group();
    grupo.add(new THREE.Mesh(g, matRelleno));
    grupo.add(new THREE.LineSegments(aristas(g), matTinta));
    const doble = new THREE.LineSegments(aristas(g), matAcento);
    grupo.add(doble);
    trazosTemblorosos.push(doble);
    return grupo;
  }

  // Hélice de la rosca como línea (su mitad trasera queda tapada por el relleno de la caña)
  const ptsRosca = [];
  const y0 = geo.radio * 0.3, y1 = geo.largo - geo.radio * 0.15;
  const pasos = Math.ceil(((y1 - y0) / geo.paso) * 40);
  for (let i = 0; i <= pasos; i++) {
    const y = y0 + (i / pasos) * (y1 - y0), a = (y / geo.paso) * Math.PI * 2;
    ptsRosca.push(new THREE.Vector3(geo.radio * 0.93 * Math.cos(a), y, geo.radio * 0.93 * Math.sin(a)));
  }
  const geoRosca = new THREE.BufferGeometry().setFromPoints(ptsRosca);

  // Siluetas de cilindros (caña y arandela): dos líneas verticales que siempre miran a la cámara
  function siluetas(radios) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(radios.length * 4 * 3), 3));
    const linea = new THREE.LineSegments(geom, matTinta);
    linea.frustumCulled = false;
    const v = new THREE.Vector3();
    linea.userData.actualizar = (camara) => {
      linea.updateWorldMatrix(true, false);
      v.copy(camara.position);
      linea.worldToLocal(v);
      const l = Math.hypot(v.x, v.z) || 1, px = -v.z / l, pz = v.x / l;
      const pos = geom.attributes.position.array;
      let i = 0;
      for (const [r, ya, yb] of radios) {
        for (const s of [1, -1]) {
          pos.set([px * r * s, ya, pz * r * s, px * r * s, yb, pz * r * s], i); i += 6;
        }
      }
      geom.attributes.position.needsUpdate = true;
    };
    return linea;
  }

  function conjunto() {
    const g = new THREE.Group();
    const cabeza = pieza(geo.cabeza); cabeza.position.y = -geo.altoCabeza;
    const cana = pieza(geo.cana);
    const arandela = pieza(geo.arandela);
    const tuerca = pieza(geo.tuerca);
    const rosca = new THREE.Line(geoRosca, matRosca);
    const sil = siluetas([[geo.radio * 0.9, 0, geo.largo], [geo.radio * 2.3, 0, geo.altoArandela]]);
    // eje de construcción punteado
    const eje = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -geo.altoCabeza - 0.5, 0), new THREE.Vector3(0, geo.largo + 0.6, 0)]),
      new THREE.LineDashedMaterial({ color: ACENTO, dashSize: 0.12, gapSize: 0.06, transparent: true, opacity: 0.55 })
    );
    eje.computeLineDistances();
    g.add(cabeza, cana, arandela, rosca, tuerca, sil, eje);

    const yApretada = geo.altoArandela, ySuelta = geo.largo - geo.altoTuerca * 0.55;
    const enroscar = (k) => {
      const y = ySuelta + (yApretada - ySuelta) * k;
      tuerca.position.y = y;
      tuerca.rotation.y = -(y / geo.paso) * Math.PI * 2;
    };
    enroscar(0);
    return { grupo: g, tuerca, enroscar, siluetas: sil };
  }

  // Temblor del trazo: llamar en cada frame con el tiempo en segundos
  let ultimo = -1;
  function temblar(t, fuerza = 0.018) {
    const cuadro = Math.floor(t * 8); // 8 "dibujos" por segundo
    if (cuadro === ultimo) return;
    ultimo = cuadro;
    for (const l of trazosTemblorosos) {
      l.position.set((Math.random() - 0.5) * fuerza, (Math.random() - 0.5) * fuerza, (Math.random() - 0.5) * fuerza);
      l.rotation.set((Math.random() - 0.5) * 0.03, (Math.random() - 0.5) * 0.03, (Math.random() - 0.5) * 0.03);
      l.scale.setScalar(1 + Math.random() * 0.02);
    }
  }

  return {
    conjunto,
    tuerca: () => pieza(geo.tuerca),
    arandela: () => pieza(geo.arandela),
    temblar,
  };
}
