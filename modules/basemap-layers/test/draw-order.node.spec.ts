// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {Layer} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {describe, expect, test, vi} from 'vitest';
import {getBasemapLayers, getStyleLayerRuns, sortTileSubLayers} from '../src/globe-layers';
import {TERRAIN_VISIBILITY_EXTENSION} from '../src/terrain-visibility-extension';

const SOURCES = {
  tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']},
  relief: {type: 'raster', tiles: ['https://relief.example.com/{z}/{x}/{y}.png'], tileSize: 256}
};

/** A style shaped like OpenFreeMap Liberty: a background, a low-zoom raster, then vector layers. */
const RASTER_FIRST_LAYERS = [
  {id: 'background', type: 'background', paint: {'background-color': '#fff'}},
  {id: 'relief', type: 'raster', source: 'relief', maxzoom: 7},
  {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
  {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'},
  {id: 'places', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}}
];

/** A raster between the vector fills and the labels. */
const RASTER_BETWEEN_LAYERS = [
  {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
  {id: 'relief', type: 'raster', source: 'relief'},
  {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'},
  {id: 'places', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}}
];

/** The ids of the layers, with a hidden raster tile layer marked `(hidden)`. */
function getLayerIds(layers: unknown[], zoom: number, config?: Record<string, boolean>): string[] {
  return getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    globe: config ? {config} : undefined,
    styleDefinition: {version: 8, sources: SOURCES, layers} as any
  }).map((layer: any) => (layer.props.hidden ? `${layer.id} (hidden)` : layer.id));
}

function getRuns(layers: unknown[], config?: any) {
  return getStyleLayerRuns(
    layers as any,
    {version: 8, sources: SOURCES, layers} as any,
    config
  ).map(run => ({type: run.type, id: run.id, layers: run.styleLayers.map(layer => layer.id)}));
}

