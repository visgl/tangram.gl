// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, OrthographicView} from '@deck.gl/core';
import {TextLayer} from '@deck.gl/layers';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, describe, expect, test} from 'vitest';
import {
  LabelCharactersLayer,
  LabelTextLayer,
  LINE_GLYPH_ATTRIBUTE_STATS
} from '../src/label-text-layer';
import {encodeFontCharacter} from '../src/font-characters';
import {GLYPH_FONT_SETTINGS, getGlyphFontRenderer} from '../src/glyph-font-renderer';
import {GlyphStore} from '../src/glyph-store';
import {getLabelFontRenderer} from '../src/label-font-renderer';
import {LabelPlacement, LabelPlacementExtension} from '../src/label-placement';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const deviceProps = {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]};

const WIDTH = 320;
const HEIGHT = 64;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/**
 * Renders `layer` and returns the RGBA pixels of the frame. With `next`, renders `layer`, then
 * replaces it with `next` and returns the pixels of `next`.
 */
function renderPixels(layer: any, next?: any): Promise<Uint8ClampedArray> {
  let pending = next;
  parent = document.createElement('div');
  document.body.append(parent);
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Timed out rendering')), 30_000);
    deck = new Deck({
      parent,
      width: WIDTH,
      height: HEIGHT,
      useDevicePixels: false,
      deviceProps,
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new OrthographicView({id: 'text-test'}),
      initialViewState: {target: [0, 0, 0], zoom: 0},
      layers: [layer],
      onAfterRender: () => {
        const layers = (deck as any)?.layerManager?.getLayers() || [];
        if (!layers.length || layers.some((l: any) => !l.isLoaded)) {
          return;
        }
        if (pending) {
          deck!.setProps({layers: [pending]});
          pending = null;
          return;
        }
        const copy = document.createElement('canvas');
        copy.width = WIDTH;
        copy.height = HEIGHT;
        const context = copy.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        window.clearTimeout(timeout);
        resolve(context.getImageData(0, 0, WIDTH, HEIGHT).data);
      },
      onError: error => {
        window.clearTimeout(timeout);
        reject(error);
      }
    });
  });
}

const PROPS = {
  data: [{position: [0, 0], text: 'Montrouge Sy'}],
  getPosition: (d: any) => d.position,
  getText: (d: any) => d.text,
  // Large enough that the atlas is sampled from its own two levels only: `LabelTextLayer` keeps no
  // smaller ones (see `LABEL_ATLAS_MIP_LEVELS`), `TextLayer` the full chain.
  getSize: 40,
  characterSet: 'auto',
  fontSettings: {sdf: true, fontSize: 64, buffer: 18, radius: 24, cutoff: 0.24, smoothing: 0.1},
  outlineWidth: 2,
  outlineColor: [255, 255, 255, 255],
  background: true,
  getBackgroundColor: [0, 0, 0, 0]
};

/**
 * `TextLayer` with `LabelTextLayer`'s glyph layer, which antialiases edges as MapLibre GL JS: what
 * `LabelTextLayer` draws, but for its letter spacing, justification and shared font atlas texture.
 */
function referenceTextLayer(props: typeof PROPS): any {
  return new TextLayer({
    id: 'text',
    ...props,
    // Use the same packing order so that the pixel comparison includes identical mip samples.
    characterSet: Array.from(props.data.map(row => row.text).join('')).sort(),
    // The glyphs of `LabelTextLayer`'s atlas keep their overhang: a default atlas would place them apart.
    _getFontRenderer: getLabelFontRenderer,
    _subLayerProps: {
      characters: {type: LabelCharactersLayer, sdfRadius: (props as any).fontSettings.radius}
    }
  } as any);
}

