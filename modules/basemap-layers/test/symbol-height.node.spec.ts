// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {
  FirstPersonViewport,
  _GlobeViewport as GlobeViewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {
  CollisionFilterExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {getBasemapLayers} from '../src/index.ts';
import {getSourceZRange} from '../src/globe-layers.ts';
import {LabelBackgroundLayer, LabelIconLayer} from '../src/globe-horizon-extension';
import {GLOBE_RADIUS} from '../src/globe-horizon-module';
import {PLACEMENT_VIEWPORT_PADDING, type PlacementSymbol} from '../src/label-placement.ts';
import {LabelCharactersLayer} from '../src/label-text-layer.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';
import {getStylePropertyReference, getStylePropertyType} from '../src/style-expression.ts';
import {getSymbolHeightRange} from '../src/symbol-height.ts';

const ATLAS = {
  id: 'default',
  image: 'https://example.com/sprite.png',
  mapping: getSpriteIconMapping({
    dot: {x: 0, y: 0, width: 8, height: 8},
    shield: {x: 8, y: 0, width: 12, height: 12, stretchX: [[4, 8]], stretchY: [[4, 8]]}
  } as any)
};

const SIZE = {width: 400, height: 400};
const LAYOUT = {
  'text-field': 'abcd',
  'text-size': 10,
  'text-allow-overlap': true,
  'icon-image': 'dot',
  'icon-allow-overlap': true
};

type LayerOptions = {
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  position?: number[];
  properties?: Record<string, unknown>;
  zoom?: number;
  viewport?: unknown;
  props?: Record<string, unknown>;
};

/** A label layer with one symbol, text and icon, outside a deck. */
function createLabelLayer({
  layout,
  paint = {},
  position = [0, 0],
  properties = {},
  zoom = 8,
  viewport = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom}),
  props = {tiles: []}
}: LayerOptions): any {
  const layer: any = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout: {...LAYOUT, ...layout}, paint},
    zoom,
    spriteAtlases: [ATLAS],
    ...props
  } as any);
  const object = {geometry: {type: 'Point', coordinates: position}, properties};
  layer.state = {labelData: [{position, __source: {object, index: 0}}]};
  layer.context = {viewport, device: {type: 'webgl'}};
  // As deck.gl resolves the default coordinate system.
  const sourceCrs = props.coordinateSystem === 'cartesian' ? null : {signature: 'WGS84'};
  layer.internalState = {subLayers: [], sourceCrs};
  return layer;
}

/** The symbol of the layer's row, as placement sees it. */
function placeSymbol(layer: any, viewport: any): PlacementSymbol {
  layer.context.viewport = viewport;
  const out: PlacementSymbol[] = [];
  layer.getPlacementSymbols(viewport, 0, out);
  expect(out).toHaveLength(1);
  return out[0];
}

/** The center of the collision box of the symbol's icon. */
function getIconCenter(layer: any, viewport: any): [number, number] {
  const [x1, y1, x2, y2] = placeSymbol(layer, viewport).icon!.box!;
  return [(x1 + x2) / 2, (y1 + y2) / 2];
}

describe('the references of the symbol height properties', () => {
  // The style-spec package of this module can be older than the properties.
  test('are layout properties with their defaults', () => {
    expect(getStylePropertyType('symbol-height-offset')).toBe('layout');
    expect(getStylePropertyType('symbol-height-anchor')).toBe('layout');
    expect(getStylePropertyReference('symbol-height-offset')).toMatchObject({
      type: 'number',
      default: 0,
      'property-type': 'data-driven'
    });
    expect(getStylePropertyReference('symbol-height-anchor')).toMatchObject({
      type: 'enum',
      default: 'ground'
    });
    expect(getStylePropertyType('fill-opacity')).toBe('paint');
  });
});

