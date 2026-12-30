// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {decodeFontText, encodeFontCharacter} from '../src/font-characters';
import {GlyphStore} from '../src/glyph-store';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {warnMissingIcon, type SpriteAtlas} from '../src/sprite';
import {bindStyleGlobalState} from '../src/style-expression';
import {DRAWN_IMAGE_CHARACTER, IMAGE_CHARACTER, type TextImage} from '../src/text-images';
import {getSectionsHeight, layOutTextSections, type TextSections} from '../src/text-sections';

const I = DRAWN_IMAGE_CHARACTER;

const IMAGE = {x: 0, y: 0, width: 20, height: 10, mask: false, pixelRatio: 1};
const ATLAS: SpriteAtlas = {
  id: 'default',
  image: 'https://sprite.example/sprite.png',
  mapping: {
    shield: IMAGE,
    sharp: {...IMAGE, width: 40, height: 20, pixelRatio: 2},
    tall: {...IMAGE, height: 40},
    mark: {...IMAGE, mask: true}
  }
};

// The same list for each layer, as `BasemapLayer` gives it: another list is another sprite.
const SPRITES = [ATLAS];

/** A label layer for accessor tests. Each character of its text is half an em wide. */
function createLabelLayer(
  layout: Record<string, unknown>,
  props: Record<string, unknown> = {},
  paint: Record<string, unknown> = {}
) {
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout: {'text-size': 10, ...layout}, paint},
    spriteAtlases: SPRITES,
    zoom: 8,
    ...props
  } as any);
  layer.state = {labelData: []} as any;
  layer.getCharacterMeasurer = () => () => 0.5;
  return layer;
}

const getFeature = (properties: Record<string, unknown> = {}) => ({
  geometry: {type: 'Point', coordinates: [0, 0]},
  properties
});

const image = (name: unknown) => ['image', name];

