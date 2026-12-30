// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {log} from '@deck.gl/core';
import {getBasemapLayers, getGlobeBaseLayers} from '../src/index.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {
  getSpriteIconMapping,
  getSpriteSources,
  loadSpriteAtlases,
  resolveSpriteIcon
} from '../src/sprite.ts';
import type {SpriteAtlas} from '../src/sprite.ts';

const SPRITE_INDEX = {
  'circle-11': {x: 0, y: 0, width: 34, height: 34, pixelRatio: 2},
  'star-15': {x: 34, y: 0, width: 30, height: 30, sdf: true}
};

/** A fetch stub that answers sprite JSON for the URLs in `available` and 404 otherwise. */
function spriteFetch(available: string[]) {
  const requested: string[] = [];
  const fetchFn = (async (url: string) => {
    requested.push(url);
    return available.includes(url)
      ? {ok: true, status: 200, json: async () => SPRITE_INDEX}
      : {ok: false, status: 404, json: async () => ({})};
  }) as unknown as typeof fetch;
  return {fetchFn, requested};
}

const DEFAULT_ATLAS: SpriteAtlas = {
  id: 'default',
  image: 'https://example.com/sprite.png',
  mapping: getSpriteIconMapping(SPRITE_INDEX)
};
const POI_ATLAS: SpriteAtlas = {
  id: 'poi',
  image: 'https://example.com/poi.png',
  mapping: getSpriteIconMapping({museum: {x: 0, y: 0, width: 20, height: 20}})
};

function feature(properties: Record<string, unknown>) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [0, 0]},
    properties: {layerName: 'place', ...properties}
  };
}

function iconLayer(
  layout: Record<string, unknown>,
  paint: Record<string, unknown> = {},
  spriteAtlases: SpriteAtlas[] = [DEFAULT_ATLAS, POI_ATLAS]
): any {
  return new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout, paint},
    zoom: 7.6,
    spriteAtlases
  } as any);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sprite URLs', () => {
  test('resolves a single sprite URL, absolute or relative to the style', () => {
    expect(getSpriteSources('https://cdn.example.com/sprite')).toEqual([
      {id: 'default', url: 'https://cdn.example.com/sprite'}
    ]);
    expect(getSpriteSources('../sprites/basic', 'https://example.com/styles/basic.json')).toEqual([
      {id: 'default', url: 'https://example.com/sprites/basic'}
    ]);
  });

  test('resolves the array form with one id per sprite', () => {
    expect(
      getSpriteSources(
        [
          {id: 'default', url: 'sprite'},
          {id: 'poi', url: 'https://cdn.example.com/poi'}
        ],
        'https://example.com/style.json'
      )
    ).toEqual([
      {id: 'default', url: 'https://example.com/sprite'},
      {id: 'poi', url: 'https://cdn.example.com/poi'}
    ]);
  });

  test('a style without a sprite has no sprite sources', () => {
    expect(getSpriteSources(undefined)).toEqual([]);
    expect(getSpriteSources('')).toEqual([]);
  });
});

