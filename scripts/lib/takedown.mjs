/**
 * 下架核心：从 apps.json 移除应用/版本，并把快照归档到 docs/data/removed.json
 * 供 takedown.mjs（手动下架）、reject.mjs（审核拒绝自动下架）、restore.mjs（恢复）共用
 */
import fs from 'node:fs';
import path from 'node:path';
import { DOCS } from './source.mjs';

export const REMOVED_FILE = path.join(DOCS, 'data', 'removed.json');

export const REASON_LABEL = {
  copyright: '版权 / 授权存疑',
  signature: '签名无效 / 装不上',
  malware: '安全风险',
  incomplete: '信息不完整 / 直链不可用',
  duplicate: '重复投稿',
  policy: '不符合收录范围',
  takedown: '应权利人要求下架',
  author: '应用作者要求下架',
  manual: '维护者手动下架',
  unspecified: '未标注具体原因',
};

export function readRemoved() {
  if (!fs.existsSync(REMOVED_FILE)) return { updatedAt: null, records: [] };
  try {
    const d = JSON.parse(fs.readFileSync(REMOVED_FILE, 'utf8'));
    if (!Array.isArray(d.records)) d.records = [];
    return d;
  } catch (_) {
    return { updatedAt: null, records: [] };
  }
}

export function writeRemoved(db) {
  db.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(REMOVED_FILE), { recursive: true });
  fs.writeFileSync(REMOVED_FILE, JSON.stringify(db, null, 2) + '\n', 'utf8');
}

const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * @returns {{found:boolean, removed:boolean, scope:'app'|'version'|null, app:object|null, version:string|null, releases:string[]}}
 */
export function applyTakedown(data, { bundle, version = '', reason = 'takedown', issue = null, actor = '', record = true }) {
  const idx = (data.apps || []).findIndex((a) => a.bundleIdentifier === bundle);
  if (idx < 0) return { found: false, removed: false, scope: null, app: null, version: null, releases: [] };

  const app = data.apps[idx];
  const snapshot = clone(app);
  const releases = [];
  const stripped = [];

  if (version) {
    const vIdx = (app.versions || []).findIndex((v) => v.version === version);
    if (vIdx < 0) return { found: true, removed: false, scope: null, app, version: null, releases: [] };
    const v = app.versions[vIdx];
    if (v.releaseTag) releases.push(v.releaseTag);
    stripped.push(clone(v));
    app.versions.splice(vIdx, 1);
    // 版本删空了就等于整应用下架
    if (!app.versions.length) {
      data.apps.splice(idx, 1);
      return commitRecord({ data, snapshot, scope: 'app', version, stripped, releases, reason, issue, actor, bundle, record });
    }
    return commitRecord({ data, snapshot, scope: 'version', version, stripped, releases, reason, issue, actor, bundle, record });
  }

  for (const v of app.versions || []) if (v.releaseTag) releases.push(v.releaseTag);
  data.apps.splice(idx, 1);
  return commitRecord({ data, snapshot, scope: 'app', version: null, stripped: clone(app.versions || []), releases, reason, issue, actor, bundle, record });
}

function commitRecord({ data, snapshot, scope, version, stripped, releases, reason, issue, actor, bundle, record = true }) {
  if (!record) {
    return { found: true, removed: true, scope, app: snapshot, version, releases, record: null };
  }
  const db = readRemoved();
  db.records.unshift({
    at: new Date().toISOString(),
    bundleIdentifier: bundle,
    name: snapshot.name || '',
    scope,
    version,
    reason,
    reasonLabel: REASON_LABEL[reason] || REASON_LABEL.unspecified,
    issue: issue || null,
    actor: actor || '',
    releases,
    app: scope === 'app' ? snapshot : null,
    versions: stripped,
    restoredAt: null,
  });
  if (db.records.length > 500) db.records.length = 500;
  writeRemoved(db);
  if (Array.isArray(data.apps) && scope === 'version' && !data.apps.some((a) => a.bundleIdentifier === bundle)) {
    // 理论上不会走到这里，兜底
  }
  return { found: true, removed: true, scope, app: snapshot, version, releases, record: db.records[0] };
}

/** 从归档恢复（取该 bundle 最近一条未被恢复的记录） */
export function restoreFromArchive(data, bundle) {
  const db = readRemoved();
  const rec = db.records.find((r) => r.bundleIdentifier === bundle && !r.restoredAt);
  if (!rec) return { restored: false, reason: '归档里没有这个应用的未恢复记录' };

  let app = (data.apps || []).find((a) => a.bundleIdentifier === bundle);
  if (rec.scope === 'app' && rec.app) {
    if (app) return { restored: false, reason: 'apps.json 里已存在该应用，先下架再恢复或直接编辑版本' };
    if (!Array.isArray(data.apps)) data.apps = [];
    data.apps.push(rec.app);
  } else {
    if (!app) {
      // 只有版本快照，需要应用骨架
      app = {
        bundleIdentifier: bundle,
        name: rec.name || bundle,
        developerName: '',
        category: '',
        localizedDescription: '',
        versions: [],
      };
      data.apps.push(app);
    }
    for (const v of rec.versions || []) {
      if (!app.versions.some((x) => x.version === v.version)) app.versions.push(v);
    }
    app.versions.sort((a, b) => new Date(b.date) - new Date(a.date));
  }
  rec.restoredAt = new Date().toISOString();
  writeRemoved(db);
  return { restored: true, scope: rec.scope, name: rec.name };
}