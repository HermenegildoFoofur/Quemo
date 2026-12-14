/* Quémo — app Vue 3: GPS, km, velocidad y kcal, con los recorridos en TU remoteStorage.
   No hay servidor: los datos viajan a tu almacén y la búsqueda y las rutas se piden a los
   servicios públicos de OpenStreetMap (ver red.js). */
'use strict';

const { createApp, reactive, ref, computed, onMounted, nextTick } = Vue;

const CLAVE_EN_CURSO = 'quemo.enCurso';
// identificador de esta pestaña: distingue una app viva de una copia antigua (abrir dos veces
// la app no puede tirar el recorrido de la que está grabando)
window.__quemoId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const UMBRAL_CARRERA = 7.5;   // km/h: por encima, el modo «andar» cuenta como carrera

/* ------------------------------------------------------------------ API
   Antes esto hablaba con el servidor de casa. Ahora no hay servidor: búsqueda y rutas van a
   los servicios públicos, y los datos de la persona a su remoteStorage. */
const API = {
  /** Se mantiene la misma forma de llamada para no tocar el resto de la app. */
  async pedir(ruta, opciones = {}) {
    const [camino, consulta] = String(ruta).split('?');
    const params = new URLSearchParams(consulta || '');
    if (camino === '/api/buscar') {
      const c = { lat: Number(params.get('lat')), lon: Number(params.get('lon')) };
      const sitios = await window.Red.geocodificar(params.get('q') || '', Number.isFinite(c.lat) ? c : null);
      return { ok: true, sitios };
    }
    if (camino === '/api/ruta') {
      const cuerpo = JSON.parse(opciones.body || '{}');
      return { ok: true, ruta: await window.Red.ruta(cuerpo) };
    }
    if (camino === '/api/reves') {
      return { ok: true, sitio: await window.Red.reversa({ lat: params.get('lat'), lon: params.get('lon') }) };
    }
    throw new Error('esta versión de Quémo no tiene servidor');
  },
};

/* Dónde viven los datos del usuario: Mongo de casa o el remoteStorage de cada cual.
   `almacen.js` lo decide; si por lo que sea no está, se sigue con la API de siempre, que es
   lo que hacía esta app antes. Las rutas y la búsqueda NO pasan por aquí: son servicios. */
const almacenEstado = reactive({
  nombre: 'remoto',
  tipo: localStorage.getItem('quemo.remoto.tipo') || 'remotestorage',
  direccion: '',
  nota: '',
  necesitaCopia: false,  // queda algo en Mongo que no esté en el remote
  progreso: '',          // «copiando 12 de 40…»
  puedeTraer: false,     // hay más en el Servidor de Quémo que en el remote
  cuenta: '',            // «En el Servidor de Quémo: 70 · en tu remoteStorage: 63»
  enServidor: 0,
  enRemoto: 0,
});
const ALM = window.Almacen;   // lo pone almacen.js (remoteStorage)


/* Se arranca el almacén elegido: el Mongo de casa o el remoteStorage de cada cual. Si no hay
   nada elegido, se sigue con Mongo, que es como funcionaba esta app siempre. */
try { ALM.iniciar(); } catch (_) { /* sin almacén: Mongo */ }

