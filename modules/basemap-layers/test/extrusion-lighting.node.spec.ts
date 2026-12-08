// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  FillExtrusionLightingExtension,
  getFillExtrusionLightDirection
} from '../src/fill-extrusion-lighting-extension.ts';
import {getBasemapLayers} from '../src/index.ts';
import {StyledGeoJsonLayer} from '../src/globe-layers.ts';

const SOURCES = {
  tiles: {
    type: 'vector',
    tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
  }
};

const BUILDING = {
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
  properties: {layerName: 'land'}
};

/** Renders a style's one fill-extrusion layer for one tile. */
function renderExtrusion(
  style: {light?: unknown; paint?: Record<string, unknown>} = {},
  zoom = 15.6,
  options: Record<string, unknown> = {}
): any {
  const styleDefinition = {
    version: 8,
    sources: SOURCES,
    ...(style.light === undefined ? {} : {light: style.light}),
    layers: [
      {
        id: 'building-3d',
        type: 'fill-extrusion',
        source: 'tiles',
        'source-layer': 'land',
        paint: {'fill-extrusion-height': 10, ...style.paint}
      }
    ]
  };
  const layers = getBasemapLayers({idPrefix: 'test', mode: 'map', zoom, styleDefinition, ...options} as any);
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  const [sublayer] = vectorLayer.props.renderSubLayers({
    ...vectorLayer.props,
    id: 'test-tiles-tile',
    data: [BUILDING],
    tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
  });
  return sublayer;
}

describe('fill-extrusion lighting', () => {
  test('shades extrusions with the extension instead of deck.gl lights', () => {
    const sublayer = renderExtrusion();
    expect(
      sublayer.props.extensions.some(
        (extension: unknown) => extension instanceof FillExtrusionLightingExtension
      )
    ).toBe(true);
    expect(sublayer.props.fillExtrusionLight).toBe(DEFAULT_FILL_EXTRUSION_LIGHT);
    expect(sublayer.props.fillExtrusionVerticalGradient).toBe(true);
  });

  test('passes fill-extrusion-vertical-gradient', () => {
    const sublayer = renderExtrusion({paint: {'fill-extrusion-vertical-gradient': false}});
    expect(sublayer.props.fillExtrusionVerticalGradient).toBe(false);
  });

  test("evaluates the style's light at the zoom step, defaulting unset properties", () => {
    const light = {
      anchor: 'map',
      color: '#ff8000',
      intensity: ['interpolate', ['linear'], ['zoom'], 15, 0.2, 16, 0.6]
    };
    const sublayer = renderExtrusion({light});
    const {fillExtrusionLight} = sublayer.props;
    expect(fillExtrusionLight.anchor).toBe('map');
    expect(fillExtrusionLight.position).toEqual([1.15, 210, 30]);
    expect(fillExtrusionLight.color.map((value: number) => Math.round(value * 255))).toEqual([
      255, 128, 0
    ]);
    // At the zoom step 15.5.
    expect(fillExtrusionLight.intensity).toBeCloseTo(0.4, 5);
    // The same light object is kept within the zoom step, so tile sublayers are kept.
    expect(renderExtrusion({light}).props.fillExtrusionLight).toBe(fillExtrusionLight);
  });

  test('takes the default for a light property of the wrong type', () => {
    const sublayer = renderExtrusion({light: {intensity: 'bright', position: [1, 2]}});
    expect(sublayer.props.fillExtrusionLight.intensity).toBe(0.5);
    expect(sublayer.props.fillExtrusionLight.position).toEqual([1.15, 210, 30]);
  });
});

describe('getFillExtrusionLightDirection', () => {
  // MapLibre's default light, at azimuth 210 and polar 30 degrees, lights the walls facing south
  // and east of south (see `getFillExtrusionLightDirection`).
  test('reverses the horizontal part of the light, for walls facing out', () => {
    const [x, y, z] = getFillExtrusionLightDirection(DEFAULT_FILL_EXTRUSION_LIGHT, 0);
    expect(x).toBeCloseTo(-0.2875, 4);
    expect(y).toBeCloseTo(-0.498, 3);
    expect(z).toBeCloseTo(0.996, 3);
  });

  test('turns a viewport-anchored light with the bearing, and not a map-anchored one', () => {
    const viewport = getFillExtrusionLightDirection(DEFAULT_FILL_EXTRUSION_LIGHT, 90);
    expect(viewport[0]).toBeCloseTo(-0.498, 3);
    expect(viewport[1]).toBeCloseTo(0.2875, 4);
    const map = {...DEFAULT_FILL_EXTRUSION_LIGHT, anchor: 'map' as const};
    expect(getFillExtrusionLightDirection(map, 90)).toEqual(getFillExtrusionLightDirection(map, 0));
  });
});

