# Fuentes de repuesto para las catorce estándar

Los PDFs que usan Helvetica, Times o Courier sin incrustar el programa de fuente se dibujan con fuentes libres incluidas en el ejecutable. No se consulta la fuente instalada en el sistema.

## Correspondencia

| Fuente estándar | Recurso incluido |
|---|---|
| Courier | `LiberationMono-Regular.ttf` |
| Courier-Bold | `LiberationMono-Bold.ttf` |
| Courier-Oblique | `LiberationMono-Italic.ttf` |
| Courier-BoldOblique | `LiberationMono-BoldItalic.ttf` |
| Helvetica | `LiberationSans-Regular.ttf` |
| Helvetica-Bold | `LiberationSans-Bold.ttf` |
| Helvetica-Oblique | `LiberationSans-Italic.ttf` |
| Helvetica-BoldOblique | `LiberationSans-BoldItalic.ttf` |
| Times-Roman | `LiberationSerif-Regular.ttf` |
| Times-Bold | `LiberationSerif-Bold.ttf` |
| Times-Italic | `LiberationSerif-Italic.ttf` |
| Times-BoldItalic | `LiberationSerif-BoldItalic.ttf` |
| Symbol | `NotoSansMath-Regular.ttf`, `NotoSansSymbols.ttf`, `NotoSansSymbols2-Regular.ttf`, `LiberationSans-Regular.ttf` |
| ZapfDingbats | `NotoSansSymbols2-Regular.ttf`, `NotoSansSymbols.ttf`, `NotoSansMath-Regular.ttf` |

Las doce Liberation tienen medidas compatibles con las estándar en ASCII al milésimo redondeado. Los recursos de Symbol y ZapfDingbats se usan en cadena: se elige el primer glifo disponible para el Unicode fiable de la codificación.

También se reconocen alias comunes (Arial, ArialMT, Arial-BoldMT, Arial-ItalicMT, TimesNewRoman, TimesNewRomanPSMT, TimesNewRomanPS-ItalicMT, CourierNew, CourierNewPSMT, NimbusSans, NimbusRom y NimbusMon), prefijos de subconjunto como `ABCDEF+Helvetica` y los nombres propios de Liberation. El estilo se toma del nombre, de `/FontWeight` y `/ItalicAngle`, de las banderas `/ForceBold` e `/Italic` y, si el nombre no identifica a la familia, de `/FixedPitch` y `/Serif` del descriptor.

## Procedencia y licencias