/** The glyphs of a style, whose server has an empty file for each range. */
const createStore = (transformRequest?: (url: string) => {url: string}) =>
  new GlyphStore({
    url: 'https://glyphs.example/{fontstack}/{range}.pbf',
    fetch: (async () => new Response(new ArrayBuffer(0))) as any,
    transformRequest
  });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('images in the sections of text-field', () => {
  test('are one character of the text, with the size of the image', () => {
    const textField = ['format', 'A ', {}, image('shield'), {}, image(['get', 'icon']), {}, 'B', {}];
    const layer = createLabelLayer({'text-field': textField});
    const feature = getFeature({icon: 'sharp'});
    expect(layer.getLabel(feature)).toBe(`A ${I}${I}B`);
    const {images, scales} = layer.getLabelSections(feature)!;
    const size = {width: 2, height: 1, pixel: 0.1};
    expect(images).toMatchObject([null, null, size, size, null]);
    expect(images![3]!.icon!.name).toBe('sharp');
    // The character has no glyph.
    expect(scales).toEqual([1, 1, 0, 0, 1]);
    // Three characters of half an em, and two images of two ems.
    expect(layer.measureLabel(feature, () => 0.5, 1.2)).toEqual([55, 12]);
  });

  test('without a name, and plain text, have no images', () => {
    const layer = createLabelLayer({'text-field': ['format', image(['get', 'icon']), {}, 'B', {}]});
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    expect(layer.getLabel(getFeature({icon: ''}))).toBe('B');
    expect(layer.getLabelSections(getFeature({icon: ''}))).toBeNull();
    for (const textField of ['shield', ['format', 'shield', {}]]) {
      const other = createLabelLayer({'text-field': textField});
      expect(other.hasTextImages()).toBe(false);
      expect(other.getTextImageKey()).toBe('');
      expect(other.getLabel(getFeature())).toBe('shield');
    }
  });

  test('leave no room when no sprite has them, with one warning', () => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const textField = ['format', 'A', {}, image('missing-shield'), {}, 'B', {}];
    const layer = createLabelLayer({'text-field': textField});
    expect(layer.measureLabel(getFeature(), () => 0.5, 1.2)).toEqual([10, 12]);
    layer.getLabel(getFeature());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('text-field image "missing-shield"');
    // It has no place along a line, and no letter spacing follows it.
    expect(layer.getLabel(getFeature())).toBe('AB');
    expect(layer.getLabelSections(getFeature())!.images).toEqual([null, null]);
    // A label with nothing else is not drawn.
    const alone = ['format', ' ', {}, image('missing-shield'), {}];
    expect(createLabelLayer({'text-field': alone}).getLabel(getFeature())).toBeUndefined();
    // An accent after an image is a part of the image.
    const missing = image('missing-shield');
    const two = ['format', missing, {}, '\u0301', {}, missing, {}];
    expect(createLabelLayer({'text-field': two}).getLabel(getFeature())).toBeUndefined();
    // The order of right-to-left text drops the marks for the direction.
    const mark = ['format', '\u200f\n', {}, missing, {}];
    expect(createLabelLayer({'text-field': mark}).getLabel(getFeature())).toBeUndefined();
    const only = ['format', ' ', {}, image('shield'), {}];
    expect(createLabelLayer({'text-field': only}).getLabel(getFeature())).toBe(I);
  });

  test('can end a line, also when they are missing', () => {
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const getLabel = (name: string, maxWidth: number) =>
      createLabelLayer({
        'text-field': ['format', 'AAAA', {}, image(name), {}, 'BBBB', {}],
        'text-max-width': maxWidth
      }).getLabel(getFeature());
    // Two ems of text, an image of two ems and two ems of text.
    expect(getLabel('shield', 4)).toBe(`AAAA${I}\nBBBB`);
    expect(getLabel('shield', 6)).toBe(`AAAA${I}BBBB`);
    expect(getLabel('missing-shield', 2)).toBe('AAAA\nBBBB');
    expect(getLabel('missing-shield', 4)).toBe('AAAABBBB');
  });

  test('take the first image of coalesce that a sprite has', () => {
    const textField = ['format', ['coalesce', image(['get', 'icon']), image('tall')], {}, 'A', {}];
    const layer = createLabelLayer({'text-field': textField});
    const getName = (icon: string) =>
      layer.getLabelSections(getFeature({icon}))!.images![0]!.icon!.name;
    expect(getName('shield')).toBe('shield');
    expect(getName('unknown')).toBe('tall');
    // The same label with another sprite.
    const feature = getFeature({icon: 'unknown'});
    layer.getLabel(feature);
    const atlas = {...ATLAS, mapping: {unknown: IMAGE}};
    const next = createLabelLayer({}, {styleLayer: layer.props.styleLayer, spriteAtlases: [atlas]});
    next.state = layer.state;
    expect(next.getLabelSections(feature)!.images![0]!.icon!.name).toBe('unknown');
    // As in MapLibre, the name of the first image is text when no sprite has any of the images.
    const other = createLabelLayer(
      {'text-field': textField},
      {spriteAtlases: [{...ATLAS, mapping: {}}]}
    );
    expect(other.getLabel(feature)).toBe('unknownA');
  });

  test('wait for the sprites', () => {
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const layout = {'text-field': ['format', 'A', {}, image('shield'), {}]};
    const getState = (spriteAtlases: SpriteAtlas[] | null | undefined) => {
      const layer = createLabelLayer(layout, {spriteAtlases});
      return [layer.getLabel(getFeature()), layer.getLabelUpdateTriggers().getText];
    };
    const [loading, loadingTrigger] = getState(null);
    expect(loading).toBeUndefined();
    const [loaded, loadedTrigger] = getState(SPRITES);
    expect(loaded).toBe(`A${I}`);
    const [other, otherTrigger] = getState([{...ATLAS, mapping: {}}]);
    expect(other).toBe('A');
    expect(new Set([loadingTrigger, loadedTrigger, otherTrigger]).size).toBe(3);
    // A style without sprites draws the text.
    expect(getState([])[0]).toBe('A');
    const [without, withoutTrigger] = getState(undefined);
    expect(without).toBe('A');
    expect(withoutTrigger).not.toBe(loadingTrigger);
  });

  test('have their own size at each integer zoom, and grow with the text between them', () => {
    const layout = {
      'text-field': ['format', 'A', {}, image('shield'), {}],
      'text-size': ['interpolate', ['linear'], ['zoom'], 8, 10, 9, 20]
    };
    const getImage = (zoom: number) => {
      const layer = createLabelLayer(layout, {zoom});
      const feature = getFeature();
      const {width} = layer.getLabelSections(feature)!.images![1]!;
      const size = layer.getLabelSize(feature) * layer.getSymbolSize('text').getScale(feature, zoom);
      return [width * size, layer.getLabelUpdateTriggers().getText];
    };
    expect(getImage(8)[0]).toBe(20);
    expect(getImage(8.5)[0]).toBe(30);
    expect(getImage(9)[0]).toBe(20);
    expect(getImage(8.5)[1]).toBe(getImage(8.25)[1]);
    expect(getImage(9)[1]).not.toBe(getImage(8.5)[1]);
    // Only the lines break as at the next integer zoom, where the image has a share of 1 em of the
    // text size of 20 pixels, and not of 2 ems.
    const textField = ['format', image('shield'), {}, 'A', {}];
    const getLabel = (maxWidth: number) =>
      createLabelLayer(
        {...layout, 'text-field': textField, 'text-max-width': maxWidth},
        {zoom: 8.5}
      ).getLabel(getFeature());
    expect(getLabel(1.5)).toBe(`${I}A`);
    expect(getLabel(1.4)).toBe(`${I}\nA`);
  });

  test('have one size at all zooms between two integer zooms', () => {
    const getImage = (textSize: unknown, zoom: number, state = {}) => {
      const layout = {'text-field': ['format', image('shield'), {}], 'text-size': textSize};
      const layer = createLabelLayer(layout, {zoom});
      bindStyleGlobalState(layer.props.styleLayer!, state);
      const {width} = layer.getLabelSections(getFeature())!.images![0]!;
      return {width, trigger: layer.getLabelUpdateTriggers().getText};
    };
    // Text that starts at a size of 0, or near it: 20 pixels at the size of the next integer zoom.
    for (const start of [0, 0.001]) {
      const growing = ['interpolate', ['linear'], ['zoom'], 8, start, 9, 20];
      expect(getImage(growing, 8.25)).toEqual(getImage(growing, 8.5));
      expect(getImage(growing, 8.5).width).toBe(1);
    }
    // Another global state is another size.
    const global = ['step', ['zoom'], ['number', ['global-state', 'size']], 9, 30];
    const [small, large] = [10, 20].map(size => getImage(global, 8, {size}));
    expect([small.width, large.width]).toEqual([2, 1]);
    expect(small.trigger).not.toBe(large.trigger);
    // The attributes of an image are finite at each text size.
    expect(getImage(1e-40, 8).width).toBe(0);
  });

  test('do not load glyphs', () => {
    const glyphs = createStore();
    const layout = {
      'text-field': ['format', 'A', {}, image('shield'), {}, 'B', {}],
      'text-font': ['Regular']
    };
    const layer = createLabelLayer(layout, {glyphs});
    expect([...layer.getLabelFontTexts(getFeature())]).toEqual([
      ['Regular', new Set(['A', 'B'])]
    ]);
    // The labels ask for their glyphs again when the sprites arrive.
    const loading = createLabelLayer(layout, {glyphs, spriteAtlases: null});
    expect(loading.getLabelFontTexts(getFeature()).size).toBe(0);
    expect(loading.getGlyphKey()).not.toBe(layer.getGlyphKey());
  });

  test('with an accent after them get no font and no code', () => {
    const glyphs = createStore();
    const bold = {'text-font': ['literal', ['Bold']]};
    const layer = createLabelLayer(
      {
        'text-field': ['format', 'A', {}, image('shield'), {}, '\u0301', bold, 'B', bold],
        'text-font': ['get', 'font']
      },
      {glyphs}
    );
    const feature = getFeature({font: ['Regular']});
    // The first two codes of the glyphs are those of the letters.
    expect(layer.getLabel(feature)).toBe(`\u{f0000}${I}\u{f0001}`);
    expect(encodeFontCharacter(glyphs, 'Regular', 'A')).toBe('\u{f0000}');
    expect(encodeFontCharacter(glyphs, 'Bold', 'B')).toBe('\u{f0001}');
    expect(layer.getLabelSections(feature)!.images!.map(Boolean)).toEqual([false, true, false]);
    expect([...layer.getLabelFontTexts(feature)]).toEqual([
      ['Regular', new Set(['A'])],
      ['Bold', new Set(['B'])]
    ]);
  });

  test('are one character between two clusters', () => {
    const [letter, family] = ['e\u0301', '👨\u200d👩\u200d👧'];
    for (const glyphs of [createStore(), null]) {
      const getLayer = (...texts: string[]) =>
        createLabelLayer(
          {
            'text-field': ['format', texts[0], {}, image('shield'), {}, texts[1], {}],
            'text-font': ['Regular']
          },
          {glyphs}
        );
      const layer = getLayer(letter, family);
      const label = layer.getLabel(getFeature())!;
      expect(Array.from(label)).toHaveLength(3);
      expect(decodeFontText(glyphs, label)).toBe(`${letter}${I}${family}`);
      const {images, scales} = layer.getLabelSections(getFeature())!;
      expect(images!.map(Boolean)).toEqual([false, true, false]);
      expect(scales).toEqual([1, 0, 1]);
      // Two characters of half an em, and an image of two ems.
      expect(layer.measureLabel(getFeature(), () => 0.5, 1.2)).toEqual([30, 12]);
      expect([...layer.getLabelFontTexts(getFeature())]).toEqual([
        ['Regular', new Set([letter, family])]
      ]);
      // Letters with points, from right to left.
      const hebrew = getLayer('ש\u05c1\u05b8ל', 'ו\u05b9ם');
      expect(decodeFontText(glyphs, hebrew.getLabel(getFeature())!)).toBe(
        `םו\u05b9${I}לש\u05c1\u05b8`
      );
      expect(hebrew.getLabelSections(getFeature())!.images!.map(Boolean)).toEqual([
        false,
        false,
        true,
        false,
        false
      ]);
    }
  });

  test('do not load a file of font-faces, but the letters beside them do', async () => {
    const pageFonts = new Set<{family: string}>();
    vi.stubGlobal('document', {fonts: pageFonts});
    vi.stubGlobal(
      'FontFace',
      class {
        constructor(readonly family: string) {}

        async load() {}
      }
    );
    const requests: string[] = [];
    const glyphs = createStore(url => {
      requests.push(url);
      return {url};
    });
    const file = (name: string, ...ranges: string[]) => ({
      url: `https://fonts.example/${name}.woff2`,
      'unicode-range': ranges
    });
    // An icon font has glyphs for the characters that stand for images.
    glyphs.setFontFaces({
      Regular: [file('icons', 'U+E000-F8FF', 'U+FFFF'), file('latin', 'U+0-FF')]
    });
    const layer = createLabelLayer(
      {
        'text-field': ['format', image('shield'), {}, 'A', {'font-scale': 2}],
        'text-font': ['Regular']
      },
      {glyphs}
    );
    const isReady = () => layer.hasLabelGlyphs([getFeature()], new Set());
    expect(isReady()).toBe(false);
    await vi.waitFor(() => expect(isReady()).toBe(true));
    expect(requests).toEqual(['https://fonts.example/latin.woff2']);
    expect([...pageFonts].map(({family}) => family)).toEqual([
      glyphs.getFontFamily('Regular', 0x41)
    ]);
    expect(layer.getLabel(getFeature())).toBe(`${I}A`);
    glyphs.finalize();
  });

  test('keep their colors, but a distance field has the color of the text', () => {
    const textField = [
      'format',
      'A',
      {'text-color': '#ff0000'},
      image('shield'),
      {'text-color': '#ff0000'},
      image('mark'),
      {}
    ];
    const layer = createLabelLayer(
      {'text-field': textField},
      {},
      {'text-color': 'rgba(0, 0, 255, 0.5)', 'text-opacity': 0.5}
    );
    const [text, shield, mark] = layer.getCharacterColors(getFeature()) as number[][];
    expect(text.map(Math.round)).toEqual([255, 0, 0, 128]);
    expect(shield.map(Math.round)).toEqual([255, 255, 255, 128]);
    expect(mark.map(Math.round)).toEqual([0, 0, 255, 64]);
  });

  test('take the accent that follows them, and move with right-to-left text', () => {
    const accent = createLabelLayer({'text-field': ['format', image('shield'), {}, '\u0301A', {}]});
    expect(accent.getLabel(getFeature())).toBe(`${I}A`);
    expect(accent.getLabelSections(getFeature())!).toMatchObject({
      scales: [0, 1],
      images: [{width: 2}, null]
    });
    // Two halves of a character stay apart, so each character keeps its section.
    const halves = ['format', '\ud83d', {}, image('missing-shield'), {}, '\ude00', {}, image('tall'), {}];
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const split = createLabelLayer({'text-field': halves});
    expect(split.getLabel(getFeature())).toBe(`\ufffd\ufffd${I}`);
    expect(split.getLabelSections(getFeature())!.images!.map(Boolean)).toEqual([false, false, true]);
    const joined = ['format', '\ud83d', {'font-scale': 2}, '\ude00', {}];
    expect(createLabelLayer({'text-field': joined}).getLabel(getFeature())).toBe('😀');
    const textField = ['format', 'אב', {}, image('shield'), {}, 'גד', {}];
    const hebrew = createLabelLayer({'text-field': textField});
    expect(hebrew.getLabel(getFeature())).toBe(`דג${I}בא`);
    expect(hebrew.getLabelSections(getFeature())!.images!.map(Boolean)).toEqual([
      false,
      false,
      true,
      false,
      false
    ]);
  });

  test('do not keep lines with the same text apart', () => {
    const layer = createLabelLayer({
      'text-field': ['format', image(['get', 'icon']), {}, ['get', 'name'], {}],
      'symbol-placement': 'line'
    });
    const getRoad = (properties: Record<string, unknown>, coordinates: number[][]) => ({
      geometry: {type: 'LineString', coordinates},
      properties
    });
    const getMerged = (name: string) =>
      layer.getMergedLines([
        getRoad({icon: 'shield', name}, [[0, 0], [1, 0]]),
        getRoad({icon: 'tall', name}, [[1, 0], [2, 0]])
      ]);
    expect(getMerged('Main')).toContain(null);
    // The text of a tile can have the character that stands for an image.
    const names = ['Main', `Main${IMAGE_CHARACTER}`, `Main${I}`].map(name => ({icon: 'shield', name}));
    const roads = names.map((road, i) => getRoad(road, [[i, 0], [i + 1, 0]]));
    expect(layer.getMergedLines(roads)).not.toContain(null);
    // As in MapLibre, lines with images alone stay apart.
    expect(getMerged('')).not.toContain(null);
    // An accent after an image is not drawn, but it is a part of the text.
    const accents = ['Main', '\u0301Main'].map((name, i) =>
      getRoad({icon: 'shield', name}, [[i, 0], [i + 1, 0]])
    );
    expect(layer.getMergedLines(accents)).not.toContain(null);
    // Without an image before it, the text loses its first space, or has another order of words.
    for (const [name, ...labels] of [
      [' Main', `${I} Main`, 'Main'],
      ['אב CD', `${I}בא CD`, 'CD בא']
    ]) {
      const parts = ['shield', ''].map((icon, i) => getRoad({icon, name}, [[i, 0], [i + 1, 0]]));
      expect(parts.map(road => layer.getLabel(road))).toEqual(labels);
      expect(layer.getMergedLines(parts)).toContain(null);
    }
  });
});

