// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {
  decodeFontCharacter,
  decodeFontText,
  encodeFontCharacter
} from '../src/font-characters';
import {getGlyphFontRenderer} from '../src/glyph-font-renderer';
import {GlyphStore} from '../src/glyph-store';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {layOutStyledText, orderBidirectionalText, wrapText} from '../src/text-layout';
import {getSectionsHeight, layOutTextSections} from '../src/text-sections';

const RED = [255, 0, 0, 1];

/** Creates a label layer, with or without label state, for accessor tests. */
function createLabelLayer(layout: Record<string, unknown>, paint: Record<string, unknown> = {}) {
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout, paint},
    zoom: 8
  } as any);
  layer.state = {labelData: []} as any;
  layer.getCharacterMeasurer = () => () => 0.5;
  return layer;
}

const FEATURE = {
  geometry: {type: 'Point', coordinates: [0, 0]},
  properties: {name: 'Paris', local: 'city', rtl: 'אב'}
};

const FORMAT = [
  'format',
  ['get', 'name'],
  {},
  '\n',
  {},
  ['get', 'local'],
  {'font-scale': 0.5, 'text-color': '#ff0000'}
];

describe('layOutStyledText', () => {
  const measure = () => 0.5;
  test.each([
    'Rue de la Paix et de la Concorde',
    'שלום (עולם) street 12',
    'a\nb  \n c',
    '東京都千代田区',
    'नई दिल्ली शָׁלוֹם 👨‍👩‍👧',
    ''
  ])('lays out %j as text without styles', text => {
    for (const maxWidth of [3, 10]) {
      const layout = layOutStyledText(text, maxWidth, measure);
      expect(layout.graphemes.join('')).toBe(wrapText(text, maxWidth, measure));
      expect(layout.sources).toHaveLength(layout.graphemes.length);
    }
    if (!text.includes('\n')) {
      const {graphemes} = layOutStyledText(text, null, measure);
      expect(graphemes.join('')).toBe(orderBidirectionalText(text));
    }
  });

  test.each(['A \n B', 'A\n\n B'])('ends a line of %j at CR and LF too, also without wrapping', text => {
    const getLines = (label: string, maxWidth: number | null) =>
      layOutStyledText(label, maxWidth, measure).graphemes.join('');
    for (const maxWidth of [null, 10]) {
      expect(getLines(text.replaceAll('\n', '\r\n'), maxWidth)).toBe(getLines(text, maxWidth));
    }
  });

  test('tells the source of each grapheme, also of reordered text and past the first plane', () => {
    expect(layOutStyledText('ab cd', 1, measure)).toEqual({
      graphemes: ['a', 'b', '\n', 'c', 'd'],
      sources: [0, 1, -1, 3, 4]
    });
    expect(layOutStyledText('😀 אב', null, measure).sources).toEqual([0, 1, 3, 2]);
    expect(layOutStyledText('दि שָׁל', null, measure)).toEqual({
      graphemes: ['दि', ' ', 'ל', 'שָׁ'],
      sources: [0, 1, 3, 2]
    });
    // Two letters that a joiner makes one cluster keep their order, as in MapLibre.
    expect(layOutStyledText('אב\u200dג', null, measure)).toEqual({
      graphemes: ['ב\u200dג', 'א'],
      sources: [1, 0]
    });
  });
});

