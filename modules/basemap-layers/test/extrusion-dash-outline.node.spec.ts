// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {PathStyleExtension} from '@deck.gl/extensions';
import {log} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {getDashArray} from '../src/globe-layers';
import {getBasemapLayers} from '../src/index.ts';
import {getDashPattern, LineDashExtension, MAX_DASH_INTERVALS} from '../src/line-dash-extension';

const SOURCES = {
  tiles: {
    type: 'vector',
    tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
  }
};

test('the dash registry warns once when it falls back for new patterns', async () => {
  // Isolate the atlas so filling it does not change which patterns later tests can register.
  vi.resetModules();
  const {getDashPatternRow} = await import('../src/line-dash-extension');
  const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
  try {
    for (let row = 0; row < 4096; row++) {
      expect(getDashPatternRow([row, 1])).toBe(row);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(getDashPatternRow([4096, 1])).toBe(-1);
    expect(getDashPatternRow([4097, 1])).toBe(-1);
    expect(getDashPatternRow([0, 1])).toBe(0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('4096'));
  } finally {
    warn.mockRestore();
  }
});

const SQUARE = [
  [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0]
  ]
];

function polygon(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {type: 'Polygon', coordinates: SQUARE},
    properties: {layerName: 'land', ...properties}
  };
}

function multiPolygon(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {type: 'MultiPolygon', coordinates: [SQUARE, SQUARE]},
    properties: {layerName: 'land', ...properties}
  };
}

function line(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'land', ...properties}
  };
}

/** Builds the vector source layer for one style layer and renders it for one tile. */
function renderStyleLayer(
  styleLayer: Record<string, unknown>,
  features: unknown[],
  zoom = 15.6,
  tileProps: Record<string, unknown> = {}
): any {
  return renderStyle(styleDefinitionFor(styleLayer), features, zoom, tileProps);
}

function styleDefinitionFor(styleLayer: Record<string, unknown>): any {
  return {
    version: 8,
    sources: SOURCES,
    layers: [{source: 'tiles', 'source-layer': 'land', ...styleLayer}]
  };
}

/** Renders the first style layer of a style definition for one tile. */
function renderStyle(
  styleDefinition: any,
  features: unknown[],
  zoom: number,
  tileProps: Record<string, unknown> = {}
): any {
  const layers = getBasemapLayers({idPrefix: 'test', mode: 'map', zoom, styleDefinition});
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  expect(vectorLayer).toBeDefined();
  const [sublayer] = vectorLayer.props.renderSubLayers({
    id: 'test-tiles-tile',
    data: features,
    tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}},
    ...tileProps
  });
  return sublayer;
}

function dashExtension(sublayer: any): any {
  return (sublayer.props.extensions || []).find(
    (extension: unknown) => extension instanceof PathStyleExtension
  );
}

