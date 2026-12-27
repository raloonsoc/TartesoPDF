# Medir PDFs reales

Esta es la medición local y repetible de los PDFs reales de la arena. No es una ronda oficial: sirve para comparar el lector con los jueces sobre un corpus que no hemos escrito nosotros, ver qué falla y agrupar los fallos por causa probable.

El corpus de partida son las **795 páginas** de `medir/reales_corpus.json` del commit `3377830e62460e115f448ae11f2a4e8cd252a0f2` de <https://github.com/devruso-php-caca/pdf-arena>, sacadas de los PDFs de prueba de pdf.js en el commit `fee7cd0a70f98f3b3daed070ea6a3e16596b842d`. La medición se hace en Windows con tres jueces: **PyMuPDF 2.0**, **pypdfium2 5.14.0** con **numpy 2.4.6** y **Poppler 26.09.0**, sin PDFKit. Con `reales.trio` de la arena quedan **679 páginas con consenso**; las demás no se puntúan.

## Metodología

- Las referencias se dibujan a 800 px de lado mayor, primera página, y se reducen a bloques de 8×8 px (media redondeada a `uint8`).
  - PyMuPDF: `get_pixmap` con `alpha=False` y escala `800 / max(ancho, alto)`.
  - PDFium: `FPDFBitmap_BGRx`, fondo blanco y render con `FPDF_ANNOT`.
  - Poppler: `pdftoppm -singlefile -cropbox -scale-to 800 -aa yes -aaVector yes`.
- El consenso de cada página se calcula con `reales.trio` sobre los tres jueces; se guardan los npz de bloques y `consensus.json`.
- La medición lanza el binario en frío, un proceso nuevo por página y como mucho cuatro a la vez, dentro de un directorio temporal vacío, con el límite de 25 s y la orden `BINARIO PDF 800 r 1`. El PPM se reduce a bloques 8×8 y se juzga con `reales.juzgar`, reutilizando `reales.coinciden` y el criterio de la arena.
- La salida de la medición es un JSON por página con `[clase, mensaje]`; las clases son `bien`, `mal`, `blanco`, `error`, `cierre` y `cuelgue`.
- El límite para generar la referencia de Poppler es de 120 segundos por página. Las referencias son pesadas y se guardan en una carpeta externa (`REFS`): `mupdf.npz`, `pdfium.npz`, `poppler.npz` y `consensus.json`. No se versionan en este repositorio, igual que los PDFs, las salidas generadas ni código de terceros.

## Qué hace falta

- La arena clonada en `3377830e62460e115f448ae11f2a4e8cd252a0f2`, con `medir/reales.py`, `medir/arena.py` y `medir/reales_corpus.json`.
- Los PDFs de pdf.js en `fee7cd0a70f98f3b3daed070ea6a3e16596b842d` (por ejemplo en `out/reales/pdfjs/test/pdfs` tras usar `medir/reales.py bajar`), o una copia equivalente de `test/pdfs`.
- Un Python externo con `numpy 2.4.6` y, para generar referencias y detectar anotaciones, `PyMuPDF 2.0` y `pypdfium2 5.14.0`. Los scripts se ejecutan como `compare.py`: no añaden paquetes al proyecto.
- Poppler 26.09.0 con `pdftoppm` (`pdftoppm.exe` en Windows), pasado con `--pdftoppm`.
- Bun 1.4.5 para los scripts de TypeScript.
- Un binario compilado de TartesoPDF y, para los diagnósticos, el código fuente de la misma versión que lo produjo.

## Cómo repetirlo

Los nombres `ARENA`, `PDFJS`, `REFS`, `BINARIO`, `SALIDA` y `PDFTOPPM` son rutas de ejemplo; las herramientas no llevan rutas locales dentro.

### 1. Generar o verificar la caché de referencias

Solo hace falta generar la caché si todavía no existe:

```bash
python -B tests/arena/real-references.py \
  --arena ARENA \
  --pdfs PDFJS/test/pdfs \
  --refs REFS \
  --pdftoppm PDFTOPPM
```

Para comprobar una caché ya generada sin volver a dibujar referencias:

```bash
python -B tests/arena/real-references.py --arena ARENA --refs REFS --verify
```

La verificación lee los npz y `consensus.json`, comprueba que el consenso coincide con `reales.trio` y que los bloques de las páginas juzgadas tienen forma y tipo válidos. Para probar también la generación, esta prueba externa vuelve a dibujar la primera página del consenso en una carpeta temporal con los tres jueces. Requiere las herramientas de Python y Poppler, por lo que se ejecuta aparte de `bun test`.

```bash
python -B tests/arena/real-tools.test.py
python -B tests/arena/real-references.test.py --arena ARENA --pdfs PDFJS/test/pdfs --refs REFS --pdftoppm PDFTOPPM
```

