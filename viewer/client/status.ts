export function preparingStatus(pageIndex: number, pageCount: number): string {
  if (pageCount <= 0) return 'El documento no tiene páginas';
  const page = Math.min(pageCount, Math.max(1, pageIndex + 1));
  return `Preparando la página ${page} de ${pageCount}…`;
}

export function previewStatus(pageIndex: number, pageCount: number): string {
  return `Página ${pageIndex + 1} de ${pageCount} · vista previa`;
}

export function renderedStatus(
  pageIndex: number,
  pageCount: number,
  renderMs: number,
  partial: boolean,
  problemCount: number,
): string {
  const notes: string[] = [];
  if (partial) notes.push('dibujada en parte');
  if (problemCount > 0) notes.push(`${problemCount} avisos`);
  const suffix = notes.length > 0 ? ` · ${notes.join(' · ')}` : '';
  return `Página ${pageIndex + 1} de ${pageCount} · ${renderMs.toFixed(1).replace('.', ',')} ms${suffix}`;
}
