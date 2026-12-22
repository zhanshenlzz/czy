'use strict';
/**
 * IPA 解析：ZIP 中央目录读取 + 二进制 plist 解析 + 图标提取
 * 零依赖，只用 Node 内置 fs / zlib
 */
const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const { toStandardPng } = require('./png.cjs');

/* ---------------- ZIP ---------------- */

async function readEntries(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 66000);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);

    let p = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
        p = i;
        break;
      }
    }
    if (p < 0) throw new Error('不是有效的 ZIP / IPA 文件（未找到中央目录）');

    const count = tail.readUInt16LE(p + 10);
    const cdSize = tail.readUInt32LE(p + 12);
    const cdOff = tail.readUInt32LE(p + 16);

    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);

    const entries = [];
    let o = 0;
    for (let i = 0; i < count; i++) {
      if (o + 46 > cd.length || cd.readUInt32LE(o) !== 0x02014b50) break;
      const method = cd.readUInt16LE(o + 10);
      const csize = cd.readUInt32LE(o + 20);
      const nlen = cd.readUInt16LE(o + 28);
      const elen = cd.readUInt16LE(o + 30);
      const clen = cd.readUInt16LE(o + 32);
      const lho = cd.readUInt32LE(o + 42);
      const name = cd.slice(o + 46, o + 46 + nlen).toString('utf8');
      entries.push({ name, method, csize, lho, fh });
      o += 46 + nlen + elen + clen;
    }
    return { entries, fh, size };
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
}

async function readEntry(filePath, entry) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, entry.lho);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('ZIP 局部头损坏');
    const start = entry.lho + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const raw = Buffer.alloc(entry.csize);
    await fh.read(raw, 0, entry.csize, start);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw);
    throw new Error('不支持的压缩方式：' + entry.method);
  } finally {
    await fh.close().catch(() => {});
  }
}

/* ---------------- 二进制 plist ---------------- */

function parseBinaryPlist(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const trailer = u8.length - 32;
  const offsetSize = dv.getUint8(trailer + 6);
  const refSize = dv.getUint8(trailer + 7);
  const tableOffset = Number(dv.getBigUint64(trailer + 24));

  const readUInt = (off, size) => {
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + u8[off + i];
    return v;
  };
  const offsetOf = (i) => readUInt(tableOffset + i * offsetSize, offsetSize);
  const readLen = (off, info) => {
    if (info !== 0xf) return { len: info, next: off + 1 };
    const m = u8[off + 1];
    const size = 1 << (m & 0xf);
    return { len: readUInt(off + 2, size), next: off + 2 + size };
  };
  const str = (next, len, wide) => {
    let s = '';
    for (let k = 0; k < len; k++) {
      s += String.fromCharCode(wide ? (u8[next + 2 * k] << 8) | u8[next + 2 * k + 1] : u8[next + k]);
    }
    return s;
  };

  function parseObj(i) {
    const off = offsetOf(i);
    const marker = u8[off];
    const type = marker >> 4;
    const info = marker & 0x0f;
    switch (type) {
      case 0x0:
        if (info === 0) return u8[off + 1];
        if (info === 1) return (u8[off + 1] << 8) | u8[off + 2];
        if (info === 2) return readUInt(off + 1, 4);
        return readUInt(off + 1, 8);
      case 0x1:
        if (info === 2) return dv.getFloat32(off + 1);
        if (info === 3) return dv.getFloat64(off + 1);
        return null;
      case 0x2:
      case 0x5: {
        const { len, next } = readLen(off, info);
        return str(next, len, false);
      }
      case 0x3:
        return new Date((dv.getFloat64(off + 1) + 978307200) * 1000);
      case 0x4: {
        const { len, next } = readLen(off, info);
        return u8.slice(next, next + len);
      }
      case 0x6: {
        const { len, next } = readLen(off, info);
        return str(next, len, true);
      }
      case 0x8: {
        const { len, next } = readLen(off, info);
        return readUInt(next, len || 1);
      }
      case 0xa:
      case 0xb:
      case 0xc: {
        const { len, next } = readLen(off, info);
        const arr = [];
        for (let k = 0; k < len; k++) arr.push(parseObj(readUInt(next + k * refSize, refSize)));
        return arr;
      }
      case 0xd: {
        const { len, next } = readLen(off, info);
        const obj = {};
        for (let k = 0; k < len; k++) {
          const key = parseObj(readUInt(next + k * refSize, refSize));
          const val = parseObj(readUInt(next + len * refSize + k * refSize, refSize));
          if (typeof key === 'string') obj[key] = val;
        }
        return obj;
      }
      default:
        return null;
    }
  }
  return parseObj(Number(dv.getBigUint64(trailer + 16)));
}

