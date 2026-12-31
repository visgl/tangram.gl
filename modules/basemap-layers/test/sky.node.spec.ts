// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  FirstPersonViewport,
  _GlobeViewport as GlobeViewport,
  OrthographicViewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {
  BasemapSkyLayer,
  type BasemapSkyLayerProps,
  SKY_MODE_ATMOSPHERE,
  SKY_MODE_GLOBE,
  SKY_MODE_MAP,
  getAtmosphereAltitudeBlend,
  getSkyUniforms,
  getSunDirection
} from '../src/atmosphere-layer';
import {GroundFogLayer} from '../src/ground-fog-layer';
import {getBasemapLayers} from '../src/index';
import {evaluateStyleSky} from '../src/style-expression';

const SKY = {
  'sky-color': '#199EF3',
  'horizon-color': '#ffffff',
  'sky-horizon-blend': 0.5,
  'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0]
};

const STYLE: any = {
  version: 8,
  sources: {},
  sky: SKY,
  layers: [{id: 'background', type: 'background', paint: {'background-color': '#ffeedd'}}]
};

const LIGHT: BasemapSkyLayerProps['light'] = {anchor: 'viewport', position: [1.15, 210, 30]};

describe('evaluateStyleSky', () => {
  test('takes the style spec defaults for a sky without properties', () => {
    expect(evaluateStyleSky({}, 0)).toEqual({
      'sky-color': [136, 198, 252, 1],
      'horizon-color': [255, 255, 255, 1],
      'fog-color': [255, 255, 255, 1],
      'sky-horizon-blend': 0.8,
      'horizon-fog-blend': 0.8,
      'fog-ground-blend': 0.5,
      'atmosphere-blend': 0.8
    });
  });

  test('evaluates constants and zoom expressions', () => {
    const sky = evaluateStyleSky(SKY, 11);
    expect(sky['sky-color']).toEqual([25, 158, 243, 1]);
    expect(sky['sky-horizon-blend']).toBe(0.5);
    expect(sky['atmosphere-blend']).toBeCloseTo(0.5);
    expect(evaluateStyleSky(SKY, 13)['atmosphere-blend']).toBe(0);
    expect(
      evaluateStyleSky({'sky-color': ['interpolate', ['linear'], ['zoom'], 0, '#000000', 10, '#ffffff']}, 5)[
        'sky-color'
      ].map(Math.round)
    ).toEqual([128, 128, 128, 1]);
  });

  test('takes the default for an invalid value', () => {
    const sky = evaluateStyleSky({'sky-color': 'not a color', 'fog-ground-blend': 'high'}, 0);
    expect(sky['sky-color']).toEqual([136, 198, 252, 1]);
    expect(sky['fog-ground-blend']).toBe(0.5);
  });

  test('keeps a transparent color transparent', () => {
    expect(evaluateStyleSky({'horizon-color': 'rgba(0, 0, 0, 0)'}, 0)['horizon-color']).toEqual([
      0, 0, 0, 0
    ]);
  });
});