describe('fill-extrusion', () => {
  test('draws extruded polygons with per-feature height and color', () => {
    const features = [polygon({h: 10, c: 'a'}), polygon({h: 25, c: 'b'})];
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {
          'fill-extrusion-color': ['match', ['get', 'c'], 'a', '#ff0000', '#0000ff'],
          'fill-extrusion-height': ['get', 'h']
        }
      },
      features
    );

    expect(sublayer.constructor.layerName).toBe('StyledGeoJsonLayer');
    expect(sublayer.props.extruded).toBe(true);
    expect(sublayer.props.filled).toBe(true);
    expect(sublayer.props.stroked).toBe(false);
    expect(sublayer.props.getElevation(features[0])).toBe(10);
    expect(sublayer.props.getElevation(features[1])).toBe(25);
    expect(sublayer.props.getFillColor(features[0])).toEqual([255, 0, 0, 255]);
    expect(sublayer.props.getFillColor(features[1])).toEqual([0, 0, 255, 255]);
  });

  test('uses the style-spec defaults: black, height 0', () => {
    const sublayer = renderStyleLayer({id: 'building-3d', type: 'fill-extrusion'}, [polygon()]);
    expect(sublayer.props.getFillColor).toEqual([0, 0, 0, 255]);
    expect(sublayer.props.getElevation).toBe(0);
  });

  test('ignores the alpha of fill-extrusion-color and applies fill-extrusion-opacity layer-wide', () => {
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {
          'fill-extrusion-color': 'rgba(255, 0, 0, 0.2)',
          'fill-extrusion-opacity': 0.6,
          'fill-extrusion-height': 10
        }
      },
      [polygon()],
      15.6,
      {opacity: 0.5}
    );

    expect(sublayer.props.getFillColor).toEqual([255, 0, 0, 255]);
    // deck.gl draws with `opacity ** (1 / 2.2)`: 0.6 of what it draws for an opacity of 0.5.
    expect(sublayer.props.opacity ** (1 / 2.2)).toBeCloseTo(0.6 * 0.5 ** (1 / 2.2), 6);
  });

  test('evaluates a zoom-dependent fill-extrusion-opacity at the zoom step', () => {
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1]}
      },
      [polygon()],
      15.6
    );
    // Evaluated at 15.5.
    expect(sublayer.props.opacity ** (1 / 2.2)).toBeCloseTo(0.5, 6);
  });

  test('raises the walls from fill-extrusion-base to fill-extrusion-height', () => {
    const features = [polygon({h: 30, b: 10}), multiPolygon({h: 30, b: 5})];
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {
          'fill-extrusion-height': ['get', 'h'],
          'fill-extrusion-base': ['get', 'b']
        }
      },
      features
    );

    const [first, second] = sublayer.props.data;
    // The polygon starts at the base, and rises by the height above it.
    expect(first.geometry.coordinates[0][0]).toEqual([0, 0, 10]);
    expect(second.geometry.coordinates[1][0][2]).toEqual([1, 1, 5]);
    expect(first.properties).toBe(features[0].properties);
    expect(sublayer.props.getElevation(first)).toBe(20);
    expect(sublayer.props.getElevation(second)).toBe(25);
    // The source features are not modified.
    expect(features[0].geometry.coordinates[0][0]).toEqual([0, 0]);
  });

  test('keeps the source features when every base is 0', () => {
    const features = [polygon({h: 30})];
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': 0}
      },
      features
    );
    expect(sublayer.props.data[0]).toBe(features[0]);
  });

  test('clamps the base to the height', () => {
    const features = [polygon({h: 10, b: 15})];
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {
          'fill-extrusion-height': ['get', 'h'],
          'fill-extrusion-base': ['get', 'b']
        }
      },
      features
    );
    const [raised] = sublayer.props.data;
    expect(raised.geometry.coordinates[0][0]).toEqual([0, 0, 10]);
    expect(sublayer.props.getElevation(raised)).toBe(0);
  });

  test('reuses the raised features while the base is unchanged', () => {
    const styleLayer = {
      id: 'building-3d',
      type: 'fill-extrusion',
      paint: {'fill-extrusion-height': 30, 'fill-extrusion-base': ['get', 'b']}
    };
    const features = [polygon({b: 10})];
    const styleDefinition = styleDefinitionFor(styleLayer);
    const first = renderStyle(styleDefinition, features, 15.1);
    const second = renderStyle(styleDefinition, features, 15.6);
    expect(first.props.data[0]).not.toBe(features[0]);
    expect(second.props.data).toBe(first.props.data);
  });

  test('keys updateTriggers on the zoom step only for zoom-dependent values', () => {
    const features = [polygon({h: 30})];
    const sublayer = renderStyleLayer(
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        paint: {
          'fill-extrusion-color': ['match', ['get', 'h'], 30, '#ff0000', '#00ff00'],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['get', 'h']]
        }
      },
      features,
      15.6
    );

    // The paint values follow the zoom step: they change only in a paint transition.
    expect(sublayer.props.updateTriggers.getElevation).toEqual([
      expect.stringMatching(/^15\.5\|/),
      ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['get', 'h']],
      undefined
    ]);
    expect(sublayer.props.updateTriggers.getFillColor).toMatch(/^\|/);
    expect(sublayer.props.getElevation(features[0])).toBeCloseTo(15, 6);
  });

  test('recomputes the raised features when a zoom-dependent base changes step', () => {
    const styleLayer = {
      id: 'building-3d',
      type: 'fill-extrusion',
      paint: {
        'fill-extrusion-height': 40,
        'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['get', 'b']]
      }
    };
    const features = [polygon({b: 20})];
    // One style definition, so the raised features would be reused if the step were ignored.
    const styleDefinition = styleDefinitionFor(styleLayer);
    const early = renderStyle(styleDefinition, features, 15.5);
    const late = renderStyle(styleDefinition, features, 15.75);
    expect(early.props.data[0].geometry.coordinates[0][0]).toEqual([0, 0, 10]);
    expect(late.props.data[0].geometry.coordinates[0][0]).toEqual([0, 0, 15]);
  });

  test('depth-tests extrusions against each other', () => {
    const sublayer = renderStyleLayer({id: 'building-3d', type: 'fill-extrusion'}, [polygon()]);
    expect(sublayer.props.parameters).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: true});
  });
});