describe('sprite loading', () => {
  test('requests the @2x sprite at high pixel ratios', async () => {
    const {fetchFn, requested} = spriteFetch(['https://example.com/sprite@2x.json']);
    const [atlas] = await loadSpriteAtlases('https://example.com/sprite', {
      fetch: fetchFn,
      pixelRatio: 2
    });
    expect(requested).toEqual(['https://example.com/sprite@2x.json']);
    expect(atlas.image).toBe('https://example.com/sprite@2x.png');
  });

  test('falls back to the @1x sprite when there is no @2x', async () => {
    const {fetchFn, requested} = spriteFetch(['https://example.com/sprite.json']);
    const [atlas] = await loadSpriteAtlases('https://example.com/sprite', {
      fetch: fetchFn,
      pixelRatio: 2
    });
    expect(requested).toEqual([
      'https://example.com/sprite@2x.json',
      'https://example.com/sprite.json'
    ]);
    expect(atlas.image).toBe('https://example.com/sprite.png');
  });

  test.each([
    1.25, 1.5, 1.75
  ])('requests the @2x sprite at a fractional pixel ratio of %s, as MapLibre does', async pixelRatio => {
    const {fetchFn, requested} = spriteFetch(['https://example.com/sprite@2x.json']);
    const [atlas] = await loadSpriteAtlases('https://example.com/sprite', {
      fetch: fetchFn,
      pixelRatio
    });
    expect(requested).toEqual(['https://example.com/sprite@2x.json']);
    expect(atlas.image).toBe('https://example.com/sprite@2x.png');
  });

  test('requests only the @1x sprite at a pixel ratio of 1', async () => {
    const {fetchFn, requested} = spriteFetch(['https://example.com/sprite.json']);
    await loadSpriteAtlases('https://example.com/sprite', {fetch: fetchFn, pixelRatio: 1});
    expect(requested).toEqual(['https://example.com/sprite.json']);
  });

  test('keeps the query string after the suffix and extension', async () => {
    const {fetchFn, requested} = spriteFetch(['https://example.com/sprite@2x.json?token=secret']);
    const [atlas] = await loadSpriteAtlases('https://example.com/sprite?token=secret', {
      fetch: fetchFn,
      pixelRatio: 2
    });
    expect(requested).toEqual(['https://example.com/sprite@2x.json?token=secret']);
    expect(atlas.image).toBe('https://example.com/sprite@2x.png?token=secret');
  });

  test('a sprite that fails to load is skipped with a warning, not thrown', async () => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const {fetchFn} = spriteFetch([]);
    await expect(
      loadSpriteAtlases('https://example.com/missing', {fetch: fetchFn})
    ).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('sprite image', () => {
  test('is fetched and decoded once per sprite where createImageBitmap exists', async () => {
    const bitmap = {width: 17, height: 17};
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap)
    );
    const requested: string[] = [];
    const fetchFn = (async (url: string) => {
      requested.push(url);
      return {ok: true, status: 200, json: async () => SPRITE_INDEX, blob: async () => ({})};
    }) as unknown as typeof fetch;
    const [atlas] = await loadSpriteAtlases('https://example.com/sprite', {fetch: fetchFn});
    vi.unstubAllGlobals();
    expect(requested).toEqual([
      'https://example.com/sprite.json',
      'https://example.com/sprite.png'
    ]);
    expect(atlas.image).toBe(bitmap);
  });

  test('is decoded unpremultiplied, as the icon layers blend it', async () => {
    const decode = vi.fn(async () => ({width: 17, height: 17}));
    vi.stubGlobal('createImageBitmap', decode);
    const fetchFn = (async () => ({
      ok: true,
      status: 200,
      json: async () => SPRITE_INDEX,
      blob: async () => ({})
    })) as unknown as typeof fetch;
    await loadSpriteAtlases('https://example.com/sprite', {fetch: fetchFn});
    vi.unstubAllGlobals();
    expect(decode).toHaveBeenCalledWith(expect.anything(), {premultiplyAlpha: 'none'});
  });
});

describe('sprite mapping', () => {
  test('marks SDF images as masks and defaults the pixel ratio to 1', () => {
    expect(DEFAULT_ATLAS.mapping['circle-11']).toEqual({
      x: 0,
      y: 0,
      width: 34,
      height: 34,
      mask: false,
      pixelRatio: 2
    });
    expect(DEFAULT_ATLAS.mapping['star-15'].mask).toBe(true);
    expect(DEFAULT_ATLAS.mapping['star-15'].pixelRatio).toBe(1);
  });

  test('resolves unprefixed names in the default sprite and id:name in others', () => {
    const atlases = [DEFAULT_ATLAS, POI_ATLAS];
    expect(resolveSpriteIcon(atlases, 'circle-11')?.atlas).toBe(DEFAULT_ATLAS);
    expect(resolveSpriteIcon(atlases, 'poi:museum')).toMatchObject({
      atlas: POI_ATLAS,
      name: 'museum'
    });
    expect(resolveSpriteIcon(atlases, 'museum')).toBeNull();
  });
});

describe('icon-image', () => {
  test('evaluates expressions per feature', () => {
    const layer = iconLayer({
      'icon-image': ['match', ['get', 'class'], 'museum', 'poi:museum', 'circle-11']
    });
    expect(layer.getIcon(feature({class: 'museum'}))?.name).toBe('museum');
    expect(layer.getIcon(feature({class: 'town'}))?.name).toBe('circle-11');
  });

  test('coalesce falls through to an image the sprites hold', () => {
    const layer = iconLayer({
      'icon-image': [
        'coalesce',
        ['image', 'missing'],
        ['image', 'poi:museum'],
        ['image', 'circle-11']
      ]
    });
    const icon = layer.getIcon(feature({}));
    expect(icon?.atlas.id).toBe('poi');
    expect(icon?.name).toBe('museum');
    const unprefixed = iconLayer({
      'icon-image': ['coalesce', ['image', 'missing'], ['image', 'circle-11']]
    });
    expect(unprefixed.getIcon(feature({}))?.name).toBe('circle-11');
  });

  test('resolves legacy {token} names', () => {
    const layer = iconLayer({'icon-image': '{shape}-11'});
    expect(layer.getIcon(feature({shape: 'circle'}))?.name).toBe('circle-11');
  });

  test('a name that is not in the sprite warns once and draws nothing', () => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const layer = iconLayer({'icon-image': 'not-in-sprite-a'});
    expect(layer.getIcon(feature({}))).toBeNull();
    expect(layer.getIcon(feature({}))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    layer.state = {labelData: [{position: [0, 0]}]};
    layer.context = {} as any;
    layer.internalState = {subLayers: []} as any;
    expect(layer.renderIconLayers()).toEqual([]);
  });

  test('draws one icon layer per sprite, each over every row, drawing only its own icons', () => {
    const layer = iconLayer({'icon-image': ['get', 'icon'], 'text-field': 'A'});
    const rows = [
      {position: [0, 0], __source: {object: feature({icon: 'circle-11'}), index: 0}},
      {position: [1, 1], __source: {object: feature({icon: 'poi:museum'}), index: 1}},
      {position: [2, 2], __source: {object: feature({icon: 'circle-11'}), index: 2}}
    ];
    layer.state = {labelData: rows};
    layer.context = {} as any;
    layer.internalState = {subLayers: []} as any;
    const iconLayers = layer.renderIconLayers();
    // The sublayers hold the rows in reverse (see `getRows`).
    const drawn = [...rows].reverse();
    // `iconAtlas` is an async prop (null until the image loads), so identify each layer by id.
    // Every layer holds every row, in the text's order, so an icon's row index matches its label's.
    expect(iconLayers.map((sublayer: any) => [sublayer.id, sublayer.props.data])).toEqual([
      ['labels-icons-default', drawn],
      ['labels-icons-poi', drawn]
    ]);
    expect(iconLayers[0].props.data).toBe(layer.getRows());
    expect(iconLayers[0].props.iconMapping).toBe(DEFAULT_ATLAS.mapping);
    expect(iconLayers[1].props.iconMapping).toBe(POI_ATLAS.mapping);
    const info = (index: number) => ({index, data: drawn, target: []});
    const [defaultIcons, poiIcons] = iconLayers;
    expect(drawn.map((row, i) => defaultIcons.props.getIcon(row, info(i)))).toEqual([
      'circle-11',
      null,
      'circle-11'
    ]);
    expect(drawn.map((row, i) => poiIcons.props.getSize(row, info(i)))).toEqual([0, 20, 0]);
  });

  test('icons are drawn by the placement slots of their labels', () => {
    const layer = iconLayer({
      'icon-image': 'circle-11',
      'text-field': 'A',
      'symbol-sort-key': ['get', 'rank']
    });
    const rows = [{position: [0, 0], __source: {object: feature({rank: 3}), index: 0}}];
    layer.state = {labelData: rows, placementSlotBase: 4};
    layer.context = {} as any;
    layer.internalState = {subLayers: []} as any;
    const sublayers = layer.renderLayers();
    const icons = sublayers.find((sublayer: any) => sublayer.id === 'labels-icons-default');
    const text = sublayers.find((sublayer: any) => sublayer.id === 'labels-text');
    expect(
      icons.props.extensions.some(
        (extension: any) => extension.constructor.extensionName === 'LabelPlacementExtension'
      )
    ).toBe(true);
    expect(icons.props.getPlacementSlot(rows[0])).toBe(4);
    expect(text.props.getPlacementSlot(rows[0])).toBe(4);
    expect([icons.props.placementPart, text.props.placementPart]).toEqual([1, 0]);
  });
});

describe('icon layer cost', () => {
  const COUNT = 1000;
  const names = Array.from({length: COUNT}, (_, i) => `icon-${i}`);
  const imageIndex = (selected: string[]) =>
    Object.fromEntries(selected.map(name => [name, {x: 0, y: 0, width: 8, height: 8}]));

  /** Renders the icon layers of `COUNT` rows, row `i` with icon `icon-i` (or `prefix:icon-i`). */
  function renderHostile(atlases: SpriteAtlas[], iconName: (i: number) => string) {
    const layer = iconLayer({'icon-image': ['get', 'icon'], 'text-field': 'A'}, {}, atlases);
    const rows = names.map((_, i) => ({
      position: [i, 0],
      __source: {object: feature({icon: iconName(i)}), index: i}
    }));
    layer.state = {labelData: rows};
    layer.context = {} as any;
    layer.internalState = {subLayers: []} as any;
    const getIcon = vi.spyOn(layer, 'getIcon');
    const getIconColor = vi.spyOn(layer, 'getIconColor');
    const iconLayers = layer.renderIconLayers();
    // Run every accessor over every row, as deck.gl does when it fills the attributes.
    for (const sublayer of iconLayers) {
      const {getIcon: icon, getSize, getColor, getPixelOffset} = sublayer.props;
      rows.forEach((row, index) => {
        const info = {index, data: rows, target: []};
        for (const accessor of [icon, getSize, getColor, getPixelOffset]) {
          accessor(row, info);
        }
      });
    }
    return {iconLayers, getIcon, getIconColor};
  }

  test('1,000 distinct icon names in one sprite make one icon layer', () => {
    const atlas = {
      id: 'default',
      image: 'sprite.png',
      mapping: getSpriteIconMapping(imageIndex(names))
    };
    const {iconLayers, getIcon, getIconColor} = renderHostile([atlas], i => names[i]);
    expect(iconLayers.map((sublayer: any) => sublayer.id)).toEqual(['labels-icons-default']);
    expect(getIconColor).toHaveBeenCalledTimes(COUNT);
    // One resolution per row up front, then size, color and offset of each own row.
    expect(getIcon.mock.calls.length).toBeLessThanOrEqual(4 * COUNT);
  });

  test('rows spread over several sprites are evaluated once each, not once per sprite', () => {
    const sprites = Array.from({length: 4}, (_, s) => ({
      id: s === 0 ? 'default' : `s${s}`,
      image: `s${s}.png`,
      mapping: getSpriteIconMapping(imageIndex(names.filter((_, i) => i % 4 === s)))
    }));
    const {iconLayers, getIcon, getIconColor} = renderHostile(sprites, i =>
      i % 4 === 0 ? names[i] : `s${i % 4}:${names[i]}`
    );
    expect(iconLayers).toHaveLength(4);
    // Each layer still holds every row, so that a row has one placement slot.
    expect(iconLayers.every((sublayer: any) => sublayer.props.data.length === COUNT)).toBe(true);
    expect(getIconColor).toHaveBeenCalledTimes(COUNT);
    expect(getIcon.mock.calls.length).toBeLessThanOrEqual(4 * COUNT);
  });
});

describe('icon size, color and offset', () => {
  test('icon-size scales the image height in CSS pixels', () => {
    // 34 device pixels at a pixel ratio of 2 is 17 CSS pixels.
    expect(iconLayer({'icon-image': 'circle-11'}).getIconSize(feature({}))).toBe(17);
    expect(
      iconLayer({'icon-image': 'circle-11', 'icon-size': 0.4}).getIconSize(feature({}))
    ).toBeCloseTo(6.8, 6);
  });

  test('SDF icons take icon-color, other icons keep their own colors; both take icon-opacity', () => {
    const paint = {'icon-color': '#ff0000', 'icon-opacity': 0.5};
    expect(iconLayer({'icon-image': 'star-15'}, paint).getIconColor(feature({}))).toEqual([
      255, 0, 0, 128
    ]);
    expect(iconLayer({'icon-image': 'circle-11'}, paint).getIconColor(feature({}))).toEqual([
      255, 255, 255, 128
    ]);
  });

  test('an icon with an icon-opacity below 0.1 is not drawn', () => {
    const getAlphas = (opacity: number) => {
      const halo = {'icon-halo-color': '#00ff00', 'icon-halo-width': 1};
      const layer = iconLayer({'icon-image': 'star-15'}, {...halo, 'icon-opacity': opacity});
      return [layer.getIconColor(feature({}))[3], layer.getIconHaloColor(feature({}))[3]];
    };
    expect(getAlphas(0.099)).toEqual([0, 0]);
    expect(getAlphas(0.1)).toEqual([26, 26]);
  });

  test('SDF icons take icon-halo-color, icon-halo-width and icon-halo-blur per feature', () => {
    const layout = {'icon-image': 'star-15', 'icon-size': ['get', 'size']};
    const paint = {
      'icon-halo-color': ['get', 'halo'],
      'icon-halo-width': ['get', 'width'],
      'icon-halo-blur': 1.5,
      'icon-opacity': 0.5
    };
    const layer = iconLayer(layout, paint);
    const haloed = feature({size: 2, halo: '#00ff00', width: 3});
    expect(layer.getSdfIcon(haloed)).toEqual([1, 2, 3, 1.5]);
    // The halo color is faded by icon-opacity, as the fill is.
    expect(layer.getIconHaloColor(haloed)).toEqual([0, 255, 0, 128]);
    const other = feature({size: 0.5, halo: 'rgba(0, 0, 255, 0.5)', width: 1});
    expect(layer.getSdfIcon(other)).toEqual([1, 0.5, 1, 1.5]);
    expect(layer.getIconHaloColor(other)).toEqual([0, 0, 255, 64]);
    // A width of 0 draws no halo, whatever its color.
    expect(layer.getIconHaloColor(feature({size: 1, halo: '#00ff00', width: 0}))).toEqual([
      0, 0, 0, 0
    ]);
  });

  test('SDF icon halos default to none; other icons never get one', () => {
    expect(iconLayer({'icon-image': 'star-15'}).getSdfIcon(feature({}))).toEqual([1, 1, 0, 0]);
    expect(iconLayer({'icon-image': 'star-15'}).getIconHaloColor(feature({}))).toEqual([
      0, 0, 0, 0
    ]);
    const paint = {'icon-halo-color': '#00ff00', 'icon-halo-width': 2, 'icon-halo-blur': 1};
    const plain = iconLayer({'icon-image': 'circle-11'}, paint);
    expect(plain.getSdfIcon(feature({}))).toEqual([0, 1, 0, 0]);
    expect(plain.getIconHaloColor(feature({}))).toEqual([0, 0, 0, 0]);
  });

  test('only icon layers with SDF images among their rows take the SDF extension', () => {
    const paint = {'icon-halo-color': '#00ff00', 'icon-halo-width': 2};
    const render = (image: string) => {
      const layer = iconLayer({'icon-image': image}, paint);
      const row = {position: [0, 0], __source: {object: feature({}), index: 0}};
      layer.state = {labelData: [row]};
      layer.context = {} as any;
      layer.internalState = {subLayers: []} as any;
      const [sublayer] = layer.renderIconLayers();
      const names = sublayer.props.extensions.map(
        (extension: any) => extension.constructor.extensionName
      );
      return {sublayer, names, row};
    };
    const sdf = render('star-15');
    expect(sdf.names).toContain('SdfIconExtension');
    const info = {index: 0, data: [sdf.row], target: []};
    expect(sdf.sublayer.props.getSdfIcon(sdf.row, info)).toEqual([1, 1, 2, 0]);
    expect(sdf.sublayer.props.getSdfIconHaloColor(sdf.row, info)).toEqual([0, 255, 0, 255]);
    const plain = render('circle-11');
    expect(plain.names).not.toContain('SdfIconExtension');
    expect(plain.sublayer.props.getSdfIcon).toBeUndefined();
  });

  test('icon-anchor and icon-offset shift the icon, scaled by icon-size', () => {
    const layer = iconLayer({
      'icon-image': 'circle-11',
      'icon-size': 0.4,
      'icon-anchor': 'bottom',
      'icon-offset': [16, 5]
    });
    // 17 CSS px * 0.4 = 6.8 px; the bottom edge sits on the point, so the center moves up 3.4 px.
    const [x, y] = layer.getIconPixelOffset(feature({}));
    expect(x).toBeCloseTo(6.4, 6);
    expect(y).toBeCloseTo(-3.4 + 2, 6);
  });

  test('icon update triggers follow the zoom step only for zoom-dependent properties', () => {
    const triggersAt = (layout: Record<string, unknown>, zoom: number) =>
      new MVTLabelLayer({
        id: 'labels',
        config: {labels: true},
        styleLayer: {layout, paint: {}},
        zoom,
        spriteAtlases: [DEFAULT_ATLAS]
      } as any).getIconUpdateTriggers();
    const constant = {'icon-image': 'circle-11', 'icon-size': 0.4};
    expect(triggersAt(constant, 7.6)).toEqual(triggersAt(constant, 8.6));
    const zoomDependent = {
      'icon-image': 'circle-11',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.2, 10, 1]
    };
    expect(triggersAt(zoomDependent, 7.6).getIcon).toEqual(triggersAt(zoomDependent, 8.6).getIcon);
    expect(triggersAt(zoomDependent, 7.6).getSize).not.toEqual(
      triggersAt(zoomDependent, 8.6).getSize
    );
    expect(triggersAt(zoomDependent, 7.6).getPixelOffset).not.toEqual(
      triggersAt(zoomDependent, 8.6).getPixelOffset
    );
  });

  test('icon update triggers change when a style value is edited', () => {
    const layout: Record<string, unknown> = {'icon-image': 'circle-11', 'icon-offset': [0, 0]};
    const layer = iconLayer(layout);
    const before = layer.getIconUpdateTriggers();
    layout['icon-offset'] = [4, 0];
    const after = layer.getIconUpdateTriggers();
    expect(after.getPixelOffset).not.toEqual(before.getPixelOffset);
    expect(after.getIcon).toEqual(before.getIcon);
  });
});

