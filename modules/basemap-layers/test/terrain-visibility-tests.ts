// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView, type Deck} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {
  CENTER,
  DEM_SIZE,
  DEM_ZOOM,
  type GetHeight,
  METERS_PER_PIXEL,
  type Place,
  ZOOM,
  createDemFetch,
  getCoordinates
} from './circle-terrain-tests';

/**
 * The tests of the labels, icons and circles behind the ground of a `terrain`, for one GPU backend. The
 * browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * The camera is in the south. A ridge goes from the west to the east.
 */

const BACKGROUND = [32, 64, 96];

/** The style layers of the symbols, all in one color. */
const KINDS = {
  text: {type: 'symbol', layout: {'text-field': 'H', 'text-size': 13}},
  'flat-text': {
    type: 'symbol',
    layout: {'text-field': 'H', 'text-size': 13, 'text-pitch-alignment': 'map'}
  },
  'line-text': {
    type: 'symbol',
    layout: {'text-field': 'H', 'text-size': 13, 'symbol-placement': 'line-center'}
  },
  icon: {type: 'symbol', layout: {'icon-image': 'square'}},
  circle: {type: 'circle', layout: {}},
  'flat-circle': {type: 'circle', layout: {}, paint: {'circle-pitch-alignment': 'map'}},
  // One layer draws these circles for all tiles.
  'sorted-circle': {type: 'circle', layout: {'circle-sort-key': ['get', 'key']}}
};
type Kind = keyof typeof KINDS;

/** The symbols of one kind, in a style layer with the id of the kind. */
type Symbols = {
  kind: Kind;
  places: Place[];
  translate?: [number, number];
  radius?: number;
  /** The height above the ground or above sea level, in pixels. */
  height?: number;
  heightAnchor?: 'ground' | 'absolute';
};

/** The responses to the requests for a sprite with one red square. */
async function fetchSprite(url: string): Promise<Response> {
  if (url.endsWith('.json')) {
    return Response.json({square: {x: 0, y: 0, width: 10, height: 10, pixelRatio: 1}});
  }
  const canvas = new OffscreenCanvas(10, 10);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 10, 10);
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

let sceneCount = 0;

/** A basemap that can highlight its symbols in green. */
class HighlightBasemapLayer extends BasemapLayer<{isHighlighted: boolean}> {
  static layerName = 'HighlightBasemapLayer';

  renderLayers(): any {
    const layers = (super.renderLayers() as any[]).flat(Infinity);
    return this.props.isHighlighted
      ? layers.map(layer =>
          layer?.clone({highlightedFeatureId: 1, highlightColor: [0, 255, 0, 255]})
        )
      : layers;
  }
}

/** A basemap with red symbols on the ground, or without a terrain if there is no height. */
function createBasemap(
  getHeight: GetHeight | null,
  symbols: Symbols[],
  {isHighlighted = false, exaggeration = 1} = {}
) {
  const sources: Record<string, unknown> = {
    dem: {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: DEM_ZOOM
    }
  };
  const layers: unknown[] = [
    {id: 'background', type: 'background', paint: {'background-color': `rgb(${BACKGROUND})`}}
  ];
  for (const {kind, places, translate = [0, 0], radius = 5, height, heightAnchor} of symbols) {
    const {type, layout, paint = {}} = KINDS[kind] as (typeof KINDS)['flat-circle'];
    const data =
      kind === 'line-text'
        ? {
            type: 'MultiLineString',
            coordinates: places.map(([east, north]) =>
              [-9, 9].map(reach => getCoordinates([east + reach, north]))
            )
          }
        : {type: 'MultiPoint', coordinates: places.map(getCoordinates)};
    sources[kind] = {
      type: 'geojson',
      data: {type: 'Feature', id: 1, properties: {key: 1}, geometry: data}
    };
    layers.push({
      id: kind,
      type,
      source: kind,
      ...(type === 'circle'
        ? {
            layout,
            paint: {
              'circle-color': '#ff0000',
              'circle-radius': radius,
              'circle-translate': translate,
              ...paint
            }
          }
        : {
            layout: {
              'text-allow-overlap': true,
              'icon-allow-overlap': true,
              'text-ignore-placement': true,
              'icon-ignore-placement': true,
              ...(height && {'symbol-height-offset': height * METERS_PER_PIXEL}),
              ...(heightAnchor && {'symbol-height-anchor': heightAnchor}),
              ...layout
            },
            paint: {
              'text-color': '#ff0000',
              'text-translate': translate,
              'icon-translate': translate
            }
          })
    });
  }
  const fetchDem = createDemFetch(getHeight ?? (() => 0));
  return new HighlightBasemapLayer({
    id: `terrain-visibility-${sceneCount++}`,
    isHighlighted,
    pickable: true,
    loadOptions: {
      fetch: (url: string) => (url.includes('dem.test') ? fetchDem(url) : fetchSprite(url))
    },
    style: {
      version: 8,
      sprite: 'https://sprites.test/square',
      sources,
      ...(getHeight && {terrain: {source: 'dem', exaggeration}}),
      layers
    }
  } as any);
}