describe('the position of a raised symbol', () => {
  const getRow = (layer: any) => layer.state.labelData[0];

  test('is the anchor and the height of its feature, for the text and the icon', () => {
    const layer = createLabelLayer({
      layout: {'symbol-height-offset': ['*', 2, ['get', 'height']]},
      position: [5, 6],
      properties: {height: 60}
    });
    const sublayers = layer.renderLayers();
    expect(sublayers).toHaveLength(2);
    for (const {props} of sublayers) {
      expect(props.getPosition(getRow(layer))).toEqual([5, 6, 120]);
    }
  });

  test('is the same for each piece of a fitted icon', () => {
    const layer = createLabelLayer({
      layout: {'icon-image': 'shield', 'icon-text-fit': 'both', 'symbol-height-offset': 30}
    });
    const icons = layer.renderLayers().find((sublayer: any) => sublayer.id.includes('icons'));
    expect(icons.props.data.length).toBeGreaterThan(1);
    for (const piece of icons.props.data) {
      expect(icons.props.getPosition(piece)).toEqual([0, 0, 30]);
    }
  });

  test.each([
    {name: 'without a height', layout: {}},
    {name: 'with a height of 0', layout: {'symbol-height-offset': 0}},
    // As in MapLibre GL JS, the height is for point placement only.
    {name: 'along a line', layout: {'symbol-height-offset': 50, 'symbol-placement': 'line'}}
  ])('is the anchor, $name', ({layout}) => {
    const layer = createLabelLayer({layout});
    expect(layer.hasSymbolHeight()).toBe(false);
    for (const {props} of layer.renderLayers()) {
      expect(props.getPosition(getRow(layer))).toBe(getRow(layer).position);
    }
  });

  test('is the anchor for a height that is not a finite number', () => {
    const layer = createLabelLayer({layout: {'symbol-height-offset': ['/', 1, ['get', 'count']]}});
    const row = getRow(layer);
    row.__source.object.properties.count = 0;
    for (const {props} of layer.renderLayers()) {
      expect(props.getPosition(row)).toEqual([0, 0, 0]);
    }
  });

  test('is read again when the height changes, and not when another property changes', () => {
    const getTriggers = (layout: Record<string, unknown>, zoom?: number) =>
      createLabelLayer({layout, zoom})
        .renderLayers()
        .map(({props}: any) => props.updateTriggers.getPosition);
    const byZoom = ['interpolate', ['linear'], ['zoom'], 5, 0, 10, 100];
    const [icon, text] = getTriggers({'symbol-height-offset': 30});
    expect(getTriggers({'symbol-height-offset': 30, 'text-size': 20})).toEqual([icon, text]);
    for (const other of [
      getTriggers({'symbol-height-offset': 40}),
      getTriggers({}),
      getTriggers({'symbol-height-offset': 30, 'symbol-placement': 'line-center'})
    ]) {
      expect(other[0]).not.toEqual(icon);
      expect(other[1]).not.toEqual(text);
    }
    const heights = {'symbol-height-offset': byZoom};
    expect(getTriggers(heights, 8)).not.toEqual(getTriggers(heights, 9));
    expect(getTriggers({'symbol-height-offset': 30}, 8)).toEqual(
      getTriggers({'symbol-height-offset': 30}, 9)
    );
  });

  test('can be far from the anchor, so the layer keeps the rows outside the view', () => {
    expect(createLabelLayer({layout: {}}).hasLabelsNearAnchors()).toBe(true);
    const raised = createLabelLayer({layout: {'symbol-height-offset': 30}});
    expect(raised.hasLabelsNearAnchors()).toBe(false);
  });
});

