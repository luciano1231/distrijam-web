// Buscador del ERP (como en el sistema anterior) y lectura de cantidades fraccionadas.
// Toma las funciones tal cual están en erp.js, sin navegador.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'erp.js'), 'utf8');
const desde = src.indexOf('  const normTxt = ');
const hasta = src.indexOf('  /* ─────────────── Vendedores');
if (desde < 0 || hasta < 0) throw new Error('No se encontraron las funciones del buscador en erp.js');
const { coincideBusqueda, leerCant, fmtCant } = new Function(`${src.slice(desde, hasta)}; return { coincideBusqueda, leerCant, fmtCant };`)();

let ok = 0;
let mal = 0;
function prueba(nombre, fn) {
  try { fn(); ok++; console.log('  ✓', nombre); } catch (e) { mal++; console.log('  ✗', nombre, '\n    ', e.message); }
}

const bulonM8 = ['BUL-M8X40', 'Bulón cabeza hexagonal', 'M8 x 40', 'Caja x 100'];
const bulonM10 = ['BUL-M10X50', 'Bulón cabeza hexagonal', 'M10 x 50', 'Caja x 50'];
const tornillo = ['TOR-8X1', 'Tornillo autoperforante M8', '8 x 1"', ''];

console.log('Buscador');
prueba('sin texto coincide con todo', () => assert.ok(coincideBusqueda(bulonM8, '  ')));
prueba('palabras sueltas en cualquier orden y sin tildes', () => {
  assert.ok(coincideBusqueda(bulonM8, 'm8 bulon'));
  assert.ok(!coincideBusqueda(bulonM10, 'bulon m8'));
});
prueba('%M8 busca en cualquier parte', () => {
  assert.ok(coincideBusqueda(bulonM8, '%M8'));
  assert.ok(coincideBusqueda(tornillo, '%m8'));
  assert.ok(!coincideBusqueda(bulonM10, '%m8'));
});
prueba('sin % al principio, empieza con lo escrito', () => {
  assert.ok(coincideBusqueda(bulonM8, 'bul%hex'));
  assert.ok(!coincideBusqueda(tornillo, 'bul%'));
  assert.ok(coincideBusqueda(tornillo, 'tor%auto'));
});
prueba('los caracteres especiales no rompen la búsqueda', () => {
  assert.ok(!coincideBusqueda(bulonM8, '%(m8'));
  assert.ok(coincideBusqueda(['A+B (x)'], '%+b (x'));
});
prueba('campos vacíos o nulos', () => assert.ok(!coincideBusqueda([null, undefined, ''], 'x')));

console.log('Cantidades');
prueba('acepta coma y punto', () => {
  assert.strictEqual(leerCant('0,5'), 0.5);
  assert.strictEqual(leerCant('2.25'), 2.25);
  assert.strictEqual(leerCant(3), 3);
});
prueba('redondea a 3 decimales', () => assert.strictEqual(leerCant('1,23456'), 1.235));
prueba('cero, negativos y texto no valen', () => {
  assert.strictEqual(leerCant('0'), 0);
  assert.strictEqual(leerCant('-1'), 0);
  assert.strictEqual(leerCant('abc'), 0);
  assert.strictEqual(leerCant(''), 0);
});
prueba('se muestra con coma', () => assert.strictEqual(fmtCant(0.5), '0,5'));

console.log(`\nBuscador: ${ok}/${ok + mal} OK`);
process.exit(mal ? 1 : 0);