describe('FillExtrusionLightingExtension', () => {
  const extension = new FillExtrusionLightingExtension();
  const layerOn = (type: string, extruded = true): any => ({
    context: {device: {type}},
    state: {polygonTesselator: {}},
    props: {extruded}
  });

  test('shades extruded polygons on WebGL and WebGPU', () => {
    expect(extension.isEnabled(layerOn('webgl'))).toBe(true);
    expect(extension.isEnabled(layerOn('webgpu'))).toBe(true);
    expect(extension.isEnabled(layerOn('webgl', false))).toBe(false);
  });

  test('adds GLSL on WebGL and WGSL on WebGPU', () => {
    const [webgl] = extension.getShaders.call(layerOn('webgl'), extension).plugins;
    const [webgpu] = extension.getShaders.call(layerOn('webgpu'), extension).plugins;
    expect(webgl.injections.map((injection: any) => injection.glsl).join('')).toContain(
      'fillExtrusionLighting_shade'
    );
    expect(webgpu.module.source).toContain('fn fillExtrusionLighting_shade');
    expect(webgpu.injections.map((injection: any) => injection.target)).toEqual([
      '#main-start',
      'DECKGL_FILTER_GL_POSITION',
      'DECKGL_FILTER_COLOR'
    ]);
  });
});

/** Renders a style's one fill layer for one tile, with `options` for `getBasemapLayers`. */
function renderFill(options: Record<string, unknown> = {}, ownProps?: object): any {
  const fill = {id: 'land-fill', type: 'fill', source: 'tiles', 'source-layer': 'land'};
  const styleDefinition = {version: 8, sources: SOURCES, layers: [fill]};
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 15.6,
    styleDefinition,
    ...(ownProps ? {styleLayerProps: new Map([[fill, ownProps]])} : {}),
    ...options
  } as any);
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  const [sublayer] = vectorLayer.props
    .renderSubLayers({
      ...vectorLayer.props,
      id: 'test-tiles-tile',
      data: [BUILDING],
      tile: {index: {x: 0, y: 0, z: 15}}
    })
    .flat()
    .filter(Boolean);
  return sublayer;
}

const hasLightingExtension = (layer: any) =>
  layer.props.extensions.some((extension: unknown) => extension instanceof FillExtrusionLightingExtension);

describe("extrusionLighting: 'deck'", () => {
  test('extrusions use deck.gl lights and cast shadows', () => {
    const sublayer = renderExtrusion({}, 15.6, {extrusionLighting: 'deck'});
    expect(hasLightingExtension(sublayer)).toBe(false);
    expect(sublayer.props.shadowEnabled).not.toBe(false);
  });

  test('flat sublayers do not cast shadows', () => {
    expect(renderFill({extrusionLighting: 'deck'}).props.shadowEnabled).toBe(false);
  });

  test("'style' mode keeps the style light, and sets no shadowEnabled", () => {
    const sublayer = renderExtrusion({}, 15.6, {extrusionLighting: 'style'});
    expect(hasLightingExtension(sublayer)).toBe(true);
    expect(sublayer.props.shadowEnabled).not.toBe(false);
    expect(renderFill().props.shadowEnabled).not.toBe(false);
  });

  test('globe mode gives the same props', () => {
    const options = {extrusionLighting: 'deck', mode: 'globe'};
    expect(hasLightingExtension(renderExtrusion({}, 15.6, options))).toBe(false);
    expect(renderFill(options).props.shadowEnabled).toBe(false);
  });

  test('a shadowEnabled from getStyleLayerProps wins on a flat layer', () => {
    const fill = renderFill({extrusionLighting: 'deck'}, {shadowEnabled: true});
    expect(fill.props.shadowEnabled).toBe(true);
  });

  test('StyledGeoJsonLayer forwards shadowEnabled: false to its sublayers', () => {
    const off = new StyledGeoJsonLayer({id: 'off', data: [], shadowEnabled: false} as any);
    expect(off.getSubLayerProps({id: 'fill'}).shadowEnabled).toBe(false);
    const on = new StyledGeoJsonLayer({id: 'on', data: []} as any);
    expect(on.getSubLayerProps({id: 'fill'}).shadowEnabled).not.toBe(false);
  });
});