describe('LabelTextLayer in the browser', () => {
  test('draws exactly what TextLayer draws with its glyph layer', async () => {
    const expected = await renderPixels(referenceTextLayer(PROPS));
    deck?.finalize();
    parent?.remove();
    const actual = await renderPixels(new LabelTextLayer({id: 'text', ...PROPS} as any));
    expect(actual.some(value => value > 0)).toBe(true);
    expect([...actual]).toEqual([...expected]);
  });

  test('draws the glyphs of an atlas that grows with new characters', async () => {
    // Font settings of their own, so that no other test has cached an atlas with these characters.
    const props = {...PROPS, fontSettings: {...PROPS.fontSettings, fontSize: 60}};
    const text = 'Qj Wz';
    const actual = await renderPixels(
      new LabelTextLayer({id: 'text', ...props, data: [{position: [0, 0], text: 'Qj'}]} as any),
      new LabelTextLayer({id: 'text', ...props, data: [{position: [0, 0], text}]} as any)
    );
    deck?.finalize();
    parent?.remove();
    const expected = await renderPixels(
      referenceTextLayer({...props, data: [{position: [0, 0], text}]})
    );
    expect(actual.some(value => value > 0)).toBe(true);
    expect([...actual]).toEqual([...expected]);
  });

  test('draws no glyph of a label that getLineGlyphs hides, and all of one it draws straight', async () => {
    const withMode = (mode: number) => ({
      ...PROPS,
      getLineGlyphs: (d: any) => {
        const glyphs = new Float32Array(Array.from(d.text as string).length * 4);
        for (let i = 3; i < glyphs.length; i += 4) {
          glyphs[i] = mode;
        }
        return glyphs;
      },
      getLineGlyphKey: () => String(mode)
    });
    const hidden = await renderPixels(new LabelTextLayer({id: 'text', ...withMode(-1)} as any));
    deck?.finalize();
    parent?.remove();
    const straight = await renderPixels(new LabelTextLayer({id: 'text', ...withMode(0)} as any));
    expect(straight.some(value => value > 0)).toBe(true);
    expect(hidden.some(value => value > 0)).toBe(false);
  });

  test('two views at different zooms keep their own glyphs, placed and uploaded once', async () => {
    // A main view and a smaller-scale view beside it, as a minimap. The glyphs are drawn at the
    // main view's zoom and hidden at the other's.
    const placed: string[] = [];
    const layer = new LabelTextLayer({
      id: 'text',
      ...PROPS,
      getLineGlyphs: (d: any, viewport: any) => {
        placed.push(viewport.id);
        const glyphs = new Float32Array(Array.from(d.text as string).length * 4);
        for (let i = 3; i < glyphs.length; i += 4) {
          glyphs[i] = viewport.zoom === 0 ? 0 : -1;
        }
        return glyphs;
      },
      getLineGlyphKey: (viewport: any) => String(viewport.zoom)
    } as any);
    parent = document.createElement('div');
    document.body.append(parent);
    // Pixels with ink in each view, read as a frame is drawn.
    const readInk = (): [number, number] => {
      const copy = document.createElement('canvas');
      copy.width = WIDTH * 2;
      copy.height = HEIGHT;
      const context = copy.getContext('2d')!;
      context.drawImage(deck!.getCanvas()!, 0, 0);
      return [0, WIDTH].map(x0 => {
        const {data} = context.getImageData(x0, 0, WIDTH, HEIGHT);
        let count = 0;
        for (let i = 3; i < data.length; i += 4) {
          count += data[i] > 128 ? 1 : 0;
        }
        return count;
      }) as [number, number];
    };
    const drawn = () =>
      new Promise<[number, number]>(resolve => {
        deck!.setProps({onAfterRender: () => resolve(readInk())});
        deck!.redraw('two views');
      });
    const first = await new Promise<[number, number]>((resolve, reject) => {
      deck = new Deck({
        parent: parent!,
        width: WIDTH * 2,
        height: HEIGHT,
        useDevicePixels: false,
        deviceProps,
        onDeviceInitialized: device => expect(device.type).toBe(deviceType),
        views: [
          new OrthographicView({id: 'main', x: 0, width: WIDTH}),
          new OrthographicView({id: 'mini', x: WIDTH, width: WIDTH})
        ],
        viewState: {
          main: {target: [0, 0, 0], zoom: 0},
          mini: {target: [0, 0, 0], zoom: -1}
        },
        layers: [layer],
        onAfterRender: () => {
          const layers = (deck as any)?.layerManager?.getLayers() || [];
          if (layers.length && layers.every((l: any) => l.isLoaded)) {
            resolve(readInk());
          }
        },
        onError: reject
      });
    });
    // Each view draws its own glyphs from the first frame: the main view's label, none in the other.
    expect(first[0]).toBeGreaterThan(20);
    expect(first[1]).toBe(0);
    await drawn();
    // Steady frames: neither view's glyphs are placed or uploaded again.
    placed.length = 0;
    const refreshes = LINE_GLYPH_ATTRIBUTE_STATS.refreshes;
    let ink: [number, number] = [0, 0];
    for (let frame = 0; frame < 4; frame++) {
      ink = await drawn();
    }
    expect(placed).toEqual([]);
    expect(LINE_GLYPH_ATTRIBUTE_STATS.refreshes).toBe(refreshes);
    expect(ink[0]).toBeGreaterThan(20);
    expect(ink[1]).toBe(0);

    // The other view zooms in to the main view's zoom: its glyphs are placed again, and drawn.
    const multiViewDeck = deck as Deck<OrthographicView[]>;
    multiViewDeck.setProps({viewState: {
        main: {target: [0, 0, 0], zoom: 0},
        mini: {target: [0, 0, 0], zoom: 0}
    }});
    ink = await drawn();
    expect(ink[0]).toBeGreaterThan(20);
    expect(ink[1]).toBeGreaterThan(20);

    // New rows, with the same text, whose glyphs are drawn straight (mode 0) or hidden (mode -1) at
    // every zoom. Deck updates layers in its animation frame, which `redraw` skips: the frame it
    // draws next is awaited instead.
    const updateRows = (mode: number) => {
      const updated = new Promise<[number, number]>(resolve => {
        deck!.setProps({onAfterRender: () => resolve(readInk())});
      });
      deck!.setProps({
        layers: [
          new LabelTextLayer({
            id: 'text',
            ...PROPS,
            data: [{position: [0, 0], text: PROPS.data[0].text}],
            getLineGlyphs: (d: any) => {
              const glyphs = new Float32Array(Array.from(d.text as string).length * 4);
              for (let i = 3; i < glyphs.length; i += 4) {
                glyphs[i] = mode;
              }
              return glyphs;
            },
            getLineGlyphKey: (viewport: any) => String(viewport.zoom)
          } as any)
        ]
      });
      return updated;
    };
    // The glyph attribute holds the view the layer was updated in, the other its own buffer: drawn
    // rows first, so that each view holds glyphs of the old rows when they are hidden. Neither view
    // draws them, from the frame that updates the layer.
    ink = await updateRows(0);
    expect(ink[0]).toBeGreaterThan(20);
    expect(ink[1]).toBeGreaterThan(20);
    ink = await updateRows(-1);
    expect(ink).toEqual([0, 0]);
  });

  test('at a new zoom step, places again only the glyphs of the labels the placement shows', async () => {
    // Two labels along lines: the placement shows the first and hides the second.
    const placed: string[] = [];
    const visibility = {values: new Uint8Array(8), placements: 1};
    visibility.values[0] = 255;
    const labelPlacement = {getVisibility: () => visibility};
    const layer = new LabelTextLayer({
      id: 'text',
      ...PROPS,
      data: [
        {position: [0, 0], text: 'Shown', slot: 0},
        {position: [0, 20], text: 'Hidden', slot: 1}
      ],
      getPlacementSlot: (d: any) => d.slot,
      getLineGlyphs: (d: any) => {
        placed.push(d.text);
        return new Float32Array(Array.from(d.text as string).length * 4);
      },
      getLineGlyphKey: (viewport: any) => String(viewport.zoom),
      _subLayerProps: {characters: {labelPlacement}}
    } as any);
    parent = document.createElement('div');
    document.body.append(parent);
    await new Promise<void>((resolve, reject) => {
      deck = new Deck({
        parent: parent!,
        width: WIDTH,
        height: HEIGHT,
        useDevicePixels: false,
        deviceProps,
        onDeviceInitialized: device => expect(device.type).toBe(deviceType),
        views: new OrthographicView({id: 'text-test'}),
        viewState: {target: [0, 0, 0], zoom: 0},
        layers: [layer],
        onAfterRender: () => {
          const layers = (deck as any)?.layerManager?.getLayers() || [];
          if (layers.length && layers.every((l: any) => l.isLoaded)) {
            resolve();
          }
        },
        onError: reject
      });
    });
    const drawn = (props: Record<string, unknown> = {}) =>
      new Promise<void>(resolve => {
        deck!.setProps({...props, onAfterRender: () => resolve()});
        deck!.redraw('line glyphs');
      });
    // The rows' first glyphs are placed for every row, shown or not.
    expect(placed).toContain('Hidden');

    // Another zoom step: the shown label's glyphs alone are placed again.
    placed.length = 0;
    await drawn({viewState: {target: [0, 0, 0], zoom: 0.5}});
    expect(placed).toEqual(['Shown']);

    // The same step, no new placement: nothing is placed again.
    placed.length = 0;
    await drawn();
    expect(placed).toEqual([]);

    // A new placement shows the second label: its glyphs alone are placed, at the step it is drawn
    // at. The first label's glyphs were placed at this step already.
    visibility.values[4] = 255;
    visibility.placements = 2;
    placed.length = 0;
    await drawn();
    expect(placed).toEqual(['Hidden']);

    // Another placement that shows no label hidden at this step: nothing is placed again.
    visibility.placements = 3;
    placed.length = 0;
    await drawn();
    expect(placed).toEqual([]);
  });

  test('places the glyphs of a label at the depth of the copy of the world that shows it', async () => {
    // The first label shows in the view's own copy, the second in the copy to the east.
    const placed: string[] = [];
    const visibility = {
      values: new Uint8Array([255, 0, 0, 0, 255, 0, 1, 0]),
      placements: 1,
      viewports: [{copy: 'west'}, {copy: 'east'}]
    };
    let isPitched = false;
    const getCopy = (viewport: any) => viewport.copy ?? 'west';
    const layer = new LabelTextLayer({
      id: 'text',
      ...PROPS,
      data: [
        {position: [0, 0], text: 'First', slot: 0},
        {position: [0, 20], text: 'Second', slot: 1}
      ],
      getPlacementSlot: (d: any) => d.slot,
      getLineGlyphs: (d: any, viewport: any) => {
        placed.push(`${d.text} ${getCopy(viewport)}`);
        return new Float32Array(Array.from(d.text as string).length * 4);
      },
      getLineGlyphKey: (viewport: any) => (isPitched ? getCopy(viewport) : 'flat'),
      _subLayerProps: {characters: {labelPlacement: {getVisibility: () => visibility}}}
    } as any);
    parent = document.createElement('div');
    document.body.append(parent);
    await new Promise<void>((resolve, reject) => {
      deck = new Deck({
        parent: parent!,
        width: WIDTH,
        height: HEIGHT,
        useDevicePixels: false,
        deviceProps,
        onDeviceInitialized: device => expect(device.type).toBe(deviceType),
        views: new OrthographicView({id: 'text-test'}),
        viewState: {target: [0, 0, 0], zoom: 0},
        layers: [layer],
        onAfterRender: () => {
          const layers = (deck as any)?.layerManager?.getLayers() || [];
          if (layers.length && layers.every((l: any) => l.isLoaded)) {
            resolve();
          }
        },
        onError: reject
      });
    });
    const draw = () => {
      placed.length = 0;
      return new Promise<string[]>(resolve => {
        deck!.setProps({onAfterRender: () => resolve([...placed])});
        deck!.redraw('line glyphs');
      });
    };
    // The copies have the same depths on a map without pitch, so the glyphs are the same.
    expect(await draw()).toEqual([]);

    isPitched = true;
    expect(await draw()).toEqual(['First west', 'Second east']);
    expect(await draw()).toEqual([]);

    // The next placement shows the first label in the other copy.
    visibility.values[2] = 1;
    visibility.placements = 2;
    expect(await draw()).toEqual(['First east', 'Second east']);
    expect(await draw()).toEqual([]);
  });

  test('with a real placement, places the glyphs of a newly shown label in the frame that shows it', async () => {
    // A placement layer with two symbols. The second one's box overlaps the first one's, so it is
    // hidden, until it moves clear of it. The log records, in order, each placement and each row
    // whose glyphs are placed along its line, with the zoom it is placed at.
    const log: string[] = [];
    let zoom = 0;
    let secondClear = false;
    let revision = 0;
    const placement = new LabelPlacement();
    placement.interval = 0;
    const placementLayer = {
      getPlacementOrder: () => 0,
      getPlacementRevision: () => revision,
      getPlacementSlotRevision: () => 0,
      getPlacementSlotCount: () => 2,
      isDrawnIn: () => true,
      getPlacementSymbols: (_viewport: unknown, base: number, out: any[]) => {
        log.push('place');
        out.push({slot: base, text: {box: [150, 140, 200, 150]}, icon: null});
        const x = secondClear ? 300 : 160;
        out.push({slot: base + 1, text: {box: [x, 140, x + 50, 150]}, icon: null});
        return {
          textOverlap: 'never',
          iconOverlap: 'never',
          textIgnorePlacement: false,
          iconIgnorePlacement: false,
          textOptional: false,
          iconOptional: false,
          hasTextData: true,
          hasIconData: false
        };
      },
      setNeedsRedraw: () => {}
    };
    const base = placement.register(placementLayer as any);
    const layer = new LabelTextLayer({
      id: 'text',
      ...PROPS,
      data: [
        {position: [0, 0], text: 'Shown', slot: base},
        {position: [0, 20], text: 'Hidden', slot: base + 1}
      ],
      extensions: [new LabelPlacementExtension()],
      labelPlacement: placement,
      placementPart: 0,
      getPlacementSlot: (d: any) => d.slot,
      getLineGlyphs: (d: any) => {
        log.push(`${d.text}@${zoom}`);
        return new Float32Array(Array.from(d.text as string).length * 4);
      },
      getLineGlyphKey: (viewport: any) => String(viewport.zoom)
    } as any);
    parent = document.createElement('div');
    document.body.append(parent);
    await new Promise<void>((resolve, reject) => {
      deck = new Deck({
        parent: parent!,
        width: WIDTH,
        height: HEIGHT,
        useDevicePixels: false,
        deviceProps,
        onDeviceInitialized: device => expect(device.type).toBe(deviceType),
        views: new OrthographicView({id: 'text-test'}),
        viewState: {target: [0, 0, 0], zoom},
        layers: [layer],
        onAfterRender: () => {
          const layers = (deck as any)?.layerManager?.getLayers() || [];
          if (layers.length && layers.every((l: any) => l.isLoaded)) {
            resolve();
          }
        },
        onError: reject
      });
    });
    // A frame of deck's own animation loop: the placement takes the timeline's time as its frame.
    const nextFrame = (viewState: Record<string, unknown>) =>
      new Promise<void>(resolve => {
        deck!.setProps({viewState, onAfterRender: () => resolve()});
      });
    const viewport = () => (deck as any).viewManager.getViewports()[0];
    const shown = (slot: number) => placement.getVisibility(viewport())!.values[slot * 4] === 255;
    expect(shown(base)).toBe(true);
    expect(shown(base + 1)).toBe(false);

    // Another zoom step: the placement still hides the second label, and its glyphs stay.
    zoom = 0.5;
    log.length = 0;
    await nextFrame({target: [0, 0, 0], zoom});
    expect(log).toEqual(['place', 'Shown@0.5']);

    // In one frame, the view moves to another zoom step and the second label moves clear. The
    // placement runs first and shows it, then its glyphs are placed at that step before it is drawn.
    zoom = 1;
    secondClear = true;
    revision++;
    log.length = 0;
    await nextFrame({target: [0, 0, 0], zoom});
    expect(shown(base + 1)).toBe(true);
    expect(log).toEqual(['place', 'Shown@1', 'Hidden@1']);
    placement.destroy();
  });

  test('a label whose glyphs are placed along a line is picked by its glyphs, not its box', async () => {
    // The glyphs right of the anchor, 8 pixels apart, off the left half of the straight label's box.
    const props = {
      ...PROPS,
      pickable: true,
      // Only straight text uses this offset. The glyph positions already include their offsets.
      getPixelOffset: [0, HEIGHT * 2],
      getLineGlyphs: (d: any) => {
        const count = Array.from(d.text as string).length;
        const glyphs = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
          glyphs.set([50 + i * 8, 0, 0, 1], i * 4);
        }
        return glyphs;
      },
      getLineGlyphKey: () => 'right'
    };
    const pixels = await renderPixels(new LabelTextLayer({id: 'text', ...props} as any));
    // Ink right of the middle; the left half of the straight label's box is empty.
    let inkRight = 0;
    let inkX = -1;
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = WIDTH / 2 + 20; x < WIDTH; x++) {
        if (pixels[(y * WIDTH + x) * 4 + 3] > 128) {
          inkRight++;
          if (y === HEIGHT / 2) {
            inkX = x;
          }
        }
      }
    }
    expect(inkRight).toBeGreaterThan(20);
    const pick = async (x: number) =>
      (await deck!.pickObjectAsync({x, y: HEIGHT / 2, radius: 0}))?.object ?? null;
    expect(await pick(WIDTH / 2 - 30)).toBe(null);
    expect(inkX).toBeGreaterThan(WIDTH / 2);
    expect(await pick(inkX)).toBe(props.data[0]);
  });
});

