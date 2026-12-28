import { packWord, pixelWords } from './pixel-words.ts';
import { type Color, paintsRow, type Surface } from './surface.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const ALPHA_WORD = packWord(0, 0, 0, MAX_CHANNEL);

export function compositeOverPaper(surface: Surface, paper: Color): void {
  const { pixels, width } = surface;
  const words = pixelWords(pixels);
  const rowLength = width * CHANNELS;
  for (let row = 0; row < surface.height; row++) {
    if (!paintsRow(surface, row)) continue;
    if (words === undefined) {
      blendOverPaper(pixels, row * rowLength, rowLength, paper);
      continue;
    }
    compositeWordsOverPaper(pixels, words, row * width, width, paper);
  }
}

function compositeWordsOverPaper(
  pixels: Uint8ClampedArray,
  words: Int32Array,
  start: number,
  length: number,
  paper: Color,
): void {
  const paperWord = packWord(paper.red, paper.green, paper.blue, MAX_CHANNEL);
  for (let index = start; index < start + length; index++) {
    const alpha = (words[index] ?? 0) & ALPHA_WORD;
    if (alpha === ALPHA_WORD) continue;
    if (alpha === 0) {
      words[index] = paperWord;
      continue;
    }
    blendOverPaper(pixels, index * CHANNELS, CHANNELS, paper);
  }
}

function blendOverPaper(
  pixels: Uint8ClampedArray,
  start: number,
  length: number,
  paper: Color,
): void {
  const paperRed = paper.red;
  const paperGreen = paper.green;
  const paperBlue = paper.blue;
  for (let offset = start; offset < start + length; offset += CHANNELS) {
    const alphaByte = pixels[offset + 3] ?? 0;
    if (alphaByte === MAX_CHANNEL) continue;
    if (alphaByte === 0) {
      pixels[offset] = paperRed;
      pixels[offset + 1] = paperGreen;
      pixels[offset + 2] = paperBlue;
      pixels[offset + 3] = MAX_CHANNEL;
      continue;
    }
    const alpha = alphaByte / MAX_CHANNEL;
    const inverse = 1 - alpha;
    pixels[offset] = Math.round((pixels[offset] ?? 0) * alpha + paperRed * inverse);
    pixels[offset + 1] = Math.round((pixels[offset + 1] ?? 0) * alpha + paperGreen * inverse);
    pixels[offset + 2] = Math.round((pixels[offset + 2] ?? 0) * alpha + paperBlue * inverse);
    pixels[offset + 3] = MAX_CHANNEL;
  }
}
