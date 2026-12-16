# Quémo

Registro de recorridos en bici o andando, con GPS, desde el navegador. Sin servidor, sin
cuentas y sin base de datos: **tus datos se guardan en tu propio remoteStorage**.

### 👉 [Abrir la app: hermenegildofoofur.github.io/Quemo](https://hermenegildofoofur.github.io/Quemo/)

Se usa desde el navegador y se puede instalar como aplicación (PWA). Para grabar hace falta
HTTPS (GitHub Pages ya lo da) y una dirección de remoteStorage. La pareja del móvil es
[Quémo Burbuja](https://hermenegildofoofur.github.io/quemo-burbuja/), la burbuja flotante que
graba sobre cualquier app.

## Qué hace

- Graba recorridos con el GPS del móvil: distancia, tiempo, velocidad media y en movimiento,
  y calorías según el peso y el modo (a pie, bici, bici eléctrica en tres niveles).
- Calcula rutas con indicaciones giro a giro y hora estimada de llegada.
- Guarda destinos favoritos con nombre propio («casa», «trabajo», «gimnasio»).
- Historial de recorridos con detalle: mapa del trayecto, parciales cada kilómetro y tiempo.
- Funciona instalada como aplicación (PWA) y sigue grabando si cambias de app.

## Dónde viven tus datos

En **tu** almacén de [remoteStorage](https://remotestorage.io/): los recorridos como
documentos sueltos (`quemo/actividades/<id>.json`), más `quemo/favoritos.json` y
`quemo/ajustes.json`. La app no manda nada a ningún otro sitio ni guarda copia en un servidor
ajeno.

Para usarla necesitas una dirección de remoteStorage (`usuario@servidor`). Cualquiera vale:
un [remoteStorage Server](https://github.com/FreedomBox/remotestorage-server) propio, o el
proveedor que prefieras.

## Servicios que sí son externos

No hay servidor propio, así que la búsqueda y las rutas se piden a servicios públicos de
OpenStreetMap:

- **Photon** (`photon.komoot.io`): buscar destinos y poner nombre a un punto.
- **Valhalla de FOSSGIS** (`valhalla1.openstreetmap.de`): rutas en bici, a pie y en coche.

Ambos son gratuitos y abiertos, pero de uso moderado: la app cachea las respuestas para no
repetir peticiones. Si algún día esto crece, lo correcto es montar tu propio servidor de
búsqueda y rutas.

Datos de mapas: © colaboradores de OpenStreetMap.

## Cómo se ejecuta

Es estático: no hay que compilar nada para usarla, y se sirve tal cual desde GitHub Pages.
Para probarla en local hace falta un servidor estático (el service worker no funciona con
`file://`):

```sh
python3 -m http.server 8080
```

y abrir <http://localhost:8080/>.

Los estilos se generan con Tailwind:

```sh
npm run css      # web/estilos.css -> web/tailwind.css
```

## Estructura

```
web/
  index.html            la app entera (una sola página)
  app.vue.js            lógica: GPS, recorrido, historial, rutas, interfaz
  almacen.js            remoteStorage: permiso, lectura y escritura de los datos
  red.js                búsqueda y rutas (Photon y Valhalla)
  sw.js                 service worker (red primero, caché de respaldo)
  manifest.json         para instalarla como aplicación
  estilos.css           fuente de los estilos (se compila a tailwind.css)
```

## Créditos y licencia

Hecha por [HermenegildoFoofur](https://github.com/HermenegildoFoofur) para su uso diario, y
publicada por si a alguien más le sirve.

Licencia **AGPL-3.0**: puedes usarla, estudiarla, cambiarla y compartirla, pero si la ofreces
como servicio, también tienes que publicar los cambios. Ver [LICENSE](LICENSE).