/* ------------------------------------------------------------ utilidades */
const num = (x, dec = 1) => Number(x || 0).toFixed(dec).replace('.', ',');
const kms = (x) => num(x, 2);
const tiempo = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const dos = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${dos(m)}:${dos(s)}` : `${m}:${dos(s)}`;
};

/* ------------------------------------------- modelo MET (igual que el servidor) */
const ANCHORS = {
  andando: [[3, 2.8], [4, 3.0], [4.8, 3.5], [5.6, 4.3], [6.4, 5.0], [7.2, 6.5],
    [8.0, 8.3], [9.7, 9.8], [11.3, 11.0], [12.9, 11.8], [14.5, 12.8]],
  montana: [[8, 6.0], [12, 7.5], [16, 8.5], [20, 10.0], [24, 11.5]],
  convencional: [[12, 4.5], [16, 5.8], [19, 6.8], [22.4, 8.0], [25.6, 10.0], [32, 12.0]],
  // eléctrica con sus propios valores medidos (el motor ayuda, pero pedaleas)
  electrica: [[10, 3.9], [15, 4.6], [20, 5.2], [25, 5.9], [30, 6.4]],
};
const FACTOR = { baja: 1.15, media: 1.0, alta: 0.85 };

function met(modo, v, asistencia) {
  const anchors = ANCHORS[modo] || ANCHORS.andando;
  const factor = modo === 'electrica' ? (FACTOR[asistencia] ?? 0.6) : 1;
  if (v <= anchors[0][0]) return anchors[0][1] * factor;
  const last = anchors[anchors.length - 1];
  if (v >= last[0]) return last[1] * factor;
  for (let i = 1; i < anchors.length; i++) {
    const [v1, m1] = anchors[i];
    const [v0, m0] = anchors[i - 1];
    if (v <= v1) return (m0 + ((v - v0) / (v1 - v0)) * (m1 - m0)) * factor;
  }
  return last[1] * factor;
}

function haversine(a, b) {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ---------------------------------------------------------------- la app */
createApp({
  setup() {
    const ui = reactive({
      radial: false, ajustes: false, historial: false, cuentas: false,
      recuperar: false, rcDatos: '', pesoNota: '',
      detalle: false, detalleId: '', detalleTitulo: '', detalleResumen: '',
      destino: false, pasos: false, punto: false, marcando: false,
      bloqueado: false,        // candado: los toques no hacen nada
      progreso: 0,             // 0..1 del anillo mientras mantienes pulsado para desbloquear
      destello: false,         // parpadeo del candado al recordar que está bloqueado
      rumbo: 'norte',         // 'norte' = norte arriba · 'sigue' = la ruta siempre de frente
      brújula: 0,             // grados a girar para poner la ruta de frente (modo «sigue»)
      horaVivo: Date.now(),   // se refresca cada 30 s para que «llegas a las…» no se quede viejo
      aviso: '', avisoTipo: 'info',
      cargando: false, cargandoTexto: '',
    });

    const estado = reactive({
      modo: localStorage.getItem('quemo.modo') || 'electrica',
      asistencia: localStorage.getItem('quemo.asistencia') || 'media',
      peso: Number(localStorage.getItem('quemo.peso')) || null,
      grabando: false,
      historialCargado: false,   // ya se pidió la lista al almacén (aunque esté vacía)
      km: 0,
      velActual: 0,
      inicio: 0,
      ahora: Date.now(),
      hoy: [],
      historial: [],        // recorridos traídos de Mongo (los más recientes primero)
      cola: JSON.parse(localStorage.getItem('quemo.cola') || '[]'),
      tramos: [],           // modalidades por las que va pasando el recorrido
      tiempoMovimiento: 0,  // ms en movimiento real (sin semáforos ni paradas)
      kmMovimiento: 0,      // km hechos en esos intervalos (los que cuentan para la media)
      kcalTramo: 0,         // kcal acumuladas en el tramo actual, intervalo a intervalo
      sinHttps: false,
    });

    /* Colores del mapa y de los trazos: salen de los tokens del tema, no de hex sueltos.
   Así el trazo grabado, la ruta y los puntos cambian con el tema claro u oscuro. */
const tono = (nombre, reserva) =>
  (getComputedStyle(document.documentElement).getPropertyValue(nombre) || '').trim() || reserva;
const COLOR = {
  grabado: tono('--tono-exito', '#30d158'),
  ruta: tono('--tono-acento', '#0a84ff'),
  peligro: tono('--tono-peligro', '#ff453a'),
  punto: tono('--naranja', '#ff9f0a'),
};

const MODOS = [
      { clave: 'electrica:baja', modo: 'electrica', asistencia: 'baja', icono: '🚲', etiqueta: 'Baja' },
      { clave: 'electrica:media', modo: 'electrica', asistencia: 'media', icono: '🚲', etiqueta: 'Media' },
      { clave: 'electrica:alta', modo: 'electrica', asistencia: 'alta', icono: '🚲', etiqueta: 'Alta' },
      { clave: 'montana:', modo: 'montana', asistencia: null, icono: '🚵', etiqueta: 'Montaña' },
      { clave: 'andando:', modo: 'andando', asistencia: null, icono: '🚶‍♀️', etiqueta: 'Andar' },
    ];
    const iconos = { electrica: '🚲', montana: '🚵', andando: '🚶‍♀️' };
    // Nivel de asistencia con letras: Baja, Media, Alta (antes 1, 2, 3, que no se leían)
    const NIVEL = { baja: 'B', media: 'M', alta: 'A' };

    /* Cómo llegar: el servicio calcula con Valhalla en estos tres perfiles. */
    const MODOS_RUTA = [
      { clave: 'bici', icono: '🚲', etiqueta: 'Bici' },
      { clave: 'andando', icono: '🚶‍♀️', etiqueta: 'A pie' },
      { clave: 'coche', icono: '🚗', etiqueta: 'Coche' },
    ];

    /* Destinos: buscador, favoritos y la ruta dibujada. Va aparte del recorrido que se
       graba: consultar una ruta no apunta nada ni corta la grabación. */
    const destino = reactive({
      q: '',                // lo escrito en el buscador
      sitios: [],           // resultados de la búsqueda
      favs: [],             // destinos favoritos (servidor, con copia en el móvil)
      buscando: false,
      error: '',
      modo: 'bici',         // perfil de la ruta: bici | andando | coche
      ruta: null,           // {km, minutos, modo, puntos, pasos, sitio}
      editando: null,       // favorito que se está nombrando: {id?, nombre, direccion, lat, lon}
      recalculadaEn: null,  // desde dónde se calculó la ruta actual (para saber si toca rehacerla)
      recalculando: false,  // hay un recálculo en vuelo
      recalculos: 0,        // cuántas veces se ha recalculado sola (para la prueba)
      punto: null,          // punto marcado a mano en el mapa: {lat, lon}
      puntoNombre: '',      // cómo se llama ese punto (lo dice la geocodificación inversa)
      puntoDireccion: '',
    });

    const puntos = [];
    let watchId = null;
    let wakeLock = null;
    let lineas = null;
    let marcador = null;
    let mapa = null;
    let recuperable = null;
    let inicioTramo = 0;
    let avisoTimer = null;

    const claveActual = computed(() =>
      estado.modo === 'electrica' ? `electrica:${estado.asistencia}` : `${estado.modo}:`);

    const iconoModo = computed(() =>
      `${iconos[estado.modo] || '🚲'}${estado.modo === 'electrica' ? NIVEL[estado.asistencia] || '' : ''}`);

    const textoTiempo = computed(() => (estado.grabando ? tiempo(estado.ahora - estado.inicio) : '0:00'));

    /* Velocidad media que NO cuenta el tiempo parado.

       El GPS da una posición cada segundo aunque estés en un semáforo: los km no suben,
       pero el reloj sí, y esa espera hundía la media (y con ella la hora de llegada). Aquí
       se acumula solo el tiempo en el que el recorrido avanza de verdad: un intervalo se
       cuenta si has hecho al menos un metro desde el punto anterior, y las pausas largas
       se recortan a 3 s (el margen normal entre dos posiciones), para que una parada de dos
       minutos no se cuele como tiempo en movimiento.

       Si llevas menos de 15 s en movimiento no hay con qué calcular: se usa la media con
       reloj (la única disponible) y la velocidad de referencia, que cae a la media real en
       cuanto hay datos. */
    const UMBRAL_MOVIMIENTO_M = 1;   // metros entre dos puntos para contar como avance
    const TOPE_PAUSA_MS = 3000;      // una pausa mayor que esto no cuenta como pedaleo

    /* Salto máximo creíble entre dos posiciones, por modalidad (m/s) y para la distancia.
       El GPS del móvil, entre árboles, salta de vez en cuando 10-15 m de golpe: eso entraba
       como distancia recorrida y como velocidad punta, y estropeaba la media (salían medias
       de 37 km/h en salidas donde no se pasó de 23). */
    const TOPE_SEG = { andando: 8, montana: 13, electrica: 22, convencional: 22 };  // 29 / 47 / 79 km/h

    /* Gasto: se suma el consumo de CADA intervalo del GPS, no el de la media del recorrido.
       Así el rato parado en un semáforo se cobra como lo que es (estar de pie, ~1,3 MET) y
       no como si siguieras pedaleando —que es lo que inflaba la bici de montaña—, y una
       bajada rápida no se cobra a precio de subida. */
    const MET_PARADO = 1.3;          // de pie, quieta (sentada sería 1,0)
    /* La MEDIA cuenta solo el tiempo en el que el recorrido avanza de verdad. El GPS
       "baila" un metro a cada lado cuando estás quieta: esos intervalos de 1 m con cuenta
       atrás de 15 s (reloj de espera, filtro interno del navegador) se sumaban como si
       pedaleases y la media subía. Por debajo de 4 km/h no se cuenta como movimiento. */
    const VEL_MOVIMIENTO_MS = 1.1;   // 4 km/h
    const TOPE_INTERVALO_MS = 60000; // un hueco de GPS más largo no se cobra entero

    /* Media del tramo EN MOVIMIENTO: km recorridos / tiempo en el que el recorrido avanza.
       Antes se dividía la distancia TOTAL entre el tiempo en movimiento y quedaban dentro
       los metros sueltos que el GPS da estando quieta (sin su tiempo), y la media se iba
       por encima de lo que se había llegado a rodar. */
    const mediaMovimiento = computed(() => {
      if (!estado.grabando) return 0;
      const t = estado.tiempoMovimiento || 0;
      const km = estado.kmMovimiento || 0;
      if (t < 15000 || !(km > 0)) return 0;
      const techo = (TOPE_SEG[estado.modo] ?? 22) * 3.6;
      return Math.min(km / (t / 3600000), techo);
    });

    /** Media con reloj (la de toda la vida), solo para comparar y como respaldo. */
    const media = computed(() => {
      const horas = estado.grabando ? (estado.ahora - estado.inicio) / 3600000 : 0;
      return horas > 0 ? estado.km / horas : 0;
    });

    /** La que se enseña: la del movimiento, y si aún no la hay, la del reloj. */
    const mediaMostrada = computed(() => mediaMovimiento.value || media.value);

    const kmTramos = computed(() =>
      estado.tramos.reduce((t, x) => t + (Number(x.km) || 0), 0));

    /* kcal en vivo = lo ya cerrado en tramos anteriores + el tramo actual, cada uno con
       su modalidad. Así al pasar de bici eléctrica a andar el número no se descuadra. */
    const kcalVivo = computed(() => {
      const cerrado = estado.tramos.reduce((t, x) => t + (Number(x.kcal) || 0), 0);
      if (!estado.grabando) return cerrado;
      return cerrado + (estado.kcalTramo || 0);
    });

    const totalHoy = computed(() => {
      const km = estado.hoy.reduce((t, a) => t + Number(a.km || 0), 0);
      const kcal = estado.hoy.reduce((t, a) => t + Number(a.kcal || 0), 0);
      return estado.hoy.length
        ? `Total hoy: ${num(km, 1)} km · ${Math.round(kcal)} kcal`
        : 'Todavía nada guardado hoy.';
    });

    const etiquetaDe = (m) => {
      if (m.modo !== 'andando') return m.etiqueta;
      return mediaMostrada.value >= UMBRAL_CARRERA ? 'Corriendo' : m.etiqueta;
    };

    /* ------------------------------------------------------------ avisos */
    /* Todo aviso se va solo (los de alerta tardan más) y además se puede cerrar con la ✕.
       Antes los de tipo 'alerta' se quedaban en pantalla para siempre y no había forma
       de quitarlos: ni temporizador ni botón. */
    function aviso(texto, tipo = 'info', segundos = 0) {
      clearTimeout(avisoTimer);
      if (!texto) { ui.aviso = ''; return; }
      ui.aviso = texto;
      ui.avisoTipo = tipo === 'alerta' ? 'alerta' : 'info';
      const espera = segundos || (tipo === 'alerta' ? 9 : 5);
      avisoTimer = setTimeout(() => { ui.aviso = ''; avisoTimer = null; }, espera * 1000);
    }

    /* ------------------------------------------------------------ modo */
    function setModo(modo, asistencia = estado.asistencia) {
      estado.modo = modo;
      if (modo === 'electrica') estado.asistencia = asistencia || 'media';
      localStorage.setItem('quemo.modo', estado.modo);
      localStorage.setItem('quemo.asistencia', estado.asistencia);
    }

    function alternarRadial() {
      ui.radial = !ui.radial;
      ui.ajustes = false;
      ui.historial = false;
    }

    /* Cambiar de modalidad en mitad del recorrido NO lo corta: cierra el tramo en curso
       (con sus km, minutos y kcal) y abre otro con la modalidad nueva. Al parar, cada
       tramo se calcula con su propio MET, así que la mezcla sale bien. */
    function elegirModo(m) {
      if (estado.grabando) {
        const ahora = Date.now();
        const base = kmTramos.value;
        const km = Math.max(0, estado.km - base);
        const minutos = Math.max(0, (ahora - inicioTramo) / 60000);
        if (km > 0 || minutos >= 0.5) {
          estado.tramos.push({
            modo: estado.modo,
            asistencia: estado.modo === 'electrica' ? estado.asistencia : null,
            desde: inicioTramo,
            hasta: ahora,
            km: Math.round(km * 100) / 100,
            minutos: Math.round(minutos * 10) / 10,
            kcal: Math.round(estado.kcalTramo || 0),
          });
        }
        estado.kcalTramo = 0;
        inicioTramo = ahora;
      }
      setModo(m.modo, m.asistencia);
      ui.radial = false;
      if (estado.grabando) aviso(`Ahora: ${m.icono} ${etiquetaDe(m)}`, 'info', 3);
    }

    /* ------------------------------------------------------------ hojas */
    function abrirAjustes() {
      const abrir = !ui.ajustes;
      ui.historial = false;
      ui.destino = false;
      ui.marcando = false;
      ui.ajustes = abrir;
      if (abrir) {
        const inp = document.querySelector('#inp-peso');
        if (inp) inp.value = estado.peso || '';
        ui.pesoNota = estado.peso ? `Guardado: ${num(estado.peso)} kg.` : '';
      }
    }

    /* El historial se mira cuando no hay un recorrido en marcha: con la grabación activa
       el mapa y las cifras son para lo que estás haciendo ahora. */
    function abrirHistorial() {
      if (estado.grabando) {
        aviso('Cuando pares el recorrido podrás ver el historial.', 'alerta');
        return;
      }
      const abrir = !ui.historial;
      ui.ajustes = false;
      ui.destino = false;
      ui.marcando = false;
      ui.detalle = false;
      ui.historial = abrir;
      if (abrir) cargarHistorial();
    }

    /** El día de un recorrido, sea «2026-12-04» o «2026-12-04T07:31:00.000Z». */
    const diaDe = (a) => String((a && (a.fecha || a.inicio)) || '').slice(0, 10);

    async function cargarHistorial({ mas = false } = {}) {
      try {
        const limite = mas ? estado.historial.length + 20 : 20;   // de veinte en veinte
        ui.cargando = true;
        ui.cargandoTexto = 'Leyendo tu almacén…';
        const crudos = (await ALM.historial(limite, (hechos, total) => {
          ui.cargandoTexto = total ? `Leyendo tu almacén… ${hechos} de ${total}` : 'Leyendo tu almacén…';
        })) || [];
        // la burbuja guarda solo `inicio`: sin esto, el título decía «undefined»
        const recorridos = crudos.map((a) => window.Textos.normalizarRecorrido(a));
        estado.historial = recorridos;
        estado.historialCargado = true;
        estado.hoy = estado.historial.filter((a) => diaDe(a) === hoyDe());
        if (!estado.historial.length) estado.historialCargado = true;
      } catch (err) {
        aviso(`No pude leer el historial (${err.message}).`, 'alerta');
      } finally {
        ui.cargando = false;
        ui.cargandoTexto = '';
      }
    }

    const verMasHistorial = () => cargarHistorial({ mas: true });

    const hoyDe = () => new Intl.DateTimeFormat('sv-SE').format(new Date());

    const fechaCorta = (fecha) => {
      if (!fecha) return '';
      const [, m, d] = fecha.split('-');
      return `${d}/${m}`;
    };

    /* Detalle: se pide el recorrido entero a la API (con sus puntos) y se dibuja. */
    async function abrirRecorrido(id) {
      try {
        const recorrido = await ALM.recorrido(id);
        ui.historial = false;
        ui.detalleId = recorrido.id;
        const cuando = window.Textos.fechaHoraDe(recorrido);
        const dia = cuando.fecha ? fechaCorta(cuando.fecha) : 'sin fecha';
        ui.detalleTitulo = `${dia} ${cuando.hora} · ${num(recorrido.km, 2)} km`.replace(/\s+/g, ' ').trim();
        // la asistencia solo se nombra en la bici eléctrica (ver textos.js)
        ui.detalleResumen = window.Textos.resumenRecorrido(recorrido, iconos);
        ui.detalle = true;
        await nextTick();
        pintarDetalle(recorrido);
      } catch (err) {
        aviso(`No pude abrir el recorrido (${err.message}).`, 'alerta');
      }
    }

    let mapaDetalle = null;
    function pintarDetalle(rec) {
      const caja = document.querySelector('#det-mapa');
      if (!caja || typeof L === 'undefined') return;
      if (mapaDetalle) { mapaDetalle.remove(); mapaDetalle = null; }
      const puntos = (rec.puntos || []).map((p) => [p.lat, p.lon]);
      mapaDetalle = L.map(caja, { zoomControl: false, attributionControl: false });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(mapaDetalle);
      if (puntos.length > 1) {
        const linea = L.polyline(puntos, { color: COLOR.grabado, weight: 4 }).addTo(mapaDetalle);
        mapaDetalle.fitBounds(linea.getBounds(), { padding: [12, 12] });
        L.circleMarker(puntos[0], { radius: 5, color: '#fff', fillColor: COLOR.grabado, fillOpacity: 1 }).addTo(mapaDetalle);
        L.circleMarker(puntos.at(-1), { radius: 5, color: '#fff', fillColor: COLOR.peligro, fillOpacity: 1 }).addTo(mapaDetalle);
      } else {
        // recorrido antiguo sin dibujo guardado: se dice y punto
        mapaDetalle.setView([39.4699, -0.3763], 12);
        caja.dataset.vacio = 'sin dibujo';
        const avisoCaja = document.createElement('div');
        avisoCaja.className = 'nota';
        avisoCaja.textContent = 'Este recorrido no tiene el dibujo guardado (se grabó antes de guardar los puntos).';
        caja.replaceChildren(avisoCaja);
        mapaDetalle.remove();
        mapaDetalle = null;
        return;
      }
      setTimeout(() => mapaDetalle?.invalidateSize?.(), 50);
    }

    function cerrarDetalle() {
      ui.detalle = false;
      if (mapaDetalle) { mapaDetalle.remove(); mapaDetalle = null; }
    }

    /** Volver a la lista desde la ficha de un recorrido (sin cerrar del todo el historial). */
    function volverAlHistorial() {
      cerrarDetalle();
      ui.historial = true;
    }

    /* ------------------------------------------------------- dónde se guarda */
    /* ---------------------------------------------------------- almacenes
       Varios remoteStorage en el mismo móvil. La ficha de cada uno vive en local (dirección,
       etiqueta y permiso); aquí solo se enseña la lista y se cambia de uno a otro. */
    const cuentas = ref([]);

/** El nombre del almacén en uso, sin el dominio: «adela», o la etiqueta que le puso. */
    const nombreCuenta = computed(() => {
      const dir = String(almacenEstado.direccion || (window.Almacen?.remoto?.direccion ? window.Almacen.remoto.direccion() : '') || '');
      if (!dir) return 'sin almacén';
      const ficha = (cuentas.value || []).find((c) => c.dir === dir);
      if (ficha && ficha.etiqueta) return ficha.etiqueta;
      if (/^https?:\/\//i.test(dir)) {           // POD de Solid: el nombre del servidor
        try { return new URL(dir).hostname.split('.').slice(0, 2).join('.'); } catch (_) { return 'POD'; }
      }
      return dir.split('@')[0];
    });

    function cargarCuentas() {
      try {
        const lista = (window.Almacen?.cuentas?.lista ? window.Almacen.cuentas.lista() : [])
          .slice()
          .sort((a, b) => String(b.ultimo || '').localeCompare(String(a.ultimo || '')));
        cuentas.value = lista;
      } catch (_) { cuentas.value = []; }
    }

    /** Abrir/cerrar el menú de almacenes de la barra. */
    function alternarCuentas() {
      ui.cuentas = !ui.cuentas;
      if (ui.cuentas) { cargarCuentas(); ui.ajustes = false; ui.historial = false; ui.destino = false; }
    }

    /** Elegir almacén desde el menú rápido. */
    async function elegirCuenta(dir) {
      ui.cuentas = false;
      if (dir === almacenEstado.direccion && window.Almacen?.remoto?.conectado) return;
      await usarCuenta(dir);
    }

    /** Del menú rápido a la rueda, para conectar uno nuevo. */
    function configurarCuentas() {
      ui.cuentas = false;
      ui.ajustes = false;
      abrirAjustes();
    }

    async function usarCuenta(dir) {
      try {
        almacenEstado.nota = 'Cambiando a ' + dir + '…';
        await window.Almacen.usarCuenta(dir);
        almacenEstado.direccion = dir;
        cargarCuentas();
        await cargarHistorial({ mas: false });
        almacenEstado.nota = 'Ahora guardo en ' + dir + ' · ' + estado.historial.length + ' recorridos';
      } catch (e) {
        almacenEstado.nota = 'No pude cambiar de almacén: ' + (e && e.message ? e.message : e);
      }
    }

    async function olvidarCuenta(dir) {
      try {
        window.Almacen.cuentas.olvidar(dir);
        const eraLaActiva = dir === almacenEstado.direccion;
        cargarCuentas();
        if (eraLaActiva) {
          almacenEstado.direccion = window.Almacen.remoto.direccion() || '';
          estado.historial = [];
          estado.hoy = [];
        }
        almacenEstado.nota = 'Olvidé ' + dir + ' en este móvil. Tus recorridos siguen en su servidor.';
      } catch (e) {
        almacenEstado.nota = 'No pude olvidar ese almacén: ' + (e && e.message ? e.message : e);
      }
    }

    function refrescarAlmacen() {
      if (!window.Almacen) return;
      almacenEstado.nombre = window.Almacen.nombre;
      almacenEstado.direccion = window.Almacen.remoto.direccion();
      almacenEstado.nota = almacenEstado.nombre === 'remoto'
        ? 'Estado: ' + (window.Almacen.remoto.estado ? window.Almacen.remoto.estado() : 'sin cliente')
        : 'Guardando en el Servidor de Quémo.';
    }

    /* Al añadir un remoteStorage o cambiar de cuenta SIEMPRE se pregunta antes qué hacer con
       lo que ya hay: traerlo (fusionando) o empezar vacío. Nunca se decide por su cuenta. */
    /**
     * Tirar la copia local de este almacén y volver a pedirlo todo. Para cuando algo se ve
     * raro y no hay que esperar a que cambien las ETags.
     */
    async function vaciarCache() {
      const dir = almacenEstado.direccion || (window.Almacen?.remoto?.direccion ? window.Almacen.remoto.direccion() : '');
      if (!dir || !window.Cache) return;
      almacenEstado.nota = 'Recargando desde el almacén…';
      try {
        await window.Cache.borrarCuenta(dir);
        estado.historialCargado = false;
        await cargarHistorial({ mas: false });
        await refrescaHoy();
        almacenEstado.nota = `Recargado: ${estado.historial.length} recorridos.`;
      } catch (e) {
        almacenEstado.nota = 'No pude recargar: ' + (e && e.message ? e.message : e);
      }
    }

    /** Cambiar entre remoteStorage y Solid. */
    function cambiarTipo(cual) {
      const tipo = cual === 'solid' ? 'solid' : 'remotestorage';
      almacenEstado.tipo = tipo;
      localStorage.setItem('quemo.remoto.tipo', tipo);
      almacenEstado.nota = tipo === 'solid'
        ? 'Solid: escribe la dirección de tu POD (o tu WebID) y dale a Conectar.'
        : 'remoteStorage: escribe tu dirección usuario@servidor.';
    }

    async function conectarRemoto() {
      if (!window.Almacen) return;
      const escrito = (document.getElementById('inp-remoto')?.value || '').trim();
      const dir = escrito || almacenEstado.direccion;
      if (!dir.includes('@')) {
        almacenEstado.nota = 'Falta la dirección, en la forma usuario@dominio.';
        return;
      }
      localStorage.setItem('quemo.remoto.tipo', almacenEstado.tipo);
      almacenEstado.nota = 'Te llevo a autorizar en ' + dir + '…';
      almacenEstado.direccion = dir;
      try {
        window.Almacen.usar('remoto');
        almacenEstado.nombre = 'remoto';
        await window.Almacen.remoto.conectar(dir);   // navega a la página de permisos
      } catch (e) {
        almacenEstado.nota = 'No pude conectar: ' + (e && e.message ? e.message : e);
      }
    }

    /**
     * Diagnóstico de la conexión con el remoteStorage, a la vista y sin consola:
     * https, respuesta del webfinger, almacén anunciado y lo que ve la biblioteca.
     */
    async function probarRemoto() {
      const remoto = window.Almacen && window.Almacen.remoto;
      const dir = almacenEstado.direccion || (remoto?.direccion ? remoto.direccion() : '');
      const out = [];
      out.push(location.protocol === 'https:' ? 'https ok' : 'SIN https');
      if (!dir.includes('@')) { almacenEstado.nota = 'Falta la dirección. ' + out.join(' · '); return; }
      out.push('dir ' + dir);
      try {
        const host = dir.split('@')[1];
        const r = await fetch(`https://${host}/.well-known/webfinger?resource=acct:${encodeURIComponent(dir)}`,
          { headers: { Accept: 'application/json' } });
        out.push('webfinger ' + r.status);
        const j = await r.json();
        const a = (j.links || []).find((l) => l.rel === 'remoteStorage');
        out.push('almacén ' + (a ? 'sí' : 'NO'));
      } catch (e) {
        out.push('webfinger error: ' + (e.message || e));
      }
      const rs = remoto && remoto.rs;
      out.push(rs ? ('lib conectado=' + !!rs.connected) : 'lib sin cliente');
      out.push('estado ' + (remoto?.estado ? remoto.estado() : '?'));
      const vuelta = localStorage.getItem('quemo.remoto.ultimaVuelta');
      out.push('token guardado ' + (localStorage.getItem('quemo.remoto.token') ? 'sí' : 'no'));
      if (vuelta) out.push('vuelta ' + vuelta.slice(0, 90));
      almacenEstado.nota = out.join(' · ');
    }

    async function guardarPeso() {
      const inp = document.querySelector('#inp-peso');
      const peso = Number(String(inp?.value || '').replace(',', '.'));
      if (!(peso >= 30 && peso <= 200)) {
        ui.pesoNota = 'Peso entre 30 y 200 kg.';
        return;
      }
      estado.peso = peso;
      localStorage.setItem('quemo.peso', String(peso));
      ui.pesoNota = `Guardado: ${num(peso)} kg.`;
      try {
        await ALM.setPeso(peso);
      } catch { /* offline: vale la copia local */ }
      ui.ajustes = false;
      vaciarCola();
      aviso(`Peso guardado: ${num(peso)} kg.`, 'info', 4);
    }

    /* ------------------------------------------------ destinos y ruta */
    /* El buscador y las rutas son un extra del mapa: se piden al servicio (Nominatim y
       Valhalla) y no se guardan como recorrido. Los favoritos sí se guardan, en el
       servidor y en una copia del móvil para poder verlos sin cobertura.
       La ruta se recalcula sola cuando te alejas de ella (o cada 200 m), saliendo desde
       donde estás: si te equivocas de calle, el mapa te devuelve al camino. */
    const RECALCULO_M = 60;        // te has ido a más de esto de la ruta: se recalcula
    const RECALCULO_CADA_M = 200;  // y como mucho cada estos metros recorridos

    const leerFavsLocales = () => {
      try { return JSON.parse(localStorage.getItem('quemo.favoritos') || '[]'); } catch { return []; }
    };
    const escribirFavsLocales = (lista) => {
      try { localStorage.setItem('quemo.favoritos', JSON.stringify(lista)); } catch { /* sin espacio */ }
    };

    /** Centro del mapa como punto de referencia (para buscar «cerca de aquí»). */
    function centro() {
      try {
        const c = mapa?.getCenter?.();
        if (c && Number.isFinite(c.lat)) return { lat: c.lat, lon: c.lng };
      } catch { /* mapa sin centro todavía */ }
      const ultimo = puntos[puntos.length - 1];
      return ultimo ? { lat: ultimo.lat, lon: ultimo.lon } : { lat: 39.4699, lon: -0.3763 };
    }

    /** Desde dónde salir: el último punto del GPS si hay, si no una posición pedida al vuelo. */
    function posicionDeSalida() {
      const ultimo = puntos[puntos.length - 1];
      if (ultimo) return Promise.resolve({ lat: ultimo.lat, lon: ultimo.lon });
      return new Promise((resolve) => {
        const porDefecto = () => resolve(centro());
        if (!navigator.geolocation) return porDefecto();
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
          porDefecto,
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
        );
      });
    }

    async function cargarFavoritos() {
      // primero lo que hay en la base (es lo que manda); si el servidor no contesta,
      // la copia del móvil: así la lista se ve también sin cobertura.
      try {
        const favoritos = await ALM.favoritos();
        if (Array.isArray(favoritos)) {
          destino.favs = favoritos;
          escribirFavsLocales(favoritos);
          return;
        }
      } catch { /* sin red: se usa la copia del móvil */ }
      destino.favs = leerFavsLocales();
    }

    function abrirDestino() {
      const abrir = !ui.destino;
      ui.radial = false;
      ui.ajustes = false;
      ui.historial = false;
      ui.detalle = false;
      ui.marcando = false;
      ui.punto = false;
      ui.destino = abrir;
      if (!abrir) return;
      ui.pasos = false;
      destino.error = '';
      // el perfil de la ruta sigue al ejercicio que estés haciendo
      destino.modo = estado.modo === 'andando' ? 'andando' : 'bici';
      cargarFavoritos();
      // sin foco en el buscador: lo que más se usa es tocar un favorito, y abrir el
      // teclado nada más abrir la hoja tapaba media pantalla.
    }

    const elegirModoRuta = (clave) => { destino.modo = clave; };

    async function buscarDestinos() {
      const q = String(destino.q || '').trim();
      if (q.length < 3) {
        destino.error = 'Escribe al menos tres letras.';
        destino.sitios = [];
        return;
      }
      const c = centro();
      destino.buscando = true;
      destino.error = '';
      try {
        const { sitios } = await API.pedir(
          `/api/buscar?q=${encodeURIComponent(q)}&lat=${c.lat}&lon=${c.lon}`,
        );
        destino.sitios = sitios || [];
        if (!destino.sitios.length) destino.error = `Sin resultados para «${q}».`;
      } catch (err) {
        destino.sitios = [];
        destino.error = `No pude buscar (${err.message}).`;
      } finally {
        destino.buscando = false;
      }
    }

    const mismaLatLon = (a, b) =>
      Math.abs(Number(a.lat) - Number(b.lat)) < 1e-5 && Math.abs(Number(a.lon) - Number(b.lon)) < 1e-5;

    const esFavorito = (sitio) => destino.favs.some((f) => mismaLatLon(f, sitio));

    /* Guardar o renombrar: se abre un hueco para escribir el nombre («casa», «trabajo»).
       La ★ de un resultado y el ✎ de un favorito hacen lo mismo: nombre + sitio.
       Mientras se escribe el nombre, la hoja enseña SOLO ese hueco: si no, en el móvil
       el campo quedaba arriba, fuera de la vista, y parecía que no pasaba nada. */
    function guardarFavorito(sitio) {
      if (!sitio || !Number.isFinite(Number(sitio.lat))) return;
      ui.pasos = false;
      ui.destino = true;
      destino.error = '';
      destino.editando = {
        id: sitio.id && !String(sitio.id).startsWith('local-') ? String(sitio.id) : null,
        nombre: String(sitio.nombre || '').slice(0, 60),
        direccion: String(sitio.direccion || '').slice(0, 200),
        lat: Number(sitio.lat),
        lon: Number(sitio.lon),
      };
      nextTick(() => {
        const hoja = document.querySelector('#destino');
        if (hoja) hoja.scrollTop = 0;
        const el = document.querySelector('#inp-nombre');
        el?.focus?.();
        el?.select?.();
        // el teclado del móvil tapa media pantalla: que el campo se vea
        el?.scrollIntoView?.({ block: 'center' });
      });
    }

    const cancelarNombre = () => { destino.editando = null; };

    async function confirmarNombre() {
      const ed = destino.editando;
      if (!ed) return;
      const nombre = String(ed.nombre || '').trim();
      if (nombre.length < 2) {
        aviso('Ponle un nombre de al menos dos letras (casa, trabajo…).', 'alerta', 4);
        return;
      }
      const fav = {
        nombre: nombre.slice(0, 60),
        direccion: ed.direccion,
        lat: ed.lat,
        lon: ed.lon,
      };
      if (ed.id) fav.id = ed.id;
      destino.editando = null;
      // se pinta ya en el móvil (sin esperar al servidor)
      destino.favs = [...destino.favs.filter((f) => (ed.id ? f.id !== ed.id : true)),
        { ...fav, id: ed.id || `local-${Date.now()}` }]
        .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'));
      escribirFavsLocales(destino.favs);
      try {
        await ALM.guardarFavorito(fav);
        aviso(`★ ${fav.nombre} guardado en favoritos.`, 'info', 3);
        cargarFavoritos();
      } catch (err) {
        aviso(`Guardado en el móvil; el servidor no respondió (${err.message}).`, 'alerta');
      }
    }

    async function borrarFavorito(fav) {
      destino.favs = destino.favs.filter((f) => f.id !== fav.id);
      escribirFavsLocales(destino.favs);
      if (String(fav.id).startsWith('local-')) return;   // aún no existía en el servidor
      try {
        await ALM.borrarFavorito(fav.id);
        aviso(`«${fav.nombre}» fuera de favoritos.`, 'info', 3);
      } catch (err) {
        aviso(`Quitado del móvil; el servidor no respondió (${err.message}).`, 'alerta');
      }
    }

    const capasRuta = [];
    function quitarRuta() {
      while (capasRuta.length) {
        const capa = capasRuta.pop();
        try { mapa?.removeLayer(capa); } catch { /* ya no estaba */ }
      }
    }

    /** Pinta la ruta en azul (halo oscuro debajo) para no confundirla con el trayecto grabado.
     *  `encuadrar`: lleva la vista a TODA la ruta (al elegir destino, tocando desde la ficha
     *  del punto o con ⟳). Nunca al recalcular sola. El modo «sigue» se respeta porque su
     *  giro es del contenedor, no del mapa: encuadrar y girar no se pelean. */
    function pintarRuta(encuadrar = false) {
      quitarRuta();
      const r = destino.ruta;
      if (!mapa || !r || !(r.puntos || []).length) return;
      const coords = r.puntos.map((p) => [p.lat, p.lon]);
      // `pane` dibuja la ruta POR DEBAJO del recorrido que se está grabando (que va en
      // el panel de siempre), y sin animación ni giro: no debe tapar el trayecto.
      capasRuta.push(L.polyline(coords, {
        color: COLOR.ruta, weight: 10, opacity: 0.25, pane: 'ruta',
      }).addTo(mapa));
      capasRuta.push(L.polyline(coords, {
        color: COLOR.ruta, weight: 5, opacity: 0.95, pane: 'ruta',
      }).addTo(mapa));
      capasRuta.push(L.circleMarker([r.sitio.lat, r.sitio.lon], {
        radius: 8, color: '#fff', weight: 2, fillColor: COLOR.ruta, fillOpacity: 1,
      }).addTo(mapa));
      // El mapa solo se mueve al elegir un destino a mano. Mientras se graba (o cuando
      // recalcula sola) no se toca: el zoom y el centro son de quien va en la bici.
      pintadaAntes = true;
      if (encuadrar) {
        try {
          if (typeof L.latLngBounds === 'function') {
            // aire arriba (píldoras) y abajo (resumen de ruta + cifras), y un nivel menos de
            // zoom: en el móvil el encuadre justo se quedaba demasiado pegado a la ruta.
            mapa.fitBounds?.(L.latLngBounds(coords), {
              paddingTopLeft: [48, 140],
              paddingBottomRight: [48, 200],
              animate: false,
            });
            if (typeof mapa.getZoom === 'function' && typeof mapa.setZoom === 'function') {
              mapa.setZoom(mapa.getZoom() - 1);
            }
          } else {
            mapa.panTo?.([r.sitio.lat, r.sitio.lon], { animate: false });
          }
        } catch { /* vista del mapa: da igual si no se puede encuadrar */ }
      }
    }

    function limpiarRuta() {
      quitarRuta();
      destino.ruta = null;
      destino.encuadrada = false;
      ui.pasos = false;
    }

    async function elegirDestino(sitio, { desde: desdeDado = null, silencioso = false, encuadrar = false } = {}) {
      if (!sitio || !Number.isFinite(Number(sitio.lat))) return;
      if (silencioso && destino.recalculando) return;   // ya hay uno en marcha
      destino.recalculando = true;
      if (!silencioso) {
        ui.destino = false;
        ui.pasos = false;
        destino.ruta = null;
        // se ha elegido destino a mano: se quiere ver la ruta entera
        encuadrar = true;
        aviso('Calculando la ruta…', 'info', 4);
      }
      try {
        const desde = desdeDado || await posicionDeSalida();
        const { ruta } = await API.pedir('/api/ruta', {
          method: 'POST',
          body: JSON.stringify({
            desde, hasta: { lat: Number(sitio.lat), lon: Number(sitio.lon) }, modo: destino.modo,
          }),
        });
        if (!ruta || !(ruta.puntos || []).length) throw new Error('la ruta vino vacía');
        destino.ruta = { ...ruta, sitio };
        destino.recalculadaEn = { lat: desde.lat, lon: desde.lon };
        destino.calculadaEn = new Date().toISOString();
        kmDeLaRuta.value = 0;
        ultimoPuntoRuta = { lat: desde.lat, lon: desde.lon };
        destino.recalculos = (destino.recalculos || 0) + (silencioso ? 1 : 0);
        // encuadrar la ruta: al elegirla o al tocarlo desde la ficha del punto, nunca al
        // recalcular sola ni cuando la pides desde la ruta del resumen (⟳)
        pintarRuta(encuadrar);
        if (ui.rumbo === 'sigue') actualizaRumbo();
        if (silencioso) aviso('Ruta recalculada desde donde estás.', 'info', 3);
        else aviso('');
      } catch (err) {
        aviso(silencioso
          ? `No pude recalcular la ruta (${err.message}).`
          : `No pude calcular la ruta (${err.message}).`, 'alerta');
      } finally {
        destino.recalculando = false;
      }
    }

    /** Distancia del punto a la ruta: el mínimo de los segmentos. */
    function distanciaARuta(p, ruta) {
      const puntos = ruta?.puntos || [];
      if (!puntos.length) return Infinity;
      let mejor = Infinity;
      for (let i = 1; i < puntos.length; i++) {
        const a = puntos[i - 1];
        const b = puntos[i];
        const cos = Math.cos((p.lat * Math.PI) / 180);
        // proyección sobre el segmento en metros (suficiente a escala de calle)
        const ax = (b.lon - a.lon) * 111320 * cos;
        const ay = (b.lat - a.lat) * 111320;
        const px = (p.lon - a.lon) * 111320 * cos;
        const py = (p.lat - a.lat) * 110540;
        const largo2 = ax * ax + ay * ay;
        const t = largo2 > 0 ? Math.max(0, Math.min(1, (px * ax + py * ay) / largo2)) : 0;
        const dx = px - ax * t;
        const dy = py - ay * t;
        mejor = Math.min(mejor, Math.hypot(dx, dy));
      }
      return mejor;
    }

    /* ¿Toca recalcular? Si te has separado de la ruta o llevas 200 m desde el último
       cálculo (para que la ruta siga el camino que llevas de verdad). */
    let ultimoRecalculo = 0;
    function quizaRecalcular(p) {
      const r = destino.ruta;
      if (!r || !p || !estado.grabando) return;
      const desvio = distanciaARuta(p, r);
      const desde = destino.recalculadaEn || { lat: p.lat, lon: p.lon };
      const recorrido = haversine(desde, p);
      const lejos = desvio > RECALCULO_M;
      const toca = recorrido > RECALCULO_CADA_M && desvio > 15;
      if (!lejos && !toca) return;
      const ahora = Date.now();
      if (ahora - ultimoRecalculo < 20000) return;      // sin machacar el servidor
      ultimoRecalculo = ahora;
      elegirDestino(r.sitio, { desde: p, silencioso: true });
    }

    const alternarPasos = () => { ui.pasos = !ui.pasos; };

    /* ------------------------------------------------- velocidad de referencia */
    /* Para decir cuánto falta se usa la velocidad media de verdad, no la del momento:
       parado en un semáforo no se puede contar como «cero km/h», porque la hora de llegada
       se iría sumando minuto a minuto. Se mira la media de los últimos tramos (una ventana
       de 2 minutos), que baja despacio si te paras y no se dispara al arrancar. */
    const velRecientes = [];          // últimas velocidades medidas por el GPS
    const historialVel = [];          // [{t, km}] del tramo actual
    const VENTANA_MS = 2 * 60 * 1000; // media de los últimos 2 minutos

    function velocidadReferencia() {
      // Todo se mide con el reloj del sistema (la hora a la que llegó cada punto): la ventana
      // de 2 minutos y el tiempo transcurrido. La marca del GPS no se usa: viene atrasada o
      // repetida y hacía que la estimación bailase sola.
      const ahora = historialVel.length ? historialVel[historialVel.length - 1].t : 0;
      while (historialVel.length > 2 && ahora - historialVel[1].t > VENTANA_MS) historialVel.shift();
      if (historialVel.length < 2) return mediaMostrada.value;
      const a = historialVel[0];
      const b = historialVel[historialVel.length - 1];
      const horas = (b.t - a.t) / 3600000;
      if (!(horas > 0)) return mediaMostrada.value;
      const v = (b.km - a.km) / horas;
      // la media de los últimos minutos, pero sin bajar de la mitad de la media del tramo
      // ni de 2 km/h (un semáforo largo no debe doblar la estimación ni dar infinitos)
      return Math.min(60, Math.max(v, mediaMostrada.value * 0.5, 2));
    }

    const textoQueda = computed(() => {
      const q = quedaRuta.value;
      if (!q) return '';
      recuerdaQueda(q);
      if (q.minutos < 1) return 'llegas ya';
      if (q.minutos < 60) return `quedan ${q.minutos} min`;
      return `quedan ${Math.floor(q.minutos / 60)} h ${q.minutos % 60} min`;
    });

    const textoLlegada = computed(() => {
      const q = quedaRuta.value;
      if (!q) return null;
      return q.minutos < 1 ? 'ya estás' : `≈ ${q.llegada}`;
    });

    /** Versión corta para la píldora grande: «4 min», «1 h 05 min», «llegas». */
    const textoQuedaCorto = computed(() => {
      const q = quedaRuta.value;
      if (!q) return '';
      if (q.minutos < 1) return 'llegas';
      if (q.minutos < 60) return `${q.minutos} min`;
      const h = Math.floor(q.minutos / 60);
      const m = q.minutos % 60;
      return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
    });

    /* Kilómetros hechos de la ruta.
       Antes se sumaba punto a punto todo lo que el GPS marcaba: si el móvil iba en el bolso
       y se quedó quieto, la posición "baila" medio metro a cada lado y esos metros se
       sumaban igual, así que el tiempo restante SUBÍA estando parada (cada vez quedaba menos
       por delante). Ahora solo cuenta el avance de verdad: se mide el desplazamiento neto
       desde el último punto bueno y se suma cuando supera 10 m. Parada, no suma nada. */
    const kmDeLaRuta = ref(0);
    let ultimoPuntoRuta = null;
    const AVANCE_MINIMO_KM = 0.010;
    function avanzaPorRuta(p) {
      if (!destino.ruta || !p) return;
      if (!ultimoPuntoRuta) { ultimoPuntoRuta = p; return; }
      const d = haversine(ultimoPuntoRuta, p) / 1000;
      if (d >= AVANCE_MINIMO_KM) {
        kmDeLaRuta.value += d;
        ultimoPuntoRuta = p;
      }
    }

    /* ------------------------------------------------ tiempo que queda de ruta */
    /* Mientras vas hacia un destino: cuánto falta y a qué hora llegas. Se recalcula cada
       segundo descontando lo ya recorrido a la velocidad media que llevas; cuando toca
       recalcular, el servicio trae tiempos nuevos. */

    const horaLlegada = (fecha) =>
      new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false }).format(fecha);

    /* Última estimación buena: si te paras, se sigue enseñando esta en vez de recalcular con
       velocidad cero (que iba sumando minutos sin moverte). */
    const quedaIgual = ref(null);

    /** Última estimación completa (minutos y hora), congelada mientras no se avanza. */
    let ultimaQueda = null;
    let ultimaQuedaRuta = null;

    const quedaRuta = computed(() => {
      const r = destino.ruta;
      if (!r) return null;
      if (ultimaQuedaRuta !== r) { ultimaQueda = null; ultimaQuedaRuta = r; }   // ruta nueva
      const reloj = estado.grabando ? (estado.ahora || Date.now()) : (ui.horaVivo || Date.now());
      let minutos;
      if (estado.grabando) {
        /* Parada no se recalcula nada: el tiempo que queda se queda congelado tal como
           estaba al dejar de avanzar (si no, cada segundo que pasa añadía un minuto).
           Con el recorrido recién empezado, todavía no hay velocidad con la que estimar: se
           enseña el tiempo que dio el servicio para la ruta entera. */
        let restantes = Math.max(0, Number(r.km) - kmDeLaRuta.value);
        /* Cinturón de seguridad: si la cuenta dice que ya no queda ruta pero el destino está
           a más de 150 m en línea recta, es que los km de ruta se habían gastado mal (pasa al
           restaurar un recorrido). No se dice «llegas ya»: se enseña el tiempo del servicio. */
        const sitio = r.sitio || r.hasta;
        const ult = puntos.length ? puntos.at(-1) : null;
        const lejos = !!(sitio && ult && haversine(ult, sitio) > 150);
        if (restantes < 0.05 && lejos) restantes = Number(r.km) || 0.05;
        /* La base es el tiempo que dio el servicio para la ruta entera y NO se recalcula en
           cada repintado: antes se recortaba según lo recorrido y, parada en un semáforo, la
           hora de llegada se movía sola sin haberse movido del sitio. */
        const base = Math.max(1, Math.round(Number(r.minutos) || 0));
        /* Parada = la aguja por debajo de 2 km/h, o que el recorrido NO haya avanzado desde la
           última estimación (el GPS puede dar una velocidad alta por un salto de pocos metros).
           Así, en un semáforo la hora de llegada no se va sumando minuto a minuto. */
        const avanceDesde = (estado.km || 0) - (quedaAvance.value ?? (estado.km || 0));
        const enMarcha = (estado.tiempoMovimiento || 0) >= 15000
          && (estado.velActual || 0) > 2
          && (quedaAvance.value == null || avanceDesde > 0.005);   // 5 m
        const v = velocidadReferencia();
        const calculado = v > 0.5 && v <= 60 ? Math.round((restantes / v) * 60) : null;
        if (enMarcha && calculado != null) {
          ultimaQueda = { minutos: calculado, llegada: horaLlegada(new Date(reloj + calculado * 60000)) };
          quedaIgual.value = calculado;
        } else if (!ultimaQueda) {
          // recién empezado y aún sin medir: el tiempo del servicio, congelado desde ya
          ultimaQueda = { minutos: base, llegada: horaLlegada(new Date(reloj + base * 60000)) };
        }
        return ultimaQueda;
      }
      // Sin recorrido en marcha no hay a qué velocidad ir: vale el cálculo del servicio,
      // que no envejece aunque pases un rato con la app abierta.
      minutos = Math.max(0, Math.round(Number(r.minutos) || 0));
      return { minutos, llegada: horaLlegada(new Date(reloj + minutos * 60000)) };
    });


    /** Congela la estimación mientras estás parada (la llaman los textos de abajo). */
    let quedaAvance = { value: null };   // km con los que se hizo la última estimación

    function recuerdaQueda(q) {
      if (!q) return;
      // solo se guarda lo estimado con el cuerpo en marcha, no lo congelado
      if ((estado.velActual || 0) > 2 && (estado.tiempoMovimiento || 0) >= 15000) {
        quedaIgual.value = q.minutos;
        quedaAvance.value = estado.km || 0;
      }
    }

    /** Lo que falta de ruta en kilómetros (para la píldora y el detalle). */
    const textoFaltaKm = computed(() => {
      const r = destino.ruta;
      if (!r) return '';
      // solo cuando hay recorrido en marcha: sin grabar, «falta» es la ruta entera
      const falta = estado.grabando
        ? Math.max(0, Number(r.km) - kmDeLaRuta.value)
        : Number(r.km);
      return `faltan ${kms(falta)} km`;
    });

    /* -------------------------------------------- un punto marcado en el mapa */
    /* Se marca manteniendo pulsado el mapa (o con «Marcar en el mapa» y tocando).
       Da igual si es una calle sin nombre o un sitio que no sale en el buscador:
       desde ahí se calcula la ruta o se guarda como favorito con su nombre. */

    let marcadorPunto = null;
    let pintadaAntes = false;   // la ruta ya se ha pintado alguna vez (informativo)

    function quitarMarcadorPunto() {
      if (marcadorPunto && mapa) {
        try { mapa.removeLayer(marcadorPunto); } catch { /* ya no estaba */ }
      }
      marcadorPunto = null;
    }

    function pintarPunto() {
      quitarMarcadorPunto();
      if (!mapa || !destino.punto) return;
      marcadorPunto = L.circleMarker([destino.punto.lat, destino.punto.lon], {
        radius: 9, color: '#fff', weight: 3, fillColor: COLOR.punto, fillOpacity: 1,
      }).addTo(mapa);
    }

    function marcarPunto(latlng) {
      const lat = Number(latlng?.lat ?? latlng?.latitude);
      const lon = Number(latlng?.lng ?? latlng?.lon ?? latlng?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      ui.destino = false;
      ui.pasos = false;
      ui.radial = false;
      ui.marcando = false;
      destino.punto = { lat, lon };
      destino.puntoNombre = 'Punto en el mapa';
      destino.puntoDireccion = '';
      pintarPunto();
      ui.punto = true;
      aviso('');
      // la dirección, si el servicio la sabe; si no, se queda con las coordenadas
      API.pedir(`/api/reves?lat=${lat}&lon=${lon}`)
        .then(({ sitio }) => {
          if (!destino.punto || destino.punto.lat !== lat || destino.punto.lon !== lon) return;
          destino.puntoNombre = sitio?.nombre || destino.puntoNombre;
          destino.puntoDireccion = sitio?.direccion || '';
        })
        .catch(() => undefined);
    }

    function armarMarcado() {
      ui.destino = false;
      ui.punto = false;
      ui.marcando = true;
      aviso('Toca el mapa donde quieras ir (o mantén pulsado en cualquier momento).', 'info', 7);
    }

    function irAlPunto() {
      if (!destino.punto) return;
      const sitio = {
        nombre: destino.puntoNombre || 'Punto en el mapa',
        direccion: destino.puntoDireccion,
        lat: destino.punto.lat,
        lon: destino.punto.lon,
      };
      ui.punto = false;
      quitarMarcadorPunto();
      elegirDestino(sitio, { encuadrar: true });
    }

    function guardarPunto() {
      if (!destino.punto) return;
      const sitio = {
        nombre: destino.puntoNombre || '',
        direccion: destino.puntoDireccion,
        lat: destino.punto.lat,
        lon: destino.punto.lon,
      };
      ui.punto = false;
      quitarMarcadorPunto();
      guardarFavorito(sitio);
    }

    function quitarPunto() {
      ui.punto = false;
      destino.punto = null;
      destino.puntoNombre = '';
      destino.puntoDireccion = '';
      quitarMarcadorPunto();
    }

    /* ------------------------------------------------ brújula: norte o sigue la ruta */
    /* Dos modos, como en un navegador de coche:
       · «norte»: el norte arriba (el mapa normal);
       · «sigue»: el mapa gira para que el tramo que tienes delante quede de frente.
       El giro se aplica al contenedor del mapa con una transformación CSS, sin animación
       (girar un mapa animado se atropella con el arrastre de Leaflet). */

    const aplicaRumbo = () => {
      const cont = document.getElementById('mapa');
      if (!cont) return;
      const clase = cont.classList;
      clase.toggle('sigue', ui.rumbo === 'sigue');
      clase.toggle('norte', ui.rumbo !== 'sigue');
      const texto = ui.rumbo === 'sigue'
        ? `rotate(${Math.round(Number(ui.brújula) || 0)}deg)`   // el contenedor ya viene agrandado
        : '';
      cont.style.transform = texto;
      cont.style.transformOrigin = '50% 50%';
      // referencia del giro aplicado (lo lee la prueba): el mismo número que rota el mapa
      cont.dataset.giro = ui.rumbo === 'sigue' ? String(Math.round(Number(ui.brújula) || 0)) : '';
    };

    /** Rumbo del movimiento real (desde los últimos puntos del GPS). 0 = norte. */
    function rumboMovimiento(p = null) {
      const n = puntos.length;
      if (n < 2) return null;
      // el punto actual contra uno anterior con algo de recorrido (se salta el ruido parado)
      const b = p || puntos[n - 1];
      let a = null;
      for (let i = n - 2; i >= 0 && i >= n - 15; i--) {
        const cand = puntos[i];
        if (haversine(cand, b) >= 5) { a = cand; break; }
      }
      if (!a) {
        a = puntos[Math.max(0, n - 2)];
        if (haversine(a, b) < 3) return null;   // parado: no hay dirección
      }
      const rad = Math.PI / 180;
      const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
      const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad)
        - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
      return Math.round((Math.atan2(y, x) / rad + 360) % 360);
    }

    function actualizaRumbo(p) {
      // El giro se calcula SIEMPRE con el movimiento real del GPS (punto actual contra el
      // anterior), nunca con la geometría de la ruta: al recalcular la ruta el mapa daba un
      // volantazo y mareaba. Si ella se desvía de la ruta propuesta, el mapa sigue hacia
      // donde va de verdad, que es lo que quiere ver.
      const rumbo = rumboMovimiento(p);
      if (rumbo != null) ui.brújula = Math.round(-rumbo);
      aplicaRumbo();
    }

    /** El botón «N»: norte arriba, siempre. */
    function rumboNorte() {
      ui.rumbo = 'norte';
      aplicaRumbo();
      aviso('Norte arriba.', 'info', 2);
    }
    /** El botón de la flecha: el mapa gira para que la ruta vaya de frente. */
    function rumboSigue() {
      ui.rumbo = 'sigue';
      actualizaRumbo();
      if (destino.ruta) {
        aviso('Sigue la ruta: el mapa gira para llevarla de frente.', 'info', 3);
        return;
      }
      aviso(estado.grabando
        ? 'Sigue tu dirección: el mapa gira según hacia dónde vas.'
        : 'Dale a Comenzar y el mapa girará según hacia dónde vayas.', 'info', 4);
    }

    /** El único botón: alterna entre norte arriba y seguir (la ruta o tu dirección). */
    function alternarRumbo() {
      if (ui.rumbo === 'sigue') { rumboNorte(); return; }
      rumboSigue();
    }

    /* ---------------------------------------------- zoom (botones flotantes propios)
       Los controles de Leaflet van dentro del mapa y se giran con él (quedaban tumbados en
       modo «sigue»): se quitan y se usan dos botones de la interfaz, que llaman a la API
       del mapa por JavaScript y se quedan derechos siempre. */
    const zoom = () => Number(mapa?.getZoom?.() ?? 0);
    function zoomMas() {
      if (!mapa) return;
      try { mapa.setZoom(Math.min(zoom() + 1, 19)); } catch { /* mapa sin zoom todavía */ }
      destino.nivelZoom = zoom();
    }
    function zoomMenos() {
      if (!mapa) return;
      try { mapa.setZoom(Math.max(zoom() - 1, 3)); } catch { /* mapa sin zoom todavía */ }
      destino.nivelZoom = zoom();
    }

    /* ------------------------------------------------------------ mapa */
    function pintaMapa() {
      mapa = L.map('mapa', { zoomControl: false, attributionControl: true }).setView([39.4699, -0.3763], 13);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© Colaboradores de <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(mapa);
      /* Paneles del mapa: la ruta (halo + línea) va en su propio panel, por debajo del
         panel «overlay» donde se dibuja el recorrido grabado (línea y punto verdes). Así
         el trayecto que estás haciendo siempre queda por encima y se ve entero. */
      if (typeof mapa.createPane === 'function') {
        try {
          if (!document.querySelector('.leaflet-pane-ruta')) {
            const panelRuta = mapa.createPane('ruta');
            // `.leaflet-pane` del CSS pone z-index 400 con la misma especificidad y hay que
            // ganarle: `!important` en el estilo del propio panel. La ruta va justo por
            // encima del mapa base pero por debajo de todo lo demás.
            panelRuta.style.setProperty('z-index', '450', 'important');
          }
          if (!document.querySelector('.leaflet-pane-recorrido')) {
            const panelRec = mapa.createPane('recorrido');
            // el trayecto grabado, en un panel por encima: el verde siempre se ve entero
            panelRec.style.setProperty('z-index', '470', 'important');
          }
        } catch { /* Leaflet viejo: se dibuja en el panel normal */ }
      }
      mapa.on?.('click', (e) => {
        if (ui.marcando) {
          ui.marcando = false;
          marcarPunto(e?.latlng);
          return;
        }
        ui.radial = false;
      });
      // en el móvil, mantener pulsado el mapa dispara «contextmenu»: mismo gesto para marcar
      mapa.on?.('contextmenu', (e) => marcarPunto(e?.latlng));
      window.addEventListener('resize', () => mapa.invalidateSize?.());
      window.addEventListener('orientationchange', () => setTimeout(() => mapa.invalidateSize?.(), 300));
      setTimeout(() => mapa.invalidateSize?.(), 0);
    }

    /* ------------------------------------------------------------ GPS */

    /* Hueco de GPS tolerable dentro de un mismo intervalo (ms). Si entre dos puntos pasa más,
       el intervalo se corta: cuenta hasta aquí para la media y el resto se descarta, porque
       en ese rato el móvil estuvo sin señal (otra ventana, pantalla bloqueada, túnel) y nadie
       sabe qué se recorrió. Sin esto, todo ese hueco se cobraba como si hubieras ido a la
       velocidad del salto, y la media se iba a 70 km/h. */
    const HUECO_MAX_MS = 120000;

    /* Diferencia mínima entre los dos relojes (sistema y GPS) para dar el intervalo por bueno
       cuando solo uno de los dos tiene sentido. */
    const DESACUERDO_MAX_MS = 5000;

    /** Tiempo (ms) del intervalo entre dos puntos, medido con el reloj del sistema.
     *
     *  Se comparan las DOS diferencias: la de las marcas del sistema (que es la que manda) y
     *  la de las marcas del GPS. Deben coincidir. Si no coinciden —el navegador dejó de
     *  entregar posiciones y al volver trae el salto con la marca del GPS casi igual a la
     *  anterior—, el intervalo no vale como velocidad: es un hueco.
     */
    function msIntervalo(ultimo, p) {
      const ms = Math.max(100, (p.t - ultimo.t) || 0);
      return { ms, hueco: ms > HUECO_MAX_MS };
    }
    function alPunto(pos) {
      /* El instante de un punto se toma del RELOJ DEL SISTEMA, no de `pos.timestamp`.
         La marca del GPS puede venir atrasada, repetida o con el salto que pega al volver de
         segundo plano, y con ella los intervalos salían de un segundo: la media se disparaba
         a 70 km/h. Con `Date.now()` al recibirlo, un hueco de GPS se mide como lo que es. */
      const ahoraSistema = Date.now();
      const p = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        t: ahoraSistema,
        tGps: pos.timestamp || ahoraSistema,
        acc: pos.coords.accuracy ?? 999,
        v: pos.coords.speed,
      };
      const ultimo = puntos[puntos.length - 1];
      puntos.push(p);
      /* Distancia: se suma cada tramo entre dos puntos seguidos.
         Antes exigía `dt > 1` (más de un segundo) y la mayoría de los móviles dan una
         posición cada segundo justo, así que se descartaban casi todos los tramos y la
         distancia salía a un tercio de la real. Ahora basta con 0,2 s, y en vez de un
         umbral fijo se descarta solo lo imposible: saltos de más de 130 km/h y ruido
         de menos de 30 cm. */
      // el intervalo se mide con el reloj: si hubo un hueco largo de GPS no hay velocidad válida
      const int_ = ultimo ? msIntervalo(ultimo, p) : { ms: 0, hueco: false };
      const dt = int_.ms / 1000;
      if (ultimo && dt >= 0.2 && p.acc <= 50 && ultimo.acc <= 50) {
        const d = haversine(ultimo, p);
        const velSeg = int_.hueco ? Infinity : d / (int_.ms / 1000);
        // 1 m de mínimo: con el móvil quieto la posición baila medio metro y eso,
        // sumado segundo a segundo, inventaba metros sin moverte.
        const tope = TOPE_SEG[estado.modo] ?? 25;
        const saltoCreible = velSeg <= tope;
        if (d >= 1 && saltoCreible) estado.km += d / 1000;
        // tiempo EN MOVIMIENTO: solo cuenta el intervalo si el recorrido avanza de verdad
        // (los puntos de un semáforo no suman, por eso la media ya no se hunde parada)
        /* Tiempo en movimiento: se cuenta el intervalo COMPLETO si de verdad avanza (a más
           de 1,8 km/h), con un tope de 30 s por si el GPS se quedó sin señal un rato. Antes
           se recortaba a 3 s por intervalo y, cuando el móvil daba una posición cada 5 s,
           se perdía tiempo real: la media salía más alta que la velocidad punta. */
        if (d >= UMBRAL_MOVIMIENTO_M && velSeg >= VEL_MOVIMIENTO_MS) {
          // el tiempo que se cobra es el del reloj, con el mismo tope que la distancia
          estado.tiempoMovimiento = (estado.tiempoMovimiento || 0) + Math.min(int_.ms, 30000);
          const kmSeg = int_.hueco ? Math.min(d / 1000, (TOPE_SEG[estado.modo] ?? 22) * 30 / 1000) : d / 1000;
          estado.kmMovimiento = (estado.kmMovimiento || 0) + kmSeg;
        }
        // gasto del intervalo: quieta = estar de pie; en marcha = MET de su velocidad real
        if (estado.peso > 0) {
          const horasSeg = Math.min(int_.ms, TOPE_INTERVALO_MS) / 3600000;
          const vSeg = (d >= UMBRAL_MOVIMIENTO_M && !int_.hueco) ? Math.min(velSeg * 3.6, 60) : 0;
          const mSeg = vSeg < 1 ? MET_PARADO : met(estado.modo, vSeg, estado.asistencia);
          estado.kcalTramo = (estado.kcalTramo || 0) + mSeg * estado.peso * horasSeg;
        }
      }
      /* Velocidad en vivo. La que da el GPS en `speed` es de fiar en carretera abierta; en
         bici de montaña, entre árboles y con cambios de ritmo, salta mucho, así que se
         suaviza. El suavizado va por TIEMPO, no por número de puntos: antes era un 0,6/0,4
         fijo que se quedaba atrás al cambiar de ritmo y no dejaba pasar de ~23 km/h.
         Si el GPS no trae `speed`, se mide con la distancia entre las dos posiciones. */
      let v = null;
      // igual que en la distancia: el intervalo se mide con el reloj y un hueco largo no da velocidad
      if (ultimo && dt >= 0.2 && dt <= 10 && !int_.hueco) {
        const dSeg = haversine(ultimo, p);
        const topeSeg = (TOPE_SEG[estado.modo] ?? 25) * 3.6;
        const vSeg = (dSeg / (int_.ms / 1000)) * 3.6;
        // un salto de posición no es una velocidad: si no es creíble, no se tiene en cuenta
        if (vSeg <= topeSeg) {
          velRecientes.push(vSeg);
          if (velRecientes.length > 3) velRecientes.shift();
        }
      }
      if (velRecientes.length) {
        // mediana de los últimos 3: un pico aislado del GPS no mueve la aguja
        const orden = [...velRecientes].sort((a, b) => a - b);
        v = orden[Math.floor(orden.length / 2)];
      } else if (p.v != null && p.v >= 0 && p.v * 3.6 <= (TOPE_SEG[estado.modo] ?? 25) * 3.6) {
        v = p.v * 3.6;
      }
      if (v != null && Number.isFinite(v)) {
        const alfa = Math.min(0.6, Math.max(0.15, (p.t - (estado.velT || p.t)) / 6000));
        estado.velActual = estado.velActual
          ? estado.velActual + alfa * (v - estado.velActual)
          : v;
        estado.velT = p.t;
      }

      if (mapa) {
        if (!lineas) {
          // el trayecto grabado va SIEMPRE en el panel de arriba (`recorrido`, 470):
          // el verde tiene que verse por encima de la ruta azul, pase lo que pase
          lineas = L.polyline([], { color: COLOR.grabado, weight: 5, pane: 'recorrido' }).addTo(mapa);
        }
        lineas.addLatLng([p.lat, p.lon]);
        if (puntos.length % 5 === 1 || puntos.length === 1) {
          if (!marcador) {
            marcador = L.circleMarker([p.lat, p.lon], {
              radius: 7, color: '#fff', fillColor: COLOR.grabado, fillOpacity: 1, weight: 2,
            }).addTo(mapa);
          } else marcador.setLatLng([p.lat, p.lon]);
          mapa.panTo([p.lat, p.lon]);
        }
      }
      estado.ahora = Date.now();
      quizaRecalcular(p);
      if (destino.ruta) avanzaPorRuta(p);
      actualizaRumbo(p);   // el rumbo se refresca siempre; se usa al pasar a «sigue»
      historialVel.push({ t: p.t, reloj: estado.ahora, km: estado.km });
      if (historialVel.length > 400) historialVel.shift();
    }

    /* -------------------------------------------------- candado de pantalla
       Con la bici de montaña el móvil va en el bolso y la pantalla tiene que quedarse
       encendida (si se bloquea, el navegador deja de dar el GPS). El problema es que
       cualquier roce en el bolso toca la interfaz. Este candado no bloquea el móvil: tapa
       la aplicación para que ningún toque haga nada, y se quita manteniendo pulsado 2 s
       (con el anillo que se va llenando alrededor del botón). */
    const BLOQUEO_MS = 2000;
    /* El anillo aparece con un fundido de ~120 ms; si el conteo arranca a la vez, la primera
       imagen que se ve ya lleva un trozo pintado y parece empezado. Se espera ese arranque
       (con el anillo ya visible pero vacío) y luego cuentan los 2 s: en total ~2,13 s. */
    const ARRANQUE_ANILLO_MS = 130;
    let bloqueoTimer = null;
    let destelloTimer = null;
    let ultimoDesbloqueo = 0;   // evita que el clic que sigue al desbloqueo vuelva a bloquear

    /** La marca en el contenedor: con ella ningún elemento acepta toques (ver estilos.css).
        No se puede poner con `:class` en #app porque es el propio punto de montaje: Vue
        toma su contenido como plantilla y los atributos del contenedor no se renderizan. */
    function marcaBloqueo() {
      document.getElementById('app')?.classList.toggle('bloqueada', ui.bloqueado);
    }

    function destelloCandado() {
      ui.destello = true;
      clearTimeout(destelloTimer);
      destelloTimer = setTimeout(() => { ui.destello = false; }, 450);
    }

    /** Al tocar la pantalla bloqueada: solo un parpadeo que recuerda que está bloqueada. */
    function recordarBloqueo() {
      if (ui.bloqueado) destelloCandado();
    }

    /** Un toque corto con la pantalla libre la bloquea. */
    function alternarBloqueo() {
      if (ui.bloqueado) return;                              // desbloquear exige mantener pulsado
      if (Date.now() - ultimoDesbloqueo < 700) return;        // el clic que cierra la pulsación larga
      ui.bloqueado = true;
      ui.progreso = 0;
      marcaBloqueo();
      // se cierran las hojas abiertas para dejar el mapa limpio mientras va en el bolso
      ui.destino = false; ui.ajustes = false; ui.historial = false;
      ui.radial = false; ui.marcando = false; ui.pasos = false; ui.punto = false;
      destelloCandado();               // sin toast: el candado al centro y la pantalla atenuada ya lo dicen
    }

    function pulsarCandado(e) {
      if (!ui.bloqueado) return;         // con la pantalla libre, el toque lo gestiona el clic
      if (e && e.preventDefault) e.preventDefault();
      cancelarPulsacion();
      const inicio = performance.now() + ARRANQUE_ANILLO_MS;   // los 2 s cuentan tras el fundido
      ui.progreso = 0;
      bloqueoTimer = setInterval(() => {
        const p = Math.min(1, Math.max(0, (performance.now() - inicio) / BLOQUEO_MS));
        ui.progreso = p;
        if (p >= 1) { cancelarPulsacion(); desbloquear(); }
      }, 30);
    }

    function cancelarPulsacion() {
      if (bloqueoTimer) { clearInterval(bloqueoTimer); bloqueoTimer = null; }
      ui.progreso = 0;
    }

    /** Suelta antes de los 2 s: no pasa nada y el anillo vuelve a cero. */
    function soltarCandado() {
      if (!ui.bloqueado || ui.progreso >= 1) return;
      cancelarPulsacion();
      destelloCandado();
    }

    function desbloquear() {
      ui.bloqueado = false;
      ui.progreso = 0;
      ultimoDesbloqueo = Date.now();
      marcaBloqueo();
      destelloCandado();               // sin toast: se ve al volver el mapa y el botón a su sitio
    }

    // reloj de la grabación en marcha (y del tiempo que queda de la ruta)
    setInterval(() => {
      if (estado.grabando) estado.ahora = Date.now();
      ui.horaVivo = Date.now();
    }, 1000);

    /* -------------------------------------------------- segundo plano */
    async function pedirWakeLock() {
      try {
        if ('wakeLock' in navigator) {
          wakeLock = await navigator.wakeLock.request('screen');
          wakeLock.addEventListener('release', () => { wakeLock = null; });
        }
      } catch { /* sin permiso o sin soporte: se sigue igual */ }
    }
    async function soltarWakeLock() {
      try { await wakeLock?.release(); } catch { /* ya estaba libre */ }
      wakeLock = null;
    }

    /** Lo que no puede perderse si la app se va al fondo y vuelve: el recorrido, la ruta
     *  que llevabas, el modo del mapa (norte / girando), el zoom y dónde estaba la vista. */
    function copiaEnCurso(extra = {}) {
      let vista = null;
      try {
        const c = mapa?.getCenter?.();
        vista = c ? { lat: c.lat, lon: c.lng ?? c.lon, zoom: mapa.getZoom?.() } : null;
      } catch { vista = null; }
      try {
        localStorage.setItem(CLAVE_EN_CURSO, JSON.stringify({
          modo: estado.modo, asistencia: estado.asistencia, km: estado.km,
          inicio: estado.inicio, puntos: puntos.slice(-600), tramos: estado.tramos,
          inicioTramo, guardado: Date.now(),
          // sin esto, al continuar la media arrancaba de cero y salía la del reloj
          tiempoMovimiento: estado.tiempoMovimiento, kmMovimiento: estado.kmMovimiento,
          // contexto de la app tal como estaba
          rumbo: ui.rumbo,
          kmDeLaRuta: kmDeLaRuta.value,
          brujula: ui.brújula,      // sin tilde: las claves se escriben sin acentos
          vista,
          ruta: destino.ruta ? {
            ...destino.ruta,
            // los puntos de la ruta no hacen falta si se puede volver a pedir, pero son
            // lo que permite pintarla al instante sin esperar al servicio
            puntos: (destino.ruta.puntos || []).slice(0, 3000),
            sitio: destino.ruta.sitio,
          } : null,
          ...extra,
        }));
      } catch { /* sin espacio */ }
    }

    setInterval(() => {
      if (!estado.grabando) return;
      copiaEnCurso();
      // latido: mientras grabes, otra pestaña sabe que estás aquí y no ofrece «seguir»
      try {
        localStorage.setItem('quemo.viva', JSON.stringify({ id: window.__quemoId, latido: Date.now() }));
      } catch { /* sin espacio */ }
    }, 5000);

    /* Descargar la página NO termina el recorrido: queda suspendido para continuarlo.
       Ver un WhatsApp solo la oculta, y entonces no se toca nada. */
    function suspender() {
      if (!estado.grabando) return;
      navigator.geolocation.clearWatch(watchId);
      soltarWakeLock();
      estado.grabando = false;
      copiaEnCurso({ suspendido: true });
    }
    window.addEventListener('pagehide', suspender);
    window.addEventListener('beforeunload', suspender);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (estado.grabando) copiaEnCurso();
        return;
      }
      if (!estado.grabando) return;
      if (!wakeLock) pedirWakeLock();
      if (navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
        watchId = navigator.geolocation.watchPosition(alPunto, errorGps, {
          enableHighAccuracy: true, maximumAge: 3000, timeout: 15000,
        });
      }
      estado.ahora = Date.now();
    });

    /* --------------------------------------------------- comenzar / parar */
    function comenzar() {
      if (!(estado.peso > 0)) {
        ui.ajustes = true;
        aviso('Antes de empezar, pon tu peso: sin él no puedo calcular las calorías.', 'alerta');
        ui.pesoNota = 'Sin peso no hay calorías.';
        return;
      }
      ui.ajustes = false;
      ui.historial = false;
      ui.radial = false;
      ui.destino = false;
      ui.marcando = false;
      quitarPunto();
      puntos.length = 0;
      estado.km = 0;
      estado.velActual = 0;
      estado.velT = 0;
      velRecientes.length = 0;
      quedaIgual.value = null;
      estado.tiempoMovimiento = 0;   // solo corre mientras el GPS marca avance
      estado.kmMovimiento = 0;
      estado.kcalTramo = 0;
      estado.tramos = [];
      inicioTramo = Date.now();
      estado.inicio = inicioTramo;
      estado.ahora = estado.inicio;
      estado.grabando = true;
      if (lineas && mapa) { mapa.removeLayer(lineas); lineas = null; }
      if (marcador && mapa) { mapa.removeLayer(marcador); marcador = null; }
      aviso('');
      watchId = navigator.geolocation.watchPosition(alPunto, errorGps, {
        enableHighAccuracy: true, maximumAge: 3000, timeout: 15000,
      });
      pedirWakeLock();
    }

    function errorGps(err) {
      aviso(`GPS: ${err.message}. Si tarda, sal a cielo abierto o revisa los permisos.`, 'info', 6);
    }

    function ficha(km, inicioMs, finMs, extra = {}) {
      const dur = Math.max(finMs - inicioMs, 0);
      const horas = dur / 3600000;
      /* La media del recorrido es km / tiempo EN MOVIMIENTO (el mismo número que se ve en
         pantalla mientras grabas), no km / reloj: contando los semáforos salía una media
         más baja que la que estabas viendo y no cuadraba con nada. */
      const tMov = estado.tiempoMovimiento || 0;
      const kmMov = estado.kmMovimiento || 0;
      const v = tMov > 10000 && kmMov > 0
        ? kmMov / (tMov / 3600000)
        : (horas > 0 ? km / horas : 0);
      return {
        modo: estado.modo,
        asistencia: estado.modo === 'electrica' ? estado.asistencia : null,
        // el dibujo completo del recorrido y las modalidades por las que pasó
        puntos: puntos.map((p) => ({ lat: p.lat, lon: p.lon, t: p.t, acc: p.acc, v: p.v })),
        tramos: estado.tramos.map((x) => ({ ...x })),
        km: Math.round(km * 100) / 100,
        minutos: Math.max(Math.round(dur / 60000), dur >= 45000 ? 1 : 0),
        // el gasto ya viene sumado intervalo a intervalo en los tramos; si no hubiera
        // tramos (recorrido sin puntos) se cae al modelo por velocidad media
        kcal: estado.tramos.length
          ? Math.round(estado.tramos.reduce((s, x) => s + (Number(x.kcal) || 0), 0))
          : Math.round(met(estado.modo, v, estado.asistencia) * (estado.peso || 0) * horas),
        inicio: new Date(inicioMs).toISOString(),
        fin: new Date(finMs).toISOString(),
        velocidadMedia: Math.round(v * 10) / 10,
        fuente: 'gps',
        // el número de puntos va dentro del propio dibujo (antes esta clave lo pisaba
        // con un contador y MongoDB se quedaba sin coordenadas)
        ...extra,
      };
    }

    /** Quita del mapa el trazo verde del recorrido y su punto (al empezar y al terminar). */
    function borraTrazo() {
      if (lineas && mapa) { try { mapa.removeLayer(lineas); } catch { /* ya fuera */ } }
      lineas = null;
      if (marcador && mapa) { try { mapa.removeLayer(marcador); } catch { /* ya fuera */ } }
      marcador = null;
    }

    async function parar() {
      if (!estado.grabando) return;
      navigator.geolocation.clearWatch(watchId);
      soltarWakeLock();
      estado.grabando = false;
      const fin = Date.now();
      const dur = fin - estado.inicio;
      try { localStorage.removeItem(CLAVE_EN_CURSO); } catch { /* nada */ }
      if (!(estado.km > 0.05) || dur < 30000) {
        aviso('Ruta demasiado corta (menos de 50 m o 30 s): no se ha guardado.', 'alerta');
        borraTrazo();          // tampoco se queda pintado lo que no se ha guardado
        puntos.length = 0;
        return;
      }
      // cierra el tramo en curso para que el dibujo y los tramos cuadren con el total
      const kmUlt = Math.max(0, estado.km - kmTramos.value);
      const minUlt = Math.max(0, (fin - inicioTramo) / 60000);
      if (minUlt > 0) {
        estado.tramos.push({
          modo: estado.modo,
          asistencia: estado.modo === 'electrica' ? estado.asistencia : null,
          desde: inicioTramo, hasta: fin,
          km: Math.round(kmUlt * 100) / 100,
          minutos: Math.round(minUlt * 10) / 10,
          kcal: Math.round(estado.kcalTramo || 0),
        });
      }
      const act = ficha(estado.km, estado.inicio, fin);
      await guardar(act);
      refrescaHoy();
      // el total del botón Historial necesita la lista cargada, no solo el día de hoy
      await cargarHistorial({ mas: false });
      borraTrazo();            // el recorrido ya está guardado: el mapa se limpia
      puntos.length = 0;
      estado.tramos = [];
      estado.km = 0;
      estado.velActual = 0;
    }

    async function guardar(act) {
      try {
        if (ALM.nombre === 'remoto' && !ALM.remoto?.conectado) {
          throw new Error('tu remoteStorage no está conectado: lo guardo cuando vuelva');
        }
        const res = await ALM.guardarActividad(act);
        aviso(`✅ Guardado: ${res.actividad.linea}`, 'info', 5);
      } catch (err) {
        estado.cola.push(act);
        localStorage.setItem('quemo.cola', JSON.stringify(estado.cola));
        if (/sin peso/i.test(err.message)) {
          ui.ajustes = true;
          aviso('Falta tu peso para calcular las calorías: ponlo y se guardará solo.', 'alerta');
        } else {
          aviso(`⚠️ No pude guardar (${err.message}). Queda en cola.`, 'alerta');
        }
      }
    }

    async function vaciarCola() {
      if (!estado.cola.length) return;
      const quedan = [];
      for (const act of estado.cola) {
        try {
          await ALM.guardarActividad(act);
        } catch { quedan.push(act); }
      }
      estado.cola = quedan;
      localStorage.setItem('quemo.cola', JSON.stringify(quedan));
      if (!quedan.length) refrescaHoy();
    }
    window.addEventListener('online', vaciarCola);
    setInterval(vaciarCola, 120000);

    /* ------------------------------------------------------ historial */
    async function refrescaHoy() {
      try {
        // SOLO las de hoy: pedirlas todas llenaba «hoy» con el historial entero
        const dia = hoyDe();
        const actividades = await ALM.actividades(dia);
        estado.hoy = (actividades || []).filter((a) => diaDe(a) === dia);
        // y el historial, para que el total del botón no se quede viejo tras un recorrido
        if (estado.historialCargado) await cargarHistorial({ mas: false });
      } catch { /* offline: se queda lo que hubiera */ }
    }

    /** Devuelve ruta, rumbo, zoom y vista tal como estaban al suspenderse. */
    function restauraContexto(datos) {
      try {
        // ruta: se pinta al instante con los puntos guardados (y en cuanto haya red se
        // puede recalcular sola si te has alejado, como siempre)
        if (datos?.ruta?.puntos?.length) {
          destino.ruta = datos.ruta;
          const total = Number(datos.ruta.km) || 0;
          /* Si lo guardado ya "gastaba" la ruta entera, el cálculo daba 0 minutos y salía
             «llegas ya» con medio camino por delante. Se acota a lo que tiene sentido y, si
             no queda margen, se empieza de cero: el tiempo lo vuelve a dar el servicio. */
          const guardado = Number(datos.kmDeLaRuta) || 0;
          kmDeLaRuta.value = guardado < total - 0.02 ? guardado : 0;
          const p0 = (datos.puntos || [])[0];
          ultimoPuntoRuta = p0 ? { lat: p0.lat, lon: p0.lon } : null;
          // la estimación congelada de antes del corte no vale para la ruta restaurada
          ultimaQueda = null;
          quedaIgual.value = null;
          quedaAvance.value = null;
          pintarRuta(false);
        }
        if (datos?.rumbo === 'sigue') {
          ui.rumbo = 'sigue';
          ui.brújula = Number(datos.brujula) || 0;
          aplicaRumbo();
        } else if (datos?.rumbo === 'norte') {
          ui.rumbo = 'norte';
          aplicaRumbo();
        }
        const v = datos?.vista;
        if (v && Number.isFinite(Number(v.lat)) && mapa?.setView) {
          mapa.setView([Number(v.lat), Number(v.lon)], Number(v.zoom) || 15, { animate: false });
        }
      } catch { /* si algo no cuadra, se sigue con lo que haya */ }
    }

    /* ------------------------------------------------ recorrido pendiente */
    /* ¿Hay otra pestaña de la app con el recorrido en marcha? Se pregunta por localStorage
       (funciona también si abriste la app en otra pestaña sin querer). */
    function pestanaViva() {
      const yo = window.__quemoId;
      try {
        const otro = JSON.parse(localStorage.getItem('quemo.viva') || 'null');
        return !!(otro && otro.id !== yo && Date.now() - Number(otro.latido || 0) < 15000);
      } catch { return false; }
    }

    let appLista = false;   // no tocar la copia hasta que el montaje haya terminado
    function ofrecerRecuperar() {
      if (!appLista) {
        // Una segunda pestaña (o una recarga rápida) no debe tirar la copia buena: se espera
        // a que el montaje termine, que es cuando la app ha escrito su propio estado.
        setTimeout(() => { appLista = true; ofrecerRecuperar(); }, 800);
        return;
      }
      let bruto = null;
      try { bruto = JSON.parse(localStorage.getItem(CLAVE_EN_CURSO) || 'null'); } catch { bruto = null; }
      // Si la app está abierta en otra pestaña y grabando, esa copia es la buena: la guardada
      // aquí puede ser de antes (o quedar a medias) y no se debe ofrecer ni borrar.
      if (pestanaViva()) {
        try { bruto = JSON.parse(localStorage.getItem(CLAVE_EN_CURSO) || 'null'); } catch { bruto = null; }
      }
      // una copia sin datos útiles se tira; pero si suena a copia buena a medias (por ejemplo,
      // el montaje la reescribió antes de leerla), se deja para la próxima
      if (!bruto || !(bruto.km >= 0.05)) {
        const pareceNueva = bruto && Number(bruto.guardado) && Date.now() - Number(bruto.guardado) < 60000;
        if (!pareceNueva) {
          try { localStorage.removeItem(CLAVE_EN_CURSO); } catch { /* nada */ }
        }
        return;
      }
      recuperable = bruto;
      const hora = new Date(bruto.inicio).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      const mins = Math.max(1, Math.round((Date.now() - new Date(bruto.inicio).getTime()) / 60000));
      ui.rcDatos = `${num(bruto.km, 2)} km · desde las ${hora} (${mins} min). `
        + '¿Seguimos, lo guardamos ya o lo tiramos?';
      ui.recuperar = true;
    }

    function seguirRecuperado() {
      if (!recuperable) return;
      setModo(recuperable.modo, recuperable.asistencia || 'media');
      estado.km = Number(recuperable.km) || 0;
      estado.inicio = new Date(recuperable.inicio).getTime();
      estado.ahora = estado.inicio;
      estado.tiempoMovimiento = Number(recuperable.tiempoMovimiento) || 0;
      estado.kmMovimiento = Number(recuperable.kmMovimiento) || 0;
      puntos.length = 0;
      (recuperable.puntos || []).forEach((p) => puntos.push(p));
      estado.tramos = recuperable.tramos || [];
      inicioTramo = recuperable.inicioTramo || Date.now();
      estado.velActual = 0;
      ui.recuperar = false;
      estado.grabando = true;
      /* Se vuelve a lo que estabas mirando: la ruta que llevabas, el mapa girado o con el
         norte arriba, el zoom y el sitio donde tenías la vista. Antes se restauraba solo el
         recorrido y te dejaba sin ruta y con el mapa en otra parte. */
      restauraContexto(recuperable);
      /* Y se refresca la ruta desde la última posición conocida: la copia puede tener el
         cálculo de hace un rato (o de antes del corte) y el tiempo de llegada se quedaba
         clavado o en «llegas ya». En silencio, sin mover el mapa. */
      const sitio = destino.ruta?.sitio;
      if (sitio) {
        const ult = puntos.length ? { lat: puntos.at(-1).lat, lon: puntos.at(-1).lon } : null;
        elegirDestino(sitio, { desde: ult, silencioso: true });
      }
      watchId = navigator.geolocation.watchPosition(alPunto, errorGps, {
        enableHighAccuracy: true, maximumAge: 3000, timeout: 15000,
      });
      pedirWakeLock();
      aviso('Sigo el recorrido donde lo dejaste.', 'info', 5);
    }

    async function guardarRecuperado() {
      if (!recuperable) return;
      const bruto = recuperable;
      ui.recuperar = false;
      setModo(bruto.modo, bruto.asistencia || 'media');
      puntos.length = 0;
      (bruto.puntos || []).forEach((p) => puntos.push(p));
      const fin = bruto.guardado || Date.now();
      try { localStorage.removeItem(CLAVE_EN_CURSO); } catch { /* nada */ }
      await guardar(ficha(Number(bruto.km) || 0, new Date(bruto.inicio).getTime(), fin, {
        fuente: 'recuperado',
      }));
      puntos.length = 0;
      refrescaHoy();
    }

    function descartarRecuperado() {
      try { localStorage.removeItem(CLAVE_EN_CURSO); } catch { /* nada */ }
      recuperable = null;
      ui.recuperar = false;
    }

    /* La pantalla de carga se va cuando la app ya está montada (y pintada un frame):
       sin esto se veían los {{ }} del HTML crudo mientras Vue arrancaba. */
    function quitarCarga() {
      const c = document.getElementById('cargando');
      if (!c) return;
      c.classList.add('fuera');
      setTimeout(() => { try { c.remove(); } catch { /* ya no está */ } }, 320);
    }

    /* ------------------------------------------------------------ arranque */
    const remoteConectado = (r) => !!(r && r.conectado);

    onMounted(async () => {
      pintaMapa();
      refrescarAlmacen();
      cargarCuentas();
      // con remoteStorage, hasta que la biblioteca no está lista no hay nada que leer:
      // pedir el historial antes daba una lista vacía y parecía que se habían perdido los datos.
      ui.cargando = true;
      ui.cargandoTexto = 'Abriendo tu almacén…';
      try { await (window.Almacen?.listo ? window.Almacen.listo() : Promise.resolve()); } catch (_) { /* nada */ }
      ui.cargando = false;
      // si venimos de autorizar, que se vea en pantalla lo que ha pasado
      const canje = localStorage.getItem('quemo.remoto.ultimoCanje');
      if (canje) {
        const remoto = window.Almacen?.remoto;
        setTimeout(() => {
          if (window.Almacen?.nombre !== 'remoto') return;
          if (remoteConectado(remoto)) {
            aviso('remoteStorage: conexión hecha. ' + (canje === 'permiso obtenido' ? 'Permiso guardado.' : canje), 'info', 8);
          } else {
            aviso('remoteStorage: ' + (remoto?.estado ? remoto.estado() : 'sin conexión') + ' · ' + canje, 'alerta', 10);
          }
        }, 1200);
      }
      refrescaHoy();
      ofrecerRecuperar();
      vaciarCola();
      cargarFavoritos();
      estado.sinHttps = !window.isSecureContext && !['localhost', '127.0.0.1'].includes(location.hostname);
      if (!navigator.geolocation) aviso('Este navegador no soporta geolocalización.', 'alerta');
      try {
        window.Almacen?.remoto?.alCambiar((dentro) => {
          if (almacenEstado.nombre !== 'remoto') return;
          almacenEstado.nota = dentro
            ? 'Conectado a ' + almacenEstado.direccion + '.'
            : 'Sin conexión con tu remoteStorage: lo nuevo se guardará cuando vuelva.';
        });
      } catch (_) { /* sin almacén remoto */ }
      (async () => {
        try {
          const peso = await ALM.peso();
          if (peso && !localStorage.getItem('quemo.peso')) {
            estado.peso = peso;
            localStorage.setItem('quemo.peso', String(peso));
          }
        } catch { /* offline */ }
      })();
      requestAnimationFrame(() => requestAnimationFrame(quitarCarga));
    });

    return {
      ui, estado, MODOS, MODOS_RUTA, iconos, destino,
      km: computed(() => estado.km),
      velActual: computed(() => estado.velActual),
      grabando: computed(() => estado.grabando),
      hoy: computed(() => estado.hoy),
      media, mediaMostrada, kcalVivo, tiempoTexto: textoTiempo, textoQueda, textoQuedaCorto,
      textoLlegada, textoFaltaKm, totalHoy, iconoModo, claveActual,
      hora: computed(() => ui.horaVivo),
      num, kms, etiquetaDe,
      almacen: almacenEstado, conectarRemoto, probarRemoto, cambiarTipo, vaciarCache,
      nombreCuenta,
      cuentas, usarCuenta, olvidarCuenta, alternarCuentas, elegirCuenta, configurarCuentas,
      alternarRadial, elegirModo, abrirAjustes, abrirHistorial, guardarPeso,
      historial: computed(() => estado.historial),
      abrirRecorrido, cerrarDetalle, volverAlHistorial, verMasHistorial, hoyDe, fechaCorta,
      iconoDe: (m) => window.Textos.iconoDe(m),
      comenzar, parar,
      abrirDestino, buscarDestinos, elegirDestino, elegirModoRuta, alternarPasos,
      guardarFavorito, confirmarNombre, cancelarNombre, borrarFavorito, esFavorito, limpiarRuta,
      armarMarcado, irAlPunto, guardarPunto, quitarPunto, rumboNorte, rumboSigue, alternarRumbo, zoomMas, zoomMenos,
      alternarBloqueo, pulsarCandado, soltarCandado, recordarBloqueo,
      anillo: computed(() => 100 * (1 - ui.progreso)),   // 0 = anillo entero, 100 = vacío
      // grados que gira la flecha del norte: con el norte arriba, 0 (quieta)
      giroNorte: computed(() => (ui.rumbo === 'sigue' ? Math.round(Number(ui.brújula) || 0) : 0)),
      seguirRecuperado, guardarRecuperado, descartarRecuperado,
      sinHttps: computed(() => estado.sinHttps),
      ocultarAviso: () => { ui.aviso = ''; },
    };
  },
}).mount('#app');

/* Service worker: cachea el armazón para la calle y trae las novedades al recargar.
   `updateViaCache: 'none'` obliga a mirar sw.js en el servidor en cada arranque.

   Además, cuando entra una versión nueva (el service worker hace skipWaiting y toma el
   control), la app se recarga sola una vez: si no, se quedaba abierta con el HTML y el CSS
   viejos en memoria y los cambios no se veían hasta cerrarla del todo. */
if ('serviceWorker' in navigator) {
  const CLAVE_RECARGA = 'quemo.recargaPorUpdate';
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (sessionStorage.getItem(CLAVE_RECARGA)) return;   // ya se recargó una vez
    sessionStorage.setItem(CLAVE_RECARGA, '1');
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update().catch(() => undefined);
      // y se vuelve a mirar al volver a la app (es cuando se nota: cambias de aplicación)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => undefined);
      });
      setInterval(() => reg.update().catch(() => undefined), 10 * 60 * 1000);
    })
    .catch(() => undefined);
}
