// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {LayerManager, WebMercatorViewport} from '@deck.gl/core';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {getLineShape} from '../src/globe-layers';
import {getBasemapLayers} from '../src/index.ts';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineOffsetExtension} from '../src/line-offset-extension';
import {LineRoundLimitExtension} from '../src/line-round-limit-extension';
import {LineShapeExtension} from '../src/line-shape-extension';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

function lineFeature(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'transportation', ...properties}
  };
}

/** Renders one style layer for one tile and returns its sublayers. */
function sublayersFor(
  styleLayer: Record<string, unknown>,
  features: unknown[] = [lineFeature()],
  zoom = 12
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{id: 'road', source: 'tiles', 'source-layer': 'transportation', ...styleLayer}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  // deck.gl flattens nested sublayer arrays, as a style layer split by shape returns.
  return vectorLayer.props
    .renderSubLayers({
      id: 'test-tiles-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: zoom}}
    })
    .flat();
}

function lineSublayerFor(layout?: Record<string, unknown>): any {
  const sublayers = sublayersFor({type: 'line', paint: {'line-width': 4}, layout});
  expect(sublayers).toHaveLength(1);
  return sublayers[0];
}

/** The cap, join and limit props of a sublayer. deck.gl's path shader compares the first two so. */
function shapeOf(sublayer: any) {
  const {lineCapRounded, lineCapSquare, lineJointRounded, lineMiterLimit, lineRoundLimit} =
    sublayer.props;
  return {
    lineCapRounded: Number(lineCapRounded) > 0.5,
    lineCapSquare,
    lineJointRounded: Number(lineJointRounded) > 0.5,
    lineMiterLimit,
    lineRoundLimit
  };
}

/** Whether deck.gl draws the path of a line again after a change of its layout. */
function isDrawnAgain(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  paint: Record<string, unknown> = {}
): boolean {
  const features = [lineFeature()];
  const device = Object.defineProperty(new NullDevice({_cachePipelines: false}), 'type', {value: 'webgl'});
  const manager = new LayerManager(device, {viewport: new WebMercatorViewport({width: 1, height: 1})});
  manager.setProps({
    onError: (error: unknown) => {
      throw error;
    }
  } as any);
  try {
    const [layers, nextLayers] = [before, after].map(layout =>
      sublayersFor({type: 'line', layout, paint: {'line-width': 4, ...paint}}, features).map(layer =>
        layer.clone({coordinateOrigin: [0, 0, 0], coordinateSystem: 'default', opacity: 1, visible: true})
      )
    );
    expect(nextLayers[0].props.extensions).toEqual(layers[0].props.extensions);
    manager.setLayers(layers);
    manager.needsRedraw({clearRedrawFlags: true});
    manager.setLayers(nextLayers);
    const paths = manager.getLayers().filter(layer => layer.state && 'pathTesselator' in layer.state);
    expect(paths).toHaveLength(1);
    return Boolean(paths[0].getNeedsRedraw());
  } finally {
    manager.finalize();
    device.destroy();
  }
}

const webglPath = {context: {device: {type: 'webgl'}}, state: {pathTesselator: {}}};

test('square cap shifts are gated by the path endpoint flags', () => {
  const extension = new LineShapeExtension();
  const {plugins} = Reflect.apply(extension.getShaders, webglPath, []);
  const vertex = plugins[0].injections.find(({target}: {target: string}) => target === '#main-end').glsl;
  expect(vertex).toContain('if (!endVertex && isPathStart)');
  expect(vertex).toContain('else if (endVertex && isPathEnd)');
});

test('the shape and the round limit are for paths only', () => {
  for (const extension of [new LineShapeExtension(), new LineRoundLimitExtension()]) {
    expect(Reflect.apply(extension.getShaders, webglPath, []).plugins).toHaveLength(1);
    expect(Reflect.apply(extension.getShaders, {...webglPath, state: {}}, [])).toEqual({});
  }
});

