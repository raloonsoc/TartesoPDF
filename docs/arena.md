# Medir «Páginas corrientes» y el arranque en frío

`just arena RUTA` ejecuta la prueba de Páginas corrientes de la arena con el binario compilado `dist/tartesopdf` y mide el arranque en frío y el dibujo de una página. Para cada página del corpus lanza un proceso nuevo del binario (como mucho cuatro a la vez, con 30 s de límite) y compara el PPM con la respuesta de la arena. Después, una a una y sin nada en paralelo, cronometra varias páginas repartidas y el proceso mínimo (el binario sin argumentos, que sale con código 2): 15 procesos nuevos por página, con la mediana y la peor de cada medida, tomando el reloj de pared y los tiempos `s` de `abrir` y `pagina` del protocolo. El primer lanzamiento del binario recién compilado se mide antes que nada y no entra en las medianas: el sistema lo revisa y tarda mucho más.

Los tiempos solo valen con el equipo en calma. La salida indica la carga media; si se acerca al número de núcleos, hay que repetir la medición.

La nota sale del criterio y del corpus de la arena, no de una ronda oficial del mantenedor.

El reparto del tiempo en frío en documentos normales se mide aparte: ver [`frio.md`](frio.md).

La conformidad y la estabilidad se miden aparte: ver [`conformidad.md`](conformidad.md).

## Qué hace falta

- La arena clonada en el commit `3377830e62460e115f448ae11f2a4e8cd252a0f2` de <https://github.com/devruso-php-caca/pdf-arena>.
- El corpus en `out/corrientes` generado con la semilla `525608750` (320 páginas). `just arena` no lo genera si falta: lo dice y sale. Para generarlo, desde el clon de la arena, `python3 corrientes.py --semilla 525608750`, que tarda unos minutos.
- `uv` o un Python con `numpy`. `tests/arena/compare.py` importa `arena.leer_ppm`, `arena.encajar_como`, `corrientes.distintos` y `corrientes.bloques` del clon, sin copiarlos; se ejecuta con `uv run --no-project --with numpy python` o con `python3` si ya tiene numpy.
- El binario compilado: `just build` (la receta `arena` depende de `build`).

## Cómo repetirlo

```bash
git clone https://github.com/devruso-php-caca/pdf-arena.git RUTA
git -C RUTA checkout 3377830e62460e115f448ae11f2a4e8cd252a0f2
(cd RUTA && python3 corrientes.py --semilla 525608750)
just arena RUTA
```

`just arena RUTA` imprime la semilla, el lado, el commit de la arena, la máquina, la versión de Bun, la nota, el recuento por clase, la tabla por elemento de peor a mejor, la tabla por envoltorio, la tabla de tiempos y los problemas más repetidos que el motor escribe en stderr o en el evento de error. El directorio temporal que usa para los PPM se borra siempre.

## Primera medición (2026-12-26)

- Fecha: 2026-12-26
- Máquina: Apple M4, 16 GB
- Semilla: 525608750
- Commit de la arena: 3377830e62460e115f448ae11f2a4e8cd252a0f2
- Lado: 488 px
- Bun: 1.4.5

Salida de `just arena RUTA` (sin las líneas de compilación de `just`):

