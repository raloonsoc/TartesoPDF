# Política de seguridad

## Versiones con soporte

TartesoPDF aún no ha llegado a la 1.0. Solo la última versión recibe arreglos de seguridad.

## Informar de una vulnerabilidad

Comunícala en privado con el [formulario de vulnerabilidades de GitHub](https://github.com/raloonsoc/TartesoPDF/security/advisories/new). No abras una issue ni un pull request públicos.

Incluye la versión afectada, tu sistema operativo, un PDF o los pasos que reproducen el problema y el impacto que esperas. No envíes documentos con datos personales.

## Alcance

Entra, si ocurre al abrir un PDF:

- Ejecutar código, o leer y escribir ficheros que no sean la entrada y la salida pedida.
- Acceder a la red.
- Caídas, bucles sin fin o uso de memoria sin límite.

No entra:

- Vulnerabilidades del propio Bun (comunícalas a su proyecto).
- Ataques que necesiten una máquina ya comprometida.
