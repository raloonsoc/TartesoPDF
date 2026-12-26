import { ArenaReportError } from './report.ts';

type ColumnAlignment = 'left' | 'right';

const COLUMN_SEPARATOR = '  ';
const COMBINING_MARKS = /\p{M}/gu;

function displayWidth(text: string): number {
  return Array.from(text.normalize('NFC').replace(COMBINING_MARKS, '')).length;
}

function alignCell(cell: string, width: number, alignment: ColumnAlignment): string {
  const padding = Math.max(0, width - displayWidth(cell));
  const spaces = ' '.repeat(padding);
  return alignment === 'right' ? `${spaces}${cell}` : `${cell}${spaces}`;
}

export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  alignments: readonly ColumnAlignment[],
): string {
  if (headers.length !== alignments.length) {
    throw new ArenaReportError('la tabla necesita una alineación por columna');
  }
  for (const [rowIndex, row] of rows.entries()) {
    if (row.length !== headers.length) {
      throw new ArenaReportError(
        `la fila ${rowIndex + 1} de la tabla tiene ${row.length} columnas y se esperaban ${headers.length}`,
      );
    }
  }
  const widths = headers.map((header, column) => {
    let width = displayWidth(header);
    for (const row of rows) {
      width = Math.max(width, displayWidth(row[column] ?? ''));
    }
    return width;
  });
  const lines = [headers, ...rows].map((row) =>
    row
      .map((cell, column) => alignCell(cell, widths[column] ?? 0, alignments[column] ?? 'left'))
      .join(COLUMN_SEPARATOR)
      .trimEnd(),
  );
  return lines.join('\n');
}
