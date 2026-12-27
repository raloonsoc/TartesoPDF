# Registro de cambios

Todo lo que cambia para quien usa TartesoPDF, versión a versión. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones, [Semantic Versioning](https://semver.org/lang/es/).

## [Sin publicar]

### Añadido

- Lee streams con los filtros ASCIIHex, ASCII85, RunLength y LZW, también encadenados y con sus nombres abreviados, y dibuja las imágenes en línea.
- Abre PDFs bien formados y sin cifrar y cuenta sus páginas.
- Dibuja formas y colores de cada página y escribe cada imagen en formato PPM.
- Dibuja texto con fuentes TrueType incrustadas y permite recuperar su texto y posición.
- Dibuja las fuentes estándar no incrustadas con sustitutos libres incluidos en el ejecutable.
- Dibuja con su color los espacios ICCBased, CalGray, CalRGB, Lab, Indexed, Separation y DeviceN, evalúa las funciones PostScript de tipo 4, aplica `/TR` en las máscaras suaves y corrige los JPEG YCCK.
- Dibuja sin fuentes del sistema las familias de oficina (Tahoma, Verdana, Calibri, Cambria y otras) y el japonés, chino y coreano sin programa incrustado, también en vertical con sus formas propias, y recupera su texto.
- Dibuja con una sans las fuentes sin programa de nombre desconocido, salvo las simbólicas de las que no se pueden saber los caracteres.
- Recupera el texto de fuentes dañadas o mal declaradas: reconoce cada programa por sus bytes, omite solo los glifos ilegibles y, si no hay forma de leerlo, usa una fuente sustituta.
- Dibuja las máscaras de imagen de un bit con el color o patrón activo, también en línea, aplica `/Mask` por rango de color y admite `/SMask` y `/Mask` de tamaño distinto al de la imagen.
- Dibuja los degradados de malla (sombreados de tipo 4 a 7: triángulos, retículas y parches de Coons y tensoriales), tanto con `sh` como en patrones.
- Dibuja las imágenes escaneadas en blanco y negro comprimidas con CCITTFaxDecode (Grupo 3 y Grupo 4) y JBIG2Decode, incluidos los segmentos compartidos de /JBIG2Globals.

### Corregido

- Coloca el texto vertical en su sitio: el vector de origen de `/W2` y `/DW2` se aplicaba con el signo invertido.