### 2. Medir el binario

```bash
python -B tests/arena/real-measure.py \
  --arena ARENA \
  --pdfs PDFJS/test/pdfs \
  --refs REFS \
  --binary BINARIO \
  --out SALIDA/real-score.json
```

Antes de lanzar el binario valida la caché de referencias de la misma manera que `--verify`. Para validar las referencias de una medición anterior no hace falta regenerarlas: se puede apuntar `--refs` a la carpeta externa que ya tiene los npz y `consensus.json`.

### 3. Diagnosticar los fallos

```bash
bun tests/arena/real-diagnose.ts \
  --source FUENTE \
  --pdfs PDFJS/test/pdfs \
  --score SALIDA/real-score.json \
  --out SALIDA/diagnostics.json
```

`FUENTE` es la raíz del checkout cuyo `src/` corresponde al binario medido; si se omite, se usa este repositorio. Para cada página con clase `mal`, `blanco` o `error`, el script abre el PDF con `openDocument` y dibuja la página 0 a 800 px con `renderPage`, y guarda `[clase, problemCount, problemas únicos hasta 12]`. Si la apertura o el dibujo lanzan un error, guarda una lista con ese mensaje. Para las clases de cierre y cuelgue conserva el diagnóstico del proceso sin volver a dibujar la página.

### 4. Detectar anotaciones en las páginas sin avisos

```bash
python -B tests/arena/real-annotations.py \
  --arena ARENA \
  --pdfs PDFJS/test/pdfs \
  --score SALIDA/real-score.json \
  --diagnostics SALIDA/diagnostics.json \
  --out SALIDA/annotations.json
```

Solo mira las páginas fallidas que no tienen ningún aviso. Dibuja cada una con PyMuPDF a 800 px con `annots=True` y con `annots=False`, reduce los dos dibujos a bloques de 8×8 y compara con `reales.coinciden`. Guarda por página `different`, `distinct` e `ink`. En la medición de referencia, de 76 páginas sin avisos, 39 cambian al quitar las anotaciones.

### 5. Clasificar las causas probables

```bash
bun tests/arena/real-classify.ts \
  --score SALIDA/real-score.json \
  --diagnostics SALIDA/diagnostics.json \
  --annotations SALIDA/annotations.json \
  --out SALIDA/classifications.json
```

El resultado tiene una causa por página fallida:

- Si hay avisos, se toma el **primer aviso** de la lista de diagnósticos que encaja con una regla. Es una causa probable, no una prueba: una página puede tener varios problemas y el primero no siempre es el único.
- Si no hay avisos, la causa es `annotations` cuando PyMuPDF cambia al quitar las anotaciones y `no-warning` cuando no.
- Una página `bien` no se clasifica. Un aviso que no encaja en ninguna regla acaba en `other`.

`classifications.json` guarda también el recuento por causa y la causa de cada página fallida, y la orden imprime la tabla de recuentos.

## Causas probables

Cada página fallida se cuenta una sola vez. Los diagnósticos permiten proponer una causa en 155 de los 192 fallos.

| Causa (`id`) | Criterio en el diagnóstico | Páginas |
|---|---|---:|
| `annotations` | Sin avisos y `reales.coinciden` falso entre PyMuPDF con y sin anotaciones | 39 |
| `no-warning` | Sin avisos y sin diferencia al quitar anotaciones | 37 |
| `color-spaces-functions` | `Espacio de color no admitido…`, `El espacio de color … todavía no se admite…`, `Espacio de color del sombreado no admitido…` o `Función PDF de tipo … no admitida` | 25 |
| `type3` | `La fuente … es Type3 y no está admitida` | 18 |
| `damaged-fonts` | `No se pudo leer el programa de la fuente…` (sin filtro) o `No se pudo leer el glifo…` | 13 |
| `non-embedded-fonts` | `La fuente … no tiene un programa de fuente incrustado` | 12 |
| `filters` | `filtro no admitido: …` en content streams, imágenes o programas de fuente | 12 |
| `direct-masks` | `Las máscaras de imagen directas todavía no se admiten`, `/Mask debe ser un stream de imagen…` o `/Mask: la máscara por rango de color…` | 8 |
| `meshes` | `Sombreado de tipo … no admitido` | 8 |
| `document-structure` | Error de xref, objeto indirecto, árbol de páginas, reconstrucción cifrada o `Se esperaba endobj o stream` | 6 |
| `images` | `La imagen no tiene /ColorSpace`, `Imagen /… inválida…` o `/Width` no válido | 6 |
| `soft-masks` | `Función de transferencia /TR no admitida…` o `/BC` con componentes distintos | 3 |
| `content-stream` | `Content stream roto: El stream Flate…`, número inválido, TJ con operandos incorrectos o array inválido | 2 |
| `patterns` | `El mosaico del patrón supera…` | 2 |
| `clipping` | `No se pudo aplicar el recorte: Se agotó el presupuesto…` | 1 |
| `other` | Cualquier aviso que no encaje en las reglas anteriores | 0 |