/** The height of the level ground, and of a ridge on it. */
const LEVEL = 10;
const getRidgeHeight: GetHeight = (_east, north) => Math.max(LEVEL, 80 - 2 * Math.abs(north + 10));

/** A row of symbols on the level ground behind the ridge, and one in front of it. */
const BEHIND = 32;
const IN_FRONT = -54;

const VIEW_STATE = {longitude: CENTER, latitude: CENTER, zoom: ZOOM, pitch: 40, bearing: 0};

/**
 * The camera is 147 pixels south of the middle, at a height of 123 pixels. With a higher pitch, a globe shows
 * many more terrain tiles, and a software renderer needs much time for each of them.
 */
const PITCHED_VIEW_STATE = {...VIEW_STATE, pitch: 50};

/** A ridge with gentle slopes, in the far part of a pitched view: the fade behind it is about 20 pixels long. */
const CREST = 75;
const getGentleRidgeHeight: GetHeight = (_east, north) =>
  Math.max(LEVEL, 30 - 0.5 * Math.abs(north - CREST));

/** Kinds that have different shaders. */
const MAIN_KINDS = ['text', 'icon', 'circle'] as const;

/** The pixels of a degree in the coordinates of a `Place`. */
const PIXELS_PER_DEGREE = (512 * 2 ** ZOOM) / 360;

/** The opacity of a symbol at a pixel, over the background. A symbol is red (0), or green (1) with a highlight. */
function getOpacity(image: ImageData, x: number, y: number, channel: 0 | 1 = 0): number {
  return (pixel(image, x, y)[channel] - BACKGROUND[channel]) / (255 - BACKGROUND[channel]);
}

/** The area of the symbols around a pixel, in pixels. A symbol in the next column has other pixels. */
function getInk(image: ImageData, [x, y]: number[], reach = 6): number {
  let ink = 0;
  for (let row = Math.max(0, y - reach); row <= Math.min(SIZE - 1, y + reach); row++) {
    for (let column = Math.max(0, x - reach); column <= Math.min(SIZE - 1, x + reach); column++) {
      // The canvas is white where there is no ground. A red symbol has less green than the ground.
      const isCanvas = pixel(image, column, row)[1] > BACKGROUND[1] + 2;
      ink += isCanvas ? 0 : getOpacity(image, column, row);
    }
  }
  return ink;
}

/** The size of a DEM tile at the zoom of the view, and of its pixels. The mesh has a point at each of their corners. */
const DEM_TILE = 512 * 2 ** (ZOOM - DEM_ZOOM);
const DEM_PIXEL = DEM_TILE / DEM_SIZE;

/** The height of the mesh of a ridge: each point of the mesh has the mean height of the pixels around it. */
function getMeshHeight(getHeight: GetHeight, north: number): number {
  const row = Math.floor(north / DEM_PIXEL);
  const [south, end] = [row, row + 1].map(
    point => (getHeight(0, (point - 0.5) * DEM_PIXEL) + getHeight(0, (point + 0.5) * DEM_PIXEL)) / 2
  );
  return south + (end - south) * (north / DEM_PIXEL - row);
}

