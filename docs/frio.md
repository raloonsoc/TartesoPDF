# Medir dónde se va el tiempo en frío

`just frio` compila `dist/tartesopdf`, dibuja la primera página de un conjunto fijo de documentos, un proceso nuevo cada vez, y reparte el tiempo entre arranque, apertura, interpretación, imágenes, píxeles y escritura. Sirve para ordenar las tareas de velocidad. La nota de la arena y sus tiempos se miden aparte: ver [`arena.md`](arena.md).

## Cómo repetirlo

```bash
just frio
just frio --pasadas 50 --perfiles 10
just frio --lado 2000 /ruta/a/mi-documento.pdf
```

| Opción | Qué cambia | Por defecto |
|---|---|---|
| `--pasadas N` | procesos sin instrumentar por documento | 21 |
| `--perfiles N` | perfiles por documento | 5 |
| `--lado PX` | lado largo del dibujo | 1000 |
| `FICHERO.pdf…` | documentos que se añaden al conjunto, sin espacios en la ruta | ninguno |

Con los valores por defecto tarda alrededor de un minuto. Cierra lo demás antes: la salida indica la carga media y avisa si es alta.

## El conjunto de documentos

Los construye [`tests/cold/corpus.ts`](../tests/cold/corpus.ts) en cada ejecución, siempre con los mismos bytes, así que no se guarda ni se descarga ningún PDF. La fuente incrustada es Liberation Mono, que ya está en el repositorio con su licencia OFL.

| Documento | Contenido |
|---|---|
| `texto` | Helvetica y Times sin incrustar y Liberation Mono incrustada |
| `vectorial` | rejilla con guiones y 500 figuras rellenas y trazadas |
| `escaneo` | página entera en JPEG gris de 1654 × 2338 |
| `transparencia` | opacidad, fusión Multiply, grupo y máscara suave |
| `degradado` | degradados axial, radial y por tramos, y una tinta `Separation` con función de tipo 4 |
| `pesada` | 20 000 figuras y 1 500 rótulos |
| `postscript` | sombreado de 260 × 260 pt cuya función de tipo 4, de unos 270 operadores con enteros, reales y condicionales, se evalúa píxel a píxel |

Los seis primeros son los documentos normales. `postscript` va aparte: no entra en la mediana de los normales y es el que informa sobre #33.

El motor no conoce estos documentos ni depende de ellos.

## Qué se mide y qué se estima

- **Medido**: pared, `abrir` y `pagina` salen de `dist/tartesopdf` sin instrumentar, un proceso cada vez y alternando documentos. Se dan la mediana, la peor y el recorrido intercuartílico (RIC). El arranque es la pared del binario sin argumentos, que carga todos los módulos y sale.
- **Estimado**: el protocolo de la arena no separa la interpretación de los píxeles. La orden compila en `dist/`, en una carpeta que borra al acabar, el mismo código, también con bytecode, con mapa de fuentes y sin acortar los nombres, lo ejecuta con `BUN_OPTIONS=--cpu-prof` (el binario compilado de Bun 1.4.5 lo admite) y agrupa las muestras tomadas dentro de `render-page.ts` por el fichero de `src/` más cercano de la pila. Esa proporción reparte el tiempo de `pagina`. Los tiempos del binario perfilado no se usan.
- **Derivado**: escritura y resto es lo que queda de la pared tras quitar apertura, página y arranque.

La tabla del reparto descompone una sola ejecución por documento, la de pared mediana (la inferior de las dos centrales si son pares), para no sumar medianas de ejecuciones distintas. El arranque es la excepción: se mide en otro proceso.

Un dibujo que agota su presupuesto sale con código 0 pero a medias, así que no cuenta: ni sus tiempos ni su perfil. La salida lo avisa y dice cuántos perfiles válidos quedan por documento. Un perfil sin muestras de la página tampoco vale; si un documento se queda sin ninguno, la orden imprime el informe y sale con error.

El reparto va por ficheros, no por naturaleza del trabajo: el color por píxel de un degradado o la conversión de las muestras de una imagen cuentan en `content`, es decir, en interpretación. Lo que el compilador JIT inserta dentro de otra función puede atribuirse a quien la llama.

