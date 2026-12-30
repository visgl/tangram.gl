<!--
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
-->

# `map-style` Export

The map-style helpers are exported from the separate package entrypoint:

```ts
import {
  BasemapStyleSchema,
  filterFeatures,
  findFeaturesStyledByLayer,
  MapStyleLoader,
  parseProperties,
  isResolvedBasemapStyle,
  resolveBasemapStyle,
  getStyleView,
  ResolvedBasemapStyleSchema
} from '@tangram.gl/basemap-layers/map-style';
```

This entrypoint is intentionally separate from the runtime `@tangram.gl/basemap-layers` export.

Use `@tangram.gl/basemap-layers/map-style` when you want map-style validation, resolution, loaders.gl integration, or pure style-expression helpers without constructing `BasemapLayer`.

## Exports

- `filterFeatures`
- `findFeaturesStyledByLayer`
- `parseProperties`
- `resolveBasemapStyle`
- `getStyleView`
- `isResolvedBasemapStyle`
- `MapStyleLoader`
- `BasemapSourceSchema`
- `BasemapStyleLayerSchema`
- `BasemapStyleSchema`
- `ResolvedBasemapStyleSchema`

## Zod Schemas

The Zod schemas validate the public map-style data structures and provide strongly typed parsed output:

- `BasemapSourceSchema`
- `BasemapStyleLayerSchema`
- `BasemapStyleSchema`
- `ResolvedBasemapStyleSchema`

```ts
const parsed = BasemapStyleSchema.parse(styleJson);
```

`BasemapStyleLayerSchema` accepts ordinary layers with a concrete `type` and legacy Mapbox
`ref` layers that inherit structural render properties from another layer. Resolved styles
always contain concrete layer types.

Use `ResolvedBasemapStyleSchema` when validating the result of `resolveBasemapStyle` or `MapStyleLoader`.

## `isResolvedBasemapStyle(style)`

Returns `true` for a style that `resolveBasemapStyle` or `MapStyleLoader` returned. `BasemapLayer` draws such a style without resolving it again. The mark is not a field of the style: a copy of a resolved style returns `false`.

## `filterFeatures({features, filter, globalProperties})`

Applies a Mapbox style-spec filter expression to a feature array. A `filter` of `true` returns all features, and `false` returns none.

Use this when you already have decoded features and want to apply a style-layer filter expression in user space.

## `findFeaturesStyledByLayer({features, layer, globalProperties})`

Looks up features for a specific `source` and `source-layer` combination and then applies the style layer's filter. When the style layer has no `filter`, all features of that source layer are returned.

This helper expects features grouped as:

```ts
{
  [sourceName]: {
    [sourceLayerName]: Feature[]
  }
}
```

## `parseProperties(layer, globalProperties)`

Evaluates the paint properties for a style layer at the requested zoom level and returns them as plain JavaScript values.

This is useful when you want to interpret style expressions without rendering through `BasemapLayer`.

## `resolveBasemapStyle(style, loadOptions?)`

Resolves a style URL or in-memory style document into a fully normalized style definition:

- validates the input style shape
- fetches the top-level style document when given a URL
- resolves TileJSON-backed sources
- fetches the data of GeoJSON sources whose `data` is a URL, through the same `fetch` and `fetchOptions`; if it cannot be fetched, a warning is logged and the source's layers are skipped
- normalizes relative URLs against the style URL or provided `baseUrl`
- dereferences legacy Mapbox `ref` layers before output validation
- returns a `ResolvedBasemapStyle`, marked as resolved: `BasemapLayer` draws it without resolving it again

If you want a loaders.gl-compatible wrapper around the same behavior, use [`MapStyleLoader`](./map-style-loader).

## `getStyleView(style)`

Reads a style object's projection and initial camera. See [`getStyleView` in the `BasemapLayer` API reference](./basemap-layer#getstyleviewstyle) for the view selection rules and an example.
