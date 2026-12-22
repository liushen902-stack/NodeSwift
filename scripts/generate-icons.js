const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ICONS_DIR = path.resolve(__dirname, '..', 'resources', 'icons');
fs.mkdirSync(ICONS_DIR, { recursive: true });

// Minimal pure-Node RGBA PNG encoder
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function blendPixel(buf, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const srcA = a / 255;
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function renderIcon(size, variant = 'app') {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;
  const corner = size * 0.24;

  // Color themes: 'app' (deep teal-marine), 'connected' (emerald), 'idle' (slate)
  const palettes = {
    app: { bg1: [15, 118, 110], bg2: [17, 45, 78], accent: [255, 255, 255], dot: [94, 234, 212] },
    connected: { bg1: [13, 148, 136], bg2: [15, 118, 110], accent: [255, 255, 255], dot: [167, 243, 208] },
    idle: { bg1: [71, 85, 105], bg2: [51, 65, 85], accent: [241, 245, 249], dot: [148, 163, 184] }
  };
  const pal = palettes[variant] || palettes.app;

  // Rounded-square SDF background
  const half = size * 0.45;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.abs(x - cx) - (half - corner);
      const dy = Math.abs(y - cy) - (half - corner);
      const sdf = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
      const alpha = Math.max(0, Math.min(1, 0.5 - sdf));
      if (alpha > 0) {
        const t = (x + y) / (size * 2);
        const r = Math.round(pal.bg1[0] * (1 - t) + pal.bg2[0] * t);
        const g = Math.round(pal.bg1[1] * (1 - t) + pal.bg2[1] * t);
        const b = Math.round(pal.bg1[2] * (1 - t) + pal.bg2[2] * t);
        blendPixel(buf, size, x, y, r, g, b, Math.round(alpha * 255));
      }
    }
  }

  // Draw crisp geometric "N-bolt / network bridge" glyph
  const p1 = [size * 0.30, size * 0.68];
  const p2 = [size * 0.30, size * 0.32];
  const p3 = [size * 0.70, size * 0.68];
  const p4 = [size * 0.70, size * 0.32];
  const stroke = Math.max(1.6, size * 0.095);
  const nodeR = Math.max(2.0, size * 0.105);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d1 = distToSegment(x, y, p1[0], p1[1], p2[0], p2[1]);
      const d2 = distToSegment(x, y, p2[0], p2[1], p3[0], p3[1]);
      const d3 = distToSegment(x, y, p3[0], p3[1], p4[0], p4[1]);
      const dLine = Math.min(d1, d2, d3) - stroke * 0.5;
      const aLine = Math.max(0, Math.min(1, 0.5 - dLine));
      if (aLine > 0) {
        blendPixel(buf, size, x, y, pal.accent[0], pal.accent[1], pal.accent[2], Math.round(aLine * 255));
      }

      // Highlight endpoints as crisp connection nodes
      const dTop = Math.hypot(x - p4[0], y - p4[1]) - nodeR;
      const aTop = Math.max(0, Math.min(1, 0.5 - dTop));
      if (aTop > 0) {
        blendPixel(buf, size, x, y, pal.dot[0], pal.dot[1], pal.dot[2], Math.round(aTop * 255));
      }
    }
  }

  return encodePNG(size, size, buf);
}

// Package PNG images into a valid multi-size Windows .ico container
function createICO(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

function main() {
  const sizes = [16, 32, 48, 64, 128, 256];
  const appEntries = sizes.map((size) => ({ size, png: renderIcon(size, 'app') }));
  fs.writeFileSync(path.join(ICONS_DIR, 'app.ico'), createICO(appEntries));
  fs.writeFileSync(path.join(ICONS_DIR, 'app.png'), appEntries[appEntries.length - 1].png);
  fs.writeFileSync(path.join(ICONS_DIR, 'tray-idle.png'), renderIcon(32, 'idle'));
  fs.writeFileSync(path.join(ICONS_DIR, 'tray-connected.png'), renderIcon(32, 'connected'));
  console.log('Generated app.ico, app.png, tray-idle.png, tray-connected.png');
}

main();
