// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A style edit, or an application, can change the extensions of a layer that deck.gl keeps. deck.gl
// adds the attributes of an extension only to a new layer, and keeps those of a removed one.
import {type Layer, LayerExtension, log, WebMercatorViewport} from '@deck.gl/core';
import {DataFilterExtension, MaskExtension} from '@deck.gl/extensions';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LineOffsetExtension} from '../src/line-offset-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {packNextLinePaint, ZoomPaintExtension} from '../src/zoom-paint-extension';

const device = new NullDevice({});
const viewport = new WebMercatorViewport({width: 256, height: 256, longitude: 0, latitude: 0, zoom: 10});

const DATA = [
  {path: [[0, 0], [0.1, 0], [0.1, 0.3]], blur: 2, filter: 5, kind: 'road'},
  {path: [[0, 0.1], [0.2, 0.2]], blur: 4, filter: 6, kind: 'river'}
];

type Variant = {extensions: LayerExtension[]; props?: Record<string, unknown>};

const DASHES = {getLineDash: [3, 1]};
/** The offset, the gap and the blur, in pixels. */
const OFFSET = {getOffset: [5, 4, 2]};
/** The paint of each feature at the next zoom step. */
const COMPOSITE = {
  getNextLinePaint: (row: (typeof DATA)[0]) =>
    packNextLinePaint(3, row.filter, [1, row.blur, 0.5], [1, 2, 3, 255])
};
const PATTERN_IMAGE = {x: 1, y: 2, width: 16, height: 8};
const PATTERN = {
  linePatternMapping: {stripes: PATTERN_IMAGE},
  getLinePattern: 'stripes',
  getLinePatternWidth: 6
};

/** The sets of extensions that a line layer of a basemap can have. */
const VARIANTS: Record<string, Variant> = {
  'no extension': {extensions: []},
  'zoom paint': {extensions: [new ZoomPaintExtension()], props: {getStylePart: 3}},
  'the zoom paint of one style layer': {extensions: [new ZoomPaintExtension({singleStyle: true})]},
  'the zoom paint of features': {
    extensions: [new ZoomPaintExtension({composite: true})],
    props: COMPOSITE
  },
  'a constant blur': {extensions: [new LineBlurExtension()], props: {getBlur: 3}},
  'the blur of features': {
    extensions: [new LineBlurExtension({perFeature: true})],
    props: {getBlur: (row: (typeof DATA)[0]) => row.blur}
  },
  dashes: {extensions: [new LineDashExtension()], props: DASHES},
  'a gradient': {extensions: [new LineGradientExtension()]},
  'dashes and a gradient': {
    extensions: [new LineDashExtension(), new LineGradientExtension()],
    props: DASHES
  },
  'an offset': {extensions: [new LineOffsetExtension({offset: true})], props: OFFSET},
  'an offset with dashes': {
    extensions: [new LineOffsetExtension({offset: true}), new LineDashExtension()],
    props: {...DASHES, ...OFFSET}
  },
  'an offset with dashes and a gradient': {
    extensions: [
      new LineOffsetExtension({offset: true}),
      new LineDashExtension(),
      new ZoomPaintExtension({singleStyle: true}),
      new LineGradientExtension()
    ],
    props: {...DASHES, ...OFFSET}
  },
  'an offset with dashes and the zoom paint of features': {
    extensions: [
      new LineOffsetExtension({offset: true}),
      new LineDashExtension(),
      new ZoomPaintExtension({composite: true})
    ],
    props: {...DASHES, ...OFFSET, ...COMPOSITE}
  },
  'dashes, the blur of features and the zoom paint of features': {
    extensions: [
      new LineDashExtension(),
      new ZoomPaintExtension({composite: true}),
      new LineBlurExtension({perFeature: true})
    ],
    props: {...DASHES, ...COMPOSITE, getBlur: (row: (typeof DATA)[0]) => row.blur}
  },
  'dashes and a gradient with the zoom paint of features': {
    extensions: [new LineDashExtension(), new ZoomPaintExtension({composite: true}), new LineGradientExtension()],
    props: {...DASHES, ...COMPOSITE}
  },
  'a pattern': {extensions: [new LinePatternExtension()], props: PATTERN},
  'an offset with a pattern and the zoom paint of features': {
    extensions: [
      new LineOffsetExtension({offset: true}),
      new ZoomPaintExtension({composite: true}),
      new LinePatternExtension()
    ],
    props: {...PATTERN, ...OFFSET, ...COMPOSITE}
  },
  'a pattern with the fade of features': {
    extensions: [new LinePatternExtension({perFeatureFade: true})],
    props: {...PATTERN, getLinePatternFades: (row: (typeof DATA)[0]) => [row.blur, 1, row.filter, 2]}
  },
  'the filter of an application': {
    extensions: [new DataFilterExtension({filterSize: 1}), new MaskExtension()],
    props: {getFilterValue: (row: (typeof DATA)[0]) => row.filter, maskId: 'mask'}
  },
  'the categories of an application': {
    extensions: [new DataFilterExtension({filterSize: 0, categorySize: 1})],
    props: {getFilterCategory: (row: (typeof DATA)[0]) => row.kind, filterCategories: ['river']}
  }
};

