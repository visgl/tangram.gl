// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import { MapView } from "@deck.gl/core";
import { MLTWriter } from "@loaders.gl/tiles/mlt/bundled";
import { webgl2Adapter } from "@luma.gl/core/webgl";
import { Binary, Field, Schema, Table, vectorFromArray } from "apache-arrow";
import { expect, test } from "vitest";
import { BasemapLayer } from "../src/basemap-layer";
import { FixtureDeck } from "./fixture-deck";
import { createStableFrameWait } from "./stable-frame";

const SIZE = 256;

/** A WKB polygon with one ring. */
function wkbPolygon(ring: number[][]): Uint8Array {
    const view = new DataView(new ArrayBuffer(13 + 16 * ring.length));
    view.setUint8(0, 1);
    view.setUint32(1, 3, true);
    view.setUint32(5, 1, true);
    view.setUint32(9, ring.length, true);
    ring.flat().forEach((value, index) =>
        view.setFloat64(13 + 8 * index, value, true),
    );
    return new Uint8Array(view.buffer);
}

/** The data URL of an MLT tile whose `water` layer fills the left half of the tile. */
function getTileUrl(): string {
    const schema = new Schema([
        new Field(
            "geometry",
            new Binary(),
            false,
            new Map([["ARROW:extension:name", "geoarrow.wkb"]]),
        ),
    ]);
    const ring = [
        [0, 0],
        [0.5, 0],
        [0.5, 1],
        [0, 1],
        [0, 0],
    ];
    const table = new Table(schema, {
        geometry: vectorFromArray([wkbPolygon(ring)], new Binary()),
    });
    const tile = new Uint8Array(
        MLTWriter.encodeSync(table, {
            mlt: { layerName: "water", coordinates: "local" },
        }),
    );
    return `data:application/octet-stream;base64,${btoa(String.fromCharCode(...tile))}`;
}

test("BasemapLayer draws a source with MLT tiles", async () => {
    const errors: unknown[] = [];
    const parent = document.createElement("div");
    document.body.append(parent);
    let deck: FixtureDeck<any> | null = null;
    const wait = createStableFrameWait({
        getDeck: () => deck,
        width: SIZE,
        minLayers: 2,
    });
    const isSame = (a: ImageData, b: ImageData) =>
        a.data.every((value, index) => value === b.data[index]);
    const framePromise = wait.waitForStableFrame({
        frames: 10,
        isSame,
        timeout: 30000,
    });
    deck = new FixtureDeck({
        parent,
        width: SIZE,
        height: SIZE,
        useDevicePixels: false,
        deviceProps: { type: "webgl", adapters: [webgl2Adapter] },
        views: new MapView({ id: "map" }),
        viewState: { longitude: 0, latitude: 0, zoom: 0 },
        layers: [
            new BasemapLayer({
                id: "basemap",
                mode: "map",
                style: {
                    version: 8,
                    sources: {
                        tiles: {
                            type: "vector",
                            encoding: "mlt",
                            tiles: [getTileUrl()],
                            maxzoom: 0,
                        },
                    },
                    layers: [
                        {
                            id: "background",
                            type: "background",
                            paint: { "background-color": "#ffffff" },
                        },
                        {
                            id: "water",
                            type: "fill",
                            source: "tiles",
                            "source-layer": "water",
                            paint: { "fill-color": "#0000ff" },
                        },
                    ],
                },
                onError: (error: unknown) => errors.push(error),
            } as any),
        ],
        ...wait.deckProps,
    } as any);
    try {
        const { data } = await framePromise;
        const getColor = (x: number) => {
            const index = (128 * SIZE + x) * 4;
            return [...data.slice(index, index + 3)];
        };
        expect(errors).toEqual([]);
        expect(getColor(100)).toEqual([0, 0, 255]);
        expect(getColor(156)).toEqual([255, 255, 255]);
    } finally {
        wait.cancel();
        deck.finalize();
        parent.remove();
    }
}, 60000);
