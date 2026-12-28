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

const SWITCH_STATES: readonly number[] = [0, 6, 14];
const BYTE_MASK = 0xff;
const MARKER_LIMIT = 0x8f;
const STATES = QE.length * 2;

const PROBABILITIES = Uint16Array.from({ length: STATES }, (_, state) => QE[state >> 1] ?? 0);
const AFTER_MPS = Uint8Array.from(
  { length: STATES },
  (_, state) => ((NEXT_MPS[state >> 1] ?? 0) << 1) | (state & 1),
);
const AFTER_LPS = Uint8Array.from({ length: STATES }, (_, state) => {
  const flip = SWITCH_STATES.includes(state >> 1) ? 1 : 0;
  return ((NEXT_LPS[state >> 1] ?? 0) << 1) | ((state & 1) ^ flip);
});

export class ArithmeticDecoder {
  private readonly data: Uint8Array;
  private position = 0;
  private chunk = 0;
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
    const state = (contexts[index] ?? 0) & BYTE_MASK;
    const qe = PROBABILITIES[state] ?? 0;
    let interval = this.interval - qe;
    let exchanged: boolean;
    if (this.chunk >>> 16 < qe) {
      exchanged = interval >= qe;
      interval = qe;
    } else {
      this.chunk = (this.chunk - (qe << 16)) | 0;
      if ((interval & 0x8000) !== 0) {
        this.interval = interval;
        return state & 1;
      }
      exchanged = interval < qe;
    }
    contexts[index] = (exchanged ? AFTER_LPS[state] : AFTER_MPS[state]) ?? 0;
    let remaining = Math.clz32(interval) - 16;
    this.interval = interval << remaining;
    while (remaining > this.shifts) {
      this.chunk <<= this.shifts;
      remaining -= this.shifts;
      this.readByte();
    }
    this.chunk <<= remaining;
    this.shifts -= remaining;
    return exchanged ? (state & 1) ^ 1 : state & 1;
  }

  private byte(position: number): number {
    return (this.data[position] ?? BYTE_MASK) & BYTE_MASK;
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
