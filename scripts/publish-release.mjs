#!/usr/bin/env node
/**
 * 审核通过 → 发布流水线
 *
 * 触发：Issue 被打上 approved 标签（或手动 workflow_dispatch 指定 issue 号）
 * 流程：读 Issue 表单 → 下载 IPA → 解析 Info.plist → 建 Release 存包 → 更新 apps.json → 重建 source.json
 *
 * 本地演练：
 *   DRY_RUN=1 IPA_URL=/tmp/xxx.ipa ISSUE_BODY_FILE=/tmp/issue.md \
 *   GITHUB_REPOSITORY=demo/demo node scripts/publish-release.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readData, writeData, resolveBase, rebuild, validate, DOCS, ICON_DIR, safeName } from './lib/source.mjs';
import { ctx, api, download, uploadAsset, comment, addLabels, closeIssue, ensureLabel, humanSize } from './lib/gh.mjs';

const require = createRequire(import.meta.url);
const { parseIPA } = require('./lib/ipa.cjs');

const DRY = process.env.DRY_RUN === '1';
const ISSUE_NO = Number(process.env.ISSUE_NUMBER || 0);
const SUMMARY_FILE = process.env.SUMMARY_FILE || '';

const log = (...a) => console.log(...a);

/* ---------------- Issue 表单解析 ---------------- */
export function parseIssueBody(body) {
  const map = {};
  const marks = [...String(body || '').matchAll(/^###\s+(.+?)\s*$/gm)];
  marks.forEach((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : body.length;
    let val = body.slice(start, end).trim();
    if (!val || /^_No response_$/i.test(val)) val = '';
    map[m[1].trim()] = val;
  });
  return map;
}

const pick = (map, ...keys) => {
  for (const k of keys) {
    const hit = Object.keys(map).find((x) => x === k || x.startsWith(k));
    if (hit && map[hit]) return map[hit];
  }
  return '';
};

/* ---------------- 直链归一 ---------------- */
function normalizeUrl(raw) {
  const v = String(raw || '').trim().replace(/^<|>$/g, '').split(/\s+/)[0];
  if (!v) return '';
  // 支持从页面上直接粘贴的 markdown 链接 [text](url)
  const md = v.match(/\]\((https?:\/\/[^\s)]+)\)/);
  if (md) return md[1];
  if (/^https?:\/\//i.test(v)) return v;
  return '';
}

/* ---------------- 自动更新日志 ---------------- */
export function autoNotes(prev, cur) {
  const lines = [];
  if (!prev) {
    lines.push(`v${cur.version}（构建 ${cur.build || '—'}）首次收录`);
    lines.push(`安装包 ${humanSize(cur.size)} · 最低 iOS ${cur.minOSVersion || '—'}`);
    if (cur.developerName) lines.push(`开发者 ${cur.developerName}`);
    return lines.join('\n');
  }
  lines.push(`版本 v${prev.version} → v${cur.version}`);
  if (prev.build || cur.build) {
    lines.push(prev.build !== cur.build ? `构建号 ${prev.build || '—'} → ${cur.build || '—'}` : `构建号 ${cur.build || '—'}（未变）`);
  }
  if (prev.size && cur.size) {
    const d = cur.size - prev.size;
    const pct = Math.round((Math.abs(d) / prev.size) * 100);
    const sign = d === 0 ? '持平' : d > 0 ? `+${humanSize(d)}` : `−${humanSize(-d)}`;
    const p = d === 0 ? '0%' : `${d > 0 ? '+' : '−'}${pct}%`;
    lines.push(`安装包 ${humanSize(prev.size)} → ${humanSize(cur.size)}（${sign}，${p}）`);
  } else {
    lines.push(`安装包 ${humanSize(cur.size)}`);
  }
  if ((prev.minOSVersion || '') !== (cur.minOSVersion || '')) {
    lines.push(`最低系统 iOS ${prev.minOSVersion || '—'} → ${cur.minOSVersion || '—'}`);
  }
  if ((prev.developerName || '') !== (cur.developerName || '') && cur.developerName) {
    lines.push(`签名开发者 ${cur.developerName}`);
  }
  return lines.join('\n');
}

/* ---------------- 图标落盘 ---------------- */
function sniffExt(buf) {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  return '';
}

async function saveIcon(buf, bundle, prevPath) {
  const ext = sniffExt(buf);
  if (!ext) return prevPath || '';
  fs.mkdirSync(ICON_DIR, { recursive: true });
  const name = safeName(bundle) + ext;
  fs.writeFileSync(path.join(ICON_DIR, name), buf);
  // 清理同 bundle 的旧扩展名文件
  for (const e of ['.png', '.jpg']) {
    const f = path.join(ICON_DIR, safeName(bundle) + e);
    if (e !== ext && fs.existsSync(f)) fs.unlinkSync(f);
  }
  return `icons/${name}`;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const summary = [];
  const done = (md) => {
    if (SUMMARY_FILE) fs.writeFileSync(SUMMARY_FILE, md, 'utf8');
  };

  const c = DRY
    ? { token: 'dry', owner: 'demo', repo: 'demo', slug: process.env.GITHUB_REPOSITORY || 'demo/demo' }
    : ctx();

  /* 1. 取 Issue */
  let issue = null;
  if (ISSUE_NO) {
    if (DRY && process.env.ISSUE_BODY_FILE) {
      issue = { number: ISSUE_NO, title: '（演练）', body: fs.readFileSync(process.env.ISSUE_BODY_FILE, 'utf8'), state: 'open', labels: [] };
    } else {
      issue = await api(`/repos/${process.env.GITHUB_REPOSITORY}/issues/${ISSUE_NO}`, { token: c.token });
      if (issue.pull_request) throw new Error('这不是 Issue');
    }
  }

  const body = issue ? issue.body || '' : (process.env.ISSUE_BODY_FILE ? fs.readFileSync(process.env.ISSUE_BODY_FILE, 'utf8') : '');
  const f = parseIssueBody(body);

  const appName = pick(f, '应用名称', '应用名');
  const formBundle = pick(f, 'Bundle ID', 'BundleID', 'Bundle');
  const formVersion = pick(f, '版本号', '版本');
  const catNameRaw = pick(f, '分类');
  const tagline = pick(f, '一句话简介', '简介');
  const notesIn = pick(f, '更新说明');
  const ipaRaw = pick(f, '安装包直链', '安装包', 'IPA');
  const devIn = pick(f, '开发者', '团队');
  const iconRaw = pick(f, '图标直链', '图标');

  if (!appName) throw new Error('表单缺少「应用名称」');
  if (!formBundle) throw new Error('表单缺少「Bundle ID」');
  const rawIpa = String(ipaRaw || '').trim().replace(/^<|>$/g, '');
  const ipaUrl =
    normalizeUrl(ipaRaw) ||
    (rawIpa && (rawIpa.startsWith('file://') || fs.existsSync(rawIpa)) ? rawIpa : '') ||
    (process.env.IPA_URL || '');

  /* 2. 分类映射 */
  const data = readData();
  const base = resolveBase(data, process.env.SOURCE_BASE_URL || '');
  const cat = (data.categories || []).find((c2) => c2.name === catNameRaw.trim() || c2.id === catNameRaw.trim());
  if (!cat) {
    throw new Error(
      `分类「${catNameRaw || '（空）'}」不存在。请在 docs/data/apps.json 的 categories 中先添加，` +
      `可选：${(data.categories || []).map((x) => x.name).join(' / ')}`
    );
  }

  /* 3. 下载 IPA */
  if (!ipaUrl) throw new Error('表单缺少「安装包直链」');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
  const ipaPath = path.join(tmpDir, 'app.ipa');
  let localIpa = '';
  if (ipaUrl.startsWith('file://')) localIpa = ipaUrl.slice(7);
  else if (!/^https?:\/\//i.test(ipaUrl) && fs.existsSync(ipaUrl)) localIpa = ipaUrl;

  if (localIpa) {
    log(`· 使用本地安装包 ${localIpa}`);
    fs.copyFileSync(localIpa, ipaPath);
  } else {
    log(`· 下载安装包 ${ipaUrl}`);
    const size = await download(ipaUrl, ipaPath, {
      onProgress: (got, len) => {
        if (len && got % (5 * 1024 * 1024) < 200 * 1024) log(`  ${(got / 1048576).toFixed(1)} / ${(len / 1048576).toFixed(1)} MB`);
      },
    });
    log(`  已下载 ${humanSize(size)}`);
  }

  /* 4. 解析 */
  const meta = await parseIPA(ipaPath);
  const bundle = meta.bundle || formBundle;
  if (!meta.bundle) throw new Error('安装包 Info.plist 缺少 CFBundleIdentifier');
  if (formBundle && meta.bundle !== formBundle.trim()) {
    throw new Error(`Bundle ID 不匹配：表单填 ${formBundle}，安装包实际 ${meta.bundle}`);
  }
  const version = meta.version || formVersion;
  if (!version) throw new Error('无法确定版本号（安装包与表单都没有）');
  const warns = [];
  if (formVersion && meta.version && formVersion.trim() !== meta.version) {
    warns.push(`表单版本号 ${formVersion} 与安装包 ${meta.version} 不一致，已按安装包为准`);
  }
  const size = fs.statSync(ipaPath).size;
  const dateISO = new Date().toISOString();
  log(`  解析：${meta.name} ${version}(${meta.build}) · ${bundle} · iOS ${meta.minOS || '—'} · ${humanSize(size)}`);

  /* 5. 组装版本记录 */
  const appKey = (data.apps || []).findIndex((a) => a.bundleIdentifier === bundle);
  const existing = appKey >= 0 ? data.apps[appKey] : null;
  // 与「上一个不同版本」对比，避免重发的同版本自我比较
  const prev = existing
    ? (existing.versions || [])
        .filter((v) => v.version !== version)
        .sort((x, y) => new Date(y.date) - new Date(x.date))[0] || null
    : null;
  const sameVersion = existing ? (existing.versions || []).find((v) => v.version === version) : null;
  if (sameVersion && !DRY) {
    const same = Math.abs((sameVersion.size || 0) - size) < 1024;
    if (same) throw new Error(`版本 ${version} 已发布且安装包大小一致，无需重复发布（tag ${sameVersion.releaseTag || bundle + '@' + version}）`);
  }

  const notesAuto = !notesIn.trim();
  const cur = {
    version,
    build: meta.build || '',
    date: dateISO,
    size,
    minOSVersion: meta.minOS || '',
    downloadURL: '',
    notes: notesAuto
      ? autoNotes(prev, { version, build: meta.build, size, minOSVersion: meta.minOS || '', developerName: devIn || meta.dev })
      : notesIn.trim(),
    notesAuto,
    issue: ISSUE_NO || undefined,
  };

  /* 6. 建 Release 并上传 */
  const tag = `${bundle}@${version}`;
  // Release 资产名只接受 ASCII（GitHub 会剥掉中文），纯中文应用名会变成「____」，
  // 因此 appName 洗不出字符时退回 Bundle ID，如 com.phoenix.video-7.4.5.ipa
  const asciiSlug = (s) =>
    String(s).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  const assetName = `${asciiSlug(appName) || asciiSlug(bundle) || 'app'}-${version}.ipa`;
  let downloadURL = '';

  if (DRY) {
    downloadURL = `https://github.com/${c.slug}/releases/download/${tag}/${assetName}`;
    log('· DRY_RUN：跳过 GitHub 操作');
  } else {
    let rel = null;
    try {
      rel = await api(`/repos/${c.slug}/releases/tags/${encodeURIComponent(tag)}`, { token: c.token });
    } catch (e) {
      if (e.status !== 404) throw e;
      // 某些情况下按 tag 取会 404（tag 里带 @ 等字符），退化为列表匹配
      try {
        const list = await api(`/repos/${c.slug}/releases?per_page=100`, { token: c.token });
        rel = (list || []).find((r) => r.tag_name === tag) || null;
      } catch (_) {}
    }
    if (rel) log(`· 复用已有 Release ${tag}（tag 已存在）`);
    if (!rel) {
      rel = await api(`/repos/${c.slug}/releases`, {
        method: 'POST',
        token: c.token,
        body: {
          tag_name: tag,
          name: `${appName} ${version}`,
          target_commitish: process.env.GITHUB_REF_NAME || 'main',
          draft: false,
          prerelease: false,
          body: [
            `**${appName}** ${version}${meta.build ? ` (${meta.build})` : ''}`,
            '',
            `- Bundle ID: \`${bundle}\``,
            `- 最低系统: iOS ${meta.minOS || '—'}`,
            `- 安装包: ${humanSize(size)}`,
            `- 开发者: ${devIn || meta.dev || '—'}`,
            ISSUE_NO ? `- 投稿: #${ISSUE_NO}` : '',
            '',
            cur.notes,
          ].filter(Boolean).join('\n'),
        },
      });
      log(`· 创建 Release ${tag} (#${rel.id})`);
    }

    const assets = rel.assets || [];
    let asset = assets.find((a) => a.name === assetName);
    if (!asset) {
      asset = await uploadAsset({ owner: c.owner, repo: c.repo, releaseId: rel.id, filePath: ipaPath, name: assetName, token: c.token });
      log(`· 上传安装包 ${assetName}（${humanSize(asset.size)}）`);
    } else {
      log(`· Release 里已有 ${assetName}，跳过上传`);
    }
    downloadURL = `https://github.com/${c.slug}/releases/download/${encodeURI(tag)}/${encodeURI(assetName)}`;
    // 以资产真实大小为准
    if (asset.size) cur.size = asset.size;
  }
  cur.downloadURL = downloadURL;
  cur.releaseTag = tag;

  /* 7. 图标 */
  let iconPath = existing ? existing.icon || '' : '';
  let iconBuf = null;
  if (iconRaw && normalizeUrl(iconRaw)) {
    const iconUrl = normalizeUrl(iconRaw);
    const tmpIcon = path.join(tmpDir, 'icon.bin');
    try {
      await download(iconUrl, tmpIcon, { maxBytes: 8 * 1024 * 1024, timeoutMs: 60000 });
      iconBuf = fs.readFileSync(tmpIcon);
      log('· 使用表单提供的图标');
    } catch (e) {
      warns.push(`自定义图标下载失败（${e.message}），改用安装包内图标`);
    }
  }
  if (!iconBuf && meta.icon) {
    iconBuf = meta.icon;
    log('· 使用安装包内图标');
  }
  if (iconBuf) {
    const saved = await saveIcon(iconBuf, bundle, iconPath);
    if (saved) iconPath = saved;
  } else if (!iconPath) {
    warns.push(meta.iconNote || '未取到图标，将使用站点默认图标');
  }

  /* 8. 写回 apps.json */
  const appRecord = existing || {
    bundleIdentifier: bundle,
    versions: [],
  };
  appRecord.name = appName;
  appRecord.bundleIdentifier = bundle;
  appRecord.developerName = devIn || meta.dev || existing?.developerName || '';
  appRecord.category = cat.id;
  appRecord.tintColor = existing?.tintColor || data.source?.tintColor || '#0071e3';
  if (tagline) appRecord.localizedDescription = tagline;
  else if (!appRecord.localizedDescription) appRecord.localizedDescription = '';
  if (iconPath) appRecord.icon = iconPath;
  if (ISSUE_NO) appRecord.sourceIssue = ISSUE_NO;

  appRecord.versions = (appRecord.versions || []).filter((v) => v.version !== version);
  appRecord.versions.push(cur);
  appRecord.versions.sort((a, b) => new Date(b.date) - new Date(a.date));
  if (appKey < 0) {
    if (!Array.isArray(data.apps)) data.apps = [];
    data.apps.push(appRecord);
  }

  const ver = validate(data, base);
  if (ver.errors.length) throw new Error('数据校验失败：' + ver.errors.join('；'));

  writeData(data);
  const built = rebuild(data, base || 'https://example.com/');
  log(`· 重建 completed：${built.source.apps.length} 应用 / ${built.manifests.written} manifest`);

  /* 9. Issue 反馈 */
  const rows = [
    ['应用', appName],
    ['Bundle ID', `\`${bundle}\``],
    ['版本', `${version}${meta.build ? ` (${meta.build})` : ''}`],
    ['安装包', humanSize(cur.size)],
    ['最低系统', `iOS ${meta.minOS || '—'}`],
    ['分类', cat.name],
    ['开发者', appRecord.developerName || '—'],
    ['更新说明', notesAuto ? '系统自动生成' : '投稿者填写'],
    ['Release', dryTag(tag)],
    ['源地址', base ? `<${new URL('source.json', base).href}>` : '（未配置 publicBase）'],
  ];
  const md = ['| 项 | 值 |', '| --- | --- |'].concat(rows.map(([k, v]) => `| ${k} | ${v} |`)).join('\n');
  const warnMd = warns.length ? '\n\n> ⚠️ ' + warns.join('\n> ') : '';
  const okComment = `### ✅ 已发布\n\n${md}${warnMd}\n\nPages 构建大约需要 30–60 秒，之后客户端刷新源即可看到该版本。`;
  summary.push(okComment);
  done(okComment);

  if (!DRY && ISSUE_NO) {
    await comment(ISSUE_NO, okComment, c.token);
    await ensureLabel('published', '0e8a16', '已发布到源', c.token);
    await addLabels(ISSUE_NO, ['published'], c.token);
    await closeIssue(ISSUE_NO, c.token);
    log('· 已回评并关闭 Issue');
  }

  // 机器可读输出，供 workflow 使用
  fs.writeFileSync(
    path.join(os.tmpdir(), 'publish-result.json'),
    JSON.stringify({ ok: true, bundle, version, tag, size: cur.size, notesAuto, warns }, null, 2)
  );
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `bundle=${bundle}\nversion=${version}\ntag=${tag}\napp_name=${appName}\n`);
  }

  function dryTag(t) { return `\`${t}\``; }
}

main().catch(async (e) => {
  console.error('✗ ' + e.message);
  const md = `### ❌ 发布失败\n\n\`\`\`\n${e.message}\n\`\`\`\n\n修正后由维护者移除再重新打上 \`approved\` 标签即可重试。`;
  if (SUMMARY_FILE) fs.writeFileSync(SUMMARY_FILE, md, 'utf8');
  if (!DRY && ISSUE_NO) {
    try {
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
      await comment(ISSUE_NO, md, token);
      await ensureLabel('publish-failed', 'd73a4a', '自动发布失败，需人工处理', token);
      await addLabels(ISSUE_NO, ['publish-failed'], token);
    } catch (e2) {
      console.error('（回评 Issue 也失败了：' + e2.message + '）');
    }
  }
  process.exit(1);
});