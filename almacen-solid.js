/* Quémo — almacén Solid (POD), además de remoteStorage.
 *
 * Un POD de Solid es un servidor de documentos: cada recurso tiene su URL y se lee o se
 * escribe con GET/PUT. La carpeta no se «lista» como en remoteStorage: se pide el contenedor
 * y responde qué hijos tiene (ldp:contains).
 *
 * El permiso lo lleva la biblioteca oficial de Inrupt (`solsdk.js`, empaquetada con esbuild),
 * que hace OIDC + DPoP y añade la cabecera a cada petición.
 */
'use strict';

window.Solid = (() => {
  const CARPETA = 'quemo';
  let sesion = null;

  const S = () => window.SolidAuthn;

  /** El POD con barra final: «https://pod/herme/». */
  function raizPod(direccion) {
    let d = String(direccion || '').trim();
    if (!d) return '';
    d = d.replace(/#.*$/, '');                        // WebID: se le quita el #me
    d = d.replace(/\/profile\/card[^/]*$/i, '/');      // convención de los POD
    if (!d.endsWith('/')) d += '/';
    return d;
  }

  /** El emisor OIDC es el origen del POD: https://solid.eines.net/ */
  function emisor(direccion) {
    try { return new URL(direccion).origin + '/'; } catch (_) { return ''; }
  }

  async function sesionNueva() {
    if (sesion) return sesion;
    const api = S();
    if (!api) throw new Error('falta la biblioteca de Solid');
    sesion = new api.Session();
    return sesion;
  }

  /** Al arrancar: ¿venimos de autorizar en el POD? */
  async function iniciar() {
    const s = await sesionNueva();
    try {
      await s.handleIncomingRedirect({ restorePreviousSession: true });
    } catch (_) { /* sin vuelta pendiente */ }
    return s.info.isLoggedIn ? s.info.webId : '';
  }

  const conectado = () => Boolean(sesion && sesion.info && sesion.info.isLoggedIn);
  const webId = () => (conectado() ? sesion.info.webId : '');

  /** Manda a la persona al POD a dar el permiso. Vuelve a la misma página. */
  async function entrar(direccion) {
    const s = await sesionNueva();
    const pod = raizPod(direccion);
    if (!pod) throw new Error('escribe la dirección de tu POD');
    localStorage.setItem('quemo.solid.pod', pod);
    await s.login({
      oidcIssuer: emisor(pod),
      redirectUrl: location.href.split('#')[0].split('?')[0],
      clientName: 'Quémo',
    });
    return 'Te llevo a tu POD para que des el permiso…';
  }

  async function salir() {
    const s = await sesionNueva();
    try { await s.logout(); } catch (_) { /* nada */ }
    localStorage.removeItem('quemo.solid.pod');
  }

  function pedir(ruta, opciones = {}) {
    if (!conectado()) return Promise.reject(new Error('sin sesión en el POD'));
    return sesion.fetch(ruta, opciones);
  }

  /* --------------------------------------------------------------- datos */

  const urlDe = (ruta) => raizPod(localStorage.getItem('quemo.solid.pod') || '') + CARPETA + '/' + ruta;

  /** Nombres de los .json que hay en una carpeta (se pide el contenedor). */
  async function lista(carpeta) {
    const url = urlDe(String(carpeta).replace(/\/?$/, '/'));
    let r;
    try {
      r = await pedir(url, { headers: { Accept: 'application/ld+json' } });
    } catch (_) { return {}; }
    if (r.status === 404 || r.status === 403) return {};
    if (!r.ok) throw new Error('el POD respondió ' + r.status);
    const texto = await r.text();
    let datos = null;
    try { datos = JSON.parse(texto); } catch (_) { return {}; }
    const hijos = hijosDe(datos);
    const fichas = {};
    for (const h of hijos) {
      const nombre = String(h).split('/').filter(Boolean).pop();
      if (nombre && nombre.endsWith('.json')) fichas[nombre] = { ETag: '' };
    }
    return fichas;
  }

  /**
   * Los hijos de un contenedor LDP vienen como JSON-LD: puede aparecer `ldp:contains`
   * expandido (`http://www.w3.org/ns/ldp#contains`) o compacto (`contains`), y cada hijo como
   * `{"@id": "…"}` o como cadena. Se aceptan todas las formas.
   */
  function hijosDe(datos) {
    const salida = new Set();
    const esContains = (clave) => {
      const k = String(clave).toLowerCase();
      return k === 'contains' || /(#|\/|:)contains$/.test(k);
    };
    const apuntar = (valor) => {
      if (typeof valor === 'string') {
        if (/^https?:\/\//.test(valor)) salida.add(valor);
        return;
      }
      if (Array.isArray(valor)) { valor.forEach(apuntar); return; }
      if (valor && typeof valor === 'object' && typeof valor['@id'] === 'string') salida.add(valor['@id']);
    };
    const recorrer = (nodo, hondura) => {
      if (!nodo || hondura > 8) return;
      if (Array.isArray(nodo)) { nodo.forEach((n) => recorrer(n, hondura + 1)); return; }
      if (typeof nodo !== 'object') return;
      for (const [clave, valor] of Object.entries(nodo)) {
        if (esContains(clave)) apuntar(valor);
        else if (clave !== '@context') recorrer(valor, hondura + 1);
      }
    };
    recorrer(datos, 0);
    return [...salida];
  }

  async function leer(ruta) {
    let r;
    try { r = await pedir(urlDe(ruta), { headers: { Accept: 'application/json' } }); } catch (_) { return null; }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('el POD respondió ' + r.status);
    const texto = await r.text();
    try { return JSON.parse(texto); } catch (_) { return null; }
  }

  async function poner(ruta, valor) {
    const cuerpo = JSON.stringify(valor);
    const r = await pedir(urlDe(ruta), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
      body: cuerpo,
    });
    // 412 = ya existía con otro contenido: se reescribe sin la condición
    if (r.status === 412) {
      const r2 = await pedir(urlDe(ruta), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: cuerpo,
      });
      if (!r2.ok) throw new Error('el POD no dejó guardar (' + r2.status + ')');
      return;
    }
    // 409 = falta la carpeta contenedora: se crea y se reintenta
    if (r.status === 409) {
      await crearCarpetas(ruta);
      const r3 = await pedir(urlDe(ruta), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: cuerpo,
      });
      if (!r3.ok) throw new Error('el POD no dejó guardar (' + r3.status + ')');
      return;
    }
    if (!r.ok) throw new Error('el POD no dejó guardar (' + r.status + ')');
  }

  /** Crea los contenedores que falten para una ruta (PUT con Link: ldp:BasicContainer). */
  async function crearCarpetas(ruta) {
    const partes = String(ruta).split('/').slice(0, -1);
    let acumulado = '';
    for (const parte of partes) {
      acumulado += parte + '/';
      try {
        await pedir(urlDe(acumulado), {
          method: 'PUT',
          headers: { 'Content-Type': 'text/turtle', Link: '<http://www.w3.org/ns/ldp#BasicContainer>; rel="type"' },
          body: '',
        });
      } catch (_) { /* si ya existe, el servidor contesta 205/412: da igual */ }
    }
  }

  async function quitar(ruta) {
    try { await pedir(urlDe(ruta), { method: 'DELETE' }); } catch (_) { /* ya no estaba */ }
  }

  return {
    raizPod, emisor, hijosDe, // se prueban sin red
    iniciar, entrar, salir, conectado, webId,
    lista, leer, poner, quitar,
  };
})();