El techo de cada tarea es la parte de la pared que desaparecería si su trabajo costara cero. No incluye compilar WebAssembly ni arrancar workers. El de #31 cuenta solo la cobertura y el barrido (`coverage.ts` y los `kernel*.ts`; antes de #31, `band.ts`) y la composición y el relleno (`composite.ts`, `blend.ts`, `fill.ts`, `fill-source.ts`, `surface.ts`). El de #32 cuenta todo `raster` y `render`, así que contiene al de #31 por construcción y compararlos no ordena esas dos tareas.

## Bytecode (2026-12-27, provisional)

`dist/tartesopdf` se compila con `--bytecode --format=esm`, para no analizar el JavaScript en cada arranque. Sin `--format=esm`, Bun 1.4.5 usa CommonJS en cuanto hay bytecode. El binario de perfil lleva las mismas dos opciones y, con ellas, sus muestras se siguen atribuyendo a `src/`.

Medianas en ms de 25 procesos en frío por caso, alternando los dos binarios, en un Apple M4 con una carga media de 6 a 8:

| Caso | Sin bytecode | Con bytecode |
|---|---:|---:|
| arranque (sin PDF) | 20,4 | 8,8 |
| página corriente `p00` de la arena, 488 px | 72,1 | 44,5 |
| página corriente `p106` de la arena, 488 px | 158,2 | 131,4 |
| página 500 del pergamino, 488 px | 125,1 | 98,1 |
| `texto` | 174,0 | 149,5 |
| `vectorial` | 172,4 | 148,5 |
| `escaneo` | 368,5 | 364,4 |
| `transparencia` | 177,9 | 166,9 |
| `degradado` | 97,0 | 81,9 |
| `pesada` | 2441,5 | 2515,6 |
| `postscript` | 509,8 | 486,4 |

En `pesada` no se puede concluir nada: la mediana subió un 3 %, y en otra tanda de 21 procesos el mínimo bajó de 2064 a 1898 ms. Hay que repetirla con el equipo en calma. El ejecutable pasa de 134,3 a 137,7 MB.

`just comprobar-binario`, que forma parte de `just release-preflight`, falla si el binario compilado no dibuja byte a byte lo mismo que el código fuente o si no dibuja una imagen que solo cabe descomprimida por filas, que es la que arranca el hilo de [ADR 0002](adr/0002-inflado-por-filas-en-un-hilo.md).

## Primera medición (2026-12-27, provisional)

Tomada antes de compilar con bytecode y con otros procesos trabajando en el equipo: los valores son orientativos y hay que repetirla con el equipo en calma. Al repetirla, se sustituyen esta salida y las conclusiones de debajo.

