{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

import LayerLiveExample from '@site/src/components/docs/layer-live-example';

# BasemapLayer

<LayerLiveExample highlight="basemap-layer" />

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

`@tangram.gl/basemap-layers` exports a runtime API for loading a MapLibre or Mapbox style document and generating deck.gl sublayers from it.

Recommended example:

- [BasemapLayer MapView](/examples/basemap-layers/map-view) for validating the standard 2D `MapView` render path

## Installation

The package has eight peer dependencies. Install them with it:

```sh
yarn add @tangram.gl/basemap-layers@10.0.0-beta.3 \
  @deck.gl/core@10.0.0 @deck.gl/layers@10.0.0 \
  @deck.gl/geo-layers@10.0.0 @deck.gl/extensions@10.0.0 \
  @deck.gl/mesh-layers@10.0.0 \
  @luma.gl/core@10.0.7 @luma.gl/engine@10.0.7 \
  @loaders.gl/core@5.0.11
```

## Main Export

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

```ts
import {BasemapLayer} from '@tangram.gl/basemap-layers';
```

`BasemapLayer` is a `CompositeLayer` that:

- accepts a style URL or parsed style object
- resolves TileJSON-backed sources, and fetches the data of GeoJSON sources given by URL
- decodes vector tiles in web workers of this package (on the main thread where none can start)
- cuts GeoJSON sources into vector tiles on the client, in a web worker
- in a map view and a projected view, triangulates the `fill` polygons of vector tiles in web workers, and in a projected view the `fill-extrusion` polygons too (on the main thread where none can start)
- generates sublayers for the `background`, `fill`, `line`, `symbol`, `circle`, `fill-extrusion`, `raster` and `hillshade` style layers
- supports flat map rendering, globe rendering, and rendering in a projected view (`_CustomProjectionView`)
- reads `["feature-state", ...]` from its `featureState` prop, and names its picked features (see [Picking](#picking))
- reads `["global-state", ...]` from the style's `state` and its `globalState` prop

## Terrain queries (experimental)

`layer.getTerrainAt(viewport, pixel, surface, commonToSurface)` does not read the layer: it is the same as `pickTerrainSurface(viewport, pixel, surface, commonToSurface)`. It queries a caller-owned
`TerrainSurface` structurally compatible with `@loaders.gl/raster/terrain`. `pixel` is an absolute, top-origin CSS
pixel and `viewport` is the actual deck view or stereo eye containing it. The explicit,
invertible affine matrix converts viewport common coordinates to the surface's content
coordinates. The method returns the nearest intersection on the camera's finite near-to-far
segment, or `null`; a miss does not imply that terrain coverage is complete.

The hit's `position` describes displayed geometry, while `coordinate[2]` remains the physical,
unexaggerated elevation in meters. The caller owns the provider and must keep it synchronized
with the displayed terrain; this API does not load, mesh or draw terrain. The same operation is
available as `pickTerrainSurface` from `@tangram.gl/basemap-layers`. See the
[offline terrain query example](/examples/basemap-layers/terrain-contract).

`TangramLayer.getTerrainAt` instead uses the renderer's last frame and, unless a
surface is supplied, its admitted draped terrain snapshot. BasemapLayer does not
own such a snapshot, so its caller supplies the current surface, viewport and
coordinate transform explicitly. Both APIs return physical source elevation
separately from displayed position; neither treats a miss as proof of coverage.

## Props

### `style`

Type: `string | BasemapStyle | ResolvedBasemapStyle | null`

The style document to render. Pass one of:

- a URL string pointing to a style JSON document
- an in-memory MapLibre/Mapbox style object
- a style that `resolveBasemapStyle` or `MapStyleLoader` returned

The layer resolves a URL or a style object before it draws: it fetches the style document, each TileJSON `url` and each GeoJSON `data` URL. A style that is already resolved draws at once, and the layer does not fetch its sources again. Its relative `sprite` and `glyphs` URLs resolve against the URL that it was loaded from. This is the form of MapLibre GL JS's `getStyle()` and `setStyle(style)`: resolve a style one time, keep it, and give it to several layers or give it back later.

A copy of a resolved style (for example `{...style}` or `structuredClone(style)`) is not marked as resolved, so the layer resolves it again. See `isResolvedBasemapStyle`.

```ts
import {resolveBasemapStyle} from '@tangram.gl/basemap-layers/map-style';

const style = await resolveBasemapStyle('https://example.com/style.json');
new BasemapLayer({id: 'base', style});
```

A new style keeps what it shares with the previous style, as MapLibre GL JS's
`setStyle(style, {diff: true})` keeps it. A source with the same definition keeps its TileJSON,
its tiles and its decoded data. The sprites and the glyphs keep their loaded images when their
URLs do not change. A source is decoded again when the style draws a different set of its source
layers. A new `loadOptions` object loads everything again.

A new style object is compared with the previous one by `diff` from
`@maplibre/maplibre-gl-style-spec`, as in MapLibre GL JS. When only paint or layout values,
filters, zoom ranges, the order of the layers or other values that load nothing change, the new
style applies in the same update, without a load, and the next frame draws it. A change of a
source, the sprite or the glyphs loads the style as above. Give a new style object for each
change: the same object again does nothing, also when it was changed in place.

A paint value, or a value of the style's `light` or `sky`, that changes this way goes to its new
value over the style's `transition`, as in MapLibre GL JS: 300 ms with no delay by default, or the
`duration` and `delay` of the property's `<property>-transition`. A style that loads draws its
values at once.

The line dash atlas holds up to 4,096 distinct patterns per loaded module, with up to 32 dashes per pattern. A pattern longer than 32 dashes draws as one dash and one gap per period, with the same total dash and gap lengths. A `line-dasharray` that depends on the zoom takes more than one entry: one for each of its patterns, and one for each pattern that fades from other patterns. When the atlas is full, the layer logs a warning once, and a new pattern draws as the pattern that is the most like it.

### `mode`

Type: `'auto' | 'map' | 'globe'`

Selects whether the sublayers draw as a flat map or on a globe. Defaults to `'auto'`.

- `'auto'`: the layer reads the mode from the viewport. It draws globe sublayers in a deck.gl `GlobeView` and map sublayers in other views. A layer that draws in several views uses the mode of the first one for all of them. For a `MapView` and a `GlobeView` in one deck, use one layer for each view (see [Several views](#several-views)).
- `'map'`: always draw map sublayers.
- `'globe'`: draw globe sublayers. Above zoom 12, `GlobeView` uses a Web Mercator viewport, and the layer draws map sublayers there, as with `'auto'`.

This matches MapLibre GL JS, where the projection of the map selects how the style draws. Here, the deck.gl view is the projection, so most apps do not set `mode`.

On a globe, the `*-translate` properties move a feature on the sphere, as MapLibre GL JS does: a pixel of the offset is a pixel of a map at the same zoom. The globe hides a circle, a text or an icon by its moved place. This applies on WebGL and WebGPU.

With `'auto'`, the layer logs one warning if the style declares a projection that differs from the view. Use [`getStyleView`](#getstyleviewstyle) to choose a matching view.

### `featureState`

Type: `BasemapFeatureState | null`

The state of features, which `["feature-state", key]` reads in paint properties. It is the state that
MapLibre GL JS's `map.setFeatureState()` sets, as data: by source id, then, for a `vector` source, by
source layer, then by feature id. A feature of a source with a `promoteId` has the id of that
property. Defaults to `null`: every state is empty.

```ts
const hoverColor = ['case', ['boolean', ['feature-state', 'hover'], false], '#ff6600', '#cccccc'];

new BasemapLayer({
  id: 'basemap',
  style,
  pickable: true,
  // The building with id 42 in the `building` source layer of the `openmaptiles` source.
  featureState: {openmaptiles: {building: {42: {hover: true}}}},
  onHover: ({basemapFeature}) => setHovered(basemapFeature)
});
```

Pass a new object to change a state: the prop is compared by identity, as deck.gl compares `data`.
Only the style layers whose paint reads a changed state update, and only their paint attributes:
the tiles are not loaded again, their polygons and lines are not tessellated again, and their text is
not laid out again. The states are read in the paint of `fill`, `line`, `circle`, `symbol`,
`fill-extrusion` and `heatmap` layers. A `fill-extrusion-height` or `fill-extrusion-base` that reads a
state rebuilds the extrusions of the style layer when the state changes.

### `globalState`

Type: `BasemapGlobalState | null`

Values of the global state, by name, which `["global-state", name]` reads in the paint, layout and
filter expressions of the style, and in its `light` and `sky`. It is the state that MapLibre GL JS's
`map.setGlobalStateProperty(name, value)` sets, as data. Each value replaces the `default` of the
same entry in the style's `state`. A `null` or `undefined` value gives the default, as
`setGlobalStateProperty(name, null)` does. A name that has no value and no default reads `null`.
Defaults to `null`: every name reads the default of the style.

```ts
const style = {
  version: 8,
  state: {showParks: {default: true}},
  sources: {openmaptiles: {type: 'vector', url: 'https://example.com/tiles.json'}},
  layers: [
    {
      id: 'parks',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'park',
      layout: {visibility: ['case', ['global-state', 'showParks'], 'visible', 'none']},
      paint: {'fill-color': '#80c080'}
    }
  ]
};

new BasemapLayer({id: 'basemap', style, globalState: {showParks: false}});
```

Pass a new object to change a value. The entries are compared one by one, so a new object with
the same values changes nothing. Only the style layers that read a changed value update, as when a
new style object changes only their paint, layout or filter. A filter applies again to the tiles
that are loaded: no tile loads again. `querySourceFeatures` also reads the global state in its
`filter`.

A paint, `light` or `sky` value that reads a changed value goes to its new value over the style's
`transition`, as after a new `style` object, and as in MapLibre GL JS: 300 ms by default. A
data-driven paint value changes at once, and so does a property that has no transition in the style
specification, such as `fill-antialias`. For a change of all values at once, set
`"transition": {"duration": 0}` in the style. A `<property>-transition` of the style still applies
to its property.

A new `style` object with a different `state` changes the defaults. A value of `globalState`
stays over its default. MapLibre GL JS instead sets each value of the new `state` back to its
default.

### Picking

With `pickable: true`, the features of `vector` and `geojson` sources are pickable. The picking info
has a `basemapFeature` field of type `BasemapPickedFeature`, named as in a feature of MapLibre GL JS's
`queryRenderedFeatures()`:

- `id`: the feature's id, or its `promoteId` property, or undefined
- `source`: the id of the source in the style
- `sourceLayer`: the source layer, for a `vector` source
- `styleLayerId`: the id of the style layer that drew the feature
- `properties`: the feature's properties

`info.object` is the picked GeoJSON feature. To read the features in a rectangle, as
`queryRenderedFeatures()` reads them, use deck.gl's `pickObjects()`. Rasters, hillshades and the
background are not pickable.

### `loadOptions`

Type: `BasemapLayerLoadOptions | null`

Options for the requests of the layer. The object holds two kinds of options:

- Basemap request options, as in `resolveBasemapStyle`. They apply to the TileJSON, GeoJSON `data`, sprite and glyph requests:
  - `baseUrl` for resolving relative URLs in in-memory styles
  - `fetch` for a custom fetch implementation
  - `fetchOptions` to customize network requests
- loaders.gl options, such as `mvt` and `core`. They go to the tile loaders.

A style URL loads with `MapStyleLoader`, with these options as its `mapStyle` options. The tiles of vector and raster sources load with `loadOptions` and with the `fetch` prop of the layer. With `rejectRasterTile`, raster tiles load with the `fetch` and `fetchOptions` of `loadOptions` (see below).

Vector tiles decode in web workers that are a part of this package. The layer does not load a worker from another host. Where no worker can start, the tiles decode on the main thread. Two loaders.gl options change this:

- `core: {worker: false}` decodes the tiles on the main thread on a globe, in a projected view and in an application with `onTileLoad` or `onViewportLoad`. In other map views, the worker also filters the features for the style layers, and this option has no effect.
- `mvt: {workerUrl}` decodes the tiles in the worker with this URL, for example a copy of `@loaders.gl/tiles/dist/mvt-worker.js` on the server of the application.

The other worker options of loaders.gl, such as `core: {maxConcurrency}`, have an effect on vector tiles only with `mvt: {workerUrl}`.

### `transformRequest`

Type: `((url: string, resourceType: BasemapResourceType) => BasemapTransformedRequest | null | undefined) | null`

Changes each request that the layer makes before it is sent, as MapLibre GL JS's `transformRequest` map option. The same function works in both. Use it to add an API key to each URL, or to send headers or cookies to a tile service that requires authentication.

```ts
new BasemapLayer({
  style: 'https://tiles.example.com/style.json',
  transformRequest: (url, resourceType) =>
    url.startsWith('https://tiles.example.com/')
      ? {url, headers: {Authorization: `Bearer ${token}`}}
      : undefined
});
```

The function receives the absolute URL, after relative URLs are resolved and after `{z}`, `{x}` and `{y}` are filled in, and the kind of resource. The resource types have the names of MapLibre GL JS's `ResourceType`:

| Request | `resourceType` |
|---|---|
| The style, when `style` is a URL | `'Style'` |
| The TileJSON of a source `url`, the `data` URL of a `geojson` source, and each of the `urls` of a `video` source | `'Source'` |
| Vector, raster and raster-dem tiles | `'Tile'` |
| Glyph ranges of `glyphs`, and font files of `font-faces` | `'Glyphs'` |
| The sprite index and the sprite image | `'SpriteJSON'`, `'SpriteImage'` |
| The image of an `image` source | `'Image'` |

It returns the request to send: `url`, and optionally `headers`, `credentials`, `method`, `body` and `cache`. Return `undefined` or `null` to send the request as it is. `type` and `collectResourceTiming` are accepted, for MapLibre GL JS compatibility, and not used.

How a request is made:

1. `transformRequest` gives the URL and the request fields.
2. The fields it returns replace those of the same name in the request, such as those of `loadOptions.fetchOptions`. `headers` are merged by name, and a header it returns replaces one of the same name. The abort signal of the request is always kept.
3. `loadOptions.fetch` sends the request, or the global `fetch` without one. Tiles drawn through deck.gl also go through the `fetch` prop of the layer, which receives the URL that `transformRequest` returned.

The browser loads a video itself. For the `urls` of a `video` source, only the returned `url` is used.

For PMTiles archives, the hook receives the resolved HTTP(S) archive URL, with `'Source'` for header and directory reads and `'Tile'` for tile data reads. Synthetic `pmtiles://` URLs are not passed to it. The returned URL and request fields apply to each range request; its `Range` header is always retained.

Relative URLs in a style or TileJSON resolve against the original URL, not the URL that `transformRequest` returned. Pass a stable function: when the function changes, the style and its tiles load again, and an image that failed to load. A video starts again only when the new function gives it another URL.

URLs with a custom scheme load with a registered handler instead (see [Custom protocols](#custom-protocols)).

### `fontFamily`

Type: `string | ((fontStack: string[]) => string | Partial<LabelFont> | null) | null`

Draws labels with the browser's fonts instead of the style's `glyphs` and `font-faces`. By default,
labels are drawn with these, and a style without them maps each symbol layer's `text-font` to a CSS
font (see [Label fonts](https://vis.gl/tangram.gl/docs/basemap-layers#label-fonts)). Defaults to `null`.

- A string replaces the CSS family list for every label. The weight and style still come from
  `text-font`. `'Monaco, monospace'` restores the font used before `text-font` was read.
- A function receives the evaluated `text-font` names, such as `['Noto Sans Bold']`, and returns a
  CSS family list, or an object with any of `fontFamily`, `fontWeight` (100-900) and `fontStyle`
  (`'normal'` or `'italic'`). Fields it leaves out, and a `null` result, keep the mapped values.
  Pass a stable function: tiles regenerate when it changes.

`getBasemapLayers` and `getGlobeBaseLayers` accept the same `fontFamily` option, and a `glyphs`
option, a `GlyphStore` of the style's `glyphs` URL, to draw labels with the style's glyphs.

### `zoomLoadDelay`

Type: `number`

Milliseconds that vector tile loads wait after the last zoom change of a view. Defaults to `0`:
tiles load at once, as before.

In a zoom gesture, the tile selection passes through several tile zooms. Each tile that loads at
one of them is decoded and triangulated on the main thread, and is drawn for only a fraction of a
second. With a delay, a tile that a loaded ancestor (at most 3 tile zooms up) draws, enlarged, in
its place waits until no view has changed its zoom for that time. When the zoom comes to rest, a
waiting tile that no view selects is cancelled, not loaded. A tile without such an ancestor, such
as a new tile at the edge of a zoom out, loads at once. A pan does not change the zoom, so its
loads do not wait. Raster and `raster-dem` tiles do not wait.

### `insertLayers`

Type: `BasemapInsertion[] | null`, where `BasemapInsertion` is `{beforeId?: string | null; layers: LayersList}`

Draws deck.gl layers between the layers of the style, as MapLibre GL JS's [`addLayer(layer, beforeId)`](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#addlayer) does. Use it to draw a data layer above the water and below the roads, or below the labels.

- The `layers` of an insertion draw before the style layer `beforeId`. Without a `beforeId`, they draw over the whole basemap.
- Insertions before the same style layer draw in the order of the list.
- If `beforeId` names a style layer that draws nothing, such as a layer out of its zoom range or a layer type that is not drawn, the layers keep that place in the style order.
- One basemap draws both parts of the style. A source's tiles load once and are shared by the tile layers on both sides of an insertion.
- Each layer draws with its own `parameters`, so its depth test does not change the style order: the style layers after it still draw over it.
- On a map, an inserted layer that is not flat, such as a layer of columns, hides the style layers after it where it is nearer to the camera. Without a `terrain`, the flat style layers after a drawn `fill-extrusion` layer draw over the buildings and over the inserted layers, as in MapLibre GL JS. With a `terrain`, only the circles after it do this.
- The inserted layers are picked as top-level layers. `info.layer` is the inserted layer, and its own `onHover` and `onClick` receive the events. The basemap's sublayers are picked as before.
- A `beforeId` that names no layer of the style raises an `Error` to the layer's `onError` prop and then to the `onError` of the `Deck`, as `addLayer` fires an `error` event. Its layers are not drawn. The error is raised once for each style and set of unknown ids, not on every render.
- Until the style resolves, and when it fails to load, the inserted layers draw in the order of the list.
- The inserted layers are drawn as they are given. They do not take the [`extensions`](#extensions) of the basemap.

```ts
new BasemapLayer({
  style,
  insertLayers: [{beforeId: 'road_minor', layers: [new GeoJsonLayer({id: 'parcels', data})]}]
});
```

### `rejectRasterTile`

Type: `((tile: RasterTileResponse) => boolean | Promise<boolean>) | null`

Some tile services return a placeholder image with status 200 where they have no data, in place of a 404 response. Return `true` for such a tile. The layer then draws that tile from its nearest ancestor tile that has data, enlarged, as MapLibre GL JS draws a tile that failed to load. The placeholder is not drawn.

The function receives the tile before it is decoded:

- `url`: the URL the tile was requested from
- `sourceId`: the id of the style source
- `index`: the `{x, y, z}` position of the tile
- `arrayBuffer`: the bytes of the response body

A tile with an empty response body also has no data. The search for an ancestor stops at the `minzoom` of the source. If no ancestor has data, the layer draws nothing for the tile.

With this prop, raster tiles are requested with the `fetch` and `fetchOptions` of `loadOptions`. The `fetch` prop of the layer returns decoded data, so the layer does not use it for these tiles. Pass a stable function: raster tiles reload when the function changes.

```ts
import {BasemapLayer, createRasterTileFingerprintFilter} from '@tangram.gl/basemap-layers';

// `placeholderFingerprint` is the SHA-256 digest of the placeholder image, in hexadecimal.
const rejectRasterTile = createRasterTileFingerprintFilter([placeholderFingerprint]);

new BasemapLayer({style, rejectRasterTile});
```

### `onError`

Type: `((error: Error) => boolean | void) | null`

The `onError` prop of every deck.gl layer. `BasemapLayer` calls it once for each resource of the style that fails to load, with a `BasemapLoadError`. If the function does not return `true`, the `onError` of the `Deck` also receives the error. The default `onError` of the `Deck` logs it. A cancelled request, such as a tile that leaves the view before it loads, is not a failure. As in MapLibre GL JS, a vector tile that answers 404 is a tile without data, not a failure; a raster or raster-dem tile that answers 404 is a failure.

A `BasemapLoadError` is an `Error` with these fields, which match those of the `error` event of MapLibre GL JS:

- `kind`: what failed: `'style'`, `'source'` (a TileJSON or the GeoJSON `data` of a source), `'tile'`, `'sprite'`, `'glyphs'` (one glyph range, or one font file of `font-faces`), `'image'` (an `image` source), or `'video'` (a `video` source that the browser cannot play)
- `sourceId`: the id of the style source, for a `source`, `tile`, `image` or `video`
- `url`: the URL that failed, when it is known. For a `video`, the first of its `urls`
- `status`: the HTTP status of the response, when the server answered. Not for a `video`: the browser does not tell it
- `tile`: the `{x, y, z}` index of the tile, for a `tile`
- `cause`: the error the load failed with. For a `raster-dem` tile, this can be a `DemPixelReadError` when the browser changes canvas reads and `VideoFrame` is missing or also changes the pixels. Import `DemPixelReadError` from `@tangram.gl/basemap-layers` to identify this case.

The layer draws what it can without the failed resource: a source that fails has no layers, a tile that fails is not drawn, the icons of a sprite that fails are skipped, a font file that fails is skipped, the browser's fonts draw the characters of a glyph range that fails, and a video that stops with an error keeps its last picture.

```ts
import {BasemapLayer, BasemapLoadError} from '@tangram.gl/basemap-layers';

new BasemapLayer({
  style,
  onError: error => {
    if (error instanceof BasemapLoadError) {
      showMessage(`Could not load the ${error.kind} ${error.url ?? ''} (${error.status ?? 'no response'})`);
      return true;
    }
    return false;
  }
});
```

### `extensions`

Type: `LayerExtension[]`

The layers that draw the basemap are deck.gl layers. `BasemapLayer` gives its `extensions`, and the props of those extensions, to each of them: the background, the raster tiles, and the fills, lines, circles, extrusions and labels of the vector tiles. A layer of the basemap runs its own extensions first.

```ts
import {MaskExtension, type MaskExtensionProps} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

const layers = [
  // Draws the area into the mask of deck.gl, not on the screen.
  new SolidPolygonLayer({id: 'area', data: [area], getPolygon: polygon => polygon, operation: 'mask'}),
  // Draws the basemap in the area only.
  new BasemapLayer<MaskExtensionProps>({
    id: 'basemap',
    style,
    extensions: [new MaskExtension()],
    maskId: 'area'
  })
];
```

The [Basemap masked by data example](/examples/basemap-layers/masked-by-data) masks, filters and restyles the basemap with a survey track.

Limits:

- The props of an extension are the props in its `defaultProps`. Inside a vector tile, the `updateTriggers` of an accessor prop are not passed on.
- An accessor prop, such as the `getFilterValue` of `DataFilterExtension`, gets the features of the basemap, not the data of the application.
- `MaskExtension` masks a label by its anchor.
- Of the extensions in this prop, a `heatmap` layer gets only the `_TerrainExtension`.
- In deck.gl 10.0.0-alpha.1, `MaskExtension` draws its mask in Web Mercator. It does not mask a basemap in a `_CustomProjectionView`.
- WebGL 2 and WebGPU guarantee 16 vertex attributes for each layer. `DataFilterExtension` needs one for its values (two with `fp64`) and one for its categories. A line has one to three free attributes. But a line with a `line-gradient`, a `line-dasharray`, and a `line-offset`, a `line-gap-width` or a per-feature `line-blur` has none. A line without enough free attributes does not draw, and the layer logs a warning. Give the extension to the other style layers only, with [`getStyleLayerProps`](#getstylelayerprops).
- WebGPU guarantees 16 vectors between the vertex shader and the fragment shader. In a `GlobeView`, a line with a round join, a `line-gradient` and a `line-dasharray` needs 17 with a mask, a `terrain`, the shadows of a light and a `PathStyleExtension({dash: true})` together. Such a line does not draw on a device with 16. A `line-dasharray` does not need this extension.
- The paint of a line that depends on both the zoom and the features also needs a vertex attribute. Without a free one, all paint of this line changes in steps of 0.25 zoom. In this count, an extension of your own with an `initializeState` method needs two.

### `visible`

Type: `boolean`

deck.gl's `visible` prop. With `false`, deck.gl does not draw or pick the basemap and its
`insertLayers`, and the labels of another basemap can take the places of its labels. The basemap
keeps its tiles, so it shows again without a new load. Like deck.gl's `TileLayer`, a hidden basemap
can load new tiles when the view moves. Defaults to `true`.

### `labels`

Type: `boolean`

Draws the style's symbol layers (labels and icons). Defaults to `true`. It applies in every mode, not only on a globe. With `false`, the tiles do not decode the source layers that only symbol layers read. MapLibre GL JS has no such switch: there, an app sets `layout.visibility` on each symbol layer.

### `atmosphere`

Type: `boolean`

Draws the style's [`sky`](https://maplibre.org/maplibre-style-spec/sky/) as MapLibre GL JS draws it. Defaults to `false`, so that the output of existing apps does not change. On a pitched map, the sky and the horizon are drawn above the horizon line. The fog of the sky is drawn on the ground, also in a style without `terrain`, at a pitch of more than 60 degrees. On a globe, the sky is drawn around the globe when the camera is near the ground, and the atmosphere is drawn over and around the globe when the camera is far from it. A style without `sky` draws no sky, as in MapLibre GL JS. To draw the default sky and atmosphere, add `sky: {}` to the style and set `atmosphere` to `true`.

### `poleColor`

Type: deck.gl `Color | null`

Draws a cap in one color at the north pole in globe mode, from latitude 85° to the pole. It covers the tiles. Pass RGB or RGBA with channels from 0 to 255. An omitted alpha defaults to 255.

With the default `null`, there is no cap. The tiles at the edge of Web Mercator, at latitude 85.05°, go on to both poles, as in MapLibre GL JS. So a pole has the colors of the fills and of the images at this edge.

### `extrusionLighting`

Type: `'style' | 'deck'`

Selects the lights that shade the style's `fill-extrusion` layers. Defaults to `'style'`.

- `'style'`: the style's [`light`](https://maplibre.org/maplibre-style-spec/light/) shades the extrusions, as in MapLibre GL JS. deck.gl lights have no effect on them.
- `'deck'`: the deck.gl lights of a `LightingEffect` shade the extrusions, as they shade the app's own layers. Only the extrusions cast deck.gl shadows (a `SunLight` or `DirectionalLight` with `castShadows`). All other basemap layers receive the shadows but do not cast them. An extrusion with `fill-extrusion-pattern` keeps the style's `light`, because that light shades the pattern.

```ts
const deck = new Deck({
  effects: [
    new LightingEffect({
      ambient: new AmbientLight({intensity: 1}),
      sun: new SunLight({timestamp: Date.now(), intensity: 1, castShadows: true})
    })
  ],
  layers: [new BasemapLayer({id: 'basemap', style, extrusionLighting: 'deck'})]
});
```

### `globe` (deprecated)

Type: `{config?: BasemapGlobeConfig} | null`

Deprecated. Use `labels` and `atmosphere`. The layer logs a deprecation warning one time when `globe.config` is set, and it still applies the fields:

- `labels`: as the `labels` prop
- `atmosphere`: as the `atmosphere` prop
- `basemap`: `false` draws no style layers. Use deck.gl's `visible: false` in its place.

A field set in `globe.config` overrides the flat prop of the same name. A field that it leaves out keeps the flat prop.

### `labelPlacementInterval`

Type: `number`

Milliseconds between two placements of the labels while the view keeps changing, as MapLibre GL JS's `fadeDuration`. Defaults to `300`. The view that the map comes to rest in is always placed. `0` places the labels at every frame.

The `BasemapLayer`s of a deck share one label placement (see `separateLabelPlacement`). That placement takes the interval of the last of them rendered, so a value on one layer changes the others. Give the layers that share a placement the same interval.

### `separateLabelPlacement`

Type: `boolean`

By default (`false`), the labels of every `BasemapLayer` in a deck are placed together, as the layers of one style: a label is hidden where it overlaps a label placed before it, and the labels of a `BasemapLayer` drawn later (later in the `layers` array) are placed first. Stacking a base style and a labels-only style this way does not draw their labels over each other. Set `true` to place this layer's labels on their own, so that they collide only with each other and never hide, or are hidden by, those of another `BasemapLayer`.

The shared placement takes the `labelPlacementInterval` of the last `BasemapLayer` rendered: give layers that share it the same interval.

### `stableLineLabels`

Type: `boolean`

Applies to the labels along lines (`symbol-placement: line`) of vector sources, when the view zooms in past the `maxzoom` of the source. By default (`false`), each integer zoom up to 18 places these labels again, at the places where MapLibre GL JS draws them by default. Set `true` to keep the labels at their places from one zoom to the next: new labels appear between them. This is as the MapLibre map option `zoomLevelsToOverscale: undefined`.

Labels can still move on short lines, and with a `symbol-spacing` that changes with the zoom. The labels of GeoJSON sources always keep their places, as in MapLibre. A very long line far past the `maxzoom` of its source, for example across a whole tile of `maxzoom: 5` at zoom 18, gets its labels as with `true`, because the default places would take too much work.

### `projectedMaxStretch`

Type: `number`

The stretch limit of the tile selection in a projected view (deck.gl's `_CustomProjectionView`), see `ProjectedTileSelectionOptions.maxStretch`. Defaults to `4` (`DEFAULT_MAX_STRETCH`), which suits most projections. A projection whose scale grows steeply toward the edge of its area of use, such as a polar stereographic projection, needs a larger limit to draw out to that edge: `16` draws an EPSG:3031 view out to latitude 60N. A change reloads the tiles.

## Methods

### `querySourceFeatures(sourceId, options?)`

Returns the features of a `vector` or `geojson` source that are in the tiles the layer draws now, as MapLibre GL JS's [`Map#querySourceFeatures`](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#querysourcefeatures). Use it to read the loaded basemap features without a pointer event: for example, to list the place names in view, or to search the loaded roads.

```ts
const basemap = deck.props.layers.find(layer => layer.id === 'basemap');
const places = basemap.querySourceFeatures('openmaptiles', {
  sourceLayer: 'place',
  filter: ['==', ['get', 'class'], 'city']
});
```

`options`:

- `sourceLayer` (`string`): the source layer to read. Required for a `vector` source, where no features are returned without it. Ignored for a `geojson` source.
- `filter` (`unknown[] | boolean`): a style-spec filter expression. `false` matches no features. `["zoom"]` in it is the zoom of the tile. `["pitch"]`, `["bearing"]` and `["distance-from-camera"]` do not follow the camera: they are 0, 0 and 1. A filter that the style spec rejects logs a warning and matches no features.

Each returned feature is a GeoJSON `Feature` in longitude and latitude, with:

- `id`: the tile feature's id, or the property that the source's `promoteId` names (a name, or a name per source layer), as in MapLibre. A feature without one has no `id`.
- `properties`: the feature's properties.
- `source` and `sourceLayer`: where the feature was read from (no `sourceLayer` for a `geojson` source).
- `tile`: the `{x, y, z}` index of the tile it was read from.

As in MapLibre:

- The method returns every feature that matches, whether a style layer draws it or not, but it reads only the tiles drawn now: the tiles of the view, and the parent or child tiles drawn in place of tiles that are still loading. Tiles outside the view are not read, also when they are still cached.
- A feature that crosses a tile edge is returned once for each tile, each time with the part of its geometry in that tile. A point near a tile edge can be in two tiles, because tiles have a buffer. Compare `id`s to merge the copies. A tile that is drawn more than once, as in the copies of the world, is read once.
- A raster or `raster-dem` source, an unknown source id, and a layer whose style has not loaded return `[]`.

Unlike MapLibre:

- The tiles of a vector source decode only the source layers that the style draws, so a source layer that no style layer reads returns `[]`.

The method reads state: call it after the tiles load, for example in deck.gl's `onAfterRender`, and not in `renderLayers`.

### `onStyleLoad`

Type: `((style: ResolvedBasemapStyle) => void) | null`

Called with the resolved style each time a style resolves, as MapLibre GL JS's `style.load` event.
The sprites, the glyphs and the tiles of the style can still be loading. An error that the
function throws goes to deck.gl's `onError`, and the style stays loaded. Defaults to `null`.

### `onTileLoad`

Type: `((tile: BasemapTile) => void) | null`

Called when a tile of a `vector`, `raster`, `raster-dem` or `geojson` source loads, with deck.gl's
tile header, as `TileLayer.onTileLoad`. The style layers of one source share its tiles, so each
load is reported once. Defaults to `null`.

### `onViewportLoad`

Type: `((tiles: BasemapTile[]) => void) | null`

Called with the tiles of all sources in the current viewport when they have loaded, as deck.gl's
`TileLayer.onViewportLoad` and MapLibre GL JS's `idle` event. The style and its sprites have
loaded too. A tile that failed to load counts as loaded. Unlike `TileLayer`, a viewport that
selects no tiles is not reported, and the same tiles are not reported again. Defaults to `null`.

### `onAttributionChange`

Type: `((attributions: string[]) => void) | null`

Called with the `attribution` of the sources that the style draws, when they change, as
`TangramLayer.onAttributionChange`. The list is collected as MapLibre GL JS's
`AttributionControl` collects it: a source that only hidden layers draw at the current zoom is
left out (also layers that `globe.config` turns off, and layer types that are not drawn), each attribution is given once, and one that another contains is left out. A change of
style or zoom can change the list, and a style of `null` gives `[]`. The strings are the
provider's HTML and are **not sanitized**: display them as safe linked text. `BasemapLayer` does
not draw an attribution control. Defaults to `null`.

### `isLoaded`

`BasemapLayer.isLoaded` is `false` while the style resolves, while its sprites load, and while the
tiles of the current viewport load, as `TileLayer.isLoaded`.
It is also `false` while an `image` or `video` source has no picture yet, and while a transition of
the style runs, as MapLibre GL JS's `loaded()`. A style, a sprite, a tile, an image or a video that
failed to load counts as loaded, and also a video that the browser does not play or load now, for
example to save power.

`isLoaded` is `false` too while a raster tile or an image fades (`raster-fade-duration`).

## Draping on terrain (experimental)

A style with a root [`terrain`](https://maplibre.org/maplibre-style-spec/terrain/) draws on a 3D surface, as in MapLibre GL JS. The surface is made from the tiles of the `raster-dem` source that `terrain.source` names, with the elevations multiplied by `terrain.exaggeration`. `BasemapLayer` adds deck.gl's `_TerrainExtension` to its sublayers: fills, lines, rasters, hillshades and color reliefs are drawn into textures of the surface, and labels, icons, circles, heatmaps and extrusions move to the height of the surface. Labels, icons and circles fade behind the ground and then disappear. A symbol that disappeared is not picked, but it keeps its place in the collision of labels. The textures have the size and the bearing of the view, as in MapLibre: a line has its `line-width` in pixels of the screen. They are drawn again at each style zoom step, and 200 ms after the map stops. Each frame then draws some of them, from the center of the view outward. No prop is necessary. To draw the style flat, remove its `terrain`.

```ts
const style = {
  version: 8,
  sources: {
    dem: {type: 'raster-dem', tiles: ['https://example.com/dem/{z}/{x}/{y}.png'], encoding: 'terrarium'},
    // ...the basemap sources...
  },
  terrain: {source: 'dem', exaggeration: 1.5},
  layers: [/* ... */]
};
new Deck({views: new MapView(), layers: [new BasemapLayer({id: 'basemap', style})]});
```

The terrain draws in `MapView` and `GlobeView`, on WebGL and WebGPU. A projected view draws the basemap flat. The layers of `insertLayers` do not get the extension: add it to them to put them on the terrain. In a `GlobeView`, a layer that the extension drapes on the surface, such as a polygon or a path, makes deck.gl 10.0.0 draw frames all the time, also while nothing changes. The layers of the style do not do this. The view state does not follow the terrain: its center is at the height that `position` gives, not on the surface as in MapLibre. Where no DEM tile covers the view (while the tiles load, below the source's `minzoom` and outside its `bounds`), the basemap draws flat at sea level, as in MapLibre. A picked `info.coordinate` is the point on the terrain surface, with the elevation in meters as its third value. A draped feature is picked at the pixel where it shows, also on a pitched view: deck.gl culls a tile for a pick by its box at elevation 0, and `BasemapLayer` uses the elevations of the terrain tiles instead. See [Style specification support](../developer-guide/style-specification-support.md#root-properties).

To use a terrain that the style does not give, deck.gl's `_TerrainExtension` can drape the sublayers on a `TerrainLayer`. The [Draped on terrain example](/examples/basemap-layers/draped-terrain) adds the extension to the layers in a subclass, and draws data layers in the same depth buffer as the basemap and the terrain.
### `sourceData`

Type: `Record<string, BasemapSourceData | null | undefined> | null`

The data of `geojson` sources of the style, by source id, in place of their `data` in the style. Each entry is a GeoJSON object or the URL of one. This is the declarative form of MapLibre GL JS's [`GeoJSONSource.setData`](https://maplibre.org/maplibre-gl-js/docs/API/classes/GeoJSONSource/#setdata). Defaults to `null`.

Each entry is compared by identity. When one changes, only that source is indexed again and its tiles cut again. The style is not loaded again, and the other sources keep their tiles. A new object with the same entries changes nothing.

- A URL is fetched with the `fetch` and `fetchOptions` of `loadOptions`, relative to the style URL or `loadOptions.baseUrl`. A URL is fetched again when the style URL, `loadOptions.baseUrl` or `loadOptions` change. As with `setData`, the source draws its previous data until the new data loads. If the fetch fails, an error is logged and the source keeps its previous data.
- An entry that is removed, `null` or `undefined` gives the source its `data` in the style again.
- An id that is not a `geojson` source of the style is ignored with a warning.
- The entries also apply to a style that loads later.

```ts
const style = {
  version: 8,
  sources: {
    // ...the basemap sources...
    vehicles: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}
  },
  layers: [
    // ...the basemap layers...
    {id: 'vehicles', type: 'circle', source: 'vehicles', paint: {'circle-color': '#e00'}}
  ]
};

// On each update, give a new FeatureCollection: only the vehicles source is cut again.
new BasemapLayer({style, sourceData: {vehicles: latestPositions}});
```

### `getStyleLayerProps`

Type: `((styleLayer: ResolvedBasemapStyleLayer) => StyleLayerSubLayerProps | null) | null`

Gives extra deck.gl props to the sublayers that draw one style layer. Return `null` for a style layer that needs none. Defaults to `null`. Use it to:

- mask only the roads with `MaskExtension`
- filter only the fills with `DataFilterExtension`
- hide one style layer in one deck with `visible: false`

```ts
import {MaskExtension} from '@deck.gl/extensions';

const mask = new MaskExtension();

new BasemapLayer({
  style,
  getStyleLayerProps: styleLayer =>
    styleLayer.type === 'line' ? {extensions: [mask], maskId: 'data-mask'} : null
});
```

The layer calls the function one time for each style layer when the style or the function changes, not for each tile. Pass a stable function: the tiles regenerate when it changes.

- `extensions` are added after the sublayer's own extensions.
- `updateTriggers` are merged with the sublayer's own triggers.
- `id` and `data` are ignored.
- Other props replace the sublayer's own value. A fill or line style layer with `getFillColor`, `getLineColor`, `getLineWidth`, `lineWidthMinPixels` or `lineWidthMaxPixels` takes its paint at steps of 0.25 zoom, not at each frame. A style layer that draws nothing, for example a line with a `line-width` of 0, has no sublayer.

The props go to the fill, line, circle, extrusion and label sublayers of each tile, and to the layer of a background, raster or hillshade style layer. A fill or line style layer with extra props draws in a sublayer of its own: it does not share a sublayer with its neighbors in the style. A style layer that the function gives props for can thus cost one more draw call for each tile.

The basemap sets its own depth bias on its sublayers. Flat map layers share one bias, extrusions share another, and labels and the map background use none. The flat layers after a drawn extrusion have no depth test and no bias. This applies also to the circles on the style's `terrain`, except those after a layer of `insertLayers` in a map view and not after a drawn extrusion. On a globe, the flat layers use none, and the extrusions and the circles before them keep the deck.gl default bias. So most layers share render pipelines on WebGPU. An extension that reads the fragment depth (`@builtin(position).z` in WGSL, `gl_FragCoord.z` in GLSL) sees that bias, not the deck.gl default bias for the layer index. In a map view, the layers that draw after a layer of `insertLayers`, and not after a drawn extrusion, keep the deck.gl default bias, so that they draw over the inserted layer.

The function receives the resolved style layer. Select style layers by `id`, `type`, `source` or `source-layer`, not by the deck.gl ids of the sublayers: those change when the style changes. The deck.gl form of this prop for other composite layers is `_subLayerProps`, keyed by sublayer id.

## First-person views

In a geospatial `FirstPersonView`, map-aligned line text with `text-pitch-alignment` set to
`viewport` faces the camera. It is straight and follows the line's screen direction. In a `MapView` or a
`GlobeView`, pixel-sized, map-aligned text follows the line glyph by glyph wherever it fits, also when it
faces the viewer.

The size of billboard symbols changes with their distance when `labelSizeUnits` is `'pixels'`
(the default), as in a `MapView` with pitch: a symbol is drawn at its own size at the distance of
the ground in the middle of the view. Billboard text and icons, including `icon-text-fit` shields,
use the same adjustment for drawing and collision. Symbols behind the camera are excluded
from collision placement. The ground horizon bounds the background's reach as the far plane
increases.

## Projected views

`BasemapLayer` also draws in a deck.gl `_CustomProjectionView`: a flat view in a projected coordinate reference system, such as a UTM zone or a conic projection. No prop selects this. The layer reads the kind of view from the viewport, as `mode: 'auto'` does.

```ts
import {Deck, _CustomProjectionView as CustomProjectionView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

new Deck({
  views: new CustomProjectionView({crs: 'EPSG:32632'}),
  initialViewState: {center: [10.5, 48, 0], zoom: 12},
  controller: true,
  layers: [new BasemapLayer({id: 'basemap', style: 'https://example.com/style.json'})]
});
```

The [CustomProjectionView example](/examples/basemap-layers/custom-projection) draws the OpenFreeMap Liberty style in UTM zone 32N, Conus Albers and a south polar stereographic projection.

The [native CRS raster example](/examples/basemap-layers/native-crs-raster) draws the style together with a Cloud Optimized GeoTIFF in the coordinate reference system of the GeoTIFF: a Sentinel-2 image in UTM zone 32N, and a hillshade in Antarctic polar stereographic. The raster is a deck.gl `BitmapLayer` between the fills and the labels of the style.

In a projected view:

- Tiles are still the Web Mercator tiles of the style's sources. They are selected for the area that the screen shows, through the projection (see `getProjectedTileIndices`).
- Vector geometry is drawn from longitude/latitude positions. deck.gl converts each vertex to the coordinate reference system of the view. Lines and fills are not drawn as tile images. Long edges, such as the edges of a polygon cut at the side of a tile, get more vertices, so that they follow the projection.
- Each tile draws its lines, fills and extrusions only inside its edges, and the circles that have their centers in it. So a translucent feature has one color across the tiles, as on a map.
- Raster, hillshade and color-relief tile images are drawn on a mesh that follows the projection. The mesh is refined with math.gl `subdivideTriangleMesh` until the sampled error is less than half a texel.
- Hillshade slopes are scaled by the radius of the body that the coordinate reference system is on, its semi-major axis, so that a CRS on the Moon or Mars shades a slope as steep as the same slope on the Earth. Maps and globes use the radius of the Earth, as MapLibre GL JS.
- Labels at points stay upright on the screen. Labels along lines turn to the line as the view draws it.
- Styles are evaluated, and tiles are selected, at the zoom of the Web Mercator map that has the same scale at the view center (see `getMercatorZoom`). The zoom of the view itself counts pixels per unit of the coordinate reference system. At latitude 60, the two differ by one zoom level.
- A `background` layer fills the screen, also outside the bounds of the projection.
- The images of a `background-pattern`, of a `fill-pattern` and of a `fill-extrusion-pattern` on a roof repeat from the origin of the projection. Their size, also on a wall, follows the latitude of the view center in steps of 9%, not continuously, so that they stay in their place while the view moves. The images of a `line-pattern` repeat from the start of the line, and their size follows the latitude continuously.

Limits:

- math.gl moves positions outside the area of use of a projection to its edge. A view of EPSG:32632 thus draws UTM zone 32N only, and the background around it.
- Text along lines is straight. It does not follow the line glyph by glyph, as it does in a `MapView` and a `GlobeView`.
- A view can zoom out past the area that its projection draws well. Where the projection stretches a tile to more than four times the scale at the view center, or the tile lies on a seam of the projection, the tile is divided into smaller tiles, up to four times. The parts that are still stretched are not drawn.
- A tile can keep its buffer, which covers a part of the next tiles, if the projection draws only a part of the tile or bends its edges too much, as at zoom levels 0 and 1. Translucent lines and polygons can be darker there. While tiles load, this can also occur where more than seven groups of new tiles are above one tile of a lower zoom level.
- Web Mercator tiles end at 85.051129 degrees north and south. A projected view, such as a polar stereographic one, can show latitudes past that limit, and so can a globe (`mode: 'globe'`). Raster, hillshade and vector tiles have no data past the limit. `geojson` sources are cut at the limit in these views: points past it are not drawn, and lines and polygons end where they cross it. geojson-vt, and MapLibre GL JS, move positions past the limit onto it, so a point at -89.5 degrees would otherwise draw on the -85.05 degree parallel, 135 km away on the Moon. The layer logs one warning per source that has features past the limit. A `MapView` does not show latitudes past the limit, and draws such features as MapLibre GL JS does. To draw data near the poles in full, a tile path that is not Web Mercator is necessary. That work is tracked in [#287](https://github.com/visgl/tangram.gl/issues/287).

## Several views

One `BasemapLayer` can draw in several views of a deck. It selects the style layers and makes most of their sublayers for the zoom and the mode of the first view that draws it. So, in a view with a different zoom, these parts of the style can be those of the first view:

- the style layers that the zoom shows (`minzoom` and `maxzoom`)
- the colors and the sizes that change with the zoom. Some of them, for example a symbol color that depends only on the zoom, follow the zoom of each view.

Each view draws the tiles for its own place and zoom. A `background-pattern` on a map covers only the area around the first view. One layer is a good choice for views with the same mode, zoom and place.

For views with different zooms, for example a map with an overview map, or for a map and a globe, use one `BasemapLayer` for each view. The `layerFilter` of the deck selects the view of each layer:

```ts
import {Deck, MapView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

const style = 'https://example.com/style.json';

new Deck({
  views: [
    new MapView({id: 'main', controller: true}),
    new MapView({id: 'overview', x: '75%', y: '75%', width: '25%', height: '25%', clear: true})
  ],
  initialViewState: {
    main: {longitude: 11.58, latitude: 48.14, zoom: 12},
    overview: {longitude: 11.58, latitude: 48.14, zoom: 4}
  },
  layers: [
    new BasemapLayer({id: 'basemap-main', style}),
    new BasemapLayer({id: 'basemap-overview', style})
  ],
  layerFilter: ({layer, viewport}) =>
    !layer.id.startsWith('basemap-') || layer.id === `basemap-${viewport.id}`
});
```

Each view then draws the style for its own zoom and mode. An overview map that lies on another map needs `clear: true`, so that the other map does not show through it. The labels of one view do not hide the labels of the other view. An exception is a style with a `terrain`: deck.gl drapes layers on a terrain only for the first view of the deck.

This form usually uses more memory and more time for each frame than one layer. `layerFilter` selects what a view draws, not the tiles that a layer loads. So each layer loads the tiles of all the views, makes sublayers for them, and keeps its own copy. For example, OpenFreeMap Liberty on a map at zoom 12 with a map at zoom 4 made 26 requests for tiles with two layers, and 18 with one. It used 141 MB of GPU memory, and 76 MB with one layer. The HTTP cache of the browser can answer the second request for a tile.

## Custom protocols

```ts
import {registerBasemapProtocol, unregisterBasemapProtocol} from '@tangram.gl/basemap-layers';
```

### `registerBasemapProtocol(scheme, handler)`

Loads every URL `<scheme>://...` that `BasemapLayer` requests with `handler`, in place of `fetch`. The function has the shape of MapLibre GL JS's `addProtocol`, so the same handler works in both:

```ts
registerBasemapProtocol('custom', async (requestParameters, abortController) => {
  const response = await fetch(`https://${requestParameters.url.split('://')[1]}`, {
    signal: abortController.signal
  });
  if (!response.ok) {
    throw new Error(`Tile fetch error: ${response.statusText}`);
  }
  return {data: await response.arrayBuffer()};
});

new BasemapLayer({style: 'custom://tiles.example.com/style.json'});
```

The handler loads these resources:

- the style, when `style` is a URL
- the TileJSON of a source `url`
- the tiles of `vector`, `raster` and `raster-dem` sources
- the image of an `image` source
- the sprite index and image
- the glyph ranges of `glyphs`
- the `data` URL of a `geojson` source

`requestParameters` has the `url`, and the `type` of the resource: `'json'` for a style, TileJSON, sprite index or GeoJSON data, `'arrayBuffer'` for a vector tile or glyph range, and `'image'` for a raster or raster-dem tile, the image of an `image` source or a sprite image. It also has the `headers`, `method`, `body`, `credentials` and `cache` of `loadOptions.fetchOptions`, where they are set.

The handler resolves with `{data}`. `data` is an `ArrayBuffer`, a typed array or a `Blob`, a string, or for a `'json'` request the parsed JSON value. An image is its encoded bytes: a decoded `ImageBitmap` or `HTMLImageElement` is not supported. `null` or empty data is a tile without data. `cacheControl` and `expires` are accepted and not used.

`abortController` aborts when the request is cancelled, for example when deck.gl no longer needs a tile. The request then rejects at once, also when the handler ignores the abort.

Notes:

- A URL with a registered scheme is used as it is written. It is not resolved against the style URL, so a handler can read URLs such as `pmtiles://https://example.com/archive.pmtiles`. Relative URLs in a style or TileJSON loaded from `<scheme>://host/path` resolve against that URL, as with `https`.
- `http`, `https` and `file` URLs always load with `fetch`, as in MapLibre GL JS, and cannot be registered. A URL with another scheme and no handler fails with an error that names the scheme, unless a custom `fetch` in `loadOptions` loads it.
- The browser loads the `urls` of a `video` source itself, without a handler, as in MapLibre GL JS.
- The registry is global, as MapLibre GL JS's is. A second registration of the same scheme replaces the first.

### `unregisterBasemapProtocol(scheme)`

Removes the handler of `scheme`. Requests of its URLs then fail.

### Contour lines

[maplibre-contour](https://github.com/onthegomap/maplibre-contour) (BSD-3-Clause) makes contour lines from a `raster-dem` tile set as vector tiles, through MapLibre GL JS's `addProtocol`. Give it `registerBasemapProtocol` in place of MapLibre, and style `line` and `symbol` layers draw the contours. maplibre-contour types its handlers with MapLibre's request parameters, which are narrower than `BasemapRequestParameters`, so cast the handler:

```ts
import {BasemapLayer, registerBasemapProtocol} from '@tangram.gl/basemap-layers';
import type {BasemapProtocolHandler} from '@tangram.gl/basemap-layers';
import mlcontour from 'maplibre-contour';

const demSource = new mlcontour.DemSource({
  url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  encoding: 'terrarium',
  maxzoom: 13
});
demSource.setupMaplibre({
  addProtocol: (scheme, handler) =>
    registerBasemapProtocol(scheme, handler as unknown as BasemapProtocolHandler)
});

new BasemapLayer({
  style: {
    version: 8,
    glyphs: 'https://example.com/fonts/{fontstack}/{range}.pbf',
    sources: {
      contours: {
        type: 'vector',
        tiles: [
          demSource.contourProtocolUrl({
            thresholds: {11: [200, 1000], 12: [100, 500], 13: [50, 200]},
            elevationKey: 'ele',
            levelKey: 'level',
            contourLayer: 'contours'
          })
        ],
        maxzoom: 15
      }
    },
    layers: [
      {
        id: 'contour-lines',
        type: 'line',
        source: 'contours',
        'source-layer': 'contours',
        paint: {'line-width': ['match', ['get', 'level'], 1, 1.2, 0.5]}
      },
      {
        id: 'contour-labels',
        type: 'symbol',
        source: 'contours',
        'source-layer': 'contours',
        filter: ['>', ['get', 'level'], 0],
        layout: {
          'symbol-placement': 'line',
          'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' m'],
          'text-font': ['Noto Sans Bold']
        }
      }
    ]
  }
});
```

Each contour line has the properties `ele` (its elevation, in the units of the DEM times `multiplier`) and `level` (the index of the highest threshold that the elevation is a multiple of, so `1` for the major lines above). Contours are continuous across tile edges. When deck.gl no longer needs a tile, maplibre-contour's request is aborted.

maplibre-contour fetches and decodes the DEM tiles itself, by default in its own web worker. They are not shared with the `hillshade` and `color-relief` layers of a `raster-dem` source in the same style, so a style with both loads each DEM tile twice. The `loadOptions` (`fetch` and `fetchOptions`) and the `transformRequest` of `BasemapLayer` do not apply to these requests. To send a token, put it in the query string of the URL that you give to `DemSource`, if the DEM server accepts it there. A URL cannot set HTTP headers. For a header such as `Authorization`, use a proxy that adds the header, or set `worker: false` and give `demSource.manager` a `LocalDemManager` whose `getTile` sends the headers.

## Runtime Helpers

### `getProjectedTileIndices(viewport, options)`

```ts
import {getProjectedTileIndices} from '@tangram.gl/basemap-layers';
```

Returns the Web Mercator tile indices `{x, y, z}` of zoom `options.z` that a projected viewport shows, nearest the view center first. It reads only `width`, `height`, `project` and `unproject` of the viewport, so it holds for any projection, bearing and pitch. `options.extent` limits the selection to longitude/latitude bounds. `options.maxTiles` (default 512) bounds the count: a view that needs more gets the tiles of a lower zoom. With `projectPosition`, tiles that the projection stretches are divided into tiles of higher zooms, up to `options.maxZoom`.

### `ProjectedTileset2D`

```ts
import {TileLayer} from '@deck.gl/geo-layers';
import {ProjectedTileset2D} from '@tangram.gl/basemap-layers';

new TileLayer({data: 'https://example.com/{z}/{x}/{y}.png', TilesetClass: ProjectedTileset2D});
```

A deck.gl `Tileset2D` that selects tiles with `getProjectedTileIndices` in a projected view, and as `Tileset2D` does in other views. In a `GlobeView`, it also selects the tiles that show and that `Tileset2D` leaves out, for example between latitude 85.05° and a pole. Use it in your own `TileLayer`: `BasemapLayer` draws its raster sources with a `_Tile2DLayer`.

Its `minZoom` is a zoom of tiles, as the `minzoom` of a source is in MapLibre GL JS. A view at zoom 5 draws the tiles of 256 pixels of zoom 6. With `Tileset2D`, a `TileLayer` also compares `minZoom` with the zoom of the view, and draws no tiles there, unless it has an `extent`. To hide a layer by the zoom of the view, use the `visibleMinZoom` of the `TileLayer`.

### `ProjectedBitmapLayer`

A deck.gl `BitmapLayer` for one Web Mercator tile image. In a projected view it draws the image on the mesh described above. In a `GlobeView`, the image needs `_imageCoordinateSystem: 'cartesian'`. The mesh there is finer than that of `BitmapLayer`, and goes on to the pole from a tile at latitude 85.05°. In other views it draws as `BitmapLayer` does. But while a map rests, it moves the image to the pixel grid, as MapLibre GL JS does. Pass `bounds` as `[west, south, east, north]`.

### `getMercatorZoom(viewport)`

Returns the zoom at which a Web Mercator map has the scale of a projected viewport at its center.

### `getBasemapLayers(options)`

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

Generates the deck.gl sublayers for an already-resolved style definition. Use this when you want the sublayers without creating a `BasemapLayer` instance.

The `zoom` option defaults to 0 and controls style evaluation. Supported fill, line, circle, raster, background, extrusion and heatmap paint follows the viewport zoom within the same 0.25 zoom step as the supplied zoom. Outside that step, the paint uses the supplied zoom. Raster paint uses this zoom rounded down to a 0.25 step. The color, the opacity and the halo of text and icons are those at the viewport zoom when they depend on the zoom only. The same is true for the translation of circles, text and icons. Text and icons have their size at the viewport zoom while it is in the same integer zoom level as the supplied zoom.

The `poleColor` option sets the north-pole cap color in globe mode and takes the same values as the [`poleColor` prop](#polecolor).

`BasemapLayer` keeps each source's tiles in a shared tileset across renders. A direct caller that calls `getBasemapLayers` on every render keeps them by passing its own `tilesets` map, keyed by source, and finalizes those tilesets when done.

`getBasemapLayers` accepts the same `insertLayers` option. There, an unknown `beforeId` throws an `Error`.

### `createDemTileset(source, loadOptions?, projectedMaxStretch?)`

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

Creates the shared tileset of a `raster-dem` source, for the `tilesets` map of `getBasemapLayers`: each tile is fetched and decoded once for all of the source's `hillshade` and `color-relief` layers. `projectedMaxStretch` is the stretch limit of its tile selection in a projected view (see the `projectedMaxStretch` prop). The caller finalizes it.

### `createRasterTileFingerprintFilter(fingerprints)`

Creates a `rejectRasterTile` function. It matches each raster tile whose bytes have one of `fingerprints`. Use it for a tile service that returns the same placeholder image, byte for byte, for every tile without data.

`fingerprints` is an iterable of strings, or a promise of one. Use a promise to measure the fingerprint at run time from a tile that is known to have no data:

```ts
import {
  createRasterTileFingerprintFilter,
  getRasterTileFingerprint
} from '@tangram.gl/basemap-layers';

const rejectRasterTile = createRasterTileFingerprintFilter(
  fetch(urlOfTileWithoutData)
    .then(response => response.arrayBuffer())
    .then(async arrayBuffer => [await getRasterTileFingerprint(arrayBuffer)])
);
```

While the promise is pending, tiles wait for it. If the promise rejects, the function matches no tile.

### `getRasterTileFingerprint(arrayBuffer)`

Returns a promise of the SHA-256 digest of the bytes of a raster tile, as a hexadecimal string. It uses `crypto.subtle`, which browsers supply on secure origins only.

### `getGlobeBaseLayers(options)` (deprecated)

Deprecated: use `getBasemapLayers({...options, mode: 'globe'})`. It logs a deprecation warning one time. It calls `getBasemapLayers` with `mode: 'globe'`, the id prefix `'globe-basemap'` by default, and all other options.

### `getGlobeTopLayers(options)`

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

Returns an empty list. `getBasemapLayers` draws the atmosphere of the style's `sky` with the other layers. `options` and `globe` are optional.

### `pickTerrainSurface(viewport, pixel, surface, commonToSurface)`

Queries a caller-owned displayed terrain surface. See [Terrain queries](#terrain-queries-experimental).

### `getLabelFont(fontStack)`

Returns the CSS font (`fontFamily`, `fontWeight` and `fontStyle`) that a `text-font` stack maps to, when the style has no `glyphs` and no `font-faces` (see [Label fonts](https://vis.gl/tangram.gl/docs/basemap-layers#label-fonts)).

### `GlyphStore`

The glyphs of a style's `glyphs` URL, loaded per font stack and range as labels need them, as MapLibre GL JS loads them. `new GlyphStore({url, baseUrl?, fetch?, fetchOptions?})`. `BasemapLayer` creates one for each style, which also draws with the style's `font-faces`. Pass one as the `glyphs` option of `getBasemapLayers` to draw labels with the style's glyphs.

### `loadSpriteAtlases(sprite, options?)`

Loads every sprite that a style's `sprite` value references: a URL, or the array of `{id, url}`. `options` are `baseUrl`, `fetch`, `fetchOptions` and `pixelRatio` (at 2 or more, the `@2x` sprite is requested first). It returns a promise of `SpriteAtlas[]`, for the `spriteAtlases` option of `getBasemapLayers`. A sprite that fails to load is skipped with a warning.

### `getSpriteSources(sprite, baseUrl?)`

Resolves a style's `sprite` value to `{id, url}` sources with absolute URLs. A single URL has the id `'default'`.

### `getSpriteIconMapping(index)`

Converts a sprite's JSON index to a deck.gl `IconLayer` icon mapping.

### `ProjectedTileLayer`

A deck.gl `TileLayer` that uses [`ProjectedTileset2D`](#projectedtileset2d), and gives it its `maxStretch` prop (see `ProjectedTileSelectionOptions`). Its `minZoom` is a zoom of tiles, not of the view.

### `DEFAULT_MAX_STRETCH`

The default stretch limit of the projected tile selection: `4`.

### `resolveBasemapStyle(style, loadOptions?)`

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

Loads and normalizes a style document. This resolves:

- remote style JSON URLs
- TileJSON-backed source definitions
- GeoJSON source `data` URLs, fetched into the source's `data`
- relative tile template URLs. Inline `tiles` resolve against the style URL, and TileJSON `tiles`
  against the TileJSON URL, with standard URL resolution. An ArcGIS service root that ends in
  `/VectorTileServer` or `/MapServer` is a directory: `tile/{z}/{y}/{x}.pbf` resolves to
  `.../VectorTileServer/tile/{z}/{y}/{x}.pbf`
- legacy Mapbox `ref` layer inheritance

With a `sourceCache` map in `loadOptions`, a source whose definition and base URL are in the map
is not fetched again. Each call replaces the entries of the map with the sources it resolved.
`BasemapLayer` uses this to keep the TileJSON of a source across styles.

A source that cannot be loaded does not fail the style: a warning is logged, and its layers are skipped unless the source also lists inline `tiles`. Pass `loadOptions.onError` to receive a `BasemapLoadError` of kind `'source'` for each such source in place of the warning.
The result is marked as resolved, so that `BasemapLayer` draws it without resolving it again (see [`style`](#style)).

### `getStyleView(style)`

Returns `{projection, viewState}` synchronously from a style object. For a style URL, resolve it with `resolveBasemapStyle` first. Pass the same resolved style to `BasemapLayer` so the style loads once.

```ts
import {Deck, MapView, _GlobeView} from '@deck.gl/core';
import {BasemapLayer, getStyleView} from '@tangram.gl/basemap-layers';
import {resolveBasemapStyle} from '@tangram.gl/basemap-layers/map-style';

const style = await resolveBasemapStyle('https://example.com/style.json');
const {projection, viewState} = getStyleView(style);

new Deck({
  views: projection === 'globe' ? new _GlobeView() : new MapView(),
  initialViewState: viewState,
  controller: true,
  layers: [new BasemapLayer({style})]
});
```

`globe` and `vertical-perspective` return `'globe'`. A projection expression returns `'globe'` if it contains either value, and `'mercator'` otherwise. A missing or invalid declaration also returns `'mercator'`.

These values select `GlobeView` or a flat `MapView`. Like MapLibre's `globe`, `GlobeView` draws a globe up to zoom 12 and switches to Web Mercator above zoom 12. This is the only zoom-driven projection change. A `vertical-perspective` declaration follows the same zoom limit.

`viewState` uses `center` for longitude and latitude and reads `zoom`, `bearing` and `pitch`. Missing or invalid values default to `0`. The helper skips `roll` because `MapView` has no equivalent. It also skips `centerAltitude`.

## Types

The root entry point exports these types:

- `BasemapLayerProps`, `BasemapLayerLoadOptions` and `BasemapGlobeConfig`, the props of `BasemapLayer`
- `BasemapStyle`, `BasemapStyleLayer`, `BasemapSource` and `BasemapLoadOptions`, a style before it is resolved
- `ResolvedBasemapStyle` and `ResolvedBasemapStyleLayer`, a style that `resolveBasemapStyle` returned
- `StyleProjection`, `StyleView` and `StyleViewState`, the projection and camera from `getStyleView`

The `/map-style` entry point exports the style types too.

## Example

```ts
import {Deck, _GlobeView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';
import styleJson from '../../../../website/static/mapstyle/deck-light.json';

new Deck({
  // deck.gl 10 uses subdivisions per revolution; 36 matches the former 10° step.
  views: new _GlobeView({resolution: 36}),
  controller: true,
  layers: [
    new BasemapLayer({
      id: 'earth',
      mode: 'globe',
      style: styleJson,
      labels: false
    })
  ]
});
```

For a flat-map reference implementation that avoids globe-specific behavior, see the [BasemapLayer MapView example](/examples/basemap-layers/map-view).