describe('format expressions in text-field', () => {
  test('keep the size and the color of each character', () => {
    const layer = createLabelLayer({'text-field': FORMAT}, {'text-opacity': 0.5});
    expect(layer.getLabel(FEATURE)).toBe('Paris\ncity');
    const sections = layer.getLabelSections(FEATURE)!;
    expect(sections.scales).toEqual([1, 1, 1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5]);
    expect(sections.colors.slice(6)).toEqual([RED, RED, RED, RED]);
    const colors = layer.getCharacterColors(FEATURE) as number[][];
    expect(colors).toHaveLength(10);
    expect(colors[0].slice(0, 3)).toEqual([0, 0, 0]);
    expect(colors[9].slice(0, 3)).toEqual([255, 0, 0]);
    expect(colors[9][3]).toBeCloseTo(colors[0][3]);
  });

  test('keep the colors of the sections with a text-color that depends on the zoom', () => {
    const paint = {
      'text-color': ['step', ['zoom'], '#000000', 8, '#0000ff'],
      'text-opacity': ['step', ['zoom'], 1, 8, 0.5]
    };
    const layer = createLabelLayer({'text-field': FORMAT}, paint);
    const colors = layer.getCharacterColors(FEATURE) as number[][];
    expect([colors[0], colors[9]]).toEqual([
      [0, 0, 255, 255],
      [255, 0, 0, 255]
    ]);
    expect(layer.getLabelUpdateTriggers().getColor).toMatch(/^8/);
    // The shaders have one color for all characters. They take the opacity only.
    const uniforms = layer.getSymbolPaint('text')!.getUniforms(8);
    expect(uniforms).toMatchObject({color: [0, 0, 0, -1], opacity: 0.5});
    const plain = createLabelLayer({'text-field': ['format', ['get', 'name'], {}]}, paint);
    expect(plain.getLabelColor(FEATURE)).toEqual([0, 0, 0, 255]);
    expect(plain.getSymbolPaint('text')!.getUniforms(8).color).toEqual([0, 0, 1, 1]);
  });

  test('measure the label by the sizes of its characters', () => {
    const layer = createLabelLayer({'text-field': FORMAT, 'text-size': 10});
    // Paris: 5 characters of half an em. The lines: 1.2 and 0.6 ems.
    const [width, height] = layer.measureLabel(FEATURE, () => 0.5, 1.2);
    expect(width).toBeCloseTo(25);
    expect(height).toBeCloseTo(18);
  });

  test('stay valid with any value of the feature', () => {
    const textField = [
      'format',
      'A',
      {'font-scale': ['get', 'zero'], 'text-color': '#ff0000', 'vertical-align': ['get', 'align']}
    ];
    const layer = createLabelLayer({'text-field': textField});
    const feature = {...FEATURE, properties: {zero: 0, align: 'constructor'}};
    // As in MapLibre, a size of 0 is the default, and so is an unknown alignment.
    expect(layer.getLabelSections(feature)).toMatchObject({scales: [1], alignments: [1]});
  });

  test('trim each line of a label along a line, and any whitespace', () => {
    const lines = ['format', 'A ', {'font-scale': 2}, '\nB', {}];
    const line = createLabelLayer({'text-field': lines, 'symbol-placement': 'line-center'});
    expect(line.getLabel(FEATURE)).toBe('A\nB');
    const space = ['format', 'A', {}, '\u00a0', {'font-scale': 2}];
    expect(createLabelLayer({'text-field': space}).getLabel(FEATURE)).toBe('A');
  });

  test('keep empty lines where every size is the default, and ignore infinite sizes', () => {
    const lines = createLabelLayer({
      'text-field': ['format', '\nA\n\nB', {'font-scale': ['get', 'one']}],
      'text-size': 10
    });
    const feature = {...FEATURE, properties: {one: 1}};
    expect(lines.getLabel(feature)).toBe('\nA\n\nB');
    expect(lines.getLabelSections(feature)).toBeNull();
    const infinite = createLabelLayer({
      'text-field': ['format', 'A', {'font-scale': ['/', 1, ['get', 'zero']], 'text-color': 'red'}]
    });
    expect(infinite.getLabelSections({...FEATURE, properties: {zero: 0}})!.scales).toEqual([1]);
  });

  test('give joined letters without marks one style', () => {
    const textField = ['format', '\u1100', {}, '\u1161', {'font-scale': 2}];
    expect(createLabelLayer({'text-field': textField}).getLabelSections(FEATURE)!.scales).toEqual([
      1
    ]);
  });

  test('give an accent the style of its letter, and keep an empty first line', () => {
    const accent = ['format', 'a', {}, '\u0301', {'font-scale': 2}, 'b', {'text-color': '#ff0000'}];
    expect(
      createLabelLayer({'text-field': accent}).getLabelSections(FEATURE)!.scales
    ).toEqual([1, 1]);
    const empty = ['format', ['get', 'missing'], {}, '\n', {}, 'B', {'text-color': '#ff0000'}];
    expect(createLabelLayer({'text-field': empty}).getLabel(FEATURE)).toBe('\nB');
    const blank = ['format', ' \n', {'text-color': '#ff0000'}];
    expect(createLabelLayer({'text-field': blank}).getLabel(FEATURE)).toBeUndefined();
  });

  test('shape Arabic letters in each section, with and without sizes', () => {
    const textField = ['format', 'ل', {}, 'ا', {'font-scale': ['get', 'scale']}];
    const layer = createLabelLayer({'text-field': textField});
    const getLabel = (scale: number) =>
      layer.getLabel({...FEATURE, properties: {scale}} as any);
    expect(getLabel(1)).toBe(getLabel(1.2));
  });

  test('follow a text-field edited in place', () => {
    const textField: unknown[] = ['get', 'name'];
    expect(createLabelLayer({'text-field': textField}).getLabelSections(FEATURE)).toBeNull();
    textField.splice(0, 2, 'format', 'B', {'font-scale': 2});
    expect(createLabelLayer({'text-field': textField}).getLabelSections(FEATURE)!.scales).toEqual([2]);
  });

  test('are laid out about their middle with variable anchors', () => {
    const layout = {'text-field': FORMAT, 'text-variable-anchor': ['top']};
    expect(createLabelLayer(layout).getLabelSections(FEATURE)!.isCentered).toBe(true);
    expect(createLabelLayer({'text-field': FORMAT}).getLabelSections(FEATURE)!.isCentered).toBe(false);
  });

  test('fit on a line by their widest line', () => {
    const layer = createLabelLayer({
      'text-field': ['format', 'A', {'font-scale': 2}, '\nB', {}],
      'text-size': 24,
      'symbol-placement': 'line-center'
    });
    layer.getLinePlacementScale = () => ({
      zoom: 8,
      tileZoom: 8,
      tileSize: 512,
      splitLevels: 0,
      overscaling: 1
    });
    // The first line is 24 pixels wide, and both lines together 36.
    const line = {
      geometry: {type: 'LineString', coordinates: [[0.5, 0.5], [0.5 + 30 / 512, 0.5]]},
      properties: {}
    };
    const context = {
      measureText: (text: string, scales?: number[]) =>
        Array.from(text).reduce((sum, _, i) => sum + 0.5 * (scales?.[i] ?? 1), 0),
      isWrittenDown: false,
      placed: new Map()
    };
    expect(
      layer.getLineLabelPlacements(line, false, 'line-center', undefined, context)
    ).toHaveLength(1);
  });

  test('move the styles with right-to-left text', () => {
    const textField = ['format', 'x ', {}, ['get', 'rtl'], {'font-scale': 2}];
    const layer = createLabelLayer({'text-field': textField});
    expect(layer.getLabel(FEATURE)).toBe('x בא');
    expect(layer.getLabelSections(FEATURE)!.scales).toEqual([1, 1, 2, 2]);
  });

  test('transform each section, whose length may change', () => {
    const textField = ['format', 'ß', {}, 'a', {'font-scale': 2}];
    const layer = createLabelLayer({'text-field': textField, 'text-transform': 'uppercase'});
    expect(layer.getLabel(FEATURE)).toBe('SSA');
    expect(layer.getLabelSections(FEATURE)!.scales).toEqual([1, 1, 2]);
  });

  test('without sizes and colors, and other expressions, have no sections', () => {
    const plain = createLabelLayer({'text-field': ['format', ['get', 'name'], {}]});
    expect(plain.getLabel(FEATURE)).toBe('Paris');
    expect(plain.getLabelSections(FEATURE)).toBeNull();
    const color = createLabelLayer({'text-field': ['get', 'name']}).getCharacterColors(FEATURE);
    expect(Array.isArray((color as number[][])[0])).toBe(false);
  });
});