```
Páginas corrientes — TartesoPDF
Semilla: 525608750
Lado: 488 px
Commit de la arena: 3377830e62460e115f448ae11f2a4e8cd252a0f2
Máquina: Apple M4, 16 GB
Bun: 1.4.5
Nota: 3 de 320 (0.9 %)
Clases: bien 3, mal 222, blanco 95, error 0, cierre 0, cuelgue 0

Por elemento (de peor a mejor):
Elemento   Bien de total       %
alfa             0 de 47   0.0 %
aparte            0 de 8   0.0 %
axial            0 de 48   0.0 %
baldosa           0 de 8   0.0 %
bits              0 de 8   0.0 %
cajas             0 de 8   0.0 %
celda             0 de 8   0.0 %
cruce             0 de 8   0.0 %
desmedido         0 de 8   0.0 %
engano            0 de 8   0.0 %
escala            0 de 8   0.0 %
escaneo           0 de 8   0.0 %
form             0 de 48   0.0 %
funcion           0 de 8   0.0 %
fusion            0 de 8   0.0 %
grupo            0 de 49   0.0 %
heredado          0 de 8   0.0 %
imagen           0 de 49   0.0 %
largo             0 de 8   0.0 %
lista             0 de 8   0.0 %
lote              0 de 8   0.0 %
malla             0 de 8   0.0 %
masa              0 de 8   0.0 %
mascara          0 de 50   0.0 %
menuda            0 de 8   0.0 %
mosaico          0 de 50   0.0 %
plano             0 de 8   0.0 %
radial           0 de 50   0.0 %
recorte          0 de 50   0.0 %
repetida          0 de 8   0.0 %
sello             0 de 8   0.0 %
suelto            0 de 8   0.0 %
texto            0 de 48   0.0 %
texto_cid        0 de 51   0.0 %
trama             0 de 8   0.0 %
tramo             0 de 8   0.0 %
guiones          1 de 50   2.0 %
trazo            1 de 50   2.0 %
relleno          2 de 48   4.2 %
tabla            2 de 48   4.2 %
deforme           1 de 8  12.5 %
estado            1 de 8  12.5 %
puntos            1 de 8  12.5 %

Por envoltorio (de peor a mejor):
Envoltorio     Bien de total      %
ascii85              0 de 26  0.0 %
form                 0 de 25  0.0 %
girada               0 de 27  0.0 %
girada_stream        0 de 25  0.0 %
heredada             0 de 26  0.0 %
hibrida               0 de 7  0.0 %
lzw                  0 de 26  0.0 %
normal               0 de 27  0.0 %
stream               0 de 27  0.0 %
unidad               0 de 25  0.0 %
caja                 1 de 27  3.7 %
partido              1 de 27  3.7 %
incremental          1 de 25  4.0 %

Tiempos en frío (15 procesos nuevos por página, uno cada vez):
Carga media del equipo al empezar: 4.5 con 10 núcleos
Primer lanzamiento tras compilar (fuera de la tabla): 0.825 s
Fichero                  Pared mediana (s)  Pared peor (s)  abrir mediana (s)  abrir peor (s)  página mediana (s)  página peor (s)
p00                                  0.019           0.021              0.001           0.001               0.005            0.006
p106                                 0.026           0.026              0.001           0.001               0.012            0.013
p213                                 0.040           0.040              0.001           0.001               0.026            0.027
p319                                 0.021           0.054              0.001           0.003               0.007            0.021
mínimo (sin argumentos)              0.011           0.011                  —               —                   —                —

Problemas más repetidos (stderr y eventos de error):
Veces  Mensaje
   65  No se encontró el espacio de color /Pattern en los recursos
   50  Espacio de color no admitido: /Separation
   26  Content stream roto: filtro no admitido: /ASCII85Decode
   26  Content stream roto: filtro no admitido: /LZWDecode
   14  Espacio de color no admitido: /Pattern
    1  La fuente /AOYUHP+NotoSans-Regular es Type0 y no está admitida
    1  La fuente /AUPWSV+NotoSans-Regular es Type0 y no está admitida
    1  La fuente /AXGQRU+NotoSans-Regular es Type0 y no está admitida
    1  La fuente /BORGHG+NotoSans-Regular es Type0 y no está admitida
    1  La fuente /BZDIAX+NotoSans-Regular es Type0 y no está admitida
```

En la tabla por elemento, una página cuenta en cada uno de sus tres elementos, y solo es `bien` si pasa entera el umbral de su página. Los cierres y los cuelgues no se comparan y quedan fuera de `bien`.

## Qué issue abierta cubre cada elemento que falla

Cada página mezcla tres elementos y un envoltorio, así que un elemento que ya se dibuja bien también suma fallos de sus vecinos.

| Issue | Elementos que la necesitan |
|---|---|
| #12 · Mostrar fuentes compuestas y CMaps | `texto_cid` |
| #14 · Dibujar imágenes y JPEG | `aparte`, `bits`, `escaneo`, `imagen`, `repetida` |
| #15 · Recortar con paths y con texto | `engano`, `escala`, `largo`, `lote`, `recorte`, `texto_cid` |
| #16 · Componer transparencia y máscaras suaves | `alfa`, `baldosa`, `cajas`, `cruce`, `estado`, `fusion`, `grupo`, `mascara`, `repetida`, `sello` |
| #17 · Pintar degradados y mosaicos | `aparte`, `axial`, `baldosa`, `celda`, `desmedido`, `menuda`, `mosaico`, `radial`, `trama`, `tramo` |
| #23 · Completar los filtros de texto y LZW | envoltorios `ascii85` y `lzw` |
| #26 · Completar los espacios de color y las funciones | `funcion`, `lista` y cualquier página con un color `Separation` |
| #27 · Pintar mallas de color | `malla` |
| Sin issue clara: dibujar Form XObjects con `Do` | `form`, `fusion`, `grupo`, `heredado`, `sello` y el envoltorio `form` |

`deforme`, `guiones`, `masa`, `plano`, `puntos`, `relleno`, `suelto`, `tabla`, `texto` y `trazo` solo usan lo que ya está implementado. En las páginas revisadas a ojo coinciden con la respuesta y el fallo viene de otro elemento.
