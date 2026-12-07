// Reads a PNG without an image library: its size, and how see-through its four corners are (to
// tell a transparent background from a solid one). Also writes simple PNGs, for the simulator and
// the tests.

import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// Adam7 interlacing: each pass's first column and row, and its steps.
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
// Pixels past this are too many to unpack (the size alone is reported).
const MAX_PIXELS = 2500 * 2500;

// { ok: true, width, height, corners: [top-left, top-right, bottom-left, bottom-right alpha, 0-255] }
// or { ok: false, error }. corners is null when the image is too big to unpack.
export function readPng(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) return { ok: false, error: 'not a PNG' };
  let header = null;
  let palette = null;
  let transparency = null;
  const data = [];
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (body.length < length) return { ok: false, error: 'the file is cut short' };
    if (type === 'IHDR') {
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') transparency = body;
    else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!header || !CHANNELS[header.color] || !header.width || !header.height) return { ok: false, error: 'not a readable PNG' };
  const { width, height } = header;
  if (width * height > MAX_PIXELS) return { ok: true, width, height, corners: null };
  try {
    return { ok: true, width, height, corners: cornerAlphas(header, Buffer.concat(data), palette, transparency) };
  } catch (error) {
    return { ok: false, error: `not a readable PNG (${error?.message || error})` };
  }
}

function cornerAlphas({ width, height, depth, color, interlace }, compressed, palette, transparency) {
  const bitsPerPixel = CHANNELS[color] * depth;
  const step = Math.max(1, bitsPerPixel >> 3);
  const passes = interlace === 1 ? ADAM7 : [[0, 0, 1, 1]];
  const sizes = passes.map(([x0, y0, dx, dy]) => [Math.ceil((width - x0) / dx), Math.ceil((height - y0) / dy)]);
  const expected = sizes.reduce((sum, [w, h]) => sum + (w && h ? h * (Math.ceil((w * bitsPerPixel) / 8) + 1) : 0), 0);
  const raw = zlib.inflateSync(compressed, { maxOutputLength: expected + 1024 });
  if (raw.length < expected) throw new Error('image data is cut short');
  const corners = new Map([[`0,0`, 0], [`${width - 1},0`, 1], [`0,${height - 1}`, 2], [`${width - 1},${height - 1}`, 3]]);
  const alphas = [255, 255, 255, 255];
  let at = 0;
  passes.forEach(([x0, y0, dx, dy], pass) => {
    const [w, h] = sizes[pass];
    if (!w || !h) return;
    const rowBytes = Math.ceil((w * bitsPerPixel) / 8);
    let previous = Buffer.alloc(rowBytes);
    for (let j = 0; j < h; j++) {
      const filter = raw[at];
      const row = Buffer.from(raw.subarray(at + 1, at + 1 + rowBytes));
      at += rowBytes + 1;
      unfilter(filter, row, previous, step);
      previous = row;
      const y = y0 + j * dy;
      if (y !== 0 && y !== height - 1) continue;
      for (let i = 0; i < w; i++) {
        const corner = corners.get(`${x0 + i * dx},${y}`);
        if (corner !== undefined) alphas[corner] = alphaAt(row, i, { depth, color, palette, transparency });
      }
    }
  });
  return alphas;
}

function unfilter(filter, row, previous, step) {
  for (let i = 0; i < row.length; i++) {
    const left = i >= step ? row[i - step] : 0;
    const up = previous[i];
    const upLeft = i >= step ? previous[i - step] : 0;
    let add = 0;
    if (filter === 1) add = left;
    else if (filter === 2) add = up;
    else if (filter === 3) add = (left + up) >> 1;
    else if (filter === 4) {
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
    } else if (filter !== 0) throw new Error(`unknown row filter ${filter}`);
    row[i] = (row[i] + add) & 0xff;
  }
}

// One pixel's alpha (0 see-through, 255 solid).
function alphaAt(row, i, { depth, color, palette, transparency }) {
  const channels = CHANNELS[color];
  const sample = (channel) => {
    if (depth === 16) return row.readUInt16BE((i * channels + channel) * 2);
    if (depth === 8) return row[i * channels + channel];
    const bit = (i * channels + channel) * depth;
    return (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const scale = (value) => (depth === 16 ? value >> 8 : value);
  if (color === 6) return scale(sample(3));
  if (color === 4) return scale(sample(1));
  if (color === 3) {
    const index = sample(0);
    return transparency && index < transparency.length ? transparency[index] : 255;
  }
  // Grey or RGB: see-through only where it is exactly the colour tRNS names.
  if (!transparency) return 255;
  const wanted = Array.from({ length: channels }, (_, channel) => transparency.readUInt16BE(channel * 2));
  return wanted.every((value, channel) => sample(channel) === value) ? 0 : 255;
}

// A PNG (8-bit RGBA) from pixel(x, y) -> [r, g, b, a].
export function writePng(width, height, pixel) {
  const rowBytes = width * 4 + 1;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw.set([r, g, b, a], y * rowBytes + 1 + x * 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(named));
  return Buffer.concat([length, named, crc]);
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
