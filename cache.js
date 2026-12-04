/* Quémo — caché local de los documentos del almacén.
 *
 * Para qué: un recorrido, una vez grabado, ya no cambia. Pedirlo entero cada vez que se abre
 * la app es tirar datos y tiempo. Aquí se guarda cada documento con su ETag; al listar la
 * carpeta se comparan las ETags y solo se descargan los nuevos o los que hayan cambiado.
 *
 * Se usa IndexedDB y no localStorage porque un recorrido con sus puntos pesa cientos de kB y
 * localStorage se queda en unos 5 MB en total.
 */
'use strict';

window.Cache = (() => {
  const NOMBRE = 'quemo-cache';
  const ALMACEN = 'docs';
  let promesa = null;

  function abrir() {
    if (promesa) return promesa;
    promesa = new Promise((resolver) => {
      try {
        const peticion = indexedDB.open(NOMBRE, 1);
        peticion.onupgradeneeded = () => {
          const db = peticion.result;
          if (!db.objectStoreNames.contains(ALMACEN)) db.createObjectStore(ALMACEN);
        };
        peticion.onsuccess = () => resolver(peticion.result);
        peticion.onerror = () => resolver(null);     // sin caché se sigue funcionando
        peticion.onblocked = () => resolver(null);
      } catch (_) { resolver(null); }
    });
    return promesa;
  }

  async function conAlmacen(modo, hacer) {
    const db = await abrir();
    if (!db) return null;
    return new Promise((resolver) => {
      try {
        const tx = db.transaction(ALMACEN, modo);
        const peticion = hacer(tx.objectStore(ALMACEN));
        tx.oncomplete = () => resolver(peticion ? peticion.result : undefined);
        tx.onerror = () => resolver(null);
        tx.onabort = () => resolver(null);
      } catch (_) { resolver(null); }
    });
  }

  return {
    /** Devuelve {cuerpo, etag} o null. */
    leer: (clave) => conAlmacen('readonly', (a) => a.get(clave)),

    guardar: (clave, cuerpo, etag) => conAlmacen('readwrite', (a) => a.put({ cuerpo, etag, ts: Date.now() }, clave)),

    borrar: (clave) => conAlmacen('readwrite', (a) => a.delete(clave)),

    /** Todo lo guardado de una cuenta (para borrarla de un golpe). */
    async borrarCuenta(cuenta) {
      const db = await abrir();
      if (!db) return;
      const claves = await conAlmacen('readonly', (a) => a.getAllKeys());
      if (!claves) return;
      const suyas = claves.filter((k) => String(k).startsWith(`${cuenta}|`));
      await conAlmacen('readwrite', (a) => { suyas.forEach((k) => a.delete(k)); });
    },

    /** Cuántos documentos hay guardados de una cuenta. */
    async contar(cuenta) {
      const claves = await conAlmacen('readonly', (a) => a.getAllKeys());
      if (!claves) return 0;
      return claves.filter((k) => String(k).startsWith(`${cuenta}|`)).length;
    },
  };
})();
