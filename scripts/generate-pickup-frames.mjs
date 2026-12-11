import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  clearFrame, composite, createFrame, createFx,
} from '../modules/SevenPaws/vendor/pixelfx/src/core/index.js';

const effects = [
  'power-star',
  'coin-spin',
  'gem-spin',
  'crystal-shard',
  'collect-burst',
  'chest-open',
];
const output = resolve('modules/SevenPaws/src-tauri/assets/pickup-frames');
const crcTable = new Uint32Array(256);

for (let index = 0; index < crcTable.length; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  crcTable[index] = value >>> 0;
}

function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, data = Buffer.alloc(0)) {
  const name = Buffer.from(type);
  const result = Buffer.allocUnsafe(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, 8 + data.length)), 8 + data.length);
  return result;
}

function encodeRgbaPng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.allocUnsafe(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    rows[row] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(rows, row + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND'),
  ]);
}

await mkdir(output, { recursive: true });
const catalog = {};

for (const name of effects) {
  const effect = await import(`../modules/SevenPaws/vendor/pixelfx/src/fx/pickups/${name}.js`);
  const { size: [width, height], origin, fps, duration } = effect.meta;
  const frames = Math.round(fps * duration);
  const sheet = new Uint8Array(width * height * frames * 4);
  const frame = createFrame(width, height, -origin[0], -origin[1]);
  const pixels = new Uint8ClampedArray(width * height * 4);
  const animation = createFx(effect);

  for (let index = 0; index < frames; index++) {
    if (index > 0) animation.update(1 / fps);
    clearFrame(frame);
    animation.draw(frame);
    composite(frame, pixels, null);
    sheet.set(pixels, index * width * height * 4);
  }

  const filename = name + '.png';
  await writeFile(resolve(output, filename), encodeRgbaPng(width, height * frames, sheet));
  catalog[name] = { file: filename, width, height, origin, fps, frames };
  process.stdout.write(`Generated ${filename} (${frames} frames)\n`);
}

await writeFile(resolve(output, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
