// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {getStyleSubLayers} from './geometry-layers';
import {testLayerAsync} from '@deck.gl/test-utils/vitest';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  FillExtrusionLightingExtension,
  getFillExtrusionAmbientLight,
  getFillExtrusionLightDirection,
  getWallOcclusion
} from '../src/fill-extrusion-lighting-extension.ts';
import {getBasemapLayers} from '../src/index.ts';
import {BasemapLayer} from '../src/basemap-layer.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {LabelTextLayer} from '../src/label-text-layer.ts';
import {WebMercatorViewport} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';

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
  options: Record<string, unknown> = {},
  ownProps?: object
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
  const styleLayerProps = ownProps && new Map([[styleDefinition.layers[0], ownProps]]);
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition,
    styleLayerProps,
    ...options
  } as any);
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  const [sublayer] = vectorLayer.props
    .renderSubLayers({
      ...vectorLayer.props,
      id: 'test-tiles-tile',
      data: [BUILDING],
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
    })
    .flat();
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

  test('takes the color at the zoom of the frame, but not in place of a color of the application', () => {
    const paint = {'fill-extrusion-color': ['interpolate', ['linear'], ['zoom'], 15, '#000000', 16, '#ffffff']};
    const getColor = (ownProps?: object) =>
      renderExtrusion({paint}, 15.6, {}, ownProps).props.fillExtrusionColorAtZoom;
    const getFillColor = [255, 0, 0];
    expect(getColor()(15.5)[0]).toBeCloseTo(0.5, 2);
    expect(getColor({_subLayerProps: {linestrings: {getFillColor}}})).toBeTypeOf('function');
    expect(getColor({getFillColor})).toBeNull();
    expect(getColor({_subLayerProps: {'polygons-fill': {getFillColor}}})).toBeNull();
    // Without the light, or with lines of another color, the color stays that of the step.
    const {props} = renderExtrusion({paint}, 15.6, {}, {extruded: false});
    expect(props.fillExtrusionColorAtZoom).toBeNull();
    expect(props.getFillColor).not.toEqual([255, 255, 255, 255]);
    expect(getColor({wireframe: true})).toBeNull();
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

  test("evaluates the style's ambient light, which is null where the style does not set it", () => {
    const getLight = (light: object) => renderExtrusion({light}).props.fillExtrusionLight;
    expect(getLight({color: '#ff8000'})).toMatchObject({ambientColor: null, ambientIntensity: null});
    const light = getLight({
      'ambient-color': '#0000ff',
      'ambient-intensity': ['interpolate', ['linear'], ['zoom'], 15, 0.2, 16, 0.6]
    });
    expect(light.ambientColor).toEqual([0, 0, 1]);
    expect(light.ambientIntensity).toBeCloseTo(0.4, 5);
    expect(getLight({'ambient-color': 'rgba(0, 255, 0, 0)'}).ambientColor).toEqual([0, 0, 0]);
    expect(getLight({'ambient-color': 5, 'ambient-intensity': 'bright'})).toMatchObject({
      ambientColor: null,
      ambientIntensity: null
    });
  });

  test('takes the default for a light property of the wrong type', () => {
    const sublayer = renderExtrusion({light: {intensity: 'bright', position: [1, 2]}});
    expect(sublayer.props.fillExtrusionLight.intensity).toBe(0.5);
    expect(sublayer.props.fillExtrusionLight.position).toEqual([1.15, 210, 30]);
  });
});

