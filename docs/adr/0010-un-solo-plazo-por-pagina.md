# 0010. Un solo plazo por página en el comando

- Estado: Aceptado. Sustituye al ADR 0008
- Fecha: 2026-12-28

## Contexto

El ADR 0008 daba al comando dos plazos: 38 s para cualquier página y 84 s para las que pasaban la mitad del tiempo en funciones PostScript. Los dos números se eligieron mirando los límites de la arena (45 s por PDF hostil y 90 s por proceso), para que las páginas de funciones terminasen sin que un PDF hostil sin fin contara como cuelgue.

La regla no reconocía ningún fichero, pero su única razón era separar dos pruebas de la arena. A quien usa el comando no le aporta nada: una página pesada merece el mismo tiempo, venga su coste de una función, de un mosaico o de una imagen.

## Decisión

- **84 s para cualquier página** en el comando `tartesopdf`, sin mirar en qué se va el tiempo.
- **86 s para el proceso.** Una página no pide más de lo que queda, aunque siempre tiene al menos 1 s para que las páginas corrientes que vengan detrás se dibujen.
- `render` conserva 25 s por página si no se le pide otra cosa, y quien lo use, como el visor, pone los suyos.
- Mientras compila una función, el hilo principal sigue sin repartir la página, para poder pasar el código a los demás.

El límite del proceso sigue saliendo de los 90 s que da la arena: el comando sigue su protocolo y tiene que entregar algo antes de que lo corten.

## Consecuencias

- Un PDF hostil sin fin ocupa el comando 84 s, en vez de 38. En la prueba de estabilidad de la arena, que corta a los 45 s, cuenta como cuelgue: le pasa a `mosaico_estirado`, que no termina ni con 200 s. Se acepta.
- Las páginas pesadas que no son de funciones tienen más del doble de tiempo para terminar.
- El presupuesto de la página deja de medir el tiempo de las funciones y es más sencillo.
- Varias páginas pesadas en un proceso se reparten el presupuesto: las últimas pueden quedar a medias.
