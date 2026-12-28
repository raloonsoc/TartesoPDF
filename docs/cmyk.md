# Conversión de CMYK sin perfil

La fórmula directa de ISO 32000-1 (10.3.5) da colores más vivos y negros más puros que la tinta impresa y que lo que enseñan los lectores maduros. `src/content/device-cmyk.ts` la sustituye por una aproximación propia, que usan los rellenos, los trazos, Separation y DeviceN con alternativa DeviceCMYK, los sombreados, las mallas y las imágenes (también JPEG CMYK e YCCK). Un ICCBased de cuatro componentes usa su perfil cuando se puede leer y, si no, esta conversión.

## Máscaras de luminosidad

Dentro del grupo de una máscara suave `/Luminosity` con espacio de composición CMYK, y en su `/BC`, DeviceCMYK se convierte con la fórmula directa: ISO 32000-1 (11.5.3) calcula ahí la luminosidad con `(1 − C)(1 − K)`, así que K=1 oculta del todo. Vale también para las imágenes, sombreados, formularios y patrones pintados en el grupo; fuera de él, lo mismo se sigue viendo como tinta impresa. MuPDF y Poppler hacen lo mismo; PDFium y PDFKit dejan pasar cerca de un 10 %.

El color que el grupo herede del estado gráfico, sin fijar ninguno propio, llega ya convertido como tinta impresa. Lo mismo pasa con un patrón seleccionado fuera de la máscara y heredado dentro.

## La aproximación

- Cada canal de salida es un polinomio de grado total 4 en las cuatro tintas: 70 coeficientes por canal. El término independiente está fijado en 255, así que el papel sale blanco exacto.
- El polinomio se evalúa en una rejilla de 9 nodos por tinta, calculando cada nodo la primera vez que hace falta, y entre nodos se interpola en el símplex de la celda con aritmética entera.
- Las tintas se redondean a 8 bits antes de convertir, de modo que un color sale igual en un relleno, un degradado y una imagen.

No se usa ningún perfil ICC ni se copian coeficientes o tablas de otros motores: los coeficientes salen de ajustar por mínimos cuadrados lo que dibujan otros lectores a partir de un PDF que genera el propio script.

## Cómo se obtuvieron los coeficientes

El script `scripts/fit-device-cmyk.py`:

1. Construye un PDF con 1024 cuadros: todas las combinaciones de 0, 63, 127, 191 y 255 en las cuatro tintas (625) y 399 colores al azar con semilla fija.
2. Lo dibuja con MuPDF, PDFium, Poppler y, si se le da un binario, PDFKit.
3. Ajusta cada canal a la mediana de los jueces sobre los 625 colores de la rejilla, con un peso extra para que las cuatro tintas al máximo den negro.
4. Escribe la tabla `COEFFICIENTS` que va en `src/content/device-cmyk.ts`.

Para repetirlo hacen falta `numpy`, `pymupdf`, `pypdfium2` y `pdftoppm`, que no son dependencias del proyecto:

```bash
python3 scripts/fit-device-cmyk.py --pdfkit /ruta/al/dibujante-de-pdfkit
```

## Error medido

Sobre los 1024 colores, el juez más cercano queda a 4 niveles de media y a 29 como máximo (el canal que más se aleja). Entre sí, MuPDF y PDFium difieren en unos 2 niveles de media, y Poppler y PDFKit, del resto, en unos 12.

## Lo que no hace

La composición de grupos CMYK sigue haciéndose en RGB y no se simula la sobreimpresión: ninguno de los cuatro jueces la simula por defecto.
