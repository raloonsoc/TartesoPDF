# 0003. Cobertura en WebAssembly con un ensamblador propio

- Estado: Aceptado. El ADR 0011 lleva la composición a un módulo en Rust
- Fecha: 2026-12-27

## Contexto

Cada medición de la arena es un proceso en frío, y el código JavaScript empieza en el intérprete. La medición de [`frio.md`](../frio.md) atribuía a cobertura, barrido, composición y relleno un 39 % de la pared en el documento normal mediano y un 81 % en `pesada`. El ADR 0001 dejó pendiente llevar esos bucles a WebAssembly. La restricción es no añadir otro lenguaje ni herramientas externas, y que el dibujo no cambie ni un byte.

## Decisión

- **Ensamblador propio en `src/wasm`.** Unas pocas funciones de TypeScript que escriben el formato binario de la especificación sobre arrays tipados, en tiempo lineal. No importa ningún otro módulo; `raster` lo usa hoy y `content` podrá usarlo para las funciones PostScript (#33).
- **La cobertura vive en WebAssembly**: recorrido de filas, bandas, cruces, ordenación y reparto de área. Usa la misma aritmética `f64` en el mismo orden, sin FMA ni SIMD relajado. No queda ningún camino en JavaScript.
- **La composición se queda en JavaScript.** La superficie sigue siendo un `Uint8ClampedArray` corriente, fuera de la memoria lineal. Los píxeles opacos cubiertos del todo, sin máscara ni opciones de pintura, se escriben directamente.
- **El módulo se guarda generado** en `src/raster/kernel-code.ts`, en base64. Se escribe con `bun scripts/generate-raster-kernel.ts` y un test falla si no coincide con su fuente (`src/raster/kernel-*.ts`). Así el ejecutable ni siquiera incluye el ensamblador.
- **Instancia perezosa.** El módulo se compila con el primer relleno o recorte; un documento que no rellena nada no compila nada.
- **Memoria propia y acotada.** Cada instancia tiene su memoria de trabajo, con tope de 2 GiB (`MAX_KERNEL_PAGES`). Antes de ampliarla, el módulo cuenta por tandas las aristas visibles en la memoria que ya tiene: si no hay ninguna, no se amplía, y lo auxiliar de cada arista activa se reserva según ese número. Las aristas y sus índices se dimensionan según el total, porque el módulo solo lee su propia memoria. Si no se puede crear la instancia o ampliar la memoria, se lanza `RasterError` y cuesta solo esa página. Un relleno anidado (un patrón que se pinta a mitad de otro) toma otra instancia. Solo se conservan las que ocupan hasta 64 MiB. WebAssembly interrumpe cualquier acceso fuera de su memoria.
- **El presupuesto no cambia.** El módulo llama a `charge` en los mismos momentos y con las mismas cantidades que antes, también a mitad de un relleno.

### Alternativas descartadas

Medidas en un Apple M4 con Bun 1.4.5, binario compilado sin bytecode y un proceso por medición, con otro trabajo en el equipo: son orientativas.

| Alternativa | Medida | Motivo |
|---|---|---|
| Ensamblar el módulo al arrancar | 2,4–3,1 ms el primer relleno, frente a 0,47–0,62 ms desde los bytes guardados (compilar el módulo, de unos 6 KB, son 0,25 ms) | Lo pagaría cada documento sencillo |
| Componer filas en WebAssembly | Copiar una fila de 18 px a la memoria lineal y de vuelta cuesta unos 180 ns, entre dos y cuatro veces lo que cuesta escribirla donde está | La superficie tendría que copiarse fila a fila |
| Superficie dentro de la memoria lineal | No medida | Evitaría la copia, pero ata la superficie a una memoria concreta: exige varias memorias por módulo o una instancia por superficie, y complica #32 |
| SIMD | Sin composición en el módulo no queda un bucle que lo aproveche sin cambiar el orden de las operaciones | El ensamblador no incluye instrucciones vectoriales |
| `memory.fill` sustituido por un bucle para borrar cada fila | Sin diferencia | Se deja `memory.fill` |
| Detectar cruces de otra forma | Anular la detección entera, que además se salta las subbandas, solo ahorra un 9 % de ciclos en `pesada` y nada en `texto` | La comparación por parejas está limitada a 64 aristas; ordenar por inserción no la abarata |
| `compositeOverPaper` con escrituras de 32 bits | Sin diferencia | No compensa |
| Otro lenguaje compilado a WebAssembly | No medida | El ADR 0001 y la tarea piden no añadir otro lenguaje ni su cadena de herramientas |

## Consecuencias

- Los resultados alternando los dos binarios están en [`frio.md`](../frio.md). La ganancia se concentra en los documentos con muchos rellenos; los que se van en imágenes, degradados o PostScript no cambian.
- **La velocidad depende del compilador escalonado de JavaScriptCore.** Desactivando el nivel BBQ, `pesada` pasa de 1,9 s a 25 s: el intérprete de WebAssembly es mucho más lento que el código compilado. Conviene volver a medir al cambiar la versión de Bun.
- **Mantenimiento.** El rasterizador se escribe como un árbol de instrucciones, más verboso que TypeScript y sin tipos para los valores de la pila; los errores los detecta `WebAssembly.Module` en los tests. Hay que regenerar `kernel-code.ts` tras cada cambio.
- **Perfiles.** Las muestras del módulo se atribuyen a `rasterizeEdges`, en `coverage.ts`.
- **Varios workers (#32).** El módulo no lee ni escribe la superficie: solo sus aristas y la cobertura de la fila. Cada worker tendrá su instancia y su memoria de trabajo, y podrá dibujar una franja de filas (`rowStart`, `rowEnd`) sobre una superficie en un `SharedArrayBuffer`. El `WebAssembly.Module` compilado se puede enviar a los workers. Nada de esto está implementado.