describe('the placement of a raised symbol', () => {
  const HEIGHT = 20_000;
  const camera = {...SIZE, longitude: 1, latitude: 45, zoom: 8, pitch: 45, bearing: 30};
  const position = [1.2, 45.3];
  const map = new WebMercatorViewport(camera);
  const globe = new GlobeViewport(camera);

  test.each([
    {name: 'a map', viewport: map},
    {name: 'a globe', viewport: globe}
  ])('is at its height on $name, for labels of all tiles and of one tile', ({viewport}) => {
    const layout = {'symbol-height-offset': HEIGHT};
    for (const props of [{tiles: []}, {data: []}]) {
      const place = (options: Record<string, unknown>) =>
        getIconCenter(createLabelLayer({layout: options, position, props, viewport}), viewport);
      const [x0, y0] = place({});
      const [x, y] = place(layout);
      const [ax, ay] = viewport.project([...position, 0]);
      const [bx, by] = viewport.project([...position, HEIGHT]);
      expect(Math.hypot(bx - ax, by - ay)).toBeGreaterThan(20);
      expect(x - x0).toBeCloseTo(bx - ax, 3);
      expect(y - y0).toBeCloseTo(by - ay, 3);
    }
  });

  test('takes the height of a tile-local position in meters', () => {
    const [x, y] = map.projectPosition([...position, 0]);
    const reference = createLabelLayer({
      layout: {'symbol-height-offset': HEIGHT},
      position,
      viewport: map
    });
    const expected = getIconCenter(reference, map);
    // The origin can have a height too.
    for (const height of [HEIGHT, HEIGHT / 4]) {
      const coordinateOrigin = [x - 1, y - 2, HEIGHT - height];
      const props = {data: [], coordinateSystem: 'cartesian', coordinateOrigin};
      const layout = {'symbol-height-offset': height};
      const layer = createLabelLayer({layout, position: [1, 2], props, viewport: map});
      // The height of the center of the view is not exactly the one of the symbol.
      getIconCenter(layer, map).forEach((value, axis) =>
        expect(Math.abs(expected[axis] - value)).toBeLessThan(1)
      );
    }
  });

  test('changes with the zoom of a zoom-dependent height', () => {
    const layout = {'symbol-height-offset': ['interpolate', ['linear'], ['zoom'], 8, 0, 9, HEIGHT]};
    const layer = createLabelLayer({layout, position, viewport: map});
    const next = createLabelLayer({layout, position, viewport: map, zoom: 9});
    const before = getIconCenter(layer, map);
    // deck.gl gives the state of a layer to the next layer of its id.
    next.state = layer.state;
    const raised = createLabelLayer({
      layout: {'symbol-height-offset': HEIGHT},
      position,
      viewport: map,
      zoom: 9
    });
    const after = getIconCenter(next, map);
    expect(after).toEqual(getIconCenter(raised, map));
    expect(after).not.toEqual(before);
  });

  /** Whether the text and the icon of a symbol are outside the depth range of the view. */
  const getClipped = (options: LayerOptions) => {
    const {text, icon} = placeSymbol(createLabelLayer(options), options.viewport);
    return [Boolean(text!.occluded), Boolean(icon!.occluded)];
  };
  const isClipped = (options: LayerOptions) => {
    const [text, icon] = getClipped(options);
    expect(text).toBe(icon);
    return text;
  };

  test('is hidden behind the camera of a map', () => {
    const flat = new WebMercatorViewport({...SIZE, longitude: 1, latitude: 45, zoom: 8});
    const cameraHeight = flat.unprojectPosition(flat.cameraPosition as [number, number, number])[2];
    const isHidden = (height: number) =>
      isClipped({layout: {'symbol-height-offset': height}, position: [1, 45], viewport: flat});
    // Both are at the center of the screen, below the camera and above it.
    expect(isHidden(cameraHeight / 2)).toBe(false);
    expect(isHidden(cameraHeight * 2)).toBe(true);
  });

  test('is hidden outside the depth range of the view, where the GPU clips it', () => {
    const flat = new WebMercatorViewport({...SIZE, longitude: 1, latitude: 45, zoom: 15});
    const cameraHeight = flat.unprojectPosition(flat.cameraPosition as [number, number, number])[2];
    const isHidden = (height: number) =>
      isClipped({layout: {'symbol-height-offset': height}, position: [1, 45], viewport: flat});
    // The far plane is 1% of the height of the camera below the ground.
    expect(isHidden(-0.005 * cameraHeight)).toBe(false);
    expect(isHidden(-0.02 * cameraHeight)).toBe(true);
    // The near plane is a tenth of the height of the view (a camera is 1.5 of them high).
    expect(isHidden(0.9 * cameraHeight)).toBe(false);
    expect(isHidden(0.95 * cameraHeight)).toBe(true);
  });

  test('is hidden with its anchor in the map plane too, where it has one depth', () => {
    const viewport = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 15, pitch: 60});
    const flat = {'text-rotation-alignment': 'map', 'icon-rotation-alignment': 'map', 'icon-size': 4};
    const camera = viewport.cameraPosition as number[];
    const center = viewport.projectPosition([0, 0, 0]);
    /** For a symbol in the center of the screen, at a multiple of the distance to the ground there. */
    const isHidden = (distance: number) => {
      const [x, y, height] = viewport.unprojectPosition(
        camera.map((value, axis) => value + (center[axis] - value) * distance) as any
      );
      const layout = {...flat, 'symbol-height-offset': height};
      return isClipped({layout, position: [x, y], viewport});
    };
    // The near plane is at 1/15 of the distance, and the far plane at 2.39 times the distance.
    expect([0.063, 0.07, 2.38, 2.4].map(isHidden)).toEqual([true, false, false, true]);

    /** How the layer draws the text and the icon. */
    const getDrawing = (layout: Record<string, unknown>) => {
      const layer = createLabelLayer({layout: {...flat, ...layout}, viewport});
      return [layer.getPointTextAlignmentProps(), layer.getIconAngleProps()].map(
        ({props, extensions}) => [props.billboard !== false, extensions[0]?.opts]
      );
    };
    const onGround = [false, undefined];
    const atHeight = [true, {rotation: 'map', pitch: 'map'}];
    expect(getDrawing({})).toEqual([onGround, onGround]);
    expect(getDrawing({'symbol-height-offset': 30})).toEqual([atHeight, atHeight]);
  });

  test('keeps its size in the map plane if a translation moves it on a globe', () => {
    const viewport = new GlobeViewport({
      ...SIZE,
      longitude: 0,
      latitude: 0,
      zoom: 0,
      orthographic: true
    } as any);
    const getSize = (translate: [number, number]) => {
      const layer = createLabelLayer({
        layout: {'icon-pitch-alignment': 'map'},
        paint: {'icon-translate': translate},
        viewport
      });
      const [x1, y1, x2, y2] = placeSymbol(layer, viewport).icon!.box!;
      return [x2 - x1, y2 - y1];
    };
    // 8 pixels and a padding of 2 pixels on each side.
    getSize([0, 0]).forEach(size => expect(size).toBeCloseTo(12, 5));
    // The ground turns to the east.
    const angle = Math.atan2(20 / viewport.scale, GLOBE_RADIUS);
    const [width, height] = getSize([20, 0]);
    expect(width).toBeCloseTo(12 * Math.cos(angle), 1);
    expect(height).toBeCloseTo(12, 5);
  });

  test('is hidden in the depth range of its translated text and icon', () => {
    // The anchor is too far away, above the upper edge of the screen.
    const viewport = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 15, pitch: 60});
    const layout = {'symbol-height-offset': 10};
    const options = {layout, position: [0, 0.02155], viewport};
    expect(getClipped(options)).toEqual([true, true]);
    // 150 pixels to the south.
    const translate = [0, 150];
    const withPaint = (paint: Record<string, unknown>) => getClipped({...options, paint});
    expect(withPaint({'text-translate': translate})).toEqual([false, true]);
    expect(withPaint({'icon-translate': translate})).toEqual([true, false]);
  });

  test('is not hidden below the surface of a terrain, whose height placement does not know', () => {
    const flat = new WebMercatorViewport({...SIZE, longitude: 1, latitude: 45, zoom: 15});
    const cameraHeight = flat.unprojectPosition(flat.cameraPosition as [number, number, number])[2];
    const isHidden = (height: number, layout: Record<string, unknown> = {}) =>
      isClipped({
        layout: {...layout, 'symbol-height-offset': height},
        position: [1, 45],
        viewport: flat,
        props: {tiles: [], extensions: [new TerrainExtension()]}
      });
    expect(isHidden(-0.02 * cameraHeight)).toBe(false);
    expect(isHidden(2 * cameraHeight)).toBe(true);
    expect(isHidden(-0.02 * cameraHeight, {'symbol-height-anchor': 'absolute'})).toBe(true);
  });

  test('turns text along the map on a globe as it is drawn at its height', () => {
    const viewport = new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 0});
    const layout = {
      'text-field': 'a long label',
      'text-rotation-alignment': 'map',
      'text-pitch-alignment': 'viewport'
    };
    const anchor = [78, 20];
    const height = 2_000_000;
    const place = (options: Record<string, unknown>) => {
      const layer = createLabelLayer({layout: options, position: anchor, viewport});
      const [x1, y1, x2, y2] = placeSymbol(layer, viewport).text!.box!;
      return [x2 - x1, y2 - y1];
    };
    /** The direction in which the view draws east at a height, in degrees. */
    const getEastAngle = (z: number) => {
      const [x1, y1] = viewport.project([78, 20, z]);
      const [x2, y2] = viewport.project([78.001, 20, z]);
      return (Math.atan2(y1 - y2, x2 - x1) * 180) / Math.PI;
    };
    expect(Math.abs(getEastAngle(height) - getEastAngle(0))).toBeGreaterThan(10);
    // The same text without a turn gives the size of the box, which changes with the distance from
    // the camera.
    const raised = {...layout, 'symbol-height-offset': height};
    const [width, thickness] = place({...raised, 'text-rotation-alignment': 'viewport'});
    const radians = (getEastAngle(height) * Math.PI) / 180;
    const [cos, sin] = [Math.abs(Math.cos(radians)), Math.abs(Math.sin(radians))];
    const drawn = place(raised);
    expect(drawn[0]).toBeCloseTo(width * cos + thickness * sin, 1);
    expect(drawn[1]).toBeCloseTo(width * sin + thickness * cos, 1);
  });

  test('has the altitude of its own latitude in a first-person view', () => {
    // As the shader projects it: the scale of Web Mercator changes with the latitude.
    const viewport = new FirstPersonViewport({
      ...SIZE,
      longitude: 1,
      latitude: 80,
      position: [0, 500, 9000]
    });
    const latitude = 80 + 550 / 111_320;
    const layout = {'symbol-height-offset': 9000};
    const layer = createLabelLayer({layout, position: [1, latitude], viewport});
    const map = new WebMercatorViewport({...SIZE, longitude: 1, latitude, zoom: 15});
    const common = map.projectPosition([1, latitude, 9000]);
    const m = viewport.pixelProjectionMatrix;
    const [x, y, w] = [0, 1, 3].map(
      row => m[row] * common[0] + m[row + 4] * common[1] + m[row + 8] * common[2] + m[row + 12]
    );
    const center = getIconCenter(layer, viewport);
    // `icon-size` follows the distance, and the icon is centered.
    expect(center[0]).toBeCloseTo(x / w + PLACEMENT_VIEWPORT_PADDING, 0);
    expect(center[1]).toBeCloseTo(y / w + PLACEMENT_VIEWPORT_PADDING, 0);
  });
});