Los 37 fallos sin aviso ni diferencia detectable al quitar anotaciones quedan pendientes de inspección.

## Resultados

La medición del 27 de diciembre de 2026 en Windows x64 compara dos binarios compilados con Bun 1.4.5 sobre las mismas 679 páginas. El árbol de Git de partida es `e4da8004b252f0519e5a892f3c173a6bba44e8d1` y el del motor tras la #17 es `3a0348a8767ab87625300279b5606fbf1229af4c`.

Para comprobar que se puntúan las mismas páginas, la huella SHA-256 de `consensus.json` es `d81eee05cc667a1d0beb5e961056304d9b9558c34c964d49382358d2e0613cde`. Si cambia, revisa los errores de los jueces y usa una sola caché para comparar ambos binarios. En una pasada previa, Poppler agotó el límite de 25 segundos en `bug_jpx` y el consenso quedó en 678 páginas.

| Versión | Bien | En blanco | Distintas | Error | Cierre | Cuelgue | Acierto |
|---|---:|---:|---:|---:|---:|---:|---:|
| Antes de E2 | 124 | 424 | 91 | 40 | 0 | 0 | 18,3 % |
| Tras E2 | 487 | 110 | 77 | 5 | 0 | 0 | 71,7 % |

Dos pasadas del binario final dieron la misma clasificación para cada página. Se recuperan 364 páginas y se pierde una. En `hidden_oc_form_cm` se dibuja un formulario que debería permanecer oculto por una capa opcional. Se sigue en [#28](https://github.com/raloonsoc/TartesoPDF/issues/28).

De las ocho páginas agrupadas bajo máscaras directas, seis tienen como primer aviso una plantilla de un bit. Las otras dos corresponden a una máscara explícita inválida y una máscara por rango de color. Las siguientes tareas cubren las causas probables de **133 de los 192 fallos** (69,3 %).

| Páginas | Trabajo pendiente |
|---:|---|
| 57 | [#28 Anotaciones y fuentes Type 3](https://github.com/raloonsoc/TartesoPDF/issues/28) |
| 25 | [#26 Espacios de color y funciones](https://github.com/raloonsoc/TartesoPDF/issues/26) |
| 13 | [#49 Programas de fuente dañados o mal declarados](https://github.com/raloonsoc/TartesoPDF/issues/49) |
| 12 | [#50 Sustitución de fuentes sin incrustar](https://github.com/raloonsoc/TartesoPDF/issues/50) |
| 12 | [#23 Filtros de texto y LZW](https://github.com/raloonsoc/TartesoPDF/issues/23), [#24 CCITT y JBIG2](https://github.com/raloonsoc/TartesoPDF/issues/24) y [#25 JPEG 2000](https://github.com/raloonsoc/TartesoPDF/issues/25) |
| 8 | [#27 Mallas de color](https://github.com/raloonsoc/TartesoPDF/issues/27) |
| 6 | [#51 Máscaras de imagen de un bit](https://github.com/raloonsoc/TartesoPDF/issues/51) |

## Límites

- **No es la nota oficial de la arena.** Es una medición local con tres jueces en Windows y sin PDFKit; el corpus juzgado es el subconjunto de 679 páginas con consenso de esos tres jueces, no las 795 de partida ni las 985 páginas del corpus bruto.
- Los resultados dependen de las versiones exactas de PyMuPDF, pypdfium2, numpy, Poppler y del binario de TartesoPDF. Cambiar cualquiera de ellas puede cambiar las referencias, los diagnósticos o los fallos.
- La caché de referencias debe guardarse fuera del repositorio. Los PDFs de pdf.js y las salidas (`real-score.json`, `diagnostics.json`, `annotations.json`, `classifications.json`) tampoco se versionan.
- Los diagnósticos salen del código fuente indicado en `--source`; si no corresponde al binario medido, los avisos pueden no coincidir. Solo se diagnostica la primera página.
- La clasificación por página es una heurística: asigna una sola causa probable y, cuando hay varios avisos, usa el primero que reconoce. La detección de anotaciones compara solo dos dibujos de PyMuPDF con `reales.coinciden`; una diferencia no demuestra por sí sola que la única causa sea una anotación.
- La opción de verificación comprueba la coherencia de los npz y del consenso existentes sin volver a dibujar. La generación completa de referencias necesita las dependencias externas indicadas.
- Esta medición no mide tiempos de arranque ni de dibujo. Para eso está `just arena`, que cronometra procesos en frío sobre el corpus de corrientes.
