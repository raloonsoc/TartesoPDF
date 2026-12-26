import { ImageError } from './image-error.ts';
import { buildHuffmanTable } from './jpeg-huffman.ts';
import {
  MAX_IMAGE_COMPONENTS,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  MAX_JPEG_SEGMENTS,
} from './image-limits.ts';
import type {
  JpegComponent,
  JpegFrame,
  JpegScan,
  JpegScanComponent,
  JpegTables,
} from './jpeg-types.ts';

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DRI = 0xdd;
const APP14 = 0xee;
const DHT = 0xc4;
const SOF0 = 0xc0;
const SOF1 = 0xc1;
const SOF2 = 0xc2;
const SOF_SUPPORTED = new Set([SOF0, SOF1, SOF2]);
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const MARKER_PREFIX = 0xff;
const MIN_SAMPLING = 1;
const MAX_SAMPLING = 4;
const MAX_TABLE_ID = 3;
const MAX_QUANT_TABLE_ID = 3;
const MAX_PRECISION = 8;
const MAX_APPROXIMATION = 13;
const BLOCK_SIZE = 8;
const BLOCK_AREA = 64;
const ADOBE_PAYLOAD_LENGTH = 12;

export type ParsedJpegHeader = {
  readonly frame: JpegFrame;
  readonly tables: JpegTables;
  readonly firstScan: JpegScan;
  readonly sosMarkerOffset: number;
};

export function readJpegMarker(
  data: Uint8Array,
  position: number,
): { readonly marker: number; readonly start: number; readonly after: number } {
  let cursor = position;
  while (cursor < data.length && data[cursor] !== MARKER_PREFIX) cursor += 1;
  if (cursor >= data.length) throw new ImageError('Se esperaba un marcador JPEG');
  const start = cursor;
  while (cursor < data.length && data[cursor] === MARKER_PREFIX) cursor += 1;
  if (cursor >= data.length) throw new ImageError('El JPEG está truncado tras 0xFF');
  const marker = data[cursor] ?? 0;
  userMarkerCheck(marker);
  return { marker, start, after: cursor + 1 };
}

function userMarkerCheck(marker: number): void {
  if (marker === 0x00) throw new ImageError('Marcador JPEG inválido 0x00');
}

export function readJpegSegment(
  data: Uint8Array,
  afterMarker: number,
): { readonly payload: Uint8Array; readonly next: number } {
  if (afterMarker + 2 > data.length) throw new ImageError('Segmento JPEG truncado');
  const length = ((data[afterMarker] ?? 0) << 8) | (data[afterMarker + 1] ?? 0);
  if (length < 2) throw new ImageError('Longitud de segmento JPEG inválida');
  const next = afterMarker + length;
  if (next > data.length) throw new ImageError('Segmento JPEG truncado');
  return { payload: data.subarray(afterMarker + 2, next), next };
}

export function parseJpegHeader(data: Uint8Array): ParsedJpegHeader {
  if (data.length < 2 || data[0] !== MARKER_PREFIX || data[1] !== SOI) {
    throw new ImageError('El stream no empieza con SOI de JPEG');
  }
  const tables: JpegTables = {
    quantization: [undefined, undefined, undefined, undefined],
    dc: [undefined, undefined, undefined, undefined],
    ac: [undefined, undefined, undefined, undefined],
    restartInterval: 0,
  };
  let frame: JpegFrame | undefined;
  let adobeTransform: number | undefined;
  let position = 2;
  let segments = 0;
  for (;;) {
    segments += 1;
    if (segments > MAX_JPEG_SEGMENTS) throw new ImageError('Demasiados segmentos en el JPEG');
    const { marker, start, after } = readJpegMarker(data, position);
    if (marker === EOI) throw new ImageError('El JPEG termina antes de encontrar un scan');
    if (marker === SOI) throw new ImageError('SOI duplicado en el JPEG');
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      position = after;
      continue;
    }
    const { payload, next } = readJpegSegment(data, after);
    if (SOF_MARKERS.has(marker)) {
      if (!SOF_SUPPORTED.has(marker)) {
        throw new ImageError(`Tipo de JPEG no admitido: SOF 0x${marker.toString(16)}`);
      }
      if (frame !== undefined) throw new ImageError('El JPEG tiene más de un frame');
      frame = parseFrame(payload, marker === SOF2);
      if (adobeTransform !== undefined) frame.adobeTransform = adobeTransform;
      position = next;
      continue;
    }
    switch (marker) {
      case DQT:
        parseQuantizationTables(payload, tables);
        break;
      case DHT:
        parseHuffmanTables(payload, tables);
        break;
      case DRI:
        if (payload.length < 2) throw new ImageError('Segmento DRI de JPEG inválido');
        tables.restartInterval = ((payload[0] ?? 0) << 8) | (payload[1] ?? 0);
        break;
      case APP14: {
        const transform = parseAdobeTransform(payload);
        if (transform !== undefined) {
          adobeTransform = transform;
          if (frame !== undefined) frame.adobeTransform = transform;
        }
        break;
      }
      case SOS: {
        if (frame === undefined) throw new ImageError('Scan JPEG antes del frame');
        const scan = parseScanHeader(payload, frame, next);
        return { frame, tables, firstScan: scan, sosMarkerOffset: start };
      }
      default:
        break;
    }
    position = next;
  }
}

