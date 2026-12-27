# Medir dónde se va el tiempo en frío

`just frio` compila `dist/tartesopdf`, dibuja la primera página de un conjunto fijo de documentos normales, un proceso nuevo cada vez, y reparte el tiempo entre arranque, apertura, interpretación, imágenes, píxeles y escritura. Sirve para ordenar las tareas de velocidad. La nota de la arena y sus tiempos se miden aparte: ver [`arena.md`](arena.md).

## Cómo repetirlo

```bash
just frio
just frio --pasadas 50 --perfiles 10
just frio --lado 2000 /ruta/a/mi-documento.pdf
```

| Opción | Qué cambia | Por defecto |
|---|---|---|
| `--pasadas N` | procesos sin instrumentar por documento | 25 |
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

El motor no conoce estos documentos ni depende de ellos.

## Qué se mide y qué se estima

- **Medido**: pared, `abrir` y `pagina` salen de `dist/tartesopdf` sin instrumentar, un proceso cada vez y alternando documentos. Se dan la mediana, la peor y el recorrido intercuartílico (RIC). El arranque es la pared del binario sin argumentos, que carga todos los módulos y sale.
- **Estimado**: el protocolo de la arena no separa la interpretación de los píxeles. La orden compila aparte el mismo código con `--compile --minify --sourcemap`, lo ejecuta con `BUN_OPTIONS=--cpu-prof` (el binario compilado de Bun 1.4.5 lo admite) y agrupa las muestras tomadas dentro de `render-page.ts` por el módulo de `src/` más cercano de la pila. Esa proporción reparte la mediana medida de `pagina`. Los tiempos del binario perfilado no se usan.
- **Derivado**: escritura y resto es la mediana de pared − `abrir` − `pagina` − arranque.

El reparto va por módulos, no por naturaleza del trabajo: el color por píxel de un degradado o la conversión de las muestras de una imagen cuentan en `content`, es decir, en interpretación. Lo que el compilador JIT inserta dentro de otra función se atribuye a quien la llama.

El techo de cada tarea es la parte de la pared que desaparecería si su trabajo costara cero. No incluye compilar WebAssembly ni arrancar workers.

## Primera medición (2026-12-27, provisional)

Tomada con otros procesos trabajando en el equipo: los valores son orientativos y hay que repetirla con el equipo en calma. Al repetirla, se sustituyen esta salida y las conclusiones de debajo.

```
Tiempo en frío — TartesoPDF
Máquina: Apple M4, 16 GB
Bun: 1.4.5
Lado: 1000 px, página 1 de cada documento
Carga media: 2.6 al empezar y 2.7 al acabar, con 10 núcleos
Primer lanzamiento tras compilar (fuera de las tablas): 1062.3 ms

Tiempos medidos en ms (dist/tartesopdf sin instrumentar, 25 procesos nuevos por fila, uno cada vez; RIC: recorrido intercuartílico):
Documento           pared med.  pared peor  pared RIC  abrir med.  abrir peor  abrir RIC  página med.  página peor  página RIC
texto                     97.8       106.7        4.0         1.2         2.6        0.1         73.0         78.7         2.7
vectorial                 98.4       112.7        2.6         1.0         1.1        0.0         74.1         88.2         2.5
escaneo                  236.6       314.9        5.2         1.6         1.7        0.1        211.1        290.8         2.1
transparencia            131.6       205.5        6.7         1.1         1.2        0.0        106.2        179.5         6.0
degradado                 70.5        92.7        2.0         1.1         1.6        0.1         44.9         57.0         1.1
pesada                  1471.6      1516.5       24.8         1.1         2.8        0.1       1446.9       1490.2        24.1
arranque (sin PDF)        20.3        23.7        0.6           —           —          —            —            —           —

Reparto de una ejecución en frío, en ms:
Documento      Arranque  Apertura  Interpretación*  Imágenes*  Píxeles*  Motor y GC*  Escritura y resto**
texto              20.3       1.2              8.4        0.0      64.7          0.0                  3.4
vectorial          20.3       1.0              4.7        0.0      69.4          0.0                  3.2
escaneo            20.3       1.6             13.5      164.5      33.1          0.0                  3.2
transparencia      20.3       1.1             20.1        0.0      86.1          0.0                  3.1
degradado          20.3       1.1             20.7        0.0      24.2          0.0                  4.2
pesada             20.3       1.1             43.4        0.0    1403.5          0.0                  3.7
Arranque y apertura: medidos (proceso sin PDF y tiempo de «abrir»).
* Estimado: la mediana medida de «página» repartida según 5 perfiles por documento de un binario compilado con mapa de fuentes.
La interpretación incluye el color por píxel que calcula content (degradados y muestras de imagen).
** Derivado: pared − abrir − página − arranque; incluye leer argumentos, escribir el PPM y salir.

Reparto estimado del tiempo de «página» por módulo de src/:
Documento      content  PostScript    cos  filters  fonts  images  raster  render  motor y GC
texto            4.4 %       0.0 %  1.9 %    1.9 %  3.3 %   0.0 %  87.1 %   1.4 %       0.0 %
vectorial        5.1 %       0.0 %  0.6 %    0.6 %  0.0 %   0.0 %  93.1 %   0.6 %       0.0 %
escaneo          5.9 %       0.0 %  0.3 %    0.2 %  0.0 %  77.9 %  15.6 %   0.1 %       0.0 %
transparencia   17.8 %       0.0 %  0.7 %    0.5 %  0.0 %   0.0 %  71.6 %   9.4 %       0.0 %
degradado       41.9 %       1.0 %  2.1 %    1.1 %  0.0 %   0.0 %  38.6 %  15.3 %       0.0 %
pesada           2.1 %       0.0 %  0.2 %    0.6 %  0.2 %   0.0 %  96.8 %   0.2 %       0.0 %

Techo de cada tarea de velocidad, en % de la pared (documentos del conjunto fijo):
Issue (parte que puede tocar)              Mediana entre documentos  Máximo  Documento del máximo
#32 · varios núcleos (raster y render)                       65.8 %  95.4 %  pesada
#31 · WebAssembly en raster (raster)                         61.4 %  95.2 %  pesada
#33 · funciones PostScript (calculator-*)                     0.0 %   0.6 %  degradado
El techo es lo que se ahorraría si esa parte costara cero, sin contar compilar WebAssembly ni arrancar workers: la ganancia real es menor.
```

## Orden que sale de esta medición

1. **#31, WebAssembly en `raster`.** El rasterizador es la mayor parte de la pared en el documento mediano y casi toda en la página pesada, y afecta a todos los documentos que dibujan formas o texto.
2. **#32, varios núcleos.** Su techo es algo mayor porque incluye `render`, pero en páginas que se dibujan en decenas de milisegundos arrancar workers puede costar más de lo que ahorra. Donde más puede ganar es en `pesada`.
3. **#33, funciones PostScript.** No llega al 1 % en ningún documento del conjunto. Solo pesa en documentos que evalúan funciones de tipo 4 por píxel, que no están en él; se pueden medir pasándolos como argumento.

Fuera de esas tres tareas quedan dos costes visibles: descodificar el JPEG domina el documento `escaneo`, y el arranque ronda la quinta parte de la pared en los documentos ligeros.
