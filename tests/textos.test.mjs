/* El resumen de un recorrido en el historial. Lo que se prueba aquí es la regla que falló:
   la asistencia solo se nombra en la bici eléctrica. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = {};
new Function('window', readFileSync(new URL('../textos.js', import.meta.url), 'utf8'))
  .call(globalThis.window, globalThis.window);
const { resumenRecorrido } = globalThis.window.Textos;

const ICONOS = { andando: '🚶', bici: '🚲', electrica: '🚲', montana: '🚵' };

test('andando no tiene asistencia, aunque el registro traiga una', () => {
  const r = { modo: 'andando', asistencia: 'media', minutos: 42, kcal: 210, velocidadMedia: 4.2, puntos: [1, 2, 3] };
  const texto = resumenRecorrido(r, ICONOS);
  assert.equal(texto, '🚶 andando · 42 min · 210 kcal · media 4,2 km/h · 3 puntos');
  assert.ok(!texto.includes('asistencia'));
});

test('bici normal tampoco', () => {
  const texto = resumenRecorrido({ modo: 'bici', asistencia: 'media', minutos: 30, kcal: 300, velocidadMedia: 18, puntos: [] }, ICONOS);
  assert.ok(!texto.includes('asistencia'));
  assert.ok(texto.includes('bici ·'));
});

test('la eléctrica sí la nombra', () => {
  const texto = resumenRecorrido({ modo: 'electrica', asistencia: 'alta', minutos: 20, kcal: 150, velocidadMedia: 22, puntos: [] }, ICONOS);
  assert.ok(texto.includes('bici eléctrica (asistencia alta)'));
});

test('eléctrica sin nivel guardado no inventa una', () => {
  const texto = resumenRecorrido({ modo: 'electrica', asistencia: '', minutos: 20, kcal: 150, velocidadMedia: 22, puntos: [] }, ICONOS);
  assert.ok(texto.includes('bici eléctrica ·'));
  assert.ok(!texto.includes('asistencia'));
});

test('un modo desconocido no rompe el resumen', () => {
  const texto = resumenRecorrido({ modo: 'patinete', minutos: 5, kcal: 10, velocidadMedia: 12 }, ICONOS);
  assert.ok(texto.includes('patinete'));
  assert.ok(texto.includes('0 puntos'));
});
