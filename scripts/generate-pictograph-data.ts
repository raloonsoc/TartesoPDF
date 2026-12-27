import { readFileSync, writeFileSync } from 'node:fs';

const FACES: ReadonlyMap<string, string> = new Map([
  ['Webdings', 'WEBDINGS'],
  ['Wingdings', 'WINGDINGS'],
  ['Wingdings 2', 'WINGDINGS_2'],
  ['Wingdings 3', 'WINGDINGS_3'],
]);
const FIRST_CODE = 0x20;
const CODE_LIMIT = 0x100;
const NO_EQUIVALENT = '0';

const [source, output] = process.argv.slice(2);
if (source === undefined || output === undefined) {
  throw new Error('Uso: bun scripts/generate-pictograph-data.ts <dingbats.csv> <salida.ts>');
}

const rows = readFileSync(source, 'utf8')
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(','));

const tables = [...FACES].map(([face, constant]) => {
  const targets = new Array<string>(CODE_LIMIT - FIRST_CODE).fill(NO_EQUIVALENT);
  for (const [typeface, code, , codePoint] of rows) {
    if (typeface !== face) continue;
    const index = Number(code) - FIRST_CODE;
    if (index < 0 || index >= targets.length) throw new Error(`${face}: código ${code} fuera de rango`);
    targets[index] = Number(codePoint).toString(16);
  }
  return `export const ${constant} =\n  '${targets.join(' ')}';\n`;
});

writeFileSync(output, tables.join('\n'));
