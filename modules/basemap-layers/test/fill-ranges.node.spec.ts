// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {Buffer, type Device} from '@luma.gl/core';
import {FillAllocator, FillRanges, type FillTile} from '../src/fill-ranges';

function recordingDevice() {
  const writes: {vertex: boolean; offset: number; size: number}[] = [];
  const copies: number[] = [];
  let live = 0;
  const device = {
    createBuffer({usage, byteLength}: {usage: number; byteLength: number}) {
      live++;
      const bytes = new Uint8Array(byteLength);
      return {
        bytes, byteLength,
        write(data: Uint8Array | Uint32Array, offset: number) {
          writes.push({vertex: Boolean(usage & Buffer.VERTEX), offset, size: data.byteLength});
          bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
        },
        destroy() {live--;}
      };
    },
    createCommandEncoder() {
      return {
        copyBufferToBuffer({sourceBuffer, destinationBuffer, size}: any) {
          copies.push(size);
          destinationBuffer.bytes.set(sourceBuffer.bytes.subarray(0, size));
        },
        finish() {}
      };
    },
    submit() {}
  };
  return {ranges: new FillRanges(device as unknown as Device), writes, copies, live: () => live};
}

function tile(x: number, count = 1): FillTile {
  const ring = [[0,0],[1,0],[1,1],[0,0]];
  return {tile: {id: String(x), index: {x,y:0,z:6}},
    version: {}, visible: true, color: [100,200,0,255],
    data: Array.from({length:count}, () => ({geometry: {type: 'Polygon', coordinates: [ring]}}))};
}

describe('Map fill buffer ranges', () => {
  test('merges both adjacent holes and reclaims the tail', () => {
    const slots = new FillAllocator();
    const spans = [4, 8, 6, 2].map(n => slots.reserve(n));
    for (const i of [2,0,1]) slots.release(spans[i]);
    expect(slots.reserve(16)).toEqual({start: 0, size: 16});
    slots.release(spans[3]);
    expect(slots.end).toBe(16);
  });

  test('loads, hides, shows and evicts a tile without writing to its neighbor', () => {
    const {ranges, writes} = recordingDevice();
    const a = tile(1);
    const b = tile(2);
    const c = tile(3);
    ranges.update([a]);
    const [vertices, indices] = writes.splice(0);
    ranges.update([a,b]);
    expect(writes.splice(0)).toEqual([{...vertices,offset:vertices.size},{...indices,offset:indices.size}]);
    ranges.update([b,a]);
    expect(writes).toHaveLength(0);
    ranges.update([{...a,visible:false},b]);
    expect(writes.splice(0)).toEqual([indices]);
    expect(ranges.lookup(0)).toBeNull();
    expect(ranges.lookup(1)?.object).toBe(b.data[0]);
    ranges.update([a,b]);
    expect(writes.splice(0)).toEqual([indices]);
    ranges.update([b]);
    expect(writes.splice(0)).toEqual([indices]);
    ranges.update([b,c]);
    expect(writes.splice(0)).toEqual([vertices,indices]);
    expect(ranges.lookup(0)?.tile).toBe(c.tile);
    expect(ranges.lookup(1)?.tile).toBe(b.tile);
    ranges.update([]);
    expect(ranges.indexCount).toBe(0);
  });

  test('hides a whole style without writes and masks only the tiles that stay hidden', () => {
    const {ranges, writes} = recordingDevice();
    const a = tile(1);
    const b = tile(2);
    const hidden = [a,b].map(t => ({...t, visible: false}));
    ranges.update([a,b]);
    const [,indices] = writes.splice(0);
    ranges.update(hidden);
    expect(ranges.indexCount).toBe(0);
    expect(ranges.lookup(0)).toBeNull();
    ranges.update([a,b]);
    expect(ranges.indexCount).toBe(6);
    expect(writes).toHaveLength(0);
    ranges.update(hidden);
    ranges.update([hidden[0],b]);
    expect(writes.splice(0)).toEqual([indices]);
    ranges.update(hidden);
    ranges.update([hidden[0]]);
    expect(writes.splice(0)).toEqual([{...indices,offset:indices.size}]);
    ranges.update([a]);
    expect(writes.splice(0)).toEqual([indices]);
  });

  test('copies existing bytes on growth and replaces an invalidated tile at the same id', () => {
    const {ranges,writes,copies,live} = recordingDevice();
    const a = tile(1);
    const b = tile(2,450);
    ranges.update([a]);
    const [v,i] = writes.splice(0);
    const bytes = (buffer: Buffer | undefined,n: number) => (buffer as any).bytes.slice(0,n);
    const before = bytes(ranges.vertexBuffer,v.size);
    const indices = bytes(ranges.indexBuffer,i.size);
    ranges.update([a,b]);
    expect(copies).toEqual([4096,4096]);
    expect(bytes(ranges.vertexBuffer,v.size)).toEqual(before);
    expect(bytes(ranges.indexBuffer,i.size)).toEqual(indices);
    expect(live()).toBe(2);
    writes.length = 0;
    const replacement = tile(1);
    ranges.update([replacement,b]);
    expect(ranges.lookup(0)?.object).toBe(replacement.data[0]);
    expect(ranges.lookup(450)?.object).toBe(b.data[449]);
    expect(writes.filter(write => write.vertex)).toEqual([v]);
    ranges.destroy();
    expect(live()).toBe(0);
  });

  test('keeps the original feature index for each polygon and changes paint with the version', () => {
    const {ranges, writes} = recordingDevice();
    const a = tile(2);
    const rings = a.data[0].geometry!.coordinates as number[][][];
    a.data = [{}, {geometry:{type:'MultiPolygon',coordinates:[rings,rings]}}];
    a.color = (_, {index}) => [index, 2, 3];
    ranges.update([a]);
    expect(ranges.indexCount).toBe(6);
    expect(ranges.lookup(1)?.object).toBe(a.data[1]);
    const bytes = () => (ranges.vertexBuffer as any).bytes as Uint8Array;
    for (let offset = 0; offset < writes[0].size; offset += 32) {
      expect(new Uint32Array(bytes().buffer,offset + 20,1)[0]).toBe(1);
      expect(Array.from(bytes().slice(offset+24,offset+28))).toEqual([1,2,3,255]);
    }
    ranges.update([{...a,version:{},color:[7,8,9,10]}]);
    expect(Array.from(bytes().slice(24,28))).toEqual([7,8,9,10]);
  });
});
