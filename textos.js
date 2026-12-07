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
    convencional: 'bici',        // así lo llama la burbuja del móvil
    montana: 'bici de montaña',
    electrica: 'bici eléctrica',
    carrera: 'carrera',
  };

  const ICONO = {
    andando: '🚶',
    bici: '🚲',
    convencional: '🚲',          // la burbuja manda «convencional» y antes salía 🏃
    montana: '🚵',
    electrica: '🚲',
    carrera: '🏃',
  };

  const iconoDe = (modo) => ICONO[String(modo || '')] || '🏃';

  /**
   * Fecha y hora de un recorrido, venga de donde venga: la web guarda `fecha` y `hora`, y la
   * burbuja solo `inicio` (ISO completo). Sin esto, en el historial salía «undefined».
   */
  function fechaHoraDe(a) {
    const crudo = String((a && (a.fecha || a.inicio)) || '');
    const fecha = /^\d{4}-\d{2}-\d{2}/.test(crudo) ? crudo.slice(0, 10) : '';
    let hora = String((a && a.hora) || '');
    if (!hora) {
      const m = /T(\d{2}:\d{2})/.exec(crudo);
      if (m) hora = m[1];
    }
    return { fecha, hora };
  }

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
    return `${iconos[modo] || iconoDe(modo)} ${nombre}${asistencia} · `
      + `${minutos} min · ${kcal} kcal · `
      + `media ${num(r && r.velocidadMedia)} km/h · ${puntos} puntos`;
  }

  return { MODO, ICONO, iconoDe, fechaHoraDe, resumenRecorrido };
})();