describe('line-cap and line-join', () => {
  test('defaults to butt caps and miter joins with a miter limit of 2', () => {
    // deck.gl cuts joins at miterLimit + 1 half widths, MapLibre at line-miter-limit.
    expect(shapeOf(lineSublayerFor())).toEqual({
      lineCapRounded: false,
      lineCapSquare: false,
      lineJointRounded: false,
      lineMiterLimit: 1,
      lineRoundLimit: 0
    });
  });

  test.each([
    ['round', true, false],
    ['butt', false, false],
    ['square', false, true]
  ])('line-cap %s', (cap, lineCapRounded, lineCapSquare) => {
    expect(shapeOf(lineSublayerFor({'line-cap': cap}))).toMatchObject({lineCapRounded, lineCapSquare});
  });

  test('installs the shape extension for square caps even with round joins', () => {
    const square = lineSublayerFor({'line-cap': 'square', 'line-join': 'round'});
    const round = lineSublayerFor({'line-cap': 'round', 'line-join': 'round'});
    expect(square.props.extensions.some((extension: unknown) => extension instanceof LineShapeExtension))
      .toBe(true);
    expect(round.props.extensions.some((extension: unknown) => extension instanceof LineShapeExtension))
      .toBe(false);
  });

  test('keeps default miter bevels and skips joins the shape shader cannot change', () => {
    expect(lineSublayerFor().props.extensions).toContainEqual(new LineShapeExtension());
    const [offset] = sublayersFor({
      type: 'line',
      layout: {'line-join': 'bevel'},
      paint: {'line-offset': 3}
    });
    expect(offset.props.extensions).not.toContainEqual(new LineShapeExtension());
    const unlimited = lineSublayerFor({'line-miter-limit': 1000});
    expect(unlimited.props.extensions).not.toContainEqual(new LineShapeExtension());
  });

  test('draws the caps, the joins and the gap of a line with one stroke and one offset attribute', () => {
    const features = [lineFeature({gap: 10}), lineFeature({gap: 0})];
    const layers = sublayersFor(
      {
        type: 'line',
        layout: {'line-cap': 'square'},
        paint: {
          'line-width': 2,
          'line-gap-width': ['get', 'gap'],
          'line-offset': 3,
          'line-blur': 4,
          'line-dasharray': [2, 2]
        }
      },
      features
    );
    expect(layers).toHaveLength(1);
    const [line] = layers;
    const {props} = line;
    expect(props.extensions).toEqual([
      expect.any(LineOffsetExtension), expect.any(LineDashExtension), expect.any(LineShapeExtension)
    ]);
    const device = new NullDevice({_cachePipelines: false});
    Object.defineProperty(device, 'type', {value: 'webgl'});
    try {
      testLayer({
        Layer: line.constructor,
        device,
        draw: false,
        onError: error => { throw error; },
        testCases: [{
          title: 'assembles the dashed square gap line',
          props: {
            ...props,
            data: features,
            coordinateOrigin: [0, 0, 0],
            coordinateSystem: 'default',
            opacity: 1,
            visible: true
          },
          onAfterUpdate: ({subLayer}) => {
            const attributes = subLayer?.getAttributeManager()?.getAttributes() ?? {};
            const [first, second] = (subLayer as any).state.startIndices;
            const getValues = (name: string, segment: number) => {
              const {size, value} = attributes[name];
              return Array.from(value?.slice(segment * size, (segment + 1) * size) ?? []);
            };
            // The shader makes the stroke: the gap and the two lines at its sides.
            expect(getValues('instanceOffsets', first)).toEqual([3, 10, 4]);
            expect(getValues('instanceOffsets', second)).toEqual([3, 0, 4]);
            const [model] = subLayer?.getModels() ?? [];
            expect(model.vs).toContain('in vec3 instanceOffsetGapBlur;');
            expect(model.vs).toContain('\nfloat instanceOffsets;');
            expect(model.vs).not.toContain('in float instanceOffsets;');
            // Before PathStyleExtension widens the stroke by the offset.
            expect(model.vs.indexOf('instanceOffsets = ')).toBeLessThan(
              model.vs.indexOf('float offsetWidth = abs(instanceOffsets')
            );
            // From the coordinates that PathStyleExtension maps to the line.
            expect(model.vs.indexOf('lineOffset_beyond = vec2(-vPathPosition.y')).toBeGreaterThan(
              model.vs.indexOf('vPathPosition.x = (vPathPosition.x + offsetDir) * offsetWidth')
            );
            expect(model.fs).toContain('if (lineOffset_fade <= 0.0) {');
          }
        }]
      });
    } finally {
      device.destroy();
    }
  });

  test('line-join round', () => {
    expect(shapeOf(lineSublayerFor({'line-join': 'round'}))).toMatchObject({lineJointRounded: true});
  });

  test('bevel joins use the fixed 1.05 miter limit', () => {
    const shape = getLineShape(['square', 'bevel', 10]);
    expect(shape).toEqual({
      lineCapRounded: false,
      lineCapSquare: true,
      lineJointRounded: false,
      lineMiterLimit: 0.05,
      lineRoundLimit: 0
    });
    expect(shapeOf(lineSublayerFor({
      'line-cap': 'square', 'line-join': 'bevel', 'line-miter-limit': 10
    }))).toEqual(shape);
  });

  test.each([
    [4, 3],
    [1, 0],
    [0.5, 0]
  ])('line-miter-limit %s is deck.gl miterLimit %s', (limit, miterLimit) => {
    expect(
      lineSublayerFor({'line-join': 'miter', 'line-miter-limit': limit}).props.lineMiterLimit
    ).toBe(miterLimit);
  });

  test('evaluates zoom-dependent values at the style zoom', () => {
    const layout = {
      'line-cap': ['step', ['zoom'], 'butt', 13, 'round'],
      'line-join': ['step', ['zoom'], 'miter', 13, 'round']
    };
    const [low] = sublayersFor({type: 'line', layout}, [lineFeature()], 12);
    const [high] = sublayersFor({type: 'line', layout}, [lineFeature()], 13);
    expect(shapeOf(low)).toMatchObject({lineCapRounded: false, lineJointRounded: false});
    expect(shapeOf(high)).toMatchObject({lineCapRounded: true, lineJointRounded: true});
  });

  test('per-feature values split the features into one sublayer per shape', () => {
    const features = [
      lineFeature({kind: 'rail'}),
      lineFeature({kind: 'road'}),
      lineFeature({kind: 'rail'}),
      lineFeature({kind: 'path'}),
      lineFeature({kind: 'square'})
    ];
    const sublayers = sublayersFor(
      {
        type: 'line',
        layout: {
          'line-cap': ['match', ['get', 'kind'], 'road', 'round', 'square', 'square', 'butt'],
          'line-join': ['match', ['get', 'kind'], 'path', 'bevel', 'round']
        }
      },
      features
    );

    expect(sublayers).toHaveLength(4);
    expect(
      sublayers.map(sublayer => sublayer.props.data.map((f: any) => f.properties.kind))
    ).toEqual([['rail', 'rail'], ['road'], ['path'], ['square']]);
    // A round join below the default line-round-limit of 1.05 is a miter, with the miter limit.
    const round = {lineJointRounded: true, lineMiterLimit: 1, lineRoundLimit: 1.05};
    const bevel = {lineJointRounded: false, lineMiterLimit: 0.05, lineRoundLimit: 0};
    expect(sublayers.map(shapeOf)).toEqual([
      {lineCapRounded: false, lineCapSquare: false, ...round},
      {lineCapRounded: true, lineCapSquare: false, ...round},
      {lineCapRounded: false, lineCapSquare: false, ...bevel},
      {lineCapRounded: false, lineCapSquare: true, ...round}
    ]);
    expect(new Set(sublayers.map(sublayer => sublayer.id)).size).toBe(4);
  });

  test('line-round-limit is the round limit of a round join', () => {
    expect(getLineShape(['butt', 'round', 3, 1.5])).toMatchObject({
      lineJointRounded: true,
      lineMiterLimit: 2,
      lineRoundLimit: 1.5
    });
    // No miter is shorter than one half width.
    expect(getLineShape(['butt', 'round', 3, 1])).toMatchObject({lineMiterLimit: 0, lineRoundLimit: 0});
    expect(getLineShape(['butt', 'round', 3, 'x'])).toMatchObject({lineRoundLimit: 0});
    expect(getLineShape(['butt', 'miter', 3, 1.5])).toMatchObject({lineMiterLimit: 2, lineRoundLimit: 0});
    // The shaders measure a miter of at most 100 half widths: a line that turns back stays round.
    expect(getLineShape(['butt', 'round', 3, 1000]).lineRoundLimit).toBeLessThan(100);
    expect(
      shapeOf(lineSublayerFor({'line-join': 'round', 'line-round-limit': 1.5}))
    ).toMatchObject({lineJointRounded: true, lineMiterLimit: 1, lineRoundLimit: 1.5});
  });

  test('deck.gl carries a square cap and the round limit to the shaders', () => {
    const {props} = lineSublayerFor({
      'line-cap': 'square', 'line-join': 'round', 'line-round-limit': 1.5
    });
    expect(props.lineJointRounded).toBe(1.5);
    // PathLayer moves the tip of a cap by 4 times this number of half widths.
    expect(props.lineCapRounded).toBeLessThan(0);
    expect(props.lineCapRounded).toBeGreaterThan(-1e-20);
    expect(Math.fround(props.lineCapRounded)).toBeLessThan(0);
    // Without a limit, no miter is shorter than the number that deck.gl uses for `true`.
    const unlimited = lineSublayerFor({'line-join': 'round', 'line-round-limit': 1});
    expect(unlimited.props.lineJointRounded).toBe(true);
  });

  test('a change that deck.gl does not see in its own props draws the line again', () => {
    const round = {'line-join': 'round', 'line-round-limit': 1.5};
    const otherLimit = {...round, 'line-round-limit': 1.6};
    for (const paint of [{}, {'line-offset': 3}]) {
      expect(isDrawnAgain(round, {...round}, paint)).toBe(false);
      expect(isDrawnAgain(round, otherLimit, paint)).toBe(true);
    }
    expect(isDrawnAgain({'line-cap': 'square'}, {'line-cap': 'round'})).toBe(true);
  });

  test('a round join has the round limit shader, and the shape shader for bevels', () => {
    const has = (sublayer: any, type: any) =>
      (sublayer.props.extensions ?? []).some((extension: unknown) => extension instanceof type);
    const defaults = lineSublayerFor({'line-join': 'round'});
    expect(has(defaults, LineRoundLimitExtension)).toBe(true);
    expect(has(defaults, LineShapeExtension)).toBe(false);
    // A miter between line-miter-limit and line-round-limit is a bevel.
    const bevelled = lineSublayerFor({'line-join': 'round', 'line-round-limit': 3});
    expect(has(bevelled, LineRoundLimitExtension)).toBe(true);
    expect(has(bevelled, LineShapeExtension)).toBe(true);
    const unlimited = lineSublayerFor({'line-join': 'round', 'line-round-limit': 1});
    expect(has(unlimited, LineRoundLimitExtension)).toBe(false);
    expect(has(unlimited, LineShapeExtension)).toBe(false);
    expect(has(lineSublayerFor({'line-join': 'miter'}), LineRoundLimitExtension)).toBe(false);
    // An offset line draws its own joins, with the limit.
    const [offset] = sublayersFor({
      type: 'line',
      layout: {'line-join': 'round', 'line-round-limit': 1.5},
      paint: {'line-offset': 3}
    });
    expect(has(offset, LineRoundLimitExtension)).toBe(false);
    expect(offset.props.lineRoundLimit).toBe(1.5);
  });

  test.each([
    [['off', 'default']],
    [['default', 'off']]
  ])('a round join without a round limit and one with the default limit differ: %s', kinds => {
    // No miter is shorter than 1 half width, so a limit of 1 keeps every join round.
    const sublayers = sublayersFor(
      {
        type: 'line',
        layout: {
          'line-join': 'round',
          'line-round-limit': ['match', ['get', 'kind'], 'off', 1, 1.05]
        }
      },
      kinds.map(kind => lineFeature({kind}))
    );
    expect(sublayers.map(sublayer => sublayer.props.data.map((f: any) => f.properties.kind))).toEqual(
      kinds.map(kind => [kind])
    );
    expect(sublayers.map(sublayer => sublayer.props.lineRoundLimit)).toEqual(
      kinds.map(kind => (kind === 'off' ? 0 : 1.05))
    );
    expect(new Set(sublayers.map(sublayer => sublayer.id)).size).toBe(2);
    // The default limit keeps the id that round joins had before `line-round-limit`.
    const ids = sublayers.map(sublayer => sublayer.id);
    expect(ids[kinds.indexOf('default')].endsWith('false-true-0')).toBe(true);
  });

  // 1.05 is the default limit, which has a key of its own.
  test.each([1.5, 1.05])('round limits that are equal to %s as 32-bit floats share a sublayer', limit => {
    const sublayers = sublayersFor(
      {type: 'line', layout: {'line-join': 'round', 'line-round-limit': ['get', 'limit']}},
      [limit, limit + 1e-11, limit + 2e-11, 1.6].map(value => lineFeature({limit: value}))
    );
    expect(sublayers.map(sublayer => sublayer.props.data.length)).toEqual([3, 1]);
  });

  test('a per-feature line-round-limit splits the features into sublayers', () => {
    const sublayers = sublayersFor(
      {
        type: 'line',
        layout: {
          'line-join': 'round',
          'line-round-limit': ['match', ['get', 'kind'], 'road', 1.5, 1.05]
        }
      },
      [lineFeature({kind: 'rail'}), lineFeature({kind: 'road'})]
    );
    expect(sublayers.map(sublayer => sublayer.props.lineRoundLimit)).toEqual([1.05, 1.5]);
    expect(new Set(sublayers.map(sublayer => sublayer.id)).size).toBe(2);
  });

  describe('per-feature shape groups across zoom steps', () => {
    const features = [lineFeature({kind: 'road'}), lineFeature({kind: 'rail'})];

    /** Renders the same style and tile at each zoom and returns each zoom's sublayer data. */
    function groupDataAt(layout: Record<string, unknown>, zooms: number[]): any[][][] {
      const style = {
        version: 8,
        sources: SOURCES,
        layers: [
          {id: 'road', type: 'line', source: 'tiles', 'source-layer': 'transportation', layout}
        ]
      } as any;
      return zooms.map(zoom => {
        const vectorLayer: any = getBasemapLayers({
          idPrefix: 'test',
          mode: 'map',
          zoom,
          styleDefinition: style
        }).find(layer => layer.id === 'test-tiles');
        return vectorLayer.props
          .renderSubLayers({
            id: 'test-tiles-tile',
            data: features,
            tile: {index: {x: 0, y: 0, z: 12}}
          })
          .flat()
          .map((sublayer: any) => sublayer.props.data);
      });
    }

    test('reuse their feature arrays when the values do not depend on zoom', () => {
      const [first, second] = groupDataAt(
        {'line-cap': ['match', ['get', 'kind'], 'road', 'round', 'butt']},
        [12, 12.5]
      );
      expect(first).toHaveLength(2);
      expect(second[0]).toBe(first[0]);
      expect(second[1]).toBe(first[1]);
    });

    test('regroup at each zoom step when the values depend on zoom', () => {
      const [first, second, third] = groupDataAt(
        {
          'line-cap': [
            'step',
            ['zoom'],
            ['match', ['get', 'kind'], 'road', 'round', 'butt'],
            13,
            'round'
          ]
        },
        [12, 12, 13]
      );
      expect(second[0]).toBe(first[0]);
      expect(first).toHaveLength(2);
      expect(third).toHaveLength(1);
      expect(third[0]).toHaveLength(2);
    });
  });

  test('per-feature values that agree draw one sublayer', () => {
    const sublayers = sublayersFor(
      {type: 'line', layout: {'line-join': ['coalesce', ['get', 'join'], 'round']}},
      [lineFeature(), lineFeature()]
    );
    expect(sublayers).toHaveLength(1);
    expect(sublayers[0].props.data).toHaveLength(2);
    expect(shapeOf(sublayers[0])).toMatchObject({lineJointRounded: true});
  });

  test('fill outlines draw as lines, without joins or caps', () => {
    const square = {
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
      properties: {layerName: 'transportation'}
    };
    const [sublayer] = sublayersFor({type: 'fill', paint: {'fill-outline-color': '#000000'}}, [
      square
    ]);
    expect(sublayer.props.lineCapRounded).toBe(false);
    expect(sublayer.props.lineJointRounded).toBe(false);
    expect(sublayer.props._subLayerProps['polygons-stroke'].type).toBe(FillOutlineLayer);
    expect(
      (sublayer.props.extensions ?? []).some((extension: unknown) => extension instanceof LineShapeExtension)
    ).toBe(false);
  });
});
