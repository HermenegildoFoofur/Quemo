/* Quémo — servicios de red que antes hacía el servidor.
 *
 *  - Búsqueda y direcciones: Photon (datos de OpenStreetMap, sin clave y con CORS abierto).
 *  - Rutas: Valhalla público de FOSSGIS, con perfiles de bici y a pie e indicaciones en
 *    español. Se probaron OSRM y BRouter y no servían para esto.
 *
 *  Todo va desde el navegador: esta versión de Quémo no tiene servidor propio.
 */
'use strict';

window.Red = (() => {
  const PHOTON = 'https://photon.komoot.io/api/';
  const PHOTON_REVERSO = 'https://photon.komoot.io/reverse';
  const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
  const COSTING = { bici: 'bicycle', andando: 'pedestrian', coche: 'auto' };

  const cache = new Map();
  const TTL = 10 * 60 * 1000;          // 10 minutos


  const cached = (clave) => {
    const hit = cache.get(clave);
    if (!hit) return null;
    if (Date.now() - hit.ts > TTL) { cache.delete(clave); return null; }
    return hit.valor;
  };
  const guardar = (clave, valor) => {
    cache.set(clave, { ts: Date.now(), valor });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  };

  /** Junta los trozos de una dirección de Photon («calle 16, Valencia, España»). */
  const dePhoton = (f) => {
    const p = (f && f.properties) || {};
    const c = (f && f.geometry && f.geometry.coordinates) || [];
    const calle = [p.street, p.housenumber].filter(Boolean).join(' ');
    const sitio = p.name || calle || p.city || p.district || p.locality || '';
    const cola = [p.city, p.state, p.country].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
    return {
      nombre: sitio || 'Sin nombre',
      direccion: [calle && calle !== sitio ? calle : '', sitio, ...cola].filter(Boolean).join(', '),
      lat: Number(c[1]),
      lon: Number(c[0]),
      tipo: p.osm_value || p.type || '',
    };
  };

  /** Busca sitios por texto («farmacia, calle X»). Devuelve hasta 5 resultados. */
  async function geocodificar(texto, cercaDe = null) {
    const q = String(texto || '').trim();
    if (q.length < 3) return [];
    const clave = `geo:${q.toLowerCase()}:${cercaDe ? `${Number(cercaDe.lat).toFixed(2)},${Number(cercaDe.lon).toFixed(2)}` : ''}`;
    const hit = cached(clave);
    if (hit) return hit;

    // Photon (datos de OpenStreetMap, sin clave y con CORS abierto). Se sesga hacia donde está.
    const url = new URL(PHOTON);
    url.searchParams.set('q', q);
    url.searchParams.set('limit', '5');
    if (cercaDe && Number.isFinite(Number(cercaDe.lat))) {
      url.searchParams.set('lat', String(cercaDe.lat));
      url.searchParams.set('lon', String(cercaDe.lon));
    }
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`el buscador respondió ${res.status}`);
    const datos = await res.json();
    const salida = (datos.features || []).map(dePhoton).filter((s) => Number.isFinite(s.lat));
    guardar(clave, salida);
    return salida;
  }

  /** Polyline6 de Valhalla → [{lat, lon}]. */
  function decodificar(partes) {
    const salida = [];
    for (const parte of partes) {
      let i = 0; let lat = 0; let lon = 0;
      while (i < parte.length) {
        let b; let desplazamiento = 0; let resultado = 0;
        do { b = parte.charCodeAt(i++) - 63; resultado |= (b & 0x1f) << desplazamiento; desplazamiento += 5; } while (b >= 0x20);
        lat += resultado & 1 ? ~(resultado >> 1) : resultado >> 1;
        desplazamiento = 0; resultado = 0;
        do { b = parte.charCodeAt(i++) - 63; resultado |= (b & 0x1f) << desplazamiento; desplazamiento += 5; } while (b >= 0x20);
        lon += resultado & 1 ? ~(resultado >> 1) : resultado >> 1;
        salida.push({ lat: lat / 1e6, lon: lon / 1e6 });
      }
    }
    return salida;
  }

  /** Ruta entre dos puntos. modo: bici | andando | coche. */
  async function ruta({ desde, hasta, modo = 'bici' }) {
    if (!desde || !hasta) throw new Error('faltan origen o destino');
    const costing = COSTING[modo] || COSTING.bici;
    const clave = `ruta:${costing}:${Number(desde.lat).toFixed(5)},${Number(desde.lon).toFixed(5)}:`
      + `${Number(hasta.lat).toFixed(5)},${Number(hasta.lon).toFixed(5)}`;
    const hit = cached(clave);
    if (hit) return hit;

    const cuerpo = {
      locations: [
        { lat: Number(desde.lat), lon: Number(desde.lon) },
        { lat: Number(hasta.lat), lon: Number(hasta.lon) },
      ],
      costing,
      directions_options: { language: 'es-ES', units: 'kilometers' },
      costing_options: { bicycle: { use_roads: 0.2 } },
    };
    const res = await fetch(VALHALLA, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    if (!res.ok) {
      const texto = await res.text().catch(() => '');
      throw new Error(`no pude calcular la ruta (${res.status}) ${texto.slice(0, 120)}`);
    }
    const datos = await res.json();
    const viaje = datos.trip;
    if (!viaje || !viaje.legs || !viaje.legs.length) throw new Error('sin ruta hasta ese destino');

    const pasos = [];
    for (const tramo of viaje.legs) {
      for (const m of tramo.maneuvers || []) {
        if (!m.instruction) continue;
        pasos.push({
          texto: m.instruction,
          km: Math.round((Number(m.length) || 0) * 100) / 100,
          min: Math.round((Number(m.time) || 0) / 60),
          calle: (m.street_names || [])[0] || '',
        });
      }
    }
    const salida = {
      km: Math.round((Number(viaje.summary.length) || 0) * 100) / 100,
      minutos: Math.round((Number(viaje.summary.time) || 0) / 60),
      modo,
      puntos: decodificar(viaje.legs.flatMap((l) => (l.shape ? [l.shape] : []))),
      pasos,
    };
    guardar(clave, salida);
    return salida;
  }

  /** Dirección de un punto marcado en el mapa. */
  async function reversa({ lat, lon }) {
    const la = Number(lat); const lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
      throw new Error('faltan las coordenadas del punto');
    }
    const clave = `rev:${la.toFixed(5)},${lo.toFixed(5)}`;
    const hit = cached(clave);
    if (hit) return hit;

    const url = new URL(PHOTON_REVERSO);
    url.searchParams.set('lat', String(la));
    url.searchParams.set('lon', String(lo));
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`el buscador respondió ${res.status}`);
    const d = await res.json();
    const f = (d.features || [])[0];
    const s = f ? dePhoton(f) : { nombre: 'Punto en el mapa', direccion: '' };
    const salida = { nombre: s.nombre, direccion: s.direccion };
    guardar(clave, salida);
    return salida;
  }

  return { geocodificar, ruta, reversa };
})();
