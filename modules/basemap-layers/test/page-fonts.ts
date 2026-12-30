// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Fonts for the test pages, so that a label looks the same on each computer. The files in
// `fixtures/fonts` are subsets of Noto fonts with only the characters of the tests (SIL Open Font
// License, see `OFL.txt` there).

import devanagariFile from '@fontsource/noto-sans/files/noto-sans-devanagari-400-normal.woff2?url';
import latinFile from '@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff2?url';
import hebrewFile from '@fontsource/open-sans/files/open-sans-hebrew-400-normal.woff2?url';
import emojiFile from './fixtures/fonts/noto-emoji.woff2?url';
import japaneseFile from './fixtures/fonts/noto-sans-jp.woff2?url';
import khmerFile from './fixtures/fonts/noto-sans-khmer.woff2?url';
import burmeseFile from './fixtures/fonts/noto-sans-myanmar.woff2?url';
import thaiFile from './fixtures/fonts/noto-sans-thai.woff2?url';

/** Each file, and the characters that it draws. */
const FILES = [
  [latinFile, 'U+0-FF'],
  [hebrewFile, 'U+590-5FF'],
  [devanagariFile, 'U+900-97F'],
  [thaiFile, 'U+E00-E7F'],
  [burmeseFile, 'U+1000-109F'],
  [khmerFile, 'U+1780-17FF'],
  [japaneseFile, 'U+4E00-9FFF'],
  [emojiFile, 'U+200D, U+1F000-1FFFF']
];

/** Gives the fonts to the page with these CSS family names. Returns a function that removes them. */
export async function addPageFonts(families: string[]): Promise<() => void> {
  const fonts = families.flatMap(family =>
    FILES.map(([file, unicodeRange]) => new FontFace(family, `url(${file})`, {unicodeRange}))
  );
  for (const font of fonts) {
    document.fonts.add(font);
  }
  await Promise.all(fonts.map(font => font.load()));
  return () => {
    for (const font of fonts) {
      document.fonts.delete(font);
    }
  };
}
