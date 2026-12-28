# 0001. Bun y un motor propio

- Estado: Aceptado. El ADR 0011 añade Rust para los bucles críticos y la compilación anticipada
- Fecha: 2026-12-26

## Contexto

TartesoPDF compite en PDF arena, que acepta cualquier lenguaje. La nota es la media de rendimiento, interactividad, fidelidad, estabilidad y conformidad, multiplicada por la media de páginas corrientes y PDFs reales. Al escribir esto, ningún lector de la arena usaba Bun. Cada medición arranca un proceso nuevo, y los PDFs de internet se abren en un sandbox sin red y con escritura limitada a carpetas temporales.

## Decisión

- **Entorno:** Bun, fijado en una versión exacta, con TypeScript comprobado por `tsc`.
- **Motor:** escrito desde cero. Ni otro motor de PDF ni paquetes de npm en ejecución.
- **Lo que trae Bun:** se puede usar su Deflate, y se declara en la ficha de la arena.
- **Entrega:** un ejecutable de `bun build --compile`, para que la arena lo lance como a cualquier lector nativo.
- **Herramientas:** Biome para formato y lint, `bun test` para los tests y `just` como punto de entrada. Todas son solo de desarrollo.

### Alternativas descartadas

- PDFium con `bun:ffi`: mucho menos trabajo, pero sacaría como mucho una nota parecida a la de PDFium y no sería un motor propio.
- Nim: velocidad nativa desde el primer milisegundo, pero menos gracia para presentarse, y compilar funciones PostScript exigiría escribir código ARM64 a mano en vez de WebAssembly.
- Go: la arena ya tiene un lector en Go.

## Consecuencias

- El arranque en frío es el mayor riesgo, sobre todo para la interactividad. Hay que medirlo pronto y con el binario compilado.
- Los bucles críticos pueden acabar en WebAssembly con SIMD. Eso necesitará su propio ADR.
- Hay que escribir aquí todos los formatos de fuente y códecs de imagen, salvo lo que ya traiga Bun.
