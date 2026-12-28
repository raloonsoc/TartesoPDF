# Medir la conformidad

`tests/arena/conformance.ts` pasa al binario compilado `dist/tartesopdf` las pruebas de conformidad de la arena (PDFs válidos, una función de ISO 32000 por prueba) y, si se pide, las de estabilidad (ficheros hostiles y mutaciones). Cada caso es un proceso en frío. El corpus, el criterio, el límite de tiempo y el tope de memoria son los de la arena: se importan desde su clon, sin copiar nada. La nota es una medición local, no una ronda oficial.

## Cómo repetirla

Hacen falta el clon de la arena en el commit `3453051618f302b865bfc7dd30c3c4d9ca463e5f`, los corpus generados con la semilla `525608750` y `uv` o un Python con `numpy`.

```bash
git clone https://github.com/devruso-php-caca/pdf-arena.git RUTA
git -C RUTA checkout 3453051618f302b865bfc7dd30c3c4d9ca463e5f
(cd RUTA && python3 conforme.py todos --semilla 525608750)
(cd RUTA && python3 hostil.py todos --semilla 525608750)
just conformidad RUTA
just conformidad RUTA --estabilidad
```

Antes de medir se comprueba que los corpus están enteros (cada prueba, sus objetivos, cada caso hostil y los 150 ficheros de fuzzing); si falta algo, la orden termina con error y no da nota. Sin `--estabilidad` solo se mide la conformidad. La salida indica el commit de la arena, la máquina, la versión de Bun, la semilla, la nota total, la nota de cada grupo y cada caso que falla con su causa. Se lanzan tres casos a la vez; en un equipo muy cargado, un caso de estabilidad puede agotar su tiempo sin que el motor haya cambiado.

La estabilidad solo vigila el tope de memoria en macOS, porque así lo hace la arena.

## Nota actual (2026-12-28)

Apple M4 con 16 GB, Bun 1.4.5, motor de `a99f7bc`.

| Prueba | Nota | Fallan |
|---|---:|---|
| Conformidad | 124 de 124 (100 %) | Ninguno |
| Estabilidad | 359 de 361 (99,4 %) | `mosaico_estirado` e `ida_y_vuelta`, por tiempo |

La estabilidad se midió con la compilación anterior a cobrar por partes las funciones muestreadas y con el equipo muy cargado. `mosaico_estirado` no termina ni con 200 s, y el comando da 84 s a cada página ([ADR 0010](adr/0010-un-solo-plazo-por-pagina.md)). `ida_y_vuelta`, sola, termina en 30 s; en un equipo más lento puede pasar de los 45 s de la arena.

La prueba de la arena no cubre todo el estándar: las tablas siguientes salen de dibujar PDFs mínimos propios y de leer el motor.

## Límites conocidos

Detalles que faltan en funciones que sí se dibujan. No tienen issue: se abrirá si se notan en documentos normales.

| Función | Qué ve quien lee |
|---|---|
| Perfiles ICC de tabla, habituales en CMYK (§8.6.5.5) | Se usa el espacio alternativo del PDF, y los colores pueden desviarse |
| Imagen reducida porque no cabe entera | Sale borrosa al ampliarla mucho, y los bordes de su máscara pierden precisión |
| Imagen de más de 256 MB descomprimidos con `/SMask` o `/Mask`, o con filtros que no sean un solo `FlateDecode` | La imagen no sale, con aviso |
| Imagen descomprimida por filas de más de 8 GiB, de más de 2^32 píxeles o con algún lado mayor que 16 777 216 (65 535 con JPEG, JPX, CCITT o JBIG2), o con más de 2^26 muestras por fila | La imagen no sale, con aviso |
| Imagen de decenas de miles de píxeles de ancho y pocos de alto con una máscara al revés, o viceversa | La imagen no sale, con aviso |
| Varias imágenes de más de 256 MB descomprimidos en una página, o la misma alternada con otras | Se descomprimen cada vez y pueden agotar el plazo de la página |
| Imagen JPEG o JPX enorme con `Indexed` o máscara por color | La imagen no sale, con aviso |
| *Text knockout* con glifos Type 3 (§9.3.8) | Los glifos translúcidos solapados se oscurecen entre sí |
| `/TR` bajo un objeto translúcido (§11.7.5.2) | El color de debajo conserva la transferencia, cuando debería volver a la de la página |
| Texto enriquecido `/RV`, bordes nubosos `/BE`, líneas guía `/LL` e iconos de pulsador `/MK /I` sin apariencia | Se ve la versión sencilla: sin formato, borde recto, sin guías o sin icono |
| Texto árabe o hebreo en un campo sin apariencia | Los caracteres salen sin reordenar |

## Lo que no se va a hacer

| Función | Qué ve quien lee | Motivo |
|---|---|---|
| JPEG aritmético, de 12 bits, sin pérdidas o jerárquico | La imagen no sale, con aviso | ISO 32000-1 solo admite en DCTDecode el JPEG *baseline* y progresivo, de 8 bits (§7.4.8) |
| JPX de más de 16 bits por componente o HTJ2K | La imagen no sale, con aviso | El dibujo es de 8 bits y no hay documentos normales así; HTJ2K es posterior a ISO 32000-1 |
| Cifrado de clave pública (`/Adobe.PubSec`) | El documento no se abre | Requiere el certificado privado de quien lee y ni el protocolo ni la línea de órdenes tienen cómo recibirlo |
| Documentos con contraseña de apertura | El documento no se abre y se dice por qué | El protocolo de la arena no tiene dónde pasarla; corresponde al visor ([#37](https://github.com/raloonsoc/TartesoPDF/issues/37)) |
| Cifrado `/V 3` | El documento no se abre | Es un algoritmo que la norma no publica |
| Bandera `NoZoom` | La anotación crece con el lado pedido | Al dibujar a un tamaño en píxeles no existe un aumento del 100 %; corresponde al visor ([#38](https://github.com/raloonsoc/TartesoPDF/issues/38)) |
| Trazos con más de 524 288 guiones | Se dibujan continuos | Tope defensivo; ningún documento normal llega a él |
| Sobreimpresión (`/OP`, `/op`, `/OPM`) | Las tintas tapadas no se mezclan como en imprenta | Depende del dispositivo (§8.6.7) y la salida es una pantalla RGB |
| Tramado y generación de negro del estado gráfico | Nada en pantalla | Solo sirven para imprimir |
| Intención de salida (§14.11.5) | Un PDF/X o PDF/A se ve sin el perfil de la imprenta prevista | La norma la ofrece como perfil posible para producción, no obliga a usarla al mostrar en pantalla |
| XFA, JavaScript, multimedia y 3D | Se ve la página estática del PDF | Piden un motor aparte y quedan fuera de dibujar páginas |

## Investigado y conforme

- **Type 3 en los modos de texto 4 a 6:** se pinta y no recorta. Es lo que pide §9.3.6, que solo da efecto al modo 3.
- **`/Matte` con una máscara de otro tamaño:** la imagen se dibuja sin deshacer la mezcla. El fichero no es válido, porque los tamaños deben coincidir (tabla 145).
- **JPX con región de interés** generada con `opj_compress -ROI`: se dibuja.
