// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A style edit, or an application, can change the extensions of a layer that deck.gl keeps. deck.gl
// adds the attributes of an extension only to a new layer, and keeps those of a removed one.
import {type Layer, LayerExtension, log, WebMercatorViewport} from '@deck.gl/core';
import {DataFilterExtension, MaskExtension} from '@deck.gl/extensions';
import {GeoJsonLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LinePathStyleExtension} from '../src/line-path-style-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {GapCapOffsetExtension} from '../src/line-shape-extension';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';

const device = new NullDevice({});
const viewport = new WebMercatorViewport({width: 256, height: 256, longitude: 0, latitude: 0, zoom: 10});

const DATA = [
  {path: [[0, 0], [0.1, 0], [0.1, 0.3]], blur: 2, filter: 5, kind: 'road'},
  {path: [[0, 0.1], [0.2, 0.2]], blur: 4, filter: 6, kind: 'river'}
];

type Variant = {extensions: LayerExtension[]; props?: Record<string, unknown>};

const DASHES = {getDashArray: [3, 1]};
/** The offset, the outer edge of the line of a gap, and the blur. */
const OFFSET = {getOffset: () => [0.5, 2, 3]};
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
  'the zoom paint of features': {
    extensions: [new ZoomPaintExtension({composite: true})],
    props: {getNextLineWidth: 4, getNextLineColor: [1, 2, 3, 4]}
  },
  'a constant blur': {extensions: [new LineBlurExtension()], props: {getBlur: 3}},
  'the blur of features': {
    extensions: [new LineBlurExtension({perFeature: true})],
    props: {getBlur: (row: (typeof DATA)[0]) => row.blur}
  },
  dashes: {
    extensions: [new LinePathStyleExtension({dash: true, dashMode: 'path'}), new LineDashExtension()],
    props: DASHES
  },
  'a gradient': {extensions: [new LineGradientExtension()]},
  'dashes and a gradient': {
    extensions: [
      new LinePathStyleExtension({dash: true, dashMode: 'path', lineProgress: true}),
      new LineDashExtension(),
      new LineGradientExtension()
    ],
    props: DASHES
  },
  'an offset': {extensions: [new GapCapOffsetExtension({offset: true})], props: OFFSET},
  'an offset with dashes': {
    extensions: [
      new GapCapOffsetExtension({dash: true, dashMode: 'path', offset: true}),
      new LineDashExtension()
    ],
    props: {...DASHES, ...OFFSET}
  },
  'a pattern': {extensions: [new LinePatternExtension()], props: PATTERN},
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

  test.each<[string, string, unknown]>([
    ['dashes', 'getDashArray', [5, 2]],
    ['dashes and a gradient', 'getDashArray', [5, 2]],
    ['dashes and a gradient', 'getLineClip', [0.25, 0.5]],
    ['a gradient', 'getLineClip', [0.25, 0.5]],
    ['a pattern', 'getLinePatternWidth', 9]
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
  const PATTERN_WITH_OFFSET = {
    extensions: [new GapCapOffsetExtension({offset: true}), new LinePatternExtension()],
    props: {...PATTERN, ...OFFSET}
  };
  const DASHES_WITH_OFFSET = VARIANTS['an offset with dashes'];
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

  test('leave one for a filter of the application, except with dashes and an offset', () => {
    expect(getWarnings(PATTERN_WITH_OFFSET, FILTER)).toEqual([]);
    expect(getWarnings(DASHES_WITH_OFFSET, FILTER)).toEqual([
      expect.stringContaining('The lines of "line" need 17 vertex attributes. This device has 16')
    ]);
  });

  test('do not include one that the shader has no input for', () => {
    /** Adds an attribute for another model, as a `DataFilterExtension` that counts the items. */
    class CountExtension extends LayerExtension {
      static extensionName = 'CountExtension';

      initializeState(this: Layer) {
        // The shader of deck.gl has a local variable with this name.
        this.getAttributeManager()!.add({pathLength: {size: 1, accessor: 'getPath', update: () => {}}});
      }
    }
    expect(getWarnings(DASHES_WITH_OFFSET, new CountExtension())).toEqual([]);
  });

  test('include one with two inputs two times', () => {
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
    expect(getWarnings(PATTERN_WITH_OFFSET, new PairExtension())).toEqual([
      expect.stringContaining('The lines of "line" need 17 vertex attributes')
    ]);
  });
});

describe('the values that share the offset of a path', () => {
  const features = [
    {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: [[0, 0], [0.1, 0]]}}
  ];
  const extensions = [
    new GapCapOffsetExtension({offset: true}),
    new LineBlurExtension({perFeature: true})
  ];

  /** The offset attribute of the lines after each of these edits. */
  function getOffsets(...edits: Record<string, unknown>[]): number[] {
    let result: number[] = [];
    testLayer({
      Layer: GeoJsonLayer as any,
      device,
      viewport,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: edits.map(props => ({
        props: {
          id: 'lines', data: features, extensions,
          getOffset: 1, getGapEdge: 0, getBlur: 2, ...props
        },
        onAfterUpdate: ({subLayers}: {subLayers: any[]}) => {
          const [line] = subLayers.filter(layer => layer.id.endsWith('linestrings'));
          const {value} = line.getAttributeManager().getAttributes().instanceOffsets;
          result = Array.from(value.subarray(0, 3));
        }
      })) as any
    });
    return result;
  }

  test.each<[string, number[]]>([
    ['getOffset', [3, 0, 2]],
    ['getGapEdge', [1, 3, 2]],
    ['getBlur', [1, 0, 3]]
  ])('follow another constant %s', (prop, expected) => {
    expect(getOffsets({})).toEqual([1, 0, 2]);
    expect(getOffsets({}, {[prop]: 3})).toEqual(expected);
    // deck.gl compares only the triggers that the new props have.
    const perFeature = {[prop]: () => 3, updateTriggers: {[prop]: 'per feature'}};
    expect(getOffsets({}, perFeature)).toEqual(expected);
    expect(getOffsets(perFeature, {updateTriggers: {[prop]: undefined}})).toEqual([1, 0, 2]);
  });
});