describe('draw order across sources', () => {
  test('a generated run ID cannot alias a quoted source ID', () => {
    const layers: any[] = [
      {id: 'first', type: 'fill', source: 'a'},
      {id: 'other', type: 'fill', source: 'a-\"b\"'},
      {id: 'b', type: 'line', source: 'a'}
    ];
    const source = {type: 'vector', tiles: ['/{z}/{x}/{y}.pbf']};
    const runs = getStyleLayerRuns(layers, {sources: {a: source, 'a-\"b\"': source}} as any);
    expect(new Set(runs.map(run => run.id)).size).toBe(3);
  });
  test('a raster layer before the vector layers draws below them', () => {
    expect(getLayerIds(RASTER_FIRST_LAYERS, 4)).toEqual([
      'test-background',
      'test-relief',
      'test-tiles'
    ]);
    // Out of its zoom range, the raster draws nothing. It stays hidden, so that it keeps its
    // loaded tiles for when the zoom comes back.
    expect(getLayerIds(RASTER_FIRST_LAYERS, 8)).toEqual([
      'test-background',
      'test-relief (hidden)',
      'test-tiles'
    ]);
  });

  test('a raster layer between vector layers splits their source into two tile layers', () => {
    expect(getRuns(RASTER_BETWEEN_LAYERS)).toEqual([
      {type: 'vector', id: 'tiles', layers: ['water']},
      {type: 'raster', id: 'relief', layers: ['relief']},
      {type: 'vector', id: 'tiles-"roads"', layers: ['roads', 'places']}
    ]);
    expect(getLayerIds(RASTER_BETWEEN_LAYERS, 4)).toEqual([
      'test-tiles',
      'test-relief',
      'test-tiles-"roads"'
    ]);
  });

  test('runs do not depend on zoom, so tile layer ids are stable', () => {
    const layers = [
      {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
      {id: 'relief', type: 'raster', source: 'relief', maxzoom: 7},
      {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'}
    ];
    expect(getLayerIds(layers, 4)).toEqual(['test-tiles', 'test-relief', 'test-tiles-"roads"']);
    // The hidden raster still separates the runs: the second tile layer keeps its id and tiles.
    expect(getLayerIds(layers, 8)).toEqual([
      'test-tiles',
      'test-relief (hidden)',
      'test-tiles-"roads"'
    ]);
  });

  test("a later run's id cannot equal another source's id", () => {
    const sources = {
      a: SOURCES.tiles,
      'a-b': {type: 'vector', tiles: ['https://other.example.com/{z}/{x}/{y}.mvt']}
    };
    const layers = [
      {id: 'x', type: 'fill', source: 'a', 'source-layer': 'water'},
      {id: 'y', type: 'fill', source: 'a-b', 'source-layer': 'water'},
      {id: 'b', type: 'line', source: 'a', 'source-layer': 'road'}
    ];
    const ids = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 4,
      styleDefinition: {version: 8, sources, layers} as any
    }).map((layer: any) => layer.id);
    expect(ids).toEqual(['test-a', 'test-a-b', 'test-a-"b"']);
  });

  // deck.gl matches layers by id, so a background or raster layer and a tile layer must not share
  // one: the first run of a source falls back to the quoted id of its first style layer.
  test("a source's first run cannot take a background layer's id", () => {
    const sources = {land: SOURCES.tiles};
    const getIds = (layers: unknown[]) =>
      getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 4,
        styleDefinition: {version: 8, sources, layers} as any
      }).map((layer: any) => layer.id);
    expect(
      getIds([
        {id: 'land', type: 'background', paint: {'background-color': '#fff'}},
        {id: 'fill', type: 'fill', source: 'land', 'source-layer': 'land'}
      ])
    ).toEqual(['test-land', 'test-land-"fill"']);
    // A vector layer named like its source does not collide: the run keeps the source id.
    expect(getIds([{id: 'land', type: 'fill', source: 'land', 'source-layer': 'land'}])).toEqual([
      'test-land'
    ]);
  });

  test("a source's first run cannot take a later raster layer's id", () => {
    const layers = [
      {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
      {id: 'tiles', type: 'raster', source: 'relief'}
    ];
    expect(getRuns(layers)).toEqual([
      {type: 'vector', id: 'tiles-"water"', layers: ['water']},
      {type: 'raster', id: 'tiles', layers: ['tiles']}
    ]);
    expect(getLayerIds(layers, 4)).toEqual(['test-tiles-"water"', 'test-tiles']);
  });

  test('layers that draw nothing do not split a run', () => {
    const layers = [
      {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
      {id: 'labels', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}},
      {id: 'hillshade', type: 'hillshade', source: 'relief'},
      {id: 'missing', type: 'raster', source: 'unknown'},
      {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'}
    ];
    // The hillshade's source is not a `raster-dem` source, so it draws nothing.
    expect(getRuns(layers, {atmosphere: false, basemap: true, labels: false})).toEqual([
      {type: 'vector', id: 'tiles', layers: ['water', 'roads']}
    ]);
    expect(getLayerIds(layers, 4, {labels: false})).toEqual(['test-tiles']);
  });
});

describe('draw order across tiles', () => {
  const layer = (id: string, styleLayerIndex?: number) => ({id, props: {styleLayerIndex}});

  test('draws each style layer across all tiles before the next', () => {
    const tileA = [layer('a-fill', 0), layer('a-road', 1), layer('a-label', 2)];
    const tileB = [layer('b-fill', 0), layer('b-label', 2)];
    const tileC = [layer('c-road-round', 1), layer('c-road-butt', 1), layer('c-label', 2)];
    expect(sortTileSubLayers([tileA, null, tileB, undefined, tileC]).map(l => l.id)).toEqual([
      'a-fill',
      'b-fill',
      'a-road',
      'c-road-round',
      'c-road-butt',
      'a-label',
      'b-label',
      'c-label'
    ]);
  });

  test("each tile's sublayers record their style layer", () => {
    const tileLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 8,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: [
          {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
          // A per-feature cap draws a sublayer for each line shape.
          {
            id: 'roads',
            type: 'line',
            source: 'tiles',
            'source-layer': 'road',
            layout: {'line-cap': ['get', 'cap']}
          },
          {id: 'places', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}}
        ]
      } as any
    }).find((l: any) => l.id === 'test-tiles');

    const feature = (layerName: string, geometry: unknown, cap?: string) => ({
      type: 'Feature',
      geometry,
      properties: {layerName, name: 'n', cap}
    });
    const road = {type: 'LineString', coordinates: [[0, 0], [1, 1]]};
    const subLayers = tileLayer.props.renderSubLayers({
      id: 'tile',
      data: [
        feature('road', road, 'round'),
        feature('road', road, 'butt'),
        feature('place', {type: 'Point', coordinates: [0, 0]})
      ],
      tile: {index: {x: 0, y: 0, z: 8}}
    });
    // No water features, so no water sublayer; both line shapes of the roads record index 1.
    expect(subLayers.flat().map((l: any) => [l.id, l.props.styleLayerIndex])).toEqual([
      ['tile-"roads"-true-false-1', 1],
      ['tile-"roads"-false-false-1', 1],
      ['tile-"places"', 2]
    ]);
  });
});