function parseFrame(payload: Uint8Array, progressive: boolean): JpegFrame {
  if (payload.length < 6) throw new ImageError('Segmento SOF de JPEG inválido');
  const precision = payload[0] ?? 0;
  if (precision !== MAX_PRECISION) {
    throw new ImageError(`Precisión JPEG no admitida: ${precision} bits`);
  }
  const height = ((payload[1] ?? 0) << 8) | (payload[2] ?? 0);
  const width = ((payload[3] ?? 0) << 8) | (payload[4] ?? 0);
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new ImageError(`Dimensiones JPEG fuera de los límites: ${width} × ${height}`);
  }
  const count = payload[5] ?? 0;
  if (count < 1 || count > MAX_IMAGE_COMPONENTS || count === 2) {
    throw new ImageError(`Número de componentes JPEG no admitido: ${count}`);
  }
  if (payload.length < 6 + count * 3) throw new ImageError('Segmento SOF de JPEG truncado');
  const ids = new Set<number>();
  const rawComponents: { id: number; h: number; v: number; tq: number }[] = [];
  let maxH = 1;
  let maxV = 1;
  for (let index = 0; index < count; index++) {
    const offset = 6 + index * 3;
    const id = payload[offset] ?? 0;
    const sampling = payload[offset + 1] ?? 0;
    const h = sampling >> 4;
    const v = sampling & 15;
    const tq = payload[offset + 2] ?? 0;
    if (ids.has(id)) throw new ImageError('Identificador de componente JPEG duplicado');
    ids.add(id);
    if (h < MIN_SAMPLING || h > MAX_SAMPLING || v < MIN_SAMPLING || v > MAX_SAMPLING) {
      throw new ImageError('Factores de muestreo JPEG inválidos');
    }
    if (tq > MAX_QUANT_TABLE_ID) throw new ImageError('Tabla de cuantización JPEG inválida');
    if (h > maxH) maxH = h;
    if (v > maxV) maxV = v;
    rawComponents.push({ id, h, v, tq });
  }
  const mcuCols = Math.ceil(width / (BLOCK_SIZE * maxH));
  const mcuRows = Math.ceil(height / (BLOCK_SIZE * maxV));
  const components: JpegComponent[] = [];
  for (const raw of rawComponents) {
    const sampleWidth = Math.ceil((width * raw.h) / maxH);
    const sampleHeight = Math.ceil((height * raw.v) / maxV);
    const blocksWide = Math.ceil(sampleWidth / BLOCK_SIZE);
    const blocksHigh = Math.ceil(sampleHeight / BLOCK_SIZE);
    const paddedBlocksWide = mcuCols * raw.h;
    const paddedBlocksHigh = mcuRows * raw.v;
    components.push({
      id: raw.id,
      h: raw.h,
      v: raw.v,
      quantizationId: raw.tq,
      sampleWidth,
      sampleHeight,
      blocksWide,
      blocksHigh,
      paddedBlocksWide,
      paddedBlocksHigh,
    });
  }
  return {
    progressive,
    width,
    height,
    precision,
    maxH,
    maxV,
    mcuCols,
    mcuRows,
    components,
    adobeTransform: undefined,
  };
}

export function applyJpegSegment(
  marker: number,
  payload: Uint8Array,
  tables: JpegTables,
): number | undefined {
  switch (marker) {
    case DQT:
      parseQuantizationTables(payload, tables);
      return undefined;
    case DHT:
      parseHuffmanTables(payload, tables);
      return undefined;
    case DRI:
      if (payload.length < 2) throw new ImageError('Segmento DRI de JPEG inválido');
      tables.restartInterval = ((payload[0] ?? 0) << 8) | (payload[1] ?? 0);
      return undefined;
    case APP14:
      return parseAdobeTransform(payload);
    default:
      return undefined;
  }
}

export function parseJpegScan(payload: Uint8Array, frame: JpegFrame, dataStart: number): JpegScan {
  return parseScanHeader(payload, frame, dataStart);
}

function parseQuantizationTables(payload: Uint8Array, tables: JpegTables): void {
  let position = 0;
  while (position < payload.length) {
    const header = payload[position] ?? 0;
    const precision = header >> 4;
    const id = header & 15;
    position += 1;
    if (id > MAX_QUANT_TABLE_ID || (precision !== 0 && precision !== 1)) {
      throw new ImageError('Tabla de cuantización JPEG inválida');
    }
    const size = precision === 0 ? BLOCK_AREA : BLOCK_AREA * 2;
    if (position + size > payload.length) throw new ImageError('Tabla DQT de JPEG truncada');
    const values = new Uint16Array(BLOCK_AREA);
    for (let index = 0; index < BLOCK_AREA; index++) {
      if (precision === 0) {
        values[ZIGZAG_TO_NATURAL[index] ?? 0] = payload[position + index] ?? 0;
      } else {
        const high = payload[position + index * 2] ?? 0;
        const low = payload[position + index * 2 + 1] ?? 0;
        values[ZIGZAG_TO_NATURAL[index] ?? 0] = (high << 8) | low;
      }
    }
    position += size;
    tables.quantization[id] = values;
  }
}