/**
 * An independent port of `calculate_visibility` of MapLibre GL JS: the opacity of a symbol on a ridge. The
 * ground is the same at each longitude, so that the plane through the camera and the poles is enough.
 */
function getReferenceOpacity(getHeight: GetHeight, north: number, pitch: number): number {
  const [sin, cos] = [Math.sin, Math.cos].map(trigonometry =>
    trigonometry((pitch * Math.PI) / 180)
  );
  // The camera of a map is 1.5 heights of the view from the center.
  const camera = [-1.5 * SIZE * sin, 1.5 * SIZE * cos];
  const offset = [north - camera[0], getMeshHeight(getHeight, north) - camera[1]];
  const anchorDistance = offset[0] * sin - offset[1] * cos;
  const anchorY = (3 * (offset[0] * cos + offset[1] * sin)) / anchorDistance;
  /** The depth in the clip space, with a near plane at 1/50 of the height of the view. */
  const getDepth = (distance: number) => 1 - (0.04 * SIZE) / distance;
  /** The opacity of the anchor against the first ground from the camera at a clip-space y. */
  const getOpacity = (y: number) => {
    const ray = [sin + (cos * y) / 3, (sin * y) / 3 - cos];
    const isAbove = (distance: number) =>
      camera[1] + ray[1] * distance > getMeshHeight(getHeight, camera[0] + ray[0] * distance);
    let distance = 1;
    while (isAbove(distance) && distance < 10 * SIZE) distance += 0.02;
    const difference = getDepth(distance) + 0.0001 - getDepth(anchorDistance);
    return 1 - Math.max(0, Math.min(1, -difference * 500));
  };
  const opacity = getOpacity(anchorY);
  return opacity > 0.95 ? 1 : (opacity + getOpacity(anchorY + 0.01)) / 2;
}

