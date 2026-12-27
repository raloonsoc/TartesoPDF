import type { FieldFont } from './field-font.ts';
import type { AppearanceBuilder } from './generated-appearance.ts';
import type { WidgetFrame } from './widget-frame.ts';

export type FieldContent = {
  readonly builder: AppearanceBuilder;
  readonly frame: Pick<WidgetFrame, 'width' | 'height' | 'border' | 'characteristics'>;
  readonly font: FieldFont;
  readonly size: number;
  readonly color: string;
  readonly quadding: number;
};