describe('text offset and anchor', () => {
  test('text-offset is in ems of text-size', () => {
    const layer = iconLayer({'text-field': 'A', 'text-size': 12, 'text-offset': [0.2, 0.5]});
    expect(layer.getLabelPixelOffset(feature({}))).toEqual([12 * 0.2, 12 * 0.5]);
  });

  test('text-anchor maps to the text layer anchor and baseline', () => {
    const layer = iconLayer({'text-field': 'A', 'text-anchor': 'right'});
    layer.state = {labelData: [{position: [0, 0]}]};
    layer.context = {} as any;
    layer.internalState = {subLayers: []} as any;
    const text = layer.renderLayers().find((sublayer: any) => sublayer.id.endsWith('text'));
    const info = {index: 0, data: [], target: []};
    expect(text.props.getTextAnchor({position: [0, 0]}, info)).toBe('end');
    expect(text.props.getAlignmentBaseline({position: [0, 0]}, info)).toBe('center');
  });
});

describe('sprite plumbing', () => {
  const style = {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [
      {
        id: 'places',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'place',
        layout: {'icon-image': 'circle-11'}
      }
    ]
  } as any;

  function render(spriteAtlases: SpriteAtlas[] | null) {
    const vectorLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 7,
      styleDefinition: style,
      spriteAtlases
    }).find(layer => layer.id === 'test-tiles');
    return vectorLayer;
  }

  test('the globe helper forwards the sprites', () => {
    const vectorLayer: any = getGlobeBaseLayers({
      idPrefix: 'globe',
      zoom: 6,
      styleDefinition: style,
      spriteAtlases: [DEFAULT_ATLAS],
      globe: {config: {atmosphere: false, basemap: true, labels: true}}
    } as any).find((layer: any) => layer.id === 'globe-tiles');
    const sublayers = vectorLayer.props
      .renderSubLayers({
        id: 'globe-tiles-tile',
        data: [feature({})],
        tile: {index: {x: 0, y: 0, z: 6}}
      })
      .filter(Boolean);
    const symbolLayer = sublayers.find(
      (sublayer: any) => sublayer.props.spriteAtlases !== undefined
    );
    expect(symbolLayer?.props.spriteAtlases).toEqual([DEFAULT_ATLAS]);
  });

  test('symbol sublayers receive the sprites', () => {
    const [labels] = render([DEFAULT_ATLAS]).props.renderSubLayers({
      id: 'test-tiles-tile',
      data: [feature({})],
      tile: {index: {x: 0, y: 0, z: 7}}
    });
    expect(labels.props.spriteAtlases).toEqual([DEFAULT_ATLAS]);
  });

  test('tiles regenerate when the sprites finish loading', () => {
    expect(render(null).props.updateTriggers.renderSubLayers).not.toEqual(
      render([DEFAULT_ATLAS]).props.updateTriggers.renderSubLayers
    );
  });
});