describe('the ambient occlusion of walls', () => {
  const INTENSITY = 'fill-extrusion-ambient-occlusion-wall-intensity';
  const RADIUS = 'fill-extrusion-ambient-occlusion-wall-radius';
  const byZoom = (from: number, to: number) => ['interpolate', ['linear'], ['zoom'], 15, from, 16, to];
  const getProps = (paint: Record<string, unknown>, options = {}) =>
    renderExtrusion({paint}, 15.6, options).props;
  const getShaderText = ({extensions}: any, type: string) => {
    const layer = {context: {device: {type}}, state: {polygonTesselator: {}}, props: {extruded: true}};
    return JSON.stringify(extensions.map((extension: any) => extension.getShaders.call(layer, extension)));
  };

  test('takes the values of the style, with a radius of 3 meters by default', () => {
    expect(getProps({[INTENSITY]: 0.4}).fillExtrusionWallOcclusion).toEqual([0.4, 3]);
    expect(getProps({[INTENSITY]: 0.4, [RADIUS]: 8}).fillExtrusionWallOcclusion).toEqual([0.4, 8]);
  });

  test('takes the values at the zoom of the frame', () => {
    const props = getProps({[INTENSITY]: byZoom(0, 1), [RADIUS]: byZoom(2, 6)});
    expect(props.fillExtrusionWallOcclusion).toEqual([0.5, 4]);
    const [intensity, radius] = props.fillExtrusionWallOcclusionAtZoom(15.75);
    expect(intensity).toBeCloseTo(0.75);
    expect(radius).toBeCloseTo(5);
  });

  test.each(['webgl', 'webgpu'])('without it, the shaders are the same on %s', type => {
    const plain = getProps({});
    expect(getShaderText(plain, type)).not.toMatch(/"fillExtrusionLighting_occluded"|WALL_OCCLUSION":1/);
    for (const paint of [{[INTENSITY]: 0}, {[RADIUS]: 9}, {[INTENSITY]: 1, [RADIUS]: 0}, {[RADIUS]: byZoom(1, 2)}]) {
      const props = getProps(paint);
      expect(props.extensions).toEqual(plain.extensions);
      props.extensions.forEach((extension: unknown, index: number) =>
        expect(extension).toBe(plain.extensions[index])
      );
      expect(props.fillExtrusionWallOcclusion).toBe(plain.fillExtrusionWallOcclusion);
    }
    expect(getShaderText(getProps({[INTENSITY]: 1}), type)).toMatch(/WALL_OCCLUSION":1/);
    // An intensity that is 0 at one zoom only keeps the shaders.
    expect(getShaderText(getProps({[INTENSITY]: byZoom(0, 0)}), type)).toMatch(/WALL_OCCLUSION":1/);
  });

  test('changes nothing with deck.gl lights, which replace the light of the style', () => {
    const {extensions} = getProps({[INTENSITY]: 1}, {extrusionLighting: 'deck'});
    expect(extensions).toEqual(getProps({}, {extrusionLighting: 'deck'}).extensions);
  });

  test('has an intensity up to 1, and none without a radius', () => {
    expect(getWallOcclusion([0.5, 4])).toEqual([0.5, 0.25]);
    expect(getWallOcclusion([2, 4])).toEqual([1, 0.25]);
    expect(getWallOcclusion([0.5, 0])).toEqual([0, 0]);
    expect(getWallOcclusion([0, 4])).toEqual([0, 0]);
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

describe('getFillExtrusionAmbientLight', () => {
  const light = {...DEFAULT_FILL_EXTRUSION_LIGHT, color: [1, 0.5, 0], intensity: 0.75} as const;

  test("is the light's color times 1 - intensity by default, with a minimum color", () => {
    expect(getFillExtrusionAmbientLight(light as any)).toEqual([0.25, 0.125, 0, 0.3]);
  });

  test('takes each of the two values that is set, without the minimum color', () => {
    const ambient = (values: object) => getFillExtrusionAmbientLight({...light, ...values} as any);
    expect(ambient({ambientColor: [0, 0, 1]})).toEqual([0, 0, 0.25, 0]);
    expect(ambient({ambientIntensity: 1})).toEqual([1, 0.5, 0, 0]);
    expect(ambient({ambientColor: [0, 0, 1], ambientIntensity: 0})).toEqual([0, 0, 0, 0]);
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

  test('the tile layer skips a non-casting sublayer, with its sublayers, in the shadow pass', () => {
    const fill = renderFill({extrusionLighting: 'deck'});
    const extrusion = renderExtrusion({}, 15.6, {extrusionLighting: 'deck'});
    const vectorLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 15.6,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: [{id: 'land-fill', type: 'fill', source: 'tiles', 'source-layer': 'land'}]
      },
      extrusionLighting: 'deck'
    } as any).find(layer => layer.id === 'test-tiles');
    const filter = (layer: any, renderPass: string) =>
      vectorLayer.filterSubLayer({layer, renderPass, viewport: null});
    expect(filter(fill, 'shadow')).toBe(false);
    expect(filter(fill, 'draw')).toBe(true);
    expect(filter(extrusion, 'shadow')).toBe(true);
    // Buildings that the style fades out leave no shadow behind.
    const paint = {'fill-extrusion-opacity': 0};
    for (const extrusionLighting of ['deck', 'style']) {
      const transparent = renderExtrusion({paint}, 15.6, {extrusionLighting});
      expect(filter(transparent, 'shadow'), extrusionLighting).toBe(false);
    }
    // The app's own layers keep theirs, as deck.gl draws them.
    const appLayer = new SolidPolygonLayer({id: 'app', opacity: 0});
    const basemap = new BasemapLayer({id: 'basemap', style: {version: 8, sources: {}, layers: []}});
    expect(basemap.filterSubLayer({layer: appLayer, renderPass: 'shadow'} as any)).toBe(true);
  });
});

describe('extrusionLighting on BasemapLayer and non-vector runs', () => {
  const BACKGROUND = {id: 'bg', type: 'background', paint: {'background-color': '#ffffff'}};

  function renderBackground(extrusionLighting?: 'style' | 'deck'): any {
    const layers = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 15,
      styleDefinition: {version: 8, sources: SOURCES, layers: [BACKGROUND]},
      extrusionLighting
    } as any);
    return layers.find(layer => String(layer.id).includes('bg'));
  }

  test('a background does not cast deck.gl shadows in deck mode', () => {
    expect(renderBackground('deck').props.shadowEnabled).toBe(false);
    expect(renderBackground('style').props.shadowEnabled).not.toBe(false);
  });

  /** A basemap with `props` whose style is resolved, set up as deck.gl sets up a layer. */
  function basemap(props: Record<string, unknown> = {}): any {
    const style: any = {
      version: 8,
      sources: SOURCES,
      layers: [{id: 'building-3d', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'land'}]
    };
    const layer: any = new BasemapLayer({id: 'basemap', style, ...props} as any);
    layer.context = {
      layerManager: {},
      viewport: new WebMercatorViewport({width: 256, height: 256, zoom: 15})
    };
    layer.initializeState();
    layer.setState = (partial: Record<string, unknown>) => Object.assign(layer.state, partial);
    layer.state.resolvedStyle = style;
    layer.state.spriteAtlases = [];
    return layer;
  }

  test('skips non-casting style runs, with their sublayers, in the shadow pass', () => {
    const layer = basemap({extrusionLighting: 'deck'});
    const background = renderBackground('deck');
    const filter = (renderPass: string, child: any) =>
      layer.filterSubLayer({layer: child, renderPass, viewport: null});
    expect(filter('shadow', background)).toBe(false);
    expect(filter('draw', background)).toBe(true);
    expect(filter('shadow', renderBackground('style'))).toBe(true);
  });

  test("defaults to 'style' and passes 'deck' to the vector tile layers", () => {
    expect(BasemapLayer.defaultProps.extrusionLighting).toBe('style');
    const vector = (layer: any) =>
      layer.renderLayers().flat(Infinity).find((sublayer: any) => sublayer.id === 'basemap-tiles');
    expect(vector(basemap({extrusionLighting: 'deck'})).props.extrusionLighting).toBe('deck');
    expect(vector(basemap()).props.extrusionLighting).toBeUndefined();
  });
});

describe('extrusionLighting at runtime', () => {
  test('a tile kept from the last render gets new sublayers when the mode changes', () => {
    const style = {
      version: 8,
      sources: SOURCES,
      layers: [
        {id: 'land-fill', type: 'fill', source: 'tiles', 'source-layer': 'land'},
        {id: 'building-3d', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'land'}
      ]
    };
    const render = (extrusionLighting: 'style' | 'deck', previous?: Map<string, any>) => {
      const layers = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 15.6,
        styleDefinition: style,
        extrusionLighting
      } as any);
      const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
      return vectorLayer.props
        .renderSubLayers({
          ...vectorLayer.props,
          id: 'test-tiles-tile',
          data: [BUILDING],
          tile: {index: {x: 0, y: 0, z: 15}},
          previousTileLayers: previous
        })
        .flat()
        .filter(Boolean);
    };
    const before: any[] = render('style');
    const previous = new Map(before.map(layer => [layer.id, layer]));
    const after: any[] = render('deck', previous);
    expect(after.map(layer => layer.id)).toEqual(before.map(layer => layer.id));
    const [fill, extrusion] = after;
    expect(fill.props.shadowEnabled).toBe(false);
    expect(hasLightingExtension(extrusion)).toBe(false);
  });
});

describe('extrusionLighting on a mounted BasemapLayer', () => {
  test("a loaded tile's sublayers follow a change from 'style' to 'deck' and back", async () => {
    // A GeoJSON source, so that the tiles are cut locally and load without a network.
    const style = {
      version: 8,
      sources: {
        geo: {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: {
                  type: 'Polygon',
                  coordinates: [
                    [
                      [-0.001, -0.001],
                      [0.001, -0.001],
                      [0.001, 0.001],
                      [-0.001, 0.001],
                      [-0.001, -0.001]
                    ]
                  ]
                },
                properties: {}
              }
            ]
          }
        }
      },
      layers: [
        {id: 'land-fill', type: 'fill', source: 'geo'},
        {id: 'building-3d', type: 'fill-extrusion', source: 'geo'}
      ]
    };
    const viewport = new WebMercatorViewport({
      width: 100,
      height: 100,
      longitude: 0,
      latitude: 0,
      zoom: 15.6
    });
    // The sublayers of the loaded tiles for one style layer (`renderSubLayers` output).
    const tileLayers = (layer: any, styleLayerId: string) =>
      getStyleSubLayers<any>(layer.context.layerManager.getLayers())
        .filter((sublayer: any) => sublayer.id.endsWith(JSON.stringify(styleLayerId)));
    const checks: string[] = [];
    const expectMode = (layer: any, mode: 'style' | 'deck') => {
      const fills = tileLayers(layer, 'land-fill');
      const extrusions = tileLayers(layer, 'building-3d');
      expect(fills.length, `${mode} fills`).toBeGreaterThan(0);
      expect(extrusions.length, `${mode} extrusions`).toBeGreaterThan(0);
      for (const fill of fills) {
        expect(fill.props.shadowEnabled, `${mode} ${fill.id}`).toBe(mode === 'deck' ? false : undefined);
      }
      for (const extrusion of extrusions) {
        expect(hasLightingExtension(extrusion), `${mode} ${extrusion.id}`).toBe(mode === 'style');
      }
      checks.push(mode);
    };
    await testLayerAsync({
      Layer: BasemapLayer,
      createSpy: (obj: any, method: string) => vi.spyOn(obj, method),
      resetSpy: spy => {
        if ('mockClear' in spy && typeof spy.mockClear === 'function') spy.mockClear();
      },
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: "'style'",
          props: {id: 'basemap', style, extrusionLighting: 'style'},
          viewport,
          onAfterUpdate: ({layer}) => {
            if (layer.isLoaded) expectMode(layer, 'style');
          }
        },
        {
          title: "'deck'",
          updateProps: {extrusionLighting: 'deck'},
          onAfterUpdate: ({layer}) => expectMode(layer, 'deck')
        },
        {
          title: "back to 'style'",
          updateProps: {extrusionLighting: 'style'},
          onAfterUpdate: ({layer}) => expectMode(layer, 'style')
        }
      ]
    });
    expect(checks).toEqual(['style', 'deck', 'style']);
  });
});

