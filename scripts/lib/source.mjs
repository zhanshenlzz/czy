/**
 * 源清单构建核心：apps.json → source.json + OTA manifests
 * 供 build-source.mjs（CLI）与 publish-release.mjs（发布流水线）共用
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DOCS = path.join(ROOT, 'docs');
export const DATA_FILE = path.join(DOCS, 'data', 'apps.json');
export const MANIFEST_DIR = path.join(DOCS, 'manifests');
export const ICON_DIR = path.join(DOCS, 'icons');

export const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');

export function readData() {
  if (!fs.existsSync(DATA_FILE)) throw new Error(`找不到 ${path.relative(ROOT, DATA_FILE)}`);
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    throw new Error(`docs/data/apps.json 不是合法 JSON：${e.message}`);
  }
}

export function writeData(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function resolveBase(data, override = '') {
  if (override) return override.endsWith('/') ? override : override + '/';
  const s = data.source || {};
  if (s.publicBase) return s.publicBase.endsWith('/') ? s.publicBase : s.publicBase + '/';
  const repo = String(s.repository || '');
  const m = repo.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m || /^owner$/i.test(m[1]) || /^repo$/i.test(m[2])) return '';
  const owner = m[1];
  const name = m[2];
  const isUserSite = name.toLowerCase() === `${owner.toLowerCase()}.github.io`;
  return `https://${owner.toLowerCase()}.github.io/${isUserSite ? '' : name + '/'}`;
}

export function validate(data, base, { requireBase = true } = {}) {
  const errors = [];
  const warns = [];
  const err = (m) => errors.push(m);
  const warn = (m) => warns.push(m);

  const s = data.source || {};
  if (!s.name) err('source.name 不能为空');
  if (!s.identifier) err('source.identifier 不能为空（建议反向域名，如 com.yoursite.sideload）');
  if (!s.repository || !/^[\w.-]+\/[\w.-]+$/.test(s.repository)) {
    err('source.repository 需填写 GitHub 仓库，格式 owner/repo');
  } else if (/^owner\//i.test(s.repository)) {
    warn('source.repository 还是示例值 OWNER/REPO，投稿与仓库链接会指向错误地址');
  }
  if (!base) {
    const msg = '无法确定站点根地址：请填写 source.publicBase，或用 --base / SOURCE_BASE_URL 传入';
    if (requireBase) err(msg); else warn(msg);
  }

  const cats = Array.isArray(data.categories) ? data.categories : [];
  if (!cats.length) warn('categories 为空，分类筛选会失效');
  const catIds = new Set();
  cats.forEach((c, i) => {
    if (!c || !c.id || !c.name) err(`categories[${i}] 需要 id 与 name`);
    else if (catIds.has(c.id)) err(`分类 id 重复：${c.id}`);
    else catIds.add(c.id);
  });

  const newsIds = new Set();
  (Array.isArray(data.news) ? data.news : []).forEach((n, i) => {
    const tag = `news[${i}]${n && n.title ? `（${n.title}）` : ''}`;
    if (!n || !n.title) err(`${tag} 缺少 title`);
    if (!n || !n.caption) err(`${tag} 缺少 caption`);
    if (!n || !/^\d{4}-\d{2}-\d{2}$/.test(String(n.date || ''))) err(`${tag} date 需为 YYYY-MM-DD`);
    if (n && n.identifier) {
      if (newsIds.has(n.identifier)) err(`news identifier 重复：${n.identifier}`);
      newsIds.add(n.identifier);
    }
  });

  const seen = new Set();
  (Array.isArray(data.apps) ? data.apps : []).forEach((a, i) => {
    const tag = `apps[${i}]${a && a.name ? `（${a.name}）` : ''}`;
    if (!a.bundleIdentifier) err(`${tag} 缺少 bundleIdentifier`);
    else if (!/^[A-Za-z0-9.-]+$/.test(a.bundleIdentifier)) err(`${tag} bundleIdentifier 含非法字符`);
    else if (seen.has(a.bundleIdentifier)) err(`${tag} bundleIdentifier 重复：${a.bundleIdentifier}`);
    else seen.add(a.bundleIdentifier);
    if (!a.name) err(`${tag} 缺少 name`);
    if (a.category && !catIds.has(a.category)) err(`${tag} 引用了不存在的分类：${a.category}`);
    if (a.icon && !fs.existsSync(path.join(DOCS, a.icon))) warn(`${tag} 图标文件不存在：${a.icon}`);

    const vs = Array.isArray(a.versions) ? a.versions : [];
    if (!vs.length) err(`${tag} 至少需要一个版本`);
    const seenV = new Set();
    vs.forEach((v, j) => {
      const vt = `${tag}.versions[${j}]`;
      if (!v.version) err(`${vt} 缺少 version`);
      else if (seenV.has(v.version)) err(`${vt} 版本号重复：${v.version}`);
      else seenV.add(v.version);
      if (!v.downloadURL || !/^https?:\/\//.test(v.downloadURL)) err(`${vt} downloadURL 必须是 http(s) 绝对地址`);
      if (!v.size || Number(v.size) <= 0) warn(`${vt} size 为 0，客户端可能显示异常`);
      if (!v.date || isNaN(new Date(v.date))) err(`${vt} date 不是合法时间`);
      if (!v.minOSVersion) warn(`${vt} 缺少 minOSVersion`);
    });
  });

  return { errors, warns };
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function manifestPlist(app, v, base) {
  const icon = app.icon ? new URL(app.icon, base).href : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key><string>software-package</string>
          <key>url</key><string>${esc(v.downloadURL)}</string>
        </dict>${icon ? `
        <dict>
          <key>kind</key><string>display-image</string>
          <key>needs-shine</key><false/>
          <key>url</key><string>${esc(icon)}</string>
        </dict>
        <dict>
          <key>kind</key><string>full-size-image</string>
          <key>needs-shine</key><false/>
          <key>url</key><string>${esc(icon)}</string>
        </dict>` : ''}
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key><string>${esc(app.bundleIdentifier)}</string>
        <key>bundle-version</key><string>${esc(v.build || v.version)}</string>
        <key>kind</key><string>software</string>
        <key>title</key><string>${esc(app.name)}</string>
        <key>subtitle</key><string>${esc(app.developerName || '')}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
}

// AltStore/BariStore 的 tintColor 约定是 6 位十六进制、不带 #（官方源写作 "15337F"），
// 带 # 时部分客户端解析失败会退回默认色，这里统一去掉前缀
const hexColor = (c) => String(c || '#0071e3').replace(/^#/, '');

export function buildSource(data, base) {
  const s = data.source || {};
  const cats = data.categories || [];
  const catName = (id) => (cats.find((c) => c.id === id) || {}).name || '';

  const apps = (data.apps || []).map((a) => {
    const versions = (a.versions || [])
      .slice()
      .sort((x, y) => new Date(y.date) - new Date(x.date))
      .map((v) => ({
        version: String(v.version),
        date: new Date(v.date).toISOString(),
        downloadURL: v.downloadURL,
        size: Number(v.size) || 0,
        minOSVersion: v.minOSVersion || '',
        ...(v.notes ? { localizedDescription: v.notes } : {}),
      }));
    const cur = versions[0] || {};
    return {
      name: a.name,
      bundleIdentifier: a.bundleIdentifier,
      developerName: a.developerName || '',
      subtitle: catName(a.category) || a.subtitle || '',
      localizedDescription: a.localizedDescription || '',
      iconURL: a.icon ? new URL(a.icon, base).href : new URL('favicon.png', base).href,
      tintColor: hexColor(a.tintColor || s.tintColor),
      ...(catName(a.category) ? { category: catName(a.category) } : {}),
      versions,
      version: cur.version || '',
      versionDate: cur.date || '',
      versionDescription: cur.localizedDescription || a.localizedDescription || '',
      downloadURL: cur.downloadURL || '',
      size: cur.size || 0,
      minOSVersion: cur.minOSVersion || '',
    };
  });

  // BariStore / AltStore 的「更新公告」：date 只接受 YYYY-MM-DD，tintColor 不带 #
  const news = (data.news || [])
    .map((n, i) => ({
      identifier: String(n.identifier || `news-${i + 1}`).trim(),
      title: String(n.title || '').trim(),
      caption: String(n.caption || '').trim(),
      date: String(n.date || '').slice(0, 10),
      tintColor: hexColor(n.tintColor || s.tintColor),
      url: n.url || base,
      notify: n.notify === true,
    }))
    .filter((n) => n.title && n.caption && n.date)
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));

  return {
    name: s.name || '侧载源',
    identifier: s.identifier || 'com.example.sideload',
    subtitle: s.subtitle || '',
    description: s.description || '',
    iconURL: new URL('favicon.png', base).href,
    headerURL: new URL('favicon.png', base).href,
    tintColor: hexColor(s.tintColor),
    website: base,
    featuredApps: apps.slice(0, 3).map((a) => a.bundleIdentifier),
    apps,
    ...(news.length ? { news } : {}),
  };
}

export function writeManifests(data, base) {
  fs.mkdirSync(MANIFEST_DIR, { recursive: true });
  const keep = new Set();
  for (const a of data.apps || []) {
    for (const v of a.versions || []) {
      const file = `${safeName(a.bundleIdentifier)}-${safeName(v.version)}.plist`;
      keep.add(file);
      fs.writeFileSync(path.join(MANIFEST_DIR, file), manifestPlist(a, v, base), 'utf8');
    }
  }
  let removed = 0;
  for (const f of fs.readdirSync(MANIFEST_DIR)) {
    if (f.endsWith('.plist') && !keep.has(f)) { fs.unlinkSync(path.join(MANIFEST_DIR, f)); removed++; }
  }
  return { written: keep.size, removed };
}

/** 一次性重建 source.json + manifests */
export function rebuild(data, base) {
  const source = buildSource(data, base);
  fs.writeFileSync(path.join(DOCS, 'source.json'), JSON.stringify(source, null, 2) + '\n', 'utf8');
  const mf = writeManifests(data, base);
  return { source, manifests: mf };
}