function parseHuffmanTables(payload: Uint8Array, tables: JpegTables): void {
  let position = 0;
  while (position < payload.length) {
    if (position + 17 > payload.length) throw new ImageError('Tabla DHT de JPEG truncada');
    const header = payload[position] ?? 0;
    const tableClass = header >> 4;
    const id = header & 15;
    position += 1;
    if ((tableClass !== 0 && tableClass !== 1) || id > MAX_TABLE_ID) {
      throw new ImageError('Cabecera de tabla Huffman JPEG inválida');
    }
    const counts = new Uint8Array(17);
    let total = 0;
    for (let length = 1; length <= 16; length++) {
      const count = payload[position + length - 1] ?? 0;
      counts[length] = count;
      total += count;
    }
    position += 16;
    if (total > 256 || position + total > payload.length) {
      throw new ImageError('Tabla DHT de JPEG inválida');
    }
    const symbols = payload.slice(position, position + total);
    position += total;
    const table = buildHuffmanTable(counts, symbols);
    if (tableClass === 0) tables.dc[id] = table;
    else tables.ac[id] = table;
  }
}

function parseAdobeTransform(payload: Uint8Array): number | undefined {
  if (payload.length < ADOBE_PAYLOAD_LENGTH) return undefined;
  if (
    payload[0] !== 0x41 ||
    payload[1] !== 0x64 ||
    payload[2] !== 0x6f ||
    payload[3] !== 0x62 ||
    payload[4] !== 0x65
  ) {
    return undefined;
  }
  return payload[11] ?? 0;
}

function parseScanHeader(payload: Uint8Array, frame: JpegFrame, dataStart: number): JpegScan {
  if (payload.length < 4) throw new ImageError('Segmento SOS de JPEG inválido');
  const count = payload[0] ?? 0;
  if (count < 1 || count > frame.components.length) {
    throw new ImageError('Número de componentes del scan JPEG inválido');
  }
  if (payload.length < 1 + count * 2 + 3) throw new ImageError('Segmento SOS de JPEG truncado');
  const seen = new Set<number>();
  const components: JpegScanComponent[] = [];
  for (let index = 0; index < count; index++) {
    const offset = 1 + index * 2;
    const id = payload[offset] ?? 0;
    const selector = payload[offset + 1] ?? 0;
    const componentIndex = frame.components.findIndex((component) => component.id === id);
    if (componentIndex < 0 || seen.has(componentIndex)) {
      throw new ImageError('Componente de scan JPEG inexistente o duplicado');
    }
    seen.add(componentIndex);
    const dcTable = selector >> 4;
    const acTable = selector & 15;
    if (dcTable > MAX_TABLE_ID || acTable > MAX_TABLE_ID) {
      throw new ImageError('Selector de tabla Huffman JPEG inválido');
    }
    components.push({ componentIndex, dcTable, acTable });
  }
  const tail = 1 + count * 2;
  const spectralStart = payload[tail] ?? 0;
  const spectralEnd = payload[tail + 1] ?? 0;
  const approximation = payload[tail + 2] ?? 0;
  const approximationHigh = approximation >> 4;
  const approximationLow = approximation & 15;
  validateScanParameters(
    frame,
    components,
    spectralStart,
    spectralEnd,
    approximationHigh,
    approximationLow,
  );
  return {
    components,
    spectralStart,
    spectralEnd,
    approximationHigh,
    approximationLow,
    dataStart,
  };
}

function validateScanParameters(
  frame: JpegFrame,
  components: readonly JpegScanComponent[],
  spectralStart: number,
  spectralEnd: number,
  approximationHigh: number,
  approximationLow: number,
): void {
  if (spectralStart > spectralEnd || spectralEnd > 63) {
    throw new ImageError('Banda espectral de JPEG inválida');
  }
  if (approximationHigh > MAX_APPROXIMATION || approximationLow > MAX_APPROXIMATION) {
    throw new ImageError('Aproximación progresiva de JPEG inválida');
  }
  if (!frame.progressive) {
    if (
      spectralStart !== 0 ||
      spectralEnd !== 63 ||
      approximationHigh !== 0 ||
      approximationLow !== 0
    ) {
      throw new ImageError('Scan secuencial JPEG inválido');
    }
    return;
  }
  if (spectralStart === 0 && spectralEnd !== 0) {
    throw new ImageError('Scan DC progresivo con banda espectral inválida');
  }
  if (spectralStart > 0 && components.length !== 1) {
    throw new ImageError('Scan AC progresivo con varios componentes');
  }
  if (approximationHigh > 0 && approximationLow !== approximationHigh - 1) {
    throw new ImageError('Aproximación progresiva JPEG no consecutiva');
  }
}

const ZIGZAG_TO_NATURAL = Uint8Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);
