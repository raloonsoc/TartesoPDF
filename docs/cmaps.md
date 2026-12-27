# Recursos de CMaps predefinidos

`src/fonts/cmap-resources.bin` contiene los 189 CMaps no obsoletos publicados por Adobe en [`adobe-type-tools/cmap-resources`](https://github.com/adobe-type-tools/cmap-resources), en el commit [`f5cf3bca7fdfeaceb77aa82847e974f2306c20b4`](https://github.com/adobe-type-tools/cmap-resources/tree/f5cf3bca7fdfeaceb77aa82847e974f2306c20b4).

## Procedencia y licencia

- Origen: los ficheros `*/CMap/*` del archivo `cmap-resources.zip` de ese commit, excluyendo la carpeta `deprecated/` (que contiene 13 CMaps). Quedan 189 entradas con nombres únicos.
- Licencia: la del proyecto original, copiada literalmente en [`src/fonts/LICENSE-cmap-resources.md`](../src/fonts/LICENSE-cmap-resources.md) (`Copyright 1990-2023 Adobe. All rights reserved.`, licencia BSD de tres cláusulas).
- El binario se carga a demanda desde `src/fonts/cmap-resources.ts` con `import cmapArchivePath from './cmap-resources.bin' with { type: 'file' }` y `readFileSync`; el índice se lee una vez y cada CMap solo se descomprime cuando se pide. El empaquetado compilado de Bun conserva el fichero incrustado con `{ type: 'file' }`.
- Comprobación del recurso generado: 189 entradas, 2 499 087 bytes, SHA-256 `deea7e5104ac6911e956e585e55a4f8f165b50227d12fabe6ca599d611aac3cd`.

## Formato del archivo

Todo es big-endian:

1. Cabecera: 8 bytes ASCII `TCMAP001`, seguidos de `uint32` con el número de entradas.
2. Índice: por cada entrada, `uint16` con la longitud del nombre, el nombre en ASCII, `uint32` con el desplazamiento absoluto de los datos, `uint32` con la longitud comprimida y `uint32` con la longitud sin comprimir.
3. Datos: cada CMap comprimido por separado con DEFLATE sin cabecera zlib (`deflateRawSync`/`inflateRawSync`).

Los nombres se ordenan alfabéticamente para que el archivo sea determinista. Al cargar se comprueba la cabecera, los límites de cada entrada, el tamaño máximo del CMap descomprimido y que la longitud descomprimida coincida con la declarada.

## Cómo regenerarlo

1. Descargar o clonar el repositorio de Adobe en el commit indicado:

   ```sh
   git clone https://github.com/adobe-type-tools/cmap-resources.git
   cd cmap-resources
   git checkout f5cf3bca7fdfeaceb77aa82847e974f2306c20b4
   ```

   También sirve el ZIP del commit (`cmap-resources-f5cf3bca7fdfeaceb77aa82847e974f2306c20b4.zip`) descomprimido.

2. Copiar `LICENSE.md` a `src/fonts/LICENSE-cmap-resources.md`.

3. Ejecutar el siguiente script de Bun con la ruta de la raíz del repositorio de Adobe y la ruta del binario de salida:

   ```ts
   // generar-cmaps.ts
   import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
   import { basename, join, relative, sep } from 'node:path';
   import { deflateRawSync } from 'node:zlib';

   const root = process.argv[2];
   const output = process.argv[3];
   if (!root || !output) throw new Error('uso: bun generar-cmaps.ts <raiz-adobe> <salida.bin>');

   const files: { name: string; path: string }[] = [];
   function walk(dir: string): void {
     for (const item of readdirSync(dir)) {
       const full = join(dir, item);
       if (statSync(full).isDirectory()) {
         walk(full);
         continue;
       }
       const parts = relative(root, full).split(sep);
       if (parts.includes('deprecated') || !parts.includes('CMap')) continue;
       files.push({ name: basename(full), path: full });
     }
   }
   walk(root);
   files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

   const entries = files.map((file) => {
     const original = readFileSync(file.path);
     const compressed = deflateRawSync(original, { level: 9 });
     return { name: file.name, original, compressed };
   });
   const indexSize = entries.reduce((total, entry) => total + 2 + entry.name.length + 12, 0);
   let offset = 12 + indexSize;
   const header = Buffer.alloc(offset);
   header.write('TCMAP001', 0, 'ascii');
   header.writeUInt32BE(entries.length, 8);
   let cursor = 12;
   for (const entry of entries) {
     header.writeUInt16BE(entry.name.length, cursor);
     cursor += 2;
     header.write(entry.name, cursor, 'ascii');
     cursor += entry.name.length;
     header.writeUInt32BE(offset, cursor);
     header.writeUInt32BE(entry.compressed.length, cursor + 4);
     header.writeUInt32BE(entry.original.length, cursor + 8);
     cursor += 12;
     offset += entry.compressed.length;
   }
   writeFileSync(output, Buffer.concat([header, ...entries.map((entry) => entry.compressed)]));
   console.log(`CMaps: ${entries.length}, ${offset} bytes`);
   ```

   ```sh
   bun generar-cmaps.ts ../cmap-resources ../TartesoPDF/src/fonts/cmap-resources.bin
   ```

El script no incluye los CMaps de `deprecated/` y debe producir las mismas 189 entradas. Las pruebas de `tests/fonts-cmap-resources.test.ts` comprueban el recuento, algunos nombres representativos, la licencia y la carga de CMaps horizontales, verticales y con `usecmap`.