describe('the sky layers of getBasemapLayers', () => {
  const getLayers = (options: Record<string, unknown> = {}) =>
    getBasemapLayers({
      idPrefix: 'test',
      styleDefinition: STYLE,
      zoom: 5,
      globe: {config: {atmosphere: true}},
      ...options
    } as any);
  const skyLayers = (layers: any[]) => layers.filter(layer => layer instanceof BasemapSkyLayer);

  test('draw no sky by default, so that apps without atmosphere: true do not change', () => {
    for (const mode of ['map', 'globe']) {
      expect(skyLayers(getLayers({mode, globe: undefined}))).toEqual([]);
    }
  });

  test('on a map, draw the sky first', () => {
    const layers = getLayers({mode: 'map'});
    expect(layers[0]).toBeInstanceOf(BasemapSkyLayer);
    expect(skyLayers(layers).map(layer => layer.props.pass)).toEqual(['sky']);
    // The layer evaluates the style's sky at the zoom of the view in each frame.
    expect(layers[0].props.sky).toBe(SKY);
    expect(layers[0].props.zoom).toBe(5);
    expect(layers[0].props.light).toEqual(LIGHT);
  });

  test('on a globe, draw the sky first and the atmosphere over the style layers', () => {
    const layers = getLayers({mode: 'globe'});
    expect(layers[0]).toBeInstanceOf(BasemapSkyLayer);
    expect(skyLayers(layers).map(layer => layer.props.pass)).toEqual(['sky', 'atmosphere']);
    const atmosphere = layers.findIndex(layer => layer.props.pass === 'atmosphere');
    expect(atmosphere).toBeGreaterThan(layers.findIndex(layer => layer.id === 'test-background'));
  });

  test('give the sky the color of the ground of the globe: the last opaque background', () => {
    const globeColor = (layers: unknown[]) => {
      const styleDefinition = {...STYLE, layers};
      return getLayers({mode: 'globe', styleDefinition})[0].props.globeColor;
    };
    const background = (paint: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      id: `background-${Object.keys(paint).join('-')}`,
      type: 'background',
      paint,
      ...extra
    });
    expect(globeColor(STYLE.layers)).toEqual([255, 238, 221, 255]);
    expect(
      globeColor([background({'background-color': '#ff0000'}), ...STYLE.layers])
    ).toEqual([255, 238, 221, 255]);
    // A hidden background, or none: the fallback that the globe draws.
    expect(globeColor([])).toEqual([10, 24, 46, 255]);
    expect(globeColor([background({}, {layout: {visibility: 'none'}})])).toEqual([10, 24, 46, 255]);
    // A pattern or a translucent background: no color, so the sky does not draw a different one.
    expect(globeColor([background({'background-pattern': 'dots'})])).toBeNull();
    expect(globeColor([background({'background-opacity': 0.5})])).toBeNull();
    expect(globeColor([background({'background-color': 'rgba(0, 0, 0, 0.5)'})])).toBeNull();
  });

  test('give the sky the color of a background at the zoom of the frame', () => {
    const opacity = ['step', ['zoom'], 1, 4.1, 0.5];
    const layers = [{id: 'background', type: 'background', paint: {'background-opacity': opacity}}];
    const [{props}] = getLayers({mode: 'globe', styleDefinition: {...STYLE, layers}});
    expect(props.globeColorAtZoom(4)).toEqual([0, 0, 0, 1]);
    expect(props.globeColorAtZoom(4.2)[3]).toBeCloseTo(0.5, 2);
    expect(getLayers({mode: 'globe'})[0].props.globeColorAtZoom).toBeNull();
  });

  test('draw no sky for a style without sky, as MapLibre GL JS', () => {
    const style = {...STYLE, sky: undefined};
    expect(skyLayers(getLayers({mode: 'globe', styleDefinition: style}))).toEqual([]);
  });

  test('draw no sky with atmosphere: false, or in projected and first-person views', () => {
    expect(skyLayers(getLayers({mode: 'globe', globe: {config: {atmosphere: false}}}))).toEqual([]);
    expect(skyLayers(getLayers({projected: true}))).toEqual([]);
    expect(skyLayers(getLayers({firstPerson: true}))).toEqual([]);
  });

  describe('the fog of a map', () => {
    const [symbol, fill] = ['symbol', 'fill'].map(type => ({
      id: type,
      type,
      source: 'data',
      ...(type === 'symbol' && {layout: {'text-field': 'A'}})
    }));
    const sources = {data: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}};
    const getIds = (layers: object[], options: Record<string, unknown> = {}, style: object = {}) =>
      getLayers({
        mode: 'map',
        styleDefinition: {...STYLE, sources, layers, ...style},
        ...options
      })
        .flat()
        .map((layer: any) => (layer instanceof GroundFogLayer ? 'fog' : layer.id));

    test('is after the last flat layer of the style that is visible', () => {
      const circle = {id: 'circle', type: 'circle', source: 'data'};
      const layers = [...STYLE.layers, circle, {...fill, minzoom: 8}, symbol];
      const getAfterFog = (zoom: number, options: object = {}) => {
        const ids = getIds(layers, {zoom, ...options});
        return ids.slice(ids.indexOf('fog') + 1);
      };
      expect(getAfterFog(9)).toHaveLength(1);
      expect(getAfterFog(9)[0]).toContain('symbol');
      // Before the layer that draws the circles.
      expect(getAfterFog(5)).toHaveLength(2);
      expect(getAfterFog(5)[0]).toBe('test-data');
      expect(getIds([...STYLE.layers, symbol].reverse()).at(-1)).toBe('fog');
    });

    test('is after the last visible flat layer of one source, with the same layers at all zooms', () => {
      const circle = {id: 'circle', type: 'circle', source: 'data'};
      const line = {id: 'line', type: 'line', source: 'data', minzoom: 8};
      const layers = [...STYLE.layers, fill, circle, line];
      const circles = 'test-data-"circle"';
      expect(getIds(layers, {zoom: 5}).slice(-3)).toEqual(['test-data', 'fog', circles]);
      expect(getIds(layers, {zoom: 9}).slice(-3)).toEqual(['test-data', circles, 'fog']);
      // Without a zoom limit, nothing can be after the fog.
      expect(getIds([...STYLE.layers, fill, circle, {...line, minzoom: 0}]).slice(-2)).toEqual([
        'test-data',
        'fog'
      ]);
      // Without fog, the layers of a source stay together.
      expect(getIds(layers, {zoom: 5}, {sky: undefined}).at(-1)).toBe('test-data');
    });

    test('is under the layers that an application inserts after it', () => {
      const inserted = {id: 'inserted'};
      const insertLayers = [{beforeId: 'symbol', layers: inserted}];
      const ids = getIds([...STYLE.layers, symbol], {insertLayers});
      expect(ids.slice(2, 4)).toEqual(['fog', 'inserted']);
      const first = [{beforeId: 'background', layers: inserted}];
      expect(getIds([...STYLE.layers, symbol], {insertLayers: first}).slice(1, 4)).toEqual([
        'inserted',
        'test-background',
        'fog'
      ]);
    });

    test('is not in a style without flat layers, on a terrain, on a globe or without `atmosphere`', () => {
      const terrain = {
        sources: {...sources, dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png']}},
        terrain: {source: 'dem'}
      };
      expect(getIds(STYLE.layers)).toContain('fog');
      expect(getIds([symbol])).not.toContain('fog');
      expect(getIds([{...fill, layout: {visibility: 'none'}}])).not.toContain('fog');
      expect(getIds(STYLE.layers, {}, terrain)).not.toContain('fog');
      expect(getIds(STYLE.layers, {mode: 'globe'})).not.toContain('fog');
      expect(getIds(STYLE.layers, {globe: undefined})).not.toContain('fog');
      expect(getIds(STYLE.layers, {}, {sky: undefined})).not.toContain('fog');
    });
  });

  test('draw the sky with basemap: false', () => {
    const layers = getLayers({mode: 'globe', globe: {config: {atmosphere: true, basemap: false}}});
    expect(skyLayers(layers)).toHaveLength(2);
  });
});

