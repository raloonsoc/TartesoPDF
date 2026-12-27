# Registro de cambios

Todo lo que cambia para quien usa TartesoPDF, versión a versión. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones, [Semantic Versioning](https://semver.org/lang/es/).

## [Sin publicar]

### Añadido

- Lee streams con los filtros ASCIIHex, ASCII85, RunLength y LZW, también encadenados y con sus nombres abreviados, y dibuja las imágenes en línea.
- Abre PDFs bien formados y sin cifrar y cuenta sus páginas.
- Dibuja formas y colores de cada página y escribe cada imagen en formato PPM.
- Dibuja texto con fuentes TrueType incrustadas y permite recuperar su texto y posición.
- Dibuja las fuentes estándar no incrustadas con sustitutos libres incluidos en el ejecutable.
- Cada página y cada documento tienen un presupuesto de tiempo, trabajo y memoria: un fichero hostil o desmesurado ya no bloquea el proceso, y lo dibujado hasta agotarlo se conserva. Dejan de cortarse las páginas con miles de recortes, de formularios o de content streams, y los patrones con celdas enormes.
- Las imágenes cuentan como trabajo y no como memoria acumulada, los filtros en cadena y las funciones de tipo 4 cargan lo que descomprimen y ejecutan, y los trazos con cientos de miles de guiones ya no reservan gigabytes: a partir de 524.288 guiones en un trazo, se dibuja continuo.
- Dibuja con su color los espacios ICCBased, CalGray, CalRGB, Lab, Indexed, Separation y DeviceN, evalúa las funciones PostScript de tipo 4, aplica `/TR` en las máscaras suaves y corrige los JPEG YCCK.
- Recupera el texto de fuentes dañadas o mal declaradas: reconoce cada programa por sus bytes, omite solo los glifos ilegibles y, si no hay forma de leerlo, usa una fuente sustituta.
