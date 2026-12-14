/* Pruebas del almacén: varios remoteStorage en el mismo móvil y caché de los recorridos.
   Se ejecutan con `npm test` (node --test). No tocan la red: la biblioteca y el almacén se
   sustituyen por dobles. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FUENTE = readFileSync(new URL('../almacen.js', import.meta.url), 'utf8');

/** Prepara un window con localStorage de mentira y el almacén cargado. */
function montar({ conCache = true } = {}) {
  const datos = new Map();
  const mem = {
    getItem: (k) => (datos.has(k) ? datos.get(k) : null),
    setItem: (k, v) => datos.set(k, String(v)),
    removeItem: (k) => datos.delete(k),
    key: (i) => [...datos.keys()][i] ?? null,
    get length() { return datos.size; },
  };
  const win = {};
  globalThis.window = win;
  globalThis.localStorage = mem;
  globalThis.sessionStorage = mem;
  globalThis.location = { href: 'https://ejemplo.test/Quemo/', origin: 'https://ejemplo.test', pathname: '/Quemo/' };
  globalThis.history = { replaceState() {} };
  globalThis.RemoteStorage = function () {
    return { access: { claim() {} }, caching: { enable() {} }, on() {}, scope: () => ({}), connected: false, remote: { configure() {} } };
  };
  if (conCache) {
    const guardado = new Map();
    globalThis.window.Cache = {
      leer: async (k) => guardado.get(k) || null,
      guardar: async (k, cuerpo, etag) => { guardado.set(k, { cuerpo, etag }); },
      borrarCuenta: async () => {},
    };
    win.Cache = globalThis.window.Cache;
  }
  new Function('window', 'localStorage', 'sessionStorage', 'location', 'history', 'RemoteStorage', FUENTE)
    .call(win, win, mem, mem, globalThis.location, globalThis.history, globalThis.RemoteStorage);
  return { Almacen: win.Almacen, mem, datos };
}

test('varios almacenes: guardar, cambiar y olvidar', () => {
  const { Almacen, mem } = montar();
  const C = Almacen.cuentas;

  // cuenta A con su permiso
  mem.setItem('quemo.remoto.direccion', 'ana@uno.test');
  mem.setItem('quemo.remoto.almacen', 'https://uno.test/storage/ana');
  mem.setItem('quemo.remoto.token', 'token-A');
  C.sellar('ana@uno.test');

  // cuenta B
  mem.setItem('quemo.remoto.direccion', 'bea@dos.test');
  mem.setItem('quemo.remoto.almacen', 'https://dos.test/storage/bea');
  mem.setItem('quemo.remoto.token', 'token-B');
  C.sellar('bea@dos.test');

  assert.equal(C.lista().length, 2, 'quedan dos almacenes guardados');
  assert.equal(C.lista().find((x) => x.dir === 'ana@uno.test').etiqueta, 'ana');

  // cambiar a A devuelve sus claves
  C.cambiar('ana@uno.test');
  assert.equal(mem.getItem('quemo.remoto.token'), 'token-A');
  assert.equal(mem.getItem('quemo.remoto.almacen'), 'https://uno.test/storage/ana');
  assert.equal(C.activa(), 'ana@uno.test');

  // olvidar B no toca a A
  C.olvidar('bea@dos.test');
  assert.equal(C.lista().length, 1);
  assert.equal(C.activa(), 'ana@uno.test');

  // olvidar la activa deja el móvil sin permiso, y la lista vacía
  C.olvidar('ana@uno.test');
  assert.equal(C.lista().length, 0);
  assert.equal(mem.getItem('quemo.remoto.token'), null);
});

test('cambiar a un almacén sin permiso guardado avisa en vez de romperse', () => {
  const { Almacen, mem } = montar();
  mem.setItem('quemo.cuenta.nadie@x.test', JSON.stringify({ href: 'https://x.test/storage/nadie' }));
  assert.throws(() => Almacen.cuentas.cambiar('nadie@x.test'), /permiso guardado/);
});

test('los recorridos salen de la caché y solo se descarga lo nuevo', async () => {
  const { Almacen, mem } = montar();
  mem.setItem('quemo.remoto.direccion', 'ana@uno.test');

  // el listado trae dos fichas, con su ETag
  const fichas = {
    'a.json': { ETag: '"e1"' },
    'b.json': { ETag: '"e2"' },
  };
  let descargas = 0;
  Almacen.remoto.scope = {
    getListing: async () => fichas,
    getFile: async (ruta) => {
      descargas += 1;
      return { data: JSON.stringify({ id: ruta.split('/')[1].replace('.json', ''), inicio: '2026-12-01T10:00:00Z', fecha: '2026-12-01' }) };
    },
  };

  // 'a' ya está en la caché con la misma ETag: no debe pedirse (con datos de verdad)
  await window.Cache.guardar('ana@uno.test|actividades/a.json',
    { id: 'a', inicio: '2026-12-01T10:00:00Z', fecha: '2026-12-01', km: 12.5, minutos: 40 }, '"e1"');

  const lista = await Almacen.actividades();
  assert.equal(lista.length, 2, 'salen los dos recorridos');
  assert.equal(descargas, 1, 'solo se descargó el que no estaba en la caché');
  assert.deepEqual(lista.map((a) => a.id).sort(), ['a', 'b']);
  assert.ok(!lista.some((a) => 'puntos' in a), 'las cabeceras no arrastran los puntos');
});


test('una copia local vacía no se sirve: se vuelve a pedir al almacén', async () => {
  const { Almacen, mem } = montar();
  mem.setItem('quemo.remoto.direccion', 'ana@uno.test');
  Almacen.remoto.scope = {
    getListing: async () => ({ 'a.json': { ETag: '"e1"' } }),
    getFile: async () => ({ data: JSON.stringify({ id: 'a', inicio: '2026-12-01T10:00:00Z', km: 9.9, minutos: 30 }) }),
  };
  // lo que quedó guardado en su día: un documento sin nada
  await window.Cache.guardar('ana@uno.test|actividades/a.json', {}, '"e1"');

  const lista = await Almacen.actividades();
  assert.equal(lista.length, 1);
  assert.equal(lista[0].km, 9.9, 'el dato bueno viene del almacén, no de la copia vacía');
});