describe('getSkyUniforms', () => {
  const sky = evaluateStyleSky(SKY, 5);

  test('places the horizon line of a map as MapLibre GL JS does', () => {
    for (const pitch of [0, 60, 70, 80, 85]) {
      const viewport = new WebMercatorViewport({width: 400, height: 300, zoom: 5, pitch});
      const uniforms = getSkyUniforms(viewport, {pass: 'sky', sky, light: LIGHT})!;
      // MapLibre's camera-to-center distance for its default field of view, in pixels.
      const cameraToCenter = 150 / Math.tan(Math.atan(0.5 / 1.5));
      const pitchRadians = (pitch * Math.PI) / 180;
      const horizon =
        cameraToCenter *
        Math.min(
          Math.tan(Math.PI / 2 - pitchRadians) * 0.85,
          Math.tan((89.25 * Math.PI) / 180 - pitchRadians)
        );
      expect(uniforms.options[0]).toBe(SKY_MODE_MAP);
      expect(uniforms.screen[0]).toBe(300);
      expect(uniforms.screen[1]).toBeCloseTo(cameraToCenter, 6);
      expect(uniforms.screen[2]).toBeCloseTo(150 + horizon, 4);
      expect(uniforms.screen[3]).toBe(0.5 * 150);
      expect(uniforms.skyColor.map(value => Math.round(value * 255))).toEqual([25, 158, 243, 255]);
    }
  });

  test('starts the sky at the far plane of MapLibre GL JS where this is above the horizon line', () => {
    const viewport = new WebMercatorViewport({width: 400, height: 300, latitude: 45, zoom: 19, pitch: 80});
    const {screen} = getSkyUniforms(viewport, {pass: 'sky', sky, light: LIGHT})!;
    // The far plane of MapLibre's camera, over the distance to the center (see `getFogDistances`).
    const far = 81.71733109623611;
    const [cameraToCenter, pitch] = [450, (80 * Math.PI) / 180];
    const horizon = (cameraToCenter * Math.cos(pitch) * (1 - 1 / far)) / Math.sin(pitch) - 1;
    expect(screen[2]).toBeCloseTo(150 + horizon, 2);
    expect(horizon).toBeGreaterThan(cameraToCenter * Math.tan((10 * Math.PI) / 180) * 0.85 + 9);
  });

  test('moves the horizon line of a map with top and bottom padding, as the ground moves', () => {
    for (const padding of [
      {top: 120, bottom: 0},
      {top: 0, bottom: 90},
      {top: 40, bottom: 100}
    ]) {
      const props = {width: 400, height: 300, longitude: 10, latitude: 45, zoom: 5, pitch: 70};
      const plain = new WebMercatorViewport(props);
      const padded = new WebMercatorViewport({...props, padding: {left: 0, right: 0, ...padding}});
      const plainY = getSkyUniforms(plain, {pass: 'sky', sky, light: LIGHT})!.screen[2];
      const paddedY = getSkyUniforms(padded, {pass: 'sky', sky, light: LIGHT})!.screen[2];
      // The point at the center of the map moves on the screen; screen[2] counts up from the bottom.
      const groundShift = padded.project([10, 45])[1] - plain.project([10, 45])[1];
      expect(groundShift).not.toBe(0);
      if (padding.top > padding.bottom) {
        // MapLibre's far plane moves away with the top padding, to the end of the ground above the line.
        expect(paddedY - plainY).toBeGreaterThan(-groundShift + 10);
        expect(paddedY).toBeLessThan(plainY);
      } else {
        expect(paddedY - plainY).toBeCloseTo(-groundShift, 3);
      }
    }
  });

  test('gives the ground plane in view space', () => {
    const viewport = new WebMercatorViewport({width: 400, height: 300, zoom: 5, pitch: 75});
    const {ground, options, inverseProjection} = getSkyUniforms(viewport, {pass: 'sky', sky, light: LIGHT})!;
    const ray = (y: number) => {
      const near = inverseProjection.transform([0, y, -1, 1]) as number[];
      return [near[0] / near[3], near[1] / near[3], near[2] / near[3]];
    };
    // The ray through the center of the view meets the ground at the camera-to-center distance.
    const center = ray(0);
    const facing = ground[0] * center[0] + ground[1] * center[1] + ground[2] * center[2];
    expect(facing).toBeLessThan(0);
    const distance = ground[3] / facing;
    // deck.gl's camera is 1.5 view heights from the center, in view space units.
    expect(distance * Math.hypot(...center)).toBeCloseTo(1.5, 6);
    // The ray through the top of the view meets the ground beyond the far plane, or not at all.
    const top = ray(1);
    const topFacing = ground[0] * top[0] + ground[1] * top[1] + ground[2] * top[2];
    expect(topFacing >= 0 || -top[2] * (ground[3] / topFacing) > options[1]).toBe(true);
  });

  test('draws the atmosphere only on a globe, and the sky on a map or a globe', () => {
    const map = new WebMercatorViewport({width: 400, height: 300, zoom: 5, pitch: 60});
    expect(getSkyUniforms(map, {pass: 'atmosphere', sky, light: LIGHT})).toBeNull();
    const globe = new GlobeViewport({width: 400, height: 300, zoom: 2});
    expect(getSkyUniforms(globe, {pass: 'sky', sky, light: LIGHT})!.options[0]).toBe(SKY_MODE_GLOBE);
    expect(getSkyUniforms(globe, {pass: 'atmosphere', sky, light: LIGHT})!.options[0]).toBe(
      SKY_MODE_ATMOSPHERE
    );
  });

  test('gives the color of the ground of a globe, premultiplied, or transparent', () => {
    const globe = new GlobeViewport({width: 400, height: 300, zoom: 2});
    const globeColor = [255, 0, 51, 255];
    expect(getSkyUniforms(globe, {pass: 'sky', sky, light: LIGHT, globeColor})!.globeColor).toEqual([
      1, 0, 0.2, 1
    ]);
    expect(getSkyUniforms(globe, {pass: 'sky', sky, light: LIGHT})!.globeColor).toEqual([0, 0, 0, 0]);
    const map = new WebMercatorViewport({width: 400, height: 300, zoom: 5, pitch: 60});
    expect(getSkyUniforms(map, {pass: 'sky', sky, light: LIGHT, globeColor})!.globeColor).toEqual([
      0, 0, 0, 0
    ]);
  });

  test('draws nothing in other views', () => {
    const views = [
      new OrthographicViewport({width: 400, height: 300}),
      new FirstPersonViewport({width: 400, height: 300, longitude: 0, latitude: 0, pitch: 10})
    ];
    for (const viewport of views) {
      expect(getSkyUniforms(viewport, {pass: 'atmosphere', sky, light: LIGHT})).toBeNull();
    }
    expect(getSkyUniforms(views[0], {pass: 'sky', sky, light: LIGHT})).toBeNull();
  });

  test('gives the globe in view space, and fades the atmosphere in with altitude', () => {
    const near = new GlobeViewport({width: 400, height: 300, zoom: 9});
    const far = new GlobeViewport({width: 400, height: 300, zoom: 1});
    const nearUniforms = getSkyUniforms(near, {pass: 'sky', sky, light: LIGHT})!;
    const farUniforms = getSkyUniforms(far, {pass: 'sky', sky, light: LIGHT})!;
    for (const {globe} of [nearUniforms, farUniforms]) {
      // The globe is straight ahead of the camera, below the center of the view.
      expect(Math.abs(globe[0])).toBeLessThan(1e-9);
      expect(globe[2]).toBeLessThan(0);
      expect(Math.hypot(globe[0], globe[1], globe[2])).toBeGreaterThan(globe[3]);
    }
    expect(farUniforms.sun[3]).toBeCloseTo(sky['atmosphere-blend'], 6);
    expect(nearUniforms.sun[3]).toBeLessThan(farUniforms.sun[3]);
    // Close to the globe, the atmosphere is not drawn.
    const closest = new GlobeViewport({width: 400, height: 300, zoom: 11.5});
    expect(getSkyUniforms(closest, {pass: 'atmosphere', sky, light: LIGHT})).toBeNull();
  });
});

