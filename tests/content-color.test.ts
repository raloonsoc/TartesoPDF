import { expect, test } from 'bun:test';
import { interpretContent } from './content-fixtures.ts';
import { buildProfile } from './icc-builder.ts';

function fillColor(contents: string): { red: number; green: number; blue: number } | undefined {
  const { recording, report } = interpretContent({ contents: `${contents} 0 0 10 10 re f` });
  expect(report.problemCount).toBe(0);
  return recording.fills[0]?.color;
}

test.each([
  { operators: '0 g', color: { red: 0, green: 0, blue: 0 } },
  { operators: '0.5 g', color: { red: 128, green: 128, blue: 128 } },
  { operators: '1 g', color: { red: 255, green: 255, blue: 255 } },
  { operators: '2 g', color: { red: 255, green: 255, blue: 255 } },
  { operators: '-1 g', color: { red: 0, green: 0, blue: 0 } },
  { operators: '1 0 0 rg', color: { red: 255, green: 0, blue: 0 } },
  { operators: '0.2 0.4 0.6 rg', color: { red: 51, green: 102, blue: 153 } },
  { operators: '2 -1 0.5 rg', color: { red: 255, green: 0, blue: 128 } },
  { operators: '0 1 1 0 k', color: { red: 255, green: 0, blue: 0 } },
  { operators: '0 0 0 1 k', color: { red: 0, green: 0, blue: 0 } },
  { operators: '0 0 0 0 k', color: { red: 255, green: 255, blue: 255 } },
  { operators: '0.5 0 0 0.5 k', color: { red: 0, green: 128, blue: 128 } },
  { operators: '0.2 0.3 0.4 0.1 k', color: { red: 179, green: 153, blue: 128 } },
  { operators: '0.5 -2 3 4 k', color: { red: 0, green: 0, blue: 0 } },
])('el color de relleno "$operators" se convierte al esperado', ({ operators, color }) => {
  expect(fillColor(operators)).toEqual(color);
});

