// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {LayerExtension} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/globe-layers';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineOffsetExtension} from '../src/line-offset-extension';
import {LineShapeExtension} from '../src/line-shape-extension';
import {
  createZoomPaintValues,
  getZoomPaintOffset,
  ZOOM_PAINT_WIDTH_ROW,
  ZoomPaint
} from '../src/zoom-paint-extension';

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
    properties
  };
}

/** Renders one line style layer for one tile and returns all its sublayers. */
function renderLines(
  paint: Record<string, unknown>,
  features: {type: string; geometry: {type: string; coordinates: number[][] | number[][][]}; properties: Record<string, unknown>}[] = [line()],
  zoom = 12,
  extensions?: unknown[],
  type = 'line'
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: {
        tiles: {
          type: 'vector',
          tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
        }
      },
      layers: [{id: 'line', type, source: 'tiles', paint}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({
      id: 'test-tile',
      data: features,
      extensions,
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
    })
    .flat();
}

/** Renders one fill style layer of a square for one tile and returns all its sublayers. */
function renderFills(paint: Record<string, unknown>): any[] {
  const square = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0]
        ]
      ]
    },
    properties: {}
  };
  return renderLines(paint, [square], 12, undefined, 'fill');
}

function getBlurExtensions(layer: any): any[] {
  return (layer.props.extensions || []).filter(
    (extension: any) => extension instanceof LineBlurExtension
  );
}

function evaluate(layer: any, name: string, features: any[]): unknown[] {
  const accessor = layer.props[name];
  return features.map((feature, index) =>
    typeof accessor === 'function' ? accessor(feature, {index}) : accessor
  );
}

/** A stand-in for a layer's `this` in the extension's methods. */
function fakeLayer(state: Record<string, unknown>, deviceType = 'webgl', extensions: unknown[] = []): any {
  const attributes: Record<string, unknown> = {};
  return {
    context: {device: {type: deviceType}},
    props: {extensions},
    state,
    attributes,
    getAttributeManager: () => ({
      addInstanced: (added: object) => Object.assign(attributes, added)
    })
  };
}

