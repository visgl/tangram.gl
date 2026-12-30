// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {log, WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import {
  getDashFade,
  getDashPattern,
  getLineDash,
  LineDashExtension,
  MAX_DASH_INTERVALS
} from '../src/line-dash-extension';
import {getPatternCrossfade, PatternZoomHistory} from '../src/pattern-crossfade';

const SOURCES = {
  tiles: {
    type: 'vector',
    tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
  }
};

test('a full dash atlas warns once, and gives a new pattern the row of the most similar one', async () => {
  // Isolate the atlas so filling it does not change which patterns later tests can register.
  vi.resetModules();
  const {getDashPatternRow} = await import('../src/line-dash-extension');
  const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
  try {
    // The row 0 is a solid line.
    expect(getDashPatternRow([1, 0])).toBe(0);
    for (let row = 1; row < 4096; row++) {
      expect(getDashPatternRow([row, 1])).toBe(row);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(getDashPatternRow([4096, 1])).toBe(4095);
    expect(getDashPatternRow([2.1, 1.2])).toBe(2);
    // A pattern that fades from others draws without the fade.
    expect(getDashPatternRow([3, 1], [1, 2])).toBe(3);
    expect(getDashPatternRow([5, 1])).toBe(5);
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
    (extension: unknown) => extension instanceof LineDashExtension
  );
}

/** The sublayer of a line with this paint, for one line. */
function renderDashes(paint: Record<string, unknown>, zoom = 15.6): any {
  return renderStyleLayer({id: 'path', type: 'line', paint}, [line()], zoom);
}

/** The dashes of each integer zoom that a pattern fades from, in half line widths. */
function neighborIntervals([, row]: number[]) {
  return getDashPattern(row)?.neighbors.map(neighbor => getDashPattern(neighbor)?.intervals);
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
  test('measures dashes in line widths at the integer zoom', () => {
    const width = ['interpolate', ['linear'], ['zoom'], 15, 3, 16, 7];
    const {props} = renderDashes({'line-width': width, 'line-dasharray': [2, 1]});
    const [halfWidth, row] = props.getLineDash;
    expect(halfWidth).toBe(1.5);
    expect(props.lineDashZoom).toBe(15);
    expect(props.lineDashCornerPixels).toBe(15);
    // The lengths of the atlas are in half line widths.
    expect(getDashPattern(row)).toEqual({
      period: 6, intervals: [[0, 4]], dashLength: 4, neighbors: [row, row]
    });
  });

  test('gives a line without a width at the integer zoom the lengths of the next zoom', () => {
    const widths = ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['get', 'w']];
    const features = [line({w: 6}), line({w: 0})];
    const {props} = renderStyleLayer(
      {id: 'path', type: 'line', paint: {'line-width': widths, 'line-dasharray': [2, 1]}}, features
    );
    // A length at zoom 16 is half as long at zoom 15.
    expect(props.getLineDash(features[0])).toEqual(getLineDash(3, [2, 1]));
    expect(props.getLineDash(features[1])[0]).toBe(0);
  });

  test('leaves undashed lines without the extension', () => {
    const sublayer = renderDashes({});
    expect(dashExtension(sublayer)).toBeUndefined();
    expect(sublayer.props.getLineDash).toBeUndefined();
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
    const first = renderDashes({'line-dasharray': [2, 1]});
    const second = renderDashes({'line-dasharray': [1, 1]}, 16.2);
    expect(dashExtension(first)).toBeDefined();
    expect(dashExtension(first)).toBe(dashExtension(second));
  });

  test('joins the first and last dash of an odd-length pattern, as MapLibre does', () => {
    // Dash 2, gap 1, then a dash of 1 that runs into the next period's first dash.
    const [, row] = getLineDash(1, [2, 1, 1]);
    expect(getDashPattern(row)).toMatchObject({
      period: 8, intervals: [[0, 4], [6, 8]], dashLength: 6
    });
    // A single length is all dash: a solid line.
    expect(getLineDash(1, [3])).toEqual([0, 0]);
  });

  test('stores each interval of a multi-dash pattern', () => {
    const [, row] = getLineDash(1, [2, 1, 1, 1]);
    expect(getDashPattern(row)).toMatchObject({
      period: 10, intervals: [[0, 4], [6, 8]], dashLength: 6
    });
    expect(getLineDash(1, ['2', 1, 1, 1])).toEqual([0.5, row]);
  });

  test('keeps zero-length dash intervals for round dots', () => {
    const [, row] = getLineDash(1, [0, 2]);
    expect(getDashPattern(row)).toMatchObject({period: 4, intervals: [[0, 0]], dashLength: 0});
  });

  test('merges patterns beyond the interval limit', () => {
    const pattern = Array.from({length: 2 * MAX_DASH_INTERVALS}, (_, index) => 1 + index % 2);
    const [, row] = getLineDash(1, pattern);
    expect(getDashPattern(row)?.period).toBe(6 * MAX_DASH_INTERVALS);
    expect(getDashPattern(row)?.intervals).toHaveLength(MAX_DASH_INTERVALS);
    // One dash and one gap.
    const totals = [MAX_DASH_INTERVALS + 1, 2 * MAX_DASH_INTERVALS];
    expect(getLineDash(1, [...pattern, 1])).toEqual(getLineDash(1, totals));
  });

  test('evaluates per feature', () => {
    const features = [line({c: 'a', w: 2}), line({c: 'b', w: 4})];
    const {props} = renderStyleLayer(
      {
        id: 'path',
        type: 'line',
        paint: {
          'line-width': ['get', 'w'],
          'line-dasharray': ['match', ['get', 'c'], 'a', ['literal', [2, 1]], ['literal', [1, 1]]]
        }
      },
      features
    );
    expect(props.getLineDash(features[0])).toEqual(getLineDash(2, [2, 1]));
    expect(props.getLineDash(features[1])).toEqual(getLineDash(4, [1, 1]));
    // The style values of both properties, with no zoom step.
    expect(props.updateTriggers.getLineDash).toMatch(/^\|\["match".*\["get","w"\]$/);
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
    expect(at156.props.getLineDash(features[0])).toEqual(getLineDash(1, [1, 1], [1, 1], [3, 3]));
    expect(at156.props.updateTriggers.getLineDash).toMatch(/^15\|/);
    expect(at162.props.getLineDash(features[0])).toEqual(getLineDash(1, [3, 3], [1, 1], [3, 3]));
    expect(at162.props.updateTriggers.getLineDash).toMatch(/^16\|/);
  });

  test('fades from the patterns of the next integer zooms', () => {
    const dashes = ['step', ['zoom'], ['literal', [1, 1]], 15, ['literal', [2, 1]], 16, ['literal', []]];
    const paint = {'line-dasharray': dashes};
    const at15 = renderDashes(paint, 15.6).props.getLineDash;
    expect(getDashPattern(at15[1])?.intervals).toEqual([[0, 4]]);
    const solid = getDashPattern(0)?.intervals;
    expect(neighborIntervals(at15)).toEqual([[[0, 2]], solid]);
    // A solid line that fades from a pattern is not the row of a solid line that does not.
    const at16 = renderDashes(paint, 16.6).props.getLineDash;
    expect(getDashPattern(at16[1])?.intervals).toEqual(solid);
    expect(neighborIntervals(at16)).toEqual([[[0, 4]], solid]);
    expect(renderDashes(paint, 17.6).props.getLineDash).toEqual([0, 0]);
  });

  test('draws a solid line for an empty or zero-length pattern', () => {
    expect(renderDashes({'line-dasharray': ['literal', []]}).props.getLineDash).toEqual([0, 0]);
    for (const dasharray of [[2, 0], [0, 0], [1e-50, 1e-50], [], undefined]) {
      expect(getLineDash(1, dasharray)).toEqual([0, 0]);
    }
  });

  test('mixes the dashes of a tile that waits for a new integer zoom', () => {
    const history = new PatternZoomHistory();
    const getFade = (zoom: number, dashZoom: number, now = 1000) => {
      history.update(zoom, 1000);
      return getDashFade(zoom, dashZoom, getPatternCrossfade(zoom, history, now));
    };
    getFade(4.9, 4);
    // The new dashes, and those of the old zoom at twice their size.
    expect(getFade(5.25, 5)).toEqual({fromScale: 2, share: 0.25});
    // The same mix from the dashes of the old zoom: the new ones are half as long.
    expect(getFade(5.25, 4)).toEqual({fromScale: 0.5, share: 0.75});
    expect(getFade(5.25, 4, 2000)).toEqual({fromScale: 0.5, share: 0});
    // The old dashes are too long after a larger step.
    expect(getFade(6.25, 4)).toEqual({fromScale: 0.25, share: 0});
    getFade(6.1, 6);
    expect(getFade(5.75, 5)).toEqual({fromScale: 0.5, share: 0.25});
    expect(getFade(5.75, 6)).toEqual({fromScale: 2, share: 0.75});
  });

  test('takes the zoom of the view in the texture of a terrain', () => {
    const createViewport = (zoom: number) =>
      new WebMercatorViewport({id: 'map', width: 1, height: 1, longitude: 0, latitude: 0, zoom});
    const view = createViewport(5.25);
    const extension = new LineDashExtension();
    vi.spyOn(extension, 'isEnabled').mockReturnValue(true);
    let now = 1000;
    const layer = {
      context: {
        device: {type: 'webgl', createTexture: () => ({writeData: () => {}, destroy: () => {}})},
        layerManager: {getViewports: () => [view]},
        viewport: view
      },
      props: {lineDashZoom: 5, lineDashFadeDuration: 300, lineDashFadeClock: () => now},
      setNeedsRedraw: vi.fn(),
      setShaderModuleProps: vi.fn()
    };
    // deck.gl draws this texture first. Its viewport has the id of the view, and another zoom.
    for (const viewport of [createViewport(6), view, createViewport(6), view]) {
      layer.context.viewport = viewport;
      extension.draw.call(layer as any, {}, extension);
      now += 1;
    }
    for (const [{lineDash}] of layer.setShaderModuleProps.mock.calls) {
      expect(lineDash).toMatchObject({scale: 32, fromScale: 2, share: 1});
    }
    // The view did not cross an integer zoom, so nothing fades.
    expect(layer.setNeedsRedraw).not.toHaveBeenCalled();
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
