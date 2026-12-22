#!/usr/bin/env node
/**
 * 拒绝投稿 → 自动回评理由模板
 *
 * 两种触发方式：
 *   1) Issue 被关闭（且没有 published 标签）→ 读 reject/* 标签决定模板
 *   2) 维护者评论 `/reject 理由` → 按关键词匹配模板，未匹配则原文写入
 *
 * 本地演练：
 *   DRY_RUN=1 ISSUE_NUMBER=1 ISSUE_BODY_FILE=/tmp/issue.md LABELS=reject/copyright \
 *   GITHUB_REPOSITORY=demo/demo node scripts/reject.mjs
 */
import fs from 'node:fs';
import { api, comment, addLabels, closeIssue, ensureLabel } from './lib/gh.mjs';
import { readData, writeData, resolveBase, rebuild, validate } from './lib/source.mjs';
import { applyTakedown } from './lib/takedown.mjs';

const DRY = process.env.DRY_RUN === '1';
const ISSUE_NO = Number(process.env.ISSUE_NUMBER || 0);
const EVENT = process.env.EVENT_NAME || 'issues';
const CMD = (process.env.COMMENT_BODY || '').trim();
const ASSOC = (process.env.COMMENT_AUTHOR_ASSOC || '').toUpperCase();
const ACTOR = process.env.ACTOR || '';
const LABEL_ENV = (process.env.LABELS || '').split(',').map((s) => s.trim()).filter(Boolean);

const MARK = '<!-- reject-template -->';

/* ---------------- 原因目录 ---------------- */
const REASONS = {
  copyright: {
    label: '版权 / 授权存疑',
    why: '无法确认你对这个应用或安装包拥有合法分发权，或者包内签名指向的权利人与投稿人不一致。',
    fix: '补充授权证明：开发者账号截图、授权书，或说明该包确实由你签发。私有签名请说明证书归属。',
  },
  signature: {
    label: '签名无效 / 装不上',
    why: '安装包签名无效、已过期，或证书被封，在 iOS 设备上会直接提示「无法安装应用」。',
    fix: '用有效的企业证书或开发者证书重新签名，并提供新包的直链（签名信息会写进 Info.plist，请一并确认）。',
  },
  malware: {
    label: '安全风险',
    why: '安装包内存在与投稿描述不符的行为，例如后台下载、读取通讯录/剪贴板、动态加载可执行代码等，存在风险。',
    fix: '说明这些行为的具体用途并移除相关代码，或提供源码/审计说明。原包不接受重提。',
  },
  incomplete: {
    label: '信息不完整 / 直链不可用',
    why: '安装包直链无法直接下载（返回网页、需要登录、或已过期），或者表单字段与包内信息对不上（Bundle ID / 版本号）。',
    fix: '换成能直接下到 .ipa 文件的直链，并保证 Bundle ID、版本号与包内 Info.plist 完全一致。',
  },
  duplicate: {
    label: '重复投稿',
    why: '该 Bundle ID 与版本号已经存在于源中，无需重复提交。',
    fix: '如果这是一个新的构建，请先提升版本号（CFBundleShortVersionString）再重新投稿。',
  },
  policy: {
    label: '不符合收录范围',
    why: '该应用属于本源的排除范围：破解、去广告/破解内购、侵犯第三方权益、需要越狱，或与本站定位无关。',
    fix: '这类应用不适合收录，整改方向与本站定位不一致时不建议重新提交。',
  },
  unspecified: {
    label: '未标注具体原因',
    why: '维护者关闭了这条投稿，但没有标注具体原因。常见情况是信息不全、包不可用，或与本站定位不符。',
    fix: '可以对照下面的常见原因自查；确认要重新提交时，请在本 Issue 回复说明改动点。',
  },
};

