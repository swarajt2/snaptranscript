// Pure-Node PNG icon generator (no deps): red rounded square with white "play + transcript lines".
import fs from 'node:fs';
import zlib from 'node:zlib';
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(size) {
  const SS = 4, N = size * SS, px = Buffer.alloc(size * size * 4);
  const inRR = (x, y, r) => { const c = N / 2, h = N / 2 - 1; const dx = Math.max(Math.abs(x - c) - (h - r), 0), dy = Math.max(Math.abs(y - c) - (h - r), 0); return dx * dx + dy * dy <= r * r; };
  const inTri = (x, y) => { const x0 = .30 * N, x1 = .52 * N, ym = .34 * N, h = .13 * N; if (x < x0 || x > x1) return false; const f = (x - x0) / (x1 - x0); return Math.abs(y - ym) <= h * (1 - f); };
  const inBar = (x, y, row, w) => { const y0 = (.58 + row * .12) * N; return y >= y0 && y <= y0 + .06 * N && x >= .22 * N && x <= (.22 + w) * N; };
  for (let py = 0; py < size; py++) for (let pxx = 0; pxx < size; pxx++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = pxx * SS + sx + .5, y = py * SS + sy + .5;
      if (!inRR(x, y, N * .22)) continue;
      const white = inTri(x, y) || inBar(x, y, 0, .56) || inBar(x, y, 1, .42) || inBar(x, y, 2, .5);
      const t = y / N; // gradient
      const c = white ? [255, 255, 255] : [Math.round(255 - 40 * t), Math.round(77 - 30 * t), Math.round(77 - 20 * t)];
      r += c[0]; g += c[1]; b += c[2]; a += 255;
    }
    const n = SS * SS, i = (py * size + pxx) * 4, cnt = a / 255 || 1;
    px[i] = Math.round(r / cnt); px[i + 1] = Math.round(g / cnt); px[i + 2] = Math.round(b / cnt); px[i + 3] = Math.round(a / n);
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
fs.mkdirSync(new URL('./extension/icons/', import.meta.url), { recursive: true });
for (const s of [48, 96, 128]) fs.writeFileSync(new URL(`./extension/icons/icon${s}.png`, import.meta.url), png(s));
fs.writeFileSync(new URL('./docs/logo-256.png', import.meta.url), png(256));
console.log('icons generated');
