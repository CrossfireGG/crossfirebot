import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { readPng, writePng } from '../src/pngImage.js';
import { logoImageProblems, logoProblem } from '../src/registration.js';

// A PNG of any kind, written here independently of src/pngImage.js: every row filter in turn, any
// colour type and bit depth, with or without Adam7 interlacing. pixel(x, y) -> channel samples.
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
function encode({ width, height, depth = 8, color = 6, interlace = 0, palette = null, trns = null, pixel }) {
  const channels = CHANNELS[color];
  const step = Math.max(1, (channels * depth) >> 3);
  const parts = [];
  let filter = 0;
  for (const [x0, y0, dx, dy] of interlace ? ADAM7 : [[0, 0, 1, 1]]) {
    const w = Math.ceil((width - x0) / dx);
    const h = Math.ceil((height - y0) / dy);
    if (!w || !h) continue;
    let previous = Buffer.alloc(Math.ceil((w * channels * depth) / 8));
    for (let j = 0; j < h; j++) {
      const row = Buffer.alloc(previous.length);
      let k = 0;
      for (let i = 0; i < w; i++) {
        for (const value of pixel(x0 + i * dx, y0 + j * dy)) {
          if (depth === 16) row.writeUInt16BE(value, k * 2);
          else if (depth === 8) row[k] = value;
          else row[(k * depth) >> 3] |= value << (8 - depth - ((k * depth) & 7));
          k += 1;
        }
      }
      filter = (filter + 1) % 5;
      const out = Buffer.alloc(row.length);
      for (let i = 0; i < row.length; i++) {
        const left = i >= step ? row[i - step] : 0;
        const up = previous[i];
        const upLeft = i >= step ? previous[i - step] : 0;
        const p = left + up - upLeft;
        const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft) ? left : Math.abs(p - up) <= Math.abs(p - upLeft) ? up : upLeft;
        const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
        out[i] = (row[i] - predicted) & 0xff;
      }
      parts.push(Buffer.from([filter]), out);
      previous = row;
    }
  }
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]); // CRC isn't checked
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  Object.assign(header, { 8: depth, 9: color, 12: interlace });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(palette ? [chunk('PLTE', palette)] : []),
    ...(trns ? [chunk('tRNS', trns)] : []),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(parts))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// A shape in the middle, nothing at the corners (or something, when cornersSolid).
const inside = (x, y, size) => (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size * 0.4) ** 2;

test('size and corners of every kind of PNG', () => {
  const size = 37; // odd, so interlace passes and partial bytes are uneven
  const kinds = [
    { name: 'RGBA 8-bit', color: 6, depth: 8, see: [0, 0, 0, 0], solid: [255, 255, 255, 255], shape: [200, 30, 30, 255] },
    { name: 'RGBA 16-bit', color: 6, depth: 16, see: [0, 0, 0, 0], solid: [65535, 65535, 65535, 65535], shape: [50000, 100, 100, 65535] },
    { name: 'grey + alpha', color: 4, depth: 8, see: [0, 0], solid: [255, 255], shape: [90, 255] },
    { name: 'palette with tRNS', color: 3, depth: 8, palette: Buffer.from([0, 0, 0, 255, 255, 255, 200, 30, 30]), trns: Buffer.from([0]), see: [0], solid: [1], shape: [2] },
    { name: 'palette 4-bit', color: 3, depth: 4, palette: Buffer.from([0, 0, 0, 255, 255, 255, 200, 30, 30]), trns: Buffer.from([0, 255]), see: [0], solid: [1], shape: [2] },
    { name: 'palette 1-bit', color: 3, depth: 1, palette: Buffer.from([0, 0, 0, 255, 255, 255]), trns: Buffer.from([0]), see: [0], solid: [1], shape: [1] },
    { name: 'RGB with a see-through colour', color: 2, depth: 8, trns: Buffer.from([0, 0, 0, 255, 0, 255]), see: [0, 255, 255], solid: [255, 255, 255], shape: [200, 30, 30] },
    { name: 'grey 2-bit with a see-through grey', color: 0, depth: 2, trns: Buffer.from([0, 3]), see: [3], solid: [1], shape: [2] }
  ];
  for (const kind of kinds) {
    for (const interlace of [0, 1]) {
      const label = `${kind.name}${interlace ? ', interlaced' : ''}`;
      const make = (outside) => encode({ ...kind, width: size, height: size, interlace, pixel: (x, y) => (inside(x, y, size) ? kind.shape : outside) });
      const clear = readPng(make(kind.see));
      assert.deepEqual([clear.ok, clear.width, clear.height, clear.corners], [true, size, size, [0, 0, 0, 0]], label);
      assert.deepEqual(readPng(make(kind.solid)).corners, [255, 255, 255, 255], `${label}: solid`);
    }
  }
  // One corner filled in is enough to count.
  const one = encode({ width: 20, height: 10, pixel: (x, y) => (x === 19 && y === 9 ? [255, 255, 255, 255] : [0, 0, 0, 0]) });
  assert.deepEqual(readPng(one), { ok: true, width: 20, height: 10, corners: [0, 0, 0, 255] });
});

test("files that aren't PNGs, or are cut short, are refused", () => {
  assert.deepEqual(readPng(Buffer.from('GIF89a......................................')), { ok: false, error: 'not a PNG' });
  assert.deepEqual(readPng(Buffer.alloc(0)), { ok: false, error: 'not a PNG' });
  const good = writePng(50, 50, () => [0, 0, 0, 0]);
  assert.equal(readPng(good).ok, true);
  assert.equal(readPng(good.subarray(0, good.length - 30)).ok, false);
});

test('a huge image reports its size without being unpacked', () => {
  const header = encode({ width: 1, height: 1, pixel: () => [0, 0, 0, 0] });
  header.writeUInt32BE(9000, 16);
  header.writeUInt32BE(9000, 20);
  assert.deepEqual(readPng(header), { ok: true, width: 9000, height: 9000, corners: null });
  assert.deepEqual(logoImageProblems(readPng(header)), []);
});

test('the logo rules: PNG, at least 500 × 500, see-through corners', () => {
  assert.equal(logoProblem({ contentType: 'image/png', size: 10 }), null);
  assert.equal(logoProblem({ name: 'Logo.PNG', size: 10 }), null, 'no type given: the file name');
  assert.match(logoProblem({ contentType: 'image/jpeg', size: 10 }), /must be a PNG file/);
  assert.match(logoProblem({ contentType: 'image/svg+xml', size: 10 }), /must be a PNG file/);
  assert.match(logoProblem({ contentType: 'image/png', size: 9 * 1024 * 1024 }), /too big/);
  assert.deepEqual(logoImageProblems({ ok: true, width: 1000, height: 1000, corners: [0, 0, 0, 0] }), []);
  assert.deepEqual(logoImageProblems({ ok: true, width: 1000, height: 1000, corners: [0, 20, 0, 0] }), [], 'a faint edge is fine');
  assert.equal(logoImageProblems({ ok: true, width: 1000, height: 1000, corners: [0, 0, 0, 255] }).length, 1);
  assert.deepEqual(logoImageProblems({ ok: true, width: 500, height: 500, corners: [0, 0, 0, 0] }), []);
  assert.deepEqual(logoImageProblems({ ok: true, width: 1024, height: 499, corners: [0, 0, 0, 0] }), ['The logo is 1024 × 499 pixels. It must be at least 500 × 500.']);
  assert.match(logoImageProblems({ ok: false, error: 'not a PNG' })[0], /isn't a PNG the bot can read \(not a PNG\)/);
});
