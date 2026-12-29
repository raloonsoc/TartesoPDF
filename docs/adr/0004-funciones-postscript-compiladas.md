# 0004. Funciones PostScript compiladas a WebAssembly

- Estado: Sustituido por el ADR 0011
- Fecha: 2026-12-27

## Contexto

Una función de tipo 4 se evalúa una vez por píxel en un sombreado, y el fichero decide su tamaño: hasta cientos de miles de operadores sin bucles. Interpretarla cuesta minutos por página. El intérprete es la referencia de la semántica y debe seguir siendo el camino general.

## Decisión

- **`content` genera WebAssembly con `src/wasm` al ejecutar**, a diferencia del rasterizador (ADR 0003), cuyo módulo se guarda generado: aquí el programa lo trae el fichero.
- **Representación intermedia sin pila.** Como no hay bucles, la pila se ejecuta simbólicamente: `dup`, `exch`, `copy`, `index` y `roll` desaparecen, se numeran los valores y se propagan constantes, tipos e intervalos. Con ellos se elige `i32` o `f64` y se sabe qué resultados pueden no ser finitos.
- **Solo se compila lo demostrable.** Si el número de elementos de `copy`, `index` o `roll` no es constante, las ramas dejan pilas de distinta altura, o `not`, `eq` o `ne` reciben un valor que puede ser booleano o número, la función se interpreta. También si el motor rechaza el módulo o se supera un tope.
- **Una simplificación vale para cualquier entrada o no se hace.** Los intervalos, la marca de entero y la de -0 solo pueden pecar por exceso, contando el subdesbordamiento, y la regla que depende de ellos comprueba su condición.
- **Trozos.** Cada función WebAssembly agrupa unas 4096 operaciones; los valores que cruzan de una a otra van en memoria.
- **Salida temprana.** En una cadena de al menos ocho `if` cuya condición, una vez falsa, no puede volver a ser cierta, la primera que falla salta al final de la cadena. Los valores que comparten posición tienen la misma representación; si cambia, la cadena se corta ahí.
- **Compilación cuando compensa**: cuando las evaluaciones por las instrucciones pasan de 2^17, medido en frío.
- **Lotes.** El módulo evalúa hasta 256 puntos por llamada; cuanto mayor es el programa, menor es el lote.
- **Plazo.** Se comprueba entre las fases de la compilación y, al bajar el programa y generar el código, por trozos. Al ejecutar se comprueba antes y después de los lotes que suman al menos 4096 unidades de trabajo, de modo que los lotes pequeños no consultan el reloj uno a uno.

## Funciones larguísimas (2026-12-28)

- **El código se compila una vez.** El hilo principal pasa a los demás el `WebAssembly.Module` de cada función de al menos 4096 instrucciones (como mucho 8 por documento) y no reparte mientras compila. JavaScriptCore comparte así el código máquina: con una copia por hilo no cabe en la caché. `enigma` de la arena pasa de 171 a 42 s con los mismos cuatro carriles.
- **Cuatro puntos intercalados** en los programas sin ramas de 4096 a 524 288 valores. Una cadena larga de operaciones dependientes está limitada por latencia, y el procesador no puede solapar solo un punto con el siguiente. Con el código compartido, `enigma` tarda 70 s con un carril, 48 con dos y 42 con cuatro; con seis u ocho el código pasa del límite de tamaño y vuelve a uno. Si no cabe, se compila de uno en uno.
- **`sin`, `cos`, `ln` y `log` recuerdan** sus últimos resultados en 256 entradas por operación, comparando los bits del argumento: las órbitas que convergen repiten casi todos.
- Descartado: SIMD, que exige un segundo generador de código, y dividir por una constante con multiplicación y desplazamiento, sin mejora medible.

Medido con el binario compilado en un Apple M4 con carga de 10 a 14: son cifras orientativas.

## Límites

- 2^21 instrucciones, 2^20 valores intermedios, 4 MiB de código por función y 12 MiB por módulo, y 16 cadenas de salida temprana.
- Una evaluación compilada carga menos trabajo que una interpretada: una unidad por cada 32 operaciones, porque cuesta mucho menos tiempo. El plazo de la página sigue siendo el límite real.

## Consecuencias

- Un fallo del generador cambiaría colores sin avisar: un test compara la versión compilada con la interpretada, bit a bit, en miles de funciones generadas al azar.
- **Varios workers (#32).** El `WebAssembly.Module` y sus datos (`CalculatorKernel`) se pueden enviar a un worker; cada instancia tiene su memoria y no hay estado global. El reparto está en el ADR 0005, y los plazos de estas páginas, en el ADR 0010.