describe('getAtmosphereAltitudeBlend', () => {
  test('rises from one to ten atmosphere heights above the globe', () => {
    const radius = 6371;
    expect(getAtmosphereAltitudeBlend(50, radius)).toBe(0);
    expect(getAtmosphereAltitudeBlend(100, radius)).toBe(0);
    expect(getAtmosphereAltitudeBlend(550, radius)).toBeCloseTo(0.5);
    expect(getAtmosphereAltitudeBlend(1000, radius)).toBe(1);
  });
});

describe('getSunDirection', () => {
  test('places the sun of the viewport anchor opposite the light position', () => {
    // MapLibre's default light: azimuthal 210 and polar 30 degrees.
    const sun = getSunDirection(LIGHT, []);
    const azimuthal = (300 * Math.PI) / 180;
    const polar = (30 * Math.PI) / 180;
    expect(sun[0]).toBeCloseTo(-Math.cos(azimuthal) * Math.sin(polar));
    expect(sun[1]).toBeCloseTo(-Math.sin(azimuthal) * Math.sin(polar));
    expect(sun[2]).toBeCloseTo(-Math.cos(polar));
  });

  test('turns the sun of the map anchor with the globe', () => {
    // Polar angle 0: a light on MapLibre's globe z axis, above longitude 0 and latitude 0.
    const light = {anchor: 'map' as const, position: [1, 0, 0] as [number, number, number]};
    const view = (longitude: number, latitude: number) =>
      new GlobeViewport({width: 400, height: 300, zoom: 2, longitude, latitude}).viewMatrix;
    // Over longitude 0, the sun is on the far side of the globe: straight ahead of the camera.
    expect(getSunDirection(light, view(0, 0))[2]).toBeCloseTo(-1);
    // Over longitude 180, it is behind the camera.
    expect(getSunDirection(light, view(180, 0))[2]).toBeCloseTo(1);
    // Over the north pole, north up, longitude 180 is at the top of the view.
    expect(getSunDirection(light, view(0, 90))[1]).toBeCloseTo(1);
  });
});