describe('extrusionLighting: sky, atmosphere and globe background layers', () => {
  const STYLE = {
    version: 8,
    sources: SOURCES,
    sky: {},
    layers: [{id: 'bg', type: 'background', paint: {'background-color': '#ffffff'}}]
  };
  const EXTRA = /-root-sky$|-root-atmosphere$|-background-fallback$|-background-north-pole$/;

  function extraLayers(mode: 'map' | 'globe', extrusionLighting?: 'style' | 'deck'): any[] {
    return getBasemapLayers({
      idPrefix: 'test',
      mode,
      zoom: 3,
      styleDefinition: STYLE,
      globe: {config: {atmosphere: true}},
      extrusionLighting
    } as any)
      .flat(Infinity)
      .filter((layer: any) => EXTRA.test(String(layer.id)));
  }

  test("do not cast deck.gl shadows in 'deck' mode", () => {
    for (const mode of ['map', 'globe'] as const) {
      const layers = extraLayers(mode, 'deck');
      expect(layers.length).toBeGreaterThan(0);
      for (const layer of layers) {
        expect([layer.id, layer.props.shadowEnabled]).toEqual([layer.id, false]);
      }
    }
  });

  test("keep their props in 'style' mode", () => {
    for (const layer of extraLayers('globe', 'style')) {
      expect(layer.props.shadowEnabled).not.toBe(false);
    }
  });
});

