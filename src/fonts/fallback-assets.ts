import { readFileSync } from 'node:fs';
import notoSansJpRegular from './cjk/NotoSansJP-Regular.otf' with { type: 'file' };
import notoSansKrRegular from './cjk/NotoSansKR-Regular.otf' with { type: 'file' };
import notoSansScRegular from './cjk/NotoSansSC-Regular.otf' with { type: 'file' };
import notoSansTcRegular from './cjk/NotoSansTC-Regular.otf' with { type: 'file' };
import notoSerifJpRegular from './cjk/NotoSerifJP-Regular.otf' with { type: 'file' };
import notoSerifKrRegular from './cjk/NotoSerifKR-Regular.otf' with { type: 'file' };
import notoSerifScRegular from './cjk/NotoSerifSC-Regular.otf' with { type: 'file' };
import notoSerifTcRegular from './cjk/NotoSerifTC-Regular.otf' with { type: 'file' };
import liberationMonoBold from './fallback/LiberationMono-Bold.ttf' with { type: 'file' };
import liberationMonoBoldItalic from './fallback/LiberationMono-BoldItalic.ttf' with {
  type: 'file',
};
import liberationMonoItalic from './fallback/LiberationMono-Italic.ttf' with { type: 'file' };
import liberationMonoRegular from './fallback/LiberationMono-Regular.ttf' with { type: 'file' };
import liberationSansBold from './fallback/LiberationSans-Bold.ttf' with { type: 'file' };
import liberationSansBoldItalic from './fallback/LiberationSans-BoldItalic.ttf' with {
  type: 'file',
};
import liberationSansItalic from './fallback/LiberationSans-Italic.ttf' with { type: 'file' };
import liberationSansRegular from './fallback/LiberationSans-Regular.ttf' with { type: 'file' };
import liberationSerifBold from './fallback/LiberationSerif-Bold.ttf' with { type: 'file' };
import liberationSerifBoldItalic from './fallback/LiberationSerif-BoldItalic.ttf' with {
  type: 'file',
};
import liberationSerifItalic from './fallback/LiberationSerif-Italic.ttf' with { type: 'file' };
import liberationSerifRegular from './fallback/LiberationSerif-Regular.ttf' with { type: 'file' };
import notoSansMathRegular from './fallback/NotoSansMath-Regular.ttf' with { type: 'file' };
import notoSansSymbols from './fallback/NotoSansSymbols.ttf' with { type: 'file' };
import notoSansSymbols2Regular from './fallback/NotoSansSymbols2-Regular.ttf' with { type: 'file' };
import xitsRegular from './fallback/XITS-Regular.otf' with { type: 'file' };
import xitsBold from './fallback/XITS-Bold.otf' with { type: 'file' };
import xitsItalic from './fallback/XITS-Italic.otf' with { type: 'file' };
import xitsBoldItalic from './fallback/XITS-BoldItalic.otf' with { type: 'file' };
import { FontError } from './font-error.ts';

const ASSET_PATHS = {
  'LiberationSans-Regular': liberationSansRegular,
  'LiberationSans-Bold': liberationSansBold,
  'LiberationSans-Italic': liberationSansItalic,
  'LiberationSans-BoldItalic': liberationSansBoldItalic,
  'LiberationSerif-Regular': liberationSerifRegular,
  'LiberationSerif-Bold': liberationSerifBold,
  'LiberationSerif-Italic': liberationSerifItalic,
  'LiberationSerif-BoldItalic': liberationSerifBoldItalic,
  'LiberationMono-Regular': liberationMonoRegular,
  'LiberationMono-Bold': liberationMonoBold,
  'LiberationMono-Italic': liberationMonoItalic,
  'LiberationMono-BoldItalic': liberationMonoBoldItalic,
  'XITS-Regular': xitsRegular,
  'XITS-Bold': xitsBold,
  'XITS-Italic': xitsItalic,
  'XITS-BoldItalic': xitsBoldItalic,
  'NotoSansMath-Regular': notoSansMathRegular,
  NotoSansSymbols: notoSansSymbols,
  'NotoSansSymbols2-Regular': notoSansSymbols2Regular,
  'NotoSansJP-Regular': notoSansJpRegular,
  'NotoSerifJP-Regular': notoSerifJpRegular,
  'NotoSansKR-Regular': notoSansKrRegular,
  'NotoSerifKR-Regular': notoSerifKrRegular,
  'NotoSansSC-Regular': notoSansScRegular,
  'NotoSerifSC-Regular': notoSerifScRegular,
  'NotoSansTC-Regular': notoSansTcRegular,
  'NotoSerifTC-Regular': notoSerifTcRegular,
} as const;

export type FallbackAssetId = keyof typeof ASSET_PATHS;

export function readFallbackAsset(id: FallbackAssetId): Uint8Array {
  try {
    return new Uint8Array(readFileSync(ASSET_PATHS[id]));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontError(`No se pudo leer la fuente de repuesto ${id}: ${detail}`);
  }
}
