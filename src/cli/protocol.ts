type Size = readonly [width: number, height: number];

export type ArenaEvent =
  | { readonly paso: 'motor'; readonly nombre: string; readonly version: string }
  | { readonly paso: 'abrir'; readonly s: number; readonly paginas: number }
  | { readonly paso: 'abrir'; readonly error: string }
  | {
      readonly paso: 'pagina';
      readonly n: number;
      readonly s: number;
      readonly pt: Size;
      readonly px: Size;
    }
  | { readonly paso: 'pagina'; readonly n: number; readonly error: string };

export function serializeEvent(event: ArenaEvent): string {
  return `${JSON.stringify(event)}\n`;
}
