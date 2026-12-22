'use strict';
/**
 * Apple CgBI PNG → 标准 PNG
 *
 * iOS 安装包里的图标是 Xcode 用 pngcrush 处理过的私有 PNG：
 *   - 多了 CgBI 块
 *   - 像素按 BGRA 存放（不是 RGBA）
 *   - alpha 已预乘
 * 浏览器 / SideStore / iOS 的 <img> 都按标准 PNG 解析，直接喂 CgBI 会显示成空白或花屏。
 * 这里解压 → 反滤波 → 换通道 → 反预乘 → 重新编码成标准 PNG，零依赖只用 zlib。
 */
const zlib = require('zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function isCgBI(buf) {
  return Buffer.isBuffer(buf) && buf.length > 20 && buf.slice(12, 16).toString('latin1') === 'CgBI';
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function toStandardPng(buf) {
  if (!isCgBI(buf)) return buf;

  let pos = 8;
  let ihdr = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.slice(pos + 4, pos + 8).toString('latin1');
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr || !idat.length) return buf;

  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const depth = ihdr[8];
  const colorType = ihdr[9];
  // 只处理最常见的 8bit RGBA；其它格式原样返回，交给上层用默认图标
  if (depth !== 8 || colorType !== 6) return buf;

  let raw;
  try {
    // CgBI 的 IDAT 是裸 deflate（没有 zlib 头），标准 PNG 才带 zlib 包装
    raw = zlib.inflateRawSync(Buffer.concat(idat));
  } catch (_) {
    try {
      raw = zlib.inflateSync(Buffer.concat(idat));
    } catch (_e) {
      return buf;
    }
  }

  const bpp = 4;
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) return buf;

  const out = Buffer.alloc(height * (stride + 1));
  let prev = Buffer.alloc(stride);

  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    const line = raw.slice(base + 1, base + 1 + stride);
    const cur = Buffer.alloc(stride);

    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const v = line[x];
      let r;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: r = v + paeth(a, b, c); break;
        default: r = v;
      }
      cur[x] = r & 0xff;
    }

    const o = base;
    out[o] = 0; // 重编码后统一用 filter 0
    for (let x = 0; x < stride; x += 4) {
      const bx = cur[x];
      const gx = cur[x + 1];
      const rx = cur[x + 2];
      const ax = cur[x + 3];
      let R = rx;
      let G = gx;
      let B = bx;
      if (ax > 0 && ax < 255) {
        // 反预乘
        R = Math.min(255, Math.round((rx * 255) / ax));
        G = Math.min(255, Math.round((gx * 255) / ax));
        B = Math.min(255, Math.round((bx * 255) / ax));
      }
      const t = o + 1 + x;
      out[t] = R;
      out[t + 1] = G;
      out[t + 2] = B;
      out[t + 3] = ax;
    }
    prev = cur;
  }

  const ihdrOut = Buffer.from(ihdr);
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdrOut),
    chunk('IDAT', zlib.deflateSync(out, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { toStandardPng, isCgBI };