describe('line-dasharray', () => {
  test('dashes lines with PathStyleExtension, in line widths', () => {
    const sublayer = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-width': 3, 'line-dasharray': [2, 1]}},
      [line()]
    );

    const extension = dashExtension(sublayer);
    expect(extension).toBeDefined();
    expect(extension.opts.dash).toBe(true);
    // Dashes run continuously along the line, as in MapLibre, rather than restarting per segment.
    expect(extension.opts.dashMode).toBe('path');
    // deck.gl's `widths` unit is half the line width; MapLibre's is the full width.
    const [period, marker] = sublayer.props.getDashArray;
    expect(period).toBe(6);
    expect(marker).toBeLessThan(0);
    expect(getDashPattern(-marker - 1)?.intervals).toEqual([[0, 4]]);
    const extensionIndex = sublayer.props.extensions.indexOf(extension);
    expect(sublayer.props.extensions[extensionIndex + 1]).toBeInstanceOf(LineDashExtension);
    expect(sublayer.props.dashJustified).toBe(false);
  });

  test('leaves undashed lines without the extension', () => {
    const sublayer = renderStyleLayer({id: 'path', type: 'line'}, [line()]);
    expect(dashExtension(sublayer)).toBeUndefined();
    expect(sublayer.props.getDashArray).toBeUndefined();
  });

  test('keeps the tile layer extensions', () => {
    const clip = {id: 'clip'};
    const sublayer = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-dasharray': [2, 1]}},
      [line()],
      15.6,
      {extensions: [clip]}
    );
    expect(sublayer.props.extensions[0]).toBe(clip);
    expect(dashExtension(sublayer)).toBeDefined();
  });

  test('shares one extension instance across sublayers', () => {
    const styleLayer = {id: 'path', type: 'line', paint: {'line-dasharray': [2, 1]}};
    const first = renderStyleLayer(styleLayer, [line()]);
    const second = renderStyleLayer(styleLayer, [line()], 16.2);
    expect(dashExtension(first)).toBeDefined();
    expect(dashExtension(first)).toBe(dashExtension(second));
    expect(first.props.extensions.find((extension: unknown) => extension instanceof LineDashExtension))
      .toBe(second.props.extensions.find((extension: unknown) => extension instanceof LineDashExtension));
  });

  test('joins the first and last dash of an odd-length pattern, as MapLibre does', () => {
    const sublayer = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-dasharray': [2, 1, 1]}},
      [line()]
    );
    // Dash 2, gap 1, then a dash of 1 that runs into the next period's first dash.
    const [period, marker] = sublayer.props.getDashArray;
    expect(period).toBe(8);
    expect(getDashPattern(-marker - 1)).toEqual({
      period: 8, intervals: [[0, 4], [6, 8]], dashLength: 6
    });
    // A single length is all dash: a solid line.
    const single = renderStyleLayer({id: 'path', type: 'line', paint: {'line-dasharray': [3]}}, [
      line()
    ]);
    expect(single.props.getDashArray).toEqual([0, 0]);
  });

  test('stores each interval of a multi-dash pattern', () => {
    const sublayer = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-dasharray': [2, 1, 1, 1]}},
      [line()]
    );
    const [period, marker] = sublayer.props.getDashArray;
    expect(period).toBe(10);
    expect(getDashPattern(-marker - 1)).toEqual({
      period: 10, intervals: [[0, 4], [6, 8]], dashLength: 6
    });
    expect(getDashArray(['2', 1, 1, 1])).toEqual([period, marker]);
  });

  test('keeps zero-length dash intervals for round dots', () => {
    const [period, marker] = getDashArray([0, 2]);
    expect(period).toBe(4);
    expect(getDashPattern(-marker - 1)).toEqual({
      period: 4, intervals: [[0, 0]], dashLength: 0
    });
  });

  test('merges patterns beyond the interval limit', () => {
    const pattern = Array.from({length: 2 * MAX_DASH_INTERVALS}, (_, index) => 1 + index % 2);
    const [period, marker] = getDashArray(pattern);
    expect(period).toBe(6 * MAX_DASH_INTERVALS);
    expect(getDashPattern(-marker - 1)?.intervals).toHaveLength(MAX_DASH_INTERVALS);
    // One dash and one gap, which are a pattern too.
    const dash = MAX_DASH_INTERVALS + 1;
    const gap = 2 * MAX_DASH_INTERVALS;
    expect(getDashArray([...pattern, 1])).toEqual(getDashArray([dash, gap]));
    const [, merged] = getDashArray([...pattern, 1]);
    expect(getDashPattern(-merged - 1)).toEqual({
      period: 2 * (dash + gap), intervals: [[0, 2 * dash]], dashLength: 2 * dash
    });
  });

  test('keeps the dash atlas row on WebGPU, keeping scale and update triggers', () => {
    const [period, marker] = getDashArray([4, 1, 1, 1]);
    const extension = new LineDashExtension();
    const updateTriggers = {getDashArray: 15};
    const accessor = (feature: {dashed: boolean}) => feature.dashed ? [period / 2, marker] : [0, 0];
    const composite = (type: string, getDashArray: unknown): any => ({
      context: {device: {type}},
      props: {getDashArray, updateTriggers},
      getSubLayerAccessor: (value: unknown) => value
    });
    const webgpu = extension.getSubLayerProps.call(composite('webgpu', accessor), extension);
    expect(typeof webgpu.getDashArray).toBe('function');
    if (typeof webgpu.getDashArray === 'function') {
      const context = {index: 0, data: [], target: []};
      expect(webgpu.getDashArray({dashed: true}, context)).toEqual([period / 2, marker]);
      expect(webgpu.getDashArray({dashed: false}, context)).toEqual([0, 0]);
    }
    expect(webgpu.updateTriggers).toEqual(updateTriggers);
    expect(extension.getSubLayerProps.call(composite('webgpu', [period, marker]), extension).getDashArray)
      .toEqual([period, marker]);
    expect(extension.getSubLayerProps.call(composite('webgl', accessor), extension).getDashArray)
      .toBe(accessor);
  });

  test('evaluates per feature', () => {
    const features = [line({c: 'a'}), line({c: 'b'})];
    const sublayer = renderStyleLayer(
      {
        id: 'path',
        type: 'line',
        paint: {
          'line-dasharray': ['match', ['get', 'c'], 'a', ['literal', [2, 1]], ['literal', [1, 1]]]
        }
      },
      features
    );
    expect(sublayer.props.getDashArray(features[0])).toEqual(getDashArray([2, 1]));
    expect(sublayer.props.getDashArray(features[1])).toEqual(getDashArray([1, 1]));
    // The style value of the property, with no zoom step.
    expect(sublayer.props.updateTriggers.getDashArray).toMatch(/^\|\["match"/);
  });

  test('evaluates zoom-dependent patterns at integer zooms, as the style spec specifies', () => {
    const features = [line({c: 'a'})];
    const styleLayer = {
      id: 'path',
      type: 'line',
      paint: {
        'line-dasharray': [
          'step',
          ['zoom'],
          ['literal', [1, 1]],
          15.5,
          ['match', ['get', 'c'], 'a', ['literal', [3, 3]], ['literal', [4, 4]]]
        ]
      }
    };
    const at156 = renderStyleLayer(styleLayer, features, 15.6);
    const at162 = renderStyleLayer(styleLayer, features, 16.2);
    // z15.6 evaluates at z15, below the step.
    expect(at156.props.getDashArray(features[0])).toEqual(getDashArray([1, 1]));
    expect(at156.props.updateTriggers.getDashArray).toMatch(/^15\|/);
    expect(at162.props.getDashArray(features[0])).toEqual(getDashArray([3, 3]));
    expect(at162.props.updateTriggers.getDashArray).toMatch(/^16\|/);
  });

  test('draws a solid line for an empty or zero-length pattern', () => {
    const empty = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-dasharray': ['literal', []]}},
      [line()]
    );
    expect(empty.props.getDashArray).toEqual([0, 0]);
    const zeroGaps = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-dasharray': [2, 0]}},
      [line()]
    );
    expect(zeroGaps.props.getDashArray).toEqual([0, 0]);
    expect(getDashArray([0, 0])).toEqual([0, 0]);
    expect(getDashArray(undefined)).toEqual([0, 0]);
  });
});

