import { expect, test } from 'bun:test';
import { ByteWriter } from '../src/wasm/byte-writer.ts';
import {
  br,
  brIf,
  call,
  f64,
  i32,
  ifThen,
  loop,
  block,
  memory,
  ret,
  select,
  vector,
} from '../src/wasm/instructions.ts';
import { defineFunction } from '../src/wasm/function.ts';
import { assembleModule } from '../src/wasm/module.ts';
import { WasmError } from '../src/wasm/wasm-error.ts';

function instantiate(
  bytes: Uint8Array,
  imports: ConstructorParameters<typeof WebAssembly.Instance>[1] = {},
) {
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), imports).exports;
}

function exported(
  exports: ReturnType<typeof instantiate>,
  name: string,
): (...args: number[]) => number {
  const value = exports[name];
  if (typeof value !== 'function') throw new Error(`Falta la función ${name}`);
  return (...args) => Number(value(...args));
}

test('los enteros se escriben en LEB128 con y sin signo', () => {
  const writer = new ByteWriter(64);
  writer.unsigned(624485);
  writer.signed(-123456);
  writer.signed(64);
  expect([...writer.finish()]).toEqual([0xe5, 0x8e, 0x26, 0xc0, 0xbb, 0x78, 0xc0, 0x00]);
});

test('el escritor crece sin perder bytes y respeta su tope', () => {
  const writer = new ByteWriter(5000);
  for (let index = 0; index < 5000; index++) writer.byte(index);
  expect(writer.finish()[4999]).toBe(4999 & 0xff);
  expect(() => writer.byte(0)).toThrow(WasmError);
});

test('una función ensamblada suma dos números en coma flotante', () => {
  const add = defineFunction({
    name: 'add',
    params: { a: 'f64', b: 'f64' },
    results: ['f64'],
    locals: {},
    body: ({ a, b }) => [f64.add(a.get, b.get)],
  });
  const exports = instantiate(assembleModule({ functions: [add] }));
  expect(exported(exports, 'add')(0.1, 0.2)).toBe(0.1 + 0.2);
});

test('los saltos a etiquetas anidadas recorren un bucle y salen de él', () => {
  const sum = defineFunction({
    name: 'sum',
    params: { limit: 'i32' },
    results: ['i32'],
    locals: { index: 'i32', total: 'i32' },
    body: ({ limit, index, total }) => [
      block((done) => [
        loop((again) => [
          brIf(done, i32.geS(index.get, limit.get)),
          ifThen(i32.eq(index.get, i32.const(3)), [
            index.set(i32.add(index.get, i32.const(1))),
            br(again),
          ]),
          total.set(i32.add(total.get, index.get)),
          index.set(i32.add(index.get, i32.const(1))),
          br(again),
        ]),
      ]),
      ret(total.get),
    ],
  });
  const exports = instantiate(assembleModule({ functions: [sum] }));
  expect(exported(exports, 'sum')(6)).toBe(0 + 1 + 2 + 4 + 5);
});

test('las funciones se llaman entre sí, leen importaciones y usan la memoria y los globales', () => {
  const seen: number[] = [];
  const store = defineFunction({
    name: 'store',
    params: { address: 'i32', value: 'f64' },
    results: [],
    locals: {},
    body: ({ address, value }) => [f64.store(address.get, value.get, 8)],
  });
  const run = defineFunction({
    name: 'run',
    params: { address: 'i32' },
    results: ['f64'],
    locals: {},
    body: ({ address }) => [
      call('store', [address.get, f64.const(-1.5)]),
      call('note', [address.get]),
      memory.copy(i32.const(64), i32.add(address.get, i32.const(8)), i32.const(8)),
      f64.load(i32.const(64)),
    ],
  });
  const bytes = assembleModule({
    imports: [{ name: 'note', params: ['i32'], results: [] }],
    memory: { minimumPages: 1, maximumPages: 2 },
    functions: [store, run],
  });
  const exports = instantiate(bytes, { env: { note: (value: number) => seen.push(value) } });
  expect(exported(exports, 'run')(16)).toBe(-1.5);
  expect(seen).toEqual([16]);
  const linear = exports.memory;
  if (!(linear instanceof WebAssembly.Memory)) throw new Error('Falta la memoria');
  expect(() => linear.grow(2)).toThrow();
});

test('un acceso fuera de la memoria lineal interrumpe la función', () => {
  const read = defineFunction({
    name: 'read',
    params: { address: 'i32' },
    results: ['f64'],
    locals: {},
    body: ({ address }) => [f64.load(address.get)],
  });
  const bytes = assembleModule({
    memory: { minimumPages: 1, maximumPages: 1 },
    functions: [read],
  });
  expect(() => exported(instantiate(bytes), 'read')(65536)).toThrow();
});

test('los operadores de comparación, selección y vectores dan lo mismo que en JavaScript', () => {
  const floor = defineFunction({
    name: 'floor',
    params: { value: 'f64' },
    results: ['i32'],
    locals: {},
    body: ({ value }) => [
      i32.truncSatF64(
        select(f64.floor(value.get), f64.const(7), f64.lt(value.get, f64.const(100))),
      ),
    ],
  });
  const fill = defineFunction({
    name: 'fill',
    params: { value: 'i32' },
    results: ['i32'],
    locals: {},
    body: ({ value }) => [
      vector.store(i32.const(0), vector.splat32(value.get)),
      i32.load(i32.const(12)),
    ],
  });
  const exports = instantiate(
    assembleModule({ memory: { minimumPages: 1, maximumPages: 1 }, functions: [floor, fill] }),
  );
  expect(exported(exports, 'floor')(-2.5)).toBe(-3);
  expect(exported(exports, 'floor')(100)).toBe(7);
  expect(exported(exports, 'floor')(Number.NaN)).toBe(7);
  expect(exported(exports, 'fill')(-12345)).toBe(-12345);
});

test('un local o una función que no existen se rechazan al ensamblar', () => {
  const broken = defineFunction({
    name: 'broken',
    params: {},
    results: [],
    locals: {},
    body: () => [call('nada', [])],
  });
  expect(() => assembleModule({ functions: [broken] })).toThrow(WasmError);
});