describe('the horizon test of a globe', () => {
  const getTest = (viewport: any) => createLabelLayer({layout: {}}).getHorizonTest(viewport);
  /** A common-space position at a longitude on the equator, `height` globe radii above the ground. */
  const at = (longitude: number, height = 0): [number, number, number] => {
    const angle = (longitude * Math.PI) / 180;
    const radius = GLOBE_RADIUS * (1 + height);
    return [Math.sin(angle) * radius, -Math.cos(angle) * radius, 0];
  };

  test('a perspective camera: the line from the camera to the symbol', () => {
    const viewport = new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 0});
    const isHidden = getTest(viewport);
    const distance = Math.hypot(...viewport.cameraPosition) / GLOBE_RADIUS;
    const horizon = (Math.acos(1 / distance) * 180) / Math.PI;
    expect(isHidden(...at(horizon - 1))).toBe(false);
    expect(isHidden(...at(horizon + 1))).toBe(true);
    // At this height, a point shows for `reach` degrees more.
    const height = 0.3;
    const reach = (Math.acos(1 / (1 + height)) * 180) / Math.PI;
    expect(isHidden(...at(horizon + reach - 1, height))).toBe(false);
    expect(isHidden(...at(horizon + reach + 1, height))).toBe(true);
    // In front of the globe and behind its center.
    expect(isHidden(...at(0, height))).toBe(false);
    expect(isHidden(...at(180, height))).toBe(true);
    // As in MapLibre GL JS, a point below the ground shows with the ground above it.
    for (const depth of [-0.01, -0.2]) {
      expect(isHidden(...at(horizon - 1, depth))).toBe(false);
      expect(isHidden(...at(horizon + 1, depth))).toBe(true);
      expect(isHidden(...at(150, depth))).toBe(true);
    }
  });

  test('an orthographic camera: the outline of the globe', () => {
    const viewport = new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 0});
    const m = [...viewport.viewProjectionMatrix];
    // The same view direction, without a perspective division.
    [m[3], m[7], m[11], m[15]] = [0, 0, 0, 1];
    const isHidden = getTest({...viewport, viewProjectionMatrix: m});
    for (const depth of [0, -0.2]) {
      expect(isHidden(...at(89, depth))).toBe(false);
      expect(isHidden(...at(91, depth))).toBe(true);
    }
    const height = 0.3;
    const reach = (Math.acos(1 / (1 + height)) * 180) / Math.PI;
    expect(isHidden(...at(90 + reach - 1, height))).toBe(false);
    expect(isHidden(...at(90 + reach + 1, height))).toBe(true);
  });
});