describe('fill-outline-color', () => {
  test('draws a 1 pixel outline in fill-outline-color', () => {
    const sublayer = renderStyleLayer(
      {
        id: 'land',
        type: 'fill',
        paint: {'fill-color': '#ff0000', 'fill-outline-color': '#0000ff', 'fill-opacity': 0.5}
      },
      [polygon()]
    );

    expect(sublayer.props.filled).toBe(true);
    expect(sublayer.props.stroked).toBe(true);
    expect(sublayer.props.getFillColor).toEqual([255, 0, 0, 128]);
    // MapLibre multiplies the outline color by fill-opacity.
    expect(sublayer.props.getLineColor).toEqual([0, 0, 255, 128]);
    expect(sublayer.props.getLineWidth).toBe(1);
    expect(sublayer.props.lineWidthUnits).toBe('pixels');
  });

  test('evaluates fill-outline-color per feature', () => {
    const features = [polygon({c: 'a'}), polygon({c: 'b'})];
    const sublayer = renderStyleLayer(
      {
        id: 'land',
        type: 'fill',
        paint: {
          'fill-color': '#ff0000',
          'fill-outline-color': ['match', ['get', 'c'], 'a', '#00ff00', '#0000ff']
        }
      },
      features
    );
    expect(sublayer.props.getLineColor(features[0])).toEqual([0, 255, 0, 255]);
    expect(sublayer.props.getLineColor(features[1])).toEqual([0, 0, 255, 255]);
  });

  test('draws the outline in fill-color when fill-outline-color is unset', () => {
    const sublayer = renderStyleLayer(
      {id: 'land', type: 'fill', paint: {'fill-color': '#ff0000', 'fill-opacity': 0.5}},
      [polygon()]
    );
    // MapLibre's antialiasing outline: it closes cracks between polygons and draws a polygon
    // narrower than a pixel.
    expect(sublayer.props.stroked).toBe(true);
    expect(sublayer.props.getLineColor).toEqual([255, 0, 0, 128]);
    expect(sublayer.props.getLineWidth).toBe(1);
    expect(sublayer.props.lineWidthUnits).toBe('pixels');
  });

  test('evaluates the fill-color outline per feature', () => {
    const features = [polygon({c: 'a'}), polygon({c: 'b'})];
    const sublayer = renderStyleLayer(
      {
        id: 'land',
        type: 'fill',
        paint: {'fill-color': ['match', ['get', 'c'], 'a', '#00ff00', '#0000ff']}
      },
      features
    );
    expect(sublayer.props.getLineColor(features[0])).toEqual([0, 255, 0, 255]);
    expect(sublayer.props.getLineColor(features[1])).toEqual([0, 0, 255, 255]);
  });

  test('draws no fill-color outline when fill-antialias is false', () => {
    const sublayer = renderStyleLayer(
      {id: 'land', type: 'fill', paint: {'fill-color': '#ff0000', 'fill-antialias': false}},
      [polygon()]
    );
    expect(sublayer.props.stroked).toBe(false);
  });

  test('draws no outline for a transparent fill', () => {
    const sublayer = renderStyleLayer(
      {id: 'land', type: 'fill', paint: {'fill-color': 'transparent'}},
      [polygon()]
    );
    // Neither a fill nor an outline: the style layer adds no sublayer.
    expect(sublayer).toBeUndefined();
  });

  test('draws no outline when fill-antialias is false', () => {
    const sublayer = renderStyleLayer(
      {
        id: 'land',
        type: 'fill',
        paint: {'fill-color': '#ff0000', 'fill-outline-color': '#0000ff', 'fill-antialias': false}
      },
      [polygon()]
    );
    expect(sublayer.props.stroked).toBe(false);
  });

  test('does not color lines with fill-outline-color', () => {
    const sublayer = renderStyleLayer(
      {
        id: 'path',
        type: 'line',
        paint: {'fill-outline-color': '#0000ff'}
      },
      [line()]
    );
    // The style-spec default line-color is black.
    expect(sublayer.props.getLineColor).toEqual([0, 0, 0, 255]);
  });
});
