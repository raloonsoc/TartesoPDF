# Registro de cambios

Todo lo que cambia para quien usa TartesoPDF, versión a versión. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones, [Semantic Versioning](https://semver.org/lang/es/).

## [Sin publicar]

### Corregido

- La lista de licencias cita fdlibm, de Sun Microsystems, en el que se basa el cálculo del seno y el coseno de las funciones PostScript, e incluye su aviso.

## [0.2.0] - 2026-12-29

### Añadido

- El panel del visor enseña las páginas en miniatura, y un carril junto a la lectura muestra los capítulos y por cuál vas.
- La búsqueda del visor lista cada resultado con el texto que lo rodea y su página, y los marca en el carril.
- Puedes ir a una página escribiendo su número y cambiar el tono del papel: blanco, piedra o noche.
- El visor tiene un modo de pantalla completa, con un botón o la tecla `F`, que deja solo las páginas.

### Cambiado

- Las páginas se dibujan bastante más deprisa, sobre todo al pasar de una a otra y al ampliar. Los bucles más pesados (relleno, imágenes, JPEG, JPEG 2000, tintas CMYK, capas y funciones PostScript) están ahora en Rust, y el ejecutable se compila por adelantado con Bun 1.5.0.
- Los ficheros de más de 4 MB ya no se cargan enteros en memoria: solo se leen los trozos que hacen falta. Un PDF de 2 GB se abre con unos 230 MB.
- Las fotos JPEG que se ven a menos de la mitad de su tamaño se decodifican reducidas, y el texto opaco de las páginas con transparencias se dibuja tan rápido como el de las demás.
- Una máscara suave que el PDF vuelve a poner sin cambios ya no se dibuja otra vez, y los trazos con guiones finísimos que cubren mucha página se pintan en Rust.
- El visor estrena interfaz: un panel lateral con la búsqueda y el índice, una sola barra de herramientas, pantalla de inicio propia, tema oscuro completo y las fuentes de la marca. El índice marca la sección que estás leyendo, el zoom tiene un menú con página completa y tamaños fijos, y puedes soltar un PDF en cualquier parte de la ventana.

### Corregido

- Los grupos y las máscaras suaves devuelven su memoria al cerrarse, así que las páginas con muchos ya no quedan a medias.
- Se dibujan los patrones anidados hasta 64 niveles y los recortes y guiones enormes que antes se descartaban.
- Los sombreados radiales eligen el círculo que toca y las líneas finas repetidas no desaparecen al reducirlas.
- Abren sin colgarse los ficheros con comentarios tras `endstream` o con muchos objetos dañados seguidos, y sin contraseña los que solo cifran sus adjuntos.
- Las formas que se cruzan a sí mismas se rellenan según su regla, las imágenes muy ampliadas no pierden sus bordes y los degradados con cambios bruscos de color conservan el salto.
- El visor indica la página correcta al saltar a ella; con algunos tamaños marcaba la anterior.
- Al abrir o cerrar el panel del visor, o al cambiar el tamaño de la ventana, la parte de arriba de lo que lees se queda en su sitio.

## [0.1.0] - 2026-12-28

### Añadido

- Navegar por el índice y seguir enlaces internos y enlaces web con confirmación.
- Abrir y dibujar PDF locales en el visor web con trabajadores y límites de recursos.
- Navegar por el documento con desplazamiento continuo, zoom y ajuste al ancho.
- Buscar texto en todo el documento y resaltar coincidencias.
- Seleccionar y copiar texto en orden de lectura.
- El README explica lo que ya hace el motor, y `docs/licencias-de-terceros.md` reúne las licencias de lo que va en el ejecutable.
- El comando da 84 segundos a cada página, para que las muy pesadas terminen de dibujarse.
- Las funciones PostScript larguísimas de los sombreados se evalúan varias veces más deprisa, con el mismo color.
- Las páginas que tardan más de 3 segundos se reparten entre varios núcleos, con el mismo dibujo byte a byte; las demás se siguen dibujando con uno.
- Lee streams con los filtros ASCIIHex, ASCII85, RunLength y LZW, también encadenados y con sus nombres abreviados, y dibuja las imágenes en línea.
- Abre PDFs bien formados y sin cifrar y cuenta sus páginas.
- Dibuja formas y colores de cada página y escribe cada imagen en formato PPM.
- Dibuja texto con fuentes TrueType incrustadas y permite recuperar su texto y posición.
- Dibuja las fuentes estándar no incrustadas con sustitutos libres incluidos en el ejecutable.
- Cada página y cada documento tienen un presupuesto de tiempo, trabajo y memoria: un fichero hostil o desmesurado ya no bloquea el proceso, y lo dibujado hasta agotarlo se conserva. Dejan de cortarse las páginas con miles de recortes, de formularios o de content streams, y los patrones con celdas enormes.
- Las imágenes cuentan como trabajo y no como memoria acumulada, los filtros en cadena y las funciones de tipo 4 cargan lo que descomprimen y ejecutan, y los trazos con cientos de miles de guiones ya no reservan gigabytes: a partir de 524.288 guiones en un trazo, se pinta con su proporción de tinta.
- Cierran cuelgues y rutas que se saltaban el presupuesto: patrones con pasos ínfimos, métricas CID fuera de rango, content streams releídos, xref enormes, cadenas de filtros y dibujo de imágenes. Los patrones grandes ya no dejan costuras, `/XStep` y `/YStep` negativos se admiten y la extracción de texto indica si está completa.
- Las imágenes con una máscara mucho mayor que su tamaño en la página se dibujan sin repetir el trabajo cada vez que aparecen.
- Dibuja con su color los espacios ICCBased, CalGray, CalRGB, Lab, Indexed, Separation y DeviceN, evalúa las funciones PostScript de tipo 4, aplica `/TR` en las máscaras suaves y corrige los JPEG YCCK.
- Dibuja sin fuentes del sistema las familias de oficina (Tahoma, Verdana, Calibri, Cambria y otras) y el japonés, chino y coreano sin programa incrustado, también en vertical con sus formas propias, y recupera su texto.
- Dibuja con una sans las fuentes sin programa de nombre desconocido, salvo las simbólicas de las que no se pueden saber los caracteres.
- Recupera el texto de fuentes dañadas o mal declaradas: reconoce cada programa por sus bytes, omite solo los glifos ilegibles y, si no hay forma de leerlo, usa una fuente sustituta.
- Dibuja las máscaras de imagen de un bit con el color o patrón activo, también en línea, aplica `/Mask` por rango de color y admite `/SMask` y `/Mask` de tamaño distinto al de la imagen.
- Dibuja los degradados de malla (sombreados de tipo 4 a 7: triángulos, retículas y parches de Coons y tensoriales), tanto con `sh` como en patrones.
- Dibuja las imágenes JPEG 2000 (JPXDecode), en ficheros JP2 o como codestream suelto, también con el espacio de color, la paleta o la transparencia dentro de la imagen.
- Dibuja las fuentes Type 3, oculta las capas de contenido opcional apagadas y dibuja la apariencia de las anotaciones: sellos, firmas y campos de formulario.
- Dibuja las imágenes escaneadas en blanco y negro comprimidas con CCITTFaxDecode (Grupo 3 y Grupo 4) y JBIG2Decode, incluidos los segmentos compartidos de /JBIG2Globals.
- Los campos de formulario sin apariencia, o que `/NeedAppearances` pide rehacer, muestran su valor: textos, listas, casillas, botones de opción y pulsadores.
- Dibuja sin apariencia los resaltados, subrayados, formas, líneas, tinta, texto libre, notas y bordes de enlace; oculta las anotaciones no estándar con `Invisible` y no gira el icono de las notas.
- TartesoPDF estrena logo, icono y guía de marca, con una cara tallada en piedra inspirada en la civilización tartésica.
- Dibuja el texto CJK de las fuentes `Identity` sin incrustar y los símbolos de Wingdings, Webdings y Marlett, y distingue la negrita al sustituir fuentes CJK.
- Dibuja Times y Nimbus Roman sin incrustar con XITS, de diseño Times, en lugar de Liberation Serif.
- Respeta la inclinación y el estirado que una Type 1 declara en `/FontMatrix`, da el ancho del espacio a `/.notdef` en las fuentes sustitutas y usa la negrita cuando una fuente desconocida declara un `/StemV` grueso.
- Dibuja los JPEG progresivos y las imágenes JPEG 2000 grandes a una resolución menor, en lugar de dejarlas en blanco por falta de memoria: un A4 en color a 600 ppp o un escaneo de 12608 × 16806. Solo se reducen las imágenes que no caben enteras, y lo mínimo para que quepan.
- Convierte a sRGB con el perfil ICC incrustado (matriz y curvas, en RGB y gris), así que las fotografías en Adobe RGB o ProPhoto ya no salen apagadas, y respeta `/DefaultGray`, `/DefaultRGB` y `/DefaultCMYK`.
- El japonés, chino y coreano sin programa incrustado se dibuja con serifa (Mincho, Song, Ming, Batang) cuando lo pide el nombre de la fuente o su bandera `/Serif`.
- Abre documentos con cientos de miles o un millón de páginas con mucha menos memoria: la xref y el árbol de páginas se guardan de forma compacta y los atributos de una página se leen al pedirla. La página pedida es la correcta aunque algún `/Count` mienta.
- Dibuja imágenes Flate o sin comprimir de varios gigabytes, también de más de 2^31 píxeles, descomprimiéndolas por filas y reduciéndolas al tamaño del dibujo, sin guardarlas enteras en memoria: un plano A0 en gris a 600 ppp, o un A0 de un bit a 600 ppp dibujado a 8000 px. Las muestras de 16 bits también van por filas, y un fallo al descomprimirlas cuesta solo la imagen.
- Cada página tarda menos en empezar a dibujarse: el ejecutable se compila con el bytecode de Bun y ya no analiza el JavaScript al arrancar. A cambio, ocupa unos 3 MB más.
- Los escaneos y fotografías mucho mayores que su tamaño en la página se dibujan mucho antes cuando están girados o sesgados: se promedian primero hasta entre cuatro y ocho muestras por píxel. Uno de 8696 × 9136 girado pasa de 15 s a unos 2 s.
- Compila a WebAssembly las funciones PostScript (tipo 4) que se evalúan muchas veces: los sombreados que las usan se dibujan mucho antes, y se admiten programas de hasta dos millones de instrucciones.
- Dibuja las mallas de millones de triángulos que antes dejaban la página lisa: las que pasan de 16 MiB, 262.144 vértices o 16.384 parches se leen y se pintan según se descomprimen, sin guardarlas en memoria.
- Dibuja enteras las páginas con cientos de megabytes de contenido, como los planos exportados de programas de CAD, también cuando va dentro de un Form XObject: lo lee e interpreta según lo descomprime, sin guardarlo, hasta 4 GiB (antes se descartaba todo lo que pasaba de 64 MiB). Suben los topes por página a 268 millones de operadores, 33 millones de glifos (un millón por cadena) y 8 millones de segmentos por trazado, y en las páginas con más de 100.000 elementos las formas, los trazos y los glifos menores que un píxel se dibujan mucho antes.

### Cambiado

- Las páginas se dibujan antes, sobre todo al ampliar: los tramos de color liso y el papel de fondo se escriben píxel entero de una vez, con el mismo dibujo byte a byte.
- Las páginas con fotos en JPEG se dibujan bastante más deprisa; un color puede variar en un nivel por el redondeo.
- Abre en aproximadamente la mitad del tiempo los documentos con cientos de miles de objetos comprimidos, como un árbol de páginas de un millón de niveles, que antes agotaba el plazo de apertura en equipos cargados.
- Las páginas con mucho texto o muchas figuras se dibujan más deprisa, sin cambiar ni un píxel: entre un 23 % y un 27 % menos de tiempo total en las pruebas en frío, y un 8 % menos en la de transparencias. Las que se van en imágenes, degradados o funciones PostScript tardan lo mismo.

### Corregido

- Se dibuja contenido válido que antes se descartaba: funciones muestreadas de hasta 32 entradas y 16 777 216 muestras, con 32 MiB como máximo, imágenes sin JPEG, JPX, CCITT ni JBIG2 con lados de hasta 16 777 216, y muchos más recortes apilados en una página.
- Dibuja imágenes, máscaras y colores que se perdían: un JPEG secuencial con la banda espectral mal declarada, una `/Mask` gris sin `/ImageMask`, que se lee como opacidad, una máscara de luminosidad con un `/BC` de otro número de componentes y un `/DeviceN` cuya función tiene un intervalo de `/Domain` sin longitud.
- Los colores e imágenes CMYK sin perfil se parecen a los de la tinta impresa, como en otros lectores: un magenta oscuro ya no sale fucsia ni el negro puro, del todo negro ([cómo se calculan](docs/cmyk.md)).
- Los degradados cuya función declara un `/Domain` mayor que 1 llegan a su color final.
- Los mosaicos cuyas celdas se solapan, porque su `/BBox` es mayor que el paso, ya no salen vacíos ni pierden parte del dibujo. Un patrón en el que se solapan más de 4096 celdas se omite con un aviso.
- Dibuja las imágenes JPEG 2000 en CIELab, también con sus rangos, desplazamientos e iluminante propios.
- Un `/SMask` nulo ya no hace desaparecer la imagen, y uno roto en una máscara de imagen cuesta solo la máscara.
- Una máscara de imagen con `/SMask` ya no sale opaca, y una imagen cuya `/Mask` lleva su propio `/SMask` ya no desaparece.
- Aplica las funciones de transferencia `/TR` y `/TR2` del estado gráfico a rellenos, trazos, texto, imágenes, plantillas, sombreados y mosaicos opacos.
- Los degradados y colores con funciones muestreadas `/Order 3` se dibujan, con interpolación cúbica.
- Las capas respetan `/Intent`: una capa `Design` apagada ya no oculta nada en la vista normal, ni directamente ni a través de sus `/OCMD`.
- Los glifos Type 3 se dibujan también en el modo de texto 7: solo el modo 3 los oculta.
- El relleno y el trazo de un mismo objeto, y los glifos de un mismo texto (salvo los Type 3), se componen como un solo objeto: con transparencia ya no sale un reborde de otro color ni se oscurecen los glifos solapados, y `/BM /Compatible` equivale a `Normal`.
- Un documento cifrado sin contraseña de apertura y con la tabla xref dañada ya se abre: se reconstruye y se descifra con el `/Encrypt` y el `/ID` que de verdad autentican.
- Un ciclo en el árbol de páginas ya no tumba el documento: se salta el `/Kids` que apunta a un antecesor, y una rama repetida sin ciclo cuenta sus páginas cada vez.
- En una imagen truncada no se pinta ninguna fila que falte, tenga la máscara que tenga; las filas que faltan en una máscara suave son transparentes, y un predictor conserva las filas enteras aunque sobren bytes.
- Los content streams, formularios, patrones e imágenes truncados o dañados ya no desaparecen: se usa lo que se pudo leer y se anota el problema. Un stream Flate que acaba en un vaciado sincronizado, sin bloque final, se lee entero.
- Un stream Flate dañado hecho de millones de bloques vacíos ya no esquiva el plazo de la página, y el tope de bytes y su cobro son los mismos al leer un stream dañado en modo estricto. Los árboles de Huffman se validan como en zlib.
- Un objeto roto se analiza una sola vez: una página que lo pide miles de veces ya no se cuelga, y los árboles de páginas con millones de referencias ausentes o repetidas dejan de gastar gigabytes.
- Coloca el texto vertical en su sitio: el vector de origen de `/W2` y `/DW2` se aplicaba con el signo invertido.
- Abre y dibuja ficheros con errores corrientes: una tabla xref numerada desde 1, una subsección mayor que `/Size`, objetos sin `endobj`, con el número pegado a él o con un desplazamiento algo desviado, y operadores o números mal escritos dentro de un array de `TJ`.
- Dibuja las imágenes grandes aunque su hilo de descompresión no responda: a los 2 s sigue sin él.
- Dibuja glifos que faltaban: CFF con operandos de más o escaladas por Font DICT, Type 1 con `/Subrs` repetidas, el glifo 0 cuando el fichero lo elige, fuentes con la suma de comprobación dañada, OpenType CFF direccionadas por Unicode y el cirílico y el latín de una Arial compuesta sin incrustar.
- Las líneas con guiones mucho más finos que un píxel se pintan con su proporción de tinta, contando los remates, sin generar guion a guion y sin agotar el plazo de la página.
- Una página que estrecha el recorte miles de veces seguidas lo conserva entero: la máscara se ajusta en su sitio en lugar de reservar una nueva cada vez, así que ya no agota su memoria ni deja de pintar a media página.