describe('style layer index of tile sublayers', () => {
  const line = (properties: Record<string, unknown>) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'road', ...properties}
  });

  test('is set when the sublayers are created, without cloning them', () => {
    const tileLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 8,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: [
          {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
          // A per-feature cap groups the features by line shape: one style layer makes a nested
          // list of sublayers.
          {
            id: 'roads',
            type: 'line',
            source: 'tiles',
            'source-layer': 'road',
            layout: {'line-cap': ['get', 'cap']}
          }
        ]
      } as any
    }).find((l: any) => l.id === 'test-tiles');

    const clone = vi.spyOn(Layer.prototype, 'clone');
    let subLayers: any[];
    try {
      subLayers = tileLayer.props
        .renderSubLayers({
          id: 'tile',
          data: [line({cap: 'round'}), line({cap: 'butt'})],
          tile: {index: {x: 0, y: 0, z: 8}}
        })
        .flat(Infinity);
      // Nothing is cloned.
      expect(clone).not.toHaveBeenCalled();
    } finally {
      clone.mockRestore();
    }
    expect(subLayers).toHaveLength(2);
    for (const subLayer of subLayers) {
      expect(subLayer.props.styleLayerIndex).toBe(1);
    }
  });
});

describe('vector tile layer', () => {
  test('draws all tiles of a style layer before the next style layer', () => {
    const tileLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 8,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: [
          {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
          {id: 'places', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}}
        ]
      } as any
    }).find((l: any) => l.id === 'test-tiles');

    const content = [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0]
            ]
          ]
        },
        properties: {layerName: 'water'}
      },
      {
        type: 'Feature',
        geometry: {type: 'Point', coordinates: [0, 0]},
        properties: {layerName: 'place', name: 'n'}
      }
    ];
    const tile = (id: string, x: number) => ({
      id,
      index: {x, y: 0, z: 8},
      bbox: {west: 0, south: 0, east: 1, north: 1},
      isLoaded: true,
      content,
      layers: null
    });
    // Just enough layer state for `TileLayer.renderLayers` to render two loaded tiles.
    tileLayer.context = {viewport: {zoom: 8, resolution: 0}};
    tileLayer.internalState = {};
    tileLayer.state = {
      tileLayers: new Map(),
      tileset: {tiles: [tile('a', 0), tile('b', 1)]}
    };

    expect(tileLayer.renderLayers().map((l: any) => l.id)).toEqual([
      'test-tiles-a-"water"',
      'test-tiles-b-"water"',
      // The labels of all tiles draw together, after every tile's sublayers.
      'test-tiles-labels-"places"'
    ]);
  });
});