const KEYWORDS = [
  [/版权|授权|分发权|盗版|二改/i, 'copyright'],
  [/签名|装不上|安装失败|过期|掉签|证书/i, 'signature'],
  [/恶意|病毒|后门|木马|风险|越权|隐私/i, 'malware'],
  [/直链|下载|打不开|404|信息|不全|字段|不一致|缺/i, 'incomplete'],
  [/重复|已存在|已有|同版本/i, 'duplicate'],
  [/政策|范围|破解|越狱|去广告|内购|侵权|无关/i, 'policy'],
];

/* ---------------- Issue 表单解析（取应用信息做个性化） ---------------- */
function parseIssueBody(body) {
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

/* ---------------- 组装评论 ---------------- */
function buildComment({ code, freeText, info, actor, taken }) {
  const r = REASONS[code] || REASONS.unspecified;
  const name = info.name || '（未填写）';
  const bundle = info.bundle || '—';
  const version = info.version || '—';

  const why = freeText
    ? `${freeText}\n\n（分类：${r.label}）`
    : r.why;

  const resubmit = `直接在本 Issue 回复即可，不需要另开新 Issue：\n1. 按上面的要求修正安装包或信息；\n2. 在回复里贴新的直链，并说明改了哪些地方；\n3. 维护者重新打上 \`approved\` 标签后会再次自动发布。`;

  return [
    MARK,
    '### ❌ 本次投稿未通过审核',
    '',
    `**结论**：${r.label}`,
    '',
    '| 项 | 内容 |',
    '| --- | --- |',
    `| 应用 | ${name} |`,
    `| Bundle ID | \`${bundle}\` |`,
    `| 版本 | ${version} |`,
    `| 处理人 | ${actor ? '@' + actor : '维护者'} |`,
    `| 状态 | 未收录（站点上不会显示） |`,
    '',
    '**具体原因**',
    '',
    why,
    '',
    '**需要你做的**',
    '',
    r.fix,
    '',
    ...(taken && taken.removed
      ? [
          '**已执行的处置**',
          '',
          taken.scope === 'app'
            ? `该应用已从源中整体下架（含 ${taken.versions} 个历史版本），客户端刷新后不再显示。`
            : `已下架版本 ${taken.version}，其余版本不受影响。`,
          '',
        ]
      : []),
    '**如何重新提交**',
    '',
    resubmit,
    '',
    '> 这条投稿从未进入源，站点与 `source.json` 里都不会出现它。',
    '> 如果你认为这是误判，请在本 Issue 回复并 @ 维护者，附上授权证明或修正后的直链。',
  ].join('\n');
}

/* ---------------- 主流程 ---------------- */
async function main() {
  if (!ISSUE_NO) throw new Error('缺少 ISSUE_NUMBER');

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const slug = process.env.GITHUB_REPOSITORY || '';

  // 1. 取 Issue
  let issue;
  if (DRY) {
    const bodyFile = process.env.ISSUE_BODY_FILE || '';
    issue = {
      number: ISSUE_NO,
      title: '（演练）',
      body: bodyFile ? fs.readFileSync(bodyFile, 'utf8') : '',
      state: 'closed',
      labels: LABEL_ENV.map((name) => ({ name })),
    };
  } else {
    if (!slug) throw new Error('缺少 GITHUB_REPOSITORY');
    issue = await api(`/repos/${slug}/issues/${ISSUE_NO}`, { token });
    if (issue.pull_request) { console.log('· 这是 PR，跳过'); return; }
  }

  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  if (labels.includes('published')) {
    console.log('· 已发布的投稿，关闭时不再回评');
    return;
  }

  // 2. 判定原因
  const labelCode = (labels.find((l) => /^reject\//i.test(l)) || '').slice('reject/'.length).toLowerCase();
  let freeText = '';
  let code = REASONS[labelCode] ? labelCode : '';

  if (EVENT === 'issue_comment') {
    // /reject 之后的文本
    const txt = CMD.replace(/^\/reject\s*/i, '').trim();
    if (txt) {
      const hit = KEYWORDS.find(([re]) => re.test(txt));
      if (hit) code = hit[1];
      else code = code || 'unspecified';
      // 文本足够长就当作自定义原因原文
      if (txt.length >= 6 && !/^[^\s]{1,4}$/.test(txt)) freeText = txt;
    }
    if (!code) code = 'unspecified';
  }
  if (!code) code = 'unspecified';

  const f = parseIssueBody(issue.body || '');
  const info = {
    name: pick(f, '应用名称'),
    bundle: pick(f, 'Bundle ID'),
    version: pick(f, '版本号'),
  };

  // —— 权限与幂等前置校验（必须在任何写操作之前）——
  if (!DRY) {
    if (EVENT === 'issue_comment' && !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(ASSOC)) {
      console.log(`· ${ACTOR || '该用户'} 没有写权限（${ASSOC || 'NONE'}），忽略 /reject 指令`);
      return;
    }
    const comments = await api(`/repos/${slug}/issues/${ISSUE_NO}/comments?per_page=100`, { token });
    if ((comments || []).some((c) => String(c.body || '').includes(MARK))) {
      console.log('· 已经回评过拒绝模板，跳过（避免重复下架与刷屏）');
      return;
    }
  }

  // —— 按原因自动下架 ——
  const APP_SCOPE = ['copyright', 'malware', 'policy'];
  const NO_TAKEDOWN = ['duplicate'];
  let taken = null;
  let changed = false;
  if (info.bundle && !NO_TAKEDOWN.includes(code)) {
    const scope = APP_SCOPE.includes(code) ? 'app' : 'version';
    const data = readData();
    taken = applyTakedown(data, {
      bundle: info.bundle,
      version: scope === 'app' ? '' : info.version,
      reason: code,
      issue: ISSUE_NO,
      actor: ACTOR,
      record: !DRY,
    });
    if (taken.removed) {
      changed = true;
      console.log(`· 已下架 ${info.bundle}${taken.scope === 'app' ? '（整应用）' : ` 的版本 ${taken.version}`}`);
      if (!DRY) {
        const base = resolveBase(data, process.env.SOURCE_BASE_URL || '');
        const ver = validate(data, base, { requireBase: false });
        for (const w of ver.warns) console.log('! ' + w);
        writeData(data);
        const built = rebuild(data, base || 'https://example.com/');
        console.log(`· 已重建 source.json：剩 ${built.source.apps.length} 个应用`);
      }
    }
  }
  const takenForMsg = taken && taken.removed
    ? { removed: true, scope: taken.scope, version: taken.version, versions: (taken.app && taken.app.versions ? taken.app.versions.length : 0) }
    : null;

  const body = buildComment({ code, freeText, info, actor: ACTOR, taken: takenForMsg });

  if (DRY) {
    console.log('===== 将回评的内容 =====');
    console.log(body);
    console.log('===== END =====');
    console.log(`· 原因码：${code}（${REASONS[code].label}）`);
    console.log(`· 下架动作：${takenForMsg ? (takenForMsg.scope === 'app' ? '整应用下架' : '下架版本 ' + takenForMsg.version) : '无（不存在或按规则不下架）'}`);
    return;
  }

  await comment(ISSUE_NO, body, token);
  await ensureLabel('rejected', 'b60205', '投稿未通过审核', token);
  await addLabels(ISSUE_NO, ['rejected'], token);
  console.log(`· 已回评（${REASONS[code].label}）并标记 rejected`);

  if (issue.state !== 'closed') {
    await closeIssue(ISSUE_NO, token);
    console.log('· 已关闭 Issue');
  }

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed ? 'true' : 'false'}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### 拒绝已回评\n\n- 原因：${REASONS[code].label}\n- 下架：${takenForMsg ? (takenForMsg.scope === 'app' ? '整应用' : '版本 ' + takenForMsg.version) : '无'}\n`
    );
  }
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  process.exit(1);
});