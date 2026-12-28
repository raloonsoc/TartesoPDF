# 0009. Recorte en su sitio y pintado aplazado

- Estado: Aceptado
- Fecha: 2026-12-28

## Contexto

Hay páginas que estrechan el recorte miles de veces seguidas sin restaurarlo, a menudo con un relleno de toda la página entre uno y otro. Reservar una máscara por recorte agota la memoria, y repintar entero el interior en cada relleno no cabe en el plazo: casi todos esos píxeles vuelven a cubrirse antes de que nadie los vea.

## Decisión

- **La máscara propia se estrecha en su sitio.** Cada recorte dice si el estado es dueño de la máscara que devuelve. Una máscara compartida (tras un `q`, dentro de un grupo o guardada en la caché del último rectángulo) se copia antes de estrecharla.
- **La cobertura se combina siempre por producto**, con el mismo barrido que el relleno. De cada fila se guardan su extensión y hasta 4 tramos de cobertura completa, y las filas sin aristas en el tramo visible se resuelven sin barrerlas. Se probó además a resolver sin barrido las filas cuyas aristas las cruzan enteras sin solaparse, y no ganó tiempo: las curvas aplanadas dejan vértices en demasiadas filas.
- **El interior sólido se pinta al final.** Un relleno opaco, sin mezcla ni máscara, que cubre todo un recorte con máscara mezcla los bordes en el momento y deja apuntados los tramos sólidos. Un tramo solo se escribe cuando el siguiente relleno no lo cubre.
- **La superficie de una capa tiene un único punto de acceso, `Canvas`** (`render/canvas.ts`). Quien quiere leer o escribir píxeles la pide a `surface()`, que antes escribe lo pendiente; sin ella solo se conocen sus medidas. Las celdas de patrón y las máscaras suaves se entregan por una sola función que hace lo mismo.
- **La memoria se cobra por la vida de cada reserva** (`raster/clip-budget.ts`): se devuelve al descartar, sustituir o soltar la máscara, y la caché cuenta mientras la conserva. Entran la máscara, los metadatos de sus filas y los tramos del interior aplazado.
- **El trabajo se cobra por lotes de 65 536 unidades**, para que el plazo y el presupuesto puedan cortar a mitad. Un recorte interrumpido queda vacío.
- **Con franjas (ADR 0005), todos los hilos hacen las mismas cuentas.** La máscara se calcula entera y el trabajo se cobra por todas las filas; `paintsRow` solo evita escribir píxeles ajenos. Así ningún presupuesto depende del número de hilos.

## Límites

- **Un borde suavizado que se repite como recorte se va aclarando**, porque las coberturas se multiplican. Es lo mismo que hace un recorte encadenado sin ninguna de estas optimizaciones.
- **Dos umbrales se apartan del producto exacto.** Al estrechar una máscara, una cobertura de 1/1024 o menos cuenta como cero, y un borde que deja pasar 1 − 10⁻⁶ o más no la cambia.
- El interior aplazado solo sirve a rellenos opacos de color liso que cubren todo el recorte. Lo demás va por el camino general, después de escribir lo pendiente. Si sus tramos no caben en el presupuesto, el relleno se pinta en el momento.
- La máscara sigue dentro de los topes de memoria y de trabajo de los recortes; al agotarse, el recorte que no cabe queda vacío y se anota el problema.
- El tope de trabajo de los recortes es 2³⁵ unidades, como el de la página. El límite real es el presupuesto y el plazo de la página.
