// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import { parse } from "@loaders.gl/core";
import { MLTLoader, MLTWriter } from "@loaders.gl/tiles/mlt/bundled";
import { encodePMTiles } from "@loaders.gl/tiles/pmtiles/api";
import {
    Binary,
    Field,
    Schema,
    Table,
    Utf8,
    vectorFromArray,
} from "apache-arrow";
import { WebMercatorViewport } from "@deck.gl/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BasemapLayer } from "../src/basemap-layer";
import { getSourceLoadOptions } from "../src/globe-layers";
import { resolveBasemapStyle } from "../src/style-resolver";
import {
    getVectorTileLoaders,
    getVectorTileLoadOptions,
    isMLTSource,
} from "../src/vector-tile-format";

/** The tile worker pool: it takes each task and cannot run it. */
const runTileTask = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../src/fill-worker", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/fill-worker")>()),
    getTileTaskPool: () => ({ run: runTileTask }),
}));

afterEach(() => {
    runTileTask.mockClear();
});

const MLT_SOURCE = {
    type: "vector",
    encoding: "mlt",
    tiles: ["https://example.com/{z}/{x}/{y}.mlt"],
};
const MVT_SOURCE = {
    type: "vector",
    tiles: ["https://example.com/{z}/{x}/{y}.pbf"],
};

/** A WKB point. */
function wkbPoint(x: number, y: number): Uint8Array {
    const view = new DataView(new ArrayBuffer(21));
    view.setUint8(0, 1);
    view.setUint32(1, 1, true);
    view.setFloat64(5, x, true);
    view.setFloat64(13, y, true);
    return new Uint8Array(view.buffer);
}

/** One MLT layer with one point feature, in tile-local coordinates. */
function encodeLayer(name: string, x: number, y: number): Uint8Array {
    const schema = new Schema([
        new Field(
            "geometry",
            new Binary(),
            false,
            new Map([["ARROW:extension:name", "geoarrow.wkb"]]),
        ),
        new Field("kind", new Utf8()),
    ]);
    const table = new Table(schema, {
        geometry: vectorFromArray([wkbPoint(x, y)], new Binary()),
        kind: vectorFromArray([name], new Utf8()),
    });
    return new Uint8Array(
        MLTWriter.encodeSync(table, {
            mlt: { layerName: name, coordinates: "local" },
        }),
    );
}

/** An MLT tile: its layers one after the other. */
function encodeTile(names: string[]): ArrayBuffer {
    const layers = names.map((name, index) =>
        encodeLayer(name, 0.25 * (index + 1), 0.5),
    );
    const tile = new Uint8Array(
        layers.reduce((length, layer) => length + layer.length, 0),
    );
    let offset = 0;
    for (const layer of layers) {
        tile.set(layer, offset);
        offset += layer.length;
    }
    return tile.buffer;
}

/** Decodes `tile` with the MLT loader and `loadOptions`, as the shared vector tilesets do. */
async function decode(tile: ArrayBuffer, loadOptions: any) {
    const table = (await parse(tile, MLTLoader, loadOptions)) as {
        shape: string;
        features: {
            properties: { layerName: string };
            geometry: { coordinates: number[] };
        }[];
    };
    return table;
}

