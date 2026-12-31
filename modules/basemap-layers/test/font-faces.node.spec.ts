// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {FontFaceManager, parseUnicodeRange} from '../src/font-faces.ts';
import {GlyphStore} from '../src/glyph-store.ts';

/** The families of the fonts on the page. */
const pageFonts = new Set<{family: string}>();
const isOnPage = (family: string | null | undefined) =>
  [...pageFonts].some(font => font.family === family);

/** A browser that can read each font file that is not empty. */
beforeEach(() => {
  pageFonts.clear();
  vi.stubGlobal('document', {fonts: pageFonts});
  vi.stubGlobal(
    'FontFace',
    class {
      constructor(
        readonly family: string,
        private readonly data: ArrayBuffer
      ) {}

      async load() {
        if (!this.data.byteLength) {
          throw new Error('Not a font');
        }
      }
    }
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const FONT = new ArrayBuffer(1);
const LETTER = 0x41;
const DEVANAGARI = 0x915;

test('parseUnicodeRange reads the ranges of CSS', () => {
  expect(parseUnicodeRange('U+A5')).toEqual([0xa5, 0xa5]);
  expect(parseUnicodeRange('u+0-10ffff')).toEqual([0, 0x10ffff]);
  expect(parseUnicodeRange('U+4??')).toEqual([0x400, 0x4ff]);
  expect(parseUnicodeRange('U+??????')).toEqual([0, 0x10ffff]);
  for (const wrong of ['', '4E00', 'U+', 'U+30-20', 'U+110000', 'U+1234567', 'U+4?-5?', 'U+1?????0', 5]) {
    expect(parseUnicodeRange(wrong)).toBeNull();
  }
});

describe('FontFaceManager', () => {
  const FONT_FACES = {
    'Noto Sans Regular': [
      {url: 'devanagari.woff2', 'unicode-range': ['U+900-97F']},
      {url: 'latin.woff2', 'unicode-range': ['wrong', 'U+0-FF']},
      'other.woff2'
    ],
    Fallback: 'fallback.woff2',
    Unusable: [null, {}, {url: ''}, {url: 'a.woff2', 'unicode-range': ['wrong']}]
  };

  function createManager(files: Record<string, ArrayBuffer> = {}) {
    const requests: string[] = [];
    const errors: string[] = [];
    const manager = new FontFaceManager(
      FONT_FACES,
      async url => {
        requests.push(url);
        if (!files[url]) {
          throw new Error('404');
        }
        return files[url];
      },
      (_, url) => errors.push(url)
    );
    return {manager, requests, errors};
  }

  test('loads a file one time, when the first character needs it', async () => {
    const {manager, requests} = createManager({'devanagari.woff2': FONT, 'latin.woff2': FONT});
    expect(manager.getFontFamily('Noto Sans Regular', LETTER)).toBeUndefined();
    expect(requests).toEqual([]);
    const loading = manager.load('Noto Sans Regular', LETTER);
    manager.load('Other, Noto Sans Regular', LETTER + 1);
    await loading;
    expect(requests).toEqual(['latin.woff2']);
    expect(manager.load('Noto Sans Regular', LETTER)).toBeNull();

    const family = manager.getFontFamily('Noto Sans Regular', LETTER);
    expect(isOnPage(family)).toBe(true);
    expect(manager.getFontFamily('Noto Sans Regular', DEVANAGARI)).toBeUndefined();
    await manager.load('Noto Sans Regular', DEVANAGARI);
    // Each file has a family of its own, which is not the name in the style.
    expect(manager.getFontFamily('Noto Sans Regular', DEVANAGARI)).not.toBe(family);
    expect(pageFonts.size).toBe(2);
  });

  test('looks for the names of the font stack in their order', async () => {
    const {manager, requests} = createManager({'fallback.woff2': FONT, 'latin.woff2': FONT});
    await manager.load('Unusable,Fallback,Noto Sans Regular', LETTER);
    expect(requests).toEqual(['fallback.woff2']);
    expect(manager.getFontFamily('Unusable', LETTER)).toBeNull();
    expect(manager.getFontFamily('Unknown', LETTER)).toBeNull();
    expect(manager.getFontFamily('constructor', LETTER)).toBeNull();
    expect(manager.load('Unknown', LETTER)).toBeNull();
  });

  test('looks through many files one time for each character', () => {
    const ranges = ['U+0-FF'];
    const files = Array.from({length: 2000}, (_, i) => ({url: `${i}`, 'unicode-range': ranges}));
    const manager = new FontFaceManager({A: files}, async () => FONT, () => {});
    // The font stack of a label can come from tile data, with a name many times.
    const fontStack = 'A,'.repeat(5000);
    expect(manager.getFontFamily(fontStack, DEVANAGARI)).toBeNull();
    const {last} = manager as any;
    expect(last.files).toHaveLength(files.length);
    // Labels ask for the same characters many times.
    const find = vi.spyOn(last.files, 'find');
    for (let i = 0; i < 100; i++) {
      expect(manager.getFontFamily(fontStack, DEVANAGARI + (i % 2))).toBeNull();
    }
    expect(find).toHaveBeenCalledTimes(1);
  });

  test('skips a file that fails', async () => {
    // One file is not on the server, and one is not a font.
    const {manager, requests, errors} = createManager({
      'other.woff2': new ArrayBuffer(0),
      'fallback.woff2': FONT
    });
    await manager.load('Noto Sans Regular,Fallback', LETTER);
    expect(requests).toEqual(['latin.woff2', 'other.woff2', 'fallback.woff2']);
    expect(errors).toEqual(['latin.woff2', 'other.woff2']);
    expect(manager.load('Noto Sans Regular,Fallback', LETTER)).toBeNull();
    expect(isOnPage(manager.getFontFamily('Noto Sans Regular,Fallback', LETTER))).toBe(true);
    expect(manager.getFontFamily('Noto Sans Regular', LETTER)).toBeNull();
    expect(pageFonts.size).toBe(1);
  });

  test('removes its fonts from the page', async () => {
    const {manager, requests, errors} = createManager({'fallback.woff2': FONT, 'latin.woff2': FONT});
    await manager.load('Fallback', LETTER);
    const loading = manager.load('Noto Sans Regular', LETTER);
    manager.finalize();
    expect(pageFonts.size).toBe(0);
    // A load that ends later adds nothing.
    await loading;
    expect(pageFonts.size).toBe(0);
    expect(manager.load('Noto Sans Regular', DEVANAGARI)).toBeNull();
    expect(requests).toEqual(['fallback.woff2', 'latin.woff2']);
    expect(errors).toEqual([]);
  });

  test('does not request files where the browser cannot load fonts', async () => {
    vi.stubGlobal('FontFace', undefined);
    const {manager, requests, errors} = createManager({'fallback.woff2': FONT});
    await manager.load('Fallback', LETTER);
    expect(manager.getFontFamily('Fallback', LETTER)).toBeNull();
    expect(requests).toEqual([]);
    expect(errors).toEqual(['fallback.woff2']);
  });
});

describe('GlyphStore with font-faces', () => {
  const REGULAR = 'Noto Sans Regular';
  const FILE = 'https://style.example.com/fonts/devanagari.woff2';
  const RANGES = 'https://glyphs.example.com/{fontstack}/{range}.pbf';
  const LATIN_RANGE = 'https://glyphs.example.com/Noto%20Sans%20Regular/0-255.pbf';
  const HEBREW_RANGE = 'https://glyphs.example.com/Noto%20Sans%20Regular/1280-1535.pbf';

  function createStore(getFile: () => Response, url = RANGES) {
    const requests: unknown[] = [];
    const errors: any[] = [];
    const store = new GlyphStore({
      url,
      baseUrl: 'https://style.example.com/style.json',
      fetch: (async (input: string) =>
        input === FILE ? getFile() : new Response(new ArrayBuffer(0))) as typeof fetch,
      transformRequest: (requestUrl, type) => {
        requests.push(`${type} ${requestUrl}`);
        return {url: requestUrl};
      },
      onError: error => errors.push(error)
    });
    store.setFontFaces({
      [REGULAR]: [{url: 'fonts/devanagari.woff2', 'unicode-range': ['U+900-97F', 'U+590-5FF']}]
    });
    return {store, requests, errors};
  }

  test('loads the file of a character, and the ranges of the others', async () => {
    const {store, requests} = createStore(() => new Response(FONT));
    expect(store.hasGlyphs(REGULAR, 'क')).toBe(false);
    // A cluster is drawn with the file of its first character.
    await store.load(REGULAR, ['कA', 'क', 'कि']);
    expect(requests.sort()).toEqual([`Glyphs ${LATIN_RANGE}`, `Glyphs ${FILE}`]);
    expect(store.hasGlyphs(REGULAR, 'कAकि')).toBe(true);
    expect(isOnPage(store.getFontFamily(REGULAR, DEVANAGARI))).toBe(true);
    expect(store.getFontFamily(REGULAR, LETTER)).toBeNull();
    expect(store.load(REGULAR, ['कA'])).toBeNull();
    store.finalize();
    expect(pageFonts.size).toBe(0);
  });

  test('loads the range of a character when its file fails, and reports the file', async () => {
    const {store, requests, errors} = createStore(() => new Response(null, {status: 404}));
    // As MapLibre GL JS, the store has no request for the range of Devanagari: these letters join in
    // clusters, which the browser's fonts draw.
    await store.load(REGULAR, ['א', 'ב', 'क']);
    expect(requests).toEqual([`Glyphs ${FILE}`, `Glyphs ${HEBREW_RANGE}`]);
    expect(store.hasGlyphs(REGULAR, 'אक')).toBe(true);
    expect(errors.map(({kind, status, url}) => [kind, status, url])).toEqual([['glyphs', 404, FILE]]);
    // A new store finds no file either.
    expect(store.failed).toBe(false);

    const offline = createStore(() => {
      throw new TypeError('Failed to fetch');
    });
    await offline.store.load(REGULAR, ['क']);
    expect(offline.errors.map(({kind, url}) => [kind, url])).toEqual([['glyphs', FILE]]);
    expect(offline.store.failed).toBe(true);
  });

  test('loads no files after the style is gone', async () => {
    const {store, requests} = createStore(() => new Response(FONT));
    const loading = store.load(REGULAR, ['क']);
    store.finalize();
    await loading;
    expect(pageFonts.size).toBe(0);
    // Null, so that a layer that waits for the file does not ask for it in each frame.
    expect(store.load(REGULAR, ['क'])).toBeNull();
    expect(requests).toEqual([`Glyphs ${FILE}`]);
  });

  test('requests no ranges for a style without glyphs', async () => {
    const {store, requests} = createStore(() => new Response(FONT), '');
    await store.load(REGULAR, ['कA']);
    expect(requests).toEqual([`Glyphs ${FILE}`]);
    expect(store.hasGlyphs(REGULAR, 'कA')).toBe(true);
  });
});
