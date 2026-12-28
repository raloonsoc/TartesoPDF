import { writeSync } from 'node:fs';
import { openDocument } from '../src/render/open-document.ts';
import { heavyPdf } from './parallel-fixtures.ts';

openDocument(heavyPdf(200), { parallel: { startAfterMilliseconds: 0 } }).renderPage(0, 600);
writeSync(1, 'dibujada\n');
