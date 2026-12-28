# 0004. Funciones PostScript compiladas a WebAssembly

- Estado: Aceptado
- Fecha: 2026-12-27

## Contexto

Una función de tipo 4 se evalúa una vez por píxel en un sombreado, y el fichero decide su tamaño: hasta cientos de miles de operadores sin bucles. Interpretarla cuesta minutos por página. El intérprete es la referencia de la semántica y debe seguir siendo el camino general.

## Decisión

- **`content` genera WebAssembly con `src/wasm` al ejecutar**, a diferencia del rasterizador (ADR 0003), cuyo módulo se guarda generado: aquí el programa lo trae el fichero.
- **Representación intermedia sin pila.** Como no hay bucles, la pila se ejecuta simbólicamente: `dup`, `exch`, `copy`, `index` y `roll` desaparecen, se numeran los valores y se propagan constantes, tipos e intervalos. Con ellos se elige `i32` o `f64` y se sabe qué resultados pueden no ser finitos.
- **Solo se compila lo demostrable.** Si el número de elementos de `copy`, `index` o `roll` no es constante, las ramas dejan pilas de distinta altura, o `not`, `eq` o `ne` reciben un valor que puede ser booleano o número, la función se interpreta. También si el motor rechaza el módulo o se supera un tope.
- **Trozos.** Cada función WebAssembly agrupa unas 4096 operaciones; los valores que cruzan de una a otra van en memoria.
- **Salida temprana.** En una cadena de al menos ocho `if` cuya condición, una vez falsa, no puede volver a ser cierta, la primera que falla salta al final de la cadena.
- **Compilación cuando compensa**: cuando las evaluaciones por las instrucciones pasan de 2^17, medido en frío.
- **Lotes.** El módulo evalúa hasta 256 puntos por llamada; entre lotes se carga el trabajo y se comprueba el plazo. Cuanto mayor es el programa, menor es el lote.

## Límites

- 2^21 instrucciones, 2^20 valores intermedios, 4 MiB de código por función y 12 MiB por módulo, y 16 cadenas de salida temprana.
- Una evaluación compilada carga menos trabajo que una interpretada: una unidad por cada 32 operaciones, porque cuesta mucho menos tiempo. El plazo de la página sigue siendo el límite real.

## Consecuencias

- Un fallo del generador cambiaría colores sin avisar: un test compara la versión compilada con la interpretada, bit a bit, en miles de funciones generadas al azar.
- **Varios workers (#32).** El `WebAssembly.Module` y sus datos (`CalculatorKernel`) se pueden enviar a un worker; cada instancia tiene su memoria y no hay estado global. Repartir las franjas no está implementado.