describe('text-font of labels and sections', () => {
  const createStore = () =>
    new GlyphStore({
      url: 'https://glyphs.example/{fontstack}/{range}.pbf',
      fetch: (async () => new Response(new ArrayBuffer(0))) as any
    });

  test('gives characters of another font stack codes of their own', () => {
    const store = createStore();
    const code = encodeFontCharacter(store, 'Bold', 'A');
    expect(code).not.toBe('A');
    expect(encodeFontCharacter(store, 'Bold', 'A')).toBe(code);
    expect(encodeFontCharacter(store, 'Italic', 'A')).not.toBe(code);
    expect(encodeFontCharacter(store, 'Bold', '\n')).toBe('\n');
    expect(decodeFontCharacter(store, 'Regular', code)).toEqual({fontStack: 'Bold', character: 'A'});
    expect(decodeFontText(store, `B${code}`)).toBe('BA');
    // A cluster has one code. So has a private character of a tile, which does not stand for `A`.
    for (const grapheme of ['a\u0301', '👨‍👩‍👧', code]) {
      const other = encodeFontCharacter(store, 'Bold', grapheme);
      expect(Array.from(other)).toHaveLength(1);
      expect(other).not.toBe(code);
      expect(decodeFontText(store, other)).toBe(grapheme);
    }
    // The labels in CSS fonts have codes too.
    const css = encodeFontCharacter(null, '', 'a\u0301');
    expect(decodeFontText(null, `${css}b`)).toBe('a\u0301b');
  });

  test('keeps one character for each grapheme once every code is taken', () => {
    const store = createStore();
    const count = 0x10fffd - 0xf0000 + 1;
    for (let i = 0; i < count; i++) {
      encodeFontCharacter(store, `Stack ${i >> 12}`, String.fromCodePoint(0x10000 + (i & 0xfff)));
    }
    expect(encodeFontCharacter(store, 'New stack', 'A')).toBe('A');
    expect(encodeFontCharacter(store, 'New stack', 'a\u0301')).toBe('a');
    const first = encodeFontCharacter(store, 'Stack 0', '\u{10000}');
    expect(encodeFontCharacter(store, 'New stack', first)).toBe('\uffff');
    expect(decodeFontCharacter(store, '', first).fontStack).toBe('Stack 0');
  });

  test('joins and spaces lines by their names, not by their fonts', () => {
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      glyphs: createStore(),
      zoom: 8,
      styleLayer: {
        layout: {
          'text-font': ['get', 'font'],
          'text-field': ['get', 'name'],
          'symbol-placement': 'line'
        }
      }
    } as any);
    layer.state = {labelData: []} as any;
    const road = (font: string, coordinates: number[][]) => ({
      geometry: {type: 'LineString', coordinates},
      properties: {font: [font], name: 'Main'}
    });
    const [first, second] = layer.getMergedLines([
      road('Regular', [[0, 0], [1, 0]]),
      road('Bold', [[1, 0], [2, 0]])
    ]);
    expect([first, second]).toContain(null);
  });

  test('tells which characters of an atlas still have their glyphs', async () => {
    const store = createStore();
    const renderer = getGlyphFontRenderer(store, 'Regular');
    const bold = encodeFontCharacter(store, 'Bold', 'A');
    expect(renderer.hasCharacter(bold)).toBe(false);
    await store.load('Bold', ['A']);
    // Only while a layer uses the font stack, also for glyphs drawn with the browser's fonts.
    const local = encodeFontCharacter(store, 'Bold', '漢');
    expect(renderer.hasCharacter(local)).toBe(false);
    const owner = {};
    store.retain(owner, 'Bold');
    expect(renderer.hasCharacter(local)).toBe(true);
    expect(renderer.hasCharacter(bold)).toBe(true);
    expect(renderer.hasCharacter('A')).toBe(false);
  });

  test('makes the text again for another glyph store, whose codes are others', () => {
    const getTrigger = (glyphs: GlyphStore, font: unknown = ['Regular']) =>
      new MVTLabelLayer({
        id: 'labels',
        config: {labels: true},
        glyphs,
        zoom: 8,
        styleLayer: {layout: {'text-field': 'A', 'text-font': font}}
      } as any).getLabelUpdateTriggers().getText;
    const [first, second] = [createStore(), createStore()];
    expect(getTrigger(first, ['get', 'font'])).not.toBe(getTrigger(second, ['get', 'font']));
    // The clusters of a label have codes too.
    expect(getTrigger(first)).not.toBe(getTrigger(second));
    expect(getTrigger(first)).toBe(getTrigger(first));
  });

  test('keeps private characters for a CSS font', () => {
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      zoom: 8,
      styleLayer: {layout: {'text-field': ['get', 'name']}}
    } as any);
    const feature = {...FEATURE, properties: {name: 'a\u{f0000}'}};
    expect(layer.getUnwrappedLabelText(feature)).toBe('a\u{f0000}');
    expect(decodeFontText(null, layer.getLabel(feature)!)).toBe('a\u{f0000}');
  });

  test('does not draw private characters of a tile as those of a font', () => {
    const store = createStore();
    const code = encodeFontCharacter(store, 'Bold', 'X');
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      glyphs: store,
      zoom: 8,
      styleLayer: {layout: {'text-field': ['get', 'name'], 'symbol-placement': 'line'}}
    } as any);
    const [, character] = layer.getLabel({...FEATURE, properties: {name: `a${code}`}} as any)!;
    expect(character).not.toBe(code);
    expect(decodeFontCharacter(store, '', character)).toEqual({
      fontStack: layer.getFontStack(),
      character: code
    });
  });

  test('loads and draws each label and section in its own font stack', () => {
    const store = createStore();
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      glyphs: store,
      zoom: 8,
      styleLayer: {
        layout: {
          'text-font': ['get', 'font'],
          'text-field': ['format', 'A', {}, 'B', {'text-font': ['literal', ['Italic']]}]
        }
      }
    } as any);
    layer.getCharacterMeasurer = () => () => 0.5;
    const [first, second] = ['Regular', 'Bold'].map(font => ({
      ...FEATURE,
      properties: {font: [font]}
    }));
    layer.state = {labelData: [first]} as any;
    // The font of the layer, and the codes, do not depend on which label is first.
    const text = layer.getLabel(second);
    layer.state = {labelData: [second]} as any;
    expect(layer.getFontStack()).toBe('');
    expect(layer.getLabel(second)).toBe(text);
    expect([...layer.getLabelFontTexts(second)]).toEqual([
      ['Bold', new Set(['A'])],
      ['Italic', new Set(['B'])]
    ]);
    const getFonts = (feature: any) =>
      Array.from(layer.getLabel(feature)!, c => decodeFontCharacter(store, 'Regular', c).fontStack);
    expect(getFonts(first)).toEqual(['Regular', 'Italic']);
    expect(getFonts(second)).toEqual(['Bold', 'Italic']);
  });

  test('loads the characters of sections that are a cluster only without the text between', () => {
    const bold = {'text-font': ['literal', ['Bold']]};
    const layer = createLabelLayer({
      'text-font': ['Regular'],
      'text-field': ['format', '🇫', bold, 'X', {}, '🇷', bold]
    });
    expect([...layer.getLabelFontTexts(FEATURE)]).toEqual([
      ['Bold', new Set(['🇫', '🇷'])],
      ['Regular', new Set(['X'])]
    ]);
  });

  test('loads the characters of labels with a very long text', () => {
    // More different characters than a call can have arguments.
    const text = Array.from({length: 200_000}, (_, i) => String.fromCodePoint(0x10000 + i)).join('');
    const layer = createLabelLayer({
      'text-font': ['Regular'],
      'text-field': ['format', 'A', {}, ['get', 'name'], {'text-font': ['literal', ['Bold']]}]
    });
    const loads = new Map<string, Iterable<string>>();
    const load = (fontStack: string, texts: Iterable<string>) => {
      loads.set(fontStack, texts);
      return null;
    };
    const glyphs: any = {retain: () => true, hasGlyphs: () => false, load};
    layer.props = {...layer.props, glyphs};
    const long = {...FEATURE, properties: {name: text}};
    // The texts of the second label are added to those of the first, each one time.
    expect(layer.hasLabelGlyphs([long, {...long}], new Set())).toBe(false);
    expect([...loads.keys()]).toEqual(['Regular', 'Bold']);
    expect([...loads.get('Regular')!]).toEqual(['A']);
    expect([...loads.get('Bold')!].length).toBeGreaterThan(190_000);
    expect([...loads.get('Bold')!].length).toBeLessThan(200_001);
  });
});

