// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {GlyphStore, MAX_GLYPH_STACKS} from '../src/glyph-store.ts';
import {isLocalGlyph} from '../src/local-glyphs.ts';

const FONTS = new URL('./reference-render/fixtures/tiles.openfreemap.org/fonts/', import.meta.url);

/** A fetch serving the recorded glyph ranges, which records the URLs it is asked for. */
function fixtureFetch() {
  const urls: string[] = [];
  const fetch = vi.fn(async (url: string) => {
    urls.push(url);
    const match = /fonts\/([^/]+)\/(\d+-\d+)\.pbf$/.exec(url);
    try {
      const data = readFileSync(
        new URL(`${decodeURIComponent(match![1])}/${match![2]}.pbf`, FONTS)
      );
      return new Response(data);
    } catch {
      return new Response(null, {status: 404});
    }
  });
  return {fetch: fetch as unknown as typeof globalThis.fetch, urls};
}

const URL_TEMPLATE = 'https://tiles.example.com/fonts/{fontstack}/{range}.pbf';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GlyphStore', () => {
  test('loads the ranges of a text once, and then holds its glyphs', async () => {
    const {fetch, urls} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    expect(store.hasGlyphs('Noto Sans Regular', 'Paris')).toBe(false);
    expect(store.getGlyph('Noto Sans Regular', 80)).toBeUndefined();

    const loading = store.load('Noto Sans Regular', ['Paris', 'Île']);
    // Asked again while loading, no range is requested twice.
    store.load('Noto Sans Regular', ['Paris']);
    await loading;

    expect(urls).toEqual(['https://tiles.example.com/fonts/Noto%20Sans%20Regular/0-255.pbf']);
    expect(store.hasGlyphs('Noto Sans Regular', 'Paris Île')).toBe(true);
    expect(store.getGlyph('Noto Sans Regular', 80)?.advance).toBeGreaterThan(0);
    expect(store.load('Noto Sans Regular', ['Paris'])).toBeNull();
  });

  test('checks missing ranges in a label with local characters', async () => {
    const {fetch} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    const font = 'Noto Sans Regular';
    await store.load(font, ['A']);
    expect(store.hasGlyphs(font, 'AAあ東한A')).toBe(true);
    expect(store.hasGlyphs(font, 'AAあ東한AΩ')).toBe(false);
    // MapLibre also draws the wide space with the browser's fonts.
    expect(store.hasGlyphs(font, 'あ\u3000')).toBe(true);
    // The local character and the missing one after it share a range.
    expect(store.hasGlyphs(font, '\u02ea')).toBe(true);
    expect(store.hasGlyphs(font, '\u02ea\u02ec')).toBe(false);
  });

  test('checks the loaded range of the current font stack', async () => {
    const {fetch} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    const regular = 'Noto Sans Regular';
    const bold = 'Noto Sans Bold';
    await store.load(regular, ['A']);
    expect(store.hasGlyphs(regular, 'AA')).toBe(true);
    expect(store.hasGlyphs(bold, 'AA')).toBe(false);
    const loading = store.load(bold, ['A']);
    expect(store.hasGlyphs(bold, 'AA')).toBe(false);
    await loading;
    expect(store.hasGlyphs(bold, 'AA')).toBe(true);
    expect(store.hasGlyphs(regular, 'AA')).toBe(true);
  });

  test('keeps a range that fails to load, for which the browser fonts draw as in MapLibre', async () => {
    const {fetch, urls} = fixtureFetch();
    const onError = vi.fn();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch, onError});
    const font = 'Noto Sans Regular';
    // No recorded range holds U+3000-U+30FF's neighbour U+2E00, nor an emoji.
    for (const [character, codePoint, range] of [
      ['⸀', 0x2e00, '11776-12031'],
      ['🙂', 0x1f642, '128512-128767']
    ] as const) {
      expect(store.hasGlyphs(font, character)).toBe(false);
      await store.load(font, [character, character]);
      expect(store.hasGlyphs(font, character)).toBe(true);
      expect(store.load(font, [character])).toBeNull();
      expect(urls.splice(0)).toEqual([
        `https://tiles.example.com/fonts/Noto%20Sans%20Regular/${range}.pbf`
      ]);
      expect(onError).toHaveBeenCalledTimes(1);
      onError.mockClear();
      // Unlike a character that its loaded range does not have.
      expect(store.getGlyph(font, codePoint)).toBeUndefined();
    }
    await store.load(font, ['A']);
    expect(store.getGlyph(font, 1)).toBeNull();
  });

  test('a file that is missing past the basic plane does not ask for a new store', async () => {
    let status = 404;
    const store = new GlyphStore({
      url: URL_TEMPLATE,
      fetch: (async () => new Response(null, {status})) as typeof fetch,
      onError: () => {}
    });
    await store.load('Noto Sans Regular', ['🙂']);
    expect(store.failed).toBe(false);
    status = 503;
    await store.load('Noto Sans Regular', ['𝄞']);
    expect(store.failed).toBe(true);
  });

  test('does not request the characters MapLibre GL JS draws with the browser fonts', () => {
    const {fetch, urls} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    expect(isLocalGlyph('東'.codePointAt(0)!)).toBe(true);
    expect(isLocalGlyph('ア'.codePointAt(0)!)).toBe(true);
    expect(isLocalGlyph('한'.codePointAt(0)!)).toBe(true);
    // Also the punctuation of these scripts and its vertical forms.
    expect(isLocalGlyph('、'.codePointAt(0)!)).toBe(true);
    expect(isLocalGlyph('︑'.codePointAt(0)!)).toBe(true);
    expect(isLocalGlyph('﹁'.codePointAt(0)!)).toBe(true);
    // The letters of the scripts that have clusters.
    for (const letter of 'नကខทᜀ𑀅') {
      expect(isLocalGlyph(letter.codePointAt(0)!)).toBe(true);
    }
    expect(isLocalGlyph('ა'.codePointAt(0)!)).toBe(false);
    expect(isLocalGlyph('A'.codePointAt(0)!)).toBe(false);
    expect(isLocalGlyph('🙂'.codePointAt(0)!)).toBe(false);
    expect(store.load('Noto Sans Regular', ['東京', 'アキバ'])).toBeNull();
    expect(store.hasGlyphs('Noto Sans Regular', '東京')).toBe(true);
    expect(urls).toEqual([]);
  });

  test('requests no range for the clusters that MapLibre GL JS draws with the browser fonts', async () => {
    const {fetch, urls} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    // A family, a keycap, an accent of its own, and a Khmer syllable.
    expect(store.load('Noto Sans Regular', ['👨‍👩‍👧1️⃣', 'e\u0301', 'ភ្នំ'])).toBeNull();
    expect(store.hasGlyphs('Noto Sans Regular', '👨‍👩‍👧1️⃣')).toBe(true);
    // The character next to a cluster needs its range.
    expect(store.hasGlyphs('Noto Sans Regular', 'e\u0301t')).toBe(false);
    await store.load('Noto Sans Regular', ['e\u0301t']);
    expect(urls).toEqual(['https://tiles.example.com/fonts/Noto%20Sans%20Regular/0-255.pbf']);
    expect(store.hasGlyphs('Noto Sans Regular', 'e\u0301t')).toBe(true);
  });

  test('forms range URLs from the template, and resolves a relative URL against the style', () => {
    const store = new GlyphStore({
      url: 'fonts/{fontstack}/{range}.pbf?key=1',
      baseUrl: 'https://maps.example.com/styles/liberty/style.json'
    });
    expect(store.getRangeUrl('Noto Sans Bold,Noto Sans Regular', 1)).toBe(
      'https://maps.example.com/styles/liberty/fonts/Noto%20Sans%20Bold,Noto%20Sans%20Regular/256-511.pbf?key=1'
    );
  });

  test('encodes font names, so tile data cannot change the rest of the URL', () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    expect(store.getRangeUrl('../../admin?x=1#{range}', 0)).toBe(
      'https://tiles.example.com/fonts/..%2F..%2Fadmin%3Fx%3D1%23%7Brange%7D/0-255.pbf'
    );
    expect(store.getRangeUrl('..', 0)).toBe('https://tiles.example.com/fonts/%2E%2E/0-255.pbf');
    // One half of a surrogate pair has no encoding.
    expect(store.getRangeUrl('A\ud83d', 0)).toBe('https://tiles.example.com/fonts/A%EF%BF%BD/0-255.pbf');
    expect(store.getRangeUrl('🙂', 0)).toBe('https://tiles.example.com/fonts/%F0%9F%99%82/0-255.pbf');
  });

  test(`keeps the glyphs of at most ${MAX_GLYPH_STACKS} font stacks`, async () => {
    const {fetch, urls} = fixtureFetch();
    const store = new GlyphStore({url: URL_TEMPLATE, fetch});
    await store.load('Noto Sans Regular', ['a']);
    for (let i = 0; i < MAX_GLYPH_STACKS; i++) {
      store.load(`Stack ${i}`, []);
    }
    expect(store.hasGlyphs('Noto Sans Regular', 'a')).toBe(false);
    await store.load('Noto Sans Regular', ['a']);
    expect(urls.filter(url => url.includes('Noto%20Sans%20Regular'))).toHaveLength(2);
  });
});