Los doce Liberation proceden de [`go-fonts/liberation`](https://github.com/go-fonts/liberation), commit `b6a58c42ef962e0201fb4b7f932d6d96bf523e54`, bajo SIL Open Font License 1.1. La licencia está copiada en [`src/fonts/fallback/LICENSE-SIL`](../src/fonts/fallback/LICENSE-SIL).

Los tres Noto proceden de [`google/fonts`](https://github.com/google/fonts), commit `d50d12f162efc7bde4ce60f64b03949c56c9f317`, bajo SIL Open Font License 1.1:

- `NotoSansMath-Regular.ttf`: `ofl/notosansmath/NotoSansMath-Regular.ttf`
- `NotoSansSymbols.ttf`: `ofl/notosanssymbols/NotoSansSymbols[wght].ttf` (se conserva el nombre `NotoSansSymbols.ttf` en el repositorio)
- `NotoSansSymbols2-Regular.ttf`: `ofl/notosanssymbols2/NotoSansSymbols2-Regular.ttf`

Cada OFL está copiada junto a su fuente como `NotoSansMath-OFL.txt`, `NotoSansSymbols-OFL.txt` y `NotoSansSymbols2-OFL.txt`.

| Fichero | Bytes | SHA-256 |
|---|---:|---|
| `LiberationSans-Regular.ttf` | 411860 | `597589a852868f782c68e25112bab7785b34bc726f6160dca1519198c6e8c762` |
| `LiberationSans-Bold.ttf` | 415428 | `cf445da2ab82045d7c8a00a5d9c29a6e90b0579705e28b1f3e02d5b3a0a91ab8` |
| `LiberationSans-Italic.ttf` | 416880 | `505289efd5caa319d7e178cbf395186798c7470fc39e47df1de5f6406a5bf5cb` |
| `LiberationSans-BoldItalic.ttf` | 410248 | `60ba7f56d3d5909f69163c6434556b0ce04fd4c1f3e10682dcdbd518588d4760` |
| `LiberationSerif-Regular.ttf` | 393336 | `a82e5f4350d6b66d44d1c77f718d7c658a23ae6097c115748f5ab58c0723af59` |
| `LiberationSerif-Bold.ttf` | 369860 | `1226cecb60336d5ab5401c8ecb608cd93fe2576df85ec1f2410eac524878323c` |
| `LiberationSerif-Italic.ttf` | 375368 | `9bfb44ebfa0723273129484a6d860bbac2c9ec135aac2a09f5e5bb60ca85898c` |
| `LiberationSerif-BoldItalic.ttf` | 376512 | `cb3a04cde5ddde7bd3b82ba0781a41249b24151a4c2a4f47eebb1e3199f3dd5b` |
| `LiberationMono-Regular.ttf` | 319368 | `d63be47c3362b5867b054971c15923bf2e0a865fa7a31c51572b910fb76f7232` |
| `LiberationMono-Bold.ttf` | 307856 | `111f3f8a3369628b9b5a6176d0a96d90fabd90dbdcba940c1a6610f68b1a0b25` |
| `LiberationMono-Italic.ttf` | 281400 | `7017561bf5c25b7a8d98b2f180ec34a83c4fc7f94aa46b408ce0ea633ec872f7` |
| `LiberationMono-BoldItalic.ttf` | 283932 | `e3018454adf587f74e505d13d2a6efa0992a1a51f25c42c7c48d39a70b73034a` |
| `NotoSansMath-Regular.ttf` | 1015396 | `3f495fe933c06786e4d5f6d86b8ee70b6753a68ee3b9d87528726de0f6e2c47d` |
| `NotoSansSymbols.ttf` | 372684 | `f7e7e04b4a24b6c78893d50cbfd2b2f6cae49617ab047bfef668d252adb128f7` |
| `NotoSansSymbols2-Regular.ttf` | 1233128 | `7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21` |

Las tablas de codificación integrada de Symbol y ZapfDingbats y la correspondencia de nombres de glifo a Unicode son datos normativos de ISO 32000 y de la lista de glifos de Adobe; los nombres de código de Symbol y ZapfDingbats se contrastaron con la [lista de glifos de Adobe](https://github.com/adobe-type-tools/agl-aglfn) y la [tabla Unicode de Adobe Symbol](https://unicode.org/Public/MAPPINGS/VENDORS/ADOBE/symbol.txt).

## Carga y uso

`src/fonts/fallback-assets.ts` importa cada TTF con `with { type: 'file' }` y solo llama a `readFileSync` cuando hace falta un glifo o un avance. `src/fonts/standard-fonts.ts` guarda el `TrueTypeFont` ya analizado en una caché perezosa y compartida; `resolveStandardFallback` no lee ningún fichero. El binario compilado de Bun conserva los TTF incrustados igual que los CMaps.

Para una fuente simple no incrustada se aplica este orden:

1. `/Widths` del PDF y, para los códigos ausentes, `/MissingWidth`.
2. Si falta `/Widths`, se usa la métrica estándar de Symbol o ZapfDingbats cuando está disponible. En los demás casos se usa el avance del glifo de repuesto redondeado a milésimas de em.
3. `/Encoding`, `/Differences` y `/ToUnicode`; si no hay codificación PDF se usa `StandardEncoding` para las fuentes de texto y la codificación integrada para Symbol y ZapfDingbats. Los nombres de glifo de Symbol y ZapfDingbats también funcionan en `/Differences`.

Para una fuente Type0 sin programa incrustado se usa el sustituto solo si el nombre o el descriptor identifican una familia conocida y existe `/ToUnicode`. El contorno se elige por el Unicode de `/ToUnicode`; los avances siempre salen de `/W` y `/DW` del PDF. Un CMap `Identity-H` o un CID numérico no se interpretan como Unicode.

Si faltan los anchos explícitos en Symbol y ZapfDingbats, se usan las medidas estándar de cada glifo en milésimas de em. Para obtener las dos tablas se consultaron los 256 avances de cada fuente mediante `reportlab.pdfbase.pdfmetrics.getFont(nombre).widths` en ReportLab 5.1.0. El ejecutable solo usa los valores numéricos. Si `/Differences` cambia un glifo, su avance se busca por nombre.

## Límites conocidos

- Solo se sustituyen las catorce estándar, sus alias comunes y, por banderas del descriptor, las familias genéricas con `/FixedPitch` o `/Serif`. Otras fuentes sin programa incrustado siguen sin dibujarse y avisan.
- Los glifos de Symbol del área de uso privado se conservan con su Unicode estándar para el texto; al dibujarlos se usan equivalentes tipográficos modernos (por ejemplo, piezas de paréntesis, corchetes, llaves e integrales) cuando la fuente Noto no contiene el punto de código privado.
- Un glifo Unicode que no exista en la fuente de repuesto se omite; no se sintetiza desde otro glifo ni se dibuja `.notdef` como texto.
- En Type0 sin programa, un `/ToUnicode` que asigna varios caracteres a un solo código no se dibuja como glifo suelto; el texto recuperado se conserva.