const getProps = ({extensions, props}: Variant) => ({
  id: 'line',
  data: DATA,
  getPath: (row: (typeof DATA)[0]) => row.path,
  getWidth: 2,
  extensions,
  ...props
});

/** The attributes of one layer, and their values for each vertex, after each variant in turn. */
function getAttributes(...variants: Variant[]): Record<string, unknown> {
  let result: Record<string, unknown> = {};
  testLayer({
    Layer: DrapedPathLayer as any,
    device,
    viewport,
    draw: false,
    onError: error => {
      throw error;
    },
    testCases: variants.map((variant, index) => ({
      title: `variant ${index}`,
      // Not `updateProps`: a style edit replaces all props.
      props: getProps(variant),
      onAfterUpdate: ({layer}: {layer: any}) => {
        const attributes = Object.entries<any>(layer.getAttributeManager().getAttributes());
        result = Object.fromEntries(
          attributes.map(([name, {size, value, isConstant, settings}]) => [
            name,
            {
              inputs: Object.keys(settings.shaderAttributes ?? {}),
              values: Array.from(
                {length: layer.getNumInstances() * size},
                (_, index) => value[isConstant ? index % size : index]
              )
            }
          ])
        );
      }
    })) as any
  });
  return result;
}

describe('the attributes of the extensions of a path layer', () => {
  const names = Object.keys(VARIANTS);
  test.each(names)('are those of a new layer after an edit to %s', name => {
    const expected = getAttributes(VARIANTS[name]);
    for (const previous of names) {
      expect(getAttributes(VARIANTS[previous], VARIANTS[name]), `from ${previous}`).toEqual(expected);
    }
  });

  test.each(names)('come from props that deck.gl accepts in its debug mode, with %s', name => {
    const layer = new DrapedPathLayer(getProps(VARIANTS[name]) as any);
    expect(() => layer.validateProps()).not.toThrow();
  });

  test.each<[string, string, unknown]>([
    ['dashes', 'getLineDash', [5, 2]],
    ['dashes and a gradient', 'getLineDash', [5, 2]],
    ['dashes and a gradient', 'getLineClip', [0.25, 0.5]],
    ['a gradient', 'getLineClip', [0.25, 0.5]],
    ['a pattern', 'getLinePatternWidth', 9],
    ['an offset', 'getOffset', [5, 4, 3]]
  ])('of %s follow another constant %s', (name, prop, value) => {
    const {extensions, props} = VARIANTS[name];
    // deck.gl compares only the triggers that the new props have.
    const getVariant = (accessor: unknown, trigger?: string) => ({
      extensions,
      props: {...props, [prop]: accessor, updateTriggers: {[prop]: trigger}}
    });
    const before = getVariant(props?.[prop] ?? [0, 1]);
    const constant = getVariant(value);
    const perFeature = getVariant(() => value, 'per feature');
    const expected = getAttributes(constant);
    expect(expected).not.toEqual(getAttributes(before));
    expect(getAttributes(before, constant)).toEqual(expected);
    expect(getAttributes(before, perFeature)).toEqual(expected);
    expect(getAttributes(perFeature, before)).toEqual(getAttributes(before));
  });

  test('of a pattern follow another image, also in another place of the atlas', () => {
    const {extensions, props} = VARIANTS['a pattern'];
    const getVariant = (name: string, mapping: Record<string, typeof PATTERN_IMAGE>) => ({
      extensions,
      props: {...props, linePatternMapping: mapping, getLinePattern: name}
    });
    const before = getVariant('stripes', {stripes: PATTERN_IMAGE});
    for (const after of [
      getVariant('dots', {dots: {x: 3, y: 4, width: 8, height: 8}}),
      getVariant('stripes', {stripes: {...PATTERN_IMAGE, x: 19}})
    ]) {
      const expected = getAttributes(after);
      expect(expected).not.toEqual(getAttributes(before));
      expect(getAttributes(before, after)).toEqual(expected);
    }
  });

  test('of a pattern follow the images that the features fade from to another atlas', () => {
    const {extensions, props} = VARIANTS['a pattern with the fade of features'];
    const getVariant = (x: number) => ({
      extensions,
      props: {
        ...props,
        linePatternMapping: {stripes: {...PATTERN_IMAGE, x}},
        getLinePatternFades: () => [x, 1, x, 1]
      }
    });
    expect(getAttributes(getVariant(1), getVariant(19))).toEqual(getAttributes(getVariant(19)));
  });
});