describe('layOutTextSections with images', () => {
  const mapping = {a: {advance: 10, anchorX: 4}, [I]: {advance: 99, anchorX: 9}};
  const options = {mapping, baselineOffset: 5, fontSize: 24, lineHeight: 30, anchor: 0};
  const icon = {atlas: ATLAS, name: 'shield', entry: IMAGE};
  const getSections = (images: (TextImage | null)[], alignment = 1): TextSections => ({
    scales: images.map(textImage => (textImage ? 0 : 1)),
    colors: images.map(() => null),
    fonts: images.map(() => null),
    alignments: images.map(() => alignment),
    images
  });
  const small: TextImage = {icon, width: 1, height: 0.5, pixel: 1 / 24};
  const large: TextImage = {icon, width: 1, height: 2, pixel: 1 / 24};

  test('puts the middle of an image beside the text, one pixel right and three down', () => {
    const getImageY = (alignment: number) =>
      layOutTextSections(`a${I}a`, getSections([null, small, null], alignment), options).y[1];
    const layout = layOutTextSections(`a${I}a`, getSections([null, small, null]), options);
    expect(layout.x).toEqual([4, 10 + 12 + 1, 10 + 24 + 4]);
    expect(layout.size).toEqual([44, 30]);
    // The em box starts 2 pixels above the line: 30 / 2 - 17.
    expect(layout.y).toEqual([20, -2 + 12 + 6 + 3, 20]);
    expect(getImageY(0)).toBe(-2 + 6 + 3);
    expect(getImageY(0.5)).toBe(-2 + 6 + 6 + 3);
  });

  test('makes the line of an image as high as the image', () => {
    const layout = layOutTextSections(`a${I}\na`, getSections([null, large, null, null]), options);
    // One em more than a line of text.
    expect(layout.size).toEqual([34, 30 + 24 + 30]);
    expect(layout.y).toEqual([24 + 22, 24 + 3, 0, 54 + 22]);
    const {scales, images} = getSections([null, large, null, null]);
    expect(getSectionsHeight(`a${I}\na`, scales, 1.25, images)).toBeCloseTo(3.5);
  });
});

// The last test of this file: the limit counts the names of all the tests.
test('missing images log at most 100 names', () => {
  const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
  for (let i = 0; i < 200; i++) {
    warnMissingIcon(`unknown-${i}`, 'text-field image');
  }
  expect(warn).toHaveBeenCalled();
  expect(warn.mock.calls.length).toBeLessThanOrEqual(100);
});
