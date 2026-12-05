{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# Replace react-map-gl and MapLibre with BasemapLayer

Many deck.gl apps draw their basemap with MapLibre GL JS, through react-map-gl or
`MapboxOverlay`. This guide tells how to draw the basemap with `BasemapLayer` instead.
`BasemapLayer` reads the same style and draws it with deck.gl layers.

## Why

With react-map-gl or `MapboxOverlay`, the app has two renderers. MapLibre has a map
with its own camera. deck.gl has a view with its own camera. The app must keep the
two cameras in sync.

The two cameras can disagree. For example, the default `maxPitch` of a MapLibre map
is 60. A deck.gl `MapController` allows more when the view state sets a larger
`maxPitch`. Above a pitch of 60, MapLibre stops at 60 and deck.gl does not. The
basemap and the deck.gl layers then drift apart.

With `BasemapLayer`, the basemap is a deck.gl layer. There is only the deck.gl view
and the deck.gl controller. There is no second camera to sync. The app also loads
one rendering library, not two, and uses one canvas.

## Before and after in React

A typical react-map-gl app puts a MapLibre `Map` in `DeckGL`:

```tsx
import {DeckGL} from '@deck.gl/react';
import {ScatterplotLayer} from '@deck.gl/layers';
import {Map} from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';

const INITIAL_VIEW_STATE = {longitude: -122.4194, latitude: 37.7749, zoom: 12};

const points = new ScatterplotLayer<{position: [number, number]}>({
  id: 'points',
  data: [{position: [-122.4194, 37.7749]}],
  getPosition: d => d.position,
  getRadius: 100
});

export function App() {
  return (
    <DeckGL initialViewState={INITIAL_VIEW_STATE} controller layers={[points]}>
      <Map mapStyle="https://tiles.openfreemap.org/styles/liberty" />
    </DeckGL>
  );
}
```

To replace the `Map`:

1. Remove the `Map` element and its imports.
2. Remove `react-map-gl` and `maplibre-gl` from the dependencies.
3. Add a `BasemapLayer` as the first layer of the `layers` array.
4. Give the `mapStyle` value to the `style` prop of `BasemapLayer`.

```tsx
import {DeckGL} from '@deck.gl/react';
import {ScatterplotLayer} from '@deck.gl/layers';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

const INITIAL_VIEW_STATE = {longitude: -122.4194, latitude: 37.7749, zoom: 12};

const basemap = new BasemapLayer({
  id: 'basemap',
  style: 'https://tiles.openfreemap.org/styles/liberty'
});

const points = new ScatterplotLayer<{position: [number, number]}>({
  id: 'points',
  data: [{position: [-122.4194, 37.7749]}],
  getPosition: d => d.position,
  getRadius: 100
});

export function App() {
  return <DeckGL initialViewState={INITIAL_VIEW_STATE} controller layers={[basemap, points]} />;
}
```

deck.gl draws the layers in array order. Put the basemap first, so that it draws
under the app's layers. To draw app layers between two layers of the style, use the
[`insertLayers`](../api-reference/basemap-layer.md#insertlayers) prop.

`BasemapLayer` uses deck.gl 10. The `DeckGL` component above comes from
`@deck.gl/react` 10. See [Get started](./get-started.md) for the peer dependencies.

### Props

| react-map-gl or MapLibre                              | With `BasemapLayer`                                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `mapStyle` (react-map-gl), `style` (MapLibre)         | The [`style`](../api-reference/basemap-layer.md#style) prop: a URL, a style object or a resolved style.   |
| `initialViewState` on `DeckGL`                        | No change. deck.gl owns the view state.                                                                  |
| `center: [longitude, latitude]` (MapLibre)            | `longitude` and `latitude` in the deck.gl view state.                                                    |
| `zoom`, `pitch`, `bearing`, `minZoom`, `maxZoom`      | The same names in the deck.gl view state.                                                                |
| `maxPitch`, `minPitch`                                | The same names in the deck.gl view state. There is no MapLibre limit.                                    |
| `transformRequest`                                    | The [`transformRequest`](../api-reference/basemap-layer.md#transformrequest) prop.                       |
| `attributionControl`                                  | The [`onAttributionChange`](../api-reference/basemap-layer.md#onattributionchange) prop. See below.     |
| `projection: 'globe'`                                 | A deck.gl `_GlobeView`. See [Globe](#globe).                                                             |

### Attribution

MapLibre shows the attribution of the style's sources in a control. `BasemapLayer`
does not draw an attribution control. It calls `onAttributionChange` with the
attribution strings of the sources that it draws. The app must show them.

The strings are HTML from the tile provider, and `BasemapLayer` does not sanitize
them. Do not put them in the page as HTML. This example shows them as plain text:

```tsx
import {useMemo, useState} from 'react';
import {DeckGL} from '@deck.gl/react';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

const INITIAL_VIEW_STATE = {longitude: -122.4194, latitude: 37.7749, zoom: 12};

function toText(html: string): string {
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
}

export function App() {
  const [attributions, setAttributions] = useState<string[]>([]);
  const basemap = useMemo(
    () =>
      new BasemapLayer({
        id: 'basemap',
        style: 'https://tiles.openfreemap.org/styles/liberty',
        onAttributionChange: setAttributions
      }),
    []
  );
  return (
    <>
      <DeckGL initialViewState={INITIAL_VIEW_STATE} controller layers={[basemap]} />
      <div className="attribution">{attributions.map(toText).join(' | ')}</div>
    </>
  );
}
```

To keep the provider links, copy only `http:` and `https:` links into new elements.
The repository's `examples/classic/app/attribution.js` does this.

## Before and after without React

A typical non-React app adds deck.gl to a MapLibre map with `MapboxOverlay`:

```ts
import {MapboxOverlay} from '@deck.gl/mapbox';
import {ScatterplotLayer} from '@deck.gl/layers';
import {Map as MapLibreMap} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const points = new ScatterplotLayer<{position: [number, number]}>({
  id: 'points',
  data: [{position: [-122.4194, 37.7749]}],
  getPosition: d => d.position,
  getRadius: 100
});

const map = new MapLibreMap({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [-122.4194, 37.7749],
  zoom: 12
});
map.addControl(new MapboxOverlay({interleaved: true, layers: [points]}));
```

With `BasemapLayer`, use a plain `Deck`. The MapLibre camera options go into the
deck.gl view state:

```ts
import {Deck} from '@deck.gl/core';
import {ScatterplotLayer} from '@deck.gl/layers';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

const points = new ScatterplotLayer<{position: [number, number]}>({
  id: 'points',
  data: [{position: [-122.4194, 37.7749]}],
  getPosition: d => d.position,
  getRadius: 100
});

new Deck({
  parent: document.getElementById('map') as HTMLDivElement,
  initialViewState: {longitude: -122.4194, latitude: 37.7749, zoom: 12},
  controller: true,
  layers: [
    new BasemapLayer({
      id: 'basemap',
      style: 'https://tiles.openfreemap.org/styles/liberty'
    }),
    points
  ]
});
```

## Globe

MapLibre selects a globe with its projection. With `BasemapLayer`, the deck.gl
view selects it. Draw the layer in a deck.gl `_GlobeView`. The layer reads the
globe from the viewport, so it needs no extra prop. See the
[`mode`](../api-reference/basemap-layer.md#mode) prop.

```ts
import {Deck, _GlobeView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

new Deck({
  views: new _GlobeView({resolution: 36}),
  initialViewState: {longitude: 0, latitude: 20, zoom: 1},
  controller: true,
  layers: [
    new BasemapLayer({
      id: 'basemap',
      style: 'https://tiles.openfreemap.org/styles/liberty'
    })
  ]
});
```

## What is different

`BasemapLayer` supports a subset of the style specification. Some style
properties are approximations, and some are not supported. Read
[style specification support](./style-specification-support.md) before you
replace a basemap.

There is no MapLibre `Map` object, so the MapLibre map API does not exist. This
table gives the replacement where one exists:

| MapLibre                                     | With `BasemapLayer`                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `map.on('style.load')`                       | The [`onStyleLoad`](../api-reference/basemap-layer.md#onstyleload) prop.                                                                                |
| `map.on('idle')`                             | The [`onViewportLoad`](../api-reference/basemap-layer.md#onviewportload) prop.                                                                          |
| `map.on('error')`                            | The [`onError`](../api-reference/basemap-layer.md#onerror) prop.                                                                                        |
| `map.on('move')`                             | The `onViewStateChange` prop of `Deck`.                                                                                                                 |
| `map.on('click')`, `map.on('mousemove')`     | The `onClick` and `onHover` props of `Deck` or of the layer.                                                                                            |
| `map.queryRenderedFeatures()`                | Set `pickable: true`. Use `deck.pickObject()` or `deck.pickObjects()`. The picking info has a `basemapFeature` field. See [Picking](../api-reference/basemap-layer.md#picking). |
| `map.querySourceFeatures()`                  | The [`querySourceFeatures()`](../api-reference/basemap-layer.md#querysourcefeaturessourceid-options) method of the layer.                               |
| `map.setStyle()`                             | Give a new value to the `style` prop.                                                                                                                   |
| `map.setFeatureState()`                      | The [`featureState`](../api-reference/basemap-layer.md#featurestate) prop.                                                                              |
| `map.addLayer(layer, beforeId)`              | The [`insertLayers`](../api-reference/basemap-layer.md#insertlayers) prop, with deck.gl layers.                                                         |
| `addProtocol()`                              | [`registerBasemapProtocol()`](../api-reference/basemap-layer.md#registerbasemapprotocolscheme-handler).                                                  |
| `NavigationControl`, `FullscreenControl`     | deck.gl widgets from `@deck.gl/widgets`, for example `ZoomWidget`, `CompassWidget` and `FullscreenWidget`.                                              |
| `AttributionControl`                         | The `onAttributionChange` prop. The app shows the text. See [Attribution](#attribution).                                                               |
| `Marker`, `Popup`                            | This package has no markers or popups. Draw markers with deck.gl layers. Show text on hover with the `getTooltip` prop of `Deck`.                       |

Other MapLibre map methods, controls and events have no replacement in this package.
