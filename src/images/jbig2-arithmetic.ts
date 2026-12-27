const QE = Uint16Array.from([
  0x5601, 0x3401, 0x1801, 0x0ac1, 0x0521, 0x0221, 0x5601, 0x5401, 0x4801, 0x3801, 0x3001, 0x2401,
  0x1c01, 0x1601, 0x5601, 0x5401, 0x5101, 0x4801, 0x3801, 0x3401, 0x3001, 0x2801, 0x2401, 0x2201,
  0x1c01, 0x1801, 0x1601, 0x1401, 0x1201, 0x1101, 0x0ac1, 0x09c1, 0x08a1, 0x0521, 0x0441, 0x02a1,
  0x0221, 0x0141, 0x0111, 0x0085, 0x0049, 0x0025, 0x0015, 0x0009, 0x0005, 0x0001, 0x5601,
]);

const NEXT_MPS = Uint8Array.from([
  1, 2, 3, 4, 5, 38, 7, 8, 9, 10, 11, 12, 13, 29, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 45, 46,
]);

const NEXT_LPS = Uint8Array.from([
  1, 6, 9, 12, 29, 33, 6, 14, 14, 14, 17, 18, 20, 21, 14, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22,
  23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 46,
]);

const SWITCH_STATES: ReadonlySet<number> = new Set([0, 6, 14]);
const MARKER_LIMIT = 0x8f;

export class ArithmeticDecoder {
  private readonly data: Uint8Array;
  private position = 0;
  private chunk: number;
  private interval = 0x8000;
  private shifts = 0;

  constructor(data: Uint8Array) {
    this.data = data;
    this.chunk = this.byte(0) << 16;
    this.readByte();
    this.chunk <<= 7;
    this.shifts -= 7;
  }

  decode(contexts: Uint8Array, index: number): number {
    const state = contexts[index] ?? 0;
    const entry = state >> 1;
    const likely = state & 1;
    const qe = QE[entry] ?? 0;
    this.interval -= qe;
    let decision: number;
    if (this.chunk >>> 16 < qe) {
      decision = this.interval < qe ? likely : likely ^ 1;
      this.interval = qe;
    } else {
      this.chunk = (this.chunk - (qe << 16)) | 0;
      if ((this.interval & 0x8000) !== 0) return likely;
      decision = this.interval < qe ? likely ^ 1 : likely;
    }
    if (decision === likely) contexts[index] = ((NEXT_MPS[entry] ?? 0) << 1) | likely;
    else {
      const flipped = SWITCH_STATES.has(entry) ? likely ^ 1 : likely;
      contexts[index] = ((NEXT_LPS[entry] ?? 0) << 1) | flipped;
    }
    this.renormalize();
    return decision;
  }

  private renormalize(): void {
    let remaining = Math.clz32(this.interval) - 16;
    this.interval <<= remaining;
    while (remaining > 0) {
      if (this.shifts === 0) this.readByte();
      const step = Math.min(remaining, this.shifts);
      this.chunk <<= step;
      this.shifts -= step;
      remaining -= step;
    }
  }

  private byte(position: number): number {
    return this.data[position] ?? 0xff;
  }

  private readByte(): void {
    if (this.byte(this.position) !== 0xff) {
      this.position += 1;
      this.chunk = (this.chunk + (this.byte(this.position) << 8)) | 0;
      this.shifts = 8;
      return;
    }
    if (this.byte(this.position + 1) > MARKER_LIMIT) {
      this.chunk = (this.chunk + 0xff00) | 0;
      this.shifts = 8;
      return;
    }
    this.position += 1;
    this.chunk = (this.chunk + (this.byte(this.position) << 9)) | 0;
    this.shifts = 7;
  }
}