describe('globe draw order', () => {
  test('flat layers draw in style order without depth on a globe', () => {
    const [water, roads] = getBasemapLayers({
      idPrefix: 'test',
      mode: 'globe',
      zoom: 4,
      styleDefinition: {version: 8, sources: SOURCES, layers: RASTER_BETWEEN_LAYERS} as any
    })
      .filter((layer: any) => layer.id.startsWith('test-tiles'))
      .map((layer: any) => layer.props.parameters);
    // Layers tessellate the sphere differently, so a depth test would let an earlier layer hide a
    // later one; back-face culling hides the far side.
    for (const parameters of [water, roads]) {
      expect(parameters).toMatchObject({
        depthCompare: 'always',
        depthWriteEnabled: false,
        cullMode: 'back'
      });
    }
    const background: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'globe',
      zoom: 4,
      styleDefinition: {version: 8, sources: SOURCES, layers: RASTER_FIRST_LAYERS} as any
    }).find((layer: any) => layer.id === 'test-background');
    // The globe background still writes depth, so the globe hides what is drawn behind it.
    expect(background.props.parameters).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: true});
  });

  test('the flat map background leaves depth clear for features at a nonzero pitch', () => {
    const background: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 4,
      styleDefinition: {version: 8, sources: SOURCES, layers: RASTER_FIRST_LAYERS} as any
    }).find((layer: any) => layer.id === 'test-background');
    expect(background.props.parameters).toMatchObject({
      depthCompare: 'always',
      depthWriteEnabled: false,
      // One bias for all backgrounds, so that they share a WebGPU pipeline.
      depthBias: 0
    });
  });

  /** Water, buildings from z14, then a boundary line, a raster and roads from another source. */
  const EXTRUSION_LAYERS = [
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
    {
      id: 'building-3d',
      type: 'fill-extrusion',
      source: 'tiles',
      'source-layer': 'building',
      minzoom: 14
    },
    {id: 'boundary', type: 'line', source: 'tiles', 'source-layer': 'boundary'},
    {id: 'relief', type: 'raster', source: 'relief'},
    {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'}
  ];

  function getExtrusionLayers(mode: 'map' | 'globe', zoom: number, extrusionMinZoom = 14) {
    const styleLayers = EXTRUSION_LAYERS.map(layer =>
      layer.type === 'fill-extrusion' ? {...layer, minzoom: extrusionMinZoom} : layer
    );
    const layers: any[] = getBasemapLayers({
      idPrefix: 'test',
      mode,
      zoom,
      styleDefinition: {version: 8, sources: SOURCES, layers: styleLayers} as any
    });
    const square = [
      [
        [0, 0],
        [0.001, 0],
        [0.001, 0.001],
        [0, 0]
      ]
    ];
    const path = [
      [0, 0],
      [0.001, 0.001]
    ];
    const feature = (layerName: string, type: string, coordinates: unknown) => ({
      type: 'Feature',
      geometry: {type, coordinates},
      properties: {layerName}
    });
    const tiles = layers
      .find(layer => layer.id === 'test-tiles')
      .props.renderSubLayers({
        id: 'tile',
        data: [
          feature('water', 'Polygon', square),
          feature('building', 'Polygon', square),
          feature('boundary', 'LineString', path)
        ],
        tile: {index: {x: 0, y: 0, z: zoom}}
      })
      .flat(Infinity);
    const sublayer = (id: string) => tiles.find((l: any) => l.id === `tile-${JSON.stringify(id)}`);
    const roadsLayer = layers.find(layer => layer.id === 'test-tiles-"roads"');
    const [roads] = roadsLayer.props.renderSubLayers({
      id: 'tile',
      data: [feature('road', 'LineString', path)],
      tile: {index: {x: 0, y: 0, z: zoom}}
    });
    return {
      water: sublayer('water').props.parameters,
      building: sublayer('building-3d')?.props.parameters,
      boundary: sublayer('boundary').props.parameters,
      relief: layers.find(layer => layer.id === 'test-relief').props.parameters,
      reliefTile: layers
        .find(layer => layer.id === 'test-relief')
        .props.renderSubLayers({
          id: 'relief-tile',
          data: null,
          tile: {bbox: {west: 0, south: 0, east: 1, north: 1}}
        }).props.parameters,
      roads: roads.props.parameters,
      roadsLayer: roadsLayer.props.parameters,
      roadsTrigger: roadsLayer.props.updateTriggers.renderSubLayers
    };
  }

  test.each([
    ['map', 'none'],
    ['globe', 'back']
  ] as const)('flat layers after a drawn extrusion draw over the buildings, on a %s', (mode, cullMode) => {
    const {building, boundary, relief, reliefTile, roads} = getExtrusionLayers(mode, 15);
    expect(building).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: true});
    // As in MapLibre, they have no depth test: in the run of the extrusion, in a raster, and in a
    // later run. One bias lets them share a WebGPU pipeline.
    for (const parameters of [boundary, relief, reliefTile, roads]) {
      expect(parameters).toEqual({depthCompare: 'always', depthWriteEnabled: false, cullMode, depthBias: 0});
    }
  });

  test.each(['map', 'globe'] as const)('an image, a hillshade and a color relief draw over the buildings: %s', mode => {
    const ramp = ['interpolate', ['linear'], ['elevation'], 0, '#000000', 100, '#ffffff'];
    const coordinates = [[0, 1], [1, 1], [1, 0], [0, 0]];
    const layers: any[] = getBasemapLayers({
      idPrefix: 'test',
      mode,
      zoom: 15,
      styleDefinition: {
        version: 8,
        sources: {
          ...SOURCES,
          dem: {type: 'raster-dem', tiles: ['https://dem.example.com/{z}/{x}/{y}.png']},
          photo: {type: 'image', url: 'https://example.com/photo.png', coordinates}
        },
        layers: [
          EXTRUSION_LAYERS[1],
          {id: 'photo', type: 'raster', source: 'photo'},
          {id: 'hills', type: 'hillshade', source: 'dem'},
          {id: 'heights', type: 'color-relief', source: 'dem', paint: {'color-relief-color': ramp}}
        ]
      } as any
    });
    const getProps = (id: string) => layers.find(layer => layer.id === `test-${id}`).props;
    for (const {parameters} of [
      getProps('"photo"'),
      getProps('hills').hillshadeSubLayerProps,
      getProps('heights').colorReliefSubLayerProps
    ]) {
      expect(parameters).toMatchObject({depthCompare: 'always', depthWriteEnabled: false, depthBias: 0});
    }
  });

  test('an extrusion that the application hides does not change the layers after it', () => {
    const styleLayers = [EXTRUSION_LAYERS[1], EXTRUSION_LAYERS[3]];
    const getReliefParameters = (visible?: boolean) => {
      const layers: any[] = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 15,
        styleDefinition: {version: 8, sources: SOURCES, layers: styleLayers} as any,
        styleLayerProps: new Map([[styleLayers[0], {visible}]]) as any
      });
      return layers.find(layer => layer.id === 'test-relief').props.parameters;
    };
    expect(getReliefParameters(false)).toMatchObject({depthCompare: 'less-equal', depthBias: -100});
    expect(getReliefParameters(true)).toMatchObject({depthCompare: 'always'});
    expect(getReliefParameters()).toMatchObject({depthCompare: 'always'});
  });

  test('an extrusion after a flat layer after an extrusion is depth-tested', () => {
    const layers: any[] = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 15,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: ['building', 'boundary', 'tower'].map(id => ({
          id,
          type: id === 'boundary' ? 'line' : 'fill-extrusion',
          source: 'tiles',
          'source-layer': id
        }))
      } as any
    });
    const feature = (layerName: string, type: string, coordinates: unknown) => ({
      type: 'Feature',
      geometry: {type, coordinates},
      properties: {layerName}
    });
    const ring = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0]];
    const parameters = layers[0].props
      .renderSubLayers({
        id: 'tile',
        data: [
          feature('building', 'Polygon', [ring]),
          feature('boundary', 'LineString', ring.slice(0, 2)),
          feature('tower', 'Polygon', [ring])
        ],
        tile: {index: {x: 0, y: 0, z: 15}}
      })
      .map((layer: any) => layer.props.parameters);
    expect(parameters).toEqual([
      expect.objectContaining({depthCompare: 'less-equal', depthWriteEnabled: true, depthBias: 0}),
      expect.objectContaining({depthCompare: 'always', depthWriteEnabled: false}),
      expect.objectContaining({depthCompare: 'less-equal', depthWriteEnabled: true, depthBias: 0})
    ]);
  });

  test.each([
    ['map', 15],
    ['globe', 15],
    ['globe', 13]
  ] as const)('no layer sets the WebGL-only depthTest parameter, in %s mode at zoom %d', (mode, zoom) => {
    // WebGPU has no `depthTest`: luma.gl logs an error for it. `depthCompare` sets the test there
    // and on WebGL.
    const {roadsTrigger, ...parameters} = getExtrusionLayers(mode, zoom);
    for (const [id, value] of Object.entries(parameters)) {
      if (value) {
        expect(value, id).not.toHaveProperty('depthTest');
        expect(value, id).toHaveProperty('depthCompare');
      }
    }
  });

  test('below the extrusion zoom, flat layers draw without depth', () => {
    const z13 = getExtrusionLayers('globe', 13);
    expect(z13.building).toBeUndefined();
    for (const parameters of [z13.water, z13.boundary, z13.relief, z13.reliefTile, z13.roads]) {
      expect(parameters).toMatchObject({depthCompare: 'always', depthWriteEnabled: false});
    }
  });

  test('a run without the extrusion regenerates its tiles when the extrusion starts to draw', () => {
    // Both zooms are in one style zoom step, and the roads' run has no zoom limits of its own.
    const before = getExtrusionLayers('map', 14.05, 14.1);
    const after = getExtrusionLayers('map', 14.15, 14.1);
    expect(before.roads).toMatchObject({depthCompare: 'less-equal'});
    expect(after.roads).toMatchObject({depthCompare: 'always'});
    // Only the trigger of the zoom step changes, so that the tiles can take several frames.
    expect(after.roadsTrigger[0]).not.toEqual(before.roadsTrigger[0]);
    expect(after.roadsTrigger.slice(1)).toEqual(before.roadsTrigger.slice(1));
    expect(after.roadsLayer).toEqual(before.roadsLayer);
  });

  test('on a map, flat layers are depth-tested while no extrusion draws', () => {
    const {water, boundary, relief, reliefTile, roads} = getExtrusionLayers('map', 13);
    // On WebGPU the bias is part of the render pipeline. A bias for each layer index gave each
    // flat layer its own pipeline and shader compile.
    for (const parameters of [water, boundary, relief, reliefTile, roads]) {
      expect(parameters).toMatchObject({
        depthCompare: 'less-equal',
        depthWriteEnabled: false,
        depthBias: -100
      });
    }
    // The layer before the extrusion does not change when the extrusion draws.
    expect(getExtrusionLayers('map', 15).water).toEqual(water);
  });

  test('extrusions share one depth bias on a map, and keep the deck.gl bias on a globe', () => {
    expect(getExtrusionLayers('map', 15).building).toMatchObject({depthBias: 0});
    // They are tested against the depth of the globe background, whose bias follows the draw order.
    expect(getExtrusionLayers('globe', 15).building).not.toHaveProperty('depthBias');
  });

  test('a background after an extrusion draws over the buildings of a globe, if another one is its ground', () => {
    const haze = {id: 'haze', type: 'background', paint: {'background-opacity': 0.2}};
    const getHazeParameters = (layers: unknown[]) =>
      (
        getBasemapLayers({
          idPrefix: 'test',
          mode: 'globe',
          zoom: 15,
          styleDefinition: {version: 8, sources: SOURCES, layers: [...layers, haze]} as any
        }) as any[]
      ).find(layer => layer.id === 'test-haze').props.parameters;
    const [ground, building] = [RASTER_FIRST_LAYERS[0], EXTRUSION_LAYERS[1]];
    expect(getHazeParameters([ground, building])).toMatchObject({
      depthCompare: 'always',
      depthWriteEnabled: false,
      cullMode: 'back'
    });
    // The only background writes the depth of the globe, which hides what is behind the globe.
    expect(getHazeParameters([building])).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: true});
  });

  describe('circles', () => {
    const TOWNS = {id: 'towns', type: 'circle', source: 'tiles', 'source-layer': 'place'};

    function getCircleParameters(mode: 'map' | 'globe', styleLayers: unknown[], extensions: unknown[] = []) {
      const layers: any[] = getBasemapLayers({
        idPrefix: 'test',
        mode,
        zoom: 15,
        styleDefinition: {version: 8, sources: SOURCES, layers: styleLayers} as any
      });
      const [circles] = layers
        .find(layer => layer.id === 'test-tiles')
        .props.renderSubLayers({
          id: 'tile',
          extensions,
          data: [{type: 'Feature', geometry: {type: 'Point', coordinates: [1, 1]}, properties: {layerName: 'place'}}],
          tile: {index: {x: 8, y: 7, z: 4}, bbox: {west: 0, south: 0, east: 22.5, north: 21.9}}
        })
        .flat(Infinity);
      return circles.props.parameters;
    }

    test('on a globe, they draw over the ground, as the flat layers do', () => {
      expect(getCircleParameters('map', [TOWNS])).toMatchObject({depthCompare: 'less-equal', depthBias: -100});
      expect(getCircleParameters('globe', [TOWNS])).toMatchObject({depthCompare: 'always', depthBias: 0});
    });

    test.each(['map', 'globe'] as const)('after an extrusion, they draw over the buildings: %s', mode => {
      const layers = [EXTRUSION_LAYERS[1], TOWNS];
      expect(getCircleParameters(mode, layers)).toMatchObject({depthCompare: 'always', depthWriteEnabled: false});
      // The mountains of a terrain hide the circles behind them. The deck.gl bias draws the circles over
      // an inserted layer.
      const parameters = getCircleParameters(mode, layers, [new TerrainExtension()]);
      expect(parameters).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: false});
      expect(parameters).not.toHaveProperty('depthBias');
    });

    test.each(['map', 'globe'] as const)("on a style's terrain, they fade and have no depth test: %s", mode => {
      const extensions = [new TerrainExtension(), TERRAIN_VISIBILITY_EXTENSION];
      for (const layers of [[TOWNS], [EXTRUSION_LAYERS[1], TOWNS]]) {
        const parameters = getCircleParameters(mode, layers, extensions);
        expect(parameters).toMatchObject({depthCompare: 'always', depthWriteEnabled: false});
      }
    });
  });
});

