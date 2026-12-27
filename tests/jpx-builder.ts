const MARKERS = {
  startOfTile: 0x90,
  startOfPacket: 0x91,
  endOfHeader: 0x92,
  startOfData: 0x93,
  end: 0xd9,
};

export function concatBytes(...chunks: readonly (Uint8Array | readonly number[])[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export function uint(value: number, length: number): number[] {
  return Array.from(
    { length },
    (_, index) => Math.floor(value / 256 ** (length - 1 - index)) % 256,
  );
}

export function box(type: string, ...content: readonly (Uint8Array | readonly number[])[]) {
  const body = concatBytes(...content);
  return concatBytes(
    uint(body.length + 8, 4),
    [...type].map((char) => char.charCodeAt(0)),
    body,
  );
}

export function jp2(codestream: Uint8Array, ...header: readonly Uint8Array[]): Uint8Array {
  return concatBytes(
    box('jP  ', [0x0d, 0x0a, 0x87, 0x0a]),
    box('jp2h', ...header),
    box('jp2c', codestream),
  );
}

export function enumeratedColor(space: number): Uint8Array {
  return box('colr', [1, 0, 0], uint(space, 4));
}

export function channelDefinitions(...entries: readonly (readonly number[])[]): Uint8Array {
  return box(
    'cdef',
    uint(entries.length, 2),
    ...entries.map((entry) => entry.flatMap((value) => uint(value, 2))),
  );
}

export function segment(marker: number, ...content: readonly (Uint8Array | readonly number[])[]) {
  const body = concatBytes(...content);
  return concatBytes([0xff, marker], uint(body.length + 2, 2), body);
}

function findMarker(data: Uint8Array, marker: number, from: number): number {
  for (let index = from; index + 1 < data.length; index++) {
    if (data[index] === 0xff && data[index + 1] === marker) return index;
  }
  return -1;
}

export function packHeaders(codestream: Uint8Array, place: 'main' | 'tile'): Uint8Array {
  const tile = findMarker(codestream, MARKERS.startOfTile, 0);
  const data = findMarker(codestream, MARKERS.startOfData, tile);
  const end = findMarker(codestream, MARKERS.end, data);
  const headers: Uint8Array[] = [];
  const bodies: Uint8Array[] = [];
  let position = data + 2;
  while (position < end) {
    const start = position + 6;
    const boundary = findMarker(codestream, MARKERS.endOfHeader, start) + 2;
    const next = findMarker(codestream, MARKERS.startOfPacket, boundary);
    const stop = next < 0 ? end : next;
    headers.push(codestream.subarray(start, boundary));
    bodies.push(codestream.subarray(position, start), codestream.subarray(boundary, stop));
    position = stop;
  }
  const packed = concatBytes(...headers);
  const body = concatBytes(...bodies);
  const main = place === 'main' ? segment(0x60, [0], uint(packed.length, 4), packed) : [];
  const own = place === 'tile' ? segment(0x61, [0], packed) : new Uint8Array();
  const tileHeader = codestream.subarray(tile, data);
  const length = tileHeader.length + own.length + 2 + body.length;
  return concatBytes(
    codestream.subarray(0, tile),
    main,
    tileHeader.subarray(0, 6),
    uint(length, 4),
    tileHeader.subarray(10),
    own,
    [0xff, MARKERS.startOfData],
    body,
    [0xff, MARKERS.end],
  );
}
