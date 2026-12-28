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
| Times-Roman | `XITS-Regular.otf` |
| Times-Bold | `XITS-Bold.otf` |
| Times-Italic | `XITS-Italic.otf` |
| Times-BoldItalic | `XITS-BoldItalic.otf` |
| Symbol | `NotoSansMath-Regular.ttf`, `NotoSansSymbols.ttf`, `NotoSansSymbols2-Regular.ttf`, `LiberationSans-Regular.ttf` |
| ZapfDingbats | `NotoSansSymbols2-Regular.ttf`, `NotoSansSymbols.ttf`, `NotoSansMath-Regular.ttf` |

Los nombres que empiezan por `Times` o `NimbusRom`, salvo `TimesNewRoman`, se dibujan con XITS, cuyo diseño es el de Times; `TimesNewRoman` sigue con Liberation Serif. Sin `/Widths`, los avances son los de Liberation Serif, compatibles con los de Times, y el glifo de XITS que sea más ancho se estrecha. Lo que falte en XITS, como algunos símbolos matemáticos en sus cursivas, sale de Liberation Serif.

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

## Arial compuesta sin programa

Una Type 0 con `Identity-H` o `Identity-V`, sin programa, sin `/ToUnicode` y con un descendiente `CIDFontType2` llamado Arial solo da números de glifo. Se leen como el ASCII imprimible (glifos 3 a 97) y el alfabeto ruso de la A a la я (570 a 633) únicamente si `/W` lo demuestra. Cada tramo se prueba por separado: necesita al menos ocho anchos declarados y cuatro distintos que coincidan con los de la sustituta, y un ancho declarado igual a `/DW` cuenta como los demás. Un solo ancho declarado que no coincida descarta los dos tramos. Si no hay prueba, no se adivina nada. Los demás glifos quedan vacíos.

## Ajuste horizontal

Los avances salen siempre de `/Widths`, `/W` y `/DW`. Si el avance del PDF es menor que el natural del glifo sustituto, el contorno se estrecha en esa proporción, como mucho a la mitad, para que las letras no se solapen. Nunca se ensancha, porque deformaría el texto. Las diferencias de hasta un 1 % no se ajustan y, en fuentes simples sin `/Widths`, solo se ajusta XITS a los avances estándar.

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

