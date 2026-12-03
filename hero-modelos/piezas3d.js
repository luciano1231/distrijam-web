// Piezas 3D compartidas (Three.js): bulón con rosca, tuerca hexagonal y arandela.
// Eje de cada pieza = Y. La cabeza del bulón queda debajo de y = 0 y la caña sube hasta y = largo.
import * as THREE from 'three';

export const PASO = 0.12; // paso de rosca (unidades de escena)

export function materiales() {
  return {
    bulon: new THREE.MeshStandardMaterial({ color: 0xb4bfcc, metalness: 0.9, roughness: 0.36 }),
    rosca: new THREE.MeshStandardMaterial({ color: 0xc8d1dd, metalness: 1, roughness: 0.25 }),
    tuerca: new THREE.MeshStandardMaterial({ color: 0xd9e0e9, metalness: 0.9, roughness: 0.3 }),
    arandela: new THREE.MeshStandardMaterial({ color: 0x9fb2c9, metalness: 1, roughness: 0.38 }),
    acento: new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.6, roughness: 0.35, emissive: 0x0b3a66, emissiveIntensity: 0.6 }),
  };
}

function hexagono(R) {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    i ? s.lineTo(R * Math.cos(a), R * Math.sin(a)) : s.moveTo(R * Math.cos(a), R * Math.sin(a));
  }
  s.closePath();
  return s;
}

function circulo(R) {
  const s = new THREE.Shape();
  s.absarc(0, 0, R, 0, Math.PI * 2, false);
  return s;
}

// Extruye una forma a lo largo de +Y entre 0 y alto, con bisel suave.
function extruir(shape, alto, bisel, agujero) {
  if (agujero) {
    const p = new THREE.Path();
    p.absarc(0, 0, agujero, 0, Math.PI * 2, true);
    shape.holes.push(p);
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(alto - 2 * bisel, 0.001),
    bevelEnabled: bisel > 0,
    bevelThickness: bisel,
    bevelSize: bisel,
    bevelSegments: 3,
    curveSegments: 48,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, bisel, 0);
  geo.computeVertexNormals();
  return geo;
}

class Helice extends THREE.Curve {
  constructor(radio, desde, hasta, paso) {
    super();
    Object.assign(this, { radio, desde, hasta, paso });
  }
  getPoint(t, out = new THREE.Vector3()) {
    const y = this.desde + t * (this.hasta - this.desde);
    const a = (y / this.paso) * Math.PI * 2;
    return out.set(this.radio * Math.cos(a), y, this.radio * Math.sin(a));
  }
}

// Geometrías reutilizables (crear una vez y compartir entre muchas piezas)
export function geometrias({ radio = 0.3, largo = 2.6, paso = PASO } = {}) {
  const vueltas = largo / paso;
  return {
    radio, largo, paso,
    altoCabeza: radio * 1.25,
    altoTuerca: radio * 1.7,
    altoArandela: radio * 0.28,
    cabeza: extruir(hexagono(radio * 1.75), radio * 1.25, radio * 0.12),
    cana: new THREE.CylinderGeometry(radio * 0.9, radio * 0.9, largo, 48, 1, false).translate(0, largo / 2, 0),
    punta: new THREE.CylinderGeometry(radio * 0.62, radio * 0.9, radio * 0.25, 48).translate(0, largo + radio * 0.125, 0),
    rosca: new THREE.TubeGeometry(
      new Helice(radio * 0.9, radio * 0.3, largo - radio * 0.15, paso),
      Math.ceil(vueltas * 28), radio * 0.11, 8, false
    ),
    tuerca: extruir(hexagono(radio * 1.8), radio * 1.7, radio * 0.12, radio * 1.02),
    arandela: extruir(circulo(radio * 2.3), radio * 0.28, radio * 0.06, radio * 1.05),
  };
}

// Conjunto bulón + arandela + tuerca. Devuelve el grupo y una función para fijar el enroscado (0 = suelta arriba, 1 = apretada).
export function crearConjunto(geo, mat) {
  const g = new THREE.Group();
  const cabeza = new THREE.Mesh(geo.cabeza, mat.bulon);
  cabeza.position.y = -geo.altoCabeza;
  const cana = new THREE.Mesh(geo.cana, mat.bulon);
  const punta = new THREE.Mesh(geo.punta, mat.bulon);
  const rosca = new THREE.Mesh(geo.rosca, mat.rosca);
  const arandela = new THREE.Mesh(geo.arandela, mat.arandela);
  const tuerca = new THREE.Mesh(geo.tuerca, mat.tuerca);
  g.add(cabeza, cana, punta, rosca, arandela, tuerca);

  const yApretada = geo.altoArandela;
  const ySuelta = geo.largo - geo.altoTuerca * 0.55;

  function enroscar(k) {
    const y = ySuelta + (yApretada - ySuelta) * k;
    tuerca.position.y = y;
    // giro consistente con el paso: avanzar un paso = una vuelta completa
    tuerca.rotation.y = -(y / geo.paso) * Math.PI * 2;
  }
  enroscar(0);
  return { grupo: g, tuerca, arandela, enroscar, yApretada, ySuelta };
}

export function tuercaSuelta(geo, mat) {
  return new THREE.Mesh(geo.tuerca, mat.tuerca);
}

export function arandelaSuelta(geo, mat) {
  return new THREE.Mesh(geo.arandela, mat.arandela);
}

export const suave = (t) => t * t * (3 - 2 * t);
export const suave5 = (t) => t * t * t * (t * (t * 6 - 15) + 10);
