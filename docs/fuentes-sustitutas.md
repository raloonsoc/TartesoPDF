# Fuentes de repuesto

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

## Familias de oficina

Las fuentes sin programa incrustado se reconocen por el principio del nombre, sin prefijo de subconjunto, espacios ni signos (`ABCDEF+Tahoma,Bold`, `Segoe#20UI`, `PalatinoLinotype-Roman`):

| Recurso | Familias |
|---|---|
| Liberation Sans | Tahoma, Verdana, Calibri, Carlito, Segoe, Trebuchet, Lucida Sans, Lucida Grande, Century Gothic, Comic Sans, Franklin Gothic, Gill Sans, Corbel, Candara, Aptos, Myriad, Frutiger, Univers, Open Sans, Roboto, DejaVu Sans, MS Gothic, Meiryo, Yu Gothic, SimHei, Microsoft YaHei y JhengHei, Gulim, Dotum, Malgun Gothic |
| Liberation Serif | Cambria, Georgia, Garamond, Book Antiqua, Palatino, Century, Bookman, Constantia, Lucida Bright, Lucida Fax, Minion, DejaVu Serif, MS Mincho, Yu Mincho, SimSun, MingLiU, Batang |
| Liberation Mono | Consolas, Lucida Console, Lucida Sans Typewriter, Monaco, Menlo, Andale Mono, DejaVu Sans Mono |

El estilo se decide igual que en las estándar. Los nombres CJK de esta tabla solo sirven para fuentes simples, que se dibujan según su codificación.

## Nombres desconocidos

Una fuente cuyo nombre no está en las tablas se dibuja con Liberation Mono si `/Flags` marca `/FixedPitch`, con Liberation Serif si marca `/Serif` y con Liberation Sans en los demás casos. No se sustituye, y avisa, si es simbólica y no trae `/Encoding` ni `/ToUnicode`, porque no se puede saber qué caracteres muestra. Una simbólica sin `/Encoding` elige cada glifo solo por `/ToUnicode`; si su nombre sí está en las tablas, recurre además a `StandardEncoding`.

