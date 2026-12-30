// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, MapView, type Layer} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';

/**
 * Edits of the paint of a line, a fill and a circle layer, and of the type of a layer, for one GPU
 * backend. The browser suite of this module runs these tests on the backend of its test lane, and
 * the rendering suite on WebGL and WebGPU. The basemap keeps the tiles of a source that stays the
 * same, and deck.gl keeps the state of their layers. The new style can need other extensions or
 * layer classes, and must draw as in a new layer.
 */

type Paint = Record<string, unknown>;
/** A layer of a style, and the props of `getStyleLayerProps`. */
type StyleEdit = {
  type: string;
  /** By default, the polygon and the points. */
  source?: keyof typeof SOURCES;
  paint: Paint;
  layout?: Record<string, unknown>;
  layerProps?: Record<string, unknown>;
};

const ZOOM = 10;
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** ZOOM);

/** The same objects for each layer, so that an edit keeps the tiles. */
const SOURCES = {
  data: {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: [
        createFeature('Polygon', [[[-40, -40], [40, -40], [40, 40], [-40, 40], [-40, -40]]]),
        createFeature('MultiPoint', [[-20, 0], [20, 10]])
      ]
    }
  },
  route: {
    type: 'geojson',
    lineMetrics: true,
    data: createFeature('LineString', [[-50, -20], [0, 20], [50, -10]])
  },
  dem: {type: 'raster-dem', tiles: ['https://example.com/dem/{z}/{x}/{y}'], encoding: 'terrarium', tileSize: 256},
  raster: {type: 'raster', tiles: ['https://example.com/raster/{z}/{x}/{y}'], tileSize: 256},
  image: {
    type: 'image',
    url: 'https://example.com/image',
    coordinates: toDegrees([[-40, 40], [40, 40], [40, -40], [-40, -40]])
  }
};
const LOAD_OPTIONS = {fetch: fetchResource};

const getZoomValue = (first: unknown, last: unknown) => ['interpolate', ['linear'], ['zoom'], 5, first, 12, last];

const FILLS: Record<string, Paint> = {
  color: {'fill-color': '#00ff00'},
  outline: {'fill-color': '#00ff00', 'fill-outline-color': '#ff0000'},
  pattern: {'fill-pattern': 'stripes'},
  translate: {'fill-color': '#00ff00', 'fill-translate': [10, 10]},
  zoom: {'fill-color': getZoomValue('#ff0000', '#00ff00')},
  'feature zoom': {'fill-color': getZoomValue(['get', 'color'], '#00ff00')}
};
const DASHES = {'line-dasharray': [1.5, 1]};
const GRADIENT = {
  'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#0000ff']
};
const FEATURE_BLUR = {'line-blur': ['*', 8, ['get', 'blur']]};
const ZOOM_WIDTH = {'line-width': getZoomValue(4, 16)};
const OFFSET = {'line-offset': 7};
/** The paint of a line, 12 pixels wide by default. */
const LINES: Record<string, Paint> = {
  color: {},
  'zoom width': ZOOM_WIDTH,
  dashes: DASHES,
  gradient: GRADIENT,
  'dashes and a gradient': {...DASHES, ...GRADIENT},
  'other dashes and a gradient': {...GRADIENT, 'line-dasharray': [1, 2]},
  pattern: {'line-pattern': 'stripes'},
  'plain pattern': {'line-pattern': 'plain'},
  'narrow pattern': {'line-pattern': 'stripes', 'line-width': 6},
  'feature blur': FEATURE_BLUR,
  'zoom width and a feature blur': {...ZOOM_WIDTH, ...FEATURE_BLUR},
  offset: OFFSET,
  'offset and a feature blur': {...OFFSET, ...FEATURE_BLUR},
  gap: {'line-width': 6, 'line-gap-width': 8},
  'dashes, a gradient and an offset': {...DASHES, ...GRADIENT, ...OFFSET}
};
const RED = {'circle-radius': 12, 'circle-color': '#ff0000'};
const CIRCLES: Record<string, Paint> = {
  plain: RED,
  zoom: {...RED, 'circle-radius': getZoomValue(5, 14)},
  blur: {...RED, 'circle-blur': 0.5},
  'feature blur': {...RED, 'circle-blur': ['get', 'blur']},
  translate: {...RED, 'circle-translate': [10, 10]}
};

