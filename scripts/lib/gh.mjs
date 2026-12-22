/**
 * 极简 GitHub REST 客户端（零依赖，只用 Node 18+ 的 fetch）
 */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const API = 'https://api.github.com';

export function ctx() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const repo = process.env.GITHUB_REPOSITORY || '';
  if (!token) throw new Error('缺少 GITHUB_TOKEN 环境变量');
  if (!/^[^/]+\/[^/]+$/.test(repo)) throw new Error('缺少 GITHUB_REPOSITORY（格式 owner/repo）');
  const [owner, name] = repo.split('/');
  return { token, owner, repo: name, slug: repo };
}

export async function api(pathname, { method = 'GET', body, token, raw } = {}) {
  const url = pathname.startsWith('http') ? pathname : API + pathname;
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'sideload-pages',
    'x-github-api-version': '2022-11-28',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  if (raw) return res;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!res.ok) {
    const msg = (data && data.message) || String(data || res.statusText);
    const e = new Error(`GitHub API ${method} ${pathname} → ${res.status} ${msg}`);
    e.status = res.status;
    e.data = data;
    throw e;
  }
  return data;
}

/** 分页取全量 */
export async function apiAll(pathname, { token } = {}) {
  const out = [];
  let page = 1;
  for (;;) {
    const sep = pathname.includes('?') ? '&' : '?';
    const chunk = await api(`${pathname}${sep}per_page=100&page=${page}`, { token });
    if (!Array.isArray(chunk) || !chunk.length) break;
    out.push(...chunk);
    if (chunk.length < 100) break;
    page++;
    if (page > 50) break;
  }
  return out;
}

/** 下载到本地文件，跟随重定向 */
export async function download(url, dest, { maxBytes = 2 * 1024 * 1024 * 1024, timeoutMs = 20 * 60 * 1000, onProgress } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('下载超时')), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'user-agent': 'sideload-pages/1.0', accept: '*/*' },
    });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}（${url}）`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) throw new Error(`文件过大：${(len / 1048576).toFixed(1)} MB，超过上限 ${(maxBytes / 1048576).toFixed(0)} MB`);
    if (!res.body) throw new Error('下载响应没有内容');

    let got = 0;
    const reader = res.body.getReader();
    const sink = fs.createWriteStream(dest);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (got > maxBytes) throw new Error(`文件超过上限 ${(maxBytes / 1048576).toFixed(0)} MB`);
        if (!sink.write(Buffer.from(value))) {
          await new Promise((r) => sink.once('drain', r));
        }
        if (onProgress) onProgress(got, len);
      }
    } finally {
      await new Promise((r) => sink.end(r));
    }
    if (!got) throw new Error('下载到 0 字节，直链可能失效或需要登录');
    return got;
  } finally {
    clearTimeout(timer);
  }
}

/** 上传 Release 资产（流式） */
export async function uploadAsset({ owner, repo, releaseId, filePath, name, token }) {
  const stat = fs.statSync(filePath);
  if (stat.size > 2 * 1024 * 1024 * 1024) throw new Error('单个 Release 资产不能超过 2GB');
  const url = `https://uploads.github.com/repos/${owner}/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/octet-stream',
      'content-length': String(stat.size),
      'user-agent': 'sideload-pages',
    },
    body: Readable.toWeb(fs.createReadStream(filePath)),
    duplex: 'half',
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) {}
  if (!res.ok) throw new Error(`上传资产失败 ${res.status}：${(data && data.message) || text.slice(0, 200)}`);
  return data;
}

export async function comment(issue, body, token) {
  return api(`/repos/${process.env.GITHUB_REPOSITORY}/issues/${issue}/comments`, { method: 'POST', body: { body }, token });
}

export async function ensureLabel(name, color, description, token) {
  try {
    await api(`/repos/${process.env.GITHUB_REPOSITORY}/labels`, {
      method: 'POST',
      body: { name, color, description },
      token,
    });
  } catch (e) {
    if (e.status !== 422) throw e; // 422 = 已存在
  }
}

export async function addLabels(issue, labels, token) {
  return api(`/repos/${process.env.GITHUB_REPOSITORY}/issues/${issue}/labels`, {
    method: 'POST',
    body: { labels },
    token,
  });
}

export async function closeIssue(issue, token) {
  return api(`/repos/${process.env.GITHUB_REPOSITORY}/issues/${issue}`, {
    method: 'PATCH',
    body: { state: 'closed', state_reason: 'completed' },
    token,
  });
}

/* ---------- 小工具 ---------- */
export function humanSize(n) {
  const v = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, x = v;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return (i === 0 ? x : x.toFixed(x >= 100 ? 0 : 1)) + ' ' + u[i];
}

export function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_');
}

export async function sha1hex(str) {
  const { createHash } = await import('node:crypto');
  return createHash('sha1').update(str).digest('hex');
}

export { pipeline };