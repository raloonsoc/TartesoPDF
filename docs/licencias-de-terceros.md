# Licencias de lo que va en el ejecutable

El motor es código propio, sin paquetes de npm ni piezas de otros lectores de PDF, salvo el cálculo del seno y el coseno, que se basa en fdlibm. El ejecutable lleva además estos recursos, cada uno con su licencia.

| Recurso | Para qué | Licencia | Texto |
|---|---|---|---|
| Bun 1.5.0 | Entorno de ejecución. Incluye JavaScriptCore y otras bibliotecas | MIT; JavaScriptCore, LGPL-2 | [Licencias de Bun](https://bun.com/docs/project/license) |
| Liberation Sans, Serif y Mono | Sustituir las fuentes estándar sin incrustar | SIL OFL 1.1 | [`LICENSE-SIL`](../src/fonts/fallback/LICENSE-SIL) |
| XITS | Símbolos y texto científico | SIL OFL 1.1 | [`XITS-OFL.txt`](../src/fonts/fallback/XITS-OFL.txt) |
| Noto Sans Math | Símbolos matemáticos | SIL OFL 1.1 | [`NotoSansMath-OFL.txt`](../src/fonts/fallback/NotoSansMath-OFL.txt) |
| Noto Sans Symbols y Symbols 2 | Símbolos y sustitutos de Wingdings | SIL OFL 1.1 | [`NotoSansSymbols-OFL.txt`](../src/fonts/fallback/NotoSansSymbols-OFL.txt), [`NotoSansSymbols2-OFL.txt`](../src/fonts/fallback/NotoSansSymbols2-OFL.txt) |
| Noto Sans CJK y Noto Serif CJK | Chino, japonés y coreano sin incrustar | SIL OFL 1.1 | [`LICENSE-NotoSansCJK.txt`](../src/fonts/cjk/LICENSE-NotoSansCJK.txt), [`LICENSE-NotoSerifCJK.txt`](../src/fonts/cjk/LICENSE-NotoSerifCJK.txt) |
| CMaps predefinidos de Adobe | Leer textos CJK | BSD de 3 cláusulas | [`LICENSE-cmap-resources.md`](../src/fonts/LICENSE-cmap-resources.md) |
| Tablas de CID a Unicode de Adobe | Recuperar el texto CJK | BSD de 3 cláusulas | [`LICENSE-mapping-resources-pdf.txt`](../src/fonts/cid-unicode/LICENSE-mapping-resources-pdf.txt) |
| Lista de glifos de Adobe (`agl-aglfn`) | Pasar de nombres de glifo a Unicode | BSD de 3 cláusulas | [`LICENSE-agl-aglfn.md`](../src/fonts/LICENSE-agl-aglfn.md) |
| Tabla `dingbat-to-unicode` | Interpretar Wingdings, Webdings y similares | BSD de 2 cláusulas | [`LICENSE-dingbat-to-unicode.txt`](../src/fonts/LICENSE-dingbat-to-unicode.txt) |

## Código basado en otros proyectos

| Proyecto | Qué se usa | Dónde | Licencia | Texto |
|---|---|---|---|---|
| [fdlibm](https://www.netlib.org/fdlibm/), de Sun Microsystems | Los coeficientes y el método para calcular el seno y el coseno en las funciones PostScript | `src/content/circular-functions.ts` y `rust/calculator/src/circular.rs` | Permisiva: uso, copia y cambios libres si se conserva el aviso | [`LICENSE-fdlibm.txt`](../src/content/LICENSE-fdlibm.txt) |

## Recursos del visor

El visor, que se ejecuta desde el repositorio, lleva además estos recursos:

| Recurso | Para qué | Licencia | Texto |
|---|---|---|---|
| Alegreya Sans | Texto de la interfaz | SIL OFL 1.1 | [`alegreya-sans-OFL.txt`](../viewer/public/fonts/alegreya-sans-OFL.txt) |
| Grenze | Títulos de la interfaz | SIL OFL 1.1 | [`grenze-OFL.txt`](../viewer/public/fonts/grenze-OFL.txt) |
| Lucide | Iconos de la barra y del panel | ISC y MIT | [`lucide-LICENSE.txt`](../viewer/public/lucide-LICENSE.txt) |

## Ideas de otros proyectos

El motor no copia código de estos proyectos, pero sí usa ideas suyas, escritas de nuevo:

| Proyecto | Idea | Licencia |
|---|---|---|
| [font-rs](https://github.com/raphlinus/font-rs) | Repartir el área que cubre cada arista entre los píxeles de su fila | Apache 2.0 |
| [libjpeg-turbo](https://github.com/libjpeg-turbo/libjpeg-turbo) | Reducir una foto JPEG al descomprimirla, con una transformada inversa más pequeña | IJG, BSD de 3 cláusulas y zlib |
| [OpenJPEG](https://github.com/uclouvain/openjpeg) | Descartar los niveles de resolución que no hacen falta en JPEG 2000 y guardar juntos los vecinos de cada coeficiente | BSD de 2 cláusulas |

## Datos medidos en otros lectores

La conversión de CMYK sin perfil es una fórmula propia cuyos coeficientes se ajustaron a los colores que dibujan MuPDF, PDFium, Poppler y PDFKit con un PDF de prueba. No copia tablas, perfiles ni código suyos. El procedimiento está en [`cmyk.md`](cmyk.md).
