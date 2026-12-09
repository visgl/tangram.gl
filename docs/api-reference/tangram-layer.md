{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# TangramLayer

![webgpu](https://img.shields.io/badge/webgpu-supported-blue.svg?style=flat-square)
![webgl2](https://img.shields.io/badge/webgl2-supported-blue.svg?style=flat-square)

import DeckExample from '@site/src/components/DeckExample';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

<DeckExample
  viewMode="mapPerspective"
  title="TangramLayer"
  description="A Tangram vector basemap rendered in deck.gl's active device and render pass. Blue landmarks and the orange path are deck.gl overlay layers."
/>

`TangramLayer` renders a [Tangram scene](./styling.md) as a deck.gl basemap. deck.gl owns
the view, controller, canvas, luma.gl device, render pass, and frame scheduling; Tangram owns
the scene, vector-tile loading, styling, labels, and GPU resources used by the basemap.

Place `TangramLayer` before overlay layers so that deck.gl draws overlays on top of the
basemap.

<Tabs groupId="language">
  <TabItem value="js" label="JavaScript">

```js
import {Deck, MapView} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import {TangramLayer} from '@tangram.gl/tangram-layers';

const scene = {
  sources: {
    basemap: {
      type: 'MVT',
      tilejson: 'https://tiles.openfreemap.org/planet',
      tile_size: 512,
      max_zoom: 14
    }
  },
  layers: {
    basemap: {
      data: {source: 'basemap', layer: 'water'},
      draw: {polygons: {order: 0, color: '#388ab3'}}
    }
  }
};

const basemap = new TangramLayer({
  id: 'tangram-basemap',
  scene,
  onSceneError: error => console.error(error)
});

new Deck({
  views: new MapView({controller: true}),
  initialViewState: {
    longitude: -74.0098,
    latitude: 40.7053,
    zoom: 14,
    pitch: 35,
    bearing: -20
  },
  controller: true,
  layers: [
    basemap,
    new PathLayer({
      id: 'route',
      data: [{path: [[-74.0134, 40.7127], [-73.9969, 40.7061]]}],
      getPath: d => d.path,
      getColor: [255, 128, 0],
      getWidth: 5,
      widthUnits: 'pixels'
    })
  ]
});
```

  </TabItem>
  <TabItem value="ts" label="TypeScript">

```ts
import {Deck, MapView} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import {TangramLayer} from '@tangram.gl/tangram-layers';
import type {SceneDefinition} from '@tangram.gl/tangram-renderer';

type Route = {
  path: [longitude: number, latitude: number][];
};

const scene: SceneDefinition = {
  sources: {
    basemap: {
      type: 'MVT',
      tilejson: 'https://tiles.openfreemap.org/planet',
      tile_size: 512,
      max_zoom: 14
    }
  },
  layers: {
    basemap: {
      data: {source: 'basemap', layer: 'water'},
      draw: {polygons: {order: 0, color: '#388ab3'}}
    }
  }
};

const basemap = new TangramLayer({
  id: 'tangram-basemap',
  scene,
  onSceneError: (error: Error) => console.error(error)
});

new Deck({
  views: new MapView({controller: true}),
  initialViewState: {
    longitude: -74.0098,
    latitude: 40.7053,
    zoom: 14,
    pitch: 35,
    bearing: -20
  },
  controller: true,
  layers: [
    basemap,
    new PathLayer<Route>({
      id: 'route',
      data: [{path: [[-74.0134, 40.7127], [-73.9969, 40.7061]]}],
      getPath: route => route.path,
      getColor: [255, 128, 0],
      getWidth: 5,
      widthUnits: 'pixels'
    })
  ]
});
```

  </TabItem>
  <TabItem value="react" label="React">

```tsx
import React, {useMemo} from 'react';
import DeckGL from '@deck.gl/react';
import {MapView} from '@deck.gl/core';
import {TangramLayer} from '@tangram.gl/tangram-layers';

const INITIAL_VIEW_STATE = {
  longitude: -74.0098,
  latitude: 40.7053,
  zoom: 14,
  pitch: 35,
  bearing: -20
};

const SCENE = {
  sources: {
    basemap: {
      type: 'MVT',
      tilejson: 'https://tiles.openfreemap.org/planet',
      tile_size: 512,
      max_zoom: 14
    }
  },
  layers: {
    basemap: {
      data: {source: 'basemap', layer: 'water'},
      draw: {polygons: {order: 0, color: '#388ab3'}}
    }
  }
};

export function App() {
  const layers = useMemo(
    () => [
      new TangramLayer({
        id: 'tangram-basemap',
        scene: SCENE,
        onSceneError: (error: Error) => console.error(error)
      })
    ],
    []
  );

  return (
    <DeckGL
      views={new MapView({controller: true})}
      initialViewState={INITIAL_VIEW_STATE}
      controller
      layers={layers}
    />
  );
}
```

  </TabItem>
</Tabs>

These minimal scenes draw only OpenFreeMap water polygons. Use the embedded
example's scene for streets and buildings. In an application, handle
`onAttributionChange` and display safe linked credits; retrieving TileJSON does
not display attribution. See [provider requirements](../developer-guide/tile-providers.md).

## Installation

The alpha packages are on npm under the `beta` tag: `npm install @tangram.gl/tangram-layers@beta`. To run an example
or a local app from a clone of the repository, install and build the workspace first:

```bash
git clone https://github.com/visgl/tangram.gl.git
cd tangram.gl
yarn install
yarn build
```

```js
import {TangramLayer} from '@tangram.gl/tangram-layers';

new TangramLayer({...props});
```

`TangramLayer` is an ES module; it does not provide a script-tag build.

## Properties

Inherits from all deck.gl [Base Layer](https://deck.gl/docs/api-reference/core/layer)
properties. The properties below are specific to `TangramLayer`.

### Scene

#### `scene` (string | object, required) {/* #scene */}

The Tangram scene to load. It may be:

- a URL to a YAML or JSON scene; or
- a parsed scene configuration object.

To compose multiple scene files, use Tangram's `import` property from one root scene.

Changing the `scene` reference destroys the current Tangram renderer and creates a new one.
Keep an object-valued scene stable between React renders (for example, define it outside the
component or memoize it).

#### `sceneBasePath` (string, optional) {/* #scenebasepath */}

* Default: `null`

Base URL used to resolve relative scene imports, textures, fonts, and data sources. Set this when
an object-valued scene contains relative URLs, or when a scene URL should resolve assets from a
different directory.

Changing `sceneBasePath` reloads the scene in a new renderer.

#### `apiKey` (string, optional) {/* #apikey */}

* Default: `null`

Runtime Nextzen API key. Before scene loading completes, the layer adds the key to every source
whose URL uses `nextzen.org`. The key is not written back to the source scene file.

Changing `apiKey` reloads the scene in a new renderer. Applications that do not use Nextzen
should omit this property.

### Projection engine

#### `projectionEngine` (ProjectionEngine, optional) {/* #projectionengine */}

* Default: omitted (the layer normalizes its internal `null` default to `undefined`)

An optional caller-owned math.gl `ProjectionEngine` factory. Forwarded to the
renderer and used by the opt-in `ProjectedBasemapLayer` for CPU-projected ground
meshes. Ordinary `MapView`, `GlobeView`, and `FirstPersonView` camera projection
is unchanged; this property does not enable arbitrary CRS camera views.

The engine must implement `createProjection` and `createProjectionAsync`, not
represent a single `ProjectionTransform`. Only the requested CRS pairs are
compiled. Keep its identity stable across layer updates. Changing or removing
the engine recreates the renderer and workers; changing `projectedProjection`
with the same engine retains decoded tiles and compiled transforms.

No engine instance or factory functions are serialized into workers. Refined
mesh coordinates are transferred in one batch per mesh to the host and projected
there. This adds a host round trip and main-thread work. The engine is never
mutated or disposed by Tangram. See
[engine injection](../developer-guide/projected-basemaps.md#injecting-a-projection-engine)
for registration, units, worker setup, and limitations.

#### `projectionEngineExecution` (ProjectionExecutionOptions, optional) {/* #projectionengineexecution */}

* Default: omitted (`maxBatchPositions: 4096`)

An immutable host-execution policy for injected CPU projection kernels. Set
`{maxBatchPositions: number}` to limit synchronous calls to 1–65,536 coordinate
pairs; larger requests yield to a browser task between chunks. Keep the object
identity stable: replacing or removing it recreates the renderer and workers.
This does not limit buffer allocation, worker refinement or tile loading, and
does not affect worker-local kernels when `projectionEngine` is omitted. See
[cooperative host execution](../developer-guide/projected-basemaps.md#cooperative-host-execution).

### Callbacks

#### `onSceneLoad` (function, optional) {/* #onsceneload */}

* Default: `() => {}`

Called once after the Tangram scene finishes loading:

```ts
(scene: Scene) => void
```

The callback receives the renderer-owned Tangram [`Scene`](./scene.md). At this point
`layer.isLoaded` is `true`, but visible tiles and source metadata may still be loading.

#### `onSceneError` (function, optional) {/* #onsceneerror */}

* Default: `() => {}`

Called when scene loading or rendering reports an error:

```ts
(error: Error, scene: Scene | null) => void
```

The same error is also forwarded through deck.gl's layer error handling. Use this callback for
application-specific status UI or logging.

#### `onAttributionChange` (function, optional) {/* #onattributionchange */}

* Default: no-op

Called with `(credits: string[], scene: Scene)` after scene loading and source
updates, once TileJSON attribution is available. Results from disposed layers
or superseded metadata requests are ignored. Credits are deduplicated provider
HTML, **not sanitized DOM content**. Display safe linked text in your map UI;
TangramLayer does not mount an attribution control. Metadata failures are sent
to `onSceneError` without making an otherwise renderable scene fatal.

See [attribution requirements and safe presentation](../developer-guide/tile-providers.md).

### Tile loading and resources

#### `maxConcurrentTileLoadsPerWorker` (number, optional) {/* #maxconcurrenttileloadsperworker */}

- Default: `null` (unlimited shared source loading).

Positive safe integer forwarded when creating the renderer. Limits unique shared
built-in source acquisitions independently in each worker, not HTTP requests or
scene-wide mesh builds. Duplicate data consumers use one slot. Custom hooks,
alternate providers/decoders and external-script workers retain legacy loading.
Changing this prop recreates the scene and worker pool; unlike `tileResources`,
it is not a per-frame policy. See [source-load scheduling and diagnostics](./renderer.md#maxconcurrenttileloadsperworker).

#### `tileResources` (object, optional) {/* #tileresources */}

- Default: `null` (legacy unlimited scheduling/cache policy).

Passes shared `maxConcurrentBuilds`, `maxCachedTiles` and `maxCachedMeshBytes`
limits into the renderer's [tile resource policy](./host-frame.md#tileresources).
For example, `{maxConcurrentBuilds: 8, maxCachedTiles: 64}` limits worker build
concurrency and completed off-screen cache entries without evicting visible tiles,
proxy ancestors or pinned globe fallback. Mesh-byte caps do not include textures
or total GPU memory. These settings change resource scheduling, not style zoom or
camera matrices.

### Globe visibility

#### `globePreloadZoom` (number, optional) {/* #globepreloadzoom */}

- Default: `null` (disabled)

Globally preload and retain a coarse data level for GlobeView rotation. Use `2`
for up to 16 coordinates per geometry source, or `3` for up to 64. Values must be
integers from `0` to `3`; the actual preload level cannot exceed current data detail.
The GlobeView and WebXR globe examples enable level `2`.

Ready coarse geometry fills clipped regions while visible detail loads, preserving
the scene's style zoom. Fallback labels and feature picks are suppressed. This
does not fetch high-resolution tiles for the entire world, and sources without a
supported coarse level are skipped. See [HostFrame](./host-frame.md#globepreloadzoom)
for lifecycle and resource limits. This prop is ignored outside GlobeView.

#### `globeMaxElevation` (number, optional) {/* #globemaxelevation */}

* Default: `null` (unknown)

Conservative maximum rendered height above the globe reference sphere, in
geographic meters. Include terrain, extrusion, offsets and shader displacement.
Only applies to GlobeView; it is not camera altitude. A finite non-negative bound
enables elevation-aware horizon rejection. Explicit `0` declares surface-only
content. Unknown height disables horizon rejection within the geographic
candidate bounds, potentially retaining more tiles.

#### `globeVisibleBounds` (array, optional) {/* #globevisiblebounds */}

* Default: `null`

Optional `[west, south, east, north]` footprint enclosing ground and elevated
content. Without an override, the adapter uses deck.gl's ground-level
`viewport.getBounds({z: 0})`; that is not a complete elevated-frustum footprint.
Use a conservative override when elevated content extends outside those bounds.
`globeMaxElevation` changes horizon rejection, not the geographic rectangle.
Changing either property updates visibility without reloading the scene.

### First-person visibility

#### `firstPersonMaxGroundExtent` (number, optional) {/* #firstpersonmaxgroundextent */}

* Default: `20000`

Positive finite east/north extent from the eye, per axis, in local geographic
meters. Applies only to FirstPersonView. The adapter intersects the finite camera
frustum with the declared elevation range (ground only by default), then clips it to this eye-centered square. The camera's
near and far planes remain authoritative. Horizon-crossing views no longer
require every screen corner to hit ground, while fully sky-facing views supply
explicit empty visibility. Camera matrices and Tangram shaders are unchanged.

The footprint determines the current tile/style zoom estimate; this is not yet
screen-space-error LOD. Changing the extent updates visibility without reloading the scene.

#### `firstPersonElevationRange` (array, optional) {/* #firstpersonelevationrange */}

* Default: `[0, 0]`

Conservative `[minimum, maximum]` physical heights in meters, both finite and
ordered. For example, `[0, 1500]` retains buildings whose ground footprints are
outside a sky-facing frustum. Negative heights are allowed. Horizontal bounds
remain clipped by `firstPersonMaxGroundExtent`; the camera matrices are unchanged.
The range affects tile candidates and the footprint-based zoom estimate, not
terrain intersection, occlusion, or geometry height. Declare the complete height
range of your content. Changing it updates visibility without reloading sources.

`getFirstPersonViewFrame(viewport, {elevationRange: [0, 1500]})` exposes the same
policy. `WebXRFirstPersonView` accepts `firstPersonElevationRange` and applies it
to each actual eye camera before the renderer unions their visibility.
First-person pitch supports the full `[-90, 90]` range, including upward-looking
cameras; the ordinary MapView pitch contract remains unchanged.

### `terrain` and `terrainExaggeration` (experimental)

`terrain` accepts `TerrainDrapingOptions`: immutable physical-height grids and
worker preparation limits. Omission keeps the flat basemap path. Keep the options
object stable until grids change. Updates retain the renderer and decoded source
cache; toggling draping recreates shader/layout resources.

`terrainExaggeration` is a finite `[0, 1000]` multiplier, default **1**. It affects
only GPU displacement, with additional rejection if negative heights would
invert the globe. It changes the layer's next draped ground snapshot, but never
physical source heights or separately supplied host terrain surfaces.
`layer.getTerrainDrapingStatistics()` reports resident preparation cost, or
`undefined` without a live renderer. Configure conservative
`firstPersonElevationRange` / `globeMaxElevation` for displaced content; the
height field does not automatically expand view-selection bounds.

See [terrain integration](../developer-guide/terrain.md#worker-side-basemap-draping)
for worker refinement, temporal morphing and missing-data behavior. CPU-projected
basemaps and custom position/width blocks are currently unsupported. Roads use a local
tangent-plane width correction. `terrain.querySurfaceStyles` optionally retains
the final ground raster triangles for matching physical queries.

`terrainResourceBudget` optionally borrows an application-owned
[`TerrainResourceBudget`](./map-logic/terrain-data.md#error-envelopes-and-admission)
shared with terrain acquisition. It is captured at renderer creation; changing its
identity recreates the renderer. The pool does not own the caller's sources or GPU
device. `terrain.maxResidentMeshBytes` separately caps incumbent-plus-staged
draw/query arrays and estimated GPU buffer copies before replacement uploads.
Textures, driver overhead and externally retained snapshots are not implied.

### Inherited presentation properties

The following inherited deck.gl properties are particularly relevant:

- `id` identifies the layer and should be stable and unique.
- `visible: false` skips basemap rendering without destroying the loaded scene.
- `opacity: 0` skips basemap rendering. Fractional opacity is not yet applied to Tangram's color
  output; use Tangram scene styling when translucent basemap output is required.

## Members

### `isLoaded` (boolean, read-only) {/* #isloaded */}

`true` after the current scene has loaded successfully and before the layer is finalized. deck.gl
uses this getter when determining whether all layers are ready.

## Supported views and devices

| deck.gl view | Status | Notes |
| --- | --- | --- |
| `MapView` | Supported | Flat and perspective Web Mercator cameras are supported. |
| `GlobeView` | Experimental | Tangram tile geometry is projected onto deck.gl's globe. |
| `FirstPersonView` | Experimental | Bounded finite-frustum intersections support horizon and sky-facing flat-ground views. |

Coarse globe polygon, road and raster meshes are refined once per tile, then
shared by stereo eyes and reused during camera motion. Planar mesh data is
unchanged. Globe styles cannot use post-projection `position` shader blocks or
unknown varying custom attributes. Height-aware horizon rejection requires an
explicit scene bound; automatic elevated footprints and LOD seams remain
experimental. See [view integration](../developer-guide/view-integration.md#3-make-coarse-globe-geometry-follow-the-sphere)
for limits, memory costs and remaining work.

The layer supports deck.gl's WebGL 2 and WebGPU devices. One deck.gl viewport is supported per
layer. Multi-view and stereoscopic rendering use the lower-level [`HostFrame`](./host-frame.md)
and [experimental WebXR presentation API](./webxr-presentation.md) instead of `TangramLayer`.

## Remarks

### Layer order and depth

Use `TangramLayer` as the first layer in the `layers` array. With WebGL, Tangram preserves its
color output and then clears its internal depth and stencil state before later deck.gl layers
render. With WebGPU, Tangram and subsequent layers share the host render pass's depth attachment,
so normal depth testing applies across the basemap and overlays.

### Animation

Scenes with `scene.animated: true` request new deck.gl frames even when the camera is stationary.
This keeps shader effects such as TRON traffic moving without an application animation loop.

### Scene identity and lifecycle

The layer owns the Tangram renderer and all scene GPU resources that it creates. It destroys them
when the layer is finalized or a creation-time property changes: `scene`,
`sceneBasePath`, `apiKey`, `projectionEngine`, `projectionEngineExecution`, or
`maxConcurrentTileLoadsPerWorker`. Keep object identities stable to retain caches.
The deck-owned device, canvas, and render pass are never destroyed by `TangramLayer`.

### Picking

Tangram features are not exposed through deck.gl's synchronous picking API.
Overlay layers remain fully pickable. For Tangram draws marked `interactive: true`,
use the asynchronous layer query while continuing to render:

```typescript
const result = await layer.getFeatureAt({x, y}, {
  coordinateSpace: 'canvas', // full-target CSS pixels; default is active-view-local
  radius: 6
});
```

An explicit `renderViewId` selects another eye's local pixels. Canvas routing and
independent per-eye GPU targets are also available directly through
[`Renderer.getFeatureAt`](./renderer.md#getfeatureatpixel-options).
This does not perform spatial ray/terrain picking.

For a synchronous terrain intersection use `layer.getTerrainAt({x, y}, surface, options)`
with an explicit [`TerrainSurface`](./renderer.md#getterrainatpixel-surface-options),
or omit `surface` to query the last admitted draped ground. Configure
`terrain.querySurfaceStyles: ['ground']` for the ground raster style. Capture
`layer.getDrapedTerrainSurface()` for geographic elevation/clearance probes using
the same final topology, temporal blend and physical heights as drawing.
It returns the nearest triangle's geographic coordinate, normal and eye, or `null`
for a miss or an uninitialized, loading, failed or disposed layer. Once loaded,
the renderer requires a submitted frame. Canvas/eye routing is identical to the feature
query; terrain queries do not need subsequent draws. Terrain must use the current
Mercator or Globe coordinate convention and camera clipping. This does not load
or render terrain by itself, infer ground from buildings or roads, or provide deck.gl picking.

## Source

- [Interactive MapView example](../../examples/deck)
- [`TangramLayer` source](https://github.com/visgl/tangram.gl/blob/master/modules/tangram-layers/src/tangram-layer.ts)