describe("MLT vector sources", () => {
    test('a vector source with encoding "mlt" loads with the MLT loader', () => {
        expect(isMLTSource(MLT_SOURCE)).toBe(true);
        expect(isMLTSource(MVT_SOURCE)).toBe(false);
        expect(isMLTSource({ type: "raster-dem", encoding: "mlt" })).toBe(
            false,
        );
        expect(getVectorTileLoaders(MLT_SOURCE).loaders?.[0].id).toBe("mlt");
        expect(getVectorTileLoaders(MVT_SOURCE)).toEqual({});
    });

    test("MVT sources keep their load options", () => {
        const loadOptions = { mvt: { layers: ["water"] } } as any;
        expect(getVectorTileLoadOptions(MVT_SOURCE, loadOptions, ["poi"])).toBe(
            loadOptions,
        );
        expect(getSourceLoadOptions(undefined, ["poi"], MVT_SOURCE)).toEqual({
            mvt: { layers: ["poi"] },
        });
    });

    test("tiles decode to features in tile-local coordinates, with their source layer", async () => {
        const table = await decode(
            encodeTile(["water", "poi"]),
            getSourceLoadOptions(undefined, null, MLT_SOURCE),
        );
        expect(table.shape).toBe("geojson-table");
        expect(
            table.features.map((feature) => feature.properties.layerName),
        ).toEqual(["water", "poi"]);
        expect(
            table.features.map((feature) => feature.geometry.coordinates),
        ).toEqual([
            [0.25, 0.5],
            [0.5, 0.5],
        ]);
    });

    test("a tile whose URL and content type do not name MLT loads with the MLT loader", async () => {
        const response = new Response(encodeTile(["water"]), {
            headers: { "Content-Type": "application/octet-stream" },
        });
        Object.defineProperty(response, "url", {
            value: "https://example.com/0/0/0",
        });
        const { loaders } = getVectorTileLoaders(MLT_SOURCE);
        const table: any = await parse(
            response,
            loaders as any,
            getSourceLoadOptions(undefined, null, MLT_SOURCE) as any,
        );
        expect(table.features).toHaveLength(1);
    });

    test("tiles decode only the source layers the style draws", async () => {
        const tile = encodeTile(["housenumber", "poi", "water"]);
        const table = await decode(
            tile,
            getSourceLoadOptions(undefined, ["poi", "water"], MLT_SOURCE),
        );
        expect(
            table.features.map((feature) => feature.properties.layerName),
        ).toEqual(["poi", "water"]);
    });

    test("source layers set in loadOptions.mlt.layers are kept", async () => {
        const tile = encodeTile(["housenumber", "poi", "water"]);
        const loadOptions = getSourceLoadOptions(
            { mlt: { layers: ["housenumber"] } } as any,
            ["water"],
            MLT_SOURCE,
        );
        const table = await decode(tile, loadOptions);
        expect(
            table.features.map((feature) => feature.properties.layerName),
        ).toEqual(["housenumber"]);
    });

    test("a map view decodes MLT tiles without the tile worker, which reads MVT only", async () => {
        const { encodeBoxTile } = await import("./fixtures/mvt-test-tile");
        const load = async (source: any, bytes: ArrayBuffer) => {
            const style: any = {
                version: 8,
                sources: { tiles: source },
                layers: [
                    {
                        id: "shapes",
                        type: "fill",
                        source: "tiles",
                        "source-layer": "shapes",
                    },
                ],
            };
            const basemap = new BasemapLayer({
                id: "test",
                style,
                mode: "map",
                fetch: (_url: string, { layer, loadOptions }: any) =>
                    parse(bytes.slice(0), layer.props.loaders[0], loadOptions),
            } as any);
            basemap.initializeState();
            basemap.state.resolvedStyle = style;
            const viewport = new WebMercatorViewport({
                width: 64,
                height: 64,
                zoom: 0,
            });
            basemap.context = { viewport } as any;
            const [layer]: any[] = basemap.renderLayers();
            const tileset = layer.props.data;
            tileset.getTileIndices({
                viewState: viewport,
                minZoom: 0,
                maxZoom: 0,
            });
            const onTileError = vi.fn();
            tileset.subscribe({ onTileError });
            const tile = tileset.getTile({ x: 0, y: 0, z: 0 }, true);
            await vi.waitFor(() => expect(tile.contentState).not.toBe("loading"));
            expect(onTileError).not.toHaveBeenCalled();
            const { content } = tile;
            basemap.finalizeState();
            return content;
        };
        const mlt = await load(MLT_SOURCE, encodeTile(["shapes"]));
        expect(runTileTask).not.toHaveBeenCalled();
        expect(mlt).toHaveLength(1);
        expect(mlt[0].properties.layerName).toBe("shapes");
        // An MVT tile goes to the worker.
        const mvt = await load(
            MVT_SOURCE,
            encodeBoxTile([-40, -20, 40, 20]).slice().buffer as ArrayBuffer,
        );
        expect(runTileTask).toHaveBeenCalledTimes(1);
        expect(mvt).toHaveLength(1);
    });

    test("a PMTiles archive of MLT tiles resolves to an MLT source", async () => {
        const archiveUrl = "https://data.example.com/maps/vector-mlt.pmtiles";
        const archive = new Uint8Array(
            await encodePMTiles(
                [
                    {
                        z: 0,
                        x: 0,
                        y: 0,
                        data: new Uint8Array(encodeTile(["water"])),
                    },
                ],
                {
                    tileType: "mlt",
                    metadata: { vector_layers: [{ id: "water", fields: {} }] },
                },
            ),
        );
        const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
            const range = /^bytes=(\d+)-(\d+)$/.exec(
                new Headers(init?.headers).get("Range") || "",
            );
            if (!range) {
                return new Response(archive.slice());
            }
            const last = Math.min(Number(range[2]), archive.length - 1);
            return new Response(archive.slice(Number(range[1]), last + 1), {
                status: 206,
                headers: {
                    "Content-Range": `bytes ${range[1]}-${last}/${archive.length}`,
                },
            });
        }) as unknown as typeof globalThis.fetch;
        const resolved = await resolveBasemapStyle(
            {
                version: 8,
                sources: {
                    source: { type: "vector", url: `pmtiles://${archiveUrl}` },
                },
                layers: [],
            },
            { fetch },
        );
        expect(resolved.sources.source.encoding).toBe("mlt");
        expect(isMLTSource(resolved.sources.source)).toBe(true);
    });
});
