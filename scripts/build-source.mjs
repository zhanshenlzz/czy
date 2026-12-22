#!/usr/bin/env node
/**
 * 由 docs/data/apps.json 生成 docs/source.json 与 docs/manifests/*.plist
 *
 *   node scripts/build-source.mjs                  # 生成
 *   node scripts/build-source.mjs --check          # 只校验（CI 用）
 *   node scripts/build-source.mjs --base https://x/  # 覆盖站点根地址（本地预览）
 */
import path from 'node:path';
import { ROOT, readData, resolveBase, validate, rebuild } from './lib/source.mjs';

const argv = process.argv.slice(2);
const CHECK = argv.includes('--check');
const baseArg = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : (process.env.SOURCE_BASE_URL || '');

let data;
try {
  data = readData();
} catch (e) {
  console.error('✗ ' + e.message);
  process.exit(1);
}

const base = resolveBase(data, baseArg);
const { errors, warns } = validate(data, base, { requireBase: !CHECK });

for (const w of warns) console.log(`! ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  console.error(`\n校验失败：${errors.length} 个问题，未写入任何文件。`);
  process.exit(1);
}
if (CHECK) {
  console.log(`✓ 校验通过：${(data.apps || []).length} 个应用，${warns.length} 条提醒`);
  process.exit(0);
}

const { source, manifests } = rebuild(data, base);
const totalVer = (data.apps || []).reduce((n, a) => n + (a.versions || []).length, 0);
console.log(`✓ docs/source.json：${source.apps.length} 个应用 / ${totalVer} 个版本`);
console.log(`✓ docs/manifests：写入 ${manifests.written} 个${manifests.removed ? `，清理 ${manifests.removed} 个失效文件` : ''}`);
console.log(`  站点根地址 ${base}`);
console.log(`  数据文件 ${path.relative(ROOT, path.join(ROOT, 'docs', 'data', 'apps.json'))}`);
if (warns.length) console.log(`  ${warns.length} 条提醒（见上）`);