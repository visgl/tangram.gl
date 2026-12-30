// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The response of a DEM tile in the `terrarium` encoding, `size` pixels wide. `getElevation` gives
 * the meters of a pixel from its column and row. Without it, the tile is at sea level.
 */
export async function createTerrariumTile(
  size = 32,
  getElevation: (column: number, row: number) => number = () => 0
): Promise<Response> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  for (let pixel = 0; pixel < size * size; pixel++) {
    const value = getElevation(pixel % size, Math.floor(pixel / size)) + 32768;
    image.data.set([Math.floor(value / 256), Math.floor(value) % 256, 0, 255], pixel * 4);
  }
  context.putImageData(image, 0, 0);
  return new Response(await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)));
}