describe('icon blocks on lines', () => {
  const tile = (x: number, scale: number) => ({
    index: {x, y: 0, z: 1},
    tileZoom: 1,
    tile: {x},
    features: [
      {
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.1, 0.2],
            [0.9, 0.8]
          ]
        },
        properties: {scale}
      }
    ]
  });

  function render(
    tiles: ReturnType<typeof tile>[],
    zoom = 1,
    rotate = 0,
    placement = 'line-center',
    id = 'arrows'
  ) {
    const layer = new MVTLabelLayer({
      id,
      tiles,
      zoom,
      config: {labels: true},
      spriteAtlases: [DEFAULT_ATLAS],
      styleLayer: {
        layout: {
          'symbol-placement': placement,
          'icon-image': 'circle-11',
          'icon-size': ['get', 'scale'],
          'icon-offset': [1, 2],
          'icon-rotate': rotate
        }
      }
    } as any);
    Object.assign(layer, {
      state: {},
      context: {viewport: {}},
      internalState: {subLayers: []},
      setState: (partial: object) => Object.assign(layer.state, partial)
    });
    const build = vi.spyOn(layer, 'getLabelData');
    const size = vi.spyOn(layer, 'getIconSize');
    layer.updateTileRows(tiles, false);
    const layers = layer.renderLayers();
    expect(layers).toHaveLength(1);
    return {build, size, layer, props: layers[0].props};
  }

  test('reuses columns in draw order and restores the current picking owner', () => {
    const a = tile(0, 1);
    const b = tile(1, 2);
    const first = render([a, b]);
    expect(first.build).toHaveBeenCalledTimes(2);
    const again = render([b, a]);
    expect(again.build).not.toHaveBeenCalled();
    expect(again.size).not.toHaveBeenCalled();
    const {data} = again.props;
    expect(Array.from(data.attributes.getSize.value)).toEqual([17, 34]);
    expect(data[0].__source.parent).toBe(again.layer);
    expect(data[0].__source.object).toBe(a.features[0]);
    expect(data[0].__tile).toBe(a.tile);
    expect(data.attributes.getPlacementSlot).toBeUndefined();
    for (const [index, row] of data.entries()) {
      expect(data.attributes.getAngle.value[index]).toBeCloseTo(again.props.getAngle(row));
      const offset = again.props.getPixelOffset(row, {index});
      expect(data.attributes.getPixelOffset.value[2 * index]).toBeCloseTo(offset[0]);
      expect(data.attributes.getPixelOffset.value[2 * index + 1]).toBeCloseTo(offset[1]);
    }
  });

  test('reuses repeated arrows after an overzoom crossing', () => {
    const a = tile(0, 1);
    const first = render([a], 3, 0, 'line');
    expect(first.props.data.length).toBeGreaterThan(1);
    render([a], 4, 0, 'line');
    const again = render([a], 3, 0, 'line');
    expect(again.build).not.toHaveBeenCalled();
    expect(again.size).not.toHaveBeenCalled();
    expect(again.props.data.attributes).toEqual(first.props.data.attributes);
    expect(again.props.data.map((row: any) => row.position)).toEqual(
      first.props.data.map((row: any) => row.position)
    );
  });

  test('limits styles per feature array and refreshes a style on a cache hit', () => {
    const a = tile(0, 1);
    const draw = (index: number) => render([a], 1, 0, 'line-center', `style-${index}`);
    for (let i = 0; i < 16; i++) draw(i);
    expect(draw(0).build).not.toHaveBeenCalled();
    draw(16);
    expect(draw(0).build).not.toHaveBeenCalled();
    const rebuilt = draw(1);
    expect(rebuilt.build).toHaveBeenCalledOnce();
    expect(rebuilt.props.data[0].__source.parent).toBe(rebuilt.layer);
    expect(rebuilt.props.data[0].__tile).toBe(a.tile);
    for (let i = 17; i < 50; i++) draw(i);
    expect(draw(1).build).toHaveBeenCalledOnce();
    expect(draw(49).build).not.toHaveBeenCalled();
  });

  test('evicts the least recently used zoom independently for each style', () => {
    const a = tile(0, 1);
    for (const zoom of [1, 2, 3, 4]) {
      expect(render([a], zoom).build).toHaveBeenCalledOnce();
    }
    expect(render([a], 1).build).not.toHaveBeenCalled();
    expect(render([a], 5).build).toHaveBeenCalledOnce();
    for (const zoom of [1, 2, 3, 4]) {
      render([a], zoom, 0, 'line-center', 'other');
    }
    expect(render([a], 1).build).not.toHaveBeenCalled();
    expect(render([a], 2).build).toHaveBeenCalledOnce();
  });

  test('keeps point picking and halo text while reusing icon columns', () => {
    const features = [1, 2].map(scale => ({
      geometry: {type: 'Point', coordinates: [0.5, 0.5]},
      properties: {scale, name: String(scale)}
    }));
    function draw(size: number | string[], clip = false) {
      const tiles = [{index: {x: 0, y: 0, z: 1}, features}];
      const layer = new MVTLabelLayer({
        id: 'poi_r7',
        tiles,
        zoom: 16,
        config: {labels: true},
        spriteAtlases: [DEFAULT_ATLAS],
        styleLayer: {
          layout: {
            'icon-image': 'circle-11',
            'text-field': ['get', 'name'],
            'text-size': size,
            'icon-size': ['get','scale'],
            'text-anchor': 'top',
            'text-offset': [0, 0.6]
          },
          paint: {'text-halo-color': '#ffffff', 'text-halo-width': 1, 'text-halo-blur': 0.5}
        }
      } as any);
      Object.assign(layer, {
        state: {},
        context: {viewport: {}},
        internalState: {subLayers: []},
        setState: (partial: object) => Object.assign(layer.state, partial)
      });
      const build = vi.spyOn(layer, 'getLabelData');
      const iconSize = vi.spyOn(layer, 'getIconSize');
      layer.updateTileRows(tiles as any, false);
      if (clip) layer.state.labelData = layer.state.labelData!.slice(0, 1);
      layer.state.halos = layer.getLabelHalos(layer.getRows());
      const [icons, text] = layer.renderLayers();
      return {icons, text, build, iconSize};
    }
    draw(12);
    const {icons, text, build, iconSize} = draw(12);
    expect(build).not.toHaveBeenCalled();
    expect(iconSize).not.toHaveBeenCalled();
    expect(icons.props.data[0]).toBe(text.props.data[0]);
    expect(text.props.data[0].__source.object).toBe(features[1]);
    expect(text.props.background).toBe(true);
    expect(text.props.outlineWidth).toBeGreaterThan(0);
    expect(text.props.getSize).toBe(12);
    expect(text.props.getPixelOffset[1]).toBeCloseTo(7.2);
    const clipped = draw(12, true);
    expect(clipped.iconSize).not.toHaveBeenCalled();
    expect(clipped.icons.props.data).toHaveLength(1);
    expect(clipped.icons.props.data[0].__source.object).toBe(features[0]);
    expect(Array.from(clipped.icons.props.data.attributes.getSize.value)).toEqual([17]);
    expect(Array.from(draw(12).icons.props.data.attributes.getSize.value)).toEqual([34,17]);
    const variable = draw(['get', 'scale']).text.props;
    expect(variable.getSize(variable.data[0], {index: 0})).toBe(2);
    expect(variable.getSize(variable.data[1], {index: 1})).toBe(1);
  });

  test('checks zoom, rotation and feature identity before reuse', () => {
    const a = tile(0, 1);
    render([a]);
    expect(render([a], 2).build).toHaveBeenCalledOnce();
    expect(render([a]).build).not.toHaveBeenCalled();
    const rotated = render([a], 1, 30);
    expect(rotated.size).toHaveBeenCalledOnce();
    expect(rotated.props.data.attributes.getAngle.value[0]).toBeCloseTo(
      rotated.props.getAngle(rotated.props.data[0])
    );
    expect(render([tile(0, 2)]).build).toHaveBeenCalledOnce();
  });
});