describe('extrusionLighting: labels', () => {
  function renderLabels(extrusionLighting?: 'style' | 'deck'): any {
    const place = {id: 'place', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}};
    const vectorLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 8,
      styleDefinition: {version: 8, sources: SOURCES, layers: [place]},
      extrusionLighting
    } as any).find(layer => layer.id === 'test-tiles');
    // `extensions` is set as deck.gl sets it on a mounted layer.
    const mounted = vectorLayer.clone({extensions: []});
    const feature = {
      type: 'Feature',
      properties: {layerName: 'place', name: 'A'},
      geometry: {type: 'Point', coordinates: [0.5, 0.5]}
    };
    const [labels] = vectorLayer.props.renderLabelLayers(
      new Map([[0, [{index: {x: 0, y: 0, z: 8}, features: [feature]}]]]),
      (id: string) => mounted.getSubLayerProps({id}),
      new Set()
    );
    return labels;
  }

  test("labels do not cast deck.gl shadows in 'deck' mode", () => {
    const labels = renderLabels('deck');
    expect(labels.constructor.layerName).toBe('MVTLabelLayer');
    expect(labels.props.shadowEnabled).toBe(false);
  });

  test("labels keep their props in 'style' mode", () => {
    expect(renderLabels('style').props.shadowEnabled).not.toBe(false);
  });
});

