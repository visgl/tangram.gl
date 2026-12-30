// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The layers of labels replace parts of the shaders of deck.gl, and of each other. They throw an
 * error when they do not find a part. These tests make the shaders of each combination.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {describe, expect, test} from 'vitest';
import {SymbolTranslateExtension} from '../src/fill-style-extensions';
import {
  GlobeHorizonExtension,
  LabelBackgroundLayer,
  LabelIconLayer
} from '../src/globe-horizon-extension';
import {GlobeLineAngleExtension} from '../src/globe-line-angle-extension';
import {GlobeLineGlyphExtension} from '../src/globe-line-glyph-extension';
import {LabelHaloExtension} from '../src/label-halo-extension';
import {LabelPlacementExtension} from '../src/label-placement';
import {LabelCharactersLayer} from '../src/label-text-layer';
import {SdfIconExtension} from '../src/sdf-icon-extension';
import {SymbolAlignmentExtension} from '../src/symbol-alignment-extension';
import {SymbolPerspectiveExtension} from '../src/symbol-perspective-extension';
import {TextHaloBlurExtension} from '../src/text-halo-blur-extension';
import {TextImageLayer} from '../src/text-image-layer';

/** How labels turn: the extensions, and whether the labels are billboards. */
const DIRECTIONS: Record<string, {extensions: any[]; billboard: boolean}> = {
  'at a point': {extensions: [new GlobeHorizonExtension()], billboard: true},
  'flat on the map': {extensions: [new GlobeHorizonExtension()], billboard: false},
  'turned with the map': {
    extensions: [
      new GlobeHorizonExtension(),
      new SymbolAlignmentExtension({rotation: 'map', pitch: 'viewport'})
    ],
    billboard: true
  },
  'turned to a line': {
    extensions: [new GlobeHorizonExtension(), new GlobeLineAngleExtension({keepUpright: true})],
    billboard: true
  },
  'along a line on a globe': {extensions: [new GlobeLineGlyphExtension()], billboard: false}
};

/** The parts that a style adds. Each combination of them is one set of shaders. */
const PARTS: Record<string, any> = {
  perspective: new SymbolPerspectiveExtension(),
  translate: new SymbolTranslateExtension(),
  terrain: new TerrainExtension(),
  halos: new LabelHaloExtension(),
  sdf: new SdfIconExtension()
};

const LAYERS: Record<string, {LayerType: any; parts: string[]; isText?: boolean}> = {
  icons: {LayerType: LabelIconLayer, parts: ['perspective', 'translate', 'terrain', 'sdf']},
  characters: {
    LayerType: LabelCharactersLayer,
    parts: ['perspective', 'translate', 'terrain', 'halos'],
    isText: true
  },
  // The images of a text have no table of halos.
  'images in a text': {
    LayerType: TextImageLayer,
    parts: ['perspective', 'translate', 'terrain'],
    isText: true
  },
  'the background of a text': {
    LayerType: LabelBackgroundLayer,
    parts: ['perspective', 'translate', 'terrain']
  }
};

/** All subsets of `parts`. */
const getSubsets = (parts: string[]): string[][] =>
  parts.reduce<string[][]>(
    (subsets, part) => [...subsets, ...subsets.map(subset => [...subset, part])],
    [[]]
  );

describe.each(['webgl', 'webgpu'])('the shaders of labels on %s', type => {
  const cases = Object.entries(LAYERS).flatMap(([name, layer]) =>
    Object.entries(DIRECTIONS)
      // Only the glyphs and the images of a text can follow a line on the sphere.
      .filter(([, {extensions}]) => layer.isText || !(extensions[0] instanceof GlobeLineGlyphExtension))
      .map(([direction, drawing]) => ({name, direction, ...layer, ...drawing}))
  );

  test.each(cases)('$name, $direction', ({LayerType, parts, isText, extensions, billboard}) => {
    const isOnLine = extensions[0] instanceof GlobeLineGlyphExtension;
    for (const subset of getSubsets(parts)) {
      const layer = new LayerType({
        id: 'labels',
        data: [],
        billboard,
        extensions: [
          new LabelPlacementExtension(),
          ...extensions,
          ...(isText ? [new TextHaloBlurExtension()] : []),
          ...subset.map(part => PARTS[part])
        ]
      });
      layer.state = {};
      layer.context = {
        device: {type},
        viewport: new WebMercatorViewport({width: 512, height: 512}),
        defaultShaderModules: [],
        defaultShaderPlugins: []
      };
      const shaders = layer.getShaders();
      const fragment: string = type === 'webgpu' ? shaders.source : shaders.fs;
      if (isText) {
        // The size of a pixel in the texture, which the scale of a character changes, but not that
        // of an image.
        const [rate] = fragment.match(/.*(?:length|labelEdge_getRate)\(d(?:Fdx|pdx)\(atlasPixel\).*/)!;
        expect(rate.includes('labelEdge_getRate')).toBe(isOnLine);
        expect(rate.includes('olorMode')).toBe(LayerType !== TextImageLayer);
      }
    }
  });
});