describe('layOutTextSections', () => {
  const mapping = {a: {advance: 10, anchorX: 4}};
  const options = {mapping, baselineOffset: 5, fontSize: 24, lineHeight: 30, anchor: 0};
  const layOut = (text: string, scales: number[], alignment = 1) =>
    layOutTextSections(
      text,
      {scales, colors: scales.map(() => null), fonts: [], alignments: scales.map(() => alignment)},
      options
    );

  test('lays out characters of one size as TextLayer', () => {
    // The baseline: the middle of the line and the baseline offset.
    expect(layOut('a\naa', [1, 1, 1, 1])).toMatchObject({y: [20, 0, 50, 50], size: [20, 60]});
    expect(layOut('aa', [1, 1]).x).toEqual([4, 14]);
  });

  test('makes a line as high as its largest section, and aligns the em boxes', () => {
    const layout = layOut('aa', [2, 1]);
    expect(layout.size).toEqual([30, 60]);
    expect(layout.x).toEqual([8, 24]);
    // The em boxes start at the top of the line, and the ascent is 22: 17 and the offset of 5.
    expect(layout.y).toEqual([44, 46]);
    expect(layOut('aa', [2, 1], 0).y).toEqual([44, 22]);
    expect(layOut('aa', [2, 1], 0.5).y).toEqual([44, 34]);
    // A second line half as high: MapLibre centers two whole lines on the point.
    const sections = {scales: [1, 1, 0.5], colors: [null, null, null], fonts: [], alignments: [1, 1, 1]};
    const centered = layOutTextSections('a\na', sections, {...options, anchor: 0.5});
    expect(centered.size).toEqual([10, 45]);
    expect(centered.y[0]).toBe(20 - 7.5);
    expect(getSectionsHeight('a\n\na', [2, 1, 1, 0.5], 1.2)).toBeCloseTo(4.2);
  });
});