test('packs the same glyphs at the same positions after opposite tile orders', async () => {
  async function grow(first: string, family: string) {
    const layer = (text: string) => new LabelTextLayer({
      ...PROPS, id: 'order', fontFamily: family, data: [{position: [0, 0], text}]
    } as any);
    const final = layer('Z1A0');
    const pixels = await renderPixels(layer(first), final);
    const mapping = final.state.fontAtlasManager.mapping;
    deck?.finalize();
    parent?.remove();
    return {mapping, pixels};
  }
  const left = await grow('Z1', 'sans-serif, order-left');
  const right = await grow('A0', 'sans-serif, order-right');
  expect(Object.keys(left.mapping!)).toHaveLength(4);
  expect(left.mapping).toEqual(right.mapping);
  expect(left.pixels.some(value => value > 0)).toBe(true);
  expect(left.pixels).toEqual(right.pixels);
});

test('keeps each glyph of a glyph range in its own cell, whatever its bearing', async () => {
  /** Solid glyphs of 8 pixels, with their values and bearings. */
  const glyphs: Record<string, [value: number, left: number]> = {
    A: [200, 0],
    B: [100, -12],
    C: [200, 12],
    D: [100, 0]
  };
  const store = new GlyphStore({url: 'https://glyphs.example/{fontstack}/{range}.pbf'});
  store.getGlyph = (_, id) => {
    const [value, left] = glyphs[String.fromCodePoint(id)];
    const bitmap = new Uint8Array(14 * 14).fill(value);
    return {id, bitmap, width: 8, height: 8, left, top: -8, advance: 10};
  };
  const layer = new LabelTextLayer({
    ...PROPS,
    id: 'cells',
    fontFamily: 'cells',
    fontSettings: GLYPH_FONT_SETTINGS,
    _getFontRenderer: () => getGlyphFontRenderer(store, 'Regular'),
    data: [{position: [0, 0], text: 'ABCD'}]
  } as any);
  await renderPixels(layer);
  const {atlas} = layer.state.fontAtlasManager as any;
  const context = atlas.data.getContext('2d');
  for (const [character, [value, left]] of Object.entries(glyphs)) {
    const {x, y, width, height, anchorX} = atlas.mapping[character];
    const {data} = context.getImageData(x, y, width, height);
    expect(new Set(data.filter((_: number, i: number) => i % 4 === 3))).toEqual(new Set([value]));
    // The border of 3 pixels starts left of the bearing.
    expect(anchorX - width / 2).toBe(left - 3);
  }
});

