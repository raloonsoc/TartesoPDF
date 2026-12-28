# Visor local

El visor es un prototipo de lector de PDF que usa el motor desde una interfaz web en el propio equipo. Su decisión de diseño está en el [ADR 0007](adr/0007-visor-local-en-navegador.md).

## Cómo abrirlo

```bash
bun viewer/main.ts
```

El comando imprime una dirección `http://127.0.0.1:<puerto>/#token=…` y se queda atendiendo hasta que pulses `Ctrl+C`. Abre esa dirección completa en el navegador: el token del fragmento es lo que autoriza al navegador a hablar con el servidor local. Después, pulsa **Elegir fichero** o arrastra un PDF a cualquier parte de la ventana.

El fichero se lee en el navegador, se manda por HTTP al servidor local y se abre con `render.openDocument`; no se escribe en disco ni se envía a ningún servidor exterior. El servidor solo atiende en `127.0.0.1`, comprueba `Host`, `Origin` y el token en cada llamada, y sirve únicamente la interfaz y los recursos de marca de `docs/brand/`: no hay ninguna ruta que acepte nombres de fichero del sistema. Las fuentes y los iconos también salen del propio visor; sus licencias están en [`licencias-de-terceros.md`](licencias-de-terceros.md#recursos-del-visor).

## Cómo se usa

- **Panel lateral:** reúne la búsqueda, el índice del documento, que marca la sección que estás leyendo, y el estado del dibujo. Se oculta y se muestra con el primer botón de la barra. En ventanas de hasta 860 píxeles de ancho empieza cerrado y se abre por encima de la página.
- **Buscar:** `Ctrl+F` o `Cmd+F` abre el panel y lleva al buscador. `Intro` y `Mayús+Intro` recorren los resultados, y `Escape` borra la búsqueda.
- **Páginas:** las flechas de la barra, o las teclas de flecha izquierda y derecha, cambian de página.
- **Zoom:** el porcentaje de la barra abre un menú con los ajustes a la anchura y a la página completa y varios tamaños fijos. Los ajustes se mantienen al cambiar el tamaño de la ventana o plegar el panel. También valen `Ctrl` o `Cmd` con `+`, `-` y `0`.
- **Copiar:** arrastra sobre el texto y pulsa **Copiar**, `Ctrl+C` o `Cmd+C`.
- **Tema:** sigue el modo claro u oscuro del sistema.

## Límites del prototipo

- Subida máxima: 64 MiB por documento; 8 documentos abiertos y 256 MiB en total.
- Documentos de hasta 10.000 páginas.
- El lateral de dibujo se acota entre 32 y 3000 píxeles.
- Apertura: 10 s; dibujo de página: 15 s, además de los presupuestos propios del motor.
- La subida se lee por trozos y se corta al superar el límite; el servidor no reserva memoria fiándose de `Content-Length`.

## Medir el arranque en frío

```bash
bun run viewer/measure-cold.ts
bun run viewer/measure-cold.ts --pasadas 15 --lado 1000 --docs texto,vectorial,escaneo
```

Cada pasada lanza un proceso nuevo del servidor, abre el documento por HTTP, pide una página y lo cierra. La salida separa el tiempo hasta estar listo, la apertura, la petición de página y el diálogo del motor. Los resultados de referencia están en el [ADR 0007](adr/0007-visor-local-en-navegador.md).