/** An extension of an application that draws in black to green, and animates the value. */
class GreenExtension extends LayerExtension {
  static override extensionName = 'GreenExtension';
  static defaultProps = {getGreen: {type: 'accessor', value: 0}};

  override initializeState(this: Layer) {
    this.getAttributeManager()?.addInstanced({
      instanceGreen: {size: 1, accessor: 'getGreen', transition: true}
    });
  }

  override getShaders() {
    return {
      inject: {
        'vs:#decl': 'in float instanceGreen;',
        'vs:DECKGL_FILTER_COLOR': 'color.rgb = vec3(0.0, instanceGreen, 0.0);'
      }
    };
  }
}

/** Degrees of coordinates that are in pixels east and north of the center of the view. */
function toDegrees(value: unknown): unknown {
  return Array.isArray(value) ? value.map(toDegrees) : (value as number) * DEGREES_PER_PIXEL;
}

function createFeature(type: string, coordinates: unknown) {
  return {
    type: 'Feature',
    properties: {color: '#ff0000', blur: 0.5},
    geometry: {type, coordinates: toDegrees(coordinates)}
  };
}

/** The images of the sources, of which the elevations are a plain at 3000 meters, and a sprite. */
async function fetchResource(url: string | URL | Request): Promise<Response> {
  const path = new URL(String(url)).pathname;
  if (path === '/sprite.json') {
    return Response.json({
      stripes: {x: 0, y: 0, width: 16, height: 8, pixelRatio: 1},
      plain: {x: 8, y: 0, width: 8, height: 8, pixelRatio: 1}
    });
  }
  const colors = path.startsWith('/dem/') ? ['rgb(139, 184, 0)'] : ['red', 'blue'];
  const [width, height] = path === '/sprite.png' ? [16, 8] : [256, 256];
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  for (const [index, color] of colors.entries()) {
    context.fillStyle = color;
    context.fillRect((index * width) / colors.length, 0, width / colors.length, height);
  }
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

/** Registers the tests of style edits for one GPU backend. */
export function defineStyleEditTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options, {isDeviceShared: true});

  /** Draws a white basemap with one layer, or edits the style of the basemap drawn before. */
  const draw = ({source = 'data', layerProps, ...layer}: StyleEdit, update = false) =>
    render(
      [new BasemapLayer({
        id: 'basemap',
        mode: 'map',
        loadOptions: LOAD_OPTIONS,
        getStyleLayerProps: ({id}) => (layerProps && id === 'layer' ? layerProps : null),
        style: {
          version: 8,
          sprite: 'https://example.com/sprite',
          sources: SOURCES,
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
            {id: 'layer', ...(layer.type !== 'background' && {source}), ...layer}
          ]
        } as any
      })],
      {view: new MapView({id: 'edits'}), viewState: {longitude: 0, latitude: 0, zoom: ZOOM}, update}
    );

  const expectSameFrame = async (previous: StyleEdit, edit: StyleEdit) => {
    const expected = await draw(edit);
    await draw(previous);
    const image = await draw(edit, true);
    const isDrawn = (value: number, index: number) => index % 4 !== 3 && value < 128;
    expect(expected.data.filter(isDrawn).length).toBeGreaterThan(500);
    expect(image.data.filter((value, index) => Math.abs(value - expected.data[index]) > 3).length).toBe(0);
  };

  const LAYERS: Record<string, StyleEdit> = {
    fill: {type: 'fill', paint: FILLS.outline},
    line: {type: 'line', paint: {'line-width': 6}},
    'dashed line': {type: 'line', paint: {'line-width': 6, 'line-dasharray': [2, 1]}},
    extrusion: {
      type: 'fill-extrusion',
      paint: {'fill-extrusion-color': '#0000ff', 'fill-extrusion-height': 10}
    },
    circle: {type: 'circle', paint: RED},
    symbol: {
      type: 'symbol',
      layout: {'icon-image': 'stripes', 'icon-size': 3, 'icon-allow-overlap': true},
      paint: {}
    },
    heatmap: {type: 'heatmap', paint: {'heatmap-radius': 40}},
    relief: {
      type: 'color-relief',
      source: 'dem',
      paint: {'color-relief-color': ['interpolate', ['linear'], ['elevation'], 0, '#00ff00', 1, '#0000ff']}
    },
    hillshade: {
      type: 'hillshade',
      source: 'dem',
      paint: {
        // A light from above, which draws flat ground in the highlight color.
        'hillshade-method': 'basic',
        'hillshade-illumination-altitude': 90,
        'hillshade-highlight-color': '#ff0000'
      }
    },
    raster: {type: 'raster', source: 'raster', paint: {'raster-fade-duration': 0}},
    image: {type: 'raster', source: 'image', paint: {}},
    background: {type: 'background', paint: {'background-color': '#00ff00'}}
  };

  describe(`${options.deviceType}: an edit of the type of a layer`, () => {
    // The software GPU of the rendering suite needs seconds to compile a shader. In this order, a
    // test compiles few new ones.
    test.each([
      ['fill', 'circle'],
      ['circle', 'fill'],
      ['line', 'fill'],
      ['dashed line', 'fill'],
      ['fill', 'line'],
      ['fill', 'dashed line'],
      ['fill', 'extrusion'],
      ['extrusion', 'fill'],
      ['extrusion', 'line'],
      ['circle', 'heatmap'],
      ['heatmap', 'symbol'],
      ['symbol', 'circle'],
      ['relief', 'hillshade'],
      ['hillshade', 'relief'],
      ['relief', 'raster'],
      ['raster', 'image'],
      ['image', 'raster'],
      ['raster', 'background'],
      ['background', 'image']
    ])('from %s to %s', (previous, type) => expectSameFrame(LAYERS[previous], LAYERS[type]));
  });

  describe(`${options.deviceType}: an edit of the paint of a line`, () => {
    const getEdit = (name: string): StyleEdit => ({
      type: 'line',
      source: 'route',
      paint: {'line-width': 12, ...LINES[name]}
    });
    test.each([
      ['color', 'gradient'],
      ['color', 'pattern'],
      ['color', 'feature blur'],
      ['dashes', 'dashes and a gradient'],
      ['gradient', 'dashes and a gradient'],
      ['other dashes and a gradient', 'dashes and a gradient'],
      ['dashes and a gradient', 'dashes'],
      ['plain pattern', 'pattern'],
      ['narrow pattern', 'pattern'],
      ['zoom width', 'zoom width and a feature blur'],
      ['offset', 'offset and a feature blur'],
      ['zoom width', 'gap'],
      ['dashes, a gradient and an offset', 'pattern']
    ])('from %s to %s', (previous, paint) => expectSameFrame(getEdit(previous), getEdit(paint)));
  });

  describe(`${options.deviceType}: an edit of the paint of a fill`, () => {
    test.each([
      ['color', 'translate'],
      ['outline', 'pattern'],
      ['pattern', 'outline'],
      ['pattern', 'translate'],
      ['zoom', 'pattern'],
      ['feature zoom', 'color']
    ])('from %s to %s', (previous, paint) =>
      expectSameFrame(
        {type: 'fill', paint: FILLS[previous]},
        {type: 'fill', paint: FILLS[paint]}
      ));
  });

  describe(`${options.deviceType}: an edit of the paint of a circle`, () => {
    test.each([
      ['plain', 'blur'],
      ['blur', 'zoom'],
      ['zoom', 'feature blur'],
      ['feature blur', 'plain']
    ])('from %s to %s', (previous, paint) =>
      expectSameFrame(
        {type: 'circle', paint: CIRCLES[previous]},
        {type: 'circle', paint: CIRCLES[paint]}
      ));
  });

  // deck.gl animates the values of a layer on WebGL only. The edit must add an extension: the layer
  // then starts all extensions again. An edit that keeps the extensions also keeps the animation.
  test.runIf(options.deviceType === 'webgl')('webgl: a new extension ends the animation of an application', () => {
    const extensions = [new GreenExtension()];
    const getEdit = (paint: Paint, green: number): StyleEdit => ({
      type: 'circle',
      paint,
      layerProps: {
        extensions,
        getGreen: green,
        // Longer than the test: a frame of a running animation has another color.
        transitions: {getGreen: 600_000},
        updateTriggers: {getGreen: green}
      }
    });
    return expectSameFrame(getEdit(CIRCLES.plain, 0.2), getEdit(CIRCLES.translate, 0.8));
  });
}
