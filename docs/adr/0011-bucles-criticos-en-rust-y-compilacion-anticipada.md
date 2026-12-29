# 0011. Bucles críticos en Rust y compilación anticipada

- Estado: Propuesto. Cambia los ADR 0001, 0003 y 0004
- Fecha: 2026-12-29

## Contexto

Cada medición de la arena, y cada página que abre quien lee, empieza en frío. Con el compilador en caliente de Bun, casi todo el tiempo de una página normal se iba en código sin optimizar. Bun 1.5.0 compila TypeScript a código máquina al construir (`--aot`), pero así no hay nadie que optimice después los bucles por píxel.

El ADR 0001 dejaba los bucles críticos para WebAssembly con su propio ADR. El 0003 los escribía con un ensamblador propio para no añadir otro lenguaje, y el 0004 generaba WebAssembly al ejecutar, que con `--aot` Bun solo interpreta.

## Decisión

- **El ejecutable se compila con `--aot`** y Bun 1.5.0.
- **Los bucles por píxel, muestra o bit se escriben en Rust** y se compilan a WebAssembly con SIMD. Todo lo demás sigue en TypeScript: objetos del PDF, fuentes, intérprete de contenidos, límites y decisiones.
- **Un módulo por tarea** en `rust/`: `pixels` (relleno, imágenes y composición), `jpeg`, `jpx`, `inks` (tintas CMYK) y `calculator` (funciones PostScript). Ninguno usa paquetes externos ni la biblioteca estándar.
- **El módulo se guarda generado**, en base64, junto a quien lo usa (`src/raster/pixel-code.ts` y similares). Se escribe con `bun scripts/generate-rust-modules.ts`. Quien no toque Rust no necesita instalarlo, y Bun compila a código máquina los módulos que encuentra en base64.
- **La superficie de la página vive en la memoria del módulo** `pixels`, para no copiar filas. Las capas de menos de 65 536 píxeles siguen en memoria corriente.
- **Las funciones PostScript ya no generan WebAssembly.** Un intérprete en Rust ejecuta el programa preparado por `content`.
- **El camino en TypeScript se conserva donde el módulo no llega**: recorte por objeto, grupos con recorte entre elementos, modos de fusión no separables y capas pequeñas.
- **`pixels` solo rellena contornos que demuestra simples.** Suma áreas con signo, que solo valen si el contorno no se cruza ni se solapa. La demostración es geométrica, se guarda por glifo y, si no se consigue, el relleno va por el camino general.
- **Las reglas de dependencias no cambian.** Cada módulo de Rust pertenece a la carpeta que lo carga.

## Ficheros hostiles

Rust no ve el PDF: recibe tamaños que TypeScript ya ha validado y limitado. Aun así, cada acceso a la memoria del módulo comprueba su rango, y WebAssembly corta cualquier lectura fuera de ella. Un fallo del módulo cuesta esa imagen o esa página.

## Alternativas descartadas

- **Seguir con el ensamblador propio:** sin SIMD ni optimizador, cada bucle nuevo cuesta demasiado. Se conserva para la cobertura de contornos grandes, que ya estaba escrita.
- **Pasar todo el motor a otro lenguaje:** obligaría a reescribirlo entero para ganar en bucles que ya están en Rust.
- **Bibliotecas nativas con `bun:ffi`:** un binario por plataforma y sin el aislamiento de WebAssembly.

## Consecuencias

- **Hay dos lenguajes.** Cambiar un módulo exige Rust, en la versión de `rust/rust-toolchain.toml`, y regenerar su código. El CI todavía no comprueba que lo guardado coincida con su fuente.
- **Bun compila WebAssembly con su compilador rápido.** Guarda cada variable en la pila, así que el mismo código va a la mitad de velocidad que con el compilador en caliente (17 frente a 8 ns por píxel en las tintas). Al escribir Rust compensa evitar saltos y variables intermedias, y medir siempre el binario final.
- **Los dibujos cambian como mucho un par de niveles** por la aritmética de 32 bits, salvo píxeles sueltos en los modos de fusión que dividen.
- Los tests comparan cada módulo con una respuesta calculada aparte: el área exacta, la fórmula de la norma o la versión en TypeScript.
