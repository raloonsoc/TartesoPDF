import { PdfUnrecoverableError } from './pdf-error.ts';

export const MAX_PAGE_DECODED_BYTES = 1024 * 1024 * 1024;
export const MAX_PAGE_WORK = 2 ** 35;
export const MAX_PAGE_MILLISECONDS = 25_000;
export const MAX_DOCUMENT_RETAINED_BYTES = 1024 * 1024 * 1024;
export const MAX_OPEN_MILLISECONDS = 20_000;

const WORK_PER_CLOCK_CHECK = 1 << 18;
const FUNCTION_SHARE_DIVISOR = 2;

export type BudgetResource = 'decoded-bytes' | 'work' | 'time' | 'superseded';

export type PageLimits = {
  readonly maxDecodedBytes?: number;
  readonly maxWork?: number;
  readonly maxMilliseconds?: number;
  readonly maxFunctionMilliseconds?: number;
  readonly now?: () => number;
};

export type OpenLimits = {
  readonly maxOpenMilliseconds?: number;
  readonly now?: () => number;
};

export function createOpenDeadline(limits: OpenLimits): () => void {
  const now = limits.now ?? (() => performance.now());
  const deadline = now() + (limits.maxOpenMilliseconds ?? MAX_OPEN_MILLISECONDS);
  return () => {
    if (now() > deadline) throw new PdfUnrecoverableError('Se agotó el plazo de apertura');
  };
}

const EXHAUSTED_MESSAGES: Readonly<Record<BudgetResource, string>> = {
  'decoded-bytes': 'Se agotó el presupuesto de bytes descomprimidos de la página',
  work: 'Se agotó el presupuesto de trabajo de la página',
  time: 'Se agotó el presupuesto de tiempo de la página',
  superseded: 'La página ya la han dibujado otros hilos',
};

export class BudgetExhaustedError extends Error {
  override readonly name = 'BudgetExhaustedError';

  constructor(readonly resource: BudgetResource) {
    super(EXHAUSTED_MESSAGES[resource]);
  }
}

export class PageBudget {
  private decodedBytes: number;
  private readonly decodedBytesLimit: number;
  private extraRedecodedBytes = 0;
  private work: number;
  private workUntilClockCheck = WORK_PER_CLOCK_CHECK;
  private readonly now: () => number;
  private readonly start: number;
  private deadline: number;
  private functionDeadline: number | undefined = undefined;
  private functionMilliseconds = 0;
  private functionStart: number | undefined = undefined;
  private compilingNow = false;
  private exhausted: BudgetResource | undefined = undefined;
  private isSuperseded: (() => boolean) | undefined = undefined;

  constructor(limits: PageLimits = {}) {
    this.decodedBytesLimit = limits.maxDecodedBytes ?? MAX_PAGE_DECODED_BYTES;
    this.decodedBytes = this.decodedBytesLimit;
    this.work = limits.maxWork ?? MAX_PAGE_WORK;
    this.now = limits.now ?? (() => performance.now());
    this.start = this.now();
    this.deadline = this.start + (limits.maxMilliseconds ?? MAX_PAGE_MILLISECONDS);
    if (limits.maxFunctionMilliseconds !== undefined) {
      this.functionDeadline = this.start + limits.maxFunctionMilliseconds;
    }
  }

  get remainingDecodedBytes(): number {
    return this.decodedBytes;
  }

  readonly chargeWork = (units: number): void => {
    this.work -= units;
    if (this.work < 0) this.exhaust('work');
    this.workUntilClockCheck -= units;
    if (this.workUntilClockCheck > 0) return;
    this.workUntilClockCheck = WORK_PER_CLOCK_CHECK;
    this.checkDeadline();
  };

  get redecodedBytes(): number {
    return this.decodedBytesLimit - this.decodedBytes + this.extraRedecodedBytes;
  }

  get remainingMilliseconds(): number {
    const now = this.now();
    this.extendForFunctions(now);
    return Math.max(0, this.deadline - now);
  }

  get compiling(): boolean {
    return this.compilingNow;
  }

  beginCompilation(): void {
    this.compilingNow = true;
    this.beginFunctionWork();
  }

  endCompilation(): void {
    this.endFunctionWork();
    this.compilingNow = false;
  }

  beginFunctionWork(): void {
    this.functionStart = this.now();
  }

  endFunctionWork(): void {
    if (this.functionStart === undefined) return;
    this.functionMilliseconds += Math.max(0, this.now() - this.functionStart);
    this.functionStart = undefined;
  }

  watch(isSuperseded: () => boolean): void {
    this.isSuperseded = isSuperseded;
  }

  noteRedecodedBytes(length: number): void {
    this.extraRedecodedBytes += length;
  }

  chargeDecodedBytes(length: number): void {
    if (length > this.decodedBytes) this.exhaust('decoded-bytes');
    this.decodedBytes -= length;
  }

  checkDeadline(): void {
    if (this.exhausted !== undefined) this.exhaust(this.exhausted);
    const now = this.now();
    if (now > this.deadline) this.extendForFunctions(now);
    if (now > this.deadline) this.exhaust('time');
    if (this.isSuperseded?.() === true) this.exhaust('superseded');
  }

  private extendForFunctions(now: number): void {
    const extended = this.functionDeadline;
    if (extended === undefined || extended <= this.deadline) return;
    const running = this.functionStart === undefined ? 0 : Math.max(0, now - this.functionStart);
    const spent = this.functionMilliseconds + running;
    if (spent <= 0 || spent * FUNCTION_SHARE_DIVISOR < now - this.start) return;
    this.deadline = extended;
  }

  exhaust(resource: BudgetResource): never {
    this.exhausted ??= resource;
    this.work = -1;
    this.decodedBytes = 0;
    throw new BudgetExhaustedError(this.exhausted);
  }
}