describe('extrusionLighting: label sublayers', () => {
  // deck.gl keeps the parent links of a composite's reused sublayers until the composite updates,
  // so the label layers hand `shadowEnabled: false` down to the layers that draw.
  test('MVTLabelLayer hands shadowEnabled: false to its sublayers', () => {
    const layer = new MVTLabelLayer({id: 'labels', shadowEnabled: false} as any).clone({
      extensions: []
    });
    expect(layer.getSubLayerProps({id: 'text'}).shadowEnabled).toBe(false);
  });

  test('LabelTextLayer hands shadowEnabled: false to its sublayers', () => {
    const layer = new LabelTextLayer({id: 'text', shadowEnabled: false} as any).clone({
      extensions: []
    });
    expect(layer.getSubLayerProps({id: 'background'}).shadowEnabled).toBe(false);
  });

  test('label layers set no shadowEnabled when it is not false', () => {
    const labels = new MVTLabelLayer({id: 'labels'} as any).clone({extensions: []});
    const text = new LabelTextLayer({id: 'text'} as any).clone({extensions: []});
    expect('shadowEnabled' in labels.getSubLayerProps({id: 'text'})).toBe(false);
    expect('shadowEnabled' in text.getSubLayerProps({id: 'background'})).toBe(false);
  });
});