describe('the label shaders on WebGPU', () => {
  test.each([
    ['LabelIconLayer', LabelIconLayer],
    ['LabelCharactersLayer', LabelCharactersLayer],
    ['LabelBackgroundLayer', LabelBackgroundLayer]
  ] as [string, any][])('%s has the horizon test and no depth shift', (_name, LayerType) => {
    const layer: any = new LayerType({id: 'labels', data: [], extensions: []});
    layer.state = {};
    layer.context = {
      device: {type: 'webgpu'},
      viewport: {},
      defaultShaderModules: [],
      defaultShaderPlugins: []
    };
    const {source} = layer.getShaders();
    expect(source).toContain('globeHorizon_isOccluded(anchorCommon)');
    // The shift moves a raised label in front of the near plane, and labels have no depth test.
    expect(source).not.toContain('project_globe_billboard_clipspace(');
  });
});

describe('getSymbolHeightRange', () => {
  const symbol = (height: unknown, extra: Record<string, unknown> = {}): any => ({
    id: 'symbols',
    type: 'symbol',
    source: 'points',
    layout: {'symbol-height-offset': height, ...extra}
  });

  test('is null while all symbols are on the ground', () => {
    expect(getSymbolHeightRange([], 5)).toBeNull();
    expect(getSymbolHeightRange([{id: 'a', type: 'symbol', layout: {}} as any], 5)).toBeNull();
    expect(getSymbolHeightRange([symbol(0)], 5)).toBeNull();
    expect(getSymbolHeightRange([symbol(100, {visibility: 'none'})], 5)).toBeNull();
    expect(getSymbolHeightRange([symbol(100, {'symbol-placement': 'line'})], 5)).toBeNull();
    expect(getSymbolHeightRange([{...symbol(100), type: 'circle'}], 5)).toBeNull();
  });

  test('holds the ground and the greatest height of all layers', () => {
    expect(getSymbolHeightRange([symbol(300)], 5)).toEqual([0, 300]);
    expect(getSymbolHeightRange([symbol(300), symbol(-40), symbol(20)], 5)).toEqual([0, 300]);
  });

  test('has no height below the ground, as in MapLibre GL JS', () => {
    // At a high zoom, 1 km below the ground selects 80 times more tiles than the ground does.
    expect(getSymbolHeightRange([symbol(-1000)], 5)).toBeNull();
  });

  test('has no height that is not finite, which selects the tiles of the whole world', () => {
    expect(getSymbolHeightRange([symbol(['/', 1, 0])], 5)).toBeNull();
    expect(getSymbolHeightRange([symbol(['/', 1, 0]), symbol(50)], 5)).toEqual([0, 50]);
  });

  test('has the layers that show from this integer zoom to the next only', () => {
    const layers = (minzoom?: number, maxzoom?: number) => [{...symbol(300), minzoom, maxzoom}];
    expect(getSymbolHeightRange(layers(), -1)).toEqual([0, 300]);
    expect(getSymbolHeightRange(layers(6), 5)).toBeNull();
    expect(getSymbolHeightRange(layers(5.5), 5)).toEqual([0, 300]);
    expect(getSymbolHeightRange(layers(undefined, 5), 5)).toBeNull();
    expect(getSymbolHeightRange(layers(undefined, 5.5), 5.75)).toEqual([0, 300]);
    const placement = ['step', ['zoom'], 'point', 6, 'line'];
    expect(getSymbolHeightRange([symbol(300, {'symbol-placement': placement})], 5)).not.toBeNull();
    expect(getSymbolHeightRange([symbol(300, {'symbol-placement': placement})], 6)).toBeNull();
  });

  test('holds a zoom-dependent height from one integer zoom to the next', () => {
    const layers = [symbol(['interpolate', ['linear'], ['zoom'], 5, 0, 7, 200])];
    // The last zoom steps are 5.75 and 6.75.
    expect(getSymbolHeightRange(layers, 5)).toEqual([0, 75]);
    expect(getSymbolHeightRange(layers, 6.75)).toEqual([0, 175]);
  });

  test('has only the zoom steps at which a layer shows', () => {
    const height = ['step', ['zoom'], 700, 5.25, 100, 5.5, 200, 6, 900];
    const layers = (minzoom?: number, maxzoom?: number) => [{...symbol(height), minzoom, maxzoom}];
    expect(getSymbolHeightRange(layers(), 5)).toEqual([0, 700]);
    expect(getSymbolHeightRange(layers(5.25, 6), 5)).toEqual([0, 200]);
    expect(getSymbolHeightRange(layers(5.25, 5.5), 5)).toEqual([0, 100]);
    expect(getSymbolHeightRange(layers(5.3, 5.6), 5)).toEqual([0, 200]);
  });

  test('assumes a height for a height from the feature', () => {
    const [min, max] = getSymbolHeightRange([symbol(['get', 'height'])], 5)!;
    expect(min).toBe(0);
    expect(max).toBeGreaterThan(8849);
    const byZoom = ['interpolate', ['linear'], ['zoom'], 5, 0, 7, ['get', 'height']];
    expect(getSymbolHeightRange([symbol(byZoom)], 5)).toEqual([min, max]);
  });

  test('is the same array for the same range', () => {
    // deck.gl updates all tiles of a tile layer for a new array.
    const layers = [symbol(['interpolate', ['linear'], ['zoom'], 5, 0, 7, 200])];
    const range = getSymbolHeightRange(layers, 5);
    expect(getSymbolHeightRange(layers, 5.5)).toBe(range);
    expect(getSymbolHeightRange([...layers], 5.75)).toBe(range);
    expect(getSymbolHeightRange(layers, 6)).not.toBe(range);
    // Two maps can draw one style at different zooms, in turn.
    expect(getSymbolHeightRange(layers, 5)).toBe(range);
  });

  test('keeps only some ranges of an animated height', () => {
    const fill: any = {id: 'fill', type: 'fill', source: 'points'};
    const range = getSymbolHeightRange([fill, symbol(1)], 5);
    expect(getSymbolHeightRange([fill, symbol(1)], 5)).toBe(range);
    for (let height = 2; height < 1000; height++) {
      getSymbolHeightRange([fill, symbol(height)], 5);
    }
    expect(getSymbolHeightRange([fill, symbol(1)], 5)).toEqual(range);
    expect(getSymbolHeightRange([fill, symbol(1)], 5)).not.toBe(range);
  });

  test('is the zRange of the tileset of its source, with the heights of extrusions', () => {
    const extrusion: any = {id: 'buildings', type: 'fill-extrusion', source: 'points'};
    expect(getSourceZRange([symbol(0)], 5)).toBeNull();
    expect(getSourceZRange([symbol(300)], 5)).toEqual([0, 300]);
    expect(getSourceZRange([symbol(300), extrusion], 5)).toEqual([0, 500]);
    expect(getSourceZRange([symbol(900), extrusion], 5)).toEqual([0, 900]);
  });
});