Una fuente Type0 sin programa cuyo `/CIDSystemInfo` es `Adobe-Japan1`, `Adobe-GB1`, `Adobe-CNS1` o `Adobe-Korea1` se dibuja con Noto Sans CJK o Noto Serif CJK JP, SC, TC o KR Regular (véase [Serif o palo seco](#serif-o-palo-seco)), aunque el PDF no traiga `/ToUnicode`. La misma sustituta se usa si el programa incrustado no se puede leer.

Una Type0 sin programa con ordenación `Identity`, o con otra fuera de esas cuatro, se dibuja con la Liberation que le corresponda por su nombre y su descriptor. Si a la Liberation le falta un carácter CJK de `/ToUnicode`, se usa una Noto CJK, que solo se carga entonces. La región se elige así:

1. Por el nombre: SimSun, NSimSun, SimHei, FangSong, KaiTi, DengXian, Microsoft YaHei o las ST chinas piden SC; MingLiU, PMingLiU, DFKai-SB, Microsoft JhengHei, MSung o MHei piden TC; MS Mincho, MS Gothic, Meiryo, Yu Mincho, Yu Gothic, Heisei, Kozuka, Hiragino, Ryumin o GothicBBB piden JP; Batang, Gulim, Dotum, Gungsuh, Malgun Gothic, HY o Nanum piden KR. También se reconocen los nombres de Noto Sans CJK y Source Han Sans. Valen también las familias Serif de Noto y Source Han de las cuatro regiones, y los nombres en bytes nativos que la determinan: `明朝` y `ゴシック`, JP; `바탕`, `명조`, `고딕`, `돋움`, `굴림`, `궁서` y `맑은`, KR; `宋体`, `黑体`, `楷体`, `雅黑` y `等线`, SC; `明體`, `宋體`, `黑體` y `標楷`, TC (`仿宋` se escribe igual en los dos y no decide). Con una región reconocida por el nombre, solo se usa su serif; las demás regiones solo aportan su sans.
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

### Serif o palo seco

Se decide por los nombres de la fuente (los dos `/BaseFont` y `/FontName`) y, si no dicen nada, por la bandera `/Serif` del descriptor. Un nombre de palo seco manda sobre la bandera.

| Estilo | El nombre contiene | El nombre tiene como palabra |
|---|---|---|
| Palo seco | `Sans`, `Gothic`, `KozGo`, `HiraMaru`, `Heiti`, `SimHei`, `YaHei`, `JhengHei`, `ZenHei`, `Gulim`, `Dotum`, `Malgun`, `Meiryo`, `DengXian` | `Kaku`, `MHei` |
| Serif | `Serif`, `Mincho`, `HeiseiMin`, `KozMin`, `HiraMin`, `Ryumin`, `SimSun`, `MingLiU`, `FangSong`, `Gungsuh`, `Myungjo`, `Myeongjo`, `KaiTi`, `KaiShu`, `DFKai`, `SimKai`, `SimFang` | `Ming`, `MingTi`, `Song`, `SongTi`, `STSong`, `MSung`, `Batang`, `BatangChe` |

Las palabras de un nombre se separan por las mayúsculas, los guiones, las cifras y demás signos, sin el prefijo de subconjunto: `AdobeSongStd` y `AR-PL-UMing` tienen `Song` y `Ming`, pero `ComingSoon`, `Fleming` y `Samsung-Bold` no tienen `Song`, `Ming` ni `MSung`.

Muchos PDF chinos, japoneses y coreanos escriben el nombre en su propia escritura con los bytes de GBK, Shift-JIS, Big5, EUC-KR o UTF-8 (`黑体`, `ＭＳ 明朝`). Esos nombres se decodifican y se miran primero: `黑`, `ゴシック`, `等线`, `고딕`, `돋움`, `굴림` o `맑은` son de palo seco; `宋`, `明朝`, `明體`, `楷`, `바탕`, `명조` o `궁서`, serif.

Las palabras de palo seco se miran primero. Si no hay ninguna de las dos, valen las tablas de [familias de oficina](#familias-de-oficina) y de las estándar: `Arial` es de palo seco y `Times New Roman` tiene serifa.

FangSong (仿宋, «imitación Song») y KaiTi (楷体, la letra regular de pincel) van a la serif: FangSong es de la familia Song, y los trazos de KaiTi, con contraste entre gruesos y finos y remates, se parecen mucho más a un Ming que a un palo seco.

Cada carácter se busca en este orden:

1. La serif de la región.
2. La sans de la misma región.
3. Las sans de las demás regiones. En una Type0 de fuera de las colecciones sin región en el nombre, la región es la que sale de sus caracteres, y su serif sí se usa.

La sans solo se carga si la serif no tiene algún carácter. Los caracteres que dibuja la Liberation y los avances no cambian.

### Negrita y fina

Las Noto CJK incluidas son de peso Regular. Los demás pesos se sintetizan desplazando el contorno: no cambian los avances ni el texto, y al ser un solo relleno no se oscurecen los bordes con transparencia. El peso pedido sale de `/FontWeight`; si falta, del nombre (`Thin`, `Light`, `Medium`, `SemiBold`, `Bold`, `Black`…) y después de `/StemV` (hasta 100 es regular, 130 negrita y 170 la más gruesa; un valor bajo no adelgaza, porque muchas fuentes regulares declaran 50 o 56). Un nombre más grueso que el regular y la bandera `/ForceBold` pueden subirlo.

A 900 los trazos engordan 0,045 em, con un aumento proporcional desde 400. Como en una negrita dibujada a mano, los ideogramas densos engordan menos: si el contorno de un glifo mide más de 10 em, el aumento se reduce en esa proporción (`龘`, de 21 em, engorda algo menos de la mitad). Además, ningún contorno cambia de sentido ni se anula: el desplazamiento de un hueco, o de un trazo al adelgazar, se limita a la mitad de su área dividida por su perímetro, y los contornos sin área no se tocan. Las finas adelgazan 0,0001 em por punto de peso, con un tope de 0,025 em: a 300 la diferencia es de 0,01 em y solo se aprecia en tamaños grandes; más allá del tope los trazos horizontales se romperían.

Los trazos horizontales de la serif miden unos 0,03 em, así que sus finas adelgazan como mucho 0,012 em.

## Procedencia y licencias

Las cuatro Noto Sans CJK proceden de [`notofonts/noto-cjk`](https://github.com/notofonts/noto-cjk), commit `f8d157532fbfaeda587e826d4cd5b21a49186f7c`, carpeta `Sans/SubsetOTF`, bajo SIL Open Font License 1.1, copiada en [`LICENSE-NotoSansCJK.txt`](../src/fonts/cjk/LICENSE-NotoSansCJK.txt).

| Fichero | Bytes | SHA-256 |
|---|---:|---|
| `NotoSansJP-Regular.otf` | 4533028 | `dff723ba59d57d136764a04b9b2d03205544f7cd785a711442d6d2d085ac5073` |
| `NotoSansKR-Regular.otf` | 4644748 | `69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68` |
| `NotoSansSC-Regular.otf` | 8331336 | `faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9` |
| `NotoSansTC-Regular.otf` | 5683368 | `5bab0cb3c1cf89dde07c4a95a4054b195afbcfe784d69d75c340780712237537` |


Las cuatro Noto Serif CJK proceden del mismo commit, carpeta `Serif/SubsetOTF/{JP,KR,SC,TC}`, bajo SIL Open Font License 1.1, copiada en [`LICENSE-NotoSerifCJK.txt`](../src/fonts/cjk/LICENSE-NotoSerifCJK.txt). Ni la licencia ni las fuentes declaran nombres reservados (*Reserved Font Name*), así que la versión recortada conserva su nombre; sigue bajo la misma licencia y con sus avisos de copyright en la tabla `name`.

| Original | Bytes | SHA-256 |
|---|---:|---|
| `JP/NotoSerifJP-Regular.otf` | 6210492 | `2c9a12dbd4f2408c4610c7ee84a108b62d7236c3775baed618c64d9cb44b2f04` |
| `KR/NotoSerifKR-Regular.otf` | 7669020 | `5ea012e15cb7eacc1f680aee1703f3b164791b1443ea3e52b65080cca5d179cf` |
| `SC/NotoSerifSC-Regular.otf` | 11625800 | `e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3` |
| `TC/NotoSerifTC-Regular.otf` | 7936104 | `63515eb0622d589a2f4062e8757c598b3da3bffd053f69abd181c210158ef10c` |

Se incluyen recortadas a los caracteres habituales de cada región:

| Fichero | Juego | Bytes | SHA-256 |
|---|---|---:|---|
| `NotoSerifJP-Regular.otf` | EUC-JP (JIS X 0208) | 2162456 | `b4ddda3c2b8e5b150168275e157cf79a090cd273e0915b0d2ae4fcf004b77b08` |
| `NotoSerifKR-Regular.otf` | EUC-KR (KS X 1001) | 2340716 | `b4d5a421619622c8efca92692fb4214dfae382b54c39cd36bd62a2a974ec3916` |
| `NotoSerifSC-Regular.otf` | GB 2312 | 2217448 | `8f38c590c1c1832d69d78a5e008141cfda6c3f5f8345906d68eb3d99a7d9daf0` |
| `NotoSerifTC-Regular.otf` | Big5 | 4608416 | `765088b8a3df8092d6dc502a6677e1c5c755c0d438e7da6a7b00a6bd9c25c58e` |

A cada juego se suman ASCII, Latin-1, la puntuación general, ①–⑳, los símbolos CJK, kana, bopomofo, las formas verticales y las de ancho completo y medio. Se conservan la característica `vert` de GSUB con sus glifos y los contornos y anchos originales; se quitan el *hinting*, las demás características y las tablas `BASE`, `DSIG`, `GDEF`, `GPOS`, `VORG`, `vhea` y `vmtx`, que el motor no lee. El guion comprueba los SHA-256 de los originales y regenera los ficheros byte a byte:

```sh
git clone --filter=blob:none https://github.com/notofonts/noto-cjk.git
git -C noto-cjk checkout f8d157532fbfaeda587e826d4cd5b21a49186f7c
mkdir originales && cp noto-cjk/Serif/SubsetOTF/{JP,KR,SC,TC}/NotoSerif??-Regular.otf originales/
uv run --no-project --python 3.13 --with fonttools==4.69.1 python -I scripts/subset-serif-cjk.py originales src/fonts/cjk
```

Los doce Liberation proceden de [`go-fonts/liberation`](https://github.com/go-fonts/liberation), commit `b6a58c42ef962e0201fb4b7f932d6d96bf523e54`, bajo SIL Open Font License 1.1. La licencia está copiada en [`src/fonts/fallback/LICENSE-SIL`](../src/fonts/fallback/LICENSE-SIL).

Los cuatro XITS son la versión 1.302, sin modificar, de [`fonts/xits` en CTAN](https://mirrors.ctan.org/fonts/xits/), bajo SIL Open Font License 1.1, con «STIX Fonts» como nombre reservado. Junto a ellos están la licencia con sus avisos de copyright, [`XITS-OFL.txt`](../src/fonts/fallback/XITS-OFL.txt), y su registro de cambios, [`XITS-FONTLOG.txt`](../src/fonts/fallback/XITS-FONTLOG.txt).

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
| `XITS-Regular.otf` | 270632 | `9cd5e6b9bac7647cc714c17d7c9e2e5087f8551cf1bec48a8e753172dbc641b8` |
| `XITS-Bold.otf` | 154292 | `6076d16614af00f81163b6a5886811bbb2db6dee8ee81827212c8029042693de` |
| `XITS-Italic.otf` | 116744 | `c917a8c25a1ee196fff88e6e95fa82f1a18a758563b04dd68bc13acbbe98dc17` |
| `XITS-BoldItalic.otf` | 112820 | `fde9c2628b3cd960fc3b068d4ee491801b64b54f4cdb31921e8b380ccea36018` |
| `NotoSansMath-Regular.ttf` | 1015396 | `3f495fe933c06786e4d5f6d86b8ee70b6753a68ee3b9d87528726de0f6e2c47d` |
| `NotoSansSymbols.ttf` | 372684 | `f7e7e04b4a24b6c78893d50cbfd2b2f6cae49617ab047bfef668d252adb128f7` |
| `NotoSansSymbols2-Regular.ttf` | 1233128 | `7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21` |

Las tablas de codificación integrada de Symbol y ZapfDingbats y la correspondencia de nombres de glifo a Unicode son datos normativos de ISO 32000 y de la lista de glifos de Adobe; los nombres de código de Symbol y ZapfDingbats se contrastaron con la [lista de glifos de Adobe](https://github.com/adobe-type-tools/agl-aglfn) y la [tabla Unicode de Adobe Symbol](https://unicode.org/Public/MAPPINGS/VENDORS/ADOBE/symbol.txt).

## Carga y uso

`src/fonts/fallback-assets.ts` importa cada TTF y OTF con `with { type: 'file' }` y solo llama a `readFileSync` cuando hace falta un glifo o un avance. `src/fonts/fallback-face.ts` analiza cada programa como cualquier otro, TrueType o CFF, y lo guarda en una caché perezosa y compartida; `resolveStandardFallback` no lee ningún fichero. El binario compilado de Bun conserva los TTF y OTF incrustados igual que los CMaps.

Para una fuente simple no incrustada se aplica este orden:

1. `/Widths` del PDF y, para los códigos ausentes, `/MissingWidth`.
2. Si falta `/Widths`, se usa la métrica estándar de Symbol o ZapfDingbats cuando está disponible. En los demás casos se usa el avance del glifo de repuesto redondeado a milésimas de em.
3. `/Encoding`, `/Differences` y `/ToUnicode`; si no hay codificación PDF se usa `StandardEncoding` para las fuentes de texto y la codificación integrada para Symbol y ZapfDingbats. Los nombres de glifo de Symbol y ZapfDingbats también funcionan en `/Differences`.

Para una fuente Type0 sin programa incrustado que no sea de una colección CJK se usa un sustituto Liberation, con las Noto CJK para lo que le falte (véase [CJK](#cjk)), solo si existe `/ToUnicode`. El contorno se elige por el Unicode de `/ToUnicode`; los avances siempre salen de `/W` y `/DW` del PDF. Fuera de las colecciones CJK, un CMap `Identity-H` o un CID numérico no se interpretan como Unicode.

Si faltan los anchos explícitos en Symbol y ZapfDingbats, se usan las medidas estándar de cada glifo en milésimas de em. Para obtener las dos tablas se consultaron los 256 avances de cada fuente mediante `reportlab.pdfbase.pdfmetrics.getFont(nombre).widths` en ReportLab 5.1.0. El ejecutable solo usa los valores numéricos. Si `/Differences` cambia un glifo, su avance se busca por nombre.

## Límites conocidos

- CJK solo trae el peso Regular y no se sintetiza la cursiva.
- La serif está recortada: lo que queda fuera de su juego (por ejemplo `髙` en japonés, el hangul fuera de KS X 1001 o los ideogramas fuera de GB 2312) se dibuja en palo seco, y puede mezclar los dos estilos en una línea.
- Un CID sin Unicode conocido o un carácter que Noto no tiene queda vacío.
- Los glifos de Symbol del área de uso privado se conservan con su Unicode estándar para el texto; al dibujarlos se usan equivalentes tipográficos modernos (por ejemplo, piezas de paréntesis, corchetes, llaves e integrales) cuando la fuente Noto no contiene el punto de código privado.
- Un glifo Unicode que no exista en la fuente de repuesto se omite; no se sintetiza desde otro glifo ni se dibuja `.notdef` como texto.
- En Type0 sin programa, un `/ToUnicode` que asigna varios caracteres a un solo código no se dibuja como glifo suelto; el texto recuperado se conserva.
