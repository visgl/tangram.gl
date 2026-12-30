// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {processBidirectionalText, type TextSplitter} from './bidi';
import type {LogicalLabelText, VisualLabelText} from './types';

export {applyArabicShaping} from './arabic-shaping';
export {containsRightToLeftText, processBidirectionalLines, processBidirectionalText} from './bidi';
export type {VisualLine} from './bidi';

/**
 * Reorder a logical label for glyph placement. Breaks are UTF-16 offsets into
 * the supplied text, after any Arabic shaping, not into the original string.
 */
export function orderVisualText(
  label: LogicalLabelText,
  lineBreaks: number[],
  splitText?: TextSplitter
): VisualLabelText {
  return {order: 'visual', lines: processBidirectionalText(label.text, lineBreaks, splitText)};
}
