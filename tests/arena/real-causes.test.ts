import { describe, expect, test } from 'bun:test';
import {
  CAUSES,
  RealCausesError,
  classifyMessage,
  classifyPage,
  classifyResults,
  parseAnnotations,
  parseDiagnostics,
  parseScore,
} from './real-causes.ts';

describe('classifyMessage', () => {
  test('reconoce Type 3 por el aviso de la fuente', () => {
    expect(classifyMessage('La fuente /desconocida es Type3 y no está admitida')).toBe('type3');
  });

  test.each([
    ['Espacio de color no admitido: /Separation', 'color-spaces-functions'],
    ['El espacio de color /Indexed todavía no se admite en imágenes', 'color-spaces-functions'],
    [
      'Espacio de color del sombreado no admitido: Espacio de color no admitido: /DeviceN',
      'color-spaces-functions',
    ],
    ['Función PDF de tipo 4 no admitida', 'color-spaces-functions'],
    ['Sombreado de tipo 7 no admitido', 'meshes'],
    ['Sombreado de tipo 5 no admitido', 'meshes'],
    ['filtro no admitido: /JPXDecode', 'filters'],
    ['Content stream roto: filtro no admitido: /ASCIIHexDecode', 'filters'],
    [
      'La fuente /Tahoma no tiene un programa de fuente incrustado (/FontFile2, /FontFile3 o /FontFile)',
      'non-embedded-fonts',
    ],
    [
      'La fuente /MS-Gothic no tiene un programa de fuente incrustado (/FontFile2 o /FontFile3)',
      'non-embedded-fonts',
    ],
    [
      'No se pudo leer el programa de la fuente /AAAAAN+MSAM10: Número real CFF inválido: ""',
      'damaged-fonts',
    ],
    [
      'No se pudo leer el glifo 13 de la fuente /4006E1ca6ArialUnicodeMS: El glifo 13 apunta fuera de la tabla glyf',
      'damaged-fonts',
    ],
    ['Las máscaras de imagen directas todavía no se admiten', 'direct-masks'],
    ['/Mask debe ser un stream de imagen con /ImageMask true', 'direct-masks'],
    ['/Mask: la máscara por rango de color no está admitida', 'direct-masks'],
    ['Función de transferencia /TR no admitida en la máscara suave de /GS0', 'soft-masks'],
    ['El número de componentes de /BC no coincide con el espacio de la máscara /Lum', 'soft-masks'],
    ['La imagen no tiene /ColorSpace', 'images'],
    ['Imagen /X4 inválida: Scan secuencial JPEG inválido', 'images'],
    ['Se esperaba un entero positivo en /Width', 'images'],
    ['El mosaico del patrón supera el límite de 1048576 píxeles', 'patterns'],
    ['Content stream roto: El stream Flate está truncado o dañado', 'content-stream'],
    ['Número inválido en el content stream', 'content-stream'],
    ['Operandos incorrectos para el operador TJ', 'content-stream'],
    ['Se esperaba un objeto dentro de un array del content stream', 'content-stream'],
    ['Subsección xref fuera del intervalo de números de objeto', 'document-structure'],
    ['Diccionario de cifrado inválido o perdido al reconstruir la xref', 'document-structure'],
    ['El árbol de páginas repite el objeto 3', 'document-structure'],
    [
      'El objeto indirecto no coincide con la entrada xref de 3 (byte 806807)',
      'document-structure',
    ],
    ['Se esperaba endobj o stream (byte 707)', 'document-structure'],
    [
      'No se pudo aplicar el recorte: Se agotó el presupuesto de trabajo de recortes de la página',
      'clipping',
    ],
  ] as const)('clasifica el aviso «%s» como %s', (message, cause) => {
    expect(classifyMessage(message)).toBe(cause);
  });

  test('un aviso desconocido no recibe una causa inventada', () => {
    expect(classifyMessage('Aviso que no estaba en el catálogo')).toBeUndefined();
  });

  test('la falta de filtro en el programa de una fuente cuenta como filtro', () => {
    expect(
      classifyMessage(
        'No se pudo leer el programa de la fuente /EX_CFF_AIG_Helvetica: filtro no admitido: /A85',
      ),
    ).toBe('filters');
  });
});

