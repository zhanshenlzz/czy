#!/usr/bin/env node
/**
 * 恢复：把 removed.json 里最近一次下架的应用/版本放回 apps.json
 *   node scripts/restore.mjs --bundle com.x.app [--dry]
 */
import fs from 'node:fs';
import { readData, writeData, resolveBase, rebuild, validate } from './lib/source.mjs';
import { restoreFromArchive, readRemoved } from './lib/takedown.mjs';

const argv = process.argv.slice(2);
const arg = (n, d = '') => {
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const BUNDLE = arg('bundle');
const DRY = argv.includes('--dry');

if (!BUNDLE) {
  console.error('✗ 需要 --bundle <com.xxx.app>');
  const db = readRemoved();
  if (db.records.length) {
    console.log('\n归档里可恢复的记录：');
    for (const r of db.records.filter((x) => !x.restoredAt).slice(0, 20)) {
      console.log(`  ${r.bundleIdentifier}  ${r.name}  ${r.scope === 'app' ? '整应用' : '版本 ' + r.version}  ${r.at}`);
    }
  }
  process.exit(1);
}

const data = readData();
const res = restoreFromArchive(data, BUNDLE);
if (!res.restored) {
  console.error('✗ ' + res.reason);
  process.exit(1);
}
console.log(`· 恢复 ${BUNDLE}（${res.scope === 'app' ? '整应用' : '部分版本'}）`);

if (DRY) { console.log('· --dry：未写入'); process.exit(0); }

validate(data, resolveBase(data, process.env.SOURCE_BASE_URL || ''), { requireBase: false });
writeData(data);
const built = rebuild(data, resolveBase(data, process.env.SOURCE_BASE_URL || '') || 'https://example.com/');
console.log(`✓ 已重建：${built.source.apps.length} 个应用`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n');
