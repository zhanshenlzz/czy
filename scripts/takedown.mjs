#!/usr/bin/env node
/**
 * 下架：把应用或某个版本从 apps.json 移除，重建 source.json，并归档到 removed.json
 *
 *   node scripts/takedown.mjs --bundle com.x.app                    # 整应用下架
 *   node scripts/takedown.mjs --bundle com.x.app --version 1.2.0    # 只下某一版
 *   node scripts/takedown.mjs --bundle com.x.app --reason copyright --issue 12 --purge
 *
 * 参数：
 *   --reason copyright|malware|policy|takedown|author|manual   下架原因（默认 takedown）
 *   --issue N        在该投稿 Issue 上回评下架说明并关闭
 *   --purge          连 Release 一起删掉（下载链接随之失效）
 *   --dry            只打印，不写文件
 */
import fs from 'node:fs';
import { readData, writeData, resolveBase, rebuild, validate, safeName } from './lib/source.mjs';
import { applyTakedown, REASON_LABEL } from './lib/takedown.mjs';
import { api, comment, addLabels, closeIssue, ensureLabel } from './lib/gh.mjs';

/* ---------- 参数 ---------- */
const argv = process.argv.slice(2);
const arg = (name, def = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes('--' + name);

const BUNDLE = arg('bundle');
const VERSION = arg('version');
const REASON = arg('reason', 'takedown');
const ISSUE = Number(arg('issue', '0')) || 0;
const PURGE = has('purge');
const DRY = has('dry');
const ACTOR = process.env.ACTOR || '';

if (!BUNDLE) {
  console.error('✗ 需要 --bundle <com.xxx.app>');
  process.exit(1);
}
if (!REASON_LABEL[REASON]) {
  console.error(`✗ 未知原因 ${REASON}，可选：${Object.keys(REASON_LABEL).join(' / ')}`);
  process.exit(1);
}

/* ---------- 1. 从 apps.json 移除 ---------- */
const data = readData();
const res = applyTakedown(data, { bundle: BUNDLE, version: VERSION, reason: REASON, issue: ISSUE || null, actor: ACTOR, record: !DRY });

if (!res.found) {
  console.log(`· apps.json 里没有 ${BUNDLE}，无需下架`);
  if (ISSUE) console.log('   （若只是想拒绝投稿，用 reject 流程即可）');
  process.exit(0);
}
if (!res.removed) {
  console.log(`· ${BUNDLE} 存在，但没有版本 ${VERSION}`);
  process.exit(1);
}

const what = res.scope === 'app' ? `整个应用（${(res.app.versions || []).length} 个版本）` : `版本 ${res.version}`;
console.log(`· 下架 ${res.app.name || BUNDLE} 的${what}｜原因：${REASON_LABEL[REASON]}`);
if (res.releases.length) console.log(`  Release：${res.releases.join(', ')}`);

if (DRY) {
  console.log('· --dry：未写入任何文件');
  process.exit(0);
}

/* ---------- 2. 可选：删 Release ---------- */
if (PURGE) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const slug = process.env.GITHUB_REPOSITORY || '';
  if (!token || !slug) {
    console.error('✗ --purge 需要 GITHUB_TOKEN 与 GITHUB_REPOSITORY');
    process.exit(1);
  }
  for (const tag of res.releases) {
    try {
      const rel = await api(`/repos/${slug}/releases/tags/${encodeURIComponent(tag)}`, { token });
      await api(`/repos/${slug}/releases/${rel.id}`, { method: 'DELETE', token });
      console.log(`  ✓ 已删除 Release ${tag}`);
    } catch (e) {
      if (e.status === 404) {
        console.log(`  · Release ${tag} 不存在，跳过`);
      } else {
        console.error(`  ! 删除 ${tag} 失败：${e.message}`);
      }
    }
    try {
      await api(`/repos/${slug}/git/refs/tags/${encodeURIComponent(tag)}`, { method: 'DELETE', token });
      console.log(`  ✓ 已删除 tag ${tag}`);
    } catch (_) { /* tag 可能已被 Release 删除带走 */ }
  }
}

/* ---------- 3. 重建清单 ---------- */
validate(data, resolveBase(data, process.env.SOURCE_BASE_URL || ''), { requireBase: false });
writeData(data);
const built = rebuild(data, resolveBase(data, process.env.SOURCE_BASE_URL || '') || 'https://example.com/');
console.log(`✓ 已重建：source.json 剩 ${built.source.apps.length} 个应用，manifests ${built.manifests.written} 个`);

/* ---------- 4. 通知 Issue ---------- */
if (ISSUE) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const slug = process.env.GITHUB_REPOSITORY || '';
  if (token && slug) {
    const body = [
      '<!-- takedown-notice -->',
      '### 🚫 已下架',
      '',
      `**应用**：${res.app.name || BUNDLE} \`${BUNDLE}\``,
      `**范围**：${what}`,
      `**原因**：${REASON_LABEL[REASON]}`,
      `**处理人**：${ACTOR ? '@' + ACTOR : '维护者'}`,
      '',
      '该应用已从源的 `source.json` 中移除，客户端刷新源后将不再显示。',
      PURGE ? '对应的安装包文件也已删除，原下载链接失效。' : '历史安装包仍保留在 Release 里作为处理记录，但不再对外索引。',
      '',
      '如需申诉或有疑问，请在本 Issue 回复并 @ 维护者。',
    ].join('\n');
    try {
      await comment(ISSUE, body, token);
      await ensureLabel('delisted', '5319e7', '已下架', token);
      await addLabels(ISSUE, ['delisted'], token);
      const issueObj = await api(`/repos/${slug}/issues/${ISSUE}`, { token });
      if (issueObj.state !== 'closed') await closeIssue(ISSUE, token);
      console.log('· 已在 Issue 回评下架说明并关闭');
    } catch (e) {
      console.error('! Issue 回评失败：' + e.message);
    }
  }
}

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=true\nscope=${res.scope}\nbundle=${BUNDLE}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### 已下架\n\n- 应用：${res.app.name || BUNDLE}（\`${BUNDLE}\`）\n- 范围：${what}\n- 原因：${REASON_LABEL[REASON]}\n- Release 清理：${PURGE ? '是' : '否'}\n`
  );
}
console.log('✓ 完成；归档记录已写入 docs/data/removed.json（可用 restore 恢复）');