test('keeps the distance field of each cluster in its own cell, in a CSS font', async () => {
  const [fontFamily, {fontSize, buffer}] = ['css-cells, sans-serif', PROPS.fontSettings];
  // Wide spaces that join the text after them, which is wider than the largest cell of a cluster.
  // In the atlas, a cluster that starts at its origin follows each of them.
  const texts = ['H', 'E', 'W'].map(letter => `\u2003\u2003\u200d${letter.repeat(6)}`);
  const clusters = texts.flatMap((text, i) =>
    [text, `${'HEW'[i]}\u0301`].map(cluster => encodeFontCharacter(null, '', cluster))
  );
  let renderer: ReturnType<typeof getLabelFontRenderer>;
  const layer = new LabelTextLayer({
    ...PROPS,
    id: 'css-cells',
    fontFamily,
    _getFontRenderer: (settings: any) => (renderer = getLabelFontRenderer(settings)),
    data: [{position: [0, 0], text: ['H', 'E', 'W', ...clusters].join('')}]
  } as any);
  await renderPixels(layer);
  const {atlas} = layer.state.fontAtlasManager as any;
  const context = atlas.data.getContext('2d');
  const getSum = ({data}: ImageData) =>
    data.reduce((sum, value, i) => (i % 4 === 3 ? sum + value : sum), 0);
  for (const character of ['H', 'E', 'W', ...clusters]) {
    const {x, y, width, height} = atlas.mapping[character];
    const cell = context.getImageData(x, y, width, height);
    expect(getSum(cell)).toBe(getSum(renderer!.draw!(character).data as ImageData));
  }
  // The layer draws the cells at the bearings.
  const canvas = document.createElement('canvas').getContext('2d')!;
  canvas.font = `400 ${fontSize}px ${fontFamily}`;
  texts.forEach((text, i) => {
    const {anchorX, width} = atlas.mapping[clusters[2 * i]];
    const bearing = -canvas.measureText(text).actualBoundingBoxLeft;
    expect(bearing).toBeGreaterThan(fontSize / 2);
    expect(Math.abs(anchorX - width / 2 + buffer - bearing)).toBeLessThan(3);
  });
});
