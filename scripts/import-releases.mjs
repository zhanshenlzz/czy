#!/usr/bin/env node
/**
 * 灾备重建：从 GitHub Release 反向恢复 docs/data/apps.json
 * 适用场景：apps.json 被误删/写坏，但 Release 里的安装包还在。
 *
 *   GITHUB_TOKEN=xxx GITHUB_REPOSITORY=owner/repo node scripts/import-releases.mjs --dry
 *   GITHUB_TOKEN=xxx GITHUB_REPOSITORY=owner/repo node scripts/import-releases.mjs
 *
 * 约定：Release 的 tag 形如 `com.example.app@1.2.0`，其中含 .ipa 资产。
 * 已有 apps.json 里的分类、简介等人工信息会被保留，只补版本。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readData, writeData, resolveBase, rebuild, safeName } from './lib/source.mjs';
import { ctx, apiAll, api, download, humanSize } from './lib/gh.mjs';

const require = createRequire(import.meta.url);
const { parseIPA } = require('./lib/ipa.cjs');

const DRY = process.argv.includes('--dry');
const c = ctx();

async function main() {
  const data = readData();
  const base = resolveBase(data, process.env.SOURCE_BASE_URL || '');
  const releases = await apiAll(`/repos/${c.slug}/releases`, { token: c.token });
  console.log(`· 找到 ${releases.length} 个 Release`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-import-'));
  let added = 0, skipped = 0;

  for (const rel of releases) {
    const tag = rel.tag_name || '';
    if (!tag.includes('@')) { skipped++; continue; }
    const ipa = (rel.assets || []).find((a) => /\.ipa$/i.test(a.name));
    if (!ipa) { skipped++; continue; }

    const file = path.join(tmp, safeName(ipa.name));
    if (!fs.existsSync(file)) {
      console.log(`· 下载 ${tag}`);
      await download(ipa.browser_download_url, file);
    }
    let meta;
    try {
      meta = await parseIPA(file);
    } catch (e) {
      console.log(`! ${tag} 解析失败：${e.message}`);
      skipped++;
      continue;
    }
    if (!meta.bundle || !meta.version) { skipped++; continue; }

    let app = (data.apps || []).find((a) => a.bundleIdentifier === meta.bundle);
    if (!app) {
      app = {
        bundleIdentifier: meta.bundle,
        name: meta.name,
        developerName: meta.dev || '',
        category: (data.categories && data.categories[0] && data.categories[0].id) || '',
        localizedDescription: '',
        versions: [],
      };
      if (!Array.isArray(data.apps)) data.apps = [];
      data.apps.push(app);
    }
    if ((app.versions || []).some((v) => v.version === meta.version)) { skipped++; continue; }

    if (app.name !== (meta.name || app.name) && !DRY) {
      // 保留人工改过的名称；仅当为空时补齐
      if (!app.name) app.name = meta.name;
    }
    app.versions = app.versions || [];
    app.versions.push({
      version: meta.version,
      build: meta.build || '',
      date: rel.published_at || new Date().toISOString(),
      size: ipa.size || fs.statSync(file).size,
      minOSVersion: meta.minOS || '',
      downloadURL: ipa.browser_download_url,
      notes: '',
      notesAuto: false,
      releaseTag: tag,
    });
    added++;
    console.log(`  + ${meta.name} ${meta.version} (${humanSize(ipa.size)})`);
  }

  for (const app of data.apps || []) {
    app.versions = (app.versions || []).sort((a, b) => new Date(b.date) - new Date(a.date));
  }

  if (DRY) {
    console.log(`\n[dry] 将新增 ${added} 个版本，跳过 ${skipped} 个`);
    return;
  }
  writeData(data);
  const built = rebuild(data, base || 'https://example.com/');
  console.log(`\n✓ 已写回 apps.json：${data.apps.length} 应用 / ${added} 新版本，跳过 ${skipped}`);
  console.log(`✓ source.json：${built.source.apps.length} 应用`);
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  process.exit(1);
});