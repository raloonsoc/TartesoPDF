import { Buffer } from 'node:buffer';

export function fromBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'));
}

export function bitsToBytes(text: string): Uint8Array {
  const bits = text.replaceAll(' ', '');
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  for (let index = 0; index < bits.length; index++) {
    if (bits[index] === '1') bytes[index >> 3] = (bytes[index >> 3] ?? 0) | (0x80 >> (index & 7));
  }
  return bytes;
}

export function packRows(rows: readonly (readonly number[])[], width: number): Uint8Array {
  const stride = Math.ceil(width / 8);
  const bytes = new Uint8Array(stride * rows.length);
  for (const [y, row] of rows.entries()) {
    for (let x = 0; x < width; x++) {
      if (row[x] !== 1) continue;
      const index = y * stride + (x >> 3);
      bytes[index] = (bytes[index] ?? 0) | (0x80 >> (x & 7));
    }
  }
  return bytes;
}

export function noiseRows(width: number, height: number): number[][] {
  let state = 2463534242;
  const random = (limit: number): number => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state % limit;
  };
  const rows: number[][] = [];
  let previous: number[] = new Array(width).fill(0);
  for (let y = 0; y < height; y++) {
    const row = [...previous];
    const edits = random(5);
    for (let edit = 0; edit < edits; edit++) {
      const start = random(width);
      const length = 1 + random(12);
      const value = random(2);
      for (let x = start; x < Math.min(width, start + length); x++) row[x] = value;
    }
    rows.push(row);
    previous = row;
  }
  return rows;
}

export function runLengthRows(width: number): number[][] {
  const lengths = Array.from({ length: 64 }, (_, index) => index);
  for (let step = 1; step <= 40; step++) lengths.push(Math.min(64 * step + (step % 64), 2600));
  const rows: number[][] = [];
  const row = (white: number, black: number): number[] => {
    const pixels: number[] = new Array(width).fill(0);
    pixels.fill(1, white, Math.min(width, white + black));
    return pixels;
  };
  for (const length of lengths) rows.push(row(length, length), row(0, length));
  return rows;
}

export const RUNS_G3_1D =
  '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';
export const NOISE_G3_1D =
  'ABlQAFTHuoAFTH5LZQADs1JbKAASaQF1JZCgA2VSQF1JZCgA2Q8QsDLwlkKADZDxCwMvC0CDYUAFEQsDNgLQINhQAURCwM2AtAg2FABRELAzYC0CDYUAHxkJARwsBaBBsKACRkJARwsBaBBsKACRkJARwsBjAg2EHABIyEgI4hwmYmC44ANhj6gRxDhM9T0BccAGwx8RzFOEz1PQFxwAbDFAkcwkwmep6AuOADYYoEjmrOYTMTBccAGwxQJHNWcwmYmC44ANhgckINWcwmasbguOADYYHJCDVn4XMMWxu3CDgA2GByQg1Z+FzDFsbtwg4ANhgckINWeAmYYtjduEHABsG6EGrPATOBBxbG7cIOADYN0KBXVngI5wBFjduEHABsG6FArqzwEc4AiBB24QcAGwboUCurPARzgCIEHbhBwAbBuhQFs8BHOAIgQduEHABsG6FAWzwEc4AiBB24QcAGwb1DpYCOcAREGEHABsG9Q6WAjnAERBhBwAbBvUOlgI5wBEQYQcAGwb1DpYCOcAREGEHABsG9Q6WAjnAERBhBwAbGc6h0sBHOAIiDCgA2M51DpYCOcAREOOAQAHPQ6h0sBHOAIiHHAIACDdZUsBHOAIiHHAIACDdZUsBHM5DuIccAgAIN1lSwEczkO4hxwCAAhqbrKlgI5nTw7iHHAIACGpusqWAjmdPDuIczigAhqbrKlgI5nTw7iHM4oAIam6ycJAYrTw7iHM4oAIam6ycJAYrTw7iHM4oAPgjusnCQGK08O3DzFAB8Ed3HGOEgMVp4duHQYAPgju44xwkBitPDtw6DABsF3dxwIgMVodjtw6DABsF3dxwIoZdDsdu4NBgA2C7u44EUMuh2O3cGgwAbBd3ccCKGXQ7HbuDQYANw4d3ccCKBKkOx27g0GADcOHd3HAigROx27g0GADcOHd3HAigROx27g0GADcOHd3HAigROxzHcGgwAbhw7u44EUCJ2OY7g0GADcOHd3HAigN+Y4eswAbh8cR3ccCAwI5jh6zABuHxxHdxwIwMrmOHBgA3D44EDxwIwMrmOHO5gA3D44EDiWBGBlcxw53MAG4fHAgcSwIwNQcOdzA';
