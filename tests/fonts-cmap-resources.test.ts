import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { FontError } from '../src/fonts/font-error.ts';
import { listPredefinedCmapNames, loadPredefinedCmap } from '../src/fonts/cmap-resources.ts';

describe('Recurso binario de CMaps predefinidos', () => {
  test('contiene los 189 CMaps no obsoletos y no los de deprecated', () => {
    const names = listPredefinedCmapNames();
    expect(names).toHaveLength(189);
    expect(new Set(names).size).toBe(189);
    for (const expected of [
      'Identity-H',
      'Identity-V',
      '90ms-RKSJ-H',
      'UniJIS-UTF16-H',
      'UniCNS-UTF16-V',
      'UniGB-UTF32-H',
      'UniKS-UTF8-H',
      'HKscs-B5-H',
      'UniAKR-UTF16-H',
      'UniManga-UTF16-V',
    ]) {
      expect(names).toContain(expected);
    }
    expect(names).not.toContain('Hojo-H');
    expect(names).not.toContain('Adobe-Japan2-0');
    expect(names).not.toContain('UniHojo-UTF16-H');
  });

  test('carga los 189 CMaps predefinidos sin errores', () => {
    const names = listPredefinedCmapNames();
    expect(names).toHaveLength(189);
    for (const name of names) {
      const map = loadPredefinedCmap(name);
      expect(typeof map.wMode).toBe('boolean');
    }
  });

  test('la licencia de Adobe está incluida junto al recurso', () => {
    const license = readFileSync(
      new URL('../src/fonts/LICENSE-cmap-resources.md', import.meta.url),
      'utf8',
    );
    expect(license).toContain('Copyright 1990-2023 Adobe. All rights reserved.');
    expect(license).toContain('Redistribution and use in source and binary forms');
  });

  test('Identity-H, Identity-V y un CMap japonés resuelven códigos de 1 y 2 bytes', () => {
    const horizontal = loadPredefinedCmap('Identity-H');
    expect(horizontal.wMode).toBe(false);
    const out = { code: 0, length: 0 };
    const bytes = Uint8Array.of(0, 0x41);
    expect(horizontal.decode(bytes, 0, bytes.length, out)).toBe(true);
    expect(out).toEqual({ code: 0x41, length: 2 });
    expect(horizontal.cidFor(0x41, 2)).toBe(0x41);

    const vertical = loadPredefinedCmap('Identity-V');
    expect(vertical.wMode).toBe(true);
    expect(vertical.decode(bytes, 0, bytes.length, out)).toBe(true);
    expect(out).toEqual({ code: 0x41, length: 2 });
    expect(vertical.cidFor(0x41, 2)).toBe(0x41);

    const japanese = loadPredefinedCmap('90ms-RKSJ-H');
    const source = Uint8Array.of(0x41, 0x82, 0xa0);
    let offset = 0;
    const codes: {
      readonly code: number;
      readonly length: number;
      readonly cid: number | undefined;
    }[] = [];
    while (offset < source.length) {
      expect(japanese.decode(source, offset, source.length, out)).toBe(true);
      codes.push({
        code: out.code,
        length: out.length,
        cid: japanese.cidFor(out.code, out.length),
      });
      offset += out.length;
    }
    expect(codes).toEqual([
      { code: 0x41, length: 1, cid: 264 },
      { code: 0x82a0, length: 2, cid: 843 },
    ]);
  });

  test('un CMap UTF-16 reconoce codespace de cuatro bytes y usecmap vertical hereda el base', () => {
    const utf16 = loadPredefinedCmap('UniJIS-UTF16-H');
    const out = { code: 0, length: 0 };
    const surrogate = Uint8Array.of(0xd8, 0x3d, 0xde, 0x00);
    expect(utf16.decode(surrogate, 0, surrogate.length, out)).toBe(true);
    expect(out).toEqual({ code: 0xd83dde00, length: 4 });

    const base = loadPredefinedCmap('UniCNS-UTF16-H');
    const vertical = loadPredefinedCmap('UniCNS-UTF16-V');
    expect(base.wMode).toBe(false);
    expect(vertical.wMode).toBe(true);
    expect(base.cidFor(0x4e00, 2)).toBe(vertical.cidFor(0x4e00, 2));
    expect(vertical.cidFor(0x4e00, 2)).toBeDefined();
  });

  test('un CMap predefinido desconocido lanza FontError', () => {
    expect(() => loadPredefinedCmap('NoExiste')).toThrow(FontError);
  });
});
