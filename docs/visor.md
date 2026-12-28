# Visor local

El visor es un prototipo de lector de PDF que usa el motor desde una interfaz web en el propio equipo. Su decisión de diseño está en el [ADR 0007](adr/0007-visor-local-en-navegador.md).

## Cómo abrirlo

```bash
bun viewer/main.ts
```

El comando imprime una dirección `http://127.0.0.1:<puerto>/#token=…` y se queda atendiendo hasta que pulses `Ctrl+C`. Abre esa dirección completa en el navegador: el token del fragmento es lo que autoriza al navegador a hablar con el servidor local. Después, usa **Abrir PDF** o arrastra un fichero sobre la zona de lectura.

El fichero se lee en el navegador, se manda por HTTP al servidor local y se abre con `render.openDocument`; no se escribe en disco ni se envía a ningún servidor exterior. El servidor solo atiende en `127.0.0.1`, comprueba `Host`, `Origin` y el token en cada llamada, y sirve únicamente la interfaz y los recursos de marca de `docs/brand/`: no hay ninguna ruta que acepte nombres de fichero del sistema.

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
