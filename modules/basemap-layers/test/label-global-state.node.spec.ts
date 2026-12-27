// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {createGlobalStateCache, getStyleWithGlobalState} from '../src/global-state.ts';

// A label layer reads `["global-state", ...]` from the state bound to its style layer. The
// expression stays the same while the state changes, so the text, the anchors and the halos are
// made again when the state that they read changes, as MapLibre GL JS's `setGlobalStateProperty`
// lays out the labels again.

const STYLE: any = {
  version: 8,
  state: {lang: {default: 'en'}, halo: {default: 1}},
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {
      id: 'place',
      type: 'symbol',
      source: 'tiles',
      'source-layer': 'place',
      layout: {
        'text-field': [
          'coalesce',
          ['get', ['concat', 'name:', ['global-state', 'lang']]],
          ['get', 'name']
        ]
      },
      paint: {
        'text-halo-color': '#ffffff',
        'text-halo-width': ['case', ['has', 'name'], ['global-state', 'halo'], 0]
      }
    }
  ]
};

const FEATURE = {
  geometry: {type: 'Point', coordinates: [0.5, 0.5]},
  properties: {name: 'Wien', 'name:en': 'Vienna', 'name:de': 'Wien (de)'}
};

const TILE = {index: {x: 0, y: 0, z: 1}, features: [FEATURE], tile: {id: '0-0-1'}};

/** Runs `updateState` outside deck.gl, carrying state over as deck.gl does between updates. */
function update(styleLayer: unknown, state: Record<string, any>): MVTLabelLayer {
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    zoom: 10,
    styleLayer,
    tiles: [TILE]
  } as any);
  (layer as any).context = {viewport: {}};
  (layer as any).state = state;
  (layer as any).setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {}} as any);
  return layer;
}

describe('a label layer that reads the global state', () => {
  test('lays out the text again in the new language', () => {
    const cache = createGlobalStateCache();
    const state: Record<string, any> = {};
    const en = update(getStyleWithGlobalState(STYLE, null, cache).layers[0], state);
    const row = state.labelData[0].__source.object;
    expect(en.getLabel(row)).toBe('Vienna');
    const enTriggers = en.getLabelUpdateTriggers();

    const de = update(getStyleWithGlobalState(STYLE, {lang: 'de'}, cache).layers[0], state);
    expect(de.getLabel(state.labelData[0].__source.object)).toBe('Wien (de)');
    expect(de.getLabelUpdateTriggers().getText).not.toBe(enTriggers.getText);
  });

  test('changes the trigger of the halos, and keeps the triggers of an unchanged state', () => {
    const cache = createGlobalStateCache();
    const state: Record<string, any> = {};
    update(getStyleWithGlobalState(STYLE, null, cache).layers[0], state);
    const halos = state.halos;
    const same = update(getStyleWithGlobalState(STYLE, {halo: 1}, cache).layers[0], state);
    expect(state.halos).toBe(halos);
    const triggers = same.getLabelUpdateTriggers();
    const wider = update(getStyleWithGlobalState(STYLE, {halo: 3}, cache).layers[0], state);
    expect(state.halos).not.toBe(halos);
    expect(wider.getLabelUpdateTriggers()).not.toEqual(triggers);
  });
});