describe('symbol-height-anchor', () => {
  const terrain = new TerrainExtension();
  const other = new CollisionFilterExtension();
  /** The ids and the extensions of the text and icon sublayers. */
  const getSublayers = (anchor: unknown, extensions: unknown[], zoom?: number) =>
    createLabelLayer({
      layout: anchor ? {'symbol-height-anchor': anchor} : {},
      zoom,
      props: {tiles: [], extensions}
    })
      .renderLayers()
      .map(({id, props}: any) => ({
        id,
        hasTerrain: props.extensions.includes(terrain),
        hasOther: props.extensions.includes(other)
      }));
  const ground = getSublayers(undefined, [other, terrain]);

  test('keeps the terrain below a height from the ground', () => {
    expect(ground).toHaveLength(2);
    for (const sublayer of ground) {
      expect(sublayer).toMatchObject({hasTerrain: true, hasOther: true});
    }
    expect(getSublayers('ground', [other, terrain])).toEqual(ground);
  });

  test('takes a height above sea level off the terrain', () => {
    const absolute = getSublayers('absolute', [other, terrain]);
    expect(absolute).toHaveLength(2);
    for (const sublayer of absolute) {
      expect(sublayer).toMatchObject({hasTerrain: false, hasOther: true});
    }
  });

  test('has sublayers of their own on a terrain', () => {
    // deck.gl keeps the terrain state of a layer with its id, also after the terrain is removed.
    const getIds = (anchor: unknown, extensions: unknown[]) =>
      getSublayers(anchor, extensions).map(({id}: {id: string}) => id);
    const free = getIds('ground', [other]);
    expect(getIds('absolute', [other])).toEqual(free);
    expect(getIds('absolute', [other, terrain])).toEqual(free);
    for (const [index, {id}] of ground.entries()) {
      expect(id).not.toBe(free[index]);
    }
  });

  test('follows a zoom step', () => {
    const byZoom = ['step', ['zoom'], 'ground', 10, 'absolute'];
    expect(getSublayers(byZoom, [other, terrain], 9.9)).toEqual(ground);
    expect(getSublayers(byZoom, [other, terrain], 10)).toEqual(
      getSublayers('absolute', [other, terrain])
    );
  });

  test('keeps the label layer, which holds the placement of its labels', () => {
    const [groundId, absoluteId] = ['ground', 'absolute'].map(anchor => {
      const layers = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 5,
        styleDefinition: {
          version: 8,
          sources: {points: {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}.mvt']}},
          layers: [
            {
              id: 'symbols',
              type: 'symbol',
              source: 'points',
              layout: {...LAYOUT, 'symbol-height-anchor': anchor}
            }
          ]
        } as any
      });
      const {renderLabelLayers} = layers.find(layer => layer.id === 'test-points')!.props as any;
      const getSubLayerProps = (id: string) => ({id, extensions: [terrain]});
      const [labels] = renderLabelLayers(new Map([[0, []]]), getSubLayerProps, new Set());
      expect(labels.props.extensions).toEqual([terrain]);
      return labels.id;
    });
    expect(absoluteId).toBe(groundId);
  });
});
