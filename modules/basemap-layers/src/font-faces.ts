// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Portions adapted from MapLibre GL JS
// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2023, MapLibre contributors

// The font files of a style's `font-faces`, as MapLibre GL JS 6.13 loads them in
// src/render/font_face_manager.ts.

const MAX_CODE_POINT = 0x10ffff;

/** The first and the last code point of a `unicode-range`. */
type UnicodeRange = [start: number, end: number];

/** A font file that the style names. */
type FontFile = {
  url: string;
  ranges: UnicodeRange[];
  /**
   * The CSS family of the file. It is not the name of the style, so that a style cannot change the
   * fonts of the page, and that each file can be selected.
   */
  family: string;
  status: 'idle' | 'loaded' | 'failed';
  /** The load, which starts when the first character needs the file. */
  loading?: Promise<void>;
};

/** Makes the families of all maps of a page different: they share `document.fonts`. */
let lastFamilyId = 0;

/** Reads a `unicode-range` in the grammar of CSS: `U+A5`, `U+0-10FFFF` or `U+4??`. */
export function parseUnicodeRange(value: unknown): UnicodeRange | null {
  const match = /^u\+(?:([\da-f]{1,6})(?:-([\da-f]{1,6}))?|(?=.{1,6}$)([\da-f]*)(\?+))$/i.exec(
    String(value)
  );
  if (!match) {
    return null;
  }
  const [, first, last = first, prefix, wildcard] = match;
  const start = parseInt(wildcard ? prefix + wildcard.replace(/\?/g, '0') : first, 16);
  const end = parseInt(wildcard ? prefix + wildcard.replace(/\?/g, 'f') : last, 16);
  return start > end || start > MAX_CODE_POINT ? null : [start, Math.min(end, MAX_CODE_POINT)];
}

/** Reads one entry of `font-faces`, a URL or an object, or null when it has no use. */
function getFontFile(entry: unknown): FontFile | null {
  const {url, 'unicode-range': unicodeRange} = (
    typeof entry === 'string' ? {url: entry} : entry || {}
  ) as {url?: unknown; 'unicode-range'?: unknown};
  if (typeof url !== 'string' || !url) {
    return null;
  }
  const ranges =
    Array.isArray(unicodeRange) && unicodeRange.length
      ? unicodeRange.map(parseUnicodeRange).filter(range => range !== null)
      : [[0, MAX_CODE_POINT] as UnicodeRange];
  return ranges.length
    ? {url, ranges, family: `tangram-font-face-${++lastFamilyId}`, status: 'idle'}
    : null;
}

/**
 * The font files of a style's `font-faces`. A file loads when the first character needs it. The
 * browser reads it (CSS Font Loading API), so a style can use each format that the browser has. A
 * file that fails is skipped: the next file with the character, or the style's `glyphs`, draw it.
 */
export class FontFaceManager {
  /** The files by the name in `text-font`, in the order of the style. */
  private readonly files = new Map<string, FontFile[]>();
  /** The font stack asked for last, its files, and those that its characters have: labels ask often. */
  private last = {
    fontStack: '',
    files: [] as FontFile[],
    byCodePoint: new Map<number, FontFile | null>()
  };
  /** The fonts that this manager added to the page. */
  private readonly fonts = new Set<FontFace>();
  /** Whether `finalize` was called: no more files load. */
  isFinalized = false;

  constructor(
    fontFaces: object,
    private readonly fetchFile: (url: string) => Promise<ArrayBuffer>,
    private readonly onError: (error: unknown, url: string) => void
  ) {
    for (const [name, entries] of Object.entries(fontFaces)) {
      const files = (Array.isArray(entries) ? entries : [entries]).map(getFontFile);
      this.files.set(
        name,
        files.filter(file => file !== null)
      );
    }
  }

  /**
   * The CSS family that draws a character of a font stack: null when no file has the character, and
   * undefined while a file that can have it is not loaded (see `load`).
   */
  getFontFamily(fontStack: string, codePoint: number): string | null | undefined {
    const file = this.getFile(fontStack, codePoint);
    return file && (file.status === 'loaded' ? file.family : undefined);
  }

  /**
   * Loads the file that draws a character of a font stack: when a file fails, the next one with the
   * character. Null when there is nothing to load.
   */
  load(fontStack: string, codePoint: number): Promise<void> | null {
    const file = this.getFile(fontStack, codePoint);
    if (!file || file.status === 'loaded' || this.isFinalized) {
      return null;
    }
    file.loading ??= this.loadFile(file);
    return file.loading.then(() => this.load(fontStack, codePoint) ?? undefined);
  }

  /** Removes the fonts from the page. */
  finalize(): void {
    this.isFinalized = true;
    for (const font of this.fonts) {
      document.fonts.delete(font);
    }
    this.fonts.clear();
  }

  /** The first file for a character: by the names of the font stack, then in the order of the style. */
  private getFile(fontStack: string, codePoint: number): FontFile | null {
    if (this.last.fontStack !== fontStack) {
      // Each name once: a style can repeat a name with many files.
      const names = new Set(fontStack.split(',').map(name => name.trim()));
      const files = Array.from(names, name => this.files.get(name) || []).flat();
      this.last = {fontStack, files, byCodePoint: new Map()};
    }
    const {files, byCodePoint} = this.last;
    let file = byCodePoint.get(codePoint);
    if (file === undefined || file?.status === 'failed') {
      const hasCharacter = ({status, ranges}: FontFile) =>
        status !== 'failed' &&
        ranges.some(([start, end]) => codePoint >= start && codePoint <= end);
      file = files.find(hasCharacter) || null;
      byCodePoint.set(codePoint, file);
    }
    return file;
  }

  private async loadFile(file: FontFile): Promise<void> {
    let font: FontFace | undefined;
    try {
      if (typeof FontFace === 'undefined' || typeof document === 'undefined') {
        throw new Error('This environment has no CSS Font Loading API');
      }
      const data = await this.fetchFile(file.url);
      if (this.isFinalized) {
        return;
      }
      font = new FontFace(file.family, data);
      document.fonts.add(font);
      this.fonts.add(font);
      await font.load();
      file.status = 'loaded';
    } catch (error) {
      if (font) {
        document.fonts.delete(font);
        this.fonts.delete(font);
      }
      if (!this.isFinalized) {
        file.status = 'failed';
        this.onError(error, file.url);
      }
    }
  }
}