/** Registers the tests of symbols and circles behind the ground for one GPU backend. */
export function defineTerrainVisibilityTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const map = new MapView({id: 'terrain-visibility-map'});
  const globe = new GlobeView({id: 'terrain-visibility-globe'});
  const flat = new MapView({id: 'terrain-visibility-flat', orthographic: true});

  /** The pixel of a place at a height. */
  const project = (
    view: MapView | GlobeView,
    place: Place,
    height: number,
    viewState = VIEW_STATE
  ) =>
    view
      .makeViewport({width: SIZE, height: SIZE, viewState})!
      .project([...getCoordinates(place), height * METERS_PER_PIXEL])
      .map(Math.floor);

  const kinds = Object.keys(KINDS) as Kind[];
  /** The symbols of each kind have a column of their own. */
  const getEast = (index: number) => (index - (kinds.length - 1) / 2) * 14;
  const rows = kinds.map((kind, index): Symbols => ({
    kind,
    places: [BEHIND, IN_FRONT].map(north => [getEast(index), north])
  }));

  /** The kinds of the symbols that a pick finds in a row of pixels. */
  const pickRow = async (deck: Deck<any>, y: number, layerIds?: string[]) => {
    const infos = await deck.pickObjectsAsync({x: 0, y: y - 2, width: SIZE, height: 5, layerIds});
    const ids = infos.map(({sourceLayer}) => sourceLayer?.id ?? '');
    return kinds.filter(kind =>
      ids.some(id => new RegExp(`^terrain-visibility-\\d+-${kind}(-|$)`).test(id))
    );
  };

  describe.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['map without a perspective', flat],
    ['globe', globe]
  ])(`${deviceType}: symbols on a terrain on a %s`, (_mode, view) => {
    // One test for each kind: a software renderer needs many seconds to compile the shaders of all kinds. The
    // first test also compiles the shaders of the terrain, so the text with its slow shaders is last.
    test.each([...rows].reverse())('are hidden behind a ridge: $kind', async row => {
      const level = await render([createBasemap(() => LEVEL, [row])], {view, viewState: VIEW_STATE});
      const image = await render([createBasemap(getRidgeHeight, [row])], {update: true});
      const [behind, inFront] = row.places.map(place => project(view, place, LEVEL));
      expect(getInk(level, behind), 'pixels without the ridge').toBeGreaterThan(10);
      expect(getInk(image, behind), 'pixels behind the ridge').toBeCloseTo(0);
      const complete = getInk(level, inFront);
      expect(complete, 'pixels in front, without the ridge').toBeGreaterThan(10);
      const part = getInk(image, inFront) / complete;
      expect(part, 'part in front of the ridge').toBeGreaterThan(0.95);
      expect(part, 'part in front of the ridge').toBeLessThan(1.05);
    });

    test.each(MAIN_KINDS)('are not picked behind a ridge: %s', async kind => {
      const row = rows.find(symbols => symbols.kind === kind)!;
      const ridge = createBasemap(getRidgeHeight, [row]);
      const [behind, inFront] = row.places.map(place => project(view, place, LEVEL));
      const picked: Record<string, Kind[]> = {};
      await render([ridge], {
        view,
        viewState: VIEW_STATE,
        inspect: async deck => {
          picked.behind = await pickRow(deck, behind[1]);
          // This pick does not draw the terrain.
          picked.behindInLayers = await pickRow(deck, behind[1], [`${ridge.id}-${kind}`]);
          picked.inFront = await pickRow(deck, inFront[1]);
        }
      });
      expect(picked).toEqual({behind: [], behindInLayers: [], inFront: [kind]});
    });
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(`${deviceType}: symbols on a terrain on a %s fade behind a ridge`, async (_mode, view) => {
    const getHeight = getGentleRidgeHeight;
    const viewState = PITCHED_VIEW_STATE;
    const distances = [-4, 9, 13, 18, 23, 34];
    const symbols = (['circle', 'icon'] as const).map((kind, side) => ({
      kind,
      places: distances.map((distance, index): Place => [
        (index + side * distances.length - (2 * distances.length - 1) / 2) * 12,
        CREST + distance
      ])
    }));
    const image = await render([createBasemap(getHeight, symbols)], {view, viewState});
    /** The opacities of a place, and of the places a pixel around it: a pixel of the height map is as large. */
    const references = distances.map(distance =>
      [0, -1, 1].map(error =>
        getReferenceOpacity(getHeight, CREST + distance + error, viewState.pitch)
      )
    );
    const opacities = references.map(([opacity]) => opacity);
    const partial = opacities.filter(opacity => opacity > 0.2 && opacity < 0.9);
    expect(partial, `opacities ${opacities}`).toHaveLength(3);
    const [, , , , faint] = opacities;
    expect(faint, 'an opacity that only a circle shows').toBeGreaterThan(0.02);
    expect(faint, 'an opacity that only a circle shows').toBeLessThan(0.08);
    for (const {kind, places} of symbols) {
      places.forEach((place, index) => {
        const height = getMeshHeight(getHeight, place[1]);
        const [x, y] = project(view, place, height, viewState);
        const opacity = getOpacity(image, x, y);
        // MapLibre GL JS does not draw a symbol with an opacity below 0.1.
        const drawn = references[index].map(reference =>
          kind === 'icon' && reference < 0.1 ? 0 : reference
        );
        const message = `the opacity of ${kind} ${distances[index]} pixels behind the crest, not ${drawn}`;
        expect(opacity, message).toBeGreaterThan(Math.min(...drawn) - 0.04);
        expect(opacity, message).toBeLessThan(Math.max(...drawn) + 0.04);
      });
    }
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(
    `${deviceType}: a ridge on a %s hides symbols when the terrain ends before the camera`,
    async (_mode, view) => {
      // The DEM tile ends between the view and the camera. A mountain north of the view is nearly as high as the
      // camera, so that the search for the ground starts near the camera, past the edge of the height map.
      const middle = 75 - DEM_TILE / 2;
      const getHeight: GetHeight = (east, north) =>
        Math.max(getRidgeHeight(east, north - middle), Math.min(120, 2 * (north - middle - 166)));
      const viewState = {...VIEW_STATE, latitude: getCoordinates([0, middle])[1]};
      const symbols = rows.map(({kind, places}) => ({
        kind,
        places: places.map(([east, north]): Place => [east, north + middle])
      }));
      const image = await render([createBasemap(getHeight, symbols)], {view, viewState});
      for (const {kind, places} of symbols) {
        const [behind, inFront] = places.map(place => project(view, place, LEVEL, viewState));
        expect(getInk(image, behind), `pixels behind the ridge: ${kind}`).toBeCloseTo(0);
        expect(getInk(image, inFront), `pixels in front of the ridge: ${kind}`).toBeGreaterThan(10);
      }
    }
  );

  /** The camera and the near plane are in this ground. */
  const getNearHeight: GetHeight = (_east, north) => Math.min(130, -4 * (north + 70));

  const lowSlope = {steepness: 0.96, height: 17, crest: -12, getOtherHeight: () => 0};
  const highSlope = {steepness: 0.995, height: 26, crest: -21, getOtherHeight: getNearHeight};
  test.each<[string, string, MapView | GlobeView, typeof lowSlope | typeof highSlope]>([
    ['map', 'just below their rays', map, lowSlope],
    ['globe', 'just below their rays', globe, lowSlope],
    ['map', 'where their rays come out of the ground', map, highSlope],
    ['globe', 'where their rays come out of the ground', globe, highSlope]
  ])(
    `${deviceType}: a small ridge on a %s hides symbols when a long slope is %s`,
    async (_mode, _place, view, {steepness, height, crest, getOtherHeight}) => {
      const viewState = PITCHED_VIEW_STATE;
      // The slope is a few pixels below the rays from the symbols to the camera, so that the steps are short.
      const slope = steepness / Math.tan((viewState.pitch * Math.PI) / 180);
      const symbols = MAIN_KINDS.map((kind, index): Symbols => ({
        kind,
        places: [[index * 14 - 14, 0]]
      }));
      const createScene = (ridge: number) =>
        createBasemap(
          (east, north) =>
            Math.max(
              0,
              -north * slope - 0.5,
              ridge - 1.5 * Math.abs(north - crest),
              getOtherHeight(east, north)
            ),
          symbols
        );
      const open = await render([createScene(0)], {view, viewState});
      const image = await render([createScene(height)], {update: true});
      for (const {kind, places} of symbols) {
        const place = project(view, places[0], 0, viewState);
        expect(getInk(open, place), `pixels behind the slope: ${kind}`).toBeGreaterThan(10);
        expect(getInk(image, place), `pixels behind the ridge: ${kind}`).toBeCloseTo(0);
      }
    }
  );

  test(`${deviceType}: a mountain hides symbols whose rays are out of the near ground for a short way`, async () => {
    const viewState = {...VIEW_STATE, pitch: 60};
    // The heights at distances to the south. The camera is at 166 pixels, at a height of 96. The ray from the
    // symbols starts in the near ground. It is above the ground from 106 to 96 pixels, and then in the mountain.
    const nearGround = [[100, 50], [120, 84], [170, 97]];
    const mountain = [[40, 0], [80, 80], ...nearGround];
    const createScene = (profile: number[][]) =>
      createBasemap((_east, north) => {
        const next = profile.findIndex(([distance]) => distance > -north);
        if (next === 0) return 0;
        if (next < 0) return profile[profile.length - 1][1];
        const [[start, low], [end, high]] = [profile[next - 1], profile[next]];
        return low + ((high - low) * (-north - start)) / (end - start);
      }, symbols);
    const symbols = MAIN_KINDS.map((kind, index): Symbols => ({kind, places: [[index * 14 - 14, 0]]}));
    const open = await render([createScene(nearGround)], {view: map, viewState});
    const image = await render([createScene(mountain)], {update: true});
    for (const {kind, places} of symbols) {
      const place = project(map, places[0], 0, viewState);
      expect(getInk(open, place), `pixels without the mountain: ${kind}`).toBeGreaterThan(10);
      expect(getInk(image, place), `pixels behind the mountain: ${kind}`).toBeCloseTo(0);
    }
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(
    `${deviceType}: ground of a %s between the camera and the near plane hides no symbols`,
    async (_mode, view) => {
      // The crest of a ridge is 10 pixels from the camera, and higher. The near plane cuts off the front of the ridge.
      // Its back does not show from the inside.
      const viewState = PITCHED_VIEW_STATE;
      const getHeight: GetHeight = (_east, north) =>
        Math.max(LEVEL, 129 - 1.6 * Math.abs(north + 137));
      const symbols = rows.filter(({kind}) => MAIN_KINDS.some(name => name === kind));
      const level = await render([createBasemap(() => LEVEL, symbols)], {view, viewState});
      const image = await render([createBasemap(getHeight, symbols)], {update: true});
      for (const {kind, places} of symbols) {
        for (const place of places) {
          const [complete, ink] = [level, image].map(frame =>
            getInk(frame, project(view, place, LEVEL, viewState))
          );
          expect(complete, `pixels without the ridge at ${place}: ${kind}`).toBeGreaterThan(5);
          expect(ink / complete, `part at ${place}: ${kind}`).toBeCloseTo(1, 1);
        }
      }
    }
  );

  test(`${deviceType}: the highlight of a circle fades with the circle`, async () => {
    const getHeight = getGentleRidgeHeight;
    const viewState = PITCHED_VIEW_STATE;
    const place: Place = [0, CREST + 18];
    const symbols: Symbols[] = [{kind: 'circle', places: [place]}];
    const image = await render([createBasemap(getHeight, symbols)], {view: map, viewState});
    const highlighted = await render([createBasemap(getHeight, symbols, {isHighlighted: true})], {
      update: true
    });
    const [x, y] = project(map, place, getMeshHeight(getHeight, place[1]), viewState);
    const opacity = getOpacity(image, x, y);
    expect(opacity).toBeGreaterThan(0.2);
    expect(opacity).toBeLessThan(0.9);
    expect(getOpacity(highlighted, x, y), 'the opacity of the red circle').toBeLessThan(0);
    expect(getOpacity(highlighted, x, y, 1), 'the opacity of the highlight').toBeCloseTo(opacity, 1);
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(
    `${deviceType}: a circle that moves by its circle-translate on a slope on a %s gets the height of the ground once`,
    async (_mode, view) => {
      const getHeight: GetHeight = east => 25 + east / 2;
      const [start, end] = [-30, 30];
      const createScene = (east: number) =>
        createBasemap(
          getHeight,
          (['circle', 'flat-circle'] as const).map((kind, index) => ({
            kind,
            places: [[east, index * 40 - 20]],
            translate: [end - east, 0]
          }))
        );
      const moved = await render([createScene(start)], {view, viewState: VIEW_STATE});
      const reference = await render([createScene(end)], {update: true});
      [-20, 20].forEach((north, index) => {
        const place = project(view, [end, north], getHeight(end, north));
        const [part, complete] = [moved, reference].map(image => getInk(image, place));
        expect(complete, `pixels of circle ${index}`).toBeGreaterThan(10);
        expect(part / complete, `part of circle ${index} at its new place`).toBeCloseTo(1, 1);
      });
    }
  );

  test(`${deviceType}: a circle that moves far by its circle-translate on a globe is on the ground`, async () => {
    const zoom = 1;
    const viewState = {...VIEW_STATE, zoom, pitch: 0};
    // The ground is 8 pixels high at each place. Its height has another direction at the new place.
    const getHeight: GetHeight = () => 30000 / METERS_PER_PIXEL;
    const exaggeration = 10;
    const [start, end] = [-20, 20];
    const createScene = (east: number) =>
      createBasemap(
        getHeight,
        (['circle', 'flat-circle'] as const).map((kind, index) => ({
          kind,
          places: [[east * PIXELS_PER_DEGREE, (index * 20 - 10) * PIXELS_PER_DEGREE]],
          translate: [((end - east) * 512 * 2 ** zoom) / 360, 0]
        })),
        {exaggeration}
      );
    const moved = await render([createScene(start)], {view: globe, viewState});
    const reference = await render([createScene(end)], {update: true});
    [-10, 10].forEach((north, index) => {
      const place: Place = [end * PIXELS_PER_DEGREE, north * PIXELS_PER_DEGREE];
      const [x, y] = project(globe, place, getHeight(...place) * exaggeration, viewState);
      const [part, complete] = [moved, reference].map(image => getInk(image, [x, y]));
      expect(complete, `pixels of circle ${index}`).toBeGreaterThan(10);
      expect(part / complete, `part of circle ${index} at its new place`).toBeCloseTo(1, 1);
    });
  });

  test(`${deviceType}: a flat circle follows the sphere on a globe with a terrain`, async () => {
    const viewState = {...VIEW_STATE, zoom: 0, pitch: 0};
    // A part of the circle is past the horizon, which is 73 degrees from the middle.
    const symbols: Symbols[] = [
      {kind: 'flat-circle', places: [[50 * PIXELS_PER_DEGREE, 0]], radius: 40}
    ];
    const reference = await render([createBasemap(null, symbols)], {view: globe, viewState});
    const image = await render([createBasemap(() => 0, symbols)], {update: true});
    const [complete, ink] = [reference, image].map(frame =>
      getInk(frame, [SIZE / 2, SIZE / 2], SIZE / 2)
    );
    expect(complete, 'pixels without a terrain').toBeGreaterThan(500);
    // The edge of the globe is a little different: the terrain is a mesh.
    expect(ink / complete, 'part on the terrain').toBeCloseTo(1, 1);
  });

  test(`${deviceType}: a circle that moves past the horizon of a globe by its circle-translate is hidden`, async () => {
    const viewState = {...VIEW_STATE, zoom: 0, pitch: 0};
    const way = 60;
    const getPlaces = (longitudes: number[], latitudes: number[]) =>
      longitudes.flatMap(east =>
        latitudes.map((north): Place => [east * PIXELS_PER_DEGREE, north * PIXELS_PER_DEGREE])
      );
    const visible = getPlaces([-60, -45], [-20, 20]);
    // The horizon is 73 degrees from the middle.
    const hidden = getPlaces([15, 40, 60], [-45, -30, -15, 15, 30, 45]);
    // All of the ground has the same height, so that no ground is higher than a circle.
    const createScene = (places: Place[]) =>
      createBasemap(() => 0, [{kind: 'circle', places, translate: [(way * 512) / 360, 0]}]);
    const reference = await render([createScene(visible)], {view: globe, viewState});
    const image = await render([createScene([...visible, ...hidden])], {update: true});
    for (const [east, north] of visible) {
      const place: Place = [east + way * PIXELS_PER_DEGREE, north];
      const ink = getInk(reference, project(globe, place, 0, viewState), 2);
      expect(ink, 'pixels of a circle in front').toBeGreaterThan(10);
    }
    const [complete, ink] = [reference, image].map(frame =>
      getInk(frame, [SIZE / 2, SIZE / 2], SIZE / 2)
    );
    expect(ink - complete, 'pixels of the circles past the horizon').toBeCloseTo(0, 1);
  });

  test(`${deviceType}: a translated symbol fades at its new place`, async () => {
    // From behind the ridge to its front, and the other way.
    const way = BEHIND - IN_FRONT;
    const symbols = (['text', 'icon', 'circle'] as const).flatMap((kind, index) => [
      {kind, places: [[index * 28 - 28, BEHIND]], translate: [0, way]}
    ]) as Symbols[];
    const forward = await render([createBasemap(getRidgeHeight, symbols)], {
      view: map,
      viewState: VIEW_STATE
    });
    const backward = await render(
      [
        createBasemap(
          getRidgeHeight,
          symbols.map(({kind, places: [[east]]}) => ({
            kind,
            places: [[east, IN_FRONT]],
            translate: [0, -way]
          }))
        )
      ],
      {update: true}
    );
    for (const {kind, places} of symbols) {
      const [east] = places[0];
      const [behind, inFront] = [BEHIND, IN_FRONT].map(north => project(map, [east, north], LEVEL));
      expect(getInk(forward, inFront), `pixels in front of the ridge: ${kind}`).toBeGreaterThan(10);
      expect(getInk(forward, behind), `pixels at the old place: ${kind}`).toBeCloseTo(0);
      expect(getInk(backward, behind), `pixels behind the ridge: ${kind}`).toBeCloseTo(0);
      expect(getInk(backward, inFront), `pixels at the old place: ${kind}`).toBeCloseTo(0);
    }
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(`${deviceType}: a symbol on a %s with a height that is above a ridge shows`, async (_mode, view) => {
    const getHeight: GetHeight = (_east, north) => Math.max(LEVEL, 40 - 3 * Math.abs(north));
    const top = 40;
    const symbols: Symbols[] = [
      {kind: 'text', places: [[-36, 14]]},
      {kind: 'icon', places: [[-18, 14]]},
      {kind: 'flat-text', places: [[0, 14]], height: top - LEVEL},
      {kind: 'line-text', places: [[18, 14]]}
    ];
    const raised: Symbols[] = [
      {kind: 'text', places: [[-36, 14]], height: top - LEVEL},
      {kind: 'icon', places: [[-18, 14]], height: top - LEVEL},
      {kind: 'flat-text', places: [[0, 14]], height: top, heightAnchor: 'absolute'}
    ];
    const low = await render([createBasemap(getHeight, symbols)], {view, viewState: VIEW_STATE});
    const high = await render([createBasemap(getHeight, raised)], {update: true});
    for (const {kind, places, height = 0} of symbols) {
      const ink = getInk(low, project(view, places[0], LEVEL + height));
      if (height) {
        expect(ink, `pixels above the ground: ${kind}`).toBeGreaterThan(10);
      } else {
        expect(ink, `pixels on the ground: ${kind}`).toBeCloseTo(0);
      }
    }
    for (const {kind, places} of raised) {
      const ink = getInk(high, project(view, places[0], top));
      expect(ink, `pixels at the height: ${kind}`).toBeGreaterThan(10);
    }
  });

  test(`${deviceType}: each of two views hides the symbols behind the ridge`, async () => {
    const symbols = (['text', 'icon', 'circle'] as const).map((kind, index): Symbols => ({
      kind,
      places: [BEHIND, IN_FRONT].map(north => [index * 14 - 14, north])
    }));
    // The second camera is in the north.
    const views = [0, 180].map((bearing, index) => ({
      view: new MapView({id: `side-${index}`, x: `${index * 50}%`, width: '50%'}),
      viewState: {...VIEW_STATE, bearing}
    }));
    const image = await render([createBasemap(getRidgeHeight, symbols)], {
      view: views.map(({view}) => view),
      viewState: Object.fromEntries(views.map(({view, viewState}) => [view.id, viewState]))
    });
    views.forEach(({view, viewState}, index) => {
      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      for (const {kind, places} of symbols) {
        const inks = places.map(place => {
          const [x, y] = viewport.project([...getCoordinates(place), LEVEL * METERS_PER_PIXEL]);
          return getInk(image, [Math.floor(x + viewport.x), Math.floor(y)]);
        });
        const [hidden, visible] = index ? inks.reverse() : inks;
        expect(hidden, `pixels behind the ridge in view ${index}: ${kind}`).toBeCloseTo(0);
        expect(visible, `pixels in front of the ridge in view ${index}: ${kind}`).toBeGreaterThan(
          10
        );
      }
    });
  });
}