function parseXMLPlist(text) {
  // 极简 XML plist 解析，避免引入依赖
  let clean = text
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<plist[^>]*>|<\/plist>/g, '');
  // 跳过声明/空白，定位真正的根节点
  const d1 = clean.indexOf('<dict>'), d2 = clean.indexOf('<array>');
  const first = d1 === -1 ? d2 : (d2 === -1 ? d1 : Math.min(d1, d2));
  if (first > 0) clean = clean.slice(first);
  let i = 0;
  const SELF_CLOSING = /^<([A-Za-z]+)\s*\/>/; // <array/> <dict/> <string/> 这类空节点

  function readVal() {
    while (i < clean.length && /\s/.test(clean[i])) i++;

    // 自闭合空节点：必须单独判断，否则 <array/> 匹配不到 <array>，
    // 解析器原地不动会让上层循环无限 push（曾导致 Actions 进程 OOM 崩溃）
    const sc = SELF_CLOSING.exec(clean.slice(i, i + 32));
    if (sc) {
      i += sc[0].length;
      switch (sc[1]) {
        case 'array': return [];
        case 'dict': return {};
        case 'string':
        case 'data':
        case 'date': return '';
        case 'true': return true;
        case 'false': return false;
        case 'integer':
        case 'real': return 0;
        default: return null;
      }
    }

    if (clean.startsWith('<dict>', i)) {
      i += 6;
      const obj = {};
      for (;;) {
        while (i < clean.length && /\s/.test(clean[i])) i++;
        if (i >= clean.length) break;
        if (clean.startsWith('</dict>', i)) { i += 7; break; }
        if (clean.startsWith('<key>', i)) {
          const ke = clean.indexOf('</key>', i);
          if (ke < 0) { i += 5; continue; }
          const key = clean.slice(i + 5, ke);
          i = ke + 6;
          const before = i;
          obj[key] = readVal();
          if (i === before) i++; // 防御：值没被消费时强制前进
        } else {
          // 未知节点：跳过整个标签，不中断 dict（中断会让上层错位）
          const gt = clean.indexOf('>', i);
          if (gt < 0) { i = clean.length; break; }
          i = gt + 1;
        }
      }
      return obj;
    }
    if (clean.startsWith('<array>', i)) {
      i += 7;
      const arr = [];
      for (;;) {
        while (i < clean.length && /\s/.test(clean[i])) i++;
        if (i >= clean.length) break;
        if (clean.startsWith('</array>', i)) { i += 8; break; }
        const before = i;
        arr.push(readVal());
        if (i === before) i++; // 防御：未消费输入时强制前进，杜绝死循环
        if (arr.length > 200000) throw new Error('Info.plist 数组异常过长，疑似格式损坏');
      }
      return arr;
    }
    for (const tag of ['string', 'integer', 'real', 'date', 'data']) {
      if (clean.startsWith('<' + tag + '>', i)) {
        const end = clean.indexOf('</' + tag + '>', i);
        const raw = clean.slice(i + tag.length + 2, end);
        i = end + tag.length + 3;
        if (tag === 'integer') return parseInt(raw, 10);
        if (tag === 'real') return parseFloat(raw);
        return raw;
      }
    }
    if (clean.startsWith('<true/>', i)) { i += 7; return true; }
    if (clean.startsWith('<false/>', i)) { i += 8; return false; }
    return null;
  }
  return readVal();
}

function parsePlist(buf) {
  if (buf.length > 6 && buf[0] === 0x62 && buf[1] === 0x70) return parseBinaryPlist(buf);
  return parseXMLPlist(buf.toString('utf8'));
}

/* ---------------- 对外入口 ---------------- */

function pickIconName(names) {
  const re = /^(AppIcon|Icon)[-A-Za-z0-9@.~_]*\.png$/i;
  const area = (n) => {
    const m = n.match(/(\d{2,4})x(\d{2,4})/);
    return m ? +m[1] * +m[2] : 0;
  };
  const list = names.filter((n) => re.test(n));
  if (!list.length) return null;
  list.sort((a, b) => area(b) - area(a));
  return list[0];
}

/**
 * @returns {Promise<{name,bundle,version,build,minOS,dev,icon:Buffer|null,iconNote:string,entries:string[]}>}
 */
async function parseIPA(filePath) {
  const head = Buffer.alloc(4);
  const fh0 = await fsp.open(filePath, 'r');
  await fh0.read(head, 0, 4, 0);
  await fh0.close();
  if (!(head[0] === 0x50 && head[1] === 0x4b)) throw new Error('文件不是 ZIP 格式，可能不是 IPA');

  const { entries } = await readEntries(filePath);
  const plistEntry = entries.find((e) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(e.name));
  if (!plistEntry) throw new Error('IPA 结构不合法：缺少 Payload/*.app/Info.plist');

  const info = parsePlist(await readEntry(filePath, plistEntry));

  let meta = null;
  const metaEntry = entries.find((e) => /^iTunesMetadata\.plist$/.test(e.name));
  if (metaEntry) {
    try { meta = parsePlist(await readEntry(filePath, metaEntry)); } catch (_) {}
  }

  const appDir = plistEntry.name.slice(0, plistEntry.name.length - 'Info.plist'.length);
  const inner = entries
    .filter((e) => e.name.startsWith(appDir))
    .map((e) => e.name.slice(appDir.length));

  let icon = null;
  let iconNote = '';
  const iconName = pickIconName(inner);
  if (iconName) {
    icon = await readEntry(filePath, entries.find((e) => e.name === appDir + iconName));
  } else {
    const artwork = entries.find((e) => /^iTunesArtwork(@2x)?$/.test(e.name));
    if (artwork) {
      icon = await readEntry(filePath, artwork);
    } else if (inner.includes('Assets.car')) {
      iconNote = '图标打包在 Assets.car，未自动提取';
    } else {
      iconNote = '包内未找到图标文件';
    }
  }

  // iOS 的图标是 Apple 私有 CgBI PNG，浏览器/SideStore 都渲染不了，必须转标准 PNG
  if (icon) icon = toStandardPng(icon);

  return {
    name: info.CFBundleDisplayName || info.CFBundleName || '未命名应用',
    bundle: info.CFBundleIdentifier || '',
    version: info.CFBundleShortVersionString || '',
    build: String(info.CFBundleVersion || ''),
    minOS: info.MinimumOSVersion || '',
    dev: (meta && (meta.artistName || meta.itemName)) || '',
    icon,
    iconNote
  };
}

module.exports = { parseIPA, readEntries, readEntry, parsePlist };