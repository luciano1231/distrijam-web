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

// Buscador del catálogo público (app.js) sobre el productos.json real
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const catalogo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'productos.json'), 'utf8'));
const { coincide, agrupar, categorias } = new Function(`${app.slice(app.indexOf('const DISTRIJAM_CATEGORIAS'), app.indexOf('function distrijamEstilosMenu'))}; return { coincide: distrijamCoincide, agrupar: distrijamAgruparMenu, categorias: DISTRIJAM_CATEGORIAS };`)();
const busca = (q, frase) => catalogo.filter((p) => coincide(p, q, frase)).map((p) => p.id);

console.log('Catálogo público');
prueba('encuentra por medida, escrita de cualquier forma', () => {
  assert.deepStrictEqual(busca('tirafondo 3/8'), ['tirafondo']);
  assert.ok(busca('3/8 X 4').length > 0);
  assert.deepStrictEqual(busca('3/8x4'), busca('3/8 X 4'));
  assert.deepStrictEqual(busca('1 1/2'), busca('1.1/2'));
});
prueba('lo que no existe no trae nada', () => {
  assert.deepStrictEqual(busca('zzz'), []);
  assert.deepStrictEqual(busca('13/99'), []);
});
prueba('cada enlace del menú trae justo su grupo', () => {
  Object.keys(categorias).forEach((cat) => {
    agrupar(catalogo.filter((p) => p.category === cat), cat).forEach((g) => {
      const q = (g.href || '').match(/[?&]q=([^&]+)&f=1/);
      if (!q) return;
      const trae = catalogo.filter((p) => p.category === cat && coincide(p, decodeURIComponent(q[1]), true)).map((p) => p.id);
      assert.deepStrictEqual(trae.sort(), g.items.map((p) => p.id).sort(), g.label);
    });
  });
});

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
