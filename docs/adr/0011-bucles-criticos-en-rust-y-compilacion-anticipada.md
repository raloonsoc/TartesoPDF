# 0011. Bucles críticos en Rust y compilación anticipada

- Estado: Propuesto. Cambia los ADR 0001, 0003 y 0004
- Fecha: 2026-12-29

## Contexto

Cada medición de la arena, y cada página que abre quien lee, empieza en frío. Con el compilador en caliente de Bun, casi todo el tiempo de una página normal se iba en código sin optimizar. Bun 1.5.0 compila TypeScript a código máquina al construir (`--aot`), pero así no hay nadie que optimice después los bucles por píxel.

El ADR 0001 dejaba los bucles críticos para WebAssembly con su propio ADR. El 0003 los escribía con un ensamblador propio para no añadir otro lenguaje, y el 0004 generaba WebAssembly al ejecutar, que con `--aot` Bun solo interpreta.

## Decisión

- **El ejecutable se compila con `--aot`** y Bun 1.5.0.
- **Los bucles por píxel, muestra o bit se escriben en Rust** y se compilan a WebAssembly con SIMD. Todo lo demás sigue en TypeScript: objetos del PDF, fuentes, intérprete de contenidos, límites y decisiones.
- **Un módulo por tarea** en `rust/`: `pixels` (relleno de contornos simples, formas diminutas, imágenes y composición), `coverage` (cobertura del resto de contornos), `mesh` (triángulos y parches de los degradados de malla), `jpeg`, `jpx`, `inks` (tintas CMYK) y `calculator` (funciones PostScript). Ninguno usa paquetes externos ni la biblioteca estándar.
- **El módulo se guarda generado**, en base64, junto a quien lo usa (`src/raster/pixel-code.ts` y similares). Se escribe con `bun scripts/generate-rust-modules.ts`. Quien no toque Rust no necesita instalarlo, y Bun compila a código máquina los módulos que encuentra en base64.
- **La superficie de la página vive en la memoria del módulo** `pixels`, para no copiar filas. Las capas de menos de 16 384 píxeles siguen en memoria corriente.
- **Las funciones PostScript ya no generan WebAssembly.** Un intérprete en Rust ejecuta el programa preparado por `content`. El seno y el coseno son propios, iguales en Rust y en TypeScript, así que no dependen del sistema.
- **El camino en TypeScript se conserva donde el módulo no llega**: recorte por objeto, grupos con recorte entre elementos, modos de fusión no separables y capas pequeñas.
- **`pixels` solo rellena contornos que demuestra simples.** Suma áreas con signo, que solo valen si el contorno no se cruza ni se solapa. La demostración es geométrica, se guarda por glifo y, si no se consigue, el relleno va por el camino general.
- **Desaparece el ensamblador propio.** `src/wasm` y la cobertura escrita con él (ADR 0003) se sustituyen por `coverage`, que hace las mismas operaciones en el mismo orden. Solo cambia el desempate entre aristas que caen en el mismo punto.
- **Cada módulo de Rust pertenece a la carpeta que lo carga.** `raster` y `content` dejan de depender de `wasm`; las demás reglas de dependencias no cambian.

## Ficheros hostiles

Rust no ve el PDF: recibe tamaños que TypeScript ya ha validado y limitado. Aun así, cada acceso a la memoria del módulo comprueba su rango, y WebAssembly corta cualquier lectura fuera de ella. Un fallo del módulo cuesta esa imagen o esa página.

## Alternativas descartadas

- **Seguir con el ensamblador propio:** sin SIMD ni optimizador, cada bucle nuevo cuesta demasiado.
- **Pasar todo el motor a otro lenguaje:** obligaría a reescribirlo entero para ganar en bucles que ya están en Rust.
- **Bibliotecas nativas con `bun:ffi`:** un binario por plataforma y sin el aislamiento de WebAssembly.

## Consecuencias

- **Hay dos lenguajes.** Cambiar un módulo exige Rust, en la versión de `rust/rust-toolchain.toml`, y regenerar su código. El CI todavía no comprueba que lo guardado coincida con su fuente.
- **Una sola instrucción SIMD deja sin optimizar toda su función.** Con `--aot`, Bun optimiza las funciones de WebAssembly que no usan `v128` y compila las demás con su compilador rápido, que va casi a la mitad de velocidad (4,8 frente a 2,5 ns por seno con el mismo código escalar). Por eso:
  - El código escalar que más se repite (contornos, segmentos, píxeles de las letras, Huffman) vive en funciones propias, sin `v128` y con `#[inline(never)]` para que no se mezcle con el resto.
  - El SIMD se reserva para lo que procesa cuatro o más valores a la vez, o dos con muchas operaciones. Con dos valores de 64 bits y pocas operaciones no gana nada.
  - La vectorización automática de LLVM está desactivada en `rust/.cargo/config.toml`, porque metía SIMD donde no se había pedido.
- **`--aot` frena los bucles largos de TypeScript.** Nadie los vuelve a optimizar mientras se ejecutan, y una página que repite millones de veces lo mismo puede tardar más que con el compilador en caliente. Esos bucles son candidatos a pasar a Rust.
- **Los dibujos cambian como mucho un par de niveles** por la aritmética de 32 bits, salvo píxeles sueltos en los modos de fusión que dividen.
- **Solo las páginas extremas se dibujan con posiciones redondeadas.** Cuando una página ya ha vuelto a interpretar 32 MiB de formularios repetidos, los grupos aislados de hasta 64 píxeles que se han dibujado más de 256 veces se pintan una vez y se copian. La posición se redondea a 1/4 de píxel y los lados a 1/16, así que cada copia puede desplazarse hasta 1/8 de píxel, y las franjas de distintos workers pueden diferir en esa medida. Sin esto, la página agota su plazo y sale en blanco.
- Los tests comparan cada módulo con una respuesta calculada aparte: el área exacta, la fórmula de la norma o la versión en TypeScript.