describe('line-blur', () => {
  test('fades lines without line-blur over a pixel, with the shared constant extension', () => {
    const [layer] = renderLines({'line-width': 2});
    // MapLibre fades every line's edges; without a blur, over a device pixel.
    const [extension] = getBlurExtensions(layer);
    expect(extension.opts.perFeature).toBe(false);
    expect(extension).toBe(getBlurExtensions(renderLines({'line-blur': 1})[0])[0]);
    expect(layer.props.getBlur).toBe(0);
    expect(layer.props.lineAntialiasing).toBe(true);
  });

  test('leaves fill outlines without a fade, as MapLibre draws them', () => {
    const [layer] = renderFills({'fill-outline-color': '#000000'});
    expect(layer.props.stroked).toBe(true);
    expect(getBlurExtensions(layer)).toEqual([]);
    expect(layer.props.getBlur).toBeUndefined();
    expect(layer.props.lineAntialiasing).toBe(false);
  });

  test('blurs with antialiasing, after the tile and path style extensions', () => {
    const tileExtension = new (class extends LayerExtension {})();
    const paint = {'line-blur': 3, 'line-dasharray': [2, 1]};
    const [layer] = renderLines(paint, [line()], 12, [tileExtension]);
    const {extensions} = layer.props;
    expect(extensions).toHaveLength(4);
    expect(extensions[0]).toBe(tileExtension);
    expect(extensions[1]).toBeInstanceOf(LineDashExtension);
    expect(extensions[2]).toBeInstanceOf(LineBlurExtension);
    expect(extensions[3]).toBeInstanceOf(LineShapeExtension);
    // Shared, so deck.gl does not see the extensions change.
    expect(extensions[2]).toBe(getBlurExtensions(renderLines({'line-blur': 1})[0])[0]);
    expect(layer.props.getBlur).toBe(3);
    expect(layer.props.lineAntialiasing).toBe(true);
  });

  test('evaluates data-driven and zoom-dependent blur, clamped at 0', () => {
    const features = [line({blur: -2}), line({blur: 4}), line()];
    const [layer] = renderLines({'line-blur': ['get', 'blur']}, features);
    expect(evaluate(layer, 'getBlur', features)).toEqual([0, 4, 0]);

    const paint = {
      'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, 8]
    };
    const [low] = renderLines(paint, [line()], 10);
    const [high] = renderLines(paint, [line()], 13);
    expect(low.props.getBlur).toBe(0);
    expect(high.props.getBlur).toBe(6);

    const perFeature = {
      'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, ['get', 'blur']]
    };
    const [lowFeature] = renderLines(perFeature, [line({blur: 8})], 10);
    const [highFeature] = renderLines(perFeature, [line({blur: 8})], 13);
    expect(evaluate(highFeature, 'getBlur', [line({blur: 8})])).toEqual([6]);
    expect(lowFeature.props.updateTriggers.getBlur).not.toEqual(
      highFeature.props.updateTriggers.getBlur
    );
  });

  test('does not widen a line with a gap by its blur', () => {
    const features = [line({gap: 0}), line({gap: 8})];
    const [layer] = renderLines(
      {'line-width': 4, 'line-gap-width': ['get', 'gap'], 'line-blur': 2, 'line-offset': 1},
      features
    );
    expect(evaluate(layer, 'getLineWidth', features)).toEqual([4, 4]);
    expect(evaluate(layer, 'getOffset', features)).toEqual([[1, 0, 2], [1, 8, 2]]);
  });

  test('blurred lines keep their style layer index, and draw over the buildings after an extrusion', () => {
    const vectorLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'globe',
      zoom: 15,
      styleDefinition: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {id: 'building', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'building'},
          {
            id: 'boundary',
            type: 'line',
            source: 'tiles',
            'source-layer': 'boundary',
            paint: {'line-width': 4, 'line-gap-width': 8, 'line-blur': 2}
          }
        ]
      } as any
    }).find(layer => layer.id === 'test-tiles');
    const feature = (layerName: string, type: string, coordinates: unknown) => ({
      type: 'Feature',
      geometry: {type, coordinates},
      properties: {layerName}
    });
    const sublayers = vectorLayer.props
      .renderSubLayers({
        id: 'tile',
        data: [
          feature('building', 'Polygon', [
            [
              [0, 0],
              [0.001, 0],
              [0.001, 0.001],
              [0, 0]
            ]
          ]),
          feature('boundary', 'LineString', [
            [0, 0],
            [0.001, 0.001]
          ])
        ],
        tile: {index: {x: 0, y: 0, z: 15}}
      })
      .flat(Infinity)
      .filter((layer: any) => layer.id.startsWith('tile-"boundary"'));
    expect(sublayers).toHaveLength(1);
    for (const layer of sublayers) {
      expect(layer.props.extensions).toEqual([expect.any(LineOffsetExtension)]);
      expect(layer.props.styleLayerIndex).toBe(1);
      expect(layer.props.parameters).toMatchObject({
        depthCompare: 'always',
        depthWriteEnabled: false
      });
    }
  });

  test('reads a per-feature blur from an attribute, and a constant from a uniform', () => {
    const [constant] = renderLines({'line-blur': 2});
    const [perFeature] = renderLines({'line-blur': ['get', 'blur']});
    expect(getBlurExtensions(constant)[0].opts.perFeature).toBe(false);
    expect(getBlurExtensions(perFeature)[0].opts.perFeature).toBe(true);
    // Shared per mode.
    expect(getBlurExtensions(perFeature)[0]).toBe(
      getBlurExtensions(renderLines({'line-blur': ['get', 'other']})[0])[0]
    );
  });

  test('adds the attribute and shader code to path layers only', () => {
    for (const perFeature of [false, true]) {
      const extension = new LineBlurExtension({perFeature});
      const path = fakeLayer({pathTesselator: {}});
      extension.initializeState.call(path, undefined as any, extension);
      // Only per feature: a constant takes a uniform.
      expect(Object.keys(path.attributes)).toEqual(perFeature ? ['instanceLineBlur'] : []);
      const {plugins, defines} = extension.getShaders.call(path, extension);
      expect(plugins?.map(({name}) => name)).toEqual(['lineFade', 'lineBlur']);
      expect(plugins?.[1].injections).toEqual(expect.arrayContaining([
        expect.objectContaining({stage: 'fragment', target: '#main-end', glsl: expect.stringContaining('edgePixels')}),
        expect.objectContaining({stage: 'vertex', target: 'DECKGL_FILTER_SIZE', glsl: expect.stringContaining('lineFade_blur =')})
      ]));
      if (!defines) throw new Error('Expected line blur shader defines');
      expect(Boolean(defines.LINE_BLUR_PER_FEATURE)).toBe(perFeature);

      const gpu = fakeLayer({pathTesselator: {}}, 'webgpu');
      extension.initializeState.call(gpu, undefined as any, extension);
      expect(Object.keys(gpu.attributes)).toEqual(perFeature ? ['instanceLineBlur'] : []);
      expect(extension.getShaders.call(gpu, extension).plugins?.[1].module?.source).toContain('LineBlurUniforms');
      const other = fakeLayer({});
      extension.initializeState.call(other, undefined as any, extension);
      expect(other.attributes).toEqual({});
      expect(extension.getShaders.call(other, extension)).toEqual({});
    }
  });

  test('sets the uniform at a draw when the blur or the model changes', () => {
    const extension = new LineBlurExtension();
    const setShaderModuleProps = vi.fn();
    const layer = {...fakeLayer({pathTesselator: {}}), setShaderModuleProps};
    layer.context.viewport = {zoom: 12.1};
    let models: object[] = [{}];
    layer.getModels = () => models;
    const draw = (props: Record<string, unknown>, drawn = extension) => {
      setShaderModuleProps.mockClear();
      layer.props = props;
      drawn.draw.call(layer, {}, drawn);
      return setShaderModuleProps.mock.calls.map(([{lineBlur}]) => lineBlur.blur);
    };
    expect(draw({getBlur: 3})).toEqual([3]);
    expect(draw({getBlur: 3})).toEqual([]);
    expect(draw({getBlur: -1})).toEqual([0]);
    models = [{}];
    expect(draw({getBlur: 0})).toEqual([0]);

    // The zoom paint has the blur of the zoom of the view.
    const values = createZoomPaintValues();
    const zoomPaint = new ZoomPaint(zoom => {
      values[getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, 0) + 3] = zoom - 10;
      return values;
    }, 1);
    expect(draw({getBlur: 0, zoomPaint})[0]).toBeCloseTo(2.1, 5);
    layer.context.viewport = {zoom: 12.2};
    expect(draw({getBlur: 0, zoomPaint})[0]).toBeCloseTo(2.2, 5);

    // The attribute has the blur of each feature.
    models = [{}];
    expect(draw({getBlur: () => 5}, new LineBlurExtension({perFeature: true}))).toEqual([0]);

    layer.state = {};
    models = [{}];
    expect(draw({getBlur: 7})).toEqual([]);
  });
});