```
Tiempo en frío — TartesoPDF
Máquina: Apple M4, 16 GB
Bun: 1.4.5
Lado: 1000 px, página 1 de cada documento
Carga media: 1.9 al empezar y 2.7 al acabar, con 10 núcleos
Primer lanzamiento tras compilar (fuera de las tablas): 1146.5 ms

Tiempos medidos en ms (dist/tartesopdf sin instrumentar, 21 procesos nuevos por fila, uno cada vez; RIC: recorrido intercuartílico):
Documento           pared med.  pared peor  pared RIC  abrir med.  abrir peor  abrir RIC  página med.  página peor  página RIC
texto                     94.7       102.1        6.1         1.1         1.3        0.1         70.7         75.5         3.1
vectorial                 94.1       100.9        4.0         1.0         1.1        0.0         70.7         75.7         2.9
escaneo                  231.3       244.4       10.4         1.5         1.6        0.1        207.4        217.8         8.8
transparencia            123.8       135.2        6.1         1.0         1.1        0.0        100.8        105.9         4.2
degradado                 67.5        75.1        3.7         1.1         1.2        0.1         43.3         46.0         2.1
pesada                  1463.2      1512.1       83.0         1.1         1.3        0.0       1438.2       1485.8        81.1
postscript               251.6       259.0       11.4         1.0         1.1        0.0        227.5        234.4        10.0
arranque (sin PDF)        20.1        24.7        1.1           —           —          —            —            —           —

Reparto de una ejecución en frío, en ms:
Documento       Pared  Arranque  Apertura  Interpretación*  Imágenes*  Píxeles*  Motor y GC*  Escritura y resto**
texto            94.7      20.1       1.1              8.2        0.0      62.5          0.0                  2.8
vectorial        94.1      20.1       1.0              6.1        0.0      64.6          0.0                  2.4
escaneo         231.3      20.1       1.5             14.3      160.6      32.6          0.0                  2.3
transparencia   123.8      20.1       1.0             19.6        0.0      81.3          0.0                  1.9
degradado        67.5      20.1       1.1             19.2        0.0      24.1          0.0                  3.0
pesada         1463.2      20.1       1.1             46.5        0.0    1391.7          0.0                  3.7
postscript      251.6      20.1       1.0            216.8        0.0      10.0          0.0                  3.7
Cada fila descompone una sola ejecución, la de pared mediana (la inferior de las dos centrales si son pares). Pared y apertura son suyas; arranque es la mediana del proceso sin PDF, que es otra ejecución.
* Estimado: el tiempo de «página» de esa ejecución repartido según hasta 5 perfiles de un binario compilado con mapa de fuentes.
La interpretación incluye el color por píxel que calcula content (degradados y muestras de imagen).
** Derivado: pared − apertura − página − arranque; incluye leer argumentos, escribir el PPM y salir.

Reparto estimado del tiempo de «página» por módulo de src/:
Documento      Perfiles válidos  content  PostScript    cos  filters  fonts  images  raster  render  motor y GC
texto                    5 de 5    4.6 %       0.0 %  1.7 %    1.8 %  3.5 %   0.0 %  87.4 %   1.0 %       0.0 %
vectorial                5 de 5    7.3 %       0.0 %  0.6 %    0.6 %  0.0 %   0.0 %  91.0 %   0.4 %       0.0 %
escaneo                  5 de 5    6.3 %       0.0 %  0.3 %    0.2 %  0.0 %  77.4 %  15.6 %   0.1 %       0.0 %
transparencia            5 de 5   18.3 %       0.0 %  0.6 %    0.5 %  0.0 %   0.0 %  71.8 %   8.8 %       0.0 %
degradado                5 de 5   40.0 %       1.1 %  2.0 %    1.1 %  0.0 %   0.0 %  39.8 %  15.9 %       0.0 %
pesada                   5 de 5    2.2 %       0.0 %  0.2 %    0.7 %  0.1 %   0.0 %  96.6 %   0.2 %       0.0 %
postscript               5 de 5    3.5 %      91.6 %  0.3 %    0.2 %  0.0 %   0.0 %   1.9 %   2.5 %       0.0 %

Reparto estimado de raster por grupo de ficheros, en % del tiempo de «página»:
Grupo de raster         texto  vectorial  escaneo  transparencia  degradado  pesada  postscript
cobertura y barrido    49.8 %     50.4 %    0.0 %         14.1 %      4.3 %  73.4 %       0.0 %
ordenación de aristas  16.3 %      9.0 %    0.0 %          3.4 %      0.9 %   2.2 %       0.0 %
composición y relleno   8.8 %     12.7 %    8.2 %         28.2 %     24.0 %   8.9 %       1.9 %
aplanado               12.4 %     11.0 %    0.0 %          3.6 %      0.4 %   8.9 %       0.0 %
trazos y guiones        0.0 %      7.9 %    0.0 %          8.7 %      0.0 %   3.2 %       0.0 %
recorte                 0.0 %      0.0 %    0.0 %          0.2 %     10.2 %   0.0 %       0.0 %
imágenes                0.0 %      0.0 %    7.3 %          0.0 %      0.0 %   0.0 %       0.0 %
transparencia           0.0 %      0.0 %    0.0 %         13.6 %      0.0 %   0.0 %       0.0 %
mallas y otros          0.0 %      0.0 %    0.0 %          0.0 %      0.0 %   0.0 %       0.0 %

Funciones de raster con más tiempo propio en los documentos normales (estimado; incluye los nativos que llaman):
Función              Fichero       ms (suma)  % de raster  Documento que más aporta  sus ms
processBand          band.ts           296.3       18.1 %  pesada                     281.1
processSubBand       band.ts           295.8       18.1 %  pesada                     283.3
rasterizeEdges       coverage.ts       223.1       13.6 %  pesada                     199.4
contributeEdge       band.ts           145.6        8.9 %  pesada                     135.1
distributePiece      band.ts            98.9        6.0 %  pesada                      93.1
compositeNormalFast  composite.ts       92.9        5.7 %  pesada                      70.1
compositePixel       composite.ts       71.8        4.4 %  pesada                      49.2
validatePath         path.ts            43.7        2.7 %  pesada                      38.9
flattenPath          flatten.ts         39.5        2.4 %  pesada                      33.0
buildPathEdges       edges.ts           38.4        2.3 %  pesada                      28.0
writeFillRow         coverage.ts        36.9        2.3 %  pesada                      32.9
addPolygon           shape.ts           22.4        1.4 %  pesada                      20.5
finish               flatten.ts         20.6        1.3 %  pesada                      19.1
computeBounds        coverage.ts        19.3        1.2 %  pesada                      16.8
compositeOverPaper   composite.ts       15.2        0.9 %  texto                        3.8

Techo de cada tarea de velocidad, en % de la pared:
Issue (parte que puede tocar)                                            Mediana de los normales  Máximo  Documento del máximo  En «postscript»
#32 · varios núcleos (todo raster y render)                                               65.8 %  95.1 %  pesada                          4.0 %
#31 · WebAssembly en raster (cobertura, barrido, composición y relleno)                   39.1 %  80.9 %  pesada                          1.7 %
#33 · funciones PostScript (calculator-*)                                                  0.0 %   0.7 %  degradado                      82.6 %
El techo es lo que se ahorraría si esa parte costara cero, sin contar compilar WebAssembly ni arrancar workers: la ganancia real es menor.
#32 contiene a #31 por construcción (raster y render incluyen cobertura y composición): comparar sus dos techos no dice cuál va antes.
```