export const NOISE_G3_1D_FILL =
  'AAGVAAFTHuoAAVMfktlAAAHZqS2UAAEmkBdSWQoAAbKpIC6kshQAAbIeIWBl4SyFAAGyHiFgZeFoEGwoAAFEQsDNgLQINhQAAURCwM2AtAg2FAABRELAzYC0CDYUAAHxkJARwsBaBBsKAAEjISAjhYC0CDYUAAEjISAjhYDGBBsIOAABIyEgI4hwmYmC44ABsMfUCOIcJnqegLjgAbDHxHMU4TPU9AXHAAGwxQJHMJMJnqegLjgAAbDFAkc1ZzCZiYLjgAGwxQJHNWcwmYmC44ABsMDkhBqzmEzVjcFxwAGwwOSEGrPwuYYtjduEHAABsMDkhBqz8LmGLY3bhBwAAbDA5IQas8BMwxbG7cIOAAGwboQas8BM4EHFsbtwg4ABsG6FArqzwEc4Aixu3CDgAbBuhQK6s8BHOAIgQduEHAABsG6FArqzwEc4AiBB24QcAAGwboUBbPARzgCIEHbhBwABsG6FAWzwEc4AiBB24QcAAbBvUOlgI5wBEQYQcAGwb1DpYCOcAREGEHABsG9Q6WAjnAERBhBwAbBvUOlgI5wBEQYQcAGwb1DpYCOcAREGEHABsZzqHSwEc4AiIMKAAbGc6h0sBHOAIiHHAIABz0OodLARzgCIhxwCAAEG6ypYCOcAREOOAQABBusqWAjmch3EOOAQAAEG6ypYCOZyHcQ44BAAAQ1N1lSwEczp4dxDjgEAAQ1N1lSwEczp4dxDmcUAAQ1N1lSwEczp4dxDmcUAAQ1N1k4SAxWnh3EOZxQAAQ1N1k4SAxWnh3EOZxQAAfBHdZOEgMVp4duHmKAB8Ed3HGOEgMVp4duHQYAB8Ed3HGOEgMVp4duHQYABsF3dxwIgMVodjtw6DAABsF3dxwIoZdDsdu4NBgABsF3dxwIoZdDsdu4NBgABsF3dxwIoZdDsdu4NBgABuHDu7jgRQJUh2O3cGgwAAbhw7u44EUCJ2O3cGgwAAbhw7u44EUCJ2O3cGgwAAbhw7u44EUCJ2OY7g0GAAbhw7u44EUCJ2OY7g0GAAbhw7u44EUBvzHD1mAABuHxxHdxwIDAjmOHrMAG4fHEd3HAjAyuY4cGAAbh8cCB44EYGVzHDncwAAbh8cCBxLAjAyuY4c7mAAbh8cCBxLAjA1Bw53MA=';
