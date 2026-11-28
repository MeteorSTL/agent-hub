// Draws the app icon (a little office building on a rounded square) → icon.png (256) + icon.ico (16–256).
// Zero dependencies: hand-written PNG encoder; the .ico just wraps PNGs.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BG = [88, 101, 242], WALL = [255, 255, 255], WIN = [88, 101, 242], LIT = [254, 231, 92];

// Colour of point (u, v) in a 0..1 square, or null for transparent.
function shade(u, v) {
  const r = 0.2, d = (a, lo, hi) => Math.max(lo - a, 0, a - hi);
  if (Math.hypot(d(u, r, 1 - r), d(v, r, 1 - r)) > r) return null; // rounded corners
  const inB = u > 0.27 && u < 0.73 && v > 0.2 && v < 0.84;          // building body
  const roof = v > 0.16 && v <= 0.2 && u > 0.23 && u < 0.77;
  if (!inB && !roof) return BG;
  if (roof) return WALL;
  if (v > 0.68 && u > 0.44 && u < 0.56) return WIN;                  // door
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const x0 = 0.32 + col * 0.13, y0 = 0.27 + row * 0.13;
    if (u > x0 && u < x0 + 0.08 && v > y0 && v < y0 + 0.08) return (row + col) % 3 === 1 ? LIT : WIN; // a few lit windows
  }
  return WALL;
}

function png(size) {
  const ss = 4; // supersampling for smooth edges
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
        const c = shade((x + (i + 0.5) / ss) / size, (y + (j + 0.5) / ss) / size);
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = a ? r / a : 0; raw[o + 1] = a ? g / a : 0; raw[o + 2] = a ? b / a : 0; raw[o + 3] = (a / (ss * ss)) * 255;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map(png);
fs.writeFileSync(path.join(HERE, 'icon.png'), pngs.at(-1));
const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs.at(i).length, 8); e.writeUInt32LE(offset, 12); offset += pngs.at(i).length;
  return e;
});
fs.writeFileSync(path.join(HERE, 'icon.ico'), Buffer.concat([header, ...dir, ...pngs]));
console.log('icon.png + icon.ico written');
