/* Almacén de Quémo: el mismo app para dos dueños de los datos.
 *
 * - «mongo»: el Quémo de casa (API con token). Es lo que había y sigue siendo el defecto.
 * - «remoto»: el remoteStorage de cada persona. La app no guarda nada; guarda su servidor.
 *
 * Aquí solo se decide DÓNDE viven los datos del usuario:
 *   actividades, recorrido con sus puntos, peso y favoritos.
 * Las rutas y la búsqueda NO están aquí: eso es una función (OSRM/Nominatim), no un dato,
 * y sigue pidiéndose al servidor.
 *
 * Va como script clásico (window.Almacen) porque la PWA se sirve sin compilar.
 */
(function () {
  'use strict';

  const CLAVE_MODO = 'quemo.almacen';        // 'mongo' | 'remoto'
  const CLAVE_DIR = 'quemo.remoto.direccion'; // usuario@dominio (la cuenta activa)
  const CLAVE_CUENTAS = 'quemo.cuentas';      // [{dir, etiqueta, ultimo}] — sin secretos
  const CLAVE_CUENTA = 'quemo.cuenta.';       // + dir -> {tipo, href, auth, version, token}
  const CLAVE_TIPO = 'quemo.remoto.tipo';     // 'remotestorage' | 'solid' (el que se está usando)

  /** Qué clase de almacén es el que está en uso. */
  const tipoVivo = () => (localStorage.getItem(CLAVE_TIPO) === 'solid' ? 'solid' : 'remotestorage');

  /**
   * ¿Esto es un recorrido de verdad? Sirve para no fiarse de una copia local vacía: un
   * documento bueno trae al menos un identificador y una fecha, y algo de recorrido.
   */
  const recorridoUtil = (d) => Boolean(
    d && typeof d === 'object' && !Array.isArray(d)
    && (d.id || d.inicio || d.fecha)
    && (d.km != null || d.minutos != null || (Array.isArray(d.puntos) && d.puntos.length)),
  );
  const CARPETA = 'quemo';

  /* --------------------------------------------------------------- Mongo */

  const Mongo = {
    nombre: 'mongo',

    async actividades(dia) {
      const { actividades } = await API.pedir(`/api/actividades${dia ? `?dia=${dia}` : ''}`);
      return actividades || [];
    },

    async historial(limite = 60) {
      const { recorridos } = await API.pedir(`/api/historial?limite=${limite}`);
      return recorridos || [];
    },

    async recorrido(id) {
      const { recorrido } = await API.pedir(`/api/recorrido?id=${encodeURIComponent(id)}`);
      return recorrido;
    },

    async guardarActividad(act) {
      const { actividad } = await API.pedir('/api/actividad', {
        method: 'POST', body: JSON.stringify(act),
      });
      return actividad;
    },

    async peso() {
      const { peso } = await API.pedir('/api/peso');
      return peso;
    },

    async setPeso(peso) {
      await API.pedir('/api/peso', { method: 'POST', body: JSON.stringify({ peso }) });
    },

    async favoritos() {
      const { favoritos } = await API.pedir('/api/favoritos');
      return favoritos || [];
    },

    async guardarFavorito(fav) {
      const { favorito } = await API.pedir('/api/favoritos', {
        method: 'POST', body: JSON.stringify(fav),
      });
      return favorito;
    },

    async borrarFavorito(id) {
      await API.pedir('/api/favoritos/borrar', {
        method: 'POST', body: JSON.stringify({ id }),
      });
    },
  };

  /* ------------------------------------------------------ remoteStorage */

  /* Un recorrido pesa: un punto por segundo son ~7000 puntos en dos horas. Por eso cada
     actividad va en su propio fichero y el historial se hace con el listado + lectura de la
     cabecera (los documentos llevan fecha, hora, km y minutos sin los puntos). */
  const Remoto = {
    nombre: 'remoto',
    href: '',            // raíz del almacén (del webfinger)
    auth: '',            // endpoint de autorización (del webfinger)
    token: '',
    conectado: false,
    _oyentes: [],

    direccion() { return localStorage.getItem(CLAVE_DIR) || ''; },

    /* --- Conexión: la biblioteca oficial y su widget -----------------------
       El viaje a autorizar lo hace RemoteStorage.js; el widget es el que enseña el botón y
       recibe la vuelta. No se llama a connect() al arrancar: eso era lo que metía la app en
       un bucle de recargas cuando la vuelta no cuadraba. */

    /** Crea el cliente (con caché) y engancha el widget una sola vez. */
    _cliente() {
      if (this.rs) return this.rs;
      // La biblioteca guarda su configuración en el móvil y la reaplica al arrancar. Ese
      // guardado podía llevar la dirección vieja (con `/` final) y ganaba a la buena: de ahí
      // la barra doble y el listado vacío. Se borra antes de crear el cliente.
      try { localStorage.removeItem('remotestorage:wireclient'); } catch (_) { /* nada */ }
      this.rs = new RemoteStorage({ cache: false, logging: false });
      this.rs.access.claim(CARPETA, 'rw');
      try { this.rs.caching.enable(`/${CARPETA}/`); } catch (_) { /* opcional */ }
      this.rs.on('connected', () => { this.conectado = true; this.nota = ''; this.avisa(); });
      this.rs.on('disconnected', () => { this.conectado = false; this.avisa(); });
      this.rs.on('error', (e) => {
        this.ultimoError = String((e && e.message) || e || 'error');
        this.avisa();
      });
      this.scope = this.rs.scope(`/${CARPETA}/`);
      return this.rs;
    },

    /** Pone el widget en pantalla (esquina) para que la persona vea el estado y el botón. */
    montarWidget() {
      const rs = this._cliente();
      if (this.widget || typeof window.Widget !== 'function') return this.widget || null;
      try {
        // El widget solo INFORMA y deja desconectar: el permiso lo pide esta app con código
        // y PKCE. Su botón de conectar usa el flujo del fragmento, que en una PWA instalada
        // se pierde — por eso no se le deja llevar la voz cantante.
        this.widget = new window.Widget(rs, { leavingOpen: false, autoCloseAfter: 1500 });
        this.widget.attach();
      } catch (e) { this.ultimoError = 'widget: ' + e.message; }
      return this.widget;
    },

    /** Quitar el widget de la pantalla (al cambiar de almacén o desconectar). */
    desmontarWidget() {
      try { if (this.widget && this.widget.destroy) this.widget.destroy(); } catch (_) { /* nada */ }
      this.widget = null;
      try { document.querySelectorAll('#remotestorage-widget, .remotestorage-widget').forEach((n) => n.remove()); } catch (_) { /* nada */ }
    },

    direccion() { return localStorage.getItem(CLAVE_DIR) || ''; },

    /**
     * Cambia el código por el permiso (OAuth con PKCE) y deja el token guardado.
     * Es lo que faltaba para no volver a pedir la contraseña en cada recarga.
     */
    async _canjear(code) {
      try {
        const verifier = localStorage.getItem('quemo.remoto.verifier') || '';
        const cuerpo = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id: location.origin,
          redirect_uri: location.href.split('#')[0].split('?')[0],
        });
        const r = await fetch(this.tokenEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: cuerpo.toString(),
        });
        const j = await r.json().catch(() => ({}));
        if (!j.access_token) {
          this.ultimoError = 'canje HTTP ' + r.status + ' ' + (j.error || '');
          localStorage.setItem('quemo.remoto.ultimoCanje', this.ultimoError);
          this.avisa(); return false;
        }
        const dir = this.direccion();
        localStorage.setItem('quemo.remoto.token', j.access_token);
        this.token = j.access_token;
        const rs = this._cliente();
        rs.remote.configure({
          userAddress: dir,
          href: (localStorage.getItem('quemo.remoto.almacen') || '').replace(/\/+$/, ''),
          storageApi: localStorage.getItem('quemo.remoto.version') || 'draft-dejong-remotestorage-22',
          token: j.access_token,
        });
        this.scope = rs.scope(`/${CARPETA}/`);
        this.conectado = true;
        this.direccionActual = dir;
        Cuentas.sellar(dir);
        localStorage.setItem('quemo.remoto.ultimoCanje', 'permiso obtenido');
        try { history.replaceState(null, '', location.pathname); } catch (_) {}
        this.avisa();
        return true;
      } catch (e) {
        this.ultimoError = 'canje: ' + (e.message || e);
        localStorage.setItem('quemo.remoto.ultimoCanje', this.ultimoError);
        this.avisa(); return false;
      }
    },

    /** Tirar el cliente para que el siguiente arranque use otra cuenta. */
    olvidarCliente() {
      this.desmontarWidget();
      this.rs = null; this.scope = null; this.conectado = false; this.token = '';
    },

    /**
     * Arranque: deja el cliente listo y, si ya había permiso de una vez anterior, conecta.
     * Nunca redirige aquí; si hace falta permiso, el botón Conectar (o el widget) lo pide.
     */
    async preparar(direccion) {
      const dir = String(direccion || '').trim();
      if (tipoVivo() === 'solid') {
        localStorage.setItem(CLAVE_DIR, dir);
        localStorage.setItem('quemo.solid.pod', window.Solid.raizPod(dir));
        const webId = await window.Solid.iniciar();
        this.conectado = Boolean(webId);
        this.direccionActual = dir;
        this.avisa();
        return dir;
      }
      if (!dir.includes('@')) throw new Error('la dirección debe ser usuario@dominio');
      localStorage.setItem(CLAVE_DIR, dir);
      const rs = this._cliente();
      this.scope = rs.scope(`/${CARPETA}/`);
      this.direccionActual = dir;
      // El permiso se le da a la biblioteca desde lo guardado. Nunca se llama a connect()
      // aquí (eso era lo que redirigía en cada carga).
      const token = localStorage.getItem('quemo.remoto.token') || '';
      // sin barra final (la guardada pueda venir de antes con ella)
      const href = (localStorage.getItem('quemo.remoto.almacen') || '').replace(/\/+$/, '');
      const version = localStorage.getItem('quemo.remoto.version') || 'draft-dejong-remotestorage-22';
      if (token && href) {
        this.token = token;
        rs.remote.configure({ userAddress: dir, href, storageApi: version, token });
        this.scope = rs.scope(`/${CARPETA}/`);
        this.conectado = true;
        Cuentas.sellar(dir);
        // widget apagado mientras se comprueba un error de «falta token»
      } else {
        this.conectado = false;
      }
      this.avisa();
      return dir;
    },

    /** ¿Hay un permiso guardado de antes? (la biblioteca lo deja en el almacén local) */
    yaTeníaPermiso() {
      try {
        return Object.keys(localStorage).some((k) => k.startsWith('remotestorage:') && k.includes('token'));
      } catch (_) { return false; }
    },

    /**
     * Descubre dónde están el almacén y la autorización de esa cuenta (webfinger).
     * Es lo único que se hace "a mano": leer dos enlaces del JSON que publica el servidor.
     */
    async descubrir(direccion) {
      const dir = String(direccion || '').trim();
      if (!dir.includes('@')) throw new Error('la dirección debe ser usuario@dominio');
      const host = dir.split('@')[1];
      let r;
      try {
        r = await fetch(`https://${host}/.well-known/webfinger?resource=acct:${encodeURIComponent(dir)}`,
          { headers: { Accept: 'application/json' } });
      } catch (e) {
        // «failed to fetch» = el móvil no llega a ese servidor (Tailscale, DNS o cobertura)
        throw new Error(`no llego a ${host}. Si el navegador pidió permiso para «red local», acéptalo; `
          + `y comprueba que Tailscale esté conectado. (${e.message || e})`);
      }
      if (!r.ok) throw new Error('el servidor de tu almacén respondió ' + r.status);
      const wf = await r.json();
      const enlaces = wf.links || [];
      const rel = (l) => String((l && l.rel) || '').toLowerCase();
      // el almacén: el enlace remoteStorage (en cualquier caja)
      const almacen = enlaces.find((l) => rel(l) === 'remotestorage');
      /* la autorización: por su rel de la spec, por su propiedad auth-endpoint, o porque su
         dirección sea /oauth/. NO vale «el primero que se llame parecido»: algunos servidores
         anuncian un alias `remotestorage` que apunta al propio almacén, y acabas navegando
         al almacén, que contesta «falta el token». */
      const autoriza = enlaces.find((l) => rel(l) === 'http://tools.ietf.org/id/draft-dejong-remotestorage')
        || enlaces.find((l) => {
          const p = (l && l.properties) || {};
          return p['auth-endpoint']
            || p['http://tools.ietf.org/html/rfc6749#section-4.2'];
        })
        || enlaces.find((l) => /\/oauth\//.test(String(l && l.href || '')));
      if (!almacen) throw new Error('esa dirección no anuncia remoteStorage');
      // SIN barra final: la biblioteca ya añade la suya al unir con la ruta. Con las dos
      // salía `…/storage/adela//quemo/actividades/`, el servidor buscaba la carpeta con barra
      // delante y el historial aparecía vacío.
      let href = String(almacen.href).replace(/\/+$/, '');
      const user = dir.split('@')[0];
      const props = (autoriza && autoriza.properties) || {};
      const auth = String(
        props['auth-endpoint']
        || props['http://tools.ietf.org/html/rfc6749#section-4.2']
        || autoriza?.href
        || href.replace(/\/storage\/[^/]+\/?$/, `/oauth/${user}`),
      );
      const version = almacen.properties?.['http://remotestorage.io/spec/version'] || 'draft-dejong-remotestorage-22';
      localStorage.setItem(CLAVE_DIR, dir);
      localStorage.setItem('quemo.remoto.almacen', href);
      localStorage.setItem('quemo.remoto.auth', auth);
      localStorage.setItem('quemo.remoto.version', version);
      this.href = href; this.auth = auth; this.version = version;
      return { href, auth, version, dir };
    },

    /** Verificador y reto PKCE (S256), como manda la spec. */
    async _pkce() {
      const azar = new Uint8Array(32);
      crypto.getRandomValues(azar);
      const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const verifier = b64(azar);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const challenge = b64(digest);
      localStorage.setItem('quemo.remoto.verifier', verifier);
      return { verifier, challenge };
    },

    /** El endpoint de canje del código: /oauth/token del mismo servidor. */
    tokenEndpoint() {
      const auth = this.auth || localStorage.getItem('quemo.remoto.auth') || '';
      return auth.replace(/\/oauth\/[^/]+\/?$/, '/oauth/token');
    },

    /** La dirección exacta de una carpeta del almacén (para diagnóstico). */
    urlListado(carpeta = 'actividades') {
      const href = (localStorage.getItem('quemo.remoto.almacen') || '').replace(/\/+$/, '');
      return href + '/' + CARPETA + '/' + carpeta + '/';
    },

    /** La URL de autorizar, tal como la define la spec. */
    urlAutorizar(auth, { estado, redirect } = {}) {
      const r = redirect || location.href.split('#')[0];
      const e = estado || Math.random().toString(36).slice(2);
      const u = new URL(auth);
      u.searchParams.set('redirect_uri', r);
      u.searchParams.set('scope', CARPETA + ':rw');
      u.searchParams.set('client_id', location.origin);
      u.searchParams.set('response_type', 'token');
      u.searchParams.set('state', e);
      return u.toString();
    },

    /**
     * El botón Conectar: se descubre el servidor y se navega a autorizar, una vez.
     * La vuelta la recoge `usarTokenDeLaUrl()` y el permiso se le pasa a la biblioteca.
     */
    async conectar(direccion) {
      if (tipoVivo() === 'solid') return window.Solid.entrar(direccion);
      const dir = String(direccion || this.direccion() || '').trim();
      const { auth, href } = await this.descubrir(dir);
      this.direccionActual = dir;
      const reloj = Date.now();
      sessionStorage.setItem('quemo.remoto.intento', String(reloj));
      sessionStorage.setItem('quemo.remoto.estado', '');
      const { challenge } = await this._pkce();
      const u = new URL(this.urlAutorizar(auth, { estado: String(reloj) }));
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      const url = u.toString();
      sessionStorage.setItem('quemo.remoto.estado', String(reloj));
      // navegación de verdad, en la misma pestaña (el almacén es del mismo sitio)
      location.assign(url);
      return false;   // no hay conexión todavía: se vuelve con el token
    },

    /**
     * Al cargar: si venimos de autorizar, el permiso se le da a la biblioteca.
     *
     * El token llega en el fragmento de la URL, y también puede venir en la parte de la
     * consulta (algunos servidores, y nuestro RemoteMongo en la ruta con prefijo, separan con
     * `?`). Se miran las dos y, además, se busca el token en cualquier sitio de la dirección:
     * de ahí venía el bucle de pedir la contraseña una y otra vez.
     */
    usarTokenDeLaUrl() {
      // rastro para el diagnóstico: qué traía la dirección al volver (sin el token entero)
      try {
        const crudo = String(location.href);
        if (crudo.includes('access_token')) {
          localStorage.setItem('quemo.remoto.ultimaVuelta',
            crudo.replace(/access_token=[^&\s]{4}[^&\s]*/, 'access_token=***'));
        }
      } catch (_) { /* nada */ }
      const bus = (texto) => {
        const m = String(texto || '').match(/access_token=([^&\s]+)/);
        return m ? decodeURIComponent(m[1]) : '';
      };
      const token = bus(location.hash) || bus(location.search) || bus(location.href);
      if (!token) {
        // ¿venimos con un código? se canjea por el permiso
        const m = String(location.search || '').match(/[?&]code=([^&\s]+)/);
        if (m) this._canje = this._canjear(decodeURIComponent(m[1]));
        return false;
      }
      const dir = this.direccion();
      const href = localStorage.getItem('quemo.remoto.almacen') || '';
      const version = localStorage.getItem('quemo.remoto.version') || 'draft-dejong-remotestorage-22';
      if (token && dir && href) {
        // SE GUARDA. Sin esto, el arranque que viene justo después no encontraba permiso,
        // lo dejaba en «sin permiso» y la app volvía a mandar a la contraseña: el bucle.
        localStorage.setItem('quemo.remoto.token', token);
        this.token = token;
        const rs = this._cliente();
        rs.remote.configure({ userAddress: dir, href, storageApi: version, token });
        this.scope = rs.scope(`/${CARPETA}/`);
        this.conectado = true;
        this.direccionActual = dir;
        Cuentas.sellar(dir);
      }
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
      this.avisa();
      return this.conectado;
    },

    desconectar() {
      try { this.rs?.disconnect(); } catch (_) { /* nada */ }
      this.conectado = false;
      this.avisa();
    },

    avisa() { this._oyentes.forEach((f) => { try { f(this.conectado); } catch (_) {} }); },
    alCambiar(f) { this._oyentes.push(f); },

    /** Texto para Ajustes: qué está pasando con la conexión, sin adornos. */
    estado() {
      if (tipoVivo() === 'solid') {
        return window.Solid.conectado()
          ? 'conectado a ' + (window.Solid.webId() || 'tu POD')
          : 'sin sesión en el POD';
      }
      if (!this.rs) return 'sin cliente';
      if (this.conectado) return 'conectado a ' + (this.direccionActual || this.direccion());
      if (this.ultimoError) return 'error: ' + this.ultimoError;
      return 'sin permiso todavía (dale a Conectar)';
    },

    /* --- ficheros: los maneja la biblioteca (permisos, ETag, caché) --- */

    async poner(ruta, objeto) {
      if (tipoVivo() === 'solid') return window.Solid.poner(ruta, objeto);
      if (!this.scope) throw new Error('remoteStorage sin preparar');
      await this.scope.storeFile('application/json', ruta, JSON.stringify(objeto));
      return objeto;
    },

    async leer(ruta) {
      if (tipoVivo() === 'solid') return window.Solid.leer(ruta);
      if (!this.scope) throw new Error('remoteStorage sin preparar');
      const f = await this.scope.getFile(ruta);
      if (!f || f.data === undefined || f.data === null) return null;
      const texto = typeof f.data === 'string' ? f.data : new TextDecoder().decode(f.data);
      try { return JSON.parse(texto); } catch (_) { return null; }
    },

    /** Las fichas de una carpeta: {nombre: {ETag, …}}. Una sola petición, sin los documentos. */
    async lista(carpeta) {
      if (tipoVivo() === 'solid') return window.Solid.lista(carpeta);
      if (!this.scope) return {};
      const l = await this.scope.getListing(carpeta.endsWith('/') ? carpeta : carpeta + '/', { maxAge: 0 });
      // getListing() devuelve YA el mapa de fichas ({nombre: {ETag,…}}), no un objeto con
      // `items` dentro: leer `l.items` daba siempre vacío, así que no se pedía ni un recorrido.
      const fichas = l && l.items ? l.items : (l || {});
      const salida = {};
      for (const n of Object.keys(fichas)) if (n.endsWith('.json')) salida[n] = fichas[n];
      return salida;
    },

    /** Cuántos recorridos hay guardados aquí (para poder enseñarlo). */
    async contarActividades() {
      try { return Object.keys(await this.lista('actividades')).length; } catch (_) { return -1; }
    },

    async quitar(ruta) {
      if (tipoVivo() === 'solid') return window.Solid.quitar(ruta);
      if (!this.scope) return;
      try { await this.scope.remove(ruta); } catch (_) { /* ya no estaba */ }
    },

    /* --- datos de la app --- */

    /**
     * Los recorridos, tirando de la copia local: se pide el listado (una petición con las
     * ETags) y solo se descargan los documentos nuevos o cambiados. Un recorrido grabado ya
     * no cambia, así que en el uso normal esto es una petición y ni un documento.
     */
    /* --- índice ---
       Se descargan solo los recorridos que se van a enseñar. Para saber cuáles son los
       últimos hace falta que alguien lo diga: en `quemo/indice.json` va una lista pequeña
       [{id, inicio}] de más nuevo a más viejo. Si falta o está atrasado (por ejemplo, porque
       los grabó la burbuja del móvil), se completa con los que falten. */

    async indiceLeer() {
      try {
        const idx = await this.leer('indice.json');
        return idx && Array.isArray(idx.items) ? idx.items : null;
      } catch (_) { return null; }
    },

    async indiceEscribir(items) {
      try { await this.poner('indice.json', { v: 1, items }); } catch (_) { /* sin índice se sigue */ }
      return items;
    },

    /** Un documento de recorrido, tirando de la copia local si la ETag cuadra. */
    async documento(id, fichas, cuenta) {
      const n = `${id}.json`;
      const etag = (fichas[n] && fichas[n].ETag) || '';
      const clave = `${cuenta}|actividades/${n}`;
      let doc = null;
      if (window.Cache) {
        const guardado = await window.Cache.leer(clave);
        // la copia local solo vale si además PARECE un recorrido
        if (guardado && guardado.etag === etag && recorridoUtil(guardado.cuerpo)) doc = guardado.cuerpo;
      }
      if (!doc) {
        doc = await this.leer(`actividades/${n}`);
        if (doc && window.Cache && recorridoUtil(doc)) await window.Cache.guardar(clave, doc, etag);
      }
      return doc;
    },

    /** Deja el índice al día con lo que hay en la carpeta. Devuelve la lista ordenada. */
    async indiceAlDia(fichas, progreso) {
      const cuenta = this.direccion() || 'local';
      const ids = Object.keys(fichas).map((n) => n.replace(/\.json$/, ''));
      const guardado = await this.indiceLeer();
      let items = guardado || [];
      const conocidos = new Set(items.map((x) => x.id));
      const faltan = ids.filter((id) => !conocidos.has(id));
      if (!guardado || faltan.length) {
        const pendientes = guardado ? faltan : ids;
        let hechos = 0;
        for (const id of pendientes) {
          const doc = await this.documento(id, fichas, cuenta);
          if (doc) items.push({ id, inicio: String(doc.inicio || doc.fecha || '') });
          hechos += 1;
          if (typeof progreso === 'function') { try { progreso(hechos, pendientes.length); } catch (_) { /* nada */ } }
        }
        const vivos = new Set(ids);
        items = items.filter((x) => vivos.has(x.id));
        items.sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));
        await this.indiceEscribir(items);
      }
      return items;
    },

    /** Los últimos `limite` recorridos, en cabecera (sin los puntos). */
    async historial(limite = 20, progreso) {
      const fichas = await this.lista('actividades');
      const items = await this.indiceAlDia(fichas, progreso);
      const cuenta = this.direccion() || 'local';
      const visibles = items.slice(0, limite);
      const salida = [];
      for (let i = 0; i < visibles.length; i += 1) {
        const doc = await this.documento(visibles[i].id, fichas, cuenta);
        if (!doc) continue;
        const { puntos, ...cabecera } = doc;
        salida.push(cabecera);
        if (typeof progreso === 'function') { try { progreso(i + 1, visibles.length); } catch (_) { /* nada */ } }
      }
      return salida;
    },

    async actividades(dia, progreso) {
      const fichas = await this.lista('actividades');
      const items = await this.indiceAlDia(fichas, progreso);
      const cuenta = this.direccion() || 'local';
      const suyos = dia ? items.filter((x) => String(x.inicio || '').slice(0, 10) === dia) : items;
      const salida = [];
      for (const it of suyos) {
        const doc = await this.documento(it.id, fichas, cuenta);
        if (!doc) continue;
        const { puntos, ...cabecera } = doc;
        salida.push(cabecera);
      }
      return salida;
    },

    async recorrido(id) {
      return this.leer(`actividades/${id}.json`);
    },

    async guardarActividad(act) {
      const id = String(act.id || `a${Date.now().toString(36)}`);
      const doc = { ...act, id };
      await this.poner(`actividades/${id}.json`, doc);
      // que el índice sepa de este sin releer la carpeta entera
      try {
        const items = (await this.indiceLeer()) || [];
        const limpio = items.filter((x) => x.id !== id);
        limpio.unshift({ id, inicio: String(doc.inicio || doc.fecha || '') });
        limpio.sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));
        await this.indiceEscribir(limpio);
      } catch (_) { /* si falla, se arregla solo en la próxima lectura */ }
      return doc;
    },

    async peso() {
      const ajustes = await this.leer('ajustes.json');
      return ajustes?.peso ?? null;
    },

    async setPeso(peso) {
      const ajustes = (await this.leer('ajustes.json')) || {};
      await this.poner('ajustes.json', { ...ajustes, peso });
    },

    async favoritos() {
      const f = await this.leer('favoritos.json');
      return Array.isArray(f) ? f : (f?.favoritos || []);
    },

    async guardarFavorito(fav) {
      const lista = await this.favoritos();
      const id = String(fav.id || `f${Date.now().toString(36)}`);
      const nuevo = { ...fav, id };
      const i = lista.findIndex((x) => x.id === id || x.nombre === fav.nombre);
      if (i >= 0) lista[i] = { ...lista[i], ...nuevo, id: lista[i].id };
      else lista.push(nuevo);
      await this.poner('favoritos.json', lista);
      return nuevo;
    },

    async borrarFavorito(id) {
      const lista = (await this.favoritos()).filter((x) => x.id !== id);
      await this.poner('favoritos.json', lista);
    },

    /**
     * Trae aquí lo que hubiera en otro almacén (normalmente el Quémo de casa).
     * Recorridos por `id` (sin duplicar; si el de origen es más nuevo, se actualiza),
     * favoritos fusionados por id y nombre, y el peso solo si aquí no había.
     */
    async copiarDesde(origen, { sobreescribir = false, progreso = () => {} } = {}) {
      const resumen = { leidas: 0, nuevas: 0, actualizadas: 0, iguales: 0, favoritos: 0, peso: false, errores: 0 };

      const actividades = await origen.actividades();
      resumen.leidas = actividades.length;

      for (let i = 0; i < actividades.length; i++) {
        const cabecera = actividades[i];
        progreso(i + 1, actividades.length);
        try {
          const completo = (await origen.recorrido(cabecera.id)) || cabecera;
          const ruta = `actividades/${completo.id}.json`;
          const ya = await this.leer(ruta);
          if (!ya) { await this.poner(ruta, completo); resumen.nuevas += 1; }
          else if (sobreescribir || String(completo.fin || '') > String(ya.fin || '')) {
            await this.poner(ruta, { ...ya, ...completo });
            resumen.actualizadas += 1;
          } else resumen.iguales += 1;
        } catch (_) { resumen.errores += 1; }
      }

      const suyos = await this.favoritos();
      const otros = (await origen.favoritos()) || [];
      const porId = new Set(suyos.map((f) => String(f.id || '')));
      const porNombre = new Set(suyos.map((f) => String(f.nombre || '').toLowerCase()));
      const fusion = suyos.slice();
      for (const f of otros) {
        const id = String(f.id || '');
        const nombre = String(f.nombre || '').toLowerCase();
        if (porId.has(id) || porNombre.has(nombre)) continue;
        fusion.push(f); resumen.favoritos += 1; porId.add(id); porNombre.add(nombre);
      }
      if (resumen.favoritos) await this.poner('favoritos.json', fusion);

      try {
        if (!(await this.peso()) && (await origen.peso())) { await this.setPeso(await origen.peso()); resumen.peso = true; }
      } catch (_) { /* sin peso */ }

      return resumen;
    },
  };

  /* ------------------------------------------------------------- fachada */

  let activo = Remoto;   // esta versión no tiene servidor: el almacén es siempre el remote

  /**
   * Varios almacenes en el mismo móvil: la ficha de cada uno vive en local (dirección, dónde
   * está su almacén y su permiso). La cuenta activa sigue usando las claves de siempre, así
   * el resto del código no cambia: cambiar de almacén es copiar su ficha a las claves vivas.
   */
  const Cuentas = {
    lista() {
      try { return JSON.parse(localStorage.getItem(CLAVE_CUENTAS) || '[]'); } catch (_) { return []; }
    },
    guardar(lista) { localStorage.setItem(CLAVE_CUENTAS, JSON.stringify(lista)); },
    activa() { return localStorage.getItem(CLAVE_DIR) || ''; },

    /** Guarda (o actualiza) la ficha de la cuenta viva. Sin permiso no hay ficha. */
    sellar(dir, etiqueta) {
      const d = String(dir || this.activa() || '').trim();
      if (!d) return;
      const cfg = {
        tipo: tipoVivo(),
        href: (localStorage.getItem('quemo.remoto.almacen') || '').replace(/\/+$/, ''),
        auth: localStorage.getItem('quemo.remoto.auth') || '',
        version: localStorage.getItem('quemo.remoto.version') || '',
        token: localStorage.getItem('quemo.remoto.token') || '',
        guardado: new Date().toISOString(),
      };
      if (!cfg.token && cfg.tipo !== 'solid') return;
      localStorage.setItem(CLAVE_CUENTA + d, JSON.stringify(cfg));
      const lista = this.lista();
      const i = lista.findIndex((x) => x.dir === d);
      const ficha = { dir: d, etiqueta: etiqueta || (i >= 0 ? lista[i].etiqueta : d.split('@')[0]), ultimo: new Date().toISOString() };
      if (i >= 0) lista[i] = { ...lista[i], ...ficha }; else lista.push(ficha);
      this.guardar(lista);
    },

    /** Pone esa cuenta como la viva (sus claves pasan a ser las de siempre). */
    cambiar(dir) {
      const d = String(dir || '').trim();
      let cfg = null;
      try { cfg = JSON.parse(localStorage.getItem(CLAVE_CUENTA + d) || 'null'); } catch (_) { cfg = null; }
      if (!cfg || !cfg.token) throw new Error('ese almacén no tiene permiso guardado: hay que conectarlo');
      localStorage.setItem(CLAVE_DIR, d);
      localStorage.setItem(CLAVE_TIPO, cfg.tipo === 'solid' ? 'solid' : 'remotestorage');
      localStorage.setItem('quemo.remoto.almacen', cfg.href || '');
      localStorage.setItem('quemo.remoto.auth', cfg.auth || '');
      localStorage.setItem('quemo.remoto.version', cfg.version || 'draft-dejong-remotestorage-22');
      localStorage.setItem('quemo.remoto.token', cfg.token);
      return d;
    },

    olvidar(dir) {
      const d = String(dir || '').trim();
      localStorage.removeItem(CLAVE_CUENTA + d);
      this.guardar(this.lista().filter((x) => x.dir !== d));
      if (window.Cache) window.Cache.borrarCuenta(d);
      if (this.activa() === d) {
        ['quemo.remoto.almacen', 'quemo.remoto.auth', 'quemo.remoto.version', 'quemo.remoto.token', CLAVE_DIR]
          .forEach((k) => localStorage.removeItem(k));
      }
      return d;
    },

    renombrar(dir, etiqueta) {
      const lista = this.lista();
      const i = lista.findIndex((x) => x.dir === dir);
      if (i < 0) return;
      lista[i] = { ...lista[i], etiqueta: String(etiqueta || '').trim() || lista[i].dir.split('@')[0] };
      this.guardar(lista);
    },
  };

  window.Almacen = {
    get nombre() { return activo.nombre; },

    /** En esta versión solo hay remoteStorage: no hay servidor propio. */
    usar() {
      activo = Remoto;
      return activo.nombre;
    },

    /** Promesa del arranque del almacén: la app la espera antes de pedir datos. */
    listo() { return this._listo || Promise.resolve('mongo'); },

    /** Al arrancar: siempre remoteStorage (no hay servidor). */
    iniciar() {
      activo = Remoto;
      if (Remoto.direccion()) {
        activo = Remoto;
        // ¿venimos de autorizar? el token llega en la URL
        try { Remoto.usarTokenDeLaUrl(); } catch (_) { /* nada */ }
        // se prepara y se guarda la promesa: la app espera a esto antes de pedir el historial
        this._listo = (async () => {
          if (Remoto._canje) { try { await Remoto._canje; } catch (_) { /* nada */ } }
          return Remoto.preparar(Remoto.direccion());
        })().catch((e) => {
          Remoto.ultimoError = String(e && e.message ? e.message : e);
          return 'error';
        });
      }
      return activo.nombre;
    },

    /** Los almacenes configurados en este móvil (sin secretos: dirección y etiqueta). */
    cuentas: Cuentas,

    /** Cambiar de almacén sin recargar: se pone su ficha y se prepara el cliente. */
    async usarCuenta(dir) {
      Cuentas.cambiar(dir);
      Remoto.olvidarCliente();
      await Remoto.preparar(dir);
      Cuentas.sellar(dir);
      return dir;
    },

    remoto: Remoto,
    /** No hay Servidor de Quémo en esta versión: quien lo llame se entera claro. */
    mongo: {
      nombre: 'mongo',
      actividades: async () => { throw new Error('esta versión no tiene servidor'); },
      historial: async () => { throw new Error('esta versión no tiene servidor'); },
    },

    // y los métodos, en corto, para no escribir «Almacen.almacen.x()»
    actividades: (d) => activo.actividades(d),
    historial: (l, progreso) => activo.historial(l, progreso),
    recorrido: (id) => activo.recorrido(id),
    guardarActividad: (a) => activo.guardarActividad(a),
    peso: () => activo.peso(),
    setPeso: (p) => activo.setPeso(p),
    favoritos: () => activo.favoritos(),
    guardarFavorito: (f) => activo.guardarFavorito(f),
    borrarFavorito: (id) => activo.borrarFavorito(id),
  };
})();