describe('insertLayers', () => {
  const LAYERS = [
    {id: 'background', type: 'background', paint: {'background-color': '#fff'}},
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
    {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'},
    {id: 'places', type: 'symbol', source: 'tiles', 'source-layer': 'place', layout: {}}
  ];
  const data = (id: string) => ({id}) as any;
  const getIds = (insertLayers: unknown, layers: unknown[] = LAYERS, mode = 'map') =>
    getBasemapLayers({
      idPrefix: 'test',
      mode: mode as any,
      zoom: 4,
      styleDefinition: {version: 8, sources: SOURCES, layers} as any,
      poleColor: [10, 20, 30],
      insertLayers: insertLayers as any
    }).map((layer: any) => layer.id);

  test('an inserted layer regenerates the tiles of the layers after it, but not an empty insertion', () => {
    const [before, empty, after] = [null, [null, []], [data('data')]].map(inserted => {
      const insertLayers = inserted && [{beforeId: 'roads', layers: inserted}];
      const layers: any[] = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 4,
        styleDefinition: {version: 8, sources: SOURCES, layers: [LAYERS[2]]} as any,
        insertLayers
      });
      return layers.find(layer => layer.id.startsWith('test-tiles')).props;
    });
    expect(after.id).toBe(before.id);
    expect(empty.updateTriggers.renderSubLayers).toEqual(before.updateTriggers.renderSubLayers);
    // Only a change of the first trigger can take several frames.
    expect(after.updateTriggers.renderSubLayers[0]).toEqual(before.updateTriggers.renderSubLayers[0]);
    expect(after.updateTriggers.renderSubLayers).not.toEqual(before.updateTriggers.renderSubLayers);
  });

  test('a layer after an inserted layer is tested against its depth, but not after an extrusion', () => {
    const road = {type: 'Feature', geometry: {type: 'LineString', coordinates: [[0, 0], [1, 1]]}, properties: {layerName: 'road'}};
    const getRoadParameters = (layers: unknown[], hasInsertion: boolean) =>
      getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 4,
        styleDefinition: {version: 8, sources: SOURCES, layers} as any,
        insertLayers: hasInsertion ? [{beforeId: 'roads', layers: [data('data')]}] : null
      })
        .filter((layer: any) => layer.id.startsWith('test-tiles'))
        .map((layer: any) =>
          layer.props.renderSubLayers({id: 'tile', data: [road], tile: {index: {x: 0, y: 0, z: 4}}})
        )
        .flat(Infinity)
        .map((layer: any) => layer.props.parameters);
    const building = {id: 'building', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'building'};
    // The deck.gl default bias follows the draw order, so the roads draw over a flat inserted layer.
    const [ordered] = getRoadParameters(LAYERS.slice(0, 3), true);
    expect(ordered).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: false});
    expect(ordered).not.toHaveProperty('depthBias');
    expect(getRoadParameters(LAYERS.slice(0, 3), false)).toEqual([expect.objectContaining({depthBias: -100})]);
    // After an extrusion, the roads draw over all layers before them.
    for (const hasInsertion of [true, false]) {
      expect(getRoadParameters([building, ...LAYERS.slice(1, 3)], hasInsertion)).toEqual([
        expect.objectContaining({depthCompare: 'always', depthWriteEnabled: false, depthBias: 0})
      ]);
    }
  });

  test('a beforeId inside a vector run splits the run around the inserted layers', () => {
    expect(getIds([{beforeId: 'roads', layers: [data('data')]}])).toEqual([
      'test-background',
      'test-tiles',
      'data',
      'test-tiles-"roads"'
    ]);
    expect(getIds(null)).toEqual(['test-background', 'test-tiles']);
  });

  test('a beforeId at the start of a run draws before it, and without one on top', () => {
    expect(
      getIds([
        {layers: [data('top')]},
        {beforeId: 'water', layers: [data('under-water')]},
        {beforeId: 'background', layers: [data('first')]}
      ])
    ).toEqual(['first', 'test-background', 'under-water', 'test-tiles', 'top']);
  });

  test('insertions before one style layer draw in list order, nested and empty lists too', () => {
    expect(
      getIds([
        {beforeId: 'places', layers: [data('a'), [null, data('b')]]},
        {beforeId: 'places', layers: [false, data('c')]}
      ])
    ).toEqual(['test-background', 'test-tiles', 'a', 'b', 'c', 'test-tiles-"places"']);
  });

  test('labels before the cut draw in the first run, labels after it in the second', () => {
    const runs = getStyleLayerRuns(
      LAYERS as any,
      {version: 8, sources: SOURCES, layers: LAYERS} as any,
      undefined,
      new Set([LAYERS[3] as any])
    );
    expect(runs.map(run => run.styleLayers.map(layer => layer.id))).toEqual([
      ['background'],
      ['water', 'roads'],
      ['places']
    ]);
  });

  test('a beforeId that draws nothing places the layers before the next layer that draws', () => {
    const layers = [
      LAYERS[1],
      // No tiles: this layer draws nothing.
      {id: 'untiled', type: 'fill', source: 'missing', 'source-layer': 'x'},
      // Not a supported type.
      {id: 'unknown-type', type: 'model', source: 'tiles'},
      LAYERS[2]
    ];
    expect(getIds([{beforeId: 'untiled', layers: [data('data')]}], layers)).toEqual([
      'test-tiles',
      'data',
      'test-tiles-"roads"'
    ]);
    expect(getIds([{beforeId: 'unknown-type', layers: [data('data')]}], layers)).toEqual([
      'test-tiles',
      'data',
      'test-tiles-"roads"'
    ]);
    // After the last layer that draws, the layers draw after the style.
    expect(getIds([{beforeId: 'unknown-type', layers: [data('data')]}], layers.slice(0, 3))).toEqual(
      ['test-tiles', 'data']
    );
  });

  test('a beforeId in a layer out of its zoom range keeps its place', () => {
    const layers = [LAYERS[1], {...LAYERS[2], minzoom: 10}, LAYERS[3]];
    expect(getIds([{beforeId: 'roads', layers: [data('data')]}], layers)).toEqual([
      'test-tiles',
      'data',
      'test-tiles-"roads"'
    ]);
  });

  test('moving the beforeId keeps the ids of the runs it does not cut', () => {
    expect(getIds([{beforeId: 'roads', layers: [data('data')]}])[1]).toBe('test-tiles');
    expect(getIds([{beforeId: 'places', layers: [data('data')]}])).toEqual([
      'test-background',
      'test-tiles',
      'data',
      'test-tiles-"places"'
    ]);
  });

  test('on a globe, layers without a beforeId draw over the atmosphere and the pole', () => {
    const ids = getIds([{layers: [data('top')]}, {beforeId: 'roads', layers: [data('mid')]}], LAYERS, 'globe');
    expect(ids[ids.length - 1]).toBe('top');
    expect(ids.indexOf('mid')).toBe(ids.indexOf('test-tiles-"roads"') - 1);
    expect(ids).toContain('test-background-north-pole');
    expect(ids.indexOf('test-background-north-pole')).toBeLessThan(ids.indexOf('top'));
  });

  test('an unknown beforeId throws, as MapLibre GL JS reports an error', () => {
    expect(() => getIds([{beforeId: 'nope', layers: [data('data')]}])).toThrow(
      'Cannot insert layers before non-existing style layer "nope"'
    );
  });
});