describe('classifyPage', () => {
  test('una página correcta no se clasifica como fallo', () => {
    expect(classifyPage('bien', [], undefined)).toBeUndefined();
  });

  test('sin avisos, una diferencia de anotaciones es la causa probable', () => {
    expect(classifyPage('mal', [], true)).toBe('annotations');
    expect(classifyPage('blanco', [], true)).toBe('annotations');
  });

  test('sin avisos ni diferencia de anotaciones queda sin causa diagnosticada', () => {
    expect(classifyPage('mal', [], false)).toBe('no-warning');
    expect(classifyPage('blanco', [], undefined)).toBe('no-warning');
  });

  test('con avisos manda el primer aviso conocido, aunque las anotaciones difieran', () => {
    expect(
      classifyPage(
        'mal',
        [
          'filtro no admitido: /JPXDecode',
          'El espacio de color /Indexed todavía no se admite en imágenes',
        ],
        true,
      ),
    ).toBe('filters');
    expect(
      classifyPage(
        'mal',
        [
          'El espacio de color /Indexed todavía no se admite en imágenes',
          'filtro no admitido: /JPXDecode',
        ],
        true,
      ),
    ).toBe('color-spaces-functions');
  });

  test('si ningún aviso es conocido la causa queda en otros', () => {
    expect(classifyPage('error', ['Aviso nuevo'], undefined)).toBe('other');
  });
});

describe('lectura validada de las salidas', () => {
  test('parseScore lee los pares clase y mensaje en orden', () => {
    const entries = parseScore({
      b: ['mal', 'aviso'],
      a: ['bien', ''],
    });
    expect(entries).toEqual([
      { name: 'b', pageClass: 'mal', message: 'aviso' },
      { name: 'a', pageClass: 'bien', message: '' },
    ]);
  });

  test.each([
    ['no es objeto', []],
    ['clase desconocida', { a: ['regular', ''] }],
    ['sin mensaje', { a: ['mal'] }],
    ['nombre vacío', { '': ['mal', ''] }],
  ])('parseScore rechaza una salida mal formada: %s', (_nombre, raw) => {
    expect(() => parseScore(raw)).toThrow(RealCausesError);
  });

  test('parseDiagnostics lee cuántos problemas y su lista', () => {
    const diagnostics = parseDiagnostics({
      a: ['mal', 2, ['uno', 'dos']],
    });
    expect(diagnostics.get('a')).toEqual({ problemCount: 2, problems: ['uno', 'dos'] });
  });

  test.each([
    ['no es objeto', []],
    ['sin lista de problemas', { a: ['mal', 1, 'uno'] }],
    ['problema no textual', { a: ['mal', 1, [3]] }],
    ['cuenta negativa', { a: ['mal', -1, []] }],
  ])('parseDiagnostics rechaza una salida mal formada: %s', (_nombre, raw) => {
    expect(() => parseDiagnostics(raw)).toThrow(RealCausesError);
  });

  test('parseDiagnostics nombra el formato [clase, número de problemas, lista]', () => {
    expect(() => parseDiagnostics({ a: ['mal', 1] })).toThrow(
      /\[clase, número de problemas, lista\]/,
    );
  });

  test('parseAnnotations lee la diferencia y sus medidas', () => {
    const annotations = parseAnnotations({
      a: { different: true, distinct: 0.02, ink: 0.8 },
    });
    expect(annotations.get('a')).toEqual({ different: true, distinct: 0.02, ink: 0.8 });
  });

  test.each([
    ['no es objeto', []],
    ['sin different', { a: { distinct: 0.02, ink: 0.8 } }],
    ['distinto no numérico', { a: { different: true, distinct: '0.02', ink: 0.8 } }],
    ['tinta no finita', { a: { different: true, distinct: 0.02, ink: Number.NaN } }],
  ])('parseAnnotations rechaza una salida mal formada: %s', (_nombre, raw) => {
    expect(() => parseAnnotations(raw)).toThrow(RealCausesError);
  });
});