test('G, RG y K cambian el color del trazo sin tocar el del relleno', () => {
  const { recording, report } = interpretContent({
    contents: '1 0 0 rg 0 0 1 RG 0 0 10 10 re B',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
  expect(recording.strokes[0]?.color).toEqual({ red: 0, green: 0, blue: 255 });
});

test('G, RG y K convierten los mismos espacios que g, rg y k', () => {
  const gray = interpretContent({ contents: '0.5 G 0 0 m 1 0 l S' });
  const rgb = interpretContent({ contents: '0 1 0 RG 0 0 m 1 0 l S' });
  const cmyk = interpretContent({ contents: '1 0 0 0 K 0 0 m 1 0 l S' });

  expect(gray.recording.strokes[0]?.color).toEqual({ red: 128, green: 128, blue: 128 });
  expect(rgb.recording.strokes[0]?.color).toEqual({ red: 0, green: 255, blue: 0 });
  expect(cmyk.recording.strokes[0]?.color).toEqual({ red: 0, green: 255, blue: 255 });
});

test.each([
  { operators: '/DeviceGray cs 0.25 sc', color: { red: 64, green: 64, blue: 64 } },
  { operators: '/DeviceGray cs 0.25 scn', color: { red: 64, green: 64, blue: 64 } },
  { operators: '/DeviceRGB cs 1 0 0 sc', color: { red: 255, green: 0, blue: 0 } },
  { operators: '/DeviceRGB cs 0 1 0 scn', color: { red: 0, green: 255, blue: 0 } },
  { operators: '/DeviceCMYK cs 0 1 1 0 sc', color: { red: 255, green: 0, blue: 0 } },
  { operators: '/DeviceCMYK cs 0 0 0 1 scn', color: { red: 0, green: 0, blue: 0 } },
])('cs y sc usan el espacio $operators', ({ operators, color }) => {
  expect(fillColor(operators)).toEqual(color);
});

test('CS y SC o SCN cambian el color del trazo', () => {
  const sc = interpretContent({
    contents: '/DeviceRGB CS 0 0 1 SC 0 0 m 1 0 l S',
  });
  const scn = interpretContent({
    contents: '/DeviceCMYK CS 0 1 1 0 SCN 0 0 m 1 0 l S',
  });

  expect(sc.report.problemCount).toBe(0);
  expect(sc.recording.strokes[0]?.color).toEqual({ red: 0, green: 0, blue: 255 });
  expect(scn.report.problemCount).toBe(0);
  expect(scn.recording.strokes[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
});

test('cs establece el color inicial del espacio', () => {
  expect(fillColor('1 0 0 rg /DeviceRGB cs')).toEqual({ red: 0, green: 0, blue: 0 });
  expect(fillColor('1 0 0 rg /DeviceGray cs')).toEqual({ red: 0, green: 0, blue: 0 });
  expect(fillColor('0 0 0 0 k /DeviceCMYK cs')).toEqual({ red: 0, green: 0, blue: 0 });
});

test('sc toma los últimos componentes si sobran operandos', () => {
  expect(fillColor('/DeviceRGB cs 9 1 0 0 sc')).toEqual({ red: 255, green: 0, blue: 0 });
});

test('sc anota un problema si el número de componentes no coincide', () => {
  const { recording, report } = interpretContent({
    contents: '/DeviceRGB cs 1 0 sc 0 0 10 10 re f',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills[0]?.color).toEqual({ red: 0, green: 0, blue: 0 });
});

test('resuelve espacios de color con nombre y sus formas CalGray, CalRGB e ICCBased', () => {
  const unused = buildProfile({ space: 'none', tags: [] });
  const { recording, report } = interpretContent({
    contents:
      '/MiGray cs 0.25 sc 0 0 10 10 re f ' +
      '/MiRGB cs 1 0 0 sc 0 0 10 10 re f ' +
      '/MiCMYK cs 0 1 1 0 sc 0 0 10 10 re f ' +
      '/IccGray cs 1 sc 0 0 10 10 re f ' +
      '/IccRgb cs 0 0 1 sc 0 0 10 10 re f ' +
      '/IccCmyk cs 0 0 0 1 sc 0 0 10 10 re f ' +
      '/Alias cs 0 1 0 sc 0 0 10 10 re f ' +
      '/ArrDevice cs 1 1 0 sc 0 0 10 10 re f',
    resources: '<< /ColorSpace 10 0 R >>',
    extraObjects: [
      [
        10,
        '<< /MiGray [/CalGray << /WhitePoint [0.9505 1 1.089] >>] ' +
          '/MiRGB [/CalRGB << /WhitePoint [0.9505 1 1.089] /Matrix ' +
          '[0.4124 0.2126 0.0193 0.3576 0.7152 0.1192 0.1805 0.0722 0.9505] >>] ' +
          '/MiCMYK [/ICCBased 11 0 R] ' +
          '/IccGray [/ICCBased 12 0 R] ' +
          '/IccRgb [/ICCBased 13 0 R] ' +
          '/IccCmyk [/ICCBased 14 0 R] ' +
          '/Alias /DeviceRGB /ArrDevice [/DeviceRGB] >>',
      ],
      [11, { dictionary: '/N 4', data: unused }],
      [12, { dictionary: '/N 1', data: unused }],
      [13, { dictionary: '/N 3', data: unused }],
      [14, { dictionary: '/N 4', data: unused }],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills.map((fill) => fill.color)).toEqual([
    { red: 137, green: 137, blue: 137 },
    { red: 255, green: 0, blue: 0 },
    { red: 255, green: 0, blue: 0 },
    { red: 255, green: 255, blue: 255 },
    { red: 0, green: 0, blue: 255 },
    { red: 0, green: 0, blue: 0 },
    { red: 0, green: 255, blue: 0 },
    { red: 255, green: 255, blue: 0 },
  ]);
});

test('un espacio no admitido anota un problema y suprime la pintura hasta cambiar de espacio', () => {
  const { recording, report } = interpretContent({
    contents:
      '/Sep cs 0.5 sc 0 0 10 10 re f ' +
      '/Pat cs 0 0 10 10 re f ' +
      '/DeviceRGB cs 1 0 0 sc 0 0 10 10 re f',
    resources:
      '<< /ColorSpace << /Sep [/Separation /All /DeviceGray << >>] ' +
      '/Pat [/Pattern /DeviceRGB] >> >>',
  });

  expect(report.problemCount).toBe(2);
  expect(recording.fills).toHaveLength(1);
  expect(recording.fills[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
});

test('un espacio no admitido en el trazo no suprime el relleno', () => {
  const { recording, report } = interpretContent({
    contents: '/Sep CS 0 0 10 10 re B',
    resources: '<< /ColorSpace << /Sep [/Desconocido << >>] >> >>',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(1);
  expect(recording.strokes).toHaveLength(0);
});

test('un nombre de espacio de color inexistente suprime la pintura', () => {
  const { recording, report } = interpretContent({
    contents: '/NoExiste cs 0 0 10 10 re f',
    resources: '<< /ColorSpace << /Otro /DeviceRGB >> >>',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(0);
});
