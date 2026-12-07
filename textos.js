/* Quémo — textos de la app, en un sitio que se puede probar sin navegador.
 *
 * Regla que esto protege: la asistencia solo existe en la bici eléctrica. Andando o en bici
 * normal no hay «asistencia media»: si se muestra, el historial miente.
 */
'use strict';

window.Textos = (() => {
  const MODO = {
    andando: 'andando',
    bici: 'bici',
    montana: 'bici de montaña',
    electrica: 'bici eléctrica',
    carrera: 'carrera',
  };

  /** «🚶 andando · 42 min · 210 kcal · media 4,2 km/h · 320 puntos». */
  function resumenRecorrido(r, iconos = {}) {
    const modo = String((r && r.modo) || '');
    const nombre = MODO[modo] || modo || 'recorrido';
    // la asistencia es SOLO de la bici eléctrica
    const asistencia = modo === 'electrica' && r && r.asistencia
      ? ` (asistencia ${r.asistencia})`
      : '';
    const num = (x, dec = 1) => Number(x || 0).toFixed(dec).replace('.', ',');
    const minutos = Math.round(Number(r && r.minutos) || 0);
    const kcal = Math.round(Number(r && r.kcal) || 0);
    const puntos = ((r && r.puntos) || []).length;
    return `${iconos[modo] || '🏃'} ${nombre}${asistencia} · `
      + `${minutos} min · ${kcal} kcal · `
      + `media ${num(r && r.velocidadMedia)} km/h · ${puntos} puntos`;
  }

  return { MODO, resumenRecorrido };
})();