## Tras llevar la cobertura a WebAssembly (#31, 2026-12-27, provisional)

Comparación del binario anterior (`8aafb95`) con el de #31, 21 procesos nuevos de cada uno por documento, alternándolos, a 1000 px en un Apple M4 con Bun 1.4.5. La carga media estaba entre 7 y 8 con 10 núcleos, así que los tiempos absolutos salen inflados frente a la primera medición y solo valen las diferencias. Hay que repetirlo con el equipo en calma. Los ciclos son los de `/usr/bin/time -l` y aguantan mejor la carga que la pared.

| Documento | Pared antes (ms) | Pared después (ms) | Δ | Mciclos antes | Mciclos después | Δ |
|---|---|---|---|---|---|---|
| arranque (sin PDF) | 27,4 | 28,0 | +2,1 % | 77 | 78 | +1,1 % |
| página en blanco | 35,7 | 35,8 | +0,2 % | 134 | 133 | −1,1 % |
| un solo relleno | 47,2 | 42,9 | −9,1 % | 232 | 182 | −21,3 % |
| `texto` | 146,4 | 109,7 | −25,1 % | 919 | 563 | −38,8 % |
| `vectorial` | 145,8 | 119,6 | −18,0 % | 931 | 607 | −34,8 % |
| `escaneo` | 322,4 | 320,4 | −0,6 % | 1281 | 1278 | −0,2 % |
| `transparencia` | 159,8 | 162,7 | +1,9 % | 1092 | 909 | −16,8 % |
| `degradado` | 97,1 | 96,1 | −1,0 % | 520 | 510 | −1,8 % |
| `pesada` | 1947,9 | 1489,3 | −23,5 % | 7291 | 5600 | −23,2 % |
| `postscript` | 363,7 | 347,7 | −4,4 % | 1276 | 1277 | 0,0 % |

La página en blanco y la de un solo relleno no forman parte del conjunto de `just frio`. La mediana de la pared de los seis documentos normales baja de 153,1 a 141,2 ms en esta comparación. Las muestras del módulo WebAssembly aparecen en los perfiles como tiempo de `rasterizeEdges`, en `coverage.ts`.

## Orden que sale de la primera medición

1. **#31, WebAssembly en `raster`.** La cobertura y la composición son el 39 % de la pared en el documento normal mediano y el 81 % en `pesada`, y actúan en todos los documentos. Las funciones con más tiempo propio son el barrido por bandas (`band.ts`) y `rasterizeEdges`; el aplanado y la ordenación de aristas quedan fuera de ese techo y no son despreciables en `texto` y `vectorial`.
2. **#32, varios núcleos.** Puede repartir más que eso, porque incluye todo `raster` y `render`, pero en páginas que se dibujan en decenas de milisegundos arrancar workers puede costar más de lo que ahorra. Donde más puede ganar es en `pesada`. Que vaya después de #31 es un juicio, no un resultado de la medición.
3. **#33, funciones PostScript.** No llega al 1 % de la pared en ningún documento normal, aunque es el 83 % en `postscript`: importa para ese tipo de documento y no para el resto.

Fuera de esas tres tareas quedan dos costes visibles: descodificar el JPEG domina el documento `escaneo`, y el arranque ronda la quinta parte de la pared en los documentos ligeros.