export const NOISE_G3_2D =
  'AByoACKmOADUx+S2UAAh+ADJpAXUlkKACNl/gA7IeIWBl4SyFABf+dAmADRELAzYC0CDYUAF/+ADRELAzYC0CDYUAEfHlAQuF/ABkZCQEcLAWgQbCgAv+QxmoAMjISAjiHCZiYLjgAjYYh/51PgA7DHxHMU4TPU9AXHABYZCRh/8AHYYoEjmrOYTMTBccAF//8AHYYHJCDVnMJmrG4LjgAv/XIYvLfAB2GByQg1Z+FzDFsbtwg4AL/wv/wAdg3Qg1Z4CZwIOLY3bhBwAXmBfwWP+ADsG6FArqzwEc4AiBB24QcAF///8AHYN0KAtngI5wBECDtwg4AL///gA7BvUOlgI5wBEQYQcAF//8AHYN6h0sBHOAIiDCDgAv//gA7BvUOlgI5wBEQYQcAFIz//7AB2M51DpYCOcAREOOAQAEz6f//ABg3WVLARzgCIhxwCAAv/JyI7/ABg3WVLARzOQ7iHHAIACIa/+U//ABhqbrKlgI5nTw7iHM4oAL///8AGGpusnCQGK08O4hzOKAC///8AH4I7rJwkBitPDtw8xQAXm6//wcAH4I7uOMcJAYrTw7cOgwAQL8fr+ADsF3dxwIoZdDsdu4NBgAv///AB2C7u44EUMuh2O3cGgwAUw/+QlX/wAdw4d3ccCKBE7HbuDQYAL///wAdw4d3ccCKBE7HMdwaDABf//+ADuHDu7jgRQG/McPWYALnH/kMCPwAdw+OI7uOBGBlcxw4MAF8Qf/k7gA7h8cCBxLAjAyuY4c7mAC/+P4A==';
export const NOISE_G3_2D_FILL =
  'AAHKgAEVMcABqY/JbKAAAQ/AAZNIC6kshQABGy/wAdkPELAy8JZCgAF/50CYAAGiIWBmwFoEGwoAAX/4AAGiIWBmwFoEGwoAAR8eUBC4X8ABkZCQEcLAWgQbCgABf8hjNQABkZCQEcQ4TMTBccABGwxD/zqfAAHYY+I5inCZ6noC44ABYZCRh/8AAdhigSOas5hMxMFxwAF//8AB2GByQg1ZzCZqxuC44AF/65DF5b4AAdhgckINWfhcwxbG7cIOAAF/4X/4AAHYN0INWeAmcCDi2N24QcABeYF/BY/4AAHYN0KBXVngI5wBECDtwg4AAX///wAB2DdCgLZ4COcARAg7cIOAAX///AAB2DeodLARzgCIgwg4AAF//8AB2DeodLARzgCIgwg4AAF//8AB2DeodLARzgCIgwg4AAFIz//7AAHYznUOlgI5wBEQ44BAATPp//8AAYN1lSwEc4AiIccAgAF/5ORHf4ABg3WVLARzOQ7iHHAIAAEQ1/8p/+ABhqbrKlgI5nTw7iHM4oABf///gAGGpusnCQGK08O4hzOKAAF///4AAfgjusnCQGK08O3DzFABebr//BwAAfgju44xwkBitPDtw6DAAQL8fr+AAdgu7uOBFDLodjt3BoMAAX///gAB2C7u44EUMuh2O3cGgwABTD/5CVf/AAHcOHd3HAigROx27g0GAAF///4AAdw4d3ccCKBE7HMdwaDAAX///gAB3Dh3dxwIoDfmOHrMAAFzj/yGBH4AAdw+OI7uOBGBlcxw4MABfEH/5O4AAdw+OBA4lgRgZXMcOdzAAX/x/A==';
export const NOISE_G4 =
  'lTHz5FbKPyTRQFwgZsv/I9nAy//86BMfhyFp////z48oCFwv5I///+Qxmv8InCTiebDEP/Op/wZ5//hkJGH//5V/H///yORQh/yrH//XIYvLf/////4X/8f/mBP/5gX8Fj///+n/////x//////4sEH/mD///////////+Rn//3//5HGFZ9P//i7////k5Ed////5DX/yn/////CJxf////y4QKP/////nwT//Qh/m6//wf///wX4/X//ND/lx///////+Yf/ISr///4////////f//////IN+xDH5x/5DAj//84GV5Bhv8Qf/k7/yJf///H8AEAEA==';