describe('classifyResults', () => {
  const score = parseScore({
    ok: ['bien', ''],
    anot: ['mal', ''],
    limpio: ['blanco', ''],
    filtro: ['mal', 'filtro no admitido: /LZWDecode'],
    type3: ['blanco', 'La fuente /desconocida es Type3 y no está admitida'],
  });

  const diagnostics = parseDiagnostics({
    anot: ['mal', 0, []],
    limpio: ['blanco', 0, []],
    filtro: ['mal', 1, ['filtro no admitido: /LZWDecode']],
    type3: ['blanco', 1, ['La fuente /desconocida es Type3 y no está admitida']],
  });

  const annotations = parseAnnotations({
    anot: { different: true, distinct: 0.02, ink: 0.8 },
    limpio: { different: false, distinct: 0, ink: 0 },
  });

  test('cuenta las causas de los fallos y deja fuera las páginas correctas', () => {
    const result = classifyResults(score, diagnostics, annotations);
    expect(result.judged).toBe(5);
    expect(result.failed).toBe(4);
    expect(result.causes).toEqual([
      { id: 'annotations', label: 'Anotaciones no dibujadas', pages: 1 },
      { id: 'filters', label: 'Filtros de stream no admitidos', pages: 1 },
      { id: 'no-warning', label: 'Sin aviso ni anotación detectada', pages: 1 },
      { id: 'type3', label: 'Fuentes Type 3', pages: 1 },
    ]);
    expect(result.pages).toEqual({
      anot: { pageClass: 'mal', cause: 'annotations' },
      limpio: { pageClass: 'blanco', cause: 'no-warning' },
      filtro: { pageClass: 'mal', cause: 'filters' },
      type3: { pageClass: 'blanco', cause: 'type3' },
    });
  });

  test('exige diagnóstico para cada fallo', () => {
    const incomplete = parseDiagnostics({
      anot: ['mal', 0, []],
      limpio: ['blanco', 0, []],
      filtro: ['mal', 1, ['filtro no admitido: /LZWDecode']],
    });
    expect(() => classifyResults(score, incomplete, annotations)).toThrow(/type3/);
  });

  test('exige la comprobación de anotaciones cuando un fallo no tiene avisos', () => {
    const incomplete = parseAnnotations({
      limpio: { different: false, distinct: 0, ink: 0 },
    });
    expect(() => classifyResults(score, diagnostics, incomplete)).toThrow(/anot/);
  });

  test('todas las causas del catálogo tienen etiqueta en español', () => {
    for (const cause of CAUSES) {
      expect(cause.id.length).toBeGreaterThan(0);
      expect(cause.label.length).toBeGreaterThan(0);
    }
  });

  test('conserva una página llamada __proto__ al clasificar y serializar', () => {
    const protoScore = parseScore(JSON.parse('{"__proto__":["mal",""]}'));
    const protoDiagnostics = parseDiagnostics(JSON.parse('{"__proto__":["mal",0,[]]}'));
    const protoAnnotations = parseAnnotations(
      JSON.parse('{"__proto__":{"different":true,"distinct":0.01,"ink":0.9}}'),
    );
    const result = classifyResults(protoScore, protoDiagnostics, protoAnnotations);
    expect(Object.hasOwn(result.pages, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(result.pages, '__proto__')?.value).toEqual({
      pageClass: 'mal',
      cause: 'annotations',
    });
    expect(JSON.stringify(result)).toContain('"__proto__"');
    expect(result.causes).toEqual([
      { id: 'annotations', label: 'Anotaciones no dibujadas', pages: 1 },
    ]);
  });
});
