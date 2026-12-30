// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A style edit, or an application, can change the extensions of a layer that deck.gl keeps. deck.gl
// adds the attributes of an extension only to a new layer, and keeps those of a removed one.
import {WebMercatorViewport, type LayerExtension} from '@deck.gl/core';
import {DataFilterExtension, MaskExtension} from '@deck.gl/extensions';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {GapCapOffsetExtension, PackedPathStyleExtension} from '../src/line-shape-extension';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';

const device = new NullDevice({});
const viewport = new WebMercatorViewport({width: 256, height: 256, longitude: 0, latitude: 0, zoom: 10});

const DATA = [
  {path: [[0, 0], [0.1, 0], [0.1, 0.3]], blur: 2, filter: 5, kind: 'road'},
  {path: [[0, 0.1], [0.2, 0.2]], blur: 4, filter: 6, kind: 'river'}
];

type Variant = {extensions: LayerExtension[]; props?: Record<string, unknown>};

const DASHES = {getDashArray: [3, 1]};
/** The offset, and the outer edge of the line of a gap. */
const OFFSET = {getOffset: () => [0.5, 2]};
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
    extensions: [new PackedPathStyleExtension({dash: true, dashMode: 'path'}), new LineDashExtension()],
    props: DASHES
  },
  'a gradient': {extensions: [new LineGradientExtension()]},
  'dashes and a gradient': {
    extensions: [
      new PackedPathStyleExtension({dash: true, dashMode: 'path'}),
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