Wingdings, Webdings y Marlett tienen su propia tabla (véase [Símbolos de Windows](#símbolos-de-windows)): dibujarlas con letras mostraría otro contenido. Una Type0 de fuera de las colecciones CJK necesita `/ToUnicode`.

## Ajuste horizontal

Los avances salen siempre de `/Widths`, `/W` y `/DW`. Si el avance del PDF es menor que el natural del glifo sustituto, el contorno se estrecha en esa proporción, como mucho a la mitad, para que las letras no se solapen. Nunca se ensancha, porque deformaría el texto. Las diferencias de hasta un 1 % no se ajustan y, en fuentes simples sin `/Widths`, no hay ajuste.

## Símbolos de Windows

`Wingdings`, `Wingdings 2`, `Wingdings 3`, `Webdings` y `Marlett` sin programa incrustado se reconocen por el principio del nombre. Cada código se traduce al Unicode del mismo significado y se dibuja con el primer glifo disponible de `NotoSansSymbols2-Regular`, `NotoSansSymbols`, `NotoSansMath-Regular` y `LiberationSans-Regular`. El texto que se busca y se copia no cambia: la tabla solo sirve para dibujar.

El código de cada glifo se obtiene así:

1. Si `/ToUnicode` da un carácter de la zona privada `U+F020`–`U+F0FF`, vale su byte bajo.
2. Si da un carácter por encima de `U+00FF` fuera de la zona privada, se dibuja ese carácter.
3. En una fuente simple, vale el byte de la cadena, con o sin `/Encoding`.
4. En una Type0, vale el carácter `U+0020`–`U+00FF` de `/ToUnicode`. Sin `/ToUnicode` solo se entienden los códigos `F020`–`F0FF`: un código menor es el número de glifo de una fuente que no tenemos y no se adivina.

Un código sin equivalente queda en blanco y avisa. Es el caso de `0x5D`, `0x84`, `0xF8` y `0xF9` de Wingdings 2 y de las piezas sueltas con las que Marlett compone casillas, botones de opción y tiradores (`0x37`, `0x39`, `0x63`–`0x67`, `0x6A`–`0x71`, `0x78` y `0x79`): ninguna significa nada por sí sola.

Las tablas de Wingdings y Webdings, en `src/fonts/pictograph-data.ts`, se generan a partir de `dingbats.csv` de [`mwilliamson/dingbat-to-unicode`](https://github.com/mwilliamson/dingbat-to-unicode), commit `9eb2d1d8b8463b7bd3cd125597eabcfa9df42128`, bajo la licencia BSD de dos cláusulas copiada en [`LICENSE-dingbat-to-unicode.txt`](../src/fonts/LICENSE-dingbat-to-unicode.txt):

```sh
bun scripts/generate-pictograph-data.ts dingbats.csv src/fonts/pictograph-data.ts
```

La tabla de Marlett, en `src/fonts/pictograph-marlett.ts`, es propia. El uso de cada código se tomó de [Marlett Characters](https://reactos.org/wiki/Marlett_Characters) de la wiki de ReactOS; la correspondencia con Unicode es nuestra.

## CJK

Una fuente Type0 sin programa cuyo `/CIDSystemInfo` es `Adobe-Japan1`, `Adobe-GB1`, `Adobe-CNS1` o `Adobe-Korea1` se dibuja con Noto Sans CJK JP, SC, TC o KR Regular, aunque el PDF no traiga `/ToUnicode`. La misma sustituta se usa si el programa incrustado no se puede leer.

Una Type0 sin programa con ordenación `Identity`, o con otra fuera de esas cuatro, se dibuja con la Liberation que le corresponda por su nombre y su descriptor. Si a la Liberation le falta un carácter CJK de `/ToUnicode`, se usa una Noto Sans CJK, que solo se carga entonces. La región se elige así:

1. Por el nombre: SimSun, NSimSun, SimHei, FangSong, KaiTi, DengXian, Microsoft YaHei o las ST chinas piden SC; MingLiU, PMingLiU, DFKai-SB, Microsoft JhengHei, MSung o MHei piden TC; MS Mincho, MS Gothic, Meiryo, Yu Mincho, Yu Gothic, Heisei, Kozuka, Hiragino, Ryumin o GothicBBB piden JP; Batang, Gulim, Dotum, Gungsuh, Malgun Gothic, HY o Nanum piden KR. También se reconocen los nombres de Noto Sans CJK y Source Han Sans.
2. Si el nombre no la identifica, o su fuente no tiene el carácter, por los caracteres que `/ToUnicode` asigna en toda la fuente: con kana, JP; con hangul, KR; con bopomofo y sin lo anterior, TC.
3. Los ideogramas de una fuente sin nada de eso van a SC, la de repertorio más amplio. Así los ideogramas de una misma fuente salen de la misma región, salvo los que esa región no tiene.

El camino en las cuatro colecciones es código → CID (con el CMap de [`cmaps.md`](cmaps.md)) → Unicode → glifo. El Unicode es el de `/ToUnicode`; si falta, el propio código en los CMaps `Uni*-UCS2` y `Uni*-UTF16`, y en los demás la tabla CID → Unicode de la colección. Esa tabla también da el texto a las fuentes con programa incrustado que no traen `/ToUnicode`.

Las tablas `src/fonts/cid-unicode/Adobe-*.bin` se generan a partir de `pdf2unicode/Adobe-*-UCS2` de [`adobe-type-tools/mapping-resources-pdf`](https://github.com/adobe-type-tools/mapping-resources-pdf), commit `2dd5e53fb74a01718b9dfd448a0d1cce6fff2aa5`, bajo la licencia BSD de tres cláusulas copiada en [`LICENSE-mapping-resources-pdf.txt`](../src/fonts/cid-unicode/LICENSE-mapping-resources-pdf.txt):

```sh
git clone https://github.com/adobe-type-tools/mapping-resources-pdf.git
git -C mapping-resources-pdf checkout 2dd5e53fb74a01718b9dfd448a0d1cce6fff2aa5
bun scripts/generate-cid-unicode.ts mapping-resources-pdf/pdf2unicode src/fonts/cid-unicode
```

Cada fichero es un DEFLATE sin cabecera zlib que contiene, en big-endian: `uint32` con el número de CIDs, un byte por CID con la longitud de su texto en unidades UTF-16 y, a continuación, las unidades concatenadas.

| Fichero | Bytes | SHA-256 |
|---|---:|---|
| `Adobe-Japan1.bin` | 39681 | `8f26e71f227971775cc9242cfeb2a823c56fef218be3a8760f87769328513be5` |
| `Adobe-GB1.bin` | 56545 | `bf57cbde599ab62fc3c47320e39d36cd599cb3a2c5c68e45d72f3afaa984c2ea` |
| `Adobe-CNS1.bin` | 39594 | `301ddb460d84ac8dec0680ca2c91c26c1a888d9ba0f55757de4d3eb68c916204` |
| `Adobe-Korea1.bin` | 34163 | `24904274d1a13763acf8f53c291b685cc2641c4b5dc7da4dd51f0937c6731485` |

Con un CMap vertical, la sustituta CJK aplica a cada glifo la característica `vert` de su tabla GSUB (sustituciones simples): así se giran `ー`, `〜`, paréntesis y corchetes, y la coma y el punto pasan a su esquina. El texto devuelto es el original.

### Negrita y fina

Las Noto Sans CJK incluidas son de peso Regular. Los demás pesos se sintetizan desplazando el contorno: no cambian los avances ni el texto, y al ser un solo relleno no se oscurecen los bordes con transparencia. El peso pedido sale de `/FontWeight`; si falta, del nombre (`Thin`, `Light`, `Medium`, `SemiBold`, `Bold`, `Black`…) y después de `/StemV` (hasta 100 es regular, 130 negrita y 170 la más gruesa; un valor bajo no adelgaza, porque muchas fuentes regulares declaran 50 o 56). Un nombre más grueso que el regular y la bandera `/ForceBold` pueden subirlo.

A 900 los trazos engordan 0,045 em, con un aumento proporcional desde 400. Como en una negrita dibujada a mano, los ideogramas densos engordan menos: si el contorno de un glifo mide más de 10 em, el aumento se reduce en esa proporción (`龘`, de 21 em, engorda algo menos de la mitad). Además, ningún contorno cambia de sentido ni se anula: el desplazamiento de un hueco, o de un trazo al adelgazar, se limita a la mitad de su área dividida por su perímetro, y los contornos sin área no se tocan. Las finas adelgazan 0,0001 em por punto de peso, con un tope de 0,025 em: a 300 la diferencia es de 0,01 em y solo se aprecia en tamaños grandes; más allá del tope los trazos horizontales se romperían.

## Procedencia y licencias

Las cuatro Noto Sans CJK proceden de [`notofonts/noto-cjk`](https://github.com/notofonts/noto-cjk), commit `f8d157532fbfaeda587e826d4cd5b21a49186f7c`, carpeta `Sans/SubsetOTF`, bajo SIL Open Font License 1.1, copiada en [`LICENSE-NotoSansCJK.txt`](../src/fonts/cjk/LICENSE-NotoSansCJK.txt).

| Fichero | Bytes | SHA-256 |
|---|---:|---|
| `NotoSansJP-Regular.otf` | 4533028 | `dff723ba59d57d136764a04b9b2d03205544f7cd785a711442d6d2d085ac5073` |
| `NotoSansKR-Regular.otf` | 4644748 | `69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68` |
| `NotoSansSC-Regular.otf` | 8331336 | `faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9` |
| `NotoSansTC-Regular.otf` | 5683368 | `5bab0cb3c1cf89dde07c4a95a4054b195afbcfe784d69d75c340780712237537` |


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

`src/fonts/fallback-assets.ts` importa cada TTF y OTF con `with { type: 'file' }` y solo llama a `readFileSync` cuando hace falta un glifo o un avance. `src/fonts/standard-fonts.ts` guarda el `TrueTypeFont` ya analizado en una caché perezosa y compartida; `resolveStandardFallback` no lee ningún fichero. El binario compilado de Bun conserva los TTF incrustados igual que los CMaps.

Para una fuente simple no incrustada se aplica este orden:

1. `/Widths` del PDF y, para los códigos ausentes, `/MissingWidth`.
2. Si falta `/Widths`, se usa la métrica estándar de Symbol o ZapfDingbats cuando está disponible. En los demás casos se usa el avance del glifo de repuesto redondeado a milésimas de em.
3. `/Encoding`, `/Differences` y `/ToUnicode`; si no hay codificación PDF se usa `StandardEncoding` para las fuentes de texto y la codificación integrada para Symbol y ZapfDingbats. Los nombres de glifo de Symbol y ZapfDingbats también funcionan en `/Differences`.

Para una fuente Type0 sin programa incrustado que no sea de una colección CJK se usa un sustituto Liberation, con las Noto Sans CJK para lo que le falte, solo si existe `/ToUnicode`. El contorno se elige por el Unicode de `/ToUnicode`; los avances siempre salen de `/W` y `/DW` del PDF. Fuera de las colecciones CJK, un CMap `Identity-H` o un CID numérico no se interpretan como Unicode.

Si faltan los anchos explícitos en Symbol y ZapfDingbats, se usan las medidas estándar de cada glifo en milésimas de em. Para obtener las dos tablas se consultaron los 256 avances de cada fuente mediante `reportlab.pdfbase.pdfmetrics.getFont(nombre).widths` en ReportLab 5.1.0. El ejecutable solo usa los valores numéricos. Si `/Differences` cambia un glifo, su avance se busca por nombre.

## Límites conocidos

- CJK solo trae fuentes sin serifa de peso Regular: Mincho, Song, Ming y Batang salen en palo seco y no se sintetiza la cursiva.
- Un CID sin Unicode conocido o un carácter que Noto no tiene queda vacío.
- Los glifos de Symbol del área de uso privado se conservan con su Unicode estándar para el texto; al dibujarlos se usan equivalentes tipográficos modernos (por ejemplo, piezas de paréntesis, corchetes, llaves e integrales) cuando la fuente Noto no contiene el punto de código privado.
- Un glifo Unicode que no exista en la fuente de repuesto se omite; no se sintetiza desde otro glifo ni se dibuja `.notdef` como texto.
- En Type0 sin programa, un `/ToUnicode` que asigna varios caracteres a un solo código no se dibuja como glifo suelto; el texto recuperado se conserva.
