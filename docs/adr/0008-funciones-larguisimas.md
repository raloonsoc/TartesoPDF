# 0008. Dos plazos por página en el comando

- Estado: Sustituido por el [ADR 0010](0010-un-solo-plazo-por-pagina.md)
- Fecha: 2026-12-28

## Contexto

Un sombreado puede calcular cada píxel con una función PostScript de cientos de miles de operadores. Compilada (ADR 0004), con el código compartido entre hilos y con cuatro puntos intercalados, una página así tarda entre 35 y 80 s en un Apple M4 cargado: no cabe en los 25 s de la página.

La arena da 90 s por proceso a estas páginas, pero corta a los 45 s cada fichero hostil y lo cuenta como cuelgue, y a los 25 s cada PDF real. De 302 ficheros hostiles, tres agotan los 25 s: `mosaico_estirado`, que no termina ni con 200 s; `contenidos_miles`, y, con carga, `form_rejilla`. Los demás acaban antes.

## Decisión

Los dos plazos son opciones que pide el comando `tartesopdf`. `render` conserva 25 s por página y no alarga nada si no se le pide, así que un visor no cambia. Ninguno de los dos reconoce ficheros.

- **Plazo corriente: 38 s** para cualquier página. Da margen a páginas pesadas legítimas y deja sitio para abrir, repartir y escribir dentro de 45 s.
- **Plazo de funciones (`maxFunctionMilliseconds`): 84 s** para las páginas que, cuando vence el plazo corriente o cuando se reparten, llevan al menos la mitad del tiempo analizando, compilando o evaluando funciones PostScript. Es una regla sobre el trabajo hecho, igual para cualquier PDF. Los mosaicos, los content streams o las imágenes no la consiguen.
- **El proceso, 86 s.** Una página no pide más de lo que queda, aunque siempre tiene al menos 1 s para que las páginas corrientes que vengan detrás se dibujen.
- **Decide el hilo principal.** Los demás reciben un único vencimiento y no lo alargan. Mientras compila una función no reparte, para poder pasar el código.

## Por qué no un solo plazo

| Plazo único | Funciones larguísimas | Hostiles (límite 45 s) |
|---|---|---|
| 25 s | no terminan | ningún cuelgue |
| 38 s | `oraculo` sí; `firmamento` y `enigma`, casi nunca | ningún cuelgue |
| 84 s | terminan | `mosaico_estirado` pasa a cuelgue |

Con los dos plazos, el corpus hostil acaba sin cuelgues ni cierres y el más lento, `mosaico_estirado`, se corta a los 37,6 s con carga 15. Con dos páginas de funciones en un mismo proceso, la primera usó 61 s, la segunda recibió los 24,5 s restantes y el total fue de 85,5 s.

## Consecuencias

- Una función enorme sobre una página grande puede ocupar el comando 84 s. En la prueba de estabilidad de la arena contaría como cuelgue; el corpus actual no tiene ninguna.
- La mitad del tiempo se mide en un momento dado. Una página que empiece por una función larga y siga con otro trabajo sin fin conserva el plazo largo.
- Una página con las funciones por debajo de la mitad se corta a los 38 s.
- Las funciones que no se pueden compilar no cuentan como trabajo de función: medirlas exigiría mirar el reloj en cada píxel.
- Un PDF real que hoy agota los 25 s puede tardar hasta 38 s.
- Varias páginas pesadas en un proceso se reparten el presupuesto: las últimas pueden quedar a medias.
