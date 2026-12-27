# Medir la conformidad

`tests/arena/conformance.ts` pasa al binario compilado `dist/tartesopdf` las pruebas de conformidad de la arena (PDFs válidos, una función de ISO 32000 por prueba) y, si se pide, las de estabilidad (ficheros hostiles y mutaciones). Cada caso es un proceso en frío. El corpus, el criterio, el límite de tiempo y el tope de memoria son los de la arena: se importan desde su clon, sin copiar nada. La nota es una medición local, no una ronda oficial.

## Cómo repetirla

Hacen falta el clon de la arena en el commit `3377830e62460e115f448ae11f2a4e8cd252a0f2`, los corpus generados con la semilla `525608750` y `uv` o un Python con `numpy`.

```bash
git clone https://github.com/devruso-php-caca/pdf-arena.git RUTA
git -C RUTA checkout 3377830e62460e115f448ae11f2a4e8cd252a0f2
(cd RUTA && python3 conforme.py todos --semilla 525608750)
(cd RUTA && python3 hostil.py todos --semilla 525608750)
just conformidad RUTA
just conformidad RUTA --estabilidad
```

Antes de medir se comprueba que los corpus están enteros (cada prueba, sus objetivos, cada caso hostil y los 150 ficheros de fuzzing); si falta algo, la orden termina con error y no da nota. Sin `--estabilidad` solo se mide la conformidad. La salida indica el commit de la arena, la máquina, la versión de Bun, la semilla, la nota total, la nota de cada grupo y cada caso que falla con su causa. Se lanzan tres casos a la vez; en un equipo muy cargado, un caso de estabilidad puede agotar su tiempo sin que el motor haya cambiado.

La estabilidad solo vigila el tope de memoria en macOS, porque así lo hace la arena.

## Nota actual (2026-12-27)

Apple M4 con 16 GB, Bun 1.4.5, motor de `0998f4c`.

| Prueba | Nota | Fallan |
|---|---:|---|
| Conformidad | 97 de 99 (98,0 %) | `relleno_trazo` y `bm_lista`, del grupo transparencia (19 de 21) |
| Estabilidad | 292 de 292 (100 %) | Ninguno |

El resto de grupos de conformidad (base, capas, color, estructura, filtro, fuente, JBIG2 y sombreado) está completo. La prueba de la arena no cubre todo el estándar: las tablas siguientes salen de dibujar PDFs mínimos propios y de leer el motor.

## Funciones que faltan

Los apartados son los de ISO 32000-1.

| Función | Qué ve quien lee | Issue |
|---|---|---|
| Rellenar y trazar con transparencia como un solo objeto (§11.7.4.4): operadores `B`, `B*`, `b` y `b*`, y modos de texto 2 y 6 | La mitad interior del borde deja ver el relleno: sale un reborde de otro color | [#76](https://github.com/raloonsoc/TartesoPDF/issues/76) |
| *Text knockout*, activo por defecto (§9.3.8) | Los glifos solapados de un texto translúcido se oscurecen entre sí | [#76](https://github.com/raloonsoc/TartesoPDF/issues/76) |
| `/BM /Compatible`, que equivale a `Normal` (§11.3.5) | En una lista se salta y se aplica el modo siguiente; suelto, avisa de modo desconocido | [#76](https://github.com/raloonsoc/TartesoPDF/issues/76) |
| Anotaciones y campos sin `/AP`, y `/NeedAppearances` (§12.5.5, §12.7.2, tabla 218, y §12.7.3.3) | Los valores de un formulario, los resaltados, las formas y el texto libre no salen, y no hay aviso | [#75](https://github.com/raloonsoc/TartesoPDF/issues/75) |
| Bandera `Invisible` en anotaciones de tipo no estándar (§12.5.3) | Se dibuja una anotación que debía ocultarse | [#75](https://github.com/raloonsoc/TartesoPDF/issues/75) |
| `NoRotate` implícito de las anotaciones de texto (§12.5.6.4) | En una página girada, el icono de la nota sale girado | [#75](https://github.com/raloonsoc/TartesoPDF/issues/75) |
| Fuentes CJK sin incrustar con ordenación `Identity` y `ToUnicode` | El texto desaparece entero, sin aviso | [#77](https://github.com/raloonsoc/TartesoPDF/issues/77) |
| Wingdings, Webdings y Marlett sin incrustar | Casillas y viñetas en blanco, con aviso | [#77](https://github.com/raloonsoc/TartesoPDF/issues/77) |
| Negrita y serif al sustituir fuentes CJK | Todo sale en palo seco regular | [#77](https://github.com/raloonsoc/TartesoPDF/issues/77) |
| JPEG progresivo de más de 2²⁶ coeficientes (un A4 en color a 600 ppp sin submuestreo) | La imagen no sale | [#78](https://github.com/raloonsoc/TartesoPDF/issues/78) |
| JPX que supera 640 MB de trabajo en memoria (12608 × 16806 en RGB) | La imagen no sale | [#78](https://github.com/raloonsoc/TartesoPDF/issues/78) |
| Imagen de más de 256 MB descomprimidos (un A0 en gris a 600 ppp) | La imagen no sale | [#34](https://github.com/raloonsoc/TartesoPDF/issues/34) |
| Imagen que supera el trabajo de dibujo (un A0 de un bit a 600 ppp dibujado a 8000 px) | «Trabajo de dibujo de imagen excesivo» y la imagen no sale | [#34](https://github.com/raloonsoc/TartesoPDF/issues/34) |
| Reconstruir un documento cifrado roto | El documento no se abre | [#79](https://github.com/raloonsoc/TartesoPDF/issues/79) |
| `/Intent` de las capas (§8.11.2.3) | Una capa apagada de intención `Design` oculta contenido que debe verse | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| Funciones muestreadas con `/Order 3` (§7.10.2) | El degradado o el color que la usa no sale | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| Type 3 en el modo de texto 7: solo el modo 3 debe afectarle (§9.3.6) | El texto no sale | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| `/SMask` en una ImageMask (tabla 89) | La plantilla se pinta opaca; si cuelga de `/Mask`, la imagen entera no sale | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| JPX en CIELab (§7.4.9) | La imagen no sale, aunque declare `/ColorSpace` | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| Funciones de transferencia `/TR` y `/TR2` del estado gráfico (§10.4) | Los colores que alteran salen sin cambiar | [#80](https://github.com/raloonsoc/TartesoPDF/issues/80) |
| Perfiles ICC, `/DefaultGray`, `/DefaultRGB` y `/DefaultCMYK` (§8.6.5) | Los colores de Adobe RGB u otros perfiles amplios salen apagados o desviados | [#81](https://github.com/raloonsoc/TartesoPDF/issues/81) |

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
