// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

module.exports = {
  docsSidebar: [
    {
      type: 'category',
      label: 'Overview',
      items: [
        {type: 'doc', id: 'README', label: 'Overview'},
        {type: 'doc', id: 'whats-new', label: "What's new"},
        {type: 'doc', id: 'upgrade-guide', label: 'Upgrade guide'}
      ]
    },
    {
      type: 'category',
      label: 'BasemapLayer',
      items: [
        {type: 'doc', id: 'basemap-layers/README', label: 'Overview'},
        {type: 'doc', id: 'basemap-layers/whats-new', label: "What's new"},
        {type: 'doc', id: 'basemap-layers/developer-guide/get-started', label: 'Get started'},
        {
          type: 'doc',
          id: 'basemap-layers/developer-guide/replace-react-map-gl',
          label: 'Replace react-map-gl and MapLibre'
        },
        {
          type: 'doc',
          id: 'basemap-layers/developer-guide/style-specification-support',
          label: 'Style specification support'
        },
        {
          type: 'category',
          label: 'API reference',
          items: [
            {type: 'doc', id: 'basemap-layers/api-reference/basemap-layer', label: 'BasemapLayer'},
            {type: 'doc', id: 'basemap-layers/api-reference/map-style', label: 'map-style'},
            {
              type: 'doc',
              id: 'basemap-layers/api-reference/map-style-loader',
              label: 'MapStyleLoader'
            }
          ]
        }
      ]
    },
    {
      type: 'category',
      label: 'Developer guide',
      items: [
        'get-started/getting-started',
        'developer-guide/working-with-ai',
        'developer-guide/architecture',
        'developer-guide/roadmap',
        'developer-guide/maplibre-layers-proposal',
        'developer-guide/map-logic',
        'developer-guide/view-integration',
        'developer-guide/projection-conventions',
        'developer-guide/projected-basemaps',
        'developer-guide/visgl-conformance',
        'developer-guide/tile-providers',
        'developer-guide/tile-loading',
        'developer-guide/terrain',
        'developer-guide/bundling',
        {type: 'doc', id: 'developer-guide/legacy-concepts', label: 'Tangram concepts'}
      ]
    },
    {
      type: 'category',
      label: 'Contributor guide',
      items: [
        'contributor-guide/development',
        'contributor-guide/monorepo',
        'contributor-guide/licensing',
        'contributor-guide/release'
      ]
    },
    {
      type: 'category',
      label: 'API reference',
      items: [
        {
          type: 'category',
          label: '@tangram.gl/tangram-renderer',
          items: [
            {
              type: 'doc',
              id: 'api-reference/tangram-renderer',
              label: 'Package overview'
            },
            {type: 'doc', id: 'api-reference/classic-api', label: 'Classic Tangram API'},
            {type: 'doc', id: 'api-reference/scene', label: 'Scene API'},
            {type: 'doc', id: 'api-reference/renderer', label: 'Renderer API'},
            {type: 'doc', id: 'api-reference/host-frame', label: 'HostFrame API'},
            {type: 'doc', id: 'api-reference/shader-modules', label: 'Experimental shader modules'},
            {
              type: 'category',
              label: 'Map utilities',
              collapsed: false,
              link: {type: 'doc', id: 'api-reference/map-logic'},
              items: [
                'api-reference/map-logic/label-placement',
                'api-reference/map-logic/label-identity',
                'api-reference/map-logic/screen-bounds',
                'api-reference/map-logic/tile-build-queue',
                'api-reference/map-logic/tile-residency',
                'api-reference/map-logic/tile-cache-policy',
                'api-reference/map-logic/terrain-data',
                'api-reference/map-logic/triangle-query-index'
              ]
            },
            {type: 'doc', id: 'api-reference/styling', label: 'Styling reference'}
          ]
        },
        {
          type: 'category',
          label: '@tangram.gl/tangram-layers',
          items: [
            {
              type: 'doc',
              id: 'api-reference/tangram-layers',
              label: 'Package overview'
            },
            {type: 'doc', id: 'api-reference/tangram-layer', label: 'TangramLayer API'},
            {type: 'doc', id: 'api-reference/globe-terrain-layer', label: 'Experimental globe terrain'},
            {
              type: 'doc',
              id: 'api-reference/webxr-presentation',
              label: 'Experimental WebXR API'
            }
          ]
        }
      ]
    }
  ]
};