describe('the attribute of a pattern', () => {
  const IMAGES = {
    // 9 by 3 pixels at the end of a sprite of more than 4096 pixels.
    dots: {x: 4095, y: 4094, width: 9, height: 3},
    sprite: {x: 0, y: 0, width: 4096, height: 4096},
    outside: {x: 4096, y: 0, width: 16, height: 8}
  };
  /** The values of the first segment, which is 0.1 degrees long. */
  const getValues = (getLinePattern: string) => {
    const props = {...PATTERN, linePatternMapping: IMAGES, getLinePattern};
    const attributes = getAttributes({extensions: [new LinePatternExtension()], props});
    const {instanceLinePatterns} = attributes as Record<string, {values: number[]}>;
    return instanceLinePatterns.values.slice(0, 4);
  };
  const LENGTH = (0.1 / 360) * 512;

  test('holds the repeats at the ends of a segment, and the place and the size of the image', () => {
    const [start, end, position, size] = getValues('dots');
    expect(start).toBe(0);
    // The image is three times as long as the line is wide.
    expect(end).toBeCloseTo(LENGTH / (3 * PATTERN.getLinePatternWidth), 7);
    // The attribute has 32-bit numbers. They hold both values exactly.
    expect([position % 4096, Math.floor(position / 4096)]).toEqual([4095, 4094]);
    expect([(size % 4096) + 1, Math.floor(size / 4096) + 1]).toEqual([9, 3]);
    // An image can fill a sprite of 4096 pixels.
    const [, , , spriteSize] = getValues('sprite');
    expect([(spriteSize % 4096) + 1, Math.floor(spriteSize / 4096) + 1]).toEqual([4096, 4096]);
  });

  test.each([
    ['is missing', 'missing', false],
    ['is past the first 4096 pixels of its sprite', 'outside', true]
  ])('has a height of 0 for an image that %s', (_name, image, warns) => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const [start, end, , size] = getValues(image);
    const messages = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();
    expect([start, end, Math.floor(size / 4096) + 1]).toEqual([0, 0, 0]);
    expect(messages.some(message => message.includes('"outside"'))).toBe(warns);
  });
});

describe('the vertex attributes of a path layer', () => {
  const FILTER = new DataFilterExtension({filterSize: 1});
  /** Adds an attribute with two inputs. */
  class PairExtension extends LayerExtension {
    static extensionName = 'PairExtension';

    initializeState(this: Layer) {
      this.getAttributeManager()!.addInstanced({
        pair: {size: 2, accessor: 'getPath', update: () => {}, shaderAttributes: {pairEnd: {size: 1, elementOffset: 1}}}
      });
    }

    getShaders() {
      const plugin = {name: 'pair', vertexInputs: {pair: 'vec2<f32>' as const, pairEnd: 'f32' as const}};
      return {plugins: [plugin]};
    }
  }
  const PAIR = new PairExtension();
  /** Adds an attribute for another model, as a `DataFilterExtension` that counts the items. */
  class CountExtension extends LayerExtension {
    static extensionName = 'CountExtension';

    initializeState(this: Layer) {
      // The shader of deck.gl has a local variable with this name.
      this.getAttributeManager()!.add({pathLength: {size: 1, accessor: 'getPath', update: () => {}}});
    }
  }
  const COUNT = new CountExtension();
  const PATTERN_WITH_OFFSET = {
    extensions: [new LineOffsetExtension({offset: true}), new LinePatternExtension()],
    props: {...PATTERN, ...OFFSET}
  };
  const DASHES_WITH_OFFSET_AND_GRADIENT = VARIANTS['an offset with dashes and a gradient'];
  /** The warnings for a layer with these extensions on a device with 16 vertex attributes. */
  const getWarnings = ({extensions, props}: Variant, ...others: LayerExtension[]) => {
    expect(device.limits.maxVertexAttributes).toBe(16);
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    getAttributes({extensions: [...extensions, ...others], props: {...props, getFilterValue: 1}});
    const messages = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();
    return messages;
  };

  test.each(Object.keys(VARIANTS))('fit with %s', name => {
    expect(getWarnings(VARIANTS[name])).toEqual([]);
  });

  test('leave one for a filter of the application, except with dashes, an offset and a gradient', () => {
    expect(getWarnings(VARIANTS['the zoom paint of features'], FILTER)).toEqual([]);
    expect(getWarnings(PATTERN_WITH_OFFSET, FILTER)).toEqual([]);
    expect(getWarnings(VARIANTS['a pattern with the fade of features'], FILTER)).toEqual([]);
    expect(getWarnings(VARIANTS['an offset with dashes'], FILTER)).toEqual([]);
    expect(getWarnings(DASHES_WITH_OFFSET_AND_GRADIENT, FILTER)).toEqual([
      expect.stringContaining('The lines of "line" need 17 vertex attributes. This device has 16')
    ]);
  });

  test('of a pattern give that of the fade of features to the other extensions', () => {
    const {extensions, props} = VARIANTS['a pattern with the fade of features'];
    const withOffset = {
      extensions: [new LineOffsetExtension({offset: true}), ...extensions],
      props: {...props, ...OFFSET}
    };
    const withOffsetAndZoomPaint = {
      extensions: [
        new LineOffsetExtension({offset: true}),
        new ZoomPaintExtension({composite: true}),
        ...extensions
      ],
      props: {...props, ...OFFSET, ...COMPOSITE}
    };
    const RANGE_AND_CATEGORY_FILTER = new DataFilterExtension({filterSize: 1, categorySize: 1});
    const FADES = 'instanceLinePatternFades';
    for (const [variant, others, hasFades] of [
      [{extensions, props}, [], true],
      [{extensions, props}, [FILTER], true],
      [{extensions, props}, [FILTER, COUNT], true],
      [{extensions, props}, [RANGE_AND_CATEGORY_FILTER], false],
      [{extensions, props}, [PAIR], false],
      [withOffset, [], true],
      [withOffset, [FILTER], false],
      [withOffsetAndZoomPaint, [], false]
    ] as const) {
      expect(getWarnings(variant, ...others)).toEqual([]);
      const filterProps = {getFilterValue: 1, getFilterCategory: 1};
      const filtered = {
        extensions: [...variant.extensions, ...others],
        props: {...variant.props, ...(others.length ? filterProps : {})}
      };
      const names = Object.keys(getAttributes(filtered));
      expect(names).toContain('instanceLinePatterns');
      expect(names.includes(FADES), names.join()).toBe(hasFades);
      // The attribute comes back without the filter.
      const hasRoom = variant !== withOffsetAndZoomPaint;
      expect(Object.keys(getAttributes(filtered, variant)).includes(FADES)).toBe(hasRoom);
    }
  });

  test('do not include one that the shader has no input for', () => {
    expect(getWarnings(DASHES_WITH_OFFSET_AND_GRADIENT, COUNT)).toEqual([]);
  });

  test('include one with two inputs two times', () => {
    expect(getWarnings(PATTERN_WITH_OFFSET, PAIR)).toEqual([
      expect.stringContaining('The lines of "line" need 17 vertex attributes')
    ]);
  });
});
